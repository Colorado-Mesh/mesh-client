// @vitest-environment node
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  isAttestedReleaseArtifactFileName,
  isUpdateArtifactFileName,
} from './lib/update-manifest.mjs';
import { stampedInstallerName } from './rename-test-build-artifacts.mjs';
import {
  canonicalWinZipNames,
  findWinZip,
  renameWinZipArtifacts,
  winZipArchFromBuilderName,
} from './rename-win-zip-artifacts.mjs';

const V = '6.19.0';
const X64 = `Mesh-client-${V}-win-x64.zip`;
const ARM64 = `Mesh-client-${V}-win-arm64.zip`;

describe('Windows zip names', () => {
  let dir;
  const put = (name, body = name) => writeFileSync(path.join(dir, name), body);

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'mesh-win-zip-names-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('maps builder and canonical names only', () => {
    expect(canonicalWinZipNames(V)).toEqual({ x64: X64, arm64: ARM64 });
    expect(winZipArchFromBuilderName(`Mesh-client-${V}-win.zip`, V)).toBe('x64');
    expect(winZipArchFromBuilderName(`Mesh-client-${V}-arm64-win.zip`, V)).toBe('arm64');
    expect(winZipArchFromBuilderName(X64, V)).toBe('x64');
    expect(winZipArchFromBuilderName(ARM64, V)).toBe('arm64');
    expect(winZipArchFromBuilderName(`Mesh-client-${V}-mac.zip`, V)).toBeNull();
    expect(winZipArchFromBuilderName(`Mesh-client-${V}-linux-x64.zip`, V)).toBeNull();
  });

  it('renames builder output, replaces stale zips, and is idempotent', () => {
    put(X64, 'stale');
    put(`Mesh-client-${V}-win.zip`, 'fresh');
    put(`Mesh-client-${V}-arm64-win.zip`);
    expect(renameWinZipArtifacts(dir, V)).toEqual([X64, ARM64]);
    expect(renameWinZipArtifacts(dir, V)).toEqual([X64, ARM64]);
    expect(readdirSync(dir).sort()).toEqual([ARM64, X64]);
    expect(readFileSync(path.join(dir, X64), 'utf8')).toBe('fresh');
  });

  it('fails when an architecture is missing', () => {
    put(X64);
    expect(() => renameWinZipArtifacts(dir, V)).toThrow(/Missing arm64 Windows zip/);
  });

  it.each(['x64', 'arm64'])('finds and attests the %s zip, stamped or not', (arch) => {
    const names = [X64, ARM64];
    const stamped = names.map((name) => stampedInstallerName(name, 7));
    const expected = canonicalWinZipNames(V)[arch];
    expect(findWinZip(V, arch, names)).toBe(expected);
    expect(findWinZip(V, arch, stamped)).toBe(stampedInstallerName(expected, 7));
    for (const name of [expected, stampedInstallerName(expected, 7)]) {
      expect(isAttestedReleaseArtifactFileName(name)).toBe(true);
      expect(isUpdateArtifactFileName(name)).toBe(false);
    }
  });

  it('rejects missing or duplicate zips', () => {
    expect(() => findWinZip(V, 'x64', [ARM64])).toThrow(/found 0/);
    expect(() => findWinZip(V, 'x64', [X64, stampedInstallerName(X64, 7)])).toThrow(/found 2/);
  });
});
