import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { getIdentityIdForProtocol } from '@/renderer/lib/identityByProtocol';
import { getOfflineIdentityIdForProtocol } from '@/renderer/lib/offlineProtocolIdentities';
import { truncateReplyPreviewText } from '@/renderer/lib/replyPreview';
import { messageTransportFromWire } from '@/renderer/lib/reticulum/classifyReticulumVia';
import {
  registerReticulumDestinationHash,
  resolveReticulumDestinationHash,
  reticulumHashToNodeId,
} from '@/renderer/lib/reticulum/destHash';
import { computeReticulumMessageHash } from '@/renderer/lib/reticulum/messageHash';
import {
  isDefaultReticulumProfileIcon,
  parseReticulumIconAppearanceFromPayload,
  type ReticulumIconAppearanceWire,
} from '@/renderer/lib/reticulum/reticulumIconAppearance';
import { queueReticulumInboundAck } from '@/renderer/lib/reticulum/reticulumInboundAck';
import {
  mergeReticulumIngestRecord,
  type ReticulumIngestMergeContext,
} from '@/renderer/lib/reticulum/reticulumIngestMerge';
import {
  normalizeReticulumMessageHash,
  reticulumMessageHashesEqual,
} from '@/renderer/lib/reticulum/reticulumMessageHash';
import { relayDirectMessageToTak } from '@/renderer/lib/tak/takDirectMessages';
import type { IdentityId } from '@/renderer/lib/types';
import { useBlockStore } from '@/renderer/stores/blockStore';
import type { MessageRecord, MessageStatus } from '@/renderer/stores/messageStore';
import { upsertMessage, useMessageStore } from '@/renderer/stores/messageStore';
import { upsertNodeRecordsForIdentity, useNodeStore } from '@/renderer/stores/nodeStore';
import {
  reticulumContactToNodeRecordPreservingLabel,
  useReticulumPeerStore,
} from '@/renderer/stores/reticulumPeerStore';
import { hasReticulumHistory } from '@/shared/reticulum-types';
import { parseReticulumDeliveryMethod } from '@/shared/reticulumDeliveryMethod';
import {
  isReticulumHashPrefixAlias,
  reticulumRealDisplayName,
  sanitizeReticulumDisplayName,
} from '@/shared/reticulumDisplayName';
import {
  RETICULUM_MESSAGE_ID_MAX_CHARS,
  RETICULUM_MESSAGE_PAYLOAD_MAX_CHARS,
} from '@/shared/reticulumMessageSaveLimits';

export interface ReticulumLxmfPayload {
  sender_hash?: string;
  sender_name?: string;
  text?: string;
  timestamp?: number;
  /** Opaque monotonic ring sequence from sidecar inbound buffer (catch-up cursor). */
  ring_seq?: number;
  to_hash?: string;
  reply_to_hash?: string;
  reply_preview_text?: string;
  reply_preview_sender?: string;
  message_hash?: string;
  direction?: string;
  reaction_target?: string;
  received_via?: string;
  /** Sidecar evidence bound to the exact decrypted LXMF frame, never a peer route. */
  rx_radio_transport?: 'rf' | 'ble';
  rx_snr?: number | null;
  rx_rssi?: number | null;
  rx_hops?: number;
  sent_via?: string;
  delivery_status?: string;
  delivery_method?: string;
  attachment?: {
    file_name?: string;
    mime_type?: string;
    data_base64?: string;
    /** Multi-file FIELD_FILE_ATTACHMENTS (includes first as top-level fields). */
    attachments?: { file_name?: string; mime_type?: string; data_base64?: string }[];
  };
  /** LXMF FIELD_AUDIO voice memo (mode AM_OPUS_OGG = 16). */
  audio?: { mode: number; data_base64: string; size_bytes?: number };
  icon_appearance?: ReticulumIconAppearanceWire | null;
}

/** Re-export for call sites that historically imported the predicate from ingest. */
export { isReticulumHashPrefixAlias };

/** Display name suitable for SQLite upsert; omits hash-prefix placeholders. */
export function reticulumContactDisplayNameFromPayload(
  p: ReticulumLxmfPayload,
): string | undefined {
  if (!p.sender_hash) return undefined;
  return reticulumRealDisplayName(p.sender_hash, p.sender_name) ?? undefined;
}

function mapDeliveryStatusToMessageStatus(
  deliveryStatus: string | null | undefined,
  direction?: string,
): MessageStatus {
  if (deliveryStatus === 'failed') return 'failed';
  if (deliveryStatus === 'delivered') return 'acked';
  if (deliveryStatus === 'queued' || deliveryStatus === 'sending' || deliveryStatus === 'pending') {
    return 'sending';
  }
  if (direction === 'inbound') return 'acked';
  if (direction === 'outbound') return 'sending';
  return 'acked';
}

