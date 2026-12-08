import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { siteRangeBars, type SiteRangeInput, useChartTheme } from '@/renderer/lib/charts';

import { ValueBarChart } from './ValueBarChart';

export interface SiteRangeChartProps {
  sites: readonly SiteRangeInput[];
}

/** Estimated max range for each planned site. */
export function SiteRangeChart({ sites }: SiteRangeChartProps) {
  const { t } = useTranslation();
  const { theme } = useChartTheme();
  const rows = useMemo(
    () => siteRangeBars(sites).map((row) => ({ label: row.label, value: row.rangeKm })),
    [sites],
  );

  return (
    <ValueBarChart
      rows={rows}
      ariaLabel={t('charts.siteRangeAria')}
      title={t('charts.siteRangeTitle')}
      valueName={t('charts.siteRangeTitle')}
      color={theme.accent}
      className="mt-2"
      formatValue={(value) => t('sitePlanner.siteRange', { km: value.toFixed(1) })}
    />
  );
}
