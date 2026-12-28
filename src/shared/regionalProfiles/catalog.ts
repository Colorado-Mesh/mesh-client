import { meshcomCountryRadioProfiles } from './meshcom';
import { meshcorePresetRadioProfiles } from './meshcore';
import { reticulumRnodeRadioProfiles } from './reticulum';
import type { RegionalProfileProtocol, RegionalRadioProfile } from './types';

export type { RegionalProfileProtocol, RegionalRadioProfile };
export {
  canonicalMeshcomCountryCode,
  getMeshcomCountryByCode,
  MESHCOM_COUNTRY_PROFILES,
  meshcomCountryRadioProfiles,
} from './meshcom';
export {
  MESHCORE_PRESETS,
  meshcorePresetRadioProfiles,
  parseMeshcoreSuggestedRadioSettings,
} from './meshcore';
export {
  getMeshtasticRegionByEnumName,
  MESHTASTIC_REGIONS,
  resolveMeshtasticChannelFrequency,
} from './meshtastic';
export { RETICULUM_RNODE_PROFILES, reticulumRnodeRadioProfiles } from './reticulum';

/** Profiles scanned by the stepped profile scanner, per protocol. */
export function regionalScanProfilesForProtocol(
  protocol: RegionalProfileProtocol,
): RegionalRadioProfile[] {
  switch (protocol) {
    case 'meshcore':
      return meshcorePresetRadioProfiles();
    case 'reticulum':
      return reticulumRnodeRadioProfiles();
    case 'meshcom':
      return meshcomCountryRadioProfiles();
    case 'meshtastic':
      // Meshtastic uses firmware MeshBeacon discovery; stepped config writes reboot the radio.
      return [];
  }
}

/** Deduplicate profiles by exact RF signal while keeping every regional label. */
export function dedupeRadioProfilesBySignal(
  profiles: readonly RegionalRadioProfile[],
): RegionalRadioProfile[] {
  const out = new Map<string, RegionalRadioProfile>();
  for (const profile of profiles) {
    const key = `${profile.frequencyHz}:${profile.bandwidthHz}:${profile.spreadingFactor}:${profile.codingRate}:${profile.preambleLength ?? ''}`;
    const existing = out.get(key);
    if (!existing) {
      out.set(key, profile);
      continue;
    }
    const labels = (existing.regions ?? [existing.label])
      .concat(profile.regions ?? [profile.label])
      .filter((v, i, arr) => arr.indexOf(v) === i);
    out.set(key, { ...existing, regions: labels });
  }
  return [...out.values()];
}
