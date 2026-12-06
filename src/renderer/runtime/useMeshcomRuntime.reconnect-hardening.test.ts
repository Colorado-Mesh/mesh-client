// @vitest-environment jsdom
/**
 * Source contract tests for useMeshcomRuntime reconnect hardening.
 *
 * Locks the BLE power-off / TCP drop gap: unexpected transport loss must reach
 * handleConnectionLost → rfReconnectController and arm ZapOff (connectionLoss +
 * reconnecting). Full renderHook + GATT mocks are out of scope; these contracts
 * would have failed on the pre-fix MeshCom runtime (no onGattDisconnected /
 * device_status bridge).
 */
import { describe, expect, it } from 'vitest';

import {
  assertPowerResumeSkipsOnExplicitDisconnect,
  extractBalancedBlock,
  extractUseCallbackBody,
  loadRuntimeSource,
} from '../lib/sourceContractTestHelpers';

const SOURCE = loadRuntimeSource('useMeshcomRuntime.ts');

describe('useMeshcomRuntime reconnect hardening (regression)', () => {
  it('registers onGattDisconnected for meshcom and calls handleConnectionLost', () => {
    // Pre-fix MeshCom had transport-only GATT handling — runtime never scheduled reconnect.
    expect(SOURCE).toContain('onGattDisconnected');
    expect(SOURCE).toMatch(
      /onGattDisconnected[\s\S]*?sessionId !== 'meshcom'[\s\S]*?handleConnectionLostRef\.current\(\)/,
    );
    expect(SOURCE).toContain('rehydrateMeshcomConnectionParamsFromStorage');
    expect(SOURCE).toMatch(
      /onGattDisconnected[\s\S]*?rehydrateMeshcomConnectionParamsFromStorage[\s\S]*?handleConnectionLostRef\.current\(\)/,
    );
  });

  it('bridges device_status disconnected to handleConnectionLost for TCP/UDP/BLE', () => {
    expect(SOURCE).toMatch(
      /attachTypedPacketListener\(\s*identityId,\s*'device_status'[\s\S]*?payload\.status !== 'disconnected'[\s\S]*?handleConnectionLostRef\.current\(\)/,
    );
    expect(SOURCE).toMatch(/device_status disconnected — skip reconnect \(user disconnect\)/);
    expect(SOURCE).toMatch(/device_status disconnected — skip \(reconnect open in flight\)/);
  });

  it('handleConnectionLost arms reconnecting + connectionLoss then attemptReconnect', () => {
    const lostBody = extractUseCallbackBody(SOURCE, 'handleConnectionLost');
    expect(lostBody.length).toBeGreaterThan(0);
    expect(lostBody).toContain('explicitDisconnectRef.current');
    expect(lostBody).toContain('skip reconnect (user disconnect)');
    expect(lostBody).toContain('rehydrateMeshcomConnectionParamsFromStorage');
    expect(lostBody).toMatch(/status: 'reconnecting'/);
    expect(lostBody).toMatch(/connectionLoss: true/);
    expect(lostBody).toContain('attemptReconnect()');
    expect(lostBody).toContain('mcL1570');
  });

  it('skips GATT reconnect during reconnect owner teardown (#1142 parity)', () => {
    const start = SOURCE.indexOf('window.electronAPI.onGattDisconnected(');
    expect(start).toBeGreaterThan(-1);
    const body = extractBalancedBlock(SOURCE, SOURCE.indexOf('{', start));
    expect(body).toMatch(
      /isReconnectingRef\.current && !reconnectOpenInFlightRef\.current[\s\S]*?reconnect owner teardown in progress[\s\S]*?return;/,
    );
    expect(body).toMatch(
      /reconnectOpenInFlightRef\.current[\s\S]*?reconnect open in flight[\s\S]*?return;/,
    );
  });

  it('retires the lost BLE transport before reconnect open and owns in-flight clear', () => {
    const body = extractUseCallbackBody(SOURCE, 'attemptMeshcomReconnect');
    expect(body).toMatch(
      /params\.rfType === 'ble'[\s\S]*?disconnectTransport\(lostTransportId\)[\s\S]*?openMeshComTransport/,
    );
    // The runner clears the shared in-flight marker in its finally.
    expect(body).toMatch(/connectInFlight:[\s\S]*?reconnectOpenInFlightRef\.current = v/);
  });

  it('prepareRfConnect preserve keeps ZapOff armed (reconnecting + connectionLoss)', () => {
    const body = extractUseCallbackBody(SOURCE, 'prepareRfConnect');
    expect(body).toContain("opts?.preserveReconnectState ? 'reconnecting' : 'connecting'");
    expect(body).toContain('opts?.preserveReconnectState === true');
    expect(body).toMatch(/connectionLoss/);
  });

  it('exhaust keeps connectionLoss for non-serial so ZapOff stays until dismiss/recover', () => {
    const body = extractUseCallbackBody(SOURCE, 'attemptMeshcomReconnect');
    expect(body).toMatch(
      /onExhausted: async[\s\S]*?status: 'disconnected',[\s\S]*?connectionLoss: true/,
    );
  });

  it('exports power suspend/resume and skips resume on explicit disconnect', () => {
    expect(SOURCE).toContain('onPowerSuspend');
    expect(SOURCE).toContain('onPowerResume');
    assertPowerResumeSkipsOnExplicitDisconnect(SOURCE, 'explicitDisconnectRef.current');
  });

  it('uses createRfReconnectController single-owner for MeshCom', () => {
    expect(SOURCE).toContain('createRfReconnectController');
    expect(SOURCE).toContain('rfReconnectRef');
    expect(SOURCE).toContain('shouldStartOwner');
    const attemptBody = extractUseCallbackBody(SOURCE, 'attemptReconnect');
    expect(attemptBody).toContain('onLinkLost()');
  });

  it('records the opened serial port on connect, auto-connect, and reconnect', () => {
    const connectBody = extractUseCallbackBody(SOURCE, 'connect');
    expect(connectBody).toMatch(
      /lastOpenedSerialPortRef\.current =\s*type === 'serial' \? openedMeshcomSerialPort\(opened\.handle\) : null/,
    );
    const autoBody = extractUseCallbackBody(SOURCE, 'connectAutomatic');
    expect(autoBody).toContain(
      'lastOpenedSerialPortRef.current = openedMeshcomSerialPort(opened.handle)',
    );
    expect(
      SOURCE.match(/lastOpenedSerialPortRef\.current = openedMeshcomSerialPort\(/g)?.length,
    ).toBe(2);
  });

  it('stops serial rediscovery and forgets the port on fresh connect, disconnect, and unmount', () => {
    const prepareBody = extractUseCallbackBody(SOURCE, 'prepareRfConnect');
    expect(prepareBody).toMatch(
      /if \(!opts\?\.preserveReconnectState\) \{[\s\S]*?stopSerialRediscovery\(\);[\s\S]*?lastOpenedSerialPortRef\.current = null;/,
    );
    const finalizeBody = extractUseCallbackBody(SOURCE, 'finalizeDriverDisconnect');
    expect(finalizeBody).toContain('stopSerialRediscovery();');
    expect(finalizeBody).toContain('lastOpenedSerialPortRef.current = null;');
    expect(SOURCE).toContain('useEffect(() => stopSerialRediscovery, [stopSerialRediscovery]);');
  });

  it('ignores a rediscovered port once the session has moved on', () => {
    expect(SOURCE).toMatch(
      /onFound: \(port\) => \{\s*serialRediscoveryStopRef\.current = null;[\s\S]*?explicitDisconnectRef\.current \|\|[\s\S]*?connectionParamsRef\.current\?\.rfType !== 'serial'[\s\S]*?return;[\s\S]*?persistSerialPortIdentity\(port\)/,
    );
  });
});
