import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { base64ToBytes, bytesToBase64, crc32, utf8Decode, utf8Encode } from './bytes.ts';
import { decodeMessage, encodeMessage } from './codec.ts';
import { type DeviceConfig, type MessageSpec, normalizeUuid, parseConfigOrThrow, validateConfig } from './config.ts';
import { CancelledError, FsClient, FsError, IntegrityError, LinkError, ReadBuffer, TimeoutError } from './fsClient.ts';
import { baseName, joinPath, parentPath } from './paths.ts';
import { matchesScanFilter } from './scanFilter.ts';
import { FakeSensor } from './testing/fakeSensor.ts';

const rawConfig = JSON.parse(readFileSync(new URL('../../config/device.json', import.meta.url), 'utf8'));
const config = parseConfigOrThrow(rawConfig);

function setup(cfg: DeviceConfig = config) {
  const sensor = new FakeSensor();
  const client = new FsClient(cfg, sensor);
  sensor.client = client;
  return { sensor, client };
}

function bytes(n: number): Uint8Array {
  return Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) & 0xff);
}

describe('bytes', () => {
  it('base64 ida y vuelta', () => {
    for (const n of [0, 1, 2, 3, 4, 100, 255]) {
      const b = bytes(n);
      assert.deepEqual(base64ToBytes(bytesToBase64(b)), b);
    }
    assert.equal(bytesToBase64(utf8Encode('hola')), 'aG9sYQ==');
  });

  it('utf8 con acentos y emojis', () => {
    for (const s of ['', 'abc', 'sesión ñ', '日本', '🚣 kayak']) assert.equal(utf8Decode(utf8Encode(s)), s);
  });

  it('crc32 conocido e incremental', () => {
    const b = utf8Encode('123456789');
    assert.equal(crc32(b), 0xcbf43926);
    assert.equal(crc32(b.subarray(4), crc32(b.subarray(0, 4))), 0xcbf43926);
  });
});

describe('config', () => {
  it('la configuracion de ejemplo es valida y se normaliza', () => {
    assert.equal(config.gatt.service, 'f5000001-0b1e-4f5a-9c3d-1a2b3c4d5e6f');
    assert.equal(config.operations.list.request[0].value, 0x02);
    assert.equal(config.errors['-2'], 'El archivo o la carpeta no existe.');
  });

  it('UUID corto a 128 bits', () => {
    assert.equal(normalizeUuid('180D'), '0000180d-0000-1000-8000-00805f9b34fb');
  });

  it('explica los errores con la ruta del campo', () => {
    const bad = structuredClone(rawConfig);
    bad.gatt.service = 'no-es-un-uuid';
    delete bad.operations.list.item[3];
    bad.operations.list.item = bad.operations.list.item.filter(Boolean);
    bad.operations.read.start[0] = { type: 'u8' };
    bad.operations.delete.request.push({ name: 'x', type: 'string' });
    const r = validateConfig(bad);
    assert.equal(r.ok, false);
    const text = r.ok ? '' : r.errors.join('\n');
    assert.match(text, /gatt\.service: UUID no valido/);
    assert.match(text, /operations\.list\.item: falta el campo "name"/);
    assert.match(text, /operations\.read\.start\[0\]: cada campo necesita "name" o "value"/);
    assert.match(text, /operations\.delete\.request\[2\]: length tiene que ser/);
  });

  it('read sin chunk necesita gatt.data', () => {
    const bad = structuredClone(rawConfig);
    delete bad.gatt.data;
    const r = validateConfig(bad);
    assert.equal(r.ok, false);
  });
});

