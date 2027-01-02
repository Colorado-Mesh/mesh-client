import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  captureSerialIdentityForRediscovery,
  SERIAL_BACKOFF_NUDGE_POLL_MS,
  SERIAL_REDISCOVERY_POLL_MS,
  SERIAL_REDISCOVERY_TIMEOUT_MS,
  startSerialBackoffNudge,
  startSerialRediscovery,
} from './serialPortAutoRediscovery';
import { areDifferentDevices } from './serialPortSignature';

function mockPort(opts: {
  portId?: string;
  usbVendorId?: number;
  usbProductId?: number;
}): SerialPort {
  return {
    portId: opts.portId,
    getInfo: () => ({
      usbVendorId: opts.usbVendorId,
      usbProductId: opts.usbProductId,
    }),
  } as unknown as SerialPort;
}

describe('serialPortAutoRediscovery', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(navigator, 'serial', {
      value: undefined,
      configurable: true,
      writable: true,
    });
  });

  it('captures signature and portId from a granted port', () => {
    const port = mockPort({ portId: 'p1', usbVendorId: 0x10c4, usbProductId: 0xea60 });
    expect(captureSerialIdentityForRediscovery(port)).toEqual({
      signature: {
        usbVendorId: 0x10c4,
        usbProductId: 0xea60,
        bluetoothServiceClassId: undefined,
      },
      portId: 'p1',
    });
  });

  it('invokes onFound when a matching port appears', async () => {
    const target = mockPort({ portId: 'p1', usbVendorId: 1, usbProductId: 2 });
    const getPorts = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([target]);
    Object.defineProperty(navigator, 'serial', {
      value: { getPorts },
      configurable: true,
      writable: true,
    });

    const onFound = vi.fn();
    const stop = startSerialRediscovery({
      signature: { usbVendorId: 1, usbProductId: 2 },
      portId: 'p1',
      onFound,
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(onFound).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(SERIAL_REDISCOVERY_POLL_MS);
    expect(onFound).toHaveBeenCalledWith(target);

    stop();
  });

  it('stops polling after timeout without a match', async () => {
    const getPorts = vi.fn().mockResolvedValue([]);
    Object.defineProperty(navigator, 'serial', {
      value: { getPorts },
      configurable: true,
      writable: true,
    });

    const onFound = vi.fn();
    startSerialRediscovery({
      signature: { usbVendorId: 1, usbProductId: 2 },
      onFound,
      timeoutMs: SERIAL_REDISCOVERY_TIMEOUT_MS,
    });

    await vi.advanceTimersByTimeAsync(SERIAL_REDISCOVERY_TIMEOUT_MS + SERIAL_REDISCOVERY_POLL_MS);
    expect(onFound).not.toHaveBeenCalled();
    const callsAfterTimeout = getPorts.mock.calls.length;
    await vi.advanceTimersByTimeAsync(SERIAL_REDISCOVERY_POLL_MS * 3);
    expect(getPorts.mock.calls).toHaveLength(callsAfterTimeout);
  });

  it('cleanup cancels further polls', async () => {
    const getPorts = vi.fn().mockResolvedValue([]);
    Object.defineProperty(navigator, 'serial', {
      value: { getPorts },
      configurable: true,
      writable: true,
    });

    const stop = startSerialRediscovery({
      signature: { usbVendorId: 1, usbProductId: 2 },
      onFound: vi.fn(),
    });
    await vi.advanceTimersByTimeAsync(0);
    const before = getPorts.mock.calls.length;
    stop();
    await vi.advanceTimersByTimeAsync(SERIAL_REDISCOVERY_POLL_MS * 2);
    expect(getPorts.mock.calls).toHaveLength(before);
  });

  it('ignores a port that is present on the first poll until it leaves and returns', async () => {
    const target = mockPort({ portId: 'p1', usbVendorId: 1, usbProductId: 2 });
    const seen: SerialPort[][] = [[target], [], [target]];
    const getPorts = vi.fn(() => Promise.resolve(seen.shift() ?? [target]));
    Object.defineProperty(navigator, 'serial', {
      value: { getPorts },
      configurable: true,
      writable: true,
    });
    const onFound = vi.fn();
    const stop = startSerialRediscovery({
      signature: { usbVendorId: 1, usbProductId: 2 },
      portId: 'p1',
      onFound,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(onFound).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SERIAL_REDISCOVERY_POLL_MS);
    expect(onFound).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SERIAL_REDISCOVERY_POLL_MS);
    expect(onFound).toHaveBeenCalledWith(target);
    stop();
  });

  it('does not call onFound when several signature matches have no exact port id', async () => {
    const a = mockPort({ portId: 'p1', usbVendorId: 1, usbProductId: 2 });
    const b = mockPort({ portId: 'p2', usbVendorId: 1, usbProductId: 2 });
    const seen: SerialPort[][] = [[], [a, b]];
    const getPorts = vi.fn(() => Promise.resolve(seen.shift() ?? [a, b]));
    Object.defineProperty(navigator, 'serial', {
      value: { getPorts },
      configurable: true,
      writable: true,
    });
    const onFound = vi.fn();
    const stop = startSerialRediscovery({
      signature: { usbVendorId: 1, usbProductId: 2 },
      portId: 'missing',
      onFound,
    });
    await vi.advanceTimersByTimeAsync(SERIAL_REDISCOVERY_POLL_MS * 3);
    expect(onFound).not.toHaveBeenCalled();
    stop();
  });

  it('rediscovers an absent port while a signature sibling stays plugged in', async () => {
    const target = mockPort({ portId: 'p1', usbVendorId: 1, usbProductId: 2 });
    const sibling = mockPort({ portId: 'p2', usbVendorId: 1, usbProductId: 2 });
    const seen: SerialPort[][] = [[target, sibling], [sibling], [target, sibling]];
    const getPorts = vi.fn(() => Promise.resolve(seen.shift() ?? [target, sibling]));
    Object.defineProperty(navigator, 'serial', {
      value: { getPorts },
      configurable: true,
      writable: true,
    });
    const onFound = vi.fn();
    const onTimeout = vi.fn();
    const stop = startSerialRediscovery({
      signature: { usbVendorId: 1, usbProductId: 2 },
      portId: 'p1',
      onFound,
      onTimeout,
      timeoutMs: SERIAL_REDISCOVERY_POLL_MS * 10,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(onFound).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SERIAL_REDISCOVERY_POLL_MS);
    expect(onFound).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SERIAL_REDISCOVERY_POLL_MS);
    expect(onFound).toHaveBeenCalledTimes(1);
    expect(onFound).toHaveBeenCalledWith(target);
    expect(onTimeout).not.toHaveBeenCalled();
    stop();
  });

  it('accepts a new port id after an empty poll when it is the only signature match', async () => {
    const reenumerated = mockPort({ portId: 'p2', usbVendorId: 1, usbProductId: 2 });
    const seen: SerialPort[][] = [[], [reenumerated]];
    const getPorts = vi.fn(() => Promise.resolve(seen.shift() ?? [reenumerated]));
    Object.defineProperty(navigator, 'serial', {
      value: { getPorts },
      configurable: true,
      writable: true,
    });
    const onFound = vi.fn();
    const stop = startSerialRediscovery({
      signature: { usbVendorId: 1, usbProductId: 2 },
      portId: 'p1',
      onFound,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(onFound).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SERIAL_REDISCOVERY_POLL_MS);
    expect(onFound).toHaveBeenCalledWith(reenumerated);
    stop();
  });

  it('keeps a port without a portId ineligible until it leaves and returns', async () => {
    const steady = mockPort({ usbVendorId: 1, usbProductId: 2 });
    const seen: SerialPort[][] = [[steady], [steady], [], [steady]];
    const getPorts = vi.fn(() => Promise.resolve(seen.shift() ?? [steady]));
    Object.defineProperty(navigator, 'serial', {
      value: { getPorts },
      configurable: true,
      writable: true,
    });
    const onFound = vi.fn();
    const stop = startSerialRediscovery({
      signature: { usbVendorId: 1, usbProductId: 2 },
      onFound,
    });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(SERIAL_REDISCOVERY_POLL_MS);
    expect(onFound).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SERIAL_REDISCOVERY_POLL_MS);
    expect(onFound).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SERIAL_REDISCOVERY_POLL_MS);
    expect(onFound).toHaveBeenCalledTimes(1);
    expect(onFound).toHaveBeenCalledWith(steady);
    stop();
  });

  it('prefers the exact portId when a signature sibling is also granted', async () => {
    const exact = mockPort({ portId: 'p1', usbVendorId: 1, usbProductId: 2 });
    const sibling = mockPort({ portId: 'p2', usbVendorId: 1, usbProductId: 2 });
    const seen: SerialPort[][] = [[], [sibling, exact]];
    const getPorts = vi.fn(() => Promise.resolve(seen.shift() ?? [sibling, exact]));
    Object.defineProperty(navigator, 'serial', {
      value: { getPorts },
      configurable: true,
      writable: true,
    });
    const onFound = vi.fn();
    const stop = startSerialRediscovery({
      signature: { usbVendorId: 1, usbProductId: 2 },
      portId: 'p1',
      onFound,
    });
    await vi.advanceTimersByTimeAsync(SERIAL_REDISCOVERY_POLL_MS);
    expect(onFound).toHaveBeenCalledWith(exact);
    stop();
  });

  it('does not call onFound after cleanup races with in-flight getPorts', async () => {
    let resolvePorts: (ports: SerialPort[]) => void = () => {};
    const getPorts = vi.fn(
      () =>
        new Promise<SerialPort[]>((resolve) => {
          resolvePorts = resolve;
        }),
    );
    Object.defineProperty(navigator, 'serial', {
      value: { getPorts },
      configurable: true,
      writable: true,
    });

    const onFound = vi.fn();
    const stop = startSerialRediscovery({
      signature: { usbVendorId: 1, usbProductId: 2 },
      onFound,
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(getPorts).toHaveBeenCalled();
    stop();
    resolvePorts([mockPort({ portId: 'p1', usbVendorId: 1, usbProductId: 2 })]);
    await Promise.resolve();
    await Promise.resolve();
    expect(onFound).not.toHaveBeenCalled();
  });
});

describe('startSerialBackoffNudge', () => {
  const dropped = mockPort({ portId: 'p1', usbVendorId: 0x10c4, usbProductId: 0xea60 });
  const sibling = mockPort({ portId: 'p2', usbVendorId: 0x10c4, usbProductId: 0xea60 });

  function stubPorts(getPorts: () => Promise<SerialPort[]>) {
    Object.defineProperty(navigator, 'serial', {
      value: { getPorts },
      configurable: true,
      writable: true,
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(navigator, 'serial', {
      value: undefined,
      configurable: true,
      writable: true,
    });
  });

  it('fires once when the port goes absent and then re-enumerates', async () => {
    const seen: SerialPort[][] = [[], [], [dropped]];
    stubPorts(() => Promise.resolve(seen.shift() ?? [dropped]));
    const onReappeared = vi.fn();
    const stop = startSerialBackoffNudge({ port: dropped, onReappeared });
    await vi.advanceTimersByTimeAsync(SERIAL_BACKOFF_NUDGE_POLL_MS * 4);
    expect(onReappeared).toHaveBeenCalledTimes(1);
    stop();
  });

  it('fires for the dropped one when another radio of its model stays plugged in', async () => {
    const lost = Object.assign(mockPort({ usbVendorId: 1, usbProductId: 2 }), { connected: true });
    const other = Object.assign(mockPort({ usbVendorId: 1, usbProductId: 2 }), { connected: true });
    const again = mockPort({ usbVendorId: 1, usbProductId: 2 });
    areDifferentDevices(lost, other);
    lost.connected = false;
    const seen: SerialPort[][] = [[other], [other]];
    stubPorts(() => Promise.resolve(seen.shift() ?? [other, again]));
    const onReappeared = vi.fn();
    const stop = startSerialBackoffNudge({ port: lost, onReappeared });
    await vi.advanceTimersByTimeAsync(SERIAL_BACKOFF_NUDGE_POLL_MS * 4);
    expect(onReappeared).toHaveBeenCalledTimes(1);
    stop();
  });

  it.each([
    {
      poll: 'this',
      start: (port: SerialPort) => startSerialBackoffNudge({ port, onReappeared: vi.fn() }),
    },
    {
      poll: 'the search after the last attempt',
      start: (port: SerialPort) =>
        startSerialRediscovery({ signature: { usbVendorId: 9 }, lostPort: port, onFound: vi.fn() }),
    },
  ])('$poll remembers which ports were plugged in together', async ({ start }) => {
    const makeRadio = () =>
      Object.assign(mockPort({ usbVendorId: 1, usbProductId: 2 }), { connected: true });
    const [lost, a, b] = [makeRadio(), makeRadio(), makeRadio()];
    stubPorts(() => Promise.resolve([a, b]));
    const stop = start(lost);
    await vi.advanceTimersByTimeAsync(0);
    stop();
    a.connected = false;
    expect(areDifferentDevices(a, b)).toBe(true);
  });

  it('does not fire for a port that never left (normal backoff stays)', async () => {
    stubPorts(() => Promise.resolve([dropped]));
    const onReappeared = vi.fn();
    const stop = startSerialBackoffNudge({ port: dropped, onReappeared });
    await vi.advanceTimersByTimeAsync(SERIAL_BACKOFF_NUDGE_POLL_MS * 5);
    expect(onReappeared).not.toHaveBeenCalled();
    stop();
  });

  it('never fires on an ambiguous match (dual-CDC boards share a signature)', async () => {
    const seen: SerialPort[][] = [[], [dropped, sibling]];
    stubPorts(() => Promise.resolve(seen.shift() ?? [dropped, sibling]));
    const onReappeared = vi.fn();
    const stop = startSerialBackoffNudge({ port: dropped, onReappeared });
    await vi.advanceTimersByTimeAsync(SERIAL_BACKOFF_NUDGE_POLL_MS * 5);
    expect(onReappeared).not.toHaveBeenCalled();
    stop();
  });

  it('stops polling after cleanup and tolerates getPorts failures', async () => {
    const getPorts = vi.fn().mockRejectedValue(new Error('denied'));
    stubPorts(getPorts);
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const onReappeared = vi.fn();
    const stop = startSerialBackoffNudge({ port: dropped, onReappeared });
    await vi.advanceTimersByTimeAsync(SERIAL_BACKOFF_NUDGE_POLL_MS * 2);
    stop();
    const calls = getPorts.mock.calls.length;
    await vi.advanceTimersByTimeAsync(SERIAL_BACKOFF_NUDGE_POLL_MS * 4);
    expect(getPorts.mock.calls.length).toBe(calls);
    expect(onReappeared).not.toHaveBeenCalled();
  });

  it('is a no-op without an identity or Web Serial', () => {
    stubPorts(() => Promise.resolve([]));
    expect(() => {
      startSerialBackoffNudge({ port: null, onReappeared: vi.fn() })();
    }).not.toThrow();
    Object.defineProperty(navigator, 'serial', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    expect(() => {
      startSerialBackoffNudge({ port: dropped, onReappeared: vi.fn() })();
    }).not.toThrow();
  });
});
