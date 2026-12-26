/**
 * Declarative SQLite schema sync + idempotent structural upgrades for mesh-client.
 * Replaces the historical linear user_version migration ladder (#388).
 *
 * Failure point: any ALTER/CREATE/DATA step can throw; caller transaction rolls back.
 * Logging: errors use sanitizeLogMessage before console.error.
 */
import { LAST_HEARD_MS_THRESHOLD } from '../shared/lastHeardUnits';
import {
  MESHCORE_CONTACT_HW_LABELS,
  MESHCORE_ROOM_MESSAGE_CHANNEL,
  MESHCORE_ROOM_STALE_SENDING_MS,
} from '../shared/meshcoreContactHwLabels';
import { MESHCORE_LAST_ADVERT_MAX_FUTURE_SKEW_SEC } from '../shared/meshcoreLastAdvertPlausible';
import { meshProtocolSqlInList } from '../shared/meshProtocol';
import { MESHTASTIC_ORPHAN_SENDING_WINDOW_MS } from '../shared/meshtasticOrphanSendingWindow';
import {
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from '../shared/offlineProtocolIdentityIds';
import type { NodeSqliteDB } from './db-compat';
import {
  ensureScheduledBroadcastsTableViaSibling,
  promoteOrDropOrphanScheduledBroadcastsNewViaSibling,
  rebuildScheduledBroadcastsIntervalCheckViaSibling,
} from './loadScheduledBroadcastsIntervalRebuild';
import { sanitizeLogMessage } from './log-service';
import { ensureMessageFtsTables } from './messageFts';
import { backfillV56MtMcOfflineIdentityIds } from './mtMcIdentityDb';

/** Bumped when ensureSchema behavior changes in a non-idempotent way (rare). */
export const CURRENT_SCHEMA_VERSION = 60;

/** Thrown when on-disk `user_version` exceeds this build's {@link CURRENT_SCHEMA_VERSION}. */
export class DatabaseSchemaTooNewError extends Error {
  readonly code = 'DB_SCHEMA_TOO_NEW' as const;
  readonly dbVersion: number;
  readonly appVersion: number;

  constructor(dbVersion: number, appVersion: number) {
    super(`[db] Database schema v${dbVersion} is newer than this app supports (v${appVersion})`);
    this.name = 'DatabaseSchemaTooNewError';
    this.dbVersion = dbVersion;
    this.appVersion = appVersion;
  }
}

export function isDatabaseSchemaTooNewError(err: unknown): err is DatabaseSchemaTooNewError {
  return err instanceof DatabaseSchemaTooNewError;
}

/**
 * Tables only — used during upgrades so we do not CREATE UNIQUE indexes before
 * data fixes (e.g. duplicate message cleanup for idx_msg_packet_dedup).
 */
export const CANONICAL_TABLES_DDL = `
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        identity_id TEXT NOT NULL DEFAULT '',
        sender_id INTEGER,
        sender_name TEXT,
        payload TEXT NOT NULL,
        channel INTEGER DEFAULT 0,
        timestamp INTEGER NOT NULL,
        packet_id INTEGER,
        status TEXT DEFAULT 'acked',
        error TEXT,
        emoji INTEGER,
        reply_id INTEGER,
        to_node INTEGER,
        mqtt_status TEXT,
        received_via TEXT,
        reply_preview_text TEXT,
        reply_preview_sender TEXT,
        rx_hops INTEGER,
        via_store_forward INTEGER DEFAULT 0,
        radio_node_id INTEGER,
        channel_key TEXT,
        received_at INTEGER,
        mesh_beacon TEXT,
        local_outbound INTEGER DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS nodes (
        node_id INTEGER PRIMARY KEY,
        long_name TEXT,
        short_name TEXT,
        hw_model TEXT,
        snr REAL,
        rssi REAL,
        battery INTEGER,
        last_heard INTEGER, -- Unix epoch seconds (legacy DBs may have ms until v36 repair)
        latitude REAL,
        longitude REAL,
        role TEXT,
        hops_away INTEGER,
        via_mqtt INTEGER,
        voltage REAL,
        channel_utilization REAL,
        air_util_tx REAL,
        altitude INTEGER,
        favorited INTEGER DEFAULT 0,
        source TEXT DEFAULT 'rf',
        num_packets_rx_bad INTEGER,
        num_rx_dupe INTEGER,
        num_packets_rx INTEGER,
        num_packets_tx INTEGER,
        hops INTEGER,
        path TEXT,
        public_key TEXT -- Meshtastic PKC public key (64 hex); detects node-number changes
      );

      CREATE TABLE IF NOT EXISTS meshcore_contacts (
        identity_id  TEXT NOT NULL DEFAULT '',
        node_id      INTEGER NOT NULL,
        public_key   TEXT NOT NULL,
        adv_name     TEXT,
        contact_type INTEGER DEFAULT 0,
        last_advert  INTEGER,
        adv_lat      REAL,
        adv_lon      REAL,
        last_snr     REAL,
        last_rssi    REAL,
        favorited    INTEGER DEFAULT 0,
        nickname     TEXT,
        contact_flags INTEGER DEFAULT 0,
        last_rf_transport_scope  INTEGER,
        last_rf_transport_return   INTEGER,
        hops_away    INTEGER,
        on_radio     INTEGER DEFAULT 0,
        last_synced_from_radio TEXT,
        PRIMARY KEY (identity_id, node_id)
      );

      CREATE TABLE IF NOT EXISTS meshcore_messages (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        identity_id TEXT NOT NULL DEFAULT '',
        sender_id   INTEGER,
        sender_name TEXT,
        payload     TEXT NOT NULL,
        meshcore_wire_text TEXT,
        channel_idx INTEGER DEFAULT 0,
        timestamp   INTEGER NOT NULL,
        local_order INTEGER,
        status      TEXT DEFAULT 'acked',
        packet_id   INTEGER,
        emoji       INTEGER,
        reply_id    INTEGER,
        to_node     INTEGER,
        received_via TEXT,
        rx_packet_fingerprint TEXT,
        reply_preview_text TEXT,
        reply_preview_sender TEXT,
        rx_hops INTEGER,
        rx_path_hash_bytes INTEGER,
        room_server_id INTEGER,
        radio_node_id INTEGER,
        channel_key TEXT,
        received_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS meshcom_messages (
        id               INTEGER PRIMARY KEY AUTOINCREMENT,
        identity_id      TEXT    NOT NULL DEFAULT '',
        msg_id           TEXT,
        from_call        TEXT,
        to_call_or_group TEXT,
        text             TEXT    NOT NULL,
        channel_idx      INTEGER DEFAULT 0,
        path             TEXT,
        rssi             REAL,
        snr              REAL,
        hw_id            INTEGER,
        received_via     TEXT,
        timestamp        INTEGER NOT NULL,
        status           TEXT    DEFAULT 'acked',
        received_at      INTEGER
      );

      CREATE TABLE IF NOT EXISTS meshcom_contacts (
        callsign     TEXT    NOT NULL,
        identity_id  TEXT    NOT NULL DEFAULT '',
        node_id      INTEGER NOT NULL,
        lat          REAL,
        lon          REAL,
        batt         INTEGER,
        hw_id        INTEGER,
        last_heard   INTEGER,
        favorited    INTEGER DEFAULT 0,
        PRIMARY KEY (identity_id, callsign)
      );

      CREATE TABLE IF NOT EXISTS position_history (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        node_id     INTEGER NOT NULL,
        latitude    REAL    NOT NULL,
        longitude   REAL    NOT NULL,
        recorded_at INTEGER NOT NULL,
        source      TEXT    DEFAULT 'rf'
      );

      CREATE TABLE IF NOT EXISTS node_environment_telemetry (
        id                         INTEGER PRIMARY KEY AUTOINCREMENT,
        protocol                   TEXT    NOT NULL DEFAULT 'meshtastic',
        identity_id                TEXT    NOT NULL DEFAULT '',
        node_id                    INTEGER NOT NULL,
        recorded_at                INTEGER NOT NULL,
        temperature                REAL,
        mcu_temperature            REAL,
        relative_humidity          REAL,
        barometric_pressure        REAL,
        iaq                        REAL,
        gas_resistance             REAL,
        lux                        REAL,
        uv_index                   REAL,
        wind_speed                 REAL,
        wind_direction             REAL,
        wind_gust                  REAL,
        wind_lull                  REAL,
        weight                     REAL,
        rainfall_1h                REAL,
        rainfall_24h               REAL,
        lightning_strike_count_1h  REAL,
        lightning_distance_km      REAL,
        pm10_standard              REAL,
        pm25_standard              REAL,
        pm40_standard              REAL,
        pm100_standard             REAL,
        co2                        REAL,
        pm_temperature             REAL,
        pm_humidity                REAL,
        pm_voc_idx                 REAL,
        pm_nox_idx                 REAL,
        adc_voltages_json          TEXT,
        one_wire_temperatures_json TEXT,
        source                     TEXT    DEFAULT 'rf'
      );

      CREATE TABLE IF NOT EXISTS contact_groups (
        group_id      INTEGER PRIMARY KEY AUTOINCREMENT,
        self_node_id  INTEGER NOT NULL,
        name          TEXT    NOT NULL
      );

      CREATE TABLE IF NOT EXISTS contact_group_members (
        group_id         INTEGER NOT NULL
          REFERENCES contact_groups(group_id) ON DELETE CASCADE,
        contact_node_id  INTEGER NOT NULL,
        PRIMARY KEY (group_id, contact_node_id)
      );

      CREATE TABLE IF NOT EXISTS meshcore_hop_history (
        node_id     INTEGER PRIMARY KEY,
        timestamp   INTEGER NOT NULL,
        hops        INTEGER,
        snr         REAL,
        rssi        REAL
      );

      CREATE TABLE IF NOT EXISTS meshcore_trace_history (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        node_id    INTEGER NOT NULL,
        timestamp  INTEGER NOT NULL,
        path_len   INTEGER,
        path_snrs  TEXT,
        last_snr   REAL,
        tag        INTEGER
      );

      CREATE TABLE IF NOT EXISTS meshcore_path_history (
        id                INTEGER PRIMARY KEY AUTOINCREMENT,
        node_id           INTEGER NOT NULL,
        path_hash         TEXT    NOT NULL,
        hop_count         INTEGER NOT NULL,
        path_bytes        TEXT    NOT NULL,
        was_flood_discovery INTEGER DEFAULT 0,
        success_count     INTEGER DEFAULT 0,
        failure_count     INTEGER DEFAULT 0,
        trip_time_ms      INTEGER DEFAULT 0,
        route_weight      REAL    DEFAULT 1.0,
        last_success_ts   INTEGER,
        created_at        INTEGER NOT NULL,
        updated_at        INTEGER NOT NULL,
        UNIQUE(node_id, path_hash)
      );

      CREATE TABLE IF NOT EXISTS reticulum_destinations (
        destination_hash TEXT PRIMARY KEY,
        display_name     TEXT,
        last_heard       INTEGER,
        favorited        INTEGER DEFAULT 0,
        is_contact       INTEGER DEFAULT 0,
        icon_name        TEXT,
        icon_color       TEXT,
        verified         INTEGER DEFAULT 0,
        verified_identity_hash TEXT,
        verified_at      INTEGER
      );

      CREATE TABLE IF NOT EXISTS reticulum_messages (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        identity_id  TEXT NOT NULL,
        sender_id    TEXT NOT NULL,
        sender_name  TEXT,
        payload      TEXT NOT NULL,
        timestamp    INTEGER NOT NULL,
        to_hash      TEXT,
        reply_to_hash TEXT,
        message_hash TEXT,
        received_via TEXT,
        delivery_method TEXT
      );

      CREATE TABLE IF NOT EXISTS rrc_messages (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        message_id      TEXT NOT NULL,
        hub_hash        TEXT NOT NULL,
        room            TEXT NOT NULL,
        sender_hash     TEXT,
        nickname        TEXT,
        kind            TEXT NOT NULL,
        body            TEXT NOT NULL,
        timestamp       INTEGER NOT NULL,
        UNIQUE(hub_hash, room, message_id)
      );

      CREATE TABLE IF NOT EXISTS rrc_nicks (
        hub_hash        TEXT NOT NULL,
        identity_hash   TEXT NOT NULL,
        nickname        TEXT NOT NULL,
        last_seen       INTEGER NOT NULL,
        PRIMARY KEY (hub_hash, identity_hash)
      );

      CREATE TABLE IF NOT EXISTS blocked_contacts (
        protocol      TEXT NOT NULL,
        identity_id   TEXT NOT NULL,
        blocked_hash  TEXT NOT NULL,
        created_at    INTEGER NOT NULL,
        PRIMARY KEY (protocol, identity_id, blocked_hash)
      );

      CREATE TABLE IF NOT EXISTS reticulum_identity_activity (
        destination_hash TEXT NOT NULL,
        aspect           TEXT NOT NULL,
        identity_hash    TEXT,
        last_seen        INTEGER NOT NULL,
        hops             INTEGER,
        PRIMARY KEY (destination_hash, aspect)
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS emergency_incidents (
        id TEXT PRIMARY KEY,
        status TEXT NOT NULL CHECK (status IN ('open', 'acked', 'resolved')),
        last_seen_at INTEGER NOT NULL,
        payload TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS emergency_incident_tombstones (
        id TEXT PRIMARY KEY,
        resolved_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS emergency_incident_storage (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        initialized INTEGER NOT NULL CHECK (initialized = 1)
      );

      CREATE TABLE IF NOT EXISTS secure_secrets (
        key TEXT PRIMARY KEY,
        ciphertext TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS node_notes (
        node_id INTEGER PRIMARY KEY,
        notes TEXT NOT NULL DEFAULT '',
        updated_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS reticulum_remote_addresses (
        id                TEXT PRIMARY KEY,
        label             TEXT NOT NULL,
        service           TEXT NOT NULL CHECK(service IN ('rnsh','rncp')),
        destination_hash  TEXT NOT NULL,
        identity_hash     TEXT,
        lxmf_peer_hash    TEXT,
        created_at        INTEGER NOT NULL,
        updated_at        INTEGER NOT NULL,
        last_used_at      INTEGER,
        UNIQUE(service, destination_hash)
      );

      CREATE TABLE IF NOT EXISTS reticulum_inbound_policy (
        identity_hash   TEXT PRIMARY KEY,
        decision        TEXT NOT NULL CHECK(decision IN ('allow','block')),
        label           TEXT,
        auto_save_dir   TEXT,
        created_at      INTEGER NOT NULL,
        updated_at      INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS chat_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        protocol TEXT NOT NULL CHECK(protocol IN (${meshProtocolSqlInList()})),
        view_key TEXT NOT NULL,
        channel INTEGER NOT NULL,
        to_node INTEGER,
        payload TEXT NOT NULL,
        reply_id INTEGER,
        status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sending','blocked','failed')),
        error TEXT,
        attempt_count INTEGER NOT NULL DEFAULT 0,
        next_retry_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        group_id TEXT,
        group_index INTEGER,
        group_total INTEGER,
        priority TEXT NOT NULL DEFAULT 'normal',
        identity_id TEXT
      );

      CREATE TABLE IF NOT EXISTS renderer_memory_samples (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        captured_at INTEGER NOT NULL,
        bytes INTEGER NOT NULL,
        source TEXT NOT NULL CHECK(source IN ('user-agent','renderer-process')),
        app_version TEXT,
        session_id TEXT,
        js_heap_bytes INTEGER,
        total_js_heap_bytes INTEGER,
        dom_nodes INTEGER,
        gauges_json TEXT
      );

      CREATE TABLE IF NOT EXISTS wardrive_sessions (
        id TEXT PRIMARY KEY,
        identity_id TEXT NOT NULL,
        label TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        packet_count INTEGER NOT NULL DEFAULT 0,
        node_count INTEGER NOT NULL DEFAULT 0,
        rf_count INTEGER NOT NULL DEFAULT 0,
        mqtt_count INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS wardrive_track_points (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        recorded_at INTEGER NOT NULL,
        lat REAL NOT NULL,
        lon REAL NOT NULL,
        alt_m REAL,
        accuracy_m REAL
      );

      CREATE TABLE IF NOT EXISTS wardrive_sniffer_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        recorded_at INTEGER NOT NULL,
        lat REAL,
        lon REAL,
        protocol TEXT NOT NULL,
        source TEXT NOT NULL CHECK(source IN ('rf','mqtt')),
        port_label TEXT,
        from_node_id INTEGER,
        snr REAL,
        rssi REAL,
        packet_id INTEGER,
        hops_away INTEGER,
        payload_preview TEXT
      );

    `;

/**
 * Mesh-profile key that leads each Meshtastic/MeshCore dedup index, so every profile keeps its
 * own copy of a packet more than one profile heard. `''` (a row from before the v56 stamp)
 * keys as the offline (Home) bucket, the way `mtMcIdentityMatchSql` reads it.
 */
const MT_DEDUP_IDENTITY_KEY = `COALESCE(NULLIF(identity_id, ''), '${OFFLINE_MESHTASTIC_IDENTITY_ID}')`;
const MC_DEDUP_IDENTITY_KEY = `COALESCE(NULLIF(identity_id, ''), '${OFFLINE_MESHCORE_IDENTITY_ID}')`;

/**
 * All `CREATE UNIQUE INDEX` entries need a matching dedupe path in `structuralUpgrades`
 * (or a proof the table is empty) before the index can be built on legacy data.
 * @see src/main/db-schema-sync.unique-indexes.test.ts (contract + duplicate-key regressions)
 */
export const INDEX_DDLS: readonly string[] = [
  'CREATE INDEX IF NOT EXISTS idx_renderer_memory_samples_captured_at ON renderer_memory_samples(captured_at)',
  'CREATE INDEX IF NOT EXISTS idx_wardrive_sessions_identity ON wardrive_sessions(identity_id, started_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_wardrive_track_session ON wardrive_track_points(session_id, recorded_at)',
  'CREATE INDEX IF NOT EXISTS idx_wardrive_sniffer_session ON wardrive_sniffer_events(session_id, recorded_at)',
  'CREATE INDEX IF NOT EXISTS idx_emergency_incidents_status_time ON emergency_incidents(status, last_seen_at)',
  'CREATE INDEX IF NOT EXISTS idx_messages_identity_ts ON messages(identity_id, timestamp DESC)',
  // Retention keeps the newest rows by receive time so a skewed sender clock cannot evict them.
  'CREATE INDEX IF NOT EXISTS idx_messages_identity_recv ON messages(identity_id, COALESCE(received_at, timestamp) DESC, id DESC)',
  'CREATE INDEX IF NOT EXISTS idx_messages_timestamp ON messages(timestamp)',
  'CREATE INDEX IF NOT EXISTS idx_messages_channel_ts ON messages(channel, timestamp DESC)',
  'CREATE INDEX IF NOT EXISTS idx_messages_packet_id ON messages(packet_id)',
  'CREATE INDEX IF NOT EXISTS idx_messages_radio_channel_key ON messages(radio_node_id, channel_key)',
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_reaction_dedup
        ON messages(${MT_DEDUP_IDENTITY_KEY}, sender_id, reply_id, emoji)
        WHERE emoji IS NOT NULL AND reply_id IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_msg_packet_dedup
        ON messages(${MT_DEDUP_IDENTITY_KEY}, sender_id, packet_id)
        WHERE packet_id IS NOT NULL`,
  'CREATE INDEX IF NOT EXISTS idx_nodes_public_key ON nodes(public_key) WHERE public_key IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS idx_reticulum_msgs_ts ON reticulum_messages(timestamp)',
  'CREATE INDEX IF NOT EXISTS idx_reticulum_msgs_identity ON reticulum_messages(identity_id, timestamp DESC)',
  'CREATE INDEX IF NOT EXISTS idx_rrc_messages_hub_room ON rrc_messages(hub_hash, room, timestamp)',
  'CREATE INDEX IF NOT EXISTS idx_blocked_contacts_lookup ON blocked_contacts(protocol, identity_id)',
  'CREATE INDEX IF NOT EXISTS idx_reticulum_activity_dest ON reticulum_identity_activity(destination_hash)',
  'CREATE INDEX IF NOT EXISTS idx_reticulum_activity_identity ON reticulum_identity_activity(identity_hash)',
  'CREATE INDEX IF NOT EXISTS idx_reticulum_dest_last_heard ON reticulum_destinations(last_heard)',
  'CREATE INDEX IF NOT EXISTS idx_mc_msgs_identity_ts ON meshcore_messages(identity_id, timestamp DESC)',
  'CREATE INDEX IF NOT EXISTS idx_mc_msgs_identity_recv ON meshcore_messages(identity_id, COALESCE(received_at, timestamp) DESC, id DESC)',
  'CREATE INDEX IF NOT EXISTS idx_mc_msgs_room_ts ON meshcore_messages(room_server_id, timestamp)',
  'CREATE INDEX IF NOT EXISTS idx_mc_msgs_ts ON meshcore_messages(timestamp)',
  'CREATE INDEX IF NOT EXISTS idx_mc_msgs_channel_id ON meshcore_messages(channel_idx, id DESC)',
  'CREATE INDEX IF NOT EXISTS idx_mc_msgs_radio_channel_key ON meshcore_messages(radio_node_id, channel_key)',
  'CREATE INDEX IF NOT EXISTS idx_meshcom_msgs_ts ON meshcom_messages(timestamp)',
  'CREATE INDEX IF NOT EXISTS idx_meshcom_msgs_identity_ts ON meshcom_messages(identity_id, timestamp DESC)',
  'CREATE INDEX IF NOT EXISTS idx_meshcom_msgs_channel ON meshcom_messages(channel_idx, id DESC)',
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_meshcom_msg_id
        ON meshcom_messages(identity_id, msg_id)
        WHERE msg_id IS NOT NULL`,
  'CREATE INDEX IF NOT EXISTS idx_meshcom_contacts_node ON meshcom_contacts(node_id)',
  'CREATE INDEX IF NOT EXISTS idx_meshcom_contacts_last_heard ON meshcom_contacts(last_heard)',
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_mc_msg_dedup
        ON meshcore_messages(${MC_DEDUP_IDENTITY_KEY}, sender_id, timestamp, channel_idx, payload, COALESCE(to_node, -1))
        WHERE sender_id IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_mc_msg_dedup_null_sender
        ON meshcore_messages(${MC_DEDUP_IDENTITY_KEY}, timestamp, channel_idx, payload, COALESCE(to_node, -1))
        WHERE sender_id IS NULL`,
  'CREATE INDEX IF NOT EXISTS idx_position_history_node_time ON position_history(node_id, recorded_at)',
  'CREATE INDEX IF NOT EXISTS idx_position_history_time ON position_history(recorded_at)',
  'CREATE INDEX IF NOT EXISTS idx_node_env_telemetry_node_time ON node_environment_telemetry(protocol, identity_id, node_id, recorded_at)',
  'CREATE INDEX IF NOT EXISTS idx_node_env_telemetry_time ON node_environment_telemetry(recorded_at)',
  'CREATE INDEX IF NOT EXISTS idx_contact_groups_self ON contact_groups(self_node_id)',
  'CREATE INDEX IF NOT EXISTS idx_meshcore_contacts_identity ON meshcore_contacts(identity_id, node_id)',
  'CREATE INDEX IF NOT EXISTS idx_meshcore_trace_history_node_id ON meshcore_trace_history(node_id)',
  'CREATE INDEX IF NOT EXISTS idx_meshcore_path_history_node ON meshcore_path_history(node_id)',
  'CREATE INDEX IF NOT EXISTS idx_chat_outbox_drain ON chat_outbox(protocol, status, next_retry_at)',
  'CREATE INDEX IF NOT EXISTS idx_chat_outbox_view ON chat_outbox(protocol, view_key, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_reticulum_remote_addresses_service ON reticulum_remote_addresses(service, destination_hash)',
  'CREATE INDEX IF NOT EXISTS idx_reticulum_remote_addresses_last_used ON reticulum_remote_addresses(last_used_at)',
  'CREATE INDEX IF NOT EXISTS idx_reticulum_inbound_policy_decision ON reticulum_inbound_policy(decision)',
];

/** Tables + indexes for empty new databases (createBaseTables). */
export const CANONICAL_CREATE_ALL_DDL = `${CANONICAL_TABLES_DDL}\n${INDEX_DDLS.map((s) => `${s};`).join('\n')}\n`;

/**
 * Columns to ensure via ALTER TABLE ADD COLUMN (SQLite additive upgrades).
 * Values are the fragment after the column name (type, defaults, NOT NULL as applicable).
 */
export const DESIRED_COLUMNS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  messages: {
    identity_id: "TEXT NOT NULL DEFAULT ''",
    sender_id: 'INTEGER',
    sender_name: 'TEXT',
    payload: 'TEXT NOT NULL',
    channel: 'INTEGER DEFAULT 0',
    timestamp: 'INTEGER NOT NULL',
    packet_id: 'INTEGER',
    status: "TEXT DEFAULT 'acked'",
    error: 'TEXT',
    emoji: 'INTEGER',
    reply_id: 'INTEGER',
    to_node: 'INTEGER',
    mqtt_status: 'TEXT',
    received_via: 'TEXT',
    reply_preview_text: 'TEXT',
    reply_preview_sender: 'TEXT',
    rx_hops: 'INTEGER',
    via_store_forward: 'INTEGER DEFAULT 0',
    radio_node_id: 'INTEGER',
    channel_key: 'TEXT',
    received_at: 'INTEGER',
    mesh_beacon: 'TEXT',
    local_outbound: 'INTEGER DEFAULT 0',
  },
  nodes: {
    long_name: 'TEXT',
    short_name: 'TEXT',
    hw_model: 'TEXT',
    snr: 'REAL',
    rssi: 'REAL',
    battery: 'INTEGER',
    last_heard: 'INTEGER',
    latitude: 'REAL',
    longitude: 'REAL',
    role: 'TEXT',
    hops_away: 'INTEGER',
    via_mqtt: 'INTEGER',
    voltage: 'REAL',
    channel_utilization: 'REAL',
    air_util_tx: 'REAL',
    altitude: 'INTEGER',
    favorited: 'INTEGER DEFAULT 0',
    source: "TEXT DEFAULT 'rf'",
    num_packets_rx_bad: 'INTEGER',
    num_rx_dupe: 'INTEGER',
    num_packets_rx: 'INTEGER',
    num_packets_tx: 'INTEGER',
    hops: 'INTEGER',
    path: 'TEXT',
    public_key: 'TEXT',
  },
  meshcore_contacts: {
    identity_id: "TEXT NOT NULL DEFAULT ''",
    public_key: 'TEXT NOT NULL',
    adv_name: 'TEXT',
    contact_type: 'INTEGER DEFAULT 0',
    last_advert: 'INTEGER',
    adv_lat: 'REAL',
    adv_lon: 'REAL',
    last_snr: 'REAL',
    last_rssi: 'REAL',
    favorited: 'INTEGER DEFAULT 0',
    nickname: 'TEXT',
    contact_flags: 'INTEGER DEFAULT 0',
    last_rf_transport_scope: 'INTEGER',
    last_rf_transport_return: 'INTEGER',
    hops_away: 'INTEGER',
    on_radio: 'INTEGER DEFAULT 0',
    last_synced_from_radio: 'TEXT',
  },
  meshcore_messages: {
    identity_id: "TEXT NOT NULL DEFAULT ''",
    local_order: 'INTEGER',
    sender_id: 'INTEGER',
    sender_name: 'TEXT',
    payload: 'TEXT NOT NULL',
    meshcore_wire_text: 'TEXT',
    channel_idx: 'INTEGER DEFAULT 0',
    timestamp: 'INTEGER NOT NULL',
    status: "TEXT DEFAULT 'acked'",
    packet_id: 'INTEGER',
    emoji: 'INTEGER',
    reply_id: 'INTEGER',
    to_node: 'INTEGER',
    received_via: 'TEXT',
    rx_packet_fingerprint: 'TEXT',
    reply_preview_text: 'TEXT',
    reply_preview_sender: 'TEXT',
    rx_hops: 'INTEGER',
    rx_path_hash_bytes: 'INTEGER',
    room_server_id: 'INTEGER',
    radio_node_id: 'INTEGER',
    channel_key: 'TEXT',
    received_at: 'INTEGER',
  },
  meshcom_messages: {
    identity_id: "TEXT NOT NULL DEFAULT ''",
    msg_id: 'TEXT',
    from_call: 'TEXT',
    to_call_or_group: 'TEXT',
    text: 'TEXT NOT NULL',
    channel_idx: 'INTEGER DEFAULT 0',
    path: 'TEXT',
    rssi: 'REAL',
    snr: 'REAL',
    hw_id: 'INTEGER',
    received_via: 'TEXT',
    timestamp: 'INTEGER NOT NULL',
    status: "TEXT DEFAULT 'acked'",
    received_at: 'INTEGER',
  },
  meshcom_contacts: {
    callsign: 'TEXT NOT NULL',
    identity_id: "TEXT NOT NULL DEFAULT ''",
    node_id: 'INTEGER NOT NULL',
    lat: 'REAL',
    lon: 'REAL',
    batt: 'INTEGER',
    hw_id: 'INTEGER',
    last_heard: 'INTEGER',
    favorited: 'INTEGER DEFAULT 0',
  },
  reticulum_messages: {
    identity_id: 'TEXT NOT NULL',
    sender_id: 'TEXT NOT NULL',
    sender_name: 'TEXT',
    payload: 'TEXT NOT NULL',
    timestamp: 'INTEGER NOT NULL',
    to_hash: 'TEXT',
    reply_to_hash: 'TEXT',
    message_hash: 'TEXT',
    received_via: 'TEXT',
    delivery_status: 'TEXT',
    delivery_method: 'TEXT',
    delivery_attempts: 'INTEGER DEFAULT 0',
    next_delivery_attempt_at: 'INTEGER',
    attachment_path: 'TEXT',
    /** JSON array of `{ path, fileName, mimeType }` for multi-file LXMF attachments. */
    attachments_json: 'TEXT',
    audio_mode: 'INTEGER',
    audio_duration_sec: 'REAL',
    received_at: 'INTEGER',
  },
  rrc_messages: {
    message_id: 'TEXT NOT NULL',
    hub_hash: 'TEXT NOT NULL',
    room: 'TEXT NOT NULL',
    sender_hash: 'TEXT',
    nickname: 'TEXT',
    kind: 'TEXT NOT NULL',
    body: 'TEXT NOT NULL',
    timestamp: 'INTEGER NOT NULL',
    react_to: 'TEXT',
    react_op: 'INTEGER',
    received_at: 'INTEGER',
  },
  position_history: {
    node_id: 'INTEGER NOT NULL',
    latitude: 'REAL NOT NULL',
    longitude: 'REAL NOT NULL',
    recorded_at: 'INTEGER NOT NULL',
    source: "TEXT DEFAULT 'rf'",
  },
  node_environment_telemetry: {
    protocol: "TEXT NOT NULL DEFAULT 'meshtastic'",
    identity_id: "TEXT NOT NULL DEFAULT ''",
    node_id: 'INTEGER NOT NULL',
    recorded_at: 'INTEGER NOT NULL',
    temperature: 'REAL',
    mcu_temperature: 'REAL',
    relative_humidity: 'REAL',
    barometric_pressure: 'REAL',
    iaq: 'REAL',
    gas_resistance: 'REAL',
    lux: 'REAL',
    uv_index: 'REAL',
    wind_speed: 'REAL',
    wind_direction: 'REAL',
    wind_gust: 'REAL',
    wind_lull: 'REAL',
    weight: 'REAL',
    rainfall_1h: 'REAL',
    rainfall_24h: 'REAL',
    lightning_strike_count_1h: 'REAL',
    lightning_distance_km: 'REAL',
    pm10_standard: 'REAL',
    pm25_standard: 'REAL',
    pm40_standard: 'REAL',
    pm100_standard: 'REAL',
    co2: 'REAL',
    pm_temperature: 'REAL',
    pm_humidity: 'REAL',
    pm_voc_idx: 'REAL',
    pm_nox_idx: 'REAL',
    adc_voltages_json: 'TEXT',
    one_wire_temperatures_json: 'TEXT',
    source: "TEXT DEFAULT 'rf'",
  },
  contact_groups: {
    self_node_id: 'INTEGER NOT NULL',
    name: 'TEXT NOT NULL',
  },
  contact_group_members: {
    group_id: 'INTEGER NOT NULL',
    contact_node_id: 'INTEGER NOT NULL',
  },
  meshcore_hop_history: {
    timestamp: 'INTEGER NOT NULL',
    hops: 'INTEGER',
    snr: 'REAL',
    rssi: 'REAL',
  },
  meshcore_trace_history: {
    node_id: 'INTEGER NOT NULL',
    timestamp: 'INTEGER NOT NULL',
    path_len: 'INTEGER',
    path_snrs: 'TEXT',
    last_snr: 'REAL',
    tag: 'INTEGER',
  },
  meshcore_path_history: {
    node_id: 'INTEGER NOT NULL',
    path_hash: 'TEXT NOT NULL',
    hop_count: 'INTEGER NOT NULL',
    path_bytes: 'TEXT NOT NULL',
    was_flood_discovery: 'INTEGER DEFAULT 0',
    success_count: 'INTEGER DEFAULT 0',
    failure_count: 'INTEGER DEFAULT 0',
    trip_time_ms: 'INTEGER DEFAULT 0',
    route_weight: 'REAL DEFAULT 1.0',
    last_success_ts: 'INTEGER',
    created_at: 'INTEGER NOT NULL',
    updated_at: 'INTEGER NOT NULL',
  },
  reticulum_destinations: {
    display_name: 'TEXT',
    last_heard: 'INTEGER',
    favorited: 'INTEGER DEFAULT 0',
    is_contact: 'INTEGER DEFAULT 0',
    icon_name: 'TEXT',
    icon_color: 'TEXT',
    verified: 'INTEGER DEFAULT 0',
    verified_identity_hash: 'TEXT',
    verified_at: 'INTEGER',
  },
  chat_outbox: {
    priority: "TEXT NOT NULL DEFAULT 'normal'",
    identity_id: 'TEXT',
  },
  renderer_memory_samples: {
    js_heap_bytes: 'INTEGER',
    total_js_heap_bytes: 'INTEGER',
    dom_nodes: 'INTEGER',
    gauges_json: 'TEXT',
  },
  scheduled_broadcasts: {
    label: "TEXT NOT NULL DEFAULT ''",
    text: "TEXT NOT NULL DEFAULT ''",
    enabled: 'INTEGER NOT NULL DEFAULT 0',
    interval: "TEXT NOT NULL DEFAULT 'weekly'",
    time_of_day_min: 'INTEGER NOT NULL DEFAULT 540',
    weekday: 'INTEGER',
    day_of_month: 'INTEGER',
    anchor_ymd: 'TEXT',
    next_due_at: 'INTEGER',
    last_attempt_at: 'INTEGER',
    last_result_json: 'TEXT',
    targets_json: "TEXT NOT NULL DEFAULT '[]'",
    updated_at: 'INTEGER NOT NULL',
  },
};

function tableExists(db: NodeSqliteDB, name: string): boolean {
  const row = db
    .prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=? LIMIT 1`)
    .get(name);
  return row !== undefined;
}