function resolvePersistedDeliveryStatus(p: ReticulumLxmfPayload): string | null {
  if (p.delivery_status) return p.delivery_status;
  if (p.direction === 'inbound') return 'delivered';
  return null;
}

function resolvePayloadTransport(p: ReticulumLxmfPayload) {
  return messageTransportFromWire(p.received_via, p.sent_via, p.direction);
}

/** Look up a prior LXMF row by message hash within an identity's store. */
export function findReticulumParentRecordByHash(
  identityId: IdentityId,
  replyToHash: string,
): MessageRecord | undefined {
  const target = normalizeReticulumMessageHash(replyToHash);
  if (!target) return undefined;
  const byId = useMessageStore.getState().messages[identityId];
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
  if (!byId) return undefined;
  const direct = byId[replyToHash] ?? byId[target];
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
  if (direct) return direct;
  for (const row of Object.values(byId)) {
    if (
      reticulumMessageHashesEqual(row.reticulumMessageHash, target) ||
      reticulumMessageHashesEqual(row.id, target)
    ) {
      return row;
    }
  }
  return undefined;
}

function resolveReplyPreviewFromPayload(
  identityId: IdentityId | null,
  p: ReticulumLxmfPayload,
  replyToHash: string | undefined,
): Pick<MessageRecord, 'replyPreviewText' | 'replyPreviewSender'> {
  if (!replyToHash) return {};
  const fromWireText = p.reply_preview_text?.trim();
  const fromWireSender = p.reply_preview_sender?.trim();
  const parent =
    identityId != null ? findReticulumParentRecordByHash(identityId, replyToHash) : undefined;
  const replyPreviewText =
    (parent ? truncateReplyPreviewText(parent.payload) : undefined) ??
    (fromWireText ? truncateReplyPreviewText(fromWireText) : undefined);
  const replyPreviewSender =
    (parent?.senderName?.trim() || undefined) ?? (fromWireSender || undefined);
  return {
    ...(replyPreviewText ? { replyPreviewText } : {}),
    ...(replyPreviewSender ? { replyPreviewSender } : {}),
  };
}

function payloadToMessageRecord(
  p: ReticulumLxmfPayload,
  identityId: IdentityId | null = null,
): MessageRecord | null {
  if (!p.text || !p.sender_hash) return null;

  const senderNodeId = reticulumHashToNodeId(p.sender_hash);
  registerReticulumDestinationHash(senderNodeId, p.sender_hash);
  const timestamp = p.timestamp ?? Date.now();
  const messageHash =
    p.message_hash ?? computeReticulumMessageHash(p.sender_hash, timestamp, p.text);

  const isReaction = Boolean(p.reaction_target);
  const receivedVia = resolvePayloadTransport(p);
  const status = mapDeliveryStatusToMessageStatus(p.delivery_status, p.direction);
  const radioTransport =
    p.direction === 'inbound' && (p.rx_radio_transport === 'rf' || p.rx_radio_transport === 'ble')
      ? p.rx_radio_transport
      : undefined;

  const deliveryMethod = parseReticulumDeliveryMethod(p.delivery_method);
  const replyToHash = isReaction ? p.reaction_target : p.reply_to_hash;
  const preview = isReaction ? {} : resolveReplyPreviewFromPayload(identityId, p, replyToHash);

  return {
    id: messageHash,
    from: senderNodeId,
    senderName: p.sender_name ?? p.sender_hash.slice(0, 12),
    to: p.to_hash ? reticulumHashToNodeId(p.to_hash) : 0,
    payload: p.text,
    channelIndex: 0,
    timestamp,
    status,
    ...(receivedVia ? { receivedVia } : {}),
    ...(radioTransport
      ? {
          rxRadioTransport: radioTransport,
          ...(p.rx_snr != null && Number.isFinite(p.rx_snr) ? { rxSnr: p.rx_snr } : {}),
          ...(p.rx_rssi != null && Number.isFinite(p.rx_rssi) ? { rxRssi: p.rx_rssi } : {}),
          ...(p.rx_hops != null && Number.isInteger(p.rx_hops) && p.rx_hops >= 0
            ? { rxHops: p.rx_hops }
            : {}),
        }
      : {}),
    reticulumMessageHash: messageHash,
    reticulumSenderHash: p.sender_hash,
    ...(isReaction
      ? { tapback: true, reticulumReplyToHash: p.reaction_target }
      : replyToHash
        ? { reticulumReplyToHash: replyToHash, ...preview }
        : {}),
    ...(deliveryMethod ? { reticulumDeliveryMethod: deliveryMethod } : {}),
  };
}

