import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ConfirmModal } from '@/renderer/components/ConfirmModal';
import { RemotePathCapabilityChip } from '@/renderer/components/remote/RemotePathCapabilityChip';
import { useToast } from '@/renderer/components/Toast';
import { useRemotePathCapability } from '@/renderer/hooks/useRemotePathCapability';
import {
  ensureRncpDestinationReachable,
  isRncpHexHash,
} from '@/renderer/lib/ensureRncpDestinationReachable';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import i18n from '@/renderer/lib/i18n';
import { pushRncpListenerPolicy } from '@/renderer/lib/pushRncpListenerPolicy';
import type { RemoteSettings } from '@/renderer/lib/remoteSettingsStorage';
import { parseReticulumDestinationInput } from '@/renderer/lib/reticulum/reticulumDestinationInput';
import { isRncpPickerAllowlistError } from '@/renderer/lib/rncpListenerApply';
import {
  acceptRncpOffer,
  rejectRncpOffer,
  toastRncpRequestEnableResult,
} from '@/renderer/lib/rncpTransferUiHelpers';
import { sendRncpRequestEnable } from '@/renderer/lib/sendRncpRequestEnable';
import { writeClipboardText } from '@/renderer/lib/writeClipboardText';
import { useReticulumInboundPolicyStore } from '@/renderer/stores/reticulumInboundPolicyStore';
import { useReticulumRemoteAddressStore } from '@/renderer/stores/reticulumRemoteAddressStore';
import { useReticulumTransferIntentStore } from '@/renderer/stores/reticulumTransferIntentStore';
import {
  DEFAULT_RNCP_MAX_RETRY_ATTEMPTS,
  type RncpTransferUiStatus,
  useRncpTransferStore,
} from '@/renderer/stores/rncpTransferStore';
import { resolveRemoteReasonI18nKey } from '@/shared/remote-types';
import { buildRncpRequestEnableMessageBody } from '@/shared/rncpRequestEnable';

import { asAppTranslationKey } from '../../lib/i18nKeys';
import { buttonClassName } from '../ui/Button';
import { chipClass, INPUT_BOX_CLASS } from '../ui/formClasses';

export interface RemoteTransferSectionProps {
  sidecarRunning: boolean;
  settings: RemoteSettings;
}

const TRANSFER_STATUS_BADGE_CLASS: Record<RncpTransferUiStatus, string> = {
  completed: 'bg-green-900/40 text-green-300',
  failed: 'bg-red-900/40 text-red-300',
  cancelled: 'bg-ink-700/60 text-ink-300',
  active: 'bg-indigo-900/40 text-indigo-300',
};

