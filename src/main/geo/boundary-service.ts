import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import type { BoundaryPackInfo, BoundaryPackInspection, GeoLocatedPlace } from '@/shared/geoPlace';

import { NodeSqliteDB } from '../db-compat';
import { sanitizeLogMessage } from '../sanitize-log-message';

const FORMAT_VERSION = '1';
const PACK_MAX_BYTES = 2 * 1024 * 1024 * 1024;
const PACK_MAX_COUNT = 32;
const MAX_CANDIDATES = 64;
const MAX_WKB_BYTES = 16 * 1024 * 1024;
const MAX_CANDIDATE_WKB_TOTAL_BYTES = 32 * 1024 * 1024;
/** Per-metadata/place string cap, enforced in SQL before SQLite materializes the value. */
const MAX_META_VALUE_CHARS = 16 * 1024;
const MAX_PLACE_TEXT_CHARS = 1024;
/** Bound sqlite_master DDL before regex validation; comments make it attacker-sized. */
const MAX_SCHEMA_SQL_CHARS = 16 * 1024;
const MAX_RINGS = 4096;
const MAX_POINTS_PER_RING = 100_000;
const MAX_TOTAL_POINTS = 1_000_000;
const SQLITE_MAGIC = Buffer.from('SQLite format 3\u0000', 'latin1');

interface BoundaryPackRecord extends BoundaryPackInfo {
  /** Absolute path to the installed pack; never exposed to the renderer. */
  path: string;
}

interface RegistryFile {
  version: 1;
  packs: BoundaryPackRecord[];
}

export class BoundaryPackError extends Error {
  constructor(
    readonly code: 'invalid' | 'too_large' | 'limit' | 'io' | 'unknown_inspect',
    message: string,
  ) {
    super(message);
    this.name = 'BoundaryPackError';
  }
}

let baseDir: string | null = null;

export function configureBoundaryPacks(dir: string): void {
  baseDir = dir;
}

function requireDir(): string {
  if (!baseDir) throw new BoundaryPackError('io', 'Boundary packs not configured');
  return baseDir;
}

function registryPath(): string {
  return path.join(requireDir(), 'registry.json');
}

function packPath(id: string): string {
  return path.join(requireDir(), `${id}.sqlite`);
}

function newPackId(): string {
  return `bp-${randomBytes(6).toString('hex')}`;
}

async function readRegistry(): Promise<BoundaryPackRecord[]> {
  let raw: string;
  try {
    raw = await fs.readFile(registryPath(), 'utf8');
  } catch (error: unknown) {
    // A missing registry is a legitimate first run; every other failure must not be treated as
    // "no packs", or a later install/remove would overwrite registrations we could not read.
    if ((error as { code?: unknown }).code === 'ENOENT') return [];
    console.warn(
      'mcL1604 [geo] boundary registry unreadable:',
      sanitizeLogMessage(error instanceof Error ? error.message : String(error)),
    );
    throw new BoundaryPackError('io', 'Boundary pack registry unreadable');
  }
  try {
    const parsed = JSON.parse(raw) as Partial<RegistryFile>;
    if (parsed.version !== 1 || !Array.isArray(parsed.packs)) {
      throw new Error('Unexpected boundary registry shape');
    }
    return parsed.packs.filter(
      (p): p is BoundaryPackRecord =>
        typeof p?.id === 'string' &&
        typeof p?.path === 'string' &&
        typeof p?.name === 'string' &&
        typeof p?.featureCount === 'number',
    );
  } catch (error: unknown) {
    console.warn(
      'mcL1604 [geo] boundary registry unreadable:',
      sanitizeLogMessage(error instanceof Error ? error.message : String(error)),
    );
    throw new BoundaryPackError('io', 'Boundary pack registry unreadable');
  }
}

async function writeRegistry(packs: BoundaryPackRecord[]): Promise<void> {
  const dir = requireDir();
  await fs.mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `registry.${process.pid}.${Date.now()}.tmp`);
  const body: RegistryFile = { version: 1, packs };
  try {
    await fs.writeFile(tmp, JSON.stringify(body, null, 2), 'utf8');
    await fs.rename(tmp, registryPath());
  } catch (error: unknown) {
    await fs.unlink(tmp).catch(() => {});
    throw error;
  }
}

