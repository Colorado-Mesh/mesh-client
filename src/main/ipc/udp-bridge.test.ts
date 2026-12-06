// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { FakeSocket, sockets } = vi.hoisted(() => {
  const sockets: FakeSocket[] = [];
  class FakeSocket {
    private readonly listeners = new Map<string, ((...args: unknown[]) => void)[]>();
    bindPort: number | null = null;
    readonly bind = vi.fn((port: number, cb?: () => void) => {
      this.bindPort = port;
      cb?.();
    });
    connected: { port: number; host: string } | null = null;
    readonly connect = vi.fn((port: number, host: string, cb?: () => void) => {
      this.connected = { port, host };
      cb?.();
    });
    readonly send = vi.fn((...args: unknown[]) => {
      // Connected: send(msg, cb) — unconnected: send(msg, port, host, cb)
      const cb = args[args.length - 1];
      if (typeof cb === 'function') {
        (cb as (err?: Error | null) => void)(null);
      }
    });
    readonly close = vi.fn(() => {
      this.emit('close');
    });
    readonly once = vi.fn((event: string, fn: (...args: unknown[]) => void) => {
      this.on(event, fn);
      return this;
    });
    readonly removeAllListeners = vi.fn((event?: string) => {
      if (event) this.listeners.delete(event);
      else this.listeners.clear();
      return this;
    });

    constructor() {
      sockets.push(this);
    }

    on(event: string, fn: (...args: unknown[]) => void): this {
      const list = this.listeners.get(event) ?? [];
      list.push(fn);
      this.listeners.set(event, list);
      return this;
    }

    emit(event: string, ...args: unknown[]): boolean {
      for (const fn of this.listeners.get(event) ?? []) fn(...args);
      return true;
    }
  }
  return { FakeSocket, sockets };
});

vi.mock('node:dgram', () => ({
  default: {
    createSocket: () => new FakeSocket(),
  },
}));

vi.mock('node:dns', () => ({
  default: {
    promises: {
      lookup: vi.fn(() => Promise.resolve({ address: '192.168.1.20', family: 4 })),
    },
  },
}));

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
}));

vi.mock('../validate-ipc-sender', () => ({
  assertIpcSender: vi.fn(),
}));

vi.mock('../log-service', () => ({
  sanitizeLogMessage: (value: string) => value,
}));

import type { IpcMainInvokeEvent } from 'electron';
import { ipcMain } from 'electron';

import { MESHCOM_EXTUDP_PORT } from '../../shared/meshcomConstants';
import { assertIpcSender } from '../validate-ipc-sender';
import {
  createUdpBridge,
  registerUdpBridgeIpcHandlers,
  UDP_BRIDGE_INBOUND_MAX_BYTES,
  UDP_BRIDGE_INBOUND_RATE_MAX,
  UDP_BRIDGE_INBOUND_RATE_WINDOW_MS,
  UDP_BRIDGE_WRITE_MAX_BYTES,
} from './udp-bridge';

const event = {} as IpcMainInvokeEvent;
const validateHost = (host: unknown): asserts host is string => {
  if (typeof host !== 'string' || !host) throw new Error('Invalid host');
};

