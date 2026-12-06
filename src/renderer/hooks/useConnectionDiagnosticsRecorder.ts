import { useEffect } from 'react';

import { protocolForGattSession, recordGattIssue } from '../stores/connectionDiagnosticsStore';

/**
 * Mount once from `App`. Subscribes to sidecar GATT issues (`gatt:issue`), which the main
 * process already emits but no renderer consumed before. Issues with no or an unknown session
 * are dropped: they cannot be attributed to a protocol tab.
 */
export function useConnectionDiagnosticsRecorder(): void {
  useEffect(() => {
    const unsubscribe = window.electronAPI.onGattIssue((payload) => {
      const protocol = protocolForGattSession(payload.sessionId);
      if (!protocol) return;
      recordGattIssue(protocol, payload.code, payload.message);
    });
    return () => {
      unsubscribe();
    };
  }, []);
}
