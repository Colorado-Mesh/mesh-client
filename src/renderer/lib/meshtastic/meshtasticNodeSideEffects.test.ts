// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { meshtasticNodeNumFromPublicKeyHex } from '@/shared/meshtasticNodeNumFromPublicKey';

import { setConnection } from '../../stores/connectionStore';
import { useDiagnosticsStore } from '../../stores/diagnosticsStore';
import {
  selectEnvironmentSeries,
  useEnvironmentTelemetryStore,
} from '../../stores/environmentTelemetryStore';
import { addIdentity, useIdentityStore } from '../../stores/identityStore';
import { upsertNodeRecord, useNodeStore } from '../../stores/nodeStore';
import {
  resetConnectedMeshcoreBleMacForTests,
  setConnectedMeshcoreBleMac,
} from '../connectedMeshcoreBleMac';
import { packetRouter } from '../drivers/PacketRouter';
import { getIdentityNode } from '../identityStoreReads';
import { flushNodeWrites, resetCoalescedNodeWritesForTests } from '../ingest/coalescedNodeWrites';
import { saveLastConnection } from '../lastConnectionStorage';
import { getNodeStatus } from '../nodeStatus';
import { meshtasticProtocol } from '../protocols/MeshtasticProtocol';
import { SERIAL_PORT_NODE_NAMES_KEY } from '../serialPortNodeNames';
import { LAST_SERIAL_PORT_KEY } from '../serialPortSignature';
import { MESH_PROTOCOL_STORAGE_KEY } from '../storedMeshProtocol';
import { meshNodeToNodeRecord } from '../storeRecordAdapters';
import { MS_PER_DAY } from '../timeConstants';
import type { MeshNode } from '../types';
import {
  resetMeshtasticConfigurePhaseForTests,
  setMeshtasticConfigurePhase,
} from './meshtasticConfigurePhase';
import { resetMeshtasticRenumberIndexForTests } from './meshtasticNodeRenumber';
import {
  attachMeshtasticNodeSideEffects,
  type MeshtasticNodeSideEffectsDeps,
} from './meshtasticNodeSideEffects';

const IDENTITY = 'id-node-se';
const MY_NODE = 1;
const PEER = 42;
/** Nathan Blue MAC suffix — MeshCore BLE ghost nodeNum. */
const GHOST_NODE = 0xe3da2e2f;
const MESHCORE_BLE_MAC = 'cc:2e:e3:da:2e:2f';

function emptyNode(nodeId: number): MeshNode {
  return {
    node_id: nodeId,
    long_name: '',
    short_name: '',
    hw_model: '',
    battery: 0,
    snr: 0,
    rssi: 0,
    last_heard: 0,
    latitude: null,
    longitude: null,
    source: 'rf',
    heard_via_mqtt_only: false,
  };
}

function makeDeps(overrides: Partial<MeshtasticNodeSideEffectsDeps> = {}) {
  const deps: MeshtasticNodeSideEffectsDeps = {
    connectionType: 'ble',
    getMyNodeNum: () => MY_NODE,
    getIsConfiguring: () => false,
    getBluetoothDeviceId: () => 'ble-1',
    touchLastData: vi.fn(),
    emptyNode,
    ensureNodeExists: vi.fn(),
    maybeRequestNodeInfoForNode: vi.fn(),
    applyOwnNodeBatteryFromDeviceMetrics: vi.fn(),
    rfHeardNodeIds: { current: new Set<number>() },
    setDeviceOwner: vi.fn(),
    setTelemetry: vi.fn(),
    setEnvironmentTelemetry: vi.fn(),
    ...overrides,
  };
  return { deps };
}

