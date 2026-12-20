import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  extractSecureBackupRef,
  hasKeyArchiveForNode,
  hasKeyArchiveForRef,
  parseSecureBackupRef,
} from '@/renderer/lib/deviceBackup/deviceBackupKeys';
import { parseDeviceBackupJson } from '@/renderer/lib/deviceBackup/parseDeviceBackup';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { nodeNumDisplayHex, publicKeyPrefixHex } from '@/renderer/lib/keyBackupBytes';
import type { MeshcoreKeyBackupIndexEntry } from '@/renderer/lib/meshcoreKeyBackupStorage';
import {
  hasMeshcoreKeyBackup,
  listMeshcoreKeyBackups,
  loadMeshcoreKeyBackup,
  saveMeshcoreKeyBackup,
} from '@/renderer/lib/meshcoreKeyBackupStorage';
import type { MeshtasticDmKeyBackupIndexEntry } from '@/renderer/lib/meshtasticDmKeyBackupStorage';
import {
  hasMeshtasticDmKeyBackup,
  listMeshtasticDmKeyBackups,
  loadMeshtasticDmKeyBackup,
  saveMeshtasticDmKeyBackup,
} from '@/renderer/lib/meshtasticDmKeyBackupStorage';
import { isTopmostAriaModal } from '@/renderer/lib/modalZIndex';
import type { Translate } from '@/renderer/lib/translateTypes';
import type {
  DeviceBackupApplySummary,
  DeviceBackupConflictMode,
} from '@/shared/deviceBackupTypes';
import { formatIsoDateTime } from '@/shared/formatIsoDate';
import { touch } from '@/shared/touch';

import { asAppTranslationKey } from '../lib/i18nKeys';
import { ConfirmModal } from './ConfirmModal';
import { buttonClassName } from './ui/Button';

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export type DeviceBackupRestoreWizardMode = 'backup' | 'restore';

type WizardStep = 'overview' | 'keys' | 'device' | 'done';

type BackupIndexEntry = MeshtasticDmKeyBackupIndexEntry | MeshcoreKeyBackupIndexEntry;

function entryNodeKey(entry: BackupIndexEntry, protocol: 'meshtastic' | 'meshcore'): number {
  return protocol === 'meshtastic'
    ? (entry as MeshtasticDmKeyBackupIndexEntry).nodeNum
    : (entry as MeshcoreKeyBackupIndexEntry).nodeId;
}

function formatEntryLabel(entry: BackupIndexEntry, protocol: 'meshtastic' | 'meshcore'): string {
  const label = entry.nodeLabel?.trim() || `!${nodeNumDisplayHex(entryNodeKey(entry, protocol))}`;
  return label;
}

function keyBackupFailureMessage(err: unknown, t: Translate): string {
  const code = err instanceof Error ? err.message : '';
  if (code === 'NO_BACKUP') return t('securityPanel.noBackupFound');
  if (code === 'MISSING_KEYS') return t('securityPanel.missingKeyMaterial');
  if (code) return code;
  return t('securityPanel.unknownError');
}

export interface DeviceBackupRestoreWizardProps {
  mode: DeviceBackupRestoreWizardMode;
  protocol: 'meshtastic' | 'meshcore';
  disabled: boolean;
  safeStorageAvailable: boolean | null;
  localNodeKey: number | null | undefined;
  localNodeLabel?: string;
  canBackup: boolean;
  defaultFileName: string;
  onMeshtasticBackup: () => Promise<{ publicKey: Uint8Array; privateKey: Uint8Array } | null>;
  onMeshcoreBackup: () => Promise<{ publicKey: Uint8Array; privateKey: Uint8Array } | null>;
  onMeshtasticRestore: (publicKey: Uint8Array, privateKey: Uint8Array) => Promise<boolean>;
  onMeshcoreRestore: (publicKey: Uint8Array, privateKey: Uint8Array) => Promise<boolean>;
  onExportDeviceBackup: () => Promise<string | null>;
  onImportDeviceBackup: (
    raw: string,
    mode: DeviceBackupConflictMode,
  ) => Promise<DeviceBackupApplySummary | undefined>;
  addToast: (message: string, type: 'success' | 'error' | 'warning') => void;
  onClose: () => void;
}

