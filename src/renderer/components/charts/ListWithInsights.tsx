import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useListInsightsStore } from '@/renderer/stores/listInsightsStore';

/** Hosts narrower than this cannot spare the docked rail (Nomad list column, phone widths). */
export const LIST_INSIGHTS_DOCK_MIN_WIDTH_PX = 640;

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
 * List | insights rail. The rail docks beside the list whenever Show charts is on and the host is
 * wide enough to spare it; a detail pane or a narrow container (Nomad's 288 px list column, phone
 * widths) hides the dock without clearing the preference. (A sheet/backdrop was removed — it stole
 * the node-select click and persisted charts off.)
 */
export function ListWithInsights({
  list,
  insights,
  detailPaneOpen = false,
}: ListWithInsightsProps) {
  const { t } = useTranslation();
  const railVisible = useListInsightsStore((s) => s.railVisible);
  const hostRef = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = (width: number) => {
      setNarrow(width > 0 && width < LIST_INSIGHTS_DOCK_MIN_WIDTH_PX);
    };
    update(el.getBoundingClientRect().width);
    const ro = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      update(width);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, []);

  const docked = railVisible && !detailPaneOpen && !narrow;

  return (
    <div
      ref={hostRef}
      data-list-insights-host=""
      data-list-insights-narrow={narrow ? '' : undefined}
      className="relative flex h-full min-h-0 w-full min-w-0 gap-0"
    >
      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">{list}</div>
      {docked ? (
        <aside
          aria-label={t('charts.insightsRailAria')}
          data-list-insights=""
          className="border-ink-800 bg-deep-black flex h-full min-h-0 w-72 max-w-[45%] shrink-0 flex-col gap-2 overflow-y-auto border-l p-2"
        >
          {insights}
        </aside>
      ) : null}
    </div>
  );
}
