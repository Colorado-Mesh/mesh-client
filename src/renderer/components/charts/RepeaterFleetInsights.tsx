import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { rankBySnr, SNR_HISTOGRAM_BUCKETS, useChartTheme } from '@/renderer/lib/charts';

import { HistogramChart } from './HistogramChart';
import { NeighborSnrChart } from './NeighborSnrChart';

export interface RepeaterFleetSample {
  label: string;
  snr: number | null;
}

/** Compact repeater/room fleet SNR: distribution plus a ranked bar list. */
export function RepeaterFleetInsights({ samples }: { samples: readonly RepeaterFleetSample[] }) {
  const { t } = useTranslation();
  const { theme } = useChartTheme();
  const snrValues = useMemo(
    () =>
      samples.flatMap((sample) =>
        sample.snr != null && Number.isFinite(sample.snr) ? [sample.snr] : [],
      ),
    [samples],
  );
  const bars = useMemo(
    () =>
      rankBySnr(
        samples.flatMap((sample) =>
          sample.snr != null && Number.isFinite(sample.snr)
            ? [{ label: sample.label, snr: sample.snr }]
            : [],
        ),
      ),
    [samples],
  );

  return (
    <div className="flex flex-col gap-2">
      <HistogramChart
        values={snrValues}
        buckets={SNR_HISTOGRAM_BUCKETS}
        ariaLabel={t('charts.neighborSnrAria')}
        xlabel={t('charts.snr')}
        title={t('charts.neighborSnrTitle')}
        valueName={t('charts.packetCount')}
        size="compact"
        color={theme.success}
      />
      <NeighborSnrChart bars={bars} />
    </div>
  );
}
