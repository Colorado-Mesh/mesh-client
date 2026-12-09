import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as TimeConstantsModule from './timeConstants';

vi.mock('./timeConstants', async (importOriginal) => {
  const actual = await importOriginal<typeof TimeConstantsModule>();
  return {
    ...actual,
    MESHCORE_ROOM_SYNC_MIN_MESH_TX_SPACING_MS: 0,
  };
});

import {
  clearMeshcoreRoomLoginQueue,
  dequeueMeshcoreRoomLogin,
  enqueueMeshcoreRoomLogin,
  getMeshcoreRoomLoginQueueSnapshot,
  meshcoreIsRoomLoginQueued,
  resetMeshcoreRoomLoginQueue,
} from './meshcoreRoomLoginQueue';
import { MESHCORE_ROOM_LOGIN_ABORT_MESSAGE } from './meshcoreRoomLoginRpc';

describe('meshcoreRoomLoginQueue', () => {
  afterEach(() => {
    resetMeshcoreRoomLoginQueue();
  });

  it('runs jobs one at a time in order', async () => {
    const order: number[] = [];
    const a = enqueueMeshcoreRoomLogin(1, async () => {
      order.push(1);
      await new Promise((r) => setTimeout(r, 5));
    });
    const b = enqueueMeshcoreRoomLogin(2, () => {
      order.push(2);
      return Promise.resolve();
    });
    await Promise.all([a, b]);
    expect(order).toEqual([1, 2]);
  });

  it('tracks pending and active node ids', async () => {
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const first = enqueueMeshcoreRoomLogin(10, async () => {
      await firstGate;
    });
    const second = enqueueMeshcoreRoomLogin(20, () => Promise.resolve());

    await Promise.resolve();
    expect(meshcoreIsRoomLoginQueued(10)).toBe(true);
    expect(meshcoreIsRoomLoginQueued(20)).toBe(true);
    expect(getMeshcoreRoomLoginQueueSnapshot().activeNodeId).toBe(10);
    expect(getMeshcoreRoomLoginQueueSnapshot().pendingNodeIds).toContain(20);

    releaseFirst?.();
    await Promise.all([first, second]);
    expect(meshcoreIsRoomLoginQueued(10)).toBe(false);
    expect(meshcoreIsRoomLoginQueued(20)).toBe(false);
  });

  it('dequeue skips a pending job with abort error', async () => {
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const first = enqueueMeshcoreRoomLogin(1, async () => {
      await firstGate;
    });
    const second = enqueueMeshcoreRoomLogin(2, async () => {});
    dequeueMeshcoreRoomLogin(2);

    releaseFirst?.();
    await expect(first).resolves.toBeUndefined();
    await expect(second).rejects.toMatchObject({
      message: MESHCORE_ROOM_LOGIN_ABORT_MESSAGE,
      name: 'AbortError',
    });
  });

  it('new enqueue after cancel of active login is not sticky-skipped', async () => {
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const first = enqueueMeshcoreRoomLogin(42, async () => {
      await firstGate;
    });
    await Promise.resolve();
    expect(getMeshcoreRoomLoginQueueSnapshot().activeNodeId).toBe(42);

    // Cancel while active: abort path marks skipped even though the job already started.
    dequeueMeshcoreRoomLogin(42);
    releaseFirst?.();
    await expect(first).resolves.toBeUndefined();

    const ran = vi.fn(() => Promise.resolve());
    const third = enqueueMeshcoreRoomLogin(42, ran);
    await expect(third).resolves.toBeUndefined();
    expect(ran).toHaveBeenCalledTimes(1);
  });

  it('cancel of a pending job does not revive it when the same node is re-enqueued', async () => {
    let releaseFirst: (() => void) | undefined;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const first = enqueueMeshcoreRoomLogin(1, async () => {
      await firstGate;
    });
    const ranCancelled = vi.fn(() => Promise.resolve());
    const cancelled = enqueueMeshcoreRoomLogin(2, ranCancelled);
    dequeueMeshcoreRoomLogin(2);
    const ranReplacement = vi.fn(() => Promise.resolve());
    const replacement = enqueueMeshcoreRoomLogin(2, ranReplacement);

    releaseFirst?.();
    await expect(first).resolves.toBeUndefined();
    await expect(cancelled).rejects.toMatchObject({
      message: MESHCORE_ROOM_LOGIN_ABORT_MESSAGE,
      name: 'AbortError',
    });
    await expect(replacement).resolves.toBeUndefined();
    expect(ranCancelled).not.toHaveBeenCalled();
    expect(ranReplacement).toHaveBeenCalledTimes(1);
  });

  it('LORA-10: resetMeshcoreRoomLoginQueue keeps generation monotonic so pre-reset jobs never revive on re-enqueue', async () => {
    let releaseBlocker: (() => void) | undefined;
    const blockerGate = new Promise<void>((resolve) => {
      releaseBlocker = resolve;
    });
    const blocker = enqueueMeshcoreRoomLogin(1, async () => {
      await blockerGate;
    });
    const ranOldA = vi.fn(() => Promise.resolve());
    const oldA = enqueueMeshcoreRoomLogin(2, ranOldA);
    await Promise.resolve();

    // Disconnect resets queue; reconnect immediately enqueues Room A again.
    resetMeshcoreRoomLoginQueue();
    let releaseNewA: (() => void) | undefined;
    const newAGate = new Promise<void>((resolve) => {
      releaseNewA = resolve;
    });
    const ranNewA = vi.fn(async () => {
      await newAGate;
    });
    const newA = enqueueMeshcoreRoomLogin(2, ranNewA);
    await Promise.resolve();
    expect(getMeshcoreRoomLoginQueueSnapshot().activeNodeId).toBe(2);

    // Pre-reset blocker finishes: oldA must abort without executing or clearing newA's activeNodeId.
    releaseBlocker?.();
    await expect(blocker).resolves.toBeUndefined();
    await expect(oldA).rejects.toMatchObject({
      message: MESHCORE_ROOM_LOGIN_ABORT_MESSAGE,
      name: 'AbortError',
    });
    expect(ranOldA).not.toHaveBeenCalled();
    expect(getMeshcoreRoomLoginQueueSnapshot().activeNodeId).toBe(2);

    releaseNewA?.();
    await expect(newA).resolves.toBeUndefined();
    expect(ranNewA).toHaveBeenCalledTimes(1);
    expect(getMeshcoreRoomLoginQueueSnapshot().activeNodeId).toBeNull();
  });

  it('LORA-10: duplicate enqueue (B -> A1 -> C -> A2) keeps A2 in pendingNodeIds so Cancel All skips A2', async () => {
    let releaseB: (() => void) | undefined;
    const gateB = new Promise<void>((resolve) => {
      releaseB = resolve;
    });
    let releaseC: (() => void) | undefined;
    const gateC = new Promise<void>((resolve) => {
      releaseC = resolve;
    });
    const jobB = enqueueMeshcoreRoomLogin(1, async () => {
      await gateB;
    });
    const ranA1 = vi.fn(() => Promise.resolve());
    const jobA1 = enqueueMeshcoreRoomLogin(2, ranA1);
    const jobC = enqueueMeshcoreRoomLogin(3, async () => {
      await gateC;
    });
    const ranA2 = vi.fn(() => Promise.resolve());
    const jobA2 = enqueueMeshcoreRoomLogin(2, ranA2);

    releaseB?.();
    await expect(jobB).resolves.toBeUndefined();
    // A1 is superseded and rejects; C starts running. A2 must remain tracked in pendingNodeIds!
    await expect(jobA1).rejects.toMatchObject({ name: 'AbortError' });
    expect(ranA1).not.toHaveBeenCalled();
    expect(meshcoreIsRoomLoginQueued(2)).toBe(true);
    expect(getMeshcoreRoomLoginQueueSnapshot().pendingNodeIds).toContain(2);

    // Cancel All while C is active must cancel A2.
    clearMeshcoreRoomLoginQueue();
    expect(meshcoreIsRoomLoginQueued(2)).toBe(false);

    releaseC?.();
    await expect(jobC).resolves.toBeUndefined();
    await expect(jobA2).rejects.toMatchObject({ name: 'AbortError' });
    expect(ranA2).not.toHaveBeenCalled();
  });
});
