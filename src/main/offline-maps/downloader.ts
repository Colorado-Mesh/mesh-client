import { randomUUID } from 'crypto';
import { net } from 'electron';
import path from 'path';
import { pathToFileURL } from 'url';

import {
  buildRemoteTileUrl,
  isOfflineMapBasemapId,
  type MapSourceId,
  meshTilesUserAgent,
  OSM_TILE_HTTP_REFERRER,
  supportsOfflineMapDownload,
} from '@/shared/offlineMaps/basemapRegistry';
import {
  buildCustomRemoteTileUrl,
  isCustomMapSourceId,
  validateXyzTemplate,
} from '@/shared/offlineMaps/customMapSources';
import {
  enumerateRegionTiles,
  estimateRegionBytes,
  estimateTileCount,
  isRegionWithinCaps,
  type LatLonBounds,
  OFFLINE_MAP_DOWNLOAD_CONCURRENCY,
  OFFLINE_MAP_MAX_ESTIMATE_BYTES,
  OFFLINE_MAP_MAX_ZOOM,
  OFFLINE_MAP_TILE_FETCH_TIMEOUT_MS,
  type WebMercatorTile,
} from '@/shared/offlineMaps/tileMath';
import { MS_PER_SECOND } from '@/shared/timeConstants';

import { sanitizeLogMessage } from '../log-service';
import type { CustomXyzRegionFetchInit } from './customXyzRegionFetch';
import type { TileCache } from './tile-cache';

/** Match renderer online-recovery debounce (60s). */
const ONLINE_RESUME_DEBOUNCE_MS = 60 * MS_PER_SECOND;

export interface OfflineMapsEstimateRequest {
  bounds: LatLonBounds;
  minZoom: number;
  maxZoom: number;
  basemapId: MapSourceId;
  /** Legacy flag; current basemap sources do not serve retina variants. */
  retina?: boolean;
}

export interface OfflineMapsEstimateResult {
  tileCount: number;
  sizeEstimateBytes: number;
  withinCaps: boolean;
}

export type OfflineMapsDownloadRequest = OfflineMapsEstimateRequest;

export interface OfflineMapsProgress {
  jobId: string;
  source: MapSourceId;
  completed: number;
  total: number;
  failed: number;
  bytes: number;
  paused: boolean;
}

/** Main-process lookup for attested custom XYZ templates (never accepts a renderer-supplied host). */
export interface CustomXyzDownloadSource {
  kind: 'xyz';
  allowOfflineDownload: boolean;
  urlTemplate: string;
}

export interface OfflineMapsJobResult {
  jobId: string;
  completed: number;
  failed: number;
  bytes: number;
  cancelled: boolean;
}

export type ProgressCb = (p: OfflineMapsProgress) => void;
export type DoneCb = (r: OfflineMapsJobResult) => void;
export type ErrorCb = (e: { jobId: string; message: string }) => void;

interface ActiveJob {
  id: string;
  request: OfflineMapsDownloadRequest;
  abort: AbortController;
  cancelled: boolean;
  paused: boolean;
  completed: number;
  failed: number;
  bytes: number;
  /**
   * Hard cap on bytes written this job (actual body sizes). Custom XYZ uses the soft estimate
   * budget so oversized rasters cannot exceed ~512 MiB even when tile-count caps still pass.
   */
  maxBytes: number;
  total: number;
  queue: WebMercatorTile[];
  resumeTimer: ReturnType<typeof setTimeout> | null;
}

export interface OfflineMapsDownloaderDeps {
  cache: TileCache;
  getAppVersion: () => string;
  isOnline?: () => boolean;
  fetchImpl?: typeof fetch;
  concurrency?: number;
  onlineDebounceMs?: number;
  offlinePollMs?: number;
  /** Resolve persisted custom XYZ metadata by id; omit or return null to reject custom downloads. */
  getCustomXyzSource?: (id: string) => Promise<CustomXyzDownloadSource | null>;
  /** Test seam: override custom XYZ job byte budget (defaults to OFFLINE_MAP_MAX_ESTIMATE_BYTES). */
  customJobMaxBytes?: number;
  resolveHost?: (host: string) => Promise<string[]>;
  fetchValidatedCustomXyzTile?: (
    url: string,
    init: CustomXyzRegionFetchInit,
    resolveHost: (host: string) => Promise<string[]>,
  ) => Promise<Buffer | null>;
  onProgress: ProgressCb;
  onDone: DoneCb;
  onError: ErrorCb;
}

