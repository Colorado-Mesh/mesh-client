import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { invalidatePlaceLookupCache } from '@/renderer/hooks/usePlaceAt';
import type { BoundaryPackInfo, BoundaryPackPickResult } from '@/shared/geoPlace';

import { formatBytes } from './CustomMapSourcesSection';

type Preview = Extract<BoundaryPackPickResult, { ok: true }>;

const BUTTON_CLASS =
  'bg-secondary-dark border-ink-600 text-ink-200 hover:border-ink-500 w-full rounded border px-2 py-1 text-xs transition-colors disabled:opacity-50';

/** Import/list/remove world-wide offline place-boundary packs (user-supplied data). */
export function OfflinePlaceBoundariesSection() {
  const { t } = useTranslation();
  const [packs, setPacks] = useState<BoundaryPackInfo[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const refreshSeq = useRef(0);

  const refresh = useCallback(async () => {
    const seq = ++refreshSeq.current;
    try {
      const next = await window.electronAPI.geo.boundaryPacks.list();
      if (seq === refreshSeq.current) setPacks(next);
    } catch (e: unknown) {
      console.debug('[OfflinePlaceBoundaries] list failed:', e);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void refresh();
    }, 0);
    return () => {
      window.clearTimeout(timer);
    };
  }, [refresh]);

  const pick = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const result = await window.electronAPI.geo.boundaryPacks.pick();
      if (result.ok) setPreview(result);
      else if (result.code !== 'cancelled') setMessage(t('mapPanel.placeBoundaries.invalid'));
    } catch (e: unknown) {
      console.debug('[OfflinePlaceBoundaries] pick failed:', e);
      setMessage(t('mapPanel.placeBoundaries.invalid'));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (!preview) return;
    setBusy(true);
    setMessage(null);
    try {
      const pack = await window.electronAPI.geo.boundaryPacks.import({
        inspectId: preview.inspectId,
        confirmed: true,
      });
      invalidatePlaceLookupCache();
      await refresh();
      setMessage(t('mapPanel.placeBoundaries.imported', { name: pack.name }));
      setPreview(null);
    } catch (e: unknown) {
      console.debug('[OfflinePlaceBoundaries] import failed:', e);
      setMessage(t('mapPanel.placeBoundaries.invalid'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    try {
      await window.electronAPI.geo.boundaryPacks.remove(id);
      invalidatePlaceLookupCache();
      await refresh();
    } catch (e: unknown) {
      console.debug('[OfflinePlaceBoundaries] remove failed:', e);
    }
  };

  return (
    <div className="border-ink-700 space-y-1.5 border-t pt-2">
      <div className="text-2xs text-ink-400 font-medium">
        {t('mapPanel.placeBoundaries.heading')}
      </div>
      <ul className="space-y-1" aria-label={t('mapPanel.placeBoundaries.listAria')}>
        {packs.map((pack) => (
          <li key={pack.id} className="text-2xs text-ink-300 space-y-0.5">
            <div className="flex items-center justify-between gap-1">
              <span className="min-w-0 truncate">
                {pack.name} · {formatBytes(pack.fileBytes)}
              </span>
              <button
                type="button"
                className="text-2xs border-ink-700 text-ink-300 hover:border-ink-500 shrink-0 rounded border px-1.5 py-0.5"
                aria-label={t('mapPanel.placeBoundaries.removeAria', { name: pack.name })}
                onClick={() => {
                  void remove(pack.id);
                }}
              >
                {t('mapPanel.placeBoundaries.remove')}
              </button>
            </div>
            <div className="text-ink-400">
              {[pack.country, pack.region, pack.datasetYear, `${pack.featureCount}`]
                .filter(Boolean)
                .join(' · ')}
            </div>
            {pack.license ? <div className="text-muted truncate">{pack.license}</div> : null}
            {pack.attribution ? (
              <div className="text-muted truncate" title={pack.attribution}>
                {pack.attribution}
              </div>
            ) : null}
          </li>
        ))}
      </ul>

      {preview ? (
        <div className="text-2xs text-ink-300 space-y-1">
          <p>
            {preview.name}
            {preview.country ? ` · ${preview.country}` : ''}
            {preview.region ? ` · ${preview.region}` : ''}
            {preview.datasetYear ? ` · ${preview.datasetYear}` : ''}
            {' · '}
            {t('mapPanel.placeBoundaries.features', { count: preview.featureCount })}
          </p>
          {preview.attribution ? <p className="text-ink-400">{preview.attribution}</p> : null}
          <div className="flex gap-1">
            <button
              type="button"
              className="flex-1 rounded border border-green-700 bg-green-950/50 px-1 py-0.5 text-green-200 disabled:opacity-50"
              disabled={busy}
              onClick={() => {
                void confirm();
              }}
            >
              {t('mapPanel.placeBoundaries.importConfirm')}
            </button>
            <button
              type="button"
              className="border-ink-600 flex-1 rounded border px-1 py-0.5"
              onClick={() => {
                setPreview(null);
              }}
            >
              {t('mapPanel.placeBoundaries.cancel')}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className={BUTTON_CLASS}
          disabled={busy}
          onClick={() => {
            void pick();
          }}
        >
          {t('mapPanel.placeBoundaries.import')}
        </button>
      )}
      <p className="text-2xs text-ink-400">{t('mapPanel.placeBoundaries.note')}</p>
      {message ? <p className="text-2xs text-ink-400">{message}</p> : null}
    </div>
  );
}
