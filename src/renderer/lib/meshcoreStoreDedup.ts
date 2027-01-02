import { LAST_HEARD_MS_THRESHOLD } from '../../shared/lastHeardUnits';
import {
  findMeshcoreChannelRfDuplicate,
  findMeshcoreCrossTransportDuplicate,
  findMeshcoreDmRfDuplicate,
  findMeshcoreRoomPostDuplicate,
  findMeshcoreTapbackEchoDuplicate,
  findMeshcoreTapbackRfReplayDuplicate,
  MESHCORE_ROOM_MESSAGE_CHANNEL,
  meshcoreMessageDedupeKey,
  messageToDbRow,
} from '../hooks/meshcore/meshcoreHookPreamble';
import { getConnection } from '../stores/connectionStore';
import type { MessageRecord } from '../stores/messageStore';
import { deleteMessage, upsertMessage, useMessageStore } from '../stores/messageStore';
import { errLikeToLogString } from './errLikeToLogString';
import type { BuildMeshcoreChannelIncomingOpts } from './meshcoreChannelText';
import { parseMeshcoreChannelIncomingFromThread } from './meshcoreChannelText';
import {
  indexMeshcoreMessageForDedupe,
  lookupMeshcoreMessageIdByDedupeKey,
  lookupMeshcoreMessageIdByMqttTime,
  rememberMeshcoreMqttTime,
  removeMeshcoreDedupeIndexForMessage,
} from './meshcoreMessageDedupeIndex';
import { nextMeshcoreMessageLocalOrder } from './meshcoreMessageOrder';
import { meshcoreRoomMessageId } from './meshcoreRoomMessageRouting';
import {
  chatMessageToMessageRecord,
  messageRecordsToChatMessages,
  messageRecordToChatMessage,
} from './storeRecordAdapters';
import type { ChatMessage, IdentityId } from './types';

export function meshcoreChannelMessageStoreId(
  channel: number,
  timestampSec: number,
  senderId?: number,
): string {
  if (senderId != null && senderId > 0) {
    return `ch:${channel}:${senderId}:${timestampSec}`;
  }
  return `ch:${channel}:${timestampSec}`;
}

/** MeshCore wire timestamps are Unix seconds; mesh-client UI/DB rows use ms when above 1e12. */
function meshcoreTimestampSec(timestamp: number): number {
  return timestamp >= LAST_HEARD_MS_THRESHOLD ? Math.floor(timestamp / 1000) : timestamp;
}

/** Canonical Zustand key for MeshCore chat rows (aligns RF PacketRouter ids with hook-local state). */
export function meshcoreMessageStoreId(msg: ChatMessage): string {
  if (msg.roomServerId != null) {
    return meshcoreRoomMessageId(
      msg.roomServerId,
      meshcoreTimestampSec(msg.timestamp),
      msg.sender_id > 0 ? msg.sender_id : undefined,
      msg.payload,
    );
  }
  if (msg.channel === MESHCORE_ROOM_MESSAGE_CHANNEL && msg.to != null) {
    return meshcoreRoomMessageId(
      msg.to,
      meshcoreTimestampSec(msg.timestamp),
      msg.sender_id > 0 ? msg.sender_id : undefined,
      msg.payload,
    );
  }
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
  if (msg.channel != null && msg.channel >= 0) {
    return meshcoreChannelMessageStoreId(
      msg.channel,
      meshcoreTimestampSec(msg.timestamp),
      msg.sender_id > 0 ? msg.sender_id : undefined,
    );
  }
  return `${msg.sender_id}-${msg.timestamp}-${msg.channel}-${msg.to ?? 'unknown'}`;
}

export function listChatMessagesFromStore(identityId: IdentityId): ChatMessage[] {
  const byId = useMessageStore.getState().messages[identityId] ?? {};
  return messageRecordsToChatMessages(Object.values(byId));
}

/** Sorted thread context from Zustand (canonical for reply-parent resolution at ingest). */
export function meshcoreSortedStorePrior(identityId: IdentityId): ChatMessage[] {
  return listChatMessagesFromStore(identityId).sort((a, b) => a.timestamp - b.timestamp);
}

