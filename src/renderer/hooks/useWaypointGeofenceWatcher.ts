import { useEffect, useRef } from 'react';

import type { OurPosition } from '@/renderer/lib/gpsSource';
import {
  evaluateWaypointGeofences,
  type WaypointGeofenceState,
} from '@/renderer/lib/meshtastic/waypointGeofenceWatcher';
import type { WaypointEvent } from '@/renderer/lib/protocols/Protocol';

import { fireNotification } from '../lib/desktopNotification';
import i18n from '../lib/i18n';

/** Mount once; evaluates active Meshtastic waypoints whenever position or waypoints change. */
export function useWaypointGeofenceWatcher(opts: {
  active: boolean;
  identityId?: string | null;
  waypoints?: Record<number, WaypointEvent> | null;
  ourPosition?: OurPosition | null;
  favoriteNodeIds?: ReadonlySet<number>;
}): void {
  const trackerRef = useRef<{
    scope: string;
    states: Map<number, WaypointGeofenceState>;
  }>({ scope: '', states: new Map() });

  useEffect(() => {
    if (!opts.active || !opts.identityId) {
      trackerRef.current = { scope: '', states: new Map() };
      return;
    }
    const scope = opts.identityId;
    if (trackerRef.current.scope !== scope) {
      trackerRef.current = { scope, states: new Map() };
    }
    const { alerts, state } = evaluateWaypointGeofences({
      waypoints: opts.waypoints,
      position: opts.ourPosition,
      favoriteNodeIds: opts.favoriteNodeIds,
      previous: trackerRef.current.states,
    });
    trackerRef.current.states = state;
    for (const alert of alerts) {
      const name = alert.waypoint.name?.trim() || String(alert.waypoint.id);
      fireNotification(
        i18n.t(
          alert.kind === 'enter' ? 'waypointGeofence.enterTitle' : 'waypointGeofence.exitTitle',
          { name },
        ),
        i18n.t(
          alert.kind === 'enter' ? 'waypointGeofence.enterBody' : 'waypointGeofence.exitBody',
          { name },
        ),
      );
    }
  }, [opts.active, opts.identityId, opts.ourPosition, opts.waypoints, opts.favoriteNodeIds]);
}
