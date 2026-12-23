import { create } from 'zustand';

import type { MeshBeaconMessageMeta } from '@/shared/meshBeaconMessage';
import { isMeshtasticBroadcastNodeNum } from '@/shared/nodeNameUtils';
import type { ReticulumCachedAttachment } from '@/shared/reticulumCachedAttachment';
import type { ReticulumDeliveryMethod } from '@/shared/reticulumDeliveryMethod';

import { MAX_IN_MEMORY_CHAT_MESSAGES } from '../lib/chatInMemoryBuffer';
import {
  compareChatReceiveOrderLocalIdTie,
  earliestChatReceivedAt,
  nextChatReceivedAt,
} from '../lib/chatReceiveOrder';
import {
  clearHeardRepeatWindowIfMessage,
  renameHeardRepeatWindowMessageId,
} from '../lib/meshcore/heardRepeatTracker';
import {
  clearMeshcoreDedupeIndex,
  removeMeshcoreDedupeIndexByMessageIds,
} from '../lib/meshcoreMessageDedupeIndex';
import { trimMeshcoreMemoryWindow } from '../lib/meshcoreMessageMemoryWindow';
import type {
  MeshtasticAckProofStatus,
  MeshtasticSfppPhase,
} from '../lib/meshtastic/meshtasticAckProof';
import { getMeshtasticMessageLoadLimit } from '../lib/meshtasticMessageLoadLimit';
import { reachCheckKey, useReachCheckStore } from '../lib/reachCheck/reachCheckStore';
import { useRelayCoverageStore } from '../lib/relayCoverage/relayCoverageStore';
import type { IdentityId } from '../lib/types';
import { getIdentity } from './identityStore';
import { getLiveChannelKeys } from './liveChannelKeyStore';
import { omitRecordKey } from './storeUtils';

export type MessageStatus = 'sending' | 'acked' | 'failed' | 'blocked';

/**
 * Transport markers. Reticulum multi-egress uses `+`-joined atoms (e.g. `rf+tcp`).
 * Meshtastic hybrid RF+MQTT remains `both`.
 */
export type MessageTransport =
  | 'rf'
  | 'ble'
  | 'mqtt'
  | 'both'
  | 'tcp'
  | 'network'
  | 'paper'
  | `${'rf' | 'ble' | 'tcp' | 'network'}+${string}`;

/** Records are immutable once stored — writers always replace. Do not mutate in place. */
export interface MessageRecord {
  id: string;
  /** Wire packet id when the store key is not a bare numeric packet id (e.g. beacon rows). */
  packetId?: number;
  from: number;
  senderName?: string;
  to: number;
  payload: string;
  channelIndex: number;
  timestamp: number;
  /** First local observation order for MeshCore same-second DM display. */
  localOrder?: number;
  /**
   * When this app first received (or sent) the message, in ms; chat rows are ordered by it while
   * `timestamp` stays the sender's time. Live writers stamp it on first sight and keep the earliest
   * after that; rows saved before receipt times were kept have none (see `chatReceiveOrder.ts`).
   */
  receivedAt?: number;
  rxSnr?: number;
  rxRssi?: number;
  rxRadioTransport?: 'rf' | 'ble';
  hopCount?: number;
  /** RF-derived hops away for this receive when known (Meshtastic hopStart−hopLimit; MeshCore path hops). */
  rxHops?: number;
  /**
   * MeshCom digipeater callsigns after the origin (durable chat hop-pill tooltip).
   * Empty/absent when direct or path not stored.
   */
  rxPathCallsigns?: string[];
  /** MeshCore on-air path hash width (1/2/3 bytes) for this receive when known. */
  rxPathHashSizeBytes?: 1 | 2 | 3;
  tapback?: boolean;
  replyTo?: string;
  replyPreviewText?: string;
  replyPreviewSender?: string;
  status?: MessageStatus;
  mqttStatus?: MessageStatus;
  receivedVia?: MessageTransport;
  isHistory?: boolean;
  error?: string;
  /** MeshCore room server posts (BBS); filters Rooms panel stream. */
  roomServerId?: number;
  /** Reticulum LXMF message hash (hex) for reply/reaction threading. */
  reticulumMessageHash?: string;
  /** Reticulum sender destination hash (hex). */
  reticulumSenderHash?: string;
  /** Reticulum reply target message hash (hex). */
  reticulumReplyToHash?: string;
  /** Reticulum LXMF delivery method when queued (direct / propagated / opportunistic / paper / stored_locally). */
  reticulumDeliveryMethod?: ReticulumDeliveryMethod;
  /** Sidecar outbound delivery_attempts (for triage dumps; optional). */
  reticulumDeliveryAttempts?: number;
  /** Saved attachment path on disk (local saves); first of {@link reticulumAttachments}. */
  reticulumAttachmentPath?: string;
  /** All cached LXMF file attachments for this row (multi-file FIELD_FILE_ATTACHMENTS). */
  reticulumAttachments?: ReticulumCachedAttachment[];
  /** Kind of inbound attachment saved at reticulumAttachmentPath. */
  reticulumAttachmentKind?: 'image' | 'audio';
  /** LXMF FIELD_AUDIO mode (16 = AM_OPUS_OGG). */
  reticulumAudioMode?: number;
  /** Estimated audio duration in seconds (decoded client-side; optional). */
  reticulumAudioDurationSec?: number;
  /** Message was replayed from a Store & Forward server (Meshtastic only). */
  viaStoreForward?: boolean;
  /** Meshtastic MeshPacket.ackProofStatus for outbound delivery proof badges. */
  ackProofStatus?: MeshtasticAckProofStatus;
  /** Meshtastic Store & Forward++ chain phase correlated by encapsulatedId. */
  sfppPhase?: MeshtasticSfppPhase;
  /** Group-channel identity key (`channelIdentityKey.ts`); null-ish for DMs or legacy rows. */
  channelKey?: string;
  /** Radio (local node number) that recorded this message, when known. */
  radioNodeId?: number;
  /**
   * MeshCore wire text used for dedupe (often `Name: body` or reply/reaction wire).
   * Distinct from display `payload`, which may strip brackets / name prefixes.
   */
  meshcoreDedupeKey?: string;
  /** Exact MeshCore payload sent on air (reply prefix included); persisted for reaction hashes. */
  meshcoreWireText?: string;
  /** Meshtastic Mesh Beacon annotation (port 37 or own-node configured text). */
  meshBeacon?: MeshBeaconMessageMeta;
  /** True when this app originated the outbound message (survives transport upgrades). */
  localOutbound?: boolean;
}

