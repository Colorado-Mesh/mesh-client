import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import { DIAGNOSTICS_RF_DOCS_URL } from '../../shared/docsSite';
import { useRfNoiseFloorHistory } from '../hooks/useRfNoiseFloorHistory';
import {
  HOP_HISTOGRAM_BUCKETS,
  RSSI_HISTOGRAM_BUCKETS,
  SNR_HISTOGRAM_BUCKETS,
  useChartTheme,
} from '../lib/charts';
import {
  collectEstimatedNoiseFloors,
  ESTIMATED_NOISE_FLOOR_BUCKETS,
  medianOf,
  NOISE_FLOOR_MIN_ESTIMATE_SAMPLES,
  readLocalNoiseFloorForProtocol,
} from '../lib/rfNoiseFloor';
import type { MeshNode, MeshProtocol } from '../lib/types';
import { HistogramChart } from './charts/HistogramChart';
import { RFNoiseFloorCard } from './RFNoiseFloorCard';
import { DocsSiteLink } from './ui/DocsSiteLink';
import { PersistedCollapsible } from './ui/PersistedCollapsible';

export interface RFHistogramsPanelProps {
  nodes: Map<number, MeshNode>;
  /** Self node id for the active protocol (App.tsx already computes it). */
  myNodeId: number | null | undefined;
  protocol?: MeshProtocol;
}

export default function RFHistogramsPanel({ nodes, myNodeId, protocol }: RFHistogramsPanelProps) {
  const { t } = useTranslation();
  const { theme } = useChartTheme();

  const selfNode = myNodeId != null ? nodes.get(myNodeId) : undefined;
  const localReading = readLocalNoiseFloorForProtocol(selfNode, protocol);
  useRfNoiseFloorHistory({
    enabled: localReading != null,
    nodeId: myNodeId,
    noiseFloor: localReading?.value,
    observedAt: localReading?.observedAt,
  });

  const {
    snrVals,
    rssiVals,
    hopVals,
    noiseFloorVals,
    noiseFloorEstimate,
    noiseFloorSamples,
    nodeCount,
  } = useMemo(() => {
    const snr: number[] = [];
    const rssi: number[] = [];
    const hops: number[] = [];

    for (const node of nodes.values()) {
      if (typeof node.snr === 'number' && node.snr !== 0) snr.push(node.snr);
      if (typeof node.rssi === 'number' && node.rssi !== 0) rssi.push(node.rssi);
      if (typeof node.hops_away === 'number') hops.push(node.hops_away);
    }
    const noise = collectEstimatedNoiseFloors(nodes.values());
    const enough = noise.length >= NOISE_FLOOR_MIN_ESTIMATE_SAMPLES;

    return {
      snrVals: snr,
      rssiVals: rssi,
      hopVals: hops,
      noiseFloorVals: noise,
      noiseFloorEstimate: enough ? medianOf(noise) : null,
      noiseFloorSamples: noise.length,
      nodeCount: nodes.size,
    };
  }, [nodes]);

  const noiseFloorCard = (
    <RFNoiseFloorCard
      myNodeId={myNodeId}
      reading={localReading}
      estimatedNoiseFloor={noiseFloorEstimate}
      estimateSampleCount={noiseFloorSamples}
    />
  );

  if (nodeCount === 0) {
    return (
      <div data-panel-anchor="RF" className="flex flex-col gap-6 p-4">
        {noiseFloorCard}
        <p className="text-ink-400 text-xs">{t('rfHistograms.noNodes')}</p>
        <DocsSiteLink href={DIAGNOSTICS_RF_DOCS_URL} />
      </div>
    );
  }

  return (
    <div data-panel-anchor="RF" className="flex flex-col gap-6 p-4">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-ink-200 text-base font-semibold">{t('rfHistograms.title')}</h2>
          <DocsSiteLink href={DIAGNOSTICS_RF_DOCS_URL} />
        </div>
        <p className="text-ink-400 text-xs">{t('rfHistograms.subtitle', { count: nodeCount })}</p>
      </div>

      {noiseFloorCard}

      <PersistedCollapsible sectionId="rf.snr" title={t('rfHistograms.snrTitle')}>
        <HistogramChart
          values={snrVals}
          buckets={SNR_HISTOGRAM_BUCKETS}
          ariaLabel={t('rfHistograms.snrTitle')}
          xlabel={t('rfHistograms.snrAxis')}
          color={theme.success}
        />
      </PersistedCollapsible>

      <PersistedCollapsible sectionId="rf.rssi" title={t('rfHistograms.rssiTitle')}>
        <HistogramChart
          values={rssiVals}
          buckets={RSSI_HISTOGRAM_BUCKETS}
          ariaLabel={t('rfHistograms.rssiTitle')}
          xlabel={t('rfHistograms.rssiAxis')}
          color={theme.indigo}
        />
      </PersistedCollapsible>

      {noiseFloorSamples > 0 ? (
        <PersistedCollapsible
          sectionId="rf.noiseEstimated"
          title={t('rfHistograms.noiseFloorEstimatedTitle')}
        >
          <p className="text-muted mb-1 text-xs">
            {t('rfHistograms.noiseFloorEstimatedSubtitle', { count: noiseFloorSamples })}
          </p>
          <HistogramChart
            values={noiseFloorVals}
            buckets={ESTIMATED_NOISE_FLOOR_BUCKETS}
            ariaLabel={t('rfHistograms.noiseFloorEstimatedTitle')}
            xlabel={t('rfHistograms.noiseFloorAxis')}
            color={theme.indigo}
          />
        </PersistedCollapsible>
      ) : null}

      <PersistedCollapsible sectionId="rf.hops" title={t('rfHistograms.hopTitle')}>
        <HistogramChart
          values={hopVals}
          buckets={HOP_HISTOGRAM_BUCKETS}
          ariaLabel={t('rfHistograms.hopTitle')}
          xlabel={t('rfHistograms.hopAxis')}
          color={theme.warning}
        />
      </PersistedCollapsible>
    </div>
  );
}
