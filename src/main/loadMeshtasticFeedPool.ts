import { createRequire } from 'node:module';
import path from 'node:path';

import type * as MeshtasticFeedPoolMod from './meshtastic-mqtt-feed-pool';

const requireFromHere = createRequire(__filename);

export type MeshtasticFeedPoolCtor = (typeof MeshtasticFeedPoolMod)['MeshtasticFeedPool'];

let cachedPool: MeshtasticFeedPoolCtor | undefined;

/**
 * Resolve the Meshtastic MQTT feed pool. Production uses sibling `meshtastic-mqtt-feed-pool.js`
 * (out of measured index.js budget). Vitest uses extensionless createRequire of the TypeScript
 * source (same pattern as `loadMeshcoreMqttPool`) so this loader holds no value import.
 */
export function loadMeshtasticFeedPoolClass(): MeshtasticFeedPoolCtor {
  if (cachedPool) return cachedPool;
  const mod = process.env.VITEST
    ? (requireFromHere('./meshtastic-mqtt-feed-pool') as typeof MeshtasticFeedPoolMod)
    : (requireFromHere(
        path.join(__dirname, 'meshtastic-mqtt-feed-pool.js'),
      ) as typeof MeshtasticFeedPoolMod);
  cachedPool = mod.MeshtasticFeedPool;
  return cachedPool;
}

/** @internal */
export function resetMeshtasticFeedPoolLoaderForTests(): void {
  cachedPool = undefined;
}