function getColumnNames(db: NodeSqliteDB, table: string): Set<string> {
  if (!tableExists(db, table)) return new Set();
  const rows = db.prepare(`PRAGMA table_info("${table.replace(/"/g, '""')}")`).all<{
    name: string;
  }>();
  return new Set(rows.map((r) => r.name));
}

function meshcoreContactsNeedsIdentityPkRebuild(db: NodeSqliteDB): boolean {
  if (!tableExists(db, 'meshcore_contacts')) return false;
  const cols = db.prepareOnce(`PRAGMA table_info('meshcore_contacts')`).all<{
    name: string;
    pk: number;
  }>();
  const identityCol = cols.find((c) => c.name === 'identity_id');
  const nodeCol = cols.find((c) => c.name === 'node_id');
  if (!identityCol || !nodeCol) return false;
  return nodeCol.pk > 0 && identityCol.pk === 0;
}

/** v56: scope MeshCore contacts by identity (composite PK like MeshCom). */
function rebuildMeshcoreContactsIdentityPk(db: NodeSqliteDB): void {
  if (!meshcoreContactsNeedsIdentityPkRebuild(db)) return;
  const existing = getColumnNames(db, 'meshcore_contacts');
  const identityFrag = existing.has('identity_id') ? 'identity_id' : "'' AS identity_id";
  db.execScript(
    `CREATE TABLE meshcore_contacts_v56 (
        identity_id TEXT NOT NULL DEFAULT '',
        node_id INTEGER NOT NULL,
        public_key TEXT NOT NULL,
        adv_name TEXT,
        contact_type INTEGER DEFAULT 0,
        last_advert INTEGER,
        adv_lat REAL,
        adv_lon REAL,
        last_snr REAL,
        last_rssi REAL,
        favorited INTEGER DEFAULT 0,
        nickname TEXT,
        contact_flags INTEGER DEFAULT 0,
        last_rf_transport_scope INTEGER,
        last_rf_transport_return INTEGER,
        hops_away INTEGER,
        on_radio INTEGER DEFAULT 0,
        last_synced_from_radio TEXT,
        PRIMARY KEY (identity_id, node_id)
      );
      INSERT INTO meshcore_contacts_v56 (
        identity_id, node_id, public_key, adv_name, contact_type, last_advert, adv_lat, adv_lon,
        last_snr, last_rssi, favorited, nickname, contact_flags, last_rf_transport_scope,
        last_rf_transport_return, hops_away, on_radio, last_synced_from_radio
      )
      SELECT ${identityFrag}, node_id, public_key, adv_name, contact_type, last_advert, adv_lat, adv_lon,
        last_snr, last_rssi, favorited, nickname, contact_flags, last_rf_transport_scope,
        last_rf_transport_return, hops_away, on_radio, last_synced_from_radio
      FROM meshcore_contacts;
      DROP TABLE meshcore_contacts;
      ALTER TABLE meshcore_contacts_v56 RENAME TO meshcore_contacts;`,
  );
}