/** Live channel ingest against the identity store thread (parse once, then persist via dedup upsert). */
export function ingestMeshcoreChannelMessage(
  identityId: IdentityId,
  opts: BuildMeshcoreChannelIncomingOpts,
): ChatMessage {
  return parseMeshcoreChannelIncomingFromThread(meshcoreSortedStorePrior(identityId), opts);
}

/** Prefer freshly parsed/repaired reply metadata over stale store rows (RF/MQTT dedup). */
function meshcorePreferIncomingReplyFields(
  existing: ChatMessage,
  incoming: ChatMessage,
): Pick<ChatMessage, 'replyId' | 'replyPreviewText' | 'replyPreviewSender'> | null {
  if (incoming.replyId == null) return null;
  const sameReply =
    existing.replyId === incoming.replyId &&
    existing.replyPreviewText === incoming.replyPreviewText &&
    existing.replyPreviewSender === incoming.replyPreviewSender;
  if (sameReply) return null;
  if (
    existing.replyId == null ||
    incoming.replyId !== existing.replyId ||
    (incoming.replyPreviewText != null && incoming.replyPreviewText !== existing.replyPreviewText)
  ) {
    return {
      replyId: incoming.replyId,
      replyPreviewText: incoming.replyPreviewText,
      replyPreviewSender: incoming.replyPreviewSender,
    };
  }
  return null;
}

function mergeMeshcoreReceivedVia(
  existing: ChatMessage['receivedVia'],
  incoming: ChatMessage['receivedVia'],
): ChatMessage['receivedVia'] {
  if (existing === 'both' || incoming === 'both') return 'both';
  if (!existing) return incoming;
  if (!incoming) return existing;
  if (existing !== incoming) return 'both';
  return existing;
}

function findStoreRecordIdForMessage(identityId: IdentityId, msg: ChatMessage): string | undefined {
  const key = meshcoreMessageDedupeKey(msg);
  const indexed = lookupMeshcoreMessageIdByDedupeKey(identityId, key);
  const byId = useMessageStore.getState().messages[identityId] ?? {};
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
  if (indexed && byId[indexed]) {
    return indexed;
  }
  for (const [id, record] of Object.entries(byId)) {
    if (meshcoreMessageDedupeKey(messageRecordToChatMessage(record)) === key) {
      indexMeshcoreMessageForDedupe(identityId, msg, id);
      return id;
    }
  }
  return undefined;
}

function resolveExactKeyDuplicate(
  identityId: IdentityId,
  incomingKey: string,
  storeMessages: ChatMessage[],
): ChatMessage | undefined {
  const indexedId = lookupMeshcoreMessageIdByDedupeKey(identityId, incomingKey);
  if (indexedId) {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Identity bucket may be absent at runtime.
    const record = useMessageStore.getState().messages[identityId]?.[indexedId];
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
    if (record) {
      const chat = messageRecordToChatMessage(record);
      if (meshcoreMessageDedupeKey(chat) === incomingKey) {
        return chat;
      }
    }
  }
  return storeMessages.find((m) => meshcoreMessageDedupeKey(m) === incomingKey);
}

function persistMeshcoreDedupeIndex(
  identityId: IdentityId,
  message: ChatMessage,
  messageId: string,
): void {
  indexMeshcoreMessageForDedupe(identityId, message, messageId);
}

function meshcoreIsRoomPostMessage(msg: ChatMessage): boolean {
  return msg.roomServerId != null || msg.channel === MESHCORE_ROOM_MESSAGE_CHANNEL;
}

function meshcoreIsBroadcastChannelMessage(msg: ChatMessage): boolean {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
  return msg.channel != null && msg.channel >= 0 && msg.roomServerId == null;
}

