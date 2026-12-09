import { useEffect, useRef } from 'react';

import type { LatLon } from '@/renderer/lib/map/alertSectorGeometry';
import { AlertSectorWatcher } from '@/renderer/lib/map/alertSectorWatcher';
import { ALERT_SECTOR_WATCH_NODE_CAP } from '@/renderer/lib/map/defaultAlertSectorNodeIds';
import {
  alertSectorMatchesProtocol,
  useAlertSectorStore,
} from '@/renderer/stores/alertSectorStore';
import type { MeshProtocol } from '@/shared/meshProtocol';

export interface PlottedNodePosition {
  nodeId: number;
  lat: number;
  lon: number;
  /** Node last-heard / observation time (ms). Display remounts must not refresh last-seen. */
  observedAtMs?: number;
}

const LOSS_EVAL_INTERVAL_MS = 30_000;

/** Persistent watcher instances per protocol so Overview ↔ Live Traffic unmounts preserve state. */
const persistentWatchers = new Map<string, AlertSectorWatcher>();

function getWatcherForProtocol(protocol?: MeshProtocol): AlertSectorWatcher {
  const key = protocol ?? 'default';
  let watcher = persistentWatchers.get(key);
  if (!watcher) {
    watcher = new AlertSectorWatcher();
    persistentWatchers.set(key, watcher);
  }
  return watcher;
}

/** Test-only helper to clear module-level watcher state between tests if needed. */
export function resetAlertSectorWatchersForTests(): void {
  persistentWatchers.clear();
}

function cappedWatchNodeIds(nodeIds: readonly number[]): readonly number[] {
  return nodeIds.length <= ALERT_SECTOR_WATCH_NODE_CAP
    ? nodeIds
    : nodeIds.slice(0, ALERT_SECTOR_WATCH_NODE_CAP);
}

function positionMap(
  nodes: readonly PlottedNodePosition[],
): Map<number, { position: LatLon; observedAtMs?: number }> {
  const byId = new Map<number, { position: LatLon; observedAtMs?: number }>();
  for (const n of nodes) {
    byId.set(n.nodeId, {
      position: { lat: n.lat, lon: n.lon },
      observedAtMs: n.observedAtMs,
    });
  }
  return byId;
}

/**
 * Watches alert sectors against plotted node positions; appends enter/exit/loss events to the store.
 * Only evaluates nodes present on this map shell (avoids cross-map false loss).
 */
export function useAlertSectorWatcher(
  plottedNodes: readonly PlottedNodePosition[],
  protocol?: MeshProtocol,
): void {
  const sectors = useAlertSectorStore((s) => s.sectors);
  const scopedSectors = sectors.filter((s) => alertSectorMatchesProtocol(s, protocol));
  const hasSectors = scopedSectors.length > 0;
  const plottedNodesRef = useRef(plottedNodes);

  useEffect(() => {
    plottedNodesRef.current = plottedNodes;
  }, [plottedNodes]);

  const positionKey = plottedNodes
    .map((n) => `${n.nodeId}:${n.lat},${n.lon}:${n.observedAtMs ?? 0}`)
    .join('|');
  const sectorKey = scopedSectors.map((s) => `${s.id}:${s.muted}:${s.nodeIds.join(',')}`).join(';');

  useEffect(() => {
    const watcher = getWatcherForProtocol(protocol);
    const activeSectors = useAlertSectorStore
      .getState()
      .sectors.filter((s) => alertSectorMatchesProtocol(s, protocol));
    watcher.pruneSectors(new Set(activeSectors.map((s) => s.id)));
    if (activeSectors.length === 0 || plottedNodes.length === 0) return;

    const byId = positionMap(plottedNodes);
    const now = Date.now();
    const batch: ReturnType<AlertSectorWatcher['update']> = [];
    for (const sector of activeSectors) {
      for (const nodeId of cappedWatchNodeIds(sector.nodeIds)) {
        const row = byId.get(nodeId);
        if (!row) continue;
        batch.push(
          ...watcher.update({
            sector,
            nodeId,
            position: row.position,
            nowMs: now,
            observedAtMs: row.observedAtMs,
          }),
        );
      }
    }
    useAlertSectorStore.getState().appendLog(batch);
  }, [positionKey, sectorKey, plottedNodes, protocol]);

  // Stable loss-of-contact interval: reads latest plotted nodes via ref so incoming packets
  // on any node never reset the 30s interval and starve loss-of-contact evaluation.
  useEffect(() => {
    if (!hasSectors) return;
    const watcher = getWatcherForProtocol(protocol);

    const tick = () => {
      const activeSectors = useAlertSectorStore
        .getState()
        .sectors.filter((s) => alertSectorMatchesProtocol(s, protocol));
      watcher.pruneSectors(new Set(activeSectors.map((s) => s.id)));
      const currentNodes = plottedNodesRef.current;
      if (activeSectors.length === 0 || currentNodes.length === 0) return;
      const plottedIds = new Set(currentNodes.map((n) => n.nodeId));
      const now = Date.now();
      const batch: ReturnType<AlertSectorWatcher['update']> = [];
      for (const sector of activeSectors) {
        for (const nodeId of cappedWatchNodeIds(sector.nodeIds)) {
          if (!plottedIds.has(nodeId)) continue;
          batch.push(
            ...watcher.update({
              sector,
              nodeId,
              position: null,
              nowMs: now,
            }),
          );
        }
      }
      useAlertSectorStore.getState().appendLog(batch);
    };

    const id = setInterval(tick, LOSS_EVAL_INTERVAL_MS);
    return () => {
      clearInterval(id);
    };
  }, [hasSectors, protocol]);
}
