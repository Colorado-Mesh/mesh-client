import { useCallback, useEffect, useRef, useState } from 'react';

import { pushAppToast } from '@/renderer/components/Toast';
import i18n from '@/renderer/lib/i18n';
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

// Module-level locks keep scan ownership outside the tab-scoped hook so an unmount
// during restoration cannot allow a newly mounted panel to start a second scan.
const activeProfileScans = new Map<string, AbortController>();

const INITIAL_STATE: ProfileScanRunnerState = {
  running: false,
  progress: null,
  result: null,
  error: null,
};

/** Shared async state machine for protocol-specific stepped profile scan hooks. */
export function useProfileScanRunner() {
  const [state, setState] = useState<ProfileScanRunnerState>(INITIAL_STATE);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const start = useCallback(async (runner: ProfileScanRunner, ownerKey = 'default') => {
    if (abortRef.current || activeProfileScans.has(ownerKey)) return null;
    const abort = new AbortController();
    abortRef.current = abort;
    activeProfileScans.set(ownerKey, abort);
    setState({ running: true, progress: null, result: null, error: null });
    try {
      const result = await runner(abort.signal, (progress) => {
        if (mountedRef.current) {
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
      if (mountedRef.current) {
        setState({ running: false, progress: null, result, error: null });
      }
      return result;
    } catch (error) {
      // catch-no-log-ok scan failure is stored in UI state
      const text = error instanceof Error ? error.message : String(error);
      if (mountedRef.current) {
        setState({ running: false, progress: null, result: null, error: text });
      }
      return null;
    } finally {
      if (abortRef.current === abort) abortRef.current = null;
      if (activeProfileScans.get(ownerKey) === abort) activeProfileScans.delete(ownerKey);
    }
  }, []);

  return { ...state, start, cancel };
}
