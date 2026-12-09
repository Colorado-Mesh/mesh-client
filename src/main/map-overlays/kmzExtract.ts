/**
 * KMZ → temporary directory extract with zip-bomb / path-traversal guards.
 * Always uses `fs.mkdtempSync` under `os.tmpdir()` — never predictable temp paths.
 */
import { Unzip, type UnzipFile, UnzipInflate, UnzipPassThrough, unzipSync } from 'fflate';
import fs, { promises as fsp } from 'fs';
import os from 'os';
import path from 'path';

import {
  MAP_OVERLAY_KMZ_MAX_ENTRIES,
  MAP_OVERLAY_KMZ_MAX_UNCOMPRESSED_BYTES,
  MAP_OVERLAY_MAX_BYTES,
} from '@/shared/mapOverlays/types';
import { joinUnderRoot, resolveUnderRoot } from '@/shared/pathUnderRoot';

import { sanitizeLogMessage } from '../sanitize-log-message';

export class KmzExtractError extends Error {
  readonly code: 'too_large' | 'unsafe_zip' | 'empty' | 'io';

  constructor(code: KmzExtractError['code'], message?: string) {
    super(message ?? code);
    this.name = 'KmzExtractError';
    this.code = code;
  }
}

export function assertSafeZipEntryName(name: string, destRoot: string): string {
  if (!name || name.includes('\0')) {
    throw new KmzExtractError('unsafe_zip', 'Invalid zip entry name');
  }
  if (path.isAbsolute(name) || /^[a-zA-Z]:[\\/]/.test(name) || name.startsWith('\\\\')) {
    throw new KmzExtractError('unsafe_zip', 'Absolute zip paths are not allowed');
  }
  const normalizedPosix = name.replace(/\\/g, '/');
  if (normalizedPosix.split('/').some((seg) => seg === '..')) {
    throw new KmzExtractError('unsafe_zip', 'Zip path traversal is not allowed');
  }
  try {
    return resolveUnderRoot(destRoot, normalizedPosix);
  } catch {
    throw new KmzExtractError('unsafe_zip', 'Zip entry escapes extract directory');
  }
}