interface MessageStoreState {
  messages: Record<IdentityId, Record<string, MessageRecord>>;
  /** Per-identity message ids in {@link compareChatReceiveOrderLocalIdTie} order (chat display). */
  orderedMessageIds: Record<IdentityId, string[]>;
}

const defaultState: MessageStoreState = {
  messages: {},
  orderedMessageIds: {},
};

const EMPTY_ORDERED_MESSAGE_IDS: string[] = [];

export const useMessageStore = create<MessageStoreState>()(() => defaultState);

/** Live record lifecycle events (not emitted for bulk DB hydration writers). */
export type MessageStoreEvent =
  | { type: 'added'; identityId: IdentityId; record: MessageRecord }
  | { type: 'updated'; identityId: IdentityId; record: MessageRecord }
  | {
      type: 'renamed';
      identityId: IdentityId;
      fromId: string;
      toId: string;
      /** True when fromId was just discarded because toId was already acknowledged. */
      droppedIntoAcked?: boolean;
    }
  | { type: 'deleted'; identityId: IdentityId; messageId: string };

export type MessageStoreEventListener = (event: MessageStoreEvent) => void;

const messageStoreEventListeners = new Set<MessageStoreEventListener>();

/** Follow outbound id re-keys and new live rows without diffing the whole store. */
export function subscribeMessageStoreEvents(listener: MessageStoreEventListener): () => void {
  messageStoreEventListeners.add(listener);
  return () => {
    messageStoreEventListeners.delete(listener);
  };
}

function emitMessageStoreEvent(event: MessageStoreEvent): void {
  if (messageStoreEventListeners.size === 0) return;
  for (const listener of [...messageStoreEventListeners]) {
    try {
      listener(event);
    } catch (err: unknown) {
      console.warn('mcL1419 [messageStore] event listener failed', err);
    }
  }
}

const MESSAGE_RECORD_KEYS = [
  'id',
  'packetId',
  'from',
  'senderName',
  'to',
  'payload',
  'channelIndex',
  'timestamp',
  'localOrder',
  'receivedAt',
  'rxSnr',
  'rxRssi',
  'rxRadioTransport',
  'hopCount',
  'rxHops',
  'rxPathCallsigns',
  'rxPathHashSizeBytes',
  'tapback',
  'replyTo',
  'replyPreviewText',
  'replyPreviewSender',
  'status',
  'mqttStatus',
  'receivedVia',
  'isHistory',
  'error',
  'roomServerId',
  'reticulumMessageHash',
  'reticulumSenderHash',
  'reticulumReplyToHash',
  'reticulumDeliveryMethod',
  'reticulumDeliveryAttempts',
  'reticulumAttachmentPath',
  'reticulumAttachments',
  'reticulumAttachmentKind',
  'reticulumAudioMode',
  'reticulumAudioDurationSec',
  'viaStoreForward',
  'ackProofStatus',
  'sfppPhase',
  'channelKey',
  'radioNodeId',
  'meshcoreDedupeKey',
  'meshcoreWireText',
  'meshBeacon',
  'localOutbound',
] as const satisfies readonly (keyof MessageRecord)[];

type AssertMissingMessageRecordKeysAreNever<T extends never> = T;
type MissingMessageRecordKey = Exclude<keyof MessageRecord, (typeof MESSAGE_RECORD_KEYS)[number]>;
// Compile-time guard: a new MessageRecord field fails here until it is listed above.
// fallow-ignore-next-line unused-type -- compile-time field-list guard
export type MessageRecordKeysExhaustive =
  // fallow-ignore-next-line private-type-leak -- guard intentionally references helper aliases
  AssertMissingMessageRecordKeysAreNever<MissingMessageRecordKey>;

function messageRecordFieldsEqual(a: MessageRecord, b: MessageRecord): boolean {
  // Most MessageRecord fields are primitives; reticulumAttachments is a small object array.
  for (const key of MESSAGE_RECORD_KEYS) {
    if (key === 'reticulumAttachments') {
      if (
        JSON.stringify(a.reticulumAttachments ?? null) !==
        JSON.stringify(b.reticulumAttachments ?? null)
      ) {
        return false;
      }
      continue;
    }
    if (key === 'rxPathCallsigns') {
      if (JSON.stringify(a.rxPathCallsigns ?? null) !== JSON.stringify(b.rxPathCallsigns ?? null)) {
        return false;
      }
      continue;
    }
    if (key === 'meshBeacon') {
      if (JSON.stringify(a.meshBeacon ?? null) !== JSON.stringify(b.meshBeacon ?? null)) {
        return false;
      }
      continue;
    }
    if (a[key] !== b[key]) return false;
  }
  return true;
}

function buildOrderedMessageIds(bucket: Record<string, MessageRecord>): string[] {
  return Object.values(bucket)
    .sort(compareChatReceiveOrderLocalIdTie)
    .map((message) => message.id);
}

function orderedMessageIdsNeedRebuild(
  orderedIds: string[] | undefined,
  bucket: Record<string, MessageRecord>,
): boolean {
  if (!orderedIds) return true;
  const keys = Object.keys(bucket);
  if (orderedIds.length !== keys.length) return true;
  for (const id of orderedIds) {
    if (!Object.hasOwn(bucket, id)) return true;
  }
  return false;
}

