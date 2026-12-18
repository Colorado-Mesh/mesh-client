import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'vitest-axe';

import { hydrateAxeThemeColors } from '../lib/a11yTestHelpers';
import { GPS_SETTINGS_STORAGE_KEY, readStoredStaticGps } from '../lib/gpsSource';
import {
  getActiveSavedLocation,
  readSavedLocations,
  resetSavedLocationsCacheForTests,
  SAVED_LOCATIONS_STORAGE_KEY,
  saveNewLocation,
  updateSavedLocation,
} from '../lib/savedLocations';
import { LOCATION_PROMPT_DEVICE_GRACE_MS } from '../lib/timeConstants';
import { useLocationPromptStore } from '../stores/locationPromptStore';
import SetLocationCard from './SetLocationCard';
import StartupLocationPrompt from './StartupLocationPrompt';

function resetState() {
  localStorage.removeItem(GPS_SETTINGS_STORAGE_KEY);
  localStorage.removeItem(SAVED_LOCATIONS_STORAGE_KEY);
  resetSavedLocationsCacheForTests();
  useLocationPromptStore.setState({
    confirmedLocationId: null,
    dismissedThisSession: false,
    positionResolved: false,
  });
}

describe('SetLocationCard', () => {
  beforeEach(resetState);
  afterEach(resetState);

  it('renders nothing when the position is trusted', () => {
    const { container } = render(
      <SetLocationCard
        ourPosition={{ lat: 39.7, lon: -104.9, source: 'device' }}
        trust="trusted"
        variant="diagnostics"
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('unknown: saving pasted coords creates, activates, and confirms a named location', () => {
    const onLocationChanged = vi.fn();
    render(
      <SetLocationCard
        ourPosition={null}
        trust="unknown"
        variant="diagnostics"
        onLocationChanged={onLocationChanged}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Set your location' })).toBeInTheDocument();
    expect(screen.getByText(/Distance checks .* are paused/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'EOC' } });
    fireEvent.change(screen.getByLabelText('Coordinates'), {
      target: { value: '40.01500, -105.27050' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save location' }));

    const active = getActiveSavedLocation();
    expect(active).toMatchObject({ name: 'EOC', lat: 40.015, lon: -105.2705 });
    expect(readStoredStaticGps()).toEqual({ lat: 40.015, lon: -105.2705 });
    expect(useLocationPromptStore.getState().confirmedLocationId).toBe(active?.id);
    expect(onLocationChanged).toHaveBeenCalledTimes(1);
  });

  it('shows a validation error for unparseable coordinates', () => {
    render(<SetLocationCard ourPosition={null} trust="unknown" variant="startup" />);
    fireEvent.change(screen.getByLabelText('Coordinates'), { target: { value: '91, 0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save location' }));
    expect(screen.getByText(/Enter a latitude between -90 and 90/)).toBeInTheDocument();
    expect(readSavedLocations().locations).toHaveLength(0);
  });

  it('approximate: prefills coordinates from the IP estimate', () => {
    render(
      <SetLocationCard
        ourPosition={{ lat: 39.73915, lon: -104.9847, source: 'ip' }}
        trust="approximate"
        variant="diagnostics"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Start from approximate position' }));
    expect(screen.getByLabelText('Coordinates')).toHaveValue('39.73915, -104.98470');
  });

  it('needsConfirm: "Yes" confirms the active location for this session', () => {
    const home = saveNewLocation({ name: 'Home', lat: 39.7392, lon: -104.9903 });
    const onLocationChanged = vi.fn();
    render(
      <SetLocationCard
        ourPosition={{ lat: 39.7392, lon: -104.9903, source: 'static' }}
        trust="needsConfirm"
        variant="startup"
        onLocationChanged={onLocationChanged}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Still at Home?' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, still at Home' }));
    expect(useLocationPromptStore.getState().confirmedLocationId).toBe(home.id);
    expect(getActiveSavedLocation()?.fixed).toBeUndefined();
    expect(onLocationChanged).toHaveBeenCalledTimes(1);
  });

  it('needsConfirm: Yes keeps flags that were already saved', () => {
    saveNewLocation({
      name: 'Home',
      lat: 39.7392,
      lon: -104.9903,
      fixed: true,
      preferOverDevice: true,
    });
    render(
      <SetLocationCard
        ourPosition={{ lat: 39.7392, lon: -104.9903, source: 'static' }}
        trust="needsConfirm"
        variant="startup"
      />,
    );
    expect(screen.getByLabelText(/doesn't move \(don't ask each launch\)/i)).toBeChecked();
    expect(screen.getByLabelText(/Always use this location over radio GPS/i)).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Yes, still at Home' }));
    expect(getActiveSavedLocation()).toMatchObject({
      fixed: true,
      preferOverDevice: true,
    });
  });

  it('keeps a local checkbox edit until the saved flags change', () => {
    const home = saveNewLocation({
      name: 'Home',
      lat: 39.7392,
      lon: -104.9903,
      preferOverDevice: true,
    });
    render(
      <SetLocationCard
        ourPosition={{ lat: 39.7392, lon: -104.9903, source: 'static' }}
        trust="needsConfirm"
        variant="startup"
      />,
    );
    const prefer = screen.getByLabelText(/Always use this location over radio GPS/i);
    fireEvent.click(prefer);
    expect(prefer).not.toBeChecked();
    act(() => {
      updateSavedLocation(home.id, { fixed: true });
    });
    expect(screen.getByLabelText(/doesn't move \(don't ask each launch\)/i)).toBeChecked();
    expect(prefer).toBeChecked();
  });

  it('needsConfirm: Yes with checkboxes persists fixed and preferOverDevice', () => {
    const home = saveNewLocation({ name: 'Home', lat: 39.7392, lon: -104.9903 });
    render(
      <SetLocationCard
        ourPosition={{ lat: 39.7392, lon: -104.9903, source: 'static' }}
        trust="needsConfirm"
        variant="startup"
      />,
    );
    fireEvent.click(screen.getByLabelText(/doesn't move \(don't ask each launch\)/i));
    fireEvent.click(screen.getByLabelText(/Always use this location over radio GPS/i));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, still at Home' }));
    expect(useLocationPromptStore.getState().confirmedLocationId).toBe(home.id);
    expect(getActiveSavedLocation()).toMatchObject({
      fixed: true,
      preferOverDevice: true,
    });
  });

  it('needsConfirm: Use radio GPS deactivates the saved location', () => {
    saveNewLocation({ name: 'Home', lat: 39.7392, lon: -104.9903 });
    const onLocationChanged = vi.fn();
    render(
      <SetLocationCard
        ourPosition={{ lat: 39.7392, lon: -104.9903, source: 'static' }}
        trust="needsConfirm"
        variant="startup"
        onLocationChanged={onLocationChanged}
      />,
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Stop using the saved location and wait for radio GPS',
      }),
    );
    expect(getActiveSavedLocation()).toBeNull();
    expect(readStoredStaticGps()).toBeNull();
    expect(onLocationChanged).toHaveBeenCalledTimes(1);
  });

  it('needsConfirm: one click switches to another saved location (home -> EOC)', () => {
    const home = saveNewLocation({ name: 'Home', lat: 39.7392, lon: -104.9903 });
    const eoc = saveNewLocation({ name: 'EOC', lat: 40.015, lon: -105.2705 }, { activate: false });
    expect(getActiveSavedLocation()?.id).toBe(home.id);
    render(
      <SetLocationCard
        ourPosition={{ lat: 39.7392, lon: -104.9903, source: 'static' }}
        trust="needsConfirm"
        variant="startup"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Switch to EOC' }));
    expect(getActiveSavedLocation()?.id).toBe(eoc.id);
    expect(readStoredStaticGps()).toEqual({ lat: 40.015, lon: -105.2705 });
    expect(useLocationPromptStore.getState().confirmedLocationId).toBe(eoc.id);
  });

  it('needsConfirm: "New location" opens the form and cancel returns to confirm', () => {
    saveNewLocation({ name: 'Home', lat: 39.7392, lon: -104.9903 });
    render(
      <SetLocationCard
        ourPosition={{ lat: 39.7392, lon: -104.9903, source: 'static' }}
        trust="needsConfirm"
        variant="startup"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'New location' }));
    expect(screen.getByLabelText('Coordinates')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Yes, still at Home' })).toBeInTheDocument();
  });

  it('has no axe violations in the confirm and form states', async () => {
    saveNewLocation({ name: 'Home', lat: 39.7392, lon: -104.9903 });
    saveNewLocation({ name: 'EOC', lat: 40.015, lon: -105.2705 }, { activate: false });
    const confirm = render(
      <SetLocationCard
        ourPosition={{ lat: 39.7392, lon: -104.9903, source: 'static' }}
        trust="needsConfirm"
        variant="startup"
        onDismiss={vi.fn()}
      />,
    );
    hydrateAxeThemeColors(confirm.container);
    expect(await axe(confirm.container)).toHaveNoViolations();
    confirm.unmount();

    const form = render(
      <SetLocationCard
        ourPosition={{ lat: 39.7, lon: -104.9, source: 'ip' }}
        trust="approximate"
        variant="diagnostics"
      />,
    );
    hydrateAxeThemeColors(form.container);
    expect(await axe(form.container)).toHaveNoViolations();
  });
});

