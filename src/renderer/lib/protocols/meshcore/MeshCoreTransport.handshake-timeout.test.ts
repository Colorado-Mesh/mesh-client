/**
 * @vitest-environment jsdom
 *
 * A MeshCore radio that accepts the socket but never answers must not block later connects.
 * Uses the real meshcore.js, so the handshake is its own `deviceQuery` over real frames.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createElectronAPIMock } from '@/renderer/vitest.electronApiMock';

import type * as MeshCoreTransportModule from './MeshCoreTransport';

const TCP_ADDRESS = '10.0.0.7:5000';
const WS_ADDRESS = 'ws://10.0.0.7:8765';
/** Longer than any handshake may take. */
const LONG_ENOUGH_MS = 60_000;

/** ResponseCodes.DeviceInfo: protocol version, 6 capacity bytes, build date, model. */
const DEVICE_INFO = [13, 3, ...new Array<number>(6).fill(0), ...new Array<number>(52).fill(0)];
/** ResponseCodes.Err */
const ERROR_REPLY = [1, 1];

type Link = 'tcp' | 'ws';

/** One radio behind main's socket bridge. Main holds one socket per link and names none of them. */
class FakeBridge {
  /** What main was asked to do, in order. */
  readonly calls: string[] = [];
  /** Answers the handshake. The default radio stays silent. */
  onWrite: () => Promise<void> = () => Promise.resolve();
  private readonly data = new Set<(bytes: Uint8Array) => void>();
  private readonly closed = new Set<() => void>();

  constructor(private readonly link: Link) {
    const bridge = window.electronAPI.meshcore[link];
    vi.mocked(bridge.connect).mockImplementation(() => {
      this.calls.push('connect');
      return Promise.resolve();
    });
    vi.mocked(bridge.disconnect).mockImplementation(async () => {
      this.calls.push('disconnect');
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
      this.calls.push('disconnected');
    });
    vi.mocked(bridge.write).mockImplementation(() => this.onWrite());
    vi.mocked(bridge.onData).mockImplementation((cb: (bytes: Uint8Array) => void) => {
      this.data.add(cb);
      return () => {
        this.data.delete(cb);
      };
    });
    vi.mocked(bridge.onDisconnected).mockImplementation((cb: () => void) => {
      this.closed.add(cb);
      return () => {
        this.closed.delete(cb);
      };
    });
  }

  get listeners(): number {
    return this.data.size + this.closed.size;
  }

  reply(payload: number[]): void {
    // A WebSocket companion sends bare frames. TCP adds '>' and a 16-bit length.
    const bytes =
      this.link === 'ws' ? payload : [0x3e, payload.length & 0xff, payload.length >> 8, ...payload];
    for (const cb of [...this.data]) cb(new Uint8Array(bytes));
  }

  answerWith(payload: number[], afterMs = 0): void {
    this.onWrite = () => {
      setTimeout(() => {
        this.reply(payload);
      }, afterMs);
      return Promise.resolve();
    };
  }

  /** The radio closes the socket. */
  close(): void {
    for (const cb of [...this.closed]) cb();
  }
}

/** Follow a connect without waiting for it, so one that hangs fails an assertion. */
function track(connecting: Promise<unknown>) {
  const seen = { state: 'pending', error: '' };
  connecting.then(
    () => {
      seen.state = 'connected';
    },
    (e: unknown) => {
      seen.state = 'failed';
      seen.error = e instanceof Error ? e.message : String(e);
    },
  );
  return seen;
}

