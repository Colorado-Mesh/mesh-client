import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { formatMeshtasticModuleApplyError } from '@/renderer/lib/meshtastic/meshtasticApplyErrorMessage';
import { clearMeshtasticClientNotification } from '@/renderer/lib/meshtastic/meshtasticClientNotification';
import {
  mergeMeshtasticConfigApplyValue,
  stripMeshtasticProtobufMeta,
} from '@/renderer/lib/meshtastic/meshtasticConfigApply';
import { base64ToBytes, bytesToBase64 } from '@/renderer/lib/securityKeyBytes';
import type { ConfigTargetContext, MeshProtocol } from '@/renderer/lib/types';
import { writeClipboardText } from '@/renderer/lib/writeClipboardText';
import { KEY_BACKUP_DOCS_URL } from '@/shared/docsSite';

import { asAppTranslationKey } from '../lib/i18nKeys';
import { ConfigApplyNotice } from './ConfigApplyNotice';
import { ConfirmModal } from './ConfirmModal';
import { useToast } from './Toast';
import { DocsSiteLink } from './ui/DocsSiteLink';
import { INPUT_BOX_SM_CLASS, TEXTAREA_BOX_SM_CLASS } from './ui/formClasses';
import { SettingsSection } from './ui/SettingsSection';

export interface SecurityConfig {
  publicKey: Uint8Array;
  privateKey?: Uint8Array;
  adminKey: Uint8Array[];
  isManaged: boolean;
  serialEnabled: boolean;
  debugLogApiEnabled: boolean;
  adminChannelEnabled: boolean;
  packetSignaturePolicy?: number;
}

export interface Props {
  configTarget?: ConfigTargetContext;
  onSetConfig: (config: unknown) => Promise<void>;
  onCommit: () => Promise<void>;
  isConnected: boolean;
  securityConfig: SecurityConfig | null;
  protocol?: MeshProtocol;
  onSignData?: (data: Uint8Array) => Promise<Uint8Array | null>;
  onExportPrivateKey?: () => Promise<Uint8Array | null>;
  onImportPrivateKey?: (privateKey: Uint8Array) => Promise<boolean>;
  meshcorePublicKey?: Uint8Array | null;
}

// ─── Main component ─────────────────────────────────────────────

