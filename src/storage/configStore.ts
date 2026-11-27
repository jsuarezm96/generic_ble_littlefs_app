import { Directory, File, Paths } from 'expo-file-system';

import bundled from '../../config/device.json';
import { type DeviceConfig, parseConfigOrThrow, validateConfig } from '../core/config';

/*
 * Configuracion activa: la que viene con la app (config/device.json) o una
 * cargada desde el movil, guardada en documentos/config/device.json. Asi se
 * cambia de sensor sin recompilar.
 */

export interface ActiveConfig {
  config: DeviceConfig;
  source: 'bundled' | 'custom';
  /* Una configuracion propia guardada que ya no es valida (se usa la de fabrica). */
  customErrors: string[] | null;
}

function customFile(): File {
  return new File(new Directory(Paths.document, 'config'), 'device.json');
}

export const BUNDLED_CONFIG = parseConfigOrThrow(bundled);

export function loadActiveConfig(): ActiveConfig {
  const file = customFile();
  if (!file.exists) return { config: BUNDLED_CONFIG, source: 'bundled', customErrors: null };
  try {
    const r = validateConfig(JSON.parse(file.textSync()));
    if (r.ok) return { config: r.config, source: 'custom', customErrors: null };
    return { config: BUNDLED_CONFIG, source: 'bundled', customErrors: r.errors };
  } catch (e) {
    return { config: BUNDLED_CONFIG, source: 'bundled', customErrors: [`JSON no valido: ${(e as Error).message}`] };
  }
}

/* Abre el selector de archivos, valida el .json y, si vale, lo guarda.
 * null: cancelado. */
export async function importConfig(): Promise<{ ok: true; config: DeviceConfig } | { ok: false; errors: string[] } | null> {
  const picked = await File.pickFileAsync({ mimeTypes: ['application/json', 'text/plain', '*/*'] });
  if (picked.canceled) return null;
  let text: string;
  let json: unknown;
  try {
    text = await picked.result.text();
    json = JSON.parse(text);
  } catch (e) {
    return { ok: false, errors: [`No es un JSON valido: ${(e as Error).message}`] };
  }
  const r = validateConfig(json);
  if (!r.ok) return r;
  const file = customFile();
  if (!file.exists) file.create({ intermediates: true });
  file.writeSync(text);
  return r;
}

export function resetConfig(): void {
  const file = customFile();
  if (file.exists) file.delete();
}
