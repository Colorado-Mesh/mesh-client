import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { addIdentity } from '../stores/identityStore';
import { useMessageStore } from '../stores/messageStore';
import { useNodeStore } from '../stores/nodeStore';
import { packetRouter } from './drivers/PacketRouter';
import {
  flushMeshcoreMessageWrites,
  resetCoalescedMeshcoreMessageWritesForTests,
} from './ingest/coalescedMeshcoreMessageWrites';
import { attachMeshcoreIngest } from './ingest/meshcoreIngest';
import { registerMeshcorePubKey } from './meshcore/meshcorePubKeyRegistry';
import {
  MESHCORE_TXT_TYPE_CLI_COMMAND,
  MESHCORE_TXT_TYPE_CLI_DATA,
  MESHCORE_TXT_TYPE_PLAIN,
  MESHCORE_TXT_TYPE_SIGNED_PLAIN,
} from './meshcoreChannelText';
import {
  decodeMeshcoreDirectMessageEvents,
  dispatchMeshcoreWaitingContactMessage,
} from './meshcoreDirectMessageDecode';
import { meshcoreRoomMessageId } from './meshcoreRoomMessageRouting';
import { listChatMessagesFromStore } from './meshcoreStoreDedup';
import { meshcoreCompanionRxPathLenToHopCount, pubkeyToNodeId } from './meshcoreUtils';
import { meshcoreProtocol } from './protocols/MeshCoreProtocol';

const ID = 'meshcore-waiting-decode-test';

