/**
 * Protocol-agnostic orchestrator for clearing a single peer's saved direct messages.
 * Deletes from the active protocol's SQLite table, removes stale DM last-read watermarks,
 * and replaces the in-memory store from SQLite so cleared messages vanish immediately.
 */
import { canonicalizeReticulumDestinationHash } from '@/shared/reticulumDestinationHash';

import { useReticulumIdentityStore } from '../stores/reticulumIdentityStore';
import { reticulumHashForNodeId } from '../stores/reticulumPeerStore';
import { removePersistedLastReadForDm } from './chatPanelProtocolStorage';
import { resolveChatDmPeer } from './chatUnreadCounts';
import { getIdentityIdForProtocolClear } from './identityByProtocol';
import { meshcomCallForNodeId } from './meshcom/meshcomCallRegistry';
import { callsignToNodeId, normalizeMeshcomCallsign } from './meshcom/meshcomCallsign';
import { meshcomPersistIdentityId } from './meshcom/meshcomPersistIdentity';
import {
  normalizeReticulumNodeId,
  resolveReticulumDestinationHash,
  reticulumHashToNodeId,
} from './reticulum/destHash';
import {
  canonicalizeReticulumChatDmNodeId,
  resolveReticulumChatLxmfDestination,
} from './reticulum/resolveReticulumChatLxmfDest';
import { reticulumMessageMatchesDmPeer } from './reticulum/reticulumChatDmFilter';
import type { ChatMessage, MeshNode, MeshProtocol } from './types';

const MESHTASTIC_BROADCAST_NODE = 0xffffffff;

export interface ClearDmConversationParams {
  protocol: MeshProtocol;
  peerNodeId: number;
  nodes: ReadonlyMap<number, MeshNode>;
  messages: readonly ChatMessage[];
  ownNodeIds: ReadonlySet<number>;
  reticulumIdentityId?: string | null;
  refreshMessages: () => Promise<void>;
}

function collectOwnUnicastIds(ownNodeIds: ReadonlySet<number>, peerNodeId: number): number[] {
  const peer = peerNodeId >>> 0;
  const out = new Set<number>();
  for (const id of ownNodeIds) {
    const u = id >>> 0;
    if (u > 0 && u !== MESHTASTIC_BROADCAST_NODE && u !== peer) {
      out.add(u);
    }
  }
  return [...out];
}

function collectReticulumOwnHashes(): Set<string> {
  const identity = useReticulumIdentityStore.getState().identity;
  const own = new Set<string>();
  const lxmf = identity?.lxmf_hash
    ? canonicalizeReticulumDestinationHash(identity.lxmf_hash)
    : null;
  const idHash = identity?.identity_hash
    ? canonicalizeReticulumDestinationHash(identity.identity_hash)
    : null;
  if (lxmf) own.add(lxmf);
  if (idHash) own.add(idHash);
  return own;
}

function isReticulumOwnNodeId(nodeId: number, ownNodeIds: ReadonlySet<number>): boolean {
  const norm = normalizeReticulumNodeId(nodeId);
  for (const own of ownNodeIds) {
    if (normalizeReticulumNodeId(own) === norm) return true;
  }
  return false;
}

function collectReticulumPeerHashes(
  peerNodeId: number,
  nodes: ReadonlyMap<number, MeshNode>,
  messages: readonly ChatMessage[],
  ownNodeIds: ReadonlySet<number>,
): string[] {
  const ownHashes = collectReticulumOwnHashes();
  const hashes = new Set<string>();
  const addCandidate = (raw: string | null | undefined) => {
    if (!raw) return;
    const canonical = canonicalizeReticulumDestinationHash(raw);
    if (!canonical) return;
    if (ownHashes.has(canonical)) return;
    if (isReticulumOwnNodeId(reticulumHashToNodeId(canonical), ownNodeIds)) return;
    hashes.add(canonical);
    const resolved = resolveReticulumChatLxmfDestination(canonical);
    if (resolved.status === 'ok' && !ownHashes.has(resolved.hash)) {
      if (!isReticulumOwnNodeId(reticulumHashToNodeId(resolved.hash), ownNodeIds)) {
        hashes.add(resolved.hash);
      }
    }
  };

  addCandidate(nodes.get(peerNodeId)?.reticulum_destination_hash);
  addCandidate(reticulumHashForNodeId(peerNodeId));
  addCandidate(resolveReticulumDestinationHash(peerNodeId));

  const canonicalPeer = canonicalizeReticulumChatDmNodeId(peerNodeId);
  if (canonicalPeer !== peerNodeId >>> 0) {
    addCandidate(nodes.get(canonicalPeer)?.reticulum_destination_hash);
    addCandidate(reticulumHashForNodeId(canonicalPeer));
    addCandidate(resolveReticulumDestinationHash(canonicalPeer));
  }

  for (const msg of messages) {
    if (!reticulumMessageMatchesDmPeer(msg, peerNodeId, ownNodeIds)) continue;
    if (msg.reticulum_sender_hash) addCandidate(msg.reticulum_sender_hash);
    if (msg.to && msg.to > 0) {
      addCandidate(reticulumHashForNodeId(msg.to));
      addCandidate(resolveReticulumDestinationHash(msg.to));
    }
  }

  return [...hashes];
}

