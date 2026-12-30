// @vitest-environment node
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  canonicalLinuxZipNames,
  linuxZipArchFromBuilderName,
  renameLinuxZipArtifacts,
} from './rename-linux-zip-artifacts.mjs';

const VERSION = '6.18.0';
const tempDirs = [];

function makeReleaseDir() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mesh-linux-zip-rename-'));
  tempDirs.push(dir);
  mkdirSync(dir, { recursive: true });
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('rename Linux zip artifacts', () => {
  it('maps electron-builder default names to arch-qualified portable names', () => {
    expect(linuxZipArchFromBuilderName(`mesh-client-${VERSION}.zip`, VERSION)).toBe('x64');
    expect(linuxZipArchFromBuilderName(`mesh-client-${VERSION}-arm64.zip`, VERSION)).toBe('arm64');
    expect(linuxZipArchFromBuilderName(`Mesh-client-${VERSION}-mac.zip`, VERSION)).toBeNull();
    expect(canonicalLinuxZipNames(VERSION)).toEqual({
      x64: `Mesh-client-${VERSION}-linux-x64.zip`,
      arm64: `Mesh-client-${VERSION}-linux-arm64.zip`,
    });
  });

  it('renames both arches and leaves other release files alone', () => {
    const dir = makeReleaseDir();
    writeFileSync(path.join(dir, `mesh-client-${VERSION}.zip`), 'x64');
    writeFileSync(path.join(dir, `mesh-client-${VERSION}-arm64.zip`), 'arm64');
    writeFileSync(path.join(dir, `Mesh-client-${VERSION}.AppImage`), 'appimage');
    expect(renameLinuxZipArtifacts(dir, VERSION)).toEqual([
      `Mesh-client-${VERSION}-linux-x64.zip`,
      `Mesh-client-${VERSION}-linux-arm64.zip`,
    ]);
    expect(readdirSync(dir).sort()).toEqual(
      [
        `Mesh-client-${VERSION}-linux-arm64.zip`,
        `Mesh-client-${VERSION}-linux-x64.zip`,
        `Mesh-client-${VERSION}.AppImage`,
      ].sort(),
    );
  });

  it('is idempotent when names are already canonical', () => {
    const dir = makeReleaseDir();
    writeFileSync(path.join(dir, `Mesh-client-${VERSION}-linux-x64.zip`), 'x64');
    writeFileSync(path.join(dir, `Mesh-client-${VERSION}-linux-arm64.zip`), 'arm64');
    expect(renameLinuxZipArtifacts(dir, VERSION)).toEqual([
      `Mesh-client-${VERSION}-linux-x64.zip`,
      `Mesh-client-${VERSION}-linux-arm64.zip`,
    ]);
  });

  it('replaces leftover canonical zips with a single fresh builder zip', () => {
    const dir = makeReleaseDir();
    writeFileSync(path.join(dir, `Mesh-client-${VERSION}-linux-x64.zip`), 'stale-x64');
    writeFileSync(path.join(dir, `Mesh-client-${VERSION}-linux-arm64.zip`), 'stale-arm64');
    writeFileSync(path.join(dir, `mesh-client-${VERSION}.zip`), 'fresh-x64');
    writeFileSync(path.join(dir, `mesh-client-${VERSION}-arm64.zip`), 'fresh-arm64');
    expect(renameLinuxZipArtifacts(dir, VERSION)).toEqual([
      `Mesh-client-${VERSION}-linux-x64.zip`,
      `Mesh-client-${VERSION}-linux-arm64.zip`,
    ]);
    expect(readFileSync(path.join(dir, `Mesh-client-${VERSION}-linux-x64.zip`), 'utf-8')).toBe(
      'fresh-x64',
    );
    expect(readFileSync(path.join(dir, `Mesh-client-${VERSION}-linux-arm64.zip`), 'utf-8')).toBe(
      'fresh-arm64',
    );
    expect(readdirSync(dir).sort()).toEqual(
      [`Mesh-client-${VERSION}-linux-arm64.zip`, `Mesh-client-${VERSION}-linux-x64.zip`].sort(),
    );
  });

  it('rejects ambiguous builder zip outputs', () => {
    const dir = makeReleaseDir();
    writeFileSync(path.join(dir, `mesh-client-${VERSION}.zip`), 'x64-a');
    writeFileSync(path.join(dir, `Mesh-client-${VERSION}.zip`), 'x64-b');
    writeFileSync(path.join(dir, `mesh-client-${VERSION}-arm64.zip`), 'arm64');
    const builderX64 = readdirSync(dir).filter(
      (name) => name === `mesh-client-${VERSION}.zip` || name === `Mesh-client-${VERSION}.zip`,
    );
    // OS-specific: case-insensitive volumes collapse the two x64 builder names into one file.
    if (builderX64.length < 2) {
      expect(renameLinuxZipArtifacts(dir, VERSION)).toEqual([
        `Mesh-client-${VERSION}-linux-x64.zip`,
        `Mesh-client-${VERSION}-linux-arm64.zip`,
      ]);
      return;
    }
    expect(() => renameLinuxZipArtifacts(dir, VERSION)).toThrow(
      /at most one x64 Linux builder zip/,
    );
  });
});