/** LXMF sender hash on the Reticulum contact blocklist (Peer details / Settings). */
export function isReticulumLxmfSenderBlocked(senderHash: string | null | undefined): boolean {
  if (!senderHash) return false;
  return useBlockStore.getState().isBlocked(senderHash, 'reticulum');
}

export function ingestReticulumLxmfPayload(
  identityId: IdentityId,
  p: ReticulumLxmfPayload,
  ctx: ReticulumIngestMergeContext = {},
): boolean {
  if (isReticulumLxmfSenderBlocked(p.sender_hash)) return false;
  const record = payloadToMessageRecord(p, identityId);
  if (!record) return false;
  // Either level can miss: no messages yet for the identity, or none with this id.
  const bucket = useMessageStore.getState().messages[identityId] as
    Record<string, MessageRecord | undefined> | undefined;
  const existing = bucket?.[record.id];
  const merged = mergeReticulumIngestRecord(existing, record, p, ctx);
  upsertMessage(identityId, merged);
  // A newly stored LXMF message from a peer goes on to TAK; status updates and our own sends
  // come through here too and are left out.
  if (!existing && p.direction === 'inbound' && !record.tapback) {
    relayDirectMessageToTak(identityId, 'reticulum', {
      nodeId: record.from,
      senderName: record.senderName ?? '',
      text: record.payload,
      timestampMs: record.timestamp,
    });
  }
  return true;
}

/** Rows a `db:saveReticulumMessage` call wrote; 0 when the database was closed. */
function storedRowCount(result: unknown): number {
  if (result == null || typeof result !== 'object') return 0;
  const changes = (result as { changes?: unknown }).changes;
  return typeof changes === 'number' ? changes : 0;
}

/**
 * Tell the sidecar the app has handled an inbound message (stored it, or dropped it on purpose),
 * so `local-prop` mail it holds for the app can leave its local store.
 */
function confirmInboundToSidecar(p: ReticulumLxmfPayload): void {
  if (p.direction === 'inbound' && p.message_hash) queueReticulumInboundAck(p.message_hash);
}

/**
 * Whether `db:saveReticulumMessage` can ever store this message. It refuses text or a sender id
 * past the shared limits outright, so such a save is never worth waiting for.
 */
function fitsReticulumMessageTable(p: ReticulumLxmfPayload): boolean {
  return (
    (p.text?.length ?? 0) <= RETICULUM_MESSAGE_PAYLOAD_MAX_CHARS &&
    (p.sender_hash?.length ?? 0) <= RETICULUM_MESSAGE_ID_MAX_CHARS
  );
}

/** Save an ingested message; true only when the database wrote its row. */
async function persistReticulumMessageToDb(
  identityId: IdentityId,
  p: ReticulumLxmfPayload,
  attachmentPath?: string | null,
  replacesMessageHash?: string | null,
  attachmentsJson?: string | null,
): Promise<boolean> {
  if (!p.text || !p.sender_hash) return false;
  const timestamp = p.timestamp ?? Date.now();
  const messageHash =
    p.message_hash ?? computeReticulumMessageHash(p.sender_hash, timestamp, p.text);
  // The receipt the store kept for this message; SQLite only writes it with a new row.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Identity bucket may be absent at runtime.
  const receivedAt = useMessageStore.getState().messages[identityId]?.[messageHash]?.receivedAt;
  try {
    const result: unknown = await window.electronAPI.db.saveReticulumMessage({
      identity_id: identityId,
      sender_id: p.sender_hash,
      sender_name: p.sender_name ?? p.sender_hash.slice(0, 12),
      payload: p.text,
      timestamp,
      to_hash: p.to_hash ?? null,
      reply_to_hash: p.reply_to_hash ?? p.reaction_target ?? null,
      message_hash: messageHash,
      received_at: receivedAt ?? null,
      ...(replacesMessageHash ? { replaces_message_hash: replacesMessageHash } : {}),
      received_via: resolvePayloadTransport(p) ?? null,
      delivery_status: resolvePersistedDeliveryStatus(p),
      delivery_method: parseReticulumDeliveryMethod(p.delivery_method) ?? null,
      attachment_path: attachmentPath ?? null,
      ...(attachmentsJson ? { attachments_json: attachmentsJson } : {}),
      ...(p.audio?.mode != null ? { audio_mode: p.audio.mode } : {}),
    });
    return storedRowCount(result) > 0;
  } catch (e) {
    console.warn('mcL0852 [reticulumIngest] save message ' + errLikeToLogString(e));
    return false;
  }
}

