#!/usr/bin/env node
/**
 * Post-dist:linux guard — fail CI if Linux packaging omits per-arch artifacts.
 *
 * Failure point: cross-arch electron-builder runs can silently skip an arch target.
 * Fallback: hard fail before artifact upload so a broken Linux build never ships.
 */
import { execFileSync } from 'child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { fileURLToPath, pathToFileURL } from 'url';
import path from 'path';
import { assertUpdateYmlArtifacts } from './assert-update-yml-artifacts.mjs';
import { assertBundledReticulumSidecarInBundle } from './assert-bundled-reticulum-sidecar.mjs';
import { assertBundledQuantlinksSidecarInBundle } from './assert-bundled-quantlinks-sidecar.mjs';
import { joinUnderRoot } from './lib/path-under-root.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const releaseDir = path.join(projectRoot, 'release');

const MIN_APP_IMAGE_BYTES = 50 * 1024 * 1024;
const MIN_DEB_RPM_BYTES = 1024 * 1024;
const MIN_LINUX_ZIP_BYTES = 50 * 1024 * 1024;
const MAX_LINUX_ZIP_ENTRIES = 20_000;

export const EXPECTED_DESKTOP_DISPLAY_NAME = 'Mesh Client';
export const EXPECTED_DESKTOP_CATEGORIES = Object.freeze(['Utility', 'Network', 'HamRadio']);
export const REQUIRED_ICON_SIZES = Object.freeze([16, 32, 64, 128, 256]);

/**
 * Parse the [Desktop Entry] section of a freedesktop .desktop file.
 * @param {string} text
 * @returns {Record<string, string>}
 */
export function parseDesktopEntry(text) {
  /** @type {Record<string, string>} */
  const meta = {};
  let inDesktopEntry = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) {
      continue;
    }
    if (line.startsWith('[') && line.endsWith(']')) {
      inDesktopEntry = line === '[Desktop Entry]';
      continue;
    }
    if (!inDesktopEntry) {
      continue;
    }
    const eq = line.indexOf('=');
    if (eq > 0) {
      meta[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
    }
  }
  return meta;
}

/**
 * Count consecutive backslashes immediately before `index`.
 * @param {string} value
 * @param {number} index
 * @returns {number}
 */
function precedingBackslashCount(value, index) {
  let count = 0;
  for (let i = index - 1; i >= 0 && value[i] === '\\'; i -= 1) {
    count += 1;
  }
  return count;
}

/**
 * Strip YAML quoting and a trailing unquoted comment from a scalar.
 * packaging-smoke runs this script on a checkout with no `node_modules`, so it cannot import js-yaml.
 * Identity values must be plain or simply quoted; escape sequences fail closed.
 * @param {string} raw
 * @returns {string}
 */
function unquoteYamlScalar(raw) {
  const value = raw.trim();
  if (value.length === 0) {
    return '';
  }
  const quote = value[0];
  if (quote === "'" || quote === '"') {
    for (let i = 1; i < value.length; i += 1) {
      if (value[i] !== quote) {
        continue;
      }
      if (quote === "'" && value[i + 1] === "'") {
        i += 1;
        continue;
      }
      if (quote === '"' && precedingBackslashCount(value, i) % 2 === 1) {
        continue;
      }
      const decoded = value.slice(1, i);
      if (decoded.includes('\\')) {
        throw new Error(
          'electron-builder.yml identity values must be plain or simply quoted scalars',
        );
      }
      return decoded;
    }
    throw new Error('electron-builder.yml identity values must be plain or simply quoted scalars');
  }
  const comment = value.indexOf(' #');
  return comment >= 0 ? value.slice(0, comment).trim() : value;
}

/**
 * Read `productName` / `executableName` from electron-builder.yml without a YAML library.
 * packaging-smoke has no node_modules, so this accepts only the block-mapping subset the
 * checked-in builder config uses and fails closed on flow mappings or escape sequences.
 * @param {string} yamlText
 * @returns {{ productName: string | null, executableName: string | null } | null}
 */
