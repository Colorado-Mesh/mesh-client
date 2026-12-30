/**
 * Assertions for the packaged quantlinks sidecar in Electron bundles.
 */
import { existsSync, statSync } from 'node:fs';

import { assertBinaryArch } from './binary-arch.mjs';
import { joinUnderRoot } from './lib/path-under-root.mjs';
import {
  MIN_QUANTLINKS_SIDECAR_BYTES,
  quantlinksSidecarBinaryFileName,
} from './quantlinks-sidecar-staging.mjs';

/** @typedef {'win32' | 'linux' | 'darwin'} ElectronPlatform */

/**
 * @param {ElectronPlatform} platform
 * @param {string} bundleRoot
 */
function resolveBundledQuantlinksSidecarPath(platform, bundleRoot) {
  const name = quantlinksSidecarBinaryFileName(platform);
  if (platform === 'darwin') {
    return joinUnderRoot(bundleRoot, 'Contents', 'Resources', 'quantlinks-sidecar', name);
  }
  return joinUnderRoot(bundleRoot, 'resources', 'quantlinks-sidecar', name);
}

/**
 * @param {object} opts
 * @param {string} opts.label
 * @param {ElectronPlatform} opts.platform
 * @param {string} opts.bundleRoot
 * @param {(message: string) => void} opts.fail
 * @param {'x64' | 'arm64' | 'universal'} [opts.expectedArch]
 */
export function assertBundledQuantlinksSidecarInBundle({
  label,
  platform,
  bundleRoot,
  fail,
  expectedArch,
}) {
  const sidecarPath = resolveBundledQuantlinksSidecarPath(platform, bundleRoot);
  if (!existsSync(sidecarPath)) fail(`Missing ${label}: ${sidecarPath}`);
  const size = statSync(sidecarPath).size;
  if (size < MIN_QUANTLINKS_SIDECAR_BYTES) {
    fail(
      `${label} too small (${size} bytes, need >= ${MIN_QUANTLINKS_SIDECAR_BYTES}): ${sidecarPath}`,
    );
  }
  if (expectedArch) {
    assertBinaryArch({
      label,
      filePath: sidecarPath,
      expectedArch,
      platform,
      fail,
    });
  }
}
