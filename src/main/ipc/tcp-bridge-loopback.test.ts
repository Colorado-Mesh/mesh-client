// @vitest-environment node
/**
 * Loopback integration for the TCP bridge: real sockets on 127.0.0.1, a fake radio server, and
 * the real `createTcpBridge` (no `net` mock). Covers connect, inbound data, peer drop, same-port
 * restart reconnect, the manual-disconnect latch, and a refused port. Runs on Linux, macOS, and
 * Windows in `check:pr` (Node only, no Electron).
 */
import net from 'node:net';

import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
}));

vi.mock('../validate-ipc-sender', () => ({
  assertIpcSender: vi.fn(),
}));

vi.mock('../live-session-meter', () => ({
  clearLiveSessionMeter: vi.fn(),
  noteLiveSessionData: vi.fn(),
  noteLiveSessionWrite: vi.fn(),
  resetLiveSessionMeter: vi.fn(),
}));

vi.mock('../log-service', () => ({
  sanitizeLogMessage: (value: string) => value,
  logDeviceConnection: vi.fn(),
}));

import { createTcpBridge, type TcpBridgeHandlers, type TcpBridgeProtocol } from './tcp-bridge';

const event = {} as IpcMainInvokeEvent;

function validateHost(host: unknown): asserts host is string {
  if (typeof host !== 'string' || host.length === 0) throw new Error('Invalid host');
}

interface FakeRadio {
  port: number;
  /** Client sockets accepted so far (the bridge's end of each connection). */
  clients: net.Socket[];
  server: net.Server;
  /** Drop every accepted connection, as if the radio power-cycled. */
  dropAll: () => void;
  close: () => Promise<void>;
}

/** Listen on `port` (0 = ephemeral) on loopback, tracking accepted connections. */
function startFakeRadio(port = 0): Promise<FakeRadio> {
  return new Promise((resolve, reject) => {
    const clients: net.Socket[] = [];
    const server = net.createServer((socket) => {
      clients.push(socket);
      socket.on('error', () => {});
    });
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr !== 'object') {
        reject(new Error('fake radio has no port'));
        return;
      }
      resolve({
        port: addr.port,
        clients,
        server,
        dropAll: () => {
          for (const c of clients.splice(0)) c.destroy();
        },
        close: () =>
          new Promise<void>((done) => {
            for (const c of clients.splice(0)) c.destroy();
            server.close(() => {
              done();
            });
          }),
      });
    });
  });
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const TCP_PROTOCOLS: TcpBridgeProtocol[] = ['meshcore', 'meshtastic', 'meshcom'];

interface BridgeHarness {
  tcp: TcpBridgeHandlers;
  send: Mock;
}

describe.each(TCP_PROTOCOLS)('tcp bridge loopback (%s)', (protocol) => {
  const dataChannel = `${protocol}:tcp-data`;
  const disconnectedChannel = `${protocol}:tcp-disconnected`;
  let radio: FakeRadio | null = null;
  let harness: BridgeHarness | null = null;

  /** Fresh bridge + send mock per test so late socket events cannot leak across tests. */
  const createHarness = (): BridgeHarness => {
    const send = vi.fn();
    const tcp = createTcpBridge({
      protocol,
      writeMissing: 'no-socket',
      getMainWindow: () => ({ webContents: { send } }) as unknown as BrowserWindow,
      validateHost,
      assertIpcSender: vi.fn(),
    });
    return { tcp, send };
  };

  const channelCount = (send: Mock, channel: string): number =>
    send.mock.calls.filter((call) => call[0] === channel).length;

  beforeEach(() => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    // Tear the bridge down first so its close event is not reported as a live drop.
    harness?.tcp.disconnect(event);
    harness = null;
    await radio?.close();
    radio = null;
    await new Promise((r) => setTimeout(r, 20));
    vi.restoreAllMocks();
  });

  it('connects to a real listener and forwards inbound bytes to the renderer', async () => {
    radio = await startFakeRadio();
    const h = createHarness();
    harness = h;
    await h.tcp.connect(event, '127.0.0.1', radio.port);
    await waitFor(() => radio!.clients.length === 1, 'radio to accept');

    radio.clients[0].write(Buffer.from([0x3c, 0x01, 0x02]));
    await waitFor(() => channelCount(h.send, dataChannel) === 1, 'inbound data');

    const payload = h.send.mock.calls.find((call) => call[0] === dataChannel)?.[1] as Uint8Array;
    expect(Array.from(payload)).toEqual([0x3c, 0x01, 0x02]);
  });

  it('reports a peer drop once as a disconnect event', async () => {
    radio = await startFakeRadio();
    const h = createHarness();
    harness = h;
    await h.tcp.connect(event, '127.0.0.1', radio.port);
    await waitFor(() => radio!.clients.length === 1, 'radio to accept');

    radio.dropAll();
    await waitFor(() => channelCount(h.send, disconnectedChannel) === 1, 'drop notification');
    // A single drop must produce a single notification (the renderer reconnects on it).
    await new Promise((r) => setTimeout(r, 50));
    expect(channelCount(h.send, disconnectedChannel)).toBe(1);
  });

  it('reconnects on the same port after the radio restarts', async () => {
    radio = await startFakeRadio();
    const { port } = radio;
    const h = createHarness();
    harness = h;
    await h.tcp.connect(event, '127.0.0.1', port);
    await waitFor(() => radio!.clients.length === 1, 'first accept');

    // Radio goes away entirely, then comes back on the same port.
    await radio.close();
    await waitFor(() => channelCount(h.send, disconnectedChannel) === 1, 'drop notification');
    radio = await startFakeRadio(port);

    await h.tcp.connect(event, '127.0.0.1', port);
    await waitFor(() => radio!.clients.length === 1, 'reconnect accept');
    radio.clients[0].write(Buffer.from([0x7f]));
    await waitFor(() => channelCount(h.send, dataChannel) === 1, 'data after reconnect');
  });

  it('does not report a disconnect when the user disconnects (manual-disconnect latch)', async () => {
    radio = await startFakeRadio();
    const h = createHarness();
    harness = h;
    await h.tcp.connect(event, '127.0.0.1', radio.port);
    await waitFor(() => radio!.clients.length === 1, 'radio to accept');

    h.tcp.disconnect(event);
    // Give the close event time to fire; a manual teardown must stay silent.
    await new Promise((r) => setTimeout(r, 100));
    expect(channelCount(h.send, disconnectedChannel)).toBe(0);
  });

  it('rejects connect to a port with nothing listening', async () => {
    // Bind then release a port so the next connect is refused.
    const probe = await startFakeRadio();
    const closedPort = probe.port;
    await probe.close();

    const h = createHarness();
    harness = h;
    await expect(h.tcp.connect(event, '127.0.0.1', closedPort)).rejects.toThrow();
  });
});
