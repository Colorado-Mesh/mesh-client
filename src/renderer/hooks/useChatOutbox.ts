import { useCallback, useEffect, useRef, useState } from 'react';

import type { MeshProtocol } from '@/renderer/lib/types';
import type { OutboxEntry, OutboxEntryInput, OutboxStatus } from '@/shared/electron-api.types';
import { isMeshProtocol } from '@/shared/meshProtocol';

import { REGULAR_MESSAGE_MAX_AUTO_RESENDS } from '../lib/autoResend/autoResendPolicy';
import {
  abortOutboxRowSend,
  beginOutboxRowSend,
  clearOutboxRowRevocation,
  endOutboxRowSend,
  isOutboxRowRevoked,
  markOutboxRowRevoked,
  registerChatOutboxDrainListener,
  registerPendingOutboxRemoval,
  retryPendingOutboxRemovals,
  setOutboxRowAwaitingAck,
  subscribeChatOutboxRowsChanged,
  withChatOutboxDrainLock,
} from '../lib/chatOutboxDrain';
import {
  CHAT_OUTBOX_REMOVE_FAILED_KEY,
  CHAT_SEND_ERROR_DEST_KEY_KEY,
  isEncryptionBlockedSendError,
  persistableChatSendError,
} from '../lib/chatSendErrorI18n';
import { isBeaconAck } from '../lib/mecp/engine';
import { isFiniteUint32NodeId, parseIncidentAckViewKey } from '../lib/mecp/incidentAck';
import { tryParseMecp } from '../lib/mecp/mecpMessages';
import { recordMeshcoreSend } from '../lib/meshcoreSendRateNotice';
import { withMeshtasticTextSendPacing } from '../lib/meshtasticTextSendPacing';
import {
  awaitNetworkAck,
  isNetworkAckCancelledError,
  NETWORK_ACK_MAX_TIMEOUT_MS,
} from '../lib/networkAckAwait';
import { getRadioCapabilities } from '../lib/radio/providerFactory';
import {
  assertReticulumSendAcked,
  resolveReticulumIdentityId,
  RETICULUM_RECEIPT_TIMEOUT_MS,
} from '../lib/reticulumOutboundReceipt';
import {
  isScheduledOutboxRow,
  outboxRowAgeAnchorMs,
  scheduledGroupRows,
  validateScheduledAt,
} from '../lib/scheduledSend';
import { useIncidentStore } from '../stores/incidentStore';

export type { OutboxEntry };

// Normal rows: 30s, 2m, 10m backoff; one initial try plus the regular auto-resend budget.
const RETRY_DELAYS_MS = [30_000, 120_000, 600_000];
export const MAX_ATTEMPTS = 1 + REGULAR_MESSAGE_MAX_AUTO_RESENDS;
/** Emergency rows retry until acknowledged: 30s, 1m, 2m, then every 5m. */
const EMERGENCY_RETRY_DELAYS_MS = [30_000, 60_000, 120_000, 300_000];
/** Drop outbox rows older than this from automatic drain (manual retry still allowed). */
export const OUTBOX_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/**
 * Max live (non-blocked) emergency rows per protocol outbox. Enqueueing past the cap blocks the
 * least-urgent, oldest other emergency row so a stuck backlog cannot grow unbounded. MAYDAY
 * (sev 0) rows are never blocked by the cap — the outbox may temporarily exceed it instead.
 */
export const EMERGENCY_OUTBOX_SOFT_CAP = 20;
const EMERGENCY_CAP_BLOCKED_KEY = 'chatPanel.outboxEmergencyCapBlocked';
/** Per-row send watchdog so a hung TX cannot hold {@link withChatOutboxDrainLock} forever. */
const OUTBOX_DRAIN_ROW_TIMEOUT_MS = NETWORK_ACK_MAX_TIMEOUT_MS + 15_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;
const MECP_MAYDAY_PAYLOAD_RE = /^MECP\/0\b/i;
const MECP_SEVERITY_PAYLOAD_RE = /^MECP\/(\d)\b/i;

export function isEmergencyOutboxPriority(row: Pick<OutboxEntry, 'priority'>): boolean {
  return row.priority === 'emergency';
}

/** Incident ACK rows tagged via {@link incidentAckViewKey} (normal priority, App-drained). */
function isIncidentAckOutboxRow(row: Pick<OutboxEntry, 'viewKey'>): boolean {
  return parseIncidentAckViewKey(row.viewKey) != null;
}

/** Rows the App-level drain may send without ChatPanel mounted. */
function isAppManagedOutboxRow(row: Pick<OutboxEntry, 'priority' | 'viewKey'>): boolean {
  return isEmergencyOutboxPriority(row) || isIncidentAckOutboxRow(row);
}

/**
 * Rows the App-level drain may send without ChatPanel mounted: App-managed rows plus scheduled
 * sends, so a scheduled message still fires if the user is on another tab.
 */
export function isAppDrainedOutboxRow(row: OutboxEntry): boolean {
  return isAppManagedOutboxRow(row) || isScheduledOutboxRow(row);
}

/**
 * Null/omitted `identityId` is a legacy row and still drains.
 * A set id drains only while that identity is the connected one.
 * `connectedIdentityId === undefined` skips the check (callers that have not opted in).
 */
export function outboxRowMatchesConnectedIdentity(
  row: Pick<OutboxEntry, 'identityId'>,
  connectedIdentityId: string | null | undefined,
): boolean {
  if (connectedIdentityId === undefined) return true;
  if (row.identityId == null || row.identityId === '') return true;
  return connectedIdentityId != null && row.identityId === connectedIdentityId;
}

