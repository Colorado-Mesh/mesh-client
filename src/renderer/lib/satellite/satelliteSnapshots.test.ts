import { describe, expect, it } from 'vitest';

import type { ChatMessage, MeshNode } from '@/renderer/lib/types';

import {
  buildChatSnapshot,
  buildMapSnapshot,
  buildNomadSnapshot,
  buildReticulumMapSnapshot,
  buildRoomsSnapshot,
  buildRrcSnapshot,
  readChatSnapshot,
  readMapSnapshot,
  readNomadSnapshot,
  readReticulumMapSnapshot,
  readRoomsSnapshot,
  readRrcSnapshot,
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

describe('map snapshots', () => {
  it('filters unpositioned nodes, clips node and packet collections, and validates positions', () => {
    const nodes = new Map<number, MeshNode>();
    nodes.set(1, node(1));
    nodes.set(2, { ...node(2), latitude: null });
    nodes.set(3, { ...node(3), latitude: 0, longitude: 0 });
    nodes.set(4, { ...node(4), latitude: 40, longitude: -105, rssi: -80, role: 2, hops_away: 3 });
    const snapshot = buildMapSnapshot({
      kind: 'mapOverview',
      protocol: 'meshtastic',
      myNodeNum: 1,
      ourPosition: { lat: 40, lon: -105, source: 'device', accuracyM: 5 } as never,
      nodes,
      packets: [{ ts: 1, fromNodeId: 2 }],
    });
    expect(snapshot.nodes.map((entry) => entry.node_id)).toEqual([1, 4]);
    expect(snapshot.ourPosition).toEqual({ lat: 40, lon: -105, source: 'device' });
    expect(snapshot.packets).toEqual([]);
    expect(readMapSnapshot(snapshot, 'mapOverview')).toEqual(snapshot);
    expect(readMapSnapshot({ ...snapshot, kind: 'other' }, 'mapOverview')).toBeNull();
    expect(readMapSnapshot({ ...snapshot, protocol: 'reticulum' }, 'mapOverview')).toBeNull();
    expect(readMapSnapshot({ ...snapshot, nodes: 'bad' }, 'mapOverview')).toBeNull();
    expect(
      readMapSnapshot(
        { ...snapshot, ourPosition: { lat: 1, lon: 2, source: 'bad' } },
        'mapOverview',
      )?.ourPosition,
    ).toBeNull();
  });

  it('keeps only valid radar packets and rejects invalid packet fields', () => {
    const snapshot = buildMapSnapshot({
      kind: 'mapRadar',
      protocol: 'meshcore',
      myNodeNum: 1,
      ourPosition: { lat: Number.NaN, lon: 2, source: 'device' } as never,
      nodes: new Map([[1, node(1)]]),
      packets: [
        { ts: 1, fromNodeId: 7 },
        { ts: Number.NaN, fromNodeId: 8 },
        { ts: 3, fromNodeId: 9.5 },
        { ts: 4 },
      ],
    });
    expect(snapshot.ourPosition).toBeNull();
    expect(snapshot.packets).toEqual([
      { ts: 1, fromNodeId: 7 },
      { ts: 3, fromNodeId: null },
      { ts: 4, fromNodeId: null },
    ]);
    expect(readMapSnapshot(snapshot, 'mapRadar')?.packets).toEqual(snapshot.packets);
  });

  it('builds and reads Reticulum map snapshots with marker defaults and caps', () => {
    const markers = Array.from({ length: 501 }, (_, index) => ({
      discoveryHash: `hash-${index}`,
      name: `Name ${index}`,
      interfaceType: 'tcp',
      latitude: 1,
      longitude: 2,
      reachable: index % 2 === 0,
      peerHash: index === 0 ? 'peer' : null,
    }));
    const snapshot = buildReticulumMapSnapshot({
      identityId: 'id',
      stackConfigured: true,
      markers,
    });
    expect(snapshot.markers).toHaveLength(500);
    expect(readReticulumMapSnapshot(snapshot)).toEqual(snapshot);
    expect(readReticulumMapSnapshot({ ...snapshot, markers: 'no' })).toBeNull();
    const raw = {
      kind: 'reticulumMap',
      markers: [
        { discoveryHash: 'a', latitude: 1, longitude: 2 },
        { discoveryHash: 'b', latitude: 1, longitude: 2, reachable: true, peerHash: 'p' },
        { discoveryHash: 'bad', latitude: Infinity, longitude: 2 },
        { latitude: 1, longitude: 2 },
        null,
      ],
    };
    expect(readReticulumMapSnapshot(raw)).toEqual({
      kind: 'reticulumMap',
      identityId: null,
      stackConfigured: false,
      markers: [
        {
          discoveryHash: 'a',
          name: 'a',
          interfaceType: '',
          latitude: 1,
          longitude: 2,
          reachable: false,
          peerHash: null,
        },
        {
          discoveryHash: 'b',
          name: 'b',
          interfaceType: '',
          latitude: 1,
          longitude: 2,
          reachable: true,
          peerHash: 'p',
        },
      ],
    });
  });
});

describe('chat and room message sanitization', () => {
  it('keeps arbitrary message metadata, clips previews and errors, and sanitizes read input', () => {
    const rich: ChatMessage = {
      ...message(1),
      payload: 'hi',
      sender_name: 'n'.repeat(200),
      receivedAt: 2,
      status: 'acked',
      mqttStatus: 'failed',
      packetId: 3,
      emoji: 4,
      replyId: 5,
      to: 6,
      receivedVia: 'rf+tcp',
      replyPreviewText: 'r'.repeat(200),
      replyPreviewSender: 's'.repeat(200),
      roomServerId: 7,
      channelKey: 'key',
      reticulum_sender_hash: 'a',
      reticulum_destination_hash: 'b',
      reticulum_message_hash: 'c',
      reticulum_reply_to_hash: 'd',
      error: 'e'.repeat(300),
    };
    const snapshot = buildChatSnapshot({
      protocol: 'reticulum',
      identityId: 'ident',
      myNodeNum: 1,
      ownNodeIds: [1, 0, -1, 2.5, 3],
      messages: [rich],
      channels: Array.from({ length: 65 }, (_, index) => ({ index, name: `c${index}`.repeat(40) })),
      nodes: new Map([
        [1, node(1)],
        [6, node(6)],
      ]),
      isConnected: true,
      isMqttOnly: true,
      connectionType: 'tcp',
      dmOnlyChat: true,
      channelSendBlockedUntilDump: true,
    });
    const kept = snapshot.messages[0];
    expect(kept.sender_name).toHaveLength(128);
    expect(kept.replyPreviewText).toHaveLength(80);
    expect(kept.replyPreviewSender).toHaveLength(128);
    expect(kept.error).toHaveLength(240);
    expect(snapshot.ownNodeIds).toEqual([1, 3]);
    expect(snapshot.channels).toHaveLength(64);
    expect(snapshot.channels[0]?.name).toHaveLength(64);
    expect(snapshot.isMqttOnly).toBe(true);
    expect(snapshot.connectionType).toBe('tcp');

    const read = readChatSnapshot({
      ...snapshot,
      messages: [
        rich,
        { ...rich, status: 'unknown', mqttStatus: 'unknown', receivedVia: 'udp' },
        {
          ...rich,
          receivedVia: 'ble+network',
          sender_id: 1,
          sender_name: 'x',
          payload: 'y',
          channel: 0,
          timestamp: 1,
        },
        { sender_id: 'bad' },
        null,
      ],
      ownNodeIds: [1, 'bad', -1],
      channels: [{ index: 1, name: 'ok' }, { index: 'bad', name: 'no' }, null],
      connectionType: 'bogus',
    });
    expect(read).not.toBeNull();
    expect(read!.messages).toHaveLength(3);
    expect(read!.messages[1].status).toBeUndefined();
    expect(read!.messages[1].receivedVia).toBeUndefined();
    expect(read!.messages[2].receivedVia).toBe('ble+network');
    expect(read!.ownNodeIds).toEqual([1]);
    expect(read!.channels).toEqual([{ index: 1, name: 'ok' }]);
    expect(read!.connectionType).toBeNull();
  });

  it('rejects malformed chat, rooms, and map snapshots', () => {
    expect(readChatSnapshot(null)).toBeNull();
    expect(readChatSnapshot({ kind: 'chat', messages: [] })).toBeNull();
    expect(
      readRoomsSnapshot({ kind: 'rooms', myNodeNum: 1, nodes: [], messages: [] }),
    ).not.toBeNull();
    expect(
      readRoomsSnapshot({ kind: 'rooms', myNodeNum: 1, nodes: null, messages: [] }),
    ).toBeNull();
    expect(
      readRoomsSnapshot({ kind: 'rooms', myNodeNum: Infinity, nodes: [], messages: [] }),
    ).toBeNull();
    expect(readNomadSnapshot(null)).toBeNull();
  });

  it('prefers room messages when present and falls back to all messages when empty', () => {
    const roomMessage = { ...message(1), roomServerId: 9 };
    const plain = message(2);
    const roomSnapshot = buildRoomsSnapshot({
      identityId: 'id',
      myNodeNum: 1,
      isConnected: false,
      selectedRoomId: 9,
      sessions: [{ nodeId: 9, role: 'admin' }],
      nodes: new Map([[9, { ...node(9), hw_model: 'Room' }]]),
      messages: [plain, roomMessage],
    });
    expect(roomSnapshot.messages.map((entry) => entry.id)).toEqual([1]);
    expect(roomSnapshot.selectedRoomId).toBe(9);
    expect(
      buildRoomsSnapshot({
        myNodeNum: 1,
        isConnected: true,
        selectedRoomId: Number.NaN,
        sessions: [{ nodeId: 9, role: 'admin' }],
        nodes: new Map(),
        messages: [plain],
      }).messages.map((entry) => entry.id),
    ).toEqual([2]);
    expect(
      readRoomsSnapshot({
        ...roomSnapshot,
        selectedRoomId: Infinity,
        sessions: [{ nodeId: 9, role: 'admin' }, null],
      })?.sessions,
    ).toEqual([{ nodeId: 9, role: 'admin' }]);
    expect(readRoomsSnapshot({ ...roomSnapshot, selectedRoomId: -1 })?.selectedRoomId).toBe(-1);
  });
});

describe('RRC snapshot normalization', () => {
  it('clips and filters RRC fields, rooms, members, listed rooms and sessions', () => {
    const snapshot = buildRrcSnapshot({
      identityId: 'id',
      hubDestHash: 'hub',
      hubName: 'h'.repeat(300),
      room: 'Room',
      status: 'connected',
      nickname: 'nick',
      muted: true,
      localIdentityHash: 'local',
      sidecarRunning: true,
      capabilities: { direct_notice: true, action: true, resource_envelope: true },
      limits: { max_nick_bytes: 32, max_room_name_bytes: 64, max_msg_body_bytes: null },
      hubs: [
        {
          destination_hash: 'hub',
          display_name: 'Hub',
          favorited: true,
          source: 'manual',
          hops: 2,
          announce_stamped: false,
        },
      ],
      rooms: [
        {
          name: 'room',
          topic: 'topic',
          member_count: 2,
          members: [
            { identity_hash: 'a', nickname: 'A' },
            { identity_hash: 'b', nickname: null },
          ],
        },
      ],
      listedRooms: [{ name: 'listed', topic: null }],
      sessions: [{ hub: 'hub', status: 'joined', hubName: 'Hub', activeRoom: 'Room' }],
      unreadByRoom: { room: 3 },
      unreadByHub: { hub: 4 },
      messages: [
        {
          id: 'm1',
          room: 'room',
          kind: 'action',
          body: 'waves',
          nickname: 'nick',
          timestamp: 5,
          sender_hash: 's',
          react_to: 'r',
          react_op: 1,
        },
        {
          id: 'm2',
          room: 'room',
          kind: 'msg',
          body: 'hello',
          nickname: null,
          timestamp: 6,
          sender_hash: null,
          react_to: null,
          react_op: 0,
        },
      ],
    });
    expect(snapshot.hubName).toHaveLength(128);
    expect(snapshot.rooms[0]?.members).toHaveLength(2);
    expect(snapshot.rooms[0]?.members[1]?.nickname).toBeNull();
    expect(snapshot.messages[1]?.react_op).toBe(0);
    expect(readRrcSnapshot(snapshot)).toEqual(snapshot);
    expect(readRrcSnapshot({ ...snapshot, kind: 'nomad' })).toBeNull();
    expect(readRrcSnapshot({ ...snapshot, messages: 'no' })).toBeNull();
  });

  it('sanitizes hostile readRrcSnapshot input and drops malformed entries', () => {
    const read = readRrcSnapshot({
      kind: 'rrc',
      messages: [
        { id: 'm', body: 'ok', kind: 'weird', room: 5, timestamp: NaN, react_op: 2 },
        { id: 'x' },
        null,
      ],
      hubs: [
        { destination_hash: 'h', announce_stamped: true, hops: 2 },
        { destination_hash: 5 },
        null,
      ],
      rooms: [
        { name: 'r', members: [{ identity_hash: 'i', nickname: 4 }, { identity_hash: 3 }, null] },
        { name: 3 },
        null,
      ],
      listedRooms: [{ name: 'l' }, { name: 5 }, null],
      sessions: [{ hub: 'h' }, { hub: 5 }, null],
      capabilities: { direct_notice: true, action: 'yes' },
      limits: { max_msg_body_bytes: 100 },
      unreadByRoom: { a: 1, b: 'bad' },
      unreadByHub: null,
    });
    expect(read).not.toBeNull();
    expect(read!.messages).toHaveLength(1);
    expect(read!.messages[0]).toMatchObject({
      id: 'm',
      kind: 'msg',
      room: '',
      timestamp: 0,
      react_op: null,
    });
    expect(read!.hubs).toEqual([
      {
        destination_hash: 'h',
        display_name: null,
        favorited: false,
        source: null,
        hops: 2,
        announce_stamped: true,
      },
    ]);
    expect(read!.rooms).toEqual([
      {
        name: 'r',
        topic: null,
        member_count: 0,
        members: [{ identity_hash: 'i', nickname: null }],
      },
    ]);
    expect(read!.listedRooms).toEqual([{ name: 'l', topic: null }]);
    expect(read!.sessions).toEqual([
      { hub: 'h', status: 'disconnected', hubName: null, activeRoom: null },
    ]);
    expect(read!.capabilities).toEqual({
      direct_notice: true,
      action: false,
      resource_envelope: false,
    });
    expect(read!.limits).toEqual({
      max_nick_bytes: null,
      max_room_name_bytes: null,
      max_msg_body_bytes: 100,
    });
    expect(read!.unreadByRoom).toEqual({ a: 1 });
    expect(read!.unreadByHub).toEqual({});
  });
});

describe('Nomad snapshot normalization', () => {
  it('clips content and reads fallbacks for hostile Nomad input', () => {
    const snapshot = buildNomadSnapshot({
      hash: 'hash',
      path: '',
      content: 'c'.repeat(300 * 1024),
      fitWidth: false,
      displayName: 'Name',
      contentType: 'text/plain',
      hops: 2,
      urlBar: 'nomad://hash/page.mu',
      canGoBack: true,
      canGoForward: true,
      favorited: true,
      identifying: true,
      sidecarRunning: true,
      nodes: [
        { destination_hash: ' h ', display_name: '  ', hops: 1 },
        { destination_hash: 'h', display_name: 'dup' },
      ],
    });
    expect(snapshot.path).toBe('/');
    expect(snapshot.content).toHaveLength(256 * 1024);
    expect(snapshot.nodes).toEqual([{ hash: 'h', name: 'h', favorited: false, hops: 1 }]);
    const read = readNomadSnapshot({
      kind: 'nomad',
      nodes: [
        { hash: ' a ', name: '  ', hops: 1 },
        { hash: 'b', name: 'B' },
        { hash: '' },
        { hash: 5 },
        null,
      ],
      content: 5,
      fitWidth: false,
    });
    expect(read).toMatchObject({
      hash: null,
      path: '/',
      content: null,
      fitWidth: false,
      nodes: [
        { hash: 'a', name: 'a', favorited: false, hops: 1 },
        { hash: 'b', name: 'B', favorited: false, hops: null },
      ],
    });
  });
});
