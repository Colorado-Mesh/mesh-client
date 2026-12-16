import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { fingerprintMlxHelperInstall, measureHelperDirectory } from './helperStaleness';
import { MLX_HELPER_SIDE_BUNDLES } from './mlxHelperInstall';

function makeHelper(root: string, binaryContents: string): string {
  const dir = path.join(root, 'helper');
  fs.mkdirSync(dir, { recursive: true });
  const binary = path.join(dir, 'mesh-ai-mlx');
  fs.writeFileSync(binary, binaryContents);
  for (const bundle of MLX_HELPER_SIDE_BUNDLES) {
    const bundleDir = path.join(dir, bundle, 'Contents', 'Resources');
    fs.mkdirSync(bundleDir, { recursive: true });
    fs.writeFileSync(path.join(bundleDir, 'default.metallib'), bundle);
  }
  return binary;
}

function expectedHelperMeasurement(binaryContents: string): { bytes: number; files: number } {
  return {
    bytes:
      Buffer.byteLength(binaryContents) +
      MLX_HELPER_SIDE_BUNDLES.reduce((sum, bundle) => sum + Buffer.byteLength(bundle), 0),
    files: 1 + MLX_HELPER_SIDE_BUNDLES.length,
  };
}

describe('MLX helper staleness', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-helper-stale-'));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('finds matching fingerprints and detects changed binaries', async () => {
    const a = makeHelper(path.join(root, 'a'), 'same-binary');
    const b = makeHelper(path.join(root, 'b'), 'same-binary');
    expect(await fingerprintMlxHelperInstall(a)).toBe(await fingerprintMlxHelperInstall(b));

    const c = makeHelper(path.join(root, 'c'), 'newer-binary');
    expect(await fingerprintMlxHelperInstall(a)).not.toBe(await fingerprintMlxHelperInstall(c));
  });

  it('returns null for an incomplete helper install', async () => {
    const dir = path.join(root, 'incomplete');
    fs.mkdirSync(dir, { recursive: true });
    const binary = path.join(dir, 'mesh-ai-mlx');
    fs.writeFileSync(binary, 'binary-without-bundle');
    expect(await fingerprintMlxHelperInstall(binary)).toBeNull();
  });

  it('returns an unavailable fingerprint when walk work exceeds the budget', async () => {
    const binary = makeHelper(root, '12345');
    expect(await fingerprintMlxHelperInstall(binary, { maxEntries: 1 })).toBeNull();
  });

  it('measures exact helper directory bytes and file count', async () => {
    const binary = makeHelper(root, '12345');
    const measured = await measureHelperDirectory(path.dirname(binary));
    expect(measured).toEqual(expectedHelperMeasurement('12345'));
  });

  it('excludes symlink targets from helper directory measurement', async (ctx) => {
    const binary = makeHelper(root, '12345');
    const dir = path.dirname(binary);
    const outside = path.join(root, 'outside.txt');
    fs.writeFileSync(outside, 'outside-content');
    try {
      fs.symlinkSync(outside, path.join(dir, 'link'));
    } catch {
      ctx.skip();
      return;
    }
    const measured = await measureHelperDirectory(dir);
    expect(measured).toEqual(expectedHelperMeasurement('12345'));
  });

  it('bounds directory measurement work and rejects a partial result', async () => {
    const binary = makeHelper(root, '12345');
    await expect(measureHelperDirectory(path.dirname(binary), { maxEntries: 1 })).rejects.toThrow(
      'helper walk work budget exceeded',
    );
  });
});
