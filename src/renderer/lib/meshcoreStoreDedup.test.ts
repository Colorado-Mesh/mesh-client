import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  MESHCORE_ROOM_MESSAGE_CHANNEL,
  messageToDbRow,
} from '../hooks/meshcore/meshcoreHookPreamble';
import {
  upsertMessage,
  upsertMessageRecordsForIdentity,
  useMessageStore,
} from '../stores/messageStore';
import {
  buildMeshcoreChannelIncomingMessage,
  buildMeshcoreRoomIncomingMessage,
} from './meshcoreChannelText';
import { meshcoreRoomMessageId } from './meshcoreRoomMessageRouting';
import {
  listChatMessagesFromStore,
  meshcoreChannelMessageStoreId,
  meshcoreMessageStoreId,
  syncMeshcoreDisplayReplyRepairs,
  upsertMeshcoreMessageWithDedup,
} from './meshcoreStoreDedup';
import { chatMessageToMessageRecord, messageRecordToChatMessage } from './storeRecordAdapters';
import type { ChatMessage } from './types';

const ID = 'meshcore-dedup-test';

describe('meshcoreStoreDedup', () => {
  afterEach(() => {
    useMessageStore.setState({ messages: {} });
  });

  describe('a channel message that the radio hears after MQTT', () => {
    const RADIO_TIME = 1_700_000_010_000;
    const MQTT_TIME = RADIO_TIME + 347;

    function hear(receivedVia: 'mqtt' | 'rf', senderId = 0x11): ChatMessage {
      return upsertMeshcoreMessageWithDedup(
        ID,
        buildMeshcoreChannelIncomingMessage([], {
          rawText: 'Alice: hello',
          senderId,
          displayName: 'Alice',
          channel: 0,
          timestamp: receivedVia === 'rf' ? RADIO_TIME : MQTT_TIME,
          receivedVia,
        }),
      ).message;
    }

    it.each([
      ['known', 0x11],
      ['unknown', 0],
    ])('is saved under its first receipt (%s sender)', (_sender, senderId) => {
      const overMqtt = messageToDbRow(hear('mqtt', senderId), 5, ID);
      const fromRadio = messageToDbRow(hear('rf', senderId), 5, ID);

      // persistMeshcoreMessage finds the saved row by these fields, as the time has changed.
      const { received_at, sender_id, payload, channel_idx, to_node, reply_id } = overMqtt;
      expect(received_at).toEqual(expect.any(Number));
      expect(fromRadio).toMatchObject({
        timestamp: RADIO_TIME,
        received_via: 'both',
        received_at,
        sender_id,
        payload,
        channel_idx,
        to_node,
        reply_id,
      });
    });

    it.each([
      ['a reaction', { payload: '👍', emoji: 0x1f44d }],
      ['a reply', { payload: 'hi back' }],
    ])('keeps %s that was sent before', (_what, content) => {
      const own: ChatMessage = {
        sender_id: 5,
        sender_name: 'Me',
        channel: 0,
        timestamp: RADIO_TIME + 4_000,
        status: 'acked',
        replyId: hear('mqtt').timestamp,
        ...content,
      };
      upsertMeshcoreMessageWithDedup(ID, own);
      upsertMeshcoreMessageWithDedup(ID, { ...own, channel: 1 });
      const toAnother = { ...own, timestamp: RADIO_TIME + 9_000, replyId: MQTT_TIME + 1 };
      upsertMeshcoreMessageWithDedup(ID, toAnother);
      hear('rf');

      const links = listChatMessagesFromStore(ID)
        .filter((message) => message.payload === content.payload)
        .map((message) => [message.channel, message.replyId]);
      expect(links).toEqual(
        expect.arrayContaining([
          [0, RADIO_TIME],
          [1, MQTT_TIME],
          [0, MQTT_TIME + 1],
        ]),
      );
      expect(links).toHaveLength(3);
    });

    it('leaves a reaction alone when another message has the same time', () => {
      const first = hear('mqtt');
      upsertMeshcoreMessageWithDedup(ID, { ...first, sender_id: 0x22, payload: 'bye' });
      const own: ChatMessage = {
        sender_id: 5,
        sender_name: 'Me',
        payload: '👍',
        emoji: 0x1f44d,
        channel: 0,
        timestamp: RADIO_TIME + 4_000,
        status: 'acked',
        replyId: first.timestamp,
      };
      upsertMeshcoreMessageWithDedup(ID, own);
      hear('rf');

      const messages = listChatMessagesFromStore(ID);
      expect(messages.find((message) => message.payload === 'hello')?.timestamp).toBe(RADIO_TIME);
      expect(messages.find((message) => message.payload === '👍')?.replyId).toBe(MQTT_TIME);
    });
  });

  it('uses ch: channel ids aligned with PacketRouter', () => {
    expect(meshcoreChannelMessageStoreId(0, 1_700_000_010)).toBe('ch:0:1700000010');
  });

  it('includes sender in the channel store id to avoid same-second collisions', () => {
    expect(meshcoreChannelMessageStoreId(0, 1_700_000_010, 0x11)).toBe('ch:0:17:1700000010');
    // No sender provided (or sender 0/unknown) keeps the legacy id shape.
    expect(meshcoreChannelMessageStoreId(0, 1_700_000_010, 0)).toBe('ch:0:1700000010');
  });

  it('keeps two channel posts in the same UTC second from different senders (no preferredId)', () => {
    // Real ingest (useMeshcoreRuntime) calls upsertMeshcoreMessageWithDedup without a
    // preferredId, so the fallback `meshcoreMessageStoreId` must disambiguate by sender itself.
    const tsMs = 1_700_000_006_000;

    upsertMeshcoreMessageWithDedup(
      ID,
      buildMeshcoreChannelIncomingMessage([], {
        rawText: 'Alice: hi from Alice',
        senderId: 0x11,
        displayName: 'Alice',
        channel: 0,
        timestamp: tsMs,
        receivedVia: 'rf',
      }),
    );
    upsertMeshcoreMessageWithDedup(
      ID,
      buildMeshcoreChannelIncomingMessage([], {
        rawText: 'Bob: hi from Bob',
        senderId: 0x22,
        displayName: 'Bob',
        channel: 0,
        timestamp: tsMs,
        receivedVia: 'rf',
      }),
    );

    expect(Object.values(useMessageStore.getState().messages[ID] ?? {})).toHaveLength(2);
  });

  it('keeps two same-sender channel posts in the same UTC second when preferredIds differ', () => {
    // PacketRouter ids embed wire text; meshcoreMessageStoreId does not. Scrubbing the shared
    // store id without a content match would delete the sibling post.
    const senderId = 0x11;
    const tsMs = 1_700_000_007_000;
    const tsSec = Math.floor(tsMs / 1000);
    const firstWire = 'Alice: first line';
    const secondWire = 'Alice: second line';
    const sharedStoreId = meshcoreChannelMessageStoreId(0, tsSec, senderId);
    const secondProtocolId = `ch:0:${tsSec}:${secondWire}`;

    const first = buildMeshcoreChannelIncomingMessage([], {
      rawText: firstWire,
      senderId,
      displayName: 'Alice',
      channel: 0,
      timestamp: tsMs,
      receivedVia: 'rf',
    });
    // Sibling already occupies the shared canonical store id (waiting-drain / no preferredId).
    upsertMeshcoreMessageWithDedup(ID, first, sharedStoreId);

    const second = buildMeshcoreChannelIncomingMessage([], {
      rawText: secondWire,
      senderId,
      displayName: 'Alice',
      channel: 0,
      timestamp: tsMs,
      receivedVia: 'rf',
    });
    upsertMessage(ID, {
      id: secondProtocolId,
      from: 0,
      to: 0,
      payload: secondWire,
      channelIndex: 0,
      timestamp: tsMs,
      receivedVia: 'rf',
    });
    // First upsert inserts; second exercises merge/cleanup against the shared store id.
    expect(upsertMeshcoreMessageWithDedup(ID, second, secondProtocolId).inserted).toBe(true);
    expect(upsertMeshcoreMessageWithDedup(ID, second, secondProtocolId).inserted).toBe(false);

    const byId = useMessageStore.getState().messages[ID] ?? {};
    expect(byId[sharedStoreId].payload).toBe('first line');
    expect(byId[secondProtocolId].payload).toBe('second line');
    expect(Object.keys(byId)).toHaveLength(2);
  });

  it('keeps two same-sender channel posts in the same UTC second without preferredId', () => {
    const senderId = 0x11;
    const tsMs = 1_700_000_009_000;
    const first = buildMeshcoreChannelIncomingMessage([], {
      rawText: 'Alice: first line',
      senderId,
      displayName: 'Alice',
      channel: 0,
      timestamp: tsMs,
      receivedVia: 'rf',
    });
    const second = buildMeshcoreChannelIncomingMessage([], {
      rawText: 'Alice: second line',
      senderId,
      displayName: 'Alice',
      channel: 0,
      timestamp: tsMs,
      receivedVia: 'rf',
    });

    const firstResult = upsertMeshcoreMessageWithDedup(ID, first);
    const secondResult = upsertMeshcoreMessageWithDedup(ID, second);
    expect(firstResult.inserted).toBe(true);
    expect(secondResult.inserted).toBe(true);
    expect(secondResult.canonicalId).not.toBe(firstResult.canonicalId);

    const byId = useMessageStore.getState().messages[ID] ?? {};
    expect(Object.keys(byId)).toHaveLength(2);
    expect(
      Object.values(byId)
        .map((record) => messageRecordToChatMessage(record).payload)
        .sort(),
    ).toEqual(['first line', 'second line']);

    expect(upsertMeshcoreMessageWithDedup(ID, second).inserted).toBe(false);
    expect(Object.keys(useMessageStore.getState().messages[ID] ?? {})).toHaveLength(2);
  });

  it('keeps same-payload channel siblings with distinct wire texts under preferredIds', () => {
    // `Alice: hello` and `Alice: @[Bob] hello` both normalize to payload `hello`.
    const senderId = 0x11;
    const tsMs = 1_700_000_008_000;
    const tsSec = Math.floor(tsMs / 1000);
    const plainWire = 'Alice: hello';
    const replyWire = 'Alice: @[Bob] hello';
    const sharedStoreId = meshcoreChannelMessageStoreId(0, tsSec, senderId);
    const replyProtocolId = `ch:0:${tsSec}:${replyWire}`;

    const plain = buildMeshcoreChannelIncomingMessage([], {
      rawText: plainWire,
      senderId,
      displayName: 'Alice',
      channel: 0,
      timestamp: tsMs,
      receivedVia: 'rf',
    });
    upsertMeshcoreMessageWithDedup(ID, plain, sharedStoreId);
    expect(plain.payload).toBe('hello');

    const withReply = buildMeshcoreChannelIncomingMessage([], {
      rawText: replyWire,
      senderId,
      displayName: 'Alice',
      channel: 0,
      timestamp: tsMs,
      receivedVia: 'rf',
    });
    expect(withReply.payload).toBe('hello');
    expect(withReply.meshcoreDedupeKey).not.toBe(plain.meshcoreDedupeKey);

    // PacketRouter provisional: raw wire payload, from=0 (no meshcoreDedupeKey yet).
    upsertMessage(ID, {
      id: replyProtocolId,
      from: 0,
      to: 0,
      payload: replyWire,
      channelIndex: 0,
      timestamp: tsMs,
      receivedVia: 'rf',
    });
    expect(upsertMeshcoreMessageWithDedup(ID, withReply, replyProtocolId).inserted).toBe(true);
    expect(upsertMeshcoreMessageWithDedup(ID, withReply, replyProtocolId).inserted).toBe(false);

    const byId = useMessageStore.getState().messages[ID] ?? {};
    expect(byId[sharedStoreId].meshcoreDedupeKey).toBe(plainWire);
    expect(byId[replyProtocolId].meshcoreDedupeKey).toBe(replyWire);
    expect(Object.keys(byId)).toHaveLength(2);
  });

  it('merges RF store row with MQTT duplicate into one entry', () => {
    const tsSec = 1_700_000_010;
    const tsMs = tsSec * 1000;
    upsertMessage(ID, {
      id: `ch:0:${tsSec}`,
      from: 0xabcd1234,
      senderName: 'Alice',
      to: 0xffffffff,
      payload: 'hello mesh',
      channelIndex: 0,
      timestamp: tsMs,
      receivedVia: 'rf',
    });

    const mqttMsg = buildMeshcoreChannelIncomingMessage([], {
      rawText: 'Alice: hello mesh',
      senderId: 0xabcd1234,
      displayName: 'Alice',
      channel: 0,
      timestamp: tsMs + 500,
      receivedVia: 'mqtt',
    });

    const result = upsertMeshcoreMessageWithDedup(ID, mqttMsg);
    expect(result.inserted).toBe(false);
    expect(result.message.receivedVia).toBe('both');

    const rows = Object.values(useMessageStore.getState().messages[ID] ?? {});
    expect(rows).toHaveLength(1);
    expect(rows[0]?.receivedVia).toBe('both');
  });

  it('adopts firmware timestamp on cross-transport channel merge', () => {
    const optimisticTs = 1_780_240_708_234;
    const firmwareTs = 1_780_240_708_000;
    const payload = 'hello from me';
    const mqttMsg: ChatMessage = {
      sender_id: 100,
      sender_name: 'Me',
      payload,
      channel: 0,
      timestamp: optimisticTs,
      status: 'acked',
      receivedVia: 'mqtt',
    };
    upsertMeshcoreMessageWithDedup(ID, mqttMsg);

    const rfMsg: ChatMessage = {
      ...mqttMsg,
      timestamp: firmwareTs,
      receivedVia: 'rf',
    };
    const result = upsertMeshcoreMessageWithDedup(ID, rfMsg);
    expect(result.inserted).toBe(false);
    expect(result.message.timestamp).toBe(firmwareTs);
    expect(result.message.receivedVia).toBe('both');
  });

  it('merges receivedVia on exact dedupe-key match', () => {
    const tsMs = 1_700_000_010_000;
    const channelMsg = buildMeshcoreChannelIncomingMessage([], {
      rawText: 'Alice: hello mesh',
      senderId: 0xabcd1234,
      displayName: 'Alice',
      channel: 0,
      timestamp: tsMs,
      receivedVia: 'rf',
    });
    upsertMeshcoreMessageWithDedup(ID, channelMsg);

    const mqttDup = { ...channelMsg, receivedVia: 'mqtt' as const };
    const result = upsertMeshcoreMessageWithDedup(ID, mqttDup);
    expect(result.inserted).toBe(false);
    expect(result.message.receivedVia).toBe('both');
    expect(useMessageStore.getState().messages[ID][result.canonicalId].receivedVia).toBe('both');
  });

  it('merges duplicate RF channel hears within the channel RF window', () => {
    const tsMs = 1_700_000_020_000;
    const first = buildMeshcoreChannelIncomingMessage([], {
      rawText: 'Alice: hello again',
      senderId: 0xabcd1234,
      displayName: 'Alice',
      channel: 0,
      timestamp: tsMs,
      receivedVia: 'rf',
    });
    upsertMeshcoreMessageWithDedup(ID, first);

    const replay = buildMeshcoreChannelIncomingMessage([], {
      rawText: 'Alice: hello again',
      senderId: 0xabcd1234,
      displayName: 'Alice',
      channel: 0,
      timestamp: tsMs + 60_000,
      receivedVia: 'rf',
    });
    const result = upsertMeshcoreMessageWithDedup(ID, replay);

    expect(result.inserted).toBe(false);
    expect(Object.values(useMessageStore.getState().messages[ID] ?? {})).toHaveLength(1);
  });

  it('drops hydrate composite id when PacketRouter preferredId merges the same channel RF', () => {
    // Legacy hydrate used chatMessageToMessageRecord's `${sender}-${ts}-${channel}` id.
    // PacketRouter then upserts `ch:${channel}:${ts}:${wire}` before ingest prefers that id.
    // Fuzzy merge must delete the hydrate orphan — otherwise every channel line appears twice.
    const senderId = 0xabcd1234;
    const tsMs = 1_700_000_021_000;
    const tsSec = Math.floor(tsMs / 1000);
    const wire = 'Alice: good afternoon from buckley';
    const hydrateId = `${senderId}-${tsMs}-0`;
    const protocolId = `ch:0:${tsSec}:${wire}`;

    const hydrated = buildMeshcoreChannelIncomingMessage([], {
      rawText: wire,
      senderId,
      displayName: 'Alice',
      channel: 0,
      timestamp: tsMs,
      receivedVia: 'rf',
      rxHops: 6,
    });
    upsertMessage(ID, { ...chatMessageToMessageRecord(hydrated), id: hydrateId });

    // PacketRouter provisional row (raw wire payload, from=0) — same as live companion event.
    upsertMessage(ID, {
      id: protocolId,
      from: 0,
      to: 0,
      payload: wire,
      channelIndex: 0,
      timestamp: tsMs,
      hopCount: 6,
      receivedVia: 'rf',
    });

    const live = buildMeshcoreChannelIncomingMessage([], {
      rawText: wire,
      senderId,
      displayName: 'Alice',
      channel: 0,
      timestamp: tsMs,
      receivedVia: 'rf',
      rxHops: 6,
    });
    const result = upsertMeshcoreMessageWithDedup(ID, live, protocolId);

    expect(result.inserted).toBe(false);
    const byId = useMessageStore.getState().messages[ID] ?? {};
    // Exact-key merge prefers the existing hydrate id and scrubs the PacketRouter preferredId
    // (or vice versa if fuzzy merge runs first) — either way only one row remains.
    expect(Object.keys(byId)).toHaveLength(1);
    expect(Object.keys(byId)[0] === hydrateId || Object.keys(byId)[0] === protocolId).toBe(true);
    expect(messageRecordToChatMessage(Object.values(byId)[0]).payload).toBe(
      'good afternoon from buckley',
    );
  });

  it('collapses PacketRouter provisional row with an existing canonical channel store id', () => {
    const senderId = 0x11;
    const tsMs = 1_700_000_022_000;
    const tsSec = Math.floor(tsMs / 1000);
    const wire = 'Bob: MHC-CF6177';
    const storeId = meshcoreChannelMessageStoreId(0, tsSec, senderId);
    const protocolId = `ch:0:${tsSec}:${wire}`;

    const first = buildMeshcoreChannelIncomingMessage([], {
      rawText: wire,
      senderId,
      displayName: 'Bob',
      channel: 0,
      timestamp: tsMs,
      receivedVia: 'rf',
      rxHops: 4,
    });
    upsertMeshcoreMessageWithDedup(ID, first, storeId);
    upsertMessage(ID, {
      id: protocolId,
      from: 0,
      to: 0,
      payload: wire,
      channelIndex: 0,
      timestamp: tsMs,
      hopCount: 4,
      receivedVia: 'rf',
    });

    const result = upsertMeshcoreMessageWithDedup(ID, first, protocolId);
    expect(result.inserted).toBe(false);
    const ids = Object.keys(useMessageStore.getState().messages[ID] ?? {});
    expect(ids).toHaveLength(1);
    expect(ids[0] === storeId || ids[0] === protocolId).toBe(true);
  });

  it('assigns room store ids for room server posts', () => {
    const roomId = 0xac200e59;
    const msg = {
      sender_id: 0x11,
      sender_name: 'Author',
      payload: 'Welcome',
      channel: MESHCORE_ROOM_MESSAGE_CHANNEL,
      timestamp: 1_700_000_000_000,
      roomServerId: roomId,
      to: roomId,
      receivedVia: 'rf' as const,
      meshcoreDedupeKey: 'Welcome',
    };
    expect(meshcoreMessageStoreId(msg)).toBe(`room:${roomId >>> 0}:17:1700000000:Welcome`);
  });

  it('assigns room store ids when only legacy room channel and to are set', () => {
    const roomId = 0xac200e59;
    const msg = {
      sender_id: 0x11,
      sender_name: 'Author',
      payload: 'Welcome',
      channel: MESHCORE_ROOM_MESSAGE_CHANNEL,
      timestamp: 1_700_000_000_000,
      to: roomId,
      receivedVia: 'rf' as const,
    };
    expect(meshcoreMessageStoreId(msg)).toBe(`room:${roomId >>> 0}:17:1700000000:Welcome`);
  });

  it('keeps two room posts in the same UTC second from different authors', () => {
    const roomId = 0xac200e59;
    const tsMs = 1_700_000_005_000;
    const tsSec = Math.floor(tsMs / 1000);

    upsertMeshcoreMessageWithDedup(
      ID,
      buildMeshcoreRoomIncomingMessage({
        rawText: 'From Alice',
        roomServerId: roomId,
        authorId: 0x11,
        authorName: 'Alice',
        timestamp: tsMs,
        receivedVia: 'rf',
      }),
      meshcoreRoomMessageId(roomId, tsSec, 0x11, 'From Alice'),
    );
    upsertMeshcoreMessageWithDedup(
      ID,
      buildMeshcoreRoomIncomingMessage({
        rawText: 'From Bob',
        roomServerId: roomId,
        authorId: 0x22,
        authorName: 'Bob',
        timestamp: tsMs,
        receivedVia: 'rf',
      }),
      meshcoreRoomMessageId(roomId, tsSec, 0x22, 'From Bob'),
    );

    expect(Object.values(useMessageStore.getState().messages[ID] ?? {})).toHaveLength(2);
  });

  it('merges optimistic room post with firmware RF echo', () => {
    const roomId = 0xac200e59;
    const authorId = 0x11;
    const firmwareTsMs = 1_700_000_000_000;
    const clientTsMs = firmwareTsMs + 2_500;

    const optimistic = {
      sender_id: authorId,
      sender_name: 'NV0N 01',
      payload: 'Testing from the mesh-client',
      meshcoreDedupeKey: 'Testing from the mesh-client',
      channel: MESHCORE_ROOM_MESSAGE_CHANNEL,
      timestamp: clientTsMs,
      status: 'sending' as const,
      roomServerId: roomId,
      to: roomId,
    };
    upsertMeshcoreMessageWithDedup(ID, optimistic);

    const echo = buildMeshcoreRoomIncomingMessage({
      rawText: 'Testing from the mesh-client',
      roomServerId: roomId,
      authorId,
      authorName: 'NV0N 01',
      timestamp: firmwareTsMs,
      receivedVia: 'rf',
    });
    const result = upsertMeshcoreMessageWithDedup(
      ID,
      echo,
      meshcoreRoomMessageId(
        roomId,
        Math.floor(firmwareTsMs / 1000),
        authorId,
        'Testing from the mesh-client',
      ),
    );

    expect(result.inserted).toBe(false);
    expect(result.message.timestamp).toBe(firmwareTsMs);
    expect(result.message.status).toBe('acked');
    expect(result.message.payload).toBe('Testing from the mesh-client');
    expect(Object.values(useMessageStore.getState().messages[ID] ?? {})).toHaveLength(1);
  });

  it('merges duplicate room posts from dual ingress with identical firmware timestamp', () => {
    const roomId = 0xac200e59;
    const authorId = 0x22;
    const tsMs = 1_700_000_001_000;
    const tsSec = Math.floor(tsMs / 1000);
    const canonicalId = meshcoreRoomMessageId(roomId, tsSec, authorId, 'Hello room');

    const first = buildMeshcoreRoomIncomingMessage({
      rawText: 'Hello room',
      roomServerId: roomId,
      authorId,
      authorName: 'Alice',
      timestamp: tsMs,
      receivedVia: 'rf',
    });
    upsertMeshcoreMessageWithDedup(ID, first, canonicalId);

    const replay = buildMeshcoreRoomIncomingMessage({
      rawText: 'Hello room',
      roomServerId: roomId,
      authorId,
      authorName: 'Alice',
      timestamp: tsMs,
      receivedVia: 'rf',
    });
    const result = upsertMeshcoreMessageWithDedup(ID, replay, canonicalId);

    expect(result.inserted).toBe(false);
    expect(Object.values(useMessageStore.getState().messages[ID] ?? {})).toHaveLength(1);
  });

  it('merges optimistic room post ack on exact dedupe key', () => {
    const roomId = 0xac200e59;
    const authorId = 0x44;
    const sentAt = 1_700_000_003_000;

    const optimistic = {
      sender_id: authorId,
      sender_name: 'Me',
      payload: 'wave',
      meshcoreDedupeKey: 'wave',
      channel: MESHCORE_ROOM_MESSAGE_CHANNEL,
      timestamp: sentAt,
      status: 'sending' as const,
      roomServerId: roomId,
      to: roomId,
    };
    upsertMeshcoreMessageWithDedup(ID, optimistic);

    const acked = { ...optimistic, status: 'acked' as const, packetId: 0xdeadbeef };
    const result = upsertMeshcoreMessageWithDedup(ID, acked);

    expect(result.inserted).toBe(false);
    expect(result.message.status).toBe('acked');
    expect(result.message.packetId).toBe(0xdeadbeef);
    expect(useMessageStore.getState().messages[ID][result.canonicalId].status).toBe('acked');
  });

  it('merges optimistic room post failed on exact dedupe key', () => {
    const roomId = 0xac200e59;
    const authorId = 0x55;
    const sentAt = 1_700_000_004_000;

    const optimistic = {
      sender_id: authorId,
      sender_name: 'Me',
      payload: 'oops',
      meshcoreDedupeKey: 'oops',
      channel: MESHCORE_ROOM_MESSAGE_CHANNEL,
      timestamp: sentAt,
      status: 'sending' as const,
      roomServerId: roomId,
      to: roomId,
    };
    upsertMeshcoreMessageWithDedup(ID, optimistic);

    const failed = { ...optimistic, status: 'failed' as const, error: 'timeout' };
    const result = upsertMeshcoreMessageWithDedup(ID, failed);

    expect(result.inserted).toBe(false);
    expect(result.message.status).toBe('failed');
    expect(result.message.error).toBe('timeout');
  });

  it('merges event-131 replay with live event-7 room post within skew window', () => {
    const roomId = 0xac200e59;
    const authorId = 0x33;
    const tsMs = 1_700_000_002_000;

    upsertMeshcoreMessageWithDedup(
      ID,
      buildMeshcoreRoomIncomingMessage({
        rawText: 'Sync replay',
        roomServerId: roomId,
        authorId,
        authorName: 'Bob',
        timestamp: tsMs,
        receivedVia: 'rf',
      }),
    );

    const result = upsertMeshcoreMessageWithDedup(
      ID,
      buildMeshcoreRoomIncomingMessage({
        rawText: 'Sync replay',
        roomServerId: roomId,
        authorId,
        authorName: 'Bob',
        timestamp: tsMs + 500,
        receivedVia: 'rf',
      }),
      meshcoreRoomMessageId(roomId, Math.floor((tsMs + 500) / 1000), authorId, 'Sync replay'),
    );

    expect(result.inserted).toBe(false);
    expect(Object.values(useMessageStore.getState().messages[ID] ?? {})).toHaveLength(1);
  });

  it('upgrades stale reply_id on cross-transport merge (historical row, RF refresh second)', () => {
    const messageB: ChatMessage = {
      sender_id: 100,
      sender_name: 'NV0N',
      payload: 'Message B - reply to this please.',
      channel: 6,
      timestamp: 1780240608140,
      status: 'acked',
    };
    upsertMeshcoreMessageWithDedup(ID, messageB);

    const mqttStale: ChatMessage = {
      sender_id: 203,
      sender_name: 'Wherewolf',
      payload: 'reply to b',
      channel: 6,
      timestamp: 1780240702000,
      status: 'acked',
      receivedVia: 'mqtt',
      replyId: 1780239830519,
      replyPreviewText: 'Thank you.',
      replyPreviewSender: 'NV0N',
      meshcoreDedupeKey: '@[NV0N] reply to b',
    };
    upsertMeshcoreMessageWithDedup(ID, mqttStale);

    const rfRefreshed: ChatMessage = {
      ...mqttStale,
      receivedVia: 'rf',
      replyId: 1780240608140,
      replyPreviewText: 'Message B - reply to this please.',
      replyPreviewSender: 'NV0N',
      meshcoreDedupeKey: 'Wherewolf: @[NV0N] reply to b',
    };
    const result = upsertMeshcoreMessageWithDedup(ID, rfRefreshed);

    expect(result.message.replyId).toBe(1780240608140);
    expect(result.message.replyPreviewText).toContain('Message B');
  });

  it('syncMeshcoreDisplayReplyRepairs upserts store and persists DB when reply metadata changes', () => {
    const tsMs = 1_700_000_030_000;
    const base: ChatMessage = {
      sender_id: 0xabcd1234,
      sender_name: 'Alice',
      channel: 0,
      timestamp: tsMs,
      payload: 'hello',
      receivedVia: 'rf',
    };
    upsertMessage(ID, chatMessageToMessageRecord(base));
    const storeRecords = [chatMessageToMessageRecord(base)];
    const repaired: ChatMessage[] = [
      {
        ...base,
        replyId: 99,
        replyPreviewSender: 'Bob',
        replyPreviewText: 'prior msg',
      },
    ];
    vi.mocked(window.electronAPI.db.saveMeshcoreMessage).mockClear();
    syncMeshcoreDisplayReplyRepairs(ID, storeRecords, repaired);
    const row = Object.values(useMessageStore.getState().messages[ID] ?? {})[0];
    expect(row.replyTo).toBe('99');
    expect(window.electronAPI.db.saveMeshcoreMessage).toHaveBeenCalledWith(
      expect.objectContaining({ identity_id: ID }),
    );
  });

  it('merges optimistic sendReaction row with skewed RF echo into one entry', () => {
    const parentReplyId = 1_719_000_000_000;
    const optimisticTs = 1_780_240_708_234;
    const deviceTs = 1_780_240_600_000;
    const optimistic: ChatMessage = {
      sender_id: 100,
      sender_name: 'Me',
      payload: '👍',
      channel: 25,
      timestamp: optimisticTs,
      status: 'acked',
      emoji: 0x1f44d,
      replyId: parentReplyId,
    };
    upsertMeshcoreMessageWithDedup(ID, optimistic);

    const rfEcho: ChatMessage = {
      sender_id: 100,
      sender_name: 'Me',
      payload: '👍',
      channel: 25,
      timestamp: deviceTs,
      status: 'acked',
      emoji: 0x1f44d,
      replyId: parentReplyId,
      receivedVia: 'rf',
      meshcoreDedupeKey: 'Me: @[durk] 👍',
    };
    const result = upsertMeshcoreMessageWithDedup(ID, rfEcho);
    expect(result.inserted).toBe(false);

    const rows = Object.values(useMessageStore.getState().messages[ID] ?? {});
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tapback).toBe(true);
    expect(rows[0]?.replyTo).toBe(String(parentReplyId));
    expect(rows[0]?.payload).toBe('👍');
  });

  it('merges duplicate RF tapback replays into one entry', () => {
    const tapback: ChatMessage = {
      sender_id: 100,
      sender_name: 'Me',
      payload: '👍',
      channel: 0,
      timestamp: 1_700_000_000_000,
      status: 'acked',
      emoji: 0x1f44d,
      replyId: 42,
      receivedVia: 'rf',
    };
    upsertMeshcoreMessageWithDedup(ID, tapback);

    const replay: ChatMessage = {
      ...tapback,
      timestamp: tapback.timestamp + 45_000,
    };
    const result = upsertMeshcoreMessageWithDedup(ID, replay);
    expect(result.inserted).toBe(false);

    const rows = Object.values(useMessageStore.getState().messages[ID] ?? {});
    expect(rows).toHaveLength(1);
  });

  it('enriches exact-key duplicate with rxHops when first row lacked hops', () => {
    const tsMs = 1_700_000_050_000;
    const channelMsg = buildMeshcoreChannelIncomingMessage([], {
      rawText: 'Alice: hop enrich',
      senderId: 0xabcd1234,
      displayName: 'Alice',
      channel: 0,
      timestamp: tsMs,
      receivedVia: 'rf',
    });
    upsertMeshcoreMessageWithDedup(ID, channelMsg);

    const enriched = { ...channelMsg, rxHops: 3 };
    const result = upsertMeshcoreMessageWithDedup(ID, enriched);
    expect(result.storeUpdated).toBe(true);
    expect(result.message.rxHops).toBe(3);
    const record = useMessageStore.getState().messages[ID][result.canonicalId];
    expect(record).toBeDefined();
    expect(messageRecordToChatMessage(record).rxHops).toBe(3);
  });

  it('does not overwrite existing rxHops on exact-key duplicate', () => {
    const tsMs = 1_700_000_051_000;
    const channelMsg = buildMeshcoreChannelIncomingMessage([], {
      rawText: 'Alice: keep hops',
      senderId: 0xabcd1234,
      displayName: 'Alice',
      channel: 0,
      timestamp: tsMs,
      receivedVia: 'rf',
      rxHops: 2,
    });
    upsertMeshcoreMessageWithDedup(ID, channelMsg);

    const attempt = { ...channelMsg, rxHops: 5 };
    const result = upsertMeshcoreMessageWithDedup(ID, attempt);
    expect(result.message.rxHops).toBe(2);
    const record = useMessageStore.getState().messages[ID][result.canonicalId];
    expect(record).toBeDefined();
    expect(messageRecordToChatMessage(record).rxHops).toBe(2);
  });

  it('merges rxHops on exact-key reply-field upgrade branch', () => {
    const tsMs = 1_700_000_052_000;
    const parentTs = tsMs - 60_000;
    upsertMeshcoreMessageWithDedup(
      ID,
      buildMeshcoreChannelIncomingMessage([], {
        rawText: 'Alice: parent',
        senderId: 0xabcd1234,
        displayName: 'Alice',
        channel: 0,
        timestamp: parentTs,
        receivedVia: 'rf',
      }),
    );
    const reply = buildMeshcoreChannelIncomingMessage(
      [
        {
          sender_id: 0xabcd1234,
          sender_name: 'Alice',
          payload: 'parent',
          channel: 0,
          timestamp: parentTs,
          status: 'acked',
        },
      ],
      {
        rawText: 'Bob: @[Alice] thanks',
        senderId: 0xbeef,
        displayName: 'Bob',
        channel: 0,
        timestamp: tsMs,
        receivedVia: 'rf',
      },
    );
    upsertMeshcoreMessageWithDedup(ID, reply);

    const repaired = { ...reply, replyId: parentTs, rxHops: 1 };
    const result = upsertMeshcoreMessageWithDedup(ID, repaired);
    expect(result.storeUpdated).toBe(true);
    expect(result.message.replyId).toBe(parentTs);
    expect(result.message.rxHops).toBe(1);
  });

  it('retains rxHops on cross-transport MQTT then RF merge', () => {
    const tsMs = 1_700_000_053_000;
    const mqttMsg = buildMeshcoreChannelIncomingMessage([], {
      rawText: 'Alice: cross hops',
      senderId: 0xabcd1234,
      displayName: 'Alice',
      channel: 0,
      timestamp: tsMs,
      receivedVia: 'mqtt',
    });
    upsertMeshcoreMessageWithDedup(ID, mqttMsg);

    const rfMsg: ChatMessage = {
      ...mqttMsg,
      timestamp: tsMs + 500,
      receivedVia: 'rf',
      rxHops: 2,
    };
    const result = upsertMeshcoreMessageWithDedup(ID, rfMsg);
    expect(result.message.receivedVia).toBe('both');
    expect(result.message.rxHops).toBe(2);
  });

  it('merges room Unknown (sender_id 0) with a named twin into one resolved row', () => {
    const roomId = 0x6c08b3d9;
    const authorId = 1429514792;
    const tsMs = 1_786_817_958_000;
    const named = buildMeshcoreRoomIncomingMessage({
      rawText: 'Test 12:19',
      roomServerId: roomId,
      authorId,
      authorName: '🛜 NV0N 01',
      timestamp: tsMs,
      receivedVia: 'rf',
    });
    const unknown = buildMeshcoreRoomIncomingMessage({
      rawText: 'Test 12:19',
      roomServerId: roomId,
      authorId: 0,
      authorName: 'Unknown',
      timestamp: tsMs,
      receivedVia: 'rf',
    });
    upsertMeshcoreMessageWithDedup(ID, named);
    const result = upsertMeshcoreMessageWithDedup(ID, unknown);
    expect(result.inserted).toBe(false);
    expect(result.message.sender_id).toBe(authorId);
    expect(result.message.sender_name).toBe('🛜 NV0N 01');
    expect(Object.values(useMessageStore.getState().messages[ID] ?? {})).toHaveLength(1);
  });

  it('upgrades an existing Unknown room row when a named twin arrives', () => {
    const roomId = 0x6c08b3d9;
    const authorId = 1429514792;
    const tsMs = 1_786_979_939_000;
    upsertMeshcoreMessageWithDedup(
      ID,
      buildMeshcoreRoomIncomingMessage({
        rawText: '@[🛜 NV0N 01] 👋',
        roomServerId: roomId,
        authorId: 0,
        authorName: 'Unknown',
        timestamp: tsMs,
        receivedVia: 'rf',
      }),
    );
    const result = upsertMeshcoreMessageWithDedup(
      ID,
      buildMeshcoreRoomIncomingMessage({
        rawText: '@[🛜 NV0N 01] 👋',
        roomServerId: roomId,
        authorId,
        authorName: '🛜 NV0N 01',
        timestamp: tsMs,
        receivedVia: 'rf',
      }),
    );
    expect(result.inserted).toBe(false);
    expect(result.message.sender_id).toBe(authorId);
    expect(result.message.sender_name).toBe('🛜 NV0N 01');
    expect(Object.values(useMessageStore.getState().messages[ID] ?? {})).toHaveLength(1);
  });

  it('does not merge Unknown into an arbitrary sender when two resolved peers share room/body/time', () => {
    const roomId = 0x6c08b3d9;
    const tsMs = 1_786_900_000_000;
    const alice = buildMeshcoreRoomIncomingMessage({
      rawText: 'hello room',
      roomServerId: roomId,
      authorId: 0x11111111,
      authorName: 'Alice',
      timestamp: tsMs,
      receivedVia: 'rf',
    });
    const bob = buildMeshcoreRoomIncomingMessage({
      rawText: 'hello room',
      roomServerId: roomId,
      authorId: 0x22222222,
      authorName: 'Bob',
      timestamp: tsMs,
      receivedVia: 'rf',
    });
    const unknown = buildMeshcoreRoomIncomingMessage({
      rawText: 'hello room',
      roomServerId: roomId,
      authorId: 0,
      authorName: 'Unknown',
      timestamp: tsMs,
      receivedVia: 'rf',
    });
    upsertMeshcoreMessageWithDedup(ID, alice);
    upsertMeshcoreMessageWithDedup(ID, bob);
    const result = upsertMeshcoreMessageWithDedup(ID, unknown);
    expect(result.inserted).toBe(true);
    expect(result.message.sender_id).toBe(0);
    expect(result.message.sender_name).toBe('Unknown');
    const rows = Object.values(useMessageStore.getState().messages[ID] ?? {});
    expect(rows).toHaveLength(3);
    expect(rows.filter((r) => r.senderName === 'Unknown' || r.from === 0)).toHaveLength(1);
  });
});

