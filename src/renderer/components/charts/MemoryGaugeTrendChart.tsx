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

/** Line chart of store gauges that moved across the retained samples; hidden when nothing moves. */
export function MemoryGaugeTrendChart({ samples }: MemoryGaugeTrendChartProps) {
  const { t, i18n } = useTranslation();
  const use24Hour = useTimeFormatStore((s) => s.use24HourTime);
  const { theme, tooltip, tick } = useChartTheme();
  const series = useMemo(() => buildMemoryGaugeSeries(samples), [samples]);
  const numberFormat = useMemo(
    () => new Intl.NumberFormat(i18n.resolvedLanguage),
    [i18n.resolvedLanguage],
  );
  const data = useMemo(
    () =>
      series.rows.map((row) => {
        const entry: Record<string, number | string | null> = {
          label: formatDisplayTime(row.at, { use24Hour }),
        };
        row.values.forEach((value, index) => {
          entry[`s${index}`] = value;
        });
        return entry;
      }),
    [series, use24Hour],
  );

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
      <LineChart data={data} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke={theme.border} />
        <XAxis dataKey="label" tick={tick} minTickGap={24} interval="preserveStartEnd" />
        <YAxis tick={tick} width={44} allowDecimals={false} />
        <Tooltip
          {...tooltip}
          formatter={(value, name) => [numberFormat.format(Number(value)), name]}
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
