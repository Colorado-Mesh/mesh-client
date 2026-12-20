import { CHAT_SEND_ERROR_DEST_KEY_KEY } from '@/renderer/lib/chatSendErrorI18n';
import i18n from '@/renderer/lib/i18n';
import { asAppTranslationKey } from '@/renderer/lib/i18nKeys';
import { markOutboundBlocked } from '@/renderer/lib/markOutboundBlocked';
import { clearSfHistoryFetchForWirePacket } from '@/renderer/lib/meshtasticBacklogUtils';
import { meshtasticPacketIdsEqual } from '@/renderer/lib/meshtasticMessageDedup';
import { noteSerialDeliveryFailure } from '@/renderer/lib/serialDeliveryHealth';
import { resolveMeshtasticOutboundStoreKey } from '@/renderer/lib/sessions/meshtasticSession';
import { messageRecordsToChatMessages } from '@/renderer/lib/storeRecordAdapters';
import type { ChatMessage } from '@/renderer/lib/types';
import { getConnection } from '@/renderer/stores/connectionStore';
import { updateMessageStatus, useMessageStore } from '@/renderer/stores/messageStore';
import { isMeshtasticBroadcastNodeNum } from '@/shared/nodeNameUtils';

import { meshtasticRoutingErrorName } from './meshtasticApplyErrorMessage';
import {
  hasMeshtasticNonChatOutboundInFlight,
  isMeshtasticNonChatWirePacketId,
} from './meshtasticOutboundCoordination';

const SDK_ROUTING_ERROR_RE = /Error received for packet (\d+): ([A-Z0-9_]+)/;
const SDK_PACKET_TIMEOUT_RE = /Packet (\d+) of type \w+ timed out/;
const FALLBACK_SENDING_WINDOW_MS = 90_000;
const routingErrorScansInFlight = new Set<string>();

export interface MeshtasticSdkRoutingErrorLog {
  packetId: number;
  errorName: string;
}

export function parseMeshtasticSdkRoutingErrorLog(
  message: string,
): MeshtasticSdkRoutingErrorLog | null {
  const errorMatch = SDK_ROUTING_ERROR_RE.exec(message);
  if (errorMatch) {
    return {
      packetId: Number(errorMatch[1]),
      errorName: errorMatch[2],
    };
  }
  const timeoutMatch = SDK_PACKET_TIMEOUT_RE.exec(message);
  if (timeoutMatch) {
    return {
      packetId: Number(timeoutMatch[1]),
      errorName: 'TIMEOUT',
    };
  }
  return null;
}

/** Parse `@meshtastic/core` queue.js rejections: `{ id, error }` or `{ packetId, error }`. */
export function parseMeshtasticSdkQueueRejection(
  reason: unknown,
): MeshtasticSdkRoutingErrorLog | null {
  if (typeof reason !== 'object' || reason === null) return null;
  const r = reason as { id?: unknown; packetId?: unknown; error?: unknown };
  if (typeof r.error !== 'number') return null;
  const wireId =
    typeof r.id === 'number' ? r.id : typeof r.packetId === 'number' ? r.packetId : null;
  if (wireId == null) return null;
  return {
    packetId: wireId,
    errorName: meshtasticRoutingErrorName(r.error),
  };
}

/**
 * Human-readable text for an SDK queue rejection (`{ id|packetId, error: number }`).
 * Falls back to the routing error name (e.g. `RATE_LIMIT_EXCEEDED`) when no chat
 * i18n mapping exists; returns null when `reason` is not a queue rejection.
 */
export function humanizeMeshtasticSdkQueueRejectionError(reason: unknown): string | null {
  const parsed = parseMeshtasticSdkQueueRejection(reason);
  if (!parsed) return null;
  const i18nKey = chatRoutingErrorKeyForSdkErrorName(parsed.errorName);
  return i18nKey ? i18n.t(asAppTranslationKey(i18nKey)) : parsed.errorName;
}

/**
 * True for routing errors that mean we lack a usable public key for the DM recipient.
 * Requesting the recipient's NODEINFO can recover the key so a retry succeeds.
 */
export function isMeshtasticMissingRecipientKeyError(errorName: string): boolean {
  return errorName === 'PKI_SEND_FAIL_PUBLIC_KEY' || errorName === 'PKI_UNKNOWN_PUBKEY';
}

export function chatRoutingErrorKeyForSdkErrorName(errorName: string): string | null {
  switch (errorName) {
    case 'PKI_SEND_FAIL_PUBLIC_KEY':
      return 'chatPanel.routingErrors.pkiMissingRecipientKey';
    case 'PKI_FAILED':
    case 'PKI_UNKNOWN_PUBKEY':
      return 'chatPanel.routingErrors.pkiFailed';
    case 'NO_CHANNEL':
      return 'chatPanel.routingErrors.noChannel';
    case 'RATE_LIMIT_EXCEEDED':
      return 'chatPanel.routingErrors.rateLimited';
    case 'NO_INTERFACE':
    case 'NO_INTERFACE_AVAILABLE':
      return 'chatPanel.routingErrors.noInterface';
    case 'TIMEOUT':
    case 'NO_RESPONSE':
    case 'MAX_RETRANSMIT':
      return 'chatPanel.routingErrors.timeout';
    default:
      return null;
  }
}

