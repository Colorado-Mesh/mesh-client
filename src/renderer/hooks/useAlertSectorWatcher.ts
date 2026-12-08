import { useEffect, useRef } from 'react';

import type { LatLon } from '@/renderer/lib/map/alertSectorGeometry';
import { AlertSectorWatcher } from '@/renderer/lib/map/alertSectorWatcher';
import { useAlertSectorStore } from '@/renderer/stores/alertSectorStore';

export interface PlottedNodePosition {
  nodeId: number;
  lat: number;
  lon: number;
}

const LOSS_EVAL_INTERVAL_MS = 30_000;

function positionMap(nodes: readonly PlottedNodePosition[]): Map<number, LatLon> {
  const byId = new Map<number, LatLon>();
  for (const n of nodes) byId.set(n.nodeId, { lat: n.lat, lon: n.lon });
  return byId;
}

/**
 * Watches alert sectors against plotted node positions; appends enter/exit/loss events to the store.
 */
export function useAlertSectorWatcher(plottedNodes: readonly PlottedNodePosition[]): void {
  const sectors = useAlertSectorStore((s) => s.sectors);
  const watcherRef = useRef<AlertSectorWatcher | null>(null);
  watcherRef.current ??= new AlertSectorWatcher();

  const positionKey = plottedNodes.map((n) => `${n.nodeId}:${n.lat},${n.lon}`).join('|');
  const sectorKey = sectors.map((s) => `${s.id}:${s.muted}:${s.nodeIds.join(',')}`).join(';');

  useEffect(() => {
    const watcher = watcherRef.current;
    if (!watcher) return;
    const activeSectors = useAlertSectorStore.getState().sectors;
    if (activeSectors.length === 0) return;

    const byId = positionMap(plottedNodes);
    const now = Date.now();
    const batch: ReturnType<AlertSectorWatcher['update']> = [];
    for (const sector of activeSectors) {
      for (const nodeId of sector.nodeIds) {
        batch.push(
          ...watcher.update({
            sector,
            nodeId,
            position: byId.get(nodeId) ?? null,
            nowMs: now,
          }),
        );
      }
    }
    useAlertSectorStore.getState().appendLog(batch);
  }, [positionKey, sectorKey, plottedNodes]);

  useEffect(() => {
    const watcher = watcherRef.current;
    if (!watcher) return;

    const tick = () => {
      const activeSectors = useAlertSectorStore.getState().sectors;
      if (activeSectors.length === 0) return;
      const now = Date.now();
      const batch: ReturnType<AlertSectorWatcher['update']> = [];
      for (const sector of activeSectors) {
        for (const nodeId of sector.nodeIds) {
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
  }, [sectorKey]);
}
