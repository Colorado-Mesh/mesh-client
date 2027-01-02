/**
 * MeshCom network transports: EXTUDP (IPC), KISS/TCP (IPC), USB serial, BLE GATT.
 */

import { formatHostForSocket, parseConnectHostPort } from '@/shared/connectHost';
import {
  MESHCOM_KISS_TCP_PORT,
  MESHCOM_NETCONSOLE_PORT,
  MESHCOM_SERIAL_BAUD,
} from '@/shared/meshcomConstants';

import { connectGattWithScanBusyRetry } from '../../bleReconnectHelper';
import { closeSerialPortIfOpen } from '../../connection';
import { encodeMeshcomBleCommand, MESHCOM_BLE_HELLO } from '../../meshcom/meshcomBleFrame';
import { encodeMeshcomSerialLine } from '../../meshcom/meshcomSerial';
import { runMeshcomTcpAuth } from '../../meshcom/meshcomTcpAuth';
import { createSerializedWritableStream } from '../../meshtastic/meshtasticTransportLossDetection';
import { noteSerialTransportLoss } from '../../serialDeliveryHealth';
import {
  logLoraSerialConnectedSnapshot,
  withExclusiveSerialPortClaim,
} from '../../serialPortClaim';
import { openSerialPortWithTimeout } from '../../serialPortRecovery';
import { persistSerialPortIdentity } from '../../serialPortSignature';
import type { TransportParams } from '../../types';

export type MeshComTransportKind = 'udp' | 'tcp' | 'netconsole' | 'serial' | 'ble';

export interface MeshComConnection {
  readonly transport: MeshComTransportKind;
  write(bytes: Uint8Array | number[]): Promise<void>;
  /** Invoked for each inbound datagram / TCP chunk (raw bytes). */
  onData: ((bytes: Uint8Array) => void) | null;
  /** Invoked when the underlying IPC bridge reports disconnect. */
  onDisconnected: (() => void) | null;
  /**
   * Remove this connection's IPC listeners and queued bytes without closing a
   * socket another open still uses.
   */
  releaseLocal?(): void;
  close(): Promise<void>;
  /** Live Web Serial port for this session (serial transport only). */
  getSerialPort?(): SerialPort | null;
}

/** Thrown when auto serial open cannot use a granted port and must not open the picker. */
export const MESHCOM_SERIAL_NEEDS_RESELECT = 'MeshCom serial port needs reselect';

/** True when serial auto-open failed because a user must pick the port again. */
export function isMeshcomSerialNeedsReselectError(err: unknown): boolean {
  const message =
    typeof err === 'string'
      ? err
      : typeof err === 'object' && err !== null && 'message' in err
        ? String(err.message)
        : '';
  return (
    message.includes(MESHCOM_SERIAL_NEEDS_RESELECT) ||
    /Must be handling a user gesture/i.test(message) ||
    /No port selected by the user/i.test(message)
  );
}

export interface MeshComConnectionParams {
  transport: MeshComTransportKind;
  host?: string;
  peripheralId?: string;
  /** Gesture-free serial reconnect: Chromium portId or USB signature hint. */
  portSignature?: string | null;
  /**
   * When false, do not call `navigator.serial.requestPort()` (auto-reconnect / auto-connect).
   * Default true (manual Connect may show the picker).
   */
  allowPortPicker?: boolean;
  /** See {@link TransportParams}. */
  reopen?: boolean;
  /** Node `--passwd` for KISS auth / NET Console HMAC (empty = open access). */
  authPassword?: string;
}

function toUint8Array(bytes: Uint8Array | number[]): Uint8Array {
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}

function releaseCleanupFns(fns: (() => void)[]): void {
  for (const fn of fns) {
    try {
      fn();
    } catch (err) {
      console.debug(
        '[MeshComTransport] cleanup ' + (err instanceof Error ? err.message : String(err)),
      );
    }
  }
  fns.length = 0;
}

/** Ceiling on frames buffered before `Protocol.subscribe` attaches `onData`. */
const MAX_PENDING_INBOUND_FRAMES = 512;

function pushBoundedPendingFrame(queue: Uint8Array[], frame: Uint8Array): void {
  if (queue.length >= MAX_PENDING_INBOUND_FRAMES) {
    queue.shift();
  }
  queue.push(frame);
}

/** Counts the opens of main's one MeshCom TCP socket. Only the last one may close it. */
let tcpSocketOpens = 0;

