import { useCallback, useEffect, useRef, useState } from 'react';

import { pushAppToast } from '@/renderer/components/Toast';
import i18n from '@/renderer/lib/i18n';
import {
  releaseProfileScan,
  tryAcquireProfileScan,
} from '@/renderer/lib/radioProfileScan/scanOwnership';
import type {
  ProfileScanProgress,
  SteppedProfileScanResult,
} from '@/renderer/lib/radioProfileScan/steppedScan';

interface ProfileScanRunnerState {
  running: boolean;
  progress: ProfileScanProgress | null;
  result: SteppedProfileScanResult | null;
  error: string | null;
}

type ProfileScanRunner = (
  signal: AbortSignal,
  onProgress: (progress: ProfileScanProgress) => void,
) => Promise<SteppedProfileScanResult>;

// Module-level locks in scanOwnership.ts keep scan ownership outside the tab-scoped
// hook so an unmount during restoration cannot allow a newly mounted panel to start a
// second scan or recovery pass.

const INITIAL_STATE: ProfileScanRunnerState = {
  running: false,
  progress: null,
  result: null,
  error: null,
};

/** Shared async state machine for protocol-specific stepped profile scan hooks. */
export function useProfileScanRunner(opts?: { resetKey?: string; active?: boolean }) {
  const [state, setState] = useState<ProfileScanRunnerState>(INITIAL_STATE);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const runIdRef = useRef(0);
  const resetKey = opts?.resetKey;
  const active = opts?.active ?? true;
  const prevResetKeyRef = useRef(resetKey);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (prevResetKeyRef.current === resetKey) return;
    prevResetKeyRef.current = resetKey;
    runIdRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setState(INITIAL_STATE);
  }, [resetKey]);

  useEffect(() => {
    if (!active) abortRef.current?.abort();
  }, [active]);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const start = useCallback(async (runner: ProfileScanRunner, ownerKey = 'default') => {
    if (abortRef.current) return null;
    const abort = new AbortController();
    if (!tryAcquireProfileScan(ownerKey, abort)) return null;
    abortRef.current = abort;
    const runId = runIdRef.current;
    const stillCurrent = () => mountedRef.current && runIdRef.current === runId;
    setState({ running: true, progress: null, result: null, error: null });
    try {
      const result = await runner(abort.signal, (progress) => {
        if (stillCurrent()) {
          setState((prev) => (prev.running ? { ...prev, progress } : prev));
        }
      });
      if (result.restoreError) {
        pushAppToast(
          i18n.t('radioPanel.localDiscovery.restoreFailed', { message: result.restoreError }),
          'error',
          8000,
        );
      }
      if (stillCurrent()) {
        setState({ running: false, progress: null, result, error: null });
      }
      return result;
    } catch (error) {
      // catch-no-log-ok scan failure is stored in UI state
      const text = error instanceof Error ? error.message : String(error);
      if (stillCurrent()) {
        setState({ running: false, progress: null, result: null, error: text });
      }
      return null;
    } finally {
      if (abortRef.current === abort) abortRef.current = null;
      releaseProfileScan(ownerKey, abort);
    }
  }, []);

  return { ...state, start, cancel };
}