export function readElectronBuilderLinuxIdentity(yamlText) {
  if (typeof yamlText !== 'string' || yamlText.trim() === '') {
    return null;
  }
  /** @type {string | null} */
  let productName = null;
  /** @type {string | null} */
  let topExecutableName = null;
  /** @type {string | null} */
  let linuxExecutableName = null;
  let inLinux = false;
  /** @type {number | null} */
  let linuxChildIndent = null;
  for (const rawLine of yamlText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      continue;
    }
    const indent = rawLine.length - rawLine.trimStart().length;
    if (indent === 0) {
      linuxChildIndent = null;
      if (trimmed === 'linux:' || trimmed.startsWith('linux:')) {
        const rest = trimmed.slice('linux:'.length).trim();
        if (rest.length > 0 && !rest.startsWith('#')) {
          throw new Error('electron-builder.yml linux mapping must use block style');
        }
        inLinux = true;
      } else {
        inLinux = false;
      }
      if (trimmed.startsWith('productName:')) {
        const value = unquoteYamlScalar(trimmed.slice('productName:'.length));
        productName = value.length > 0 ? value : null;
      } else if (trimmed.startsWith('executableName:')) {
        const value = unquoteYamlScalar(trimmed.slice('executableName:'.length));
        topExecutableName = value.length > 0 ? value : null;
      }
      continue;
    }
    if (inLinux) {
      if (linuxChildIndent === null) {
        linuxChildIndent = indent;
      }
      if (indent === linuxChildIndent && trimmed.startsWith('executableName:')) {
        const value = unquoteYamlScalar(trimmed.slice('executableName:'.length));
        linuxExecutableName = value.length > 0 ? value : null;
      }
    }
  }
  return {
    productName,
    executableName: linuxExecutableName ?? topExecutableName,
  };
}

/** @param {string} execValue */
function parseExecProgram(execValue) {
  if (execValue.startsWith('"')) {
    const end = execValue.indexOf('"', 1);
    return end > 0 ? execValue.slice(1, end) : null;
  }
  return execValue.split(/\s+/)[0] ?? null;
}

/**
 * Resolve an absolute package path inside an extracted payload, following only
 * relative symlinks that stay within the payload. Absolute or escaping
 * symlink targets are rejected so a package cannot point the launcher outside
 * its own files once installed.
 *
 * @param {string} dataRoot
 * @param {string} absolutePath
 * @returns {{ path: string, mode: number } | { error: string }}
 */
function resolvePackagedPath(dataRoot, absolutePath) {
  const pending = absolutePath.split('/').filter((segment) => segment.length > 0);
  /** @type {string[]} */
  const resolved = [];
  let symlinkCount = 0;

  while (pending.length > 0) {
    const segment = pending.shift();
    if (segment === undefined || segment === '.') {
      continue;
    }
    if (segment === '..') {
      if (resolved.length === 0) {
        return { error: `desktop Exec path escapes the package payload: ${absolutePath}` };
      }
      resolved.pop();
      continue;
    }
    const candidate = joinUnderRoot(dataRoot, ...resolved, segment);
    const stat = lstatSync(candidate, { throwIfNoEntry: false });
    if (!stat) {
      return { error: `desktop Exec program missing from package: ${absolutePath}` };
    }
    if (stat.isSymbolicLink()) {
      symlinkCount += 1;
      if (symlinkCount > 40) {
        return { error: `desktop Exec symlink loop: ${absolutePath}` };
      }
      const target = readlinkSync(candidate);
      if (target.startsWith('/')) {
        return {
          error: `desktop Exec symlink target must be relative to the package payload: ${absolutePath} -> ${target}`,
        };
      }
      pending.unshift(...target.split('/').filter((part) => part.length > 0));
      continue;
    }
    if (pending.length > 0) {
      if (!stat.isDirectory()) {
        return { error: `desktop Exec path component is not a directory: ${absolutePath}` };
      }
      resolved.push(segment);
      continue;
    }
    if (!stat.isFile()) {
      return { error: `desktop Exec program is not a regular file: ${absolutePath}` };
    }
    return { path: candidate, mode: stat.mode };
  }
  return { error: `desktop Exec did not resolve to a file: ${absolutePath}` };
}