/**
 * Serialize every read-modify-write of the registry (and its pack files). Two overlapping
 * removals must not each write a snapshot taken before the other one finished.
 */
let mutationChain: Promise<unknown> = Promise.resolve();

function withMutationLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = mutationChain.then(fn, fn);
  mutationChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function metaValue(db: NodeSqliteDB, key: string): string | null {
  const row = db
    .prepare('SELECT value FROM metadata WHERE key = ? AND length(value) <= ?')
    .get(key, MAX_META_VALUE_CHARS) as { value?: unknown } | undefined;
  return typeof row?.value === 'string' && row.value.trim()
    ? row.value.slice(0, MAX_META_VALUE_CHARS).trim()
    : null;
}

function metaNumber(db: NodeSqliteDB, key: string): number | undefined {
  const raw = metaValue(db, key);
  if (raw == null || !/^-?\d+$/.test(raw)) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : undefined;
}

function validatePack(
  db: NodeSqliteDB,
  fileBytes: number,
  filePath: string,
  fallbackName?: string,
): BoundaryPackInspection {
  const tables = new Set(
    (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('metadata','places','shapes')",
        )
        .all() as { name: string }[]
    ).map((row) => row.name),
  );
  if (!tables.has('metadata') || !tables.has('places') || !tables.has('shapes')) {
    throw new BoundaryPackError('invalid', 'Missing boundary pack tables');
  }
  const shapeIndexes = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'shapes' AND length(COALESCE(sql, '')) <= ?",
    )
    .all(MAX_SCHEMA_SQL_CHARS) as { sql?: unknown }[];
  const hasBboxIndex = shapeIndexes.some((row) => {
    if (typeof row.sql !== 'string' || /\bwhere\b/i.test(row.sql)) return false;
    const match = /\bon\s+"?shapes"?\s*\(([^)]*)\)/i.exec(row.sql);
    if (!match?.[1]) return false;
    const columns = match[1].split(',').map((column) =>
      column
        .trim()
        .replace(/^["'`]|["'`]$/g, '')
        .toLowerCase(),
    );
    // The production query filters on minx first. An index that merely contains these names
    // later (e.g. `(foo,minx,...)`) is not usable and would leave SQLite scanning the table.
    const prefix = ['minx', 'maxx', 'miny', 'maxy'];
    return prefix.every((column, index) => columns[index] === column);
  });
  if (!hasBboxIndex) {
    throw new BoundaryPackError('invalid', 'Boundary pack is missing its spatial index');
  }
  if (metaValue(db, 'format') !== FORMAT_VERSION) {
    throw new BoundaryPackError('invalid', 'Unsupported boundary pack format');
  }
  const sample = db
    .prepare('SELECT wkb FROM shapes WHERE length(wkb) <= ? LIMIT 1')
    .get(MAX_WKB_BYTES) as { wkb?: unknown } | undefined;
  if (!(sample?.wkb instanceof Uint8Array) || !parseWkb(sample.wkb)) {
    throw new BoundaryPackError('invalid', 'Unreadable boundary geometry');
  }
  const featureCount =
    metaNumber(db, 'feature_count') ??
    (db.prepare('SELECT COUNT(*) AS count FROM places').get() as { count?: number }).count ??
    0;
  if (!featureCount) throw new BoundaryPackError('invalid', 'Empty boundary pack');
  const fallback = fallbackName ?? path.basename(filePath).replace(/\.sqlite$/i, '');
  const declaredPriority = metaNumber(db, 'priority');
  const priority =
    declaredPriority != null && declaredPriority >= 0 && declaredPriority <= 1000
      ? declaredPriority
      : undefined;
  return {
    name: metaValue(db, 'name') ?? fallback,
    country: metaValue(db, 'country') ?? undefined,
    region: metaValue(db, 'region') ?? undefined,
    datasetYear: metaNumber(db, 'dataset_year'),
    adminLevel: metaNumber(db, 'admin_level'),
    featureCount,
    fileBytes,
    license: metaValue(db, 'license') ?? undefined,
    attribution: metaValue(db, 'attribution') ?? undefined,
    ...(priority != null ? { priority } : {}),
  };
}

