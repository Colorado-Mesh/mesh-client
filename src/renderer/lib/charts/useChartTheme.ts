import { useMemo } from 'react';

import {
  type ChartTheme,
  chartTickStyle,
  chartTooltipStyles,
  resolveChartTheme,
} from './chartTheme';

export interface ChartThemeStyles {
  theme: ChartTheme;
  tooltip: ReturnType<typeof chartTooltipStyles>;
  tick: ReturnType<typeof chartTickStyle>;
}

/** Resolve live theme tokens once per mount for recharts axes/tooltips. */
export function useChartTheme(): ChartThemeStyles {
  const theme = useMemo(() => resolveChartTheme(), []);
  const tooltip = useMemo(() => chartTooltipStyles(theme), [theme]);
  const tick = useMemo(() => chartTickStyle(theme), [theme]);
  return { theme, tooltip, tick };
}
