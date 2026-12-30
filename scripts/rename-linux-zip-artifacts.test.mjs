// @vitest-environment node
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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
});
