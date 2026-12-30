import { describe, expect, it } from 'vitest';

import {
  getMeshcomCountryByCode,
  getMeshcomCountryById,
  meshcomCountryOptionLabel,
  meshcomCountryToSitePlannerRf,
  meshcomFrequencyToSitePlannerBand,
} from './meshcomCountryProfiles';

describe('meshcomCountryProfiles', () => {
  it('looks up by id and code', () => {
    expect(getMeshcomCountryById(0)?.code).toBe('EU');
    expect(getMeshcomCountryByCode('915')?.frequencyMhz).toBe(906.875);
    expect(getMeshcomCountryByCode('EU')).toMatchObject({
      spreadingFactor: 11,
      bandwidthKhz: 250,
    });
    expect(getMeshcomCountryByCode('UK')).toMatchObject({
      spreadingFactor: 10,
      bandwidthKhz: 125,
    });
  });

  it('maps firmware country RF into site-planner bands', () => {
    expect(meshcomFrequencyToSitePlannerBand(433.175)).toBe(433);
    expect(meshcomFrequencyToSitePlannerBand(869.525)).toBe(868);
    expect(meshcomFrequencyToSitePlannerBand(906.875)).toBe(915);
    expect(meshcomCountryToSitePlannerRf('915')).toEqual({
      frequencyMhz: 915,
      spreadingFactor: 11,
      bandwidthKhz: 250,
    });
    expect(meshcomCountryToSitePlannerRf('MAN')).toEqual({
      frequencyMhz: 433,
      spreadingFactor: 11,
      bandwidthKhz: 250,
    });
  });

  it('formats country select labels with frequency when known', () => {
    expect(meshcomCountryOptionLabel(getMeshcomCountryByCode('EU')!)).toBe(
      'EU (→ EU8) — 433.175 MHz',
    );
    expect(meshcomCountryOptionLabel(getMeshcomCountryByCode('MAN')!)).toBe('MAN');
  });
});
