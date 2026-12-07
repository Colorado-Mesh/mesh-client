import { afterEach, describe, expect, it } from 'vitest';

import {
  awaitMeshcoreColdStoreHydrationIfInFlight,
  hasMeshcoreColdStoreHydrated,
  markMeshcoreColdStoreHydrated,
  resetMeshcoreColdStoreHydratedForTests,
  trackMeshcoreColdStoreHydration,
} from './meshcoreColdStoreHydration';

describe('meshcoreColdStoreHydration', () => {
  afterEach(() => {
    resetMeshcoreColdStoreHydratedForTests();
  });

  it('starts false and flips after mark for the same identity', () => {
    expect(hasMeshcoreColdStoreHydrated('id-mc')).toBe(false);
    markMeshcoreColdStoreHydrated('id-mc');
    expect(hasMeshcoreColdStoreHydrated('id-mc')).toBe(true);
  });

  it('does not match a different or empty identity', () => {
    markMeshcoreColdStoreHydrated('id-mc');
    expect(hasMeshcoreColdStoreHydrated('id-other')).toBe(false);
    expect(hasMeshcoreColdStoreHydrated(null)).toBe(false);
    expect(hasMeshcoreColdStoreHydrated('')).toBe(false);
    expect(hasMeshcoreColdStoreHydrated()).toBe(false);
  });

  it('awaits in-flight mount hydrate and reports true when it marks the bucket', async () => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const tracked = trackMeshcoreColdStoreHydration(
      'id-mc',
      gate.then(() => {
        markMeshcoreColdStoreHydrated('id-mc');
      }),
    );

    let resolved: boolean | null = null;
    const waiter = awaitMeshcoreColdStoreHydrationIfInFlight('id-mc').then((v) => {
      resolved = v;
      return v;
    });
    await Promise.resolve();
    expect(resolved).toBeNull();

    finish();
    await tracked;
    await expect(waiter).resolves.toBe(true);
  });

  it('reports false when in-flight mount hydrate rejects without marking', async () => {
    const failing = trackMeshcoreColdStoreHydration('id-mc', Promise.reject(new Error('boom')));
    await expect(awaitMeshcoreColdStoreHydrationIfInFlight('id-mc')).resolves.toBe(false);
    await expect(failing).rejects.toThrow('boom');
  });
});
