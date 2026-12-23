import { randomUUID } from 'node:crypto';

/**
 * Production ships this as sibling `reticulum-db-handlers.js` so it stays out of measured index.js.
 */
import type { IpcMain, IpcMainInvokeEvent } from 'electron';

import { isValidBlockedContactHash, normalizeBlockedHash } from '../../shared/blockedContactHash';
import {
  maxQueryableChatReceiptMs,
  SQL_CHAT_RECEIPT_ORDER_MS,
} from '../../shared/chatReceiptDbOrder';
import { chatReceivedAtForDb } from '../../shared/chatReceivedAt';
import { clampQueryLimit } from '../../shared/clampQueryLimit';
import { isMeshProtocol } from '../../shared/meshProtocol';
import type {
  RemoteAddressBookRow,
  RemoteAddressService,
  RemoteInboundDecision,
  RemoteInboundPolicyRow,
} from '../../shared/remote-types';
import { RETICULUM_DELIVERY_METHODS } from '../../shared/reticulumDeliveryMethod';
import { canonicalizeReticulumDestinationHash } from '../../shared/reticulumDestinationHash';
import { sanitizeReticulumDisplayNameForDb } from '../../shared/reticulumDisplayName';
import {
  RETICULUM_MESSAGE_ID_MAX_CHARS,
  RETICULUM_MESSAGE_PAYLOAD_MAX_CHARS,
} from '../../shared/reticulumMessageSaveLimits';
import { isAllowedReticulumReceivedVia } from '../../shared/reticulumMessageTransport';
import type { NodeSqliteDB } from '../db-compat';
import { buildFtsMatchQuery, isMessageFtsReady } from '../messageFts';
import { sanitizeReticulumAttachmentPathForDb } from '../reticulum-attachment-path';
import { sanitizeLogMessage } from '../sanitize-log-message';

export { isAllowedReticulumReceivedVia };
// Backup-log summary shares the out-of-budget sibling so its parser stays off index.js.
export { getBackupLogSummary } from '../log-backup';

const REMOTE_ADDRESS_SERVICES = new Set<RemoteAddressService>(['rnsh', 'rncp']);
const REMOTE_INBOUND_DECISIONS = new Set<RemoteInboundDecision>(['allow', 'block']);
const ALLOWED_DELIVERY_METHOD = new Set<string>(RETICULUM_DELIVERY_METHODS);
/** Upper bound on a single blocklist import so a huge file cannot stall the DB. */
export const BLOCKED_CONTACTS_IMPORT_MAX = 10_000;

const MAX_CLEAR_DM_HASHES = 16;

/** Delete saved Reticulum direct messages for one peer (by one or more canonical destination hashes). */
export function clearReticulumDmMessagesOn(
  db: NodeSqliteDB,
  identityId: string,
  peerHashes: readonly string[],
): { changes: number } {
  const seen = new Set<string>();
  for (const raw of peerHashes) {
    const canonical = canonicalizeReticulumDestinationHash(raw);
    if (!canonical) continue;
    seen.add(canonical);
    if (seen.size >= MAX_CLEAR_DM_HASHES) break;
  }
  const hashes = [...seen];
  if (hashes.length === 0) return { changes: 0 };
  const marks = hashes.map(() => '?').join(', ');
  const result = db
    .prepareOnce(
      `DELETE FROM reticulum_messages WHERE identity_id = ? AND (LOWER(sender_id) IN (${marks}) OR LOWER(to_hash) IN (${marks}))`,
    )
    .run(identityId, ...hashes, ...hashes);
  return { changes: Number(result.changes ?? 0) };
}

/**
 * Prior-row delete key for optimistic LXMF rekey: pending ids or hex message hashes only.
 * Rejects arbitrary strings so a malformed save cannot DELETE an unintended row.
 */
export function sanitizeReplacesMessageHash(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 128) return null;
  if (/^reticulum-pending-[A-Za-z0-9_-]+$/.test(raw)) return raw;
  const hex = raw.toLowerCase();
  if (/^[0-9a-f]{32}$/.test(hex) || /^[0-9a-f]{64}$/.test(hex)) return hex;
  return null;
}

/** Max persisted `attachments_json` length (whole JSON document; never mid-string slice). */
export const RETICULUM_ATTACHMENTS_JSON_MAX_CHARS = 16_384;

/**
 * Persist multi-file attachment metadata only when it is non-empty, valid JSON, and
 * within {@link RETICULUM_ATTACHMENTS_JSON_MAX_CHARS}. Truncating mid-string would
 * leave invalid JSON in SQLite.
 */
export function sanitizeAttachmentsJsonForDb(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > RETICULUM_ATTACHMENTS_JSON_MAX_CHARS) return null;
  try {
    JSON.parse(trimmed);
  } catch (e: unknown) {
    console.debug(
      '[main/ipc/reticulum-db-handlers] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );

    return null;
  }
  return trimmed;
}

/**
 * Delete oldest Reticulum rows, keeping the newest `cap` **per `identity_id`** by local receipt
 * order (not the peer-supplied LXMF timestamp) so one mesh-profile partition cannot evict
 * another's history and a skewed sender clock cannot pin or delete rows.
 */
export function pruneReticulumMessagesByCountOn(db: NodeSqliteDB, cap: number): number {
  return Number(
    db
      .prepareOnce(
        `DELETE FROM reticulum_messages WHERE id IN (
           SELECT id FROM (
             SELECT id,
                    ROW_NUMBER() OVER (
                      PARTITION BY identity_id
                      ORDER BY ${SQL_CHAT_RECEIPT_ORDER_MS} DESC, id DESC
                    ) AS rn
             FROM reticulum_messages
           ) WHERE rn > @cap
         )`,
      )
      .run({ max_receipt: maxQueryableChatReceiptMs(), cap }).changes,
  );
}

interface ParsedRemoteAddressUpsert {
  id: string;
  label: string;
  service: RemoteAddressService;
  destinationHash: string;
  identityHash: string | null;
  lxmfPeerHash: string | null;
  lastUsedAt: number | null;
}

