import {
  computeMeshcoreTracePrimeAggregateTimeoutMs,
  computeMeshcoreTracePrimeWaitMs,
  MESHCORE_SEND_FLOOD_ADVERT_TIMEOUT_MS,
  MESHCORE_TRACE_PRIME_CONTACT_REFRESH_MS,
  MESHCORE_TRACE_PRIME_MAX_ROUNDS,
  meshcoreContactRawFromDevice,
  waitForMeshcorePath129ForNode,
} from '@/renderer/hooks/meshcore/meshcoreHookPreamble';
import { meshcoreRadioContactRoute } from '@/shared/meshcorePathHash';
import { withTimeout } from '@/shared/withTimeout';

import { errLikeToLogString } from './errLikeToLogString';
import type { MeshCoreContactRaw } from './meshcore/meshcoreHookTypes';
import {
  type MeshcoreRadioContactPathSnapshot,
  meshcoreSnapshotContactPathFromContacts,
} from './meshcoreRadioContactPath';
import {
  meshcoreIsUsableTraceStoredPath,
  type MeshcoreTracePrimeStrategy,
} from './meshcoreRepeaterTracePath';

export type { MeshcoreTracePrimeStrategy };

export interface MeshcoreTraceRoutePrimeConn {
  getContacts(): Promise<MeshCoreContactRaw[]>;
  sendFloodAdvert(): Promise<void>;
  on(event: string | number, cb: (...args: unknown[]) => void): void;
  off(event: string | number, cb: (...args: unknown[]) => void): void;
}

export interface MeshcoreTraceRoutePrimeMetrics {
  strategy: MeshcoreTracePrimeStrategy;
  rounds: number;
  path129Received: boolean;
  floodAdvertsSent: number;
  postPathLen: number;
  usableAfterPrime: boolean;
}

export interface MeshcoreTraceRoutePrimeResult {
  path: Uint8Array | undefined;
  radioContactPathLen: number | null;
  metrics?: MeshcoreTraceRoutePrimeMetrics;
}

function isUsablePrimedPath(
  path: Uint8Array | undefined,
  hopsAway: number | null | undefined,
  pubKey: Uint8Array,
  hashSizeBytes: 1 | 2 | 3 = 1,
  radioContactPathLen: number | null = null,
): boolean {
  if (path == null) return false;
  // A route the radio learned meanwhile brings its own hop count and hash size.
  const learned = meshcoreRadioContactRoute(radioContactPathLen);
  if (learned && learned.hopCount >= 1) {
    return meshcoreIsUsableTraceStoredPath(path, learned.hopCount, pubKey, learned.hashSizeBytes);
  }
  return meshcoreIsUsableTraceStoredPath(path, hopsAway, pubKey, hashSizeBytes);
}

async function refreshPathAfterPrimeRound(
  conn: MeshcoreTraceRoutePrimeConn,
  nodeId: number,
  existingPath: Uint8Array | undefined,
  outPathMapRef: Map<number, Uint8Array>,
  isAborted?: () => boolean,
): Promise<MeshcoreRadioContactPathSnapshot> {
  if (isAborted?.()) {
    const fromMap = outPathMapRef.get(nodeId);
    return {
      path: fromMap ?? existingPath,
      radioContactPathLen: null,
      radioContactFound: fromMap != null,
    };
  }
  try {
    const contactsRaw = await withTimeout(
      conn.getContacts(),
      MESHCORE_TRACE_PRIME_CONTACT_REFRESH_MS,
      'meshcoreTracePrimeGetContacts',
    );
    if (isAborted?.()) {
      const fromMap = outPathMapRef.get(nodeId);
      return {
        path: fromMap ?? existingPath,
        radioContactPathLen: null,
        radioContactFound: fromMap != null,
      };
    }
    const contacts = contactsRaw.map(meshcoreContactRawFromDevice);
    const snap = meshcoreSnapshotContactPathFromContacts(nodeId, contacts, existingPath);
    if (snap.path && snap.path.length > 0) {
      outPathMapRef.set(nodeId, snap.path);
    }
    return snap;
  } catch (e: unknown) {
    console.warn(
      'mcL0943 [meshcoreTraceRoutePrime] post-prime getContacts failed ' + errLikeToLogString(e),
    );
    const fromMap = outPathMapRef.get(nodeId);
    return {
      path: fromMap ?? existingPath,
      radioContactPathLen: null,
      radioContactFound: fromMap != null,
    };
  }
}

