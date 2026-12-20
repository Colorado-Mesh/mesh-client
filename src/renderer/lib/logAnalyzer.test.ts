import { describe, expect, it } from 'vitest';

import {
  analyzeLogs,
  type CategoryFinding,
  dedupeRecommendations,
  formatTimeRange,
  type LogEntry,
} from './logAnalyzer';

function makeEntry(
  message: string,
  level: 'error' | 'warn' | 'log' | 'info' | 'debug' = 'log',
  source = 'main',
  ts = Date.now(),
): LogEntry {
  return { ts, level, source, message };
}

describe('analyzeLogs', () => {
  it('returns empty result for empty entries', () => {
    const result = analyzeLogs([], 'meshtastic');
    expect(result.totalEntries).toBe(0);
    expect(result.errorCount).toBe(0);
    expect(result.warningCount).toBe(0);
    expect(result.categories).toHaveLength(0);
    expect(result.ignoredOtherProtocol).toBe(0);
  });

  it('counts errors and warnings separately', () => {
    const entries: LogEntry[] = [
      makeEntry('normal log', 'log'),
      makeEntry('warning message', 'warn'),
      makeEntry('error occurred', 'error'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    expect(result.totalEntries).toBe(3);
    expect(result.errorCount).toBe(1);
    expect(result.warningCount).toBe(1);
    expect(result.ignoredOtherProtocol).toBe(0);
  });

  it('excludes other-protocol lines from totals and findings', () => {
    const entries: LogEntry[] = [
      makeEntry('[meshtasticTransportLoss] serial link lost', 'warn'),
      makeEntry('[db] migrate failed', 'error'),
      { ...makeEntry('[MeshCore MQTT] reconnect', 'warn'), protocol: 'meshcore' },
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    expect(result.ignoredOtherProtocol).toBe(1);
    expect(result.totalEntries).toBe(2);
    expect(result.categories.map((c) => c.id)).not.toContain('mqtt');
    expect(result.categories.some((c) => c.id === 'transport-loss')).toBe(true);
  });

  it('detects BLE connection issues', () => {
    const entries: LogEntry[] = [
      makeEntry('connectAsync timed out'),
      makeEntry('gatt server is disconnected'),
      makeEntry('normal log'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    const bleCategory = result.categories.find((c) => c.id === 'ble-connection');
    expect(bleCategory).toBeDefined();
    expect(bleCategory?.count).toBe(2);
    expect(bleCategory?.severity).toBe('error');
    expect(bleCategory?.lastMessage).toBeTruthy();
  });

  it('does not flag MQTT connection timeout as BLE issue', () => {
    const entries: LogEntry[] = [
      makeEntry('[Meshtastic MQTT] Connection timeout (will reconnect): connack timeout', 'error'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    expect(result.categories.find((c) => c.id === 'ble-connection')).toBeUndefined();
  });

  it('detects BLE connect race/timeout for meshcore', () => {
    const entries: LogEntry[] = [
      makeEntry(
        '[IpcSidecarGattConnection:meshcore] disconnect raced ahead of handshake — will fail immediately',
        'warn',
      ),
    ];
    const result = analyzeLogs(entries, 'meshcore');
    const raceCategory = result.categories.find((c) => c.id === 'ble-connect-race');
    expect(raceCategory).toBeDefined();
    expect(raceCategory?.count).toBe(1);
    expect(raceCategory?.severity).toBe('warning');
  });

  it('does not detect BLE connect race for meshtastic protocol', () => {
    const entries: LogEntry[] = [
      makeEntry(
        '[IpcSidecarGattConnection:meshcore] disconnect raced ahead of handshake — will fail immediately',
        'warn',
      ),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    expect(result.categories.find((c) => c.id === 'ble-connect-race')).toBeUndefined();
  });

  it('does not flag BLE peripheral info state=disconnected as BLE issue', () => {
    const entries: LogEntry[] = [
      makeEntry(
        '[BLE:meshcore] peripheral info — address= addressType=unknown rssi=-69 state=disconnected platform=darwin',
        'log',
      ),
    ];
    const result = analyzeLogs(entries, 'meshcore');
    expect(result.categories.find((c) => c.id === 'ble-connection')).toBeUndefined();
  });

  it('detects MQTT issues', () => {
    const entries: LogEntry[] = [
      makeEntry('MQTT Network error (will reconnect)', 'warn'),
      makeEntry('Subscribe failed', 'warn'),
      makeEntry('normal log'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    const mqttCategory = result.categories.find((c) => c.id === 'mqtt');
    expect(mqttCategory).toBeDefined();
    expect(mqttCategory?.count).toBe(2);
    expect(mqttCategory?.severity).toBe('warning');
  });

  it('does not surface untagged MQTT disconnect lines on the Reticulum tab', () => {
    const entries: LogEntry[] = [
      makeEntry('[useSendMessage] no handle and MQTT disconnected for identity-1', 'warn'),
    ];
    const result = analyzeLogs(entries, 'reticulum');
    expect(result.categories.find((c) => c.id === 'mqtt')).toBeUndefined();
  });

  it('detects MQTT connection timeout', () => {
    const entries: LogEntry[] = [
      makeEntry('[Meshtastic MQTT] Connection timeout (will reconnect): connack timeout', 'warn'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    const mqttCategory = result.categories.find((c) => c.id === 'mqtt');
    expect(mqttCategory).toBeDefined();
    expect(mqttCategory?.count).toBe(1);
  });

  it('detects MQTT will reconnect messages', () => {
    const entries: LogEntry[] = [
      makeEntry('[Meshtastic MQTT] Network error (will reconnect): socket hang up', 'warn'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    const mqttCategory = result.categories.find((c) => c.id === 'mqtt');
    expect(mqttCategory).toBeDefined();
    expect(mqttCategory?.count).toBe(1);
  });

  it('detects MQTT issues with various formats including [Meshtastic MQTT] prefix', () => {
    const entries: LogEntry[] = [
      makeEntry('[Meshtastic MQTT] Connection timeout (will reconnect): connack timeout', 'warn'),
      makeEntry('[Meshtastic MQTT] Network error (will reconnect): socket hang up', 'warn'),
      makeEntry('[Meshtastic MQTT] Fatal connection error: certificate has expired', 'error'),
      makeEntry('[Meshtastic MQTT] Reconnecting in 250ms (attempt 1/5)', 'warn'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    const mqttCategory = result.categories.find((c) => c.id === 'mqtt');
    expect(mqttCategory).toBeDefined();
    expect(mqttCategory?.count).toBe(4);
  });

  it('does not flag bare connection refused as MQTT', () => {
    const entries: LogEntry[] = [makeEntry('Error: connection refused', 'error')];
    const result = analyzeLogs(entries, 'meshtastic');
    const mqttCategory = result.categories.find((c) => c.id === 'mqtt');
    expect(mqttCategory).toBeUndefined();
  });

  it('flags MQTT-context connection refused', () => {
    const entries: LogEntry[] = [
      makeEntry('[Meshtastic MQTT] broker connection refused', 'error'),
      makeEntry('connect failed: connection refused for mqtt client', 'error'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    const mqttCategory = result.categories.find((c) => c.id === 'mqtt');
    expect(mqttCategory).toBeDefined();
    expect(mqttCategory?.count).toBe(2);
  });

  it('detects MQTT reconnect limit', () => {
    const entries: LogEntry[] = [makeEntry('Connection lost after 5 reconnect attempts', 'error')];
    const result = analyzeLogs(entries, 'meshtastic');
    const cat = result.categories.find((c) => c.id === 'mqtt-retries-exhausted');
    expect(cat).toBeDefined();
    expect(cat?.count).toBe(1);
  });

  it('classifies MeshCom MQTT failures and attributes them to MeshCom', () => {
    const entries: LogEntry[] = [
      makeEntry('[MeshCom MQTT] Network error (will reconnect): socket hang up', 'warn'),
      makeEntry(
        '[MeshCom MQTT] Broker sent an MQTT packet larger than the 1024-byte safety limit; automatic reconnect is disabled',
        'error',
      ),
      makeEntry('[MeshCom MQTT] Connection lost after 5 reconnect attempts', 'warn'),
    ];
    const meshcom = analyzeLogs(entries, 'meshcom');
    expect(meshcom.ignoredOtherProtocol).toBe(0);
    expect(meshcom.categories.find((c) => c.id === 'mqtt')?.count).toBe(1);
    expect(meshcom.categories.find((c) => c.id === 'mqtt-packet-limit')?.count).toBe(1);
    expect(meshcom.categories.find((c) => c.id === 'mqtt-retries-exhausted')?.count).toBe(1);

    const meshcore = analyzeLogs(entries, 'meshcore');
    expect(meshcore.ignoredOtherProtocol).toBe(3);
    expect(meshcore.categories.find((c) => c.id === 'mqtt')).toBeUndefined();
  });

  it('detects native module failure message and recommends pnpm', () => {
    const entries: LogEntry[] = [
      makeEntry('A native module failed to load. Run npm install.', 'error'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    const cat = result.categories.find((c) => c.id === 'native-module');
    expect(cat).toBeDefined();
    expect(cat?.count).toBe(1);
    expect(cat?.id).toBe('native-module');
  });

  it('detects database not writable', () => {
    const entries: LogEntry[] = [makeEntry('Database directory is not writable: /tmp/x', 'error')];
    const result = analyzeLogs(entries, 'meshtastic');
    const cat = result.categories.find((c) => c.id === 'database-writable');
    expect(cat).toBeDefined();
    expect(cat?.count).toBe(1);
  });

  it('detects MeshCore BLE notify watchdog', () => {
    const entries: LogEntry[] = [
      makeEntry('[BLE:meshcore] notify watchdog: no data in 5s on Win32. Pair the radio.', 'warn'),
    ];
    const result = analyzeLogs(entries, 'meshcore');
    const cat = result.categories.find((c) => c.id === 'ble-meshcore-notify-watchdog');
    expect(cat).toBeDefined();
    expect(cat?.count).toBe(1);
  });

  it('skips MeshCore BLE notify watchdog when analyzing meshtastic', () => {
    const entries: LogEntry[] = [
      makeEntry('[BLE:meshcore] notify watchdog: no data in 5s on Win32. Pair the radio.', 'warn'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    expect(result.categories.find((c) => c.id === 'ble-meshcore-notify-watchdog')).toBeUndefined();
  });

  it('detects bluetooth pairing PIN timeout', () => {
    const entries: LogEntry[] = [
      makeEntry('bluetooth-pairing: PIN prompt timed out after 120s — aborting', 'warn'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    const cat = result.categories.find((c) => c.id === 'bluetooth-pairing');
    expect(cat).toBeDefined();
    expect(cat?.count).toBe(1);
  });

  it('detects bluetooth IPC pair and unpair failures', () => {
    const entries: LogEntry[] = [
      makeEntry('[IPC] bluetooth-pair failed: timeout', 'warn'),
      makeEntry('[IPC] bluetooth-unpair failed: not paired', 'warn'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    const cat = result.categories.find((c) => c.id === 'bluetooth-pairing');
    expect(cat).toBeDefined();
    expect(cat?.count).toBe(2);
  });

  it('detects Store & Forward history request failures', () => {
    const entries: LogEntry[] = [
      makeEntry(
        "[useMeshtasticRuntime] Store & Forward history request failed Failed to execute 'getWriter' on 'WritableStream': Cannot create writer when WritableStream is locked",
        'error',
      ),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    const cat = result.categories.find((c) => c.id === 'store-forward');
    expect(cat).toBeDefined();
    expect(cat?.count).toBe(1);
    expect(
      analyzeLogs(entries, 'meshcore').categories.find((c) => c.id === 'store-forward'),
    ).toBeUndefined();
  });

  it('detects internal app errors', () => {
    const entries: LogEntry[] = [
      makeEntry('[main] Uncaught exception: Error: boom', 'error'),
      makeEntry('[main] Unhandled rejection: bad', 'error'),
      makeEntry('[main] Renderer process gone: crashed', 'error'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    const cat = result.categories.find((c) => c.id === 'internal-error');
    expect(cat).toBeDefined();
    expect(cat?.count).toBe(3);
  });

  it('detects Failed to load as internal error when not ERR_ABORTED', () => {
    const entries: LogEntry[] = [
      makeEntry('[main] Failed to load: -105 ERR_BLOCKED_BY_CLIENT https://example.com/', 'error'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    expect(result.categories.find((c) => c.id === 'internal-error')).toBeDefined();
  });

  it('does not flag Failed to load ERR_ABORTED -3 as internal error', () => {
    const entries: LogEntry[] = [
      makeEntry('[main] Failed to load: -3 ERR_ABORTED https://localhost/', 'error'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    expect(result.categories.find((c) => c.id === 'internal-error')).toBeUndefined();
  });

  it('excludes Electron unpackaged security warnings from unclassified', () => {
    const entries: LogEntry[] = [
      makeEntry(
        'Electron Security Warning (experimentalFeatures) This renderer process has "experimentalFeatures" enabled.',
        'warn',
      ),
      makeEntry(
        'Electron Security Warning (enableBlinkFeatures) This renderer process has additional "enableBlinkFeatures" enabled.',
        'warn',
      ),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    expect(result.categories).toEqual([]);
    expect(result.totalEntries).toBe(2);
  });

  it('excludes unmatched Meshtastic SDK packet timeout / NO_RESPONSE from unclassified', () => {
    const entries: LogEntry[] = [
      makeEntry('Error received for packet 445325495: NO_RESPONSE', 'error'),
      makeEntry('Packet 577169153 of type packet timed out', 'warn'),
      makeEntry('Packet 577169153 of type packet timed out.', 'warn'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    expect(result.categories).toEqual([]);
    expect(result.totalEntries).toBe(3);
  });

  it('detects database failures', () => {
    const entries: LogEntry[] = [
      makeEntry('[db] Database init failed: SQLITE_CANTOPEN', 'error'),
      makeEntry('[db] Database schema v40 is newer than this app supports (v36)', 'error'),
      makeEntry('[db] runSchemaUpgrade failed corrupt', 'error'),
      makeEntry('[db] migration v12 failed: rollback', 'error'),
      makeEntry('[db] mergeDatabase failed: corrupt', 'error'),
      makeEntry('[db] Merge failed: duplicate', 'error'),
      makeEntry('[db] createBaseTables failed: no disk', 'error'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    const cat = result.categories.find((c) => c.id === 'database-error');
    expect(cat).toBeDefined();
    expect(cat?.count).toBe(7);
  });

  it('detects database chmod as warning', () => {
    const entries: LogEntry[] = [
      makeEntry('[db] chmod failed (non-fatal, expected on Windows):', 'warn'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    const cat = result.categories.find((c) => c.id === 'database-chmod');
    expect(cat).toBeDefined();
    expect(cat?.severity).toBe('warning');
  });

  it('does not flag TakServer debug lines', () => {
    const entries: LogEntry[] = [makeEntry('[TakServer] Listening on port 8080', 'debug')];
    const result = analyzeLogs(entries, 'meshtastic');
    expect(result.categories.find((c) => c.id === 'tak-server')).toBeUndefined();
  });

  it('detects TakServer warn lines', () => {
    const entries: LogEntry[] = [
      makeEntry('[TakServer] Client socket error abc: socket error', 'warn'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    expect(result.categories.find((c) => c.id === 'tak-server')).toBeDefined();
  });

  it('does not flag TakRemote debug lines', () => {
    const entries: LogEntry[] = [makeEntry('[TakRemote] Connecting to 10.0.0.5:8089', 'debug')];
    const result = analyzeLogs(entries, 'meshcore');
    expect(result.categories.find((c) => c.id === 'tak-remote')).toBeUndefined();
  });

  it('detects TakRemote warn lines', () => {
    const entries: LogEntry[] = [
      makeEntry('[TakRemote] 10.0.0.5:8089 error: connect ECONNREFUSED 10.0.0.5:8089', 'warn'),
    ];
    const result = analyzeLogs(entries, 'reticulum');
    expect(result.categories.find((c) => c.id === 'tak-remote')).toBeDefined();
  });

  it('does not flag updater debug lines', () => {
    const entries: LogEntry[] = [makeEntry('[updater] would check (hypothetical debug)', 'debug')];
    const result = analyzeLogs(entries, 'meshtastic');
    expect(result.categories.find((c) => c.id === 'updater')).toBeUndefined();
  });

  it('detects updater warnings', () => {
    const entries: LogEntry[] = [makeEntry('[updater] checkForUpdates failed: network', 'warn')];
    const result = analyzeLogs(entries, 'meshtastic');
    expect(result.categories.find((c) => c.id === 'updater')).toBeDefined();
  });

  it('detects meshcore TCP bridge errors for meshcore protocol only', () => {
    const tcpLine = '[IPC] meshcore:tcp-connect error: ECONNREFUSED';
    const mesh = analyzeLogs([makeEntry(tcpLine, 'error')], 'meshcore');
    expect(mesh.categories.find((c) => c.id === 'meshcore-tcp')).toBeDefined();
    const mega = analyzeLogs([makeEntry(tcpLine, 'error')], 'meshtastic');
    expect(mega.categories.find((c) => c.id === 'meshcore-tcp')).toBeUndefined();
  });

  it('detects meshcore TCP write errors', () => {
    const result = analyzeLogs(
      [makeEntry('[IPC] meshcore:tcp-write error: broken pipe', 'error')],
      'meshcore',
    );
    expect(result.categories.find((c) => c.id === 'meshcore-tcp')).toBeDefined();
  });

  it('detects serial reconnect failures across USB protocols', () => {
    const result = analyzeLogs(
      [
        makeEntry(
          '[connection] TransportWebSerial.createFromPort failed port is already open',
          'warn',
        ),
      ],
      'meshtastic',
    );
    expect(result.categories.find((c) => c.id === 'serial-reconnect')).toBeDefined();
    const meshcore = analyzeLogs(
      [makeEntry('Failed to execute open on SerialPort: The port is already open.', 'error')],
      'meshcore',
    );
    expect(meshcore.categories.find((c) => c.id === 'serial-reconnect')).toBeDefined();
    const meshcom = analyzeLogs(
      [makeEntry('[serialDeliveryHealth] repeated delivery ACK failures on serial', 'warn')],
      'meshcom',
    );
    expect(meshcom.categories.find((c) => c.id === 'serial-reconnect')).toBeDefined();
    expect(
      analyzeLogs(
        [makeEntry('[serialDeliveryProbe] OK label=meshcom', 'warn')],
        'meshcom',
      ).categories.find((c) => c.id === 'serial-reconnect'),
    ).toBeUndefined();
    expect(
      analyzeLogs(
        [makeEntry('[serialDeliveryProbe] FAILED label=meshcom detail=boom', 'warn')],
        'meshcom',
      ).categories.find((c) => c.id === 'serial-reconnect'),
    ).toBeDefined();
  });

  it('ignores routine serial teardown debug lines for serial-reconnect', () => {
    const result = analyzeLogs(
      [
        makeEntry(
          '[connection] safeDisconnect after serial teardown {"fromDeviceLocked":false}',
          'debug',
        ),
      ],
      'meshtastic',
    );
    expect(result.categories.find((c) => c.id === 'serial-reconnect')).toBeUndefined();
  });

  it('classifies IpcSidecarGattConnection:meshtastic under sdk-meshtastic', () => {
    const result = analyzeLogs(
      [makeEntry('[IpcSidecarGattConnection:meshtastic] peripheral disconnected', 'warn')],
      'meshtastic',
    );
    const sdk = result.categories.find((c) => c.id === 'sdk-meshtastic');
    expect(sdk).toBeDefined();
    expect(sdk?.count).toBe(1);
  });

  it('classifies IpcSidecarGattConnection:meshcore under sdk-meshcore', () => {
    const result = analyzeLogs(
      [makeEntry('[IpcSidecarGattConnection:meshcore] peripheral disconnected', 'warn')],
      'meshcore',
    );
    const sdk = result.categories.find((c) => c.id === 'sdk-meshcore');
    expect(sdk).toBeDefined();
    expect(sdk?.count).toBe(1);
  });

  it('detects Nomad hosting failures for reticulum', () => {
    const entries: LogEntry[] = [
      makeEntry(
        '[ReticulumSidecar] WARN [nomad-serving] failed to restore Nomad serving: content_source_unavailable',
        'warn',
      ),
      makeEntry('[NomadHosting] content_source_unavailable', 'warn'),
    ];
    const result = analyzeLogs(entries, 'reticulum');
    const cat = result.categories.find((c) => c.id === 'reticulum-nomad-hosting');
    expect(cat).toBeDefined();
    expect(cat?.count).toBe(2);
    expect(cat?.severity).toBe('warning');
  });

  it('does not flag Nomad hosting debug noise or other protocols', () => {
    const entries: LogEntry[] = [
      makeEntry('[nomad-serving] content store unavailable for status counts', 'debug'),
      makeEntry('[NomadHosting] content_source_unavailable', 'warn'),
    ];
    expect(
      analyzeLogs(entries, 'meshtastic').categories.find((c) => c.id === 'reticulum-nomad-hosting'),
    ).toBeUndefined();
    const reticulum = analyzeLogs(entries, 'reticulum');
    const cat = reticulum.categories.find((c) => c.id === 'reticulum-nomad-hosting');
    expect(cat?.count).toBe(1);
  });

  it('detects watchdog triggers', () => {
    const entries: LogEntry[] = [
      makeEntry('watchdog: BLE dead for 30000ms, triggering reconnect'),
      makeEntry('watchdog: telemetry stale for 60000ms'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    const watchdogCategory = result.categories.find((c) => c.id === 'watchdog');
    expect(watchdogCategory).toBeDefined();
    expect(watchdogCategory?.count).toBe(2);
  });

  it('detects auth/decryption failures', () => {
    const entries: LogEntry[] = [
      makeEntry('auth failed for node'),
      makeEntry('decrypt attempt failed (wrong key)'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    const authCategory = result.categories.find((c) => c.id === 'auth-decrypt');
    expect(authCategory).toBeDefined();
    expect(authCategory?.count).toBe(2);
  });

  it('filters protocol-specific SDK patterns for meshtastic (warn/error only)', () => {
    const entries: LogEntry[] = [
      makeEntry('[iMeshDevice] error: connection lost', 'error'),
      makeEntry('[useMeshcoreRuntime] error: something failed', 'warn'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    const meshtasticCategory = result.categories.find((c) => c.id === 'sdk-meshtastic');
    expect(meshtasticCategory).toBeDefined();
    expect(meshtasticCategory?.count).toBe(1);
    const meshcoreCategory = result.categories.find((c) => c.id === 'sdk-meshcore');
    expect(meshcoreCategory).toBeUndefined();
  });

  it('does not flag SDK debug noise for meshtastic', () => {
    const entries: LogEntry[] = [
      makeEntry('[iMeshDevice] debug: heartbeat ok', 'debug'),
      makeEntry('[TransportSidecarGatt] packet received', 'log'),
      makeEntry('[GATT:meshtastic] connect_timeout: nope', 'log'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    expect(result.categories.find((c) => c.id === 'sdk-meshtastic')).toBeUndefined();
  });

  it('filters protocol-specific SDK patterns for meshcore (warn/error only)', () => {
    const entries: LogEntry[] = [
      makeEntry('[useMeshcoreRuntime] error: connection lost', 'error'),
      makeEntry('[iMeshDevice] error: something failed', 'warn'),
    ];
    const result = analyzeLogs(entries, 'meshcore');
    const meshcoreCategory = result.categories.find((c) => c.id === 'sdk-meshcore');
    expect(meshcoreCategory).toBeDefined();
    expect(meshcoreCategory?.count).toBe(1);
    const meshtasticCategory = result.categories.find((c) => c.id === 'sdk-meshtastic');
    expect(meshtasticCategory).toBeUndefined();
  });

  it('does not flag MeshCore SDK debug lines', () => {
    const entries: LogEntry[] = [
      makeEntry('[useMeshcoreRuntime] event 128: advert from ABCD', 'debug'),
      makeEntry('[BLE:meshcore] connect idempotent skip — already connected', 'log'),
    ];
    const result = analyzeLogs(entries, 'meshcore');
    expect(result.categories.find((c) => c.id === 'sdk-meshcore')).toBeUndefined();
  });

  it('does not classify [GATT:meshcore] under sdk-meshtastic', () => {
    const entries: LogEntry[] = [makeEntry('[GATT:meshcore] connect_timeout: nope', 'error')];
    const result = analyzeLogs(entries, 'meshtastic');
    expect(result.categories.find((c) => c.id === 'sdk-meshtastic')).toBeUndefined();
  });

  it('classifies [GATT:meshcore] under sdk-meshcore', () => {
    const entries: LogEntry[] = [makeEntry('[GATT:meshcore] connect_timeout: nope', 'error')];
    const result = analyzeLogs(entries, 'meshcore');
    const sdk = result.categories.find((c) => c.id === 'sdk-meshcore');
    expect(sdk).toBeDefined();
    expect(sdk?.count).toBe(1);
  });

  it('sorts categories by severity then count', () => {
    const entries: LogEntry[] = [
      makeEntry('MQTT Network error', 'warn'),
      makeEntry('MQTT Network error', 'warn'),
      makeEntry('auth failed', 'error'),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    expect(result.categories[0].id).toBe('auth-decrypt');
    expect(result.categories[0].severity).toBe('error');
    expect(result.categories[1].id).toBe('mqtt');
    expect(result.categories[1].severity).toBe('warning');
  });

  it('calculates time range correctly', () => {
    const now = Date.now();
    const entries: LogEntry[] = [
      makeEntry('msg1', 'log', 'main', now - 10000),
      makeEntry('msg2', 'log', 'main', now),
      makeEntry('msg3', 'log', 'main', now - 5000),
    ];
    const result = analyzeLogs(entries, 'meshtastic');
    expect(result.oldestTs).toBe(now - 10000);
    expect(result.newestTs).toBe(now);
  });

  it('flags auth-decrypt category for auth failed lines', () => {
    const entries: LogEntry[] = [makeEntry('auth failed')];
    const result = analyzeLogs(entries, 'meshtastic');
    expect(result.categories[0].id).toBe('auth-decrypt');
  });

  it('truncates lastMessage for long lines', () => {
    const longBle = `BLE failure ${'y'.repeat(200)}`;
    const result = analyzeLogs([makeEntry(longBle, 'error')], 'meshtastic');
    const bleCat = result.categories.find((c) => c.id === 'ble-connection');
    expect(bleCat).toBeDefined();
    expect(bleCat!.lastMessage.length).toBeLessThanOrEqual(100);
    expect(bleCat!.lastMessage.endsWith('…')).toBe(true);
  });
});

describe('dedupeRecommendations', () => {
  it('merges identical recommendationGroup and escalates severity', () => {
    const cats: CategoryFinding[] = [
      {
        id: 'a',
        recommendationGroup: '__test_merged',
        count: 1,
        severity: 'warning',
        lastTs: 1,
        lastMessage: '',
        entries: [],
      },
      {
        id: 'b',
        recommendationGroup: '__test_merged',
        count: 2,
        severity: 'error',
        lastTs: 2,
        lastMessage: '',
        entries: [],
      },
    ];
    const d = dedupeRecommendations(cats);
    expect(d).toHaveLength(1);
    expect(d[0].severity).toBe('error');
    expect(d[0].categoryIds).toEqual(['a', 'b']);
  });

  it('keeps separate rows for distinct recommendation groups', () => {
    const cats: CategoryFinding[] = [
      {
        id: 'a',
        recommendationGroup: 'a',
        count: 1,
        severity: 'error',
        lastTs: 1,
        lastMessage: '',
        entries: [],
      },
      {
        id: 'b',
        recommendationGroup: 'b',
        count: 1,
        severity: 'warning',
        lastTs: 2,
        lastMessage: '',
        entries: [],
      },
    ];
    const d = dedupeRecommendations(cats);
    expect(d).toHaveLength(2);
  });
});

describe('caught-serious-error and path-containment', () => {
  it('matches caught serious error lines', () => {
    const entries: LogEntry[] = [makeEntry('[main] Caught serious error (unit): boom', 'error')];
    const result = analyzeLogs(entries, 'meshtastic');
    expect(result.categories.some((c) => c.id === 'caught-serious-error')).toBe(true);
  });

  it('matches path containment warnings', () => {
    const entries: LogEntry[] = [makeEntry('PATH_ESCAPES_ROOT: bad segment', 'warn')];
    const result = analyzeLogs(entries, 'meshtastic');
    expect(result.categories.some((c) => c.id === 'path-containment')).toBe(true);
  });
});

describe('formatTimeRange', () => {
  it('formats same-day range', () => {
    const now = Date.now();
    const oneHourAgo = now - 3600000;
    const result = formatTimeRange(oneHourAgo, now);
    expect(result).toContain('–');
  });

  it('formats different-day range with start and end segments', () => {
    const now = Date.now();
    const twoDaysAgo = now - 2 * 86400000;
    const result = formatTimeRange(twoDaysAgo, now);
    const parts = result.split('–');
    expect(parts.length).toBeGreaterThanOrEqual(2);
    expect(parts[0].trim().length).toBeGreaterThan(0);
    expect(parts[parts.length - 1].trim().length).toBeGreaterThan(0);
    expect(result).toMatch(/\d{4}-\d{2}-\d{2}/);
  });
});
