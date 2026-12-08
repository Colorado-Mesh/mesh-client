import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Bar, BarChart, LabelList, Tooltip, XAxis, YAxis } from 'recharts';

import { formatMeshtasticNodeId } from '@/shared/nodeNameUtils';

import { useChartTheme } from '../lib/charts';
import type { MeshNode } from '../lib/types';
import { ChartFrame } from './charts/ChartFrame';
import { PersistedCollapsible } from './ui/PersistedCollapsible';

export interface ChannelUtilizationChartProps {
  nodes: Map<number, MeshNode>;
}

export default function ChannelUtilizationChart({ nodes }: ChannelUtilizationChartProps) {
  const { t } = useTranslation();
  const { theme, tooltip, tick } = useChartTheme();

  const rows = useMemo(() => {
    const out: { name: string; pct: number }[] = [];
    for (const node of nodes.values()) {
      if (typeof node.channel_utilization === 'number' && node.channel_utilization > 0) {
        const pct = Math.min(100, Math.round(node.channel_utilization * 10) / 10);
        const name = node.long_name || node.short_name || formatMeshtasticNodeId(node.node_id);
        out.push({ name, pct });
      }
    }
    return out.toSorted((a, b) => b.pct - a.pct).slice(0, 30);
  }, [nodes]);

  const chartHeight = Math.max(160, rows.length * 28);

  return (
    <PersistedCollapsible
      sectionId="stats.channelUtil"
      title={t('channelUtilization.title')}
      className="mt-6"
    >
      <ChartFrame
        ariaLabel={t('channelUtilization.title')}
        height={chartHeight}
        empty={rows.length === 0}
        emptyMessage={t('channelUtilization.noData')}
      >
        <BarChart data={rows} layout="vertical" margin={{ top: 0, right: 48, left: 0, bottom: 0 }}>
          <XAxis type="number" domain={[0, 100]} tick={tick} tickFormatter={(v) => `${v}%`} />
          <YAxis type="category" dataKey="name" width={120} tick={tick} />
          <Tooltip
            {...tooltip}
            formatter={(value) => [`${value}%`, t('channelUtilization.tooltipLabel')]}
          />
          <Bar dataKey="pct" radius={[0, 3, 3, 0]} fill={theme.success}>
            <LabelList
              dataKey="pct"
              position="right"
              style={{ fill: theme.muted, fontSize: 11 }}
              formatter={(v: unknown) => `${v}%`}
            />
          </Bar>
        </BarChart>
      </ChartFrame>
    </PersistedCollapsible>
  );
}
