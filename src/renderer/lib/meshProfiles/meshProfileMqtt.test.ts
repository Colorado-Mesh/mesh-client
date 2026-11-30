// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MESHCORE_MQTT_FEEDS_STORAGE_KEY,
  MESHCORE_MQTT_SETTINGS_STORAGE_KEY,
} from '@/renderer/lib/meshcoreMqttDefaults';
import { MESHTASTIC_MQTT_SETTINGS_KEY } from '@/renderer/lib/meshtasticMqttSettingsStorage';
import {
  getCachedSecureSecret,
  MESHCORE_MQTT_SECRET_KEY,
  MESHTASTIC_MQTT_SECRET_KEY,
  resetSecureSecretCacheForTests,
  setSecureSecret,
} from '@/renderer/lib/secureSecretStorage';

import {
  meshProfileScopedLocalKey,
  meshProfileScopedSecretKey,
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
});
