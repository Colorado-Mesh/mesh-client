import type { ChatNotificationType } from '@/renderer/lib/chatNotifications';
import {
  type AudibleChatNotification,
  type ChatUnreadDmOptions,
  filterRegularChatMessages,
  pickAudibleNotification,
} from '@/renderer/lib/chatUnreadCounts';
import type { ChatMessage, MeshProtocol } from '@/renderer/lib/types';

export const CHAT_NOTIF_MUTED_STORAGE_KEY = 'mesh-client:notifMuted';

const activeChatPanels = new Map<MeshProtocol, number>();

/** Track whether a protocol's ChatPanel is currently mounted and active (`isActive === true`). */
export function setActiveChatPanelProtocol(protocol: MeshProtocol, active: boolean): void {
  const prev = activeChatPanels.get(protocol) ?? 0;
  const next = active ? prev + 1 : Math.max(0, prev - 1);
  if (next === 0) activeChatPanels.delete(protocol);
  else activeChatPanels.set(protocol, next);
}

/** True when a mounted ChatPanel is currently active for `protocol`. */
export function isChatPanelActiveForProtocol(protocol: MeshProtocol): boolean {
  return (activeChatPanels.get(protocol) ?? 0) > 0;
}

/** @internal Test seam. */
export function resetActiveChatPanelProtocolsForTests(): void {
  activeChatPanels.clear();
}

/** Stable identity key for message diffing across in-memory cap evictions. */
function chatMessageStableKey(msg: ChatMessage): string {
  if (msg.storeId) return `s:${msg.storeId}`;
  if (msg.reticulum_message_hash) return `r:${msg.reticulum_message_hash}`;
  if (msg.id != null) return `i:${msg.id}`;
  if (msg.packetId != null) return `p:${msg.packetId}:${msg.sender_id}`;
  return `t:${msg.receivedAt ?? msg.timestamp}:${msg.sender_id}:${msg.channel}:${msg.to ?? ''}:${msg.payload}`;
}

/** Count occurrences of each stable key in `messages` (bounded to `messages.length`). */
export function buildChatMessageKeyCounts(messages: readonly ChatMessage[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const msg of messages) {
    const key = chatMessageStableKey(msg);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/**
 * Return messages in `messages` not present in `prevCounts` (multiset diff) and the next
 * key-count snapshot. Continues detecting newly arrived messages even when `messages.length`
 * stays constant at `MAX_IN_MEMORY_CHAT_MESSAGES` due to oldest-row eviction.
 */
export function diffNewChatMessages(
  messages: readonly ChatMessage[],
  prevCounts: ReadonlyMap<string, number>,
): { newMessages: ChatMessage[]; nextCounts: Map<string, number> } {
  const remaining = new Map(prevCounts);
  const nextCounts = new Map<string, number>();
  const newMessages: ChatMessage[] = [];
  for (const msg of messages) {
    const key = chatMessageStableKey(msg);
    nextCounts.set(key, (nextCounts.get(key) ?? 0) + 1);
    const seen = remaining.get(key) ?? 0;
    if (seen > 0) {
      remaining.set(key, seen - 1);
    } else {
      newMessages.push(msg);
    }
  }
  return { newMessages, nextCounts };
}

function filterInactiveNotificationMessages(
  newMessages: readonly ChatMessage[],
  protocol: MeshProtocol,
  ownSenderId: number,
  ownNodeIds: ReadonlySet<number>,
): ChatMessage[] {
  const base =
    protocol === 'meshcore' ? filterRegularChatMessages(newMessages, protocol) : [...newMessages];
  return base.filter((m) => {
    if (m.emoji || m.isHistory || m.viaStoreForward) return false;
    if (m.status === 'sending' || m.status === 'failed') return false;
    if (ownSenderId !== 0 && m.sender_id === ownSenderId) return false;
    if (m.sender_id !== 0 && ownNodeIds.has(m.sender_id)) return false;
    if (
      protocol === 'meshcom' &&
      m.sender_id === 0 &&
      typeof m.sender_name === 'string' &&
      m.sender_name.trim().length > 0
    ) {
      return false;
    }
    return true;
  });
}

export interface ResolveInactiveChatNotificationTypeArgs {
  newMessages: readonly ChatMessage[];
  allMessages: readonly ChatMessage[];
  protocol: MeshProtocol;
  ownNodeIds: ReadonlySet<number>;
  ownSenderId: number;
  mutedViews: ReadonlySet<string>;
  notifGloballyMuted: boolean;
  dmOptions?: ChatUnreadDmOptions;
}

/** Chat notification (type + triggering message) while the App chat panel is inactive or hidden. */
export function resolveInactiveChatNotification(
  args: ResolveInactiveChatNotificationTypeArgs,
): AudibleChatNotification | null {
  if (args.notifGloballyMuted) return null;

  const realNew = filterInactiveNotificationMessages(
    args.newMessages,
    args.protocol,
    args.ownSenderId,
    args.ownNodeIds,
  );
  if (realNew.length === 0) return null;

  return pickAudibleNotification(
    realNew,
    args.protocol,
    args.mutedViews,
    args.ownNodeIds,
    args.dmOptions,
    args.allMessages,
  );
}

/** Pick notification sound type for chat traffic while App chat panel is inactive or hidden. */
export function resolveInactiveChatNotificationType(
  args: ResolveInactiveChatNotificationTypeArgs,
): ChatNotificationType | null {
  return resolveInactiveChatNotification(args)?.type ?? null;
}