function ensureTablesOnly(db: NodeSqliteDB): void {
  db.execScript(CANONICAL_TABLES_DDL);
  // Sibling chunk — promote orphan `_new` before CREATE would add an empty main table.
  promoteOrDropOrphanScheduledBroadcastsNewViaSibling(db, tableExists);
  // Sibling chunk — create only (rebuild runs after ensureColumns).
  ensureScheduledBroadcastsTableViaSibling(db);
}

function ensureColumns(db: NodeSqliteDB): void {
  for (const [table, cols] of Object.entries(DESIRED_COLUMNS)) {
    if (!tableExists(db, table)) continue;
    const existing = getColumnNames(db, table);
    for (const [colName, frag] of Object.entries(cols)) {
      if (existing.has(colName)) continue;
      const qTable = `"${table.replace(/"/g, '""')}"`;
      const qCol = `"${colName.replace(/"/g, '""')}"`;
      db.prepare(`ALTER TABLE ${qTable} ADD COLUMN ${qCol} ${frag}`).run();
      existing.add(colName);
    }
  }
}

/** Index SQL lowercased with whitespace removed, or null when the index does not exist. */
function normalizedIndexSql(db: NodeSqliteDB, name: string): string | null {
  const row = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type='index' AND name=? LIMIT 1`)
    .get<{ sql: string | null }>(name);
  return row?.sql ? row.sql.toLowerCase().replace(/\s+/g, '') : null;
}

/**
 * Normalized start of an identity-keyed dedup index's column list (see
 * {@link MT_DEDUP_IDENTITY_KEY}). Builds before the profile split keyed on the packet alone.
 */
const IDENTITY_KEY_PREFIX = "(coalesce(nullif(identity_id,''),";

/**
 * Keep MeshCore natural keys scoped to a mesh profile and a recipient, including indexes
 * created by older builds.
 */
function ensureMeshcoreMessagesDedupIndex(db: NodeSqliteDB): void {
  // -1 is outside the uint32 recipient domain and makes NULL recipients deduplicate too.
  const recipientKey = 'coalesce(to_node,-1)';
  const current = ['idx_mc_msg_dedup', 'idx_mc_msg_dedup_null_sender'].every((name) => {
    const sql = normalizedIndexSql(db, name);
    return sql?.includes(recipientKey) === true && sql.includes(IDENTITY_KEY_PREFIX);
  });
  if (current) return;

  db.execScript('DROP INDEX IF EXISTS idx_mc_msg_dedup');
  db.execScript('DROP INDEX IF EXISTS idx_mc_msg_dedup_null_sender');
  if (tableExists(db, 'meshcore_messages')) {
    db.prepare(
      `DELETE FROM meshcore_messages
         WHERE id NOT IN (
           SELECT MIN(id) FROM meshcore_messages
           WHERE sender_id IS NOT NULL
           GROUP BY ${MC_DEDUP_IDENTITY_KEY}, sender_id, timestamp, channel_idx, payload, COALESCE(to_node, -1)
         )
         AND sender_id IS NOT NULL`,
    ).run();
    db.prepare(
      `DELETE FROM meshcore_messages
         WHERE sender_id IS NULL
         AND id NOT IN (
           SELECT MIN(id) FROM meshcore_messages
           WHERE sender_id IS NULL
           GROUP BY ${MC_DEDUP_IDENTITY_KEY}, timestamp, channel_idx, payload, COALESCE(to_node, -1)
         )`,
    ).run();
  }
  db.execScript(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_mc_msg_dedup ' +
      `ON meshcore_messages(${MC_DEDUP_IDENTITY_KEY}, sender_id, timestamp, channel_idx, payload, COALESCE(to_node, -1)) ` +
      'WHERE sender_id IS NOT NULL',
  );
  db.execScript(
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_mc_msg_dedup_null_sender ' +
      `ON meshcore_messages(${MC_DEDUP_IDENTITY_KEY}, timestamp, channel_idx, payload, COALESCE(to_node, -1)) ` +
      'WHERE sender_id IS NULL',
  );
}

/**
 * Remove duplicate messages before packet-level dedup index (historical migration v12), and
 * rebuild an index from before the mesh-profile key. Idempotent once the identity-keyed index
 * exists.
 */
function ensureMessagesPacketDedup(db: NodeSqliteDB): void {
  if (normalizedIndexSql(db, 'idx_msg_packet_dedup')?.includes(IDENTITY_KEY_PREFIX)) return;
  if (!tableExists(db, 'messages')) return;

  db.execScript('DROP INDEX IF EXISTS idx_msg_packet_dedup');
  db.prepare(
    `DELETE FROM messages
         WHERE id NOT IN (
           SELECT MIN(id) FROM messages
           GROUP BY ${MT_DEDUP_IDENTITY_KEY}, sender_id, packet_id
           HAVING packet_id IS NOT NULL
         )
         AND packet_id IS NOT NULL`,
  ).run();

  db.execScript(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_msg_packet_dedup
           ON messages(${MT_DEDUP_IDENTITY_KEY}, sender_id, packet_id)
           WHERE packet_id IS NOT NULL`,
  );
}