/** Shared TCP (KISS / NET Console) auth + inbound delivery with pre-onData leftover queue. */
abstract class IpcMeshcomTcpConnectionBase implements MeshComConnection {
  abstract readonly transport: 'tcp' | 'netconsole';
  private _onData: ((bytes: Uint8Array) => void) | null = null;
  onDisconnected: (() => void) | null = null;
  protected cleanupFns: (() => void)[] = [];
  private socketOpen = 0;
  protected authGate = false;
  private authHandler: ((bytes: Uint8Array) => void) | null = null;
  private authAbort: AbortController | null = null;
  /** Raw bytes after auth OK, held until the protocol installs `onData`. */
  private pendingInbound: Uint8Array[] = [];

  constructor(
    protected readonly host: string,
    protected readonly port: number,
    protected readonly authPassword: string,
  ) {}

  get onData(): ((bytes: Uint8Array) => void) | null {
    return this._onData;
  }

  set onData(handler: ((bytes: Uint8Array) => void) | null) {
    this._onData = handler;
    if (!handler || this.pendingInbound.length === 0) return;
    const queued = this.pendingInbound;
    this.pendingInbound = [];
    for (const chunk of queued) {
      handler(chunk);
    }
  }

  protected deliverInbound(frame: Uint8Array): void {
    if (this.authGate) {
      this.authHandler?.(frame);
      return;
    }
    if (this._onData) {
      this._onData(frame);
      return;
    }
    pushBoundedPendingFrame(this.pendingInbound, frame);
  }

  protected async runAuthHandshake(label: string): Promise<void> {
    const offData = window.electronAPI.meshcom.tcp.onData((bytes) => {
      const frame = bytes;
      this.deliverInbound(frame);
    });
    const offDisc = window.electronAPI.meshcom.tcp.onDisconnected(() => {
      if (this.authGate && this.authAbort && !this.authAbort.signal.aborted) {
        this.authAbort.abort();
        return;
      }
      this.onDisconnected?.();
    });
    this.cleanupFns = [offData, offDisc];
    this.socketOpen = ++tcpSocketOpens;
    // Own cleanup until auth finishes (incl. tcp.connect failure).
    try {
      await window.electronAPI.meshcom.tcp.connect(this.host, this.port);

      this.authAbort = new AbortController();
      this.authGate = true;
      const result = await runMeshcomTcpAuth(
        {
          write: (b) => window.electronAPI.meshcom.tcp.write(Array.from(b)),
          onData: (handler) => {
            this.authHandler = handler;
            return () => {
              this.authHandler = null;
            };
          },
        },
        this.authPassword,
        { signal: this.authAbort.signal },
      );
      if (result.status === 'rejected') {
        throw new Error(`MeshCom ${label} auth: ${result.reason}`);
      }
      // Drop the auth gate before leftover delivery so bytes reach onData / the queue.
      this.authGate = false;
      this.authHandler = null;
      if (result.status === 'ok' && result.leftover.length > 0) {
        this.deliverInbound(result.leftover);
      }
    } catch (err) {
      await this.close();
      throw err;
    } finally {
      this.authGate = false;
      this.authHandler = null;
      this.authAbort = null;
    }
  }

  async write(bytes: Uint8Array | number[]): Promise<void> {
    await window.electronAPI.meshcom.tcp.write(Array.from(toUint8Array(bytes)));
  }

  /** Unsubscribe this open only. The shared TCP socket stays up for the live sibling. */
  releaseLocal(): void {
    if (this.authAbort && !this.authAbort.signal.aborted) {
      this.authAbort.abort();
    }
    this.pendingInbound = [];
    this._onData = null;
    this.onDisconnected = null;
    this.authHandler = null;
    releaseCleanupFns(this.cleanupFns);
  }

  async close(): Promise<void> {
    this.releaseLocal();
    if (this.socketOpen !== tcpSocketOpens) return;
    await window.electronAPI.meshcom.tcp.disconnect();
  }
}

class IpcUdpConnection implements MeshComConnection {
  readonly transport = 'udp' as const;
  onDisconnected: (() => void) | null = null;
  private cleanupFns: (() => void)[] = [];
  private _onData: ((bytes: Uint8Array) => void) | null = null;
  /** Datagrams that arrive after connect but before Protocol.subscribe sets onData. */
  private pendingInbound: Uint8Array[] = [];

  constructor(private readonly host: string) {}

