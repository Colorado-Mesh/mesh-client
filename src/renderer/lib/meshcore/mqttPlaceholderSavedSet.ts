/** Bounded bookkeeping for MQTT chat placeholder contact saves (long-uptime MeshCore). */

/** Hard ceiling for remembered MQTT placeholder sender IDs in one renderer session. */
export const MQTT_PLACEHOLDER_SAVED_MAX = 2_000;

/**
 * Remember `nodeId` in insertion-order Set. Evicts the oldest id when at capacity.
 * Returns true when the id was newly added (caller should persist the placeholder).
 */
export function rememberMqttPlaceholderSaved(
  set: Set<number>,
  nodeId: number,
  max: number = MQTT_PLACEHOLDER_SAVED_MAX,
): boolean {
  if (set.has(nodeId)) return false;
  const limit = Number.isFinite(max) && max > 0 ? Math.trunc(max) : MQTT_PLACEHOLDER_SAVED_MAX;
  while (set.size >= limit) {
    const oldest = set.values().next().value;
    if (oldest === undefined) break;
    set.delete(oldest);
  }
  set.add(nodeId);
  return true;
}
