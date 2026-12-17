import { describe, expect, it } from 'vitest';

import {
  buildMeshcoreObservationAnalytics,
  type MeshcoreObservedPacket,
  resolveObservationRelays,
} from './meshcoreObservationAnalytics';
import type { MeshNode } from './types';

function node(nodeId: number, name: string, overrides: Partial<MeshNode> = {}): MeshNode {
  return {
    node_id: nodeId,
    long_name: name,
    short_name: name.slice(0, 4),
    hw_model: 'Repeater',
    battery: 100,
    snr: 5,
    rssi: -90,
    last_heard: 100,
    latitude: 39.7,
    longitude: -105,
    favorited: false,
    hops_away: 0,
    ...overrides,
  };
}

function packet(overrides: Partial<MeshcoreObservedPacket> = {}): MeshcoreObservedPacket {
  return {
    ts: 900_000,
    snr: 4,
    rssi: -100,
    raw: new Uint8Array(40),
    routeTypeString: 'Flood',
    payloadTypeString: 'TXT_MSG',
    hopCount: 2,
    pathBytes: [],
    pathHashSizeBytes: 1,
    fromNodeId: 1,
    advertName: null,
    advertTimestampSec: null,
    ...overrides,
  };
}

describe('resolveObservationRelays', () => {
  it('resolves one-byte relay hashes from known public keys', () => {
    const keyA = new Uint8Array(32);
    keyA[0] = 0xaa;
    const keyB = new Uint8Array(32);
    keyB[0] = 0xbb;
    const relays = resolveObservationRelays(
      { pathBytes: [0xaa, 0xbb], pathHashSizeBytes: 1 },
      [
        { node_id: 2, last_heard: 10 },
        { node_id: 3, last_heard: 20 },
      ],
      new Map([
        [2, keyA],
        [3, keyB],
      ]),
    );
    expect(relays).toEqual([2, 3]);
  });

  it('preserves gaps for unresolved hops so links are not invented across them', () => {
    const keyA = new Uint8Array(32);
    keyA[0] = 0xaa;
    const keyB = new Uint8Array(32);
    keyB[0] = 0xbb;
    const relays = resolveObservationRelays(
      { pathBytes: [0xaa, 0xcc, 0xbb], pathHashSizeBytes: 1 },
      [
        { node_id: 2, last_heard: 10 },
        { node_id: 3, last_heard: 20 },
      ],
      new Map([
        [2, keyA],
        [3, keyB],
      ]),
    );
    expect(relays).toEqual([2, null, 3]);
  });
});

describe('buildMeshcoreObservationAnalytics', () => {
  const nodes = new Map([
    [1, node(1, 'Sender', { hw_model: 'Chat', latitude: 40, longitude: -105 })],
    [2, node(2, 'Relay A', { public_key_hex: 'aa' + '00'.repeat(31) })],
    [3, node(3, 'Relay B', { public_key_hex: 'bb' + '00'.repeat(31) })],
  ]);

  it('aggregates traffic, hops, hashes, sizes, talkers, links and SNR in-window', () => {
    const result = buildMeshcoreObservationAnalytics({
      nowMs: 1_000_000,
      windowMs: 15 * 60_000,
      nodes,
      ourPosition: { lat: 39.7, lon: -105 },
      packets: [
        packet({ pathBytes: [0xaa, 0xbb], fromNodeId: 1, snr: 6 }),
        packet({
          ts: 850_000,
          pathBytes: [0xaa],
          routeTypeString: 'Direct',
          payloadTypeString: 'ADVERT',
          hopCount: 0,
          advertName: 'Relay A',
          snr: 2,
        }),
        packet({ ts: 99_999, pathBytes: [0xaa] }), // outside 15-minute window
      ],
    });
    expect(result.total).toBe(2);
    expect(result.floodCount).toBe(1);
    expect(result.directCount).toBe(1);
    expect(result.trafficMix.map((row) => row.key)).toEqual(['TXT_MSG', 'ADVERT']);
    expect(result.hops.find((row) => row.key === '2')?.count).toBe(1);
    expect(result.hashSizes[0]).toMatchObject({ key: '1 B', count: 2 });
    expect(result.packetSizes.find((row) => row.key === '32–63 B')?.count).toBe(2);
    expect(result.talkers[0]).toMatchObject({ nodeId: 1, count: 2, floodCount: 1 });
    expect(result.adverts[0]).toMatchObject({ name: 'Relay A', count: 1, hops: 0 });
    expect(result.repeatersHeard.map((row) => row.nodeId).sort()).toEqual([2, 3]);
    expect(result.links).toEqual([{ from: 2, to: 3, count: 1 }]);
    expect(result.signals[0]).toMatchObject({ nodeId: 1, samples: 2, min: 2, max: 6, latest: 6 });
    expect(result.dx[0]?.nodeId).toBe(1);
    expect(result.dx[0]?.distanceKm).toBeGreaterThan(30);
  });

  it('flags a sender whose observed path changes', () => {
    const result = buildMeshcoreObservationAnalytics({
      nowMs: 1_000_000,
      windowMs: 60 * 60_000,
      nodes,
      packets: [
        packet({ ts: 950_000, pathBytes: [0xaa] }),
        packet({ ts: 960_000, pathBytes: [0xbb] }),
      ],
    });
    expect(result.routeFlap[0]).toMatchObject({ nodeId: 1, paths: 2, routeChanges: 1 });
  });

  it('does not count unknown route types as direct traffic', () => {
    const result = buildMeshcoreObservationAnalytics({
      nowMs: 1_000_000,
      windowMs: 60 * 60_000,
      nodes,
      packets: [packet({ routeTypeString: null })],
    });
    expect(result.total).toBe(1);
    expect(result.floodCount).toBe(0);
    expect(result.directCount).toBe(0);
  });

  it('buckets 7+ hops, skips self-links, guards DX against multi-hop direct packets, and counts chronological route flaps', () => {
    const result = buildMeshcoreObservationAnalytics({
      nowMs: 1_000_000,
      windowMs: 60 * 60_000,
      nodes,
      ourPosition: { lat: 39.7, lon: -105 },
      packets: [
        packet({ ts: 900_000, hopCount: 8, pathBytes: [0xaa, 0xaa], fromNodeId: 1 }),
        packet({ ts: 910_000, hopCount: 1, pathBytes: [0xbb], fromNodeId: 1 }),
        packet({ ts: 920_000, hopCount: 2, pathBytes: [0xaa, 0xaa], fromNodeId: 1 }),
        // Direct-routed non-advert with hopCount=0 must not be logged as direct RF DX.
        packet({
          ts: 930_000,
          routeTypeString: 'Direct',
          payloadTypeString: 'TXT_MSG',
          hopCount: 0,
          fromNodeId: 1,
        }),
      ],
    });
    expect(result.hops.find((row) => row.key === '7+')?.count).toBe(1);
    expect(result.links).toEqual([]);
    expect(result.dx).toEqual([]);
    // 900k (aa.aa) -> 910k (bb) -> 920k (aa.aa) -> 930k () = 3 chronological transitions
    expect(result.routeFlap[0]).toMatchObject({ nodeId: 1, paths: 3, routeChanges: 3 });
  });
});
