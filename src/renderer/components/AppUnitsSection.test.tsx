// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { useDisplayUnitsStore } from '@/renderer/stores/displayUnitsStore';

import { AppUnitsSection } from './AppUnitsSection';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${JSON.stringify(opts)}` : key,
  }),
}));

describe('AppUnitsSection', () => {
  beforeEach(() => {
    localStorage.clear();
    useDisplayUnitsStore.setState({
      system: 'auto',
      units: { distance: 'km', temperature: 'c', wind: 'kmh', precip: 'mm' },
      explicit: { distance: 'km', temperature: 'c', wind: 'kmh', precip: 'mm' },
    });
  });

  it('renders unit controls and flips to custom when a select changes', () => {
    render(<AppUnitsSection />);
    const distance = screen.getByLabelText('appPanel.unitsDistance');
    fireEvent.change(distance, { target: { value: 'miles' } });
    expect(useDisplayUnitsStore.getState().system).toBe('custom');
    expect(useDisplayUnitsStore.getState().units.distance).toBe('miles');
  });

  it('has no serious axe violations', async () => {
    const { container } = render(<AppUnitsSection />);
    hydrateAxeThemeColors(container);
    expect(await axe(container)).toHaveNoViolations();
  });
});
