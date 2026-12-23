// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MESHCORE_MQTT_FEEDS_STORAGE_KEY,
  MESHCORE_MQTT_SETTINGS_STORAGE_KEY,
} from '@/renderer/lib/meshcoreMqttDefaults';
import {
  MESHCORE_OBSERVER_CHANGED_EVENT,
  MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY,
  MESHCORE_OBSERVER_STORAGE_KEY,
} from '@/renderer/lib/meshcoreObserverFlags';
import {
  loadMeshcoreObserverSettings,
  MESHCORE_OBSERVER_ANALYZERS,
  saveMeshcoreObserverSettings,
} from '@/renderer/lib/meshcoreObserverSettings';
import { setMeshProfileState } from '@/renderer/lib/meshProfiles/meshProfileStore';
import {
  MESHTASTIC_MQTT_FEEDS_SECRET_KEY,
  MESHTASTIC_MQTT_FEEDS_STORAGE_KEY,
} from '@/renderer/lib/meshtasticMqttFeeds';
import { MESHTASTIC_MQTT_SETTINGS_KEY } from '@/renderer/lib/meshtasticMqttSettingsStorage';
import {
  getCachedSecureSecret,
  MESHCORE_MQTT_SECRET_KEY,
  MESHTASTIC_MQTT_SECRET_KEY,
  resetSecureSecretCacheForTests,
  setSecureSecret,
} from '@/renderer/lib/secureSecretStorage';
import { useMeshtasticMqttFeedStatusStore } from '@/renderer/stores/meshtasticMqttFeedStatusStore';

import {
  meshProfileScopedLocalKey,
  meshProfileScopedSecretKey,
  prepareMqttForMeshProfileSwitch,
  restoreMqttForProfile,
  stashMqttForProfile,
} from './meshProfileMqtt';

