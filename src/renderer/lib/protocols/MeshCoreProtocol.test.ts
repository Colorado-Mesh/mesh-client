import type { Connection } from '@liamcottle/meshcore.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearMeshcorePubKeyRegistry,
  registerMeshcorePubKey,
} from '../meshcore/meshcorePubKeyRegistry';
import { pubkeyToNodeId } from '../meshcoreUtils';
import { meshcoreProtocol } from './MeshCoreProtocol';
import type { DomainEvent } from './Protocol';

const EVENT_ADVERT = 128;
const EVENT_CHANNEL_MESSAGE = 8;
const EVENT_CHANNEL_DATA = 27;
const EVENT_DIRECT_MESSAGE = 7;
const EVENT_PATH_UPDATED = 129;
const EVENT_DM_ACK = 130;
const EVENT_WAITING_MESSAGES = 131;
const EVENT_RF_RX = 136;
const EVENT_CONTACT_DELETED = 0x8f;
const EVENT_CONTACTS_FULL = 0x90;
const EVENT_DISCONNECTED = 'disconnected';

function mockMeshCoreConnection() {
  const handlers = new Map<string | number, Set<(...args: unknown[]) => void>>();
  const bus = {
    on(event: string | number, cb: (...args: unknown[]) => void) {
      if (!handlers.has(event)) handlers.set(event, new Set());
      handlers.get(event)!.add(cb);
    },
    off(event: string | number, cb: (...args: unknown[]) => void) {
      handlers.get(event)?.delete(cb);
    },
    emit(event: string | number, data: unknown) {
      for (const cb of handlers.get(event) ?? []) cb(data);
    },
    getSelfInfo: vi.fn().mockResolvedValue({ publicKey: new Uint8Array(32).fill(1) }),
  };
  return bus;
}

