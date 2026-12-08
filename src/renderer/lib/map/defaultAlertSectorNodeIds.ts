import { MAP_NODE_MARKER_DENSITY_CAP } from '@/renderer/lib/map/mapNodeMarkerDensityCap';

/** Cap sector membership to the same density budget as map markers. */
export const ALERT_SECTOR_WATCH_NODE_CAP = MAP_NODE_MARKER_DENSITY_CAP;

/** Default watched node ids when placing a sector (selected node or all plotted). */
export function defaultAlertSectorNodeIds(opts: {
  monitoredNodeIds: readonly number[];
  selectedNodeId?: number | null;
  maxCount?: number;
}): number[] {
  const { monitoredNodeIds, selectedNodeId } = opts;
  const maxCount = opts.maxCount ?? ALERT_SECTOR_WATCH_NODE_CAP;
  if (selectedNodeId != null && selectedNodeId > 0) {
    for (const id of monitoredNodeIds) {
      if (id === selectedNodeId) return [selectedNodeId];
    }
  }
  if (monitoredNodeIds.length <= maxCount) return [...monitoredNodeIds];
  return monitoredNodeIds.slice(0, maxCount);
}
