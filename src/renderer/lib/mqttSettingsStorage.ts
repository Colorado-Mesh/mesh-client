import {
  clampMqttMaxRetries,
  MQTT_DEFAULT_RECONNECT_ATTEMPTS,
} from '@/shared/meshtasticMqttReconnect';
import { withoutRendererPreferenceSecrets } from '@/shared/rendererPreferences';

import { getCachedSecureSecret } from './secureSecretStorage';
import type { MQTTSettings } from './types';

export type MqttPreferences = Omit<MQTTSettings, 'password' | 'channelPsks'>;

/** Public broker preferences safe to keep in localStorage; credentials are stored separately. */
export const MQTT_PREFERENCE_FIELDS = [
  'server',
  'port',
  'username',
  'topicPrefix',
  'autoLaunch',
  'maxRetries',
  'tlsInsecure',
  'tlsEnabled',
  'mqttTransportProtocol',
  'useWebSocket',
  'keepalive',
  'meshcorePacketLoggerEnabled',
  'tokenExpiresAt',
  'wsPath',
  'clientId',
] as const satisfies readonly (keyof MQTTSettings)[];

function pickMqttPreferences(source: Partial<MQTTSettings>): Partial<MqttPreferences> {
  const preferences: Partial<MqttPreferences> = {};
  for (const field of MQTT_PREFERENCE_FIELDS) {
    const value = source[field];
    if (value !== undefined) {
      (preferences as Record<string, unknown>)[field] = value;
    }
  }
  return preferences;
}

/** Merge persisted MQTT JSON with defaults and clamp maxRetries. */
export function readMqttSettingsFromStorage(
  storageKey: string,
  defaults: MQTTSettings,
  secretKey?: string,
): MQTTSettings {
  try {
    const raw = localStorage.getItem(storageKey);
    const parsed = raw ? (JSON.parse(raw) as Partial<MQTTSettings>) : {};
    let secureSettings: Partial<MQTTSettings> = {};
    if (secretKey) {
      const secureRaw = getCachedSecureSecret(secretKey);
      if (secureRaw) {
        try {
          secureSettings = JSON.parse(secureRaw) as Partial<MQTTSettings>;
        } catch (e: unknown) {
          console.debug('[renderer/lib/mqttSettingsStorage] catch:', e);
        }
      }
    }
    // Older secure rows contain the entire settings object. Sanitize and project
    // only public broker preferences from them; credentials stay field-separated.
    const preferences: Partial<MqttPreferences> = {
      ...pickMqttPreferences(defaults),
      ...pickMqttPreferences(
        withoutRendererPreferenceSecrets(secureSettings) as Partial<MQTTSettings>,
      ),
      ...pickMqttPreferences(withoutRendererPreferenceSecrets(parsed) as Partial<MQTTSettings>),
    };
    return {
      ...(preferences as MqttPreferences),
      password: secureSettings.password ?? defaults.password,
      channelPsks: secureSettings.channelPsks ?? defaults.channelPsks,
      maxRetries: clampMqttMaxRetries(preferences.maxRetries ?? MQTT_DEFAULT_RECONNECT_ATTEMPTS),
    };
  } catch (e: unknown) {
    console.debug('[renderer/lib/mqttSettingsStorage] catch:', e);

    return { ...defaults };
  }
}