/** Rows shown for one conversation. Identity match does not require the radio to be up. */
export function outboxRowVisibleForConversation(
  row: OutboxEntry | null | undefined,
  viewKey: string,
  identityId: string | null | undefined,
): row is OutboxEntry {
  if (row?.viewKey !== viewKey) return false;
  if (row.identityId == null || row.identityId === '') return true;
  return identityId != null && row.identityId === identityId;
}

export function withOutboxIdentity(
  entry: OutboxEntryInput,
  identityId: string | null | undefined,
): OutboxEntryInput {
  if (entry.identityId != null && entry.identityId !== '') return entry;
  if (identityId == null || identityId === '') return entry;
  return { ...entry, identityId };
}

/** True when an outbox payload is an MECP severity-0 (MAYDAY) report. */
export function isMaydayEmergencyOutboxPayload(payload: string): boolean {
  return MECP_MAYDAY_PAYLOAD_RE.test(payload);
}

/** MECP severity digit, or +Infinity for non-MECP payloads (least urgent for cap eviction). */
function emergencyPayloadSeverity(payload: string): number {
  const match = MECP_SEVERITY_PAYLOAD_RE.exec(payload);
  return match?.[1] != null ? Number(match[1]) : Number.POSITIVE_INFINITY;
}

/**
 * Earliest future `nextRetryAt` among App-drained (`emergency`, incident-ACK, or scheduled-send)
 * `queued` / `failed` rows, or null when none are waiting on backoff.
 */
export function earliestEmergencyRetryAt(
  rows: readonly OutboxEntry[],
  now: number = Date.now(),
): number | null {
  let earliest: number | null = null;
  for (const r of rows) {
    if (!isAppDrainedOutboxRow(r)) continue;
    if (r.status !== 'queued' && r.status !== 'failed') continue;
    if (r.nextRetryAt == null || r.nextRetryAt <= now) continue;
    if (earliest == null || r.nextRetryAt < earliest) earliest = r.nextRetryAt;
  }
  return earliest;
}

/** Clamp a wall-clock target to a safe `setTimeout` delay. */
export function outboxRetryTimerDelayMs(at: number, now: number = Date.now()): number {
  return Math.min(Math.max(0, at - now), MAX_TIMER_DELAY_MS);
}

/** Legacy mesh-client `[i/N] ` chunk prefix on outbox payloads queued before single-packet. */
const LEGACY_MULTIPART_PREFIX_RE = /^\[\d+\/\d+\]\s/;

/**
 * True for durable outbox rows from before MeshCore single-packet: grouped multi-chunk sends
 * (`groupTotal > 1`) and/or payloads already prefixed with `[i/N] `. Single-packet protocols
 * must not TX these on upgrade — quarantine for user cancel/edit instead.
 */
function isLegacySinglePacketMultipartOutboxRow(row: OutboxEntry): boolean {
  if (!isMeshProtocol(row.protocol)) return false;
  if (getRadioCapabilities(row.protocol).composerMaxChunks > 1) return false;
  if (row.groupTotal != null && row.groupTotal > 1) return true;
  return LEGACY_MULTIPART_PREFIX_RE.test(row.payload);
}

/** Reset interrupted `sending` rows to `queued` (crash / failed status persist). */
async function recoverStuckSendingRows(listed: OutboxEntry[]): Promise<OutboxEntry[]> {
  const stuckSending = listed.filter((r) => r.status === 'sending');
  if (stuckSending.length === 0) return listed;
  await Promise.all(
    stuckSending.map((r) => window.electronAPI.chat.outbox.updateStatus(r.id, 'queued')),
  );
  return listed.map((r) => (r.status === 'sending' ? { ...r, status: 'queued' as const } : r));
}

function isRetryableOutboxRow(row: OutboxEntry, now: number): boolean {
  return (
    (row.status === 'queued' || row.status === 'failed') &&
    (isAppManagedOutboxRow(row) || now - outboxRowAgeAnchorMs(row) <= OUTBOX_MAX_AGE_MS) &&
    // Exhausted normal rows stay out of automatic drain; manual retry resets attemptCount to 0.
    (isAppManagedOutboxRow(row) || row.attemptCount < MAX_ATTEMPTS)
  );
}

function isEligibleForDrain(row: OutboxEntry, now: number): boolean {
  return isRetryableOutboxRow(row, now) && (row.nextRetryAt == null || row.nextRetryAt <= now);
}

/**
 * Earliest `nextRetryAt` among queued/failed rows that `isDrainable` accepts. A row already
 * due (nextRetryAt <= now) clamps to `now` so the timer fires immediately; callers must apply
 * the same identity/row-filter gate as their drain so an excluded row cannot hot-loop.
 */
export function earliestOutboxRetryAt(
  rows: readonly OutboxEntry[],
  now: number,
  isDrainable: (row: OutboxEntry) => boolean,
): number | null {
  let earliest: number | null = null;
  for (const r of rows) {
    if (!isRetryableOutboxRow(r, now)) continue;
    if (r.nextRetryAt == null) continue;
    if (!isDrainable(r)) continue;
    const at = r.nextRetryAt <= now ? now : r.nextRetryAt;
    if (earliest == null || at < earliest) earliest = at;
  }
  return earliest;
}

