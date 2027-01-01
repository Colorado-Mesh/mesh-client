import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OFFLINE_MESHCORE_IDENTITY_ID } from '@/shared/offlineProtocolIdentityIds';

import { packetRouter } from '../lib/drivers/PacketRouter';
import { hydrateIdentityStoresFromDb } from '../lib/hydrateIdentityStoresFromDb';
import { attachMeshcoreIngest } from '../lib/ingest/meshcoreIngest';
import { meshcoreChatMessagesForDisplay } from '../lib/meshcoreChannelText';
import {
  listChatMessagesFromStore,
  upsertMeshcoreMessageWithDedup,
} from '../lib/meshcoreStoreDedup';
import { ensureOfflineProtocolIdentities } from '../lib/offlineProtocolIdentities';
import { useMeshcoreRuntime } from '../runtime/useMeshcoreRuntime';
import { clearMessageIdentity } from '../stores/messageStore';
import { messageToDbRow } from './meshcore/meshcoreHookPreamble';

type Transport = 'rf' | 'mqtt';

describe('a MeshCore channel reply that comes over the radio and MQTT', () => {
  const START = 1_700_000_010_000;
  let hearMqtt: ((raw: unknown) => void) | undefined;
  let detach: () => void;

  beforeEach(async () => {
    ensureOfflineProtocolIdentities();
    clearMessageIdentity(OFFLINE_MESHCORE_IDENTITY_ID);
    vi.mocked(window.electronAPI.db.saveMeshcoreMessage).mockClear();
    vi.mocked(window.electronAPI.mqtt.onMeshcoreChat).mockImplementation((cb) => {
      hearMqtt = cb;
      return () => {};
    });
    detach = attachMeshcoreIngest(OFFLINE_MESHCORE_IDENTITY_ID);
    renderHook(() => useMeshcoreRuntime());
    await waitFor(() => {
      expect(hearMqtt).toBeDefined();
    });
  });

  afterEach(() => {
    detach();
  });

  /** The radio gives whole seconds, MQTT the sender's milliseconds. */
  function hear(
    via: Transport,
    sender: string,
    text: string,
    sentAt: number,
    channelIdx = 0,
  ): void {
    const wire = `${sender}: ${text}`;
    const sentAtSecond = Math.floor(sentAt / 1000);
    act(() => {
      if (via === 'mqtt') {
        hearMqtt?.({ text: wire, channelIdx, senderName: sender, timestamp: sentAt });
        return;
      }
      packetRouter.dispatch(
        {
          type: 'text_message',
          payload: {
            id: `ch:${channelIdx}:${sentAtSecond}:${wire}`,
            from: 0,
            to: 0,
            payload: wire,
            channelIndex: channelIdx,
            timestamp: sentAtSecond * 1000,
          },
        },
        OFFLINE_MESHCORE_IDENTITY_ID,
      );
    });
  }

  /** Time and parent of each row with this text, counted from START. */
  function rows(payload: string) {
    return listChatMessagesFromStore(OFFLINE_MESHCORE_IDENTITY_ID)
      .filter((m) => m.payload === payload)
      .map((m) => [m.timestamp - START, (m.replyId ?? NaN) - START, m.receivedVia]);
  }

  const savedParents = (payload: string) =>
    vi
      .mocked(window.electronAPI.db.saveMeshcoreMessage)
      .mock.calls.filter(([row]) => row.payload === payload)
      .map(([row]) => (row.reply_id ?? NaN) - START);

  const savedQuotes = (payload: string) =>
    vi
      .mocked(window.electronAPI.db.saveMeshcoreMessage)
      .mock.calls.filter(([row]) => row.payload === payload)
      .map(([row]) => row.reply_preview_text);

  const shownQuotes = (payload: string) =>
    meshcoreChatMessagesForDisplay(listChatMessagesFromStore(OFFLINE_MESHCORE_IDENTITY_ID))
      .filter((m) => m.payload === payload)
      .map((m) => m.replyPreviewText);

  it.each<[Transport[]]>([
    [['rf', 'mqtt']],
    [['mqtt', 'rf']],
    [['rf', 'rf', 'mqtt']],
    [['rf', 'mqtt', 'rf']],
    [['mqtt', 'rf', 'rf']],
  ])('is one message when its author answers an own message (%s)', (copies) => {
    hear('rf', 'Alice', 'first', START);
    for (const via of copies) hear(via, 'Alice', '@[Alice] more', START + 5_347);

    expect(rows('more')).toEqual([[5_000, 0, 'both']]);
    expect(shownQuotes('more')).toEqual(['first']);
    expect(new Set(savedParents('more'))).toEqual(new Set([0]));
  });

  /** Each message as the database has it, loaded into an empty store. */
  async function restart(): Promise<void> {
    const messages = listChatMessagesFromStore(OFFLINE_MESHCORE_IDENTITY_ID).map((m, i) => ({
      ...messageToDbRow(m, null, OFFLINE_MESHCORE_IDENTITY_ID),
      id: i + 1,
    }));
    clearMessageIdentity(OFFLINE_MESHCORE_IDENTITY_ID);
    vi.mocked(window.electronAPI.db.getMeshcoreIdentityHydration).mockResolvedValueOnce({
      contacts: [],
      nodes: [],
      hopHistory: [],
      messages,
    });
    await act(async () => {
      await hydrateIdentityStoresFromDb('meshcore', OFFLINE_MESHCORE_IDENTITY_ID, { nodes: false });
    });
  }

  it.each<[Transport, Transport]>([
    ['rf', 'mqtt'],
    ['mqtt', 'rf'],
  ])(
    'is one message when its author answers an own message, with a restart between %s and %s',
    async (first, second) => {
      hear('rf', 'Alice', 'first', START);
      hear(first, 'Alice', '@[Alice] more', START + 5_347);
      await restart();
      hear(second, 'Alice', '@[Alice] more', START + 5_347);

      expect(rows('more')).toEqual([[5_000, 0, 'both']]);
      expect(shownQuotes('more')).toEqual(['first']);
      expect(new Set(savedParents('more'))).toEqual(new Set([0]));
    },
  );

  describe.each([
    ['a message', 'more', NaN],
    ['a reply', '@[Alice] more', 0],
  ])('%s', (_what, text, parent) => {
    it.each<[(Transport | 'restart')[]]>([
      [['mqtt', 'rf', 'mqtt']],
      [['rf', 'mqtt', 'mqtt']],
      [['mqtt', 'rf', 'restart', 'mqtt']],
    ])('is one message when MQTT brings it again after both copies (%s)', async (steps) => {
      hear('rf', 'Alice', 'first', START);
      for (const step of steps) {
        if (step === 'restart') await restart();
        else hear(step, 'Bob', text, START + 5_347);
      }

      expect(rows('more')).toEqual([[5_000, parent, 'both']]);
    });

    it('stays apart from an equal one of the next second', () => {
      hear('rf', 'Alice', 'first', START);
      hear('rf', 'Bob', text, START + 5_347);
      hear('mqtt', 'Bob', text, START + 5_347);
      hear('mqtt', 'Bob', text, START + 6_100);

      expect(rows('more')).toEqual([
        [5_000, parent, 'both'],
        [6_100, parent, 'mqtt'],
      ]);
    });
  });

  it.each<[Transport[]]>([[['rf', 'mqtt', 'rf']], [['mqtt', 'rf', 'rf']]])(
    'keeps the text without the name when the radio brings it again after both copies (%s)',
    (steps) => {
      for (const step of steps) hear(step, 'Bob', 'hello', START + 5_347);

      const shown = listChatMessagesFromStore(OFFLINE_MESHCORE_IDENTITY_ID);
      expect(shown.map((m) => [m.payload, m.timestamp - START, m.receivedVia])).toEqual([
        ['hello', 5_000, 'both'],
      ]);
      const saved = vi.mocked(window.electronAPI.db.saveMeshcoreMessage).mock.calls;
      expect(saved.at(-1)?.[0]).toMatchObject({ payload: 'hello', timestamp: START + 5_000 });
    },
  );

  it('keeps the same words to somebody and to everybody apart', () => {
    hear('rf', 'Bob', 'hello', START + 100);
    hear('mqtt', 'Bob', 'hello', START + 100);
    hear('mqtt', 'Bob', '@[Carol] hello', START + 900);

    expect(rows('hello')).toHaveLength(2);
  });

  it('is one message when this app does not have the answered message', () => {
    hear('rf', 'Alice', '@[Alice] more', START + 5_347);
    hear('mqtt', 'Alice', '@[Alice] more', START + 5_347);

    expect(rows('more')).toEqual([[5_000, NaN, 'both']]);
  });

  /** Messages this app sends carry milliseconds. */
  function send(payload: string, sentAt: number): void {
    upsertMeshcoreMessageWithDedup(OFFLINE_MESHCORE_IDENTITY_ID, {
      sender_id: 42,
      sender_name: 'Me',
      payload,
      channel: 0,
      timestamp: sentAt,
      status: 'acked',
    });
  }

  // Only the MQTT copy tells that 'question' came before the answer.
  it.each<[string, (Transport | 'restart')[], string, number]>([
    ['the radio copy comes first', ['rf', 'mqtt'], 'older', -60_000],
    ['the MQTT copy comes first', ['mqtt', 'rf'], 'question', 347],
    ['the radio copy is from before a restart', ['rf', 'restart', 'mqtt'], 'older', -60_000],
    ['the MQTT copy is from before a restart', ['mqtt', 'restart', 'rf'], 'question', 347],
  ])(
    'is one message when it answers a message that this app sent in the same second and %s',
    async (_when, steps, quote, parent) => {
      send('older', START - 60_000);
      send('question', START + 347);
      for (const step of steps) {
        if (step === 'restart') await restart();
        else hear(step, 'Bob', '@[Me] answer', START + 900);
      }

      expect(rows('answer')).toEqual([[0, parent, 'both']]);
      expect(shownQuotes('answer')).toEqual([quote]);
      expect(new Set(savedParents('answer'))).toEqual(new Set([parent]));
      expect(new Set(savedQuotes('answer'))).toEqual(new Set([quote]));
    },
  );

  describe.each(['Alice', 'Me'])('answers the message of %s that was there before', (name) => {
    const say = (payload: string, sentAt: number) => {
      if (name === 'Me') send(payload, sentAt);
      else hear('mqtt', name, payload, sentAt);
    };

    it.each<[(Transport | 'later')[], number, string]>([
      [['rf', 'later', 'mqtt'], 9_000, 'both'],
      [['mqtt', 'later', 'rf'], 9_000, 'both'],
      [['later', 'rf', 'mqtt'], 9_000, 'both'],
      [['later', 'mqtt', 'rf'], 9_000, 'both'],
      [['later', 'rf'], 9_000, 'rf'],
      [['later', 'mqtt'], 9_347, 'mqtt'],
    ])('and not the one sent later in the same second (%s)', (steps, time, via) => {
      say('asked', START);
      for (const step of steps) {
        if (step === 'later') say('added', START + 9_900);
        else hear(step, 'Bob', `@[${name}] yes`, START + 9_347);
      }

      expect(rows('yes')).toEqual([[time, 0, via]]);
      expect(shownQuotes('yes')).toEqual(['asked']);
      expect(new Set(savedParents('yes'))).toEqual(new Set([0]));
    });
  });

  it('does not answer a message with a time in the next second', () => {
    send('question', START + 1_000);
    hear('rf', 'Bob', '@[Me] answer', START + 900);

    expect(rows('answer')).toEqual([[0, NaN, 'rf']]);
    expect(shownQuotes('answer')).toEqual([undefined]);
  });

  it('is one message when the message of a reaction comes between its copies', () => {
    hear('rf', 'Bob', '@[Alice] \u{1F44D}', START + 5_347);
    hear('mqtt', 'Alice', 'first', START);
    hear('mqtt', 'Bob', '@[Alice] \u{1F44D}', START + 5_347);

    expect(rows('\u{1F44D}')).toEqual([[5_000, NaN, 'both']]);
    const shown = meshcoreChatMessagesForDisplay(
      listChatMessagesFromStore(OFFLINE_MESHCORE_IDENTITY_ID),
    ).filter((m) => m.payload === '\u{1F44D}');
    expect(shown.map((m) => [m.emoji, m.replyId])).toEqual([[0x1f44d, START]]);
  });

  it('keeps equal answers in two channels apart', () => {
    hear('mqtt', 'Alice', 'first', START);
    hear('mqtt', 'Alice', 'second', START + 1_000, 1);
    hear('mqtt', 'Bob', '@[Alice] yes', START + 5_347);
    hear('mqtt', 'Bob', '@[Alice] yes', START + 5_347, 1);

    expect(rows('yes').map(([, parent]) => parent)).toEqual([0, 1_000]);
  });

  it.each([
    ['a loaded answer with another author', true, 'Dave', '@[Alice] pong'],
    ['a loaded answer with another target', true, 'Bob', '@[Carol] pong'],
    ['an answer with another target', false, 'Bob', '@[Carol] pong'],
  ])('takes no parent from %s in the same second', async (_what, loaded, author, text) => {
    hear('mqtt', 'Alice', 'first', START);
    hear('mqtt', 'Bob', '@[Alice] pong', START + 5_100);
    hear('mqtt', 'Alice', 'second', START + 5_200);
    hear('mqtt', 'Carol', 'third', START + 5_200);
    if (loaded) await restart();
    hear('mqtt', author, text, START + 5_900);

    expect(rows('pong').at(-1)).toEqual([5_900, 5_200, 'mqtt']);
  });

  it('can answer a loaded answer of the same author and second', async () => {
    hear('mqtt', 'Alice', 'first', START);
    hear('mqtt', 'Alice', '@[Alice] ping', START + 5_100);
    await restart();
    hear('mqtt', 'Alice', '@[Alice] pong', START + 5_900);

    expect(rows('pong')).toEqual([[5_900, 5_100, 'mqtt']]);
  });

  it('keeps an emoji apart from a loaded reaction of the same second', async () => {
    hear('mqtt', 'Alice', 'first', START);
    hear('mqtt', 'Bob', '@[Alice] \u{1F44D}', START + 5_100);
    await restart();
    hear('mqtt', 'Bob', '\u{1F44D}', START + 5_900);

    expect(rows('\u{1F44D}').at(-1)).toEqual([5_900, NaN, 'mqtt']);
  });

  it('keeps equal answers to two messages apart', () => {
    hear('rf', 'Alice', 'first', START);
    hear('rf', 'Bob', '@[Alice] yes', START + 5_347);
    hear('rf', 'Alice', 'second', START + 10_000);
    hear('mqtt', 'Bob', '@[Alice] yes', START + 15_347);

    expect(rows('yes')).toEqual([
      [5_000, 0, 'rf'],
      [15_347, 10_000, 'mqtt'],
    ]);
  });

  it.each<[string, Transport[], Transport, number]>([
    ['over the same transport', ['rf'], 'rf', 15_000],
    ['after both copies of the first', ['rf', 'mqtt'], 'rf', 15_000],
    ['over the other transport', ['rf'], 'mqtt', 15_000],
  ])('keeps an equal second answer %s', (_when, copies, via, later) => {
    hear('rf', 'Alice', 'first', START);
    for (const copy of copies) hear(copy, 'Alice', '@[Alice] more', START + 5_347);
    hear(via, 'Alice', '@[Alice] more', START + later);

    expect(rows('more').map(([time]) => time)).toEqual([5_000, later]);
  });
});
