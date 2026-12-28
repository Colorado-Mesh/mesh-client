import { describe, expect, it } from 'vitest';

import {
  canonicalMeshcomCountryCode,
  dedupeRadioProfilesBySignal,
  getMeshcomCountryByCode,
  getMeshtasticRegionByEnumName,
  MESHCOM_COUNTRY_PROFILES,
  meshcomCountryRadioProfiles,
  MESHCORE_PRESETS,
  meshcorePresetRadioProfiles,
  MESHTASTIC_REGIONS,
  parseMeshcoreSuggestedRadioSettings,
  regionalScanProfilesForProtocol,
  resolveMeshtasticChannelFrequency,
  RETICULUM_RNODE_PROFILES,
  reticulumRnodeRadioProfiles,
} from './catalog';
import { MESHCOM_DEFAULT_COUNTRY_CODE, meshcomProfileSupportsFixedRf } from './meshcom';

describe('shared regional profile catalog', () => {
  it('Meshtastic regions cover firmware table and resolve firmware slot formulas', () => {
    expect(MESHTASTIC_REGIONS.length).toBe(35);
    expect(MESHTASTIC_REGIONS.some((region) => region.enumName === 'US')).toBe(true);
    expect(MESHTASTIC_REGIONS.some((region) => region.enumName === 'ITU1_2M')).toBe(true);
    expect(MESHTASTIC_REGIONS.some((region) => region.enumName === 'LORA_24')).toBe(true);

    const us = getMeshtasticRegionByEnumName('US');
    const eu868 = getMeshtasticRegionByEnumName('EU_868');
    expect(
      resolveMeshtasticChannelFrequency({
        regionCode: us!.code,
        presetEnumName: 'LONG_FAST',
        channelNum: 1,
      }),
    ).toEqual({ frequencyHz: 902_125_000, slot: 1, slotCount: 104 });
    expect(
      resolveMeshtasticChannelFrequency({
        regionCode: us!.code,
        presetEnumName: 'LONG_FAST',
        channelName: 'LongFast',
      }),
    ).toEqual({ frequencyHz: 906_875_000, slot: 20, slotCount: 104 });
    expect(
      resolveMeshtasticChannelFrequency({
        regionCode: eu868!.code,
        presetEnumName: 'LONG_FAST',
      }),
    ).toEqual({ frequencyHz: 869_525_000, slot: 1, slotCount: 1 });

    const itu1 = getMeshtasticRegionByEnumName('ITU1_2M');
    expect(
      resolveMeshtasticChannelFrequency({
        regionCode: itu1!.code,
        presetEnumName: 'TINY_FAST',
        channelName: 'anything',
      }),
    ).toEqual({ frequencyHz: 144_510_000, slot: 26, slotCount: 100 });
    // Omitted preset resolves to the region default (TINY_FAST for ITU1_2M).
    expect(
      resolveMeshtasticChannelFrequency({
        regionCode: itu1!.code,
      }),
    ).toEqual({ frequencyHz: 144_510_000, slot: 26, slotCount: 100 });

    // Supplied channel names are hashed byte-for-byte (UTF-8, whitespace preserved).
    expect(
      resolveMeshtasticChannelFrequency({
        regionCode: us!.code,
        presetEnumName: 'LONG_FAST',
        channelName: 'LongFast ',
      }),
    ).toEqual({ frequencyHz: 924_875_000, slot: 92, slotCount: 104 });
    expect(
      resolveMeshtasticChannelFrequency({
        regionCode: us!.code,
        presetEnumName: 'LONG_FAST',
        channelName: 'é',
      }),
    ).toEqual({ frequencyHz: 922_375_000, slot: 82, slotCount: 104 });

    // Custom bandwidth uses the same effective bandwidth for slots and frequency;
    // an oversized request falls back to the region default preset bandwidth (LongFast 250 kHz).
    expect(
      resolveMeshtasticChannelFrequency({
        regionCode: us!.code,
        usePreset: false,
        customBandwidthKhz: 500,
        channelNum: 1,
      }),
    ).toEqual({ frequencyHz: 902_250_000, slot: 1, slotCount: 52 });
    expect(
      resolveMeshtasticChannelFrequency({
        regionCode: us!.code,
        usePreset: false,
        customBandwidthKhz: 100_000,
        channelNum: 1,
      }),
    ).toEqual({ frequencyHz: 902_125_000, slot: 1, slotCount: 104 });
    expect(
      resolveMeshtasticChannelFrequency({
        regionCode: us!.code,
        usePreset: false,
        channelNum: 1,
      }),
    ).toEqual({ frequencyHz: 902_125_000, slot: 1, slotCount: 104 });
  });

  it('MeshCore bundled presets match the community API shape and parse safely', () => {
    expect(MESHCORE_PRESETS.length).toBe(27);
    expect(MESHCORE_PRESETS.some((preset) => preset.title === 'USA')).toBe(true);
    expect(MESHCORE_PRESETS.find((preset) => preset.title === 'Canada')?.pathHashSize).toBe(3);

    const parsed = parseMeshcoreSuggestedRadioSettings({
      config: {
        suggested_radio_settings: {
          entries: [
            {
              title: 'Test Region',
              frequency: '915.800',
              spreading_factor: '10',
              bandwidth: '250',
              coding_rate: '5',
              network_settings: { path_hash_size: 2 },
            },
            { title: 'Missing frequency', spreading_factor: '10' },
            null,
          ],
        },
      },
    });
    expect(parsed).toEqual([
      {
        id: 'meshcore_test-region',
        title: 'Test Region',
        description: '',
        frequencyMhz: 915.8,
        spreadingFactor: 10,
        bandwidthKhz: 250,
        codingRate: 5,
        pathHashSize: 2,
      },
    ]);
    expect(parseMeshcoreSuggestedRadioSettings(null)).toEqual([]);
    expect(
      parseMeshcoreSuggestedRadioSettings({
        config: { suggested_radio_settings: { entries: 'nope' } },
      }),
    ).toEqual([]);
  });

  it('MeshCom table matches upstream fields and canonical EU8 behavior', () => {
    expect(MESHCOM_COUNTRY_PROFILES.length).toBe(17);
    expect(MESHCOM_DEFAULT_COUNTRY_CODE).toBe('EU8');
    expect(canonicalMeshcomCountryCode('EU')).toBe('EU8');
    expect(canonicalMeshcomCountryCode('eu')).toBe('EU8');
    expect(canonicalMeshcomCountryCode('UK')).toBe('UK');

    const eu8 = getMeshcomCountryByCode('EU8');
    expect(eu8).toMatchObject({
      frequencyMhz: 433.175,
      bandwidthKhz: 250,
      spreadingFactor: 11,
      codingRate: 6,
      preambleLength: 8,
      manual: false,
    });
    expect(meshcomProfileSupportsFixedRf(eu8!)).toBe(true);

    const man = getMeshcomCountryByCode('MAN');
    expect(man?.manual).toBe(true);
    expect(meshcomProfileSupportsFixedRf(man!)).toBe(false);

    const none = getMeshcomCountryByCode('none');
    expect(none?.fallsBackToDefault).toBe(true);
    expect(none).toMatchObject({ frequencyMhz: 433.175, spreadingFactor: 11, codingRate: 6 });
  });

  it('Reticulum profile catalog includes updated wiki entries and keeps regulatory caps', () => {
    expect(RETICULUM_RNODE_PROFILES.length).toBe(35);
    expect(new Set(RETICULUM_RNODE_PROFILES.map((profile) => profile.id)).size).toBe(
      RETICULUM_RNODE_PROFILES.length,
    );
    expect(RETICULUM_RNODE_PROFILES.find((profile) => profile.id === 'rnode_no')?.frequency).toBe(
      869_431_250,
    );
    expect(
      RETICULUM_RNODE_PROFILES.filter((profile) => profile.tier === 'community').map((p) => p.id),
    ).toEqual(
      expect.arrayContaining([
        'rnode_au_sydney',
        'rnode_cn_shanghai',
        'rnode_it_genova',
        'rnode_se_gothenburg',
        'rnode_ch_bern',
      ]),
    );
    expect(
      RETICULUM_RNODE_PROFILES.find((profile) => profile.id === 'rnode_kr')?.max_eirp_dbm,
    ).toBe(14);
    expect(reticulumRnodeRadioProfiles().every((profile) => profile.tier !== 'legacy')).toBe(true);
  });

  it('normalizes scan profiles and deduplicates identical MeshCom signals', () => {
    const meshcore = regionalScanProfilesForProtocol('meshcore');
    expect(meshcore).toHaveLength(27);
    expect(meshcore[0]).toMatchObject({ protocol: 'meshcore', frequencyHz: 915_800_000 });

    const meshcom = meshcomCountryRadioProfiles();
    expect(meshcom.length).toBeGreaterThan(5);
    expect(dedupeRadioProfilesBySignal(meshcom)).toHaveLength(meshcom.length);
    expect(meshcorePresetRadioProfiles()).toHaveLength(MESHCORE_PRESETS.length);
    expect(regionalScanProfilesForProtocol('meshtastic')).toEqual([]);
  });
});
