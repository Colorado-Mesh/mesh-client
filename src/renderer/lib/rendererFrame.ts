/**
 * One-shot next-frame scheduling that stays bounded while the window is hidden.
 *
 * Chromium pauses requestAnimationFrame when the window is minimized, occluded, or closed to
 * tray. A recurring data-driven callback that only calls rAF then stays queued for the whole
 * hidden period, pinning its closure (and any DOM it references). Fall back to a timer while
 * hidden so the work drains without waiting for a frame that may not come.
 */
export function scheduleRendererFrame(callback: () => void): () => void {
  const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  if (!hidden && typeof requestAnimationFrame === 'function') {
    const id = requestAnimationFrame(() => {
      callback();
    });
    return () => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
    };
  }
  const id = setTimeout(callback, 0);
  return () => {
    clearTimeout(id);
  };
}

export interface CoalescedFrameScheduler {
  schedule: () => void;
  cancel: () => void;
}

/** Coalesce observer-driven frame work so bursts schedule at most one pending callback. */
export function createCoalescedFrameScheduler(callback: () => void): CoalescedFrameScheduler {
  let cancelPending: (() => void) | null = null;
  return {
    schedule() {
      if (cancelPending) return;
      cancelPending = scheduleRendererFrame(() => {
        cancelPending = null;
        callback();
      });
    },
    cancel() {
      cancelPending?.();
      cancelPending = null;
    },
  };
}
