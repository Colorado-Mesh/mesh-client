import { describe, expect, it } from 'vitest';

import { pointInCircle, pointInPolygon, pointInSector } from './alertSectorGeometry';

describe('alertSectorGeometry', () => {
  it('detects points inside a circle', () => {
    const center = { lat: 40, lon: -105 };
    expect(pointInCircle({ lat: 40.001, lon: -105 }, center, 500)).toBe(true);
    expect(pointInCircle({ lat: 41, lon: -105 }, center, 500)).toBe(false);
  });

  it('detects points inside a polygon', () => {
    const ring = [
      { lat: 40, lon: -105 },
      { lat: 40.1, lon: -105 },
      { lat: 40.1, lon: -104.9 },
      { lat: 40, lon: -104.9 },
    ];
    expect(pointInPolygon({ lat: 40.05, lon: -104.95 }, ring)).toBe(true);
    expect(pointInPolygon({ lat: 39.9, lon: -105 }, ring)).toBe(false);
  });

  it('applies margin hysteresis for circles', () => {
    const shape = {
      kind: 'circle' as const,
      center: { lat: 40, lon: -105 },
      radiusM: 100,
    };
    const justOutside = { lat: 40.0012, lon: -105 };
    expect(pointInSector(justOutside, shape, 0)).toBe(false);
    expect(pointInSector(justOutside, shape, 200)).toBe(true);
  });
});
