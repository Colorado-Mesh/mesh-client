import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import type * as Recharts from 'recharts';
import { describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';

import { TraceSnrChart } from './TraceSnrChart';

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

describe('TraceSnrChart', () => {
  it('renders nothing without finite SNR points', () => {
    const { container } = render(<TraceSnrChart points={[{ label: 'Hop 1', snr: Number.NaN }]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('names the hop SNR chart for assistive tech', async () => {
    const { container } = render(
      <TraceSnrChart
        points={[
          { label: 'Hop 1', snr: 4.5 },
          { label: 'Dest', snr: -1 },
        ]}
      />,
    );
    expect(
      screen.getByRole('img', { name: 'SNR for each hop on the latest trace' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Trace SNR by hop')).toBeInTheDocument();
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
