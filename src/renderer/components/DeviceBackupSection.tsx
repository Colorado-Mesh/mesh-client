import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  extractSecureBackupRef,
  hasKeyArchiveForNode,
  hasKeyArchiveForRef,
  parseSecureBackupRef,
} from '@/renderer/lib/deviceBackup/deviceBackupKeys';
import { parseDeviceBackupJson } from '@/renderer/lib/deviceBackup/parseDeviceBackup';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import type {
  DeviceBackupApplySummary,
  DeviceBackupConflictMode,
} from '@/shared/deviceBackupTypes';

import { asAppTranslationKey } from '../lib/i18nKeys';
import { ConfirmModal } from './ConfirmModal';
import { buttonClassName } from './ui/Button';

export interface DeviceBackupSectionProps {
  description: string;
  defaultFileName: string;
  disabled: boolean;
  onExport: () => Promise<string | null>;
  /** Resolves with what the restore wrote; undefined when the caller cannot tell. */
  onImport: (
    raw: string,
    mode: DeviceBackupConflictMode,
  ) => Promise<DeviceBackupApplySummary | undefined>;
  addToast: (message: string, type: 'success' | 'error' | 'warning') => void;
  /** Protocol for key-archive nudges (Meshtastic / MeshCore). */
  keyBackupProtocol?: 'meshtastic' | 'meshcore';
  localNodeKey?: number | null;
  /** When false, export shows a missing-keys confirm before saving. */
  hasLocalKeyArchive?: boolean;
  onOpenBackupWizard?: () => void;
  onOpenRestoreWizard?: () => void;
  onRestoreLocalKeys?: () => Promise<void>;
}

