import { MeshDevice } from '@meshtastic/core';
import { TransportWebSerial } from '@meshtastic/transport-web-serial';

import { formatHostForSocket, formatHostForUrl, parseConnectHostPort } from '@/shared/connectHost';
import type { GattBleSessionId } from '@/shared/electron-api.types';
import { MS_PER_SECOND } from '@/shared/timeConstants';

import { isMainProcessBleTimeoutMessage } from './bleConnectErrors';
import { connectGattWithScanBusyRetry } from './bleReconnectHelper';
import {
  assertMeshtasticSerialWebStreamsAvailable,
  assertTransportReadyForMeshDevice,
  formatJsonForRendererLog,
  getMeshtasticStreamsDiagnostics,
  logMeshtasticSerialStreamDiagnostics,
} from './connectionWebStreams';
import { notifyBlePrimaryRfLinkReady } from './meshcoreDualNobleBleInit';
import { armMeshtasticLateConfigureRetryableSwallow } from './meshtastic/meshtasticLateConfigureRetryableSwallow';
import { sendMeshtasticPhoneApiDisconnect } from './meshtastic/meshtasticPhoneApiDisconnect';
import { parseMeshtasticTcpAddress } from './parseMeshtasticTcpAddress';
import { loadPickedSerialPortSignature, savePickedSerialPort } from './pickedSerialPorts';
import { isProtocolSerialRfAutoConnectInFlight } from './protocolRfAutoConnectGate';
import {
  isBlePeripheralConflictErrorMessage,
  isBleScanBusyErrorMessage,
} from './reticulum/reticulumBleAdapterLease';
import { getReticulumBleBondDesyncActive } from './reticulum/reticulumBleBondDesync';
import { noteChosenPort, noteSavedPortAsChosen, saveOpenedSerialPort } from './serialChosenPort';
import {
  beginExclusiveSerialClaim,
  getLastClaimedSerialPort,
  logLoraSerialConnectedSnapshot,
  publishSerialOpenHold,
  releaseConflictingSerialSessionsUnlocked,
  withExclusiveSerialPortClaim,
} from './serialPortClaim';
import {
  closeSerialPortIfOpen,
  deassertSerialControlLines,
  SERIAL_OPEN_TIMEOUT_MS,
  withSerialTransportTimeout,
} from './serialPortRecovery';

export { closeSerialPortIfOpen };
import {
  getPortSignature,
  isAmbiguousSerialPortMatchError,
  loadLastSerialPortSignature,
  persistSerialPortIdentity,
  selectGrantedSerialPort,
} from './serialPortSignature';
import { TransportHttpIpc } from './transportHttpIpc';
import { TransportSidecarGatt } from './transportSidecarGatt';
import { TransportTcpIpc } from './transportTcpIpc';
import type { ConnectionType } from './types';

// HTTP base connection: timeouts and retries to avoid hanging on slow mDNS or flaky networks.
const HTTP_CONNECT_TIMEOUT_MS = 15_000;
/** Meshtastic native TCP streaming API (port 4403) connect timeout — matches main-process IPC. */
const TCP_CONNECT_TIMEOUT_MS = 20_000;
const BLE_CONNECT_MAX_ATTEMPTS = 2;
const BLE_CONNECT_RETRY_DELAY_MS = 1_500;

interface ConnectTimeoutTransport {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
}

/** Race connect against a timeout; always tears down transport on failure to avoid orphaned IPC sockets. */
async function connectTransportWithTimeout(
  transport: ConnectTimeoutTransport,
  timeoutMs: number,
  timeoutMessage: string,
): Promise<void> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(timeoutMessage));
    }, timeoutMs);
  });
  try {
    await Promise.race([transport.connect(), timeoutPromise]);
  } catch (err) {
    try {
      await transport.disconnect();
    } catch (e: unknown) {
      console.debug('[renderer/lib/connection] catch:', e);
    }
    throw err;
  } finally {
    if (timeoutId !== undefined) clearTimeout(timeoutId);
  }
}

/** Serialize GATT connects per session so overlapping attempts do not emit spurious disconnects. */
const gattConnectLocks = new Map<GattBleSessionId, Promise<void>>();