function priorOrderedMessageIds(
  state: MessageStoreState,
  identityId: IdentityId,
  bucket: Record<string, MessageRecord>,
): string[] {
  const cached = state.orderedMessageIds[identityId];
  if (cached && !orderedMessageIdsNeedRebuild(cached, bucket)) return cached;
  return buildOrderedMessageIds(bucket);
}

function messageReceiveOrderKeysEqual(a: MessageRecord, b: MessageRecord): boolean {
  return (
    a.id === b.id &&
    a.receivedAt === b.receivedAt &&
    a.timestamp === b.timestamp &&
    a.localOrder === b.localOrder
  );
}

function insertMessageIdInReceiveOrder(
  orderedIds: string[],
  id: string,
  bucket: Record<string, MessageRecord>,
): string[] {
  const record = bucket[id];
  if (!record) return orderedIds;
  let lo = 0;
  let hi = orderedIds.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const other = bucket[orderedIds[mid]];
    if (!other || compareChatReceiveOrderLocalIdTie(record, other) > 0) lo = mid + 1;
    else hi = mid;
  }
  const next = orderedIds.slice();
  next.splice(lo, 0, id);
  return next;
}

function removeIdsFromOrderedMessageIds(
  orderedIds: string[],
  removedIds: readonly string[],
): string[] {
  if (removedIds.length === 0) return orderedIds;
  const removed = new Set(removedIds);
  const next = orderedIds.filter((id) => !removed.has(id));
  return next.length === orderedIds.length ? orderedIds : next;
}

function orderedMessageIdsAfterInPlaceUpdate(
  state: MessageStoreState,
  identityId: IdentityId,
  existing: MessageRecord,
  nextRecord: MessageRecord,
  nextBucket: Record<string, MessageRecord>,
): string[] {
  const prevOrdered = state.orderedMessageIds[identityId];
  if (
    messageReceiveOrderKeysEqual(existing, nextRecord) &&
    prevOrdered &&
    !orderedMessageIdsNeedRebuild(prevOrdered, nextBucket)
  ) {
    return prevOrdered;
  }
  const base = priorOrderedMessageIds(state, identityId, state.messages[identityId] ?? {});
  const without = base.filter((id) => id !== nextRecord.id);
  return insertMessageIdInReceiveOrder(without, nextRecord.id, nextBucket);
}

function mergeIdentityMessages(
  state: MessageStoreState,
  identityId: IdentityId,
  nextBucket: Record<string, MessageRecord>,
  nextOrderedIds: string[],
): MessageStoreState {
  const prevBucket = state.messages[identityId];
  const prevOrdered = state.orderedMessageIds[identityId];
  if (prevBucket === nextBucket && prevOrdered === nextOrderedIds) return state;
  return {
    messages: Object.assign({}, state.messages, { [identityId]: nextBucket }),
    orderedMessageIds: Object.assign({}, state.orderedMessageIds, { [identityId]: nextOrderedIds }),
  };
}

/** Hook helper: use store cache when valid; otherwise sort once in `useMemo` (not in a store selector). */
export function resolveOrderedMessageIdsForDisplay(
  bucket: Record<string, MessageRecord> | undefined,
  cached: string[] | undefined,
): readonly string[] {
  if (!bucket) return EMPTY_ORDERED_MESSAGE_IDS;
  if (Object.keys(bucket).length === 0) return EMPTY_ORDERED_MESSAGE_IDS;
  if (cached && !orderedMessageIdsNeedRebuild(cached, bucket)) return cached;
  return buildOrderedMessageIds(bucket);
}

export function isGroupChannelRecord(
  message: Pick<MessageRecord, 'channelIndex' | 'roomServerId' | 'to'>,
): boolean {
  return (
    message.channelIndex >= 0 &&
    message.roomServerId == null &&
    (message.to === 0 || isMeshtasticBroadcastNodeNum(message.to))
  );
}

/**
 * Live inserts (not DB hydration) were observed on the connected radio: attach its node number
 * and the channel identity for that slot so history follows the channel across radios.
 */
function stampLiveChannelIdentity(identityId: IdentityId, message: MessageRecord): MessageRecord {
  if (message.channelKey != null || message.radioNodeId != null) return message;
  const protocol = getIdentity(identityId)?.protocol.type;
  if (protocol !== 'meshtastic' && protocol !== 'meshcore') return message;
  const live = getLiveChannelKeys(protocol);
  if (!live) return message;
  const channelKey = isGroupChannelRecord(message) ? live.keyByIndex[message.channelIndex] : null;
  if (live.radioNodeId == null && !channelKey) return message;
  return {
    ...message,
    ...(live.radioNodeId != null ? { radioNodeId: live.radioNodeId } : {}),
    ...(channelKey ? { channelKey } : {}),
  };
}

/**
 * Live writers: a first sighting is stamped now, and after that the earliest receipt is kept, so
 * a re-delivery never moves a row down. A row loaded from SQLite without one (saved before
 * receipt times were kept) stays without, so a re-delivery of old history keeps its place too.
 */
function liveReceivedAt(
  existing: MessageRecord | undefined,
  incoming: MessageRecord,
): number | undefined {
  if (!existing) return incoming.receivedAt ?? nextChatReceivedAt();
  if (existing.receivedAt == null) return undefined;
  return earliestChatReceivedAt(existing.receivedAt, incoming.receivedAt);
}

/**
 * Bulk (SQLite) writers never stamp. A stored row without a receipt is old history and wins over a
 * live stamp from a re-delivery; otherwise the earliest receipt is kept.
 */
