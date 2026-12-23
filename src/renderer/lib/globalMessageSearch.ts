import type { MeshBeaconMessageMeta } from '@/shared/meshBeaconMessage';
import { parseMeshBeaconMessageMeta } from '@/shared/meshBeaconMessage';
import type { MeshProtocol } from '@/shared/meshProtocol';

import { useMeshBeaconStore } from '../stores/meshBeaconStore';
import { chatReceivedAtMs, compareChatReceiveOrder } from './chatReceiveOrder';
import type { GlobalMessageSearchHit, PendingMessageFocus } from './globalMessageSearchTypes';
import { registerMeshcomCallsign } from './meshcom/meshcomCallRegistry';
import {
  callsignToNodeId,
  isMeshcomLegacyBroadcastPlaceholder,
  normalizeMeshcomCallsign,
} from './meshcom/meshcomCallsign';
import { isMeshcomGroupDest, resolveMeshcomDestination } from './meshcom/meshcomChannel';
import { isMeshBeaconHiddenInChannel } from './meshtastic/meshBeaconChannelView';
import {
  getMeshBeaconOwnNodeFingerprint,
  ownNodeMeshBeaconTextMeta,
} from './meshtastic/meshBeaconOwnNode';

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
  mesh_beacon?: unknown;
  channel_key?: string | null;
  status?: string | null;
  mqtt_status?: string | null;
  received_via?: string | null;
  local_outbound?: number | boolean | null;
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

export interface MeshcomSearchRow {
  id?: number;
  msg_id?: string | null;
  from_call?: string | null;
  sender_name?: string | null;
  sender_id?: number | null;
  to_call_or_group?: string | null;
  to_node?: number | null;
  text?: string | null;
  payload?: string | null;
  channel_idx?: number | null;
  timestamp?: number | null;
  received_at?: number | null;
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
  const meshBeacon = parseMeshBeaconMessageMeta(row.mesh_beacon);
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
    ...(meshBeacon ? { meshBeacon } : {}),
    ...(typeof row.channel_key === 'string' ? { channelKey: row.channel_key } : {}),
    ...(typeof row.status === 'string' ? { status: row.status } : {}),
    ...(typeof row.mqtt_status === 'string' ? { mqttStatus: row.mqtt_status } : {}),
    ...(typeof row.received_via === 'string' ? { receivedVia: row.received_via } : {}),
    ...(row.local_outbound === 1 || row.local_outbound === true ? { localOutbound: true } : {}),
  };
}

