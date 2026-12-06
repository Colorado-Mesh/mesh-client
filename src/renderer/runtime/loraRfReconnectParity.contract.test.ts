/**
 * Shared LoRa reconnect parity: MeshCore and Meshtastic must use createRfReconnectController
 * + runLoraRfReconnectAttempt so connection-lost never double-schedules while a cycle is
 * active (n7eal TCP / #792–#796 / #807).
 */
import { describe, expect, it } from 'vitest';

import {
  extractUseCallbackBody,
  loadRendererLibSource,
  loadRuntimeSource,
} from '../lib/sourceContractTestHelpers';

const MESHCORE = loadRuntimeSource('useMeshcoreRuntime.ts');
const MESHTASTIC = loadRuntimeSource('useMeshtasticRuntime.ts');
const MESHCOM = loadRuntimeSource('useMeshcomRuntime.ts');
const ATTEMPT_RUNNER = loadRendererLibSource('loraRfReconnectAttempt.ts');

describe('LoRa RF reconnect parity (MeshCore ↔ Meshtastic)', () => {
  it.each([
    {
      label: 'MeshCore',
      source: MESHCORE,
      controllerRef: 'meshcoreRfReconnectRef',
      attemptName: 'attemptMeshcoreReconnect',
      scheduleRef: 'scheduleMeshcoreReconnectAttemptRef.current()',
      lostRef: 'handleMeshcoreConnectionLostRef.current()',
      lostName: 'handleMeshcoreConnectionLost',
    },
    {
      label: 'Meshtastic',
      source: MESHTASTIC,
      controllerRef: 'meshtasticRfReconnectRef',
      attemptName: 'attemptReconnect',
      scheduleRef: 'scheduleMeshtasticReconnectAttemptRef.current()',
      lostRef: 'handleConnectionLostRef.current()',
      lostName: 'handleConnectionLost',
    },
  ] as const)(
    '$label uses createRfReconnectController and lost-handler never schedules when cycle active',
    ({ source, controllerRef, attemptName, scheduleRef, lostRef, lostName }) => {
      expect(source).toContain('createRfReconnectController');
      expect(source).toContain(controllerRef);
      expect(source).toContain('shouldStartOwner');
      expect(source).toContain('runLoraRfReconnectAttempt');

      const lostBody = extractUseCallbackBody(source, lostName);
      expect(lostBody).toContain('onLinkLost()');
      expect(lostBody).toContain('!linkLost.shouldStartOwner');
      // Must not fall through to schedule after await when shouldStartOwner is false.
      expect(lostBody).toMatch(
        /if \(!linkLost\.shouldStartOwner\) \{[\s\S]*?return;[\s\S]*?\}[\s\S]*?schedule/,
      );

      const reconnectBody = extractUseCallbackBody(source, attemptName);
      expect(reconnectBody).toContain('runLoraRfReconnectAttempt');
      expect(reconnectBody).toContain('getBlePeripheralId:');
      expect(reconnectBody).toContain('scheduleAttempt:');
      expect(reconnectBody).toContain(scheduleRef);
      // Shared finally flush must schedule via scheduleAttempt — never re-enter lost-handler.
      expect(ATTEMPT_RUNNER).toContain('endAttempt');
      expect(ATTEMPT_RUNNER).toContain('scheduleAttempt()');
      expect(ATTEMPT_RUNNER).not.toContain(lostRef);
    },
  );

  it('shared attempt runner owns budget + deferred finally flush for both protocols', () => {
    expect(ATTEMPT_RUNNER).toContain('windowsBleAutoReconnectSkip');
    expect(ATTEMPT_RUNNER).toContain('raceWithDeadline');
    expect(ATTEMPT_RUNNER).toContain('BLE_RECONNECT_ATTEMPT_BUDGET_MS');
    expect(ATTEMPT_RUNNER).toContain('delayUnlessSuspended');
    expect(ATTEMPT_RUNNER).toContain('createBleReconnectTransportCleanup');
    expect(ATTEMPT_RUNNER).toMatch(
      /deferredReconnect\.get\(\) \|\| settled\.shouldSchedule[\s\S]*?scheduleAttempt\(\)/,
    );
  });

  it('MeshCore latches session after self-info; UI configured after contacts dump on all RF transports', () => {
    expect(MESHCORE).toContain('const configureBeforeContactsDump = true');
    expect(MESHCORE).toContain('meshcoreTcpContactsDumpInFlightRef');
    expect(MESHCORE).toContain('TCP closed during post-configure contacts dump — keep configured');
    expect(MESHCORE).toContain('preserving dbCache hydration');
    expect(MESHCORE).toContain('promoteConfiguredAfterContactsDump');
    expect(MESHCORE).toMatch(
      /meshcoreDeviceConfiguredRef\.current = true[\s\S]*?getContacts[\s\S]*?promoteConfiguredAfterContactsDump/,
    );
  });

  it('MeshCore TCP device_status disconnect does not double-call connection-lost', () => {
    // Runtime owns meshcore.tcp.onDisconnected; side effects must skip TCP.
    expect(MESHCORE).toContain('window.electronAPI.meshcore.tcp.onDisconnected');
  });
});

