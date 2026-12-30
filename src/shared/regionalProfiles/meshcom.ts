import meshcomData from './meshcomCountries.json';
import type { RegionalRadioProfile } from './types';

export interface MeshcomCountryProfile {
  /** Firmware country id (`--setctry 0-99`). */
  id: number;
  /** Firmware short code (`EU`, `UK8`, `915`, …). */
  code: string;
  /** Canonical code when the firmware remaps this entry (`EU` → `EU8`). */
  canonicalCode?: string;
  /** Primary LoRa frequency in MHz, or null when manual / none. */
  frequencyMhz: number | null;
  /** Firmware spreading factor, or null when manual / none. */
  spreadingFactor: number | null;
  /** Firmware bandwidth in kHz, or null when manual / none. */
  bandwidthKhz: number | null;
  /** LoRa coding-rate denominator (4/6 → 6); null for manual mode. */
  codingRate: number | null;
  /** LoRa preamble length in symbols from the firmware country table. */
  preambleLength: number | null;
  /** Manual mode (`MAN`, id 7): firmware keeps the existing stored parameters. */
  manual: boolean;
  /** Retired alias retained for reading old settings/UI selections. */
  retired?: boolean;
  /** Unknown/`none` code falls through to the firmware default EU profile row. */
  fallsBackToDefault?: boolean;
}

export const MESHCOM_DEFAULT_COUNTRY_CODE = meshcomData.defaultCode;

/** Ordered list including `MAN` (id 7) and `none` (id 16). */
export const MESHCOM_COUNTRY_PROFILES: readonly MeshcomCountryProfile[] = meshcomData.profiles.map(
  (profile): MeshcomCountryProfile => ({
    id: profile.id,
    code: profile.code,
    frequencyMhz: profile.frequencyMhz,
    spreadingFactor: profile.spreadingFactor,
    bandwidthKhz: profile.bandwidthKhz,
    codingRate: profile.codingRate,
    preambleLength: profile.preambleLength,
    manual: profile.manual,
    ...('canonicalCode' in profile ? { canonicalCode: profile.canonicalCode! } : {}),
    ...('retired' in profile ? { retired: profile.retired! } : {}),
    ...('fallsBackToDefault' in profile ? { fallsBackToDefault: profile.fallsBackToDefault! } : {}),
  }),
);

const BY_ID = new Map(MESHCOM_COUNTRY_PROFILES.map((profile) => [profile.id, profile]));
const BY_CODE = new Map(
  MESHCOM_COUNTRY_PROFILES.map((profile) => [profile.code.toUpperCase(), profile]),
);

export function getMeshcomCountryById(id: number): MeshcomCountryProfile | undefined {
  return BY_ID.get(id);
}

/** Lookup by code; retired aliases such as `EU` still resolve to their table row. */
export function getMeshcomCountryByCode(code: string): MeshcomCountryProfile | undefined {
  return BY_CODE.get(code.trim().toUpperCase());
}

/** Code the firmware should receive for a UI/app value (`EU` → `EU8`). */
export function canonicalMeshcomCountryCode(code: string): string {
  const profile = getMeshcomCountryByCode(code);
  return (profile?.canonicalCode ?? profile?.code ?? code).trim();
}

export function meshcomProfileSupportsFixedRf(
  profile: MeshcomCountryProfile,
): profile is MeshcomCountryProfile & {
  frequencyMhz: number;
  spreadingFactor: number;
  bandwidthKhz: number;
  codingRate: number;
} {
  return (
    !profile.manual &&
    profile.frequencyMhz != null &&
    profile.spreadingFactor != null &&
    profile.bandwidthKhz != null &&
    profile.codingRate != null
  );
}

/** Fixed-profile regional outputs, grouped by identical RF parameters. */
export function meshcomCountryRadioProfiles(): RegionalRadioProfile[] {
  const bySignal = new Map<string, RegionalRadioProfile>();
  for (const profile of MESHCOM_COUNTRY_PROFILES) {
    if (!meshcomProfileSupportsFixedRf(profile)) continue;
    if (profile.retired || profile.fallsBackToDefault) continue;
    const frequencyHz = Math.round(profile.frequencyMhz * 1_000_000);
    const bandwidthHz = Math.round(profile.bandwidthKhz * 1000);
    const key = `${frequencyHz}:${bandwidthHz}:${profile.spreadingFactor}:${profile.codingRate}:${profile.preambleLength ?? 8}`;
    const existing = bySignal.get(key);
    if (existing) {
      bySignal.set(key, {
        ...existing,
        label: `${existing.label} / ${profile.code}`,
        regions: [
          ...(existing.regions ?? [existing.region].filter(Boolean)),
          profile.code,
        ] as string[],
        extras: {
          ...existing.extras,
          countryIds: `${String(existing.extras?.countryIds ?? existing.id)}|${profile.code}`,
        },
      });
      continue;
    }
    bySignal.set(key, {
      id: `meshcom_${profile.code.toLowerCase()}`,
      protocol: 'meshcom',
      label: `MeshCom ${profile.code}`,
      region: profile.code,
      regions: [profile.code],
      frequencyHz,
      bandwidthHz,
      spreadingFactor: profile.spreadingFactor,
      codingRate: profile.codingRate,
      ...(profile.preambleLength != null ? { preambleLength: profile.preambleLength } : {}),
      tier: 'country',
      notes:
        'Ham regional profile; switching country requires --setctry and reboots the MeshCom node.',
      extras: { countryId: profile.id, countryCode: profile.code },
    });
  }
  return [...bySignal.values()];
}
