import type { FileHandle } from 'node:fs/promises';
import fs from 'node:fs/promises';
import zlib from 'node:zlib';

import {
  Compression,
  type PMTiles,
  PMTiles as PmtilesArchive,
  type RangeResponse,
  SharedPromiseCache,
  type Source,
  TileType,
} from 'pmtiles';

import {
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
    const available = Math.max(0, this.size - offset);
    const toRead = Math.min(length, available);
    const buffer = Buffer.alloc(toRead);
    if (toRead > 0) {
      const { bytesRead } = await this.handle.read(buffer, 0, toRead, offset);
      if (bytesRead === 0) {
        throw new PmtilesError('pmtiles_invalid', 'Unexpected end of PMTiles archive');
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
    handle = await fs.open(realPath, 'r');
  } catch {
    throw new PmtilesError('io', 'Cannot open archive');
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new PmtilesError('pmtiles_invalid', 'Not a file');
    if (stat.size <= 0 || stat.size > PMTILES_MAX_BYTES) {
      throw new PmtilesError('pmtiles_too_large', 'Archive exceeds PMTiles import limit');
    }
    const source = new NodeFileSource(handle, realPath, stat.size);
    const cache = new SharedPromiseCache(100, false, decompressPmtiles);
    const archive = new PmtilesArchive(source, cache, decompressPmtiles);
    return { handle, archive, size: stat.size };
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

/** Find any tile in the archive whose magic bytes we recognise (tileType Unknown fallback). */
async function sniffSampleTile(
  archive: PMTiles,
  minZoom: number,
  maxZoom: number,
  center: CustomMapSourceCenter | undefined,
): Promise<'png' | 'jpg' | 'webp' | null> {
  const zooms = new Set<number>();
  for (let z = minZoom; z <= Math.min(maxZoom, minZoom + 2); z += 1) zooms.add(z);
  zooms.add(maxZoom);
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

/**
 * Validate a PMTiles archive without trusting it: real path, regular file, size cap, spec version 3,
 * raster tile type, and a readable header/metadata. The archive is opened read-only and closed.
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
    const bounds = boundsFromHeader(header);
    const center = centerFromHeader(header);
    let format = formatFromTileType(header.tileType);
    if (!format) {
      format = await sniffSampleTile(opened.archive, header.minZoom, header.maxZoom, center);
    }
    if (!format) {
      throw new PmtilesError('pmtiles_vector', 'No PNG/JPEG/WebP tile found in archive');
    }
    const metadata = await opened.archive.getMetadata().catch(() => null);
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

  async getTile(filePath: string, z: number, x: number, y: number): Promise<Buffer | null> {
    let opened: OpenArchive;
    try {
      opened = await this.getArchive(filePath);
      const tile = await opened.archive.getZxy(z, x, y);
      if (!tile || tile.data.byteLength === 0) return null;
      if (tile.data.byteLength > CUSTOM_TILE_MAX_BYTES) {
        throw new PmtilesError('pmtiles_invalid', 'Tile exceeds per-tile size limit');
      }
      return Buffer.from(tile.data);
    } catch (error: unknown) {
      // A moved/replaced archive must not stay cached as a rejected promise.
      if (this.archives.has(filePath)) {
        const pending = this.archives.get(filePath);
        this.archives.delete(filePath);
        void pending?.then((entry) => entry.handle.close().catch(() => {}));
      }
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
