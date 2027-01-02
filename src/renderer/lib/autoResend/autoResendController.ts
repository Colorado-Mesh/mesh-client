import { create } from 'zustand';

import { isMeshtasticBroadcastNodeNum } from '@/shared/nodeNameUtils';

import { getConnection } from '../../stores/connectionStore';
import {
  deleteMessage,
  isGroupChannelRecord,
  type MessageRecord,
  subscribeMessageStoreEvents,
  useMessageStore,
} from '../../stores/messageStore';
import { omitRecordKey } from '../../stores/storeUtils';
import { isEncryptionBlockedSendError } from '../chatSendErrorI18n';
import { connectionDriver } from '../drivers/ConnectionDriver';
import { errLikeToLogString } from '../errLikeToLogString';
import { getIdentityIdForProtocol } from '../identityByProtocol';
import { tryParseMecp } from '../mecp/mecpMessages';
import { getRadioCapabilities } from '../radio/providerFactory';
import { noteSerialDeliveryFailure } from '../serialDeliveryHealth';
import { tryGetMeshtasticSession } from '../sessions/meshtasticSession';
import type { IdentityId, MeshProtocol } from '../types';
import { autoResendDelayMs, REGULAR_MESSAGE_MAX_AUTO_RESENDS } from './autoResendPolicy';

/** A scheduled automatic resend of one failed bubble. */
interface AutoResendEntry {
  identityId: IdentityId;
  protocol: MeshProtocol;
  messageId: string;
  /** Resend number this entry performs (1..{@link REGULAR_MESSAGE_MAX_AUTO_RESENDS}). */
  attempt: number;
  nextAt: number;
}

interface AutoResendState {
  /** Keyed by {@link autoResendKey}; drives the failed-bubble countdown + Cancel retry. */
  entries: Record<string, AutoResendEntry>;
}

export const useAutoResendStore = create<AutoResendState>()(() => ({ entries: {} }));

export function autoResendKey(protocol: MeshProtocol, messageId: string): string {
  return `${protocol}:${messageId}`;
}

/** Store id ChatPanel bubbles map to (mirrors `chatMessageToMessageRecord`). */
export function autoResendMessageId(msg: {
  storeId?: string;
  reticulum_message_hash?: string;
  packetId?: number;
}): string | null {
  return (
    msg.storeId ??
    msg.reticulum_message_hash ??
    (msg.packetId != null ? String(msg.packetId) : null)
  );
}

export type AutoResendSendFn = (
  protocol: MeshProtocol,
  args: {
    text: string;
    channelIndex: number;
    destination?: number;
    replyTo?: string;
    retryOfStoreId?: string;
  },
) => string | null | undefined;

interface TrackedOutbound {
  identityId: IdentityId;
  protocol: MeshProtocol;
  /** Automatic resends already spent on this message's lineage. */
  resendsUsed: number;
  /** Store id of the lineage's first send, before any re-key or resend. */
  originId: string;
  /** Own node the lineage's first send was written for; 0 when it was not known then. */
  ownNodeNum: number;
}

/**
 * How a tracked send's lineage ended: acknowledged, or given up on (still failed after the last
 * automatic resend, a resend that could not start, another or no radio in the meantime, or
 * {@link giveUpAutoResend}). A manual Resend or a cancelled retry ends it without an outcome.
 */
export interface AutoResendOutcome {
  identityId: IdentityId;
  protocol: MeshProtocol;
  /** Store id the lineage's first send had when it was made. */
  originId: string;
  outcome: 'acked' | 'gave-up';
}

const outcomeListeners = new Set<(outcome: AutoResendOutcome) => void>();

/** Hear how each tracked send's lineage ends. Returns an unsubscribe. */
export function subscribeAutoResendOutcomes(
  listener: (outcome: AutoResendOutcome) => void,
): () => void {
  outcomeListeners.add(listener);
  return () => {
    outcomeListeners.delete(listener);
  };
}

function emitOutcome(
  info: TrackedOutbound,
  outcome: AutoResendOutcome['outcome'],
  isDeliveryFailure = outcome === 'gave-up',
): void {
  const event: AutoResendOutcome = {
    identityId: info.identityId,
    protocol: info.protocol,
    originId: info.originId,
    outcome,
  };
  // Without a link, or while it closes, a failure says nothing about the USB port.
  if (isDeliveryFailure && connectionDriver.getHandle(info.identityId)) {
    const connectionType = getConnection(info.identityId)?.connectionType ?? null;
    noteSerialDeliveryFailure({ reason: 'auto-resend-gave-up', connectionType });
  }
  for (const listener of outcomeListeners) {
    try {
      listener(event);
    } catch (err: unknown) {
      console.warn('mcL0782 [autoResend] outcome listener failed ' + errLikeToLogString(err));
    }
  }
}

