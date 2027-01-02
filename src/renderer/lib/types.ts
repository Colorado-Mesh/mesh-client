import type { MeshBeaconMessageMeta } from '@/shared/meshBeaconMessage';
import {
  isMeshProtocol,
  type MeshProtocol,
  REGISTERED_MESH_PROTOCOLS,
} from '@/shared/meshProtocol';
import type { MeshtasticLoraConfig } from '@/shared/meshtasticUrlEncoder';
import type { ReticulumCachedAttachment } from '@/shared/reticulumCachedAttachment';
import type { ReticulumDeliveryMethod } from '@/shared/reticulumDeliveryMethod';

import type {
  MeshtasticAckProofStatus,
  MeshtasticSfppPhase,
} from './meshtastic/meshtasticAckProof';

export type { MeshProtocol };
export { isMeshProtocol, REGISTERED_MESH_PROTOCOLS };

export type ConnectionType = 'ble' | 'serial' | 'http' | 'tcp' | 'udp' | 'netconsole';

export type ConnectionStatus =
  'disconnected' | 'connecting' | 'connected' | 'configured' | 'stale' | 'reconnecting';

/** All transports the ConnectionDriver can manage. Superset of `ConnectionType`. */
export type TransportType = 'ble' | 'serial' | 'http' | 'tcp' | 'udp' | 'mqtt' | 'netconsole';

export type TransportStatus =
  'connecting' | 'connected' | 'disconnected' | 'reconnecting' | 'stale';

/** Transport-specific connect parameters. Open union — additional protocols add their own variants. */
export type TransportParams =
  | { type: 'ble'; peripheralId?: string }
  | {
      type: 'serial';
      portSignature?: string;
      /**
       * When false, Web Serial auto-reconnect must not call `requestPort()` (needs a user
       * gesture). MeshCom serial auto-connect / reconnect sets this; manual Connect omits it.
       */
      allowPortPicker?: boolean;
      /** The app opens a lost link again by itself, so it leaves a port that was taken since. */
      reopen?: boolean;
      /** The second try of a connect whose port has not opened. See `withExclusiveSerialPortClaim`. */
      retry?: boolean;
    }
  | { type: 'http'; host: string }
  | { type: 'tcp'; host: string }
  | { type: 'udp'; host: string }
  | { type: 'netconsole'; host: string }
  | { type: 'mqtt'; broker: string; topic?: string; pubkey?: string };

export interface TransportRef {
  /** Opaque id assigned by ConnectionDriver for this transport instance. */
  transportId: string;
  type: TransportType;
  status: TransportStatus;
  params: TransportParams;
  /** Last raw event timestamp; watchdog reads this. */
  lastDataReceivedAt?: number;
}

export type IdentityId = string;

export type AnomalyType =
  'hop_goblin' | 'bad_route' | 'route_flapping' | 'impossible_hop' | 'noisy_node' | 'weak_link';

/** How confident the detector is: proven uses distance/stats; heuristic is SNR/hops pattern only. */
export type AnomalyConfidence = 'proven' | 'heuristic';

/** Optional i18n template for UI; English `description` / `cause` kept for search and persistence fallback. */
export interface DiagnosticTextI18n {
  key: string;
  /** Kilometer variant when the user's distance unit is km. */
  keyKm?: string;
  params?: Record<string, string | number>;
}

export interface NodeAnomaly {
  nodeId: number;
  type: AnomalyType;
  severity: 'error' | 'warning' | 'info';
  description: string;
  detectedAt: number;
  snr?: number;
  hopsAway?: number;
  /** Set when severity is based on pattern only (e.g. no GPS distance). Drives UI copy without string matching. */
  confidence?: AnomalyConfidence;
  descriptionI18n?: DiagnosticTextI18n;
}

/** Routing anomaly as a table row (one per node from RoutingDiagnosticEngine). */
export interface RoutingDiagnosticRow {
  kind: 'routing';
  id: string;
  nodeId: number;
  type: AnomalyType;
  severity: 'error' | 'warning' | 'info';
  description: string;
  detectedAt: number;
  snr?: number;
  hopsAway?: number;
  confidence?: AnomalyConfidence;
  descriptionI18n?: DiagnosticTextI18n;
}

