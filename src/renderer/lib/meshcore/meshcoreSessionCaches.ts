/**
 * Renderer-session caches keyed by MeshCore node id.
 *
 * These exist to avoid redundant IPC/DB work, but nothing removed entries for nodes that were
 * heard once and never again. Bound them with the shared LRU ceiling, forget entries when a
 * contact is deleted, and reset the pure caches at session boundaries.
 */
import { cuSpikeCooldownSize, forgetCuSpikeCooldown } from '../diagnostics/RFDiagnosticEngine';
import {
  clearMeshcoreRepeaterRouteEscalationForScope,
  forgetMeshcoreRepeaterRouteEscalationForNode,
  meshcoreRepeaterRouteEscalationSize,
} from '../meshcoreRepeaterRouteEscalation';
import {
  forgetMeshcoreLiveAdvertName,
  meshcoreLiveAdvertNameCacheSize,
  resetMeshcoreLiveAdvertNames,
} from './meshcoreLiveContactPersist';
import { forgetMeshcorePubKey, meshcorePubKeyRegistrySize } from './meshcorePubKeyRegistry';
import {
  forgetMeshcoreRfThrottleCaches,
  meshcoreRfThrottleCacheSizes,
  resetMeshcoreRfThrottleCaches,
} from './meshcoreRfRxRuntime';

export interface MeshcoreSessionCacheSizes {
  advertNames: number;
  rfTransport: number;
  rfHopThrottle: number;
  cuSpike: number;
  pubKeys: number;
  routeEscalation: number;
}

/** Drop every per-node entry for a deleted contact. */
export function forgetMeshcoreNodeSessionCaches(nodeId: number): void {
  forgetMeshcoreLiveAdvertName(nodeId);
  forgetMeshcoreRfThrottleCaches(nodeId);
  forgetMeshcorePubKey(nodeId);
  forgetCuSpikeCooldown(nodeId);
  forgetMeshcoreRepeaterRouteEscalationForNode(nodeId);
}

/**
 * Reset the pure per-session caches on disconnect / identity switch.
 * The pubkey registry has its own teardown, and `cuSpikeLastFired` is shared with other protocols,
 * so neither is cleared here.
 */
export function resetMeshcoreSessionCaches(scope?: string | null): void {
  resetMeshcoreLiveAdvertNames();
  resetMeshcoreRfThrottleCaches();
  if (scope) clearMeshcoreRepeaterRouteEscalationForScope(scope);
}

export function meshcoreSessionCacheSizes(): MeshcoreSessionCacheSizes {
  const rf = meshcoreRfThrottleCacheSizes();
  return {
    advertNames: meshcoreLiveAdvertNameCacheSize(),
    rfTransport: rf.transport,
    rfHopThrottle: rf.hopThrottle,
    cuSpike: cuSpikeCooldownSize(),
    pubKeys: meshcorePubKeyRegistrySize(),
    routeEscalation: meshcoreRepeaterRouteEscalationSize(),
  };
}