/** Merge outbound lifecycle fields when the dedupe key matches exactly (optimistic send → ack/fail). */
function mergeExactKeyDuplicate(existing: ChatMessage, incoming: ChatMessage): ChatMessage | null {
  const mergedReceivedVia = mergeMeshcoreReceivedVia(existing.receivedVia, incoming.receivedVia);
  const statusAdvances =
    existing.status === 'sending' && (incoming.status === 'acked' || incoming.status === 'failed');
  const richerPacketId = incoming.packetId != null && existing.packetId == null;
  const richerError = incoming.error != null && existing.error == null;
  const richerRxHops = incoming.rxHops != null && existing.rxHops == null;
  const channelTimestampAdopt =
    meshcoreIsBroadcastChannelMessage(existing) &&
    incoming.receivedVia === 'rf' &&
    incoming.timestamp !== existing.timestamp;

  if (
    !statusAdvances &&
    mergedReceivedVia === existing.receivedVia &&
    !richerPacketId &&
    !richerError &&
    !richerRxHops &&
    !channelTimestampAdopt
  ) {
    return null;
  }

  if (statusAdvances && meshcoreIsRoomPostMessage(existing)) {
    return mergeRoomPostDuplicate(existing, incoming);
  }

  const replyFields = meshcorePreferIncomingReplyFields(existing, incoming);
  const timestamp =
    meshcoreIsBroadcastChannelMessage(existing) &&
    incoming.receivedVia === 'rf' &&
    incoming.timestamp !== existing.timestamp
      ? incoming.timestamp
      : existing.timestamp;
  return {
    ...existing,
    ...incoming,
    localOrder: existing.localOrder ?? incoming.localOrder,
    ...replyFields,
    receivedVia: mergedReceivedVia,
    status: statusAdvances ? incoming.status : (existing.status ?? incoming.status),
    packetId: incoming.packetId ?? existing.packetId,
    error: incoming.error ?? existing.error,
    rxHops: existing.rxHops ?? incoming.rxHops,
    timestamp,
  };
}

function mergeRoomPostDuplicate(existing: ChatMessage, incoming: ChatMessage): ChatMessage {
  const timestamp =
    incoming.receivedVia === 'rf' && incoming.timestamp !== existing.timestamp
      ? incoming.timestamp
      : existing.timestamp;
  const status =
    existing.status === 'sending'
      ? (incoming.status ?? 'acked')
      : (existing.status ?? incoming.status ?? 'acked');
  const resolvedSenderId =
    incoming.sender_id > 0
      ? incoming.sender_id
      : existing.sender_id > 0
        ? existing.sender_id
        : incoming.sender_id || existing.sender_id;
  const incomingName = incoming.sender_name.trim();
  const existingName = existing.sender_name.trim();
  const resolvedSenderName =
    incomingName && incomingName !== 'Unknown'
      ? incoming.sender_name
      : existingName && existingName !== 'Unknown'
        ? existing.sender_name
        : incoming.sender_name || existing.sender_name;
  return {
    ...existing,
    ...incoming,
    timestamp,
    status,
    payload: incoming.payload,
    meshcoreDedupeKey: incoming.meshcoreDedupeKey ?? existing.meshcoreDedupeKey,
    sender_id: resolvedSenderId,
    sender_name: resolvedSenderName,
    receivedVia: mergeMeshcoreReceivedVia(existing.receivedVia, incoming.receivedVia),
    rxHops: existing.rxHops ?? incoming.rxHops,
    packetId: incoming.packetId ?? existing.packetId,
  };
}

/**
 * True when a store row is the same logical MeshCore message as the merge target.
 * Required before deleting `meshcoreMessageStoreId` alts: for channel messages and packetless DMs
 * that id omits the text, so two distinct messages from the same sender in the same UTC second
 * share one store id.
 */
