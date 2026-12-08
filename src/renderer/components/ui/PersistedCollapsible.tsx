import type { ReactNode } from 'react';
import { useId } from 'react';

import { DetailsChevron } from '@/renderer/lib/icons/detailsChevron';
import { useListInsightsStore } from '@/renderer/stores/listInsightsStore';

export interface PersistedCollapsibleProps {
  /** Stable id shared across protocols (e.g. `fleet.status`). */
  sectionId: string;
  title: ReactNode;
  children: ReactNode;
  /** Optional summary shown when collapsed (e.g. "42 online"). */
  summary?: ReactNode;
  className?: string;
  bodyClassName?: string;
  /** When false, children are not mounted (skip chart work). Default true when open. */
  keepMountedWhenCollapsed?: boolean;
}

/**
 * Controlled disclosure whose open state is remembered app-wide via listInsightsStore.
 * Section ids are protocol-agnostic so collapsing one protocol collapses all.
 */
export function PersistedCollapsible({
  sectionId,
  title,
  children,
  summary,
  className,
  bodyClassName,
  keepMountedWhenCollapsed = false,
}: PersistedCollapsibleProps) {
  const panelId = useId();
  const collapsed = useListInsightsStore((s) => s.collapsedSections[sectionId]);
  const setSectionCollapsed = useListInsightsStore((s) => s.setSectionCollapsed);
  const open = !collapsed;

  return (
    <div
      className={`group bg-deep-black border-secondary-dark rounded-lg border ${className ?? ''}`}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        className="text-muted hover:bg-ink-800/40 flex w-full cursor-pointer list-none items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm font-medium"
        onClick={() => {
          setSectionCollapsed(sectionId, open);
        }}
      >
        <span className="flex min-w-0 flex-col items-start gap-0.5 text-left">
          <span className="text-ink-200">{title}</span>
          {!open && summary != null ? (
            <span className="text-muted text-xs font-normal">{summary}</span>
          ) : null}
        </span>
        <DetailsChevron
          className={`text-muted h-4 w-4 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open || keepMountedWhenCollapsed ? (
        <div
          id={panelId}
          hidden={!open}
          className={`border-ink-700 space-y-2 border-t px-3 pt-2 pb-3 ${bodyClassName ?? ''}`}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}
