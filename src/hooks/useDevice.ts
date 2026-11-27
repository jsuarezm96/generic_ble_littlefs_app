import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useCallback, useEffect, useRef, useState } from 'react';

import { type Link, openLink } from '../ble/bleLink';
import { getManager, stopScan } from '../ble/ble';
import type { DeviceConfig } from '../core/config';
import {
  CancelledError,
  type FsEntry,
  type FsInfo,
  IntegrityError,
  LinkError,
  type LogDirection,
  ReadBuffer,
} from '../core/fsClient';
import { joinPath, parentPath } from '../core/paths';
import { TransferRate, remainingSeconds } from '../core/transferRate';
import { type LocalFile, pickLocalFile, saveDownload } from '../storage/downloads';

export type DevicePhase = 'idle' | 'connecting' | 'connected' | 'reconnecting';

export interface Transfer {
  kind: 'download' | 'upload';
  path: string;
  done: number;
  total: number | null;
  bytesPerSecond: number | null;
  remainingS: number | null;
  cancelling: boolean;
}

export interface LogLine {
  at: number;
  dir: LogDirection;
  text: string;
}

const LOG_MAX = 300;
const LOG_FLUSH_MS = 300;
const PROGRESS_MS = 150;
/* Intentos con tamano o CRC mal antes de rendirse. */
const MAX_BAD_DOWNLOADS = 2;
const KEEP_AWAKE_TAG = 'transfer';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function getClient(linkRef: { current: Link | null }) {
  const l = linkRef.current;
  if (!l || !l.client.connected) throw new LinkError('No hay conexion con el sensor.');
  return l.client;
}

