import type { MeshDevice } from '@meshtastic/core';
import { readFileSync } from 'fs';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setMeshtasticConfigSlice, useDeviceStore } from '../../stores/deviceStore';
import { MESHTASTIC_BLE_CONFIGURE_TIMEOUT_MS } from '../timeConstants';
import type { ConnectionType, DeviceState } from '../types';
import {
  resetMeshtasticConfigurePhaseForTests,
  touchMeshtasticConfigureProgress,
} from './meshtasticConfigurePhase';
import { MESHTASTIC_REGION_PRESETS_SLICE_KEY } from './meshtasticRegionPresets';
import { attachMeshtasticRuntimeWireEffects } from './meshtasticRuntimeWireEffects';

/** DeviceConfiguring — see Types.DeviceStatusEnum */
const DEVICE_CONFIGURING = 6;
/** DeviceConfigured — see Types.DeviceStatusEnum */
const DEVICE_CONFIGURED = 7;

function makeDeps(opts?: { isBleReconnectAttemptActive?: () => boolean }) {
  const touchLastData = vi.fn();
  const schedulePostCommitRebootRecovery = vi.fn();
  const clearPostCommitRebootRecovery = vi.fn();
  const setState = vi.fn();
  const stopWatchdog = vi.fn();
  const stopGpsInterval = vi.fn();
  const cleanupSubscriptions = vi.fn();
  const startWatchdog = vi.fn();
  const startGpsInterval = vi.fn();
  const refreshOurPosition = vi.fn().mockResolvedValue(null);

  const deviceConfiguredRef = { current: true };
  const isConfiguringRef = { current: false };
  const deviceRef = { current: null as MeshDevice | null };
  const connectionParamsRef = {
    current: { type: 'ble' as ConnectionType, blePeripheralId: 'p1' },
  };
  const configureTimeoutRef = { current: null as ReturnType<typeof setTimeout> | null };
  const clearConfigureTimeout = vi.fn(() => {
    if (configureTimeoutRef.current != null) {
      clearTimeout(configureTimeoutRef.current);
      configureTimeoutRef.current = null;
    }
  });
  const meshtasticIngestSessionRef = {
    current: {
      setConfiguring: vi.fn(),
      detach: vi.fn(),
      markPacketSeen: vi.fn(),
      isDuplicatePacket: vi.fn(),
    },
  };

  const noopRef = { current: null };
  const noopSet = vi.fn();
  const noopMapRef = { current: new Map() };

  const deps = {
    channelConfigsRef: { current: [] },
    configureTargetNodeNumRef: noopRef,
    configureTargetPersistRestoredRef: { current: false },
    configureTimeoutRef,
    connectionParamsRef,
    deviceConfiguredRef,
    deviceGpsModeRef: { current: 0 },
    deviceRef,
    handleConnectionLostRef: { current: vi.fn() },
    schedulePostCommitRebootRecoveryRef: { current: schedulePostCommitRebootRecovery },
    clearPostCommitRebootRecoveryRef: { current: clearPostCommitRebootRecovery },
    isConfiguringRef,
    lastDataReceivedRef: { current: Date.now() },
    lastNodeInfoRequestAtRef: { current: new Map() },
    lastRfDisconnectAtRef: { current: null },
    lastRfSelfNodeIdRef: { current: 0 },
    lastSfHeartbeatChannelRef: { current: 0 },
    lastSfHeartbeatPeriodRef: { current: 0 },
    lastSfHeartbeatServerRef: { current: null },
    localLoraConfigTimerRef: { current: undefined },
    meshtasticIdentityIdRef: { current: 'id-1' as string | null },
    meshtasticIngestSessionRef,
    meshtasticIngressDetachRef: { current: null },
    mqttStatusRef: { current: 'disconnected' as const },
    myNodeNumRef: { current: 0 },
    ackMeshPacketIdByTempIdRef: { current: new Map() },
    pendingTracePacketIdToTargetRef: noopMapRef,
    pendingTraceRequestsRef: noopMapRef,
    refreshOurPositionRef: { current: refreshOurPosition },
    remoteAdminClientRef: { current: null },
    remoteAdminStatusRef: { current: 'idle' as const },
    requestStoreForwardHistoryRef: { current: vi.fn() },
    rfHeardNodeIds: { current: new Set<number>() },
    sfHistoryRequestedServersRef: { current: new Set<number>() },
    skipLocalLoraConfigRef: { current: false },
    loraConfigRef: { current: null },
    unsubscribesRef: { current: [] as (() => void)[] },
    virtualNodeIdRef: { current: 1 },
    touchLastData,
    applyOwnNodeBatteryFromDeviceMetrics: vi.fn(),
    getNodeName: vi.fn(),
    updateNodes: vi.fn(),
    startWatchdog,
    stopWatchdog,
    cleanupSubscriptions,
    startGpsInterval,
    stopGpsInterval,
    isDuplicate: vi.fn().mockReturnValue(false),
    ensureNodeExists: vi.fn(),
    clearConfigureTimeout,
    isBleReconnectAttemptActive: opts?.isBleReconnectAttemptActive ?? (() => false),
    applyMeshtasticForeignLoraFromLog: vi.fn(),
    emptyNode: vi.fn(),
    setMeshtasticIdentityId: noopSet,
    setState,
    setQueueStatus: noopSet,
    setDeviceLogs: noopSet,
    setTraceRouteResults: noopSet,
    setNeighborInfo: noopSet,
    setWaypoints: noopSet,
    setModuleConfigs: noopSet,
    setSecurityConfig: noopSet,
    setLoraConfig: noopSet,
    setConfigureTargetNodeNumState: noopSet,
    setRemoteConfigSnapshot: noopSet,
    setRemoteAdminStatus: noopSet,
    setRemoteAdminError: noopSet,
    setTelemetry: noopSet,
    setSignalTelemetry: noopSet,
    setEnvironmentTelemetry: noopSet,
    setDeviceOwner: noopSet,
    setDeviceGpsMode: noopSet,
    setDeviceFixedPosition: noopSet,
    setTelemetryDeviceUpdateInterval: noopSet,
    setRawPackets: noopSet,
    setRemoteHardwareMessages: noopSet,
    setAudioMessages: noopSet,
    setDetectionSensorEvents: noopSet,
    setPingResponses: noopSet,
    setIpTunnelMessages: noopSet,
    setPaxCounterData: noopSet,
    setMeshBeacons: noopSet,
    setNodeStatuses: noopSet,
    setSerialMessages: noopSet,
    setStoreForwardMessages: noopSet,
    setRangeTestPackets: noopSet,
    setZpsMessages: noopSet,
    setSimulatorPackets: noopSet,
    setAtakMessages: noopSet,
    setMapReports: noopSet,
    setPrivateMessages: noopSet,
    mqttClientProxyBridgeRef: { current: null },
  };

  return {
    deps,
    configureTimeoutRef,
    touchLastData,
    schedulePostCommitRebootRecovery,
    clearPostCommitRebootRecovery,
    deviceConfiguredRef,
    isConfiguringRef,
    setState,
  };
}

