/* Rutas del sistema de archivos del sensor (separador configurable). */

export function joinPath(dir: string, name: string, sep = '/'): string {
  if (!dir || dir === sep) return `${sep}${name}`;
  return dir.endsWith(sep) ? `${dir}${name}` : `${dir}${sep}${name}`;
}

export function parentPath(path: string, root = '/', sep = '/'): string {
  if (path === root) return root;
  const trimmed = path.endsWith(sep) ? path.slice(0, -1) : path;
  const i = trimmed.lastIndexOf(sep);
  if (i <= 0) return root;
  const parent = trimmed.slice(0, i);
  return parent.length < root.length ? root : parent;
}

export function baseName(path: string, sep = '/'): string {
  const trimmed = path.endsWith(sep) ? path.slice(0, -1) : path;
  return trimmed.slice(trimmed.lastIndexOf(sep) + 1);
}

/* Nombre valido para crear o renombrar dentro de una carpeta. */
export function validName(name: string, sep = '/'): string | null {
  const n = name.trim();
  if (!n) return 'El nombre no puede estar vacio.';
  if (n.includes(sep)) return `El nombre no puede llevar "${sep}".`;
  if (n === '.' || n === '..') return 'Nombre no valido.';
  return null;
}