/** Validate a pack without trusting it: SQLite header, size, schema and one real geometry. */
export async function inspectBoundaryPack(
  filePath: string,
  fallbackName?: string,
): Promise<BoundaryPackInspection> {
  const handle = await fs
    .open(filePath, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0))
    .catch(() => null);
  if (!handle) throw new BoundaryPackError('io', 'Cannot open boundary pack');
  let fileBytes: number;
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new BoundaryPackError('invalid', 'Not a file');
    fileBytes = stat.size;
    if (fileBytes <= 0) throw new BoundaryPackError('invalid', 'Empty boundary pack');
    if (fileBytes > PACK_MAX_BYTES) {
      throw new BoundaryPackError('too_large', 'Boundary pack exceeds size limit');
    }
    const head = Buffer.alloc(SQLITE_MAGIC.length);
    await handle.read(head, 0, head.length, 0);
    if (!head.equals(SQLITE_MAGIC)) {
      throw new BoundaryPackError('invalid', 'Not a SQLite boundary pack');
    }
  } finally {
    await handle.close().catch(() => {});
  }
  let db: NodeSqliteDB | null = null;
  try {
    db = new NodeSqliteDB(filePath, { readonly: true });
    return validatePack(db, fileBytes, filePath, fallbackName);
  } catch (error: unknown) {
    if (error instanceof BoundaryPackError) throw error;
    throw new BoundaryPackError('invalid', 'Unreadable boundary pack');
  } finally {
    db?.close();
  }
}

function toInfo(record: BoundaryPackRecord): BoundaryPackInfo {
  return {
    id: record.id,
    name: record.name,
    country: record.country,
    region: record.region,
    datasetYear: record.datasetYear,
    adminLevel: record.adminLevel,
    featureCount: record.featureCount,
    fileBytes: record.fileBytes,
    license: record.license,
    attribution: record.attribution,
    priority: record.priority,
  };
}

export async function listBoundaryPacks(): Promise<BoundaryPackInfo[]> {
  return (await readRegistry()).map(toInfo);
}

/** Stream a pack's SHA-256 without loading a multi-GiB file into the main-process heap. */
export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on('data', (chunk: Buffer) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', resolve);
  });
  return hash.digest('hex');
}

/** Copy an inspected pack into app storage and register it (copy, unlike PMTiles). */
export async function installBoundaryPack(
  sourcePath: string,
  expectedSha256?: string,
): Promise<BoundaryPackInfo> {
  return withMutationLock(async () => {
    const existing = await readRegistry();
    if (existing.length >= PACK_MAX_COUNT) {
      throw new BoundaryPackError('limit', 'Too many boundary packs');
    }
    const inspection = await inspectBoundaryPack(sourcePath);
    const id = newPackId();
    const dest = packPath(id);
    const tmp = `${dest}.tmp`;
    await fs.mkdir(requireDir(), { recursive: true });
    let installed: BoundaryPackInspection;
    try {
      await fs.copyFile(sourcePath, tmp);
      if (expectedSha256 != null) {
        const copiedSha = await sha256File(tmp);
        if (copiedSha !== expectedSha256) {
          throw new BoundaryPackError('invalid', 'Boundary pack changed since preview');
        }
      }
      // Register metadata from the copied bytes, never from a source that may have been replaced
      // between the copy and the second inspection.
      installed = await inspectBoundaryPack(tmp, inspection.name);
      await fs.rename(tmp, dest);
    } catch (error: unknown) {
      await fs.unlink(tmp).catch(() => {});
      throw error;
    }
    const record: BoundaryPackRecord = {
      id,
      name: installed.name,
      country: installed.country,
      region: installed.region,
      datasetYear: installed.datasetYear,
      adminLevel: installed.adminLevel,
      featureCount: installed.featureCount,
      fileBytes: installed.fileBytes,
      license: installed.license,
      attribution: installed.attribution,
      priority: installed.priority ?? existing.length,
      path: dest,
    };
    try {
      await writeRegistry([...existing, record]);
    } catch (error: unknown) {
      await fs.unlink(dest).catch(() => {});
      throw error;
    }
    return toInfo(record);
  });
}