describe('meshProfileMqtt', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSecureSecretCacheForTests();
    vi.mocked(window.electronAPI.secureSecrets.set).mockResolvedValue({
      available: true,
      persistent: true,
      verified: true,
    });
    vi.mocked(window.electronAPI.secureSecrets.remove).mockResolvedValue(undefined);
    vi.mocked(window.electronAPI.secureSecrets.get).mockResolvedValue(null);
    vi.mocked(window.electronAPI.secureSecrets.list).mockResolvedValue([]);
    vi.mocked(window.electronAPI.secureSecrets.getAll).mockResolvedValue({});
  });

  it('uses the live Meshtastic key (not :meshtastic) and includes MeshCore', async () => {
    localStorage.setItem(MESHTASTIC_MQTT_SETTINGS_KEY, JSON.stringify({ server: 'a.example' }));
    localStorage.setItem(
      MESHCORE_MQTT_SETTINGS_STORAGE_KEY,
      JSON.stringify({ server: 'mc.example', autoLaunch: true }),
    );
    await setSecureSecret(MESHTASTIC_MQTT_SECRET_KEY, JSON.stringify({ password: 'mt-secret' }));
    await setSecureSecret(MESHCORE_MQTT_SECRET_KEY, JSON.stringify({ password: 'mc-secret' }));

    await stashMqttForProfile('home');

    expect(
      localStorage.getItem(meshProfileScopedLocalKey(MESHTASTIC_MQTT_SETTINGS_KEY, 'home')),
    ).toContain('a.example');
    expect(
      localStorage.getItem(meshProfileScopedLocalKey(MESHCORE_MQTT_SETTINGS_STORAGE_KEY, 'home')),
    ).toContain('mc.example');
    expect(
      getCachedSecureSecret(meshProfileScopedSecretKey(MESHTASTIC_MQTT_SECRET_KEY, 'home')),
    ).toContain('mt-secret');
    expect(
      getCachedSecureSecret(meshProfileScopedSecretKey(MESHCORE_MQTT_SECRET_KEY, 'home')),
    ).toContain('mc-secret');
  });

  it('clears live MQTT when the target profile has no stash (no A→B leak)', async () => {
    localStorage.setItem(MESHTASTIC_MQTT_SETTINGS_KEY, JSON.stringify({ server: 'profile-a' }));
    localStorage.setItem(
      MESHCORE_MQTT_SETTINGS_STORAGE_KEY,
      JSON.stringify({ server: 'mc-a', autoLaunch: true }),
    );
    localStorage.setItem(
      MESHCORE_MQTT_FEEDS_STORAGE_KEY,
      JSON.stringify({ version: 1, feeds: [] }),
    );
    await setSecureSecret(MESHTASTIC_MQTT_SECRET_KEY, JSON.stringify({ password: 'a-pass' }));
    await stashMqttForProfile('home');

    // Switch toward an unused travel profile: live keys must not keep home's broker.
    await restoreMqttForProfile('travel-uuid-1');

    expect(localStorage.getItem(MESHTASTIC_MQTT_SETTINGS_KEY)).toBeNull();
    expect(localStorage.getItem(MESHCORE_MQTT_SETTINGS_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem(MESHCORE_MQTT_FEEDS_STORAGE_KEY)).toBeNull();
    expect(getCachedSecureSecret(MESHTASTIC_MQTT_SECRET_KEY)).toBeNull();
  });

  it('restores a previously stashed profile including secrets', async () => {
    localStorage.setItem(MESHTASTIC_MQTT_SETTINGS_KEY, JSON.stringify({ server: 'home-broker' }));
    await setSecureSecret(MESHTASTIC_MQTT_SECRET_KEY, JSON.stringify({ password: 'home-pass' }));
    await stashMqttForProfile('home');

    localStorage.setItem(MESHTASTIC_MQTT_SETTINGS_KEY, JSON.stringify({ server: 'travel-broker' }));
    await setSecureSecret(MESHTASTIC_MQTT_SECRET_KEY, JSON.stringify({ password: 'travel-pass' }));
    await stashMqttForProfile('travel-uuid-1');

    await restoreMqttForProfile('home');
    expect(localStorage.getItem(MESHTASTIC_MQTT_SETTINGS_KEY)).toContain('home-broker');
    expect(getCachedSecureSecret(MESHTASTIC_MQTT_SECRET_KEY)).toContain('home-pass');
  });

  it('stashes and restores Meshtastic uplink feeds (metadata and passwords) per profile', async () => {
    localStorage.setItem(
      MESHTASTIC_MQTT_FEEDS_STORAGE_KEY,
      JSON.stringify({ version: 1, feeds: [{ id: 'feed-a' }] }),
    );
    await setSecureSecret(
      MESHTASTIC_MQTT_FEEDS_SECRET_KEY,
      JSON.stringify({ 'feed-a': { password: 'uplink' } }),
    );
    await stashMqttForProfile('home');
    expect(
      localStorage.getItem(meshProfileScopedLocalKey(MESHTASTIC_MQTT_FEEDS_STORAGE_KEY, 'home')),
    ).toContain('feed-a');
    expect(
      getCachedSecureSecret(meshProfileScopedSecretKey(MESHTASTIC_MQTT_FEEDS_SECRET_KEY, 'home')),
    ).toContain('uplink');

    await restoreMqttForProfile('travel-uuid-1');
    expect(localStorage.getItem(MESHTASTIC_MQTT_FEEDS_STORAGE_KEY)).toBeNull();
    expect(getCachedSecureSecret(MESHTASTIC_MQTT_FEEDS_SECRET_KEY)).toBeNull();
  });

  it('keeps the MeshCore observer per profile, off for a profile that never set it', async () => {
    setMeshProfileState({ activeProfileId: 'home' });
    const chosen = {
      enabled: true,
      topicPrefix: 'meshcore/DEN',
      analyzers: MESHCORE_OBSERVER_ANALYZERS.slice(0, 5).map(({ id }) => id),
    };
    saveMeshcoreObserverSettings(chosen);
    const on = localStorage.getItem(MESHCORE_OBSERVER_STORAGE_KEY);
    const overflow = localStorage.getItem(MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY);
    const heard = vi.fn();
    window.addEventListener(MESHCORE_OBSERVER_CHANGED_EVENT, heard);

    await prepareMqttForMeshProfileSwitch('home', 'travel-uuid-1');
    expect(localStorage.getItem(MESHCORE_OBSERVER_STORAGE_KEY)).toBeNull();
    // Overflow is a profile-keyed map that stays put; switching does not copy it.
    expect(localStorage.getItem(MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY)).toBe(overflow);
    expect(loadMeshcoreObserverSettings()).toEqual({
      enabled: false,
      topicPrefix: '',
      analyzers: [],
    });
    expect(heard).toHaveBeenCalledTimes(1);

    await prepareMqttForMeshProfileSwitch('travel-uuid-1', 'home');
    expect(localStorage.getItem(MESHCORE_OBSERVER_STORAGE_KEY)).toBe(on);
    expect(localStorage.getItem(MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY)).toBe(overflow);
    expect(loadMeshcoreObserverSettings()).toEqual(chosen);
    window.removeEventListener(MESHCORE_OBSERVER_CHANGED_EVENT, heard);
    setMeshProfileState({ activeProfileId: null });
  });

  it('closes every Meshtastic uplink feed before a profile switch', async () => {
    localStorage.setItem(
      MESHTASTIC_MQTT_FEEDS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        feeds: [
          {
            id: 'feed-a',
            name: 'A',
            preset: 'liam',
            enabled: true,
            publishJsonMirror: false,
            settings: {
              server: 'mqtt.meshtastic.liamcottle.net',
              port: 1883,
              topicPrefix: 'msh/US/',
            },
          },
        ],
      }),
    );
    useMeshtasticMqttFeedStatusStore.getState().setStatus('feed-b', 'connected');
    const disconnect = vi.mocked(window.electronAPI.mqtt.disconnect);
    disconnect.mockReset().mockResolvedValue(undefined);

    await prepareMqttForMeshProfileSwitch(null, 'travel-uuid-1');

    expect(disconnect).toHaveBeenCalledWith('meshtastic', 'feed-a');
    expect(disconnect).toHaveBeenCalledWith('meshtastic', 'feed-b');
    useMeshtasticMqttFeedStatusStore.getState().reset();
  });
});
