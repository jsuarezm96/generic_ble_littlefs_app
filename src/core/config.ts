/*
 * Configuracion del dispositivo (config/device.json): escaneo, UUIDs,
 * tiempos y el formato de cada mensaje binario. validateConfig() comprueba
 * el JSON y lo devuelve normalizado (hex -> numero, UUIDs en minusculas,
 * valores por defecto). Sin React Native: lo usan la app, los tests y
 * scripts/checkConfig.ts.
 */

export type IntType = 'u8' | 'u16' | 'u32' | 'i8' | 'i16' | 'i32';
export type FieldType = IntType | 'string' | 'bytes';
/* Prefijo u8/u16, terminado en 0 ("zero"), hasta el final ("rest") o fijo. */
export type LengthSpec = 'u8' | 'u16' | 'zero' | 'rest' | number;

export interface FieldSpec {
  name?: string;
  type: FieldType;
  /* Constante: se escribe tal cual y, al leer, tiene que coincidir. */
  value?: number;
  length?: LengthSpec;
}
export type MessageSpec = FieldSpec[];

export interface ReadOp {
  request: MessageSpec;
  start: MessageSpec;
  end: MessageSpec;
  /* Datos dentro de mensajes de la caracteristica de respuesta (campo
   * "data"). Sin el, los datos llegan crudos por gatt.data. */
  chunk?: MessageSpec;
}

export interface WriteOp {
  start: MessageSpec;
  chunk: MessageSpec;
  end: MessageSpec;
  /* 0: el control de flujo es la escritura con respuesta. N: el sensor
   * manda "result" cada N trozos. */
  ackEveryChunks: number;
}

/* Operacion de una sola respuesta: "reply" propio o messages.result. */
export interface SimpleOp {
  request: MessageSpec;
  reply?: MessageSpec;
}

export interface DeviceConfig {
  configVersion: 1;
  name: string;
  scan: {
    namePrefixes: string[];
    serviceUuids: string[];
    manufacturerIds: number[];
    minRssi: number;
    durationMs: number;
    forgetAfterMs: number;
    allowShowAll: boolean;
  };
  connection: {
    mtu: number;
    connectTimeoutMs: number;
    commandTimeoutMs: number;
    handshakeRetries: number;
    handshakeTimeoutMs: number;
    reconnectWindowMs: number;
    reconnectRetryMs: number;
  };
  gatt: {
    service: string;
    control: { uuid: string; write: 'withResponse' | 'withoutResponse' };
    response: { uuid: string };
    data?: { uuid: string };
  };
  byteOrder: 'little' | 'big';
  fs: {
    root: string;
    separator: string;
    maxPathLength: number;
    entryTypes: { file: number; dir: number };
    integrity: 'crc32' | 'none';
    readSupportsOffset: boolean;
  };
  messages: { result?: MessageSpec; error?: MessageSpec };
  operations: {
    info?: { request: MessageSpec; reply: MessageSpec };
    list: { request: MessageSpec; item: MessageSpec; end: MessageSpec };
    read?: ReadOp;
    cancel?: { request: MessageSpec };
    delete?: SimpleOp;
    mkdir?: SimpleOp;
    rename?: SimpleOp;
    write?: WriteOp;
  };
  events: { changed?: MessageSpec };
  errors: Record<string, string>;
}

export type ValidationResult = { ok: true; config: DeviceConfig } | { ok: false; errors: string[] };

const INT_TYPES: IntType[] = ['u8', 'u16', 'u32', 'i8', 'i16', 'i32'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHORT_UUID_RE = /^[0-9a-f]{4}$|^[0-9a-f]{8}$/;

export const INT_RANGE: Record<IntType, [number, number]> = {
  u8: [0, 0xff],
  u16: [0, 0xffff],
  u32: [0, 0xffffffff],
  i8: [-0x80, 0x7f],
  i16: [-0x8000, 0x7fff],
  i32: [-0x80000000, 0x7fffffff],
};

/* UUID corto (16 o 32 bits) a 128 bits con la base de Bluetooth. */
export function normalizeUuid(uuid: string): string {
  const u = uuid.trim().toLowerCase();
  if (SHORT_UUID_RE.test(u)) return `${u.padStart(8, '0')}-0000-1000-8000-00805f9b34fb`;
  return u;
}

/* Numero o texto "0x1F" / "31". */
function parseNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const s = v.trim();
    if (/^-?0x[0-9a-f]+$/i.test(s)) {
      const neg = s.startsWith('-');
      const n = parseInt(s.replace(/^-?0x/i, ''), 16);
      return neg ? -n : n;
    }
    if (/^-?\d+$/.test(s)) return parseInt(s, 10);
  }
  return null;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

