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
const MEMORY_GAUGE_SERIES_LIMIT = 10;
/** Reserve room for non-core movers so core keys cannot starve them. */
const MEMORY_GAUGE_MOVER_RESERVE = 2;

/**
 * Core store metrics always charted (even when flat) so the trend shows the important stores
 * alongside the largest relative movers.
 */
const CORE_MEMORY_GAUGE_KEYS = [
  'node.total',
  'msg.total',
  'raw.device',
  'rns.peers',
  'rnsActivity.rows',
  'meshcore.contacts',
  'path.records',
  'ui.msgArrayLive',
] as const;

interface MemoryGaugeStat {
  min: number;
  max: number;
}

/**
 * Series for the gauge trend chart. Core store gauges are always included; remaining slots go to
 * non-core keys sorted by relative range (largest percentage movement first), then peak value.
 */
export function buildMemoryGaugeSeries(
  samples: readonly MemoryGaugeSeriesSample[],
  limit: number = MEMORY_GAUGE_SERIES_LIMIT,
): MemoryGaugeSeries {
  if (samples.length < 2) return { keys: [], rows: [] };

  const stats = new Map<string, MemoryGaugeStat>();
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

  const coreKeys = CORE_MEMORY_GAUGE_KEYS.filter((key) => stats.has(key));
  const coreSet = new Set<string>(coreKeys);
  const relativeRange = (stat: MemoryGaugeStat): number =>
    (stat.max - stat.min) / Math.max(1, Math.abs(stat.max));
  const movers = [...stats.entries()]
    .filter(([key, stat]) => !coreSet.has(key) && stat.max > stat.min)
    .sort(
      (a, b) =>
        relativeRange(b[1]) - relativeRange(a[1]) ||
        b[1].max - a[1].max ||
        a[0].localeCompare(b[0]),
    )
    .map(([key]) => key);

  const coreBudget = Math.max(0, limit - Math.min(MEMORY_GAUGE_MOVER_RESERVE, movers.length));
  const selectedCore = coreKeys.slice(0, coreBudget);
  const keys = [...selectedCore, ...movers].slice(0, Math.max(0, limit));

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

export type MemoryGaugeTrendMode = 'percent' | 'absolute';

export interface MemoryGaugeTrendPoint {
  at: number;
  values: (number | null)[];
  rawValues: (number | null)[];
}

export interface MemoryGaugeTrendRows {
  modes: MemoryGaugeTrendMode[];
  rows: MemoryGaugeTrendPoint[];
}

/**
 * Chart-ready rows: positive-baseline gauges plot % change from their first sample;
 * zero/non-positive-baseline gauges fall back to absolute values so growth stays visible.
 */
export function buildMemoryGaugeTrendRows(series: MemoryGaugeSeries): MemoryGaugeTrendRows {
  const baselines = series.keys.map((_, index) => {
    for (const row of series.rows) {
      const value = row.values[index];
      if (value != null) return value;
    }
    return null;
  });
  const modes: MemoryGaugeTrendMode[] = baselines.map((baseline) =>
    baseline != null && baseline > 0 ? 'percent' : 'absolute',
  );
  const rows = series.rows.map((row) => ({
    at: row.at,
    rawValues: [...row.values],
    values: row.values.map((value, index) => {
      if (value == null) return null;
      if (modes[index] === 'absolute') return value;
      const baseline = baselines[index];
      return baseline != null && baseline > 0 ? ((value - baseline) / baseline) * 100 : null;
    }),
  }));
  return { modes, rows };
}
