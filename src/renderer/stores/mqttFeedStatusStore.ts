import { create } from 'zustand';

import type { MQTTStatus } from '../lib/types';

/** Per-connection MQTT status keyed by connection id; shared by the MeshCore and Meshtastic feeds. */
export interface MqttFeedStatusState {
  statuses: Record<string, MQTTStatus>;
  setStatus: (connectionId: string, status: MQTTStatus) => void;
  clear: (connectionId: string) => void;
  reset: () => void;
}

/** One independent store per protocol so MeshCore and Meshtastic ids can never collide. */
export function createMqttFeedStatusStore() {
  return create<MqttFeedStatusState>((set) => ({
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
}
