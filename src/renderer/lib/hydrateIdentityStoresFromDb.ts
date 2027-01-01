import { IDENTITY_HYDRATION_INITIAL_NODE_LIMIT } from '@/shared/identityNodeHydrationLimits';
import {
  MESHCORE_DB_MESSAGE_LOAD_LIMIT,
  MESHCORE_DB_PER_CHANNEL_MESSAGE_LOAD_LIMIT,
  MESHCORE_DB_ROOM_MESSAGE_LOAD_LIMIT,
} from '@/shared/meshcoreMessageHydration';
import { canonicalizeReticulumDestinationHash } from '@/shared/reticulumDestinationHash';

import {
  buildMeshcoreNodeMapFromDb,
  isMeshcoreRoomChatMessage,
  mapMeshcoreDbRowsToChatMessages,
  type MeshcoreSavedNodeHopRow,
  persistMeshcoreMessageSenderRepairs,
} from '../hooks/meshcore/meshcoreHookPreamble';
import { getConnection } from '../stores/connectionStore';
import {
  replaceMessageRecordsForIdentity,
  upsertMessageRecordsForIdentity,
} from '../stores/messageStore';
import {
  type NodeRecord,
  replaceNodeRecordsForIdentity,
  upsertNodeRecordsForIdentity,
  useNodeStore,
} from '../stores/nodeStore';
import { MAX_IN_MEMORY_CHAT_MESSAGES, trimChatMessagesToMax } from './chatInMemoryBuffer';
import { bumpDbHydrationRevision } from './dbHydrationRevision';
import { errLikeToLogString } from './errLikeToLogString';
import { beginIdentityHydration, type IdentityHydrationGate } from './identityHydrationCoordinator';
import { flushMeshcoreMessageWrites } from './ingest/coalescedMeshcoreMessageWrites';
import type { MeshcoreContactDbRow, MeshcoreMessageDbRow } from './meshcore/meshcoreHookTypes';
import {
  meshcoreRoomServerIdsFromContacts,
  repairMeshcoreHydratedMessages,
} from './meshcoreDbCacheHydration';
import { loadPersistedMeshcoreSelfNodeId } from './meshcoreLastSelfNodeId';
import { rebuildMeshcoreDedupeIndex } from './meshcoreMessageDedupeIndex';
import { trimMeshcoreChatMessages } from './meshcoreMessageMemoryWindow';
import { meshcoreMessageStoreId } from './meshcoreStoreDedup';
import { getActiveMeshProfileHistoryIdentityId } from './meshProfiles/meshProfileHistoryIdentity';
import { ensureMeshtasticChatSenderInNodeStore } from './meshtastic/meshtasticChatSenderNode';
import {
  buildMeshtasticNodeMapFromDbRows,
  dedupeMeshtasticHydrationOrphanSends,
  loadMeshtasticNodeMapFromDb,
  savedMessageToChatMessage,
} from './meshtasticDbCacheHydration';
import { getMeshtasticMessageLoadLimit } from './meshtasticMessageLoadLimit';
import { trimNodeStoreWorkingSet } from './nodeRetentionPolicy';
import { lastHeardToUnixSeconds } from './nodeStatus';
import { OFFLINE_MESHCORE_IDENTITY_ID } from './offlineProtocolIdentities';
import { measureRendererTimingAsync } from './rendererTimings';
import { registerReticulumDestinationHash, reticulumHashToNodeId } from './reticulum/destHash';
import { MAX_MESH_ENTITY_CAP } from './sessionMemoryCaps';
import {
  chatMessageToMessageRecord,
  meshNodeToNodeRecord,
  reticulumDbRowToMessageRecord,
} from './storeRecordAdapters';
import type { IdentityId, MeshNode, MeshProtocol } from './types';

/** Merge hydration SQLite row lists (dedupe by row id; oldest-first). */
export function mergeMeshcoreDbMessageRowsForHydration(
  ...rowLists: MeshcoreMessageDbRow[][]
): MeshcoreMessageDbRow[] {
  const byId = new Map<number, MeshcoreMessageDbRow>();
  for (const rows of rowLists) {
    for (const row of rows) {
      if (typeof row.id === 'number') byId.set(row.id, row);
    }
  }
  return Array.from(byId.values()).sort((a, b) => a.id - b.id);
}