export function useDevice(config: DeviceConfig) {
  const [phase, setPhase] = useState<DevicePhase>('idle');
  const [device, setDevice] = useState<{ id: string; name: string } | null>(null);
  const [info, setInfo] = useState<FsInfo | null>(null);
  const [mtu, setMtu] = useState<number | null>(null);
  const [cwd, setCwd] = useState(config.fs.root);
  const [entries, setEntries] = useState<FsEntry[]>([]);
  const [listing, setListing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [transfer, setTransfer] = useState<Transfer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [log, setLog] = useState<LogLine[]>([]);

  const linkRef = useRef<Link | null>(null);
  const deviceRef = useRef<{ id: string; name: string } | null>(null);
  const cwdRef = useRef(config.fs.root);
  const transferring = useRef(false);
  const cancelRequested = useRef(false);
  const logBuf = useRef<LogLine[]>([]);
  const logDirty = useRef(false);
  const progressAt = useRef(0);
  const unmounted = useRef(false);

  useEffect(() => {
    const t = setInterval(() => {
      if (!logDirty.current) return;
      logDirty.current = false;
      setLog([...logBuf.current]);
    }, LOG_FLUSH_MS);
    return () => {
      clearInterval(t);
      unmounted.current = true;
      void linkRef.current?.close();
    };
  }, []);

  const addLog = useCallback((dir: LogDirection, text: string) => {
    logBuf.current.push({ at: Date.now(), dir, text });
    if (logBuf.current.length > LOG_MAX) logBuf.current.splice(0, logBuf.current.length - LOG_MAX);
    logDirty.current = true;
  }, []);

  const clearLog = useCallback(() => {
    logBuf.current = [];
    setLog([]);
  }, []);

  // -------------------------------------------------------------------------
  // Listado
  // -------------------------------------------------------------------------

  const loadDir = useCallback(async (path: string) => {
    setListing(true);
    try {
      const list = await getClient(linkRef).list(path);
      list.sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name));
      cwdRef.current = path;
      setCwd(path);
      setEntries(list);
      setError(null);
    } catch (e) {
      setError(`No se pudo leer ${path}: ${(e as Error).message}`);
    } finally {
      setListing(false);
    }
  }, []);

  const refresh = useCallback(async () => {
    if (transferring.current) return;
    await loadDir(cwdRef.current);
    const c = linkRef.current?.client;
    if (c?.supports.info) {
      const i = await c.info().catch(() => null);
      if (i) setInfo(i);
    }
  }, [loadDir]);

  const openDir = useCallback((entry: FsEntry) => loadDir(entry.path), [loadDir]);
  const goUp = useCallback(
    () => loadDir(parentPath(cwdRef.current, config.fs.root, config.fs.separator)),
    [config.fs.root, config.fs.separator, loadDir],
  );

  // -------------------------------------------------------------------------
  // Conexion
  // -------------------------------------------------------------------------

  const attach = useCallback(
    async (id: string) => {
      const link = await openLink(config, id, {
        log: addLog,
        onLost: (l) => {
          if (linkRef.current !== l || unmounted.current) return;
          // En plena transferencia la reconexion la lleva su bucle.
          if (transferring.current) return;
          setPhase('idle');
          setNotice('Se ha perdido la conexion con el sensor.');
        },
      });
      link.client.onChanged = () => void refresh();
      linkRef.current = link;
      setInfo(link.info);
      setMtu(link.mtu);
      return link;
    },
    [addLog, config, refresh],
  );

  const connect = useCallback(
    async (dev: { id: string; name: string | null }) => {
      await stopScan();
      const d = { id: dev.id, name: dev.name ?? dev.id };
      deviceRef.current = d;
      setDevice(d);
      setError(null);
      setNotice(null);
      setEntries([]);
      setPhase('connecting');
      try {
        await attach(dev.id);
        setPhase('connected');
        await loadDir(config.fs.root);
      } catch (e) {
        await getManager().cancelDeviceConnection(dev.id).catch(() => undefined);
        setError(`No se pudo conectar: ${(e as Error).message}`);
        setPhase('idle');
      }
    },
    [attach, config.fs.root, loadDir],
  );

  const disconnect = useCallback(async () => {
    cancelRequested.current = true;
    const l = linkRef.current;
    linkRef.current = null;
    await l?.close();
    deviceRef.current = null;
    setDevice(null);
    setInfo(null);
    setEntries([]);
    setTransfer(null);
    setPhase('idle');
  }, []);

  /* Vuelve a conectar al mismo sensor durante reconnectWindowMs. */
  const reconnect = useCallback(async (): Promise<boolean> => {
    const d = deviceRef.current;
    if (!d) return false;
    setPhase('reconnecting');
    const { reconnectWindowMs, reconnectRetryMs } = config.connection;
    const until = Date.now() + reconnectWindowMs;
    while (Date.now() < until && !cancelRequested.current && !unmounted.current) {
      try {
        await getManager().cancelDeviceConnection(d.id).catch(() => undefined);
        await attach(d.id);
        setPhase('connected');
        return true;
      } catch {
        await sleep(reconnectRetryMs);
      }
    }
    return false;
  }, [attach, config.connection]);

  // -------------------------------------------------------------------------
  // Transferencias
  // -------------------------------------------------------------------------

  const runTransfer = useCallback(async <T>(t: Transfer, fn: (progress: (done: number, total: number | null) => void) => Promise<T>) => {
    transferring.current = true;
    cancelRequested.current = false;
    setBusy(true);
    setError(null);
    setNotice(null);
    const rate = new TransferRate();
    let cur = { ...t };
    setTransfer(cur);
    await activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => undefined);
    const progress = (done: number, total: number | null) => {
      const now = Date.now();
      rate.add(now, done);
      if (now - progressAt.current < PROGRESS_MS && done !== total) return;
      progressAt.current = now;
      const bps = rate.bytesPerSecond();
      cur = { ...cur, done, total, bytesPerSecond: bps, remainingS: remainingSeconds(done, total, bps) };
      setTransfer(cur);
    };
    try {
      return await fn(progress);
    } finally {
      transferring.current = false;
      deactivateKeepAwake(KEEP_AWAKE_TAG);
      setTransfer(null);
      setBusy(false);
    }
  }, []);

  const download = useCallback(
    async (entry: FsEntry): Promise<LocalFile | null> => {
      const d = deviceRef.current;
      if (!d || transferring.current) return null;
      const buf = new ReadBuffer(entry.path);
      const base: Transfer = {
        kind: 'download',
        path: entry.path,
        done: 0,
        total: entry.size,
        bytesPerSecond: null,
        remainingS: null,
        cancelling: false,
      };
      try {
        const data = await runTransfer(base, async (progress) => {
          let bad = 0;
          for (;;) {
            try {
              return await getClient(linkRef).read(buf, progress);
            } catch (e) {
              if (cancelRequested.current || e instanceof CancelledError) throw new CancelledError();
              if (e instanceof IntegrityError) {
                if (e.discard) buf.reset();
                if (++bad >= MAX_BAD_DOWNLOADS) throw e;
                addLog('info', `${e.message} Se repite la descarga.`);
                // El sensor puede seguir mandando: enlace nuevo.
                await linkRef.current?.close();
                if (!(await reconnect())) throw e;
                continue;
              }
              if (e instanceof LinkError) {
                addLog('info', `Corte en el byte ${buf.received}: reconectando`);
                if (!(await reconnect())) {
                  throw new LinkError('Se perdio la conexion y no se pudo reconectar.');
                }
                if (!config.fs.readSupportsOffset) buf.reset();
                continue;
              }
              throw e;
            }
          }
        });
        const saved = saveDownload(d.name, entry.path, data, config.fs.separator);
        setNotice(`Descargado ${entry.path} (${data.length} bytes).`);
        return saved;
      } catch (e) {
        if (e instanceof CancelledError) setNotice('Descarga cancelada.');
        else setError(`No se pudo descargar ${entry.path}: ${(e as Error).message}`);
        if (!linkRef.current?.client.connected) setPhase('idle');
        return null;
      }
    },
    [addLog, config.fs.readSupportsOffset, config.fs.separator, reconnect, runTransfer],
  );

  const upload = useCallback(async () => {
    if (transferring.current) return;
    let picked: { name: string; bytes: Uint8Array } | null;
    try {
      picked = await pickLocalFile();
    } catch (e) {
      setError(`No se pudo abrir el archivo: ${(e as Error).message}`);
      return;
    }
    if (!picked) return;
    const path = joinPath(cwdRef.current, picked.name, config.fs.separator);
    const file = picked;
    try {
      await runTransfer(
        { kind: 'upload', path, done: 0, total: file.bytes.length, bytesPerSecond: null, remainingS: null, cancelling: false },
        (progress) => getClient(linkRef).write(path, file.bytes, progress),
      );
      setNotice(`Subido ${path} (${file.bytes.length} bytes).`);
    } catch (e) {
      if (e instanceof CancelledError) setNotice('Subida cancelada (el archivo puede quedar a medias en el sensor).');
      else setError(`No se pudo subir ${path}: ${(e as Error).message}`);
    }
    if (linkRef.current?.client.connected) await refresh();
    else setPhase('idle');
  }, [config.fs.separator, refresh, runTransfer]);

  const cancelTransfer = useCallback(async () => {
    if (!transferring.current) return;
    cancelRequested.current = true;
    setTransfer((t) => (t ? { ...t, cancelling: true } : t));
    const told = await linkRef.current?.client.cancel();
    if (!told) {
      // Sin orden de cancelar el sensor seguiria mandando: se reconecta.
      addLog('info', 'Sin orden "cancel": se corta el enlace');
      const d = deviceRef.current;
      await linkRef.current?.close();
      if (d) {
        cancelRequested.current = false;
        await reconnect();
        await loadDir(cwdRef.current);
      }
    }
  }, [addLog, loadDir, reconnect]);

  // -------------------------------------------------------------------------
  // Borrar, crear, renombrar
  // -------------------------------------------------------------------------

  const runOp = useCallback(
    async (what: string, fn: () => Promise<unknown>) => {
      if (transferring.current) return false;
      setBusy(true);
      setError(null);
      try {
        await fn();
        await refresh();
        return true;
      } catch (e) {
        setError(`${what}: ${(e as Error).message}`);
        return false;
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  const remove = useCallback(
    (entry: FsEntry) => runOp(`No se pudo borrar ${entry.path}`, () => getClient(linkRef).remove(entry.path)),
    [runOp],
  );

  const mkdir = useCallback(
    (name: string) => {
      const path = joinPath(cwdRef.current, name.trim(), config.fs.separator);
      return runOp(`No se pudo crear ${path}`, () => getClient(linkRef).mkdir(path));
    },
    [config.fs.separator, runOp],
  );

  const rename = useCallback(
    (entry: FsEntry, name: string) => {
      const to = joinPath(parentPath(entry.path, config.fs.root, config.fs.separator), name.trim(), config.fs.separator);
      return runOp(`No se pudo renombrar ${entry.path}`, () => getClient(linkRef).rename(entry.path, to));
    },
    [config.fs.root, config.fs.separator, runOp],
  );

  const supports = linkRef.current?.client.supports ?? null;

  return {
    phase,
    device,
    info,
    mtu,
    cwd,
    entries,
    listing,
    busy,
    transfer,
    error,
    notice,
    log,
    supports,
    connect,
    disconnect,
    refresh,
    openDir,
    goUp,
    download,
    upload,
    cancelTransfer,
    remove,
    mkdir,
    rename,
    clearError: () => setError(null),
    clearNotice: () => setNotice(null),
    clearLog,
  };
}

export type DeviceApi = ReturnType<typeof useDevice>;
