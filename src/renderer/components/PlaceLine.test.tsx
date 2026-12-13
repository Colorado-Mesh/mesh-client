import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { usePlaceAt } from '@/renderer/hooks/usePlaceAt';
import { useDisplayUnitsStore } from '@/renderer/stores/displayUnitsStore';

import { MapPlaceChip } from './map/MapPlaceChip';
import { PlaceLine } from './PlaceLine';

vi.mock('@/renderer/hooks/usePlaceAt', () => ({ usePlaceAt: vi.fn() }));

describe('PlaceLine', () => {
  beforeEach(() => {
    vi.mocked(usePlaceAt).mockReturnValue(null);
    useDisplayUnitsStore.setState({
      units: { distance: 'km', temperature: 'c', wind: 'kmh', precip: 'mm' },
    });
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

  it('uses neutral administrative wording for an admin2 hit', () => {
    vi.mocked(usePlaceAt).mockReturnValue({
      label: 'Douglas County, Colorado, US',
      name: 'Douglas County',
      kind: 'admin2',
      source: 'boundaries',
      admin2: 'Douglas County',
      admin2Label: 'County',
    });
    render(<PlaceLine lat={39.3} lon={-104.7} />);
    expect(screen.getByText('In Douglas County, Colorado, US')).toBeInTheDocument();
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

  it('uses the display distance unit', () => {
    useDisplayUnitsStore.setState({
      units: { distance: 'miles', temperature: 'c', wind: 'kmh', precip: 'mm' },
    });
    vi.mocked(usePlaceAt).mockReturnValue({
      label: 'Aurora, Colorado, US',
      name: 'Aurora',
      kind: 'nearby',
      source: 'gazetteer',
      distanceKm: 8.4,
    });
    render(<PlaceLine lat={39.7} lon={-104.8} />);
    expect(screen.getByText('Near Aurora, Colorado, US · 5.2 mi')).toBeInTheDocument();
  });

  it('renders nothing without a place', () => {
    const { container } = render(<PlaceLine lat={null} lon={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('MapPlaceChip', () => {
  beforeEach(() => {
    vi.mocked(usePlaceAt).mockReturnValue({
      label: 'Roseville, California, US',
      name: 'Roseville',
      kind: 'place',
      source: 'boundaries',
    });
  });

  it('hides the retained fix when the position becomes unavailable', () => {
    const { rerender } = render(<MapPlaceChip position={{ lat: 1, lon: 2, source: 'device' }} />);
    expect(screen.getByText('In Roseville, California, US')).toBeInTheDocument();

    rerender(<MapPlaceChip position={null} />);
    expect(screen.queryByText('In Roseville, California, US')).not.toBeInTheDocument();
  });

  it('shows the next first fix immediately after an unavailable period', () => {
    const { rerender } = render(<MapPlaceChip position={null} />);
    expect(screen.queryByText('In Roseville, California, US')).not.toBeInTheDocument();

    rerender(<MapPlaceChip position={{ lat: 3, lon: 4, source: 'device' }} />);
    expect(screen.getByText('In Roseville, California, US')).toBeInTheDocument();
  });
});
