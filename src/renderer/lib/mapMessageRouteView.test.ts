import { describe, expect, it } from 'vitest';

import { buildChatMessageRouteMapView } from './chatMessageRouteView';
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
    latitude: 39,
    longitude: -105,
    favorited: false,
    hops_away: 0,
    ...overrides,
  };
}

describe('buildChatMessageRouteMapView', () => {
  it('keeps every candidate for an ambiguous MeshCore hash', () => {
    const nodes = new Map([
      [2, node(2, 'North', { public_key_hex: 'aa11' + '00'.repeat(30), last_heard: 50 })],
      [3, node(3, 'South', { public_key_hex: 'aa22' + '00'.repeat(30), last_heard: 90 })],
    ]);
    const view = buildChatMessageRouteMapView({ status: 'floodPath', hashes: ['AA'] }, nodes, {
      myNodeNum: 9,
      senderId: 1,
      senderName: 'Alex',
    });
    expect(view.kind).toBe('route');
    if (view.kind !== 'route') return;
    expect(view.steps.map((step) => step.kind)).toEqual(['sender', 'relay', 'self']);
    const relay = view.steps[1];
    expect(relay.candidates.map((candidate) => candidate.nodeId).sort()).toEqual([2, 3]);
    expect(relay.candidates.every((candidate) => candidate.name.length > 0)).toBe(true);
    expect(relay.preferredNodeId).toBe(3);
  });

  it('matches MeshCom digipeater callsigns to contacts', () => {
    const nodes = new Map([
      [7, node(7, 'OE1ABC-1', { hw_model: 'Companion', short_name: 'OE1ABC-1' })],
    ]);
    const view = buildChatMessageRouteMapView(
      { status: 'digipeaterPath', callsigns: ['OE1ABC-1'] },
      nodes,
      { myNodeNum: 9, senderId: 1, senderName: 'Alex' },
    );
    expect(view.kind).toBe('route');
    if (view.kind !== 'route') return;
    expect(view.steps[1]?.candidates).toEqual([{ nodeId: 7, name: 'OE1ABC-1' }]);
  });

  it('keeps all Meshtastic last-relay candidates', () => {
    const nodes = new Map([
      [0x12, node(0x12, 'Direct', { hops_away: 0, last_heard: 10 })],
      [0x112, node(0x112, 'Remote', { hops_away: 3, last_heard: 99 })],
    ]);
    const view = buildChatMessageRouteMapView({ status: 'lastRelay', relayByte: 0x12 }, nodes, {
      myNodeNum: 9,
      senderId: 1,
      senderName: 'Alex',
    });
    expect(view.kind).toBe('route');
    if (view.kind !== 'route') return;
    expect(view.steps.map((step) => step.kind)).toEqual(['sender', 'relay', 'relay', 'self']);
    const relay = view.steps[2];
    expect(relay.candidates.map((candidate) => candidate.nodeId)).toEqual([0x12, 0x112]);
    expect(relay.preferredNodeId).toBe(0x12);
  });

  it('returns unavailable when the capture cannot name a route', () => {
    expect(
      buildChatMessageRouteMapView({ status: 'unavailable', reason: 'notCaptured' }, new Map(), {
        myNodeNum: 9,
        senderId: 1,
        senderName: 'Alex',
      }),
    ).toEqual({ kind: 'unavailable' });
  });
});
