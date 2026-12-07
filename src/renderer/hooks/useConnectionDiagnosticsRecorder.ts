import { useEffect } from 'react';

import { isMeshProtocol } from '@/shared/meshProtocol';

import {
  clearMqttError,
  protocolForGattSession,
  recordGattIssue,
  recordMqttError,
} from '../stores/connectionDiagnosticsStore';

/**
 * Mount once from `App`. Subscribes to sidecar GATT issues (`gatt:issue`), which the main
 * process already emits but no renderer consumed before. Issues with no or an unknown session
 * are dropped: they cannot be attributed to a protocol tab. Also mirrors MQTT broker errors
 * into the same per-protocol trace, and clears them when the broker connects again.
 */
export function useConnectionDiagnosticsRecorder(): void {
  useEffect(() => {
    const unsubscribeGatt = window.electronAPI.onGattIssue((payload) => {
      const protocol = protocolForGattSession(payload.sessionId);
      if (!protocol) return;
      recordGattIssue(protocol, payload.code, payload.message);
    });
    const unsubscribeMqttError = window.electronAPI.mqtt.onError((payload) => {
      if (!isMeshProtocol(payload.protocol)) return;
      // Meshtastic publish-only feeds report in their own list; they are not the primary link.
      if (payload.protocol === 'meshtastic' && payload.role === 'feed') return;
      recordMqttError(payload.protocol, payload.error);
    });
    const unsubscribeMqttStatus = window.electronAPI.mqtt.onStatus((payload) => {
      if (payload.protocol === 'meshtastic' && payload.role === 'feed') return;
      if (payload.status === 'connected' && isMeshProtocol(payload.protocol)) {
        clearMqttError(payload.protocol);
      }
    });
    return () => {
      unsubscribeGatt();
      unsubscribeMqttError();
      unsubscribeMqttStatus();
    };
  }, []);
}
