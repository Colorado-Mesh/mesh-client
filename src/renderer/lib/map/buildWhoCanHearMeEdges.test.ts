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

  it('includes 0-hop peers with SNR as hear-me evidence', () => {
    const selfId = 1;
    const peerId = 7;
    const nodes = new Map([
      [selfId, gpsNode(selfId)],
      [peerId, gpsNode(peerId, { hops_away: 0, snr: 6 })],
      [8, gpsNode(8, { hops_away: 2, snr: 6 })],
    ]);
    const edges = buildWhoCanHearMeEdges({ nodes, selfNodeId: selfId });
    expect(edges).toHaveLength(1);
    expect(edges[0]).toMatchObject({ fromId: peerId, toId: selfId, snr: 6 });
  });

  it('excludes heard_via_mqtt_only from 0-hop hear-me fallback', () => {
    const selfId = 1;
    const peerId = 7;
    const nodes = new Map([
      [selfId, gpsNode(selfId)],
      [peerId, gpsNode(peerId, { hops_away: 0, snr: 6, heard_via_mqtt_only: true })],
    ]);
    expect(buildWhoCanHearMeEdges({ nodes, selfNodeId: selfId })).toHaveLength(0);
  });
});
