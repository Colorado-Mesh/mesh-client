import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { DetectedFlashDevice } from '@/renderer/lib/flasher/deviceFirmwareBoards';
import { DetailsChevron } from '@/renderer/lib/icons/detailsChevron';
import { isMeshtasticSendCutOff } from '@/renderer/lib/meshtastic/meshtasticApplyErrorMessage';
import type { ProtocolCapabilities } from '@/renderer/lib/radio/BaseRadioProvider';
import type { ConfigTargetContext, MeshProtocol } from '@/renderer/lib/types';
import type { DeviceBackupApplySummary } from '@/shared/deviceBackupTypes';
import { panelDocsUrl } from '@/shared/docsSite';

import { AdminPanelDeviceSecuritySections } from './AdminPanelDeviceSecuritySections';
import CapabilityUnavailableHint from './CapabilityUnavailableHint';
import { ConfirmModal } from './ConfirmModal';
import { DeviceFirmwareFlashSection } from './flasher/DeviceFirmwareFlashSection';
import MeshtasticRemoteShellSection from './MeshtasticRemoteShellSection';
import type { SecurityConfig } from './SecurityPanel';
import { useToast } from './Toast';
import { buttonClassName } from './ui/Button';
import { DocsSiteLink } from './ui/DocsSiteLink';

interface PendingAction {
  name: string;
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  showPreserveFavorites?: boolean;
  action: () => Promise<void>;
}

// ─── AdminPanel ───────────────────────────────────────────────────────────────

export interface Props {
  configTarget?: ConfigTargetContext;
  capabilities?: ProtocolCapabilities;
  isConnected: boolean;
  onReboot: (seconds: number) => Promise<void>;
  onShutdown: (seconds: number) => Promise<void>;
  onFactoryReset: () => Promise<void>;
  onResetNodeDb: (preserveFavorites?: boolean) => Promise<void>;
  onRebootOta?: (delay: number) => Promise<void>;
  onEnterDfu?: () => Promise<void>;
  onFactoryResetConfig?: () => Promise<void>;
  /** Radio identity for the USB firmware flasher (board detection, battery, connection type). */
  firmwareFlashDevice?: DetectedFlashDevice;
  protocol?: MeshProtocol;
  onSetConfig?: (config: unknown) => Promise<void>;
  onCommit?: () => Promise<void>;
  securityConfig?: SecurityConfig | null;
  onExportPrivateKey?: () => Promise<Uint8Array | null>;
  onImportPrivateKey?: (privateKey: Uint8Array) => Promise<boolean>;
  localNodeNum?: number | null;
  localNodeLabel?: string;
  meshcorePublicKey?: Uint8Array | null;
  meshcoreNodeId?: number | null;
  onExportDeviceBackup?: () => Promise<string | null>;
  onImportDeviceBackup?: (
    raw: string,
    mode: 'replace' | 'merge',
  ) => Promise<DeviceBackupApplySummary | undefined>;
}

