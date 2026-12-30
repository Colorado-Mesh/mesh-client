#!/usr/bin/env node
/**
 * Pre-dist smoke: assert staged quantlinks sidecar binaries exist for a platform.
 */
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readElfMachine } from './binary-arch.mjs';
import { assertSidecarGlibcFloor } from './check-reticulum-sidecar-glibc.mjs';
import {
  MIN_QUANTLINKS_SIDECAR_BYTES,
  PLATFORM_TARGETS,
  parseElectronPlatform,
  stagedQuantlinksSidecarPath,
} from './quantlinks-sidecar-staging.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** @param {string} msg */
function fail(msg) {
  console.error(`[verify-quantlinks-sidecar-staged] ${msg}`);
  process.exit(1);
}

function parsePlatform(argv) {
  const platformArg =
    argv.find((arg) => arg.startsWith('--platform='))?.split('=')[1] ??
    (argv.includes('--platform') ? argv[argv.indexOf('--platform') + 1] : undefined);
  if (!platformArg) {
    fail('Usage: node scripts/verify-quantlinks-sidecar-staged.mjs --platform win32|linux|darwin');
  }
  return parseElectronPlatform(platformArg);
}

const platform = parsePlatform(process.argv.slice(2));
for (const { archKey } of PLATFORM_TARGETS[platform]) {
  const sidecarPath = stagedQuantlinksSidecarPath(projectRoot, platform, archKey);
  if (!existsSync(sidecarPath))
    fail(`Missing staged sidecar for ${platform}-${archKey}: ${sidecarPath}`);
  const size = statSync(sidecarPath).size;
  if (size < MIN_QUANTLINKS_SIDECAR_BYTES) {
    fail(`Staged sidecar too small for ${platform}-${archKey} (${size} bytes): ${sidecarPath}`);
  }
  if (platform === 'linux' && readElfMachine(sidecarPath) != null) {
    assertSidecarGlibcFloor(sidecarPath);
  }
  console.debug(`[verify-quantlinks-sidecar-staged] OK ${platform}-${archKey} (${size} bytes)`);
}
