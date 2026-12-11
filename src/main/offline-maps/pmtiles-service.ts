import type { FileHandle } from 'node:fs/promises';
import fs from 'node:fs/promises';
import zlib from 'node:zlib';

import {
  bytesToHeader,
  type Cache,
  Compression,
  type DecompressFunc,
  type Entry,
  type Header,
  type PMTiles,
  PMTiles as PmtilesArchive,
  type RangeResponse,
  readVarint,
  type Source,
  tileIdToZxy,
  TileType,
} from 'pmtiles';

import {
  CUSTOM_MAP_MAX_ZOOM,
  CUSTOM_MAP_UI_MAX_ZOOM,
  CUSTOM_TILE_MAX_BYTES,
  type CustomMapSourceBounds,
  type CustomMapSourceCenter,
  PMTILES_DECOMPRESS_MAX_BYTES,
  PMTILES_MAX_BYTES,
  PMTILES_READ_MAX_BYTES,
} from '@/shared/offlineMaps/customMapSources';

export type PmtilesErrorCode =
  | 'pmtiles_invalid'
  | 'pmtiles_vector'
  | 'pmtiles_unsupported_compression'
  | 'pmtiles_too_large'
  | 'io';

export class PmtilesError extends Error {
  constructor(
    readonly code: PmtilesErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PmtilesError';
  }
}

export interface PmtilesInspection {
  name: string | null;
  attribution: string | null;
  format: 'png' | 'jpg' | 'webp';
  minZoom: number;
  maxZoom: number;
  fileBytes: number;
  bounds?: CustomMapSourceBounds;
  center?: CustomMapSourceCenter;
}

function unsupportedCompression(compression: Compression): PmtilesError {
  return new PmtilesError(
    'pmtiles_unsupported_compression',
    `Unsupported PMTiles compression: ${compression}`,
  );
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

type ZlibRun = (
  input: Buffer,
  options: { maxOutputLength: number },
  cb: (error: Error | null, result: Uint8Array) => void,
) => void;

function inflateWith(operation: ZlibRun, input: Buffer): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    operation(input, { maxOutputLength: PMTILES_DECOMPRESS_MAX_BYTES }, (error, result) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(toArrayBuffer(result));
    });
  });
}

/** PMTiles decompressor backed by Node zlib; directories and tiles share the same code path. */
async function decompressPmtiles(
  buffer: ArrayBuffer,
  compression: Compression,
): Promise<ArrayBuffer> {
  const input = Buffer.from(new Uint8Array(buffer));
  if (compression === Compression.None || compression === Compression.Unknown) {
    return toArrayBuffer(input);
  }
  if (compression === Compression.Gzip) {
    return inflateWith(zlib.gunzip, input);
  }
  if (compression === Compression.Brotli) {
    return inflateWith(zlib.brotliDecompress, input);
  }
  if (compression === Compression.Zstd) {
    const zstd = (zlib as unknown as { zstdDecompress?: ZlibRun }).zstdDecompress;
    if (typeof zstd === 'function') return inflateWith(zstd, input);
    throw unsupportedCompression(compression);
  }
  throw unsupportedCompression(compression);
}

const MAX_DIRECTORY_ENTRIES = 250_000;
const MAX_RETAINED_DIRECTORY_ENTRIES = 1_000_000;
const DIRECTORY_CACHE_MAX = 64;
const PMTILES_MAGIC = Buffer.from('PMTiles', 'latin1');

function parseDirectory(buffer: ArrayBuffer): Entry[] {
  const pos = { buf: new Uint8Array(buffer), pos: 0 };
  const count = readVarint(pos);
  if (!Number.isSafeInteger(count) || count < 0 || count > MAX_DIRECTORY_ENTRIES) {
    throw new PmtilesError('pmtiles_invalid', 'PMTiles directory entry count exceeds cap');
  }
  const entries: Entry[] = new Array<Entry>(count);
  const tileIds = new Array<number>(count);
  let lastTileId = 0;
  for (let i = 0; i < count; i += 1) {
    lastTileId += readVarint(pos);
    tileIds[i] = lastTileId;
    entries[i] = { tileId: lastTileId, offset: 0, length: 0, runLength: 1 };
  }
  for (let i = 0; i < count; i += 1) entries[i].runLength = readVarint(pos);
  for (let i = 0; i < count; i += 1) entries[i].length = readVarint(pos);
  for (let i = 0; i < count; i += 1) {
    const rawOffset = readVarint(pos);
    const entry = entries[i];
    entry.offset =
      rawOffset === 0 && i > 0
        ? (entries[i - 1].offset ?? 0) + (entries[i - 1].length ?? 0)
        : rawOffset - 1;
  }
  return entries;
}

