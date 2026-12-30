#!/usr/bin/env node
/**
 * Post-dist:mac guard — fail CI if macOS packaging omits the app binary or release artifacts.
 *
 * Failure point: electron-builder can emit empty or stub bundles on misconfigured runners.
 * Fallback: hard fail before artifact upload so a broken macOS build never ships.
 *
 * CI smoke path (artifact download): validates .app from shipped ZIP (ditto) and DMG (hdiutil).
 * Local dist:mac path: validates on-disk .app plus every ZIP extract and DMG mount.
 *
 * Developer ID–signed builds also run codesign --verify --deep --strict, stapler validate,
 * and sidecar codesign --verify --strict. Release builds set an explicit required policy;
 * unsigned local builds use the explicit optional policy.
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
} from 'fs';
import { tmpdir } from 'os';
import { fileURLToPath } from 'url';
import path from 'path';

import { joinUnderRoot } from './lib/path-under-root.mjs';
import { assertUpdateYmlArtifacts } from './assert-update-yml-artifacts.mjs';
import {
  assertBundledReticulumSidecarInBundle,
  resolveBundledSidecarPath,
} from './assert-bundled-reticulum-sidecar.mjs';
import { assertBundledQuantlinksSidecarInBundle } from './assert-bundled-quantlinks-sidecar.mjs';
import {
  MACOS_DMG_NOTICE_NAME,
  stageMacosInstallNoticeReleaseAsset,
} from './macos-install-notice.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const releaseDir = joinUnderRoot(projectRoot, 'release');

const APP_NAME = 'Mesh-client';

/** @param {string} bundleRoot */
function macLauncherPath(bundleRoot) {
  return joinUnderRoot(bundleRoot, 'Contents', 'MacOS', APP_NAME);
}

/** @param {string} bundleRoot */
function electronFrameworkBinaryPath(bundleRoot) {
  return joinUnderRoot(
    bundleRoot,
    'Contents',
    'Frameworks',
    'Electron Framework.framework',
    'Versions',
    'A',
    'Electron Framework',
  );
}

/** @param {string} bundleRoot */
function electronFrameworkRootPath(bundleRoot) {
  return joinUnderRoot(bundleRoot, 'Contents', 'Frameworks', 'Electron Framework.framework');
}

/** Electron sibling frameworks required at launch (auto-update stack). */
const SIBLING_FRAMEWORKS = [
  { dir: 'Squirrel.framework', binary: 'Squirrel', minBytes: 1024 },
  { dir: 'Mantle.framework', binary: 'Mantle', minBytes: 1024 },
  { dir: 'ReactiveObjC.framework', binary: 'ReactiveObjC', minBytes: 1024 },
];

/** Thin Mach-O launcher in Contents/MacOS (Electron 30+); real runtime is in the framework. */
const MIN_LAUNCHER_BYTES = 1024;
const MIN_FRAMEWORK_BYTES = 50 * 1024 * 1024;
const MIN_DMG_BYTES = 1024 * 1024;
const MIN_ZIP_BYTES = 1024 * 1024;
const MAC_SIGNATURE_POLICIES = new Set(['optional', 'required']);

/** Expected validation failure — printed without a stack trace at top level. */
class VerificationFailure extends Error {}

/**
 * Throws instead of calling process.exit so `finally` cleanup (e.g. detachDmgMount)
 * still runs; the top-level handler prints the message and exits 1.
 * @param {string} msg
 * @returns {never}
 */
function fail(msg) {
  throw new VerificationFailure(msg);
}

/** @param {string} label @param {string} filePath @param {number} minBytes */
function assertMinSize(label, filePath, minBytes) {
  if (!existsSync(filePath)) {
    fail(`Missing ${label}: ${filePath}`);
  }
  const size = statSync(filePath).size;
  if (size < minBytes) {
    fail(`${label} too small (${size} bytes, need >= ${minBytes}): ${filePath}`);
  }
}

/** @param {string} dir @param {string[]} found */
function collectAppBundles(dir, found) {
  if (!existsSync(dir)) {
    return;
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = joinUnderRoot(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.endsWith('.app')) {
        found.push(full);
      } else {
        collectAppBundles(full, found);
      }
    }
  }
}

