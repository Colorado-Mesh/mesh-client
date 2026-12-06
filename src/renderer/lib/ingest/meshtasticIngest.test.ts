import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useMessageStore } from '../../stores/messageStore';
import { upsertNode } from '../../stores/nodeStore';
import { setTakChannels, useTakChannelStore } from '../../stores/takChannelStore';
import { useTakRelayPrefsStore } from '../../stores/takRelayPrefsStore';
import { setTakSinkActive } from '../../stores/takSinkStore';
import { packetRouter } from '../drivers/PacketRouter';
import { MAX_SEEN_PACKET_IDS } from '../sessionMemoryCaps';
import { messageRecordToChatMessage } from '../storeRecordAdapters';
import { attachMeshtasticIngest } from './meshtasticIngest';

const ID = 'ingest-test';

describe('attachMeshtasticIngest', () => {
  const saveMessage = vi.fn().mockResolvedValue(undefined);
  const updateReceivedVia = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    vi.spyOn(window.electronAPI.db, 'saveMessage').mockImplementation(saveMessage);
    vi.spyOn(window.electronAPI.db, 'updateMessageReceivedVia').mockImplementation(
      updateReceivedVia,
    );
    saveMessage.mockClear();
    updateReceivedVia.mockClear();
  });

  afterEach(() => {
    useMessageStore.setState({ messages: {} });
    vi.restoreAllMocks();
  });

  it('persists text_message to SQLite after PacketRouter dispatch', () => {
    const session = attachMeshtasticIngest(ID, {
      getIsConfiguring: () => false,
      getMyNodeNum: () => 0xbbbb,
    });
    packetRouter.dispatch(
      {
        type: 'text_message',
        payload: {
          id: '99',
          from: 0xaaaa,
          to: 0xffffffff,
          payload: 'hello ingest',
          channelIndex: 0,
          timestamp: 1000,
          hopCount: 1,
        },
      },
      ID,
    );
    expect(saveMessage).toHaveBeenCalledWith(
      expect.objectContaining({ payload: 'hello ingest', sender_id: 0xaaaa }),
    );
    session.detach();
  });

  it('skips saveMessage for own RF echo while outbound row is still sending', () => {
    useMessageStore.setState({
      messages: {
        [ID]: {
          '42': {
            id: '42',
            from: 0xbbbb,
            to: 0xffffffff,
            payload: 'outbound',
            channelIndex: 1,
            timestamp: 2000,
            status: 'sending',
          },
        },
      },
    });
    const session = attachMeshtasticIngest(ID, {
      getIsConfiguring: () => false,
      getMyNodeNum: () => 0xbbbb,
    });
    packetRouter.dispatch(
      {
        type: 'text_message',
        payload: {
          id: '99',
          from: 0xbbbb,
          to: 0xffffffff,
          payload: 'outbound',
          channelIndex: 1,
          timestamp: 2100,
        },
      },
      ID,
    );
    expect(saveMessage).not.toHaveBeenCalled();
    session.detach();
  });

  it('upgrades mqtt duplicate to both without second saveMessage', () => {
    useMessageStore.setState({
      messages: {
        [ID]: {
          '1': {
            id: '1',
            from: 2,
            to: 0xffffffff,
            payload: 'dup',
            channelIndex: 0,
            timestamp: 5000,
            receivedVia: 'mqtt',
          },
        },
      },
    });
    const session = attachMeshtasticIngest(ID, {
      getIsConfiguring: () => false,
      getMyNodeNum: () => 0,
    });
    packetRouter.dispatch(
      {
        type: 'text_message',
        payload: {
          id: '1',
          from: 2,
          to: 0xffffffff,
          payload: 'dup',
          channelIndex: 0,
          timestamp: 5100,
          hopCount: 2,
        },
      },
      ID,
    );
    expect(updateReceivedVia).toHaveBeenCalled();
    expect(useMessageStore.getState().messages[ID]['1'].receivedVia).toBe('both');
    expect(useMessageStore.getState().messages[ID]['1'].hopCount).toBe(2);
    session.detach();
  });

  it('does not treat a different sender reusing a packet id as an already-seen duplicate', () => {
    const session = attachMeshtasticIngest(ID, {
      getIsConfiguring: () => false,
      getMyNodeNum: () => 0,
    });
    // Sender A's packet id 5 was previously marked seen (e.g. an MQTT-echo dedup elsewhere).
    session.markPacketSeen(1, 5);

    // Sender B independently generates the same 32-bit packet id — a real, unrelated message
    // must still be saved, not silently swallowed by a dedup cache keyed on packetId alone.
    packetRouter.dispatch(
      {
        type: 'text_message',
        payload: {
          id: '5',
          from: 2,
          to: 0xffffffff,
          payload: 'brand new message from a different node',
          channelIndex: 0,
          timestamp: 9000,
        },
      },
      ID,
    );

    expect(updateReceivedVia).not.toHaveBeenCalled();
    expect(saveMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        sender_id: 2,
        payload: 'brand new message from a different node',
      }),
    );
    session.detach();
  });

  it('shares duplicate checks with external MQTT/runtime ingress', () => {
    const session = attachMeshtasticIngest(ID, {
      getIsConfiguring: () => false,
      getMyNodeNum: () => 0,
    });

    expect(session.isDuplicatePacket(1, 5)).toBe(false);
    expect(session.isDuplicatePacket(1, 5)).toBe(true);
    expect(session.isDuplicatePacket(2, 5)).toBe(false);

    session.detach();
  });

  it('hard-caps remembered packet ids and keeps recent ones deduplicated', () => {
    const session = attachMeshtasticIngest(ID, {
      getIsConfiguring: () => false,
      getMyNodeNum: () => 0,
    });
    const total = MAX_SEEN_PACKET_IDS + 50;
    for (let i = 1; i <= total; i += 1) session.isDuplicatePacket(1, i);
    // Newest still known; oldest evicted (so seen as fresh again).
    expect(session.isDuplicatePacket(1, total)).toBe(true);
    expect(session.isDuplicatePacket(1, 1)).toBe(false);
    session.detach();
  });

  it('expires packet ids past the TTL without scanning live entries', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const session = attachMeshtasticIngest(ID, {
        getIsConfiguring: () => false,
        getMyNodeNum: () => 0,
      });
      expect(session.isDuplicatePacket(1, 10)).toBe(false);
      vi.advanceTimersByTime(5 * 60 * 1000);
      expect(session.isDuplicatePacket(1, 11)).toBe(false);
      vi.advanceTimersByTime(6 * 60 * 1000);
      // 10 is 11 min old (expired); 11 is 6 min old (still live).
      expect(session.isDuplicatePacket(1, 10)).toBe(false);
      expect(session.isDuplicatePacket(1, 11)).toBe(true);
      session.detach();
    } finally {
      vi.useRealTimers();
    }
  });

  it('exposes per-packet RF measurements through the store adapter round-trip', () => {
    const session = attachMeshtasticIngest(ID, {
      getIsConfiguring: () => false,
      getMyNodeNum: () => 0,
    });
    packetRouter.dispatch(
      {
        type: 'text_message',
        payload: {
          id: '77',
          from: 3,
          to: 0xffffffff,
          payload: 'hops test',
          channelIndex: 0,
          timestamp: 8000,
          hopCount: 4,
          rxSnr: 0,
          rxRssi: -98,
        },
      },
      ID,
    );
    const record = useMessageStore.getState().messages[ID]['77'];
    expect(record.hopCount).toBe(4);
    expect(record).toBeDefined();
    expect(messageRecordToChatMessage(record)).toMatchObject({ rxHops: 4, rxSnr: 0, rxRssi: -98 });
    session.detach();
  });

  it('retains local signal stats when an RF copy follows an MQTT copy with a different id', () => {
    useMessageStore.setState({
      messages: {
        [ID]: {
          '123': {
            id: '123',
            from: 3,
            to: 0xffffffff,
            senderName: 'Peer',
            payload: 'hybrid reception',
            channelIndex: 0,
            timestamp: 8000,
            receivedVia: 'mqtt',
            rxSnr: 30,
            rxRssi: -10,
            rxHops: 8,
          },
        },
      },
    });
    const session = attachMeshtasticIngest(ID, {
      getIsConfiguring: () => false,
      getMyNodeNum: () => 0,
    });
    try {
      packetRouter.dispatch(
        {
          type: 'text_message',
          payload: {
            id: '456',
            from: 3,
            to: 0xffffffff,
            payload: 'hybrid reception',
            channelIndex: 0,
            timestamp: 9000,
            hopCount: 2,
            rxSnr: 0,
            rxRssi: -98,
          },
        },
        ID,
      );
      expect(
        messageRecordToChatMessage(useMessageStore.getState().messages[ID]['456']),
      ).toMatchObject({ packetId: 456, receivedVia: 'both', rxHops: 2, rxSnr: 0, rxRssi: -98 });
    } finally {
      session.detach();
    }
  });

  it('skips saveNode when node hw_model is a MeshCore contact label', () => {
    const saveNode = vi.spyOn(window.electronAPI.db, 'saveNode').mockResolvedValue(undefined);
    saveNode.mockClear();
    const session = attachMeshtasticIngest(ID, {
      getIsConfiguring: () => false,
      getMyNodeNum: () => 0xaaaa,
    });
    upsertNode(ID, {
      nodeId: 0x1234,
      longName: 'Some Repeater',
      hwModel: 'Repeater',
      lastHeardAt: Date.now(),
    });
    saveNode.mockClear();
    packetRouter.dispatch(
      {
        type: 'text_message',
        payload: {
          id: 'm1',
          from: 0x1234,
          to: 0xffffffff,
          payload: 'hello',
          channelIndex: 0,
          timestamp: Date.now(),
          hopCount: 0,
        },
      },
      ID,
    );
    expect(saveNode).not.toHaveBeenCalled();
    session.detach();
    saveNode.mockRestore();
  });
});

