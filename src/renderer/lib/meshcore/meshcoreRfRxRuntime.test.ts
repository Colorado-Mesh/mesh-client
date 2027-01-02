import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bytesToHex } from '@/shared/hexBytes';
import { encodeMeshcoreGroupData } from '@/shared/meshcoreGroupData';
import { encodeMeshcoreGroupText } from '@/shared/meshcoreGroupText';

import { useDiagnosticsStore } from '../../stores/diagnosticsStore';
import {
  resetMeshcoreChannelDataStoreForTests,
  useMeshcoreChannelDataStore,
} from '../../stores/meshcoreChannelDataStore';
import { upsertMessage, useMessageStore } from '../../stores/messageStore';
import { upsertNodeRecord, useNodeStore } from '../../stores/nodeStore';
import { flushNodeWrites, resetCoalescedNodeWritesForTests } from '../ingest/coalescedNodeWrites';
import { resetMeshcoreLateHopSeenPacketsForTests } from '../meshcoreLateRfHopEnrichment';
import {
  markMeshcoreLocallyDeletedContact,
  resetMeshcoreLocallyDeletedContactsForTests,
} from '../meshcoreLocallyDeletedContacts';
import * as meshcorePathChainDisplay from '../meshcorePathChainDisplay';
import { pubkeyToNodeId } from '../meshcoreUtils';
import { setMeshtasticConnectedMyNodeNum } from '../meshtasticConnectedNodeRef';
import { getNodeStatus } from '../nodeStatus';
import { useRelayCoverageStore } from '../relayCoverage/relayCoverageStore';
import { meshNodeToNodeRecord } from '../storeRecordAdapters';
import type { MeshNode, TelemetryPoint } from '../types';
import {
  clearMeshcoreHeardRepeatChannelSecrets,
  openHeardRepeatWindow,
  resetHeardRepeatWindowsForTests,
  setMeshcoreHeardRepeatChannelSecrets,
} from './heardRepeatTracker';
import type { DeviceLogEntry, MeshCoreSelfInfo, RxPacketEntry } from './meshcoreHookTypes';
import { createMeshcoreMqttPacketLogBucket } from './meshcoreMqttPacketLogThrottle';
import {
  applyMeshcoreRfHopsAwayUpdate,
  handleMeshcoreRfRx,
  type MeshcoreRfRxDeps,
} from './meshcoreRfRxRuntime';

const ID = 'meshcore-rf-rx-runtime-test';

/** Two radios' keys. A key of one repeated byte would fold to node number 0. */
const RADIO_KEY = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const OTHER_RADIO_KEY = Uint8Array.from({ length: 32 }, (_, i) => i * 3 + 7);
/** Flood text packet, no hops, eight payload bytes. */
const MESHCORE_FRAME = Uint8Array.from([
  0x09, 0x00, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff, 0x01, 0x02,
]);

function ref<T>(current: T) {
  return { current };
}

function makeNode(nodeId: number, overrides?: Partial<MeshNode>): MeshNode {
  return {
    node_id: nodeId,
    long_name: `Node-${nodeId}`,
    short_name: `N${nodeId}`,
    hw_model: 'Companion',
    snr: 0,
    battery: 100,
    last_heard: 0,
    latitude: null,
    longitude: null,
    ...overrides,
  };
}

function makeDeps(overrides?: Partial<MeshcoreRfRxDeps>): {
  deps: MeshcoreRfRxDeps;
  deviceLogs: DeviceLogEntry[];
  rawPackets: RxPacketEntry[];
} {
  const deviceLogs: DeviceLogEntry[] = [];
  const rawPackets: RxPacketEntry[] = [];
  const signal: TelemetryPoint[] = [];

  const deps: MeshcoreRfRxDeps = {
    myNodeNumRef: ref(1),
    meshcoreIdentityIdRef: ref<string | null>(ID),
    readNodes: () => new Map<number, MeshNode>(),
    pubKeyMapRef: ref(new Map<number, Uint8Array>()),
    pubKeyPrefixMapRef: ref(new Map<string, number>()),
    nicknameMapRef: ref(new Map<number, string>()),
    selfInfoRef: ref<MeshCoreSelfInfo | null>(null),
    rawPacketsRef: ref(rawPackets),
    isMqttPublishEligible: () => false,
    lastPacketLogPublishFailureLogAtRef: ref(0),
    mqttPacketLogBucket: createMeshcoreMqttPacketLogBucket(),
    setDeviceLogs: (updater) => {
      const next = typeof updater === 'function' ? updater(deviceLogs) : updater;
      deviceLogs.splice(0, deviceLogs.length, ...next);
    },
    setSignalTelemetry: (updater) => {
      const next = typeof updater === 'function' ? updater(signal) : updater;
      signal.splice(0, signal.length, ...next);
    },
    setRawPackets: (updater) => {
      const next = typeof updater === 'function' ? updater(rawPackets) : updater;
      rawPackets.splice(0, rawPackets.length, ...next);
    },
    ...overrides,
  };

  return { deps, deviceLogs, rawPackets };
}

