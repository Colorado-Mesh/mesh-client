import { isOtherThanChosen } from './serialChosenPort';
import { serialPortMatchesPersistedIdentity } from './serialPortRecovery';
import type { MeshProtocol } from './types';

export interface SerialDisconnectTarget {
  isSerialConnected: () => boolean;
  onDisconnected: () => void;
  /** Live Web Serial port for this protocol's RF session, when known. */
  getOpenSerialPort?: () => SerialPort | null;
  /**
   * Tear down this protocol's serial RF hold (latch explicit disconnect + driver disconnect)
   * so another protocol can open the same USB device.
   */
  releaseHold?: () => Promise<void>;
  /**
   * Called before `releaseHold`. Returns what opens the radio again after it, as after a lost link.
   * Without it, the protocol stays disconnected.
   */
  rememberLink?: () => () => void;
  /** Ends its connect that still waits for the first answer. False when none does. */
  endUnansweredConnect?: () => boolean;
  /** It uses its last USB port, or the app opens that again by itself: at the latest at a wake. */
  keepsLastPort?: () => boolean;
}

const serialDisconnectTargets = new Map<MeshProtocol, SerialDisconnectTarget | null>();

/** Debounce duplicate per-port + global service disconnect notifications. */
let lastSerialDisconnectNotifyAt = 0;
const SERIAL_DISCONNECT_DEBOUNCE_MS = 500;

function registerSerialDisconnectTarget(
  protocol: MeshProtocol,
  target: SerialDisconnectTarget | null,
): void {
  serialDisconnectTargets.set(protocol, target);
}

export function registerMeshtasticSerialDisconnectTarget(
  target: SerialDisconnectTarget | null,
): void {
  registerSerialDisconnectTarget('meshtastic', target);
}

export function registerMeshcoreSerialDisconnectTarget(
  target: SerialDisconnectTarget | null,
): void {
  registerSerialDisconnectTarget('meshcore', target);
}

export function registerMeshcomSerialDisconnectTarget(target: SerialDisconnectTarget | null): void {
  registerSerialDisconnectTarget('meshcom', target);
}

/** Snapshot of registered serial disconnect targets (for same-port claim / yield). */
export function getRegisteredSerialDisconnectTargets(): ReadonlyMap<
  MeshProtocol,
  SerialDisconnectTarget | null
> {
  return serialDisconnectTargets;
}

export function routeSerialServiceDisconnect(port: SerialPort): void {
  if (!serialPortMatchesPersistedIdentity(port)) return;
  const now = Date.now();
  if (now - lastSerialDisconnectNotifyAt < SERIAL_DISCONNECT_DEBOUNCE_MS) return;

  const tryNotify = (target: SerialDisconnectTarget | null | undefined) => {
    if (!target?.isSerialConnected()) return false;
    lastSerialDisconnectNotifyAt = now;
    target.onDisconnected();
    return true;
  };

  for (const target of serialDisconnectTargets.values()) {
    const open = target?.getOpenSerialPort?.() ?? null;
    if (open != null && open === port && tryNotify(target)) return;
  }

  // Maybe a new port object. A link that the app has opened by itself can be to another radio.
  for (const [protocol, target] of serialDisconnectTargets) {
    if (isOtherThanChosen(protocol, target?.getOpenSerialPort?.() ?? null)) continue;
    if (tryNotify(target)) return;
  }
}
