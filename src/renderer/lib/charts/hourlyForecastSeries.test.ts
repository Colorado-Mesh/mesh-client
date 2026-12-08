import { describe, expect, it } from 'vitest';

import type { WeatherHourlyPoint } from '@/shared/weather/types';

import { hourlyForecastSeries } from './hourlyForecastSeries';

function hour(
  partial: Partial<WeatherHourlyPoint> & Pick<WeatherHourlyPoint, 'timeMs'>,
): WeatherHourlyPoint {
  return {
    temperatureC: null,
    apparentTemperatureC: null,
    precipitationMm: null,
    precipitationProbabilityPct: null,
    weatherCode: null,
    windSpeedMs: null,
    windDirectionDeg: null,
    windGustMs: null,
    ...partial,
  };
}

describe('hourlyForecastSeries', () => {
  it('converts temperature and precip and keeps the first 24 hours', () => {
    const hourly = [
      hour({ timeMs: 1, temperatureC: 0, precipitationMm: 25.4 }),
      hour({ timeMs: 2, temperatureC: 10, precipitationMm: 0 }),
    ];
    expect(hourlyForecastSeries(hourly, 'f', 'in')).toEqual([
      { timeMs: 1, temp: 32, precip: 1 },
      { timeMs: 2, temp: 50, precip: 0 },
    ]);
  });

  it('stops at the limit and preserves null readings', () => {
    const hourly = [hour({ timeMs: 1 }), hour({ timeMs: 2, temperatureC: 5 }), hour({ timeMs: 3 })];
    expect(hourlyForecastSeries(hourly, 'c', 'mm', 2)).toEqual([
      { timeMs: 1, temp: null, precip: null },
      { timeMs: 2, temp: 5, precip: null },
    ]);
  });
});
