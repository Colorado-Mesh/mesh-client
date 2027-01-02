/**
 * MeshCore TCP init tolerates peer FIN after the contacts burst is captured.
 * Shared predicates for initConn / getChannels skip paths and reconnect deferral.
 */

import { isMeshcoreTcpTransportDeadError } from '@/renderer/lib/bleConnectErrors';
import { MESHCORE_OPENHOP_SEND_TIMEOUT_MS } from '@/renderer/lib/timeConstants';
import { MS_PER_SECOND } from '@/shared/timeConstants';
import { withTimeout } from '@/shared/withTimeout';

export function isMeshcoreTcpBurstDeadBridge(opts: {
  transportType: string;
  burstCaptured: boolean;
  bridgeDead: boolean;
}): boolean {
  return opts.transportType === 'tcp' && opts.burstCaptured && opts.bridgeDead;
}

/**
 * Defer reconnect while this open can still finish from the contacts burst / remaining init.
 * Uses !everConfigured so a late tcp-disconnected after a premature deviceConfigured
 * (Neal: getChannels raced ahead of IPC) cannot abort before connect() latches everConfigured.
 * Uses !deviceConfigured so mid-reconnect opens (everConfigured already true) still defer.
 * Mid-reconnect FIN often races getContacts resolve (burst flag not set yet) — defer whenever
 * everConfigured && !deviceConfigured even without burstCaptured.
 * Configure-before-dump: deviceConfigured+everConfigured are both true during getChannels /
 * the contacts-dump window (burstCaptured may still be false) — still defer while initConn is
 * in flight so peer FIN does not bump setup gen.
 */
export function shouldDeferMeshcoreTcpReconnectAfterBurst(opts: {
  burstCaptured: boolean;
  everConfigured: boolean;
  deviceConfigured: boolean;
  initConnInFlight?: boolean;
}): boolean {
  if (opts.initConnInFlight) {
    return true;
  }
  if (opts.deviceConfigured && opts.everConfigured) {
    return false;
  }
  if (opts.everConfigured && !opts.deviceConfigured) {
    return true;
  }
  return opts.burstCaptured;
}

export type MeshcoreTcpWriteDeadListener = () => void;

let meshcoreTcpWriteDeadListener: MeshcoreTcpWriteDeadListener | null = null;

/**
 * OpenHop: peer FIN after contacts dump left a configured session with a dead bridge.
 * Background writes (flood advert, outbox) must not call handleConnectionLost — that reconnects,
 * companion FINs again after contacts, and loops forever.
 */
let meshcoreTcpOpenHopDeadAccepted = false;

export function setMeshcoreTcpOpenHopDeadAccepted(accepted: boolean): void {
  meshcoreTcpOpenHopDeadAccepted = accepted;
}

export function isMeshcoreTcpOpenHopDeadAccepted(): boolean {
  return meshcoreTcpOpenHopDeadAccepted;
}

/** OpenHop user TX: wait for getSelfInfo live window before getContacts / peer FIN. */
export const MESHCORE_TCP_USER_TX_LIVE_TIMEOUT_MS = 20 * MS_PER_SECOND;

/**
 * OpenHop often FINs a reconnect that starts immediately after the prior session.
 * Match reconnect attempt-1 backoff so the companion accepts a new TCP live window for chat TX.
 */
export const MESHCORE_TCP_OPENHOP_USER_TX_REOPEN_DELAY_MS = 2 * MS_PER_SECOND;

interface TcpLiveWaiter {
  resolve: () => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

let tcpLiveWaiters: TcpLiveWaiter[] = [];
let tcpLiveDeadlinePauses = 0;
let inFlightUserTxSends: Promise<unknown>[] = [];

/** Chat send waits here until initConn releases the OpenHop live window (post-getSelfInfo). */
export function waitForMeshcoreTcpLiveForUserTx(
  timeoutMs: number = MESHCORE_TCP_USER_TX_LIVE_TIMEOUT_MS,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const startTimer = (): TcpLiveWaiter['timer'] =>
      setTimeout(() => {
        if (tcpLiveDeadlinePauses > 0) {
          waiter.timer = startTimer();
          return;
        }
        tcpLiveWaiters = tcpLiveWaiters.filter((w) => w !== waiter);
        reject(new Error('MeshCore TCP live window timed out'));
      }, timeoutMs);
    const waiter: TcpLiveWaiter = {
      resolve: () => {},
      reject: () => {},
      timer: startTimer(),
    };
    waiter.resolve = () => {
      clearTimeout(waiter.timer);
      resolve();
    };
    waiter.reject = (err) => {
      clearTimeout(waiter.timer);
      reject(err);
    };
    tcpLiveWaiters.push(waiter);
  });
}

