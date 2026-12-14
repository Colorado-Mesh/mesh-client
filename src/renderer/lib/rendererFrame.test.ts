// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createCoalescedFrameScheduler, scheduleRendererFrame } from './rendererFrame';

function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => state,
  });
}

describe('scheduleRendererFrame', () => {
  afterEach(() => {
    setVisibility('visible');
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('uses requestAnimationFrame and supports cancellation while visible', () => {
    setVisibility('visible');
    const frames: FrameRequestCallback[] = [];
    let nextFrameId = 1;
    const cancel = vi.fn();
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.push(cb);
      return nextFrameId++;
    });
    vi.stubGlobal('cancelAnimationFrame', cancel);

    const run = vi.fn();
    scheduleRendererFrame(run);
    expect(frames).toHaveLength(1);
    frames.shift()?.(0);
    expect(run).toHaveBeenCalledOnce();

    const cancelSecond = scheduleRendererFrame(run);
    cancelSecond();
    expect(cancel).toHaveBeenCalledWith(2);
  });

  it('falls back to a timer while hidden instead of queuing a paused rAF callback', () => {
    vi.useFakeTimers();
    setVisibility('hidden');
    const raf = vi.fn();
    vi.stubGlobal('requestAnimationFrame', raf);

    const run = vi.fn();
    const cancel = scheduleRendererFrame(run);
    expect(raf).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();

    vi.runAllTimers();
    expect(run).toHaveBeenCalledOnce();
    cancel();

    const cancelled = vi.fn();
    const cancelPending = scheduleRendererFrame(cancelled);
    cancelPending();
    vi.runAllTimers();
    expect(cancelled).not.toHaveBeenCalled();
  });
});

describe('createCoalescedFrameScheduler', () => {
  afterEach(() => {
    setVisibility('visible');
    vi.unstubAllGlobals();
  });

  it('coalesces repeated schedules and can cancel pending work', () => {
    setVisibility('visible');
    const frames: FrameRequestCallback[] = [];
    const cancel = vi.fn();
    let nextFrameId = 1;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      frames.push(cb);
      return nextFrameId++;
    });
    vi.stubGlobal('cancelAnimationFrame', cancel);

    const run = vi.fn();
    const scheduler = createCoalescedFrameScheduler(run);
    scheduler.schedule();
    scheduler.schedule();
    expect(frames).toHaveLength(1);

    frames.shift()?.(0);
    expect(run).toHaveBeenCalledOnce();

    scheduler.schedule();
    scheduler.cancel();
    expect(cancel).toHaveBeenCalledWith(2);
    expect(run).toHaveBeenCalledOnce();
  });
});
