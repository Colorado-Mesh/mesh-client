import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Bar, BarChart, Tooltip, XAxis, YAxis } from 'recharts';

import type { SnrBar } from '@/renderer/lib/charts';
import { rankBySnr, truncateChartAxisLabel, useChartTheme } from '@/renderer/lib/charts';

import { ChartFrame } from './ChartFrame';

export interface NeighborSnrChartProps {
  bars: readonly SnrBar[];
}

/** Neighbors ranked by SNR (best at the top). */
export function NeighborSnrChart({ bars }: NeighborSnrChartProps) {
  const { t } = useTranslation();
  const { theme, tooltip, tick } = useChartTheme();
  const ranked = useMemo(() => rankBySnr(bars), [bars]);
  if (ranked.length === 0) return null;
  const height = Math.max(120, ranked.length * 32);

  return (
    <ChartFrame
      ariaLabel={t('charts.neighborSnrAria')}
      title={t('charts.neighborSnrTitle')}
      height={height}
      className="mt-1"
    >
      <BarChart data={ranked} layout="vertical" margin={{ top: 4, right: 12, left: 0, bottom: 0 }}>
        <XAxis type="number" tick={tick} />
        <YAxis
          type="category"
          dataKey="label"
          width={116}
          tick={tick}
          tickFormatter={(value: unknown) => truncateChartAxisLabel(value, 15)}
        />
        <Tooltip {...tooltip} formatter={(value) => [value as number, t('charts.snr')]} />
        <Bar dataKey="snr" fill={theme.success} radius={[0, 3, 3, 0]} />
      </BarChart>
    </ChartFrame>
  );
}