function attachWithStatusSubscribers(
  deps: ReturnType<typeof makeDeps>['deps'],
  type: ConnectionType = 'ble',
): Set<(status: number) => void> {
  const statusSubscribers = new Set<(status: number) => void>();
  const noopSub = { subscribe: () => () => {} };
  const device = {
    events: new Proxy({} as MeshDevice['events'], {
      get: (_target, prop) => {
        if (prop === 'onDeviceStatus') {
          return {
            subscribe: (cb: (status: number) => void) => {
              statusSubscribers.add(cb);
              return () => statusSubscribers.delete(cb);
            },
          };
        }
        return noopSub;
      },
    }),
    setHeartbeatInterval: vi.fn(),
    heartbeat: vi.fn().mockResolvedValue(undefined),
  } as unknown as MeshDevice;
  attachMeshtasticRuntimeWireEffects(device, type, { driverIdentityId: 'id-1' }, deps);
  return statusSubscribers;
}

function attachBleWithStatusSubscribers(
  deps: ReturnType<typeof makeDeps>['deps'],
): Set<(status: number) => void> {
  return attachWithStatusSubscribers(deps, 'ble');
}

describe('meshtasticRuntimeWireEffects DeviceRestarting', () => {
  it('skips touchLastData and schedules post-reboot recovery on status 1', () => {
    const {
      deps,
      touchLastData,
      schedulePostCommitRebootRecovery,
      deviceConfiguredRef,
      isConfiguringRef,
      setState,
    } = makeDeps();

    const statusSubscribers = new Set<(status: number) => void>();
    const noopSub = { subscribe: () => () => {} };
    const device = {
      events: new Proxy({} as MeshDevice['events'], {
        get: (_target, prop) => {
          if (prop === 'onDeviceStatus') {
            return {
              subscribe: (cb: (status: number) => void) => {
                statusSubscribers.add(cb);
                return () => statusSubscribers.delete(cb);
              },
            };
          }
          return noopSub;
        },
      }),
      setHeartbeatInterval: vi.fn(),
    } as unknown as MeshDevice;

    attachMeshtasticRuntimeWireEffects(device, 'ble', { driverIdentityId: 'id-1' }, deps);

    for (const cb of statusSubscribers) cb(1);

    expect(touchLastData).not.toHaveBeenCalled();
    expect(deviceConfiguredRef.current).toBe(false);
    expect(isConfiguringRef.current).toBe(true);
    expect(schedulePostCommitRebootRecovery).toHaveBeenCalledWith('DeviceRestarting');
    expect(setState).toHaveBeenCalledWith(expect.any(Function));
    const updater = setState.mock.calls[0][0] as (s: DeviceState) => DeviceState;
    expect(updater({ status: 'configured', myNodeNum: 1, connectionType: 'ble' }).status).toBe(
      'connecting',
    );
  });

  it('clears post-reboot recovery on DeviceConfigured (status 7)', () => {
    const { deps, clearPostCommitRebootRecovery } = makeDeps();

    const statusSubscribers = new Set<(status: number) => void>();
    const noopSub = { subscribe: () => () => {} };
    const device = {
      events: new Proxy({} as MeshDevice['events'], {
        get: (_target, prop) => {
          if (prop === 'onDeviceStatus') {
            return {
              subscribe: (cb: (status: number) => void) => {
                statusSubscribers.add(cb);
                return () => statusSubscribers.delete(cb);
              },
            };
          }
          return noopSub;
        },
      }),
      setHeartbeatInterval: vi.fn(),
    } as unknown as MeshDevice;

    attachMeshtasticRuntimeWireEffects(device, 'ble', { driverIdentityId: 'id-1' }, deps);

    for (const cb of statusSubscribers) cb(7);

    expect(clearPostCommitRebootRecovery).toHaveBeenCalled();
  });
});

