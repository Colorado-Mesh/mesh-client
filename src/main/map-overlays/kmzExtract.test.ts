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