class Checker {
  errors: string[] = [];

  fail(path: string, msg: string): void {
    this.errors.push(`${path}: ${msg}`);
  }

  obj(v: unknown, path: string, required = true): Record<string, unknown> | undefined {
    if (v === undefined && !required) return undefined;
    if (!isObject(v)) {
      this.fail(path, 'tiene que ser un objeto');
      return undefined;
    }
    return v;
  }

  str(v: unknown, path: string, def?: string): string {
    if (v === undefined && def !== undefined) return def;
    if (typeof v !== 'string' || v.length === 0) {
      this.fail(path, 'tiene que ser un texto');
      return def ?? '';
    }
    return v;
  }

  num(v: unknown, path: string, def: number, min = -Infinity, max = Infinity): number {
    if (v === undefined) return def;
    const n = parseNumber(v);
    if (n === null || n < min || n > max) {
      this.fail(path, `tiene que ser un numero entre ${min} y ${max}`);
      return def;
    }
    return n;
  }

  bool(v: unknown, path: string, def: boolean): boolean {
    if (v === undefined) return def;
    if (typeof v !== 'boolean') {
      this.fail(path, 'tiene que ser true o false');
      return def;
    }
    return v;
  }

  uuid(v: unknown, path: string): string {
    const s = this.str(v, path);
    const u = normalizeUuid(s);
    if (s && !UUID_RE.test(u)) this.fail(path, `UUID no valido "${s}"`);
    return u;
  }

  list<T>(v: unknown, path: string, item: (x: unknown, p: string) => T): T[] {
    if (v === undefined) return [];
    if (!Array.isArray(v)) {
      this.fail(path, 'tiene que ser una lista');
      return [];
    }
    return v.map((x, i) => item(x, `${path}[${i}]`));
  }

  message(v: unknown, path: string, opts: { needConst?: boolean; need?: string[] } = {}): MessageSpec {
    if (!Array.isArray(v) || v.length === 0) {
      this.fail(path, 'tiene que ser una lista de campos');
      return [];
    }
    const names = new Set<string>();
    const fields: MessageSpec = [];
    v.forEach((raw, i) => {
      const p = `${path}[${i}]`;
      const f = this.obj(raw, p);
      if (!f) return;
      const type = f.type as FieldType;
      if (![...INT_TYPES, 'string', 'bytes'].includes(type)) {
        this.fail(p, `tipo "${String(f.type)}" desconocido (u8, u16, u32, i8, i16, i32, string, bytes)`);
        return;
      }
      const field: FieldSpec = { type };
      if (f.name !== undefined) {
        field.name = this.str(f.name, `${p}.name`);
        if (names.has(field.name)) this.fail(p, `campo "${field.name}" repetido`);
        names.add(field.name);
      }
      if (f.value !== undefined) {
        const n = parseNumber(f.value);
        if (!INT_TYPES.includes(type as IntType)) {
          this.fail(p, 'solo los enteros pueden ser constantes');
        } else if (n === null || n < INT_RANGE[type as IntType][0] || n > INT_RANGE[type as IntType][1]) {
          this.fail(p, `constante fuera de rango para ${type}`);
        } else {
          field.value = n;
        }
      } else if (field.name === undefined) {
        this.fail(p, 'cada campo necesita "name" o "value"');
      }
      if (type === 'string' || type === 'bytes') {
        const len = f.length;
        const n = parseNumber(len);
        if (len === 'u8' || len === 'u16' || len === 'zero' || len === 'rest') field.length = len;
        else if (n !== null && n > 0) field.length = n;
        else this.fail(p, 'length tiene que ser "u8", "u16", "zero", "rest" o un numero de bytes');
        if (field.length === 'rest' && i !== v.length - 1) this.fail(p, 'length "rest" solo en el ultimo campo');
      }
      fields.push(field);
    });
    if (opts.needConst && !fields.some((f) => f.value !== undefined)) {
      this.fail(path, 'necesita al menos un campo constante para reconocerlo (p. ej. el tipo en el byte 0)');
    }
    for (const n of opts.need ?? []) {
      if (!names.has(n)) this.fail(path, `falta el campo "${n}"`);
    }
    return fields;
  }
}

