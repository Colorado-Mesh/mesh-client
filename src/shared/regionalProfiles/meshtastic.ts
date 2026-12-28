import meshtasticData from './meshtasticRegions.json';

interface MeshtasticRegionProfile {
  id: string;
  presets: readonly string[];
  spacingMhz: number;
  paddingMhz: number;
  audioPermitted: boolean;
  licensedOnly: boolean;
}

export interface MeshtasticRegion {
  /** `Config.LoRaConfig.RegionCode` numeric value. */
  code: number;
  enumName: string;
  name: string;
  freqStartMhz: number;
  freqEndMhz: number;
  dutyCycle: number;
  powerLimitDbm: number;
  frequencySwitching: boolean;
  wideLora: boolean;
  profileId: string;
  defaultPresetEnumName: string;
  /** 0 = channel-name hash, -1 = preset-name hash, >0 = explicit slot. */
  overrideSlot: number;
}

interface MeshtasticModemPreset {
  enumName: string;
  code: number;
  subGhzBandwidthKhz: number;
  wideLoraBandwidthKhz: number;
  spreadingFactor: number;
  codingRate: number;
}

const MESHTASTIC_REGION_PROFILES: Readonly<Record<string, MeshtasticRegionProfile>> =
  meshtasticData.profiles;
export const MESHTASTIC_REGIONS: readonly MeshtasticRegion[] = meshtasticData.regions;
const MESHTASTIC_MODEM_PRESETS: readonly MeshtasticModemPreset[] = meshtasticData.modemPresets;

const REGION_BY_CODE = new Map(MESHTASTIC_REGIONS.map((region) => [region.code, region]));
const REGION_BY_NAME = new Map(MESHTASTIC_REGIONS.map((region) => [region.enumName, region]));
const PRESET_BY_NAME = new Map(MESHTASTIC_MODEM_PRESETS.map((preset) => [preset.enumName, preset]));

/** Firmware `DisplayFormatters::getModemPresetDisplayName(preset, false, true)` values. */
const PRESET_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  SHORT_TURBO: 'ShortTurbo',
  SHORT_SLOW: 'ShortSlow',
  SHORT_FAST: 'ShortFast',
  MEDIUM_SLOW: 'MediumSlow',
  MEDIUM_FAST: 'MediumFast',
  MEDIUM_TURBO: 'MediumTurbo',
  LONG_SLOW: 'LongSlow',
  LONG_FAST: 'LongFast',
  LONG_TURBO: 'LongTurbo',
  LONG_MODERATE: 'LongMod',
  LITE_FAST: 'LiteFast',
  LITE_SLOW: 'LiteSlow',
  NARROW_FAST: 'NarrowFast',
  NARROW_SLOW: 'NarrowSlow',
  TINY_FAST: 'TinyFast',
  TINY_SLOW: 'TinySlow',
};

function getMeshtasticRegionByCode(code: number): MeshtasticRegion | undefined {
  return REGION_BY_CODE.get(code);
}

export function getMeshtasticRegionByEnumName(name: string): MeshtasticRegion | undefined {
  return REGION_BY_NAME.get(name.toUpperCase());
}

function getMeshtasticRegionProfile(profileId: string): MeshtasticRegionProfile | undefined {
  return MESHTASTIC_REGION_PROFILES[profileId];
}

function getMeshtasticModemPreset(name: string): MeshtasticModemPreset | undefined {
  return PRESET_BY_NAME.get(name.toUpperCase());
}

function meshtasticPresetDisplayName(presetEnumName: string): string {
  return PRESET_DISPLAY_NAMES[presetEnumName.toUpperCase()] ?? 'Invalid';
}

const UTF8_ENCODER = new TextEncoder();

/** Firmware djb2 hash over the UTF-8 bytes of the channel name (uint32_t). */
function meshtasticHashString(value: string): number {
  let hash = 5381;
  for (const byte of UTF8_ENCODER.encode(value)) {
    hash = ((hash << 5) + hash + byte) >>> 0;
  }
  return hash >>> 0;
}

function meshtasticModemPresetParams(
  presetEnumName: string,
  wideLora: boolean,
): { bandwidthKhz: number; spreadingFactor: number; codingRate: number } | null {
  const preset = getMeshtasticModemPreset(presetEnumName);
  if (!preset) return null;
  return {
    bandwidthKhz: wideLora ? preset.wideLoraBandwidthKhz : preset.subGhzBandwidthKhz,
    spreadingFactor: preset.spreadingFactor,
    codingRate: preset.codingRate,
  };
}

const EU_SWAPPABLE_ENUM_NAMES = ['EU_868', 'EU_866', 'EU_N_868'] as const;

/** Firmware `checkOrClampConfigLora` preset normalization (default + EU sibling swap). */
function normalizeMeshtasticRegionPreset(
  region: MeshtasticRegion,
  requestedPreset: string | undefined,
  usePreset: boolean,
): { region: MeshtasticRegion; presetName: string } {
  const fallbackPreset = region.defaultPresetEnumName.toUpperCase();
  if (!usePreset) {
    return {
      region,
      presetName: (requestedPreset ?? fallbackPreset).toUpperCase(),
    };
  }
  const wanted = (requestedPreset ?? fallbackPreset).toUpperCase();
  const currentProfile = getMeshtasticRegionProfile(region.profileId);
  if (currentProfile?.presets.includes(wanted)) {
    return { region, presetName: wanted };
  }
  if ((EU_SWAPPABLE_ENUM_NAMES as readonly string[]).includes(region.enumName)) {
    for (const enumName of EU_SWAPPABLE_ENUM_NAMES) {
      const sibling = getMeshtasticRegionByEnumName(enumName);
      const siblingProfile = sibling ? getMeshtasticRegionProfile(sibling.profileId) : undefined;
      if (sibling && siblingProfile?.presets.includes(wanted)) {
        return { region: sibling, presetName: wanted };
      }
    }
  }
  return { region, presetName: fallbackPreset };
}

