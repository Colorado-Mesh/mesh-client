// @vitest-environment node
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CUSTOM_TILE_MAX_BYTES, sniffRasterTileMime } from '@/shared/offlineMaps/customMapSources';

import { readBoundedResponseBody } from './boundedResponseBody';
import type { CustomXyzRegionFetchInit } from './customXyzRegionFetch';
import { fetchValidatedCustomXyzTile } from './customXyzRegionFetch';
import { OfflineMapsDownloader } from './downloader';
import { createTileCache } from './tile-cache';

function validatedFetchFromImpl(fetchImpl: typeof fetch) {
  return async (url: string, init: CustomXyzRegionFetchInit) => {
    const res = await fetchImpl(url, init);
    if (!res.ok) return null;
    const declared = Number(res.headers.get('content-length') ?? '0');
    if (declared > CUSTOM_TILE_MAX_BYTES) return null;
    const bounded = await readBoundedResponseBody(res, CUSTOM_TILE_MAX_BYTES);
    if (!bounded || !sniffRasterTileMime(bounded)) return null;
    return bounded;
  };
}

function customXyzFetchDeps(fetchImpl: typeof fetch) {
  const validated = validatedFetchFromImpl(fetchImpl);
  return {
    fetchValidatedCustomXyzTile: (url: string, init: CustomXyzRegionFetchInit) =>
      validated(url, init),
    resolveHost: () => Promise.resolve(['93.184.216.34']),
  };
}

vi.mock('electron', () => ({
  net: {
    isOnline: () => true,
    fetch: vi.fn(),
  },
}));