function storedReceivedAt(
  existing: MessageRecord | undefined,
  incoming: MessageRecord,
): number | undefined {
  if (incoming.receivedAt == null) return undefined;
  return earliestChatReceivedAt(existing?.receivedAt, incoming.receivedAt);
}

/**
 * A duplicate merge that rewrites a stored row (`receiptOf`), possibly under another id: the row
 * keeps its own receipt, or none when it was loaded without one, so a later copy never moves it.
 */
function movedReceivedAt(
  receiptOf: Pick<MessageRecord, 'receivedAt'>,
  existing: MessageRecord | undefined,
  incoming: MessageRecord,
): number | undefined {
  if (receiptOf.receivedAt == null) return undefined;
  return earliestChatReceivedAt(
    receiptOf.receivedAt,
    earliestChatReceivedAt(existing?.receivedAt, incoming.receivedAt),
  );
}

function withReceivedAt(message: MessageRecord, receivedAt: number | undefined): MessageRecord {
  return message.receivedAt === receivedAt ? message : { ...message, receivedAt };
}

/** A full-record replace keeps the channel identity the existing row already carried. */
function carryChannelIdentity(existing: MessageRecord, incoming: MessageRecord): MessageRecord {
  if (
    (incoming.channelKey != null || existing.channelKey == null) &&
    (incoming.radioNodeId != null || existing.radioNodeId == null)
  ) {
    return incoming;
  }
  return {
    ...incoming,
    channelKey: incoming.channelKey ?? existing.channelKey,
    radioNodeId: incoming.radioNodeId ?? existing.radioNodeId,
  };
}

/**
 * Live insert cap: Meshtastic matches the SQLite load setting (hard-capped at
 * MAX_IN_MEMORY_CHAT_MESSAGES); other protocols use the hard in-memory ceiling.
 */
function resolveLiveMessageCap(identityId: IdentityId): number {
  const protocol = getIdentity(identityId)?.protocol.type;
  if (protocol === 'meshtastic') {
    return Math.min(getMeshtasticMessageLoadLimit(), MAX_IN_MEMORY_CHAT_MESSAGES);
  }
  return MAX_IN_MEMORY_CHAT_MESSAGES;
}

/** Oldest receipt first, so the cap never drops a message that just arrived with an old clock. */
function compareMessageRecordsForTrim(a: MessageRecord, b: MessageRecord): number {
  return compareChatReceiveOrderLocalIdTie(a, b);
}

function isProtectedFromLiveTrim(message: MessageRecord): boolean {
  return message.status === 'sending';
}

/**
 * MeshCore keeps each logical channel's hydration floor, then surplus up to `cap`.
 * Other protocols drop the oldest rows down to `cap`.
 */
function trimIdentityBucketToNewest(
  byIdentity: Record<string, MessageRecord>,
  cap: number,
  protocol: string | undefined,
): { next: Record<string, MessageRecord>; evictedIds: string[] } {
  const values = Object.values(byIdentity);
  const size = values.length;
  if (size <= cap) return { next: byIdentity, evictedIds: [] };
  // MeshCore-only: SQL hydration floors are not the shared newest-N cap.
  if (protocol === 'meshcore') return trimMeshcoreIdentityBucket(byIdentity, values, cap);

  const protectedRows = values.filter(isProtectedFromLiveTrim);
  const evictable = values
    .filter((message) => !isProtectedFromLiveTrim(message))
    .sort(compareMessageRecordsForTrim);
  const evictCount = Math.min(evictable.length, Math.max(0, size - cap));
  if (evictCount === 0) return { next: byIdentity, evictedIds: [] };

  // Routine live insert is one over the cap: omit the oldest row that is not still sending.
  if (size === cap + 1 && evictCount === 1) {
    const oldest = evictable[0];
    if (!oldest) return { next: byIdentity, evictedIds: [] };
    return { next: omitRecordKey(byIdentity, oldest.id), evictedIds: [oldest.id] };
  }

  const evictedIds = evictable.slice(0, evictCount).map((m) => m.id);
  const evicted = new Set(evictedIds);
  const next: Record<string, MessageRecord> = {};
  for (const message of protectedRows) {
    if (!evicted.has(message.id)) next[message.id] = message;
  }
  for (const message of evictable.slice(evictCount)) next[message.id] = message;
  return { next, evictedIds };
}

/** Drop MeshCore rows that sit outside each channel floor and the surplus cap. */
function trimMeshcoreIdentityBucket(
  byIdentity: Record<string, MessageRecord>,
  values: MessageRecord[],
  cap: number,
): { next: Record<string, MessageRecord>; evictedIds: string[] } {
  const kept = trimMeshcoreMemoryWindow(
    values,
    (message) => ({
      timestamp: message.timestamp,
      receivedAt: message.receivedAt,
      localOrder: message.localOrder,
      channelIndex: message.channelIndex,
      to: message.to,
      roomServerId: message.roomServerId,
      status: message.status,
      trimId: message.id,
    }),
    cap,
  );
  if (kept.length === values.length) return { next: byIdentity, evictedIds: [] };
  const keepIds = new Set<string>();
  for (const message of kept) keepIds.add(message.id);
  const next: Record<string, MessageRecord> = {};
  const evictedIds: string[] = [];
  for (const message of values) {
    if (keepIds.has(message.id)) next[message.id] = message;
    else evictedIds.push(message.id);
  }
  return { next, evictedIds };
}

function cleanupEvictedLiveMessages(identityId: IdentityId, evictedIds: string[]): void {
  if (evictedIds.length === 0) return;
  const relay = useRelayCoverageStore.getState();
  for (const id of evictedIds) {
    relay.remove(identityId, id);
    clearHeardRepeatWindowIfMessage(identityId, id);
    emitMessageStoreEvent({ type: 'deleted', identityId, messageId: id });
  }
  removeMeshcoreDedupeIndexByMessageIds(identityId, evictedIds);
}

