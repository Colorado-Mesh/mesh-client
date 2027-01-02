import { errLikeToLogString } from './errLikeToLogString';
import {
  abortProtocolRfAutoConnectSession,
  cancelProtocolRfAutoConnect,
  getProtocolSerialRfAutoConnectEpoch,
  isProtocolRfAutoConnectCancelled,
  isProtocolSerialRfAutoConnectInFlight,
} from './protocolRfAutoConnectGate';
import { resetChosenPortsForTests } from './serialChosenPort';
import { closeReplacedLinksOn, runSerialClaimPeerRelease } from './serialClaimPeerRelease';
import { getRegisteredSerialDisconnectTargets } from './serialDisconnectRouter';
import { closeSerialPortIfOpen, forgetGrantedSerialPortBestEffort } from './serialPortRecovery';
import {
  areDifferentDevices,
  getPortSignature,
  loadLastSerialPortSignature,
  noteDifferentDevices,
  saveLastSerialPortSignature,
  SERIAL_PORT_TAKEN_ERROR,
  signaturesEqual,
  wasUnpluggedFirst,
} from './serialPortSignature';
import type { MeshProtocol } from './types';

const LORA_SERIAL_PROTOCOLS: readonly MeshProtocol[] = ['meshtastic', 'meshcore', 'meshcom'];

export type LoraSerialConnectedSnapshot = Record<'meshtastic' | 'meshcore' | 'meshcom', boolean>;