/** Bound on tracked session sends; oldest are dropped first (Map insertion order). */
const MAX_TRACKED_OUTBOUND = 500;

/** How often a resend that is due looks whether the radio is set up. */
const SETUP_CHECK_MS = 1_000;

const tracked = new Map<string, TrackedOutbound>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
let sendFn: AutoResendSendFn | null = null;
let resolveProtocol: (identityId: IdentityId) => MeshProtocol | null = () => null;
/**
 * Lineage for the in-flight `sendFn` call from {@link fireResend}. The message-store
 * `sending` event runs inside `sendFn` (before it returns), and without this would seed
 * `resendsUsed: 0` — then an immediate fail (e.g. missing MeshCore DM key) schedules
 * attempt 1 / 15s again forever.
 */
let pendingResendLineage: TrackedOutbound | null = null;

function trackOutbound(key: string, value: TrackedOutbound): void {
  if (tracked.size >= MAX_TRACKED_OUTBOUND && !tracked.has(key)) {
    const oldest = tracked.keys().next();
    if (!oldest.done) tracked.delete(oldest.value);
  }
  tracked.set(key, value);
}

function clearEntry(key: string): void {
  const timer = timers.get(key);
  if (timer != null) clearTimeout(timer);
  timers.delete(key);
  useAutoResendStore.setState((s) => {
    if (!Object.hasOwn(s.entries, key)) return s;
    return { entries: omitRecordKey(s.entries, key) };
  });
}

/**
 * Regular own sends only: MECP has its own until-acknowledged outbox retry; tapbacks and
 * channel floods without a failing delivery signal (MeshCore) are skipped.
 */
export function isAutoResendEligible(protocol: MeshProtocol, record: MessageRecord): boolean {
  if (record.tapback) return false;
  if (record.roomServerId != null) return false;
  if (record.status === 'blocked') return false;
  if (record.error != null && isEncryptionBlockedSendError(record.error)) return false;
  if (tryParseMecp(record.payload) != null) return false;
  if (isGroupChannelRecord(record) && !getRadioCapabilities(protocol).hasChannelDeliveryAck) {
    return false;
  }
  // Protocol-specific: MeshCom hasChannelDeliveryAck is for DM/gateway ACKs only —
  // GRC / ALL floods still accept on wire without a failing delivery signal.
  if (protocol === 'meshcom' && isGroupChannelRecord(record)) {
    return false;
  }
  return true;
}

function recordFor(identityId: IdentityId, messageId: string): MessageRecord | undefined {
  const bucket = useMessageStore.getState().messages[identityId] as
    Record<string, MessageRecord> | undefined;
  return bucket?.[messageId];
}

function resendArgsFor(record: MessageRecord): Parameters<AutoResendSendFn>[1] {
  const isChannel = isGroupChannelRecord(record) || isMeshtasticBroadcastNodeNum(record.to);
  return {
    text: record.payload,
    channelIndex: record.channelIndex,
    ...(isChannel ? {} : { destination: record.to }),
    ...((record.reticulumReplyToHash ?? record.replyTo) != null
      ? { replyTo: record.reticulumReplyToHash ?? record.replyTo }
      : {}),
    retryOfStoreId: record.reticulumMessageHash ?? record.id,
  };
}

/** Drop the superseded failed bubble (Reticulum re-keys it via `retryOfStoreId` instead). */
function removeSupersededBubble(protocol: MeshProtocol, identityId: IdentityId, id: string): void {
  if (protocol === 'reticulum') return;
  deleteMessage(identityId, id);
  const packetId = Number(id);
  if (!Number.isInteger(packetId) || packetId < 0) return;
  if (protocol !== 'meshtastic' && protocol !== 'meshcore') return;
  void window.electronAPI.db
    .deleteFailedOutboundMessage(protocol, identityId, packetId >>> 0)
    .catch((err: unknown) => {
      console.warn('mcL0783 [autoResend] delete superseded failed row ' + errLikeToLogString(err));
    });
}

/**
 * Whether a resend would still carry the name its message was written in. Null while there is no
 * radio to ask. Until one has said whose it is, the own number is 0, or on Meshtastic the previous
 * radio's.
 */
