import { describe, expect, it } from 'vitest';

import {
  applyReticulumRnodePresetDefaults,
  defaultReticulumRnodePresetForRegion,
  forceApplyReticulumRnodePresetDefaults,
  getReticulumRnodeRfProfile,
  resolveReticulumRnodeCanonicalPresetId,
  reticulumRnodeParamsMatchProfile,
  reticulumRnodeProfilesByTier,
  rnodeRfEirpValidationErrorKey,
} from './reticulumRnodeRfProfiles';

describe('reticulumRnodeRfProfiles', () => {
  it('US coordinated is 914.875 MHz SF8', () => {
    const us = getReticulumRnodeRfProfile('rnode_us');
    expect(us?.frequency).toBe(914_875_000);
    expect(us?.bandwidth).toBe(125_000);
    expect(us?.spreading_factor).toBe(8);
  });

  it('legacy rnode_us915 aliases US coordinated frequency', () => {
    const legacy = getReticulumRnodeRfProfile('rnode_us915');
    expect(legacy?.frequency).toBe(914_875_000);
    expect(resolveReticulumRnodeCanonicalPresetId('rnode_us915')).toBe('rnode_us');
  });

  it('legacy rnode_eu868 uses 867.2 MHz fallback', () => {
    const eu = getReticulumRnodeRfProfile('rnode_eu868');
    expect(eu?.frequency).toBe(867_200_000);
    expect(resolveReticulumRnodeCanonicalPresetId('rnode_eu868')).toBe('rnode_eu_fallback');
  });

  it('includes global fallback profiles', () => {
    const fallbacks = reticulumRnodeProfilesByTier('fallback');
    expect(fallbacks.map((p) => p.id).sort()).toEqual(
      [
        'rnode_2g4_fallback',
        'rnode_americas_915',
        'rnode_eu_fallback',
        'rnode_eu_high_fallback',
        'rnode_in',
        'rnode_jp',
        'rnode_kr',
        'rnode_nz',
      ].sort(),
    );
    expect(getReticulumRnodeRfProfile('rnode_2g4_fallback')?.frequency).toBe(2_427_000_000);
  });

  it('defaultReticulumRnodePresetForRegion maps known regions', () => {
    expect(defaultReticulumRnodePresetForRegion('US')).toBe('rnode_us');
    expect(defaultReticulumRnodePresetForRegion('GB')).toBe('rnode_uk');
    expect(defaultReticulumRnodePresetForRegion('DE')).toBe('rnode_de_berlin');
    expect(defaultReticulumRnodePresetForRegion('CA')).toBe('rnode_americas_915');
    expect(defaultReticulumRnodePresetForRegion('JP')).toBe('rnode_jp');
    expect(defaultReticulumRnodePresetForRegion('FR')).toBe('rnode_eu_fallback');
    expect(defaultReticulumRnodePresetForRegion('ZZ')).toBe('');
    expect(defaultReticulumRnodePresetForRegion(undefined)).toBe('');
  });

  it('matches params to profile', () => {
    const match = reticulumRnodeParamsMatchProfile({
      frequency: 914_875_000,
      bandwidth: 125_000,
      spreading_factor: 8,
      coding_rate: 5,
    });
    expect(match?.profile.id).toBe('rnode_us');
    expect(match?.tier).toBe('coordinated');
  });

  it('applyReticulumRnodePresetDefaults fills US fields', () => {
    const out = applyReticulumRnodePresetDefaults('rnode_us', {});
    expect(out.frequency).toBe(914_875_000);
    expect(out.spreading_factor).toBe(8);
  });

  it('forceApplyReticulumRnodePresetDefaults overwrites partial params', () => {
    const out = forceApplyReticulumRnodePresetDefaults('rnode_us915');
    expect(out?.frequency).toBe(914_875_000);
    expect(out?.txpower).toBe(17);
    expect(forceApplyReticulumRnodePresetDefaults('unknown_preset')).toBeNull();
  });

  it('forceApplyReticulumRnodePresetDefaults applies South Korea EIRP-adjusted TX', () => {
    const out = forceApplyReticulumRnodePresetDefaults('rnode_kr');
    expect(out?.frequency).toBe(922_100_000);
    expect(out?.txpower).toBe(11);
  });

  it('rnodeRfEirpValidationErrorKey enforces conducted plus antenna gain within cap', () => {
    expect(rnodeRfEirpValidationErrorKey('rnode_kr', { txpower: '14', antennaGainDbi: '3' })).toBe(
      'krEirpExceedsCap',
    );
    expect(
      rnodeRfEirpValidationErrorKey('rnode_kr', { txpower: '11', antennaGainDbi: '3' }),
    ).toBeNull();
    expect(rnodeRfEirpValidationErrorKey('rnode_kr', { txpower: '', antennaGainDbi: '6' })).toBe(
      'krTxPowerRequired',
    );
    expect(
      rnodeRfEirpValidationErrorKey(
        'rnode_kr',
        { txpower: '2', antennaGainDbi: '10' },
        { presetChangeForcesPresetTxpower: true },
      ),
    ).toBeNull();
    expect(
      rnodeRfEirpValidationErrorKey(
        'rnode_kr',
        { txpower: '0', antennaGainDbi: '3' },
        { presetChangeForcesPresetTxpower: true },
      ),
    ).toBe('krTxPowerBelowMinimum');
    expect(
      rnodeRfEirpValidationErrorKey(
        'rnode_kr',
        { txpower: '', antennaGainDbi: '10' },
        { presetChangeForcesPresetTxpower: true, fallbackConductedTxpowerDbm: 2 },
      ),
    ).toBeNull();
    expect(
      rnodeRfEirpValidationErrorKey(
        'rnode_kr',
        { txpower: '12', antennaGainDbi: '3' },
        { presetChangeForcesPresetTxpower: true },
      ),
    ).toBe('krEirpExceedsCap');
    expect(rnodeRfEirpValidationErrorKey('rnode_us', { txpower: '20', antennaGainDbi: '5' })).toBe(
      null,
    );
  });
});
