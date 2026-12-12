import { regionFromLocales } from '@/shared/localeRegion';

export type DisplayUnitSystem = 'auto' | 'metric' | 'imperial' | 'custom';
export type DistanceUnit = 'miles' | 'km';
export type TemperatureUnit = 'c' | 'f';
export type WindUnit = 'kmh' | 'mph' | 'ms' | 'kn';
export type PrecipUnit = 'mm' | 'in';

export interface DisplayUnits {
  distance: DistanceUnit;
  temperature: TemperatureUnit;
  wind: WindUnit;
  precip: PrecipUnit;
}

export interface DisplayUnitsSetting extends DisplayUnits {
  system: DisplayUnitSystem;
}

export const METRIC_UNITS: DisplayUnits = {
  distance: 'km',
  temperature: 'c',
  wind: 'kmh',
  precip: 'mm',
};

export const IMPERIAL_UNITS: DisplayUnits = {
  distance: 'miles',
  temperature: 'f',
  wind: 'mph',
  precip: 'in',
};

/** Default persisted blob before locale resolution (auto + metric placeholders). */
export const DEFAULT_DISPLAY_UNITS_SETTING: DisplayUnitsSetting = {
  system: 'auto',
  ...METRIC_UNITS,
};

/** CLDR measurementSystem US/UK regions that use miles for distance. */
const MILES_REGIONS = new Set(['US', 'LR', 'MM', 'GB']);

/**
 * CLDR temperature-category US regions (plus US territories commonly using °F).
 * LR/MM stay metric for temperature despite miles distance.
 */
const FAHRENHEIT_REGIONS = new Set([
  'US',
  'PR',
  'GU',
  'VI',
  'AS',
  'MP',
  'BS',
  'BZ',
  'KY',
  'PW',
  'FM',
  'MH',
]);

const MPH_REGIONS = new Set(['US', 'GB']);
const INCH_REGIONS = new Set(['US']);

export function unitsForRegion(region: string | undefined): DisplayUnits {
  const r = (region ?? '').toUpperCase();
  return {
    distance: MILES_REGIONS.has(r) ? 'miles' : 'km',
    temperature: FAHRENHEIT_REGIONS.has(r) ? 'f' : 'c',
    wind: MPH_REGIONS.has(r) ? 'mph' : 'kmh',
    precip: INCH_REGIONS.has(r) ? 'in' : 'mm',
  };
}

export { regionFromLocales };

export function isDistanceUnit(value: unknown): value is DistanceUnit {
  return value === 'miles' || value === 'km';
}

function isTemperatureUnit(value: unknown): value is TemperatureUnit {
  return value === 'c' || value === 'f';
}

export function isWindUnit(value: unknown): value is WindUnit {
  return value === 'kmh' || value === 'mph' || value === 'ms' || value === 'kn';
}

export function isPrecipUnit(value: unknown): value is PrecipUnit {
  return value === 'mm' || value === 'in';
}

function isDisplayUnitSystem(value: unknown): value is DisplayUnitSystem {
  return value === 'auto' || value === 'metric' || value === 'imperial' || value === 'custom';
}

export function parseDisplayUnitsSetting(value: unknown): DisplayUnitsSetting | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (!isDisplayUnitSystem(record.system)) return null;
  if (
    !isDistanceUnit(record.distance) ||
    !isTemperatureUnit(record.temperature) ||
    !isWindUnit(record.wind) ||
    !isPrecipUnit(record.precip)
  ) {
    return null;
  }
  return {
    system: record.system,
    distance: record.distance,
    temperature: record.temperature,
    wind: record.wind,
    precip: record.precip,
  };
}

export function resolveDisplayUnits(setting: DisplayUnitsSetting, region?: string): DisplayUnits {
  if (setting.system === 'metric') return { ...METRIC_UNITS };
  if (setting.system === 'imperial') return { ...IMPERIAL_UNITS };
  if (setting.system === 'custom') {
    const fallback = unitsForRegion(region);
    return {
      distance: isDistanceUnit(setting.distance) ? setting.distance : fallback.distance,
      temperature: isTemperatureUnit(setting.temperature)
        ? setting.temperature
        : fallback.temperature,
      wind: isWindUnit(setting.wind) ? setting.wind : fallback.wind,
      precip: isPrecipUnit(setting.precip) ? setting.precip : fallback.precip,
    };
  }
  return unitsForRegion(region);
}

export function displayUnitsEqual(a: DisplayUnits, b: DisplayUnits): boolean {
  return (
    a.distance === b.distance &&
    a.temperature === b.temperature &&
    a.wind === b.wind &&
    a.precip === b.precip
  );
}

export function serializeDisplayUnitsSetting(setting: DisplayUnitsSetting): string {
  return JSON.stringify({
    system: setting.system,
    distance: setting.distance,
    temperature: setting.temperature,
    wind: setting.wind,
    precip: setting.precip,
  });
}
