import { type IdentityRecord, useIdentityStore } from '../stores/identityStore';
import { useMessageStore } from '../stores/messageStore';
import { useNodeStore } from '../stores/nodeStore';
import { getActiveMeshProfileHistoryIdentityId } from './meshProfiles/meshProfileHistoryIdentity';
import { getOfflineIdentityIdForProtocol } from './offlineProtocolIdentities';
import type { IdentityId, MeshProtocol } from './types';

function countStoreKeys(map: Record<string, unknown> | undefined): number {
  return map ? Object.keys(map).length : 0;
}

function countIdentityBucket(
  map: Record<IdentityId, Record<string, unknown>> | undefined,
  identityId: IdentityId,
): number {
  return countStoreKeys(map?.[identityId]);
}

function hasConnectedTransport(
  identities: Record<IdentityId, IdentityRecord>,
  identityId: IdentityId,
): boolean {
  const rec = identities[identityId];
  return rec.transports.some((t) => t.status === 'connected');
}

/**
 * When connect created a fresh identity but SQLite hydration landed on the offline slot,
 * prefer the offline bucket so Chat / Repeaters see persisted data — but only before connect
 * populates the primary bucket, and never while a live transport is active on primary.
 */
function preferOfflineIdentityIfPrimaryEmpty(
  protocol: MeshProtocol,
  primaryId: IdentityId,
  identities: Record<IdentityId, IdentityRecord>,
): IdentityId {
  const offlineId =
    protocol === 'meshtastic' || protocol === 'meshcore'
      ? getActiveMeshProfileHistoryIdentityId(protocol)
      : getOfflineIdentityIdForProtocol(protocol);
  if (primaryId === offlineId) return primaryId;

  if (hasConnectedTransport(identities, primaryId)) {
    return primaryId;
  }

  const nodes = useNodeStore.getState().nodes;
  const messages = useMessageStore.getState().messages;
  const primaryNodes = countIdentityBucket(nodes, primaryId);
  const offlineNodes = countIdentityBucket(nodes, offlineId);
  const primaryMsgs = countIdentityBucket(messages, primaryId);
  const offlineMsgs = countIdentityBucket(messages, offlineId);

  const primaryEmpty = primaryNodes === 0 && primaryMsgs === 0;
  const offlineHasData = offlineNodes > 0 || offlineMsgs > 0;
  if (primaryEmpty && offlineHasData) {
    return offlineId;
  }
  return primaryId;
}

/** Resolve primary identity id before offline fallback (for diagnostics). */
export function resolvePrimaryIdentityIdForProtocol(
  identities: Record<IdentityId, IdentityRecord>,
  activeIdentityId: IdentityId | null,
  protocol: MeshProtocol,
): IdentityId | null {
  if (activeIdentityId) {
    const active = identities[activeIdentityId];
    if (active.protocol.type === protocol) return activeIdentityId;
  }
  const matches = Object.values(identities)
    .filter((i) => i.protocol.type === protocol)
    .sort((a, b) => a.createdAt - b.createdAt);
  return matches[0]?.id ?? null;
}

/** Active or earliest-created identity for a protocol tab (deterministic when multiple exist). */
export function resolveIdentityIdForProtocol(
  identities: Record<IdentityId, IdentityRecord>,
  activeIdentityId: IdentityId | null,
  protocol: MeshProtocol,
): IdentityId | null {
  const resolved = resolvePrimaryIdentityIdForProtocol(identities, activeIdentityId, protocol);
  if (!resolved) return null;
  const preferred = preferOfflineIdentityIfPrimaryEmpty(protocol, resolved, identities);
  // Travel mesh profiles: do not show Home's offline bucket when no radio is bound.
  if (protocol === 'meshtastic' || protocol === 'meshcore') {
    return resolveMtMcDbIdentityId(protocol, preferred);
  }
  return preferred;
}

/** Active or earliest-created identity for a protocol tab (deterministic when multiple exist). */
export function getIdentityIdForProtocol(protocol: MeshProtocol): IdentityId | null {
  const { identities, activeIdentityId } = useIdentityStore.getState();
  return resolveIdentityIdForProtocol(identities, activeIdentityId, protocol);
}

/**
 * SQLite bucket for a Meshtastic/MeshCore write or clear made outside the protocol runtime, given
 * the tab's resolved identity. Falls back to the active mesh profile's history bucket when no
 * identity is known. Home's offline slot is always registered (created first), so the resolver
 * can return it while a travel profile is active; that slot is Home's bucket unless a live link
 * reuses it, so it also maps to the active profile's bucket.
 */
export function resolveMtMcDbIdentityId(
  protocol: 'meshtastic' | 'meshcore',
  resolved: IdentityId | null,
): IdentityId {
  const historyId = getActiveMeshProfileHistoryIdentityId(protocol);
  if (!resolved) return historyId;
  if (resolved !== getOfflineIdentityIdForProtocol(protocol) || resolved === historyId) {
    return resolved;
  }
  const { identities } = useIdentityStore.getState();
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- The record may be absent at runtime.
  if (identities[resolved] && hasConnectedTransport(identities, resolved)) return resolved;
  return historyId;
}

/**
 * Identity whose SQLite rows a Meshtastic/MeshCore clear (or UI write) touches: the tab identity,
 * mapped by {@link resolveMtMcDbIdentityId}, so it never silently hits another profile.
 */
export function getIdentityIdForProtocolClear(protocol: 'meshtastic' | 'meshcore'): IdentityId {
  return resolveMtMcDbIdentityId(protocol, getIdentityIdForProtocol(protocol));
}
