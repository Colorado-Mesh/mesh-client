/** Shared in-memory retention limits for long-running sessions. */

import { MS_PER_HOUR, MS_PER_MINUTE } from '@/shared/timeConstants';

/**
 * In-memory hard ceiling for Meshtastic nodes, MeshCore contacts, and Reticulum peers.
 * User-facing destination/node caps (default 50k, Reticulum max {@link MAX_MESH_ENTITY_CAP}) apply first.
 */
export const MAX_MESH_ENTITY_CAP = 100_000;

export const MAX_TRACE_ROUTES_PER_IDENTITY = 100;
export const MAX_WAYPOINTS_PER_IDENTITY = 500;
export const MAX_MESHCORE_CLI_HISTORY_ENTRIES = 50;
export const MAX_MESHTASTIC_TRACE_ROUTE_RESULTS = 100;
export const MAX_TELEMETRY_POINTS = 50;
/** Max distinct node keys retained in each per-port Meshtastic telemetry/module ring map. */
const MAX_MODULE_PORT_MAP_NODES = 256;
/** Max MeshCore message dedupe entries cached per identity (bounds long-running sessions). */
export const MAX_MESHCORE_DEDUPE_INDEX_PER_IDENTITY = 10_000;
/** Max seen message scan keys kept per protocol in bot-sender detection. */
export const MAX_BOT_SCAN_SEEN_KEYS = 5_000;
export const MAX_DIAGNOSTICS_TRACKED_NODES = MAX_MESH_ENTITY_CAP;
export const MAX_RETICULUM_IDENTITY_DESTINATIONS = MAX_MESH_ENTITY_CAP;
/** Max nodes kept in per-node diagnostic time-series/redundancy maps (prevent multi-GB heap growth). */
export const MAX_HOP_HISTORY_NODES = 5_000;
export const MAX_CU_HISTORY_NODES = 2_000;
export const MAX_NODE_REDUNDANCY_NODES = 2_000;
export const MAX_PACKET_CACHE_ENTRIES = 5_000;
export const MAX_MESHCORE_DIAGNOSTICS_NODES = 5_000;
export const MAX_FOREIGN_LORA_SENDERS_PER_NODE = 500;
export const MAX_RF_ROW_COOLDOWNS = 5_000;
/** Max distinct RRC room transcript buckets retained per hub. */
export const MAX_RRC_MESSAGE_ROOMS_PER_HUB = 128;
/** Max hubs whose cached nicklists stay in memory. */
export const MAX_RRC_NICK_HUBS = 64;
/** Max hub generation counters kept across clear/reconnect cycles. */
export const MAX_RRC_HUB_GENERATION_CEILINGS = 512;
/** Max pending Reticulum identity-activity destinations before publish. */
export const MAX_RETICULUM_ACTIVITY_PENDING_DESTINATIONS = 10_000;
/** Max noisy-port timestamps kept per sender/port inside the rolling hour window. */
export const MAX_NOISE_RATE_SAMPLES_PER_PORT = 500;
/** Max senders tracked by noisy-port diagnostics. */
export const MAX_NOISE_RATE_TRACKED_NODES = 5_000;
/** Max retracted MeshCore room-row keys remembered to suppress in-flight writes. */
export const MAX_SUPPRESSED_MESHCORE_WRITE_KEYS = 2_000;
/** Max dedupe keys remembered by MECP alert dedupe. */
export const MAX_MECP_ALERT_DEDUPE_KEYS = 5_000;
/** Max hop-history points kept per node (24h rolling window is also applied). */
export const MAX_HOP_HISTORY_POINTS_PER_NODE = 500;
/** Skip a hop-history point when the hop count is unchanged and the last point is this recent. */
export const HOP_HISTORY_MIN_INTERVAL_MS = 60_000;
/** Max channel-utilization samples kept per node (24h rolling window is also applied). */
export const MAX_CU_SAMPLES_PER_NODE = 1_000;
/** Skip a CU sample when the value is unchanged and the last sample is this recent. */
export const CU_HISTORY_MIN_INTERVAL_MS = 60_000;
/** Max retained observation paths per cached packet (redundancy score saturates at 4). */
export const MAX_PATHS_PER_CACHED_PACKET = 32;
/** Live node upserts may exceed {@link MAX_MESH_ENTITY_CAP} by this many rows before an amortized trim. */
export const NODE_STORE_TRIM_SLACK = 1_000;
/** In-memory cap for RMAP discovery rows mirrored from the sidecar DiscoveryStore. */
export const MAX_RMAP_DISCOVERED_ROWS = 2_000;
/** Soft caps for RRC session state (rooms / nicklists); messages use RRC_ROOM_HISTORY_LOAD_COUNT. */
export const MAX_RRC_ROOMS_PER_HUB = 64;
export const MAX_RRC_MEMBERS_PER_ROOM = 256;
/**
 * In-memory / hydrate soft cap for one RRC room (listRrcMessages limit).
 * Independent of SQLite retention (`rrcMessageRetentionCount`, default 10_000).
 */