function meshcoreAltRecordMatchesMergedMessage(
  record: MessageRecord,
  incoming: ChatMessage,
  existing?: ChatMessage,
): boolean {
  const chat = messageRecordToChatMessage(record);
  const candidates = existing ? [incoming, existing] : [incoming];
  for (const candidate of candidates) {
    if (meshcoreMessageDedupeKey(chat) === meshcoreMessageDedupeKey(candidate)) {
      return true;
    }
    if (chat.channel !== candidate.channel || chat.timestamp !== candidate.timestamp) {
      continue;
    }
    const chatWire = chat.meshcoreDedupeKey;
    const candidateWire = candidate.meshcoreDedupeKey;
    if (chatWire != null && candidateWire != null) {
      if (chatWire === candidateWire) return true;
      continue;
    }
    const chatBody = chatWire ?? chat.payload;
    const candidateBody = candidateWire ?? candidate.payload;
    if (chatBody === candidateBody || chat.payload === candidate.payload) {
      return true;
    }
  }
  return false;
}

/**
 * Drop store rows left behind when PacketRouter / hydrate / waiting-drain use different id
 * schemes for the same logical MeshCore message (e.g. `ch:0:ts:wire` vs `${sender}-${ts}-0`).
 */
function removeMeshcoreAlternateStoreIds(
  identityId: IdentityId,
  canonicalId: string,
  opts: {
    preferredId?: string;
    existingRecordId?: string;
    existingMessage?: ChatMessage;
    incomingMessage: ChatMessage;
  },
): boolean {
  const incomingId = meshcoreMessageStoreId(opts.incomingMessage);
  const altIds = new Set<string>();
  if (opts.preferredId && opts.preferredId !== canonicalId) {
    altIds.add(opts.preferredId);
  }
  if (opts.existingRecordId && opts.existingRecordId !== canonicalId) {
    altIds.add(opts.existingRecordId);
  }
  if (incomingId !== canonicalId) {
    altIds.add(incomingId);
  }
  let removed = false;
  for (const altId of altIds) {
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Identity bucket may be absent at runtime.
    const record = useMessageStore.getState().messages[identityId]?.[altId];
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
    if (!record) continue;
    if (
      !meshcoreAltRecordMatchesMergedMessage(record, opts.incomingMessage, opts.existingMessage)
    ) {
      continue;
    }
    deleteMessage(identityId, altId);
    removed = true;
    if (altId === incomingId) {
      removeMeshcoreDedupeIndexForMessage(identityId, opts.incomingMessage);
    } else if (opts.existingMessage && altId === opts.existingRecordId) {
      removeMeshcoreDedupeIndexForMessage(identityId, opts.existingMessage);
    }
  }
  return removed;
}

/** Reactions and replies name a channel message by its time, so they move with it. */
function moveMeshcoreRepliesToTime(
  identityId: IdentityId,
  channel: number,
  from: number,
  to: number,
): void {
  const records = Object.values(useMessageStore.getState().messages[identityId] ?? {}).filter(
    (record) => record.channelIndex === channel,
  );
  // A message that still has the old time can be the one that they name.
  if (records.some((record) => record.timestamp === from)) return;
  for (const record of records) {
    if (record.replyTo !== String(from)) continue;
    upsertMessage(identityId, { ...record, replyTo: String(to) });
  }
}

/** The channel message that MQTT gave this time. Its row has the radio's time. */
function findMeshcoreRecordByMqttTime(
  identityId: IdentityId,
  channel: number,
  mqttTime: string,
): MessageRecord | undefined {
  const bucket = useMessageStore.getState().messages[identityId] as
    Record<string, MessageRecord> | undefined;
  return bucket?.[lookupMeshcoreMessageIdByMqttTime(identityId, channel, mqttTime) ?? ''];
}

/** `replyTo` of a parent that was picked earlier: it can have got the radio's time since. */
export function currentMeshcoreReplyTo(
  identityId: IdentityId,
  channel: number,
  replyTo: string | undefined,
): string | undefined {
  const moved = findMeshcoreRecordByMqttTime(identityId, channel, replyTo ?? '');
  if (!moved) return replyTo;
  const records = Object.values(useMessageStore.getState().messages[identityId] ?? {});
  // A later message can have the old time, and then it is the one that was picked.
  return records.some(
    (record) => record.channelIndex === channel && String(record.timestamp) === replyTo,
  )
    ? replyTo
    : String(moved.timestamp);
}

