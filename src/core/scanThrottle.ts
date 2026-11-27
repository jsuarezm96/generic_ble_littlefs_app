/*
 * Limite de Android: una app que empieza mas de 5 escaneos en 30 s se queda
 * sin resultados (sin error: el sistema solo escribe "App is scanning too
 * frequently" en el log) hasta que pasan los 30 s. Se deja un margen y se
 * espera antes de empezar si hace falta. Sin React Native, para los tests.
 */

export const SCAN_THROTTLE_WINDOW_MS = 30000;
/* Android permite 5; se usan como mucho 4 para dejar margen. */
export const SCAN_THROTTLE_MAX_STARTS = 4;

/* Cuanto hay que esperar (ms) para empezar un escaneo ahora sin pasar del
 * limite, dadas las horas de los inicios anteriores. */
export function scanThrottleDelay(
  starts: readonly number[],
  now: number,
  max = SCAN_THROTTLE_MAX_STARTS,
  windowMs = SCAN_THROTTLE_WINDOW_MS,
): number {
  const recent = starts.filter((t) => now - t < windowMs).sort((a, b) => a - b);
  if (recent.length < max) return 0;
  // Hay que esperar a que el mas antiguo de los ultimos `max` salga de la ventana.
  const oldest = recent[recent.length - max];
  return Math.max(0, oldest + windowMs - now);
}

/* Quita los inicios que ya no cuentan. */
export function pruneScanStarts(starts: readonly number[], now: number, windowMs = SCAN_THROTTLE_WINDOW_MS): number[] {
  return starts.filter((t) => now - t < windowMs);
}
