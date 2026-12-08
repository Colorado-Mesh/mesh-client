import { describe, expect, it } from 'vitest';

import { MAP_BASEMAPS } from '@/renderer/lib/mapBasemapUtils';

import {
  AUTO_DAY_NIGHT_DAY_END_HOUR,
  AUTO_DAY_NIGHT_DAY_START_HOUR,
  isAutoNightBasemap,
  isOsmFamilyBasemapId,
  resolveEffectiveMapBasemap,
} from './autoDayNightBasemap';

describe('isAutoNightBasemap', () => {
  it('is day inside the fixed local window', () => {
    const noon = new Date(2026, 5, 15, 12, 0, 0);
    expect(isAutoNightBasemap(noon)).toBe(false);
    const dawn = new Date(2026, 5, 15, AUTO_DAY_NIGHT_DAY_START_HOUR, 0, 0);
    expect(isAutoNightBasemap(dawn)).toBe(false);
  });

  it('is night outside the fixed local window', () => {
    const evening = new Date(2026, 5, 15, AUTO_DAY_NIGHT_DAY_END_HOUR, 0, 0);
    expect(isAutoNightBasemap(evening)).toBe(true);
    const early = new Date(2026, 5, 15, AUTO_DAY_NIGHT_DAY_START_HOUR - 1, 59, 0);
    expect(isAutoNightBasemap(early)).toBe(true);
  });
});

describe('resolveEffectiveMapBasemap', () => {
  it('keeps osm tile URL when auto night applies to dark selection', () => {
    const night = new Date(2026, 5, 15, 22, 0, 0);
    const config = resolveEffectiveMapBasemap('dark', [], {
      autoDayNight: true,
      now: night,
    });
    expect(config.url).toBe(MAP_BASEMAPS.osm.url);
    expect(config.id).toBe('osm');
    expect(config.isDark).toBe(true);
    expect(config.tileClassName).toBe(MAP_BASEMAPS.dark.tileClassName);
  });

  it('uses light osm presentation during auto day', () => {
    const day = new Date(2026, 5, 15, 10, 0, 0);
    const config = resolveEffectiveMapBasemap('osm', [], {
      autoDayNight: true,
      now: day,
    });
    expect(config).toEqual(MAP_BASEMAPS.osm);
  });

  it('does not rewrite non-OSM basemaps when auto is on', () => {
    const night = new Date(2026, 5, 15, 22, 0, 0);
    const config = resolveEffectiveMapBasemap('opentopo', [], {
      autoDayNight: true,
      now: night,
    });
    expect(config.id).toBe('opentopo');
    expect(config.isDark).toBe(false);
  });

  it('uses manual dark id when auto is off', () => {
    expect(isOsmFamilyBasemapId('dark')).toBe(true);
    const config = resolveEffectiveMapBasemap('dark', [], { autoDayNight: false });
    expect(config).toEqual(MAP_BASEMAPS.dark);
  });
});
