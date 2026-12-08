/* eslint-disable react-hooks/set-state-in-effect */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useMeshtasticExtraConfigFields } from '@/renderer/hooks/useMeshtasticExtraConfigFields';
import { hasKeyArchiveForNode } from '@/renderer/lib/deviceBackup/deviceBackupKeys';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { syncMeshcoreActiveIdentityFromBackup } from '@/renderer/lib/letsMeshJwt';
import { loadMeshcoreKeyBackup } from '@/renderer/lib/meshcoreKeyBackupStorage';
import { formatMeshtasticModuleApplyError } from '@/renderer/lib/meshtastic/meshtasticApplyErrorMessage';
import { clearMeshtasticClientNotification } from '@/renderer/lib/meshtastic/meshtasticClientNotification';
import {
  mergeMeshtasticConfigApplyValue,
  stripMeshtasticProtobufMeta,
} from '@/renderer/lib/meshtastic/meshtasticConfigApply';
import { SECURITY_EXTRA_FIELDS } from '@/renderer/lib/meshtastic/meshtasticExtraConfigFields';
import { loadMeshtasticDmKeyBackup } from '@/renderer/lib/meshtasticDmKeyBackupStorage';
import { useRadioProvider } from '@/renderer/lib/radio/providerFactory';
import { base64ToBytes, bytesToBase64, isValidBase64Key } from '@/renderer/lib/securityKeyBytes';
import type { ConfigTargetContext, MeshProtocol } from '@/renderer/lib/types';
import type { DeviceBackupApplySummary } from '@/shared/deviceBackupTypes';

import { ConfigApplyNotice } from './ConfigApplyNotice';
import { DeviceBackupRestoreWizard } from './DeviceBackupRestoreWizard';
import { DeviceBackupSection } from './DeviceBackupSection';
import { KeyBackupRestoreSection } from './KeyBackupRestoreSection';
import { MeshtasticExtraConfigField } from './MeshtasticExtraConfigField';
import type { SecurityConfig } from './SecurityPanel';
import { useToast } from './Toast';
import { buttonClassName } from './ui/Button';
import { INPUT_BOX_SM_CLASS } from './ui/formClasses';
import { SettingsCollapsible } from './ui/SettingsSection';

const MAX_ADMIN_KEYS = 3;

export interface AdminPanelDeviceSecuritySectionsProps {
  configTarget?: ConfigTargetContext;
  onSetConfig: (config: unknown) => Promise<void>;
  onCommit: () => Promise<void>;
  isConnected: boolean;
  securityConfig: SecurityConfig | null;
  protocol?: MeshProtocol;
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

function ConfigToggle({
  label,
  checked,
  onChange,
  disabled,
  description,
  anchorId,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled: boolean;
  description?: string;
  anchorId?: string;
}) {
  return (
    <div data-setting-anchor={anchorId} className="space-y-1">
      <div className="flex items-center justify-between">
        <span className="text-ink-300 text-sm">{label}</span>
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          onClick={() => {
            onChange(!checked);
          }}
          disabled={disabled}
          className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus:outline-none disabled:opacity-50 ${
            checked ? 'bg-brand-green' : 'bg-ink-600'
          }`}
        >
          <span
            className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
              checked ? 'translate-x-4.5' : 'translate-x-0.75'
            }`}
          />
        </button>
      </div>
      {description && <p className="text-muted text-xs">{description}</p>}
    </div>
  );
}

function ApplyButton({
  label,
  onClick,
  applying,
  disabled,
}: {
  label: string;
  onClick: () => void;
  applying: boolean;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || applying}
      className={buttonClassName('primary', 'md')}
    >
      {applying ? t('securityPanel.applying') : label}
    </button>
  );
}

