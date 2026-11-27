/*
 * Cliente del sistema de archivos del sensor (LittleFS u otro), guiado por
 * la configuracion. No sabe nada de BLE: recibe un Transport para escribir
 * en la caracteristica de control y la app le pasa lo que llega por las
 * notificaciones (handleResponse / handleData). Asi se prueba con un sensor
 * simulado (npm test).
 *
 * Una operacion a la vez: cada una espera a que acabe la anterior.
 */

import { concatBytes, crc32, toHex } from './bytes.ts';
import { decodeMessage, encodeMessage, hasField, opcodeOf, type Values } from './codec.ts';
import type { DeviceConfig, MessageSpec } from './config.ts';
import { baseName, joinPath } from './paths.ts';

export interface Transport {
  /* Escribe en la caracteristica de control. */
  write(bytes: Uint8Array): Promise<void>;
  /* Bytes que caben en una escritura (MTU - 3). */
  maxWrite(): number;
}

export class LinkError extends Error {}
export class TimeoutError extends LinkError {
  constructor() {
    super('El sensor no responde (tiempo de espera agotado).');
  }
}
export class CancelledError extends Error {
  constructor() {
    super('Operacion cancelada.');
  }
}
/* Error que manda el sensor (mensaje "error" o "status" distinto de 0). */
export class FsError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}
/* Descarga incoherente. discard: lo recibido ya no sirve, hay que empezar
 * de 0. */
export class IntegrityError extends Error {
  constructor(
    message: string,
    readonly discard: boolean,
  ) {
    super(message);
  }
}

export interface FsEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number | null;
  /* Los demas campos del mensaje (fecha, flags...) tal cual. */
  extra: Values;
}

export interface FsInfo {
  totalBytes: number | null;
  usedBytes: number | null;
  values: Values;
}

export type LogDirection = 'tx' | 'rx' | 'data' | 'info';
export type Logger = (dir: LogDirection, text: string) => void;

/* Bytes de un archivo recibidos hasta ahora: sobrevive a los cortes para
 * reanudar pidiendo desde received. */
export class ReadBuffer {
  private chunks: Uint8Array[] = [];
  received = 0;
  totalSize: number | null = null;

  constructor(readonly path: string) {}

  append(chunk: Uint8Array): void {
    if (this.totalSize !== null && this.received + chunk.length > this.totalSize) {
      throw new IntegrityError('El sensor ha mandado mas bytes de los anunciados.', true);
    }
    this.chunks.push(chunk.slice());
    this.received += chunk.length;
  }

  reset(): void {
    this.chunks = [];
    this.received = 0;
    this.totalSize = null;
  }

  bytes(): Uint8Array {
    const out = concatBytes(this.chunks, this.received);
    this.chunks = [out];
    return out;
  }
}

type Candidate = { kind: string; spec: MessageSpec };

interface Pending {
  opcode: number | null;
  candidates: Candidate[];
  handle: (kind: string, v: Values) => unknown;
  onData?: (bytes: Uint8Array, offset: number | null) => void;
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
  timeoutMs: number;
}

export type Progress = (done: number, total: number | null) => void;

export class FsClient {
  private pending: Pending | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private up = true;
  private cancelRequested = false;
  onChanged: (() => void) | null = null;

  constructor(
    readonly config: DeviceConfig,
    private readonly transport: Transport,
    private readonly log: Logger = () => undefined,
  ) {}

  // -------------------------------------------------------------------------
  // Lo que llega del sensor
  // -------------------------------------------------------------------------

  handleResponse(bytes: Uint8Array): void {
    const order = this.config.byteOrder;
    const changed = this.config.events.changed;
    if (changed && decodeMessage(changed, bytes, order)) {
      this.log('rx', `${toHex(bytes)}  (cambio)`);
      this.onChanged?.();
      return;
    }
    const req = this.pending;
    if (!req) {
      this.log('rx', `${toHex(bytes)}  (sin orden pendiente)`);
      return;
    }
    for (const c of req.candidates) {
      const v = decodeMessage(c.spec, bytes, order);
      if (!v) continue;
      this.log('rx', `${toHex(bytes)}  (${c.kind})`);
      this.dispatch(req, () => req.handle(c.kind, v));
      return;
    }
    const chunk = this.config.operations.read?.chunk;
    if (chunk && req.onData) {
      const v = decodeMessage(chunk, bytes, order);
      if (v) {
        this.dispatch(req, () => req.onData!(v.data as Uint8Array, typeof v.offset === 'number' ? v.offset : null));
        return;
      }
    }
    const errSpec = this.config.messages.error;
    const err = errSpec ? decodeMessage(errSpec, bytes, order) : null;
    if (err && (typeof err.command !== 'number' || req.opcode === null || err.command === req.opcode)) {
      this.log('rx', `${toHex(bytes)}  (error ${err.code})`);
      this.finish(req, this.sensorError(err.code as number));
      return;
    }
    this.log('rx', `${toHex(bytes)}  (no reconocido)`);
  }

