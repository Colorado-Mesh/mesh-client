/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  enqueueMeshcoreMessageWrite,
  flushMeshcoreMessageWrites,
  MESHCORE_MESSAGE_WRITE_COALESCE_MS,
  resetCoalescedMeshcoreMessageWritesForTests,
} from './coalescedMeshcoreMessageWrites';

describe('coalescedMeshcoreMessageWrites', () => {
  const saveMeshcoreMessage = vi.fn().mockResolvedValue(undefined);
  const saveMeshcoreMessages = vi.fn().mockResolvedValue({ changes: 0 });

  beforeEach(() => {
    vi.stubEnv('VITEST', '');
    vi.useFakeTimers();
    resetCoalescedMeshcoreMessageWritesForTests();
    saveMeshcoreMessage.mockClear();
    saveMeshcoreMessages.mockClear();
    window.electronAPI = {
      db: {
        saveMeshcoreMessage,
        saveMeshcoreMessages,
      },
    } as unknown as typeof window.electronAPI;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    resetCoalescedMeshcoreMessageWritesForTests();
  });

  it('batches multiple enqueues into one saveMeshcoreMessages call', async () => {
    enqueueMeshcoreMessageWrite({
      payload: 'a',
      timestamp: 1,
      identity_id: 'id',
    });
    enqueueMeshcoreMessageWrite({
      payload: 'b',
      timestamp: 2,
      identity_id: 'id',
    });
    expect(saveMeshcoreMessages).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(MESHCORE_MESSAGE_WRITE_COALESCE_MS);

    expect(saveMeshcoreMessages).toHaveBeenCalledTimes(1);
    const arg = saveMeshcoreMessages.mock.calls[0][0] as { payload?: string }[];
    expect(arg.map((r) => r.payload)).toEqual(['a', 'b']);
  });

  it('preserves enqueue order across coalesce windows', async () => {
    enqueueMeshcoreMessageWrite({
      payload: 'first',
      timestamp: 1,
      identity_id: 'id',
    });
    vi.advanceTimersByTime(MESHCORE_MESSAGE_WRITE_COALESCE_MS);
    await flushMeshcoreMessageWrites();

    enqueueMeshcoreMessageWrite({
      payload: 'second',
      timestamp: 2,
      identity_id: 'id',
    });
    vi.advanceTimersByTime(MESHCORE_MESSAGE_WRITE_COALESCE_MS);
    await flushMeshcoreMessageWrites();

    const batches = vi
      .mocked(window.electronAPI.db.saveMeshcoreMessages)
      .mock.calls.map((c) => c[0].map((r) => r.payload));
    expect(batches).toEqual([['first'], ['second']]);
  });

  it('falls back to per-row saves when the batch IPC rejects', async () => {
    saveMeshcoreMessages.mockRejectedValueOnce(new Error('bad row'));
    enqueueMeshcoreMessageWrite({
      payload: 'a',
      timestamp: 1,
      identity_id: 'id',
    });
    enqueueMeshcoreMessageWrite({
      payload: 'b',
      timestamp: 2,
      identity_id: 'id',
    });
    await vi.advanceTimersByTimeAsync(MESHCORE_MESSAGE_WRITE_COALESCE_MS);
    await flushMeshcoreMessageWrites();

    expect(saveMeshcoreMessages).toHaveBeenCalledTimes(1);
    expect(saveMeshcoreMessage).toHaveBeenCalledTimes(2);
    expect(saveMeshcoreMessage.mock.calls.map((c) => c[0].payload)).toEqual(['a', 'b']);
  });
});
