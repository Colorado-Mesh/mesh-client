import { MESHCORE_MQTT_FEEDS_STORAGE_KEY } from './meshcoreMqttDefaults';
import { hasEnabledMqttFeedInStorage } from './mqttFeedEnabledProbe';

/** Startup-gate probe that avoids importing the full feed/connect modules into the App chunk. */
export function hasEnabledMeshcoreMqttFeed(): boolean {
  return hasEnabledMqttFeedInStorage(MESHCORE_MQTT_FEEDS_STORAGE_KEY, 'hasEnabledMeshcoreMqttFeed');
}
