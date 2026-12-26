/**
 * Database-backed chat history export. Queries the selected protocol/identity directly so
 * exports are not limited to the renderer's in-memory chat window.
 */
import type { ChatHistoryExportRequest, ChatHistoryScope } from '../shared/electron-api.types';
import { meshcoreMessageChannelIndex } from '../shared/meshcoreMessageChannel';
import { isMeshtasticBroadcastNodeNum } from '../shared/nodeNameUtils';
import {
  OFFLINE_MESHCOM_IDENTITY_ID,
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from '../shared/offlineProtocolIdentityIds';
import type { NodeSqliteDB } from './db-compat';
import { MESHCORE_MESSAGE_CHANNEL_SQL } from './meshcoreMessageChannel';
import { mtMcIdentityMatchSql } from './mtMcIdentityDb';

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
  return value == null || Number(value) === 0 || isMeshtasticBroadcastNodeNum(Number(value));
}

function meshcoreLogicalChannel(raw: Record<string, unknown>): number {
  return meshcoreMessageChannelIndex(
    asFiniteNumber(raw.channel_idx) ?? 0,
    asFiniteNumber(raw.to_node),
    asFiniteNumber(raw.room_server_id),
  );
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
    const channel =
      protocol === 'meshtastic'
        ? row.channel
        : protocol === 'meshcore'
          ? meshcoreLogicalChannel(raw)
          : asFiniteNumber(raw.channel_idx);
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
    if (meshcoreLogicalChannel(raw) !== -1) return false;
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
    if (asFiniteNumber(raw.channel_idx) !== -1) return false;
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

const CHAT_HISTORY_EXPORT_PAGE_SIZE = 200;

interface ScopeQuery {
  sql: string;
  params: Record<string, string | number>;
}

function launchScopeQuery(req: ChatHistoryExportRequest): ScopeQuery | null {
  const scope = req.scope ?? { kind: 'all' };
  if (scope.kind === 'all') return { sql: '', params: {} };
  if (scope.kind === 'channel') {
    if (req.protocol === 'reticulum') return null;
    if (req.protocol === 'meshtastic') {
      return {
        sql: 'channel = @channel AND (to_node IS NULL OR to_node = 0 OR to_node = 4294967295)',
        params: { channel: scope.channel },
      };
    }
    if (req.protocol === 'meshcore') {
      return {
        sql: `${MESHCORE_MESSAGE_CHANNEL_SQL} = @channel AND room_server_id IS NULL`,
        params: { channel: scope.channel },
      };
    }
    return { sql: 'channel_idx = @channel', params: { channel: scope.channel } };
  }
  if (req.protocol === 'meshtastic') {
    if (scope.peerNodeId == null) return null;
    return {
      sql: '((sender_id = @peer AND to_node IS NOT NULL AND to_node != 4294967295) OR to_node = @peer)',
      params: { peer: scope.peerNodeId },
    };
  }
  if (req.protocol === 'meshcore') {
    if (scope.peerNodeId == null) return null;
    return {
      sql: `${MESHCORE_MESSAGE_CHANNEL_SQL} = -1 AND (sender_id = @peer OR to_node = @peer)`,
      params: { peer: scope.peerNodeId },
    };
  }
  if (req.protocol === 'reticulum') {
    const hash = normalizeHash(scope.peerHash);
    if (!hash) return null;
    return {
      sql: '(LOWER(sender_id) = @peer_hash OR LOWER(to_hash) = @peer_hash)',
      params: { peer_hash: hash },
    };
  }
  const callsign = asString(scope.peerCallsign).trim().toUpperCase();
  if (!callsign) return null;
  return {
    sql: 'channel_idx = -1 AND (UPPER(from_call) = @peer_callsign OR UPPER(to_call_or_group) = @peer_callsign)',
    params: { peer_callsign: callsign },
  };
}

export function loadChatHistoryRows(
  db: NodeSqliteDB,
  req: ChatHistoryExportRequest,
): ChatHistoryExportRow[] {
  const protocol = req.protocol;
  const scopeQuery = launchScopeQuery(req);
  if (!scopeQuery) return [];

  const where: string[] = [];
  const params: Record<string, string | number> = { ...scopeQuery.params };
  if (protocol === 'meshtastic' || protocol === 'meshcore') {
    where.push(mtMcIdentityMatchSql('identity_id'));
    params.identity_id = req.identityId;
    params.offline_identity_id =
      protocol === 'meshtastic' ? OFFLINE_MESHTASTIC_IDENTITY_ID : OFFLINE_MESHCORE_IDENTITY_ID;
  } else if (protocol === 'meshcom') {
    where.push("(identity_id = @identity_id OR identity_id = '*')");
    params.identity_id = OFFLINE_MESHCOM_IDENTITY_ID;
  } else {
    where.push('identity_id = @identity_id');
    params.identity_id = req.identityId;
  }
  if (scopeQuery.sql) where.push(scopeQuery.sql);
  if (req.fromTs != null) {
    where.push('COALESCE(received_at, timestamp) >= @from_ts');
    params.from_ts = req.fromTs;
  }
  if (req.toTs != null) {
    where.push('COALESCE(received_at, timestamp) <= @to_ts');
    params.to_ts = req.toTs;
  }
  const table =
    protocol === 'meshtastic'
      ? 'messages'
      : protocol === 'meshcore'
        ? 'meshcore_messages'
        : protocol === 'reticulum'
          ? 'reticulum_messages'
          : 'meshcom_messages';
  const orderBy = 'ORDER BY COALESCE(received_at, timestamp) ASC, id ASC LIMIT @limit';
  const firstPageStatement = db.prepareOnce(
    `SELECT * FROM ${table} WHERE ${where.join(' AND ')} ${orderBy}`,
  );
  const cursorWhere = [
    ...where,
    '(COALESCE(received_at, timestamp) > @cursor_ts OR (COALESCE(received_at, timestamp) = @cursor_ts AND id > @cursor_id))',
  ];
  const cursorPageStatement = db.prepareOnce(
    `SELECT * FROM ${table} WHERE ${cursorWhere.join(' AND ')} ${orderBy}`,
  );

  const rows: ChatHistoryExportRow[] = [];
  let cursorTs: number | null = null;
  let cursorId = 0;
  let estimatedBytes = 0;
  for (;;) {
    const page: Record<string, unknown>[] =
      cursorTs == null
        ? firstPageStatement.all<Record<string, unknown>>({
            ...params,
            limit: CHAT_HISTORY_EXPORT_PAGE_SIZE,
          })
        : cursorPageStatement.all<Record<string, unknown>>({
            ...params,
            cursor_ts: cursorTs,
            cursor_id: cursorId,
            limit: CHAT_HISTORY_EXPORT_PAGE_SIZE,
          });
    if (page.length === 0) break;
    for (const raw of page) {
      if (rows.length >= CHAT_HISTORY_EXPORT_MAX_ROWS) {
        throw new Error(
          `chat:exportHistory: history exceeds max export rows (${CHAT_HISTORY_EXPORT_MAX_ROWS}); narrow the range`,
        );
      }
      const row = normalizeRow(protocol, raw);
      const arrived = row.receivedAt ?? row.timestamp;
      if (req.fromTs != null && arrived < req.fromTs) continue;
      if (req.toTs != null && arrived > req.toTs) continue;
      if (!rowMatchesScope(protocol, row, req.scope ?? { kind: 'all' }, raw)) continue;
      // Bound memory while pages load: JSONL is the most verbose output format, so this is
      // a conservative estimate for CSV/text as well.
      const rowBytes = Buffer.byteLength(JSON.stringify(row), 'utf8') + 1;
      if (estimatedBytes + rowBytes > CHAT_HISTORY_EXPORT_MAX_TOTAL_BYTES) {
        throw new Error(
          `chat:exportHistory: serialized output exceeds max size (${CHAT_HISTORY_EXPORT_MAX_TOTAL_BYTES} bytes)`,
        );
      }
      estimatedBytes += rowBytes;
      rows.push(row);
    }
    const lastRaw = page[page.length - 1];
    cursorTs = asFiniteNumber(lastRaw.received_at) ?? asFiniteNumber(lastRaw.timestamp) ?? 0;
    cursorId = asFiniteNumber(lastRaw.id) ?? 0;
    if (page.length < CHAT_HISTORY_EXPORT_PAGE_SIZE) break;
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
  const pieces: string[] = [];
  let bytes = 0;
  const pushLine = (line: string) => {
    const lineBytes = Buffer.byteLength(line, 'utf8') + 1;
    if (bytes + lineBytes > CHAT_HISTORY_EXPORT_MAX_TOTAL_BYTES) {
      throw new Error(
        `chat:exportHistory: serialized output exceeds max size (${CHAT_HISTORY_EXPORT_MAX_TOTAL_BYTES} bytes)`,
      );
    }
    bytes += lineBytes;
    pieces.push(line);
  };

  if (format === 'txt') {
    for (const row of rows) pushLine(lineBody(row));
  } else if (format === 'jsonl') {
    for (const row of rows) pushLine(JSON.stringify(row));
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
    pushLine(columns.join(','));
    for (const row of rows) pushLine(columns.map((c) => csvCell(row[c])).join(','));
  }
  return pieces.join('\n') + '\n';
}
