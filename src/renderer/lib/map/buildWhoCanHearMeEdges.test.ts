import { describe, expect, it } from 'vitest';

import type { MeshNode } from '@/renderer/lib/types';

import { buildWhoCanHearMeEdges } from './buildWhoCanHearMeEdges';

function gpsNode(id: number, overrides: Partial<MeshNode> = {}): MeshNode {
  return {
    node_id: id,
    long_name: `N${id}`,
    short_name: `N${id}`,
    hw_model: 'Test',
    snr: 5,
    battery: 100,
    last_heard: Date.now(),
    latitude: 40 + id * 0.01,
    longitude: -105,
    ...overrides,
  };
}

describe('buildWhoCanHearMeEdges', () => {
  it('returns empty without self GPS', () => {
    const nodes = new Map([[2, gpsNode(2)]]);
    expect(buildWhoCanHearMeEdges({ nodes, selfNodeId: 1 })).toEqual([]);
  });

  it('includes NeighborInfo reporters that list self', () => {
    const selfId = 1;
    const peerId = 2;
    const nodes = new Map([
      [selfId, gpsNode(selfId)],
      [peerId, gpsNode(peerId)],
    ]);
    const edges = buildWhoCanHearMeEdges({
      nodes,
      selfNodeId: selfId,
      neighborInfo: new Map([
        [
          peerId,
          {
            neighbors: [{ nodeId: selfId, snr: 8, lastRxTime: Date.now() }],
          },
        ],
      ]),
    });
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({ fromId: peerId, toId: selfId, snr: 8 });
  });

  it('includes MeshCore neighbour pages that resolve to self', () => {
    const selfId = 10;
    const peerId = 20;
    const nodes = new Map([
      [selfId, gpsNode(selfId)],
      [peerId, gpsNode(peerId)],
    ]);
    const edges = buildWhoCanHearMeEdges({
      nodes,
      selfNodeId: selfId,
      meshcoreNeighbors: new Map([
        [
          peerId,
          {
            neighbours: [{ resolvedNodeId: selfId, snr: 3, heardSecondsAgo: 5 }],
            fetchedAt: Date.now(),
          },
        ],
      ]),
    });
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({ fromId: peerId, toId: selfId });
  });

  it('does not treat local 0-hop RX as peer hear-me evidence', () => {
    const selfId = 1;
    const peerId = 7;
    const nodes = new Map([
      [selfId, gpsNode(selfId)],
      [peerId, gpsNode(peerId, { hops_away: 0, snr: 6 })],
      [8, gpsNode(8, { hops_away: 2, snr: 6 })],
    ]);
    expect(buildWhoCanHearMeEdges({ nodes, selfNodeId: selfId })).toHaveLength(0);
  });

  it('counts inspected neighbor rows against the work budget even when peers lack GPS', () => {
    const selfId = 1;
    const now = Date.now();
    const validPeerId = 999;
    const nodes = new Map([[selfId, gpsNode(selfId)]]);
    const neighborInfo = new Map<
      number,
      { neighbors: { nodeId: number; snr: number; lastRxTime: number }[]; timestamp: number }
    >();
    // 80 GPS-less reporters listing self first: each burns one inspection then breaks.
    for (let reporter = 2; reporter <= 81; reporter++) {
      nodes.set(reporter, gpsNode(reporter, { latitude: null, longitude: null }));
      neighborInfo.set(reporter, {
        neighbors: [{ nodeId: selfId, snr: 1, lastRxTime: now }],
        timestamp: now,
      });
    }
    // GPS-valid reporter after the flood — only reachable if rejects do not consume budget.
    nodes.set(validPeerId, gpsNode(validPeerId));
    neighborInfo.set(validPeerId, {
      neighbors: [{ nodeId: selfId, snr: 8, lastRxTime: now }],
      timestamp: now + 1,
    });

    expect(
      buildWhoCanHearMeEdges({
        nodes,
        selfNodeId: selfId,
        neighborInfo,
        nowMs: now,
        maxEdges: 50,
        maxEdgeWork: 80,
      }),
    ).toHaveLength(0);

    const withBudget = buildWhoCanHearMeEdges({
      nodes,
      selfNodeId: selfId,
      neighborInfo,
      nowMs: now,
      maxEdges: 50,
      maxEdgeWork: 81,
    });
    expect(withBudget).toHaveLength(1);
    expect(withBudget[0]).toMatchObject({ fromId: validPeerId, toId: selfId, snr: 8 });
  });

  it('falls back to record.timestamp when NeighborInfo lastRxTime is 0 under an age filter (MAP-05)', () => {
    const selfId = 1;
    const peerId = 2;
    const now = 1_700_000_000_000;
    const nodes = new Map([
      [selfId, gpsNode(selfId)],
      [peerId, gpsNode(peerId)],
    ]);
    const edges = buildWhoCanHearMeEdges({
      nodes,
      selfNodeId: selfId,
      neighborInfo: new Map([
        [
          peerId,
          {
            neighbors: [{ nodeId: selfId, snr: 7, lastRxTime: 0 }],
            timestamp: now - 30_000,
          },
        ],
      ]),
      nowMs: now,
      maxAgeHours: 1,
    });
    expect(edges).toHaveLength(1);
    expect(edges[0]?.lastRxTime).toBe(now - 30_000);
  });
});
