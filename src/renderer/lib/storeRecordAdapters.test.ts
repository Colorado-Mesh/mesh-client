import { describe, expect, it } from 'vitest';

import { MESHTASTIC_BROADCAST_NODE_NUM } from '@/shared/nodeNameUtils';

import type { MessageRecord } from '../stores/messageStore';
import type { NodeRecord } from '../stores/nodeStore';
import { nextChatReceivedAt, resetChatReceiptClockForTests } from './chatReceiveOrder';
import { MAX_MESH_NEIGHBOR_ENTRIES, MAX_MESH_NEIGHBOR_REPORTERS } from './meshNeighborLimits';
import {
  chatMessageToMessageRecord,
  groupChatReactionsByParentKey,
  meshNodeToNodeRecord,
  messageRecordsToChatMessages,
  messageRecordToChatMessage,
  neighborInfoEventsToRecordMap,
  nodeRecordsToMeshNodeMap,
  nodeRecordToMeshNode,
  resetNodeRecordsToMeshNodeMapCacheForTests,
  reticulumDbRowToMessageRecord,
} from './storeRecordAdapters';
import type { ChatMessage, MeshNode } from './types';

describe('store record adapters (merge precedence)', () => {
  it('round-trips Mesh Beacon display metadata', () => {
    const msg: ChatMessage = {
      sender_id: 5,
      sender_name: 'Peer',
      payload: 'beacon',
      channel: 0,
      timestamp: 1,
      meshBeacon: { source: 'port37', offerChannelName: 'Ops', offerPreset: 0 },
    };
    const record = chatMessageToMessageRecord(msg);
    expect(record.meshBeacon).toEqual(msg.meshBeacon);
    expect(messageRecordToChatMessage(record).meshBeacon).toEqual(msg.meshBeacon);
  });

  it('messageRecordsToChatMessages preserves packet id keys', () => {
    const records: MessageRecord[] = [
      {
        id: '42',
        from: 1,
        to: 0xffffffff,
        payload: 'from store',
        channelIndex: 0,
        timestamp: 100,
      },
    ];
    const msgs = messageRecordsToChatMessages(records);
    expect(msgs[0].packetId).toBe(42);
    expect(msgs[0].payload).toBe('from store');
    expect(msgs[0].to).toBeUndefined();
  });

  it('messageRecordToChatMessage falls back to bare hex when senderName is missing', () => {
    const record: MessageRecord = {
      id: '99',
      from: 0x51f1662,
      to: 0xffffffff,
      payload: 'Hi from UA1662!',
      channelIndex: 0,
      timestamp: 100,
    };
    // No Meshtastic `!` prefix — MessageRecord has no protocol (MeshCom/MeshCore must not show `!xxxxxxxx`).
    expect(messageRecordToChatMessage(record).sender_name).toBe((0x51f1662).toString(16));
  });

  it('round-trips tapback reactions via tapback flag and payload glyph', () => {
    const reaction: ChatMessage = {
      sender_id: 1,
      sender_name: 'Me',
      payload: '👍',
      channel: 0,
      timestamp: 2000,
      emoji: 128077,
      replyId: 424242,
      packetId: 77,
    };
    const record = chatMessageToMessageRecord(reaction);
    expect(record.tapback).toBe(true);
    expect(record.replyTo).toBe('424242');
    const back = messageRecordToChatMessage(record);
    expect(back.emoji).toBe(128077);
    expect(back.replyId).toBe(424242);
    expect(back.packetId).toBe(77);
  });

  it('round-trips channel messages without treating broadcast as DM', () => {
    const channelMsg: ChatMessage = {
      sender_id: 3,
      sender_name: 'Node',
      payload: 'hello channel',
      channel: 0,
      timestamp: 1000,
    };
    const record = chatMessageToMessageRecord(channelMsg);
    expect(record.to).toBe(MESHTASTIC_BROADCAST_NODE_NUM);
    const back = messageRecordToChatMessage(record);
    expect(back.to).toBeUndefined();
  });

  it('round-trips rxPathHashSizeBytes through MessageRecord', () => {
    const msg: ChatMessage = {
      sender_id: 1,
      sender_name: 'Peer',
      payload: 'hi',
      channel: 0,
      timestamp: 1,
      rxHops: 2,
      rxPathHashSizeBytes: 3,
    };
    const record = chatMessageToMessageRecord(msg);
    expect(record.rxPathHashSizeBytes).toBe(3);
    expect(messageRecordToChatMessage(record).rxPathHashSizeBytes).toBe(3);
  });

  it('round-trips rxHops and viaStoreForward through MessageRecord', () => {
    const rfMsg: ChatMessage = {
      sender_id: 3,
      sender_name: 'Node',
      payload: 'hello rf',
      channel: 0,
      timestamp: 1000,
      receivedVia: 'rf',
      rxHops: 2,
    };
    const rfRecord = chatMessageToMessageRecord(rfMsg);
    expect(rfRecord.rxHops).toBe(2);
    expect(rfRecord.viaStoreForward).toBeUndefined();
    const rfBack = messageRecordToChatMessage(rfRecord);
    expect(rfBack.rxHops).toBe(2);
    expect(rfBack.viaStoreForward).toBeUndefined();

    const sfMsg: ChatMessage = {
      sender_id: 4,
      sender_name: 'SF Node',
      payload: 'from store forward',
      channel: 0,
      timestamp: 2000,
      receivedVia: 'rf',
      viaStoreForward: true,
      rxHops: 1,
    };
    const sfRecord = chatMessageToMessageRecord(sfMsg);
    expect(sfRecord.rxHops).toBe(1);
    expect(sfRecord.viaStoreForward).toBe(true);
    const sfBack = messageRecordToChatMessage(sfRecord);
    expect(sfBack.rxHops).toBe(1);
    expect(sfBack.viaStoreForward).toBe(true);
  });

  it('maps hopCount to rxHops when rxHops is absent', () => {
    const record = {
      id: 'hop-only',
      from: 5,
      to: 0xffffffff,
      payload: 'meshtastic hops',
      channelIndex: 0,
      timestamp: 3000,
      hopCount: 3,
    };
    expect(messageRecordToChatMessage(record).rxHops).toBe(3);
  });

  it('round-trips MeshCom rxPathCallsigns through MessageRecord', () => {
    const msg: ChatMessage = {
      sender_id: 1,
      sender_name: 'IK5NJM-11',
      payload: 'via digi',
      channel: 0,
      timestamp: 1,
      rxHops: 1,
      rxPathCallsigns: ['IW5EIA-12'],
    };
    const record = chatMessageToMessageRecord(msg);
    expect(record.rxPathCallsigns).toEqual(['IW5EIA-12']);
    expect(messageRecordToChatMessage(record).rxPathCallsigns).toEqual(['IW5EIA-12']);
  });

  it('round-trips meshcoreWireText and Reticulum delivery/attachment fields through MessageRecord', () => {
    const msg: ChatMessage = {
      sender_id: 1,
      sender_name: 'Me',
      payload: 'hi',
      channel: 0,
      timestamp: 1,
      meshcoreDedupeKey: 'Me: hi',
      meshcoreWireText: '@[Bob] hi',
      reticulumDeliveryMethod: 'propagated',
      reticulumAttachmentPath: '/cache/memo.ogg',
      reticulumAttachments: [
        { path: '/cache/memo.ogg', fileName: 'memo.ogg', mimeType: 'audio/ogg' },
      ],
      reticulumAttachmentKind: 'audio',
      reticulumAudioMode: 16,
      reticulumAudioDurationSec: 1.2,
    };
    const record = chatMessageToMessageRecord(msg);
    expect(record.meshcoreWireText).toBe('@[Bob] hi');
    expect(record.reticulumDeliveryMethod).toBe('propagated');
    expect(record.reticulumAttachmentPath).toBe('/cache/memo.ogg');
    expect(record.reticulumAttachments).toEqual(msg.reticulumAttachments);
    expect(record.reticulumAttachmentKind).toBe('audio');
    expect(record.reticulumAudioMode).toBe(16);
    expect(record.reticulumAudioDurationSec).toBe(1.2);

    const back = messageRecordToChatMessage(record);
    expect(back.meshcoreDedupeKey).toBe('Me: hi');
    expect(back.meshcoreWireText).toBe('@[Bob] hi');
    expect(back.reticulumDeliveryMethod).toBe('propagated');
    expect(back.reticulumAttachmentPath).toBe('/cache/memo.ogg');
    expect(back.reticulumAttachments).toEqual(msg.reticulumAttachments);
    expect(back.reticulumAttachmentKind).toBe('audio');
    expect(back.reticulumAudioMode).toBe(16);
    expect(back.reticulumAudioDurationSec).toBe(1.2);
  });

  it('round-trips Meshtastic node metrics between NodeRecord and MeshNode', () => {
    const record: NodeRecord = {
      nodeId: 1,
      longName: 'Alpha',
      channelUtilization: 42.5,
      airUtilTx: 3.1,
      altitude: 1600,
      lastPositionWarning: 'bad fix',
      numPacketsRxBad: 4,
      numRxDupe: 5,
      numPacketsRx: 6,
      numPacketsTx: 7,
      noiseFloor: -110,
      publicKeyHex: 'ab'.repeat(32),
      temperature: 20,
      relativeHumidity: 40,
      barometricPressure: 850,
      iaq: 12,
      gasResistance: 48.5,
      lux: 30,
      windSpeed: 5,
      windDirection: 180,
    };
    const node = nodeRecordToMeshNode(record);
    expect(node.channel_utilization).toBe(42.5);
    expect(node.air_util_tx).toBe(3.1);
    expect(node).toEqual(
      expect.objectContaining({
        altitude: 1600,
        lastPositionWarning: 'bad fix',
        num_packets_rx_bad: 4,
        num_rx_dupe: 5,
        num_packets_rx: 6,
        num_packets_tx: 7,
        noise_floor: -110,
        public_key_hex: 'ab'.repeat(32),
        env_temperature: 20,
        env_humidity: 40,
        env_pressure: 850,
        env_iaq: 12,
        env_gas_resistance: 48.5,
        env_lux: 30,
        env_wind_speed: 5,
        env_wind_direction: 180,
      }),
    );
    const back = meshNodeToNodeRecord({
      ...node,
      node_id: 1,
      long_name: 'Alpha',
      short_name: 'AL',
      hw_model: 'T-Beam',
      snr: 0,
      rssi: 0,
      battery: 0,
      last_heard: 0,
      latitude: null,
      longitude: null,
      env_wind_gust: 9.5,
      env_pm100: 42,
    });
    expect(back.channelUtilization).toBe(42.5);
    expect(back.airUtilTx).toBe(3.1);
    expect(back).toEqual(
      expect.objectContaining({
        altitude: 1600,
        lastPositionWarning: 'bad fix',
        numPacketsRxBad: 4,
        numRxDupe: 5,
        numPacketsRx: 6,
        numPacketsTx: 7,
        noiseFloor: -110,
        publicKeyHex: 'ab'.repeat(32),
        temperature: 20,
        relativeHumidity: 40,
        barometricPressure: 850,
        iaq: 12,
        gasResistance: 48.5,
        lux: 30,
        windSpeed: 5,
        windDirection: 180,
        windGust: 9.5,
        pm100Standard: 42,
      }),
    );
  });

  it('preserves expanded env fields through meshNodeToNodeRecord and getIdentityNode path', () => {
    const node = meshNodeToNodeRecord({
      node_id: 3,
      long_name: 'Sensor',
      short_name: 'SN',
      hw_model: 'T-Beam',
      snr: 0,
      rssi: 0,
      battery: 0,
      last_heard: 1,
      latitude: null,
      longitude: null,
      env_wind_gust: 4.2,
      env_pm100: 17,
      env_pm10: 3,
    });
    expect(node.windGust).toBe(4.2);
    expect(node.pm100Standard).toBe(17);
    expect(node.pm10Standard).toBe(3);
    const mesh = nodeRecordToMeshNode(node);
    expect(mesh.env_wind_gust).toBe(4.2);
    expect(mesh.env_pm100).toBe(17);
    expect(mesh.env_pm10).toBe(3);
  });

  it('nodeRecordsToMeshNodeMap merges legacy fields when spread under hook merge pattern', () => {
    const storeNodes: NodeRecord[] = [
      { nodeId: 9, longName: 'Store', shortName: 'ST', lastHeardAt: 100 },
    ];
    const legacy = new Map<number, MeshNode>([
      [
        9,
        {
          node_id: 9,
          long_name: 'Legacy',
          short_name: 'LG',
          hw_model: 'T-Beam',
          snr: 7,
          rssi: -80,
          battery: 90,
          last_heard: 200,
          latitude: null,
          longitude: null,
        },
      ],
    ]);
    const fromStore = nodeRecordsToMeshNodeMap(storeNodes);
    const merged = new Map(fromStore);
    for (const [id, node] of legacy) {
      merged.set(id, { ...merged.get(id), ...node });
    }
    expect(merged.get(9)?.long_name).toBe('Legacy');
    expect(merged.get(9)?.hw_model).toBe('T-Beam');
    expect(merged.get(9)?.last_heard).toBe(200);
  });

  it('nodeRecordsToMeshNodeMap reuses map reference when records unchanged', () => {
    resetNodeRecordsToMeshNodeMapCacheForTests();
    const records: NodeRecord[] = [
      { nodeId: 1, longName: 'Alpha', lastHeardAt: 100 },
      { nodeId: 2, longName: 'Beta', lastHeardAt: 200 },
    ];
    const first = nodeRecordsToMeshNodeMap(records);
    const second = nodeRecordsToMeshNodeMap([...records]);
    expect(second).toBe(first);
    const third = nodeRecordsToMeshNodeMap([
      ...records,
      { nodeId: 2, longName: 'Beta', lastHeardAt: 201 },
    ]);
    expect(third).not.toBe(first);
    expect(third.get(2)?.last_heard).toBe(201);
  });

  it('legacy-only message not in store list stays out of store-derived array', () => {
    const legacyOnly: ChatMessage = {
      sender_id: 2,
      sender_name: 'Bob',
      payload: 'legacy only',
      channel: 1,
      timestamp: 50,
    };
    const fromStore = messageRecordsToChatMessages([]);
    expect(fromStore).not.toContainEqual(expect.objectContaining({ payload: 'legacy only' }));
    expect([...fromStore, legacyOnly]).toHaveLength(1);
  });

  it('maps queued and pending reticulum DB delivery_status to sending', () => {
    for (const delivery_status of ['queued', 'pending', 'sending'] as const) {
      const record = reticulumDbRowToMessageRecord({
        sender_id: 'aa'.repeat(16),
        sender_name: 'Self',
        payload: 'hello',
        timestamp: 1_700_000_000_000,
        to_hash: 'bb'.repeat(16),
        message_hash: 'cc'.repeat(16),
        delivery_status,
      });
      expect(record.status).toBe('sending');
    }
  });

  it('maps failed reticulum DB delivery_status to failed', () => {
    const record = reticulumDbRowToMessageRecord({
      sender_id: 'aa'.repeat(16),
      payload: 'hello',
      timestamp: 1_700_000_000_000,
      message_hash: 'cc'.repeat(16),
      delivery_status: 'failed',
    });
    expect(record.status).toBe('failed');
  });

  it('rehydrates reticulumDeliveryMethod from DB delivery_method', () => {
    const record = reticulumDbRowToMessageRecord({
      sender_id: 'aa'.repeat(16),
      payload: 'hello',
      timestamp: 1_700_000_000_000,
      message_hash: 'cc'.repeat(16),
      delivery_status: 'delivered',
      delivery_method: 'propagated',
    });
    expect(record.status).toBe('acked');
    expect(record.reticulumDeliveryMethod).toBe('propagated');
    expect(messageRecordToChatMessage(record).reticulumDeliveryMethod).toBe('propagated');
  });

  it('resumes the receipt clock after a saved Reticulum receipt that runs ahead of this clock', () => {
    try {
      const savedAhead = Date.now() + 60 * 60_000;
      const record = reticulumDbRowToMessageRecord({
        sender_id: 'aa'.repeat(16),
        payload: 'saved before a set-back',
        timestamp: savedAhead,
        message_hash: 'ee'.repeat(16),
        received_at: savedAhead,
      });
      expect(record.receivedAt).toBe(savedAhead);
      expect(nextChatReceivedAt()).toBe(savedAhead + 1);
    } finally {
      resetChatReceiptClockForTests();
    }
  });

  it('rehydrates paper received_via and delivery_method from DB', () => {
    const record = reticulumDbRowToMessageRecord({
      sender_id: 'aa'.repeat(16),
      payload: 'paper body',
      timestamp: 1_700_000_000_000,
      message_hash: 'ff'.repeat(16),
      delivery_status: 'delivered',
      delivery_method: 'paper',
      received_via: 'paper',
    });
    expect(record.receivedVia).toBe('paper');
    expect(record.reticulumDeliveryMethod).toBe('paper');
    expect(record.status).toBe('acked');
  });

  it('rehydrates ble received_via from DB', () => {
    const record = reticulumDbRowToMessageRecord({
      sender_id: 'aa'.repeat(16),
      payload: 'ble body',
      timestamp: 1_700_000_000_000,
      message_hash: 'fe'.repeat(16),
      received_via: 'ble',
    });
    expect(record.receivedVia).toBe('ble');
  });

  it('round-trips Reticulum LXMF hash and reply fields from DB rows', () => {
    const record = reticulumDbRowToMessageRecord({
      sender_id: 'aa'.repeat(16),
      sender_name: 'Peer',
      payload: 'hello',
      timestamp: 1_700_000_000_000,
      to_hash: 'bb'.repeat(16),
      reply_to_hash: 'cc'.repeat(16),
      message_hash: 'dd'.repeat(16),
    });
    expect(record.reticulumMessageHash).toBe('dd'.repeat(16));
    expect(record.reticulumReplyToHash).toBe('cc'.repeat(16));
    const chat = messageRecordToChatMessage(record);
    expect(chat.reticulum_reply_to_hash).toBe('cc'.repeat(16));
    expect(chat.storeId).toBe('dd'.repeat(16));
  });

  it('exposes storeId for non-numeric Reticulum pending keys', () => {
    const chat = messageRecordToChatMessage({
      id: 'reticulum-pending-42',
      from: 1,
      senderName: 'Me',
      to: 2,
      payload: 'hi',
      channelIndex: 0,
      timestamp: 1,
      status: 'failed',
    });
    expect(chat.id).toBeUndefined();
    expect(chat.storeId).toBe('reticulum-pending-42');
    expect(chatMessageToMessageRecord(chat).id).toBe('reticulum-pending-42');
  });

  it('rehydrates Reticulum tapbacks from DB rows using reply_to_hash parent linkage', () => {
    const parentHash = 'ee'.repeat(16);
    const record = reticulumDbRowToMessageRecord({
      sender_id: 'aa'.repeat(16),
      sender_name: 'Peer',
      payload: '👍',
      timestamp: 1_700_000_000_001,
      reply_to_hash: parentHash,
      message_hash: 'ff'.repeat(16),
    });
    expect(record.tapback).toBe(true);
    expect(record.reticulumReplyToHash).toBe(parentHash);
    const chat = messageRecordToChatMessage(record);
    expect(chat.emoji).toBe(0x1f44d);
    expect(chat.reticulum_reply_to_hash).toBe(parentHash);

    const parent: ChatMessage = {
      sender_id: 1,
      sender_name: 'You',
      payload: 'parent',
      channel: 0,
      timestamp: 1_700_000_000_000,
      reticulum_message_hash: parentHash,
    };
    const { regularMessages, reactionsByParentKey } = groupChatReactionsByParentKey([parent, chat]);
    expect(regularMessages).toHaveLength(1);
    expect(reactionsByParentKey.get(parentHash)).toEqual([
      expect.objectContaining({ emoji: 0x1f44d, payload: '👍' }),
    ]);
  });

  it('messageRecordToChatMessage round-trips voice memo attachment fields', () => {
    const chat = messageRecordToChatMessage({
      id: 'hh'.repeat(32),
      from: 1,
      to: 2,
      payload: '[voice:900]',
      channelIndex: 0,
      timestamp: 1,
      status: 'acked',
      reticulumAttachmentPath: '/cache/memo.ogg',
      reticulumAttachmentKind: 'audio',
      reticulumAudioMode: 16,
      reticulumAudioDurationSec: 0.9,
    });
    expect(chat.reticulumAttachmentPath).toBe('/cache/memo.ogg');
    expect(chat.reticulumAttachmentKind).toBe('audio');
    expect(chat.reticulumAudioMode).toBe(16);
    expect(chat.reticulumAudioDurationSec).toBe(0.9);
  });

  it('reticulumDbRowToMessageRecord maps audio_mode and audio_duration_sec', () => {
    const record = reticulumDbRowToMessageRecord({
      sender_id: 'aa'.repeat(16),
      sender_name: 'Me',
      payload: '[voice:600]',
      timestamp: 1,
      message_hash: 'bb'.repeat(32),
      attachment_path: '/tmp/voice-memo-out.ogg',
      audio_mode: 16,
      audio_duration_sec: 0.6,
    });
    expect(record.reticulumAttachmentPath).toBe('/tmp/voice-memo-out.ogg');
    expect(record.reticulumAttachmentKind).toBe('audio');
    expect(record.reticulumAudioMode).toBe(16);
    expect(record.reticulumAudioDurationSec).toBe(0.6);
  });

  it('reticulumDbRowToMessageRecord infers audio kind from .ogg attachment path', () => {
    const record = reticulumDbRowToMessageRecord({
      sender_id: 'aa'.repeat(16),
      sender_name: 'Me',
      payload: '[voice:600]',
      timestamp: 1,
      message_hash: 'bb'.repeat(32),
      attachment_path: '/tmp/voice-memo-out.ogg',
    });
    expect(record.reticulumAttachmentPath).toBe('/tmp/voice-memo-out.ogg');
    expect(record.reticulumAttachmentKind).toBe('audio');
  });
});

