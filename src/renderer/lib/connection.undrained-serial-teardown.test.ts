// @vitest-environment jsdom
/**
 * Meshtastic serial teardown against a radio that stops taking bytes.
 *
 * The fake port follows Chromium's serial sink and port (serial_port_underlying_sink.cc,
 * serial_port_impl.cc): write() resolves once the bytes are buffered, or waits while the
 * buffer is full; the writable's close() drains, completing only after every buffered byte
 * reached the device; abort() flushes the buffer and completes at once. Everything above the
 * port is the real SDK, transport, loss watch and safeDisconnect, so a hang here is a hang in
 * the app.
 */
import { MeshDevice } from '@meshtastic/core';
import { TransportWebSerial } from '@meshtastic/transport-web-serial';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MESHTASTIC_SERIAL_DISCONNECT_TIMEOUT_MS, safeDisconnect } from './connection';
import {
  buildToRadioDisconnectBytes,
  MESHTASTIC_PHONE_API_DISCONNECT_TIMEOUT_MS,
} from './meshtastic/meshtasticPhoneApiDisconnect';
import { attachMeshtasticTransportLossWatch } from './meshtastic/meshtasticTransportLossDetection';
import { type ConsoleWarnMock, mockConsoleWarn } from './vitestConsoleMock';

/**
 * reads: the radio takes each buffered byte after drainDelayMs.
 * stopped: the radio never reads; bytes stay buffered.
 * full: the buffer is full; a write never completes until the writable is aborted.
 */
type RadioState = { kind: 'reads'; drainDelayMs: number } | { kind: 'stopped' } | { kind: 'full' };

interface FakeSerialPort {
  port: SerialPort;
  bytesBuffered: () => number;
  bytesFlushed: () => number;
  delivered: () => Uint8Array;
  isOpen: () => boolean;
}

function makeSerialPort(radio: RadioState): FakeSerialPort {
  let bytesBuffered = 0;
  let bytesFlushed = 0;
  const deliveredChunks: Uint8Array[] = [];
  let drainWaiters: (() => void)[] = [];
  let open = true;
  const writable = new WritableStream<Uint8Array>({
    write(chunk, controller) {
      if (radio.kind === 'full') {
        return new Promise<void>((_resolve, reject) => {
          controller.signal.addEventListener('abort', () => {
            reject(controller.signal.reason as Error);
          });
        });
      }
      bytesBuffered += chunk.length;
      if (radio.kind === 'reads') {
        setTimeout(() => {
          if (bytesBuffered < chunk.length) return;
          bytesBuffered -= chunk.length;
          deliveredChunks.push(chunk);
          if (bytesBuffered === 0) {
            for (const done of drainWaiters) done();
            drainWaiters = [];
          }
        }, radio.drainDelayMs);
      }
      return Promise.resolve();
    },
    close() {
      if (bytesBuffered === 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        drainWaiters.push(resolve);
      });
    },
    abort() {
      bytesFlushed += bytesBuffered;
      bytesBuffered = 0;
      return Promise.resolve();
    },
  });
  const readable = new ReadableStream<Uint8Array>({
    pull: () => new Promise<void>(() => {}),
  });
  const port = {
    readable,
    writable,
    async close() {
      if (readable.locked || writable.locked) {
        throw new DOMException('Cannot close a port with locked streams', 'InvalidStateError');
      }
      open = false;
      await Promise.resolve();
    },
    async open() {
      open = true;
      await Promise.resolve();
    },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    getInfo: () => ({ usbVendorId: 0x2886, usbProductId: 0x1667 }),
  } as unknown as SerialPort;
  return {
    port,
    bytesBuffered: () => bytesBuffered,
    bytesFlushed: () => bytesFlushed,
    delivered: () => {
      const total = deliveredChunks.reduce((n, c) => n + c.length, 0);
      const out = new Uint8Array(total);
      let offset = 0;
      for (const c of deliveredChunks) {
        out.set(c, offset);
        offset += c.length;
      }
      return out;
    },
    isOpen: () => open,
  };
}

function containsBytes(haystack: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let i = 0; i + needle.length <= haystack.length; i += 1) {
    for (let j = 0; j < needle.length; j += 1) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

/** The PhoneAPI disconnect packet as framed by the web serial transport. */
function framedDisconnectPacket(): Uint8Array {
  const body = buildToRadioDisconnectBytes();
  return new Uint8Array([0x94, 0xc3, (body.length >> 8) & 0xff, body.length & 0xff, ...body]);
}

async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let settled = false;
  void promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  await vi.advanceTimersByTimeAsync(ms);
  return settled;
}

async function openDeviceAndSendConfigure(fake: FakeSerialPort): Promise<{
  device: MeshDevice;
  onLinkLost: ReturnType<typeof vi.fn>;
  detachLossWatch: () => void;
}> {
  const device = new MeshDevice(new TransportWebSerial(fake.port));
  const onLinkLost = vi.fn();
  const detachLossWatch = attachMeshtasticTransportLossWatch(device, 'serial', onLinkLost);
  // Stand-in for the configure request Meshtastic sends right after the port opens.
  const writer = device.transport.toDevice.getWriter();
  void writer.write(new Uint8Array([0x18, 0x01])).catch(() => {});
  writer.releaseLock();
  await vi.advanceTimersByTimeAsync(1);
  return { device, onLinkLost, detachLossWatch };
}