describe('handleMeshcoreRfRx', () => {
  beforeEach(() => {
    resetCoalescedNodeWritesForTests();
  });

  afterEach(async () => {
    await flushNodeWrites();
    resetCoalescedNodeWritesForTests();
    useNodeStore.setState({ nodes: {} });
    setMeshtasticConnectedMyNodeNum(0);
    resetMeshcoreLocallyDeletedContactsForTests();
    resetMeshcoreChannelDataStoreForTests();
    clearMeshcoreHeardRepeatChannelSecrets();
    vi.restoreAllMocks();
  });

  it('marks sniffer captures as local RF observations for map receiver provenance', () => {
    const { deps } = makeDeps();
    handleMeshcoreRfRx({ lastSnr: 4, lastRssi: -70, raw: Uint8Array.from([0x15, 0]) }, deps);
    expect(deps.rawPacketsRef.current).toHaveLength(1);
    expect(deps.rawPacketsRef.current[0]).toMatchObject({ source: 'rf', snr: 4, rssi: -70 });
  });

  it('ingests decrypted RF GRP_DATA into the channel-data store', () => {
    const secret = Uint8Array.from(Array.from({ length: 16 }, (_, i) => i + 11));
    setMeshcoreHeardRepeatChannelSecrets([{ index: 4, secret }]);
    const inner = encodeMeshcoreGroupData(
      secret,
      0x0140,
      Uint8Array.from([0xde, 0xad, 0xbe, 0xef]),
    );
    const raw = new Uint8Array(2 + inner.length);
    raw[0] = 0x19; // FLOOD + GRP_DATA
    raw[1] = 0x00;
    raw.set(inner, 2);
    const { deps } = makeDeps();
    handleMeshcoreRfRx({ lastSnr: 6.5, lastRssi: -52, raw }, deps);
    const entries = useMeshcoreChannelDataStore.getState().byIdentity[ID] ?? [];
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      source: 'rf',
      channelIdx: 4,
      dataType: 0x0140,
      dataHex: 'deadbeef',
      snr: 6.5,
      rssi: -52,
    });
  });

  it('updates a known Meshtastic-class node last_heard/snr/rssi from the node map', async () => {
    const nodes = new Map<number, MeshNode>([[2, makeNode(2, { last_heard: 100 })]]);
    const { deps } = makeDeps({
      myNodeNumRef: ref(1),
      readNodes: () => nodes,
    });

    // Meshtastic wire shape: dest=16129 (bytes 0-3, byte1=0x3F forces the MeshCore path-length
    // field to overrun the buffer so parseMeshCoreRfPacket fails), sender=2 (bytes 4-7); an
    // 8-byte buffer with no MeshCore parse and non-zero/non-broadcast dest+sender always
    // classifies as Meshtastic (no hop-flags byte to check).
    const raw = Uint8Array.from([1, 0x3f, 0, 0, 2, 0, 0, 0]);

    handleMeshcoreRfRx({ lastSnr: 5.5, lastRssi: -55, raw }, deps);
    await flushNodeWrites();

    const record = useNodeStore.getState().nodes[ID][2];
    expect(record).toMatchObject({ snr: 5.5, rssi: -55 });
    expect(record.lastHeardAt).toBeGreaterThanOrEqual(100);
  });

  it('does not update the sending node itself (senderId === myNodeNum)', () => {
    const nodes = new Map<number, MeshNode>([[2, makeNode(2, { last_heard: 100 })]]);
    const { deps } = makeDeps({
      myNodeNumRef: ref(2),
      readNodes: () => nodes,
    });
    // Same Meshtastic-classifying shape as above (byte1=0x3F forces MeshCore parse failure);
    // sender (bytes 4-7) equals myNodeNum, so the sender-is-self guard should skip the update.
    const raw = Uint8Array.from([1, 0x3f, 0, 0, 2, 0, 0, 0]);

    handleMeshcoreRfRx({ lastSnr: 5.5, lastRssi: -55, raw }, deps);

    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- store bucket optional at runtime
    expect(useNodeStore.getState().nodes[ID]?.[2]).toBeUndefined();
  });

  it('skips foreign-LoRa recording when the MeshCore RF bridge proximity gate fails', () => {
    setMeshtasticConnectedMyNodeNum(99);
    const recordSpy = vi.spyOn(useDiagnosticsStore.getState(), 'recordForeignLora');
    const { deps } = makeDeps();

    // raw[0] = 0x3c is the legacy MeshCore marker, so classifyPayload always returns
    // 'meshcore' regardless of full-packet parse success.
    const raw = Uint8Array.from([0x3c, 1, 2, 3, 4, 5, 6, 7, 8]);

    handleMeshcoreRfRx({ lastSnr: 1, lastRssi: -100, raw }, deps);

    expect(recordSpy).not.toHaveBeenCalled();
  });

  it('records foreign-LoRa when the MeshCore RF bridge proximity is nearby', () => {
    setMeshtasticConnectedMyNodeNum(99);
    const recordSpy = vi.spyOn(useDiagnosticsStore.getState(), 'recordForeignLora');
    const { deps } = makeDeps();

    const raw = Uint8Array.from([0x3c, 1, 2, 3, 4, 5, 6, 7, 8]);

    handleMeshcoreRfRx({ lastSnr: 5, lastRssi: -60, raw }, deps);

    // rfSenderId (arg 5) resolves from the packet's path/pubkey hash; rfFingerprint and
    // rfDisplayName (args 8-9) stay undefined once a concrete sender id is resolved.
    // arg 6 is the per-packet cached node reader (snapshot of deps.readNodes), not the raw ref.
    expect(recordSpy).toHaveBeenCalledWith(
      99,
      'meshcore',
      -60,
      5,
      expect.anything(),
      expect.any(Function),
      'meshcore-radio-rf',
      undefined,
      undefined,
    );
    const cachedReader = recordSpy.mock.calls[0][5] as () => Map<number, MeshNode>;
    expect(cachedReader()).toBeInstanceOf(Map);
    // Stable per-packet snapshot: repeated reads return the same Map, not a fresh materialization.
    expect(cachedReader()).toBe(cachedReader());
  });

  it('publishes an MQTT packet log when MQTT is connected and the throttle allows it', () => {
    const { deps } = makeDeps({
      isMqttPublishEligible: () => true,
      myNodeNumRef: ref(pubkeyToNodeId(RADIO_KEY)),
      selfInfoRef: ref({ name: 'Me', publicKey: RADIO_KEY } as MeshCoreSelfInfo),
    });
    const publish = vi.mocked(window.electronAPI.mqtt.publishMeshcorePacketLog);
    publish.mockClear();

    handleMeshcoreRfRx({ lastSnr: 3, lastRssi: -70, raw: MESHCORE_FRAME }, deps);

    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith({
      origin: 'Me',
      publicKey: bytesToHex(RADIO_KEY),
      snr: 3,
      rssi: -70,
      rawHex: '0900aabbccddeeff0102',
    });
  });

  it.each(['', '   ', '  Base  '])('uses the observer origin for radio name %j', (name) => {
    const { deps } = makeDeps({
      isMqttPublishEligible: () => true,
      myNodeNumRef: ref(pubkeyToNodeId(RADIO_KEY)),
      selfInfoRef: ref({ name, publicKey: RADIO_KEY } as MeshCoreSelfInfo),
    });
    const publish = vi.mocked(window.electronAPI.mqtt.publishMeshcorePacketLog);
    publish.mockClear();

    handleMeshcoreRfRx({ lastSnr: 3, lastRssi: -70, raw: MESHCORE_FRAME }, deps);

    expect(publish).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        origin: name.trim() ? 'Base' : 'mesh-client',
        publicKey: bytesToHex(RADIO_KEY),
      }),
    );
  });

  it.each([
    ['is still connecting', 0],
    ['has connected', pubkeyToNodeId(OTHER_RADIO_KEY)],
  ])('does not sign a packet as the last radio when another one %s', (_name, myNodeNum) => {
    const { deps } = makeDeps({
      isMqttPublishEligible: () => true,
      myNodeNumRef: ref(myNodeNum),
      selfInfoRef: ref({ name: 'Last radio', publicKey: RADIO_KEY } as MeshCoreSelfInfo),
    });
    const publish = vi.mocked(window.electronAPI.mqtt.publishMeshcorePacketLog);
    publish.mockClear();

    handleMeshcoreRfRx({ lastSnr: 3, lastRssi: -70, raw: MESHCORE_FRAME }, deps);

    expect(publish).toHaveBeenCalledExactlyOnceWith({
      origin: 'mesh-client',
      snr: 3,
      rssi: -70,
      rawHex: '0900aabbccddeeff0102',
    });
  });

  it.each([
    ['no raw bytes', null],
    ['a path longer than the frame', Uint8Array.from([0x09, 0x3f, 0xaa, 0xbb])],
    [
      'a payload version no MeshCore firmware sends',
      Uint8Array.from([0x49, 0x00, 0xaa, 0xbb, 0xcc, 0xdd]),
    ],
  ])('uploads nothing for %s and keeps the rate limit for real packets', (_name, raw) => {
    const { deps } = makeDeps({ isMqttPublishEligible: () => true });
    const publish = vi.mocked(window.electronAPI.mqtt.publishMeshcorePacketLog);
    publish.mockClear();
    const tokens = deps.mqttPacketLogBucket.tokens;

    handleMeshcoreRfRx({ lastSnr: 3, lastRssi: -70, raw }, deps);

    expect(publish).not.toHaveBeenCalled();
    expect(deps.mqttPacketLogBucket.tokens).toBe(tokens);
  });

  it('publishes an MQTT packet log when only an analyzer feed is connected', () => {
    const { deps } = makeDeps({
      isMqttPublishEligible: () => true,
    });
    const publish = vi.mocked(window.electronAPI.mqtt.publishMeshcorePacketLog);
    publish.mockClear();

    handleMeshcoreRfRx({ lastSnr: 3, lastRssi: -70, raw: MESHCORE_FRAME }, deps);

    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('does not publish an MQTT packet log when MQTT is disconnected', () => {
    const { deps } = makeDeps({ isMqttPublishEligible: () => false });
    const publish = vi.mocked(window.electronAPI.mqtt.publishMeshcorePacketLog);
    publish.mockClear();

    handleMeshcoreRfRx({ lastSnr: 3, lastRssi: -70, raw: MESHCORE_FRAME }, deps);

    expect(publish).not.toHaveBeenCalled();
  });

  it('clears MQTT-only flags on RF hear even when hops/snr/rssi/last_heard are unchanged', async () => {
    const nowMs = 1_700_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    vi.spyOn(Date, 'now').mockReturnValue(nowMs);
    const node = makeNode(7, {
      last_heard: nowSec,
      snr: 4,
      rssi: -70,
      hops_away: 1,
      source: 'mqtt',
      heard_via_mqtt_only: true,
      via_mqtt: true,
    });
    upsertNodeRecord(ID, meshNodeToNodeRecord(node));
    const nodes = new Map<number, MeshNode>([[7, node]]);
    const { deps } = makeDeps({
      myNodeNumRef: ref(1),
      readNodes: () => nodes,
    });

    applyMeshcoreRfHopsAwayUpdate(7, 1, nowMs, 4, -70, deps);
    await flushNodeWrites();

    expect(useNodeStore.getState().nodes[ID][7]).toMatchObject({
      source: 'rf',
      heardViaMqttOnly: false,
      viaMqtt: false,
      hopsAway: 1,
      snr: 4,
      rssi: -70,
      lastHeardAt: nowSec,
    });
  });

  it('skips Meshtastic-sender store writes when last_heard/snr/rssi are unchanged', () => {
    const nowMs = 1_700_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    vi.spyOn(Date, 'now').mockReturnValue(nowMs);
    const nodes = new Map<number, MeshNode>([
      [2, makeNode(2, { last_heard: nowSec, snr: 5.5, rssi: -55 })],
    ]);
    upsertNodeRecord(ID, meshNodeToNodeRecord(nodes.get(2)!));
    const { deps } = makeDeps({
      myNodeNumRef: ref(1),
      readNodes: () => nodes,
    });
    const setStateSpy = vi.spyOn(useNodeStore, 'setState');
    const raw = Uint8Array.from([1, 0x3f, 0, 0, 2, 0, 0, 0]);

    handleMeshcoreRfRx({ lastSnr: 5.5, lastRssi: -55, raw }, deps);

    expect(setStateSpy).not.toHaveBeenCalled();
  });
});

