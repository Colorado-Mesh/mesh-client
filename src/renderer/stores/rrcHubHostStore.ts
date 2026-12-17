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
let stateRevision = 0;
let refreshQueued = false;

function markStateChanged(): void {
  stateRevision += 1;
}

export const useRrcHubHostStore = create<RrcHubHostState>((set, get) => ({
  status: null,
  rooms: [],
  loading: false,
  error: null,
  applyStatus: (status) => {
    markStateChanged();
    set({ status, error: null });
  },
  applyRooms: (rooms) => {
    markStateChanged();
    set({ rooms, error: null });
  },
  setError: (error) => {
    set({ error });
  },
  noteHostEvent: (eventType) => {
    markStateChanged();
    if (eventType === 'rrc.host.stopped') {
      const current = get().status;
      if (current) {
        set({ status: { ...current, running: false } });
      }
    }
    void get().refresh();
  },
  refresh: () => {
    if (refreshPromise) {
      refreshQueued = true;
      return refreshPromise;
    }
    const run = (async () => {
      for (;;) {
        refreshQueued = false;
        const revision = stateRevision;
        set({ loading: true });
        const statusRes = await getRrcHubStatus();
        if (revision !== stateRevision) {
          refreshQueued = true;
          continue;
        }
        if (!statusRes.ok || !statusRes.hub) {
          set({
            error: rrcHubErrorKey(statusRes.error, 'rrcHub.errors.statusFailed'),
            loading: false,
          });
          return;
        }
        set({ status: statusRes.hub, error: null });
        const roomsRes = await listRrcHubRooms();
        if (revision !== stateRevision) {
          refreshQueued = true;
          continue;
        }
        if (roomsRes.ok && roomsRes.rooms) {
          set({ rooms: roomsRes.rooms, error: null });
        } else {
          set({ error: rrcHubErrorKey(roomsRes.error, 'rrcHub.errors.roomsFailed') });
        }
        set({ loading: false });
        if (!refreshQueued) return;
      }
    })().finally(() => {
      refreshPromise = null;
    });
    refreshPromise = run;
    return run;
  },
}));
