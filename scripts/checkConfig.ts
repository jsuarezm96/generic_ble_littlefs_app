/*
 * Comprueba un .json de configuracion sin abrir la app:
 *   npm run check-config                 (config/device.json)
 *   npm run check-config -- otro.json
 */
import { readFileSync } from 'node:fs';

import { validateConfig } from '../src/core/config.ts';

const path = process.argv[2] ?? 'config/device.json';
let json: unknown;
try {
  json = JSON.parse(readFileSync(path, 'utf8'));
} catch (e) {
  console.error(`${path}: no es un JSON valido: ${(e as Error).message}`);
  process.exit(1);
}
const r = validateConfig(json);
if (!r.ok) {
  console.error(`${path}: ${r.errors.length} error(es)`);
  for (const e of r.errors) console.error(`  - ${e}`);
  process.exit(1);
}
const ops = Object.keys(r.config.operations).join(', ');
console.log(`${path}: OK - "${r.config.name}"`);
console.log(`  servicio ${r.config.gatt.service}`);
console.log(`  operaciones: ${ops}`);