export async function removeBoundaryPack(id: string): Promise<boolean> {
  return withMutationLock(async () => {
    const packs = await readRegistry();
    const found = packs.find((pack) => pack.id === id);
    if (!found) return false;
    closePack(found.path);
    try {
      await fs.unlink(found.path);
    } catch (error: unknown) {
      if ((error as { code?: unknown }).code !== 'ENOENT') {
        throw new BoundaryPackError('io', 'Cannot delete boundary pack');
      }
    }
    await writeRegistry(packs.filter((pack) => pack.id !== id));
    return true;
  });
}

// ── Geometry ────────────────────────────────────────────────────────────────

interface Ring {
  points: [number, number][];
}

interface PolygonGeometry {
  rings: Ring[];
}

interface MultiPolygonGeometry {
  polygons: PolygonGeometry[];
}

type BoundaryGeometry = PolygonGeometry | MultiPolygonGeometry;

class WkbReader {
  private offset = 0;
  private totalPoints = 0;

  constructor(private readonly bytes: Uint8Array) {
    if (bytes.length > MAX_WKB_BYTES) throw new Error('WKB exceeds size cap');
  }

  private u8(): number {
    if (this.offset >= this.bytes.length) throw new Error('WKB truncated');
    return this.bytes[this.offset++] ?? 0;
  }

  private u32(bigEndian: boolean): number {
    if (this.offset + 4 > this.bytes.length) throw new Error('WKB truncated');
    const view = new DataView(this.bytes.buffer, this.bytes.byteOffset + this.offset, 4);
    this.offset += 4;
    return view.getUint32(0, !bigEndian);
  }

  private f64(bigEndian: boolean): number {
    if (this.offset + 8 > this.bytes.length) throw new Error('WKB truncated');
    const view = new DataView(this.bytes.buffer, this.bytes.byteOffset + this.offset, 8);
    this.offset += 8;
    return view.getFloat64(0, !bigEndian);
  }

  /** Read the byte order and type word; rejects Z/M/SRID variants we do not decode. */
  private readTypeWord(): { bigEndian: boolean; type: number } {
    const bigEndian = this.u8() === 0;
    const raw = this.u32(bigEndian);
    // EWKB dimension flags (0x80000000 Z, 0x40000000 M). Clearing the flags alone would leave
    // the extra ordinates in the stream and misread them as x/y pairs.
    if (raw & 0x80000000) throw new Error('WKB Z geometry unsupported');
    if (raw & 0x40000000) throw new Error('WKB M geometry unsupported');
    if (raw & 0x20000000) this.u32(bigEndian); // SRID
    const type = raw & 0x0fffffff;
    // ISO WKB encodes dimensions by adding 1000 (Z), 2000 (M) or 3000 (ZM).
    if (Math.floor(type / 1000) !== 0) throw new Error('WKB dimensional geometry unsupported');
    return { bigEndian, type };
  }

  read(): BoundaryGeometry {
    const { bigEndian, type } = this.readTypeWord();
    if (type === 3) return { rings: this.readRings(bigEndian) };
    if (type === 6) {
      const count = this.u32(bigEndian);
      if (count > MAX_RINGS) throw new Error('WKB polygon count exceeds cap');
      const polygons: PolygonGeometry[] = [];
      for (let i = 0; i < count; i += 1) {
        const inner = this.readTypeWord();
        if (inner.type !== 3) throw new Error('Unsupported WKB multi-part');
        polygons.push({ rings: this.readRings(inner.bigEndian) });
      }
      return { polygons };
    }
    throw new Error('Unsupported WKB geometry');
  }

  private readRings(bigEndian: boolean): Ring[] {
    const ringCount = this.u32(bigEndian);
    if (ringCount > MAX_RINGS) throw new Error('WKB ring count exceeds cap');
    const rings: Ring[] = [];
    for (let ring = 0; ring < ringCount; ring += 1) {
      const pointCount = this.u32(bigEndian);
      if (pointCount > MAX_POINTS_PER_RING) throw new Error('WKB ring point count exceeds cap');
      this.totalPoints += pointCount;
      if (this.totalPoints > MAX_TOTAL_POINTS) throw new Error('WKB point budget exceeded');
      const points: [number, number][] = [];
      for (let point = 0; point < pointCount; point += 1) {
        points.push([this.f64(bigEndian), this.f64(bigEndian)]);
      }
      rings.push({ points });
    }
    return rings;
  }
}

