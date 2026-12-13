import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { createDurableRendererSetting } from '@/renderer/lib/durableRendererSetting';
import {
  findLxmfDeliveryHashForIdentity,
  LXMF_DELIVERY_ASPECT,
} from '@/renderer/lib/reticulum/resolveReticulumChatLxmfDest';
import { useBlockStore } from '@/renderer/stores/blockStore';
import { useReticulumIdentityActivityStore } from '@/renderer/stores/reticulumIdentityActivityStore';
import { useReticulumPeerStore } from '@/renderer/stores/reticulumPeerStore';
import { normalizeBlockedHash } from '@/shared/blockedContactHash';
import { isMeshProtocol, type MeshProtocol } from '@/shared/meshProtocol';
import { DURABLE_RENDERER_STORAGE_KEYS } from '@/shared/rendererOrigin';
import { canonicalizeReticulumDestinationHash } from '@/shared/reticulumDestinationHash';

const mecpBlockPersistence = createDurableRendererSetting(
  'mesh-client:mecpBlockedSenders',
  DURABLE_RENDERER_STORAGE_KEYS.mecpBlockedSenders,
  JSON.stringify({ state: { blocked: {} }, version: 1 }),
);

/** One sender whose MECP reports no longer alert, open incidents, or get rebroadcast. */
interface MecpBlockedSender {
  protocol: MeshProtocol;
  /** Same `String(msg.from)` id the incident store keys senders by. */
  senderId: string;
  label: string;
  createdAt: number;
}

/** Oldest entries drop past this so a long spam campaign cannot grow localStorage unbounded. */
export const MAX_MECP_BLOCKED_SENDERS = 500;

function normalizeMecpSenderId(protocol: MeshProtocol, senderId: string): string {
  if (protocol === 'reticulum') {
    return canonicalizeReticulumDestinationHash(senderId) ?? senderId;
  }
  return senderId;
}

export function mecpBlockKey(protocol: MeshProtocol, senderId: string): string {
  return `${protocol}:${normalizeMecpSenderId(protocol, senderId)}`;
}

