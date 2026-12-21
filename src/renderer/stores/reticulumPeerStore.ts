import { create } from 'zustand';

import { getAppSettingsRaw } from '@/renderer/lib/appSettingsStorage';
import { DEFAULT_APP_SETTINGS_SHARED } from '@/renderer/lib/defaultAppSettings';
import { getIdentityIdForProtocol } from '@/renderer/lib/identityByProtocol';
import { getOfflineIdentityIdForProtocol } from '@/renderer/lib/offlineProtocolIdentities';
import { parseStoredJson } from '@/renderer/lib/parseStoredJson';
import {
  registerReticulumDestinationHash,
  resolveReticulumDestinationHash,
  reticulumHashToNodeId,
} from '@/renderer/lib/reticulum/destHash';
import {
  activeReticulumPathSlot,
  type ReticulumPathSlot,
} from '@/renderer/lib/reticulum/reticulumPathSlots';
import {
  clearReticulumProxyRateLimitBackoff,
  isReticulumProxyRateLimitBackoffActive,
  noteReticulumProxyErrorIfRateLimited,
  reticulumProxyRateLimitBackoffRemainingMs,
} from '@/renderer/lib/reticulum/reticulumProxyRateLimitBackoff';
import {
  MAX_MESH_ENTITY_CAP,
  NODE_STORE_TRIM_SLACK,
  setWithMaxSize,
  trimMapToMaxSize,
  trimMapToMaxSizeKeeping,
} from '@/renderer/lib/sessionMemoryCaps';
import { useNodeStore } from '@/renderer/stores/nodeStore';
import {
  hasReticulumHistory,
  type ReticulumContact,
  type ReticulumContactWireRow,
  type ReticulumPeer,
  type ReticulumPeerWireRow,
} from '@/shared/reticulum-types';
import { canonicalizeReticulumDestinationHash } from '@/shared/reticulumDestinationHash';
import {
  isReticulumHashPrefixAlias,
  reticulumRealDisplayName,
  sanitizeReticulumDisplayName,
} from '@/shared/reticulumDisplayName';

import { errLikeToLogString } from '../lib/errLikeToLogString';
import type { MeshNode } from '../lib/types';
import type { NodeRecord } from './nodeStore';

/** Batch window for optimistic announce / peers_updated patches. */
export const RETICULUM_PEER_PATCH_FLUSH_MS = 50;

export interface ReticulumDestinationDbRow {
  destination_hash: string;
  display_name?: string | null;
  last_heard?: number | null;
  favorited?: number | null;
  is_contact?: number | boolean | null;
  icon_name?: string | null;
  icon_color?: string | null;
}

function dbRowIsContact(row: ReticulumDestinationDbRow): boolean {
  return row.is_contact === true || row.is_contact === 1;
}

export interface ReticulumPeerAppearance {
  icon_name?: string | null;
  icon_color?: string | null;
}

export interface ReticulumPeerStoreState {
  peers: Map<string, ReticulumPeer>;
  /** Explicit saved contacts (Contacts tab). */
  contacts: Map<string, ReticulumContact>;
  /** Messaged peers with last_heard (History tab). */
  history: Map<string, ReticulumContact>;
  peerAppearanceByHash: Map<string, ReticulumPeerAppearance>;
  lastRefreshAt: number | null;
  /** Bumps when peers Map is replaced or patched — UI can skip full prepare. */
  peersRevision: number;
  dismissedContactHashes: Set<string>;
  replacePeers: (peers: ReticulumPeer[]) => void;
  replaceContacts: (contacts: ReticulumContact[]) => void;
  /** Optimistic History stamp after LXMF ingest (keeps UI in sync before full refresh). */
  stampHistoryPeer: (
    hash: string,
    patch: { last_heard: number; display_name?: string | null },
  ) => void;
  updatePeer: (hash: string, partial: Partial<ReticulumPeer>) => void;
  toggleFavorite: (hash: string, favorited: boolean) => Promise<void>;
  setCustomDisplayName: (hash: string, name: string | null) => Promise<void>;
  /**
   * Save as contact: clears a prior Remove dismissal, writes SQLite, and inserts the
   * contact optimistically so the modal/Contacts tab flip before the next refresh.
   */
  saveContact: (
    hash: string,
    patch?: { display_name?: string | null; last_heard?: number },
  ) => Promise<void>;
  removeContact: (hash: string) => Promise<void>;
  /** Danger Zone: wipe sidecar + SQLite saved contacts; keeps History last_heard. */
  clearAllContacts: () => Promise<{ clearedSidecar: number; clearedDb: number }>;
  restoreDismissedContact: (hash: string) => void;
  hydratePeerAppearancesFromDb: () => Promise<void>;
  patchPeerAppearance: (hash: string, appearance: ReticulumPeerAppearance) => void;
  getPeer: (hash: string) => ReticulumPeer | ReticulumContact | undefined;
  getDisplayName: (peer: ReticulumPeer) => string;
  isContact: (hash: string) => boolean;
  clearPeers: () => void;
}

function readReticulumDestinationCap(): number {
  let raw: Record<string, unknown> = {};
  try {
    if (typeof localStorage !== 'undefined') {
      raw =
        parseStoredJson<Record<string, unknown>>(getAppSettingsRaw(), 'reticulum peer cap') ?? {};
    }
  } catch (e: unknown) {
    console.debug(
      '[renderer/stores/reticulumPeerStore] destination cap settings fallback ' +
        errLikeToLogString(e),
    );
  }
  const s = { ...DEFAULT_APP_SETTINGS_SHARED, ...raw };
  if (!s.reticulumDestinationCapEnabled) {
    return MAX_MESH_ENTITY_CAP;
  }
  const cap =
    typeof s.reticulumDestinationCapCount === 'number' && s.reticulumDestinationCapCount > 0
      ? Math.floor(s.reticulumDestinationCapCount)
      : DEFAULT_APP_SETTINGS_SHARED.reticulumDestinationCapCount;
  /** User-facing max matches {@link MAX_MESH_ENTITY_CAP}. */
  return Math.min(Math.max(1, cap), MAX_MESH_ENTITY_CAP);
}

function normalizeHash(hash: string): string {
  return (
    canonicalizeReticulumDestinationHash(hash) ?? hash.replace(/[^0-9a-f]/gi, '').toLowerCase()
  );
}

function peerDisplayName(peer: ReticulumPeer): string {
  const custom = peer.custom_display_name?.trim();
  if (custom) return custom;
  const wire = sanitizeReticulumDisplayName(peer.display_name);
  if (wire) return wire;
  return peer.destination_hash.slice(0, 12);
}

/**
 * Overlay live path-table route fields onto contact/history (or peer) rows.
 *
 * `interface`, `path_hash`, and `via_hash` describe one route and are merged as a
 * unit: a patch that moves a peer to a different interface must not inherit the
 * previous interface's next hop. Probe patches carry `{last_seen, hops, interface}`
 * with no via, so field-by-field `??` would pair a live interface with a dead via.
 */
export function mergeReticulumPeerRouteFields<T extends ReticulumPeer>(
  base: T,
  live: ReticulumPeer | undefined | null,
): T {
  if (!live) return base;
  const hops = live.hops ?? base.hops;
  const iface = live.interface ?? base.interface;
  const routeMoved =
    live.interface != null && base.interface != null && live.interface !== base.interface;
  const path_hash = routeMoved ? (live.path_hash ?? null) : (live.path_hash ?? base.path_hash);
  const via_hash = routeMoved ? (live.via_hash ?? null) : (live.via_hash ?? base.via_hash);
  const last_seen = newestPeerLastSeen(live.last_seen, base.last_seen);
  const path_hops = live.path_hops ?? base.path_hops;
  if (
    hops === base.hops &&
    iface === base.interface &&
    path_hash === base.path_hash &&
    via_hash === base.via_hash &&
    last_seen === base.last_seen &&
    path_hops === base.path_hops
  ) {
    return base;
  }
  return {
    ...base,
    hops,
    interface: iface,
    path_hash,
    via_hash,
    last_seen,
    path_hops,
  };
}