export async function loadMeshcoreMessagesForHydration(
  identityId: IdentityId,
): Promise<MeshcoreMessageDbRow[]> {
  const rows = await window.electronAPI.db.getMeshcoreMessagesForHydration(identityId, {
    globalLimit: MESHCORE_DB_MESSAGE_LOAD_LIMIT,
    perChannelLimit: MESHCORE_DB_PER_CHANNEL_MESSAGE_LOAD_LIMIT,
    roomLimit: MESHCORE_DB_ROOM_MESSAGE_LOAD_LIMIT,
  });
  return rows as MeshcoreMessageDbRow[];
}

/**
 * MeshCore chat rows → store records.
 * Channel / room / packetless DM ids must match live ingest (`meshcoreMessageStoreId`), not
 * `chatMessageToMessageRecord`'s `${sender}-${ts}-${channel}` fallback — otherwise RF merges
 * that prefer PacketRouter `ch:…:wire` ids leave orphan hydrate rows (perfect UI duplicates).
 */
export function meshcoreHydratedMessageRecords(
  messages: ReturnType<typeof mapMeshcoreDbRowsToChatMessages>,
  savedRows: readonly Pick<MeshcoreMessageDbRow, 'id' | 'sender_id' | 'payload'>[] = [],
) {
  const savedById = new Map(savedRows.map((row) => [row.id, row]));
  const usedIds = new Set<string>();
  return messages.map((msg) => {
    const record = chatMessageToMessageRecord(msg);
    if (
      isMeshcoreRoomChatMessage(msg) ||
      msg.channel >= 0 ||
      (msg.channel === -1 && msg.packetId == null)
    ) {
      // A room post's id ends with its text. Build it from the text and author as saved, which
      // is what the live post's id was built from, not as the reload repairs show them (they can
      // re-strip a body that starts with a non-ASCII letter), so a post the room resends after a
      // restart lands on this row.
      const saved =
        isMeshcoreRoomChatMessage(msg) && msg.id != null ? savedById.get(msg.id) : undefined;
      let id =
        msg.storeId ??
        meshcoreMessageStoreId(
          saved ? { ...msg, payload: saved.payload, sender_id: saved.sender_id ?? 0 } : msg,
        );
      // Rows can share a meshcoreMessageStoreId (same sender and UTC second, and for a room post
      // the same text); keep later DB rows distinct.
      if (usedIds.has(id) && msg.id != null) {
        id = `${id}:${msg.id}`;
      }
      usedIds.add(id);
      record.id = id;
    }
    return record;
  });
}

export interface HydrateIdentityStoresOptions {
  nodes?: boolean;
  messages?: boolean;
  /** `replace` reloads the store slice from SQLite (post-delete); default upserts only. */
  messagesMode?: 'upsert' | 'replace';
  /** `replace` reloads the node bucket from SQLite (post-delete); default upserts only. */
  nodesMode?: 'upsert' | 'replace';
  /** Staged hydrate: newest `last_heard` rows from SQLite (see `db:getNodeById` for misses). */
  nodeHydrationLimit?: number;
  /** Trim in-memory node bucket after bulk node hydrate (never deletes SQLite). Default true. */
  trimNodeWorkingSet?: boolean;
  /** Selected node detail/list id to keep during working-set trim. */
  retentionSelectedNodeId?: number | null;
}

/** Options for post-delete message refresh (runtime + store). */
export interface MessageClearRefreshOptions {
  replaceFromDb?: boolean;
  messagesMode?: 'upsert' | 'replace';
  clearedChannel?: number;
  clearedAll?: boolean;
}

/** Apply Meshtastic node rows (+ MeshCore hop overlays) into the identity node store. */
function applyMeshtasticNodesFromRows(
  identityId: IdentityId,
  savedNodes: Awaited<ReturnType<typeof window.electronAPI.db.getNodes>>,
  meshcoreContacts: { node_id: number; hops_away: number | null }[],
  nodesMode: 'upsert' | 'replace',
): void {
  const nodeMap = buildMeshtasticNodeMapFromDbRows(savedNodes, meshcoreContacts);
  if (nodesMode === 'replace') {
    replaceNodesMapInIdentityStore(identityId, nodeMap);
  } else {
    syncNodesMapToIdentityStore(identityId, nodeMap);
  }
}

