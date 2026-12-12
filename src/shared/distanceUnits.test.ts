import { describe, expect, it } from 'vitest';

import { convertDisplayedDistance, KM_PER_MILE, kmToMiles, milesToKm } from './distanceUnits';

describe('distanceUnits', () => {
  it('converts statute miles and kilometers exactly', () => {
    expect(milesToKm(1)).toBe(KM_PER_MILE);
    expect(kmToMiles(KM_PER_MILE)).toBe(1);
    expect(milesToKm(5)).toBeCloseTo(8.04672, 5);
  });

  it('converts a displayed distance filter when the unit flips and does not raise a same-unit value', () => {
    expect(convertDisplayedDistance(500, 'km', 'miles')).toBe(311);
    expect(convertDisplayedDistance(500, 'miles', 'km')).toBe(805);
    expect(convertDisplayedDistance(500, 'km', 'km')).toBe(500);
    expect(convertDisplayedDistance(0.2, 'miles', 'km')).toBe(1);
  });
});
