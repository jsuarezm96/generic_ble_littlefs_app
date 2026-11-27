/*
 * Codifica y decodifica mensajes segun su MessageSpec (lista de campos de
 * config/device.json). Sin React Native.
 */

import { concatBytes, utf8Decode, utf8Encode } from './bytes.ts';
import { type FieldSpec, INT_RANGE, type IntType, type MessageSpec } from './config.ts';

export type FieldValue = number | string | Uint8Array;
export type Values = Record<string, FieldValue>;

const INT_SIZE: Record<IntType, number> = { u8: 1, u16: 2, u32: 4, i8: 1, i16: 2, i32: 4 };

function isInt(f: FieldSpec): f is FieldSpec & { type: IntType } {
  return f.type in INT_SIZE;
}

function writeInt(type: IntType, n: number, little: boolean): Uint8Array {
  const [min, max] = INT_RANGE[type];
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`Valor ${n} fuera de rango para ${type}.`);
  const out = new Uint8Array(INT_SIZE[type]);
  const v = new DataView(out.buffer);
  switch (type) {
    case 'u8': v.setUint8(0, n); break;
    case 'i8': v.setInt8(0, n); break;
    case 'u16': v.setUint16(0, n, little); break;
    case 'i16': v.setInt16(0, n, little); break;
    case 'u32': v.setUint32(0, n, little); break;
    case 'i32': v.setInt32(0, n, little); break;
  }
  return out;
}

function readInt(type: IntType, v: DataView, pos: number, little: boolean): number {
  switch (type) {
    case 'u8': return v.getUint8(pos);
    case 'i8': return v.getInt8(pos);
    case 'u16': return v.getUint16(pos, little);
    case 'i16': return v.getInt16(pos, little);
    case 'u32': return v.getUint32(pos, little);
    case 'i32': return v.getInt32(pos, little);
  }
}

export function encodeMessage(spec: MessageSpec, values: Values, order: 'little' | 'big'): Uint8Array {
  const little = order === 'little';
  const parts: Uint8Array[] = [];
  for (const f of spec) {
    if (isInt(f)) {
      const raw = f.value ?? values[f.name!];
      if (typeof raw !== 'number') throw new Error(`Falta el campo numerico "${f.name}".`);
      parts.push(writeInt(f.type, raw, little));
      continue;
    }
    const raw = values[f.name!];
    if (raw === undefined) throw new Error(`Falta el campo "${f.name}".`);
    const body = typeof raw === 'string' ? utf8Encode(raw) : raw instanceof Uint8Array ? raw : null;
    if (!body) throw new Error(`El campo "${f.name}" tiene que ser texto o bytes.`);
    const len = f.length!;
    if (len === 'u8' || len === 'u16') {
      const max = len === 'u8' ? 0xff : 0xffff;
      if (body.length > max) throw new Error(`"${f.name}" es demasiado largo (${body.length} bytes, max ${max}).`);
      parts.push(writeInt(len, body.length, little), body);
    } else if (len === 'zero') {
      parts.push(body, Uint8Array.of(0));
    } else if (len === 'rest') {
      parts.push(body);
    } else {
      if (body.length > len) throw new Error(`"${f.name}" es demasiado largo (${body.length} bytes, max ${len}).`);
      const fixed = new Uint8Array(len);
      fixed.set(body);
      parts.push(fixed);
    }
  }
  return concatBytes(parts);
}

/* null si no es este mensaje (constante distinta) o viene corto. */
export function decodeMessage(spec: MessageSpec, bytes: Uint8Array, order: 'little' | 'big'): Values | null {
  const little = order === 'little';
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: Values = {};
  let pos = 0;
  for (const f of spec) {
    if (isInt(f)) {
      const size = INT_SIZE[f.type];
      if (pos + size > bytes.length) return null;
      const n = readInt(f.type, v, pos, little);
      if (f.value !== undefined && n !== f.value) return null;
      if (f.name) out[f.name] = n;
      pos += size;
      continue;
    }
    const len = f.length!;
    let body: Uint8Array;
    if (len === 'u8' || len === 'u16') {
      const size = INT_SIZE[len];
      if (pos + size > bytes.length) return null;
      const n = readInt(len, v, pos, little);
      pos += size;
      if (pos + n > bytes.length) return null;
      body = bytes.subarray(pos, pos + n);
      pos += n;
    } else if (len === 'zero') {
      const end = bytes.indexOf(0, pos);
      if (end < 0) return null;
      body = bytes.subarray(pos, end);
      pos = end + 1;
    } else if (len === 'rest') {
      body = bytes.subarray(pos);
      pos = bytes.length;
    } else {
      if (pos + len > bytes.length) return null;
      body = bytes.subarray(pos, pos + len);
      pos += len;
      if (f.type === 'string') {
        const z = body.indexOf(0);
        if (z >= 0) body = body.subarray(0, z);
      }
    }
    out[f.name!] = f.type === 'string' ? utf8Decode(body) : body.slice();
  }
  return out;
}

/* Valor de la primera constante (el "codigo" de la orden), para casar las
 * respuestas que llevan el campo "command". */
export function opcodeOf(spec: MessageSpec): number | null {
  return spec.find((f) => f.value !== undefined)?.value ?? null;
}

export function hasField(spec: MessageSpec | undefined, name: string): boolean {
  return !!spec?.some((f) => f.name === name);
}
