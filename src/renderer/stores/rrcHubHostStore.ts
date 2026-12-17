import { create } from 'zustand';

import { getRrcHubStatus, listRrcHubRooms, rrcHubErrorKey } from '@/renderer/lib/rrc/rrcHubHostApi';
import type { RrcHubRoomRow, RrcHubStatus } from '@/shared/rrcHub-types';

export interface RrcHubHostState {
  status: RrcHubStatus | null;
  rooms: RrcHubRoomRow[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  applyStatus: (status: RrcHubStatus) => void;
  applyRooms: (rooms: RrcHubRoomRow[]) => void;
  setError: (error: string | null) => void;
  noteHostEvent: (eventType: string) => void;
}

let refreshPromise: Promise<void> | null = null;

export const useRrcHubHostStore = create<RrcHubHostState>((set, get) => ({
  status: null,
  rooms: [],
  loading: false,
  error: null,
  applyStatus: (status) => {
    set({ status, error: null });
  },
  applyRooms: (rooms) => {
    set({ rooms });
  },
  setError: (error) => {
    set({ error });
  },
  noteHostEvent: (eventType) => {
    if (eventType === 'rrc.host.stopped') {
      const current = get().status;
      if (current) {
        set({ status: { ...current, running: false } });
      }
    }
    void get().refresh();
  },
  refresh: () => {
    if (refreshPromise) return refreshPromise;
    refreshPromise = (async () => {
      set({ loading: true });
      const statusRes = await getRrcHubStatus();
      if (!statusRes.ok || !statusRes.hub) {
        set({
          error: rrcHubErrorKey(statusRes.error, 'rrcHub.errors.statusFailed'),
        });
        set({ loading: false });
        return;
      }
      set({ status: statusRes.hub, error: null });
      const roomsRes = await listRrcHubRooms();
      if (roomsRes.ok && roomsRes.rooms) {
        set({ rooms: roomsRes.rooms });
      }
      set({ loading: false });
    })().finally(() => {
      refreshPromise = null;
    });
    return refreshPromise;
  },
}));
