import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { CartesianGrid, Line, LineChart, Tooltip, XAxis, YAxis } from 'recharts';

import {
  downsample,
  type HostLinkPoint,
  type RingSample,
  useChartTheme,
} from '@/renderer/lib/charts';
import { formatDisplayTime } from '@/renderer/lib/formatDisplayTime';
import { useTimeFormatStore } from '@/renderer/stores/timeFormatStore';

import { ChartFrame } from './ChartFrame';

export interface HostLinkChartProps {
  samples: readonly RingSample<HostLinkPoint>[];
}

/** Session line of BLE RSSI (dBm) or IP RTT (ms) for the connected host link. */
export function HostLinkChart({ samples }: HostLinkChartProps) {
  const { t } = useTranslation();
  const use24Hour = useTimeFormatStore((s) => s.use24HourTime);
  const { theme, tooltip, tick } = useChartTheme();
  const kind = samples[0]?.value.kind ?? null;
  const data = useMemo(
    () =>
      downsample(samples, 48).map((sample) => ({
        label: formatDisplayTime(sample.t, { use24Hour }),
        value: sample.value.value,
      })),
    [samples, use24Hour],
  );
  if (data.length === 0 || kind == null) return null;

  return (
    <ChartFrame
      ariaLabel={t('charts.hostLinkAria')}
      title={t('charts.hostLinkTitle')}
      size="compact"
      className="mt-2"
    >
      <LineChart data={data} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke={theme.border} />
        <XAxis dataKey="label" tick={tick} minTickGap={24} interval="preserveStartEnd" />
        <YAxis tick={tick} width={36} />
        <Tooltip
          {...tooltip}
          formatter={(value) => {
            const n = typeof value === 'number' ? value : Number(value);
            const shown =
              kind === 'rssi'
                ? t('connectionPanel.bleRssiDbm', { rssi: Math.round(n) })
                : t('connectionPanel.linkQualityMs', { ms: Math.round(n) });
            return [shown, t('charts.hostLinkTitle')];
          }}
        />
        <Line
          type="monotone"
          dataKey="value"
          name={t('charts.hostLinkTitle')}
          stroke={kind === 'rssi' ? theme.accent : theme.indigo}
          strokeWidth={2}
          dot={data.length < 8}
        />
      </LineChart>
    </ChartFrame>
  );
}