/** Drain order: emergency rows first, then oldest first. */
function compareDrainOrder(a: OutboxEntry, b: OutboxEntry): number {
  const pa = isEmergencyOutboxPriority(a) ? 0 : 1;
  const pb = isEmergencyOutboxPriority(b) ? 0 : 1;
  if (pa !== pb) return pa - pb;
  return a.createdAt - b.createdAt;
}

function retryDelayMs(row: Pick<OutboxEntry, 'priority'>, attemptCount: number): number {
  const delays = isEmergencyOutboxPriority(row) ? EMERGENCY_RETRY_DELAYS_MS : RETRY_DELAYS_MS;
  return delays[Math.min(attemptCount - 1, delays.length - 1)];
}

/** Mark the incident ACK'd once a tagged ACK outbox row actually leaves the radio. */
export function applyIncidentAckAfterOutboxSend(
  row: Pick<OutboxEntry, 'viewKey' | 'payload'>,
): void {
  const incidentId = parseIncidentAckViewKey(row.viewKey);
  if (incidentId == null) return;
  const store = useIncidentStore.getState();
  const inc = store.incidents[incidentId];
  if (inc == null || inc.status === 'resolved') return;
  // Decide from the *sent* payload — a queued R01 must not confirmBeacon if a beacon
  // started after the ACK was composed.
  const parsed = tryParseMecp(row.payload);
  if (parsed != null && isBeaconAck(parsed.codes)) {
    store.confirmBeacon(incidentId);
  } else {
    store.recordAck(incidentId, 'local');
  }
}

/**
 * Per-row send watchdog so a hung TX cannot hold {@link withChatOutboxDrainLock} forever.
 * The underlying send is not aborted — a timed-out attempt may still transmit later (duplicate
 * MECP is acceptable; callers should not assume cancellation).
 */
async function withOutboxDrainRowTimeout<T>(fn: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('chatPanel.outboxDrainTimeout'));
        }, OUTBOX_DRAIN_ROW_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer != null) clearTimeout(timer);
  }
}

async function finalizeSuccessfulOutboxSend(
  row: OutboxEntry,
  removeRow: (id: number) => void,
  updateRow: (id: number, patch: Partial<OutboxEntry>) => void,
): Promise<void> {
  applyIncidentAckAfterOutboxSend(row);
  try {
    await window.electronAPI.chat.outbox.remove(row.id);
    removeRow(row.id);
  } catch (removeErr: unknown) {
    console.warn('mcL0723 [useChatOutbox] remove after send failed', row.id, removeErr);
    const error = CHAT_OUTBOX_REMOVE_FAILED_KEY;
    const attemptCount = row.attemptCount + 1;
    try {
      await window.electronAPI.chat.outbox.updateStatus(
        row.id,
        'blocked',
        error,
        undefined,
        attemptCount,
      );
    } catch (persistErr: unknown) {
      console.warn('mcL0724 [useChatOutbox] block after remove failure failed', row.id, persistErr);
    }
    updateRow(row.id, { status: 'blocked', error, attemptCount });
  }
}

async function recordOutboxSendFailure(
  row: OutboxEntry,
  err: unknown,
  updateRow: (id: number, patch: Partial<OutboxEntry>) => void,
): Promise<void> {
  const errMsg = persistableChatSendError(err);
  const rawMsg = err instanceof Error ? err.message : errMsg;
  const isBlocked = isEncryptionBlockedSendError(rawMsg) || isEncryptionBlockedSendError(errMsg);
  const nextAttemptCount = row.attemptCount + 1;
  const newStatus: OutboxStatus = isBlocked ? 'blocked' : 'failed';
  // Emergency and incident-ACK rows never stop retrying on attempt count; encryption blocks
  // still halt them. Other normal rows stop after MAX_ATTEMPTS.
  const keepRetrying =
    !isBlocked && (isAppManagedOutboxRow(row) || nextAttemptCount < MAX_ATTEMPTS);
  const nextRetryAt = keepRetrying ? Date.now() + retryDelayMs(row, nextAttemptCount) : undefined;
  try {
    await window.electronAPI.chat.outbox.updateStatus(
      row.id,
      newStatus,
      errMsg,
      nextRetryAt,
      nextAttemptCount,
    );
  } catch (persistErr: unknown) {
    // Failure point: status may remain 'sending' in SQLite; mount + drain reset
    // sending→queued so the row is not stuck forever.
    console.warn('mcL0725 [useChatOutbox] persist failure status failed', row.id, persistErr);
  }
  updateRow(row.id, {
    status: newStatus,
    error: errMsg,
    attemptCount: nextAttemptCount,
    ...(nextRetryAt != null ? { nextRetryAt } : { nextRetryAt: null }),
  });
  console.warn('mcL0726 [useChatOutbox] send failed for outbox row', row.id, errMsg);
}

/**
 * Preserve a legacy multi-part MeshCore outbox row without calling sendFn.
 * Failure point: upgrade-path drain would otherwise TX incomplete `[i/N]` parts;
 * fallback: block with an explanatory error so the user can cancel or rewrite.
 */
async function quarantineLegacyMultipartOutboxRow(
  row: OutboxEntry,
  updateRow: (id: number, patch: Partial<OutboxEntry>) => void,
): Promise<void> {
  const error = 'chatPanel.outboxLegacyMultipartBlocked';
  try {
    await window.electronAPI.chat.outbox.updateStatus(row.id, 'blocked', error, undefined);
  } catch (persistErr: unknown) {
    console.warn('mcL0727 [useChatOutbox] quarantine legacy multipart failed', row.id, persistErr);
  }
  updateRow(row.id, { status: 'blocked', error, nextRetryAt: null });
  console.warn('mcL0728 [useChatOutbox] quarantined legacy multipart outbox row', row.id);
}

