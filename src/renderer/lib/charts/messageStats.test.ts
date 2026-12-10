import { describe, expect, it } from 'vitest';

import { MS_PER_HOUR } from '@/shared/timeConstants';

import {
  channelNameForIndex,
  messageDeliveryKey,
  messageEventTimeMs,
  messagesByChannel,
  messagesByDeliveryStatus,
  messagesPerHour,
} from './messageStats';

const HOUR = MS_PER_HOUR;

describe('message stats aggregation', () => {
  it('prefers receivedAt and promotes unix seconds to milliseconds', () => {
    expect(messageEventTimeMs({ timestamp: 1_700_000_000, channel: 0 })).toBe(1_700_000_000_000);
    expect(
      messageEventTimeMs({
        timestamp: 1_700_000_000,
        receivedAt: 1_800_000_000_000,
        channel: 0,
      }),
    ).toBe(1_800_000_000_000);
    expect(messageEventTimeMs({ timestamp: 0, channel: 0 })).toBeNull();
  });

  it('charts only the 48 hours before the newest message and fills empty hours', () => {
    const newestHour = Math.floor(1_700_000_000_000 / HOUR) * HOUR;
    const samples = [
      { timestamp: newestHour - 50 * HOUR, channel: 0 },
      { timestamp: newestHour - 40 * HOUR, channel: 1 },
      { timestamp: newestHour, channel: -1 },
      { timestamp: newestHour, channel: -1, status: 'acked' },
    ];
    const hours = messagesPerHour(samples);
    expect(hours[0]?.t).toBe(newestHour - 40 * HOUR);
    expect(hours.at(-1)?.t).toBe(newestHour);
    expect(hours.reduce((sum, bucket) => sum + bucket.count, 0)).toBe(3);
    expect(hours).toHaveLength(41);
  });

  it('keeps direct messages and room posts as their own channel bars', () => {
    const base = 100 * HOUR;
    const samples = [
      { timestamp: base, channel: -1 },
      { timestamp: base, channel: -1 },
      { timestamp: base, channel: -2 },
      { timestamp: base, channel: 0 },
      { timestamp: base, channel: 3 },
      { timestamp: base, channel: 3 },
      { timestamp: base, channel: 3 },
    ];
    expect(messagesByChannel(samples)).toEqual([
      { channel: 3, count: 3 },
      { channel: -1, count: 2 },
      { channel: -2, count: 1 },
      { channel: 0, count: 1 },
    ]);
    expect(messagesByChannel(samples, 2)).toEqual([
      { channel: 3, count: 3 },
      { channel: -1, count: 2 },
    ]);
  });

  it('resolves configured channel names and leaves unnamed slots for fallback labels', () => {
    const names = new Map<number, string>([
      [0, ' LongFast '],
      [2, ''],
      [3, 'Primary'],
    ]);
    expect(channelNameForIndex(0, names)).toBe('LongFast');
    expect(channelNameForIndex(2, names)).toBeNull();
    expect(channelNameForIndex(3, names)).toBe('Primary');
    expect(channelNameForIndex(7, names)).toBeNull();
    expect(channelNameForIndex(0, undefined)).toBeNull();
  });

  it('counts delivery status with inbound rows as received', () => {
    const base = 10 * HOUR;
    const samples = [
      { timestamp: base, channel: 0 },
      { timestamp: base, channel: 0, status: 'acked' },
      { timestamp: base, channel: 0, mqttStatus: 'failed' },
      { timestamp: base, channel: 0, status: 'sending', mqttStatus: 'acked' },
      { timestamp: base, channel: 0, status: 'nope' },
    ];
    expect(samples.map((sample) => messageDeliveryKey(sample))).toEqual([
      'received',
      'acked',
      'failed',
      'sending',
      'received',
    ]);
    expect(messagesByDeliveryStatus(samples)).toEqual([
      { status: 'received', count: 2 },
      { status: 'acked', count: 1 },
      { status: 'sending', count: 1 },
      { status: 'failed', count: 1 },
    ]);
  });
});
