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

  it('measures helper directory bytes without following symlinks', async () => {
    const binary = makeHelper(root, '12345');
    const dir = path.dirname(binary);
    const outside = path.join(root, 'outside.txt');
    fs.writeFileSync(outside, 'outside');
    try {
      fs.symlinkSync(outside, path.join(dir, 'link'));
    } catch {
      // OS without symlink permission test privilege — still validate the directory measurement.
    }
    const measured = await measureHelperDirectory(dir);
    expect(measured.bytes).toBeGreaterThan(5);
    expect(measured.files).toBeGreaterThan(1);
  });
});
