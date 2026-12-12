import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  getReadOnlyPassword,
  hasResolvableAdminPassword,
  hasResolvableReadOnlyPassword,
  setAdminPassword,
  setReadOnlyPassword,
} from '@/renderer/lib/meshcoreInfraAdminSecrets';
import { getMeshcoreRepeaterCredential } from '@/renderer/lib/meshcoreRepeaterCredentialStorage';
import { getMeshcoreRoomCredential } from '@/renderer/lib/meshcoreRoomCredentialStorage';
import { isTopmostAriaModal, Z_NESTED_AUTH_OVERLAY } from '@/renderer/lib/modalZIndex';

import { useToast } from '../components/Toast';
import { INPUT_BOX_CLASS } from '../components/ui/formClasses';

/** Firmware/admin passwords are short; cap input to avoid accidental paste floods. */
const MESHCORE_INFRA_ADMIN_PASSWORD_MAX_LENGTH = 128;

interface RepeaterAuthResult {
  ok: boolean;
  saved?: boolean;
}

interface PendingInfraAuth {
  nodeId: number;
  displayName: string;
  hwModel: string | undefined;
  /** When true, show modal even if a saved credential exists (change password). */
  forcePrompt: boolean;
  /** Admin (CLI/Configure) or v1.19 read-only (telemetry/status/push). */
  mode: 'admin' | 'readOnly';
}

function InfraRemoteAuthFields({
  password,
  onPasswordChange,
  onSubmit,
  disabled,
  passwordInputId,
}: {
  password: string;
  onPasswordChange: (v: string) => void;
  onSubmit: () => void;
  disabled?: boolean;
  passwordInputId: string;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-end">
      <div className="min-w-[12rem] flex-1 space-y-1">
        <label htmlFor={passwordInputId} className="text-ink-400 text-xs">
          {t('repeatersPanel.remoteAuthLabel')}
        </label>
        <input
          id={passwordInputId}
          type="password"
          autoComplete="off"
          value={password}
          onChange={(e) => {
            onPasswordChange(e.target.value.slice(0, MESHCORE_INFRA_ADMIN_PASSWORD_MAX_LENGTH));
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onSubmit();
            }
          }}
          disabled={disabled}
          maxLength={MESHCORE_INFRA_ADMIN_PASSWORD_MAX_LENGTH}
          placeholder={t('repeatersPanel.remoteAuthPlaceholder')}
          className={`${INPUT_BOX_CLASS} w-full`}
        />
      </div>
    </div>
  );
}

function existingAdminPasswordHint(nodeId: number, hwModel: string | undefined): string {
  if (hwModel === 'Room') {
    return getMeshcoreRoomCredential(nodeId)?.adminPassword ?? '';
  }
  return getMeshcoreRepeaterCredential(nodeId)?.password ?? '';
}

/**
 * Ops admin-password modal for Repeaters & Rooms.
 * Persists via meshcoreInfraAdminSecrets (never writes room secrets to repeater keys).
 */
