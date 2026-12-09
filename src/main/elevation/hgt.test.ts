// @vitest-environment node
import { mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gzipSync } from 'zlib';

vi.mock('../log-service', async () => {
  const { sanitizeLogMessage } = await import('../sanitize-log-message');
  return { sanitizeLogMessage };
});

import { downloadHgtTile, HGT_TILE_BYTES, hgtTileDir, hgtTileName, hgtTilesForBounds } from './hgt';

describe('hgtTileName', () => {
  it('names northern and western cells', () => {
    expect(hgtTileName(39.7, -105.0)).toBe('N39W105');
    expect(hgtTileName(0.1, 0.1)).toBe('N00E000');
  });

  it('names southern and eastern cells', () => {
    expect(hgtTileName(-12.3, 45.2)).toBe('S13E045');
  });
});

describe('hgtTileDir', () => {
  it('uses the latitude prefix', () => {
    expect(hgtTileDir('N39W105')).toBe('N39');
  });
});

describe('hgtTilesForBounds', () => {
  it('covers each degree cell in the box', () => {
    const names = hgtTilesForBounds({
      south: 39.1,
      west: -106.2,
      north: 40.2,
      east: -104.8,
    });
    expect(names).toContain('N39W106');
    expect(names).toContain('N40W105');
    expect(names.length).toBeGreaterThanOrEqual(4);
  });
});

describe('downloadHgtTile hardening (MAP-11)', () => {
  const dirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const d of dirs.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  function makeTmpDir(): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'mesh-hgt-test-'));
    dirs.push(dir);
    return dir;
  }

  it('cancels response body on non-OK HTTP status', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cancel = vi.fn().mockResolvedValue(undefined);
    const cacheDir = makeTmpDir();
    const ok = await downloadHgtTile(cacheDir, 'N39W105', {
      getAppVersion: () => '1.0.0',
      fetchImpl: () =>
        Promise.resolve({
          ok: false,
          status: 404,
          body: { cancel },
        } as unknown as Response),
    });
    expect(ok).toBe(false);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalled();
  });

  it('aborts mid-stream when gzip decompression exceeds HGT_MAX_BYTES and cleans up partials', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cacheDir = makeTmpDir();
    // Highly compressible zero buffer slightly larger than HGT_MAX_BYTES (~26 MiB) compresses to ~25 KB.
    const oversizedGz = gzipSync(Buffer.alloc(HGT_TILE_BYTES + 256 * 1024));
    const ok = await downloadHgtTile(cacheDir, 'N39W105', {
      getAppVersion: () => '1.0.0',
      fetchImpl: () => Promise.resolve(new Response(oversizedGz, { status: 200 })),
    });
    expect(ok).toBe(false);
    expect(warn).toHaveBeenCalled();
    const hgtDir = path.join(cacheDir, 'hgt');
    expect(readdirSync(hgtDir)).toEqual([]);
  });

  it('deduplicates concurrent downloads for the same tile without colliding partials', async () => {
    const cacheDir = makeTmpDir();
    const validGz = gzipSync(Buffer.alloc(HGT_TILE_BYTES));
    const fetchImpl = vi.fn(() => Promise.resolve(new Response(validGz, { status: 200 })));
    const [a, b] = await Promise.all([
      downloadHgtTile(cacheDir, 'N39W105', { getAppVersion: () => '1.0.0', fetchImpl }),
      downloadHgtTile(cacheDir, 'N39W105', { getAppVersion: () => '1.0.0', fetchImpl }),
    ]);
    expect(a).toBe(true);
    expect(b).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(readdirSync(path.join(cacheDir, 'hgt'))).toEqual(['N39W105.hgt']);
  });
});