/**
 * When non-blocked emergency rows (including `newRow`) exceed {@link EMERGENCY_OUTBOX_SOFT_CAP},
 * block one other queued/failed emergency row: least urgent MECP severity first, then oldest.
 * MAYDAY (sev 0) rows are never chosen — if only MAYDAYs remain the outbox stays over cap.
 * Failure point: list / updateStatus IPC — logged; the new row stays queued so enqueue never
 * fails on cap bookkeeping.
 */
async function enforceEmergencyOutboxSoftCap(
  newRow: OutboxEntry,
  updateRow: (id: number, patch: Partial<OutboxEntry>) => void,
): Promise<void> {
  try {
    const listed = await window.electronAPI.chat.outbox.list(newRow.protocol);
    const activeOthers = listed.filter(
      (r) => isEmergencyOutboxPriority(r) && r.id !== newRow.id && r.status !== 'blocked',
    );
    if (activeOthers.length + 1 <= EMERGENCY_OUTBOX_SOFT_CAP) return;
    let victim: OutboxEntry | undefined;
    let victimSeverity = Number.NEGATIVE_INFINITY;
    for (const r of activeOthers) {
      if (r.status === 'sending') continue;
      if (isMaydayEmergencyOutboxPayload(r.payload)) continue;
      const severity = emergencyPayloadSeverity(r.payload);
      if (
        victim == null ||
        severity > victimSeverity ||
        (severity === victimSeverity && r.createdAt < victim.createdAt)
      ) {
        victim = r;
        victimSeverity = severity;
      }
    }
    if (victim == null) {
      console.warn('mcL0729 [useChatOutbox] emergency soft cap exceeded; only MAYDAY rows remain');
      return;
    }
    await window.electronAPI.chat.outbox.updateStatus(
      victim.id,
      'blocked',
      EMERGENCY_CAP_BLOCKED_KEY,
      undefined,
    );
    updateRow(victim.id, {
      status: 'blocked',
      error: EMERGENCY_CAP_BLOCKED_KEY,
      nextRetryAt: null,
    });
    console.warn('mcL0730 [useChatOutbox] emergency soft cap blocked row', victim.id);
  } catch (err: unknown) {
    console.warn('mcL0731 [useChatOutbox] emergency soft cap enforcement failed', newRow.id, err);
  }
}

/**
 * Retire an outbox row whose destination is permanently unroutable (e.g. orphan Reticulum DM
 * returning `null` or a DM-only row with a missing `toNode`). Marks `'blocked'` without retry
 * and without calling `applyIncidentAckAfterOutboxSend`.
 */
async function retireLocallyBlockedOutboxRow(
  row: OutboxEntry,
  updateRow: (id: number, patch: Partial<OutboxEntry>) => void,
): Promise<void> {
  const error = CHAT_SEND_ERROR_DEST_KEY_KEY;
  const attemptCount = row.attemptCount + 1;
  try {
    await window.electronAPI.chat.outbox.updateStatus(
      row.id,
      'blocked',
      error,
      undefined,
      attemptCount,
    );
  } catch (persistErr: unknown) {
    console.debug('[useChatOutbox] retire locally blocked row failed', row.id, persistErr);
  }
  updateRow(row.id, { status: 'blocked', error, nextRetryAt: null, attemptCount });
  console.debug('[useChatOutbox] retired unroutable outbox row as blocked', row.id);
}

async function sendOneOutboxRow(
  row: OutboxEntry,
  protocol: MeshProtocol,
  sendFn: ChatOutboxSendFn,
  reticulumReceiptTimeoutMs: number,
  updateRow: (id: number, patch: Partial<OutboxEntry>) => void,
  removeRow: (id: number) => void,
): Promise<void> {
  if (isOutboxRowRevoked(row.id)) {
    removeRow(row.id);
    return;
  }
  if (
    getRadioCapabilities(protocol).hasReticulumInterfaceConfig &&
    isEmergencyOutboxPriority(row) &&
    !isFiniteUint32NodeId(row.toNode)
  ) {
    await retireLocallyBlockedOutboxRow(row, updateRow);
    return;
  }
  await window.electronAPI.chat.outbox.updateStatus(row.id, 'sending');
  updateRow(row.id, { status: 'sending' });
  if (isOutboxRowRevoked(row.id)) {
    removeRow(row.id);
    return;
  }
  const signal = beginOutboxRowSend(row.id);
  let locallyBlocked = false;
  try {
    await withOutboxDrainRowTimeout(async () => {
      if (isOutboxRowRevoked(row.id)) {
        removeRow(row.id);
        return;
      }
      const reticulumIdentityId = protocol === 'reticulum' ? resolveReticulumIdentityId() : null;
      const sendResult = await sendFn(
        row.payload,
        row.channel,
        row.toNode ?? undefined,
        row.replyId ?? undefined,
      );
      // Keep the app-wide single-packet fast-send clock honest: a drained row is airtime too.
      if (
        isMeshProtocol(row.protocol) &&
        getRadioCapabilities(row.protocol).composerMaxChunks <= 1
      ) {
        recordMeshcoreSend();
      }
      if (sendResult === null) {
        // Explicit null = permanent local block (e.g. orphan Reticulum DM with no peer key) —
        // stop retrying so we never spawn duplicate `'blocked'` SQLite rows.
        locallyBlocked = true;
      } else if (isEmergencyOutboxPriority(row)) {
        // Radio accept is not delivery: keep the row until the network acknowledges it.
        setOutboxRowAwaitingAck(row.id, true);
        await awaitNetworkAck({
          protocol,
          sendResult,
          payload: row.payload,
          identityId: reticulumIdentityId,
          signal,
          ...(protocol === 'reticulum' ? { timeoutMs: reticulumReceiptTimeoutMs } : {}),
        });
      } else if (protocol === 'reticulum') {
        await assertReticulumSendAcked(reticulumIdentityId, sendResult, reticulumReceiptTimeoutMs);
      }
    });
    if (signal.aborted) {
      removeRow(row.id);
      return;
    }
    if (locallyBlocked) {
      await retireLocallyBlockedOutboxRow(row, updateRow);
      return;
    }
    await finalizeSuccessfulOutboxSend(row, removeRow, updateRow);
  } catch (err: unknown) {
    if (signal.aborted || isNetworkAckCancelledError(err)) {
      // User cancelled: the row is already deleted from SQLite; do not resurrect it.
      console.debug('[useChatOutbox] outbox row cancelled mid-send', row.id);
      removeRow(row.id);
      return;
    }

    await recordOutboxSendFailure(row, err, updateRow);
  } finally {
    endOutboxRowSend(row.id);
  }
}

