import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { getCrisisLog, listCrisisLogEntries } from '@/renderer/lib/map/crisisLog';
import { useMapLayerStore } from '@/renderer/stores/mapLayerStore';

import { MAP_CONTROL_CLASS, MAP_OVERLAY_PANEL_CLASS } from './mapControlClasses';

/**
 * Crisis-mode banner and local note log. Enabling crisis mode never sends RF.
 */
export function CrisisModeChrome(): React.JSX.Element {
  const { t } = useTranslation();
  const setCrisisMode = useMapLayerStore((s) => s.setCrisisMode);
  const [note, setNote] = useState('');
  const [tick, setTick] = useState(0);
  const log = getCrisisLog();

  return (
    <>
      <div
        className="pointer-events-none absolute inset-0 z-[450] rounded-lg border-4 border-red-600"
        aria-hidden
      />
      <div
        className="absolute top-3 left-3 z-[1000] max-w-sm"
        role="status"
        aria-label={t('mapPanel.crisisBannerAria')}
      >
        <div className={`${MAP_OVERLAY_PANEL_CLASS} border-red-700 bg-red-950/95 text-red-50`}>
          <p className="text-xs font-medium">{t('mapPanel.crisisBanner')}</p>
          <div className="mt-2 flex flex-wrap gap-1">
            <button
              type="button"
              className={MAP_CONTROL_CLASS}
              aria-label={t('mapPanel.layerCrisisMode')}
              onClick={() => {
                setCrisisMode(false);
              }}
            >
              {t('common.close')}
            </button>
            <button
              type="button"
              className={MAP_CONTROL_CLASS}
              aria-label={t('mapPanel.crisisExportAria')}
              onClick={() => {
                void navigator.clipboard?.writeText(log.exportJson()).catch((err: unknown) => {
                  console.debug('[CrisisModeChrome] clipboard failed:', err);
                });
              }}
            >
              {t('mapPanel.crisisExport')}
            </button>
          </div>
          <label className="mt-2 flex flex-col gap-1 text-xs">
            <span className="sr-only">{t('mapPanel.crisisNotePlaceholder')}</span>
            <input
              className="bg-ink-900 border-ink-600 rounded-control text-ink-100 border px-2 py-1"
              value={note}
              placeholder={t('mapPanel.crisisNotePlaceholder')}
              aria-label={t('mapPanel.crisisNotePlaceholder')}
              onChange={(e) => {
                setNote(e.target.value);
              }}
            />
          </label>
          <button
            type="button"
            className={`${MAP_CONTROL_CLASS} mt-1`}
            aria-label={t('mapPanel.crisisNoteAddAria')}
            onClick={() => {
              if (!note.trim()) return;
              log.append(note.trim());
              setNote('');
              setTick((n) => n + 1);
            }}
          >
            {t('mapPanel.crisisNoteAdd')}
          </button>
          <ul className="text-2xs mt-2 max-h-24 space-y-0.5 overflow-y-auto" data-tick={tick}>
            {listCrisisLogEntries()
              .slice(-8)
              .map((entry) => (
                <li key={entry.id} className="text-red-100/90">
                  {new Date(entry.at).toLocaleTimeString()} — {entry.text}
                </li>
              ))}
          </ul>
        </div>
      </div>
    </>
  );
}
