import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import {
  MESHCOM_MQTT_SETTINGS_KEY,
  readMeshcomMqttSettingsFromStorage,
} from '@/renderer/lib/meshcomMqttSettingsStorage';
import { readMeshcoreMqttSettingsFromStorage } from '@/renderer/lib/meshcoreMqttSettingsStorage';
import {
  MESHTASTIC_MQTT_SETTINGS_KEY,
  readMeshtasticMqttSettingsFromStorage,
} from '@/renderer/lib/meshtasticMqttSettingsStorage';
import { MQTT_PREFERENCE_FIELDS, type MqttPreferences } from '@/renderer/lib/mqttSettingsStorage';
import {
  getCachedSecureSecret,
  isProtectedSecureSecretUnavailable,
  MESHCOM_MQTT_SECRET_KEY,
  MESHCORE_MQTT_SECRET_KEY,
  MESHTASTIC_MQTT_SECRET_KEY,
  setSecureSecret,
} from '@/renderer/lib/secureSecretStorage';
import type { MeshProtocol, MQTTSettings } from '@/renderer/lib/types';
import { withoutRendererPreferenceSecrets } from '@/shared/rendererPreferences';

const MESHCORE_MQTT_SETTINGS_KEY = 'mesh-client:mqttSettings:meshcore';
const pendingMqttSecretWrites = new Map<string, Promise<boolean>>();
/** Secret keys whose most recent secure write rejected (must not trust optimistic cache on retry). */
const failedMqttSecretKeys = new Set<string>();

function mqttSecretKeyForStorageKey(key: string): string {
  if (key === MESHCORE_MQTT_SETTINGS_KEY) return MESHCORE_MQTT_SECRET_KEY;
  if (key === MESHCOM_MQTT_SETTINGS_KEY) return MESHCOM_MQTT_SECRET_KEY;
  return MESHTASTIC_MQTT_SECRET_KEY;
}

function protocolForMqttSecretKey(secretKey: string): MeshProtocol {
  if (secretKey === MESHCORE_MQTT_SECRET_KEY) return 'meshcore';
  if (secretKey === MESHCOM_MQTT_SECRET_KEY) return 'meshcom';
  return 'meshtastic';
}

export function getMqttSettingsStorageKey(protocol: MeshProtocol): string {
  if (protocol === 'meshcore') return MESHCORE_MQTT_SETTINGS_KEY;
  if (protocol === 'meshcom') return MESHCOM_MQTT_SETTINGS_KEY;
  return MESHTASTIC_MQTT_SETTINGS_KEY;
}

export function loadProtocolMqttSettings(protocol: MeshProtocol): MQTTSettings {
  if (protocol === 'meshcore') return readMeshcoreMqttSettingsFromStorage();
  if (protocol === 'meshcom') return readMeshcomMqttSettingsFromStorage();
  return readMeshtasticMqttSettingsFromStorage();
}

/** Broker preferences only; credentials are persisted separately in secure storage. */
function mqttPreferencesForStorage(settings: MQTTSettings): MqttPreferences {
  const preferences: Partial<MqttPreferences> = {};
  for (const field of MQTT_PREFERENCE_FIELDS) {
    const value = settings[field];
    if (value !== undefined) {
      (preferences as Record<string, unknown>)[field] = value;
    }
  }
  return preferences as MqttPreferences;
}

function persistMqttSettingsInternal(
  key: string,
  settings: MQTTSettings,
  shouldCommit?: () => boolean,
): Promise<boolean> {
  if (shouldCommit && !shouldCommit()) return Promise.resolve(false);
  const secretKey = mqttSecretKeyForStorageKey(key);
  const { password, channelPsks } = settings;
  const preferences = mqttPreferencesForStorage(settings);
  const serializedPreferences = JSON.stringify(withoutRendererPreferenceSecrets(preferences));
  const serialized = JSON.stringify({ password, channelPsks });
  if (isProtectedSecureSecretUnavailable(secretKey)) {
    const loaded = loadProtocolMqttSettings(protocolForMqttSecretKey(secretKey));
    if (
      password === loaded.password &&
      JSON.stringify(channelPsks) === JSON.stringify(loaded.channelPsks)
    ) {
      // Changing broker preferences must not replace an unreadable protected
      // credential with a default plaintext copy during a keyring outage.
      localStorage.setItem(key, serializedPreferences);
      return Promise.resolve(true);
    }
  }
  // Broker preferences are intentionally durable without a keyring. Passwords and
  // channel keys use OS encryption when available and the documented local
  // compatibility copy during keyring outages.
  const persistPreferences = () => {
    localStorage.setItem(key, serializedPreferences);
  };
  const previous = pendingMqttSecretWrites.get(secretKey);
  if (
    !previous &&
    !failedMqttSecretKeys.has(secretKey) &&
    getCachedSecureSecret(secretKey) === serialized
  ) {
    persistPreferences();
    return Promise.resolve(true);
  }
  const writeSecret = async (): Promise<boolean> => {
    if (shouldCommit && !shouldCommit()) return false;
    if (failedMqttSecretKeys.has(secretKey) || getCachedSecureSecret(secretKey) !== serialized) {
      try {
        await setSecureSecret(secretKey, serialized);
        failedMqttSecretKeys.delete(secretKey);
      } catch (error: unknown) {
        failedMqttSecretKeys.add(secretKey);
        throw error;
      }
    }
    if (shouldCommit && !shouldCommit()) return false;
    persistPreferences();
    return true;
  };
  const operation = previous ? previous.catch(() => undefined).then(writeSecret) : writeSecret();
  const tracked = operation
    .catch((error: unknown) => {
      console.warn(
        'mcL0761 [useProtocolMqttSettings] secure persist failed ' + errLikeToLogString(error),
      );
      return false;
    })
    .finally(() => {
      if (pendingMqttSecretWrites.get(secretKey) === tracked) {
        pendingMqttSecretWrites.delete(secretKey);
      }
    });
  pendingMqttSecretWrites.set(secretKey, tracked);
  return tracked;
}

export function persistMqttSettingsIfChanged(key: string, settings: MQTTSettings): void {
  void persistMqttSettingsInternal(key, settings);
}

export function flushPendingMqttSave(
  timerRef: { current: ReturnType<typeof setTimeout> | null },
  key: string,
  settings: MQTTSettings,
): void {
  if (timerRef.current) {
    clearTimeout(timerRef.current);
    timerRef.current = null;
  }
  persistMqttSettingsIfChanged(key, settings);
}

/** Flush any queued debounce save and resolve whether credential + preference persistence succeeded. */
export async function flushPendingMqttSaveAsync(
  timerRef: { current: ReturnType<typeof setTimeout> | null },
  key: string,
  settings: MQTTSettings,
  shouldCommit?: () => boolean,
): Promise<boolean> {
  if (timerRef.current) {
    clearTimeout(timerRef.current);
    timerRef.current = null;
  }
  try {
    return await persistMqttSettingsInternal(key, settings, shouldCommit);
  } catch (error: unknown) {
    console.debug(
      '[useProtocolMqttSettings] preference persist failed ' + errLikeToLogString(error),
    );
    return false;
  }
}

/** Shared MQTT settings load/persist for ConnectionPanel (Meshtastic + MeshCore + MeshCom). */
