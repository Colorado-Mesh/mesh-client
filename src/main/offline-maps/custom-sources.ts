import path from 'node:path';

import { randomBytes } from 'crypto';
import fs from 'fs/promises';

import {
  type AddXyzSourceRequest,
  CUSTOM_MAP_SOURCES_MAX,
  type CustomMapSourceBounds,
  type CustomMapSourceCenter,
  type CustomMapSourceErrorCode,
  type CustomMapSourceId,
  type CustomMapSourceInfo,
  type CustomMapSourceKind,
  customMapSourceKind,
  isCustomMapSourceId,
  isValidCustomMaxNativeZoom,
  sanitizeCustomSourceAttribution,
  sanitizeCustomSourceName,
  validateXyzTemplate,
} from '@/shared/offlineMaps/customMapSources';
import { joinUnderRoot } from '@/shared/pathUnderRoot';

import { sanitizeLogMessage } from '../log-service';

/** Persisted allowlist entry. `urlTemplate` / `filePath` stay in the main process (may be private). */
export interface CustomMapSourceRecord extends CustomMapSourceInfo {
  /** Epoch ms of the user's explicit confirmation. */
  confirmedAt: number;
  urlTemplate?: string;
  /** PMTiles only: absolute path to the referenced archive (never exposed to the renderer). */
  filePath?: string;
}

interface CustomSourcesFile {
  version: 1;
  sources: CustomMapSourceRecord[];
}

export type StoreResult<T> = { ok: true; value: T } | { ok: false; code: CustomMapSourceErrorCode };

export function toPublicInfo(record: CustomMapSourceRecord): CustomMapSourceInfo {
  // Explicit pick: never leak `urlTemplate` (may contain an API key) or `filePath`.
  return {
    id: record.id,
    kind: record.kind,
    name: record.name,
    attribution: record.attribution,
    addedAt: record.addedAt,
    ...(record.host != null ? { host: record.host } : {}),
    ...(record.maxNativeZoom != null ? { maxNativeZoom: record.maxNativeZoom } : {}),
    ...(record.minZoom != null ? { minZoom: record.minZoom } : {}),
    ...(record.fileBytes != null ? { fileBytes: record.fileBytes } : {}),
    ...(record.bounds != null ? { bounds: record.bounds } : {}),
    ...(record.center != null ? { center: record.center } : {}),
    ...(record.unavailable === true ? { unavailable: true } : {}),
    ...(record.kind === 'xyz' && record.allowOfflineDownload === true
      ? { allowOfflineDownload: true }
      : {}),
  };
}

function newSourceId(kind: CustomMapSourceKind): CustomMapSourceId {
  return `${kind}-${randomBytes(6).toString('hex')}`;
}

function finiteInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function validBounds(value: unknown): CustomMapSourceBounds | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const b = value as Record<string, unknown>;
  if (
    !finiteInRange(b.north, -90, 90) ||
    !finiteInRange(b.south, -90, 90) ||
    !finiteInRange(b.east, -180, 180) ||
    !finiteInRange(b.west, -180, 180) ||
    b.north <= b.south ||
    b.east <= b.west
  ) {
    return undefined;
  }
  return { north: b.north, south: b.south, east: b.east, west: b.west };
}

function validCenter(value: unknown): CustomMapSourceCenter | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const c = value as Record<string, unknown>;
  if (
    !finiteInRange(c.lat, -90, 90) ||
    !finiteInRange(c.lon, -180, 180) ||
    !isValidCustomMaxNativeZoom(c.zoom)
  ) {
    return undefined;
  }
  return { lat: c.lat, lon: c.lon, zoom: c.zoom };
}

/**
 * Persistent allowlist of user-confirmed custom map sources. Records are re-validated on load, so a
 * hand-edited or corrupt file can never introduce an unvalidated host.
 *
 * Failure behavior: a corrupt file is moved aside (`*.corrupt-<ts>`) and the list starts empty; writes
 * are atomic (temp + rename) and serialized, so a failed write leaves the previous list intact.
 */
