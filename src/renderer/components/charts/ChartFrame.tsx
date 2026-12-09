import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ResponsiveContainer } from 'recharts';

export type ChartFrameSize = 'default' | 'compact';

const HEIGHT_PX: Record<ChartFrameSize, number> = {
  default: 180,
  compact: 120,
};

interface MeasuredChartSize {
  width: number;
  height: number;
}

export interface ChartFrameProps {
  /** Accessible name for the chart image role. */
  ariaLabel: string;
  children: ReactNode;
  size?: ChartFrameSize;
  /** Override height in px (e.g. vertical bar lists). */
  height?: number;
  /** When true, show the empty-state message instead of children. */
  empty?: boolean;
  emptyMessage?: string;
  className?: string;
  /** Optional title above the chart. */
  title?: ReactNode;
}

/**
 * Shared wrapper for recharts: fixed height container, img role, empty state.
 * Defers mounting ResponsiveContainer until the container has non-zero layout dimensions so
 * hidden/collapsed panels never flood logs with Recharts width(0)/height(0) warnings.
 */
export function ChartFrame({
  ariaLabel,
  children,
  size = 'default',
  height,
  empty = false,
  emptyMessage,
  className,
  title,
}: ChartFrameProps) {
  const { t } = useTranslation();
  const px = height ?? HEIGHT_PX[size];
  const emptyText = emptyMessage ?? t('charts.empty');
  const containerRef = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<MeasuredChartSize | null>(null);

  useEffect(() => {
    if (empty) return;
    const el = containerRef.current;
    if (!el) return;
    const update = (width: number, heightPx: number) => {
      const nextWidth = Math.floor(width);
      const nextHeight = Math.floor(heightPx);
      setMeasured((prev) => {
        if (nextWidth <= 0 || nextHeight <= 0) {
          return prev === null ? prev : null;
        }
        if (prev?.width === nextWidth && prev.height === nextHeight) {
          return prev;
        }
        return { width: nextWidth, height: nextHeight };
      });
    };
    const rect = el.getBoundingClientRect();
    update(rect.width, rect.height);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      update(entry.contentRect.width, entry.contentRect.height);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, [empty, px]);

  return (
    <div className={className}>
      {title != null ? <h3 className="text-ink-300 mb-1 text-sm font-medium">{title}</h3> : null}
      {empty ? (
        <p className="text-muted text-xs" role="status">
          {emptyText}
        </p>
      ) : (
        <div
          ref={containerRef}
          role="img"
          aria-label={ariaLabel}
          style={{ width: '100%', height: px }}
        >
          {measured ? (
            <ResponsiveContainer width={measured.width} height={measured.height}>
              {children as React.ReactElement}
            </ResponsiveContainer>
          ) : null}
        </div>
      )}
    </div>
  );
}
