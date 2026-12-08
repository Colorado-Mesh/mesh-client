export interface RingSample<T = number> {
  t: number;
  value: T;
}

/**
 * Fixed-capacity time series. Push is O(1) amortized; oldest samples drop when full.
 * Not reactive by itself — pair with a store or useState that replaces the array ref.
 */
export class RingBuffer<T = number> {
  private readonly samples: RingSample<T>[] = [];
  private readonly max: number;

  constructor(maxSamples: number) {
    if (maxSamples < 1) throw new Error('RingBuffer maxSamples must be >= 1');
    this.max = maxSamples;
  }

  get size(): number {
    return this.samples.length;
  }

  get capacity(): number {
    return this.max;
  }

  push(value: T, t: number = Date.now()): void {
    this.samples.push({ t, value });
    if (this.samples.length > this.max) {
      this.samples.splice(0, this.samples.length - this.max);
    }
  }

  /** Snapshot copy for charting (stable order, oldest first). */
  toArray(): RingSample<T>[] {
    return this.samples.slice();
  }

  clear(): void {
    this.samples.length = 0;
  }
}

/** Push into a plain array with a cap (Zustand-friendly, no class). */
export function pushCappedSample<T>(
  samples: RingSample<T>[],
  value: T,
  maxSamples: number,
  t: number = Date.now(),
): RingSample<T>[] {
  const next =
    samples.length >= maxSamples ? samples.slice(samples.length - maxSamples + 1) : samples.slice();
  next.push({ t, value });
  return next;
}