function buildFloodAdvertPacket(opts: {
  publicKey: Uint8Array;
  name: string;
  deviceRole: number;
  timestampSec?: number;
}): Uint8Array {
  const nameBytes = new TextEncoder().encode(opts.name);
  const raw = new Uint8Array(2 + 32 + 4 + 64 + 1 + nameBytes.length);
  raw[0] = (4 << 2) | 1; // ADVERT + FLOOD
  raw[1] = 0; // 0 hops
  raw.set(opts.publicKey, 2);
  new DataView(raw.buffer).setUint32(34, opts.timestampSec ?? 1_700_000_000, true);
  raw[102] = 0x80 | (opts.deviceRole & 0x0f);
  raw.set(nameBytes, 103);
  return raw;
}

describe('handleMeshcoreRfRx advert identity', () => {
  afterEach(() => {
    useNodeStore.setState({ nodes: {} });
    resetMeshcoreLocallyDeletedContactsForTests();
    vi.restoreAllMocks();
  });

  it('upserts advert name and Room hw_model from an on-air ADVERT packet', () => {
    const publicKey = Uint8Array.from({ length: 32 }, (_, i) => (i + 3) & 0xff);
    const nodeId = pubkeyToNodeId(publicKey);
    const name = '🛜 NV0N PW=hello';
    const { deps } = makeDeps({ myNodeNumRef: ref(1) });
    vi.mocked(window.electronAPI.db.saveMeshcoreContact).mockResolvedValue(undefined);

    handleMeshcoreRfRx(
      {
        lastSnr: 12,
        lastRssi: -22,
        raw: buildFloodAdvertPacket({ publicKey, name, deviceRole: 3 }),
      },
      deps,
    );

    expect(useNodeStore.getState().nodes[ID][nodeId]).toMatchObject({
      longName: name,
      hwModel: 'Room',
    });
    expect(window.electronAPI.db.saveMeshcoreContact).toHaveBeenCalledWith(
      expect.objectContaining({ adv_name: name, contact_type: 3 }),
    );
  });

  it('persists a fresh non-tombstoned RF advert via saveMeshcoreContact', () => {
    const publicKey = Uint8Array.from({ length: 32 }, (_, i) => (i + 7) & 0xff);
    const nodeId = pubkeyToNodeId(publicKey);
    const { deps } = makeDeps({ myNodeNumRef: ref(1) });
    vi.mocked(window.electronAPI.db.saveMeshcoreContact).mockResolvedValue(undefined);
    vi.mocked(window.electronAPI.db.updateMeshcoreContactAdvert).mockResolvedValue(undefined);

    handleMeshcoreRfRx(
      {
        lastSnr: 8,
        lastRssi: -30,
        raw: buildFloodAdvertPacket({ publicKey, name: 'Alice', deviceRole: 1 }),
      },
      deps,
    );

    expect(useNodeStore.getState().nodes[ID][nodeId].longName).toBe('Alice');
    expect(window.electronAPI.db.saveMeshcoreContact).toHaveBeenCalledWith(
      expect.objectContaining({ adv_name: 'Alice', contact_type: 1, on_radio: null }),
    );
    expect(window.electronAPI.db.updateMeshcoreContactAdvert).not.toHaveBeenCalled();
  });

  it('persists an on-air rename for an existing contact via updateMeshcoreContactAdvert', () => {
    const publicKey = Uint8Array.from({ length: 32 }, (_, i) => (i + 9) & 0xff);
    const nodeId = pubkeyToNodeId(publicKey);
    upsertNodeRecord(ID, {
      nodeId,
      longName: 'Alice',
      hwModel: 'Companion',
      lastHeardAt: 1_699_000_000,
      publicKey,
    });
    const { deps } = makeDeps({ myNodeNumRef: ref(1) });
    vi.mocked(window.electronAPI.db.saveMeshcoreContact).mockClear();
    vi.mocked(window.electronAPI.db.updateMeshcoreContactAdvert).mockClear();
    vi.mocked(window.electronAPI.db.saveMeshcoreContact).mockResolvedValue(undefined);
    vi.mocked(window.electronAPI.db.updateMeshcoreContactAdvert).mockResolvedValue(undefined);
    const nowMs = 1_700_000_100_000;
    vi.spyOn(Date, 'now').mockReturnValue(nowMs);

    handleMeshcoreRfRx(
      {
        lastSnr: 7,
        lastRssi: -28,
        raw: buildFloodAdvertPacket({ publicKey, name: 'Bob', deviceRole: 1 }),
      },
      deps,
    );

    expect(useNodeStore.getState().nodes[ID][nodeId].longName).toBe('Bob');
    expect(window.electronAPI.db.updateMeshcoreContactAdvert).toHaveBeenCalledWith(
      ID,
      nodeId,
      Math.floor(nowMs / 1000),
      null,
      null,
      'Bob',
    );
    expect(window.electronAPI.db.saveMeshcoreContact).not.toHaveBeenCalled();
  });

  it('uses receive time when a rebooted repeater adverts with a reset (220-day-old) RTC', () => {
    const publicKey = Uint8Array.from({ length: 32 }, (_, i) => (i + 11) & 0xff);
    const nodeId = pubkeyToNodeId(publicKey);
    const nowMs = 1_791_501_107_757;
    const nowSec = Math.floor(nowMs / 1000);
    const twoHoursAgoSec = nowSec - 2 * 3600;
    const rebootedRtcSec = nowSec - 220 * 86_400;
    vi.spyOn(Date, 'now').mockReturnValue(nowMs);
    upsertNodeRecord(ID, {
      nodeId,
      longName: 'JC MINI RPTR 1',
      hwModel: 'Repeater',
      lastHeardAt: twoHoursAgoSec,
      publicKey,
    });
    const { deps } = makeDeps({ myNodeNumRef: ref(1) });
    vi.mocked(window.electronAPI.db.updateMeshcoreContactAdvert).mockClear();
    vi.mocked(window.electronAPI.db.updateMeshcoreContactAdvert).mockResolvedValue(undefined);

    handleMeshcoreRfRx(
      {
        lastSnr: 11.5,
        lastRssi: -27,
        raw: buildFloodAdvertPacket({
          publicKey,
          name: 'JC MINI RPTR 1',
          deviceRole: 2,
          timestampSec: rebootedRtcSec,
        }),
      },
      deps,
    );

    const record = useNodeStore.getState().nodes[ID][nodeId];
    expect(record.lastHeardAt).toBe(nowSec);
    expect(getNodeStatus(record.lastHeardAt ?? 0, undefined, undefined, nowMs)).toBe('online');
    expect(window.electronAPI.db.updateMeshcoreContactAdvert).toHaveBeenCalledWith(
      ID,
      nodeId,
      nowSec,
      null,
      null,
      'JC MINI RPTR 1',
    );
  });

  it('revives a locally deleted contact when a live RF advert is heard', () => {
    const publicKey = Uint8Array.from({ length: 32 }, (_, i) => (i + 5) & 0xff);
    const nodeId = pubkeyToNodeId(publicKey);
    markMeshcoreLocallyDeletedContact(nodeId);
    const { deps } = makeDeps({ myNodeNumRef: ref(1) });
    vi.mocked(window.electronAPI.db.saveMeshcoreContact).mockResolvedValue(undefined);

    handleMeshcoreRfRx(
      {
        lastSnr: 12,
        lastRssi: -22,
        raw: buildFloodAdvertPacket({ publicKey, name: 'NV0N Room', deviceRole: 3 }),
      },
      deps,
    );

    expect(useNodeStore.getState().nodes[ID][nodeId].longName).toBe('NV0N Room');
    expect(window.electronAPI.db.saveMeshcoreContact).toHaveBeenCalledWith(
      expect.objectContaining({ adv_name: 'NV0N Room', contact_type: 3 }),
    );
  });
});

