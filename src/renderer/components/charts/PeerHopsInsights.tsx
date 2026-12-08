import { useTranslation } from 'react-i18next';

import { HOP_HISTOGRAM_BUCKETS, useChartTheme } from '@/renderer/lib/charts';

import { PersistedCollapsible } from '../ui/PersistedCollapsible';
import { HistogramChart } from './HistogramChart';

export interface PeerHopsInsightsProps {
  hops: number[];
}

/** Hop-count histogram for the Reticulum peer list insights rail. */
export function PeerHopsInsights({ hops }: PeerHopsInsightsProps) {
  const { t } = useTranslation();
  const { theme } = useChartTheme();

  return (
    <PersistedCollapsible sectionId="peers.hops" title={t('charts.peerHopsTitle')}>
      <HistogramChart
        values={hops}
        buckets={HOP_HISTOGRAM_BUCKETS}
        ariaLabel={t('charts.peerHopsAria')}
        xlabel={t('connectionPanel.reticulumPeers.hops')}
        size="compact"
        color={theme.warning}
      />
    </PersistedCollapsible>
  );
}
