// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  MESHTASTIC_DISPLAY_UNITS_IMPERIAL,
  useDisplayUnitsStore,
} from '@/renderer/stores/displayUnitsStore';

import {
  displayUnitsFromMeshtasticConfigSlice,
  syncAppUnitsFromMeshtasticDisplayUnits,
} from './meshtasticDisplayUnitsSync';

describe('meshtasticDisplayUnitsSync', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('navigator', {
      language: 'de-DE',
      languages: ['de-DE'],
    });
    useDisplayUnitsStore.setState({
      system: 'auto',
      units: { distance: 'km', temperature: 'c', wind: 'kmh', precip: 'mm' },
      explicit: { distance: 'km', temperature: 'c', wind: 'kmh', precip: 'mm' },
    });
  });

  it('reads units from a display config slice', () => {
    expect(displayUnitsFromMeshtasticConfigSlice(null)).toBeNull();
    expect(
      displayUnitsFromMeshtasticConfigSlice({ units: MESHTASTIC_DISPLAY_UNITS_IMPERIAL }),
    ).toBe(MESHTASTIC_DISPLAY_UNITS_IMPERIAL);
  });

  it('maps Imperial to °F, mph, and inches when auto and radio disagrees with region', () => {
    syncAppUnitsFromMeshtasticDisplayUnits(MESHTASTIC_DISPLAY_UNITS_IMPERIAL);
    const state = useDisplayUnitsStore.getState();
    expect(state.system).toBe('custom');
    expect(state.units.temperature).toBe('f');
    expect(state.units.wind).toBe('mph');
    expect(state.units.precip).toBe('in');
  });

  it('maps Metric with no-op when already matching region auto defaults', () => {
    syncAppUnitsFromMeshtasticDisplayUnits(0);
    const state = useDisplayUnitsStore.getState();
    expect(state.system).toBe('auto');
    expect(state.units.temperature).toBe('c');
    expect(state.units.wind).toBe('kmh');
    expect(state.units.precip).toBe('mm');
  });
});
