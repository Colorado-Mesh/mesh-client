import { type ReactNode, useMemo } from 'react';
import { Bar, BarChart, CartesianGrid, Legend, Tooltip, XAxis, YAxis } from 'recharts';

import { truncateChartAxisLabel, useChartTheme } from '@/renderer/lib/charts';

import { ChartFrame } from './ChartFrame';

export interface ValueBar {
  label: string;
  value: number;
}

export interface ValueBarChartProps {
  rows: readonly ValueBar[];
  ariaLabel: string;
  title?: string;
  /** Tooltip series name. */
  valueName: string;
  color?: string;
  /** `vertical` puts categories on Y (lists). `horizontal` puts them on X (few bars). */
  layout?: 'horizontal' | 'vertical';
  formatValue?: (value: number) => string;
  className?: string;
}

interface CompactBarShellProps {
  ariaLabel: string;
  title?: string;
  className?: string;
  rowCount: number;
  pxPerRow: number;
  layout: 'horizontal' | 'vertical';
  children: (ctx: {
    tick: ReturnType<typeof useChartTheme>['tick'];
    theme: ReturnType<typeof useChartTheme>['theme'];
    tooltip: ReturnType<typeof useChartTheme>['tooltip'];
  }) => ReactNode;
}

function CompactBarShell({
  ariaLabel,
  title,
  className,
  rowCount,
  pxPerRow,
  layout,
  children,
}: CompactBarShellProps) {
  const { theme, tooltip, tick } = useChartTheme();
  if (rowCount === 0) return null;
  const height = layout === 'vertical' ? Math.max(120, rowCount * pxPerRow) : undefined;
  return (
    <ChartFrame
      ariaLabel={ariaLabel}
      title={title}
      size="compact"
      height={height}
      className={className}
    >
      {children({ theme, tooltip, tick })}
    </ChartFrame>
  );
}

function formatNamedValue(
  value: unknown,
  valueName: string,
  formatValue?: (value: number) => string,
): [string | number, string] {
  const n = typeof value === 'number' ? value : Number(value);
  return [formatValue ? formatValue(n) : n, valueName];
}

/** Single-series bar chart used by the compact insight charts. */
export function ValueBarChart({
  rows,
  ariaLabel,
  title,
  valueName,
  color,
  layout = 'vertical',
  formatValue,
  className,
}: ValueBarChartProps) {
  const data = useMemo(() => rows.map((row) => ({ label: row.label, value: row.value })), [rows]);
  const fill = color;
  return (
    <CompactBarShell
      ariaLabel={ariaLabel}
      title={title}
      className={className}
      rowCount={data.length}
      pxPerRow={32}
      layout={layout}
    >
      {({ theme, tooltip, tick }) => {
        const barFill = fill ?? theme.accent;
        const tip = (
          <Tooltip
            {...tooltip}
            formatter={(value) => formatNamedValue(value, valueName, formatValue)}
          />
        );
        const bar = (
          <Bar
            dataKey="value"
            name={valueName}
            fill={barFill}
            radius={layout === 'vertical' ? [0, 3, 3, 0] : [3, 3, 0, 0]}
          />
        );
        if (layout === 'vertical') {
          return (
            <BarChart
              data={data}
              layout="vertical"
              margin={{ top: 4, right: 12, left: 0, bottom: 0 }}
            >
              <XAxis type="number" tick={tick} allowDecimals={false} />
              <YAxis
                type="category"
                dataKey="label"
                width={116}
                tick={tick}
                tickFormatter={(value: unknown) => truncateChartAxisLabel(value, 15)}
              />
              {tip}
              {bar}
            </BarChart>
          );
        }
        return (
          <BarChart data={data} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={theme.border} />
            <XAxis dataKey="label" tick={tick} />
            <YAxis tick={tick} allowDecimals={false} width={32} />
            {tip}
            {bar}
          </BarChart>
        );
      }}
    </CompactBarShell>
  );
}

/** Two-series bar chart (sent/received, RF/MQTT). */
export function GroupedBarChart({
  rows,
  ariaLabel,
  title,
  seriesA,
  seriesB,
  colorA,
  colorB,
  layout = 'vertical',
  className,
}: {
  rows: readonly { label: string; a: number; b: number }[];
  ariaLabel: string;
  title?: string;
  seriesA: string;
  seriesB: string;
  colorA?: string;
  colorB?: string;
  layout?: 'horizontal' | 'vertical';
  className?: string;
}) {
  const data = useMemo(() => rows.map((row) => ({ label: row.label, a: row.a, b: row.b })), [rows]);
  return (
    <CompactBarShell
      ariaLabel={ariaLabel}
      title={title}
      className={className}
      rowCount={data.length}
      pxPerRow={36}
      layout={layout}
    >
      {({ theme, tooltip, tick }) => {
        const fillA = colorA ?? theme.accent;
        const fillB = colorB ?? theme.indigo;
        const radius: [number, number, number, number] =
          layout === 'vertical' ? [0, 3, 3, 0] : [3, 3, 0, 0];
        const bars = (
          <>
            <Tooltip {...tooltip} />
            <Legend wrapperStyle={{ fontSize: 11 }} />
            <Bar dataKey="a" name={seriesA} fill={fillA} radius={radius} />
            <Bar dataKey="b" name={seriesB} fill={fillB} radius={radius} />
          </>
        );
        if (layout === 'vertical') {
          return (
            <BarChart
              data={data}
              layout="vertical"
              margin={{ top: 4, right: 12, left: 0, bottom: 0 }}
            >
              <XAxis type="number" tick={tick} allowDecimals={false} />
              <YAxis
                type="category"
                dataKey="label"
                width={116}
                tick={tick}
                tickFormatter={(value: unknown) => truncateChartAxisLabel(value, 15)}
              />
              {bars}
            </BarChart>
          );
        }
        return (
          <BarChart data={data} margin={{ top: 4, right: 8, left: 0, bottom: 4 }}>
            <CartesianGrid strokeDasharray="3 3" stroke={theme.border} />
            <XAxis dataKey="label" tick={tick} />
            <YAxis tick={tick} allowDecimals={false} width={32} />
            {bars}
          </BarChart>
        );
      }}
    </CompactBarShell>
  );
}
