import { removeRendererStorageItem, setRendererStorageItem } from '@/renderer/lib/rendererStorage';
import { REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';

import type { MeshProtocol } from './types';
/**
 * Persist Web Serial port identity for gesture-free reconnect when `portId` is
 * missing or unstable (Electron/Chromium). Shared by MeshCore and Meshtastic.
 */

export const LAST_SERIAL_PORT_KEY = 'mesh-client:lastSerialPort';
export const LAST_SERIAL_PORT_SIGNATURE_KEY = 'mesh-client:lastSerialPortSignature';

/** Thrown when no granted port matches saved portId / USB signature. */
export const SERIAL_NO_MATCH_ERROR = 'No matching previously used serial device found';

/**
 * Thrown when two or more granted ports share the saved USB signature (e.g. Dual
 * CP2105 Standard + Enhanced COM). Callers should open the serial picker instead
 * of silently binding the first match.
 */
export const SERIAL_MULTIPLE_MATCH_ERROR = 'Multiple matching serial devices found';

/** Thrown when a reconnect finds that its port belongs to another protocol by now. */
export const SERIAL_PORT_TAKEN_ERROR = 'Another protocol uses this serial device now';

export interface SerialPortSignature {
  usbVendorId?: number;
  usbProductId?: number;
  bluetoothServiceClassId?: string;
  /** USB serial number when Chromium exposes it (helps disambiguate devices). */
  serialNumber?: string;
}

interface SerialPortFingerprint {
  portId: string | null;
  usbVendorId: number | null;
  usbProductId: number | null;
  serialNumber: string | null;
}

export function getPortSignature(port: SerialPort): SerialPortSignature {
  const info = port.getInfo();
  const serialNumber = info.serialNumber?.trim();
  return {
    usbVendorId: info.usbVendorId,
    usbProductId: info.usbProductId,
    bluetoothServiceClassId: info.bluetoothServiceClassId,
    ...(serialNumber ? { serialNumber } : {}),
  };
}

export function signaturesEqual(a: SerialPortSignature | null, b: SerialPortSignature): boolean {
  if (!a) return false;
  if (
    a.usbVendorId !== b.usbVendorId ||
    a.usbProductId !== b.usbProductId ||
    (a.bluetoothServiceClassId ?? null) !== (b.bluetoothServiceClassId ?? null)
  ) {
    return false;
  }
  // Only compare serialNumber when both sides expose it — Chromium may omit it on
  // one interface or after a driver reload; VID/PID(+BT) still match in that case.
  const aSn = a.serialNumber?.trim() || null;
  const bSn = b.serialNumber?.trim() || null;
  if (aSn && bSn && aSn !== bSn) return false;
  return true;
}

/** Ports of two devices: they were plugged in at the same time. */
const seenTogether = new WeakMap<SerialPort, WeakSet<SerialPort>>();

/** When each port was seen plugged in last. Ports that were seen together have the same number. */
const lastSeen = new WeakMap<SerialPort, number>();
let seenCount = 0;

export function noteDifferentDevices(a: SerialPort, b: SerialPort): void {
  for (const [port, other] of [
    [a, b],
    [b, a],
  ]) {
    seenTogether.set(port, (seenTogether.get(port) ?? new WeakSet()).add(other));
  }
}

/**
 * Whether `a` and `b` are two devices, which can be of the same model. A device gets a new port when
 * it is plugged in again, so that is only known of ports that were plugged in at the same time.
 */
export function areDifferentDevices(a: SerialPort, b: SerialPort): boolean {
  if (a === b) return false;
  if (a.connected && b.connected) noteDifferentDevices(a, b);
  return seenTogether.get(a)?.has(b) === true;
}

/** `ports` are plugged in now: see {@link areDifferentDevices} and {@link wasUnpluggedFirst}. */
export function notePluggedInPorts(ports: SerialPort[]): void {
  seenCount++;
  for (const [i, port] of ports.entries()) {
    lastSeen.set(port, seenCount);
    for (const other of ports.slice(i + 1)) areDifferentDevices(port, other);
  }
}

/** Whether `a` and `b` are two devices, and `b` was still plugged in when `a` was not any more. */
export function wasUnpluggedFirst(a: SerialPort, b: SerialPort): boolean {
  return areDifferentDevices(a, b) && (lastSeen.get(a) ?? 0) < (lastSeen.get(b) ?? 0);
}

export function loadLastSerialPortId(): string | null {
  try {
    return localStorage.getItem(LAST_SERIAL_PORT_KEY);
  } catch (e: unknown) {
    console.debug('[renderer/lib/serialPortSignature] catch:', e);

    return null;
  }
}

/**
 * The device that answered `protocol` last. Older versions saved only the one that any protocol
 * opened last. It still counts when `protocol` is not given or has none of its own.
 */
export function loadLastSerialPortSignature(protocol?: MeshProtocol): SerialPortSignature | null {
  try {
    const own = protocol && localStorage.getItem(`${LAST_SERIAL_PORT_SIGNATURE_KEY}:${protocol}`);
    const raw = own ?? localStorage.getItem(LAST_SERIAL_PORT_SIGNATURE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as SerialPortSignature;
  } catch (e: unknown) {
    console.debug('[renderer/lib/serialPortSignature] catch:', e);

    return null;
  }
}

/**
 * `protocol` gave up on its device. If another protocol has saved the same signature, a device that
 * fits can be the one of that protocol, so `protocol` does not look for its own any more.
 */
export function forgetAmbiguousSerialPortSignature(protocol: MeshProtocol): void {
  const savedFor = (p: MeshProtocol) =>
    localStorage.getItem(`${LAST_SERIAL_PORT_SIGNATURE_KEY}:${p}`);
  const others = REGISTERED_MESH_PROTOCOLS.filter((p) => p !== protocol);
  if (others.some((p) => savedFor(p) === savedFor(protocol))) {
    removeRendererStorageItem(`${LAST_SERIAL_PORT_SIGNATURE_KEY}:${protocol}`);
  }
}

/** Without `protocol`, saves the device that the whole app opened last. */
export function saveLastSerialPortSignature(port: SerialPort, protocol?: MeshProtocol): void {
  const key = LAST_SERIAL_PORT_SIGNATURE_KEY + (protocol ? `:${protocol}` : '');
  try {
    setRendererStorageItem(key, JSON.stringify(getPortSignature(port)));
  } catch (e: unknown) {
    console.debug('[renderer/lib/serialPortSignature] catch:', e);
  }
}

function fingerprintGrantedSerialPort(port: SerialPort): SerialPortFingerprint {
  const info = port.getInfo();
  const portId = (port as SerialPort & { portId?: string }).portId;
  const serialNumber = info.serialNumber?.trim();
  return {
    portId: portId ?? null,
    usbVendorId: info.usbVendorId ?? null,
    usbProductId: info.usbProductId ?? null,
    serialNumber: serialNumber || null,
  };
}

/** Debug triage when signature match fails or is ambiguous (Dual CP2105, etc.). */
function logGrantedSerialPortMatchFailure(
  reason: 'no-match' | 'ambiguous',
  ports: SerialPort[],
  lastPortId?: string | null,
  lastSignature?: SerialPortSignature | null,
): void {
  try {
    const detail = {
      reason,
      lastPortId: lastPortId ?? null,
      lastSignature: lastSignature ?? null,
      granted: ports.map(fingerprintGrantedSerialPort),
    };
    console.debug(`[serialPortSignature] selectGrantedSerialPort ${JSON.stringify(detail)}`);
  } catch (e: unknown) {
    console.debug('[renderer/lib/serialPortSignature] catch:', e);
  }
}

export function isAmbiguousSerialPortMatchError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes(SERIAL_MULTIPLE_MATCH_ERROR);
}

export function isSerialNoMatchError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes(SERIAL_NO_MATCH_ERROR);
}