  get onData(): ((bytes: Uint8Array) => void) | null {
    return this._onData;
  }

  set onData(handler: ((bytes: Uint8Array) => void) | null) {
    this._onData = handler;
    if (!handler || this.pendingInbound.length === 0) return;
    const queued = this.pendingInbound;
    this.pendingInbound = [];
    for (const chunk of queued) {
      handler(chunk);
    }
  }

  private deliverInbound(frame: Uint8Array): void {
    if (this._onData) {
      this._onData(frame);
      return;
    }
    pushBoundedPendingFrame(this.pendingInbound, frame);
  }

  async connect(): Promise<void> {
    const offData = window.electronAPI.meshcom.udp.onData((bytes) => {
      const frame = bytes;
      this.deliverInbound(frame);
    });
    const offDisc = window.electronAPI.meshcom.udp.onDisconnected(() => {
      this.onDisconnected?.();
    });
    this.cleanupFns = [offData, offDisc];
    try {
      await window.electronAPI.meshcom.udp.connect(this.host);
    } catch (err) {
      this.releaseLocal();
      throw err;
    }
  }

  async write(bytes: Uint8Array | number[]): Promise<void> {
    await window.electronAPI.meshcom.udp.write(Array.from(toUint8Array(bytes)));
  }

  /** Unsubscribe this open only. The shared UDP socket stays up for the live sibling. */
  releaseLocal(): void {
    this._onData = null;
    this.pendingInbound = [];
    this.onDisconnected = null;
    releaseCleanupFns(this.cleanupFns);
  }

  async close(): Promise<void> {
    this.releaseLocal();
    await window.electronAPI.meshcom.udp.disconnect();
  }
}

class IpcKissTcpConnection extends IpcMeshcomTcpConnectionBase {
  readonly transport = 'tcp' as const;

  async connect(): Promise<void> {
    await this.runAuthHandshake('KISS');
  }
}

/**
 * NET Console (:2323) — plaintext console after HMAC; ExtUDP JSON via `--setinfo on`.
 * Reuses the MeshCom TCP IPC bridge (single socket; mutually exclusive with KISS).
 */
class IpcNetConsoleConnection extends IpcMeshcomTcpConnectionBase {
  readonly transport = 'netconsole' as const;

  async connect(): Promise<void> {
    await this.runAuthHandshake('NET Console');
    // Enable ExtUDP-style JSON console output (gomeshcom / firmware NET Console).
    // Retain cleanup ownership until this write succeeds.
    try {
      await this.write(encodeMeshcomSerialLine('--setinfo on'));
    } catch (err) {
      await this.close();
      throw err;
    }
  }
}

/** MeshCom's open connection on a port. */
const serialConnections = new WeakMap<SerialPort, MeshComConnection>();

/** Closes MeshCom's connection on `port`, if any. The port itself cannot close while it is read. */
export async function closeMeshcomSerialConnection(port: SerialPort): Promise<void> {
  await serialConnections.get(port)?.close();
}

/** Web Serial console at {@link MESHCOM_SERIAL_BAUD}. */
class WebSerialMeshComConnection implements MeshComConnection {
  readonly transport = 'serial' as const;
  onDisconnected: (() => void) | null = null;

  private port: SerialPort | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writable: WritableStream<Uint8Array> | null = null;
  private closed = false;
  private portClosing: Promise<void> | null = null;
  private disconnectListener: ((event: Event) => void) | null = null;
  private _onData: ((bytes: Uint8Array) => void) | null = null;
  /** Chunks that arrive after connect but before Protocol.subscribe sets onData. */
  private pendingInbound: Uint8Array[] = [];

  constructor(
    private readonly portSignature?: string | null,
    private readonly allowPortPicker = true,
    private readonly reopen = false,
  ) {}

  get onData(): ((bytes: Uint8Array) => void) | null {
    return this._onData;
  }

  set onData(handler: ((bytes: Uint8Array) => void) | null) {
    this._onData = handler;
    if (!handler || this.pendingInbound.length === 0) return;
    const queued = this.pendingInbound;
    this.pendingInbound = [];
    for (const chunk of queued) {
      handler(chunk);
    }
  }

  private deliverInbound(frame: Uint8Array): void {
    if (this._onData) {
      this._onData(frame);
      return;
    }
    pushBoundedPendingFrame(this.pendingInbound, frame);
  }