describe('attachMeshtasticNodeSideEffects', () => {
  beforeEach(() => {
    resetCoalescedNodeWritesForTests();
    useNodeStore.setState({ nodes: {} });
    useEnvironmentTelemetryStore.setState({ history: new Map() });
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    addIdentity({
      id: IDENTITY,
      protocol: meshtasticProtocol,
      signature: 'sig-node-se',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    localStorage.setItem(MESH_PROTOCOL_STORAGE_KEY, 'meshtastic');
    resetConnectedMeshcoreBleMacForTests();
    window.electronAPI = {
      db: {
        saveNode: vi.fn().mockResolvedValue(undefined),
        saveNodes: vi.fn().mockResolvedValue({ saved: 0, dropped: 0 }),
      },
    } as unknown as typeof window.electronAPI;
  });

  afterEach(async () => {
    await flushNodeWrites();
    resetCoalescedNodeWritesForTests();
    vi.restoreAllMocks();
    localStorage.clear();
    resetConnectedMeshcoreBleMacForTests();
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
  });

  it('applies UserPacket node_info into the hook map and marks RF-heard', async () => {
    const { deps } = makeDeps();
    const detach = attachMeshtasticNodeSideEffects(IDENTITY, deps);
    packetRouter.dispatch(
      {
        type: 'node_info',
        payload: {
          nodeId: PEER,
          longName: 'Peer Node',
          shortName: 'PEER',
          hwModel: 'TBEAM',
          fromUserPacket: true,
          lastHeardAt: Date.now(),
        },
      },
      IDENTITY,
    );
    expect(deps.touchLastData).toHaveBeenCalled();
    expect(deps.rfHeardNodeIds.current.has(PEER)).toBe(true);
    expect(getIdentityNode(IDENTITY, PEER)?.long_name).toBe('Peer Node');
    expect(getIdentityNode(IDENTITY, PEER)?.short_name).toBe('PEER');
    await flushNodeWrites();
    expect(window.electronAPI.db.saveNodes).toHaveBeenCalled();
    detach();
  });

  it('caches the name of a USB radio for its own port, not for the one of another protocol', () => {
    saveLastConnection('meshtastic', { type: 'serial', serialPortId: 'own-port' });
    localStorage.setItem(LAST_SERIAL_PORT_KEY, 'port-of-another-protocol');
    const { deps } = makeDeps({ connectionType: 'serial' });
    const detach = attachMeshtasticNodeSideEffects(IDENTITY, deps);
    packetRouter.dispatch(
      {
        type: 'node_info',
        payload: {
          nodeId: MY_NODE,
          longName: 'Own Node',
          shortName: 'OWN',
          hwModel: 'TBEAM',
          fromUserPacket: false,
          lastHeardAt: Date.now(),
        },
      },
      IDENTITY,
    );
    expect(JSON.parse(localStorage.getItem(SERIAL_PORT_NODE_NAMES_KEY) ?? '{}')).toEqual({
      'own-port': 'OWN',
    });
    detach();
  });

  it('patches valid position and requests NodeInfo for the sender', () => {
    const { deps } = makeDeps();
    const detach = attachMeshtasticNodeSideEffects(IDENTITY, deps);
    packetRouter.dispatch(
      {
        type: 'position',
        payload: {
          nodeId: PEER,
          latitude: 39.7392,
          longitude: -104.9903,
          altitude: 1600,
          timestamp: Date.now(),
        },
      },
      IDENTITY,
    );
    expect(getIdentityNode(IDENTITY, PEER)?.latitude).toBeCloseTo(39.7392);
    expect(getIdentityNode(IDENTITY, PEER)?.longitude).toBeCloseTo(-104.9903);
    expect(deps.maybeRequestNodeInfoForNode).toHaveBeenCalledWith(PEER);
    detach();
  });

  it('notifies onSelfRadioPosition for a live self Position (local use without share)', () => {
    const onSelfRadioPosition = vi.fn();
    const { deps } = makeDeps({ onSelfRadioPosition });
    const detach = attachMeshtasticNodeSideEffects(IDENTITY, deps);
    packetRouter.dispatch(
      {
        type: 'position',
        payload: {
          nodeId: MY_NODE,
          latitude: 41.59375,
          longitude: -73.02428,
          timestamp: Date.now(),
        },
      },
      IDENTITY,
    );
    expect(onSelfRadioPosition).toHaveBeenCalledOnce();
    expect(getIdentityNode(IDENTITY, MY_NODE)?.latitude).toBeCloseTo(41.59375);
    detach();
  });

  it('skips onSelfRadioPosition during NodeDB configure replay', () => {
    const onSelfRadioPosition = vi.fn();
    const { deps } = makeDeps({
      onSelfRadioPosition,
      getIsConfiguring: () => true,
    });
    const detach = attachMeshtasticNodeSideEffects(IDENTITY, deps);
    packetRouter.dispatch(
      {
        type: 'position',
        payload: {
          nodeId: MY_NODE,
          latitude: 41.59375,
          longitude: -73.02428,
          timestamp: Date.now(),
        },
      },
      IDENTITY,
    );
    expect(onSelfRadioPosition).not.toHaveBeenCalled();
    detach();
  });

  it('charts deviceMetrics telemetry and updates battery on an existing node', () => {
    const { deps } = makeDeps();
    const detach = attachMeshtasticNodeSideEffects(IDENTITY, deps);
    packetRouter.dispatch(
      {
        type: 'telemetry',
        payload: {
          nodeId: PEER,
          timestamp: Date.now(),
          batteryLevel: 77,
          voltage: 4.05,
          variantCase: 'deviceMetrics',
        },
      },
      IDENTITY,
    );
    expect(deps.setTelemetry).toHaveBeenCalled();
    expect(getIdentityNode(IDENTITY, PEER)?.battery).toBe(77);
    expect(deps.maybeRequestNodeInfoForNode).toHaveBeenCalledWith(PEER);
    detach();
  });

  it('ignores non-self localStats telemetry without charting an empty point', () => {
    const { deps } = makeDeps();
    const detach = attachMeshtasticNodeSideEffects(IDENTITY, deps);
    packetRouter.dispatch(
      {
        type: 'telemetry',
        payload: {
          nodeId: PEER,
          timestamp: Date.now(),
          variantCase: 'localStats',
          channelUtilization: 12,
        },
      },
      IDENTITY,
    );
    expect(deps.setTelemetry).not.toHaveBeenCalled();
    detach();
  });

  it('patches self-node noise_floor from localStats telemetry', async () => {
    upsertNodeRecord(IDENTITY, meshNodeToNodeRecord(emptyNode(MY_NODE)));
    const { deps } = makeDeps();
    const detach = attachMeshtasticNodeSideEffects(IDENTITY, deps);
    const observedAt = 1_700_000_000_123;
    packetRouter.dispatch(
      {
        type: 'telemetry',
        payload: {
          nodeId: MY_NODE,
          timestamp: observedAt,
          variantCase: 'localStats',
          channelUtilization: 12,
          airUtilTx: 3,
          numPacketsRx: 20,
          numPacketsTx: 5,
          noiseFloor: -109,
        },
      },
      IDENTITY,
    );
    await flushNodeWrites();
    expect(getIdentityNode(IDENTITY, MY_NODE)).toEqual(
      expect.objectContaining({
        noise_floor: -109,
        noise_floor_observed_at: observedAt,
        channel_utilization: 12,
        air_util_tx: 3,
        num_packets_rx: 20,
        num_packets_tx: 5,
      }),
    );
    detach();
  });

  it('preserves self noise_floor across a later deviceMetrics report', async () => {
    upsertNodeRecord(IDENTITY, meshNodeToNodeRecord(emptyNode(MY_NODE)));
    const { deps } = makeDeps();
    const detach = attachMeshtasticNodeSideEffects(IDENTITY, deps);
    const observedAt = 1_700_000_000_456;
    packetRouter.dispatch(
      {
        type: 'telemetry',
        payload: {
          nodeId: MY_NODE,
          timestamp: observedAt,
          variantCase: 'localStats',
          noiseFloor: -106,
          channelUtilization: 8,
          numPacketsRx: 10,
        },
      },
      IDENTITY,
    );
    await flushNodeWrites();
    packetRouter.dispatch(
      {
        type: 'telemetry',
        payload: {
          nodeId: MY_NODE,
          timestamp: observedAt + 5_000,
          variantCase: 'deviceMetrics',
          batteryLevel: 101,
          channelUtilization: 9,
        },
      },
      IDENTITY,
    );
    await flushNodeWrites();
    expect(getIdentityNode(IDENTITY, MY_NODE)).toEqual(
      expect.objectContaining({
        noise_floor: -106,
        noise_floor_observed_at: observedAt,
        battery: 101,
      }),
    );
    detach();
  });

  it('passes the fully merged NodeDB row to diagnostics', async () => {
    const processNodeUpdate = vi
      .spyOn(useDiagnosticsStore.getState(), 'processNodeUpdate')
      .mockImplementation(() => undefined);
    const { deps } = makeDeps();
    const detach = attachMeshtasticNodeSideEffects(IDENTITY, deps);
    packetRouter.dispatch(
      {
        type: 'node_info',
        payload: {
          nodeId: PEER,
          longName: 'Peer Node',
          shortName: 'PEER',
          snr: 7.5,
          hopsAway: 2,
          latitude: 39.7,
          longitude: -105,
          lastHeardAt: Date.now(),
          fromUserPacket: false,
        },
      },
      IDENTITY,
    );
    await flushNodeWrites();
    expect(processNodeUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        node_id: PEER,
        snr: 7.5,
        hops_away: 2,
        latitude: 39.7,
        longitude: -105,
      }),
      null,
      MY_NODE,
      expect.anything(),
    );
    detach();
  });

  it('creates an environment telemetry row from canonical nodeStore state', () => {
    const { deps } = makeDeps();
    const detach = attachMeshtasticNodeSideEffects(IDENTITY, deps);
    packetRouter.dispatch(
      {
        type: 'telemetry',
        payload: {
          nodeId: PEER,
          timestamp: Date.now(),
          variantCase: 'environmentMetrics',
          temperature: 21.5,
          relativeHumidity: 45,
          windGust: 6.5,
          pm100Standard: 28,
        },
      },
      IDENTITY,
    );
    expect(getIdentityNode(IDENTITY, PEER)).toEqual(
      expect.objectContaining({
        env_temperature: 21.5,
        env_humidity: 45,
        env_wind_gust: 6.5,
        env_pm100: 28,
      }),
    );
    expect(
      selectEnvironmentSeries(
        useEnvironmentTelemetryStore.getState(),
        'meshtastic',
        IDENTITY,
        PEER,
      ).at(-1),
    ).toEqual(
      expect.objectContaining({
        source: 'rf',
        reading: {
          temperature: 21.5,
          relativeHumidity: 45,
          windGust: 6.5,
          pm100Standard: 28,
        },
      }),
    );
    detach();
  });

  it('ignores events routed for a different identity', () => {
    const { deps } = makeDeps();
    const detach = attachMeshtasticNodeSideEffects(IDENTITY, deps);
    packetRouter.dispatch(
      {
        type: 'node_info',
        payload: {
          nodeId: PEER,
          longName: 'Other',
          shortName: 'OTH',
          fromUserPacket: true,
        },
      },
      'other-id',
    );
    expect(deps.touchLastData).not.toHaveBeenCalled();
    detach();
  });

  it('asks the DB to migrate history when a known public key arrives under a new node number', () => {
    resetMeshtasticRenumberIndexForTests();
    const migrate = vi.fn().mockResolvedValue({ migrated: false, messagesUpdated: 0 });
    window.electronAPI = {
      db: {
        saveNode: vi.fn().mockResolvedValue(undefined),
        saveNodes: vi.fn().mockResolvedValue({ saved: 0, dropped: 0 }),
        migrateMeshtasticNodeNum: migrate,
      },
    } as unknown as typeof window.electronAPI;
    const publicKey = new Uint8Array(32).fill(0xab);
    upsertNodeRecord(
      IDENTITY,
      meshNodeToNodeRecord({
        ...emptyNode(PEER),
        public_key_hex: 'ab'.repeat(32),
        last_heard: Date.now() - MS_PER_DAY,
      }),
    );
    const renumbered = meshtasticNodeNumFromPublicKeyHex('ab'.repeat(32))!;
    const { deps } = makeDeps();
    const detach = attachMeshtasticNodeSideEffects(IDENTITY, deps);
    packetRouter.dispatch(
      {
        type: 'node_info',
        payload: {
          nodeId: renumbered,
          longName: 'Peer Node',
          fromUserPacket: true,
          publicKey,
          lastHeardAt: Date.now(),
        },
      },
      IDENTITY,
    );
    expect(migrate).toHaveBeenCalledWith(PEER, renumbered, 'ab'.repeat(32), IDENTITY);
    detach();
  });

  describe('configure replay last_heard', () => {
    const STALE_MS = Date.now() - 7 * MS_PER_DAY;
    const RADIO_SEC = Math.floor(STALE_MS / 1000);

    beforeEach(() => {
      resetMeshtasticConfigurePhaseForTests();
      setMeshtasticConfigurePhase(true);
      setConnection(IDENTITY, { myNodeNum: MY_NODE, status: 'connected', connectionType: 'ble' });
      upsertNodeRecord(
        IDENTITY,
        meshNodeToNodeRecord({
          ...emptyNode(PEER),
          long_name: 'Peer Node',
          short_name: 'PEER',
          last_heard: STALE_MS,
        }),
      );
      vi.mocked(window.electronAPI.db.saveNode).mockClear();
      vi.mocked(window.electronAPI.db.saveNodes).mockClear();
    });

    afterEach(() => {
      resetMeshtasticConfigurePhaseForTests();
    });

    it('keeps hydrated timestamp when NodeDB then synthetic UserPacket arrive during configure', async () => {
      const { deps } = makeDeps({ getIsConfiguring: () => true });
      const detach = attachMeshtasticNodeSideEffects(IDENTITY, deps);
      packetRouter.dispatch(
        {
          type: 'node_info',
          payload: {
            nodeId: PEER,
            longName: 'Peer Node',
            shortName: 'PEER',
            lastHeardAt: RADIO_SEC,
            fromUserPacket: false,
          },
        },
        IDENTITY,
      );
      packetRouter.dispatch(
        {
          type: 'node_info',
          payload: {
            nodeId: PEER,
            longName: 'Peer Node',
            shortName: 'PEER',
            fromUserPacket: true,
            lastHeardAt: Date.now(),
          },
        },
        IDENTITY,
      );
      const node = getIdentityNode(IDENTITY, PEER);
      expect(node?.last_heard).toBe(STALE_MS);
      expect(getNodeStatus(node?.last_heard ?? 0)).not.toBe('online');
      await flushNodeWrites();
      const saveCalls = vi.mocked(window.electronAPI.db.saveNodes).mock.calls;
      expect(saveCalls.length).toBeGreaterThan(0);
      const batch = saveCalls[saveCalls.length - 1]?.[0] as { last_heard: number }[];
      const lastSaved = batch[batch.length - 1];
      expect(lastSaved).toBeDefined();
      expect(lastSaved.last_heard).toBe(node?.last_heard);
      detach();
    });

    it('saves position without bumping last_heard to position timestamp during configure', () => {
      const { deps } = makeDeps({ getIsConfiguring: () => true });
      const detach = attachMeshtasticNodeSideEffects(IDENTITY, deps);
      packetRouter.dispatch(
        {
          type: 'node_info',
          payload: {
            nodeId: PEER,
            longName: 'Peer Node',
            shortName: 'PEER',
            lastHeardAt: RADIO_SEC,
            latitude: 39.7,
            longitude: -105,
            fromUserPacket: false,
          },
        },
        IDENTITY,
      );
      packetRouter.dispatch(
        {
          type: 'position',
          payload: {
            nodeId: PEER,
            latitude: 39.74,
            longitude: -104.99,
            timestamp: Date.now(),
          },
        },
        IDENTITY,
      );
      const node = getIdentityNode(IDENTITY, PEER);
      expect(node?.latitude).toBe(39.74);
      expect(node?.last_heard).toBe(STALE_MS);
      detach();
    });

    it('leaves week-old seed offline after configure replay sequence', () => {
      const { deps } = makeDeps({ getIsConfiguring: () => true });
      const detach = attachMeshtasticNodeSideEffects(IDENTITY, deps);
      packetRouter.dispatch(
        {
          type: 'node_info',
          payload: {
            nodeId: PEER,
            longName: 'Peer Node',
            fromUserPacket: true,
            lastHeardAt: Date.now(),
          },
        },
        IDENTITY,
      );
      expect(getNodeStatus(getIdentityNode(IDENTITY, PEER)?.last_heard ?? 0)).not.toBe('online');
      detach();
    });
  });

  describe('MeshCore BLE ghost suppression', () => {
    const priorHeard = 1_700_000_000_000;

    beforeEach(() => {
      setConnectedMeshcoreBleMac(MESHCORE_BLE_MAC);
      upsertNodeRecord(
        IDENTITY,
        meshNodeToNodeRecord({
          ...emptyNode(GHOST_NODE),
          long_name: 'Blue',
          short_name: 'BLUE',
          last_heard: priorHeard,
        }),
      );
      vi.mocked(window.electronAPI.db.saveNode).mockClear();
      vi.mocked(window.electronAPI.db.saveNodes).mockClear();
    });

    it('does not bump last_heard on UserPacket node_info for the MAC ghost', () => {
      const { deps } = makeDeps();
      const detach = attachMeshtasticNodeSideEffects(IDENTITY, deps);
      packetRouter.dispatch(
        {
          type: 'node_info',
          payload: {
            nodeId: GHOST_NODE,
            longName: 'Blue',
            shortName: 'BLUE',
            fromUserPacket: true,
            lastHeardAt: Date.now(),
          },
        },
        IDENTITY,
      );
      expect(getIdentityNode(IDENTITY, GHOST_NODE)?.last_heard).toBe(priorHeard);
      expect(window.electronAPI.db.saveNode).not.toHaveBeenCalled();
      expect(window.electronAPI.db.saveNodes).not.toHaveBeenCalled();
      expect(deps.rfHeardNodeIds.current.has(GHOST_NODE)).toBe(false);
      detach();
    });

    it('does not bump last_heard on NodeDB node_info for the MAC ghost', () => {
      const { deps } = makeDeps();
      const detach = attachMeshtasticNodeSideEffects(IDENTITY, deps);
      packetRouter.dispatch(
        {
          type: 'node_info',
          payload: {
            nodeId: GHOST_NODE,
            longName: 'Blue',
            shortName: 'BLUE',
            snr: 9,
            hopsAway: 0,
            lastHeardAt: Date.now(),
            fromUserPacket: false,
          },
        },
        IDENTITY,
      );
      expect(getIdentityNode(IDENTITY, GHOST_NODE)?.last_heard).toBe(priorHeard);
      expect(getIdentityNode(IDENTITY, GHOST_NODE)?.snr).toBe(0);
      expect(window.electronAPI.db.saveNode).not.toHaveBeenCalled();
      expect(window.electronAPI.db.saveNodes).not.toHaveBeenCalled();
      detach();
    });

    it('does not bump last_heard on position for the MAC ghost', () => {
      const { deps } = makeDeps();
      const detach = attachMeshtasticNodeSideEffects(IDENTITY, deps);
      packetRouter.dispatch(
        {
          type: 'position',
          payload: {
            nodeId: GHOST_NODE,
            latitude: 39.7392,
            longitude: -104.9903,
            timestamp: Date.now(),
          },
        },
        IDENTITY,
      );
      expect(getIdentityNode(IDENTITY, GHOST_NODE)?.last_heard).toBe(priorHeard);
      expect(getIdentityNode(IDENTITY, GHOST_NODE)?.latitude).toBeNull();
      expect(window.electronAPI.db.saveNode).not.toHaveBeenCalled();
      expect(window.electronAPI.db.saveNodes).not.toHaveBeenCalled();
      detach();
    });

    it('does not bump last_heard on deviceMetrics telemetry for the MAC ghost', () => {
      const { deps } = makeDeps();
      const detach = attachMeshtasticNodeSideEffects(IDENTITY, deps);
      packetRouter.dispatch(
        {
          type: 'telemetry',
          payload: {
            nodeId: GHOST_NODE,
            timestamp: Date.now(),
            batteryLevel: 50,
            variantCase: 'deviceMetrics',
          },
        },
        IDENTITY,
      );
      expect(getIdentityNode(IDENTITY, GHOST_NODE)?.last_heard).toBe(priorHeard);
      expect(getIdentityNode(IDENTITY, GHOST_NODE)?.battery).toBe(0);
      expect(deps.setTelemetry).not.toHaveBeenCalled();
      expect(window.electronAPI.db.saveNode).not.toHaveBeenCalled();
      expect(window.electronAPI.db.saveNodes).not.toHaveBeenCalled();
      detach();
    });
  });
});
