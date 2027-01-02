import { serialPortMatchesPersistedIdentity } from './serialPortRecovery';
import {
  areDifferentDevices,
  getPortSignature,
  loadLastSerialPortSignature,
  persistSerialPortIdentity,
  signaturesEqual,
} from './serialPortSignature';
import type { MeshProtocol } from './types';

/**
 * A click on a radio that an older version saved (see `pickedSerialPorts.ts`) opens the port that is
 * saved for all protocols: the one that the user opened last in any of them. The app opens radios by
 * itself too, and then maybe another one: at app start the one that answered the protocol last, and
 * after a failed connect the one that worked before. That must not change what a click opens.
 *
 * So each protocol has a chosen port here, and saves only that one for all. It is the one that the
 * user opened there last, or at app start the saved one. Two protocols never have the same one.
 */
const chosenPorts = new Map<MeshProtocol, SerialPort>();

/** They have not opened a radio since the last wake. */
const wokenProtocols = new Set<MeshProtocol>();

function canBeSameDevice(a: SerialPort, b: SerialPort): boolean {
  return !areDifferentDevices(a, b) && signaturesEqual(getPortSignature(a), getPortSignature(b));
}

/** The user opens `port` for `protocol`. */
export function noteChosenPort(protocol: MeshProtocol, port: SerialPort): void {
  for (const [other, chosen] of chosenPorts) {
    if (canBeSameDevice(chosen, port)) chosenPorts.delete(other);
  }
  chosenPorts.set(protocol, port);
}

/** At app start, which can open another one of `ports` for `protocol` than the saved one. */
export function noteSavedPortAsChosen(protocol: MeshProtocol, ports: SerialPort[]): void {
  const saved = ports.find((port) => serialPortMatchesPersistedIdentity(port));
  if (saved) noteChosenPort(protocol, saved);
}

/** Whether the app has opened `port` for `protocol` by itself, instead of the chosen one. */
export function isOtherThanChosen(protocol: MeshProtocol, port: SerialPort | null): boolean {
  if (!port) return false;
  const chosen = chosenPorts.get(protocol);
  return !chosen || !canBeSameDevice(chosen, port);
}

/**
 * Whether the radio that `protocol` gives up on is the one that is saved for all protocols. Without
 * a `port` it has had none since the app start, and then it is the one that answered it last.
 */
export function gaveUpOnChosen(protocol: MeshProtocol, port: SerialPort | null): boolean {
  if (port) return !isOtherThanChosen(protocol, port);
  const saved = loadLastSerialPortSignature();
  return !saved || signaturesEqual(loadLastSerialPortSignature(protocol), saved);
}

/**
 * `protocol` opens `port`: the app does that by itself when `reopen` is set. The first time after a
 * wake the chosen port is saved in any case.
 */
export function saveOpenedSerialPort(
  protocol: MeshProtocol,
  port: SerialPort,
  opts?: { reopen?: boolean },
): void {
  const isFirstAfterWake = wokenProtocols.delete(protocol);
  if (!opts?.reopen) noteChosenPort(protocol, port);
  if (!isOtherThanChosen(protocol, port)) {
    persistSerialPortIdentity(port);
  } else if (isFirstAfterWake) {
    const chosen = chosenPorts.get(protocol);
    if (chosen) persistSerialPortIdentity(chosen);
  }
}

export function noteWake(protocol: MeshProtocol): void {
  wokenProtocols.add(protocol);
}

export function resetChosenPortsForTests(): void {
  chosenPorts.clear();
  wokenProtocols.clear();
}