function warnedLinkLost(warn: ConsoleWarnMock): boolean {
  return warn.spy.mock.calls.some((args) => String(args[0]).includes('mcL0962'));
}

describe('Meshtastic serial teardown when the radio stops taking bytes', () => {
  let warn: ConsoleWarnMock;

  beforeEach(() => {
    vi.useFakeTimers();
    warn = mockConsoleWarn();
  });

  afterEach(() => {
    warn.restore();
    vi.useRealTimers();
  });

  it('flushes the unsent bytes, settles and closes the port instead of draining forever', async () => {
    const fake = makeSerialPort({ kind: 'stopped' });
    const { device, onLinkLost, detachLossWatch } = await openDeviceAndSendConfigure(fake);
    expect(fake.bytesBuffered()).toBeGreaterThan(0);

    const teardown = safeDisconnect(device);
    expect(await settlesWithin(teardown, MESHTASTIC_SERIAL_DISCONNECT_TIMEOUT_MS / 2)).toBe(true);
    expect(fake.bytesFlushed()).toBeGreaterThan(0);
    expect(fake.isOpen()).toBe(false);
    expect(onLinkLost).not.toHaveBeenCalled();
    expect(warnedLinkLost(warn)).toBe(false);
    detachLossWatch();
  });

  it('still delivers the PhoneAPI disconnect packet to a radio that reads, and flushes nothing', async () => {
    const fake = makeSerialPort({ kind: 'reads', drainDelayMs: 5 });
    const { device, onLinkLost, detachLossWatch } = await openDeviceAndSendConfigure(fake);

    const teardown = safeDisconnect(device);
    expect(await settlesWithin(teardown, MESHTASTIC_SERIAL_DISCONNECT_TIMEOUT_MS / 2)).toBe(true);
    expect(containsBytes(fake.delivered(), framedDisconnectPacket())).toBe(true);
    expect(fake.bytesFlushed()).toBe(0);
    expect(fake.isOpen()).toBe(false);
    expect(onLinkLost).not.toHaveBeenCalled();
    expect(warnedLinkLost(warn)).toBe(false);
    detachLossWatch();
  });

  it('gives up after the time limit when the buffer is full, so the teardown still returns', async () => {
    const fake = makeSerialPort({ kind: 'full' });
    const { device, onLinkLost, detachLossWatch } = await openDeviceAndSendConfigure(fake);

    const teardown = safeDisconnect(device);
    expect(await settlesWithin(teardown, MESHTASTIC_SERIAL_DISCONNECT_TIMEOUT_MS + 5_000)).toBe(
      true,
    );
    expect(warn.spy.mock.calls.some((args) => String(args[0]).includes('mcL1550'))).toBe(true);
    expect(onLinkLost).not.toHaveBeenCalled();
    detachLossWatch();
  });

  it('ignores a late disconnect close after timeout once the port is opened again', async () => {
    const fake = makeSerialPort({ kind: 'reads', drainDelayMs: 1 });
    const { device, detachLossWatch } = await openDeviceAndSendConfigure(fake);
    let releaseLateClose!: () => void;
    const lateClose = new Promise<void>((resolve) => {
      releaseLateClose = resolve;
    });
    let closes = 0;
    fake.port.close = () => {
      closes += 1;
      return Promise.resolve();
    };
    device.disconnect = async () => {
      await lateClose;
      const carrier = device.transport as unknown as {
        connection?: { close: () => Promise<void> };
      };
      await carrier.connection?.close();
    };

    const teardown = safeDisconnect(device);
    expect(
      await settlesWithin(
        teardown,
        MESHTASTIC_PHONE_API_DISCONNECT_TIMEOUT_MS +
          MESHTASTIC_SERIAL_DISCONNECT_TIMEOUT_MS +
          1_000,
      ),
    ).toBe(true);
    const closesAfterCaller = closes;
    expect(closesAfterCaller).toBeGreaterThan(0);
    await fake.port.open({ baudRate: 115200 });
    const closesBeforeOwner = closes;
    await fake.port.close();
    expect(closes).toBe(closesBeforeOwner + 1);
    releaseLateClose();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(closes).toBe(closesBeforeOwner + 1);
    detachLossWatch();
  });

  it('restores the real port.open when a newer disconnect replaces an older wrapper', async () => {
    const fake = makeSerialPort({ kind: 'reads', drainDelayMs: 1 });
    const { device, detachLossWatch } = await openDeviceAndSendConfigure(fake);
    const originalOpen = fake.port.open;
    let releaseDisconnect!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseDisconnect = resolve;
    });
    device.disconnect = async () => {
      await gate;
    };

    const first = safeDisconnect(device);
    const second = safeDisconnect(device);
    await vi.advanceTimersByTimeAsync(MESHTASTIC_PHONE_API_DISCONNECT_TIMEOUT_MS + 1_000);
    expect(fake.port.open).not.toBe(originalOpen);
    releaseDisconnect();
    await vi.advanceTimersByTimeAsync(1_000);
    await first;
    await second;
    expect(fake.port.open).toBe(originalOpen);
    detachLossWatch();
  });
});
