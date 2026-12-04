// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SERIAL_DEASSERT_CONTROL_LINES_KEY } from './serialControlLinesPref';
import {
  attachSerialServiceDisconnectListener,
  clearPersistedSerialPortIdentity,
  deassertSerialControlLines,
  forgetGrantedSerialPortBestEffort,
  openSerialPortWithTimeout,
  SERIAL_OPEN_TIMEOUT_MS,
  serialPortMatchesPersistedIdentity,
  SILABS_USB_VENDOR_ID,
  withSerialTransportTimeout,
} from './serialPortRecovery';
import { LAST_SERIAL_PORT_KEY, LAST_SERIAL_PORT_SIGNATURE_KEY } from './serialPortSignature';

function setPlatform(platform: 'linux' | 'darwin' | 'win32'): void {
  vi.stubGlobal('electronAPI', { getPlatform: () => platform });
}

describe('serialPortRecovery', () => {
  const storage = new Map<string, string>();

  beforeEach(() => {
    vi.useFakeTimers();
    setPlatform('win32');
    storage.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
      clear: () => {
        storage.clear();
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('openSerialPortWithTimeout rejects when open hangs', async () => {
    const port = {
      open: vi.fn(() => new Promise<void>(() => {})),
      getInfo: () => ({}),
    } as unknown as SerialPort;

    const openPromise = openSerialPortWithTimeout(port, 115200, 'test open');
    const rejection = expect(openPromise).rejects.toThrow(/test open timed out/);
    await vi.advanceTimersByTimeAsync(SERIAL_OPEN_TIMEOUT_MS);
    await rejection;
  });

  it('closes a port whose open() resolves after the timeout', async () => {
    let finishOpen: (() => void) | undefined;
    const close = vi.fn().mockResolvedValue(undefined);
    const cancel = vi.fn().mockResolvedValue(undefined);
    const port = {
      readable: null as ReadableStream | null,
      writable: null as WritableStream | null,
      close,
      open: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finishOpen = () => {
              port.readable = { cancel } as unknown as ReadableStream;
              port.writable = {
                abort: vi.fn().mockResolvedValue(undefined),
              } as unknown as WritableStream;
              resolve();
            };
          }),
      ),
      getInfo: () => ({ usbVendorId: 0x303a }),
    } as unknown as SerialPort & {
      readable: ReadableStream | null;
      writable: WritableStream | null;
    };

    const openPromise = openSerialPortWithTimeout(port, 115200, 'late open');
    const rejection = expect(openPromise).rejects.toThrow(/late open timed out/);
    await vi.advanceTimersByTimeAsync(SERIAL_OPEN_TIMEOUT_MS);
    await rejection;
    expect(close).not.toHaveBeenCalled();
    finishOpen?.();
    for (let i = 0; i < 8; i += 1) {
      await Promise.resolve();
    }
    expect(close).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalled();
  });

  it('openSerialPortWithTimeout deasserts DTR/RTS only for Silicon Labs CP210x', async () => {
    const setSignals = vi.fn().mockResolvedValue(undefined);
    const port = {
      open: vi.fn().mockResolvedValue(undefined),
      getInfo: () => ({ usbVendorId: SILABS_USB_VENDOR_ID, usbProductId: 0xea60 }),
      setSignals,
    } as unknown as SerialPort;

    await openSerialPortWithTimeout(port, 115200, 'cp210x open');
    expect(setSignals).toHaveBeenCalledWith({
      dataTerminalReady: false,
      requestToSend: false,
    });
  });

  it.each(['linux', 'darwin'] as const)(
    'openSerialPortWithTimeout never deasserts DTR/RTS on %s (#1651)',
    async (platform) => {
      setPlatform(platform);
      const setSignals = vi.fn().mockResolvedValue(undefined);
      const port = {
        open: vi.fn().mockResolvedValue(undefined),
        getInfo: () => ({ usbVendorId: SILABS_USB_VENDOR_ID, usbProductId: 0xea60 }),
        setSignals,
      } as unknown as SerialPort;

      await openSerialPortWithTimeout(port, 115200, 'cp210x open');
      expect(setSignals).not.toHaveBeenCalled();
    },
  );

  it('openSerialPortWithTimeout skips setSignals on win32 when the user turned it off', async () => {
    storage.set(SERIAL_DEASSERT_CONTROL_LINES_KEY, '0');
    const setSignals = vi.fn().mockResolvedValue(undefined);
    const port = {
      open: vi.fn().mockResolvedValue(undefined),
      getInfo: () => ({ usbVendorId: SILABS_USB_VENDOR_ID, usbProductId: 0xea60 }),
      setSignals,
    } as unknown as SerialPort;

    await openSerialPortWithTimeout(port, 115200, 'cp210x open');
    expect(setSignals).not.toHaveBeenCalled();
  });

  it('openSerialPortWithTimeout skips setSignals for non-CP210x VID', async () => {
    const setSignals = vi.fn().mockResolvedValue(undefined);
    const port = {
      open: vi.fn().mockResolvedValue(undefined),
      getInfo: () => ({ usbVendorId: 0x303a, usbProductId: 0x1001 }),
      setSignals,
    } as unknown as SerialPort;

    await openSerialPortWithTimeout(port, 115200, 'espressif open');
    expect(setSignals).not.toHaveBeenCalled();
  });

  it('openSerialPortWithTimeout skips setSignals when usbVendorId is missing', async () => {
    const setSignals = vi.fn().mockResolvedValue(undefined);
    const port = {
      open: vi.fn().mockResolvedValue(undefined),
      getInfo: () => ({}),
      setSignals,
    } as unknown as SerialPort;

    await openSerialPortWithTimeout(port, 115200, 'unknown open');
    expect(setSignals).not.toHaveBeenCalled();
  });

  it('deassertSerialControlLines soft-fails when setSignals rejects on CP210x', async () => {
    const setSignals = vi.fn().mockRejectedValue(new Error('signals unsupported'));
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const port = {
      getInfo: () => ({ usbVendorId: SILABS_USB_VENDOR_ID }),
      setSignals,
    } as unknown as SerialPort;

    await expect(deassertSerialControlLines(port)).resolves.toBeUndefined();
    expect(setSignals).toHaveBeenCalled();
    debug.mockRestore();
  });

  it('deassertSerialControlLines soft-fails when setSignals hangs on CP210x', async () => {
    vi.useFakeTimers();
    try {
      const setSignals = vi.fn(() => new Promise<void>(() => {}));
      const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
      const port = {
        getInfo: () => ({ usbVendorId: SILABS_USB_VENDOR_ID }),
        setSignals,
      } as unknown as SerialPort;

      const pending = deassertSerialControlLines(port);
      await vi.advanceTimersByTimeAsync(SERIAL_OPEN_TIMEOUT_MS);
      await expect(pending).resolves.toBeUndefined();
      expect(setSignals).toHaveBeenCalled();
      debug.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('withSerialTransportTimeout resolves when promise settles in time', async () => {
    await expect(withSerialTransportTimeout(Promise.resolve('ok'), 'transport')).resolves.toBe(
      'ok',
    );
  });

  it('clearPersistedSerialPortIdentity removes stored keys', () => {
    localStorage.setItem(LAST_SERIAL_PORT_KEY, 'p1');
    localStorage.setItem(LAST_SERIAL_PORT_SIGNATURE_KEY, '{"usbVendorId":1}');
    clearPersistedSerialPortIdentity();
    expect(localStorage.getItem(LAST_SERIAL_PORT_KEY)).toBeNull();
    expect(localStorage.getItem(LAST_SERIAL_PORT_SIGNATURE_KEY)).toBeNull();
  });

  it('serialPortMatchesPersistedIdentity matches portId', () => {
    localStorage.setItem(LAST_SERIAL_PORT_KEY, 'port-a');
    const port = {
      portId: 'port-a',
      getInfo: () => ({}),
    } as SerialPort & { portId: string };
    expect(serialPortMatchesPersistedIdentity(port)).toBe(true);
  });

  it('forgetGrantedSerialPortBestEffort calls forget when port exposes it', async () => {
    const forget = vi.fn().mockResolvedValue(undefined);
    await forgetGrantedSerialPortBestEffort({ forget } as unknown as SerialPort);
    expect(forget).toHaveBeenCalledTimes(1);
  });

  it('escalateSerialReconnectExhaustion skips forget when forgetPort is false', async () => {
    const { escalateSerialReconnectExhaustion } = await import('./serialPortRecovery');
    localStorage.setItem(LAST_SERIAL_PORT_KEY, 'port-a');
    localStorage.setItem(LAST_SERIAL_PORT_SIGNATURE_KEY, '{"usbVendorId":1}');
    const forget = vi.fn().mockResolvedValue(undefined);
    await escalateSerialReconnectExhaustion({ forget } as unknown as SerialPort, {
      forgetPort: false,
    });
    expect(forget).not.toHaveBeenCalled();
    expect(localStorage.getItem(LAST_SERIAL_PORT_KEY)).toBeNull();
    expect(localStorage.getItem(LAST_SERIAL_PORT_SIGNATURE_KEY)).toBeNull();
  });

  it('escalateSerialReconnectExhaustion forgets the port by default', async () => {
    const { escalateSerialReconnectExhaustion } = await import('./serialPortRecovery');
    const forget = vi.fn().mockResolvedValue(undefined);
    await escalateSerialReconnectExhaustion({ forget } as unknown as SerialPort);
    expect(forget).toHaveBeenCalledTimes(1);
  });

  it('attachSerialServiceDisconnectListener invokes handler on disconnect', () => {
    const port = { close: vi.fn() } as unknown as SerialPort;
    const handler = vi.fn();
    const remove = vi.fn();
    const addEventListener = vi.fn();
    Object.defineProperty(navigator, 'serial', {
      configurable: true,
      value: { addEventListener, removeEventListener: remove },
    });

    const cleanup = attachSerialServiceDisconnectListener(handler);
    expect(addEventListener).toHaveBeenCalledWith('disconnect', expect.any(Function));

    const listener = addEventListener.mock.calls[0][1] as (event: Event) => void;
    listener({ target: port } as unknown as Event);
    expect(handler).toHaveBeenCalledWith(port);

    cleanup();
    expect(remove).toHaveBeenCalledWith('disconnect', listener);
  });
});