export interface ApplyMeshtasticOutboundRoutingErrorContext {
  myNodeNum: number;
  /** Identity whose `messageStore` bucket holds the outbound row. */
  identityId: string | null;
  /** tempId → wire packet id assigned by the SDK (may differ from optimistic id). */
  tempIdToWirePacketId?: ReadonlyMap<number, number>;
  /** Invoked with the recipient node num when a DM fails for lack of that node's public key. */
  onMissingRecipientKey?: (recipientNodeNum: number) => void;
}

function outboundMatchesWirePacketId(
  msg: ChatMessage,
  myNodeNum: number,
  wirePacketId: number,
  tempIdToWirePacketId?: ReadonlyMap<number, number>,
): boolean {
  if (myNodeNum <= 0 || msg.sender_id !== myNodeNum || msg.packetId == null) {
    return false;
  }
  if (meshtasticPacketIdsEqual(msg.packetId, wirePacketId)) {
    return true;
  }
  if (tempIdToWirePacketId) {
    const mapped = tempIdToWirePacketId.get(msg.packetId >>> 0);
    if (mapped != null && meshtasticPacketIdsEqual(mapped, wirePacketId)) {
      return true;
    }
  }
  return false;
}

function findFallbackSendingOutbound(
  messages: readonly ChatMessage[],
  myNodeNum: number,
): ChatMessage | undefined {
  const cutoff = Date.now() - FALLBACK_SENDING_WINDOW_MS;
  const candidates = messages.filter(
    (m) =>
      m.sender_id === myNodeNum &&
      m.status === 'sending' &&
      m.timestamp >= cutoff &&
      m.packetId != null,
  );
  return candidates.length === 1 ? candidates[0] : undefined;
}

function storeOutboundMessagesAsChat(identityId: string, myNodeNum: number): ChatMessage[] {
  const records = Object.values(useMessageStore.getState().messages[identityId] ?? {}).filter(
    (r) => r.from === myNodeNum,
  );
  return messageRecordsToChatMessages(records);
}

/** Errors that are unsafe to attribute via the single-sending fallback. */
function shouldAvoidSendingFallback(errorName: string): boolean {
  return errorName === 'TIMEOUT' || errorName === 'NO_RESPONSE' || errorName === 'MAX_RETRANSMIT';
}

function findOutboundTargetForWirePacketId(
  wirePacketId: number,
  ctx: ApplyMeshtasticOutboundRoutingErrorContext,
  errorName: string,
): ChatMessage | undefined {
  const { myNodeNum, identityId, tempIdToWirePacketId } = ctx;
  if (!identityId) return undefined;

  const messages = storeOutboundMessagesAsChat(identityId, myNodeNum);
  const matched = messages.find((m) =>
    outboundMatchesWirePacketId(m, myNodeNum, wirePacketId, tempIdToWirePacketId),
  );
  if (matched) return matched;

  // An unmatched wire id may belong to a non-chat wantAck packet (e.g. the
  // share-location Waypoint) — do not misattribute its NAK to a pending chat row.
  if (hasMeshtasticNonChatOutboundInFlight()) return undefined;

  // Unmatched TIMEOUT / MAX_RETRANSMIT / NO_RESPONSE must not steal the sole
  // in-flight chat row (leftover queue TIMEOUTs were marking unrelated broadcasts
  // failed). TransportManager still fails the matching sendText by tempId when
  // the NAK belongs to that send.
  if (shouldAvoidSendingFallback(errorName)) {
    return undefined;
  }

  return findFallbackSendingOutbound(messages, myNodeNum);
}

function resolveStoreMessageId(target: ChatMessage, wirePacketId: number): string {
  const packetId = target.packetId ?? wirePacketId;
  return resolveMeshtasticOutboundStoreKey(packetId >>> 0, String(packetId));
}

