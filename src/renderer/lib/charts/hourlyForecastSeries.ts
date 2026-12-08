import type {
  WeatherHourlyPoint,
  WeatherPrecipUnit,
  WeatherTempUnit,
} from '@/shared/weather/types';
import { convertPrecip, convertTemp } from '@/shared/weather/units';

export interface HourlyForecastChartPoint {
  timeMs: number;
  temp: number | null;
  precip: number | null;
}

/** First `limit` hourly points, converted into the user's temperature and precip units. */
export function hourlyForecastSeries(
  hourly: readonly WeatherHourlyPoint[],
  tempUnit: WeatherTempUnit,
  precipUnit: WeatherPrecipUnit,
  limit = 24,
): HourlyForecastChartPoint[] {
  const cap = Math.max(0, limit);
  const out: HourlyForecastChartPoint[] = [];
  for (const point of hourly) {
    if (out.length >= cap) break;
    out.push({
      timeMs: point.timeMs,
      temp: convertTemp(point.temperatureC, tempUnit),
      precip: convertPrecip(point.precipitationMm, precipUnit),
    });
  }
  return out;
}
