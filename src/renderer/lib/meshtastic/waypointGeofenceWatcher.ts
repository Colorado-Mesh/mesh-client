/**
 * Local desktop-side waypoint geofence evaluation (Meshtastic 2.8+).
 *
 * Firmware may also act on these fields, but a desktop app can alert on its own position
 * when the radio does not. Shape semantics: a waypoint can use a radius, a bounding box,
 * or both; being inside either configured shape counts as inside.
 */
import type { OurPosition } from '@/renderer/lib/gpsSource';
import { isLowAccuracyPosition } from '@/renderer/lib/gpsSource';
import type { WaypointEvent } from '@/renderer/lib/protocols/Protocol';

const WAYPOINT_GEOFENCE_HYSTERESIS_METERS = 15;
const WAYPOINT_GEOFENCE_ALERT_COOLDOWN_MS = 30_000;

export interface WaypointGeofenceState {
  inside: boolean;
  lastNotifiedAt: number;
}

export interface WaypointGeofenceAlert {
  kind: 'enter' | 'exit';
  waypoint: WaypointEvent;
}

interface LatLon {
  lat: number;
  lon: number;
}

function isFinitePosition(pos: LatLon): boolean {
  return (
    Number.isFinite(pos.lat) &&
    Number.isFinite(pos.lon) &&
    Math.abs(pos.lat) <= 90 &&
    Math.abs(pos.lon) <= 180
  );
}

function distanceMeters(a: LatLon, b: LatLon): number {
  const earthRadius = 6_371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * earthRadius * Math.asin(Math.min(1, Math.sqrt(h)));
}

function validRadius(wp: WaypointEvent): number {
  return typeof wp.geofenceRadius === 'number' && Number.isFinite(wp.geofenceRadius)
    ? Math.max(0, wp.geofenceRadius)
    : 0;
}

function validBoundingBox(wp: WaypointEvent): WaypointEvent['boundingBox'] | null {
  const box = wp.boundingBox;
  if (
    !box ||
    !Number.isFinite(box.west) ||
    !Number.isFinite(box.south) ||
    !Number.isFinite(box.east) ||
    !Number.isFinite(box.north) ||
    box.west >= box.east ||
    box.south >= box.north
  ) {
    return null;
  }
  return box;
}

function waypointHasGeofence(wp: WaypointEvent): boolean {
  return validRadius(wp) > 0 || validBoundingBox(wp) != null;
}

export function isPositionInsideWaypoint(
  wp: WaypointEvent,
  position: { lat: number; lon: number },
  hysteresisMeters = 0,
): boolean {
  if (!isFinitePosition(position)) return false;
  const radius = validRadius(wp);
  const box = validBoundingBox(wp);
  if (radius <= 0 && !box) return false;

  if (radius > 0) {
    const margin = hysteresisMeters > 0 ? hysteresisMeters : 0;
    if (distanceMeters({ lat: wp.latitude, lon: wp.longitude }, position) <= radius + margin) {
      return true;
    }
  }
  if (box) {
    // Latitude is ~constant in meters; longitude shrinks with cos(lat).
    const latMargin = hysteresisMeters / 111_320;
    const cosLat = Math.max(0.01, Math.cos((position.lat * Math.PI) / 180));
    const lonMargin = hysteresisMeters / (111_320 * cosLat);
    if (
      position.lat >= box.south - latMargin &&
      position.lat <= box.north + latMargin &&
      position.lon >= box.west - lonMargin &&
      position.lon <= box.east + lonMargin
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Evaluate every active waypoint once. The first observation of a waypoint initializes
 * state without alerting so restarting inside a fence does not emit a spurious "enter".
 */
export function evaluateWaypointGeofences(opts: {
  waypoints: Record<number, WaypointEvent> | null | undefined;
  position: OurPosition | null | undefined;
  favoriteNodeIds?: ReadonlySet<number>;
  previous?: ReadonlyMap<number, WaypointGeofenceState>;
  nowMs?: number;
  nowSec?: number;
}): {
  alerts: WaypointGeofenceAlert[];
  state: Map<number, WaypointGeofenceState>;
} {
  const alerts: WaypointGeofenceAlert[] = [];
  const state = new Map<number, WaypointGeofenceState>();
  const waypoints = opts.waypoints ? Object.values(opts.waypoints) : [];
  const position = opts.position;
  // Only precise, locally-known fixes qualify. IP/browser fixes are too coarse and an
  // advertised fallback can describe a radio left somewhere else.
  if (
    !waypoints.length ||
    !position ||
    (position.source !== 'device' && position.source !== 'static') ||
    isLowAccuracyPosition(position.source) ||
    !isFinitePosition(position)
  ) {
    if (!waypoints.length) return { alerts, state: new Map(opts.previous ?? []) };
    const kept = new Map<number, WaypointGeofenceState>();
    for (const wp of waypoints) {
      const prior = opts.previous?.get(wp.id);
      if (prior) kept.set(wp.id, prior);
    }
    return { alerts, state: kept };
  }

  const nowMs = opts.nowMs ?? Date.now();
  const nowSec = opts.nowSec ?? Math.floor(nowMs / 1000);
  const previous = opts.previous ?? new Map<number, WaypointGeofenceState>();

  for (const wp of waypoints) {
    if (!waypointHasGeofence(wp)) continue;
    if (Number.isFinite(wp.expire) && (wp.expire ?? 0) > 0 && nowSec > (wp.expire ?? 0) + 1) {
      continue;
    }
    if (wp.notifyFavoritesOnly && !opts.favoriteNodeIds?.has(wp.from)) continue;

    const prior = previous.get(wp.id);
    const inside = isPositionInsideWaypoint(
      wp,
      position,
      prior?.inside ? WAYPOINT_GEOFENCE_HYSTERESIS_METERS : 0,
    );

    if (!prior) {
      state.set(wp.id, { inside, lastNotifiedAt: 0 });
      continue;
    }

    const next: WaypointGeofenceState = { inside, lastNotifiedAt: prior.lastNotifiedAt };
    if (inside !== prior.inside) {
      const kind = inside ? 'enter' : 'exit';
      const allowed = kind === 'enter' ? wp.notifyOnEnter === true : wp.notifyOnExit === true;
      const cooledDown =
        prior.lastNotifiedAt === 0 ||
        nowMs - prior.lastNotifiedAt >= WAYPOINT_GEOFENCE_ALERT_COOLDOWN_MS;
      if (allowed && cooledDown) {
        alerts.push({ kind, waypoint: wp });
        next.lastNotifiedAt = nowMs;
      }
    }
    state.set(wp.id, next);
  }

  return { alerts, state };
}
