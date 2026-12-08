import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { ChartPieLegend } from './ChartPieLegend';

describe('ChartPieLegend', () => {
  it('renders name and count for each positive slice', () => {
    render(
      <ChartPieLegend
        ariaLabel="Path medium"
        items={[
          { name: 'RF', value: 3, fill: '#22c55e' },
          { name: 'TCP', value: 1, fill: '#38bdf8' },
          { name: 'Empty', value: 0, fill: '#64748b' },
        ]}
      />,
    );
    expect(screen.getByLabelText('Path medium')).toBeTruthy();
    expect(screen.getByText('RF')).toBeTruthy();
    expect(screen.getByText('3')).toBeTruthy();
    expect(screen.getByText('TCP')).toBeTruthy();
    expect(screen.queryByText('Empty')).toBeNull();
  });

  it('renders nothing when every slice is empty', () => {
    const { container } = render(
      <ChartPieLegend items={[{ name: 'None', value: 0, fill: '#64748b' }]} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