export function DeviceBackupRestoreWizard({
  mode,
  protocol,
  disabled,
  safeStorageAvailable,
  localNodeKey,
  localNodeLabel,
  canBackup,
  defaultFileName,
  onMeshtasticBackup,
  onMeshcoreBackup,
  onMeshtasticRestore,
  onMeshcoreRestore,
  onExportDeviceBackup,
  onImportDeviceBackup,
  addToast,
  onClose,
}: DeviceBackupRestoreWizardProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const descId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);

  const [step, setStep] = useState<WizardStep>('overview');
  const [busy, setBusy] = useState(false);
  const [keysDone, setKeysDone] = useState(false);
  const [keysSkipped, setKeysSkipped] = useState(false);
  const [deviceDone, setDeviceDone] = useState(false);
  const [importSummary, setImportSummary] = useState<DeviceBackupApplySummary | null>(null);
  const [importMode, setImportMode] = useState<DeviceBackupConflictMode>('merge');
  const [pendingImport, setPendingImport] = useState<{
    raw: string;
    mode: DeviceBackupConflictMode;
  } | null>(null);
  const [showSkipKeysConfirm, setShowSkipKeysConfirm] = useState(false);
  const [showPicker, setShowPicker] = useState(false);
  const [pendingRestoreKey, setPendingRestoreKey] = useState<number | null>(null);
  const [catchUpRef, setCatchUpRef] = useState<{
    nodeKey: number;
    raw: string;
    mode: DeviceBackupConflictMode;
  } | null>(null);
  const [archiveRevision, setArchiveRevision] = useState(0);

  const nodeDisplayLabel =
    localNodeLabel?.trim() || (localNodeKey != null ? `!${nodeNumDisplayHex(localNodeKey)}` : '');

  const archivePresent = useMemo(() => {
    touch(archiveRevision);
    return hasKeyArchiveForNode(protocol, localNodeKey);
  }, [protocol, localNodeKey, archiveRevision]);

  const allBackups = useMemo((): BackupIndexEntry[] => {
    touch(archiveRevision);
    return protocol === 'meshtastic' ? listMeshtasticDmKeyBackups() : listMeshcoreKeyBackups();
  }, [protocol, archiveRevision]);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;

    previouslyFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const focusOpts = { preventScroll: true } as const;
    const focusables = () =>
      [...panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
        (el) => !el.closest('[hidden]'),
      );

    focusables()[0]?.focus(focusOpts);

    const isTopmostModal = () => {
      const activeEl =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (activeEl?.closest('[data-popup-menu-open]')) return false;
      return isTopmostAriaModal(panel);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (!isTopmostModal()) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const nodes = focusables();
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === first || !panel.contains(active)) {
          e.preventDefault();
          e.stopImmediatePropagation();
          last.focus(focusOpts);
        }
      } else if (active === last || !panel.contains(active)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        first.focus(focusOpts);
      }
    };

    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      const prev = previouslyFocusedRef.current;
      if (prev && document.contains(prev)) {
        prev.focus(focusOpts);
      }
    };
  }, []);

  const bumpArchive = useCallback(() => {
    setArchiveRevision((n) => n + 1);
  }, []);

  const runBackupKeys = useCallback(async () => {
    if (localNodeKey == null || !canBackup) return;
    setBusy(true);
    try {
      const keys =
        protocol === 'meshtastic' ? await onMeshtasticBackup() : await onMeshcoreBackup();
      if (!keys) throw new Error('MISSING_KEYS');
      if (protocol === 'meshtastic') {
        await saveMeshtasticDmKeyBackup({
          nodeNum: localNodeKey,
          publicKey: keys.publicKey,
          privateKey: keys.privateKey,
          nodeLabel: localNodeLabel,
        });
      } else {
        await saveMeshcoreKeyBackup({
          nodeId: localNodeKey,
          publicKey: keys.publicKey,
          privateKey: keys.privateKey,
          nodeLabel: localNodeLabel,
        });
      }
      addToast(t('securityPanel.keysBackedUpForDevice', { label: nodeDisplayLabel }), 'success');
      setKeysDone(true);
      setKeysSkipped(false);
      bumpArchive();
    } catch (err) {
      console.warn('mcL1590 [DeviceBackupRestoreWizard] backup keys ' + errLikeToLogString(err));
      addToast(
        t('securityPanel.backupFailed', { message: keyBackupFailureMessage(err, t) }),
        'error',
      );
    } finally {
      setBusy(false);
    }
  }, [
    localNodeKey,
    canBackup,
    protocol,
    onMeshtasticBackup,
    onMeshcoreBackup,
    localNodeLabel,
    addToast,
    t,
    nodeDisplayLabel,
    bumpArchive,
  ]);

  const runRestoreKeys = useCallback(
    async (nodeKey: number) => {
      setBusy(true);
      try {
        const loaded =
          protocol === 'meshtastic'
            ? await loadMeshtasticDmKeyBackup(nodeKey)
            : await loadMeshcoreKeyBackup(nodeKey);
        if (!loaded) throw new Error('NO_BACKUP');
        const ok =
          protocol === 'meshtastic'
            ? await onMeshtasticRestore(loaded.publicKey, loaded.privateKey)
            : await onMeshcoreRestore(loaded.publicKey, loaded.privateKey);
        if (ok) {
          addToast(t('securityPanel.restoreVerifySuccess'), 'success');
          setKeysDone(true);
          setKeysSkipped(false);
          bumpArchive();
        } else {
          addToast(t('securityPanel.restoreVerifyFailed'), 'error');
        }
      } catch (err) {
        console.warn('mcL1591 [DeviceBackupRestoreWizard] restore keys ' + errLikeToLogString(err));
        addToast(
          t('securityPanel.restoreFailed', { message: keyBackupFailureMessage(err, t) }),
          'error',
        );
      } finally {
        setBusy(false);
        setShowPicker(false);
        setPendingRestoreKey(null);
      }
    },
    [protocol, onMeshtasticRestore, onMeshcoreRestore, addToast, t, bumpArchive],
  );

  const runExport = useCallback(async () => {
    setBusy(true);
    try {
      const content = await onExportDeviceBackup();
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
      setDeviceDone(true);
      setStep('done');
    } catch (e: unknown) {
      console.warn('mcL1592 [DeviceBackupRestoreWizard] export ' + errLikeToLogString(e));
      addToast(
        t('deviceBackup.exportFailed', {
          message: e instanceof Error ? e.message : t('common.unknown'),
        }),
        'error',
      );
    } finally {
      setBusy(false);
    }
  }, [onExportDeviceBackup, defaultFileName, addToast, t]);

  const applyImport = useCallback(
    async (raw: string, conflictMode: DeviceBackupConflictMode) => {
      setBusy(true);
      try {
        parseDeviceBackupJson(raw);
        const summary = await onImportDeviceBackup(raw, conflictMode);
        setImportSummary(summary ?? null);
        setDeviceDone(true);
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
        setStep('done');
      } catch (e: unknown) {
        console.warn('mcL1593 [DeviceBackupRestoreWizard] import ' + errLikeToLogString(e));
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
        setBusy(false);
        setPendingImport(null);
        setCatchUpRef(null);
      }
    },
    [onImportDeviceBackup, addToast, t],
  );

  const handleImportPick = useCallback(async () => {
    try {
      const result = await window.electronAPI.deviceBackup.importDialog();
      if (result.cancelled || !result.content) {
        if (result.error) addToast(t(`deviceBackup.importError.${result.error}`), 'error');
        return;
      }
      const parsed = parseDeviceBackupJson(result.content);
      const refStr = extractSecureBackupRef(parsed);
      const parsedRef = parseSecureBackupRef(refStr);
      if (
        keysSkipped &&
        !keysDone &&
        parsedRef?.protocol === protocol &&
        hasKeyArchiveForRef(parsedRef)
      ) {
        setCatchUpRef({
          nodeKey: parsedRef.nodeKey,
          raw: result.content,
          mode: importMode,
        });
        return;
      }
      setPendingImport({ raw: result.content, mode: importMode });
    } catch (e: unknown) {
      console.warn('mcL1594 [DeviceBackupRestoreWizard] import pick ' + errLikeToLogString(e));
      addToast(
        t('deviceBackup.importFailed', {
          message: e instanceof Error ? e.message : t('common.unknown'),
        }),
        'error',
      );
    }
  }, [addToast, t, keysSkipped, keysDone, protocol, importMode]);

  const title =
    mode === 'backup'
      ? t('deviceBackup.wizard.backupTitle')
      : t('deviceBackup.wizard.restoreTitle');

  const stepLabel =
    step === 'overview'
      ? t('deviceBackup.wizard.step.overview')
      : step === 'keys'
        ? t('deviceBackup.wizard.step.keys')
        : step === 'device'
          ? t('deviceBackup.wizard.step.device')
          : t('deviceBackup.wizard.step.done');

  const pendingEntry =
    pendingRestoreKey != null
      ? allBackups.find((e) => entryNodeKey(e, protocol) === pendingRestoreKey)
      : null;

  const keysReadyForContinue =
    mode === 'backup' ? keysDone || keysSkipped || archivePresent : keysDone || keysSkipped;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        className="absolute inset-0 cursor-pointer border-0 bg-black/60 p-0 backdrop-blur-sm"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        className="bg-deep-black rounded-modal shadow-level-3 border-ink-600 relative mx-4 max-h-[85vh] w-full max-w-lg space-y-4 overflow-y-auto border p-6"
      >
        <div className="space-y-1">
          <h3 id={titleId} className="text-ink-200 text-lg font-semibold">
            {title}
          </h3>
          <p id={descId} className="text-muted text-xs">
            {t('deviceBackup.wizard.stepIndicator', { step: stepLabel })}
          </p>
        </div>

        {step === 'overview' && (
          <div className="space-y-3">
            <p className="text-muted text-sm leading-relaxed">
              {mode === 'backup'
                ? t('deviceBackup.wizard.backupOverview')
                : t('deviceBackup.wizard.restoreOverview')}
            </p>
            <p className="text-muted text-xs">{t('deviceBackup.fileHoldsChannelKeys')}</p>
            <p className="text-muted text-xs">
              {mode === 'backup'
                ? t('deviceBackup.wizard.backupOrderNote')
                : t('deviceBackup.wizard.restoreOrderNote')}
            </p>
          </div>
        )}

        {step === 'keys' && (
          <div className="space-y-3">
            <p className="text-muted text-sm leading-relaxed">
              {mode === 'backup'
                ? t('deviceBackup.wizard.backupKeysBody')
                : t('deviceBackup.wizard.restoreKeysBody')}
            </p>
            {safeStorageAvailable === false ? (
              <p className="text-xs text-orange-400">{t('securityPanel.keyBackupUnavailable')}</p>
            ) : (
              <>
                <div className="text-muted flex items-center gap-2 text-xs">
                  <span
                    className={`h-2 w-2 rounded-full ${archivePresent ? 'bg-brand-green' : 'bg-ink-600'}`}
                  />
                  {archivePresent
                    ? t('securityPanel.backupAvailableForNode', { label: nodeDisplayLabel })
                    : t('securityPanel.noBackupForNode', { label: nodeDisplayLabel })}
                </div>
                {mode === 'backup' ? (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={disabled || busy || !canBackup || localNodeKey == null}
                      className={buttonClassName('primary', 'sm')}
                      onClick={() => {
                        void runBackupKeys();
                      }}
                    >
                      {busy
                        ? t('securityPanel.working')
                        : archivePresent
                          ? t('deviceBackup.wizard.backupKeysAgain')
                          : t('securityPanel.backupKeys')}
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={
                        disabled ||
                        busy ||
                        localNodeKey == null ||
                        !(protocol === 'meshtastic'
                          ? hasMeshtasticDmKeyBackup(localNodeKey)
                          : hasMeshcoreKeyBackup(localNodeKey))
                      }
                      className={buttonClassName('primary', 'sm')}
                      onClick={() => {
                        if (localNodeKey != null) setPendingRestoreKey(localNodeKey);
                      }}
                    >
                      {busy ? t('securityPanel.working') : t('securityPanel.restoreKeys')}
                    </button>
                    <button
                      type="button"
                      disabled={disabled || busy || allBackups.length === 0}
                      className={buttonClassName('secondary', 'sm')}
                      onClick={() => {
                        setShowPicker(true);
                      }}
                    >
                      {t('securityPanel.restoreFromBackup')}
                    </button>
                  </div>
                )}
                {showPicker && mode === 'restore' && (
                  <div className="border-ink-700 bg-ink-900/40 space-y-2 rounded-lg border p-3">
                    <p className="text-ink-200 text-sm font-medium">
                      {t('securityPanel.restoreFromBackupTitle')}
                    </p>
                    <ul className="max-h-40 space-y-1 overflow-y-auto">
                      {allBackups.map((entry) => {
                        const nodeKey = entryNodeKey(entry, protocol);
                        let prefix = '????';
                        try {
                          prefix = publicKeyPrefixHex(
                            Uint8Array.from(atob(entry.publicKeyB64), (c) => c.charCodeAt(0)),
                          );
                        } catch (e: unknown) {
                          console.debug(
                            '[renderer/components/DeviceBackupRestoreWizard] prefix:',
                            e,
                          );
                        }
                        return (
                          <li key={nodeKey}>
                            <button
                              type="button"
                              disabled={disabled || busy}
                              onClick={() => {
                                setPendingRestoreKey(nodeKey);
                              }}
                              className="hover:bg-secondary-dark text-ink-300 w-full rounded px-2 py-1.5 text-left text-xs"
                            >
                              {formatEntryLabel(entry, protocol)} · {prefix}… ·{' '}
                              {formatIsoDateTime(entry.backedUpAt)}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                    <button
                      type="button"
                      onClick={() => {
                        setShowPicker(false);
                      }}
                      className="text-muted hover:text-ink-200 text-xs"
                    >
                      {t('common.cancel')}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {step === 'device' && (
          <div className="space-y-3">
            <p className="text-muted text-sm leading-relaxed">
              {mode === 'backup'
                ? t('deviceBackup.wizard.backupDeviceBody')
                : t('deviceBackup.wizard.restoreDeviceBody')}
            </p>
            {mode === 'backup' ? (
              <button
                type="button"
                disabled={disabled || busy}
                className={buttonClassName('primary', 'sm')}
                onClick={() => {
                  void runExport();
                }}
              >
                {busy ? t('deviceBackup.exporting') : t('deviceBackup.exportButton')}
              </button>
            ) : (
              <>
                <fieldset className="space-y-2">
                  <legend className="text-muted text-xs">{t('deviceBackup.conflictLegend')}</legend>
                  <label className="text-ink-300 flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="wizard-device-backup-conflict"
                      checked={importMode === 'merge'}
                      onChange={() => {
                        setImportMode('merge');
                      }}
                      disabled={disabled || busy}
                    />
                    {t('deviceBackup.conflictMerge')}
                  </label>
                  <label className="text-ink-300 flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="radio"
                      name="wizard-device-backup-conflict"
                      checked={importMode === 'replace'}
                      onChange={() => {
                        setImportMode('replace');
                      }}
                      disabled={disabled || busy}
                    />
                    {t('deviceBackup.conflictReplace')}
                  </label>
                </fieldset>
                <button
                  type="button"
                  disabled={disabled || busy}
                  className={buttonClassName('primary', 'sm')}
                  onClick={() => {
                    void handleImportPick();
                  }}
                >
                  {busy ? t('deviceBackup.importing') : t('deviceBackup.importButton')}
                </button>
              </>
            )}
          </div>
        )}

        {step === 'done' && (
          <div className="space-y-3">
            <ul className="text-muted list-inside list-disc space-y-1 text-sm">
              <li>
                {keysDone
                  ? mode === 'backup'
                    ? t('deviceBackup.wizard.doneKeysBackedUp')
                    : t('deviceBackup.wizard.doneKeysRestored')
                  : keysSkipped
                    ? t('deviceBackup.wizard.doneKeysSkipped')
                    : t('deviceBackup.wizard.doneKeysMissing')}
              </li>
              <li>
                {deviceDone
                  ? mode === 'backup'
                    ? t('deviceBackup.wizard.doneFileSaved')
                    : t('deviceBackup.wizard.doneConfigApplied')
                  : t('deviceBackup.wizard.doneDeviceMissing')}
              </li>
            </ul>
            {importSummary != null && mode === 'restore' && (
              <p className="text-muted text-xs">
                {t('deviceBackup.importSummary', {
                  channels: importSummary.channelsApplied,
                  contacts: importSummary.contactsApplied,
                  skipped: importSummary.skipped,
                })}
              </p>
            )}
            {mode === 'backup' && (
              <p className="text-muted text-xs">{t('deviceBackup.wizard.doneBackupHint')}</p>
            )}
          </div>
        )}

        <div className="flex flex-wrap gap-2 pt-2">
          <button
            type="button"
            className={buttonClassName('secondary', 'sm')}
            onClick={onClose}
            disabled={busy}
          >
            {step === 'done' ? t('common.close') : t('common.cancel')}
          </button>
          {step !== 'overview' && step !== 'done' && (
            <button
              type="button"
              className={buttonClassName('ghost', 'sm')}
              disabled={busy}
              onClick={() => {
                if (step === 'keys') setStep('overview');
                else if (step === 'device') setStep('keys');
              }}
            >
              {t('deviceBackup.wizard.back')}
            </button>
          )}
          {step === 'overview' && (
            <button
              type="button"
              className={buttonClassName('primary', 'sm')}
              disabled={busy}
              onClick={() => {
                setStep('keys');
              }}
            >
              {t('deviceBackup.wizard.continue')}
            </button>
          )}
          {step === 'keys' && (
            <>
              <button
                type="button"
                className={buttonClassName('ghost', 'sm')}
                disabled={busy || keysDone}
                onClick={() => {
                  setShowSkipKeysConfirm(true);
                }}
              >
                {t('deviceBackup.wizard.skipKeys')}
              </button>
              <button
                type="button"
                className={buttonClassName('primary', 'sm')}
                disabled={busy || !keysReadyForContinue}
                onClick={() => {
                  if (archivePresent && mode === 'backup' && !keysDone) {
                    setKeysDone(true);
                  }
                  setStep('device');
                }}
              >
                {t('deviceBackup.wizard.continue')}
              </button>
            </>
          )}
        </div>
      </div>

      {showSkipKeysConfirm ? (
        <ConfirmModal
          title={t('deviceBackup.wizard.skipKeysTitle')}
          message={
            mode === 'backup'
              ? t('deviceBackup.wizard.skipKeysBackupWarning')
              : t('deviceBackup.wizard.skipKeysRestoreWarning')
          }
          confirmLabel={t('deviceBackup.wizard.skipKeysConfirm')}
          danger
          onConfirm={() => {
            setKeysSkipped(true);
            setKeysDone(false);
            setShowSkipKeysConfirm(false);
            setStep('device');
          }}
          onCancel={() => {
            setShowSkipKeysConfirm(false);
          }}
        />
      ) : null}

      {pendingRestoreKey != null && pendingEntry ? (
        <ConfirmModal
          title={t('securityPanel.restoreFromBackupTitle')}
          message={t('securityPanel.restoreFromBackupConfirm', {
            label: formatEntryLabel(pendingEntry, protocol),
          })}
          confirmLabel={t('securityPanel.restoreKeys')}
          onConfirm={() => {
            void runRestoreKeys(pendingRestoreKey);
          }}
          onCancel={() => {
            setPendingRestoreKey(null);
          }}
        />
      ) : null}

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
            void applyImport(pendingImport.raw, pendingImport.mode);
          }}
          onCancel={() => {
            setPendingImport(null);
          }}
        />
      ) : null}

      {catchUpRef != null ? (
        <ConfirmModal
          title={t('deviceBackup.wizard.catchUpKeysTitle')}
          message={t('deviceBackup.wizard.catchUpKeysBody')}
          confirmLabel={t('securityPanel.restoreKeys')}
          altActionLabel={t('deviceBackup.wizard.catchUpSkipApply')}
          onAltAction={() => {
            const { raw, mode: conflictMode } = catchUpRef;
            void applyImport(raw, conflictMode);
          }}
          onConfirm={() => {
            const { nodeKey, raw, mode: conflictMode } = catchUpRef;
            void (async () => {
              await runRestoreKeys(nodeKey);
              await applyImport(raw, conflictMode);
            })();
          }}
          onCancel={() => {
            setCatchUpRef(null);
          }}
        />
      ) : null}
    </div>
  );
}
