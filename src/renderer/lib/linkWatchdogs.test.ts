import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createIdleLinkProbe, createInboundSilenceWatchdog } from './linkWatchdogs';
import { createRepeaterRemoteRpcQueue } from './repeaterRemoteRpcQueue';

describe('createInboundSilenceWatchdog', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('fires once after stallMs of silence', async () => {
    const onStall = vi.fn();
    const wd = createInboundSilenceWatchdog({
      stallMs: 60_000,
      checkMs: 10_000,
      getLastDataAt: () => null,
      onStall,
    });
    wd.start();
    await vi.advanceTimersByTimeAsync(59_000);
    expect(onStall).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(11_000);
    expect(onStall).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(onStall).toHaveBeenCalledTimes(1);
  });

  it('restarts the clock on every inbound frame (progress-aware)', async () => {
    const onStall = vi.fn();
    let lastData = 0;
    const wd = createInboundSilenceWatchdog({
      stallMs: 60_000,
      checkMs: 10_000,
      getLastDataAt: () => lastData,
      onStall,
    });
    wd.start();
    for (let i = 0; i < 12; i += 1) {
      await vi.advanceTimersByTimeAsync(30_000);
      lastData = Date.now();
    }
    expect(onStall).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(70_000);
    expect(onStall).toHaveBeenCalledTimes(1);
  });

  it('does not fire after stop()', async () => {
    const onStall = vi.fn();
    const wd = createInboundSilenceWatchdog({
      stallMs: 30_000,
      checkMs: 5_000,
      getLastDataAt: () => null,
      onStall,
    });
    wd.start();
    wd.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(onStall).not.toHaveBeenCalled();
  });
});

describe('createIdleLinkProbe', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'debug').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function make(overrides: Partial<Parameters<typeof createIdleLinkProbe>[0]> = {}) {
    const probe = vi.fn().mockResolvedValue(undefined);
    const onDead = vi.fn();
    const wd = createIdleLinkProbe({
      idleMs: 120_000,
      checkMs: 10_000,
      getLastDataAt: () => null,
      isBusy: () => false,
      probe,
      probeTimeoutMs: 8_000,
      onDead,
      ...overrides,
    });
    return { wd, probe, onDead };
  }

  it('does not probe while the link is active', async () => {
    let lastData = Date.now();
    const { wd, probe } = make({ getLastDataAt: () => lastData });
    wd.start();
    for (let i = 0; i < 20; i += 1) {
      await vi.advanceTimersByTimeAsync(30_000);
      lastData = Date.now();
    }
    expect(probe).not.toHaveBeenCalled();
    wd.stop();
  });

  it('probes once the link is silent and keeps the session when the probe answers', async () => {
    const { wd, probe, onDead } = make();
    wd.start();
    await vi.advanceTimersByTimeAsync(125_000);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(onDead).not.toHaveBeenCalled();
    // A good probe restarts the idle clock instead of probing every tick.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(probe).toHaveBeenCalledTimes(1);
    wd.stop();
  });

  it('declares the link dead when the probe times out', async () => {
    const { wd, onDead } = make({ probe: () => new Promise(() => {}) });
    wd.start();
    await vi.advanceTimersByTimeAsync(125_000);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(onDead).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(onDead).toHaveBeenCalledTimes(1);
  });

  it('declares the link dead when the probe rejects', async () => {
    const { wd, onDead } = make({ probe: () => Promise.reject(new Error('write failed')) });
    wd.start();
    await vi.advanceTimersByTimeAsync(130_000);
    expect(onDead).toHaveBeenCalledTimes(1);
    wd.stop();
  });

  it.each(['room login/sync', 'repeater RPC/CLI', 'contacts dump'])(
    'never probes while busy (%s)',
    async () => {
      const { wd, probe, onDead } = make({ isBusy: () => true });
      wd.start();
      await vi.advanceTimersByTimeAsync(600_000);
      expect(probe).not.toHaveBeenCalled();
      expect(onDead).not.toHaveBeenCalled();
      wd.stop();
    },
  );

  it('drops a dead verdict when the radio became busy during the probe', async () => {
    let busy = false;
    const { wd, onDead } = make({
      isBusy: () => busy,
      probe: () =>
        new Promise((_, reject) => {
          busy = true;
          reject(new Error('shared Sent frame dropped'));
        }),
    });
    wd.start();
    await vi.advanceTimersByTimeAsync(130_000);
    expect(onDead).not.toHaveBeenCalled();
    wd.stop();
  });
});

describe('createRepeaterRemoteRpcQueue pendingCount', () => {
  it('counts queued and running RPCs and returns to zero on success and failure', async () => {
    const queue = createRepeaterRemoteRpcQueue();
    expect(queue.pendingCount()).toBe(0);
    let release!: () => void;
    const first = queue(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const second = queue(() => Promise.reject(new Error('boom')));
    const secondSettled = second.catch(() => undefined);
    expect(queue.pendingCount()).toBe(2);
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    release();
    await first;
    await secondSettled;
    await Promise.resolve();
    expect(queue.pendingCount()).toBe(0);
  });
});
