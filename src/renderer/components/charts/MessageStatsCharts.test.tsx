import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';

import MessageStatsCharts from './MessageStatsCharts';

const originalRo = globalThis.ResizeObserver;

function installNonZeroResizeObserver(): () => void {
  const callbacks: ResizeObserverCallback[] = [];
  class SizedResizeObserver implements ResizeObserver {
    constructor(cb: ResizeObserverCallback) {
      callbacks.push(cb);
    }
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  }
  globalThis.ResizeObserver = SizedResizeObserver;
  return () => {
    act(() => {
      for (const cb of callbacks) {
        cb(
          [{ contentRect: { width: 360, height: 180 } } as ResizeObserverEntry],
          {} as ResizeObserver,
        );
      }
    });
  };
}

describe('MessageStatsCharts', () => {
  afterEach(() => {
    globalThis.ResizeObserver = originalRo;
  });

  it('shows the three stats sections empty when there are no messages', async () => {
    const { container } = render(<MessageStatsCharts messages={[]} />);
    expect(screen.getByRole('button', { name: /Messages over time/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Messages by channel/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Delivery status/ })).toBeInTheDocument();
    expect(screen.getAllByRole('status')).toHaveLength(3);
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('labels channel bars with the current channel names', () => {
    const triggerResize = installNonZeroResizeObserver();
    const now = Date.now();
    render(
      <MessageStatsCharts
        messages={[
          { timestamp: now, channel: 0 },
          { timestamp: now, channel: 3 },
        ]}
        channels={[
          { index: 0, name: 'LongFast' },
          { index: 3, name: 'Primary' },
        ]}
      />,
    );
    triggerResize();
    expect(screen.getAllByText('LongFast').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Primary').length).toBeGreaterThan(0);
  });

  it('falls back to the channel number when a name is unavailable', () => {
    const triggerResize = installNonZeroResizeObserver();
    const now = Date.now();
    render(
      <MessageStatsCharts
        messages={[{ timestamp: now, channel: 7 }]}
        channels={[{ index: 0, name: 'LongFast' }]}
      />,
    );
    triggerResize();
    expect(screen.getAllByText('Channel 7').length).toBeGreaterThan(0);
  });
});
