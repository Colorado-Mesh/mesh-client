import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useNowMs } from '@/renderer/hooks/useNowMs';
import {
  buildWatchedNodesGlance,
  type WatchedPacketObservation,
} from '@/renderer/lib/map/buildWatchedNodesGlance';
import type { MeshNode } from '@/renderer/lib/types';
import { useWatchedNodesStore } from '@/renderer/stores/watchedNodesStore';

import { MAP_CHIP_CLASS, MAP_OVERLAY_PANEL_CLASS } from './mapControlClasses';

export function WatchedNodesGlanceChrome({
  nodes,
  observations,
  staleThresholdMs,
  offlineThresholdMs,
  onNodeClick,
}: {
  nodes: ReadonlyMap<number, MeshNode>;
  observations: readonly WatchedPacketObservation[];
  staleThresholdMs?: number;
  offlineThresholdMs?: number;
  onNodeClick?: (nodeId: number) => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const nowMs = useNowMs(true, 60_000);
  const watchedNodeIds = useWatchedNodesStore((s) => s.watchedNodeIds);
  const rows = useMemo(
    () =>
      buildWatchedNodesGlance({
        watchedNodeIds,
        nodes,
        observations,
        nowMs: nowMs || undefined,
        staleThresholdMs,
        offlineThresholdMs,
      }),
    [watchedNodeIds, nodes, observations, nowMs, staleThresholdMs, offlineThresholdMs],
  );
  const quietCount = rows.filter((r) => r.status === 'quiet' || r.status === 'offline').length;

  return (
    <div className="relative flex flex-col items-end gap-2">
      <button
        type="button"
        className={MAP_CHIP_CLASS}
        aria-label={t('mapPanel.watchedGlance.chipAria', { count: rows.length })}
        aria-expanded={open}
        title={t('mapPanel.watchedGlance.chipHint')}
        onClick={() => {
          setOpen((v) => !v);
        }}
      >
        <span className="font-medium">{t('mapPanel.watchedGlance.chipLabel')}</span>
        <span>{rows.length}</span>
        {quietCount > 0 ? (
          <span className="text-orange-400">
            {t('mapPanel.watchedGlance.quietCount', { count: quietCount })}
          </span>
        ) : null}
      </button>
      {open ? (
        <div
          className={`${MAP_OVERLAY_PANEL_CLASS} w-64`}
          role="region"
          aria-label={t('mapPanel.watchedGlance.panelAria')}
        >
          {rows.length === 0 ? (
            <p className="text-muted text-xs">{t('mapPanel.watchedGlance.empty')}</p>
          ) : (
            <ul className="space-y-1.5">
              {rows.map((row) => (
                <li key={row.nodeId}>
                  <button
                    type="button"
                    className="hover:bg-ink-800 rounded-control flex w-full items-center justify-between gap-2 px-1.5 py-1 text-left text-xs"
                    aria-label={t('mapPanel.watchedGlance.rowAria', {
                      name: row.name,
                      status: t(`mapPanel.watchedGlance.status.${row.status}`),
                      packets: row.packetsToday,
                    })}
                    onClick={() => {
                      onNodeClick?.(row.nodeId);
                      setOpen(false);
                    }}
                  >
                    <span className="min-w-0 truncate font-medium">{row.name}</span>
                    <span className="text-muted shrink-0">
                      {t('mapPanel.watchedGlance.packetsToday', { count: row.packetsToday })}
                    </span>
                    <span
                      className={
                        row.status === 'online'
                          ? 'text-green-400'
                          : row.status === 'quiet'
                            ? 'text-orange-400'
                            : 'text-muted'
                      }
                    >
                      {t(`mapPanel.watchedGlance.status.${row.status}`)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
