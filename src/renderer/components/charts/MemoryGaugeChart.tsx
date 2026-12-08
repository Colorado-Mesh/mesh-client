import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { memoryGaugeBars, type MemoryGaugeInput, useChartTheme } from '@/renderer/lib/charts';

import { ValueBarChart } from './ValueBarChart';

export interface MemoryGaugeChartProps {
  rows: readonly MemoryGaugeInput[];
}

/** Store collection counts beside the support-panel memory sparkline. */
export function MemoryGaugeChart({ rows }: MemoryGaugeChartProps) {
  const { t } = useTranslation();
  const { theme } = useChartTheme();
  const bars = useMemo(
    () => memoryGaugeBars(rows).map((row) => ({ label: row.label, value: row.value })),
    [rows],
  );

  return (
    <ValueBarChart
      rows={bars}
      ariaLabel={t('charts.memoryGaugesAria')}
      title={t('charts.memoryGaugesTitle')}
      valueName={t('charts.memoryGaugesTitle')}
      color={theme.indigo}
    />
  );
}