/**
 * Validate that an extracted deb carries the desktop entry, hicolor icons,
 * coherent app identity, and cache-refreshing maintainer scripts that XFCE
 * needs to show the menu entry and icon.
 *
 * @param {{
 *   dataRoot: string,
 *   controlRoot: string,
 *   desktopBase: string,
 *   expectedIconBase: string,
 *   expectedExecProgram: string,
 * }} opts
 * @returns {string[]}
 */
export function desktopIntegrationViolations({
  dataRoot,
  controlRoot,
  desktopBase,
  expectedIconBase,
  expectedExecProgram,
}) {
  /** @type {string[]} */
  const violations = [];
  const desktopRel = ['usr', 'share', 'applications', `${desktopBase}.desktop`];
  const desktopPath = joinUnderRoot(dataRoot, ...desktopRel);
  if (!existsSync(desktopPath)) {
    return [`missing desktop entry /${desktopRel.join('/')}`];
  }
  const meta = parseDesktopEntry(readFileSync(desktopPath, 'utf-8'));

  if (meta.Name !== EXPECTED_DESKTOP_DISPLAY_NAME) {
    violations.push(
      `desktop Name is ${JSON.stringify(meta.Name ?? null)}, expected ${JSON.stringify(EXPECTED_DESKTOP_DISPLAY_NAME)}`,
    );
  }
  if (meta.Type !== 'Application') {
    violations.push(`desktop Type is ${JSON.stringify(meta.Type ?? null)}, expected "Application"`);
  }
  if (meta.Terminal !== 'false') {
    violations.push(
      `desktop Terminal is ${JSON.stringify(meta.Terminal ?? null)}, expected "false"`,
    );
  }
  if (meta.StartupWMClass !== desktopBase) {
    violations.push(
      `desktop StartupWMClass is ${JSON.stringify(meta.StartupWMClass ?? null)}, expected ${JSON.stringify(desktopBase)} (must match package.json desktopName / Electron app_id)`,
    );
  }
  if (meta.Icon !== expectedIconBase) {
    violations.push(
      `desktop Icon is ${JSON.stringify(meta.Icon ?? null)}, expected ${JSON.stringify(expectedIconBase)}`,
    );
  }
  const categories = (meta.Categories ?? '').split(';').filter((c) => c.length > 0);
  for (const category of EXPECTED_DESKTOP_CATEGORIES) {
    if (!categories.includes(category)) {
      violations.push(
        `desktop Categories ${JSON.stringify(meta.Categories ?? null)} missing ${category}`,
      );
    }
  }

  const execProgram = meta.Exec ? parseExecProgram(meta.Exec) : null;
  if (!execProgram || !execProgram.startsWith('/')) {
    violations.push(
      `desktop Exec is ${JSON.stringify(meta.Exec ?? null)} without an absolute program`,
    );
  } else if (execProgram !== expectedExecProgram) {
    violations.push(
      `desktop Exec program is ${JSON.stringify(execProgram)}, expected packaged executable ${JSON.stringify(expectedExecProgram)}`,
    );
  } else {
    const resolved = resolvePackagedPath(dataRoot, execProgram);
    if ('error' in resolved) {
      violations.push(resolved.error);
    } else if ((resolved.mode & 0o111) === 0) {
      violations.push(`desktop Exec program is not executable: ${execProgram}`);
    }
  }

  for (const size of REQUIRED_ICON_SIZES) {
    const rel = [
      'usr',
      'share',
      'icons',
      'hicolor',
      `${size}x${size}`,
      'apps',
      `${expectedIconBase}.png`,
    ];
    const iconPath = joinUnderRoot(dataRoot, ...rel);
    if (!existsSync(iconPath)) {
      violations.push(`missing hicolor icon /${rel.join('/')}`);
      continue;
    }
    const png = readFileSync(iconPath).subarray(0, 24);
    const hasPngSignature =
      png.length >= 24 &&
      png[0] === 0x89 &&
      png[1] === 0x50 &&
      png[2] === 0x4e &&
      png[3] === 0x47 &&
      png[12] === 0x49 &&
      png[13] === 0x48 &&
      png[14] === 0x44 &&
      png[15] === 0x52;
    if (!hasPngSignature) {
      violations.push(`hicolor icon is not a PNG: /${rel.join('/')}`);
    } else if (png.readUInt32BE(16) !== size || png.readUInt32BE(20) !== size) {
      violations.push(
        `hicolor icon /${rel.join('/')} is ${png.readUInt32BE(16)}x${png.readUInt32BE(20)}, expected ${size}x${size}`,
      );
    }
  }

  const postinstPath = joinUnderRoot(controlRoot, 'postinst');
  const postinst = existsSync(postinstPath) ? readFileSync(postinstPath, 'utf-8') : '';
  if (!/gtk-update-icon-cache[^\n]*\/usr\/share\/icons\/hicolor/.test(postinst)) {
    violations.push(
      'postinst does not refresh /usr/share/icons/hicolor with gtk-update-icon-cache',
    );
  }
  if (!postinst.includes('update-desktop-database')) {
    violations.push('postinst does not run update-desktop-database');
  }
  const postrmPath = joinUnderRoot(controlRoot, 'postrm');
  const postrm = existsSync(postrmPath) ? readFileSync(postrmPath, 'utf-8') : '';
  if (!/gtk-update-icon-cache[^\n]*\/usr\/share\/icons\/hicolor/.test(postrm)) {
    violations.push('postrm does not refresh /usr/share/icons/hicolor with gtk-update-icon-cache');
  }

  return violations;
}