/** Apply Meshtastic SavedMessage rows into the identity message store (orphan-send dedupe). */
function applyMeshtasticMessagesFromRows(
  identityId: IdentityId,
  msgs: Awaited<ReturnType<typeof window.electronAPI.db.getMessages>>,
  messagesMode: 'upsert' | 'replace',
): void {
  const sanitized = dedupeMeshtasticHydrationOrphanSends(msgs.map(savedMessageToChatMessage));
  const reversed = sanitized.toReversed();
  const trimmed = trimChatMessagesToMax(reversed, MAX_IN_MEMORY_CHAT_MESSAGES);
  const records = trimmed.map((msg) => chatMessageToMessageRecord(msg));
  if (messagesMode === 'replace') {
    replaceMessageRecordsForIdentity(identityId, records);
  } else {
    upsertMessageRecordsForIdentity(identityId, records);
  }
  for (const msg of trimmed) {
    if (msg.sender_id <= 0) continue;
    ensureMeshtasticChatSenderInNodeStore(identityId, msg.sender_id, {
      lastHeardAt: msg.timestamp,
      source: msg.receivedVia === 'mqtt' ? 'mqtt' : 'rf',
    });
  }
}

export async function hydrateMeshtasticNodesFromDb(
  identityId: IdentityId,
  nodesMode: 'upsert' | 'replace' = 'upsert',
  isCurrent?: () => boolean,
  nodeHydrationLimit: number = IDENTITY_HYDRATION_INITIAL_NODE_LIMIT,
  meshcoreIdentityId?: IdentityId,
): Promise<void> {
  const nodeMap = await loadMeshtasticNodeMapFromDb(nodeHydrationLimit, meshcoreIdentityId);
  if (isCurrent && !isCurrent()) return;
  if (nodesMode === 'replace') {
    replaceNodesMapInIdentityStore(identityId, nodeMap);
  } else {
    syncNodesMapToIdentityStore(identityId, nodeMap);
  }
}

export async function hydrateMeshtasticMessagesFromDb(
  identityId: IdentityId,
  messagesMode: 'upsert' | 'replace' = 'upsert',
  isCurrent?: () => boolean,
): Promise<void> {
  const msgs = await window.electronAPI.db.getMessages(
    identityId,
    undefined,
    getMeshtasticMessageLoadLimit(),
  );
  if (isCurrent && !isCurrent()) return;
  applyMeshtasticMessagesFromRows(identityId, msgs, messagesMode);
}

/** Merge nodes-table hop stubs with meshcore_hop_history for hydration backfill. */
export function mergeMeshcoreSavedHopRowsForHydration(
  nodesTableRows: MeshcoreSavedNodeHopRow[],
  hopHistoryRows: readonly { node_id: number; hops: number | null }[],
): MeshcoreSavedNodeHopRow[] {
  const byId = new Map<number, MeshcoreSavedNodeHopRow>();
  for (const row of nodesTableRows) {
    byId.set(row.node_id, row);
  }
  for (const row of hopHistoryRows) {
    const hopCount = row.hops;
    if (hopCount == null) continue;
    const existing = byId.get(row.node_id);
    if (existing?.hops_away != null || existing?.hops != null) continue;
    byId.set(row.node_id, {
      node_id: row.node_id,
      hops_away: hopCount,
      hops: hopCount,
    });
  }
  return Array.from(byId.values());
}

/** Build hop rows for MeshCore node map from nodes-table + hop-history snapshot parts. */
function meshcoreSavedHopRowsFromHydrationParts(
  nodesTableRows: Awaited<ReturnType<typeof window.electronAPI.db.getNodes>>,
  hopHistoryRows: readonly { node_id: number; hops: number | null }[],
): MeshcoreSavedNodeHopRow[] {
  const hopRows: MeshcoreSavedNodeHopRow[] = nodesTableRows.map((row) => ({
    node_id: row.node_id,
    hops_away: row.hops_away,
    hops: row.hops,
  }));
  return mergeMeshcoreSavedHopRowsForHydration(hopRows, hopHistoryRows);
}