/** RF finding as a table row (multiple per node from RFDiagnosticEngine). */
export interface RfDiagnosticRow {
  kind: 'rf';
  id: string;
  /** Node that owns this diagnostic (usually the connected home radio). */
  nodeId: number;
  condition: string;
  cause: string;
  severity: 'error' | 'warning' | 'info';
  detectedAt: number;
  isLastHop?: boolean;
  causeI18n?: DiagnosticTextI18n;
  /** Foreign transmitter when this row is cross-protocol / Foreign LoRa (not `nodeId`). */
  foreignSenderId?: number;
  /** Reticulum interface audit: target row in Connection panel. */
  reticulumInterfaceId?: string;
  /** Reticulum in-app repair action key. */
  reticulumRepairKind?:
    | 'repair_config'
    | 'disable'
    | 'apply_preset'
    | 'edit'
    | 'restart_stack'
    | 'add_auto'
    | 'disable_share_instance'
    | 'open_interfaces';
}

export type DiagnosticRow = RoutingDiagnosticRow | RfDiagnosticRow;

function routingRowId(nodeId: number): string {
  return `routing:${nodeId}`;
}

export function rfRowId(nodeId: number, condition: string): string {
  const slug = condition.replace(/[/\s]+/g, '_').toLowerCase();
  return `rf:${nodeId}:${slug}`;
}

export function nodeAnomalyToRoutingRow(a: NodeAnomaly): RoutingDiagnosticRow {
  return {
    kind: 'routing',
    id: routingRowId(a.nodeId),
    nodeId: a.nodeId,
    type: a.type,
    severity: a.severity,
    description: a.description,
    detectedAt: a.detectedAt,
    ...(a.snr !== undefined ? { snr: a.snr } : {}),
    ...(a.hopsAway !== undefined ? { hopsAway: a.hopsAway } : {}),
    ...(a.confidence !== undefined ? { confidence: a.confidence } : {}),
    ...(a.descriptionI18n !== undefined ? { descriptionI18n: a.descriptionI18n } : {}),
  };
}

export function routingRowToNodeAnomaly(r: RoutingDiagnosticRow): NodeAnomaly {
  return {
    nodeId: r.nodeId,
    type: r.type,
    severity: r.severity,
    description: r.description,
    detectedAt: r.detectedAt,
    ...(r.snr !== undefined ? { snr: r.snr } : {}),
    ...(r.hopsAway !== undefined ? { hopsAway: r.hopsAway } : {}),
    ...(r.confidence !== undefined ? { confidence: r.confidence } : {}),
    ...(r.descriptionI18n !== undefined ? { descriptionI18n: r.descriptionI18n } : {}),
  };
}

export interface HopHistoryPoint {
  t: number; // timestamp ms
  h: number; // hops_away value
}

export interface PositionPoint {
  t: number; // Unix ms timestamp
  lat: number;
  lon: number;
}

