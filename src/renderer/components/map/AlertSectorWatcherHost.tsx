import {
  type PlottedNodePosition,
  useAlertSectorWatcher,
} from '@/renderer/hooks/useAlertSectorWatcher';

/** Persistent (non-visual) owner for alert-sector enter/exit/loss evaluation. */
export function AlertSectorWatcherHost({
  plottedNodes,
}: {
  plottedNodes: readonly PlottedNodePosition[];
}): null {
  useAlertSectorWatcher(plottedNodes);
  return null;
}