/**
 * One cache shared by every open reader so retained directory entries are budgeted across all
 * archives, not per reader. Keys include the real path and header etag.
 */
class BoundedDirectoryCache implements Cache {
  private readonly headers = new Map<string, { lastUsed: number; data: Header }>();
  private readonly directories = new Map<string, { lastUsed: number; entries: Entry[] }>();
  private counter = 1;
  private retainedEntries = 0;

  constructor(private readonly decompress: DecompressFunc) {}

  private evictOldestDirectory(): boolean {
    let oldestKey: string | null = null;
    let oldest = Number.POSITIVE_INFINITY;
    for (const [key, value] of this.directories) {
      if (value.lastUsed < oldest) {
        oldest = value.lastUsed;
        oldestKey = key;
      }
    }
    if (oldestKey == null) return false;
    const removed = this.directories.get(oldestKey);
    this.retainedEntries -= removed?.entries.length ?? 0;
    this.directories.delete(oldestKey);
    return true;
  }

  private prune(): void {
    while (this.directories.size > DIRECTORY_CACHE_MAX) {
      if (!this.evictOldestDirectory()) break;
    }
  }

  async getHeader(source: Source): Promise<Header> {
    const key = source.getKey();
    const cached = this.headers.get(key);
    if (cached) return cached.data;
    const response = await source.getBytes(0, 16_384);
    const bytes = new Uint8Array(response.data);
    if (bytes.length < PMTILES_MAGIC.length) {
      throw new PmtilesError('pmtiles_invalid', 'PMTiles archive is too short');
    }
    for (let i = 0; i < PMTILES_MAGIC.length; i += 1) {
      if (bytes[i] !== PMTILES_MAGIC[i]) {
        throw new PmtilesError('pmtiles_invalid', 'Wrong PMTiles magic');
      }
    }
    const header = bytesToHeader(response.data, response.etag);
    this.headers.set(key, { lastUsed: this.counter++, data: header });
    return header;
  }

  async getDirectory(
    source: Source,
    offset: number,
    length: number,
    header: Header,
    signal?: AbortSignal,
  ): Promise<Entry[]> {
    const key = `${source.getKey()}|${header.etag ?? ''}|${offset}|${length}`;
    const cached = this.directories.get(key);
    if (cached) {
      cached.lastUsed = this.counter++;
      return cached.entries;
    }
    const response = await source.getBytes(offset, length, signal, header.etag);
    const raw = await this.decompress(response.data, header.internalCompression);
    const entries = parseDirectory(raw);
    this.directories.set(key, { lastUsed: this.counter++, entries });
    this.retainedEntries += entries.length;
    while (this.retainedEntries > MAX_RETAINED_DIRECTORY_ENTRIES) {
      if (!this.evictOldestDirectory()) break;
    }
    this.prune();
    return entries;
  }

  invalidate(source: Source): Promise<void> {
    this.headers.delete(source.getKey());
    const prefix = `${source.getKey()}|`;
    for (const key of [...this.directories.keys()]) {
      if (key.startsWith(prefix)) {
        this.retainedEntries -= this.directories.get(key)?.entries.length ?? 0;
        this.directories.delete(key);
      }
    }
    return Promise.resolve();
  }
}

/** Shared by every archive so the directory budget is process-wide. */
let sharedDirectoryCache: BoundedDirectoryCache | null = null;

function getDirectoryCache(): BoundedDirectoryCache {
  sharedDirectoryCache ??= new BoundedDirectoryCache(decompressPmtiles);
  return sharedDirectoryCache;
}

/** `Source` over an open file handle; range reads are bounded and never seek past EOF. */
class NodeFileSource implements Source {
  constructor(
    private readonly handle: FileHandle,
    private readonly key: string,
    private readonly size: number,
  ) {}

