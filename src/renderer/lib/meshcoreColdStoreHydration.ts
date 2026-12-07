/**
 * MeshCore runtime mount reload is the authoritative cold identity-store hydrate
 * (contacts + messages + hops after startup prune). App's post-prune refresh skips
 * MeshCore when the same identity bucket was already written so we do not double-fetch.
 */

let coldStoreHydratedIdentityId: string | null = null;
let inFlightIdentityId: string | null = null;
let inFlightPromise: Promise<void> | null = null;

/** Record that mount hydrate wrote identity stores for `identityId`. */
export function markMeshcoreColdStoreHydrated(identityId: string): void {
  coldStoreHydratedIdentityId = identityId;
}

/**
 * True when mount hydrate already filled the identity bucket App would refresh.
 * Requires a matching identity id so a different/empty bucket is not skipped.
 */
export function hasMeshcoreColdStoreHydrated(identityId?: string | null): boolean {
  if (!coldStoreHydratedIdentityId || identityId == null || identityId === '') return false;
  return coldStoreHydratedIdentityId === identityId;
}

/**
 * Register an in-flight cold mount hydrate so App's post-prune hydrate awaits it
 * rather than issuing a duplicate SQLite snapshot + node-map build.
 */
export function trackMeshcoreColdStoreHydration<T>(
  identityId: string | null | undefined,
  work: Promise<T>,
): Promise<T> {
  if (!identityId) return work;
  inFlightIdentityId = identityId;
  const settled = work
    .then(
      () => undefined,
      () => undefined,
    )
    .finally(() => {
      if (inFlightPromise === settled) {
        inFlightIdentityId = null;
        inFlightPromise = null;
      }
    });
  inFlightPromise = settled;
  return work;
}

/**
 * Wait for an in-flight mount hydrate targeting `identityId`, then report whether
 * that mount hydrate populated the identity bucket.
 */
export async function awaitMeshcoreColdStoreHydrationIfInFlight(
  identityId?: string | null,
): Promise<boolean> {
  if (identityId == null || identityId === '') return false;
  if (inFlightIdentityId === identityId && inFlightPromise) {
    await inFlightPromise;
  }
  return hasMeshcoreColdStoreHydrated(identityId);
}

/** @internal Test helper. */
export function resetMeshcoreColdStoreHydratedForTests(): void {
  coldStoreHydratedIdentityId = null;
  inFlightIdentityId = null;
  inFlightPromise = null;
}
