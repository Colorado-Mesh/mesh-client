import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MAX_MESHTASTIC_MQTT_ENABLED_FEEDS,
  MAX_MESHTASTIC_MQTT_FEEDS,
} from '@/shared/meshtasticMqttConnections';

import {
  getMeshtasticMqttFeedPreset,
  inferMeshtasticMqttFeedPreset,
} from './meshtasticMqttFeedPresets';
import {
  canEnableMeshtasticMqttFeed,
  createMeshtasticMqttFeed,
  deleteMeshtasticMqttFeed,
  flushMeshtasticMqttFeedsSave,
  loadMeshtasticMqttFeeds,
  MESHTASTIC_MQTT_FEEDS_SECRET_KEY,
  MESHTASTIC_MQTT_FEEDS_STORAGE_KEY,
  meshtasticFeedDuplicatesPrimary,
  meshtasticFeedOverrideWarning,
  type MeshtasticMqttFeed,
  persistMeshtasticMqttFeeds,
  updateMeshtasticMqttFeed,
} from './meshtasticMqttFeeds';
import { getCachedSecureSecret, resetSecureSecretCacheForTests } from './secureSecretStorage';
import { withMockedConsoleWarn } from './vitestConsoleMock';

function makeLiamFeed(id?: string): MeshtasticMqttFeed {
  const preset = getMeshtasticMqttFeedPreset('liam');
  const feed = createMeshtasticMqttFeed({
    name: "Liam's map",
    preset: 'liam',
    settings: preset.settings,
    publishJsonMirror: preset.publishJsonMirror,
    id,
  });
  if (!feed) throw new Error('feed not created');
  return feed;
}

describe('meshtasticMqttFeedPresets', () => {
  it("matches Liam's server settings (plaintext :1883, uplink/uplink, no JSON mirror)", () => {
    const liam = getMeshtasticMqttFeedPreset('liam');
    expect(liam.settings).toMatchObject({
      server: 'mqtt.meshtastic.liamcottle.net',
      port: 1883,
      username: 'uplink',
      password: 'uplink',
      tlsEnabled: false,
    });
    expect(liam.publishJsonMirror).toBe(false);
  });

  it('never enables the JSON mirror by default', () => {
    for (const id of ['liam', 'official', 'custom'] as const) {
      expect(getMeshtasticMqttFeedPreset(id).publishJsonMirror).toBe(false);
    }
  });

  it('infers the liam preset from the host', () => {
    expect(inferMeshtasticMqttFeedPreset({ server: 'MQTT.meshtastic.liamcottle.net ' })).toBe(
      'liam',
    );
    expect(inferMeshtasticMqttFeedPreset({ server: 'broker.example' })).toBe('custom');
  });
});

