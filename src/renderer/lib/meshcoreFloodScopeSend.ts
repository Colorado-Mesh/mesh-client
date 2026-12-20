/**
 * Temporarily apply a MeshCore flood-scope override around a single send,
 * always restoring the persisted radio-wide scope afterward.
 *
 * While an override is active, concurrent MeshCore TX should wait on
 * {@link withMeshcoreFloodScopeMutex} so they do not inherit the temporary scope.
 */

import { meshcoreCompanionRepeaterRfBusy } from './meshcoreRepeaterRpcInFlight';

export type FloodScopeApplier = (hashtag: string) => Promise<void>;

let floodScopeOverrideMutex: Promise<void> = Promise.resolve();
let floodScopeOverrideActiveCount = 0;
/**
 * A failed restore leaves the radio at the ephemeral scope. Remember the persisted hashtag
 * per applier and refuse later sends until restoring it succeeds, so later traffic cannot
 * inherit the earlier override.
 */
const pendingScopeRestores = new Set<FloodScopeApplier>();

/**
 * True while an ephemeral flood-scope override is actually applied on the radio.
 * A pending restore does not block automatic receive drains; wrapped sends still retry the
 * restore (using the current persisted scope) before transmitting.
 */
export function isMeshcoreFloodScopeOverrideActive(): boolean {
  return floodScopeOverrideActiveCount > 0;
}

/** True when a failed restore still needs to be reconciled before the radio is known clean. */
export function hasPendingMeshcoreFloodScopeRestore(): boolean {
  return pendingScopeRestores.size > 0;
}

/** A successful saved-scope apply or reconnect scope reapply resolves any deferred restores. */
export function clearPendingMeshcoreFloodScopeRestores(): void {
  pendingScopeRestores.clear();
}

/** @internal Vitest only */
export function resetMeshcoreFloodScopeOverrideForTests(): void {
  floodScopeOverrideMutex = Promise.resolve();
  floodScopeOverrideActiveCount = 0;
  pendingScopeRestores.clear();
}

/**
 * Serialize work that must not run while a flood-scope override is in effect
 * (and serialize against other override-aware sends).
 */
async function withMeshcoreFloodScopeMutex<T>(fn: () => Promise<T>): Promise<T> {
  const prev = floodScopeOverrideMutex;
  let release!: () => void;
  floodScopeOverrideMutex = new Promise<void>((resolve) => {
    release = resolve;
  });
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

async function restorePendingScope(
  apply: FloodScopeApplier,
  restoreHashtag: string,
): Promise<void> {
  if (!pendingScopeRestores.has(apply)) return;
  await apply(restoreHashtag);
  pendingScopeRestores.delete(apply);
}

/**
 * Retry a previously failed restore before sending, using the caller's current persisted scope
 * so a newer saved selection is never overwritten by a stale cached target. Throws (without
 * calling `send`) if the radio still cannot be returned to its persisted scope.
 */
async function ensureFloodScopeRestored(
  apply: FloodScopeApplier,
  restoreHashtag: string,
): Promise<void> {
  try {
    await restorePendingScope(apply, restoreHashtag);
  } catch (restoreErr) {
    console.warn(
      'mcL0906 [meshcoreFloodScopeSend] failed to restore flood scope before next send:',
      restoreErr,
    );
    throw restoreErr;
  }
}

/**
 * Run `send` with an optional ephemeral flood-scope override.
 * Restores `restoreHashtag` in `finally` even when send rejects.
 *
 * Failure point: radio-wide scope apply while other RF is mid-flight.
 * Fallback: refuse override when companion RF admin/trace is busy. If restoring the
 * persisted scope fails, the next send retries the restore before sending anything.
 */
export async function withMeshcoreFloodScopeOverride(
  apply: FloodScopeApplier,
  restoreHashtag: string,
  overrideHashtag: string | undefined,
  send: () => Promise<void>,
): Promise<void> {
  // `undefined` = no override; empty string = temporarily clear flood scope.
  if (overrideHashtag === undefined) {
    await withMeshcoreFloodScopeMutex(async () => {
      await ensureFloodScopeRestored(apply, restoreHashtag);
      await send();
    });
    return;
  }

  if (meshcoreCompanionRepeaterRfBusy()) {
    throw new Error('meshcore.errors.floodScopeBusy');
  }

  await withMeshcoreFloodScopeMutex(async () => {
    await ensureFloodScopeRestored(apply, restoreHashtag);
    floodScopeOverrideActiveCount += 1;
    try {
      await apply(overrideHashtag);
      try {
        await send();
      } finally {
        try {
          await apply(restoreHashtag);
          pendingScopeRestores.delete(apply);
        } catch (restoreErr) {
          pendingScopeRestores.add(apply);
          console.warn(
            'mcL0906 [meshcoreFloodScopeSend] failed to restore flood scope after send:',
            restoreErr,
          );
        }
      }
    } finally {
      floodScopeOverrideActiveCount -= 1;
    }
  });
}
