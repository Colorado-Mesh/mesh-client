import { describe, expect, it } from 'vitest';

import type { LastChannelLayout } from './lastChannelLayoutStorage';
import {
  applyDisconnectedHistoryChannelFallback,
  channelIndicesFromLastRead,
  chatChannelsFromHistory,
  isChannelSendBlockedUntilLiveDump,
  mergeIncompleteDumpChatChannels,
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

  it('keeps restored chips while a connecting radio has not dumped channels yet', () => {
    expect(
      resolveDisconnectedChatChannels({
        liveChannels: [],
        liveKeyByIndex: {},
        liveRadioNodeId: 222,
        restored: RESTORED,
      }),
    ).toEqual({
      channels: RESTORED.channels,
      keyByIndex: RESTORED.keyByIndex,
      radioNodeId: 111,
    });
  });

  it('keeps restored chips and overlays slots an incomplete dump reported', () => {
    expect(
      mergeIncompleteDumpChatChannels({
        liveChannels: [{ index: 0, name: 'Public' }],
        liveKeyByIndex: { 0: 'aaaaaaaaaaaaaaaa' },
        liveRadioNodeId: 111,
        restored: {
          channels: RESTORED.channels,
          keyByIndex: RESTORED.keyByIndex,
          radioNodeId: 111,
        },
      }),
    ).toEqual({
      channels: RESTORED.channels,
      keyByIndex: RESTORED.keyByIndex,
      radioNodeId: 111,
    });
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
  it('keeps restored chip indices until the connecting radio publishes configured slots', () => {
    expect(
      resolveDisconnectedConfiguredChannelIndices({
        liveConfigured: new Set(),
        restoredChannels: RESTORED.channels,
      }),
    ).toEqual(new Set([0, 2]));
  });

  it('prefers live configured indices once the radio dump arrives', () => {
    expect(
      resolveDisconnectedConfiguredChannelIndices({
        liveConfigured: new Set([1]),
        restoredChannels: RESTORED.channels,
      }),
    ).toEqual(new Set([1]));
  });
});

describe('chatChannelsFromHistory', () => {
  it('builds chips and keys from hydrated group-channel history', () => {
    expect(
      chatChannelsFromHistory({
        protocol: 'meshcore',
        messages: [
          {
            channel: 0,
            channelKey: 'aaaaaaaaaaaaaaaa',
            radioNodeId: 111,
            timestamp: 10,
          },
          {
            channel: 2,
            channelKey: 'bbbbbbbbbbbbbbbb',
            radioNodeId: 111,
            timestamp: 20,
          },
          { channel: -1, timestamp: 30 },
        ],
        extraIndices: channelIndicesFromLastRead({ 'ch:3': 1, 'dm:9': 1 }),
        nameForIndex: (index) => (index === 0 ? 'Public' : `Channel ${index}`),
        maxIndex: 39,
      }),
    ).toEqual({
      channels: [
        { index: 0, name: 'Public' },
        { index: 2, name: 'Channel 2' },
        { index: 3, name: 'Channel 3' },
      ],
      keyByIndex: { 0: 'aaaaaaaaaaaaaaaa', 2: 'bbbbbbbbbbbbbbbb' },
      radioNodeId: 111,
    });
  });

  it('keeps the newest radio history when two radios share a store', () => {
    expect(
      chatChannelsFromHistory({
        protocol: 'meshcore',
        messages: [
          { channel: 1, radioNodeId: 111, timestamp: 10 },
          { channel: 4, radioNodeId: 222, timestamp: 20 },
        ],
        nameForIndex: (index) => `Channel ${index}`,
        maxIndex: 39,
      }).channels,
    ).toEqual([{ index: 4, name: 'Channel 4' }]);
  });
});

describe('applyDisconnectedHistoryChannelFallback', () => {
  const history = {
    channels: [
      { index: 0, name: 'Public' },
      { index: 2, name: 'Channel 2' },
    ],
    keyByIndex: { 0: 'aaaaaaaaaaaaaaaa' },
    radioNodeId: 111,
  };

  it('fills empty disconnected chips from history', () => {
    expect(
      applyDisconnectedHistoryChannelFallback({
        view: { channels: [], keyByIndex: {}, radioNodeId: null },
        history,
      }),
    ).toEqual({
      channels: history.channels,
      keyByIndex: {},
      radioNodeId: 111,
    });
  });

  it('replaces the Meshtastic Primary placeholder while disconnected', () => {
    expect(
      applyDisconnectedHistoryChannelFallback({
        view: {
          channels: [{ index: 0, name: 'Primary' }],
          keyByIndex: {},
          radioNodeId: null,
        },
        history,
        treatPlaceholderAsEmpty: true,
      }).channels,
    ).toEqual(history.channels);
  });

  it('does not treat history keys as a live remap map', () => {
    expect(
      applyDisconnectedHistoryChannelFallback({
        view: {
          channels: [{ index: 0, name: 'Primary' }],
          keyByIndex: {},
          radioNodeId: null,
        },
        history,
        treatPlaceholderAsEmpty: true,
      }).keyByIndex,
    ).toEqual({});
  });

  it('does not replace a live radio channel list', () => {
    const live = {
      channels: [{ index: 1, name: 'New' }],
      keyByIndex: { 1: 'cccccccccccccccc' },
      radioNodeId: 222,
    };
    expect(
      applyDisconnectedHistoryChannelFallback({
        view: live,
        history,
      }),
    ).toEqual(live);
  });

  it('fills chips from history while a connecting radio still has an empty live list', () => {
    expect(
      applyDisconnectedHistoryChannelFallback({
        view: { channels: [], keyByIndex: {}, radioNodeId: 222 },
        history,
      }),
    ).toEqual({
      channels: history.channels,
      keyByIndex: {},
      radioNodeId: 111,
    });
  });
});

describe('isChannelSendBlockedUntilLiveDump', () => {
  it('blocks channel send only while the radio is operational and the dump is pending', () => {
    expect(isChannelSendBlockedUntilLiveDump({ operational: true, liveDumpReady: false })).toBe(
      true,
    );
    expect(isChannelSendBlockedUntilLiveDump({ operational: true, liveDumpReady: true })).toBe(
      false,
    );
    expect(isChannelSendBlockedUntilLiveDump({ operational: false, liveDumpReady: false })).toBe(
      false,
    );
    expect(
      isChannelSendBlockedUntilLiveDump({
        operational: false,
        liveDumpReady: false,
        sendAvailable: true,
      }),
    ).toBe(true);
  });
});