describe('meshtasticRuntimeWireEffects BLE configure timeout arming', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetMeshtasticConfigurePhaseForTests();
  });
  afterEach(() => {
    vi.useRealTimers();
    resetMeshtasticConfigurePhaseForTests();
  });

  it('arms stall timeout on DeviceConfiguring when reconnect is inactive', () => {
    const { deps, configureTimeoutRef } = makeDeps({
      isBleReconnectAttemptActive: () => false,
    });
    const statusSubscribers = attachBleWithStatusSubscribers(deps);

    for (const cb of statusSubscribers) cb(DEVICE_CONFIGURING);

    expect(configureTimeoutRef.current).not.toBeNull();
  });

  it('does not arm timeout on DeviceConfiguring when reconnect owns the attempt', () => {
    const { deps, configureTimeoutRef } = makeDeps({
      isBleReconnectAttemptActive: () => true,
    });
    const statusSubscribers = attachBleWithStatusSubscribers(deps);

    for (const cb of statusSubscribers) cb(DEVICE_CONFIGURING);

    expect(configureTimeoutRef.current).toBeNull();
  });

  it('fires handleConnectionLost after BLE configure stall timeout when armed', () => {
    const { deps, configureTimeoutRef } = makeDeps({
      isBleReconnectAttemptActive: () => false,
    });
    const onLost = vi.mocked(deps.handleConnectionLostRef.current);
    const statusSubscribers = attachBleWithStatusSubscribers(deps);

    for (const cb of statusSubscribers) cb(DEVICE_CONFIGURING);
    expect(configureTimeoutRef.current).not.toBeNull();

    vi.advanceTimersByTime(MESHTASTIC_BLE_CONFIGURE_TIMEOUT_MS);

    expect(onLost).toHaveBeenCalledTimes(1);
    expect(configureTimeoutRef.current).toBeNull();
  });

  it('resets stall timer when configure progress arrives mid-stream', () => {
    const { deps, configureTimeoutRef } = makeDeps({
      isBleReconnectAttemptActive: () => false,
    });
    const onLost = vi.mocked(deps.handleConnectionLostRef.current);
    const statusSubscribers = attachBleWithStatusSubscribers(deps);

    for (const cb of statusSubscribers) cb(DEVICE_CONFIGURING);
    vi.advanceTimersByTime(MESHTASTIC_BLE_CONFIGURE_TIMEOUT_MS - 5_000);
    touchMeshtasticConfigureProgress();
    vi.advanceTimersByTime(MESHTASTIC_BLE_CONFIGURE_TIMEOUT_MS - 5_000);
    expect(onLost).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_000);
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(configureTimeoutRef.current).toBeNull();
  });

  it('resets stall timer after DeviceConfigured when configure runs again', () => {
    const { deps, configureTimeoutRef } = makeDeps({
      isBleReconnectAttemptActive: () => false,
    });
    const onLost = vi.mocked(deps.handleConnectionLostRef.current);
    const statusSubscribers = attachBleWithStatusSubscribers(deps);

    for (const cb of statusSubscribers) cb(DEVICE_CONFIGURING);
    for (const cb of statusSubscribers) cb(DEVICE_CONFIGURED);
    for (const cb of statusSubscribers) cb(DEVICE_CONFIGURING);

    vi.advanceTimersByTime(MESHTASTIC_BLE_CONFIGURE_TIMEOUT_MS - 5_000);
    touchMeshtasticConfigureProgress();
    vi.advanceTimersByTime(MESHTASTIC_BLE_CONFIGURE_TIMEOUT_MS - 5_000);
    expect(onLost).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_000);
    expect(onLost).toHaveBeenCalledTimes(1);
    expect(configureTimeoutRef.current).toBeNull();
  });
});