/** Prefer wire/LXMF names from node store when path-table peers only have hashes. */
export function resolveReticulumPeerLabel(
  peer: ReticulumPeer,
  nodeLongName?: string | null,
  nomadDisplayName?: string | null,
): string {
  const label = peerDisplayName(peer);
  const hashSlice = peer.destination_hash.slice(0, 12);
  if (!isReticulumHashPrefixAlias(peer.destination_hash, label)) return label;
  const wire = sanitizeReticulumDisplayName(nodeLongName);
  if (wire && wire !== hashSlice) return wire;
  const nomad = sanitizeReticulumDisplayName(nomadDisplayName);
  if (nomad && nomad !== hashSlice) return nomad;
  return label;
}

const DISMISSED_CONTACTS_STORAGE_KEY = 'mesh-client:reticulumDismissedContacts';

function loadDismissedContactHashes(): Set<string> {
  try {
    const raw = localStorage.getItem(DISMISSED_CONTACTS_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((h): h is string => typeof h === 'string').map(normalizeHash));
  } catch (e: unknown) {
    console.debug('[renderer/stores/reticulumPeerStore] catch:', e);

    return new Set();
  }
}

function persistDismissedContactHashes(hashes: Set<string>): void {
  localStorage.setItem(DISMISSED_CONTACTS_STORAGE_KEY, JSON.stringify([...hashes]));
}

function overlayDbMeta(
  peer: ReticulumPeer,
  dbByHash: Map<string, ReticulumDestinationDbRow>,
): ReticulumPeer {
  const row = dbByHash.get(normalizeHash(peer.destination_hash));
  if (!row) return peer;
  return {
    ...peer,
    favorited: Boolean(row.favorited),
    custom_display_name: row.display_name?.trim() ? row.display_name : peer.custom_display_name,
    display_name: peer.display_name ?? row.display_name ?? null,
  };
}

/**
 * First non-placeholder display name among wire → prior custom/wire → peer announce → Nomad.
 * Shared by peer and contact sidecar refresh enrichment.
 */
function resolveEnrichedDisplayName(
  hash: string,
  candidates: (string | null | undefined)[],
): string | null {
  for (const candidate of candidates) {
    const real = reticulumRealDisplayName(hash, candidate);
    if (real) return real;
  }
  return null;
}

/**
 * When a nameless contact overwrites a path-table peer, keep the peer announce alias
 * (and any custom rename) instead of falling back to the LXMF hash prefix.
 */
function preservePeerNamesOntoContact(
  hash: string,
  contactMerged: ReticulumPeer,
  existingPeer: ReticulumPeer | undefined,
): ReticulumPeer {
  const contactWire = reticulumRealDisplayName(hash, contactMerged.display_name);
  if (contactWire) {
    return {
      ...contactMerged,
      custom_display_name:
        contactMerged.custom_display_name ?? existingPeer?.custom_display_name ?? undefined,
    };
  }
  const peerWire = reticulumRealDisplayName(hash, existingPeer?.display_name);
  return {
    ...contactMerged,
    display_name: peerWire ?? contactMerged.display_name ?? null,
    custom_display_name:
      contactMerged.custom_display_name ?? existingPeer?.custom_display_name ?? undefined,
  };
}

function wirePeerToPeer(row: ReticulumPeerWireRow): ReticulumPeer {
  const publicKey =
    typeof row.public_key === 'string' && /^[0-9a-fA-F]{128}$/.test(row.public_key.trim())
      ? row.public_key.trim().toLowerCase()
      : null;
  return {
    destination_hash: row.destination_hash,
    display_name: row.display_name ?? null,
    hops: row.hops ?? null,
    last_seen: row.last_seen ?? null,
    interface: row.interface ?? null,
    path_hash: row.path_hash ?? null,
    via_hash: row.via_hash ?? null,
    ...(publicKey ? { public_key: publicKey } : {}),
  };
}

/** Sidecar wire contact → History hint. Contacts tab membership comes from SQLite `is_contact` only. */
function wireContactToHistoryHint(
  row: ReticulumContactWireRow,
  hopsByHash: Map<string, number>,
  ifaceByHash: Map<string, string>,
): ReticulumContact {
  const hash = normalizeHash(row.destination_hash);
  const lastHeard =
    typeof row.last_heard === 'number' && Number.isFinite(row.last_heard) && row.last_heard > 0
      ? Math.floor(row.last_heard)
      : 0;
  return {
    destination_hash: hash,
    display_name: row.display_name ?? null,
    last_heard: lastHeard,
    hops: hopsByHash.get(hash) ?? null,
    interface: ifaceByHash.get(hash) ?? null,
    favorited: Boolean(row.favorited),
    is_contact: false,
  };
}

function contactRowFromDb(
  hash: string,
  row: ReticulumDestinationDbRow,
  fromPeer: ReticulumPeer | undefined,
  dbByHash: Map<string, ReticulumDestinationDbRow>,
): ReticulumContact {
  const base = overlayDbMeta(
    {
      destination_hash: hash,
      display_name: row.display_name ?? fromPeer?.display_name ?? null,
      hops: fromPeer?.hops ?? null,
      interface: fromPeer?.interface ?? null,
      favorited: Boolean(row.favorited),
    },
    dbByHash,
  );
  return {
    ...base,
    last_heard: row.last_heard ?? 0,
    is_contact: dbRowIsContact(row),
  };
}

export function mergeReticulumPeerMaps(
  peers: ReticulumPeer[],
  contacts: ReticulumContact[],
  dbRows: ReticulumDestinationDbRow[],
  dismissedContactHashes: ReadonlySet<string> = new Set(),
  priorPeers: ReadonlyMap<string, ReticulumPeer> = new Map(),
): {
  peers: Map<string, ReticulumPeer>;
  contacts: Map<string, ReticulumContact>;
  history: Map<string, ReticulumContact>;
} {
  const dbByHash = new Map<string, ReticulumDestinationDbRow>();
  for (const row of dbRows) {
    dbByHash.set(normalizeHash(row.destination_hash), row);
  }

  const peerMap = new Map<string, ReticulumPeer>();
  for (const peer of peers) {
    const hash = normalizeHash(peer.destination_hash);
    const mergedPeer: ReticulumPeer = { ...peer, destination_hash: hash };
    // A forced refresh from /peers may omit last_seen or report an older route timestamp.
    // Keep the newer announce emission time learned optimistically.
    const priorSeen = priorPeers.get(hash)?.last_seen;
    const lastSeen = newestPeerLastSeen(mergedPeer.last_seen, priorSeen);
    if (lastSeen != null) mergedPeer.last_seen = lastSeen;
    peerMap.set(hash, overlayDbMeta(mergedPeer, dbByHash));
  }

  const contactMap = new Map<string, ReticulumContact>();
  const historyMap = new Map<string, ReticulumContact>();

  // Sidecar /contacts rows enrich peers + History; Contacts tab requires SQLite is_contact.
  for (const contact of contacts) {
    const hash = normalizeHash(contact.destination_hash);
    const existingPeer = peerMap.get(hash);
    const merged = preservePeerNamesOntoContact(
      hash,
      overlayDbMeta({ ...contact, destination_hash: hash }, dbByHash),
      existingPeer,
    );
    const dbRow = dbByHash.get(hash);
    const dbSaved = dbRow != null && dbRowIsContact(dbRow);
    const withFlags: ReticulumContact = {
      ...merged,
      last_heard: contact.last_heard,
      is_contact: dbSaved,
    };
    peerMap.set(hash, merged);
    // Default 0 from wire hints must not create History membership.
    if (typeof withFlags.last_heard === 'number' && withFlags.last_heard > 0) {
      historyMap.set(hash, withFlags);
    }
    if (dbSaved && !dismissedContactHashes.has(hash)) {
      contactMap.set(hash, { ...withFlags, is_contact: true });
    }
  }

  for (const [hash, row] of dbByHash) {
    if (!peerMap.has(hash)) {
      const priorSeen = priorPeers.get(hash)?.last_seen;
      peerMap.set(hash, {
        destination_hash: hash,
        display_name: row.display_name ?? null,
        hops: null,
        interface: null,
        favorited: Boolean(row.favorited),
        custom_display_name: row.display_name?.trim() ? row.display_name : undefined,
        ...(priorSeen != null ? { last_seen: priorSeen } : {}),
      });
    }

    const fromPeer = peerMap.get(hash);
    const hasHistory = typeof row.last_heard === 'number' && row.last_heard > 0;
    const saved = dbRowIsContact(row);
    if (!hasHistory && !saved) continue;

    const built = contactRowFromDb(hash, row, fromPeer, dbByHash);
    if (hasHistory && row.last_heard != null) {
      historyMap.set(hash, { ...historyMap.get(hash), ...built, last_heard: row.last_heard });
    }
    if (saved && !dismissedContactHashes.has(hash)) {
      const heard = built.last_heard || historyMap.get(hash)?.last_heard || 0;
      contactMap.set(hash, {
        ...contactMap.get(hash),
        ...built,
        last_heard: heard,
        is_contact: true,
      });
    }
  }

  return { peers: peerMap, contacts: contactMap, history: historyMap };
}

