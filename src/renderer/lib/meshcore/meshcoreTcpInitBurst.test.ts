import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isMeshcoreTcpTransportDeadError } from '../bleConnectErrors';
import { MESHCORE_CONFIGURE_STALL_MS, MESHCORE_OPENHOP_SEND_TIMEOUT_MS } from '../timeConstants';
import {
  clearMeshcoreOpenHopPendingUserTx,
  decideOpenHopUserTxAfterEnsureFailure,
  forgetMeshcoreTcpUserTxSends,
  hasMeshcoreOpenHopPendingUserTx,
  isMeshcoreTcpBurstDeadBridge,
  isMeshcoreTcpOpenHopDeadAccepted,
  MESHCORE_TCP_OPENHOP_BRIDGE_DIED_DURING_OP,
  notifyMeshcoreTcpLiveForUserTx,
  notifyMeshcoreTcpWriteDead,
  pauseMeshcoreTcpLiveDeadline,
  rejectMeshcoreTcpLiveForUserTx,
  runMeshcoreOpenHopPendingUserTx,
  runWithMeshcoreTcpDeadWriteRetry,
  setMeshcoreOpenHopPendingUserTx,
  setMeshcoreTcpOpenHopDeadAccepted,
  setMeshcoreTcpWriteDeadListener,
  settleOpenHopPendingResult,
  shouldDeferMeshcoreTcpReconnectAfterBurst,
  throwIfMeshcoreTcpBridgeDiedDuringOpenHopOp,
  trackMeshcoreTcpUserTxSend,
  waitForMeshcoreTcpLiveForUserTx,
  yieldToMeshcoreTcpUserTxSends,
} from './meshcoreTcpInitBurst';

describe('isMeshcoreTcpBurstDeadBridge', () => {
  it('is true only for tcp with burst captured and bridge dead', () => {
    expect(
      isMeshcoreTcpBurstDeadBridge({
        transportType: 'tcp',
        burstCaptured: true,
        bridgeDead: true,
      }),
    ).toBe(true);
    expect(
      isMeshcoreTcpBurstDeadBridge({
        transportType: 'ble',
        burstCaptured: true,
        bridgeDead: true,
      }),
    ).toBe(false);
    expect(
      isMeshcoreTcpBurstDeadBridge({
        transportType: 'tcp',
        burstCaptured: false,
        bridgeDead: true,
      }),
    ).toBe(false);
  });
});

describe('shouldDeferMeshcoreTcpReconnectAfterBurst', () => {
  it('defers when burst held and everConfigured is still false (late IPC after deviceConfigured)', () => {
    expect(
      shouldDeferMeshcoreTcpReconnectAfterBurst({
        burstCaptured: true,
        everConfigured: false,
        deviceConfigured: true,
      }),
    ).toBe(true);
  });

  it('defers on reconnect opens when deviceConfigured is still false', () => {
    expect(
      shouldDeferMeshcoreTcpReconnectAfterBurst({
        burstCaptured: true,
        everConfigured: true,
        deviceConfigured: false,
      }),
    ).toBe(true);
  });

  it('defers mid-reconnect FIN that races ahead of burstCaptured', () => {
    expect(
      shouldDeferMeshcoreTcpReconnectAfterBurst({
        burstCaptured: false,
        everConfigured: true,
        deviceConfigured: false,
      }),
    ).toBe(true);
  });

  it('defers while initConn is still finishing after configure-before-dump', () => {
    expect(
      shouldDeferMeshcoreTcpReconnectAfterBurst({
        burstCaptured: true,
        everConfigured: true,
        deviceConfigured: true,
        initConnInFlight: true,
      }),
    ).toBe(true);
  });

  it('defers while initConn is in flight during contacts dump before burstCaptured', () => {
    expect(
      shouldDeferMeshcoreTcpReconnectAfterBurst({
        burstCaptured: false,
        everConfigured: true,
        deviceConfigured: true,
        initConnInFlight: true,
      }),
    ).toBe(true);
  });

  it('does not defer once both everConfigured and deviceConfigured are true', () => {
    expect(
      shouldDeferMeshcoreTcpReconnectAfterBurst({
        burstCaptured: true,
        everConfigured: true,
        deviceConfigured: true,
      }),
    ).toBe(false);
  });

  it('does not defer before burst capture on first connect', () => {
    expect(
      shouldDeferMeshcoreTcpReconnectAfterBurst({
        burstCaptured: false,
        everConfigured: false,
        deviceConfigured: false,
      }),
    ).toBe(false);
  });
});

