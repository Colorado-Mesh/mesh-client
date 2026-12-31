import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import type * as Recharts from 'recharts';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';

import { MemoryGaugeTrendChart } from './MemoryGaugeTrendChart';
import { RendererMemoryTrendChart } from './RendererMemoryTrendChart';
import { RendererPerformanceTrendChart } from './RendererPerformanceTrendChart';

vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof Recharts>();
  return {
    ...actual,
    ResponsiveContainer: ({ children }: { children: ReactNode }) => (
      <actual.ResponsiveContainer width={400} height={120}>
        {children}
      </actual.ResponsiveContainer>
    ),
  };
});

describe('MemoryGaugeTrendChart', () => {
  it('renders nothing with fewer than two samples', () => {
    const { container } = render(
      <MemoryGaugeTrendChart samples={[{ at: 1_000, gauges: { 'node.total': 5 } }]} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('renders mixed percent and zero-baseline absolute gauges without axe violations', async () => {
    const { container } = render(
      <MemoryGaugeTrendChart
        samples={[
          {
            at: 1_000,
            gauges: {
              'node.total': 10,
              'msg.total': 0,
              'raw.device': 0,
              'rns.peers': 4,
              'rnsActivity.rows': 2,
              'meshcore.contacts': 3,
              moverA: 10,
              moverB: 5,
            },
          },
          {
            at: 61_000,
            gauges: {
              'node.total': 12,
              'msg.total': 0,
              'raw.device': 50,
              'rns.peers': 4,
              'rnsActivity.rows': 4,
              'meshcore.contacts': 3,
              moverA: 30,
              moverB: 10,
            },
          },
        ]}
      />,
    );
    expect(screen.getByRole('img', { name: 'Renderer store metrics trend' })).toBeInTheDocument();
    expect(screen.getByText('Store metrics (% change from first sample)')).toBeInTheDocument();
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('RendererPerformanceTrendChart', () => {
  it('renders nothing with fewer than two samples', () => {
    const { container } = render(
      <RendererPerformanceTrendChart
        samples={[{ at: 1_000, gauges: { 'perf.cpuPercent': 42 } }]}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('renders CPU and lag trends without axe violations', async () => {
    const { container } = render(
      <RendererPerformanceTrendChart
        samples={[
          { at: 1_000, gauges: { 'perf.cpuPercent': 25, 'perf.eventLoopLagMsLast': 10 } },
          {
            at: 61_000,
            gauges: {
              'perf.cpuPercent': 60,
              'perf.eventLoopLagMsLast': 120,
              'perf.longTaskMs': 500,
            },
          },
        ]}
      />,
    );
    expect(
      screen.getByRole('img', { name: 'Renderer CPU, event-loop lag, and long-task time' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Renderer activity')).toBeInTheDocument();
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});

describe('RendererMemoryTrendChart', () => {
  it('renders nothing with fewer than two samples', () => {
    const { container } = render(
      <RendererMemoryTrendChart samples={[{ at: 1_000, bytes: 100_000_000 }]} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('renders working set and JS heap trends without axe violations', async () => {
    const { container } = render(
      <RendererMemoryTrendChart
        samples={[
          { at: 1_000, bytes: 150_000_000, jsHeapBytes: 90_000_000 },
          { at: 61_000, bytes: 165_000_000, jsHeapBytes: 98_500_000 },
        ]}
      />,
    );
    expect(
      screen.getByRole('img', { name: 'Renderer working set and JS heap over time' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Renderer memory')).toBeInTheDocument();
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