  getKey(): string {
    return this.key;
  }

  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(length) ||
      length < 0
    ) {
      throw new PmtilesError('pmtiles_invalid', 'Invalid PMTiles range');
    }
    if (length > PMTILES_READ_MAX_BYTES) {
      throw new PmtilesError('pmtiles_invalid', 'PMTiles range exceeds read limit');
    }
    // PMTiles probes the header with a 16 KiB read that legitimately returns less for a small
    // archive. Every other read must be complete or the tile/directory would be silently truncated.
    const isHeaderProbe = offset === 0 && length >= 16_384;
    const available = Math.max(0, this.size - offset);
    if (!isHeaderProbe && available < length) {
      throw new PmtilesError('pmtiles_invalid', 'Unexpected end of PMTiles archive');
    }
    const toRead = Math.min(length, available);
    const buffer = Buffer.alloc(toRead);
    if (toRead > 0) {
      const { bytesRead } = await this.handle.read(buffer, 0, toRead, offset);
      if (bytesRead === 0) {
        throw new PmtilesError('pmtiles_invalid', 'Unexpected end of PMTiles archive');
      }
      if (bytesRead < toRead && !isHeaderProbe) {
        throw new PmtilesError('pmtiles_invalid', 'Incomplete PMTiles read');
      }
      return {
        data: buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + bytesRead),
      };
    }
    return { data: new ArrayBuffer(0) };
  }
}

interface OpenArchive {
  handle: FileHandle;
  archive: PMTiles;
  size: number;
  dev: number;
  ino: number;
}

async function openArchive(filePath: string): Promise<OpenArchive> {
  let realPath: string;
  try {
    realPath = await fs.realpath(filePath);
  } catch {
    throw new PmtilesError('io', 'Cannot resolve archive path');
  }
  let handle: FileHandle;
  try {
    // O_NONBLOCK keeps a FIFO swapped in after the preview from blocking the open (and the whole
    // libuv threadpool); fstat then rejects anything that is not a regular file before any read.
    handle = await fs.open(realPath, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0));
  } catch {
    throw new PmtilesError('io', 'Cannot open archive');
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new PmtilesError('pmtiles_invalid', 'Not a file');
    if (stat.size <= 0) throw new PmtilesError('pmtiles_invalid', 'Empty archive');
    if (stat.size > PMTILES_MAX_BYTES) {
      throw new PmtilesError('pmtiles_too_large', 'Archive exceeds PMTiles import limit');
    }
    const source = new NodeFileSource(handle, realPath, stat.size);
    const archive = new PmtilesArchive(source, getDirectoryCache(), decompressPmtiles);
    return { handle, archive, size: stat.size, dev: stat.dev, ino: stat.ino };
  } catch (error: unknown) {
    await handle.close().catch(() => {});
    throw error;
  }
}

function formatFromTileType(tileType: TileType): 'png' | 'jpg' | 'webp' | null {
  if (tileType === TileType.Png) return 'png';
  if (tileType === TileType.Jpeg) return 'jpg';
  if (tileType === TileType.Webp) return 'webp';
  return null;
}

