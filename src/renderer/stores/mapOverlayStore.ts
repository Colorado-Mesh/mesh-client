import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { removeRendererStorageItem, setRendererStorageItem } from '@/renderer/lib/rendererStorage';
import {
  clampOverlayOpacity,
  MAP_OVERLAY_MAX_LAYERS,
  type MapOverlayFeatureCollection,
  sanitizeOverlayName,
} from '@/shared/mapOverlays/types';

export interface MapOverlayLayer {
  id: string;
  name: string;
  visible: boolean;
  /** 0–1 fill/stroke opacity for Leaflet GeoJSON styling. */
  opacity: number;
  geojson: MapOverlayFeatureCollection;
}

interface MapOverlayState {
  layers: MapOverlayLayer[];
  lastImportError: string | null;
  addLayer: (layer: {
    name: string;
    geojson: MapOverlayFeatureCollection;
    id?: string;
    visible?: boolean;
    opacity?: number;
  }) => { ok: true; id: string } | { ok: false; code: 'limit' | 'quota' };
  setVisible: (id: string, visible: boolean) => void;
  setOpacity: (id: string, opacity: number) => void;
  removeLayer: (id: string) => void;
  updateLayerGeojson: (id: string, geojson: MapOverlayFeatureCollection, name?: string) => void;
  setImportError: (message: string | null) => void;
  clearImportError: () => void;
}

function newLayerId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `overlay-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function isRendererStorageQuotaError(err: unknown): boolean {
  if (err instanceof DOMException && err.name === 'QuotaExceededError') return true;
  if (err instanceof Error) {
    return err.name === 'QuotaExceededError' || /quota/i.test(err.message);
  }
  return false;
}

function isFeatureCollection(value: unknown): value is MapOverlayFeatureCollection {
  if (!value || typeof value !== 'object') return false;
  const rec = value as { type?: unknown; features?: unknown };
  return rec.type === 'FeatureCollection' && Array.isArray(rec.features);
}

/** Accept only well-shaped persisted overlay records; drop the rest. */
function sanitizePersistedOverlayLayers(raw: unknown): MapOverlayLayer[] | null {
  if (!Array.isArray(raw)) return null;
  const out: MapOverlayLayer[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<MapOverlayLayer>;
    if (typeof rec.id !== 'string' || !rec.id) continue;
    if (!isFeatureCollection(rec.geojson)) continue;
    out.push({
      id: rec.id,
      name: sanitizeOverlayName(rec.name),
      visible: rec.visible !== false,
      opacity: clampOverlayOpacity(rec.opacity ?? 0.75),
      geojson: rec.geojson,
    });
    if (out.length >= MAP_OVERLAY_MAX_LAYERS) break;
  }
  return out;
}

export const useMapOverlayStore = create<MapOverlayState>()(
  persist(
    (set, get) => ({
      layers: [],
      lastImportError: null,
      addLayer: (layer) => {
        const prevLayers = get().layers;
        if (prevLayers.length >= MAP_OVERLAY_MAX_LAYERS) return { ok: false, code: 'limit' };
        const id = layer.id ?? newLayerId();
        const next: MapOverlayLayer = {
          id,
          name: sanitizeOverlayName(layer.name),
          visible: layer.visible ?? true,
          opacity: clampOverlayOpacity(layer.opacity ?? 0.75),
          geojson: layer.geojson,
        };
        try {
          set({ layers: [...prevLayers, next], lastImportError: null });
        } catch (err) {
          try {
            set({ layers: prevLayers });
          } catch (e: unknown) {
            console.debug('[renderer/stores/mapOverlayStore] catch:', e);
          }
          if (isRendererStorageQuotaError(err)) {
            return { ok: false, code: 'quota' };
          }
          throw err;
        }
        const raw = localStorage.getItem('mesh-client:mapOverlays');
        let persistedLayerCount = 0;
        if (raw) {
          try {
            const parsed = JSON.parse(raw) as { state?: { layers?: unknown[] } };
            persistedLayerCount = parsed.state?.layers?.length ?? 0;
          } catch (e: unknown) {
            console.debug('[renderer/stores/mapOverlayStore] catch:', e);
          }
        }
        if (persistedLayerCount !== prevLayers.length + 1) {
          set({ layers: prevLayers, lastImportError: null });
          return { ok: false, code: 'quota' };
        }
        return { ok: true, id };
      },
      setVisible: (id, visible) => {
        set((state) => ({
          layers: state.layers.map((layer) => (layer.id === id ? { ...layer, visible } : layer)),
        }));
      },
      setOpacity: (id, opacity) => {
        const next = clampOverlayOpacity(opacity);
        set((state) => ({
          layers: state.layers.map((layer) =>
            layer.id === id ? { ...layer, opacity: next } : layer,
          ),
        }));
      },
      removeLayer: (id) => {
        set((state) => ({ layers: state.layers.filter((layer) => layer.id !== id) }));
      },
      updateLayerGeojson: (id, geojson, name) => {
        set((state) => ({
          layers: state.layers.map((layer) =>
            layer.id === id
              ? {
                  ...layer,
                  geojson,
                  ...(name != null ? { name: sanitizeOverlayName(name) } : {}),
                }
              : layer,
          ),
        }));
      },
      setImportError: (message) => {
        set({ lastImportError: message });
      },
      clearImportError: () => {
        set({ lastImportError: null });
      },
    }),
    {
      name: 'mesh-client:mapOverlays',
      partialize: (state) => ({ layers: state.layers }),
      merge: (persisted, current) => {
        const persistedRecord =
          persisted && typeof persisted === 'object' ? (persisted as { layers?: unknown }) : null;
        const layers = sanitizePersistedOverlayLayers(persistedRecord?.layers);
        return {
          ...current,
          ...(persistedRecord ?? {}),
          // null => keep current (missing/non-array); [] is a valid empty hydrate
          layers: layers ?? current.layers,
        };
      },
      storage: {
        getItem: (key) => {
          const raw = localStorage.getItem(key);
          if (!raw) return null;
          try {
            return JSON.parse(raw) as { state: { layers: MapOverlayLayer[] } };
          } catch (e: unknown) {
            console.debug('[renderer/stores/mapOverlayStore] catch:', e);

            return null;
          }
        },
        setItem: (key, value) => {
          try {
            setRendererStorageItem(key, JSON.stringify(value));
          } catch (err) {
            if (isRendererStorageQuotaError(err)) throw err;
            throw err;
          }
        },
        removeItem: (key) => {
          removeRendererStorageItem(key);
        },
      },
    },
  ),
);
