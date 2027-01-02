import {
  Connection,
  Constants,
  SerialConnection,
  WebSerialConnection,
} from '@liamcottle/meshcore.js';

import { formatHostForSocket } from '@/shared/connectHost';
import type { GattBleSessionId } from '@/shared/electron-api.types';
import { normalizeCompanionWsUrl } from '@/shared/wsEndpoint';

import { withTimeout } from '../../../../shared/withTimeout';
import { isMeshcoreRetryableBleErrorMessage } from '../../bleConnectErrors';
import { connectGattWithScanBusyRetry } from '../../bleReconnectHelper';
import { closeSerialPortIfOpen } from '../../connection';
import {
  isMeshcoreTcpOpenHopDeadAccepted,
  notifyMeshcoreTcpWriteDead,
} from '../../meshcore/meshcoreTcpInitBurst';
import { patchMeshcoreCompanionTxEchoFilter } from '../../meshcoreCompanionTxEchoFilter';
import { notifyBlePrimaryRfLinkReady } from '../../meshcoreDualNobleBleInit';
import { createSerializedWritableStream } from '../../meshtastic/meshtasticTransportLossDetection';
import { parseTcpAddress } from '../../parseTcpAddress';
import { loadPickedSerialPortSignature, savePickedSerialPort } from '../../pickedSerialPorts';
import { isProtocolSerialRfAutoConnectInFlight } from '../../protocolRfAutoConnectGate';
import { getReticulumBleBondDesyncActive } from '../../reticulum/reticulumBleBondDesync';
import { noteSavedPortAsChosen, saveOpenedSerialPort } from '../../serialChosenPort';
import {
  getLastClaimedSerialPort,
  logLoraSerialConnectedSnapshot,
  withExclusiveSerialPortClaim,
} from '../../serialPortClaim';
import { openSerialPortWithTimeout } from '../../serialPortRecovery';
import {
  isAmbiguousSerialPortMatchError,
  loadLastSerialPortSignature,
  selectGrantedSerialPort,
} from '../../serialPortSignature';
import {
  MESHCORE_BLE_DEVICE_QUERY_TIMEOUT_MS,
  MESHCORE_TCP_HANDSHAKE_TIMEOUT_MS,
} from '../../timeConstants';

// ─── Public params type ───────────────────────────────────────────────────────

export type MeshCoreTransportParams =
  | { transport: 'ble'; blePeripheralId?: string }
  | { transport: 'tcp'; host: string }
  | { transport: 'serial' };

/** Drain and invoke IPC unsubscribe fns (idempotent). Shared by TCP/GATT wrappers. */
function releaseIpcCleanupFns(cleanupFns: (() => void)[]): void {
  const fns = cleanupFns.splice(0, cleanupFns.length);
  for (const fn of fns) fn();
}

/** Preload-listener teardown per open connection, without closing its shared session. */
const inboundRetireByConn = new WeakMap<object, () => void>();

/**
 * Release a MeshCore IPC connection's preload listeners without closing its socket or GATT
 * session. A superseded open that shares the session with a winner must not call `close()`
 * (that would drop the winner), but it should stop decoding frames and holding listeners.
 *
 * @returns true when a retire hook was registered and ran.
 */
export function retireMeshcoreConnectionInbound(conn: unknown): boolean {
  if (!conn || typeof conn !== 'object') return false;
  const retire = inboundRetireByConn.get(conn);
  if (!retire) return false;
  inboundRetireByConn.delete(conn);
  retire();
  return true;
}

// ─── Public entry point ───────────────────────────────────────────────────────

/**
 * Create and open a raw MeshCore `Connection` for the given transport.
 * The caller is responsible for calling `conn.close()` when done.
 */
export type MeshcoreCompanionEndpoint = { kind: 'tcp'; host: string } | { kind: 'ws'; url: string };

function isMeshcoreWebSocketAddress(input: string): boolean {
  return /^(?:https?|wss?):\/\//i.test(input.trim());
}

/** True when a connection uses main's WebSocket session instead of the raw TCP one. */
export function isMeshcoreWebSocketConnection(conn: unknown): boolean {
  return conn instanceof WebSocketCompanionConnection;
}