describe('decodeMeshcoreDirectMessageEvents', () => {
  it('emits meshcore_cli_response for txtType CLI data', () => {
    const pubKey = Uint8Array.from({ length: 32 }, (_, i) => i + 7);
    const nodeId = pubkeyToNodeId(pubKey);
    registerMeshcorePubKey(nodeId, pubKey);
    const prefixHex = Array.from(pubKey.slice(0, 6))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const prefixMap = new Map<string, number>([[prefixHex, nodeId]]);
    const events = decodeMeshcoreDirectMessageEvents(
      {
        pubKeyPrefix: pubKey.slice(0, 6),
        text: 'clock sync ok',
        senderTimestamp: 1_700_000_050,
        txtType: MESHCORE_TXT_TYPE_CLI_DATA,
      },
      prefixMap,
      new Set(),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      type: 'meshcore_cli_response',
      payload: {
        text: 'clock sync ok',
        senderNodeId: nodeId,
        pubKeyPrefixHex: prefixHex,
      },
    });
  });

  it('turns a refused inbound remote CLI command (txtType 3) into a device log, never chat', () => {
    const pubKey = Uint8Array.from({ length: 32 }, (_, i) => i + 40);
    const prefixHex = Array.from(pubKey.slice(0, 6))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    const events = decodeMeshcoreDirectMessageEvents(
      {
        pubKeyPrefix: pubKey.slice(0, 6),
        text: 'ab|set wifi.pwd hunter2',
        senderTimestamp: 1_700_000_060,
        txtType: MESHCORE_TXT_TYPE_CLI_COMMAND,
      },
      new Map(),
      new Set(),
    );
    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe('device_log');
    const message = events[0]?.type === 'device_log' ? events[0].payload.message : '';
    expect(message).toContain(prefixHex);
    expect(message).not.toContain('hunter2');
  });

  it('includes author in room message id for SignedPlain posts', () => {
    const roomPubKey = Uint8Array.from({ length: 32 }, (_, i) => i + 10);
    const authorPubKey = Uint8Array.from({ length: 32 }, (_, i) => i + 20);
    const roomId = pubkeyToNodeId(roomPubKey);
    const authorId = pubkeyToNodeId(authorPubKey);
    registerMeshcorePubKey(roomId, roomPubKey);
    registerMeshcorePubKey(authorId, authorPubKey);

    const prefixMap = new Map<string, number>([
      [
        Array.from(roomPubKey.slice(0, 4))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join(''),
        roomId,
      ],
      [
        Array.from(authorPubKey.slice(0, 4))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join(''),
        authorId,
      ],
    ]);
    const roomNodeIds = new Set<number>([roomId]);
    const authorPrefix = String.fromCharCode(
      authorPubKey[0] & 0xff,
      authorPubKey[1] & 0xff,
      authorPubKey[2] & 0xff,
      authorPubKey[3] & 0xff,
    );

    const events = decodeMeshcoreDirectMessageEvents(
      {
        pubKeyPrefix: roomPubKey.slice(0, 6),
        text: `${authorPrefix}Hello room`,
        senderTimestamp: 1_700_000_100,
        txtType: MESHCORE_TXT_TYPE_SIGNED_PLAIN,
      },
      prefixMap,
      roomNodeIds,
    );

    const text = events.find((e) => e.type === 'text_message');
    expect(text?.type === 'text_message' && text.payload.id).toBe(
      meshcoreRoomMessageId(roomId, 1_700_000_100, authorId, 'Hello room'),
    );
  });

  describe('room post id matches the id a reload builds', () => {
    const roomPubKey = Uint8Array.from({ length: 32 }, (_, i) => i + 60);
    const roomId = pubkeyToNodeId(roomPubKey);
    const roomPrefixHex = Array.from(roomPubKey.slice(0, 4))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');

    function decodeRoomLine(text: string, txtType: number, senderTimestamp: number) {
      registerMeshcorePubKey(roomId, roomPubKey);
      const events = decodeMeshcoreDirectMessageEvents(
        { pubKeyPrefix: roomPubKey.slice(0, 6), text, senderTimestamp, txtType },
        new Map<string, number>([[roomPrefixHex, roomId]]),
        new Set<number>([roomId]),
      );
      const message = events.find((e) => e.type === 'text_message');
      return message?.type === 'text_message' ? message.payload.id : undefined;
    }

    // Ingest stores a room line with no author prefix under the room server as its author, so a
    // reload keys it `room:<room>:<room>:<second>:<body>`; the live id must be the same.
    it.each(['Bot Stats (24h): 3 posts', 'Hi'])('keys the room own line %j by the room', (line) => {
      expect(decodeRoomLine(line, MESHCORE_TXT_TYPE_PLAIN, 1_700_000_200)).toBe(
        meshcoreRoomMessageId(roomId, 1_700_000_200, roomId, line),
      );
    });

    it('leaves an unresolved signed author out of the id', () => {
      // A four-byte author prefix that no known node has.
      const stranger = String.fromCharCode(1, 2, 3, 4);
      expect(
        decodeRoomLine(
          `${stranger}post from a stranger`,
          MESHCORE_TXT_TYPE_SIGNED_PLAIN,
          1_700_000_300,
        ),
      ).toBe(meshcoreRoomMessageId(roomId, 1_700_000_300, undefined, 'post from a stranger'));
    });
  });

  it('sets hopCount from companion pathLen on DM decode', () => {
    const pubKey = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const nodeId = pubkeyToNodeId(pubKey);
    registerMeshcorePubKey(nodeId, pubKey);
    const prefixMap = new Map<string, number>([
      [
        Array.from(pubKey.slice(0, 4))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join(''),
        nodeId,
      ],
    ]);
    const events = decodeMeshcoreDirectMessageEvents(
      {
        pubKeyPrefix: pubKey.slice(0, 6),
        text: 'hello',
        senderTimestamp: 1_700_000_200,
        pathLen: 0xff,
      },
      prefixMap,
      new Set(),
    );
    const text = events.find((e) => e.type === 'text_message');
    expect(text?.type === 'text_message' && text.payload.hopCount).toBe(0);
  });
});

