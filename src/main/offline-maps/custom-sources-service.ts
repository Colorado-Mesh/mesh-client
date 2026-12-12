import { randomUUID } from 'crypto';
import fs from 'fs/promises';
import path from 'path';

import {
  type AddXyzSourceRequest,
  CUSTOM_MAP_SOURCES_MAX,
  type CustomMapSourceErrorCode,
  type CustomMapSourceInfo,
  type CustomMapSourceResult,
  type ImportMbtilesRequest,
  type ImportPmtilesRequest,
  isCustomMapSourceId,
  type MbtilesPickResult,
  type PmtilesPickResult,
  sanitizeCustomSourceAttribution,
  sanitizeCustomSourceName,
} from '@/shared/offlineMaps/customMapSources';
import { MS_PER_MINUTE } from '@/shared/timeConstants';

import { sanitizeLogMessage } from '../log-service';
import type { CustomMapSourceStore } from './custom-sources';
import { toPublicInfo } from './custom-sources';
import { inspectMbtilesFile, MbtilesError, MbtilesReaderPool } from './mbtiles';
import {
  closePmtilesFile,
  disposePmtilesReader,
  inspectPmtilesFile,
  readPmtilesTile as readPmtilesTileFromArchive,
} from './pmtiles-runtime';
import type { CustomTileSources } from './protocol';
import type { TileCache } from './tile-cache';

const PENDING_INSPECT_TTL_MS = 10 * MS_PER_MINUTE;
const PENDING_INSPECT_MAX = 4;

interface PendingInspect {
  kind: 'mbtiles' | 'pmtiles';
  filePath: string;
  createdAt: number;
}

export type MapPackageKind = 'mbtiles' | 'pmtiles';

/**
 * Orchestrates custom XYZ sources + MBTiles packages: allowlist store, package copy, readers, and
 * cleanup. The renderer never supplies a filesystem path or remote host — MBTiles paths come only
 * from the main-process file dialog (held under a one-time `inspectId`), and XYZ hosts only from
 * templates validated and persisted here after explicit confirmation.
 */
export class CustomMapSourcesService implements CustomTileSources {
  private readonly pool: MbtilesReaderPool;
  private readonly pending = new Map<string, PendingInspect>();

  constructor(
    private readonly store: CustomMapSourceStore,
    private readonly getCache: () => TileCache | null,
    /** Shows the OS open dialog; returns the chosen path or `null` when cancelled. */
    private readonly pickFile: (kind: MapPackageKind) => Promise<string | null>,
  ) {
    this.pool = new MbtilesReaderPool((id) => this.store.mbtilesPath(id));
  }

