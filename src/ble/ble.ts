import { PermissionsAndroid, Platform } from 'react-native';
import { BleError, BleManager, Device, ScanMode } from 'react-native-ble-plx';

import { base64ToBytes } from '../core/bytes';
import type { Advert } from '../core/scanFilter';
import { pruneScanStarts, scanThrottleDelay } from '../core/scanThrottle';

/* Un solo BleManager para toda la app: solo puede haber un escaneo a la vez. */
let sharedManager: BleManager | null = null;

export function getManager(): BleManager {
  if (!sharedManager) sharedManager = new BleManager();
  return sharedManager;
}

export async function requestBlePermissions(): Promise<boolean> {
  // iOS pide el permiso la primera vez que se usa el Bluetooth.
  if (Platform.OS !== 'android') return true;
  if (Number(Platform.Version) >= 31) {
    const result = await PermissionsAndroid.requestMultiple([
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
      PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
    ]);
    return Object.values(result).every((r) => r === PermissionsAndroid.RESULTS.GRANTED);
  }
  const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION);
  return result === PermissionsAndroid.RESULTS.GRANTED;
}

/* Lo que interesa del anuncio para filtrar y mostrar. */
export function advertOf(d: Device): Advert {
  let manufacturerId: number | null = null;
  if (d.manufacturerData) {
    const b = base64ToBytes(d.manufacturerData);
    if (b.length >= 2) manufacturerId = b[0] | (b[1] << 8);
  }
  return {
    localName: d.localName ?? null,
    name: d.name ?? null,
    serviceUuids: (d.serviceUUIDs ?? []).map((u) => u.toLowerCase()),
    manufacturerId,
    rssi: d.rssi ?? null,
  };
}

let scanStarts: number[] = [];
/* Cambia con cada inicio o parada: un inicio que esperaba por el limite y ve
 * otro token ya no arranca. */
let scanToken = 0;

export type ScanListener = (error: BleError | null, device: Device | null) => void;

/*
 * Escaneo activo sin filtro de servicio (el nombre puede venir solo en la
 * respuesta al escaneo y el UUID solo en el anuncio). Para antes el que
 * hubiera: ble-plx no lo hace. Android deja sin resultados, sin avisar, a la
 * app que empieza mas de 5 escaneos en 30 s: si hace falta se espera y se
 * avisa con onThrottled(ms). Devuelve false si se paro mientras esperaba.
 */
export async function startScan(listener: ScanListener, onThrottled?: (waitMs: number) => void): Promise<boolean> {
  const token = ++scanToken;
  const manager = getManager();
  await manager.stopDeviceScan().catch(() => undefined);

  const wait = scanThrottleDelay(scanStarts, Date.now());
  if (wait > 0) {
    onThrottled?.(wait);
    await new Promise((r) => setTimeout(r, wait));
    if (token !== scanToken) return false;
  }

  scanStarts = [...pruneScanStarts(scanStarts, Date.now()), Date.now()];
  await manager.startDeviceScan(
    null,
    { allowDuplicates: true, scanMode: ScanMode.LowLatency, legacyScan: true },
    (err, device) => {
      if (token === scanToken) listener(err, device);
    },
  );
  return true;
}

export async function stopScan(): Promise<void> {
  scanToken++;
  await getManager()
    .stopDeviceScan()
    .catch(() => undefined);
}
