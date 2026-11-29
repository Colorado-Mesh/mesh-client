import { Utils } from '@meshtastic/core';
import { describe, expect, it, vi } from 'vitest';

describe('meshtastic core queue patch', () => {
  it('rejects pending push() promises before clearing on serial loss', async () => {
    vi.useFakeTimers();
    try {
      const queue = new Utils.Queue();
      queue.push({ id: 7, data: new Uint8Array([1, 2, 3]) });
      const pending = queue.getState()[0]?.promise;
      expect(pending).toBeInstanceOf(Promise);
      const rejected = expect(pending).rejects.toEqual(expect.objectContaining({ id: 7 }));
      const stream = new WritableStream<Uint8Array>({
        write() {
          throw new Error('The port is in an invalid state.');
        },
      });
      const processed = queue.processQueue(stream);
      await vi.advanceTimersByTimeAsync(200);
      await processed;
      await rejected;
      expect(queue.getState()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});