describe('createUdpBridge', () => {
  beforeEach(() => {
    sockets.length = 0;
    vi.mocked(assertIpcSender).mockClear();
  });

  afterEach(() => {
    sockets.length = 0;
  });

  it('connect binds EXTUDP port and write sends to remote:1799', async () => {
    const send = vi.fn();
    const bridge = createUdpBridge({
      getMainWindow: () =>
        ({
          webContents: { send },
        }) as never,
      validateHost,
    });

    await bridge.connect(event, 'radio.local');
    expect(assertIpcSender).toHaveBeenCalledWith(event, 'meshcom:udp-connect');
    expect(sockets).toHaveLength(1);
    expect(sockets[0].bindPort).toBe(MESHCOM_EXTUDP_PORT);
    expect(sockets[0].connect).toHaveBeenCalledWith(MESHCOM_EXTUDP_PORT, '192.168.1.20');
    expect(sockets[0].connected).toEqual({ port: MESHCOM_EXTUDP_PORT, host: '192.168.1.20' });

    await bridge.write(event, [0x7b, 0x7d]);
    // Connected sockets must omit port/host (ERR_SOCKET_DGRAM_IS_CONNECTED otherwise).
    expect(sockets[0].send).toHaveBeenCalledWith(Buffer.from([0x7b, 0x7d]), expect.any(Function));

    const msgHandler = sockets[0];
    msgHandler.emit('message', Buffer.from('{"type":"msg"}'), {
      address: '192.168.1.20',
      port: MESHCOM_EXTUDP_PORT,
    });
    expect(send).toHaveBeenCalledWith(
      'meshcom:udp-data',
      new Uint8Array(Buffer.from('{"type":"msg"}')),
    );
  });

  it('drops inbound datagrams over the EXTUDP protocol size cap', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    const send = vi.fn();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const bridge = createUdpBridge({
        getMainWindow: () =>
          ({
            webContents: { send },
          }) as never,
        validateHost,
      });
      await bridge.connect(event, '192.168.1.10');
      const sock = sockets[0];
      const oversized = Buffer.alloc(UDP_BRIDGE_INBOUND_MAX_BYTES + 1, 0x41);
      const emitOversized = () =>
        sock.emit('message', oversized, {
          address: '192.168.1.10',
          port: MESHCOM_EXTUDP_PORT,
        });
      // First drop logs; two more in the same window are suppressed.
      emitOversized();
      emitOversized();
      emitOversized();
      expect(send).not.toHaveBeenCalled();
      expect(
        warn.mock.calls.filter((c) => String(c[0] ?? '').includes('oversized datagram')),
      ).toHaveLength(1);

      // Next window's first drop summarizes the prior suppressed count (+2) plus itself.
      vi.advanceTimersByTime(UDP_BRIDGE_INBOUND_RATE_WINDOW_MS);
      emitOversized();
      const oversizedLogs = warn.mock.calls.filter((c) =>
        String(c[0] ?? '').includes('oversized datagram'),
      );
      expect(oversizedLogs).toHaveLength(2);
      // Format: '[IPC] %s oversized … +%d dropped', channel, maxBytes, suppressedCount
      expect(oversizedLogs[1]?.[3]).toBe(3);
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it('rate-limits configured-peer IPC fan-out under datagram flood', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    const send = vi.fn();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const bridge = createUdpBridge({
        getMainWindow: () =>
          ({
            webContents: { send },
          }) as never,
        validateHost,
      });
      await bridge.connect(event, '192.168.1.10');
      const sock = sockets[0];
      const payload = Buffer.from('{"type":"msg","src":"A-1","dst":"*","msg":"x"}');
      for (let i = 0; i < UDP_BRIDGE_INBOUND_RATE_MAX + 40; i++) {
        sock.emit('message', payload, {
          address: '192.168.1.10',
          port: MESHCOM_EXTUDP_PORT,
        });
      }
      expect(send).toHaveBeenCalledTimes(UDP_BRIDGE_INBOUND_RATE_MAX);
      expect(warn.mock.calls.some((c) => String(c[0] ?? '').includes('rate-limited'))).toBe(true);
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it('recovers inbound rate quota after a backward wall-clock jump', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    const send = vi.fn();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const bridge = createUdpBridge({
        getMainWindow: () =>
          ({
            webContents: { send },
          }) as never,
        validateHost,
      });
      await bridge.connect(event, '192.168.1.10');
      const sock = sockets[0];
      const payload = Buffer.from('{"type":"msg","src":"A-1","dst":"*","msg":"x"}');
      for (let i = 0; i < UDP_BRIDGE_INBOUND_RATE_MAX; i++) {
        sock.emit('message', payload, {
          address: '192.168.1.10',
          port: MESHCOM_EXTUDP_PORT,
        });
      }
      expect(send).toHaveBeenCalledTimes(UDP_BRIDGE_INBOUND_RATE_MAX);

      // NTP/sleep can move wall clock backward; quota must not stay blocked.
      vi.setSystemTime(1_700_000_000_000 - 5_000);
      sock.emit('message', payload, {
        address: '192.168.1.10',
        port: MESHCOM_EXTUDP_PORT,
      });
      expect(send).toHaveBeenCalledTimes(UDP_BRIDGE_INBOUND_RATE_MAX + 1);
      expect(warn.mock.calls.some((c) => String(c[0] ?? '').includes('rate-limited'))).toBe(false);
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it('resets inbound rate quota on disconnect→reconnect within the same window', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    const send = vi.fn();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const bridge = createUdpBridge({
        getMainWindow: () =>
          ({
            webContents: { send },
          }) as never,
        validateHost,
      });
      await bridge.connect(event, '192.168.1.10');
      const firstSock = sockets[0];
      const payload = Buffer.from('{"type":"msg","src":"A-1","dst":"*","msg":"x"}');
      for (let i = 0; i < UDP_BRIDGE_INBOUND_RATE_MAX; i++) {
        firstSock.emit('message', payload, {
          address: '192.168.1.10',
          port: MESHCOM_EXTUDP_PORT,
        });
      }
      expect(send).toHaveBeenCalledTimes(UDP_BRIDGE_INBOUND_RATE_MAX);

      bridge.disconnect(event);
      await bridge.connect(event, '192.168.1.10');
      const secondSock = sockets[1];
      secondSock.emit('message', payload, {
        address: '192.168.1.10',
        port: MESHCOM_EXTUDP_PORT,
      });
      expect(send).toHaveBeenCalledTimes(UDP_BRIDGE_INBOUND_RATE_MAX + 1);
      expect(warn.mock.calls.some((c) => String(c[0] ?? '').includes('rate-limited'))).toBe(false);
    } finally {
      warn.mockRestore();
      vi.useRealTimers();
    }
  });

  it('rate-limits rejected-peer debug logs under datagram flood', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const bridge = createUdpBridge({
      getMainWindow: () =>
        ({
          webContents: { send: vi.fn() },
        }) as never,
      validateHost,
    });
    await bridge.connect(event, '192.168.1.10');
    const sock = sockets[0];
    for (let i = 0; i < 50; i++) {
      sock.emit('message', Buffer.from('x'), {
        address: '10.0.0.99',
        port: MESHCOM_EXTUDP_PORT,
      });
    }
    const ignoreLogs = debug.mock.calls.filter(
      (c) => c[1] === 'meshcom:udp-data' && c[2] === 'ignore from',
    );
    expect(ignoreLogs.length).toBe(1);
    debug.mockRestore();
  });

  it('rejects oversized writes', async () => {
    const bridge = createUdpBridge({
      getMainWindow: () => null,
      validateHost,
    });
    await bridge.connect(event, '127.0.0.1');
    await expect(
      bridge.write(event, new Array(UDP_BRIDGE_WRITE_MAX_BYTES + 1).fill(1)),
    ).rejects.toThrow(/oversized/);
  });
});