  async connect(): Promise<void> {
    if (!navigator.serial) {
      throw new Error('Web Serial API not available');
    }

    let port: SerialPort;
    if (this.portSignature) {
      const ports = await navigator.serial.getPorts();
      // MeshCom-scoped portId only — never the shared USB signature (that can bind another
      // protocol's / flasher device). Empty grants or no id match → chooser (manual only).
      if (ports.length === 0) {
        console.warn('mcL1503 [MeshComTransport] no granted serial ports — opening port picker');
        if (!this.allowPortPicker) {
          throw new Error(MESHCOM_SERIAL_NEEDS_RESELECT);
        }
        port = await navigator.serial.requestPort();
      } else {
        const wantId = this.portSignature;
        const match = (ports as (SerialPort & { portId?: string })[]).find(
          (candidate) => candidate.portId === wantId,
        );
        if (match) {
          port = match;
        } else {
          console.warn('mcL1502 [MeshComTransport] no matching serial port — opening port picker');
          if (!this.allowPortPicker) {
            throw new Error(MESHCOM_SERIAL_NEEDS_RESELECT);
          }
          port = await navigator.serial.requestPort();
        }
      }
    } else if (!this.allowPortPicker) {
      throw new Error(MESHCOM_SERIAL_NEEDS_RESELECT);
    } else {
      port = await navigator.serial.requestPort();
    }

    await withExclusiveSerialPortClaim(
      'meshcom',
      port,
      async () => {
        // A radio picked once more, or opened again after a wake that its USB link survived.
        await closeMeshcomSerialConnection(port);
        await closeSerialPortIfOpen(port);
        persistSerialPortIdentity(port);
        try {
          await openSerialPortWithTimeout(port, MESHCOM_SERIAL_BAUD, 'MeshCom serial open');
        } catch (err) {
          logLoraSerialConnectedSnapshot('open failed', 'meshcom');
          throw err;
        }
      },
      { reopen: this.reopen },
    );

    this.port = port;
    serialConnections.set(port, this);
    const rawWritable = port.writable;
    if (!rawWritable) {
      serialConnections.delete(port);
      await closeSerialPortIfOpen(port);
      this.port = null;
      throw new Error('MeshCom serial port has no writable stream');
    }
    this.writable = createSerializedWritableStream(rawWritable);

    this.disconnectListener = () => {
      void this.handlePortDisconnect();
    };
    port.addEventListener('disconnect', this.disconnectListener);

    void this.startReadLoop(port);
  }

  getSerialPort(): SerialPort | null {
    return this.port;
  }

  private async startReadLoop(port: SerialPort): Promise<void> {
    const readable = port.readable;
    if (!readable) {
      await this.handlePortDisconnect();
      return;
    }
    const reader = readable.getReader();
    this.reader = reader;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done || this.closed) break;
        if (value.byteLength > 0) {
          this.deliverInbound(value);
        }
      }
    } catch (err) {
      if (!this.closed) {
        console.warn(
          'mcL0992 [MeshComTransport] serial read ' +
            (err instanceof Error ? err.message : String(err)),
        );
        noteSerialTransportLoss({ connectionType: 'serial', protocol: 'meshcom' });
      }
    } finally {
      try {
        reader.releaseLock();
      } catch (e: unknown) {
        console.debug('[renderer/lib/protocols/meshcom/MeshComTransport] catch:', e);
      }
      if (this.reader === reader) this.reader = null;
      if (!this.closed) {
        await this.handlePortDisconnect();
      }
    }
  }

  private async handlePortDisconnect(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.detachDisconnectListener();
    this.onDisconnected?.();
    this.portClosing ??= this.teardownPort();
    await this.portClosing;
  }

  private detachDisconnectListener(): void {
    if (this.port && this.disconnectListener) {
      this.port.removeEventListener('disconnect', this.disconnectListener);
    }
    this.disconnectListener = null;
  }

  private async teardownPort(): Promise<void> {
    const reader = this.reader;
    this.reader = null;
    if (reader) {
      try {
        await reader.cancel();
      } catch (e: unknown) {
        console.debug('[renderer/lib/protocols/meshcom/MeshComTransport] catch:', e);
      }
      try {
        reader.releaseLock();
      } catch (e: unknown) {
        console.debug('[renderer/lib/protocols/meshcom/MeshComTransport] catch:', e);
      }
    }
    this.writable = null;
    const port = this.port;
    this.port = null;
    if (port) {
      await closeSerialPortIfOpen(port);
      if (serialConnections.get(port) === this) serialConnections.delete(port);
    }
  }

  async write(bytes: Uint8Array | number[]): Promise<void> {
    if (!this.writable || this.closed) {
      throw new Error('MeshCom serial port is not open');
    }
    const writer = this.writable.getWriter();
    try {
      await writer.write(toUint8Array(bytes));
    } finally {
      try {
        writer.releaseLock();
      } catch (e: unknown) {
        console.debug('[renderer/lib/protocols/meshcom/MeshComTransport] catch:', e);
      }
    }
  }

  async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.detachDisconnectListener();
      this.portClosing = this.teardownPort();
    }
    await this.portClosing;
  }
}

