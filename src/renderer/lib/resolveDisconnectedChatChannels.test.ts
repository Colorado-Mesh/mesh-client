import { describe, expect, it } from 'vitest';

import type { LastChannelLayout } from './lastChannelLayoutStorage';
import {
  resolveDisconnectedChatChannels,
  resolveDisconnectedConfiguredChannelIndices,
} from './resolveDisconnectedChatChannels';

const RESTORED: LastChannelLayout = {
  radioNodeId: 111,
  channels: [
    { index: 0, name: 'Public' },
    { index: 2, name: 'Ops' },
  ],
  keyByIndex: { 0: 'aaaaaaaaaaaaaaaa', 2: 'bbbbbbbbbbbbbbbb' },
};

describe('resolveDisconnectedChatChannels', () => {
  it('restores last-radio chips when the live list is empty', () => {
    expect(
      resolveDisconnectedChatChannels({
        liveChannels: [],
        liveKeyByIndex: {},
        liveRadioNodeId: 0,
        restored: RESTORED,
      }),
    ).toEqual({
      channels: RESTORED.channels,
      keyByIndex: RESTORED.keyByIndex,
      radioNodeId: 111,
    });
  });

  it('keeps live channels and does not restore a different radio', () => {
    expect(
      resolveDisconnectedChatChannels({
        liveChannels: [{ index: 1, name: 'New' }],
        liveKeyByIndex: { 1: 'cccccccccccccccc' },
        liveRadioNodeId: 222,
        restored: RESTORED,
      }),
    ).toEqual({
      channels: [{ index: 1, name: 'New' }],
      keyByIndex: { 1: 'cccccccccccccccc' },
      radioNodeId: 222,
    });
  });

  it('drops restored chips when a different radio is already known', () => {
    expect(
      resolveDisconnectedChatChannels({
        liveChannels: [],
        liveKeyByIndex: {},
        liveRadioNodeId: 222,
        restored: RESTORED,
      }),
    ).toEqual({ channels: [], keyByIndex: {}, radioNodeId: 222 });
  });

  it('reuses restored keys when live chips exist without a key map', () => {
    expect(
      resolveDisconnectedChatChannels({
        liveChannels: RESTORED.channels,
        liveKeyByIndex: {},
        liveRadioNodeId: 0,
        restored: RESTORED,
      }).keyByIndex,
    ).toEqual(RESTORED.keyByIndex);
  });
});

describe('resolveDisconnectedConfiguredChannelIndices', () => {
  it('uses restored chip indices when the live configured set is empty', () => {
    expect(
      resolveDisconnectedConfiguredChannelIndices({
        liveConfigured: new Set(),
        restoredChannels: RESTORED.channels,
        liveRadioNodeId: 0,
        restoredRadioNodeId: 111,
      }),
    ).toEqual(new Set([0, 2]));
  });

  it('does not apply restored indices for a different connected radio', () => {
    expect(
      resolveDisconnectedConfiguredChannelIndices({
        liveConfigured: new Set(),
        restoredChannels: RESTORED.channels,
        liveRadioNodeId: 222,
        restoredRadioNodeId: 111,
      }),
    ).toEqual(new Set());
  });
});