/**
 * MeshCore companion addresses accept raw TCP (`host[:port]`, default 5000) or a
 * WADAMESH/meshcomod WebSocket URL (`ws://host:8765`, also pasted `http://host:8765`).
 * Console paths (/term, /screen, /files, /mirror) are browser protocols, not companions.
 */
export function resolveMeshcoreCompanionEndpoint(input: string): MeshcoreCompanionEndpoint {
  const raw = input.trim();
  if (!isMeshcoreWebSocketAddress(raw)) return { kind: 'tcp', host: raw };
  const wsScheme = raw.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
  let parsed: URL;
  try {
    parsed = new URL(wsScheme);
  } catch {
    throw new Error('Invalid WebSocket companion address');
  }
  if (parsed.username || parsed.password) {
    throw new Error('WebSocket companion address must not include credentials');
  }
  if (parsed.pathname && parsed.pathname !== '/' && parsed.pathname !== '') {
    throw new Error(
      'Use the root WebSocket address (for example ws://192.168.1.193:8765), not a console path such as /term',
    );
  }
  const url = normalizeCompanionWsUrl(raw, { defaultPort: '8765', requireRootPath: true });
  if (!url) throw new Error('Invalid WebSocket companion address');
  return { kind: 'ws', url };
}

export async function createMeshCoreConnection(
  params: MeshCoreTransportParams,
): Promise<Connection> {
  if (params.transport === 'tcp') {
    const endpoint = resolveMeshcoreCompanionEndpoint(params.host);
    if (endpoint.kind === 'ws') return connectWebSocket(endpoint.url);
    return connectTcp(endpoint.host);
  }
  if (params.transport === 'serial') return connectSerial();
  if (!params.blePeripheralId) throw new Error('BLE peripheral ID required');
  return connectBleGatt(params.blePeripheralId);
}

// ─── Platform detection ───────────────────────────────────────────────────────

function rendererLikelyWin32(): boolean {
  try {
    if (typeof process !== 'undefined' && process.platform === 'win32') return true;
  } catch (e: unknown) {
    console.debug('[renderer/lib/protocols/meshcore/MeshCoreTransport] catch:', e);
  }
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  if (/Windows/i.test(ua)) return true;
  const plat = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
    ?.platform;
  if (plat && /Windows/i.test(plat)) return true;
  return !!(navigator.platform && /Win/i.test(navigator.platform));
}

function rendererLikelyLinux(): boolean {
  try {
    if (typeof process !== 'undefined' && process.platform === 'linux') return true;
  } catch (e: unknown) {
    console.debug('[renderer/lib/protocols/meshcore/MeshCoreTransport] catch:', e);
  }
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  if (/Linux/i.test(ua)) return true;
  const plat = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData
    ?.platform;
  if (plat && /Linux/i.test(plat)) return true;
  return !!(navigator.platform && /Linux/i.test(navigator.platform));
}

// ─── Timeouts / retry limits ──────────────────────────────────────────────────

const GATT_IPC_CONNECT_TIMEOUT_MS = 120_000;

/** WinRT + companion handshake can be slower than CoreBluetooth. */
const GATT_IPC_HANDSHAKE_TIMEOUT_MS = rendererLikelyWin32()
  ? 45_000
  : rendererLikelyLinux()
    ? 60_000
    : 20_000;

const GATT_IPC_CONNECT_MAX_ATTEMPTS = 2;

// ─── Internal type shims ──────────────────────────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
interface SerialConnectionInstance extends InstanceType<typeof SerialConnection> {}

interface GattIpcMeshcoreConnectionInstance {
  emit(event: string | number, ...args: unknown[]): void;
  onConnected(): Promise<void>;
  onDisconnected(): void;
  sendToRadioFrame(data: Uint8Array): Promise<void>;
  onFrameReceived(frame: Uint8Array): void;
}

const MeshcoreConnectionBase = Connection as unknown as new () => GattIpcMeshcoreConnectionInstance;

// ─── TCP ──────────────────────────────────────────────────────────────────────

class IpcTcpConnection {
  /** Serialises concurrent MeshCore TCP connects so reconnect cannot supersede mid-handshake. */
  private static meshcoreTcpConnectChain = Promise.resolve();

  private readonly host: string;
  private readonly port: number;
  private inner: SerialConnectionInstance | null = null;
  private cleanupFns: (() => void)[] = [];