function meshtasticEffectiveBandwidthKhz(
  region: MeshtasticRegion,
  presetEnumName: string,
  usePreset: boolean,
  customBandwidthKhz: number | undefined,
): number | null {
  const profile = getMeshtasticRegionProfile(region.profileId);
  if (!profile) return null;
  if (usePreset) {
    return meshtasticModemPresetParams(presetEnumName, region.wideLora)?.bandwidthKhz ?? null;
  }
  const requested = customBandwidthKhz ?? 250;
  const spanFits =
    region.freqEndMhz - region.freqStartMhz >=
    profile.spacingMhz + profile.paddingMhz * 2 + requested / 1000;
  if (spanFits) return requested;
  return (
    meshtasticModemPresetParams(region.defaultPresetEnumName, region.wideLora)?.bandwidthKhz ?? 250
  );
}

function meshtasticFrequencySlotCount(
  region: MeshtasticRegion,
  presetEnumName: string,
  options?: { usePreset?: boolean; customBandwidthKhz?: number },
): number {
  const profile = getMeshtasticRegionProfile(region.profileId);
  if (!profile) return 0;
  const usePreset = options?.usePreset !== false;
  const bwKHz = meshtasticEffectiveBandwidthKhz(
    region,
    presetEnumName,
    usePreset,
    options?.customBandwidthKhz,
  );
  if (bwKHz == null) return 0;
  const slotWidthMhz = profile.spacingMhz + profile.paddingMhz * 2 + bwKHz / 1000;
  if (!(slotWidthMhz > 0)) return 0;
  return Math.round((region.freqEndMhz - region.freqStartMhz + profile.spacingMhz) / slotWidthMhz);
}

/**
 * Port of firmware `applyModemConfig` slot/frequency calculation. Returns the channel
 * frequency in Hz (before `frequency_offset`) and the 1-based resolved slot.
 */
export function resolveMeshtasticChannelFrequency(opts: {
  regionCode: number;
  presetEnumName?: string;
  usePreset?: boolean;
  customBandwidthKhz?: number;
  /** Primary channel name; defaults to the modem preset display name when blank. */
  channelName?: string;
  /** Requested 1-based channel slot; 0 derives from the firmware hash rule. */
  channelNum?: number;
  /** Frequency override in MHz; when non-zero the firmware ignores the slot. */
  overrideFrequencyMhz?: number;
}): { frequencyHz: number; slot: number; slotCount: number } | null {
  const requestedRegion = getMeshtasticRegionByCode(opts.regionCode);
  if (!requestedRegion || requestedRegion.enumName === 'UNSET') return null;
  const usePreset = opts.usePreset !== false;
  const { region, presetName } = normalizeMeshtasticRegionPreset(
    requestedRegion,
    opts.presetEnumName,
    usePreset,
  );
  const slotOptions = { ...opts, usePreset };
  if (opts.overrideFrequencyMhz && opts.overrideFrequencyMhz > 0) {
    return {
      frequencyHz: Math.round(opts.overrideFrequencyMhz * 1_000_000),
      slot: 0,
      slotCount: meshtasticFrequencySlotCount(region, presetName, slotOptions),
    };
  }
  const slotCount = meshtasticFrequencySlotCount(region, presetName, slotOptions);
  if (slotCount <= 0) return null;
  const requestedSlot = opts.channelNum ?? 0;
  let slot: number;
  if (requestedSlot > 0 && requestedSlot <= slotCount) {
    slot = requestedSlot;
  } else if (region.overrideSlot > 0 && region.overrideSlot <= slotCount) {
    slot = region.overrideSlot;
  } else if (region.overrideSlot === -1) {
    const presetDisplay = meshtasticPresetDisplayName(presetName);
    slot = (meshtasticHashString(presetDisplay) % slotCount) + 1;
  } else {
    const primaryName =
      opts.channelName !== undefined && opts.channelName !== ''
        ? opts.channelName
        : usePreset
          ? meshtasticPresetDisplayName(presetName)
          : 'Custom';
    slot = (meshtasticHashString(primaryName) % slotCount) + 1;
  }
  const profile = getMeshtasticRegionProfile(region.profileId);
  if (!profile) return null;
  const bwKHz = meshtasticEffectiveBandwidthKhz(
    region,
    presetName,
    usePreset,
    opts.customBandwidthKhz,
  );
  if (bwKHz == null) return null;
  const slotWidthMhz = profile.spacingMhz + profile.paddingMhz * 2 + bwKHz / 1000;
  const zeroBasedSlot = slot - 1;
  const freqMhz =
    region.freqStartMhz + bwKHz / 2000 + profile.paddingMhz + zeroBasedSlot * slotWidthMhz;
  return {
    frequencyHz: Math.round(freqMhz * 1_000_000),
    slot,
    slotCount,
  };
}