/** Insert or replace the full record when fields differ (no merge). Use upsertMessage for partial updates. */
export function addMessage(identityId: IdentityId, incoming: MessageRecord): void {
  let inserted = null as MessageRecord | null;
  let updatedRecord = null as MessageRecord | null;
  let evictedIds: string[] = [];
  useMessageStore.setState((s) => {
    const byIdentity = s.messages[identityId] ?? {};
    const existing = byIdentity[incoming.id];
    const message = withReceivedAt(
      existing
        ? carryChannelIdentity(existing, incoming)
        : stampLiveChannelIdentity(identityId, incoming),
      liveReceivedAt(existing, incoming),
    );
    if (existing === message || (existing && messageRecordFieldsEqual(existing, message))) {
      return s;
    }
    const grown = { ...byIdentity, [message.id]: message };
    if (!existing) {
      inserted = message;
      let nextOrdered = insertMessageIdInReceiveOrder(
        priorOrderedMessageIds(s, identityId, byIdentity),
        message.id,
        grown,
      );
      const trimmed = trimIdentityBucketToNewest(
        grown,
        resolveLiveMessageCap(identityId),
        getIdentity(identityId)?.protocol.type,
      );
      evictedIds = trimmed.evictedIds;
      nextOrdered = removeIdsFromOrderedMessageIds(nextOrdered, evictedIds);
      if (orderedMessageIdsNeedRebuild(nextOrdered, trimmed.next)) {
        nextOrdered = buildOrderedMessageIds(trimmed.next);
      }
      return mergeIdentityMessages(s, identityId, trimmed.next, nextOrdered);
    }
    const nextOrdered = orderedMessageIdsAfterInPlaceUpdate(
      s,
      identityId,
      existing,
      message,
      grown,
    );
    updatedRecord = message;
    return mergeIdentityMessages(s, identityId, grown, nextOrdered);
  });
  cleanupEvictedLiveMessages(identityId, evictedIds);
  if (inserted && useMessageStore.getState().messages[identityId]?.[inserted.id]) {
    emitMessageStoreEvent({ type: 'added', identityId, record: inserted });
  } else if (updatedRecord && useMessageStore.getState().messages[identityId]?.[updatedRecord.id]) {
    emitMessageStoreEvent({ type: 'updated', identityId, record: updatedRecord });
  }
}

/**
 * Replace-or-insert. Used by PacketRouter to dedupe outbound echo: when the
 * radio reports the just-sent packet with its real id, this overwrites the
 * optimistic row instead of creating a duplicate.
 *
 * `receiptOf`: the stored row a duplicate merge rewrites; the written row keeps that row's receipt
 * (or none) even when it lands under another id.
 */
export function upsertMessage(
  identityId: IdentityId,
  message: MessageRecord,
  receiptOf?: Pick<MessageRecord, 'receivedAt'>,
): void {
  let inserted = null as MessageRecord | null;
  let updatedRecord = null as MessageRecord | null;
  let evictedIds: string[] = [];
  useMessageStore.setState((s) => {
    const byIdentity = s.messages[identityId] ?? {};
    const existing = byIdentity[message.id];
    const merged = withReceivedAt(
      existing ? { ...existing, ...message } : stampLiveChannelIdentity(identityId, message),
      receiptOf ? movedReceivedAt(receiptOf, existing, message) : liveReceivedAt(existing, message),
    );
    if (existing?.localOrder != null) merged.localOrder = existing.localOrder;
    if (existing && merged.to === 0 && existing.to != null && existing.to !== 0) {
      merged.to = existing.to;
    }
    if (existing === merged || (existing && messageRecordFieldsEqual(existing, merged))) {
      return s;
    }
    const grown = { ...byIdentity, [message.id]: merged };
    if (!existing) {
      inserted = merged;
      let nextOrdered = insertMessageIdInReceiveOrder(
        priorOrderedMessageIds(s, identityId, byIdentity),
        message.id,
        grown,
      );
      const trimmed = trimIdentityBucketToNewest(
        grown,
        resolveLiveMessageCap(identityId),
        getIdentity(identityId)?.protocol.type,
      );
      evictedIds = trimmed.evictedIds;
      nextOrdered = removeIdsFromOrderedMessageIds(nextOrdered, evictedIds);
      if (orderedMessageIdsNeedRebuild(nextOrdered, trimmed.next)) {
        nextOrdered = buildOrderedMessageIds(trimmed.next);
      }
      return mergeIdentityMessages(s, identityId, trimmed.next, nextOrdered);
    }
    updatedRecord = merged;
    const nextOrdered = orderedMessageIdsAfterInPlaceUpdate(s, identityId, existing, merged, grown);
    return mergeIdentityMessages(s, identityId, grown, nextOrdered);
  });
  cleanupEvictedLiveMessages(identityId, evictedIds);
  if (inserted && useMessageStore.getState().messages[identityId]?.[inserted.id]) {
    emitMessageStoreEvent({ type: 'added', identityId, record: inserted });
  } else if (updatedRecord && useMessageStore.getState().messages[identityId]?.[updatedRecord.id]) {
    emitMessageStoreEvent({ type: 'updated', identityId, record: updatedRecord });
  }
}

/**
 * Record objects stored by the bulk (DB hydration) writers below. Consumers that must not treat
 * SQLite history as fresh inbound traffic (MECP alert/incident watcher) check this; the arrival
 * time of a bulk load relative to their mount is not reliable. Keyed by the stored object (not
 * id) so ids reused across identities/protocols never collide, and any later write that
 * replaces the record drops the mark.
 */
let bulkLoadedRecords = new WeakSet<MessageRecord>();

export function wasMessageBulkLoaded(message: MessageRecord): boolean {
  return bulkLoadedRecords.has(message);
}

/** @internal Test helper. */
export function resetBulkLoadedMessageIdsForTests(): void {
  bulkLoadedRecords = new WeakSet<MessageRecord>();
}

