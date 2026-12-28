import reticulumData from './reticulumRnodeProfiles.json';
import type { RegionalRadioProfile } from './types';

export interface ReticulumRnodeProfile {
  id: string;
  tier: string;
  label: string;
  region: string;
  frequency: number;
  bandwidth: number;
  spreading_factor: number;
  coding_rate: number;
  notes?: string;
  txpower?: number;
  max_eirp_dbm?: number;
  assumed_antenna_gain_dbi?: number;
  canonical_id?: string;
}

export const RETICULUM_RNODE_PROFILES: readonly ReticulumRnodeProfile[] = reticulumData.profiles;

const TIER_ORDER: Readonly<Record<string, number>> = {
  coordinated: 0,
  community: 1,
  fallback: 2,
  legacy: 3,
};

function reticulumRnodeProfileToRadioProfile(profile: ReticulumRnodeProfile): RegionalRadioProfile {
  return {
    id: profile.id,
    protocol: 'reticulum',
    label: profile.label,
    region: profile.region.toUpperCase(),
    frequencyHz: profile.frequency,
    bandwidthHz: profile.bandwidth,
    spreadingFactor: profile.spreading_factor,
    codingRate: profile.coding_rate,
    tier: profile.tier,
    ...(profile.notes != null ? { notes: profile.notes } : {}),
    extras: {
      ...(profile.txpower != null ? { txpower: profile.txpower } : {}),
      ...(profile.max_eirp_dbm != null ? { maxEirpDbm: profile.max_eirp_dbm } : {}),
      ...(profile.assumed_antenna_gain_dbi != null
        ? { assumedAntennaGainDbi: profile.assumed_antenna_gain_dbi }
        : {}),
      ...(profile.canonical_id ? { canonicalId: profile.canonical_id } : {}),
    },
  };
}

/** Scan-ready profiles: non-legacy entries sorted coordinated → community → fallback. */
export function reticulumRnodeRadioProfiles(): RegionalRadioProfile[] {
  return RETICULUM_RNODE_PROFILES.filter((profile) => profile.tier !== 'legacy')
    .slice()
    .sort((a, b) => (TIER_ORDER[a.tier] ?? 9) - (TIER_ORDER[b.tier] ?? 9))
    .map(reticulumRnodeProfileToRadioProfile);
}
