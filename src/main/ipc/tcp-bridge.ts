/**
 * Shared MeshCore / Meshtastic / MeshCom TCP socket bridge.
 *
 * Separate `createTcpBridge` instances keep independent sockets so stacks can
 * stay connected. Production bridges resolve `'no-socket'` for an expected missing-socket
 * write race; preload maps that sentinel to the renderer's rejection so Electron does not log
 * a handler error.
 *
 * Production ships this as sibling `tcp-bridge.js` so subnet-mismatch warn and the
 * socket machinery stay out of measured index.js.
 */

import { type BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';
import net from 'net';
import WebSocket from 'ws';

import { formatHostForSocket } from '../../shared/connectHost';
import { normalizeCompanionWsUrl } from '../../shared/wsEndpoint';
import {
  clearLiveSessionMeter,
  noteLiveSessionData,
  noteLiveSessionWrite,
  resetLiveSessionMeter,
} from '../live-session-meter';
import { clearSubnetMismatchLatch, maybeWarnSubnetMismatch } from '../localSubnetWarn';
import { logDeviceConnection, sanitizeLogMessage } from '../log-service';
import { meshtasticTcpWriteErrorIsNoSocket } from '../meshtasticTcpWriteResult';

export type TcpBridgeProtocol = 'meshcore' | 'meshtastic' | 'meshcom';
export type TcpBridgeWriteMissing = 'reject' | 'no-socket';

/** Max TCP toRadio write payload (DoS guard). */
export const TCP_BRIDGE_WRITE_MAX_BYTES = 256 * 1024;
/** Cap inbound TCP chunks before IPC fan-out (same as write max). */
export const TCP_BRIDGE_DATA_MAX_BYTES = TCP_BRIDGE_WRITE_MAX_BYTES;
export const TCP_BRIDGE_CONNECT_TIMEOUT_MS = 20_000;
/** Initial TCP keepalive probe delay (ms). */
export const TCP_BRIDGE_KEEPALIVE_INITIAL_DELAY_MS = 30_000;

export interface TcpBridgeDeps {
  protocol: TcpBridgeProtocol;
  writeMissing: TcpBridgeWriteMissing;
  getMainWindow: () => BrowserWindow | null;
  validateHost: (host: unknown) => asserts host is string;
  /** Main-owned sender guard (includes session:clearData fence) — do not import validate-ipc-sender here. */
  assertIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
}

export interface TcpBridgeHandlers {
  connect: (event: IpcMainInvokeEvent, host: string, port: number) => Promise<void>;
  write: (
    event: IpcMainInvokeEvent,
    bytes: number[],
  ) => Promise<'no-socket' | undefined> | 'no-socket';
  disconnect: (event: IpcMainInvokeEvent) => void;
  destroyForQuit: (logLabel: string) => void;
}

export interface TcpBridgeRegisterDeps {
  getMainWindow: () => BrowserWindow | null;
  validateHost: (host: unknown) => asserts host is string;
  assertIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
}

export function createTcpBridge(deps: TcpBridgeDeps): TcpBridgeHandlers {
  const { protocol, writeMissing, getMainWindow } = deps;
  const validateHost: (host: unknown) => asserts host is string = deps.validateHost;
  const assertIpcSender = deps.assertIpcSender;
  let activeSocket: net.Socket | null = null;

  const connectChannel = `${protocol}:tcp-connect`;
  const writeChannel = `${protocol}:tcp-write`;
  const disconnectChannel = `${protocol}:tcp-disconnect`;
  const dataChannel = `${protocol}:tcp-data`;
  const disconnectedChannel = `${protocol}:tcp-disconnected`;

  const connect = (event: IpcMainInvokeEvent, host: string, port: number): Promise<void> => {
    assertIpcSender(event, connectChannel);
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const p = port;
      if (!Number.isInteger(p) || p < 1 || p > 65535) {
        reject(new Error('Invalid port'));
        return;
      }
      try {
        validateHost(host);
      } catch (err) {
        console.debug(
          '[main/ipc/tcp-bridge] catch:',
          sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
        );

        reject(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      if (activeSocket) {
        // Null before destroy so the superseded socket's 'close' does not emit
        // tcp-disconnected (renderer reconnect is driven by that event — #792).
        const prev = activeSocket;
        activeSocket = null;
        clearLiveSessionMeter(protocol);
        prev.destroy();
      }
      const socketHost = formatHostForSocket(host);
      // Warn (non-blocking) when the radio IP is outside every local prefix — e.g. Wi-Fi roam.
      maybeWarnSubnetMismatch({ protocol, host: socketHost, getMainWindow });
      const socket = new net.Socket();
      // MeshCore Open / official companion TCP clients use TCP_NODELAY; Node defaults can
      // Nagle-batch small companion RPCs and OpenHop peers often FIN mid-init.
      socket.setNoDelay(true);
      socket.setKeepAlive(true, TCP_BRIDGE_KEEPALIVE_INITIAL_DELAY_MS);
      activeSocket = socket;
      const connectTimeout = setTimeout(() => {
        if (settled) return;
        settled = true;
        if (activeSocket === socket) {
          activeSocket = null;
          clearLiveSessionMeter(protocol);
        }
        socket.destroy();
        reject(new Error(`${connectChannel}: connection timeout`));
      }, TCP_BRIDGE_CONNECT_TIMEOUT_MS);
      socket.connect(p, socketHost, () => {
        clearTimeout(connectTimeout);
        clearSubnetMismatchLatch(protocol);
        console.debug('[IPC]', connectChannel, 'connected to', sanitizeLogMessage(socketHost), p);
        logDeviceConnection(
          `transport=tcp stack=${protocol} host=${sanitizeLogMessage(socketHost)} port=${p}`,
          protocol,
        );
        resetLiveSessionMeter(protocol);
        if (!settled) {
          settled = true;
          resolve();
        }
      });
      socket.on('data', (data) => {
        const chunk = Buffer.isBuffer(data) ? data : Buffer.from(data);
        if (chunk.length > TCP_BRIDGE_DATA_MAX_BYTES) {
          console.warn(
            'mcL0215 [IPC]',
            dataChannel,
            'oversized chunk (',
            chunk.length,
            '>',
            TCP_BRIDGE_DATA_MAX_BYTES,
            '); dropping socket',
          );
          try {
            socket.destroy();
          } catch (e) {
            console.debug(
              '[IPC]',
              dataChannel,
              'destroy after oversize',
              sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
            );
          }
          return;
        }
        // Superseded sockets must not update the live session meter (#792 connect-replace).
        if (activeSocket === socket) {
          noteLiveSessionData(protocol);
        }
        getMainWindow()?.webContents.send(dataChannel, new Uint8Array(chunk));
      });
      socket.on('close', (hadError) => {
        clearTimeout(connectTimeout);
        // readableEnded=true after peer FIN; local destroy-before-null tear downs do not hit this
        // branch as active (ref cleared first). Log fields help triage n7eal post-contacts hangs.
        const remote = socket.remoteAddress
          ? `${socket.remoteAddress}:${socket.remotePort ?? '?'}`
          : 'unknown';
        console.debug(
          '[IPC]',
          protocol + ':tcp socket closed',
          hadError ? '(hadError)' : '(clean)',
          'remote=' + sanitizeLogMessage(remote),
          'readableEnded=' + String(socket.readableEnded),
          'writableEnded=' + String(socket.writableEnded),
        );
        // Only notify when this socket is still the active bridge. connect/disconnect clear the
        // ref before destroy(), so superseded closes must not look like a live link drop
        // (renderer reconnect is driven by this event — see #792).
        if (activeSocket === socket) {
          activeSocket = null;
          clearLiveSessionMeter(protocol);
          getMainWindow()?.webContents.send(disconnectedChannel);
        }
        // Connect-replace / timeout destroy can close a socket that never connected.
        // Clearing the timeout above would otherwise leave the IPC invoke pending.
        if (!settled) {
          settled = true;
          reject(new Error(`${connectChannel}: closed before connect`));
        }
      });
      socket.on('error', (err) => {
        clearTimeout(connectTimeout);
        console.error('mcL0216 [IPC]', connectChannel, 'error:', sanitizeLogMessage(err.message));
        if (!settled) {
          settled = true;
          reject(err);
        }
        // Do not null the active socket here. Node fires 'error' before 'close' on ECONNRESET
        // etc.; nulling early makes close's active-socket guard fail and swallows
        // tcp-disconnected (renderer never reconnects). close owns that transition.
      });
    });
  };

  const write = (
    event: IpcMainInvokeEvent,
    bytes: number[],
  ): Promise<'no-socket' | undefined> | 'no-socket' => {
    assertIpcSender(event, writeChannel);
    if (!Array.isArray(bytes) || bytes.length > TCP_BRIDGE_WRITE_MAX_BYTES) {
      return Promise.reject(
        new Error(
          `${writeChannel}: invalid or oversized payload (max ${TCP_BRIDGE_WRITE_MAX_BYTES} bytes)`,
        ),
      );
    }
    // Validate each element is a valid byte value so Uint8Array coercion is not silently lossy.
    if (!bytes.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) {
      return Promise.reject(new Error(`${writeChannel}: byte values must be integers 0-255`));
    }
    if (!activeSocket) {
      if (writeMissing === 'no-socket') {
        // Expected reconnect race — resolve so Electron does not log handler [error].
        console.debug('[IPC]', writeChannel + ': no active socket');
        return 'no-socket';
      }
      const msg = `${writeChannel}: no active socket`;
      console.warn('mcL0217 [IPC]', msg);
      return Promise.reject(new Error(msg));
    }
    const sock = activeSocket;
    if (writeMissing === 'no-socket' && (sock.destroyed || sock.writableEnded)) {
      console.debug('[IPC]', writeChannel + ': no active socket');
      return 'no-socket';
    }
    return new Promise<'no-socket' | undefined>((resolve, reject) => {
      sock.write(new Uint8Array(bytes), (err) => {
        if (err) {
          if (writeMissing === 'no-socket' && meshtasticTcpWriteErrorIsNoSocket(sock, err)) {
            console.debug('[IPC]', writeChannel + ': no active socket');
            resolve('no-socket');
            return;
          }
          console.error('mcL0218 [IPC]', writeChannel, 'error:', sanitizeLogMessage(err.message));
          reject(err);
        } else {
          // Ignore write completions from a superseded socket.
          if (activeSocket === sock) {
            noteLiveSessionWrite(protocol);
          }
          resolve(undefined);
        }
      });
    });
  };

  const disconnect = (event: IpcMainInvokeEvent): void => {
    assertIpcSender(event, disconnectChannel);
    if (activeSocket) {
      console.debug('[IPC]', disconnectChannel);
      // Null before destroy so this teardown close is not reported as a live link drop.
      const prev = activeSocket;
      activeSocket = null;
      clearLiveSessionMeter(protocol);
      prev.destroy();
    }
  };

  const destroyForQuit = (logLabel: string): void => {
    if (!activeSocket) return;
    const prev = activeSocket;
    activeSocket = null;
    clearLiveSessionMeter(protocol);
    try {
      prev.destroy();
    } catch (err) {
      console.debug('[main]', logLabel + ':', err instanceof Error ? err.message : err); // log-injection-ok internal Node.js socket error during cleanup
    }
  };

  return { connect, write, disconnect, destroyForQuit };
}

const MESHCORE_WS_CONNECT_TIMEOUT_MS = 20_000;

interface MeshcoreWsBridgeHandlers {
  connect: (event: IpcMainInvokeEvent, rawUrl: string) => Promise<void>;
  write: (
    event: IpcMainInvokeEvent,
    bytes: number[],
  ) => Promise<'no-socket' | undefined> | 'no-socket';
  disconnect: (event: IpcMainInvokeEvent) => void;
  destroyForQuit: (logLabel: string) => void;
}

/** Plain ws:// LAN companion bridge (main process owns the socket; CSP has no scheme-wide ws:). */
function createMeshcoreWsBridge(deps: {
  getMainWindow: () => BrowserWindow | null;
  assertIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
}): MeshcoreWsBridgeHandlers {
  let activeWs: WebSocket | null = null;
  let rejectPendingConnect: ((err: Error) => void) | null = null;

  const teardownSocket = (
    socket: WebSocket,
    reason: string,
    mode: 'close' | 'terminate',
    logLabel: string,
  ): void => {
    const rejectPending = rejectPendingConnect;
    rejectPendingConnect = null;
    rejectPending?.(new Error(reason));
    clearLiveSessionMeter('meshcore');
    try {
      socket.removeAllListeners();
      socket.on('error', () => {});
      if (mode === 'close' && socket.readyState === WebSocket.OPEN) {
        socket.close();
      } else {
        socket.terminate();
      }
    } catch (err: unknown) {
      console.debug(logLabel, sanitizeLogMessage(err instanceof Error ? err.message : String(err)));
    }
  };

  const connect = (event: IpcMainInvokeEvent, rawUrl: string): Promise<void> => {
    deps.assertIpcSender(event, 'meshcore:ws-connect');
    return new Promise<void>((resolve, reject) => {
      const url = normalizeCompanionWsUrl(rawUrl, { defaultPort: '8765', requireRootPath: true });
      if (!url) {
        reject(new Error('meshcore:ws-connect: invalid companion WebSocket URL'));
        return;
      }
      if (activeWs) {
        const prev = activeWs;
        activeWs = null;
        teardownSocket(
          prev,
          'meshcore:ws-connect: superseded by a newer connection',
          'terminate',
          '[IPC] meshcore:ws-connect replace failed:',
        );
      }
      const socket = new WebSocket(url, {
        handshakeTimeout: MESHCORE_WS_CONNECT_TIMEOUT_MS,
        maxPayload: TCP_BRIDGE_DATA_MAX_BYTES,
      });
      activeWs = socket;
      let settled = false;
      const finishReject = (err: Error): void => {
        if (settled) return;
        settled = true;
        if (rejectPendingConnect === finishReject) rejectPendingConnect = null;
        if (activeWs === socket) {
          activeWs = null;
          clearLiveSessionMeter('meshcore');
        }
        reject(err);
      };
      rejectPendingConnect = finishReject;
      socket.on('open', () => {
        if (settled) return;
        settled = true;
        if (rejectPendingConnect === finishReject) rejectPendingConnect = null;
        const parsed = new URL(url);
        console.debug('[IPC] meshcore:ws-connect connected');
        logDeviceConnection(
          `transport=ws stack=meshcore host=${sanitizeLogMessage(parsed.hostname)} port=${parsed.port || '8765'}`,
          'meshcore',
        );
        resetLiveSessionMeter('meshcore');
        resolve();
      });
      socket.on('message', (data: unknown) => {
        let buf: Buffer;
        if (Buffer.isBuffer(data)) buf = data;
        else if (Array.isArray(data))
          buf = Buffer.concat(data.map((part) => Buffer.from(part as Uint8Array)));
        else if (data instanceof ArrayBuffer) buf = Buffer.from(data);
        else if (ArrayBuffer.isView(data))
          buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
        else buf = Buffer.from(String(data), 'utf8');
        if (buf.length > TCP_BRIDGE_DATA_MAX_BYTES) {
          console.debug('[IPC] meshcore:ws message oversized; dropping socket');
          try {
            socket.terminate();
          } catch (e: unknown) {
            console.debug(
              '[IPC] meshcore:ws terminate after oversize failed:',
              sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
            );
          }
          return;
        }
        if (activeWs === socket) {
          noteLiveSessionData('meshcore');
          deps.getMainWindow()?.webContents.send('meshcore:ws-data', new Uint8Array(buf));
        }
      });
      socket.on('close', () => {
        if (!settled) finishReject(new Error('meshcore:ws-connect: closed before open'));
        if (activeWs === socket) {
          activeWs = null;
          clearLiveSessionMeter('meshcore');
          deps.getMainWindow()?.webContents.send('meshcore:ws-disconnected');
        }
      });
      socket.on('error', (err: Error) => {
        console.debug('[IPC] meshcore:ws-connect error:', sanitizeLogMessage(err.message));
        finishReject(err);
      });
    });
  };

  const write = (
    event: IpcMainInvokeEvent,
    bytes: number[],
  ): Promise<'no-socket' | undefined> | 'no-socket' => {
    deps.assertIpcSender(event, 'meshcore:ws-write');
    if (!Array.isArray(bytes) || bytes.length > TCP_BRIDGE_WRITE_MAX_BYTES) {
      return Promise.reject(new Error('meshcore:ws-write: invalid or oversized payload'));
    }
    if (!bytes.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) {
      return Promise.reject(new Error('meshcore:ws-write: byte values must be integers 0-255'));
    }
    const socket = activeWs;
    if (socket?.readyState !== WebSocket.OPEN) {
      console.debug('[IPC] meshcore:ws-write: no active socket');
      return 'no-socket';
    }
    return new Promise<'no-socket' | undefined>((resolve, reject) => {
      socket.send(new Uint8Array(bytes), (err) => {
        if (err) {
          console.debug('[IPC] meshcore:ws-write error:', sanitizeLogMessage(err.message));
          reject(err);
        } else {
          if (activeWs === socket) noteLiveSessionWrite('meshcore');
          resolve(undefined);
        }
      });
    });
  };

  const disconnect = (event: IpcMainInvokeEvent): void => {
    deps.assertIpcSender(event, 'meshcore:ws-disconnect');
    const socket = activeWs;
    if (!socket) return;
    activeWs = null;
    teardownSocket(
      socket,
      'meshcore:ws-connect: disconnected before open',
      'close',
      '[IPC] meshcore:ws-disconnect failed:',
    );
  };

  const destroyForQuit = (logLabel: string): void => {
    const socket = activeWs;
    if (!socket) return;
    activeWs = null;
    teardownSocket(
      socket,
      'meshcore:ws-connect: closed for quit',
      'terminate',
      `[main] ${logLabel}:`,
    );
  };

  return { connect, write, disconnect, destroyForQuit };
}

const registeredBridges: TcpBridgeHandlers[] = [];
const registeredWsBridges: MeshcoreWsBridgeHandlers[] = [];

/** Register both protocol bridges. Channel name literals keep check:ipc-contract aligned. */
export function registerTcpBridgeIpcHandlers(deps: TcpBridgeRegisterDeps): void {
  const meshcore = createTcpBridge({
    protocol: 'meshcore',
    writeMissing: 'no-socket',
    getMainWindow: deps.getMainWindow,
    validateHost: deps.validateHost,
    assertIpcSender: deps.assertIpcSender,
  });
  ipcMain.handle('meshcore:tcp-connect', meshcore.connect);
  ipcMain.handle('meshcore:tcp-write', meshcore.write);
  ipcMain.handle('meshcore:tcp-disconnect', meshcore.disconnect);

  const meshtastic = createTcpBridge({
    protocol: 'meshtastic',
    writeMissing: 'no-socket',
    getMainWindow: deps.getMainWindow,
    validateHost: deps.validateHost,
    assertIpcSender: deps.assertIpcSender,
  });
  ipcMain.handle('meshtastic:tcp-connect', meshtastic.connect);
  ipcMain.handle('meshtastic:tcp-write', meshtastic.write);
  ipcMain.handle('meshtastic:tcp-disconnect', meshtastic.disconnect);

  const meshcom = createTcpBridge({
    protocol: 'meshcom',
    writeMissing: 'no-socket',
    getMainWindow: deps.getMainWindow,
    validateHost: deps.validateHost,
    assertIpcSender: deps.assertIpcSender,
  });
  ipcMain.handle('meshcom:tcp-connect', meshcom.connect);
  ipcMain.handle('meshcom:tcp-write', meshcom.write);
  ipcMain.handle('meshcom:tcp-disconnect', meshcom.disconnect);

  registeredBridges.push(meshcore, meshtastic, meshcom);

  const wsBridge = createMeshcoreWsBridge({
    getMainWindow: deps.getMainWindow,
    assertIpcSender: deps.assertIpcSender,
  });
  ipcMain.handle('meshcore:ws-connect', wsBridge.connect);
  ipcMain.handle('meshcore:ws-write', wsBridge.write);
  ipcMain.handle('meshcore:ws-disconnect', wsBridge.disconnect);
  registeredWsBridges.push(wsBridge);
}

/** Destroy both protocol sockets on quit / will-quit. */
export function destroyRegisteredTcpBridgeSockets(logLabel: string): void {
  for (const bridge of registeredBridges) {
    bridge.destroyForQuit(logLabel);
  }
  for (const bridge of registeredWsBridges) {
    bridge.destroyForQuit(logLabel);
  }
}
