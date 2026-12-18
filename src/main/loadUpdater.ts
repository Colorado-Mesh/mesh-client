import { createRequire } from 'node:module';
import path from 'node:path';

import type * as UpdaterMod from './updater';
import {
  configureUpdaterRuntime as configureUpdaterRuntimeImpl,
  getCheckNowFromMenu as getCheckNowFromMenuImpl,
  initUpdater as initUpdaterImpl,
} from './updater';

const requireFromHere = createRequire(__filename);

interface UpdaterSiblingMod {
  configureUpdaterRuntime: typeof UpdaterMod.configureUpdaterRuntime;
  getCheckNowFromMenu: typeof UpdaterMod.getCheckNowFromMenu;
  initUpdater: typeof UpdaterMod.initUpdater;
}

let cached: UpdaterSiblingMod | undefined;

/**
 * Production loads updater state/IPC from sibling `updater.js` (out of the
 * measured main index.js budget). Vitest uses the TypeScript bindings;
 * `process.env.VITEST` is defined away in prod esbuild so the static imports are
 * tree-shaken out of measured index.js.
 */
function loadUpdaterMod(): UpdaterSiblingMod {
  if (cached) return cached;
  // fallow-ignore-next-line test-only-branch -- mirrors existing sibling loader pattern
  if (process.env.VITEST) {
    cached = {
      configureUpdaterRuntime: configureUpdaterRuntimeImpl,
      getCheckNowFromMenu: getCheckNowFromMenuImpl,
      initUpdater: initUpdaterImpl,
    };
    return cached;
  }
  cached = requireFromHere(path.join(__dirname, 'updater.js')) as UpdaterSiblingMod;
  return cached;
}

export function configureUpdaterRuntime(
  ...args: Parameters<typeof configureUpdaterRuntimeImpl>
): ReturnType<typeof configureUpdaterRuntimeImpl> {
  loadUpdaterMod().configureUpdaterRuntime(...args);
}

export function initUpdater(
  ...args: Parameters<typeof initUpdaterImpl>
): ReturnType<typeof initUpdaterImpl> {
  loadUpdaterMod().initUpdater(...args);
}

export function getCheckNowFromMenu(): ReturnType<typeof getCheckNowFromMenuImpl> {
  return loadUpdaterMod().getCheckNowFromMenu();
}

/** @internal */
export function resetUpdaterLoaderCacheForTests(): void {
  cached = undefined;
}