export function validateConfig(raw: unknown): ValidationResult {
  const c = new Checker();
  const root = c.obj(raw, 'config') ?? {};

  if (root.configVersion !== 1) c.fail('configVersion', 'tiene que ser 1');

  const scanRaw = c.obj(root.scan, 'scan', false) ?? {};
  const scan: DeviceConfig['scan'] = {
    namePrefixes: c.list(scanRaw.namePrefixes, 'scan.namePrefixes', (x, p) => c.str(x, p)),
    serviceUuids: c.list(scanRaw.serviceUuids, 'scan.serviceUuids', (x, p) => c.uuid(x, p)),
    manufacturerIds: c.list(scanRaw.manufacturerIds, 'scan.manufacturerIds', (x, p) => c.num(x, p, 0, 0, 0xffff)),
    minRssi: c.num(scanRaw.minRssi, 'scan.minRssi', -100, -127, 0),
    durationMs: c.num(scanRaw.durationMs, 'scan.durationMs', 20000, 0),
    forgetAfterMs: c.num(scanRaw.forgetAfterMs, 'scan.forgetAfterMs', 10000, 1000),
    allowShowAll: c.bool(scanRaw.allowShowAll, 'scan.allowShowAll', true),
  };

  const connRaw = c.obj(root.connection, 'connection', false) ?? {};
  const connection: DeviceConfig['connection'] = {
    mtu: c.num(connRaw.mtu, 'connection.mtu', 247, 23, 517),
    connectTimeoutMs: c.num(connRaw.connectTimeoutMs, 'connection.connectTimeoutMs', 10000, 1000),
    commandTimeoutMs: c.num(connRaw.commandTimeoutMs, 'connection.commandTimeoutMs', 8000, 500),
    handshakeRetries: c.num(connRaw.handshakeRetries, 'connection.handshakeRetries', 3, 1, 10),
    handshakeTimeoutMs: c.num(connRaw.handshakeTimeoutMs, 'connection.handshakeTimeoutMs', 2500, 200),
    reconnectWindowMs: c.num(connRaw.reconnectWindowMs, 'connection.reconnectWindowMs', 20000, 0),
    reconnectRetryMs: c.num(connRaw.reconnectRetryMs, 'connection.reconnectRetryMs', 2000, 200),
  };

  const gattRaw = c.obj(root.gatt, 'gatt') ?? {};
  const control = c.obj(gattRaw.control, 'gatt.control') ?? {};
  const response = c.obj(gattRaw.response, 'gatt.response') ?? {};
  const dataRaw = c.obj(gattRaw.data, 'gatt.data', false);
  const writeType = control.write ?? 'withResponse';
  if (writeType !== 'withResponse' && writeType !== 'withoutResponse') {
    c.fail('gatt.control.write', 'tiene que ser "withResponse" o "withoutResponse"');
  }
  const gatt: DeviceConfig['gatt'] = {
    service: c.uuid(gattRaw.service, 'gatt.service'),
    control: { uuid: c.uuid(control.uuid, 'gatt.control.uuid'), write: writeType as 'withResponse' },
    response: { uuid: c.uuid(response.uuid, 'gatt.response.uuid') },
    ...(dataRaw ? { data: { uuid: c.uuid(dataRaw.uuid, 'gatt.data.uuid') } } : {}),
  };

  const byteOrder = root.byteOrder ?? 'little';
  if (byteOrder !== 'little' && byteOrder !== 'big') c.fail('byteOrder', 'tiene que ser "little" o "big"');

  const fsRaw = c.obj(root.fs, 'fs', false) ?? {};
  const typesRaw = c.obj(fsRaw.entryTypes, 'fs.entryTypes', false) ?? {};
  const integrity = fsRaw.integrity ?? 'crc32';
  if (integrity !== 'crc32' && integrity !== 'none') c.fail('fs.integrity', 'tiene que ser "crc32" o "none"');
  const fs: DeviceConfig['fs'] = {
    root: c.str(fsRaw.root, 'fs.root', '/'),
    separator: c.str(fsRaw.separator, 'fs.separator', '/'),
    maxPathLength: c.num(fsRaw.maxPathLength, 'fs.maxPathLength', 255, 1, 4096),
    entryTypes: {
      file: c.num(typesRaw.file, 'fs.entryTypes.file', 1),
      dir: c.num(typesRaw.dir, 'fs.entryTypes.dir', 2),
    },
    integrity: integrity as 'crc32',
    readSupportsOffset: c.bool(fsRaw.readSupportsOffset, 'fs.readSupportsOffset', true),
  };

  const msgRaw = c.obj(root.messages, 'messages', false) ?? {};
  const messages: DeviceConfig['messages'] = {};
  if (msgRaw.result !== undefined) {
    messages.result = c.message(msgRaw.result, 'messages.result', { needConst: true, need: ['status'] });
  }
  if (msgRaw.error !== undefined) {
    messages.error = c.message(msgRaw.error, 'messages.error', { needConst: true, need: ['code'] });
  }

  const opsRaw = c.obj(root.operations, 'operations') ?? {};
  const op = (name: string) => c.obj(opsRaw[name], `operations.${name}`, false);
  const p = (name: string, part: string) => `operations.${name}.${part}`;
  const reply = { needConst: true };

  const listRaw = c.obj(opsRaw.list, 'operations.list') ?? {};
  const operations: DeviceConfig['operations'] = {
    list: {
      request: c.message(listRaw.request, p('list', 'request'), { need: ['path'] }),
      item: c.message(listRaw.item, p('list', 'item'), { ...reply, need: ['name'] }),
      end: c.message(listRaw.end, p('list', 'end'), reply),
    },
  };

  const info = op('info');
  if (info) {
    operations.info = {
      request: c.message(info.request, p('info', 'request')),
      reply: c.message(info.reply, p('info', 'reply'), reply),
    };
  }

  const read = op('read');
  if (read) {
    operations.read = {
      request: c.message(read.request, p('read', 'request'), {
        need: fs.readSupportsOffset ? ['path', 'offset'] : ['path'],
      }),
      start: c.message(read.start, p('read', 'start'), { ...reply, need: ['size'] }),
      end: c.message(read.end, p('read', 'end'), reply),
    };
    if (read.chunk !== undefined) {
      operations.read.chunk = c.message(read.chunk, p('read', 'chunk'), { ...reply, need: ['data'] });
    } else if (!gatt.data) {
      c.fail('operations.read', 'sin "chunk" los datos llegan por gatt.data, que no esta definido');
    }
  }

  const cancel = op('cancel');
  if (cancel) operations.cancel = { request: c.message(cancel.request, p('cancel', 'request')) };

  const simple = (name: 'delete' | 'mkdir' | 'rename', need: string[]) => {
    const o = op(name);
    if (!o) return;
    const spec: SimpleOp = { request: c.message(o.request, p(name, 'request'), { need }) };
    if (o.reply !== undefined) spec.reply = c.message(o.reply, p(name, 'reply'), { ...reply, need: ['status'] });
    else if (!messages.result) c.fail(`operations.${name}`, 'necesita "reply" o messages.result');
    operations[name] = spec;
  };
  simple('delete', ['path']);
  simple('mkdir', ['path']);
  simple('rename', ['from', 'to']);

  const write = op('write');
  if (write) {
    operations.write = {
      start: c.message(write.start, p('write', 'start'), { need: ['path', 'size'] }),
      chunk: c.message(write.chunk, p('write', 'chunk'), { need: ['data'] }),
      end: c.message(write.end, p('write', 'end')),
      ackEveryChunks: c.num(write.ackEveryChunks, p('write', 'ackEveryChunks'), 0, 0, 1000),
    };
    const data = operations.write.chunk.find((f) => f.name === 'data');
    if (data && data.length !== 'rest') c.fail(p('write', 'chunk'), 'el campo "data" tiene que tener length "rest"');
    if (!messages.result) c.fail('operations.write', 'necesita messages.result');
  }

  const evRaw = c.obj(root.events, 'events', false) ?? {};
  const events: DeviceConfig['events'] = {};
  if (evRaw.changed !== undefined) events.changed = c.message(evRaw.changed, 'events.changed', reply);

  const errorsRaw = c.obj(root.errors, 'errors', false) ?? {};
  const errors: Record<string, string> = {};
  for (const [k, v] of Object.entries(errorsRaw)) {
    if (parseNumber(k) === null) c.fail(`errors.${k}`, 'la clave tiene que ser un numero');
    errors[String(parseNumber(k))] = c.str(v, `errors.${k}`);
  }

  if (c.errors.length) return { ok: false, errors: c.errors };
  return {
    ok: true,
    config: {
      configVersion: 1,
      name: c.str(root.name, 'name', 'Dispositivo BLE'),
      scan,
      connection,
      gatt,
      byteOrder: byteOrder as 'little',
      fs,
      messages,
      operations,
      events,
      errors,
    },
  };
}

/* Para mensajes que no pueden fallar (configuracion de fabrica). */
export function parseConfigOrThrow(raw: unknown): DeviceConfig {
  const r = validateConfig(raw);
  if (!r.ok) throw new Error(`Configuracion no valida:\n${r.errors.join('\n')}`);
  return r.config;
}