describe('meshtastic ingest TAK channel relay', () => {
  const TAK_ID = 'meshtastic-ingest-tak-test';
  const pushChatMessage = vi.fn().mockResolvedValue(undefined);

  function dispatchText(id: string, from: number, payload: string, channelIndex = 1) {
    packetRouter.dispatch(
      {
        type: 'text_message',
        payload: { id, from, to: 0xffffffff, payload, channelIndex, timestamp: Date.now() },
      },
      TAK_ID,
    );
  }

  beforeEach(() => {
    vi.spyOn(window.electronAPI.db, 'saveMessage').mockResolvedValue(undefined);
    vi.spyOn(window.electronAPI.db, 'saveNode').mockResolvedValue(undefined);
    vi.spyOn(window.electronAPI.db, 'updateMessageReceivedVia').mockResolvedValue(undefined);
    vi.spyOn(window.electronAPI.tak, 'pushChatMessage').mockImplementation(pushChatMessage);
    pushChatMessage.mockClear();
    useTakRelayPrefsStore.setState({ byIdentity: {} });
    setTakChannels(TAK_ID, [
      {
        protocol: 'meshtastic',
        index: 1,
        key: '0123456789abcdef',
        name: 'Ops',
        atakName: '#MT Ops',
      },
    ]);
    useTakRelayPrefsStore.getState().setChannelMode(TAK_ID, 'all');
    setTakSinkActive(true);
  });

  afterEach(() => {
    setTakSinkActive(false);
    useTakRelayPrefsStore.setState({ byIdentity: {} });
    useTakChannelStore.setState({ channelsByIdentity: {} });
    useMessageStore.setState({ messages: {} });
    vi.restoreAllMocks();
  });

  it('mirrors a new channel message once, even when the same packet arrives again', () => {
    const session = attachMeshtasticIngest(TAK_ID, {
      getIsConfiguring: () => false,
      getMyNodeNum: () => 0xbbbb,
    });
    dispatchText('501', 0xaaaa, 'on scene');
    dispatchText('501', 0xaaaa, 'on scene');
    expect(pushChatMessage).toHaveBeenCalledTimes(1);
    expect(pushChatMessage).toHaveBeenCalledWith(
      expect.objectContaining({ channelKey: '0123456789abcdef', text: 'on scene' }),
    );
    session.detach();
  });

  it('does not mirror our own echo', () => {
    const session = attachMeshtasticIngest(TAK_ID, {
      getIsConfiguring: () => false,
      getMyNodeNum: () => 0xbbbb,
    });
    dispatchText('502', 0xbbbb, 'my own message');
    expect(pushChatMessage).not.toHaveBeenCalled();
    session.detach();
  });

  it('does not mirror an RF copy of a message already heard over MQTT', () => {
    useMessageStore.setState({
      messages: {
        [TAK_ID]: {
          '503': {
            id: '503',
            from: 0xaaaa,
            to: 0xffffffff,
            payload: 'via mqtt first',
            channelIndex: 1,
            timestamp: Date.now(),
            receivedVia: 'mqtt',
          },
        },
      },
    });
    const session = attachMeshtasticIngest(TAK_ID, {
      getIsConfiguring: () => false,
      getMyNodeNum: () => 0xbbbb,
    });
    dispatchText('503', 0xaaaa, 'via mqtt first');
    expect(pushChatMessage).not.toHaveBeenCalled();
    session.detach();
  });
});
