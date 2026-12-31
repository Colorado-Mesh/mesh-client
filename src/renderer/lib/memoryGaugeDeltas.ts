export interface MemoryGaugeRow {
  key: string;
  value: number;
  /** Change vs the previous sample; undefined when there is no previous reading for this key. */
  delta: number | undefined;
}

/**
 * Every metric, largest first, each with its change since the previous sample, so a steadily
 * growing store stands out in the Support memory card.
 */
export function largestMemoryGauges(
  latest: Record<string, number> | undefined,
  previous: Record<string, number> | undefined,
): MemoryGaugeRow[] {
  if (!latest) return [];
  return Object.entries(latest)
    .map(([key, value]) => ({
      key,
      value,
      delta: previous && key in previous ? value - previous[key] : undefined,
    }))
    .sort((a, b) => b.value - a.value || a.key.localeCompare(b.key));
}

/** Selected gauges in a stable priority order (renderer activity/retention summary). */
export function selectMemoryGauges(
  latest: Record<string, number> | undefined,
  previous: Record<string, number> | undefined,
  keys: readonly string[],
): MemoryGaugeRow[] {
  if (!latest) return [];
  return keys
    .filter((key) => key in latest)
    .map((key) => ({
      key,
      value: latest[key],
      delta: previous && key in previous ? latest[key] - previous[key] : undefined,
    }));
}
