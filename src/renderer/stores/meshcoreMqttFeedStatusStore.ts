import type { MQTTStatus } from '../lib/types';
import { createMqttFeedStatusStore } from './mqttFeedStatusStore';

/** Per-connection MeshCore MQTT status (chat + analyzer feeds), keyed by connection id. */
export const useMeshcoreMqttFeedStatusStore = createMqttFeedStatusStore();

/**
 * Status-bar aggregate: connected if any broker is up, then connecting, then error. Chat send
 * availability still checks the chat connection alone.
 */
/** True when the chat broker or any analyzer feed can accept packet-log publishes. */
export function isMeshcoreMqttPublishEligible(): boolean {
  return (
    aggregateMeshcoreMqttStatus(useMeshcoreMqttFeedStatusStore.getState().statuses) === 'connected'
  );
}

export function aggregateMeshcoreMqttStatus(statuses: Record<string, MQTTStatus>): MQTTStatus {
  const values = Object.values(statuses);
  if (values.includes('connected')) return 'connected';
  if (values.includes('connecting')) return 'connecting';
  if (values.includes('error')) return 'error';
  return 'disconnected';
}