/** Apply parsed SDK routing error to outbound chat rows (async post-send failures). */
function applyMeshtasticOutboundRoutingError(
  parsed: MeshtasticSdkRoutingErrorLog,
  ctx: ApplyMeshtasticOutboundRoutingErrorContext,
): boolean {
  const i18nKey = chatRoutingErrorKeyForSdkErrorName(parsed.errorName);
  if (!i18nKey) {
    return false;
  }
  const errorText = i18n.t(asAppTranslationKey(i18nKey));
  const { identityId } = ctx;
  // Known non-chat packet (e.g. share-location Waypoint / S&F CLIENT_HISTORY):
  // its NAK must never be applied to a chat row — the same log line is
  // re-applied asynchronously via the main-process log echo after the in-flight
  // window closes. PKI NAKs on registered CLIENT_HISTORY wire ids clear the
  // false "history fetched" cooldown so auto-history can retry.
  if (isMeshtasticNonChatWirePacketId(parsed.packetId)) {
    if (
      isMeshtasticMissingRecipientKeyError(parsed.errorName) &&
      clearSfHistoryFetchForWirePacket(parsed.packetId)
    ) {
      return true;
    }
    return false;
  }
  const target = findOutboundTargetForWirePacketId(parsed.packetId, ctx, parsed.errorName);
  if (!target || !identityId) {
    return false;
  }
  const storeMessageId = resolveStoreMessageId(target, parsed.packetId);
  const missingKey = isMeshtasticMissingRecipientKeyError(parsed.errorName);
  const status = missingKey ? 'blocked' : 'failed';
  const persistError = missingKey ? CHAT_SEND_ERROR_DEST_KEY_KEY : errorText;
  const priorBucket = useMessageStore.getState().messages[identityId];
  const priorStatus = Object.hasOwn(priorBucket, storeMessageId)
    ? priorBucket[storeMessageId].status
    : undefined;
  if (missingKey) {
    markOutboundBlocked(identityId, storeMessageId, CHAT_SEND_ERROR_DEST_KEY_KEY);
    console.warn(
      `mcL0958 [meshtasticAck] PKI packetId=${parsed.packetId} dest=${target.to ?? '?'} detail=${parsed.errorName}`,
    );
  } else if (priorStatus === 'blocked') {
    // Keep Blocked rows sticky unless this event is another missing-key PKI failure.
    return true;
  } else {
    updateMessageStatus(identityId, storeMessageId, 'failed', errorText);
    if (
      parsed.errorName === 'TIMEOUT' ||
      parsed.errorName === 'NO_RESPONSE' ||
      parsed.errorName === 'MAX_RETRANSMIT'
    ) {
      console.warn(
        `mcL0959 [meshtasticAck] TIMEOUT packetId=${parsed.packetId} dest=${target.to ?? '?'} detail=${parsed.errorName}`,
      );
      const connectionType = getConnection(identityId)?.connectionType ?? null;
      if (connectionType === 'serial') {
        noteSerialDeliveryFailure({
          reason: 'delivery-ack-timeout',
          connectionType: 'serial',
          identityId,
        });
      }
    } else {
      console.warn(
        `mcL0960 [meshtasticAck] NACK packetId=${parsed.packetId} dest=${target.to ?? '?'} detail=${parsed.errorName}`,
      );
    }
  }
  // Missing recipient public key: fetch the recipient's NODEINFO so a retry can succeed.
  // Only for real DM recipients — never the broadcast address (a PKI NAK there is not
  // a per-node key gap, and 0xffffffff has no NODEINFO to fetch).
  if (missingKey && target.to != null && !isMeshtasticBroadcastNodeNum(target.to)) {
    ctx.onMissingRecipientKey?.(target.to);
  }
  // The DB row may still hold the optimistic temp packet id (device never acked,
  // so updateMessagePacketId never ran) — key the update on the row's own id,
  // not the wire id from the radio NAK, or the UPDATE matches zero rows.
  const dbPacketId = target.packetId ?? parsed.packetId;
  void window.electronAPI.db
    .updateMessageStatus(identityId, dbPacketId, status, persistError)
    .catch((err: unknown) => {
      console.debug(
        '[meshtasticSdkRoutingErrorLog] DB update failed',
        err instanceof Error ? err.message : String(err),
      );
    });
  return true;
}

/** Apply SDK console routing errors to outbound chat rows (async post-send failures). */
export function applyMeshtasticOutboundRoutingErrorFromLog(
  message: string,
  ctx: ApplyMeshtasticOutboundRoutingErrorContext,
): boolean {
  const parsed = parseMeshtasticSdkRoutingErrorLog(message);
  if (!parsed) {
    return false;
  }
  const key = `${ctx.identityId ?? 'none'}:${parsed.packetId}:${parsed.errorName}`;
  if (routingErrorScansInFlight.has(key)) {
    return false;
  }
  routingErrorScansInFlight.add(key);
  queueMicrotask(() => routingErrorScansInFlight.delete(key));
  return applyMeshtasticOutboundRoutingError(parsed, ctx);
}

/** Apply SDK queue promise rejections (`queue.js` timeout / routing errors). */
export function applyMeshtasticOutboundRoutingErrorFromRejection(
  reason: unknown,
  ctx: ApplyMeshtasticOutboundRoutingErrorContext,
): boolean {
  const parsed = parseMeshtasticSdkQueueRejection(reason);
  if (!parsed) {
    return false;
  }
  return applyMeshtasticOutboundRoutingError(parsed, ctx);
}
