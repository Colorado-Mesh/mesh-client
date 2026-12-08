import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Pie, PieChart, Tooltip } from 'recharts';

import { BATTERY_HISTOGRAM_BUCKETS, useChartTheme } from '@/renderer/lib/charts';
import { nodeHealthScore } from '@/renderer/lib/nodeHealthScore';
import type { MeshNode } from '@/renderer/lib/types';

import { PersistedCollapsible } from '../ui/PersistedCollapsible';
import { ChartFrame } from './ChartFrame';
import { ChartPieLegend } from './ChartPieLegend';
import { HistogramChart } from './HistogramChart';

export interface NodeListInsightsProps {
  nodes: MeshNode[];
  statusCounts: { online: number; stale: number; offline: number };
  nowMs?: number;
}

const HEALTH_BUCKETS = [
  { label: '0–39', test: (v: number) => v < 40 },
  { label: '40–69', test: (v: number) => v >= 40 && v < 70 },
  { label: '70–100', test: (v: number) => v >= 70 },
];

function labelOrDash(value: string | number | null | undefined): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed || '—';
}

/** Compact charts for the Nodes/Contacts insights rail. */
export function NodeListInsights({ nodes, statusCounts, nowMs }: NodeListInsightsProps) {
  const { t } = useTranslation();
  const { theme, tooltip } = useChartTheme();
  const series = useMemo(
    () => [theme.accent, theme.success, theme.warning, theme.indigo, theme.muted],
    [theme],
  );

  const statusData = useMemo(
    () => [
      { name: t('charts.online'), value: statusCounts.online, fill: theme.success },
      { name: t('charts.stale'), value: statusCounts.stale, fill: theme.warning },
      { name: t('charts.offline'), value: statusCounts.offline, fill: theme.danger },
    ],
    [statusCounts, t, theme],
  );
  const statusTotal = statusCounts.online + statusCounts.stale + statusCounts.offline;

  const roleData = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of nodes) {
      const role = labelOrDash(n.role);
      counts.set(role, (counts.get(role) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([name, value], i) => ({ name, value, fill: series[i % series.length] }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 8);
  }, [nodes, series]);

  const hwData = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of nodes) {
      const hw = labelOrDash(n.hw_model);
      counts.set(hw, (counts.get(hw) ?? 0) + 1);
    }
    return [...counts.entries()]
      .map(([name, value], i) => ({
        name,
        value,
        fill: [theme.indigo, theme.accent, theme.success, theme.warning, theme.muted][i % 5],
      }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 8);
  }, [nodes, theme]);

  const healthValues = useMemo(
    () => nodes.map((n) => nodeHealthScore(n, nowMs).total),
    [nodes, nowMs],
  );

  const batteryValues = useMemo(
    () =>
      nodes
        .map((n) => n.battery)
        .filter((b): b is number => typeof b === 'number' && b > 0 && b <= 100),
    [nodes],
  );

  const airUtilValues = useMemo(
    () =>
      nodes
        .map((n) => n.air_util_tx)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v)),
    [nodes],
  );

  return (
    <div className="flex flex-col gap-2">
      <PersistedCollapsible
        sectionId="fleet.status"
        title={t('charts.fleetStatusTitle')}
        summary={`${statusCounts.online} / ${statusTotal}`}
      >
        <ChartFrame
          ariaLabel={t('charts.fleetStatusAria')}
          size="compact"
          empty={statusTotal === 0}
        >
          <PieChart>
            <Pie
              data={statusData}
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
        {statusTotal > 0 ? (
          <ChartPieLegend items={statusData} ariaLabel={t('charts.pieLegendAria')} />
        ) : null}
      </PersistedCollapsible>

      <PersistedCollapsible
        sectionId="fleet.role"
        title={t('charts.fleetRoleTitle')}
        summary={roleData[0] ? `${roleData[0].name}: ${roleData[0].value}` : undefined}
      >
        <ChartFrame
          ariaLabel={t('charts.fleetRoleAria')}
          size="compact"
          empty={roleData.length === 0}
        >
          <PieChart>
            <Pie
              data={roleData}
              dataKey="value"
              nameKey="name"
              cx="50%"
              cy="50%"
              outerRadius={48}
              strokeWidth={0}
            />
            <Tooltip {...tooltip} />
          </PieChart>
        </ChartFrame>
        {roleData.length > 0 ? (
          <ChartPieLegend items={roleData} ariaLabel={t('charts.pieLegendAria')} />
        ) : null}
      </PersistedCollapsible>

      <PersistedCollapsible
        sectionId="fleet.hw"
        title={t('charts.fleetHwTitle')}
        summary={hwData[0] ? `${hwData[0].name}: ${hwData[0].value}` : undefined}
      >
        <ChartFrame ariaLabel={t('charts.fleetHwAria')} size="compact" empty={hwData.length === 0}>
          <PieChart>
            <Pie
              data={hwData}
              dataKey="value"
              nameKey="name"
              cx="50%"
              cy="50%"
              outerRadius={48}
              strokeWidth={0}
            />
            <Tooltip {...tooltip} />
          </PieChart>
        </ChartFrame>
        {hwData.length > 0 ? (
          <ChartPieLegend items={hwData} ariaLabel={t('charts.pieLegendAria')} />
        ) : null}
      </PersistedCollapsible>

      <PersistedCollapsible sectionId="fleet.health" title={t('charts.fleetHealthTitle')}>
        <HistogramChart
          values={healthValues}
          buckets={HEALTH_BUCKETS}
          ariaLabel={t('charts.fleetHealthAria')}
          xlabel={t('charts.fleetHealthTitle')}
          size="compact"
          color={theme.accent}
        />
      </PersistedCollapsible>

      <PersistedCollapsible sectionId="fleet.battery" title={t('charts.fleetBatteryTitle')}>
        <HistogramChart
          values={batteryValues}
          buckets={BATTERY_HISTOGRAM_BUCKETS}
          ariaLabel={t('charts.fleetBatteryAria')}
          xlabel="%"
          size="compact"
          color={theme.success}
        />
      </PersistedCollapsible>

      <PersistedCollapsible sectionId="fleet.airUtil" title={t('charts.fleetAirUtilTitle')}>
        <HistogramChart
          values={airUtilValues}
          buckets={[
            { label: '0–5', test: (v) => v < 5 },
            { label: '5–10', test: (v) => v >= 5 && v < 10 },
            { label: '10–25', test: (v) => v >= 10 && v < 25 },
            { label: '25–50', test: (v) => v >= 25 && v < 50 },
            { label: '50+', test: (v) => v >= 50 },
          ]}
          ariaLabel={t('charts.fleetAirUtilAria')}
          xlabel="%"
          size="compact"
          color={theme.warning}
        />
      </PersistedCollapsible>
    </div>
  );
}
