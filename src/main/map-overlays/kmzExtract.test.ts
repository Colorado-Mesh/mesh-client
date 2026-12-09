import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { strToU8, zipSync } from 'fflate';
import { describe, expect, it, vi } from 'vitest';

import {
  MAP_OVERLAY_KMZ_MAX_ENTRIES,
  MAP_OVERLAY_KMZ_MAX_UNCOMPRESSED_BYTES,
  MAP_OVERLAY_MAX_BYTES,
} from '@/shared/mapOverlays/types';

import { assertSafeZipEntryName, extractKmlTextFromKmz, KmzExtractError } from './kmzExtract';

function zipWith(entries: Record<string, string | Buffer>): Buffer {
  const files: Record<string, Uint8Array> = {};
  for (const [name, data] of Object.entries(entries)) {
    files[name] = typeof data === 'string' ? strToU8(data) : new Uint8Array(data);
  }
  return Buffer.from(zipSync(files));
}

/** Overwrite the uncompressed-size field of every central-directory record (forged header). */

/** Append empty local-file headers before the central directory without updating EOCD counts. */
function injectLocalOnlyEntries(zip: Buffer, extraNames: string[]): Buffer {
  // Find end of central directory (signature 0x06054b50), then central-directory offset.
  let eocd = -1;
  for (let i = zip.length - 22; i >= 0; i -= 1) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('EOCD not found');
  const cdOffset = zip.readUInt32LE(eocd + 16);
  const locals = Buffer.concat(
    extraNames.map((name) => {
      const nameBuf = Buffer.from(name, 'utf8');
      const local = Buffer.alloc(30 + nameBuf.length);
      local.writeUInt32LE(0x04034b50, 0); // local file header
      local.writeUInt16LE(20, 4); // version needed
      local.writeUInt16LE(0, 6); // flags
      local.writeUInt16LE(0, 8); // stored
      local.writeUInt16LE(0, 10); // time
      local.writeUInt16LE(0, 12); // date
      local.writeUInt32LE(0, 14); // crc
      local.writeUInt32LE(0, 18); // compressed size
      local.writeUInt32LE(0, 22); // uncompressed size
      local.writeUInt16LE(nameBuf.length, 26);
      local.writeUInt16LE(0, 28); // extra len
      nameBuf.copy(local, 30);
      return local;
    }),
  );
  const beforeCd = zip.subarray(0, cdOffset);
  const fromCd = zip.subarray(cdOffset);
  const out = Buffer.concat([beforeCd, locals, fromCd]);
  // Patch EOCD central-directory offset to account for inserted locals.
  const newEocd = eocd + locals.length;
  out.writeUInt32LE(cdOffset + locals.length, newEocd + 16);
  return out;
}

function forgeCentralDirectorySizes(zip: Buffer, declaredSize: number): Buffer {
  const forged = Buffer.from(zip);
  for (let i = 0; i + 46 <= forged.length; i += 1) {
    if (forged.readUInt32LE(i) === 0x02014b50) forged.writeUInt32LE(declaredSize, i + 24);
  }
  return forged;
}

describe('assertSafeZipEntryName', () => {
  const root = path.join(tmpdir(), 'mesh-kmz-guard-test');

  it('rejects path traversal and absolute entries ', () => {
    expect(() => assertSafeZipEntryName('../evil.kml', root)).toThrow(KmzExtractError);
    expect(() => assertSafeZipEntryName('/tmp/evil.kml', root)).toThrow(KmzExtractError);
    expect(() => assertSafeZipEntryName('ok/doc.kml', root)).not.toThrow();
  });
});

