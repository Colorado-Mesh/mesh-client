import { describe, expect, it } from 'vitest';

import { totalUnreadCount } from './chatUnreadCounts';
import {
  isMeshcoreChannelSecretConfigured,
  meshcoreChatConfiguredChannelIndices,
  meshcoreConfiguredChannelIndexSet,
  meshcoreConfiguredChatChannels,
} from './meshcoreConfiguredChatChannels';
import type { ChatMessage } from './types';

describe('isMeshcoreChannelSecretConfigured', () => {
  it('accepts a non-zero 16-byte PSK and rejects unset or wrong-length secrets', () => {
    expect(isMeshcoreChannelSecretConfigured(new Uint8Array(16).fill(0x11))).toBe(true);
    expect(isMeshcoreChannelSecretConfigured(new Uint8Array(16))).toBe(false);
    expect(isMeshcoreChannelSecretConfigured(new Uint8Array(8).fill(0x11))).toBe(false);
    expect(isMeshcoreChannelSecretConfigured(undefined)).toBe(false);
  });
});

describe('meshcoreConfiguredChatChannels', () => {
  it('dedupeChannelPillsByIndex keeps last entry per index', () => {
    const channels = [
      { index: 3, name: 'First', secret: new Uint8Array(16).fill(0x11) },
      { index: 3, name: 'Second', secret: new Uint8Array(16).fill(0x22) },
      { index: 0, name: 'General', secret: new Uint8Array(16).fill(0x33) },
    ];
    expect(meshcoreConfiguredChatChannels(channels)).toEqual([
      { index: 0, name: 'General' },
      { index: 3, name: 'Second' },
    ]);
  });

  it('ignores unknown channel entries from ProtocolRuntime.channels', () => {
    const channels = [
      { index: 0, name: 'General', secret: new Uint8Array(16).fill(0x11) },
      { name: 'no-index', secret: new Uint8Array(16).fill(0x22) },
      null,
      'not-a-channel',
      { index: 2, name: 'Ops', secret: new Uint8Array(16).fill(0x33) },
    ];
    expect(meshcoreConfiguredChatChannels(channels)).toEqual([
      { index: 0, name: 'General' },
      { index: 2, name: 'Ops' },
    ]);
  });

  it('omits channels with all-zero secret', () => {
    const channels = [
      { index: 0, name: 'General', secret: new Uint8Array(16).fill(0x11) },
      { index: 1, name: 'Unset', secret: new Uint8Array(16) },
      { index: 2, name: 'Ops', secret: new Uint8Array(16).fill(0x22) },
    ];
    expect(meshcoreConfiguredChatChannels(channels)).toEqual([
      { index: 0, name: 'General' },
      { index: 2, name: 'Ops' },
    ]);
    expect(meshcoreConfiguredChannelIndexSet(channels)).toEqual(new Set([0, 2]));
  });

  it('feeds configured indices into unread counting so zero-PSK slots are ignored', () => {
    const channels = [
      { index: 0, name: 'General', secret: new Uint8Array(16).fill(0x11) },
      { index: 1, name: 'Unset', secret: new Uint8Array(16) },
    ];
    const configured = meshcoreConfiguredChannelIndexSet(channels);
    const messages: ChatMessage[] = [
      {
        sender_id: 2,
        sender_name: 'Alice',
        payload: 'hi',
        channel: 0,
        timestamp: 2000,
        status: 'acked',
      },
      {
        sender_id: 2,
        sender_name: 'Alice',
        payload: 'stale',
        channel: 1,
        timestamp: 3000,
        status: 'acked',
      },
    ];
    const total = totalUnreadCount(messages, {}, new Set([1]), 'meshcore', undefined, {
      configuredChannelIndices: configured,
    });
    expect(total).toBe(1);
  });
});

describe('meshcoreChatConfiguredChannelIndices', () => {
  it('falls back to restored chip indices when sources have no secrets', () => {
    expect(meshcoreChatConfiguredChannelIndices([], [{ index: 0 }, { index: 2 }])).toEqual(
      new Set([0, 2]),
    );
  });

  it('prefers live configured secrets over the chip list', () => {
    const sources = [
      { index: 0, name: 'Public', secret: new Uint8Array(16).fill(0x11) },
      { index: 1, name: 'Unset', secret: new Uint8Array(16) },
    ];
    expect(meshcoreChatConfiguredChannelIndices(sources, [{ index: 0 }, { index: 1 }])).toEqual(
      new Set([0]),
    );
  });
});
