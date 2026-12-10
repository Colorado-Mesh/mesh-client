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

function createPack(filePath: string, opts: { admin2Label?: string } = {}): void {
  const db = new NodeSqliteDB(filePath);
  db.execScript(`
    CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE places (id INTEGER PRIMARY KEY, kind TEXT, name TEXT, admin1 TEXT, admin2 TEXT, country TEXT);
    CREATE TABLE shapes (place_id INTEGER, minx REAL, miny REAL, maxx REAL, maxy REAL, wkb BLOB);
  `);
  const meta = db.prepare('INSERT INTO metadata (key, value) VALUES (?, ?)');
  meta.run('format', '1');
  meta.run('name', 'Test pack');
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
    polygonWkb(-1, -1, 1, 1),
  );
  db.prepare('INSERT INTO places (kind, name, admin1, admin2, country) VALUES (?, ?, ?, ?, ?)').run(
    'admin2',
    'Test County',
    'Test Region',
    'Test County',
    'XX',
  );
  db.prepare('INSERT INTO shapes VALUES (?, ?, ?, ?, ?, ?)').run(
    2,
    2,
    2,
    4,
    4,
    polygonWkb(2, 2, 4, 4),
  );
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
});
