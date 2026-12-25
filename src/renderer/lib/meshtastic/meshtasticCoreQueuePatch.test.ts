import { create, toBinary } from '@bufbuild/protobuf';
import { MeshDevice, Protobuf, Utils } from '@meshtastic/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

function packetToRadioBytes(): Uint8Array {
  const packet = create(Protobuf.Mesh.MeshPacketSchema, { id: 11 });
  return toBinary(
    Protobuf.Mesh.ToRadioSchema,
    create(Protobuf.Mesh.ToRadioSchema, {
      payloadVariant: { case: 'packet', value: packet },
    }),
  );
}

describe('meshtastic core queue patch', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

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

  it('does not emit an unhandled rejection when a queued packet times out before wait() is called', async () => {
    vi.useFakeTimers();
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const queue = new Utils.Queue();
      queue.push({ id: 21, data: packetToRadioBytes() });
      const pending = queue.getState()[0]?.promise;
      expect(pending).toBeInstanceOf(Promise);
      const rejected = expect(pending).rejects.toMatchObject({
        id: 21,
        error: Protobuf.Mesh.Routing_Error.TIMEOUT,
      });

      await vi.advanceTimersByTimeAsync(60_000);
      await Promise.resolve();
      await Promise.resolve();

      expect(unhandled).not.toHaveBeenCalled();
      await rejected;
    } finally {
      process.off('unhandledRejection', unhandled);
      vi.useRealTimers();
    }
  });

  it('keeps the real timeout error when processQueue is still pending (sendRaw waits before returning)', async () => {
    vi.useFakeTimers();
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const queue = new Utils.Queue();
      const stream = new WritableStream<Uint8Array>({
        async write() {
          await new Promise((resolve) => setTimeout(resolve, 90_000));
        },
      });
      const fakeDevice = {
        queue,
        transport: { toDevice: stream },
      };
      const send = MeshDevice.prototype.sendRaw.call(
        fakeDevice as unknown as MeshDevice,
        packetToRadioBytes(),
        42,
      );
      const rejected = expect(send).rejects.toMatchObject({
        id: 42,
        error: Protobuf.Mesh.Routing_Error.TIMEOUT,
      });

      // Timeout fires at 60s while the fake write is still pending; no handler is on
      // the returned promise until send() settles, so the guard must absorb this.
      await vi.advanceTimersByTimeAsync(60_000);
      await Promise.resolve();
      await Promise.resolve();
      expect(unhandled).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(31_000);
      await rejected;
    } finally {
      process.off('unhandledRejection', unhandled);
      vi.useRealTimers();
    }
  });
});
