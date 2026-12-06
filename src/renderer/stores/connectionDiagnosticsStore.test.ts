import { beforeEach, describe, expect, it } from 'vitest';

import { REGISTERED_MESH_PROTOCOLS } from '@/shared/meshProtocol';

import {
  appendTraceEvent,
  clearMqttError,
  CONNECTION_TRACE_MAX_EVENTS,
  CONNECTION_TRACE_MESSAGE_MAX_CHARS,
  type ConnectionTraceEvent,
  protocolForGattSession,
  recordConnectionFailure,
  recordGattIssue,
  recordMqttError,
  resetProtocolConnectionDiagnostics,
  selectProtocolConnectionDiagnostics,
  setConnectionAttemptTarget,
  setConnectStage,
  setReconnectProgress,
  truncateTraceMessage,
  useConnectionDiagnosticsStore,
} from './connectionDiagnosticsStore';

function snapshot() {
  return useConnectionDiagnosticsStore.getState();
}

describe('connectionDiagnosticsStore', () => {
  beforeEach(() => {
    for (const protocol of REGISTERED_MESH_PROTOCOLS) {
      resetProtocolConnectionDiagnostics(protocol);
    }
  });

  it.each([...REGISTERED_MESH_PROTOCOLS])('records a GATT issue for %s', (protocol) => {
    recordGattIssue(protocol, 'connect_timeout', 'connect timed out', 1000);
    const diag = selectProtocolConnectionDiagnostics(snapshot(), protocol);
    expect(diag.lastFailure).toEqual({
      code: 'connect_timeout',
      message: 'connect timed out',
      at: 1000,
      targetKey: null,
    });
    expect(diag.trace).toEqual([
      { at: 1000, kind: 'gatt_issue', code: 'connect_timeout', message: 'connect timed out' },
    ]);
  });

  it('keeps protocols isolated', () => {
    recordGattIssue('meshcore', 'pairing_required', 'pair first', 5);
    expect(selectProtocolConnectionDiagnostics(snapshot(), 'meshtastic').trace).toEqual([]);
    expect(selectProtocolConnectionDiagnostics(snapshot(), 'meshtastic').lastFailure).toBeNull();
  });

  it('bounds the trace to the newest events', () => {
    for (let i = 0; i < CONNECTION_TRACE_MAX_EVENTS + 25; i += 1) {
      recordGattIssue('meshtastic', 'connect_timeout', `attempt ${i}`, i);
    }
    const { trace } = selectProtocolConnectionDiagnostics(snapshot(), 'meshtastic');
    expect(trace).toHaveLength(CONNECTION_TRACE_MAX_EVENTS);
    expect(trace[0]?.message).toBe('attempt 25');
    expect(trace.at(-1)?.message).toBe(`attempt ${CONNECTION_TRACE_MAX_EVENTS + 24}`);
  });

  it('tracks the current stage and clears it with null', () => {
    setConnectStage('meshcom', 'discovering_services', 10);
    expect(selectProtocolConnectionDiagnostics(snapshot(), 'meshcom').stage).toBe(
      'discovering_services',
    );
    setConnectStage('meshcom', null, 11);
    expect(selectProtocolConnectionDiagnostics(snapshot(), 'meshcom').stage).toBeNull();
    expect(selectProtocolConnectionDiagnostics(snapshot(), 'meshcom').trace).toHaveLength(1);
  });

  it('records reconnect attempts, exhaustion, and clearing', () => {
    setReconnectProgress('meshtastic', {
      attempt: 2,
      maxAttempts: 8,
      nextRetryAtMs: 5000,
      exhaustedReason: null,
    });
    setReconnectProgress('meshtastic', {
      attempt: 8,
      maxAttempts: 8,
      nextRetryAtMs: null,
      exhaustedReason: 'budget exhausted',
    });
    setReconnectProgress('meshtastic', null);
    const diag = selectProtocolConnectionDiagnostics(snapshot(), 'meshtastic');
    expect(diag.reconnect).toBeNull();
    expect(diag.trace.map((e) => e.kind)).toEqual([
      'reconnect_attempt',
      'reconnect_exhausted',
      'reconnect_cleared',
    ]);
  });

  it('clearing reconnect progress that is already clear changes nothing', () => {
    const before = snapshot();
    setReconnectProgress('meshtastic', null);
    expect(snapshot()).toBe(before);
  });

  it('truncates and flattens long multi-line messages', () => {
    const long = `line one\nline two\t${'x'.repeat(CONNECTION_TRACE_MESSAGE_MAX_CHARS)}`;
    const out = truncateTraceMessage(long);
    expect(out).not.toMatch(/[\r\n\t]/);
    expect(out.length).toBe(CONNECTION_TRACE_MESSAGE_MAX_CHARS);
  });

  it('appendTraceEvent is pure and capped', () => {
    const base: ConnectionTraceEvent[] = [{ at: 1, kind: 'stage', stage: 'a' }];
    const next = appendTraceEvent(base, { at: 2, kind: 'stage', stage: 'b' }, 1);
    expect(next).toEqual([{ at: 2, kind: 'stage', stage: 'b' }]);
    expect(base).toHaveLength(1);
  });

  it('narrows gatt session ids to registered protocols only', () => {
    expect(protocolForGattSession('meshcom')).toBe('meshcom');
    expect(protocolForGattSession('reticulum')).toBe('reticulum');
    expect(protocolForGattSession('rnode')).toBeNull();
    expect(protocolForGattSession(undefined)).toBeNull();
  });
});

describe('connectionDiagnosticsStore attribution and MQTT', () => {
  beforeEach(() => {
    for (const protocol of REGISTERED_MESH_PROTOCOLS) {
      resetProtocolConnectionDiagnostics(protocol);
    }
  });

  it.each(REGISTERED_MESH_PROTOCOLS)(
    'stamps the current attempt target on failures for %s',
    (protocol) => {
      recordConnectionFailure(protocol, 'early', 'before any target', 1);
      expect(snapshot().byProtocol[protocol].lastFailure?.targetKey).toBeNull();
      setConnectionAttemptTarget(protocol, 'ble:aa');
      recordGattIssue(protocol, 'connect_timeout', 'timed out', 2);
      expect(snapshot().byProtocol[protocol].lastFailure).toMatchObject({
        code: 'connect_timeout',
        targetKey: 'ble:aa',
      });
    },
  );

  it('does not re-render when the same target is set again', () => {
    setConnectionAttemptTarget('meshcore', 'serial:1');
    const before = snapshot().byProtocol;
    setConnectionAttemptTarget('meshcore', 'serial:1');
    expect(snapshot().byProtocol).toBe(before);
  });

  it('records MQTT errors in the trace and clears them on reconnect', () => {
    recordMqttError('meshcom', 'Not authorized\nsecond line', 5);
    const d = snapshot().byProtocol.meshcom;
    expect(d.lastMqttError).toEqual({ message: 'Not authorized second line', at: 5 });
    expect(d.trace.at(-1)).toMatchObject({ kind: 'mqtt_error', at: 5 });
    expect(d.lastFailure).toBeNull();
    clearMqttError('meshcom');
    expect(snapshot().byProtocol.meshcom.lastMqttError).toBeNull();
  });
});