/**
 * Extract a deb into a unique temp dir and validate its desktop integration.
 * @param {string} label
 * @param {string} debPath
 * @param {{ desktopBase: string, expectedIconBase: string, expectedExecProgram: string }} expected
 */
function assertDebDesktopIntegration(label, debPath, expected) {
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'mesh-linux-packaging-verify-'));
  let violations;
  try {
    const dataRoot = joinUnderRoot(tempRoot, 'data');
    const controlRoot = joinUnderRoot(tempRoot, 'control');
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(controlRoot, { recursive: true });
    execFileSync('dpkg-deb', ['-x', debPath, dataRoot], { encoding: 'utf-8' });
    execFileSync('dpkg-deb', ['-e', debPath, controlRoot], { encoding: 'utf-8' });
    violations = desktopIntegrationViolations({
      dataRoot,
      controlRoot,
      desktopBase: expected.desktopBase,
      expectedIconBase: expected.expectedIconBase,
      expectedExecProgram: expected.expectedExecProgram,
    });
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
  for (const violation of violations) {
    fail(`${label} desktop integration: ${violation}`);
  }
}

/** @param {string} msg */
function fail(msg) {
  console.error(`[verify-linux-packaging] ${msg}`);
  process.exit(1);
}

/**
 * Parse verify CLI args.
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
      if (!value) {
        throw new Error('--upload-manifest requires a file path');
      }
      uploadManifestPath = value;
      i += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { uploadManifestPath };
}

/** @param {string} name */
function isArm64Name(name) {
  return /arm64|aarch64/i.test(name);
}

/** @param {string} name */
function isX64Name(name) {
  if (isArm64Name(name)) {
    return false;
  }
  return (
    name.endsWith('.AppImage') ||
    name.includes('_amd64') ||
    name.includes('.x86_64') ||
    name.includes('_x64') ||
    name.includes('-x64')
  );
}

/**
 * Test-build stamps insert `-run{N}` before `.zip` or before `-arm64.zip`.
 * Match architecture on the unstamped name; keep the original filename for I/O.
 * @param {string} name
 */
export function linuxPortableZipNameWithoutRunStamp(name) {
  return typeof name === 'string' ? name.replace(/-run\d+(?=-arm64\.zip$|\.zip$)/i, '') : name;
}

