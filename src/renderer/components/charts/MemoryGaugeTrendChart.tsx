import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { CartesianGrid, Legend, Line, LineChart, Tooltip, XAxis, YAxis } from 'recharts';

import {
  buildMemoryGaugeSeries,
  buildMemoryGaugeTrendRows,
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
  const trend = useMemo(() => buildMemoryGaugeTrendRows(series), [series]);
  const data = useMemo(
    () =>
      trend.rows.map((row) => {
        const entry: Record<string, number | string | null> = {
          label: formatDisplayTime(row.at, { use24Hour }),
        };
        row.values.forEach((value, index) => {
          entry[`s${index}`] = value;
          entry[`r${index}`] = row.rawValues[index];
          entry[`m${index}`] = trend.modes[index] ?? 'percent';
        });
        return entry;
      }),
    [trend, use24Hour],
  );
  const hasAbsoluteSeries = trend.modes.includes('absolute');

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
          yAxisId="percent"
          tick={tick}
          width={56}
          tickFormatter={(value: number) => `${compactNumber.format(value)}%`}
        />
        {hasAbsoluteSeries ? (
          <YAxis
            yAxisId="absolute"
            orientation="right"
            tick={tick}
            width={56}
            tickFormatter={(value: number) => compactNumber.format(value)}
          />
        ) : null}
        <Tooltip
          {...tooltip}
          formatter={(value, name, item) => {
            const dataKey = String(item?.dataKey ?? '');
            const index = Number(dataKey.replace(/^s/, ''));
            const row = item?.payload as Record<string, unknown> | undefined;
            const rawValue = row?.[`r${index}`];
            if (row?.[`m${index}`] === 'absolute') {
              const absoluteValue = typeof rawValue === 'number' ? rawValue : Number(value);
              return [numberFormat.format(absoluteValue), name];
            }
            const pct = Number(value);
            const rawText =
              typeof rawValue === 'number'
                ? numberFormat.format(rawValue)
                : numberFormat.format(pct);
            const pctText = `${pct > 0 ? '+' : ''}${compactNumber.format(pct)}%`;
            return [`${rawText} (${pctText})`, name];
          }}
        />
        <Legend wrapperStyle={{ fontSize: 11 }} />
        {series.keys.map((key, index) => {
          const absolute = trend.modes[index] === 'absolute';
          return (
            <Line
              key={key}
              type="monotone"
              yAxisId={absolute ? 'absolute' : 'percent'}
              dataKey={`s${index}`}
              name={absolute ? t('charts.memoryGaugeAbsolute', { name: key }) : key}
              stroke={palette[index % palette.length]}
              strokeDasharray={index >= palette.length ? '4 2' : undefined}
              dot={false}
              activeDot={false}
              connectNulls={false}
              isAnimationActive={false}
            />
          );
        })}
      </LineChart>
    </ChartFrame>
  );
}
