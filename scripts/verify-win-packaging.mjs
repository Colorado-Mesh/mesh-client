#!/usr/bin/env node
/**
 * Post-dist:win guard — fail CI if Windows packaging omits Mesh-client.exe or ships a
 * universal NSIS installer instead of per-arch Setup exes.
 *
 * Failure point: electron-builder universal NSIS on Windows 11 ARM can extract support
 * files but drop the main exe; split installers avoid arch-selection in NSIS.
 * Fallback: hard fail before publish so a broken Windows release never ships.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { fileURLToPath, pathToFileURL } from 'url';
import path from 'path';
import { assertBundledReticulumSidecarInBundle } from './assert-bundled-reticulum-sidecar.mjs';
import { assertBundledQuantlinksSidecarInBundle } from './assert-bundled-quantlinks-sidecar.mjs';
import { assertUpdateYmlArtifacts } from './assert-update-yml-artifacts.mjs';
import { joinUnderRoot } from './lib/path-under-root.mjs';
import { findWinZip } from './rename-win-zip-artifacts.mjs';
import { collectWinSetupInstallers } from './win-setup-installer-names.mjs';
import { extractAndVerifyWinZip } from './win-zip-payload.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const releaseDir = path.join(projectRoot, 'release');

const MIN_EXE_BYTES = 50 * 1024 * 1024;
const APP_EXE = 'Mesh-client.exe';

/**
 * @param {string[]} args
 * @returns {{ uploadManifestPath: string | null }}
 */
export function parseVerifyArgs(args) {
  /** @type {string | null} */
  let uploadManifestPath = null;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--upload-manifest') {
      const value = args[i + 1];
      if (!value) throw new Error('--upload-manifest requires a file path');
      uploadManifestPath = value;
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { uploadManifestPath };
}

/** @param {string} label @param {string} filePath */
function assertExe(label, filePath) {
  if (!existsSync(filePath)) {
    console.error(`[verify-win-packaging] Missing ${label}: ${filePath}`);
    process.exit(1);
  }
  const size = statSync(filePath).size;
  if (size < MIN_EXE_BYTES) {
    console.error(
      `[verify-win-packaging] ${label} too small (${size} bytes, need >= ${MIN_EXE_BYTES}): ${filePath}`,
    );
    process.exit(1);
  }
}

/** @param {string} label @param {string} filePath */
function assertNonEmptyFile(label, filePath) {
  if (!existsSync(filePath)) {
    fail(`Missing ${label}: ${filePath}`);
  }
  const size = statSync(filePath).size;
  if (size <= 0) {
    fail(`${label} is empty (${filePath})`);
  }
}

/** @param {string} msg */
function fail(msg) {
  console.error(`[verify-win-packaging] ${msg}`);
  process.exit(1);
}

function readVersion() {
  const packageJson = JSON.parse(readFileSync(path.join(projectRoot, 'package.json'), 'utf-8'));
  return packageJson.version;
}

function collectSetupInstallers(version) {
  if (!existsSync(releaseDir)) {
    console.error(`[verify-win-packaging] Missing release directory: ${releaseDir}`);
    process.exit(1);
  }

  try {
    return collectWinSetupInstallers(version, readdirSync(releaseDir));
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
    throw e;
  }
}

/** @param {string} version @returns {string[]} */
function verifyWinZips(version) {
  const names = readdirSync(releaseDir);
  return /** @type {const} */ (['x64', 'arm64']).map((arch) => {
    const destDir = mkdtempSync(joinUnderRoot(tmpdir(), 'mesh-win-zip-verify-'));
    try {
      const name = findWinZip(version, arch, names);
      extractAndVerifyWinZip({ zipPath: joinUnderRoot(releaseDir, name), destDir, arch });
      return name;
    } finally {
      rmSync(destDir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
}

function main() {
  const version = readVersion();
  let uploadManifestPath;
  try {
    ({ uploadManifestPath } = parseVerifyArgs(process.argv.slice(2)));
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
    return;
  }

  assertExe('x64 unpacked app', path.join(releaseDir, 'win-unpacked', APP_EXE));
  assertExe('arm64 unpacked app', path.join(releaseDir, 'win-arm64-unpacked', APP_EXE));
  assertBundledReticulumSidecarInBundle({
    label: 'x64 bundled Reticulum sidecar',
    platform: 'win32',
    bundleRoot: path.join(releaseDir, 'win-unpacked'),
    fail,
    expectedArch: 'x64',
  });
  assertBundledReticulumSidecarInBundle({
    label: 'arm64 bundled Reticulum sidecar',
    platform: 'win32',
    bundleRoot: path.join(releaseDir, 'win-arm64-unpacked'),
    fail,
    expectedArch: 'arm64',
  });
  assertBundledQuantlinksSidecarInBundle({
    label: 'x64 bundled quantlinks sidecar',
    platform: 'win32',
    bundleRoot: path.join(releaseDir, 'win-unpacked'),
    fail,
    expectedArch: 'x64',
  });
  assertBundledQuantlinksSidecarInBundle({
    label: 'arm64 bundled quantlinks sidecar',
    platform: 'win32',
    bundleRoot: path.join(releaseDir, 'win-arm64-unpacked'),
    fail,
    expectedArch: 'arm64',
  });

  const installers = collectSetupInstallers(version);
  assertExe('x64 NSIS installer', path.join(releaseDir, installers.x64));
  assertExe('arm64 NSIS installer', path.join(releaseDir, installers.arm64));

  // Only the verified installers' blockmaps participate in an upload. Any
  // stale/foreign executable or blockmap left in release/ is excluded.
  const blockmaps = [installers.x64, installers.arm64]
    .map((name) => `${name}.blockmap`)
    .filter((name) => existsSync(path.join(releaseDir, name)));
  for (const name of blockmaps) {
    assertNonEmptyFile('NSIS blockmap', path.join(releaseDir, name));
  }
  const verifiedUploadNames = [installers.x64, installers.arm64, ...blockmaps];

  try {
    assertUpdateYmlArtifacts({
      rootDir: releaseDir,
      requiredFiles: ['latest.yml'],
      allowedBasenames: verifiedUploadNames,
    });
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }

  // Zips ship beside the installers but stay out of latest.yml.
  /** @type {string[]} */
  let zips = [];
  try {
    zips = verifyWinZips(version);
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }

  if (uploadManifestPath) {
    mkdirSync(path.dirname(path.resolve(uploadManifestPath)), { recursive: true });
    const verifiedUploadFiles = [...verifiedUploadNames, ...zips, 'latest.yml'].map((name) =>
      path.join(releaseDir, name),
    );
    writeFileSync(uploadManifestPath, `${verifiedUploadFiles.join('\n')}\n`, 'utf-8');
    console.debug(
      `[verify-win-packaging] Wrote upload manifest (${verifiedUploadFiles.length} verified files): ${uploadManifestPath}`,
    );
  }

  console.debug(
    `[verify-win-packaging] OK — ${APP_EXE} in win-unpacked + win-arm64-unpacked; installers: ${installers.x64}, ${installers.arm64}; zips: ${zips.join(', ')}`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main();
  } catch (e) {
    console.error('[verify-win-packaging] Unexpected error:', e);
    process.exit(1);
  }
}
