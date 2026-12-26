import { describe, expect, it } from 'vitest';

import type { OurPosition } from '@/renderer/lib/gpsSource';
import type { WaypointEvent } from '@/renderer/lib/protocols/Protocol';

import { evaluateWaypointGeofences, isPositionInsideWaypoint } from './waypointGeofenceWatcher';

const baseWaypoint = (overrides: Partial<WaypointEvent> = {}): WaypointEvent => ({
  id: 7,
  name: 'Command Post',
  latitude: 39.7392,
  longitude: -104.9903,
  from: 123,
  timestamp: 1000,
  geofenceRadius: 100,
  notifyOnEnter: true,
  notifyOnExit: true,
  ...overrides,
});

const pos = (lat: number, lon: number, source: OurPosition['source'] = 'device'): OurPosition => ({
  lat,
  lon,
  source,
});

describe('waypoint geofence watcher', () => {
  it('detects radius and bounding-box containment', () => {
    const wp = baseWaypoint();
    expect(isPositionInsideWaypoint(wp, { lat: 39.7392, lon: -104.9903 })).toBe(true);
    expect(isPositionInsideWaypoint(wp, { lat: 40.1, lon: -104.9903 })).toBe(false);
    const box = baseWaypoint({
      geofenceRadius: undefined,
      boundingBox: { west: -105.1, south: 39.6, east: -104.9, north: 39.9 },
    });
    expect(isPositionInsideWaypoint(box, { lat: 39.7, lon: -105 })).toBe(true);
    expect(isPositionInsideWaypoint(box, { lat: 40.7, lon: -105 })).toBe(false);
  });

  it('initializes without alerting, then fires enter and exit transitions once per cooldown', () => {
    const wp = baseWaypoint();
    const waypoints = { [wp.id]: wp };
    const initial = evaluateWaypointGeofences({
      waypoints,
      position: pos(40.1, -104.9903),
      nowMs: 1_000,
    });
    expect(initial.alerts).toEqual([]);
    expect(initial.state.get(7)?.inside).toBe(false);

    const entered = {
      lat: 39.7392,
      lon: -104.9903,
    };
    const enter = evaluateWaypointGeofences({
      waypoints,
      position: pos(entered.lat, entered.lon),
      previous: initial.state,
      nowMs: 10_000,
    });
    expect(enter.alerts.map((a) => a.kind)).toEqual(['enter']);
    const exited = evaluateWaypointGeofences({
      waypoints,
      position: pos(40.1, -104.9903),
      previous: enter.state,
      nowMs: 50_000,
    });
    expect(exited.alerts.map((a) => a.kind)).toEqual(['exit']);
    const reenter = evaluateWaypointGeofences({
      waypoints,
      position: pos(entered.lat, entered.lon),
      previous: exited.state,
      nowMs: 90_000,
    });
    expect(reenter.alerts.map((a) => a.kind)).toEqual(['enter']);
  });

  it('ignores imprecise sources, expired waypoints, and non-favorite senders when requested', () => {
    const wp = baseWaypoint({ notifyFavoritesOnly: true });
    const initial = evaluateWaypointGeofences({
      waypoints: { [wp.id]: wp },
      position: pos(40.1, -104.9903),
      favoriteNodeIds: new Set([123]),
    });
    const lowAccuracy = evaluateWaypointGeofences({
      waypoints: { [wp.id]: wp },
      position: pos(39.7392, -104.9903, 'ip'),
      previous: initial.state,
    });
    expect(lowAccuracy.alerts).toEqual([]);
    const expired = evaluateWaypointGeofences({
      waypoints: { [wp.id]: { ...wp, expire: 1500 } },
      position: pos(39.7392, -104.9903),
      previous: initial.state,
      nowSec: 2000,
      favoriteNodeIds: new Set([123]),
    });
    expect(expired.alerts).toEqual([]);
    const notFavorite = evaluateWaypointGeofences({
      waypoints: { [wp.id]: wp },
      position: pos(39.7392, -104.9903),
      previous: initial.state,
      favoriteNodeIds: new Set([999]),
    });
    expect(notFavorite.alerts).toEqual([]);
    expect(lowAccuracy.state.get(7)?.inside).toBe(false);
  });

  it('keeps previous inside/outside state when the current fix cannot be evaluated', () => {
    const wp = baseWaypoint();
    const previous = evaluateWaypointGeofences({
      waypoints: { [wp.id]: wp },
      position: pos(40.1, -104.9903),
      nowMs: 1_000,
    }).state;
    const dropped = evaluateWaypointGeofences({
      waypoints: { [wp.id]: wp },
      position: pos(39.7392, -104.9903, 'ip'),
      previous,
      nowMs: 2_000,
    });
    expect(dropped.alerts).toEqual([]);
    expect(dropped.state.get(7)?.inside).toBe(false);
    const entered = evaluateWaypointGeofences({
      waypoints: { [wp.id]: wp },
      position: pos(39.7392, -104.9903),
      previous: dropped.state,
      nowMs: 10_000,
    });
    expect(entered.alerts.map((a) => a.kind)).toEqual(['enter']);
  });

  it('drops preserved state for a waypoint that is no longer present', () => {
    const wp = baseWaypoint();
    const previous = evaluateWaypointGeofences({
      waypoints: { [wp.id]: wp },
      position: pos(40.1, -104.9903),
      nowMs: 1_000,
    }).state;
    const dropped = evaluateWaypointGeofences({
      waypoints: { 8: baseWaypoint({ id: 8, name: 'Replacement' }) },
      position: pos(39.7392, -104.9903, 'ip'),
      previous,
      nowMs: 2_000,
    });
    expect(dropped.state.has(7)).toBe(false);
    expect(dropped.state.has(8)).toBe(false);
  });
});
