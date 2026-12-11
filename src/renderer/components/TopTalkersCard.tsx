import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useNowMs } from '@/renderer/hooks/useNowMs';
import {
  buildTopTalkers,
  TOP_TALKER_WINDOWS_MIN,
  type TopTalkerVariant,
  type TopTalkerWindowMin,
} from '@/renderer/lib/traffic/topTalkers';

export interface TopTalkersCardProps {
  variant: TopTalkerVariant;
  packets: Parameters<typeof buildTopTalkers>[1];
  getNodeLabel: (key: string) => string;
}

const OPEN_KEY = 'mesh-client:topTalkers:open';

/** Collapsible windowed per-node traffic ranking used above the raw packet log. */
export function TopTalkersCard({ variant, packets, getNodeLabel }: TopTalkersCardProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(OPEN_KEY) === '1';
    } catch (e: unknown) {
      console.debug('[TopTalkersCard] open preference read failed:', e);
      return false;
    }
  });
  const now = useNowMs(open, 30_000);
  const [windowMin, setWindowMin] = useState<TopTalkerWindowMin>(15);
  const [rfOnly, setRfOnly] = useState(true);
  const supportsRfOnly = variant !== 'reticulum';
  const effectiveRfOnly = supportsRfOnly ? rfOnly : false;

  useEffect(() => {
    try {
      localStorage.setItem(OPEN_KEY, open ? '1' : '0');
    } catch (e: unknown) {
      console.debug('[TopTalkersCard] open preference write failed:', e);
    }
  }, [open]);

  const rows = useMemo(
    () =>
      buildTopTalkers(variant, packets, {
        windowMin,
        rfOnly: effectiveRfOnly,
        labelFor: getNodeLabel,
        nowMs: now,
      }),
    [variant, packets, windowMin, effectiveRfOnly, getNodeLabel, now],
  );

  return (
    <div className="border-ink-700 bg-ink-900/40 mb-2 shrink-0 rounded border">
      <button
        type="button"
        className="text-ink-200 hover:bg-ink-800/60 flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs font-medium"
        aria-expanded={open}
        onClick={() => {
          setOpen((value) => !value);
        }}
      >
        <span>{t('topTalkers.title')}</span>
        <span className="text-ink-400 text-2xs">
          {open ? t('topTalkers.hide') : t('topTalkers.show')}
        </span>
      </button>
      {open ? (
        <div className="border-ink-700/80 space-y-2 border-t px-3 py-2">
          <div className="text-2xs flex flex-wrap items-center gap-2">
            <label className="text-ink-400 flex items-center gap-1">
              {t('topTalkers.window')}
              <select
                className="border-ink-600 bg-deep-black text-ink-200 rounded border px-1 py-0.5"
                value={windowMin}
                onChange={(e) => {
                  setWindowMin(Number(e.target.value) as TopTalkerWindowMin);
                }}
              >
                {TOP_TALKER_WINDOWS_MIN.map((value) => (
                  <option key={value} value={value}>
                    {t('topTalkers.minutes', { count: value })}
                  </option>
                ))}
              </select>
            </label>
            {supportsRfOnly ? (
              <label className="text-ink-400 flex items-center gap-1">
                <input
                  type="checkbox"
                  className="accent-brand-green"
                  checked={rfOnly}
                  onChange={(e) => {
                    setRfOnly(e.target.checked);
                  }}
                />
                {t('topTalkers.rfOnly')}
              </label>
            ) : null}
          </div>
          {rows.length === 0 ? (
            <p className="text-ink-400 text-2xs">{t('topTalkers.empty')}</p>
          ) : (
            <table className="text-2xs w-full table-fixed text-left">
              <thead className="text-ink-400">
                <tr>
                  <th className="w-1/2 py-0.5 font-medium">{t('topTalkers.node')}</th>
                  <th className="py-0.5 text-right font-medium">{t('topTalkers.packets')}</th>
                  <th className="py-0.5 text-right font-medium">{t('topTalkers.share')}</th>
                  <th className="py-0.5 text-right font-medium">{t('topTalkers.repeats')}</th>
                  <th className="py-0.5 text-right font-medium">{t('topTalkers.lastHeard')}</th>
                </tr>
              </thead>
              <tbody className="text-ink-200">
                {rows.slice(0, 8).map((row) => (
                  <tr key={row.key} className={row.floodLikely ? 'text-orange-200' : undefined}>
                    <td className="truncate py-0.5" title={row.label}>
                      {row.label}
                      {row.floodLikely ? (
                        <span className="ml-1 rounded bg-orange-900/60 px-1 text-orange-100">
                          {t('topTalkers.flooding')}
                        </span>
                      ) : null}
                    </td>
                    <td className="py-0.5 text-right tabular-nums">{row.packets}</td>
                    <td className="py-0.5 text-right tabular-nums">
                      <div>{Math.round(row.share * 100)}%</div>
                      <div className="bg-ink-800 mt-0.5 h-0.5 w-full">
                        <div
                          className="bg-brand-green h-0.5"
                          style={{ width: `${Math.min(100, Math.round(row.share * 100))}%` }}
                        />
                      </div>
                    </td>
                    <td className="py-0.5 text-right tabular-nums">{row.repeats}</td>
                    <td className="py-0.5 text-right tabular-nums">
                      {t('topTalkers.minutesAgo', {
                        count: Math.max(0, Math.round((now - row.lastTs) / 60_000)),
                      })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="text-muted text-2xs">{t('topTalkers.hint')}</p>
        </div>
      ) : null}
    </div>
  );
}