  handleData(bytes: Uint8Array): void {
    const req = this.pending;
    if (!req?.onData) return;
    this.dispatch(req, () => req.onData!(bytes, null));
  }

  /* El enlace se ha caido: la orden pendiente falla con LinkError. */
  linkLost(reason = 'Se ha perdido la conexion con el sensor.'): void {
    this.up = false;
    if (this.pending) this.finish(this.pending, new LinkError(reason));
  }

  get connected(): boolean {
    return this.up;
  }

  // -------------------------------------------------------------------------
  // Maquinaria de ordenes
  // -------------------------------------------------------------------------

  private sensorError(code: number): FsError {
    return new FsError(code, this.config.errors[String(code)] ?? `Error del sensor (${code}).`);
  }

  private dispatch(req: Pending, fn: () => unknown): void {
    try {
      const value = fn();
      if (this.pending !== req) return;
      if (value !== undefined) this.finish(req, null, value);
      else this.arm(req);
    } catch (e) {
      this.finish(req, e as Error);
    }
  }

  private arm(req: Pending): void {
    if (req.timer) clearTimeout(req.timer);
    req.timer = setTimeout(() => {
      if (this.pending === req) this.finish(req, new TimeoutError());
    }, req.timeoutMs);
  }

  private finish(req: Pending, err: Error | null, value?: unknown): void {
    if (this.pending !== req) return;
    this.pending = null;
    if (req.timer) clearTimeout(req.timer);
    if (err) req.reject(err);
    else req.resolve(value);
  }