async function primeMeshcoreTraceRouteInner(opts: {
  conn: MeshcoreTraceRoutePrimeConn;
  nodeId: number;
  pubKey: Uint8Array;
  hopsAway?: number | null;
  outPathMapRef: Map<number, Uint8Array>;
  existingPath?: Uint8Array;
  maxRounds?: number;
  strategy?: MeshcoreTracePrimeStrategy;
  isAborted?: () => boolean;
  hashSizeBytes?: 1 | 2 | 3;
}): Promise<MeshcoreTraceRoutePrimeResult> {
  const strategy = opts.strategy ?? 'passive';
  const hashSizeBytes = opts.hashSizeBytes ?? 1;
  if (strategy === 'none') {
    return {
      path: opts.existingPath,
      radioContactPathLen: null,
      metrics: {
        strategy,
        rounds: 0,
        path129Received: false,
        floodAdvertsSent: 0,
        postPathLen: opts.existingPath?.length ?? 0,
        usableAfterPrime: isUsablePrimedPath(
          opts.existingPath,
          opts.hopsAway,
          opts.pubKey,
          hashSizeBytes,
        ),
      },
    };
  }

  const maxRounds = strategy === 'flood' ? (opts.maxRounds ?? MESHCORE_TRACE_PRIME_MAX_ROUNDS) : 1;
  const waitMs = computeMeshcoreTracePrimeWaitMs(opts.hopsAway);
  let routeStoredPath = opts.existingPath;
  let radioContactPathLen: number | null = null;
  let path129Received = false;
  let floodAdvertsSent = 0;
  let roundsRun = 0;

  for (let round = 0; round < maxRounds; round++) {
    if (opts.isAborted?.()) break;
    roundsRun = round + 1;
    const path129Handle = waitForMeshcorePath129ForNode(opts.conn, opts.nodeId, waitMs);
    try {
      if (strategy === 'passive') {
        const preSnap = await refreshPathAfterPrimeRound(
          opts.conn,
          opts.nodeId,
          routeStoredPath,
          opts.outPathMapRef,
          opts.isAborted,
        );
        if (opts.isAborted?.()) break;
        if (preSnap.radioContactPathLen != null) {
          radioContactPathLen = preSnap.radioContactPathLen;
        }
        if (preSnap.path && preSnap.path.length > 0) {
          routeStoredPath = preSnap.path;
        }
        if (
          isUsablePrimedPath(
            routeStoredPath,
            opts.hopsAway,
            opts.pubKey,
            hashSizeBytes,
            radioContactPathLen,
          )
        ) {
          break;
        }
      }
      if (strategy === 'flood') {
        try {
          await withTimeout(
            opts.conn.sendFloodAdvert(),
            MESHCORE_SEND_FLOOD_ADVERT_TIMEOUT_MS,
            'meshcoreTraceRoutePrimeFloodAdvert',
          );
          floodAdvertsSent += 1;
        } catch (e: unknown) {
          console.warn(
            'mcL0944 [meshcoreTraceRoutePrime] sendFloodAdvert failed ' + errLikeToLogString(e),
          );
        }
      }
      if (opts.isAborted?.()) break;
      const got129 = await path129Handle.promise;
      if (opts.isAborted?.()) break;
      if (got129) path129Received = true;

      const snap = await refreshPathAfterPrimeRound(
        opts.conn,
        opts.nodeId,
        routeStoredPath,
        opts.outPathMapRef,
        opts.isAborted,
      );
      if (opts.isAborted?.()) break;
      if (snap.radioContactPathLen != null) {
        radioContactPathLen = snap.radioContactPathLen;
      }
      if (snap.path && snap.path.length > 0) {
        routeStoredPath = snap.path;
      }

      const fromMap = opts.outPathMapRef.get(opts.nodeId);
      if (
        fromMap &&
        fromMap.length > 0 &&
        (!routeStoredPath || fromMap.length > routeStoredPath.length)
      ) {
        routeStoredPath = fromMap;
      }

      if (
        isUsablePrimedPath(
          routeStoredPath,
          opts.hopsAway,
          opts.pubKey,
          hashSizeBytes,
          radioContactPathLen,
        )
      ) {
        break;
      }

      if (strategy === 'passive') {
        break;
      }
    } finally {
      path129Handle.cancel();
    }
  }

  const usableAfterPrime = isUsablePrimedPath(
    routeStoredPath,
    opts.hopsAway,
    opts.pubKey,
    hashSizeBytes,
    radioContactPathLen,
  );
  return {
    path: routeStoredPath,
    radioContactPathLen,
    metrics: {
      strategy,
      rounds: roundsRun,
      path129Received,
      floodAdvertsSent,
      postPathLen: routeStoredPath?.length ?? 0,
      usableAfterPrime,
    },
  };
}

/**
 * PathUpdated wait (+ optional flood advert) before trace/ping.
 *
 * Failure point: PathUpdated never arrives — caller may fast-fail or proceed with short path.
 * Fallback: path history in caller; room login may run active trace after this helper.
 */
