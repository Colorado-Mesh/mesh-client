import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import {
  packetFloodDirectRows,
  packetSentRecvBars,
  type PacketStatsCounts,
  useChartTheme,
} from '@/renderer/lib/charts';

import { GroupedBarChart } from './GroupedBarChart';
import { ValueBarChart } from './ValueBarChart';

export interface PacketStatsChartsProps {
  stats: PacketStatsCounts;
}

/** MeshCore local packet counters as sent/received and flood/direct bars. */
export function PacketStatsCharts({ stats }: PacketStatsChartsProps) {
  const { t } = useTranslation();
  const { theme } = useChartTheme();
  const sentRecv = useMemo(
    () =>
      packetSentRecvBars(stats).map((row) => ({
        label: row.key === 'sent' ? t('telemetryPanel.statSent') : t('telemetryPanel.statReceived'),
        value: row.value,
      })),
    [stats, t],
  );
  const floodDirect = useMemo(
    () =>
      packetFloodDirectRows(stats).map((row) => ({
        label: row.key === 'flood' ? t('telemetryPanel.statFlood') : t('telemetryPanel.statDirect'),
        a: row.sent,
        b: row.recv,
      })),
    [stats, t],
  );

  return (
    <div className="flex flex-col gap-3">
      <ValueBarChart
        rows={sentRecv}
        ariaLabel={t('charts.packetStatsSentRecvTitle')}
        title={t('charts.packetStatsSentRecvTitle')}
        valueName={t('charts.packetCount')}
        color={theme.accent}
        layout="horizontal"
      />
      <GroupedBarChart
        rows={floodDirect}
        ariaLabel={t('charts.packetStatsFloodDirectTitle')}
        title={t('charts.packetStatsFloodDirectTitle')}
        seriesA={t('telemetryPanel.statSent')}
        seriesB={t('telemetryPanel.statReceived')}
        colorA={theme.accent}
        colorB={theme.indigo}
        layout="horizontal"
      />
      {/* Exact counts stay visible/readable — bars alone are hover-only inside role=img. */}
      <dl className="text-muted grid grid-cols-2 gap-x-3 gap-y-1 text-xs sm:grid-cols-3">
        <div>
          <dt className="inline">{t('telemetryPanel.statSent')}: </dt>
          <dd className="text-ink-200 inline font-mono">{stats.sent}</dd>
        </div>
        <div>
          <dt className="inline">{t('telemetryPanel.statReceived')}: </dt>
          <dd className="text-ink-200 inline font-mono">{stats.recv}</dd>
        </div>
        <div>
          <dt className="inline">
            {t('telemetryPanel.statFlood')} / {t('telemetryPanel.statSent')}:{' '}
          </dt>
          <dd className="text-ink-200 inline font-mono">{stats.nSentFlood}</dd>
        </div>
        <div>
          <dt className="inline">
            {t('telemetryPanel.statDirect')} / {t('telemetryPanel.statSent')}:{' '}
          </dt>
          <dd className="text-ink-200 inline font-mono">{stats.nSentDirect}</dd>
        </div>
        <div>
          <dt className="inline">
            {t('telemetryPanel.statFlood')} / {t('telemetryPanel.statReceived')}:{' '}
          </dt>
          <dd className="text-ink-200 inline font-mono">{stats.nRecvFlood}</dd>
        </div>
        <div>
          <dt className="inline">
            {t('telemetryPanel.statDirect')} / {t('telemetryPanel.statReceived')}:{' '}
          </dt>
          <dd className="text-ink-200 inline font-mono">{stats.nRecvDirect}</dd>
        </div>
      </dl>
    </div>
  );
}
