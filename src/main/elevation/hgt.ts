import { lookup } from 'dns/promises';
import { createReadStream, createWriteStream } from 'fs';
import fs from 'fs/promises';
import { Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { fetch as undiciFetch } from 'undici';
import { createGunzip } from 'zlib';

import { joinUnderRoot } from '@/shared/pathUnderRoot';
import { MS_PER_SECOND } from '@/shared/timeConstants';

import { sanitizeLogMessage } from '../log-service';
import { createPinnedPublicAgent, isGlobalPublicAddress } from '../pinnedPublicConnect';

/** Approx uncompressed SRTM1 tile size (3601² × 2 bytes). */
export const HGT_TILE_BYTES = 3601 * 3601 * 2;
const HGT_SIDE = 3601;
/** ~25 MiB gzipped tiles need headroom on slow links (60s was too short). */
const HGT_FETCH_TIMEOUT_MS = 3 * 60 * MS_PER_SECOND;
const HGT_MAX_BYTES = HGT_TILE_BYTES + 64 * 1024; // gzip overhead headroom after inflate check

export const ALLOWED_HGT_HOSTS = new Set(['s3.amazonaws.com']);

let hgtPartialSeq = 0;
const inFlightDownloads = new Map<string, Promise<boolean>>();

/** Streaming byte-cap transform that aborts mid-stream before exceeding `maxBytes`. */
function createByteLimitTransform(maxBytes: number, label: string): Transform {
  let received = 0;
  return new Transform({
    transform(chunk: Buffer | Uint8Array | string, _encoding, callback) {
      const len = typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.byteLength;
      received += len;
      if (received > maxBytes) {
        callback(new Error(`${label} exceeded max size (${maxBytes} bytes)`));
        return;
      }
      callback(null, chunk);
    },
  });
}

/** SRTM tile name for a lat/lon (e.g. N39W105). */
export function hgtTileName(lat: number, lon: number): string {
  const latFloor = Math.floor(lat);
  const lonFloor = Math.floor(lon);
  const ns = latFloor >= 0 ? 'N' : 'S';
  const ew = lonFloor >= 0 ? 'E' : 'W';
  const latAbs = Math.abs(latFloor).toString().padStart(2, '0');
  const lonAbs = Math.abs(lonFloor).toString().padStart(3, '0');
  return `${ns}${latAbs}${ew}${lonAbs}`;
}

/** Directory prefix used by Mapzen/AWS skadi layout (e.g. N39). */
export function hgtTileDir(tileName: string): string {
  return tileName.slice(0, 3);
}

export function hgtRemoteUrl(tileName: string): string {
  const dir = hgtTileDir(tileName);
  return `https://s3.amazonaws.com/elevation-tiles-prod/skadi/${dir}/${tileName}.hgt.gz`;
}

/** All unique HGT tile names covering a bounding box (inclusive). */
export function hgtTilesForBounds(bounds: {
  south: number;
  west: number;
  north: number;
  east: number;
}): string[] {
  const lat0 = Math.floor(bounds.south);
  const lat1 = Math.floor(bounds.north);
  const lon0 = Math.floor(bounds.west);
  const lon1 = Math.floor(bounds.east);
  const names = new Set<string>();
  for (let lat = lat0; lat <= lat1; lat++) {
    for (let lon = lon0; lon <= lon1; lon++) {
      // Sample a point inside the degree cell so floor naming matches.
      names.add(hgtTileName(lat + 0.001, lon + 0.001));
    }
  }
  return [...names].sort();
}

function hgtPath(cacheDir: string, tileName: string): string {
  return joinUnderRoot(cacheDir, 'hgt', `${tileName}.hgt`);
}

export async function hgtTileExists(cacheDir: string, tileName: string): Promise<boolean> {
  try {
    const st = await fs.stat(hgtPath(cacheDir, tileName));
    return st.isFile() && st.size >= HGT_TILE_BYTES;
  } catch (e: unknown) {
    console.debug(
      '[main/elevation/hgt] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );

    return false;
  }
}

export async function listHgtTiles(
  cacheDir: string,
): Promise<{ count: number; bytes: number; names: string[] }> {
  const dir = joinUnderRoot(cacheDir, 'hgt');
  let names: string[];
  try {
    names = (await fs.readdir(dir)).filter((n) => n.endsWith('.hgt'));
  } catch (e: unknown) {
    console.debug(
      '[main/elevation/hgt] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );

    return { count: 0, bytes: 0, names: [] };
  }
  let bytes = 0;
  for (const name of names) {
    try {
      bytes += (await fs.stat(joinUnderRoot(dir, name))).size;
    } catch (e: unknown) {
      console.debug(
        '[main/elevation/hgt] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
  }
  return { count: names.length, bytes, names: names.map((n) => n.replace(/\.hgt$/, '')) };
}

function hgtSampleOffset(lat: number, lon: number): number | null {
  const latFloor = Math.floor(lat);
  const lonFloor = Math.floor(lon);
  const row = Math.round((latFloor + 1 - lat) * (HGT_SIDE - 1));
  const col = Math.round((lon - lonFloor) * (HGT_SIDE - 1));
  if (row < 0 || row >= HGT_SIDE || col < 0 || col >= HGT_SIDE) return null;
  return (row * HGT_SIDE + col) * 2;
}

export interface HgtElevationReader {
  read(lat: number, lon: number): Promise<number | null>;
  close(): Promise<void>;
}

/**
 * Open HGT tiles once and read 2-byte samples by offset (avoids full-tile reloads).
 */
export function createHgtElevationReader(cacheDir: string): HgtElevationReader {
  const handles = new Map<string, { fh: Awaited<ReturnType<typeof fs.open>>; size: number }>();

  return {
    async read(lat, lon) {
      const offset = hgtSampleOffset(lat, lon);
      if (offset == null) return null;
      const tileName = hgtTileName(lat, lon);
      const file = hgtPath(cacheDir, tileName);
      let entry = handles.get(file);
      if (!entry) {
        try {
          const fh = await fs.open(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
          const st = await fh.stat();
          if (st.size < HGT_TILE_BYTES) {
            await fh.close().catch((e: unknown) => {
              console.debug(
                '[main/elevation/hgt] catch:',
                sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
              );
            });
            return null;
          }
          entry = { fh, size: st.size };
          handles.set(file, entry);
        } catch (e: unknown) {
          console.debug(
            '[main/elevation/hgt] catch:',
            sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
          );

          return null;
        }
      }
      if (offset + 2 > entry.size) return null;
      const buf = Buffer.alloc(2);
      const { bytesRead } = await entry.fh.read(buf, 0, 2, offset);
      if (bytesRead < 2) return null;
      const value = buf.readInt16BE(0);
      if (value === -32768) return null; // SRTM void
      return value;
    },
    async close() {
      for (const { fh } of handles.values()) {
        await fh.close().catch((e: unknown) => {
          console.debug(
            '[main/elevation/hgt] catch:',
            sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
          );
        });
      }
      handles.clear();
    },
  };
}

/**
 * Read elevation (meters) from a local SRTM1 HGT file.
 * Returns null for voids (0x8000) or missing/corrupt tiles.
 */
export async function readHgtElevation(
  cacheDir: string,
  lat: number,
  lon: number,
): Promise<number | null> {
  const reader = createHgtElevationReader(cacheDir);
  try {
    return await reader.read(lat, lon);
  } finally {
    await reader.close();
  }
}

function hgtFetchSignal(caller?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(HGT_FETCH_TIMEOUT_MS);
  if (!caller) return timeout;
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([caller, timeout]);
  }
  // Fallback: prefer caller; timeout alone would ignore cancel.
  return caller;
}

async function resolvePublicAddress(host: string): Promise<string | null> {
  const records = await lookup(host, { all: true });
  const addr = records.map((r) => r.address).find((a) => isGlobalPublicAddress(a));
  return addr ?? null;
}

export interface HgtDownloadDeps {
  fetchImpl?: (input: string, init?: RequestInit & { dispatcher?: unknown }) => Promise<Response>;
  getAppVersion: () => string;
  signal?: AbortSignal;
}

/** Download and gunzip one HGT tile into the cache. */
export async function downloadHgtTile(
  cacheDir: string,
  tileName: string,
  deps: HgtDownloadDeps,
): Promise<boolean> {
  if (!/^[NS]\d{2}[EW]\d{3}$/.test(tileName)) return false;
  const dest = hgtPath(cacheDir, tileName);
  const existing = inFlightDownloads.get(dest);
  if (existing && !deps.signal?.aborted) {
    return existing;
  }

  const run = downloadHgtTileOnce(cacheDir, tileName, dest, deps).finally(() => {
    if (inFlightDownloads.get(dest) === run) {
      inFlightDownloads.delete(dest);
    }
  });
  inFlightDownloads.set(dest, run);
  return run;
}

async function downloadHgtTileOnce(
  cacheDir: string,
  tileName: string,
  dest: string,
  deps: HgtDownloadDeps,
): Promise<boolean> {
  const destDir = joinUnderRoot(cacheDir, 'hgt');
  await fs.mkdir(destDir, { recursive: true });
  if (await hgtTileExists(cacheDir, tileName)) return true;

  const url = hgtRemoteUrl(tileName);
  const suffix = `${process.pid}-${++hgtPartialSeq}`;
  const tmpGz = joinUnderRoot(destDir, `${tileName}.hgt.gz.partial-${suffix}`);
  const tmpHgt = joinUnderRoot(destDir, `${tileName}.hgt.partial-${suffix}`);
  const signal = hgtFetchSignal(deps.signal);

  try {
    let response: Response;
    if (deps.fetchImpl) {
      response = await deps.fetchImpl(url, {
        method: 'GET',
        headers: {
          Accept: 'application/gzip,application/octet-stream,*/*',
          'User-Agent': `mesh-client/${deps.getAppVersion()} (+https://github.com/Colorado-Mesh/mesh-client)`,
        },
        signal,
      });
    } else {
      const parsed = new URL(url);
      if (!ALLOWED_HGT_HOSTS.has(parsed.hostname.toLowerCase())) return false;
      const publicAddr = await resolvePublicAddress(parsed.hostname);
      if (!publicAddr) return false;
      const agent = createPinnedPublicAgent(parsed, publicAddr);
      try {
        response = (await undiciFetch(url, {
          method: 'GET',
          headers: {
            Accept: 'application/gzip,application/octet-stream,*/*',
            'User-Agent': `mesh-client/${deps.getAppVersion()} (+https://github.com/Colorado-Mesh/mesh-client)`,
          },
          signal,
          dispatcher: agent,
          redirect: 'manual',
        })) as unknown as Response;
      } finally {
        void agent.close().catch((e: unknown) => {
          console.debug(
            '[main/elevation/hgt] catch:',
            sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
          );
        });
      }
    }

    if (!response.ok || !response.body) {
      await response.body?.cancel?.().catch((e: unknown) => {
        console.debug(
          '[main/elevation/hgt] catch:',
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
        );
      });
      console.warn(
        'mcL0027 [elevation] HGT download HTTP ' +
          String(response.status) +
          ' ' +
          sanitizeLogMessage(tileName),
      );
      return false;
    }

    // Stream gzip body and gunzip with live byte caps so oversized / gzip-bomb streams abort mid-stream.
    const body = response.body as unknown as NodeJS.ReadableStream;
    await pipeline(
      body,
      createByteLimitTransform(HGT_MAX_BYTES, 'HGT download'),
      createWriteStream(tmpGz),
      { signal },
    );
    await pipeline(
      createReadStream(tmpGz),
      createGunzip(),
      createByteLimitTransform(HGT_MAX_BYTES, 'HGT gunzip'),
      createWriteStream(tmpHgt),
      { signal },
    );
    const st = await fs.stat(tmpHgt);
    if (st.size < HGT_TILE_BYTES || st.size > HGT_MAX_BYTES) {
      await fs.unlink(tmpHgt).catch((e: unknown) => {
        console.debug(
          '[main/elevation/hgt] catch:',
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
        );
      });
      return false;
    }
    await fs.rename(tmpHgt, dest);
    return true;
  } catch (err) {
    console.warn(
      'mcL0028 [elevation] HGT download failed ' +
        sanitizeLogMessage(tileName) +
        ' ' +
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    return false;
  } finally {
    await fs.unlink(tmpGz).catch((e: unknown) => {
      console.debug(
        '[main/elevation/hgt] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    });
    await fs.unlink(tmpHgt).catch((e: unknown) => {
      console.debug(
        '[main/elevation/hgt] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    });
  }
}
