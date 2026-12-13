import { describe, expect, it } from 'vitest';

import {
  convertDisplayedDistance,
  convertExactDistance,
  KM_PER_MILE,
  kmToMiles,
  milesToKm,
} from './distanceUnits';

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

  it('round-trips 1 km and 500 km from the unrounded radius', () => {
    for (const km of [1, 500]) {
      const miles = convertExactDistance(km, 'km', 'miles');
      expect(convertExactDistance(miles, 'miles', 'km')).toBeCloseTo(km, 8);
    }
    // Integer display of 2 km is 1 mile, and that integer converts back to 2 km.
    expect(convertDisplayedDistance(2, 'km', 'miles')).toBe(1);
    expect(convertDisplayedDistance(1, 'miles', 'km')).toBe(2);
    expect(convertExactDistance(convertExactDistance(2, 'km', 'miles'), 'miles', 'km')).toBeCloseTo(
      2,
      8,
    );
  });
});