describe('LoRa GATT disconnect parity (Meshtastic + MeshCore + MeshCom)', () => {
  // This contract would have failed for MeshCom before the ZapOff reconnect fix.
  it('Meshtastic registers onGattDisconnected for session meshtastic', () => {
    expect(MESHTASTIC).toContain('onGattDisconnected');
    expect(MESHTASTIC).toMatch(
      /onGattDisconnected[\s\S]*?sessionId !== 'meshtastic'[\s\S]*?handleConnectionLost/,
    );
  });

  it('MeshCore registers onGattDisconnected for session meshcore', () => {
    expect(MESHCORE).toContain('onGattDisconnected');
    expect(MESHCORE).toMatch(
      /onGattDisconnected[\s\S]*?sessionId !== 'meshcore'[\s\S]*?handleMeshcoreConnectionLost/,
    );
  });

  it('MeshCom registers onGattDisconnected for session meshcom', () => {
    expect(MESHCOM).toContain('onGattDisconnected');
    expect(MESHCOM).toMatch(
      /onGattDisconnected[\s\S]*?sessionId !== 'meshcom'[\s\S]*?handleConnectionLost/,
    );
  });

  it('MeshCom uses createRfReconnectController (shared single-owner scheduler)', () => {
    expect(MESHCOM).toContain('createRfReconnectController');
    expect(MESHCOM).toContain('shouldStartOwner');
  });

  it('MeshCom reconnect runs through the shared runner (no custom loop)', () => {
    expect(MESHCOM).toContain('runLoraRfReconnectAttempt');
    expect(MESHCOM).toContain("protocol: 'meshcom'");
    expect(MESHCOM).toContain('getBlePeripheralId:');
    expect(MESHCOM).toContain('scheduleAttempt:');
    expect(MESHCOM).toContain('onAttemptError:');
    // The hand-rolled backoff and per-attempt open owner were the parity gap.
    expect(MESHCOM).not.toContain('reconnectOpenOwnerGenRef');
    expect(MESHCOM).not.toContain('MESHCOM_RECONNECT_MAX_ATTEMPTS');
    expect(MESHCOM).not.toMatch(/Math\.min\(30_000, 1000 \* 2 \*\* /);
  });

  it.each([
    { label: 'Meshtastic', source: MESHTASTIC },
    { label: 'MeshCore', source: MESHCORE },
    { label: 'MeshCom', source: MESHCOM },
  ] as const)(
    '$label cuts serial backoff short when the USB radio re-enumerates mid-reconnect',
    ({ source }) => {
      expect(source).toContain('onBackoffStart:');
      expect(source).toContain('startSerialBackoffNudge');
      expect(source).toMatch(
        /onBackoffStart:[\s\S]*?startSerialBackoffNudge\([\s\S]*?onReappeared: wake/,
      );
    },
  );

  it('MeshCore runs a progress-aware configure stall watchdog and a guarded idle-link probe', () => {
    expect(MESHCORE).toContain('createInboundSilenceWatchdog');
    expect(MESHCORE).toContain('createIdleLinkProbe');
    expect(MESHCORE).toContain('mcL1575');
    expect(MESHCORE).toContain('mcL1576');
    // Stall teardown aborts the wedged initConn before entering the reconnect path.
    expect(MESHCORE).toMatch(
      /mcL1575[\s\S]*?meshcoreSetupGenerationRef\.current \+= 1;[\s\S]*?handleMeshcoreConnectionLostRef\.current\(\)/,
    );
    // The probe must stay off whenever another owner holds the radio.
    for (const guard of [
      'meshcoreInitConnInFlightRef.current',
      'meshcoreTcpContactsDumpInFlightRef.current',
      'roomSyncSchedulerInFlightRef.current',
      'repeaterRemoteRpcRef.current.pendingCount() > 0',
      'meshcoreStatsInFlightConnRef.current != null',
      'meshcoreIsReconnectingRef.current',
    ]) {
      expect(MESHCORE).toContain(guard);
    }
    // Serial keeps its own watchdog; the probe is BLE/TCP only.
    expect(MESHCORE).toContain("transport !== 'ble' && transport !== 'tcp'");
  });

  it('MeshCom watches network transports for silence but never BLE', () => {
    expect(MESHCOM).toContain('createInboundSilenceWatchdog');
    expect(MESHCOM).toContain('mcL1577');
    expect(MESHCOM).toContain("if (type !== 'ble') startMeshcomNetworkSilenceWatchdog(");
    // A reconnect already in progress owns the link; the watchdog must not restart the cycle.
    expect(MESHCOM).toMatch(
      /onStall:[\s\S]*?isReconnectingRef\.current \|\|[\s\S]*?return;[\s\S]*?mcL1577/,
    );
    // Every teardown path that stops the serial watchdog also stops the network one.
    expect(MESHCOM).toMatch(
      /const stopMeshcomSerialWatchdog = useCallback\(\(\) => \{[\s\S]*?networkSilenceWatchdogRef\.current\?\.stop\(\)/,
    );
  });

  it('MeshCom honours the BLE exhaust latch and serial rediscovery', () => {
    expect(MESHCOM).toContain('createBleReconnectExhaustLatch');
    expect(MESHCOM).toContain('shouldSkipBleReconnectAfterExhaustion');
    expect(MESHCOM).toContain('startSerialRediscovery');
    expect(MESHCOM).toMatch(/markSerialNeedsReselectExhausted\(\);\s*serialRediscoveryStopRef/);
  });
});
