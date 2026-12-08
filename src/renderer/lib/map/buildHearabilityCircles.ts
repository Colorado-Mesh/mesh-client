/**
 * Measured RSSI/SNR hearability circles from local RX observations (Meshpoint-inspired).
 */

import { nodeHasDisplayablePosition } from '@/renderer/lib/coordUtils';
import type { MeshNode } from '@/renderer/lib/types';
import { MS_PER_HOUR } from '@/shared/timeConstants';

export interface HearabilityObservation {
  nodeId: number;
  ts: number;
  rssi?: number;
  snr?: number;
}

export interface HearabilityCircle {
  nodeId: number;
  lat: number;
  lon: number;
  avgRssi: number | null;
  avgSnr: number | null;
  packetCount: number;
  /** Circle radius in meters (confidence-scaled). */
  radiusM: number;
  color: string;
}

const HEARABILITY_DEFAULT_WINDOW_MS = 24 * MS_PER_HOUR;
export const HEARABILITY_MIN_RADIUS_M = 200;
export const HEARABILITY_MAX_RADIUS_M = 8000;

export function hearabilityRssiToColor(rssi: number | null): string {
  if (rssi == null || !Number.isFinite(rssi)) return 'rgb(107,114,128)';
  // Typical RSSI −140 … −40
  const t = Math.max(0, Math.min(1, (rssi - -140) / 100));
  const r = Math.round(185 + t * (34 - 185));
  const g = Math.round(28 + t * (197 - 28));
  const b = Math.round(28 + t * (94 - 28));
  return `rgb(${r},${g},${b})`;
}

export function hearabilityRadiusM(packetCount: number): number {
  const n = Math.max(0, packetCount);
  const t = Math.min(1, Math.log10(n + 1) / Math.log10(50));
  return HEARABILITY_MIN_RADIUS_M + t * (HEARABILITY_MAX_RADIUS_M - HEARABILITY_MIN_RADIUS_M);
}

export function buildHearabilityCircles(opts: {
  observations: readonly HearabilityObservation[];
  nodes: ReadonlyMap<number, MeshNode>;
  nowMs?: number;
  windowMs?: number;
}): HearabilityCircle[] {
  const nowMs = opts.nowMs ?? Date.now();
  const windowMs = opts.windowMs ?? HEARABILITY_DEFAULT_WINDOW_MS;
  const cutoff = nowMs - windowMs;
  const buckets = new Map<
    number,
    { rssiSum: number; rssiN: number; snrSum: number; snrN: number; count: number }
  >();

  for (const obs of opts.observations) {
    if (!Number.isFinite(obs.ts) || obs.ts < cutoff) continue;
    const bucket = buckets.get(obs.nodeId) ?? {
      rssiSum: 0,
      rssiN: 0,
      snrSum: 0,
      snrN: 0,
      count: 0,
    };
    bucket.count += 1;
    if (obs.rssi != null && Number.isFinite(obs.rssi)) {
      bucket.rssiSum += obs.rssi;
      bucket.rssiN += 1;
    }
    if (obs.snr != null && Number.isFinite(obs.snr)) {
      bucket.snrSum += obs.snr;
      bucket.snrN += 1;
    }
    buckets.set(obs.nodeId, bucket);
  }

  const circles: HearabilityCircle[] = [];
  for (const [nodeId, bucket] of buckets) {
    const node = opts.nodes.get(nodeId);
    if (!node || !nodeHasDisplayablePosition(node)) continue;
    const avgRssi = bucket.rssiN > 0 ? bucket.rssiSum / bucket.rssiN : null;
    const avgSnr = bucket.snrN > 0 ? bucket.snrSum / bucket.snrN : null;
    circles.push({
      nodeId,
      lat: node.latitude!,
      lon: node.longitude!,
      avgRssi,
      avgSnr,
      packetCount: bucket.count,
      radiusM: hearabilityRadiusM(bucket.count),
      color: hearabilityRssiToColor(avgRssi),
    });
  }
  return circles;
}
