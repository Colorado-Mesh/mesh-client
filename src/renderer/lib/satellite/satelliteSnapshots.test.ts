import { describe, expect, it } from 'vitest';

import type { ChatMessage, MeshNode } from '@/renderer/lib/types';

import {
  buildChatSnapshot,
  buildRoomsSnapshot,
  readRoomsSnapshot,
  SATELLITE_CHAT_MESSAGE_LIMIT,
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
});