/**
 * Remove duplicate reaction rows before idx_reaction_dedup (historical migration v4), and
 * rebuild an index from before the mesh-profile key.
 * Same failure mode as packet dedup: CREATE UNIQUE INDEX fails if duplicates exist.
 * Idempotent once the identity-keyed index exists.
 */
function ensureMessagesReactionDedup(db: NodeSqliteDB): void {
  if (normalizedIndexSql(db, 'idx_reaction_dedup')?.includes(IDENTITY_KEY_PREFIX)) return;
  if (!tableExists(db, 'messages')) return;

  db.execScript('DROP INDEX IF EXISTS idx_reaction_dedup');
  db.prepare(
    `DELETE FROM messages
         WHERE id NOT IN (
           SELECT MIN(id) FROM messages
           WHERE emoji IS NOT NULL AND reply_id IS NOT NULL
           GROUP BY ${MT_DEDUP_IDENTITY_KEY}, sender_id, reply_id, emoji
         )
         AND emoji IS NOT NULL AND reply_id IS NOT NULL`,
  ).run();

  db.execScript(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_reaction_dedup
        ON messages(${MT_DEDUP_IDENTITY_KEY}, sender_id, reply_id, emoji)
        WHERE emoji IS NOT NULL AND reply_id IS NOT NULL`,
  );
}

/** Rename meshcore_contact_groups → contact_groups and copy rows (historical migration v20). */
function migrateLegacyContactGroups(db: NodeSqliteDB): void {
  const hasLegacy = db
    .prepare(
      `SELECT 1 FROM sqlite_master WHERE type='table' AND name='meshcore_contact_groups' LIMIT 1`,
    )
    .get();
  const hasNew = db
    .prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='contact_groups' LIMIT 1`)
    .get();

  if (hasLegacy) {
    if (!hasNew) {
      db.prepare(
        `CREATE TABLE contact_groups (
                 group_id      INTEGER PRIMARY KEY AUTOINCREMENT,
                 self_node_id  INTEGER NOT NULL,
                 name          TEXT    NOT NULL
               )`,
      ).run();
      db.prepare(
        `CREATE TABLE contact_group_members (
                 group_id         INTEGER NOT NULL
                   REFERENCES contact_groups(group_id) ON DELETE CASCADE,
                 contact_node_id  INTEGER NOT NULL,
                 PRIMARY KEY (group_id, contact_node_id)
               )`,
      ).run();
    } else {
      db.prepare('DELETE FROM contact_group_members').run();
      db.prepare('DELETE FROM contact_groups').run();
    }
    db.prepare('INSERT INTO contact_groups SELECT * FROM meshcore_contact_groups').run();
    db.prepare(
      'INSERT INTO contact_group_members SELECT * FROM meshcore_contact_group_members',
    ).run();
    db.prepare('DROP TABLE IF EXISTS meshcore_contact_group_members').run();
    db.prepare('DROP TABLE IF EXISTS meshcore_contact_groups').run();
    db.prepare(
      'CREATE INDEX IF NOT EXISTS idx_contact_groups_self ON contact_groups(self_node_id)',
    ).run();
  } else if (!hasNew) {
    db.prepare(
      `CREATE TABLE IF NOT EXISTS contact_groups (
               group_id      INTEGER PRIMARY KEY AUTOINCREMENT,
               self_node_id  INTEGER NOT NULL,
               name          TEXT    NOT NULL
             )`,
    ).run();
    db.prepare(
      `CREATE TABLE IF NOT EXISTS contact_group_members (
               group_id         INTEGER NOT NULL
                 REFERENCES contact_groups(group_id) ON DELETE CASCADE,
               contact_node_id  INTEGER NOT NULL,
               PRIMARY KEY (group_id, contact_node_id)
             )`,
    ).run();
    db.prepare(
      'CREATE INDEX IF NOT EXISTS idx_contact_groups_self ON contact_groups(self_node_id)',
    ).run();
  }
}

