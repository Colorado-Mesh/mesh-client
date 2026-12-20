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
const pendingScopeRestores = new Map<FloodScopeApplier, string>();

/** True while any ephemeral flood-scope override is applied on the radio. */
export function isMeshcoreFloodScopeOverrideActive(): boolean {
  return floodScopeOverrideActiveCount > 0 || pendingScopeRestores.size > 0;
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

async function restorePendingScope(apply: FloodScopeApplier): Promise<void> {
  if (!pendingScopeRestores.has(apply)) return;
  const hashtag = pendingScopeRestores.get(apply)!;
  await apply(hashtag);
  pendingScopeRestores.delete(apply);
}

/**
 * Retry a previously failed restore before sending. Throws (without calling `send`) if the
 * radio still cannot be returned to its persisted scope.
 */
async function ensureFloodScopeRestored(apply: FloodScopeApplier): Promise<void> {
  try {
    await restorePendingScope(apply);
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
      await ensureFloodScopeRestored(apply);
      await send();
    });
    return;
  }

  if (meshcoreCompanionRepeaterRfBusy()) {
    throw new Error('meshcore.errors.floodScopeBusy');
  }

  await withMeshcoreFloodScopeMutex(async () => {
    await ensureFloodScopeRestored(apply);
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
          pendingScopeRestores.set(apply, restoreHashtag);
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