function parseRemoteAddressUpsertRow(row: unknown): ParsedRemoteAddressUpsert {
  if (!row || typeof row !== 'object') {
    throw new Error('db:upsertReticulumRemoteAddress: row must be an object');
  }
  const r = row as Record<string, unknown>;
  const destinationHash = canonicalizeHash32(r.destination_hash);
  if (!destinationHash) {
    throw new Error('db:upsertReticulumRemoteAddress: destination_hash invalid');
  }
  const service = r.service;
  if (
    typeof service !== 'string' ||
    !REMOTE_ADDRESS_SERVICES.has(service as RemoteAddressService)
  ) {
    throw new Error('db:upsertReticulumRemoteAddress: service invalid');
  }
  const label = typeof r.label === 'string' ? r.label.trim().slice(0, 128) : '';
  if (!label) {
    throw new Error('db:upsertReticulumRemoteAddress: label required');
  }
  const identityHash = r.identity_hash != null ? canonicalizeHash32(r.identity_hash) : null;
  const lxmfPeerHash =
    r.lxmf_peer_hash != null && r.lxmf_peer_hash !== ''
      ? canonicalizeHash32(r.lxmf_peer_hash)
      : null;
  if (r.lxmf_peer_hash != null && r.lxmf_peer_hash !== '' && !lxmfPeerHash) {
    throw new Error('db:upsertReticulumRemoteAddress: lxmf_peer_hash invalid');
  }
  const lastUsedAt =
    r.last_used_at != null && Number.isFinite(Number(r.last_used_at))
      ? Math.trunc(Number(r.last_used_at))
      : null;
  const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim().slice(0, 64) : randomUUID();
  return {
    id,
    label,
    service: service as RemoteAddressService,
    destinationHash,
    identityHash,
    lxmfPeerHash,
    lastUsedAt,
  };
}

/** 32-hex identity/destination hash — delegates to shared helper (matches sidecar `parse_hash16()`). */
function canonicalizeHash32(raw: unknown): string | null {
  return typeof raw === 'string' ? canonicalizeReticulumDestinationHash(raw) : null;
}

const ALLOWED_DELIVERY_STATUS = new Set([
  'sending',
  'pending',
  'delivered',
  'failed',
  'received',
  'queued',
]);

export interface ReticulumDbIpcDeps {
  ipcMain: Pick<IpcMain, 'handle'>;
  /** Main's guard — sibling bundle must not ship its own copy (session:clearData fence). */
  assertIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
  /** Main's DB helpers — sibling must not import db-ipc-lifecycle (separate dbClosed state). */
  getDbForIpc: (channel: string) => NodeSqliteDB | null;
  finishDbIpcHandler: (channel: string, err: unknown) => void;
}

