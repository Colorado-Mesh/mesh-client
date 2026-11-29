import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { tryGetMeshcomSession } from '@/renderer/lib/sessions/meshcomSession';
import { tryGetMeshcoreSession } from '@/renderer/lib/sessions/meshcoreSession';
import { tryGetMeshtasticSession } from '@/renderer/lib/sessions/meshtasticSession';
import type { MeshProtocol } from '@/renderer/lib/types';

/** Wall-clock budget for an in-flight auto-connect before cancel + teardown. */
export const PROTOCOL_RF_AUTO_CONNECT_TIMEOUT_MS = 30_000;

/**
 * Cancels deferred ProtocolAutoConnectCoordinator BLE/serial auto-connect when the user
 * starts a manual Connect (or Cancel / Reconnect) on ConnectionPanel.
 */
const cancelledByProtocol = new Map<MeshProtocol, boolean>();

/** Protocols whose startup RF auto-connect is currently on the serial path. */
const serialRfAutoConnectInFlight = new Set<MeshProtocol>();

/**
 * One armed serial auto-connect open. Consumed by that attempt's `connectAutomatic`
 * before its first await. A later connect does not inherit the rejection: clearing
 * `explicitDisconnect` must not let the aborted open attach, and must not block the
 * newer open.
 */
let serialOpenGuardSeq = 0;
const serialOpenGuardPending = new Map<MeshProtocol, number>();
const serialOpenGuardLive = new Map<MeshProtocol, number>();
const rejectedSerialOpenGuards = new Set<number>();

export function armProtocolSerialAutoConnectOpenGuard(protocol: MeshProtocol): number {
  const guard = ++serialOpenGuardSeq;
  serialOpenGuardPending.set(protocol, guard);
  serialOpenGuardLive.set(protocol, guard);
  return guard;
}

/** Sync take for the armed attempt. A second caller is a newer open and gets `undefined`. */
export function consumeProtocolSerialAutoConnectOpenGuard(
  protocol: MeshProtocol,
): number | undefined {
  const guard = serialOpenGuardPending.get(protocol);
  if (guard === undefined) return undefined;
  serialOpenGuardPending.delete(protocol);
  return guard;
}

export function markProtocolSerialAutoConnectOpenGuardRejected(guard: number): void {
  rejectedSerialOpenGuards.add(guard);
}

export function clearProtocolSerialAutoConnectOpenGuard(guard: number): void {
  rejectedSerialOpenGuards.delete(guard);
  for (const [protocol, live] of serialOpenGuardLive) {
    if (live === guard) serialOpenGuardLive.delete(protocol);
  }
}

export function isProtocolSerialAutoConnectOpenRejected(guard: number | undefined): boolean {
  return guard !== undefined && rejectedSerialOpenGuards.has(guard);
}

function rejectLiveProtocolSerialAutoConnectOpen(protocol: MeshProtocol): void {
  const guard = serialOpenGuardLive.get(protocol);
  if (guard !== undefined) rejectedSerialOpenGuards.add(guard);
}

/** Bumped on begin / cancel so a queued serial claim can detect a superseded attempt. */
const serialRfAutoConnectEpoch = new Map<MeshProtocol, number>();

function bumpSerialRfAutoConnectEpoch(protocol: MeshProtocol): number {
  const next = (serialRfAutoConnectEpoch.get(protocol) ?? 0) + 1;
  serialRfAutoConnectEpoch.set(protocol, next);
  return next;
}

export function cancelProtocolRfAutoConnect(protocol: MeshProtocol): void {
  cancelledByProtocol.set(protocol, true);
  // The in-flight serial open keeps this rejection after explicitDisconnect is cleared.
  rejectLiveProtocolSerialAutoConnectOpen(protocol);
  // Invalidate any queued serial auto-connect claim for this protocol.
  bumpSerialRfAutoConnectEpoch(protocol);
  serialRfAutoConnectInFlight.delete(protocol);
}

export function resetProtocolRfAutoConnectCancel(protocol: MeshProtocol): void {
  cancelledByProtocol.set(protocol, false);
}

export function isProtocolRfAutoConnectCancelled(protocol: MeshProtocol): boolean {
  return cancelledByProtocol.get(protocol) === true;
}

/** Start a serial RF auto-connect attempt; returns an epoch for ownership checks. */
export function beginProtocolSerialRfAutoConnectAttempt(protocol: MeshProtocol): number {
  const epoch = bumpSerialRfAutoConnectEpoch(protocol);
  serialRfAutoConnectInFlight.add(protocol);
  return epoch;
}

export function getProtocolSerialRfAutoConnectEpoch(protocol: MeshProtocol): number {
  return serialRfAutoConnectEpoch.get(protocol) ?? 0;
}

/** Clear in-flight only if `epoch` is still the active serial auto-connect attempt. */
export function endProtocolSerialRfAutoConnectAttempt(protocol: MeshProtocol, epoch: number): void {
  if (serialRfAutoConnectEpoch.get(protocol) !== epoch) return;
  serialRfAutoConnectInFlight.delete(protocol);
}

/** Mark / clear that this protocol's deferred auto-connect is mid serial open. */
export function setProtocolSerialRfAutoConnectInFlight(
  protocol: MeshProtocol,
  inFlight: boolean,
): void {
  if (inFlight) {
    bumpSerialRfAutoConnectEpoch(protocol);
    serialRfAutoConnectInFlight.add(protocol);
    return;
  }
  serialRfAutoConnectInFlight.delete(protocol);
}

export function isProtocolSerialRfAutoConnectInFlight(protocol: MeshProtocol): boolean {
  return serialRfAutoConnectInFlight.has(protocol);
}

/**
 * Cancel gate + tear down mid-flight RF so status cannot remain `connecting` after
 * auto-connect timeout or a cross-protocol USB claim. Best-effort: missing session is a no-op.
 */
export async function abortProtocolRfAutoConnectSession(
  protocol: MeshProtocol,
  opts?: { cancelGate?: boolean },
): Promise<void> {
  // A hung serial open must be torn down without flipping the gate: that flag
  // makes the 30s handler and the serial→BLE path treat the attempt as cancelled.
  if (opts?.cancelGate !== false) {
    cancelProtocolRfAutoConnect(protocol);
  }
  try {
    if (protocol === 'meshtastic') {
      const session = tryGetMeshtasticSession();
      session?.latchExplicitDisconnect?.();
      await session?.finalizeDriverDisconnect({ disconnectDriver: true });
      return;
    }
    if (protocol === 'meshcore') {
      const session = tryGetMeshcoreSession();
      session?.latchExplicitDisconnect?.();
      await session?.finalizeDriverDisconnect({ disconnectDriver: true });
      return;
    }
    if (protocol === 'meshcom') {
      const session = tryGetMeshcomSession();
      session?.latchExplicitDisconnect?.();
      await session?.finalizeDriverDisconnect({ disconnectDriver: true });
    }
  } catch (e: unknown) {
    console.debug(
      `[protocolRfAutoConnectGate] abort ${protocol} auto-connect teardown ` +
        errLikeToLogString(e),
    );
  }
}
