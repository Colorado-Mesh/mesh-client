import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Area, AreaChart, CartesianGrid, Tooltip, XAxis, YAxis } from 'recharts';

import {
  bucketByTime,
  HOP_HISTOGRAM_BUCKETS,
  SNR_HISTOGRAM_BUCKETS,
  useChartTheme,
} from '@/renderer/lib/charts';
import { formatDisplayTime } from '@/renderer/lib/formatDisplayTime';
import { useTimeFormatStore } from '@/renderer/stores/timeFormatStore';

import { PersistedCollapsible } from '../ui/PersistedCollapsible';
import { ChartFrame } from './ChartFrame';
import { HistogramChart } from './HistogramChart';

export interface PacketLogInsightPoint {
  t: number;
  snr?: number | null;
  rssi?: number | null;
  hops?: number | null;
}

export interface PacketLogInsightsProps {
  packets: PacketLogInsightPoint[];
}

/** Compact charts for the Sniffer / packet-log insights rail. */
export function PacketLogInsights({ packets }: PacketLogInsightsProps) {
  const { t } = useTranslation();
  const use24Hour = useTimeFormatStore((s) => s.use24HourTime);
  const { theme, tooltip, tick } = useChartTheme();

  const rateData = useMemo(() => {
    const validPoints = packets
      .filter((p) => Number.isFinite(p.t) && p.t > 0)
      .map((p) => ({ t: p.t }));
    const buckets = bucketByTime(validPoints, 'minute', 60);
    return buckets.map((b) => ({
      t: b.t,
      count: b.count,
      label: formatDisplayTime(b.t, { use24Hour }),
    }));
  }, [packets, use24Hour]);

  const snrValues = useMemo(
    () =>
      packets
        .map((p) => p.snr)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v)),
    [packets],
  );
  const hopValues = useMemo(
    () =>
      packets
        .map((p) => p.hops)
        .filter((v): v is number => typeof v === 'number' && Number.isFinite(v)),
    [packets],
  );

  return (
    <div className="flex flex-col gap-2">
      <PersistedCollapsible
        sectionId="traffic.rate"
        title={t('charts.packetRateTitle')}
        summary={packets.length ? String(packets.length) : undefined}
      >
        <ChartFrame
          ariaLabel={t('charts.packetRateAria')}
          size="compact"
          empty={rateData.every((d) => d.count === 0)}
        >
          <AreaChart data={rateData} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={theme.border} />
            <XAxis dataKey="label" tick={tick} interval="preserveStartEnd" minTickGap={24} />
            <YAxis tick={tick} allowDecimals={false} width={28} />
            <Tooltip
              {...tooltip}
              formatter={(value) => [value as number, t('charts.packetCount')]}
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

      <PersistedCollapsible sectionId="traffic.hops" title={t('charts.packetHopsTitle')}>
        <HistogramChart
          values={hopValues}
          buckets={HOP_HISTOGRAM_BUCKETS}
          ariaLabel={t('charts.packetHopsAria')}
          xlabel={t('charts.packetHopsTitle')}
          valueName={t('charts.packetCount')}
          size="compact"
          color={theme.warning}
        />
      </PersistedCollapsible>

      <PersistedCollapsible sectionId="traffic.snr" title={t('charts.packetSignalTitle')}>
        <HistogramChart
          values={snrValues}
          buckets={SNR_HISTOGRAM_BUCKETS}
          ariaLabel={t('charts.packetSignalAria')}
          xlabel={t('charts.snr')}
          valueName={t('charts.packetCount')}
          size="compact"
          color={theme.success}
        />
      </PersistedCollapsible>
    </div>
  );
}
