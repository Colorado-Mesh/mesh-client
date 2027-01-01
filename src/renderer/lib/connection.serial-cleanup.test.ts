import type { MeshDevice } from '@meshtastic/core';
import { TransportWebSerial } from '@meshtastic/transport-web-serial';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  closeSerialPortIfOpen,
  createConnection,
  reconnectSerial,
  safeDisconnect,
} from './connection';
import {
  MESHTASTIC_LATE_CONFIGURE_RETRYABLE_SWALLOW_MS,
  resetMeshtasticLateConfigureRetryableSwallowForTests,
  shouldSwallowLateMeshtasticConfigureRetryableRejection,
} from './meshtastic/meshtasticConfigureRetry';
import { SERIAL_OPEN_TIMEOUT_MS } from './serialPortRecovery';

vi.mock('@meshtastic/transport-web-serial', () => ({
  TransportWebSerial: {
    createFromPort: vi.fn(),
    create: vi.fn(),
  },
}));

vi.mock('./serialPortClaim', () => ({
  withExclusiveSerialPortClaim: vi.fn(
    async (_protocol: string, _port: SerialPort, open: () => Promise<unknown>) => open(),
  ),
  beginExclusiveSerialClaim: vi.fn(() => Promise.resolve(() => {})),
  releaseConflictingSerialSessionsUnlocked: vi.fn().mockResolvedValue(undefined),
  getLastClaimedSerialPort: vi.fn(() => null),
  logLoraSerialConnectedSnapshot: vi.fn(),
  publishSerialOpenHold: vi.fn(),
}));

import { withExclusiveSerialPortClaim } from './serialPortClaim';

interface MockSerialPort {
  portId?: string;
  readable: ReadableStream | null;
  writable: WritableStream | null;
  close: ReturnType<typeof vi.fn>;
  getInfo: ReturnType<typeof vi.fn>;
  setSignals: ReturnType<typeof vi.fn>;
}

