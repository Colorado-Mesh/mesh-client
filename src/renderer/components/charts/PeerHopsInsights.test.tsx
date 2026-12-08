import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { PeerHopsInsights } from './PeerHopsInsights';

describe('PeerHopsInsights', () => {
  it('renders hop histogram and path-medium breakdown when mediums are provided', () => {
    render(<PeerHopsInsights hops={[0, 1, 2, 2]} mediums={['RF', 'TCP', 'RF']} />);
    expect(screen.getByText('Path medium')).toBeTruthy();
    expect(screen.getByLabelText('Active path medium across peers')).toBeTruthy();
    expect(screen.getByLabelText('Chart legend')).toBeTruthy();
    expect(screen.getByText('RF')).toBeTruthy();
    expect(screen.getByText('TCP')).toBeTruthy();
  });

  it('omits path-medium section when mediums are empty', () => {
    render(<PeerHopsInsights hops={[1, 2]} />);
    expect(screen.queryByText('Path medium')).toBeNull();
  });
});
