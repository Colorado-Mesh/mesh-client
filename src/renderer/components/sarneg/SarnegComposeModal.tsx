import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { buttonClassName } from '@/renderer/components/ui/Button';
import { TEXTAREA_BOX_CLASS } from '@/renderer/components/ui/formClasses';
import { useModalFocusTrap } from '@/renderer/hooks/useModalFocusTrap';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { encodeSarneg } from '@/renderer/lib/sarneg/codec';
import { formatSardotPlain } from '@/renderer/lib/sarneg/sardot';
import { useSarnegStore } from '@/renderer/stores/sarnegStore';

export interface SarnegComposeModalProps {
  open: boolean;
  onClose: () => void;
  /** Insert encoded wire text into the composer draft (does not send). */
  onPutInMessage: (wire: string) => void;
  resolveShareLocation?: () => Promise<{ lat: number; lon: number } | null>;
  onOpenSettings?: () => void;
  /** Per-chat license guard — do not read the shared store (multi-protocol race). */
  licensedBlocked?: boolean;
}

export function SarnegComposeModal({
  open,
  onClose,
  onPutInMessage,
  resolveShareLocation,
  onOpenSettings,
  licensedBlocked = false,
}: SarnegComposeModalProps) {
  const { t } = useTranslation();
  const [plain, setPlain] = useState('');
  const panelRef = useRef<HTMLDivElement>(null);
  const word = useSarnegStore((s) => s.wordForNow());
  const keepGridZoneInClear = useSarnegStore((s) => s.keepGridZoneInClear);
  const sendWithoutTag = useSarnegStore((s) => s.sendWithoutTag);
  const sardotOrigin = useSarnegStore((s) => s.sardotOrigin);
  const isLicensedBlocked = licensedBlocked;
  const { suppressRestoreFocus } = useModalFocusTrap(panelRef, onClose, { enabled: open });

  const preview = useMemo(() => {
    if (!word || plain.trim() === '') return '';
    try {
      return encodeSarneg(plain, {
        word,
        includeTag: !sendWithoutTag,
        keepGridZoneInClear,
      });
    } catch (e: unknown) {
      console.debug('[SarnegComposeModal] encode catch: ' + errLikeToLogString(e));
      return '';
    }
  }, [keepGridZoneInClear, plain, sendWithoutTag, word]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('sarneg.compose.title')}
        className="border-ink-700 bg-app-bg rounded-modal shadow-level-3 max-h-[90vh] w-full max-w-lg overflow-y-auto border p-4"
      >
        <h2 className="text-ink-100 mb-3 text-base font-semibold">{t('sarneg.compose.title')}</h2>

        {isLicensedBlocked ? (
          <p className="mb-3 text-sm text-orange-200">{t('sarneg.licensedDisabled')}</p>
        ) : null}

        {!word && !isLicensedBlocked ? (
          <div className="mb-3 space-y-2">
            <p className="text-sm text-orange-200">{t('sarneg.compose.needWord')}</p>
            {onOpenSettings ? (
              <button
                type="button"
                className={buttonClassName('secondary', 'sm')}
                aria-label={t('sarneg.compose.openSettings')}
                onClick={() => {
                  suppressRestoreFocus();
                  onOpenSettings();
                }}
              >
                {t('sarneg.compose.openSettings')}
              </button>
            ) : null}
          </div>
        ) : null}

        <label className="text-ink-300 mb-1 block text-sm" htmlFor="sarneg-compose-plain">
          {t('sarneg.compose.plain')}
        </label>
        <textarea
          id="sarneg-compose-plain"
          value={plain}
          disabled={isLicensedBlocked || !word}
          aria-label={t('sarneg.compose.plain')}
          onChange={(e) => {
            setPlain(e.target.value);
          }}
          className={`${TEXTAREA_BOX_CLASS} mb-3 min-h-24 w-full`}
        />

        <div className="mb-3 flex flex-wrap gap-2">
          <button
            type="button"
            className={buttonClassName('secondary', 'sm')}
            disabled={isLicensedBlocked || !word || !resolveShareLocation}
            aria-label={t('sarneg.compose.addPosition')}
            title={!resolveShareLocation ? t('sarneg.compose.needPosition') : undefined}
            onClick={() => {
              if (!resolveShareLocation) return;
              void resolveShareLocation().then((pos) => {
                if (!pos) return;
                // Emit compact coordinates without an OSM URL so recipients never trigger
                // automatic HTTPS link-preview fetches that leak encoded coordinates.
                const line = `${pos.lat.toFixed(5)}, ${pos.lon.toFixed(5)}`;
                setPlain((prev) => (prev.trim() ? `${prev.trim()}\n${line}` : line));
              });
            }}
          >
            {t('sarneg.compose.addPosition')}
          </button>
          <button
            type="button"
            className={buttonClassName('secondary', 'sm')}
            disabled={isLicensedBlocked || !word || !resolveShareLocation || !sardotOrigin}
            aria-label={t('sarneg.compose.addSardot')}
            title={
              !sardotOrigin
                ? t('sarneg.compose.needSardot')
                : !resolveShareLocation
                  ? t('sarneg.compose.needPosition')
                  : undefined
            }
            onClick={() => {
              if (!resolveShareLocation || !sardotOrigin) return;
              void resolveShareLocation().then((pos) => {
                if (!pos) return;
                const line = formatSardotPlain(sardotOrigin, pos);
                setPlain((prev) => (prev.trim() ? `${prev.trim()} ${line}` : line));
              });
            }}
          >
            {t('sarneg.compose.addSardot')}
          </button>
        </div>

        <p className="text-muted mb-1 text-xs">{t('sarneg.compose.preview')}</p>
        <pre className="border-ink-700 bg-ink-950 text-ink-100 mb-4 max-h-40 overflow-auto rounded-lg border p-2 text-xs break-all whitespace-pre-wrap">
          {preview || '—'}
        </pre>

        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            className={buttonClassName('secondary', 'sm')}
            aria-label={t('common.cancel')}
            onClick={onClose}
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className={buttonClassName('primary', 'sm')}
            disabled={isLicensedBlocked || !word || preview === ''}
            aria-label={t('sarneg.compose.putInMessage')}
            onClick={() => {
              if (!preview) return;
              void useSarnegStore
                .getState()
                .refreshSarnegUtcDay()
                .then(() => {
                  const fresh = useSarnegStore.getState().wordForNow();
                  if (!fresh) return;
                  const wire = encodeSarneg(plain, {
                    word: fresh,
                    includeTag: !sendWithoutTag,
                    keepGridZoneInClear,
                  });
                  onPutInMessage(wire);
                  onClose();
                });
            }}
          >
            {t('sarneg.compose.putInMessage')}
          </button>
        </div>
      </div>
    </div>
  );
}
