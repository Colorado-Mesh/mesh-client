import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { usePlaceAt } from '@/renderer/hooks/usePlaceAt';

import { PlaceLine } from './PlaceLine';

vi.mock('@/renderer/hooks/usePlaceAt', () => ({ usePlaceAt: vi.fn() }));

describe('PlaceLine', () => {
  beforeEach(() => {
    vi.mocked(usePlaceAt).mockReturnValue(null);
  });

  it('renders a boundary city as "In …"', () => {
    vi.mocked(usePlaceAt).mockReturnValue({
      label: 'Roseville, California, US',
      name: 'Roseville',
      kind: 'place',
      source: 'boundaries',
    });
    render(<PlaceLine lat={38.75} lon={-121.28} />);
    expect(screen.getByText('In Roseville, California, US')).toBeInTheDocument();
  });

  it('uses the pack admin2 label outside municipal limits', () => {
    vi.mocked(usePlaceAt).mockReturnValue({
      label: 'Douglas County, Colorado, US',
      name: 'Douglas County',
      kind: 'admin2',
      source: 'boundaries',
      admin2: 'Douglas County',
      admin2Label: 'County',
    });
    render(<PlaceLine lat={39.3} lon={-104.7} />);
    expect(screen.getByText('Outside municipal limits · Douglas County')).toBeInTheDocument();
  });

  it('falls back to a near-place distance', () => {
    vi.mocked(usePlaceAt).mockReturnValue({
      label: 'Aurora, Colorado, US',
      name: 'Aurora',
      kind: 'nearby',
      source: 'gazetteer',
      distanceKm: 8.4,
    });
    render(<PlaceLine lat={39.7} lon={-104.8} />);
    expect(screen.getByText('Near Aurora, Colorado, US · 8.4 km')).toBeInTheDocument();
  });

  it('renders nothing without a place', () => {
    const { container } = render(<PlaceLine lat={null} lon={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
