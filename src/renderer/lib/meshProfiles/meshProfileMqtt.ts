import { getMqttSettingsStorageKey } from '@/renderer/hooks/useProtocolMqttSettings';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { MESHCOM_MQTT_SETTINGS_KEY } from '@/renderer/lib/meshcomMqttSettingsStorage';
import {
  MESHCORE_MQTT_FEEDS_STORAGE_KEY,
  MESHCORE_MQTT_SETTINGS_STORAGE_KEY,
} from '@/renderer/lib/meshcoreMqttDefaults';
import { MESHCORE_MQTT_PRESET_STORAGE_KEY } from '@/renderer/lib/meshcoreMqttPresets';
import {
  MESHCORE_OBSERVER_CHANGED_EVENT,
  MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY,
  MESHCORE_OBSERVER_STORAGE_KEY,
} from '@/renderer/lib/meshcoreObserverFlags';
import { loadMeshtasticMqttFeeds } from '@/renderer/lib/meshtasticMqttFeeds';
import { MESHTASTIC_MQTT_FEEDS_STORAGE_KEY } from '@/renderer/lib/meshtasticMqttFeedStorageKey';
import { MESHTASTIC_MQTT_SETTINGS_KEY } from '@/renderer/lib/meshtasticMqttSettingsStorage';
import { tryAutoLaunchMqtt } from '@/renderer/lib/mqttAutoLaunch';
import { markMqttUserDisconnect } from '@/renderer/lib/mqttDisconnectIntent';
import { MQTT_PROFILES_STORAGE_KEY } from '@/renderer/lib/mqttProfiles';
import {
  getCachedSecureSecret,
  MESHCOM_MQTT_PROFILES_SECRET_KEY,
  MESHCOM_MQTT_SECRET_KEY,
  MESHCORE_MQTT_FEEDS_SECRET_KEY,
  MESHCORE_MQTT_SECRET_KEY,
  MESHTASTIC_MQTT_FEEDS_SECRET_KEY,
  MESHTASTIC_MQTT_SECRET_KEY,
  MQTT_PROFILES_SECRET_KEY,
  removeSecureSecret,
  setSecureSecret,
} from '@/renderer/lib/secureSecretStorage';
import { useMeshtasticMqttFeedStatusStore } from '@/renderer/stores/meshtasticMqttFeedStatusStore';
import type { MeshProfileId } from '@/shared/hobbyistGapsContracts';

/** Ask ConnectionPanel to flush debounced MQTT edits before a profile switch. */
export const MESH_PROFILE_MQTT_FLUSH_EVENT = 'mesh-client:mesh-profile-mqtt-flush';
/** Ask ConnectionPanel to reload MQTT React state after live storage was rebound. */
export const MESH_PROFILE_MQTT_REBOUND_EVENT = 'mesh-client:mesh-profile-mqtt-rebound';

const MESHCOM_MQTT_PROFILES_STORAGE_KEY = 'mesh-client:mqttProfiles:meshcom';

interface MqttLiveBundle {
  settingsKey: string;
  secretKey: string;
  profilesKey?: string;
  profilesSecretKey?: string;
  feedsKey?: string;
  feedsSecretKey?: string;
  presetKey?: string;
  observerKey?: string;
  observerOverflowKey?: string;
}

const MQTT_LIVE_BUNDLES: readonly MqttLiveBundle[] = [
  {
    settingsKey: MESHTASTIC_MQTT_SETTINGS_KEY,
    secretKey: MESHTASTIC_MQTT_SECRET_KEY,
    profilesKey: MQTT_PROFILES_STORAGE_KEY,
    profilesSecretKey: MQTT_PROFILES_SECRET_KEY,
    feedsKey: MESHTASTIC_MQTT_FEEDS_STORAGE_KEY,
    feedsSecretKey: MESHTASTIC_MQTT_FEEDS_SECRET_KEY,
  },
  {
    settingsKey: MESHCORE_MQTT_SETTINGS_STORAGE_KEY,
    secretKey: MESHCORE_MQTT_SECRET_KEY,
    feedsKey: MESHCORE_MQTT_FEEDS_STORAGE_KEY,
    feedsSecretKey: MESHCORE_MQTT_FEEDS_SECRET_KEY,
    presetKey: MESHCORE_MQTT_PRESET_STORAGE_KEY,
    observerKey: MESHCORE_OBSERVER_STORAGE_KEY,
    observerOverflowKey: MESHCORE_OBSERVER_OVERFLOW_STORAGE_KEY,
  },
  {
    settingsKey: MESHCOM_MQTT_SETTINGS_KEY,
    secretKey: MESHCOM_MQTT_SECRET_KEY,
    profilesKey: MESHCOM_MQTT_PROFILES_STORAGE_KEY,
    profilesSecretKey: MESHCOM_MQTT_PROFILES_SECRET_KEY,
  },
];

