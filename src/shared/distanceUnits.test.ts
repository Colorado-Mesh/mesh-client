import { describe, expect, it } from 'vitest';

import { KM_PER_MILE, kmToMiles, milesToKm } from './distanceUnits';

describe('distanceUnits', () => {
  it('converts statute miles and kilometers exactly', () => {
    expect(milesToKm(1)).toBe(KM_PER_MILE);
    expect(kmToMiles(KM_PER_MILE)).toBe(1);
    expect(milesToKm(5)).toBeCloseTo(8.04672, 5);
  });
});
