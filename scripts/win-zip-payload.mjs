/**
 * Shared checks for no-install Windows zip archives. Node builtins only, because
 * packaging-smoke runs without `pnpm install`.
 *
 * Failure point: a zip can be truncated, carry the wrong architecture, or contain
 * an NSIS uninstaller, which would make src/main/updater.ts treat it as installed.
 * Fallback: throw before the archive is uploaded or attested.
 */
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import path from 'node:path';

import { assertBundledReticulumSidecarInBundle } from './assert-bundled-reticulum-sidecar.mjs';
import { joinUnderRoot } from './lib/path-under-root.mjs';

const WIN_APP_EXE = 'Mesh-client.exe';
/** Written by NSIS beside the app. Must match WIN_NSIS_UNINSTALLER in src/main/updater.ts. */
export const WIN_NSIS_UNINSTALLER = 'Uninstall Mesh-client.exe';

const MIN_BYTES = 50 * 1024 * 1024;
const MAX_ENTRIES = 20_000;
const MAX_CENTRAL_DIR_BYTES = 16 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 4 * 1024 * 1024 * 1024 - 1;
const EOCD_BYTES = 22;
const MAX_COMMENT_BYTES = 0xffff;
const EXTRACT_TIMEOUT_MS = 5 * 60 * 1000;

/** @param {string} message @returns {never} */
function fail(message) {
  throw new Error(message);
}

/** @param {number} fd @param {number} offset @param {number} length */
function readAt(fd, offset, length) {
  const buf = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const n = readSync(fd, buf, done, length - done, offset + done);
    if (n === 0) fail('Unexpected end of Windows zip');
    done += n;
  }
  return buf;
}

/** @param {string} entry */
export function isSafeWinZipEntry(entry) {
  if (entry.length === 0 || entry.includes('\0') || entry.includes(':')) return false;
  const normalized = entry.replace(/\\/g, '/');
  if (normalized.startsWith('/')) return false;
  // Windows drops trailing dots and spaces, so `.. ` also traverses upward.
  return !normalized
    .split('/')
    .some((part) => part !== '' && part !== '.' && part.replace(/[. ]+$/, '') === '');
}

/**
 * Read entry names from the zip central directory, enforcing limits before extraction.
 * @param {string} zipPath
 * @param {{ minBytes?: number, maxEntries?: number }} [limits]
 * @returns {string[]}
 */
export function listWinZipEntries(
  zipPath,
  { minBytes = MIN_BYTES, maxEntries = MAX_ENTRIES } = {},
) {
  const fd = openSync(zipPath, 'r');
  try {
    const { size } = fstatSync(fd);
    if (size < EOCD_BYTES || readAt(fd, 0, 4).readUInt32LE(0) !== 0x04034b50) {
      fail(`Not a ZIP archive: ${zipPath}`);
    }
    if (size < minBytes)
      fail(`Windows zip too small (${size} bytes, need >= ${minBytes}): ${zipPath}`);

    const tailLength = Math.min(size, EOCD_BYTES + MAX_COMMENT_BYTES);
    const tail = readAt(fd, size - tailLength, tailLength);
    let eocd = -1;
    for (let i = tailLength - EOCD_BYTES; i >= 0; i -= 1) {
      if (
        tail.readUInt32LE(i) === 0x06054b50 &&
        i + EOCD_BYTES + tail.readUInt16LE(i + 20) === tailLength
      ) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) fail(`Windows zip has no end-of-central-directory record: ${zipPath}`);

    const count = tail.readUInt16LE(eocd + 10);
    const dirSize = tail.readUInt32LE(eocd + 12);
    const dirOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0) fail(`Windows zip is empty: ${zipPath}`);
    if (count > maxEntries) fail(`Windows zip has too many entries (${count}): ${zipPath}`);
    if (dirSize > MAX_CENTRAL_DIR_BYTES || dirOffset + dirSize > size) {
      fail(`Windows zip central directory is invalid or too large: ${zipPath}`);
    }

    const dir = readAt(fd, dirOffset, dirSize);
    /** @type {string[]} */
    const entries = [];
    let total = 0;
    let pos = 0;
    for (let i = 0; i < count; i += 1) {
      if (pos + 46 > dirSize || dir.readUInt32LE(pos) !== 0x02014b50) {
        fail(`Windows zip central directory is corrupt: ${zipPath}`);
      }
      const nameEnd = pos + 46 + dir.readUInt16LE(pos + 28);
      if (nameEnd > dirSize) fail(`Windows zip central directory is corrupt: ${zipPath}`);
      const name = dir.toString('utf8', pos + 46, nameEnd);
      if (!isSafeWinZipEntry(name)) {
        fail(`Windows zip entry escapes the archive root: ${JSON.stringify(name)}`);
      }
      total += dir.readUInt32LE(pos + 24);
      if (total > MAX_UNCOMPRESSED_BYTES) fail(`Windows zip expands too far: ${zipPath}`);
      entries.push(name);
      pos = nameEnd + dir.readUInt16LE(pos + 30) + dir.readUInt16LE(pos + 32);
    }
    // An understated count would leave later entries unchecked.
    if (pos !== dirSize) fail(`Windows zip central directory is corrupt: ${zipPath}`);
    return entries;
  } finally {
    closeSync(fd);
  }
}

