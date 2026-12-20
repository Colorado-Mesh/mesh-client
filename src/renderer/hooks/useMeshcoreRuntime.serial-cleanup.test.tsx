import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { touch } from '@/shared/touch';

const serialConnCloseMock = vi.fn();
const serialConnGetSelfInfoMock = vi.fn();

vi.mock('@liamcottle/meshcore.js', () => {
  class MockWebSerialConnection {
    constructor(port: unknown) {
      touch(port);
    }
    on(event: string | number, cb: (...args: unknown[]) => void) {
      touch(event);
      touch(cb);
      return undefined;
    }
    off(event: string | number, cb: (...args: unknown[]) => void) {
      touch(event);
      touch(cb);
      return undefined;
    }
    once(event: string | number, cb: (...args: unknown[]) => void) {
      touch(event);
      touch(cb);
      return undefined;
    }
    emit(event: string | number, ...args: unknown[]) {
      touch(event);
      touch(args);
      return undefined;
    }
    close = serialConnCloseMock;
    getSelfInfo = serialConnGetSelfInfoMock;
    getContacts = vi.fn().mockResolvedValue([]);
    getChannels = vi
      .fn()
      .mockResolvedValue([{ channelIdx: 0, name: 'Public', secret: new Uint8Array(16) }]);
    syncDeviceTime = vi.fn().mockResolvedValue(undefined);
    getBatteryVoltage = vi.fn().mockResolvedValue({ batteryMilliVolts: 4200 });
    sendToRadioFrame = vi
      .fn()
      .mockRejectedValue(new Error('Radio did not report a supported channel capacity'));
  }

  class MockSerialConnection {
    async write(bytes: Uint8Array) {
      await Promise.resolve();
      touch(bytes);
      return undefined;
    }
    async onDataReceived(value: Uint8Array) {
      await Promise.resolve();
      touch(value);
      return undefined;
    }
    async onConnected() {
      await Promise.resolve();
      return undefined;
    }
    onDisconnected() {
      return undefined;
    }
    async close() {
      await Promise.resolve();
      return undefined;
    }
    on(event: string, cb: (...args: unknown[]) => void) {
      touch(event);
      touch(cb);
      return undefined;
    }
    off(event: string, cb: (...args: unknown[]) => void) {
      touch(event);
      touch(cb);
      return undefined;
    }
    once(event: string, cb: (...args: unknown[]) => void) {
      touch(event);
      touch(cb);
      return undefined;
    }
    emit(event: string, ...args: unknown[]) {
      touch(event);
      touch(args);
      return undefined;
    }
    sendToRadioFrame = vi
      .fn()
      .mockRejectedValue(new Error('Radio did not report a supported channel capacity'));
  }

  /** Base class for Noble-over-IPC (same surface as meshcore.js Connection). */
  class MockConnection {
    async write(bytes: Uint8Array) {
      await Promise.resolve();
      touch(bytes);
      return undefined;
    }
    async sendToRadioFrame(data: Uint8Array) {
      await Promise.resolve();
      touch(data);
      return undefined;
    }
    async onConnected() {
      await Promise.resolve();
      return undefined;
    }
    onDisconnected() {
      return undefined;
    }
    onFrameReceived(frame: Uint8Array) {
      touch(frame);
      return undefined;
    }
    async close() {
      await Promise.resolve();
      return undefined;
    }
    on(event: string, cb: (...args: unknown[]) => void) {
      touch(event);
      touch(cb);
      return undefined;
    }
    off(event: string, cb: (...args: unknown[]) => void) {
      touch(event);
      touch(cb);
      return undefined;
    }
    once(event: string, cb: (...args: unknown[]) => void) {
      touch(event);
      touch(cb);
      return undefined;
    }
    emit(event: string, ...args: unknown[]) {
      touch(event);
      touch(args);
      return undefined;
    }
  }

  return {
    CayenneLpp: {
      parse: vi.fn().mockReturnValue([]),
    },
    Connection: MockConnection,
    SerialConnection: MockSerialConnection,
    WebSerialConnection: MockWebSerialConnection,
  };
});

import {
  cancelProtocolRfAutoConnect,
  isProtocolRfAutoConnectCancelled,
  resetProtocolRfAutoConnectCancel,
} from '../lib/protocolRfAutoConnectGate';
import { useMeshcoreRuntime } from '../runtime/useMeshcoreRuntime';
import { resetMeshcoreRuntimeElectronMocks } from '../vitestClearHelpers';