/** Normalize peer/probe timestamps to Unix seconds (wire and probe paths emit seconds). */
function peerTimestampSeconds(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 0;
  // Tolerate accidental millisecond timestamps from older in-memory rows.
  return value > 1e12 ? Math.floor(value / 1000) : Math.floor(value);
}

/** Newest valid timestamp wins so an older route/probe patch cannot roll last_seen back. */
function newestPeerLastSeen(
  first: number | null | undefined,
  second: number | null | undefined,
): number | null | undefined {
  const firstSec = peerTimestampSeconds(first);
  const secondSec = peerTimestampSeconds(second);
  if (firstSec === 0 && secondSec === 0) {
    return first === undefined && second === undefined ? undefined : null;
  }
  if (firstSec >= secondSec && firstSec > 0) return first ?? null;
  return second ?? null;
}

function capContactMapToNewest(
  map: Map<string, ReticulumContact>,
  max: number,
  keepHashes: ReadonlySet<string>,
): Map<string, ReticulumContact> {
  if (map.size <= max) return map;
  const sorted = [...map.entries()].sort(([aHash, a], [bHash, b]) => {
    const aKept = keepHashes.has(aHash) ? 1 : 0;
    const bKept = keepHashes.has(bHash) ? 1 : 0;
    if (aKept !== bKept) return bKept - aKept;
    const aSeen = peerTimestampSeconds(a.last_heard ?? a.last_seen);
    const bSeen = peerTimestampSeconds(b.last_heard ?? b.last_seen);
    return bSeen - aSeen;
  });
  return new Map(sorted.slice(0, max));
}

/** Keep newest peers/history by last seen/heard when the product destination cap is exceeded. */
export function capReticulumPeerMaps(
  peers: Map<string, ReticulumPeer>,
  contacts: Map<string, ReticulumContact>,
  history: Map<string, ReticulumContact> = new Map<string, ReticulumContact>(),
  max: number = MAX_MESH_ENTITY_CAP,
  keepHashes: Iterable<string> = [],
): {
  peers: Map<string, ReticulumPeer>;
  contacts: Map<string, ReticulumContact>;
  history: Map<string, ReticulumContact>;
} {
  const keep = new Set(keepHashes);
  const cappedHistory = capContactMapToNewest(history, max, keep);
  let cappedPeers = peers;
  if (peers.size > max) {
    const sorted = [...peers.entries()].sort(([aHash, a], [bHash, b]) => {
      const aKept = keep.has(aHash) ? 1 : 0;
      const bKept = keep.has(bHash) ? 1 : 0;
      if (aKept !== bKept) return bKept - aKept;
      const aSeen = peerTimestampSeconds(
        a.last_seen ?? (hasReticulumHistory(a) ? a.last_heard : null),
      );
      const bSeen = peerTimestampSeconds(
        b.last_seen ?? (hasReticulumHistory(b) ? b.last_heard : null),
      );
      return bSeen - aSeen;
    });
    cappedPeers = new Map(sorted.slice(0, max));
  }
  if (cappedPeers === peers && cappedHistory === history) {
    return { peers, contacts, history };
  }
  // Contacts are user-saved and survive path-table eviction; capped history rows get peer stubs.
  const withStubs = new Map(cappedPeers);
  for (const [hash, contact] of contacts) {
    if (!withStubs.has(hash)) withStubs.set(hash, contact);
  }
  for (const [hash, row] of cappedHistory) {
    if (!withStubs.has(hash)) withStubs.set(hash, row);
  }
  return { peers: withStubs, contacts, history: cappedHistory };
}

export function reticulumContactToMeshNode(contact: ReticulumContact): MeshNode {
  const nodeId = reticulumHashToNodeId(contact.destination_hash);
  registerReticulumDestinationHash(nodeId, contact.destination_hash);
  const label = peerDisplayName(contact);
  return {
    node_id: nodeId,
    reticulum_destination_hash: contact.destination_hash,
    long_name: label,
    short_name: label.slice(0, 4) || 'RT',
    hw_model: 'Reticulum',
    snr: 0,
    battery: 0,
    last_heard: contact.last_heard,
    latitude: null,
    longitude: null,
    favorited: Boolean(contact.favorited),
    hops_away: contact.hops ?? undefined,
    source: 'rf',
  };
}

export function reticulumContactToNodeRecord(contact: ReticulumContact): NodeRecord {
  const node = reticulumContactToMeshNode(contact);
  return {
    nodeId: node.node_id,
    longName: node.long_name ?? undefined,
    shortName: node.short_name ?? undefined,
    lastHeardAt: node.last_heard ?? undefined,
    hopsAway: node.hops_away,
    favorited: node.favorited,
    reticulumDestinationHash: contact.destination_hash,
  };
}

/**
 * Build a Chat/nodeStore row without replacing a real longName with a hash-prefix alias
 * after path/probe contact refresh.
 */
export function reticulumContactToNodeRecordPreservingLabel(
  contact: ReticulumContact,
  existing?: NodeRecord | null,
): NodeRecord {
  const record = reticulumContactToNodeRecord(contact);
  const hash = normalizeHash(contact.destination_hash);
  const nextLabel = record.longName?.trim() ?? '';
  const priorLabel = existing?.longName?.trim() ?? '';
  if (
    priorLabel &&
    !isReticulumHashPrefixAlias(hash, priorLabel) &&
    (!nextLabel || isReticulumHashPrefixAlias(hash, nextLabel))
  ) {
    return {
      ...record,
      longName: priorLabel,
      shortName: existing?.shortName?.trim() || priorLabel.slice(0, 4) || record.shortName,
    };
  }
  return record;
}

/** Build a node-store row for the local Reticulum identity (not in the peer/contact table). */
export function reticulumSelfIdentityToNodeRecord(
  lxmfHash: string,
  displayName: string | null | undefined,
): NodeRecord {
  const hash = lxmfHash.replace(/[^0-9a-f]/gi, '').toLowerCase();
  const nodeId = reticulumHashToNodeId(hash);
  registerReticulumDestinationHash(nodeId, hash);
  const label = displayName?.trim() || hash.slice(0, 12);
  return {
    nodeId,
    longName: label,
    shortName: label.slice(0, 4) || 'RT',
    reticulumDestinationHash: hash,
  };
}

const MAX_PENDING_PEER_PATCHES_PER_HASH = 8;

interface QueuedPeerPatch {
  patch: ReticulumPeer;
  /** True when compaction folded an interface transition so null path/via must clear stored route. */
  forceRouteClear?: boolean;
}

let pendingPeerPatches = new Map<string, QueuedPeerPatch[]>();
let peerPatchFlushTimer: ReturnType<typeof setTimeout> | null = null;
let lastFullSnapshotFingerprint: string | null = null;
/** Incremented on `clearPeers()` so an in-flight refresh cannot repopulate a cleared store. */
let peerStoreGeneration = 0;

