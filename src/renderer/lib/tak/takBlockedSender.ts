import { normalizeBlockedHash } from '@/shared/blockedContactHash';
import type { MeshProtocol } from '@/shared/meshProtocol';

import { type ProtocolBlocklist, useBlockStore } from '../../stores/blockStore';
import { isMecpSenderBlocked, mecpBlockKey } from '../../stores/mecpBlockStore';
import { reticulumHashForNodeId } from '../../stores/reticulumPeerStore';
import {
  isLoraBlocklistProtocol,
  isLoraSenderBlocked,
  senderBlocklistKind,
} from '../loraBlocklist';
import { reticulumHashToNodeId } from '../reticulum/destHash';

const RETICULUM_HEX_HASH_RE = /^[0-9a-f]{32}$/i;

/**
 * True when `nodeId` (or optional `publicKeyHex` on MeshCore) is blocked in `useBlockStore`
 * for `protocol`. Covers all registered protocols via `senderBlocklistKind`.
 */
export function isTakNodeBlocked(
  protocol: MeshProtocol,
  nodeId: number,
  publicKeyHex?: string,
): boolean {
  if (!Number.isFinite(nodeId) || nodeId <= 0) return false;
  const kind = senderBlocklistKind(protocol);
  if (kind === 'none') return false;
  if (kind === 'reticulum-lxmf') {
    const hash = reticulumHashForNodeId(nodeId);
    if (!hash) return false;
    return useBlockStore.getState().isBlocked(hash, 'reticulum');
  }
  if (!isLoraBlocklistProtocol(protocol)) return false;
  if (isLoraSenderBlocked(protocol, nodeId)) return true;
  if (protocol === 'meshcore' && publicKeyHex?.trim()) {
    return useBlockStore.getState().isBlocked(publicKeyHex.trim(), 'meshcore');
  }
  return false;
}

/**
 * True when `nodeId` is blocked in `useMecpBlockStore` for `protocol` (checking both decimal
 * uint32 and lowercase 32-hex LXMF hash on Reticulum).
 */
export function isTakMecpNodeBlocked(protocol: MeshProtocol, nodeId: number): boolean {
  if (!Number.isFinite(nodeId) || nodeId <= 0) return false;
  if (isMecpSenderBlocked(protocol, String(nodeId))) return true;
  if (senderBlocklistKind(protocol) === 'reticulum-lxmf') {
    const hash = reticulumHashForNodeId(nodeId);
    if (hash && isMecpSenderBlocked(protocol, hash.toLowerCase())) return true;
  }
  return false;
}

/**
 * True when an MECP incident's originator is blocked in either `useMecpBlockStore` or
 * `useBlockStore`, so ATAK emergency alarms never sound for blocked senders (S18).
 */
export function isTakIncidentSenderBlocked(
  originProtocol: MeshProtocol,
  senderId: string,
  mecpBlocked: Readonly<Record<string, unknown>>,
  blockByProtocol: Readonly<Partial<Record<MeshProtocol, ProtocolBlocklist>>>,
): boolean {
  const trimmed = senderId.trim();
  if (!trimmed) return false;

  if (Object.hasOwn(mecpBlocked, mecpBlockKey(originProtocol, trimmed))) return true;
  const kind = senderBlocklistKind(originProtocol);
  const numId = Number(trimmed);
  const hasPositiveIntId = Number.isInteger(numId) && numId > 0;

  if (kind === 'reticulum-lxmf') {
    if (RETICULUM_HEX_HASH_RE.test(trimmed)) {
      const lower = trimmed.toLowerCase();
      if (Object.hasOwn(mecpBlocked, mecpBlockKey(originProtocol, lower))) return true;
      const numericKey = String(reticulumHashToNodeId(lower) >>> 0);
      if (Object.hasOwn(mecpBlocked, mecpBlockKey(originProtocol, numericKey))) return true;
    } else if (hasPositiveIntId) {
      const hash = reticulumHashForNodeId(numId);
      if (hash && Object.hasOwn(mecpBlocked, mecpBlockKey(originProtocol, hash.toLowerCase()))) {
        return true;
      }
    }
  }

  const bucket = blockByProtocol[originProtocol];
  if (!bucket || bucket.hashes.size === 0) return false;
  const normalized = normalizeBlockedHash(trimmed);
  if (normalized && bucket.hashes.has(normalized)) return true;

  if (kind === 'reticulum-lxmf' && hasPositiveIntId) {
    const hash = reticulumHashForNodeId(numId);
    if (hash && bucket.hashes.has(normalizeBlockedHash(hash))) return true;
  } else if (isLoraBlocklistProtocol(originProtocol) && hasPositiveIntId) {
    if (isLoraSenderBlocked(originProtocol, numId)) return true;
  }
  return false;
}
