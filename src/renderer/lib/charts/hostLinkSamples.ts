import { pushCappedSample, type RingSample } from './ringBuffer';

/** Session line length for BLE RSSI / IP RTT (about four minutes at the 4s poll). */
export const HOST_LINK_SESSION_LIMIT = 60;

export interface HostLinkPoint {
  kind: 'rssi' | 'rtt';
  value: number;
}

/**
 * Append one host-link reading. A kind change (RSSI ↔ RTT) starts a new series so dBm and
 * milliseconds are never drawn on the same line.
 */
export function appendHostLinkSample(
  samples: readonly RingSample<HostLinkPoint>[],
  point: HostLinkPoint,
  t: number = Date.now(),
  limit: number = HOST_LINK_SESSION_LIMIT,
): RingSample<HostLinkPoint>[] {
  if (!Number.isFinite(point.value)) return samples.slice();
  const cap = Math.max(1, limit);
  const nextPoint: HostLinkPoint = { kind: point.kind, value: point.value };
  const last = samples.at(-1);
  if (last && last.value.kind !== point.kind) {
    return [{ t, value: nextPoint }];
  }
  return pushCappedSample(samples.slice(), nextPoint, cap, t);
}