export const RRC_ROOM_HISTORY_LOAD_COUNT = 500;
export const LARGE_MESH_NODE_THRESHOLD = 2000;
/** Above this, skip periodic full peer snapshots unless last full refresh is stale. */
export const MEGA_MESH_NODE_THRESHOLD = 10_000;
/** Max age of a warm full peer snapshot before mega-mesh timer refresh may run again. */
export const MEGA_MESH_FULL_PEER_REFRESH_MAX_AGE_MS = 10 * MS_PER_MINUTE;
export const LARGE_MESH_DIAGNOSTICS_REANALYSIS_DELAY_MS = 10_000;
export const SESSION_DB_PRUNE_INTERVAL_MS = 6 * MS_PER_HOUR;

/** Keep the newest `max` entries (tail of array). */
export function trimArrayTail<T>(items: readonly T[], max: number): T[] {
  if (items.length <= max) return [...items];
  return items.slice(items.length - max);
}

/**
 * Append `entry` to the per-key ring at `key`, keeping at most `max` entries per key
 * and at most `maxKeys` distinct keys (oldest keys evicted first).
 * Returns a new Map so it can be used directly as a React state updater.
 */
export function appendToRingMap<K, V>(
  prev: Map<K, V[]>,
  key: K,
  entry: V,
  max: number,
  maxKeys: number = MAX_MODULE_PORT_MAP_NODES,
): Map<K, V[]> {
  const updated = new Map(prev);
  const existing = updated.get(key) ?? [];
  updated.delete(key);
  updated.set(key, trimArrayTail([...existing, entry], max));
  while (updated.size > maxKeys) {
    const oldest = updated.keys().next();
    if (oldest.done) break;
    updated.delete(oldest.value);
  }
  return updated;
}

/** Max entries in the Meshtastic outbound temp-id → store-key / wire-id lookup tables. */
export const MAX_OUTBOUND_TEMP_ID_ENTRIES = 500;
/** Max sender-scoped packet ids remembered per identity for RF/MQTT duplicate suppression. */
export const MAX_SEEN_PACKET_IDS = 20_000;
/** MECP watcher `seen`/`alerted` sets are pruned to live message keys once they pass this size. */
export const MAX_MECP_SEEN_KEYS = 5_000;

/**
 * `map.set` that evicts the oldest entries (insertion order) so the map never exceeds `max`.
 * Re-setting an existing key refreshes its position. Mutates in place (no O(n) clone).
 */
export function setWithMaxSize<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

/** Evict oldest Map keys when size exceeds max ( insertion order ). */
export function trimMapToMaxSize<K, V>(map: Map<K, V>, max: number): Map<K, V> {
  if (map.size <= max) return map;
  const next = new Map(map);
  const removeCount = next.size - max;
  const keys = next.keys();
  for (let i = 0; i < removeCount; i++) {
    const k = keys.next();
    if (k.done) break;
    next.delete(k.value);
  }
  return next;
}

/** Evict oldest Map keys not present in `keepIds`. */
export function trimMapToMaxSizeKeeping<K, V>(
  map: Map<K, V>,
  max: number,
  keepIds: Iterable<K>,
): Map<K, V> {
  if (map.size <= max) return map;
  const keep = new Set(keepIds);
  const next = new Map(map);
  for (const key of [...next.keys()]) {
    if (next.size <= max) break;
    if (!keep.has(key)) next.delete(key);
  }
  if (next.size > max) {
    return trimMapToMaxSize(next, max);
  }
  return next;
}
