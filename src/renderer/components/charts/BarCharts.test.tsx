import { act, render, screen } from '@testing-library/react';
import type * as Recharts from 'recharts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { truncateChartAxisLabel } from '@/renderer/lib/charts';

import MessageStatsCharts from './MessageStatsCharts';
import { NeighborSnrChart } from './NeighborSnrChart';
import { RepeaterFleetInsights } from './RepeaterFleetInsights';
import { GroupedBarChart, ValueBarChart } from './ValueBarChart';

const yAxisPropsSpy = vi.hoisted(() => vi.fn());

vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof Recharts>();
  return {
    ...actual,
    YAxis: (props: Recharts.YAxisProps) => {
      yAxisPropsSpy(props);
      return <actual.YAxis {...props} />;
    },
  };
});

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
          [{ contentRect: { width: 320, height: 180 } } as ResizeObserverEntry],
          {} as ResizeObserver,
        );
      }
    });
  };
}

describe('Ranked vertical BarCharts and RepeaterFleetInsights (MAP-28, LIVE-15)', () => {
  afterEach(() => {
    globalThis.ResizeObserver = originalRo;
    yAxisPropsSpy.mockReset();
  });

  it('LIVE-15: RepeaterFleetInsights renders distinct SNR Distribution and Neighbor SNR headings', () => {
    render(
      <RepeaterFleetInsights
        samples={[
          { label: 'Flatirons Summit Repeater', snr: 11.2 },
          { label: 'Eldorado Canyon Repeater', snr: 2.5 },
        ]}
      />,
    );
    expect(screen.getAllByText('SNR Distribution')).toHaveLength(1);
    expect(screen.getAllByText('Neighbor SNR')).toHaveLength(1);
  });

  it('MAP-28: vertical ranked bar charts do not invert YAxis with reversed in Recharts 3', () => {
    const triggerResize = installNonZeroResizeObserver();

    render(
      <>
        <NeighborSnrChart
          bars={[
            { label: 'Best Relay', snr: 11.2 },
            { label: 'Weak Relay', snr: 2.5 },
          ]}
        />
        <ValueBarChart
          rows={[
            { label: 'Alpha', value: 10 },
            { label: 'Beta', value: 4 },
          ]}
          ariaLabel="Value bars"
          valueName="Count"
          layout="vertical"
        />
        <GroupedBarChart
          rows={[
            { label: 'Group A', a: 8, b: 2 },
            { label: 'Group B', a: 3, b: 1 },
          ]}
          ariaLabel="Grouped bars"
          seriesA="Sent"
          seriesB="Received"
          layout="vertical"
        />
        <MessageStatsCharts
          messages={[
            { timestamp: Date.now(), channel: 0 },
            { timestamp: Date.now(), channel: 0 },
            { timestamp: Date.now(), channel: 1 },
          ]}
        />
      </>,
    );
    triggerResize();

    const categoryYAxes = yAxisPropsSpy.mock.calls
      .map((call) => call[0] as Record<string, unknown>)
      .filter((props) => props.type === 'category');
    expect(categoryYAxes.length).toBeGreaterThanOrEqual(4);
    for (const axisProps of categoryYAxes) {
      expect(axisProps.reversed).not.toBe(true);
    }
  });

  it('LIVE-15: truncateChartAxisLabel keeps long repeater names single-line with ellipsis', () => {
    expect(truncateChartAxisLabel('Short', 15)).toBe('Short');
    const truncated = truncateChartAxisLabel('Flatirons Summit Repeater', 15);
    expect(truncated.length).toBeLessThanOrEqual(15);
    expect(truncated.endsWith('…')).toBe(true);
  });
});
