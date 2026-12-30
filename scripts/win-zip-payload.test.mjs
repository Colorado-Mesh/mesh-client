// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { parseWinZipLaunchArgs } from './test-win-zip-launch.mjs';
import {
  extractAndVerifyWinZip,
  isSafeWinZipEntry,
  listWinZipEntries,
  windowsTarPath,
} from './win-zip-payload.mjs';

/** Minimal stored zip with empty entries. */
function buildZip(names) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const name of names) {
    const bytes = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(bytes.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(bytes.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, bytes);
    centrals.push(central, bytes);
    offset += 30 + bytes.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

function fakePe(machine) {
  const body = Buffer.alloc(1024 * 1024);
  body.write('MZ', 0, 'latin1');
  body.writeUInt32LE(0x40, 0x3c);
  body.write('PE\0\0', 0x40, 'latin1');
  body.writeUInt16LE(machine, 0x44);
  return body;
}

let dir;
let zipPath;
let destDir;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'mesh-win-zip-payload-'));
  zipPath = path.join(dir, 'app.zip');
  destDir = path.join(dir, 'out');
  mkdirSync(destDir);
  writeFileSync(zipPath, buildZip(['Mesh-client.exe', 'resources/app.asar']));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('listWinZipEntries', () => {
  it('lists entries', () => {
    expect(listWinZipEntries(zipPath, { minBytes: 0 })).toEqual([
      'Mesh-client.exe',
      'resources/app.asar',
    ]);
  });

  it('rejects small, foreign, truncated, and oversized archives', () => {
    expect(() => listWinZipEntries(zipPath)).toThrow(/too small/);
    expect(() => listWinZipEntries(zipPath, { minBytes: 0, maxEntries: 1 })).toThrow(/too many/);
    writeFileSync(zipPath, buildZip(['a']).subarray(0, 60));
    expect(() => listWinZipEntries(zipPath, { minBytes: 0 })).toThrow(/end-of-central-directory/);
    writeFileSync(zipPath, Buffer.alloc(64));
    expect(() => listWinZipEntries(zipPath, { minBytes: 0 })).toThrow(/Not a ZIP/);
  });

  it('rejects traversal entries', () => {
    writeFileSync(zipPath, buildZip(['../evil.exe']));
    expect(() => listWinZipEntries(zipPath, { minBytes: 0 })).toThrow(/escapes/);
  });

  it.each(['/abs', '\\abs', 'C:/x', 'a/../../b', 'a\\..\\b', 'a/.. /b', 'a:stream', ''])(
    'treats %j as unsafe',
    (entry) => {
      expect(isSafeWinZipEntry(entry)).toBe(false);
    },
  );

  it.each(['resources/', 'resources/app.asar', '.hidden', 'a..b'])('treats %j as safe', (entry) => {
    expect(isSafeWinZipEntry(entry)).toBe(true);
  });
});

describe('extractAndVerifyWinZip', () => {
  const extract = (_zip, dest) => {
    writeFileSync(path.join(dest, 'Mesh-client.exe'), 'exe');
    const sidecarDir = path.join(dest, 'resources', 'reticulum-sidecar');
    mkdirSync(sidecarDir, { recursive: true });
    writeFileSync(path.join(sidecarDir, 'mesh-client-reticulum.exe'), fakePe(0x8664));
  };
  const verify = (overrides = {}) =>
    extractAndVerifyWinZip({ zipPath, destDir, arch: 'x64', extract, minBytes: 0, ...overrides });

  it('returns the extracted executable', () => {
    expect(verify()).toBe(path.join(destDir, 'Mesh-client.exe'));
  });

  it('rejects a missing executable', () => {
    expect(() => verify({ extract: () => {} })).toThrow(/missing Mesh-client.exe/);
  });

  it('rejects the wrong sidecar architecture', () => {
    expect(() => verify({ arch: 'arm64' })).toThrow(/expected arm64/);
  });

  it('rejects an NSIS uninstaller', () => {
    writeFileSync(path.join(destDir, 'Uninstall Mesh-client.exe'), 'x');
    expect(() => verify()).toThrow(/must not contain/);
  });

  it('rejects entries hidden by an understated entry count before extracting', () => {
    const zip = buildZip(['Mesh-client.exe', '../evil.exe']);
    zip.writeUInt16LE(1, zip.length - 22 + 8);
    zip.writeUInt16LE(1, zip.length - 22 + 10);
    writeFileSync(zipPath, zip);
    expect(() =>
      verify({
        extract: () => {
          throw new Error('extracted');
        },
      }),
    ).toThrow(/central directory is corrupt/);
  });

  it('does not extract an unsafe archive', () => {
    writeFileSync(zipPath, buildZip(['../evil.exe']));
    expect(() =>
      verify({
        extract: () => {
          throw new Error('extracted');
        },
      }),
    ).toThrow(/escapes/);
  });
});

describe('Windows zip smoke helpers', () => {
  it('uses the absolute system tar.exe', () => {
    expect(windowsTarPath({})).toBe('C:\\Windows\\System32\\tar.exe');
    expect(() => windowsTarPath({ SystemRoot: 'Windows' })).toThrow(/not absolute/);
  });

  it('parses the launch architecture', () => {
    expect(parseWinZipLaunchArgs(['--arch', 'arm64'])).toBe('arm64');
    expect(() => parseWinZipLaunchArgs(['--arch', 'ia32'])).toThrow(/Usage/);
    expect(() => parseWinZipLaunchArgs([])).toThrow(/Usage/);
  });
});
