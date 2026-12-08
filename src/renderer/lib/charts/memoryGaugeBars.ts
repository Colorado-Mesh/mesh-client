export interface MemoryGaugeInput {
  key: string;
  value: number;
}

export interface MemoryGaugeBar {
  label: string;
  value: number;
}

/** Largest store gauges drawn beside the memory sparkline. */
const MEMORY_GAUGE_BAR_LIMIT = 8;

/** Positive collection counts, in caller order (already largest-first). */
export function memoryGaugeBars(
  rows: readonly MemoryGaugeInput[],
  limit: number = MEMORY_GAUGE_BAR_LIMIT,
): MemoryGaugeBar[] {
  const out: MemoryGaugeBar[] = [];
  const cap = Math.max(0, limit);
  for (const row of rows) {
    if (out.length >= cap) break;
    const label = row.key.trim();
    if (!label || !Number.isFinite(row.value) || row.value <= 0) continue;
    out.push({ label, value: row.value });
  }
  return out;
}
