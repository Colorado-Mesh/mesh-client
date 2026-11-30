import { useEffect, useState } from 'react';

import type { LocalApiStatus } from '@/shared/hobbyistGapsContracts';

const EMPTY_STATUS: LocalApiStatus = {
  enabled: false,
  authEnabled: false,
  credentialsConfigured: false,
  listening: false,
  host: '127.0.0.1',
  port: 18765,
  userId: null,
};

/**
 * Local API enable/listen/auth snapshot for the status bar and Settings.
 * Seeds from getStatus, then follows main's `localApi:status` pushes.
 */
export function useLocalApiStatus(): LocalApiStatus {
  const [status, setStatus] = useState<LocalApiStatus>(EMPTY_STATUS);

  useEffect(() => {
    let cancelled = false;
    void window.electronAPI.localApi
      .getStatus()
      .then((next) => {
        if (!cancelled) setStatus(next);
      })
      .catch(() => {
        // catch-no-log-ok status bar stays at empty defaults when IPC is unavailable
      });
    const unsub = window.electronAPI.localApi.onStatus((next) => {
      setStatus(next);
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, []);

  return status;
}
