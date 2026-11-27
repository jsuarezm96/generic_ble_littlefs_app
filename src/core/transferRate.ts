/* Velocidad de la transferencia (media de los ultimos segundos) y tiempo restante. */
export const RATE_WINDOW_MS = 5000;
const RATE_MIN_MS = 1000;

export class TransferRate {
  private samples: { at: number; received: number }[] = [];

  add(at: number, received: number): void {
    const last = this.samples.at(-1);
    // Se ha vuelto a empezar de cero.
    if (last && received < last.received) this.samples = [];
    this.samples.push({ at, received });
    while (this.samples.length > 2 && at - this.samples[1].at >= RATE_WINDOW_MS) this.samples.shift();
  }

  /* Bytes por segundo, o null si aun no hay bastante para saberlo. */
  bytesPerSecond(): number | null {
    const first = this.samples[0];
    const last = this.samples.at(-1);
    if (!first || !last || last.at - first.at < RATE_MIN_MS) return null;
    return ((last.received - first.received) * 1000) / (last.at - first.at);
  }
}

export function remainingSeconds(received: number, total: number | null, rate: number | null): number | null {
  if (total === null || !rate || rate <= 0) return null;
  return Math.max(0, (total - received) / rate);
}