export interface MeshNode {
  node_id: number;
  long_name: string;
  short_name: string;
  hw_model: string;
  snr: number;
  rssi?: number;
  battery: number;
  last_heard: number;
  latitude: number | null;
  longitude: number | null;
  role?: number;
  hops_away?: number;
  via_mqtt?: boolean | number;
  voltage?: number;
  channel_utilization?: number;
  air_util_tx?: number;
  altitude?: number;
  favorited?: boolean;
  /** Reticulum LXMF destination hash (canonical address for send). */
  reticulum_destination_hash?: string;
  on_radio?: boolean;
  // MeshCore routing info
  hops?: number;
  path?: number[];
  // MQTT source tracking
  heard_via_mqtt_only?: boolean; // session-only: true if never heard via RF this session
  heard_via_mqtt?: boolean; // session-only: true if any MQTT update was received this session
  source?: 'rf' | 'mqtt'; // persistent: written to DB
  lastPositionWarning?: string; // set when bad GPS data received; cleared on valid update
  // LocalStats telemetry (connected node only, from localStats variant)
  num_packets_rx_bad?: number;
  num_rx_dupe?: number;
  num_packets_rx?: number;
  num_packets_tx?: number;
  /**
   * Last reported receiver noise floor (dBm) for this node's radio. Meshtastic LocalStats
   * `noise_floor`; MeshCore keeps its value in `meshcore_local_stats`. Session-only — never
   * persisted to SQLite (no `nodes` column; see `src/main/nodeUpsert.ts`).
   */
  noise_floor?: number;
  /**
   * Stable observation identity for {@link noise_floor} (Meshtastic telemetry `timestamp`).
   * Session-only; used so RF history records one sample per report, not per remount.
   */
  noise_floor_observed_at?: number;
  // MeshCore local stats (connected node only, from getStats*())
  meshcore_local_stats?: MeshCoreLocalStats;
  // Environmental sensor data (session-only, last received reading)
  env_temperature?: number;
  env_mcu_temperature?: number;
  env_humidity?: number;
  env_pressure?: number;
  env_iaq?: number;
  env_gas_resistance?: number;
  env_lux?: number;
  env_uv_index?: number;
  env_wind_speed?: number;
  env_wind_direction?: number;
  env_wind_gust?: number;
  env_wind_lull?: number;
  env_weight?: number;
  env_rainfall_1h?: number;
  env_rainfall_24h?: number;
  env_lightning_strike_count_1h?: number;
  env_lightning_distance_km?: number;
  env_pm10?: number;
  env_pm25?: number;
  env_pm40?: number;
  env_pm100?: number;
  env_co2?: number;
  env_pm_temperature?: number;
  env_pm_humidity?: number;
  env_voc_idx?: number;
  env_nox_idx?: number;
  // Neighbor info from MQTT (session-only)
  neighbors?: MeshNeighbor[];
  // PaxCounter from MQTT (combined wifi + ble count)
  pax_count?: number;
  // Detection sensor text alert from MQTT
  detection_text?: string;
  /** Meshtastic PKC public key from NodeInfo/User when available */
  public_key_hex?: string;
  /** `NodeInfo.is_key_manually_verified`: operator-confirmed public key */
  key_manually_verified?: boolean;
  /** `NodeInfo.has_xeddsa_signed`: radio has verified an XEdDSA signature from this node */
  has_xeddsa_signed?: boolean;
  /** MeshCom: firmware string from EXTUDP / HELLO when heard on-air (session). */
  firmware_version?: string;
}

export type RemoteAdminStatus = 'idle' | 'loading' | 'ready' | 'error';

export type RemoteConfigChannelsTailStatus = 'idle' | 'loading' | 'ready' | 'partial';

export interface ConfigTargetContext {
  mode: 'local' | 'remote';
  nodeNum: number | null;
  isReady: boolean;
  isLoading: boolean;
  error?: string;
  onRefresh?: () => Promise<void>;
}

export interface MeshtasticRemoteConfigSnapshot {
  metadata?: unknown;
  /** Set when LoRa getConfig failed but the rest of the snapshot was fetched. */
  loraConfigFetchFailed?: boolean;
  /** i18n key under remoteAdmin.errors.* when LoRa fetch failed partially. */
  loraConfigFetchError?: string;
  /** Set when one or more channel getChannel requests failed during snapshot fetch. */
  channelConfigFetchFailed?: boolean;
  /** Channel indices that failed during snapshot fetch (0 = primary). */
  failedChannelIndices?: number[];
  /** True when primary channel (index 0) could not be loaded. */
  primaryChannelConfigFetchFailed?: boolean;
  loraConfig?: MeshtasticLoraConfig | null;
  deviceOwner?: { longName: string; shortName: string; isLicensed: boolean } | null;
  securityConfig?: {
    publicKey: Uint8Array;
    privateKey?: Uint8Array;
    adminKey: Uint8Array[];
    isManaged: boolean;
    serialEnabled: boolean;
    debugLogApiEnabled: boolean;
    adminChannelEnabled: boolean;
  } | null;
  channelConfigs?: {
    index: number;
    name: string;
    role: number;
    psk: Uint8Array;
    uplinkEnabled: boolean;
    downlinkEnabled: boolean;
    positionPrecision: number;
  }[];
  moduleConfigs?: Record<string, unknown>;
  /** Full Meshtastic Config protobuf slices from remote admin fetch (device, lora, display, …). */
  configSlices?: Record<string, unknown>;
  deviceFixedPosition?: boolean | null;
  telemetryDeviceUpdateInterval?: number | null;
  deviceGpsMode?: number | null;
}