/** Sidecar GATT Nordic UART + MeshCom `{HELLO}` handshake. */
class IpcBleMeshComConnection implements MeshComConnection {
  readonly transport = 'ble' as const;
  onDisconnected: (() => void) | null = null;

  private readonly sessionId = 'meshcom' as const;
  private cleanupFns: (() => void)[] = [];
  private connected = false;
  private _onData: ((bytes: Uint8Array) => void) | null = null;
  /** Notifications that arrive after HELLO but before Protocol.subscribe sets onData. */
  private pendingFromRadio: Uint8Array[] = [];

  constructor(private readonly peripheralId: string) {}

  get onData(): ((bytes: Uint8Array) => void) | null {
    return this._onData;
  }

  set onData(cb: ((bytes: Uint8Array) => void) | null) {
    this._onData = cb;
    if (!cb || this.pendingFromRadio.length === 0) return;
    const queued = this.pendingFromRadio;
    this.pendingFromRadio = [];
    for (const frame of queued) cb(frame);
  }

  private deliverFromRadio(frame: Uint8Array): void {
    if (this._onData) {
      this._onData(frame);
      return;
    }
    pushBoundedPendingFrame(this.pendingFromRadio, frame.slice());
  }

  async connect(): Promise<void> {
    const { sessionId } = this;
    // Main has one MeshCom session, and reports its end before it answers. Listening before that,
    // this connect would take the end of an older link for its own.
    await window.electronAPI.disconnectGatt(sessionId).catch((e: unknown) => {
      console.debug('[renderer/lib/protocols/meshcom/MeshComTransport] catch:', e);
    });
    const connectAbortState: { disconnected: boolean } = { disconnected: false };
    let rejectOnDisconnect: ((err: Error) => void) | undefined;
    const disconnectAborts = new Promise<never>((_, reject) => {
      rejectOnDisconnect = reject;
    });
    disconnectAborts.catch((e: unknown) => {
      console.debug('[renderer/lib/protocols/meshcom/MeshComTransport] catch:', e);
    });

    const offData = window.electronAPI.onGattFromRadio(({ sessionId: sid, bytes }) => {
      if (sid !== sessionId) return;
      const frame = bytes;
      this.deliverFromRadio(frame);
    });
    const offDisc = window.electronAPI.onGattDisconnected((sid) => {
      if (sid !== sessionId) return;
      connectAbortState.disconnected = true;
      releaseCleanupFns(this.cleanupFns);
      this.connected = false;
      this.pendingFromRadio = [];
      const r = rejectOnDisconnect;
      rejectOnDisconnect = undefined;
      r?.(new Error('MeshCom BLE peripheral disconnected during connect'));
      this.onDisconnected?.();
    });
    this.cleanupFns = [offData, offDisc];

    const throwIfDisconnected = (): void => {
      if (connectAbortState.disconnected) {
        throw new Error('MeshCom BLE peripheral disconnected during connect');
      }
    };

    try {
      await Promise.race([
        connectGattWithScanBusyRetry(sessionId, this.peripheralId),
        disconnectAborts,
      ]);
      throwIfDisconnected();
      await Promise.race([
        window.electronAPI.gattToRadio(sessionId, MESHCOM_BLE_HELLO),
        disconnectAborts,
      ]);
      throwIfDisconnected();
      rejectOnDisconnect = undefined;
      this.connected = true;
    } catch (err) {
      rejectOnDisconnect = undefined;
      try {
        await window.electronAPI.disconnectGatt(sessionId);
      } catch (e: unknown) {
        console.debug('[renderer/lib/protocols/meshcom/MeshComTransport] catch:', e);
      }
      releaseCleanupFns(this.cleanupFns);
      this.connected = false;
      this.pendingFromRadio = [];
      throw err;
    }
  }

