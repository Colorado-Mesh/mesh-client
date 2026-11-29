import { describe, expect, it, vi } from 'vitest';

import { withTimeout } from '../../shared/withTimeout';

describe('withTimeout', () => {
  it('resolves before timeout and leaves no pending timers', async () => {
    vi.useFakeTimers();
    try {
      const p = withTimeout(Promise.resolve(42), 5000, 'op');
      await vi.runAllTimersAsync();
      await expect(p).resolves.toBe(42);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('rejects with timeout message when promise does not settle in time', async () => {
    vi.useFakeTimers();
    try {
      const p = withTimeout(new Promise(() => {}), 1000, 'slow');
      // eslint-disable-next-line @typescript-eslint/no-floating-promises -- fire-and-forget timer advance
      vi.advanceTimersByTimeAsync(1000);
      await expect(p).rejects.toThrow(/slow timed out after 1000ms/);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears timeout when promise rejects before deadline', async () => {
    vi.useFakeTimers();
    try {
      const p = withTimeout(Promise.reject(new Error('boom')), 5000, 'fail-fast');
      const result = p.catch((e: unknown) => (e instanceof Error ? e.message : String(e)));
      await vi.runAllTimersAsync();
      await expect(result).resolves.toBe('boom');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not surface late promise reject as unhandled after timeout wins', async () => {
    vi.useFakeTimers();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      let rejectWrite!: (err: Error) => void;
      const write = new Promise<never>((_, rej) => {
        rejectWrite = rej;
      });
      const p = withTimeout(write, 1000, 'setChannel');
      // eslint-disable-next-line @typescript-eslint/no-floating-promises -- fire-and-forget timer advance
      vi.advanceTimersByTimeAsync(1000);
      await expect(p).rejects.toThrow(/setChannel timed out/);
      rejectWrite(new Error('meshcore:tcp-write: no active socket'));
      await Promise.resolve();
      await Promise.resolve();
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      vi.useRealTimers();
    }
  });

  it('runs onLateResolve only after the timeout already won', async () => {
    vi.useFakeTimers();
    try {
      let resolveLate!: (value: string) => void;
      const late = new Promise<string>((resolve) => {
        resolveLate = resolve;
      });
      const onLate = vi.fn();
      const p = withTimeout(late, 1000, 'serial open', onLate);
      const rejection = expect(p).rejects.toThrow(/serial open timed out/);
      await vi.advanceTimersByTimeAsync(1000);
      await rejection;
      expect(onLate).not.toHaveBeenCalled();
      resolveLate('opened');
      await Promise.resolve();
      await Promise.resolve();
      expect(onLate).toHaveBeenCalledWith('opened');
    } finally {
      vi.useRealTimers();
    }
  });
});
