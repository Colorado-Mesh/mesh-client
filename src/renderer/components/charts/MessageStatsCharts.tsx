import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Pie,
  PieChart,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import {
  channelNameForIndex,
  type DeliveryStatusKey,
  messagesByChannel,
  messagesByDeliveryStatus,
  messagesPerHour,
  type MessageStatsSample,
  useChartTheme,
} from '@/renderer/lib/charts';
import { formatDisplayTime } from '@/renderer/lib/formatDisplayTime';
import type { Translate } from '@/renderer/lib/translateTypes';
import { useTimeFormatStore } from '@/renderer/stores/timeFormatStore';
import { MS_PER_HOUR } from '@/shared/timeConstants';

import { PersistedCollapsible } from '../ui/PersistedCollapsible';
import { ChartFrame } from './ChartFrame';
import { ChartPieLegend } from './ChartPieLegend';

export interface MessageStatsChannel {
  index: number;
  name: string;
}

export interface MessageStatsChartsProps {
  messages: readonly MessageStatsSample[];
  /** Current protocol's channel slots, used for the Messages-by-channel labels. */
  channels?: readonly MessageStatsChannel[];
}

function channelLabel(
  channel: number,
  t: Translate,
  channelNames: ReadonlyMap<number, string>,
): string {
  if (channel === -1) return t('charts.directMessages');
  if (channel === -2) return t('charts.rooms');
  return channelNameForIndex(channel, channelNames) ?? t('charts.channelN', { n: channel });
}

function deliveryLabel(status: DeliveryStatusKey, t: Translate): string {
  switch (status) {
    case 'acked':
      return t('messageStatusBadge.delivered');
    case 'sending':
      return t('messageStatusBadge.sending');
    case 'queued':
      return t('messageStatusBadge.queuedLabel');
    case 'blocked':
      return t('messageStatusBadge.blockedLabel');
    case 'failed':
      return t('messageStatusBadge.failed');
    default:
      return t('charts.statusReceived');
  }
}

function formatHourTick(tMs: number, use24Hour: boolean, multiDay: boolean): string {
  if (!multiDay) return formatDisplayTime(tMs, { use24Hour });
  return new Date(tMs).toLocaleString([], {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    ...(use24Hour ? { hour12: false as const } : {}),
  });
}

/** Messages per hour, per channel, and by delivery status for the Stats tab. */
export default function MessageStatsCharts({ messages, channels }: MessageStatsChartsProps) {
  const { t } = useTranslation();
  const use24Hour = useTimeFormatStore((s) => s.use24HourTime);
  const { theme, tooltip, tick } = useChartTheme();

  const perHour = useMemo(() => messagesPerHour(messages), [messages]);
  const byChannel = useMemo(() => messagesByChannel(messages), [messages]);
  const byDelivery = useMemo(() => messagesByDeliveryStatus(messages), [messages]);
  const channelNames = useMemo(() => {
    const names = new Map<number, string>();
    for (const channel of channels ?? []) {
      const name = channel.name.trim();
      if (name !== '') names.set(channel.index, name);
    }
    return names;
  }, [channels]);

  const multiDay =
    perHour.length >= 2 && perHour[perHour.length - 1].t - perHour[0].t > 24 * MS_PER_HOUR;
  const volumeData = useMemo(
    () =>
      perHour.map((bucket) => ({
        label: formatHourTick(bucket.t, use24Hour, multiDay),
        count: bucket.count,
      })),
    [perHour, use24Hour, multiDay],
  );
  const volumeTotal = perHour.reduce((sum, bucket) => sum + bucket.count, 0);

  const channelRows = useMemo(
    () =>
      byChannel.map((row) => ({
        name: channelLabel(row.channel, t, channelNames),
        count: row.count,
      })),
    [byChannel, t, channelNames],
  );
  const channelHeight = Math.max(120, channelRows.length * 28);
  const channelAxisWidth = useMemo(() => {
    let longest = 0;
    for (const row of channelRows) longest = Math.max(longest, row.name.length);
    return Math.min(200, Math.max(120, longest * 7 + 12));
  }, [channelRows]);

  const deliveryRows = useMemo(() => {
    const color: Record<DeliveryStatusKey, string> = {
      received: theme.muted,
      acked: theme.success,
      sending: theme.accent,
      queued: theme.warning,
      blocked: theme.indigo,
      failed: theme.danger,
    };
    return byDelivery.map((row) => ({
      name: deliveryLabel(row.status, t),
      value: row.count,
      fill: color[row.status],
    }));
  }, [byDelivery, t, theme]);

  return (
    <div className="mt-6 flex flex-col gap-3">
      <PersistedCollapsible
        sectionId="stats.messages.volume"
        title={t('charts.messageVolumeTitle')}
        summary={volumeTotal > 0 ? String(volumeTotal) : undefined}
      >
        <ChartFrame
          ariaLabel={t('charts.messageVolumeAria')}
          size="compact"
          empty={volumeTotal === 0}
        >
          <AreaChart data={volumeData} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={theme.border} />
            <XAxis dataKey="label" tick={tick} minTickGap={24} interval="preserveStartEnd" />
            <YAxis tick={tick} allowDecimals={false} width={32} />
            <Tooltip
              {...tooltip}
              formatter={(value) => [value as number, t('charts.messageCount')]}
            />
            <Area
              type="monotone"
              dataKey="count"
              stroke={theme.accent}
              fill={theme.accent}
              fillOpacity={0.25}
            />
          </AreaChart>
        </ChartFrame>
      </PersistedCollapsible>

      <PersistedCollapsible
        sectionId="stats.messages.channel"
        title={t('charts.messageChannelTitle')}
        summary={channelRows[0] ? `${channelRows[0].name}: ${channelRows[0].count}` : undefined}
      >
        <ChartFrame
          ariaLabel={t('charts.messageChannelAria')}
          height={channelHeight}
          empty={channelRows.length === 0}
        >
          <BarChart
            data={channelRows}
            layout="vertical"
            margin={{ top: 4, right: 12, left: 0, bottom: 0 }}
          >
            <XAxis type="number" tick={tick} allowDecimals={false} />
            <YAxis type="category" dataKey="name" width={channelAxisWidth} tick={tick} />
            <Tooltip
              {...tooltip}
              formatter={(value) => [value as number, t('charts.messageCount')]}
            />
            <Bar dataKey="count" fill={theme.accent} radius={[0, 3, 3, 0]} />
          </BarChart>
        </ChartFrame>
      </PersistedCollapsible>

      <PersistedCollapsible
        sectionId="stats.messages.delivery"
        title={t('charts.messageDeliveryTitle')}
        summary={deliveryRows[0] ? `${deliveryRows[0].name}: ${deliveryRows[0].value}` : undefined}
      >
        <ChartFrame
          ariaLabel={t('charts.messageDeliveryAria')}
          size="compact"
          empty={deliveryRows.length === 0}
        >
          <PieChart>
            <Pie
              data={deliveryRows}
              dataKey="value"
              nameKey="name"
              cx="50%"
              cy="50%"
              innerRadius={28}
              outerRadius={48}
              paddingAngle={2}
            />
            <Tooltip {...tooltip} />
          </PieChart>
        </ChartFrame>
        {deliveryRows.length > 0 ? (
          <ChartPieLegend items={deliveryRows} ariaLabel={t('charts.pieLegendAria')} />
        ) : null}
      </PersistedCollapsible>
    </div>
  );
}