function readMetadataString(metadata: unknown, key: string): string | null {
  if (!metadata || typeof metadata !== 'object') return null;
  const value = (metadata as Record<string, unknown>)[key];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function finiteCoordinate(value: number, min: number, max: number): boolean {
  return Number.isFinite(value) && value >= min && value <= max;
}

function boundsFromHeader(header: {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
}): CustomMapSourceBounds | undefined {
  if (
    !finiteCoordinate(header.minLon, -180, 180) ||
    !finiteCoordinate(header.maxLon, -180, 180) ||
    !finiteCoordinate(header.minLat, -90, 90) ||
    !finiteCoordinate(header.maxLat, -90, 90) ||
    header.minLon >= header.maxLon ||
    header.minLat >= header.maxLat
  ) {
    return undefined;
  }
  return {
    north: header.maxLat,
    south: header.minLat,
    east: header.maxLon,
    west: header.minLon,
  };
}

function centerFromHeader(header: {
  centerLon: number;
  centerLat: number;
  centerZoom: number;
  minZoom: number;
  maxZoom: number;
}): CustomMapSourceCenter | undefined {
  if (
    !finiteCoordinate(header.centerLon, -180, 180) ||
    !finiteCoordinate(header.centerLat, -90, 90)
  ) {
    return undefined;
  }
  const zoom = Math.min(header.maxZoom, Math.max(header.minZoom, Math.trunc(header.centerZoom)));
  return { lat: header.centerLat, lon: header.centerLon, zoom };
}

/** Find a raster tile by sampling indexed tile ids (bounded), then header-center tiles. */
async function sniffSampleTile(
  archive: PMTiles,
  header: Header,
  center: CustomMapSourceCenter | undefined,
): Promise<'png' | 'jpg' | 'webp' | null> {
  const tileIds: number[] = [];
  try {
    const entries = await getDirectoryCache().getDirectory(
      archive.source,
      header.rootDirectoryOffset,
      header.rootDirectoryLength,
      header,
    );
    const sampleCount = Math.min(24, entries.length);
    const seen = new Set<number>();
    for (let i = 0; i < sampleCount; i += 1) {
      const index =
        sampleCount <= 1 ? 0 : Math.floor((i * (entries.length - 1)) / (sampleCount - 1));
      const entry = entries[index];
      if (entry && !seen.has(entry.tileId)) {
        seen.add(entry.tileId);
        tileIds.push(entry.tileId);
      }
    }
  } catch {
    // catch-no-log-ok directory sampling is best effort; center sampling still runs
  }
  for (const tileId of tileIds) {
    const [z, x, y] = tileIdToZxy(tileId);
    const tile = await archive.getZxy(z, x, y).catch(() => undefined);
    if (!tile || tile.data.byteLength === 0) continue;
    const sniffed = sniffRaster(tile.data);
    if (sniffed) return sniffed;
  }
  const zooms = new Set<number>();
  for (let z = header.minZoom; z <= Math.min(header.maxZoom, header.minZoom + 2); z += 1) {
    zooms.add(z);
  }
  zooms.add(header.maxZoom);
  for (const z of zooms) {
    const n = 2 ** z;
    const lon = center?.lon ?? 0;
    const lat = center?.lat ?? 0;
    const x = Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n)));
    const latRad = (Math.max(-85.05112878, Math.min(85.05112878, lat)) * Math.PI) / 180;
    const y = Math.min(
      n - 1,
      Math.max(0, Math.floor(((1 - Math.asinh(Math.tan(latRad)) / Math.PI) / 2) * n)),
    );
    const tile = await archive.getZxy(z, x, y).catch(() => undefined);
    if (!tile || tile.data.byteLength === 0) continue;
    const sniffed = sniffRaster(tile.data);
    if (sniffed) return sniffed;
  }
  return null;
}

function sniffRaster(data: ArrayBuffer): 'png' | 'jpg' | 'webp' | null {
  const bytes = new Uint8Array(data);
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpg';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'webp';
  }
  return null;
}

/** Reject compression codes this build cannot decode (Zstd depends on the Node runtime). */
function assertSupportedCompression(compression: Compression, label: 'directory' | 'tile'): void {
  if (
    compression === Compression.None ||
    compression === Compression.Unknown ||
    compression === Compression.Gzip ||
    compression === Compression.Brotli
  ) {
    return;
  }
  if (compression === Compression.Zstd) {
    const zstd = (zlib as unknown as { zstdDecompress?: unknown }).zstdDecompress;
    if (typeof zstd === 'function') return;
  }
  throw new PmtilesError(
    'pmtiles_unsupported_compression',
    `Unsupported PMTiles ${label} compression: ${compression}`,
  );
}

function assertSupportedZoomRange(minZoom: number, maxZoom: number): void {
  const valid =
    Number.isInteger(minZoom) &&
    Number.isInteger(maxZoom) &&
    minZoom >= 0 &&
    minZoom <= CUSTOM_MAP_UI_MAX_ZOOM &&
    maxZoom >= 0 &&
    maxZoom <= CUSTOM_MAP_MAX_ZOOM &&
    minZoom <= maxZoom;
  if (!valid) {
    throw new PmtilesError('pmtiles_invalid', 'PMTiles archive has an unusable zoom range');
  }
}

/**
 * Validate a PMTiles archive without trusting it: real path, regular file, size cap, spec version 3,
 * raster tile type, zoom range, compression, and a readable header/metadata. Closed when done.
 */
