import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Bar, BarChart, CartesianGrid, Tooltip, XAxis, YAxis } from 'recharts';

import { useChartTheme } from '@/renderer/lib/charts';

import { ChartFrame } from './ChartFrame';

export interface TraceSnrPoint {
  label: string;
  snr: number;
}

export interface TraceSnrChartProps {
  points: readonly TraceSnrPoint[];
}

/** Hop index (or hop name) → SNR for one MeshCore trace. */
export function TraceSnrChart({ points }: TraceSnrChartProps) {
  const { t } = useTranslation();
  const { theme, tooltip, tick } = useChartTheme();
  const data = useMemo(() => points.filter((point) => Number.isFinite(point.snr)), [points]);
  if (data.length === 0) return null;

  return (
    <ChartFrame
      ariaLabel={t('charts.traceSnrAria')}
      title={t('charts.traceSnrTitle')}
      size="compact"
      className="mt-1"
    >
      <BarChart data={data} margin={{ top: 4, right: 8, left: 0, bottom: 4 }}>
        <CartesianGrid strokeDasharray="3 3" stroke={theme.border} />
        <XAxis dataKey="label" tick={tick} interval={0} minTickGap={8} />
        <YAxis tick={tick} width={32} />
        <Tooltip {...tooltip} formatter={(value) => [value as number, t('charts.snr')]} />
        <Bar dataKey="snr" fill={theme.success} radius={[3, 3, 0, 0]} />
      </BarChart>
    </ChartFrame>
  );
}
