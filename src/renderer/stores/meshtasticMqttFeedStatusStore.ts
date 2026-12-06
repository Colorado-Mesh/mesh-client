import { create } from 'zustand';

import type { MQTTStatus } from '../lib/types';

/** Per-feed Meshtastic MQTT status (publish-only uplink feeds), keyed by connection id. */
export interface MeshtasticMqttFeedStatusState {
  statuses: Record<string, MQTTStatus>;
  setStatus: (connectionId: string, status: MQTTStatus) => void;
  clear: (connectionId: string) => void;
  reset: () => void;
}

export const useMeshtasticMqttFeedStatusStore = create<MeshtasticMqttFeedStatusState>((set) => ({
  statuses: {},
  setStatus: (connectionId, status) => {
    set((state) =>
      state.statuses[connectionId] === status
        ? state
        : { statuses: { ...state.statuses, [connectionId]: status } },
    );
  },
  clear: (connectionId) => {
    set((state) => {
      if (!(connectionId in state.statuses)) return state;
      return {
        statuses: Object.fromEntries(
          Object.entries(state.statuses).filter(([id]) => id !== connectionId),
        ),
      };
    });
  },
  reset: () => {
    set({ statuses: {} });
  },
}));

/** True when any uplink feed is connected and can accept packet publishes. */
export function isMeshtasticMqttFeedUplinkConnected(): boolean {
  return Object.values(useMeshtasticMqttFeedStatusStore.getState().statuses).includes('connected');
}

/**
 * Whether Meshtastic packets may be uplinked over MQTT. The primary broker always counts. Publish-
 * only feeds count only with a radio attached: without one there is nothing to uplink, and a
 * feed-only "MQTT-only" session could neither receive nor acknowledge anything.
 */
export function isMeshtasticMqttUplinkAvailable(
  primaryStatus: string,
  hasRfDevice: boolean,
): boolean {
  return primaryStatus === 'connected' || (hasRfDevice && isMeshtasticMqttFeedUplinkConnected());
}