/**
 * The `messages` that `replyTo` of a picked message can mean: those of its channel, and direct ones
 * because the chat gives channel 0 for them. Only the picked one when it has the radio's time now.
 * None when it can be another person's message than the first one of that second: a row with both
 * copies has lost the MQTT time that told them apart.
 */
export function pickedMeshcoreMessages(
  identityId: IdentityId,
  channel: number,
  replyTo: string | undefined,
  messages: readonly ChatMessage[],
): ChatMessage[] {
  const possible = messages.filter((m) => m.to != null || m.channel === channel);
  const sameTime = possible.filter((m) => String(m.timestamp) === replyTo);
  if (sameTime.length === 0) {
    const moved = findMeshcoreRecordByMqttTime(identityId, channel, replyTo ?? '');
    return moved ? [messageRecordToChatMessage(moved)] : possible;
  }
  const [{ sender_name, to }] = sameTime;
  const certain = sameTime.every(
    (m) => (m.sender_name === sender_name && m.to === to) || m.receivedVia !== 'both',
  );
  return certain ? possible : [];
}

function applyRoomPostDuplicateMerge(
  identityId: IdentityId,
  roomDup: ChatMessage,
  msg: ChatMessage,
  preferredId?: string,
): MeshcoreStoreUpsertResult {
  const merged = mergeRoomPostDuplicate(roomDup, msg);
  const existingRecordId = findStoreRecordIdForMessage(identityId, roomDup);
  const canonicalId = preferredId ?? existingRecordId ?? meshcoreMessageStoreId(merged);
  const record = chatMessageToMessageRecord(merged);
  record.id = canonicalId;
  upsertMessage(identityId, record, roomDup);
  persistMeshcoreDedupeIndex(identityId, merged, canonicalId);
  removeMeshcoreAlternateStoreIds(identityId, canonicalId, {
    preferredId,
    existingRecordId,
    existingMessage: roomDup,
    incomingMessage: msg,
  });
  return { inserted: false, storeUpdated: true, message: merged, canonicalId };
}

export interface MeshcoreStoreUpsertResult {
  inserted: boolean;
  /** True when an existing store row was rewritten (e.g. reply-parent repair on dedup merge). */
  storeUpdated: boolean;
  message: ChatMessage;
  canonicalId: string;
}

/**
 * Upsert a MeshCore chat row into Zustand with exact-key and cross-transport dedup
 * against the store (not hook-local state).
 */
/**
 * Dedup-aware MeshCore store write. The returned message carries the receipt the store kept
 * (`chatReceiveOrder.ts`), so callers that persist it save the first local receipt.
 */
export function upsertMeshcoreMessageWithDedup(
  identityId: IdentityId,
  msg: ChatMessage,
  preferredId?: string,
): MeshcoreStoreUpsertResult {
  const result = upsertMeshcoreMessageWithDedupInStore(identityId, msg, preferredId);
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Identity bucket may be absent at runtime.
  const stored = useMessageStore.getState().messages[identityId]?.[result.canonicalId];
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Row may have been trimmed away.
  if (stored == null || stored.receivedAt === result.message.receivedAt) return result;
  return { ...result, message: { ...result.message, receivedAt: stored.receivedAt } };
}