export async function primeMeshcoreTraceRoute(opts: {
  conn: MeshcoreTraceRoutePrimeConn;
  nodeId: number;
  pubKey: Uint8Array;
  hopsAway?: number | null;
  outPathMapRef: Map<number, Uint8Array>;
  existingPath?: Uint8Array;
  maxRounds?: number;
  strategy?: MeshcoreTracePrimeStrategy;
  isAborted?: () => boolean;
  hashSizeBytes?: 1 | 2 | 3;
}): Promise<MeshcoreTraceRoutePrimeResult> {
  const strategy = opts.strategy ?? 'passive';
  if (strategy === 'none') {
    return primeMeshcoreTraceRouteInner({ ...opts, strategy });
  }
  const maxRounds = strategy === 'flood' ? (opts.maxRounds ?? MESHCORE_TRACE_PRIME_MAX_ROUNDS) : 1;
  const aggregateMs = computeMeshcoreTracePrimeAggregateTimeoutMs(
    opts.hopsAway,
    maxRounds,
    strategy,
  );
  const partialMetrics: MeshcoreTraceRoutePrimeMetrics = {
    strategy,
    rounds: 0,
    path129Received: false,
    floodAdvertsSent: 0,
    postPathLen: opts.existingPath?.length ?? 0,
    usableAfterPrime: false,
  };
  let aggregateTimedOut = false;
  const isAborted = (): boolean => aggregateTimedOut || (opts.isAborted?.() ?? false);
  try {
    return await withTimeout(
      primeMeshcoreTraceRouteInner({
        ...opts,
        strategy,
        maxRounds,
        isAborted,
      }).then((result) => {
        if (result.metrics) Object.assign(partialMetrics, result.metrics);
        return result;
      }),
      aggregateMs,
      'meshcoreTraceRoutePrimeAggregate',
    );
  } catch (e: unknown) {
    aggregateTimedOut = true;

    console.debug('[meshcoreTraceRoutePrime] aggregate timeout ' + errLikeToLogString(e));
    const fromMap = opts.outPathMapRef.get(opts.nodeId);
    return {
      path: fromMap ?? opts.existingPath,
      radioContactPathLen: null,
      metrics: {
        ...partialMetrics,
        postPathLen: (fromMap ?? opts.existingPath)?.length ?? 0,
        usableAfterPrime: isUsablePrimedPath(
          fromMap ?? opts.existingPath,
          opts.hopsAway,
          opts.pubKey,
          opts.hashSizeBytes ?? 1,
        ),
      },
    };
  }
}

/** Passive route priming with optional flood fallback when the first round fails. */
export async function primeMeshcoreTraceRouteWithFallback(opts: {
  conn: MeshcoreTraceRoutePrimeConn;
  nodeId: number;
  pubKey: Uint8Array;
  hopsAway?: number | null;
  outPathMapRef: Map<number, Uint8Array>;
  existingPath?: Uint8Array;
  initialStrategy: MeshcoreTracePrimeStrategy;
  floodWhen?: (
    metrics: MeshcoreTraceRoutePrimeMetrics | undefined,
    hopsAway: number | null | undefined,
  ) => boolean;
  isAborted?: () => boolean;
  hashSizeBytes?: 1 | 2 | 3;
}): Promise<MeshcoreTraceRoutePrimeResult> {
  if (opts.isAborted?.()) {
    return { path: opts.existingPath, radioContactPathLen: null };
  }
  const primed = await primeMeshcoreTraceRoute({
    conn: opts.conn,
    nodeId: opts.nodeId,
    pubKey: opts.pubKey,
    hopsAway: opts.hopsAway,
    outPathMapRef: opts.outPathMapRef,
    existingPath: opts.existingPath,
    strategy: opts.initialStrategy,
    isAborted: opts.isAborted,
    hashSizeBytes: opts.hashSizeBytes,
  });
  if (opts.isAborted?.()) return primed;
  const runFlood = opts.floodWhen?.(primed.metrics, opts.hopsAway) ?? false;
  if (!runFlood || opts.isAborted?.()) return primed;
  const flooded = await primeMeshcoreTraceRoute({
    conn: opts.conn,
    nodeId: opts.nodeId,
    pubKey: opts.pubKey,
    hopsAway: opts.hopsAway,
    outPathMapRef: opts.outPathMapRef,
    existingPath: primed.path ?? opts.existingPath,
    strategy: 'flood',
    isAborted: opts.isAborted,
    hashSizeBytes: opts.hashSizeBytes,
  });
  return flooded;
}

/** Flood escalation when passive ping priming did not receive PathUpdated (129). */
export function meshcoreTracePrimeFloodWhenForPing(
  metrics: MeshcoreTraceRoutePrimeMetrics | undefined,
  hopsAway: number | null | undefined,
  canSynthesizePath: boolean,
  primeStrategy: MeshcoreTracePrimeStrategy = 'passive',
): boolean {
  if (primeStrategy !== 'passive' || metrics?.usableAfterPrime) return false;
  const h = hopsAway ?? 0;
  if (h >= 2) return !canSynthesizePath;
  if (h === 1) return metrics?.path129Received === false;
  return false;
}

/** Flood escalation when room login passive priming did not yield a usable path. */
export function meshcoreTracePrimeFloodWhenForRoomLogin(
  metrics: MeshcoreTraceRoutePrimeMetrics | undefined,
  hopsAway: number | null | undefined,
): boolean {
  return metrics?.usableAfterPrime === false && (hopsAway ?? 0) >= 2;
}