function assertKnownSettingsKey(settingsKey: string): void {
  // Guard against drift from getMqttSettingsStorageKey (same three live keys).
  if (
    settingsKey !== getMqttSettingsStorageKey('meshtastic') &&
    settingsKey !== getMqttSettingsStorageKey('meshcore') &&
    settingsKey !== getMqttSettingsStorageKey('meshcom')
  ) {
    throw new Error(`meshProfileMqtt: unexpected settings key ${settingsKey}`);
  }
}

export function meshProfileScopedLocalKey(liveKey: string, profileId: MeshProfileId): string {
  return `${liveKey}:meshProfile:${profileId}`;
}

export function meshProfileScopedSecretKey(
  liveSecretKey: string,
  profileId: MeshProfileId,
): string {
  return `${liveSecretKey}:meshProfile:${profileId}`;
}

async function copySecretToProfileScope(
  liveSecretKey: string,
  profileId: MeshProfileId,
): Promise<void> {
  const scoped = meshProfileScopedSecretKey(liveSecretKey, profileId);
  const value = getCachedSecureSecret(liveSecretKey);
  if (value == null || value.length === 0) {
    try {
      await removeSecureSecret(scoped);
    } catch (err: unknown) {
      // Already absent — ignore missing scoped tombstone during stash.
      console.debug('[meshProfileMqtt] clear scoped secret ' + errLikeToLogString(err));
    }
    return;
  }
  await setSecureSecret(scoped, value);
}

async function restoreSecretFromProfileScope(
  liveSecretKey: string,
  profileId: MeshProfileId,
): Promise<void> {
  const scoped = meshProfileScopedSecretKey(liveSecretKey, profileId);
  const value = getCachedSecureSecret(scoped);
  if (value == null || value.length === 0) {
    try {
      await removeSecureSecret(liveSecretKey);
    } catch (err: unknown) {
      console.debug('[meshProfileMqtt] clear live secret ' + errLikeToLogString(err));
    }
    return;
  }
  await setSecureSecret(liveSecretKey, value);
}

function copyLocalToProfileScope(liveKey: string, profileId: MeshProfileId): void {
  const scoped = meshProfileScopedLocalKey(liveKey, profileId);
  const raw = localStorage.getItem(liveKey);
  if (raw == null) localStorage.removeItem(scoped);
  else localStorage.setItem(scoped, raw);
}

function restoreLocalFromProfileScope(liveKey: string, profileId: MeshProfileId): void {
  const scoped = meshProfileScopedLocalKey(liveKey, profileId);
  const raw = localStorage.getItem(scoped);
  if (raw == null) localStorage.removeItem(liveKey);
  else localStorage.setItem(liveKey, raw);
}

/** Persist the active MQTT prefs/secrets under the given mesh profile id. */
export async function stashMqttForProfile(profileId: MeshProfileId): Promise<void> {
  for (const bundle of MQTT_LIVE_BUNDLES) {
    assertKnownSettingsKey(bundle.settingsKey);
    copyLocalToProfileScope(bundle.settingsKey, profileId);
    await copySecretToProfileScope(bundle.secretKey, profileId);
    if (bundle.profilesKey) copyLocalToProfileScope(bundle.profilesKey, profileId);
    if (bundle.profilesSecretKey) {
      await copySecretToProfileScope(bundle.profilesSecretKey, profileId);
    }
    if (bundle.feedsKey) copyLocalToProfileScope(bundle.feedsKey, profileId);
    if (bundle.feedsSecretKey) await copySecretToProfileScope(bundle.feedsSecretKey, profileId);
    if (bundle.presetKey) copyLocalToProfileScope(bundle.presetKey, profileId);
    if (bundle.observerKey) copyLocalToProfileScope(bundle.observerKey, profileId);
    if (bundle.observerOverflowKey) {
      copyLocalToProfileScope(bundle.observerOverflowKey, profileId);
    }
  }
}

/**
 * Load profile-scoped MQTT prefs/secrets into the live keys.
 * Missing stash clears live keys so profile A's broker does not leak into B.
 */
