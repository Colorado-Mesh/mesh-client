import { render } from '@testing-library/react';
import { Radio } from 'lucide-react-motion';
import { frameSteps, motionValue } from 'motion';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { IconMotionProvider } from './iconMotionContext';

describe('motion-dom rAF unmount retention patch', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not queue rAF read/render work when lucide-react-motion icons mount and unmount while rAF is paused', async () => {
    // Simulate a minimized/occluded/screen-locked Electron window where requestAnimationFrame never fires.
    let rafCalls = 0;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => {
      rafCalls += 1;
      return rafCalls;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    const readScheduleSpy = vi.spyOn(frameSteps.read, 'schedule');
    const renderScheduleSpy = vi.spyOn(frameSteps.render, 'schedule');

    for (let i = 0; i < 40; i++) {
      const { unmount } = render(
        <IconMotionProvider>
          <Radio size={16} />
        </IconMotionProvider>,
      );
      await Promise.resolve();
      unmount();
    }

    await Promise.resolve();

    // Unpatched motion-dom@15.0.3 pushed every mounted/unmounted SVGVisualElement into
    // batches.get(frame.render).nodes and queued a fresh closure into frameSteps.read on
    // every MotionValue unmount, pinning detached SVG DOM + React Fibers until rAF resumed.
    expect(readScheduleSpy).not.toHaveBeenCalled();
    expect(renderScheduleSpy).not.toHaveBeenCalled();
    expect(rafCalls).toBe(0);
  });

  it('does not schedule frame.read in MotionValue.stopIfUnobserved when no animation is active', () => {
    const readScheduleSpy = vi.spyOn(frameSteps.read, 'schedule');
    const mv = motionValue(0);
    const unsub = mv.on('change', () => {});
    unsub();
    expect(readScheduleSpy).not.toHaveBeenCalled();
  });
});