function parseWkb(bytes: Uint8Array): BoundaryGeometry | null {
  try {
    return new WkbReader(bytes).read();
  } catch {
    // catch-no-log-ok malformed geometry is treated as not matching
    return null;
  }
}

function pointInRing(lon: number, lat: number, ring: Ring): boolean {
  const points = ring.points;
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i];
    const b = points[j];
    if (!a || !b) continue;
    const [xi, yi] = a;
    const [xj, yj] = b;
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function pointInPolygon(lon: number, lat: number, polygon: PolygonGeometry): boolean {
  if (polygon.rings.length === 0) return false;
  if (!pointInRing(lon, lat, polygon.rings[0])) return false;
  // Holes: a point inside an odd number of nested holes is outside the polygon.
  for (let ring = 1; ring < polygon.rings.length; ring += 1) {
    if (pointInRing(lon, lat, polygon.rings[ring])) return false;
  }
  return true;
}

function pointInGeometry(lon: number, lat: number, geometry: BoundaryGeometry): boolean {
  if ('rings' in geometry) return pointInPolygon(lon, lat, geometry);
  return geometry.polygons.some((polygon) => pointInPolygon(lon, lat, polygon));
}

// ── Lookup ──────────────────────────────────────────────────────────────────

interface OpenPack {
  db: NodeSqliteDB;
}

const openPacks = new Map<string, OpenPack>();

function closePack(packPath: string): void {
  const open = openPacks.get(packPath);
  if (!open) return;
  openPacks.delete(packPath);
  try {
    open.db.close();
  } catch {
    // catch-no-log-ok close of an already-closed handle
  }
}

function getPack(packPath: string): NodeSqliteDB | null {
  const open = openPacks.get(packPath);
  if (open) return open.db;
  try {
    const db = new NodeSqliteDB(packPath, { readonly: true });
    openPacks.set(packPath, { db });
    return db;
  } catch (error: unknown) {
    console.warn(
      'mcL1605 [geo] boundary pack open failed:',
      sanitizeLogMessage(error instanceof Error ? error.message : String(error)),
    );
    return null;
  }
}

interface CandidateRow {
  row_id?: unknown;
  wkb_bytes?: unknown;
  kind?: unknown;
  name?: unknown;
  admin1?: unknown;
  admin2?: unknown;
  country?: unknown;
}

interface PackHit {
  kind: string;
  name: string;
  admin1?: string;
  admin2?: string;
  country?: string;
  admin2Label?: string;
  packId: string;
}

