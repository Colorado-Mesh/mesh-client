import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';

import MessageStatsCharts from './MessageStatsCharts';

describe('MessageStatsCharts', () => {
  it('shows the three stats sections empty when there are no messages', async () => {
    const { container } = render(<MessageStatsCharts messages={[]} />);
    expect(screen.getByRole('button', { name: /Messages over time/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Messages by channel/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Delivery status/ })).toBeInTheDocument();
    expect(screen.getAllByRole('status')).toHaveLength(3);
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