/** Fetch MeshCore contacts, hops, and fair message window in one IPC round-trip. */
export async function loadMeshcoreIdentityHydrationSnapshot(
  identityId: IdentityId,
  nodeHydrationLimit: number = IDENTITY_HYDRATION_INITIAL_NODE_LIMIT,
): Promise<{
  contacts: MeshcoreContactDbRow[];
  savedNodes: MeshcoreSavedNodeHopRow[];
  messages: MeshcoreMessageDbRow[];
}> {
  const snap = await window.electronAPI.db.getMeshcoreIdentityHydration(identityId, {
    globalLimit: MESHCORE_DB_MESSAGE_LOAD_LIMIT,
    perChannelLimit: MESHCORE_DB_PER_CHANNEL_MESSAGE_LOAD_LIMIT,
    roomLimit: MESHCORE_DB_ROOM_MESSAGE_LOAD_LIMIT,
    nodeLimit: nodeHydrationLimit,
  });
  return {
    contacts: snap.contacts as MeshcoreContactDbRow[],
    savedNodes: meshcoreSavedHopRowsFromHydrationParts(snap.nodes, snap.hopHistory),
    messages: snap.messages as MeshcoreMessageDbRow[],
  };
}

/** Hydrate MeshCore node map from the combined identity snapshot (contacts + hops + msgs). */
export async function hydrateMeshcoreNodesFromDb(
  identityId: IdentityId,
  nodesMode: 'upsert' | 'replace' = 'upsert',
  isCurrent?: () => boolean,
): Promise<void> {
  const snap = await loadMeshcoreIdentityHydrationSnapshot(identityId);
  // Before mapping: mapping saved rows resumes the receipt clock.
  if (isCurrent && !isCurrent()) return;
  const mapped = mapMeshcoreDbRowsToChatMessages(snap.messages);
  const nodeMap = buildMeshcoreNodeMapFromDb(snap.contacts, snap.savedNodes, mapped);
  if (nodesMode === 'replace') {
    replaceNodesMapInIdentityStore(identityId, nodeMap);
  } else {
    syncNodesMapToIdentityStore(identityId, nodeMap);
  }
}

/** Push an in-memory node map into identity-scoped Zustand (e.g. after radio contact sync). */
export interface SyncNodesMapToIdentityStoreOpts {
  /**
   * Never lower an existing `lastHeardAt`. Other ingress paths (MeshCore RF RX, PacketRouter)
   * bump the store directly, so a stale runtime Map must not roll that freshness back.
   */
  monotonicLastHeard?: boolean;
}

export function syncNodesMapToIdentityStore(
  identityId: IdentityId,
  nodes: Map<number, MeshNode>,
  opts?: SyncNodesMapToIdentityStoreOpts,
): void {
  const records = Array.from(nodes.values(), (node) => meshNodeToNodeRecord(node));
  if (opts?.monotonicLastHeard) {
    const existingById = useNodeStore.getState().nodes[identityId] as
      Record<number, NodeRecord | undefined> | undefined;
    for (const record of records) {
      const existingLastHeard = existingById?.[record.nodeId]?.lastHeardAt;
      if (existingLastHeard == null) continue;
      const existingSec = lastHeardToUnixSeconds(existingLastHeard);
      const incomingSec = lastHeardToUnixSeconds(record.lastHeardAt ?? 0);
      if (existingSec > incomingSec) record.lastHeardAt = existingLastHeard;
    }
  }
  upsertNodeRecordsForIdentity(identityId, records);
}

/** Replace identity node bucket from a full map (post-delete DB reload). */
export function replaceNodesMapInIdentityStore(
  identityId: IdentityId,
  nodes: Map<number, MeshNode>,
): void {
  replaceNodeRecordsForIdentity(
    identityId,
    Array.from(nodes.values(), (node) => meshNodeToNodeRecord(node)),
  );
}