function collectMeshcomPeerCallsigns(
  peerNodeId: number,
  nodes: ReadonlyMap<number, MeshNode>,
  messages: readonly ChatMessage[],
  ownNodeIds: ReadonlySet<number>,
): string[] {
  const peer = peerNodeId >>> 0;
  const calls = new Set<string>();
  const addCall = (raw: string | null | undefined, requireExactNodeMatch: boolean) => {
    if (!raw) return;
    const norm = normalizeMeshcomCallsign(raw);
    if (!norm) return;
    if (requireExactNodeMatch && callsignToNodeId(norm) >>> 0 !== peer) return;
    calls.add(norm);
  };

  addCall(meshcomCallForNodeId(peer), false);
  const node = nodes.get(peer);
  addCall(node?.long_name, true);
  addCall(node?.short_name, true);

  for (const msg of messages) {
    if (resolveChatDmPeer(msg, ownNodeIds, 'meshcom') !== peer) continue;
    if (msg.sender_id >>> 0 === peer) {
      addCall(msg.sender_name, true);
    }
  }

  return [...calls];
}

/** Clear a single peer's DM history in SQLite, drop its unread watermark, and reload the store. */
export async function clearDmConversation({
  protocol,
  peerNodeId,
  nodes,
  messages,
  ownNodeIds,
  reticulumIdentityId,
  refreshMessages,
}: ClearDmConversationParams): Promise<void> {
  const peer = peerNodeId >>> 0;
  if (peer === 0 || peer === MESHTASTIC_BROADCAST_NODE) return;

  if (protocol === 'meshtastic') {
    const identityId = getIdentityIdForProtocolClear('meshtastic');
    const own = collectOwnUnicastIds(ownNodeIds, peer);
    await window.electronAPI.db.clearMeshtasticDmMessages(identityId, peer, own);
    removePersistedLastReadForDm('meshtastic', [peer]);
    await refreshMessages();
    return;
  }

  if (protocol === 'meshcore') {
    const identityId = getIdentityIdForProtocolClear('meshcore');
    const own = collectOwnUnicastIds(ownNodeIds, peer);
    await window.electronAPI.db.clearMeshcoreDmMessages(identityId, peer, own);
    removePersistedLastReadForDm('meshcore', [peer]);
    await refreshMessages();
    return;
  }

  if (protocol === 'reticulum') {
    if (!reticulumIdentityId) return;
    const peerHashes = collectReticulumPeerHashes(peer, nodes, messages, ownNodeIds);
    if (peerHashes.length === 0) {
      throw new Error('No saved identity for this conversation');
    }
    await window.electronAPI.db.clearReticulumDmMessages(reticulumIdentityId, peerHashes);
    const watermarkIds = [
      peer,
      canonicalizeReticulumChatDmNodeId(peer),
      ...peerHashes.map((h) => reticulumHashToNodeId(h) >>> 0),
    ];
    removePersistedLastReadForDm('reticulum', watermarkIds);
    await refreshMessages();
    return;
  }

  // MeshCom
  if (typeof window.electronAPI.db.getMeshcomDbDegraded === 'function') {
    const status = await window.electronAPI.db.getMeshcomDbDegraded();
    if (status.degraded) {
      throw new Error('MeshCom database unavailable');
    }
  }
  const peerCallsigns = collectMeshcomPeerCallsigns(peer, nodes, messages, ownNodeIds);
  if (peerCallsigns.length === 0) {
    throw new Error('No saved identity for this conversation');
  }
  await window.electronAPI.db.clearMeshcomDmMessages(meshcomPersistIdentityId(), peerCallsigns);
  removePersistedLastReadForDm('meshcom', [peer]);
  await refreshMessages();
}
