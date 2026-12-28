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

/** Firmware djb2 hash (`uint32_t`) used for default frequency-slot selection. */
function meshtasticHashString(value: string): number {
  let hash = 5381;
  for (let i = 0; i < value.length; i++) {
    hash = ((hash << 5) + hash + value.charCodeAt(i)) >>> 0;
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

function meshtasticFrequencySlotCount(
  region: MeshtasticRegion,
  presetEnumName: string,
  options?: { usePreset?: boolean; customBandwidthKhz?: number },
): number {
  const profile = getMeshtasticRegionProfile(region.profileId);
  if (!profile) return 0;
  const usePreset = options?.usePreset !== false;
  let bwKHz: number;
  if (usePreset) {
    const params = meshtasticModemPresetParams(presetEnumName, region.wideLora);
    if (!params) return 0;
    bwKHz = params.bandwidthKhz;
  } else {
    const requested = options.customBandwidthKhz ?? 250;
    bwKHz =
      region.freqEndMhz - region.freqStartMhz <
      profile.spacingMhz + profile.paddingMhz * 2 + requested / 1000
        ? (meshtasticModemPresetParams(region.defaultPresetEnumName, region.wideLora)
            ?.bandwidthKhz ?? 250)
        : requested;
  }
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
  const region = getMeshtasticRegionByCode(opts.regionCode);
  if (!region || region.enumName === 'UNSET') return null;
  if (opts.overrideFrequencyMhz && opts.overrideFrequencyMhz > 0) {
    return {
      frequencyHz: Math.round(opts.overrideFrequencyMhz * 1_000_000),
      slot: 0,
      slotCount: meshtasticFrequencySlotCount(region, opts.presetEnumName ?? 'LONG_FAST', opts),
    };
  }
  const presetName = (opts.presetEnumName ?? 'LONG_FAST').toUpperCase();
  const usePreset = opts.usePreset !== false;
  const slotCount = meshtasticFrequencySlotCount(region, presetName, opts);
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
    const primaryName = opts.channelName?.trim()
      ? opts.channelName.trim()
      : usePreset
        ? meshtasticPresetDisplayName(presetName)
        : 'Custom';
    slot = (meshtasticHashString(primaryName) % slotCount) + 1;
  }
  const profile = getMeshtasticRegionProfile(region.profileId);
  if (!profile) return null;
  const params = meshtasticModemPresetParams(presetName, region.wideLora);
  const bwKHz = usePreset ? (params?.bandwidthKhz ?? 250) : (opts.customBandwidthKhz ?? 250);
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
