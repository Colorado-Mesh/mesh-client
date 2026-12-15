import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { CartesianGrid, Legend, Line, LineChart, Tooltip, XAxis, YAxis } from 'recharts';

import {
  buildMemoryGaugeSeries,
  type MemoryGaugeSeriesSample,
  useChartTheme,
} from '@/renderer/lib/charts';
import { formatDisplayTime } from '@/renderer/lib/formatDisplayTime';
import { useTimeFormatStore } from '@/renderer/stores/timeFormatStore';

import { ChartFrame } from './ChartFrame';

export interface MemoryGaugeTrendChartProps {
  samples: readonly MemoryGaugeSeriesSample[];
}

/** Line chart of store gauges as % change from first sample; hidden when nothing to plot. */
export function MemoryGaugeTrendChart({ samples }: MemoryGaugeTrendChartProps) {
  const { t, i18n } = useTranslation();
  const use24Hour = useTimeFormatStore((s) => s.use24HourTime);
  const { theme, tooltip, tick } = useChartTheme();
  const series = useMemo(() => buildMemoryGaugeSeries(samples), [samples]);
  const numberFormat = useMemo(
    () => new Intl.NumberFormat(i18n.resolvedLanguage),
    [i18n.resolvedLanguage],
  );
  const compactNumber = useMemo(
    () =>
      new Intl.NumberFormat(i18n.resolvedLanguage, {
        notation: 'compact',
        maximumFractionDigits: 1,
      }),
    [i18n.resolvedLanguage],
  );
  const data = useMemo(() => {
    const baselines = series.keys.map((_, index) => {
      for (const row of series.rows) {
        const value = row.values[index];
        if (value != null) return value;
      }
      return null;
    });
    return series.rows.map((row) => {
      const entry: Record<string, number | string | null> = {
        label: formatDisplayTime(row.at, { use24Hour }),
      };
      row.values.forEach((value, index) => {
        const baseline = baselines[index];
        const pct =
          value != null && baseline != null && baseline > 0
            ? ((value - baseline) / baseline) * 100
            : null;
        entry[`s${index}`] = pct;
        entry[`r${index}`] = value;
      });
      return entry;
    });
  }, [series, use24Hour]);

  if (series.keys.length === 0) return null;

  const palette = [
    theme.accent,
    theme.success,
    theme.indigo,
    theme.warning,
    theme.danger,
    theme.ink,
  ];

  return (
    <ChartFrame
      ariaLabel={t('charts.memoryGaugesAria')}
      title={t('charts.memoryGaugesTitle')}
      size="compact"
    >
      <LineChart data={data} margin={{ top: 4, right: 8, left: 4, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke={theme.border} />
        <XAxis dataKey="label" tick={tick} minTickGap={24} interval="preserveStartEnd" />
        <YAxis
          tick={tick}
          width={56}
          tickFormatter={(value: number) => `${compactNumber.format(value)}%`}
        />
        <Tooltip
          {...tooltip}
          formatter={(value, name, item, _index, payload) => {
            const pct = Number(value);
            const rawKey = String(item.dataKey ?? '').replace(/^s/, 'r');
            const rawValue = (payload as unknown as Record<string, unknown> | undefined)?.[rawKey];
            const rawText =
              typeof rawValue === 'number'
                ? numberFormat.format(rawValue)
                : numberFormat.format(pct);
            const pctText = `${pct > 0 ? '+' : ''}${compactNumber.format(pct)}%`;
            return [`${rawText} (${pctText})`, name];
          }}
        />
        <Legend wrapperStyle={{ fontSize: 11 }} />
        {series.keys.map((key, index) => (
          <Line
            key={key}
            type="monotone"
            dataKey={`s${index}`}
            name={key}
            stroke={palette[index] ?? theme.accent}
            dot={false}
            activeDot={false}
            connectNulls={false}
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    </ChartFrame>
  );
}
