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
    readonly connect = vi.fn((port: number, host: string, cb?: (err?: Error | null) => void) => {
      this.connected = { port, host };
      cb?.(null);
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

// Connect-path subnet toast is covered in localSubnetWarn.test.ts; keep UDP IPC
// fan-out counts independent of the runner's interface prefixes (CI is often
// off-subnet from the 192.168.1.x fixtures).
vi.mock('../localSubnetWarn', () => ({
  maybeWarnSubnetMismatch: vi.fn(),
  clearSubnetMismatchLatch: vi.fn(),
}));

import dns from 'node:dns';

import type { IpcMainInvokeEvent } from 'electron';
import { ipcMain } from 'electron';

import { MESHCOM_EXTUDP_PORT } from '../../shared/meshcomConstants';
import { clearSubnetMismatchLatch, maybeWarnSubnetMismatch } from '../localSubnetWarn';
import {
  createUdpBridge,
  registerUdpBridgeIpcHandlers,
  UDP_BRIDGE_INBOUND_MAX_BYTES,
  UDP_BRIDGE_INBOUND_RATE_MAX,
  UDP_BRIDGE_INBOUND_RATE_WINDOW_MS,
  UDP_BRIDGE_WRITE_MAX_BYTES,
} from './udp-bridge';

const assertIpcSender = vi.fn();
const event = {} as IpcMainInvokeEvent;
const validateHost = (host: unknown): asserts host is string => {
  if (typeof host !== 'string' || !host) throw new Error('Invalid host');
};

describe('createUdpBridge', () => {
  beforeEach(() => {
    sockets.length = 0;
    vi.mocked(assertIpcSender).mockClear();
    vi.mocked(maybeWarnSubnetMismatch).mockClear();
    vi.mocked(clearSubnetMismatchLatch).mockClear();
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
      assertIpcSender,
    });

    await bridge.connect(event, 'radio.local');
    expect(assertIpcSender).toHaveBeenCalledWith(event, 'meshcom:udp-connect');
    expect(maybeWarnSubnetMismatch).toHaveBeenCalledWith({
      protocol: 'meshcom',
      host: 'radio.local',
      getMainWindow: expect.any(Function),
    });
    expect(clearSubnetMismatchLatch).toHaveBeenCalledWith('meshcom');
    expect(sockets).toHaveLength(1);
    expect(sockets[0].bindPort).toBe(MESHCOM_EXTUDP_PORT);
    expect(sockets[0].connect).toHaveBeenCalledWith(
      MESHCOM_EXTUDP_PORT,
      '192.168.1.20',
      expect.any(Function),
    );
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
        assertIpcSender,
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
        assertIpcSender,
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
        assertIpcSender,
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
        assertIpcSender,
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
      assertIpcSender,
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
      assertIpcSender,
    });
    await bridge.connect(event, '127.0.0.1');
    await expect(
      bridge.write(event, new Array(UDP_BRIDGE_WRITE_MAX_BYTES + 1).fill(1)),
    ).rejects.toThrow(/oversized/);
  });

  it('fences disconnect() during async DNS lookup without leaving a zombie socket or hanging IPC', async () => {
    let resolveDns!: (res: { address: string; family: number }) => void;
    vi.mocked(dns.promises.lookup).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDns = resolve;
        }) as never,
    );
    const bridge = createUdpBridge({
      getMainWindow: () => ({ webContents: { send: vi.fn() } }) as never,
      validateHost,
      assertIpcSender,
    });
    const pending = bridge.connect(event, 'slow.local');
    bridge.disconnect(event);
    resolveDns({ address: '192.168.1.50', family: 4 });
    await expect(pending).rejects.toThrow(/cancelled/);
    expect(sockets).toHaveLength(0);
  });

  it('prevents stale DNS resolution from clobbering a replacement connect session', async () => {
    let resolveHostA!: (res: { address: string; family: number }) => void;
    vi.mocked(dns.promises.lookup)
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveHostA = resolve;
          }) as never,
      )
      .mockResolvedValueOnce({ address: '192.168.1.99', family: 4 });

    const send = vi.fn();
    const bridge = createUdpBridge({
      getMainWindow: () => ({ webContents: { send } }) as never,
      validateHost,
      assertIpcSender,
    });
    const connectA = bridge.connect(event, 'host-a.local');
    const connectB = bridge.connect(event, 'host-b.local');
    await expect(connectA).rejects.toThrow(/cancelled/);
    await connectB;
    resolveHostA({ address: '192.168.1.11', family: 4 });
    await Promise.resolve();

    expect(sockets).toHaveLength(1);
    expect(sockets[0].connected).toEqual({ port: MESHCOM_EXTUDP_PORT, host: '192.168.1.99' });
    // Message from host B is accepted; message from stale host A is rejected.
    sockets[0].emit('message', Buffer.from('from-a'), {
      address: '192.168.1.11',
      port: MESHCOM_EXTUDP_PORT,
    });
    expect(send).not.toHaveBeenCalled();
    sockets[0].emit('message', Buffer.from('from-b'), {
      address: '192.168.1.99',
      port: MESHCOM_EXTUDP_PORT,
    });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('rejects write() before bind completes without sending on an unbound socket', async () => {
    let completeBind: (() => void) | null = null;
    vi.mocked(dns.promises.lookup).mockResolvedValueOnce({
      address: '192.168.1.20',
      family: 4,
    });
    const dgramMod = await import('node:dgram');
    vi.spyOn(dgramMod.default, 'createSocket').mockImplementationOnce(() => {
      const sock = new FakeSocket();
      sock.bind.mockImplementationOnce((port: number, cb?: () => void) => {
        sock.bindPort = port;
        completeBind = () => cb?.();
      });
      return sock as never;
    });
    const bridge = createUdpBridge({
      getMainWindow: () => ({ webContents: { send: vi.fn() } }) as never,
      validateHost,
      assertIpcSender,
    });
    const pending = bridge.connect(event, '192.168.1.20');
    // Wait for DNS lookup to resolve and bind() to start without completing yet.
    await Promise.resolve();
    await Promise.resolve();
    expect(completeBind).not.toBeNull();
    await expect(bridge.write(event, [1, 2])).rejects.toThrow(/no active socket/);
    expect(sockets[0].send).not.toHaveBeenCalled();
    completeBind!();
    await pending;
    // Once bind + connect complete, write succeeds.
    await bridge.write(event, [1, 2]);
    expect(sockets[0].send).toHaveBeenCalledTimes(1);
  });

  it('falls back to unconnected send() when async socket.connect reports an error', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const send = vi.fn();
    const bridge = createUdpBridge({
      getMainWindow: () => ({ webContents: { send } }) as never,
      validateHost,
      assertIpcSender,
    });
    // Intercept the newly created socket's connect to simulate async ENETUNREACH via callback.
    const dgramMod = await import('node:dgram');
    vi.spyOn(dgramMod.default, 'createSocket').mockImplementationOnce(() => {
      const sock = new FakeSocket();
      sock.connect.mockImplementationOnce(
        (_port: number, _host: string, cb?: (err?: Error | null) => void) => {
          queueMicrotask(() => {
            cb?.(new Error('ENETUNREACH'));
          });
        },
      );
      return sock as never;
    });
    try {
      await bridge.connect(event, '192.168.1.77');
      expect(warn).toHaveBeenCalledWith(
        'mcL0223 [IPC]',
        'meshcom:udp-connect',
        'UDP connect failed; peer filter remains in handler:',
        'ENETUNREACH',
      );
      // Session stays alive in unconnected mode and uses 4-arg send(payload, port, host, cb).
      await bridge.write(event, [0x41]);
      expect(sockets[0].send).toHaveBeenCalledWith(
        Buffer.from([0x41]),
        MESHCOM_EXTUDP_PORT,
        '192.168.1.77',
        expect.any(Function),
      );
      expect(send).not.toHaveBeenCalledWith('meshcom:udp-disconnected');
    } finally {
      warn.mockRestore();
    }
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
      assertIpcSender,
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
      assertIpcSender,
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
