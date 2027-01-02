import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { hydrateIdentityStoresFromDb } from '../lib/hydrateIdentityStoresFromDb';
import { meshcoreChatMessagesForDisplay } from '../lib/meshcoreChannelText';
import { persistMeshcoreSelfNodeId } from '../lib/meshcoreLastSelfNodeId';
import { OFFLINE_MESHCORE_IDENTITY_ID } from '../lib/offlineProtocolIdentities';
import { useMessageStore } from '../stores/messageStore';
import type { MeshcoreMessageDbRow } from './meshcore/meshcoreHookPreamble';
import { useProtocolChatMessages } from './useProtocolChatMessages';

const ME = 0x100;
const CARL = 0x200;
const ALICE = 0x300;
const START = 1_700_000_000_000;

describe('a MeshCore reply to an older message of a person who wrote again', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(window.electronAPI.db.saveMeshcoreMessage).mockClear();
    useMessageStore.setState({ messages: {} });
  });

  afterEach(() => {
    localStorage.clear();
    vi.useRealTimers();
  });

  /** Loads the thread as the app does when it starts, from rows without a radio number. */
  async function load(
    where: 'channel' | 'direct',
    author: number,
    receivedVia?: 'mqtt',
  ): Promise<void> {
    const texts: [sender: number, name: string, payload: string, parent?: number][] = [
      [CARL, 'Carl', 'one'],
      [CARL, 'Carl', 'two'],
      [author, author === ME ? 'Me' : 'Alice', 'thanks', START],
    ];
    const messages = texts.map(([sender, name, payload, parent], i): MeshcoreMessageDbRow => ({
      id: i + 1,
      sender_id: sender,
      sender_name: name,
      payload,
      channel_idx: where === 'direct' ? -1 : 0,
      to_node: where === 'direct' ? (sender === ME ? CARL : ME) : null,
      timestamp: START + i * 10_000,
      status: 'acked',
      packet_id: null,
      emoji: null,
      reply_id: parent ?? null,
      reply_preview_text: parent == null ? null : 'one',
      reply_preview_sender: parent == null ? null : 'Carl',
      received_via: receivedVia,
    }));
    vi.mocked(window.electronAPI.db.getMeshcoreIdentityHydration).mockResolvedValueOnce({
      contacts: [],
      nodes: [],
      hopHistory: [],
      messages,
    });
    await hydrateIdentityStoresFromDb('meshcore', OFFLINE_MESHCORE_IDENTITY_ID, { nodes: false });
  }

  /** The list of the app. Its own node number is 0 while no radio is connected. */
  function showList(selfNodeId: number) {
    const view = renderHook(
      (meshcoreSelfNodeId: number) =>
        useProtocolChatMessages('meshcore', OFFLINE_MESHCORE_IDENTITY_ID, { meshcoreSelfNodeId }),
      { initialProps: selfNodeId },
    );
    const quotes = (selfId: number) => {
      // A changed parent is saved half a second later.
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      const shown = view.result.current;
      // The chat panel repairs the list once more.
      const panel = meshcoreChatMessagesForDisplay(shown, { selfNodeId: selfId });
      const stored = Object.values(
        useMessageStore.getState().messages[OFFLINE_MESHCORE_IDENTITY_ID] ?? {},
      );
      return [
        shown.find((m) => m.payload === 'thanks')?.replyPreviewText,
        panel.find((m) => m.payload === 'thanks')?.replyPreviewText,
        stored.find((m) => m.payload === 'thanks')?.replyPreviewText,
      ];
    };
    return { ...view, quotes };
  }

  const savedQuotes = () =>
    vi
      .mocked(window.electronAPI.db.saveMeshcoreMessage)
      .mock.calls.map(([row]) => row.reply_preview_text);

  it.each(['channel', 'direct'] as const)(
    'keeps its quote when it is my own and the radio disconnects (%s)',
    async (where) => {
      persistMeshcoreSelfNodeId(ME);
      await load(where, ME);
      const { quotes, rerender } = showList(ME);
      expect(quotes(ME)).toEqual(['one', 'one', 'one']);

      rerender(0);
      expect(quotes(0)).toEqual(['one', 'one', 'one']);
      rerender(ME);
      expect(quotes(ME)).toEqual(['one', 'one', 'one']);
      expect(savedQuotes()).toEqual([]);
    },
  );

  it.each(['channel', 'direct'] as const)(
    'keeps its quote when it is my own and the app starts without a radio (%s)',
    async (where) => {
      persistMeshcoreSelfNodeId(ME);
      await load(where, ME);

      expect(showList(0).quotes(0)).toEqual(['one', 'one', 'one']);
      expect(savedQuotes()).toEqual([]);
    },
  );

  it('goes to the newest message when it came only over MQTT and no radio is connected', async () => {
    persistMeshcoreSelfNodeId(ME);
    // Written on another client of this node: the app has only guessed what it answers.
    await load('channel', ME, 'mqtt');

    expect(showList(0).quotes(0)).toEqual(['two', 'two', 'two']);
  });

  it.each([ME, 0])(
    'goes to the newest message when somebody else wrote it (own number %i)',
    async (selfNodeId) => {
      persistMeshcoreSelfNodeId(ME);
      await load('channel', ALICE);

      expect(showList(selfNodeId).quotes(selfNodeId)).toEqual(['two', 'two', 'two']);
    },
  );
});
