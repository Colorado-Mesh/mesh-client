import { describe, expect, it } from 'vitest';

import type { MeshNode } from '@/renderer/lib/types';
import { MS_PER_HOUR } from '@/shared/timeConstants';

import {
  buildHearabilityCircles,
  HEARABILITY_MAX_RADIUS_M,
  HEARABILITY_MIN_RADIUS_M,
  hearabilityRadiusM,
  hearabilityRssiToColor,
} from './buildHearabilityCircles';

function node(id: number, lat: number | null, lon: number | null): MeshNode {
  return {
    node_id: id,
    long_name: `N${id}`,
    short_name: `${id}`,
    hw_model: '',
    snr: 0,
    rssi: 0,
    battery: 0,
    last_heard: 0,
    latitude: lat,
    longitude: lon,
  };
}

describe('buildHearabilityCircles', () => {
  const now = 1_700_000_000_000;

  it('averages rssi/snr and drops no-GPS', () => {
    const circles = buildHearabilityCircles({
      nowMs: now,
      windowMs: MS_PER_HOUR,
      nodes: new Map([
        [1, node(1, 40, -105)],
        [2, node(2, null, null)],
      ]),
      observations: [
        { nodeId: 1, ts: now - 1000, rssi: -90, snr: 4 },
        { nodeId: 1, ts: now - 2000, rssi: -100, snr: 6 },
        { nodeId: 2, ts: now - 1000, rssi: -80, snr: 8 },
        { nodeId: 1, ts: now - 2 * MS_PER_HOUR, rssi: -50, snr: 20 },
      ],
    });
    expect(circles).toHaveLength(1);
    expect(circles[0]?.avgRssi).toBe(-95);
    expect(circles[0]?.avgSnr).toBe(5);
    expect(circles[0]?.packetCount).toBe(2);
  });

  it('clamps radius by packet count', () => {
    expect(hearabilityRadiusM(0)).toBe(HEARABILITY_MIN_RADIUS_M);
    expect(hearabilityRadiusM(10_000)).toBeLessThanOrEqual(HEARABILITY_MAX_RADIUS_M);
    expect(hearabilityRssiToColor(null)).toBe('rgb(107,114,128)');
  });
});
