/**
 * Permanent count-only metrics for derived chat UI message arrays.
 * Used to catch retained render-scope copies without inspecting heap snapshots.
 */

const MAX_TRACKED_LIVE_ARRAYS = 4096;

const currentLengths = new Map<string, number>();
const lastByProtocol = new Map<string, readonly unknown[]>();
const liveRefs = new Set<WeakRef<readonly unknown[]>>();
let createdCount = 0;

function pruneDeadRefs(): void {
  for (const ref of liveRefs) {
    if (ref.deref() === undefined) liveRefs.delete(ref);
  }
}

export function recordChatUiMessages(protocol: string, messages: readonly unknown[]): void {
  currentLengths.set(protocol, messages.length);
  if (lastByProtocol.get(protocol) === messages) return;
  lastByProtocol.set(protocol, messages);
  createdCount += 1;
  if (typeof WeakRef !== 'function') return;
  pruneDeadRefs();
  if (liveRefs.size >= MAX_TRACKED_LIVE_ARRAYS) {
    const oldest = liveRefs.values().next().value;
    if (oldest) liveRefs.delete(oldest);
  }
  liveRefs.add(new WeakRef(messages));
}

export function getChatUiMessageGauges(): Record<string, number> {
  pruneDeadRefs();
  return {
    'ui.msg.meshtastic': currentLengths.get('meshtastic') ?? 0,
    'ui.msg.meshcore': currentLengths.get('meshcore') ?? 0,
    'ui.msg.reticulum': currentLengths.get('reticulum') ?? 0,
    'ui.msg.meshcom': currentLengths.get('meshcom') ?? 0,
    'ui.msgArrayCreated': createdCount,
    'ui.msgArrayLive': liveRefs.size,
  };
}

/** Test helper. */
export function resetChatUiMessageMetricsForTests(): void {
  currentLengths.clear();
  lastByProtocol.clear();
  liveRefs.clear();
  createdCount = 0;
}