function portConflictsWithClaim(held: SerialPort | null | undefined, claim: SerialPort): boolean {
  if (held) {
    if (held === claim) return true;
    if (areDifferentDevices(held, claim)) return false;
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

/** The port that each protocol tried to open last, whether or not that worked. */
const lastClaimedPorts = new Map<MeshProtocol, SerialPort>();

/** Protocol currently inside {@link releaseConflictingSerialSessions} / open claim. */
let serialClaimInFlight: MeshProtocol | null = null;

/** Serialize cross-protocol USB opens so Meshtastic and MeshCore cannot race the same CDC. */
let serialClaimChain: Promise<unknown> = Promise.resolve();

/** Last port passed to {@link releaseConflictingSerialSessions} for `claimingProtocol`, if any. */
export function peekLastSerialClaimPort(claimingProtocol: MeshProtocol): SerialPort | null {
  if (lastSerialClaimAttempt?.protocol !== claimingProtocol) return null;
  return lastSerialClaimAttempt.port;
}

/**
 * The port to open again for `protocol` after a lost link. The saved port is the wrong one when
 * another protocol has opened its own radio since.
 */
export function getLastClaimedSerialPort(protocol: MeshProtocol): SerialPort | null {
  return lastClaimedPorts.get(protocol) ?? null;
}

/**
 * Port opened under the claim, published before the mutex is released and before
 * the runtime session ref (driverConnectedRef / connRef) is set. Peers must see
 * this hold or they skip releaseHold and only cancel the auto-connect gate.
 */
const serialOpenHolds = new Map<MeshProtocol, SerialPort>();

/** The port that each protocol used last, in the order in which they did. */
const lastUsedPorts = new Map<MeshProtocol, SerialPort>();

/** The port that worked for each protocol last, until the user disconnects it or leaves USB. */
const workingPorts = new Map<MeshProtocol, SerialPort>();

/**
 * Protocols that give or have given their radio to a connect of another one, `to`. That one has
 * neither failed nor got an answer yet, and the user has not done anything with the lender since.
 */
const lentPorts = new Map<
  MeshProtocol,
  { to: MeshProtocol; takeBack: () => void; isClosing: boolean }
>();

/** How often the user has started or ended a connect of each protocol. */
const startedConnects = new Map<MeshProtocol, number>();

/** How long a radio has to answer a connect before another protocol may open it again. */
const SERIAL_ANSWER_LIMIT_MS = 30_000;

/**
 * Ports that a connect of each protocol has opened, until the radio answers it. The app's own
 * reconnects are not in here. When the user has replaced the connect by then, only the other
 * protocols still wait, until the port is closed.
 */
const unansweredPorts = new Map<
  MeshProtocol,
  { port: SerialPort; openedAt: number; isReplaced?: boolean }
>();

/** Epoch of the serial auto-connect attempt currently inside open(), if any. */
const serialClaimAttemptEpoch = new Map<MeshProtocol, number>();

export function publishSerialOpenHold(
  protocol: MeshProtocol,
  port: SerialPort,
  opts?: { reopen?: boolean },
): void {
  serialOpenHolds.set(protocol, port);
  if (!opts?.reopen) unansweredPorts.set(protocol, { port, openedAt: Date.now() });
}

/**
 * From now on `port` belongs to `protocol`: see {@link withExclusiveSerialPortClaim}. An open port
 * alone does not show that. The radio may have other firmware, or the app opened the wrong one.
 */
export function noteSerialPortUser(protocol: MeshProtocol, port: SerialPort): void {
  for (const [other, tried] of unansweredPorts) {
    if (portConflictsWithClaim(tried.port, port)) unansweredPorts.delete(other);
  }
  const before = lastUsedPorts.get(protocol);
  if (before) {
    // The app has opened the same radio again, maybe on a new port.
    for (const other of lastUsedPorts.values()) {
      if (areDifferentDevices(before, other)) noteDifferentDevices(port, other);
    }
  }
  lastUsedPorts.delete(protocol);
  lastUsedPorts.set(protocol, port);
  workingPorts.set(protocol, port);
  for (const [lender, { to }] of lentPorts) if (to === protocol) lentPorts.delete(lender);
  saveLastSerialPortSignature(port, protocol);
}

/** The connect of `protocol` is over. Whoever has lent it a radio gets that back. */
export function giveBackPort(protocol: MeshProtocol): void {
  for (const [lender, { to, takeBack, isClosing }] of lentPorts) {
    if (to !== protocol || isClosing) continue;
    lentPorts.delete(lender);
    takeBack();
  }
}

/** The newest connect of `protocol` has failed. A wake opens the port that worked before again. */
export function noteConnectFailed(protocol: MeshProtocol): void {
  const port = workingPorts.get(protocol);
  const failed = lastClaimedPorts.get(protocol);
  if (port) {
    // Remembers that they are two radios, for when this one comes back on a new port.
    if (failed) areDifferentDevices(port, failed);
    lastClaimedPorts.set(protocol, port);
  }
  giveBackPort(protocol);
}

/** The user does something else with `protocol`, so it does not get back what it has lent. */
export function forgetLentPort(protocol: MeshProtocol): void {
  lentPorts.delete(protocol);
}

/** The user has disconnected `protocol`, or with `isLent` has picked its radio for another one. */
export function noteDisconnected(protocol: MeshProtocol, opts?: { isLent?: boolean }): void {
  startedConnects.set(protocol, (startedConnects.get(protocol) ?? 0) + 1);
  workingPorts.delete(protocol);
  if (!opts?.isLent) forgetLentPort(protocol);
  giveBackPort(protocol);
}

/**
 * A connect of `protocol` starts. If the user has started it and it fails, the port that the
 * protocol has used is free. Once the user has started the next one, this one gives the protocol no
 * right to a port any more.
 */
export function startSerialPortUse(
  protocol: MeshProtocol,
  opts?: { reopen?: boolean; retry?: boolean },
): { hasOpened: () => void; hasAnswered: (port: SerialPort | null) => void } {
  if (!opts?.reopen && !opts?.retry) {
    unansweredPorts.delete(protocol);
    lastUsedPorts.delete(protocol);
    startedConnects.set(protocol, (startedConnects.get(protocol) ?? 0) + 1);
    giveBackPort(protocol);
  }
  const connect = startedConnects.get(protocol);
  const isNewest = () => startedConnects.get(protocol) === connect;
  return {
    hasOpened: () => {
      if (isNewest()) {
        // Meshtastic waits for an answer without an end. Nobody else may have to wait for that.
        setTimeout(() => {
          const isLent = [...lentPorts.values()].some(({ to }) => to === protocol);
          if (!isNewest() || !isLent) return;
          const target = getRegisteredSerialDisconnectTargets().get(protocol);
          if (!target?.endUnansweredConnect?.()) giveBackPort(protocol);
        }, SERIAL_ANSWER_LIMIT_MS);
        return;
      }
      const tried = unansweredPorts.get(protocol);
      if (tried) tried.isReplaced = true;
      // It was replaced or cancelled while another protocol still closed the port for it.
      giveBackPort(protocol);
    },
    hasAnswered: (port) => {
      if (!isNewest()) {
        if (unansweredPorts.get(protocol)?.port === port) unansweredPorts.delete(protocol);
      } else if (port) noteSerialPortUser(protocol, port);
      else workingPorts.delete(protocol);
    },
  };
}

export function getSerialOpenHold(protocol: MeshProtocol): SerialPort | null {
  return serialOpenHolds.get(protocol) ?? null;
}

/** Close and drop a port published before the runtime session was registered. */
export async function releasePublishedSerialOpenHold(protocol: MeshProtocol): Promise<void> {
  const port = serialOpenHolds.get(protocol);
  if (!port) return;
  serialOpenHolds.delete(protocol);
  await closeSerialPortIfOpen(port);
}

/** Drop `port` only when it is still the published hold. A newer open is left alone. */
export async function releasePublishedSerialOpenHoldIfMatch(
  protocol: MeshProtocol,
  port: SerialPort | null,
): Promise<void> {
  if (!port) return;
  if (serialOpenHolds.get(protocol) !== port) return;
  serialOpenHolds.delete(protocol);
  await closeSerialPortIfOpen(port);
}

/**
 * Tie the next `withExclusiveSerialPortClaim` for `protocol` to an auto-connect
 * attempt epoch. Cancel clears the in-flight flag, so the claim cannot use that
 * flag to notice a superseded attempt. Manual connects pass `undefined`.
 */
export function bindSerialClaimAttemptEpoch(
  protocol: MeshProtocol,
  epoch: number | undefined,
): void {
  if (epoch === undefined) {
    serialClaimAttemptEpoch.delete(protocol);
    return;
  }
  serialClaimAttemptEpoch.set(protocol, epoch);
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
    if (targets.get(protocol)?.isSerialConnected() === true || serialOpenHolds.has(protocol)) {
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

/** The user has not disconnected `protocol` from USB. */
function isStillWanted(protocol: MeshProtocol): boolean {
  return getRegisteredSerialDisconnectTargets().get(protocol)?.keepsLastPort?.() === true;
}

/** A connect of `protocol` opened `port` a moment ago, and the radio has not answered yet. */
function isUnanswered(protocol: MeshProtocol, port: SerialPort): boolean {
  const tried = unansweredPorts.get(protocol);
  return (
    tried !== undefined &&
    portConflictsWithClaim(tried.port, port) &&
    Date.now() - tried.openedAt < SERIAL_ANSWER_LIMIT_MS
  );
}

/**
 * `port` can be a new one of the radio of `protocol` or of another radio of the same model, which a
 * second protocol used. It is rather the one that was plugged in longer, unless the user has
 * disconnected that protocol.
 */
function isRatherAnotherRadio(protocol: MeshProtocol, port: SerialPort): boolean {
  const own = lastUsedPorts.get(protocol);
  return (
    own !== undefined &&
    [...lastUsedPorts].some(
      ([user, used]) =>
        isStillWanted(user) && portConflictsWithClaim(used, port) && wasUnpluggedFirst(own, used),
    )
  );
}

/** Another protocol used `port` last, of those that the user has not disconnected. */
function isTakenFrom(protocol: MeshProtocol, port: SerialPort): boolean {
  if (isUnanswered(protocol, port) && !unansweredPorts.get(protocol)?.isReplaced) return false;
  const users = [...lastUsedPorts].filter(
    ([user, used]) =>
      portConflictsWithClaim(used, port) &&
      (user === protocol || isStillWanted(user)) &&
      !isRatherAnotherRadio(user, port),
  );
  const [lastUser, used] = users.at(-1) ?? [];
  if (lastUser === undefined || lastUser === protocol) return false;
  // That was another radio of the same kind, and it is unplugged.
  const isOwnRadio = used !== port && lastClaimedPorts.get(protocol) === port;
  return !(isOwnRadio && used?.connected === false);
}

/** Another protocol has just opened `port` for the user, and waits for the radio to answer. */
function isTriedByAnother(protocol: MeshProtocol, port: SerialPort): boolean {
  return [...unansweredPorts].some(
    ([other, tried]) =>
      other !== protocol && serialOpenHolds.get(other) === tried.port && isUnanswered(other, port),
  );
}

/**
 * Another protocol has opened `port` since the first try of `protocol` failed. The radio has
 * answered that one, or not this one, or the user has just picked it there.
 */
function isOpenedSince(protocol: MeshProtocol, port: SerialPort): boolean {
  return [...serialOpenHolds].some(
    ([other, held]) =>
      other !== protocol &&
      portConflictsWithClaim(held, port) &&
      (unansweredPorts.has(protocol) ||
        lastUsedPorts.get(other) === held ||
        (unansweredPorts.get(other)?.port === held &&
          !isProtocolSerialRfAutoConnectInFlight(other))),
  );
}

/**
 * `protocol` no longer looks for its lost `port`. Giving up the permission for it closes it, and
 * the app cannot open it again by itself, so it is kept when another protocol uses the port.
 */
export async function forgetLostSerialPort(
  protocol: MeshProtocol,
  port: SerialPort | null,
): Promise<void> {
  if (!port) return;
  // Another protocol may be opening it right now.
  await runExclusiveSerialClaim(protocol, async () => {
    if (isTakenFrom(protocol, port)) return;
    for (const [holder, held] of serialOpenHolds) {
      if (holder !== protocol && portConflictsWithClaim(held, port)) return;
    }
    await forgetGrantedSerialPortBestEffort(port);
  });
}

/** Cancel peer auto-connect only when this claim will tear down that peer's session. */
function cancelConflictingPeerSerialAutoConnect(
  claimingProtocol: MeshProtocol,
  port: SerialPort,
): void {
  for (const protocol of LORA_SERIAL_PROTOCOLS) {
    if (protocol === claimingProtocol) continue;
    const target = getRegisteredSerialDisconnectTargets().get(protocol);
    const published = serialOpenHolds.get(protocol) ?? null;
    const sessionUp = target?.isSerialConnected() === true;
    // In-flight with no open port and no session: leave the gate armed so the
    // 30s abort can still tear the attempt down. Cancelling here suppresses it.
    if (!sessionUp && !published) continue;
    const held = target?.getOpenSerialPort?.() ?? published;
    if (!portConflictsWithClaim(held, port)) continue;
    if (!sessionUp) continue;
    if (!target.releaseHold) continue;
    cancelProtocolRfAutoConnect(protocol);
  }
}

/**
 * Peer yield without taking the claim mutex (caller already holds {@link beginExclusiveSerialClaim}).
 * Also closes the links on `port` that were replaced, those of `claimingProtocol` itself included.
 */
export async function releaseConflictingSerialSessionsUnlocked(
  claimingProtocol: MeshProtocol,
  port: SerialPort,
): Promise<void> {
  lastSerialClaimAttempt = { protocol: claimingProtocol, port };
  lastClaimedPorts.set(claimingProtocol, port);
  logLoraSerialConnectedSnapshot('open', claimingProtocol);

  cancelConflictingPeerSerialAutoConnect(claimingProtocol, port);

  const targets = getRegisteredSerialDisconnectTargets();
  for (const protocol of LORA_SERIAL_PROTOCOLS) {
    if (protocol === claimingProtocol) continue;
    const target = targets.get(protocol);
    const published = serialOpenHolds.get(protocol) ?? null;
    const sessionUp = target?.isSerialConnected() === true;
    if (!sessionUp && !published) continue;
    const held = target?.getOpenSerialPort?.() ?? published;
    const releaseHold = target?.releaseHold;
    // MeshCom must not yield another protocol on shared USB-signature alone (no live
    // hold handle) — that can disconnect Meshtastic/MeshCore on a different device.
    if (claimingProtocol === 'meshcom' && !held) continue;
    if (!portConflictsWithClaim(held, port)) continue;
    if (sessionUp && releaseHold) {
      console.debug(
        `[serialPortClaim] ${protocol} yielding serial hold to ${claimingProtocol}` +
          (held ? ' (matched open port)' : ' (matched USB signature)'),
      );
      cancelProtocolRfAutoConnect(protocol);
      const isInUse = lastUsedPorts.has(protocol) && isStillWanted(protocol);
      const takeBack = isInUse && target.rememberLink?.();
      const loan = takeBack && { to: claimingProtocol, takeBack, isClosing: true };
      if (loan) lentPorts.set(protocol, loan);
      try {
        // Runs inside the claimer's ConnectionDriver.connect: see serialClaimPeerRelease.
        await runSerialClaimPeerRelease(protocol, releaseHold);
        // It can still be wanted: only an older link was on the port then.
        if (isStillWanted(protocol)) forgetLentPort(protocol);
        if (loan) loan.isClosing = false;
      } catch (e) {
        console.warn(
          `mcL1139 [serialPortClaim] ${protocol} releaseHold failed for ${claimingProtocol}: ${errLikeToLogString(e)}`,
        );
      }
    } else if (sessionUp && !releaseHold) {
      console.warn(
        `mcL1138 [serialPortClaim] ${protocol} holds serial but has no releaseHold — cannot yield for ${claimingProtocol}`,
      );
      // Registered session with no releaseHold: abort so it cannot re-grab after we open.
      await runSerialClaimPeerRelease(protocol, () =>
        abortProtocolRfAutoConnectSession(protocol),
      ).catch((e: unknown) => {
        console.debug(`[serialPortClaim] abort peer ${protocol} ` + errLikeToLogString(e));
      });
    }
    if (published) {
      serialOpenHolds.delete(protocol);
      if (held === published || !sessionUp) {
        await closeSerialPortIfOpen(published);
      }
    }
  }

  // After the peers are asked: this clears their holds, and one that reconnects would not be found.
  await closeReplacedLinksOn(port);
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
 *
 * With `reopen`, the app opens a lost link again by itself. That does not take the port from a
 * protocol that has used it since ({@link noteSerialPortUser}), unless the user has disconnected
 * that one: it throws {@link SERIAL_PORT_TAKEN_ERROR}. While another protocol waits for the first
 * answer of the radio, or when its own radio is rather another one of the same model, it throws an
 * error after which the next attempt can still get a port.
 *
 * With `retry`, an automatic connect tries once more. It leaves a port that another protocol has
 * opened since with {@link SERIAL_PORT_TAKEN_ERROR}.
 */
export async function withExclusiveSerialPortClaim<T>(
  claimingProtocol: MeshProtocol,
  port: SerialPort,
  open: () => Promise<T>,
  opts?: { reopen?: boolean; retry?: boolean },
): Promise<T> {
  // Snapshot before awaiting the claim queue. A bound attempt epoch survives
  // cancel clearing the in-flight flag (the 2s serial retry re-enters after that).
  const boundEpoch = serialClaimAttemptEpoch.get(claimingProtocol);
  const epochAtEnqueue = boundEpoch ?? getProtocolSerialRfAutoConnectEpoch(claimingProtocol);
  const autoConnectClaim =
    boundEpoch !== undefined || isProtocolSerialRfAutoConnectInFlight(claimingProtocol);
  return runExclusiveSerialClaim(claimingProtocol, async () => {
    if (
      autoConnectClaim &&
      (isProtocolRfAutoConnectCancelled(claimingProtocol) ||
        getProtocolSerialRfAutoConnectEpoch(claimingProtocol) !== epochAtEnqueue)
    ) {
      throw new DOMException('Serial auto-connect claim aborted', 'AbortError');
    }
    if (opts?.reopen && isRatherAnotherRadio(claimingProtocol, port)) {
      throw new Error('This serial device looks like the radio of another protocol');
    }
    if (
      (opts?.reopen && isTakenFrom(claimingProtocol, port)) ||
      (opts?.retry && isOpenedSince(claimingProtocol, port))
    ) {
      throw new Error(SERIAL_PORT_TAKEN_ERROR);
    }
    if (opts?.reopen && isTriedByAnother(claimingProtocol, port)) {
      throw new Error('Another protocol is connecting to this serial device');
    }
    await releaseConflictingSerialSessionsUnlocked(claimingProtocol, port);
    const opened = await open();
    publishSerialOpenHold(claimingProtocol, port, opts);
    return opened;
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
  lastClaimedPorts.clear();
  resetChosenPortsForTests();
  serialClaimInFlight = null;
  serialClaimChain = Promise.resolve();
  serialOpenHolds.clear();
  lastUsedPorts.clear();
  workingPorts.clear();
  lentPorts.clear();
  unansweredPorts.clear();
  startedConnects.clear();
  serialClaimAttemptEpoch.clear();
}
