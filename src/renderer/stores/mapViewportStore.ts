import { create } from 'zustand';

import { getAppSettingsRaw, mergeAppSetting } from '../lib/appSettingsStorage';
import { parseStoredJson } from '../lib/parseStoredJson';

export interface MapViewport {
  center: [number, number];
  zoom: number;
}

export interface MapFocusRequest {
  nodeId: number;
  lat: number;
  lon: number;
  zoom?: number;
}

/** Map panel mode requested from the launcher (Overview is the default Map tab). */
export type MapPanelMode = 'overview' | 'traffic' | 'radar';

export interface MapViewportState {
  viewport: MapViewport | null;
  setViewport: (viewport: MapViewport) => void;
  pendingFocus: MapFocusRequest | null;
  requestFocus: (focus: MapFocusRequest) => void;
  clearPendingFocus: () => void;
  /** Open Overview, Live Traffic, or Mesh Radar after the Map tab becomes active. */
  pendingMapMode: MapPanelMode | null;
  requestMapMode: (mode: MapPanelMode) => void;
  clearPendingMapMode: () => void;
}

function isValidViewport(value: unknown): value is MapViewport {
  if (typeof value !== 'object' || value === null) return false;
  const maybe = value as { center?: unknown; zoom?: unknown };
  if (!Array.isArray(maybe.center) || maybe.center.length !== 2) return false;
  if (typeof maybe.zoom !== 'number' || !Number.isFinite(maybe.zoom)) return false;
  const lat: unknown = maybe.center[0];
  const lon: unknown = maybe.center[1];
  return (
    typeof lat === 'number' &&
    Number.isFinite(lat) &&
    typeof lon === 'number' &&
    Number.isFinite(lon)
  );
}

function loadViewport(): MapViewport | null {
  const settings = parseStoredJson<{ mapViewport?: unknown }>(
    getAppSettingsRaw(),
    'mapViewportStore loadViewport',
  );
  if (!settings || !isValidViewport(settings.mapViewport)) return null;
  return settings.mapViewport;
}

export const useMapViewportStore = create<MapViewportState>((set) => ({
  viewport: loadViewport(),
  setViewport: (viewport) => {
    mergeAppSetting('mapViewport', viewport, 'mapViewportStore setViewport');
    set({ viewport });
  },
  pendingFocus: null,
  requestFocus: (focus) => {
    set({ pendingFocus: focus });
  },
  clearPendingFocus: () => {
    set({ pendingFocus: null });
  },
  pendingMapMode: null,
  requestMapMode: (mode) => {
    set({ pendingMapMode: mode });
  },
  clearPendingMapMode: () => {
    set({ pendingMapMode: null });
  },
}));