function mergeIncrementalPeerPatch(
  existing: ReticulumPeer | undefined,
  patch: ReticulumPeer,
  hash: string,
): ReticulumPeer {
  if (!existing) {
    return { ...patch, destination_hash: hash };
  }
  const routeMerged = mergeReticulumPeerRouteFields(existing, patch);
  const publicKey = patch.public_key ?? existing.public_key;
  return {
    ...existing,
    ...routeMerged,
    destination_hash: hash,
    display_name: patch.display_name ?? existing.display_name ?? null,
    ...(publicKey ? { public_key: publicKey } : {}),
    ...(patch.favorited != null ? { favorited: patch.favorited } : {}),
    ...(patch.custom_display_name !== undefined
      ? { custom_display_name: patch.custom_display_name }
      : {}),
  };
}

export const useReticulumPeerStore = create<ReticulumPeerStoreState>((set, get) => ({
  peers: new Map(),
  contacts: new Map(),
  history: new Map(),
  peerAppearanceByHash: new Map(),
  lastRefreshAt: null,
  peersRevision: 0,
  dismissedContactHashes: loadDismissedContactHashes(),

  replacePeers: (peers) => {
    set((s) => {
      const next = new Map(s.peers);
      for (const peer of peers) {
        const hash = normalizeHash(peer.destination_hash);
        const existing = next.get(hash);
        next.set(hash, { ...existing, ...peer, destination_hash: hash });
      }
      const capped = capReticulumPeerMaps(
        next,
        s.contacts,
        s.history,
        readReticulumDestinationCap(),
      );
      return {
        peers: capped.peers,
        contacts: capped.contacts,
        history: capped.history,
        lastRefreshAt: Date.now(),
        peersRevision: s.peersRevision + 1,
      };
    });
  },

  replaceContacts: (contacts) => {
    set((s) => {
      const contactMap = new Map<string, ReticulumContact>();
      const peerMap = new Map(s.peers);
      for (const contact of contacts) {
        const hash = normalizeHash(contact.destination_hash);
        contactMap.set(hash, { ...contact, destination_hash: hash, is_contact: true });
        peerMap.set(hash, { ...peerMap.get(hash), ...contact, destination_hash: hash });
      }
      const capped = capReticulumPeerMaps(
        peerMap,
        contactMap,
        s.history,
        readReticulumDestinationCap(),
      );
      return {
        contacts: capped.contacts,
        peers: capped.peers,
        history: capped.history,
        lastRefreshAt: Date.now(),
        peersRevision: s.peersRevision + 1,
      };
    });
  },

  stampHistoryPeer: (hash, patch) => {
    const key = normalizeHash(hash);
    const lastHeard =
      typeof patch.last_heard === 'number' && Number.isFinite(patch.last_heard)
        ? Math.max(0, Math.floor(patch.last_heard))
        : 0;
    set((s) => {
      const livePeer = s.peers.get(key);
      const prior =
        s.history.get(key) ??
        s.contacts.get(key) ??
        (hasReticulumHistory(livePeer) ? livePeer : undefined);
      const displayName =
        patch.display_name !== undefined
          ? patch.display_name
          : (prior?.custom_display_name ?? prior?.display_name ?? null);
      const row: ReticulumContact = {
        destination_hash: key,
        display_name: displayName,
        custom_display_name: prior?.custom_display_name,
        hops: livePeer?.hops ?? null,
        interface: livePeer?.interface ?? null,
        favorited: Boolean(prior?.favorited ?? livePeer?.favorited),
        last_seen: livePeer?.last_seen ?? prior?.last_seen,
        last_heard: Math.max(prior?.last_heard ?? 0, lastHeard),
        is_contact: s.contacts.has(key) ? true : prior?.is_contact,
      };
      const history = new Map(s.history);
      history.set(key, row);
      const peers = new Map(s.peers);
      // Preserve live path metadata; stamp history-owned fields via contact spread.
      peers.set(key, {
        ...(livePeer ?? {}),
        ...row,
        destination_hash: key,
        hops: livePeer?.hops ?? row.hops,
        interface: livePeer?.interface ?? row.interface,
        last_seen: livePeer?.last_seen ?? row.last_seen,
        path_hash: livePeer?.path_hash,
        via_hash: livePeer?.via_hash,
        path_hops: livePeer?.path_hops,
      });
      const contacts = new Map(s.contacts);
      const saved = contacts.get(key);
      if (saved) {
        contacts.set(key, { ...saved, ...row, is_contact: true });
      }
      const capped = capReticulumPeerMaps(peers, contacts, history, readReticulumDestinationCap(), [
        key,
      ]);
      return {
        history: capped.history,
        peers: capped.peers,
        contacts: capped.contacts,
        peersRevision: s.peersRevision + 1,
      };
    });
  },

  updatePeer: (hash, partial) => {
    const key = normalizeHash(hash);
    if (!key) return;
    set((s) => {
      const contact = s.contacts.get(key);
      const hist = s.history.get(key);
      const existing = s.peers.get(key);
      // Seed from contact/history so probe/path can patch contact-only hashes.
      const seed = existing ?? contact ?? hist ?? { destination_hash: key };
      const peers = new Map(s.peers);
      peers.set(key, { ...seed, ...partial, destination_hash: key });
      const contacts = new Map(s.contacts);
      if (contact) {
        contacts.set(key, { ...contact, ...partial, destination_hash: key });
      }
      const history = new Map(s.history);
      if (hist) {
        history.set(key, { ...hist, ...partial, destination_hash: key });
      }
      const capped = capReticulumPeerMaps(peers, contacts, history, readReticulumDestinationCap(), [
        key,
      ]);
      return {
        peers: capped.peers,
        contacts: capped.contacts,
        history: capped.history,
        peersRevision: s.peersRevision + 1,
      };
    });
  },

  toggleFavorite: async (hash, favorited) => {
    const key = normalizeHash(hash);
    const peer = get().peers.get(key);
    const previousFavorited = peer?.favorited;
    get().updatePeer(key, { favorited });
    try {
      await window.electronAPI.db.upsertReticulumDestination({
        destination_hash: key,
        display_name: peer?.custom_display_name ?? peer?.display_name ?? null,
        favorited,
      });
    } catch (e) {
      if (previousFavorited !== undefined) {
        get().updatePeer(key, { favorited: previousFavorited });
      } else {
        get().updatePeer(key, { favorited: !favorited });
      }
      console.warn('mcL1445 [reticulumPeerStore] toggleFavorite ' + errLikeToLogString(e));
      throw e;
    }
  },

  setCustomDisplayName: async (hash, name) => {
    const key = normalizeHash(hash);
    const trimmed = name?.trim() || null;
    const seed = get().peers.get(key) ?? get().contacts.get(key) ?? get().history.get(key);
    const previousCustomDisplayName = seed?.custom_display_name;
    get().updatePeer(key, { custom_display_name: trimmed });
    const peer = get().peers.get(key);
    try {
      await window.electronAPI.db.upsertReticulumDestination({
        destination_hash: key,
        display_name: trimmed,
        favorited: peer?.favorited ?? false,
        last_heard: hasReticulumHistory(peer) ? peer.last_heard : undefined,
      });
    } catch (e) {
      get().updatePeer(key, { custom_display_name: previousCustomDisplayName });
      console.warn('mcL1446 [reticulumPeerStore] setCustomDisplayName ' + errLikeToLogString(e));
      throw e;
    }
  },

  saveContact: async (hash, patch) => {
    const key = normalizeHash(hash);
    if (!key) throw new Error('invalid reticulum destination hash');
    const wasDismissed = get().dismissedContactHashes.has(key);
    const priorContact = get().contacts.get(key);
    const priorPeer = get().peers.get(key);
    const peer = get().getPeer(key);
    const label = patch?.display_name ?? peer?.custom_display_name ?? peer?.display_name ?? null;
    const lastHeard = Math.max(
      Math.floor(patch?.last_heard ?? Date.now() / 1000),
      priorContact?.last_heard ?? 0,
    );
    // A manual save must override a prior Remove (the dismissal set otherwise filters the
    // contact out of every future refresh, which looks like "Save as contact did nothing").
    get().restoreDismissedContact(key);
    set((s) => {
      const contacts = new Map(s.contacts);
      const peers = new Map(s.peers);
      const existing = contacts.get(key);
      const contact: ReticulumContact = {
        ...existing,
        destination_hash: key,
        display_name: label ?? existing?.display_name ?? null,
        custom_display_name: existing?.custom_display_name ?? peer?.custom_display_name,
        last_heard: lastHeard,
        is_contact: true,
        hops: peer?.hops ?? existing?.hops ?? null,
        interface: peer?.interface ?? existing?.interface ?? null,
        favorited: peer?.favorited ?? existing?.favorited ?? false,
      };
      contacts.set(key, contact);
      peers.set(key, { ...peers.get(key), ...contact, destination_hash: key });
      return { contacts, peers, peersRevision: s.peersRevision + 1 };
    });
    try {
      await window.electronAPI.db.upsertReticulumDestination({
        destination_hash: key,
        ...(label ? { display_name: label } : {}),
        last_heard: lastHeard,
        is_contact: true,
        // Preserve an existing star; only send it when the peer store knows the value.
        ...(peer?.favorited !== undefined ? { favorited: peer.favorited } : {}),
      });
    } catch (e) {
      set((s) => {
        const contacts = new Map(s.contacts);
        if (priorContact) {
          const currentContact = contacts.get(key);
          const currentCustomName = currentContact?.custom_display_name;
          contacts.set(key, {
            ...priorContact,
            // Keep a rename that landed while the contact write was pending.
            custom_display_name:
              currentContact && currentCustomName !== priorContact.custom_display_name
                ? currentCustomName
                : priorContact.custom_display_name,
          });
        } else {
          contacts.delete(key);
        }
        const peers = new Map(s.peers);
        if (priorPeer) {
          const current = peers.get(key);
          const merged = mergeReticulumPeerRouteFields(priorPeer, current);
          const currentCustomName = current?.custom_display_name;
          peers.set(key, {
            ...merged,
            // Keep a rename that landed while the contact write was pending.
            custom_display_name:
              current && currentCustomName !== priorPeer.custom_display_name
                ? currentCustomName
                : priorPeer.custom_display_name,
            favorited: current?.favorited ?? priorPeer.favorited,
          });
        } else {
          // The peer row existed only because of the optimistic insert.
          peers.delete(key);
        }
        return { contacts, peers, peersRevision: s.peersRevision + 1 };
      });
      if (wasDismissed) {
        const dismissed = new Set(get().dismissedContactHashes);
        dismissed.add(key);
        persistDismissedContactHashes(dismissed);
        set({ dismissedContactHashes: dismissed });
      }
      console.warn('mcL1561 [reticulumPeerStore] saveContact ' + errLikeToLogString(e));
      throw e;
    }
  },

  removeContact: async (hash) => {
    const key = normalizeHash(hash);
    const wasDismissed = get().dismissedContactHashes.has(key);
    const priorContact = get().contacts.get(key);
    const dismissed = new Set(get().dismissedContactHashes);
    dismissed.add(key);
    persistDismissedContactHashes(dismissed);
    set((s) => {
      const contacts = new Map(s.contacts);
      contacts.delete(key);
      return { contacts, dismissedContactHashes: dismissed };
    });
    try {
      // Clear saved-contact flag only — keep History last_heard / peer meta.
      await window.electronAPI.db.upsertReticulumDestination({
        destination_hash: key,
        is_contact: false,
      });
    } catch (e) {
      const restoredDismissed = new Set(get().dismissedContactHashes);
      if (wasDismissed) restoredDismissed.add(key);
      else restoredDismissed.delete(key);
      persistDismissedContactHashes(restoredDismissed);
      set((s) => {
        const contacts = new Map(s.contacts);
        if (priorContact) contacts.set(key, priorContact);
        else contacts.delete(key);
        return { contacts, dismissedContactHashes: restoredDismissed };
      });
      console.warn('mcL1447 [reticulumPeerStore] removeContact db ' + errLikeToLogString(e));
      throw e;
    }
  },

  clearAllContacts: async () => {
    // Durable clears first — only demote UI after sidecar + SQLite succeed so a
    // partial failure does not leave Contacts empty while DB/sidecar still hold rows.
    let clearedSidecar: number;
    try {
      const body = (await window.electronAPI.reticulum.proxyDelete('/api/v1/contacts')) as {
        ok?: boolean;
        cleared?: number;
        error?: string;
      };
      if (body?.ok === false) {
        throw new Error(body.error ?? 'sidecar clear contacts failed');
      }
      clearedSidecar = typeof body?.cleared === 'number' ? body.cleared : 0;
    } catch (e) {
      console.warn(
        'mcL1448 [reticulumPeerStore] clearAllContacts sidecar ' + errLikeToLogString(e),
      );
      throw e;
    }

    let clearedDb: number;
    try {
      const result = await window.electronAPI.db.clearReticulumContactDestinations();
      clearedDb = result.changes ?? 0;
    } catch (e) {
      console.warn('mcL1449 [reticulumPeerStore] clearAllContacts db ' + errLikeToLogString(e));
      // Sidecar already cleared — reconcile UI from canonical sources so retry is safe.
      try {
        await refreshReticulumPeersFromSidecar();
      } catch (refreshErr) {
        console.warn(
          'mcL1450 [reticulumPeerStore] clearAllContacts refresh after db fail ' +
            errLikeToLogString(refreshErr),
        );
      }
      throw e;
    }

    set((s) => {
      const peers = new Map(s.peers);
      for (const [hash, contact] of s.contacts) {
        const existing = peers.get(hash);
        if (existing) {
          peers.set(hash, {
            ...existing,
            display_name: existing.display_name ?? contact.display_name ?? null,
            custom_display_name: existing.custom_display_name ?? contact.custom_display_name,
            favorited: existing.favorited || contact.favorited,
            last_seen: existing.last_seen ?? contact.last_heard ?? null,
          });
        } else {
          peers.set(hash, {
            destination_hash: hash,
            display_name: contact.display_name ?? null,
            custom_display_name: contact.custom_display_name,
            hops: contact.hops ?? null,
            interface: contact.interface ?? null,
            favorited: Boolean(contact.favorited),
            last_seen: contact.last_heard ?? null,
          });
        }
      }
      // History map keeps last_heard rows; only demote Contacts membership.
      return { peers, contacts: new Map() };
    });

    const emptyDismissed = new Set<string>();
    persistDismissedContactHashes(emptyDismissed);
    set({ dismissedContactHashes: emptyDismissed });

    try {
      await refreshReticulumPeersFromSidecar();
    } catch (e) {
      console.warn(
        'mcL1451 [reticulumPeerStore] clearAllContacts refresh ' + errLikeToLogString(e),
      );
    }

    return { clearedSidecar, clearedDb };
  },

  restoreDismissedContact: (hash) => {
    const key = normalizeHash(hash);
    const dismissed = new Set(get().dismissedContactHashes);
    if (!dismissed.has(key)) return;
    dismissed.delete(key);
    persistDismissedContactHashes(dismissed);
    set({ dismissedContactHashes: dismissed });
  },

  hydratePeerAppearancesFromDb: async () => {
    try {
      const rows =
        (await window.electronAPI.db.getReticulumDestinations()) as ReticulumDestinationDbRow[];
      set({
        peerAppearanceByHash: trimMapToMaxSize(appearancesFromDbRows(rows), MAX_MESH_ENTITY_CAP),
      });
    } catch (e) {
      console.warn('mcL1452 [reticulumPeerStore] hydratePeerAppearances ' + errLikeToLogString(e));
    }
  },

  patchPeerAppearance: (hash, appearance) => {
    const key = normalizeHash(hash);
    set((s) => {
      const next = new Map(s.peerAppearanceByHash);
      next.set(key, { ...next.get(key), ...appearance });
      return {
        peerAppearanceByHash: trimMapToMaxSizeKeeping(next, MAX_MESH_ENTITY_CAP, [key]),
      };
    });
  },

  getPeer: (hash) => {
    const key = normalizeHash(hash);
    const live = get().peers.get(key);
    const base = get().contacts.get(key) ?? get().history.get(key) ?? live;
    if (!base) return undefined;
    if (base === live) return base;
    return mergeReticulumPeerRouteFields(base, live);
  },

  getDisplayName: (peer) => peerDisplayName(peer),

  isContact: (hash) => get().contacts.has(normalizeHash(hash)),

  clearPeers: () => {
    pendingPeerPatches = new Map();
    if (peerPatchFlushTimer != null) {
      clearTimeout(peerPatchFlushTimer);
      peerPatchFlushTimer = null;
    }
    lastFullSnapshotFingerprint = null;
    peerStoreGeneration += 1;
    set({
      peers: new Map(),
      contacts: new Map(),
      history: new Map(),
      peerAppearanceByHash: new Map(),
      lastRefreshAt: null,
      peersRevision: 0,
    });
  },
}));