describe('MeshCoreProtocol.subscribe', () => {
  beforeEach(() => {
    clearMeshcorePubKeyRegistry();
    vi.spyOn(meshcoreProtocol, 'createDevice').mockResolvedValue(
      mockMeshCoreConnection() as unknown as Connection,
    );
  });

  it('emits node_info and position on advert', () => {
    const conn = mockMeshCoreConnection();
    const events: DomainEvent[] = [];
    const teardown = meshcoreProtocol.subscribe(conn, (e) => events.push(e));
    const publicKey = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    conn.emit(EVENT_ADVERT, {
      publicKey,
      advName: 'Test',
      lastAdvert: 1_700_000_000,
      advLat: 40_000_000,
      advLon: -105_000_000,
    });
    expect(events.some((e) => e.type === 'node_info')).toBe(true);
    expect(events.some((e) => e.type === 'position')).toBe(true);
    const pos = events.find((e) => e.type === 'position');
    expect(pos?.type === 'position' && pos.payload.timestamp).toBe(1_700_000_000_000);
    teardown();
  });

  it('emits meshcore_path_updated on path-updated (129)', () => {
    const conn = mockMeshCoreConnection();
    const events: DomainEvent[] = [];
    const teardown = meshcoreProtocol.subscribe(conn, (e) => events.push(e));
    const publicKey = Uint8Array.from({ length: 32 }, (_, i) => (i + 3) % 256);
    conn.emit(EVENT_PATH_UPDATED, { publicKey });
    const pathEv = events.find((e) => e.type === 'meshcore_path_updated');
    expect(pathEv).toMatchObject({
      type: 'meshcore_path_updated',
      payload: expect.objectContaining({ publicKey }),
    });
    expect(pathEv?.type === 'meshcore_path_updated' && pathEv.payload.nodeId).not.toBe(0);
    teardown();
  });

  it('emits text_message on channel message', () => {
    const conn = mockMeshCoreConnection();
    const events: DomainEvent[] = [];
    const teardown = meshcoreProtocol.subscribe(conn, (e) => events.push(e));
    conn.emit(EVENT_CHANNEL_MESSAGE, {
      channelIdx: 0,
      text: 'hello mesh',
      senderTimestamp: 1_700_000,
    });
    const text = events.find((e) => e.type === 'text_message');
    expect(text).toMatchObject({
      type: 'text_message',
      payload: expect.objectContaining({ payload: 'hello mesh', channelIndex: 0 }),
    });
    teardown();
  });

  it('assigns distinct ids to different senders sharing a channel/second', () => {
    // Companion channel events carry no sender id, only the raw wire text — two different
    // senders posting in the same channel within the same second must not collide on id.
    const conn = mockMeshCoreConnection();
    const events: DomainEvent[] = [];
    const teardown = meshcoreProtocol.subscribe(conn, (e) => events.push(e));
    conn.emit(EVENT_CHANNEL_MESSAGE, {
      channelIdx: 0,
      text: 'Alice: hello mesh',
      senderTimestamp: 1_700_000,
    });
    conn.emit(EVENT_CHANNEL_MESSAGE, {
      channelIdx: 0,
      text: 'Bob: hello mesh',
      senderTimestamp: 1_700_000,
    });
    const ids = events
      .filter((e) => e.type === 'text_message')
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
      .map((e) => (e.type === 'text_message' ? e.payload.id : undefined));
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    teardown();
  });

  it('maps channel pathLen to hopCount (0xFF = direct)', () => {
    const conn = mockMeshCoreConnection();
    const events: DomainEvent[] = [];
    const teardown = meshcoreProtocol.subscribe(conn, (e) => events.push(e));
    conn.emit(EVENT_CHANNEL_MESSAGE, {
      channelIdx: 0,
      text: 'hello mesh',
      senderTimestamp: 1_700_000,
      pathLen: 0xff,
    });
    const direct = events.find((e) => e.type === 'text_message');
    expect(direct?.type === 'text_message' && direct.payload.hopCount).toBe(0);
    expect(direct?.type === 'text_message' && direct.payload.pathHashSizeBytes).toBeUndefined();
    events.length = 0;
    conn.emit(EVENT_CHANNEL_MESSAGE, {
      channelIdx: 0,
      text: 'multi hop',
      senderTimestamp: 1_700_001,
      pathLen: 3,
    });
    const flood = events.find((e) => e.type === 'text_message');
    expect(flood?.type === 'text_message' && flood.payload.hopCount).toBe(3);
    expect(flood?.type === 'text_message' && flood.payload.pathHashSizeBytes).toBe(1);
    teardown();
  });

  it('unpacks packed multibyte pathLen on channel messages (e.g. 65 → 1 hop @ 2-byte)', () => {
    const conn = mockMeshCoreConnection();
    const events: DomainEvent[] = [];
    const teardown = meshcoreProtocol.subscribe(conn, (e) => events.push(e));
    conn.emit(EVENT_CHANNEL_MESSAGE, {
      channelIdx: 0,
      text: 'packed hops',
      senderTimestamp: 1_700_002,
      pathLen: 65, // pack(1, 2-byte hashes)
    });
    const text = events.find((e) => e.type === 'text_message');
    expect(text?.type === 'text_message' && text.payload.hopCount).toBe(1);
    expect(text?.type === 'text_message' && text.payload.pathHashSizeBytes).toBe(2);
    teardown();
  });

  it('maps DM pathLen to hopCount and pathHashSizeBytes', () => {
    const publicKey = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const nodeId = pubkeyToNodeId(publicKey);
    registerMeshcorePubKey(nodeId, publicKey);
    const conn = mockMeshCoreConnection();
    const events: DomainEvent[] = [];
    const teardown = meshcoreProtocol.subscribe(conn, (e) => events.push(e));
    conn.emit(EVENT_DIRECT_MESSAGE, {
      pubKeyPrefix: publicKey.slice(0, 6),
      text: 'weather report',
      senderTimestamp: 1_700_000_300,
      txtType: 0,
      pathLen: 2,
    });
    const text = events.find((e) => e.type === 'text_message');
    expect(text?.type === 'text_message' && text.payload.hopCount).toBe(2);
    expect(text?.type === 'text_message' && text.payload.pathHashSizeBytes).toBe(1);
    teardown();
  });

  it('routes transport status channel lines to device_log instead of chat', () => {
    const conn = mockMeshCoreConnection();
    const events: DomainEvent[] = [];
    const teardown = meshcoreProtocol.subscribe(conn, (e) => events.push(e));
    conn.emit(EVENT_CHANNEL_MESSAGE, {
      channelIdx: 6,
      text: 'ack @[Nix Mobile 3] | 07,3e | SNR: -1.75 dB | RSSI: -90 dBm | Received at: 16:44:41',
      senderTimestamp: 1_700_000,
    });
    expect(events.some((e) => e.type === 'text_message')).toBe(false);
    const log = events.find((e) => e.type === 'device_log');
    expect(log).toMatchObject({
      type: 'device_log',
      payload: expect.objectContaining({
        source: 'meshcore',
        message: expect.stringContaining('SNR: -1.75'),
      }),
    });
    teardown();
  });

  it('routes firmware bot replies on channels to chat', () => {
    const conn = mockMeshCoreConnection();
    const events: DomainEvent[] = [];
    const teardown = meshcoreProtocol.subscribe(conn, (e) => events.push(e));
    conn.emit(EVENT_CHANNEL_MESSAGE, {
      channelIdx: 6,
      text: 'CO Bot: [2552] @[Nix Mobile 3] | 1 hops, 1-byte hashes, SNR -1.75 | recv 16:44:41',
      senderTimestamp: 1_700_000,
    });
    expect(events.some((e) => e.type === 'device_log')).toBe(false);
    expect(events.find((e) => e.type === 'text_message')).toMatchObject({
      payload: expect.objectContaining({ channelIndex: 6 }),
    });
    teardown();
  });

  it('resolves DM sender from global pubkey registry without a live advert in this subscription', () => {
    const publicKey = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const nodeId = pubkeyToNodeId(publicKey);
    registerMeshcorePubKey(nodeId, publicKey);
    const conn = mockMeshCoreConnection();
    const events: DomainEvent[] = [];
    const teardown = meshcoreProtocol.subscribe(conn, (e) => events.push(e));
    conn.emit(EVENT_DIRECT_MESSAGE, {
      pubKeyPrefix: publicKey.slice(0, 6),
      text: 'weather report',
      senderTimestamp: 1_700_000_300,
      txtType: 0,
    });
    const text = events.find((e) => e.type === 'text_message');
    expect(text).toMatchObject({
      type: 'text_message',
      payload: expect.objectContaining({
        from: nodeId,
        channelIndex: -1,
        payload: 'weather report',
      }),
    });
    teardown();
  });

  it('emits room-shaped text_message for SignedPlain direct messages', () => {
    const conn = mockMeshCoreConnection();
    const events: DomainEvent[] = [];
    const teardown = meshcoreProtocol.subscribe(conn, (e) => events.push(e));
    const publicKey = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    conn.emit(EVENT_ADVERT, {
      publicKey,
      advName: 'RoomServer',
      lastAdvert: 1_700_000_000,
    });
    conn.emit(EVENT_DIRECT_MESSAGE, {
      pubKeyPrefix: publicKey.slice(0, 6),
      text: '\0\0\0\0Welcome',
      senderTimestamp: 1_700_000_100,
      txtType: 2,
    });
    const text = events.find((e) => e.type === 'text_message');
    expect(text).toMatchObject({
      type: 'text_message',
      payload: expect.objectContaining({
        channelIndex: -2,
        txtType: 2,
        roomServerId: expect.any(Number),
        id: expect.stringMatching(/^room:/),
      }),
    });
    teardown();
  });

  it('emits room-shaped text_message for PLAIN direct messages from known room contacts', () => {
    const conn = mockMeshCoreConnection();
    const events: DomainEvent[] = [];
    const teardown = meshcoreProtocol.subscribe(conn, (e) => events.push(e));
    const publicKey = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const EVENT_NEW_CONTACT = 138;
    conn.emit(EVENT_NEW_CONTACT, {
      publicKey,
      type: 3,
      advName: 'PizzaParty',
      lastAdvert: 1_700_000_000,
      advLat: 0,
      advLon: 0,
      flags: 0,
    });
    conn.emit(EVENT_DIRECT_MESSAGE, {
      pubKeyPrefix: publicKey.slice(0, 6),
      text: 'Bot Stats (24h):',
      senderTimestamp: 1_700_000_200,
      txtType: 0,
    });
    const text = events.find((e) => e.type === 'text_message');
    expect(text).toMatchObject({
      type: 'text_message',
      payload: expect.objectContaining({
        channelIndex: -2,
        roomServerId: expect.any(Number),
        id: expect.stringMatching(/^room:/),
        payload: 'Bot Stats (24h):',
      }),
    });
    teardown();
  });

  it.each([
    { title: 'the radio has the contact of an advert (128)', event: 128, onRadio: true },
    { title: 'the radio lacks the contact of a new advert (138)', event: 138, onRadio: false },
  ])('tells that $title', ({ event, onRadio }) => {
    const conn = mockMeshCoreConnection();
    const events: DomainEvent[] = [];
    const teardown = meshcoreProtocol.subscribe(conn, (e) => events.push(e));
    conn.emit(event, { publicKey: Uint8Array.from({ length: 32 }, (_, i) => i + 1), type: 2 });
    expect(events).toContainEqual({
      type: 'node_info',
      payload: expect.objectContaining({ onRadio }),
    });
    teardown();
  });

  it.each([
    { title: 'passes the contact type of a new advert (138) on', type: 2, contactType: 2 },
    { title: 'does not take type 0 for a contact type', type: 0, contactType: undefined },
  ])('$title', ({ type, contactType }) => {
    const conn = mockMeshCoreConnection();
    const events: DomainEvent[] = [];
    const teardown = meshcoreProtocol.subscribe(conn, (e) => events.push(e));
    conn.emit(138, { publicKey: Uint8Array.from({ length: 32 }, (_, i) => i + 1), type });
    expect(events[0]).toEqual({
      type: 'node_info',
      payload: expect.objectContaining({ contactType }),
    });
    teardown();
  });

  it('emits meshcore_dm_ack on hop ACK (130)', () => {
    const conn = mockMeshCoreConnection();
    const events: DomainEvent[] = [];
    const teardown = meshcoreProtocol.subscribe(conn, (e) => events.push(e));
    conn.emit(EVENT_DM_ACK, { ackCode: 0x80, roundTrip: 120 });
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'meshcore_dm_ack',
        payload: expect.objectContaining({ ackCode: 0x80, roundTrip: 120 }),
      }),
    );
    teardown();
  });

  it('emits meshcore_waiting_messages on event 131', () => {
    const conn = mockMeshCoreConnection();
    const events: DomainEvent[] = [];
    const teardown = meshcoreProtocol.subscribe(conn, (e) => events.push(e));
    conn.emit(EVENT_WAITING_MESSAGES, {});
    expect(events.some((e) => e.type === 'meshcore_waiting_messages')).toBe(true);
    teardown();
  });

  it('emits meshcore_contact_deleted on 0x8F with publicKey', () => {
    const conn = mockMeshCoreConnection();
    const events: DomainEvent[] = [];
    const teardown = meshcoreProtocol.subscribe(conn, (e) => events.push(e));
    const publicKey = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    conn.emit(EVENT_CONTACT_DELETED, { publicKey });
    const deleted = events.find((e) => e.type === 'meshcore_contact_deleted');
    const expectedNodeId = pubkeyToNodeId(publicKey);
    expect(expectedNodeId).not.toBe(0);
    expect(deleted).toMatchObject({
      type: 'meshcore_contact_deleted',
      payload: { publicKey, nodeId: expectedNodeId },
    });
    teardown();
  });

  it.each([null, undefined])(
    'ignores malformed MC_PUSH_CONTACT_DELETED payload (%s)',
    (payload) => {
      const conn = mockMeshCoreConnection();
      const events: DomainEvent[] = [];
      const teardown = meshcoreProtocol.subscribe(conn, (e) => {
        events.push(e);
      });
      expect(() => {
        conn.emit(EVENT_CONTACT_DELETED, payload);
      }).not.toThrow();
      expect(events.some((e) => e.type === 'meshcore_contact_deleted')).toBe(false);
      teardown();
    },
  );

  it('emits meshcore_contacts_full on 0x90', () => {
    const conn = mockMeshCoreConnection();
    const events: DomainEvent[] = [];
    const teardown = meshcoreProtocol.subscribe(conn, (e) => events.push(e));
    conn.emit(EVENT_CONTACTS_FULL, {});
    expect(events.some((e) => e.type === 'meshcore_contacts_full')).toBe(true);
    teardown();
  });

  it('emits meshcore_rf_rx on RF RX (136)', () => {
    const conn = mockMeshCoreConnection();
    const events: DomainEvent[] = [];
    const teardown = meshcoreProtocol.subscribe(conn, (e) => events.push(e));
    conn.emit(EVENT_RF_RX, {
      lastSnr: 4.5,
      lastRssi: -80,
      raw: Uint8Array.from([1, 2, 3, 4]),
    });
    const rf = events.find((e) => e.type === 'meshcore_rf_rx');
    expect(rf).toMatchObject({
      type: 'meshcore_rf_rx',
      payload: expect.objectContaining({ lastSnr: 4.5, lastRssi: -80 }),
    });
    teardown();
  });

  it('emits meshcore_channel_data on ChannelDataRecv (27) and rejects oversized payloads', () => {
    const conn = mockMeshCoreConnection();
    const events: DomainEvent[] = [];
    const teardown = meshcoreProtocol.subscribe(conn, (e) => events.push(e));
    conn.emit(EVENT_CHANNEL_DATA, {
      snr: 6.25,
      channelIdx: 2,
      pathLen: 0x40,
      dataType: 0x0100,
      dataLen: 3,
      data: Uint8Array.from([1, 2, 3]),
    });
    expect(events.find((e) => e.type === 'meshcore_channel_data')).toMatchObject({
      type: 'meshcore_channel_data',
      payload: {
        snr: 6.25,
        channelIdx: 2,
        pathLen: 0x40,
        dataType: 0x0100,
        dataLen: 3,
        data: Uint8Array.from([1, 2, 3]),
      },
    });
    conn.emit(EVENT_CHANNEL_DATA, {
      snr: 1,
      channelIdx: 0,
      dataType: 0xffff,
      data: new Uint8Array(166),
    });
    expect(events.filter((e) => e.type === 'meshcore_channel_data')).toHaveLength(1);
    teardown();
  });

  it('emits device_status disconnected on disconnect', () => {
    const conn = mockMeshCoreConnection();
    const events: DomainEvent[] = [];
    const teardown = meshcoreProtocol.subscribe(conn, (e) => events.push(e));
    conn.emit(EVENT_DISCONNECTED, undefined);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'device_status',
        payload: expect.objectContaining({ status: 'disconnected' }),
      }),
    );
    teardown();
  });
});

