#!/usr/bin/env node
/**
 * Build release quantlinks sidecar binaries and stage per-arch copies for electron-builder.
 *
 * Linux release builds use cargo-zigbuild with the shared glibc 2.35 ABI floor.
 * The pinned quantlinks checkout is fetched first because Cargo cannot resolve
 * git dependencies from that SHA-256 repository.
 *
 * Failure point: fetch or cargo fails — exit non-zero so packaging never ships
 * an Electron bundle without the sidecar.
 * Fallback: none.
 *
 * Usage: node scripts/build-quantlinks-sidecar-release.mjs --platform linux|darwin|win32 --arch x64|arm64 [--skip-tests]
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { linuxZigbuildTarget } from './check-reticulum-sidecar-glibc.mjs';
import { joinUnderRoot } from './lib/path-under-root.mjs';
import {
  MIN_QUANTLINKS_SIDECAR_BYTES,
  PLATFORM_TARGETS,
  parseElectronPlatform,
  quantlinksSidecarBinaryFileName,
  stagedQuantlinksSidecarPath,
} from './quantlinks-sidecar-staging.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sidecarDir = joinUnderRoot(projectRoot, 'quantlinks-sidecar');

/** @param {string} msg */
function fail(msg) {
  console.error(`[build-quantlinks-sidecar-release] ${msg}`);
  process.exit(1);
}

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ cwd?: string }} [opts]
 */
function run(cmd, args, opts = {}) {
  if (cmd !== 'cargo' && cmd !== process.execPath) {
    fail(`refusing to spawn non-absolute command: ${cmd}`);
  }
  // nosemgrep: javascript.lang.security.detect-child-process.detect-child-process -- cmd is cargo or this Node executable.
  const result = spawnSync(cmd, args, {
    cwd: opts.cwd ?? sidecarDir,
    stdio: 'inherit',
    shell: false,
  });
  if (result.error) fail(`Failed to run ${cmd}: ${result.error.message}`);
  if ((result.status ?? 1) !== 0)
    fail(`${cmd} ${args.join(' ')} exited ${result.status ?? 'null'}`);
}

function parseCli(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      platform: { type: 'string' },
      arch: { type: 'string' },
      'skip-tests': { type: 'boolean', default: false },
    },
  });
  if (!values.platform || (values.arch !== 'x64' && values.arch !== 'arm64')) {
    fail(
      'Usage: node scripts/build-quantlinks-sidecar-release.mjs --platform linux|darwin|win32 --arch x64|arm64 [--skip-tests]',
    );
  }
  return {
    platform: parseElectronPlatform(values.platform),
    arch: values.arch,
    skipTests: values['skip-tests'] === true,
  };
}

function main() {
  const { platform, arch, skipTests } = parseCli(process.argv.slice(2));
  const target = PLATFORM_TARGETS[platform]?.find((entry) => entry.archKey === arch);
  if (!target) fail(`No cargo target for ${platform}-${arch}`);

  run(
    process.execPath,
    [joinUnderRoot(projectRoot, 'scripts', 'quantlinks-sidecar.mjs'), 'fetch'],
    {
      cwd: projectRoot,
    },
  );

  if (!skipTests) {
    run('cargo', ['test', '--locked']);
  }

  if (platform === 'linux') {
    const zigTarget = linuxZigbuildTarget(target.cargoTarget);
    run('cargo', ['zigbuild', '--release', '--locked', '--target', zigTarget]);
  } else {
    run('cargo', ['build', '--release', '--locked', '--target', target.cargoTarget]);
  }

  const builtName = quantlinksSidecarBinaryFileName(platform);
  const builtPath = joinUnderRoot(sidecarDir, 'target', target.cargoTarget, 'release', builtName);
  if (!existsSync(builtPath)) fail(`Built sidecar missing: ${builtPath}`);
  const size = statSync(builtPath).size;
  if (size < MIN_QUANTLINKS_SIDECAR_BYTES) {
    fail(`Built sidecar too small (${size} bytes): ${builtPath}`);
  }

  const stagedPath = stagedQuantlinksSidecarPath(projectRoot, platform, arch);
  mkdirSync(path.dirname(stagedPath), { recursive: true });
  copyFileSync(builtPath, stagedPath);
  if (platform !== 'win32') chmodSync(stagedPath, 0o755);
  console.debug(`[build-quantlinks-sidecar-release] staged ${stagedPath} (${size} bytes)`);
}

main();
