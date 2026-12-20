import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MESHTASTIC_BROADCAST_NODE_NUM } from '@/shared/nodeNameUtils';
import { TAK_GEOCHAT_TEXT_MAX_LEN } from '@/shared/tak-types';

import { useBlockStore } from '../../stores/blockStore';
import { setConnection, useConnectionStore } from '../../stores/connectionStore';
import { useMecpBlockStore } from '../../stores/mecpBlockStore';
import { upsertMessage, useMessageStore } from '../../stores/messageStore';
import { useNodeStore } from '../../stores/nodeStore';
import { setTakChannels, setTakRadio, useTakChannelStore } from '../../stores/takChannelStore';
import { useTakRelayPrefsStore } from '../../stores/takRelayPrefsStore';
import { setTakSinkActive } from '../../stores/takSinkStore';
import type { ChatMessage } from '../types';
import {
  relayMeshcoreChannelToTak,
  relayMeshtasticChatToTak,
  resetTakRelayedChannelLines,
} from './takChannelRelay';
import { resetTakRelayedDirectMessages } from './takDirectMessages';
import { rememberTakSend, resetTakEchoForTests } from './takEchoGuard';

const ID = 'tak-channel-relay-meshtastic';
const SENDER = 0x1234abcd;
const NOW = Date.parse('2026-10-09T12:00:00Z');
const KEY = '0123456789abcdef';

function chat(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    sender_id: SENDER,
    sender_name: 'Bob',
    payload: 'on scene',
    channel: 1,
    timestamp: NOW,
    ...overrides,
  };
}

