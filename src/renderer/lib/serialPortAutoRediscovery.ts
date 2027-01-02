import { MS_PER_SECOND } from '@/shared/timeConstants';

import {
  areDifferentDevices,
  getPortSignature,
  notePluggedInPorts,
  type SerialPortSignature,
  signaturesEqual,
} from './serialPortSignature';
import { isSystemSuspended } from './systemPowerState';

export const SERIAL_REDISCOVERY_TIMEOUT_MS = 60_000;
export const SERIAL_REDISCOVERY_POLL_MS = 5 * MS_PER_SECOND;
/** Poll cadence while a reconnect attempt is backing off (faster than post-exhaust rediscovery). */
export const SERIAL_BACKOFF_NUDGE_POLL_MS = 1.5 * MS_PER_SECOND;

function portIdOf(port: SerialPort): string | null {
  return (port as SerialPort & { portId?: string }).portId ?? null;
}

/** One key per match. Ports without a portId share a signature key so a steady device stays present. */
function presenceKey(port: SerialPort): string {
  const id = portIdOf(port);
  if (id) return `id:${id}`;
  const sig = getPortSignature(port);
  return `sig:${sig.usbVendorId ?? ''}:${sig.usbProductId ?? ''}:${sig.bluetoothServiceClassId ?? ''}:${sig.serialNumber ?? ''}`;
}

function grantedPortMatches(
  port: SerialPort,
  signature: SerialPortSignature | null,
  portId: string | null,
  lostPort: SerialPort | null | undefined,
): boolean {
  if (lostPort && areDifferentDevices(lostPort, port)) return false;
  const id = portIdOf(port);
  if (portId && id && id === portId) return true;
  return signature != null && signaturesEqual(signature, getPortSignature(port));
}

export interface StartSerialRediscoveryOptions {
  /** Signature captured before escalate clears persisted identity. */
  signature: SerialPortSignature | null;
  /** Optional Chromium portId captured before escalate. */
  portId?: string | null;
  /** The port that dropped, which other radios of its model are not. */
  lostPort?: SerialPort | null;
  onFound: (port: SerialPort) => void;
  /** Called when the poll window expires without a match (e.g. forget port). */
  onTimeout?: () => void;
  timeoutMs?: number;
  pollIntervalMs?: number;
}

/** Each starts the time limit of a running search again. */
const runningSearches = new Set<() => void>();

/**
 * At a wake. The recovery after it starts some seconds later, and a search that times out before
 * that would give up the permission for the port. It goes on because MeshCom's recovery does not find
 * a radio that came back with a new port id.
 */
export function extendSerialRediscoveries(): void {
  for (const startTimeLimit of runningSearches) startTimeLimit();
}

/**
 * After serial reconnect exhaustion, poll granted Web Serial ports for a match
 * against a signature captured before escalate cleared localStorage.
 * Returns a cleanup function (cancel timer / stop polling). Manual cancel does
 * not invoke onTimeout.
 */