describe('dispatchMeshcoreWaitingContactMessage', () => {
  const saveMeshcoreMessage = vi.fn().mockResolvedValue(undefined);
  const saveMeshcoreMessages = vi.fn().mockResolvedValue({ changes: 0 });

  beforeEach(() => {
    resetCoalescedMeshcoreMessageWritesForTests();
    vi.spyOn(window.electronAPI.db, 'saveMeshcoreMessage').mockImplementation(saveMeshcoreMessage);
    vi.spyOn(window.electronAPI.db, 'saveMeshcoreMessages').mockImplementation(
      saveMeshcoreMessages,
    );
    saveMeshcoreMessage.mockClear();
    saveMeshcoreMessages.mockClear();
    useMessageStore.setState({ messages: {} });
    useNodeStore.setState({ nodes: {}, traceRoutes: {}, waypoints: {}, neighborInfo: {} });
    addIdentity({
      id: ID,
      protocol: meshcoreProtocol,
      signature: 'meshcore:waiting-test',
      transports: [],
      createdAt: Date.now(),
      lastSeenAt: Date.now(),
    });
  });

  afterEach(async () => {
    await flushMeshcoreMessageWrites();
    resetCoalescedMeshcoreMessageWritesForTests();
  });

  function persistedPayloads(): string[] {
    const fromBatch = saveMeshcoreMessages.mock.calls.flatMap((call) =>
      (call[0] as { payload?: string }[]).map((row) => row.payload ?? ''),
    );
    const fromSingle = saveMeshcoreMessage.mock.calls.map(
      (call) => (call[0] as { payload?: string }).payload ?? '',
    );
    return [...fromBatch, ...fromSingle];
  }

  it('persists event-131 room backlog through PacketRouter when identity is bound', async () => {
    const roomPubKey = Uint8Array.from({ length: 32 }, (_, i) => i + 30);
    const authorPubKey = Uint8Array.from({ length: 32 }, (_, i) => i + 40);
    const roomId = pubkeyToNodeId(roomPubKey);
    const authorId = pubkeyToNodeId(authorPubKey);
    registerMeshcorePubKey(roomId, roomPubKey);
    registerMeshcorePubKey(authorId, authorPubKey);

    useNodeStore.setState({
      nodes: {
        [ID]: {
          [roomId]: { nodeId: roomId, longName: 'NV0N ROOM', hwModel: 'Room' },
          [authorId]: { nodeId: authorId, longName: 'NV0N 01', hwModel: 'Chat' },
        },
      },
      traceRoutes: {},
      waypoints: {},
      neighborInfo: {},
    });

    const prefixMap = new Map<string, number>([
      [
        Array.from(roomPubKey.slice(0, 4))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join(''),
        roomId,
      ],
      [
        Array.from(authorPubKey.slice(0, 4))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join(''),
        authorId,
      ],
    ]);
    const authorPrefix = String.fromCharCode(
      authorPubKey[0] & 0xff,
      authorPubKey[1] & 0xff,
      authorPubKey[2] & 0xff,
      authorPubKey[3] & 0xff,
    );

    const detach = attachMeshcoreIngest(ID);
    dispatchMeshcoreWaitingContactMessage(
      ID,
      {
        pubKeyPrefix: roomPubKey.slice(0, 6),
        text: `${authorPrefix}Sync replay post`,
        senderTimestamp: 1_700_000_200,
        txtType: MESHCORE_TXT_TYPE_SIGNED_PLAIN,
      },
      prefixMap,
      new Set([roomId]),
      (event, identityId) => {
        packetRouter.dispatch(event, identityId);
      },
    );
    detach();

    const storeId = meshcoreRoomMessageId(roomId, 1_700_000_200, authorId, 'Sync replay post');
    expect(useMessageStore.getState().messages[ID][storeId].payload).toBe('Sync replay post');
    await flushMeshcoreMessageWrites();
    expect(persistedPayloads()).toContain('Sync replay post');
    const rows = saveMeshcoreMessages.mock.calls.flatMap(
      (call) => call[0] as { room_server_id?: number; channel_idx?: number; payload?: string }[],
    );
    expect(
      rows.some(
        (r) =>
          r.payload === 'Sync replay post' && r.room_server_id === roomId && r.channel_idx === -2,
      ),
    ).toBe(true);
  });

  it('strips binary prefix on event-131 replay without txtType (official app path)', () => {
    const roomPubKey = Uint8Array.from({ length: 32 }, (_, i) => i + 30);
    const authorPubKey = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    authorPubKey.set([0x93, 0x6c, 0x73, 0x49], 0);
    const roomId = pubkeyToNodeId(roomPubKey);
    const authorId = pubkeyToNodeId(authorPubKey);
    registerMeshcorePubKey(roomId, roomPubKey);
    registerMeshcorePubKey(authorId, authorPubKey);

    useNodeStore.setState({
      nodes: {
        [ID]: {
          [roomId]: { nodeId: roomId, longName: 'NV0N ROOM', hwModel: 'Room' },
          [authorId]: { nodeId: authorId, longName: 'NV0N 01', hwModel: 'Chat' },
        },
      },
      traceRoutes: {},
      waypoints: {},
      neighborInfo: {},
    });

    const prefixMap = new Map<string, number>([
      [
        Array.from(roomPubKey.slice(0, 4))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join(''),
        roomId,
      ],
      [
        Array.from(authorPubKey.slice(0, 4))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join(''),
        authorId,
      ],
    ]);
    const authorPrefix = String.fromCharCode(0x93, 0x6c, 0x73, 0x49);

    const detach = attachMeshcoreIngest(ID);
    dispatchMeshcoreWaitingContactMessage(
      ID,
      {
        pubKeyPrefix: roomPubKey.slice(0, 6),
        text: `${authorPrefix}From og app backlog`,
        senderTimestamp: 1_700_000_300,
      },
      prefixMap,
      new Set([roomId]),
      (event, identityId) => {
        packetRouter.dispatch(event, identityId);
      },
    );
    detach();

    const storeId = meshcoreRoomMessageId(roomId, 1_700_000_300, authorId, 'From og app backlog');
    expect(useMessageStore.getState().messages[ID][storeId].payload).toBe('From og app backlog');
  });

  function dmSender(firstByte: number) {
    const pubKey = Uint8Array.from({ length: 32 }, (_, i) => i + firstByte);
    const nodeId = pubkeyToNodeId(pubKey);
    registerMeshcorePubKey(nodeId, pubKey);
    const prefixMap = new Map<string, number>([
      [
        Array.from(pubKey.slice(0, 4))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join(''),
        nodeId,
      ],
    ]);
    return { pubKey, nodeId, prefixMap };
  }

  function deliverDms(
    sender: ReturnType<typeof dmSender>,
    dms: readonly { text: string; senderTimestamp: number; pathLen: number }[],
  ): void {
    const detach = attachMeshcoreIngest(ID);
    for (const dm of dms) {
      dispatchMeshcoreWaitingContactMessage(
        ID,
        { pubKeyPrefix: sender.pubKey.slice(0, 6), ...dm },
        sender.prefixMap,
        new Set(),
        (event, identityId) => {
          packetRouter.dispatch(event, identityId);
        },
      );
    }
    detach();
  }

  function dmRowsFrom(nodeId: number) {
    return listChatMessagesFromStore(ID)
      .filter((m) => m.channel === -1 && m.sender_id === nodeId)
      .sort((a, b) => (a.localOrder ?? 0) - (b.localOrder ?? 0))
      .map((m) => ({ payload: m.payload, rxHops: m.rxHops }));
  }

  it('keeps two different DMs from one contact in the same second as two rows', async () => {
    const sender = dmSender(60);
    deliverDms(sender, [
      { text: 'first of two', senderTimestamp: 1_700_000_400, pathLen: 1 },
      { text: 'second of two', senderTimestamp: 1_700_000_400, pathLen: 3 },
    ]);

    expect(dmRowsFrom(sender.nodeId)).toEqual([
      { payload: 'first of two', rxHops: meshcoreCompanionRxPathLenToHopCount(1) },
      { payload: 'second of two', rxHops: meshcoreCompanionRxPathLenToHopCount(3) },
    ]);
    await flushMeshcoreMessageWrites();
    expect(persistedPayloads()).toEqual(expect.arrayContaining(['first of two', 'second of two']));
  });

  it('merges a repeat delivery of the same DM into one row', () => {
    // 100 avoids the folded-id collision between the i+30 room key and i+70 in this file.
    const sender = dmSender(100);
    const dm = { text: 'said once', senderTimestamp: 1_700_000_500, pathLen: 2 };
    deliverDms(sender, [dm, dm]);

    expect(dmRowsFrom(sender.nodeId)).toEqual([
      { payload: 'said once', rxHops: meshcoreCompanionRxPathLenToHopCount(2) },
    ]);
  });
});