function upsertMeshcoreMessageWithDedupInStore(
  identityId: IdentityId,
  msg: ChatMessage,
  preferredId?: string,
): MeshcoreStoreUpsertResult {
  const storeMessages = listChatMessagesFromStore(identityId);
  const incomingKey = meshcoreMessageDedupeKey(msg);

  const exactMatch = resolveExactKeyDuplicate(identityId, incomingKey, storeMessages);
  if (exactMatch) {
    const existingRecordId = findStoreRecordIdForMessage(identityId, exactMatch);
    const canonicalId = existingRecordId ?? preferredId ?? meshcoreMessageStoreId(exactMatch);
    const merged = mergeExactKeyDuplicate(exactMatch, msg);
    if (merged) {
      const record = chatMessageToMessageRecord(merged);
      record.id = canonicalId;
      upsertMessage(identityId, record);
      persistMeshcoreDedupeIndex(identityId, merged, canonicalId);
      removeMeshcoreAlternateStoreIds(identityId, canonicalId, {
        preferredId,
        existingRecordId,
        existingMessage: exactMatch,
        incomingMessage: msg,
      });
      return { inserted: false, storeUpdated: true, message: merged, canonicalId };
    }
    const replyFields = meshcorePreferIncomingReplyFields(exactMatch, msg);
    if (replyFields) {
      const upgraded: ChatMessage = {
        ...exactMatch,
        ...replyFields,
        receivedVia: mergeMeshcoreReceivedVia(exactMatch.receivedVia, msg.receivedVia),
        rxHops: exactMatch.rxHops ?? msg.rxHops,
      };
      const record = chatMessageToMessageRecord(upgraded);
      record.id = canonicalId;
      upsertMessage(identityId, record);
      persistMeshcoreDedupeIndex(identityId, upgraded, canonicalId);
      removeMeshcoreAlternateStoreIds(identityId, canonicalId, {
        preferredId,
        existingRecordId,
        existingMessage: exactMatch,
        incomingMessage: msg,
      });
      return { inserted: false, storeUpdated: true, message: upgraded, canonicalId };
    }
    const removedOrphans = removeMeshcoreAlternateStoreIds(identityId, canonicalId, {
      preferredId,
      existingRecordId,
      existingMessage: exactMatch,
      incomingMessage: msg,
    });
    return {
      inserted: false,
      storeUpdated: removedOrphans,
      message: exactMatch,
      canonicalId,
    };
  }

  const tapbackDup = findMeshcoreTapbackEchoDuplicate(storeMessages, msg);
  if (tapbackDup) {
    const existingRecordId = findStoreRecordIdForMessage(identityId, tapbackDup);
    const merged: ChatMessage = {
      ...tapbackDup,
      receivedVia: mergeMeshcoreReceivedVia(tapbackDup.receivedVia, msg.receivedVia),
      rxHops: tapbackDup.rxHops ?? msg.rxHops,
      meshcoreDedupeKey: msg.meshcoreDedupeKey ?? tapbackDup.meshcoreDedupeKey,
    };
    const canonicalId = preferredId ?? existingRecordId ?? meshcoreMessageStoreId(merged);
    const record = chatMessageToMessageRecord(merged);
    record.id = canonicalId;
    upsertMessage(identityId, record, tapbackDup);
    persistMeshcoreDedupeIndex(identityId, merged, canonicalId);
    removeMeshcoreAlternateStoreIds(identityId, canonicalId, {
      preferredId,
      existingRecordId,
      existingMessage: tapbackDup,
      incomingMessage: msg,
    });
    return { inserted: false, storeUpdated: true, message: merged, canonicalId };
  }

  const tapbackRfDup = findMeshcoreTapbackRfReplayDuplicate(storeMessages, msg);
  if (tapbackRfDup) {
    const existingRecordId = findStoreRecordIdForMessage(identityId, tapbackRfDup);
    const merged: ChatMessage = {
      ...tapbackRfDup,
      receivedVia: mergeMeshcoreReceivedVia(tapbackRfDup.receivedVia, msg.receivedVia),
      rxHops: tapbackRfDup.rxHops ?? msg.rxHops,
      meshcoreDedupeKey: msg.meshcoreDedupeKey ?? tapbackRfDup.meshcoreDedupeKey,
    };
    const canonicalId = preferredId ?? existingRecordId ?? meshcoreMessageStoreId(merged);
    const record = chatMessageToMessageRecord(merged);
    record.id = canonicalId;
    upsertMessage(identityId, record);
    persistMeshcoreDedupeIndex(identityId, merged, canonicalId);
    removeMeshcoreAlternateStoreIds(identityId, canonicalId, {
      preferredId,
      existingRecordId,
      existingMessage: tapbackRfDup,
      incomingMessage: msg,
    });
    return { inserted: false, storeUpdated: true, message: merged, canonicalId };
  }

  const crossDup = findMeshcoreCrossTransportDuplicate(storeMessages, msg);
  if (crossDup) {
    const existingRecordId = findStoreRecordIdForMessage(identityId, crossDup);
    const adoptChannelTimestamp =
      meshcoreIsBroadcastChannelMessage(crossDup) &&
      msg.receivedVia === 'rf' &&
      msg.timestamp !== crossDup.timestamp;
    const merged: ChatMessage = {
      ...crossDup,
      ...meshcorePreferIncomingReplyFields(crossDup, msg),
      receivedVia: mergeMeshcoreReceivedVia(crossDup.receivedVia, msg.receivedVia),
      rxHops: crossDup.rxHops ?? msg.rxHops,
      ...(adoptChannelTimestamp ? { timestamp: msg.timestamp } : {}),
    };
    const canonicalId = preferredId ?? existingRecordId ?? meshcoreMessageStoreId(merged);
    const record = chatMessageToMessageRecord(merged);
    record.id = canonicalId;
    upsertMessage(identityId, record, crossDup);
    persistMeshcoreDedupeIndex(identityId, merged, canonicalId);
    removeMeshcoreAlternateStoreIds(identityId, canonicalId, {
      preferredId,
      existingRecordId,
      existingMessage: crossDup,
      incomingMessage: msg,
    });
    const mqttTime = adoptChannelTimestamp ? crossDup.timestamp : msg.timestamp;
    rememberMeshcoreMqttTime(identityId, msg.channel, mqttTime, canonicalId);
    if (adoptChannelTimestamp) {
      moveMeshcoreRepliesToTime(identityId, msg.channel, crossDup.timestamp, msg.timestamp);
    }
    return { inserted: false, storeUpdated: true, message: merged, canonicalId };
  }

  const dmRfDup = findMeshcoreDmRfDuplicate(storeMessages, msg);
  if (dmRfDup) {
    const existingRecordId = findStoreRecordIdForMessage(identityId, dmRfDup);
    const merged: ChatMessage = {
      ...dmRfDup,
      ...meshcorePreferIncomingReplyFields(dmRfDup, msg),
      receivedVia: mergeMeshcoreReceivedVia(dmRfDup.receivedVia, msg.receivedVia),
      rxHops: dmRfDup.rxHops ?? msg.rxHops,
    };
    const canonicalId = preferredId ?? existingRecordId ?? meshcoreMessageStoreId(merged);
    const record = chatMessageToMessageRecord(merged);
    record.id = canonicalId;
    upsertMessage(identityId, record, dmRfDup);
    persistMeshcoreDedupeIndex(identityId, merged, canonicalId);
    removeMeshcoreAlternateStoreIds(identityId, canonicalId, {
      preferredId,
      existingRecordId,
      existingMessage: dmRfDup,
      incomingMessage: msg,
    });
    return { inserted: false, storeUpdated: true, message: merged, canonicalId };
  }

  const channelRfDup = findMeshcoreChannelRfDuplicate(storeMessages, msg);
  if (channelRfDup) {
    const existingRecordId = findStoreRecordIdForMessage(identityId, channelRfDup);
    const merged: ChatMessage = {
      ...channelRfDup,
      ...meshcorePreferIncomingReplyFields(channelRfDup, msg),
      receivedVia: mergeMeshcoreReceivedVia(channelRfDup.receivedVia, msg.receivedVia),
      rxHops: channelRfDup.rxHops ?? msg.rxHops,
    };
    const canonicalId = preferredId ?? existingRecordId ?? meshcoreMessageStoreId(merged);
    const record = chatMessageToMessageRecord(merged);
    record.id = canonicalId;
    upsertMessage(identityId, record, channelRfDup);
    persistMeshcoreDedupeIndex(identityId, merged, canonicalId);
    removeMeshcoreAlternateStoreIds(identityId, canonicalId, {
      preferredId,
      existingRecordId,
      existingMessage: channelRfDup,
      incomingMessage: msg,
    });
    return { inserted: false, storeUpdated: true, message: merged, canonicalId };
  }

  const roomDup = findMeshcoreRoomPostDuplicate(storeMessages, msg);
  if (roomDup) {
    return applyRoomPostDuplicateMerge(identityId, roomDup, msg, preferredId);
  }

  let canonicalId = preferredId ?? meshcoreMessageStoreId(msg);
  if (!preferredId) {
    const storeBucket = useMessageStore.getState().messages[identityId] as
      Record<string, MessageRecord> | undefined;
    const existingAtCanonicalId = storeBucket?.[canonicalId];
    if (existingAtCanonicalId) {
      const existing = messageRecordToChatMessage(existingAtCanonicalId);
      const existingBody = existing.meshcoreDedupeKey ?? existing.payload;
      const incomingBody = msg.meshcoreDedupeKey ?? msg.payload;
      const sameLogicalUpdate =
        existing.sender_id === msg.sender_id &&
        existing.channel === msg.channel &&
        existing.to === msg.to &&
        existing.emoji === msg.emoji &&
        (existingBody === incomingBody || existing.payload === msg.payload);
      if (!sameLogicalUpdate) {
        canonicalId = `${canonicalId}:${meshcoreCollisionIdSuffix(incomingKey)}`;
      }
    }
  }
  if (msg.channel === -1 && msg.localOrder == null) {
    msg = { ...msg, localOrder: nextMeshcoreMessageLocalOrder() };
  }
  const record = chatMessageToMessageRecord(msg);
  record.id = canonicalId;
  upsertMessage(identityId, record);
  persistMeshcoreDedupeIndex(identityId, msg, canonicalId);
  return { inserted: true, storeUpdated: true, message: msg, canonicalId };
}