export class CustomMapSourceStore {
  private records: CustomMapSourceRecord[] | null = null;
  private loading: Promise<void> | null = null;
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly baseDir: string) {}

  private filePath(): string {
    return joinUnderRoot(this.baseDir, 'custom-sources.json');
  }

  mbtilesDir(): string {
    return joinUnderRoot(this.baseDir, 'mbtiles');
  }

  mbtilesPath(id: string): string {
    if (!isCustomMapSourceId(id) || customMapSourceKind(id) !== 'mbtiles') {
      throw new Error('Invalid MBTiles source id');
    }
    return joinUnderRoot(this.mbtilesDir(), `${id}.mbtiles`);
  }

  private async ensureLoaded(): Promise<CustomMapSourceRecord[]> {
    if (this.records) return this.records;
    this.loading ??= this.load().finally(() => {
      this.loading = null;
    });
    await this.loading;
    return this.records ?? [];
  }

  private async load(): Promise<void> {
    let raw: string;
    try {
      raw = await fs.readFile(this.filePath(), 'utf8');
    } catch (e: unknown) {
      console.debug(
        '[main/offline-maps/custom-sources] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      const code =
        e && typeof e === 'object' && 'code' in e ? (e as { code?: unknown }).code : undefined;
      if (code === 'ENOENT') {
        this.records = [];
        return;
      }
      // Leave this.records unset so ensureLoaded can retry; do not persist an empty list over a
      // transient read failure (EACCES / EIO) that would wipe existing sources on the next save.
      throw e;
    }
    try {
      const parsed = JSON.parse(raw) as Partial<CustomSourcesFile>;
      if (parsed.version !== 1 || !Array.isArray(parsed.sources)) throw new Error('bad shape');
      const out: CustomMapSourceRecord[] = [];
      for (const candidate of parsed.sources) {
        const rec = this.revalidate(candidate);
        if (rec) out.push(rec);
        else console.warn('mcL0267 [offline-maps] dropped invalid custom source record');
      }
      this.records = out.slice(0, CUSTOM_MAP_SOURCES_MAX);
    } catch (e: unknown) {
      console.warn(
        'mcL0268 [offline-maps] custom-sources.json unreadable; starting empty:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      await fs.rename(this.filePath(), `${this.filePath()}.corrupt-${Date.now()}`).catch(() => {});
      this.records = [];
    }
  }

  private revalidate(candidate: unknown): CustomMapSourceRecord | null {
    if (typeof candidate !== 'object' || candidate === null) return null;
    const c = candidate as Partial<CustomMapSourceRecord>;
    if (!isCustomMapSourceId(c.id)) return null;
    const kind = customMapSourceKind(c.id);
    if (c.kind !== kind) return null;
    const name = sanitizeCustomSourceName(c.name);
    const attribution = sanitizeCustomSourceAttribution(c.attribution);
    if (!name || !attribution || typeof c.confirmedAt !== 'number' || c.confirmedAt <= 0) {
      return null;
    }
    const base = {
      id: c.id,
      kind,
      name,
      attribution,
      addedAt: typeof c.addedAt === 'number' ? c.addedAt : c.confirmedAt,
      confirmedAt: c.confirmedAt,
    };
    if (kind === 'xyz') {
      const v = validateXyzTemplate(c.urlTemplate);
      if (!v.ok) return null;
      return {
        ...base,
        host: v.host,
        urlTemplate: v.template,
        ...(isValidCustomMaxNativeZoom(c.maxNativeZoom) ? { maxNativeZoom: c.maxNativeZoom } : {}),
        ...(c.allowOfflineDownload === true ? { allowOfflineDownload: true } : {}),
      };
    }
    if (kind === 'pmtiles') {
      if (typeof c.filePath !== 'string' || !path.isAbsolute(c.filePath)) return null;
      const bounds = validBounds(c.bounds);
      const center = validCenter(c.center);
      return {
        ...base,
        filePath: c.filePath,
        ...(isValidCustomMaxNativeZoom(c.maxNativeZoom) ? { maxNativeZoom: c.maxNativeZoom } : {}),
        ...(isValidCustomMaxNativeZoom(c.minZoom) ? { minZoom: c.minZoom } : {}),
        ...(typeof c.fileBytes === 'number' && c.fileBytes >= 0 ? { fileBytes: c.fileBytes } : {}),
        ...(bounds ? { bounds } : {}),
        ...(center ? { center } : {}),
      };
    }
    return {
      ...base,
      ...(isValidCustomMaxNativeZoom(c.maxNativeZoom) ? { maxNativeZoom: c.maxNativeZoom } : {}),
      ...(isValidCustomMaxNativeZoom(c.minZoom) ? { minZoom: c.minZoom } : {}),
      ...(typeof c.fileBytes === 'number' && c.fileBytes >= 0 ? { fileBytes: c.fileBytes } : {}),
    };
  }

  private async persist(records: CustomMapSourceRecord[]): Promise<void> {
    await fs.mkdir(this.baseDir, { recursive: true });
    const tmp = joinUnderRoot(this.baseDir, `custom-sources.${process.pid}.${Date.now()}.tmp`);
    const body: CustomSourcesFile = { version: 1, sources: records };
    try {
      await fs.writeFile(tmp, JSON.stringify(body, null, 2), 'utf8');
      await fs.rename(tmp, this.filePath());
    } catch (e: unknown) {
      console.debug(
        '[main/offline-maps/custom-sources] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      await fs.unlink(tmp).catch(() => {});
      throw e;
    }
  }

  /** Serialized read-modify-write. The in-memory list only changes after the file is written. */
  private mutate<T>(
    fn: (current: CustomMapSourceRecord[]) => { next: CustomMapSourceRecord[]; result: T },
  ): Promise<T> {
    const run = this.chain.then(async () => {
      const current = await this.ensureLoaded();
      const { next, result } = fn(current);
      await this.persist(next);
      this.records = next;
      return result;
    });
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async list(): Promise<CustomMapSourceRecord[]> {
    return [...(await this.ensureLoaded())];
  }

  async get(id: string): Promise<CustomMapSourceRecord | null> {
    if (!isCustomMapSourceId(id)) return null;
    return (await this.ensureLoaded()).find((r) => r.id === id) ?? null;
  }

  async addXyz(req: AddXyzSourceRequest): Promise<StoreResult<CustomMapSourceRecord>> {
    if (!req.confirmed) return { ok: false, code: 'not_confirmed' };
    const name = sanitizeCustomSourceName(req.name);
    if (!name) return { ok: false, code: 'name' };
    const attribution = sanitizeCustomSourceAttribution(req.attribution);
    if (!attribution) return { ok: false, code: 'attribution' };
    if (req.maxNativeZoom != null && !isValidCustomMaxNativeZoom(req.maxNativeZoom)) {
      return { ok: false, code: 'zoom' };
    }
    const v = validateXyzTemplate(req.urlTemplate);
    if (!v.ok) return { ok: false, code: v.code };
    const now = Date.now();
    return this.mutate<StoreResult<CustomMapSourceRecord>>((current) => {
      if (current.length >= CUSTOM_MAP_SOURCES_MAX) {
        return { next: current, result: { ok: false as const, code: 'limit' as const } };
      }
      const record: CustomMapSourceRecord = {
        id: newSourceId('xyz'),
        kind: 'xyz',
        name,
        attribution,
        addedAt: now,
        confirmedAt: now,
        host: v.host,
        urlTemplate: v.template,
        ...(req.maxNativeZoom != null ? { maxNativeZoom: req.maxNativeZoom } : {}),
        ...(req.allowOfflineDownload === true ? { allowOfflineDownload: true } : {}),
      };
      return { next: [...current, record], result: { ok: true as const, value: record } };
    });
  }

  /**
   * Enable or disable region-download attestation for an existing XYZ source.
   * Enabling requires `confirmed: true` (explicit UI attestation). Disabling does not.
   */
  async setAllowOfflineDownload(
    id: string,
    allowOfflineDownload: boolean,
    confirmed: boolean,
  ): Promise<StoreResult<CustomMapSourceRecord>> {
    if (!isCustomMapSourceId(id) || customMapSourceKind(id) !== 'xyz') {
      return { ok: false, code: 'invalid' };
    }
    if (allowOfflineDownload && !confirmed) return { ok: false, code: 'not_confirmed' };
    return this.mutate<StoreResult<CustomMapSourceRecord>>((current) => {
      const idx = current.findIndex((r) => r.id === id);
      if (idx < 0) return { next: current, result: { ok: false as const, code: 'invalid' } };
      const prev = current[idx];
      if (prev?.kind !== 'xyz') {
        return { next: current, result: { ok: false as const, code: 'invalid' } };
      }
      const nextRecord: CustomMapSourceRecord = { ...prev };
      if (allowOfflineDownload) {
        nextRecord.allowOfflineDownload = true;
      } else {
        delete nextRecord.allowOfflineDownload;
      }
      const next = [...current];
      next[idx] = nextRecord;
      return { next, result: { ok: true as const, value: nextRecord } };
    });
  }

  /** Reserve an id + count slot before the package copy; caller finalizes with `addMbtiles`. */
  newMbtilesId(): CustomMapSourceId {
    return newSourceId('mbtiles');
  }

  async addMbtiles(
    id: CustomMapSourceId,
    meta: {
      name: string;
      attribution: string;
      minZoom: number;
      maxZoom: number;
      fileBytes: number;
    },
  ): Promise<StoreResult<CustomMapSourceRecord>> {
    const now = Date.now();
    return this.mutate<StoreResult<CustomMapSourceRecord>>((current) => {
      if (current.length >= CUSTOM_MAP_SOURCES_MAX) {
        return { next: current, result: { ok: false as const, code: 'limit' as const } };
      }
      const record: CustomMapSourceRecord = {
        id,
        kind: 'mbtiles',
        name: meta.name,
        attribution: meta.attribution,
        addedAt: now,
        confirmedAt: now,
        minZoom: meta.minZoom,
        maxNativeZoom: meta.maxZoom,
        fileBytes: meta.fileBytes,
      };
      return { next: [...current, record], result: { ok: true as const, value: record } };
    });
  }

  async count(): Promise<number> {
    return (await this.ensureLoaded()).length;
  }

  newPmtilesId(): CustomMapSourceId {
    return newSourceId('pmtiles');
  }

  async addPmtiles(
    id: CustomMapSourceId,
    meta: {
      name: string;
      attribution: string;
      minZoom: number;
      maxZoom: number;
      fileBytes: number;
      filePath: string;
      bounds?: CustomMapSourceBounds;
      center?: CustomMapSourceCenter;
    },
  ): Promise<StoreResult<CustomMapSourceRecord>> {
    const now = Date.now();
    return this.mutate<StoreResult<CustomMapSourceRecord>>((current) => {
      if (current.length >= CUSTOM_MAP_SOURCES_MAX) {
        return { next: current, result: { ok: false as const, code: 'limit' as const } };
      }
      const record: CustomMapSourceRecord = {
        id,
        kind: 'pmtiles',
        name: meta.name,
        attribution: meta.attribution,
        addedAt: now,
        confirmedAt: now,
        minZoom: meta.minZoom,
        maxNativeZoom: meta.maxZoom,
        fileBytes: meta.fileBytes,
        filePath: meta.filePath,
        ...(meta.bounds ? { bounds: meta.bounds } : {}),
        ...(meta.center ? { center: meta.center } : {}),
      };
      return { next: [...current, record], result: { ok: true as const, value: record } };
    });
  }

  /** Remove the record (persisted first). Caller removes cache dir / package file afterward. */
  async remove(id: string): Promise<CustomMapSourceRecord | null> {
    if (!isCustomMapSourceId(id)) return null;
    return this.mutate((current) => {
      const found = current.find((r) => r.id === id) ?? null;
      return { next: found ? current.filter((r) => r.id !== id) : current, result: found };
    });
  }
}