/** A DB row overwriting a live (not yet bulk-marked) record must not demote it to history. */
function markBulkLoaded(existing: MessageRecord | undefined, stored: MessageRecord): void {
  if (existing == null || bulkLoadedRecords.has(existing)) bulkLoadedRecords.add(stored);
}

/** Single setState merge for many messages (startup / DB hydration). */
export function upsertMessageRecordsForIdentity(
  identityId: IdentityId,
  records: MessageRecord[],
): void {
  if (records.length === 0) return;
  useMessageStore.setState((s) => {
    const prior = s.messages[identityId] ?? {};
    const byIdentity = { ...prior };
    let changed = false;
    for (const message of records) {
      const existing = byIdentity[message.id];
      const merged = existing
        ? { ...existing, ...message, receivedAt: storedReceivedAt(existing, message) }
        : message;
      if (existing?.localOrder != null) merged.localOrder = existing.localOrder;
      if (existing && merged.to === 0 && existing.to != null && existing.to !== 0) {
        merged.to = existing.to;
      }
      if (existing === merged || (existing && messageRecordFieldsEqual(existing, merged))) {
        continue;
      }
      markBulkLoaded(existing, merged);
      byIdentity[message.id] = merged;
      changed = true;
    }
    if (!changed) return s;
    return mergeIdentityMessages(s, identityId, byIdentity, buildOrderedMessageIds(byIdentity));
  });
}

/** Replace the full message bucket for an identity (post-delete DB reload). */
export function replaceMessageRecordsForIdentity(
  identityId: IdentityId,
  records: MessageRecord[],
): void {
  useMessageStore.setState((s) => {
    const byIdentity: Record<string, MessageRecord> = {};
    const priorBucket = s.messages[identityId];
    for (const message of records) {
      markBulkLoaded(priorBucket?.[message.id], message);
      byIdentity[message.id] = message;
    }
    const prior = s.messages[identityId];
    if (prior && Object.keys(prior).length === records.length) {
      let idsMatch = true;
      for (const message of records) {
        if (!prior[message.id]) {
          idsMatch = false;
          break;
        }
      }
      if (idsMatch) {
        let identical = true;
        for (const message of records) {
          if (!messageRecordFieldsEqual(prior[message.id], message)) {
            identical = false;
            break;
          }
        }
        if (identical) return s;
      }
    }
    return mergeIdentityMessages(s, identityId, byIdentity, buildOrderedMessageIds(byIdentity));
  });
}

/**
 * Union DB snapshot into the in-memory bucket without dropping live rows that are
 * not yet persisted (connect-time race with fire-and-forget SQLite writes).
 * DB rows win on id collision when fields differ.
 */
export function mergeMessageRecordsFromDbForIdentity(
  identityId: IdentityId,
  records: MessageRecord[],
): void {
  useMessageStore.setState((s) => {
    const prior = s.messages[identityId] ?? {};
    const byIdentity: Record<string, MessageRecord> = { ...prior };
    let changed = false;
    for (const message of records) {
      const existing = byIdentity[message.id];
      if (!existing) {
        markBulkLoaded(undefined, message);
        byIdentity[message.id] = message;
        changed = true;
        continue;
      }
      const stored = withReceivedAt(message, storedReceivedAt(existing, message));
      if (!messageRecordFieldsEqual(existing, stored)) {
        markBulkLoaded(existing, stored);
        byIdentity[message.id] = stored;
        changed = true;
      }
    }
    if (!changed) return s;
    return mergeIdentityMessages(s, identityId, byIdentity, buildOrderedMessageIds(byIdentity));
  });
}

/** Remove all store messages matching a cleared SQLite channel index. */
export function pruneMessageRecordsForIdentityByChannel(
  identityId: IdentityId,
  channel: number,
): void {
  useMessageStore.setState((s) => {
    const byIdentity = s.messages[identityId];
    if (!byIdentity) return s;
    const next: Record<string, MessageRecord> = {};
    let removed = false;
    for (const [id, message] of Object.entries(byIdentity)) {
      if (message.channelIndex === channel) {
        removed = true;
        continue;
      }
      next[id] = message;
    }
    if (!removed) return s;
    const prevOrdered = s.orderedMessageIds[identityId];
    const nextOrdered =
      prevOrdered && !orderedMessageIdsNeedRebuild(prevOrdered, next)
        ? removeIdsFromOrderedMessageIds(
            prevOrdered,
            Object.keys(byIdentity).filter((id) => !Object.hasOwn(next, id)),
          )
        : buildOrderedMessageIds(next);
    return mergeIdentityMessages(s, identityId, next, nextOrdered);
  });
}

/**
 * Re-key a message (used when the optimistic provisional id is replaced by the
 * SDK-assigned packetId on send completion).
 *
 * When `toId` already holds a Completes (`acked`) row, keep that row and drop
 * `fromId` instead of overwriting — Reticulum retries must not turn an unrelated
 * delivered bubble into ⏳ via hash collision / rename races.
 */