describe('meshtasticMqttFeeds', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSecureSecretCacheForTests();
    vi.mocked(window.electronAPI.secureSecrets.set).mockClear();
  });

  it('round-trips feeds without leaking the password into localStorage', async () => {
    void persistMeshtasticMqttFeeds([makeLiamFeed('feed-a')]);
    await flushMeshtasticMqttFeedsSave();

    const raw = localStorage.getItem(MESHTASTIC_MQTT_FEEDS_STORAGE_KEY) ?? '';
    expect(raw).not.toContain('"password"');
    expect(getCachedSecureSecret(MESHTASTIC_MQTT_FEEDS_SECRET_KEY)).toContain('uplink');

    const loaded = loadMeshtasticMqttFeeds();
    expect(loaded).toHaveLength(1);
    expect(loaded[0].settings.password).toBe('uplink');
    expect(loaded[0].publishJsonMirror).toBe(false);
    expect(loaded[0].enabled).toBe(false);
  });

  it('strips channelPsks from stored metadata', async () => {
    const feed = makeLiamFeed('feed-a');
    feed.settings = { ...feed.settings, channelPsks: ['AQ=='] };
    void persistMeshtasticMqttFeeds([feed]);
    await flushMeshtasticMqttFeedsSave();
    expect(localStorage.getItem(MESHTASTIC_MQTT_FEEDS_STORAGE_KEY)).not.toContain('channelPsks');
  });

  it('drops invalid rows, duplicate ids, and anything over the saved cap', () => {
    const good = makeLiamFeed('dup');
    const rows = [
      { ...good, settings: { ...good.settings, password: undefined } },
      { ...good },
      { ...good, id: '' },
      { ...good, id: 'bad-preset', preset: 'nope' },
      ...Array.from({ length: MAX_MESHTASTIC_MQTT_FEEDS + 2 }, (_, i) => ({
        ...good,
        id: `f${i}`,
      })),
    ];
    localStorage.setItem(
      MESHTASTIC_MQTT_FEEDS_STORAGE_KEY,
      JSON.stringify({ version: 1, feeds: rows }),
    );
    const loaded = loadMeshtasticMqttFeeds();
    expect(loaded.length).toBe(MAX_MESHTASTIC_MQTT_FEEDS);
    expect(new Set(loaded.map((f) => f.id)).size).toBe(loaded.length);
    expect(loaded.every((f) => f.id !== '' && f.preset !== ('nope' as never))).toBe(true);
  });

  it('returns an empty list on corrupt storage', async () => {
    localStorage.setItem(MESHTASTIC_MQTT_FEEDS_STORAGE_KEY, '{not json');
    await withMockedConsoleWarn(() => {
      expect(loadMeshtasticMqttFeeds()).toEqual([]);
    });
  });

  it('rolls back both halves when the credential write fails', async () => {
    void persistMeshtasticMqttFeeds([makeLiamFeed('feed-a')]);
    await flushMeshtasticMqttFeedsSave();
    const before = localStorage.getItem(MESHTASTIC_MQTT_FEEDS_STORAGE_KEY);

    vi.mocked(window.electronAPI.secureSecrets.set).mockRejectedValueOnce(new Error('disk full'));
    const next = [makeLiamFeed('feed-a'), makeLiamFeed('feed-b')];
    await expect(persistMeshtasticMqttFeeds(next)).rejects.toThrow(/disk full/);
    expect(localStorage.getItem(MESHTASTIC_MQTT_FEEDS_STORAGE_KEY)).toBe(before);
    expect(loadMeshtasticMqttFeeds().map((f) => f.id)).toEqual(['feed-a']);
  });

  it('caps enabled feeds', () => {
    const feeds = Array.from({ length: MAX_MESHTASTIC_MQTT_ENABLED_FEEDS }, (_, i) => ({
      ...makeLiamFeed(`f${i}`),
      enabled: true,
    }));
    expect(canEnableMeshtasticMqttFeed(feeds.slice(0, -1))).toBe(true);
    expect(canEnableMeshtasticMqttFeed(feeds)).toBe(false);
  });

  it('rejects blank names and trims on create; keeps raw input on update', () => {
    expect(
      createMeshtasticMqttFeed({
        name: '   ',
        preset: 'custom',
        settings: getMeshtasticMqttFeedPreset('custom').settings,
      }),
    ).toBeNull();
    const feed = makeLiamFeed('a');
    const updated = updateMeshtasticMqttFeed([feed], 'a', { name: 'New name ' });
    expect(updated[0].name).toBe('New name ');
    expect(deleteMeshtasticMqttFeed(updated, 'a')).toEqual([]);
  });

  it('forces autoLaunch off for feeds (enabled is the auto-connect switch)', () => {
    const feed = createMeshtasticMqttFeed({
      name: 'x',
      preset: 'liam',
      settings: { ...getMeshtasticMqttFeedPreset('liam').settings, autoLaunch: true },
    });
    expect(feed?.settings.autoLaunch).toBe(false);
  });

  it('warns when two enabled feeds share a broker and when a feed duplicates the primary', () => {
    const a = { ...makeLiamFeed('a'), enabled: true };
    const b = { ...makeLiamFeed('b'), enabled: true };
    expect(meshtasticFeedOverrideWarning([a, b], b)).toBe(true);
    expect(
      meshtasticFeedOverrideWarning([a, { ...b, enabled: false }], { ...b, enabled: false }),
    ).toBe(false);
    expect(
      meshtasticFeedDuplicatesPrimary({ server: 'mqtt.meshtastic.liamcottle.net', port: 1883 }, a),
    ).toBe(true);
    expect(meshtasticFeedDuplicatesPrimary({ server: 'mqtt.meshtastic.org', port: 1883 }, a)).toBe(
      false,
    );
  });
});
