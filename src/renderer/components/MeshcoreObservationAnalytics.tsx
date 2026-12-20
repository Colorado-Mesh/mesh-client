import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { RxPacketEntry } from '@/renderer/lib/meshcore/meshcoreHookTypes';
import {
  buildMeshcoreObservationAnalytics,
  type MeshcoreObservationCountRow,
} from '@/renderer/lib/meshcoreObservationAnalytics';
import type { MeshNode } from '@/renderer/lib/types';

import { asAppTranslationKey } from '../lib/i18nKeys';

type WindowKey = '5m' | '15m' | '60m';
const WINDOW_MS: Record<WindowKey, number> = {
  '5m': 5 * 60 * 1000,
  '15m': 15 * 60 * 1000,
  '60m': 60 * 60 * 1000,
};
const WINDOW_KEYS: Record<WindowKey, string> = {
  '5m': 'meshAnalytics.window5m',
  '15m': 'meshAnalytics.window15m',
  '60m': 'meshAnalytics.window60m',
};

function Bars({ rows, empty }: { rows: MeshcoreObservationCountRow[]; empty: string }) {
  if (rows.length === 0) return <p className="text-muted text-xs">{empty}</p>;
  return (
    <ul className="space-y-1">
      {rows.map((row) => (
        <li key={row.key} className="text-2xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-ink-200 truncate">{row.key}</span>
            <span className="text-muted shrink-0 font-mono">
              {row.count} · {row.share.toFixed(0)}%
            </span>
          </div>
          <div className="bg-ink-800 mt-0.5 h-1 overflow-hidden rounded">
            <div
              className="bg-brand-green h-full"
              style={{ width: `${Math.max(2, row.share)}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

export interface MeshcoreObservationAnalyticsProps {
  packets: readonly RxPacketEntry[];
  nodes: ReadonlyMap<number, MeshNode>;
  ourPosition?: { lat: number; lon: number } | null;
}

/**
 * Desktop view of the WADAMESH radio-observation apps (traffic mix, hops, hashes, packet
 * sizes, talkers, adverts, repeaters heard, links/backbone, route flap, SNR, DX).
 */
export function MeshcoreObservationAnalytics({
  packets,
  nodes,
  ourPosition,
}: MeshcoreObservationAnalyticsProps) {
  const { t } = useTranslation();
  const [windowKey, setWindowKey] = useState<WindowKey>('15m');
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 15_000);
    return () => {
      window.clearInterval(timer);
    };
  }, []);
  const analytics = useMemo(() => {
    let latestPacketTs = now;
    for (const packet of packets) {
      if (packet.ts > latestPacketTs) latestPacketTs = packet.ts;
    }
    return buildMeshcoreObservationAnalytics({
      packets,
      nowMs: latestPacketTs,
      windowMs: WINDOW_MS[windowKey],
      nodes,
      ourPosition,
      unknownTypeLabel: t('common.unknown'),
    });
  }, [nodes, now, ourPosition, packets, t, windowKey]);
  const label = (nodeId: number): string => {
    const node = nodes.get(nodeId);
    return node?.long_name?.trim() || node?.short_name?.trim() || `0x${nodeId.toString(16)}`;
  };
  const empty = t('meshAnalytics.empty');

  return (
    <section
      aria-label={t('meshAnalytics.heading')}
      className="bg-deep-black border-ink-800 mt-4 space-y-3 rounded-xl border p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-ink-100 text-sm font-semibold">{t('meshAnalytics.heading')}</h3>
          <p className="text-muted text-xs">{t('meshAnalytics.intro')}</p>
        </div>
        <div className="flex gap-1" role="group" aria-label={t('meshAnalytics.windowAria')}>
          {(['5m', '15m', '60m'] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={windowKey === value}
              onClick={() => {
                setWindowKey(value);
              }}
              className={`rounded px-2 py-1 text-xs ${
                windowKey === value
                  ? 'bg-ink-700 text-ink-100'
                  : 'text-muted hover:bg-ink-800 hover:text-ink-100'
              }`}
            >
              {t(asAppTranslationKey(WINDOW_KEYS[value]))}
            </button>
          ))}
        </div>
      </div>
      <p className="text-ink-300 text-xs" role="status">
        {t('meshAnalytics.summary', {
          total: analytics.total,
          flood: analytics.floodCount,
          direct: analytics.directCount,
        })}
      </p>
      {analytics.total === 0 ? (
        <p className="text-muted text-xs">{empty}</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <div>
            <h4 className="text-ink-300 mb-1 text-xs font-semibold">
              {t('meshAnalytics.trafficMix')}
            </h4>
            <Bars rows={analytics.trafficMix} empty={empty} />
          </div>
          <div>
            <h4 className="text-ink-300 mb-1 text-xs font-semibold">{t('meshAnalytics.hops')}</h4>
            <Bars rows={analytics.hops} empty={empty} />
          </div>
          <div>
            <h4 className="text-ink-300 mb-1 text-xs font-semibold">
              {t('meshAnalytics.hashSizes')}
            </h4>
            <Bars rows={analytics.hashSizes} empty={empty} />
          </div>
          <div>
            <h4 className="text-ink-300 mb-1 text-xs font-semibold">
              {t('meshAnalytics.packetSizes')}
            </h4>
            <Bars rows={analytics.packetSizes} empty={empty} />
          </div>
          <div>
            <h4 className="text-ink-300 mb-1 text-xs font-semibold">
              {t('meshAnalytics.talkers')}
            </h4>
            {analytics.talkers.length === 0 ? (
              <p className="text-muted text-xs">{empty}</p>
            ) : (
              <ul className="text-2xs space-y-0.5">
                {analytics.talkers.map((row) => (
                  <li key={row.nodeId} className="flex justify-between gap-2">
                    <span className="text-ink-200 truncate">{label(row.nodeId)}</span>
                    <span className="text-muted font-mono">
                      {t('meshAnalytics.talkerSummary', {
                        count: row.count,
                        flood: t('meshAnalytics.floodCount', { count: row.floodCount }),
                      })}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h4 className="text-ink-300 mb-1 text-xs font-semibold">
              {t('meshAnalytics.repeatersHeard')}
            </h4>
            {analytics.repeatersHeard.length === 0 ? (
              <p className="text-muted text-xs">{t('meshAnalytics.repeatersNeedKeys')}</p>
            ) : (
              <ul className="text-2xs space-y-0.5">
                {analytics.repeatersHeard.map((row) => (
                  <li key={row.nodeId} className="flex justify-between gap-2">
                    <span className="text-ink-200 truncate">{label(row.nodeId)}</span>
                    <span className="text-muted font-mono">{row.count}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h4 className="text-ink-300 mb-1 text-xs font-semibold">
              {t('meshAnalytics.adverts')}
            </h4>
            {analytics.adverts.length === 0 ? (
              <p className="text-muted text-xs">{empty}</p>
            ) : (
              <ul className="text-2xs space-y-0.5">
                {analytics.adverts.map((row) => (
                  <li key={`${row.nodeId}:${row.name}`} className="flex justify-between gap-2">
                    <span className="text-ink-200 truncate">{row.name}</span>
                    <span className="text-muted shrink-0 font-mono">
                      {t('meshAnalytics.advertSummary', {
                        count: row.count,
                        hops: t('meshAnalytics.hopsCount', { count: row.hops }),
                        snr: Number.isFinite(row.snr) ? row.snr.toFixed(1) : '—',
                      })}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h4 className="text-ink-300 mb-1 text-xs font-semibold">{t('meshAnalytics.links')}</h4>
            {analytics.links.length === 0 ? (
              <p className="text-muted text-xs">{empty}</p>
            ) : (
              <ul className="text-2xs space-y-0.5">
                {analytics.links.map((row) => (
                  <li key={`${row.from}>${row.to}`} className="flex justify-between gap-2">
                    <span className="text-ink-200 truncate">
                      {label(row.from)} → {label(row.to)}
                    </span>
                    <span className="text-muted font-mono">{row.count}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h4 className="text-ink-300 mb-1 text-xs font-semibold">
              {t('meshAnalytics.backbone')}
            </h4>
            {analytics.backbone.length === 0 ? (
              <p className="text-muted text-xs">{empty}</p>
            ) : (
              <ul className="text-2xs space-y-0.5">
                {analytics.backbone.map((row) => (
                  <li key={row.nodeId} className="flex justify-between gap-2">
                    <span className="text-ink-200 truncate">{label(row.nodeId)}</span>
                    <span className="text-muted font-mono">{row.count}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h4 className="text-ink-300 mb-1 text-xs font-semibold">
              {t('meshAnalytics.routeFlap')}
            </h4>
            {analytics.routeFlap.length === 0 ? (
              <p className="text-muted text-xs">{empty}</p>
            ) : (
              <ul className="text-2xs space-y-0.5">
                {analytics.routeFlap.map((row) => (
                  <li key={row.nodeId} className="flex justify-between gap-2">
                    <span className="text-ink-200 truncate">{label(row.nodeId)}</span>
                    <span className="text-muted font-mono">{row.routeChanges}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h4 className="text-ink-300 mb-1 text-xs font-semibold">
              {t('meshAnalytics.signals')}
            </h4>
            {analytics.signals.length === 0 ? (
              <p className="text-muted text-xs">{empty}</p>
            ) : (
              <ul className="text-2xs space-y-0.5">
                {analytics.signals.map((row) => (
                  <li key={row.nodeId} className="flex justify-between gap-2">
                    <span className="text-ink-200 truncate">{label(row.nodeId)}</span>
                    <span className="text-muted font-mono">
                      {row.latest.toFixed(1)} dB ({row.min.toFixed(1)}…{row.max.toFixed(1)})
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <h4 className="text-ink-300 mb-1 text-xs font-semibold">{t('meshAnalytics.dx')}</h4>
            {analytics.dx.length === 0 ? (
              <p className="text-muted text-xs">{t('meshAnalytics.dxUnavailable')}</p>
            ) : (
              <ul className="text-2xs space-y-0.5">
                {analytics.dx.map((row) => (
                  <li key={row.nodeId} className="flex justify-between gap-2">
                    <span className="text-ink-200 truncate">{label(row.nodeId)}</span>
                    <span className="text-muted font-mono">
                      {row.distanceKm.toFixed(1)} km ·{' '}
                      {Number.isFinite(row.snr) ? `${row.snr.toFixed(1)} dB` : '—'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