async function withGattConnectLock<T>(
  sessionId: GattBleSessionId,
  fn: () => Promise<T>,
): Promise<T> {
  const previous = gattConnectLocks.get(sessionId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  gattConnectLocks.set(sessionId, gate);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (gattConnectLocks.get(sessionId) === gate) {
      gattConnectLocks.delete(sessionId);
    }
  }
}

function logMeshtasticDeviceConnection(detail: string): void {
  const fn = window.electronAPI.log.logDeviceConnection;
  if (typeof fn === 'function') void fn(detail);
}

/** Maps opaque `pipeTo` failures inside @meshtastic/transport-web-serial to a clearer error. */
function rethrowIfTransportWebSerialPipeToFailed(err: unknown, phase: string): never {
  const msg = err instanceof Error ? err.message : String(err);
  if (!msg.includes('pipeTo')) {
    throw err instanceof Error ? err : new Error(String(err));
  }
  const diagJson = formatJsonForRendererLog({
    ...getMeshtasticStreamsDiagnostics(),
  });
  console.error(
    `mcL0804 [connection] Meshtastic serial ${phase}: pipeTo failure err=${msg} diagnostics=${diagJson}`,
  );
  throw new Error(
    `Meshtastic serial failed during ${phase} (Web Streams pipe). Often occurs when @meshtastic/core stream helpers are unavailable or the serial port streams are invalid. Diagnostics were logged to the console.`,
  );
}

/**
 * Create a BLE connection to a Meshtastic device via sidecar GATT (all platforms).
 * Sidecar ensure runs inside the main-process GATT proxy on connect/scan.
 */
export async function createBleConnection(
  peripheralId?: string,
  sessionId: GattBleSessionId = 'meshtastic',
): Promise<MeshDevice> {
  const connectStartedAt = performance.now();
  console.debug(
    `[connection] createBleConnection start peripheralId=${peripheralId ?? 'none'} sessionId=${sessionId}`,
  );

  if (!peripheralId) {
    throw new Error('BLE peripheral ID required');
  }
  // Subscribe to IPC events before telling main to connect, so no fromRadio
  // packets emitted during the initial drain are dropped.
  const transport = new TransportSidecarGatt(sessionId);
  let lastError: unknown = null;
  try {
    return await withGattConnectLock(sessionId, async () => {
      for (let attempt = 1; attempt <= BLE_CONNECT_MAX_ATTEMPTS; attempt++) {
        const attemptStartedAt = performance.now();
        try {
          // Waits out short Reticulum BLE RNode yields instead of hard-failing;
          // peripheral conflict and other errors still fail immediately.
          await connectGattWithScanBusyRetry(sessionId, peripheralId, {
            shouldAbort: () => getReticulumBleBondDesyncActive(),
          });
          notifyBlePrimaryRfLinkReady(sessionId);
          if (attempt > 1) {
            console.info(
              `[connection] createBleConnection recovered on retry ${formatJsonForRendererLog({
                sessionId,
                peripheralId,
                attempt,
                maxAttempts: BLE_CONNECT_MAX_ATTEMPTS,
                totalElapsedMs: performance.now() - connectStartedAt,
              })}`,
            );
          }
          console.debug('[connection] createBleConnection connected', peripheralId);
          console.debug(
            '[connection] createBleConnection elapsedMs',
            performance.now() - connectStartedAt,
          );
          assertTransportReadyForMeshDevice(transport, 'Meshtastic BLE (sidecar GATT)');
          return new MeshDevice(transport);
        } catch (err) {
          lastError = err;
          const message = err instanceof Error ? err.message : String(err);
          const isTimeout = isMainProcessBleTimeoutMessage(message) || /timed out/i.test(message);
          // Scan-busy already waited up to BLE_SCAN_BUSY_MAX_WAIT_MS; conflict is terminal.
          const noMoreAttempts =
            isBleScanBusyErrorMessage(message) || isBlePeripheralConflictErrorMessage(message);
          console.warn(
            `mcL0805 [connection] createBleConnection attempt failed ${formatJsonForRendererLog({
              sessionId,
              peripheralId,
              attempt,
              maxAttempts: BLE_CONNECT_MAX_ATTEMPTS,
              isTimeout,
              attemptElapsedMs: performance.now() - attemptStartedAt,
              totalElapsedMs: performance.now() - connectStartedAt,
              message,
            })}`,
          );
          if (noMoreAttempts || !isTimeout || attempt >= BLE_CONNECT_MAX_ATTEMPTS) {
            break;
          }
          await new Promise<void>((r) => setTimeout(r, BLE_CONNECT_RETRY_DELAY_MS));
        }
      }
      throw lastError instanceof Error ? lastError : new Error('BLE connection failed');
    });
  } catch (err) {
    transport.retireInbound();
    throw err;
  }
}

