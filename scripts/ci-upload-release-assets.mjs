#!/usr/bin/env node
/**
 * Upload local files to an existing GitHub release by id.
 * Never creates a release (prevents duplicate draft forks from electron-builder / softprops).
 *
 * Files are passed as paths into `gh api --input` (via uploadOrReplaceReleaseAsset) so this
 * process never joins readFile → fetch (CodeQL `js/file-access-to-http`).
 */
import { globSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  assertReadableReleaseUploadFile,
  assertSafeReleaseAssetName,
  authToken,
  fail,
  getRelease,
  trustedGithubReleaseId,
  uploadOrReplaceReleaseAsset,
} from './github-release-api.mjs';

/**
 * @param {string | undefined} raw
 */
export function parseReleaseId(raw) {
  return trustedGithubReleaseId(raw);
}

/**
 * Parse CLI args: positional file/glob patterns and `--manifest <path>`.
 * @param {string[]} args
 */
export function parseUploadArgs(args) {
  /** @type {string[]} */
  const patterns = [];
  /** @type {string | null} */
  let manifestPath = null;
  let verifyPackageTag = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--manifest') {
      const value = args[i + 1];
      if (!value) {
        fail(
          'Usage: ci-upload-release-assets.mjs [--verify-package-tag] [--manifest <file>] <file-or-glob>...',
        );
      }
      manifestPath = value;
      i += 1;
    } else if (arg === '--verify-package-tag') {
      verifyPackageTag = true;
    } else {
      patterns.push(arg);
    }
  }
  if (patterns.length === 0 && manifestPath === null) {
    fail(
      'Usage: ci-upload-release-assets.mjs [--verify-package-tag] [--manifest <file>] <file-or-glob>...',
    );
  }
  return { patterns, manifestPath, verifyPackageTag };
}

/**
 * Expected release tag for the package in `cwd` (v<package.json version>).
 * @param {string} [cwd]
 * @returns {string}
 */
export function expectedPackageTag(cwd = process.cwd()) {
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(path.resolve(cwd, 'package.json'), 'utf-8'));
  } catch (e) {
    fail(
      `Could not read package.json for --verify-package-tag: ${e instanceof Error ? e.message : String(e)}`,
    );
    return '';
  }
  if (!pkg || typeof pkg !== 'object' || typeof pkg.version !== 'string' || !pkg.version.trim()) {
    fail('package.json has no version for --verify-package-tag');
    return '';
  }
  return `v${pkg.version.trim()}`;
}

/**
 * Expand explicit file/glob patterns and optional manifest paths to unique regular files.
 * Manifest lines must name existing regular files; missing entries fail closed.
 * @param {string[]} patterns
 * @param {string} [cwd]
 * @param {string | null} [manifestPath]
 */
export function resolveUploadFiles(patterns, cwd = process.cwd(), manifestPath = null) {
  if (!Array.isArray(patterns) || (patterns.length === 0 && manifestPath === null)) {
    fail('Usage: ci-upload-release-assets.mjs [--manifest <file>] <file-or-glob>...');
  }
  /** @type {Set<string>} */
  const files = new Set();
  for (const pattern of patterns) {
    const matches = globSync(pattern, {
      cwd,
      absolute: true,
      nodir: true,
      dot: false,
    });
    if (matches.length === 0) {
      const abs = path.resolve(cwd, pattern);
      try {
        if (statSync(abs).isFile()) {
          files.add(abs);
        }
      } catch {
        // catch-no-log-ok optional glob with no matches — skip
      }
      continue;
    }
    for (const match of matches) {
      files.add(match);
    }
  }
  if (manifestPath !== null) {
    let text;
    try {
      text = readFileSync(path.resolve(cwd, manifestPath), 'utf-8');
    } catch (e) {
      fail(
        `Could not read upload manifest ${manifestPath}: ${e instanceof Error ? e.message : String(e)}`,
      );
      return [];
    }
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.length === 0 || line.startsWith('#')) {
        continue;
      }
      const abs = path.isAbsolute(line) ? line : path.resolve(cwd, line);
      let stat;
      try {
        stat = statSync(abs);
      } catch {
        fail(`Upload manifest entry is missing: ${line}`);
        return [];
      }
      if (!stat.isFile()) {
        fail(`Upload manifest entry is not a regular file: ${line}`);
        return [];
      }
      files.add(abs);
    }
  }
  if (files.size === 0) {
    fail(
      `No files matched upload inputs: ${patterns.join(' ')}${manifestPath ? ` (manifest ${manifestPath})` : ''}`,
    );
  }
  return [...files].sort((a, b) => a.localeCompare(b));
}

