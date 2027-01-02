import { create, toBinary } from '@bufbuild/protobuf';
import { MeshDevice, Protobuf, Utils } from '@meshtastic/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function packetToRadioBytes(): Uint8Array {
  const packet = create(Protobuf.Mesh.MeshPacketSchema, { id: 11 });
  return toBinary(
    Protobuf.Mesh.ToRadioSchema,
    create(Protobuf.Mesh.ToRadioSchema, {
      payloadVariant: { case: 'packet', value: packet },
    }),
  );
}

function xmodemChunkFromRadioBytes(): Uint8Array {
  const chunk = create(Protobuf.Xmodem.XModemSchema, {
    control: Protobuf.Xmodem.XModem_Control.SOH,
    seq: 1,
  });
  return toBinary(
    Protobuf.Mesh.FromRadioSchema,
    create(Protobuf.Mesh.FromRadioSchema, {
      payloadVariant: { case: 'xmodemPacket', value: chunk },
    }),
  );
}

/** `sendRaw` of a real queue on a stream that hands every frame to `write`. */
function rawSender(write: (chunk: Uint8Array) => Promise<void>) {
  const queue = new Utils.Queue();
  const device = {
    queue,
    transport: { toDevice: new WritableStream<Uint8Array>({ write }) },
  } as unknown as MeshDevice;
  return {
    queue,
    send: (id: number) => MeshDevice.prototype.sendRaw.call(device, packetToRadioBytes(), id),
  };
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

  describe('clear() while sends wait', () => {
    const unhandled = vi.fn();
    const rejectedWithTimeout = (id: number) => ({
      status: 'rejected',
      reason: { id, error: Protobuf.Mesh.Routing_Error.TIMEOUT },
    });

    /** What became of the sends so far; undefined for as long as one still waits. */
    function outcomeOf(...sends: Promise<number>[]) {
      const outcome: { current?: PromiseSettledResult<number>[] } = {};
      void Promise.allSettled(sends).then((results) => {
        outcome.current = results;
      });
      return outcome;
    }

    beforeEach(() => {
      vi.useFakeTimers();
      unhandled.mockClear();
      process.on('unhandledRejection', unhandled);
    });

    afterEach(() => {
      process.off('unhandledRejection', unhandled);
    });

    it.each([
      ['before the first write', 100],
      ['while a write runs', 250],
      ['after a write that has no ack yet', 350],
    ])('rejects every send %s', async (_name, clearAfterMs) => {
      const { queue, send } = rawSender(
        () => new Promise<void>((resolve) => setTimeout(resolve, 100)),
      );
      const outcome = outcomeOf(send(1), send(2));

      await vi.advanceTimersByTimeAsync(clearAfterMs);
      queue.clear();
      await vi.advanceTimersByTimeAsync(300);

      expect(outcome.current).toEqual([rejectedWithTimeout(1), rejectedWithTimeout(2)]);
      expect(unhandled).not.toHaveBeenCalled();
    });

    it('keeps the result of a send that was already acknowledged', async () => {
      const { queue, send } = rawSender(() => Promise.resolve());
      const outcome = outcomeOf(send(1), send(2));

      await vi.advanceTimersByTimeAsync(250);
      queue.processAck(1);
      queue.clear();
      await vi.advanceTimersByTimeAsync(300);

      expect(outcome.current).toEqual([{ status: 'fulfilled', value: 1 }, rejectedWithTimeout(2)]);
    });

    it('does not write a send after it was rejected', async () => {
      const write = vi.fn(() => Promise.resolve());
      const { queue, send } = rawSender(write);
      const outcome = outcomeOf(send(1));

      await vi.advanceTimersByTimeAsync(100);
      queue.clear();
      await vi.advanceTimersByTimeAsync(300);

      expect(outcome.current).toEqual([rejectedWithTimeout(1)]);
      expect(write).not.toHaveBeenCalled();
    });

    it('leaves no unhandled rejection when a file transfer waits at a disconnect', async () => {
      const write = vi.fn(() => Promise.resolve());
      const device = new MeshDevice({
        toDevice: new WritableStream<Uint8Array>({ write }),
        fromDevice: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: 'packet', data: xmodemChunkFromRadioBytes() });
          },
        }),
        disconnect: () => Promise.resolve(),
      });

      // The library answers the chunk after 100 ms and writes that answer 200 ms later.
      await vi.advanceTimersByTimeAsync(350);
      expect(write).toHaveBeenCalledTimes(1);
      await device.disconnect();
      await vi.advanceTimersByTimeAsync(300);

      expect(unhandled).not.toHaveBeenCalled();
    });
  });
});