  async write(bytes: Uint8Array | number[]): Promise<void> {
    if (!this.connected) {
      throw new Error('MeshCom BLE is not connected');
    }
    const data = toUint8Array(bytes);
    // Already a phone frame (len byte matches buffer length).
    if (data.length >= 2 && data[0] === data.length) {
      await window.electronAPI.gattToRadio(this.sessionId, data);
      return;
    }
    const text = new TextDecoder('utf-8', { fatal: false }).decode(data).replace(/\r?\n$/, '');
    // Console commands (`--…`) and `{DST}text` injects need BLE CMD framing.
    if (text.startsWith('--') || /^\{[^}]+\}/.test(text)) {
      await window.electronAPI.gattToRadio(this.sessionId, encodeMeshcomBleCommand(text));
      return;
    }
    await window.electronAPI.gattToRadio(this.sessionId, data);
  }

  /** Unsubscribe this open only. The shared GATT session stays up for the live sibling. */
  releaseLocal(): void {
    releaseCleanupFns(this.cleanupFns);
    this.connected = false;
    this._onData = null;
    this.onDisconnected = null;
    this.pendingFromRadio = [];
  }

  async close(): Promise<void> {
    this.releaseLocal();
    await window.electronAPI.disconnectGatt(this.sessionId).catch((e: unknown) => {
      console.debug('[MeshComTransport] BLE disconnect ' + String(e));
    });
  }
}

/** Open a MeshCom companion connection for the given transport params. */
export async function createMeshComConnection(
  params: MeshComConnectionParams,
): Promise<MeshComConnection> {
  switch (params.transport) {
    case 'udp': {
      if (!params.host) throw new Error('MeshCom UDP requires host');
      const { host } = parseConnectHostPort(params.host, 0);
      const socketHost = formatHostForSocket(host);
      const conn = new IpcUdpConnection(socketHost);
      await conn.connect();
      return conn;
    }
    case 'tcp': {
      if (!params.host) throw new Error('MeshCom KISS/TCP requires host');
      const { host, port } = parseConnectHostPort(params.host, MESHCOM_KISS_TCP_PORT);
      const socketHost = formatHostForSocket(host);
      const conn = new IpcKissTcpConnection(socketHost, port, params.authPassword ?? '');
      await conn.connect();
      return conn;
    }
    case 'netconsole': {
      if (!params.host) throw new Error('MeshCom NET Console requires host');
      const { host, port } = parseConnectHostPort(params.host, MESHCOM_NETCONSOLE_PORT);
      const socketHost = formatHostForSocket(host);
      const conn = new IpcNetConsoleConnection(socketHost, port, params.authPassword ?? '');
      await conn.connect();
      return conn;
    }
    case 'serial': {
      const conn = new WebSerialMeshComConnection(
        params.portSignature,
        params.allowPortPicker !== false,
        params.reopen === true,
      );
      await conn.connect();
      return conn;
    }
    case 'ble': {
      if (!params.peripheralId) throw new Error('MeshCom BLE peripheral ID required');
      const conn = new IpcBleMeshComConnection(params.peripheralId);
      await conn.connect();
      return conn;
    }
    default: {
      const _exhaustive: never = params.transport;
      throw new Error(`MeshCom unsupported transport: ${String(_exhaustive)}`);
    }
  }
}

/** Map ConnectionDriver {@link TransportParams} onto MeshCom transport params. */
export function transportParamsToMeshCom(
  params: TransportParams,
  opts?: { authPassword?: string },
): MeshComConnectionParams {
  const authPassword = opts?.authPassword ?? '';
  switch (params.type) {
    case 'udp':
      return { transport: 'udp', host: params.host };
    case 'tcp':
      return { transport: 'tcp', host: params.host, authPassword };
    case 'http':
      // KISS UI uses `'http'` like MeshCore companion TCP.
      return { transport: 'tcp', host: params.host, authPassword };
    case 'netconsole':
      return { transport: 'netconsole', host: params.host, authPassword };
    case 'serial':
      return {
        transport: 'serial',
        portSignature: params.portSignature,
        ...(params.allowPortPicker === false ? { allowPortPicker: false } : {}),
        ...(params.reopen ? { reopen: true } : {}),
      };
    case 'ble':
      return { transport: 'ble', peripheralId: params.peripheralId };
    default:
      throw new Error(
        `MeshCom unsupported TransportParams type: ${(params as { type: string }).type}`,
      );
  }
}