describe('meshcoreStoreDedup receipts when a duplicate moves a row to a new id', () => {
  afterEach(() => {
    useMessageStore.setState({ messages: {} });
  });

  const roomId = 0xac200e59;
  const authorId = 0x11;
  const storedTsMs = 1_700_000_000_000;
  const repeatTsMs = storedTsMs + 30_000;
  const text = 'Testing receipts';

  function storedRoomPost(receivedAt: number | undefined) {
    const post = buildMeshcoreRoomIncomingMessage({
      rawText: text,
      roomServerId: roomId,
      authorId,
      authorName: 'NV0N 01',
      timestamp: storedTsMs,
      receivedVia: 'rf',
    });
    const record = chatMessageToMessageRecord({ ...post, status: 'acked' });
    record.id = meshcoreRoomMessageId(roomId, storedTsMs / 1000, authorId, text);
    if (receivedAt == null) {
      // Loaded from SQLite, saved before receipt times were kept.
      upsertMessageRecordsForIdentity(ID, [record]);
    } else {
      upsertMessage(ID, { ...record, receivedAt });
    }
    return record.id;
  }

  function repeatedRoomPost() {
    const repeat = buildMeshcoreRoomIncomingMessage({
      rawText: text,
      roomServerId: roomId,
      authorId,
      authorName: 'NV0N 01',
      timestamp: repeatTsMs,
      receivedVia: 'rf',
    });
    const preferredId = meshcoreRoomMessageId(roomId, repeatTsMs / 1000, authorId, text);
    return upsertMeshcoreMessageWithDedup(ID, { ...repeat, receivedAt: 9_000 }, preferredId);
  }

  it('keeps the stored room post receipt when a repeat merges under its router id', () => {
    const storedId = storedRoomPost(5_000);
    const result = repeatedRoomPost();

    expect(result.inserted).toBe(false);
    expect(result.canonicalId).not.toBe(storedId);
    expect(result.message.receivedAt).toBe(5_000);
    const rows = Object.values(useMessageStore.getState().messages[ID] ?? {});
    expect(rows).toHaveLength(1);
    expect(rows[0]?.receivedAt).toBe(5_000);
  });

  it('keeps a room post saved without a receipt without one when a repeat merges', () => {
    storedRoomPost(undefined);
    const result = repeatedRoomPost();

    expect(result.inserted).toBe(false);
    expect(result.message.receivedAt).toBeUndefined();
    const rows = Object.values(useMessageStore.getState().messages[ID] ?? {});
    expect(rows).toHaveLength(1);
    expect(rows[0]?.receivedAt).toBeUndefined();
  });

  it('keeps a channel row saved without a receipt without one when an MQTT copy merges', () => {
    const tsSec = 1_700_000_010;
    upsertMessageRecordsForIdentity(ID, [
      {
        id: meshcoreChannelMessageStoreId(0, tsSec, 0xabcd1234),
        from: 0xabcd1234,
        senderName: 'Alice',
        to: 0xffffffff,
        payload: 'hello mesh',
        channelIndex: 0,
        timestamp: tsSec * 1000,
        receivedVia: 'rf',
      },
    ]);
    const mqttCopy = buildMeshcoreChannelIncomingMessage([], {
      rawText: 'Alice: hello mesh',
      senderId: 0xabcd1234,
      displayName: 'Alice',
      channel: 0,
      timestamp: tsSec * 1000 + 500,
      receivedVia: 'mqtt',
    });

    const result = upsertMeshcoreMessageWithDedup(
      ID,
      { ...mqttCopy, receivedAt: 9_000 },
      'router-mqtt-copy',
    );

    expect(result.inserted).toBe(false);
    expect(result.canonicalId).toBe('router-mqtt-copy');
    const rows = Object.values(useMessageStore.getState().messages[ID] ?? {});
    expect(rows).toHaveLength(1);
    expect(rows[0]?.receivedAt).toBeUndefined();
  });

  const thumbsUp = String.fromCodePoint(0x1f44d);
  const tapbackReplay: ChatMessage = {
    sender_id: 100,
    sender_name: 'Me',
    payload: thumbsUp,
    channel: 0,
    timestamp: 1_700_000_000_000,
    status: 'acked',
    emoji: 0x1f44d,
    replyId: 42,
    receivedVia: 'rf',
  };
  const dmLine: ChatMessage = {
    sender_id: 0x22,
    sender_name: 'Bob',
    payload: 'see you there',
    channel: -1,
    to: 0x99,
    timestamp: 1_700_000_100_000,
    status: 'acked',
    receivedVia: 'rf',
  };
  const repeatCases: [string, ChatMessage, ChatMessage][] = [
    [
      'a channel RF repeat',
      buildMeshcoreChannelIncomingMessage([], {
        rawText: 'Alice: hello again',
        senderId: 0xabcd1234,
        displayName: 'Alice',
        channel: 0,
        timestamp: 1_700_000_020_000,
        receivedVia: 'rf',
      }),
      buildMeshcoreChannelIncomingMessage([], {
        rawText: 'Alice: hello again',
        senderId: 0xabcd1234,
        displayName: 'Alice',
        channel: 0,
        timestamp: 1_700_000_080_000,
        receivedVia: 'rf',
      }),
    ],
    [
      'a tapback RF echo',
      {
        sender_id: 100,
        sender_name: 'Me',
        payload: thumbsUp,
        channel: 25,
        timestamp: 1_780_240_708_234,
        status: 'acked',
        emoji: 0x1f44d,
        replyId: 1_719_000_000_000,
      },
      {
        sender_id: 100,
        sender_name: 'Me',
        payload: thumbsUp,
        channel: 25,
        timestamp: 1_780_240_600_000,
        status: 'acked',
        emoji: 0x1f44d,
        replyId: 1_719_000_000_000,
        receivedVia: 'rf',
        meshcoreDedupeKey: 'Me: @[durk] ' + thumbsUp,
      },
    ],
    ['a tapback RF replay', tapbackReplay, { ...tapbackReplay, timestamp: 1_700_000_045_000 }],
    ['a DM RF repeat', dmLine, { ...dmLine, timestamp: 1_700_000_130_000 }],
  ];

  it.each(repeatCases)(
    'keeps a row saved without a receipt without one when %s merges under a new id',
    (_name, first, repeat) => {
      const record = chatMessageToMessageRecord(first);
      record.id = meshcoreMessageStoreId(first);
      upsertMessageRecordsForIdentity(ID, [record]);

      const result = upsertMeshcoreMessageWithDedup(
        ID,
        { ...repeat, receivedAt: 9_000 },
        'router-repeat',
      );

      expect(result.inserted).toBe(false);
      expect(result.canonicalId).toBe('router-repeat');
      const rows = Object.values(useMessageStore.getState().messages[ID] ?? {});
      expect(rows).toHaveLength(1);
      expect(rows[0]?.receivedAt).toBeUndefined();
    },
  );

  it.each(repeatCases)(
    'keeps the stored receipt when %s merges under a new id',
    (_name, first, repeat) => {
      const record = chatMessageToMessageRecord(first);
      record.id = meshcoreMessageStoreId(first);
      upsertMessage(ID, { ...record, receivedAt: 5_000 });

      const result = upsertMeshcoreMessageWithDedup(
        ID,
        { ...repeat, receivedAt: 9_000 },
        'router-repeat',
      );

      expect(result.canonicalId).toBe('router-repeat');
      expect(result.message.receivedAt).toBe(5_000);
      const rows = Object.values(useMessageStore.getState().messages[ID] ?? {});
      expect(rows).toHaveLength(1);
      expect(rows[0]?.receivedAt).toBe(5_000);
    },
  );
});