/** Drop malformed persisted rows (hand-edited or older shapes) so lookups and the list stay sound. */
function sanitizeBlocked(raw: unknown): Record<string, MecpBlockedSender> {
  if (!raw || typeof raw !== 'object') return {};
  const out: Record<string, MecpBlockedSender> = {};
  for (const value of Object.values(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const e = value as Record<string, unknown>;
    const { protocol, senderId, label, createdAt } = e;
    if (typeof protocol !== 'string' || !isMeshProtocol(protocol)) continue;
    if (typeof senderId !== 'string' || senderId === '') continue;
    const normalizedSenderId = normalizeMecpSenderId(protocol, senderId);
    out[mecpBlockKey(protocol, normalizedSenderId)] = {
      protocol,
      senderId: normalizedSenderId,
      label: typeof label === 'string' && label !== '' ? label : normalizedSenderId,
      createdAt: typeof createdAt === 'number' && Number.isFinite(createdAt) ? createdAt : 0,
    };
  }
  return Object.fromEntries(
    Object.entries(out)
      .sort(([, a], [, b]) => a.createdAt - b.createdAt)
      .slice(-MAX_MECP_BLOCKED_SENDERS),
  );
}

interface MecpBlockState {
  blocked: Record<string, MecpBlockedSender>;
  block: (protocol: MeshProtocol, senderId: string, label?: string) => void;
  unblock: (protocol: MeshProtocol, senderId: string) => void;
}

export const useMecpBlockStore = create<MecpBlockState>()(
  persist(
    (set) => ({
      blocked: {},
      block: (protocol, senderId, label) =>
        set((s) => {
          const normalizedSenderId = normalizeMecpSenderId(protocol, senderId);
          const key = mecpBlockKey(protocol, normalizedSenderId);
          if (s.blocked[key]) return s;
          const entry: MecpBlockedSender = {
            protocol,
            senderId: normalizedSenderId,
            label: label?.trim() || normalizedSenderId,
            createdAt: Date.now(),
          };
          const entries = [...Object.values(s.blocked), entry]
            .sort((a, b) => a.createdAt - b.createdAt)
            .slice(-MAX_MECP_BLOCKED_SENDERS);
          return {
            blocked: Object.fromEntries(
              entries.map((e) => [mecpBlockKey(e.protocol, e.senderId), e]),
            ),
          };
        }),
      unblock: (protocol, senderId) =>
        set((s) => {
          const key = mecpBlockKey(protocol, senderId);
          if (!s.blocked[key]) return s;
          return {
            blocked: Object.fromEntries(Object.entries(s.blocked).filter(([k]) => k !== key)),
          };
        }),
    }),
    {
      name: 'mesh-client:mecpBlockedSenders',
      storage: createJSONStorage(() => mecpBlockPersistence.storage),
      skipHydration: true,
      version: 1,
      partialize: (s) => ({ blocked: s.blocked }),
      merge: (persisted, current) => ({
        ...current,
        blocked: sanitizeBlocked((persisted as { blocked?: unknown } | undefined)?.blocked),
      }),
    },
  ),
);

mecpBlockPersistence.hydrateLocal(() => {
  void useMecpBlockStore.persist.rehydrate();
});

export async function hydrateMecpBlockedSenders(settings: Record<string, string>): Promise<void> {
  await mecpBlockPersistence.hydrate(settings, () => {
    void useMecpBlockStore.persist.rehydrate();
    mecpBlockPersistence.write(
      JSON.stringify({
        state: { blocked: useMecpBlockStore.getState().blocked },
        version: 1,
      }),
    );
  });
}

/**
 * Collect exact 32-hex Reticulum hashes belonging to the same peer as `hash`
 * (RRC `identity_hash` <-> LXMF `lxmf.delivery` `destination_hash`), strictly via
 * verified full-hash metadata in identity-activity and peer stores — never synthetic
 * 32-bit `reticulumHashToNodeId()` folding.
 */
export function collectCorrelatedReticulumHashes(hash: string): Set<string> {
  const normalized = canonicalizeReticulumDestinationHash(hash);
  const out = new Set<string>();
  if (!normalized) return out;
  out.add(normalized);

  const identityHashes = new Set<string>();
  const activityByDest = useReticulumIdentityActivityStore.getState().byDestination;
  const peerStore = useReticulumPeerStore.getState();

  const destRows = activityByDest.get(normalized);
  if (destRows) {
    for (const row of destRows) {
      const id = row.identity_hash ? canonicalizeReticulumDestinationHash(row.identity_hash) : null;
      if (id) identityHashes.add(id);
    }
  }
  for (const map of [peerStore.contacts, peerStore.history, peerStore.peers]) {
    const peer = map.get(normalized);
    const id = peer?.identity_hash
      ? canonicalizeReticulumDestinationHash(peer.identity_hash)
      : null;
    if (id) identityHashes.add(id);
  }
  // RRC emits the peer's RNS identity_hash directly; expand it to any known lxmf.delivery hash.
  identityHashes.add(normalized);

  for (const id of identityHashes) {
    out.add(id);
    const primaryLxmf = findLxmfDeliveryHashForIdentity(id, activityByDest);
    if (primaryLxmf) out.add(primaryLxmf);
    for (const [dest, rows] of activityByDest) {
      for (const row of rows) {
        if (row.aspect !== LXMF_DELIVERY_ASPECT) continue;
        const rowId = row.identity_hash
          ? canonicalizeReticulumDestinationHash(row.identity_hash)
          : null;
        if (rowId !== id) continue;
        const destHash = canonicalizeReticulumDestinationHash(row.destination_hash || dest);
        if (destHash) out.add(destHash);
      }
    }
    for (const map of [peerStore.contacts, peerStore.history, peerStore.peers]) {
      for (const [destKey, peer] of map) {
        const peerId = peer.identity_hash
          ? canonicalizeReticulumDestinationHash(peer.identity_hash)
          : null;
        if (peerId !== id) continue;
        const destHash = canonicalizeReticulumDestinationHash(peer.destination_hash || destKey);
        if (destHash) out.add(destHash);
      }
    }
  }
  return out;
}

type ReticulumActivityMap = ReturnType<
  typeof useReticulumIdentityActivityStore.getState
>['byDestination'];
type ReticulumPeerMap = ReturnType<typeof useReticulumPeerStore.getState>['peers'];

interface ExpandedReticulumBlockCache {
  blockHashes: Set<string>;
  activity: ReticulumActivityMap;
  contacts: ReticulumPeerMap;
  history: ReticulumPeerMap;
  peers: ReticulumPeerMap;
  expanded: Set<string>;
}

/** One expansion per blocklist / activity / peer snapshot, shared by every chat row. */
let expandedReticulumBlockCache: ExpandedReticulumBlockCache | null = null;

function expandedReticulumBlockHashes(): Set<string> | null {
  const blockHashes = useBlockStore.getState().byProtocol.reticulum?.hashes;
  if (!blockHashes || blockHashes.size === 0) return null;
  const activity = useReticulumIdentityActivityStore.getState().byDestination;
  const peerStore = useReticulumPeerStore.getState();
  const cached = expandedReticulumBlockCache;
  if (
    cached?.blockHashes === blockHashes &&
    cached.activity === activity &&
    cached.contacts === peerStore.contacts &&
    cached.history === peerStore.history &&
    cached.peers === peerStore.peers
  ) {
    return cached.expanded;
  }
  const expanded = new Set<string>();
  for (const blockedHash of blockHashes) {
    expanded.add(blockedHash);
    expanded.add(normalizeBlockedHash(blockedHash));
    for (const candidate of collectCorrelatedReticulumHashes(blockedHash)) {
      expanded.add(candidate);
    }
  }
  expandedReticulumBlockCache = {
    blockHashes,
    activity,
    contacts: peerStore.contacts,
    history: peerStore.history,
    peers: peerStore.peers,
    expanded,
  };
  return expanded;
}

/**
 * True when `hash` or a correlated RRC identity / LXMF delivery hash is on the contact
 * blocklist. Blocking an RRC member stores the identity hash; LXMF DMs and sirens arrive
 * with the delivery hash. An empty blocklist returns before any map scan.
 */
export function isCorrelatedReticulumContactBlocked(hash: string | null | undefined): boolean {
  if (!hash) return false;
  const expanded = expandedReticulumBlockHashes();
  if (!expanded) return false;
  if (expanded.has(hash) || expanded.has(normalizeBlockedHash(hash))) return true;
  const normalized = canonicalizeReticulumDestinationHash(hash);
  return normalized != null && expanded.has(normalized);
}

/**
 * Non-React lookup for the watcher / ChatPanel / RRC / ACK paths.
 * On Reticulum, matches exact full 32-hex hashes plus peer-correlated RRC `identity_hash`
 * <-> LXMF `destination_hash` equivalents. Never infers a block from 32-bit uint32 hash folding.
 */
export function isMecpSenderBlocked(
  protocol: MeshProtocol,
  senderId: string,
  altSenderId?: string | null,
): boolean {
  const blocked = useMecpBlockStore.getState().blocked;
  if (Object.hasOwn(blocked, mecpBlockKey(protocol, senderId))) return true;
  if (altSenderId && Object.hasOwn(blocked, mecpBlockKey(protocol, altSenderId))) return true;
  if (protocol !== 'reticulum') return false;
  for (const candidate of [senderId, altSenderId]) {
    if (!candidate) continue;
    const normalized = canonicalizeReticulumDestinationHash(candidate);
    if (!normalized) continue;
    for (const hash of collectCorrelatedReticulumHashes(normalized)) {
      if (Object.hasOwn(blocked, mecpBlockKey('reticulum', hash))) return true;
    }
  }
  return false;
}
