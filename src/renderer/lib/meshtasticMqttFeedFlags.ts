import { MESHTASTIC_MQTT_FEEDS_STORAGE_KEY } from './meshtasticMqttFeedStorageKey';
import { hasEnabledMqttFeedInStorage } from './mqttFeedEnabledProbe';

/** Startup-gate probe that avoids importing the full feed/connect modules into the App chunk. */
export function hasEnabledMeshtasticMqttFeed(): boolean {
  return hasEnabledMqttFeedInStorage(
    MESHTASTIC_MQTT_FEEDS_STORAGE_KEY,
    'hasEnabledMeshtasticMqttFeed',
  );
}