function formatBytes(bytes: number | null): string {
  if (bytes == null) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Reticulum Remote → Transfer: rncp send/fetch, transfer list, inbound offers. */
export function RemoteTransferSection({
  sidecarRunning,
  settings,
}: Readonly<RemoteTransferSectionProps>) {
  const { t } = useTranslation();
  const { addToast } = useToast();

  const transfers = useRncpTransferStore((s) => s.transfers);
  const pendingOffers = useRncpTransferStore((s) => s.pendingOffers);
  const startTransfer = useRncpTransferStore((s) => s.startTransfer);
  const removeOffer = useRncpTransferStore((s) => s.removeOffer);
  const incrementRetry = useRncpTransferStore((s) => s.incrementRetry);

  const savedAddresses = useReticulumRemoteAddressStore((s) => s.addresses);
  const rncpAddresses = useMemo(
    () => [...savedAddresses.values()].filter((a) => a.service === 'rncp'),
    [savedAddresses],
  );

  const upsertInboundPolicy = useReticulumInboundPolicyStore((s) => s.upsert);

  const [mode, setMode] = useState<'send' | 'fetch'>('send');
  const [destinationInput, setDestinationInput] = useState('');
  const [remotePath, setRemotePath] = useState('');
  const [pickedFile, setPickedFile] = useState<string | null>(null);
  const [pickedSaveDir, setPickedSaveDir] = useState<string | null>(null);
  const [enableRequestConfirmOpen, setEnableRequestConfirmOpen] = useState(false);
  const [transferBusy, setTransferBusy] = useState(false);
  const [identity, setIdentity] = useState<{
    identity_hash: string | null;
    rncp_receive_hash: string | null;
  } | null>(null);

  // Prefill from a peer-name context menu (Remote → Transfer). Applied once per request.
  const transferRequest = useReticulumTransferIntentStore((s) => s.request);
  const appliedTransferNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!transferRequest) return;
    if (appliedTransferNonceRef.current === transferRequest.nonce) return;
    appliedTransferNonceRef.current = transferRequest.nonce;
    setMode(transferRequest.mode);
    setDestinationInput(transferRequest.destinationHash);
  }, [transferRequest]);

  const parsedHash = parseReticulumDestinationInput(destinationInput);
  const { capability, loading: capabilityLoading } = useRemotePathCapability(parsedHash);
  const transferAllowed = capability?.transfer_allowed ?? false;

  const resolveLxmfPeerHash = useCallback((destinationHash: string): string | null => {
    const dest = destinationHash.trim().toLowerCase();
    const savedForDest = useReticulumRemoteAddressStore.getState().findByDestination(dest, 'rncp');
    const peer = savedForDest?.lxmf_peer_hash?.trim().toLowerCase() ?? '';
    // Saved lxmf must be a distinct delivery hash — never the rncp.receive dest itself.
    if (!isRncpHexHash(peer) || peer === dest) return null;
    return peer;
  }, []);

  /** Returns true when the transfer may proceed. */
  const assertReachableForTransfer = useCallback(
    async (destinationHash: string, opts: { promptEnable: boolean }): Promise<boolean> => {
      const reach = await ensureRncpDestinationReachable({
        destinationHash,
        lxmfPeerHash: resolveLxmfPeerHash(destinationHash),
      });
      if (reach.status === 'reachable') return true;
      if (reach.status === 'listenerLikelyOff') {
        if (opts.promptEnable) {
          setEnableRequestConfirmOpen(true);
        } else {
          addToast(t('reticulumRemote.transfer.listenerLikelyOffToast'), 'error');
        }
        return false;
      }
      addToast(t('reticulumRemote.transfer.peerUnreachable'), 'error');
      return false;
    },
    [addToast, resolveLxmfPeerHash, t],
  );

  useEffect(() => {
    if (!sidecarRunning) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clear stale identity when the sidecar stops
      setIdentity(null);
      return;
    }
    void window.electronAPI.reticulum.remote
      .getIdentity()
      .then(setIdentity)
      .catch((e: unknown) => {
        console.debug('[RemoteTransferSection] getIdentity ' + errLikeToLogString(e));
      });
  }, [sidecarRunning]);

  const transferList = useMemo(
    () => [...transfers.values()].sort((a, b) => b.updatedAt - a.updatedAt),
    [transfers],
  );
  const offerList = useMemo(() => [...pendingOffers.values()], [pendingOffers]);

  const handlePickFile = useCallback(async () => {
    const res = await window.electronAPI.reticulum.rncp.showOpenFileDialog();
    if (!res.canceled && res.path) setPickedFile(res.path);
  }, []);

  const handlePickSaveDir = useCallback(async () => {
    const res = await window.electronAPI.reticulum.rncp.showSaveDirectoryDialog();
    if (!res.canceled && res.path) setPickedSaveDir(res.path);
  }, []);

  const handleSend = useCallback(async () => {
    if (!parsedHash || !pickedFile) return;
    setTransferBusy(true);
    try {
      if (!(await assertReachableForTransfer(parsedHash, { promptEnable: true }))) return;
      const res = await window.electronAPI.reticulum.rncp.send({
        destination_hash: parsedHash,
        path: pickedFile,
      });
      if (!res.ok || !res.transfer_id) {
        addToast(
          t('reticulumRemote.transfer.sendFailed', { error: res.error ?? t('common.error') }),
          'error',
        );
        return;
      }
      startTransfer({
        transfer_id: res.transfer_id,
        kind: 'send',
        destination_hash: parsedHash,
        file_name: pickedFile.split(/[/\\]/).pop() ?? pickedFile,
        retryArgs: { path: pickedFile },
      });
      setPickedFile(null);
    } catch (e) {
      console.debug('[RemoteTransferSection] send ' + errLikeToLogString(e));
      addToast(t('reticulumRemote.transfer.sendFailed', { error: errLikeToLogString(e) }), 'error');
    } finally {
      setTransferBusy(false);
    }
  }, [addToast, assertReachableForTransfer, parsedHash, pickedFile, startTransfer, t]);

  const handleFetch = useCallback(async () => {
    if (!parsedHash || !remotePath.trim()) return;
    setTransferBusy(true);
    try {
      if (!(await assertReachableForTransfer(parsedHash, { promptEnable: true }))) return;
      const res = await window.electronAPI.reticulum.rncp.fetch({
        destination_hash: parsedHash,
        remote_path: remotePath.trim(),
        save_path: pickedSaveDir ?? undefined,
      });
      if (!res.ok || !res.transfer_id) {
        addToast(
          t('reticulumRemote.transfer.fetchFailed', { error: res.error ?? t('common.error') }),
          'error',
        );
        return;
      }
      startTransfer({
        transfer_id: res.transfer_id,
        kind: 'fetch',
        destination_hash: parsedHash,
        file_name: remotePath.trim().split(/[/\\]/).pop() ?? remotePath.trim(),
        retryArgs: {
          remote_path: remotePath.trim(),
          save_path: pickedSaveDir ?? undefined,
        },
      });
    } catch (e) {
      console.debug('[RemoteTransferSection] fetch ' + errLikeToLogString(e));
      addToast(
        t('reticulumRemote.transfer.fetchFailed', { error: errLikeToLogString(e) }),
        'error',
      );
    } finally {
      setTransferBusy(false);
    }
  }, [
    addToast,
    assertReachableForTransfer,
    parsedHash,
    pickedSaveDir,
    remotePath,
    startTransfer,
    t,
  ]);

  const handleCancel = useCallback(async (transferId: string) => {
    try {
      await window.electronAPI.reticulum.rncp.cancel({ transfer_id: transferId });
    } catch (e) {
      console.warn('mcL0671 [RemoteTransferSection] cancel ' + errLikeToLogString(e));
    }
  }, []);

  const maxRetry = settings.maxRetryAttempts ?? DEFAULT_RNCP_MAX_RETRY_ATTEMPTS;
  /** Blocks concurrent manual/auto retry of the same transfer_id. */
  const retryInFlightRef = useRef(new Set<string>());

  const handleRetry = useCallback(
    async (transferId: string) => {
      if (retryInFlightRef.current.has(transferId)) return;
      const transfer = transfers.get(transferId);
      if (!transfer?.retryArgs) return;
      retryInFlightRef.current.add(transferId);
      try {
        // Do not open the enable-request modal from auto/manual retry loops.
        // Leave retryCount / auto-retry markers alone when the dest is unreachable.
        if (
          !(await assertReachableForTransfer(transfer.destination_hash, { promptEnable: false }))
        ) {
          return;
        }
        if ('path' in transfer.retryArgs) {
          const res = await window.electronAPI.reticulum.rncp.send({
            destination_hash: transfer.destination_hash,
            path: transfer.retryArgs.path,
          });
          if (res.ok && res.transfer_id) {
            // Sidecar returns a new transfer_id — seed the next record after accept.
            const nextRetryCount = incrementRetry(transferId);
            startTransfer({
              transfer_id: res.transfer_id,
              kind: 'send',
              destination_hash: transfer.destination_hash,
              file_name: transfer.file_name,
              retryArgs: transfer.retryArgs,
              retryCount: nextRetryCount,
            });
          }
        } else {
          const res = await window.electronAPI.reticulum.rncp.fetch({
            destination_hash: transfer.destination_hash,
            remote_path: transfer.retryArgs.remote_path,
            save_path: transfer.retryArgs.save_path,
          });
          if (res.ok && res.transfer_id) {
            const nextRetryCount = incrementRetry(transferId);
            startTransfer({
              transfer_id: res.transfer_id,
              kind: 'fetch',
              destination_hash: transfer.destination_hash,
              file_name: transfer.file_name,
              retryArgs: transfer.retryArgs,
              retryCount: nextRetryCount,
            });
          }
        }
      } catch (e) {
        console.warn('mcL0672 [RemoteTransferSection] retry ' + errLikeToLogString(e));
      } finally {
        retryInFlightRef.current.delete(transferId);
      }
    },
    [assertReachableForTransfer, incrementRetry, startTransfer, transfers],
  );

  // Auto-retry each failed transfer once per failure, up to the configured cap.
  // Mark before await so handleRetry identity churn cannot re-enter while a probe runs;
  // handleRetry only bumps retryCount after the sidecar accepts the resubmit.
  const autoRetriedRef = useRef(new Set<string>());
  useEffect(() => {
    if (!settings.autoRetryTransfer) return;
    for (const transfer of transferList) {
      if (transfer.status !== 'failed' || !transfer.retryArgs) continue;
      if (transfer.retryCount >= maxRetry) continue;
      if (autoRetriedRef.current.has(transfer.transfer_id)) continue;
      if (retryInFlightRef.current.has(transfer.transfer_id)) continue;
      autoRetriedRef.current.add(transfer.transfer_id);
      void handleRetry(transfer.transfer_id);
    }
  }, [transferList, settings.autoRetryTransfer, maxRetry, handleRetry]);

  useEffect(() => {
    const liveIds = new Set(transferList.map((t) => t.transfer_id));
    // Deleting during Set iteration is safe per spec (visited entries only).
    for (const id of autoRetriedRef.current) {
      if (!liveIds.has(id)) autoRetriedRef.current.delete(id);
    }
  }, [transferList]);

  const handleReveal = useCallback(async (path: string) => {
    try {
      await window.electronAPI.reticulum.rncp.revealInFolder(path);
    } catch (e) {
      console.debug('[RemoteTransferSection] reveal ' + errLikeToLogString(e));
    }
  }, []);

  const handleAcceptOffer = useCallback(
    async (transferId: string) => {
      await acceptRncpOffer(transferId, {
        removeOffer,
        addToast,
        t,
        logTag: 'RemoteTransferSection',
      });
    },
    [addToast, removeOffer, t],
  );

  const handleRejectOffer = useCallback(
    async (transferId: string) => {
      await rejectRncpOffer(transferId, {
        removeOffer,
        logTag: 'RemoteTransferSection',
      });
    },
    [removeOffer],
  );

  const handleAlwaysDecision = useCallback(
    async (identityHash: string | null | undefined, decision: 'allow' | 'block') => {
      if (!identityHash) return;
      await upsertInboundPolicy({ identity_hash: identityHash, decision });
      const push = await pushRncpListenerPolicy();
      if (!push.ok) {
        console.warn('mcL0673 [RemoteTransferSection] pushPolicy ' + (push.error ?? ''));
        if (isRncpPickerAllowlistError(push.error)) {
          addToast(t('reticulumRemote.settings.rechooseSaveDir'), 'error');
        }
      }
      addToast(
        decision === 'allow'
          ? t('reticulumRemote.transfer.alwaysAllowSaved')
          : t('reticulumRemote.transfer.alwaysBlockSaved'),
        'success',
      );
    },
    [addToast, t, upsertInboundPolicy],
  );

  const copy = useCallback(
    (value: string | null | undefined) => {
      if (!value) return;
      void writeClipboardText(value).catch((e: unknown) => {
        console.debug('[RemoteTransferSection] clipboard ' + errLikeToLogString(e));
      });
      addToast(t('common.copied'), 'success');
    },
    [addToast, t],
  );

  const handleRequestEnable = useCallback(async () => {
    if (!parsedHash || !isRncpHexHash(parsedHash)) {
      addToast(t('reticulumRemote.errors.invalidAddress'), 'error');
      return;
    }
    // Prefer a saved LXMF delivery hash for this rncp dest. Reject missing/invalid
    // or dest-duplicate saved values — never fall back to the rncp.receive hash.
    const savedForDest = useReticulumRemoteAddressStore
      .getState()
      .findByDestination(parsedHash, 'rncp');
    let peerLxmfHash: string;
    if (savedForDest) {
      const peer = savedForDest.lxmf_peer_hash?.trim().toLowerCase() ?? '';
      if (!isRncpHexHash(peer) || peer === parsedHash) {
        addToast(t('reticulumRemote.errors.invalidAddress'), 'error');
        return;
      }
      peerLxmfHash = peer;
    } else {
      // No saved address: treat the destination field as a direct LXMF delivery hash.
      peerLxmfHash = parsedHash;
    }
    const res = await sendRncpRequestEnable(peerLxmfHash);
    toastRncpRequestEnableResult(res, addToast, t);
  }, [addToast, parsedHash, t]);

  const handleConfirmEnableRequest = useCallback(() => {
    setEnableRequestConfirmOpen(false);
    void handleRequestEnable();
  }, [handleRequestEnable]);

  const handleCopyInstructions = useCallback(() => {
    const text = buildRncpRequestEnableMessageBody(
      i18n.t('reticulumRemote.enableRequest.lxmfBody'),
    );
    void writeClipboardText(text).catch((e: unknown) => {
      console.debug('[RemoteTransferSection] clipboard ' + errLikeToLogString(e));
    });
    addToast(t('reticulumRemote.transfer.instructionsCopied'), 'success');
  }, [addToast, t]);

  return (
    <div className="flex h-full min-w-0 flex-col gap-4 overflow-y-auto p-3">
      <div className="border-ink-700/60 bg-ink-800/30 flex flex-wrap items-center gap-3 rounded-lg border p-3">
        <span className="text-ink-400 text-xs">{t('reticulumRemote.transfer.myIdentity')}</span>
        <code className="text-ink-200 text-xs">{identity?.identity_hash ?? '—'}</code>
        <button
          type="button"
          aria-label={t('reticulumRemote.transfer.copyIdentityAria')}
          className="text-xs text-indigo-400 hover:text-indigo-300"
          onClick={() => {
            copy(identity?.identity_hash);
          }}
          disabled={!identity?.identity_hash}
        >
          {t('common.copy')}
        </button>
        <span className="text-ink-400 text-xs">{t('reticulumRemote.transfer.myReceiveDest')}</span>
        <code className="text-ink-200 text-xs">{identity?.rncp_receive_hash ?? '—'}</code>
        <button
          type="button"
          aria-label={t('reticulumRemote.transfer.copyReceiveDestAria')}
          className="text-xs text-indigo-400 hover:text-indigo-300"
          onClick={() => {
            copy(identity?.rncp_receive_hash);
          }}
          disabled={!identity?.rncp_receive_hash}
        >
          {t('common.copy')}
        </button>
      </div>

      {offerList.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-medium text-orange-300">
            {t('reticulumRemote.transfer.pendingOffersTitle')}
          </h3>
          {offerList.map((offer) => (
            <div
              key={offer.transfer_id}
              className="flex flex-wrap items-center gap-2 rounded-lg border border-orange-700/50 bg-orange-900/20 px-3 py-2 text-xs text-orange-100"
            >
              <span className="min-w-0 flex-1 truncate">
                {t('reticulumRemote.transfer.offerLabel', {
                  file: offer.file_name,
                  bytes: formatBytes(offer.bytes),
                })}
              </span>
              <button
                type="button"
                aria-label={t('reticulumRemote.transfer.acceptAria', { file: offer.file_name })}
                onClick={() => void handleAcceptOffer(offer.transfer_id)}
                className="rounded bg-green-800/60 px-2 py-1 text-green-200 hover:bg-green-800"
              >
                {t('reticulumRemote.transfer.accept')}
              </button>
              <button
                type="button"
                aria-label={t('reticulumRemote.transfer.rejectAria', { file: offer.file_name })}
                onClick={() => void handleRejectOffer(offer.transfer_id)}
                className="rounded bg-red-900/60 px-2 py-1 text-red-200 hover:bg-red-900"
              >
                {t('reticulumRemote.transfer.reject')}
              </button>
              <button
                type="button"
                aria-label={t('reticulumRemote.transfer.alwaysAllowAria', {
                  file: offer.file_name,
                })}
                onClick={() => void handleAlwaysDecision(offer.identity_hash, 'allow')}
                disabled={!offer.identity_hash}
                className="bg-ink-700/60 text-ink-200 hover:bg-ink-600 rounded px-2 py-1 disabled:opacity-40"
              >
                {t('reticulumRemote.transfer.alwaysAllow')}
              </button>
              <button
                type="button"
                aria-label={t('reticulumRemote.transfer.alwaysBlockAria', {
                  file: offer.file_name,
                })}
                onClick={() => void handleAlwaysDecision(offer.identity_hash, 'block')}
                disabled={!offer.identity_hash}
                className="bg-ink-700/60 text-ink-200 hover:bg-ink-600 rounded px-2 py-1 disabled:opacity-40"
              >
                {t('reticulumRemote.transfer.alwaysBlock')}
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="border-ink-700/60 space-y-2 rounded-lg border p-3">
        <div className="flex gap-2">
          <button
            type="button"
            aria-pressed={mode === 'send'}
            aria-label={t('reticulumRemote.transfer.modeSendAria')}
            onClick={() => {
              setMode('send');
            }}
            className={chipClass(mode === 'send')}
          >
            {t('reticulumRemote.transfer.modeSend')}
          </button>
          <button
            type="button"
            aria-pressed={mode === 'fetch'}
            aria-label={t('reticulumRemote.transfer.modeFetchAria')}
            onClick={() => {
              setMode('fetch');
            }}
            className={chipClass(mode === 'fetch')}
          >
            {t('reticulumRemote.transfer.modeFetch')}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={destinationInput}
            onChange={(e) => {
              setDestinationInput(e.target.value);
            }}
            placeholder={t('reticulumRemote.transfer.destinationPlaceholder')}
            aria-label={t('reticulumRemote.transfer.destinationAria')}
            list="reticulum-remote-rncp-addresses"
            className={`${INPUT_BOX_CLASS} min-w-60 flex-1`}
          />
          <datalist id="reticulum-remote-rncp-addresses">
            {rncpAddresses.map((addr) => (
              <option key={addr.id} value={addr.destination_hash} label={addr.label} />
            ))}
          </datalist>
          <RemotePathCapabilityChip capability={capability} loading={capabilityLoading} />
          <button
            type="button"
            aria-label={t('reticulumRemote.transfer.requestEnableAria')}
            disabled={!parsedHash || !sidecarRunning}
            onClick={() => void handleRequestEnable()}
            className="border-ink-600 text-ink-300 hover:bg-ink-800 rounded border px-2 py-1 text-xs disabled:opacity-40"
          >
            {t('reticulumRemote.transfer.requestEnable')}
          </button>
          <button
            type="button"
            aria-label={t('reticulumRemote.transfer.copyInstructionsAria')}
            onClick={handleCopyInstructions}
            className="border-ink-600 text-ink-300 hover:bg-ink-800 rounded border px-2 py-1 text-xs"
          >
            {t('reticulumRemote.transfer.copyInstructions')}
          </button>
        </div>
        {capability && !transferAllowed && (
          <p className="text-xs text-orange-300">
            {t('reticulumRemote.transfer.notAllowedHint', {
              reason: capability.reason_key
                ? t(
                    asAppTranslationKey(
                      resolveRemoteReasonI18nKey(capability.reason_key) ??
                        'reticulumRemote.reasons.error',
                    ),
                  )
                : t('reticulumRemote.reasons.error'),
            })}
          </p>
        )}

        {mode === 'send' ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-label={t('reticulumRemote.transfer.chooseFileAria')}
              onClick={() => void handlePickFile()}
              className="bg-ink-700/60 text-ink-200 hover:bg-ink-600 rounded px-3 py-1.5 text-xs"
            >
              {t('reticulumRemote.transfer.chooseFile')}
            </button>
            <span className="text-muted min-w-0 flex-1 truncate text-xs">
              {pickedFile ?? t('reticulumRemote.transfer.noFileChosen')}
            </span>
            <button
              type="button"
              disabled={
                !sidecarRunning || !parsedHash || !pickedFile || !transferAllowed || transferBusy
              }
              aria-label={t('reticulumRemote.transfer.sendAria')}
              aria-busy={transferBusy}
              onClick={() => void handleSend()}
              className={buttonClassName('primary', 'sm')}
            >
              {transferBusy
                ? t('reticulumRemote.transfer.checkingReachability')
                : t('reticulumRemote.transfer.send')}
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={remotePath}
              onChange={(e) => {
                setRemotePath(e.target.value);
              }}
              placeholder={t('reticulumRemote.transfer.remotePathPlaceholder')}
              aria-label={t('reticulumRemote.transfer.remotePathAria')}
              className={`${INPUT_BOX_CLASS} min-w-50 flex-1`}
            />
            <button
              type="button"
              aria-label={t('reticulumRemote.transfer.chooseSaveDirAria')}
              onClick={() => void handlePickSaveDir()}
              className="bg-ink-700/60 text-ink-200 hover:bg-ink-600 rounded px-3 py-1.5 text-xs"
            >
              {t('reticulumRemote.transfer.chooseSaveDir')}
            </button>
            <span className="text-muted min-w-0 flex-1 truncate text-xs">
              {pickedSaveDir ?? t('reticulumRemote.transfer.defaultSaveDir')}
            </span>
            <button
              type="button"
              disabled={
                !sidecarRunning ||
                !parsedHash ||
                !remotePath.trim() ||
                !transferAllowed ||
                transferBusy
              }
              aria-label={t('reticulumRemote.transfer.fetchAria')}
              aria-busy={transferBusy}
              onClick={() => void handleFetch()}
              className={buttonClassName('primary', 'sm')}
            >
              {transferBusy
                ? t('reticulumRemote.transfer.checkingReachability')
                : t('reticulumRemote.transfer.fetch')}
            </button>
          </div>
        )}
      </div>

      <div className="space-y-2">
        <h3 className="text-ink-300 text-sm font-medium">
          {t('reticulumRemote.transfer.listTitle')}
        </h3>
        {transferList.length === 0 ? (
          <p className="text-muted text-xs">{t('reticulumRemote.transfer.listEmpty')}</p>
        ) : (
          transferList.map((transfer) => (
            <div
              key={transfer.transfer_id}
              className="border-ink-700/60 bg-ink-800/30 text-ink-200 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2 text-xs"
            >
              <span className="min-w-0 flex-1 truncate">
                {t(`reticulumRemote.transfer.kind.${transfer.kind}`)} · {transfer.file_name ?? '—'}
              </span>
              <span className="text-muted">{formatBytes(transfer.bytes)}</span>
              <span
                className={`rounded px-1.5 py-0.5 ${TRANSFER_STATUS_BADGE_CLASS[transfer.status]}`}
              >
                {transfer.status === 'active'
                  ? `${transfer.progress}%`
                  : t(`reticulumRemote.transfer.status.${transfer.status}`)}
              </span>
              {transfer.status === 'active' && (
                <button
                  type="button"
                  aria-label={t('reticulumRemote.transfer.cancelAria', {
                    file: transfer.file_name ?? '',
                  })}
                  onClick={() => void handleCancel(transfer.transfer_id)}
                  className="rounded bg-red-900/50 px-2 py-1 text-red-300 hover:bg-red-900/70"
                >
                  {t('reticulumRemote.transfer.cancel')}
                </button>
              )}
              {transfer.status === 'failed' &&
                transfer.retryArgs &&
                transfer.retryCount < maxRetry && (
                  <button
                    type="button"
                    aria-label={t('reticulumRemote.transfer.retryAria', {
                      file: transfer.file_name ?? '',
                    })}
                    onClick={() => void handleRetry(transfer.transfer_id)}
                    className="bg-ink-700/60 text-ink-200 hover:bg-ink-600 rounded px-2 py-1"
                  >
                    {t('reticulumRemote.transfer.retry')}
                  </button>
                )}
              {transfer.path && (
                <button
                  type="button"
                  aria-label={t('reticulumRemote.transfer.revealAria', {
                    file: transfer.file_name ?? '',
                  })}
                  onClick={() => void handleReveal(transfer.path!)}
                  className="bg-ink-700/60 text-ink-200 hover:bg-ink-600 rounded px-2 py-1"
                >
                  {t('reticulumRemote.transfer.reveal')}
                </button>
              )}
            </div>
          ))
        )}
      </div>
      {enableRequestConfirmOpen && (
        <ConfirmModal
          title={t('reticulumRemote.transfer.listenerLikelyOffTitle')}
          message={t('reticulumRemote.transfer.listenerLikelyOffBody')}
          confirmLabel={t('reticulumRemote.transfer.listenerLikelyOffConfirm')}
          onConfirm={handleConfirmEnableRequest}
          onCancel={() => {
            setEnableRequestConfirmOpen(false);
          }}
        />
      )}
    </div>
  );
}
