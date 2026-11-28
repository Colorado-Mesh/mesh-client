import type { MeshProtocol } from '@/shared/meshProtocol';

import { chatReceivedAtMs, compareChatReceiveOrder } from './chatReceiveOrder';
import type { GlobalMessageSearchHit, PendingMessageFocus } from './globalMessageSearchTypes';

export type { GlobalMessageSearchHit, PendingMessageFocus } from './globalMessageSearchTypes';

/** Cap per protocol so a single query stays responsive. */
export const GLOBAL_MESSAGE_SEARCH_LIMIT = 50;

export type GlobalMessageSearchProtocolFilter = MeshProtocol | 'all';

export type GlobalMessageSearchDirection = 'all' | 'inbound' | 'outbound';

export interface GlobalMessageSearchFilters {
  protocol: GlobalMessageSearchProtocolFilter;
  /** Empty = all conversations. Channel index as string, or `dm:<peerId>`. */
  conversation?: string;
  senderQuery?: string;
  /** Inclusive start (ms). */
  fromTs?: number;
  /** Inclusive end (ms). */
  toTs?: number;
  direction?: GlobalMessageSearchDirection;
  /**
   * Own LoRa node ids keyed by protocol. Meshtastic and MeshCore must stay separate so an id
   * owned on one protocol cannot skew DM peer / direction classification on the other.
   */
  ownNodeIdsByProtocol?: Partial<
    Record<'meshtastic' | 'meshcore' | 'meshcom', ReadonlySet<number>>
  >;
  /** Own Reticulum destination hashes (lowercase hex) for direction filtering. */
  ownReticulumHashes?: ReadonlySet<string>;
}

export interface MeshtasticSearchRow {
  id?: number;
  sender_id?: number;
  sender_name?: string | null;
  payload?: string;
  channel?: number;
  timestamp?: number;
  received_at?: number | null;
  to_node?: number | null;
  to?: number | null;
  packetId?: number | null;
  packet_id?: number | null;
}

export interface MeshcoreSearchRow {
  id?: number;
  sender_id?: number;
  sender_name?: string | null;
  payload?: string;
  channel_idx?: number;
  timestamp?: number;
  received_at?: number | null;
  to_node?: number | null;
}

export interface ReticulumSearchRow {
  id?: number;
  sender_id?: string | null;
  sender_name?: string | null;
  payload?: string;
  timestamp?: number;
  received_at?: number | null;
  to_hash?: string | null;
  message_hash?: string | null;
}

/** The saved arrival time, when the row has one. */
function arrivalOf(row: { received_at?: number | null }): { receivedAt?: number } {
  const receivedAt = asNumber(row.received_at);
  return receivedAt != null ? { receivedAt } : {};
}

function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function asString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return String(value);
  }
  return '';
}

/** DM counterparty: `to` only when we sent the row; otherwise the sender is the peer. */
function resolveLoRaDmPeer(
  senderId: number | null,
  toNode: number | null,
  ownNodeIds?: ReadonlySet<number>,
): number | null {
  if (senderId != null && ownNodeIds?.has(senderId >>> 0)) return toNode;
  return senderId;
}

export function normalizeMeshtasticSearchRow(
  row: MeshtasticSearchRow,
  ownNodeIds?: ReadonlySet<number>,
): GlobalMessageSearchHit {
  const to = asNumber(row.to_node ?? row.to);
  const senderId = asNumber(row.sender_id);
  const channel = asNumber(row.channel) ?? 0;
  const isDm = to != null && to !== 0xffffffff && to !== 0;
  return {
    protocol: 'meshtastic',
    dbId: asNumber(row.id),
    timestamp: asNumber(row.timestamp) ?? 0,
    ...arrivalOf(row),
    senderId,
    senderName: asString(row.sender_name),
    payload: asString(row.payload),
    channel: isDm ? null : channel,
    dmPeer: isDm ? resolveLoRaDmPeer(senderId, to, ownNodeIds) : null,
    toNode: isDm ? to : null,
    reticulumPeerHash: null,
    reticulumMessageHash: null,
    packetId: asNumber(row.packetId ?? row.packet_id),
  };
}