describe('nodeRecordsToMeshNodeMap cache invalidation', () => {
  const baseRecord: NodeRecord = { nodeId: 7, protocol: 'meshtastic' } as NodeRecord;

  const fieldUpdates: [string, Partial<NodeRecord>][] = [
    ['lightningStrikeCount1h', { lightningStrikeCount1h: 3 }],
    ['lightningDistanceKm', { lightningDistanceKm: 12 }],
    ['pm25Standard', { pm25Standard: 18 }],
    ['co2', { co2: 640 }],
    ['keyManuallyVerified', { keyManuallyVerified: true }],
    ['hasXeddsaSigned', { hasXeddsaSigned: true }],
    ['noiseFloor', { noiseFloor: -110 }],
  ];

  it.each(fieldUpdates)('re-exports the node when %s changes', (_field, update) => {
    resetNodeRecordsToMeshNodeMapCacheForTests();
    const first = nodeRecordsToMeshNodeMap([baseRecord]);
    const firstNode = first.get(7);

    const second = nodeRecordsToMeshNodeMap([{ ...baseRecord, ...update }]);

    expect(second.get(7)).not.toBe(firstNode);
  });

  it('reuses the cached node when nothing changed', () => {
    resetNodeRecordsToMeshNodeMapCacheForTests();
    const first = nodeRecordsToMeshNodeMap([baseRecord]);
    const second = nodeRecordsToMeshNodeMap([{ ...baseRecord }]);

    expect(second.get(7)).toBe(first.get(7));
  });

  it('replaces a growing protocol slot in place instead of evicting sibling protocols', () => {
    resetNodeRecordsToMeshNodeMapCacheForTests();
    const otherProtocol: NodeRecord[] = [
      { nodeId: 9001, longName: 'Reticulum-1', lastHeardAt: 10 },
      { nodeId: 9002, longName: 'Reticulum-2', lastHeardAt: 20 },
    ];
    const otherFirst = nodeRecordsToMeshNodeMap(otherProtocol);

    const growing: NodeRecord[] = [
      { nodeId: 101, longName: 'Mesh-1', lastHeardAt: 1 },
      { nodeId: 102, longName: 'Mesh-2', lastHeardAt: 2 },
    ];
    const initialMesh = nodeRecordsToMeshNodeMap(growing);
    let latestMesh = initialMesh;
    for (let i = 3; i <= 12; i += 1) {
      growing.push({ nodeId: 100 + i, longName: `Mesh-${i}`, lastHeardAt: i });
      latestMesh = nodeRecordsToMeshNodeMap([...growing]);
    }
    // Unchanged MeshNode instances are structurally shared across growth steps.
    expect(latestMesh.get(101)).toBe(initialMesh.get(101));
    // Sibling protocol's slot was NOT evicted by 10 incremental node additions.
    expect(nodeRecordsToMeshNodeMap([...otherProtocol])).toBe(otherFirst);
  });

  it('re-exports a node when only neighbors change on a growing record set', () => {
    resetNodeRecordsToMeshNodeMapCacheForTests();
    const n101: NodeRecord = {
      nodeId: 101,
      longName: 'Mesh-1',
      neighbors: [{ nodeId: 201, snr: 5, lastRxTime: 1 }],
    };
    const n102: NodeRecord = { nodeId: 102, longName: 'Mesh-2' };
    const first = nodeRecordsToMeshNodeMap([n101, n102]);
    expect(first.get(101)?.neighbors?.map((n) => n.nodeId)).toEqual([201]);

    const updated101: NodeRecord = {
      ...n101,
      neighbors: [{ nodeId: 202, snr: 7, lastRxTime: 2 }],
    };
    const n103: NodeRecord = { nodeId: 103, longName: 'Mesh-3' };
    const second = nodeRecordsToMeshNodeMap([updated101, n102, n103]);
    expect(second.get(101)?.neighbors?.map((n) => n.nodeId)).toEqual([202]);
    expect(second.get(102)).toBe(first.get(102));
  });
});