export function renameMessageId(identityId: IdentityId, fromId: string, toId: string): void {
  const before = useMessageStore.getState().messages[identityId];
  const fromExisting = before?.[fromId];
  const dropOntoAckedCompletes =
    fromId !== toId && fromExisting != null && before?.[toId]?.status === 'acked';

  useMessageStore.setState((s) => {
    const byIdentity = s.messages[identityId];
    const existing = byIdentity?.[fromId];
    if (!existing) return s;
    if (fromId === toId) {
      const updated = { ...existing, id: toId };
      if (messageRecordFieldsEqual(existing, updated)) return s;
      const nextBucket = { ...byIdentity, [toId]: updated };
      return mergeIdentityMessages(
        s,
        identityId,
        nextBucket,
        orderedMessageIdsAfterInPlaceUpdate(s, identityId, existing, updated, nextBucket),
      );
    }
    const rest = omitRecordKey(byIdentity, fromId);
    const target = byIdentity[toId];
    if (target?.status === 'acked') {
      // Keep Completes text/status, but carry forward local attachment metadata from the
      // optimistic row (voice memos cache Ogg before the LXMF hash is known).
      const merged: MessageRecord = {
        ...target,
        // Both rows are this message; it keeps its first receipt (old history keeps none).
        receivedAt:
          target.receivedAt == null
            ? undefined
            : earliestChatReceivedAt(target.receivedAt, existing.receivedAt),
        ...(existing.reticulumAttachmentPath && !target.reticulumAttachmentPath
          ? {
              reticulumAttachmentPath: existing.reticulumAttachmentPath,
              reticulumAttachmentKind:
                existing.reticulumAttachmentKind ?? target.reticulumAttachmentKind,
            }
          : {}),
        ...(existing.reticulumAttachments?.length && !target.reticulumAttachments?.length
          ? { reticulumAttachments: existing.reticulumAttachments }
          : {}),
        ...(existing.reticulumAudioMode != null && target.reticulumAudioMode == null
          ? { reticulumAudioMode: existing.reticulumAudioMode }
          : {}),
        ...(existing.reticulumAudioDurationSec != null && target.reticulumAudioDurationSec == null
          ? { reticulumAudioDurationSec: existing.reticulumAudioDurationSec }
          : {}),
      };
      if (messageRecordFieldsEqual(target, merged)) {
        const prevOrdered = s.orderedMessageIds[identityId];
        const nextOrdered =
          prevOrdered && !orderedMessageIdsNeedRebuild(prevOrdered, byIdentity)
            ? removeIdsFromOrderedMessageIds(prevOrdered, [fromId])
            : buildOrderedMessageIds(rest);
        return mergeIdentityMessages(s, identityId, rest, nextOrdered);
      }
      const nextBucket = { ...rest, [toId]: merged };
      const withoutFrom = removeIdsFromOrderedMessageIds(
        priorOrderedMessageIds(s, identityId, byIdentity),
        [fromId],
      );
      const withoutTo = withoutFrom.filter((id) => id !== toId);
      const nextOrdered = insertMessageIdInReceiveOrder(withoutTo, toId, nextBucket);
      return mergeIdentityMessages(s, identityId, nextBucket, nextOrdered);
    }
    const renamed = { ...existing, id: toId };
    const nextBucket = { ...rest, [toId]: renamed };
    const baseOrdered = removeIdsFromOrderedMessageIds(
      priorOrderedMessageIds(s, identityId, byIdentity),
      [fromId],
    );
    const nextOrdered = insertMessageIdInReceiveOrder(baseOrdered, toId, nextBucket);
    return mergeIdentityMessages(s, identityId, nextBucket, nextOrdered);
  });

  // Keep in-memory relay coverage keyed to the same bubble id ChatPanel looks up.
  // When dropping onto an already-acked Completes target, discard `fromId` coverage only —
  // do not merge/rename onto the delivered bubble (hash-collision retries).
  if (fromId === toId || fromExisting == null) return;
  emitMessageStoreEvent({
    type: 'renamed',
    identityId,
    fromId,
    toId,
    ...(dropOntoAckedCompletes ? { droppedIntoAcked: true } : {}),
  });
  if (dropOntoAckedCompletes) {
    useRelayCoverageStore.getState().remove(identityId, fromId);
    useReachCheckStore.getState().remove(reachCheckKey(identityId, fromId));
    clearHeardRepeatWindowIfMessage(identityId, fromId);
    return;
  }
  useRelayCoverageStore.getState().renameMessage(identityId, fromId, toId);
  useReachCheckStore.getState().renameMessage(identityId, fromId, toId);
  renameHeardRepeatWindowMessageId(identityId, fromId, toId);
}

/**
 * Store id for a just-sent message: `preferredId` when free, otherwise a unique
 * `preferredId-<n>` suffix.
 *
 * MeshCom reuses its firmware packet id as the store id, but `firmwareMsgSeq` restarts at 1 on
 * every connection and wraps at 1000; hydration restores earlier sessions under those same
 * numeric ids. Renaming straight onto an occupied id would hit {@link renameMessageId}'s
 * acked-target path, which keeps the occupant's text and silently drops the new bubble.
 */
