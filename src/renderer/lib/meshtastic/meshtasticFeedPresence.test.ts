import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type MeshtasticFeedPresenceInput,
  publishMeshtasticFeedPresence,
  truncateMeshtasticPositionI,
} from './meshtasticFeedPresence';

const DEFAULT_PSK = new Uint8Array([1]);

function input(overrides: Partial<MeshtasticFeedPresenceInput> = {}): MeshtasticFeedPresenceInput {
  return {
    self: {
      nodeNum: 0xabcdef01,
      longName: 'Alice',
      shortName: 'AL',
      latitude: 39.7392,
      longitude: -104.9903,
    },
    channelConfigs: [
      {
        index: 0,
        name: 'LongFast',
        role: 1,
        psk: DEFAULT_PSK,
        uplinkEnabled: true,
        positionPrecision: 32,
      },
    ],
    manualPsks: [],
    ...overrides,
  };
}

describe('truncateMeshtasticPositionI', () => {
  it('keeps full precision at 32 bits and centers in the cell otherwise', () => {
    expect(truncateMeshtasticPositionI(123456789, 32)).toBe(123456789);
    const coarse = truncateMeshtasticPositionI(397392000, 16);
    expect(Math.abs(coarse - 397392000)).toBeLessThan(2 ** 15 + 1);
    expect(coarse).not.toBe(397392000);
  });
});

describe('publishMeshtasticFeedPresence', () => {
  beforeEach(() => {
    vi.mocked(window.electronAPI.mqtt.publishNodeInfo).mockClear();
    vi.mocked(window.electronAPI.mqtt.publishPosition).mockClear();
  });

  it('publishes NodeInfo then Position to feeds only', async () => {
    await publishMeshtasticFeedPresence(input());
    expect(window.electronAPI.mqtt.publishNodeInfo).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 0xabcdef01,
        longName: 'Alice',
        channelName: 'LongFast',
        feedsOnly: true,
      }),
    );
    expect(window.electronAPI.mqtt.publishPosition).toHaveBeenCalledWith(
      expect.objectContaining({
        from: 0xabcdef01,
        latitudeI: Math.round(39.7392 * 1e7),
        feedsOnly: true,
      }),
    );
  });

  it('sends nothing when channel 0 does not uplink', async () => {
    const base = input();
    await publishMeshtasticFeedPresence({
      ...base,
      channelConfigs: [{ ...base.channelConfigs[0], uplinkEnabled: false }],
    });
    expect(window.electronAPI.mqtt.publishNodeInfo).not.toHaveBeenCalled();
  });

  it('skips Position when precision is 0 or the location is unknown', async () => {
    const base = input();
    await publishMeshtasticFeedPresence({
      ...base,
      channelConfigs: [{ ...base.channelConfigs[0], positionPrecision: 0 }],
    });
    expect(window.electronAPI.mqtt.publishNodeInfo).toHaveBeenCalledTimes(1);
    expect(window.electronAPI.mqtt.publishPosition).not.toHaveBeenCalled();

    await publishMeshtasticFeedPresence({
      ...base,
      self: { ...base.self, latitude: null, longitude: null },
    });
    expect(window.electronAPI.mqtt.publishPosition).not.toHaveBeenCalled();
  });

  it('truncates the position to the channel precision', async () => {
    const base = input();
    await publishMeshtasticFeedPresence({
      ...base,
      channelConfigs: [{ ...base.channelConfigs[0], positionPrecision: 16 }],
    });
    const call = vi.mocked(window.electronAPI.mqtt.publishPosition).mock.calls[0][0];
    expect(call.latitudeI).toBe(truncateMeshtasticPositionI(Math.round(39.7392 * 1e7), 16));
    expect(call.altitude).toBeUndefined();
  });

  it('ignores an unknown node number and swallows publish failures', async () => {
    await publishMeshtasticFeedPresence(input({ self: { ...input().self, nodeNum: 0 } }));
    expect(window.electronAPI.mqtt.publishNodeInfo).not.toHaveBeenCalled();
    vi.mocked(window.electronAPI.mqtt.publishNodeInfo).mockRejectedValueOnce(new Error('down'));
    await expect(publishMeshtasticFeedPresence(input())).resolves.toBeUndefined();
  });
});
