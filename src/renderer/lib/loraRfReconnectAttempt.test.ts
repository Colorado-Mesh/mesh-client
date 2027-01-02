import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  resetProtocolConnectionDiagnostics,
  selectProtocolConnectionDiagnostics,
  useConnectionDiagnosticsStore,
} from '../stores/connectionDiagnosticsStore';
import { raceWithDeadline } from './bleReconnectHelper';
import {
  type LoraRfReconnectAttemptDeps,
  runLoraRfReconnectAttempt,
} from './loraRfReconnectAttempt';
import { createRfReconnectController } from './rfReconnectController';
import { SERIAL_PORT_TAKEN_ERROR } from './serialPortSignature';
import { loadRendererLibSource } from './sourceContractTestHelpers';
import { setSystemSuspended } from './systemPowerState';
import { BLE_RECONNECT_ATTEMPT_BUDGET_MS } from './timeConstants';
import {
  peekWindowsBleReconnectSkip,
  resetWindowsBleReconnectSkipState,
} from './windowsBlePairing';

vi.mock('./bleReconnectHelper', async (importOriginal) => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports -- vi.importOriginal needs typeof import()
  const actual = await importOriginal<typeof import('./bleReconnectHelper')>();
  return {
    ...actual,
    raceWithDeadline: vi.fn(actual.raceWithDeadline),
  };
});

interface TestParams {
  type: 'ble' | 'serial' | 'tcp';
  blePeripheralId?: string;
}

function boolRef(initial = false) {
  let value = initial;
  return {
    get: () => value,
    set: (next: boolean) => {
      value = next;
    },
  };
}

function numberRef(initial = 0) {
  let value = initial;
  return {
    get: () => value,
    set: (next: number) => {
      value = next;
    },
  };
}

