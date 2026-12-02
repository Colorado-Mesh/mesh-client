import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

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
});
