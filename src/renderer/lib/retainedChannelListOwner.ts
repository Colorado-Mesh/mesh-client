/**
 * Whether a newly discovered radio should drop a retained disconnected channel
 * list before applying that radio's channel snapshot.
 *
 * Same node id → keep (reconnect / interrupted reads must not wipe slots).
 * Different nonzero ids → drop (reconcile merges by slot and would leak the
 * previous radio's channels). A zero/unknown id is not a new radio.
 */
export function shouldReplaceRetainedChannelList(
  retainedOwnerNodeId: number | null | undefined,
  incomingNodeId: number,
): boolean {
  const retained = retainedOwnerNodeId ?? 0;
  return retained > 0 && incomingNodeId > 0 && retained !== incomingNodeId;
}
