/**
 * MeshCom `--setctry` / Country Setting profiles (worldwide ham LoRa bands).
 * Codes, names, and RF params from firmware country table / ICSSW docs.
 * MAN / none have no fixed modem; site planner falls back to EU defaults.
 */

import type {
  SitePlannerBandwidthKhz,
  SitePlannerFrequencyMhz,
  SitePlannerSpreadingFactor,
} from '@/shared/sitePlanner/linkBudget';

export interface MeshcomCountryProfile {
  /** Firmware country id (`--setctry 0-99`). */
  id: number;
  /** Firmware short code (`EU`, `UK8`, `915`, …). */
  code: string;
  /** Primary LoRa frequency in MHz, or null when manual / none. */
  frequencyMhz: number | null;
  /** Firmware spreading factor, or null when manual / none. */
  spreadingFactor: SitePlannerSpreadingFactor | null;
  /** Firmware bandwidth in kHz, or null when manual / none. */
  bandwidthKhz: SitePlannerBandwidthKhz | null;
}

/** Ordered list including `none` sentinel (id 16). */
export const MESHCOM_COUNTRY_PROFILES: readonly MeshcomCountryProfile[] = [
  { id: 0, code: 'EU', frequencyMhz: 433.175, spreadingFactor: 11, bandwidthKhz: 250 },
  { id: 1, code: 'UK', frequencyMhz: 439.9125, spreadingFactor: 10, bandwidthKhz: 125 },
  { id: 2, code: 'ON', frequencyMhz: 433.175, spreadingFactor: 10, bandwidthKhz: 125 },
  { id: 3, code: 'EA', frequencyMhz: 433.175, spreadingFactor: 11, bandwidthKhz: 250 },
  { id: 4, code: 'LA', frequencyMhz: 433.925, spreadingFactor: 10, bandwidthKhz: 125 },
  { id: 5, code: '868', frequencyMhz: 869.525, spreadingFactor: 11, bandwidthKhz: 250 },
  { id: 6, code: '915', frequencyMhz: 906.875, spreadingFactor: 11, bandwidthKhz: 250 },
  { id: 7, code: 'MAN', frequencyMhz: null, spreadingFactor: null, bandwidthKhz: null },
  { id: 8, code: 'EU8', frequencyMhz: 433.175, spreadingFactor: 11, bandwidthKhz: 250 },
  { id: 9, code: 'UK8', frequencyMhz: 439.9125, spreadingFactor: 10, bandwidthKhz: 125 },
  { id: 10, code: 'US', frequencyMhz: 433.175, spreadingFactor: 11, bandwidthKhz: 250 },
  { id: 11, code: 'VR2', frequencyMhz: 435.775, spreadingFactor: 11, bandwidthKhz: 250 },
  { id: 12, code: '435', frequencyMhz: 435.75, spreadingFactor: 11, bandwidthKhz: 250 },
  { id: 13, code: '436', frequencyMhz: 436.25, spreadingFactor: 11, bandwidthKhz: 250 },
  { id: 14, code: '442', frequencyMhz: 442.0, spreadingFactor: 11, bandwidthKhz: 250 },
  { id: 15, code: 'PL', frequencyMhz: 433.175, spreadingFactor: 11, bandwidthKhz: 250 },
  { id: 16, code: 'none', frequencyMhz: null, spreadingFactor: null, bandwidthKhz: null },
];

const BY_ID = new Map(MESHCOM_COUNTRY_PROFILES.map((p) => [p.id, p]));
const BY_CODE = new Map(MESHCOM_COUNTRY_PROFILES.map((p) => [p.code.toUpperCase(), p]));

/** EU firmware defaults used when country is MAN / none / unknown. */
const MESHCOM_SITE_PLANNER_FALLBACK = {
  frequencyMhz: 433 as SitePlannerFrequencyMhz,
  spreadingFactor: 11 as SitePlannerSpreadingFactor,
  bandwidthKhz: 250 as SitePlannerBandwidthKhz,
};

export function getMeshcomCountryById(id: number): MeshcomCountryProfile | undefined {
  return BY_ID.get(id);
}

export function getMeshcomCountryByCode(code: string): MeshcomCountryProfile | undefined {
  return BY_CODE.get(code.trim().toUpperCase());
}

/** Format frequency for Radio UI (e.g. `433.175 MHz`), or empty when unknown/manual. */
export function formatMeshcomCountryFrequency(profile: MeshcomCountryProfile): string {
  if (profile.frequencyMhz == null) return '';
  const mhz = profile.frequencyMhz;
  const text = Number.isInteger(mhz)
    ? String(mhz)
    : mhz.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
  return `${text} MHz`;
}

/** Select option label: `EU — 433.175 MHz` (or code alone when freq is unset). */
export function meshcomCountryOptionLabel(profile: MeshcomCountryProfile): string {
  const freq = formatMeshcomCountryFrequency(profile);
  return freq ? `${profile.code} — ${freq}` : profile.code;
}

/** Map a MeshCom center frequency to the nearest site-planner / terrain band. */
export function meshcomFrequencyToSitePlannerBand(mhz: number): SitePlannerFrequencyMhz {
  const bands: SitePlannerFrequencyMhz[] = [433, 868, 915];
  let best: SitePlannerFrequencyMhz = 433;
  let bestDelta = Math.abs(mhz - best);
  for (const band of bands) {
    const delta = Math.abs(mhz - band);
    if (delta < bestDelta) {
      best = band;
      bestDelta = delta;
    }
  }
  return best;
}

/** Site-planner SF/BW/band for a MeshCom country code (firmware-fixed). */
export function meshcomCountryToSitePlannerRf(code: string): {
  frequencyMhz: SitePlannerFrequencyMhz;
  spreadingFactor: SitePlannerSpreadingFactor;
  bandwidthKhz: SitePlannerBandwidthKhz;
} {
  const profile = getMeshcomCountryByCode(code);
  if (
    profile?.frequencyMhz == null ||
    profile.spreadingFactor == null ||
    profile.bandwidthKhz == null
  ) {
    return { ...MESHCOM_SITE_PLANNER_FALLBACK };
  }
  return {
    frequencyMhz: meshcomFrequencyToSitePlannerBand(profile.frequencyMhz),
    spreadingFactor: profile.spreadingFactor,
    bandwidthKhz: profile.bandwidthKhz,
  };
}
