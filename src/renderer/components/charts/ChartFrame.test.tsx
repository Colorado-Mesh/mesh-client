import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';

import { ChartFrame } from './ChartFrame';

describe('ChartFrame', () => {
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
