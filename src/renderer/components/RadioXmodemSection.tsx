import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { isMeshtasticSendCutOff } from '@/renderer/lib/meshtastic/meshtasticApplyErrorMessage';
import { isValidXmodemRemoteFilename } from '@/renderer/lib/meshtastic/xmodemFilename';
import type { ConfigTargetContext } from '@/renderer/lib/types';

import { useToast } from './Toast';
import { INPUT_BOX_CLASS } from './ui/formClasses';

export interface Props {
  configTarget?: ConfigTargetContext;
  isConnected: boolean;
  onXmodemUpload?: () => Promise<void>;
  onXmodemDownload?: (filename: string) => Promise<void>;
}

/** Meshtastic local-radio XMODEM file transfer (Radio tab). */
export function RadioXmodemSection({
  configTarget,
  isConnected,
  onXmodemUpload,
  onXmodemDownload,
}: Props) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const [xmodemFilename, setXmodemFilename] = useState('config.txt');
  const [xmodemBusy, setXmodemBusy] = useState(false);

  const localOnlyDisabled = !isConnected || configTarget?.mode === 'remote';
  if (!onXmodemUpload && !onXmodemDownload) return null;

  return (
    <div className="space-y-3">
      <p className="text-xs text-indigo-300/80">{t('radioPanel.xmodemSectionHint')}</p>
      <div className="space-y-1">
        <label htmlFor="radio-xmodem-filename" className="text-muted text-sm">
          {t('radioPanel.xmodemFilenameLabel')}
        </label>
        <input
          id="radio-xmodem-filename"
          type="text"
          value={xmodemFilename}
          onChange={(e) => {
            setXmodemFilename(e.target.value);
          }}
          disabled={localOnlyDisabled || xmodemBusy}
          placeholder={t('radioPanel.xmodemFilenamePlaceholder')}
          className={`${INPUT_BOX_CLASS} w-full max-w-md`}
        />
      </div>
      <div className="flex flex-wrap gap-2">
        {onXmodemUpload && (
          <button
            type="button"
            disabled={localOnlyDisabled || xmodemBusy}
            onClick={() => {
              setXmodemBusy(true);
              void onXmodemUpload()
                .then(() => {
                  addToast(t('radioPanel.xmodemUploadSuccess', { name: 'file' }), 'success');
                })
                .catch((err: unknown) => {
                  if (isMeshtasticSendCutOff(err)) return;
                  addToast(
                    t('radioPanel.xmodemFailed', {
                      message: err instanceof Error ? err.message : String(err),
                    }),
                    'error',
                  );
                })
                .finally(() => {
                  setXmodemBusy(false);
                });
            }}
            className="rounded-lg border border-indigo-800/60 bg-indigo-900/30 px-4 py-2 text-sm font-medium text-indigo-200 hover:bg-indigo-900/50 disabled:opacity-50"
            aria-label={t('radioPanel.xmodemUpload')}
          >
            {t('radioPanel.xmodemUpload')}
          </button>
        )}
        {onXmodemDownload && (
          <button
            type="button"
            disabled={localOnlyDisabled || xmodemBusy || !xmodemFilename.trim()}
            onClick={() => {
              const name = xmodemFilename.trim();
              if (!isValidXmodemRemoteFilename(name)) {
                addToast(t('radioPanel.xmodemInvalidFilename'), 'error');
                return;
              }
              setXmodemBusy(true);
              void onXmodemDownload(name)
                .then(() => {
                  addToast(t('radioPanel.xmodemDownloadSuccess', { name }), 'success');
                })
                .catch((err: unknown) => {
                  if (isMeshtasticSendCutOff(err)) return;
                  addToast(
                    t('radioPanel.xmodemFailed', {
                      message: err instanceof Error ? err.message : String(err),
                    }),
                    'error',
                  );
                })
                .finally(() => {
                  setXmodemBusy(false);
                });
            }}
            className="rounded-lg border border-indigo-800/60 bg-indigo-900/30 px-4 py-2 text-sm font-medium text-indigo-200 hover:bg-indigo-900/50 disabled:opacity-50"
            aria-label={t('radioPanel.xmodemDownload')}
          >
            {t('radioPanel.xmodemDownload')}
          </button>
        )}
      </div>
    </div>
  );
}
