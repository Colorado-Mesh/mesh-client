import { create } from 'zustand';

import { useAlertSectorStore } from '@/renderer/stores/alertSectorStore';
import type { ElevationFrequencyMhz } from '@/shared/elevation/types';

function clearAlertSectorDraw(): void {
  useAlertSectorStore.getState().setDrawActive(false);
}

export interface MapProfileEndpoint {
  lat: number;
  lon: number;
  /** Node id when snapped from a marker; undefined for free map clicks. */
  nodeId?: number;
  /** Meters above ground (antenna); defaults applied in the control. */
  antennaHeightM?: number;
  /** Ground altitude from node telemetry when known. */
  groundAltitudeM?: number;
}

export interface MapToolState {
  measureActive: boolean;
  setMeasureActive: (active: boolean) => void;
  sitePlannerActive: boolean;
  setSitePlannerActive: (active: boolean) => void;
  profileActive: boolean;
  setProfileActive: (active: boolean) => void;
  /** Wardrive side panel open (not a map-click tool; still exclusive with the others). */
  wardrivePanelOpen: boolean;
  setWardrivePanelOpen: (open: boolean) => void;
  /** 0–2 endpoints for the active terrain profile tool. */
  profileEndpoints: MapProfileEndpoint[];
  setProfileEndpoints: (endpoints: MapProfileEndpoint[]) => void;
  addProfileEndpoint: (endpoint: MapProfileEndpoint) => void;
  clearProfileEndpoints: () => void;
  /** Activate LOS with pre-filled endpoints (site planner Plan link). */
  activateProfileWithEndpoints: (
    endpoints: MapProfileEndpoint[],
    frequencyMhz?: ElevationFrequencyMhz,
  ) => void;
  profileFrequencyMhz: ElevationFrequencyMhz;
  setProfileFrequencyMhz: (mhz: ElevationFrequencyMhz) => void;
}

/** Shared map tool flags (measure, terrain profile, site planner, wardrive) for click-gating. */
export const useMapToolStore = create<MapToolState>((set) => ({
  measureActive: false,
  setMeasureActive: (measureActive) => {
    if (measureActive) {
      clearAlertSectorDraw();
      set({
        measureActive,
        profileActive: false,
        sitePlannerActive: false,
        wardrivePanelOpen: false,
      });
    } else {
      set({ measureActive });
    }
  },
  sitePlannerActive: false,
  setSitePlannerActive: (sitePlannerActive) => {
    if (sitePlannerActive) {
      clearAlertSectorDraw();
      set({
        sitePlannerActive,
        measureActive: false,
        profileActive: false,
        wardrivePanelOpen: false,
        profileEndpoints: [],
      });
    } else {
      set({ sitePlannerActive });
    }
  },
  profileActive: false,
  setProfileActive: (profileActive) => {
    if (profileActive) {
      clearAlertSectorDraw();
      set({
        profileActive,
        measureActive: false,
        sitePlannerActive: false,
        wardrivePanelOpen: false,
      });
    } else {
      set({ profileActive, profileEndpoints: [] });
    }
  },
  wardrivePanelOpen: false,
  setWardrivePanelOpen: (wardrivePanelOpen) => {
    if (wardrivePanelOpen) {
      clearAlertSectorDraw();
      set({
        wardrivePanelOpen,
        measureActive: false,
        profileActive: false,
        sitePlannerActive: false,
        profileEndpoints: [],
      });
    } else {
      set({ wardrivePanelOpen });
    }
  },
  profileEndpoints: [],
  setProfileEndpoints: (profileEndpoints) => {
    set({ profileEndpoints: profileEndpoints.slice(0, 2) });
  },
  addProfileEndpoint: (endpoint) => {
    set((state) => {
      if (!state.profileActive) return state;
      // A complete pair (e.g. from Plan link) must not be shifted by a click-through.
      if (state.profileEndpoints.length >= 2) return state;
      return { profileEndpoints: [...state.profileEndpoints, endpoint].slice(0, 2) };
    });
  },
  clearProfileEndpoints: () => {
    set({ profileEndpoints: [] });
  },
  activateProfileWithEndpoints: (endpoints, frequencyMhz) => {
    clearAlertSectorDraw();
    set({
      profileActive: true,
      measureActive: false,
      sitePlannerActive: false,
      wardrivePanelOpen: false,
      profileEndpoints: endpoints.slice(0, 2),
      ...(frequencyMhz !== undefined ? { profileFrequencyMhz: frequencyMhz } : {}),
    });
  },
  profileFrequencyMhz: 915,
  setProfileFrequencyMhz: (profileFrequencyMhz) => {
    set({ profileFrequencyMhz });
  },
}));