/** Add autoincrement id to meshcore_trace_history when legacy table lacked it (historical migration v24). */
function rebuildMeshcoreTraceHistoryIfNeeded(db: NodeSqliteDB): void {
  if (!tableExists(db, 'meshcore_trace_history')) return;
  const cols = getColumnNames(db, 'meshcore_trace_history');
  if (cols.has('id')) return;

  db.execScript(`
            CREATE TABLE meshcore_trace_history_new (
              id         INTEGER PRIMARY KEY AUTOINCREMENT,
              node_id    INTEGER NOT NULL,
              timestamp  INTEGER NOT NULL,
              path_len   INTEGER,
              path_snrs  TEXT,
              last_snr   REAL,
              tag        INTEGER
            );
            INSERT INTO meshcore_trace_history_new (node_id, timestamp, path_len, path_snrs, last_snr, tag)
              SELECT node_id, timestamp, path_len, path_snrs, last_snr, tag FROM meshcore_trace_history;
            DROP TABLE meshcore_trace_history;
            ALTER TABLE meshcore_trace_history_new RENAME TO meshcore_trace_history;
            CREATE INDEX IF NOT EXISTS idx_meshcore_trace_history_node_id ON meshcore_trace_history(node_id);
          `);
}

const MESHCORE_LAST_ADVERT_MIN_PLAUSIBLE_SEC = 1_000_000_000;
const MESHTASTIC_STALE_SENDING_MS = 24 * 3_600_000;