/**
 * Create a connection to a Meshtastic device.
 *
 * Serial: Triggers navigator.serial.requestPort() which Electron
 *   intercepts via select-serial-port.
 *
 * HTTP: Connects directly to a WiFi-enabled Meshtastic node.
 *
 * BLE: Use createBleConnection() instead.
 */
export async function createConnection(
  type: ConnectionType,
  httpAddress?: string,
): Promise<MeshDevice> {
  let transport: {
    toDevice: WritableStream;
    fromDevice: ReadableStream;
    disconnect?: () => Promise<void>;
  };

  switch (type) {
    case 'ble':
      throw new Error('Use createBleConnection(peripheralId) for BLE connections');

    case 'serial': {
      console.debug('[connection] createConnection: serial');
      if (!navigator.serial?.requestPort) {
        throw new Error('Web Serial API not available');
      }
      assertMeshtasticSerialWebStreamsAvailable();
      console.debug(
        `[connection] Meshtastic serial Web Streams OK ${formatJsonForRendererLog({
          ...getMeshtasticStreamsDiagnostics(),
        })}`,
      );
      const serialApi = navigator.serial;
      const origRequestPort = serialApi.requestPort.bind(serialApi);
      const capturedSerialPort: { port: SerialPort | null } = { port: null };
      // Open deadline starts after the user finishes requestPort — picker wait must not
      // burn SERIAL_OPEN_TIMEOUT_MS (Dual CP2105 ambiguous match → picker).
      let openTimeoutId: ReturnType<typeof setTimeout> | undefined;
      let rejectOpenTimeout: ((err: Error) => void) | undefined;
      const openTimeoutPromise = new Promise<never>((_, reject) => {
        rejectOpenTimeout = reject;
      });
      const startSerialOpenDeadline = (): void => {
        if (openTimeoutId !== undefined) return;
        openTimeoutId = setTimeout(() => {
          rejectOpenTimeout?.(
            new Error(`Serial connection timed out after ${SERIAL_OPEN_TIMEOUT_MS / 1000}s`),
          );
        }, SERIAL_OPEN_TIMEOUT_MS);
      };
      let endSerialClaim: (() => void) | undefined;
      let serialClaimAbandoned = false;
      serialApi.requestPort = async (options?: { filters?: unknown[] }) => {
        const p = await origRequestPort(options);
        savePickedSerialPort('meshtastic', p);
        startSerialOpenDeadline();
        capturedSerialPort.port = p;
        const end = await beginExclusiveSerialClaim('meshtastic');
        // Deadline may have fired while we waited on the claim queue — do not leak the lock.
        if (serialClaimAbandoned) {
          end();
          throw new Error(`Serial connection timed out after ${SERIAL_OPEN_TIMEOUT_MS / 1000}s`);
        }
        endSerialClaim = end;
        try {
          await releaseConflictingSerialSessionsUnlocked('meshtastic', p);
          noteChosenPort('meshtastic', p);
          await closeSerialPortIfOpen(p);
        } catch (err) {
          endSerialClaim();
          endSerialClaim = undefined;
          throw err;
        }
        return p;
      };
      try {
        const serialPromise = TransportWebSerial.create(115200);
        try {
          transport = await Promise.race([serialPromise, openTimeoutPromise]);
        } catch (err) {
          const timedOut =
            err instanceof Error && err.message.startsWith('Serial connection timed out');
          if (timedOut) {
            void serialPromise.then(
              (late) => {
                const opened = late as { disconnect?: () => Promise<void> };
                const port = capturedSerialPort.port;
                void Promise.resolve()
                  .then(() =>
                    typeof opened.disconnect === 'function' ? opened.disconnect() : undefined,
                  )
                  .catch((e: unknown) => {
                    console.debug(
                      '[connection] late TransportWebSerial.create disconnect ' +
                        (e instanceof Error ? e.message : String(e)),
                    );
                  })
                  .finally(() => {
                    if (port) void closeSerialPortIfOpen(port);
                  });
              },
              () => undefined,
            );
          }
          console.debug(
            `[connection] TransportWebSerial.create failed ${err instanceof Error ? err.message : String(err)}`,
          );
          logLoraSerialConnectedSnapshot('open failed', 'meshtastic');
          rethrowIfTransportWebSerialPipeToFailed(err, 'TransportWebSerial.create');
        }
        // DTR/RTS and the published hold stay inside the claim so a peer cannot
        // open the CDC between create() and session registration.
        const capturedForOpen = capturedSerialPort.port;
        if (capturedForOpen) {
          await deassertSerialControlLines(capturedForOpen);
          publishSerialOpenHold('meshtastic', capturedForOpen);
        }
      } finally {
        serialClaimAbandoned = true;
        endSerialClaim?.();
        endSerialClaim = undefined;
        if (openTimeoutId !== undefined) clearTimeout(openTimeoutId);
        serialApi.requestPort = origRequestPort;
      }
      const capturedAfterClose = capturedSerialPort.port;
      if (capturedAfterClose) {
        persistSerialPortIdentity(capturedAfterClose);
      }
      {
        const parts = ['transport=serial', 'stack=meshtastic'];
        if (capturedAfterClose) {
          const pid = (capturedAfterClose as SerialPort & { portId?: string }).portId;
          const sig = getPortSignature(capturedAfterClose);
          if (pid) parts.push(`portId=${pid}`);
          if (sig.usbVendorId != null) parts.push(`usbVendorId=${sig.usbVendorId}`);
          if (sig.usbProductId != null) parts.push(`usbProductId=${sig.usbProductId}`);
        }
        logMeshtasticDeviceConnection(parts.join(' '));
      }
      break;
    }

    case 'http': {
      if (!httpAddress) throw new Error('HTTP address required');
      let rawAddress = httpAddress.trim();
      const useTls = rawAddress.startsWith('https://');
      rawAddress = rawAddress.replace(/^https?:\/\//, '');
      rawAddress = rawAddress.replace(/\/+$/, '');
      const { host, port } = parseConnectHostPort(rawAddress, useTls ? 443 : 80);
      const urlHost = formatHostForUrl(host, port);
      console.debug(`[connection] createConnection: http address=${urlHost} tls=${useTls}`);
      const transport = new TransportHttpIpc(urlHost, useTls);
      await connectTransportWithTimeout(
        transport,
        HTTP_CONNECT_TIMEOUT_MS,
        `Connection to ${urlHost} timed out after ${HTTP_CONNECT_TIMEOUT_MS / 1000}s`,
      );
      logMeshtasticDeviceConnection(
        `transport=http stack=meshtastic host=${urlHost} tls=${useTls} port=${port}`,
      );
      assertTransportReadyForMeshDevice(transport, 'Meshtastic HTTP');
      return new MeshDevice(transport);
    }

    case 'tcp': {
      if (!httpAddress) throw new Error('TCP address required');
      const { host, port } = parseMeshtasticTcpAddress(httpAddress);
      const socketHost = formatHostForSocket(host);
      console.debug(`[connection] createConnection: tcp address=${socketHost}:${port}`);
      const transport = new TransportTcpIpc(socketHost, port);
      await connectTransportWithTimeout(
        transport,
        TCP_CONNECT_TIMEOUT_MS,
        `Connection to ${socketHost}:${port} timed out after ${TCP_CONNECT_TIMEOUT_MS / 1000}s`,
      );
      logMeshtasticDeviceConnection(
        `transport=tcp stack=meshtastic host=${socketHost} port=${port}`,
      );
      assertTransportReadyForMeshDevice(transport, 'Meshtastic TCP');
      return new MeshDevice(transport);
    }

    default:
      throw new Error(`Unknown connection type: ${type}`);
  }

  // NOTE: Do NOT call device.configure() here. It must be called AFTER
  // event subscriptions are set up in useMeshtasticRuntime, otherwise the initial
  // node/channel/config dump is emitted before any listeners exist.

  assertTransportReadyForMeshDevice(transport, 'Meshtastic serial');
  // eslint-disable-next-line @typescript-eslint/no-unsafe-argument -- External SDK value is validated by surrounding boundary logic.
  return new MeshDevice(transport as any);
}

/** Resolve the underlying Web Serial port from Meshtastic transport wrappers. */
export function getSerialPortFromMeshTransport(transport: unknown): SerialPort | null {
  const candidate = transport as { port?: SerialPort; connection?: SerialPort } | null | undefined;
  if (candidate?.port && typeof candidate.port.close === 'function') {
    return candidate.port;
  }
  if (candidate?.connection && typeof candidate.connection.close === 'function') {
    return candidate.connection;
  }
  return null;
}

/**
 * Resolve a BLE peripheral id from a MeshDevice transport when available.
 * Sidecar GATT transports do not expose a picker backfill helper; callers must
 * pass peripheralId into createBleConnection.
 */
export function getBlePeripheralIdFromMeshTransport(transport: unknown): string | null {
  const candidate = transport as { getConnectedDeviceId?: () => string | null } | null | undefined;
  if (typeof candidate?.getConnectedDeviceId === 'function') {
    return candidate.getConnectedDeviceId();
  }
  return null;
}

/**
 * Attempt to reconnect to a previously-granted serial port without
 * requiring a new user gesture. Uses navigator.serial.getPorts() to
 * enumerate ports that were previously granted permission.
 *
 * @param lastPortId - The portId stored from the last manual selection when
 *   Chromium exposes it; otherwise matching uses the USB/Bluetooth signature
 *   that `serialPortSignature.ts` has saved.
 */
export async function reconnectSerial(
  lastPortId?: string | null,
  opts?: { reopen?: boolean; retry?: boolean },
): Promise<MeshDevice> {
  if (!navigator.serial?.getPorts) {
    throw new Error('Web Serial API not available');
  }
  const ports = await navigator.serial.getPorts();
  console.debug(
    `[connection] reconnectSerial: getPorts returned ${ports.length} port(s), lastPortId=${lastPortId ?? 'none'}`,
  );
  // A click on a saved radio means that one, the app itself the one that answered last.
  const isAppStart = isProtocolSerialRfAutoConnectInFlight('meshtastic');
  const isByTheApp = opts?.reopen || isAppStart;
  let port: SerialPort;
  try {
    port = selectGrantedSerialPort(
      ports,
      lastPortId,
      opts?.reopen ? getLastClaimedSerialPort('meshtastic') : null,
      isByTheApp
        ? loadLastSerialPortSignature('meshtastic')
        : loadPickedSerialPortSignature('meshtastic', lastPortId),
    );
  } catch (err) {
    // Dual CP2105 (Standard + Enhanced) share VID/PID — open the picker instead of
    // binding the first match (Configure hangs on the non-companion UART).
    if (isAmbiguousSerialPortMatchError(err)) {
      console.warn(
        'mcL1499 [connection] reconnectSerial ambiguous serial match — opening port picker',
      );
      return createConnection('serial');
    }
    throw err;
  }
  let transport: Awaited<ReturnType<typeof TransportWebSerial.createFromPort>>;
  try {
    transport = await withExclusiveSerialPortClaim(
      'meshtastic',
      port,
      async () => {
        await closeSerialPortIfOpen(port);
        if (isAppStart) noteSavedPortAsChosen('meshtastic', ports);
        else saveOpenedSerialPort('meshtastic', port, opts);
        console.debug(
          `[connection] reconnectSerial: using port portId=${(port as SerialPort & { portId?: string }).portId ?? 'none'} usbVendor=${port.getInfo().usbVendorId ?? 'n/a'} usbProduct=${port.getInfo().usbProductId ?? 'n/a'}`,
        );

        assertMeshtasticSerialWebStreamsAvailable();
        console.debug(
          `[connection] reconnectSerial Web Streams OK ${formatJsonForRendererLog({
            ...getMeshtasticStreamsDiagnostics(),
          })}`,
        );
        const created = await withSerialTransportTimeout(
          TransportWebSerial.createFromPort(port, 115200),
          'Meshtastic serial reconnect',
        );
        await deassertSerialControlLines(port);
        return created;
      },
      opts,
    );
  } catch (err) {
    console.warn(
      `mcL0806 [connection] TransportWebSerial.createFromPort failed ${err instanceof Error ? err.message : String(err)}`,
    );
    logLoraSerialConnectedSnapshot('open failed', 'meshtastic');
    logMeshtasticSerialStreamDiagnostics('reconnectSerial createFromPort failed', null, port);
    rethrowIfTransportWebSerialPipeToFailed(err, 'TransportWebSerial.createFromPort');
  }
  {
    const sig = getPortSignature(port);
    const pid = (port as SerialPort & { portId?: string }).portId;
    const parts = ['transport=serial', 'stack=meshtastic'];
    if (pid) parts.push(`portId=${pid}`);
    if (sig.usbVendorId != null) parts.push(`usbVendorId=${sig.usbVendorId}`);
    if (sig.usbProductId != null) parts.push(`usbProductId=${sig.usbProductId}`);
    logMeshtasticDeviceConnection(parts.join(' '));
  }
  assertTransportReadyForMeshDevice(transport, 'Meshtastic serial (reconnect)');
  return new MeshDevice(transport);
}

/** Best-effort cancel of Meshtastic inbound decode stream (serial and HTTP). */
async function cancelMeshtasticFromDeviceBestEffort(
  transport: MeshDevice['transport'],
): Promise<void> {
  const fromDevice = transport.fromDevice as ReadableStream | undefined;
  if (!fromDevice || typeof fromDevice.cancel !== 'function') return;
  try {
    await fromDevice.cancel();
  } catch (e) {
    console.debug(
      `[connection] safeDisconnect fromDevice.cancel ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

/**
 * Safely disconnect from a device, handling transports that may not
 * have a disconnect() method (e.g. TransportHTTP).
 */
function isBenignMeshtasticDisconnectError(msg: string): boolean {
  return (
    msg.includes('not a function') ||
    msg.includes('already been closed') ||
    msg.includes('locked') ||
    msg.includes("reading 'close'") ||
    msg.includes('Cannot read properties of undefined')
  );
}

async function closeMeshtasticTransportStreamsBestEffort(
  transport: MeshDevice['transport'] | undefined,
): Promise<void> {
  if (!transport) return;
  try {
    const toDevice = transport.toDevice as
      { close?: () => Promise<void>; getWriter?: () => unknown } | undefined;
    if (toDevice != null && typeof toDevice.close === 'function') {
      await toDevice.close();
    }
  } catch (e) {
    console.debug(
      `[connection] safeDisconnect toDevice.close ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  await cancelMeshtasticFromDeviceBestEffort(transport);
  // device.disconnect() (SDK) can throw before reaching its own `await this.transport.disconnect()`
  // call (e.g. a race with an in-flight queue write/heartbeat) — ensure the underlying HTTP
  // polling interval / TCP socket is still torn down rather than left orphaned until the next
  // connect's defensive cleanup runs. Harmless no-op if already disconnected.
  const transportDisconnect = (transport as { disconnect?: () => Promise<void> }).disconnect;
  if (typeof transportDisconnect === 'function') {
    try {
      await transportDisconnect.call(transport);
    } catch (e) {
      console.debug(
        `[connection] safeDisconnect transport.disconnect ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
}

/** Wait after the PhoneAPI disconnect packet so a radio that is reading takes it before the flush. */
const MESHTASTIC_PHONE_API_DISCONNECT_GRACE_MS = MS_PER_SECOND / 4;

/** Cap for the serial part of safeDisconnect (grace, pipe abort, SDK disconnect). */
export const MESHTASTIC_SERIAL_DISCONNECT_TIMEOUT_MS = 5 * MS_PER_SECOND;

/**
 * Bumped when a serial disconnect attempt times out (after the caller's close), a new
 * attempt starts, or the real port is opened again. A late close through the retiring
 * transport's `port` / `connection` field no-ops once this moves on. The SerialPort
 * object's own `close` stays in place so the port's current owner can still close it.
 */
let meshtasticSerialDisconnectGeneration = 0;
/** Set when a disconnect times out so safeDisconnect can retire it after its own close. */
let pendingMeshtasticSerialDisconnectGeneration: number | null = null;
/**
 * The one shared `SerialPort.open` wrapper, if a disconnect attempt installed one.
 * A newer attempt keeps the true original, so restoring it cannot put an older wrapper back.
 */
let meshtasticSerialOpenGuard: {
  port: SerialPort;
  wrapped: SerialPort['open'];
  original: SerialPort['open'];
} | null = null;

function beginMeshtasticSerialDisconnectAttempt(): number {
  meshtasticSerialDisconnectGeneration += 1;
  return meshtasticSerialDisconnectGeneration;
}

function retireMeshtasticSerialDisconnectAttempt(generation: number): void {
  if (meshtasticSerialDisconnectGeneration === generation) {
    meshtasticSerialDisconnectGeneration += 1;
  }
}

/**
 * Abort the Web Serial transport's toDevice-to-port pipe and wait for it to settle.
 *
 * Failure point: `MeshDevice.disconnect()` closes `toDevice` first and only then lets
 * `transport.disconnect()` abort the pipe. Once its source is closed the pipe is shutting down:
 * it closes the port's writable and ignores the later abort. Chromium's serial writable close
 * drains (it completes only when every buffered byte reached the device), so a radio that is
 * not taking bytes (e.g. Meshtastic configure sent to a MeshCore radio) hangs teardown forever,
 * holds ConnectionDriver's lifecycle lock and keeps the USB port from every protocol. Aborting
 * first flushes the buffered bytes instead, and the port can close.
 * Not covered: a write still in flight (Chromium's buffer full). The pipe waits for it before
 * it aborts, so safeDisconnect also caps the whole serial teardown.
 * Fallback: a transport without these fields is left to `device.disconnect()`.
 */
async function abortMeshtasticSerialToDevicePipe(
  transport: MeshDevice['transport'],
): Promise<void> {
  const serialTransport = transport as {
    abortController?: AbortController;
    pipePromise?: Promise<void> | null;
  };
  const abortController = serialTransport.abortController;
  if (!abortController || typeof abortController.abort !== 'function') return;
  abortController.abort();
  const pipe = serialTransport.pipePromise;
  if (!pipe) return;
  try {
    await pipe;
  } catch (e) {
    console.debug(
      `[connection] safeDisconnect toDevice pipe abort ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

interface SerialPortCarrier {
  port?: SerialPort;
  connection?: SerialPort;
}

/**
 * Point the retiring transport's `port` or `connection` at a close that no-ops once this
 * generation is stale, and restore that field when the attempt finishes. The shared
 * SerialPort `close` is left alone. `open` is wrapped only so a concurrent reopen retires
 * this generation before the caller's close; it is restored only while it is still this
 * attempt's wrapper.
 */
function guardLateMeshtasticSerialClose(transport: object, generation: number): () => void {
  const holder = transport as SerialPortCarrier;
  const field: keyof SerialPortCarrier | null =
    holder.port && typeof holder.port.close === 'function'
      ? 'port'
      : holder.connection && typeof holder.connection.close === 'function'
        ? 'connection'
        : null;
  const port = field ? holder[field] : undefined;
  if (!field || !port) return () => undefined;
  const currentOpen = typeof port.open === 'function' ? port.open : null;
  const originalOpen =
    currentOpen &&
    meshtasticSerialOpenGuard?.port === port &&
    port.open === meshtasticSerialOpenGuard.wrapped
      ? meshtasticSerialOpenGuard.original
      : currentOpen;
  const wrappedOpen: SerialPort['open'] | null = originalOpen
    ? async (options: Parameters<SerialPort['open']>[0]) => {
        retireMeshtasticSerialDisconnectAttempt(generation);
        return originalOpen.call(port, options);
      }
    : null;
  if (wrappedOpen && originalOpen) {
    port.open = wrappedOpen;
    meshtasticSerialOpenGuard = { port, wrapped: wrappedOpen, original: originalOpen };
  }
  const guarded = {
    get readable() {
      return port.readable;
    },
    get writable() {
      return port.writable;
    },
    close: (): Promise<void> => {
      if (generation !== meshtasticSerialDisconnectGeneration) return Promise.resolve();
      return port.close();
    },
  } as SerialPort;
  holder[field] = guarded;
  return () => {
    if (holder[field] === guarded) holder[field] = port;
    if (!wrappedOpen || !originalOpen || port.open !== wrappedOpen) return;
    port.open = originalOpen;
    if (meshtasticSerialOpenGuard?.wrapped === wrappedOpen) meshtasticSerialOpenGuard = null;
  };
}

async function disconnectMeshtasticSerialDevice(
  device: MeshDevice,
  generation: number,
): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, MESHTASTIC_PHONE_API_DISCONNECT_GRACE_MS);
  });
  // Before device.disconnect() closes toDevice: see abortMeshtasticSerialToDevicePipe.
  await abortMeshtasticSerialToDevicePipe(device.transport);
  if (generation !== meshtasticSerialDisconnectGeneration) return;
  const port = getSerialPortFromMeshTransport(device.transport);
  const restore = port ? guardLateMeshtasticSerialClose(device.transport, generation) : null;
  try {
    await device.disconnect();
  } finally {
    restore?.();
  }
}

/**
 * Run the serial disconnect, giving up after MESHTASTIC_SERIAL_DISCONNECT_TIMEOUT_MS.
 * @returns false when it timed out; the port may then stay locked until the radio takes its
 *   buffered bytes or is unplugged, but the caller (and ConnectionDriver's lock) can move on.
 */
async function disconnectMeshtasticSerialWithin(device: MeshDevice): Promise<boolean> {
  const generation = beginMeshtasticSerialDisconnectAttempt();
  const disconnecting = disconnectMeshtasticSerialDevice(device, generation);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const outcome = await Promise.race([
    disconnecting.then(() => 'done' as const),
    new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => {
        resolve('timeout');
      }, MESHTASTIC_SERIAL_DISCONNECT_TIMEOUT_MS);
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
  if (outcome === 'done') return true;
  pendingMeshtasticSerialDisconnectGeneration = generation;
  void disconnecting.catch((e: unknown) => {
    console.debug(
      `[connection] late serial disconnect ${e instanceof Error ? e.message : String(e)}`,
    );
  });
  return false;
}

export async function safeDisconnect(device: MeshDevice): Promise<void> {
  // Arm the swallow window before teardown: device.disconnect() clears the SDK queue, so any
  // in-flight sendPacket().wait() then rejects with "Packet does not exist". These are expected
  // teardown races and must not surface as unhandled-rejection error logs.
  armMeshtasticLateConfigureRetryableSwallow();
  const isSerial = getSerialPortFromMeshTransport(device.transport) !== null;
  // Serial only: tell firmware PhoneAPI to reset before we drop the CDC streams (#895).
  if (isSerial) {
    await sendMeshtasticPhoneApiDisconnect(device);
  }
  try {
    if (!isSerial) {
      await device.disconnect();
    } else if (!(await disconnectMeshtasticSerialWithin(device))) {
      console.warn(
        `mcL1550 [connection] Meshtastic serial disconnect did not finish within ` +
          `${String(MESHTASTIC_SERIAL_DISCONNECT_TIMEOUT_MS)}ms; the radio is not taking data. ` +
          'Unplug and reconnect it to free the USB port.',
      );
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!isBenignMeshtasticDisconnectError(msg)) {
      console.warn(
        `mcL0807 [useMeshtasticRuntime] Disconnect error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    // HTTP and torn-down transports may lack disconnect() or already-closed streams.
    await closeMeshtasticTransportStreamsBestEffort(device.transport);
  } finally {
    const serialPort = getSerialPortFromMeshTransport(device.transport);
    if (serialPort) {
      await cancelMeshtasticFromDeviceBestEffort(device.transport);
      await closeSerialPortIfOpen(serialPort);
      if (pendingMeshtasticSerialDisconnectGeneration != null) {
        retireMeshtasticSerialDisconnectAttempt(pendingMeshtasticSerialDisconnectGeneration);
        pendingMeshtasticSerialDisconnectGeneration = null;
      }
      logMeshtasticSerialStreamDiagnostics(
        'safeDisconnect after serial teardown',
        device.transport,
        serialPort,
      );
    }
    // Always complete device streams to prevent memory leaks
    try {
      device.complete();
    } catch (e) {
      console.debug(
        `[connection] safeDisconnect complete ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
}