export function normalizeMeshcoreSearchRow(
  row: MeshcoreSearchRow,
  ownNodeIds?: ReadonlySet<number>,
): GlobalMessageSearchHit {
  const channelIdx = asNumber(row.channel_idx) ?? 0;
  const to = asNumber(row.to_node);
  const senderId = asNumber(row.sender_id);
  const isDm = channelIdx === -1;
  return {
    protocol: 'meshcore',
    dbId: asNumber(row.id),
    timestamp: asNumber(row.timestamp) ?? 0,
    ...arrivalOf(row),
    senderId,
    senderName: asString(row.sender_name),
    payload: asString(row.payload),
    channel: isDm ? null : channelIdx,
    dmPeer: isDm ? resolveLoRaDmPeer(senderId, to, ownNodeIds) : null,
    toNode: isDm ? to : null,
    reticulumPeerHash: null,
    reticulumMessageHash: null,
    packetId: null,
  };
}

export function normalizeReticulumSearchRow(
  row: ReticulumSearchRow,
  ownReticulumHashes?: ReadonlySet<string>,
): GlobalMessageSearchHit {
  const senderHash = asString(row.sender_id).toLowerCase() || null;
  const toHash = asString(row.to_hash).toLowerCase() || null;
  const fromIsOwn = senderHash != null && ownReticulumHashes?.has(senderHash) === true;
  return {
    protocol: 'reticulum',
    dbId: asNumber(row.id),
    timestamp: asNumber(row.timestamp) ?? 0,
    ...arrivalOf(row),
    senderId: null,
    senderName: asString(row.sender_name),
    payload: asString(row.payload),
    channel: null,
    dmPeer: null,
    reticulumPeerHash: (fromIsOwn ? toHash : senderHash) ?? toHash,
    reticulumSenderHash: senderHash,
    reticulumMessageHash: asString(row.message_hash).toLowerCase() || null,
    packetId: null,
  };
}

function matchesSender(hit: GlobalMessageSearchHit, senderQuery: string | undefined): boolean {
  const q = senderQuery?.trim().toLowerCase();
  if (!q) return true;
  if (hit.senderName.toLowerCase().includes(q)) return true;
  if (hit.senderId != null && String(hit.senderId).includes(q)) return true;
  // Wire from-hash (not conversation peer — outbound peer is the destination).
  if (hit.reticulumSenderHash?.includes(q)) return true;
  return false;
}

function matchesConversation(
  hit: GlobalMessageSearchHit,
  conversation: string | undefined,
): boolean {
  const c = conversation?.trim();
  if (!c) return true;
  if (c.startsWith('dm:')) {
    const peer = c.slice(3);
    if (hit.dmPeer != null && String(hit.dmPeer) === peer) return true;
    if (hit.reticulumPeerHash && hit.reticulumPeerHash === peer.toLowerCase()) return true;
    return false;
  }
  const channel = Number(c);
  return hit.channel != null && hit.channel === channel;
}

function matchesDirection(
  hit: GlobalMessageSearchHit,
  filters: GlobalMessageSearchFilters,
): boolean {
  const direction = filters.direction ?? 'all';
  if (direction === 'all') return true;
  if (hit.protocol === 'reticulum') {
    const own = filters.ownReticulumHashes;
    // Without own hashes we cannot classify — exclude from directional results.
    if (!own || own.size === 0) return false;
    // Direction uses the wire from-hash, not the conversation peer (which is to_hash when we sent).
    const sender = hit.reticulumSenderHash ?? hit.reticulumPeerHash;
    const fromIsOwn = sender != null && own.has(sender);
    if (direction === 'outbound') return fromIsOwn;
    return !fromIsOwn;
  }
  // Remaining protocols are LoRa (meshtastic | meshcore); use that protocol's own set only.
  const own = filters.ownNodeIdsByProtocol?.[hit.protocol];
  // Protocol-scoped own set only — missing/empty means we cannot classify this hit.
  if (!own || own.size === 0) return false;
  const fromOwn = hit.senderId != null && own.has(hit.senderId >>> 0);
  if (direction === 'outbound') return fromOwn;
  return !fromOwn;
}

export function filterGlobalMessageSearchHits(
  hits: readonly GlobalMessageSearchHit[],
  filters: GlobalMessageSearchFilters,
): GlobalMessageSearchHit[] {
  const fromTs = filters.fromTs;
  const toTs = filters.toTs;
  return hits.filter((hit) => {
    if (filters.protocol !== 'all' && hit.protocol !== filters.protocol) return false;
    // Dates mean the day a message arrived here, like the day separators in Chat.
    const arrivedAt = chatReceivedAtMs(hit);
    if (fromTs != null && arrivedAt < fromTs) return false;
    if (toTs != null && arrivedAt > toTs) return false;
    if (!matchesSender(hit, filters.senderQuery)) return false;
    if (!matchesConversation(hit, filters.conversation)) return false;
    if (!matchesDirection(hit, filters)) return false;
    return true;
  });
}

