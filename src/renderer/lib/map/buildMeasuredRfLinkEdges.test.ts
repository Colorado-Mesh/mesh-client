import { describe, expect, it } from 'vitest';

import type { MeshNode } from '@/renderer/lib/types';
import { MS_PER_HOUR } from '@/shared/timeConstants';

import {
  buildMeasuredRfLinkEdges,
  countUnplottedMapNodes,
  type MeasuredRfLinkEdge,
  mergeDirectedRfEdges,
  normalizeRfRxTimeMs,
} from './buildMeasuredRfLinkEdges';

function node(
  id: number,
  lat: number | null,
  lon: number | null,
  extras: Partial<MeshNode> = {},
): MeshNode {
  return {
    node_id: id,
    long_name: `N${id}`,
    short_name: `${id}`,
    hw_model: '',
    snr: 0,
    rssi: 0,
    battery: 0,
    last_heard: Date.now(),
    latitude: lat,
    longitude: lon,
    ...extras,
  };
}

describe('buildMeasuredRfLinkEdges', () => {
  const now = 1_700_000_000_000;

  it.each([
    {
      name: 'meshtastic NeighborInfo',
      input: {
        nodes: new Map([
          [1, node(1, 40, -105)],
          [2, node(2, 41, -106)],
        ]),
        neighborInfo: new Map([
          [
            1,
            {
              neighbors: [{ nodeId: 2, snr: 8, lastRxTime: now - 1000 }],
              timestamp: now,
            },
          ],
        ]),
        nowMs: now,
      },
      expectFrom: 1,
      expectTo: 2,
      expectSnr: 8,
    },
    {
      name: 'meshcore neighbours',
      input: {
        nodes: new Map([
          [10, node(10, 39, -104)],
          [20, node(20, 39.1, -104.1)],
        ]),
        meshcoreNeighbors: new Map([
          [
            10,
            {
              neighbours: [{ resolvedNodeId: 20, snr: 5, heardSecondsAgo: 30 }],
              fetchedAt: now,
            },
          ],
        ]),
        nowMs: now,
      },
      expectFrom: 10,
      expectTo: 20,
      expectSnr: 5,
    },
    {
      name: 'meshcom node.neighbors',
      input: {
        nodes: new Map([
          [
            3,
            node(3, 38, -107, {
              neighbors: [{ nodeId: 4, snr: 3, lastRxTime: now - 500 }],
            }),
          ],
          [4, node(4, 38.2, -107.2)],
        ]),
        nowMs: now,
      },
      expectFrom: 3,
      expectTo: 4,
      expectSnr: 3,
    },
  ])('$name', ({ input, expectFrom, expectTo, expectSnr }) => {
    const edges = buildMeasuredRfLinkEdges(input);
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({
      fromId: expectFrom,
      toId: expectTo,
      snr: expectSnr,
      directed: true,
    });
  });

  it('drops edges when either endpoint lacks GPS', () => {
    const edges = buildMeasuredRfLinkEdges({
      nodes: new Map([
        [1, node(1, 40, -105)],
        [2, node(2, null, null)],
      ]),
      neighborInfo: new Map([
        [1, { neighbors: [{ nodeId: 2, snr: 1, lastRxTime: now }], timestamp: now }],
      ]),
      nowMs: now,
    });
    expect(edges).toEqual([]);
  });

  it('filters by maxAgeHours', () => {
    const edges = buildMeasuredRfLinkEdges({
      nodes: new Map([
        [1, node(1, 40, -105)],
        [2, node(2, 41, -106)],
      ]),
      neighborInfo: new Map([
        [
          1,
          {
            neighbors: [{ nodeId: 2, snr: 2, lastRxTime: now - 3 * MS_PER_HOUR }],
            timestamp: now,
          },
        ],
      ]),
      nowMs: now,
      maxAgeHours: 1,
    });
    expect(edges).toEqual([]);
  });

  it('keeps NeighborInfo edges when lastRxTime is unix seconds under an hours filter', () => {
    const nowSec = Math.floor(now / 1000);
    const edges = buildMeasuredRfLinkEdges({
      nodes: new Map([
        [1, node(1, 40, -105)],
        [2, node(2, 41, -106)],
      ]),
      neighborInfo: new Map([
        [
          1,
          {
            neighbors: [{ nodeId: 2, snr: 7, lastRxTime: nowSec - 60 }],
            timestamp: now,
          },
        ],
      ]),
      nowMs: now,
      maxAgeHours: 1,
    });
    expect(edges).toHaveLength(1);
    expect(edges[0]?.snr).toBe(7);
  });

  it('builds 0-hop self→peer edges from node SNR when NeighborInfo is empty', () => {
    const edges = buildMeasuredRfLinkEdges({
      nodes: new Map([
        [1, node(1, 40, -105)],
        [2, node(2, 41, -106, { hops_away: 0, snr: 9.5, last_heard: Math.floor(now / 1000) })],
        [3, node(3, 42, -107, { hops_away: 2, snr: 4 })],
      ]),
      selfNodeId: 1,
      nowMs: now,
    });
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({ fromId: 1, toId: 2, snr: 9.5, directed: true });
  });

  it('excludes heard_via_mqtt_only peers from 0-hop fallback', () => {
    const edges = buildMeasuredRfLinkEdges({
      nodes: new Map([
        [1, node(1, 40, -105)],
        [
          2,
          node(2, 41, -106, {
            hops_away: 0,
            snr: 9.5,
            last_heard: Math.floor(now / 1000),
            heard_via_mqtt_only: true,
          }),
        ],
      ]),
      selfNodeId: 1,
      nowMs: now,
    });
    expect(edges).toHaveLength(0);
  });

  it('marks bidirectional pairs as directed=false', () => {
    const edges = buildMeasuredRfLinkEdges({
      nodes: new Map([
        [1, node(1, 40, -105)],
        [2, node(2, 41, -106)],
      ]),
      neighborInfo: new Map([
        [1, { neighbors: [{ nodeId: 2, snr: 8, lastRxTime: now }], timestamp: now }],
        [2, { neighbors: [{ nodeId: 1, snr: 4, lastRxTime: now - 10 }], timestamp: now }],
      ]),
      nowMs: now,
    });
    expect(edges).toHaveLength(1);
    expect(edges[0]?.directed).toBe(false);
    expect(edges[0]?.snr).toBe(6);
  });

  it('caps edge count by freshness', () => {
    const nodes = new Map<number, MeshNode>([[0, node(0, 40, -105)]]);
    const neighbors = [];
    for (let i = 1; i <= 5; i++) {
      nodes.set(i, node(i, 40 + i * 0.01, -105));
      neighbors.push({ nodeId: i, snr: i, lastRxTime: now - i * 1000 });
    }
    const edges = buildMeasuredRfLinkEdges({
      nodes,
      neighborInfo: new Map([[0, { neighbors, timestamp: now }]]),
      nowMs: now,
      maxEdges: 2,
    });
    expect(edges).toHaveLength(2);
    expect(edges[0]?.toId).toBe(1);
  });

  it('bounds directed work before merge under rotating MQTT neighbor floods', () => {
    const nodes = new Map<number, MeshNode>();
    const neighborInfo = new Map<
      number,
      { neighbors: { nodeId: number; snr: number; lastRxTime: number }[]; timestamp: number }
    >();
    for (let reporter = 1; reporter <= 200; reporter++) {
      nodes.set(reporter, node(reporter, 40 + reporter * 0.001, -105));
      const neighbors = [];
      for (let i = 0; i < 400; i++) {
        const peerId = 10_000 + reporter * 500 + i;
        nodes.set(peerId, node(peerId, 41 + i * 0.0001, -106));
        neighbors.push({ nodeId: peerId, snr: 1, lastRxTime: now - i });
      }
      neighborInfo.set(reporter, { neighbors, timestamp: now });
    }
    const edges = buildMeasuredRfLinkEdges({
      nodes,
      neighborInfo,
      nowMs: now,
      maxEdges: 100,
      maxEdgeWork: 250,
    });
    expect(edges.length).toBeLessThanOrEqual(100);
    expect(edges.length).toBeGreaterThan(0);
  });

  it('counts GPS-rejected neighbor rows against the work budget', () => {
    const nodes = new Map<number, MeshNode>();
    const neighborInfo = new Map<
      number,
      { neighbors: { nodeId: number; snr: number; lastRxTime: number }[]; timestamp: number }
    >();
    // Reporters and peers lack GPS, so pushDirected rejects every row — budget must still stop the scan.
    for (let reporter = 1; reporter <= 80; reporter++) {
      nodes.set(reporter, node(reporter, null, null));
      const neighbors = [];
      for (let i = 0; i < 200; i++) {
        const peerId = 50_000 + reporter * 300 + i;
        nodes.set(peerId, node(peerId, null, null));
        neighbors.push({ nodeId: peerId, snr: 1, lastRxTime: now - i });
      }
      neighborInfo.set(reporter, { neighbors, timestamp: now });
    }
    // One plotted pair after the flood would be reachable only if the budget failed to count rejects.
    nodes.set(1, node(1, 40, -105));
    nodes.set(2, node(2, 41, -106));
    neighborInfo.set(1, {
      neighbors: [
        ...Array.from({ length: 200 }, (_, i) => ({
          nodeId: 60_000 + i,
          snr: 1,
          lastRxTime: now - i,
        })),
        { nodeId: 2, snr: 9, lastRxTime: now },
      ],
      timestamp: now + 1,
    });
    const edges = buildMeasuredRfLinkEdges({
      nodes,
      neighborInfo,
      nowMs: now,
      maxEdges: 50,
      maxEdgeWork: 100,
    });
    expect(edges).toHaveLength(0);
  });

  it('counts invalid MeshCore neighbour rows against the work budget', () => {
    const nodes = new Map<number, MeshNode>([
      [1, node(1, 40, -105)],
      [2, node(2, 41, -106)],
    ]);
    const junk = Array.from({ length: 120 }, () => ({
      resolvedNodeId: null as number | null,
      snr: 1,
      heardSecondsAgo: 1,
    }));
    const edges = buildMeasuredRfLinkEdges({
      nodes,
      meshcoreNeighbors: new Map([
        [
          1,
          {
            neighbours: [...junk, { resolvedNodeId: 2, snr: 9, heardSecondsAgo: 0 }],
            fetchedAt: now,
          },
        ],
      ]),
      nowMs: now,
      maxEdges: 10,
      maxEdgeWork: 50,
    });
    expect(edges).toHaveLength(0);
  });
});

