import { MESHCORE_MQTT_DEFAULTS, MESHCORE_MQTT_SETTINGS_STORAGE_KEY } from './meshcoreMqttDefaults';
import { readMqttSettingsFromStorage } from './mqttSettingsStorage';
import { MESHCORE_MQTT_SECRET_KEY } from './secureSecretStorage';
import type { MQTTSettings } from './types';

let meshcoreChatRevision = 0;
let meshcoreChatClearInFlightCount = 0;

/** Current revision for MeshCore chat broker edits/connects/removals (shared with startup auto-launch). */
export function getMeshcoreChatRevision(): number {
  return meshcoreChatRevision;
}

/** Advance the revision so any in-flight manual connect or startup auto-launch aborts before connecting. */
export function bumpMeshcoreChatRevision(): number {
  meshcoreChatRevision += 1;
  return meshcoreChatRevision;
}

/** True while an async MeshCore chat broker deletion is disconnecting or persisting. */
export function isMeshcoreChatClearInFlight(): boolean {
  return meshcoreChatClearInFlightCount > 0;
}

/** Mark the start of an async MeshCore chat deletion and supersede prior connect/auto-launch attempts. */
export function beginMeshcoreChatClear(): number {
  meshcoreChatClearInFlightCount += 1;
  return bumpMeshcoreChatRevision();
}

/** Mark the end of an async MeshCore chat deletion. */
export function endMeshcoreChatClear(): void {
  meshcoreChatClearInFlightCount = Math.max(0, meshcoreChatClearInFlightCount - 1);
}

/**
 * Read persisted MeshCore chat-broker settings (same merge as ConnectionPanel).
 * Analyzer feeds use `loadMeshcoreMqttFeeds()` instead — the chat broker keeps the legacy key so
 * presets, migrations and auto-launch keep working unchanged.
 */
export function readMeshcoreMqttSettingsFromStorage(): MQTTSettings {
  return readMqttSettingsFromStorage(
    MESHCORE_MQTT_SETTINGS_STORAGE_KEY,
    MESHCORE_MQTT_DEFAULTS,
    MESHCORE_MQTT_SECRET_KEY,
  );
}