  constructor(host: string, port = 5000) {
    this.host = host;
    this.port = port;
  }

  /** Unsubscribe preload IPC listeners (idempotent). Does not disconnect the TCP socket. */
  private releaseIpcListeners(): void {
    releaseIpcCleanupFns(this.cleanupFns);
  }

  async connect(): Promise<void> {
    const runConnect = async (): Promise<void> => {
      const releaseListeners = (): void => {
        this.releaseIpcListeners();
      };
      let notifiedDisconnect = false;
      const notifyDisconnectedOnce = (instance: SerialConnectionInstance): void => {
        if (notifiedDisconnect) return;
        notifiedDisconnect = true;
        releaseListeners();
        instance.onDisconnected();
      };
      // Set once the handshake has failed. The next connect may be open by the time a late write
      // of this one fails, and that failure must not be reported as the new link's.
      let handshakeFailed = false;
      let socketOpen = false;
      let rejectHandshake!: (err: Error) => void;
      const closedDuringHandshake = new Promise<never>((_resolve, reject) => {
        rejectHandshake = reject;
      });
      // The socket usually closes long after the handshake, when nothing awaits this any more.
      void closedDuringHandshake.catch(() => undefined);
      class TcpOverIpc extends (SerialConnection as unknown as new () => SerialConnectionInstance) {
        async write(bytes: Uint8Array) {
          try {
            await window.electronAPI.meshcore.tcp.write(Array.from(bytes));
          } catch (e) {
            if (handshakeFailed) {
              console.debug('[IpcTcpConnection] write failed after the handshake was given up', e);
              throw e;
            }
            // OpenHop-accepted dead bridge: expected; keep noise at debug (stats/outbox thrash).
            if (isMeshcoreTcpOpenHopDeadAccepted()) {
              console.debug('[IpcTcpConnection] write on OpenHop dead bridge', e);
            } else {
              console.error('mcL0993 [IpcTcpConnection] write error', e);
            }
            // Fail closed so meshcore.js stops issuing RPCs after the bridge is gone
            // (n7eal: peer FIN → no active socket write storm).
            notifyDisconnectedOnce(this);
            // Latch bridge-dead in the runtime immediately — do not wait for
            // meshcore:tcp-disconnected IPC (can arrive after getChannels/configured).
            notifyMeshcoreTcpWriteDead();
            throw e;
          }
        }
        async close() {
          inboundRetireByConn.delete(this);
          releaseListeners();
          await window.electronAPI.meshcore.tcp.disconnect();
        }
      }

      try {
        const instance = new TcpOverIpc();
        this.inner = instance;
        inboundRetireByConn.set(instance, () => {
          this.releaseIpcListeners();
        });
        const offData = window.electronAPI.meshcore.tcp.onData((bytes) => {
          void instance.onDataReceived(bytes);
        });
        const offDisc = window.electronAPI.meshcore.tcp.onDisconnected(() => {
          // Main reports a refused connect's close just after rejecting it, which can be after the
          // next connect started listening. A close before our socket opened is never ours.
          if (!socketOpen) return;
          notifyDisconnectedOnce(instance);
          rejectHandshake(new Error('MeshCore TCP connection closed during the handshake'));
        });
        this.cleanupFns = [offData, offDisc];
        await window.electronAPI.meshcore.tcp.connect(this.host, this.port);
        socketOpen = true;
        try {
          // meshcore.js waits for the first reply without a limit, and both the connect chain and
          // ConnectionDriver's lifecycle gate are held until this settles.
          await withTimeout(
            Promise.race([instance.onConnected(), closedDuringHandshake]),
            MESHCORE_TCP_HANDSHAKE_TIMEOUT_MS,
            'MeshCore TCP handshake',
          );
        } catch (e) {
          handshakeFailed = true;
          // Main holds one socket and does not know whose it is: close it before the chain moves on.
          await window.electronAPI.meshcore.tcp.disconnect().catch((err: unknown) => {
            console.debug('[IpcTcpConnection] disconnect after failed handshake', err);
          });
          throw e;
        }
      } catch (e) {
        console.error('mcL0994 [IpcTcpConnection] connect/onConnected error', e);
        this.releaseIpcListeners();
        throw e;
      }
    };

    const prev = IpcTcpConnection.meshcoreTcpConnectChain;
    let releaseChain!: () => void;
    IpcTcpConnection.meshcoreTcpConnectChain = new Promise<void>((resolve) => {
      releaseChain = resolve;
    });
    await prev;
    try {
      await runConnect();
    } finally {
      releaseChain();
    }
  }

