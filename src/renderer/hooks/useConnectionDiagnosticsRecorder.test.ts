import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';

import {
  resetProtocolConnectionDiagnostics,
  useConnectionDiagnosticsStore,
} from '../stores/connectionDiagnosticsStore';
import { useConnectionDiagnosticsRecorder } from './useConnectionDiagnosticsRecorder';

type Listener<T> = (payload: T) => void;

describe('useConnectionDiagnosticsRecorder', () => {
  let onGatt: Listener<{ sessionId?: string; code: string; message: string }>;
  let onMqttError: Listener<{ error: string; protocol: string; role?: string }>;
  let onMqttStatus: Listener<{ status: string; protocol: string; role?: string }>;

  beforeEach(() => {
    for (const p of REGISTERED_MESH_PROTOCOLS) resetProtocolConnectionDiagnostics(p);
    vi.mocked(window.electronAPI.onGattIssue).mockImplementation((cb) => {
      onGatt = cb as typeof onGatt;
      return () => {};
    });
    vi.mocked(window.electronAPI.mqtt.onError).mockImplementation((cb) => {
      onMqttError = cb as unknown as typeof onMqttError;
      return () => {};
    });
    vi.mocked(window.electronAPI.mqtt.onStatus).mockImplementation((cb) => {
      onMqttStatus = cb as unknown as typeof onMqttStatus;
      return () => {};
    });
  });

  afterEach(() => {
    vi.mocked(window.electronAPI.onGattIssue).mockReturnValue(() => {});
    vi.mocked(window.electronAPI.mqtt.onError).mockReturnValue(() => {});
    vi.mocked(window.electronAPI.mqtt.onStatus).mockReturnValue(() => {});
  });

  const state = () => useConnectionDiagnosticsStore.getState().byProtocol;

  it('records GATT issues for a known session only', () => {
    renderHook(() => {
      useConnectionDiagnosticsRecorder();
    });
    onGatt({ sessionId: 'nope', code: 'scan_busy', message: 'x' });
    onGatt({ sessionId: 'meshtastic', code: 'scan_busy', message: 'busy' });
    expect(state().meshtastic.lastFailure?.code).toBe('scan_busy');
  });

  it.each([...REGISTERED_MESH_PROTOCOLS])(
    'records MQTT errors for %s and clears them when MQTT connects',
    (protocol) => {
      renderHook(() => {
        useConnectionDiagnosticsRecorder();
      });
      onMqttError({ error: 'Not authorized', protocol });
      expect(state()[protocol].lastMqttError?.message).toBe('Not authorized');
      onMqttStatus({ status: 'connecting', protocol });
      expect(state()[protocol].lastMqttError).not.toBeNull();
      onMqttStatus({ status: 'connected', protocol });
      expect(state()[protocol].lastMqttError).toBeNull();
    },
  );

  it('ignores MQTT events for an unknown protocol', () => {
    renderHook(() => {
      useConnectionDiagnosticsRecorder();
    });
    onMqttError({ error: 'boom', protocol: 'bogus' });
    for (const p of REGISTERED_MESH_PROTOCOLS) expect(state()[p].lastMqttError ?? null).toBeNull();
  });

  it('keeps Meshtastic publish-only feed events out of the primary link diagnostics', () => {
    renderHook(() => {
      useConnectionDiagnosticsRecorder();
    });
    onMqttError({ error: 'primary down', protocol: 'meshtastic' });
    onMqttError({ error: 'feed down', protocol: 'meshtastic', role: 'feed' });
    expect(state().meshtastic.lastMqttError?.message).toBe('primary down');
    // A feed connecting must not clear the primary broker's error.
    onMqttStatus({ status: 'connected', protocol: 'meshtastic', role: 'feed' });
    expect(state().meshtastic.lastMqttError?.message).toBe('primary down');
  });
});