export async function restoreMqttForProfile(profileId: MeshProfileId): Promise<void> {
  for (const bundle of MQTT_LIVE_BUNDLES) {
    assertKnownSettingsKey(bundle.settingsKey);
    restoreLocalFromProfileScope(bundle.settingsKey, profileId);
    await restoreSecretFromProfileScope(bundle.secretKey, profileId);
    if (bundle.profilesKey) restoreLocalFromProfileScope(bundle.profilesKey, profileId);
    if (bundle.profilesSecretKey) {
      await restoreSecretFromProfileScope(bundle.profilesSecretKey, profileId);
    }
    if (bundle.feedsKey) restoreLocalFromProfileScope(bundle.feedsKey, profileId);
    if (bundle.feedsSecretKey) {
      await restoreSecretFromProfileScope(bundle.feedsSecretKey, profileId);
    }
    if (bundle.observerKey) restoreLocalFromProfileScope(bundle.observerKey, profileId);
    if (bundle.observerOverflowKey) {
      restoreLocalFromProfileScope(bundle.observerOverflowKey, profileId);
    }
    if (bundle.presetKey) {
      const scoped = meshProfileScopedLocalKey(bundle.presetKey, profileId);
      const raw = localStorage.getItem(scoped);
      // No prior preset for this profile → force custom so LetsMesh default does not reappear.
      if (raw == null) localStorage.setItem(bundle.presetKey, 'custom');
      else localStorage.setItem(bundle.presetKey, raw);
    }
  }
}

async function disconnectAllMqttForProfileSwitch(): Promise<void> {
  markMqttUserDisconnect();
  // A Meshtastic-only disconnect leaves publish-only feeds running, so close each by id. The
  // outgoing profile's feeds are still the live ones here (restore happens afterwards).
  const feedIds = new Set([
    ...loadMeshtasticMqttFeeds().map((feed) => feed.id),
    ...Object.keys(useMeshtasticMqttFeedStatusStore.getState().statuses),
  ]);
  await Promise.allSettled([
    ...[...feedIds].map((id) => window.electronAPI.mqtt.disconnect('meshtastic', id)),
    window.electronAPI.mqtt.disconnect('meshtastic'),
    window.electronAPI.mqtt.disconnect('meshcore'),
    window.electronAPI.mqtt.disconnect('meshcom'),
  ]);
}

function dispatchMqttUiEvent(name: string): void {
  window.dispatchEvent(new Event(name));
}

/** Flush ConnectionPanel debounced MQTT writes, then wait a tick for handlers. */
async function flushMeshProfileMqttUi(): Promise<void> {
  dispatchMqttUiEvent(MESH_PROFILE_MQTT_FLUSH_EVENT);
  await Promise.resolve();
  await new Promise<void>((resolve) => {
    window.setTimeout(() => {
      resolve();
    }, 0);
  });
}

function notifyMeshProfileMqttRebound(): void {
  dispatchMqttUiEvent(MESH_PROFILE_MQTT_REBOUND_EVENT);
  dispatchMqttUiEvent(MESHCORE_OBSERVER_CHANGED_EVENT);
}

/**
 * Stash/disconnect/restore MQTT prefs for a profile switch without reconnecting.
 * Call {@link launchMqttAfterMeshProfileSwitch} after the target profile's runtime
 * identity refs are rebound so ingest does not write under the previous identity.
 */
export async function prepareMqttForMeshProfileSwitch(
  fromProfileId: MeshProfileId | null,
  toProfileId: MeshProfileId,
): Promise<void> {
  await flushMeshProfileMqttUi();
  if (fromProfileId) {
    try {
      await stashMqttForProfile(fromProfileId);
    } catch (err: unknown) {
      console.warn('mcL1542 [meshProfiles] MQTT stash failed ' + errLikeToLogString(err));
      throw err;
    }
  }
  try {
    await disconnectAllMqttForProfileSwitch();
  } catch (err: unknown) {
    console.warn(
      'mcL1543 [meshProfiles] MQTT disconnect before switch failed ' + errLikeToLogString(err),
    );
  }
  try {
    await restoreMqttForProfile(toProfileId);
  } catch (err: unknown) {
    console.warn('mcL1544 [meshProfiles] MQTT restore failed ' + errLikeToLogString(err));
    throw err;
  }
  notifyMeshProfileMqttRebound();
}

/** Auto-launch MQTT for all protocols after identity rebind on profile switch. */
export async function launchMqttAfterMeshProfileSwitch(): Promise<void> {
  await Promise.allSettled([
    tryAutoLaunchMqtt('meshtastic'),
    tryAutoLaunchMqtt('meshcore'),
    tryAutoLaunchMqtt('meshcom'),
  ]);
}