/** Refresh the eager store cache after recovering browser preferences from SQLite. */
export function hydrateReticulumDismissedContacts(): void {
  useReticulumPeerStore.setState({ dismissedContactHashes: loadDismissedContactHashes() });
}

/** Route fields from an active (or first usable) `/paths` slot onto the peer store. */
export function applyReticulumPeerActivePathSlot(
  hash: string,
  pathsResult: {
    ok: boolean;
    paths: ReticulumPathSlot[];
  },
): boolean {
  if (!pathsResult.ok || pathsResult.paths.length === 0) return false;
  const slot = activeReticulumPathSlot(pathsResult.paths);
  if (!slot) return false;
  const via = slot.via_hash?.trim() ? slot.via_hash.trim().toLowerCase() : null;
  const store = useReticulumPeerStore.getState();
  const existing = store.getPeer(hash);
  const base = existing ?? { destination_hash: hash };
  // Null/missing slot fields must not wipe known-good route data (same as peer patches).
  const merged = mergeReticulumPeerRouteFields(base, {
    destination_hash: hash,
    hops: slot.hops,
    interface: slot.interface,
    path_hash: via,
    via_hash: via,
    last_seen: slot.timestamp ?? undefined,
  });
  store.updatePeer(hash, {
    hops: merged.hops,
    interface: merged.interface,
    path_hash: merged.path_hash,
    via_hash: merged.via_hash,
    last_seen: merged.last_seen,
  });
  return true;
}

