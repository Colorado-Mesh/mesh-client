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
    </div>
  );
}
