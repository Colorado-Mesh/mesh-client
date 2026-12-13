import { describe, expect, it } from 'vitest';

import type { MeshNode } from '@/renderer/lib/types';

import {
  autoRangeKm,
  buildRadarNodes,
  distanceKm,
  initialBearingDeg,
  nextRadarRange,
  radarCircleRadiusPx,
  radarRangeToLeafletZoom,
} from './geometry';

function node(overrides: Partial<MeshNode>): MeshNode {
  return {
    node_id: 1,
    long_name: 'Node',
    short_name: 'ND',
    hw_model: 'Unknown',
    battery: 50,
    snr: 1,
    rssi: -100,
    last_heard: Math.floor(Date.now() / 1000),
    latitude: 0,
    longitude: 0,
    favorited: false,
    ...overrides,
  };
}

describe('mesh radar geometry', () => {
  it('pads a negative node id as unsigned hex when the node has no name', () => {
    const [named] = buildRadarNodes(
      [node({ node_id: -1, long_name: '', short_name: '', latitude: 0.01, longitude: 0 })],
      { lat: 0, lon: 0 },
      { rangeKm: 50, maxNodes: 1 },
    );
    expect(named.name).toBe('!ffffffff');
  });

  it('computes cardinal bearings', () => {
    expect(initialBearingDeg(0, 0, 1, 0)).toBeCloseTo(0, 3);
    expect(initialBearingDeg(0, 0, 0, 1)).toBeCloseTo(90, 3);
    expect(initialBearingDeg(0, 0, -1, 0)).toBeCloseTo(180, 3);
    expect(initialBearingDeg(0, 0, 0, -1)).toBeCloseTo(270, 3);
  });

  it('measures distance and clamps to the selected range', () => {
    expect(distanceKm(0, 0, 0, 1)).toBeCloseTo(111.2, 0);
    const nodes = buildRadarNodes(
      [
        node({ node_id: 1, latitude: 0.05, longitude: 0, hw_model: 'Repeater' }),
        node({ node_id: 2, latitude: 2, longitude: 0 }),
        node({ node_id: 3, latitude: 0, longitude: 0 }),
        node({ node_id: 4, latitude: null, longitude: null }),
      ],
      { lat: 0, lon: 0 },
      { rangeKm: 20, maxNodes: 10 },
    );
    expect(nodes).toHaveLength(2);
    expect(nodes[0]?.id).toBe(1);
    expect(nodes[0]?.kind).toBe('repeater');
    expect(nodes[1]?.clamped).toBe(true);
    expect(nodes[1]?.radius).toBeLessThanOrEqual(0.98);
  });

  it('bands recency and caps the node list', () => {
    const now = Date.now();
    const nodes = buildRadarNodes(
      Array.from({ length: 5 }, (_, index) =>
        node({
          node_id: index + 1,
          latitude: 0.01 * (index + 1),
          last_heard: Math.floor(now / 1000) - index * 7200,
        }),
      ),
      { lat: 0, lon: 0 },
      { rangeKm: 50, maxNodes: 3, nowMs: now },
    );
    expect(nodes).toHaveLength(3);
    expect(nodes[0]?.level).toBe(3);
    expect(nodes[2]?.level).toBe(1);
  });

  it('normalizes Meshtastic millisecond last_heard before banding', () => {
    const now = Date.now();
    const [node1] = buildRadarNodes(
      [node({ last_heard: now - 2 * 3_600_000, latitude: 0.01 })],
      { lat: 0, lon: 0 },
      { rangeKm: 20, maxNodes: 10, nowMs: now },
    );
    expect(node1.level).toBe(1);
    expect(node1.lastHeard).toBe(Math.floor(now / 1000) - 7200);
  });

  it('classifies a Meshtastic role repeater regardless of hardware model', () => {
    const [repeater] = buildRadarNodes(
      [node({ hw_model: 'RAK4631', role: 2, latitude: 0.01 })],
      { lat: 0, lon: 0 },
      { rangeKm: 20, maxNodes: 10 },
    );
    expect(repeater.kind).toBe('repeater');
  });

  it('steps the zoom ladder in and out', () => {
    expect(nextRadarRange(20, 1)).toBe(10);
    expect(nextRadarRange(20, -1)).toBe(50);
    expect(nextRadarRange(1, 1)).toBe(1);
    expect(nextRadarRange(500, -1)).toBe(500);
    expect(nextRadarRange(7, 1)).toBe(5);
    expect(nextRadarRange(7, -1)).toBe(10);
  });

  it('chooses a round auto range', () => {
    expect(autoRangeKm([{ distanceKm: 3 }, { distanceKm: 18 }])).toBe(20);
    expect(autoRangeKm([{ distanceKm: 130 }])).toBe(200);
    expect(autoRangeKm([])).toBe(20);
  });

  it('computes the radar circle radius from the frame size', () => {
    expect(radarCircleRadiusPx(400, 300)).toBe(126);
    expect(radarCircleRadiusPx(20, 20)).toBe(10);
  });

  it('maps range and pixel radius to a Leaflet zoom', () => {
    const zoom = radarRangeToLeafletZoom(0, 20, 200);
    expect(zoom).toBeGreaterThan(8);
    expect(zoom).toBeLessThan(14);
    // Wider range → lower zoom.
    expect(radarRangeToLeafletZoom(0, 100, 200)).toBeLessThan(zoom);
    // Higher latitude shrinks cos(lat), so the same ground range needs a lower zoom.
    expect(radarRangeToLeafletZoom(60, 20, 200)).toBeLessThan(zoom);
    expect(radarRangeToLeafletZoom(0, 20, 200, 5)).toBeLessThanOrEqual(5);
  });
});