async function findKmlFile(dir: string): Promise<string> {
  const preferred = joinUnderRoot(dir, 'doc.kml');
  try {
    await fsp.access(preferred);
    return preferred;
  } catch (e: unknown) {
    console.debug(
      '[main/map-overlays/kmzExtract] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }

  async function walk(current: string): Promise<string | null> {
    const entries = await fsp.readdir(current, { withFileTypes: true });
    const files: string[] = [];
    for (const entry of entries) {
      const full = joinUnderRoot(current, entry.name);
      if (entry.isDirectory()) {
        const nested = await walk(full);
        if (nested) return nested;
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.kml')) {
        files.push(full);
      }
    }
    return files.sort((a, b) => a.localeCompare(b))[0] ?? null;
  }

  const found = await walk(dir);
  if (!found) throw new KmzExtractError('empty', 'KMZ contains no KML document');
  return found;
}

/** ZIP compression methods this extractor accepts (stored, deflate). */
const ZIP_METHOD_STORED = 0;
const ZIP_METHOD_DEFLATE = 8;
/**
 * Compressed bytes fed to the streaming inflater per push. Deflate expands at most ~1032:1, so a
 * small slice bounds the transient output of one push even when central-directory sizes lie.
 */
const KMZ_PUSH_SLICE_BYTES = 8 * 1024;

function isZipDirectoryName(name: string): boolean {
  return name.endsWith('/') || name.endsWith('\\');
}

/**
 * Phase A: zero-inflate preflight over the central directory. `filter` returning false makes
 * fflate parse headers only, so a declared bomb is rejected before any data is inflated.
 * Returns the number of non-directory entries.
 */
function preflightKmzCentralDirectory(kmzBytes: Uint8Array, dir: string): number {
  let entryCount = 0;
  let declaredTotal = 0;
  const state: { failure: KmzExtractError | null } = { failure: null };
  try {
    unzipSync(kmzBytes, {
      filter: (info) => {
        if (state.failure) return false;
        try {
          if (isZipDirectoryName(info.name)) {
            // Directory entries carry no data; still validate the path they name.
            const trimmed = info.name.replace(/[\\/]+$/, '');
            if (trimmed) assertSafeZipEntryName(trimmed, dir);
            return false;
          }
          entryCount += 1;
          if (entryCount > MAP_OVERLAY_KMZ_MAX_ENTRIES) {
            throw new KmzExtractError('unsafe_zip', 'KMZ has too many entries');
          }
          assertSafeZipEntryName(info.name, dir);
          if (info.compression !== ZIP_METHOD_STORED && info.compression !== ZIP_METHOD_DEFLATE) {
            throw new KmzExtractError('unsafe_zip', 'Unsupported zip compression method');
          }
          declaredTotal += info.originalSize;
          if (declaredTotal > MAP_OVERLAY_KMZ_MAX_UNCOMPRESSED_BYTES) {
            throw new KmzExtractError('too_large', 'KMZ uncompressed size exceeds limit');
          }
        } catch (e: unknown) {
          // Rethrow so unzipSync stops. Returning false lets it walk a forged zip64 entry
          // count (up to 2^32-1) even after we already rejected the archive.
          state.failure = e instanceof KmzExtractError ? e : new KmzExtractError('unsafe_zip');
          throw state.failure;
        }
        return false;
      },
    });
  } catch (e: unknown) {
    if (state.failure) throw state.failure;
    console.debug(
      '[main/map-overlays/kmzExtract] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    throw new KmzExtractError('unsafe_zip', 'Invalid KMZ / zip archive');
  }
  if (state.failure) throw state.failure;
  return entryCount;
}

/**
 * Phase B: streaming bounded inflate. Central-directory sizes can be forged, so the real inflated
 * byte count is enforced here and the entry is terminated the moment the budget is exceeded.
 */
function inflateKmzEntriesWithBudget(kmzBytes: Uint8Array, dir: string): Map<string, Uint8Array[]> {
  const files = new Map<string, Uint8Array[]>();
  let totalInflated = 0;
  const state: { failure: KmzExtractError | null } = { failure: null };

  const unzipper = new Unzip((file: UnzipFile) => {
    if (state.failure || isZipDirectoryName(file.name)) return;
    let dest: string;
    try {
      dest = assertSafeZipEntryName(file.name, dir);
    } catch (e: unknown) {
      // catch-no-log-ok recorded in state.failure and rethrown once inflate stops
      state.failure = e instanceof KmzExtractError ? e : new KmzExtractError('unsafe_zip');
      return;
    }
    // Local headers need not match the central directory. Count streamed entries and reject
    // duplicates so a forged EOCD cannot force unbounded mkdir/writeFile work.
    if (files.has(dest) || files.size >= MAP_OVERLAY_KMZ_MAX_ENTRIES) {
      state.failure = new KmzExtractError('unsafe_zip', 'KMZ has too many or duplicate entries');
      return;
    }
    const chunks: Uint8Array[] = [];
    files.set(dest, chunks);
    file.ondata = (err, chunk) => {
      if (state.failure) return;
      if (err) {
        state.failure = new KmzExtractError('unsafe_zip', 'Invalid KMZ / zip archive');
        file.terminate();
        return;
      }
      totalInflated += chunk.byteLength;
      if (totalInflated > MAP_OVERLAY_KMZ_MAX_UNCOMPRESSED_BYTES) {
        state.failure = new KmzExtractError('too_large', 'KMZ uncompressed size exceeds limit');
        file.terminate();
        return;
      }
      chunks.push(chunk);
    };
    file.start();
  });
  unzipper.register(UnzipPassThrough);
  unzipper.register(UnzipInflate);

  try {
    for (
      let offset = 0;
      offset < kmzBytes.byteLength && !state.failure;
      offset += KMZ_PUSH_SLICE_BYTES
    ) {
      const end = Math.min(offset + KMZ_PUSH_SLICE_BYTES, kmzBytes.byteLength);
      unzipper.push(kmzBytes.subarray(offset, end), end >= kmzBytes.byteLength);
    }
  } catch (e: unknown) {
    if (state.failure) throw state.failure;
    console.debug(
      '[main/map-overlays/kmzExtract] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    throw new KmzExtractError('unsafe_zip', 'Invalid KMZ / zip archive');
  }
  if (state.failure) throw state.failure;
  return files;
}

/**
 * Extract KMZ bytes into a unique temp directory, read the primary KML, then remove the dir.
 * Failure point: zip inflate / path checks — temp dir is always cleaned up.
 */
export async function extractKmlTextFromKmz(kmzBytes: Buffer): Promise<string> {
  if (kmzBytes.byteLength === 0) throw new KmzExtractError('empty', 'KMZ file is empty');
  if (kmzBytes.byteLength > MAP_OVERLAY_MAX_BYTES) throw new KmzExtractError('too_large');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-kmz-'));
  try {
    const bytes = new Uint8Array(kmzBytes.buffer, kmzBytes.byteOffset, kmzBytes.byteLength);
    const entryCount = preflightKmzCentralDirectory(bytes, dir);
    if (entryCount === 0) throw new KmzExtractError('empty', 'KMZ has no files');

    const inflated = inflateKmzEntriesWithBudget(bytes, dir);
    for (const [dest, chunks] of inflated) {
      await fsp.mkdir(path.dirname(dest), { recursive: true });
      await fsp.writeFile(dest, Buffer.concat(chunks));
    }

    const kmlPath = await findKmlFile(dir);
    const kmlText = await fsp.readFile(kmlPath, 'utf8');
    if (Buffer.byteLength(kmlText, 'utf8') > MAP_OVERLAY_MAX_BYTES) {
      throw new KmzExtractError('too_large');
    }
    return kmlText;
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch((e: unknown) => {
      console.debug(
        '[main/map-overlays/kmzExtract] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    });
  }
}
