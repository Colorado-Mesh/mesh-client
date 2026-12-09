import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';

import { ChartFrame } from './ChartFrame';

const originalRo = globalThis.ResizeObserver;

describe('ChartFrame', () => {
  afterEach(() => {
    globalThis.ResizeObserver = originalRo;
    vi.restoreAllMocks();
  });

  it('shows the empty state and exposes an accessible status', () => {
    render(
      <ChartFrame ariaLabel="Test chart" empty emptyMessage="Nothing here">
        <div />
      </ChartFrame>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Nothing here');
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('renders an img role with the aria label when not empty', () => {
    render(
      <ChartFrame ariaLabel="Battery chart" title="Battery">
        <div data-testid="child" />
      </ChartFrame>,
    );
    expect(screen.getByRole('img', { name: 'Battery chart' })).toBeInTheDocument();
    expect(screen.getByText('Battery')).toBeInTheDocument();
  });

  it('LIVE-02: defers mounting chart children until container has non-zero dimensions with zero Recharts warnings', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let roCallback: ResizeObserverCallback | null = null;
    class MockResizeObserver implements ResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        roCallback = cb;
      }
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    }
    globalThis.ResizeObserver = MockResizeObserver;

    render(
      <ChartFrame ariaLabel="Zero sized chart">
        <div data-testid="chart-child" />
      </ChartFrame>,
    );
    // At 0x0 (hidden/collapsed), ResponsiveContainer and child must stay unmounted with 0 warnings.
    expect(screen.queryByTestId('chart-child')).toBeNull();
    expect(warnSpy).not.toHaveBeenCalled();

    // Once ResizeObserver reports positive dimensions, chart mounts cleanly.
    act(() => {
      roCallback?.(
        [{ contentRect: { width: 320, height: 180 } } as ResizeObserverEntry],
        {} as ResizeObserver,
      );
    });
    expect(screen.getByTestId('chart-child')).toBeInTheDocument();
    expect(warnSpy).not.toHaveBeenCalled();

    // Collapsing back to 0x0 unmounts cleanly without emitting warnings.
    act(() => {
      roCallback?.(
        [{ contentRect: { width: 0, height: 0 } } as ResizeObserverEntry],
        {} as ResizeObserver,
      );
    });
    expect(screen.queryByTestId('chart-child')).toBeNull();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('has no axe violations on the empty state', async () => {
    const { container } = render(
      <ChartFrame ariaLabel="Empty chart" empty>
        <div />
      </ChartFrame>,
    );
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
