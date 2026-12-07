import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { mergeAppSetting } from '@/renderer/lib/appSettingsStorage';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { LOCAL_API_PASSWORD_MIN_LENGTH, type LocalApiStatus } from '@/shared/hobbyistGapsContracts';
import {
  HOBBYIST_SETTING_KEYS,
  LOCAL_API_DEFAULT_PORT,
  LOCAL_API_ROUTES,
} from '@/shared/hobbyistGapsContracts';
import { clampTcpPort, TCP_PORT_MAX, TCP_PORT_MIN } from '@/shared/tcpPort';

import { HelpTooltip } from './HelpTooltip';
import { buttonClassName } from './ui/Button';
import { INPUT_BOX_CLASS } from './ui/formClasses';

function errorMessageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export interface LocalApiSettingsSectionProps {
  /** When false (collapsed in AppPanel), defer initial `localApi.getStatus()` until opened. */
  open?: boolean;
}

export default function LocalApiSettingsSection({
  open = true,
}: LocalApiSettingsSectionProps = {}) {
  const { t } = useTranslation();
  const id = useId();
  const [status, setStatus] = useState<LocalApiStatus | null>(null);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [portInput, setPortInput] = useState(String(LOCAL_API_DEFAULT_PORT));
  const [userId, setUserId] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await window.electronAPI.localApi.getStatus();
      setHasLoadedOnce(true);
      setStatus(next);
      setPortInput(String(next.port));
      if (next.userId) setUserId(next.userId);
    } catch (e: unknown) {
      console.debug('[LocalApiSettingsSection] getStatus ' + errLikeToLogString(e));
    }
  }, []);

  useEffect(() => {
    if (!open || hasLoadedOnce) return;
    let cancelled = false;
    void (async () => {
      try {
        const next = await window.electronAPI.localApi.getStatus();
        if (cancelled) return;
        setHasLoadedOnce(true);
        setStatus(next);
        setPortInput(String(next.port));
        if (next.userId) setUserId(next.userId);
      } catch (e: unknown) {
        console.debug('[LocalApiSettingsSection] getStatus ' + errLikeToLogString(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, hasLoadedOnce]);

  const portNum = clampTcpPort(portInput, LOCAL_API_DEFAULT_PORT);
  const portValid = portNum >= TCP_PORT_MIN && portNum <= TCP_PORT_MAX;

  const applyPort = async () => {
    if (!portValid) return;
    setBusy(true);
    setError(null);
    try {
      mergeAppSetting(
        HOBBYIST_SETTING_KEYS.localApiPort,
        String(portNum),
        'LocalApiSettingsSection',
      );
      await window.electronAPI.appSettings.set(HOBBYIST_SETTING_KEYS.localApiPort, String(portNum));
      if (status?.enabled) {
        const next = await window.electronAPI.localApi.setEnabled(true);
        setStatus(next);
      } else {
        await refresh();
      }
    } catch (e: unknown) {
      // A failed restart on the new port leaves the API off (main stores it as off).
      setError(
        errorMessageOf(e).includes('is in use')
          ? t('localApi.portInUse', { port: portNum })
          : t('localApi.saveFailed'),
      );
      console.warn('mcL1536 [LocalApiSettingsSection] applyPort failed ' + errLikeToLogString(e));
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const toggleAuthEnabled = async (nextAuth: boolean) => {
    if (nextAuth && status?.enabled && !status.credentialsConfigured) {
      setError(t('localApi.authNeedsCredentials'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await window.electronAPI.localApi.setAuthEnabled(nextAuth);
      setStatus(next);
    } catch (e: unknown) {
      const message = errorMessageOf(e);
      setError(
        message.includes('credentials required')
          ? t('localApi.authNeedsCredentials')
          : message.includes('is in use')
            ? t('localApi.portInUse', { port: status?.port ?? portNum })
            : t('localApi.saveFailed'),
      );
      console.warn(
        'mcL1538 [LocalApiSettingsSection] setAuthEnabled failed ' + errLikeToLogString(e),
      );
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const toggleEnabled = async (enabled: boolean) => {
    if (enabled && status?.authEnabled && !status.credentialsConfigured) {
      setError(t('localApi.enableNeedsCredentials'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // Main stores the enabled flag itself, and only once the listener is up.
      const next = await window.electronAPI.localApi.setEnabled(enabled);
      setStatus(next);
    } catch (e: unknown) {
      const message = errorMessageOf(e);
      setError(
        message.includes('credentials required')
          ? t('localApi.enableNeedsCredentials')
          : message.includes('is in use')
            ? t('localApi.portInUse', { port: status?.port ?? portNum })
            : t('localApi.saveFailed'),
      );
      console.warn('mcL1537 [LocalApiSettingsSection] setEnabled failed ' + errLikeToLogString(e));
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const saveCredentials = async () => {
    const trimmedUser = userId.trim();
    if (!trimmedUser || !password) {
      setError(t('localApi.credentialsRequired'));
      return;
    }
    // HTTP Basic splits at the first colon, so this user ID could never sign in.
    if (trimmedUser.includes(':')) {
      setError(t('localApi.userIdColon'));
      return;
    }
    if (password.length < LOCAL_API_PASSWORD_MIN_LENGTH) {
      setError(t('localApi.passwordTooShort', { min: LOCAL_API_PASSWORD_MIN_LENGTH }));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await window.electronAPI.localApi.setCredentials({
        userId: trimmedUser,
        password,
      });
      setPassword('');
      setStatus(next);
    } catch (e: unknown) {
      const message = errorMessageOf(e);
      setError(
        message.includes('must not contain a colon')
          ? t('localApi.userIdColon')
          : message.includes('is in use')
            ? t('localApi.portInUse', { port: status?.port ?? portNum })
            : t('localApi.saveFailed'),
      );
      console.warn(
        'mcL1539 [LocalApiSettingsSection] setCredentials failed ' + errLikeToLogString(e),
      );
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const forgetCredentials = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await window.electronAPI.localApi.forgetCredentials();
      setPassword('');
      setStatus(next);
    } catch (e: unknown) {
      setError(t('localApi.saveFailed'));
      console.warn(
        'mcL1540 [LocalApiSettingsSection] forgetCredentials failed ' + errLikeToLogString(e),
      );
    } finally {
      setBusy(false);
    }
  };

  const listenUrl = status?.listening
    ? `http://${status.host}:${status.port}${LOCAL_API_ROUTES.health}`
    : null;

  return (
    <div className="space-y-3">
      <p className="text-muted text-xs leading-relaxed">{t('localApi.description')}</p>
      {error ? (
        <p className="text-xs text-red-400" role="alert">
          {error}
        </p>
      ) : null}
      <div className="border-ink-700 space-y-2 border-t pt-3">
        <div data-setting-anchor="app.localApi.requireAuth" className="flex items-center gap-2">
          <input
            type="checkbox"
            id={`${id}-auth`}
            checked={status?.authEnabled ?? false}
            disabled={busy}
            onChange={(e) => {
              void toggleAuthEnabled(e.target.checked);
            }}
            aria-label={t('localApi.requireAuth')}
            className="accent-brand-green"
          />
          <label htmlFor={`${id}-auth`} className="text-ink-300 cursor-pointer text-sm">
            {t('localApi.requireAuth')}
          </label>
          <HelpTooltip text={t('localApi.requireAuthHint')} />
        </div>
        <div data-setting-anchor="app.localApi.userId">
          <label htmlFor={`${id}-user`} className="text-ink-400 mb-1 block text-xs">
            {t('localApi.userIdLabel')}
          </label>
          <input
            id={`${id}-user`}
            type="text"
            autoComplete="username"
            value={userId}
            disabled={busy}
            onChange={(e) => {
              setUserId(e.target.value);
            }}
            aria-label={t('localApi.userIdLabel')}
            className={`${INPUT_BOX_CLASS} max-w-md`}
          />
        </div>
        <div data-setting-anchor="app.localApi.password">
          <label htmlFor={`${id}-password`} className="text-ink-400 mb-1 block text-xs">
            {t('localApi.passwordLabel')}
          </label>
          <input
            id={`${id}-password`}
            type="password"
            autoComplete="new-password"
            value={password}
            disabled={busy}
            minLength={LOCAL_API_PASSWORD_MIN_LENGTH}
            onChange={(e) => {
              setPassword(e.target.value);
            }}
            aria-label={t('localApi.passwordLabel')}
            className={`${INPUT_BOX_CLASS} max-w-md`}
          />
          <p className="text-muted mt-1 text-xs">
            {t('localApi.passwordHint', { min: LOCAL_API_PASSWORD_MIN_LENGTH })}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void saveCredentials();
            }}
            className={buttonClassName('primary', 'sm')}
            aria-label={t('localApi.saveCredentials')}
          >
            {t('localApi.saveCredentials')}
          </button>
          {status?.credentialsConfigured ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                void forgetCredentials();
              }}
              className={buttonClassName('secondary', 'sm')}
              aria-label={t('localApi.forgetCredentials')}
            >
              {t('localApi.forgetCredentials')}
            </button>
          ) : null}
        </div>
        {status?.credentialsConfigured ? (
          <p className="text-muted text-xs">{t('localApi.credentialsConfiguredHint')}</p>
        ) : (
          <p className="text-muted text-xs">{t('localApi.credentialsMissingHint')}</p>
        )}
      </div>
      <div data-setting-anchor="app.localApi.enabled" className="flex items-center gap-2">
        <input
          type="checkbox"
          id={`${id}-enabled`}
          checked={status?.enabled ?? false}
          disabled={
            busy ||
            ((status?.authEnabled ?? false) &&
              !(status?.credentialsConfigured ?? false) &&
              !(status?.enabled ?? false))
          }
          onChange={(e) => {
            void toggleEnabled(e.target.checked);
          }}
          aria-label={t('localApi.enable')}
          className="accent-brand-green"
        />
        <label htmlFor={`${id}-enabled`} className="text-ink-300 cursor-pointer text-sm">
          {t('localApi.enable')}
        </label>
        <HelpTooltip text={t('localApi.enableHint')} />
      </div>
      {status?.listening ? (
        <p className="text-muted pl-6 text-xs" aria-live="polite">
          {t('localApi.listening', { url: listenUrl ?? '' })}
        </p>
      ) : status?.enabled ? (
        <p className="pl-6 text-xs text-orange-400" aria-live="polite">
          {t('localApi.notListening', { port: status.port })}
        </p>
      ) : null}
      <div
        data-setting-anchor="app.localApi.port"
        className="flex flex-wrap items-center gap-2 pl-6"
      >
        <label htmlFor={`${id}-port`} className="text-ink-300 text-sm">
          {t('localApi.portLabel')}
        </label>
        <input
          id={`${id}-port`}
          type="number"
          min={TCP_PORT_MIN}
          max={TCP_PORT_MAX}
          value={portInput}
          disabled={busy}
          onChange={(e) => {
            setPortInput(e.target.value);
          }}
          aria-label={t('localApi.portLabel')}
          className={`${INPUT_BOX_CLASS} w-28 text-right`}
        />
        <button
          type="button"
          disabled={busy || !portValid}
          onClick={() => {
            void applyPort();
          }}
          className={buttonClassName('secondary', 'sm')}
          aria-label={t('localApi.applyPort')}
        >
          {t('localApi.applyPort')}
        </button>
      </div>
    </div>
  );
}