export function startSerialRediscovery(opts: StartSerialRediscoveryOptions): () => void {
  const {
    signature,
    portId = null,
    lostPort,
    onFound,
    onTimeout,
    timeoutMs = SERIAL_REDISCOVERY_TIMEOUT_MS,
    pollIntervalMs = SERIAL_REDISCOVERY_POLL_MS,
  } = opts;

  if (!signature && !portId) {
    return () => {};
  }
  const serial = typeof navigator !== 'undefined' ? navigator.serial : undefined;
  if (!serial?.getPorts) {
    return () => {};
  }

  let cleaned = false;
  /** First poll is the baseline. A key in that poll stays ineligible until it is missing. */
  let baselineCaptured = false;
  const baselineKeys = new Set<string>();
  const missingKeys = new Set<string>();
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    runningSearches.delete(startTimeLimit);
    if (pollTimer != null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (timeoutTimer != null) {
      clearTimeout(timeoutTimer);
      timeoutTimer = null;
    }
  };

  const startTimeLimit = () => {
    if (timeoutTimer != null) clearTimeout(timeoutTimer);
    // The wake starts it.
    if (isSystemSuspended()) return;
    timeoutTimer = setTimeout(() => {
      if (cleaned) return;
      cleanup();
      onTimeout?.();
    }, timeoutMs);
  };

  const tryFind = async () => {
    if (cleaned) return;
    try {
      const ports = await serial.getPorts();
      // Re-check after await: cleanup may have run while getPorts was in flight
      // (manual connect / disconnect). Calling onFound after cancel can force a
      // reconnect to a stale port.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
      if (cleaned) return;
      notePluggedInPorts(ports);
      const matches = ports.filter((port) => grantedPortMatches(port, signature, portId, lostPort));
      const presentKeys = new Set(matches.map((port) => presenceKey(port)));
      if (!baselineCaptured) {
        baselineCaptured = true;
        for (const key of presentKeys) baselineKeys.add(key);
        return;
      }
      for (const key of baselineKeys) {
        if (!presentKeys.has(key)) missingKeys.add(key);
      }
      const exact = portId != null ? matches.find((port) => portIdOf(port) === portId) : undefined;
      if (matches.length > 1 && !exact) {
        console.debug('[serialPortAutoRediscovery] rediscovery skipped — ambiguous port match');
        return;
      }
      const chosen = exact ?? (matches.length === 1 ? matches[0] : undefined);
      if (!chosen) return;
      const chosenKey = presenceKey(chosen);
      // A baseline port that never left, with or without a portId, is not a return.
      if (baselineKeys.has(chosenKey) && !missingKeys.has(chosenKey)) return;
      cleanup();
      onFound(chosen);
    } catch (e) {
      console.debug(
        `[serialPortAutoRediscovery] getPorts failed ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  };

  runningSearches.add(startTimeLimit);
  void tryFind();
  pollTimer = setInterval(() => {
    void tryFind();
  }, pollIntervalMs);
  startTimeLimit();

  return cleanup;
}

/** Capture identity for rediscovery before escalate clears localStorage. */
export function captureSerialIdentityForRediscovery(port: SerialPort | null | undefined): {
  signature: SerialPortSignature | null;
  portId: string | null;
} {
  if (!port) {
    return { signature: null, portId: null };
  }
  try {
    return {
      signature: getPortSignature(port),
      portId: (port as SerialPort & { portId?: string }).portId ?? null,
    };
  } catch (e: unknown) {
    console.debug('[renderer/lib/serialPortAutoRediscovery] catch:', e);

    return { signature: null, portId: null };
  }
}

export interface StartSerialBackoffNudgeOptions {
  /** The port that dropped (its USB signature is matched against `getPorts()`). */
  port?: SerialPort | null;
  /** Chromium portId from the last selection, when known. */
  portId?: string | null;
  /** Called once when the radio re-enumerates while the reconnect is still backing off. */
  onReappeared: () => void;
  pollIntervalMs?: number;
}

/**
 * While a serial reconnect attempt is in its backoff delay, watch `getPorts()` for the radio
 * re-enumerating (USB replug, board reset) so the attempt can run right away instead of waiting
 * out the remaining backoff. Fires only on an absent → present transition: a port that never left
 * keeps the normal backoff (e.g. the planned-reboot settle floor). An ambiguous match (dual-CDC
 * boards share one signature) never fires — the attempt itself opens the picker and keeps its
 * ambiguous-match hint. Returns a cleanup function.
 */
export function startSerialBackoffNudge(opts: StartSerialBackoffNudgeOptions): () => void {
  const { onReappeared, pollIntervalMs = SERIAL_BACKOFF_NUDGE_POLL_MS } = opts;
  const captured = captureSerialIdentityForRediscovery(opts.port);
  const signature = captured.signature;
  const portId = opts.portId ?? captured.portId;
  if (!signature && !portId) return () => {};
  const serial = typeof navigator !== 'undefined' ? navigator.serial : undefined;
  if (!serial?.getPorts) return () => {};

  let cleaned = false;
  let sawAbsent = false;
  let inFlight = false;
  const cleanup = () => {
    cleaned = true;
    clearInterval(timer);
  };
  const poll = async () => {
    if (cleaned || inFlight) return;
    inFlight = true;
    try {
      const ports = await serial.getPorts();
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- cleanup may run while getPorts is in flight
      if (cleaned) return;
      notePluggedInPorts(ports);
      const matches = ports.filter((port) =>
        grantedPortMatches(port, signature, portId, opts.port),
      );
      if (matches.length === 0) {
        sawAbsent = true;
      } else if (matches.length > 1) {
        console.debug('[serialPortAutoRediscovery] backoff nudge skipped — ambiguous port match');
      } else if (sawAbsent) {
        cleanup();
        onReappeared();
      }
    } catch (e) {
      console.debug(
        `[serialPortAutoRediscovery] backoff nudge getPorts failed ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      inFlight = false;
    }
  };
  const timer = setInterval(() => {
    void poll();
  }, pollIntervalMs);
  void poll();
  return cleanup;
}
