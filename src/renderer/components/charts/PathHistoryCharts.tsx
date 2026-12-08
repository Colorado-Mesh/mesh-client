import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { pathLatencyBars, pathReliabilityBars } from '@/renderer/lib/charts';
import type { PathRecord } from '@/renderer/lib/pathHistoryTypes';

import { ValueBarChart } from './ValueBarChart';

export interface PathHistoryChartsProps {
  records: readonly PathRecord[];
}

/**
 * Per-path reliability and trip time from the MeshCore path-history store.
 * Callers pass records only when that store applies.
 */
export function PathHistoryCharts({ records }: PathHistoryChartsProps) {
  const { t } = useTranslation();
  const reliability = useMemo(() => pathReliabilityBars(records), [records]);
  const latency = useMemo(() => pathLatencyBars(records), [records]);
  if (reliability.length === 0 && latency.length === 0) return null;

  return (
    <div className="mt-2 flex flex-col gap-2">
      {reliability.length > 0 ? (
        <ValueBarChart
          rows={reliability}
          ariaLabel={t('charts.pathReliabilityAria')}
          title={t('charts.pathReliabilityTitle')}
          valueName={t('charts.pathReliabilityTitle')}
          formatValue={(value) => `${value}%`}
        />
      ) : null}
      {latency.length > 0 ? (
        <ValueBarChart
          rows={latency}
          ariaLabel={t('charts.pathLatencyAria')}
          title={t('charts.pathLatencyTitle')}
          valueName={t('charts.pathLatencyTitle')}
          formatValue={(value) => t('connectionPanel.linkQualityMs', { ms: Math.round(value) })}
        />
      ) : null}
    </div>
  );
}
