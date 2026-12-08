/**
 * Auto day/night basemap presentation (MESHTop-inspired).
 * Keeps OSM tile URL/cache on `osm` and toggles dark CSS — never flip basemapId osm↔dark.
 */

import {
  MAP_BASEMAPS,
  type MapBasemapConfig,
  type MapBasemapId,
  resolveMapBasemap,
} from '@/renderer/lib/mapBasemapUtils';
import type { CustomMapSourceInfo } from '@/shared/offlineMaps/customMapSources';

/** Local day window start hour (inclusive). Night is outside [DAY_START, DAY_END). */
export const AUTO_DAY_NIGHT_DAY_START_HOUR = 7;
/** Local day window end hour (exclusive). */
export const AUTO_DAY_NIGHT_DAY_END_HOUR = 19;

/** True when local wall clock is outside the fixed day window (no geo/solar API). */
export function isAutoNightBasemap(now: Date | number = Date.now()): boolean {
  const d = typeof now === 'number' ? new Date(now) : now;
  const hour = d.getHours() + d.getMinutes() / 60;
  return hour < AUTO_DAY_NIGHT_DAY_START_HOUR || hour >= AUTO_DAY_NIGHT_DAY_END_HOUR;
}

export function isOsmFamilyBasemapId(id: MapBasemapId): boolean {
  return id === 'osm' || id === 'dark';
}

/**
 * Effective Leaflet config for rendering. When auto is on and the selection is OSM-family,
 * force the `osm` tile URL/cache and apply dark presentation from the clock.
 */
export function resolveEffectiveMapBasemap(
  id: MapBasemapId,
  customSources: readonly CustomMapSourceInfo[] | null,
  opts: { autoDayNight: boolean; now?: Date | number } = { autoDayNight: false },
): MapBasemapConfig {
  if (opts.autoDayNight && isOsmFamilyBasemapId(id)) {
    const night = isAutoNightBasemap(opts.now ?? Date.now());
    const osm = MAP_BASEMAPS.osm;
    if (!night) return { ...osm };
    return {
      ...osm,
      isDark: true,
      tileClassName: MAP_BASEMAPS.dark.tileClassName,
    };
  }
  return resolveMapBasemap(id, customSources);
}
