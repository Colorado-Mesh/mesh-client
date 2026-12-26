import { describe, expect, it } from 'vitest';

import { meshcomUvIndexFromAprsComment, meshcomWindKmhToMs } from './meshcomWeatherWire';

describe('meshcomWeatherWire', () => {
  it('converts wind km/h to m/s', () => {
    expect(meshcomWindKmhToMs(36)).toBe(10);
    expect(meshcomWindKmhToMs(0)).toBe(0);
  });

  it('reads /S= UV index and leaves a missing tag undefined', () => {
    expect(meshcomUvIndexFromAprsComment(' /T=21.5/S=3.2/H=40')).toBe(3.2);
    expect(meshcomUvIndexFromAprsComment('/S=0')).toBe(0);
    expect(meshcomUvIndexFromAprsComment('/T=21.5')).toBeUndefined();
    expect(meshcomUvIndexFromAprsComment('/S=')).toBeUndefined();
    expect(meshcomUvIndexFromAprsComment(undefined)).toBeUndefined();
  });
});
