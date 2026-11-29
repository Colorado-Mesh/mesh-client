import { errLikeToLogString } from './errLikeToLogString';
import {
  abortProtocolRfAutoConnectSession,
  cancelProtocolRfAutoConnect,
  getProtocolSerialRfAutoConnectEpoch,
  isProtocolRfAutoConnectCancelled,
  isProtocolSerialRfAutoConnectInFlight,
} from './protocolRfAutoConnectGate';
import { getRegisteredSerialDisconnectTargets } from './serialDisconnectRouter';
import {
  getPortSignature,
  loadLastSerialPortSignature,
  signaturesEqual,
} from './serialPortSignature';
import type { MeshProtocol } from './types';

const LORA_SERIAL_PROTOCOLS: readonly MeshProtocol[] = ['meshtastic', 'meshcore', 'meshcom'];

export type LoraSerialConnectedSnapshot = Record<'meshtastic' | 'meshcore' | 'meshcom', boolean>;

function portConflictsWithClaim(held: SerialPort | null | undefined, claim: SerialPort): boolean {
  if (held) {
    if (held === claim) return true;
    return signaturesEqual(getPortSignature(held), getPortSignature(claim));
  }
  // No live port handle — fall back to shared last-USB signature (Meshtastic/MeshCore share it;
  // MeshCom also persists into it on open). Different USB devices must not yield.
  return signaturesEqual(loadLastSerialPortSignature(), getPortSignature(claim));
}

/** Whether each LoRa protocol currently reports an active serial RF session. */
export function snapshotLoraSerialConnected(): LoraSerialConnectedSnapshot {
  const targets = getRegisteredSerialDisconnectTargets();
  return {
    meshtastic: targets.get('meshtastic')?.isSerialConnected() === true,
    meshcore: targets.get('meshcore')?.isSerialConnected() === true,
    meshcom: targets.get('meshcom')?.isSerialConnected() === true,
  };
}

/** Log LoRa isSerialConnected flags (support-bundle triage for open failures). */
export function logLoraSerialConnectedSnapshot(
  phase: string,
  claimingProtocol: MeshProtocol,
): void {
  const snap = snapshotLoraSerialConnected();
  console.debug(
    `[serialPortClaim] ${phase} for ${claimingProtocol}; isSerialConnected=${JSON.stringify(snap)}`,
  );
}

let lastSerialClaimAttempt: { protocol: MeshProtocol; port: SerialPort } | null = null;

/** Protocol currently inside {@link releaseConflictingSerialSessions} / open claim. */
let serialClaimInFlight: MeshProtocol | null = null;

/** Serialize cross-protocol USB opens so Meshtastic and MeshCore cannot race the same CDC. */
let serialClaimChain: Promise<unknown> = Promise.resolve();

/** Last port passed to {@link releaseConflictingSerialSessions} for `claimingProtocol`, if any. */
export function peekLastSerialClaimPort(claimingProtocol: MeshProtocol): SerialPort | null {
  if (lastSerialClaimAttempt?.protocol !== claimingProtocol) return null;
  return lastSerialClaimAttempt.port;
}

/** Protocol that is mid serial open/claim, if any (for ConnectionPanel held-USB banner). */
export function getSerialClaimInFlight(): MeshProtocol | null {
  return serialClaimInFlight;
}

/**
 * Other LoRa protocols that still report a serial hold matching `claimPort`.
 * When `claimPort` is null (attempted device unknown), returns [] so UI keeps the generic
 * external-lock hint instead of blaming an unrelated in-app session.
 */
export function listInAppSerialHolders(
  claimingProtocol: MeshProtocol,
  claimPort: SerialPort | null,
): MeshProtocol[] {
  if (!claimPort) return [];
  const targets = getRegisteredSerialDisconnectTargets();
  const holders: MeshProtocol[] = [];
  for (const protocol of LORA_SERIAL_PROTOCOLS) {
    if (protocol === claimingProtocol) continue;
    const target = targets.get(protocol);
    if (!target?.isSerialConnected()) continue;
    const held = target.getOpenSerialPort?.() ?? null;
    if (!portConflictsWithClaim(held, claimPort)) continue;
    holders.push(protocol);
  }
  return holders;
}

/**
 * Other LoRa protocols with any serial hold (or mid-claim), for proactive ConnectionPanel
 * banners when the active tab is Connecting and may not yet know its claim port.
 */
export function listAnyInAppSerialHolders(claimingProtocol: MeshProtocol): MeshProtocol[] {
  const targets = getRegisteredSerialDisconnectTargets();
  const holders: MeshProtocol[] = [];
  for (const protocol of LORA_SERIAL_PROTOCOLS) {
    if (protocol === claimingProtocol) continue;
    if (targets.get(protocol)?.isSerialConnected() === true) {
      holders.push(protocol);
      continue;
    }
    if (serialClaimInFlight === protocol) {
      holders.push(protocol);
    }
  }
  return holders;
}

/**
 * Enter the cross-protocol serial claim queue. Caller must invoke the returned release
 * (typically after port open completes) so competing claims wait through close+open.
 */
export async function beginExclusiveSerialClaim(
  claimingProtocol: MeshProtocol,
): Promise<() => void> {
  const prev = serialClaimChain;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  serialClaimChain = prev.then(
    () => gate,
    () => gate,
  );
  await prev.then(
    () => undefined,
    () => undefined,
  );
  const previousInFlight = serialClaimInFlight;
  serialClaimInFlight = claimingProtocol;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    serialClaimInFlight = previousInFlight === claimingProtocol ? null : previousInFlight;
    release();
  };
}

