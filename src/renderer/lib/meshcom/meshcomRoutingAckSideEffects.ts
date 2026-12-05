/**
 * Apply MeshCom routing / DM ACK events onto outbound chat rows.
 * Firmware emits ACK frames (BLE phone 0x41, KISS ackNN) as `meshtastic_routing_ack`
 * with requestId = firmware message id (or low `{NNN}` on KISS ackNN).
 */

import { MS_PER_MINUTE } from '@/shared/timeConstants';

import {
  updateMeshtasticDeliveryMeta,
  updateMessageStatus,
  useMessageStore,
} from '../../stores/messageStore';
import { attachTypedPacketListener } from '../drivers/attachTypedPacketListener';
import { errLikeToLogString } from '../errLikeToLogString';
import type { MeshtasticAckProofStatus } from '../meshtastic/meshtasticAckProof';
import type { MeshtasticRoutingAckEvent } from '../protocols/Protocol';
import type { IdentityId } from '../types';
import { meshcomCallForNodeId } from './meshcomCallRegistry';
import { normalizeMeshcomCallsign } from './meshcomCallsign';
import { meshcomRoutingAckMatchesOutbound } from './meshcomFwMsgId';
import { recordMeshcomPeerAck } from './meshcomPeerAckCoverage';
import { meshcomPersistIdentityId } from './meshcomPersistIdentity';

/** FAQ: undelivered DM after ~6 minutes. */
export const MESHCOM_DM_ACK_TIMEOUT_MS = 6 * MS_PER_MINUTE;

const pendingDmTimers = new Map<string, ReturnType<typeof setTimeout>>();

function timerKey(identityId: IdentityId, messageId: string): string {
  return `${identityId}\0${messageId}`;
}

function clearDmAckTimer(identityId: IdentityId, messageId: string): void {
  const key = timerKey(identityId, messageId);
  const timer = pendingDmTimers.get(key);
  if (timer != null) {
    clearTimeout(timer);
    pendingDmTimers.delete(key);
  }
}

function readOutboundRow(
  identityId: IdentityId,
  messageId: string,
): { status?: string; to?: number; channelIndex?: number } | undefined {
  const messages = useMessageStore.getState().messages;
  if (!Object.hasOwn(messages, identityId)) return undefined;
  const bucket = messages[identityId];
  if (!Object.hasOwn(bucket, messageId)) return undefined;
  return bucket[messageId];
}

function isMeshcomDmRow(row: { to?: number; channelIndex?: number }): boolean {
  return row.channelIndex === -1;
}

function meshcomDmPeerBoundForAck(
  row: { to?: number },
  payload: MeshtasticRoutingAckEvent,
): boolean {
  if (payload.from != null && row.to != null && payload.from >>> 0 === row.to >>> 0) {
    return true;
  }
  const attr = payload.attributionCall?.trim();
  if (!attr || row.to == null) return false;
  const expected = meshcomCallForNodeId(row.to) || '';
  return (
    expected.length > 0 && normalizeMeshcomCallsign(attr) === normalizeMeshcomCallsign(expected)
  );
}

function rowMatchesRoutingAckPeer(
  row: { to?: number; channelIndex?: number },
  payload: MeshtasticRoutingAckEvent,
): boolean {
  if (!isMeshcomDmRow(row)) return true;
  if (payload.from != null && row.to != null && payload.from >>> 0 !== row.to >>> 0) {
    return false;
  }
  if (payload.from == null && !meshcomDmPeerBoundForAck(row, payload)) return false;
  return true;
}

/** Settle status only while in flight / previously failed. */
function rowEligibleForRoutingAckSettle(
  row: { status?: string; to?: number; channelIndex?: number },
  payload: MeshtasticRoutingAckEvent,
): boolean {
  if (row.status !== 'sending' && row.status !== 'failed') return false;
  return rowMatchesRoutingAckPeer(row, payload);
}

/** Coverage can accumulate after the first settle (already `acked`). */
function rowEligibleForRoutingAckCoverage(
  row: { status?: string; to?: number; channelIndex?: number },
  payload: MeshtasticRoutingAckEvent,
): boolean {
  if (row.status !== 'sending' && row.status !== 'failed' && row.status !== 'acked') return false;
  return rowMatchesRoutingAckPeer(row, payload);
}