describe('mergeDirectedRfEdges', () => {
  it('keeps single direction as directed', () => {
    const input: MeasuredRfLinkEdge[] = [
      {
        fromId: 1,
        toId: 2,
        snr: 1,
        lastRxTime: 10,
        directed: true,
        pairKey: '1-2',
      },
    ];
    expect(mergeDirectedRfEdges(input)[0]?.directed).toBe(true);
  });
});

describe('countUnplottedMapNodes', () => {
  it('counts heard nodes without displayable coords', () => {
    const nodes = new Map([
      [1, node(1, 40, -105)],
      [2, node(2, null, null)],
      [3, node(3, 0, 0)],
    ]);
    expect(countUnplottedMapNodes(nodes)).toBe(2);
  });
});

describe('normalizeRfRxTimeMs', () => {
  const tip = 1_700_000_000_000;

  it('scales unix seconds to milliseconds', () => {
    expect(normalizeRfRxTimeMs(1_700_000_000, tip)).toBe(1_700_000_000_000);
  });

  it('leaves millisecond stamps unchanged and rejects absurd future ms stamps (MAP-05)', () => {
    expect(normalizeRfRxTimeMs(tip - 5000, tip)).toBe(tip - 5000);
    expect(normalizeRfRxTimeMs(tip + 365 * 24 * MS_PER_HOUR, tip)).toBe(0);
  });

  it('falls back to record.timestamp when Meshtastic NeighborInfo lastRxTime is 0 (MAP-05)', () => {
    const edges = buildMeasuredRfLinkEdges({
      nodes: new Map([
        [1, node(1, 40, -105)],
        [2, node(2, 41, -106)],
      ]),
      neighborInfo: new Map([
        [
          1,
          {
            neighbors: [{ nodeId: 2, snr: 6, lastRxTime: 0 }],
            timestamp: tip - 60_000,
          },
        ],
      ]),
      nowMs: tip,
      maxAgeHours: 1,
    });
    expect(edges).toHaveLength(1);
    expect(edges[0]?.snr).toBe(6);
    expect(edges[0]?.lastRxTime).toBe(tip - 60_000);
  });
});