describe('neighbor truncation before storage', () => {
  it('caps MeshNode.neighbors when adapting to and from NodeRecord', () => {
    const flood = Array.from({ length: MAX_MESH_NEIGHBOR_ENTRIES + 80 }, (_, i) => ({
      nodeId: i + 1,
      snr: 1,
      lastRxTime: i,
    }));
    const record = meshNodeToNodeRecord({
      node_id: 9,
      long_name: 'Relay',
      short_name: 'RL',
      hw_model: 'T-Beam',
      snr: 0,
      rssi: 0,
      battery: 0,
      last_heard: 1,
      latitude: null,
      longitude: null,
      neighbors: flood,
    });
    expect(record.neighbors).toHaveLength(MAX_MESH_NEIGHBOR_ENTRIES);
    const mesh = nodeRecordToMeshNode(record);
    expect(mesh.neighbors).toHaveLength(MAX_MESH_NEIGHBOR_ENTRIES);
  });

  it('caps NeighborInfo reporters when building the record map', () => {
    const byNode: Record<number, { nodeId: number; neighbors: []; timestamp: number }> = {};
    for (let i = 1; i <= MAX_MESH_NEIGHBOR_REPORTERS + 30; i += 1) {
      byNode[i] = { nodeId: i, neighbors: [], timestamp: i };
    }
    const map = neighborInfoEventsToRecordMap(byNode);
    expect(map.size).toBe(MAX_MESH_NEIGHBOR_REPORTERS);
    expect(map.has(1)).toBe(false);
    expect(map.has(MAX_MESH_NEIGHBOR_REPORTERS + 30)).toBe(true);
  });
});
