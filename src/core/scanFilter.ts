/* Que dispositivos del escaneo se muestran, segun config.scan. */

import { type DeviceConfig, normalizeUuid } from './config.ts';

export interface Advert {
  /* Nombre del anuncio recibido. */
  localName: string | null;
  /* Nombre que el sistema tiene guardado para esa direccion. */
  name: string | null;
  serviceUuids: string[];
  /* Los dos primeros bytes (LE) de los datos de fabricante. */
  manufacturerId: number | null;
  rssi: number | null;
}

/* Pasa si cumple ALGUNO de los filtros (nombre, servicio o fabricante) y
 * el RSSI minimo. Sin filtros, pasan todos. */
export function matchesScanFilter(scan: DeviceConfig['scan'], ad: Advert): boolean {
  if (ad.rssi !== null && ad.rssi < scan.minRssi) return false;
  const { namePrefixes, serviceUuids, manufacturerIds } = scan;
  if (!namePrefixes.length && !serviceUuids.length && !manufacturerIds.length) return true;
  const names = [ad.localName, ad.name].filter((n): n is string => !!n);
  if (namePrefixes.some((p) => names.some((n) => n.startsWith(p)))) return true;
  const uuids = ad.serviceUuids.map(normalizeUuid);
  if (serviceUuids.some((u) => uuids.includes(u))) return true;
  return ad.manufacturerId !== null && manufacturerIds.includes(ad.manufacturerId);
}