export interface MeshCoreLocalStats {
  // Type 0 (Core)
  batteryMilliVolts: number;
  uptimeSecs: number;
  queueLen: number;
  // Type 1 (Radio)
  noiseFloor: number;
  lastRssi: number;
  lastSnr: number;
  txAirSecs: number;
  rxAirSecs: number;
  // Type 2 (Packets)
  recv: number;
  sent: number;
  nSentFlood: number;
  nSentDirect: number;
  nRecvFlood: number;
  nRecvDirect: number;
  nRecvErrors?: number;
  // Computed
  channelUtilization?: number;
  airUtilTx?: number;
  /** Wall-clock ms when this local stats snapshot was observed. */
  fetchedAt?: number;
}

export type RemediationCategory = 'Configuration' | 'Physical' | 'Hardware' | 'Software';

export interface DiagnosticRemedy {
  title: string;
  description: string;
  category: RemediationCategory;
  severity: 'info' | 'warning' | 'critical';
  titleKey?: string;
  descriptionKey?: string;
  /** Kilometer variant when the user's distance unit is km. */
  descriptionKeyKm?: string;
  titleParams?: Record<string, string | number>;
  descriptionParams?: Record<string, string | number>;
}

export interface MQTTSettings {
  server: string;
  port: number;
  username: string;
  password: string;
  topicPrefix: string;
  autoLaunch: boolean;
  maxRetries?: number;
  /** When using TLS, set true to skip certificate verification (self-signed brokers). Default false = verify. */
  tlsInsecure?: boolean;
  /**
   * Enable TLS (mqtts/wss). When undefined, port 8883 implies TLS on native TCP; port 443 implies wss.
   * Set false to use plaintext on 8883 during broker testing; set true for TLS on port 1883.
   */
  tlsEnabled?: boolean;
  /**
   * Manual channel PSKs: one base64 key per line (AES-128 = 16 bytes, AES-256 = 32 bytes),
   * `ChannelName=base64`, or `ChannelName@index=base64`. Default LongFast key is always tried.
   * Radio channel keys sync when connected.
   */
  channelPsks?: string[];
  /** Broker codec: Meshtastic protobuf vs MeshCore JSON adapter (main process). */
  mqttTransportProtocol?: MeshProtocol;
  /** Use insecure or TLS WebSocket URL schemes instead of mqtt:// / mqtts:// (required for port 443 on LetsMesh). */
  useWebSocket?: boolean;
  /** MQTT keepalive interval in seconds. Defaults to 60 for TCP/TLS, 30 for WebSocket. */
  keepalive?: number;
  /**
   * When true (MeshCore MQTT + LetsMesh public broker), forward RX packet summaries to
   * `{topicPrefix}/meshcore/packets` for the Analyzer (meshcoretomqtt-shaped JSON). Default false.
   */
  meshcorePacketLoggerEnabled?: boolean;
  /** Epoch milliseconds when the JWT token expires. Used for proactive refresh. */
  tokenExpiresAt?: number;
  /** WebSocket path (e.g. '/mqtt' or '/ws'). Default '/mqtt'. */
  wsPath?: string;
  /**
   * Stable MQTT broker clientId (set by main process before connect).
   * Not user-editable in the UI.
   */
  clientId?: string;
}

