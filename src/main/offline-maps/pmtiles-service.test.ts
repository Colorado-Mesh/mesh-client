import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  disposePmtilesReader,
  inspectPmtilesFile,
  PmtilesError,
  readPmtilesTile,
} from './pmtiles-service';

const roots: string[] = [];

const PNG_1X1 = Buffer.from(
  // fallow-ignore-next-line added-suppression -- test fixture, not a secret
  // eslint-disable-next-line no-secrets/no-secrets -- 1x1 PNG test fixture, not a secret
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

function u64(value: number): Buffer {
  const out = Buffer.alloc(8);
  out.writeBigUInt64LE(BigInt(value));
  return out;
}

function varint(value: number): Buffer {
  const out: number[] = [];
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest & 0x7f) | 0x80);
    rest = Math.floor(rest / 128);
  }
  out.push(rest);
  return Buffer.from(out);
}

/** Minimal PMTiles v3 archive: one PNG tile at z0/x0/y0, uncompressed directories. */
function buildFixture(): Buffer {
  const tile = PNG_1X1;
  const root = Buffer.concat([varint(1), varint(0), varint(1), varint(tile.length), varint(1)]);
  const metadata = Buffer.from('{}');
  const header = Buffer.alloc(127);
  Buffer.from('PMTiles', 'latin1').copy(header, 0);
  header.writeUInt8(3, 7);
  u64(127).copy(header, 8);
  u64(root.length).copy(header, 16);
  u64(127 + root.length).copy(header, 24);
  u64(metadata.length).copy(header, 32);
  u64(0).copy(header, 40);
  u64(0).copy(header, 48);
  u64(127 + root.length + metadata.length).copy(header, 56);
  u64(tile.length).copy(header, 64);
  u64(1).copy(header, 72);
  u64(1).copy(header, 80);
  u64(1).copy(header, 88);
  header.writeUInt8(1, 96);
  header.writeUInt8(1, 97);
  header.writeUInt8(1, 98);
  header.writeUInt8(2, 99);
  header.writeUInt8(0, 100);
  header.writeUInt8(0, 101);
  return Buffer.concat([header, root, metadata, tile]);
}

async function tempFile(name: string, bytes: Buffer): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mesh-pmtiles-'));
  roots.push(root);
  const filePath = path.join(root, name);
  await fs.writeFile(filePath, bytes);
  return filePath;
}

describe('PMTiles inspection', () => {
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
  });

  it('reads a minimal raster archive end to end', async () => {
    const filePath = await tempFile('ok.pmtiles', buildFixture());
    const info = await inspectPmtilesFile(filePath);
    expect(info.format).toBe('png');
    expect(info.minZoom).toBe(0);
    expect(info.maxZoom).toBe(0);
    const tile = await readPmtilesTile(filePath, 0, 0, 0);
    expect(tile?.equals(PNG_1X1)).toBe(true);
    expect(await readPmtilesTile(filePath, 1, 0, 0)).toBeNull();
    await disposePmtilesReader();
  });

  it('rejects a file without the PMTiles magic', async () => {
    const filePath = await tempFile('bad.pmtiles', Buffer.from('not a pmtiles archive'));
    await expect(inspectPmtilesFile(filePath)).rejects.toMatchObject({
      code: 'pmtiles_invalid',
    });
  });

  it('rejects an empty file as invalid, not too large', async () => {
    const filePath = await tempFile('empty.pmtiles', Buffer.alloc(0));
    await expect(inspectPmtilesFile(filePath)).rejects.toMatchObject({
      code: 'pmtiles_invalid',
    });
  });

  it('rejects a malformed signature byte after the first two', async () => {
    const bytes = buildFixture();
    bytes.write('X', 6, 'latin1');
    const filePath = await tempFile('magic.pmtiles', bytes);
    await expect(inspectPmtilesFile(filePath)).rejects.toMatchObject({
      code: 'pmtiles_invalid',
    });
  });

  it('rejects an unusable zoom range before confirmation', async () => {
    const bytes = buildFixture();
    bytes.writeUInt8(19, 100);
    bytes.writeUInt8(20, 101);
    const filePath = await tempFile('zooms.pmtiles', bytes);
    await expect(inspectPmtilesFile(filePath)).rejects.toMatchObject({
      code: 'pmtiles_invalid',
    });
  });

  it('rejects an unsupported tile compression code', async () => {
    const bytes = buildFixture();
    bytes.writeUInt8(99, 98);
    const filePath = await tempFile('compression.pmtiles', bytes);
    await expect(inspectPmtilesFile(filePath)).rejects.toMatchObject({
      code: 'pmtiles_unsupported_compression',
    });
  });

  it('stops serving tiles after the archive is moved', async () => {
    const filePath = await tempFile('moved.pmtiles', buildFixture());
    await disposePmtilesReader();
    expect((await readPmtilesTile(filePath, 0, 0, 0))?.equals(PNG_1X1)).toBe(true);
    await fs.rename(filePath, `${filePath}.moved`);
    await expect(readPmtilesTile(filePath, 0, 0, 0)).rejects.toMatchObject({ code: 'io' });
    await disposePmtilesReader();
  });

  it('rejects a truncated tile range instead of returning partial bytes', async () => {
    const bytes = buildFixture();
    // Remove bytes from the tile body while the directory still claims the full length.
    const truncated = bytes.subarray(0, bytes.length - 5);
    const filePath = await tempFile('truncated.pmtiles', truncated);
    await expect(readPmtilesTile(filePath, 0, 0, 0)).rejects.toBeInstanceOf(PmtilesError);
    await disposePmtilesReader();
  });

  it('rejects a missing file', async () => {
    await expect(inspectPmtilesFile('/definitely/missing/archive.pmtiles')).rejects.toMatchObject({
      code: 'io',
    });
  });
});