/** Absolute path to the bsdtar shipped with Windows, avoiding Git's GNU tar on PATH. */
export function windowsTarPath(env = process.env) {
  const systemRoot = env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows';
  if (!path.win32.isAbsolute(systemRoot)) fail(`SystemRoot is not absolute: ${systemRoot}`);
  return path.win32.join(systemRoot, 'System32', 'tar.exe');
}

/** @param {string} zipPath @param {string} destDir */
function extractWithWindowsTar(zipPath, destDir) {
  const tar = windowsTarPath();
  // nosemgrep: javascript.lang.security.detect-child-process.detect-child-process -- absolute path to the Windows system tar.exe, argv only.
  const result = spawnSync(tar, ['-xf', zipPath, '-C', destDir], {
    encoding: 'utf-8',
    shell: false,
    windowsHide: true,
    timeout: EXTRACT_TIMEOUT_MS,
  });
  if (result.error) fail(`Could not run ${tar}: ${result.error.message}`);
  if (result.status !== 0) {
    fail(`Extracting ${zipPath} failed (exit ${result.status}): ${result.stderr ?? ''}`);
  }
}

/**
 * Validate, extract, and check a Windows zip. The caller owns `destDir` and its cleanup.
 * @param {object} opts
 * @param {string} opts.zipPath
 * @param {string} opts.destDir
 * @param {'x64' | 'arm64'} opts.arch
 * @param {(zipPath: string, destDir: string) => void} [opts.extract]
 * @param {number} [opts.minBytes]
 * @returns {string} path to the extracted executable
 */
export function extractAndVerifyWinZip({
  zipPath,
  destDir,
  arch,
  extract = extractWithWindowsTar,
  minBytes = MIN_BYTES,
}) {
  const label = path.basename(zipPath);
  listWinZipEntries(zipPath, { minBytes });
  extract(zipPath, destDir);

  const exePath = joinUnderRoot(destDir, WIN_APP_EXE);
  const stat = lstatSync(exePath, { throwIfNoEntry: false });
  if (!stat?.isFile()) fail(`${label} is missing ${WIN_APP_EXE} at the archive root`);
  if (stat.size < minBytes) fail(`${label} ${WIN_APP_EXE} too small (${stat.size} bytes)`);
  if (existsSync(joinUnderRoot(destDir, WIN_NSIS_UNINSTALLER))) {
    fail(
      `${label} must not contain ${WIN_NSIS_UNINSTALLER}; the updater would treat it as installed`,
    );
  }
  assertBundledReticulumSidecarInBundle({
    label: `${label} bundled Reticulum sidecar`,
    platform: 'win32',
    bundleRoot: destDir,
    fail,
    expectedArch: arch,
  });
  return exePath;
}
