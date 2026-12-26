import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MESHCORE_ROOM_MESSAGE_CHANNEL,
  MESHCORE_ROOM_STALE_SENDING_MS,
} from '@/shared/meshcoreContactHwLabels';
import type { MeshProtocol } from '@/shared/meshProtocol';

import { LORA_BLOCKLIST_SCOPE_ID } from '../lib/loraBlocklist';
import {
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from '../lib/offlineProtocolIdentities';
import { useBlockStore } from '../stores/blockStore';
import { useMeshBeaconStore } from '../stores/meshBeaconStore';
import { addMessage, useMessageStore } from '../stores/messageStore';
import { upsertNode, useNodeStore } from '../stores/nodeStore';
import { useProtocolChatMessages } from './useProtocolChatMessages';

describe('useProtocolChatMessages', () => {
  beforeEach(() => {
    useMessageStore.setState({ messages: {} });
    useNodeStore.setState({ nodes: {} });
  });

  it('badges own-node Mesh Beacon text rows and keeps hidden-channel beacons in the shared stream', () => {
    const self = 0x12345678;
    useMeshBeaconStore.setState({
      fingerprints: {
        [self]: {
          nodeNum: self,
          message: 'coloradomesh.org',
          channelIndices: [0],
          intervalSecs: 3600,
          updatedAt: 1,
        },
      },
      hiddenChannels: new Set<string>(),
    });
    addMessage(OFFLINE_MESHTASTIC_IDENTITY_ID, {
      id: '11',
      from: self,
      senderName: 'ME',
      to: 0xffffffff,
      payload: 'coloradomesh.org',
      channelIndex: 0,
      timestamp: 100,
      receivedVia: 'mqtt',
    });
    addMessage(OFFLINE_MESHTASTIC_IDENTITY_ID, {
      id: '12',
      from: 2,
      senderName: 'A',
      to: 0xffffffff,
      payload: 'remote beacon',
      channelIndex: 0,
      timestamp: 200,
      meshBeacon: { source: 'port37' },
    });
    const { result } = renderHook(() =>
      useProtocolChatMessages('meshtastic', OFFLINE_MESHTASTIC_IDENTITY_ID),
    );
    expect(result.current.find((m) => m.packetId === 11)?.meshBeacon).toEqual({
      source: 'own-text',
      ownBroadcastIntervalSecs: 3600,
    });
    expect(result.current.find((m) => m.packetId === 12)?.meshBeacon?.source).toBe('port37');

    // Visibility is a display preference: hiding/unhiding beacons must not change the
    // shared stream that notification and screen-reader diffs consume.
    const streamBeforeToggle = result.current;
    act(() => {
      useMeshBeaconStore.getState().setChannelHidden('meshtastic:ch:0', true);
    });
    expect(result.current).toBe(streamBeforeToggle);
    expect(result.current.find((m) => m.packetId === 11)?.meshBeacon).toEqual({
      source: 'own-text',
      ownBroadcastIntervalSecs: 3600,
    });
    expect(result.current.find((m) => m.packetId === 12)?.meshBeacon?.source).toBe('port37');
    act(() => {
      useMeshBeaconStore.getState().setChannelHidden('meshtastic:ch:0', false);
    });
    expect(result.current).toBe(streamBeforeToggle);
    useMeshBeaconStore.setState({ fingerprints: {}, hiddenChannels: new Set<string>() });
  });

  it('annotates own-node beacon text before remapping stored slots to live slots', () => {
    const self = 0x12345678;
    const key = 'abcdef0123456789';
    useMeshBeaconStore.setState({
      fingerprints: {
        [self]: {
          nodeNum: self,
          message: 'coloradomesh.org',
          channelIndices: [0],
          intervalSecs: 3600,
          updatedAt: 1,
        },
      },
      hiddenChannels: new Set<string>(),
    });
    addMessage(OFFLINE_MESHTASTIC_IDENTITY_ID, {
      id: '13',
      from: self,
      senderName: 'ME',
      to: 0xffffffff,
      payload: 'coloradomesh.org',
      channelIndex: 0,
      channelKey: key,
      timestamp: 300,
      receivedVia: 'mqtt',
    });
    const { result } = renderHook(() =>
      useProtocolChatMessages('meshtastic', OFFLINE_MESHTASTIC_IDENTITY_ID, {
        remap: { radioNodeId: 2, keyByIndex: { 1: key } },
      }),
    );
    expect(result.current[0]).toMatchObject({
      channel: 1,
      meshBeacon: { source: 'own-text', ownBroadcastIntervalSecs: 3600 },
    });
    useMeshBeaconStore.setState({ fingerprints: {}, hiddenChannels: new Set<string>() });
  });

  it('maps store records to ChatMessage for Meshtastic', () => {
    addMessage(OFFLINE_MESHTASTIC_IDENTITY_ID, {
      id: '11',
      from: 2,
      senderName: 'A',
      to: 0,
      payload: 'hello',
      channelIndex: 0,
      timestamp: 100,
      status: 'acked',
    });
    const { result } = renderHook(() =>
      useProtocolChatMessages('meshtastic', OFFLINE_MESHTASTIC_IDENTITY_ID),
    );
    expect(result.current).toHaveLength(1);
    expect(result.current[0]?.payload).toBe('hello');
    expect(result.current[0]?.packetId).toBe(11);
  });

  it('does not recompute MeshCore messages on non-Room node updates, but updates on Room nodes', () => {
    addMessage(OFFLINE_MESHCORE_IDENTITY_ID, {
      id: 'mc-1',
      from: 10,
      senderName: 'Peer',
      to: 0,
      payload: 'hi',
      channelIndex: 0,
      timestamp: 1_000,
      status: 'acked',
    });
    addMessage(OFFLINE_MESHCORE_IDENTITY_ID, {
      id: 'mc-room',
      from: 99,
      senderName: 'Lobby',
      to: 1,
      payload: 'room post',
      channelIndex: 0,
      timestamp: 2_000,
      status: 'acked',
    });

    const { result } = renderHook(() =>
      useProtocolChatMessages('meshcore', OFFLINE_MESHCORE_IDENTITY_ID),
    );
    const initialRef = result.current;
    expect(initialRef).toHaveLength(2);
    expect(initialRef[1]?.roomServerId).toBeUndefined();

    // Routine companion / repeater advert updates must not rebuild the MeshCore message array.
    act(() => {
      upsertNode(OFFLINE_MESHCORE_IDENTITY_ID, {
        nodeId: 10,
        longName: 'Peer Updated',
        shortName: 'PEER',
        hwModel: 'Companion',
        lastHeardAt: 3_000,
      });
    });
    expect(result.current).toBe(initialRef);

    // Adding a Room server node must rebuild and tag messages from that room server.
    act(() => {
      upsertNode(OFFLINE_MESHCORE_IDENTITY_ID, {
        nodeId: 99,
        longName: 'Lobby',
        shortName: 'LBY',
        hwModel: 'Room',
        lastHeardAt: 4_000,
      });
    });
    expect(result.current).not.toBe(initialRef);
    expect(result.current[1]?.roomServerId).toBe(99);
  });

  it('expires pending MeshCore room sends at 30 s without advert-driven rebuilds', () => {
    vi.useFakeTimers();
    try {
      const sentAt = 1_700_000_000_000;
      vi.setSystemTime(sentAt + 25_000);
      addMessage(OFFLINE_MESHCORE_IDENTITY_ID, {
        id: 'mc-room-pending',
        from: 1,
        senderName: 'Me',
        to: 99,
        payload: 'pending post',
        channelIndex: MESHCORE_ROOM_MESSAGE_CHANNEL,
        timestamp: sentAt,
        status: 'sending',
      });

      const { result } = renderHook(() =>
        useProtocolChatMessages('meshcore', OFFLINE_MESHCORE_IDENTITY_ID),
      );
      const initialRef = result.current;
      expect(initialRef[0]?.status).toBe('sending');

      // Companion advert at 26 s must not rebuild the list.
      act(() => {
        vi.advanceTimersByTime(1_000);
        upsertNode(OFFLINE_MESHCORE_IDENTITY_ID, {
          nodeId: 10,
          longName: 'Companion',
          shortName: 'CMP',
          hwModel: 'Companion',
          lastHeardAt: sentAt + 26_000,
        });
      });
      expect(result.current).toBe(initialRef);
      expect(result.current[0]?.status).toBe('sending');

      // Reaching MESHCORE_ROOM_STALE_SENDING_MS triggers the targeted expiry tick -> acked.
      act(() => {
        vi.advanceTimersByTime(MESHCORE_ROOM_STALE_SENDING_MS - 26_000 + 50);
      });
      expect(result.current[0]?.status).toBe('acked');
    } finally {
      vi.useRealTimers();
    }
  });

  it('repairs expired misfiled Room DMs to acked in one pass without looping timers', () => {
    vi.useFakeTimers();
    try {
      const sentAt = 1_700_000_000_000;
      vi.setSystemTime(sentAt + MESHCORE_ROOM_STALE_SENDING_MS + 10_000);
      upsertNode(OFFLINE_MESHCORE_IDENTITY_ID, {
        nodeId: 99,
        longName: 'Lobby',
        shortName: 'LBY',
        hwModel: 'Room',
        lastHeardAt: sentAt,
      });
      // Stored as a DM (`channelIndex: -1`) targeting a Room node, older than 30 s, still `sending`.
      addMessage(OFFLINE_MESHCORE_IDENTITY_ID, {
        id: 'mc-misfiled-old-room',
        from: 1,
        senderName: 'Me',
        to: 99,
        payload: 'stale misfiled post',
        channelIndex: -1,
        timestamp: sentAt,
        status: 'sending',
      });

      const { result } = renderHook(() =>
        useProtocolChatMessages('meshcore', OFFLINE_MESHCORE_IDENTITY_ID),
      );
      expect(result.current[0]?.roomServerId).toBe(99);
      expect(result.current[0]?.status).toBe('acked');

      const refAfterInitial = result.current;
      act(() => {
        vi.advanceTimersByTime(100);
      });
      // Must not spin a 1 ms rebuild timer.
      expect(result.current).toBe(refAfterInitial);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('blocked senders', () => {
    const BAD_HASH = 'a'.repeat(32);
    const OK_HASH = 'b'.repeat(32);

    afterEach(() => {
      useBlockStore.setState({ byProtocol: {} });
    });

    function seedBlocklist(protocol: MeshProtocol, identityId: string, hashes: string[]): void {
      useBlockStore.setState({
        byProtocol: {
          [protocol]: {
            identityId: protocol === 'reticulum' ? identityId : LORA_BLOCKLIST_SCOPE_ID,
            hashes: new Set(hashes),
            entries: [],
            loaded: true,
          },
        },
      });
    }

    it.each(['meshtastic', 'meshcom', 'meshcore'] as const)(
      'hides %s rows from a fully blocked node but keeps other senders',
      (protocol) => {
        const identityId = `hide-${protocol}`;
        const base = {
          senderName: 'Node',
          to: 0,
          channelIndex: -1,
          timestamp: 100,
          status: 'acked' as const,
        };
        addMessage(identityId, { ...base, id: 'bad', from: 77, payload: 'spam' });
        addMessage(identityId, { ...base, id: 'ok', from: 78, payload: 'hello', timestamp: 101 });
        addMessage(identityId, { ...base, id: 'mine', from: 1, payload: 'mine', timestamp: 102 });
        seedBlocklist(protocol, identityId, ['77']);

        const { result } = renderHook(() => useProtocolChatMessages(protocol, identityId));
        expect(result.current.map((m) => m.payload)).toEqual(['hello', 'mine']);
      },
    );

    it('hides Reticulum rows from a blocked LXMF sender hash', () => {
      const identityId = 'hide-reticulum';
      addMessage(identityId, {
        id: 'bad',
        from: 0,
        senderName: 'Spam',
        to: 0,
        payload: 'spam',
        channelIndex: -1,
        timestamp: 100,
        status: 'acked',
        reticulumSenderHash: BAD_HASH,
      });
      addMessage(identityId, {
        id: 'ok',
        from: 0,
        senderName: 'Friend',
        to: 0,
        payload: 'hello',
        channelIndex: -1,
        timestamp: 101,
        status: 'acked',
        reticulumSenderHash: OK_HASH,
      });
      seedBlocklist('reticulum', identityId, [BAD_HASH]);

      const { result } = renderHook(() => useProtocolChatMessages('reticulum', identityId));
      expect(result.current.map((m) => m.payload)).toEqual(['hello']);
    });
  });
});
