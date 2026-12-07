import { isMeshtasticBroadcastNodeNum } from '@/shared/nodeNameUtils';

import { createMqttFeedStatusStore } from './mqttFeedStatusStore';

/** Per-feed Meshtastic MQTT status (publish-only uplink feeds), keyed by connection id. */
export const useMeshtasticMqttFeedStatusStore = createMqttFeedStatusStore();

/** True when any uplink feed is connected and can accept packet publishes. */
export function isMeshtasticMqttFeedUplinkConnected(): boolean {
  return Object.values(useMeshtasticMqttFeedStatusStore.getState().statuses).includes('connected');
}

/**
 * Whether Meshtastic packets may be uplinked over MQTT. The primary broker always counts. Publish-
 * only feeds count only with a radio attached: without one there is nothing to uplink, and a
 * feed-only "MQTT-only" session could neither receive nor acknowledge anything.
 *
 * Feeds are public-map endpoints and main only fans broadcasts out to them, so pass the send's
 * `destination`: a directed send (DM, directed waypoint) never counts a feed as an uplink and is
 * not attempted over MQTT at all when the primary broker is down.
 */
export function isMeshtasticMqttUplinkAvailable(
  primaryStatus: string,
  hasRfDevice: boolean,
  destination?: number,
): boolean {
  if (primaryStatus === 'connected') return true;
  const isBroadcast = destination == null || isMeshtasticBroadcastNodeNum(destination);
  return isBroadcast && hasRfDevice && isMeshtasticMqttFeedUplinkConnected();
}
