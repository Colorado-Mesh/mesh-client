import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { CartesianGrid, Legend, Line, LineChart, Tooltip, XAxis, YAxis } from 'recharts';

import {
  buildRendererPerfSeries,
  type RendererPerfSeriesSample,
  useChartTheme,
} from '@/renderer/lib/charts';
import { formatDisplayTime } from '@/renderer/lib/formatDisplayTime';
import { useTimeFormatStore } from '@/renderer/stores/timeFormatStore';

import { ChartFrame } from './ChartFrame';

export interface RendererPerformanceTrendChartProps {
  samples: readonly RendererPerfSeriesSample[];
}

/** Renderer CPU, event-loop lag, and long-task time over the retained samples. */
export function RendererPerformanceTrendChart({ samples }: RendererPerformanceTrendChartProps) {
  const { t, i18n } = useTranslation();
  const use24Hour = useTimeFormatStore((s) => s.use24HourTime);
  const { theme, tooltip, tick } = useChartTheme();
  const rows = useMemo(() => buildRendererPerfSeries(samples), [samples]);
  const numberFormat = useMemo(
    () => new Intl.NumberFormat(i18n.resolvedLanguage),
    [i18n.resolvedLanguage],
  );
  const data = useMemo(
    () =>
      rows.map((row) => ({
        label: formatDisplayTime(row.at, { use24Hour }),
        cpuPercent: row.cpuPercent,
        eventLoopLagMs: row.eventLoopLagMs,
        longTaskMs: row.longTaskMs,
      })),
    [rows, use24Hour],
  );
  if (samples.length < 2) return null;
  const hasCpu = data.some((row) => row.cpuPercent != null);
  const hasLag = data.some((row) => row.eventLoopLagMs != null);
  const hasLongTask = data.some((row) => row.longTaskMs != null);
  if (!hasCpu && !hasLag && !hasLongTask) return null;

  return (
    <ChartFrame
      ariaLabel={t('charts.rendererPerfAria')}
      title={t('charts.rendererPerfTitle')}
      size="compact"
    >
      <LineChart data={data} margin={{ top: 4, right: 8, left: 4, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke={theme.border} />
        <XAxis dataKey="label" tick={tick} minTickGap={24} interval="preserveStartEnd" />
        <YAxis
          yAxisId="percent"
          tick={tick}
          width={44}
          domain={[0, 100]}
          tickFormatter={(value: number) => `${value}%`}
        />
        <YAxis
          yAxisId="ms"
          orientation="right"
          tick={tick}
          width={48}
          tickFormatter={(value: number) => numberFormat.format(value)}
        />
        <Tooltip
          {...tooltip}
          formatter={(value, name) => {
            const n = Number(value);
            const text = String(name).includes('%')
              ? `${numberFormat.format(n)}%`
              : `${numberFormat.format(n)} ms`;
            return [text, name];
          }}
        />
        <Legend wrapperStyle={{ fontSize: 11 }} />
        {hasCpu ? (
          <Line
            type="monotone"
            yAxisId="percent"
            dataKey="cpuPercent"
            name={t('charts.rendererPerfCpu')}
            stroke={theme.accent}
            dot={false}
            activeDot={false}
            connectNulls={false}
            isAnimationActive={false}
          />
        ) : null}
        {hasLag ? (
          <Line
            type="monotone"
            yAxisId="ms"
            dataKey="eventLoopLagMs"
            name={t('charts.rendererPerfLag')}
            stroke={theme.warning}
            dot={false}
            activeDot={false}
            connectNulls={false}
            isAnimationActive={false}
          />
        ) : null}
        {hasLongTask ? (
          <Line
            type="monotone"
            yAxisId="ms"
            dataKey="longTaskMs"
            name={t('charts.rendererPerfLongTask')}
            stroke={theme.danger}
            dot={false}
            activeDot={false}
            connectNulls={false}
            isAnimationActive={false}
          />
        ) : null}
      </LineChart>
    </ChartFrame>
  );
}