describe('MeshCore socket handshake with a radio that never answers', () => {
  let transport: typeof MeshCoreTransportModule;
  const writeDead = vi.fn();

  beforeEach(async () => {
    window.electronAPI = createElectronAPIMock();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    writeDead.mockReset();
    // The connect queues are module state: a fresh module keeps one stuck connect to one test.
    vi.resetModules();
    transport = await import('./MeshCoreTransport');
    const { setMeshcoreTcpWriteDeadListener } = await import('../../meshcore/meshcoreTcpInitBurst');
    setMeshcoreTcpWriteDeadListener(writeDead);
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const open = (host: string) =>
    track(transport.createMeshCoreConnection({ transport: 'tcp', host }));

  describe.each([
    { link: 'tcp' as const, address: TCP_ADDRESS },
    { link: 'ws' as const, address: WS_ADDRESS },
  ])('over $link', ({ link, address }) => {
    let bridge: FakeBridge;

    beforeEach(() => {
      bridge = new FakeBridge(link);
    });

    it('fails the connect with a timeout and closes the socket', async () => {
      const connect = open(address);
      await vi.advanceTimersByTimeAsync(LONG_ENOUGH_MS);

      expect(connect.state).toBe('failed');
      expect(connect.error).toMatch(/timed out/);
      expect(bridge.calls).toEqual(['connect', 'disconnect', 'disconnected']);
      expect(bridge.listeners).toBe(0);
    });

    it('lets the next connect through', async () => {
      const first = open(address);
      await vi.advanceTimersByTimeAsync(LONG_ENOUGH_MS);
      bridge.answerWith(DEVICE_INFO);
      const second = open(address);
      await vi.advanceTimersByTimeAsync(LONG_ENOUGH_MS);

      expect({ first: first.state, second: second.state }).toEqual({
        first: 'failed',
        second: 'connected',
      });
    });

    it('opens a waiting connect only once the old socket is closed, with its full time', async () => {
      const first = open(address);
      const second = open(address);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(bridge.calls).toEqual(['connect']);
      while (first.state === 'pending' && vi.getTimerCount() > 0) {
        await vi.advanceTimersByTimeAsync(100);
      }
      // The second radio is slow, but well inside the limit.
      bridge.answerWith(DEVICE_INFO, 5_000);
      bridge.onWrite().catch(() => {});
      await vi.advanceTimersByTimeAsync(LONG_ENOUGH_MS);

      expect({ first: first.state, second: second.state }).toEqual({
        first: 'failed',
        second: 'connected',
      });
      expect(bridge.calls).toEqual(['connect', 'disconnect', 'disconnected', 'connect']);
    });

    it('fails without waiting for the limit when the radio closes the socket first', async () => {
      const connect = open(address);
      await vi.advanceTimersByTimeAsync(100);
      bridge.close();
      await vi.advanceTimersByTimeAsync(100);

      expect(connect.state).toBe('failed');
      bridge.answerWith(DEVICE_INFO);
      const next = open(address);
      await vi.advanceTimersByTimeAsync(100);
      expect(next.state).toBe('connected');
    });

    it.each([
      { reply: 'device info', payload: DEVICE_INFO },
      { reply: 'an error', payload: ERROR_REPLY },
    ])('keeps a radio connected that answers slowly with $reply', async ({ payload }) => {
      bridge.answerWith(payload, 7_000);
      const connect = open(address);
      await vi.advanceTimersByTimeAsync(LONG_ENOUGH_MS);

      expect(connect.state).toBe('connected');
      expect(bridge.calls).toEqual(['connect']);
      expect(bridge.listeners).toBe(2);
    });

    it('ignores a write that fails after the connect was given up', async () => {
      let failWrite: ((e: Error) => void) | undefined;
      bridge.onWrite = () =>
        new Promise((_resolve, reject) => {
          failWrite = reject;
        });
      open(address);
      await vi.advanceTimersByTimeAsync(LONG_ENOUGH_MS);
      bridge.answerWith(DEVICE_INFO);
      const next = open(address);
      await vi.advanceTimersByTimeAsync(100);
      failWrite?.(new Error('write after the socket was destroyed'));
      await vi.advanceTimersByTimeAsync(100);

      expect(next.state).toBe('connected');
      // This tells the app that its current link is dead.
      expect(writeDead).not.toHaveBeenCalled();
      expect(bridge.listeners).toBe(2);
    });
  });

  it('closes the WebSocket before the next connect when the first write fails', async () => {
    const bridge = new FakeBridge('ws');
    // Main refuses a write while the socket is closing, but still holds that socket.
    bridge.onWrite = () => {
      bridge.answerWith(DEVICE_INFO);
      return Promise.reject(new Error('meshcore:ws-write: no active socket'));
    };
    const connect = open(WS_ADDRESS);
    const next = open(WS_ADDRESS);
    await vi.advanceTimersByTimeAsync(1_000);

    expect({ connect: connect.state, next: next.state }).toEqual({
      connect: 'failed',
      next: 'connected',
    });
    expect(bridge.calls).toEqual(['connect', 'disconnect', 'disconnected', 'connect']);
  });

  it('does not close a TCP socket that main never opened', async () => {
    const bridge = new FakeBridge('tcp');
    vi.mocked(window.electronAPI.meshcore.tcp.connect).mockRejectedValue(
      new Error('connect ECONNREFUSED'),
    );
    const connect = open(TCP_ADDRESS);
    await vi.advanceTimersByTimeAsync(LONG_ENOUGH_MS);

    expect(connect.state).toBe('failed');
    // Main reports a refused connect once more when the socket closes, unless it was told to close it.
    expect(bridge.calls).toEqual([]);
  });

  it('does not take the late close report of a refused connect for its own', async () => {
    const bridge = new FakeBridge('tcp');
    // Main rejects a refused connect first and reports the closed socket a moment later.
    vi.mocked(window.electronAPI.meshcore.tcp.connect).mockImplementationOnce(() => {
      setTimeout(() => {
        setTimeout(() => {
          bridge.close();
        }, 0);
      }, 10);
      return new Promise((_resolve, reject) => {
        setTimeout(() => {
          reject(new Error('connect ECONNREFUSED'));
        }, 10);
      });
    });
    vi.mocked(window.electronAPI.meshcore.tcp.connect).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          setTimeout(resolve, 50);
        }),
    );
    bridge.answerWith(DEVICE_INFO);
    const refused = open(TCP_ADDRESS);
    const next = open(TCP_ADDRESS);
    await vi.advanceTimersByTimeAsync(LONG_ENOUGH_MS);

    expect({ refused: refused.state, next: next.state }).toEqual({
      refused: 'failed',
      next: 'connected',
    });
    expect(bridge.listeners).toBe(2);
  });

  it('frees the connection driver for other radios', async () => {
    const bridge = new FakeBridge('tcp');
    const { connectionDriver } = await import('../../drivers/ConnectionDriver');
    const connect = track(connectionDriver.connect('meshcore', { type: 'tcp', host: TCP_ADDRESS }));
    // Every connect and disconnect waits for this one, whichever protocol it is for.
    const other = track(connectionDriver.disconnect('another-radio'));
    await vi.advanceTimersByTimeAsync(LONG_ENOUGH_MS);

    expect(bridge.calls[0]).toBe('connect');
    expect({ connect: connect.state, other: other.state }).toEqual({
      connect: 'failed',
      other: 'connected',
    });
  });
});
