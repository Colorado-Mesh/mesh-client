import { randomUUID } from 'node:crypto';

import type { WardriveSessionId, WardriveSessionSummary } from '../shared/hobbyistGapsContracts';
import {
  isValidWardriveLatLon,
  type WardriveRecordPacketInput,
  type WardriveRecordPointInput,
  type WardriveTrackPoint,
} from '../shared/wardriveTypes';
import type { NodeSqliteDB } from './db-compat';

export type ActiveWardriveSession = WardriveSessionSummary & { endedAt: null };

function strField(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

function rowToSummary(row: Record<string, unknown>): WardriveSessionSummary {
  return {
    id: strField(row.id),
    identityId: strField(row.identity_id),
    label: strField(row.label),
    startedAt: Number(row.started_at),
    endedAt: row.ended_at == null ? null : Number(row.ended_at),
    packetCount: Number(row.packet_count ?? 0),
    nodeCount: Number(row.node_count ?? 0),
    rfCount: Number(row.rf_count ?? 0),
    mqttCount: Number(row.mqtt_count ?? 0),
  };
}

export function listWardriveSessions(db: NodeSqliteDB): WardriveSessionSummary[] {
  const rows = db
    .prepareOnce(
      `SELECT id, identity_id, label, started_at, ended_at,
              packet_count, node_count, rf_count, mqtt_count
       FROM wardrive_sessions
       ORDER BY started_at DESC`,
    )
    .all() as Record<string, unknown>[];
  return rows.map(rowToSummary);
}

export function getWardriveSession(
  db: NodeSqliteDB,
  sessionId: WardriveSessionId,
): WardriveSessionSummary | null {
  const row = db
    .prepareOnce(
      `SELECT id, identity_id, label, started_at, ended_at,
              packet_count, node_count, rf_count, mqtt_count
       FROM wardrive_sessions WHERE id = ?`,
    )
    .get(sessionId) as Record<string, unknown> | undefined;
  return row ? rowToSummary(row) : null;
}

export function getActiveWardriveSession(db: NodeSqliteDB): WardriveSessionSummary | null {
  const row = db
    .prepareOnce(
      `SELECT id, identity_id, label, started_at, ended_at,
              packet_count, node_count, rf_count, mqtt_count
       FROM wardrive_sessions
       WHERE ended_at IS NULL
       ORDER BY started_at DESC
       LIMIT 1`,
    )
    .get() as Record<string, unknown> | undefined;
  return row ? rowToSummary(row) : null;
}

export function startWardriveSession(
  db: NodeSqliteDB,
  identityId: string,
  label: string,
): WardriveSessionSummary {
  const now = Date.now();
  const existing = getActiveWardriveSession(db);
  if (existing) {
    stopWardriveSession(db, existing.id, now);
  }
  const id = randomUUID();
  db.prepareOnce(
    `INSERT INTO wardrive_sessions
       (id, identity_id, label, started_at, packet_count, node_count, rf_count, mqtt_count)
     VALUES (?, ?, ?, ?, 0, 0, 0, 0)`,
  ).run(id, identityId, label, now);
  return {
    id,
    identityId,
    label,
    startedAt: now,
    endedAt: null,
    packetCount: 0,
    nodeCount: 0,
    rfCount: 0,
    mqttCount: 0,
  };
}

export function stopWardriveSession(
  db: NodeSqliteDB,
  sessionId: WardriveSessionId,
  endedAt = Date.now(),
): WardriveSessionSummary | null {
  const session = getWardriveSession(db, sessionId);
  if (!session || session.endedAt != null) return null;
  refreshWardriveNodeCount(db, sessionId);
  db.prepareOnce(`UPDATE wardrive_sessions SET ended_at = ? WHERE id = ?`).run(endedAt, sessionId);
  return getWardriveSession(db, sessionId);
}

function refreshWardriveNodeCount(db: NodeSqliteDB, sessionId: WardriveSessionId): void {
  const row = db
    .prepareOnce(
      `SELECT COUNT(DISTINCT from_node_id) AS n
       FROM wardrive_sniffer_events
       WHERE session_id = ? AND from_node_id IS NOT NULL`,
    )
    .get(sessionId) as { n: number } | undefined;
  db.prepareOnce(`UPDATE wardrive_sessions SET node_count = ? WHERE id = ?`).run(
    row?.n ?? 0,
    sessionId,
  );
}

/**
 * Ends every session still open from an earlier run (the app quit or crashed while recording), so
 * logging after a relaunch needs a new Start. `ended_at` is the last recorded point or packet, or
 * the start time when nothing was recorded. Returns the number of sessions ended.
 */
export function endOpenWardriveSessions(db: NodeSqliteDB): number {
  const rows = db
    .prepareOnce(
      `SELECT s.id AS id,
              MAX(
                s.started_at,
                COALESCE((SELECT MAX(recorded_at) FROM wardrive_track_points
                          WHERE session_id = s.id), 0),
                COALESCE((SELECT MAX(recorded_at) FROM wardrive_sniffer_events
                          WHERE session_id = s.id), 0)
              ) AS last_at
       FROM wardrive_sessions s
       WHERE s.ended_at IS NULL`,
    )
    .all() as { id: unknown; last_at: unknown }[];
  for (const row of rows) {
    stopWardriveSession(db, strField(row.id), Number(row.last_at));
  }
  return rows.length;
}

/** Deletes every wardrive session with its track points and packets (Clear All Local Data). */
export function clearAllWardriveData(db: NodeSqliteDB): void {
  db.transaction(() => {
    db.prepareOnce('DELETE FROM wardrive_sniffer_events').run();
    db.prepareOnce('DELETE FROM wardrive_track_points').run();
    db.prepareOnce('DELETE FROM wardrive_sessions').run();
  })();
}

export function recordWardrivePoint(db: NodeSqliteDB, input: WardriveRecordPointInput): boolean {
  const session = getWardriveSession(db, input.sessionId);
  if (!session || session.endedAt != null) return false;
  const { point } = input;
  if (!isValidWardriveLatLon(point.lat, point.lon)) return false;
  db.prepareOnce(
    `INSERT INTO wardrive_track_points (session_id, recorded_at, lat, lon, alt_m, accuracy_m)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    input.sessionId,
    point.recordedAt,
    point.lat,
    point.lon,
    point.altM ?? null,
    point.accuracyM ?? null,
  );
  return true;
}

export function recordWardrivePacket(db: NodeSqliteDB, input: WardriveRecordPacketInput): boolean {
  const session = getWardriveSession(db, input.sessionId);
  if (!session || session.endedAt != null) return false;
  // A position outside WGS84 is stored as no position rather than dropping the packet.
  const hasPosition = isValidWardriveLatLon(input.lat, input.lon);
  db.prepareOnce(
    `INSERT INTO wardrive_sniffer_events (
       session_id, recorded_at, lat, lon, protocol, source,
       port_label, from_node_id, snr, rssi, packet_id, hops_away, payload_preview
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    input.sessionId,
    input.recordedAt,
    hasPosition ? (input.lat ?? null) : null,
    hasPosition ? (input.lon ?? null) : null,
    input.protocol,
    input.source,
    input.portLabel ?? null,
    input.fromNodeId ?? null,
    input.snr ?? null,
    input.rssi ?? null,
    input.packetId ?? null,
    input.hopsAway ?? null,
    input.payloadPreview?.slice(0, 256) ?? null,
  );
  const rfInc = input.source === 'rf' ? 1 : 0;
  const mqttInc = input.source === 'mqtt' ? 1 : 0;
  db.prepareOnce(
    `UPDATE wardrive_sessions
     SET packet_count = packet_count + 1,
         rf_count = rf_count + ?,
         mqtt_count = mqtt_count + ?
     WHERE id = ?`,
  ).run(rfInc, mqttInc, input.sessionId);
  return true;
}

export function listWardriveTrackPoints(
  db: NodeSqliteDB,
  sessionId: WardriveSessionId,
): WardriveTrackPoint[] {
  const rows = db
    .prepareOnce(
      `SELECT recorded_at, lat, lon, alt_m, accuracy_m
       FROM wardrive_track_points
       WHERE session_id = ?
       ORDER BY recorded_at ASC`,
    )
    .all(sessionId) as Record<string, unknown>[];
  return rows.map((row) => ({
    recordedAt: Number(row.recorded_at),
    lat: Number(row.lat),
    lon: Number(row.lon),
    altM: row.alt_m == null ? null : Number(row.alt_m),
    accuracyM: row.accuracy_m == null ? null : Number(row.accuracy_m),
  }));
}

export function listWardriveSnifferEvents(
  db: NodeSqliteDB,
  sessionId: WardriveSessionId,
): WardriveRecordPacketInput[] {
  const rows = db
    .prepareOnce(
      `SELECT recorded_at, lat, lon, protocol, source, port_label, from_node_id,
              snr, rssi, packet_id, hops_away, payload_preview
       FROM wardrive_sniffer_events
       WHERE session_id = ?
       ORDER BY recorded_at ASC`,
    )
    .all(sessionId) as Record<string, unknown>[];
  return rows.map((row) => ({
    sessionId,
    recordedAt: Number(row.recorded_at),
    lat: row.lat == null ? null : Number(row.lat),
    lon: row.lon == null ? null : Number(row.lon),
    protocol: strField(row.protocol) as WardriveRecordPacketInput['protocol'],
    source: strField(row.source) as 'rf' | 'mqtt',
    portLabel: row.port_label == null ? undefined : strField(row.port_label),
    fromNodeId: row.from_node_id == null ? null : Number(row.from_node_id),
    snr: row.snr == null ? null : Number(row.snr),
    rssi: row.rssi == null ? null : Number(row.rssi),
    packetId: row.packet_id == null ? null : Number(row.packet_id),
    hopsAway: row.hops_away == null ? null : Number(row.hops_away),
    payloadPreview: row.payload_preview == null ? undefined : strField(row.payload_preview),
  }));
}
