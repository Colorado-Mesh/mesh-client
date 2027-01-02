import { serialPortMatchesPersistedIdentity } from './serialPortRecovery';
import {
  areDifferentDevices,
  getPortSignature,
  persistSerialPortIdentity,
  signaturesEqual,
} from './serialPortSignature';
import type { MeshProtocol } from './types';

/**
 * A click on a saved radio opens the port that is saved for all protocols: the one that the user
 * opened last in any of them. The app opens radios by itself too, and then maybe another one: at
 * app start the one that answered the protocol last, and after a failed connect the one that worked
 * before. That must not change what a click opens.
 *
 * So each protocol has a chosen port here, and saves only that one for all. It is the one that the
 * user opened there last, or at app start the saved one. Two protocols never have the same one.
 */
const chosenPorts = new Map<MeshProtocol, SerialPort>();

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

/** `protocol` opens `port`: the app does that by itself when `reopen` is set. */
export function saveOpenedSerialPort(
  protocol: MeshProtocol,
  port: SerialPort,
  opts?: { reopen?: boolean },
): void {
  if (!opts?.reopen) noteChosenPort(protocol, port);
  else if (isOtherThanChosen(protocol, port)) return;
  persistSerialPortIdentity(port);
}

export function resetChosenPortsForTests(): void {
  chosenPorts.clear();
}
