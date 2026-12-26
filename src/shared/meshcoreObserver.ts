/**
 * MeshCore observer contract between the renderer (settings, signing key, radio details) and main
 * (broker sessions, status heartbeat, wire format).
 *
 * An observer uploads the packets a radio hears, plus that radio's own status, to MeshCore packet
 * analyzers. Off unless the user turns it on.
 */
import type { MQTTStatus } from '../renderer/lib/types';
import { MAX_MESHCORE_MQTT_ENABLED_PUBLISH_FEEDS } from './meshcoreMqttConnections';
import { MS_PER_MINUTE } from './timeConstants';

/** Connection ids of sessions the observer opened itself. */
const MESHCORE_OBSERVER_CONNECTION_PREFIX = 'observer:';

export function meshcoreObserverConnectionId(analyzerId: string): string {
  return `${MESHCORE_OBSERVER_CONNECTION_PREFIX}${analyzerId}`;
}

export function isMeshcoreObserverConnectionId(connectionId: string): boolean {
  return connectionId.startsWith(MESHCORE_OBSERVER_CONNECTION_PREFIX);
}

/** Observer sessions share the analyzer-feed slots. */
export const MAX_MESHCORE_OBSERVER_ANALYZERS = MAX_MESHCORE_MQTT_ENABLED_PUBLISH_FEEDS;

/**
 * IATA codes accepted by Colorado Mesh's MQTT broker (`ABUSE_ALLOWED_IATA_CODES` in
 * Colorado-Mesh/meshcore-mqtt-broker). The broker closes the session on the first publish from
 * any other area; `meshcore/test` is also accepted.
 */
const COLORADO_MESH_ALLOWED_IATA_CODES = [
  'ASE',
  'COS',
  'CEZ',
  'DEN',
  'DRO',
  'EGE',
  'GJT',
  'GUC',
  'MTJ',
  'FNL',
  'PUB',
  'ALS',
  'LAA',
  'STK',
  'TEX',
  'HDN',
] as const;

const COLORADO_MESH_ALLOWED_IATA_SET = new Set<string>(COLORADO_MESH_ALLOWED_IATA_CODES);

/** True when a topic prefix (`meshcore/{IATA}` or `meshcore/test`) is accepted by Colorado Mesh. */
export function isColoradoMeshObserverAreaAllowed(topicPrefix: string): boolean {
  const normalized = topicPrefix.trim();
  if (normalized.toLowerCase() === 'meshcore/test') return true;
  const code = /^meshcore\/([A-Za-z]{3})$/.exec(normalized)?.[1]?.toUpperCase();
  return code !== undefined && COLORADO_MESH_ALLOWED_IATA_SET.has(code);
}

/** Time between "online" messages; the interval the reference observers use. */
export const MESHCORE_OBSERVER_STATUS_INTERVAL_MS = 5 * MS_PER_MINUTE;

/** How often the renderer renews the config, so main can tell a live radio from a dead window. */
export const MESHCORE_OBSERVER_RENEW_MS = MS_PER_MINUTE;

/** A config this old means the window that owns the radio is gone: report offline and stop. */
export const MESHCORE_OBSERVER_STALE_MS = 10 * MS_PER_MINUTE;

/** Radio counters, all optional because firmware versions differ in what they report. */
export interface MeshcoreObserverStats {
  batteryMilliVolts?: number;
  uptimeSecs?: number;
  queueLen?: number;
  noiseFloor?: number;
  lastRssi?: number;
  lastSnr?: number;
  txAirSecs?: number;
  rxAirSecs?: number;
  packetsReceived?: number;
  packetsSent?: number;
  receiveErrors?: number;
}

export interface MeshcoreObserverConfig {
  /** The connected radio's public key: 64 uppercase hex characters. */
  publicKey: string;
  /** Radio name. */
  origin: string;
  /** `meshcore/{IATA}` or `meshcore/test`. */
  topicPrefix: string;
  /** Analyzer broker hosts. */
  servers: string[];
  model?: string;
  firmwareVersion?: string;
  /** `frequency MHz,bandwidth kHz,spreading factor,coding rate`. */
  radio?: string;
  stats?: MeshcoreObserverStats;
}

export interface MeshcoreObserverState {
  active: boolean;
  /** Packets uploaded to at least one analyzer since the observer started. */
  packetsShared: number;
  lastPacketAt: number | null;
  lastStatusAt: number | null;
  /** Status of the session that serves each analyzer host, whoever opened it. */
  servers: Record<string, MQTTStatus>;
  /** Analyzer hosts currently served by a non-observer chat or manual-feed session (not in error). */
  sharedServers?: string[];
  /**
   * Analyzer hosts whose serving session is already alive in main and waiting in reconnect backoff
   * (`disconnected` status, not terminal `error`). Background reconcile/retry passes leave these
   * alone so exponential backoff is not reset.
   */
  retryingServers?: string[];
}