  /* Una operacion entera (puede tener varias ordenes) sin mezclarse con otras. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = () => {
      if (!this.up) return Promise.reject(new LinkError('No hay conexion con el sensor.'));
      this.cancelRequested = false;
      return fn();
    };
    const result = this.chain.then(run, run);
    this.chain = result.catch(() => undefined);
    return result;
  }

  private async writeRaw(bytes: Uint8Array): Promise<void> {
    this.log('tx', toHex(bytes));
    try {
      await this.transport.write(bytes);
    } catch (e) {
      throw new LinkError(`No se pudo enviar la orden: ${(e as Error).message}`);
    }
  }

  /* Escribe y entrega cada respuesta a handle hasta que devuelva algo
   * distinto de undefined o lance. */
  private send<T>(
    bytes: Uint8Array,
    candidates: Candidate[],
    handle: (kind: string, v: Values) => T | undefined,
    opts: { timeoutMs?: number; onData?: Pending['onData'] } = {},
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const req: Pending = {
        opcode: bytes.length ? bytes[0] : null,
        candidates,
        handle,
        onData: opts.onData,
        resolve: resolve as (v: unknown) => void,
        reject,
        timer: null,
        timeoutMs: opts.timeoutMs ?? this.config.connection.commandTimeoutMs,
      };
      this.pending = req;
      this.arm(req);
      this.writeRaw(bytes).catch((e: Error) => this.finish(req, e));
    });
  }

  private encode(spec: MessageSpec, values: Values): Uint8Array {
    return encodeMessage(spec, values, this.config.byteOrder);
  }

  private checkPath(path: string): void {
    if (path.length > this.config.fs.maxPathLength) {
      throw new FsError(-36, `La ruta "${path}" pasa de ${this.config.fs.maxPathLength} caracteres.`);
    }
  }

  /* Orden con una sola respuesta de estado (0 = bien). */
  private sendStatus(request: MessageSpec, values: Values, reply?: MessageSpec): Promise<true> {
    const spec = reply ?? this.config.messages.result;
    if (!spec) throw new Error('Falta messages.result en la configuracion.');
    const bytes = this.encode(request, values);
    const opcode = opcodeOf(request);
    return this.send(bytes, [{ kind: 'result', spec }], (_k, v) => {
      if (typeof v.command === 'number' && opcode !== null && v.command !== opcode) return undefined;
      const status = Number(v.status);
      if (status !== 0) throw this.sensorError(status);
      return true as const;
    });
  }

  // -------------------------------------------------------------------------
  // Operaciones
  // -------------------------------------------------------------------------

  get supports() {
    const o = this.config.operations;
    return {
      info: !!o.info,
      read: !!o.read,
      cancel: !!o.cancel,
      delete: !!o.delete,
      mkdir: !!o.mkdir,
      rename: !!o.rename,
      write: !!o.write,
    };
  }

  /* Primera orden tras conectar. La suscripcion a las notificaciones se
   * activa por detras: se reintenta por si la orden llega antes. */
  async handshake(): Promise<FsInfo | null> {
    const { handshakeRetries, handshakeTimeoutMs } = this.config.connection;
    let last: Error | null = null;
    for (let i = 0; i < handshakeRetries; i++) {
      try {
        if (this.config.operations.info) return await this.info(handshakeTimeoutMs);
        await this.list(this.config.fs.root, handshakeTimeoutMs);
        return null;
      } catch (e) {
        last = e as Error;
        if (!(e instanceof TimeoutError)) break;
      }
    }
    throw last ?? new TimeoutError();
  }

  info(timeoutMs?: number): Promise<FsInfo | null> {
    const op = this.config.operations.info;
    if (!op) return Promise.resolve(null);
    return this.serial(() =>
      this.send(this.encode(op.request, {}), [{ kind: 'info', spec: op.reply }], (_k, v) => ({
        totalBytes: typeof v.totalBytes === 'number' ? v.totalBytes : null,
        usedBytes: typeof v.usedBytes === 'number' ? v.usedBytes : null,
        values: v,
      }), { timeoutMs }),
    );
  }

  list(path: string, timeoutMs?: number): Promise<FsEntry[]> {
    const op = this.config.operations.list;
    const { fs } = this.config;
    return this.serial(async () => {
      this.checkPath(path);
      const entries: FsEntry[] = [];
      return this.send(
        this.encode(op.request, { path }),
        [
          { kind: 'item', spec: op.item },
          { kind: 'end', spec: op.end },
        ],
        (kind, v) => {
          if (kind === 'end') return entries;
          const raw = String(v.name);
          const name = baseName(raw, fs.separator);
          if (!name || name === '.' || name === '..') return undefined;
          const { name: _n, type, size, ...extra } = v;
          const isDir =
            typeof type === 'number' ? type === fs.entryTypes.dir : raw.endsWith(fs.separator);
          entries.push({
            name,
            path: joinPath(path, name, fs.separator),
            isDir,
            size: typeof size === 'number' && !isDir ? size : null,
            extra,
          });
          return undefined;
        },
        { timeoutMs },
      );
    });
  }

  /*
   * Descarga en buf desde buf.received (si el sensor admite offset) hasta el
   * final y comprueba tamano y CRC. Tras un LinkError se puede volver a
   * llamar con el mismo buf para seguir donde se quedo.
   */
  read(buf: ReadBuffer, onProgress?: Progress): Promise<Uint8Array> {
    const op = this.config.operations.read;
    const { fs } = this.config;
    if (!op) return Promise.reject(new Error('El dispositivo no admite descargar.'));
    return this.serial(async () => {
      this.checkPath(buf.path);
      if (!fs.readSupportsOffset) buf.reset();
      const offset = buf.received;
      return this.send(
        this.encode(op.request, { path: buf.path, offset }),
        [
          { kind: 'start', spec: op.start },
          { kind: 'end', spec: op.end },
        ],
        (kind, v) => {
          if (kind === 'start') {
            if (typeof v.offset === 'number' && v.offset !== offset) {
              throw new IntegrityError(`El sensor empieza en el byte ${v.offset} y se pidio el ${offset}.`, false);
            }
            const size = Number(v.size);
            if (buf.totalSize !== null && size !== buf.totalSize) {
              throw new IntegrityError('El archivo ha cambiado en el sensor desde el primer intento.', true);
            }
            buf.totalSize = size;
            onProgress?.(buf.received, size);
            return undefined;
          }
          const size = typeof v.size === 'number' ? v.size : buf.totalSize;
          if (size !== null && buf.received !== size) {
            throw new IntegrityError(`Tamano incorrecto: llegaron ${buf.received} bytes de ${size}.`, true);
          }
          const data = buf.bytes();
          if (fs.integrity === 'crc32' && typeof v.crc32 === 'number' && crc32(data) !== v.crc32 >>> 0) {
            throw new IntegrityError('CRC incorrecto: el archivo no coincide con el del sensor.', true);
          }
          return data;
        },
        {
          onData: (chunk, chunkOffset) => {
            if (chunkOffset !== null && chunkOffset !== buf.received) {
              throw new IntegrityError(`Trozo en el byte ${chunkOffset}, se esperaba el ${buf.received}.`, false);
            }
            buf.append(chunk);
            onProgress?.(buf.received, buf.totalSize);
            return undefined;
          },
        },
      );
    });
  }

  /*
   * Corta la descarga o la subida en curso. Si la configuracion tiene
   * "cancel" se avisa al sensor; si no, habra que desconectar para que deje
   * de mandar. Devuelve si se ha avisado al sensor.
   */
  async cancel(): Promise<boolean> {
    this.cancelRequested = true;
    const req = this.pending;
    if (req) this.finish(req, new CancelledError());
    const op = this.config.operations.cancel;
    if (!op || !this.up) return false;
    await this.writeRaw(this.encode(op.request, {})).catch(() => undefined);
    return true;
  }

  remove(path: string): Promise<true> {
    const op = this.config.operations.delete;
    if (!op) return Promise.reject(new Error('El dispositivo no admite borrar.'));
    return this.serial(async () => {
      this.checkPath(path);
      return this.sendStatus(op.request, { path }, op.reply);
    });
  }

  mkdir(path: string): Promise<true> {
    const op = this.config.operations.mkdir;
    if (!op) return Promise.reject(new Error('El dispositivo no admite crear carpetas.'));
    return this.serial(async () => {
      this.checkPath(path);
      return this.sendStatus(op.request, { path }, op.reply);
    });
  }

  rename(from: string, to: string): Promise<true> {
    const op = this.config.operations.rename;
    if (!op) return Promise.reject(new Error('El dispositivo no admite renombrar.'));
    return this.serial(async () => {
      this.checkPath(from);
      this.checkPath(to);
      return this.sendStatus(op.request, { from, to }, op.reply);
    });
  }

  /* Bytes de archivo que caben en cada trozo de subida. */
  writeChunkSize(): number {
    const op = this.config.operations.write;
    if (!op) return 0;
    const overhead = this.encode(op.chunk, { offset: 0, data: new Uint8Array(0) }).length;
    return this.transport.maxWrite() - overhead;
  }

  write(path: string, data: Uint8Array, onProgress?: Progress): Promise<true> {
    const op = this.config.operations.write;
    if (!op) return Promise.reject(new Error('El dispositivo no admite subir archivos.'));
    return this.serial(async () => {
      this.checkPath(path);
      const size = data.length;
      await this.sendStatus(op.start, { path, size });
      const step = this.writeChunkSize();
      if (step <= 0) throw new Error('La MTU es demasiado pequena para subir archivos.');
      const result = this.config.messages.result!;
      const chunkOpcode = opcodeOf(op.chunk);
      let index = 0;
      for (let offset = 0; offset < size; offset += step) {
        if (this.cancelRequested) throw new CancelledError();
        if (!this.up) throw new LinkError('Se ha perdido la conexion con el sensor.');
        const bytes = this.encode(op.chunk, { offset, data: data.subarray(offset, offset + step) });
        index++;
        const last = offset + step >= size;
        if (op.ackEveryChunks > 0 && (index % op.ackEveryChunks === 0 || last)) {
          await this.send(bytes, [{ kind: 'result', spec: result }], (_k, v) => {
            if (typeof v.command === 'number' && chunkOpcode !== null && v.command !== chunkOpcode) return undefined;
            if (Number(v.status) !== 0) throw this.sensorError(Number(v.status));
            return true;
          });
        } else {
          await this.writeRaw(bytes);
        }
        onProgress?.(Math.min(size, offset + step), size);
      }
      onProgress?.(size, size);
      const endValues: Values = { size };
      if (hasField(op.end, 'crc32')) endValues.crc32 = crc32(data);
      return this.sendStatus(op.end, endValues);
    });
  }
}
