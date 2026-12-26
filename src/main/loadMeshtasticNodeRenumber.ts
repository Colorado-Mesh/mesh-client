import { createRequire } from 'node:module';
import path from 'node:path';

import type * as MeshtasticNodeRenumberMod from './meshtasticNodeRenumber';
import {
  meshtasticNodePublicKeyHexOrNull as publicKeyImpl,
  migrateMeshtasticNodeNumInDb as migrateImpl,
} from './meshtasticNodeRenumber';

const requireFromHere = createRequire(__filename);

interface Mod {
  meshtasticNodePublicKeyHexOrNull: typeof MeshtasticNodeRenumberMod.meshtasticNodePublicKeyHexOrNull;
  migrateMeshtasticNodeNumInDb: typeof MeshtasticNodeRenumberMod.migrateMeshtasticNodeNumInDb;
}

let cached: Mod | undefined;

/**
 * Production loads sibling `meshtastic-node-renumber.js` (out of measured index.js).
 * Vitest uses the TypeScript bindings; `process.env.VITEST` is defined away in prod esbuild so
 * the static imports are tree-shaken out of measured `index.js`.
 */
function loadMeshtasticNodeRenumberMod(): Mod {
  if (cached) return cached;
  // fallow-ignore-next-line test-only-branch -- Vitest uses TS bindings; production esbuild defines this away
  if (process.env.VITEST) {
    cached = {
      meshtasticNodePublicKeyHexOrNull: publicKeyImpl,
      migrateMeshtasticNodeNumInDb: migrateImpl,
    };
    return cached;
  }
  cached = requireFromHere(path.join(__dirname, 'meshtastic-node-renumber.js')) as Mod;
  return cached;
}

export const migrateMeshtasticNodeNumInDb = ((...args) =>
  loadMeshtasticNodeRenumberMod().migrateMeshtasticNodeNumInDb(...args)) as typeof migrateImpl;

export const meshtasticNodePublicKeyHexOrNull = ((...args) =>
  loadMeshtasticNodeRenumberMod().meshtasticNodePublicKeyHexOrNull(
    ...args,
  )) as typeof publicKeyImpl;