export function AdminPanelDeviceSecuritySections({
  configTarget,
  onSetConfig,
  onCommit,
  isConnected,
  securityConfig,
  protocol = 'meshtastic',
  onExportPrivateKey,
  onImportPrivateKey,
  localNodeNum,
  localNodeLabel,
  meshcorePublicKey,
  meshcoreNodeId,
  onExportDeviceBackup,
  onImportDeviceBackup,
}: AdminPanelDeviceSecuritySectionsProps) {
  const { addToast } = useToast();
  const { t } = useTranslation();
  const capabilities = useRadioProvider(protocol);
  // Meshtastic admin keys / managed-device toggles (hasModemPresets); MeshCore uses companion crypto backup.
  const showMeshtasticAdmin = capabilities.hasModemPresets;
  const isRemoteTarget = configTarget?.mode === 'remote';
  const disabled = !isConnected || (configTarget?.mode === 'remote' && !configTarget.isReady);

  const [adminKeys, setAdminKeys] = useState<string[]>([]);
  const [adminKeyErrors, setAdminKeyErrors] = useState<(string | null)[]>([]);
  const [applyingAdmin, setApplyingAdmin] = useState(false);

  const [isManaged, setIsManaged] = useState(false);
  const [serialEnabled, setSerialEnabled] = useState(false);
  const [debugLogApiEnabled, setDebugLogApiEnabled] = useState(false);
  const [adminChannelEnabled, setAdminChannelEnabled] = useState(false);
  const [applyingToggles, setApplyingToggles] = useState(false);
  const securityExtra = useMeshtasticExtraConfigFields(
    showMeshtasticAdmin ? securityConfig : undefined,
    SECURITY_EXTRA_FIELDS,
  );

  const [safeStorageAvailable, setSafeStorageAvailable] = useState<boolean | null>(null);
  const [wizardMode, setWizardMode] = useState<'backup' | 'restore' | null>(null);

  useEffect(() => {
    if (!securityConfig || !showMeshtasticAdmin) return;
    setAdminKeys(securityConfig.adminKey.map(bytesToBase64));
    setAdminKeyErrors(securityConfig.adminKey.map(() => null));
    setIsManaged(securityConfig.isManaged);
    setSerialEnabled(securityConfig.serialEnabled);
    setDebugLogApiEnabled(securityConfig.debugLogApiEnabled);
    setAdminChannelEnabled(securityConfig.adminChannelEnabled);
  }, [securityConfig, showMeshtasticAdmin]);

  useEffect(() => {
    void window.electronAPI.secureSecrets
      .status()
      .then(({ persistent }) => {
        setSafeStorageAvailable(persistent);
      })
      .catch(() => {
        setSafeStorageAvailable(false);
      });
  }, []);

  const applyConfig = useCallback(
    async (value: Partial<SecurityConfig>) => {
      if (!securityConfig) return;
      clearMeshtasticClientNotification();
      const merged = mergeMeshtasticConfigApplyValue(
        securityConfig,
        value,
      ) as unknown as SecurityConfig;
      let payload: SecurityConfig = merged;
      if (isRemoteTarget && (!merged.privateKey || merged.privateKey.length === 0)) {
        payload = {
          publicKey: merged.publicKey,
          adminKey: merged.adminKey,
          isManaged: merged.isManaged,
          serialEnabled: merged.serialEnabled,
          debugLogApiEnabled: merged.debugLogApiEnabled,
          adminChannelEnabled: merged.adminChannelEnabled,
          packetSignaturePolicy: merged.packetSignaturePolicy,
        };
      }
      await onSetConfig({
        payloadVariant: {
          case: 'security',
          value: stripMeshtasticProtobufMeta(payload as unknown as Record<string, unknown>),
        },
      });
      await onCommit();
    },
    [onSetConfig, onCommit, securityConfig, isRemoteTarget],
  );

  const handleApplyAdminKeys = useCallback(async () => {
    const errors = adminKeys.map((k) => {
      if (k.trim() === '') return null;
      return isValidBase64Key(k) ? null : t('securityPanel.invalidAdminKey');
    });
    setAdminKeyErrors(errors);
    if (errors.some((e) => e !== null)) return;

    setApplyingAdmin(true);
    try {
      const parsed = adminKeys.filter((k) => k.trim() !== '').map((k) => base64ToBytes(k.trim()));
      await applyConfig({ adminKey: parsed });
      addToast(t('securityPanel.adminKeysApplied'), 'success');
    } catch (err) {
      console.warn(
        'mcL0620 [AdminPanelDeviceSecuritySections] handleApplyAdminKeys ' +
          errLikeToLogString(err),
      );
      addToast(
        t('securityPanel.failed', {
          message: formatMeshtasticModuleApplyError(err, t),
        }),
        'error',
      );
    } finally {
      setApplyingAdmin(false);
    }
  }, [adminKeys, applyConfig, addToast, t]);

  const handleApplyToggles = useCallback(async () => {
    if (!securityExtra.result.ok) {
      addToast(
        t('meshtasticExtraConfig.applyInvalid', {
          section: t('securityPanel.sectionAdminSettings'),
        }),
        'error',
      );
      return;
    }
    setApplyingToggles(true);
    try {
      await applyConfig({
        isManaged,
        serialEnabled,
        debugLogApiEnabled,
        adminChannelEnabled,
        ...securityExtra.result.overrides,
      });
      addToast(t('securityPanel.adminSettingsApplied'), 'success');
    } catch (err) {
      console.warn(
        'mcL0621 [AdminPanelDeviceSecuritySections] handleApplyToggles ' + errLikeToLogString(err),
      );
      addToast(
        t('securityPanel.failed', {
          message: formatMeshtasticModuleApplyError(err, t),
        }),
        'error',
      );
    } finally {
      setApplyingToggles(false);
    }
  }, [
    isManaged,
    serialEnabled,
    debugLogApiEnabled,
    adminChannelEnabled,
    securityExtra.result,
    applyConfig,
    addToast,
    t,
  ]);

  const localNodeKey = showMeshtasticAdmin ? localNodeNum : meshcoreNodeId;

  const onMeshtasticBackup = useCallback((): Promise<{
    publicKey: Uint8Array;
    privateKey: Uint8Array;
  } | null> => {
    if (!securityConfig?.privateKey?.length) return Promise.resolve(null);
    if (securityConfig.publicKey.length !== 32 || securityConfig.privateKey.length !== 32) {
      return Promise.resolve(null);
    }
    return Promise.resolve({
      publicKey: securityConfig.publicKey,
      privateKey: securityConfig.privateKey,
    });
  }, [securityConfig]);

  const onMeshtasticRestore = useCallback(
    async (publicKey: Uint8Array, privateKey: Uint8Array) => {
      await applyConfig({ publicKey, privateKey });
      return true;
    },
    [applyConfig],
  );

  const onMeshcoreBackup = useCallback(async () => {
    if (!onExportPrivateKey || !meshcorePublicKey?.length) return null;
    const privateKey = await onExportPrivateKey();
    if (!privateKey?.length) return null;
    return { publicKey: meshcorePublicKey, privateKey };
  }, [onExportPrivateKey, meshcorePublicKey]);

  const onMeshcoreRestore = useCallback(
    async (publicKey: Uint8Array, privateKey: Uint8Array) => {
      if (!onImportPrivateKey) return false;
      const ok = await onImportPrivateKey(privateKey);
      if (!ok) return false;
      await syncMeshcoreActiveIdentityFromBackup(publicKey, privateKey);
      return true;
    },
    [onImportPrivateKey],
  );

  const canBackup = showMeshtasticAdmin
    ? !!securityConfig?.privateKey?.length &&
      securityConfig.publicKey.length === 32 &&
      securityConfig.privateKey.length === 32
    : meshcorePublicKey?.length === 32 && !!onExportPrivateKey;

  const showKeyBackup = !isRemoteTarget;
  const showDeviceBackup = !isRemoteTarget && onExportDeviceBackup && onImportDeviceBackup;
  const keyBackupProtocol = showMeshtasticAdmin ? 'meshtastic' : 'meshcore';
  const showWizards = Boolean(showKeyBackup && showDeviceBackup);
  const hasLocalKeyArchive = hasKeyArchiveForNode(keyBackupProtocol, localNodeKey);
  const deviceBackupFileName = showMeshtasticAdmin
    ? 'mesh-client-meshtastic-device-backup.mesh-backup.json'
    : 'mesh-client-meshcore-device-backup.mesh-backup.json';

  const restoreLocalKeys = useCallback(async () => {
    if (localNodeKey == null) return;
    try {
      const loaded =
        keyBackupProtocol === 'meshtastic'
          ? await loadMeshtasticDmKeyBackup(localNodeKey)
          : await loadMeshcoreKeyBackup(localNodeKey);
      if (!loaded) {
        addToast(t('securityPanel.noBackupFound'), 'error');
        return;
      }
      const ok =
        keyBackupProtocol === 'meshtastic'
          ? await onMeshtasticRestore(loaded.publicKey, loaded.privateKey)
          : await onMeshcoreRestore(loaded.publicKey, loaded.privateKey);
      addToast(
        ok ? t('securityPanel.restoreVerifySuccess') : t('securityPanel.restoreVerifyFailed'),
        ok ? 'success' : 'error',
      );
    } catch (err) {
      console.warn(
        'mcL1595 [AdminPanelDeviceSecuritySections] restoreLocalKeys ' + errLikeToLogString(err),
      );
      addToast(
        t('securityPanel.restoreFailed', {
          message: err instanceof Error ? err.message : t('securityPanel.unknownError'),
        }),
        'error',
      );
    }
  }, [localNodeKey, keyBackupProtocol, onMeshtasticRestore, onMeshcoreRestore, addToast, t]);

  if (!showMeshtasticAdmin && !showKeyBackup && !showDeviceBackup) {
    return null;
  }

  return (
    <div className="space-y-3">
      {configTarget?.mode === 'remote' && configTarget.isLoading && (
        <p className="text-muted text-sm">{t('configureNode.loading')}</p>
      )}

      {configTarget?.mode === 'remote' && configTarget.error && (
        <p className="text-sm text-red-400">{t(configTarget.error)}</p>
      )}

      {showMeshtasticAdmin && <ConfigApplyNotice />}

      {showWizards && (
        <div className="space-y-2">
          <p className="text-muted text-xs">{t('deviceBackup.wizardsIntro')}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={disabled}
              data-setting-anchor="admin.deviceBackup.wizard"
              aria-label={t('deviceBackup.backupThisRadioAria')}
              className={buttonClassName('primary', 'sm')}
              onClick={() => {
                setWizardMode('backup');
              }}
            >
              {t('deviceBackup.backupThisRadio')}
            </button>
            <button
              type="button"
              disabled={disabled}
              data-setting-anchor="admin.deviceRestore.wizard"
              aria-label={t('deviceBackup.restoreThisRadioAria')}
              className={buttonClassName('secondary', 'sm')}
              onClick={() => {
                setWizardMode('restore');
              }}
            >
              {t('deviceBackup.restoreThisRadio')}
            </button>
          </div>
        </div>
      )}

      {showMeshtasticAdmin && (
        <>
          <SettingsCollapsible
            defaultOpen={false}
            anchorId="admin.adminKeys.keys"
            title={t('securityPanel.sectionAdminKeys')}
            description={t('securityPanel.adminKeysIntro', { max: MAX_ADMIN_KEYS })}
            bodyClassName="space-y-4"
          >
            <div className="space-y-3">
              {adminKeys.map((key, i) => (
                <div key={i} className="space-y-1">
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={key}
                      onChange={(e) => {
                        const updated = [...adminKeys];
                        updated[i] = e.target.value;
                        setAdminKeys(updated);
                        const errs = [...adminKeyErrors];
                        errs[i] = null;
                        setAdminKeyErrors(errs);
                      }}
                      disabled={disabled}
                      placeholder={t('securityPanel.adminKeyPlaceholder')}
                      className={`${INPUT_BOX_SM_CLASS} flex-1 font-mono`}
                      aria-label={t('securityPanel.adminKeyLabel', { number: i + 1 })}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setAdminKeys(adminKeys.filter((_, j) => j !== i));
                        setAdminKeyErrors(adminKeyErrors.filter((_, j) => j !== i));
                      }}
                      disabled={disabled}
                      className="px-2 py-2 text-xs text-red-400 hover:text-red-300 disabled:opacity-50"
                      aria-label={t('securityPanel.removeAdminKey', { number: i + 1 })}
                    >
                      {t('securityPanel.removeAdminKeyButton')}
                    </button>
                  </div>
                  {adminKeyErrors[i] && <p className="text-xs text-red-400">{adminKeyErrors[i]}</p>}
                </div>
              ))}
            </div>
            {adminKeys.length < MAX_ADMIN_KEYS && (
              <button
                type="button"
                onClick={() => {
                  setAdminKeys([...adminKeys, '']);
                  setAdminKeyErrors([...adminKeyErrors, null]);
                }}
                disabled={disabled}
                className="text-muted border-ink-600 hover:border-ink-500 hover:text-ink-300 w-full rounded-lg border border-dashed px-4 py-2 text-sm transition-colors disabled:opacity-50"
              >
                {t('securityPanel.addAdminKey')}
              </button>
            )}
            <ApplyButton
              label={t('securityPanel.applyAdminKeys')}
              onClick={() => {
                void handleApplyAdminKeys();
              }}
              applying={applyingAdmin}
              disabled={disabled || !securityConfig}
            />
          </SettingsCollapsible>

          <SettingsCollapsible
            defaultOpen={false}
            title={t('securityPanel.sectionAdminSettings')}
            bodyClassName="space-y-4"
          >
            <ConfigToggle
              anchorId="admin.adminSettings.managedDevice"
              label={t('securityPanel.managedDevice')}
              checked={isManaged}
              onChange={setIsManaged}
              disabled={disabled}
              description={t('securityPanel.managedDeviceDesc')}
            />
            <ConfigToggle
              anchorId="admin.adminSettings.serialConsole"
              label={t('securityPanel.serialConsole')}
              checked={serialEnabled}
              onChange={setSerialEnabled}
              disabled={disabled}
              description={t('securityPanel.serialConsoleDesc')}
            />
            <ConfigToggle
              anchorId="admin.adminSettings.debugLogApi"
              label={t('securityPanel.debugLogApi')}
              checked={debugLogApiEnabled}
              onChange={setDebugLogApiEnabled}
              disabled={disabled}
              description={t('securityPanel.debugLogApiDesc')}
            />
            <ConfigToggle
              anchorId="admin.adminSettings.adminChannel"
              label={t('securityPanel.adminChannel')}
              checked={adminChannelEnabled}
              onChange={setAdminChannelEnabled}
              disabled={disabled}
              description={t('securityPanel.adminChannelDesc')}
            />
            <MeshtasticExtraConfigField
              anchorId="admin.adminSettings.packetSignaturePolicy"
              spec={SECURITY_EXTRA_FIELDS.packetSignaturePolicy}
              state={securityExtra}
              disabled={disabled}
            />
            <ApplyButton
              label={t('securityPanel.applySettings')}
              onClick={() => {
                void handleApplyToggles();
              }}
              applying={applyingToggles}
              disabled={disabled || !securityConfig}
            />
          </SettingsCollapsible>
        </>
      )}

      {/* A→Z by English title: Admin Keys, Administration Settings, Full device backup, Key Backup. */}
      {showDeviceBackup ? (
        <SettingsCollapsible
          defaultOpen={false}
          anchorId="admin.deviceBackup.full"
          title={t('securityPanel.sectionDeviceBackup')}
          bodyClassName="space-y-4"
        >
          <DeviceBackupSection
            description={
              showMeshtasticAdmin
                ? t('deviceBackup.meshtasticExportDescription')
                : t('deviceBackup.meshcoreExportDescription')
            }
            defaultFileName={deviceBackupFileName}
            disabled={disabled}
            onExport={onExportDeviceBackup}
            onImport={onImportDeviceBackup}
            addToast={addToast}
            keyBackupProtocol={keyBackupProtocol}
            localNodeKey={localNodeKey}
            hasLocalKeyArchive={hasLocalKeyArchive}
            onOpenBackupWizard={
              showWizards
                ? () => {
                    setWizardMode('backup');
                  }
                : undefined
            }
            onOpenRestoreWizard={
              showWizards
                ? () => {
                    setWizardMode('restore');
                  }
                : undefined
            }
            onRestoreLocalKeys={hasLocalKeyArchive ? restoreLocalKeys : undefined}
          />
        </SettingsCollapsible>
      ) : null}

      {showKeyBackup && (
        <SettingsCollapsible
          defaultOpen={false}
          anchorId="admin.keyBackup.backupRestore"
          title={t('securityPanel.sectionKeyBackup')}
          bodyClassName="space-y-4"
        >
          <KeyBackupRestoreSection
            protocol={keyBackupProtocol}
            disabled={disabled}
            safeStorageAvailable={safeStorageAvailable}
            localNodeKey={localNodeKey}
            localNodeLabel={localNodeLabel}
            canBackup={canBackup}
            onMeshtasticBackup={onMeshtasticBackup}
            onMeshcoreBackup={onMeshcoreBackup}
            onMeshtasticRestore={onMeshtasticRestore}
            onMeshcoreRestore={onMeshcoreRestore}
            addToast={addToast}
          />
        </SettingsCollapsible>
      )}

      {wizardMode != null &&
      showWizards &&
      onExportDeviceBackup != null &&
      onImportDeviceBackup != null ? (
        <DeviceBackupRestoreWizard
          mode={wizardMode}
          protocol={keyBackupProtocol}
          disabled={disabled}
          safeStorageAvailable={safeStorageAvailable}
          localNodeKey={localNodeKey}
          localNodeLabel={localNodeLabel}
          canBackup={canBackup}
          defaultFileName={deviceBackupFileName}
          onMeshtasticBackup={onMeshtasticBackup}
          onMeshcoreBackup={onMeshcoreBackup}
          onMeshtasticRestore={onMeshtasticRestore}
          onMeshcoreRestore={onMeshcoreRestore}
          onExportDeviceBackup={onExportDeviceBackup}
          onImportDeviceBackup={onImportDeviceBackup}
          addToast={addToast}
          onClose={() => {
            setWizardMode(null);
          }}
        />
      ) : null}
    </div>
  );
}
