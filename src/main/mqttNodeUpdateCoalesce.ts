import { ENVIRONMENT_NODE_UPDATE_MARKER } from '../shared/environmentTelemetry';

export const MQTT_NODE_UPDATE_COALESCE_MS = 75;

/**
 * Keys that may appear on last_heard-only MQTT patches from `emitMinimalNodeUpdate`
 * (portnum + cached names are hear metadata, not rich UI updates).
 * `portnums` is the coalesce-only accumulator of every port seen in the window.
 */
const COALESCE_ALLOWED_KEYS = new Set([
  'node_id',
  'last_heard',
  'from_mqtt',
  'hops_away',
  'portnum',
  'portnums',
  'long_name',
  'short_name',
  'hw_model',
]);

const IMMEDIATE_FLUSH_KEYS = new Set([
  'role',
  'latitude',
  'longitude',
  'altitude',
  'positionWarning',
  'battery',
  'voltage',
  'air_util_tx',
  'channel_utilization',
  'uptime_seconds',
  'neighbors',
  'pax_count',
  'detection_text',
  ENVIRONMENT_NODE_UPDATE_MARKER,
]);

export type MqttNodeUpdatePayload = Record<string, unknown> & { node_id: number };

export function isMqttLastHeardOnlyCoalescable(update: MqttNodeUpdatePayload): boolean {
  for (const key of IMMEDIATE_FLUSH_KEYS) {
    if (Object.prototype.hasOwnProperty.call(update, key) && update[key] !== undefined) {
      return false;
    }
  }
  for (const key of Object.keys(update)) {
    if (key.startsWith('env_')) return false;
    if (!COALESCE_ALLOWED_KEYS.has(key)) return false;
  }
  return true;
}

type ReturnTimeout = ReturnType<typeof setTimeout>;

let pendingByNode = new Map<number, MqttNodeUpdatePayload>();
let coalesceTimer: ReturnTimeout | undefined;

export function resetMqttNodeUpdateCoalesceForTests(): void {
  if (coalesceTimer != null) {
    clearTimeout(coalesceTimer);
    coalesceTimer = undefined;
  }
  pendingByNode = new Map();
}

/** Collect every finite portnum from a single update (scalar + accumulator). */
export function collectMqttUpdatePortnums(update: MqttNodeUpdatePayload): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  const push = (value: unknown): void => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return;
    if (seen.has(value)) return;
    seen.add(value);
    out.push(value);
  };
  if (Array.isArray(update.portnums)) {
    for (const value of update.portnums) push(value);
  }
  push(update.portnum);
  return out;
}

function mergeCoalesced(
  prev: MqttNodeUpdatePayload | undefined,
  next: MqttNodeUpdatePayload,
): MqttNodeUpdatePayload {
  if (!prev) {
    const ports = collectMqttUpdatePortnums(next);
    return ports.length > 0 ? { ...next, portnums: ports } : { ...next };
  }
  const prevHeard = typeof prev.last_heard === 'number' ? prev.last_heard : 0;
  const nextHeard = typeof next.last_heard === 'number' ? next.last_heard : 0;
  const ports = collectMqttUpdatePortnums({
    node_id: next.node_id,
    portnum: next.portnum,
    portnums: [...collectMqttUpdatePortnums(prev), ...collectMqttUpdatePortnums(next)],
  });
  const merged: MqttNodeUpdatePayload = {
    ...prev,
    ...next,
    last_heard: Math.max(prevHeard, nextHeard),
  };
  if (ports.length > 0) merged.portnums = ports;
  else delete merged.portnums;
  return merged;
}

function flushPending(onEach: (update: MqttNodeUpdatePayload) => void): void {
  if (pendingByNode.size === 0) return;
  const batch = [...pendingByNode.values()].sort((a, b) => a.node_id - b.node_id);
  pendingByNode = new Map();
  for (const update of batch) onEach(update);
}

export function flushMqttNodeUpdateCoalesce(onEach: (update: MqttNodeUpdatePayload) => void): void {
  if (coalesceTimer != null) {
    clearTimeout(coalesceTimer);
    coalesceTimer = undefined;
  }
  flushPending(onEach);
}

export function forwardMqttNodeUpdateCoalesced(
  update: MqttNodeUpdatePayload,
  onEach: (update: MqttNodeUpdatePayload) => void,
): void {
  if (!isMqttLastHeardOnlyCoalescable(update)) {
    flushMqttNodeUpdateCoalesce(onEach);
    onEach(update);
    return;
  }
  pendingByNode.set(update.node_id, mergeCoalesced(pendingByNode.get(update.node_id), update));
  if (coalesceTimer != null) return;
  coalesceTimer = setTimeout(() => {
    coalesceTimer = undefined;
    flushPending(onEach);
  }, MQTT_NODE_UPDATE_COALESCE_MS);
}
