export interface SnrBar {
  label: string;
  snr: number;
}

/** How many neighbor bars to draw before the list is truncated. */
const NEIGHBOR_SNR_BAR_LIMIT = 12;

/** Highest SNR first. Drops blank labels and non-finite readings. */
export function rankBySnr(rows: readonly SnrBar[], limit = NEIGHBOR_SNR_BAR_LIMIT): SnrBar[] {
  return rows
    .filter((row) => row.label.trim() !== '' && Number.isFinite(row.snr))
    .sort((a, b) => b.snr - a.snr || a.label.localeCompare(b.label))
    .slice(0, Math.max(0, limit))
    .map((row) => ({ label: row.label, snr: row.snr }));
}
