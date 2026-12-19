import { describe, expect, it } from 'vitest';

import type { ChatMessage, MeshNode } from '@/renderer/lib/types';

import {
  buildChatSnapshot,
  buildNomadSnapshot,
  buildRoomsSnapshot,
  buildRrcSnapshot,
  readChatSnapshot,
  readNomadSnapshot,
  readRoomsSnapshot,
  SATELLITE_CHAT_MESSAGE_LIMIT,
  selectRoomsSnapshotNodes,
} from './satelliteSnapshots';

function message(index: number): ChatMessage {
  return {
    id: index,
    sender_id: 1,
    sender_name: 'Ada',
    payload: 'x'.repeat(5_000),
    channel: 0,
    timestamp: index,
  };
}

function node(id: number): MeshNode {
  return {
    node_id: id,
    long_name: 'Node',
    short_name: 'ND',
    hw_model: 'T-Beam',
    snr: 1,
    battery: 50,
    last_heard: 1,
    latitude: 1,
    longitude: 2,
  };
}

describe('buildRrcSnapshot', () => {
  it('keeps the selected hub inside the 120-hub snapshot limit', () => {
    const hubs = Array.from({ length: 121 }, (_, index) => ({
      destination_hash: index.toString(16).padStart(32, '0'),
      display_name: `Hub ${index}`,
      favorited: false,
      source: 'discovered',
      hops: 1,
      announce_stamped: index !== 120,
    }));
    const selected = hubs[120];
    const snapshot = buildRrcSnapshot({
      hubDestHash: selected.destination_hash,
      hubName: selected.display_name,
      room: null,
      status: 'idle',
      nickname: null,
      muted: false,
      hubs,
      messages: [],
    });
    expect(snapshot.hubs).toHaveLength(120);
    expect(snapshot.hubs.some((hub) => hub.destination_hash === selected.destination_hash)).toBe(
      true,
    );
    expect(
      snapshot.hubs.find((hub) => hub.destination_hash === selected.destination_hash)
        ?.announce_stamped,
    ).toBe(false);
  });
});

describe('buildRoomsSnapshot', () => {
  it('carries the selected room id for pop-out restore', () => {
    const room = {
      ...node(42),
      hw_model: 'Room',
      long_name: 'Ops',
    } satisfies MeshNode;
    const snapshot = buildRoomsSnapshot({
      myNodeNum: 1,
      isConnected: true,
      selectedRoomId: 42,
      nodes: new Map([[42, room]]),
      messages: [],
    });
    expect(snapshot.selectedRoomId).toBe(42);
    expect(readRoomsSnapshot(snapshot)?.selectedRoomId).toBe(42);
    expect(snapshot.sessions).toEqual([]);
  });

  it('copies login roles and drops passwords and unknown roles', () => {
    const snapshot = buildRoomsSnapshot({
      myNodeNum: 1,
      isConnected: true,
      selectedRoomId: 42,
      sessions: [
        { nodeId: 42, role: 'readwrite' },
        { nodeId: 7, role: 'readonly' },
        { nodeId: 8, role: 'none' },
        { nodeId: 0, role: 'admin' },
      ],
      nodes: new Map(),
      messages: [],
    });
    expect(snapshot.sessions).toEqual([
      { nodeId: 42, role: 'readwrite' },
      { nodeId: 7, role: 'readonly' },
    ]);
    expect(JSON.stringify(snapshot)).not.toContain('password');
    expect(readRoomsSnapshot(snapshot)?.sessions).toEqual(snapshot.sessions);
  });

  it('prioritizes room servers before the node cap', () => {
    const nodes = new Map<number, MeshNode>();
    for (let i = 1; i <= 800; i += 1) {
      nodes.set(i, { ...node(i), hw_model: 'T-Beam' });
    }
    const loggedIn = { ...node(42), hw_model: 'Room', long_name: 'Logged in' } satisfies MeshNode;
    nodes.set(42, loggedIn);
    const roomServer = {
      ...node(900),
      hw_model: 'Room',
      long_name: 'Late room',
    } satisfies MeshNode;
    nodes.set(900, roomServer);
    const out = selectRoomsSnapshotNodes(nodes, {
      selectedRoomId: 900,
      sessions: [{ nodeId: 42, role: 'readwrite' }],
    });
    expect(out).toHaveLength(800);
    expect(out.some((n) => n.node_id === 900 && n.hw_model === 'Room')).toBe(true);
    expect(out.some((n) => n.node_id === 42 && n.hw_model === 'Room')).toBe(true);
  });
});

describe('buildNomadSnapshot', () => {
  it('keeps favourites ahead of announces for the pop-out directory', () => {
    const snapshot = buildNomadSnapshot({
      hash: null,
      path: '/',
      content: null,
      fitWidth: true,
      nodes: [
        { destination_hash: 'ann', display_name: 'Announce only', favorited: false, hops: 2 },
        { destination_hash: 'fav', display_name: 'Starred', favorited: true },
        { destination_hash: '  ', display_name: 'blank' },
      ],
    });
    expect(snapshot.nodes).toEqual([
      { hash: 'fav', name: 'Starred', favorited: true, hops: null },
      { hash: 'ann', name: 'Announce only', favorited: false, hops: 2 },
    ]);
    expect(readNomadSnapshot(snapshot)?.nodes).toEqual(snapshot.nodes);
    expect(readNomadSnapshot({ kind: 'nomad' })?.nodes).toEqual([]);
  });
});

describe('buildChatSnapshot', () => {
  it('keeps the latest messages and clips payload text', () => {
    const messages = Array.from({ length: SATELLITE_CHAT_MESSAGE_LIMIT + 25 }, (_, index) =>
      message(index),
    );
    const snapshot = buildChatSnapshot({
      protocol: 'meshtastic',
      myNodeNum: 1,
      messages,
      channels: [{ index: 0, name: 'Primary' }],
      nodes: new Map([[1, node(1)]]),
      isConnected: true,
    });
    expect(snapshot.messages).toHaveLength(SATELLITE_CHAT_MESSAGE_LIMIT);
    expect(snapshot.messages[0]?.id).toBe(25);
    expect(snapshot.messages[0]?.payload).toHaveLength(2_000);
    expect(snapshot.nodes.map((entry) => entry.node_id)).toContain(1);
  });

  it('does not carry the docked parked-tab composer flag into the pop-out', () => {
    const snapshot = buildChatSnapshot({
      protocol: 'meshcore',
      myNodeNum: 1,
      messages: [],
      channels: [],
      nodes: new Map(),
      isConnected: false,
    });
    expect(snapshot).not.toHaveProperty('composerDisabled');
    const read = readChatSnapshot({ ...snapshot, composerDisabled: true });
    expect(read).not.toHaveProperty('composerDisabled');
  });

  it('carries the channel dump send gate into the pop-out snapshot', () => {
    const snapshot = buildChatSnapshot({
      protocol: 'meshcore',
      myNodeNum: 1,
      messages: [],
      channels: [{ index: 0, name: 'Public' }],
      nodes: new Map(),
      isConnected: true,
      channelSendBlockedUntilDump: true,
    });
    expect(snapshot.channelSendBlockedUntilDump).toBe(true);
    expect(readChatSnapshot(snapshot)?.channelSendBlockedUntilDump).toBe(true);
    expect(
      readChatSnapshot({ ...snapshot, channelSendBlockedUntilDump: false })
        ?.channelSendBlockedUntilDump,
    ).toBe(false);
  });
});