  get connection(): Connection {
    if (!this.inner) throw new Error('IpcTcpConnection not connected');
    return this.inner;
  }

  cleanup(): void {
    if (this.inner) inboundRetireByConn.delete(this.inner);
    this.releaseIpcListeners();
  }
}

async function connectTcp(hostAddr: string): Promise<Connection> {
  const { host, port } = parseTcpAddress(hostAddr);
  const socketHost = formatHostForSocket(host);
  const tcp = new IpcTcpConnection(socketHost, port);
  await tcp.connect();
  return tcp.connection;
}

// ─── WebSocket companion (WADAMESH / meshcomod) ───────────────────────────────

const MESHCORE_WS_CONNECT_TIMEOUT_MS = 12_000;

class WebSocketCompanionConnection extends MeshcoreConnectionBase {
  private static meshcoreWsConnectChain: Promise<void> = Promise.resolve();
  private cleanupFns: (() => void)[] = [];
  private closed = false;
  private ownsBridge = false;
  private notifiedDisconnect = false;
  /** Set once connect() has failed: a write that fails later says nothing about the next link. */
  private connectFailed = false;

  constructor(private readonly url: string) {
    super();
  }

  private releaseIpcCleanupFns(): void {
    releaseIpcCleanupFns(this.cleanupFns);
  }

  private notifyDisconnectedOnce(): void {
    if (this.notifiedDisconnect) return;
    this.notifiedDisconnect = true;
    this.closed = true;
    this.ownsBridge = false;
    inboundRetireByConn.delete(this);
    this.releaseIpcCleanupFns();
    this.onDisconnected();
  }

  /**
   * WADAMESH writes each companion frame as one binary WebSocket message (no serial header).
   * Client-to-device messages still use the '<' + 16-bit length serial framing below.
   */
  private onSocketBytes(bytes: Uint8Array): void {
    if (this.closed) return;
    this.onFrameReceived(bytes);
  }

  private isClosed(): boolean {
    return this.closed;
  }

  async connect(): Promise<void> {
    const runConnect = async (): Promise<void> => {
      if (this.isClosed()) {
        throw new Error('WebSocket companion closed before connect');
      }
      let rejectDisconnect!: (err: Error) => void;
      const disconnectedDuringConnect = new Promise<never>((_resolve, reject) => {
        rejectDisconnect = reject;
      });
      // Prevent unhandled rejection if disconnect happens after onConnected resolves.
      void disconnectedDuringConnect.catch(() => undefined);

      inboundRetireByConn.set(this, () => {
        this.ownsBridge = false;
        this.closed = true;
        this.releaseIpcCleanupFns();
      });
      const offData = window.electronAPI.meshcore.ws.onData((bytes) => {
        this.onSocketBytes(bytes);
      });
      const offDisc = window.electronAPI.meshcore.ws.onDisconnected(() => {
        this.notifyDisconnectedOnce();
        rejectDisconnect(new Error('WebSocket companion disconnected during connect'));
      });
      this.cleanupFns = [offData, offDisc];
      this.ownsBridge = true;
      const openAndHandshake = async (): Promise<void> => {
        await window.electronAPI.meshcore.ws.connect(this.url);
        if (this.isClosed()) {
          throw new Error('WebSocket companion closed during connect');
        }
        await Promise.race([this.onConnected(), disconnectedDuringConnect]);
        if (this.isClosed()) {
          throw new Error('WebSocket companion closed during connect');
        }
      };
      try {
        // Limited in here, not around connect(): the limit must release the chain, and time spent
        // waiting for an earlier connect must not count.
        await withTimeout(
          openAndHandshake(),
          MESHCORE_WS_CONNECT_TIMEOUT_MS,
          `WebSocket companion connection timed out: ${this.url}`,
        );
      } catch (e: unknown) {
        this.connectFailed = true;
        inboundRetireByConn.delete(this);
        this.releaseIpcCleanupFns();
        // Always, as a failed write drops `ownsBridge` while main may still hold the socket: its
        // close report would then reach the next connect.
        this.ownsBridge = false;
        await window.electronAPI.meshcore.ws.disconnect().catch(() => undefined);
        throw e instanceof Error ? e : new Error('Could not open WebSocket companion address');
      }
    };

    const prev = WebSocketCompanionConnection.meshcoreWsConnectChain;
    let releaseChain!: () => void;
    WebSocketCompanionConnection.meshcoreWsConnectChain = new Promise<void>((resolve) => {
      releaseChain = resolve;
    });
    await prev;
    try {
      await runConnect();
    } finally {
      releaseChain();
    }
  }

