import { describe, expect, it } from 'vitest';

import {
  assessLinkWithTerrain,
  estimateMaxRangeM,
  freeSpacePathLossDb,
  linkMarginDb,
  type LoRaLinkBudgetParams,
  radioHorizonM,
} from './linkBudget';
import { sitesFromGeoJson, sitesToGeoJson } from './siteGeoJson';
import type { SitePlannerSite } from './types';

const BASE: LoRaLinkBudgetParams = {
  frequencyMhz: 915,
  spreadingFactor: 9,
  bandwidthKhz: 125,
  txPowerDbm: 22,
  txAntennaHeightM: 5,
};

describe('linkBudget', () => {
  it('computes FSPL and range', () => {
    expect(freeSpacePathLossDb(0, 915)).toBe(0);
    expect(estimateMaxRangeM(BASE)).toBeGreaterThan(1000);
    expect(estimateMaxRangeM({ ...BASE, txPowerDbm: -100 })).toBe(0);
  });

  it('computes the 4/3-earth radio horizon from both antenna heights', () => {
    // 4.12 km * (sqrt(h1 m) + sqrt(h2 m)): 2 m and 2 m is about 11.66 km.
    expect(radioHorizonM(2, 2)).toBeCloseTo(11_658, -1);
    expect(radioHorizonM(30, 30)).toBeCloseTo(45_152, -1);
    expect(radioHorizonM(30, 2)).toBeCloseTo(28_405, -1);
    expect(radioHorizonM(0, 0)).toBe(0);
    expect(radioHorizonM(-5, 4)).toBeCloseTo(8_244, -1);
  });

  it('caps the range at the radio horizon when the link budget reaches further', () => {
    // SF12 at 22 dBm reaches past the 50 km cap in free space alone.
    const longBudget = { ...BASE, spreadingFactor: 12 as const };
    expect(estimateMaxRangeM({ ...longBudget, txAntennaHeightM: 2, rxAntennaHeightM: 2 })).toBe(
      radioHorizonM(2, 2),
    );
    expect(
      estimateMaxRangeM({ ...longBudget, txAntennaHeightM: 30, rxAntennaHeightM: 30 }),
    ).toBeCloseTo(45_152, -1);
    expect(estimateMaxRangeM({ ...longBudget, txAntennaHeightM: 100, rxAntennaHeightM: 100 })).toBe(
      50_000,
    );
    expect(estimateMaxRangeM({ ...longBudget, txAntennaHeightM: 0, rxAntennaHeightM: 0 })).toBe(0);
  });

  it('uses the transmit height for the far end when no receive height is given', () => {
    const longBudget = { ...BASE, spreadingFactor: 12 as const, txAntennaHeightM: 2 };
    expect(estimateMaxRangeM(longBudget)).toBe(radioHorizonM(2, 2));
  });

  it('keeps the link budget limit when it is shorter than the horizon', () => {
    // SF7 at 0 dBm: 117 dB of budget, FSPL reaches it near 18.5 km, inside a 45 km horizon.
    const shortBudget: LoRaLinkBudgetParams = {
      ...BASE,
      spreadingFactor: 7,
      txPowerDbm: 0,
      txAntennaHeightM: 30,
      rxAntennaHeightM: 30,
    };
    const range = estimateMaxRangeM(shortBudget);
    expect(range).toBeGreaterThan(18_000);
    expect(range).toBeLessThan(19_000);
    expect(linkMarginDb(shortBudget, range)).toBeGreaterThanOrEqual(0);
  });

  it('marks obstructed terrain infeasible', () => {
    expect(
      assessLinkWithTerrain({
        budget: BASE,
        distancesM: [0, 500, 1000],
        elevationsM: [100, 300, 100],
        antennaHeightStartM: 5,
        antennaHeightEndM: 5,
      }).feasible,
    ).toBe('no');
  });

  it('round trips site geojson', () => {
    const site: SitePlannerSite = {
      id: 'a',
      name: 'S',
      lat: 39.7,
      lon: -105.2,
      antennaHeightM: 8,
      groundElevationM: null,
      frequencyMhz: 915,
      spreadingFactor: 10,
      bandwidthKhz: 125,
      txPowerDbm: 20,
    };
    expect(sitesFromGeoJson(sitesToGeoJson([site]))[0]?.id).toBe('a');
  });
});
