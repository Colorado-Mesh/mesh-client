import { act, fireEvent, render, type RenderResult, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { SatellitePanelState } from '@/shared/satellitePanel';

import { SatellitePanelSlot } from './SatellitePanelSlot';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  initReactI18next: { type: '3rdParty', init: () => undefined },
}));

const api = window.electronAPI.satellitePanel;
let emitState: (state: SatellitePanelState) => void;

function slot(): ReactElement {
  return (
    <SatellitePanelSlot slot="rooms" snapshot={{ kind: 'rooms' }}>
      {(action) => (
        <div data-testid="docked">
          {action}
          <p>Rooms</p>
        </div>
      )}
    </SatellitePanelSlot>
  );
}

async function renderSlot(): Promise<RenderResult> {
  let result: RenderResult | undefined;
  await act(async () => {
    result = render(slot());
    await Promise.resolve();
  });
  return result!;
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(api, 'available', { configurable: true, value: true });
  vi.mocked(api.getOpen).mockResolvedValue([]);
  vi.mocked(api.onState).mockImplementation((callback) => {
    emitState = callback;
    return () => {};
  });
});

describe('SatellitePanelSlot', () => {
  it('shows a pop-out button while the panel is docked', async () => {
    await renderSlot();
    expect(await screen.findByTestId('docked')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'satellitePanel.open' }));
    expect(api.open).toHaveBeenCalledWith('rooms');
  });

  it('offers no pop-out button where a second window cannot open', async () => {
    Object.defineProperty(api, 'available', { configurable: true, value: false });
    await renderSlot();
    expect(await screen.findByTestId('docked')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'satellitePanel.open' })).toBeNull();
  });

  it('replaces the panel with show and move-back controls while the window is open', async () => {
    await renderSlot();
    await screen.findByTestId('docked');
    await act(async () => {
      emitState({ slot: 'rooms', open: true, ready: true });
      await Promise.resolve();
    });
    expect(screen.queryByTestId('docked')).toBeNull();
    expect(screen.getByText('satellitePanel.openElsewhere')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'satellitePanel.show' }));
    expect(api.open).toHaveBeenCalledWith('rooms');
    fireEvent.click(screen.getByRole('button', { name: 'satellitePanel.moveBack' }));
    expect(api.close).toHaveBeenCalledWith('rooms');
  });

  it('ignores state for a different slot', async () => {
    await renderSlot();
    await screen.findByTestId('docked');
    await act(async () => {
      emitState({ slot: 'rrc', open: true, ready: true });
      await Promise.resolve();
    });
    expect(screen.getByTestId('docked')).toBeInTheDocument();
  });
});