export function registerReticulumDbIpcHandlers({
  ipcMain,
  assertIpcSender,
  getDbForIpc,
  finishDbIpcHandler,
}: ReticulumDbIpcDeps): void {
  ipcMain.handle('db:getReticulumMessages', (event, identityId: string, limit = 500) => {
    try {
      assertIpcSender(event, 'db:getReticulumMessages');
      if (typeof identityId !== 'string' || identityId.length > 128) return [];
      const safeLimit = clampQueryLimit(limit, { default: 500, max: 10000 });
      const db = getDbForIpc('db:getReticulumMessages');
      if (!db) return [];
      // Newest by receipt (`received_at`), not by the LXMF sender's clock: a message from a peer
      // whose clock runs behind must not fall out of the window it arrived in.
      const rows = db
        .prepareOnce(
          'SELECT * FROM reticulum_messages WHERE identity_id = ? ORDER BY COALESCE(received_at, timestamp) DESC, id DESC LIMIT ?',
        )
        .all<Record<string, unknown>>(identityId, safeLimit);
      rows.reverse();
      return rows;
    } catch (err) {
      finishDbIpcHandler('db:getReticulumMessages', err);
    }
  });

  ipcMain.handle('db:saveReticulumMessage', (event, message: unknown) => {
    try {
      assertIpcSender(event, 'db:saveReticulumMessage');
      if (!message || typeof message !== 'object') {
        throw new Error('db:saveReticulumMessage: message must be an object');
      }
      const m = message as Record<string, unknown>;
      const identityId = m.identity_id;
      const senderId = m.sender_id;
      const payload = m.payload;
      if (typeof identityId !== 'string' || identityId.length > RETICULUM_MESSAGE_ID_MAX_CHARS) {
        throw new Error('db:saveReticulumMessage: identity_id invalid');
      }
      if (typeof senderId !== 'string' || senderId.length > RETICULUM_MESSAGE_ID_MAX_CHARS) {
        throw new Error('db:saveReticulumMessage: sender_id invalid');
      }
      if (typeof payload !== 'string' || payload.length > RETICULUM_MESSAGE_PAYLOAD_MAX_CHARS) {
        throw new Error('db:saveReticulumMessage: payload invalid');
      }
      const timestamp = Number(m.timestamp);
      if (!Number.isFinite(timestamp)) {
        throw new Error('db:saveReticulumMessage: timestamp invalid');
      }
      const receivedVia =
        typeof m.received_via === 'string' && isAllowedReticulumReceivedVia(m.received_via)
          ? m.received_via.slice(0, 64)
          : null;
      const db = getDbForIpc('db:saveReticulumMessage');
      if (!db) return { changes: 0 };
      const messageHash = typeof m.message_hash === 'string' ? m.message_hash.slice(0, 128) : null;
      const deliveryStatus =
        typeof m.delivery_status === 'string' && ALLOWED_DELIVERY_STATUS.has(m.delivery_status)
          ? m.delivery_status.slice(0, 32)
          : null;
      const deliveryMethod =
        typeof m.delivery_method === 'string' && ALLOWED_DELIVERY_METHOD.has(m.delivery_method)
          ? m.delivery_method.slice(0, 32)
          : null;
      const truncatedTimestamp = Math.trunc(timestamp);
      const senderName = typeof m.sender_name === 'string' ? m.sender_name.slice(0, 128) : null;
      const toHash = typeof m.to_hash === 'string' ? m.to_hash.slice(0, 128) : null;
      const replyToHash =
        typeof m.reply_to_hash === 'string' ? m.reply_to_hash.slice(0, 128) : null;
      const attachmentPath = sanitizeReticulumAttachmentPathForDb(
        typeof m.attachment_path === 'string' ? m.attachment_path : null,
      );
      const attachmentsJson = sanitizeAttachmentsJsonForDb(m.attachments_json);
      if (
        typeof m.attachments_json === 'string' &&
        m.attachments_json.trim() &&
        attachmentsJson === null
      ) {
        console.warn(
          `mcL0170 [reticulum-db] dropped attachments_json on message upsert (len=${m.attachments_json.length}, max=${RETICULUM_ATTACHMENTS_JSON_MAX_CHARS})`,
        );
      }
      const audioMode =
        m.audio_mode != null && Number.isFinite(Number(m.audio_mode))
          ? Math.trunc(Number(m.audio_mode))
          : null;
      const audioDurationSec =
        m.audio_duration_sec != null && Number.isFinite(Number(m.audio_duration_sec))
          ? Number(m.audio_duration_sec)
          : null;
      const deliveryAttempts =
        m.delivery_attempts != null && Number.isFinite(Number(m.delivery_attempts))
          ? Math.trunc(Number(m.delivery_attempts))
          : null;
      const nextDeliveryAttemptAt =
        m.next_delivery_attempt_at != null && Number.isFinite(Number(m.next_delivery_attempt_at))
          ? Math.trunc(Number(m.next_delivery_attempt_at))
          : null;
      const replacesMessageHash = sanitizeReplacesMessageHash(m.replaces_message_hash);

      // Exact prior-hash delete + upsert must be atomic so a failed write rolls back cleanup.
      const run = db.transaction(() => {
        if (replacesMessageHash && messageHash && replacesMessageHash !== messageHash) {
          db.prepareOnce(
            'DELETE FROM reticulum_messages WHERE identity_id = ? AND message_hash = ?',
          ).run(identityId, replacesMessageHash);
        }

        if (messageHash) {
          const existing = db
            .prepareOnce(
              'SELECT id FROM reticulum_messages WHERE identity_id = ? AND message_hash = ? LIMIT 1',
            )
            .get<{ id?: number }>(identityId, messageHash);
          if (existing?.id != null) {
            // Never demote a delivered Completes back to in-flight (retry/echo saves).
            db.prepareOnce(
              `UPDATE reticulum_messages
               SET delivery_status = CASE
                     WHEN delivery_status = 'delivered'
                          AND ? IN ('sending', 'pending', 'queued')
                     THEN delivery_status
                     ELSE COALESCE(?, delivery_status)
                   END,
                   received_via = COALESCE(?, received_via),
                   sender_name = COALESCE(?, sender_name),
                   delivery_method = COALESCE(?, delivery_method),
                   attachment_path = COALESCE(?, attachment_path),
                   attachments_json = COALESCE(?, attachments_json),
                   audio_mode = COALESCE(?, audio_mode),
                   audio_duration_sec = COALESCE(?, audio_duration_sec),
                   delivery_attempts = COALESCE(?, delivery_attempts),
                   next_delivery_attempt_at = COALESCE(?, next_delivery_attempt_at)
               WHERE id = ?`,
            ).run(
              deliveryStatus,
              deliveryStatus,
              receivedVia,
              senderName,
              deliveryMethod,
              attachmentPath,
              attachmentsJson,
              audioMode,
              audioDurationSec,
              deliveryAttempts,
              nextDeliveryAttemptAt,
              existing.id,
            );
            return { changes: 1 };
          }
        }

        // `received_at` is written here only; the update above never moves a stored row.
        db.prepareOnce(
          `INSERT INTO reticulum_messages (identity_id, sender_id, sender_name, payload, timestamp, to_hash, reply_to_hash, message_hash, received_via, delivery_status, delivery_attempts, next_delivery_attempt_at, attachment_path, attachments_json, delivery_method, audio_mode, audio_duration_sec, received_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          identityId,
          senderId,
          senderName,
          payload,
          truncatedTimestamp,
          toHash,
          replyToHash,
          messageHash,
          receivedVia,
          deliveryStatus,
          deliveryAttempts ?? 0,
          nextDeliveryAttemptAt,
          attachmentPath,
          attachmentsJson,
          deliveryMethod,
          audioMode,
          audioDurationSec,
          chatReceivedAtForDb(m.received_at),
        );
        return { changes: 1 };
      });
      return run();
    } catch (err) {
      finishDbIpcHandler('db:saveReticulumMessage', err);
    }
  });

  ipcMain.handle('db:getReticulumDestinations', (event) => {
    try {
      assertIpcSender(event, 'db:getReticulumDestinations');
      const db = getDbForIpc('db:getReticulumDestinations');
      if (!db) return [];
      return db
        .prepareOnce('SELECT * FROM reticulum_destinations ORDER BY last_heard DESC')
        .all<Record<string, unknown>>();
    } catch (err) {
      finishDbIpcHandler('db:getReticulumDestinations', err);
    }
  });

  ipcMain.handle('db:deleteReticulumDestination', (event, destinationHash: string) => {
    try {
      assertIpcSender(event, 'db:deleteReticulumDestination');
      if (typeof destinationHash !== 'string' || destinationHash.length > 128) {
        return { changes: 0 };
      }
      const db = getDbForIpc('db:deleteReticulumDestination');
      if (!db) return { changes: 0 };
      const result = db
        .prepareOnce('DELETE FROM reticulum_destinations WHERE destination_hash = ?')
        .run(destinationHash);
      return { changes: result.changes ?? 0 };
    } catch (err) {
      finishDbIpcHandler('db:deleteReticulumDestination', err);
    }
  });

  ipcMain.handle(
    'db:searchReticulumMessages',
    (event, identityId: string, query: string, limit = 200, offset = 0) => {
      try {
        assertIpcSender(event, 'db:searchReticulumMessages');
        if (typeof identityId !== 'string' || identityId.length > 128) return [];
        if (typeof query !== 'string' || query.length > 256) return [];
        const safeLimit = clampQueryLimit(limit, { default: 200, max: 5000 });
        const safeOffset =
          typeof offset === 'number' && Number.isFinite(offset)
            ? Math.min(Math.max(0, Math.floor(offset)), 100_000)
            : 0;
        const db = getDbForIpc('db:searchReticulumMessages');
        if (!db) return [];
        const ftsQuery = buildFtsMatchQuery(query);
        if (ftsQuery && isMessageFtsReady(db)) {
          return db
            .prepareOnce(
              `SELECT r.* FROM reticulum_messages r
             INNER JOIN reticulum_messages_fts ON reticulum_messages_fts.rowid = r.id
             WHERE r.identity_id = ? AND reticulum_messages_fts MATCH ?
             ORDER BY COALESCE(r.received_at, r.timestamp) DESC LIMIT ? OFFSET ?`,
            )
            .all<Record<string, unknown>>(identityId, ftsQuery, safeLimit, safeOffset);
        }
        const pattern = `%${query.replace(/[%_]/g, '')}%`;
        return db
          .prepareOnce(
            `SELECT * FROM reticulum_messages
           WHERE identity_id = ? AND payload LIKE ? COLLATE NOCASE
           ORDER BY COALESCE(received_at, timestamp) DESC LIMIT ? OFFSET ?`,
          )
          .all<Record<string, unknown>>(identityId, pattern, safeLimit, safeOffset);
      } catch (err) {
        finishDbIpcHandler('db:searchReticulumMessages', err);
      }
    },
  );

  ipcMain.handle('db:deleteReticulumMessage', (event, identityId: string, messageHash: string) => {
    try {
      assertIpcSender(event, 'db:deleteReticulumMessage');
      if (typeof identityId !== 'string' || identityId.length > 128) return { changes: 0 };
      if (typeof messageHash !== 'string' || messageHash.length > 128) return { changes: 0 };
      const db = getDbForIpc('db:deleteReticulumMessage');
      if (!db) return { changes: 0 };
      const result = db
        .prepareOnce('DELETE FROM reticulum_messages WHERE identity_id = ? AND message_hash = ?')
        .run(identityId, messageHash);
      return { changes: result.changes ?? 0 };
    } catch (err) {
      finishDbIpcHandler('db:deleteReticulumMessage', err);
    }
  });

  ipcMain.handle('db:setReticulumDestinationVerified', (event, opts: unknown) => {
    try {
      assertIpcSender(event, 'db:setReticulumDestinationVerified');
      if (!opts || typeof opts !== 'object') {
        throw new Error('db:setReticulumDestinationVerified: opts must be an object');
      }
      const o = opts as Record<string, unknown>;
      const hash = canonicalizeReticulumDestinationHash(
        typeof o.destination_hash === 'string' ? o.destination_hash : '',
      );
      if (!hash) {
        throw new Error('db:setReticulumDestinationVerified: destination_hash invalid');
      }
      const verified = o.verified === true || o.verified === 1;
      const identityHash =
        typeof o.identity_hash === 'string'
          ? o.identity_hash
              .trim()
              .toLowerCase()
              .replace(/[^0-9a-f]/g, '')
              .slice(0, 64)
          : '';
      if (verified && !identityHash) {
        throw new Error(
          'db:setReticulumDestinationVerified: identity_hash required when verifying',
        );
      }
      const db = getDbForIpc('db:setReticulumDestinationVerified');
      if (!db) return { changes: 0 };
      const result = db
        .prepareOnce(
          `INSERT INTO reticulum_destinations (
             destination_hash,
             verified,
             verified_identity_hash,
             verified_at
           )
           VALUES (?, ?, ?, ?)
           ON CONFLICT(destination_hash) DO UPDATE SET
             verified = excluded.verified,
             verified_identity_hash = excluded.verified_identity_hash,
             verified_at = excluded.verified_at`,
        )
        .run(hash, verified ? 1 : 0, verified ? identityHash : null, verified ? Date.now() : null);
      if (!verified) {
        // Revoking a verification-only row (created by verifying a sidecar-discovered peer)
        // leaves no history to keep; drop it so it cannot accumulate or pressure retention.
        db.prepareOnce(
          `DELETE FROM reticulum_destinations
           WHERE destination_hash = ?
             AND last_heard IS NULL
             AND (display_name IS NULL OR display_name = '')
             AND (favorited IS NULL OR favorited = 0)
             AND (is_contact IS NULL OR is_contact = 0)
             AND icon_name IS NULL
             AND icon_color IS NULL
             AND (verified IS NULL OR verified = 0)`,
        ).run(hash);
      }
      return { changes: result.changes ?? 0 };
    } catch (err) {
      finishDbIpcHandler('db:setReticulumDestinationVerified', err);
    }
  });

  ipcMain.handle('db:upsertReticulumDestination', (event, row: unknown) => {
    try {
      assertIpcSender(event, 'db:upsertReticulumDestination');
      if (!row || typeof row !== 'object') {
        throw new Error('db:upsertReticulumDestination: row must be an object');
      }
      const r = row as Record<string, unknown>;
      const rawHash = r.destination_hash;
      if (typeof rawHash !== 'string') {
        throw new Error('db:upsertReticulumDestination: destination_hash invalid');
      }
      // Exactly 32 hex (case-insensitive) → lowercase; never strip separators.
      const hash = canonicalizeReticulumDestinationHash(rawHash);
      if (!hash) {
        throw new Error('db:upsertReticulumDestination: destination_hash invalid');
      }
      const db = getDbForIpc('db:upsertReticulumDestination');
      if (!db) return { changes: 0 };
      const favoritedProvided = Object.prototype.hasOwnProperty.call(r, 'favorited');
      const favoritedForInsert = r.favorited === true || r.favorited === 1 ? 1 : 0;
      const isContactProvided = Object.prototype.hasOwnProperty.call(r, 'is_contact');
      const isContactForInsert = r.is_contact === true || r.is_contact === 1 ? 1 : 0;
      db.prepareOnce(
        `INSERT INTO reticulum_destinations (destination_hash, display_name, last_heard, favorited, is_contact, icon_name, icon_color)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(destination_hash) DO UPDATE SET
           display_name = CASE
             WHEN excluded.display_name IS NOT NULL
               AND excluded.display_name != ''
               AND LOWER(excluded.display_name) != LOWER(substr(reticulum_destinations.destination_hash, 1, 12))
             THEN excluded.display_name
             ELSE reticulum_destinations.display_name
           END,
           last_heard = CASE
             WHEN excluded.last_heard IS NULL THEN reticulum_destinations.last_heard
             WHEN reticulum_destinations.last_heard IS NULL THEN excluded.last_heard
             ELSE MAX(excluded.last_heard, reticulum_destinations.last_heard)
           END,
           favorited = CASE
             WHEN ? = 1 THEN excluded.favorited
             ELSE reticulum_destinations.favorited
           END,
           is_contact = CASE
             WHEN ? = 1 THEN excluded.is_contact
             ELSE reticulum_destinations.is_contact
           END,
           icon_name = COALESCE(excluded.icon_name, reticulum_destinations.icon_name),
           icon_color = COALESCE(excluded.icon_color, reticulum_destinations.icon_color)`,
      ).run(
        hash,
        typeof r.display_name === 'string'
          ? (sanitizeReticulumDisplayNameForDb(
              r.display_name.replace(/[\r\n]+/g, ' ').trim(),
            )?.slice(0, 128) ?? null)
          : null,
        r.last_heard != null && Number.isFinite(Number(r.last_heard))
          ? Math.trunc(Number(r.last_heard))
          : null,
        favoritedForInsert,
        isContactForInsert,
        typeof r.icon_name === 'string' ? r.icon_name.slice(0, 64) : null,
        typeof r.icon_color === 'string' ? r.icon_color.slice(0, 32) : null,
        favoritedProvided ? 1 : 0,
        isContactProvided ? 1 : 0,
      );
      return { changes: 1 };
    } catch (err) {
      finishDbIpcHandler('db:upsertReticulumDestination', err);
    }
  });

  ipcMain.handle(
    'db:markStaleReticulumOutbound',
    (event, identityId: string, staleAfterMs: number) => {
      try {
        assertIpcSender(event, 'db:markStaleReticulumOutbound');
        if (typeof identityId !== 'string' || identityId.length > 128) return { changes: 0 };
        const rawStale =
          typeof staleAfterMs === 'number' && Number.isFinite(staleAfterMs)
            ? staleAfterMs
            : 86_400_000;
        const staleMs = Math.min(Math.max(60_000, rawStale), 30 * 86_400_000);
        const cutoff = Date.now() - staleMs;
        const db = getDbForIpc('db:markStaleReticulumOutbound');
        if (!db) return { changes: 0 };
        const result = db
          .prepareOnce(
            `UPDATE reticulum_messages
           SET delivery_status = 'failed'
           WHERE identity_id = ?
             AND delivery_status IN ('sending', 'pending', 'queued')
             AND timestamp < ?`,
          )
          .run(identityId, cutoff);
        return { changes: result.changes ?? 0 };
      } catch (err) {
        finishDbIpcHandler('db:markStaleReticulumOutbound', err);
      }
    },
  );

  ipcMain.handle('db:clearReticulumMessages', (event, identityId: string) => {
    try {
      assertIpcSender(event, 'db:clearReticulumMessages');
      if (typeof identityId !== 'string' || identityId.length > 128) return { changes: 0 };
      const db = getDbForIpc('db:clearReticulumMessages');
      if (!db) return { changes: 0 };
      const result = db
        .prepareOnce('DELETE FROM reticulum_messages WHERE identity_id = ?')
        .run(identityId);
      return { changes: result.changes ?? 0 };
    } catch (err) {
      finishDbIpcHandler('db:clearReticulumMessages', err);
    }
  });

  ipcMain.handle(
    'db:clearReticulumDmMessages',
    (event, identityId: unknown, peerHashes: unknown) => {
      try {
        assertIpcSender(event, 'db:clearReticulumDmMessages');
        if (typeof identityId !== 'string' || !identityId.trim() || identityId.length > 128) {
          throw new Error('db:clearReticulumDmMessages: identityId required');
        }
        if (!Array.isArray(peerHashes)) {
          throw new Error('db:clearReticulumDmMessages: peerHashes must be an array');
        }
        const db = getDbForIpc('db:clearReticulumDmMessages');
        if (!db) return { changes: 0 };
        const rawHashes = peerHashes.filter((h): h is string => typeof h === 'string');
        return clearReticulumDmMessagesOn(db, identityId, rawHashes);
      } catch (err) {
        finishDbIpcHandler('db:clearReticulumDmMessages', err);
      }
    },
  );

  /** Clear saved-contact flag; keeps History last_heard / display_name / favorite / icon. */
  ipcMain.handle('db:clearReticulumContactDestinations', (event) => {
    try {
      assertIpcSender(event, 'db:clearReticulumContactDestinations');
      const db = getDbForIpc('db:clearReticulumContactDestinations');
      if (!db) return { changes: 0 };
      const result = db
        .prepareOnce(
          'UPDATE reticulum_destinations SET is_contact = 0 WHERE is_contact IS NOT NULL AND is_contact != 0',
        )
        .run();
      return { changes: result.changes ?? 0 };
    } catch (err) {
      finishDbIpcHandler('db:clearReticulumContactDestinations', err);
    }
  });

  ipcMain.handle('db:pruneReticulumMessagesByCount', (event, maxCount: number) => {
    try {
      assertIpcSender(event, 'db:pruneReticulumMessagesByCount');
      const db = getDbForIpc('db:pruneReticulumMessagesByCount');
      if (!db) return { changes: 0 };
      if (typeof maxCount !== 'number' || maxCount < 100 || !Number.isFinite(maxCount)) {
        return { changes: 0 };
      }
      const cap = Math.floor(maxCount);
      const changes = pruneReticulumMessagesByCountOn(db, cap);
      if (changes > 0) {
        console.debug(
          `[IPC] db:pruneReticulumMessagesByCount: pruned ${changes} messages, keeping newest ${cap} per identity`,
        );
      }
      return { changes };
    } catch (err) {
      finishDbIpcHandler('db:pruneReticulumMessagesByCount', err);
    }
  });

  ipcMain.handle('db:pruneReticulumDestinationsByCount', (event, maxCount: number) => {
    try {
      assertIpcSender(event, 'db:pruneReticulumDestinationsByCount');
      const db = getDbForIpc('db:pruneReticulumDestinationsByCount');
      if (!db) return { changes: 0 };
      const safeMax =
        typeof maxCount === 'number' && Number.isFinite(maxCount) && maxCount > 0
          ? Math.max(1, Math.floor(maxCount))
          : 10_000;
      const total =
        db
          .prepareOnce(
            'SELECT COUNT(*) as cnt FROM reticulum_destinations WHERE last_heard IS NOT NULL',
          )
          .get<{ cnt: number }>()?.cnt ?? 0;
      if (total <= safeMax) return { changes: 0 };
      const deletable =
        db
          .prepareOnce(
            `SELECT COUNT(*) as cnt FROM reticulum_destinations
             WHERE (favorited IS NULL OR favorited = 0)
               AND (is_contact IS NULL OR is_contact = 0)
               AND (verified IS NULL OR verified = 0)
               AND last_heard IS NOT NULL`,
          )
          .get<{ cnt: number }>()?.cnt ?? 0;
      const toDelete = Math.min(total - safeMax, deletable);
      if (toDelete <= 0) return { changes: 0 };
      const result = db
        .prepareOnce(
          `DELETE FROM reticulum_destinations WHERE destination_hash IN (
            SELECT destination_hash FROM reticulum_destinations
            WHERE (favorited IS NULL OR favorited = 0)
              AND (is_contact IS NULL OR is_contact = 0)
              AND (verified IS NULL OR verified = 0)
              AND last_heard IS NOT NULL
            ORDER BY last_heard ASC LIMIT ?
          )`,
        )
        .run(toDelete);
      if (result.changes > 0) {
        console.debug(
          `[IPC] db:pruneReticulumDestinationsByCount: removed ${result.changes} excess destinations`,
        );
      }
      return { changes: Number(result.changes) };
    } catch (err) {
      finishDbIpcHandler('db:pruneReticulumDestinationsByCount', err);
    }
  });

  ipcMain.handle('db:deleteReticulumDestinationsByAge', (event, days: number) => {
    try {
      assertIpcSender(event, 'db:deleteReticulumDestinationsByAge');
      const db = getDbForIpc('db:deleteReticulumDestinationsByAge');
      if (!db) return { changes: 0 };
      const safeDays =
        typeof days === 'number' && Number.isFinite(days) && days > 0
          ? Math.max(1, Math.floor(days))
          : 30;
      // reticulum_destinations.last_heard is Unix seconds (history stamp / contact activity).
      const cutoff = Math.floor(Date.now() / 1000) - safeDays * 86_400;
      const result = db
        .prepareOnce(
          `DELETE FROM reticulum_destinations
           WHERE last_heard IS NOT NULL AND last_heard < ?
             AND (favorited IS NULL OR favorited = 0)
             AND (is_contact IS NULL OR is_contact = 0)
             AND (verified IS NULL OR verified = 0)`,
        )
        .run(cutoff);
      if (result.changes > 0) {
        console.debug(
          `[IPC] db:deleteReticulumDestinationsByAge: removed ${result.changes} destinations older than ${safeDays}d`,
        );
      }
      return { changes: Number(result.changes) };
    } catch (err) {
      finishDbIpcHandler('db:deleteReticulumDestinationsByAge', err);
    }
  });

  ipcMain.handle('db:pruneReticulumIdentityActivityByAge', (event, days: number) => {
    try {
      assertIpcSender(event, 'db:pruneReticulumIdentityActivityByAge');
      const db = getDbForIpc('db:pruneReticulumIdentityActivityByAge');
      if (!db) return { changes: 0 };
      const safeDays =
        typeof days === 'number' && Number.isFinite(days) && days > 0
          ? Math.max(1, Math.floor(days))
          : 30;
      // Identity activity last_seen is epoch milliseconds (Date.now() / WS timestamps).
      const cutoff = Date.now() - safeDays * 86_400_000;
      const result = db
        .prepareOnce('DELETE FROM reticulum_identity_activity WHERE last_seen < ?')
        .run(cutoff);
      if (result.changes > 0) {
        console.debug(
          `[IPC] db:pruneReticulumIdentityActivityByAge: removed ${result.changes} activity rows older than ${safeDays}d`,
        );
      }
      return { changes: Number(result.changes) };
    } catch (err) {
      finishDbIpcHandler('db:pruneReticulumIdentityActivityByAge', err);
    }
  });

  ipcMain.handle('db:vacuumReticulumTables', (event) => {
    try {
      assertIpcSender(event, 'db:vacuumReticulumTables');
      const db = getDbForIpc('db:vacuumReticulumTables');
      if (!db) return { ok: false };
      db.execScript('VACUUM');
      return { ok: true };
    } catch (err) {
      finishDbIpcHandler('db:vacuumReticulumTables', err);
    }
  });

  ipcMain.handle('db:getBlockedContacts', (event, protocol: string, identityId: string) => {
    try {
      assertIpcSender(event, 'db:getBlockedContacts');
      if (!isMeshProtocol(protocol)) return [];
      if (typeof identityId !== 'string' || identityId.length > 128) return [];
      const db = getDbForIpc('db:getBlockedContacts');
      if (!db) return [];
      return db
        .prepareOnce(
          'SELECT blocked_hash, created_at FROM blocked_contacts WHERE protocol = ? AND identity_id = ? ORDER BY created_at DESC',
        )
        .all<{ blocked_hash: string; created_at: number }>(protocol, identityId);
    } catch (err) {
      finishDbIpcHandler('db:getBlockedContacts', err);
    }
  });

  ipcMain.handle(
    'db:blockContact',
    (event, protocol: string, identityId: string, blockedHash: string) => {
      try {
        assertIpcSender(event, 'db:blockContact');
        if (!isMeshProtocol(protocol)) return { changes: 0 };
        if (typeof identityId !== 'string' || identityId.length > 128) return { changes: 0 };
        if (typeof blockedHash !== 'string' || blockedHash.length > 128) return { changes: 0 };
        const db = getDbForIpc('db:blockContact');
        if (!db) return { changes: 0 };
        db.prepareOnce(
          `INSERT INTO blocked_contacts (protocol, identity_id, blocked_hash, created_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(protocol, identity_id, blocked_hash) DO NOTHING`,
        ).run(protocol, identityId, blockedHash.toLowerCase(), Date.now());
        return { changes: 1 };
      } catch (err) {
        finishDbIpcHandler('db:blockContact', err);
      }
    },
  );

  ipcMain.handle(
    'db:unblockContact',
    (event, protocol: string, identityId: string, blockedHash: string) => {
      try {
        assertIpcSender(event, 'db:unblockContact');
        if (!isMeshProtocol(protocol)) return { changes: 0 };
        if (typeof identityId !== 'string' || identityId.length > 128) return { changes: 0 };
        if (typeof blockedHash !== 'string' || blockedHash.length > 128) return { changes: 0 };
        const db = getDbForIpc('db:unblockContact');
        if (!db) return { changes: 0 };
        const result = db
          .prepareOnce(
            'DELETE FROM blocked_contacts WHERE protocol = ? AND identity_id = ? AND blocked_hash = ?',
          )
          .run(protocol, identityId, blockedHash.toLowerCase());
        return { changes: result.changes ?? 0 };
      } catch (err) {
        finishDbIpcHandler('db:unblockContact', err);
      }
    },
  );

  ipcMain.handle('db:exportBlockedContacts', (event, protocol: string, identityId: string) => {
    try {
      assertIpcSender(event, 'db:exportBlockedContacts');
      if (!isMeshProtocol(protocol)) return [];
      if (typeof identityId !== 'string' || identityId.length > 128) return [];
      const db = getDbForIpc('db:exportBlockedContacts');
      if (!db) return [];
      const rows = db
        .prepareOnce(
          'SELECT blocked_hash FROM blocked_contacts WHERE protocol = ? AND identity_id = ? ORDER BY created_at DESC',
        )
        .all<{ blocked_hash: string }>(protocol, identityId);
      return rows.map((r) => r.blocked_hash);
    } catch (err) {
      finishDbIpcHandler('db:exportBlockedContacts', err);
    }
  });

  ipcMain.handle(
    'db:importBlockedContacts',
    (event, protocol: string, identityId: string, hashes: unknown) => {
      try {
        assertIpcSender(event, 'db:importBlockedContacts');
        if (!isMeshProtocol(protocol)) return { imported: 0, skipped: 0 };
        if (typeof identityId !== 'string' || identityId.length > 128) {
          return { imported: 0, skipped: 0 };
        }
        if (!Array.isArray(hashes)) return { imported: 0, skipped: 0 };
        if (hashes.length > BLOCKED_CONTACTS_IMPORT_MAX) {
          throw new Error(
            `db:importBlockedContacts: too many entries (max ${BLOCKED_CONTACTS_IMPORT_MAX})`,
          );
        }
        const db = getDbForIpc('db:importBlockedContacts');
        if (!db) return { imported: 0, skipped: 0 };

        // Strict validation: the lenient normalizer would otherwise persist junk.
        const valid: string[] = [];
        let skipped = 0;
        const seen = new Set<string>();
        for (const entry of hashes) {
          if (!isValidBlockedContactHash(entry)) {
            skipped += 1;
            continue;
          }
          const normalized = normalizeBlockedHash(entry as string);
          if (seen.has(normalized)) {
            skipped += 1;
            continue;
          }
          seen.add(normalized);
          valid.push(normalized);
        }

        // Real per-row `changes` gives accurate imported-vs-skipped counts, which
        // db:blockContact cannot report (it always returns 1).
        let imported = 0;
        db.transaction(() => {
          const stmt = db.prepareOnce(
            `INSERT INTO blocked_contacts (protocol, identity_id, blocked_hash, created_at)
             VALUES (?, ?, ?, ?)
             ON CONFLICT(protocol, identity_id, blocked_hash) DO NOTHING`,
          );
          const now = Date.now();
          for (const hash of valid) {
            const result = stmt.run(protocol, identityId, hash, now);
            if ((result.changes ?? 0) > 0) imported += 1;
            else skipped += 1;
          }
        })();
        return { imported, skipped };
      } catch (err) {
        finishDbIpcHandler('db:importBlockedContacts', err);
      }
    },
  );

  ipcMain.handle('db:getReticulumIdentityActivity', (event, destinationHash: string) => {
    try {
      assertIpcSender(event, 'db:getReticulumIdentityActivity');
      if (typeof destinationHash !== 'string' || destinationHash.length > 128) return [];
      const db = getDbForIpc('db:getReticulumIdentityActivity');
      if (!db) return [];
      return db
        .prepareOnce(
          'SELECT * FROM reticulum_identity_activity WHERE destination_hash = ? ORDER BY last_seen DESC',
        )
        .all<Record<string, unknown>>(destinationHash.toLowerCase());
    } catch (err) {
      finishDbIpcHandler('db:getReticulumIdentityActivity', err);
    }
  });

  ipcMain.handle('db:getReticulumIdentityActivityByIdentity', (event, identityHash: string) => {
    try {
      assertIpcSender(event, 'db:getReticulumIdentityActivityByIdentity');
      if (typeof identityHash !== 'string' || identityHash.length > 128) return [];
      const key = canonicalizeHash32(identityHash);
      if (!key) return [];
      const db = getDbForIpc('db:getReticulumIdentityActivityByIdentity');
      if (!db) return [];
      return db
        .prepareOnce(
          'SELECT * FROM reticulum_identity_activity WHERE identity_hash = ? ORDER BY last_seen DESC',
        )
        .all<Record<string, unknown>>(key);
    } catch (err) {
      finishDbIpcHandler('db:getReticulumIdentityActivityByIdentity', err);
    }
  });

  const IDENTITY_ACTIVITY_UPSERT_SQL = `INSERT INTO reticulum_identity_activity (destination_hash, aspect, identity_hash, last_seen, hops)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(destination_hash, aspect) DO UPDATE SET
           identity_hash = COALESCE(excluded.identity_hash, reticulum_identity_activity.identity_hash),
           last_seen = excluded.last_seen,
           hops = COALESCE(excluded.hops, reticulum_identity_activity.hops)`;

  const IDENTITY_ACTIVITY_DELETE_UNKNOWN_SQL = `DELETE FROM reticulum_identity_activity
         WHERE destination_hash = ? AND aspect = 'unknown'`;

  function clearUnknownIdentityActivity(
    db: NonNullable<ReturnType<typeof getDbForIpc>>,
    destinationHash: string,
    aspect: string,
  ): void {
    if (aspect === 'unknown') return;
    db.prepareOnce(IDENTITY_ACTIVITY_DELETE_UNKNOWN_SQL).run(destinationHash);
  }

  function parseIdentityActivityRow(row: unknown): {
    destinationHash: string;
    aspect: string;
    identityHash: string | null;
    lastSeen: number;
    hops: number | null;
  } | null {
    if (!row || typeof row !== 'object') return null;
    const r = row as Record<string, unknown>;
    const destinationHash = r.destination_hash;
    const aspect = r.aspect;
    if (typeof destinationHash !== 'string' || destinationHash.length > 128) return null;
    if (typeof aspect !== 'string' || aspect.length > 128) return null;
    const lastSeen = Number(r.last_seen);
    if (!Number.isFinite(lastSeen)) return null;
    const identityHash = typeof r.identity_hash === 'string' ? r.identity_hash.slice(0, 128) : null;
    const hops =
      r.hops != null && Number.isFinite(Number(r.hops)) ? Math.trunc(Number(r.hops)) : null;
    return {
      destinationHash: destinationHash.toLowerCase(),
      aspect: aspect.slice(0, 128),
      identityHash,
      lastSeen: Math.trunc(lastSeen),
      hops,
    };
  }

  ipcMain.handle('db:upsertReticulumIdentityActivity', (event, row: unknown) => {
    try {
      assertIpcSender(event, 'db:upsertReticulumIdentityActivity');
      const parsed = parseIdentityActivityRow(row);
      if (!parsed) return { changes: 0 };
      const db = getDbForIpc('db:upsertReticulumIdentityActivity');
      if (!db) return { changes: 0 };
      db.prepareOnce(IDENTITY_ACTIVITY_UPSERT_SQL).run(
        parsed.destinationHash,
        parsed.aspect,
        parsed.identityHash,
        parsed.lastSeen,
        parsed.hops,
      );
      clearUnknownIdentityActivity(db, parsed.destinationHash, parsed.aspect);
      return { changes: 1 };
    } catch (err) {
      finishDbIpcHandler('db:upsertReticulumIdentityActivity', err);
    }
  });

  ipcMain.handle('db:upsertReticulumIdentityActivityBatch', (event, rows: unknown) => {
    try {
      assertIpcSender(event, 'db:upsertReticulumIdentityActivityBatch');
      if (!Array.isArray(rows) || rows.length === 0) return { changes: 0 };
      const db = getDbForIpc('db:upsertReticulumIdentityActivityBatch');
      if (!db) return { changes: 0 };
      const parsed: NonNullable<ReturnType<typeof parseIdentityActivityRow>>[] = [];
      for (const row of rows.slice(0, 500)) {
        const p = parseIdentityActivityRow(row);
        if (p) parsed.push(p);
      }
      if (parsed.length === 0) return { changes: 0 };
      const stmt = db.prepareOnce(IDENTITY_ACTIVITY_UPSERT_SQL);
      const clearUnknown = db.prepareOnce(IDENTITY_ACTIVITY_DELETE_UNKNOWN_SQL);
      const run = db.transaction(() => {
        for (const p of parsed) {
          stmt.run(p.destinationHash, p.aspect, p.identityHash, p.lastSeen, p.hops);
          if (p.aspect !== 'unknown') {
            clearUnknown.run(p.destinationHash);
          }
        }
      });
      run();
      return { changes: parsed.length };
    } catch (err) {
      finishDbIpcHandler('db:upsertReticulumIdentityActivityBatch', err);
    }
  });

  // ─── Remote address book (reticulum_remote_addresses) ─────────────────────

  ipcMain.handle('db:listReticulumRemoteAddresses', (event) => {
    try {
      assertIpcSender(event, 'db:listReticulumRemoteAddresses');
      const db = getDbForIpc('db:listReticulumRemoteAddresses');
      if (!db) return [];
      return db
        .prepareOnce('SELECT * FROM reticulum_remote_addresses ORDER BY updated_at DESC')
        .all<RemoteAddressBookRow>();
    } catch (err) {
      finishDbIpcHandler('db:listReticulumRemoteAddresses', err);
    }
  });

  ipcMain.handle('db:upsertReticulumRemoteAddress', (event, row: unknown) => {
    try {
      assertIpcSender(event, 'db:upsertReticulumRemoteAddress');
      const parsed = parseRemoteAddressUpsertRow(row);
      const now = Date.now();
      const db = getDbForIpc('db:upsertReticulumRemoteAddress');
      if (!db) return { changes: 0 };
      db.prepareOnce(
        `INSERT INTO reticulum_remote_addresses
           (id, label, service, destination_hash, identity_hash, lxmf_peer_hash, created_at, updated_at, last_used_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(service, destination_hash) DO UPDATE SET
           label = excluded.label,
           identity_hash = COALESCE(excluded.identity_hash, reticulum_remote_addresses.identity_hash),
           lxmf_peer_hash = COALESCE(excluded.lxmf_peer_hash, reticulum_remote_addresses.lxmf_peer_hash),
           updated_at = excluded.updated_at,
           last_used_at = COALESCE(excluded.last_used_at, reticulum_remote_addresses.last_used_at)`,
      ).run(
        parsed.id,
        parsed.label,
        parsed.service,
        parsed.destinationHash,
        parsed.identityHash,
        parsed.lxmfPeerHash,
        now,
        now,
        parsed.lastUsedAt,
      );
      return { changes: 1 };
    } catch (err) {
      finishDbIpcHandler('db:upsertReticulumRemoteAddress', err);
    }
  });

  ipcMain.handle('db:deleteReticulumRemoteAddress', (event, id: string) => {
    try {
      assertIpcSender(event, 'db:deleteReticulumRemoteAddress');
      if (typeof id !== 'string' || !id.trim() || id.length > 64) return { changes: 0 };
      const db = getDbForIpc('db:deleteReticulumRemoteAddress');
      if (!db) return { changes: 0 };
      const result = db.prepareOnce('DELETE FROM reticulum_remote_addresses WHERE id = ?').run(id);
      return { changes: result.changes ?? 0 };
    } catch (err) {
      finishDbIpcHandler('db:deleteReticulumRemoteAddress', err);
    }
  });

  // ─── Inbound policy (reticulum_inbound_policy) ─────────────────────────────

  ipcMain.handle('db:listReticulumInboundPolicy', (event) => {
    try {
      assertIpcSender(event, 'db:listReticulumInboundPolicy');
      const db = getDbForIpc('db:listReticulumInboundPolicy');
      if (!db) return [];
      return db
        .prepareOnce('SELECT * FROM reticulum_inbound_policy ORDER BY updated_at DESC')
        .all<RemoteInboundPolicyRow>();
    } catch (err) {
      finishDbIpcHandler('db:listReticulumInboundPolicy', err);
    }
  });

  ipcMain.handle('db:upsertReticulumInboundPolicy', (event, row: unknown) => {
    try {
      assertIpcSender(event, 'db:upsertReticulumInboundPolicy');
      if (!row || typeof row !== 'object') {
        throw new Error('db:upsertReticulumInboundPolicy: row must be an object');
      }
      const r = row as Record<string, unknown>;
      const identityHash = canonicalizeHash32(r.identity_hash);
      if (!identityHash) {
        throw new Error('db:upsertReticulumInboundPolicy: identity_hash invalid');
      }
      const decision = r.decision;
      if (
        typeof decision !== 'string' ||
        !REMOTE_INBOUND_DECISIONS.has(decision as RemoteInboundDecision)
      ) {
        throw new Error('db:upsertReticulumInboundPolicy: decision invalid');
      }
      const label = typeof r.label === 'string' ? r.label.trim().slice(0, 128) : null;
      const autoSaveDir =
        typeof r.auto_save_dir === 'string' ? r.auto_save_dir.slice(0, 4096) : null;
      const now = Date.now();
      const db = getDbForIpc('db:upsertReticulumInboundPolicy');
      if (!db) return { changes: 0 };
      db.prepareOnce(
        `INSERT INTO reticulum_inbound_policy
           (identity_hash, decision, label, auto_save_dir, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(identity_hash) DO UPDATE SET
           decision = excluded.decision,
           label = COALESCE(excluded.label, reticulum_inbound_policy.label),
           auto_save_dir = COALESCE(excluded.auto_save_dir, reticulum_inbound_policy.auto_save_dir),
           updated_at = excluded.updated_at`,
      ).run(identityHash, decision, label, autoSaveDir, now, now);
      return { changes: 1 };
    } catch (err) {
      finishDbIpcHandler('db:upsertReticulumInboundPolicy', err);
    }
  });

  ipcMain.handle('db:deleteReticulumInboundPolicy', (event, identityHash: string) => {
    try {
      assertIpcSender(event, 'db:deleteReticulumInboundPolicy');
      const hash = canonicalizeHash32(identityHash);
      if (!hash) return { changes: 0 };
      const db = getDbForIpc('db:deleteReticulumInboundPolicy');
      if (!db) return { changes: 0 };
      const result = db
        .prepareOnce('DELETE FROM reticulum_inbound_policy WHERE identity_hash = ?')
        .run(hash);
      return { changes: result.changes ?? 0 };
    } catch (err) {
      finishDbIpcHandler('db:deleteReticulumInboundPolicy', err);
    }
  });
}