/** Test helper — flush/reset announce patch buffer. */
export function resetReticulumPeerPatchBufferForTests(): void {
  pendingPeerPatches = new Map();
  if (peerPatchFlushTimer != null) {
    clearTimeout(peerPatchFlushTimer);
    peerPatchFlushTimer = null;
  }
  lastFullSnapshotFingerprint = null;
  peerStoreGeneration += 1;
}

function compactQueuedPeerPatches(
  first: QueuedPeerPatch,
  second: QueuedPeerPatch,
  hash: string,
): QueuedPeerPatch {
  const routeMoved =
    first.patch.interface != null &&
    second.patch.interface != null &&
    first.patch.interface !== second.patch.interface;
  const merged = mergeIncrementalPeerPatch(first.patch, second.patch, hash);
  const forceRouteClear =
    first.forceRouteClear === true || second.forceRouteClear === true || routeMoved;
  return forceRouteClear ? { patch: merged, forceRouteClear: true } : { patch: merged };
}

function enqueuePendingPeerPatches(peers: readonly ReticulumPeer[]): void {
  for (const peer of peers) {
    const hash = normalizeHash(peer.destination_hash);
    if (!hash) continue;
    const queue = pendingPeerPatches.get(hash);
    if (queue && queue.length > 0) {
      const last = queue[queue.length - 1];
      if (last.patch.interface === peer.interface) {
        queue[queue.length - 1] = compactQueuedPeerPatches(last, { patch: peer }, hash);
      } else {
        queue.push({ patch: peer });
        if (queue.length > MAX_PENDING_PEER_PATCHES_PER_HASH) {
          // Fold the oldest two entries while preserving explicit route-clear semantics.
          queue.splice(0, 2, compactQueuedPeerPatches(queue[0], queue[1], hash));
        }
      }
      setWithMaxSize(pendingPeerPatches, hash, queue, MAX_MESH_ENTITY_CAP);
    } else {
      setWithMaxSize(pendingPeerPatches, hash, [{ patch: peer }], MAX_MESH_ENTITY_CAP);
    }
  }
}

function flushPendingPeerPatches(): void {
  peerPatchFlushTimer = null;
  if (pendingPeerPatches.size === 0) return;
  const batch = pendingPeerPatches;
  pendingPeerPatches = new Map();
  const max = readReticulumDestinationCap();
  useReticulumPeerStore.setState((s) => {
    const next = new Map(s.peers);
    const contacts = new Map(s.contacts);
    const history = new Map(s.history);
    for (const [hash, entries] of batch) {
      let current = next.get(hash);
      for (const entry of entries) {
        const base =
          entry.forceRouteClear && current
            ? { ...current, path_hash: null, via_hash: null }
            : current;
        current = mergeIncrementalPeerPatch(base, entry.patch, hash);
      }
      if (!current) continue;
      next.set(hash, current);
      const contact = contacts.get(hash);
      if (contact) {
        contacts.set(hash, mergeReticulumPeerRouteFields(contact, current));
      }
      const hist = history.get(hash);
      if (hist) {
        history.set(hash, mergeReticulumPeerRouteFields(hist, current));
      }
    }
    const capped =
      next.size > max + NODE_STORE_TRIM_SLACK || history.size > max
        ? capReticulumPeerMaps(next, contacts, history, max)
        : { peers: next, contacts, history };
    return {
      peers: capped.peers,
      contacts: capped.contacts,
      history: capped.history,
      lastRefreshAt: Date.now(),
      peersRevision: s.peersRevision + 1,
    };
  });
}

/** Buffer a peer upsert; flushes every {@link RETICULUM_PEER_PATCH_FLUSH_MS}. */
export function bufferReticulumPeerPatches(peers: ReticulumPeer[]): void {
  enqueuePendingPeerPatches(peers);
  peerPatchFlushTimer ??= setTimeout(flushPendingPeerPatches, RETICULUM_PEER_PATCH_FLUSH_MS);
}

/** Immediately apply patches (tests / rare paths). */
export function applyReticulumPeerPatchesNow(peers: ReticulumPeer[]): void {
  enqueuePendingPeerPatches(peers);
  if (peerPatchFlushTimer != null) {
    clearTimeout(peerPatchFlushTimer);
    peerPatchFlushTimer = null;
  }
  flushPendingPeerPatches();
}

function wireString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function wireFiniteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function normalizeWirePublicKey(value: unknown): string | null {
  const raw = (wireString(value) ?? '').trim();
  return raw && /^[0-9a-fA-F]{128}$/.test(raw) ? raw.toLowerCase() : null;
}

function peerFromWirePatch(row: unknown): ReticulumPeer | null {
  if (!row || typeof row !== 'object') return null;
  const p = row as Record<string, unknown>;
  const rawHash = wireString(p.destination_hash);
  if (!rawHash) return null;
  const hash = normalizeHash(rawHash);
  if (!hash) return null;
  const displayNameRaw = (wireString(p.display_name) ?? '').trim();
  const display_name = displayNameRaw
    ? (sanitizeReticulumDisplayName(displayNameRaw) ?? null)
    : null;
  const hopsRaw = wireFiniteNumber(p.hops);
  const hops = hopsRaw == null ? null : Math.trunc(hopsRaw);
  const last_seen = wireFiniteNumber(p.last_seen) ?? Date.now();
  const public_key = normalizeWirePublicKey(p.public_key);
  return {
    destination_hash: hash,
    display_name,
    hops,
    last_seen,
    interface: wireString(p.interface),
    path_hash: wireString(p.path_hash),
    via_hash: wireString(p.via_hash),
    ...(public_key ? { public_key } : {}),
  };
}

