import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

/*
 * Archivos descargados al movil, en documentos/descargas/<dispositivo>/<ruta
 * en el sensor>. Se guardan tal cual llegan.
 */

export interface LocalFile {
  uri: string;
  device: string;
  /* Ruta dentro del sensor ("/logs/1.bin"). */
  path: string;
  size: number;
}

function rootDir(): Directory {
  const dir = new Directory(Paths.document, 'descargas');
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

/* Nombre de carpeta seguro para el dispositivo. */
export function deviceFolder(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'dispositivo';
}

function safeSegments(path: string, sep: string): string[] {
  return path
    .split(sep)
    .filter((s) => s && s !== '.' && s !== '..')
    .map((s) => s.replace(/[\\/:*?"<>|]+/g, '_'));
}

export function saveDownload(device: string, path: string, data: Uint8Array, sep = '/'): LocalFile {
  const segments = safeSegments(path, sep);
  const name = segments.pop() ?? 'archivo';
  const dir = new Directory(rootDir(), deviceFolder(device), ...segments);
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  const file = new File(dir, name);
  if (file.exists) file.delete();
  file.create();
  file.writeSync(data);
  return { uri: file.uri, device: deviceFolder(device), path: `/${[...segments, name].join('/')}`, size: data.length };
}

function walk(dir: Directory, device: string, prefix: string, out: LocalFile[]): void {
  for (const item of dir.list()) {
    if (item instanceof Directory) {
      walk(item, device, `${prefix}/${item.name}`, out);
    } else {
      out.push({ uri: item.uri, device, path: `${prefix}/${item.name}`, size: item.size ?? 0 });
    }
  }
}

export function listDownloads(): LocalFile[] {
  const out: LocalFile[] = [];
  for (const d of rootDir().list()) {
    if (d instanceof Directory) walk(d, d.name, '', out);
  }
  return out.sort((a, b) => a.device.localeCompare(b.device) || a.path.localeCompare(b.path));
}

export function isDownloaded(device: string, path: string, sep = '/'): boolean {
  const segments = safeSegments(path, sep);
  if (!segments.length) return false;
  return new File(rootDir(), deviceFolder(device), ...segments).exists;
}

export function deleteDownload(f: LocalFile): void {
  const file = new File(f.uri);
  if (file.exists) file.delete();
}

export async function shareDownload(f: LocalFile): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Compartir no esta disponible en este dispositivo.');
  await Sharing.shareAsync(f.uri, { dialogTitle: f.path });
}

/* Bytes de un archivo del movil elegido con el selector (para subirlo). */
export async function pickLocalFile(): Promise<{ name: string; bytes: Uint8Array } | null> {
  const picked = await File.pickFileAsync({ mimeTypes: '*/*' });
  if (picked.canceled) return null;
  return { name: picked.result.name, bytes: await picked.result.bytes() };
}