describe('extractKmlTextFromKmz', () => {
  it('extracts doc.kml via mkdtempSync(mesh-kmz-)', async () => {
    const spy = vi.spyOn(fs, 'mkdtempSync');
    const buf = zipWith({
      'doc.kml': `<kml><Placemark><Point><coordinates>1,2</coordinates></Point></Placemark></kml>`,
      'readme.txt': 'ignore me',
    });
    const text = await extractKmlTextFromKmz(buf);
    expect(text).toContain('<coordinates>1,2</coordinates>');
    expect(spy).toHaveBeenCalled();
    const arg = spy.mock.calls[0]?.[0];
    expect(typeof arg === 'string' ? arg : '').toContain(path.join(tmpdir(), 'mesh-kmz-'));
    spy.mockRestore();
  });

  it('rejects archives with no KML', async () => {
    const buf = zipWith({ 'only.txt': 'nope' });
    await expect(extractKmlTextFromKmz(buf)).rejects.toMatchObject({ code: 'empty' });
  });

  it('rejects oversize input buffers', async () => {
    const big = Buffer.alloc(50 * 1024 * 1024 + 1);
    await expect(extractKmlTextFromKmz(big)).rejects.toMatchObject({ code: 'too_large' });
  });

  it('rejects bytes that are not a zip archive', async () => {
    await expect(extractKmlTextFromKmz(Buffer.from('not a zip file at all'))).rejects.toMatchObject(
      { code: 'unsafe_zip' },
    );
  });

  it('rejects a forged zip64 entry count without walking the whole count', async () => {
    const base = zipWith({ 'doc.kml': '<kml/>' });
    let eocd = -1;
    for (let i = base.length - 22; i >= 0; i -= 1) {
      if (base.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    expect(eocd).toBeGreaterThanOrEqual(0);
    const cdOffset = base.readUInt32LE(eocd + 16);
    const count = 0x01000000;
    const zip64 = Buffer.alloc(56);
    zip64.writeUInt32LE(0x06064b50, 0);
    zip64.writeBigUInt64LE(44n, 4);
    zip64.writeUInt16LE(45, 12);
    zip64.writeUInt16LE(45, 14);
    zip64.writeBigUInt64LE(BigInt(count), 24);
    zip64.writeBigUInt64LE(BigInt(count), 32);
    zip64.writeBigUInt64LE(BigInt(cdOffset), 48);
    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(eocd), 8);
    locator.writeUInt32LE(1, 16);
    const forged = Buffer.concat([base.subarray(0, eocd), zip64, locator, base.subarray(eocd)]);
    const started = Date.now();
    await expect(extractKmlTextFromKmz(forged)).rejects.toMatchObject({ code: 'unsafe_zip' });
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('rejects archives with too many entries', async () => {
    const entries: Record<string, string> = {};
    for (let i = 0; i <= MAP_OVERLAY_KMZ_MAX_ENTRIES; i += 1) entries[`f${i}.txt`] = 'x';
    await expect(extractKmlTextFromKmz(zipWith(entries))).rejects.toMatchObject({
      code: 'unsafe_zip',
    });
  });

  it('rejects a declared uncompressed size over the limit before inflating', async () => {
    const buf = zipWith({
      'doc.kml': Buffer.alloc(MAP_OVERLAY_KMZ_MAX_UNCOMPRESSED_BYTES + 1, 0x20),
    });
    expect(buf.byteLength).toBeLessThan(MAP_OVERLAY_MAX_BYTES);
    await expect(extractKmlTextFromKmz(buf)).rejects.toMatchObject({ code: 'too_large' });
  });

  it('rejects local-only entries that exceed the entry limit despite a small central directory', async () => {
    const base = zipWith({
      'doc.kml': `<kml><Placemark><Point><coordinates>1,2</coordinates></Point></Placemark></kml>`,
    });
    const extras = Array.from({ length: MAP_OVERLAY_KMZ_MAX_ENTRIES }, (_, i) => `x${i}.txt`);
    const forged = injectLocalOnlyEntries(base, extras);
    await expect(extractKmlTextFromKmz(forged)).rejects.toMatchObject({ code: 'unsafe_zip' });
  });

  it('stops inflating when central-directory sizes under-report a zip bomb', async () => {
    const bomb = zipWith({
      'doc.kml': Buffer.alloc(MAP_OVERLAY_KMZ_MAX_UNCOMPRESSED_BYTES + 1, 0x20),
    });
    const forged = forgeCentralDirectorySizes(bomb, 16);
    await expect(extractKmlTextFromKmz(forged)).rejects.toMatchObject({ code: 'too_large' });
  });

  it('cleans up the temp directory when extraction fails', async () => {
    const spy = vi.spyOn(fs, 'mkdtempSync');
    await expect(extractKmlTextFromKmz(Buffer.from('garbage'))).rejects.toBeInstanceOf(
      KmzExtractError,
    );
    const dir = spy.mock.results[0]?.value as string;
    expect(fs.existsSync(dir)).toBe(false);
    spy.mockRestore();
  });
});
