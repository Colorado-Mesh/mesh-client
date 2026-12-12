import { create } from 'zustand';

import {
  APP_SETTINGS_STORAGE_KEY,
  getDisplayUnitsSetting,
  mergeAppSetting,
} from '@/renderer/lib/appSettingsStorage';
import {
  type DisplayUnits,
  displayUnitsEqual,
  type DisplayUnitSystem,
  type DistanceUnit,
  type PrecipUnit,
  regionFromLocales,
  resolveDisplayUnits,
  serializeDisplayUnitsSetting,
  type TemperatureUnit,
  type WindUnit,
} from '@/renderer/lib/displayUnits';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';

/** Meshtastic `Config.DisplayConfig.DisplayUnits.IMPERIAL`. */
export const MESHTASTIC_DISPLAY_UNITS_IMPERIAL = 1;

/** Legacy key historically used by App / Telemetry for °F preference (migration only). */
export const USE_FAHRENHEIT_STORAGE_KEY = 'mesh-client:useFahrenheit';

export interface DisplayUnitsState {
  system: DisplayUnitSystem;
  /** Resolved values used by the UI. */
  units: DisplayUnits;
  /** Values kept for `custom` mode (also last default when switching). */
  explicit: DisplayUnits;

  setSystem: (system: DisplayUnitSystem) => void;
  setDistance: (distance: DistanceUnit) => void;
  setTemperature: (temperature: TemperatureUnit) => void;
  setWind: (wind: WindUnit) => void;
  setPrecip: (precip: PrecipUnit) => void;
  resetToSystem: () => void;

  /** Apply device display units without breaking explicit user choices. */
  applyMeshtasticDisplayUnits: (units: number) => void;
  /** Re-read localStorage after durable hydration or an appSettings event. */
  hydrateDisplayUnits: () => void;
}

function readStateFromStorage(): {
  system: DisplayUnitSystem;
  units: DisplayUnits;
  explicit: DisplayUnits;
} {
  const setting = getDisplayUnitsSetting();
  const region = regionFromLocales();
  const units = resolveDisplayUnits(setting, region);
  const explicit: DisplayUnits = {
    distance: setting.distance,
    temperature: setting.temperature,
    wind: setting.wind,
    precip: setting.precip,
  };
  return { system: setting.system, units, explicit };
}

function persistSetting(system: DisplayUnitSystem, explicit: DisplayUnits, context: string): void {
  const next = { system, ...explicit };
  mergeAppSetting('displayUnits', next, context);
  if (typeof window === 'undefined' || !window.electronAPI?.appSettings?.set) return;
  void window.electronAPI.appSettings
    .set('displayUnits', serializeDisplayUnitsSetting(next))
    .catch((e: unknown) => {
      console.warn(
        'mcL1612 [displayUnitsStore] persist displayUnits failed ' + errLikeToLogString(e),
      );
    });
}

function applyCustomField(
  set: (partial: Partial<DisplayUnitsState>) => void,
  get: () => DisplayUnitsState,
  patch: Partial<DisplayUnits>,
  context: string,
): void {
  const explicit = { ...get().explicit, ...patch };
  const system: DisplayUnitSystem = 'custom';
  const units = resolveDisplayUnits({ system, ...explicit }, regionFromLocales());
  persistSetting(system, explicit, context);
  set({ system, explicit, units });
}

const initial =
  typeof window !== 'undefined'
    ? readStateFromStorage()
    : {
        system: 'auto' as const,
        units: resolveDisplayUnits(
          { system: 'auto', distance: 'km', temperature: 'c', wind: 'kmh', precip: 'mm' },
          undefined,
        ),
        explicit: {
          distance: 'km' as const,
          temperature: 'c' as const,
          wind: 'kmh' as const,
          precip: 'mm' as const,
        },
      };

export const useDisplayUnitsStore = create<DisplayUnitsState>((set, get) => ({
  system: initial.system,
  units: initial.units,
  explicit: initial.explicit,

  setSystem(system) {
    const region = regionFromLocales();
    const units =
      system === 'custom'
        ? resolveDisplayUnits({ system, ...get().explicit }, region)
        : resolveDisplayUnits(
            {
              system,
              ...get().explicit,
            },
            region,
          );
    const explicit =
      system === 'custom' ? get().explicit : system === 'auto' ? { ...units } : { ...units };
    persistSetting(system, explicit, 'displayUnitsStore setSystem');
    set({ system, explicit, units });
  },

  setDistance(distance) {
    applyCustomField(set, get, { distance }, 'displayUnitsStore setDistance');
  },

  setTemperature(temperature) {
    applyCustomField(set, get, { temperature }, 'displayUnitsStore setTemperature');
  },

  setWind(wind) {
    applyCustomField(set, get, { wind }, 'displayUnitsStore setWind');
  },

  setPrecip(precip) {
    applyCustomField(set, get, { precip }, 'displayUnitsStore setPrecip');
  },

  resetToSystem() {
    get().setSystem('auto');
  },

  applyMeshtasticDisplayUnits(units) {
    const state = get();
    if (state.system !== 'auto') return;

    const imperial = units === MESHTASTIC_DISPLAY_UNITS_IMPERIAL;
    const radioUnits: DisplayUnits = {
      distance: state.units.distance,
      temperature: imperial ? 'f' : 'c',
      wind: imperial ? 'mph' : 'kmh',
      precip: imperial ? 'in' : 'mm',
    };
    const regionUnits = resolveDisplayUnits(
      { system: 'auto', ...state.explicit },
      regionFromLocales(),
    );
    const radioComparable: DisplayUnits = {
      distance: regionUnits.distance,
      temperature: radioUnits.temperature,
      wind: radioUnits.wind,
      precip: radioUnits.precip,
    };
    if (
      radioComparable.temperature === regionUnits.temperature &&
      radioComparable.wind === regionUnits.wind &&
      radioComparable.precip === regionUnits.precip
    ) {
      return;
    }

    const explicit: DisplayUnits = {
      distance: regionUnits.distance,
      temperature: radioUnits.temperature,
      wind: radioUnits.wind,
      precip: radioUnits.precip,
    };
    persistSetting('custom', explicit, 'displayUnitsStore applyMeshtasticDisplayUnits');
    set({
      system: 'custom',
      explicit,
      units: resolveDisplayUnits({ system: 'custom', ...explicit }, regionFromLocales()),
    });
  },

  hydrateDisplayUnits() {
    const next = readStateFromStorage();
    const current = get();
    if (
      current.system === next.system &&
      displayUnitsEqual(current.units, next.units) &&
      displayUnitsEqual(current.explicit, next.explicit)
    ) {
      return;
    }
    set(next);
  },
}));

/** Refresh after durable preference hydration. */
export function hydrateDisplayUnits(): void {
  useDisplayUnitsStore.getState().hydrateDisplayUnits();
}

/** Internet weather display unit derived from the app temperature preference. */
export function weatherTempUnitFromStore(temperature: TemperatureUnit): 'c' | 'f' {
  return temperature;
}

function onAppSettingsChanged(): void {
  useDisplayUnitsStore.getState().hydrateDisplayUnits();
}

function onStorage(event: StorageEvent): void {
  if (event.key !== null && event.key !== APP_SETTINGS_STORAGE_KEY) return;
  useDisplayUnitsStore.getState().hydrateDisplayUnits();
}

if (typeof window !== 'undefined') {
  window.addEventListener('mesh-client:appSettings', onAppSettingsChanged);
  window.addEventListener('storage', onStorage);
}
