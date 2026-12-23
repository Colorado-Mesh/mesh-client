/**
 * Database-backed chat history export. Queries the selected protocol/identity directly so
 * exports are not limited to the renderer's in-memory chat window.
 */
import type { ChatHistoryExportRequest, ChatHistoryScope } from '../shared/electron-api.types';
import { isMeshtasticBroadcastNodeNum } from '../shared/nodeNameUtils';
import {
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from '../shared/offlineProtocolIdentityIds';
import type { NodeSqliteDB } from './db-compat';

export function parseChatHistoryExportRequest(raw: unknown): ChatHistoryExportRequest {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new Error('chat:exportHistory: invalid request');
  }
  const reqRaw = raw as Record<string, unknown>;
  const allowedProtocols = new Set(['meshtastic', 'meshcore', 'reticulum', 'meshcom']);
  if (typeof reqRaw.protocol !== 'string' || !allowedProtocols.has(reqRaw.protocol)) {
    throw new Error('chat:exportHistory: invalid protocol');
  }
  if (
    typeof reqRaw.identityId !== 'string' ||
    reqRaw.identityId.length > 128 ||
    reqRaw.identityId.trim().length === 0
  ) {
    throw new Error('chat:exportHistory: invalid identityId');
  }
  const format = reqRaw.format ?? 'jsonl';
  if (format !== 'txt' && format !== 'jsonl' && format !== 'csv') {
    throw new Error('chat:exportHistory: invalid format');
  }
  const scopeRaw =
    typeof reqRaw.scope === 'object' && reqRaw.scope !== null && !Array.isArray(reqRaw.scope)
      ? (reqRaw.scope as Record<string, unknown>)
      : { kind: 'all' };
  if (scopeRaw.kind !== 'all' && scopeRaw.kind !== 'channel' && scopeRaw.kind !== 'dm') {
    throw new Error('chat:exportHistory: invalid scope');
  }
  let scope: ChatHistoryScope;
  if (scopeRaw.kind === 'channel') {
    const channel = Number(scopeRaw.channel);
    if (!Number.isFinite(channel)) throw new Error('chat:exportHistory: invalid channel');
    scope = { kind: 'channel', channel: Math.trunc(channel) };
  } else if (scopeRaw.kind === 'dm') {
    scope = {
      kind: 'dm',
      peerNodeId:
        typeof scopeRaw.peerNodeId === 'number' && Number.isFinite(scopeRaw.peerNodeId)
          ? Math.trunc(scopeRaw.peerNodeId)
          : undefined,
      peerHash:
        typeof scopeRaw.peerHash === 'string' ? scopeRaw.peerHash.trim().slice(0, 128) : undefined,
      peerCallsign:
        typeof scopeRaw.peerCallsign === 'string'
          ? scopeRaw.peerCallsign.trim().slice(0, 32)
          : undefined,
    };
  } else {
    scope = { kind: 'all' };
  }
  const bound = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0
      ? Math.floor(value)
      : undefined;
  return {
    protocol: reqRaw.protocol as ChatHistoryExportRequest['protocol'],
    identityId: reqRaw.identityId.trim(),
    scope,
    format,
    fromTs: bound(reqRaw.fromTs),
    toTs: bound(reqRaw.toTs),
  };
}

export const CHAT_HISTORY_EXPORT_MAX_ROWS = 50_000;
export const CHAT_HISTORY_EXPORT_MAX_TOTAL_BYTES = 64 * 1024 * 1024;

export interface ChatHistoryExportRow {
  protocol: string;
  id: number | string | null;
  timestamp: number;
  receivedAt: number | null;
  senderId: string | number | null;
  senderName: string;
  channel: number | null;
  to: string | number | null;
  peer: string | null;
  payload: string;
  status: string | null;
  transport: string | null;
  deliveryMethod: string | null;
}

function asString(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
    return String(value);
  }
  return '';
}

