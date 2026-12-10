import { MS_PER_HOUR } from '@/shared/timeConstants';

import { bucketByTime } from './bucketByTime';

/** How far back the Stats-tab message charts look, measured from the newest row. */
const MESSAGE_STATS_WINDOW_MS = 48 * MS_PER_HOUR;

/** Cap the channel bar chart so a busy radio does not draw dozens of bars. */
const MESSAGE_CHANNEL_BAR_LIMIT = 8;

/**
 * Subset of a chat row the Stats charts need.
 * `channel` follows stored chat indexes: -1 direct message, -2 MeshCore room post.
 */
export interface MessageStatsSample {
  timestamp: number;
  receivedAt?: number;
  channel: number;
  status?: string | null;
  mqttStatus?: string | null;
}

export type DeliveryStatusKey = 'received' | 'acked' | 'sending' | 'queued' | 'blocked' | 'failed';

const DELIVERY_STATUS_ORDER: readonly DeliveryStatusKey[] = [
  'received',
  'acked',
  'sending',
  'queued',
  'blocked',
  'failed',
];

/** Receipt time when present, otherwise the sender timestamp. Seconds are promoted to ms. */
export function messageEventTimeMs(sample: MessageStatsSample): number | null {
  const raw = sample.receivedAt ?? sample.timestamp;
  if (!Number.isFinite(raw) || raw <= 0) return null;
  return raw < 1e12 ? Math.round(raw * 1000) : raw;
}

/** Rows whose event time falls in the trailing window before the newest. */
function messagesInStatsWindow<T extends MessageStatsSample>(samples: readonly T[]): T[] {
  let max = -Infinity;
  const timed: { sample: T; t: number }[] = [];
  for (const sample of samples) {
    const t = messageEventTimeMs(sample);
    if (t == null) continue;
    timed.push({ sample, t });
    if (t > max) max = t;
  }
  if (timed.length === 0) return [];
  const cutoff = max - MESSAGE_STATS_WINDOW_MS;
  const out: T[] = [];
  for (const row of timed) {
    if (row.t >= cutoff) out.push(row.sample);
  }
  return out;
}

export function messagesPerHour(
  samples: readonly MessageStatsSample[],
): { t: number; count: number }[] {
  const points: { t: number }[] = [];
  for (const sample of messagesInStatsWindow(samples)) {
    const t = messageEventTimeMs(sample);
    if (t != null) points.push({ t });
  }
  return bucketByTime(points, 'hour').map((bucket) => ({ t: bucket.t, count: bucket.count }));
}

export function messagesByChannel(
  samples: readonly MessageStatsSample[],
  limit = MESSAGE_CHANNEL_BAR_LIMIT,
): { channel: number; count: number }[] {
  const counts = new Map<number, number>();
  for (const sample of messagesInStatsWindow(samples)) {
    if (!Number.isFinite(sample.channel)) continue;
    const channel = sample.channel;
    counts.set(channel, (counts.get(channel) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([channel, count]) => ({ channel, count }))
    .sort((a, b) => b.count - a.count || a.channel - b.channel)
    .slice(0, Math.max(0, limit));
}

/** Resolve a configured channel name for the Stats bar labels; null when unnamed. */
export function channelNameForIndex(
  channel: number,
  names: ReadonlyMap<number, string> | undefined,
): string | null {
  if (names == null) return null;
  const name = names.get(channel)?.trim();
  return name ? name : null;
}

/** Device status when set, otherwise MQTT status, otherwise an inbound/no-status receive. */
export function messageDeliveryKey(sample: MessageStatsSample): DeliveryStatusKey {
  const raw = sample.status || sample.mqttStatus || '';
  switch (raw) {
    case 'acked':
    case 'sending':
    case 'queued':
    case 'blocked':
    case 'failed':
      return raw;
    default:
      return 'received';
  }
}

export function messagesByDeliveryStatus(
  samples: readonly MessageStatsSample[],
): { status: DeliveryStatusKey; count: number }[] {
  const counts = new Map<DeliveryStatusKey, number>();
  for (const sample of messagesInStatsWindow(samples)) {
    const key = messageDeliveryKey(sample);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const out: { status: DeliveryStatusKey; count: number }[] = [];
  for (const status of DELIVERY_STATUS_ORDER) {
    const count = counts.get(status) ?? 0;
    if (count > 0) out.push({ status, count });
  }
  return out;
}