/** Apply `peers_updated` incremental patches (or hash-only added list). */
export function applyReticulumPeersUpdatedPatches(payload: unknown): void {
  if (!payload || typeof payload !== 'object') return;
  const p = payload as Record<string, unknown>;
  const patches: ReticulumPeer[] = [];
  if (Array.isArray(p.patches)) {
    for (const row of p.patches) {
      const peer = peerFromWirePatch(row);
      if (peer) patches.push(peer);
    }
  }
  if (patches.length === 0 && Array.isArray(p.added)) {
    for (const hash of p.added) {
      if (typeof hash !== 'string') continue;
      const peer = peerFromWirePatch({ destination_hash: hash, last_seen: Date.now() });
      if (peer) patches.push(peer);
    }
  }
  // Probe / path-request single-hash events — seed/touch without a full dump.
  if (patches.length === 0 && typeof p.hash === 'string' && p.hash.trim()) {
    const peer = peerFromWirePatch({
      destination_hash: p.hash,
      last_seen: typeof p.last_seen === 'number' ? p.last_seen : Date.now(),
      hops: typeof p.hops === 'number' ? p.hops : undefined,
      interface: typeof p.interface === 'string' ? p.interface : undefined,
    });
    if (peer) patches.push(peer);
  }
  if (patches.length === 0) return;
  bufferReticulumPeerPatches(patches);
  for (const peer of patches) {
    registerReticulumDestinationHash(
      reticulumHashToNodeId(peer.destination_hash),
      peer.destination_hash,
    );
  }
}

function fingerprintPeerSnapshot(
  peers: ReticulumPeer[],
  contactsLen: number,
  history: Iterable<ReticulumContact>,
): string {
  const n = peers.length;
  let sample = '';
  if (n > 0) {
    const step = Math.max(1, Math.floor(n / 8));
    const pushSample = (p: ReticulumPeer) => {
      sample += p.destination_hash.slice(0, 8);
      sample += `:${p.hops ?? ''}`;
      sample += `:${p.last_seen ?? ''}`;
      sample += `:${p.interface ?? ''}`;
      sample += `:${p.via_hash?.slice(0, 8) ?? ''}`;
      sample += `:${p.display_name ?? ''};`;
    };
    for (let i = 0; i < n; i += step) {
      pushSample(peers[i]);
    }
    pushSample(peers[n - 1]);
  }
  let historyLen = 0;
  let historyMax = 0;
  let historySample = '';
  for (const row of history) {
    historyLen += 1;
    const heard = row.last_heard ?? 0;
    if (heard > historyMax) historyMax = heard;
    if (historyLen <= 8 || historyLen === 1) {
      historySample += `${row.destination_hash.slice(0, 8)}:${heard};`;
    }
  }
  return `${n}:${contactsLen}:${historyLen}:${historyMax}:${sample}:${historySample}`;
}

/** Resolve LXMF destination hash for a numeric node id (registry, node store, contacts/history/peers). */
export function reticulumHashForNodeId(nodeId: number): string | null {
  const registered = resolveReticulumDestinationHash(nodeId);
  if (registered) return registered;
  const identityId =
    getIdentityIdForProtocol('reticulum') ?? getOfflineIdentityIdForProtocol('reticulum');
  const nodeRecord = useNodeStore.getState().nodes[identityId]?.[nodeId];
  if (nodeRecord?.reticulumDestinationHash) {
    registerReticulumDestinationHash(nodeId, nodeRecord.reticulumDestinationHash);
    return nodeRecord.reticulumDestinationHash;
  }
  const { contacts, history, peers } = useReticulumPeerStore.getState();
  // Same precedence as getPeer: contacts → history → peers.
  for (const map of [contacts, history, peers] as const) {
    for (const row of map.values()) {
      const hash = row.destination_hash;
      if (reticulumHashToNodeId(hash) === nodeId) {
        registerReticulumDestinationHash(nodeId, hash);
        return hash;
      }
    }
  }
  return null;
}

export const RETICULUM_PEER_REFRESH_MS = 30_000;

/** Optimistic Peers-tab row(s) from an `announce.received` WS payload (single or batched). */
export function applyReticulumAnnounceReceivedOptimistic(payload: unknown): void {
  if (!payload || typeof payload !== 'object') return;
  const p = payload as Record<string, unknown>;
  const rows: unknown[] = Array.isArray(p.announces) ? p.announces : [p];
  const nowSec = Math.floor(Date.now() / 1000);
  const peers: ReticulumPeer[] = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const wire = row as Record<string, unknown>;
    // Prefer the announcer's emission time (seconds) over receipt time so a
    // cached announce in a path response does not look freshly heard.
    const emitted =
      typeof wire.emitted === 'number' && Number.isFinite(wire.emitted) && wire.emitted > 0
        ? Math.floor(wire.emitted)
        : null;
    const lastSeen =
      typeof wire.last_seen === 'number' && Number.isFinite(wire.last_seen)
        ? wire.last_seen
        : nowSec;
    const peer = peerFromWirePatch({
      ...wire,
      last_seen: emitted ?? lastSeen,
    });
    if (!peer) continue;
    peers.push(peer);
    registerReticulumDestinationHash(
      reticulumHashToNodeId(peer.destination_hash),
      peer.destination_hash,
    );
  }
  if (peers.length > 0) {
    bufferReticulumPeerPatches(peers);
  }
}

function appearancesFromDbRows(
  dbRows: ReticulumDestinationDbRow[],
): Map<string, ReticulumPeerAppearance> {
  const next = new Map<string, ReticulumPeerAppearance>();
  for (const row of dbRows) {
    if (!row.destination_hash) continue;
    if (row.icon_name == null && row.icon_color == null) continue;
    next.set(normalizeHash(row.destination_hash), {
      icon_name: row.icon_name,
      icon_color: row.icon_color,
    });
  }
  return next;
}

/** DB appearance wins; keep prior in-memory icons when the DB row is missing them. */
export function mergePeerAppearancesFromDb(
  fromDb: Map<string, ReticulumPeerAppearance>,
  prior: Map<string, ReticulumPeerAppearance>,
): Map<string, ReticulumPeerAppearance> {
  const next = new Map(fromDb);
  for (const [hash, appearance] of prior) {
    if (next.has(hash)) continue;
    if (appearance.icon_name != null || appearance.icon_color != null) {
      next.set(hash, appearance);
    }
  }
  return next;
}

/** Single-flight + trailing coalesce so a slow older snapshot cannot overwrite a newer one. */
let peerRefreshInFlight: Promise<ReticulumContact[]> | null = null;
let peerRefreshPendingRerun = false;
/** OR of forceRefresh across coalesced callers (manual Refresh must not soften to cache). */
let peerRefreshPendingForce = false;
/** AND of skipNomad across coalesced callers (any non-skip wins). */
let peerRefreshPendingSkipNomad = true;

/** Test helper — reset peer-refresh coalesce state. */
export function resetReticulumPeerRefreshSingleFlightForTests(): void {
  peerRefreshInFlight = null;
  peerRefreshPendingRerun = false;
  peerRefreshPendingForce = false;
  peerRefreshPendingSkipNomad = true;
}

export interface RefreshReticulumPeersOptions {
  /** Force live GetPathTable (`?refresh=1`) — required for manual Refresh. */
  forceRefresh?: boolean;
  /** Skip Nomad nodes overlay (large-mesh timer refresh). */
  skipNomad?: boolean;
}