describe('relayMeshtasticChatToTak', () => {
  const pushChatMessage = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    vi.spyOn(window.electronAPI.tak, 'pushChatMessage').mockImplementation(pushChatMessage);
    pushChatMessage.mockClear();
    useTakRelayPrefsStore.setState({ byIdentity: {} });
    setTakChannels(ID, [
      { protocol: 'meshtastic', index: 1, key: KEY, name: 'Ops', atakName: '#MT Ops' },
      { protocol: 'meshtastic', index: 2, key: 'fedcba9876543210', name: 'B', atakName: '#MT B' },
    ]);
    useTakRelayPrefsStore.getState().setChannelMode(ID, 'selected');
    useTakRelayPrefsStore.getState().setChatChannel(ID, KEY, true);
    useNodeStore.setState({ nodes: {} });
    resetTakRelayedChannelLines();
    setTakSinkActive(true);
  });

  afterEach(() => {
    setTakSinkActive(false);
    useTakRelayPrefsStore.setState({ byIdentity: {} });
    useTakChannelStore.setState({ channelsByIdentity: {} });
    useNodeStore.setState({ nodes: {} });
    vi.restoreAllMocks();
  });

  it('does not mirror back a TAK client message heard off the mesh, however many copies', () => {
    resetTakEchoForTests();
    rememberTakSend(ID, 1, '[VIPER] on scene');
    relayMeshtasticChatToTak(ID, chat({ payload: '[VIPER] on scene' }));
    relayMeshtasticChatToTak(ID, chat({ payload: '[VIPER] on scene' }));
    expect(pushChatMessage).not.toHaveBeenCalled();
    // The same words heard later are someone's new message.
    relayMeshtasticChatToTak(ID, chat({ payload: '[VIPER] on scene', timestamp: NOW + 5000 }));
    expect(pushChatMessage).toHaveBeenCalledTimes(1);
  });

  it("passes on another node's message that matches a send, as a bot command may", () => {
    resetTakEchoForTests();
    setConnection(ID, { myNodeNum: 0x0badf00d });
    rememberTakSend(ID, 1, '!ping');
    relayMeshtasticChatToTak(ID, chat({ payload: '!ping' }));
    expect(pushChatMessage).toHaveBeenCalledTimes(1);
    relayMeshtasticChatToTak(ID, chat({ payload: '!ping', sender_id: 0x0badf00d }));
    expect(pushChatMessage).toHaveBeenCalledTimes(1);
    useConnectionStore.setState({ connections: {} });
  });

  it('hands a broadcast message on a served channel to TAK clients by channel key', () => {
    relayMeshtasticChatToTak(ID, chat());
    expect(pushChatMessage).toHaveBeenCalledTimes(1);
    expect(pushChatMessage).toHaveBeenCalledWith({
      channelKey: KEY,
      senderCallsign: 'Bob',
      text: 'on scene',
      timeMs: NOW,
    });
  });

  it('hands each message to TAK clients once, however many copies arrive', () => {
    relayMeshtasticChatToTak(ID, chat());
    relayMeshtasticChatToTak(ID, chat());
    expect(pushChatMessage).toHaveBeenCalledTimes(1);
    // The same words sent again later are a new message.
    relayMeshtasticChatToTak(ID, chat({ timestamp: NOW + 5000 }));
    expect(pushChatMessage).toHaveBeenCalledTimes(2);
  });

  it('hands on two packets alike but for their packet id as two messages', () => {
    relayMeshtasticChatToTak(ID, chat({ packetId: 11 }));
    relayMeshtasticChatToTak(ID, chat({ packetId: 11 }));
    relayMeshtasticChatToTak(ID, chat({ packetId: 12 }));
    expect(pushChatMessage).toHaveBeenCalledTimes(2);
  });

  it("clears a nameless echo of this radio's own send, so it hides nothing later", () => {
    resetTakEchoForTests();
    rememberTakSend(ID, 1, 'on scene');
    relayMeshtasticChatToTak(ID, chat({ sender_name: '  ' }));
    expect(pushChatMessage).not.toHaveBeenCalled();
    relayMeshtasticChatToTak(ID, chat({ timestamp: NOW + 5000 }));
    expect(pushChatMessage).toHaveBeenCalledTimes(1);
  });

  describe('replies and reactions', () => {
    const ALICE = 0x0a11ce;
    beforeEach(() => {
      useMessageStore.setState({ messages: {} });
      upsertMessage(ID, {
        id: '77',
        from: ALICE,
        senderName: 'Alice',
        to: 0xffffffff,
        payload: 'meet at the trailhead at 9',
        channelIndex: 1,
        timestamp: NOW - 60_000,
      });
    });
    afterEach(() => {
      useMessageStore.setState({ messages: {} });
    });

    const sentText = () => (pushChatMessage.mock.calls[0]?.[0] as { text: string }).text;

    it('hands on a reaction, saying what it reacts to', () => {
      relayMeshtasticChatToTak(ID, chat({ payload: '👍', emoji: 1, replyId: 77 }));
      expect(sentText()).toBe('👍 to Alice: "meet at the trailhead at 9"');
    });

    it('says whom a reply answers', () => {
      relayMeshtasticChatToTak(ID, chat({ payload: 'copy that', replyId: 77 }));
      expect(sentText()).toBe('@Alice copy that');
    });

    it('uses the preview Chat filled in when there is one', () => {
      relayMeshtasticChatToTak(
        ID,
        chat({ payload: 'copy', replyId: 5, replyPreviewSender: 'Carol', replyPreviewText: 'x' }),
      );
      expect(sentText()).toBe('@Carol copy');
    });

    it("quotes the stored message when Chat's preview names only its sender", () => {
      relayMeshtasticChatToTak(
        ID,
        chat({ payload: '👍', emoji: 1, replyId: 77, replyPreviewSender: 'Alice' }),
      );
      expect(sentText()).toBe('👍 to Alice: "meet at the trailhead at 9"');
    });

    it('never quotes a direct message a channel reaction names', () => {
      upsertMessage(ID, {
        id: '88',
        from: ALICE,
        senderName: 'Alice',
        to: 0x0badf00d,
        payload: 'gate code is 4321',
        channelIndex: 1,
        timestamp: NOW - 30_000,
      });
      relayMeshtasticChatToTak(
        ID,
        chat({
          payload: '👍',
          emoji: 1,
          replyId: 88,
          replyPreviewSender: 'Alice',
          replyPreviewText: 'gate code is 4321',
        }),
      );
      expect(sentText()).toBe('👍');
    });

    it('hands on a reaction to a message it does not have as the emoji alone', () => {
      relayMeshtasticChatToTak(ID, chat({ payload: '👍', emoji: 1, replyId: 99 }));
      expect(sentText()).toBe('👍');
    });

    it('still leaves out a reaction in a direct message', () => {
      setConnection(ID, { myNodeNum: 0x0badf00d });
      useTakRelayPrefsStore.getState().setDirectMessages(ID, true);
      setTakRadio('meshtastic', ID);
      const pushDirectMessage = vi.fn().mockResolvedValue(undefined);
      vi.spyOn(window.electronAPI.tak, 'pushDirectMessage').mockImplementation(pushDirectMessage);
      relayMeshtasticChatToTak(ID, chat({ to: 0x0badf00d, payload: '👍', emoji: 1, replyId: 77 }));
      expect(pushDirectMessage).not.toHaveBeenCalled();
      expect(pushChatMessage).not.toHaveBeenCalled();
      setTakRadio('meshtastic', null);
      useConnectionStore.setState({ connections: {} });
    });
  });

  it('hands on an MECP report in words, with its code line below', () => {
    relayMeshtasticChatToTak(ID, chat({ payload: 'MECP/0/M01 2pax 39.7392,-104.9903' }));
    expect(pushChatMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        text: '🆘 MAYDAY: Injury · 2 people · 39.7392, -104.9903\nMECP/0/M01 2pax 39.7392,-104.9903',
      }),
    );
  });

  it('hands on an MECP report in a direct message in words too', () => {
    const pushDirectMessage = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(window.electronAPI.tak, 'pushDirectMessage').mockImplementation(pushDirectMessage);
    resetTakRelayedDirectMessages();
    setConnection(ID, { myNodeNum: 0x0badf00d });
    setTakRadio('meshtastic', ID);
    useTakRelayPrefsStore.getState().setDirectMessages(ID, true);
    relayMeshtasticChatToTak(ID, chat({ to: 0x0badf00d, payload: 'MECP/1/M05' }));
    expect(pushDirectMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: '🚨 URGENT: Hypothermia\nMECP/1/M05' }),
    );
    setTakRadio('meshtastic', null);
    useConnectionStore.setState({ connections: {} });
  });

  it('treats the broadcast address as a channel message', () => {
    relayMeshtasticChatToTak(ID, chat({ to: MESHTASTIC_BROADCAST_NODE_NUM }));
    expect(pushChatMessage).toHaveBeenCalledTimes(1);
  });

  it('includes the sender position when known', () => {
    useNodeStore.setState({
      nodes: { [ID]: { [SENDER]: { nodeId: SENDER, latitude: 39.7, longitude: -105.1 } } },
    });
    relayMeshtasticChatToTak(ID, chat());
    expect(pushChatMessage).toHaveBeenCalledWith(
      expect.objectContaining({ latitude: 39.7, longitude: -105.1 }),
    );
  });

  it('trims sender and text', () => {
    relayMeshtasticChatToTak(ID, chat({ sender_name: '  Bob  ', payload: 'x'.repeat(5000) }));
    const sent = pushChatMessage.mock.calls[0]?.[0] as { senderCallsign: string; text: string };
    expect(sent.senderCallsign).toBe('Bob');
    expect(sent.text).toHaveLength(TAK_GEOCHAT_TEXT_MAX_LEN);
  });

  it('strips control characters from a relayed sender callsign', () => {
    relayMeshtasticChatToTak(ID, chat({ sender_name: 'Bob\nAlice' }));
    const sent = pushChatMessage.mock.calls[0]?.[0] as { senderCallsign: string };
    expect(sent.senderCallsign).toBe('Bob Alice');
    expect(sent.senderCallsign).not.toMatch(/\p{Cc}/u);
  });

  it.each([
    ['a DM', chat({ to: 0x0badf00d })],
    ['history', chat({ isHistory: true })],
    ['a channel that is not served', chat({ channel: 2 })],
    ['a channel the radio does not have', chat({ channel: 7 })],
    ['an empty message', chat({ payload: '   ' })],
  ])('does not hand on %s', (_label, message) => {
    relayMeshtasticChatToTak(ID, message);
    expect(pushChatMessage).not.toHaveBeenCalled();
  });

  it('hands a direct message to this radio on as one, when direct messages are on', () => {
    const pushDirectMessage = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(window.electronAPI.tak, 'pushDirectMessage').mockImplementation(pushDirectMessage);
    resetTakRelayedDirectMessages();
    setConnection(ID, { myNodeNum: 0x0badf00d });
    setTakRadio('meshtastic', ID);
    const dm = chat({ to: 0x0badf00d, payload: 'just you' });
    relayMeshtasticChatToTak(ID, dm);
    expect(pushDirectMessage).not.toHaveBeenCalled();

    useTakRelayPrefsStore.getState().setDirectMessages(ID, true);
    relayMeshtasticChatToTak(ID, dm);
    relayMeshtasticChatToTak(ID, chat({ to: 0x0badf00d, sender_id: 0x0badf00d }));
    relayMeshtasticChatToTak(ID, chat({ to: 0x11111111 }));
    expect(pushDirectMessage).toHaveBeenCalledTimes(1);
    expect(pushDirectMessage).toHaveBeenCalledWith({
      protocol: 'meshtastic',
      nodeId: SENDER,
      senderCallsign: 'Bob',
      text: 'just you',
      timeMs: NOW,
    });
    expect(pushChatMessage).not.toHaveBeenCalled();
    setTakRadio('meshtastic', null);
    useConnectionStore.setState({ connections: {} });
  });

  it('hands on every channel when the radio serves all of them', () => {
    useTakRelayPrefsStore.getState().setChannelMode(ID, 'all');
    relayMeshtasticChatToTak(ID, chat({ channel: 2 }));
    expect(pushChatMessage).toHaveBeenCalledWith(
      expect.objectContaining({ channelKey: 'fedcba9876543210' }),
    );
  });

  it('does nothing without an active TAK sink', () => {
    setTakSinkActive(false);
    relayMeshtasticChatToTak(ID, chat());
    expect(pushChatMessage).not.toHaveBeenCalled();
  });

  it('suppresses Meshtastic channel messages from fully blocked or MECP-blocked senders (MAP-16 / CHAT-04)', () => {
    useBlockStore.setState({
      byProtocol: {
        meshtastic: {
          identityId: 'lora',
          hashes: new Set([String(SENDER)]),
          entries: [],
          loaded: true,
        },
      },
    });
    try {
      relayMeshtasticChatToTak(ID, chat());
      expect(pushChatMessage).not.toHaveBeenCalled();
    } finally {
      useBlockStore.setState({ byProtocol: {} });
    }

    useMecpBlockStore.getState().block('meshtastic', String(SENDER), 'Bob');
    try {
      relayMeshtasticChatToTak(ID, chat({ payload: 'MECP/0/M01 2pax 39.7392,-104.9903' }));
      expect(pushChatMessage).not.toHaveBeenCalled();
    } finally {
      useMecpBlockStore.setState({ blocked: {} });
    }
  });
});

