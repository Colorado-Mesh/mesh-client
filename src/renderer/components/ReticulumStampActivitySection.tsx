import { useTranslation } from 'react-i18next';

import type { Translate } from '@/renderer/lib/translateTypes';

import { useReticulumStampActivityStore } from '../stores/reticulumStampActivityStore';

export interface ReticulumStampCounters {
  announces_dropped_no_stamp?: number;
  announces_dropped_low_stamp?: number;
  path_requests_dropped_no_stamp?: number;
  path_requests_dropped_low_stamp?: number;
  link_requests_refused_low_stamp?: number;
}

export interface ReticulumStampDiagnosticsSnapshot {
  recent?: unknown[];
  counters?: ReticulumStampCounters | null;
}

function formatEntry(
  entry: ReturnType<typeof useReticulumStampActivityStore.getState>['recent'][number],
  t: Translate,
): string {
  if (entry.source === 'lxmf') {
    return t('reticulumStamps.entryLxmf', {
      phase: entry.phase,
      work: entry.workKind ?? 'stamp',
      id: (entry.workId ?? '').slice(0, 12),
      elapsed: entry.elapsedMs != null ? `${Math.round(entry.elapsedMs)}ms` : '',
    });
  }
  return t('reticulumStamps.entryReticulum', {
    phase: entry.phase,
    category: entry.category,
    destination: (entry.destinationHash ?? '').slice(0, 12),
    elapsed: entry.elapsedMs != null ? `${Math.round(entry.elapsedMs)}ms` : '',
  });
}

export function ReticulumStampActivitySection({
  diagnostics,
}: {
  diagnostics: ReticulumStampDiagnosticsSnapshot | null;
}) {
  const { t } = useTranslation();
  const active = useReticulumStampActivityStore((s) => s.active);
  const recent = useReticulumStampActivityStore((s) => s.recent);
  const activeList = Object.values(active);
  const counters = diagnostics?.counters ?? null;
  const droppedTotal = counters
    ? (counters.announces_dropped_no_stamp ?? 0) +
      (counters.announces_dropped_low_stamp ?? 0) +
      (counters.path_requests_dropped_no_stamp ?? 0) +
      (counters.path_requests_dropped_low_stamp ?? 0) +
      (counters.link_requests_refused_low_stamp ?? 0)
    : null;

  return (
    <section
      className="border-ink-700 rounded-lg border p-3 text-xs"
      aria-label={t('reticulumStamps.title')}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-ink-100 font-semibold">{t('reticulumStamps.title')}</h3>
        {activeList.length > 0 ? (
          <span className="text-orange-300" role="status">
            {t('reticulumStamps.activeStatus', { count: activeList.length })}
          </span>
        ) : (
          <span className="text-muted">{t('reticulumStamps.idleStatus')}</span>
        )}
      </div>
      {droppedTotal != null && (
        <p className="text-muted mt-1">
          {t('reticulumStamps.droppedCounters', {
            dropped: droppedTotal,
            linkRefused: counters?.link_requests_refused_low_stamp ?? 0,
          })}
        </p>
      )}
      {activeList.length > 0 && (
        <ul className="mt-2 space-y-0.5" aria-label={t('reticulumStamps.activeLabel')}>
          {activeList.map((entry) => (
            <li key={entry.id} className="text-orange-200">
              {t('reticulumStamps.activeItem', {
                source: entry.source,
                category: entry.category,
                detail:
                  entry.source === 'lxmf'
                    ? `${entry.workKind ?? 'stamp'} ${(entry.workId ?? '').slice(0, 12)}`
                    : (entry.destinationHash ?? '').slice(0, 12),
              })}
            </li>
          ))}
        </ul>
      )}
      {recent.length > 0 && (
        <ul
          className="text-ink-400 mt-2 max-h-32 space-y-0.5 overflow-auto"
          aria-label={t('reticulumStamps.recentLabel')}
        >
          {recent.slice(0, 10).map((entry) => (
            <li key={entry.id}>{formatEntry(entry, t)}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