/**
 * Convert legacy millisecond `nodes.last_heard` values to Unix seconds (schema v36).
 * Idempotent — safe on every startup.
 */
function repairNodesLastHeardUnits(db: NodeSqliteDB): void {
  if (!tableExists(db, 'nodes')) return;
  db.prepare(
    `UPDATE nodes SET last_heard = CAST(last_heard / 1000 AS INTEGER)
     WHERE last_heard >= ?`,
  ).run(LAST_HEARD_MS_THRESHOLD);
}

/**
 * Delete orphan optimistic `sending` rows when an acked twin exists; promote aged lone sends to failed.
 * Skips the expensive self-join when no `sending` rows exist.
 */
function repairMeshtasticOrphanSendingMessages(db: NodeSqliteDB): void {
  if (!tableExists(db, 'messages')) return;

  const hasSending = db.prepare(`SELECT 1 FROM messages WHERE status = 'sending' LIMIT 1`).get();
  if (hasSending === undefined) return;

  db.prepare(
    `DELETE FROM messages
     WHERE status = 'sending'
       AND id IN (
         SELECT s.id FROM messages s
         INNER JOIN messages a ON s.id != a.id
           AND ${MT_DEDUP_IDENTITY_KEY.replaceAll('identity_id', 's.identity_id')} = ${MT_DEDUP_IDENTITY_KEY.replaceAll('identity_id', 'a.identity_id')}
           AND s.sender_id = a.sender_id
           AND s.channel = a.channel
           AND s.to_node IS a.to_node
           AND s.payload = a.payload
           AND a.status != 'sending'
           AND ABS(a.timestamp - s.timestamp) <= ?
       )`,
  ).run(MESHTASTIC_ORPHAN_SENDING_WINDOW_MS);

  const staleCutoff = Date.now() - MESHTASTIC_STALE_SENDING_MS;
  db.prepare(
    `UPDATE messages SET status = 'failed'
     WHERE status = 'sending' AND timestamp < ?`,
  ).run(staleCutoff);
}

/**
 * Delete orphan optimistic MeshCore `sending` rows when an acked/failed twin exists; promote stale
 * room posts to acked; fail aged lone sends (mirrors Meshtastic repair + hydration threshold).
 * Skips the expensive self-join when no `sending` rows exist.
 */
