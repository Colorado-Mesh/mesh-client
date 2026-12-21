import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { boundsFromViewport } from '@/renderer/lib/map/mapViewportBounds';
import { resolveMapBasemap } from '@/renderer/lib/mapBasemapUtils';
import { useCustomMapSourcesStore } from '@/renderer/stores/customMapSourcesStore';
import { useMapLayerStore } from '@/renderer/stores/mapLayerStore';
import { useMapViewportStore } from '@/renderer/stores/mapViewportStore';
import { supportsOfflineMapDownload } from '@/shared/offlineMaps/basemapRegistry';
import { isCustomMapSourceId } from '@/shared/offlineMaps/customMapSources';
import { OFFLINE_MAP_MAX_ZOOM } from '@/shared/offlineMaps/tileMath';

import { CustomMapSourcesSection, formatBytes } from './CustomMapSourcesSection';
import { ElevationOfflineSection } from './ElevationOfflineSection';
import { OfflinePlaceBoundariesSection } from './OfflinePlaceBoundariesSection';

export { boundsFromViewport };

const AUTO_CACHE_KEY = 'mesh-client:offlineMapsAutoCache';

function readAutoCache(): boolean {
  try {
    return localStorage.getItem(AUTO_CACHE_KEY) === '1';
  } catch (e: unknown) {
    console.debug('[renderer/components/map/OfflineMapsSection] catch:', e);

    return false;
  }
}

function writeAutoCache(on: boolean): void {
  try {
    localStorage.setItem(AUTO_CACHE_KEY, on ? '1' : '0');
  } catch (e: unknown) {
    console.debug('[renderer/components/map/OfflineMapsSection] catch:', e);
  }
}

interface ProgressState {
  jobId: string;
  completed: number;
  total: number;
  failed: number;
  paused: boolean;
}

