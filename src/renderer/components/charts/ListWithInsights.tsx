import type { ReactNode } from 'react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import { useMediaQuery } from '@/renderer/hooks/useMediaQuery';
import { useListInsightsStore } from '@/renderer/stores/listInsightsStore';

/** Same breakpoint as the node/peer detail pane. */
const INSIGHTS_DOCK_QUERY = '(min-width: 1280px)';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface ListWithInsightsProps {
  list: ReactNode;
  /** Chart sections for the rail (only mounted while the rail is shown). */
  insights: ReactNode;
  /**
   * When a node/peer detail pane owns the right column, the docked rail yields space. Charts are
   * hidden for that moment only — `railVisible` is left alone so they return when the detail closes.
   */
  detailPaneOpen?: boolean;
}

/**
 * List | insights rail on wide windows. Sheet overlay on narrow windows. Opening a detail pane
 * temporarily hides charts without clearing the app-wide Show charts preference.
 */
export function ListWithInsights({
  list,
  insights,
  detailPaneOpen = false,
}: ListWithInsightsProps) {
  const { t } = useTranslation();
  const railVisible = useListInsightsStore((s) => s.railVisible);
  const setRailVisible = useListInsightsStore((s) => s.setRailVisible);
  const canDock = useMediaQuery(INSIGHTS_DOCK_QUERY);
  // Detail pane gets the right column; do not promote charts to a sheet (backdrop would steal the
  // selecting click and persist railVisible=false after the detail closes).
  const docked = railVisible && canDock && !detailPaneOpen;
  const asSheet = railVisible && !canDock && !detailPaneOpen;
  const sheetRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!asSheet) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRailVisible(false);
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [asSheet, setRailVisible]);

  useEffect(() => {
    if (!asSheet) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const sheet = sheetRef.current;
    (sheet?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ?? sheet)?.focus();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, [asSheet]);

  return (
    <div className="relative flex h-full min-h-0 w-full min-w-0 gap-0">
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">{list}</div>
      {docked ? (
        <aside
          aria-label={t('charts.insightsRailAria')}
          className="border-ink-800 bg-deep-black flex h-full min-h-0 w-72 shrink-0 flex-col gap-2 overflow-y-auto border-l p-2"
        >
          {insights}
        </aside>
      ) : null}
      {asSheet ? (
        <>
          <button
            type="button"
            tabIndex={-1}
            aria-label={t('charts.insightsClose')}
            className="bg-app-bg/60 absolute inset-0 z-10 cursor-default"
            onClick={() => {
              setRailVisible(false);
            }}
          />
          <div
            ref={sheetRef}
            role="dialog"
            aria-label={t('charts.insightsRailAria')}
            tabIndex={-1}
            className="bg-deep-black shadow-level-4 border-ink-800 absolute inset-y-0 right-0 z-20 flex min-h-0 w-[min(18rem,85%)] flex-col gap-2 overflow-y-auto border-l p-2 outline-none"
          >
            {insights}
          </div>
        </>
      ) : null}
    </div>
  );
}
