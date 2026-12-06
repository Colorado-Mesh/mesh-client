// @vitest-environment node
/**
 * Loopback integration for the MeshCom EXTUDP bridge: real `dgram` sockets, real DNS-free
 * `127.0.0.1` peer, no `dgram` mock. EXTUDP uses one fixed port (1799) for both bind and peer, so
 * the loopback "radio" is the bridge's own address: a datagram it writes to 127.0.0.1:1799 comes
 * back through the same socket from a source that passes the peer filter. That exercises bind,
 * write, inbound forwarding, the passive write→datagram meter, close, and same-port rebind after
 * a restart on every OS in `check:pr` (Node only, no Electron). Skips itself when another process
 * already owns UDP 1799.
 */
import dgram from 'node:dgram';

import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { afterEach, beforeAll, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

import { MESHCOM_EXTUDP_PORT } from '../../shared/meshcomConstants';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
}));

vi.mock('../validate-ipc-sender', () => ({
  assertIpcSender: vi.fn(),
}));

vi.mock('../log-service', () => ({
  sanitizeLogMessage: (value: string) => value,
}));

import { createUdpBridge, type UdpBridgeHandlers } from './udp-bridge';

const event = {} as IpcMainInvokeEvent;

function validateHost(host: unknown): asserts host is string {
  if (typeof host !== 'string' || host.length === 0) throw new Error('Invalid host');
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** True when UDP 1799 can be bound here (a real MeshCom radio client may own it on a dev box). */
function extudpPortIsFree(): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = dgram.createSocket('udp4');
    probe.once('error', () => {
      probe.close();
      resolve(false);
    });
    probe.bind(MESHCOM_EXTUDP_PORT, () => {
      probe.close(() => {
        resolve(true);
      });
    });
  });
}

describe('udp bridge loopback (meshcom)', () => {
  let portFree = false;
  let bridge: UdpBridgeHandlers | null = null;
  let send: Mock;

  beforeAll(async () => {
    portFree = await extudpPortIsFree();
  });

  beforeEach((ctx) => {
    if (!portFree) ctx.skip();
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    send = vi.fn();
    bridge = createUdpBridge({
      getMainWindow: () => ({ webContents: { send } }) as unknown as BrowserWindow,
      validateHost,
    });
  });

  afterEach(async () => {
    bridge?.disconnect(event);
    bridge = null;
    await new Promise((r) => setTimeout(r, 20));
    vi.restoreAllMocks();
  });

  const dataCalls = (): unknown[][] => send.mock.calls.filter((c) => c[0] === 'meshcom:udp-data');

  it('binds EXTUDP, forwards a real datagram to the renderer, and samples the link meter', async () => {
    const b = bridge!;
    await b.connect(event, '127.0.0.1');
    expect(b.linkMeter(event)).toEqual({ rttMs: null });

    await b.write(event, [0x7b, 0x7d]);
    await waitFor(() => dataCalls().length === 1, 'looped-back datagram');
    expect(Array.from(dataCalls()[0][1] as Uint8Array)).toEqual([0x7b, 0x7d]);
    expect(b.linkMeter(event).rttMs).toBeGreaterThanOrEqual(0);
  });

  it('rebinds the same EXTUDP port after a restart and never reports the old meter sample', async () => {
    const b = bridge!;
    await b.connect(event, '127.0.0.1');
    await b.write(event, [1]);
    await waitFor(() => dataCalls().length === 1, 'first datagram');

    b.disconnect(event);
    expect(b.linkMeter(event)).toEqual({ rttMs: null });
    // Manual disconnect is not a live drop.
    expect(send.mock.calls.filter((c) => c[0] === 'meshcom:udp-disconnected')).toHaveLength(0);

    await b.connect(event, '127.0.0.1');
    expect(b.linkMeter(event)).toEqual({ rttMs: null });
    await b.write(event, [2]);
    await waitFor(() => dataCalls().length === 2, 'datagram after restart');
    expect(Array.from(dataCalls()[1][1] as Uint8Array)).toEqual([2]);
  });

  it('rejects writes with no active socket', async () => {
    await expect(bridge!.write(event, [1])).rejects.toThrow(/no active socket/);
  });
});
