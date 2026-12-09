import {
  type PlottedNodePosition,
  useAlertSectorWatcher,
} from '@/renderer/hooks/useAlertSectorWatcher';
import type { MeshProtocol } from '@/shared/meshProtocol';

/** Persistent (non-visual) owner for alert-sector enter/exit/loss evaluation. */
export function AlertSectorWatcherHost({
  plottedNodes,
  protocol,
}: {
  plottedNodes: readonly PlottedNodePosition[];
  protocol?: MeshProtocol;
}): null {
  useAlertSectorWatcher(plottedNodes, protocol);
  return null;
}
