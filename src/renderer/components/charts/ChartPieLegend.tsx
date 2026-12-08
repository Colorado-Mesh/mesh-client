export interface ChartPieLegendItem {
  name: string;
  value: number;
  fill: string;
}

export interface ChartPieLegendProps {
  items: readonly ChartPieLegendItem[];
  /** Optional accessible name for the legend list. */
  ariaLabel?: string;
}

/**
 * Always-visible color key for pie/donut slices (names + counts), so readers do not rely on
 * tooltip hover alone — important on touch and in the narrow insights rail.
 */
export function ChartPieLegend({ items, ariaLabel }: ChartPieLegendProps) {
  const visible = items.filter((row) => row.value > 0);
  if (visible.length === 0) return null;
  return (
    <ul aria-label={ariaLabel} className="mt-1.5 flex flex-col gap-0.5">
      {visible.map((row) => (
        <li key={row.name} className="flex min-w-0 items-center gap-1.5 text-xs">
          <span
            aria-hidden
            className="size-2.5 shrink-0 rounded-sm"
            style={{ backgroundColor: row.fill }}
          />
          <span className="text-ink-200 min-w-0 flex-1 truncate">{row.name}</span>
          <span className="text-muted shrink-0 font-mono tabular-nums">{row.value}</span>
        </li>
      ))}
    </ul>
  );
}
