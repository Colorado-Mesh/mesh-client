import { create } from 'zustand';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import type { CustomMapSourceInfo } from '@/shared/offlineMaps/customMapSources';

export interface CustomMapSourcesState {
  /** `null` until the first successful load from the main process. */
  sources: CustomMapSourceInfo[] | null;
  /** True after a list attempt failed and `sources` is still null. */
  loadError: boolean;
  refresh: () => Promise<void>;
  ensureLoaded: () => Promise<void>;
  patchSource: (source: CustomMapSourceInfo) => void;
}

let inFlight: Promise<void> | null = null;

export const useCustomMapSourcesStore = create<CustomMapSourcesState>((set, get) => ({
  sources: null,
  loadError: false,
  refresh: async () => {
    try {
      const sources = await window.electronAPI.offlineMaps.custom.list();
      set({ sources, loadError: false });
    } catch (e: unknown) {
      console.warn('mcL1389 [customMapSourcesStore] list failed ' + errLikeToLogString(e));
      set({ loadError: true });
    }
  },
  ensureLoaded: async () => {
    if (get().sources !== null) return;
    inFlight ??= get()
      .refresh()
      .finally(() => {
        inFlight = null;
      });
    await inFlight;
  },
  patchSource: (source) => {
    set((state) => {
      const current = state.sources;
      if (!current) return { sources: [source], loadError: false };
      const index = current.findIndex((s) => s.id === source.id);
      if (index < 0) return { sources: [...current, source], loadError: false };
      const next = [...current];
      next[index] = source;
      return { sources: next, loadError: false };
    });
  },
}));