describe('MeshCoreProtocol capability-gated operations', () => {
  it('rejects null or empty outbound text before calling the connection', async () => {
    const conn = {
      sendCommandSendTxtMsg: vi.fn(),
      sendCommandSendChannelTxtMsg: vi.fn(),
    } as unknown as Connection;

    await expect(
      meshcoreProtocol.sendMessage(null, { text: 'hello', channelIndex: 0 }),
    ).rejects.toThrow(/handle is required/);
    await expect(
      meshcoreProtocol.sendMessage(conn, { text: null as unknown as string, channelIndex: 0 }),
    ).rejects.toThrow(/contain text/);
    await expect(meshcoreProtocol.sendMessage(conn, { text: '', channelIndex: 0 })).rejects.toThrow(
      /contain text/,
    );
    expect(
      (conn as unknown as { sendCommandSendChannelTxtMsg: ReturnType<typeof vi.fn> })
        .sendCommandSendChannelTxtMsg,
    ).not.toHaveBeenCalled();
  });

  it('rejects an empty direct-message public key', async () => {
    const conn = { sendCommandSendTxtMsg: vi.fn() } as unknown as Connection;

    await expect(
      meshcoreProtocol.sendMessage(conn, {
        text: 'hello',
        destination: 1,
        destinationPubKey: new Uint8Array(),
      }),
    ).rejects.toThrow(/destinationPubKey/);
    expect(
      (conn as unknown as { sendCommandSendTxtMsg: ReturnType<typeof vi.fn> })
        .sendCommandSendTxtMsg,
    ).not.toHaveBeenCalled();
  });

  it('sends channel messages with the stored wire timestamp', async () => {
    const listeners = new Map<number, Set<(...args: unknown[]) => void>>();
    const emit = (event: number, payload?: unknown) => {
      for (const cb of [...(listeners.get(event) ?? [])]) cb(payload);
    };
    const conn = {
      once(event: number, cb: (...args: unknown[]) => void) {
        const set = listeners.get(event) ?? new Set();
        set.add(cb);
        listeners.set(event, set);
      },
      off(event: number, cb: (...args: unknown[]) => void) {
        listeners.get(event)?.delete(cb);
      },
      sendCommandSendChannelTxtMsg: vi.fn(() => {
        emit(0);
        return Promise.resolve();
      }),
    } as unknown as Connection;

    await meshcoreProtocol.sendMessage(conn, {
      text: 'hello',
      channelIndex: 2,
      timestampSec: 1_700_000_123,
    });
    expect(
      (conn as unknown as { sendCommandSendChannelTxtMsg: ReturnType<typeof vi.fn> })
        .sendCommandSendChannelTxtMsg,
    ).toHaveBeenCalledWith(0, 2, 1_700_000_123, 'hello');
  });

  it('sends direct messages with the stored wire timestamp', async () => {
    const listeners = new Map<number, Set<(...args: unknown[]) => void>>();
    const emit = (event: number, payload?: unknown) => {
      for (const cb of [...(listeners.get(event) ?? [])]) cb(payload);
    };
    const conn = {
      once(event: number, cb: (...args: unknown[]) => void) {
        const set = listeners.get(event) ?? new Set();
        set.add(cb);
        listeners.set(event, set);
      },
      off(event: number, cb: (...args: unknown[]) => void) {
        listeners.get(event)?.delete(cb);
      },
      sendCommandSendTxtMsg: vi.fn(() => {
        emit(6, { expectedAckCrc: 7, estTimeout: 9_000 });
        return Promise.resolve();
      }),
    } as unknown as Connection;
    const key = new Uint8Array(32).fill(4);

    await meshcoreProtocol.sendMessage(conn, {
      text: 'hello',
      destination: 1,
      destinationPubKey: key,
      timestampSec: 1_700_000_456,
    });
    expect(
      (conn as unknown as { sendCommandSendTxtMsg: ReturnType<typeof vi.fn> })
        .sendCommandSendTxtMsg,
    ).toHaveBeenCalledWith(0, 0, 1_700_000_456, key, 'hello');
  });

  it('setConfig remains on legacy companion until Protocol JSON config lands', async () => {
    await expect(meshcoreProtocol.setConfig({}, {})).rejects.toThrow(/setConfig/);
  });

  it('commitConfig remains on legacy companion panel actions', async () => {
    await expect(meshcoreProtocol.commitConfig({})).rejects.toThrow(/commitConfig/);
  });
});
