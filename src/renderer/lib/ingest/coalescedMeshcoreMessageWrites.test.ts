/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_SUPPRESSED_MESHCORE_WRITE_KEYS } from '@/renderer/lib/sessionMemoryCaps';

import {
  dropQueuedMeshcoreMessageWrite,
  enqueueMeshcoreMessageWrite,
  flushMeshcoreMessageWrites,
  MESHCORE_MESSAGE_WRITE_COALESCE_MS,
  resetCoalescedMeshcoreMessageWritesForTests,
  retractMeshcoreMessageWrite,
  saveMeshcoreMessageInsteadOfQueued,
  suppressedMeshcoreWriteKeyCountForTests,
} from './coalescedMeshcoreMessageWrites';

describe('coalescedMeshcoreMessageWrites', () => {
  const saveMeshcoreMessage = vi.fn().mockResolvedValue(undefined);
  const saveMeshcoreMessages = vi.fn().mockResolvedValue({ changes: 0 });
  const saveMeshcoreMessagesSync = vi.fn().mockReturnValue({ ok: true, changes: 0 });
  const deleteUnresolvedMeshcoreRoomMessage = vi.fn().mockResolvedValue({ changes: 0 });

  beforeEach(() => {
    vi.stubEnv('VITEST', '');
    vi.useFakeTimers();
    resetCoalescedMeshcoreMessageWritesForTests();
    saveMeshcoreMessage.mockClear();
    saveMeshcoreMessages.mockClear();
    saveMeshcoreMessagesSync.mockClear();
    window.electronAPI = {
      db: {
        saveMeshcoreMessage,
        saveMeshcoreMessages,
        saveMeshcoreMessagesSync,
        deleteUnresolvedMeshcoreRoomMessage,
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

  it('awaits an in-flight flush before draining rows enqueued during it', async () => {
    let releaseBatch: (() => void) | undefined;
    saveMeshcoreMessages.mockImplementationOnce(
      () =>
        new Promise<{ changes: number }>((resolve) => {
          releaseBatch = () => {
            resolve({ changes: 1 });
          };
        }),
    );
    enqueueMeshcoreMessageWrite({
      payload: 'in-flight',
      timestamp: 1,
      identity_id: 'id',
    });
    const first = flushMeshcoreMessageWrites();
    enqueueMeshcoreMessageWrite({
      payload: 'after-start',
      timestamp: 2,
      identity_id: 'id',
    });
    const second = flushMeshcoreMessageWrites();
    expect(saveMeshcoreMessages).toHaveBeenCalledTimes(1);
    releaseBatch?.();
    await first;
    await second;
    expect(saveMeshcoreMessages).toHaveBeenCalledTimes(2);
    expect(
      saveMeshcoreMessages.mock.calls.map((c) =>
        (c[0] as { payload?: string }[]).map((r) => r.payload),
      ),
    ).toEqual([['in-flight'], ['after-start']]);
  });

  it('drains pending rows via sync IPC on pagehide', () => {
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
    window.dispatchEvent(new Event('pagehide'));
    expect(saveMeshcoreMessagesSync).toHaveBeenCalledTimes(1);
    expect(
      (saveMeshcoreMessagesSync.mock.calls[0][0] as { payload?: string }[]).map((r) => r.payload),
    ).toEqual(['a', 'b']);
    expect(saveMeshcoreMessages).not.toHaveBeenCalled();
  });

  it('keeps pending rows when sync IPC returns ok: false, and acks changes 0', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    saveMeshcoreMessagesSync.mockReturnValueOnce({ ok: false, changes: 0 });
    enqueueMeshcoreMessageWrite({ payload: 'a', timestamp: 1, identity_id: 'id' });
    enqueueMeshcoreMessageWrite({ payload: 'b', timestamp: 2, identity_id: 'id' });
    window.dispatchEvent(new Event('pagehide'));
    expect(saveMeshcoreMessagesSync).toHaveBeenCalledTimes(1);
    saveMeshcoreMessagesSync.mockReturnValue({ ok: true, changes: 0 });
    window.dispatchEvent(new Event('pagehide'));
    expect(saveMeshcoreMessagesSync).toHaveBeenCalledTimes(2);
    expect(
      (saveMeshcoreMessagesSync.mock.calls[1]?.[0] as { payload?: string }[]).map((r) => r.payload),
    ).toEqual(['a', 'b']);
    window.dispatchEvent(new Event('pagehide'));
    expect(saveMeshcoreMessagesSync).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('drops the older states of a message that is saved directly, and no other message', async () => {
    const row = {
      identity_id: 'id',
      sender_id: 7,
      channel_idx: 0,
      to_node: null,
      timestamp: 1,
      payload: 'hello',
      received_via: 'rf' as const,
    };
    const others = [
      { ...row, identity_id: 'other' },
      { ...row, sender_id: 8 },
      { ...row, channel_idx: 1 },
      { ...row, to_node: 9 },
      { ...row, timestamp: 2 },
      { ...row, payload: 'hello again' },
    ];
    for (const queued of [row, ...others, { ...row, rx_hops: 2 }]) {
      enqueueMeshcoreMessageWrite(queued);
    }

    dropQueuedMeshcoreMessageWrite({ ...row, received_via: 'both' });
    await flushMeshcoreMessageWrites();

    expect(saveMeshcoreMessages.mock.calls).toEqual([[others]]);
  });

  describe('a message that is saved directly while it waits', () => {
    const waiting = {
      identity_id: 'id',
      sender_id: 7,
      channel_idx: 0,
      to_node: null,
      timestamp: 1,
      payload: 'hello',
      received_via: 'rf' as const,
    };
    const first = { ...waiting, received_via: 'both' as const };
    const second = { ...first, rx_hops: 2 };
    const written = () => saveMeshcoreMessages.mock.calls.flatMap(([rows]) => rows as unknown[]);

    /** Saves `row`. Returns how main ends that. */
    function save(row: typeof first): (ok: boolean) => Promise<void> {
      let end: (ok: boolean) => void = () => {};
      saveMeshcoreMessage.mockImplementationOnce(
        () =>
          new Promise<void>((resolve, reject) => {
            end = (ok) => {
              if (ok) resolve();
              else reject(new Error('busy'));
            };
          }),
      );
      const saving = saveMeshcoreMessageInsteadOfQueued(row);
      return async (ok) => {
        end(ok);
        if (ok) await saving;
        else await expect(saving).rejects.toThrow('busy');
      };
    }

    it('is written once when that save succeeds', async () => {
      enqueueMeshcoreMessageWrite(waiting);
      await save(first)(true);
      await flushMeshcoreMessageWrites();

      expect(written()).toEqual([]);
    });

    it('is written with its new state when that save fails', async () => {
      enqueueMeshcoreMessageWrite(waiting);
      await save(first)(false);
      await flushMeshcoreMessageWrites();

      expect(written()).toEqual([first]);
    });

    it.each([
      ['is not written over by a failed older save', true, []],
      ['is written with its last state when two saves fail', false, [second]],
    ])('%s', async (_what, secondSaved, expected) => {
      enqueueMeshcoreMessageWrite(waiting);
      const endFirst = save(first);
      const endSecond = save(second);
      if (secondSaved) await endSecond(true);
      await endFirst(false);
      if (!secondSaved) await endSecond(false);
      await flushMeshcoreMessageWrites();

      expect(written()).toEqual(expected);
    });

    it('is not written over when a newer state was queued before the save fails', async () => {
      enqueueMeshcoreMessageWrite(waiting);
      const endFirst = save(first);
      enqueueMeshcoreMessageWrite(second);
      await flushMeshcoreMessageWrites();
      await endFirst(false);
      await flushMeshcoreMessageWrites();

      expect(written()).toEqual([second]);
    });

    it('does not take another message with it', async () => {
      const other = { ...first, payload: 'bye' };
      enqueueMeshcoreMessageWrite(waiting);
      const endFirst = save(first);
      const endOther = save(other);
      await endFirst(false);
      await endOther(false);
      await flushMeshcoreMessageWrites();

      expect(written()).toEqual([first]);
    });
  });

  it('drops a pending row so a later flush cannot restore it', async () => {
    const unknown = {
      payload: 'same text',
      timestamp: 1_700_000_500_000,
      identity_id: 'id',
      room_server_id: 7,
      sender_name: 'Unknown',
    };
    enqueueMeshcoreMessageWrite(unknown);
    enqueueMeshcoreMessageWrite({
      payload: 'other',
      timestamp: 2,
      identity_id: 'id',
    });
    await retractMeshcoreMessageWrite(unknown);
    await vi.advanceTimersByTimeAsync(MESHCORE_MESSAGE_WRITE_COALESCE_MS);
    expect(saveMeshcoreMessages).toHaveBeenCalledTimes(1);
    expect(
      (saveMeshcoreMessages.mock.calls[0][0] as { payload?: string }[]).map((row) => row.payload),
    ).toEqual(['other']);
    expect(deleteUnresolvedMeshcoreRoomMessage).toHaveBeenCalledWith('id', {
      roomServerId: 7,
      timestamp: 1_700_000_500_000,
      payload: 'same text',
    });
  });

  it('bounds remembered retracted keys and lets the oldest row save again', async () => {
    const first = {
      payload: 'p0',
      timestamp: 0,
      identity_id: 'id',
      room_server_id: 7,
      sender_name: 'Unknown',
    };
    for (let i = 0; i <= MAX_SUPPRESSED_MESHCORE_WRITE_KEYS; i += 1) {
      await retractMeshcoreMessageWrite({
        ...first,
        payload: `p${i}`,
        timestamp: i,
      });
    }
    expect(suppressedMeshcoreWriteKeyCountForTests()).toBe(MAX_SUPPRESSED_MESHCORE_WRITE_KEYS);

    enqueueMeshcoreMessageWrite(first);
    await vi.advanceTimersByTimeAsync(MESHCORE_MESSAGE_WRITE_COALESCE_MS);
    expect(saveMeshcoreMessages).toHaveBeenCalledTimes(1);
    expect(
      (saveMeshcoreMessages.mock.calls[0][0] as { payload?: string }[]).map((row) => row.payload),
    ).toEqual(['p0']);
  });

  it('deletes an in-flight row after that write settles', async () => {
    let release: (() => void) | undefined;
    saveMeshcoreMessages.mockImplementationOnce(
      () =>
        new Promise<{ changes: number }>((resolve) => {
          release = () => {
            resolve({ changes: 1 });
          };
        }),
    );
    const unknown = {
      payload: 'same text',
      timestamp: 1_700_000_500_000,
      identity_id: 'id',
      room_server_id: 7,
      sender_name: 'Unknown',
    };
    enqueueMeshcoreMessageWrite(unknown);
    const flushing = flushMeshcoreMessageWrites();
    const retracting = retractMeshcoreMessageWrite(unknown);
    expect(saveMeshcoreMessages).toHaveBeenCalledTimes(1);
    release?.();
    await flushing;
    await retracting;
    expect(deleteUnresolvedMeshcoreRoomMessage).toHaveBeenCalledWith('id', {
      roomServerId: 7,
      timestamp: 1_700_000_500_000,
      payload: 'same text',
    });
  });
});