function locateInPack(
  record: BoundaryPackRecord,
  lat: number,
  lon: number,
  admin2Label: string | undefined,
): PackHit | null {
  const db = getPack(record.path);
  if (!db) return null;
  let rows: CandidateRow[];
  let wkbStatement: ReturnType<NodeSqliteDB['prepare']>;
  try {
    // Fetch ids and lengths first; Blobs are materialized one at a time only while the aggregate
    // budget remains, so a 64-row x 16 MiB result cannot allocate ~1 GiB before the cap runs.
    rows = db
      .prepare(
        `SELECT s.rowid AS row_id, length(s.wkb) AS wkb_bytes,
                p.kind AS kind, p.name AS name, p.admin1 AS admin1, p.admin2 AS admin2,
                p.country AS country
           FROM shapes s JOIN places p ON p.id = s.place_id
          WHERE s.minx <= ? AND s.maxx >= ? AND s.miny <= ? AND s.maxy >= ?
            AND length(s.wkb) <= ?
            AND length(p.name) <= ?
            AND length(COALESCE(p.kind, '')) <= ?
            AND length(COALESCE(p.admin1, '')) <= ?
            AND length(COALESCE(p.admin2, '')) <= ?
            AND length(COALESCE(p.country, '')) <= ?
          LIMIT ${MAX_CANDIDATES}`,
      )
      .all(
        lon,
        lon,
        lat,
        lat,
        MAX_WKB_BYTES,
        MAX_PLACE_TEXT_CHARS,
        MAX_PLACE_TEXT_CHARS,
        MAX_PLACE_TEXT_CHARS,
        MAX_PLACE_TEXT_CHARS,
        MAX_PLACE_TEXT_CHARS,
      ) as CandidateRow[];
    wkbStatement = db.prepare('SELECT wkb FROM shapes WHERE rowid = ? AND length(wkb) <= ?');
  } catch (error: unknown) {
    console.warn(
      'mcL1606 [geo] boundary query failed:',
      sanitizeLogMessage(error instanceof Error ? error.message : String(error)),
    );
    return null;
  }
  let fallback: PackHit | null = null;
  let candidateBytes = 0;
  for (const row of rows) {
    const rowId = Number(row.row_id);
    const bytes = Number(row.wkb_bytes);
    if (!Number.isSafeInteger(rowId) || !Number.isSafeInteger(bytes) || bytes <= 0) continue;
    if (bytes > MAX_WKB_BYTES) continue;
    if (candidateBytes + bytes > MAX_CANDIDATE_WKB_TOTAL_BYTES) break;
    const wkbRow = wkbStatement.get(rowId, MAX_WKB_BYTES) as { wkb?: unknown } | undefined;
    if (!(wkbRow?.wkb instanceof Uint8Array) || wkbRow.wkb.byteLength > MAX_WKB_BYTES) continue;
    candidateBytes += wkbRow.wkb.byteLength;
    const geometry = parseWkb(wkbRow.wkb);
    if (!geometry || !pointInGeometry(lon, lat, geometry)) continue;
    const kind = typeof row.kind === 'string' ? row.kind : 'place';
    const name = typeof row.name === 'string' ? row.name : '';
    if (!name) continue;
    const hit: PackHit = {
      kind,
      name,
      ...(typeof row.admin1 === 'string' ? { admin1: row.admin1 } : {}),
      ...(typeof row.admin2 === 'string' ? { admin2: row.admin2 } : {}),
      ...(typeof row.country === 'string' ? { country: row.country } : {}),
      ...(admin2Label ? { admin2Label } : {}),
      packId: record.id,
    };
    if (kind === 'place' || kind === 'cdp') return hit;
    fallback ??= hit;
  }
  return fallback;
}

export async function locatePoint(lat: number, lon: number): Promise<GeoLocatedPlace | null> {
  const packs = (await readRegistry()).sort((a, b) => b.priority - a.priority);
  let adminFallback: PackHit | null = null;
  for (const record of packs) {
    const db = getPack(record.path);
    const admin2Label = db ? (metaValue(db, 'admin2_label') ?? undefined) : undefined;
    const hit = locateInPack(record, lat, lon, admin2Label);
    if (!hit) continue;
    if (hit.kind === 'place' || hit.kind === 'cdp') return toLocatedPlace(hit);
    adminFallback ??= hit;
  }
  return adminFallback ? toLocatedPlace(adminFallback) : null;
}

function toLocatedPlace(hit: PackHit): GeoLocatedPlace {
  const isPlace = hit.kind === 'place' || hit.kind === 'cdp';
  const parts = isPlace
    ? [hit.name, hit.admin1, hit.country]
    : [hit.admin2 ?? hit.name, hit.admin1, hit.country];
  return {
    label: parts.filter(Boolean).join(', '),
    name: hit.name,
    kind: isPlace ? 'place' : hit.kind === 'admin2' ? 'admin2' : 'admin1',
    source: 'boundaries',
    ...(hit.country ? { country: hit.country } : {}),
    ...(hit.admin1 ? { admin1: hit.admin1 } : {}),
    ...(hit.admin2 ? { admin2: hit.admin2 } : {}),
    ...(hit.admin2Label ? { admin2Label: hit.admin2Label } : {}),
    packId: hit.packId,
  };
}

export function disposeBoundaryPacks(): void {
  for (const packPath of [...openPacks.keys()]) closePack(packPath);
}
