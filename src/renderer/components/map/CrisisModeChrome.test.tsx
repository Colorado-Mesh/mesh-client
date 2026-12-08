import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { resetCrisisLogForTests } from '@/renderer/lib/map/crisisLog';
import { useMapLayerStore } from '@/renderer/stores/mapLayerStore';

import { CrisisModeChrome } from './CrisisModeChrome';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe('CrisisModeChrome', () => {
  beforeEach(() => {
    resetCrisisLogForTests();
    useMapLayerStore.setState({ crisisMode: true, showIncidents: true });
  });

  it('renders banner and does not expose send APIs', async () => {
    const { container } = render(<CrisisModeChrome />);
    // Seed a crisis note so axe validates red-950/red-50/red-100 text pairs.
    fireEvent.change(screen.getByLabelText('mapPanel.crisisNotePlaceholder'), {
      target: { value: 'Field note' },
    });
    fireEvent.click(screen.getByLabelText('mapPanel.crisisNoteAddAria'));
    hydrateAxeThemeColors(container);
    expect(screen.getByLabelText('mapPanel.crisisBannerAria')).toBeTruthy();
    expect(screen.queryByText(/send/i)).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });
});
