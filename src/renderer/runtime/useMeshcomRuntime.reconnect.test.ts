// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { extractUseCallbackBody, loadRuntimeSource } from '../lib/sourceContractTestHelpers';

const RUNTIME_SOURCE = loadRuntimeSource('useMeshcomRuntime.ts');

describe('useMeshcomRuntime serial reconnect (regression)', () => {
  it('preserves reconnect state when preparing an auto-reconnect open', () => {
    const body = extractUseCallbackBody(RUNTIME_SOURCE, 'attemptMeshcomReconnect');
    expect(body).not.toBe('');
    expect(RUNTIME_SOURCE).toContain('runLoraRfReconnectAttempt({');
    expect(body).toContain('prepareRfConnect(params.rfType, { preserveReconnectState: true })');
    expect(body).toContain("allowPortPicker: params.rfType === 'serial' ? false : undefined");
    // Another protocol may have opened the port since.
    expect(body).toContain('reopen: true');
    expect(body).toContain('isMeshcomSerialNeedsReselectError');
    expect(body).toContain('markSerialNeedsReselectExhausted');
    // Retries go back through the owner (scheduleAttempt), never attemptReconnect→onLinkLost.
    expect(body).toContain('scheduleAttempt:');
    expect(body).toContain('scheduleMeshcomReconnectAttemptRef.current()');
    expect(body).not.toContain('MESHCOM_RECONNECT_MAX_ATTEMPTS');
  });

  it('routes BLE reconnect opens through reconnectBleWithScan (MeshCore/Meshtastic parity)', () => {
    const body = extractUseCallbackBody(RUNTIME_SOURCE, 'attemptMeshcomReconnect');
    expect(body).toMatch(
      /params\.rfType === 'ble' && storedBleId[\s\S]*?reconnectBleWithScan\('meshcom', storedBleId,[\s\S]*?openTransport\(resolvedId \?\? storedBleId\)/,
    );
    // Non-BLE transports keep the direct open.
    expect(body).toContain('opened = await openTransport(params.blePeripheralId)');
  });

  it('gates post-connect auto settime on a usable link and downgrades link-loss failures', () => {
    const body = extractUseCallbackBody(RUNTIME_SOURCE, 'maybeAutoSettime');
    expect(body).toContain('isMeshcomLinkUsable(identityIdRef.current)');
    expect(body).toMatch(/auto settime skipped/);
    expect(body).toMatch(/auto settime aborted by link loss/);
    expect(body).toContain('mcL1179');
  });

  it('prepareRfConnect only resets reconnect budget when not preserving', () => {
    const body = extractUseCallbackBody(RUNTIME_SOURCE, 'prepareRfConnect');
    expect(body).not.toBe('');
    expect(body).toContain('preserveReconnectState');
    expect(body).toMatch(
      /if \(!opts\?\.preserveReconnectState\) \{[\s\S]*?rfReconnectRef\.current\.cancel\(\);[\s\S]*?reconnectAttemptRef\.current = 0;/,
    );
    // Preserve path must keep ZapOff armed (not plain connecting with cleared loss).
    expect(body).toContain("opts?.preserveReconnectState ? 'reconnecting' : 'connecting'");
  });

  it('handleConnectionLost wires unexpected drop to attemptReconnect with attention flags', () => {
    const body = extractUseCallbackBody(RUNTIME_SOURCE, 'handleConnectionLost');
    expect(body).not.toBe('');
    expect(body).toContain('attemptReconnect()');
    expect(body).toMatch(/status: 'reconnecting'/);
    expect(body).toMatch(/connectionLoss: true/);
    expect(RUNTIME_SOURCE).toContain('handleConnectionLostRef.current = handleConnectionLost');
  });

  it('serial connectAutomatic disables the Web Serial port picker', () => {
    const body = extractUseCallbackBody(RUNTIME_SOURCE, 'connectAutomatic');
    expect(body).not.toBe('');
    expect(body).toContain('allowPortPicker: false');
    expect(body).toMatch(
      /consumeProtocolSerialAutoConnectOpenGuard\('meshcom'\)[\s\S]*?opened = await openMeshComTransport\([\s\S]*?isProtocolSerialAutoConnectOpenRejected\(serialOpenGuard\)[\s\S]*?releaseMeshcomOpen\(opened\.transportId\)/,
    );
    expect(body).toContain('isMeshcomSerialNeedsReselectError');
    expect(body).toContain('markSerialNeedsReselectExhausted');
  });

  it('serial attach defers reconnect success until the board responds', () => {
    const body = extractUseCallbackBody(RUNTIME_SOURCE, 'attachRfSession');
    expect(body).not.toBe('');
    expect(body).toContain('releaseSerialReconnectOwnerProvisional');
    expect(body).toContain('markMeshcomReconnectSuccess');
    expect(body).toMatch(/type === 'serial'[\s\S]*?releaseSerialReconnectOwnerProvisional\(\)/);
    expect(body).toMatch(/snap\?\.callsign\?\.trim\(\)[\s\S]*?markMeshcomReconnectSuccess\(\)/);
    // Must not reset the attempt budget on USB open alone for serial.
    expect(body).not.toMatch(
      /if \(type === 'serial'\) \{[\s\S]*?reconnectAttemptRef\.current = 0;/,
    );
  });

  it('auto-refreshes device settings on serial, BLE, and NET Console attach', () => {
    const body = extractUseCallbackBody(RUNTIME_SOURCE, 'attachRfSession');
    expect(body).toMatch(/type === 'serial' \|\| type === 'ble' \|\| type === 'netconsole'/);
    expect(body).toContain('refreshSettingsRef');
    // `--settime` must wait for settings refresh so boot console noise is not racing it.
    expect(body).toMatch(
      /await refreshSettingsRef\.current\(\)[\s\S]*?await maybeAutoSettime\(type\)/,
    );
    // Superseded attach (new open gen / identity) must not run settime after a late refresh.
    expect(body).toContain('attachGen');
    expect(body).toMatch(
      /rfOpenGenerationRef\.current !== attachGen[\s\S]*?driverIdentityIdRef\.current !== attachIdentityId[\s\S]*?return;/,
    );
    // Post-wake probe must not use the shared 10s default against a 15s+ --info budget.
    expect(body).toContain('MESHCOM_SERIAL_POST_WAKE_PROBE_TIMEOUT_MS');
    expect(body).toMatch(
      /runSerialDeliveryProbe\(\s*'meshcom'[\s\S]*?timeoutMs:\s*MESHCOM_SERIAL_POST_WAKE_PROBE_TIMEOUT_MS/,
    );
    const requestRefresh = extractUseCallbackBody(RUNTIME_SOURCE, 'requestRefresh');
    expect(requestRefresh).toMatch(/type !== 'serial' && type !== 'ble' && type !== 'netconsole'/);
  });

  it('serial watchdog pauses while a reconnect owner is active', () => {
    expect(RUNTIME_SOURCE).toContain('if (isReconnectingRef.current) return;');
    expect(RUNTIME_SOURCE).toContain('serialNeedsReselectRef');
    expect(RUNTIME_SOURCE).toContain('serialNeedsReselect: true');
  });
});

describe('useMeshcomRuntime BLE reconnect latch (regression)', () => {
  it('provisionally latches blePeripheralId and lastConnection before open', () => {
    const body = extractUseCallbackBody(RUNTIME_SOURCE, 'connect');
    expect(body).not.toBe('');
    // Must write connectionParamsRef before openMeshComTransport so a failed first BLE
    // open still leaves a peripheral id for runtime reconnect / banner storage.
    const paramsIdx = body.indexOf('connectionParamsRef.current = {');
    const openIdx = body.indexOf('openMeshComTransport(type');
    expect(paramsIdx).toBeGreaterThanOrEqual(0);
    expect(openIdx).toBeGreaterThan(paramsIdx);
    expect(body).toMatch(
      /type === 'ble' && blePeripheralId[\s\S]*?saveLastConnection\('meshcom', \{ type: 'ble', bleDeviceId: blePeripheralId \}\)/,
    );
    expect(body).toContain("blePeripheralId: type === 'ble' ? blePeripheralId : undefined");
  });

  it('BLE connectAutomatic delegates to connect so the provisional latch runs', () => {
    const body = extractUseCallbackBody(RUNTIME_SOURCE, 'connectAutomatic');
    expect(body).not.toBe('');
    expect(body).toMatch(
      /if \(type === 'ble'\) \{[\s\S]*?await connect\('ble', undefined, blePeripheralId\)/,
    );
  });

  it('invalidates in-flight opens on power resume and only tears down the failed open', () => {
    expect(RUNTIME_SOURCE).toContain('rfOpenGenerationRef');
    const powerResume = extractUseCallbackBody(RUNTIME_SOURCE, 'onPowerResume');
    expect(powerResume).toContain('rfOpenGenerationRef.current += 1');
    const connect = extractUseCallbackBody(RUNTIME_SOURCE, 'connect');
    // openGen must be captured before prepareRfConnect / import awaits, which prepareOpen runs.
    expect(connect).toMatch(
      /const openGen = \+\+rfOpenGenerationRef\.current;[\s\S]*?await prepareOpen\(type, openGen/,
    );
    const prepareOpen = extractUseCallbackBody(RUNTIME_SOURCE, 'prepareOpen');
    expect(prepareOpen).toMatch(
      /await prepareRfConnect\(type\)[\s\S]*?openGen !== rfOpenGenerationRef\.current\) return null[\s\S]*?await import\([\s\S]*?openGen !== rfOpenGenerationRef\.current\) return null/,
    );
    expect(connect).toMatch(/openGen !== rfOpenGenerationRef\.current/);
    expect(connect).toContain('releaseMeshcomOpen(opened.transportId)');
    expect(connect).not.toMatch(
      /openGen !== rfOpenGenerationRef\.current\) \{\s*await connectionDriver\.disconnect\(opened/,
    );
    const failure = extractUseCallbackBody(RUNTIME_SOURCE, 'handleRfConnectFailure');
    expect(failure).not.toContain('driverIdentityId ?? driverIdentityIdRef.current');
    // A connect made while the failed one was closing owns the session.
    expect(failure).toContain('rfOpenGenerationRef.current !== openGen');
    expect(failure).toContain('disconnectTransport(failedTransportId)');
    // The shared runner owns generation capture: each attempt reads rfOpenGenerationRef, and a
    // newer connect or power resume makes the attempt's open superseded.
    const reconnect = extractUseCallbackBody(RUNTIME_SOURCE, 'attemptMeshcomReconnect');
    expect(reconnect).toContain('rfOpenGenerationRef.current !== generation');
    expect(reconnect).toContain('disconnectTransport');
  });
});