export default function SecurityPanel({
  configTarget,
  onSetConfig,
  onCommit,
  isConnected,
  securityConfig,
  protocol = 'meshtastic',
  onSignData,
  onExportPrivateKey,
  onImportPrivateKey,
  meshcorePublicKey,
}: Props) {
  const { addToast } = useToast();
  const { t } = useTranslation();
  const isMeshcore = protocol === 'meshcore';
  const isRemoteTarget = configTarget?.mode === 'remote';
  const disabled = !isConnected || (configTarget?.mode === 'remote' && !configTarget.isReady);

  // ── Private key reveal
  const [showPrivateKey, setShowPrivateKey] = useState(false);

  // ── Confirmation modal
  const [pendingRegenerate, setPendingRegenerate] = useState(false);
  const [applyingRegen, setApplyingRegen] = useState(false);

  // ── MeshCore crypto state
  const [signDataInput, setSignDataInput] = useState('');
  const [signDataResult, setSignDataResult] = useState<string | null>(null);
  const [signInProgress, setSignInProgress] = useState(false);
  const [exportedPrivateKey, setExportedPrivateKey] = useState<string | null>(null);
  const [exportInProgress, setExportInProgress] = useState(false);
  const [importKeyInput, setImportKeyInput] = useState('');
  const [importInProgress, setImportInProgress] = useState(false);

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

  // ── DM Key regeneration
  const handleRegenerate = useCallback(async () => {
    setPendingRegenerate(false);
    setApplyingRegen(true);
    try {
      await applyConfig({
        publicKey: new Uint8Array(32),
        privateKey: new Uint8Array(32),
      });
      addToast(t('securityPanel.keyRegenRequested'), 'success');
    } catch (err) {
      console.warn('mcL0619 [SecurityPanel] handleRegenerate ' + errLikeToLogString(err));
      addToast(
        t('securityPanel.failed', {
          message: formatMeshtasticModuleApplyError(err, t),
        }),
        'error',
      );
    } finally {
      setApplyingRegen(false);
    }
  }, [applyConfig, addToast, t]);

  // ── MeshCore: Sign data
  const handleSignData = useCallback(async () => {
    if (!onSignData || !signDataInput.trim()) return;
    setSignInProgress(true);
    setSignDataResult(null);
    try {
      const dataBytes = new TextEncoder().encode(signDataInput);
      const signature = await onSignData(dataBytes);
      if (signature) {
        setSignDataResult(bytesToBase64(signature));
        addToast(t('securityPanel.dataSigned'), 'success');
      } else {
        addToast(t('securityPanel.signNoResult'), 'error');
      }
    } catch (err) {
      console.warn('mcL0622 [SecurityPanel] handleSignData ' + errLikeToLogString(err));
      addToast(
        t('securityPanel.signFailed', {
          message: err instanceof Error ? err.message : t('common.unknown'),
        }),
        'error',
      );
    } finally {
      setSignInProgress(false);
    }
  }, [onSignData, signDataInput, addToast, t]);

  // ── MeshCore: Export private key
  const handleExportPrivateKey = useCallback(async () => {
    if (!onExportPrivateKey) return;
    setExportInProgress(true);
    try {
      const key = await onExportPrivateKey();
      if (key) {
        setExportedPrivateKey(bytesToBase64(key));
        addToast(t('securityPanel.privateKeyExported'), 'success');
      } else {
        addToast(t('securityPanel.exportNoKey'), 'error');
      }
    } catch (err) {
      console.warn('mcL0623 [SecurityPanel] handleExportPrivateKey ' + errLikeToLogString(err));
      addToast(
        t('securityPanel.exportFailed', {
          message: err instanceof Error ? err.message : t('common.unknown'),
        }),
        'error',
      );
    } finally {
      setExportInProgress(false);
    }
  }, [onExportPrivateKey, addToast, t]);

  // ── MeshCore: Import private key
  const handleImportPrivateKey = useCallback(async () => {
    if (!onImportPrivateKey || !importKeyInput.trim()) return;
    setImportInProgress(true);
    try {
      const keyBytes = base64ToBytes(importKeyInput.trim());
      const success = await onImportPrivateKey(keyBytes);
      if (success) {
        addToast(t('securityPanel.privateKeyImported'), 'success');
        setImportKeyInput('');
      } else {
        addToast(t('securityPanel.importFailed'), 'error');
      }
    } catch (err) {
      console.warn('mcL0624 [SecurityPanel] handleImportPrivateKey ' + errLikeToLogString(err));
      addToast(
        t('securityPanel.importFailedWithMessage', {
          message: err instanceof Error ? err.message : t('common.unknown'),
        }),
        'error',
      );
    } finally {
      setImportInProgress(false);
    }
  }, [onImportPrivateKey, importKeyInput, addToast, t]);

  const publicKeyB64 = isMeshcore
    ? meshcorePublicKey?.length
      ? bytesToBase64(meshcorePublicKey)
      : ''
    : securityConfig
      ? bytesToBase64(securityConfig.publicKey)
      : '';
  const privateKeyB64 =
    !isMeshcore && securityConfig?.privateKey?.length
      ? bytesToBase64(securityConfig.privateKey)
      : '';

  return (
    <div data-panel-anchor="Security" className="w-full max-w-5xl space-y-6 p-4">
      <div className="flex justify-end">
        <DocsSiteLink href={KEY_BACKUP_DOCS_URL} />
      </div>
      {!isConnected && (
        <p className="text-muted py-4 text-center text-sm">{t('securityPanel.connectToManage')}</p>
      )}

      {configTarget?.mode === 'remote' && configTarget.isLoading && (
        <p className="text-muted text-sm">{t('configureNode.loading')}</p>
      )}

      {configTarget?.mode === 'remote' && configTarget.error && (
        <p className="text-sm text-red-400">{t(asAppTranslationKey(configTarget.error))}</p>
      )}

      {!isMeshcore && <ConfigApplyNotice />}

      {/* ── DM Keys ─────────────────────────────────────────────── */}
      <SettingsSection title={t('securityPanel.sectionDmKeys')} bodyClassName="space-y-4">
        <div data-setting-anchor="security.dmKeys.publicKey" className="space-y-1">
          <label htmlFor="security-public-key" className="text-muted text-sm">
            {t('securityPanel.publicKeyLabel')}
          </label>
          <div className="flex items-center gap-2">
            <input
              id="security-public-key"
              type="text"
              value={publicKeyB64}
              readOnly
              className={`${INPUT_BOX_SM_CLASS} flex-1 font-mono`}
            />
            <button
              type="button"
              disabled={disabled || !publicKeyB64}
              aria-label={t('securityPanel.copyPublicKey')}
              className="text-muted border-ink-600 hover:text-ink-200 shrink-0 rounded-lg border px-3 py-2 text-xs disabled:opacity-50"
              onClick={() => {
                void writeClipboardText(publicKeyB64)
                  .then(() => {
                    addToast(t('securityPanel.publicKeyCopied'), 'success');
                  })
                  .catch((e: unknown) => {
                    addToast(
                      t('securityPanel.failed', { message: errLikeToLogString(e) }),
                      'error',
                    );
                  });
              }}
            >
              {t('securityPanel.copyPublicKey')}
            </button>
          </div>
          {!isRemoteTarget && !isMeshcore && (
            <p className="text-muted text-xs">{t('securityPanel.remoteAdminSetupHint')}</p>
          )}
        </div>
        {!isRemoteTarget && !isMeshcore && (
          <>
            <div data-setting-anchor="security.dmKeys.privateKey" className="space-y-1">
              <label htmlFor="security-private-key" className="text-muted text-sm">
                {t('securityPanel.privateKeyLabel')}
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="security-private-key"
                  type={showPrivateKey ? 'text' : 'password'}
                  value={privateKeyB64}
                  readOnly
                  className={`${INPUT_BOX_SM_CLASS} flex-1 font-mono`}
                />
                <button
                  type="button"
                  onClick={() => {
                    setShowPrivateKey((s) => !s);
                  }}
                  disabled={disabled}
                  className="text-muted hover:text-ink-300 px-3 py-2 text-xs disabled:opacity-50"
                >
                  {showPrivateKey ? t('common.hide') : t('common.show')}
                </button>
              </div>
              <p className="text-muted text-xs">{t('securityPanel.privateKeyHint')}</p>
            </div>
            <button
              data-setting-anchor="security.dmKeys.regenerateKeys"
              type="button"
              onClick={() => {
                setPendingRegenerate(true);
              }}
              disabled={disabled || applyingRegen || !securityConfig}
              className="w-full rounded-lg border border-orange-700/60 bg-orange-700/40 px-4 py-2 text-sm font-medium text-orange-300 transition-colors hover:bg-orange-700/60 disabled:opacity-50"
            >
              {applyingRegen
                ? t('securityPanel.regeneratingKeys')
                : t('securityPanel.regenerateKeys')}
            </button>
          </>
        )}
        {isMeshcore && !isRemoteTarget && (
          <p className="text-muted text-xs">{t('securityPanel.meshcorePrivateKeyHint')}</p>
        )}
      </SettingsSection>

      {/* ── MeshCore Crypto Operations ───────────────────────────────── */}
      {protocol === 'meshcore' && (onSignData || onExportPrivateKey || onImportPrivateKey) && (
        <SettingsSection
          title={t('securityPanel.sectionMeshcoreCrypto')}
          description={t('securityPanel.meshcoreCryptoDesc')}
          bodyClassName="space-y-4"
        >
          {/* Sign Data */}
          {onSignData && (
            <div data-setting-anchor="security.crypto.signData" className="space-y-2">
              <label htmlFor="meshcore-sign-input" className="text-muted text-sm">
                {t('securityPanel.signDataLabel')}
              </label>
              <textarea
                id="meshcore-sign-input"
                value={signDataInput}
                onChange={(e) => {
                  setSignDataInput(e.target.value);
                }}
                placeholder={t('securityPanel.signTextPlaceholder')}
                disabled={disabled || signInProgress}
                className={`${TEXTAREA_BOX_SM_CLASS} w-full font-mono`}
                rows={2}
              />
              <button
                type="button"
                onClick={() => {
                  void handleSignData();
                }}
                disabled={disabled || signInProgress || !signDataInput.trim()}
                className="bg-secondary-dark border-ink-600 text-ink-200 hover:bg-ink-700 w-full rounded-lg border px-4 py-2 text-sm transition-colors disabled:opacity-50"
              >
                {signInProgress ? t('securityPanel.signing') : t('securityPanel.signDataButton')}
              </button>
              {signDataResult && (
                <div className="space-y-1">
                  <span className="text-muted text-xs">
                    {t('securityPanel.signatureBase64Label')}
                  </span>
                  <div className="bg-secondary-dark border-ink-600 text-ink-200 rounded border p-2 font-mono text-xs break-all">
                    {signDataResult}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Export Private Key */}
          {onExportPrivateKey && (
            <div data-setting-anchor="security.crypto.exportPrivateKey" className="space-y-2">
              <button
                type="button"
                onClick={() => {
                  void handleExportPrivateKey();
                }}
                disabled={disabled || exportInProgress}
                className="bg-secondary-dark border-ink-600 text-ink-200 hover:bg-ink-700 w-full rounded-lg border px-4 py-2 text-sm transition-colors disabled:opacity-50"
              >
                {exportInProgress
                  ? t('securityPanel.exportingPrivateKey')
                  : t('securityPanel.exportPrivateKeyButton')}
              </button>
              {exportedPrivateKey && (
                <div className="space-y-1">
                  <span className="text-muted text-xs">
                    {t('securityPanel.privateKeyBase64Label')}
                  </span>
                  <div className="bg-secondary-dark border-ink-600 text-ink-200 rounded border p-2 font-mono text-xs break-all">
                    {exportedPrivateKey}
                  </div>
                  <p className="text-xs text-orange-400">{t('securityPanel.exportKeyWarning')}</p>
                </div>
              )}
            </div>
          )}

          {/* Import Private Key */}
          {onImportPrivateKey && (
            <div data-setting-anchor="security.crypto.importPrivateKey" className="space-y-2">
              <label htmlFor="meshcore-import-key" className="text-muted text-sm">
                {t('securityPanel.importPrivateKeyLabel')}
              </label>
              <textarea
                id="meshcore-import-key"
                value={importKeyInput}
                onChange={(e) => {
                  setImportKeyInput(e.target.value);
                }}
                placeholder={t('securityPanel.importKeyPlaceholder')}
                disabled={disabled || importInProgress}
                className={`${TEXTAREA_BOX_SM_CLASS} w-full font-mono`}
                rows={2}
              />
              <button
                type="button"
                onClick={() => {
                  void handleImportPrivateKey();
                }}
                disabled={disabled || importInProgress || !importKeyInput.trim()}
                className="bg-secondary-dark border-ink-600 text-ink-200 hover:bg-ink-700 w-full rounded-lg border px-4 py-2 text-sm transition-colors disabled:opacity-50"
              >
                {importInProgress
                  ? t('securityPanel.importingPrivateKey')
                  : t('securityPanel.importPrivateKeyButton')}
              </button>
            </div>
          )}
        </SettingsSection>
      )}

      {pendingRegenerate && (
        <ConfirmModal
          title={t('securityPanel.regenerateKeys')}
          message={t('securityPanel.regenerateKeysConfirm')}
          confirmLabel={t('common.confirm')}
          danger
          onConfirm={() => {
            void handleRegenerate();
          }}
          onCancel={() => {
            setPendingRegenerate(false);
          }}
        />
      )}
    </div>
  );
}
