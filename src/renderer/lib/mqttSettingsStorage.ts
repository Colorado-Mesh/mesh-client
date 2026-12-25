import {
  clampMqttMaxRetries,
  MQTT_DEFAULT_RECONNECT_ATTEMPTS,
} from '@/shared/meshtasticMqttReconnect';

import { getCachedSecureSecret } from './secureSecretStorage';
import type { MQTTSettings } from './types';

type MqttPreferences = Omit<MQTTSettings, 'password' | 'channelPsks'>;

/** Public broker preferences safe to keep in localStorage; credentials are stored separately. */
const MQTT_PREFERENCE_FIELDS = [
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

function pickMqttPreferences(source: unknown): Partial<MqttPreferences> {
  if (source === null || typeof source !== 'object' || Array.isArray(source)) return {};
  const allowed: readonly string[] = MQTT_PREFERENCE_FIELDS;
  return Object.fromEntries(Object.entries(source).filter(([field]) => allowed.includes(field)));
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
      ...pickMqttPreferences(secureSettings),
      ...pickMqttPreferences(parsed),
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