/**
 * @param {string} dir
 * @param {string} ext e.g. '.dmg' or '.zip'
 * @returns {string[]}
 */
function collectArchives(dir, ext) {
  /** @type {string[]} */
  const rootMatches = [];
  /** @type {string[]} */
  const nestedMatches = [];

  /** @param {string} scanDir */
  function walk(scanDir) {
    if (!existsSync(scanDir)) {
      return;
    }
    for (const entry of readdirSync(scanDir, { withFileTypes: true })) {
      const full = joinUnderRoot(scanDir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith(ext)) {
        if (scanDir === dir) {
          rootMatches.push(full);
        } else {
          nestedMatches.push(full);
        }
      }
    }
  }

  walk(dir);
  return [...rootMatches, ...nestedMatches].sort((a, b) => a.localeCompare(b));
}

/**
 * Largest archive wins (kept for unit tests / callers that need a single pick).
 * Callers guarantee a non-empty list (main() fails early when none exist).
 * @param {string[]} archives @returns {string}
 */
function pickPrimaryArchive(archives) {
  const sized = archives.map((filePath) => ({ filePath, size: statSync(filePath).size }));
  return sized.reduce(
    (largest, current) => (current.size > largest.size ? current : largest),
    sized[0],
  ).filePath;
}

/** @typedef {'x64' | 'arm64' | 'universal' | 'unknown'} MacArchiveArch */
/** @typedef {'x64' | 'arm64' | 'universal'} ExpectedMacArch */

/**
 * Classify a macOS release archive by path or electron-builder file name.
 * @param {string} filePath
 * @returns {MacArchiveArch}
 */
function classifyMacArchiveArch(filePath) {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  const base = path.basename(normalized);
  if (normalized.includes('/mac-arm64/') || /(^|[^a-z0-9])arm64([^a-z0-9]|$)/.test(base)) {
    return 'arm64';
  }
  if (normalized.includes('/mac-x64/') || /(^|[^a-z0-9])x64([^a-z0-9]|$)/.test(base)) {
    return 'x64';
  }
  if (normalized.includes('/mac-universal/') || base.includes('universal')) {
    return 'universal';
  }
  // electron-builder may omit `-x64` for the Intel default artifact name.
  return 'unknown';
}

/**
 * Map archive path/name classification to the Mach-O arch we expect inside the bundle.
 * Unscoped names default to Intel (x64), matching dual-arch sibling rules.
 * @param {string} filePath
 * @returns {ExpectedMacArch}
 */
function resolveExpectedMacArch(filePath) {
  const classified = classifyMacArchiveArch(filePath);
  if (classified === 'unknown') {
    return 'x64';
  }
  return classified;
}

/**
 * @param {ExpectedMacArch} expectedArch
 * @returns {string[]} sorted lipo arch names
 */
function expectedLipoArchsForMacArch(expectedArch) {
  if (expectedArch === 'arm64') {
    return ['arm64'];
  }
  if (expectedArch === 'x64') {
    return ['x86_64'];
  }
  if (expectedArch === 'universal') {
    return ['arm64', 'x86_64'];
  }
  fail(`Unsupported expected mac arch: ${String(expectedArch)}`);
}

/**
 * @param {string[]} archs
 * @returns {string[]}
 */
function normalizeLipoArchList(archs) {
  return [...archs].filter(Boolean).sort();
}

/**
 * Reject when lipo archs disagree with the archive's labeled architecture.
 * @param {string} label
 * @param {string} binaryLabel
 * @param {string[]} actualArchs
 * @param {ExpectedMacArch} expectedArch
 */
function assertLipoArchsMatch(label, binaryLabel, actualArchs, expectedArch) {
  const expected = expectedLipoArchsForMacArch(expectedArch);
  const actual = normalizeLipoArchList(actualArchs);
  if (actual.length !== expected.length || actual.some((arch, index) => arch !== expected[index])) {
    fail(
      `${label} ${binaryLabel} Mach-O archs [${actual.join(', ')}] do not match expected ${expectedArch} [${expected.join(', ')}]`,
    );
  }
}

/**
 * @param {string} binaryPath
 * @returns {string[]}
 */