export default function AdminPanel({
  configTarget,
  capabilities,
  isConnected,
  onReboot,
  onShutdown,
  onFactoryReset,
  onResetNodeDb,
  onRebootOta,
  onEnterDfu,
  onFactoryResetConfig,
  firmwareFlashDevice,
  protocol,
  onSetConfig,
  onCommit,
  securityConfig,
  onExportPrivateKey,
  onImportPrivateKey,
  localNodeNum,
  localNodeLabel,
  meshcorePublicKey,
  meshcoreNodeId,
  onExportDeviceBackup,
  onImportDeviceBackup,
}: Props) {
  const { t } = useTranslation();
  const { addToast } = useToast();

  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [nodeDbPreserveFavorites, setNodeDbPreserveFavorites] = useState(false);
  const [confirmInFlight, setConfirmInFlight] = useState(false);

  const isRemoteTarget = configTarget?.mode === 'remote';
  const localOnlyCommandsDisabled = !isConnected || isRemoteTarget;

  const executeWithConfirmation = useCallback((action: PendingAction) => {
    setPendingAction(action);
  }, []);

  const handleConfirm = useCallback(async () => {
    if (!pendingAction || confirmInFlight) return;
    setConfirmInFlight(true);
    try {
      if (pendingAction.showPreserveFavorites) {
        await onResetNodeDb(nodeDbPreserveFavorites);
      } else {
        await pendingAction.action();
      }
      addToast(t('radioPanel.actionCompleted', { name: pendingAction.name }), 'success');
    } catch (err: unknown) {
      console.debug('[renderer/components/AdminPanel] catch:', err);

      if (isMeshtasticSendCutOff(err)) return;
      const message = err instanceof Error ? err.message : pendingAction.name;
      addToast(t('radioPanel.actionFailed', { message }), 'error');
    } finally {
      setConfirmInFlight(false);
      setPendingAction(null);
      setNodeDbPreserveFavorites(false);
    }
  }, [pendingAction, confirmInFlight, nodeDbPreserveFavorites, onResetNodeDb, addToast, t]);

  return (
    <div data-panel-anchor="Admin" className="w-full space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-semibold text-red-400">{t('tabs.admin')}</h2>
        <DocsSiteLink href={panelDocsUrl('admin', protocol ?? 'meshtastic')} />
      </div>

      {!isConnected && (
        <div className="rounded-lg border border-orange-700 bg-orange-900/30 px-4 py-2 text-sm text-orange-300">
          {t('radioPanel.connectToConfigure')}
        </div>
      )}

      {/* Backup / admin (A→Z) first; amber device commands + firmware and red danger last. */}
      {onSetConfig && onCommit ? (
        <AdminPanelDeviceSecuritySections
          configTarget={configTarget}
          onSetConfig={onSetConfig}
          onCommit={onCommit}
          isConnected={isConnected}
          securityConfig={securityConfig ?? null}
          protocol={protocol}
          onExportPrivateKey={onExportPrivateKey}
          onImportPrivateKey={onImportPrivateKey}
          localNodeNum={localNodeNum}
          localNodeLabel={localNodeLabel}
          meshcorePublicKey={meshcorePublicKey}
          meshcoreNodeId={meshcoreNodeId}
          onExportDeviceBackup={onExportDeviceBackup}
          onImportDeviceBackup={onImportDeviceBackup}
        />
      ) : null}

      {/* ═══ Device Commands ═══ */}
      <div className="space-y-3">
        <h3 className="text-sm font-medium text-orange-400">{t('radioPanel.deviceCommands')}</h3>
        <div className="space-y-2 rounded-lg border border-orange-900 p-4">
          <p className="text-xs text-orange-400/80">
            {t('radioPanel.deviceCommandsImmediateWarning')}
          </p>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
            {!isRemoteTarget && (
              <button
                type="button"
                onClick={() => {
                  executeWithConfirmation({
                    name: t('radioPanel.enterDfuName'),
                    title: t('radioPanel.enterDfuTitle'),
                    message: t('radioPanel.enterDfuMessage'),
                    confirmLabel: t('radioPanel.enterDfuConfirm'),
                    action: () => onEnterDfu?.() ?? Promise.resolve(),
                  });
                }}
                disabled={localOnlyCommandsDisabled || !onEnterDfu}
                aria-describedby={!onEnterDfu ? 'admin-unavailable-enterDfu' : undefined}
                data-setting-anchor="admin.deviceCommands.enterDfu"
                className="rounded-lg border border-orange-800/60 bg-orange-900/30 px-4 py-3 text-sm font-medium text-orange-200 transition-colors hover:bg-orange-900/50 disabled:opacity-50"
              >
                {t('radioPanel.enterDfuButton')}
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                executeWithConfirmation({
                  name: t('radioPanel.rebootName'),
                  title: t('radioPanel.rebootTitle'),
                  message: capabilities?.hasCompanionContactManagementConfig
                    ? t('radioPanel.rebootMessageMeshcore')
                    : t('radioPanel.rebootMessageMeshtastic'),
                  confirmLabel: t('radioPanel.rebootConfirm'),
                  action: () => onReboot(2),
                });
              }}
              disabled={!isConnected}
              data-setting-anchor="admin.deviceCommands.reboot"
              className="rounded-lg border border-orange-800/60 bg-orange-900/30 px-4 py-3 text-sm font-medium text-orange-200 transition-colors hover:bg-orange-900/50 disabled:opacity-50"
            >
              {t('radioPanel.rebootButton')}
            </button>

            {!isRemoteTarget && (
              <button
                type="button"
                onClick={() => {
                  executeWithConfirmation({
                    name: t('radioPanel.rebootOtaName'),
                    title: t('radioPanel.rebootOtaTitle'),
                    message: t('radioPanel.rebootOtaMessage'),
                    confirmLabel: t('radioPanel.rebootOtaConfirm'),
                    action: () => onRebootOta?.(10) ?? Promise.resolve(),
                  });
                }}
                disabled={localOnlyCommandsDisabled || !onRebootOta}
                aria-describedby={!onRebootOta ? 'admin-unavailable-rebootOta' : undefined}
                data-setting-anchor="admin.deviceCommands.rebootOta"
                className="rounded-lg border border-orange-800/60 bg-orange-900/30 px-4 py-3 text-sm font-medium text-orange-200 transition-colors hover:bg-orange-900/50 disabled:opacity-50"
              >
                {t('radioPanel.rebootOtaButton')}
              </button>
            )}

            {capabilities?.hasNodeDbReset !== false && (
              <button
                type="button"
                onClick={() => {
                  setNodeDbPreserveFavorites(false);
                  executeWithConfirmation({
                    name: t('radioPanel.resetNodeDbName'),
                    title: t('radioPanel.resetNodeDbTitle'),
                    message: t('radioPanel.resetNodeDbMessage'),
                    confirmLabel: t('radioPanel.resetNodeDbConfirm'),
                    showPreserveFavorites: isRemoteTarget,
                    action: () => onResetNodeDb(false),
                  });
                }}
                disabled={!isConnected}
                data-setting-anchor="admin.deviceCommands.resetNodeDb"
                className="rounded-lg border border-orange-800/60 bg-orange-900/30 px-4 py-3 text-sm font-medium text-orange-200 transition-colors hover:bg-orange-900/50 disabled:opacity-50"
              >
                {t('radioPanel.resetNodeDbButton')}
              </button>
            )}

            {capabilities?.hasShutdown !== false && (
              <button
                type="button"
                onClick={() => {
                  executeWithConfirmation({
                    name: t('radioPanel.shutdownName'),
                    title: t('radioPanel.shutdownTitle'),
                    message: t('radioPanel.shutdownMessage'),
                    confirmLabel: t('radioPanel.shutdownConfirm'),
                    action: () => onShutdown(2),
                  });
                }}
                disabled={!isConnected}
                data-setting-anchor="admin.deviceCommands.shutdown"
                className="rounded-lg border border-orange-800/60 bg-orange-900/30 px-4 py-3 text-sm font-medium text-orange-200 transition-colors hover:bg-orange-900/50 disabled:opacity-50"
              >
                {t('radioPanel.shutdownButton')}
              </button>
            )}
          </div>
          {/* "Why unavailable?" notes for actions this protocol/firmware does not expose. */}
          <div className="space-y-1" data-testid="admin-unavailable-hints">
            <CapabilityUnavailableHint feature="nodeDbReset" capabilities={capabilities} />
            <CapabilityUnavailableHint feature="shutdown" capabilities={capabilities} />
            {!isRemoteTarget && (
              <>
                <CapabilityUnavailableHint
                  id="admin-unavailable-enterDfu"
                  feature="enterDfu"
                  capabilities={capabilities}
                  handlerMissing={!onEnterDfu}
                />
                <CapabilityUnavailableHint
                  id="admin-unavailable-rebootOta"
                  feature="rebootOta"
                  capabilities={capabilities}
                  handlerMissing={!onRebootOta}
                />
              </>
            )}
          </div>
        </div>
      </div>

      {/* ═══ Firmware flash (local USB only) ═══ */}
      {!isRemoteTarget && capabilities?.hasDeviceFirmwareFlash === false && (
        <CapabilityUnavailableHint feature="firmwareFlash" capabilities={capabilities} />
      )}
      {!isRemoteTarget && capabilities?.hasDeviceFirmwareFlash === true && firmwareFlashDevice && (
        <details
          className="group rounded-lg border border-orange-900"
          data-testid="admin-firmware-flash"
          data-setting-anchor="admin.firmware.flashDevice"
        >
          <summary className="hover:bg-ink-800 flex cursor-pointer items-center justify-between rounded-lg px-4 py-3 text-sm font-medium text-orange-400 transition-colors">
            <span>{t('deviceFirmware.title')}</span>
            <DetailsChevron />
          </summary>
          <div className="px-4 pb-4">
            <DeviceFirmwareFlashSection capabilities={capabilities} device={firmwareFlashDevice} />
          </div>
        </details>
      )}

      {/* ═══ Remote shell (Meshtastic REMOTE_SHELL_APP; protocol exception, gated by capability) ═══ */}
      <MeshtasticRemoteShellSection
        capabilities={capabilities}
        isConnected={isConnected}
        targetNodeNum={isRemoteTarget ? configTarget.nodeNum : null}
      />

      {/* ═══ Danger Zone ═══ */}
      {capabilities?.hasFactoryReset === false && (
        <CapabilityUnavailableHint feature="factoryReset" capabilities={capabilities} />
      )}
      {capabilities?.hasFactoryReset !== false && (
        <div className="space-y-3">
          <h3 className="text-sm font-medium text-red-400">{t('radioPanel.dangerZone')}</h3>
          <div className="space-y-2 rounded-lg border border-red-900 p-4">
            <p className="text-xs text-red-400/80">{t('radioPanel.dangerZonePermanent')}</p>
            {!isRemoteTarget && (
              <CapabilityUnavailableHint
                id="admin-unavailable-factoryResetConfig"
                feature="factoryResetConfig"
                capabilities={capabilities}
                handlerMissing={!onFactoryResetConfig}
              />
            )}
            {!isRemoteTarget && (
              <button
                type="button"
                onClick={() => {
                  executeWithConfirmation({
                    name: t('radioPanel.factoryResetConfigName'),
                    title: t('radioPanel.factoryResetConfigTitle'),
                    message: t('radioPanel.factoryResetConfigMessage'),
                    confirmLabel: t('radioPanel.factoryResetConfigConfirm'),
                    danger: true,
                    action: () => onFactoryResetConfig?.() ?? Promise.resolve(),
                  });
                }}
                disabled={!isConnected || !onFactoryResetConfig}
                aria-describedby={
                  !onFactoryResetConfig ? 'admin-unavailable-factoryResetConfig' : undefined
                }
                data-setting-anchor="admin.dangerZone.factoryResetConfig"
                className={buttonClassName('danger', 'md')}
              >
                {t('radioPanel.factoryResetConfigButton')}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                executeWithConfirmation({
                  name: t('radioPanel.factoryResetName'),
                  title: t('radioPanel.factoryResetTitle'),
                  message: t('radioPanel.factoryResetMessage'),
                  confirmLabel: t('radioPanel.factoryResetConfirm'),
                  danger: true,
                  action: () => onFactoryReset(),
                });
              }}
              disabled={!isConnected}
              data-setting-anchor="admin.dangerZone.factoryReset"
              className={buttonClassName('danger', 'md')}
            >
              {t('radioPanel.factoryResetButton')}
            </button>
          </div>
        </div>
      )}

      {/* Confirmation Modal */}
      {pendingAction && (
        <ConfirmModal
          title={pendingAction.title}
          message={pendingAction.message}
          confirmLabel={pendingAction.confirmLabel}
          danger={pendingAction.danger}
          preserveFavorites={
            pendingAction.showPreserveFavorites ? nodeDbPreserveFavorites : undefined
          }
          onPreserveFavoritesChange={
            pendingAction.showPreserveFavorites ? setNodeDbPreserveFavorites : undefined
          }
          confirmDisabled={confirmInFlight}
          onConfirm={() => {
            void handleConfirm();
          }}
          onCancel={() => {
            if (confirmInFlight) return;
            setPendingAction(null);
            setNodeDbPreserveFavorites(false);
          }}
        />
      )}
    </div>
  );
}