describe('meshcoreTcpOpenHopDeadAccepted', () => {
  afterEach(() => {
    setMeshcoreTcpOpenHopDeadAccepted(false);
  });

  it('defaults false and toggles', () => {
    expect(isMeshcoreTcpOpenHopDeadAccepted()).toBe(false);
    setMeshcoreTcpOpenHopDeadAccepted(true);
    expect(isMeshcoreTcpOpenHopDeadAccepted()).toBe(true);
    setMeshcoreTcpOpenHopDeadAccepted(false);
    expect(isMeshcoreTcpOpenHopDeadAccepted()).toBe(false);
  });
});

describe('OpenHop user-TX live window', () => {
  afterEach(() => {
    setMeshcoreTcpOpenHopDeadAccepted(false);
    rejectMeshcoreTcpLiveForUserTx(new Error('test cleanup'));
  });

  it('notifies waiters and yields tracked sends before continuing', async () => {
    const order: string[] = [];
    const live = waitForMeshcoreTcpLiveForUserTx(5_000).then(() => {
      order.push('live');
      const send = Promise.resolve().then(() => {
        order.push('sent');
      });
      trackMeshcoreTcpUserTxSend(send);
      return send;
    });
    await Promise.resolve();
    notifyMeshcoreTcpLiveForUserTx();
    await yieldToMeshcoreTcpUserTxSends();
    order.push('after-yield');
    await live;
    expect(order).toEqual(['live', 'sent', 'after-yield']);
  });

  it('waits for nested ensureTcpLive→send track (OpenHop chat reopen race)', async () => {
    const order: string[] = [];
    // Mirrors useSendMessage: await ensureTcpLive (wait), then another async hop, then track.
    const ensureTcpLive = waitForMeshcoreTcpLiveForUserTx(5_000);
    const sendPath = (async () => {
      await ensureTcpLive;
      order.push('live');
      await Promise.resolve(); // nested IIFE hop
      order.push('track');
      const send = Promise.resolve().then(() => {
        order.push('sent');
      });
      trackMeshcoreTcpUserTxSend(send);
    })();
    await Promise.resolve();
    notifyMeshcoreTcpLiveForUserTx();
    await yieldToMeshcoreTcpUserTxSends({ waitForFirstSendMs: 50 });
    order.push('after-yield');
    await sendPath;
    expect(order).toEqual(['live', 'track', 'sent', 'after-yield']);
  });
});

describe('runWithMeshcoreTcpDeadWriteRetry', () => {
  it('retries once on meshcore tcp-write dead errors', async () => {
    const ensureLive = vi.fn(() => Promise.resolve());
    let attempts = 0;
    const result = await runWithMeshcoreTcpDeadWriteRetry(ensureLive, () => {
      attempts += 1;
      if (attempts === 1) {
        return Promise.reject(new Error('meshcore:tcp-write: no active socket'));
      }
      return Promise.resolve('ok');
    });
    expect(result).toBe('ok');
    expect(ensureLive).toHaveBeenCalledTimes(2);
    expect(attempts).toBe(2);
  });

  it('does not retry non-transport errors', async () => {
    const ensureLive = vi.fn(() => Promise.resolve());
    await expect(
      runWithMeshcoreTcpDeadWriteRetry(ensureLive, () =>
        Promise.reject(new Error('channel name too long')),
      ),
    ).rejects.toThrow('channel name too long');
    expect(ensureLive).toHaveBeenCalledTimes(1);
  });

  it('caps attempts at 2 and rethrows the last dead-write error', async () => {
    const ensureLive = vi.fn(() => Promise.resolve());
    await expect(
      runWithMeshcoreTcpDeadWriteRetry(ensureLive, () =>
        Promise.reject(new Error("Error invoking remote method 'meshcore:tcp-write'")),
      ),
    ).rejects.toThrow(/meshcore:tcp-write/);
    expect(ensureLive).toHaveBeenCalledTimes(2);
  });
});

