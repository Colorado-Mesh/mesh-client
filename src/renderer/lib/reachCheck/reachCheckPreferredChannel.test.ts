// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/renderer/stores/liveChannelKeyStore', () => ({
  getLiveChannelKey: vi.fn(),
}));

import { getLiveChannelKey } from '@/renderer/stores/liveChannelKeyStore';

import {
  getReachCheckPreferredChannel,
  reachCheckPreferredChannelAllowsButton,
  setReachCheckPreferredChannel,
} from './reachCheckPreferredChannel';

const SAMPLE = {
  identityId: 'offline-meshcore',
  channelKey: 'mc:key1',
  channelName: 'health',
  channelIndex: 2,
};

describe('reachCheckPreferredChannel', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(getLiveChannelKey).mockReset();
  });

  it('persists and reloads preferred channel', () => {
    expect(setReachCheckPreferredChannel(SAMPLE)).toBe(true);
    expect(getReachCheckPreferredChannel()).toEqual(SAMPLE);
  });

  it('allows button when no preferred is set', () => {
    expect(
      reachCheckPreferredChannelAllowsButton({
        preferred: null,
        viewMode: 'dm',
        identityId: 'x',
        channelIndex: 0,
      }),
    ).toBe(true);
  });

  it('hides button off channels view when preferred is set', () => {
    expect(
      reachCheckPreferredChannelAllowsButton({
        preferred: SAMPLE,
        viewMode: 'dm',
        identityId: SAMPLE.identityId,
        channelIndex: SAMPLE.channelIndex,
      }),
    ).toBe(false);
  });

  it('shows button when live channelKey matches', () => {
    vi.mocked(getLiveChannelKey).mockReturnValue(SAMPLE.channelKey);
    expect(
      reachCheckPreferredChannelAllowsButton({
        preferred: SAMPLE,
        viewMode: 'channels',
        identityId: SAMPLE.identityId,
        channelIndex: SAMPLE.channelIndex,
      }),
    ).toBe(true);
  });

  it('hides button for wrong identity', () => {
    vi.mocked(getLiveChannelKey).mockReturnValue(SAMPLE.channelKey);
    expect(
      reachCheckPreferredChannelAllowsButton({
        preferred: SAMPLE,
        viewMode: 'channels',
        identityId: 'other',
        channelIndex: SAMPLE.channelIndex,
      }),
    ).toBe(false);
  });
});
