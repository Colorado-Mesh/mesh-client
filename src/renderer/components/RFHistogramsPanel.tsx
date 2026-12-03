import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

import { DIAGNOSTICS_RF_DOCS_URL } from '../../shared/docsSite';
import { useRfNoiseFloorHistory } from '../hooks/useRfNoiseFloorHistory';
import {
  collectEstimatedNoiseFloors,
  ESTIMATED_NOISE_FLOOR_BUCKETS,
  medianOf,
  NOISE_FLOOR_MIN_ESTIMATE_SAMPLES,
  readLocalNoiseFloorForProtocol,
} from '../lib/rfNoiseFloor';
import type { MeshNode, MeshProtocol } from '../lib/types';
import { RFNoiseFloorCard } from './RFNoiseFloorCard';
import { DocsSiteLink } from './ui/DocsSiteLink';

export interface RFHistogramsPanelProps {
  nodes: Map<number, MeshNode>;
  /** Self node id for the active protocol (App.tsx already computes it). */
  myNodeId: number | null | undefined;
  protocol?: MeshProtocol;
}

interface BucketDef {
  label: string;
  test: (v: number) => boolean;
}

function buildHistogram(
  values: number[],
  buckets: BucketDef[],
): { label: string; count: number }[] {
  const counts = new Array<number>(buckets.length).fill(0);
  for (const v of values) {
    for (let i = 0; i < buckets.length; i++) {
      if (buckets[i].test(v)) {
        counts[i]++;
        break;
      }
    }
  }
  return buckets.map((b, i) => ({ label: b.label, count: counts[i] }));
}

const SNR_BUCKETS: BucketDef[] = [
  { label: '<-10', test: (v) => v < -10 },
  { label: '-10–-5', test: (v) => v >= -10 && v < -5 },
  { label: '-5–0', test: (v) => v >= -5 && v < 0 },
  { label: '0–5', test: (v) => v >= 0 && v < 5 },
  { label: '5–10', test: (v) => v >= 5 && v < 10 },
  { label: '≥10', test: (v) => v >= 10 },
];

const RSSI_BUCKETS: BucketDef[] = [
  { label: '<-120', test: (v) => v < -120 },
  { label: '-120–-110', test: (v) => v >= -120 && v < -110 },
  { label: '-110–-100', test: (v) => v >= -110 && v < -100 },
  { label: '-100–-90', test: (v) => v >= -100 && v < -90 },
  { label: '-90–-80', test: (v) => v >= -90 && v < -80 },
  { label: '≥-80', test: (v) => v >= -80 },
];

const HOP_BUCKETS: BucketDef[] = [
  { label: '0', test: (v) => v === 0 },
  { label: '1', test: (v) => v === 1 },
  { label: '2', test: (v) => v === 2 },
  { label: '3', test: (v) => v === 3 },
  { label: '4', test: (v) => v === 4 },
  { label: '5+', test: (v) => v >= 5 },
];

function HistogramChart({
  data,
  xlabel,
  color,
}: {
  data: { label: string; count: number }[];
  xlabel: string;
  color: string;
}) {
  return (
    <ResponsiveContainer width="100%" height={180}>
      <BarChart data={data} margin={{ top: 4, right: 16, left: 0, bottom: 20 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#364156" />
        <XAxis
          dataKey="label"
          tick={{ fill: '#93a0b7', fontSize: 11 }}
          label={{
            value: xlabel,
            position: 'insideBottom',
            offset: -12,
            fill: '#93a0b7',
            fontSize: 11,
          }}
        />
        <YAxis tick={{ fill: '#93a0b7', fontSize: 11 }} allowDecimals={false} width={32} />
        <Tooltip
          contentStyle={{
            backgroundColor: '#212d40',
            border: '1px solid #364156',
            borderRadius: 6,
          }}
          labelStyle={{ color: '#e3e8f0' }}
          itemStyle={{ color: '#93a0b7' }}
          formatter={(value) => [value as number, 'Nodes']}
        />
        <Bar dataKey="count" fill={color} radius={[3, 3, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

export default function RFHistogramsPanel({ nodes, myNodeId, protocol }: RFHistogramsPanelProps) {
  const { t } = useTranslation();

  const selfNode = myNodeId != null ? nodes.get(myNodeId) : undefined;
  const localReading = readLocalNoiseFloorForProtocol(selfNode, protocol);
  useRfNoiseFloorHistory({
    enabled: localReading != null,
    nodeId: myNodeId,
    noiseFloor: localReading?.value,
    observedAt: localReading?.observedAt,
  });

  const {
    snrData,
    rssiData,
    hopData,
    noiseFloorData,
    noiseFloorEstimate,
    noiseFloorSamples,
    nodeCount,
  } = useMemo(() => {
    const snrVals: number[] = [];
    const rssiVals: number[] = [];
    const hopVals: number[] = [];

    for (const node of nodes.values()) {
      if (typeof node.snr === 'number' && node.snr !== 0) snrVals.push(node.snr);
      if (typeof node.rssi === 'number' && node.rssi !== 0) rssiVals.push(node.rssi);
      if (typeof node.hops_away === 'number') hopVals.push(node.hops_away);
    }
    const noiseFloorVals = collectEstimatedNoiseFloors(nodes.values());
    const enough = noiseFloorVals.length >= NOISE_FLOOR_MIN_ESTIMATE_SAMPLES;

    return {
      snrData: buildHistogram(snrVals, SNR_BUCKETS),
      rssiData: buildHistogram(rssiVals, RSSI_BUCKETS),
      hopData: buildHistogram(hopVals, HOP_BUCKETS),
      noiseFloorData: buildHistogram(noiseFloorVals, ESTIMATED_NOISE_FLOOR_BUCKETS),
      noiseFloorEstimate: enough ? medianOf(noiseFloorVals) : null,
      noiseFloorSamples: noiseFloorVals.length,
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

      <section>
        <h3 className="text-ink-300 mb-1 text-sm font-medium">{t('rfHistograms.snrTitle')}</h3>
        <HistogramChart data={snrData} xlabel={t('rfHistograms.snrAxis')} color="#22c55e" />
      </section>

      <section>
        <h3 className="text-ink-300 mb-1 text-sm font-medium">{t('rfHistograms.rssiTitle')}</h3>
        <HistogramChart data={rssiData} xlabel={t('rfHistograms.rssiAxis')} color="#3b82f6" />
      </section>

      {noiseFloorSamples > 0 ? (
        <section>
          <h3 className="text-ink-300 mb-1 text-sm font-medium">
            {t('rfHistograms.noiseFloorEstimatedTitle')}
          </h3>
          <p className="text-muted mb-1 text-xs">
            {t('rfHistograms.noiseFloorEstimatedSubtitle', { count: noiseFloorSamples })}
          </p>
          <HistogramChart
            data={noiseFloorData}
            xlabel={t('rfHistograms.noiseFloorAxis')}
            color="#a78bfa"
          />
        </section>
      ) : null}

      <section>
        <h3 className="text-ink-300 mb-1 text-sm font-medium">{t('rfHistograms.hopTitle')}</h3>
        <HistogramChart data={hopData} xlabel={t('rfHistograms.hopAxis')} color="#f59e0b" />
      </section>
    </div>
  );
}
