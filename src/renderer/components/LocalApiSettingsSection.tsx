import { useCallback, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { mergeAppSetting } from '@/renderer/lib/appSettingsStorage';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { LOCAL_API_DOCS_URL } from '@/shared/docsSite';
import type { LocalApiStatus } from '@/shared/hobbyistGapsContracts';
import {
  HOBBYIST_SETTING_KEYS,
  LOCAL_API_DEFAULT_PORT,
  LOCAL_API_ROUTES,
} from '@/shared/hobbyistGapsContracts';
import { clampTcpPort, TCP_PORT_MAX, TCP_PORT_MIN } from '@/shared/tcpPort';

import { HelpTooltip } from './HelpTooltip';
import { buttonClassName } from './ui/Button';
import { DocsSiteLink } from './ui/DocsSiteLink';
import { INPUT_BOX_CLASS } from './ui/formClasses';

export default function LocalApiSettingsSection() {
  const { t } = useTranslation();
  const id = useId();
  const [status, setStatus] = useState<LocalApiStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [portInput, setPortInput] = useState(String(LOCAL_API_DEFAULT_PORT));
  const [userId, setUserId] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await window.electronAPI.localApi.getStatus();
      setStatus(next);
      setPortInput(String(next.port));
      if (next.userId) setUserId(next.userId);
    } catch (e: unknown) {
      console.debug('[LocalApiSettingsSection] getStatus ' + errLikeToLogString(e));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const next = await window.electronAPI.localApi.getStatus();
        if (cancelled) return;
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
  }, []);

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
      setError(t('localApi.saveFailed'));
      console.warn('mcL1536 [LocalApiSettingsSection] applyPort failed ' + errLikeToLogString(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleEnabled = async (enabled: boolean) => {
    setBusy(true);
    setError(null);
    try {
      mergeAppSetting(
        HOBBYIST_SETTING_KEYS.localApiEnabled,
        enabled ? 'true' : 'false',
        'LocalApiSettingsSection',
      );
      await window.electronAPI.appSettings.set(
        HOBBYIST_SETTING_KEYS.localApiEnabled,
        enabled ? 'true' : 'false',
      );
      const next = await window.electronAPI.localApi.setEnabled(enabled);
      setStatus(next);
    } catch (e: unknown) {
      setError(t('localApi.saveFailed'));
      console.warn('mcL1537 [LocalApiSettingsSection] setEnabled failed ' + errLikeToLogString(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleAuth = async (authEnabled: boolean) => {
    setBusy(true);
    setError(null);
    try {
      mergeAppSetting(
        HOBBYIST_SETTING_KEYS.localApiAuthEnabled,
        authEnabled ? 'true' : 'false',
        'LocalApiSettingsSection',
      );
      await window.electronAPI.appSettings.set(
        HOBBYIST_SETTING_KEYS.localApiAuthEnabled,
        authEnabled ? 'true' : 'false',
      );
      const next = await window.electronAPI.localApi.setAuthEnabled(authEnabled);
      setStatus(next);
    } catch (e: unknown) {
      setError(t('localApi.saveFailed'));
      console.warn(
        'mcL1538 [LocalApiSettingsSection] setAuthEnabled failed ' + errLikeToLogString(e),
      );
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
      setError(t('localApi.saveFailed'));
      console.warn(
        'mcL1539 [LocalApiSettingsSection] setCredentials failed ' + errLikeToLogString(e),
      );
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
      <div data-setting-anchor="app.localApi.enabled" className="flex items-center gap-2">
        <input
          type="checkbox"
          id={`${id}-enabled`}
          checked={status?.enabled ?? false}
          disabled={busy}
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
      <div data-setting-anchor="app.localApi.requireAuth" className="flex items-center gap-2 pl-6">
        <input
          type="checkbox"
          id={`${id}-auth`}
          checked={status?.authEnabled ?? false}
          disabled={busy}
          onChange={(e) => {
            void toggleAuth(e.target.checked);
          }}
          aria-label={t('localApi.requireAuth')}
          className="accent-brand-green"
        />
        <label htmlFor={`${id}-auth`} className="text-ink-300 cursor-pointer text-sm">
          {t('localApi.requireAuth')}
        </label>
        <HelpTooltip text={t('localApi.requireAuthHint')} />
      </div>
      {status?.authEnabled ? (
        <div className="border-ink-700 space-y-2 border-t pt-3 pl-6">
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
              onChange={(e) => {
                setPassword(e.target.value);
              }}
              aria-label={t('localApi.passwordLabel')}
              className={`${INPUT_BOX_CLASS} max-w-md`}
            />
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
            {status.credentialsConfigured ? (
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
          {status.credentialsConfigured ? (
            <p className="text-muted text-xs">{t('localApi.credentialsConfiguredHint')}</p>
          ) : (
            <p className="text-muted text-xs">{t('localApi.credentialsMissingHint')}</p>
          )}
        </div>
      ) : null}
      <DocsSiteLink href={LOCAL_API_DOCS_URL} labelKey="localApi.docsLink" />
    </div>
  );
}
