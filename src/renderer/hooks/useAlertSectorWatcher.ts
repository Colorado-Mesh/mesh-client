import { useEffect, useRef } from 'react';

import type { LatLon } from '@/renderer/lib/map/alertSectorGeometry';
import { AlertSectorWatcher } from '@/renderer/lib/map/alertSectorWatcher';
import { ALERT_SECTOR_WATCH_NODE_CAP } from '@/renderer/lib/map/defaultAlertSectorNodeIds';
import { useAlertSectorStore } from '@/renderer/stores/alertSectorStore';

export interface PlottedNodePosition {
  nodeId: number;
  lat: number;
  lon: number;
  /** Node last-heard / observation time (ms). Display remounts must not refresh last-seen. */
  observedAtMs?: number;
}

const LOSS_EVAL_INTERVAL_MS = 30_000;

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
export function useAlertSectorWatcher(plottedNodes: readonly PlottedNodePosition[]): void {
  const sectors = useAlertSectorStore((s) => s.sectors);
  const watcherRef = useRef<AlertSectorWatcher | null>(null);
  watcherRef.current ??= new AlertSectorWatcher();

  const positionKey = plottedNodes
    .map((n) => `${n.nodeId}:${n.lat},${n.lon}:${n.observedAtMs ?? 0}`)
    .join('|');
  const sectorKey = sectors.map((s) => `${s.id}:${s.muted}:${s.nodeIds.join(',')}`).join(';');

  useEffect(() => {
    const watcher = watcherRef.current;
    if (!watcher) return;
    const activeSectors = useAlertSectorStore.getState().sectors;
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
  }, [positionKey, sectorKey, plottedNodes]);

  useEffect(() => {
    const watcher = watcherRef.current;
    if (!watcher) return;
    const plottedIds = new Set(plottedNodes.map((n) => n.nodeId));

    const tick = () => {
      const activeSectors = useAlertSectorStore.getState().sectors;
      if (activeSectors.length === 0 || plottedIds.size === 0) return;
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
  }, [sectorKey, positionKey, plottedNodes]);
}
