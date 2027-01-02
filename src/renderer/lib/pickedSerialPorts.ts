/**
 * Which radio each saved serial device is. The port ids that the picker gives are new for every app
 * start, and granted ports do not have them, so a saved id alone does not find the radio again.
 */
import { REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';

import { parseStoredJson } from './parseStoredJson';
import { removeRendererStorageItem, setRendererStorageItem } from './rendererStorage';
import {
  getPortSignature,
  LAST_SERIAL_PORT_SIGNATURE_KEY,
  loadLastSerialPortSignature,
  type SerialPortSignature,
} from './serialPortSignature';
import type { MeshProtocol } from './types';

export const PICKED_SERIAL_PORTS_KEY = 'mesh-client:pickedSerialPorts';

/** Every saved device of three protocols with 20 each. */
export const PICKED_SERIAL_PORTS_MAX = 60;

interface PickedSerialPort {
  protocol?: string;
  portId: string;
  signature: SerialPortSignature;
}

function isPickedSerialPort(value: unknown): value is PickedSerialPort {
  const entry = value as { portId?: unknown; signature?: { serialNumber?: unknown } | null } | null;
  const signature = entry?.signature;
  return (
    typeof entry?.portId === 'string' &&
    typeof signature === 'object' &&
    signature !== null &&
    ['undefined', 'string'].includes(typeof signature.serialNumber)
  );
}

/** Newest first. */
function loadPickedSerialPorts(): PickedSerialPort[] {
  const stored = parseStoredJson<unknown>(
    localStorage.getItem(PICKED_SERIAL_PORTS_KEY),
    'pickedSerialPorts',
  );
  return Array.isArray(stored) ? stored.filter(isPickedSerialPort) : [];
}

function storePickedSerialPorts(picked: PickedSerialPort[]): void {
  try {
    setRendererStorageItem(
      PICKED_SERIAL_PORTS_KEY,
      JSON.stringify(picked.slice(0, PICKED_SERIAL_PORTS_MAX)),
    );
  } catch (e: unknown) {
    console.debug('[renderer/lib/pickedSerialPorts] catch:', e);
  }
}

let pickedPortId: string | null = null;

/** The panel answers the picker with `portId`. `requestPort` returns that port next. */
export function notePickedPortId(portId: string): void {
  pickedPortId = portId;
}

/** `requestPort` has returned `port` for `protocol`. */
export function savePickedSerialPort(protocol: MeshProtocol, port: SerialPort): void {
  const portId = pickedPortId;
  pickedPortId = null;
  if (!portId) return;
  removePickedSerialPort(protocol, portId);
  const signature = getPortSignature(port);
  storePickedSerialPorts([{ protocol, portId, signature }, ...loadPickedSerialPorts()]);
}

/** Older versions saved only the radio that was opened last. It still counts for their devices. */
export function loadPickedSerialPortSignature(
  protocol: MeshProtocol,
  portId?: string | null,
): SerialPortSignature | null {
  const picked = loadPickedSerialPorts().find(
    (entry) => entry.protocol === protocol && entry.portId === portId,
  );
  return picked?.signature ?? loadLastSerialPortSignature();
}

/** No saved device of `protocol` uses `portId` any more. */
export function removePickedSerialPort(protocol: MeshProtocol, portId: string): void {
  storePickedSerialPorts(
    loadPickedSerialPorts().filter(
      (picked) => picked.protocol !== protocol || picked.portId !== portId,
    ),
  );
}

/**
 * `protocol` gave up on its device. If another protocol has saved the same signature, a device that
 * fits can be the one of that protocol, so neither `protocol` itself nor a click on its saved device
 * looks for it any more.
 */
export function forgetAmbiguousSerialPortSignature(protocol: MeshProtocol): void {
  const savedFor = (p: MeshProtocol) =>
    localStorage.getItem(`${LAST_SERIAL_PORT_SIGNATURE_KEY}:${p}`);
  const ofOthers = REGISTERED_MESH_PROTOCOLS.filter((p) => p !== protocol).map(savedFor);
  if (ofOthers.includes(savedFor(protocol))) {
    removeRendererStorageItem(`${LAST_SERIAL_PORT_SIGNATURE_KEY}:${protocol}`);
  }
  storePickedSerialPorts(
    loadPickedSerialPorts().filter(
      (picked) =>
        picked.protocol !== protocol || !ofOthers.includes(JSON.stringify(picked.signature)),
    ),
  );
}