function resolveOutboundRowForRoutingAck(
  identityId: IdentityId,
  requestId: number,
  payload: MeshtasticRoutingAckEvent,
): {
  messageId: string;
  row: { status?: string; to?: number; channelIndex?: number; timestamp?: number };
} | null {
  const candidates: {
    messageId: string;
    row: { status?: string; to?: number; channelIndex?: number; timestamp?: number };
    exactStorageId: boolean;
  }[] = [];

  const directId = String(requestId >>> 0);
  const messages = useMessageStore.getState().messages;
  if (!Object.hasOwn(messages, identityId)) return null;
  const bucket = messages[identityId];

  for (const [messageId, row] of Object.entries(bucket)) {
    if (!rowEligibleForRoutingAckCoverage(row, payload)) continue;
    const pkt = Number.parseInt(messageId, 10);
    if (!Number.isFinite(pkt)) continue;
    if (!meshcomRoutingAckMatchesOutbound(pkt >>> 0, requestId)) continue;
    candidates.push({
      messageId,
      row,
      exactStorageId: messageId === directId,
    });
  }

  if (candidates.length === 0) return null;
  if (candidates.length === 1) {
    return { messageId: candidates[0].messageId, row: candidates[0].row };
  }

  const newestByTimestamp = <T extends { row: { timestamp?: number } }>(rows: T[]): T => {
    let newest = rows[0];
    for (const candidate of rows) {
      if ((candidate.row.timestamp ?? 0) > (newest.row.timestamp ?? 0)) newest = candidate;
    }
    return newest;
  };

  // Prefer settle-eligible (sending/failed) over already-acked coverage-only rows so an older
  // acked exact-id cannot block a late ACK from settling a newer failed/sending peer row.
  const settleEligible = candidates.filter(
    (c) => c.row.status === 'sending' || c.row.status === 'failed',
  );
  if (settleEligible.length > 0) {
    const pending = settleEligible.filter((c) => c.row.status === 'sending');
    if (pending.length > 0) {
      const newest = newestByTimestamp(pending);
      return { messageId: newest.messageId, row: newest.row };
    }
    const exactFailed = settleEligible.find((c) => c.exactStorageId);
    if (exactFailed) return { messageId: exactFailed.messageId, row: exactFailed.row };
    const newestFailed = newestByTimestamp(settleEligible);
    return { messageId: newestFailed.messageId, row: newestFailed.row };
  }

  const exact = candidates.find((c) => c.exactStorageId);
  if (exact) return { messageId: exact.messageId, row: exact.row };

  return { messageId: candidates[0].messageId, row: candidates[0].row };
}

/**
 * MeshCom radio ACKs are not Meshtastic cryptographic proofs — never stamp `valid`.
 * Successful peer receipt → `absent` (acked, unproven); NACK → `invalid`.
 */
function meshcomAckProofStatus(isAck: boolean): MeshtasticAckProofStatus {
  return isAck ? 'absent' : 'invalid';
}

/** Persist terminal status only — do not rewrite text / timestamp. */
function persistMeshcomTerminalStatus(
  identityId: IdentityId,
  messageId: string,
  status: 'acked' | 'failed',
): void {
  void window.electronAPI.db
    .updateMeshcomMessageStatus({
      identity_id: meshcomPersistIdentityId(),
      msg_id: messageId,
      status,
    })
    .catch((e: unknown) => {
      console.warn(
        'mcL0878 [meshcomRoutingAck] updateMeshcomMessageStatus failed ' + errLikeToLogString(e),
      );
    });
}

function settleOutboundStatus(
  identityId: IdentityId,
  messageId: string,
  status: 'acked' | 'failed',
): void {
  updateMessageStatus(identityId, messageId, status);
  persistMeshcomTerminalStatus(identityId, messageId, status);
}

/**
 * After a MeshCom DM send succeeds on the wire, keep the row `sending` until an ACK
 * arrives (or {@link MESHCOM_DM_ACK_TIMEOUT_MS} elapses).
 */
export function scheduleMeshcomDmAckTimeout(identityId: IdentityId, messageId: string): void {
  clearDmAckTimer(identityId, messageId);
  const key = timerKey(identityId, messageId);
  const timer = setTimeout(() => {
    pendingDmTimers.delete(key);
    const row = readOutboundRow(identityId, messageId);
    if (row?.status !== 'sending') return;
    settleOutboundStatus(identityId, messageId, 'failed');
  }, MESHCOM_DM_ACK_TIMEOUT_MS);
  pendingDmTimers.set(key, timer);
}

/** Cancel a pending DM ACK timer (tests / successful ACK). */
/** Clear all pending MeshCom DM ACK timers (tests). */
export function clearAllMeshcomDmAckTimeouts(): void {
  for (const timer of pendingDmTimers.values()) clearTimeout(timer);
  pendingDmTimers.clear();
}

/** Listen for MeshCom routing ACKs and settle matching outbound chat rows. */
export function attachMeshcomRoutingAckSideEffects(identityId: IdentityId): () => void {
  return attachTypedPacketListener(identityId, 'meshtastic_routing_ack', (payload) => {
    const resolved = resolveOutboundRowForRoutingAck(identityId, payload.requestId, payload);
    if (!resolved) return;
    const { messageId, row } = resolved;

    clearDmAckTimer(identityId, messageId);
    const from = payload.from;
    const peerName =
      from != null && from > 0
        ? payload.attributionCall?.trim() || meshcomCallForNodeId(from) || undefined
        : undefined;
    const recordPeerCoverage = (): void => {
      if (!payload.isAck || from == null || from <= 0) return;
      recordMeshcomPeerAck({ identityId, messageId, nodeId: from, name: peerName });
    };

    // Coverage-only fallback: already-completed (acked) rows when nothing is settle-eligible.
    if (!rowEligibleForRoutingAckSettle(row, payload)) {
      if (row.status === 'acked') recordPeerCoverage();
      return;
    }
    updateMeshtasticDeliveryMeta(identityId, messageId, {
      ackProofStatus: meshcomAckProofStatus(payload.isAck),
    });
    if (payload.isAck) {
      if (row.status === 'sending' || row.status === 'failed') {
        settleOutboundStatus(identityId, messageId, 'acked');
        recordPeerCoverage();
      }
    } else if (row.status === 'sending') {
      settleOutboundStatus(identityId, messageId, 'failed');
    }
  });
}