function repairMeshcoreOrphanSendingMessages(db: NodeSqliteDB): void {
  if (!tableExists(db, 'meshcore_messages')) return;

  const hasSending = db
    .prepare(`SELECT 1 FROM meshcore_messages WHERE status = 'sending' LIMIT 1`)
    .get();
  if (hasSending === undefined) return;

  db.prepare(
    `DELETE FROM meshcore_messages
     WHERE status = 'sending'
       AND id IN (
         SELECT s.id FROM meshcore_messages s
         INNER JOIN meshcore_messages a ON s.id != a.id
           AND ${MC_DEDUP_IDENTITY_KEY.replaceAll('identity_id', 's.identity_id')} = ${MC_DEDUP_IDENTITY_KEY.replaceAll('identity_id', 'a.identity_id')}
           AND s.sender_id = a.sender_id
           AND s.channel_idx = a.channel_idx
           AND s.to_node IS a.to_node
           AND s.payload = a.payload
           AND a.status != 'sending'
           AND ABS(a.timestamp - s.timestamp) <= ?
       )`,
  ).run(MESHTASTIC_ORPHAN_SENDING_WINDOW_MS);

  const staleRoomCutoff = Date.now() - MESHCORE_ROOM_STALE_SENDING_MS;
  db.prepare(
    `UPDATE meshcore_messages SET status = 'acked'
     WHERE status = 'sending'
       AND (channel_idx = ? OR room_server_id IS NOT NULL)
       AND timestamp < ?`,
  ).run(MESHCORE_ROOM_MESSAGE_CHANNEL, staleRoomCutoff);

  const staleCutoff = Date.now() - MESHTASTIC_STALE_SENDING_MS;
  db.prepare(
    `UPDATE meshcore_messages SET status = 'failed'
     WHERE status = 'sending' AND timestamp < ?`,
  ).run(staleCutoff);
}

/** Default inbound Meshtastic rows that bypassed column default via explicit NULL insert. */
function repairMeshtasticInboundNullStatus(db: NodeSqliteDB): void {
  if (!tableExists(db, 'messages')) return;
  db.prepare(
    `UPDATE messages SET status = 'acked'
     WHERE status IS NULL`,
  ).run();
}

/** Remove MeshCore contact rows incorrectly persisted in the Meshtastic `nodes` table. */
function purgeMeshcoreRowsFromMeshtasticNodesTable(db: NodeSqliteDB): void {
  if (!tableExists(db, 'nodes')) return;
  const placeholders = MESHCORE_CONTACT_HW_LABELS.map(() => '?').join(', ');
  db.prepare(`DELETE FROM nodes WHERE hw_model IN (${placeholders})`).run(
    ...MESHCORE_CONTACT_HW_LABELS,
  );
}

/**
 * Repair repeater uptime stored as last_advert, invalid GPS, and orphan hop rows (schema v35).
 * Idempotent — safe on every startup.
 */
function repairMeshcoreContactDataQuality(db: NodeSqliteDB): void {
  if (!tableExists(db, 'meshcore_contacts')) return;

  const nowSec = Math.floor(Date.now() / 1000);
  const maxFutureSec = nowSec + MESHCORE_LAST_ADVERT_MAX_FUTURE_SKEW_SEC;
  db.prepare(
    `UPDATE meshcore_contacts SET last_advert = ?
     WHERE last_advert IS NOT NULL AND last_advert > ?`,
  ).run(nowSec, maxFutureSec);

  if (tableExists(db, 'meshcore_hop_history')) {
    db.prepare(
      `UPDATE meshcore_contacts
         SET last_advert = (
           SELECT CAST(h.timestamp / 1000 AS INTEGER)
           FROM meshcore_hop_history h
           WHERE h.node_id = meshcore_contacts.node_id
             AND h.timestamp >= 1000000000000
         )
       WHERE last_advert IS NOT NULL
         AND last_advert < ?
         AND EXISTS (
           SELECT 1 FROM meshcore_hop_history h
           WHERE h.node_id = meshcore_contacts.node_id
             AND h.timestamp >= 1000000000000
         )`,
    ).run(MESHCORE_LAST_ADVERT_MIN_PLAUSIBLE_SEC);

    db.prepare(
      `DELETE FROM meshcore_hop_history
       WHERE node_id NOT IN (SELECT node_id FROM meshcore_contacts)`,
    ).run();
  }

  db.prepare(
    `UPDATE meshcore_contacts
     SET last_advert = NULL
     WHERE last_advert IS NOT NULL AND last_advert < ?`,
  ).run(MESHCORE_LAST_ADVERT_MIN_PLAUSIBLE_SEC);

  db.prepare(
    `UPDATE meshcore_contacts SET adv_lat = NULL WHERE adv_lat IS NOT NULL AND (adv_lat < -90 OR adv_lat > 90)`,
  ).run();
  db.prepare(
    `UPDATE meshcore_contacts SET adv_lon = NULL WHERE adv_lon IS NOT NULL AND (adv_lon < -180 OR adv_lon > 180)`,
  ).run();
}

/**
 * v52: one-time repair of duplicate RF direct messages (same sender, recipient, and
 * payload within 120s). #1117 stores real DMs at channel_idx = -1, so repeating this
 * on every launch deletes legitimate identical DMs. Run only while user_version < 52.
 */
function dedupeMeshcoreRfDirectMessagesOnce(db: NodeSqliteDB): void {
  if (!tableExists(db, 'meshcore_messages')) return;
  db.prepare(
    `DELETE FROM meshcore_messages
     WHERE id IN (
       SELECT m2.id FROM meshcore_messages m1
       INNER JOIN meshcore_messages m2 ON m1.id < m2.id
         AND m1.channel_idx = -1 AND m2.channel_idx = -1
         AND m1.received_via = 'rf' AND m2.received_via = 'rf'
         AND m1.sender_id IS NOT NULL AND m1.sender_id = m2.sender_id
         AND COALESCE(m1.to_node, -1) = COALESCE(m2.to_node, -1)
         AND m1.payload = m2.payload
         AND ABS(m2.timestamp - m1.timestamp) <= 120000
     )`,
  ).run();
}

function ensureIndexes(db: NodeSqliteDB): void {
  for (const ddl of INDEX_DDLS) {
    db.execScript(ddl);
  }
  if (tableExists(db, 'node_environment_telemetry')) {
    const cols = db.prepareOnce(`PRAGMA index_info('idx_node_env_telemetry_node_time')`).all<{
      name: string;
    }>();
    if (!cols.some((c) => c.name === 'identity_id')) {
      db.execScript(
        `DROP INDEX IF EXISTS idx_node_env_telemetry_node_time;
         CREATE INDEX IF NOT EXISTS idx_node_env_telemetry_node_time
         ON node_environment_telemetry(protocol, identity_id, node_id, recorded_at)`,
      );
    }
  }
}

function seedAppSettings(db: NodeSqliteDB): void {
  const seed = db.prepare('INSERT OR IGNORE INTO app_settings(key, value) VALUES (?, ?)');
  seed.run('meshtasticMessageRetentionEnabled', '1');
  seed.run('meshtasticMessageRetentionCount', '4000');
  seed.run('meshcoreMessageRetentionEnabled', '1');
  seed.run('meshcoreMessageRetentionCount', '4000');
  seed.run('meshcomMessageRetentionEnabled', '1');
  seed.run('meshcomMessageRetentionCount', '4000');
  seed.run('reticulumMessageRetentionEnabled', '1');
  seed.run('reticulumMessageRetentionCount', '4000');
  seed.run('rrcMessageRetentionEnabled', '1');
  seed.run('rrcMessageRetentionCount', '10000');
}

/**
 * Collapse case-variant reticulum_destinations rows onto a single lowercase 32-hex PK.
 * Fast-path: skip full table load when every hash is already lowercase.
 */
