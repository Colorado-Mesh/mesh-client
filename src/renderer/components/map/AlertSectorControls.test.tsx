import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '@/renderer/lib/a11yTestHelpers';
import { useAlertSectorStore } from '@/renderer/stores/alertSectorStore';

import { AlertSectorControls } from './AlertSectorControls';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('react-leaflet', () => ({
  useMap: () => ({ on: vi.fn(), off: vi.fn() }),
}));

vi.mock('./MapLeftToolRail', () => ({
  MapLeftToolSlot: ({ chrome }: { chrome: React.ReactNode }) => <div>{chrome}</div>,
}));

vi.mock('../Toast', () => ({
  useToast: () => ({ addToast: vi.fn() }),
}));

describe('AlertSectorControls', () => {
  beforeEach(() => {
    useAlertSectorStore.setState({ sectors: [], log: [], drawActive: false });
  });

  it('renders the draw tool without axe violations', async () => {
    const { container } = render(<AlertSectorControls />);
    hydrateAxeThemeColors(container);
    expect(screen.getByLabelText('mapPanel.alertSectors.startAria')).toBeTruthy();
    expect(await axe(container)).toHaveNoViolations();
  });
});
