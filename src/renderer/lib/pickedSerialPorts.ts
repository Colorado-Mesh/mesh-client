/**
 * Which radio each saved serial device is. The port ids that the picker gives are new for every app
 * start, and granted ports do not have them, so a saved id alone does not find the radio again.
 */
import { parseStoredJson } from './parseStoredJson';
import { setRendererStorageItem } from './rendererStorage';
import {
  getPortSignature,
  loadLastSerialPortSignature,
  type SerialPortSignature,
} from './serialPortSignature';

export const PICKED_SERIAL_PORTS_KEY = 'mesh-client:pickedSerialPorts';

/** Every saved device of three protocols with 20 each. */
export const PICKED_SERIAL_PORTS_MAX = 60;

interface PickedSerialPort {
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

/** `requestPort` has returned `port`. */
export function savePickedSerialPort(port: SerialPort): void {
  const portId = pickedPortId;
  pickedPortId = null;
  if (!portId) return;
  const others = loadPickedSerialPorts().filter((picked) => picked.portId !== portId);
  storePickedSerialPorts([{ portId, signature: getPortSignature(port) }, ...others]);
}

/** Older versions saved only the radio that was opened last. It still counts for their devices. */
export function loadPickedSerialPortSignature(portId?: string | null): SerialPortSignature | null {
  const picked = loadPickedSerialPorts().find((entry) => entry.portId === portId);
  return picked?.signature ?? loadLastSerialPortSignature();
}

/** No saved device uses `portId` any more. */
export function removePickedSerialPort(portId: string): void {
  storePickedSerialPorts(loadPickedSerialPorts().filter((picked) => picked.portId !== portId));
}