describe('runLoraRfReconnectAttempt', () => {
  let microtasks: (() => void)[];
  let controller: ReturnType<typeof createRfReconnectController>;
  let isReconnecting: ReturnType<typeof boolRef>;
  let deferredReconnect: ReturnType<typeof boolRef>;
  let connectInFlight: ReturnType<typeof boolRef>;
  let bleConnectInProgress: ReturnType<typeof boolRef>;
  let generation: ReturnType<typeof numberRef>;
  let attemptCounter: ReturnType<typeof numberRef>;
  let scheduleAttempt: ReturnType<typeof vi.fn<() => void>>;
  let setReconnectingUi: ReturnType<typeof vi.fn<(attempt: number) => void>>;
  let setDisconnectedUi: ReturnType<typeof vi.fn<(opts?: { connectionLoss?: boolean }) => void>>;
  let onExhausted: ReturnType<typeof vi.fn<(params: TestParams) => Promise<void>>>;
  let onMissingParams: ReturnType<typeof vi.fn<() => void>>;
  let runOpenAndAttach: ReturnType<
    typeof vi.fn<(ctx: unknown, params: TestParams) => Promise<void>>
  >;
  let onAttemptError: ReturnType<
    typeof vi.fn<(err: unknown, ctx: unknown) => Promise<'retry' | 'defer' | 'done'>>
  >;
  let explicitDisconnect: boolean;
  let params: TestParams | null;

  beforeEach(() => {
    vi.useFakeTimers();
    microtasks = [];
    setSystemSuspended(false);
    explicitDisconnect = false;
    params = { type: 'tcp' };
    isReconnecting = boolRef(true);
    deferredReconnect = boolRef(false);
    connectInFlight = boolRef(false);
    bleConnectInProgress = boolRef(false);
    generation = numberRef(1);
    attemptCounter = numberRef(0);
    scheduleAttempt = vi.fn<() => void>();
    setReconnectingUi = vi.fn<(attempt: number) => void>();
    setDisconnectedUi = vi.fn<(opts?: { connectionLoss?: boolean }) => void>();
    onExhausted = vi.fn<(params: TestParams) => Promise<void>>().mockResolvedValue(undefined);
    onMissingParams = vi.fn<() => void>();
    runOpenAndAttach = vi
      .fn<(ctx: unknown, params: TestParams) => Promise<void>>()
      .mockResolvedValue(undefined);
    onAttemptError = vi
      .fn<(err: unknown, ctx: unknown) => Promise<'retry' | 'defer' | 'done'>>()
      .mockResolvedValue('retry');
    controller = createRfReconnectController({
      logTag: 'test',
      scheduleMicrotask: (fn) => {
        microtasks.push(fn);
      },
    });
    controller.onLinkLost();
    generation.set(controller.generation);
    resetWindowsBleReconnectSkipState();
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(raceWithDeadline).mockImplementation((work) => Promise.resolve(work));
  });

  afterEach(() => {
    setSystemSuspended(false);
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function buildDeps(
    overrides: Partial<LoraRfReconnectAttemptDeps<TestParams>> = {},
  ): LoraRfReconnectAttemptDeps<TestParams> {
    return {
      logTag: 'test',
      controller,
      getParams: () => params,
      getTransportType: (p) => p.type,
      isBle: (p) => p.type === 'ble',
      isExplicitDisconnect: () => explicitDisconnect,
      isReconnecting,
      generation,
      attemptCounter,
      deferredReconnect,
      connectInFlight,
      bleConnectInProgress,
      scheduleAttempt,
      setReconnectingUi,
      setDisconnectedUi,
      overlapCheck: 'beforeOpening',
      disconnectIdentity: vi.fn().mockResolvedValue(undefined),
      onMissingParams,
      onExhausted,
      runOpenAndAttach,
      onAttemptError,
      ...overrides,
    };
  }

  async function runAttempt(overrides: Partial<LoraRfReconnectAttemptDeps<TestParams>> = {}) {
    const promise = runLoraRfReconnectAttempt(buildDeps(overrides));
    // Advance past exponential backoff (attempt 1 → 2000ms).
    await vi.advanceTimersByTimeAsync(2_500);
    await promise;
  }

  function stubBlePlatform(platform: 'win32' | 'linux' | 'darwin') {
    const gattPairState = vi.fn();
    const getPlatform = vi.fn().mockReturnValue(platform);
    vi.stubGlobal('window', { electronAPI: { gattPairState, getPlatform } });
    return { gattPairState };
  }

  it('clears reconnecting and calls onMissingParams when params are null', async () => {
    params = null;
    await runLoraRfReconnectAttempt(buildDeps());
    expect(isReconnecting.get()).toBe(false);
    expect(onMissingParams).toHaveBeenCalledTimes(1);
    expect(runOpenAndAttach).not.toHaveBeenCalled();
  });

  it('returns early on explicit disconnect without opening', async () => {
    explicitDisconnect = true;
    await runLoraRfReconnectAttempt(buildDeps());
    expect(isReconnecting.get()).toBe(false);
    expect(runOpenAndAttach).not.toHaveBeenCalled();
    expect(onExhausted).not.toHaveBeenCalled();
  });

  it('mirrors attempt, backoff, and exhaustion progress to the diagnostics store when protocol is set', async () => {
    resetProtocolConnectionDiagnostics('meshtastic');
    const promise = runLoraRfReconnectAttempt(buildDeps({ protocol: 'meshtastic' }));
    await vi.advanceTimersByTimeAsync(10);
    const during = selectProtocolConnectionDiagnostics(
      useConnectionDiagnosticsStore.getState(),
      'meshtastic',
    ).reconnect;
    expect(during).toMatchObject({ attempt: 1, maxAttempts: 5, exhaustedReason: null });
    expect(during?.nextRetryAtMs).toBeGreaterThan(Date.now());
    await vi.advanceTimersByTimeAsync(2_500);
    await promise;
    // Attempt succeeded only if the controller ended the cycle; the mock runOpenAndAttach keeps
    // it reconnecting, so progress stays set for the next attempt.
    expect(
      selectProtocolConnectionDiagnostics(useConnectionDiagnosticsStore.getState(), 'meshtastic')
        .reconnect,
    ).not.toBeNull();

    attemptCounter.set(5);
    await runLoraRfReconnectAttempt(buildDeps({ protocol: 'meshtastic' }));
    expect(
      selectProtocolConnectionDiagnostics(useConnectionDiagnosticsStore.getState(), 'meshtastic')
        .reconnect,
    ).toMatchObject({ attempt: 5, nextRetryAtMs: null });
    resetProtocolConnectionDiagnostics('meshtastic');
  });

  it('marks exhausted and calls onExhausted when attempt budget is spent', async () => {
    attemptCounter.set(5); // RF_MAX_RECONNECT_ATTEMPTS for tcp
    await runLoraRfReconnectAttempt(buildDeps());
    expect(controller.isReconnecting).toBe(false);
    expect(onExhausted).toHaveBeenCalledWith({ type: 'tcp' });
    expect(runOpenAndAttach).not.toHaveBeenCalled();
  });

  it('waits longer after earlier attempts, which no longer count toward the limit', async () => {
    const attempt = runLoraRfReconnectAttempt(buildDeps({ earlierAttempts: () => 2 }));
    await vi.advanceTimersByTimeAsync(7_500);
    expect(setReconnectingUi).toHaveBeenCalledWith(1);
    expect(runOpenAndAttach).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    await attempt;
    expect(runOpenAndAttach).toHaveBeenCalledTimes(1);
  });

  it('runs open after backoff and bounds the attempt with raceWithDeadline', async () => {
    await runAttempt();
    expect(setReconnectingUi).toHaveBeenCalledWith(1);
    expect(runOpenAndAttach).toHaveBeenCalledTimes(1);
    expect(raceWithDeadline).toHaveBeenCalledWith(
      expect.any(Promise),
      BLE_RECONNECT_ATTEMPT_BUDGET_MS,
      expect.stringContaining('Reconnect attempt timed out after'),
    );
  });

  it('skips overlapping open before beginOpening when overlapCheck is beforeOpening and releases attemptActive', async () => {
    connectInFlight.set(true);
    await runAttempt();
    expect(runOpenAndAttach).not.toHaveBeenCalled();
    expect(deferredReconnect.get()).toBe(true);
    expect(controller.dirty).toBe(true);
    expect(controller.attemptActive).toBe(false);
    expect(controller.phase).toBe('idle');
    // Subsequent scheduleOwner must not deadlock behind a leaked attemptActive=true.
    const runs: number[] = [];
    controller.scheduleOwner(() => runs.push(1));
    for (const fn of microtasks.splice(0)) fn();
    expect(runs).toEqual([1]);
  });

  it('skips overlapping open after beginOpening when overlapCheck is afterOpening and releases attemptActive', async () => {
    connectInFlight.set(true);
    const beginOpeningSpy = vi.spyOn(controller, 'beginOpening');
    await runAttempt({ overlapCheck: 'afterOpening' });
    expect(beginOpeningSpy).toHaveBeenCalled();
    expect(runOpenAndAttach).not.toHaveBeenCalled();
    expect(deferredReconnect.get()).toBe(true);
    expect(controller.attemptActive).toBe(false);
    expect(controller.phase).toBe('idle');
    const runs: number[] = [];
    controller.scheduleOwner(() => runs.push(1));
    for (const fn of microtasks.splice(0)) fn();
    expect(runs).toEqual([1]);
  });

  it('delay abort with deferred restart schedules the next attempt', async () => {
    const delayPromise = runLoraRfReconnectAttempt(buildDeps());
    // Abort delay by bumping generation + setting deferred while reconnecting stays true.
    await vi.advanceTimersByTimeAsync(100);
    deferredReconnect.set(true);
    generation.set(generation.get() + 1);
    await vi.advanceTimersByTimeAsync(2_500);
    await delayPromise;
    expect(scheduleAttempt).toHaveBeenCalled();
    expect(setDisconnectedUi).not.toHaveBeenCalled();
    expect(runOpenAndAttach).not.toHaveBeenCalled();
  });

  // Meshtastic and MeshCore also set their deferred flag for a second loss. MeshCom does not.
  describe.each([true, false])('the link is lost again before the open (deferred: %s)', (flag) => {
    function loseLinkAgain(): void {
      generation.set(controller.onLinkLost().generation);
      deferredReconnect.set(flag);
    }

    function expectOneFollowUp(): void {
      expect(scheduleAttempt).toHaveBeenCalledTimes(1);
      expect(deferredReconnect.get()).toBe(false);
      expect(runOpenAndAttach).not.toHaveBeenCalled();
      expect(setDisconnectedUi).not.toHaveBeenCalled();
      expect(controller).toMatchObject({ isReconnecting: true, attemptActive: false });
    }

    it('schedules one follow-up when it happens during the wait', async () => {
      const attempt = runLoraRfReconnectAttempt(buildDeps());
      await vi.advanceTimersByTimeAsync(600);
      loseLinkAgain();
      await vi.advanceTimersByTimeAsync(2_500);
      await attempt;

      expectOneFollowUp();
    });

    it('schedules one follow-up when it happens right as the wait ends', async () => {
      const attempt = runLoraRfReconnectAttempt(buildDeps({ onBackoffStart: () => loseLinkAgain }));
      await vi.advanceTimersByTimeAsync(2_500);
      await attempt;

      expectOneFollowUp();
    });

    it('schedules one follow-up when it happens during the Windows pairing check', async () => {
      params = { type: 'ble', blePeripheralId: 'aa:bb:cc:dd:ee:ff' };
      const { gattPairState } = stubBlePlatform('win32');
      gattPairState.mockImplementation(() => {
        loseLinkAgain();
        return Promise.resolve({ ok: true, paired: true });
      });
      await runAttempt({ getBlePeripheralId: (p) => p.blePeripheralId });

      expect(gattPairState).toHaveBeenCalledTimes(1);
      expectOneFollowUp();
    });
  });

  it('a replaced attempt schedules nothing while a newer one waits', async () => {
    const replaced = runLoraRfReconnectAttempt(buildDeps());
    await vi.advanceTimersByTimeAsync(100);
    // The user picks another radio, and that one drops too.
    controller.cancel();
    generation.set(controller.onLinkLost().generation);
    attemptCounter.set(0);
    const newer = runLoraRfReconnectAttempt(buildDeps());
    await vi.advanceTimersByTimeAsync(600);
    await replaced;

    expect(scheduleAttempt).not.toHaveBeenCalled();
    expect(controller.attemptActive).toBe(true);
    await vi.advanceTimersByTimeAsync(2_500);
    await newer;
    expect(runOpenAndAttach).toHaveBeenCalledTimes(1);
  });

  it.each(['meshtastic', 'meshcore', 'meshcom'] as const)(
    '%s: delay abort by manual Connect exits cleanly without clobbering UI to disconnected',
    async (protocol) => {
      const delayPromise = runLoraRfReconnectAttempt(buildDeps({ protocol }));
      await vi.advanceTimersByTimeAsync(100);
      // Manual Connect cancels reconnect and bumps generation while setting status='connecting'.
      isReconnecting.set(false);
      generation.set(generation.get() + 1);
      controller.cancel();
      await vi.advanceTimersByTimeAsync(2_500);
      await delayPromise;
      expect(setDisconnectedUi).not.toHaveBeenCalled();
      expect(runOpenAndAttach).not.toHaveBeenCalled();
      expect(controller.attemptActive).toBe(false);
    },
  );

  it.each(['meshtastic', 'meshcore', 'meshcom'] as const)(
    '%s: delay abort by clean manual Disconnect exits cleanly without setting connectionLoss',
    async (protocol) => {
      const delayPromise = runLoraRfReconnectAttempt(buildDeps({ protocol }));
      await vi.advanceTimersByTimeAsync(100);
      explicitDisconnect = true;
      isReconnecting.set(false);
      generation.set(generation.get() + 1);
      controller.cancel();
      await vi.advanceTimersByTimeAsync(2_500);
      await delayPromise;
      expect(setDisconnectedUi).not.toHaveBeenCalled();
      expect(runOpenAndAttach).not.toHaveBeenCalled();
    },
  );

  it.each(['meshtastic', 'meshcore', 'meshcom'] as const)(
    '%s: superseded during windowsBleAutoReconnectSkip exits cleanly without clobbering UI',
    async (protocol) => {
      params = { type: 'ble', blePeripheralId: 'aa:bb:cc:dd:ee:ff' };
      const { gattPairState } = stubBlePlatform('win32');
      let resolvePair!: (v: { ok: true; paired: false }) => void;
      gattPairState.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolvePair = resolve;
          }),
      );
      const promise = runLoraRfReconnectAttempt(
        buildDeps({
          protocol,
          getBlePeripheralId: (p) => (p.type === 'ble' ? p.blePeripheralId : undefined),
        }),
      );
      await vi.advanceTimersByTimeAsync(2_500);
      // Manual Connect supersedes while gattPairState IPC is still pending.
      isReconnecting.set(false);
      generation.set(generation.get() + 1);
      controller.cancel();
      resolvePair({ ok: true, paired: false });
      await promise;
      expect(setDisconnectedUi).not.toHaveBeenCalled();
      expect(runOpenAndAttach).not.toHaveBeenCalled();
      // The panel shows a remembered result as soon as it can.
      expect(peekWindowsBleReconnectSkip('aa:bb:cc:dd:ee:ff')).toBeNull();
    },
  );

  it('cancels controller and clears UI when delay returns suspended', async () => {
    setSystemSuspended(true);
    const delayPromise = runLoraRfReconnectAttempt(buildDeps());
    await vi.advanceTimersByTimeAsync(600);
    await delayPromise;
    expect(controller.isReconnecting).toBe(false);
    expect(isReconnecting.get()).toBe(false);
    expect(setDisconnectedUi).toHaveBeenCalledWith({ connectionLoss: true });
    expect(runOpenAndAttach).not.toHaveBeenCalled();
  });

  it('schedules retry from onAttemptError when action is retry', async () => {
    runOpenAndAttach.mockRejectedValue(new Error('open failed'));
    onAttemptError.mockResolvedValue('retry');
    await runAttempt();
    expect(onAttemptError).toHaveBeenCalled();
    expect(scheduleAttempt).toHaveBeenCalled();
  });

  it('stops when another protocol has taken its USB port', async () => {
    params = { type: 'serial' };
    runOpenAndAttach.mockRejectedValue(new Error(SERIAL_PORT_TAKEN_ERROR));
    await runAttempt();
    expect(onAttemptError).toHaveBeenCalledOnce();
    expect(scheduleAttempt).not.toHaveBeenCalled();
    expect(isReconnecting.get()).toBe(false);
    expect(controller.isReconnecting).toBe(false);
    expect(setDisconnectedUi).toHaveBeenCalledOnce();
  });

  it('leaves the state to a newer connect when its USB port was taken', async () => {
    params = { type: 'serial' };
    runOpenAndAttach.mockRejectedValue(new Error(SERIAL_PORT_TAKEN_ERROR));
    onAttemptError.mockImplementation(() => {
      generation.set(generation.get() + 1);
      return Promise.resolve('defer');
    });
    await runAttempt();
    expect(setDisconnectedUi).not.toHaveBeenCalled();
    expect(isReconnecting.get()).toBe(true);
  });

  it('does not log late reject for an in-budget open failure', async () => {
    runOpenAndAttach.mockRejectedValue(new Error('peripheral not found — scan first'));
    await runAttempt();
    expect(console.debug).not.toHaveBeenCalledWith(expect.stringContaining('late reject'));
  });

  it('logs late reject when open fails after the attempt budget expired', async () => {
    let rejectOpen!: (e: Error) => void;
    runOpenAndAttach.mockImplementation(
      () =>
        new Promise<void>((_, reject) => {
          rejectOpen = reject;
        }),
    );
    vi.mocked(raceWithDeadline).mockImplementation(() =>
      Promise.reject(new Error('Reconnect attempt timed out')),
    );
    await runAttempt();
    expect(console.debug).not.toHaveBeenCalledWith(expect.stringContaining('late reject'));
    rejectOpen(new Error('late open failure'));
    await vi.advanceTimersByTimeAsync(0);
    expect(console.debug).toHaveBeenCalledWith(
      expect.stringContaining('reconnectWork late reject'),
    );
  });

  it('does not schedule retry when onAttemptError returns defer', async () => {
    runOpenAndAttach.mockRejectedValue(new Error('setup abort'));
    onAttemptError.mockImplementation(() => {
      deferredReconnect.set(true);
      return Promise.resolve('defer' as const);
    });
    await runAttempt();
    // finally flush still schedules once when deferred is set
    expect(scheduleAttempt).toHaveBeenCalledTimes(1);
  });

  it('finally flushes deferred reconnect via scheduleAttempt (not connection-lost)', async () => {
    runOpenAndAttach.mockImplementation(() => {
      deferredReconnect.set(true);
      return Promise.resolve();
    });
    // Keep isReconnecting true after success path that only marks deferred (adapter would
    // normally clear it on success — here we simulate mid-open defer).
    await runAttempt();
    expect(scheduleAttempt).toHaveBeenCalled();
    expect(connectInFlight.get()).toBe(false);
  });

  it('sets and clears bleConnectInProgress around BLE opens', async () => {
    params = { type: 'ble' };
    let sawInFlightDuringOpen = false;
    runOpenAndAttach.mockImplementation(() => {
      sawInFlightDuringOpen = bleConnectInProgress.get();
      return Promise.resolve();
    });
    await runAttempt();
    expect(sawInFlightDuringOpen).toBe(true);
    expect(bleConnectInProgress.get()).toBe(false);
  });

  it('passes attemptActive and lateTransport into runOpenAndAttach', async () => {
    let activeDuringOpen = false;
    runOpenAndAttach.mockImplementation((ctx: unknown) => {
      activeDuringOpen = (ctx as { attemptActive: () => boolean }).attemptActive();
      return Promise.resolve();
    });
    await runAttempt();
    expect(activeDuringOpen).toBe(true);
    const ctx = runOpenAndAttach.mock.calls[0]?.[0] as {
      lateTransport: { cleanup: (id: string) => Promise<void> };
      generation: number;
    };
    expect(ctx.generation).toBe(1);
    expect(typeof ctx.lateTransport.cleanup).toBe('function');
  });

  it.each(['unpaired', 'blocked'] as const)(
    'skips a Windows BLE open when pair state is %s',
    async (skipState) => {
      params = { type: 'ble', blePeripheralId: 'aa:bb:cc:dd:ee:ff' };
      const { gattPairState } = stubBlePlatform('win32');
      gattPairState.mockResolvedValue(
        skipState === 'unpaired'
          ? { ok: true, paired: false }
          : { ok: false, code: 'connect_timeout', error: 'windows pair-state timed out' },
      );
      await runAttempt({
        getBlePeripheralId: (p) => (p.type === 'ble' ? p.blePeripheralId : undefined),
      });
      expect(gattPairState).toHaveBeenCalledWith('aa:bb:cc:dd:ee:ff');
      expect(runOpenAndAttach).not.toHaveBeenCalled();
      expect(scheduleAttempt).not.toHaveBeenCalled();
      expect(isReconnecting.get()).toBe(false);
      expect(setDisconnectedUi).toHaveBeenCalledWith({ connectionLoss: true });
      expect(controller.isReconnecting).toBe(false);
      expect(controller.attemptActive).toBe(false);
    },
  );

  it('still opens a Windows BLE reconnect when the radio is paired or pair state is unknown', async () => {
    params = { type: 'ble', blePeripheralId: 'aa:bb:cc:dd:ee:ff' };
    const { gattPairState } = stubBlePlatform('win32');
    gattPairState.mockResolvedValue({ ok: true, paired: true });
    await runAttempt({
      getBlePeripheralId: (p) => (p.type === 'ble' ? p.blePeripheralId : undefined),
    });
    expect(runOpenAndAttach).toHaveBeenCalledTimes(1);
    expect(setDisconnectedUi).not.toHaveBeenCalled();

    runOpenAndAttach.mockClear();
    setDisconnectedUi.mockClear();
    controller.onLinkLost();
    generation.set(controller.generation);
    isReconnecting.set(true);
    attemptCounter.set(0);
    gattPairState.mockResolvedValue({
      ok: false,
      code: 'unsupported',
      error: 'mock',
    });
    await runAttempt({
      getBlePeripheralId: (p) => (p.type === 'ble' ? p.blePeripheralId : undefined),
    });
    expect(runOpenAndAttach).toHaveBeenCalledTimes(1);
    expect(setDisconnectedUi).not.toHaveBeenCalled();
  });

  it.each(['linux', 'darwin'] as const)(
    'does not query Windows pair state on %s auto-reconnect',
    async (platform) => {
      params = { type: 'ble', blePeripheralId: 'aa:bb:cc:dd:ee:ff' };
      const { gattPairState } = stubBlePlatform(platform);
      gattPairState.mockResolvedValue({ ok: true, paired: false });
      await runAttempt({
        getBlePeripheralId: (p) => (p.type === 'ble' ? p.blePeripheralId : undefined),
      });
      expect(gattPairState).not.toHaveBeenCalled();
      expect(runOpenAndAttach).toHaveBeenCalledTimes(1);
    },
  );

  describe.each(['linux', 'darwin', 'win32'] as const)(
    'planned reboot first delay (%s)',
    (platform) => {
      it.each(['ble', 'serial', 'tcp'] as const)(
        'floors only the first %s attempt delay',
        async (type) => {
          params = { type, blePeripheralId: type === 'ble' ? 'aa:bb:cc:dd:ee:ff' : undefined };
          const { gattPairState } = stubBlePlatform(platform);
          gattPairState.mockResolvedValue({ ok: true, paired: true });
          const deps = {
            getBlePeripheralId: (p: TestParams) =>
              p.type === 'ble' ? p.blePeripheralId : undefined,
            firstAttemptMinDelayMs: () => 8_000,
          };
          const first = runLoraRfReconnectAttempt(buildDeps(deps));
          await vi.advanceTimersByTimeAsync(2_500);
          expect(runOpenAndAttach).not.toHaveBeenCalled();
          await vi.advanceTimersByTimeAsync(6_000);
          await first;
          expect(runOpenAndAttach).toHaveBeenCalledTimes(1);

          runOpenAndAttach.mockClear();
          controller.onLinkLost();
          generation.set(controller.generation);
          isReconnecting.set(true);
          const second = runLoraRfReconnectAttempt(buildDeps(deps));
          // Attempt 2 uses the normal 4s backoff, not the 8s floor.
          await vi.advanceTimersByTimeAsync(4_500);
          await second;
          expect(runOpenAndAttach).toHaveBeenCalledTimes(1);
        },
      );
    },
  );

  it('keeps the normal 2s first delay when no floor is supplied', async () => {
    await runAttempt({ firstAttemptMinDelayMs: () => null });
    expect(runOpenAndAttach).toHaveBeenCalledTimes(1);
  });
});