function isFromSameNode({ identityId, protocol, ownNodeNum }: TrackedOutbound): boolean | null {
  const { status, myNodeNum: current } = getConnection(identityId) ?? {};
  // Protocol-specific: these have an identity for each mesh profile, which all its radios share.
  if (protocol === 'meshtastic' || protocol === 'meshcore') {
    const activeId = getIdentityIdForProtocol(protocol);
    if (activeId != null && activeId !== identityId) return false;
    if (status === 'connecting' || status === 'reconnecting') return null;
  }
  return !current || !ownNodeNum || current === ownNodeNum;
}

/**
 * Protocol-specific: without a radio, Meshtastic sends over MQTT, and the channel numbers then mean
 * the channels of the MQTT settings. Tracked messages were written with a radio, and their first
 * send was published too if their channel allows it. Null while the app reconnects: the status says
 * so only after the lost link is closed.
 */
function isWithoutRadio(protocol: MeshProtocol): boolean | null {
  const session = protocol === 'meshtastic' ? tryGetMeshtasticSession() : null;
  if (session?.hasRadio?.() !== false) return false;
  return session.isReconnecting?.() ? null : true;
}

function fireResend(key: string): void {
  const entry = useAutoResendStore.getState().entries[key] as AutoResendEntry | undefined;
  clearEntry(key);
  if (!entry || !sendFn) return;
  const record = recordFor(entry.identityId, entry.messageId);
  const info: TrackedOutbound = tracked.get(key) ?? {
    identityId: entry.identityId,
    protocol: entry.protocol,
    resendsUsed: entry.attempt - 1,
    originId: entry.messageId,
    ownNodeNum: record?.from ?? 0,
  };
  // Superseded meanwhile (manual Resend, Reticulum announce resend, late ACK).
  if (record?.status !== 'failed') {
    // Keep tracking while status is somehow `sending` again; drop missing/acked rows.
    if (record?.status !== 'sending') {
      tracked.delete(key);
      if (record?.status === 'acked') emitOutcome(info, 'acked');
    }
    return;
  }
  const isSameNode = isFromSameNode(info);
  const noRadio = isWithoutRadio(entry.protocol);
  if (isSameNode === null || noRadio === null) {
    schedule(key, info, entry.messageId, Date.now(), SETUP_CHECK_MS);
    return;
  }
  tracked.delete(key);
  if (!isSameNode || noRadio) {
    emitOutcome(info, 'gave-up', false);
    return;
  }
  const nextLineage: TrackedOutbound = {
    identityId: entry.identityId,
    protocol: entry.protocol,
    resendsUsed: entry.attempt,
    originId: info.originId,
    ownNodeNum: info.ownNodeNum,
  };
  let newId: string | null | undefined;
  pendingResendLineage = nextLineage;
  try {
    newId = sendFn(entry.protocol, resendArgsFor(record));
  } catch (err: unknown) {
    console.warn('mcL0784 [autoResend] resend failed to start ' + errLikeToLogString(err));
    emitOutcome(info, 'gave-up');
    return;
  } finally {
    pendingResendLineage = null;
  }
  if (newId == null || newId === '') {
    emitOutcome(info, 'gave-up');
    return;
  }
  const newKey = autoResendKey(entry.protocol, newId);
  // Synchronous terminal outcome during sendFn may already have emitted gave-up via
  // evaluateTrackedOutbound and dropped the lineage — do not restore it.
  if (!tracked.has(newKey)) {
    const recordAfter = recordFor(entry.identityId, newId);
    const alreadyGaveUp =
      recordAfter?.status === 'failed' &&
      nextLineage.resendsUsed >= REGULAR_MESSAGE_MAX_AUTO_RESENDS;
    if (!alreadyGaveUp) {
      // `sending` may already have tracked via pendingResendLineage; refresh to be sure.
      trackOutbound(newKey, nextLineage);
    }
  }
  if (newId !== entry.messageId) {
    removeSupersededBubble(entry.protocol, entry.identityId, entry.messageId);
  }
}

function schedule(
  key: string,
  info: TrackedOutbound,
  messageId: string,
  now: number,
  delayMs = autoResendDelayMs(info.resendsUsed + 1),
): void {
  const attempt = info.resendsUsed + 1;
  const nextAt = now + delayMs;
  const prevTimer = timers.get(key);
  if (prevTimer != null) clearTimeout(prevTimer);
  useAutoResendStore.setState((s) => ({
    entries: {
      ...s.entries,
      [key]: { identityId: info.identityId, protocol: info.protocol, messageId, attempt, nextAt },
    },
  }));
  timers.set(
    key,
    setTimeout(() => {
      fireResend(key);
    }, nextAt - now),
  );
}