function asFiniteNumber(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

function isBroadcast(value: unknown): boolean {
  return value == null || isMeshtasticBroadcastNodeNum(Number(value));
}

function normalizeHash(value: unknown): string {
  return asString(value)
    .trim()
    .toLowerCase()
    .replace(/^lxmf:/, '');
}

function rowMatchesScope(
  protocol: ChatHistoryExportRequest['protocol'],
  row: ChatHistoryExportRow,
  scope: ChatHistoryScope,
  raw: Record<string, unknown>,
): boolean {
  if (scope.kind === 'all') return true;
  if (scope.kind === 'channel') {
    if (protocol === 'reticulum') return false;
    const channel = protocol === 'meshtastic' ? row.channel : asFiniteNumber(raw.channel_idx);
    if (channel !== scope.channel) return false;
    if (protocol === 'meshtastic' && row.to != null && !isBroadcast(row.to)) return false;
    if (protocol === 'meshcore' && asFiniteNumber(raw.room_server_id) != null) return false;
    return true;
  }
  if (scope.kind !== 'dm') return true;

  if (protocol === 'meshtastic') {
    const peer = scope.peerNodeId;
    if (peer == null) return false;
    return (
      (asFiniteNumber(raw.sender_id) === peer && !isBroadcast(raw.to_node)) ||
      asFiniteNumber(raw.to_node) === peer
    );
  }
  if (protocol === 'meshcore') {
    if (asFiniteNumber(raw.channel_idx) !== -1) return false;
    const peer = scope.peerNodeId;
    if (peer == null) return false;
    return asFiniteNumber(raw.sender_id) === peer || asFiniteNumber(raw.to_node) === peer;
  }
  if (protocol === 'reticulum') {
    const hash = normalizeHash(scope.peerHash);
    if (!hash) return false;
    return normalizeHash(raw.sender_id) === hash || normalizeHash(raw.to_hash) === hash;
  }
  if (protocol === 'meshcom') {
    const callsign = asString(scope.peerCallsign).trim().toUpperCase();
    if (!callsign) return false;
    return (
      asString(raw.from_call).trim().toUpperCase() === callsign ||
      asString(raw.to_call_or_group).trim().toUpperCase() === callsign
    );
  }
  return true;
}

function normalizeRow(
  protocol: ChatHistoryExportRequest['protocol'],
  raw: Record<string, unknown>,
): ChatHistoryExportRow {
  const isMeshcom = protocol === 'meshcom';
  const payload = isMeshcom ? raw.text : raw.payload;
  const senderId = isMeshcom ? raw.from_call : raw.sender_id;
  const senderName = isMeshcom ? raw.from_call : raw.sender_name;
  const channel = isMeshcom
    ? asFiniteNumber(raw.channel_idx)
    : protocol === 'meshcore'
      ? asFiniteNumber(raw.channel_idx)
      : protocol === 'reticulum'
        ? null
        : asFiniteNumber(raw.channel);
  const to = isMeshcom ? raw.to_call_or_group : (raw.to_node ?? raw.to_hash ?? null);
  return {
    protocol,
    id: (raw.id as number | string | undefined) ?? null,
    timestamp: asFiniteNumber(raw.timestamp) ?? 0,
    receivedAt: asFiniteNumber(raw.received_at),
    senderId: (senderId as string | number | null | undefined) ?? null,
    senderName: asString(senderName),
    channel,
    to: typeof to === 'number' || typeof to === 'string' ? to : null,
    peer: isMeshcom
      ? asString(raw.from_call) || asString(raw.to_call_or_group) || null
      : asString(raw.sender_id) || asString(raw.to_hash) || null,
    payload: asString(payload),
    status: asString(raw.status) || null,
    transport: asString(raw.received_via) || null,
    deliveryMethod: asString(raw.delivery_method) || null,
  };
}

export function loadChatHistoryRows(
  db: NodeSqliteDB,
  req: ChatHistoryExportRequest,
): ChatHistoryExportRow[] {
  const protocol = req.protocol;
  const limit = CHAT_HISTORY_EXPORT_MAX_ROWS + 1;
  let rawRows: Record<string, unknown>[];
  if (protocol === 'meshtastic') {
    rawRows = db
      .prepareOnce(
        `SELECT * FROM messages
         WHERE identity_id IN (?, ?)
         ORDER BY COALESCE(received_at, timestamp) ASC, id ASC LIMIT ?`,
      )
      .all<Record<string, unknown>>(req.identityId, OFFLINE_MESHTASTIC_IDENTITY_ID, limit);
  } else if (protocol === 'meshcore') {
    rawRows = db
      .prepareOnce(
        `SELECT * FROM meshcore_messages
         WHERE identity_id IN (?, ?)
         ORDER BY COALESCE(received_at, timestamp) ASC, id ASC LIMIT ?`,
      )
      .all<Record<string, unknown>>(req.identityId, OFFLINE_MESHCORE_IDENTITY_ID, limit);
  } else if (protocol === 'reticulum') {
    rawRows = db
      .prepareOnce(
        `SELECT * FROM reticulum_messages
         WHERE identity_id = ? ORDER BY COALESCE(received_at, timestamp) ASC, id ASC LIMIT ?`,
      )
      .all<Record<string, unknown>>(req.identityId, limit);
  } else {
    rawRows = db
      .prepareOnce(
        `SELECT * FROM meshcom_messages
         WHERE identity_id = ? ORDER BY COALESCE(received_at, timestamp) ASC, id ASC LIMIT ?`,
      )
      .all<Record<string, unknown>>(req.identityId, limit);
  }
  if (rawRows.length > CHAT_HISTORY_EXPORT_MAX_ROWS) {
    throw new Error(
      `chat:exportHistory: history exceeds max export rows (${CHAT_HISTORY_EXPORT_MAX_ROWS}); narrow the range`,
    );
  }
  const rows: ChatHistoryExportRow[] = [];
  for (const raw of rawRows) {
    const row = normalizeRow(protocol, raw);
    const arrived = row.receivedAt ?? row.timestamp;
    if (req.fromTs != null && arrived < req.fromTs) continue;
    if (req.toTs != null && arrived > req.toTs) continue;
    if (!rowMatchesScope(protocol, row, req.scope ?? { kind: 'all' }, raw)) continue;
    rows.push(row);
  }
  return rows;
}

function csvCell(value: unknown): string {
  let text =
    typeof value === 'string'
      ? value
      : typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean'
        ? String(value)
        : '';
  // Spreadsheet formula-injection guard: string cells beginning with a formula trigger
  // are prefixed with an apostrophe so Excel/LibreOffice treat them as literal text.
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function lineBody(row: ChatHistoryExportRow): string {
  const time = new Date(row.timestamp).toISOString().replace('T', ' ').slice(0, 19);
  const dest =
    row.to != null && !(typeof row.to === 'number' && isMeshtasticBroadcastNodeNum(row.to))
      ? ` (to ${row.to})`
      : row.channel != null
        ? ` (ch${row.channel})`
        : '';
  return `[${time}] ${row.senderName}${dest}: ${row.payload}`;
}

export function formatChatHistoryExport(
  rows: ChatHistoryExportRow[],
  format: 'txt' | 'jsonl' | 'csv',
): string {
  let body: string;
  if (format === 'txt') {
    body = rows.map((r) => lineBody(r)).join('\n') + (rows.length ? '\n' : '');
  } else if (format === 'jsonl') {
    body = rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : '');
  } else {
    const columns: (keyof ChatHistoryExportRow)[] = [
      'protocol',
      'id',
      'timestamp',
      'receivedAt',
      'senderId',
      'senderName',
      'channel',
      'to',
      'peer',
      'payload',
      'status',
      'transport',
      'deliveryMethod',
    ];
    const lines = [columns.join(',')];
    for (const row of rows) lines.push(columns.map((c) => csvCell(row[c])).join(','));
    body = lines.join('\n') + '\n';
  }
  if (Buffer.byteLength(body, 'utf8') > CHAT_HISTORY_EXPORT_MAX_TOTAL_BYTES) {
    throw new Error(
      `chat:exportHistory: serialized output exceeds max size (${CHAT_HISTORY_EXPORT_MAX_TOTAL_BYTES} bytes)`,
    );
  }
  return body;
}
