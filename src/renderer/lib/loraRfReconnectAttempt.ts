/**
 * Shared LoRa RF reconnect attempt runner for Meshtastic and MeshCore.
 *
 * Owns the common backoff / single-flight / budget / finally-flush skeleton.
 * Protocol-specific open+attach/configure and exhaustion side effects stay in
 * runtime adapters (TCP burst, setup-abort, serial rediscovery UI, etc.).
 *
 * Pair with {@link createRfReconnectController} — the controller owns schedule /
 * link-lost / begin–end; this module owns one attempt body.
 */

import type { MeshProtocol } from '@/shared/meshProtocol';

import { setReconnectProgress } from '../stores/connectionDiagnosticsStore';
import { raceWithDeadline } from './bleReconnectHelper';
import { createBleReconnectTransportCleanup } from './bleReconnectLateTransport';
import { errLikeToLogString } from './errLikeToLogString';
import type { RfReconnectController } from './rfReconnectController';
import { rfMaxReconnectAttemptsForTransport } from './rfReconnectShared';
import { isSerialPortTakenError } from './serialPortSignature';
import { delayUnlessSuspended } from './systemPowerState';
import { BLE_RECONNECT_ATTEMPT_BUDGET_MS } from './timeConstants';
import { windowsBleAutoReconnectSkip } from './windowsBlePairing';

export type LoraRfReconnectOverlapCheck = 'beforeOpening' | 'afterOpening';

export type LoraRfReconnectAttemptErrorAction = 'retry' | 'defer' | 'done';

export interface LoraRfReconnectBoolRef {
  get: () => boolean;
  set: (value: boolean) => void;
}

export interface LoraRfReconnectNumberRef {
  get: () => number;
  set: (value: number) => void;
}

export interface LoraRfReconnectOpenContext {
  generation: number;
  isBle: boolean;
  attemptActive: () => boolean;
  lateTransport: ReturnType<typeof createBleReconnectTransportCleanup>;
}

export interface LoraRfReconnectAttemptDeps<TParams> {
  logTag: string;
  /** When set, attempt / backoff / exhaustion progress is mirrored to the connection diagnostics store. */
  protocol?: MeshProtocol;
  controller: RfReconnectController;

  getParams: () => TParams | null;
  /** Transport key for attempt budget (`ble` / `serial` / `tcp` / …). */
  getTransportType: (params: TParams) => string;
  isBle: (params: TParams) => boolean;
  /** Windows BLE auto-reconnect reads this before open. Other transports may omit it. */
  getBlePeripheralId?: (params: TParams) => string | null | undefined;

  isExplicitDisconnect: () => boolean;
  isReconnecting: LoraRfReconnectBoolRef;
  generation: LoraRfReconnectNumberRef;
  attemptCounter: LoraRfReconnectNumberRef;
  /** Attempts that make the wait longer, but no longer count toward the limit. */
  earlierAttempts?: () => number;
  deferredReconnect: LoraRfReconnectBoolRef;
  connectInFlight: LoraRfReconnectBoolRef;
  bleConnectInProgress?: LoraRfReconnectBoolRef;

  scheduleAttempt: () => void;
  setReconnectingUi: (attempt: number) => void;
  setDisconnectedUi: (opts?: { connectionLoss?: boolean }) => void;

  /** Default 32_000 (matches MeshCore / Meshtastic caps). */
  maxDelayMs?: number;
  /**
   * Floor for the first attempt's backoff (e.g. a planned radio reboot needs time to boot and
   * re-advertise before the first open). Null/undefined keeps the normal 2s first delay.
   */
  firstAttemptMinDelayMs?: () => number | null | undefined;
  /**
   * Called when a backoff delay starts. Return a cleanup (run when the delay ends). Call `wake()`
   * to cut the delay short and run the attempt now (e.g. a USB radio re-enumerated). Ignored when
   * the cycle was cancelled or superseded in the meantime.
   */
  onBackoffStart?: (info: {
    params: TParams;
    attempt: number;
    wake: () => void;
  }) => (() => void) | undefined;
  /** Meshtastic checks overlapping open before beginOpening; MeshCore after. */
  overlapCheck: LoraRfReconnectOverlapCheck;

