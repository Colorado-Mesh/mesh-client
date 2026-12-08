/** Default watched node ids when placing a sector (selected node or all plotted). */
export function defaultAlertSectorNodeIds(opts: {
  monitoredNodeIds: readonly number[];
  selectedNodeId?: number | null;
}): number[] {
  const { monitoredNodeIds, selectedNodeId } = opts;
  if (selectedNodeId != null && selectedNodeId > 0 && monitoredNodeIds.includes(selectedNodeId)) {
    return [selectedNodeId];
  }
  return [...monitoredNodeIds];
}