/** Apply MeshCore DB message rows (with room repairs) into the identity message store. */
function applyMeshcoreMessagesFromSnapshot(
  identityId: IdentityId,
  dbMsgs: MeshcoreMessageDbRow[],
  contactRows: MeshcoreContactDbRow[],
  messagesMode: 'upsert' | 'replace',
): void {
  const roomServerIds = meshcoreRoomServerIdsFromContacts(contactRows);
  const mapped = repairMeshcoreHydratedMessages(
    mapMeshcoreDbRowsToChatMessages(dbMsgs),
    roomServerIds,
    loadPersistedMeshcoreSelfNodeId(),
  );
  void Promise.resolve(persistMeshcoreMessageSenderRepairs(dbMsgs, mapped)).catch((e: unknown) => {
    console.warn(
      'mcL0843 [hydrateMeshcoreMessagesFromDb] sender repair persist failed ' +
        errLikeToLogString(e),
    );
  });
  const trimmed = trimMeshcoreChatMessages(mapped);
  const records = meshcoreHydratedMessageRecords(trimmed, dbMsgs);
  if (messagesMode === 'replace') {
    replaceMessageRecordsForIdentity(identityId, records);
    rebuildMeshcoreDedupeIndex(
      identityId,
      trimmed.map((message) => ({ id: String(message.id), message })),
    );
  } else {
    upsertMessageRecordsForIdentity(identityId, records);
  }
}

export async function hydrateMeshcoreMessagesFromDb(
  identityId: IdentityId,
  messagesMode: 'upsert' | 'replace' = 'upsert',
  isCurrent?: () => boolean,
): Promise<void> {
  const snap = await loadMeshcoreIdentityHydrationSnapshot(identityId);
  if (isCurrent && !isCurrent()) return;
  applyMeshcoreMessagesFromSnapshot(identityId, snap.messages, snap.contacts, messagesMode);
}

function maybeTrimIdentityNodeWorkingSet(
  identityId: IdentityId,
  selectedNodeId?: number | null,
): void {
  const bucket = useNodeStore.getState().nodes[identityId] ?? {};
  if (Object.keys(bucket).length === 0) return;
  const trimmed = trimNodeStoreWorkingSet(bucket, {
    selfNodeId: getConnection(identityId)?.myNodeNum ?? null,
    selectedNodeId: selectedNodeId ?? null,
    maxNodes: MAX_MESH_ENTITY_CAP,
  });
  if (Object.keys(trimmed).length === Object.keys(bucket).length) return;
  useNodeStore.setState((s) => ({
    nodes: { ...s.nodes, [identityId]: trimmed },
  }));
}

type IdentityHydratorFn = (
  identityId: IdentityId,
  opts: HydrateIdentityStoresOptions,
  isCurrent: IdentityHydrationGate,
  /** MeshCore history of the mesh profile in which the load began. */
  meshcoreIdentityId: IdentityId,
) => Promise<void>;

/** Meshtastic identity hydrator: batched snapshot when both slices load, else single-path. */
async function hydrateMeshtasticIdentity(
  identityId: IdentityId,
  opts: HydrateIdentityStoresOptions,
  isCurrent: IdentityHydrationGate,
  meshcoreIdentityId: IdentityId,
): Promise<void> {
  const loadNodes = opts.nodes !== false;
  const loadMessages = opts.messages !== false;
  const messagesMode = opts.messagesMode ?? 'upsert';
  const nodesMode = opts.nodesMode ?? 'upsert';
  const nodeHydrationLimit = opts.nodeHydrationLimit ?? IDENTITY_HYDRATION_INITIAL_NODE_LIMIT;
  if (loadNodes && loadMessages) {
    const [snap, profileContacts] = await Promise.all([
      window.electronAPI.db.getMeshtasticIdentityHydration(
        identityId,
        getMeshtasticMessageLoadLimit(),
        nodeHydrationLimit,
      ),
      // The MeshCore contacts in the snapshot are always those of Home.
      meshcoreIdentityId === OFFLINE_MESHCORE_IDENTITY_ID
        ? null
        : window.electronAPI.db.getMeshcoreContacts(meshcoreIdentityId),
    ]);
    if (isCurrent.nodes()) {
      applyMeshtasticNodesFromRows(
        identityId,
        snap.nodes,
        (profileContacts ?? snap.meshcoreContacts) as {
          node_id: number;
          hops_away: number | null;
        }[],
        nodesMode,
      );
    }
    if (!isCurrent.messages()) return;
    applyMeshtasticMessagesFromRows(identityId, snap.messages, messagesMode);
  } else if (loadNodes) {
    await hydrateMeshtasticNodesFromDb(
      identityId,
      nodesMode,
      isCurrent.nodes,
      nodeHydrationLimit,
      meshcoreIdentityId,
    );
  } else if (loadMessages) {
    await hydrateMeshtasticMessagesFromDb(identityId, messagesMode, isCurrent.messages);
  }
}