export class OfflineMapsDownloader {
  private readonly jobs = new Map<string, ActiveJob>();
  private readonly isOnline: () => boolean;
  private readonly fetchImpl: typeof fetch;
  private readonly concurrency: number;
  private readonly onlineDebounceMs: number;
  private readonly offlinePollMs: number;
  private customXyzFetchModule: Promise<{
    fetchValidatedCustomXyzTile: NonNullable<
      OfflineMapsDownloaderDeps['fetchValidatedCustomXyzTile']
    >;
  }> | null = null;

  constructor(private readonly deps: OfflineMapsDownloaderDeps) {
    this.isOnline = deps.isOnline ?? (() => net.isOnline());
    this.fetchImpl =
      deps.fetchImpl ??
      ((input: RequestInfo | URL, init?: RequestInit) => {
        if (typeof input === 'string' || input instanceof Request) {
          return net.fetch(input, init);
        }
        return net.fetch(input.href, init);
      });
    this.concurrency = deps.concurrency ?? OFFLINE_MAP_DOWNLOAD_CONCURRENCY;
    this.onlineDebounceMs = deps.onlineDebounceMs ?? ONLINE_RESUME_DEBOUNCE_MS;
    this.offlinePollMs = deps.offlinePollMs ?? 1_000;
  }

  estimate(req: OfflineMapsEstimateRequest): OfflineMapsEstimateResult {
    const minZoom = Math.max(0, Math.floor(req.minZoom));
    const maxZoom = Math.min(OFFLINE_MAP_MAX_ZOOM, Math.max(minZoom, Math.floor(req.maxZoom)));
    const tileCount = estimateTileCount(req.bounds, minZoom, maxZoom);
    return {
      tileCount,
      sizeEstimateBytes: estimateRegionBytes(tileCount),
      withinCaps: isRegionWithinCaps(tileCount),
    };
  }

  async start(req: OfflineMapsDownloadRequest): Promise<string> {
    if (isCustomMapSourceId(req.basemapId)) {
      const probe = await this.resolveRemoteTileUrl(req.basemapId, 0, 0, 0);
      if (!probe) {
        throw new Error('This basemap permits viewport caching only, not region downloads');
      }
    } else if (!supportsOfflineMapDownload(req.basemapId)) {
      throw new Error('This basemap permits viewport caching only, not region downloads');
    }
    const estimate = this.estimate(req);
    if (!estimate.withinCaps) {
      throw new Error('Region exceeds offline download caps');
    }
    const minZoom = Math.max(0, Math.floor(req.minZoom));
    const maxZoom = Math.min(OFFLINE_MAP_MAX_ZOOM, Math.max(minZoom, Math.floor(req.maxZoom)));
    const queue = enumerateRegionTiles(req.bounds, minZoom, maxZoom);
    const id = randomUUID();
    const job: ActiveJob = {
      id,
      request: { ...req, minZoom, maxZoom },
      abort: new AbortController(),
      cancelled: false,
      paused: false,
      completed: 0,
      failed: 0,
      bytes: 0,
      // Custom XYZ responses can be up to CUSTOM_TILE_MAX_BYTES each; enforce the same soft
      // estimate budget as tile-count caps so a malicious host cannot fill disk beyond it.
      maxBytes: isCustomMapSourceId(req.basemapId)
        ? (this.deps.customJobMaxBytes ?? OFFLINE_MAP_MAX_ESTIMATE_BYTES)
        : Number.POSITIVE_INFINITY,
      total: queue.length,
      queue: [...queue],
      resumeTimer: null,
    };
    this.jobs.set(id, job);
    void this.runJob(job);
    return id;
  }