async function refreshReticulumPeersFromSidecarOnce(
  opts: RefreshReticulumPeersOptions = {},
): Promise<ReticulumContact[]> {
  const startGeneration = peerStoreGeneration;
  const peersPath = opts.forceRefresh ? '/api/v1/peers?refresh=1' : '/api/v1/peers';
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const [contactsBody, peersBody, dbRows, nomadBody] = await Promise.all([
    window.electronAPI.reticulum.proxyGet('/api/v1/contacts') as Promise<{
      contacts?: ReticulumContactWireRow[];
    }>,
    window.electronAPI.reticulum.proxyGet(peersPath) as Promise<{
      peers?: ReticulumPeerWireRow[];
    }>,
    window.electronAPI.db.getReticulumDestinations() as Promise<ReticulumDestinationDbRow[]>,
    opts.skipNomad
      ? Promise.resolve({
          nodes: [] as { destination_hash: string; display_name?: string | null }[],
        })
      : (window.electronAPI.reticulum.proxyGet('/api/v1/nomadnetwork/nodes') as Promise<{
          nodes?: { destination_hash: string; display_name?: string | null }[];
        }>),
  ]);

  // A newer request arrived or peers were cleared while we were fetching — skip applying this stale snapshot.
  if (peerRefreshPendingRerun || peerStoreGeneration !== startGeneration) {
    return [...useReticulumPeerStore.getState().contacts.values()];
  }

  const nomadNameByHash = new Map<string, string>();
  for (const node of nomadBody.nodes ?? []) {
    const name = node.display_name?.trim();
    if (!name) continue;
    nomadNameByHash.set(normalizeHash(node.destination_hash), name);
  }

  const hopsByHash = new Map<string, number>();
  const ifaceByHash = new Map<string, string>();
  for (const peer of peersBody.peers ?? []) {
    const hash = normalizeHash(peer.destination_hash);
    if (peer.hops != null) hopsByHash.set(hash, peer.hops);
    if (peer.interface) ifaceByHash.set(hash, peer.interface);
  }

  const priorPeers = useReticulumPeerStore.getState().peers;
  const wirePeers = (peersBody.peers ?? []).map((row) => {
    const peer = wirePeerToPeer(row);
    const hash = normalizeHash(peer.destination_hash);
    const prior = priorPeers.get(hash);
    const display_name = resolveEnrichedDisplayName(hash, [
      peer.display_name,
      prior?.custom_display_name,
      prior?.display_name,
      nomadNameByHash.get(hash),
    ]);
    return { ...peer, display_name };
  });
  const peerNameByHash = new Map<string, string>();
  for (const peer of wirePeers) {
    const hash = normalizeHash(peer.destination_hash);
    const name = reticulumRealDisplayName(hash, peer.display_name);
    if (name) peerNameByHash.set(hash, name);
  }
  const priorContacts = useReticulumPeerStore.getState().contacts;
  const wireContacts = (contactsBody.contacts ?? []).map((row) => {
    const contact = wireContactToHistoryHint(row, hopsByHash, ifaceByHash);
    const hash = normalizeHash(contact.destination_hash);
    const prior = priorContacts.get(hash) ?? priorPeers.get(hash);
    const display_name = resolveEnrichedDisplayName(hash, [
      contact.display_name,
      prior?.custom_display_name,
      prior?.display_name,
      peerNameByHash.get(hash),
      nomadNameByHash.get(hash),
    ]);
    return { ...contact, destination_hash: hash, display_name };
  });

  const dismissed = useReticulumPeerStore.getState().dismissedContactHashes;
  const merged = mergeReticulumPeerMaps(
    wirePeers,
    wireContacts,
    dbRows ?? [],
    dismissed,
    useReticulumPeerStore.getState().peers,
  );
  const cap = readReticulumDestinationCap();
  const { peers, contacts, history } = capReticulumPeerMaps(
    merged.peers,
    merged.contacts,
    merged.history,
    cap,
  );
  const peerAppearanceByHash = trimMapToMaxSize(
    mergePeerAppearancesFromDb(
      appearancesFromDbRows(dbRows ?? []),
      useReticulumPeerStore.getState().peerAppearanceByHash,
    ),
    MAX_MESH_ENTITY_CAP,
  );

  const fingerprint = fingerprintPeerSnapshot([...peers.values()], contacts.size, history.values());
  if (fingerprint === lastFullSnapshotFingerprint && !opts.forceRefresh) {
    const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - started;
    if (elapsed > 2000) {
      console.debug(
        `[reticulumPeerStore] refresh skipped unchanged snapshot in ${Math.round(elapsed)}ms (peers=${peers.size})`,
      );
    }
    return [...contacts.values()];
  }
  if (peerStoreGeneration !== startGeneration) {
    return [...useReticulumPeerStore.getState().contacts.values()];
  }
  lastFullSnapshotFingerprint = fingerprint;

  useReticulumPeerStore.setState((s) => ({
    peers,
    contacts,
    history,
    peerAppearanceByHash,
    lastRefreshAt: Date.now(),
    peersRevision: s.peersRevision + 1,
  }));

  // Chat/DM identity path — history + contacts. Path-table peers register on demand from the panel.
  for (const row of history.values()) {
    registerReticulumDestinationHash(
      reticulumHashToNodeId(row.destination_hash),
      row.destination_hash,
    );
  }
  for (const contact of contacts.values()) {
    registerReticulumDestinationHash(
      reticulumHashToNodeId(contact.destination_hash),
      contact.destination_hash,
    );
  }

  const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - started;
  if (elapsed > 2000) {
    console.debug(
      `[reticulumPeerStore] full refresh ${Math.round(elapsed)}ms peers=${peers.size} force=${Boolean(opts.forceRefresh)}`,
    );
  }

  return [...contacts.values()];
}

/** Fetch sidecar peers/contacts, overlay SQLite + nomad announce names, update store. */
export function refreshReticulumPeersFromSidecar(
  opts: RefreshReticulumPeersOptions = {},
): Promise<ReticulumContact[]> {
  if (peerRefreshInFlight) {
    peerRefreshPendingRerun = true;
    if (opts.forceRefresh) peerRefreshPendingForce = true;
    if (!opts.skipNomad) peerRefreshPendingSkipNomad = false;
    return peerRefreshInFlight;
  }

  peerRefreshInFlight = (async () => {
    try {
      if (isReticulumProxyRateLimitBackoffActive('shared')) {
        // Keep coalesce flags so a force refresh is not dropped while backoff is active.
        if (opts.forceRefresh) peerRefreshPendingForce = true;
        if (!opts.skipNomad) peerRefreshPendingSkipNomad = false;
        peerRefreshPendingRerun = true;
        console.debug(
          `[reticulumPeerStore] refresh skipped — proxy rate-limit backoff remaining=${reticulumProxyRateLimitBackoffRemainingMs('shared')}ms`,
        );
        return [...useReticulumPeerStore.getState().contacts.values()];
      }
      let forceRefresh = Boolean(opts.forceRefresh) || peerRefreshPendingForce;
      let skipNomad = Boolean(opts.skipNomad) && peerRefreshPendingSkipNomad;
      peerRefreshPendingForce = false;
      peerRefreshPendingSkipNomad = true;
      peerRefreshPendingRerun = false;
      let result = await refreshReticulumPeersFromSidecarOnce({ forceRefresh, skipNomad });
      clearReticulumProxyRateLimitBackoff('shared');
      while (peerRefreshPendingRerun) {
        // Leave peerRefreshPendingRerun / force / skipNomad set so the next refresh
        // after backoff still honors a coalesced force refresh.
        if (isReticulumProxyRateLimitBackoffActive('shared')) break;
        peerRefreshPendingRerun = false;
        forceRefresh = peerRefreshPendingForce;
        skipNomad = peerRefreshPendingSkipNomad;
        peerRefreshPendingForce = false;
        peerRefreshPendingSkipNomad = true;
        result = await refreshReticulumPeersFromSidecarOnce({ forceRefresh, skipNomad });
        clearReticulumProxyRateLimitBackoff('shared');
      }
      return result;
    } catch (e) {
      const msg = errLikeToLogString(e);
      if (noteReticulumProxyErrorIfRateLimited(e, 'shared')) {
        console.debug('[reticulumPeerStore] refresh ' + msg);
        throw e instanceof Error ? e : new Error(msg);
      }
      console.warn('mcL1453 [reticulumPeerStore] refresh ' + msg);
      return [];
    } finally {
      peerRefreshInFlight = null;
      // Preserve coalesce intent when we broke out for shared-bucket backoff.
      if (!peerRefreshPendingRerun) {
        peerRefreshPendingForce = false;
        peerRefreshPendingSkipNomad = true;
      }
    }
  })();

  return peerRefreshInFlight;
}
