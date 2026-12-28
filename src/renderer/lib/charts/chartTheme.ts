/**
 * Theme tokens for recharts. Prefer CSS custom properties at runtime so charts
 * follow App → Appearance; fall back to DEFAULT_THEME_COLORS for jsdom/axe.
 */

import { DEFAULT_THEME_COLORS } from '../themeColors';

export interface ChartTheme {
  /** Axis and grid tick fill. */
  muted: string;
  /** Axis label / primary chart text. */
  ink: string;
  /** Tooltip / card background. */
  surface: string;
  /** Tooltip and grid border. */
  border: string;
  /** Primary series fill/stroke (accent). */
  accent: string;
  /** Secondary series (success green). */
  success: string;
  /** Warning / elevated series. */
  warning: string;
  /** Danger / offline series. */
  danger: string;
  /** Tertiary indigo series. */
  indigo: string;
}

const FALLBACK: ChartTheme = {
  muted: DEFAULT_THEME_COLORS.muted,
  ink: '#e2e8f0',
  surface: DEFAULT_THEME_COLORS.deepBlack,
  border: DEFAULT_THEME_COLORS.secondaryDark,
  accent: DEFAULT_THEME_COLORS.brandGreen,
  success: '#4ade80',
  warning: '#fb923c',
  danger: '#f87171',
  indigo: '#818cf8',
};

function readCssVar(name: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

/** Resolve chart colors from CSS vars (live theme) with static fallbacks. */
export function resolveChartTheme(): ChartTheme {
  return {
    muted: readCssVar('--color-muted', FALLBACK.muted),
    ink: readCssVar('--color-ink-200', FALLBACK.ink),
    surface: readCssVar('--color-deep-black', FALLBACK.surface),
    border: readCssVar('--color-ink-700', FALLBACK.border),
    accent: readCssVar('--color-brand-green', FALLBACK.accent),
    success: FALLBACK.success,
    warning: FALLBACK.warning,
    danger: FALLBACK.danger,
    indigo: FALLBACK.indigo,
  };
}

/** Keep chart tooltips above later positioned settings sections. */
const CHART_TOOLTIP_Z_INDEX = 50;

/** Shared recharts Tooltip / axis style objects from a resolved theme. */
export function chartTooltipStyles(theme: ChartTheme = resolveChartTheme()) {
  return {
    contentStyle: {
      backgroundColor: theme.surface,
      border: `1px solid ${theme.border}`,
      borderRadius: 6,
    },
    labelStyle: { color: theme.ink },
    itemStyle: { color: theme.muted },
    wrapperStyle: { zIndex: CHART_TOOLTIP_Z_INDEX },
  };
}

export function chartTickStyle(theme: ChartTheme = resolveChartTheme()) {
  return { fill: theme.muted, fontSize: 11 };
}

/**
 * Keep vertical BarChart Y-axis category labels on a single line so Recharts `<Text>`
 * does not wrap long node/repeater names onto colliding multi-line rows.
 */
export function truncateChartAxisLabel(value: unknown, maxChars = 15): string {
  const raw = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  const text = raw.trim();
  if (text.length <= maxChars) return text;
  if (maxChars <= 1) return '…';
  return `${text.slice(0, maxChars - 1).trimEnd()}…`;
}