/** Re-check tracked session sends (O(tracked), not O(messages)). */
function evaluateTrackedOutbound(now: number = Date.now()): void {
  const entries = useAutoResendStore.getState().entries;
  for (const [key, info] of [...tracked]) {
    const messageId = key.slice(info.protocol.length + 1);
    const record = recordFor(info.identityId, messageId);
    if (!record) continue;
    if (record.status === 'acked') {
      tracked.delete(key);
      clearEntry(key);
      emitOutcome(info, 'acked');
      continue;
    }
    // Missing-key / orphan DM: terminal Blocked — never schedule hop-ACK-style retries.
    if (
      record.status === 'blocked' ||
      (record.error != null && isEncryptionBlockedSendError(record.error))
    ) {
      tracked.delete(key);
      clearEntry(key);
      continue;
    }
    if (record.status !== 'failed' || Object.hasOwn(entries, key)) continue;
    if (info.resendsUsed >= REGULAR_MESSAGE_MAX_AUTO_RESENDS) {
      tracked.delete(key);
      emitOutcome(info, 'gave-up');
      continue;
    }
    schedule(key, info, messageId, now);
  }
}

/** Stop the pending automatic resend; manual Resend stays available. */
export function cancelAutoResend(protocol: MeshProtocol, messageId: string): void {
  const key = autoResendKey(protocol, messageId);
  clearEntry(key);
  tracked.delete(key);
}

/** As {@link cancelAutoResend} when it was not the user's choice: whoever follows it hears that. */
export function giveUpAutoResend(protocol: MeshProtocol, messageId: string): void {
  const info = tracked.get(autoResendKey(protocol, messageId));
  cancelAutoResend(protocol, messageId);
  if (info) emitOutcome(info, 'gave-up');
}

function onRenamed(identityId: IdentityId, fromId: string, toId: string): void {
  const protocol = resolveProtocol(identityId);
  if (protocol == null) return;
  const fromKey = autoResendKey(protocol, fromId);
  const info = tracked.get(fromKey);
  if (!info) return;
  tracked.delete(fromKey);
  const entry = useAutoResendStore.getState().entries[fromKey] as AutoResendEntry | undefined;
  clearEntry(fromKey);
  trackOutbound(autoResendKey(protocol, toId), info);
  if (entry) evaluateTrackedOutbound();
}

/**
 * Start watching own sends for failures. `send` issues a resend and returns the new store id;
 * `protocolOf` maps an identity to its protocol. Returns a teardown.
 */
export function startAutoResend(
  send: AutoResendSendFn,
  protocolOf: (identityId: IdentityId) => MeshProtocol | null,
): () => void {
  sendFn = send;
  resolveProtocol = protocolOf;
  const unsubEvents = subscribeMessageStoreEvents((event) => {
    if (event.type === 'renamed') {
      onRenamed(event.identityId, event.fromId, event.toId);
      return;
    }
    if (event.type !== 'added') return;
    const record = event.record;
    if (record.status !== 'sending') return;
    const protocol = protocolOf(event.identityId);
    if (protocol == null || !isAutoResendEligible(protocol, record)) return;
    const key = autoResendKey(protocol, record.id);
    if (!tracked.has(key)) {
      const lineage = pendingResendLineage;
      trackOutbound(
        key,
        lineage?.protocol === protocol
          ? {
              identityId: event.identityId,
              protocol,
              resendsUsed: lineage.resendsUsed,
              originId: lineage.originId,
              ownNodeNum: lineage.ownNodeNum,
            }
          : {
              identityId: event.identityId,
              protocol,
              resendsUsed: 0,
              originId: record.id,
              ownNodeNum: record.from,
            },
      );
    }
  });
  const unsubStore = useMessageStore.subscribe(() => {
    if (tracked.size > 0) evaluateTrackedOutbound();
  });
  return () => {
    unsubEvents();
    unsubStore();
    sendFn = null;
    pendingResendLineage = null;
  };
}

/** Test seam: drop all tracked sends, timers, and entries. */
export function resetAutoResendForTests(): void {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
  tracked.clear();
  outcomeListeners.clear();
  sendFn = null;
  pendingResendLineage = null;
  resolveProtocol = () => null;
  useAutoResendStore.setState({ entries: {} });
}
