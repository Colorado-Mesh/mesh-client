// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import { detectCuSpike, resetCuSpikeCooldown } from '../diagnostics/RFDiagnosticEngine';
import {
  clearMeshcoreRepeaterRouteEscalationStateForTests,
  seedMeshcoreRepeaterRouteEscalationForTests,
} from '../meshcoreRepeaterRouteEscalation';
import {
  rememberMeshcoreLiveAdvertName,
  resetMeshcoreLiveAdvertNames,
} from './meshcoreLiveContactPersist';
import {
  clearMeshcorePubKeyRegistry,
  getMeshcorePubKey,
  registerMeshcorePubKey,
} from './meshcorePubKeyRegistry';
import {
  resetMeshcoreRfThrottleCaches,
  seedMeshcoreRfThrottleCachesForTests,
} from './meshcoreRfRxRuntime';
import {
  forgetMeshcoreNodeSessionCaches,
  meshcoreSessionCacheSizes,
  resetMeshcoreSessionCaches,
} from './meshcoreSessionCaches';

const NODE = 0x1234;
const CU_STATS = { average: 10, sampleCount: 20, spanMs: 60 * 60 * 1000 };

describe('meshcoreSessionCaches', () => {
  beforeEach(() => {
    resetMeshcoreLiveAdvertNames();
    resetMeshcoreRfThrottleCaches();
    clearMeshcorePubKeyRegistry();
    resetCuSpikeCooldown();
    clearMeshcoreRepeaterRouteEscalationStateForTests();
  });

  it('forgets every per-node cache for one node', () => {
    rememberMeshcoreLiveAdvertName(NODE, 'Alice');
    seedMeshcoreRfThrottleCachesForTests(NODE);
    registerMeshcorePubKey(NODE, new Uint8Array(32).fill(3));
    detectCuSpike(50, CU_STATS, NODE);
    seedMeshcoreRepeaterRouteEscalationForTests(NODE, 'scope');

    expect(meshcoreSessionCacheSizes()).toEqual({
      advertNames: 1,
      rfTransport: 1,
      rfHopThrottle: 1,
      cuSpike: 1,
      pubKeys: 1,
      routeEscalation: 1,
    });

    forgetMeshcoreNodeSessionCaches(NODE);

    expect(meshcoreSessionCacheSizes()).toEqual({
      advertNames: 0,
      rfTransport: 0,
      rfHopThrottle: 0,
      cuSpike: 0,
      pubKeys: 0,
      routeEscalation: 0,
    });
    expect(getMeshcorePubKey(NODE)).toBeUndefined();
  });

  it('resets the pure caches on disconnect but keeps the pubkey registry', () => {
    rememberMeshcoreLiveAdvertName(NODE, 'Alice');
    seedMeshcoreRfThrottleCachesForTests(NODE);
    registerMeshcorePubKey(NODE, new Uint8Array(32).fill(4));

    resetMeshcoreSessionCaches();

    const sizes = meshcoreSessionCacheSizes();
    expect(sizes.advertNames).toBe(0);
    expect(sizes.rfTransport).toBe(0);
    expect(sizes.rfHopThrottle).toBe(0);
    // Pubkeys have their own teardown path; cuSpike is shared with other protocols.
    expect(sizes.pubKeys).toBe(1);
    expect(getMeshcorePubKey(NODE)).toBeDefined();
  });

  it('clears only the given scope cooldown on reset', () => {
    seedMeshcoreRepeaterRouteEscalationForTests(NODE, 'scope-a');
    seedMeshcoreRepeaterRouteEscalationForTests(NODE, 'scope-b');

    resetMeshcoreSessionCaches('scope-a');

    expect(meshcoreSessionCacheSizes().routeEscalation).toBe(1);
  });

  it('forgets a node route cooldown without touching other nodes', () => {
    seedMeshcoreRepeaterRouteEscalationForTests(NODE, 'scope', 10);
    seedMeshcoreRepeaterRouteEscalationForTests(NODE + 1, 'scope', 10);

    forgetMeshcoreNodeSessionCaches(NODE);

    expect(meshcoreSessionCacheSizes().routeEscalation).toBe(1);
  });
});