function reticulumHistoryPeerHash(p: ReticulumLxmfPayload): string | undefined {
  return p.direction === 'outbound' ? p.to_hash : p.sender_hash;
}

function reticulumHistoryDisplayName(
  p: ReticulumLxmfPayload,
  peerHash: string,
): string | undefined {
  if (p.direction === 'outbound') {
    const peer = useReticulumPeerStore.getState().getPeer(peerHash);
    const candidate = peer?.custom_display_name?.trim() || peer?.display_name?.trim() || undefined;
    if (candidate && !isReticulumHashPrefixAlias(peerHash, candidate)) {
      return sanitizeReticulumDisplayName(candidate) ?? undefined;
    }
    return undefined;
  }
  return reticulumContactDisplayNameFromPayload(p);
}

/**
 * Stamp History (`last_heard`) for inbound sender / outbound recipient.
 * Does NOT set `is_contact` — Contacts are Save-as-contact only.
 */
export async function persistReticulumHistoryFromPayload(
  p: ReticulumLxmfPayload,
  identityId?: IdentityId,
): Promise<void> {
  const peerHash = reticulumHistoryPeerHash(p);
  if (!peerHash) return;
  const displayName = reticulumHistoryDisplayName(p, peerHash);
  const lastHeard = Math.floor((p.timestamp ?? Date.now()) / 1000);
  try {
    await window.electronAPI.db.upsertReticulumDestination({
      destination_hash: peerHash,
      ...(displayName ? { display_name: displayName } : {}),
      last_heard: lastHeard,
    });
  } catch (e) {
    console.warn('mcL0853 [reticulumIngest] upsert history ' + errLikeToLogString(e));
    return;
  }

  useReticulumPeerStore.getState().stampHistoryPeer(peerHash, {
    last_heard: lastHeard,
    display_name: displayName ?? null,
  });

  const id =
    identityId ??
    getIdentityIdForProtocol('reticulum') ??
    getOfflineIdentityIdForProtocol('reticulum');
  const historyRow = useReticulumPeerStore.getState().getPeer(peerHash);
  if (!hasReticulumHistory(historyRow)) return;
  const nodeId = reticulumHashToNodeId(peerHash);
  registerReticulumDestinationHash(nodeId, peerHash);
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Identity bucket may be absent at runtime.
  const prior = useNodeStore.getState().nodes[id]?.[nodeId] ?? null;
  upsertNodeRecordsForIdentity(id, [
    reticulumContactToNodeRecordPreservingLabel(historyRow, prior),
  ]);
}

/**
 * Persist an explicit saved contact (`is_contact` + `last_heard`).
 * Messaging must NOT call this — use {@link persistReticulumHistoryFromPayload}.
 */
export async function persistReticulumContactFromPayload(p: ReticulumLxmfPayload): Promise<void> {
  const peerHash = reticulumHistoryPeerHash(p);
  if (!peerHash) return;

  useReticulumPeerStore.getState().restoreDismissedContact(peerHash);
  const displayName = reticulumHistoryDisplayName(p, peerHash);

  try {
    await window.electronAPI.db.upsertReticulumDestination({
      destination_hash: peerHash,
      ...(displayName ? { display_name: displayName } : {}),
      last_heard: Math.floor((p.timestamp ?? Date.now()) / 1000),
      is_contact: true,
    });
  } catch (e) {
    console.warn('mcL0854 [reticulumIngest] upsert contact ' + errLikeToLogString(e));
  }
}

/** Persist peer avatar from LXMF FIELD_ICON_APPEARANCE (MeshChat wire compat). */
async function persistReticulumIconFromPayload(p: ReticulumLxmfPayload): Promise<void> {
  if (!p.sender_hash || p.direction === 'outbound') return;
  const appearance = parseReticulumIconAppearanceFromPayload(p);
  if (!appearance || isDefaultReticulumProfileIcon(appearance.icon_name, appearance.icon_color)) {
    return;
  }
  try {
    await window.electronAPI.db.upsertReticulumDestination({
      destination_hash: p.sender_hash,
      icon_name: appearance.icon_name,
      icon_color: appearance.icon_color,
    });
    useReticulumPeerStore.getState().patchPeerAppearance(p.sender_hash, appearance);
  } catch (e) {
    console.warn('mcL0855 [reticulumIngest] upsert icon ' + errLikeToLogString(e));
  }
}

