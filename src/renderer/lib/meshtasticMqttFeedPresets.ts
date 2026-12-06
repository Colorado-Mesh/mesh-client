import { MQTT_DEFAULT_RECONNECT_ATTEMPTS } from '@/shared/meshtasticMqttReconnect';

import {
  isLiamBrokerSettings,
  MESHTASTIC_LIAM_1883,
  MESHTASTIC_OFFICIAL_1883,
} from './meshtasticMqttTlsMigration';
import type { MQTTSettings } from './types';

export { isLiamBrokerSettings, MESHTASTIC_LIAM_1883 };

export type MeshtasticMqttFeedPreset = 'liam' | 'official' | 'custom';

export const MESHTASTIC_MQTT_FEED_PRESETS: readonly MeshtasticMqttFeedPreset[] = [
  'liam',
  'official',
  'custom',
];

/** Baseline for custom feeds and for filling keys missing from stored rows. */
export const MESHTASTIC_MQTT_FEED_DEFAULTS: MQTTSettings = {
  server: '',
  port: 1883,
  username: '',
  password: '',
  topicPrefix: 'msh/US/',
  autoLaunch: false,
  maxRetries: MQTT_DEFAULT_RECONNECT_ATTEMPTS,
  tlsEnabled: false,
};

export interface MeshtasticMqttFeedPresetDefinition {
  settings: MQTTSettings;
  /**
   * Publish the cleartext firmware-style JSON mirror alongside the encrypted envelope. Off for
   * every preset: Liam's map reads the encrypted `2/e/` topic, so the mirror would only leak text.
   */
  publishJsonMirror: boolean;
}

export function getMeshtasticMqttFeedPreset(
  preset: MeshtasticMqttFeedPreset,
): MeshtasticMqttFeedPresetDefinition {
  switch (preset) {
    case 'liam':
      return {
        settings: { ...MESHTASTIC_MQTT_FEED_DEFAULTS, ...MESHTASTIC_LIAM_1883, tlsEnabled: false },
        publishJsonMirror: false,
      };
    case 'official':
      return {
        settings: {
          ...MESHTASTIC_MQTT_FEED_DEFAULTS,
          ...MESHTASTIC_OFFICIAL_1883,
          tlsEnabled: false,
        },
        publishJsonMirror: false,
      };
    case 'custom':
      return { settings: { ...MESHTASTIC_MQTT_FEED_DEFAULTS }, publishJsonMirror: false };
  }
}

/** Infer the preset label for a broker host (used by the primary-broker "uplink only" hint). */
export function inferMeshtasticMqttFeedPreset(
  settings: Pick<MQTTSettings, 'server'>,
): MeshtasticMqttFeedPreset {
  return isLiamBrokerSettings(settings as MQTTSettings) ? 'liam' : 'custom';
}
