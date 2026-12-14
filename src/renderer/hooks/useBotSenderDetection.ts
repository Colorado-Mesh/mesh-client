import { useEffect, useLayoutEffect, useRef } from 'react';

import { isBotReplyText } from '../lib/firmwareBotReplyParse';
import { MAX_BOT_SCAN_SEEN_KEYS } from '../lib/sessionMemoryCaps';
import { type ChatMessage, type MeshProtocol, REGISTERED_MESH_PROTOCOLS } from '../lib/types';
import { useBotSendersStore } from '../stores/botSendersStore';

const PROTOCOLS: readonly MeshProtocol[] = REGISTERED_MESH_PROTOCOLS;

function messageScanKey(m: ChatMessage): string {
  return `${m.storeId ?? m.id ?? ''}:${m.timestamp}:${m.sender_id}`;
}

/**
 * Check messages not seen before (hydration can insert older rows anywhere) and mark senders
 * whose text matches a known bot reply template. Deferred until the local node id is known so
 * own messages are never marked. Pure for unit tests.
 */
export function scanForBotSenders(
  messages: readonly ChatMessage[],
  seen: Set<string>,
  selfNodeId: number | null | undefined,
  onBot: (senderId: number) => void,
): void {
  if (selfNodeId == null) return;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    const key = messageScanKey(m);
    if (seen.has(key)) continue;
    seen.add(key);
    if (m.sender_id <= 0 || m.sender_id === selfNodeId) continue;
    if (isBotReplyText(m.payload)) onBot(m.sender_id);
  }
  const maxSeen = Math.max(MAX_BOT_SCAN_SEEN_KEYS, messages.length);
  while (seen.size > maxSeen) {
    const oldest = seen.values().next();
    if (oldest.done) break;
    seen.delete(oldest.value);
  }
}

/** Mount once from App: feeds `botSendersStore` from every protocol's message list. */
export function useBotSenderDetection(
  messagesByProtocol: Readonly<Record<MeshProtocol, readonly ChatMessage[]>>,
  selfNodeIdByProtocol: Readonly<Record<MeshProtocol, number | null | undefined>>,
): void {
  const seenRef = useRef<Record<MeshProtocol, Set<string>> | null>(null);
  seenRef.current ??= Object.fromEntries(PROTOCOLS.map((p) => [p, new Set()])) as Record<
    MeshProtocol,
    Set<string>
  >;
  const messagesRef = useRef(messagesByProtocol);
  const selfRef = useRef(selfNodeIdByProtocol);
  useLayoutEffect(() => {
    messagesRef.current = messagesByProtocol;
    selfRef.current = selfNodeIdByProtocol;
  });

  // Depend on per-protocol length + tail key so a new array identity alone does not rescan.
  const scanSignature = PROTOCOLS.map((protocol) => {
    const list = messagesByProtocol[protocol];
    const last = list.length > 0 ? list[list.length - 1] : undefined;
    const tail = last ? messageScanKey(last) : '';
    return `${protocol}:${list.length}:${tail}`;
  }).join('|');
  const selfSignature = PROTOCOLS.map((p) => `${p}:${selfNodeIdByProtocol[p] ?? ''}`).join('|');

  useEffect(() => {
    const seen = seenRef.current;
    if (!seen) return;
    const messages = messagesRef.current;
    const selfIds = selfRef.current;
    const { markBotSender } = useBotSendersStore.getState();
    for (const protocol of PROTOCOLS) {
      scanForBotSenders(messages[protocol], seen[protocol], selfIds[protocol], (senderId) => {
        markBotSender(protocol, senderId);
      });
    }
  }, [scanSignature, selfSignature]);
}