function readLipoArchs(binaryPath) {
  const result = spawnSync('lipo', ['-archs', binaryPath], { encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    fail(`lipo -archs failed for ${binaryPath}: ${result.error ?? result.status}`);
  }
  return String(result.stdout ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * @param {string} bundleRoot
 * @param {string} label
 * @param {ExpectedMacArch} expectedArch
 */
function assertBundleMatchesExpectedArch(bundleRoot, label, expectedArch) {
  const launcherPath = macLauncherPath(bundleRoot);
  const frameworkPath = electronFrameworkBinaryPath(bundleRoot);
  assertLipoArchsMatch(label, 'launcher', readLipoArchs(launcherPath), expectedArch);
  assertLipoArchsMatch(label, 'Electron Framework', readLipoArchs(frameworkPath), expectedArch);
}

/**
 * Fail unless both Intel (x64) and Apple Silicon (arm64) archives are present.
 * Unscoped names count as x64 when an arm64 sibling exists.
 * @param {string[]} archives
 * @param {string} [formatLabel='archives'] e.g. `.dmg` or `.zip`
 */
function assertDualArchMacArchives(archives, formatLabel = 'archives') {
  /** @type {Record<MacArchiveArch, string[]>} */
  const byArch = { x64: [], arm64: [], universal: [], unknown: [] };
  for (const filePath of archives) {
    byArch[classifyMacArchiveArch(filePath)].push(filePath);
  }
  const hasArm64 = byArch.arm64.length > 0;
  const hasX64 = byArch.x64.length > 0 || (hasArm64 && byArch.unknown.length > 0);
  if (!hasArm64 || !hasX64) {
    fail(
      `Expected both x64 and arm64 macOS ${formatLabel} under release/; ` +
        `found arm64=${byArch.arm64.length}, x64=${byArch.x64.length}, ` +
        `unscoped=${byArch.unknown.length}, universal=${byArch.universal.length}`,
    );
  }
}

/** @param {string} bundleRoot @param {string} label */
function assertFrameworkSymlinks(bundleRoot, label) {
  const frameworkRoot = electronFrameworkRootPath(bundleRoot);
  const currentLink = joinUnderRoot(frameworkRoot, 'Versions', 'Current');
  const rootBinaryLink = joinUnderRoot(frameworkRoot, 'Electron Framework');

  for (const linkPath of [currentLink, rootBinaryLink]) {
    if (!existsSync(linkPath)) {
      fail(`Missing ${label} framework entry: ${linkPath}`);
    }
    if (!lstatSync(linkPath).isSymbolicLink()) {
      fail(
        `${label} must be a symlink (upload-artifact dereferences break Electron bundles): ${linkPath}`,
      );
    }
  }
}

/**
 * @param {string} bundleRoot
 * @param {string} label
 * @param {{ dir: string, binary: string, minBytes: number }} framework
 */
function assertSiblingFrameworkSymlinks(bundleRoot, label, framework) {
  const frameworkRoot = joinUnderRoot(bundleRoot, 'Contents', 'Frameworks', framework.dir);
  const currentLink = joinUnderRoot(frameworkRoot, 'Versions', 'Current');
  const rootBinaryLink = joinUnderRoot(frameworkRoot, framework.binary);
  const versionBinary = joinUnderRoot(frameworkRoot, 'Versions', 'A', framework.binary);

  for (const linkPath of [currentLink, rootBinaryLink]) {
    if (!existsSync(linkPath)) {
      fail(`Missing ${label} ${framework.dir} entry: ${linkPath}`);
    }
    if (!lstatSync(linkPath).isSymbolicLink()) {
      fail(
        `${label} ${framework.dir} must be a symlink (ZIP tools like 7-Zip flatten these): ${linkPath}`,
      );
    }
  }

  assertMinSize(`${label} ${framework.dir} binary`, versionBinary, framework.minBytes);
}

/**
 * Drag-to-install affordance: DMG root must include Applications → /Applications.
 * Uses lstat (not existsSync) so the symlink is detected even if the target is absent
 * (e.g. unit tests on non-macOS hosts where /Applications does not exist).
 * @param {string} mountRoot
 */
function assertApplicationsSymlink(mountRoot) {
  const applicationsLink = joinUnderRoot(mountRoot, 'Applications');
  let st;
  try {
    st = lstatSync(applicationsLink);
  } catch {
    fail(`Missing Applications symlink in dmg mount: ${applicationsLink}`);
  }
  if (!st.isSymbolicLink()) {
    fail(`Applications must be a symlink to /Applications: ${applicationsLink}`);
  }
  const target = readlinkSync(applicationsLink);
  if (target !== '/Applications') {
    fail(`Applications symlink must target /Applications (got ${JSON.stringify(target)})`);
  }
}

/** @param {string} mountRoot */
function assertDmgInstallNotice(mountRoot) {
  const noticePath = joinUnderRoot(mountRoot, MACOS_DMG_NOTICE_NAME);
  if (!existsSync(noticePath) || !statSync(noticePath).isFile()) {
    fail(`Missing DMG install notice: ${noticePath}`);
  }
  const size = statSync(noticePath).size;
  if (size < 64) {
    fail(`DMG install notice too small (${size} bytes): ${noticePath}`);
  }
}

/** Electron 44+ requires Ventura; electron-builder.yml sets LSMinimumSystemVersion. */
const MIN_MACOS_SYSTEM_VERSION = '13.0.0';

/**
 * @param {string} version
 * @returns {number[]}
 */
function parseDottedVersion(version) {
  return String(version)
    .trim()
    .split('.')
    .map((part) => {
      const n = Number.parseInt(part, 10);
      return Number.isFinite(n) ? n : 0;
    });
}

/**
 * @param {number[]} left
 * @param {number[]} right
 * @returns {number} negative if left < right, 0 if equal, positive if left > right
 */
function compareDottedVersions(left, right) {
  const len = Math.max(left.length, right.length);
  for (let i = 0; i < len; i++) {
    const a = left[i] ?? 0;
    const b = right[i] ?? 0;
    if (a !== b) return a - b;
  }
  return 0;
}

/**
 * @param {string} bundleRoot
 * @param {string} label
 */
function assertMacMinimumSystemVersion(bundleRoot, label) {
  const infoPlistPath = joinUnderRoot(bundleRoot, 'Contents', 'Info.plist');
  if (!existsSync(infoPlistPath)) {
    fail(`Missing ${label} Info.plist: ${infoPlistPath}`);
  }
  const plist = readFileSync(infoPlistPath, 'utf8');
  const match = plist.match(
    /<key>\s*LSMinimumSystemVersion\s*<\/key>\s*<string>\s*([^<]+?)\s*<\/string>/i,
  );
  if (!match) {
    fail(
      `${label} Info.plist missing LSMinimumSystemVersion (expected >= ${MIN_MACOS_SYSTEM_VERSION})`,
    );
  }
  const found = match[1].trim();
  if (
    compareDottedVersions(parseDottedVersion(found), parseDottedVersion(MIN_MACOS_SYSTEM_VERSION)) <
    0
  ) {
    fail(
      `${label} LSMinimumSystemVersion is ${found}, need >= ${MIN_MACOS_SYSTEM_VERSION} (Electron 44 / Ventura)`,
    );
  }
}

/**
 * Returns the consistent Developer ID Application team from `codesign -dv` output.
 * @param {string} codesignDvText combined stdout+stderr from `codesign -dv`
 * @returns {string | null}
 */
function getDeveloperIdApplicationTeamId(codesignDvText) {
  const text = String(codesignDvText ?? '');
  const authority = text.match(/^Authority=Developer ID Application: .+ \(([A-Z0-9]{10})\)$/m);
  const teamIdentifier = text.match(/^TeamIdentifier=([A-Z0-9]{10})$/m);
  if (!authority || !teamIdentifier || authority[1] !== teamIdentifier[1]) return null;
  return authority[1];
}

/**
 * True when `codesign -dv` output has a consistent Developer ID Application team.
 * @param {string} codesignDvText combined stdout+stderr from `codesign -dv`
 */
function isDeveloperIdApplicationAuthority(codesignDvText) {
  return getDeveloperIdApplicationTeamId(codesignDvText) !== null;
}

/** @typedef {'optional' | 'required'} MacSignaturePolicy */
/** @typedef {{ policy: MacSignaturePolicy, expectedTeamId?: string }} MacSignatureOptions */

/**
 * Resolves the explicit package-signature policy used by local and release verification.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {MacSignatureOptions}
 */
function resolveMacSignatureOptions(env = process.env) {
  const policy = String(env.MESH_CLIENT_MAC_SIGNATURE_POLICY ?? 'optional').trim();
  if (!MAC_SIGNATURE_POLICIES.has(policy)) {
    fail(`Invalid MESH_CLIENT_MAC_SIGNATURE_POLICY: ${policy || '(empty)'}`);
  }

  const expectedTeamId = String(
    env.MESH_CLIENT_EXPECTED_MAC_TEAM_ID ?? env.APPLE_TEAM_ID ?? '',
  ).trim();
  if (expectedTeamId && !/^[A-Z0-9]{10}$/.test(expectedTeamId)) {
    fail('MESH_CLIENT_EXPECTED_MAC_TEAM_ID must be a 10-character Apple team identifier');
  }
  if (policy === 'required' && !expectedTeamId) {
    fail('Required macOS signature verification needs MESH_CLIENT_EXPECTED_MAC_TEAM_ID');
  }

  return {
    policy: /** @type {MacSignaturePolicy} */ (policy),
    ...(expectedTeamId ? { expectedTeamId } : {}),
  };
}

/**
 * @param {string} command
 * @param {string[]} args
 * @returns {{ status: number | null, text: string, error: Error | undefined }}
 */
function captureCommand(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  const text = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  return { status: result.status, text, error: result.error };
}

/**
 * @typedef {{
 *   readDisplay?: (targetPath: string) => { status: number | null, text: string, error?: Error },
 *   verifyDeepStrict?: (targetPath: string) => { status: number | null, text: string, error?: Error },
 *   staplerValidate?: (targetPath: string) => { status: number | null, text: string, error?: Error },
 *   verifyStrict?: (targetPath: string) => { status: number | null, text: string, error?: Error },
 *   resolveSidecarPath?: (bundleRoot: string) => string | null,
 * }} MacCodeSignatureDeps
 */

/**
 * Returns the verified Developer ID team, or null only when optional policy permits unsigned input.
 * @param {{ status: number | null, text: string, error?: Error }} display
 * @param {string} label
 * @param {MacSignatureOptions} options
 * @returns {string | null}
 */
function assertExpectedDeveloperId(display, label, options) {
  if (display.error) {
    fail(`${label} codesign -dv failed to start: ${display.error.message}`);
  }

  const teamId = display.status === 0 ? getDeveloperIdApplicationTeamId(display.text) : null;
  if (!teamId) {
    if (options.policy === 'required') {
      fail(`${label} is not signed by the required Developer ID Application identity`);
    }
    return null;
  }
  if (options.expectedTeamId && teamId !== options.expectedTeamId) {
    fail(`${label} Developer ID team ${teamId} does not match ${options.expectedTeamId}`);
  }
  return teamId;
}

/**
 * When the bundle is Developer ID signed (release / signed CI), require
 * `codesign --verify --deep --strict` + stapled notarization ticket + sidecar strict verify.
 * Required policy also enforces the expected team on the app and sidecar. Unsigned local
 * `dist:mac` builds use optional policy and skip this gate.
 * @param {string} bundleRoot
 * @param {string} label
 * @param {MacSignatureOptions} options
 * @param {MacCodeSignatureDeps} [deps]
 */
function assertMacCodeSignature(bundleRoot, label, options, deps = {}) {
  const readDisplay =
    deps.readDisplay ??
    ((targetPath) => captureCommand('codesign', ['-dv', '--verbose=2', targetPath]));
  const verifyDeepStrict =
    deps.verifyDeepStrict ??
    ((targetPath) =>
      captureCommand('codesign', ['--verify', '--deep', '--strict', '--verbose=2', targetPath]));
  const staplerValidate =
    deps.staplerValidate ??
    ((targetPath) => captureCommand('xcrun', ['stapler', 'validate', targetPath]));
  const verifyStrict =
    deps.verifyStrict ??
    ((targetPath) =>
      captureCommand('codesign', ['--verify', '--strict', '--verbose=2', targetPath]));
  const resolveSidecar =
    deps.resolveSidecarPath ?? ((root) => resolveBundledSidecarPath('darwin', root));

  const display = readDisplay(bundleRoot);
  const appTeamId = assertExpectedDeveloperId(display, label, options);
  if (!appTeamId) return;

  const deep = verifyDeepStrict(bundleRoot);
  if (deep.error || deep.status !== 0) {
    fail(
      `${label} codesign --verify --deep --strict failed` +
        (deep.error ? `: ${deep.error.message}` : deep.text ? `:\n${deep.text.trim()}` : ''),
    );
  }

  const staple = staplerValidate(bundleRoot);
  if (staple.error || staple.status !== 0) {
    fail(
      `${label} stapler validate failed (expected stapled notarization ticket)` +
        (staple.error
          ? `: ${staple.error.message}`
          : staple.text
            ? `:\n${staple.text.trim()}`
            : ''),
    );
  }

  const sidecarPath = resolveSidecar(bundleRoot);
  if (!sidecarPath || !existsSync(sidecarPath)) {
    fail(`${label} missing Reticulum sidecar for codesign check: ${sidecarPath ?? '(null)'}`);
  }
  const sidecarDisplay = readDisplay(sidecarPath);
  assertExpectedDeveloperId(sidecarDisplay, `${label} sidecar`, {
    policy: 'required',
    expectedTeamId: options.expectedTeamId ?? appTeamId,
  });
  const sidecar = verifyStrict(sidecarPath);
  if (sidecar.error || sidecar.status !== 0) {
    fail(
      `${label} sidecar codesign --verify --strict failed (${sidecarPath})` +
        (sidecar.error
          ? `: ${sidecar.error.message}`
          : sidecar.text
            ? `:\n${sidecar.text.trim()}`
            : ''),
    );
  }
}

/**
 * @param {string} bundleRoot
 * @param {string} sourceLabel
 * @param {ExpectedMacArch} expectedArch
 * @param {MacSignatureOptions} signatureOptions
 */
function validateAppBundle(bundleRoot, sourceLabel, expectedArch, signatureOptions) {
  const bundleName = path.basename(bundleRoot);
  const label = `${sourceLabel} ${bundleName}`;
  const launcherPath = macLauncherPath(bundleRoot);
  const frameworkPath = electronFrameworkBinaryPath(bundleRoot);

  if (!existsSync(launcherPath) || !existsSync(frameworkPath)) {
    fail(`No Contents/MacOS/${APP_NAME} + Electron Framework binary in ${label} at ${bundleRoot}`);
  }

  assertFrameworkSymlinks(bundleRoot, label);
  for (const framework of SIBLING_FRAMEWORKS) {
    assertSiblingFrameworkSymlinks(bundleRoot, label, framework);
  }
  assertMinSize(`macOS launcher in ${label}`, launcherPath, MIN_LAUNCHER_BYTES);
  assertMinSize(`Electron Framework in ${label}`, frameworkPath, MIN_FRAMEWORK_BYTES);
  assertMacMinimumSystemVersion(bundleRoot, label);
  assertBundleMatchesExpectedArch(bundleRoot, label, expectedArch);
  assertBundledReticulumSidecarInBundle({
    label: `bundled Reticulum sidecar in ${label}`,
    platform: 'darwin',
    bundleRoot,
    fail,
    expectedArch,
  });
  assertBundledQuantlinksSidecarInBundle({
    label: `bundled quantlinks sidecar in ${label}`,
    platform: 'darwin',
    bundleRoot,
    fail,
    expectedArch,
  });
  assertMacCodeSignature(bundleRoot, label, signatureOptions);
}

/** @param {string} bundleRoot @returns {boolean} */
function isCompleteAppBundle(bundleRoot) {
  const launcherPath = macLauncherPath(bundleRoot);
  const frameworkPath = electronFrameworkBinaryPath(bundleRoot);
  return existsSync(launcherPath) && existsSync(frameworkPath);
}

/** @param {string} searchRoot @returns {string | null} */
function findCompleteAppBundle(searchRoot) {
  /** @type {string[]} */
  const bundles = [];
  collectAppBundles(searchRoot, bundles);
  return bundles.find((bundle) => isCompleteAppBundle(bundle)) ?? null;
}

/** @param {string} command @param {string[]} args @param {string} failLabel */
function runCommand(command, args, failLabel) {
  const result = spawnSync(command, args, { stdio: 'inherit' });
  if (result.error || result.status !== 0) {
    fail(failLabel);
  }
}

/** @param {string} zipPath @param {string} extractDir @returns {string} */
function extractZipToTemp(zipPath, extractDir) {
  rmSync(extractDir, { recursive: true, force: true });
  mkdirSync(extractDir, { recursive: true });
  // ditto -xk preserves symlinks inside electron-builder zips.
  runCommand('ditto', ['-xk', zipPath, extractDir], `Failed to extract zip with ditto: ${zipPath}`);

  const bundle = findCompleteAppBundle(extractDir);
  if (!bundle) {
    fail(`No complete ${APP_NAME}.app found inside zip: ${zipPath}`);
  }
  return bundle;
}

/** @param {string} dmgPath @param {string} mountDir @param {(bundleRoot: string) => void} validate */
function mountDmgAndValidate(dmgPath, mountDir, validate) {
  rmSync(mountDir, { recursive: true, force: true });
  mkdirSync(mountDir, { recursive: true });

  let attached = false;
  try {
    // hdiutil attach: mount dmg read-only for bundle inspection.
    const attach = spawnSync(
      'hdiutil',
      ['attach', '-nobrowse', '-readonly', '-mountpoint', mountDir, dmgPath],
      { stdio: 'inherit' },
    );
    if (attach.error || attach.status !== 0) {
      fail(`Failed to mount dmg with hdiutil: ${dmgPath}`);
    }
    attached = true;

    assertApplicationsSymlink(mountDir);
    assertDmgInstallNotice(mountDir);
    const bundle = findCompleteAppBundle(mountDir);
    if (!bundle) {
      fail(`No complete ${APP_NAME}.app found inside dmg: ${dmgPath}`);
    }
    validate(bundle);
  } finally {
    if (attached) {
      // Single-owner detach: only after a successful attach (main must not detach again).
      detachDmgMount(mountDir);
    } else if (existsSync(mountDir)) {
      // Attach never succeeded — drop the empty mountpoint prep dir for this attempt.
      rmSync(mountDir, { recursive: true, force: true });
    }
  }
}

/** @param {string} mountDir */
function detachDmgMount(mountDir) {
  if (!existsSync(mountDir)) {
    return;
  }
  const quiet = spawnSync('hdiutil', ['detach', mountDir, '-quiet'], {
    stdio: 'inherit',
  });
  if (quiet.error || quiet.status !== 0) {
    console.warn(
      '[verify-mac-packaging] hdiutil detach failed, retrying with -force:',
      quiet.error,
    );
    const forced = spawnSync('hdiutil', ['detach', '-force', mountDir], {
      stdio: 'inherit',
    });
    if (forced.error || forced.status !== 0) {
      const msg = `[verify-mac-packaging] hdiutil detach -force failed: ${forced.error ?? forced.status}`;
      if (process.env.CI === 'true') {
        fail(msg);
      }
      console.error(msg);
    }
  }
}

/** Verifies every on-disk and archived macOS package under the release directory. */
function main() {
  const signatureOptions = resolveMacSignatureOptions();
  stageMacosInstallNoticeReleaseAsset(releaseDir);
  /** @type {string | null} */
  let zipExtractDir = null;
  /** @type {string | null} */
  let dmgMountDir = null;
  try {
    if (!existsSync(releaseDir)) {
      fail(`Missing release directory: ${releaseDir}`);
    }

    const dmgArchives = collectArchives(releaseDir, '.dmg');
    const zipArchives = collectArchives(releaseDir, '.zip');

    if (dmgArchives.length === 0) {
      fail(`No .dmg artifacts under ${releaseDir}`);
    }
    if (zipArchives.length === 0) {
      fail(`No .zip artifacts under ${releaseDir}`);
    }

    // Require both arches per format so a mixed set (e.g. arm64 DMG + x64 ZIP only) fails.
    assertDualArchMacArchives(dmgArchives, '.dmg');
    assertDualArchMacArchives(zipArchives, '.zip');

    for (const dmgPath of dmgArchives) {
      assertMinSize(`dmg ${path.basename(dmgPath)}`, dmgPath, MIN_DMG_BYTES);
    }
    for (const zipPath of zipArchives) {
      assertMinSize(`zip ${path.basename(zipPath)}`, zipPath, MIN_ZIP_BYTES);
    }

    zipExtractDir = mkdtempSync(joinUnderRoot(tmpdir(), 'mesh-verify-mac-zip-'));
    dmgMountDir = mkdtempSync(joinUnderRoot(tmpdir(), 'mesh-verify-mac-dmg-'));

    /** @type {string[]} */
    const validatedSources = [];

    /** @type {string[]} */
    const onDiskBundles = [];
    collectAppBundles(releaseDir, onDiskBundles);
    for (const bundle of onDiskBundles.filter((candidate) => isCompleteAppBundle(candidate))) {
      const parent = path.basename(path.dirname(bundle));
      const expectedArch = resolveExpectedMacArch(bundle);
      validateAppBundle(bundle, `direct:${parent}`, expectedArch, signatureOptions);
      validatedSources.push(`direct:${parent}/${path.basename(bundle)}`);
    }

    // Deep-validate every archive (both arches) — do not stop at the largest primary.
    for (const zipPath of zipArchives) {
      const zipLabel = `zip:${path.basename(zipPath)}`;
      const expectedArch = resolveExpectedMacArch(zipPath);
      const zipBundle = extractZipToTemp(zipPath, zipExtractDir);
      validateAppBundle(zipBundle, zipLabel, expectedArch, signatureOptions);
      validatedSources.push(zipLabel);
    }

    for (const dmgPath of dmgArchives) {
      const dmgLabel = `dmg:${path.basename(dmgPath)}`;
      const expectedArch = resolveExpectedMacArch(dmgPath);
      mountDmgAndValidate(dmgPath, dmgMountDir, (dmgBundle) => {
        validateAppBundle(dmgBundle, dmgLabel, expectedArch, signatureOptions);
        validatedSources.push(dmgLabel);
      });
    }

    try {
      assertUpdateYmlArtifacts({ rootDir: releaseDir, requiredFiles: ['latest-mac.yml'] });
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    }

    const version = readPackageVersion();
    console.debug(
      `[verify-mac-packaging] OK — validated via ${validatedSources.join(', ')}; ${dmgArchives.length} dmg, ${zipArchives.length} zip (v${version})`,
    );
  } finally {
    // mountDmgAndValidate owns detach; main only removes run-owned temp dirs.
    if (dmgMountDir) {
      rmSync(dmgMountDir, { recursive: true, force: true });
    }
    if (zipExtractDir) {
      rmSync(zipExtractDir, { recursive: true, force: true });
    }
  }
}

/** @returns {string} */
function readPackageVersion() {
  try {
    const raw = readFileSync(joinUnderRoot(projectRoot, 'package.json'), 'utf-8');
    const parsed = JSON.parse(raw);
    return typeof parsed.version === 'string' ? parsed.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

try {
  const isDirectRun =
    process.argv[1] &&
    path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);
  if (isDirectRun) {
    main();
  }
} catch (e) {
  if (e instanceof VerificationFailure) {
    console.error(`[verify-mac-packaging] ${e.message}`);
  } else {
    console.error('[verify-mac-packaging] Unexpected error:', e);
  }
  process.exit(1);
}

export {
  assertApplicationsSymlink,
  assertDmgInstallNotice,
  assertDualArchMacArchives,
  assertFrameworkSymlinks,
  assertLipoArchsMatch,
  assertMacCodeSignature,
  assertMacMinimumSystemVersion,
  assertSiblingFrameworkSymlinks,
  classifyMacArchiveArch,
  collectAppBundles,
  collectArchives,
  detachDmgMount,
  expectedLipoArchsForMacArch,
  extractZipToTemp,
  fail,
  isCompleteAppBundle,
  isDeveloperIdApplicationAuthority,
  pickPrimaryArchive,
  resolveExpectedMacArch,
  resolveMacSignatureOptions,
  SIBLING_FRAMEWORKS,
  VerificationFailure,
};