describe('createUdpBridge link meter', () => {
  beforeEach(() => {
    sockets.length = 0;
    vi.mocked(assertIpcSender).mockClear();
  });

  const makeBridge = () =>
    createUdpBridge({
      getMainWindow: () => ({ webContents: { send: vi.fn() } }) as never,
      validateHost,
    });
  const peer = { address: '192.168.1.20', port: MESHCOM_EXTUDP_PORT };

  it('reports null before any connect and checks the IPC sender', () => {
    const bridge = makeBridge();
    expect(bridge.linkMeter(event)).toEqual({ rttMs: null });
    expect(assertIpcSender).toHaveBeenCalledWith(event, 'meshcom:udp-link-meter');
  });

  it('samples write→first-datagram latency, then clears on disconnect', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_700_000_000_000);
      const bridge = makeBridge();
      await bridge.connect(event, 'radio.local');
      expect(bridge.linkMeter(event)).toEqual({ rttMs: null });

      await bridge.write(event, [0x7b, 0x7d]);
      vi.advanceTimersByTime(120);
      sockets[0].emit('message', Buffer.from('{}'), peer);
      expect(bridge.linkMeter(event).rttMs).toBe(120);

      bridge.disconnect(event);
      expect(bridge.linkMeter(event)).toEqual({ rttMs: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it('never reports a stale sample from a previous session after reconnect', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_700_000_000_000);
      const bridge = makeBridge();
      await bridge.connect(event, 'radio.local');
      await bridge.write(event, [1]);
      vi.advanceTimersByTime(50);
      sockets[0].emit('message', Buffer.from('{}'), peer);
      expect(bridge.linkMeter(event).rttMs).toBe(50);
      bridge.disconnect(event);

      await bridge.connect(event, 'radio.local');
      expect(bridge.linkMeter(event)).toEqual({ rttMs: null });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('registerUdpBridgeIpcHandlers', () => {
  it('registers meshcom udp channel literals', () => {
    vi.mocked(ipcMain.handle).mockClear();
    registerUdpBridgeIpcHandlers({
      getMainWindow: () => null,
      validateHost,
    });
    const channels = vi.mocked(ipcMain.handle).mock.calls.map((call) => call[0]);
    expect(channels).toEqual([
      'meshcom:udp-connect',
      'meshcom:udp-write',
      'meshcom:udp-disconnect',
      'meshcom:udp-link-meter',
    ]);
  });
});
