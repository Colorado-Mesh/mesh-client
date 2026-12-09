/**
 * Enter/exit/loss-of-contact transitions for alert sectors (client-side).
 */

import { type AlertSectorShape, type LatLon, pointInSector } from './alertSectorGeometry';

export type AlertSectorEventKind = 'enter' | 'exit' | 'loss';

export interface AlertSectorWatchTarget {
  id: string;
  shape: AlertSectorShape;
  nodeIds: readonly number[];
  muted?: boolean;
  /** Require this many consecutive samples before flipping inside/outside. */
  debounceSamples?: number;
  /** Minimum ms between alerts for the same node+sector. */
  minAlertIntervalMs?: number;
  /** Treat no position for this long as loss-of-contact. */
  lossAfterMs?: number;
  marginM?: number;
}

export interface AlertSectorAlert {
  sectorId: string;
  nodeId: number;
  kind: AlertSectorEventKind;
  at: number;
}

interface NodeWatchState {
  inside: boolean | null;
  pendingInside: boolean | null;
  pendingCount: number;
  lastAlertAt: number;
  lastSeenAt: number;
  /** Last plotted coordinates, so a timestamp-less re-feed is not a new sample. */
  lastPositionKey?: string;
  /** Loss already logged for this gap; a new position sample clears it. */
  lossLatched: boolean;
}

export class AlertSectorWatcher {
  private readonly state = new Map<string, NodeWatchState>();
  /** Cache Set membership for a sector's nodeIds array (avoids O(n) includes per update). */
  private readonly nodeIdSets = new WeakMap<readonly number[], ReadonlySet<number>>();

  private key(sectorId: string, nodeId: number): string {
    return `${sectorId}:${nodeId}`;
  }

  private watchesNode(nodeIds: readonly number[], nodeId: number): boolean {
    let set = this.nodeIdSets.get(nodeIds);
    if (!set) {
      set = new Set(nodeIds);
      this.nodeIdSets.set(nodeIds, set);
    }
    return set.has(nodeId);
  }

  /** Drop cached node-watch entries for sectors that no longer exist. */
  pruneSectors(activeSectorIds: ReadonlySet<string>): void {
    for (const k of this.state.keys()) {
      const sep = k.lastIndexOf(':');
      const sectorId = sep >= 0 ? k.slice(0, sep) : k;
      if (!activeSectorIds.has(sectorId)) {
        this.state.delete(k);
      }
    }
  }

  /**
   * Feed one position update. Returns zero or more alerts.
   * Pass `position: null` to only evaluate loss-of-contact.
   */
  update(opts: {
    sector: AlertSectorWatchTarget;
    nodeId: number;
    position: LatLon | null;
    nowMs: number;
    /** When set with a position, advances last-seen only if this observation is newer. */
    observedAtMs?: number;
  }): AlertSectorAlert[] {
    const { sector, nodeId, position, nowMs, observedAtMs } = opts;
    if (sector.muted) return [];
    if (!this.watchesNode(sector.nodeIds, nodeId)) return [];

    const debounce = Math.max(1, sector.debounceSamples ?? 2);
    const minInterval = sector.minAlertIntervalMs ?? 30_000;
    const lossAfter = sector.lossAfterMs ?? 10 * 60_000;
    const margin = sector.marginM ?? 25;
    const k = this.key(sector.id, nodeId);
    const validObservedAt =
      observedAtMs != null && Number.isFinite(observedAtMs) && observedAtMs > 0
        ? observedAtMs
        : null;
    let st = this.state.get(k);
    if (!st) {
      st = {
        inside: null,
        pendingInside: null,
        pendingCount: 0,
        lastAlertAt: 0,
        lastSeenAt: validObservedAt ?? nowMs,
        lossLatched: false,
      };
      this.state.set(k, st);
    }

    const alerts: AlertSectorAlert[] = [];

    if (position == null) {
      if (!st.lossLatched && st.lastSeenAt > 0 && nowMs - st.lastSeenAt >= lossAfter) {
        st.lossLatched = true;
        st.lastAlertAt = nowMs;
        alerts.push({ sectorId: sector.id, nodeId, kind: 'loss', at: nowMs });
      }
      return alerts;
    }

    const posKey = `${position.lat},${position.lon}`;
    if (validObservedAt != null) {
      // A replay of the same or an older sample must not clear a loss for this gap.
      if (validObservedAt > st.lastSeenAt) {
        st.lossLatched = false;
        st.lastSeenAt = validObservedAt;
      }
    } else if (st.lastPositionKey !== posKey) {
      // No timestamp: only a coordinate change is a new observation. A display
      // re-feed of the same point keeps the latch and the previous last-seen.
      st.lossLatched = false;
      st.lastSeenAt = nowMs;
    }
    st.lastPositionKey = posKey;
    // True hysteresis: expand boundary by +margin while inside (harder to exit),
    // use exact boundary (0) on initial placement and entry to avoid inflating the sector.
    const effectiveMargin = st.inside === true ? margin : 0;
    const inside = pointInSector(position, sector.shape, effectiveMargin);

    if (st.inside == null) {
      st.inside = inside;
      st.pendingInside = null;
      st.pendingCount = 0;
      return alerts;
    }

    if (inside === st.inside) {
      st.pendingInside = null;
      st.pendingCount = 0;
      return alerts;
    }

    if (st.pendingInside === inside) st.pendingCount += 1;
    else {
      st.pendingInside = inside;
      st.pendingCount = 1;
    }

    if (st.pendingCount < debounce) return alerts;
    if (nowMs - st.lastAlertAt < minInterval) return alerts;

    st.inside = inside;
    st.pendingInside = null;
    st.pendingCount = 0;
    st.lastAlertAt = nowMs;
    alerts.push({
      sectorId: sector.id,
      nodeId,
      kind: inside ? 'enter' : 'exit',
      at: nowMs,
    });
    return alerts;
  }
}