describe('codec', () => {
  const spec: MessageSpec = [
    { type: 'u8', value: 0x42 },
    { name: 'a', type: 'i16' },
    { name: 'b', type: 'u32' },
    { name: 's', type: 'string', length: 'u8' },
    { name: 'f', type: 'string', length: 6 },
    { name: 'z', type: 'string', length: 'zero' },
    { name: 'rest', type: 'bytes', length: 'rest' },
  ];

  it('ida y vuelta en little y big endian', () => {
    const values = { a: -2, b: 0xdeadbeef, s: 'ñu', f: 'abc', z: 'zz', rest: Uint8Array.of(1, 2, 3) };
    for (const order of ['little', 'big'] as const) {
      const enc = encodeMessage(spec, values, order);
      assert.deepEqual(decodeMessage(spec, enc, order), values);
    }
    const le = encodeMessage(spec, values, 'little');
    assert.deepEqual([...le.subarray(0, 7)], [0x42, 0xfe, 0xff, 0xef, 0xbe, 0xad, 0xde]);
  });

  it('otra constante o mensaje corto: null', () => {
    assert.equal(decodeMessage(spec, Uint8Array.of(0x43, 0, 0), 'little'), null);
    assert.equal(decodeMessage(spec, Uint8Array.of(0x42, 0), 'little'), null);
  });

  it('valores fuera de rango o textos largos lanzan', () => {
    assert.throws(() => encodeMessage([{ name: 'n', type: 'u8' }], { n: 256 }, 'little'));
    assert.throws(() => encodeMessage([{ name: 's', type: 'string', length: 2 }], { s: 'abc' }, 'little'));
  });
});

describe('paths', () => {
  it('join, parent y basename', () => {
    assert.equal(joinPath('/', 'a'), '/a');
    assert.equal(joinPath('/a', 'b'), '/a/b');
    assert.equal(parentPath('/a/b'), '/a');
    assert.equal(parentPath('/a'), '/');
    assert.equal(parentPath('/'), '/');
    assert.equal(baseName('/a/b.txt'), 'b.txt');
  });
});

describe('scanFilter', () => {
  const ad = { name: null, localName: 'BleFs-01', serviceUuids: [], manufacturerId: null, rssi: -60 };
  it('por prefijo de nombre, servicio o fabricante', () => {
    assert.equal(matchesScanFilter(config.scan, ad), true);
    assert.equal(matchesScanFilter(config.scan, { ...ad, localName: 'Otro' }), false);
    assert.equal(
      matchesScanFilter(config.scan, { ...ad, localName: null, serviceUuids: [config.gatt.service.toUpperCase()] }),
      true,
    );
    assert.equal(matchesScanFilter({ ...config.scan, namePrefixes: [], serviceUuids: [], manufacturerIds: [0x59] }, { ...ad, manufacturerId: 0x59 }), true);
  });
  it('RSSI minimo y sin filtros = todos', () => {
    assert.equal(matchesScanFilter({ ...config.scan, minRssi: -50 }, ad), false);
    assert.equal(matchesScanFilter({ ...config.scan, namePrefixes: [], serviceUuids: [], manufacturerIds: [] }, { ...ad, localName: 'x' }), true);
  });
});

