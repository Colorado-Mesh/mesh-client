import { createRequire } from 'node:module';
import path from 'node:path';

import type * as FetchLinkPreviewMod from './fetchLinkPreview';
import { fetchLinkPreview as fetchLinkPreviewImpl } from './fetchLinkPreview';

const requireFromHere = createRequire(__filename);

interface Mod {
  fetchLinkPreview: typeof FetchLinkPreviewMod.fetchLinkPreview;
}

let cached: Mod | undefined;

/**
 * Production loads sibling `fetch-link-preview.js` (out of measured main `index.js` budget).
 * Vitest uses the TypeScript bindings; `process.env.VITEST` is defined away in prod esbuild so
 * the static imports are tree-shaken out of measured `index.js`.
 */
function loadFetchLinkPreviewMod(): Mod {
  if (cached) return cached;
  if (process.env.VITEST) {
    cached = { fetchLinkPreview: fetchLinkPreviewImpl };
    return cached;
  }
  cached = requireFromHere(path.join(__dirname, 'fetch-link-preview.js')) as Mod;
  return cached;
}

/** @internal */
export function resetFetchLinkPreviewCacheForTests(): void {
  cached = undefined;
}

export function fetchLinkPreview(
  urlString: Parameters<typeof fetchLinkPreviewImpl>[0],
): ReturnType<typeof fetchLinkPreviewImpl> {
  return loadFetchLinkPreviewMod().fetchLinkPreview(urlString);
}