/** True when a Meshtastic search hit is a beacon from a channel with beacons hidden. */
export function isHiddenMeshBeaconSearchHit(hit: GlobalMessageSearchHit): boolean {
  if (hit.protocol !== 'meshtastic' || hit.channel == null) return false;
  const hidden = useMeshBeaconStore.getState().hiddenChannels;
  if (hidden.size === 0) return false;
  const base = { channel: hit.channel, channelKey: hit.channelKey };
  if (hit.meshBeacon)
    return isMeshBeaconHiddenInChannel({ ...base, meshBeacon: hit.meshBeacon }, hidden);
  if (hit.senderId == null) return false;
  const fingerprint = getMeshBeaconOwnNodeFingerprint(
    useMeshBeaconStore.getState().fingerprints,
    hit.senderId,
  );
  if (!fingerprint) return false;
  const meta: MeshBeaconMessageMeta | null = ownNodeMeshBeaconTextMeta(
    {
      sender_id: hit.senderId,
      to: hit.toNode ?? undefined,
      channel: hit.channel,
      payload: hit.payload,
      status: hit.status as never,
      mqttStatus: hit.mqttStatus as never,
      receivedVia: hit.receivedVia as never,
      localOutbound: hit.localOutbound,
      meshBeacon: undefined,
    },
    fingerprint,
  );
  return meta != null && isMeshBeaconHiddenInChannel({ ...base, meshBeacon: meta }, hidden);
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

function resolveMeshcomRowDest(
  toCallOrGroup: string,
  channelIdx: number | null,
  explicitToNode: number | null,
): { isDm: boolean; channel: number | null; toNode: number | null } {
  const raw = toCallOrGroup.trim().replace(/^#/, '');
  if (!raw) {
    if (channelIdx === -1) {
      return {
        isDm: true,
        channel: null,
        toNode: explicitToNode != null && explicitToNode > 0 ? explicitToNode : null,
      };
    }
    return { isDm: false, channel: channelIdx ?? 0, toNode: null };
  }
  if (raw === '*' || isMeshcomLegacyBroadcastPlaceholder(raw)) {
    return { isDm: false, channel: channelIdx ?? 0, toNode: null };
  }
  if (isMeshcomGroupDest(raw)) {
    const groupId = Number.parseInt(raw, 10);
    return {
      isDm: false,
      channel: channelIdx != null && channelIdx > 0 ? channelIdx : groupId,
      toNode: null,
    };
  }
  const dest = resolveMeshcomDestination(raw);
  if (dest.channelIndex !== -1 || dest.toNodeId <= 0) {
    return { isDm: false, channel: channelIdx ?? dest.channelIndex, toNode: null };
  }
  if (channelIdx != null && channelIdx >= 0) {
    return { isDm: false, channel: channelIdx, toNode: null };
  }
  const peerCall = normalizeMeshcomCallsign(raw);
  if (peerCall && !isMeshcomLegacyBroadcastPlaceholder(peerCall) && !isMeshcomGroupDest(peerCall)) {
    registerMeshcomCallsign(peerCall);
  }
  return { isDm: true, channel: null, toNode: dest.toNodeId };
}

export function normalizeMeshcomSearchRow(
  row: MeshcomSearchRow,
  ownNodeIds?: ReadonlySet<number>,
): GlobalMessageSearchHit {
  const fromCall = asString(row.from_call ?? row.sender_name).trim();
  if (fromCall && !isMeshcomLegacyBroadcastPlaceholder(fromCall)) {
    registerMeshcomCallsign(fromCall);
  }
  const senderId = asNumber(row.sender_id) ?? (fromCall ? callsignToNodeId(fromCall) : null);
  const channelIdx = asNumber(row.channel_idx);
  const { isDm, channel, toNode } = resolveMeshcomRowDest(
    asString(row.to_call_or_group),
    channelIdx,
    asNumber(row.to_node),
  );
  return {
    protocol: 'meshcom',
    dbId: asNumber(row.id),
    timestamp: asNumber(row.timestamp) ?? 0,
    ...arrivalOf(row),
    senderId,
    senderName: fromCall,
    payload: asString(row.text ?? row.payload),
    channel,
    dmPeer: isDm ? resolveLoRaDmPeer(senderId, toNode, ownNodeIds) : null,
    toNode: isDm ? toNode : null,
    reticulumPeerHash: null,
    reticulumMessageHash: null,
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
  searchMessages: (
    identityId: string,
    query: string,
    limit?: number,
    offset?: number,
  ) => Promise<unknown[]>;
  searchMeshcoreMessages: (
    identityId: string,
    query: string,
    limit?: number,
    offset?: number,
  ) => Promise<unknown[]>;
  searchReticulumMessages: (
    identityId: string,
    query: string,
    limit?: number,
    offset?: number,
  ) => Promise<unknown[]>;
  searchMeshcomMessages?: (
    identityId: string,
    query: string,
    limit?: number,
    offset?: number,
  ) => Promise<unknown[]>;
  getMeshcomMessages?: (
    identityId?: string,
    channelIdx?: number,
    limit?: number,
  ) => Promise<unknown[]>;
}

/** Max MeshCom SQLite rows scanned when falling back to `db:getMeshcomMessages`. */
const MESHCOM_SEARCH_SCAN_LIMIT = 2000;

/** Hard bound on rows scanned per protocol when narrowing a filtered search. */
const MAX_FILTERED_SEARCH_SCAN = 2000;

/**
 * Page until enough filtered hits are found so sender/direction/date filters do not
 * silently stop at the newest page of unfiltered matches.
 */
async function collectFilteredSearchHits(opts: {
  limit: number;
  filters: GlobalMessageSearchFilters;
  fetchPage: (limit: number, offset: number) => Promise<unknown[]>;
  mapRows: (rows: unknown[]) => GlobalMessageSearchHit[];
}): Promise<GlobalMessageSearchHit[]> {
  const hits: GlobalMessageSearchHit[] = [];
  let offset = 0;
  let scanned = 0;
  while (hits.length < opts.limit && scanned < MAX_FILTERED_SEARCH_SCAN) {
    const pageSize = Math.min(opts.limit, MAX_FILTERED_SEARCH_SCAN - scanned);
    const raw =
      offset === 0 ? await opts.fetchPage(pageSize, 0) : await opts.fetchPage(pageSize, offset);
    if (raw.length === 0) break;
    scanned += raw.length;
    for (const hit of opts.mapRows(raw)) {
      if (hits.length >= opts.limit) break;
      if (filterGlobalMessageSearchHits([hit], opts.filters).length > 0) hits.push(hit);
    }
    if (raw.length < pageSize) break;
    offset += raw.length;
  }
  return hits;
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
  meshcomIdentityId?: string | null;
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
    const identityId = opts.meshtasticIdentityId;
    tasks.push(
      collectFilteredSearchHits({
        limit,
        filters: opts.filters,
        fetchPage: (pageSize, offset) =>
          offset === 0
            ? opts.api.searchMessages(identityId, q, pageSize)
            : opts.api.searchMessages(identityId, q, pageSize, offset),
        mapRows: (rows) =>
          (rows as MeshtasticSearchRow[])
            .map((row) => normalizeMeshtasticSearchRow(row, own))
            .filter((hit) => !isHiddenMeshBeaconSearchHit(hit)),
      }),
    );
  }
  if (want('meshcore') && opts.meshcoreIdentityId) {
    const own = opts.filters.ownNodeIdsByProtocol?.meshcore;
    const identityId = opts.meshcoreIdentityId;
    tasks.push(
      collectFilteredSearchHits({
        limit,
        filters: opts.filters,
        fetchPage: (pageSize, offset) =>
          offset === 0
            ? opts.api.searchMeshcoreMessages(identityId, q, pageSize)
            : opts.api.searchMeshcoreMessages(identityId, q, pageSize, offset),
        mapRows: (rows) =>
          (rows as MeshcoreSearchRow[]).map((row) => normalizeMeshcoreSearchRow(row, own)),
      }),
    );
  }
  if (want('reticulum') && opts.reticulumIdentityId) {
    const ownHashes = opts.filters.ownReticulumHashes;
    const identityId = opts.reticulumIdentityId;
    tasks.push(
      collectFilteredSearchHits({
        limit,
        filters: opts.filters,
        fetchPage: (pageSize, offset) =>
          offset === 0
            ? opts.api.searchReticulumMessages(identityId, q, pageSize)
            : opts.api.searchReticulumMessages(identityId, q, pageSize, offset),
        mapRows: (rows) =>
          (rows as ReticulumSearchRow[]).map((row) => normalizeReticulumSearchRow(row, ownHashes)),
      }),
    );
  }
  if (want('meshcom') && opts.meshcomIdentityId) {
    const own = opts.filters.ownNodeIdsByProtocol?.meshcom;
    const identityId = opts.meshcomIdentityId;
    if (opts.api.searchMeshcomMessages) {
      const searchMeshcom = opts.api.searchMeshcomMessages;
      tasks.push(
        collectFilteredSearchHits({
          limit,
          filters: opts.filters,
          fetchPage: (pageSize, offset) =>
            offset === 0
              ? searchMeshcom(identityId, q, pageSize)
              : searchMeshcom(identityId, q, pageSize, offset),
          mapRows: (rows) =>
            (rows as MeshcomSearchRow[]).map((row) => normalizeMeshcomSearchRow(row, own)),
        }),
      );
    } else if (opts.api.getMeshcomMessages) {
      const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
      tasks.push(
        opts.api
          .getMeshcomMessages(opts.meshcomIdentityId, undefined, MESHCOM_SEARCH_SCAN_LIMIT)
          .then((rows) => {
            const matched = (rows as MeshcomSearchRow[])
              .filter((row) => {
                const haystack =
                  `${asString(row.text ?? row.payload)} ${asString(row.from_call ?? row.sender_name)} ${asString(row.to_call_or_group)}`.toLowerCase();
                return tokens.every((tok) => haystack.includes(tok));
              })
              .map((row) => normalizeMeshcomSearchRow(row, own))
              .filter((hit) => filterGlobalMessageSearchHits([hit], opts.filters).length > 0);
            matched.sort((a, b) => compareChatReceiveOrder(b, a));
            return matched.slice(0, limit);
          }),
      );
    }
  }

  const nested = await Promise.all(tasks);
  const merged = nested.flat();
  const filtered = filterGlobalMessageSearchHits(merged, opts.filters);
  filtered.sort((a, b) => compareChatReceiveOrder(b, a));
  return filtered.slice(0, limit * 4);
}

function normalizeFocusDmDestination(value?: number): number | undefined {
  return value != null && value !== 0 ? value : undefined;
}

function sameConversationForFocusFallback(
  candidate: { channel?: number; to?: number },
  focusRow: { channel?: number; to?: number },
): boolean {
  if ((candidate.channel ?? 0) !== (focusRow.channel ?? 0)) return false;
  const candidateTo = normalizeFocusDmDestination(candidate.to);
  const focusTo = normalizeFocusDmDestination(focusRow.to);
  if (candidateTo === focusTo) return true;
  // Inbound MeshCore/MeshCom DMs (channel -1) may omit `to` (or store 0) on either the search
  // hit or hydrated row while already uniquely scoped by `channel === -1` and `sender_id`.
  return focusRow.channel === -1 && (candidateTo == null || focusTo == null);
}

/** Prepend nothing: append the focus row only when the thread does not already contain it. */
export function withFocusRowLoaded<
  T extends {
    id?: number;
    storeId?: string;
    sender_id?: number;
    payload?: string;
    channel?: number;
    to?: number;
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
    storeId?: string;
    sender_id?: number;
    payload?: string;
    channel?: number;
    to?: number;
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
  const focusRow = focus.focusRow;
  if (focusRow) {
    // MeshCore hydrated rows omit SQLite `id` (`storeRecordAdapters`), so `focus.dbId` never
    // equals `messages[i].id === undefined`. Match by storeId or conversation + (timestamp,
    // sender_id, payload) only against rows without a conflicting stable id so jumping focuses
    // in place without duplicating or cross-matching another channel/DM.
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      if (focus.dbId != null && m.id != null && m.id !== focus.dbId) continue;
      if (focus.packetId != null && m.packetId != null && m.packetId !== focus.packetId) continue;
      if (
        focus.reticulumMessageHash &&
        m.reticulum_message_hash &&
        m.reticulum_message_hash.toLowerCase() !== focus.reticulumMessageHash.toLowerCase()
      ) {
        continue;
      }
      if (focusRow.storeId && m.storeId && m.storeId === focusRow.storeId) return i;
      if (
        m.timestamp === focus.timestamp &&
        m.sender_id === focusRow.sender_id &&
        m.payload === focusRow.payload &&
        sameConversationForFocusFallback(m, focusRow)
      ) {
        return i;
      }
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
