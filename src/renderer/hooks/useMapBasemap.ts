import { useEffect, useMemo, useRef, useState } from 'react';

import { resolveEffectiveMapBasemap } from '@/renderer/lib/map/autoDayNightBasemap';
import { type MapBasemapConfig, type MapBasemapId } from '@/renderer/lib/mapBasemapUtils';
import { useCustomMapSourcesStore } from '@/renderer/stores/customMapSourcesStore';
import { useMapLayerStore } from '@/renderer/stores/mapLayerStore';
import { isCustomMapSourceId } from '@/shared/offlineMaps/customMapSources';
import { MS_PER_MINUTE } from '@/shared/timeConstants';

/** Resolve the Leaflet config for a basemap id, loading custom sources on demand. */
export function useMapBasemap(basemapId: MapBasemapId): MapBasemapConfig {
  const customSources = useCustomMapSourcesStore((s) => s.sources);
  const loadError = useCustomMapSourcesStore((s) => s.loadError);
  const ensureLoaded = useCustomMapSourcesStore((s) => s.ensureLoaded);
  const refresh = useCustomMapSourcesStore((s) => s.refresh);
  const basemapAutoDayNight = useMapLayerStore((s) => s.basemapAutoDayNight);
  const [autoClockMs, setAutoClockMs] = useState(0);
  const retriedAfterError = useRef(false);
  const refreshedMissingId = useRef<string | null>(null);
  const isCustom = isCustomMapSourceId(basemapId);

  useEffect(() => {
    if (!basemapAutoDayNight) return;
    const tick = () => {
      setAutoClockMs(Date.now());
    };
    const id = window.setInterval(tick, MS_PER_MINUTE);
    const boot = window.setTimeout(tick, 0);
    return () => {
      window.clearInterval(id);
      window.clearTimeout(boot);
    };
  }, [basemapAutoDayNight]);

  useEffect(() => {
    if (!isCustom) return;
    if (customSources === null) {
      if (loadError && retriedAfterError.current) return;
      if (loadError) retriedAfterError.current = true;
      void ensureLoaded();
      return;
    }
    if (
      !customSources.some((source) => source.id === basemapId) &&
      refreshedMissingId.current !== basemapId
    ) {
      refreshedMissingId.current = basemapId;
      void refresh();
    }
  }, [basemapId, customSources, ensureLoaded, isCustom, loadError, refresh]);

  return useMemo(
    () =>
      resolveEffectiveMapBasemap(basemapId, customSources, {
        // Wait for the first clock tick so render stays pure (no Date.now here).
        autoDayNight: basemapAutoDayNight && autoClockMs > 0,
        now: autoClockMs,
      }),
    [basemapId, customSources, basemapAutoDayNight, autoClockMs],
  );
}