async function runExclusiveSerialClaim<T>(
  claimingProtocol: MeshProtocol,
  fn: () => Promise<T>,
): Promise<T> {
  const end = await beginExclusiveSerialClaim(claimingProtocol);
  try {
    return await fn();
  } finally {
    end();
  }
}

/** Cancel peer auto-connect only when it conflicts with this USB serial claim. */
function cancelConflictingPeerSerialAutoConnect(
  claimingProtocol: MeshProtocol,
  port: SerialPort,
): void {
  for (const protocol of LORA_SERIAL_PROTOCOLS) {
    if (protocol === claimingProtocol) continue;
    // Mid-open claim or in-flight serial RF auto-connect — same-device race.
    if (serialClaimInFlight === protocol || isProtocolSerialRfAutoConnectInFlight(protocol)) {
      cancelProtocolRfAutoConnect(protocol);
      continue;
    }
    const target = getRegisteredSerialDisconnectTargets().get(protocol);
    if (!target?.isSerialConnected()) continue;
    const held = target.getOpenSerialPort?.() ?? null;
    if (!portConflictsWithClaim(held, port)) continue;
    cancelProtocolRfAutoConnect(protocol);
  }
}

/** Peer yield without taking the claim mutex (caller already holds {@link beginExclusiveSerialClaim}). */
export async function releaseConflictingSerialSessionsUnlocked(
  claimingProtocol: MeshProtocol,
  port: SerialPort,
): Promise<void> {
  lastSerialClaimAttempt = { protocol: claimingProtocol, port };
  logLoraSerialConnectedSnapshot('open', claimingProtocol);

  cancelConflictingPeerSerialAutoConnect(claimingProtocol, port);

  const targets = getRegisteredSerialDisconnectTargets();
  for (const protocol of LORA_SERIAL_PROTOCOLS) {
    if (protocol === claimingProtocol) continue;
    const target = targets.get(protocol);
    if (!target?.isSerialConnected()) continue;
    const held = target.getOpenSerialPort?.() ?? null;
    // MeshCom must not yield another protocol on shared USB-signature alone (no live
    // hold handle) — that can disconnect Meshtastic/MeshCore on a different device.
    if (claimingProtocol === 'meshcom' && !held) continue;
    if (!portConflictsWithClaim(held, port)) continue;
    if (!target.releaseHold) {
      console.warn(
        `mcL1138 [serialPortClaim] ${protocol} holds serial but has no releaseHold — cannot yield for ${claimingProtocol}`,
      );
      // Still abort peer auto-connect / mid-flight so they cannot re-grab after we open.
      await abortProtocolRfAutoConnectSession(protocol).catch((e: unknown) => {
        console.debug(`[serialPortClaim] abort peer ${protocol} ` + errLikeToLogString(e));
      });
      continue;
    }
    console.debug(
      `[serialPortClaim] ${protocol} yielding serial hold to ${claimingProtocol}` +
        (held ? ' (matched open port)' : ' (matched USB signature)'),
    );
    cancelProtocolRfAutoConnect(protocol);
    try {
      await target.releaseHold();
    } catch (e) {
      console.warn(
        `mcL1139 [serialPortClaim] ${protocol} releaseHold failed for ${claimingProtocol}: ${errLikeToLogString(e)}`,
      );
    }
  }
}

/**
 * Before opening `port` for `claimingProtocol`, disconnect any other LoRa protocol that currently
 * holds the same Web Serial device so Chromium can release locked streams.
 * Serialized across protocols; cancels conflicting peer RF auto-connect before a hold is registered.
 */
export async function releaseConflictingSerialSessions(
  claimingProtocol: MeshProtocol,
  port: SerialPort,
): Promise<void> {
  await runExclusiveSerialClaim(claimingProtocol, async () => {
    await releaseConflictingSerialSessionsUnlocked(claimingProtocol, port);
  });
}

/**
 * Hold the claim mutex through peer yield + caller open so a second protocol cannot race
 * close/open on the same CDC before this hold is visible.
 *
 * When the caller is a serial RF auto-connect attempt, a cancel/supersede while waiting in
 * the claim queue aborts before peer release or open — so a canceled startup cannot close a
 * newer winner's port. Manual Connect is not marked in-flight, so it is unaffected.
 */
export async function withExclusiveSerialPortClaim<T>(
  claimingProtocol: MeshProtocol,
  port: SerialPort,
  open: () => Promise<T>,
): Promise<T> {
  // Snapshot before awaiting the claim queue.
  const epochAtEnqueue = getProtocolSerialRfAutoConnectEpoch(claimingProtocol);
  const autoConnectClaim = isProtocolSerialRfAutoConnectInFlight(claimingProtocol);
  return runExclusiveSerialClaim(claimingProtocol, async () => {
    if (
      autoConnectClaim &&
      (isProtocolRfAutoConnectCancelled(claimingProtocol) ||
        getProtocolSerialRfAutoConnectEpoch(claimingProtocol) !== epochAtEnqueue)
    ) {
      throw new DOMException('Serial auto-connect claim aborted', 'AbortError');
    }
    await releaseConflictingSerialSessionsUnlocked(claimingProtocol, port);
    return open();
  });
}

/** Cancel deferred RF auto-connect for every LoRa protocol (manual serial Connect race). */
export function cancelAllLoraRfAutoConnect(): void {
  for (const protocol of LORA_SERIAL_PROTOCOLS) {
    cancelProtocolRfAutoConnect(protocol);
  }
}

/** Test seam: reset claim mutex / in-flight marker. */
export function resetSerialClaimStateForTests(): void {
  lastSerialClaimAttempt = null;
  serialClaimInFlight = null;
  serialClaimChain = Promise.resolve();
}