/**
 * The time limit above is for the link to open. While an open link runs the parked commands, those
 * have their own limits, and a waiter that gave up would clear the ones still parked behind it.
 * @returns ends the pause. A waiter that is still there then has the full time again.
 */
export function pauseMeshcoreTcpLiveDeadline(): () => void {
  tcpLiveDeadlinePauses += 1;
  return () => {
    tcpLiveDeadlinePauses -= 1;
  };
}

/** initConn: unblock OpenHop user-TX waiters while the TCP socket is still live. */
export function notifyMeshcoreTcpLiveForUserTx(): void {
  const waiters = tcpLiveWaiters;
  tcpLiveWaiters = [];
  for (const w of waiters) {
    w.resolve();
  }
}

/** A command waited for its radio, and the user picked another one or disconnected. */
export class MeshcoreRadioLeftError extends Error {
  constructor() {
    super('Not connected to radio');
  }
}

/** Reject waiters (reconnect exhausted / aborted). */
export function rejectMeshcoreTcpLiveForUserTx(err: Error): void {
  const waiters = tcpLiveWaiters;
  tcpLiveWaiters = [];
  for (const w of waiters) {
    w.reject(err);
  }
}

/** Track an in-flight OpenHop user send so initConn can await it before getContacts. */
export function trackMeshcoreTcpUserTxSend(sendPromise: Promise<unknown>): void {
  const forget = (): void => {
    inFlightUserTxSends = inFlightUserTxSends.filter((p) => p !== sendPromise);
  };
  inFlightUserTxSends.push(sendPromise);
  // Attach immediately so mockRejectedValue / sync rejects are not unhandled before await.
  void sendPromise.then(forget, forget);
}

/**
 * For a new connect, once it has closed the previous link: a send still waiting there gets no answer,
 * and the setup would wait for it forever in {@link yieldToMeshcoreTcpUserTxSends}.
 */
export function forgetMeshcoreTcpUserTxSends(): void {
  inFlightUserTxSends = [];
}

/**
 * After notifying live waiters, yield microtasks then await any tracked user sends.
 * OpenHop companions often FIN immediately after getContacts — send must finish first.
 *
 * Ordering vs `ensureTcpLiveForUserTx` / `useSendMessage`:
 * 1. initConn calls `notifyMeshcoreTcpLiveForUserTx()` (resolves waiters),
 * 2. then `yieldToMeshcoreTcpUserTxSends()`.
 * Waiters resume in `ensureTcpLiveForUserTx`, which returns into a nested `useSendMessage`
 * async IIFE that only then calls `trackMeshcoreTcpUserTxSend`. That is **three** microtask
 * hops (notify → ensureTcpLive → useSendMessage), not two — OpenHop reopen used to snapshot
 * an empty send list and start getContacts before track registered.
 */
export async function yieldToMeshcoreTcpUserTxSends(opts?: {
  /** OpenHop user-TX reopen: wait briefly for a late-tracked send after the microtask hops. */
  waitForFirstSendMs?: number;
}): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  const waitMs = opts?.waitForFirstSendMs ?? 0;
  if (waitMs > 0 && inFlightUserTxSends.length === 0) {
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      // length mutates via trackMeshcoreTcpUserTxSend while we poll.
      // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- module-level array
      if (inFlightUserTxSends.length > 0) break;
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    }
  }
  const pending = inFlightUserTxSends.slice();
  if (pending.length > 0) {
    await Promise.allSettled(pending);
  }
}

/** Runtime registers a latch so IpcTcpConnection write failures mark the bridge dead without waiting for IPC. */
export function setMeshcoreTcpWriteDeadListener(
  listener: MeshcoreTcpWriteDeadListener | null,
): void {
  meshcoreTcpWriteDeadListener = listener;
}

/** Called from IpcTcpConnection when meshcore:tcp-write fails (no active socket / peer FIN). */
export function notifyMeshcoreTcpWriteDead(): void {
  meshcoreTcpWriteDeadListener?.();
}

/**
 * OpenHop user TX: ensure live TCP, run op, retry once on dead-bridge write errors.
 * Non-transport failures are not retried.
 */
export async function runWithMeshcoreTcpDeadWriteRetry<T>(
  ensureLive: () => Promise<void>,
  op: () => Promise<T>,
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    await ensureLive();
    try {
      return await op();
    } catch (e: unknown) {
      lastErr = e;
      if (!isMeshcoreTcpTransportDeadError(e)) throw e;
    }
  }
  throw lastErr;
}

export interface MeshcoreUserTxOptions {
  /** For reading waiting messages: that takes as long as the radio has messages. */
  noTimeLimit?: boolean;
}

interface OpenHopPendingUserTx {
  run: () => Promise<void>;
  reject: (reason?: unknown) => void;
}

/** FIFO parked OpenHop user commands (concurrent sends share one quiet reopen). */
const openHopPendingUserTxQueue: OpenHopPendingUserTx[] = [];

