import { createRequire } from 'node:module';
import path from 'node:path';

import type * as UpdateManifestMod from './updateManifest';
import {
  advanceUpdateManifestWatermark as advanceUpdateManifestWatermarkImpl,
  loadVerifiedUpdateManifest as loadVerifiedUpdateManifestImpl,
  requireManifestForDownload as requireManifestForDownloadImpl,
  verifyDownloadedUpdateForVersion as verifyDownloadedUpdateForVersionImpl,
} from './updateManifest';

const requireFromHere = createRequire(__filename);

interface UpdateManifestSiblingMod {
  advanceUpdateManifestWatermark: typeof UpdateManifestMod.advanceUpdateManifestWatermark;
  loadVerifiedUpdateManifest: typeof UpdateManifestMod.loadVerifiedUpdateManifest;
  requireManifestForDownload: typeof UpdateManifestMod.requireManifestForDownload;
  verifyDownloadedUpdateForVersion: typeof UpdateManifestMod.verifyDownloadedUpdateForVersion;
}

let cached: UpdateManifestSiblingMod | undefined;

/**
 * Production loads the signed-manifest verifier from sibling `update-manifest.js`
 * (out of the measured main index.js budget). Vitest uses the TypeScript bindings;
 * `process.env.VITEST` is defined away in prod esbuild so the static imports are
 * tree-shaken out of measured index.js.
 */
function loadUpdateManifestMod(): UpdateManifestSiblingMod {
  if (cached) return cached;
  // fallow-ignore-next-line test-only-branch -- mirrors existing sibling loader pattern
  if (process.env.VITEST) {
    cached = {
      advanceUpdateManifestWatermark: advanceUpdateManifestWatermarkImpl,
      loadVerifiedUpdateManifest: loadVerifiedUpdateManifestImpl,
      requireManifestForDownload: requireManifestForDownloadImpl,
      verifyDownloadedUpdateForVersion: verifyDownloadedUpdateForVersionImpl,
    };
    return cached;
  }
  cached = requireFromHere(path.join(__dirname, 'update-manifest.js')) as UpdateManifestSiblingMod;
  return cached;
}

export function loadVerifiedUpdateManifestViaSibling(
  ...args: Parameters<typeof loadVerifiedUpdateManifestImpl>
): ReturnType<typeof loadVerifiedUpdateManifestImpl> {
  return loadUpdateManifestMod().loadVerifiedUpdateManifest(...args);
}

export function advanceUpdateManifestWatermarkViaSibling(
  ...args: Parameters<typeof advanceUpdateManifestWatermarkImpl>
): ReturnType<typeof advanceUpdateManifestWatermarkImpl> {
  return loadUpdateManifestMod().advanceUpdateManifestWatermark(...args);
}

export function requireManifestForDownloadViaSibling(
  ...args: Parameters<typeof requireManifestForDownloadImpl>
): ReturnType<typeof requireManifestForDownloadImpl> {
  return loadUpdateManifestMod().requireManifestForDownload(...args);
}

export function verifyDownloadedUpdateForVersionViaSibling(
  ...args: Parameters<typeof verifyDownloadedUpdateForVersionImpl>
): ReturnType<typeof verifyDownloadedUpdateForVersionImpl> {
  return loadUpdateManifestMod().verifyDownloadedUpdateForVersion(...args);
}

/** @internal */
export function resetUpdateManifestCacheForTests(): void {
  cached = undefined;
}
