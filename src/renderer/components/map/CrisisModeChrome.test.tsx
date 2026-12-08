import { render, screen } from '@testing-library/react';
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
    hydrateAxeThemeColors(container);
    expect(screen.getByLabelText('mapPanel.crisisBannerAria')).toBeTruthy();
    expect(screen.queryByText(/send/i)).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
  });
});