/** MeshCore identity hydrator: one snapshot covers nodes and/or messages. */
async function hydrateMeshcoreIdentity(
  identityId: IdentityId,
  opts: HydrateIdentityStoresOptions,
  isCurrent: IdentityHydrationGate,
): Promise<void> {
  const loadNodes = opts.nodes !== false;
  const loadMessages = opts.messages !== false;
  const messagesMode = opts.messagesMode ?? 'upsert';
  const nodesMode = opts.nodesMode ?? 'upsert';
  const nodeHydrationLimit = opts.nodeHydrationLimit ?? IDENTITY_HYDRATION_INITIAL_NODE_LIMIT;
  if (loadNodes || loadMessages) {
    const snap = await loadMeshcoreIdentityHydrationSnapshot(identityId, nodeHydrationLimit);
    if (loadNodes && isCurrent.nodes()) {
      const mapped = mapMeshcoreDbRowsToChatMessages(snap.messages);
      const nodeMap = buildMeshcoreNodeMapFromDb(snap.contacts, snap.savedNodes, mapped);
      if (isCurrent.nodes()) {
        if (nodesMode === 'replace') {
          replaceNodesMapInIdentityStore(identityId, nodeMap);
        } else {
          syncNodesMapToIdentityStore(identityId, nodeMap);
        }
      }
    }
    if (loadMessages && isCurrent.messages()) {
      applyMeshcoreMessagesFromSnapshot(identityId, snap.messages, snap.contacts, messagesMode);
    }
  }
}

/** Map Reticulum destination rows into node records (skips invalid hashes). */
function applyReticulumDestinationRows(
  identityId: IdentityId,
  rows: {
    destination_hash: string;
    display_name?: string | null;
    last_heard?: number | null;
    favorited?: number | null;
  }[],
  isCurrent: () => boolean,
): void {
  if (!isCurrent()) return;
  const records: NodeRecord[] = [];
  for (const row of rows) {
    // A row without a canonical hash cannot be keyed or displayed; skipping it
    // keeps one bad SQLite row from failing the whole hydration pass.
    const destinationHash = canonicalizeReticulumDestinationHash(row.destination_hash);
    if (!destinationHash) {
      console.warn('mcL0844 [hydrateReticulumIdentity] skipped destination row with invalid hash');
      continue;
    }
    const nodeId = reticulumHashToNodeId(destinationHash);
    registerReticulumDestinationHash(nodeId, destinationHash);
    records.push({
      nodeId,
      longName: row.display_name ?? destinationHash.slice(0, 16),
      shortName: row.display_name?.slice(0, 4) ?? 'RT',
      lastHeardAt: row.last_heard ?? undefined,
      reticulumDestinationHash: destinationHash,
    });
  }
  if (!isCurrent()) return;
  upsertNodeRecordsForIdentity(identityId, records);
}