/** @param {string} name */
export function isLinuxPortableZipName(name) {
  const normalized = linuxPortableZipNameWithoutRunStamp(name);
  return (
    typeof normalized === 'string' &&
    normalized.endsWith('.zip') &&
    !normalized.endsWith('-mac.zip') &&
    (normalized.includes('-linux-x64') || normalized.includes('-linux-arm64'))
  );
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

/** @param {string} filePath */
function assertZipMagic(filePath) {
  const header = readFileSync(filePath).subarray(0, 4);
  if (header[0] !== 0x50 || header[1] !== 0x4b) {
    fail(`Linux zip is not a ZIP archive: ${filePath}`);
  }
}

/**
 * List zip members without extracting. Reject path traversal and oversized archives.
 * @param {string} zipPath
 * @returns {string[]}
 */
function listZipEntries(zipPath) {
  /** @type {string} */
  let listing;
  try {
    listing = execFileSync('unzip', ['-Z1', zipPath], {
      encoding: 'utf-8',
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (e) {
    fail(
      `Could not list ${zipPath}: ${e instanceof Error ? e.message : String(e)} (unzip is required)`,
    );
  }
  const entries = listing.split(/\r?\n/).filter((line) => line.length > 0);
  if (entries.length === 0) {
    fail(`Linux zip is empty: ${zipPath}`);
  }
  if (entries.length > MAX_LINUX_ZIP_ENTRIES) {
    fail(`Linux zip has too many entries (${entries.length}): ${zipPath}`);
  }
  for (const entry of entries) {
    if (entry.startsWith('/') || entry.split('/').includes('..')) {
      fail(`Linux zip entry escapes the archive root: ${JSON.stringify(entry)}`);
    }
  }
  return entries;
}

/**
 * Resolve the unpacked app root inside an extracted Linux zip.
 * electron-builder zip contents match linux-unpacked (launcher at the archive root).
 * @param {string} extractRoot
 * @param {string} executableName
 * @returns {string}
 */
function resolveExtractedLinuxAppRoot(extractRoot, executableName) {
  const direct = joinUnderRoot(extractRoot, executableName);
  if (existsSync(direct)) {
    return extractRoot;
  }
  const children = readdirSync(extractRoot, { withFileTypes: true }).filter(
    (entry) => entry.isDirectory() && !entry.name.startsWith('.'),
  );
  if (children.length === 1) {
    const nested = joinUnderRoot(extractRoot, children[0].name, executableName);
    if (existsSync(nested)) {
      return joinUnderRoot(extractRoot, children[0].name);
    }
  }
  fail(`Extracted Linux zip is missing launcher ${executableName}`);
}

/**
 * Extract a Linux zip and assert the launcher is executable and the sidecar is bundled.
 * @param {string} label
 * @param {string} zipPath
 * @param {{ executableName: string, expectedArch: 'x64' | 'arm64' }} expected
 */
function assertLinuxZipPayload(label, zipPath, expected) {
  assertZipMagic(zipPath);
  listZipEntries(zipPath);
  const tempRoot = mkdtempSync(path.join(tmpdir(), 'mesh-linux-zip-verify-'));
  try {
    const extractRoot = joinUnderRoot(tempRoot, 'extract');
    mkdirSync(extractRoot, { recursive: true });
    try {
      execFileSync('unzip', ['-q', zipPath, '-d', extractRoot], { encoding: 'utf-8' });
    } catch (e) {
      fail(`Could not extract ${label}: ${e instanceof Error ? e.message : String(e)}`);
    }
    const appRoot = resolveExtractedLinuxAppRoot(extractRoot, expected.executableName);
    const launcherPath = joinUnderRoot(appRoot, expected.executableName);
    const launcherStat = lstatSync(launcherPath, { throwIfNoEntry: false });
    if (!launcherStat || !launcherStat.isFile()) {
      fail(`${label} launcher is missing after extract: ${launcherPath}`);
    }
    if ((launcherStat.mode & 0o111) === 0) {
      fail(`${label} launcher is not executable after extract: ${launcherPath}`);
    }
    assertBundledReticulumSidecarInBundle({
      label: `${label} bundled Reticulum sidecar`,
      platform: 'linux',
      bundleRoot: appRoot,
      fail,
      expectedArch: expected.expectedArch,
    });
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

/** @param {string} filePath */
function assertElfAppImage(filePath) {
  const header = readFileSync(filePath).subarray(0, 4);
  if (header[0] !== 0x7f || header[1] !== 0x45 || header[2] !== 0x4c || header[3] !== 0x46) {
    fail(`AppImage is not ELF: ${filePath}`);
  }
}

/** @param {string} arch @param {string[]} names @param {(name: string) => boolean} match */
function pickOne(arch, names, match) {
  const hits = names.filter(match);
  if (hits.length !== 1) {
    fail(
      `Expected exactly one ${arch} artifact, found ${hits.length}: ${hits.join(', ') || '(none)'}`,
    );
  }
  return hits[0];
}

/** @param {string} label @param {string} debPath */
function assertDebDescriptionAscii(label, debPath) {
  /** @type {string} */
  let description;
  try {
    description = execFileSync('dpkg-deb', ['-f', debPath, 'Description'], {
      encoding: 'utf-8',
    }).trim();
  } catch (e) {
    fail(
      `Could not read Description from ${label} (${debPath}): ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  for (let i = 0; i < description.length; i++) {
    if (description.charCodeAt(i) > 127) {
      fail(`${label} Description contains non-ASCII: ${JSON.stringify(description)}`);
    }
  }
  if (description.includes('??')) {
    fail(`${label} Description contains mojibake "??": ${JSON.stringify(description)}`);
  }
  if (!description.includes('Windows with BLE')) {
    fail(`${label} Description missing expected wording: ${JSON.stringify(description)}`);
  }
}

function main() {
  /** @type {string | null} */
  let uploadManifestPath;
  try {
    ({ uploadManifestPath } = parseVerifyArgs(process.argv.slice(2)));
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
  if (!existsSync(releaseDir)) {
    fail(`Missing release directory: ${releaseDir}`);
  }

  const files = readdirSync(releaseDir, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => e.name);

  const appImages = files.filter((n) => n.endsWith('.AppImage'));
  const debs = files.filter((n) => n.endsWith('.deb'));
  const rpms = files.filter((n) => n.endsWith('.rpm'));
  const linuxZips = files.filter((n) => isLinuxPortableZipName(n));

  const x64AppImage = pickOne('x64 AppImage', appImages, isX64Name);
  const arm64AppImage = pickOne('arm64 AppImage', appImages, isArm64Name);
  const x64Deb = pickOne('x64 deb', debs, isX64Name);
  const arm64Deb = pickOne('arm64 deb', debs, isArm64Name);
  const x64Rpm = pickOne('x64 rpm', rpms, isX64Name);
  const arm64Rpm = pickOne('arm64 rpm', rpms, isArm64Name);
  const x64Zip = pickOne('x64 Linux zip', linuxZips, (name) =>
    linuxPortableZipNameWithoutRunStamp(name).includes('-linux-x64'),
  );
  const arm64Zip = pickOne('arm64 Linux zip', linuxZips, (name) =>
    linuxPortableZipNameWithoutRunStamp(name).includes('-linux-arm64'),
  );

  for (const name of [x64AppImage, arm64AppImage]) {
    const filePath = path.join(releaseDir, name);
    assertMinSize(name, filePath, MIN_APP_IMAGE_BYTES);
    assertElfAppImage(filePath);
  }

  for (const name of [x64Deb, arm64Deb, x64Rpm, arm64Rpm]) {
    assertMinSize(name, path.join(releaseDir, name), MIN_DEB_RPM_BYTES);
  }

  for (const name of [x64Zip, arm64Zip]) {
    assertMinSize(name, path.join(releaseDir, name), MIN_LINUX_ZIP_BYTES);
  }

  const packageJson = JSON.parse(readFileSync(path.join(projectRoot, 'package.json'), 'utf-8'));
  const desktopName = packageJson.desktopName;
  if (typeof desktopName !== 'string' || !desktopName.endsWith('.desktop')) {
    fail(
      `package.json desktopName must be a .desktop filename, got ${JSON.stringify(desktopName)}`,
    );
  }
  const desktopBase = desktopName.slice(0, -'.desktop'.length);
  const expectedIconBase = packageJson.name;
  if (typeof expectedIconBase !== 'string' || expectedIconBase.length === 0) {
    fail('package.json name is required to verify Linux icon assets');
  }
  const builderIdentity = readElectronBuilderLinuxIdentity(
    readFileSync(path.join(projectRoot, 'electron-builder.yml'), 'utf-8'),
  );
  if (!builderIdentity) {
    fail('electron-builder.yml must define the Linux productName/executableName');
  }
  const builderProductName = builderIdentity.productName ?? packageJson.name;
  const configuredExecutableName = builderIdentity.executableName ?? expectedIconBase.toLowerCase();
  const expectedExecProgram = `/opt/${builderProductName}/${configuredExecutableName}`;

  assertLinuxZipPayload(x64Zip, path.join(releaseDir, x64Zip), {
    executableName: configuredExecutableName,
    expectedArch: 'x64',
  });
  assertLinuxZipPayload(arm64Zip, path.join(releaseDir, arm64Zip), {
    executableName: configuredExecutableName,
    expectedArch: 'arm64',
  });

  for (const name of [x64Deb, arm64Deb]) {
    assertDebDescriptionAscii(name, path.join(releaseDir, name));
    assertDebDesktopIntegration(name, path.join(releaseDir, name), {
      desktopBase,
      expectedIconBase,
      expectedExecProgram,
    });
  }

  for (const [label, dirName] of [
    ['x64', 'linux-unpacked'],
    ['arm64', 'linux-arm64-unpacked'],
  ]) {
    const bundleRoot = path.join(releaseDir, dirName);
    if (!existsSync(bundleRoot)) {
      continue;
    }
    assertBundledReticulumSidecarInBundle({
      label: `${label} bundled Reticulum sidecar`,
      platform: 'linux',
      bundleRoot,
      fail,
      expectedArch: label === 'arm64' ? 'arm64' : 'x64',
    });
    assertBundledQuantlinksSidecarInBundle({
      label: `${label} bundled quantlinks sidecar`,
      platform: 'linux',
      bundleRoot,
      fail,
      expectedArch: label === 'arm64' ? 'arm64' : 'x64',
    });
  }

  try {
    assertUpdateYmlArtifacts({
      rootDir: releaseDir,
      requiredFiles: ['latest-linux.yml', 'latest-linux-arm64.yml'],
    });
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  }
  for (const ymlName of ['latest-linux.yml', 'latest-linux-arm64.yml']) {
    const ymlText = readFileSync(path.join(releaseDir, ymlName), 'utf-8');
    if (/\.zip\b/i.test(ymlText)) {
      fail(`${ymlName} must not point the in-app updater at a Linux zip`);
    }
  }

  const version = packageJson.version;
  if (uploadManifestPath !== null) {
    mkdirSync(path.dirname(path.resolve(uploadManifestPath)), { recursive: true });
    const verifiedUploadFiles = [
      x64AppImage,
      arm64AppImage,
      x64Deb,
      arm64Deb,
      x64Rpm,
      arm64Rpm,
      x64Zip,
      arm64Zip,
      'latest-linux.yml',
      'latest-linux-arm64.yml',
    ].map((name) => path.join(releaseDir, name));
    writeFileSync(uploadManifestPath, `${verifiedUploadFiles.join('\n')}\n`, 'utf-8');
    console.debug(
      `[verify-linux-packaging] Wrote upload manifest (${verifiedUploadFiles.length} verified files): ${uploadManifestPath}`,
    );
  }
  console.debug(
    `[verify-linux-packaging] OK — x64+arm64 AppImage/deb/rpm/zip present (v${version}); AppImages: ${x64AppImage}, ${arm64AppImage}; zips: ${x64Zip}, ${arm64Zip}`,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main();
  } catch (e) {
    console.error('[verify-linux-packaging] Unexpected error:', e);
    process.exit(1);
  }
}