  async sendToRadioFrame(data: Uint8Array): Promise<void> {
    if (this.closed) {
      throw new Error('WebSocket companion is not connected');
    }
    if (data.length > 0xffff) {
      throw new Error(`WebSocket companion frame too large (${data.length} bytes)`);
    }
    this.emit('tx', data);
    const frame = new Uint8Array(3 + data.length);
    frame[0] = Constants.SerialFrameTypes.Outgoing;
    frame[1] = data.length & 0xff;
    frame[2] = (data.length >> 8) & 0xff;
    frame.set(data, 3);
    try {
      await window.electronAPI.meshcore.ws.write(Array.from(frame));
    } catch (e: unknown) {
      if (this.connectFailed) {
        console.debug('[WebSocketCompanionConnection] write failed after connect was given up', e);
        throw e;
      }
      if (isMeshcoreTcpOpenHopDeadAccepted()) {
        console.debug('[WebSocketCompanionConnection] write on closed bridge', e);
      } else {
        console.warn('mcL1641 [WebSocketCompanionConnection] write failed', e);
      }
      this.notifyDisconnectedOnce();
      notifyMeshcoreTcpWriteDead();
      throw e;
    }
  }

  async close(): Promise<void> {
    const shouldDisconnectBridge = this.ownsBridge;
    this.closed = true;
    this.ownsBridge = false;
    inboundRetireByConn.delete(this);
    this.releaseIpcCleanupFns();
    if (!shouldDisconnectBridge) return;
    await window.electronAPI.meshcore.ws.disconnect().catch(() => undefined);
  }
}

async function connectWebSocket(url: string): Promise<Connection> {
  const conn = new WebSocketCompanionConnection(url);
  try {
    await conn.connect();
    return conn as unknown as Connection;
  } catch (e) {
    await conn.close().catch(() => undefined);
    throw e;
  }
}

// ─── Serial ───────────────────────────────────────────────────────────────────

/** WebSerialConnection instance — meshcore.js assigns `.writable` for frame writes. */
export type MeshcoreWebSerialConn = Connection & { writable: WritableStream<Uint8Array> };

/**
 * MeshCore's WebSerialConnection calls `this.writable.getWriter()` per frame write with no
 * serialization; concurrent init RPCs (getSelfInfo, getContacts, getChannels, setAdvertLatLong)
 * throw WritableStream locked and stall contact sync.
 *
 * Patch the connection instance (not the SerialPort) so native port methods keep correct `this`.
 */
export function patchMeshcoreWebSerialWritable(
  conn: MeshcoreWebSerialConn,
  rawWritable: WritableStream<Uint8Array>,
): void {
  conn.writable = createSerializedWritableStream(rawWritable);
}

async function openSerialPort(port: SerialPort): Promise<Connection> {
  try {
    await openSerialPortWithTimeout(port, 115200, 'MeshCore serial open');
  } catch (err) {
    logLoraSerialConnectedSnapshot('open failed', 'meshcore');
    throw err;
  }
  const rawWritable = port.writable;
  const conn = new (WebSerialConnection as unknown as new (port: unknown) => MeshcoreWebSerialConn)(
    port,
  );
  if (rawWritable) {
    patchMeshcoreWebSerialWritable(conn, rawWritable);
  }
  patchMeshcoreCompanionTxEchoFilter(conn);
  return conn;
}

async function connectSerial(): Promise<Connection> {
  if (!navigator.serial?.requestPort) throw new Error('Web Serial API not available');
  const port = await navigator.serial.requestPort();
  savePickedSerialPort('meshcore', port);
  return withExclusiveSerialPortClaim('meshcore', port, async () => {
    await closeSerialPortIfOpen(port);
    saveOpenedSerialPort('meshcore', port);
    return openSerialPort(port);
  });
}

