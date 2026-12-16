import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { CartesianGrid, Legend, Line, LineChart, Tooltip, XAxis, YAxis } from 'recharts';

import { useChartTheme } from '@/renderer/lib/charts';
import type { CoiMemorySample } from '@/renderer/lib/coiMemorySampler';
import { formatDisplayTime } from '@/renderer/lib/formatDisplayTime';
import { useTimeFormatStore } from '@/renderer/stores/timeFormatStore';

import { ChartFrame } from './ChartFrame';

export interface RendererMemoryTrendChartProps {
  samples: readonly CoiMemorySample[];
}

/** Working set and JS heap over the retained renderer memory samples. */
export function RendererMemoryTrendChart({ samples }: RendererMemoryTrendChartProps) {
  const { t, i18n } = useTranslation();
  const use24Hour = useTimeFormatStore((s) => s.use24HourTime);
  const { theme, tooltip, tick } = useChartTheme();
  const compactNumber = useMemo(
    () =>
      new Intl.NumberFormat(i18n.resolvedLanguage, {
        notation: 'compact',
        maximumFractionDigits: 1,
      }),
    [i18n.resolvedLanguage],
  );
  const mbFormat = useMemo(
    () =>
      new Intl.NumberFormat(i18n.resolvedLanguage, {
        style: 'unit',
        unit: 'megabyte',
        maximumFractionDigits: 1,
      }),
    [i18n.resolvedLanguage],
  );
  const data = useMemo(
    () =>
      samples.map((sample) => ({
        label: formatDisplayTime(sample.at, { use24Hour }),
        workingSetMb: sample.bytes / 1_000_000,
        jsHeapMb: sample.jsHeapBytes != null ? sample.jsHeapBytes / 1_000_000 : null,
      })),
    [samples, use24Hour],
  );
  if (samples.length < 2) return null;
  const hasJsHeap = data.some((row) => row.jsHeapMb != null);

  return (
    <ChartFrame
      ariaLabel={t('charts.rendererMemoryAria')}
      title={t('charts.rendererMemoryTitle')}
      size="compact"
    >
      <LineChart data={data} margin={{ top: 4, right: 8, left: 4, bottom: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke={theme.border} />
        <XAxis dataKey="label" tick={tick} minTickGap={24} interval="preserveStartEnd" />
        <YAxis
          tick={tick}
          width={52}
          tickFormatter={(value: number) => compactNumber.format(value)}
        />
        <Tooltip {...tooltip} formatter={(value, name) => [mbFormat.format(Number(value)), name]} />
        <Legend wrapperStyle={{ fontSize: 11 }} />
        <Line
          type="monotone"
          dataKey="workingSetMb"
          name={t('charts.rendererMemoryWorkingSet')}
          stroke={theme.accent}
          dot={false}
          activeDot={false}
          isAnimationActive={false}
        />
        {hasJsHeap ? (
          <Line
            type="monotone"
            dataKey="jsHeapMb"
            name={t('charts.rendererMemoryJsHeap')}
            stroke={theme.success}
            dot={false}
            activeDot={false}
            connectNulls={false}
            isAnimationActive={false}
          />
        ) : null}
      </LineChart>
    </ChartFrame>
  );
}
