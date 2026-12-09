// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import fsPromises from 'fs/promises';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TileCache } from './tile-cache';
import { createTileCache, parseTileCoords } from './tile-cache';

/** Resolve to `'done'`/`'timeout'` so a regressed eviction loop cannot hang the test run. */
async function settleWithin<T>(work: Promise<T>, ms = 2_000): Promise<'done' | 'timeout'> {
  return Promise.race([
    work.then(() => 'done' as const),
    new Promise<'timeout'>((resolve) => {
      setTimeout(() => {
        resolve('timeout');
      }, ms);
    }),
  ]);
}

describe('tile-cache', () => {
  const roots: string[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    const { rmSync } = await import('fs');
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  function makeCache(maxBytes = 1024 * 1024): TileCache {
    const root = mkdtempSync(path.join(tmpdir(), 'mesh-tile-cache-'));
    roots.push(root);
    return createTileCache(root, maxBytes);
  }

  it('accepts well-formed custom ids and applies a per-source quota with oldest-first eviction', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'mesh-tile-cache-'));
    roots.push(root);
    const cache = createTileCache(root, 1024 * 1024, 100);
    expect(parseTileCoords('xyz-0123456789ab', '3', '1', '1')).toMatchObject({ z: 3 });
    expect(parseTileCoords('xyz-0123456789ab/..', '3', '1', '1')).toBeNull();
    const custom = 'xyz-0123456789ab' as const;
    const tile = Buffer.alloc(40, 1);
    for (let x = 0; x < 3; x += 1) {
      await cache.putCachedTile({ basemapId: custom, z: 3, x, y: 0 }, tile);
      await new Promise((r) => setTimeout(r, 15));
    }
    await cache.putCachedTile({ basemapId: 'osm', z: 3, x: 0, y: 0 }, tile);
    // 3 × 40 = 120 B > 100 B quota → oldest custom tiles evicted down to ≤ 90 B; OSM untouched.
    expect(await cache.getCachedTile({ basemapId: custom, z: 3, x: 0, y: 0 })).toBeNull();
    expect(await cache.getCachedTile({ basemapId: custom, z: 3, x: 2, y: 0 })).not.toBeNull();
    expect(await cache.getCachedTile({ basemapId: 'osm', z: 3, x: 0, y: 0 })).not.toBeNull();
    await cache.clearSource(custom);
    expect(await cache.getCachedTile({ basemapId: custom, z: 3, x: 2, y: 0 })).toBeNull();
    expect((await cache.listCachedStats()).tileCount).toBe(1);
  });

  it('rejects traversal and overflow coords', () => {
    expect(parseTileCoords('osm', '14', '1', '../2')).toBeNull();
    expect(parseTileCoords('osm', '-1', '0', '0')).toBeNull();
    expect(parseTileCoords('evil', '1', '0', '0')).toBeNull();
    expect(parseTileCoords('osm', '1', '999', '0')).toBeNull();
  });

  it('round-trips put/get including retina', async () => {
    const cache = makeCache();
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    await cache.putCachedTile({ basemapId: 'osm', z: 3, x: 1, y: 2 }, png);
    await cache.putCachedTile({ basemapId: 'dark', z: 3, x: 1, y: 2, retina: true }, png);
    expect(await cache.getCachedTile({ basemapId: 'osm', z: 3, x: 1, y: 2 })).toEqual(png);
    expect(
      await cache.getCachedTile({ basemapId: 'dark', z: 3, x: 1, y: 2, retina: true }),
    ).toEqual(png);
    expect(await cache.getCachedTile({ basemapId: 'osm', z: 3, x: 1, y: 9 })).toBeNull();
  });

  it('persists manifest stats across reload', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'mesh-tile-cache-'));
    roots.push(root);
    const cache = createTileCache(root);
    await cache.putCachedTile({ basemapId: 'osm', z: 2, x: 0, y: 0 }, Buffer.alloc(10));
    const stats = await cache.listCachedStats();
    expect(stats.tileCount).toBe(1);
    expect(stats.diskBytes).toBe(10);

    const reloaded = createTileCache(root);
    const again = await reloaded.listCachedStats();
    expect(again.tileCount).toBe(1);
  });

  it('isolates new dark tiles from cached CARTO errors without deleting old regions or files', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'mesh-tile-cache-'));
    roots.push(root);
    const legacyDir = path.join(root, 'tile-cache', 'dark', '3', '1');
    mkdirSync(legacyDir, { recursive: true });
    const oldTile = path.join(legacyDir, '2.png');
    writeFileSync(oldTile, 'CARTO API KEY REQUIRED');
    const cache = createTileCache(root);
    const region = {
      id: 'saved-dark-region',
      basemapId: 'dark' as const,
      bounds: { north: 40, south: 39, east: -104, west: -105 },
      minZoom: 3,
      maxZoom: 3,
      completedAt: 1,
      tileCount: 1,
    };
    await cache.mutateManifest((m) => {
      m.regions.push(region);
    });
    const coords = { basemapId: 'dark' as const, z: 3, x: 1, y: 2 };
    expect(await cache.getCachedTile(coords)).toBeNull();
    const freshTile = Buffer.from('OSM tile');
    await cache.putCachedTile(coords, freshTile);
    expect(await cache.getCachedTile(coords)).toEqual(freshTile);
    expect(readFileSync(oldTile, 'utf8')).toBe('CARTO API KEY REQUIRED');
    expect((await cache.readManifest()).regions).toEqual([region]);
    expect((await cache.listCachedStats()).tileCount).toBe(2);
    expect(await createTileCache(root).getCachedTile(coords)).toEqual(freshTile);
  });

  it('evicts oldest tiles when over the byte budget', async () => {
    const cache = makeCache(30);
    await cache.putCachedTile({ basemapId: 'osm', z: 2, x: 0, y: 0 }, Buffer.alloc(20));
    await new Promise((r) => setTimeout(r, 20));
    await cache.putCachedTile({ basemapId: 'osm', z: 2, x: 0, y: 1 }, Buffer.alloc(20));
    const first = await cache.getCachedTile({ basemapId: 'osm', z: 2, x: 0, y: 0 });
    const second = await cache.getCachedTile({ basemapId: 'osm', z: 2, x: 0, y: 1 });
    // At least one may remain; total should be within budget after eviction (low-water ~90%).
    expect(Boolean(first) || Boolean(second)).toBe(true);
    const stats = await cache.listCachedStats();
    expect(stats.diskBytes).toBeLessThanOrEqual(30);
    expect(stats.diskBytes).toBeLessThanOrEqual(Math.floor(30 * 0.9));
  });

  it('clears all and per-source', async () => {
    const cache = makeCache();
    await cache.putCachedTile({ basemapId: 'osm', z: 1, x: 0, y: 0 }, Buffer.alloc(4));
    await cache.putCachedTile({ basemapId: 'dark', z: 1, x: 0, y: 0 }, Buffer.alloc(4));
    await cache.clearSource('osm');
    expect(await cache.getCachedTile({ basemapId: 'osm', z: 1, x: 0, y: 0 })).toBeNull();
    expect(await cache.getCachedTile({ basemapId: 'dark', z: 1, x: 0, y: 0 })).not.toBeNull();
    await cache.clearCache();
    expect(await cache.getCachedTile({ basemapId: 'dark', z: 1, x: 0, y: 0 })).toBeNull();
  });

  it('reconciles stale manifest stats instead of evicting forever over an empty cache', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'mesh-tile-cache-'));
    roots.push(root);
    const cacheDir = path.join(root, 'tile-cache');
    mkdirSync(cacheDir, { recursive: true });
    // Manifest left behind after tile files were removed outside the app (OS cleanup, restore).
    writeFileSync(
      path.join(cacheDir, 'manifest.json'),
      JSON.stringify({
        version: 1,
        lastUpdated: 1,
        sources: { osm: { tileCount: 500, diskBytes: 500_000 } },
        regions: [],
      }),
    );
    const cache = createTileCache(root, 1000);
    const result = await settleWithin(
      cache.putCachedTile({ basemapId: 'osm', z: 1, x: 0, y: 0 }, Buffer.alloc(64)),
    );
    expect(result).toBe('done');
    expect((await cache.listCachedStats()).diskBytes).toBeLessThanOrEqual(1000);
    expect((await cache.readManifest()).sources).toEqual({});
  });

  it('stops after one no-progress eviction pass when unlink keeps failing', async () => {
    const cache = makeCache(30);
    await cache.putCachedTile({ basemapId: 'osm', z: 2, x: 0, y: 0 }, Buffer.alloc(20));
    const unlink = vi
      .spyOn(fsPromises, 'unlink')
      .mockRejectedValue(
        Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }),
      );
    const result = await settleWithin(
      cache.putCachedTile({ basemapId: 'osm', z: 2, x: 0, y: 1 }, Buffer.alloc(20)),
    );
    expect(result).toBe('done');
    // Two tiles were attempted once each; the old loop retried them without bound.
    expect(unlink.mock.calls.length).toBe(2);
    expect((await cache.listCachedStats()).diskBytes).toBe(40);
  });

  it('recovers cleanly when manifest has sources: null or corrupt NaN stats (MAP-12)', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'mesh-tile-cache-'));
    roots.push(root);
    const cacheDir = path.join(root, 'tile-cache');
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(
      path.join(cacheDir, 'manifest.json'),
      JSON.stringify({ version: 1, lastUpdated: 1, sources: null, regions: [] }),
    );
    const cache = createTileCache(root, 1024);
    await cache.putCachedTile({ basemapId: 'osm', z: 1, x: 0, y: 0 }, Buffer.alloc(16));
    expect(await cache.listCachedStats()).toEqual({ tileCount: 1, diskBytes: 16 });

    // Corrupt non-numeric stats must not poison totalBytes to NaN.
    writeFileSync(
      path.join(cacheDir, 'manifest.json'),
      JSON.stringify({
        version: 1,
        lastUpdated: 1,
        sources: { osm: { tileCount: 'bad', diskBytes: null } },
        regions: [],
      }),
    );
    const reloaded = createTileCache(root, 1024);
    const stats = await reloaded.listCachedStats();
    expect(Number.isFinite(stats.diskBytes)).toBe(true);
    expect(stats.tileCount).toBe(1);
    expect(stats.diskBytes).toBe(16);
  });

  it('does not double-count tileCount when overwriting a 0-byte tile (MAP-12)', async () => {
    const cache = makeCache();
    const coords = { basemapId: 'osm' as const, z: 2, x: 0, y: 0 };
    await cache.putCachedTile(coords, Buffer.alloc(0));
    await cache.putCachedTile(coords, Buffer.alloc(24));
    expect(await cache.listCachedStats()).toEqual({ tileCount: 1, diskBytes: 24 });
  });
});
