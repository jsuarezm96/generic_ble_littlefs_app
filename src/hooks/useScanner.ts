import { useCallback, useEffect, useRef, useState } from 'react';
import { State } from 'react-native-ble-plx';

import { advertOf, getManager, requestBlePermissions, startScan as startBleScan, stopScan as stopBleScan } from '../ble/ble';
import type { DeviceConfig } from '../core/config';
import { matchesScanFilter } from '../core/scanFilter';

export interface FoundDevice {
  id: string;
  name: string | null;
  rssi: number | null;
  serviceUuids: string[];
  manufacturerId: number | null;
  /* Cumple los filtros de config.scan. */
  matches: boolean;
  lastSeen: number;
}

const FLUSH_MS = 500;

export function useScanner(config: DeviceConfig) {
  const [scanning, setScanning] = useState(false);
  const [devices, setDevices] = useState<FoundDevice[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [waitMs, setWaitMs] = useState<number | null>(null);
  const [bleState, setBleState] = useState<State>(State.Unknown);

  const found = useRef(new Map<string, FoundDevice>());
  const flushTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const sub = getManager().onStateChange(setBleState, true);
    return () => sub.remove();
  }, []);

  const clearTimers = () => {
    if (flushTimer.current) clearInterval(flushTimer.current);
    if (stopTimer.current) clearTimeout(stopTimer.current);
    flushTimer.current = null;
    stopTimer.current = null;
  };

  const flush = useCallback(() => {
    const now = Date.now();
    for (const [id, d] of found.current) {
      if (now - d.lastSeen > config.scan.forgetAfterMs) found.current.delete(id);
    }
    setDevices([...found.current.values()].sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999)));
  }, [config.scan.forgetAfterMs]);

  const stopScan = useCallback(() => {
    clearTimers();
    void stopBleScan();
    setScanning(false);
    setWaitMs(null);
  }, []);

  const startScan = useCallback(async () => {
    setError(null);
    if (!(await requestBlePermissions())) {
      setError('Sin permiso de Bluetooth no se puede buscar.');
      return;
    }
    found.current.clear();
    setDevices([]);
    clearTimers();
    setScanning(true);

    startBleScan(
      (err, device) => {
        if (err) {
          setError(`Error al buscar: ${err.message}`);
          setScanning(false);
          return;
        }
        if (!device) return;
        const ad = advertOf(device);
        const prev = found.current.get(device.id);
        // El nombre y el UUID pueden llegar en paquetes distintos: se juntan.
        const merged = {
          ...ad,
          localName: ad.localName ?? prev?.name ?? null,
          serviceUuids: [...new Set([...(prev?.serviceUuids ?? []), ...ad.serviceUuids])],
          manufacturerId: ad.manufacturerId ?? prev?.manufacturerId ?? null,
        };
        found.current.set(device.id, {
          id: device.id,
          name: merged.localName ?? merged.name,
          rssi: ad.rssi,
          serviceUuids: merged.serviceUuids,
          manufacturerId: merged.manufacturerId,
          matches: matchesScanFilter(config.scan, merged),
          lastSeen: Date.now(),
        });
      },
      (ms) => setWaitMs(ms),
    )
      .then(() => setWaitMs(null))
      .catch((e: Error) => {
        setError(`Error al buscar: ${e.message}`);
        setScanning(false);
      });

    flushTimer.current = setInterval(flush, FLUSH_MS);
    if (config.scan.durationMs > 0) stopTimer.current = setTimeout(stopScan, config.scan.durationMs);
  }, [config.scan, flush, stopScan]);

  useEffect(() => stopScan, [stopScan]);

  return { scanning, devices, error, waitMs, bleState, startScan, stopScan };
}
