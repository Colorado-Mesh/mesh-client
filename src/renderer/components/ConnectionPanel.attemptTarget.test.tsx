import { render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { connectionHistoryIdentityKey } from '../lib/connectionHistoryStorage';
import type { DeviceState } from '../lib/types';
import {
  recordGattIssue,
  resetProtocolConnectionDiagnostics,
  useConnectionDiagnosticsStore,
} from '../stores/connectionDiagnosticsStore';
import ConnectionPanel from './ConnectionPanel';

// Saved devices exist for the LoRa protocols only; Reticulum has no saved-device rows.
const HISTORY_PROTOCOLS = ['meshtastic', 'meshcore', 'meshcom'] as const;

const connectingState: DeviceState = {
  status: 'connecting',
  myNodeNum: 0,
  reconnectAttempt: 0,
  connectionType: 'http',
};

afterEach(() => {
  for (const protocol of HISTORY_PROTOCOLS) {
    localStorage.removeItem(`mesh-client:lastConnection:${protocol}`);
    resetProtocolConnectionDiagnostics(protocol);
  }
});

describe('ConnectionPanel attempt target attribution', () => {
  it.each(HISTORY_PROTOCOLS)(
    'publishes the attempted saved endpoint so a %s failure lands on its row',
    async (protocol) => {
      const endpoint = { type: 'http' as const, httpAddress: '192.168.1.40:4403' };
      localStorage.setItem(`mesh-client:lastConnection:${protocol}`, JSON.stringify(endpoint));
      render(
        <ConnectionPanel
          state={connectingState}
          onConnect={vi.fn().mockResolvedValue(undefined)}
          onAutoConnect={vi.fn().mockResolvedValue(undefined)}
          onDisconnect={vi.fn().mockResolvedValue(undefined)}
          mqttStatus="disconnected"
          protocol={protocol}
        />,
      );
      const expected = connectionHistoryIdentityKey(endpoint, protocol);
      expect(expected).toBeTruthy();
      await waitFor(() => {
        expect(useConnectionDiagnosticsStore.getState().byProtocol[protocol].attemptTargetKey).toBe(
          expected,
        );
      });
      recordGattIssue(protocol, 'connect_timeout', 'timed out');
      expect(
        useConnectionDiagnosticsStore.getState().byProtocol[protocol].lastFailure?.targetKey,
      ).toBe(expected);
    },
  );
});
