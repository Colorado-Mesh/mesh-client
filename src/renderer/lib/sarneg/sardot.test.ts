import { describe, expect, it } from 'vitest';

import { findSardotInText, formatSardotPlain, parseSardotPlain, sardotToLatLon } from './sardot';

describe('sarneg sardot', () => {
  it('parses sardot plaintext', () => {
    expect(parseSardotPlain('sardot 045 2.35km')).toEqual({
      bearingDeg: 45,
      distanceKm: 2.35,
    });
  });

  it('round-trips a short north offset', () => {
    const origin = { lat: 40, lon: -105 };
    const dest = sardotToLatLon(origin, 0, 2.35);
    const plain = formatSardotPlain(origin, dest);
    const parsed = parseSardotPlain(plain);
    expect(parsed).not.toBeNull();
    expect(parsed!.bearingDeg).toBe(0);
    expect(parsed!.distanceKm).toBeCloseTo(2.35, 1);
  });

  it('finds sardot inside decoded text', () => {
    expect(findSardotInText('meet sardot 045 2.35km soon')).toEqual({
      bearingDeg: 45,
      distanceKm: 2.35,
      index: 5,
    });
  });

  it('finds a later valid fragment after an invalid marker hit', () => {
    expect(findSardotInText('sardot nope then SARDOT 045 2.35KM')).toEqual({
      bearingDeg: 45,
      distanceKm: 2.35,
      index: 17,
    });
  });
});
