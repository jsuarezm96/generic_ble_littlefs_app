/*
 * Sensor simulado con el protocolo de config/device.json (BLE-FS v1),
 * escrito a mano y no con el codec, para que los tests comprueben el codec
 * contra otra implementacion. Tambien sirve de referencia para el firmware.
 */

import { crc32, utf8Decode, utf8Encode } from '../bytes.ts';
import { FsClient, type Transport } from '../fsClient.ts';

const u16 = (n: number) => [n & 0xff, (n >> 8) & 0xff];
const i16 = (n: number) => u16(n & 0xffff);
const u32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];
const str8 = (s: string) => {
  const b = utf8Encode(s);
  return [b.length, ...b];
};

export class FakeSensor implements Transport {
  files = new Map<string, Uint8Array>();
  dirs = new Set<string>(['/']);
  client!: FsClient;
  mtu = 247;
  /* Corta el enlace tras mandar estos bytes de un archivo (una vez). */
  dropAfterBytes: number | null = null;
  /* No contesta a nada (para probar los reintentos y el tiempo de espera). */
  silentFor = 0;
  /* Manda mal el CRC al final de la lectura. */
  corruptCrc = false;
  writes: Uint8Array[] = [];
  private upload: { path: string; size: number; data: Uint8Array; got: number } | null = null;
  private reading = false;

  maxWrite(): number {
    return this.mtu - 3;
  }

  private reply(bytes: number[]): void {
    const b = Uint8Array.from(bytes);
    setImmediate(() => this.client.handleResponse(b));
  }

  private data(bytes: Uint8Array): void {
    setImmediate(() => this.client.handleData(bytes));
  }

  private result(cmd: number, status: number): void {
    this.reply([0x8e, cmd, ...i16(status)]);
  }

  private error(cmd: number, code: number): void {
    this.reply([0x8f, cmd, ...i16(code)]);
  }

  private children(dir: string): { name: string; isDir: boolean; size: number }[] {
    const prefix = dir === '/' ? '/' : `${dir}/`;
    const out: { name: string; isDir: boolean; size: number }[] = [];
    for (const d of this.dirs) {
      if (d !== dir && d.startsWith(prefix) && !d.slice(prefix.length).includes('/')) {
        out.push({ name: d.slice(prefix.length), isDir: true, size: 0 });
      }
    }
    for (const [p, b] of this.files) {
      if (p.startsWith(prefix) && !p.slice(prefix.length).includes('/')) {
        out.push({ name: p.slice(prefix.length), isDir: false, size: b.length });
      }
    }
    return out;
  }

  async write(bytes: Uint8Array): Promise<void> {
    this.writes.push(bytes.slice());
    if (this.silentFor > 0) {
      this.silentFor--;
      return;
    }
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const path8 = (at: number) => utf8Decode(bytes.subarray(at + 1, at + 1 + bytes[at]));
    const cmd = bytes[0];
    switch (cmd) {
      case 0x01: {
        const used = [...this.files.values()].reduce((n, b) => n + b.length, 0);
        this.reply([0x81, 1, ...u32(1024 * 1024), ...u32(used), ...str8('fake')]);
        return;
      }
      case 0x02: {
        const path = path8(1);
        if (!this.dirs.has(path)) return this.error(cmd, -2);
        const list = this.children(path);
        for (const e of list) this.reply([0x82, e.isDir ? 2 : 1, ...u32(e.size), ...str8(e.name)]);
        this.reply([0x83, ...u16(list.length)]);
        return;
      }
      case 0x03: {
        const offset = v.getUint32(1, true);
        const path = path8(5);
        const file = this.files.get(path);
        if (!file) return this.error(cmd, -2);
        if (offset > file.length) return this.error(cmd, -22);
        this.reply([0x84, ...u32(file.length), ...u32(offset)]);
        this.reading = true;
        const step = this.mtu - 3;
        for (let pos = offset; pos < file.length; pos += step) {
          if (this.dropAfterBytes !== null && pos - offset >= this.dropAfterBytes) {
            this.dropAfterBytes = null;
            this.reading = false;
            setImmediate(() => this.client.linkLost());
            return;
          }
          this.data(file.subarray(pos, pos + step));
        }
        const crc = crc32(file) ^ (this.corruptCrc ? 1 : 0);
        this.reply([0x85, ...u32(file.length), ...u32(crc >>> 0)]);
        this.reading = false;
        return;
      }
      case 0x04:
        this.reading = false;
        return;
      case 0x05: {
        const path = path8(1);
        if (this.files.delete(path)) return this.result(cmd, 0);
        if (this.dirs.has(path)) {
          if (this.children(path).length) return this.result(cmd, -39);
          this.dirs.delete(path);
          return this.result(cmd, 0);
        }
        return this.result(cmd, -2);
      }
      case 0x06: {
        const path = path8(1);
        if (this.dirs.has(path) || this.files.has(path)) return this.result(cmd, -17);
        this.dirs.add(path);
        return this.result(cmd, 0);
      }
      case 0x07: {
        const from = path8(1);
        const to = path8(2 + bytes[1]);
        const f = this.files.get(from);
        if (!f) return this.result(cmd, -2);
        this.files.delete(from);
        this.files.set(to, f);
        return this.result(cmd, 0);
      }
      case 0x08: {
        const size = v.getUint32(1, true);
        this.upload = { path: path8(5), size, data: new Uint8Array(size), got: 0 };
        return this.result(cmd, 0);
      }
      case 0x09: {
        const offset = v.getUint32(1, true);
        const chunk = bytes.subarray(5);
        if (!this.upload || offset !== this.upload.got) return this.error(cmd, -22);
        this.upload.data.set(chunk, offset);
        this.upload.got += chunk.length;
        return;
      }
      case 0x0a: {
        const up = this.upload;
        this.upload = null;
        if (!up || up.got !== up.size || crc32(up.data) !== v.getUint32(1, true)) return this.result(cmd, -5);
        this.files.set(up.path, up.data);
        return this.result(cmd, 0);
      }
      default:
        return this.error(cmd, -22);
    }
  }

  get isReading(): boolean {
    return this.reading;
  }

  /* El sensor avisa de que algo ha cambiado. */
  notifyChanged(): void {
    this.reply([0x86, ...u32(1)]);
  }
}
