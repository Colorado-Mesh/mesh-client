import profilesJson from './reticulumRnodeRfProfiles.json';

export type ReticulumRnodeRfProfileTier = 'coordinated' | 'fallback' | 'legacy';

export interface ReticulumRnodeRfProfile {
  id: string;
  tier: ReticulumRnodeRfProfileTier;
  label: string;
  region: string;
  frequency: number;
  bandwidth: number;
  spreading_factor: number;
  coding_rate: number;
  notes?: string;
  /** Conducted TX power (dBm) when a regional cap applies; otherwise defaults to 17. */
  txpower?: number;
  /** When set, legacy id should migrate to this canonical preset. */
  canonical_id?: string;
}

const DEFAULT_RNODE_PRESET_TXPOWER = 17;

function reticulumRnodePresetDefaultTxpower(profile: ReticulumRnodeRfProfile): number {
  return profile.txpower ?? DEFAULT_RNODE_PRESET_TXPOWER;
}

export interface ReticulumRnodeRfParams {
  frequency?: number | null;
  bandwidth?: number | null;
  spreading_factor?: number | null;
  coding_rate?: number | null;
}

export interface ReticulumRnodeRfProfileMatch {
  profile: ReticulumRnodeRfProfile;
  tier: ReticulumRnodeRfProfileTier;
}

const PROFILES: ReticulumRnodeRfProfile[] = (
  profilesJson as { profiles: ReticulumRnodeRfProfile[] }
).profiles;

const PROFILE_BY_ID = new Map(PROFILES.map((p) => [p.id, p]));
export function getReticulumRnodeRfProfile(id: string): ReticulumRnodeRfProfile | undefined {
  return PROFILE_BY_ID.get(id);
}

export function reticulumRnodeProfilesByTier(
  tier: ReticulumRnodeRfProfileTier,
): ReticulumRnodeRfProfile[] {
  return PROFILES.filter((p) => p.tier === tier);
}
function paramsEqual(a: ReticulumRnodeRfParams, profile: ReticulumRnodeRfProfile): boolean {
  return (
    a.frequency === profile.frequency &&
    a.bandwidth === profile.bandwidth &&
    a.spreading_factor === profile.spreading_factor &&
    (a.coding_rate ?? 5) === profile.coding_rate
  );
}

/** Match live/config params to a known profile, or null if custom. */
export function reticulumRnodeParamsMatchProfile(
  params: ReticulumRnodeRfParams,
): ReticulumRnodeRfProfileMatch | null {
  if (params.frequency == null || params.bandwidth == null || params.spreading_factor == null) {
    return null;
  }
  for (const profile of PROFILES) {
    if (paramsEqual(params, profile)) {
      return { profile, tier: profile.tier };
    }
  }
  return null;
}

/** Resolve legacy alias to canonical profile id when defined. */
export function resolveReticulumRnodeCanonicalPresetId(presetId: string): string {
  const profile = PROFILE_BY_ID.get(presetId);
  return profile?.canonical_id ?? presetId;
}

/** Apply preset defaults onto partial RF params (renderer + repair helpers). */
export function applyReticulumRnodePresetDefaults(
  presetId: string,
  params: ReticulumRnodeRfParams,
): ReticulumRnodeRfParams {
  const profile = PROFILE_BY_ID.get(presetId);
  if (!profile) {
    return params;
  }
  return {
    frequency: params.frequency ?? profile.frequency,
    bandwidth: params.bandwidth ?? profile.bandwidth,
    spreading_factor: params.spreading_factor ?? profile.spreading_factor,
    coding_rate: params.coding_rate ?? profile.coding_rate,
  };
}

/** Overwrite RF params from preset (edit/repair when preset changes or params deviate). */
export function forceApplyReticulumRnodePresetDefaults(
  presetId: string,
): (Required<ReticulumRnodeRfParams> & { txpower: number }) | null {
  const profile = PROFILE_BY_ID.get(presetId);
  if (!profile) {
    return null;
  }
  return {
    frequency: profile.frequency,
    bandwidth: profile.bandwidth,
    spreading_factor: profile.spreading_factor,
    coding_rate: profile.coding_rate,
    txpower: reticulumRnodePresetDefaultTxpower(profile),
  };
}

/** EU member states without a dedicated coordinated RNode preset → EU fallback. */
const EU_FALLBACK_REGIONS = new Set([
  'AT',
  'BE',
  'BG',
  'HR',
  'CY',
  'CZ',
  'DK',
  'EE',
  'FR',
  'GR',
  'HU',
  'IE',
  'IT',
  'LV',
  'LT',
  'LU',
  'MT',
  'NL',
  'PL',
  'PT',
  'RO',
  'SK',
  'SI',
  'SE',
]);

const AMERICAS_915_REGIONS = new Set([
  'CA',
  'MX',
  'BR',
  'AR',
  'CL',
  'CO',
  'PE',
  'UY',
  'PY',
  'BO',
  'EC',
  'CR',
  'PA',
  'GT',
  'HN',
  'SV',
  'NI',
  'DO',
  'CU',
  'JM',
  'TT',
]);

/**
 * Best-effort default RNode preset for an ISO-3166 alpha-2 region.
 * Returns `''` when no sensible default exists (forces an explicit choice).
 */
export function defaultReticulumRnodePresetForRegion(region: string | undefined): string {
  const r = (region ?? '').toUpperCase();
  if (!r) return '';
  switch (r) {
    case 'US':
      return 'rnode_us';
    case 'AU':
      return 'rnode_au';
    case 'GB':
    case 'UK':
      return 'rnode_uk';
    case 'DE':
      return 'rnode_de_berlin';
    case 'FI':
      return 'rnode_fi';
    case 'NO':
      return 'rnode_no';
    case 'ES':
      return 'rnode_es';
    case 'CN':
      return 'rnode_cn_beijing';
    case 'MY':
    case 'SG':
      return 'rnode_my_sg';
    case 'IN':
      return 'rnode_in';
    case 'JP':
      return 'rnode_jp';
    case 'KR':
      return 'rnode_kr';
    case 'NZ':
      return 'rnode_nz';
    default:
      break;
  }
  if (AMERICAS_915_REGIONS.has(r)) return 'rnode_americas_915';
  if (EU_FALLBACK_REGIONS.has(r)) return 'rnode_eu_fallback';
  return '';
}
