import { describe, expect, it } from 'vitest';

import {
  isDisplayableCoord,
  latestPositionHistoryPoint,
  latestTrackedPositionEqual,
  nodeHasDisplayablePosition,
  resolveNodeMapPosition,
  validateCoords,
} from './coordUtils';

describe('nodeHasDisplayablePosition', () => {
  it('returns false for null or null island', () => {
    expect(nodeHasDisplayablePosition({ latitude: null, longitude: null })).toBe(false);
    expect(nodeHasDisplayablePosition({ latitude: 0, longitude: 0 })).toBe(false);
  });

  it('returns true for valid coordinates', () => {
    expect(nodeHasDisplayablePosition({ latitude: 39.7, longitude: -104.9 })).toBe(true);
  });
});

describe('resolveNodeMapPosition', () => {
  it('prefers node DB coordinates over tracked history', () => {
    expect(
      resolveNodeMapPosition({ latitude: 40, longitude: -105 }, { lat: 41, lon: -106 }),
    ).toEqual({ lat: 40, lon: -105 });
  });

  it('falls back to latest tracked point', () => {
    expect(resolveNodeMapPosition({ latitude: 0, longitude: 0 }, { lat: 41, lon: -106 })).toEqual({
      lat: 41,
      lon: -106,
    });
  });

  it('rejects null-island tracked fallback', () => {
    expect(
      resolveNodeMapPosition({ latitude: null, longitude: null }, { lat: 0, lon: 0 }),
    ).toBeNull();
  });
});

describe('isDisplayableCoord', () => {
  it('rejects null island, non-finite, and out-of-range values while allowing Equator/Prime Meridian (MAP-04)', () => {
    expect(isDisplayableCoord(0, 0)).toBe(false);
    expect(isDisplayableCoord(Number.NaN, 1)).toBe(false);
    expect(isDisplayableCoord(Number.POSITIVE_INFINITY, 1)).toBe(false);
    expect(isDisplayableCoord(214.7, 300)).toBe(false);
    expect(isDisplayableCoord(-91, 0)).toBe(false);
    expect(isDisplayableCoord(0, 181)).toBe(false);
    expect(isDisplayableCoord(0, -78.5)).toBe(true);
    expect(isDisplayableCoord(51.5, 0)).toBe(true);
    expect(isDisplayableCoord(39.7, -104.9)).toBe(true);
  });
});

describe('validateCoords (MAP-04)', () => {
  it('rejects NaN, Infinity, Null Island, and out-of-range coordinates', () => {
    expect(validateCoords(Number.NaN, Number.NaN).valid).toBe(false);
    expect(validateCoords(Number.POSITIVE_INFINITY, -105).valid).toBe(false);
    expect(validateCoords(40, Number.NEGATIVE_INFINITY).valid).toBe(false);
    expect(validateCoords(0, 0).valid).toBe(false);
    expect(validateCoords(95, 0).valid).toBe(false);
    expect(validateCoords(0, -181).valid).toBe(false);
  });

  it('accepts valid Equator (0, lon) and Prime Meridian (lat, 0) coordinates', () => {
    expect(validateCoords(0, -78.5)).toEqual({ valid: true });
    expect(validateCoords(51.5, 0)).toEqual({ valid: true });
  });
});

describe('latestTrackedPositionEqual', () => {
  it('treats identical coordinates as equal despite different object refs', () => {
    expect(latestTrackedPositionEqual({ lat: 40, lon: -105 }, { lat: 40, lon: -105 })).toBe(true);
  });

  it('detects coordinate changes and null transitions', () => {
    expect(latestTrackedPositionEqual({ lat: 40, lon: -105 }, { lat: 41, lon: -105 })).toBe(false);
    expect(latestTrackedPositionEqual(null, null)).toBe(true);
    expect(latestTrackedPositionEqual(null, { lat: 1, lon: 2 })).toBe(false);
  });
});

describe('latestPositionHistoryPoint', () => {
  it('returns newest point by timestamp', () => {
    expect(
      latestPositionHistoryPoint([
        { t: 100, lat: 1, lon: 2 },
        { t: 300, lat: 3, lon: 4 },
        { t: 200, lat: 5, lon: 6 },
      ]),
    ).toEqual({ lat: 3, lon: 4 });
  });

  it('returns null when newest point is null island', () => {
    expect(
      latestPositionHistoryPoint([
        { t: 100, lat: 40, lon: -105 },
        { t: 200, lat: 0, lon: 0 },
      ]),
    ).toBeNull();
  });
});