  cancel(jobId: string): boolean {
    const job = this.jobs.get(jobId);
    if (!job) return false;
    job.cancelled = true;
    job.abort.abort();
    if (job.resumeTimer) {
      clearTimeout(job.resumeTimer);
      job.resumeTimer = null;
    }
    return true;
  }

  listActive(): OfflineMapsProgress[] {
    return [...this.jobs.values()].map((j) => ({
      jobId: j.id,
      source: j.request.basemapId,
      completed: j.completed,
      total: j.total,
      failed: j.failed,
      bytes: j.bytes,
      paused: j.paused,
    }));
  }

  private emitProgress(job: ActiveJob): void {
    this.deps.onProgress({
      jobId: job.id,
      source: job.request.basemapId,
      completed: job.completed,
      total: job.total,
      failed: job.failed,
      bytes: job.bytes,
      paused: job.paused,
    });
  }

  private async resolveRemoteTileUrl(
    basemapId: MapSourceId,
    z: number,
    x: number,
    y: number,
  ): Promise<string | null> {
    if (isOfflineMapBasemapId(basemapId)) {
      return buildRemoteTileUrl(basemapId, z, x, y);
    }
    if (!isCustomMapSourceId(basemapId) || !this.deps.getCustomXyzSource) return null;
    const source = await this.deps.getCustomXyzSource(basemapId);
    if (
      source?.kind !== 'xyz' ||
      !source.allowOfflineDownload ||
      !supportsOfflineMapDownload(basemapId, source)
    ) {
      return null;
    }
    // Re-validate the persisted template (defense in depth; never trust a hand-edited store).
    const v = validateXyzTemplate(source.urlTemplate);
    if (!v.ok) return null;
    return buildCustomRemoteTileUrl(v.template, z, x, y);
  }

  private async runJob(job: ActiveJob): Promise<void> {
    try {
      while (!job.cancelled && job.queue.length > 0) {
        if (!this.isOnline()) {
          job.paused = true;
          this.emitProgress(job);
          await this.waitUntilOnline(job);
          if (job.cancelled) break;
          job.paused = false;
          this.emitProgress(job);
          continue;
        }

        const batch: WebMercatorTile[] = [];
        while (batch.length < this.concurrency && job.queue.length > 0) {
          const next = job.queue.shift();
          if (next) batch.push(next);
        }
        await Promise.all(batch.map((tile) => this.fetchOne(job, tile)));
        this.emitProgress(job);
      }

      if (!job.cancelled) {
        await this.deps.cache.mutateManifest((manifest) => {
          manifest.regions.push({
            id: job.id,
            basemapId: job.request.basemapId,
            bounds: job.request.bounds,
            minZoom: job.request.minZoom,
            maxZoom: job.request.maxZoom,
            completedAt: Date.now(),
            tileCount: job.completed,
          });
        });
      }

      this.deps.onDone({
        jobId: job.id,
        completed: job.completed,
        failed: job.failed,
        bytes: job.bytes,
        cancelled: job.cancelled,
      });
    } catch (e: unknown) {
      const message = sanitizeLogMessage(e instanceof Error ? e.message : String(e));
      console.warn('mcL0269 [offline-maps] job failed:', message);
      this.deps.onError({ jobId: job.id, message });
    } finally {
      if (job.resumeTimer) clearTimeout(job.resumeTimer);
      this.jobs.delete(job.id);
    }
  }

  private waitUntilOnline(job: ActiveJob): Promise<void> {
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (job.resumeTimer) {
          clearTimeout(job.resumeTimer);
          job.resumeTimer = null;
        }
        job.abort.signal.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        finish();
      };

      if (job.cancelled || job.abort.signal.aborted) {
        finish();
        return;
      }
      job.abort.signal.addEventListener('abort', onAbort);

