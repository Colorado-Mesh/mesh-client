import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Pie, PieChart, Tooltip } from 'recharts';

import { HOP_HISTOGRAM_BUCKETS, useChartTheme } from '@/renderer/lib/charts';

import { PersistedCollapsible } from '../ui/PersistedCollapsible';
import { ChartFrame } from './ChartFrame';
import { ChartPieLegend } from './ChartPieLegend';
import { HistogramChart } from './HistogramChart';

export interface PeerHopsInsightsProps {
  hops: number[];
  /** Active path medium labels (RF / TCP / …) for a breakdown pie. */
  mediums?: readonly string[];
}

/** Hop-count histogram (+ optional path-medium pie) for peer/Nomad list insights. */
export function PeerHopsInsights({ hops, mediums = [] }: PeerHopsInsightsProps) {
  const { t } = useTranslation();
  const { theme, tooltip } = useChartTheme();
  const series = useMemo(
    () => [theme.accent, theme.success, theme.warning, theme.indigo, theme.muted],
    [theme],
  );

  const mediumData = useMemo(() => {
    const counts = new Map<string, number>();
    for (const label of mediums) {
      const key = label.trim();
      if (!key) continue;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([name, value], i) => ({ name, value, fill: series[i % series.length] }))
      .sort((a, b) => b.value - a.value);
  }, [mediums, series]);

  const mediumTotal = mediumData.reduce((sum, row) => sum + row.value, 0);

  return (
    <div className="flex flex-col gap-2">
      <PersistedCollapsible sectionId="peers.hops" title={t('charts.peerHopsTitle')}>
        <HistogramChart
          values={hops}
          buckets={HOP_HISTOGRAM_BUCKETS}
          ariaLabel={t('charts.peerHopsAria')}
          xlabel={t('connectionPanel.reticulumPeers.hops')}
          valueName={t('charts.peerCount')}
          size="compact"
          color={theme.warning}
        />
      </PersistedCollapsible>
      {mediumData.length > 0 ? (
        <PersistedCollapsible
          sectionId="peers.pathMedium"
          title={t('charts.peerPathMediumTitle')}
          summary={mediumData[0] ? `${mediumData[0].name}: ${mediumData[0].value}` : undefined}
        >
          <ChartFrame
            ariaLabel={t('charts.peerPathMediumAria')}
            size="compact"
            empty={mediumTotal === 0}
          >
            <PieChart>
              <Pie
                data={mediumData}
                dataKey="value"
                nameKey="name"
                cx="50%"
                cy="50%"
                innerRadius={28}
                outerRadius={48}
                paddingAngle={2}
                strokeWidth={0}
              />
              <Tooltip {...tooltip} />
            </PieChart>
          </ChartFrame>
          {mediumTotal > 0 ? (
            <ChartPieLegend items={mediumData} ariaLabel={t('charts.pieLegendAria')} />
          ) : null}
        </PersistedCollapsible>
      ) : null}
    </div>
  );
}