describe('meshtasticRuntimeWireEffects serial configure timeout arming', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetMeshtasticConfigurePhaseForTests();
  });
  afterEach(() => {
    vi.useRealTimers();
    resetMeshtasticConfigurePhaseForTests();
  });

  it('arms stall timeout on DeviceConfiguring for serial when reconnect is inactive', () => {
    const { deps, configureTimeoutRef } = makeDeps({
      isBleReconnectAttemptActive: () => false,
    });
    const statusSubscribers = attachWithStatusSubscribers(deps, 'serial');

    for (const cb of statusSubscribers) cb(DEVICE_CONFIGURING);

    expect(configureTimeoutRef.current).not.toBeNull();
  });

  it('fires handleConnectionLost after serial configure stall timeout', () => {
    const { deps, configureTimeoutRef } = makeDeps({
      isBleReconnectAttemptActive: () => false,
    });
    const onLost = vi.mocked(deps.handleConnectionLostRef.current);
    const statusSubscribers = attachWithStatusSubscribers(deps, 'serial');

    for (const cb of statusSubscribers) cb(DEVICE_CONFIGURING);
    expect(configureTimeoutRef.current).not.toBeNull();

    vi.advanceTimersByTime(MESHTASTIC_BLE_CONFIGURE_TIMEOUT_MS);

    expect(onLost).toHaveBeenCalledTimes(1);
    expect(configureTimeoutRef.current).toBeNull();
  });

  it('does not arm serial stall when reconnect owns the attempt', () => {
    const { deps, configureTimeoutRef } = makeDeps({
      isBleReconnectAttemptActive: () => true,
    });
    const statusSubscribers = attachWithStatusSubscribers(deps, 'serial');

    for (const cb of statusSubscribers) cb(DEVICE_CONFIGURING);

    expect(configureTimeoutRef.current).toBeNull();
  });
});

/** DeviceDisconnected — see Types.DeviceStatusEnum */
const DEVICE_DISCONNECTED = 2;

