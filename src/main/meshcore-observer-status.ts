import {
  MAX_MESHCORE_OBSERVER_ANALYZERS,
  type MeshcoreObserverConfig,
  type MeshcoreObserverStats,
} from '../shared/meshcoreObserver';

const MAX_TEXT_LENGTH = 200;
const MAX_HOST_LENGTH = 253;

/** Wire names the reference observers and CoreScope use for each counter. */
const STAT_WIRE_NAMES: Record<keyof MeshcoreObserverStats, string> = {
  batteryMilliVolts: 'battery_mv',
  uptimeSecs: 'uptime_secs',
  queueLen: 'queue_len',
  noiseFloor: 'noise_floor',
  lastRssi: 'last_rssi',
  lastSnr: 'last_snr',
  txAirSecs: 'tx_air_secs',
  rxAirSecs: 'rx_air_secs',
  packetsReceived: 'packets_received',
  packetsSent: 'packets_sent',
  receiveErrors: 'recv_errors',
};
const STAT_KEYS = Object.keys(STAT_WIRE_NAMES) as (keyof MeshcoreObserverStats)[];

/** One `status` message. Carries no location: the radio's own adverts decide what they share. */
export function buildMeshcoreObserverStatus(
  status: 'online' | 'offline',
  config: MeshcoreObserverConfig,
  clientVersion: string,
  now = new Date(),
): string {
  const stats: Record<string, number> = {};
  for (const key of STAT_KEYS) {
    const value = config.stats?.[key];
    if (value !== undefined) stats[STAT_WIRE_NAMES[key]] = value;
  }
  return JSON.stringify({
    status,
    timestamp: now.toISOString(),
    origin: config.origin,
    origin_id: config.publicKey,
    model: config.model ?? 'unknown',
    firmware_version: config.firmwareVersion ?? 'unknown',
    radio: config.radio ?? 'unknown',
    client_version: clientVersion,
    ...(status === 'online' && Object.keys(stats).length > 0 ? { stats } : {}),
  });
}

function fail(reason: string): never {
  throw new Error(`mqtt:setMeshcoreObserver: ${reason}`);
}

function requiredText(value: unknown, name: string, max = MAX_TEXT_LENGTH): string {
  if (typeof value !== 'string' || value.trim().length === 0) fail(`${name} must be text`);
  if (value.length > max) fail(`${name} too long`);
  return value;
}

function optionalText(value: unknown, name: string): string | undefined {
  return value == null || value === '' ? undefined : requiredText(value, name);
}

function parseStats(value: unknown): MeshcoreObserverStats | undefined {
  if (value == null) return undefined;
  if (typeof value !== 'object') fail('stats must be an object');
  const source = value as Record<string, unknown>;
  const stats: MeshcoreObserverStats = {};
  for (const key of STAT_KEYS) {
    const stat = source[key];
    if (stat == null) continue;
    if (typeof stat !== 'number' || !Number.isFinite(stat)) fail(`stats.${key} must be a number`);
    stats[key] = stat;
  }
  return stats;
}

/** Validate an observer config from the renderer. `null` means "observer off". */
export function parseMeshcoreObserverConfig(value: unknown): MeshcoreObserverConfig | null {
  if (value === null) return null;
  if (typeof value !== 'object') fail('config must be an object or null');
  const c = value as Record<string, unknown>;
  if (typeof c.publicKey !== 'string' || !/^[0-9a-f]{64}$/i.test(c.publicKey)) {
    fail('publicKey must be 64 hex characters');
  }
  if (typeof c.topicPrefix !== 'string' || !/^meshcore\/(?:test|[A-Z]{3})$/.test(c.topicPrefix)) {
    fail('topicPrefix must be meshcore/{IATA} or meshcore/test');
  }
  if (
    !Array.isArray(c.servers) ||
    c.servers.length === 0 ||
    c.servers.length > MAX_MESHCORE_OBSERVER_ANALYZERS
  ) {
    fail(`servers must list 1 to ${MAX_MESHCORE_OBSERVER_ANALYZERS} hosts`);
  }
  const model = optionalText(c.model, 'model');
  const firmwareVersion = optionalText(c.firmwareVersion, 'firmwareVersion');
  const radio = optionalText(c.radio, 'radio');
  const stats = parseStats(c.stats);
  return {
    publicKey: c.publicKey.toUpperCase(),
    origin: requiredText(c.origin, 'origin'),
    topicPrefix: c.topicPrefix,
    servers: c.servers.map((host) =>
      requiredText(host, 'servers', MAX_HOST_LENGTH).trim().toLowerCase(),
    ),
    ...(model ? { model } : {}),
    ...(firmwareVersion ? { firmwareVersion } : {}),
    ...(radio ? { radio } : {}),
    ...(stats ? { stats } : {}),
  };
}
