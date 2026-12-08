import { MS_PER_MINUTE } from '@/shared/timeConstants';

/** Cumulative MQTT publish counters at one poll. */
export interface MqttCounterSample {
  rxPublishes: number;
  txPublishes: number;
  readAt: number;
}

/** RX/TX publishes per minute between two polls. */
export interface MqttRatePoint {
  rxPerMin: number;
  txPerMin: number;
}

/** ~3 minutes at the 5s link-stats poll. */
export const MQTT_RATE_MAX_SAMPLES = 36;

export type MqttRateStep =
  | { kind: 'seed' }
  | { kind: 'skip' }
  | { kind: 'reset' }
  | { kind: 'sample'; point: MqttRatePoint };

/**
 * Turn a cumulative counter pair into a per-minute rate.
 * The first reading only seeds the baseline. A backwards counter (session restart)
 * resets the series instead of drawing a negative spike.
 */
export function nextMqttRateStep(
  prev: MqttCounterSample | null,
  next: MqttCounterSample,
): MqttRateStep {
  if (!prev) return { kind: 'seed' };
  const elapsed = next.readAt - prev.readAt;
  if (elapsed <= 0) return { kind: 'skip' };
  const drx = next.rxPublishes - prev.rxPublishes;
  const dtx = next.txPublishes - prev.txPublishes;
  if (drx < 0 || dtx < 0) return { kind: 'reset' };
  const scale = MS_PER_MINUTE / elapsed;
  return {
    kind: 'sample',
    point: { rxPerMin: drx * scale, txPerMin: dtx * scale },
  };
}
