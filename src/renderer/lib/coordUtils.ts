import { forward as mgrsForward } from 'mgrs';

import { isValidLatLon } from '@/shared/geoCoords';

export type CoordinateFormat = 'decimal' | 'mgrs';

/** True when lat/lon are finite, within WGS84 bounds, and not the null-island placeholder (0, 0). */
export function isDisplayableCoord(lat: number, lon: number): boolean {
  return isValidLatLon(lat, lon) && !(lat === 0 && lon === 0);
}

/** True when lat/lon are present and not the null-island placeholder (0, 0). */
export function nodeHasDisplayablePosition(node: {
  latitude?: number | null;
  longitude?: number | null;
}): boolean {
  return (
    node.latitude != null &&
    node.longitude != null &&
    isDisplayableCoord(node.latitude, node.longitude)
  );
}

/** Latest point from a position-history trail, or null when empty. */
export function latestPositionHistoryPoint(
  points: { t: number; lat: number; lon: number }[] | undefined,
): { lat: number; lon: number } | null {
  if (!points || points.length === 0) return null;
  let latest = points[0];
  for (let i = 1; i < points.length; i++) {
    if (points[i].t > latest.t) latest = points[i];
  }
  if (!isDisplayableCoord(latest.lat, latest.lon)) return null;
  return { lat: latest.lat, lon: latest.lon };
}

/** Value equality for Zustand selectors that return latestPositionHistoryPoint results. */
export function latestTrackedPositionEqual(
  a: { lat: number; lon: number } | null,
  b: { lat: number; lon: number } | null,
): boolean {
  if (a === b) return true;
  if (a == null || b == null) return a === b;
  return a.lat === b.lat && a.lon === b.lon;
}

/** NodeDB lat/lon when present, otherwise newest valid tracked point. */
export function resolveNodeMapPosition(
  node: { latitude?: number | null; longitude?: number | null },
  latestTracked?: { lat: number; lon: number } | null,
): { lat: number; lon: number } | null {
  if (nodeHasDisplayablePosition(node)) {
    return { lat: node.latitude!, lon: node.longitude! };
  }
  if (latestTracked && isDisplayableCoord(latestTracked.lat, latestTracked.lon)) {
    return { lat: latestTracked.lat, lon: latestTracked.lon };
  }
  return null;
}

export function formatCoordPair(lat: number, lon: number, format: CoordinateFormat): string {
  if (format === 'mgrs') {
    try {
      return mgrsForward([lon, lat]); // mgrs API takes [lon, lat]
    } catch (e: unknown) {
      console.debug('[renderer/lib/coordUtils] catch:', e);
    }
  }
  return `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
}

export function formatCoordColumns(
  lat: number | null | undefined,
  lon: number | null | undefined,
  format: CoordinateFormat,
): { latCell: string; lonCell: string } {
  if (lat == null || lon == null || !isDisplayableCoord(lat, lon)) {
    return { latCell: '-', lonCell: '-' };
  }
  if (format === 'mgrs') {
    try {
      return { latCell: mgrsForward([lon, lat]), lonCell: '-' };
    } catch (e: unknown) {
      console.debug('[renderer/lib/coordUtils] catch:', e);
    }
  }
  return { latCell: lat.toFixed(4), lonCell: lon.toFixed(4) };
}

export interface CoordValidation {
  valid: boolean;
  warning?: string;
}

export function validateCoords(lat: number, lon: number): CoordValidation {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { valid: false, warning: 'Invalid coordinates (non-finite)' };
  }
  if (lat === 0 && lon === 0) return { valid: false, warning: 'No GPS fix (0°, 0°)' };
  if (lat < -90 || lat > 90)
    return { valid: false, warning: `Latitude out of range: ${lat.toFixed(4)}°` };
  if (lon < -180 || lon > 180)
    return { valid: false, warning: `Longitude out of range: ${lon.toFixed(4)}°` };
  if (lat === 90 && lon === 0) return { valid: false, warning: 'GPS no fix (reports North Pole)' };
  return { valid: true };
}