  get(id: string): ReturnType<CustomMapSourceStore['get']> {
    return this.store.get(id);
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- sync read; async so failures reject
  async readMbtilesTile(id: string, z: number, x: number, y: number): Promise<Buffer | null> {
    return this.pool.getTile(id, z, x, y);
  }

  async readPmtilesTile(id: string, z: number, x: number, y: number): Promise<Buffer | null> {
    const record = await this.store.get(id);
    if (record?.kind !== 'pmtiles' || !record.filePath) return null;
    return readPmtilesTileFromArchive(record.filePath, z, x, y);
  }

  async list(): Promise<CustomMapSourceInfo[]> {
    const records = await this.store.list();
    const out: CustomMapSourceInfo[] = [];
    for (const record of records) {
      const info = toPublicInfo(record);
      if (record.kind === 'pmtiles' && record.filePath) {
        try {
          const stat = await fs.stat(record.filePath);
          if (!stat.isFile()) info.unavailable = true;
        } catch {
          // catch-no-log-ok unavailable state is surfaced in the UI
          info.unavailable = true;
        }
      }
      out.push(info);
    }
    return out;
  }

  async addXyz(req: AddXyzSourceRequest): Promise<CustomMapSourceResult> {
    const res = await this.store.addXyz(req);
    if (!res.ok) return res;
    // Log host only — never the template (may embed an API key).
    console.debug(
      '[offline-maps] custom XYZ source added:',
      sanitizeLogMessage(res.value.host ?? ''),
    );
    return { ok: true, source: toPublicInfo(res.value) };
  }

  async setAllowOfflineDownload(
    id: string,
    allowOfflineDownload: boolean,
    confirmed: boolean,
  ): Promise<CustomMapSourceResult> {
    const res = await this.store.setAllowOfflineDownload(id, allowOfflineDownload, confirmed);
    if (!res.ok) return res;
    return { ok: true, source: toPublicInfo(res.value) };
  }

  private prunePending(): void {
    const now = Date.now();
    for (const [id, p] of this.pending) {
      if (now - p.createdAt > PENDING_INSPECT_TTL_MS) this.pending.delete(id);
    }
    while (this.pending.size >= PENDING_INSPECT_MAX) {
      const oldest = this.pending.keys().next().value;
      if (oldest === undefined) break;
      this.pending.delete(oldest);
    }
  }

  async pickMbtiles(): Promise<MbtilesPickResult> {
    if ((await this.store.count()) >= CUSTOM_MAP_SOURCES_MAX) return { ok: false, code: 'limit' };
    const filePath = await this.pickFile('mbtiles');
    if (!filePath) return { ok: false, code: 'cancelled' };
    try {
      const info = await inspectMbtilesFile(filePath);
      this.prunePending();
      const inspectId = randomUUID();
      this.pending.set(inspectId, { kind: 'mbtiles', filePath, createdAt: Date.now() });
      const fallbackName = path.basename(filePath).replace(/\.mbtiles$/i, '');
      return {
        ok: true,
        inspectId,
        name: sanitizeCustomSourceName(info.name ?? fallbackName) ?? 'MBTiles',
        attribution: sanitizeCustomSourceAttribution(info.attribution ?? '') ?? '',
        format: info.format,
        minZoom: info.minZoom,
        maxZoom: info.maxZoom,
        fileBytes: info.fileBytes,
      };
    } catch (e: unknown) {
      if (e instanceof MbtilesError) return { ok: false, code: e.code };
      console.warn(
        'mcL0264 [offline-maps] mbtiles inspect failed:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      return { ok: false, code: 'io' };
    }
  }

  private static pmtilesErrorCode(e: unknown): CustomMapSourceErrorCode | null {
    if (!e || typeof e !== 'object' || !('code' in e)) return null;
    const code = (e as { code?: unknown }).code;
    return code === 'pmtiles_invalid' ||
      code === 'pmtiles_vector' ||
      code === 'pmtiles_unsupported_compression' ||
      code === 'pmtiles_too_large' ||
      code === 'io'
      ? code
      : null;
  }

  async pickPmtiles(): Promise<PmtilesPickResult> {
    if ((await this.store.count()) >= CUSTOM_MAP_SOURCES_MAX) return { ok: false, code: 'limit' };
    const filePath = await this.pickFile('pmtiles');
    if (!filePath) return { ok: false, code: 'cancelled' };
    try {
      const info = await inspectPmtilesFile(filePath);
      this.prunePending();
      const inspectId = randomUUID();
      this.pending.set(inspectId, { kind: 'pmtiles', filePath, createdAt: Date.now() });
      const fallbackName = path.basename(filePath).replace(/\.pmtiles$/i, '');
      return {
        ok: true,
        inspectId,
        name: sanitizeCustomSourceName(info.name ?? fallbackName) ?? 'PMTiles',
        attribution: sanitizeCustomSourceAttribution(info.attribution ?? '') ?? '',
        format: info.format,
        minZoom: info.minZoom,
        maxZoom: info.maxZoom,
        fileBytes: info.fileBytes,
        ...(info.bounds ? { bounds: info.bounds } : {}),
        ...(info.center ? { center: info.center } : {}),
      };
    } catch (e: unknown) {
      const code = CustomMapSourcesService.pmtilesErrorCode(e);
      if (code) return { ok: false, code };
      console.warn(
        'mcL1601 [offline-maps] pmtiles inspect failed:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      return { ok: false, code: 'io' };
    }
  }

  /**
   * Copy the inspected package into userData and register it.
   * Failure point: the copy. It goes to `<id>.mbtiles.tmp`, is re-inspected, then renamed; any
   * failure removes the temp file and leaves the source list untouched.
   */
  async importMbtiles(req: ImportMbtilesRequest): Promise<CustomMapSourceResult> {
    if (!req.confirmed) return { ok: false, code: 'not_confirmed' };
    const pending = typeof req.inspectId === 'string' ? this.pending.get(req.inspectId) : undefined;
    if (pending?.kind !== 'mbtiles' || Date.now() - pending.createdAt > PENDING_INSPECT_TTL_MS) {
      this.pending.delete(req.inspectId);
      return { ok: false, code: 'unknown_inspect' };
    }
    const name = sanitizeCustomSourceName(req.name);
    if (!name) return { ok: false, code: 'name' };
    const attribution = sanitizeCustomSourceAttribution(req.attribution);
    if (!attribution) return { ok: false, code: 'attribution' };
    this.pending.delete(req.inspectId); // single use
    if ((await this.store.count()) >= CUSTOM_MAP_SOURCES_MAX) return { ok: false, code: 'limit' };

    const id = this.store.newMbtilesId();
    const dest = this.store.mbtilesPath(id);
    const tmp = `${dest}.tmp`;
    try {
      await fs.mkdir(this.store.mbtilesDir(), { recursive: true });
      await fs.copyFile(pending.filePath, tmp);
      const info = await inspectMbtilesFile(tmp);
      await fs.rename(tmp, dest);
      const added = await this.store.addMbtiles(id, {
        name,
        attribution,
        minZoom: info.minZoom,
        maxZoom: info.maxZoom,
        fileBytes: info.fileBytes,
      });
      if (!added.ok) {
        await fs.unlink(dest).catch((e: unknown) => {
          console.debug(
            '[main/offline-maps/custom-sources-service] catch:',
            sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
          );
        });
        return added;
      }
      return { ok: true, source: toPublicInfo(added.value) };
    } catch (e: unknown) {
      await fs.unlink(tmp).catch(() => {});
      await fs.unlink(dest).catch(() => {});
      if (e instanceof MbtilesError) return { ok: false, code: e.code };
      console.warn(
        'mcL0265 [offline-maps] mbtiles import failed:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      return { ok: false, code: 'io' };
    }
  }

  /**
   * Register an inspected PMTiles archive in place. Nothing is copied: the record keeps the absolute
   * path (main-process only) and tile reads reopen it. Removing the source never deletes the file.
   */
  async importPmtiles(req: ImportPmtilesRequest): Promise<CustomMapSourceResult> {
    if (!req.confirmed) return { ok: false, code: 'not_confirmed' };
    const pending = typeof req.inspectId === 'string' ? this.pending.get(req.inspectId) : undefined;
    if (pending?.kind !== 'pmtiles' || Date.now() - pending.createdAt > PENDING_INSPECT_TTL_MS) {
      this.pending.delete(req.inspectId);
      return { ok: false, code: 'unknown_inspect' };
    }
    const name = sanitizeCustomSourceName(req.name);
    if (!name) return { ok: false, code: 'name' };
    const attribution = sanitizeCustomSourceAttribution(req.attribution);
    if (!attribution) return { ok: false, code: 'attribution' };
    this.pending.delete(req.inspectId); // single use
    if ((await this.store.count()) >= CUSTOM_MAP_SOURCES_MAX) return { ok: false, code: 'limit' };

    try {
      // A previously viewed archive at this path may still be open; retire it before reading the
      // header so confirmation and the published source both describe the current file.
      await closePmtilesFile(pending.filePath).catch((error: unknown) => {
        console.debug(
          '[main/offline-maps/custom-sources-service] pmtiles reader close failed:',
          sanitizeLogMessage(error instanceof Error ? error.message : String(error)),
        );
      });
      // Re-inspect at import time: the file may have changed since the picker preview.
      const info = await inspectPmtilesFile(pending.filePath);
      const added = await this.store.addPmtiles(this.store.newPmtilesId(), {
        name,
        attribution,
        minZoom: info.minZoom,
        maxZoom: info.maxZoom,
        fileBytes: info.fileBytes,
        filePath: pending.filePath,
        ...(info.bounds ? { bounds: info.bounds } : {}),
        ...(info.center ? { center: info.center } : {}),
      });
      if (!added.ok) return added;
      return { ok: true, source: toPublicInfo(added.value) };
    } catch (e: unknown) {
      const code = CustomMapSourcesService.pmtilesErrorCode(e);
      if (code) return { ok: false, code };
      console.warn(
        'mcL1602 [offline-maps] pmtiles import failed:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      return { ok: false, code: 'io' };
    }
  }

  /** Remove the allowlist entry first (persisted), then its cached tiles / package file. */
  async remove(id: string): Promise<{ ok: boolean }> {
    if (!isCustomMapSourceId(id)) return { ok: false };
    const removed = await this.store.remove(id);
    if (!removed) return { ok: false };
    try {
      if (removed.kind === 'mbtiles') {
        this.pool.close(id);
        await fs.unlink(this.store.mbtilesPath(id));
      } else if (removed.kind === 'pmtiles') {
        if (removed.filePath) await closePmtilesFile(removed.filePath);
      } else {
        await this.getCache()?.clearSource(id);
      }
    } catch (e: unknown) {
      console.warn(
        'mcL0266 [offline-maps] custom source cleanup failed:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
    return { ok: true };
  }

  dispose(): void {
    this.pool.closeAll();
    this.pending.clear();
    void disposePmtilesReader().catch(() => {});
  }
}