  disconnectIdentity: (identityId: string) => Promise<void>;

  /** Called when params are null at attempt start (Meshtastic clears richer UI state). */
  onMissingParams?: () => void;
  onExhausted: (params: TParams) => Promise<void>;
  runOpenAndAttach: (ctx: LoraRfReconnectOpenContext, params: TParams) => Promise<void>;
  /**
   * Protocol-specific failure handling after budget/open failure.
   * Return `retry` to schedule another attempt when generation is still current.
   */
  onAttemptError: (
    err: unknown,
    ctx: {
      params: TParams;
      generation: number;
      isBle: boolean;
      lateTransport: ReturnType<typeof createBleReconnectTransportCleanup>;
    },
  ) => Promise<LoraRfReconnectAttemptErrorAction>;
}

const DEFAULT_MAX_DELAY_MS = 32_000;

function reportReconnectProgress<TParams>(
  deps: LoraRfReconnectAttemptDeps<TParams>,
  progress: Parameters<typeof setReconnectProgress>[1],
): void {
  if (deps.protocol) setReconnectProgress(deps.protocol, progress);
}

function shouldAbortDelay<TParams>(
  deps: LoraRfReconnectAttemptDeps<TParams>,
  generation: number,
): boolean {
  return !deps.isReconnecting.get() ? true : deps.generation.get() !== generation;
}

function flushDeferredOrEnd<TParams>(
  deps: LoraRfReconnectAttemptDeps<TParams>,
  opts: { keepReconnecting: boolean; attemptToken: number },
): 'flushed' | 'ended' {
  if (deps.deferredReconnect.get() && deps.isReconnecting.get() && !deps.isExplicitDisconnect()) {
    deps.deferredReconnect.set(false);
    deps.controller.endAttempt({ keepReconnecting: true, attemptToken: opts.attemptToken });
    deps.scheduleAttempt();
    return 'flushed';
  }
  const settled = deps.controller.endAttempt({
    keepReconnecting: opts.keepReconnecting,
    attemptToken: opts.attemptToken,
  });
  if (!settled.shouldSchedule) return 'ended';
  // The link was reported lost again (a wake recovery) without the deferred flag, as MeshCom does.
  // The controller starts no second owner for that, so this attempt has to schedule the next one.
  deps.scheduleAttempt();
  return 'flushed';
}

/**
 * Run one LoRa RF reconnect attempt (backoff → open → settle).
 * Callers keep a thin `useCallback` that builds deps and awaits this.
 */