export function useMeshcoreRepeaterRemoteAuth() {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const [modalOpen, setModalOpen] = useState(false);
  const [pending, setPending] = useState<PendingInfraAuth | null>(null);
  const resolverRef = useRef<((result: RepeaterAuthResult) => void) | null>(null);
  const authDialogRef = useRef<HTMLDivElement>(null);
  const passwordId = useId();

  useEffect(() => {
    return () => {
      if (resolverRef.current) {
        resolverRef.current({ ok: false });
        resolverRef.current = null;
      }
    };
  }, []);

  const finishModal = useCallback(
    async (
      ok: boolean,
      action: 'cancel' | 'skip' | 'save',
      password: string,
      rememberPassword: boolean,
      nodeId: number,
      hwModel: string | undefined,
      authMode: 'admin' | 'readOnly',
    ) => {
      if (!ok || action === 'cancel') {
        resolverRef.current?.({ ok: false });
        resolverRef.current = null;
        setModalOpen(false);
        setPending(null);
        return;
      }
      if (action === 'skip') {
        resolverRef.current?.({ ok: true });
        resolverRef.current = null;
        setModalOpen(false);
        setPending(null);
        return;
      }
      const trimmed = password.trim();
      if (authMode === 'readOnly') {
        let saved = false;
        if (trimmed) {
          try {
            await setReadOnlyPassword(nodeId, trimmed);
            saved = true;
          } catch (e: unknown) {
            console.debug('[renderer/hooks/useMeshcoreRepeaterRemoteAuth] catch:', e);
            addToast(t('repeatersPanel.rememberPasswordSaveFailed'), 'error');
            // Unlike admin auth, read-only has no ephemeral fallback — do not continue without a stored password.
            return;
          }
        }
        resolverRef.current?.({ ok: true, saved });
        resolverRef.current = null;
        setModalOpen(false);
        setPending(null);
        return;
      }
      let saved = false;
      if (trimmed) {
        try {
          await setAdminPassword(nodeId, hwModel, trimmed, { persist: rememberPassword });
          saved = rememberPassword;
        } catch (e: unknown) {
          console.debug('[renderer/hooks/useMeshcoreRepeaterRemoteAuth] catch:', e);

          if (rememberPassword) {
            addToast(t('repeatersPanel.rememberPasswordSaveFailed'), 'error');
          }
        }
      }
      resolverRef.current?.({ ok: true, saved });
      resolverRef.current = null;
      setModalOpen(false);
      setPending(null);
    },
    [addToast, t],
  );

  const openAuthModal = useCallback(
    (
      nodeId: number,
      displayName: string,
      forcePrompt: boolean,
      hwModel?: string,
      mode: 'admin' | 'readOnly' = 'admin',
    ): Promise<RepeaterAuthResult> => {
      const alreadyResolved =
        mode === 'readOnly'
          ? hasResolvableReadOnlyPassword(nodeId, hwModel)
          : hasResolvableAdminPassword(nodeId, hwModel);
      if (!forcePrompt && alreadyResolved) {
        return Promise.resolve({ ok: true });
      }
      return new Promise((resolve) => {
        // Supersede: never leave a prior waiter hanging if a second prompt opens.
        resolverRef.current?.({ ok: false });
        resolverRef.current = resolve;
        setPending({ nodeId, displayName, hwModel, forcePrompt, mode });
        setModalOpen(true);
      });
    },
    [],
  );

  const ensureRepeaterAuth = useCallback(
    (nodeId: number, displayName: string, hwModel?: string): Promise<RepeaterAuthResult> => {
      return openAuthModal(nodeId, displayName, false, hwModel, 'admin');
    },
    [openAuthModal],
  );

  const promptRepeaterPassword = useCallback(
    (nodeId: number, displayName: string, hwModel?: string): Promise<RepeaterAuthResult> => {
      return openAuthModal(nodeId, displayName, true, hwModel, 'admin');
    },
    [openAuthModal],
  );

  const ensureReadOnlyPassword = useCallback(
    (nodeId: number, displayName: string, hwModel?: string): Promise<RepeaterAuthResult> => {
      return openAuthModal(nodeId, displayName, false, hwModel, 'readOnly');
    },
    [openAuthModal],
  );

  const promptReadOnlyPassword = useCallback(
    (nodeId: number, displayName: string, hwModel?: string): Promise<RepeaterAuthResult> => {
      return openAuthModal(nodeId, displayName, true, hwModel, 'readOnly');
    },
    [openAuthModal],
  );

  // Dismiss only this auth dialog on Escape (preserving any parent modal underneath, such as
  // NodeDetailModal, whose topmost-modal guard defers while RemoteAuthModal is mounted).
  useEffect(() => {
    if (!modalOpen || !pending) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const activeEl =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (activeEl?.closest('[data-popup-menu-open]')) return;
      const dialog = authDialogRef.current;
      if (!isTopmostAriaModal(dialog)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      void finishModal(false, 'cancel', '', true, pending.nodeId, pending.hwModel, pending.mode);
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [finishModal, modalOpen, pending]);

  const RemoteAuthModal =
    modalOpen && pending != null ? (
      <div
        className="fixed inset-0 flex items-center justify-center p-4"
        style={{ zIndex: Z_NESTED_AUTH_OVERLAY }}
      >
        <button
          type="button"
          className="absolute inset-0 cursor-default border-0 bg-black/60 p-0"
          aria-label={t('repeatersPanel.remoteAuthCancelDialog')}
          onClick={() => {
            void finishModal(
              false,
              'cancel',
              '',
              true,
              pending.nodeId,
              pending.hwModel,
              pending.mode,
            );
          }}
        />
        <div
          ref={authDialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="repeater-remote-auth-title"
          className="shadow-level-4 border-ink-600 bg-ink-900 relative z-10 w-full max-w-md space-y-3 rounded-lg border p-4"
        >
          <h2 id="repeater-remote-auth-title" className="text-base font-semibold text-white">
            {pending.mode === 'readOnly'
              ? t('repeatersPanel.readOnlyAuthTitle')
              : t('repeatersPanel.remoteAuthTitle')}
          </h2>
          <p className="text-ink-400 text-sm">{pending.displayName}</p>
          <p className="text-ink-400 text-sm">
            {pending.mode === 'readOnly'
              ? t('repeatersPanel.readOnlyAuthModalHelp')
              : t('repeatersPanel.remoteAuthModalHelp')}
          </p>
          <ModalAuthBody
            passwordId={passwordId}
            nodeId={pending.nodeId}
            hwModel={pending.hwModel}
            authMode={pending.mode}
            onCancel={() => {
              void finishModal(
                false,
                'cancel',
                '',
                true,
                pending.nodeId,
                pending.hwModel,
                pending.mode,
              );
            }}
            onSkip={() => {
              void finishModal(
                true,
                'skip',
                '',
                true,
                pending.nodeId,
                pending.hwModel,
                pending.mode,
              );
            }}
            onSave={(pwd, remember) => {
              void finishModal(
                true,
                'save',
                pwd,
                remember,
                pending.nodeId,
                pending.hwModel,
                pending.mode,
              );
            }}
            cancelLabel={t('common.cancel')}
            skipLabel={t('repeatersPanel.remoteAuthNoPassword')}
            continueLabel={t('repeatersPanel.remoteAuthContinue')}
          />
        </div>
      </div>
    ) : null;

  return {
    ensureRepeaterAuth,
    promptRepeaterPassword,
    ensureReadOnlyPassword,
    promptReadOnlyPassword,
    RemoteAuthModal,
  };
}

function ModalAuthBody({
  passwordId,
  nodeId,
  hwModel,
  authMode,
  onCancel,
  onSkip,
  onSave,
  cancelLabel,
  skipLabel,
  continueLabel,
}: {
  passwordId: string;
  nodeId: number;
  hwModel: string | undefined;
  authMode: 'admin' | 'readOnly';
  onCancel: () => void;
  onSkip: () => void;
  onSave: (password: string, rememberPassword: boolean) => void;
  cancelLabel: string;
  skipLabel: string;
  continueLabel: string;
}) {
  const { t } = useTranslation();
  const [password, setPassword] = useState(() =>
    authMode === 'readOnly'
      ? getReadOnlyPassword(nodeId)
      : existingAdminPasswordHint(nodeId, hwModel),
  );
  const [rememberPassword, setRememberPassword] = useState(true);
  const submitPassword = () => {
    onSave(password, rememberPassword);
  };

  return (
    <>
      <InfraRemoteAuthFields
        password={password}
        onPasswordChange={setPassword}
        onSubmit={submitPassword}
        passwordInputId={passwordId}
      />
      {authMode === 'admin' && (
        <label className="text-ink-400 flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={rememberPassword}
            onChange={(e) => {
              setRememberPassword(e.target.checked);
            }}
            aria-label={t('repeatersPanel.rememberPassword')}
          />
          {t('repeatersPanel.rememberPassword')}
        </label>
      )}
      <div className="flex flex-wrap justify-end gap-2 pt-2">
        <button
          type="button"
          onClick={onCancel}
          className="border-ink-600 bg-ink-800 text-ink-300 hover:bg-ink-700 rounded border px-3 py-1.5 text-xs font-medium"
          aria-label={cancelLabel}
        >
          {cancelLabel}
        </button>
        {authMode === 'admin' && (
          <button
            type="button"
            onClick={onSkip}
            className="border-ink-600 bg-ink-700 text-ink-200 hover:bg-ink-600 rounded border px-3 py-1.5 text-xs font-medium"
            aria-label={skipLabel}
          >
            {skipLabel}
          </button>
        )}
        <button
          type="button"
          onClick={submitPassword}
          className="bg-brand-green/20 text-brand-green border-brand-green/40 hover:bg-brand-green/30 rounded border px-3 py-1.5 text-xs font-medium"
          aria-label={continueLabel}
        >
          {continueLabel}
        </button>
      </div>
    </>
  );
}
