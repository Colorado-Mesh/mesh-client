import { mkdtempSync, rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { NodeSqliteDB } from '../db-compat';
import {
  BoundaryPackError,
  configureBoundaryPacks,
  disposeBoundaryPacks,
  inspectBoundaryPack,
  installBoundaryPack,
  listBoundaryPacks,
  locatePoint,
  removeBoundaryPack,
} from './boundary-service';

function polygonWkb(minx: number, miny: number, maxx: number, maxy: number): Buffer {
  const buffer = Buffer.alloc(1 + 4 + 4 + 4 + 5 * 16);
  let offset = 0;
  buffer.writeUInt8(1, offset);
  offset += 1;
  buffer.writeUInt32LE(3, offset);
  offset += 4;
  buffer.writeUInt32LE(1, offset);
  offset += 4;
  buffer.writeUInt32LE(5, offset);
  offset += 4;
  const points: [number, number][] = [
    [minx, miny],
    [maxx, miny],
    [maxx, maxy],
    [minx, maxy],
    [minx, miny],
  ];
  for (const [x, y] of points) {
    buffer.writeDoubleLE(x, offset);
    offset += 8;
    buffer.writeDoubleLE(y, offset);
    offset += 8;
  }
  return buffer;
}

/** EWKB PolygonZ: dimension flag plus a z ordinate that a 2D reader would misparse as x/y. */
function polygonZWkb(minx: number, miny: number, maxx: number, maxy: number): Buffer {
  const buffer = Buffer.alloc(1 + 4 + 4 + 4 + 5 * 24);
  let offset = 0;
  buffer.writeUInt8(1, offset);
  offset += 1;
  buffer.writeUInt32LE(0x80000003, offset);
  offset += 4;
  buffer.writeUInt32LE(1, offset);
  offset += 4;
  buffer.writeUInt32LE(5, offset);
  offset += 4;
  const points: [number, number][] = [
    [minx, miny],
    [maxx, miny],
    [maxx, maxy],
    [minx, maxy],
    [minx, miny],
  ];
  for (const [x, y] of points) {
    buffer.writeDoubleLE(x, offset);
    offset += 8;
    buffer.writeDoubleLE(y, offset);
    offset += 8;
    buffer.writeDoubleLE(0, offset);
    offset += 8;
  }
  return buffer;
}

function createPack(
  filePath: string,
  opts: {
    admin2Label?: string;
    priority?: number;
    packName?: string;
    dimensionZ?: boolean;
  } = {},
): void {
  const wkb = opts.dimensionZ ? polygonZWkb : polygonWkb;
  const db = new NodeSqliteDB(filePath);
  db.execScript(`
    CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE places (id INTEGER PRIMARY KEY, kind TEXT, name TEXT, admin1 TEXT, admin2 TEXT, country TEXT);
    CREATE TABLE shapes (place_id INTEGER, minx REAL, miny REAL, maxx REAL, maxy REAL, wkb BLOB);
    CREATE INDEX shapes_bbox ON shapes (minx, maxx, miny, maxy);
  `);
  const meta = db.prepare('INSERT INTO metadata (key, value) VALUES (?, ?)');
  meta.run('format', '1');
  meta.run('name', opts.packName ?? 'Test pack');
  if (opts.priority != null) meta.run('priority', String(opts.priority));
  meta.run('country', 'XX');
  meta.run('region', 'Test Region');
  meta.run('admin2_label', opts.admin2Label ?? 'County');
  meta.run('dataset_year', '2026');
  meta.run('license', 'Test licence');
  meta.run('attribution', '© Test');
  meta.run('feature_count', '2');
  db.prepare('INSERT INTO places (kind, name, admin1, admin2, country) VALUES (?, ?, ?, ?, ?)').run(
    'place',
    'Québec Testville',
    'Test Region',
    null,
    'XX',
  );
  db.prepare('INSERT INTO shapes VALUES (?, ?, ?, ?, ?, ?)').run(
    1,
    -1,
    -1,
    1,
    1,
    wkb(-1, -1, 1, 1),
  );
  db.prepare('INSERT INTO places (kind, name, admin1, admin2, country) VALUES (?, ?, ?, ?, ?)').run(
    'admin2',
    'Test County',
    'Test Region',
    'Test County',
    'XX',
  );
  db.prepare('INSERT INTO shapes VALUES (?, ?, ?, ?, ?, ?)').run(2, 2, 2, 4, 4, wkb(2, 2, 4, 4));
  db.close();
}

describe('boundary packs', () => {
  let root: string;
  let packsDir: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'mesh-boundary-'));
    packsDir = path.join(root, 'packs');
    configureBoundaryPacks(packsDir);
  });

  afterEach(() => {
    disposeBoundaryPacks();
    rmSync(root, { recursive: true, force: true });
  });

  it('inspects, installs, lists and locates world-wide place names', async () => {
    const source = path.join(root, 'source.sqlite');
    createPack(source);
    const inspection = await inspectBoundaryPack(source);
    expect(inspection.featureCount).toBe(2);
    expect(inspection.country).toBe('XX');

    const info = await installBoundaryPack(source);
    expect(info.featureCount).toBe(2);
    expect(await listBoundaryPacks()).toHaveLength(1);

    const inside = await locatePoint(0, 0);
    expect(inside?.kind).toBe('place');
    expect(inside?.name).toBe('Québec Testville');
    expect(inside?.source).toBe('boundaries');

    const outside = await locatePoint(3, 3);
    expect(outside?.kind).toBe('admin2');
    expect(outside?.admin2Label).toBe('County');
    expect(outside?.name).toBe('Test County');

    expect(await locatePoint(10, 10)).toBeNull();
    expect(await removeBoundaryPack(info.id)).toBe(true);
    expect(await locatePoint(0, 0)).toBeNull();
  });

  it('rejects files that are not boundary packs', async () => {
    const bogus = path.join(root, 'bogus.sqlite');
    await fs.writeFile(bogus, 'not sqlite');
    await expect(inspectBoundaryPack(bogus)).rejects.toBeInstanceOf(BoundaryPackError);
  });

  it('uses the pack admin2 label for non-US wording', async () => {
    const source = path.join(root, 'canada.sqlite');
    createPack(source, { admin2Label: 'Regional district' });
    await installBoundaryPack(source);
    const outside = await locatePoint(3, 3);
    expect(outside?.admin2Label).toBe('Regional district');
  });

  it('rejects dimensional WKB instead of misreading z as x/y', async () => {
    const source = path.join(root, 'z.sqlite');
    createPack(source, { dimensionZ: true });
    await expect(inspectBoundaryPack(source)).rejects.toBeInstanceOf(BoundaryPackError);
  });

  it('rejects packs whose required objects are views', async () => {
    const source = path.join(root, 'view.sqlite');
    const wkbHex = polygonWkb(-1, -1, 1, 1).toString('hex');
    const db = new NodeSqliteDB(source);
    db.execScript(`
      CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE places (id INTEGER PRIMARY KEY, kind TEXT, name TEXT, admin1 TEXT, admin2 TEXT, country TEXT);
      CREATE VIEW shapes AS SELECT 1 AS place_id, -1 AS minx, -1 AS miny, 1 AS maxx, 1 AS maxy, x'${wkbHex}' AS wkb;
    `);
    const meta = db.prepare('INSERT INTO metadata (key, value) VALUES (?, ?)');
    meta.run('format', '1');
    meta.run('name', 'View pack');
    meta.run('feature_count', '1');
    db.close();
    await expect(inspectBoundaryPack(source)).rejects.toBeInstanceOf(BoundaryPackError);
  });

  it('caps oversized metadata and place text before materialization', async () => {
    const source = path.join(root, 'huge.sqlite');
    createPack(source);
    const db = new NodeSqliteDB(source);
    db.prepare('UPDATE metadata SET value = ? WHERE key = ?').run('x'.repeat(20 * 1024), 'name');
    db.prepare('UPDATE places SET name = ? WHERE id = 1').run('y'.repeat(2 * 1024));
    db.close();

    const inspection = await inspectBoundaryPack(source);
    expect(inspection.name).toBe('huge');
    expect(await locatePoint(0, 0)).toBeNull();
  });

  it('requires the bounding-box index on shapes', async () => {
    const source = path.join(root, 'unindexed.sqlite');
    createPack(source);
    const db = new NodeSqliteDB(source);
    db.execScript('DROP INDEX shapes_bbox');
    db.close();
    await expect(inspectBoundaryPack(source)).rejects.toBeInstanceOf(BoundaryPackError);
  });

  it('rejects a bbox index whose leading column cannot serve the query', async () => {
    const source = path.join(root, 'wrong-prefix.sqlite');
    createPack(source);
    const db = new NodeSqliteDB(source);
    db.execScript('DROP INDEX shapes_bbox');
    db.execScript('CREATE INDEX shapes_bbox ON shapes (place_id, minx, maxx, miny, maxy)');
    db.close();
    await expect(inspectBoundaryPack(source)).rejects.toBeInstanceOf(BoundaryPackError);
  });

  it('bounds catalog DDL before validating the spatial index', async () => {
    const source = path.join(root, 'huge-ddl.sqlite');
    createPack(source);
    const db = new NodeSqliteDB(source);
    db.execScript('DROP INDEX shapes_bbox');
    db.execScript(
      `CREATE INDEX shapes_bbox ON shapes (minx, maxx, miny, maxy) /* ${'x'.repeat(20 * 1024)} */`,
    );
    db.close();
    await expect(inspectBoundaryPack(source)).rejects.toBeInstanceOf(BoundaryPackError);
  });

  it('keeps the priority declared by the pack regardless of import order', async () => {
    const high = path.join(root, 'high.sqlite');
    const low = path.join(root, 'low.sqlite');
    createPack(high, { priority: 100, packName: 'High priority' });
    createPack(low, { priority: 0 });
    const highInfo = await installBoundaryPack(high);
    expect(highInfo.priority).toBe(100);
    await installBoundaryPack(low);
    const hit = await locatePoint(0, 0);
    expect(hit?.packId).toBe(highInfo.id);
    expect(hit?.label).toBe('Québec Testville, Test Region, XX');
  });

  it('binds installation to the previewed file digest', async () => {
    const source = path.join(root, 'digest.sqlite');
    createPack(source);
    await expect(installBoundaryPack(source, '00'.repeat(32))).rejects.toBeInstanceOf(
      BoundaryPackError,
    );
    expect(await listBoundaryPacks()).toEqual([]);
  });

  it('serializes overlapping removals so neither registration is resurrected', async () => {
    const a = path.join(root, 'a.sqlite');
    const b = path.join(root, 'b.sqlite');
    createPack(a);
    createPack(b);
    const infoA = await installBoundaryPack(a);
    const infoB = await installBoundaryPack(b);
    const [removedA, removedB] = await Promise.all([
      removeBoundaryPack(infoA.id),
      removeBoundaryPack(infoB.id),
    ]);
    expect(removedA).toBe(true);
    expect(removedB).toBe(true);
    expect(await listBoundaryPacks()).toEqual([]);
  });

  it('refuses to treat an unreadable registry as empty', async () => {
    await fs.mkdir(packsDir, { recursive: true });
    await fs.writeFile(path.join(packsDir, 'registry.json'), '{not json', 'utf8');
    const source = path.join(root, 'source.sqlite');
    createPack(source);
    await expect(installBoundaryPack(source)).rejects.toBeInstanceOf(BoundaryPackError);
  });
});