export function isSerialPortTakenError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes(SERIAL_PORT_TAKEN_ERROR);
}

/**
 * Pick a granted SerialPort for auto-reconnect: match `portId` first, then
 * saved USB/Bluetooth signature. Does not fall back to an arbitrary port.
 * When 2+ ports share the saved signature, throws {@link SERIAL_MULTIPLE_MATCH_ERROR}
 * so callers open the picker instead of binding the wrong Dual CP2105 interface.
 *
 * With `ownPort`, the port the caller had, only that device matches. Otherwise the one that is
 * saved for `protocol` does, or without that the one that the app opened last.
 */
export function selectGrantedSerialPort(
  ports: SerialPort[],
  lastPortId?: string | null,
  ownPort?: SerialPort | null,
  protocol?: MeshProtocol,
): SerialPort {
  if (ports.length === 0) {
    throw new Error('No previously granted serial ports found');
  }
  notePluggedInPorts(ports);
  if (ownPort && ports.includes(ownPort)) return ownPort;
  let port: SerialPort | undefined;
  const wantedId = ownPort ? (ownPort as SerialPort & { portId?: string }).portId : lastPortId;
  if (wantedId) {
    port = (ports as (SerialPort & { portId?: string })[]).find((p) => p.portId === wantedId);
  }
  const lastSignature = ownPort ? getPortSignature(ownPort) : loadLastSerialPortSignature(protocol);
  if (!port && lastSignature) {
    const matches = ports.filter(
      (candidate) =>
        signaturesEqual(lastSignature, getPortSignature(candidate)) &&
        !(ownPort && areDifferentDevices(ownPort, candidate)),
    );
    if (matches.length > 1) {
      logGrantedSerialPortMatchFailure('ambiguous', ports, lastPortId, lastSignature);
      throw new Error(SERIAL_MULTIPLE_MATCH_ERROR);
    }
    port = matches[0];
  }
  if (!port) {
    logGrantedSerialPortMatchFailure('no-match', ports, lastPortId, lastSignature);
    throw new Error(SERIAL_NO_MATCH_ERROR);
  }
  return port;
}

export function persistSerialPortIdentity(port: SerialPort): void {
  saveLastSerialPortSignature(port);
  const portId = (port as SerialPort & { portId?: string }).portId;
  if (portId) {
    try {
      setRendererStorageItem(LAST_SERIAL_PORT_KEY, portId);
    } catch (e: unknown) {
      console.debug('[renderer/lib/serialPortSignature] catch:', e);
    }
  }
}