interface MockSerialPort {
  portId?: string;
  open: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  getInfo: ReturnType<typeof vi.fn>;
}

function makeMockSerialPort(portId = 'port-1'): MockSerialPort {
  return {
    portId,
    open: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    getInfo: vi.fn().mockReturnValue({ usbVendorId: 0x1234, usbProductId: 0x5678 }),
  };
}

describe('useMeshcoreRuntime serial cleanup', () => {
  beforeEach(() => {
    resetMeshcoreRuntimeElectronMocks();
    resetProtocolRfAutoConnectCancel('meshcore');
    serialConnGetSelfInfoMock.mockClear();
    serialConnCloseMock.mockClear();
    serialConnGetSelfInfoMock.mockRejectedValue(new Error('serial init failed'));
    serialConnCloseMock.mockResolvedValue(undefined);
  });

  it('connectAutomatic maps bare meshcore.js reject() to a readable serial error', async () => {
    const port = makeMockSerialPort('auto-port');
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        getPorts: vi.fn().mockResolvedValue([port]),
      },
    });
    serialConnGetSelfInfoMock.mockRejectedValue(undefined);

    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = renderHook(() => useMeshcoreRuntime());

    await expect(
      act(async () => {
        await result.current.connectAutomatic('serial', undefined, 'auto-port');
      }),
    ).rejects.toThrow('meshcore.errors.serialNoAnswer');

    expect(consoleWarnSpy).toHaveBeenCalledWith(
      expect.stringMatching(/connectAutomatic serial error.*meshcore\.errors\.serialNoAnswer/),
    );
    consoleWarnSpy.mockRestore();
  });

  it('connectAutomatic retries serial open once after failure', async () => {
    vi.useFakeTimers();
    try {
      const port = makeMockSerialPort('auto-port');
      Object.defineProperty(navigator, 'serial', {
        configurable: true,
        value: {
          getPorts: vi.fn().mockResolvedValue([port]),
        },
      });
      serialConnGetSelfInfoMock.mockReset();
      serialConnGetSelfInfoMock.mockRejectedValue(new Error('open failed'));

      const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const { result } = renderHook(() => useMeshcoreRuntime());

      const connectPromise = result.current.connectAutomatic('serial', undefined, 'auto-port');
      const rejectionHandled = expect(connectPromise).rejects.toThrow('open failed');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      await rejectionHandled;

      expect(serialConnGetSelfInfoMock).toHaveBeenCalledTimes(2);
      expect(debugSpy).toHaveBeenCalledWith(
        '[useMeshcoreRuntime] connectAutomatic serial open failed — retrying once',
      );
      debugSpy.mockRestore();
      warnSpy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('fresh connectAutomatic serial resets a prior manual cancel latch and retries once', async () => {
    vi.useFakeTimers();
    resetProtocolRfAutoConnectCancel('meshcore');
    try {
      const port = makeMockSerialPort('auto-port');
      Object.defineProperty(navigator, 'serial', {
        configurable: true,
        value: {
          getPorts: vi.fn().mockResolvedValue([port]),
        },
      });
      serialConnGetSelfInfoMock.mockReset();
      serialConnGetSelfInfoMock.mockRejectedValue(new Error('open failed'));

      const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      cancelProtocolRfAutoConnect('meshcore');
      const { result } = renderHook(() => useMeshcoreRuntime());

      const connectPromise = result.current.connectAutomatic('serial', undefined, 'auto-port');
      const rejectionHandled = expect(connectPromise).rejects.toThrow('open failed');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      await rejectionHandled;

      expect(serialConnGetSelfInfoMock).toHaveBeenCalledTimes(2);
      expect(isProtocolRfAutoConnectCancelled('meshcore')).toBe(false);
      debugSpy.mockRestore();
      warnSpy.mockRestore();
    } finally {
      resetProtocolRfAutoConnectCancel('meshcore');
      vi.useRealTimers();
    }
  });

  it('connectAutomatic closes raw port even when connection close throws', async () => {
    const port = makeMockSerialPort('auto-port');
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        getPorts: vi.fn().mockResolvedValue([port]),
      },
    });
    serialConnCloseMock.mockRejectedValue(new Error('conn close failed'));

    const { result } = renderHook(() => useMeshcoreRuntime());

    await expect(
      act(async () => {
        await result.current.connectAutomatic('serial', undefined, 'auto-port');
      }),
    ).rejects.toThrow('serial init failed');

    expect(serialConnCloseMock).toHaveBeenCalledTimes(2);
    expect(result.current.state.status).toBe('disconnected');
  });

  it('connectAutomatic serial starts the silence watchdog once attached', async () => {
    // Connect setup uses real setTimeout; only the watchdog interval and its clock are faked.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let unmount: (() => void) | undefined;
    try {
      const port = makeMockSerialPort('auto-port');
      Object.defineProperty(navigator, 'serial', {
        configurable: true,
        value: {
          getPorts: vi.fn().mockResolvedValue([port]),
        },
      });
      serialConnGetSelfInfoMock.mockReset();
      serialConnGetSelfInfoMock.mockResolvedValue({
        publicKey: new Uint8Array(32).fill(7),
        name: 'Watchdog test radio',
        type: 1,
        txPower: 20,
        maxTxPower: 22,
        advLat: 0,
        advLon: 0,
        radioFreq: 910525,
        radioBw: 62500,
        radioSf: 7,
        radioCr: 5,
      });

      const rendered = renderHook(() => useMeshcoreRuntime());
      const { result } = rendered;
      unmount = rendered.unmount;
      await act(async () => {
        await result.current.connectAutomatic('serial', undefined, 'auto-port');
      });
      expect(result.current.state.status).toBe('configured');
      warnSpy.mockClear();

      // No radio data for longer than SERIAL_STALE_THRESHOLD_MS (120 s), checked every 15 s.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(135_000);
      });
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringMatching(/^mcL1203 .*watchdog: serial stale for \d+ms/),
      );
      expect(result.current.state.status).toBe('stale');

      // Past SERIAL_DEAD_THRESHOLD_MS (180 s) the watchdog hands off to reconnect.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringMatching(/^mcL1202 .*watchdog: serial dead for \d+ms, triggering reconnect/),
      );
    } finally {
      // Stop the reconnect the dead watchdog started before real timers return.
      unmount?.();
      warnSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('runtime unmount stops the serial watchdog started by auto-connect', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const port = makeMockSerialPort('auto-port');
      Object.defineProperty(navigator, 'serial', {
        configurable: true,
        value: {
          getPorts: vi.fn().mockResolvedValue([port]),
        },
      });
      serialConnGetSelfInfoMock.mockReset();
      serialConnGetSelfInfoMock.mockResolvedValue({
        publicKey: new Uint8Array(32).fill(8),
        name: 'Unmount test radio',
        type: 1,
        txPower: 20,
        maxTxPower: 22,
        advLat: 0,
        advLon: 0,
        radioFreq: 910525,
        radioBw: 62500,
        radioSf: 7,
        radioCr: 5,
      });

      const { result, unmount } = renderHook(() => useMeshcoreRuntime());
      await act(async () => {
        await result.current.connectAutomatic('serial', undefined, 'auto-port');
      });
      expect(result.current.state.status).toBe('configured');

      unmount();
      warnSpy.mockClear();
      // Past both the stale (120 s) and dead (180 s) thresholds.
      await vi.advanceTimersByTimeAsync(200_000);

      const watchdogWarns = warnSpy.mock.calls
        .map((call) => String(call[0]))
        .filter((line) => /watchdog: serial (stale|dead)/.test(line));
      expect(watchdogWarns).toEqual([]);
    } finally {
      warnSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('connect serial closes connection on init failure via ConnectionDriver', async () => {
    const port = makeMockSerialPort('manual-port');
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        requestPort: vi.fn().mockResolvedValue(port),
      },
    });
    serialConnCloseMock.mockRejectedValue(new Error('conn close failed'));

    const { result } = renderHook(() => useMeshcoreRuntime());

    await expect(
      act(async () => {
        await result.current.connect('serial');
      }),
    ).rejects.toThrow('serial init failed');

    expect(serialConnCloseMock).toHaveBeenCalledTimes(1);
    expect(result.current.state.status).toBe('disconnected');
  });

  it('connect serial maps a radio that never answers to the no-answer key', async () => {
    const port = makeMockSerialPort('silent-port');
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        requestPort: vi.fn().mockResolvedValue(port),
      },
    });
    // meshcore.js getSelfInfo rejects with no value when the radio never answers.
    serialConnGetSelfInfoMock.mockRejectedValue(undefined);

    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { result } = renderHook(() => useMeshcoreRuntime());

    await expect(
      act(async () => {
        await result.current.connect('serial');
      }),
    ).rejects.toThrow('meshcore.errors.serialNoAnswer');
    consoleWarnSpy.mockRestore();
  });
});