export type MQTTStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface ChatMessage {
  id?: number;
  /**
   * Zustand `messageStore` key when `id` is not a numeric Meshtastic/MeshCore packet id
   * (e.g. Reticulum `reticulum-pending-*` or LXMF message hash).
   */
  storeId?: string;
  sender_id: number;
  /** Reticulum LXMF destination hash when `sender_id` is a synthetic node id mapping. */
  reticulum_sender_hash?: string;
  /** Reticulum LXMF destination (to) hash when known — used to resolve outbound DM peers. */
  reticulum_destination_hash?: string;
  /** Stable LXMF message hash for ratspeak.chat.v2 threaded replies. */
  reticulum_message_hash?: string;
  /** Reticulum reply target message hash (hex). */
  reticulum_reply_to_hash?: string;
  /** Local path when a Reticulum attachment was saved to disk; first of multi-file set. */
  reticulumAttachmentPath?: string;
  /** All cached LXMF file attachments for this row. */
  reticulumAttachments?: ReticulumCachedAttachment[];
  /** Kind of attachment saved at reticulumAttachmentPath. */
  reticulumAttachmentKind?: 'image' | 'audio';
  /** LXMF FIELD_AUDIO mode (16 = AM_OPUS_OGG). */
  reticulumAudioMode?: number;
  /** Estimated audio duration in seconds. */
  reticulumAudioDurationSec?: number;
  /** Reticulum LXMF delivery method for outbound status badge (direct / propagated / opportunistic / paper). */
  reticulumDeliveryMethod?: ReticulumDeliveryMethod;
  sender_name: string;
  payload: string;
  channel: number;
  timestamp: number;
  /** First local observation order, independent of packet/ACK IDs. */
  localOrder?: number;
  /**
   * When this app first received (or sent) the message, in ms; chat rows are ordered by it.
   * `timestamp` stays the sender's time shown on the bubble. Absent on rows saved before receipt
   * times were kept (see `chatReceiveOrder.ts`).
   */
  receivedAt?: number;
  // Delivery status tracking
  packetId?: number;
  status?: 'sending' | 'acked' | 'failed' | 'queued' | 'blocked'; // device (RF) transport; queued/blocked for outbox
  mqttStatus?: 'sending' | 'acked' | 'failed'; // MQTT transport (hybrid/MQTT-only)
  error?: string;
  // Emoji reactions / tapback
  emoji?: number;
  replyId?: number;
  // Direct message destination (undefined = broadcast)
  to?: number;
  // Which transport(s) delivered this incoming message
  /**
   * Which transport(s) delivered this message.
   * Reticulum multi-egress may use `+`-joined atoms (e.g. `rf+tcp`); Meshtastic hybrid RF+MQTT uses `both`.
   */
  receivedVia?:
    | 'rf'
    | 'ble'
    | 'mqtt'
    | 'both'
    | 'tcp'
    | 'network'
    | 'paper'
    | `${'rf' | 'ble' | 'tcp' | 'network'}+${string}`;
  // true for backlog messages (e.g. MeshCore MsgWaiting catch-up); excluded from unread counter
  isHistory?: boolean;
  /** Full raw line from device/MQTT for dedupe only (not persisted); avoids collapsing same-second identical payloads. */
  meshcoreDedupeKey?: string;
  /** Exact MeshCore payload sent on air (reply prefix included); persisted for reaction hashes. */
  meshcoreWireText?: string;
  /** CRC-32 RF packet fingerprint (8 hex), when persisted from capture metadata */
  rxPacketFingerprintHex?: string;
  /** Truncated text of the replied-to message (max 50 chars; persisted for reload) */
  replyPreviewText?: string;
  /** Sender name of the replied-to message */
  replyPreviewSender?: string;
  /** RF-derived hops away for this receive when known (Meshtastic hopStart−hopLimit; MeshCore path hops). */
  rxHops?: number;
  /**
   * MeshCom digipeater callsigns after the origin (chat hop-pill route tooltip).
   * Empty/absent when heard direct or path not stored.
   */
  rxPathCallsigns?: string[];
  /** MeshCore on-air path hash width (1/2/3 bytes) for this receive when known. */
  rxPathHashSizeBytes?: 1 | 2 | 3;
  /** Signal measurements recorded for this message's RF reception, not current node telemetry. */
  rxSnr?: number;
  rxRssi?: number;
  /** Verified per-message radio ingress; Reticulum route labels alone are insufficient. */
  rxRadioTransport?: 'rf' | 'ble';
  /** Message was replayed from a Store & Forward server (Meshtastic only). */
  viaStoreForward?: boolean;
  /** Meshtastic delivery proof from MeshPacket.ackProofStatus. */
  ackProofStatus?: MeshtasticAckProofStatus;
  /** Meshtastic Store & Forward++ phase for this packet id. */
  sfppPhase?: MeshtasticSfppPhase;
  /** MeshCore room server BBS post (not a DM). */
  roomServerId?: number;
  /** Group-channel identity key (`channelIdentityKey.ts`); remaps history to the live radio slot. */
  channelKey?: string;
  /** Radio (local node number) that recorded this message, when known. */
  radioNodeId?: number;
  /** Meshtastic Mesh Beacon annotation (port 37 or own-node configured text). */
  meshBeacon?: MeshBeaconMessageMeta;
  /** True when this app originated the outbound message (survives transport upgrades). */
  localOutbound?: boolean;
}

export interface TelemetryPoint {
  timestamp: number;
  batteryLevel?: number;
  voltage?: number;
  snr?: number;
  rssi?: number;
}

