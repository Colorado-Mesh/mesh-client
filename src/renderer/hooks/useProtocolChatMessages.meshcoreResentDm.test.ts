import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { hydrateIdentityStoresFromDb } from '../lib/hydrateIdentityStoresFromDb';
import { persistMeshcoreSelfNodeId } from '../lib/meshcoreLastSelfNodeId';
import { OFFLINE_MESHCORE_IDENTITY_ID } from '../lib/offlineProtocolIdentities';
import { useMessageStore } from '../stores/messageStore';
import type { MeshcoreMessageDbRow } from './meshcore/meshcoreHookPreamble';
import { useProtocolChatMessages } from './useProtocolChatMessages';

const ME = 0x100;
const CARL = 0x200;
const START = 1_700_000_000_000;

describe('two equal MeshCore direct messages within two minutes, after a restart', () => {
  afterEach(() => {
    localStorage.clear();
    useMessageStore.setState({ messages: {} });
  });

  /** What the list shows before a radio is connected: its own node number is 0 then. */
  async function shownAfterRestart(row: Partial<MeshcoreMessageDbRow>) {
    persistMeshcoreSelfNodeId(ME);
    const first: MeshcoreMessageDbRow = {
      id: 1,
      sender_id: ME,
      sender_name: 'Me',
      payload: 'are you there?',
      channel_idx: -1,
      to_node: CARL,
      timestamp: START,
      status: 'failed',
      packet_id: 11,
      emoji: null,
      reply_id: null,
      received_via: null,
      ...row,
    };
    const second = { ...first, id: 2, timestamp: START + 60_000, status: 'acked', packet_id: 12 };
    vi.mocked(window.electronAPI.db.getMeshcoreIdentityHydration).mockResolvedValueOnce({
      contacts: [],
      nodes: [],
      hopHistory: [],
      messages: [first, second],
    });
    await hydrateIdentityStoresFromDb('meshcore', OFFLINE_MESHCORE_IDENTITY_ID, { nodes: false });
    const { result } = renderHook(() =>
      useProtocolChatMessages('meshcore', OFFLINE_MESHCORE_IDENTITY_ID, { meshcoreSelfNodeId: 0 }),
    );
    return result.current.map((m) => m.status);
  }

  it.each([
    ['with the number of the radio', ME],
    ['without it', null],
  ])('are two when I sent them (saved %s)', async (_how, radio_node_id) => {
    expect(await shownAfterRestart({ radio_node_id })).toEqual(['failed', 'acked']);
  });

  it('are one when they are copies of a received message', async () => {
    const received = { sender_id: CARL, sender_name: 'Carl', to_node: ME, radio_node_id: ME };
    expect(await shownAfterRestart({ ...received, received_via: 'rf' })).toEqual(['failed']);
  });
});