describe('OpenHop pending user TX slot', () => {
  afterEach(() => {
    clearMeshcoreOpenHopPendingUserTx();
  });

  it('runs parked op as first OpenHop RPC and settles the result promise', async () => {
    const order: string[] = [];
    const resultPromise = setMeshcoreOpenHopPendingUserTx(() => {
      order.push('op');
      return Promise.resolve(42);
    });
    expect(hasMeshcoreOpenHopPendingUserTx()).toBe(true);
    const ran = await runMeshcoreOpenHopPendingUserTx();
    expect(ran).toBe(true);
    await expect(resultPromise).resolves.toBe(42);
    expect(order).toEqual(['op']);
    expect(hasMeshcoreOpenHopPendingUserTx()).toBe(false);
  });

  it('runs concurrent parked ops in FIFO order', async () => {
    const order: string[] = [];
    const first = setMeshcoreOpenHopPendingUserTx(() => {
      order.push('a');
      return Promise.resolve(1);
    });
    const second = setMeshcoreOpenHopPendingUserTx(() => {
      order.push('b');
      return Promise.resolve(2);
    });
    expect(hasMeshcoreOpenHopPendingUserTx()).toBe(true);
    const ran = await runMeshcoreOpenHopPendingUserTx();
    expect(ran).toBe(true);
    await expect(first).resolves.toBe(1);
    await expect(second).resolves.toBe(2);
    expect(order).toEqual(['a', 'b']);
    expect(hasMeshcoreOpenHopPendingUserTx()).toBe(false);
  });

  it('clear rejects all parked TX that never ran', async () => {
    const first = setMeshcoreOpenHopPendingUserTx(() => Promise.resolve('never-a'));
    const second = setMeshcoreOpenHopPendingUserTx(() => Promise.resolve('never-b'));
    clearMeshcoreOpenHopPendingUserTx(new Error('aborted'));
    await expect(first).rejects.toThrow('aborted');
    await expect(second).rejects.toThrow('aborted');
    expect(hasMeshcoreOpenHopPendingUserTx()).toBe(false);
  });
});