export function claimOutboundMessageId(
  identityId: IdentityId,
  preferredId: string,
  message: Pick<MessageRecord, 'from' | 'payload' | 'timestamp'>,
): string {
  const bucket = useMessageStore.getState().messages[identityId];
  const occupant = bucket?.[preferredId];
  if (
    !occupant ||
    (occupant.from === message.from &&
      occupant.payload === message.payload &&
      occupant.timestamp === message.timestamp)
  ) {
    return preferredId;
  }
  // At most `taken.size` ids exist, so probing `size + 1` distinct suffixes always finds one.
  const taken = new Set(Object.keys(bucket ?? {}));
  for (let n = 2; n <= taken.size + 2; n++) {
    const candidate = `${preferredId}-${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${preferredId}-${taken.size + 2}`;
}

export function updateMessageStatus(
  identityId: IdentityId,
  messageId: string,
  status: MessageStatus,
  error?: string,
): void {
  let updatedRecord = null as MessageRecord | null;
  useMessageStore.setState((s) => {
    const byIdentity = s.messages[identityId];
    const existing = byIdentity?.[messageId];
    if (!existing) return s;
    // Completes must not regress to in-flight (retry / echo races).
    if (existing.status === 'acked' && status === 'sending') return s;
    const updated: MessageRecord = { ...existing, status };
    if (error !== undefined) {
      updated.error = error;
    } else if (status === 'acked') {
      updated.error = undefined;
    }
    if (messageRecordFieldsEqual(existing, updated)) return s;
    updatedRecord = updated;
    const nextBucket = { ...byIdentity, [messageId]: updated };
    return mergeIdentityMessages(
      s,
      identityId,
      nextBucket,
      orderedMessageIdsAfterInPlaceUpdate(s, identityId, existing, updated, nextBucket),
    );
  });
  if (updatedRecord) emitMessageStoreEvent({ type: 'updated', identityId, record: updatedRecord });
  // A reach check of a failed send has nothing to wait for. Ending it here, rather than in the
  // chat row, stops its polling even when the row is not mounted.
  if (status === 'failed') {
    const key = reachCheckKey(identityId, messageId);
    const reach = useReachCheckStore.getState();
    if (Object.hasOwn(reach.entries, key)) reach.remove(key);
  }
}

export function updateMessageMqttStatus(
  identityId: IdentityId,
  messageId: string,
  mqttStatus: MessageStatus,
): void {
  let updatedRecord = null as MessageRecord | null;
  useMessageStore.setState((s) => {
    const byIdentity = s.messages[identityId];
    const existing = byIdentity?.[messageId];
    if (!existing) return s;
    const updated = { ...existing, mqttStatus };
    if (messageRecordFieldsEqual(existing, updated)) return s;
    updatedRecord = updated;
    const nextBucket = { ...byIdentity, [messageId]: updated };
    return mergeIdentityMessages(
      s,
      identityId,
      nextBucket,
      orderedMessageIdsAfterInPlaceUpdate(s, identityId, existing, updated, nextBucket),
    );
  });
  if (updatedRecord) emitMessageStoreEvent({ type: 'updated', identityId, record: updatedRecord });
}

export function updateMeshtasticDeliveryMeta(
  identityId: IdentityId,
  messageId: string,
  patch: {
    ackProofStatus?: MeshtasticAckProofStatus;
    sfppPhase?: MeshtasticSfppPhase;
  },
): void {
  let updatedRecord = null as MessageRecord | null;
  useMessageStore.setState((s) => {
    const byIdentity = s.messages[identityId];
    const existing = byIdentity?.[messageId];
    if (!existing) return s;
    const updated: MessageRecord = { ...existing };
    if (patch.ackProofStatus !== undefined) {
      // A later absent/unknown must not erase a verified receipt; new valid/invalid/no_key still apply.
      const prev = existing.ackProofStatus;
      const next = patch.ackProofStatus;
      if (prev === 'valid' && (next === 'absent' || next === 'unknown')) {
        // keep prev
      } else {
        updated.ackProofStatus = next;
      }
    }
    if (patch.sfppPhase !== undefined) updated.sfppPhase = patch.sfppPhase;
    if (messageRecordFieldsEqual(existing, updated)) return s;
    updatedRecord = updated;
    const nextBucket = { ...byIdentity, [messageId]: updated };
    return mergeIdentityMessages(
      s,
      identityId,
      nextBucket,
      orderedMessageIdsAfterInPlaceUpdate(s, identityId, existing, updated, nextBucket),
    );
  });
  if (updatedRecord) emitMessageStoreEvent({ type: 'updated', identityId, record: updatedRecord });
}

export function deleteMessage(identityId: IdentityId, messageId: string): void {
  let deleted = false;
  useMessageStore.setState((s) => {
    const byIdentity = s.messages[identityId];
    if (!byIdentity?.[messageId]) return s;
    deleted = true;
    const nextBucket = omitRecordKey(byIdentity, messageId);
    const prevOrdered = s.orderedMessageIds[identityId];
    const nextOrdered =
      prevOrdered && !orderedMessageIdsNeedRebuild(prevOrdered, byIdentity)
        ? removeIdsFromOrderedMessageIds(prevOrdered, [messageId])
        : buildOrderedMessageIds(nextBucket);
    return mergeIdentityMessages(s, identityId, nextBucket, nextOrdered);
  });
  if (deleted) emitMessageStoreEvent({ type: 'deleted', identityId, messageId });
}

/** Rewrite sender, recipient, and recording-radio ids after a node number change; message ids stay stable. */
export function remapMessageNodeId(
  identityId: IdentityId,
  fromNodeId: number,
  toNodeId: number,
): void {
  useMessageStore.setState((s) => {
    const byIdentity = s.messages[identityId];
    if (!byIdentity || fromNodeId === toNodeId) return s;
    let next: Record<string, MessageRecord> | null = null;
    for (const [id, message] of Object.entries(byIdentity)) {
      if (
        message.from !== fromNodeId &&
        message.to !== fromNodeId &&
        message.radioNodeId !== fromNodeId
      ) {
        continue;
      }
      next ??= { ...byIdentity };
      next[id] = {
        ...message,
        from: message.from === fromNodeId ? toNodeId : message.from,
        to: message.to === fromNodeId ? toNodeId : message.to,
        ...(message.radioNodeId === fromNodeId ? { radioNodeId: toNodeId } : {}),
      };
    }
    if (!next) return s;
    const prevOrdered = s.orderedMessageIds[identityId];
    const nextOrdered =
      prevOrdered && !orderedMessageIdsNeedRebuild(prevOrdered, byIdentity)
        ? prevOrdered
        : buildOrderedMessageIds(next);
    return mergeIdentityMessages(s, identityId, next, nextOrdered);
  });
}

export function clearMessageIdentity(identityId: IdentityId): void {
  const removedIds = Object.keys(useMessageStore.getState().messages[identityId] ?? {});
  clearMeshcoreDedupeIndex(identityId);
  useMessageStore.setState((s) => ({
    messages: omitRecordKey(s.messages, identityId),
    orderedMessageIds: omitRecordKey(s.orderedMessageIds, identityId),
  }));
  for (const messageId of removedIds) {
    emitMessageStoreEvent({ type: 'deleted', identityId, messageId });
  }
}
