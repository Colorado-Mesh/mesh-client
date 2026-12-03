import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MESHCORE_ROOM_MESSAGE_CHANNEL,
  MESHCORE_ROOM_STALE_SENDING_MS,
} from '@/shared/meshcoreContactHwLabels';

import {
  OFFLINE_MESHCORE_IDENTITY_ID,
  OFFLINE_MESHTASTIC_IDENTITY_ID,
} from '../lib/offlineProtocolIdentities';
import { addMessage, useMessageStore } from '../stores/messageStore';
import { upsertNode, useNodeStore } from '../stores/nodeStore';
import { useProtocolChatMessages } from './useProtocolChatMessages';

describe('useProtocolChatMessages', () => {
  beforeEach(() => {
    useMessageStore.setState({ messages: {} });
    useNodeStore.setState({ nodes: {} });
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
});
