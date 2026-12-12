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
      radioSyncedCustom: false,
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

  it('per-field override seeds from displayed units, not stale explicit', () => {
    // Simulate Auto saved under de-DE (metric explicit) then restart under en-US.
    localStorage.setItem(
      APP_SETTINGS_STORAGE_KEY,
      JSON.stringify({
        displayUnits: {
          system: 'auto',
          distance: 'km',
          temperature: 'c',
          wind: 'kmh',
          precip: 'mm',
        },
      }),
    );
    vi.stubGlobal('navigator', {
      language: 'en-US',
      languages: ['en-US'],
    });
    useDisplayUnitsStore.getState().hydrateDisplayUnits();
    const before = useDisplayUnitsStore.getState();
    expect(before.units).toEqual({
      distance: 'miles',
      temperature: 'f',
      wind: 'mph',
      precip: 'in',
    });
    // Hydration should align explicit with displayed units for non-custom.
    expect(before.explicit).toEqual(before.units);

    useDisplayUnitsStore.getState().setTemperature('c');
    const after = useDisplayUnitsStore.getState();
    expect(after.system).toBe('custom');
    expect(after.units).toEqual({
      distance: 'miles',
      temperature: 'c',
      wind: 'mph',
      precip: 'in',
    });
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
    expect(state.radioSyncedCustom).toBe(true);
    expect(state.units.temperature).toBe('f');
    expect(state.units.wind).toBe('mph');
    expect(state.units.precip).toBe('in');
  });

  it('Meshtastic sync continues after radio-derived promotion until the user overrides', () => {
    vi.stubGlobal('navigator', {
      language: 'de-DE',
      languages: ['de-DE'],
    });
    useDisplayUnitsStore.getState().hydrateDisplayUnits();
    useDisplayUnitsStore.getState().applyMeshtasticDisplayUnits(MESHTASTIC_DISPLAY_UNITS_IMPERIAL);
    expect(useDisplayUnitsStore.getState().units.temperature).toBe('f');

    // Metric = 0 (not IMPERIAL)
    useDisplayUnitsStore.getState().applyMeshtasticDisplayUnits(0);
    expect(useDisplayUnitsStore.getState().system).toBe('custom');
    expect(useDisplayUnitsStore.getState().radioSyncedCustom).toBe(true);
    expect(useDisplayUnitsStore.getState().units.temperature).toBe('c');
    expect(useDisplayUnitsStore.getState().units.wind).toBe('kmh');
    expect(useDisplayUnitsStore.getState().units.precip).toBe('mm');

    // User override stops further radio sync.
    useDisplayUnitsStore.getState().setTemperature('f');
    expect(useDisplayUnitsStore.getState().radioSyncedCustom).toBe(false);
    useDisplayUnitsStore.getState().applyMeshtasticDisplayUnits(0);
    expect(useDisplayUnitsStore.getState().units.temperature).toBe('f');
  });
});