export type ChatOutboxSendFn = (
  text: string,
  channel: number,
  destination?: number,
  replyId?: number,
) => Promise<string | null | undefined> | string | null | undefined;

export type OutboxRowPatchFn = (id: number, patch: Partial<OutboxEntry>) => void;

export interface DrainChatOutboxOnceOptions {
  protocol: MeshProtocol;
  sendFn: ChatOutboxSendFn;
  /** Re-checked before every row so a mid-drain disconnect stops further sends. */
  isSendAvailable: () => boolean;
  reticulumReceiptTimeoutMs?: number;
  /** Restrict which eligible rows are sent (App-level drain passes emergency + ACK rows). */
  rowFilter?: (row: OutboxEntry) => boolean;
  /**
   * Identity whose radio is connected. Undefined keeps legacy drain (every row).
   * Null drains only legacy rows. A string drains those plus that identity's rows.
   */
  connectedIdentityId?: string | null;
  /**
   * Read immediately before each send. An identity change during a long drain must stop
   * the rest of the pass instead of using the id captured when the eligible list was built.
   */
  getConnectedIdentityId?: () => string | null | undefined;
  onRowsListed?: (rows: OutboxEntry[]) => void;
  updateRow?: OutboxRowPatchFn;
  removeRow?: (id: number) => void;
}

export interface DrainChatOutboxOnceResult {
  /** Rows after this drain (listed at start, then patched by each send outcome). */
  rows: OutboxEntry[];
  /** Rows sent or quarantined during this drain. */
  attempted: number;
}

/**
 * One outbox drain pass for `protocol`, serialized by {@link withChatOutboxDrainLock} so
 * ChatPanel and the App-level emergency drain never send the same row twice. Rows are re-listed
 * from SQLite after acquiring the lock and sent emergency-first, then oldest-first.
 * Failure point: list / recover IPC — rejects to the caller (row statuses are left untouched).
 */
export function drainChatOutboxOnce({
  protocol,
  sendFn,
  isSendAvailable,
  reticulumReceiptTimeoutMs = RETICULUM_RECEIPT_TIMEOUT_MS,
  rowFilter,
  connectedIdentityId,
  getConnectedIdentityId,
  onRowsListed,
  updateRow,
  removeRow,
}: DrainChatOutboxOnceOptions): Promise<DrainChatOutboxOnceResult> {
  return withChatOutboxDrainLock(protocol, async () => {
    if (!isSendAvailable()) return { rows: [], attempted: 0 };
    await retryPendingOutboxRemovals(protocol);
    const listed = await window.electronAPI.chat.outbox.list(protocol);
    let current = (await recoverStuckSendingRows(listed)).filter((r) => !isOutboxRowRevoked(r.id));
    onRowsListed?.(current);
    const trackUpdate: OutboxRowPatchFn = (id, patch) => {
      current = current.map((r) => (r.id === id ? { ...r, ...patch } : r));
      updateRow?.(id, patch);
    };
    const trackRemove = (id: number) => {
      current = current.filter((r) => r.id !== id);
      removeRow?.(id);
    };
    const identityNow = () =>
      getConnectedIdentityId ? getConnectedIdentityId() : connectedIdentityId;
    const remaining = [...current].sort(compareDrainOrder);
    let attempted = 0;
    for (;;) {
      if (!isSendAvailable()) break;
      // Recompute the due time each pass so a row that becomes due while another row drains
      // is still sent in this pass.
      const now = Date.now();
      const identity = identityNow();
      const nextIndex = remaining.findIndex(
        (r) =>
          isEligibleForDrain(r, now) &&
          outboxRowMatchesConnectedIdentity(r, identity) &&
          (rowFilter == null || rowFilter(r)),
      );
      if (nextIndex < 0) break;
      let row = remaining[nextIndex];
      if (row == null) break;
      remaining.splice(nextIndex, 1);
      if (isScheduledOutboxRow(row)) {
        // A schedule edit can move this row while the drain holds an older snapshot. Re-read
        // the persisted row (under the drain lock) before treating the snapshot as authorization.
        const persisted = await window.electronAPI.chat.outbox.list(protocol);
        const fresh = persisted.find((r) => r.id === row.id);
        if (!fresh) {
          trackRemove(row.id);
          continue;
        }
        const freshNow = Date.now();
        if (
          isOutboxRowRevoked(fresh.id) ||
          !isEligibleForDrain(fresh, freshNow) ||
          !outboxRowMatchesConnectedIdentity(fresh, identityNow()) ||
          (rowFilter != null && !rowFilter(fresh))
        ) {
          trackUpdate(row.id, fresh);
          continue;
        }
        row = fresh;
      }
      if (isOutboxRowRevoked(row.id)) {
        trackRemove(row.id);
        continue;
      }
      attempted += 1;
      // Upgrade path: do not TX legacy MeshCore multi-split rows queued before single-packet.
      if (isLegacySinglePacketMultipartOutboxRow(row)) {
        await quarantineLegacyMultipartOutboxRow(row, trackUpdate);
        continue;
      }
      const sendRow = () =>
        sendOneOutboxRow(
          row,
          protocol,
          sendFn,
          reticulumReceiptTimeoutMs,
          trackUpdate,
          trackRemove,
        );
      // Meshtastic-only pacing, shared with ChatComposer so live sends and outbox drain cannot
      // race firmware's TEXT_MESSAGE_APP RATE_LIMIT_EXCEEDED window. Single-packet protocols
      // drain without a client interval — they only advance the fast-send clock after success.
      if (protocol === 'meshtastic') {
        await withMeshtasticTextSendPacing(sendRow);
      } else {
        await sendRow();
      }
    }
    return { rows: current, attempted };
  });
}

