import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ResponsiveContainer } from 'recharts';

export type ChartFrameSize = 'default' | 'compact';

const HEIGHT_PX: Record<ChartFrameSize, number> = {
  default: 180,
  compact: 120,
};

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
 * Shared wrapper for recharts: fixed height ResponsiveContainer, img role, empty state.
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

  return (
    <div className={className}>
      {title != null ? <h3 className="text-ink-300 mb-1 text-sm font-medium">{title}</h3> : null}
      {empty ? (
        <p className="text-muted text-xs" role="status">
          {emptyText}
        </p>
      ) : (
        <div role="img" aria-label={ariaLabel} style={{ width: '100%', height: px }}>
          <ResponsiveContainer width="100%" height="100%">
            {children as React.ReactElement}
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