function repairReticulumDestinationHashCasing(db: NodeSqliteDB): void {
  if (!tableExists(db, 'reticulum_destinations')) return;
  const needsRepair = db
    .prepare(
      `SELECT 1 FROM reticulum_destinations
       WHERE destination_hash != lower(destination_hash) LIMIT 1`,
    )
    .get();
  if (needsRepair === undefined) return;

  const rows = db
    .prepare(
      `SELECT destination_hash, display_name, last_heard, favorited, is_contact, icon_name, icon_color,
              verified, verified_identity_hash, verified_at
       FROM reticulum_destinations`,
    )
    .all<{
      destination_hash: string;
      display_name: string | null;
      last_heard: number | null;
      favorited: number | null;
      is_contact: number | null;
      icon_name: string | null;
      icon_color: string | null;
      verified: number | null;
      verified_identity_hash: string | null;
      verified_at: number | null;
    }>();

  type DestRow = (typeof rows)[number];
  const groups = new Map<string, DestRow[]>();
  for (const row of rows) {
    const raw = typeof row.destination_hash === 'string' ? row.destination_hash.trim() : '';
    if (!/^[0-9a-fA-F]{32}$/.test(raw)) continue;
    const key = raw.toLowerCase();
    const list = groups.get(key);
    if (list) list.push(row);
    else groups.set(key, [row]);
  }

  const del = db.prepare('DELETE FROM reticulum_destinations WHERE destination_hash = ?');
  const upsert = db.prepare(
    `INSERT INTO reticulum_destinations
       (destination_hash, display_name, last_heard, favorited, is_contact, icon_name, icon_color,
        verified, verified_identity_hash, verified_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(destination_hash) DO UPDATE SET
       display_name = COALESCE(excluded.display_name, reticulum_destinations.display_name),
       last_heard = CASE
         WHEN excluded.last_heard IS NOT NULL
           AND (reticulum_destinations.last_heard IS NULL
             OR excluded.last_heard > reticulum_destinations.last_heard)
         THEN excluded.last_heard
         ELSE reticulum_destinations.last_heard
       END,
       favorited = CASE
         WHEN excluded.favorited = 1 OR reticulum_destinations.favorited = 1 THEN 1
         ELSE 0
       END,
       is_contact = CASE
         WHEN excluded.is_contact = 1 OR reticulum_destinations.is_contact = 1 THEN 1
         ELSE 0
       END,
       icon_name = COALESCE(excluded.icon_name, reticulum_destinations.icon_name),
       icon_color = COALESCE(excluded.icon_color, reticulum_destinations.icon_color),
       verified = CASE
         WHEN excluded.verified = 1 OR reticulum_destinations.verified = 1 THEN 1
         ELSE 0
       END,
       verified_identity_hash = CASE
         WHEN excluded.verified = 1 AND excluded.verified_identity_hash IS NOT NULL
           AND (reticulum_destinations.verified != 1
             OR reticulum_destinations.verified_identity_hash IS NULL
             OR (excluded.verified_at IS NOT NULL
               AND (reticulum_destinations.verified_at IS NULL
                 OR excluded.verified_at >= reticulum_destinations.verified_at)))
         THEN excluded.verified_identity_hash
         ELSE COALESCE(reticulum_destinations.verified_identity_hash, excluded.verified_identity_hash)
       END,
       verified_at = CASE
         WHEN excluded.verified_at IS NOT NULL
           AND (reticulum_destinations.verified_at IS NULL
             OR excluded.verified_at > reticulum_destinations.verified_at)
         THEN excluded.verified_at
         ELSE reticulum_destinations.verified_at
       END`,
  );

  for (const [canonical, group] of groups) {
    const needsRewrite = group.length > 1 || group.some((r) => r.destination_hash !== canonical);
    if (!needsRewrite) continue;

    let displayName: string | null = null;
    let lastHeard: number | null = null;
    let favorited = 0;
    let isContact = 0;
    let iconName: string | null = null;
    let iconColor: string | null = null;
    let verified = 0;
    let verifiedIdentityHash: string | null = null;
    let verifiedAt: number | null = null;
    for (const r of group) {
      const name = r.display_name;
      if (displayName == null && name?.trim()) {
        displayName = name;
      }
      const heard = r.last_heard;
      if (heard != null && Number.isFinite(heard) && (lastHeard == null || heard > lastHeard)) {
        lastHeard = Math.trunc(heard);
      }
      if (r.favorited === 1) favorited = 1;
      if (r.is_contact === 1) isContact = 1;
      if (iconName == null && r.icon_name != null) iconName = r.icon_name;
      if (iconColor == null && r.icon_color != null) iconColor = r.icon_color;
      const vAt =
        r.verified_at != null && Number.isFinite(r.verified_at) ? Math.trunc(r.verified_at) : null;
      if (r.verified === 1) {
        const newerVerified =
          verified !== 1 ||
          (vAt != null && (verifiedAt == null || vAt >= verifiedAt)) ||
          (verifiedIdentityHash == null && r.verified_identity_hash != null);
        verified = 1;
        if (newerVerified && r.verified_identity_hash != null) {
          verifiedIdentityHash = r.verified_identity_hash;
        }
        if (vAt != null && (verifiedAt == null || vAt > verifiedAt)) {
          verifiedAt = vAt;
        }
      } else if (verified === 0) {
        if (verifiedIdentityHash == null && r.verified_identity_hash != null) {
          verifiedIdentityHash = r.verified_identity_hash;
        }
        if (vAt != null && (verifiedAt == null || vAt > verifiedAt)) {
          verifiedAt = vAt;
        }
      }
    }

    for (const r of group) {
      if (r.destination_hash !== canonical) del.run(r.destination_hash);
    }
    upsert.run(
      canonical,
      displayName,
      lastHeard,
      favorited,
      isContact,
      iconName,
      iconColor,
      verified,
      verifiedIdentityHash,
      verifiedAt,
    );
  }
}

/**
 * v48: prior auto-contacts used last_heard as membership. Promote those rows to
 * explicit is_contact so they stay on Contacts after History/Contacts split.
 * Only run when upgrading from schema versions below 48 (not on every startup).
 */
function backfillReticulumIsContactFromLastHeard(db: NodeSqliteDB): void {
  if (!tableExists(db, 'reticulum_destinations')) return;
  if (!getColumnNames(db, 'reticulum_destinations').has('is_contact')) return;
  db.prepare(
    `UPDATE reticulum_destinations
     SET is_contact = 1
     WHERE last_heard IS NOT NULL
       AND (is_contact IS NULL OR is_contact = 0)`,
  ).run();
}

/**
 * Remove duplicate MeshCom rows before idx_meshcom_msg_id (partial UNIQUE on identity_id, msg_id).
 * Idempotent when the index already exists.
 */
function ensureMeshcomMessagesDedup(db: NodeSqliteDB): void {
  const idx = db
    .prepare(`SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_meshcom_msg_id' LIMIT 1`)
    .get();
  if (idx !== undefined) return;
  if (!tableExists(db, 'meshcom_messages')) return;

  db.prepare(
    `DELETE FROM meshcom_messages
         WHERE id NOT IN (
           SELECT MIN(id) FROM meshcom_messages
           WHERE msg_id IS NOT NULL
           GROUP BY identity_id, msg_id
         )
         AND msg_id IS NOT NULL`,
  ).run();

  db.execScript(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_meshcom_msg_id
           ON meshcom_messages(identity_id, msg_id)
           WHERE msg_id IS NOT NULL`,
  );
}

function structuralUpgrades(db: NodeSqliteDB): void {
  ensureMessagesPacketDedup(db);
  ensureMessagesReactionDedup(db);
  ensureMeshcoreMessagesDedupIndex(db);
  ensureMeshcomMessagesDedup(db);
  migrateLegacyContactGroups(db);
  rebuildMeshcoreTraceHistoryIfNeeded(db);
  repairNodesLastHeardUnits(db);
  repairMeshcoreContactDataQuality(db);
  repairMeshtasticOrphanSendingMessages(db);
  repairMeshcoreOrphanSendingMessages(db);
  repairMeshtasticInboundNullStatus(db);
  purgeMeshcoreRowsFromMeshtasticNodesTable(db);
  repairReticulumDestinationHashCasing(db);
  ensureMessageFtsTables(db);
}

/**
 * Apply declarative schema sync + structural upgrades, then bump user_version when behind.
 * Safe to call on every startup (idempotent).
 */
export function runSchemaUpgrade(db: NodeSqliteDB): void {
  const cur = db.pragma('user_version', { simple: true }) as number;
  if (cur > CURRENT_SCHEMA_VERSION) {
    throw new DatabaseSchemaTooNewError(cur, CURRENT_SCHEMA_VERSION);
  }

  try {
    ensureTablesOnly(db);
    ensureColumns(db);
    rebuildMeshcoreContactsIdentityPk(db);
    if (cur < 56) {
      backfillV56MtMcOfflineIdentityIds(db);
    }
    // Sibling chunk — strip legacy interval CHECK after columns exist for the table copy.
    rebuildScheduledBroadcastsIntervalCheckViaSibling(db, tableExists);
    // One-time: legacy last_heard-only rows were Contacts before the History split.
    if (cur < 48) {
      backfillReticulumIsContactFromLastHeard(db);
    }
    // One-time: RF DM duplicate sweep. Later identical DMs are real traffic after #1117.
    if (cur < 52) {
      dedupeMeshcoreRfDirectMessagesOnce(db);
    }
    structuralUpgrades(db);
    ensureIndexes(db);
    seedAppSettings(db);

    const versionAfterSync = db.pragma('user_version', { simple: true }) as number;
    if (versionAfterSync < CURRENT_SCHEMA_VERSION) {
      db.pragma(`user_version = ${CURRENT_SCHEMA_VERSION}`);
    }
  } catch (e) {
    if (isDatabaseSchemaTooNewError(e)) throw e;
    console.error(
      'mcL0024 [db] runSchemaUpgrade failed',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    throw new Error(`runSchemaUpgrade failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}