export interface UseChatOutboxOptions {
  protocol: MeshProtocol;
  /**
   * Active identity for this chat. When set (including null), drain and the queue stamp
   * are identity-scoped. Omit to keep the legacy "whichever radio is up" drain.
   */
  identityId?: string | null;
  isSendAvailable: boolean;
  /** Restrict which eligible rows are sent (e.g. hold channel rows until the live dump). */
  rowFilter?: (row: OutboxEntry) => boolean;
  /** Test override for deterministic timeout coverage. */
  reticulumReceiptTimeoutMs?: number;
  sendFn: ChatOutboxSendFn;
}

export interface ScheduledSendPatch {
  payload?: string;
  scheduledAt?: number;
}

export interface UseChatOutbox {
  rows: OutboxEntry[];
  queue: (entry: OutboxEntryInput) => Promise<OutboxEntry>;
  retry: (id: number) => void;
  cancel: (id: number) => void;
  /** Remove a row and wait for persistence; rejects so callers can fail closed. */
  discard: (id: number) => Promise<void>;
  /** Synchronously revoke rows so a concurrent drain cannot send them before cleanup. */
  revokeRows: (ids: readonly number[]) => void;
  /** Publish staged scheduled rows once every chunk is persisted, under the drain lock. */
  publishScheduled: (ids: readonly number[], scheduledAt: number) => Promise<void>;
  /**
   * Change a scheduled send's time and/or text (multi-part rows: time only). Resolves false when
   * the row is no longer scheduled, the time is invalid, or persistence failed (row unchanged).
   */
  editScheduled: (id: number, patch: ScheduledSendPatch) => Promise<boolean>;
  drainNow: () => Promise<void>;
}

