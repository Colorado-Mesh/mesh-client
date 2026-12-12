import { useCallback, useEffect, useRef, useState } from 'react';

import type { ConnectionDebugCaptureStatus } from '@/shared/connectionDebugCapture';

import {
  publishConnectionDebugCaptureStatus,
  subscribeConnectionDebugCaptureStatus,
} from '../lib/connectionDebugCaptureEvents';
import { errLikeToLogString } from '../lib/errLikeToLogString';

/** Re-read the main-process status this often while a capture is open, so the UI notices the end. */
const CAPTURE_STATUS_POLL_MS = 15_000;

export interface ConnectionDebugCaptureControl {
  capture: ConnectionDebugCaptureStatus | null;
  failed: boolean;
  /** Starts a window, or extends the open one (main restarts the 10 minute deadline). */
  start: () => Promise<void>;
}

/**
 * Connection-only debug capture, owned by the main process (it turns itself off even if the
 * renderer reloads). This hook only mirrors the status and asks main to start or extend it.
 */
export function useConnectionDebugCapture(): ConnectionDebugCaptureControl {
  const [capture, setCapture] = useState<ConnectionDebugCaptureStatus | null>(null);
  const [failed, setFailed] = useState(false);
  const mountedRef = useRef(true);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const status = await window.electronAPI.log.getConnectionDebugCaptureStatus();
      publishConnectionDebugCaptureStatus(status);
      if (mountedRef.current) setCapture(status);
    } catch (err) {
      console.debug('[useConnectionDebugCapture] status failed: ' + errLikeToLogString(err));
      if (mountedRef.current) setCapture(null);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    void (async (): Promise<void> => {
      try {
        const status = await window.electronAPI.log.getConnectionDebugCaptureStatus();
        if (!cancelled) setCapture(status);
      } catch (err) {
        console.debug('[useConnectionDebugCapture] status failed: ' + errLikeToLogString(err));
        if (!cancelled) setCapture(null);
      }
    })();
    const unsubscribe = subscribeConnectionDebugCaptureStatus((status) => {
      if (mountedRef.current) setCapture(status);
    });
    return () => {
      cancelled = true;
      mountedRef.current = false;
      unsubscribe();
    };
  }, []);

  const active = capture?.active === true;
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => {
      void refresh();
    }, CAPTURE_STATUS_POLL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [active, refresh]);

  const start = useCallback(async (): Promise<void> => {
    setFailed(false);
    try {
      const status = await window.electronAPI.log.startConnectionDebugCapture();
      publishConnectionDebugCaptureStatus(status);
      if (mountedRef.current) setCapture(status);
    } catch (err) {
      console.debug('[useConnectionDebugCapture] start failed: ' + errLikeToLogString(err));
      if (mountedRef.current) setFailed(true);
    }
  }, []);

  return { capture, failed, start };
}