describe('meshtasticRuntimeWireEffects DeviceDisconnected cancels deferred getMetadata', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not call getMetadata when disconnect arrives before defer expires', async () => {
    const { deps } = makeDeps();
    deps.myNodeNumRef.current = 0x1234;
    const getMetadata = vi.fn().mockResolvedValue(undefined);
    const statusSubscribers = new Set<(status: number) => void>();
    const noopSub = { subscribe: () => () => {} };
    const device = {
      events: new Proxy({} as MeshDevice['events'], {
        get: (_target, prop) => {
          if (prop === 'onDeviceStatus') {
            return {
              subscribe: (cb: (status: number) => void) => {
                statusSubscribers.add(cb);
                return () => statusSubscribers.delete(cb);
              },
            };
          }
          return noopSub;
        },
      }),
      setHeartbeatInterval: vi.fn(),
      heartbeat: vi.fn().mockResolvedValue(undefined),
      getMetadata,
      getConfig: vi.fn().mockResolvedValue(undefined),
    } as unknown as MeshDevice;

    attachMeshtasticRuntimeWireEffects(device, 'ble', { driverIdentityId: 'id-1' }, deps);

    for (const cb of statusSubscribers) cb(DEVICE_CONFIGURED);
    expect(getMetadata).not.toHaveBeenCalled();

    for (const cb of statusSubscribers) cb(DEVICE_DISCONNECTED);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getMetadata).not.toHaveBeenCalled();
  });
});

describe('meshtasticRuntimeWireEffects region presets lifecycle', () => {
  beforeEach(() => {
    useDeviceStore.setState({ devices: {} });
  });

  it('stores regionPresets in the identity slice and clears it on DeviceDisconnected', () => {
    const { deps } = makeDeps();
    // Production cleanupSubscriptions nulls the shared identity ref while cleaning up.
    deps.cleanupSubscriptions.mockImplementation(() => {
      deps.meshtasticIdentityIdRef.current = null;
    });
    const subscribers = new Map<string, Set<(value: unknown) => void>>();
    const device = {
      events: new Proxy({} as MeshDevice['events'], {
        get: (_target, prop) => ({
          subscribe: (cb: (value: unknown) => void) => {
            const set = subscribers.get(String(prop)) ?? new Set();
            set.add(cb);
            subscribers.set(String(prop), set);
            return () => set.delete(cb);
          },
        }),
      }),
      setHeartbeatInterval: vi.fn(),
      heartbeat: vi.fn().mockResolvedValue(undefined),
    } as unknown as MeshDevice;
    const emit = (event: string, value: unknown) => {
      for (const cb of subscribers.get(event) ?? []) cb(value);
    };
    const regionSlice = () =>
      useDeviceStore.getState().devices['id-1'].meshtasticConfigSlices[
        MESHTASTIC_REGION_PRESETS_SLICE_KEY
      ];

    attachMeshtasticRuntimeWireEffects(device, 'ble', { driverIdentityId: 'id-1' }, deps);
    const map = { groups: [], regionGroups: [] };
    emit('onFromRadio', { payloadVariant: { case: 'regionPresets', value: map } });
    expect(regionSlice()).toBe(map);
    setMeshtasticConfigSlice('id-1', 'lora', { region: 1, modemPreset: 0, usePreset: true });

    emit('onDeviceStatus', DEVICE_DISCONNECTED);
    expect(regionSlice()).toBeUndefined();
    expect(useDeviceStore.getState().devices['id-1'].meshtasticConfigSlices.lora).toBeUndefined();
  });
});

describe('meshtasticRuntimeWireEffects onMyNodeInfo', () => {
  it('does not clear reconnect progress before the RF reconnect runner succeeds', () => {
    const source = readFileSync(join(__dirname, 'meshtasticRuntimeWireEffects.ts'), 'utf-8');
    const start = source.indexOf('device.events.onMyNodeInfo.subscribe');
    expect(start).toBeGreaterThan(-1);
    const afterHandler = source.indexOf('unsubscribesRef.current.push(unsub2)', start);
    expect(afterHandler).toBeGreaterThan(start);
    const body = source.slice(start, afterHandler);
    expect(body).toContain(
      "setConnection(identityId, { myNodeNum: info.myNodeNum, status: 'configured' })",
    );
    expect(body).not.toContain("setReconnectProgress('meshtastic', null)");
  });
});