export async function inspectPmtilesFile(filePath: string): Promise<PmtilesInspection> {
  const opened = await openArchive(filePath);
  try {
    const header = await opened.archive.getHeader();
    if (header.specVersion !== 3) {
      throw new PmtilesError('pmtiles_invalid', 'Unsupported PMTiles spec version');
    }
    if (
      header.tileType === TileType.Mvt ||
      header.tileType === TileType.Mlt ||
      header.tileType === TileType.Avif
    ) {
      throw new PmtilesError('pmtiles_vector', 'Only PNG/JPEG/WebP PMTiles are supported');
    }
    assertSupportedZoomRange(header.minZoom, header.maxZoom);
    assertSupportedCompression(header.internalCompression, 'directory');
    assertSupportedCompression(header.tileCompression, 'tile');
    const bounds = boundsFromHeader(header);
    const center = centerFromHeader(header);
    let format = formatFromTileType(header.tileType);
    if (!format) {
      format = await sniffSampleTile(opened.archive, header, center);
    }
    if (!format) {
      throw new PmtilesError('pmtiles_invalid', 'No PNG/JPEG/WebP tile found in archive');
    }
    // Unreadable metadata is not an empty name: fail the inspection instead of confirming it.
    const metadata = await opened.archive.getMetadata();
    return {
      name: readMetadataString(metadata, 'name'),
      attribution:
        readMetadataString(metadata, 'attribution') ?? readMetadataString(metadata, 'description'),
      format,
      minZoom: header.minZoom,
      maxZoom: header.maxZoom,
      fileBytes: opened.size,
      ...(bounds ? { bounds } : {}),
      ...(center ? { center } : {}),
    };
  } catch (error: unknown) {
    if (error instanceof PmtilesError) throw error;
    throw new PmtilesError(
      'pmtiles_invalid',
      error instanceof Error ? error.message : 'Unreadable PMTiles archive',
    );
  } finally {
    await opened.handle.close().catch(() => {});
  }
}

/** One open archive per real path; tiles are returned decompressed and size-capped. */
export class PmtilesReaderPool {
  private readonly archives = new Map<string, Promise<OpenArchive>>();

  private getArchive(filePath: string): Promise<OpenArchive> {
    let opened = this.archives.get(filePath);
    if (!opened) {
      opened = openArchive(filePath);
      this.archives.set(filePath, opened);
      void opened.catch(() => {
        if (this.archives.get(filePath) === opened) this.archives.delete(filePath);
      });
    }
    return opened;
  }

  private retire(filePath: string, pending: Promise<OpenArchive>): void {
    // Only evict the reader this request used; a newer reader may already own the path entry.
    if (this.archives.get(filePath) !== pending) return;
    this.archives.delete(filePath);
    void pending.then((entry) => entry.handle.close().catch(() => {}));
  }

  async getTile(filePath: string, z: number, x: number, y: number): Promise<Buffer | null> {
    const pending = this.getArchive(filePath);
    try {
      const opened = await pending;
      const stat = await fs.stat(filePath).catch(() => null);
      if (!stat || !stat.isFile() || stat.dev !== opened.dev || stat.ino !== opened.ino) {
        this.retire(filePath, pending);
        throw new PmtilesError('io', 'PMTiles archive is unavailable');
      }
      const tile = await opened.archive.getZxy(z, x, y);
      if (!tile || tile.data.byteLength === 0) return null;
      if (tile.data.byteLength > CUSTOM_TILE_MAX_BYTES) {
        throw new PmtilesError('pmtiles_invalid', 'Tile exceeds per-tile size limit');
      }
      return Buffer.from(tile.data);
    } catch (error: unknown) {
      // A moved/replaced archive must not stay cached as a rejected promise.
      this.retire(filePath, pending);
      throw error;
    }
  }

  async close(filePath: string): Promise<void> {
    const pending = this.archives.get(filePath);
    this.archives.delete(filePath);
    if (!pending) return;
    try {
      const opened = await pending;
      await opened.handle.close();
    } catch {
      // catch-no-log-ok close of an already-failed/closed handle
    }
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.archives.keys()].map((key) => this.close(key)));
  }
}

const pool = new PmtilesReaderPool();

export function readPmtilesTile(
  filePath: string,
  z: number,
  x: number,
  y: number,
): Promise<Buffer | null> {
  return pool.getTile(filePath, z, x, y);
}

export function closePmtilesFile(filePath: string): Promise<void> {
  return pool.close(filePath);
}

export function disposePmtilesReader(): Promise<void> {
  return pool.closeAll();
}
