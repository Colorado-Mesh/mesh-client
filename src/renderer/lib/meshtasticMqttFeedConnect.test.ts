import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildMeshtasticMqttFeedConnectSettings,
  connectEnabledMeshtasticMqttFeeds,
  connectMeshtasticMqttFeed,
  disconnectMeshtasticMqttFeed,
} from './meshtasticMqttFeedConnect';
import { getMeshtasticMqttFeedPreset } from './meshtasticMqttFeedPresets';
import {
  createMeshtasticMqttFeed,
  flushMeshtasticMqttFeedsSave,
  loadMeshtasticMqttFeeds,
  type MeshtasticMqttFeed,
  persistMeshtasticMqttFeeds,
} from './meshtasticMqttFeeds';
import { resetSecureSecretCacheForTests } from './secureSecretStorage';
import { withMockedConsoleWarn } from './vitestConsoleMock';

function feed(id: string, enabled = true): MeshtasticMqttFeed {
  const liam = getMeshtasticMqttFeedPreset('liam');
  const f = createMeshtasticMqttFeed({
    name: id,
    preset: 'liam',
    settings: liam.settings,
    publishJsonMirror: true,
    id,
  });
  if (!f) throw new Error('feed not created');
  return { ...f, enabled };
}

describe('meshtasticMqttFeedConnect', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSecureSecretCacheForTests();
    vi.mocked(window.electronAPI.mqtt.connect).mockReset().mockResolvedValue(undefined);
    vi.mocked(window.electronAPI.mqtt.disconnect).mockReset().mockResolvedValue(undefined);
  });

  it('builds feed wire settings with role, id, and the mirror flag', () => {
    expect(buildMeshtasticMqttFeedConnectSettings(feed('feed-a'))).toMatchObject({
      server: 'mqtt.meshtastic.liamcottle.net',
      port: 1883,
      username: 'uplink',
      password: 'uplink',
      tlsEnabled: false,
      mqttTransportProtocol: 'meshtastic',
      connectionId: 'feed-a',
      role: 'feed',
      publishJsonMirror: true,
      autoLaunch: false,
    });
  });

  it('refuses the primary connection id', () => {
    expect(() => buildMeshtasticMqttFeedConnectSettings(feed('primary'))).toThrow(/primary/);
  });

  it('skips a connect when the feed is no longer current', async () => {
    await expect(
      connectMeshtasticMqttFeed(feed('feed-a'), { isStillCurrent: () => false }),
    ).resolves.toBe(false);
    expect(window.electronAPI.mqtt.connect).not.toHaveBeenCalled();
  });

  it('disconnects one feed by id for the meshtastic protocol', async () => {
    await disconnectMeshtasticMqttFeed('feed-a');
    expect(window.electronAPI.mqtt.disconnect).toHaveBeenCalledWith('meshtastic', 'feed-a');
  });

  it('collects failures without blocking the other feeds and skips disabled ones', async () => {
    const feeds = [feed('a'), feed('b'), feed('c', false)];
    void persistMeshtasticMqttFeeds(feeds);
    await flushMeshtasticMqttFeedsSave();
    vi.mocked(window.electronAPI.mqtt.connect)
      .mockRejectedValueOnce(new Error('bad broker'))
      .mockResolvedValue(undefined);

    let out: Awaited<ReturnType<typeof connectEnabledMeshtasticMqttFeeds>> | undefined;
    await withMockedConsoleWarn(async () => {
      out = await connectEnabledMeshtasticMqttFeeds(loadMeshtasticMqttFeeds());
    });

    expect(out?.failures).toEqual([{ feedId: 'a', message: 'bad broker' }]);
    expect(out?.connected).toBe(1);
    expect(window.electronAPI.mqtt.connect).toHaveBeenCalledTimes(2);
  });
});
