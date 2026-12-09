export interface MemoryGaugeSeriesSample {
  at: number;
  gauges?: Record<string, number>;
}

export interface MemoryGaugeSeriesRow {
  at: number;
  /** Values aligned to {@link MemoryGaugeSeries.keys}; null when a sample lacks the key. */
  values: (number | null)[];
}

export interface MemoryGaugeSeries {
  /** Gauge keys that changed across the window, in series order (s0, s1, …). */
  keys: string[];
  rows: MemoryGaugeSeriesRow[];
}

/** Max gauge lines drawn at once; more would be unreadable. */
const MEMORY_GAUGE_SERIES_LIMIT = 6;

/**
 * Series for the gauge trend chart. Only keys whose value moved across the retained samples are
 * included, so a flat snapshot does not produce a useless flat chart. Sorted by range (largest
 * movement first), then by peak value.
 */
export function buildMemoryGaugeSeries(
  samples: readonly MemoryGaugeSeriesSample[],
  limit: number = MEMORY_GAUGE_SERIES_LIMIT,
): MemoryGaugeSeries {
  if (samples.length < 2) return { keys: [], rows: [] };

  const stats = new Map<string, { min: number; max: number }>();
  for (const sample of samples) {
    if (!sample.gauges) continue;
    for (const [key, value] of Object.entries(sample.gauges)) {
      if (!Number.isFinite(value)) continue;
      const existing = stats.get(key);
      if (!existing) {
        stats.set(key, { min: value, max: value });
      } else {
        existing.min = Math.min(existing.min, value);
        existing.max = Math.max(existing.max, value);
      }
    }
  }

  const keys = [...stats.entries()]
    .filter(([, stat]) => stat.max > stat.min)
    .sort(
      (a, b) =>
        b[1].max - b[1].min - (a[1].max - a[1].min) ||
        b[1].max - a[1].max ||
        a[0].localeCompare(b[0]),
    )
    .slice(0, Math.max(0, limit))
    .map(([key]) => key);

  if (keys.length === 0) return { keys: [], rows: [] };

  const rows = samples.map((sample) => ({
    at: sample.at,
    values: keys.map((key) => {
      const value = sample.gauges?.[key];
      return typeof value === 'number' && Number.isFinite(value) ? value : null;
    }),
  }));

  return { keys, rows };
}