/**
 * @param {string[]} files
 * @returns {string[]}
 */
export function findDuplicateBasenames(files) {
  /** @type {Map<string, string[]>} */
  const byBase = new Map();
  for (const filePath of files) {
    const base = path.basename(filePath);
    const list = byBase.get(base) ?? [];
    list.push(filePath);
    byBase.set(base, list);
  }
  return [...byBase.entries()]
    .filter(([, paths]) => paths.length > 1)
    .map(([base]) => base)
    .sort((a, b) => a.localeCompare(b));
}

/**
 * @param {{
 *   releaseId: number | string,
 *   token: string,
 *   files: string[],
 *   expectedTag?: string | null,
 *   get?: typeof getRelease,
 *   upload?: typeof uploadOrReplaceReleaseAsset,
 *   log?: (...args: unknown[]) => void,
 * }} opts
 */
export async function uploadReleaseAssets(opts) {
  const get = opts.get ?? getRelease;
  const upload = opts.upload ?? uploadOrReplaceReleaseAsset;
  const log = opts.log ?? console.debug;
  const releaseId = trustedGithubReleaseId(opts.releaseId);

  const release = await get(releaseId, opts.token);
  if (release.draft !== true) {
    fail(`Release ${releaseId} is not a draft; refusing to upload`);
    return 0;
  }
  if (opts.expectedTag && release.tag_name !== opts.expectedTag) {
    fail(
      `Release ${releaseId} tag ${release.tag_name ?? '(none)'} does not match expected ${opts.expectedTag}; refusing to upload`,
    );
    return 0;
  }

  const duplicates = findDuplicateBasenames(opts.files);
  if (duplicates.length > 0) {
    fail(`Duplicate basename(s) in upload set (refusing to upload): ${duplicates.join(', ')}`);
    return 0;
  }

  // Validate every file before touching the draft so a bad later entry cannot
  // leave earlier assets replaced/deleted.
  const planned = opts.files.map((filePath) => {
    const fileName = assertSafeReleaseAssetName(path.basename(filePath));
    assertReadableReleaseUploadFile(filePath, fileName);
    return { filePath, fileName, size: statSync(filePath).size };
  });

  /** @type {Array<{ id: number, name: string }>} */
  let existingAssets = [...(release.assets ?? [])];
  let uploaded = 0;

  for (const { filePath, fileName } of planned) {
    log(`[ci-upload-release-assets] Uploading ${fileName} → release ${releaseId}`);
    await upload({
      releaseId,
      token: opts.token,
      fileName,
      filePath,
      existingAssets,
      log,
    });
    existingAssets = existingAssets.filter((asset) => asset.name !== fileName);
    existingAssets.push({ id: -1, name: fileName });
    uploaded += 1;
  }

  // Re-read the draft and require every requested asset to be present with the
  // expected size. Replacement is not transactional on GitHub, so a partial
  // failure or interruption must be surfaced before a maintainer publishes.
  let finalRelease;
  try {
    finalRelease = await get(releaseId, opts.token);
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    fail(`Could not re-read release ${releaseId} after upload to verify assets: ${detail}`);
    return 0;
  }
  const finalAssets = Array.isArray(finalRelease?.assets) ? finalRelease.assets : [];
  const missingOrMismatched = planned.filter(({ fileName, size }) => {
    const asset = finalAssets.find((item) => item && item.name === fileName);
    if (!asset) return true;
    return typeof asset.size === 'number' && asset.size !== size;
  });
  if (missingOrMismatched.length > 0) {
    fail(
      `Upload verification failed for release ${releaseId}: missing or size-mismatched asset(s) ${missingOrMismatched.map((item) => item.fileName).join(', ')}; the draft is incomplete — do not publish it until all assets are re-verified`,
    );
    return 0;
  }

  log(`[ci-upload-release-assets] Uploaded ${uploaded} asset(s) to release ${releaseId}`);
  return uploaded;
}

async function main() {
  const releaseId = parseReleaseId(process.env.RELEASE_ID);
  const token = authToken(process.env);
  const { patterns, manifestPath, verifyPackageTag } = parseUploadArgs(process.argv.slice(2));
  const files = resolveUploadFiles(patterns, process.cwd(), manifestPath);
  const expectedTag = verifyPackageTag ? expectedPackageTag(process.cwd()) : null;
  if (verifyPackageTag && !expectedTag) return;
  await uploadReleaseAssets({ releaseId, token, files, expectedTag });
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (entry && import.meta.url === entry) {
  main().catch((error) => {
    const detail = error instanceof Error ? error.message : String(error);
    console.error(`[ci-upload-release-assets] ${detail}`);
    process.exit(1);
  });
}
