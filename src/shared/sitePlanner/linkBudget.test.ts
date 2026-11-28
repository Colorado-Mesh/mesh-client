import { describe, expect, it } from 'vitest';

import {
  assessLinkWithTerrain,
  estimateMaxRangeM,
  freeSpacePathLossDb,
  type LoRaLinkBudgetParams,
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
