import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  SIDECAR_WATCHDOG_HUNG_FAILURE_THRESHOLD,
  SIDECAR_WATCHDOG_POLL_INTERVAL_MS,
  startSidecarWatchdog,
} from './reticulumSidecarWatchdog';

describe('startSidecarWatchdog', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not restart when the process is not alive', async () => {
    const restartFn = vi.fn();
    const fetchImpl = vi.fn() as typeof fetch;
    const stop = startSidecarWatchdog({
      getPort: () => 1234,
      isProcessAlive: () => false,
      restartFn,
      getAuthorizationHeader: () => 'Bearer test-token',
      fetchImpl,
      pollIntervalMs: SIDECAR_WATCHDOG_POLL_INTERVAL_MS,
    });

    await vi.advanceTimersByTimeAsync(SIDECAR_WATCHDOG_POLL_INTERVAL_MS * 3);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(restartFn).not.toHaveBeenCalled();
    stop();
  });

  it('resets failures after a successful health poll', async () => {
    const onHealthChange = vi.fn();
    const restartFn = vi.fn();
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 500 })
      .mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ status: 'ok' }),
      }) as unknown as typeof fetch;

    const stop = startSidecarWatchdog({
      getPort: () => 1234,
      isProcessAlive: () => true,
      restartFn,
      getAuthorizationHeader: () => 'Bearer test-token',
      onHealthChange,
      fetchImpl,
      pollIntervalMs: 1000,
      failureThreshold: SIDECAR_WATCHDOG_HUNG_FAILURE_THRESHOLD,
    });

    await vi.advanceTimersByTimeAsync(1000);
    expect(onHealthChange).toHaveBeenCalledWith(false);
    expect(restartFn).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);
    expect(onHealthChange).toHaveBeenCalledWith(true);
    expect(restartFn).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenLastCalledWith(
      'http://127.0.0.1:1234/api/v1/status',
      expect.objectContaining({ headers: { Authorization: 'Bearer test-token' } }),
    );
    stop();
  });

  it('restarts after consecutive hung failures', async () => {
    const restartFn = vi.fn().mockResolvedValue(undefined);
    const onHealthChange = vi.fn();
    const fetchImpl = vi.fn().mockRejectedValue(new Error('timeout')) as unknown as typeof fetch;

    const stop = startSidecarWatchdog({
      getPort: () => 1234,
      isProcessAlive: () => true,
      restartFn,
      getAuthorizationHeader: () => 'Bearer test-token',
      onHealthChange,
      fetchImpl,
      pollIntervalMs: 1000,
      failureThreshold: 2,
    });

    await vi.advanceTimersByTimeAsync(1000);
    expect(restartFn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(restartFn).toHaveBeenCalledTimes(1);
    expect(onHealthChange).toHaveBeenCalledWith(false);
    stop();
  });

  it('aborts in-flight poll and never triggers restartFn when stopped mid-fetch', async () => {
    const restartFn = vi.fn().mockResolvedValue(undefined);
    const onHealthChange = vi.fn();
    let rejectPendingFetch!: (err: Error) => void;
    let capturedSignal: AbortSignal | undefined;
    const fetchImpl = vi
      .fn()
      .mockRejectedValueOnce(new Error('timeout-1'))
      .mockImplementationOnce((_url: string, init?: { signal?: AbortSignal }) => {
        capturedSignal = init?.signal;
        return new Promise((_resolve, reject) => {
          rejectPendingFetch = reject;
        });
      }) as unknown as typeof fetch;

    const stop = startSidecarWatchdog({
      getPort: () => 1234,
      isProcessAlive: () => true,
      restartFn,
      getAuthorizationHeader: () => 'Bearer test-token',
      onHealthChange,
      fetchImpl,
      pollIntervalMs: 1000,
      failureThreshold: 2,
    });

    // First poll fails -> consecutiveFailures = 1 (threshold - 1).
    await vi.advanceTimersByTimeAsync(1000);
    expect(restartFn).not.toHaveBeenCalled();

    // Second poll starts and blocks in fetchImpl.
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(capturedSignal?.aborted).toBe(false);

    // Stop watchdog (e.g. during app quit/disconnect) while second fetch is pending.
    stop();
    expect(capturedSignal?.aborted).toBe(true);
    onHealthChange.mockClear();

    // Pending fetch rejects after stop: catch path must bail without calling restartFn or onHealthChange.
    rejectPendingFetch(new Error('aborted'));
    await Promise.resolve();
    await Promise.resolve();

    expect(restartFn).not.toHaveBeenCalled();
    expect(onHealthChange).not.toHaveBeenCalled();
  });

  it('does not call restartFn if process exits while poll fetch is in flight', async () => {
    let alive = true;
    const restartFn = vi.fn().mockResolvedValue(undefined);
    let rejectPendingFetch!: (err: Error) => void;
    const fetchImpl = vi.fn().mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectPendingFetch = reject;
        }),
    ) as unknown as typeof fetch;

    const stop = startSidecarWatchdog({
      getPort: () => 1234,
      isProcessAlive: () => alive,
      restartFn,
      getAuthorizationHeader: () => 'Bearer test-token',
      fetchImpl,
      pollIntervalMs: 1000,
      failureThreshold: 1,
    });

    await vi.advanceTimersByTimeAsync(1000);
    alive = false;
    rejectPendingFetch(new Error('ECONNRESET'));
    await Promise.resolve();
    await Promise.resolve();

    expect(restartFn).not.toHaveBeenCalled();
    stop();
  });

  it('still logs mcL0290 when restartFn stops the watchdog before throwing, without mutating replacement health', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onHealthChange = vi.fn();
    let stop: (() => void) | null = null;
    const restartFn = vi.fn().mockImplementation(() => {
      // Mirrors sidecar manager stopProc() stopping the old watchdog before starting replacement.
      stop?.();
      return Promise.reject(new Error('binary missing'));
    });
    const fetchImpl = vi.fn().mockRejectedValue(new Error('timeout')) as unknown as typeof fetch;

    try {
      stop = startSidecarWatchdog({
        getPort: () => 1234,
        isProcessAlive: () => true,
        restartFn,
        getAuthorizationHeader: () => 'Bearer test-token',
        onHealthChange,
        fetchImpl,
        pollIntervalMs: 1000,
        failureThreshold: 1,
      });

      await vi.advanceTimersByTimeAsync(1000);
      await Promise.resolve();
      await Promise.resolve();

      expect(errorSpy).toHaveBeenCalledWith(
        expect.stringContaining(
          'mcL0290 [reticulumSidecarWatchdog] hung restart failed: binary missing',
        ),
      );
      // Only the pre-restart setHealthy(false) ran; the post-stop catch did not touch health again.
      expect(onHealthChange).toHaveBeenCalledTimes(1);
    } finally {
      errorSpy.mockRestore();
      stop?.();
    }
  });
});