/**
 * Park a OpenHop user command so OpenHop `initConn` can run it (FIFO) as companion RPC(s)
 * before getSelfInfo / contacts. Returns a promise that settles when that run completes, or rejects
 * when the radio leaves it unanswered: the connect waits for the run, so it cannot be open-ended.
 */
export function setMeshcoreOpenHopPendingUserTx<T>(
  op: () => Promise<T>,
  opts?: MeshcoreUserTxOptions,
): Promise<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const resultPromise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // Avoid unhandled rejection if open fails before the waiter attaches.
  void resultPromise.then(
    () => undefined,
    () => undefined,
  );
  openHopPendingUserTxQueue.push({
    reject,
    run: async () => {
      try {
        const value = await (opts?.noTimeLimit
          ? op()
          : withTimeout(op(), MESHCORE_OPENHOP_SEND_TIMEOUT_MS, 'MeshCore OpenHop send'));
        resolve(value);
      } catch (e: unknown) {
        reject(e);
        throw e;
      }
    },
  });
  return resultPromise;
}

/** OpenHop initConn: run and clear all parked user TX in FIFO order (if any). */
export async function runMeshcoreOpenHopPendingUserTx(): Promise<boolean> {
  let ran = false;
  while (openHopPendingUserTxQueue.length > 0) {
    const pending = openHopPendingUserTxQueue.shift();
    if (!pending) break;
    await pending.run();
    ran = true;
  }
  return ran;
}

/** Clear parked OpenHop TX that will never run (open aborted / ensure failed). */
export function clearMeshcoreOpenHopPendingUserTx(err?: Error): void {
  const batch = openHopPendingUserTxQueue.splice(0);
  if (batch.length === 0) return;
  const reason = err ?? new Error('MeshCore OpenHop pending TX cleared');
  for (const pending of batch) {
    pending.reject(reason);
  }
}

export function hasMeshcoreOpenHopPendingUserTx(): boolean {
  return openHopPendingUserTxQueue.length > 0;
}

/** Error message matching {@link isMeshcoreTcpTransportDeadError} for OpenHop latch-retry. */
export const MESHCORE_TCP_OPENHOP_BRIDGE_DIED_DURING_OP = 'meshcore:tcp-write: no active socket';

/**
 * OpenHop first-RPC: if the write-dead latch flipped during the parked user op, throw a
 * transport-dead error so ensure's live wait rejects. {@link runMeshcoreUserTxWithLiveTcp}
 * must still return a fulfilled parked result (no re-run) — late latch after Ok must not
 * double-send chat.
 */
export function throwIfMeshcoreTcpBridgeDiedDuringOpenHopOp(
  bridgeDeadBefore: boolean,
  bridgeDeadAfter: boolean,
): void {
  if (bridgeDeadAfter && !bridgeDeadBefore) {
    throw new Error(MESHCORE_TCP_OPENHOP_BRIDGE_DIED_DURING_OP);
  }
}

/** The setup that a command waited for has ended, and its link is closed already. */
export class MeshcoreTcpClosedDuringSetupError extends Error {
  constructor() {
    super(MESHCORE_TCP_OPENHOP_BRIDGE_DIED_DURING_OP);
  }
}

export type OpenHopOpSettlement<T> =
  { status: 'fulfilled'; value: T } | { status: 'rejected'; reason: unknown };

/** Settle a parked OpenHop result without throwing (for ensure-failure decision). */
export async function settleOpenHopPendingResult<T>(
  resultPromise: Promise<T>,
): Promise<OpenHopOpSettlement<T>> {
  try {
    return { status: 'fulfilled', value: await resultPromise };
  } catch (reason: unknown) {
    console.debug('[renderer/lib/meshcore/meshcoreTcpInitBurst] catch:', reason);

    return { status: 'rejected', reason };
  }
}

export type OpenHopEnsureFailureDecision<T> =
  { action: 'return'; value: T } | { action: 'retry' } | { action: 'throw'; error: unknown };

/**
 * After OpenHop `ensureTcpLiveForUserTx` fails: never re-run a parked op that already
 * completed (would double-send). Retry only when the op never succeeded and rejected
 * with a transport-dead error (including clear-with-ensure when ensure was transport-dead).
 */
export function decideOpenHopUserTxAfterEnsureFailure<T>(opts: {
  opSettlement: OpenHopOpSettlement<T>;
}): OpenHopEnsureFailureDecision<T> {
  if (opts.opSettlement.status === 'fulfilled') {
    return { action: 'return', value: opts.opSettlement.value };
  }
  const opErr = opts.opSettlement.reason;
  if (isMeshcoreTcpTransportDeadError(opErr)) {
    return { action: 'retry' };
  }
  return { action: 'throw', error: opErr };
}