describe('OfflineMapsDownloader', () => {
  const roots: string[] = [];
  let online = true;

  afterEach(async () => {
    const { rmSync } = await import('fs');
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
    online = true;
    vi.restoreAllMocks();
  });

  function makeDownloader(
    fetchImpl: typeof fetch,
    extras?: Partial<ConstructorParameters<typeof OfflineMapsDownloader>[0]>,
  ) {
    const root = mkdtempSync(path.join(tmpdir(), 'mesh-dl-'));
    roots.push(root);
    const cache = createTileCache(root);
    const onProgress = vi.fn();
    const onDone = vi.fn();
    const onError = vi.fn();
    const downloader = new OfflineMapsDownloader({
      cache,
      getAppVersion: () => '1.0.0',
      isOnline: () => online,
      fetchImpl,
      concurrency: 2,
      onlineDebounceMs: 5,
      offlinePollMs: 5,
      onProgress,
      onDone,
      onError,
      ...extras,
    });
    return { downloader, cache, onProgress, onDone, onError };
  }

  const tinyBounds = { north: 40.001, south: 40.0, east: -105.0, west: -105.001 };

  it.each(['osm', 'dark'] as const)(
    'rejects %s prefetch before starting a job or fetching',
    async (basemapId) => {
      const fetchImpl = vi.fn();
      const { downloader } = makeDownloader(fetchImpl);
      await expect(
        downloader.start({
          bounds: tinyBounds,
          minZoom: 14,
          maxZoom: 14,
          basemapId,
        }),
      ).rejects.toThrow('viewport caching only');
      expect(downloader.listActive()).toEqual([]);
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );

  it('completes a small region download', async () => {
    const png = Buffer.from([1, 2, 3, 4]);
    const fetchImpl = vi.fn(() => Promise.resolve(new Response(png, { status: 200 })));
    const { downloader, onDone } = makeDownloader(fetchImpl);
    const est = downloader.estimate({
      bounds: tinyBounds,
      minZoom: 14,
      maxZoom: 14,
      basemapId: 'usgs-topo',
    });
    expect(est.withinCaps).toBe(true);
    expect(est.tileCount).toBeGreaterThan(0);
    const jobId = await downloader.start({
      bounds: tinyBounds,
      minZoom: 14,
      maxZoom: 14,
      basemapId: 'usgs-topo',
    });
    await vi.waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(onDone.mock.calls[0][0].jobId).toBe(jobId);
    expect(onDone.mock.calls[0][0].completed).toBeGreaterThan(0);
  });

  it('cancels an active job id', async () => {
    const fetchImpl = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          setTimeout(() => {
            resolve(new Response(Buffer.from([1]), { status: 200 }));
          }, 50);
        }),
    );
    const { downloader, onDone } = makeDownloader(fetchImpl);
    const jobId = await downloader.start({
      bounds: tinyBounds,
      minZoom: 10,
      maxZoom: 12,
      basemapId: 'usgs-topo',
    });
    expect(downloader.cancel(jobId)).toBe(true);
    await vi.waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(onDone.mock.calls[0][0].cancelled).toBe(true);
  });

  it('pauses when offline mid-job and resumes after debounce', async () => {
    online = false;
    const fetchImpl = vi.fn(() => Promise.resolve(new Response(Buffer.from([9]), { status: 200 })));
    const { downloader, onProgress, onDone } = makeDownloader(fetchImpl);
    void downloader.start({
      bounds: tinyBounds,
      minZoom: 14,
      maxZoom: 14,
      basemapId: 'usgs-topo',
    });
    await vi.waitFor(() => {
      expect(onProgress.mock.calls.some((c) => (c[0] as { paused: boolean }).paused)).toBe(true);
    });
    online = true;
    await vi.waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(fetchImpl).toHaveBeenCalled();
  });

  it('cancels an offline-paused job and reports cancelled onDone', async () => {
    online = false;
    const fetchImpl = vi.fn(() => Promise.resolve(new Response(Buffer.from([1]), { status: 200 })));
    const { downloader, onProgress, onDone } = makeDownloader(fetchImpl);
    const jobId = await downloader.start({
      bounds: tinyBounds,
      minZoom: 14,
      maxZoom: 14,
      basemapId: 'usgs-topo',
    });
    await vi.waitFor(() => {
      expect(onProgress.mock.calls.some((c) => (c[0] as { paused: boolean }).paused)).toBe(true);
    });
    expect(downloader.cancel(jobId)).toBe(true);
    await vi.waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(onDone.mock.calls[0][0]).toMatchObject({ jobId, cancelled: true });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('downloads attested custom XYZ via main-side template only', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const fetchImpl = vi.fn((input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      expect(url).toMatch(/^https:\/\/tiles\.example\.org\/\d+\/\d+\/\d+\.png$/);
      return Promise.resolve(new Response(png, { status: 200 }));
    });
    const { downloader, onDone } = makeDownloader(fetchImpl, {
      ...customXyzFetchDeps(fetchImpl),
      getCustomXyzSource: (id) =>
        Promise.resolve(
          id === 'xyz-0123456789ab'
            ? {
                kind: 'xyz' as const,
                allowOfflineDownload: true,
                urlTemplate: 'https://tiles.example.org/{z}/{x}/{y}.png',
              }
            : null,
        ),
    });
    await downloader.start({
      bounds: tinyBounds,
      minZoom: 14,
      maxZoom: 14,
      basemapId: 'xyz-0123456789ab',
    });
    await vi.waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(fetchImpl).toHaveBeenCalled();
    expect(onDone.mock.calls[0][0].completed).toBeGreaterThan(0);
  });

  it('rejects oversized custom XYZ tile bodies during region download', async () => {
    const huge = new Uint8Array(3 * 1024 * 1024);
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        new Response(huge, {
          status: 200,
          headers: { 'Content-Length': String(huge.byteLength) },
        }),
      ),
    );
    const { downloader, onDone } = makeDownloader(fetchImpl, {
      ...customXyzFetchDeps(fetchImpl),
      getCustomXyzSource: () =>
        Promise.resolve({
          kind: 'xyz' as const,
          allowOfflineDownload: true,
          urlTemplate: 'https://tiles.example.org/{z}/{x}/{y}.png',
        }),
    });
    await downloader.start({
      bounds: tinyBounds,
      minZoom: 14,
      maxZoom: 14,
      basemapId: 'xyz-0123456789ab',
    });
    await vi.waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(onDone.mock.calls[0][0].failed).toBeGreaterThan(0);
    expect(onDone.mock.calls[0][0].completed).toBe(0);
  });

  it('does not fetch custom XYZ when the host resolves to a private address', async () => {
    const fetchImpl = vi.fn();
    const { downloader, onDone } = makeDownloader(fetchImpl, {
      fetchValidatedCustomXyzTile: (url, init, resolveHost) =>
        fetchValidatedCustomXyzTile(url, init, resolveHost),
      resolveHost: () => Promise.resolve(['127.0.0.1']),
      getCustomXyzSource: () =>
        Promise.resolve({
          kind: 'xyz' as const,
          allowOfflineDownload: true,
          urlTemplate: 'https://tiles.example.org/{z}/{x}/{y}.png',
        }),
    });
    await downloader.start({
      bounds: tinyBounds,
      minZoom: 14,
      maxZoom: 14,
      basemapId: 'xyz-0123456789ab',
    });
    await vi.waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(onDone.mock.calls[0][0].failed).toBeGreaterThan(0);
  });

  it('rejects custom XYZ without offline attestation before fetching', async () => {
    const fetchImpl = vi.fn();
    const { downloader } = makeDownloader(fetchImpl, {
      getCustomXyzSource: () =>
        Promise.resolve({
          kind: 'xyz' as const,
          allowOfflineDownload: false,
          urlTemplate: 'https://tiles.example.org/{z}/{x}/{y}.png',
        }),
    });
    await expect(
      downloader.start({
        bounds: tinyBounds,
        minZoom: 14,
        maxZoom: 14,
        basemapId: 'xyz-0123456789ab',
      }),
    ).rejects.toThrow('viewport caching only');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(downloader.listActive()).toEqual([]);
  });

  it('aborts custom XYZ region download when actual bytes exceed the estimate budget', async () => {
    // Minimal PNG magic so sniffRasterTileMime accepts the body; pad past a tiny job budget.
    const chunk = Buffer.alloc(64 * 1024, 0);
    chunk[0] = 0x89;
    chunk[1] = 0x50;
    chunk[2] = 0x4e;
    chunk[3] = 0x47;
    const fetchImpl = vi.fn(() =>
      Promise.resolve(
        new Response(chunk, {
          status: 200,
          headers: { 'Content-Length': String(chunk.byteLength) },
        }),
      ),
    );
    const { downloader, onDone } = makeDownloader(fetchImpl, {
      ...customXyzFetchDeps(fetchImpl),
      // First tile body alone exceeds this budget → cancel before putCachedTile.
      customJobMaxBytes: 32 * 1024,
      getCustomXyzSource: () =>
        Promise.resolve({
          kind: 'xyz' as const,
          allowOfflineDownload: true,
          urlTemplate: 'https://tiles.example.org/{z}/{x}/{y}.png',
        }),
    });
    await downloader.start({
      bounds: tinyBounds,
      minZoom: 14,
      maxZoom: 14,
      basemapId: 'xyz-0123456789ab',
    });
    await vi.waitFor(() => {
      expect(onDone).toHaveBeenCalled();
    });
    expect(onDone.mock.calls[0][0].cancelled).toBe(true);
    expect(onDone.mock.calls[0][0].bytes).toBe(0);
    expect(onDone.mock.calls[0][0].completed).toBe(0);
  });
});