export function useChatOutbox({
  protocol,
  identityId,
  isSendAvailable,
  rowFilter,
  reticulumReceiptTimeoutMs = RETICULUM_RECEIPT_TIMEOUT_MS,
  sendFn,
}: UseChatOutboxOptions): UseChatOutbox {
  const [rows, setRows] = useState<OutboxEntry[]>([]);
  const rowsRef = useRef<OutboxEntry[]>(rows);
  const drainingRef = useRef(false);
  const drainAgainRef = useRef(false);
  const isSendAvailableRef = useRef(isSendAvailable);
  const identityIdRef = useRef(identityId);
  const sendFnRef = useRef(sendFn);
  const rowFilterRef = useRef(rowFilter);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const drainOnceRef = useRef<() => Promise<void>>(() => Promise.resolve());
  useEffect(() => {
    isSendAvailableRef.current = isSendAvailable;
    identityIdRef.current = identityId;
    sendFnRef.current = sendFn;
    rowFilterRef.current = rowFilter;
  }, [identityId, isSendAvailable, rowFilter, sendFn]);
  useEffect(() => {
    rowsRef.current = rows;
  }, [rows]);

  const scheduleRetryTimer = useCallback((snapshot: readonly OutboxEntry[]) => {
    if (retryTimerRef.current != null) {
      clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    const identity = identityIdRef.current;
    const filter = rowFilterRef.current;
    const at = earliestOutboxRetryAt(snapshot, Date.now(), (row) => {
      if (!outboxRowMatchesConnectedIdentity(row, identity)) return false;
      return filter == null || filter(row);
    });
    if (at == null) return;
    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null;
      void drainOnceRef.current();
    }, outboxRetryTimerDelayMs(at));
  }, []);

  useEffect(
    () => () => {
      if (retryTimerRef.current != null) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    },
    [],
  );

  // Load outbox rows on mount; reset any 'sending' rows left from a prior crash to 'queued'
  useEffect(() => {
    // Retry failed revocations in parallel; a successful retry notifies rows-changed to reload.
    void retryPendingOutboxRemovals(protocol);
    window.electronAPI.chat.outbox
      .list(protocol)
      .then(async (loaded) => {
        const stale = loaded.filter((r) => r.status === 'sending');
        if (stale.length > 0) {
          await Promise.all(
            stale.map((r) => window.electronAPI.chat.outbox.updateStatus(r.id, 'queued')),
          );
        }
        setRows(
          loaded.map((r) =>
            r.status === 'sending' ? { ...r, status: 'queued' satisfies OutboxStatus } : r,
          ),
        );
      })
      .catch((err: unknown) => {
        console.warn('mcL0732 [useChatOutbox] load failed', err);
      });
  }, [protocol]);

  // App-level emergency drain changed rows out of band — reload so the UI is not stale.
  useEffect(() => {
    return subscribeChatOutboxRowsChanged(protocol, () => {
      window.electronAPI.chat.outbox
        .list(protocol)
        .then((loaded) => {
          setRows(loaded);
          scheduleRetryTimer(loaded);
        })
        .catch((err: unknown) => {
          console.warn('mcL0733 [useChatOutbox] reload after external drain failed', err);
        });
    });
  }, [protocol, scheduleRetryTimer]);

  const updateRow = useCallback((id: number, patch: Partial<OutboxEntry>) => {
    setRows((prev) => prev.map((r: OutboxEntry) => (r.id === id ? { ...r, ...patch } : r)));
  }, []);

  const removeRow = useCallback((id: number) => {
    setRows((prev) => prev.filter((r) => r.id !== id));
  }, []);

  const drainOnce = useCallback(async () => {
    if (!isSendAvailable) return;
    if (drainingRef.current) {
      drainAgainRef.current = true;
      return;
    }
    drainingRef.current = true;
    try {
      const result = await drainChatOutboxOnce({
        protocol,
        sendFn: (text, channel, destination, replyId) =>
          sendFnRef.current(text, channel, destination, replyId),
        isSendAvailable: () => isSendAvailableRef.current,
        getConnectedIdentityId: () => identityIdRef.current,
        ...(rowFilterRef.current != null ? { rowFilter: rowFilterRef.current } : {}),
        reticulumReceiptTimeoutMs,
        onRowsListed: setRows,
        updateRow,
        removeRow,
      });
      scheduleRetryTimer(result.rows);
    } catch (err: unknown) {
      console.warn('mcL0734 [useChatOutbox] drainOnce failed', err);
    } finally {
      drainingRef.current = false;
      if (drainAgainRef.current) {
        drainAgainRef.current = false;
        void drainOnceRef.current();
      }
    }
  }, [
    protocol,
    isSendAvailable,
    reticulumReceiptTimeoutMs,
    updateRow,
    removeRow,
    scheduleRetryTimer,
  ]);

  useEffect(() => {
    drainOnceRef.current = drainOnce;
  }, [drainOnce]);

  // Drain when send becomes available, or when protocol changes while already connected
  useEffect(() => {
    if (isSendAvailable) {
      // Fire-and-forget drain; setState happens asynchronously inside drainOnce.
      void drainOnce();
    }
    // drainOnce intentionally omitted: only trigger on availability/protocol/identity change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [identityId, isSendAvailable, protocol, rowFilter]);

  // Allow runtimes to trigger drain on peer announce / path update
  useEffect(() => {
    return registerChatOutboxDrainListener(protocol, () => {
      void drainOnce();
    });
  }, [protocol, drainOnce]);

  const queue = useCallback(
    async (entry: OutboxEntryInput): Promise<OutboxEntry> => {
      const newRow = await window.electronAPI.chat.outbox.add(
        withOutboxIdentity(entry, identityIdRef.current),
      );
      setRows((prev) => [...prev, newRow]);
      if (isEmergencyOutboxPriority(newRow)) {
        await enforceEmergencyOutboxSoftCap(newRow, updateRow);
      }
      if (isSendAvailable) {
        // Attempt immediate drain on next tick
        setTimeout(() => void drainOnce(), 0);
      } else {
        scheduleRetryTimer([...rowsRef.current, newRow]);
      }
      return newRow;
    },
    [drainOnce, isSendAvailable, updateRow, scheduleRetryTimer],
  );

  const revokeRows = useCallback((ids: readonly number[]) => {
    for (const id of ids) {
      abortOutboxRowSend(id);
      markOutboxRowRevoked(id);
    }
  }, []);

  const publishScheduled = useCallback(
    async (ids: readonly number[], scheduledAt: number): Promise<void> => {
      if (ids.length === 0) return;
      await withChatOutboxDrainLock(protocol, async () => {
        const published: number[] = [];
        try {
          for (const id of ids) {
            if (isOutboxRowRevoked(id)) {
              throw new Error('scheduled row revoked before publish');
            }
            await window.electronAPI.chat.outbox.updateStatus(id, 'queued', undefined, scheduledAt);
            published.push(id);
          }
        } catch (err: unknown) {
          for (const id of published) {
            await window.electronAPI.chat.outbox
              .updateStatus(id, 'blocked', 'chatPanel.scheduleSendFailed', undefined)
              .catch((revertErr: unknown) => {
                console.debug('[useChatOutbox] revert staged scheduled row failed', id, revertErr);
              });
          }
          throw err;
        }
        const publishedIds = new Set(ids);
        const nextRows = rowsRef.current.map((r) =>
          publishedIds.has(r.id)
            ? { ...r, status: 'queued' as const, error: null, nextRetryAt: scheduledAt }
            : r,
        );
        rowsRef.current = nextRows;
        setRows(nextRows);
        scheduleRetryTimer(nextRows);
      });
    },
    [protocol, scheduleRetryTimer],
  );

  const retry = useCallback(
    (id: number) => {
      if (isOutboxRowRevoked(id)) {
        void retryPendingOutboxRemovals(protocol);
        return;
      }
      // Reset status + attempt budget so an exhausted row can enter automatic drain again.
      void window.electronAPI.chat.outbox
        .updateStatus(id, 'queued', undefined, undefined, 0)
        .then(() => {
          updateRow(id, { status: 'queued', error: null, nextRetryAt: null, attemptCount: 0 });
          return drainOnce();
        })
        .catch((err: unknown) => {
          console.warn('mcL0735 [useChatOutbox] retry failed', err);
        });
    },
    [drainOnce, protocol, updateRow],
  );

  const discard = useCallback(
    async (id: number): Promise<void> => {
      // Stop an in-flight send / network-ACK wait first so the drain does not re-persist it.
      abortOutboxRowSend(id);
      // Revoke before taking the drain lock so a drain that already passed its fresh-row
      // check still refuses to send this row.
      markOutboxRowRevoked(id);
      await withChatOutboxDrainLock(protocol, async () => {
        try {
          await window.electronAPI.chat.outbox.remove(id);
          clearOutboxRowRevocation(id);
          removeRow(id);
        } catch (err: unknown) {
          // Deletion failed: keep the row revoked and hand retry ownership to the module-level
          // pending registry so it stays retryable after this composer/panel unmounts.
          registerPendingOutboxRemoval(protocol, id);
          try {
            await window.electronAPI.chat.outbox.updateStatus(
              id,
              'blocked',
              'chatPanel.scheduleSendFailed',
              undefined,
            );
          } catch (persistErr: unknown) {
            console.debug('[useChatOutbox] mark revoked row blocked failed', id, persistErr);
          }
          updateRow(id, {
            status: 'blocked',
            error: 'chatPanel.scheduleSendFailed',
            nextRetryAt: null,
          });
          throw err;
        }
      });
    },
    [protocol, removeRow, updateRow],
  );

  const cancel = useCallback(
    (id: number) => {
      void discard(id).catch((err: unknown) => {
        console.warn('mcL0736 [useChatOutbox] cancel failed', err);
      });
    },
    [discard],
  );

  const editScheduled = useCallback(
    async (id: number, patch: ScheduledSendPatch): Promise<boolean> => {
      return withChatOutboxDrainLock(protocol, async () => {
        try {
          const current = await window.electronAPI.chat.outbox.list(protocol);
          const row = current.find((r) => r.id === id);
          if (row == null || !isScheduledOutboxRow(row)) return false;
          const scheduledAt = patch.scheduledAt ?? row.nextRetryAt;
          if (scheduledAt == null || validateScheduledAt(scheduledAt) !== 'ok') return false;
          const payload = patch.payload?.trim();
          const textChanged = payload != null && payload !== row.payload;
          if (textChanged && (payload.length === 0 || row.groupId != null)) return false;
          if (textChanged) {
            // Failure point: add-then-remove so a failed add never loses the message. If the old row
            // cannot be removed we drop the new one, leaving the original untouched.
            const added = await window.electronAPI.chat.outbox.add({
              protocol: row.protocol,
              viewKey: row.viewKey,
              channel: row.channel,
              toNode: row.toNode,
              payload,
              replyId: row.replyId,
              status: 'queued',
              error: null,
              nextRetryAt: scheduledAt,
              groupId: null,
              groupIndex: null,
              groupTotal: null,
              // Keep a legacy null. Stamping the current identity would change which radio sends it.
              identityId: row.identityId ?? null,
            });
            try {
              abortOutboxRowSend(id);
              await window.electronAPI.chat.outbox.remove(id);
            } catch (removeErr: unknown) {
              await window.electronAPI.chat.outbox.remove(added.id).catch((e: unknown) => {
                console.warn('mcL0737 [useChatOutbox] rollback of edited scheduled row failed', e);
              });
              throw removeErr;
            }
            const next = [...current.filter((r) => r.id !== id), added];
            setRows(next);
            scheduleRetryTimer(next);
            return true;
          }
          const targets = scheduledGroupRows(current, row).filter(isScheduledOutboxRow);
          const done: number[] = [];
          try {
            for (const target of targets) {
              await window.electronAPI.chat.outbox.updateStatus(
                target.id,
                'queued',
                undefined,
                scheduledAt,
              );
              done.push(target.id);
            }
          } catch (persistErr: unknown) {
            // Partial multi-part failure: restore the rows already moved so the group stays aligned.
            await Promise.all(
              done.map((doneId) =>
                window.electronAPI.chat.outbox
                  .updateStatus(doneId, 'queued', undefined, row.nextRetryAt ?? undefined)
                  .catch((e: unknown) => {
                    console.warn('mcL0738 [useChatOutbox] reschedule rollback failed', doneId, e);
                  }),
              ),
            );
            throw persistErr;
          }
          const next = current.map((r) =>
            done.includes(r.id) ? { ...r, nextRetryAt: scheduledAt } : r,
          );
          setRows(next);
          scheduleRetryTimer(next);
          return true;
        } catch (err: unknown) {
          console.warn('mcL0739 [useChatOutbox] editScheduled failed', id, err);
          return false;
        }
      });
    },
    [protocol, scheduleRetryTimer],
  );
  return {
    rows,
    queue,
    retry,
    cancel,
    discard,
    revokeRows,
    publishScheduled,
    editScheduled,
    drainNow: drainOnce,
  };
}