describe('relayMeshcoreChannelToTak echo & block guards (MAP-16 / MAP-18 / CHAT-04)', () => {
  const MC_ID = 'tak-channel-relay-meshcore';
  const MC_KEY = '1122334455667788';
  const pushChatMessage = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    vi.spyOn(window.electronAPI.tak, 'pushChatMessage').mockImplementation(pushChatMessage);
    pushChatMessage.mockClear();
    resetTakRelayedChannelLines();
    resetTakEchoForTests();
    useBlockStore.setState({ byProtocol: {} });
    useMecpBlockStore.setState({ blocked: {} });
    useConnectionStore.setState({ connections: {} });
    useNodeStore.setState({ nodes: {} });
    useTakRelayPrefsStore.setState({ byIdentity: {} });
    useTakChannelStore.setState({ channelsByIdentity: {}, radioByProtocol: {} });
    setTakChannels(MC_ID, [
      { protocol: 'meshcore', index: 0, key: MC_KEY, name: 'Public', atakName: '#MC Public' },
    ]);
    useTakRelayPrefsStore.getState().setChannelMode(MC_ID, 'selected');
    useTakRelayPrefsStore.getState().setChatChannel(MC_ID, MC_KEY, true);
    setTakSinkActive(true);
  });

  afterEach(() => {
    setTakSinkActive(false);
    useBlockStore.setState({ byProtocol: {} });
    useMecpBlockStore.setState({ blocked: {} });
    useConnectionStore.setState({ connections: {} });
    useNodeStore.setState({ nodes: {} });
    useTakRelayPrefsStore.setState({ byIdentity: {} });
    useTakChannelStore.setState({ channelsByIdentity: {}, radioByProtocol: {} });
    vi.restoreAllMocks();
  });

  it('drops MeshCore @[Name] reply echoes sent from ATAK even when fromOther is true (MAP-18)', () => {
    rememberTakSend(MC_ID, 0, '@[Alice] [TAK1] hello');
    relayMeshcoreChannelToTak(MC_ID, {
      channelIndex: 0,
      senderName: 'MyRadio',
      text: '[TAK1] hello',
      wireText: 'MyRadio: @[Alice] [TAK1] hello',
      reply: { reaction: false, to: 'Alice' },
      timestampMs: NOW,
      fromOther: true,
    });
    expect(pushChatMessage).not.toHaveBeenCalled();
  });

  it('drops MeshCore MQTT stub-ID echoes of plain and callsign-off ATAK sends (MAP-18)', () => {
    setConnection(MC_ID, { myNodeNum: 0x11223344 });
    useNodeStore.setState({
      nodes: { [MC_ID]: { [0x11223344]: { nodeId: 0x11223344, longName: 'MyRadio' } } },
    });
    rememberTakSend(MC_ID, 0, '!ping');
    relayMeshcoreChannelToTak(MC_ID, {
      channelIndex: 0,
      senderId: 0xa1234567,
      senderName: 'MyRadio',
      text: '!ping',
      wireText: 'MyRadio: !ping',
      timestampMs: NOW,
      fromOther: true,
    });
    expect(pushChatMessage).not.toHaveBeenCalled();
  });

  it('suppresses MeshCore MECP reports from MECP-blocked senders (CHAT-04)', () => {
    useMecpBlockStore.getState().block('meshcore', '42', 'Spammer');
    relayMeshcoreChannelToTak(MC_ID, {
      channelIndex: 0,
      senderId: 42,
      senderName: 'Spammer',
      text: 'MECP/0/M01 2pax',
      timestampMs: NOW,
      fromOther: true,
    });
    expect(pushChatMessage).not.toHaveBeenCalled();
  });
});