export interface EnvironmentTelemetryPoint {
  timestamp: number;
  nodeNum: number;
  temperature?: number; // °C
  /** MeshCore Cayenne MCU/internal temperature (°C), when distinct from env. */
  mcuTemperature?: number;
  relativeHumidity?: number; // %
  barometricPressure?: number; // hPa
  gasResistance?: number; // MOhm
  iaq?: number; // 0–500 (BME680)
  lux?: number;
  uvIndex?: number;
  windSpeed?: number; // m/s
  windDirection?: number; // degrees 0–360
  windGust?: number;
  windLull?: number;
  weight?: number; // kg
  rainfall1h?: number;
  rainfall24h?: number;
  /** AS3935 lightning sensor (rolling ~1h strike count and last-strike distance). */
  lightningStrikeCount1h?: number;
  lightningDistanceKm?: number;
  /** Sparse per-channel ADC voltages / one-wire temperatures, indexed by channel 0-7. */
  adcVoltages?: (number | undefined)[];
  oneWireTemperatures?: (number | undefined)[];
  /** Air-quality variant (SEN5X / SEN6X / SCD4X). */
  pm10Standard?: number;
  pm25Standard?: number;
  pm40Standard?: number;
  pm100Standard?: number;
  co2?: number;
  pmTemperature?: number;
  pmHumidity?: number;
  pmVocIdx?: number;
  pmNoxIdx?: number;
}

export interface DeviceState {
  status: ConnectionStatus;
  /** True when the last drop was unexpected (not manual disconnect). */
  connectionLoss?: boolean;
  /** Serial auto-reconnect exhausted; user must re-select the USB serial port. */
  serialNeedsReselect?: boolean;
  myNodeNum: number;
  connectionType: ConnectionType | null;
  reconnectAttempt?: number;
  /** Radio TX queue free slots and capacity, when the firmware reports them (Meshtastic / MeshCore). */
  queueFree?: number;
  queueMax?: number;
  lastDataReceived?: number;
  firmwareVersion?: string;
  /** Meshtastic: native Wi-Fi reported in DeviceMetadata. */
  deviceHasWifi?: boolean;
  /** Meshtastic: native Ethernet reported in DeviceMetadata. */
  deviceHasEthernet?: boolean;
  /** MeshCore: manufacturer/model string from local `deviceQuery` (connected radio only). */
  manufacturerModel?: string;
  /** MeshCore: companion path hash mode from deviceQuery or last apply (0/1/2). */
  pathHashMode?: 0 | 1 | 2 | null;
  /** MeshCore: companion protocol version (`deviceQuery().firmwareVer`); gates companion CLI (v14+). */
  companionProtocolVersion?: number | null;
  /**
   * MeshCore: persisted radio default flood scope used by flood adverts (firmware v1.15+).
   * `undefined` = not read / unknown; `null` = verified unscoped.
   */
  meshcoreDefaultFloodScope?: { name: string; keyHex: string } | null;
  /** True only after a successful read-back on the active radio connection. */
  meshcoreDefaultFloodScopeVerified?: boolean;
  /** MeshCore: a planned reboot is in progress; the link drop reconnects instead of erroring. */
  plannedReboot?: boolean;
  /** 0–100 from device metrics; omit until first reading */
  batteryPercent?: number;
  batteryCharging?: boolean;
}

export interface SerialPortInfo {
  portId: string;
  displayName: string;
  portName: string;
  vendorId?: string;
  productId?: string;
}

/** Axis-aligned geofence box in degrees (Meshtastic 2.8 Waypoint.bounding_box). */
export interface MeshWaypointBoundingBox {
  west: number;
  south: number;
  east: number;
  north: number;
}

export interface MeshWaypoint {
  id: number;
  latitude: number;
  longitude: number;
  name: string;
  description?: string;
  icon?: number;
  lockedTo?: number;
  expire?: number;
  /** Circular geofence radius in meters (0 / omitted = none). Firmware 2.8+. */
  geofenceRadius?: number;
  /** Optional rectangular geofence in degrees. Firmware 2.8+. */
  boundingBox?: MeshWaypointBoundingBox;
  notifyOnEnter?: boolean;
  notifyOnExit?: boolean;
  notifyFavoritesOnly?: boolean;
  from: number;
  timestamp: number;
}

export interface MeshNeighbor {
  nodeId: number;
  snr: number;
  lastRxTime: number;
}

export interface NeighborInfoRecord {
  nodeId: number;
  neighbors: MeshNeighbor[];
  timestamp: number;
}