function meshcoreCollisionIdSuffix(key: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function meshcoreReplyRepairMatchKey(msg: ChatMessage): string {
  const roomKey =
    msg.roomServerId != null
      ? String(msg.roomServerId)
      : msg.channel === MESHCORE_ROOM_MESSAGE_CHANNEL && msg.to != null
        ? String(msg.to)
        : '';
  return [msg.sender_id, msg.channel, msg.timestamp, msg.payload, msg.to ?? '', roomKey].join('|');
}

function meshcoreReplyFieldsDiffer(a: ChatMessage, b: ChatMessage): boolean {
  return (
    a.replyId !== b.replyId ||
    a.replyPreviewText !== b.replyPreviewText ||
    a.replyPreviewSender !== b.replyPreviewSender
  );
}

/**
 * Persist display-repaired reply metadata when `meshcoreChatMessagesForDisplay` corrects stale
 * store/DB rows. Failure point: DB IPC — logged; Zustand update still applies for UI consistency.
 */
export function syncMeshcoreDisplayReplyRepairs(
  identityId: IdentityId,
  storeRecords: MessageRecord[],
  repaired: ChatMessage[],
): void {
  if (storeRecords.length === 0 || repaired.length === 0) return;

  const recordIdByKey = new Map<string, string>();
  const rawByKey = new Map<string, ChatMessage>();
  for (const rec of storeRecords) {
    const raw = messageRecordToChatMessage(rec);
    const key = meshcoreReplyRepairMatchKey(raw);
    recordIdByKey.set(key, rec.id);
    rawByKey.set(key, raw);
  }

  for (const fixed of repaired) {
    if (fixed.replyId == null && !fixed.replyPreviewSender && !fixed.replyPreviewText) continue;
    const key = meshcoreReplyRepairMatchKey(fixed);
    const raw = rawByKey.get(key);
    if (!raw || !meshcoreReplyFieldsDiffer(raw, fixed)) continue;
    const recordId = recordIdByKey.get(key);
    if (!recordId) continue;

    const record = chatMessageToMessageRecord(fixed);
    record.id = recordId;
    upsertMessage(identityId, record);
    void window.electronAPI.db
      .saveMeshcoreMessage(messageToDbRow(fixed, getConnection(identityId)?.myNodeNum, identityId))
      .catch((e: unknown) => {
        console.warn(
          'mcL0940 [meshcoreStoreDedup] syncMeshcoreDisplayReplyRepairs save failed ' +
            errLikeToLogString(e),
        );
      });
  }
}
