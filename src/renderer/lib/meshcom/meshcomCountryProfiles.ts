/**
 * MeshCom `--setctry` / Country Setting profiles (worldwide ham LoRa bands).
 * Data is shared from the generated regional catalog; helpers here format values
 * for the Radio UI and site planner.
 */

import {
  canonicalMeshcomCountryCode,
  getMeshcomCountryByCode,
  getMeshcomCountryById,
  MESHCOM_COUNTRY_PROFILES,
  type MeshcomCountryProfile,
} from '@/shared/regionalProfiles/meshcom';
import type {
  SitePlannerBandwidthKhz,
  SitePlannerFrequencyMhz,
  SitePlannerSpreadingFactor,
} from '@/shared/sitePlanner/linkBudget';

export type { MeshcomCountryProfile };
export {
  canonicalMeshcomCountryCode,
  getMeshcomCountryByCode,
  getMeshcomCountryById,
  MESHCOM_COUNTRY_PROFILES,
};

/** EU firmware defaults used when country is MAN / none / unknown. */
const MESHCOM_SITE_PLANNER_FALLBACK = {
  frequencyMhz: 433 as SitePlannerFrequencyMhz,
  spreadingFactor: 11 as SitePlannerSpreadingFactor,
  bandwidthKhz: 250 as SitePlannerBandwidthKhz,
};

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
  const suffix = profile.retired && profile.canonicalCode ? ` (→ ${profile.canonicalCode})` : '';
  return freq ? `${profile.code}${suffix} — ${freq}` : `${profile.code}${suffix}`;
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
    spreadingFactor: profile.spreadingFactor as SitePlannerSpreadingFactor,
    bandwidthKhz: profile.bandwidthKhz as SitePlannerBandwidthKhz,
  };
}