describe('a parked OpenHop op that the radio never answers', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    clearMeshcoreOpenHopPendingUserTx();
  });

  /** Run the parked op and report how the run and its result ended, or 'pending'. */
  function run(result: Promise<unknown>) {
    const ended = { run: 'pending', result: 'pending' };
    void runMeshcoreOpenHopPendingUserTx().then(
      () => (ended.run = 'done'),
      () => (ended.run = 'failed'),
    );
    void result.then(
      () => (ended.result = 'done'),
      () => (ended.result = 'failed'),
    );
    return ended;
  }

  it('gives up before the stall watchdog would drop the link', () => {
    expect(MESHCORE_OPENHOP_SEND_TIMEOUT_MS).toBeLessThan(MESHCORE_CONFIGURE_STALL_MS);
  });

  it('fails without a retry, and counts from the run, not from when it was parked', async () => {
    const result = setMeshcoreOpenHopPendingUserTx(() => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(MESHCORE_OPENHOP_SEND_TIMEOUT_MS);
    const ended = run(result);
    await vi.advanceTimersByTimeAsync(MESHCORE_OPENHOP_SEND_TIMEOUT_MS - 1);
    expect(ended).toEqual({ run: 'pending', result: 'pending' });

    await vi.advanceTimersByTimeAsync(1);

    expect(ended).toEqual({ run: 'failed', result: 'failed' });
    expect(
      decideOpenHopUserTxAfterEnsureFailure({
        opSettlement: await settleOpenHopPendingResult(result),
      }),
    ).toMatchObject({ action: 'throw' });
  });

  it('is not waited for once the next connect has closed the link', async () => {
    const ended = run(
      setMeshcoreOpenHopPendingUserTx(() => {
        const send = new Promise<void>(() => {});
        trackMeshcoreTcpUserTxSend(send);
        return send;
      }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(ended.run).toBe('pending');
    forgetMeshcoreTcpUserTxSends();

    let waited = false;
    void yieldToMeshcoreTcpUserTxSends().then(() => (waited = true));
    await vi.advanceTimersByTimeAsync(0);

    expect(waited).toBe(true);
  });

  it('has no limit when the caller opts out', async () => {
    let answer!: () => void;
    const ended = run(
      setMeshcoreOpenHopPendingUserTx(
        () =>
          new Promise<void>((resolve) => {
            answer = resolve;
          }),
        { noTimeLimit: true },
      ),
    );
    await vi.advanceTimersByTimeAsync(10 * MESHCORE_OPENHOP_SEND_TIMEOUT_MS);
    expect(ended).toEqual({ run: 'pending', result: 'pending' });

    answer();
    await vi.advanceTimersByTimeAsync(0);

    expect(ended).toEqual({ run: 'done', result: 'done' });
  });
});

describe('throwIfMeshcoreTcpBridgeDiedDuringOpenHopOp', () => {
  it('throws a transport-dead error when the latch flips during the parked op', () => {
    expect(() => {
      throwIfMeshcoreTcpBridgeDiedDuringOpenHopOp(false, true);
    }).toThrow(MESHCORE_TCP_OPENHOP_BRIDGE_DIED_DURING_OP);
    try {
      throwIfMeshcoreTcpBridgeDiedDuringOpenHopOp(false, true);
    } catch (e: unknown) {
      expect(isMeshcoreTcpTransportDeadError(e)).toBe(true);
    }
  });

  it('is a no-op when the latch was already dead or stayed live', () => {
    expect(() => {
      throwIfMeshcoreTcpBridgeDiedDuringOpenHopOp(true, true);
    }).not.toThrow();
    expect(() => {
      throwIfMeshcoreTcpBridgeDiedDuringOpenHopOp(false, false);
    }).not.toThrow();
    expect(() => {
      throwIfMeshcoreTcpBridgeDiedDuringOpenHopOp(true, false);
    }).not.toThrow();
  });
});

describe('decideOpenHopUserTxAfterEnsureFailure', () => {
  it('returns the parked value when the op already fulfilled (late latch — no double-send)', () => {
    expect(
      decideOpenHopUserTxAfterEnsureFailure({
        opSettlement: { status: 'fulfilled', value: 42 },
      }),
    ).toEqual({ action: 'return', value: 42 });
  });

  it('retries only when the parked op rejected with transport-dead', () => {
    expect(
      decideOpenHopUserTxAfterEnsureFailure({
        opSettlement: {
          status: 'rejected',
          reason: new Error(MESHCORE_TCP_OPENHOP_BRIDGE_DIED_DURING_OP),
        },
      }),
    ).toEqual({ action: 'retry' });
  });

  it('rethrows non-transport parked-op failures without retry', () => {
    const err = new Error('channel name too long');
    expect(
      decideOpenHopUserTxAfterEnsureFailure({
        opSettlement: { status: 'rejected', reason: err },
      }),
    ).toEqual({ action: 'throw', error: err });
  });
});

describe('settleOpenHopPendingResult', () => {
  it('reports fulfilled and rejected settlements', async () => {
    await expect(settleOpenHopPendingResult(Promise.resolve('ok'))).resolves.toEqual({
      status: 'fulfilled',
      value: 'ok',
    });
    const boom = new Error('meshcore:tcp-write: no active socket');
    const rejected = Promise.reject(boom);
    // Attach early so vitest does not flag an unhandled rejection before settle.
    void rejected.catch(() => undefined);
    await expect(settleOpenHopPendingResult(rejected)).resolves.toEqual({
      status: 'rejected',
      reason: boom,
    });
  });
});

describe('notifyMeshcoreTcpWriteDead', () => {
  afterEach(() => {
    setMeshcoreTcpWriteDeadListener(null);
  });

  it('invokes the registered listener', () => {
    const listener = vi.fn();
    setMeshcoreTcpWriteDeadListener(listener);
    notifyMeshcoreTcpWriteDead();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('is a no-op without a listener', () => {
    expect(() => {
      notifyMeshcoreTcpWriteDead();
    }).not.toThrow();
  });
});

describe('pauseMeshcoreTcpLiveDeadline', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps a waiter during the pause, and gives it the full time once after that', async () => {
    let outcome = 'waiting';
    waitForMeshcoreTcpLiveForUserTx(5_000).then(
      () => (outcome = 'live'),
      (e: unknown) => (outcome = String(e)),
    );
    const resume = pauseMeshcoreTcpLiveDeadline();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(outcome).toBe('waiting');

    resume();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(outcome).toBe('Error: MeshCore TCP live window timed out');
  });
});
