import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Area, AreaChart, CartesianGrid, Tooltip, XAxis, YAxis } from 'recharts';

import { type MqttRatePoint, type RingSample, useChartTheme } from '@/renderer/lib/charts';
import { formatDisplayTime } from '@/renderer/lib/formatDisplayTime';
import { useTimeFormatStore } from '@/renderer/stores/timeFormatStore';

import { ChartFrame } from './ChartFrame';

export interface MqttRateChartProps {
  samples: readonly RingSample<MqttRatePoint>[];
}

function formatRate(value: unknown): string {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return '0';
  if (Math.abs(n) >= 10) return String(Math.round(n));
  return String(Math.round(n * 10) / 10);
}

/** Dual area of RX and TX publishes per minute. */
export function MqttRateChart({ samples }: MqttRateChartProps) {
  const { t } = useTranslation();
  const use24Hour = useTimeFormatStore((s) => s.use24HourTime);
  const { theme, tooltip, tick } = useChartTheme();
  const data = useMemo(
    () =>
      samples.map((sample) => ({
        label: formatDisplayTime(sample.t, { use24Hour }),
        rx: sample.value.rxPerMin,
        tx: sample.value.txPerMin,
      })),
    [samples, use24Hour],
  );

  return (
    <ChartFrame ariaLabel={t('charts.mqttRateAria')} size="compact" empty={data.length === 0}>
      <AreaChart data={data} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke={theme.border} />
        <XAxis dataKey="label" tick={tick} minTickGap={24} interval="preserveStartEnd" />
        <YAxis tick={tick} width={32} />
        <Tooltip
          {...tooltip}
          formatter={(value, name) => [
            t('charts.mqttRateUnit', { value: formatRate(value) }),
            name,
          ]}
        />
        <Area
          type="monotone"
          dataKey="rx"
          name={t('charts.mqttRx')}
          stroke={theme.accent}
          fill={theme.accent}
          fillOpacity={0.2}
        />
        <Area
          type="monotone"
          dataKey="tx"
          name={t('charts.mqttTx')}
          stroke={theme.success}
          fill={theme.success}
          fillOpacity={0.15}
        />
      </AreaChart>
    </ChartFrame>
  );
}
