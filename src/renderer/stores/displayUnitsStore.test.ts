// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_SETTINGS_STORAGE_KEY } from '@/renderer/lib/appSettingsStorage';

import {
  MESHTASTIC_DISPLAY_UNITS_IMPERIAL,
  USE_FAHRENHEIT_STORAGE_KEY,
  useDisplayUnitsStore,
} from './displayUnitsStore';

describe('displayUnitsStore', () => {
  beforeEach(() => {
    localStorage.clear();
    useDisplayUnitsStore.setState({
      system: 'auto',
      units: { distance: 'km', temperature: 'c', wind: 'kmh', precip: 'mm' },
      explicit: { distance: 'km', temperature: 'c', wind: 'kmh', precip: 'mm' },
    });
    vi.stubGlobal('navigator', {
      language: 'en-US',
      languages: ['en-US'],
    });
  });

  it('defaults derive from locale after hydrate', () => {
    useDisplayUnitsStore.getState().hydrateDisplayUnits();
    const state = useDisplayUnitsStore.getState();
    expect(state.system).toBe('auto');
    expect(state.units.distance).toBe('miles');
    expect(state.units.temperature).toBe('f');
    expect(state.units.wind).toBe('mph');
    expect(state.units.precip).toBe('in');
  });

  it('per-item override flips to custom and persists displayUnits', () => {
    useDisplayUnitsStore.getState().hydrateDisplayUnits();
    useDisplayUnitsStore.getState().setDistance('km');
    const state = useDisplayUnitsStore.getState();
    expect(state.system).toBe('custom');
    expect(state.units.distance).toBe('km');
    const raw = JSON.parse(localStorage.getItem(APP_SETTINGS_STORAGE_KEY) ?? '{}') as {
      displayUnits?: { system?: string; distance?: string };
    };
    expect(raw.displayUnits?.system).toBe('custom');
    expect(raw.displayUnits?.distance).toBe('km');
  });

  it('reset returns to auto', () => {
    useDisplayUnitsStore.getState().hydrateDisplayUnits();
    useDisplayUnitsStore.getState().setTemperature('c');
    useDisplayUnitsStore.getState().resetToSystem();
    expect(useDisplayUnitsStore.getState().system).toBe('auto');
    expect(useDisplayUnitsStore.getState().units.temperature).toBe('f');
  });

  it('migrates legacy distanceUnit / useFahrenheit / weather unit keys', () => {
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        distanceUnit: 'km',
        mapWeatherWindUnit: 'ms',
        mapWeatherPrecipUnit: 'in',
      }),
    );
    localStorage.setItem(USE_FAHRENHEIT_STORAGE_KEY, 'true');
    useDisplayUnitsStore.getState().hydrateDisplayUnits();
    const state = useDisplayUnitsStore.getState();
    expect(state.system).toBe('custom');
    expect(state.units).toEqual({
      distance: 'km',
      temperature: 'f',
      wind: 'ms',
      precip: 'in',
    });
  });

  it('Meshtastic sync no-ops when system is not auto', () => {
    useDisplayUnitsStore.getState().setSystem('metric');
    useDisplayUnitsStore.getState().applyMeshtasticDisplayUnits(MESHTASTIC_DISPLAY_UNITS_IMPERIAL);
    expect(useDisplayUnitsStore.getState().system).toBe('metric');
    expect(useDisplayUnitsStore.getState().units.temperature).toBe('c');
  });

  it('Meshtastic sync promotes to custom in auto when radio disagrees with region', () => {
    vi.stubGlobal('navigator', {
      language: 'de-DE',
      languages: ['de-DE'],
    });
    useDisplayUnitsStore.getState().hydrateDisplayUnits();
    expect(useDisplayUnitsStore.getState().units.temperature).toBe('c');
    useDisplayUnitsStore.getState().applyMeshtasticDisplayUnits(MESHTASTIC_DISPLAY_UNITS_IMPERIAL);
    const state = useDisplayUnitsStore.getState();
    expect(state.system).toBe('custom');
    expect(state.units.temperature).toBe('f');
    expect(state.units.wind).toBe('mph');
    expect(state.units.precip).toBe('in');
  });
});
