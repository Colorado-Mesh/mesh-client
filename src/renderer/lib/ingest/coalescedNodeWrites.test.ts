/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type NodeRecord,
  removeNode,
  upsertNodeRecord,
  useNodeStore,
} from '../../stores/nodeStore';
import { getIdentityNode } from '../identityStoreReads';
import type { MeshNode } from '../types';
import {
  commitNodeFavorited,
  commitNodeRecordNow,
  discardNodeWrites,
  enqueueNodeWrite,
  flushNodeWrites,
  MAX_PENDING_NODE_WRITES,
  NODE_WRITE_COALESCE_MS,
  NODE_WRITE_FLUSH_MAX_PENDING,
  peekPendingNodeRecord,
  pendingNodeRecordMergeFields,
  resetCoalescedNodeWritesForTests,
} from './coalescedNodeWrites';

const ID_A = 'id-mesh-a';
const ID_B = 'id-mesh-b';

function record(nodeId: number, patch: Partial<NodeRecord> = {}): NodeRecord {
  return { nodeId, longName: `N${nodeId}`, snr: 1, ...patch };
}

describe('coalescedNodeWrites', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetCoalescedNodeWritesForTests();
    useNodeStore.setState({ nodes: {}, traceRoutes: {}, waypoints: {}, neighborInfo: {} });
    window.electronAPI = {
      db: {
        saveNodes: vi
          .fn()
          .mockImplementation((nodes: unknown[]) =>
            Promise.resolve({ saved: nodes.length, dropped: 0 }),
          ),
        saveNode: vi.fn().mockResolvedValue(undefined),
      },
    } as unknown as typeof window.electronAPI;
  });

  afterEach(() => {
    resetCoalescedNodeWritesForTests();
    vi.useRealTimers();
  });

  it('collapses 5 enqueues for one node into 1 store notification and 1 saveNodes call', async () => {
    let notifications = 0;
    const unsub = useNodeStore.subscribe(() => {
      notifications += 1;
    });
    for (let i = 0; i < 5; i++) {
      enqueueNodeWrite(ID_A, record(7, { snr: i }));
    }
    expect(notifications).toBe(0);
    expect(peekPendingNodeRecord(ID_A, 7)?.snr).toBe(4);
    await vi.advanceTimersByTimeAsync(NODE_WRITE_COALESCE_MS);
    await flushNodeWrites();
    unsub();
    expect(notifications).toBe(1);
    expect(window.electronAPI.db.saveNodes).toHaveBeenCalledTimes(1);
    expect(getIdentityNode(ID_A, 7)?.snr).toBe(4);
  });

  it('keeps a direct commit when a pending RF snapshot for the node flushes later', async () => {
    upsertNodeRecord(ID_A, record(9, { longName: 'Alpha' }));
    enqueueNodeWrite(ID_A, record(9, { longName: 'Alpha', snr: 5 }));
    const rfPending = peekPendingNodeRecord(ID_A, 9);
    expect(rfPending).toBeDefined();

    commitNodeRecordNow(ID_A, { ...rfPending!, longName: 'Bravo' });
    expect(peekPendingNodeRecord(ID_A, 9)?.longName).toBe('Bravo');

    await vi.advanceTimersByTimeAsync(NODE_WRITE_COALESCE_MS);
    await flushNodeWrites();
    expect(getIdentityNode(ID_A, 9)?.long_name).toBe('Bravo');
    expect(getIdentityNode(ID_A, 9)?.snr).toBe(5);
  });

  it('keeps a direct commit made while an older RF snapshot is still flushing', async () => {
    upsertNodeRecord(ID_A, record(10, { longName: 'Alpha' }));
    enqueueNodeWrite(ID_A, record(10, { longName: 'Alpha' }));
    const flushing = flushNodeWrites();
    commitNodeRecordNow(ID_A, record(10, { longName: 'Bravo' }));
    expect(peekPendingNodeRecord(ID_A, 10)?.longName).toBe('Bravo');

    await flushing;
    await vi.advanceTimersByTimeAsync(NODE_WRITE_COALESCE_MS);
    await flushNodeWrites();
    expect(getIdentityNode(ID_A, 10)?.long_name).toBe('Bravo');
  });

  it.each([
    { state: 'queued', drain: () => {} },
    { state: 'flushing', drain: () => void flushNodeWrites() },
  ])('saves a star with the packet of a $state older snapshot', async ({ drain }) => {
    upsertNodeRecord(ID_A, record(15, { favorited: false }));
    enqueueNodeWrite(ID_A, record(15, { favorited: false, snr: 5 }));
    drain();
    commitNodeFavorited(ID_A, 15, true);
    expect(getIdentityNode(ID_A, 15)).toMatchObject({ favorited: true, snr: 5 });

    await vi.advanceTimersByTimeAsync(NODE_WRITE_COALESCE_MS);
    await flushNodeWrites();
    expect(getIdentityNode(ID_A, 15)).toMatchObject({ favorited: true, snr: 5 });
    expect(vi.mocked(window.electronAPI.db.saveNodes).mock.calls).toEqual([
      [[expect.objectContaining({ node_id: 15, favorited: true, snr: 5 })]],
    ]);
  });

  it('stars without queueing when nothing is pending for the node', () => {
    upsertNodeRecord(ID_A, record(16));
    commitNodeFavorited(ID_A, 16, true);
    expect(peekPendingNodeRecord(ID_A, 16)).toBeUndefined();
    expect(getIdentityNode(ID_A, 16)?.favorited).toBe(true);
  });

  it('commits directly without queueing when nothing is pending for the node', () => {
    commitNodeRecordNow(ID_A, record(11, { longName: 'Bravo' }));
    expect(peekPendingNodeRecord(ID_A, 11)).toBeUndefined();
    expect(getIdentityNode(ID_A, 11)?.long_name).toBe('Bravo');
  });

  it('drops a queued write for a deleted node so the flush cannot recreate it', async () => {
    upsertNodeRecord(ID_A, record(12, { longName: 'Alpha' }));
    enqueueNodeWrite(ID_A, record(12, { longName: 'Alpha', snr: 5 }));
    discardNodeWrites(ID_A, 12);
    removeNode(ID_A, 12);

    await vi.advanceTimersByTimeAsync(NODE_WRITE_COALESCE_MS);
    await flushNodeWrites();
    expect(getIdentityNode(ID_A, 12)).toBeUndefined();
    expect(window.electronAPI.db.saveNodes).not.toHaveBeenCalled();
  });

  it('blocks a snapshot already drained when its node is deleted', async () => {
    upsertNodeRecord(ID_A, record(13, { longName: 'Alpha' }));
    enqueueNodeWrite(ID_A, record(13, { longName: 'Alpha' }));
    const flushing = flushNodeWrites();
    discardNodeWrites(ID_A, 13);
    removeNode(ID_A, 13);

    await flushing;
    expect(getIdentityNode(ID_A, 13)).toBeUndefined();
    expect(window.electronAPI.db.saveNodes).not.toHaveBeenCalled();
  });

  it('keeps packets received after deletion', async () => {
    discardNodeWrites(ID_A, 14);
    enqueueNodeWrite(ID_A, record(14, { longName: 'Back' }));

    await vi.advanceTimersByTimeAsync(NODE_WRITE_COALESCE_MS);
    await flushNodeWrites();
    expect(getIdentityNode(ID_A, 14)?.long_name).toBe('Back');
    expect(window.electronAPI.db.saveNodes).toHaveBeenCalledTimes(1);
  });

  it('batches 3 distinct nodes into one saveNodes invoke', async () => {
    enqueueNodeWrite(ID_A, record(1));
    enqueueNodeWrite(ID_A, record(2));
    enqueueNodeWrite(ID_A, record(3));
    await vi.advanceTimersByTimeAsync(NODE_WRITE_COALESCE_MS);
    await flushNodeWrites();
    expect(window.electronAPI.db.saveNodes).toHaveBeenCalledTimes(1);
    const arg = vi.mocked(window.electronAPI.db.saveNodes).mock.calls[0][0];
    expect(arg).toHaveLength(3);
  });

  it('flushes when pending reaches NODE_WRITE_FLUSH_MAX_PENDING', async () => {
    for (let i = 0; i < NODE_WRITE_FLUSH_MAX_PENDING; i++) {
      enqueueNodeWrite(ID_A, record(i + 1));
    }
    await flushNodeWrites();
    expect(window.electronAPI.db.saveNodes).toHaveBeenCalled();
    expect(peekPendingNodeRecord(ID_A, 1)).toBeUndefined();
  });

  it('keeps pending bounded during a sync burst via mid-burst flushes', async () => {
    // Mid-burst flushes at 500 empty the pending map; the hard cap (8000) is a
    // safety valve for pathological async overlap rather than the steady burst path.
    for (let i = 0; i < NODE_WRITE_FLUSH_MAX_PENDING * 3; i++) {
      enqueueNodeWrite(ID_A, record(i + 1));
    }
    await flushNodeWrites();
    expect(Object.keys(useNodeStore.getState().nodes[ID_A] ?? {}).length).toBe(
      NODE_WRITE_FLUSH_MAX_PENDING * 3,
    );
    expect(vi.mocked(window.electronAPI.db.saveNodes).mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(MAX_PENDING_NODE_WRITES).toBeGreaterThan(NODE_WRITE_FLUSH_MAX_PENDING);
  });

  it('flushNodeWrites is idempotent when empty', async () => {
    await flushNodeWrites();
    await flushNodeWrites();
    expect(window.electronAPI.db.saveNodes).not.toHaveBeenCalled();
  });

  it('read-through preserves both updates for the same node in one window', async () => {
    enqueueNodeWrite(ID_A, record(9, { snr: 1, hopsAway: 3, lastHeardAt: 100 }));
    const mid = getIdentityNode(ID_A, 9);
    expect(mid?.snr).toBe(1);
    expect(mid?.hops_away).toBe(3);
    enqueueNodeWrite(
      ID_A,
      record(9, {
        snr: mid!.snr,
        hopsAway: mid!.hops_away,
        lastHeardAt: 200,
        rssi: -80,
      }),
    );
    await flushNodeWrites();
    const final = getIdentityNode(ID_A, 9);
    expect(final?.snr).toBe(1);
    expect(final?.hops_away).toBe(3);
    expect(final?.rssi).toBe(-80);
    expect(final?.last_heard).toBe(200);
  });

  it('serializes dual-protocol flushes per identity', async () => {
    const order: string[] = [];
    window.electronAPI.db.saveNodes = vi.fn().mockImplementation((nodes: { node_id: number }[]) => {
      order.push(nodes[0].node_id === 1 ? 'a' : 'b');
      return Promise.resolve({ saved: nodes.length, dropped: 0 });
    });
    enqueueNodeWrite(ID_A, record(1));
    enqueueNodeWrite(ID_B, record(2));
    await flushNodeWrites();
    expect(order).toEqual(['a', 'b']);
  });

  it('keeps drained records readable until flushSnapshot applies them', async () => {
    let releaseSave!: () => void;
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    window.electronAPI.db.saveNodes = vi.fn().mockImplementation(async () => {
      await saveGate;
      return { saved: 1, dropped: 0 };
    });
    enqueueNodeWrite(ID_A, record(55, { snr: 7, longName: 'Draining' }));
    const flushPromise = flushNodeWrites();
    // Pending was swapped out, but read-through must still see the in-flight record.
    expect(peekPendingNodeRecord(ID_A, 55)?.snr).toBe(7);
    expect(getIdentityNode(ID_A, 55)?.snr).toBe(7);
    // Newer enqueue while flush is blocked must win over the drained snapshot.
    enqueueNodeWrite(ID_A, record(55, { snr: 8, longName: 'Newer' }));
    expect(peekPendingNodeRecord(ID_A, 55)?.snr).toBe(8);
    releaseSave();
    await flushPromise;
    await flushNodeWrites();
    expect(getIdentityNode(ID_A, 55)?.snr).toBe(8);
    expect(peekPendingNodeRecord(ID_A, 55)).toBeUndefined();
  });

  it('applies in-memory state even when saveNodes fails (retry queue)', async () => {
    window.electronAPI.db.saveNodes = vi.fn().mockRejectedValue(new Error('db down'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    enqueueNodeWrite(ID_A, record(44, { snr: 9 }));
    await flushNodeWrites();
    expect(getIdentityNode(ID_A, 44)?.snr).toBe(9);
    warn.mockRestore();
  });

  it('queues persistDbWrite when saveNodes reports dropped rows', async () => {
    const retrySpy = vi.spyOn(await import('../dbPersistRetry'), 'persistDbWrite');
    window.electronAPI.db.saveNodes = vi
      .fn()
      .mockResolvedValueOnce({ saved: 0, dropped: 1 })
      .mockResolvedValue({ saved: 1, dropped: 0 });
    enqueueNodeWrite(ID_A, record(90, { snr: 3 }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await flushNodeWrites();
    expect(warn).toHaveBeenCalled();
    expect(retrySpy).toHaveBeenCalled();
    warn.mockRestore();
    retrySpy.mockRestore();
  });

  it('rejects consecutive dropped-row saves through persistBatch', async () => {
    const saveNodes = vi
      .fn()
      .mockResolvedValueOnce({ saved: 0, dropped: 1 })
      .mockResolvedValueOnce({ saved: 0, dropped: 1 })
      .mockResolvedValue({ saved: 1, dropped: 0 });
    window.electronAPI.db.saveNodes = saveNodes;
    const retrySpy = vi.spyOn(await import('../dbPersistRetry'), 'persistDbWrite');
    enqueueNodeWrite(ID_A, record(91, { snr: 4 }));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await flushNodeWrites();
    expect(saveNodes).toHaveBeenCalledTimes(2);
    expect(retrySpy).toHaveBeenCalled();
    warn.mockRestore();
    retrySpy.mockRestore();
  });

  it('keeps newer direct upsert lastHeardAt when flushing an older pending coalesced snapshot', async () => {
    enqueueNodeWrite(ID_A, record(12, { lastHeardAt: 100 }));
    upsertNodeRecord(ID_A, { nodeId: 12, lastHeardAt: 500 });
    await flushNodeWrites();
    expect(getIdentityNode(ID_A, 12)?.last_heard).toBe(500);
  });

  it('pending merge inherits omitted noiseFloor but applies hopsAway/lastPositionWarning clears', () => {
    const merged = {
      nodeId: 5,
      noiseFloor: -106,
      noiseFloorObservedAt: 9_001,
      hopsAway: 2,
      lastPositionWarning: 'bad fix',
      snr: 1,
      ...pendingNodeRecordMergeFields({
        nodeId: 5,
        snr: 4,
        hopsAway: undefined,
        lastPositionWarning: undefined,
        noiseFloor: undefined,
        noiseFloorObservedAt: undefined,
      }),
    };
    expect(merged.snr).toBe(4);
    expect(merged.noiseFloor).toBe(-106);
    expect(merged.noiseFloorObservedAt).toBe(9_001);
    expect(merged.hopsAway).toBeUndefined();
    expect(merged.lastPositionWarning).toBeUndefined();
  });

  it('read-through keeps session noiseFloor and applies pending hopsAway clear', async () => {
    upsertNodeRecord(ID_A, {
      nodeId: 21,
      noiseFloor: -108,
      noiseFloorObservedAt: 7_000,
      hopsAway: 4,
      lastPositionWarning: 'stale',
    });
    enqueueNodeWrite(
      ID_A,
      record(21, {
        hopsAway: undefined,
        lastPositionWarning: undefined,
        noiseFloor: undefined,
      }),
    );
    const mid = getIdentityNode(ID_A, 21);
    expect(mid?.noise_floor).toBe(-108);
    expect(mid?.hops_away).toBeUndefined();
    expect(mid?.lastPositionWarning).toBeUndefined();
    await flushNodeWrites();
  });

  it('reconciles onFlush callbacks with the same lastHeardAt as saveNodes', async () => {
    const flushed: MeshNode[] = [];
    enqueueNodeWrite(ID_A, record(77, { lastHeardAt: 100, snr: 2 }), {
      onFlushNode: (node) => {
        flushed.push(node);
      },
    });
    upsertNodeRecord(ID_A, { nodeId: 77, lastHeardAt: 900 });
    await flushNodeWrites();
    expect(flushed).toHaveLength(1);
    expect(flushed[0]?.last_heard).toBe(900);
    const saveArg = vi.mocked(window.electronAPI.db.saveNodes).mock.calls.at(-1)?.[0];
    expect(saveArg?.[0]?.last_heard).toBe(900);
  });

  it('rebuilds retry payload from current store when saveNodes rejects', async () => {
    const saveNodes = vi
      .fn()
      .mockRejectedValueOnce(new Error('db down'))
      .mockImplementation((nodes: { last_heard: number }[]) =>
        Promise.resolve({ saved: nodes.length, dropped: 0 }),
      );
    window.electronAPI.db.saveNodes = saveNodes;
    const retrySpy = vi.spyOn(await import('../dbPersistRetry'), 'persistDbWrite');
    enqueueNodeWrite(ID_A, record(88, { lastHeardAt: 100 }));
    await flushNodeWrites();
    upsertNodeRecord(ID_A, { nodeId: 88, lastHeardAt: 800 });
    const retryWrite = retrySpy.mock.calls[0]?.[1];
    expect(retryWrite).toBeTypeOf('function');
    await retryWrite();
    const saveArg = saveNodes.mock.calls.at(-1)?.[0];
    expect(saveArg?.[0]?.last_heard).toBe(800);
  });
});