function makeMockSerialPort(overrides: Partial<MockSerialPort> = {}): MockSerialPort {
  return {
    portId: 'port-1',
    readable: new ReadableStream(),
    writable: new WritableStream(),
    close: vi.fn().mockResolvedValue(undefined),
    getInfo: vi.fn().mockReturnValue({ usbVendorId: 0x1234, usbProductId: 0x5678 }),
    setSignals: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('connection serial cleanup', () => {
  const originalSerial = navigator.serial;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
  });

  afterEach(() => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: originalSerial,
    });
  });

  it('closeSerialPortIfOpen closes port when streams are active', async () => {
    const port = makeMockSerialPort();
    await closeSerialPortIfOpen(port as unknown as SerialPort);
    expect(port.close).toHaveBeenCalledTimes(1);
  });

  it('closeSerialPortIfOpen cancels readable and aborts writable before close', async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    const abort = vi.fn().mockResolvedValue(undefined);
    const port = makeMockSerialPort({
      readable: { cancel } as unknown as ReadableStream,
      writable: { abort } as unknown as WritableStream,
    });
    await closeSerialPortIfOpen(port as unknown as SerialPort);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(port.close).toHaveBeenCalledTimes(1);
  });

  it('closeSerialPortIfOpen skips close when port is already closed', async () => {
    const port = makeMockSerialPort({ readable: null, writable: null });
    await closeSerialPortIfOpen(port as unknown as SerialPort);
    expect(port.close).not.toHaveBeenCalled();
  });

  it('closeSerialPortIfOpen swallows close rejection when streams stay locked', async () => {
    const port = makeMockSerialPort({
      close: vi
        .fn()
        .mockRejectedValue(new DOMException('Cannot cancel a locked stream', 'InvalidStateError')),
    });
    await expect(closeSerialPortIfOpen(port as unknown as SerialPort)).resolves.toBeUndefined();
    expect(port.close).toHaveBeenCalledTimes(1);
  });

  it('reconnectSerial releases conflicts then closes before createFromPort', async () => {
    const port = makeMockSerialPort({ portId: 'saved-port' });
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: {
        getPorts: vi.fn().mockResolvedValue([port]),
      },
    });
    localStorage.setItem('mesh-client:lastSerialPort', 'saved-port');
    vi.mocked(TransportWebSerial.createFromPort).mockResolvedValue({
      toDevice: new WritableStream(),
      fromDevice: new ReadableStream(),
    } as Awaited<ReturnType<typeof TransportWebSerial.createFromPort>>);

    let releaseResolve: (() => void) | undefined;
    const releasePending = new Promise<void>((resolve) => {
      releaseResolve = resolve;
    });
    vi.mocked(withExclusiveSerialPortClaim).mockImplementationOnce(
      async (_protocol, _port, open) => {
        await releasePending;
        return open();
      },
    );

    const reconnectPromise = reconnectSerial('saved-port', { reopen: true });
    await vi.waitFor(() => {
      expect(withExclusiveSerialPortClaim).toHaveBeenCalledWith(
        'meshtastic',
        port,
        expect.any(Function),
        { reopen: true },
      );
    });
    expect(port.close).not.toHaveBeenCalled();
    expect(TransportWebSerial.createFromPort).not.toHaveBeenCalled();
    releaseResolve?.();
    await reconnectPromise;

    expect(port.close).toHaveBeenCalledTimes(1);
    expect(TransportWebSerial.createFromPort).toHaveBeenCalledWith(port, 115200);
    // Non-Silabs VID — CP210x DTR gate must not call setSignals.
    expect(port.setSignals).not.toHaveBeenCalled();
  });

  it.each([
    { platform: 'win32', pref: undefined, expectDeassert: true },
    { platform: 'win32', pref: '0', expectDeassert: false },
    { platform: 'linux', pref: undefined, expectDeassert: false },
    { platform: 'darwin', pref: undefined, expectDeassert: false },
  ] as const)(
    'reconnectSerial Silicon Labs CP210x on $platform (pref=$pref) deassert=$expectDeassert',
    async ({ platform, pref, expectDeassert }) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      if (pref !== undefined) localStorage.setItem('mesh-client:serialDeassertControlLines', pref);
      const port = makeMockSerialPort({
        portId: 'saved-port',
        getInfo: vi.fn().mockReturnValue({ usbVendorId: 0x10c4, usbProductId: 0xea60 }),
      });
      Object.defineProperty(navigator, 'serial', {
        configurable: true,
        value: {
          getPorts: vi.fn().mockResolvedValue([port]),
        },
      });
      localStorage.setItem('mesh-client:lastSerialPort', 'saved-port');
      vi.mocked(TransportWebSerial.createFromPort).mockResolvedValue({
        toDevice: new WritableStream(),
        fromDevice: new ReadableStream(),
      } as Awaited<ReturnType<typeof TransportWebSerial.createFromPort>>);

      await reconnectSerial('saved-port');
      if (expectDeassert) {
        expect(port.setSignals).toHaveBeenCalledWith({
          dataTerminalReady: false,
          requestToSend: false,
        });
      } else {
        expect(port.setSignals).not.toHaveBeenCalled();
      }
    },
  );

  it('reconnectSerial rejects when createFromPort hangs past serial open timeout', async () => {
    vi.useFakeTimers();
    try {
      const port = makeMockSerialPort({ portId: 'saved-port' });
      Object.defineProperty(navigator, 'serial', {
        configurable: true,
        value: {
          getPorts: vi.fn().mockResolvedValue([port]),
        },
      });
      localStorage.setItem('mesh-client:lastSerialPort', 'saved-port');
      vi.mocked(TransportWebSerial.createFromPort).mockImplementation(() => new Promise(() => {}));

      const reconnectPromise = reconnectSerial('saved-port');
      const rejection = expect(reconnectPromise).rejects.toThrow(
        /Meshtastic serial reconnect timed out/,
      );
      await vi.advanceTimersByTimeAsync(SERIAL_OPEN_TIMEOUT_MS);
      await rejection;
    } finally {
      vi.useRealTimers();
    }
  });

  it('createConnection serial does not time out while requestPort is still pending', async () => {
    vi.useFakeTimers();
    try {
      const port = makeMockSerialPort({ portId: 'picked' });
      let resolvePort: ((value: SerialPort) => void) | undefined;
      const portPending = new Promise<SerialPort>((resolve) => {
        resolvePort = resolve;
      });
      Object.defineProperty(navigator, 'serial', {
        configurable: true,
        value: {
          requestPort: vi.fn().mockReturnValue(portPending),
        },
      });
      vi.mocked(TransportWebSerial.create).mockImplementation(async () => {
        await navigator.serial!.requestPort({ filters: [] });
        return {
          toDevice: new WritableStream(),
          fromDevice: new ReadableStream(),
        } as Awaited<ReturnType<typeof TransportWebSerial.create>>;
      });

      const connectPromise = createConnection('serial');
      await vi.advanceTimersByTimeAsync(SERIAL_OPEN_TIMEOUT_MS + 5_000);
      resolvePort?.(port as unknown as SerialPort);
      await expect(connectPromise).resolves.toBeTruthy();
      expect(TransportWebSerial.create).toHaveBeenCalled();
      // Default mock VID is non-Silabs — create path must not deassert.
      expect(port.setSignals).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('disconnects a TransportWebSerial.create that resolves after the open timeout', async () => {
    vi.useFakeTimers();
    try {
      const port = makeMockSerialPort({ readable: null, writable: null });
      const disconnect = vi.fn().mockResolvedValue(undefined);
      let finishCreate: (() => void) | undefined;
      Object.defineProperty(navigator, 'serial', {
        configurable: true,
        value: {
          requestPort: vi.fn().mockResolvedValue(port),
        },
      });
      vi.mocked(TransportWebSerial.create).mockImplementation(async () => {
        await navigator.serial!.requestPort({ filters: [] });
        return await new Promise((resolve) => {
          finishCreate = () => {
            resolve({
              toDevice: new WritableStream(),
              fromDevice: new ReadableStream(),
              disconnect,
            } as unknown as Awaited<ReturnType<typeof TransportWebSerial.create>>);
          };
        });
      });

      const pending = createConnection('serial');
      const rejection = expect(pending).rejects.toThrow(/Serial connection timed out/);
      await vi.advanceTimersByTimeAsync(SERIAL_OPEN_TIMEOUT_MS);
      await rejection;
      expect(disconnect).not.toHaveBeenCalled();
      finishCreate?.();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      expect(disconnect).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    { platform: 'win32', pref: undefined, expectDeassert: true },
    { platform: 'win32', pref: '0', expectDeassert: false },
    { platform: 'linux', pref: undefined, expectDeassert: false },
    { platform: 'darwin', pref: undefined, expectDeassert: false },
  ] as const)(
    'createConnection serial Silicon Labs CP210x on $platform (pref=$pref) deassert=$expectDeassert',
    async ({ platform, pref, expectDeassert }) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      if (pref !== undefined) localStorage.setItem('mesh-client:serialDeassertControlLines', pref);
      const port = makeMockSerialPort({
        portId: 'cp210x',
        getInfo: vi.fn().mockReturnValue({ usbVendorId: 0x10c4, usbProductId: 0xea60 }),
      });
      Object.defineProperty(navigator, 'serial', {
        configurable: true,
        value: {
          requestPort: vi.fn().mockResolvedValue(port),
        },
      });
      vi.mocked(TransportWebSerial.create).mockImplementation(async () => {
        await navigator.serial!.requestPort({ filters: [] });
        return {
          toDevice: new WritableStream(),
          fromDevice: new ReadableStream(),
        } as Awaited<ReturnType<typeof TransportWebSerial.create>>;
      });

      await expect(createConnection('serial')).resolves.toBeTruthy();
      if (expectDeassert) {
        expect(port.setSignals).toHaveBeenCalledWith({
          dataTerminalReady: false,
          requestToSend: false,
        });
      } else {
        expect(port.setSignals).not.toHaveBeenCalled();
      }
    },
  );

  it('safeDisconnect closes underlying serial port after device.disconnect', async () => {
    const port = makeMockSerialPort();
    const fromDevice = new ReadableStream();
    const cancelSpy = vi.spyOn(fromDevice, 'cancel');
    const device = {
      disconnect: vi.fn().mockResolvedValue(undefined),
      complete: vi.fn(),
      transport: { port, fromDevice, toDevice: new WritableStream() },
    } as unknown as MeshDevice;

    await safeDisconnect(device);

    expect(device.disconnect).toHaveBeenCalledTimes(1);
    expect(cancelSpy).toHaveBeenCalled();
    expect(port.close).toHaveBeenCalledTimes(1);
    expect(device.complete).toHaveBeenCalledTimes(1);
  });

  it('safeDisconnect sends ToRadio.disconnect before device.disconnect for serial', async () => {
    const port = makeMockSerialPort();
    const callOrder: string[] = [];
    const toDevice = new WritableStream<Uint8Array>({
      write() {
        callOrder.push('toRadioDisconnect');
      },
    });
    const device = {
      disconnect: vi.fn().mockImplementation(() => {
        callOrder.push('device.disconnect');
        return Promise.resolve();
      }),
      complete: vi.fn(),
      transport: { port, fromDevice: new ReadableStream(), toDevice },
    } as unknown as MeshDevice;

    await safeDisconnect(device);

    expect(callOrder).toEqual(['toRadioDisconnect', 'device.disconnect']);
  });

  it('safeDisconnect skips ToRadio.disconnect when transport is not serial', async () => {
    const write = vi.fn();
    const toDevice = new WritableStream<Uint8Array>({ write });
    const device = {
      disconnect: vi.fn().mockResolvedValue(undefined),
      complete: vi.fn(),
      transport: { toDevice, fromDevice: new ReadableStream() },
    } as unknown as MeshDevice;

    await safeDisconnect(device);

    expect(write).not.toHaveBeenCalled();
    expect(device.disconnect).toHaveBeenCalledTimes(1);
  });

  it('safeDisconnect closes TransportWebSerial connection field', async () => {
    const port = makeMockSerialPort();
    const device = {
      disconnect: vi.fn().mockResolvedValue(undefined),
      complete: vi.fn(),
      transport: { connection: port, toDevice: new WritableStream() },
    } as unknown as MeshDevice;

    await safeDisconnect(device);

    expect(port.close).toHaveBeenCalledTimes(1);
  });

  it('safeDisconnect falls back to transport.disconnect() when device.disconnect() throws (HTTP/TCP regression)', async () => {
    // Regression: MeshDevice.disconnect() can throw before reaching its own
    // `await this.transport.disconnect()` call (e.g. "Cannot cancel a locked stream").
    // For HTTP/TCP transports there is no explicit fallback teardown (unlike serial's
    // closeSerialPortIfOpen below), so the underlying polling interval / TCP socket was
    // left orphaned until the next connect's defensive cleanup. safeDisconnect must call
    // transport.disconnect() itself in that case.
    const transportDisconnect = vi.fn().mockResolvedValue(undefined);
    const device = {
      disconnect: vi.fn().mockRejectedValue(new Error('Cannot cancel a locked stream')),
      complete: vi.fn(),
      transport: {
        toDevice: new WritableStream(),
        fromDevice: new ReadableStream(),
        disconnect: transportDisconnect,
      },
    } as unknown as MeshDevice;

    await safeDisconnect(device);

    expect(transportDisconnect).toHaveBeenCalledTimes(1);
    expect(device.complete).toHaveBeenCalledTimes(1);
  });

  it('safeDisconnect arms the late-configure swallow window before device.disconnect()', async () => {
    vi.useFakeTimers();
    try {
      resetMeshtasticLateConfigureRetryableSwallowForTests();
      const packetGoneError = new Error('Packet does not exist');
      // device.disconnect() clears the SDK queue, so its in-flight sends reject with this
      // error; assert the swallow window is already armed when disconnect() is invoked.
      const armedAtDisconnect = { value: false };
      const device = {
        disconnect: vi.fn().mockImplementation(() => {
          armedAtDisconnect.value =
            shouldSwallowLateMeshtasticConfigureRetryableRejection(packetGoneError);
          return Promise.resolve();
        }),
        complete: vi.fn(),
        transport: undefined,
      } as unknown as MeshDevice;

      await safeDisconnect(device);

      expect(armedAtDisconnect.value).toBe(true);
      expect(shouldSwallowLateMeshtasticConfigureRetryableRejection(packetGoneError)).toBe(true);

      vi.advanceTimersByTime(MESHTASTIC_LATE_CONFIGURE_RETRYABLE_SWALLOW_MS + 1);
      expect(shouldSwallowLateMeshtasticConfigureRetryableRejection(packetGoneError)).toBe(false);
    } finally {
      resetMeshtasticLateConfigureRetryableSwallowForTests();
      vi.useRealTimers();
    }
  });

  it('safeDisconnect treats undefined transport close as benign during disconnect', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const device = {
      disconnect: vi
        .fn()
        .mockRejectedValue(new Error("Cannot read properties of undefined (reading 'close')")),
      complete: vi.fn(),
      transport: undefined,
    } as unknown as MeshDevice;

    await safeDisconnect(device);

    expect(warn).not.toHaveBeenCalled();
    expect(device.complete).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