describe('StartupLocationPrompt', () => {
  beforeEach(resetState);
  afterEach(resetState);

  it('waits for RF connect, operational status, and grace before showing unknown', () => {
    vi.useFakeTimers();
    try {
      useLocationPromptStore.getState().markPositionResolved();
      const { rerender } = render(
        <StartupLocationPrompt ourPosition={null} enabled connectionStatus="disconnected" />,
      );
      expect(screen.queryByRole('heading', { name: 'Set your location' })).toBeNull();

      rerender(<StartupLocationPrompt ourPosition={null} enabled connectionStatus="connecting" />);
      expect(screen.queryByRole('heading', { name: 'Set your location' })).toBeNull();

      rerender(<StartupLocationPrompt ourPosition={null} enabled connectionStatus="configured" />);
      expect(screen.queryByRole('heading', { name: 'Set your location' })).toBeNull();

      act(() => {
        vi.advanceTimersByTime(LOCATION_PROMPT_DEVICE_GRACE_MS);
      });
      expect(screen.getByRole('heading', { name: 'Set your location' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows needsConfirm immediately when no radio connection is pending', () => {
    useLocationPromptStore.getState().markPositionResolved();
    saveNewLocation({ name: 'Home', lat: 39.7392, lon: -104.9903 });
    render(
      <StartupLocationPrompt
        ourPosition={{ lat: 39.7392, lon: -104.9903, source: 'static' }}
        enabled
      />,
    );
    expect(screen.getByRole('heading', { name: 'Still at Home?' })).toBeInTheDocument();
  });

  it('defers needsConfirm during startup auto-connect and shows it after operational grace', () => {
    vi.useFakeTimers();
    try {
      useLocationPromptStore.getState().markPositionResolved();
      saveNewLocation({ name: 'Home', lat: 39.7392, lon: -104.9903 });
      const position = { lat: 39.7392, lon: -104.9903, source: 'static' as const };
      const { rerender } = render(
        <StartupLocationPrompt
          ourPosition={position}
          enabled
          connectionStatus="disconnected"
          autoConnectPending
        />,
      );
      expect(screen.queryByRole('heading', { name: 'Still at Home?' })).toBeNull();

      rerender(
        <StartupLocationPrompt
          ourPosition={position}
          enabled
          connectionStatus="connecting"
          autoConnectPending
        />,
      );
      expect(screen.queryByRole('heading', { name: 'Still at Home?' })).toBeNull();

      rerender(
        <StartupLocationPrompt
          ourPosition={position}
          enabled
          connectionStatus="connected"
          autoConnectPending
        />,
      );
      expect(screen.queryByRole('heading', { name: 'Still at Home?' })).toBeNull();

      rerender(
        <StartupLocationPrompt
          ourPosition={position}
          enabled
          connectionStatus="configured"
          autoConnectPending={false}
        />,
      );
      expect(screen.queryByRole('heading', { name: 'Still at Home?' })).toBeNull();

      act(() => {
        vi.advanceTimersByTime(LOCATION_PROMPT_DEVICE_GRACE_MS);
      });
      expect(screen.getByRole('heading', { name: 'Still at Home?' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('restarts the operational grace when the active protocol/identity key changes', () => {
    vi.useFakeTimers();
    try {
      useLocationPromptStore.getState().markPositionResolved();
      saveNewLocation({ name: 'Home', lat: 39.7392, lon: -104.9903 });
      const position = { lat: 39.7392, lon: -104.9903, source: 'static' as const };
      const { rerender } = render(
        <StartupLocationPrompt
          ourPosition={position}
          enabled
          connectionStatus="configured"
          graceResetKey="meshcore:identity-a"
        />,
      );
      act(() => {
        vi.advanceTimersByTime(LOCATION_PROMPT_DEVICE_GRACE_MS);
      });
      expect(screen.getByRole('heading', { name: 'Still at Home?' })).toBeInTheDocument();

      rerender(
        <StartupLocationPrompt
          ourPosition={position}
          enabled
          connectionStatus="configured"
          graceResetKey="meshtastic:identity-b"
        />,
      );
      expect(screen.queryByRole('heading', { name: 'Still at Home?' })).toBeNull();

      act(() => {
        vi.advanceTimersByTime(LOCATION_PROMPT_DEVICE_GRACE_MS);
      });
      expect(screen.getByRole('heading', { name: 'Still at Home?' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps typed input and the elapsed grace across reconnecting', () => {
    vi.useFakeTimers();
    try {
      useLocationPromptStore.getState().markPositionResolved();
      const { rerender } = render(
        <StartupLocationPrompt ourPosition={null} enabled connectionStatus="configured" />,
      );
      act(() => {
        vi.advanceTimersByTime(LOCATION_PROMPT_DEVICE_GRACE_MS / 2);
      });
      expect(screen.queryByRole('heading', { name: 'Set your location' })).toBeNull();

      rerender(
        <StartupLocationPrompt ourPosition={null} enabled connectionStatus="reconnecting" />,
      );
      act(() => {
        vi.advanceTimersByTime(LOCATION_PROMPT_DEVICE_GRACE_MS / 2);
      });
      const coords = screen.getByRole('textbox', { name: 'Coordinates' });
      fireEvent.change(coords, { target: { value: '39.7, -104.9' } });

      rerender(<StartupLocationPrompt ourPosition={null} enabled connectionStatus="connected" />);
      expect(screen.getByRole('heading', { name: 'Set your location' })).toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: 'Coordinates' })).toHaveValue('39.7, -104.9');

      rerender(<StartupLocationPrompt ourPosition={null} enabled connectionStatus="configured" />);
      expect(screen.getByRole('heading', { name: 'Set your location' })).toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: 'Coordinates' })).toHaveValue('39.7, -104.9');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not loop when reconnecting while startup auto-connect is still pending', () => {
    vi.useFakeTimers();
    try {
      useLocationPromptStore.getState().markPositionResolved();
      const { rerender } = render(
        <StartupLocationPrompt ourPosition={null} enabled connectionStatus="configured" />,
      );
      act(() => {
        vi.advanceTimersByTime(LOCATION_PROMPT_DEVICE_GRACE_MS);
      });
      expect(screen.getByRole('heading', { name: 'Set your location' })).toBeInTheDocument();

      rerender(
        <StartupLocationPrompt
          ourPosition={null}
          enabled
          connectionStatus="reconnecting"
          autoConnectPending
        />,
      );
      rerender(
        <StartupLocationPrompt
          ourPosition={null}
          enabled
          connectionStatus="reconnecting"
          autoConnectPending={false}
        />,
      );
      expect(screen.getByRole('heading', { name: 'Set your location' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts a fresh grace period when a trusted position becomes unknown', () => {
    vi.useFakeTimers();
    try {
      useLocationPromptStore.getState().markPositionResolved();
      const { rerender } = render(
        <StartupLocationPrompt
          ourPosition={{ lat: 40.0, lon: -105.2, source: 'device' }}
          enabled
          connectionStatus="configured"
        />,
      );
      act(() => {
        vi.advanceTimersByTime(LOCATION_PROMPT_DEVICE_GRACE_MS);
      });
      expect(screen.queryByRole('heading')).toBeNull();

      rerender(<StartupLocationPrompt ourPosition={null} enabled connectionStatus="configured" />);
      expect(screen.queryByRole('heading', { name: 'Set your location' })).toBeNull();

      act(() => {
        vi.advanceTimersByTime(LOCATION_PROMPT_DEVICE_GRACE_MS);
      });
      expect(screen.getByRole('heading', { name: 'Set your location' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('never shows the prompt when a device fix arrives during the deferral', () => {
    vi.useFakeTimers();
    try {
      useLocationPromptStore.getState().markPositionResolved();
      saveNewLocation({ name: 'Home', lat: 39.7392, lon: -104.9903 });
      const { rerender } = render(
        <StartupLocationPrompt
          ourPosition={{ lat: 39.7392, lon: -104.9903, source: 'static' }}
          enabled
          connectionStatus="connecting"
          autoConnectPending
        />,
      );
      expect(screen.queryByRole('heading', { name: 'Still at Home?' })).toBeNull();

      rerender(
        <StartupLocationPrompt
          ourPosition={{ lat: 40.0, lon: -105.2, source: 'device' }}
          enabled
          connectionStatus="configured"
          autoConnectPending={false}
        />,
      );
      act(() => {
        vi.advanceTimersByTime(LOCATION_PROMPT_DEVICE_GRACE_MS);
      });
      expect(screen.queryByRole('heading')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('defers approximate trust during startup connection and shows after failure settles', () => {
    vi.useFakeTimers();
    try {
      useLocationPromptStore.getState().markPositionResolved();
      const approximate = { lat: 39.7392, lon: -104.9903, source: 'ip' as const };
      const { rerender } = render(
        <StartupLocationPrompt
          ourPosition={approximate}
          enabled
          connectionStatus="disconnected"
          autoConnectPending
        />,
      );
      expect(screen.queryByRole('heading')).toBeNull();

      // Startup attempt failed or was cancelled; nothing further will deliver device GPS.
      rerender(
        <StartupLocationPrompt
          ourPosition={approximate}
          enabled
          connectionStatus="disconnected"
          autoConnectPending={false}
        />,
      );
      expect(
        screen.getByRole('heading', { name: 'Your location is approximate' }),
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stays hidden when disabled, dismissed, or the radio reports GPS', () => {
    vi.useFakeTimers();
    try {
      useLocationPromptStore.getState().markPositionResolved();
      const { rerender } = render(<StartupLocationPrompt ourPosition={null} enabled={false} />);
      expect(screen.queryByRole('heading')).toBeNull();

      rerender(
        <StartupLocationPrompt
          ourPosition={{ lat: 39.7, lon: -104.9, source: 'device' }}
          enabled
        />,
      );
      expect(screen.queryByRole('heading')).toBeNull();

      rerender(<StartupLocationPrompt ourPosition={null} enabled connectionStatus="configured" />);
      act(() => {
        vi.advanceTimersByTime(LOCATION_PROMPT_DEVICE_GRACE_MS);
      });
      fireEvent.click(
        screen.getByRole('button', { name: 'Dismiss location prompt for this session' }),
      );
      expect(screen.queryByRole('heading')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips confirmation for a location marked as not moving', () => {
    useLocationPromptStore.getState().markPositionResolved();
    saveNewLocation({ name: 'Home', lat: 39.7392, lon: -104.9903, fixed: true });
    render(
      <StartupLocationPrompt
        ourPosition={{ lat: 39.7392, lon: -104.9903, source: 'static' }}
        enabled
      />,
    );
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it('hides after confirm+fixed when session confirm is cleared (next launch)', () => {
    useLocationPromptStore.getState().markPositionResolved();
    saveNewLocation({ name: 'Home', lat: 39.7392, lon: -104.9903 });
    const { unmount } = render(
      <StartupLocationPrompt
        ourPosition={{ lat: 39.7392, lon: -104.9903, source: 'static' }}
        enabled
      />,
    );
    fireEvent.click(screen.getByLabelText(/doesn't move \(don't ask each launch\)/i));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, still at Home' }));
    expect(getActiveSavedLocation()?.fixed).toBe(true);
    unmount();

    useLocationPromptStore.setState({ confirmedLocationId: null, dismissedThisSession: false });
    render(
      <StartupLocationPrompt
        ourPosition={{ lat: 39.7392, lon: -104.9903, source: 'static' }}
        enabled
      />,
    );
    expect(screen.queryByRole('heading')).toBeNull();
  });
});
