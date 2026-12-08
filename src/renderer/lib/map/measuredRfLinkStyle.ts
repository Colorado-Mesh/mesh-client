/**
 * Stroke/color helpers for measured RF link polylines on the Overview map.
 */

/** SNR (dB) at or below this is drawn dashed (weak). Product default — not Meshpoint's RSSI −110. */
export const MEASURED_RF_WEAK_SNR_DB = 0;

/** RSSI (dBm) at or below this marks weak when SNR is missing. */
const MEASURED_RF_WEAK_RSSI_DBM = -120;

export function isMeasuredRfLinkWeak(opts: { snr: number; rssi?: number }): boolean {
  if (Number.isFinite(opts.snr)) return opts.snr <= MEASURED_RF_WEAK_SNR_DB;
  if (opts.rssi != null && Number.isFinite(opts.rssi))
    return opts.rssi <= MEASURED_RF_WEAK_RSSI_DBM;
  return false;
}

/**
 * Map SNR to a color: poor (red-ish) → good (brand green).
 * Typical LoRa SNR range roughly −20 … +15 dB.
 */
export function measuredRfSnrToColor(snr: number): string {
  if (!Number.isFinite(snr)) return 'rgb(107,114,128)';
  const t = Math.max(0, Math.min(1, (snr - -10) / 20));
  const r = Math.round(185 + t * (34 - 185));
  const g = Math.round(28 + t * (197 - 28));
  const b = Math.round(28 + t * (94 - 28));
  return `rgb(${r},${g},${b})`;
}

export function measuredRfSnrToStroke(snr: number): number {
  if (!Number.isFinite(snr)) return 1.5;
  const t = Math.max(0, Math.min(1, (snr - -10) / 20));
  return 1.5 + t * 3.5;
}

export function measuredRfLinkPathOptions(opts: { snr: number; rssi?: number; busy?: boolean }): {
  color: string;
  weight: number;
  opacity: number;
  dashArray?: string;
} {
  const weak = isMeasuredRfLinkWeak(opts);
  const weight = measuredRfSnrToStroke(opts.snr) + (opts.busy ? 2 : 0);
  return {
    color: measuredRfSnrToColor(opts.snr),
    weight,
    opacity: opts.busy ? 0.9 : 0.65,
    ...(weak ? { dashArray: '6, 6' } : {}),
  };
}
