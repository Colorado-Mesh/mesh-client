import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Bar, BarChart, CartesianGrid, Tooltip, XAxis, YAxis } from 'recharts';

import { buildHistogram, type HistogramBucketDef, useChartTheme } from '@/renderer/lib/charts';

import { ChartFrame, type ChartFrameSize } from './ChartFrame';

export interface HistogramChartProps {
  values: number[];
  buckets: HistogramBucketDef[];
  ariaLabel: string;
  xlabel: string;
  /** Tooltip series name (defaults to `charts.nodeCount` for node/fleet histograms). */
  valueName?: string;
  color?: string;
  size?: ChartFrameSize;
  emptyMessage?: string;
  title?: string;
  className?: string;
}

/** Compact or default bar histogram from numeric values + bucket defs. */
export function HistogramChart({
  values,
  buckets,
  ariaLabel,
  xlabel,
  valueName,
  color,
  size = 'default',
  emptyMessage,
  title,
  className,
}: HistogramChartProps) {
  const { t } = useTranslation();
  const { theme, tooltip, tick } = useChartTheme();
  const data = useMemo(() => buildHistogram(values, buckets), [values, buckets]);
  const empty = values.length === 0 || data.every((d) => d.count === 0);
  const seriesName = valueName ?? t('charts.nodeCount');

  return (
    <ChartFrame
      ariaLabel={ariaLabel}
      size={size}
      empty={empty}
      emptyMessage={emptyMessage}
      title={title}
      className={className}
    >
      <BarChart data={data} margin={{ top: 4, right: 16, left: 0, bottom: 20 }}>
        <CartesianGrid strokeDasharray="3 3" stroke={theme.border} />
        <XAxis
          dataKey="label"
          tick={tick}
          label={{
            value: xlabel,
            position: 'insideBottom',
            offset: -12,
            fill: theme.muted,
            fontSize: 11,
          }}
        />
        <YAxis tick={tick} allowDecimals={false} width={32} />
        <Tooltip {...tooltip} formatter={(value) => [value as number, seriesName]} />
        <Bar dataKey="count" fill={color ?? theme.accent} radius={[3, 3, 0, 0]} />
      </BarChart>
    </ChartFrame>
  );
}