export function DeviceBackupSection({
  description,
  defaultFileName,
  disabled,
  onExport,
  onImport,
  addToast,
  keyBackupProtocol,
  localNodeKey,
  hasLocalKeyArchive,
  onOpenBackupWizard,
  onOpenRestoreWizard,
  onRestoreLocalKeys,
}: DeviceBackupSectionProps) {
  const { t } = useTranslation();
  const [exportBusy, setExportBusy] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [pendingImport, setPendingImport] = useState<{
    raw: string;
    mode: DeviceBackupConflictMode;
  } | null>(null);
  const [importMode, setImportMode] = useState<DeviceBackupConflictMode>('merge');
  const [showExportKeysNudge, setShowExportKeysNudge] = useState(false);
  const [showImportKeysNudge, setShowImportKeysNudge] = useState(false);

  const runExport = useCallback(async () => {
    setExportBusy(true);
    try {
      const content = await onExport();
      if (!content) return;
      const result = await window.electronAPI.deviceBackup.exportDialog({
        content,
        defaultFileName,
      });
      if (result.cancelled) {
        if (result.error) addToast(t(`deviceBackup.exportError.${result.error}`), 'error');
        return;
      }
      addToast(t('deviceBackup.exportSuccess'), 'success');
    } catch (e: unknown) {
      console.warn('mcL1533 [DeviceBackupSection] export failed ' + errLikeToLogString(e));
      addToast(
        t('deviceBackup.exportFailed', {
          message: e instanceof Error ? e.message : t('common.unknown'),
        }),
        'error',
      );
    } finally {
      setExportBusy(false);
    }
  }, [addToast, defaultFileName, onExport, t]);

  const handleExport = useCallback(() => {
    const missingKeys =
      keyBackupProtocol != null && localNodeKey != null && hasLocalKeyArchive === false;
    if (missingKeys) {
      setShowExportKeysNudge(true);
      return;
    }
    void runExport();
  }, [keyBackupProtocol, localNodeKey, hasLocalKeyArchive, runExport]);

  const runImport = useCallback(
    async (raw: string, mode: DeviceBackupConflictMode) => {
      setImportBusy(true);
      try {
        const parsed = parseDeviceBackupJson(raw);
        const summary = await onImport(raw, mode);
        if (!summary) {
          addToast(t('deviceBackup.importSuccess'), 'success');
        } else if (
          summary.channelsApplied === 0 &&
          summary.contactsApplied === 0 &&
          !summary.radioApplied &&
          !summary.ownerApplied
        ) {
          addToast(t('deviceBackup.importNothingApplied'), 'warning');
        } else {
          const counts = {
            channels: summary.channelsApplied,
            contacts: summary.contactsApplied,
            skipped: summary.skipped,
          };
          addToast(
            summary.radioApplied
              ? t('deviceBackup.importSummaryWithRadio', counts)
              : t('deviceBackup.importSummary', counts),
            'success',
          );
        }

        const ref = parseSecureBackupRef(extractSecureBackupRef(parsed));
        const localMatch =
          keyBackupProtocol != null &&
          (hasLocalKeyArchive === true || hasKeyArchiveForNode(keyBackupProtocol, localNodeKey));
        const refMatch =
          ref != null &&
          (keyBackupProtocol == null || ref.protocol === keyBackupProtocol) &&
          hasKeyArchiveForRef(ref);
        if (localMatch || refMatch) {
          setShowImportKeysNudge(true);
        }
      } catch (e: unknown) {
        console.warn('mcL1534 [DeviceBackupSection] import apply failed ' + errLikeToLogString(e));
        const code = e instanceof Error ? e.message : '';
        addToast(
          code.startsWith('deviceBackup.')
            ? t(asAppTranslationKey(code))
            : t('deviceBackup.importFailed', {
                message: e instanceof Error ? e.message : t('common.unknown'),
              }),
          'error',
        );
      } finally {
        setImportBusy(false);
        setPendingImport(null);
      }
    },
    [addToast, onImport, t, keyBackupProtocol, hasLocalKeyArchive, localNodeKey],
  );

  const handleImportPick = useCallback(async () => {
    try {
      const result = await window.electronAPI.deviceBackup.importDialog();
      if (result.cancelled || !result.content) {
        if (result.error) addToast(t(`deviceBackup.importError.${result.error}`), 'error');
        return;
      }
      setPendingImport({ raw: result.content, mode: importMode });
    } catch (e: unknown) {
      console.warn('mcL1535 [DeviceBackupSection] import pick failed ' + errLikeToLogString(e));
      addToast(
        t('deviceBackup.importFailed', {
          message: e instanceof Error ? e.message : t('common.unknown'),
        }),
        'error',
      );
    }
  }, [addToast, importMode, t]);

  return (
    <div className="space-y-3">
      <p className="text-muted text-xs">{description}</p>
      <p className="text-muted text-xs">{t('deviceBackup.fileHoldsChannelKeys')}</p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={disabled || exportBusy}
          data-setting-anchor="admin.deviceBackup.export"
          aria-label={t('deviceBackup.exportAria')}
          className={buttonClassName('secondary', 'sm')}
          onClick={() => {
            handleExport();
          }}
        >
          {exportBusy ? t('deviceBackup.exporting') : t('deviceBackup.exportButton')}
        </button>
        <button
          type="button"
          disabled={disabled || importBusy}
          data-setting-anchor="admin.deviceBackup.import"
          aria-label={t('deviceBackup.importAria')}
          className={buttonClassName('secondary', 'sm')}
          onClick={() => {
            void handleImportPick();
          }}
        >
          {importBusy ? t('deviceBackup.importing') : t('deviceBackup.importButton')}
        </button>
      </div>
      <fieldset className="space-y-2">
        <legend className="text-muted text-xs">{t('deviceBackup.conflictLegend')}</legend>
        <label className="text-ink-300 flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="radio"
            name="device-backup-conflict"
            checked={importMode === 'merge'}
            onChange={() => {
              setImportMode('merge');
            }}
            disabled={disabled}
          />
          {t('deviceBackup.conflictMerge')}
        </label>
        <label className="text-ink-300 flex cursor-pointer items-center gap-2 text-sm">
          <input
            type="radio"
            name="device-backup-conflict"
            checked={importMode === 'replace'}
            onChange={() => {
              setImportMode('replace');
            }}
            disabled={disabled}
          />
          {t('deviceBackup.conflictReplace')}
        </label>
      </fieldset>

      {pendingImport != null ? (
        <ConfirmModal
          title={t('deviceBackup.importConfirmTitle')}
          message={
            pendingImport.mode === 'replace'
              ? t('deviceBackup.importConfirmBodyReplace')
              : t('deviceBackup.importConfirmBodyMerge')
          }
          confirmLabel={t('deviceBackup.importConfirmButton')}
          danger={pendingImport.mode === 'replace'}
          onConfirm={() => {
            void runImport(pendingImport.raw, pendingImport.mode);
          }}
          onCancel={() => {
            setPendingImport(null);
          }}
        />
      ) : null}

      {showExportKeysNudge ? (
        <ConfirmModal
          title={t('deviceBackup.exportMissingKeysTitle')}
          message={t('deviceBackup.exportMissingKeysBody')}
          confirmLabel={
            onOpenBackupWizard
              ? t('deviceBackup.exportMissingKeysConfirm')
              : t('deviceBackup.exportMissingKeysContinue')
          }
          altActionLabel={
            onOpenBackupWizard ? t('deviceBackup.exportMissingKeysContinue') : undefined
          }
          onAltAction={
            onOpenBackupWizard
              ? () => {
                  setShowExportKeysNudge(false);
                  void runExport();
                }
              : undefined
          }
          onConfirm={() => {
            setShowExportKeysNudge(false);
            if (onOpenBackupWizard) {
              onOpenBackupWizard();
              return;
            }
            void runExport();
          }}
          onCancel={() => {
            setShowExportKeysNudge(false);
          }}
        />
      ) : null}

      {showImportKeysNudge ? (
        <ConfirmModal
          title={t('deviceBackup.importRestoreKeysTitle')}
          message={t('deviceBackup.importRestoreKeysBody')}
          confirmLabel={
            onRestoreLocalKeys
              ? t('deviceBackup.importRestoreKeysConfirm')
              : t('deviceBackup.importRestoreKeysOpenWizard')
          }
          altActionLabel={
            onOpenRestoreWizard && onRestoreLocalKeys
              ? t('deviceBackup.importRestoreKeysOpenWizard')
              : undefined
          }
          onAltAction={
            onOpenRestoreWizard && onRestoreLocalKeys
              ? () => {
                  setShowImportKeysNudge(false);
                  onOpenRestoreWizard();
                }
              : undefined
          }
          onConfirm={() => {
            setShowImportKeysNudge(false);
            if (onRestoreLocalKeys) {
              void onRestoreLocalKeys();
              return;
            }
            onOpenRestoreWizard?.();
          }}
          onCancel={() => {
            setShowImportKeysNudge(false);
          }}
        />
      ) : null}
    </div>
  );
}
