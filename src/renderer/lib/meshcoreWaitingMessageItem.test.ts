import { describe, expect, it } from 'vitest';

import {
  isMeshcoreWaitingQueueEmpty,
  normalizeMeshcoreWaitingMessageBatch,
  normalizeMeshcoreWaitingMessageItem,
} from './meshcoreWaitingMessageItem';

describe('normalizeMeshcoreWaitingMessageItem', () => {
  it('returns null for empty queue markers', () => {
    expect(normalizeMeshcoreWaitingMessageItem(null)).toBeNull();
    expect(normalizeMeshcoreWaitingMessageItem([])).toBeNull();
    expect(isMeshcoreWaitingQueueEmpty(null)).toBe(true);
  });

  it('normalizes a single channel message from syncNextMessage', () => {
    const item = {
      channelMessage: { channelIdx: 0, senderTimestamp: 1_700_000_000, text: 'hello' },
    };
    expect(normalizeMeshcoreWaitingMessageItem(item)).toEqual(item);
  });

  it('normalizes getWaitingMessages batch arrays', () => {
    const batch = [
      { channelMessage: { channelIdx: 0, senderTimestamp: 1, text: 'a' } },
      { channelMessage: { channelIdx: 1, senderTimestamp: 2, text: 'b' } },
    ];
    expect(normalizeMeshcoreWaitingMessageBatch(batch)).toHaveLength(2);
    expect(normalizeMeshcoreWaitingMessageItem(batch)).toEqual(batch[0]);
  });

  it('filters invalid entries from batch arrays', () => {
    const batch = [null, {}, { channelMessage: { channelIdx: 0, senderTimestamp: 1, text: 'ok' } }];
    expect(normalizeMeshcoreWaitingMessageBatch(batch)).toHaveLength(1);
  });

  it('does not treat queued ChannelDataRecv items as chat waiting messages', () => {
    const item = {
      channelData: {
        snr: 4.5,
        channelIdx: 2,
        pathLen: 0xff,
        dataType: 0x0100,
        dataLen: 3,
        data: Uint8Array.from([1, 2, 3]),
      },
    };
    expect(normalizeMeshcoreWaitingMessageItem(item)).toBeNull();
    expect(isMeshcoreWaitingQueueEmpty(item)).toBe(true);
  });

  it('normalizes a single contact message from syncNextMessage', () => {
    const item = {
      contactMessage: {
        pubKeyPrefix: new Uint8Array([1, 2, 3, 4]),
        text: 'dm',
        senderTimestamp: 1_700_000_000,
      },
    };
    expect(normalizeMeshcoreWaitingMessageItem(item)).toEqual(item);
  });

  it('treats invalid objects as empty for queue-empty check', () => {
    expect(isMeshcoreWaitingQueueEmpty({})).toBe(true);
  });
});