/** Gesture-free serial reconnect using a previously granted port id or signature. */
export async function reconnectMeshcoreSerial(
  lastPortId?: string | null,
  opts?: { reopen?: boolean; retry?: boolean },
): Promise<Connection> {
  if (!navigator.serial?.getPorts) {
    throw new Error('Web Serial API not available');
  }
  const ports = await navigator.serial.getPorts();
  // A click on a saved radio means that one, the app itself the one that answered last.
  const isAppStart = isProtocolSerialRfAutoConnectInFlight('meshcore');
  const isByTheApp = opts?.reopen || isAppStart;
  let port: SerialPort;
  try {
    port = selectGrantedSerialPort(
      ports,
      lastPortId,
      opts?.reopen ? getLastClaimedSerialPort('meshcore') : null,
      isByTheApp
        ? loadLastSerialPortSignature('meshcore')
        : loadPickedSerialPortSignature('meshcore', lastPortId),
    );
  } catch (err) {
    if (isAmbiguousSerialPortMatchError(err)) {
      console.warn(
        'mcL1500 [MeshCoreTransport] reconnectMeshcoreSerial ambiguous serial match — opening port picker',
      );
      return connectSerial();
    }
    throw err;
  }
  return withExclusiveSerialPortClaim(
    'meshcore',
    port,
    async () => {
      await closeSerialPortIfOpen(port);
      if (isAppStart) noteSavedPortAsChosen('meshcore', ports);
      else saveOpenedSerialPort('meshcore', port, opts);
      return openSerialPort(port);
    },
    opts,
  );
}

// ─── BLE: sidecar GATT (all platforms) ───────────────────────────────────────

class IpcSidecarGattConnection {
  /** Serialises concurrent meshcore GATT connects to avoid adapter contention. */
  private static meshcoreConnectChain = Promise.resolve();

  private readonly peripheralId: string;
  private readonly sessionId: GattBleSessionId;
  private inner: GattIpcMeshcoreConnectionInstance | null = null;
  private cleanupFns: (() => void)[] = [];

  constructor(peripheralId: string, sessionId: GattBleSessionId = 'meshcore') {
    this.peripheralId = peripheralId;
    this.sessionId = sessionId;
  }

  /** Unsubscribe preload IPC listeners (idempotent). Does not disconnect GATT. */
  private releaseIpcListeners(): void {
    releaseIpcCleanupFns(this.cleanupFns);
  }

