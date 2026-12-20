import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Pie, PieChart, Tooltip } from 'recharts';

import { BATTERY_HISTOGRAM_BUCKETS, useChartTheme } from '@/renderer/lib/charts';
import { nodeHealthScore } from '@/renderer/lib/nodeHealthScore';
import { getRoleInfo } from '@/renderer/lib/roleInfo';
import type { MeshNode } from '@/renderer/lib/types';

import { asAppTranslationKey } from '../../lib/i18nKeys';
import { PersistedCollapsible } from '../ui/PersistedCollapsible';
import { ChartFrame } from './ChartFrame';
import { ChartPieLegend } from './ChartPieLegend';
import { HistogramChart } from './HistogramChart';

const MESHCORE_HW_LABEL_KEYS: Record<string, string> = {
  Chat: 'nodeListPanel.meshcoreTypeChat',
  Repeater: 'nodeListPanel.meshcoreTypeRepeater',
  Room: 'nodeListPanel.meshcoreTypeRoom',
  Sensor: 'nodeListPanel.meshcoreTypeSensor',
  None: 'nodeListPanel.meshcoreTypeNone',
  Unknown: 'nodeListPanel.meshcoreTypeUnknown',
};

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

function labelOrDash(value: string | null | undefined, fallback: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed || fallback;
}

/**
 * Build pie slices with unique fills. Head count is capped so every visible slice (including
 * "Other") gets its own colour from `fills` — no wrapping back to the first series colour.
 */
function topPieSlices(
  counts: Map<string, number>,
  fills: readonly string[],
  otherLabel: string,
  fallbackFill: string,
): { name: string; value: number; fill: string }[] {
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const colorCount = Math.max(fills.length, 1);
  const needsOther = sorted.length > colorCount;
  const headMax = needsOther ? colorCount - 1 : Math.min(sorted.length, colorCount);
  const head = sorted.slice(0, headMax);
  const rest = sorted.slice(headMax);
  const otherValue = rest.reduce((sum, [, value]) => sum + value, 0);
  const fillAt = (i: number) => fills[i] ?? fallbackFill;
  const slices = head.map(([name, value], i) => ({
    name,
    value,
    fill: fillAt(i),
  }));
  if (otherValue > 0) {
    slices.push({
      name: otherLabel,
      value: otherValue,
      fill: fillAt(slices.length),
    });
  }
  return slices;
}

/** Compact charts for the Nodes/Contacts insights rail. */
export function NodeListInsights({ nodes, statusCounts, nowMs }: NodeListInsightsProps) {
  const { t } = useTranslation();
  const { theme, tooltip } = useChartTheme();
  // Nine distinct fills so role/hw pies never reuse the first colour for a later slice.
  const series = useMemo(
    () => [
      theme.accent,
      theme.success,
      theme.warning,
      theme.indigo,
      theme.danger,
      theme.muted,
      theme.ink,
      '#22d3ee', // cyan-400 — chart series only
      '#c084fc', // purple-400 — chart series only
    ],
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
      const info = getRoleInfo(typeof n.role === 'number' ? n.role : undefined);
      const role = info.labelParams
        ? t(asAppTranslationKey(info.labelKey), info.labelParams)
        : t(asAppTranslationKey(info.labelKey));
      counts.set(role, (counts.get(role) ?? 0) + 1);
    }
    return topPieSlices(counts, series, t('charts.pieOther'), theme.muted);
  }, [nodes, series, t, theme.muted]);

  const hwData = useMemo(() => {
    const counts = new Map<string, number>();
    for (const n of nodes) {
      const raw = typeof n.hw_model === 'string' ? n.hw_model : '';
      const key = MESHCORE_HW_LABEL_KEYS[raw];
      const hw = key ? t(asAppTranslationKey(key)) : labelOrDash(raw, t('common.emDash'));
      counts.set(hw, (counts.get(hw) ?? 0) + 1);
    }
    return topPieSlices(counts, series, t('charts.pieOther'), theme.muted);
  }, [nodes, series, t, theme.muted]);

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