describe('FsClient contra el sensor simulado', () => {
  it('info y listado con carpetas', async () => {
    const { sensor, client } = setup();
    sensor.files.set('/a.bin', bytes(10));
    sensor.dirs.add('/logs');
    sensor.files.set('/logs/1.txt', bytes(3));
    const info = await client.handshake();
    assert.equal(info?.totalBytes, 1024 * 1024);
    assert.equal(info?.usedBytes, 13);
    assert.equal(info?.values.label, 'fake');

    const root = await client.list('/');
    assert.deepEqual(
      root.map((e) => [e.name, e.path, e.isDir, e.size]),
      [
        ['logs', '/logs', true, null],
        ['a.bin', '/a.bin', false, 10],
      ],
    );
    const logs = await client.list('/logs');
    assert.deepEqual(logs.map((e) => e.path), ['/logs/1.txt']);
  });

  it('error del sensor con su texto de la configuracion', async () => {
    const { client } = setup();
    await assert.rejects(client.list('/no'), (e: unknown) => e instanceof FsError && e.code === -2 && /no existe/.test(e.message));
  });

  it('descarga varios trozos y comprueba el CRC', async () => {
    const { sensor, client } = setup();
    const file = bytes(5000);
    sensor.files.set('/s.bin', file);
    const progress: number[] = [];
    const out = await client.read(new ReadBuffer('/s.bin'), (d) => progress.push(d));
    assert.deepEqual(out, file);
    assert.equal(progress.at(-1), 5000);
  });

  it('archivo vacio', async () => {
    const { sensor, client } = setup();
    sensor.files.set('/vacio', new Uint8Array(0));
    assert.equal((await client.read(new ReadBuffer('/vacio'))).length, 0);
  });

  it('CRC mal: IntegrityError que obliga a empezar de 0', async () => {
    const { sensor, client } = setup();
    sensor.files.set('/s.bin', bytes(600));
    sensor.corruptCrc = true;
    await assert.rejects(client.read(new ReadBuffer('/s.bin')), (e: unknown) => e instanceof IntegrityError && e.discard);
  });

  it('reanuda tras un corte con el mismo ReadBuffer', async () => {
    const { sensor, client } = setup();
    const file = bytes(3000);
    sensor.files.set('/s.bin', file);
    sensor.dropAfterBytes = 1000;
    const buf = new ReadBuffer('/s.bin');
    await assert.rejects(client.read(buf), LinkError);
    assert.ok(buf.received > 0 && buf.received < 3000);
    const resumeAt = buf.received;

    // Enlace nuevo: cliente nuevo, mismo buffer.
    const client2 = new FsClient(config, sensor);
    sensor.client = client2;
    const out = await client2.read(buf);
    assert.deepEqual(out, file);
    const lastRead = sensor.writes.at(-1)!;
    assert.equal(new DataView(lastRead.buffer).getUint32(1, true), resumeAt);
  });

  it('reintenta el primer mensaje si el sensor no contesta', async () => {
    const cfg = parseConfigOrThrow({ ...rawConfig, connection: { ...rawConfig.connection, handshakeTimeoutMs: 200 } });
    const { sensor, client } = setup(cfg);
    sensor.silentFor = 1;
    const info = await client.handshake();
    assert.equal(info?.values.label, 'fake');
    assert.equal(sensor.writes.length, 2);
  });

  it('sin respuesta: TimeoutError', async () => {
    const cfg = parseConfigOrThrow({ ...rawConfig, connection: { ...rawConfig.connection, commandTimeoutMs: 500 } });
    const { sensor, client } = setup(cfg);
    sensor.silentFor = 1;
    await assert.rejects(client.list('/'), TimeoutError);
  });

  it('borrar, crear carpeta y renombrar', async () => {
    const { sensor, client } = setup();
    sensor.files.set('/a', bytes(1));
    await client.mkdir('/d');
    assert.ok(sensor.dirs.has('/d'));
    await assert.rejects(client.mkdir('/d'), (e: unknown) => e instanceof FsError && e.code === -17);
    await client.rename('/a', '/d/b');
    assert.ok(sensor.files.has('/d/b'));
    await assert.rejects(client.remove('/d'), (e: unknown) => e instanceof FsError && e.code === -39);
    await client.remove('/d/b');
    await client.remove('/d');
    assert.equal(sensor.files.size + sensor.dirs.size, 1);
  });

  it('sube un archivo en trozos con CRC', async () => {
    const { sensor, client } = setup();
    sensor.mtu = 64;
    const file = bytes(1000);
    let last = 0;
    await client.write('/up.bin', file, (d) => (last = d));
    assert.deepEqual(sensor.files.get('/up.bin'), file);
    assert.equal(last, 1000);
    // 64 - 3 de ATT - 5 de cabecera del trozo.
    assert.equal(client.writeChunkSize(), 56);
  });

  it('cancelar una descarga deja libre el cliente', async () => {
    const { sensor, client } = setup();
    sensor.files.set('/s.bin', bytes(100000));
    const p = client.read(new ReadBuffer('/s.bin'));
    setImmediate(() => void client.cancel());
    await assert.rejects(p, CancelledError);
    sensor.files.set('/x', bytes(1));
    const list = await client.list('/');
    assert.equal(list.length, 2);
  });

  it('aviso de cambio del sensor', async () => {
    const { sensor, client } = setup();
    let changed = 0;
    client.onChanged = () => changed++;
    sensor.notifyChanged();
    await new Promise<void>((r) => setImmediate(() => r()));
    assert.equal(changed, 1);
  });

  it('ordenes en cola: una a la vez', async () => {
    const { sensor, client } = setup();
    sensor.files.set('/a', bytes(2));
    const [l1, l2, info] = await Promise.all([client.list('/'), client.list('/'), client.info()]);
    assert.equal(l1.length, 1);
    assert.equal(l2.length, 1);
    assert.ok(info);
  });
});