  async connect(): Promise<void> {
    const runConnect = async () => {
      const { sessionId } = this;
      const releaseListeners = (): void => {
        this.releaseIpcListeners();
      };

      class GattOverIpc extends MeshcoreConnectionBase {
        constructor(private readonly session: GattBleSessionId) {
          super();
        }
        async onConnected() {
          await withTimeout(
            (this as unknown as Connection).deviceQuery(
              Constants.SupportedCompanionProtocolVersion,
            ),
            MESHCORE_BLE_DEVICE_QUERY_TIMEOUT_MS,
            'MeshCore BLE deviceQuery',
          );
          this.emit('connected');
        }
        async sendToRadioFrame(data: Uint8Array) {
          this.emit('tx', data);
          await this.write(data);
        }
        async write(bytes: Uint8Array) {
          await window.electronAPI.gattToRadio(this.session, bytes);
        }
        async close() {
          inboundRetireByConn.delete(this);
          releaseListeners();
          await window.electronAPI.disconnectGatt(this.session);
        }
      }

      const instance = new GattOverIpc(sessionId) as unknown as GattIpcMeshcoreConnectionInstance;
      patchMeshcoreCompanionTxEchoFilter(instance);
      this.inner = instance;
      inboundRetireByConn.set(instance, () => {
        this.releaseIpcListeners();
      });

      let rejectHandshakeOnDisconnect: ((err: Error) => void) | undefined;
      const disconnectAbortsHandshake = new Promise<never>((_, reject) => {
        rejectHandshakeOnDisconnect = reject;
      });
      disconnectAbortsHandshake.catch(() => {});

      const offData = window.electronAPI.onGattFromRadio(({ sessionId: sid, bytes }) => {
        if (sid !== sessionId) return;
        const frame = bytes;
        instance.onFrameReceived(frame);
      });
      const offDisc = window.electronAPI.onGattDisconnected((sid) => {
        if (sid !== sessionId) return;
        console.warn(`mcL0995 [IpcSidecarGattConnection:${sessionId}] peripheral disconnected`);
        releaseListeners();
        instance.onDisconnected();
        const r = rejectHandshakeOnDisconnect;
        rejectHandshakeOnDisconnect = undefined;
        r?.(
          new Error(
            'BLE peripheral disconnected during handshake (pairing step finished or link lost — retry connect)',
          ),
        );
      });
      const offAbort = window.electronAPI.onGattConnectAborted(({ sessionId: sid, message }) => {
        if (sid !== sessionId) return;
        console.debug(
          `[IpcSidecarGattConnection:${sessionId}] connect aborted by main: ${message}`,
        );
        releaseListeners();
        const r = rejectHandshakeOnDisconnect;
        rejectHandshakeOnDisconnect = undefined;
        r?.(new Error(message));
      });
      this.cleanupFns = [offData, offDisc, offAbort];

      try {
        await withTimeout(
          connectGattWithScanBusyRetry(sessionId, this.peripheralId, {
            shouldAbort: () => getReticulumBleBondDesyncActive(),
          }),
          GATT_IPC_CONNECT_TIMEOUT_MS,
          'MeshCore BLE IPC open',
        );

        if (rejectHandshakeOnDisconnect === undefined) {
          console.warn(
            `mcL0996 [IpcSidecarGattConnection:${sessionId}] disconnect raced ahead of handshake — will fail immediately`,
          );
        }

        const handshakeStart = Date.now();
        await withTimeout(
          Promise.race([
            instance.onConnected().then(() => {
              rejectHandshakeOnDisconnect = undefined;
              notifyBlePrimaryRfLinkReady(sessionId);
              console.info(
                `[IpcSidecarGattConnection:${sessionId}] onConnected() resolved after ${
                  Date.now() - handshakeStart
                }ms`,
              );
            }),
            disconnectAbortsHandshake,
          ]),
          GATT_IPC_HANDSHAKE_TIMEOUT_MS,
          'MeshCore BLE protocol handshake',
        );
      } catch (err) {
        try {
          await window.electronAPI.disconnectGatt(sessionId);
        } catch (e: unknown) {
          console.debug('[renderer/lib/protocols/meshcore/MeshCoreTransport] catch:', e);
        }
        this.releaseIpcListeners();
        this.inner = null;
        throw err;
      }
    };

    if (this.sessionId !== 'meshcore') {
      await runConnect();
      return;
    }

    const prev = IpcSidecarGattConnection.meshcoreConnectChain;
    let releaseChain!: () => void;
    IpcSidecarGattConnection.meshcoreConnectChain = new Promise<void>((resolve) => {
      releaseChain = resolve;
    });
    await prev;
    try {
      await runConnect();
    } finally {
      releaseChain();
    }
  }

  get connection(): Connection {
    if (!this.inner) throw new Error('IpcSidecarGattConnection not connected');
    return this.inner as unknown as Connection;
  }

  cleanup(): void {
    if (this.inner) inboundRetireByConn.delete(this.inner);
    this.releaseIpcListeners();
    void window.electronAPI.disconnectGatt(this.sessionId).catch((e: unknown) => {
      console.debug('[MeshCoreTransport] GATT cleanup disconnect ' + String(e));
    });
  }
}

async function connectBleGatt(blePeripheralId: string): Promise<Connection> {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= GATT_IPC_CONNECT_MAX_ATTEMPTS; attempt++) {
    const gattConn = new IpcSidecarGattConnection(blePeripheralId);
    try {
      await gattConn.connect();
      return gattConn.connection;
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isRetryable = isMeshcoreRetryableBleErrorMessage(msg);
      console.warn(
        `mcL0997 [MeshCoreTransport] GATT BLE attempt ${attempt}/${GATT_IPC_CONNECT_MAX_ATTEMPTS} failed: ${msg}`,
      );
      gattConn.cleanup();
      if (!isRetryable || attempt >= GATT_IPC_CONNECT_MAX_ATTEMPTS) throw err;
      await new Promise<void>((r) => setTimeout(r, 1500));
    }
  }
  if (lastError instanceof Error) throw lastError;
  throw new Error('BLE connect failed');
}