export interface GlobalMessageSearchApi {
  searchMessages: (identityId: string, query: string, limit?: number) => Promise<unknown[]>;
  searchMeshcoreMessages: (identityId: string, query: string, limit?: number) => Promise<unknown[]>;
  searchReticulumMessages: (
    identityId: string,
    query: string,
    limit?: number,
  ) => Promise<unknown[]>;
}

/**
 * Run FTS across enabled protocols and return filtered hits, newest arrival first.
 */
export async function runGlobalMessageSearch(opts: {
  query: string;
  filters: GlobalMessageSearchFilters;
  api: GlobalMessageSearchApi;
  meshtasticIdentityId?: string | null;
  meshcoreIdentityId?: string | null;
  reticulumIdentityId?: string | null;
  enabledProtocols: readonly MeshProtocol[];
  limitPerProtocol?: number;
}): Promise<GlobalMessageSearchHit[]> {
  const q = opts.query.trim();
  if (!q) return [];
  const limit = opts.limitPerProtocol ?? GLOBAL_MESSAGE_SEARCH_LIMIT;
  const want = (p: MeshProtocol) =>
    opts.enabledProtocols.includes(p) &&
    (opts.filters.protocol === 'all' || opts.filters.protocol === p);

  const tasks: Promise<GlobalMessageSearchHit[]>[] = [];
  if (want('meshtastic') && opts.meshtasticIdentityId) {
    const own = opts.filters.ownNodeIdsByProtocol?.meshtastic;
    tasks.push(
      opts.api
        .searchMessages(opts.meshtasticIdentityId, q, limit)
        .then((rows) =>
          (rows as MeshtasticSearchRow[]).map((row) => normalizeMeshtasticSearchRow(row, own)),
        ),
    );
  }
  if (want('meshcore') && opts.meshcoreIdentityId) {
    const own = opts.filters.ownNodeIdsByProtocol?.meshcore;
    tasks.push(
      opts.api
        .searchMeshcoreMessages(opts.meshcoreIdentityId, q, limit)
        .then((rows) =>
          (rows as MeshcoreSearchRow[]).map((row) => normalizeMeshcoreSearchRow(row, own)),
        ),
    );
  }
  if (want('reticulum') && opts.reticulumIdentityId) {
    const ownHashes = opts.filters.ownReticulumHashes;
    tasks.push(
      opts.api
        .searchReticulumMessages(opts.reticulumIdentityId, q, limit)
        .then((rows) =>
          (rows as ReticulumSearchRow[]).map((row) => normalizeReticulumSearchRow(row, ownHashes)),
        ),
    );
  }

  const nested = await Promise.all(tasks);
  const merged = nested.flat();
  const filtered = filterGlobalMessageSearchHits(merged, opts.filters);
  filtered.sort((a, b) => compareChatReceiveOrder(b, a));
  return filtered.slice(0, limit * 3);
}

/** Prepend nothing: append the focus row only when the thread does not already contain it. */
export function withFocusRowLoaded<
  T extends {
    id?: number;
    timestamp: number;
    packetId?: number;
    reticulum_message_hash?: string;
  },
>(messages: readonly T[], focus: PendingMessageFocus | null | undefined): readonly T[] {
  if (!focus?.focusRow) return messages;
  if (findMessageIndexForFocus(messages, focus) >= 0) return messages;
  return [...messages, focus.focusRow as unknown as T];
}

export function findMessageIndexForFocus(
  messages: readonly {
    id?: number;
    timestamp: number;
    packetId?: number;
    reticulum_message_hash?: string;
  }[],
  focus: PendingMessageFocus,
): number {
  if (focus.reticulumMessageHash) {
    const target = focus.reticulumMessageHash.toLowerCase();
    for (let i = 0; i < messages.length; i++) {
      if (messages[i].reticulum_message_hash?.toLowerCase() === target) return i;
    }
  }
  if (focus.packetId != null) {
    for (let i = 0; i < messages.length; i++) {
      if (messages[i].packetId === focus.packetId) return i;
    }
  }
  if (focus.dbId != null) {
    for (let i = 0; i < messages.length; i++) {
      if (messages[i].id === focus.dbId) return i;
    }
  }
  const hasStableId =
    Boolean(focus.reticulumMessageHash) || focus.packetId != null || focus.dbId != null;
  if (!hasStableId) {
    for (let i = 0; i < messages.length; i++) {
      if (messages[i].timestamp === focus.timestamp) return i;
    }
  }
  return -1;
}

/** Ctrl/Cmd+Shift+F — global message search (not the launcher). */
