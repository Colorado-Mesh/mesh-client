import { useTranslation } from 'react-i18next';

import { SpinnerIcon } from '@/renderer/lib/icons/spinnerIcon';
import {
  IconRestart,
  IconUpdateAvailable,
  IconUpToDate,
  IconWarning,
} from '@/renderer/lib/icons/statusIcons';

import type { UpdateState } from '../App';

export interface Props {
  updateState: UpdateState;
  onCheck: () => void;
  onDownload: () => void;
  onInstall: () => void;
  onViewRelease: () => void;
}

export default function UpdateStatusIndicator({
  updateState,
  onCheck,
  onDownload,
  onInstall,
  onViewRelease,
}: Props) {
  const { t } = useTranslation();
  const { phase, version, isPackaged, percent, errorMessage } = updateState;
  const useReleasePage = !isPackaged;

  return (
    <span
      role="status"
      aria-live="polite"
      className="text-ink-300 inline-flex max-w-full min-w-0 flex-wrap items-center justify-end gap-x-1 gap-y-0.5 font-sans"
    >
      {phase === 'idle' && (
        <>
          <SpinnerIcon className="text-ink-400 h-3.5 w-3.5 shrink-0" />
          <span aria-busy="true">{t('updateStatus.checking')}</span>
        </>
      )}

      {phase === 'up-to-date' && (
        <button
          type="button"
          onClick={onCheck}
          className="font-inherit text-ink-300 hover:text-ink-100 inline-flex min-w-0 cursor-pointer items-center gap-1 border-0 bg-transparent p-0 transition-colors"
          title={t('updateStatus.checkForUpdates')}
        >
          <IconUpToDate />
          <span>{t('updateStatus.upToDate')}</span>
        </button>
      )}

      {phase === 'available' && (
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <span className="relative flex h-3.5 w-3.5 shrink-0">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-orange-400 opacity-50" />
            <IconUpdateAvailable className="h-3.5 w-3.5 shrink-0 text-orange-400" />
          </span>
          {version != null ? (
            <span className="text-orange-300 tabular-nums">v{version}</span>
          ) : (
            <span className="text-orange-300">{t('updateStatus.update')}</span>
          )}
          <button
            type="button"
            onClick={useReleasePage ? onViewRelease : onDownload}
            title={
              useReleasePage ? t('updateStatus.viewReleaseTitle') : t('updateStatus.downloadTitle')
            }
            className="text-2xs rounded border border-orange-600 bg-orange-900/60 px-1.5 py-0.5 font-medium text-orange-200 transition-colors hover:border-orange-500 hover:text-orange-100"
          >
            {useReleasePage ? t('updateStatus.viewRelease') : t('updateStatus.download')}
          </button>
        </span>
      )}

      {phase === 'downloading' && (
        <span className="inline-flex max-w-35 min-w-0 items-center gap-1.5">
          <SpinnerIcon className="text-brand-green h-3.5 w-3.5 shrink-0" />
          <span className="bg-ink-700 h-1 min-w-12 flex-1 overflow-hidden rounded-full">
            <span
              className="bg-brand-green block h-full transition-all duration-300"
              style={{ width: `${percent ?? 0}%` }}
            />
          </span>
          <span className="shrink-0 tabular-nums">{percent ?? 0}%</span>
        </span>
      )}

      {phase === 'ready' && (
        <button
          type="button"
          onClick={onInstall}
          className="text-bright-green inline-flex min-w-0 cursor-pointer items-center gap-1 rounded border border-green-500/70 bg-green-950/70 px-2 py-1 shadow-[0_0_10px_rgba(34,197,94,0.2)] transition-colors hover:bg-green-900/70"
          title={t('updateStatus.restartTitle')}
        >
          <IconRestart className="text-bright-green h-3.5 w-3.5 shrink-0" />
          {t('updateStatus.restart')}
        </button>
      )}

      {phase === 'portable-downloaded' && (
        <span
          className="text-bright-green inline-flex min-w-0 items-center gap-1"
          title={t('updateStatus.portableDownloadedTitle')}
        >
          <span>{t('updateStatus.portableDownloaded')}</span>
        </span>
      )}

      {phase === 'error' && (
        <button
          type="button"
          onClick={onCheck}
          className="font-inherit text-ink-300 hover:text-ink-100 inline-flex min-w-0 cursor-pointer items-center gap-1 border-0 bg-transparent p-0 transition-colors"
          title={errorMessage?.trim() ? errorMessage : t('updateStatus.retryCheck')}
        >
          <IconWarning className="h-3.5 w-3.5 shrink-0 text-orange-500" />
          <span className="text-orange-500/90">{t('updateStatus.updateError')}</span>
        </button>
      )}

      {phase === 'offline' && (
        <button
          type="button"
          onClick={onCheck}
          className="font-inherit text-ink-400 hover:text-ink-200 inline-flex min-w-0 cursor-pointer items-center gap-1 border-0 bg-transparent p-0 transition-colors"
          title={t('updateStatus.checkForUpdates')}
          aria-label={t('updateStatus.pausedOffline')}
        >
          <span>{t('updateStatus.pausedOffline')}</span>
        </button>
      )}
    </span>
  );
}
