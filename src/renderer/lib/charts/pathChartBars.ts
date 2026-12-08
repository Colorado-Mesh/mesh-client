import type { PathRecord } from '../pathHistoryTypes';

/** Cap per-path bars so a long path history stays readable in the node card. */
const PATH_CHART_BAR_LIMIT = 8;

export interface PathChartBar {
  label: string;
  value: number;
}

function pathBarLabel(record: PathRecord): string {
  const prefix = record.pathHash.replace(/[^0-9a-f]/gi, '').slice(0, 6);
  return prefix ? `${record.hopCount}·${prefix}` : String(record.hopCount);
}

function withUniqueLabels(rows: PathChartBar[]): PathChartBar[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const n = (seen.get(row.label) ?? 0) + 1;
    seen.set(row.label, n);
    if (n === 1) return row;
    return { ...row, label: `${row.label}·${n}` };
  });
}

/** Success percent for stored paths that have at least one attempt. Highest first. */
export function pathReliabilityBars(
  records: readonly PathRecord[],
  limit: number = PATH_CHART_BAR_LIMIT,
): PathChartBar[] {
  const rows: PathChartBar[] = [];
  for (const record of records) {
    const attempts = record.successCount + record.failureCount;
    if (!Number.isFinite(attempts) || attempts <= 0) continue;
    rows.push({
      label: pathBarLabel(record),
      value: Math.round((record.successCount / attempts) * 100),
    });
  }
  rows.sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
  return withUniqueLabels(rows.slice(0, Math.max(0, limit)));
}

/** Fastest observed trip time (ms) for stored paths. Fastest first. */
export function pathLatencyBars(
  records: readonly PathRecord[],
  limit: number = PATH_CHART_BAR_LIMIT,
): PathChartBar[] {
  const rows: PathChartBar[] = [];
  for (const record of records) {
    if (!Number.isFinite(record.tripTimeMs) || record.tripTimeMs <= 0) continue;
    rows.push({ label: pathBarLabel(record), value: record.tripTimeMs });
  }
  rows.sort((a, b) => a.value - b.value || a.label.localeCompare(b.label));
  return withUniqueLabels(rows.slice(0, Math.max(0, limit)));
}