export async function runLoraRfReconnectAttempt<TParams>(
  deps: LoraRfReconnectAttemptDeps<TParams>,
): Promise<void> {
  const params = deps.getParams();
  if (!params) {
    deps.isReconnecting.set(false);
    deps.onMissingParams?.();
    return;
  }
  if (deps.isExplicitDisconnect()) {
    deps.isReconnecting.set(false);
    return;
  }

  const transportType = deps.getTransportType(params);
  const maxReconnectAttempts = rfMaxReconnectAttemptsForTransport(transportType);
  if (deps.attemptCounter.get() >= maxReconnectAttempts) {
    deps.isReconnecting.set(false);
    reportReconnectProgress(deps, {
      attempt: deps.attemptCounter.get(),
      maxAttempts: maxReconnectAttempts,
      nextRetryAtMs: null,
      exhaustedReason: `Gave up after ${maxReconnectAttempts} attempts`,
    });
    deps.attemptCounter.set(0);
    deps.controller.markExhausted();
    await deps.onExhausted(params);
    return;
  }

  const generation = deps.generation.get();
  deps.attemptCounter.set(deps.attemptCounter.get() + 1);
  const attemptNumber = deps.attemptCounter.get();
  const { attemptToken } = deps.controller.beginAttempt(attemptNumber);
  deps.setReconnectingUi(attemptNumber);

  const maxDelayMs = deps.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const earlierAttempts = deps.earlierAttempts?.() ?? 0;
  const backoff = Math.min(2000 * Math.pow(2, earlierAttempts + attemptNumber - 1), maxDelayMs);
  const firstFloor = attemptNumber === 1 ? (deps.firstAttemptMinDelayMs?.() ?? 0) : 0;
  const delay = Math.max(backoff, firstFloor);
  console.debug(
    `[${deps.logTag}] reconnect: waiting ${delay}ms before attempt ${attemptNumber}/${maxReconnectAttempts}`,
  );
  reportReconnectProgress(deps, {
    attempt: attemptNumber,
    maxAttempts: maxReconnectAttempts,
    nextRetryAtMs: Date.now() + delay,
    exhaustedReason: null,
  });
  const backoffWake = { woke: false };
  const stopBackoffHook = deps.onBackoffStart?.({
    params,
    attempt: attemptNumber,
    wake: () => {
      backoffWake.woke = true;
    },
  });
  let delayResult: Awaited<ReturnType<typeof delayUnlessSuspended>>;
  try {
    delayResult = await delayUnlessSuspended(
      delay,
      () => backoffWake.woke || shouldAbortDelay(deps, generation),
    );
  } finally {
    stopBackoffHook?.();
  }
  // A wake while the cycle is still current is not a cancel: run the attempt now.
  const wokeEarly =
    delayResult === 'aborted' && backoffWake.woke && !shouldAbortDelay(deps, generation);
  if (wokeEarly) {
    console.debug(`[${deps.logTag}] reconnect: backoff cut short — radio re-appeared`);
  }

  if (delayResult === 'aborted' && !wokeEarly) {
    // Generation bump during backoff (or cancel by manual Connect / manual Disconnect) aborted
    // this delay. If a deferred restart was requested, schedule the next attempt; otherwise exit
    // cleanly without clobbering the caller's target UI state (active Connect or clean Disconnect).
    flushDeferredOrEnd(deps, {
      keepReconnecting: deps.isReconnecting.get(),
      attemptToken,
    });
    return;
  }
  if (delayResult === 'suspended') {
    if (!deps.isExplicitDisconnect()) {
      deps.isReconnecting.set(false);
      deps.controller.cancel();
      deps.setDisconnectedUi({ connectionLoss: true });
    } else {
      deps.controller.endAttempt({ keepReconnecting: false, attemptToken });
    }
    return;
  }

  if (
    deps.isExplicitDisconnect() ||
    !deps.isReconnecting.get() ||
    deps.generation.get() !== generation
  ) {
    flushDeferredOrEnd(deps, {
      keepReconnecting: deps.isReconnecting.get(),
      attemptToken,
    });
    return;
  }

  if (deps.isBle(params)) {
    const peripheralId = deps.getBlePeripheralId?.(params)?.trim() ?? '';
    if (peripheralId.length > 0) {
      const isReplaced = (): boolean =>
        deps.isExplicitDisconnect() ||
        !deps.isReconnecting.get() ||
        deps.generation.get() !== generation;
      const skip = await windowsBleAutoReconnectSkip(peripheralId, isReplaced);
      if (isReplaced()) {
        flushDeferredOrEnd(deps, {
          keepReconnecting: deps.isReconnecting.get(),
          attemptToken,
        });
        return;
      }
      if (skip) {
        // A stale or missing bond must not enter the WinRT connect. Stop this cycle and let
        // the panel show the existing unpaired / blocked state.
        console.debug(`[${deps.logTag}] reconnect: skip BLE open — Windows pair state ${skip}`);
        deps.attemptCounter.set(0);
        deps.isReconnecting.set(false);
        deps.controller.endAttempt({ keepReconnecting: false, attemptToken });
        deps.setDisconnectedUi({ connectionLoss: true });
        return;
      }
    }
  }

  const skipOverlappingOpen = (): boolean => {
    if (!deps.connectInFlight.get()) return false;
    console.debug(`[${deps.logTag}] reconnect: skip overlapping open (connect already in flight)`);
    deps.deferredReconnect.set(true);
    // Release attemptActive before returning early so the controller is never deadlocked
    // waiting for an ended attempt, while preserving dirty for the follow-up schedule.
    deps.controller.endAttempt({
      keepReconnecting: deps.isReconnecting.get(),
      attemptToken,
    });
    if (deps.isReconnecting.get()) {
      deps.controller.markDirty();
    }
    return true;
  };

  if (deps.overlapCheck === 'beforeOpening' && skipOverlappingOpen()) {
    return;
  }

  deps.controller.beginOpening();

  if (deps.overlapCheck === 'afterOpening' && skipOverlappingOpen()) {
    return;
  }

  const isBle = deps.isBle(params);
  deps.connectInFlight.set(true);
  if (isBle) deps.bleConnectInProgress?.set(true);

  let attemptActive = true;
  const lateTransport = createBleReconnectTransportCleanup(deps.disconnectIdentity, deps.logTag);

  const work = { settled: false, budgetExpired: false };
  const runOpen = async () => {
    try {
      await deps.runOpenAndAttach(
        {
          generation,
          isBle,
          attemptActive: () => attemptActive,
          lateTransport,
        },
        params,
      );
    } finally {
      work.settled = true;
    }
  };
  const reconnectWork = runOpen();
  // Always swallow to avoid unhandledRejection; in-budget failures are logged by onAttemptError.
  void reconnectWork.catch((e: unknown) => {
    if (!work.budgetExpired) return;
    console.debug(`[${deps.logTag}] reconnectWork late reject ` + errLikeToLogString(e));
  });

  try {
    // Applied to every transport, not just BLE (constant name is historical): TCP/HTTP/serial
    // reconnects used to await open+attach/configure with no ceiling. A disconnect mid-open
    // defers to that attempt settling; without a deadline, a hang wedges the reconnect machine.
    await raceWithDeadline(
      reconnectWork,
      BLE_RECONNECT_ATTEMPT_BUDGET_MS,
      `Reconnect attempt timed out after ${BLE_RECONNECT_ATTEMPT_BUDGET_MS}ms`,
    );
  } catch (err) {
    console.debug('[renderer/lib/loraRfReconnectAttempt] catch:', err);

    attemptActive = false;
    if (!work.settled) work.budgetExpired = true;
    const action = await deps.onAttemptError(err, {
      params,
      generation,
      isBle,
      lateTransport,
    });
    if (
      isSerialPortTakenError(err) &&
      deps.isReconnecting.get() &&
      deps.generation.get() === generation
    ) {
      // The user gave the radio to another protocol. Another attempt could only take it back.
      deps.attemptCounter.set(0);
      deps.isReconnecting.set(false);
      deps.setDisconnectedUi({ connectionLoss: true });
    } else if (
      action === 'retry' &&
      !deps.deferredReconnect.get() &&
      deps.isReconnecting.get() &&
      deps.generation.get() === generation
    ) {
      deps.scheduleAttempt();
    }
  } finally {
    attemptActive = false;
    deps.connectInFlight.set(false);
    if (isBle) deps.bleConnectInProgress?.set(false);
    if (deps.deferredReconnect.get()) {
      deps.controller.markDirty();
    }
    const settled = deps.controller.endAttempt({
      keepReconnecting: deps.isReconnecting.get(),
      attemptToken,
    });
    // Success (or a user cancel) ends the cycle; a failed attempt keeps reconnecting and keeps
    // its progress visible.
    if (!deps.controller.isReconnecting) reportReconnectProgress(deps, null);
    if (deps.deferredReconnect.get() || settled.shouldSchedule) {
      deps.deferredReconnect.set(false);
      if (deps.isReconnecting.get()) {
        console.debug(
          `[${deps.logTag}] reconnect settled — running deferred reconnect after transport drop`,
        );
        // Call attempt via schedule (coalesced) — nested connection-lost re-bumped generation
        // and raced a second backoff loop with this flush (MeshCore #792 / n7eal TCP parity).
        deps.scheduleAttempt();
      }
    }
  }
}
