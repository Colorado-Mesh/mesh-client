import { describe, expect, it } from 'vitest';

import {
  DEFAULT_DISPLAY_UNITS_SETTING,
  IMPERIAL_UNITS,
  METRIC_UNITS,
  regionFromLocales,
  resolveDisplayUnits,
  unitsForRegion,
} from './displayUnits';

describe('unitsForRegion', () => {
  it.each([
    ['US', { distance: 'miles', temperature: 'f', wind: 'mph', precip: 'in' }],
    ['GB', { distance: 'miles', temperature: 'c', wind: 'mph', precip: 'mm' }],
    ['DE', { distance: 'km', temperature: 'c', wind: 'kmh', precip: 'mm' }],
    ['LR', { distance: 'miles', temperature: 'c', wind: 'kmh', precip: 'mm' }],
    ['MM', { distance: 'miles', temperature: 'c', wind: 'kmh', precip: 'mm' }],
    ['BS', { distance: 'km', temperature: 'f', wind: 'kmh', precip: 'mm' }],
    ['PR', { distance: 'km', temperature: 'f', wind: 'kmh', precip: 'mm' }],
  ] as const)('maps %s', (region, expected) => {
    expect(unitsForRegion(region)).toEqual(expected);
  });

  it('defaults unknown regions to metric', () => {
    expect(unitsForRegion(undefined)).toEqual(METRIC_UNITS);
    expect(unitsForRegion('JP')).toEqual(METRIC_UNITS);
  });
});

describe('regionFromLocales', () => {
  it('reads region from the first tag that has one', () => {
    expect(regionFromLocales(['de', 'en-US'])).toBe('US');
    expect(regionFromLocales(['fr-FR'])).toBe('FR');
  });

  it('falls back to Intl.DateTimeFormat when the tag list is empty', () => {
    const resolved = regionFromLocales([]);
    // Host locale may or may not expose a region; both outcomes are valid.
    if (resolved !== undefined) {
      expect(resolved).toMatch(/^[A-Z]{2}$/);
    }
  });
});

describe('resolveDisplayUnits', () => {
  it('uses CLDR region values for auto', () => {
    expect(resolveDisplayUnits(DEFAULT_DISPLAY_UNITS_SETTING, 'US')).toEqual(IMPERIAL_UNITS);
    expect(resolveDisplayUnits(DEFAULT_DISPLAY_UNITS_SETTING, 'DE')).toEqual(METRIC_UNITS);
  });

  it('forces metric and imperial systems', () => {
    expect(resolveDisplayUnits({ system: 'metric', ...IMPERIAL_UNITS }, 'US')).toEqual(
      METRIC_UNITS,
    );
    expect(resolveDisplayUnits({ system: 'imperial', ...METRIC_UNITS }, 'DE')).toEqual(
      IMPERIAL_UNITS,
    );
  });

  it('keeps custom field values', () => {
    expect(
      resolveDisplayUnits(
        { system: 'custom', distance: 'km', temperature: 'f', wind: 'kn', precip: 'in' },
        'DE',
      ),
    ).toEqual({ distance: 'km', temperature: 'f', wind: 'kn', precip: 'in' });
  });
});