export function ingestReticulumLxmfPayloadWithSideEffects(
  identityId: IdentityId,
  payload: ReticulumLxmfPayload,
  ctx: ReticulumIngestMergeContext = {},
): boolean {
  // The sidecar always sends `timestamp`. A payload without one gets a single time here, so the
  // stored row and the saved row share one hash and the store's receipt.
  // A blocked sender leaves no trace: no peer icon, DB row, or history stamp. The drop is on
  // purpose, so the sidecar may stop holding the message.
  if (isReticulumLxmfSenderBlocked(payload.sender_hash)) {
    confirmInboundToSidecar(payload);
    return false;
  }
  const p = payload.timestamp == null ? { ...payload, timestamp: Date.now() } : payload;
  void persistReticulumIconFromPayload(p);
  const ingested = ingestReticulumLxmfPayload(identityId, p, ctx);
  if (!ingested) {
    // Nothing the app can store (no text or sender); the sidecar need not hold it either.
    confirmInboundToSidecar(p);
    return false;
  }
  if (fitsReticulumMessageTable(p)) {
    // Confirmed only once its row is written: a failed save leaves the sidecar's copy for later.
    void persistReticulumMessageToDb(
      identityId,
      p,
      ctx.attachmentPath,
      ctx.replacesMessageHash,
      ctx.attachments?.length ? JSON.stringify(ctx.attachments) : null,
    ).then((stored) => {
      if (stored) confirmInboundToSidecar(p);
    });
  } else {
    // No retry can store this row, and waiting for one would keep the sidecar's copy in its store
    // for good. It is confirmed now and shown for this session only, as before the app waited.
    console.warn(
      `mcL1612 [reticulumIngest] message too long to save (text ${String(p.text?.length ?? 0)} of ${String(RETICULUM_MESSAGE_PAYLOAD_MAX_CHARS)}, sender id ${String(p.sender_hash?.length ?? 0)} of ${String(RETICULUM_MESSAGE_ID_MAX_CHARS)}); shown until restart`,
    );
    confirmInboundToSidecar(p);
  }
  // History stamp only — Contacts require explicit Save as contact.
  void persistReticulumHistoryFromPayload(p, identityId);
  return true;
}

function mapMessageStatusToDeliveryStatus(status: MessageStatus): string {
  if (status === 'failed') return 'failed';
  if (status === 'sending') return 'sending';
  return 'delivered';
}

/** Persist optimistic or final outbound LXMF row (mirrors MeshCore chat DB persist). */
export function persistReticulumOutboundRecord(
  identityId: IdentityId,
  record: MessageRecord,
  senderHash: string,
  senderName: string,
  toHash: string | null,
  status: MessageStatus,
  replacesMessageHash?: string | null,
): void {
  const deliveryStatus = mapMessageStatusToDeliveryStatus(status);
  // A pending row is built before addMessage stamps its receipt, so take the store's copy.
  const receivedAt =
    record.receivedAt ??
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Identity bucket may be absent at runtime.
    useMessageStore.getState().messages[identityId]?.[record.id]?.receivedAt;
  void window.electronAPI.db
    .saveReticulumMessage({
      identity_id: identityId,
      sender_id: senderHash,
      sender_name: senderName,
      payload: record.payload,
      timestamp: record.timestamp,
      received_at: receivedAt ?? null,
      to_hash: toHash,
      reply_to_hash: record.reticulumReplyToHash ?? null,
      message_hash: record.reticulumMessageHash ?? record.id,
      ...(replacesMessageHash ? { replaces_message_hash: replacesMessageHash } : {}),
      received_via: record.receivedVia ?? null,
      delivery_status: deliveryStatus,
      ...(record.reticulumDeliveryMethod
        ? { delivery_method: record.reticulumDeliveryMethod }
        : {}),
      ...(typeof record.reticulumDeliveryAttempts === 'number' &&
      Number.isFinite(record.reticulumDeliveryAttempts)
        ? { delivery_attempts: Math.trunc(record.reticulumDeliveryAttempts) }
        : {}),
      attachment_path: record.reticulumAttachmentPath ?? null,
      ...(record.reticulumAttachments?.length
        ? { attachments_json: JSON.stringify(record.reticulumAttachments) }
        : {}),
      ...(record.reticulumAudioMode != null ? { audio_mode: record.reticulumAudioMode } : {}),
      ...(record.reticulumAudioDurationSec != null
        ? { audio_duration_sec: record.reticulumAudioDurationSec }
        : {}),
    })
    .catch((e: unknown) => {
      console.warn('mcL0856 [reticulumIngest] save outbound ' + errLikeToLogString(e));
    });
}

export function resolveReticulumOutboundSenderHash(selfNodeId: number): string | null {
  return resolveReticulumDestinationHash(selfNodeId);
}