      const tick = () => {
        if (job.cancelled || job.abort.signal.aborted) {
          finish();
          return;
        }
        if (this.isOnline()) {
          job.resumeTimer = setTimeout(() => {
            job.resumeTimer = null;
            if (job.cancelled || job.abort.signal.aborted) {
              finish();
              return;
            }
            if (!this.isOnline()) {
              void this.waitUntilOnline(job).then(finish);
              return;
            }
            finish();
          }, this.onlineDebounceMs);
          return;
        }
        job.resumeTimer = setTimeout(tick, this.offlinePollMs);
      };
      tick();
    });
  }

  private async resolveHost(host: string): Promise<string[]> {
    if (this.deps.resolveHost) return this.deps.resolveHost(host);
    const { lookup } = await import('dns/promises');
    const records = await lookup(host, { all: true });
    return records.map((r) => r.address);
  }

  private loadCustomXyzRegionFetch(): Promise<{
    fetchValidatedCustomXyzTile: NonNullable<
      OfflineMapsDownloaderDeps['fetchValidatedCustomXyzTile']
    >;
  }> {
    this.customXyzFetchModule ??= import(
      pathToFileURL(path.join(__dirname, 'offline-maps-custom-xyz-fetch.js')).href
    ) as Promise<{
      fetchValidatedCustomXyzTile: NonNullable<
        OfflineMapsDownloaderDeps['fetchValidatedCustomXyzTile']
      >;
    }>;
    return this.customXyzFetchModule;
  }

  private async fetchCustomXyzBuffer(
    url: string,
    init: CustomXyzRegionFetchInit,
  ): Promise<Buffer | null> {
    const resolve = (h: string) => this.resolveHost(h);
    if (this.deps.fetchValidatedCustomXyzTile) {
      return this.deps.fetchValidatedCustomXyzTile(url, init, resolve);
    }
    const { fetchValidatedCustomXyzTile } = await this.loadCustomXyzRegionFetch();
    return fetchValidatedCustomXyzTile(url, init, resolve);
  }

  private async fetchOne(job: ActiveJob, tile: WebMercatorTile): Promise<void> {
    if (job.cancelled) return;
    const coords = {
      basemapId: job.request.basemapId,
      z: tile.z,
      x: tile.x,
      y: tile.y,
      retina: false,
    };
    const existing = await this.deps.cache.getCachedTile(coords);
    if (existing) {
      job.completed += 1;
      job.bytes += existing.byteLength;
      return;
    }

    const url = await this.resolveRemoteTileUrl(job.request.basemapId, tile.z, tile.x, tile.y);
    if (!url) {
      job.failed += 1;
      return;
    }
    const fetchInit: CustomXyzRegionFetchInit = {
      headers: {
        'User-Agent': meshTilesUserAgent(this.deps.getAppVersion()),
        ...(isOfflineMapBasemapId(job.request.basemapId)
          ? { Referer: OSM_TILE_HTTP_REFERRER }
          : {}),
      },
      signal: AbortSignal.any([
        job.abort.signal,
        AbortSignal.timeout(OFFLINE_MAP_TILE_FETCH_TIMEOUT_MS),
      ]),
    };
    try {
      let buf: Buffer;
      if (isCustomMapSourceId(job.request.basemapId)) {
        const customBuf = await this.fetchCustomXyzBuffer(url, fetchInit);
        if (!customBuf) {
          if (!this.isOnline()) {
            job.queue.unshift(tile);
            return;
          }
          job.failed += 1;
          return;
        }
        buf = customBuf;
      } else {
        const res = await this.fetchImpl(url, fetchInit);
        if (job.cancelled || job.abort.signal.aborted) return;
        if (!res.ok) {
          job.failed += 1;
          return;
        }
        buf = Buffer.from(await res.arrayBuffer());
      }
      if (job.bytes + buf.byteLength > job.maxBytes) {
        job.cancelled = true;
        job.abort.abort();
        throw new Error('Region download exceeded offline byte budget');
      }
      await this.deps.cache.putCachedTile(coords, buf);
      job.completed += 1;
      job.bytes += buf.byteLength;
    } catch (e: unknown) {
      if (job.cancelled || job.abort.signal.aborted) return;
      if (!this.isOnline()) {
        job.queue.unshift(tile);
        return;
      }
      console.debug(
        '[offline-maps] tile fetch failed:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      job.failed += 1;
    }
  }
}