/** FLOOD + GRP_TXT: path hashes 0x88, 0x07 (see meshcoreRfPacketParse.test.ts). */
const FLOOD_GRP_TXT_HEX =
  '15028807111337a709eb7f50a1a94d8ee7e5ded8672cef2660e88c976c9782bf520ae1bf08b564ccd2c1afb5960e211a671a1282587e5836d0e80d46879a9069f08465733f5c79';
/** Same flood with path_len=0 so heard-repeat skips path resolution. */
const FLOOD_GRP_TXT_EMPTY_PATH_HEX = `1500${FLOOD_GRP_TXT_HEX.slice(8)}`;

function hexToU8(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

const OWN_CHANNEL_IDX = 2;
const OWN_CHANNEL_SECRET = Uint8Array.from({ length: 16 }, (_, i) => 0x40 + i);

function u8ToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** FLOOD GRP_TXT carrying our own `"Me: hello"` on OWN_CHANNEL_IDX, after the given path prefix. */
function ownFloodGrpTxtHex(pathLenAndPathHex: string, sentAtSec: number): string {
  const inner = encodeMeshcoreGroupText(OWN_CHANNEL_SECRET, sentAtSec, 'Me: hello');
  return `15${pathLenAndPathHex}${u8ToHex(inner)}`;
}

function openOwnChannelWindow(identityId: string, messageId: string): number {
  const sentAtSec = Math.floor(Date.now() / 1000);
  setMeshcoreHeardRepeatChannelSecrets([{ index: OWN_CHANNEL_IDX, secret: OWN_CHANNEL_SECRET }]);
  openHeardRepeatWindow(identityId, messageId, undefined, undefined, {
    channelIndex: OWN_CHANNEL_IDX,
    senderName: 'Me',
    wireText: 'hello',
    sentAtSec,
  });
  return sentAtSec;
}

describe('handleMeshcoreRfRx heard-repeat coverage', () => {
  const MSG = 'ch:0:heard-repeat';
  /** Node ids whose 1-byte meshcoreNodeHash matches path bytes 0x88 / 0x07. */
  const REPEATER_88 = 0x88;
  const CHAT_07 = 0x07;

  beforeEach(() => {
    useRelayCoverageStore.setState({ coverage: {} });
    resetHeardRepeatWindowsForTests();
  });

  afterEach(() => {
    useNodeStore.setState({ nodes: {} });
    setMeshtasticConnectedMyNodeNum(0);
    resetHeardRepeatWindowsForTests();
    resetMeshcoreChannelDataStoreForTests();
    useRelayCoverageStore.setState({ coverage: {} });
    vi.restoreAllMocks();
  });

  it('forwards the first RF copy of our channel message before processing local nodes', () => {
    const readNodes = vi.fn(() => new Map<number, MeshNode>());
    const { deps } = makeDeps({
      readNodes,
      isMqttPublishEligible: () => true,
      myNodeNumRef: ref(pubkeyToNodeId(RADIO_KEY)),
      selfInfoRef: ref({ name: 'Me', publicKey: RADIO_KEY } as MeshCoreSelfInfo),
    });
    const publish = vi.mocked(window.electronAPI.mqtt.publishMeshcorePacketLog);
    publish.mockClear();
    const sentAtSec = openOwnChannelWindow(ID, MSG);
    expect(publish).not.toHaveBeenCalled();

    const rawHex = ownFloodGrpTxtHex('418807', sentAtSec);
    handleMeshcoreRfRx({ lastSnr: 6, lastRssi: -50, raw: hexToU8(rawHex) }, deps);

    expect(publish).toHaveBeenCalledExactlyOnceWith({
      origin: 'Me',
      publicKey: bytesToHex(RADIO_KEY),
      snr: 6,
      rssi: -50,
      rawHex,
    });
    expect(publish).toHaveBeenCalledBefore(readNodes);
  });

  it('credits Repeater path hashes when the GRP_TXT flood decrypts to our own message', () => {
    const nodes = new Map<number, MeshNode>([
      [REPEATER_88, makeNode(REPEATER_88, { hw_model: 'Repeater', long_name: 'Hill 88' })],
      [CHAT_07, makeNode(CHAT_07, { hw_model: 'Chat', long_name: 'Chat 07' })],
    ]);
    const { deps } = makeDeps({
      myNodeNumRef: ref(1),
      readNodes: () => nodes,
      selfInfoRef: ref({ name: 'Me', publicKey: new Uint8Array(32).fill(9) } as MeshCoreSelfInfo),
    });
    const sentAtSec = openOwnChannelWindow(ID, MSG);

    // Realistic flood path: forwarders only (0x88 repeater, 0x07 chat) — originator is never in path.
    handleMeshcoreRfRx(
      { lastSnr: 6, lastRssi: -50, raw: hexToU8(ownFloodGrpTxtHex('028807', sentAtSec)) },
      deps,
    );

    expect(useRelayCoverageStore.getState().coverageFor(ID, MSG)?.heardRepeaters).toEqual([
      { nodeId: REPEATER_88, name: 'Hill 88', snr: 6, rssi: -50 },
    ]);
  });

  it('does not credit forwarders of someone else’s channel message during our window', () => {
    const nodes = new Map<number, MeshNode>([
      [REPEATER_88, makeNode(REPEATER_88, { hw_model: 'Repeater', long_name: 'Hill 88' })],
    ]);
    const { deps } = makeDeps({
      myNodeNumRef: ref(1),
      readNodes: () => nodes,
      selfInfoRef: ref({ name: 'Me', publicKey: new Uint8Array(32).fill(9) } as MeshCoreSelfInfo),
    });
    openOwnChannelWindow(ID, MSG);

    handleMeshcoreRfRx({ lastSnr: 6, lastRssi: -50, raw: hexToU8(FLOOD_GRP_TXT_HEX) }, deps);

    expect(useRelayCoverageStore.getState().coverageFor(ID, MSG)?.heardRepeaters).toEqual([]);
  });

  it('does not credit Chat path hops; unresolved forwarder hashes still count', () => {
    const nodes = new Map<number, MeshNode>([
      [CHAT_07, makeNode(CHAT_07, { hw_model: 'Chat', long_name: 'Chat 07' })],
    ]);
    const { deps } = makeDeps({
      myNodeNumRef: ref(1),
      readNodes: () => nodes,
      selfInfoRef: ref({ name: 'Me', publicKey: new Uint8Array(32).fill(9) } as MeshCoreSelfInfo),
    });
    const sentAtSec = openOwnChannelWindow(ID, MSG);

    handleMeshcoreRfRx(
      { lastSnr: 6, lastRssi: -50, raw: hexToU8(ownFloodGrpTxtHex('028807', sentAtSec)) },
      deps,
    );

    const heard = useRelayCoverageStore.getState().coverageFor(ID, MSG)?.heardRepeaters ?? [];
    // Path 0x88 (unknown forwarder) → hex credit; 0x07 (Chat) → ignored.
    expect(heard).toHaveLength(1);
    expect(heard[0]?.name).toBe('88');
    expect(heard.some((r) => r.nodeId === CHAT_07)).toBe(false);
  });

  it('does not credit GRP_TXT path hashes when no listen window is open', () => {
    const pathSpy = vi.spyOn(meshcorePathChainDisplay, 'buildMeshcorePathResolutionFromNodes');
    const nodes = new Map<number, MeshNode>([
      [REPEATER_88, makeNode(REPEATER_88, { hw_model: 'Repeater', long_name: 'Hill 88' })],
    ]);
    const { deps } = makeDeps({
      myNodeNumRef: ref(1),
      readNodes: () => nodes,
    });

    handleMeshcoreRfRx({ lastSnr: 6, lastRssi: -50, raw: hexToU8(FLOOD_GRP_TXT_HEX) }, deps);

    expect(useRelayCoverageStore.getState().coverageFor(ID, MSG)).toBeUndefined();
    expect(pathSpy).not.toHaveBeenCalled();
  });

  it('does not credit an unconfirmed empty-path GRP_TXT or a later foreign payload', () => {
    const pathSpy = vi.spyOn(meshcorePathChainDisplay, 'buildMeshcorePathResolutionFromNodes');
    const nodes = new Map<number, MeshNode>([
      [REPEATER_88, makeNode(REPEATER_88, { hw_model: 'Repeater', long_name: 'Hill 88' })],
    ]);
    const { deps } = makeDeps({
      myNodeNumRef: ref(1),
      readNodes: () => nodes,
    });
    openHeardRepeatWindow(ID, MSG);

    handleMeshcoreRfRx(
      { lastSnr: 6, lastRssi: -50, raw: hexToU8(FLOOD_GRP_TXT_EMPTY_PATH_HEX) },
      deps,
    );

    expect(useRelayCoverageStore.getState().coverageFor(ID, MSG)?.heardRepeaters).toEqual([]);
    expect(pathSpy).not.toHaveBeenCalled();

    // Different inner payload (flip last byte), same forwarder path — must not credit.
    const foreignHex = `${FLOOD_GRP_TXT_HEX.slice(0, -2)}${(
      (parseInt(FLOOD_GRP_TXT_HEX.slice(-2), 16) ^ 0xff) &
      0xff
    )
      .toString(16)
      .padStart(2, '0')}`;
    handleMeshcoreRfRx({ lastSnr: 7, lastRssi: -48, raw: hexToU8(foreignHex) }, deps);

    expect(useRelayCoverageStore.getState().coverageFor(ID, MSG)?.heardRepeaters).toEqual([]);
  });

  it('skips path resolution when GRP_TXT path is empty even with an open window', () => {
    const pathSpy = vi.spyOn(meshcorePathChainDisplay, 'buildMeshcorePathResolutionFromNodes');
    const nodes = new Map<number, MeshNode>([
      [REPEATER_88, makeNode(REPEATER_88, { hw_model: 'Repeater', long_name: 'Hill 88' })],
    ]);
    const { deps } = makeDeps({
      myNodeNumRef: ref(1),
      readNodes: () => nodes,
    });
    openHeardRepeatWindow(ID, MSG);

    handleMeshcoreRfRx(
      { lastSnr: 6, lastRssi: -50, raw: hexToU8(FLOOD_GRP_TXT_EMPTY_PATH_HEX) },
      deps,
    );

    expect(useRelayCoverageStore.getState().coverageFor(ID, MSG)?.heardRepeaters).toEqual([]);
    expect(pathSpy).not.toHaveBeenCalled();
  });

  it('does not treat FLOOD ADVERT as channel-flood credit without self-origin', () => {
    const publicKey = Uint8Array.from({ length: 32 }, (_, i) => (i + 11) & 0xff);
    const advertId = pubkeyToNodeId(publicKey);
    const nodes = new Map<number, MeshNode>([
      [advertId, makeNode(advertId, { hw_model: 'Repeater', long_name: 'AdvertRep' })],
    ]);
    const { deps } = makeDeps({
      myNodeNumRef: ref(1),
      readNodes: () => nodes,
      selfInfoRef: ref({
        name: 'Me',
        publicKey: new Uint8Array(32).fill(0xaa),
      } as MeshCoreSelfInfo),
    });
    openHeardRepeatWindow(ID, MSG);

    handleMeshcoreRfRx(
      {
        lastSnr: 4,
        lastRssi: -40,
        raw: buildFloodAdvertPacket({ publicKey, name: 'Other', deviceRole: 2 }),
      },
      deps,
    );

    expect(useRelayCoverageStore.getState().coverageFor(ID, MSG)?.heardRepeaters).toEqual([]);
  });

  it('credits 2-byte path hashes via pubKeyMapRef when MeshNode omits public_key_hex', () => {
    // Mirrors production: contacts live in pubKeyMapRef; MeshNode often has no public_key_hex.
    const repPub = new Uint8Array(32);
    repPub[0] = 0x06;
    repPub[1] = 0x47;
    const repId = 0x0647abcd;
    const nodes = new Map<number, MeshNode>([
      [repId, makeNode(repId, { hw_model: 'Repeater', long_name: 'FNL-0647' })],
    ]);
    const pubKeyMap = new Map<number, Uint8Array>([[repId, repPub]]);
    const { deps } = makeDeps({
      myNodeNumRef: ref(1),
      readNodes: () => nodes,
      pubKeyMapRef: ref(pubKeyMap),
      selfInfoRef: ref({ name: 'Me', publicKey: new Uint8Array(32).fill(9) } as MeshCoreSelfInfo),
    });
    const sentAtSec = openOwnChannelWindow(ID, MSG);
    // FLOOD GRP_TXT, path_len=0x41 → 1 hop × 2-byte hash, path=06 47
    const raw = hexToU8(ownFloodGrpTxtHex('410647', sentAtSec));

    handleMeshcoreRfRx({ lastSnr: 7, lastRssi: -60, raw }, deps);

    expect(useRelayCoverageStore.getState().coverageFor(ID, MSG)?.heardRepeaters).toEqual([
      { nodeId: repId, name: 'FNL-0647', snr: 7, rssi: -60 },
    ]);
  });
});

describe('handleMeshcoreRfRx DM-type packets (1-byte source hash)', () => {
  const selfKey = new Uint8Array(32).fill(0x5a);
  selfKey[0] = 0xab;
  const alexKey = new Uint8Array(32).fill(0x5a);
  alexKey.set([0xa1, 0x00, 0x51, 0x52], 0);
  const alexId = pubkeyToNodeId(alexKey);
  const alexPrefix = Array.from(alexKey.subarray(0, 6), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

  afterEach(() => {
    useNodeStore.setState({ nodes: {} });
    useDiagnosticsStore.setState({ noiseRateStats: new Map() });
    vi.restoreAllMocks();
  });

  /** TXT_MSG from AlexT1000 to this radio: dest 0xAB (our key), src 0xA1, MAC, ciphertext. */
  function txtMsgToUs(route: 'FLOOD' | 'DIRECT', path: number[]): Uint8Array {
    return Uint8Array.from([
      (2 << 2) | (route === 'FLOOD' ? 1 : 2),
      path.length,
      ...path,
      0xab,
      0xa1,
      0x3c,
      0x7e,
      ...Array.from({ length: 16 }, (_, i) => (i * 29 + 7) & 0xff),
    ]);
  }

  /** Hops away starts unknown: the merge keeps the shortest count seen and never lowers it to 0. */
  function setup() {
    const alex = makeNode(alexId, { long_name: 'AlexT1000', last_heard: 100 });
    upsertNodeRecord(ID, meshNodeToNodeRecord(alex));
    return makeDeps({
      myNodeNumRef: ref(pubkeyToNodeId(selfKey)),
      readNodes: () => new Map([[alexId, alex]]),
      pubKeyPrefixMapRef: ref(new Map([[alexPrefix, alexId]])),
      selfInfoRef: ref({ name: 'Me', publicKey: selfKey } as MeshCoreSelfInfo),
    });
  }

  it('names the contact on a flood DM to us and takes its hops away from the path', async () => {
    const { deps } = setup();

    handleMeshcoreRfRx(
      { lastSnr: 6, lastRssi: -80, raw: txtMsgToUs('FLOOD', [0xf8, 0xd4, 0x3a]) },
      deps,
    );
    await flushNodeWrites();

    expect(deps.rawPacketsRef.current[0]).toMatchObject({
      payloadTypeString: 'TXT_MSG',
      fromNodeId: alexId,
    });
    expect(useNodeStore.getState().nodes[ID][alexId]).toMatchObject({ hopsAway: 3 });
  });

  it('names the contact on a direct DM but leaves hops away alone', async () => {
    const { deps } = setup();

    handleMeshcoreRfRx({ lastSnr: 6, lastRssi: -80, raw: txtMsgToUs('DIRECT', []) }, deps);
    await flushNodeWrites();

    expect(deps.rawPacketsRef.current[0]).toMatchObject({ fromNodeId: alexId });
    expect(useNodeStore.getState().nodes[ID][alexId].hopsAway).toBeUndefined();
  });

  it('does not count flood DMs toward the Discovery flood rate', () => {
    const { deps } = setup();

    for (let i = 0; i < 5; i++) {
      handleMeshcoreRfRx({ lastSnr: 6, lastRssi: -80, raw: txtMsgToUs('FLOOD', [0x3a]) }, deps);
    }

    expect(useDiagnosticsStore.getState().noiseRateStats.get(alexId)).toBeUndefined();
  });

  it('leaves the stored DM from the contact alone when the log of the next DM arrives', () => {
    // MeshCore logs a packet before it delivers the message (Dispatcher::checkRecv), so a log
    // that arrives now belongs to a DM not stored yet, never to the one already shown.
    const { deps } = setup();
    resetMeshcoreLateHopSeenPacketsForTests();
    const saveMeshcoreMessage = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(window.electronAPI.db, 'saveMeshcoreMessage').mockImplementation(saveMeshcoreMessage);
    useMessageStore.setState({ messages: {} });
    const storedId = `${alexId}:1700000000:first`;
    upsertMessage(ID, {
      id: storedId,
      from: alexId,
      to: pubkeyToNodeId(selfKey),
      payload: 'first',
      channelIndex: -1,
      timestamp: Date.now(),
      receivedVia: 'rf',
      rxHops: 2,
      hopCount: 2,
    });

    handleMeshcoreRfRx(
      { lastSnr: 6, lastRssi: -80, raw: txtMsgToUs('FLOOD', [0xf8, 0xd4, 0x3a, 0x11]) },
      deps,
    );

    expect(useMessageStore.getState().messages[ID][storedId].rxHops).toBe(2);
    expect(saveMeshcoreMessage).not.toHaveBeenCalled();
    useMessageStore.setState({ messages: {} });
  });

  it('LORA-70/RF-28: publishes MQTT packet log for distant MeshCore RF packets even when a Meshtastic radio is attached', () => {
    const { deps } = setup();
    const publishMeshcorePacketLog = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(window.electronAPI.mqtt, 'publishMeshcorePacketLog').mockImplementation(
      publishMeshcorePacketLog,
    );
    const recordForeignLora = vi.spyOn(useDiagnosticsStore.getState(), 'recordForeignLora');

    // Dual-radio mode: Meshtastic radio is attached.
    setMeshtasticConnectedMyNodeNum(0x12345678);
    try {
      const distantDeps: MeshcoreRfRxDeps = {
        ...deps,
        isMqttPublishEligible: () => true,
      };
      // Distant multi-hop packet (weak RSSI/SNR -> proximity gate skips foreign-LoRa bridge).
      handleMeshcoreRfRx(
        { lastSnr: -8, lastRssi: -115, raw: txtMsgToUs('FLOOD', [0x3a, 0x4b]) },
        distantDeps,
      );

      expect(recordForeignLora).not.toHaveBeenCalled();
      expect(publishMeshcorePacketLog).toHaveBeenCalledTimes(1);
    } finally {
      setMeshtasticConnectedMyNodeNum(0);
    }
  });
});
