import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OFFLINE_MESHCORE_IDENTITY_ID } from '@/shared/offlineProtocolIdentityIds';

import { packetRouter } from '../lib/drivers/PacketRouter';
import { attachMeshcoreIngest } from '../lib/ingest/meshcoreIngest';
import { meshcoreChatMessagesForDisplay } from '../lib/meshcoreChannelText';
import {
  listChatMessagesFromStore,
  upsertMeshcoreMessageWithDedup,
} from '../lib/meshcoreStoreDedup';
import { ensureOfflineProtocolIdentities } from '../lib/offlineProtocolIdentities';
import { useMeshcoreRuntime } from '../runtime/useMeshcoreRuntime';
import { clearMessageIdentity } from '../stores/messageStore';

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
  function hear(via: Transport, sender: string, text: string, sentAt: number): void {
    const wire = `${sender}: ${text}`;
    const sentAtSecond = Math.floor(sentAt / 1000);
    act(() => {
      if (via === 'mqtt') {
        hearMqtt?.({ text: wire, channelIdx: 0, senderName: sender, timestamp: sentAt });
        return;
      }
      packetRouter.dispatch(
        {
          type: 'text_message',
          payload: {
            id: `ch:0:${sentAtSecond}:${wire}`,
            from: 0,
            to: 0,
            payload: wire,
            channelIndex: 0,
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

  it.each<[Transport[]]>([[['rf', 'mqtt']], [['mqtt', 'rf']]])(
    'is one message when it answers a message that this app sent in the same second (%s)',
    (copies) => {
      send('older', START - 60_000);
      send('question', START + 347);
      for (const via of copies) hear(via, 'Bob', '@[Me] answer', START + 900);

      expect(rows('answer')).toEqual([[0, 347, 'both']]);
      expect(shownQuotes('answer')).toEqual(['question']);
      expect(new Set(savedParents('answer'))).toEqual(new Set([347]));
    },
  );

  it('does not answer a message with a time in the next second', () => {
    send('question', START + 1_000);
    hear('rf', 'Bob', '@[Me] answer', START + 900);

    expect(rows('answer')).toEqual([[0, NaN, 'rf']]);
    expect(shownQuotes('answer')).toEqual([undefined]);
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
    ['over the other transport more than 30 seconds later', ['rf'], 'mqtt', 35_001],
  ])('keeps an equal second answer %s', (_when, copies, via, later) => {
    hear('rf', 'Alice', 'first', START);
    for (const copy of copies) hear(copy, 'Alice', '@[Alice] more', START + 5_347);
    hear(via, 'Alice', '@[Alice] more', START + later);

    expect(rows('more').map(([time]) => time)).toEqual([5_000, later]);
  });
});
