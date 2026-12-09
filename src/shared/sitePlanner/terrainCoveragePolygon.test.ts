import { describe, expect, it } from 'vitest';

import { computeTerrainCoveragePolygon } from './terrainCoveragePolygon';

describe('computeTerrainCoveragePolygon', () => {
  it('reaches near max range on a flat DEM', () => {
    const elevationAt = () => 1000;
    const result = computeTerrainCoveragePolygon(
      {
        lat: 40,
        lon: -105,
        // 5 km @ 915 MHz has ~20.2 m 1st Fresnel radius at midpoint; a 30 m mast clears flat ground.
        antennaHeightM: 30,
        frequencyMhz: 915,
        maxRangeM: 5000,
      },
      elevationAt,
      { rayCount: 12 },
    );
    expect(result.ring.length).toBe(13); // closed
    expect(result.approximate).toBe(false);
    // Sample one vertex distance roughly near maxRange
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- strict-shared requires non-null on indexed access
    const tip = result.ring[0]!;
    const dLat = tip.lat - 40;
    const dLon = tip.lon - -105;
    const approxM = Math.sqrt(dLat * dLat + dLon * dLon) * 111_000;
    expect(approxM).toBeGreaterThan(3000);
  });

  it('returns a closed ring when a ridge is present', () => {
    const elevationAt = (lat: number) => {
      if (lat > 40.005 && lat < 40.03) return 3500;
      return 1000;
    };
    const blocked = computeTerrainCoveragePolygon(
      {
        lat: 40,
        lon: -105,
        antennaHeightM: 2,
        frequencyMhz: 915,
        maxRangeM: 10_000,
      },
      elevationAt,
      { rayCount: 8 },
    );
    expect(blocked.ring.length).toBe(9);
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- strict-shared requires non-null on indexed access
    const first = blocked.ring[0]!;
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion -- strict-shared requires non-null on indexed access
    const last = blocked.ring[blocked.ring.length - 1]!;
    expect(first.lat).toBeCloseTo(last.lat, 6);
    expect(first.lon).toBeCloseTo(last.lon, 6);
  });

  it('marks approximate when samples are missing', () => {
    const elevationAt = () => null;
    const result = computeTerrainCoveragePolygon(
      {
        lat: 40,
        lon: -105,
        antennaHeightM: 10,
        frequencyMhz: 915,
        maxRangeM: 2000,
      },
      elevationAt,
      { rayCount: 8 },
    );
    expect(result.approximate).toBe(true);
  });
});