describe('runLoraRfReconnectAttempt backoff wake', () => {
  function makeDeps(
    overrides: Partial<LoraRfReconnectAttemptDeps<{ type: 'serial' }>>,
  ): LoraRfReconnectAttemptDeps<{ type: 'serial' }> {
    const bool = (initial: boolean) => {
      let v = initial;
      return { get: () => v, set: (n: boolean) => void (v = n) };
    };
    const num = (initial: number) => {
      let v = initial;
      return { get: () => v, set: (n: number) => void (v = n) };
    };
    const controller = createRfReconnectController({
      logTag: 'test',
      scheduleMicrotask: (fn) => {
        fn();
      },
    });
    controller.onLinkLost();
    return {
      logTag: 'test',
      controller,
      getParams: () => ({ type: 'serial' }),
      getTransportType: (p) => p.type,
      isBle: () => false,
      isExplicitDisconnect: () => false,
      isReconnecting: bool(true),
      generation: num(controller.generation),
      attemptCounter: num(0),
      deferredReconnect: bool(false),
      connectInFlight: bool(false),
      scheduleAttempt: vi.fn(),
      setReconnectingUi: vi.fn(),
      setDisconnectedUi: vi.fn(),
      overlapCheck: 'beforeOpening',
      disconnectIdentity: vi.fn().mockResolvedValue(undefined),
      onExhausted: vi.fn().mockResolvedValue(undefined),
      runOpenAndAttach: vi.fn().mockResolvedValue(undefined),
      onAttemptError: vi.fn().mockResolvedValue('retry'),
      ...overrides,
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    setSystemSuspended(false);
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.mocked(raceWithDeadline).mockImplementation((work) => Promise.resolve(work));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('runs the open immediately when the hook wakes the backoff, and cleans the hook up', async () => {
    const cleanup = vi.fn();
    const runOpenAndAttach = vi.fn().mockResolvedValue(undefined);
    const deps = makeDeps({
      runOpenAndAttach,
      onBackoffStart: ({ wake, attempt }) => {
        expect(attempt).toBe(1);
        setTimeout(wake, 600);
        return cleanup;
      },
    });
    const promise = runLoraRfReconnectAttempt(deps);
    // Attempt 1 backs off 2s; the wake fires at 600ms and the 500ms slices notice by 1.1s.
    await vi.advanceTimersByTimeAsync(1_200);
    await promise;
    expect(runOpenAndAttach).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(deps.setDisconnectedUi).not.toHaveBeenCalled();
  });

  it('does not open or clobber UI on a wake once the cycle was cancelled mid-backoff', async () => {
    const runOpenAndAttach = vi.fn().mockResolvedValue(undefined);
    const deps = makeDeps({
      runOpenAndAttach,
      onBackoffStart: ({ wake }) => {
        setTimeout(() => {
          deps.isReconnecting.set(false);
          wake();
        }, 600);
      },
    });
    const promise = runLoraRfReconnectAttempt(deps);
    await vi.advanceTimersByTimeAsync(2_500);
    await promise;
    expect(runOpenAndAttach).not.toHaveBeenCalled();
    expect(deps.setDisconnectedUi).not.toHaveBeenCalled();
  });

  it('keeps the full backoff when the hook never wakes', async () => {
    const runOpenAndAttach = vi.fn().mockResolvedValue(undefined);
    const deps = makeDeps({ runOpenAndAttach, onBackoffStart: () => () => {} });
    const promise = runLoraRfReconnectAttempt(deps);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runOpenAndAttach).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_500);
    await promise;
    expect(runOpenAndAttach).toHaveBeenCalledTimes(1);
  });
});

describe('loraRfReconnectAttempt source contracts', () => {
  it('owns raceWithDeadline budget and finally schedule flush', () => {
    const source = loadRendererLibSource('loraRfReconnectAttempt.ts');
    expect(source).toContain('windowsBleAutoReconnectSkip');
    expect(source).toContain('raceWithDeadline');
    expect(source).toContain('BLE_RECONNECT_ATTEMPT_BUDGET_MS');
    expect(source).toContain('Reconnect attempt timed out after');
    expect(source).toContain('createBleReconnectTransportCleanup');
    expect(source).toContain('endAttempt');
    expect(source).toContain('scheduleAttempt()');
    expect(source).toContain('skip overlapping open');
    expect(source).toMatch(/delayResult === 'aborted'[\s\S]*?flushDeferredOrEnd/);
    expect(source).toMatch(/delayResult === 'suspended'[\s\S]*?setDisconnectedUi/);
    expect(source).toContain('onBackoffStart');
  });
});