/** Reticulum identity hydrator: destinations + messages (parallel existing IPCs). */
function hydrateReticulumIdentity(
  identityId: IdentityId,
  opts: HydrateIdentityStoresOptions,
  isCurrent: IdentityHydrationGate,
): Promise<void> {
  const loadNodes = opts.nodes !== false;
  const loadMessages = opts.messages !== false;
  const messagesMode = opts.messagesMode ?? 'upsert';
  return (async () => {
    const tasks: Promise<void>[] = [];
    if (loadNodes) {
      tasks.push(
        (async () => {
          try {
            const rows = (await window.electronAPI.db.getReticulumDestinations()) as {
              destination_hash: string;
              display_name?: string | null;
              last_heard?: number | null;
              favorited?: number | null;
            }[];
            applyReticulumDestinationRows(identityId, rows, isCurrent.nodes);
          } catch (e) {
            console.warn(
              'mcL0845 [hydrateReticulumIdentity] destinations ' + errLikeToLogString(e),
            );
          }
        })(),
      );
    }
    if (loadMessages) {
      tasks.push(
        (async () => {
          try {
            const rows = (await window.electronAPI.db.getReticulumMessages(identityId, 500)) as {
              sender_id: string;
              sender_name?: string;
              payload: string;
              timestamp: number;
              to_hash?: string;
            }[];
            if (!isCurrent.messages()) return;
            const records = rows.map((row) => reticulumDbRowToMessageRecord(row));
            if (messagesMode === 'replace') {
              replaceMessageRecordsForIdentity(identityId, records);
            } else {
              upsertMessageRecordsForIdentity(identityId, records);
            }
          } catch (e) {
            console.warn('mcL0846 [hydrateReticulumIdentity] messages ' + errLikeToLogString(e));
          }
        })(),
      );
    }
    await Promise.all(tasks);
  })();
}

const hydrateMeshcomIdentity: IdentityHydratorFn = async (identityId, opts, isCurrent) => {
  const { hydrateMeshcomIdentity: load } = await import('./hydrateMeshcomIdentityStores');
  await load(identityId, opts, isCurrent);
};

const IDENTITY_STORE_HYDRATORS: Record<MeshProtocol, IdentityHydratorFn> = {
  meshtastic: hydrateMeshtasticIdentity,
  meshcore: hydrateMeshcoreIdentity,
  reticulum: hydrateReticulumIdentity,
  meshcom: hydrateMeshcomIdentity,
};

/**
 * Loads SQLite history into identity-scoped Zustand stores for UI ([#375] / hook deconstruction).
 * No-ops are avoided by callers checking `identityId` before invoke.
 */
export async function hydrateIdentityStoresFromDb(
  protocol: MeshProtocol,
  identityId: IdentityId,
  opts: HydrateIdentityStoresOptions = {},
): Promise<void> {
  const loadNodes = opts.nodes !== false;
  const loadMessages = opts.messages !== false;
  if (!loadNodes && !loadMessages) return;
  // The user can switch the mesh profile during the waits below.
  const meshcoreIdentityId = getActiveMeshProfileHistoryIdentityId('meshcore');

  // Drain coalesced MeshCore SQLite writes before replace hydrate / profile switch.
  // Static import: meshcoreIngest already pulls this module into the main chunk.
  if (protocol === 'meshcore' && loadMessages) {
    await flushMeshcoreMessageWrites();
  }

  if (protocol === 'meshtastic' || protocol === 'meshcore') {
    const { claimLegacyMtMcIdentity } = await import('./offlineProtocolIdentities');
    await claimLegacyMtMcIdentity(protocol, identityId);
  }

  const hydrator = IDENTITY_STORE_HYDRATORS[protocol];
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
  if (!hydrator) return;

  const isCurrent = beginIdentityHydration(protocol, identityId, {
    nodes: loadNodes,
    messages: loadMessages,
  });
  try {
    await measureRendererTimingAsync(`hydrate:${protocol}`, () =>
      hydrator(identityId, opts, isCurrent, meshcoreIdentityId),
    );
    if (!(loadNodes && isCurrent.nodes()) && !(loadMessages && isCurrent.messages())) return;
    if (
      loadNodes &&
      isCurrent.nodes() &&
      opts.trimNodeWorkingSet !== false &&
      (protocol === 'meshtastic' || protocol === 'meshcore')
    ) {
      maybeTrimIdentityNodeWorkingSet(identityId, opts.retentionSelectedNodeId);
    }
    bumpDbHydrationRevision();
  } catch (e) {
    if (!isCurrent()) return;
    console.warn(
      `mcL0847 [hydrateIdentityStoresFromDb] ${protocol} failed ` + errLikeToLogString(e),
    );
  }
}

/** @internal Exported for tests that assert row mapping without IPC. */
export { buildMeshtasticNodeMapFromDbRows };
