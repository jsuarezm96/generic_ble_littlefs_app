import { Platform } from 'react-native';
import { BleError, Device, Subscription } from 'react-native-ble-plx';

import { base64ToBytes, bytesToBase64 } from '../core/bytes';
import type { DeviceConfig } from '../core/config';
import { FsClient, type FsInfo, LinkError, type Logger } from '../core/fsClient';
import { getManager } from './ble';

/*
 * Un enlace BLE con el sensor: conexion, MTU, descubrimiento, suscripcion a
 * las notificaciones y el FsClient que habla por el. Cada reconexion es un
 * enlace nuevo (y un FsClient nuevo).
 */

export interface Link {
  deviceId: string;
  client: FsClient;
  mtu: number;
  info: FsInfo | null;
  /* El usuario cierra: no cuenta como corte. */
  close(): Promise<void>;
}

export async function openLink(
  config: DeviceConfig,
  deviceId: string,
  handlers: { log: Logger; onLost: (link: Link) => void },
): Promise<Link> {
  const manager = getManager();
  const { gatt, connection } = config;
  const subs: Subscription[] = [];
  let closing = false;

  let device: Device = await manager.connectToDevice(deviceId, {
    timeout: connection.connectTimeoutMs,
    // iOS negocia la MTU solo; en Android hay que pedirla.
    ...(Platform.OS === 'android' ? { requestMTU: connection.mtu } : {}),
  });

  const fail = async (msg: string): Promise<never> => {
    subs.forEach((s) => s.remove());
    await manager.cancelDeviceConnection(deviceId).catch(() => undefined);
    throw new LinkError(msg);
  };

  try {
    device = await device.discoverAllServicesAndCharacteristics();
  } catch (e) {
    return fail(`No se pudieron leer los servicios: ${(e as Error).message}`);
  }
  const services = await device.services();
  const service = services.find((s) => s.uuid.toLowerCase() === gatt.service);
  if (!service) return fail(`El dispositivo no tiene el servicio ${gatt.service}.`);
  const chars = (await service.characteristics()).map((c) => c.uuid.toLowerCase());
  for (const [label, uuid] of [
    ['control', gatt.control.uuid],
    ['response', gatt.response.uuid],
    ...(gatt.data ? [['data', gatt.data.uuid]] : []),
  ] as const) {
    if (!chars.includes(uuid)) return fail(`Falta la caracteristica "${label}" (${uuid}).`);
  }

  const mtu = device.mtu || 23;
  handlers.log('info', `Conectado, MTU ${mtu}`);

  const write = (bytes: Uint8Array) => {
    const b64 = bytesToBase64(bytes);
    const op =
      gatt.control.write === 'withResponse'
        ? manager.writeCharacteristicWithResponseForDevice(deviceId, gatt.service, gatt.control.uuid, b64)
        : manager.writeCharacteristicWithoutResponseForDevice(deviceId, gatt.service, gatt.control.uuid, b64);
    return op.then(() => undefined);
  };

  const client = new FsClient(config, { write, maxWrite: () => mtu - 3 }, handlers.log);

  const link: Link = {
    deviceId,
    client,
    mtu,
    info: null,
    close: async () => {
      closing = true;
      subs.forEach((s) => s.remove());
      client.linkLost('Desconectado.');
      await manager.cancelDeviceConnection(deviceId).catch(() => undefined);
    },
  };

  const onError = (what: string) => (err: BleError | null) => {
    if (err && !closing) handlers.log('info', `Notificaciones de ${what}: ${err.message}`);
  };

  // Suscribirse antes de mandar ninguna orden.
  subs.push(
    manager.monitorCharacteristicForDevice(deviceId, gatt.service, gatt.response.uuid, (err, c) => {
      if (err) return onError('respuesta')(err);
      if (c?.value) client.handleResponse(base64ToBytes(c.value));
    }),
  );
  if (gatt.data) {
    subs.push(
      manager.monitorCharacteristicForDevice(deviceId, gatt.service, gatt.data.uuid, (err, c) => {
        if (err) return onError('datos')(err);
        if (c?.value) {
          const bytes = base64ToBytes(c.value);
          client.handleData(bytes);
        }
      }),
    );
  }
  subs.push(
    manager.onDeviceDisconnected(deviceId, () => {
      subs.forEach((s) => s.remove());
      client.linkLost();
      if (!closing) {
        handlers.log('info', 'Conexion perdida');
        handlers.onLost(link);
      }
    }),
  );

  try {
    link.info = await client.handshake();
  } catch (e) {
    closing = true;
    return fail(`El sensor no contesta: ${(e as Error).message}`);
  }
  return link;
}