/** Offline maps controls for the layers popover (no MapContainer required). */
export function OfflineMapsSection() {
  const { t } = useTranslation();
  const basemapId = useMapLayerStore((s) => s.basemapId);
  const viewport = useMapViewportStore((s) => s.viewport);
  const customSources = useCustomMapSourcesStore((s) => s.sources);
  const ensureCustomLoaded = useCustomMapSourcesStore((s) => s.ensureLoaded);
  const [estimating, setEstimating] = useState(false);
  const [confirm, setConfirm] = useState<{
    tileCount: number;
    sizeEstimateBytes: number;
    minZoom: number;
    maxZoom: number;
    bounds: { north: number; south: number; east: number; west: number };
  } | null>(null);
  const [progress, setProgress] = useState<ProgressState | null>(null);
  const [statusLine, setStatusLine] = useState<string | null>(null);
  const [stats, setStats] = useState<{ tileCount: number; diskBytes: number } | null>(null);
  const [autoCache, setAutoCache] = useState(readAutoCache);
  const lastAutoCacheKeyRef = useRef<string | null>(null);
  const progressRef = useRef<ProgressState | null>(null);
  useEffect(() => {
    progressRef.current = progress;
  }, [progress]);

  useEffect(() => {
    if (!isCustomMapSourceId(basemapId)) return;
    void ensureCustomLoaded();
  }, [basemapId, ensureCustomLoaded]);

  // USGS Topo always; custom XYZ only when the user attested offline cache permission.
  const downloadBasemapId = useMemo(() => {
    const custom = isCustomMapSourceId(basemapId)
      ? (customSources?.find((s) => s.id === basemapId) ?? null)
      : null;
    return supportsOfflineMapDownload(basemapId, custom) ? basemapId : null;
  }, [basemapId, customSources]);
  const downloadSupported = downloadBasemapId !== null;
  const basemapMaxNativeZoom = useMemo(
    () => resolveMapBasemap(basemapId, customSources).maxNativeZoom,
    [basemapId, customSources],
  );

  const refreshStatus = useCallback(async () => {
    try {
      const s = await window.electronAPI.offlineMaps.status();
      setStats(s.stats);
    } catch (e: unknown) {
      console.debug('[OfflineMaps] status failed ' + errLikeToLogString(e));
    }
  }, []);

  useEffect(() => {
    const offProgress = window.electronAPI.offlineMaps.onProgress((info) => {
      setProgress({
        jobId: info.jobId,
        completed: info.completed,
        total: info.total,
        failed: info.failed,
        paused: info.paused,
      });
    });
    const offDone = window.electronAPI.offlineMaps.onDone((info) => {
      setProgress(null);
      setStatusLine(
        info.cancelled
          ? t('mapPanel.offlineMaps.cancelled')
          : t('mapPanel.offlineMaps.done', { completed: info.completed, failed: info.failed }),
      );
      void refreshStatus();
    });
    const offError = window.electronAPI.offlineMaps.onError((info) => {
      setProgress(null);
      setStatusLine(info.message);
    });
    const boot = window.setTimeout(() => {
      void refreshStatus();
    }, 0);
    return () => {
      window.clearTimeout(boot);
      offProgress();
      offDone();
      offError();
    };
  }, [refreshStatus, t]);

  useEffect(() => {
    if (downloadBasemapId === null || !autoCache || !viewport) return;
    if (progressRef.current != null) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    const floorZoom = Math.max(0, Math.floor(viewport.zoom));
    const z = basemapMaxNativeZoom != null ? Math.min(floorZoom, basemapMaxNativeZoom) : floorZoom;
    if (z > OFFLINE_MAP_MAX_ZOOM) return;
    const bounds = boundsFromViewport(viewport.center, viewport.zoom);
    const maxZoom = Math.min(
      OFFLINE_MAP_MAX_ZOOM,
      basemapMaxNativeZoom ?? OFFLINE_MAP_MAX_ZOOM,
      z + 1,
    );
    const key = [
      basemapId,
      bounds.north.toFixed(4),
      bounds.south.toFixed(4),
      bounds.east.toFixed(4),
      bounds.west.toFixed(4),
      String(z),
      String(maxZoom),
    ].join(':');
    if (lastAutoCacheKeyRef.current === key) return;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          if (progressRef.current != null) return;
          const est = await window.electronAPI.offlineMaps.estimate({
            bounds,
            minZoom: z,
            maxZoom,
            basemapId: downloadBasemapId,
          });
          if (!est.withinCaps || est.tileCount > 500) return;
          lastAutoCacheKeyRef.current = key;
          await window.electronAPI.offlineMaps.download({
            bounds,
            minZoom: z,
            maxZoom,
            basemapId: downloadBasemapId,
          });
        } catch (e: unknown) {
          console.debug('[OfflineMaps] auto-cache skipped ' + errLikeToLogString(e));
        }
      })();
    }, 2000);
    return () => {
      clearTimeout(timer);
    };
  }, [autoCache, viewport, basemapId, basemapMaxNativeZoom, downloadBasemapId]);

  const startEstimate = async () => {
    if (downloadBasemapId === null) return;
    setEstimating(true);
    setConfirm(null);
    setStatusLine(null);
    try {
      if (!viewport) {
        setStatusLine(t('mapPanel.offlineMaps.noViewport'));
        return;
      }
      const floorZoom = Math.max(0, Math.floor(viewport.zoom));
      const z =
        basemapMaxNativeZoom != null ? Math.min(floorZoom, basemapMaxNativeZoom) : floorZoom;
      if (z > OFFLINE_MAP_MAX_ZOOM) {
        setStatusLine(t('mapPanel.offlineMaps.tooLarge'));
        return;
      }
      const minZoom = z;
      const maxZoom = Math.min(
        OFFLINE_MAP_MAX_ZOOM,
        basemapMaxNativeZoom ?? OFFLINE_MAP_MAX_ZOOM,
        z + 3,
      );
      const bounds = boundsFromViewport(viewport.center, viewport.zoom);
      const est = await window.electronAPI.offlineMaps.estimate({
        bounds,
        minZoom,
        maxZoom,
        basemapId: downloadBasemapId,
      });
      if (!est.withinCaps) {
        setStatusLine(t('mapPanel.offlineMaps.tooLarge'));
        return;
      }
      setConfirm({
        tileCount: est.tileCount,
        sizeEstimateBytes: est.sizeEstimateBytes,
        minZoom,
        maxZoom,
        bounds,
      });
    } catch (e: unknown) {
      console.debug('[OfflineMaps] estimate failed ' + errLikeToLogString(e));
      setStatusLine(errLikeToLogString(e));
    } finally {
      setEstimating(false);
    }
  };

  const confirmDownload = async () => {
    if (!confirm || downloadBasemapId === null) return;
    try {
      const { jobId } = await window.electronAPI.offlineMaps.download({
        bounds: confirm.bounds,
        minZoom: confirm.minZoom,
        maxZoom: confirm.maxZoom,
        basemapId: downloadBasemapId,
      });
      setProgress({ jobId, completed: 0, total: confirm.tileCount, failed: 0, paused: false });
      setConfirm(null);
    } catch (e: unknown) {
      console.debug('[OfflineMaps] download failed ' + errLikeToLogString(e));
      setStatusLine(errLikeToLogString(e));
      setConfirm(null);
    }
  };

  const cancelJob = async () => {
    if (!progress) return;
    try {
      await window.electronAPI.offlineMaps.cancel(progress.jobId);
    } catch (e: unknown) {
      console.debug('[OfflineMaps] cancel failed ' + errLikeToLogString(e));
    }
  };

  const clearCache = async () => {
    try {
      await window.electronAPI.offlineMaps.clear('all');
      setStatusLine(t('mapPanel.offlineMaps.cleared'));
      void refreshStatus();
    } catch (e: unknown) {
      console.debug('[OfflineMaps] clear failed ' + errLikeToLogString(e));
      setStatusLine(errLikeToLogString(e));
    }
  };

  return (
    <div className="border-ink-700 space-y-1.5 border-t pt-2">
      <div className="text-2xs text-ink-400 font-medium">{t('mapPanel.offlineMaps.heading')}</div>
      <label className="text-2xs text-ink-400 flex items-center gap-1.5">
        <input
          type="checkbox"
          checked={downloadSupported && autoCache}
          disabled={!downloadSupported}
          aria-label={t('mapPanel.offlineMaps.autoCacheAria')}
          onChange={(e) => {
            const on = e.target.checked;
            setAutoCache(on);
            writeAutoCache(on);
          }}
        />
        {t('mapPanel.offlineMaps.autoCache')}
      </label>
      {!downloadSupported ? (
        <p className="text-2xs text-ink-400">
          {isCustomMapSourceId(basemapId)
            ? t('mapPanel.offlineMaps.viewCacheOnlyCustom')
            : t('mapPanel.offlineMaps.viewCacheOnlyWorldwide')}
        </p>
      ) : null}
      <button
        type="button"
        aria-label={t('mapPanel.offlineMaps.downloadAria')}
        disabled={!downloadSupported || estimating || progress != null}
        className="bg-secondary-dark border-ink-600 text-ink-200 hover:border-ink-500 w-full rounded border px-2 py-1 text-xs transition-colors disabled:opacity-50"
        onClick={() => {
          void startEstimate();
        }}
      >
        {estimating ? t('mapPanel.offlineMaps.estimating') : t('mapPanel.offlineMaps.downloadView')}
      </button>
      {confirm && downloadSupported ? (
        <div className="text-2xs text-ink-300 space-y-1">
          <p>
            {t('mapPanel.offlineMaps.confirm', {
              count: confirm.tileCount,
              size: formatBytes(confirm.sizeEstimateBytes),
              minZoom: confirm.minZoom,
              maxZoom: confirm.maxZoom,
            })}
          </p>
          <div className="flex gap-1">
            <button
              type="button"
              aria-label={t('mapPanel.offlineMaps.confirmDownloadAria')}
              className="flex-1 rounded border border-green-700 bg-green-950/50 px-1 py-0.5 text-green-200"
              onClick={() => {
                void confirmDownload();
              }}
            >
              {t('mapPanel.offlineMaps.confirmYes')}
            </button>
            <button
              type="button"
              aria-label={t('mapPanel.offlineMaps.cancelConfirmAria')}
              className="border-ink-600 flex-1 rounded border px-1 py-0.5"
              onClick={() => {
                setConfirm(null);
              }}
            >
              {t('mapPanel.offlineMaps.cancelConfirm')}
            </button>
          </div>
        </div>
      ) : null}
      {progress ? (
        <div className="text-2xs text-ink-300 space-y-1">
          <p>
            {progress.paused
              ? t('mapPanel.offlineMaps.paused')
              : t('mapPanel.offlineMaps.progress', {
                  completed: progress.completed,
                  total: progress.total,
                  failed: progress.failed,
                })}
          </p>
          <button
            type="button"
            aria-label={t('mapPanel.offlineMaps.cancelAria')}
            className="w-full rounded border border-orange-700 px-1 py-0.5 text-orange-200"
            onClick={() => {
              void cancelJob();
            }}
          >
            {t('mapPanel.offlineMaps.cancel')}
          </button>
        </div>
      ) : null}
      {stats ? (
        <p className="text-2xs text-muted">
          {t('mapPanel.offlineMaps.cacheStats', {
            count: stats.tileCount,
            size: formatBytes(stats.diskBytes),
          })}
        </p>
      ) : null}
      <button
        type="button"
        aria-label={t('mapPanel.offlineMaps.clearAria')}
        className="text-2xs border-ink-700 text-ink-400 hover:border-ink-500 w-full rounded border px-2 py-1"
        onClick={() => {
          void clearCache();
        }}
      >
        {t('mapPanel.offlineMaps.clear')}
      </button>
      {statusLine ? <p className="text-2xs text-ink-400">{statusLine}</p> : null}
      <ElevationOfflineSection />
      <OfflinePlaceBoundariesSection />
      <CustomMapSourcesSection />
    </div>
  );
}
