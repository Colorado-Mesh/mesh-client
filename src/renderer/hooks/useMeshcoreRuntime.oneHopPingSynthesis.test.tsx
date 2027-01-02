/**
 * MeshCore traceRoute: synthesize [relayPrefix, destPrefix] for UI-only 1-hop targets
 * when a direct 0-hop repeater neighbor is known.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { touch } from '@/shared/touch';

import NodeDetailModal from '../components/NodeDetailModal';
import { mergeAppSetting } from '../lib/appSettingsStorage';
import type { MeshcoreContactDbRow } from '../lib/meshcore/meshcoreHookTypes';
import { clearMeshcorePubKeyRegistry } from '../lib/meshcore/meshcorePubKeyRegistry';
import {
  beginMeshcoreCliReplyHold,
  endMeshcoreCliReplyHold,
} from '../lib/meshcoreRepeaterRpcInFlight';
import { MESHCORE_CLI_PREEMPT_TRACE_REASON } from '../lib/meshcoreRepeaterTracePath';
import {
  meshcoreTraceSimChain,
  simulateMeshcoreTrace,
} from '../lib/meshcoreTraceFirmwareSimTestHelpers';
import { pubkeyToNodeId, resolveMeshcoreRoomLoginHopsAway } from '../lib/meshcoreUtils';
import { useNodeStore } from '../stores/nodeStore';
import { computePathHash, usePathHistoryStore } from '../stores/pathHistoryStore';

interface RadioLink {
  /** Delivers an event of the connected radio. */
  emit?: (event: string | number, ...args: unknown[]) => void;
}

const { startMeshcoreTracePathMultiplexedMock, getContactsMock, sendFloodAdvertMock, radioLink } =
  vi.hoisted(() => {
    const link: RadioLink = {};
    return {
      startMeshcoreTracePathMultiplexedMock: vi.fn(),
      getContactsMock: vi.fn().mockResolvedValue([]),
      sendFloodAdvertMock: vi.fn().mockResolvedValue(undefined),
      radioLink: link,
    };
  });
vi.mock('../lib/meshcoreTracePathMultiplex', async (importOriginal) => {
  const actual = await importOriginal();
  return Object.assign({}, actual, {
    startMeshcoreTracePathMultiplexed: (...args: unknown[]) => {
      const promise = startMeshcoreTracePathMultiplexedMock(...args);
      return {
        promise,
        cancel: vi.fn(),
      };
    },
  });
});
import {
  computeMeshcoreTracePrimeAggregateTimeoutMs,
  MESHCORE_PING_NO_ROUTE_ERROR_MSG,
  MESHCORE_TRACE_PRIME_MAX_ROUNDS,
} from '../hooks/meshcore/meshcoreHookPreamble';
import { useMeshcoreRuntime } from '../runtime/useMeshcoreRuntime';
import { resetMeshcoreRuntimeElectronMocks } from '../vitestClearHelpers';

const getSelfInfoMock = vi.fn();

const RELAY_PUBKEY = (() => {
  const b = new Uint8Array(32);
  b[0] = 0x06;
  b[31] = 0xaa;
  return b;
})();
const RELAY_NODE_ID = pubkeyToNodeId(RELAY_PUBKEY);
const RELAY_PUBKEY_HEX = Array.from(RELAY_PUBKEY)
  .map((x) => x.toString(16).padStart(2, '0'))
  .join('');

const REMOTE_PUBKEY = (() => {
  const b = new Uint8Array(32);
  b[0] = 0x3d;
  b[31] = 0x44;
  return b;
})();
const REMOTE_NODE_ID = pubkeyToNodeId(REMOTE_PUBKEY);
const REMOTE_PUBKEY_HEX = Array.from(REMOTE_PUBKEY)
  .map((x) => x.toString(16).padStart(2, '0'))
  .join('');

const SELF_PUBKEY = new Uint8Array(32).fill(0xab);
const MY_NODE_ID = pubkeyToNodeId(SELF_PUBKEY);

const ONE_HOP_PASSIVE_AGGREGATE_MS = computeMeshcoreTracePrimeAggregateTimeoutMs(1, 1, 'passive');
const ONE_HOP_FLOOD_AGGREGATE_MS = computeMeshcoreTracePrimeAggregateTimeoutMs(
  1,
  MESHCORE_TRACE_PRIME_MAX_ROUNDS,
  'flood',
);
/** Passive priming plus optional 1-hop flood fallback when no PathUpdated (129). */
const ONE_HOP_FULL_PRIME_MS = ONE_HOP_PASSIVE_AGGREGATE_MS + ONE_HOP_FLOOD_AGGREGATE_MS;

function makeRadioContact(pubKey: Uint8Array, advName: string) {
  return {
    publicKey: pubKey,
    advName,
    type: 2,
    lastAdvert: 1_700_000_000,
    advLat: 0,
    advLon: 0,
    outPath: new Uint8Array(32),
    outPathLen: 0,
  };
}

function makeRepeaterContactRow(opts: {
  nodeId: number;
  pubKeyHex: string;
  hopsAway: number | null;
  advName: string;
}): MeshcoreContactDbRow {
  return {
    node_id: opts.nodeId,
    public_key: opts.pubKeyHex,
    adv_name: opts.advName,
    contact_type: 2,
    last_advert: 1_700_000_000,
    adv_lat: null,
    adv_lon: null,
    last_snr: null,
    last_rssi: null,
    favorited: 0,
    nickname: null,
    hops_away: opts.hopsAway,
    contact_flags: null,
    on_radio: 0,
    last_synced_from_radio: null,
  };
}

vi.mock('@liamcottle/meshcore.js', () => {
  class MockWebSerialConnection {
    private listeners = new Map<string | number, Set<(...args: unknown[]) => void>>();

    constructor(port: unknown) {
      touch(port);
      radioLink.emit = (event, ...args) => {
        this.emit(event, ...args);
      };
    }
    on(event: string | number, cb: (...args: unknown[]) => void) {
      const listeners = this.listeners.get(event) ?? new Set();
      listeners.add(cb);
      this.listeners.set(event, listeners);
      return undefined;
    }
    off(event: string | number, cb: (...args: unknown[]) => void) {
      this.listeners.get(event)?.delete(cb);
      return undefined;
    }
    once(event: string | number, cb: (...args: unknown[]) => void) {
      const wrapped = (...args: unknown[]) => {
        this.off(event, wrapped);
        cb(...args);
      };
      this.on(event, wrapped);
      return undefined;
    }
    emit(event: string | number, ...args: unknown[]) {
      this.listeners.get(event)?.forEach((cb) => {
        cb(...args);
      });
      return undefined;
    }
    close = vi.fn().mockResolvedValue(undefined);
    getSelfInfo = getSelfInfoMock;
    getContacts = getContactsMock;
    getChannels = vi
      .fn()
      .mockResolvedValue([{ channelIdx: 0, name: 'Public', secret: new Uint8Array(16) }]);
    deviceQuery = vi.fn().mockResolvedValue({
      firmwareVer: 1,
      firmware_build_date: 'test',
      manufacturerModel: 'test',
    });
    syncDeviceTime = vi.fn().mockResolvedValue(undefined);
    getWaitingMessages = vi.fn().mockResolvedValue([]);
    syncNextMessage = vi.fn().mockResolvedValue(null);
    setOtherParams = vi.fn().mockResolvedValue(undefined);
    setAutoAddContacts = vi.fn().mockResolvedValue(undefined);
    setManualAddContacts = vi.fn().mockResolvedValue(undefined);
    getBatteryVoltage = vi.fn().mockResolvedValue({ batteryMilliVolts: 4200 });
    getStatsCore = vi.fn().mockResolvedValue({
      type: 0,
      raw: new Uint8Array(9),
      data: { batteryMilliVolts: 4123, uptimeSecs: 456, queueLen: 5 },
    });
    getStatsRadio = vi.fn().mockResolvedValue({
      type: 1,
      raw: new Uint8Array([1]),
      data: {
        noiseFloor: -110,
        lastRssi: -89,
        lastSnr: 6.5,
        txAirSecs: 12,
        rxAirSecs: 34,
      },
    });
    getStatsPackets = vi.fn().mockResolvedValue({
      type: 2,
      raw: new Uint8Array([2]),
      data: {
        recv: 100,
        sent: 50,
        nSentFlood: 5,
        nSentDirect: 10,
        nRecvFlood: 15,
        nRecvDirect: 20,
        nRecvErrors: 2,
      },
    });
    sendFloodAdvert = sendFloodAdvertMock;
    sendToRadioFrame = vi.fn().mockImplementation((data: Uint8Array) => {
      touch(data);
      // Pre-v3 DeviceInfo → fetchMeshcoreInitChannels falls back to getChannels().
      this.emit('rx', new Uint8Array([13, 2, 0, 0, 0, 0, 0, 0]));
    });
  }

  class MockSerialConnection {
    async write(bytes: Uint8Array) {
      await Promise.resolve();
      touch(bytes);
    }
    async onDataReceived(value: Uint8Array) {
      await Promise.resolve();
      touch(value);
    }
    async onConnected() {
      await Promise.resolve();
    }
    onDisconnected() {
      return undefined;
    }
    close = vi.fn().mockResolvedValue(undefined);
    on() {
      return undefined;
    }
    off() {
      return undefined;
    }
    once() {
      return undefined;
    }
    emit() {
      return undefined;
    }
    sendToRadioFrame = vi
      .fn()
      .mockRejectedValue(new Error('Radio did not report a supported channel capacity'));
  }

  class MockConnection {
    async write(bytes: Uint8Array) {
      await Promise.resolve();
      touch(bytes);
    }
    async sendToRadioFrame(data: Uint8Array) {
      await Promise.resolve();
      touch(data);
    }
    async onConnected() {
      await Promise.resolve();
    }
    onDisconnected() {
      return undefined;
    }
    onFrameReceived(frame: Uint8Array) {
      touch(frame);
      return undefined;
    }
    close = vi.fn().mockResolvedValue(undefined);
    on() {
      return undefined;
    }
    off() {
      return undefined;
    }
    once() {
      return undefined;
    }
    emit() {
      return undefined;
    }
  }

  return {
    CayenneLpp: { parse: vi.fn().mockReturnValue([]) },
    Connection: MockConnection,
    SerialConnection: MockSerialConnection,
    WebSerialConnection: MockWebSerialConnection,
  };
});

function makeMockSerialPort() {
  return {
    open: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
    getInfo: vi.fn().mockReturnValue({ usbVendorId: 0x1234, usbProductId: 0x5678 }),
  };
}

async function connectConfiguredRuntime() {
  const port = makeMockSerialPort();
  Object.defineProperty(navigator, 'serial', {
    configurable: true,
    value: {
      requestPort: vi.fn().mockResolvedValue(port),
    },
  });

  const { result } = renderHook(() => useMeshcoreRuntime());

  await waitFor(() => {
    expect(window.electronAPI.db.getMeshcoreIdentityHydration).toHaveBeenCalled();
  });

  await act(async () => {
    await result.current.connect('serial');
  });

  await waitFor(() => {
    expect(result.current.state.status).toBe('configured');
  });

  expect(result.current.state.myNodeNum).toBe(MY_NODE_ID);
  return result;
}

describe('useMeshcoreRuntime traceRoute one-hop path synthesis', () => {
  beforeEach(() => {
    resetMeshcoreRuntimeElectronMocks();
    clearMeshcorePubKeyRegistry();
    useNodeStore.setState({ nodes: {}, traceRoutes: {}, waypoints: {}, neighborInfo: {} });
    getContactsMock.mockReset();
    getContactsMock.mockResolvedValue([]);
    startMeshcoreTracePathMultiplexedMock.mockReset();
    startMeshcoreTracePathMultiplexedMock.mockResolvedValue({
      pathLen: 2,
      pathHashes: [RELAY_PUBKEY[0], REMOTE_PUBKEY[0]],
      pathSnrs: [4, 8],
      lastSnr: 1.25,
      tag: 7,
    });
    usePathHistoryStore.setState({ records: new Map(), lruOrder: [] });
    getSelfInfoMock.mockResolvedValue({
      name: 'SelfRadio',
      publicKey: SELF_PUBKEY,
      type: 1,
      txPower: 22,
      radioFreq: 902_000_000,
    });
    vi.mocked(window.electronAPI.db.getMeshcoreMessagesForHydration).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.getNodes).mockResolvedValue([]);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends a synthesized [relayPrefix, destPrefix] path for a 1-hop target with a known 0-hop repeater', async () => {
    const contacts = [
      makeRepeaterContactRow({
        nodeId: RELAY_NODE_ID,
        pubKeyHex: RELAY_PUBKEY_HEX,
        hopsAway: 0,
        advName: 'FNL-LONGM-NV0N-RE-0647',
      }),
      makeRepeaterContactRow({
        nodeId: REMOTE_NODE_ID,
        pubKeyHex: REMOTE_PUBKEY_HEX,
        hopsAway: 1,
        advName: 'DEN-LYONS-RBTMT-RC-0700',
      }),
    ];
    vi.mocked(window.electronAPI.db.getMeshcoreIdentityHydration).mockResolvedValue({
      contacts,
      nodes: [],
      hopHistory: [],
      messages: [],
    });
    getContactsMock.mockResolvedValue([
      makeRadioContact(RELAY_PUBKEY, 'FNL-LONGM-NV0N-RE-0647'),
      makeRoutedRadioContact({
        pubKey: REMOTE_PUBKEY,
        advName: 'DEN-LYONS-RBTMT-RC-0700',
        outPathLenByte: 0xff,
        route: [],
        staleTail: [0x99],
      }),
    ]);
    // Direct tries time out; the synthesized relay path answers.
    startMeshcoreTracePathMultiplexedMock.mockImplementation((_conn, path: Uint8Array) => {
      if (path.length <= 8 && path.every((b, i) => b === REMOTE_PUBKEY[i])) {
        return Promise.reject(new Error('timeout'));
      }
      return Promise.resolve({
        pathLen: path.length,
        pathHashes: Array.from(path),
        pathSnrs: [4, 8],
        lastSnr: 1.25,
        tag: 7,
      });
    });

    const result = await connectConfiguredRuntime();

    expect(result.current.nodes.get(RELAY_NODE_ID)?.hops_away).toBe(0);
    expect(result.current.nodes.get(RELAY_NODE_ID)?.hw_model).toBe('Repeater');
    expect(result.current.nodes.get(REMOTE_NODE_ID)?.hops_away).toBe(1);

    vi.useFakeTimers();

    let tracePromise: Promise<boolean>;
    await act(async () => {
      tracePromise = result.current.traceRoute(REMOTE_NODE_ID);
      await vi.advanceTimersByTimeAsync(ONE_HOP_FULL_PRIME_MS);
    });

    await act(async () => {
      await tracePromise!;
    });

    expect(result.current.meshcorePingErrors.get(REMOTE_NODE_ID)).not.toBe(
      MESHCORE_PING_NO_ROUTE_ERROR_MSG,
    );
    expect(startMeshcoreTracePathMultiplexedMock).toHaveBeenCalled();
    const expected = new Uint8Array([RELAY_PUBKEY[0], REMOTE_PUBKEY[0], RELAY_PUBKEY[0]]);
    const routed = startMeshcoreTracePathMultiplexedMock.mock.calls.find((call) => {
      const path = call[1] as Uint8Array;
      return path.length === expected.length && path.every((byte, i) => byte === expected[i]);
    });
    // Auto-return: relay → dest → relay so TraceData comes back to the companion.
    expect(routed?.[1]).toEqual(expected);
  });

  it('fast-fails pingNoRoute when no 0-hop repeater relay is known for 1-hop', async () => {
    vi.mocked(window.electronAPI.db.getMeshcoreIdentityHydration).mockResolvedValue({
      contacts: [
        makeRepeaterContactRow({
          nodeId: REMOTE_NODE_ID,
          pubKeyHex: REMOTE_PUBKEY_HEX,
          hopsAway: 1,
          advName: 'DEN-LYONS-RBTMT-RC-0700',
        }),
      ],
      nodes: [],
      hopHistory: [],
      messages: [],
    });
    getContactsMock.mockResolvedValue([
      makeRoutedRadioContact({
        pubKey: REMOTE_PUBKEY,
        advName: 'DEN-LYONS-RBTMT-RC-0700',
        outPathLenByte: 0xff,
        route: [],
      }),
    ]);
    startMeshcoreTracePathMultiplexedMock.mockRejectedValue(new Error('timeout'));

    const result = await connectConfiguredRuntime();
    expect(result.current.nodes.get(REMOTE_NODE_ID)?.hops_away).toBe(1);

    vi.useFakeTimers();

    let tracePromise: Promise<boolean>;
    await act(async () => {
      tracePromise = result.current.traceRoute(REMOTE_NODE_ID);
      await vi.advanceTimersByTimeAsync(ONE_HOP_FULL_PRIME_MS);
    });

    await act(async () => {
      const ok = await tracePromise!;
      expect(ok).toBe(false);
    });

    expect(result.current.meshcorePingErrors.get(REMOTE_NODE_ID)).toBe(
      MESHCORE_PING_NO_ROUTE_ERROR_MSG,
    );
    expect(startMeshcoreTracePathMultiplexedMock).toHaveBeenCalledTimes(2);
  });
});

/** Keys whose first three bytes all differ, so 1-, 2- and 3-byte hashes are distinct. */
function makeKey(lead: [number, number, number]): Uint8Array {
  const key = new Uint8Array(32).fill(0x5a);
  key.set(lead, 0);
  return key;
}

function keyHex(key: Uint8Array): string {
  return Array.from(key, (x) => x.toString(16).padStart(2, '0')).join('');
}

const NEAR = { name: 'near', pubKey: makeKey([0x57, 0xa1, 0x11]) };
const MID = { name: 'mid', pubKey: makeKey([0x21, 0xb2, 0x12]) };
const FAR = { name: 'far', pubKey: makeKey([0x07, 0xc3, 0x13]) };
const FAR_NODE_ID = pubkeyToNodeId(FAR.pubKey);

/**
 * A contact as meshcore.js hands it over: a 64-byte path buffer and the path length byte read
 * as int8. `staleTail` stands for bytes a longer, older route left behind the current one.
 */
function makeRoutedRadioContact(opts: {
  pubKey: Uint8Array;
  advName: string;
  outPathLenByte: number;
  route: number[];
  staleTail?: number[];
}) {
  const outPath = new Uint8Array(64);
  outPath.set(opts.route, 0);
  outPath.set(opts.staleTail ?? [], opts.route.length);
  return {
    publicKey: opts.pubKey,
    advName: opts.advName,
    type: 2,
    lastAdvert: 1_700_000_000,
    advLat: 0,
    advLon: 0,
    outPath,
    outPathLen: opts.outPathLenByte > 127 ? opts.outPathLenByte - 256 : opts.outPathLenByte,
  };
}

interface RadioRouteScenario {
  name: string;
  relays: { name: string; pubKey: Uint8Array }[];
  outPathLenByte: number;
  route: number[];
  staleTail?: number[];
  wirePath: number[];
  wireFlags: number;
}

const RADIO_ROUTE_SCENARIOS: RadioRouteScenario[] = [
  {
    name: 'one relay, 1-byte hashes',
    relays: [NEAR],
    outPathLenByte: 0x01,
    route: [0x57],
    staleTail: [0xee, 0xdd],
    wirePath: [0x57, 0x07, 0x57],
    wireFlags: 0,
  },
  {
    name: 'one relay, 2-byte hashes',
    relays: [NEAR],
    outPathLenByte: 0x41,
    route: [0x57, 0xa1],
    staleTail: [0xee, 0xdd],
    wirePath: [0x57, 0xa1, 0x07, 0xc3, 0x57, 0xa1],
    wireFlags: 1,
  },
  {
    name: 'one relay, 3-byte hashes (sent as 2-byte entries)',
    relays: [NEAR],
    outPathLenByte: 0x81,
    route: [0x57, 0xa1, 0x11],
    staleTail: [0xee, 0xdd],
    wirePath: [0x57, 0xa1, 0x07, 0xc3, 0x57, 0xa1],
    wireFlags: 1,
  },
  {
    name: 'two relays, 1-byte hashes',
    relays: [NEAR, MID],
    outPathLenByte: 0x02,
    route: [0x57, 0x21],
    staleTail: [0xee],
    wirePath: [0x57, 0x21, 0x07, 0x21, 0x57],
    wireFlags: 0,
  },
  {
    name: 'two relays, 2-byte hashes',
    relays: [NEAR, MID],
    outPathLenByte: 0x42,
    route: [0x57, 0xa1, 0x21, 0xb2],
    wirePath: [0x57, 0xa1, 0x21, 0xb2, 0x07, 0xc3, 0x21, 0xb2, 0x57, 0xa1],
    wireFlags: 1,
  },
  {
    name: 'two relays, 3-byte hashes (sent as 2-byte entries)',
    relays: [NEAR, MID],
    outPathLenByte: 0x82,
    route: [0x57, 0xa1, 0x11, 0x21, 0xb2, 0x12],
    wirePath: [0x57, 0xa1, 0x21, 0xb2, 0x07, 0xc3, 0x21, 0xb2, 0x57, 0xa1],
    wireFlags: 1,
  },
];

const ONE_RELAY_SCENARIOS = RADIO_ROUTE_SCENARIOS.filter(({ relays }) => relays.length === 1);
const TWO_RELAY_SCENARIOS = RADIO_ROUTE_SCENARIOS.filter(({ relays }) => relays.length === 2);

describe('useMeshcoreRuntime traceRoute over a route the radio knows', () => {
  beforeEach(() => {
    resetMeshcoreRuntimeElectronMocks();
    localStorage.clear();
    clearMeshcorePubKeyRegistry();
    useNodeStore.setState({ nodes: {}, traceRoutes: {}, waypoints: {}, neighborInfo: {} });
    getContactsMock.mockReset();
    sendFloodAdvertMock.mockReset().mockResolvedValue(undefined);
    startMeshcoreTracePathMultiplexedMock.mockReset();
    vi.mocked(window.electronAPI.db.getMeshcorePathHistory).mockResolvedValue([]);
    usePathHistoryStore.setState({ records: new Map(), lruOrder: [] });
    getSelfInfoMock.mockResolvedValue({
      name: 'SelfRadio',
      publicKey: SELF_PUBKEY,
      type: 1,
      txPower: 22,
      radioFreq: 902_000_000,
    });
    vi.mocked(window.electronAPI.db.getMeshcoreMessagesForHydration).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.getNodes).mockResolvedValue([]);
    vi.mocked(window.electronAPI.db.getMeshcoreIdentityHydration).mockResolvedValue({
      contacts: [],
      nodes: [],
      hopHistory: [],
      messages: [],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** The radio confirms the trace that was started with these arguments. */
  function confirmSend(args: unknown[]) {
    (args[5] as () => void)();
  }

  /** Answer each trace the way a mesh of these nodes would, or never if it cannot return. */
  function answerTracesLikeFirmware(relays: RadioRouteScenario['relays']) {
    const mesh = meshcoreTraceSimChain(relays, FAR);
    startMeshcoreTracePathMultiplexedMock.mockImplementation((...args: unknown[]) => {
      const path = args[1] as Uint8Array;
      const flags = (args[4] as number | undefined) ?? 0;
      confirmSend(args);
      const sim = simulateMeshcoreTrace(mesh, path, flags);
      if (!sim.returned) return Promise.reject(new Error('timeout'));
      return Promise.resolve({
        pathLen: path.length >> (flags & 3),
        pathLenByte: path.length,
        flags,
        pathHashes: Array.from(path),
        pathSnrs: Array.from({ length: sim.snrCount }, () => 20),
        lastSnr: 6,
        tag: 7,
      });
    });
  }

  async function pingFar(result: Awaited<ReturnType<typeof connectConfiguredRuntime>>) {
    let ok = false;
    await act(async () => {
      const tracePromise = result.current.traceRoute(FAR_NODE_ID);
      await vi.advanceTimersByTimeAsync(ONE_HOP_FULL_PRIME_MS);
      ok = await tracePromise;
    });
    return ok;
  }

  it.each(RADIO_ROUTE_SCENARIOS)(
    'ping comes back through $name',
    async ({ relays, outPathLenByte, route, staleTail, wirePath, wireFlags }) => {
      getContactsMock.mockResolvedValue([
        makeRoutedRadioContact({
          pubKey: FAR.pubKey,
          advName: 'DEN-FAR-RC',
          outPathLenByte,
          route,
          staleTail,
        }),
      ]);
      answerTracesLikeFirmware(relays);

      const result = await connectConfiguredRuntime();
      expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(relays.length);

      vi.useFakeTimers();
      const ok = await pingFar(result);

      expect(startMeshcoreTracePathMultiplexedMock).toHaveBeenCalledTimes(1);
      const call = startMeshcoreTracePathMultiplexedMock.mock.calls[0];
      expect(Array.from(call?.[1] as Uint8Array)).toEqual(wirePath);
      expect(call?.[4] ?? 0).toBe(wireFlags);
      expect(result.current.meshcorePingErrors.get(FAR_NODE_ID)).toBeUndefined();
      expect(ok).toBe(true);
      expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(relays.length);
      const shown = result.current.meshcoreTraceResults.get(FAR_NODE_ID);
      expect(shown?.pathLen).toBe(relays.length + 1);
      // The reply covers the round trip; the result keeps the outbound leg: the relays and
      // the repeater, one SNR per relay, and the SNR the repeater heard the trace at.
      const entryBytes = 1 << wireFlags;
      expect(shown?.pathHashes).toEqual(wirePath.slice(0, (relays.length + 1) * entryBytes));
      expect(shown?.pathSnrs).toHaveLength(relays.length);
      expect(shown?.lastSnr).toBe(5);
      // The verified route is saved to path history in its stored shape at every hash size
      // (1-byte hashes: the relays plus the one trailing byte the app slices with them).
      const storedRoute =
        outPathLenByte < 0x40 ? [...route, ...(staleTail ?? []).slice(0, 1)] : route;
      expect(usePathHistoryStore.getState().records.get(FAR_NODE_ID)?.[0]?.pathBytes).toEqual(
        storedRoute,
      );
    },
  );

  /** The app saved a hop count for the far repeater in an earlier session. */
  function savedHops(hopsAway: number | null) {
    const row = makeRepeaterContactRow({
      nodeId: FAR_NODE_ID,
      pubKeyHex: keyHex(FAR.pubKey),
      hopsAway,
      advName: 'DEN-FAR-RC',
    });
    vi.mocked(window.electronAPI.db.getMeshcoreIdentityHydration).mockResolvedValue({
      contacts: [row],
      nodes: [],
      hopHistory: [],
      messages: [],
    });
    vi.mocked(window.electronAPI.db.getMeshcoreContacts).mockResolvedValue([row]);
  }

  function sentWirePaths(): number[][] {
    return startMeshcoreTracePathMultiplexedMock.mock.calls.map((call) =>
      Array.from(call[1] as Uint8Array),
    );
  }

  // The app keeps the lowest hop count it ever saw, so a repeater once heard over one relay
  // still shows one hop after the radio's route grew to two.
  it.each(TWO_RELAY_SCENARIOS)(
    'ping takes the whole route of the radio when the app shows fewer hops: $name',
    async ({ relays, outPathLenByte, route, staleTail, wirePath }) => {
      savedHops(1);
      getContactsMock.mockResolvedValue([
        makeRoutedRadioContact({
          pubKey: FAR.pubKey,
          advName: 'DEN-FAR-RC',
          outPathLenByte,
          route,
          staleTail,
        }),
      ]);
      answerTracesLikeFirmware(relays);
      const result = await connectConfiguredRuntime();
      expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(1);

      vi.useFakeTimers();
      const ok = await pingFar(result);

      expect(sentWirePaths()).toEqual([wirePath]);
      expect(ok).toBe(true);
      expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(2);
    },
  );

  it('ping keeps the route it read at connect when the radio does not list contacts again', async () => {
    const scenario = TWO_RELAY_SCENARIOS[1];
    savedHops(1);
    getContactsMock.mockResolvedValue([
      makeRoutedRadioContact({
        pubKey: FAR.pubKey,
        advName: 'DEN-FAR-RC',
        outPathLenByte: scenario.outPathLenByte,
        route: scenario.route,
      }),
    ]);
    answerTracesLikeFirmware(scenario.relays);
    const result = await connectConfiguredRuntime();
    getContactsMock.mockRejectedValue(new Error('radio busy'));

    vi.useFakeTimers();
    const ok = await pingFar(result);

    expect(sentWirePaths()).toEqual([scenario.wirePath]);
    expect(ok).toBe(true);
  });

  // The radio sends all 64 path bytes with every contact and only the length byte says how
  // many are the route. A repeater that was once reached through relays and is now heard
  // direct keeps the old relay hashes in the buffer.
  it.each([
    {
      name: 'a 1-byte length, two leftover bytes',
      outPathLenByte: 0x00,
      leftover: [0x57, 0x21],
      wirePath: [0x07],
      wireFlags: 0,
    },
    {
      name: 'a 1-byte length, three leftover bytes',
      outPathLenByte: 0x00,
      leftover: [0x57, 0x21, 0xee],
      wirePath: [0x07],
      wireFlags: 0,
    },
    {
      name: 'a 1-byte length, one leftover byte that is a neighbour',
      outPathLenByte: 0x00,
      leftover: [0x57],
      wirePath: [0x07],
      wireFlags: 0,
    },
    {
      name: 'a 2-byte length, a leftover 2-byte route',
      outPathLenByte: 0x40,
      leftover: [0xee, 0xdd],
      wirePath: [0x07, 0xc3],
      wireFlags: 1,
    },
    {
      name: 'a 3-byte length, a leftover 3-byte route',
      outPathLenByte: 0x80,
      leftover: [0x57, 0xa1, 0x11],
      wirePath: [0x07, 0xc3],
      wireFlags: 1,
    },
  ])(
    'a repeater the radio lists as direct is pinged by its own key with $name',
    async ({ outPathLenByte, leftover, wirePath, wireFlags }) => {
      getContactsMock.mockResolvedValue([
        makeRoutedRadioContact({
          pubKey: FAR.pubKey,
          advName: 'DEN-FAR-RC',
          outPathLenByte,
          route: [],
          staleTail: leftover,
        }),
      ]);
      // The repeater is in direct range; a second repeater hears both ends.
      const mesh = {
        companion: 'companion',
        nodes: [
          { name: NEAR.name, pubKey: NEAR.pubKey, forwards: true },
          { name: FAR.name, pubKey: FAR.pubKey, forwards: true },
        ],
        links: [
          ['companion', NEAR.name],
          ['companion', FAR.name],
          [NEAR.name, FAR.name],
        ] as [string, string][],
      };
      const answeredBy: string[][] = [];
      startMeshcoreTracePathMultiplexedMock.mockImplementation((...args: unknown[]) => {
        const path = args[1] as Uint8Array;
        const flags = (args[4] as number | undefined) ?? 0;
        const sim = simulateMeshcoreTrace(mesh, path, flags);
        if (!sim.returned) return Promise.reject(new Error('timeout'));
        answeredBy.push(sim.forwardedBy);
        return Promise.resolve({
          pathLen: path.length >> (flags & 3),
          pathLenByte: path.length,
          flags,
          pathHashes: Array.from(path),
          pathSnrs: Array.from({ length: sim.snrCount }, () => 20),
          lastSnr: 6,
          tag: 7,
        });
      });

      const result = await connectConfiguredRuntime();

      vi.useFakeTimers();
      const ok = await pingFar(result);

      expect(result.current.meshcorePingErrors.get(FAR_NODE_ID)).toBeUndefined();
      expect(ok).toBe(true);
      expect(startMeshcoreTracePathMultiplexedMock).toHaveBeenCalledTimes(1);
      const call = startMeshcoreTracePathMultiplexedMock.mock.calls[0];
      expect(Array.from(call?.[1] as Uint8Array)).toEqual(wirePath);
      expect(call?.[4] ?? 0).toBe(wireFlags);
      // The pinged repeater answered, not a neighbour named by the leftover bytes.
      expect(answeredBy).toEqual([[FAR.name]]);
      expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(0);
    },
  );

  // A Status or Telemetry timeout resets the contact's route to unknown (0xFF) before the
  // flood resend; when no path comes back the radio keeps that length. The buffer still holds
  // the older route's relay hashes, which the app reads as hops.
  function routeResetContact(staleTail: number[]) {
    return makeRoutedRadioContact({
      pubKey: FAR.pubKey,
      advName: 'DEN-FAR-RC',
      outPathLenByte: 0xff,
      route: [],
      staleTail,
    });
  }

  function answerTracesIn(mesh: Parameters<typeof simulateMeshcoreTrace>[0]) {
    startMeshcoreTracePathMultiplexedMock.mockImplementation((...args: unknown[]) => {
      const path = args[1] as Uint8Array;
      const flags = (args[4] as number | undefined) ?? 0;
      confirmSend(args);
      const sim = simulateMeshcoreTrace(mesh, path, flags);
      if (!sim.returned) return Promise.reject(new Error('timeout'));
      return Promise.resolve({
        pathLen: path.length >> (flags & 3),
        pathLenByte: path.length,
        flags,
        pathHashes: Array.from(path),
        pathSnrs: Array.from({ length: sim.snrCount }, () => 20),
        lastSnr: 6,
        tag: 7,
      });
    });
  }

  /** A route over both relays in the shape path history keeps it, and how a ping sends it. */
  const HELD_ROUTES = [
    { hashSize: 1, stored: [0x57, 0x21, 0x07], ownPrefix: [0x07] },
    { hashSize: 2, stored: [0x57, 0xa1, 0x21, 0xb2], ownPrefix: [0x07, 0xc3] },
    { hashSize: 3, stored: [0x57, 0xa1, 0x11, 0x21, 0xb2, 0x12], ownPrefix: [0x07, 0xc3] },
  ].map((held, i) => ({ ...held, wirePath: TWO_RELAY_SCENARIOS[i].wirePath }));
  const HELD_2_BYTE = HELD_ROUTES[1];
  const FULL_KEY_ENTRY = Array.from(FAR.pubKey.subarray(0, 8));

  function useHashSize(hashSize: number) {
    mergeAppSetting('meshcorePathHashMode', hashSize - 1, 'ping test');
  }

  function rememberRoute(stored: number[], hopCount = 2) {
    usePathHistoryStore.getState().recordPathUpdated(FAR_NODE_ID, stored, hopCount, false);
  }

  const IN_RANGE = {
    companion: 'companion',
    nodes: [{ name: FAR.name, pubKey: FAR.pubKey, forwards: true }],
    links: [['companion', FAR.name]] as [string, string][],
  };

  // The radio lost its route (0xFF) or the contact, but path history still has a route over two
  // relays, which the Repeaters panel shows. The saved hop count is missing or does not match.
  it.each([
    ...HELD_ROUTES.map((held) => ({ ...held, hops: null })),
    { ...HELD_2_BYTE, hops: 0 },
    { ...HELD_2_BYTE, hops: 1 },
    { ...HELD_2_BYTE, hops: 3 },
  ])(
    'ping falls back to the known route when the radio has none: $hashSize-byte hashes, $hops hops saved',
    async ({ hashSize, stored, ownPrefix, wirePath, hops }) => {
      useHashSize(hashSize);
      savedHops(hops);
      rememberRoute(stored);
      getContactsMock.mockResolvedValue([routeResetContact([])]);
      answerTracesLikeFirmware([NEAR, MID]);
      const result = await connectConfiguredRuntime();
      expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(hops ?? undefined);

      vi.useFakeTimers();
      const ok = await pingFar(result);

      expect(sentWirePaths()).toEqual([ownPrefix, FULL_KEY_ENTRY, wirePath]);
      expect(ok).toBe(true);
      expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(2);
    },
  );

  // The app keeps the routes of the 50 contacts used last in memory, the others in its database.
  it('the first ping finds a known route that only the database has', async () => {
    useHashSize(2);
    savedHops(1);
    getContactsMock.mockResolvedValue([routeResetContact([])]);
    answerTracesLikeFirmware([NEAR, MID]);
    const result = await connectConfiguredRuntime();
    const { stored, ownPrefix, wirePath } = HELD_2_BYTE;
    vi.mocked(window.electronAPI.db.getMeshcorePathHistory).mockResolvedValue([
      {
        id: 1,
        node_id: FAR_NODE_ID,
        path_hash: computePathHash(stored),
        hop_count: 2,
        path_bytes: JSON.stringify(stored),
        was_flood_discovery: 0,
        success_count: 1,
        failure_count: 0,
        trip_time_ms: 900,
        route_weight: 1,
        last_success_ts: 1_790_000_000_000,
        created_at: 1_790_000_000_000,
        updated_at: 1_790_000_000_000,
      },
    ]);

    vi.useFakeTimers();
    const ok = await pingFar(result);

    expect(sentWirePaths()).toEqual([ownPrefix, FULL_KEY_ENTRY, wirePath]);
    expect(ok).toBe(true);
  });

  it.each(['the radio disconnects', 'the user cancels it'])(
    'a ping sends nothing when %s while the known route is read',
    async (reason) => {
      savedHops(1);
      getContactsMock.mockResolvedValue([routeResetContact([])]);
      answerTracesIn(IN_RANGE);
      const result = await connectConfiguredRuntime();
      const cancel = new AbortController();
      vi.mocked(window.electronAPI.db.getMeshcorePathHistory).mockImplementation(async () => {
        if (reason === 'the user cancels it') cancel.abort();
        else await result.current.disconnect();
        return [];
      });

      const outcome = await act(() => result.current.traceRouteOutcome(FAR_NODE_ID, cancel.signal));

      expect(outcome).toMatchObject({ outcome: 'cancelled' });
      expect(sentWirePaths()).toEqual([]);
    },
  );

  it.each([1, 3])(
    'ping sends a contact that is not on the radio over the known route, %s hops saved',
    async (hops) => {
      useHashSize(2);
      savedHops(hops);
      rememberRoute(HELD_2_BYTE.stored);
      getContactsMock.mockResolvedValue([]);
      answerTracesLikeFirmware([NEAR, MID]);
      const result = await connectConfiguredRuntime();

      vi.useFakeTimers();
      const ok = await pingFar(result);

      expect(sentWirePaths()).toEqual([HELD_2_BYTE.wirePath]);
      expect(ok).toBe(true);
    },
  );

  // Last heard direct, or no hop count saved: the node can be in range and its old route dead.
  it.each([0, null])(
    'a contact that is not on the radio is tried direct before an old route, %s hops saved',
    async (hops) => {
      useHashSize(2);
      savedHops(hops);
      rememberRoute(HELD_2_BYTE.stored);
      getContactsMock.mockResolvedValue([]);
      answerTracesIn(IN_RANGE);
      const result = await connectConfiguredRuntime();
      expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(hops ?? undefined);

      vi.useFakeTimers();
      const ok = await pingFar(result);

      expect(sentWirePaths()).toEqual([HELD_2_BYTE.ownPrefix]);
      expect(ok).toBe(true);
      expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(0);
    },
  );

  it.each([0, null])(
    'a contact that is not on the radio and does not answer direct is sent over the known route, %s hops saved',
    async (hops) => {
      useHashSize(2);
      savedHops(hops);
      rememberRoute(HELD_2_BYTE.stored);
      getContactsMock.mockResolvedValue([]);
      answerTracesLikeFirmware([NEAR, MID]);
      const result = await connectConfiguredRuntime();

      vi.useFakeTimers();
      const ok = await pingFar(result);

      expect(sentWirePaths()).toEqual([
        HELD_2_BYTE.ownPrefix,
        FULL_KEY_ENTRY,
        HELD_2_BYTE.wirePath,
      ]);
      expect(ok).toBe(true);
    },
  );

  // After a route reset the contact's buffer still holds the relay hashes. Two- and three-byte
  // hashes were counted as one hop per byte, so the route did not fit its own hop count.
  it.each(HELD_ROUTES.filter(({ hashSize }) => hashSize > 1))(
    'ping falls back to the $hashSize-byte route the radio left in its path buffer',
    async ({ hashSize, stored, ownPrefix, wirePath }) => {
      useHashSize(hashSize);
      getContactsMock.mockResolvedValue([routeResetContact(stored)]);
      answerTracesLikeFirmware([NEAR, MID]);
      const result = await connectConfiguredRuntime();

      vi.useFakeTimers();
      const ok = await pingFar(result);

      expect(sentWirePaths()).toEqual([ownPrefix, FULL_KEY_ENTRY, wirePath]);
      expect(ok).toBe(true);
    },
  );

  it('ping prefers the known route to a path buffer that still has a longer one behind it', async () => {
    useHashSize(2);
    rememberRoute(HELD_2_BYTE.stored);
    getContactsMock.mockResolvedValue([routeResetContact([...HELD_2_BYTE.stored, 0x99, 0xee])]);
    answerTracesLikeFirmware([NEAR, MID]);
    const result = await connectConfiguredRuntime();

    vi.useFakeTimers();
    const ok = await pingFar(result);

    expect(sentWirePaths()).toEqual([HELD_2_BYTE.ownPrefix, FULL_KEY_ENTRY, HELD_2_BYTE.wirePath]);
    expect(ok).toBe(true);
  });

  it('ping does not take its own direct answer for a route over a relay', async () => {
    useHashSize(2);
    getContactsMock.mockResolvedValue([routeResetContact([])]);
    answerTracesIn(IN_RANGE);
    const result = await connectConfiguredRuntime();
    vi.useFakeTimers();
    expect(await pingFar(result)).toBe(true);

    // Out of range now, and no route is known.
    startMeshcoreTracePathMultiplexedMock.mockReset();
    answerTracesLikeFirmware([NEAR]);
    expect(await pingFar(result)).toBe(false);

    expect(sentWirePaths()).toEqual([HELD_2_BYTE.ownPrefix, FULL_KEY_ENTRY]);
  });

  // The radio had the route in an earlier session, while the app showed fewer hops. The app
  // writes path history when the radio reports a path, for that contact and for all others.
  it.each([
    { name: 'its own path update', updated: FAR, recordedBefore: false },
    { name: 'the path update of another contact', updated: NEAR, recordedBefore: false },
    { name: 'a record with the displayed hops', updated: NEAR, recordedBefore: true },
  ])(
    'a route of the radio is remembered with its own hop count: $name',
    async ({ updated, recordedBefore }) => {
      useHashSize(2);
      savedHops(1);
      if (recordedBefore) rememberRoute(HELD_2_BYTE.stored, 1);
      getContactsMock.mockResolvedValue([
        makeRoutedRadioContact({
          pubKey: NEAR.pubKey,
          advName: 'DEN-NEAR-RC',
          outPathLenByte: 0x40,
          route: [],
        }),
        makeRoutedRadioContact({
          pubKey: FAR.pubKey,
          advName: 'DEN-FAR-RC',
          outPathLenByte: 0x42,
          route: HELD_2_BYTE.stored,
        }),
      ]);
      await connectConfiguredRuntime();
      vi.useFakeTimers();
      await act(async () => {
        radioLink.emit?.(129, { publicKey: updated.pubKey });
        await vi.advanceTimersByTimeAsync(5_000);
      });
      vi.useRealTimers();
      cleanup();

      // Started again after the radio reset the route.
      getContactsMock.mockResolvedValue([routeResetContact([])]);
      answerTracesLikeFirmware([NEAR, MID]);
      const result = await connectConfiguredRuntime();
      vi.useFakeTimers();
      const ok = await pingFar(result);

      expect(sentWirePaths()).toEqual([
        HELD_2_BYTE.ownPrefix,
        FULL_KEY_ENTRY,
        HELD_2_BYTE.wirePath,
      ]);
      expect(ok).toBe(true);
    },
  );

  it('a route reset does not change the hop count of a remembered route', async () => {
    useHashSize(2);
    rememberRoute(HELD_2_BYTE.stored);
    getContactsMock.mockResolvedValue([routeResetContact(HELD_2_BYTE.stored)]);
    await connectConfiguredRuntime();
    vi.useFakeTimers();
    await act(async () => {
      radioLink.emit?.(129, { publicKey: NEAR.pubKey });
      await vi.advanceTimersByTimeAsync(5_000);
    });

    expect(usePathHistoryStore.getState().records.get(FAR_NODE_ID)).toMatchObject([
      { pathBytes: HELD_2_BYTE.stored, hopCount: 2 },
    ]);
  });

  /** Pings with no route known while the radio learns `learned` from elsewhere meanwhile. */
  async function pingWhileRadioLearns(
    learned: ReturnType<typeof makeRoutedRadioContact>,
    { hops = 3, reportsPath = false } = {},
  ) {
    savedHops(hops);
    getContactsMock.mockResolvedValue([routeResetContact([])]);
    answerTracesLikeFirmware([NEAR, MID]);
    const result = await connectConfiguredRuntime();
    vi.useFakeTimers();
    setTimeout(() => {
      getContactsMock.mockResolvedValue([learned]);
      if (reportsPath) radioLink.emit?.(129, { publicKey: FAR.pubKey });
    }, 18_000);
    return pingFar(result);
  }

  it.each(HELD_ROUTES.map((held, i) => ({ ...held, len: TWO_RELAY_SCENARIOS[i].outPathLenByte })))(
    'a $hashSize-byte route the radio learns during the ping is used with its own hop count',
    async ({ hashSize, stored, ownPrefix, wirePath, len }) => {
      useHashSize(hashSize);
      const ok = await pingWhileRadioLearns(
        makeRoutedRadioContact({
          pubKey: FAR.pubKey,
          advName: 'DEN-FAR-RC',
          outPathLenByte: len,
          route: stored,
        }),
      );

      expect(sentWirePaths()).toEqual([ownPrefix, FULL_KEY_ENTRY, wirePath]);
      expect(ok).toBe(true);
    },
  );

  it('the direct tries are not repeated when the radio lists the contact as direct meanwhile', async () => {
    useHashSize(2);
    const ok = await pingWhileRadioLearns(
      makeRoutedRadioContact({
        pubKey: FAR.pubKey,
        advName: 'DEN-FAR-RC',
        outPathLenByte: 0x40,
        route: [],
      }),
      { hops: 1, reportsPath: true },
    );

    expect(sentWirePaths()).toEqual([HELD_2_BYTE.ownPrefix, FULL_KEY_ENTRY]);
    expect(ok).toBe(false);
  });

  it('a contact the radio reaches direct is not sent over an older route', async () => {
    useHashSize(2);
    savedHops(2);
    rememberRoute(HELD_2_BYTE.stored);
    getContactsMock.mockResolvedValue([
      makeRoutedRadioContact({
        pubKey: FAR.pubKey,
        advName: 'DEN-FAR-RC',
        outPathLenByte: 0x40,
        route: [],
      }),
    ]);
    answerTracesLikeFirmware([NEAR, MID]);
    const result = await connectConfiguredRuntime();

    vi.useFakeTimers();
    expect(await pingFar(result)).toBe(false);

    expect(sentWirePaths()).toEqual([HELD_2_BYTE.ownPrefix, FULL_KEY_ENTRY]);
  });

  it('a direct answer does not count as a success of the known route', async () => {
    useHashSize(2);
    savedHops(2);
    rememberRoute(HELD_2_BYTE.stored);
    getContactsMock.mockResolvedValue([routeResetContact([])]);
    answerTracesIn(IN_RANGE);
    const result = await connectConfiguredRuntime();

    vi.useFakeTimers();
    expect(await pingFar(result)).toBe(true);

    expect(sentWirePaths()).toEqual([HELD_2_BYTE.ownPrefix]);
    const known = usePathHistoryStore
      .getState()
      .records.get(FAR_NODE_ID)
      ?.find((record) => record.hopCount === 2);
    expect(known).toMatchObject({ pathBytes: HELD_2_BYTE.stored, successCount: 0 });
  });

  /** An advert comes in over these relays: flood route, 2-byte hashes, the last relay first. */
  async function hearFarOver(
    result: Awaited<ReturnType<typeof connectConfiguredRuntime>>,
    relays: RadioRouteScenario['relays'],
  ) {
    const path = relays.toReversed().flatMap(({ pubKey }) => Array.from(pubKey.subarray(0, 2)));
    const head = [(4 << 2) | 1, 0x40 | relays.length, ...path, ...FAR.pubKey];
    const raw = Uint8Array.from([...head, ...new Uint8Array(68), 0x02]);
    act(() => {
      radioLink.emit?.(136, { lastSnr: 5, lastRssi: -60, raw });
    });
    await waitFor(() => {
      expect(result.current.rawPackets.some((p) => p.fromNodeId === FAR_NODE_ID)).toBe(true);
    });
  }

  it.each([null, 0, 1])(
    'a path just heard from the repeater wins over an older route, %s hops saved',
    async (hops) => {
      useHashSize(2);
      savedHops(hops);
      rememberRoute(HELD_2_BYTE.stored);
      getContactsMock.mockResolvedValue([routeResetContact([])]);
      answerTracesLikeFirmware([NEAR]);
      const result = await connectConfiguredRuntime();
      await hearFarOver(result, [NEAR]);

      vi.useFakeTimers();
      const ok = await pingFar(result);

      expect(sentWirePaths()).toEqual([
        HELD_2_BYTE.ownPrefix,
        FULL_KEY_ENTRY,
        [0x57, 0xa1, 0x07, 0xc3, 0x57, 0xa1],
      ]);
      expect(ok).toBe(true);
    },
  );

  it('a repeater in direct range whose route the radio reset is pinged by its own key', async () => {
    getContactsMock.mockResolvedValue([routeResetContact([0x57, 0x21])]);
    // Only the repeater is in range; the relays the leftover bytes name are not.
    answerTracesIn({
      companion: 'companion',
      nodes: [{ name: FAR.name, pubKey: FAR.pubKey, forwards: true }],
      links: [['companion', FAR.name]],
    });

    const result = await connectConfiguredRuntime();
    expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(1);

    vi.useFakeTimers();
    const ok = await pingFar(result);

    expect(result.current.meshcorePingErrors.get(FAR_NODE_ID)).toBeUndefined();
    expect(ok).toBe(true);
    expect(startMeshcoreTracePathMultiplexedMock).toHaveBeenCalledTimes(1);
    const call = startMeshcoreTracePathMultiplexedMock.mock.calls[0];
    // Hash-sized dest prefix first (1-byte when companion mode is unset).
    expect(Array.from(call?.[1] as Uint8Array)).toEqual(Array.from(FAR.pubKey.subarray(0, 1)));
    expect(call?.[4] ?? 0).toBe(0);
    expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(0);
    // The stored route is the repeater's own 1-byte prefix.
    expect(usePathHistoryStore.getState().records.get(FAR_NODE_ID)?.[0]?.pathBytes).toEqual([0x07]);
  });

  it('drops a direct reply when the radio disconnects before the ping finishes', async () => {
    // The buffer holds the whole key: no usable stored route, so after the direct try answers
    // the ping still reads path history, and the app disconnects during that read.
    getContactsMock.mockResolvedValue([routeResetContact(Array.from(FAR.pubKey))]);
    answerTracesIn({
      companion: 'companion',
      nodes: [{ name: FAR.name, pubKey: FAR.pubKey, forwards: true }],
      links: [['companion', FAR.name]],
    });
    const result = await connectConfiguredRuntime();
    expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBeGreaterThanOrEqual(1);

    const ensureBestPathLoaded = usePathHistoryStore.getState().ensureBestPathLoaded;
    usePathHistoryStore.setState({
      ensureBestPathLoaded: async () => {
        // The read before the direct try is not the one that this is about.
        if (sentWirePaths().length > 0) await result.current.disconnect();
        return null;
      },
    });
    try {
      vi.useFakeTimers();
      const ok = await pingFar(result);

      expect(result.current.state.status).toBe('disconnected');
      expect(startMeshcoreTracePathMultiplexedMock).toHaveBeenCalledTimes(1);
      expect(startMeshcoreTracePathMultiplexedMock.mock.calls[0]?.[4] ?? 0).toBe(0);
      expect(ok).toBe(false);
      expect(result.current.meshcoreTraceResults.get(FAR_NODE_ID)).toBeUndefined();
      expect(usePathHistoryStore.getState().records.get(FAR_NODE_ID)).toBeUndefined();
    } finally {
      usePathHistoryStore.setState({ ensureBestPathLoaded });
    }
  });

  it('a repeater the radio never routed is tried direct first, then through a known 0-hop relay', async () => {
    vi.mocked(window.electronAPI.db.getMeshcoreIdentityHydration).mockResolvedValue({
      contacts: [
        makeRepeaterContactRow({
          nodeId: pubkeyToNodeId(NEAR.pubKey),
          pubKeyHex: keyHex(NEAR.pubKey),
          hopsAway: 0,
          advName: 'DEN-NEAR-RC',
        }),
        makeRepeaterContactRow({
          nodeId: FAR_NODE_ID,
          pubKeyHex: keyHex(FAR.pubKey),
          hopsAway: 1,
          advName: 'DEN-FAR-RC',
        }),
      ],
      nodes: [],
      hopHistory: [],
      messages: [],
    });
    // 0xFF with a clean buffer: the radio has never held a route to it.
    getContactsMock.mockResolvedValue([
      makeRoutedRadioContact({
        pubKey: NEAR.pubKey,
        advName: 'DEN-NEAR-RC',
        outPathLenByte: 0x00,
        route: [],
      }),
      makeRoutedRadioContact({
        pubKey: FAR.pubKey,
        advName: 'DEN-FAR-RC',
        outPathLenByte: 0xff,
        route: [],
      }),
    ]);
    answerTracesLikeFirmware([NEAR]);
    const result = await connectConfiguredRuntime();
    expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(1);

    vi.useFakeTimers();
    expect(await pingFar(result)).toBe(true);

    // Hash-prefix + full-key miss; a known 0-hop relay is enough evidence to synth.
    expect(startMeshcoreTracePathMultiplexedMock).toHaveBeenCalledTimes(3);
    const [prefix, fullKey, routed] = startMeshcoreTracePathMultiplexedMock.mock.calls;
    expect(Array.from(prefix?.[1] as Uint8Array)).toEqual(Array.from(FAR.pubKey.subarray(0, 1)));
    expect(prefix?.[4] ?? 0).toBe(0);
    expect(Array.from(fullKey?.[1] as Uint8Array)).toEqual(Array.from(FAR.pubKey.subarray(0, 8)));
    expect(fullKey?.[4]).toBe(3);
    expect(Array.from(routed?.[1] as Uint8Array)).toEqual([0x57, 0x07, 0x57]);
    expect(result.current.meshcorePingErrors.get(FAR_NODE_ID)).toBeUndefined();
  });

  it('a repeater behind a relay whose route the radio reset still answers through it', async () => {
    // 0x57 is the relay; 0xee is the trailing byte a 1-byte route is sliced with.
    getContactsMock.mockResolvedValue([routeResetContact([0x57, 0xee])]);
    answerTracesLikeFirmware([NEAR]);

    const result = await connectConfiguredRuntime();
    expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(1);

    vi.useFakeTimers();
    const ok = await pingFar(result);

    expect(result.current.meshcorePingErrors.get(FAR_NODE_ID)).toBeUndefined();
    expect(ok).toBe(true);
    // Prefix + full-key direct tries are not answered; then out-and-back through the relay.
    expect(startMeshcoreTracePathMultiplexedMock).toHaveBeenCalledTimes(3);
    const [prefix, fullKey, routed] = startMeshcoreTracePathMultiplexedMock.mock.calls;
    expect(Array.from(prefix?.[1] as Uint8Array)).toEqual(Array.from(FAR.pubKey.subarray(0, 1)));
    expect(prefix?.[4] ?? 0).toBe(0);
    expect(Array.from(fullKey?.[1] as Uint8Array)).toEqual(Array.from(FAR.pubKey.subarray(0, 8)));
    expect(fullKey?.[4]).toBe(3);
    expect(Array.from(routed?.[1] as Uint8Array)).toEqual([0x57, 0x07, 0x57]);
    expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(1);

    // A ping teaches the radio no route, so it still has none: the next ping tries direct
    // first again, then goes through the relay.
    expect(await pingFar(result)).toBe(true);
    expect(startMeshcoreTracePathMultiplexedMock).toHaveBeenCalledTimes(6);
    const [, , , prefixAgain, fullKeyAgain, routedAgain] =
      startMeshcoreTracePathMultiplexedMock.mock.calls;
    expect(prefixAgain?.[4] ?? 0).toBe(0);
    expect(fullKeyAgain?.[4]).toBe(3);
    expect(Array.from(routedAgain?.[1] as Uint8Array)).toEqual([0x57, 0x07, 0x57]);
  });

  // The repeater is one hop closer now, and the last relay of the known route does not reach it.
  it.each(
    RADIO_ROUTE_SCENARIOS.map((scenario, i) => ({
      ...scenario,
      shorterWirePath:
        scenario.relays.length === 1 ? FULL_KEY_ENTRY : ONE_RELAY_SCENARIOS[i % 3].wirePath,
    })),
  )(
    'a route that is not answered is tried once more without its last relay: $name',
    async ({ relays, outPathLenByte, route, staleTail, wirePath, shorterWirePath }) => {
      const hops = relays.length;
      const stored = outPathLenByte < 0x40 ? [...route, ...(staleTail ?? []).slice(0, 1)] : route;
      rememberRoute(stored, hops);
      getContactsMock.mockResolvedValue([
        makeRoutedRadioContact({
          pubKey: FAR.pubKey,
          advName: 'DEN-FAR-RC',
          outPathLenByte,
          route,
          staleTail,
        }),
      ]);
      answerTracesLikeFirmware(relays.slice(0, -1));
      const result = await connectConfiguredRuntime();

      vi.useFakeTimers();
      const ok = await pingFar(result);

      expect(sentWirePaths()).toEqual([wirePath, shorterWirePath]);
      expect(ok).toBe(true);
      expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(hops - 1);
      // The second try is short: most of these pings fail anyway.
      expect(startMeshcoreTracePathMultiplexedMock.mock.calls.map((call) => call[2])).toEqual([
        30_000, 8_000,
      ]);
      // The route failed, and only a route over a relay gets a success.
      const records = usePathHistoryStore.getState().records.get(FAR_NODE_ID) ?? [];
      expect(records).toHaveLength(2);
      expect(records.find((record) => record.hopCount === hops)).toMatchObject({
        pathBytes: stored,
        successCount: 0,
        failureCount: 1,
      });
      expect(records.find((record) => record.hopCount === hops - 1)).toMatchObject({
        successCount: hops - 1,
        failureCount: 0,
      });
    },
  );

  it('a remembered route that is one relay too long is tried without that relay', async () => {
    useHashSize(2);
    rememberRoute(HELD_2_BYTE.stored);
    getContactsMock.mockResolvedValue([routeResetContact([])]);
    answerTracesLikeFirmware([NEAR]);
    const result = await connectConfiguredRuntime();

    vi.useFakeTimers();
    const ok = await pingFar(result);

    expect(sentWirePaths()).toEqual([
      HELD_2_BYTE.ownPrefix,
      FULL_KEY_ENTRY,
      HELD_2_BYTE.wirePath,
      ONE_RELAY_SCENARIOS[1].wirePath,
    ]);
    expect(ok).toBe(true);
  });

  it('a route over one relay is not followed by a direct try that already ran', async () => {
    useHashSize(2);
    rememberRoute(ONE_RELAY_SCENARIOS[1].route, 1);
    getContactsMock.mockResolvedValue([routeResetContact([])]);
    answerTracesLikeFirmware([NEAR, MID]);
    const result = await connectConfiguredRuntime();

    vi.useFakeTimers();
    const ok = await pingFar(result);

    expect(sentWirePaths()).toEqual([
      HELD_2_BYTE.ownPrefix,
      FULL_KEY_ENTRY,
      ONE_RELAY_SCENARIOS[1].wirePath,
    ]);
    expect(ok).toBe(false);
  });

  const DIRECT_LEN = [0x00, 0x40, 0x80];
  const RELAY_HASHES = [1, 2, 3].map((size) => ({
    near: Array.from(NEAR.pubKey.subarray(0, size)),
    mid: Array.from(MID.pubKey.subarray(0, size)),
    gone: [0x65, 0xe6, 0x16].slice(0, size),
  }));
  /** How a route over these relays goes out: there and back, 3-byte hashes as their first 2. */
  function wireOver(hashSize: number, ...relays: number[][]): number[] {
    const dest = Array.from(FAR.pubKey.subarray(0, hashSize));
    return [...relays, dest, ...relays.toReversed()].flatMap((hash) => hash.slice(0, 2));
  }

  function routedContact(outPathLenByte: number, route: number[]) {
    return makeRoutedRadioContact({
      pubKey: FAR.pubKey,
      advName: 'DEN-FAR-RC',
      outPathLenByte,
      route,
      staleTail: [0x99],
    });
  }

  /** The app knows `relay` as a direct repeater and shows `hops` for the far one. */
  async function connectBesideRelay(opts: {
    hashSize: number;
    hops: number;
    atConnect: ReturnType<typeof makeRoutedRadioContact>;
    beforePing?: ReturnType<typeof makeRoutedRadioContact>;
    relay?: typeof NEAR;
  }) {
    const relay = opts.relay ?? NEAR;
    mergeAppSetting('meshcorePathHashMode', opts.hashSize - 1, 'ping test');
    const rows = [
      makeRepeaterContactRow({
        nodeId: pubkeyToNodeId(relay.pubKey),
        pubKeyHex: keyHex(relay.pubKey),
        hopsAway: 0,
        advName: 'DEN-DIRECT-RC',
      }),
      makeRepeaterContactRow({
        nodeId: FAR_NODE_ID,
        pubKeyHex: keyHex(FAR.pubKey),
        hopsAway: opts.hops,
        advName: 'DEN-FAR-RC',
      }),
    ];
    vi.mocked(window.electronAPI.db.getMeshcoreIdentityHydration).mockResolvedValue({
      contacts: rows,
      nodes: [],
      hopHistory: [],
      messages: [],
    });
    const direct = makeRoutedRadioContact({
      pubKey: relay.pubKey,
      advName: 'DEN-DIRECT-RC',
      outPathLenByte: DIRECT_LEN[opts.hashSize - 1],
      route: [],
    });
    getContactsMock.mockResolvedValue([direct, opts.atConnect]);
    const result = await connectConfiguredRuntime();
    expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(opts.hops);
    getContactsMock.mockResolvedValue([direct, opts.beforePing ?? opts.atConnect]);
    return result;
  }

  // The contact's path buffer holds one relay hash and the app shows two hops. Either that count is
  // too high, or the first relay of the route is missing. A 2-byte hash gets into the buffer after
  // the app has connected here: at connect the app would show one hop for it.
  it.each([
    { hashSize: 2, truth: 'that relay', relays: [MID] },
    { hashSize: 2, truth: 'a direct repeater and that relay', relays: [NEAR, MID] },
    { hashSize: 3, truth: 'that relay', relays: [MID] },
    { hashSize: 3, truth: 'a direct repeater and that relay', relays: [NEAR, MID] },
  ])(
    'one known $hashSize-byte relay hash and two shown hops: the route is $truth',
    async ({ hashSize, relays }) => {
      const { near, mid } = RELAY_HASHES[hashSize - 1];
      answerTracesLikeFirmware(relays);
      const result = await connectBesideRelay({
        hashSize,
        hops: 2,
        atConnect: routeResetContact(hashSize === 2 ? [] : mid),
        beforePing: routeResetContact(mid),
      });

      vi.useFakeTimers();
      const ok = await pingFar(result);

      const calls = [
        { path: [0x07, 0xc3], wait: 8_000 },
        { path: FULL_KEY_ENTRY, wait: 8_000 },
        { path: wireOver(hashSize, mid), wait: 30_000 },
        { path: wireOver(hashSize, near, mid), wait: 8_000 },
      ].slice(0, 2 + relays.length);
      expect(sentWirePaths()).toEqual(calls.map(({ path }) => path));
      expect(startMeshcoreTracePathMultiplexedMock.mock.calls.map((call) => call[2])).toEqual(
        calls.map(({ wait }) => wait),
      );
      expect(ok).toBe(true);
      expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(relays.length);
      expect(usePathHistoryStore.getState().records.get(FAR_NODE_ID)).toMatchObject([
        { pathBytes: relays.length === 1 ? mid : [...near, ...mid], successCount: 1 },
      ]);
    },
  );

  it.each([1, 2, 3])(
    'a dead route over two relays is followed by a direct repeater when one hop is shown: %s-byte hashes',
    async (hashSize) => {
      const { near, mid, gone } = RELAY_HASHES[hashSize - 1];
      answerTracesLikeFirmware([NEAR]);
      const result = await connectBesideRelay({
        hashSize,
        hops: 1,
        atConnect: routedContact(DIRECT_LEN[hashSize - 1] | 2, [...mid, ...gone]),
      });

      vi.useFakeTimers();
      const ok = await pingFar(result);

      expect(sentWirePaths()).toEqual([
        wireOver(hashSize, mid, gone),
        wireOver(hashSize, mid),
        wireOver(hashSize, near),
      ]);
      expect(ok).toBe(true);
      expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(1);
    },
  );

  it('a dead route is followed by the path just heard from the repeater', async () => {
    const { near, mid, gone } = RELAY_HASHES[1];
    useHashSize(2);
    savedHops(1);
    getContactsMock.mockResolvedValue([routedContact(0x42, [...mid, ...gone])]);
    answerTracesLikeFirmware([NEAR]);
    const result = await connectConfiguredRuntime();
    await hearFarOver(result, [NEAR]);

    vi.useFakeTimers();
    const ok = await pingFar(result);

    expect(sentWirePaths()).toEqual([wireOver(2, mid, gone), wireOver(2, mid), wireOver(2, near)]);
    expect(ok).toBe(true);
  });

  it('the path just heard from the repeater is not sent again when it is the dead route', async () => {
    const { near, mid } = RELAY_HASHES[1];
    useHashSize(2);
    savedHops(1);
    getContactsMock.mockResolvedValue([routedContact(0x42, [...near, ...mid])]);
    answerTracesLikeFirmware([]);
    const result = await connectConfiguredRuntime();
    await hearFarOver(result, [NEAR, MID]);

    vi.useFakeTimers();
    expect(await pingFar(result)).toBe(false);

    expect(sentWirePaths()).toEqual([wireOver(2, near, mid), wireOver(2, near)]);
  });

  // The radio got the route while the app was connected, and the app was not told.
  it('a dead 3-byte route that the app does not show is followed by a guess', async () => {
    const { near, mid } = RELAY_HASHES[2];
    answerTracesLikeFirmware([NEAR, MID]);
    const result = await connectBesideRelay({
      hashSize: 3,
      hops: 0,
      atConnect: routeResetContact([]),
      beforePing: routedContact(0x81, mid),
    });

    vi.useFakeTimers();
    const ok = await pingFar(result);

    expect(sentWirePaths()).toEqual([wireOver(3, mid), FULL_KEY_ENTRY, wireOver(3, near, mid)]);
    expect(ok).toBe(true);
  });

  it('a route that fits the shown hops is not followed by a guess', async () => {
    const { mid } = RELAY_HASHES[1];
    answerTracesLikeFirmware([NEAR]);
    const result = await connectBesideRelay({
      hashSize: 2,
      hops: 1,
      atConnect: routedContact(0x41, mid),
    });

    vi.useFakeTimers();
    expect(await pingFar(result)).toBe(false);

    expect(sentWirePaths()).toEqual([wireOver(2, mid), FULL_KEY_ENTRY]);
  });

  it('a direct repeater that stops answering gets its full-key retry and no guess', async () => {
    answerTracesIn(IN_RANGE);
    const result = await connectBesideRelay({
      hashSize: 2,
      hops: 0,
      atConnect: routedContact(0x40, []),
    });
    vi.useFakeTimers();
    expect(await pingFar(result)).toBe(true);

    startMeshcoreTracePathMultiplexedMock.mockReset();
    answerTracesLikeFirmware([NEAR]);
    expect(await pingFar(result)).toBe(false);

    expect(sentWirePaths()).toEqual([[0x07, 0xc3], FULL_KEY_ENTRY]);
  });

  it('a route that already failed is not guessed again', async () => {
    const { near, mid } = RELAY_HASHES[1];
    answerTracesLikeFirmware([MID]);
    const result = await connectBesideRelay({
      hashSize: 2,
      hops: 1,
      atConnect: routedContact(0x42, [...near, ...mid]),
    });

    vi.useFakeTimers();
    expect(await pingFar(result)).toBe(false);

    expect(sentWirePaths()).toEqual([wireOver(2, near, mid), wireOver(2, near)]);
  });

  /** One relay hash is left in the buffer, and the repeater cannot be reached. */
  const connectToUnreachable = ({ hops = 2, relay = NEAR } = {}) =>
    connectBesideRelay({
      hashSize: 3,
      hops,
      atConnect: routeResetContact(hops === 2 ? RELAY_HASHES[2].mid : []),
      beforePing: routeResetContact(RELAY_HASHES[2].mid),
      relay,
    });
  const KNOWN_ROUTE_TRIES = [[0x07, 0xc3], FULL_KEY_ENTRY, wireOver(3, RELAY_HASHES[2].mid)];

  it('a guess that is not answered is the last try', async () => {
    answerTracesLikeFirmware([NEAR]);
    const result = await connectToUnreachable();

    vi.useFakeTimers();
    expect(await pingFar(result)).toBe(false);

    const { near, mid } = RELAY_HASHES[2];
    expect(sentWirePaths()).toEqual([...KNOWN_ROUTE_TRIES, wireOver(3, near, mid)]);
    expect(sendFloodAdvertMock).not.toHaveBeenCalled();
  });

  it.each([
    { hops: 0, adverts: 0 },
    { hops: 3, adverts: 1 },
  ])('no route is guessed for $hops shown hops', async ({ hops, adverts }) => {
    answerTracesLikeFirmware([NEAR]);
    const result = await connectToUnreachable({ hops });

    vi.useFakeTimers();
    expect(await pingFar(result)).toBe(false);

    expect(sentWirePaths()).toEqual(KNOWN_ROUTE_TRIES);
    expect(sendFloodAdvertMock).toHaveBeenCalledTimes(adverts);
  });

  /** The radio learns `route` from the mesh two seconds after a flood advert. */
  function learnFromAdvert(route: ReturnType<typeof makeRoutedRadioContact>) {
    sendFloodAdvertMock.mockImplementation(() => {
      setTimeout(() => {
        getContactsMock.mockResolvedValue([route]);
        radioLink.emit?.(129, { publicKey: FAR.pubKey });
      }, 2_000);
      return Promise.resolve();
    });
  }

  // The app shows one hop more than the known route has, and it knows no direct repeater.
  it.each([
    { hashSize: 1, learnedSize: 1 },
    { hashSize: 2, learnedSize: 2 },
    { hashSize: 3, learnedSize: 3 },
    { hashSize: 2, learnedSize: 1 },
  ])(
    'the mesh is asked for a route when the known one is dead: $hashSize-byte hashes, learned with $learnedSize',
    async ({ hashSize, learnedSize }) => {
      const { mid } = RELAY_HASHES[hashSize - 1];
      const learned = RELAY_HASHES[learnedSize - 1];
      const route = [...learned.near, ...learned.mid];
      useHashSize(hashSize);
      savedHops(2);
      rememberRoute(hashSize === 1 ? [...mid, 0x07] : mid, 1);
      getContactsMock.mockResolvedValue([routeResetContact([])]);
      learnFromAdvert(routedContact(DIRECT_LEN[learnedSize - 1] | 2, route));
      answerTracesLikeFirmware([NEAR, MID]);
      const result = await connectConfiguredRuntime();

      vi.useFakeTimers();
      const ok = await pingFar(result);

      expect(sendFloodAdvertMock).toHaveBeenCalledTimes(1);
      expect(sentWirePaths()).toEqual([
        [0x07, 0xc3].slice(0, hashSize),
        FULL_KEY_ENTRY,
        wireOver(hashSize, mid),
        wireOver(learnedSize, learned.near, learned.mid),
      ]);
      expect(startMeshcoreTracePathMultiplexedMock.mock.calls.map((call) => call[2])).toEqual([
        8_000, 8_000, 30_000, 30_000,
      ]);
      expect(ok).toBe(true);
      expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(2);
    },
  );

  // Neither the radio nor the app holds the relay of this route: an old ping recorded it.
  it('the mesh is asked before a route is guessed from path history', async () => {
    const { near, mid } = RELAY_HASHES[1];
    rememberRoute(mid, 1);
    answerTracesLikeFirmware([NEAR]);
    const result = await connectBesideRelay({
      hashSize: 2,
      hops: 2,
      atConnect: routeResetContact([]),
    });
    learnFromAdvert(routedContact(0x41, near));

    vi.useFakeTimers();
    const ok = await pingFar(result);

    expect(sendFloodAdvertMock).toHaveBeenCalledTimes(1);
    expect(sentWirePaths().slice(2)).toEqual([wireOver(2, mid), wireOver(2, near)]);
    expect(ok).toBe(true);
  });

  it.each([
    { name: 'the dead one', route: 'known' },
    { name: 'the dead one without its last relay', route: 'shorter' },
    { name: 'a direct one', route: 'direct' },
    { name: 'none', route: 'none' },
  ])('a ping ends when the radio has $name after the flood advert', async ({ route }) => {
    const { near, mid } = RELAY_HASHES[1];
    const known = routedContact(0x42, [...near, ...mid]);
    useHashSize(2);
    savedHops(1);
    getContactsMock.mockResolvedValue([known]);
    learnFromAdvert(
      {
        shorter: routedContact(0x41, near),
        direct: routedContact(0x40, []),
        none: routeResetContact([]),
      }[route] ?? known,
    );
    answerTracesLikeFirmware([]);
    const result = await connectConfiguredRuntime();

    vi.useFakeTimers();
    expect(await pingFar(result)).toBe(false);

    expect(sendFloodAdvertMock).toHaveBeenCalledTimes(1);
    expect(sentWirePaths()).toEqual([wireOver(2, near, mid), wireOver(2, near)]);
  });

  /** Path history prefers this route: pings over it were answered before. */
  function rememberAnsweredRoute(stored: number[], hopCount: number) {
    rememberRoute(stored, hopCount);
    usePathHistoryStore.getState().recordOutcome(FAR_NODE_ID, computePathHash(stored), true);
  }

  // The radio has no route to the repeater, but its contact still has the relays of the last one.
  it.each([0, 1])(
    'a dead route from path history is followed by the relays left in the contact, %s hops saved',
    async (hops) => {
      const { near, gone } = RELAY_HASHES[1];
      useHashSize(2);
      savedHops(hops);
      rememberAnsweredRoute(gone, 1);
      getContactsMock.mockResolvedValue([routeResetContact(near)]);
      answerTracesLikeFirmware([NEAR]);
      const result = await connectConfiguredRuntime();

      vi.useFakeTimers();
      const ok = await pingFar(result);

      expect(sentWirePaths().slice(2)).toEqual([wireOver(2, gone), wireOver(2, near)]);
      expect(ok).toBe(true);
      expect(sendFloodAdvertMock).not.toHaveBeenCalled();
      expect(usePathHistoryStore.getState().records.get(FAR_NODE_ID)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ pathBytes: gone, failureCount: 1 }),
          expect.objectContaining({ pathBytes: near, successCount: 1 }),
        ]),
      );
    },
  );

  it('a dead route of the radio is followed by the one in path history', async () => {
    const { near, gone } = RELAY_HASHES[1];
    useHashSize(2);
    savedHops(1);
    rememberAnsweredRoute(near, 1);
    getContactsMock.mockResolvedValue([routedContact(0x41, gone)]);
    answerTracesLikeFirmware([NEAR]);
    const result = await connectConfiguredRuntime();

    vi.useFakeTimers();
    const ok = await pingFar(result);

    expect(sentWirePaths()).toEqual([wireOver(2, gone), FULL_KEY_ENTRY, wireOver(2, near)]);
    expect(ok).toBe(true);
  });

  it('a route in path history that does not fit the shown hops is not tried', async () => {
    const { near, mid, gone } = RELAY_HASHES[1];
    useHashSize(2);
    savedHops(1);
    rememberAnsweredRoute([...near, ...mid], 2);
    getContactsMock.mockResolvedValue([routedContact(0x41, gone)]);
    answerTracesLikeFirmware([NEAR]);
    const result = await connectConfiguredRuntime();

    vi.useFakeTimers();
    expect(await pingFar(result)).toBe(false);

    expect(sentWirePaths()).toEqual([wireOver(2, gone), FULL_KEY_ENTRY]);
  });

  it('the mesh is still asked when both routes the app holds are dead', async () => {
    const { near, mid, gone } = RELAY_HASHES[1];
    useHashSize(2);
    savedHops(2);
    rememberAnsweredRoute(gone, 1);
    getContactsMock.mockResolvedValue([routeResetContact([])]);
    const result = await connectConfiguredRuntime();
    getContactsMock.mockResolvedValue([routeResetContact(mid)]);
    learnFromAdvert(routedContact(0x42, [...near, ...mid]));
    answerTracesLikeFirmware([NEAR, MID]);

    vi.useFakeTimers();
    const ok = await pingFar(result);

    expect(sendFloodAdvertMock).toHaveBeenCalledTimes(1);
    expect(sentWirePaths().slice(2)).toEqual([
      wireOver(2, gone),
      wireOver(2, mid),
      wireOver(2, near, mid),
    ]);
    expect(ok).toBe(true);
  });

  it('a route the ping tried already is not traced again when the radio learns it', async () => {
    const { mid, gone } = RELAY_HASHES[1];
    useHashSize(2);
    savedHops(2);
    rememberAnsweredRoute(gone, 1);
    getContactsMock.mockResolvedValue([routeResetContact([])]);
    const result = await connectConfiguredRuntime();
    getContactsMock.mockResolvedValue([routeResetContact(mid)]);
    learnFromAdvert(routedContact(0x41, mid));
    answerTracesLikeFirmware([NEAR]);

    vi.useFakeTimers();
    expect(await pingFar(result)).toBe(false);

    expect(sendFloodAdvertMock).toHaveBeenCalledTimes(1);
    expect(sentWirePaths().slice(2)).toEqual([wireOver(2, gone), wireOver(2, mid)]);
  });

  it('relays left in the contact are not tried twice when the dead route starts with them', async () => {
    const { mid, gone } = RELAY_HASHES[1];
    useHashSize(2);
    savedHops(1);
    rememberAnsweredRoute([...mid, ...gone], 2);
    getContactsMock.mockResolvedValue([routeResetContact(mid)]);
    answerTracesLikeFirmware([NEAR]);
    const result = await connectConfiguredRuntime();

    vi.useFakeTimers();
    expect(await pingFar(result)).toBe(false);

    const overMid = wireOver(2, mid).toString();
    expect(sentWirePaths().filter((path) => path.toString() === overMid)).toHaveLength(1);
  });

  it('a repeater the radio lists as direct gets its full-key retry before an old route', async () => {
    const { near } = RELAY_HASHES[1];
    useHashSize(2);
    savedHops(1);
    rememberAnsweredRoute(near, 1);
    getContactsMock.mockResolvedValue([routedContact(0x40, [])]);
    answerTracesLikeFirmware([MID]);
    const result = await connectConfiguredRuntime();

    vi.useFakeTimers();
    expect(await pingFar(result)).toBe(false);

    expect(sentWirePaths()).toEqual([HELD_2_BYTE.ownPrefix, FULL_KEY_ENTRY]);
  });

  it('a radio that confirmed no send is not asked for a second held route', async () => {
    const { near, gone } = RELAY_HASHES[1];
    useHashSize(2);
    savedHops(1);
    rememberAnsweredRoute(gone, 1);
    getContactsMock.mockResolvedValue([routeResetContact(near)]);
    startMeshcoreTracePathMultiplexedMock.mockRejectedValue(new Error('timeout'));
    const result = await connectConfiguredRuntime();

    vi.useFakeTimers();
    expect(await pingFar(result)).toBe(false);

    expect(sentWirePaths().slice(2)).toEqual([wireOver(2, gone)]);
  });

  it('the mesh is not asked again for a route the radio just learned', async () => {
    useHashSize(2);
    const { mid, gone } = RELAY_HASHES[1];
    const ok = await pingWhileRadioLearns(routedContact(0x42, [...mid, ...gone]));

    expect(sentWirePaths().slice(2)).toEqual([wireOver(2, mid, gone), wireOver(2, mid)]);
    expect(ok).toBe(false);
    expect(sendFloodAdvertMock).not.toHaveBeenCalled();
  });

  it('the relay of the known route is not put in front of itself', async () => {
    answerTracesLikeFirmware([NEAR]);
    const result = await connectToUnreachable({ relay: MID });

    vi.useFakeTimers();
    expect(await pingFar(result)).toBe(false);

    expect(sentWirePaths()).toEqual(KNOWN_ROUTE_TRIES);
    expect(sendFloodAdvertMock).not.toHaveBeenCalled();
  });

  it.each([2, 3])(
    'nothing more is tried when the radio never confirmed a send, %s shown hops',
    async (hops) => {
      startMeshcoreTracePathMultiplexedMock.mockRejectedValue(new Error('timeout'));
      const result = await connectToUnreachable({ hops });

      vi.useFakeTimers();
      expect(await pingFar(result)).toBe(false);

      expect(sentWirePaths()).toEqual(KNOWN_ROUTE_TRIES);
      expect(sendFloodAdvertMock).not.toHaveBeenCalled();
    },
  );

  it.each([
    { name: 'the console takes over', end: 'threw' },
    { name: 'the console waits for an answer', end: 'lost' },
    { name: 'the user stops the ping', end: 'cancelled' },
  ])('a ping ends with its second route when $name', async ({ end }) => {
    const { mid, gone } = RELAY_HASHES[1];
    const stop = new AbortController();
    useHashSize(2);
    savedHops(1);
    getContactsMock.mockResolvedValue([routedContact(0x42, [...mid, ...gone])]);
    const result = await connectConfiguredRuntime();
    startMeshcoreTracePathMultiplexedMock.mockImplementation((...args: unknown[]) => {
      confirmSend(args);
      if (sentWirePaths().length < 2) return Promise.reject(new Error('timeout'));
      if (end === 'cancelled') stop.abort();
      if (end === 'lost') beginMeshcoreCliReplyHold();
      return Promise.reject(
        new Error(end === 'threw' ? MESHCORE_CLI_PREEMPT_TRACE_REASON : 'cancelled'),
      );
    });

    vi.useFakeTimers();
    let ended: unknown;
    await act(async () => {
      const ping = result.current.traceRouteOutcome(FAR_NODE_ID, stop.signal).then(
        ({ outcome }) => outcome,
        () => 'threw',
      );
      await vi.advanceTimersByTimeAsync(ONE_HOP_FULL_PRIME_MS);
      ended = await ping;
    });

    if (end === 'lost') endMeshcoreCliReplyHold();
    expect(sentWirePaths()).toHaveLength(2);
    expect(sendFloodAdvertMock).not.toHaveBeenCalled();
    expect(ended).toBe(end);
  });

  it.each([
    { end: 'the user stops it', after: 'the known route', relays: 1 },
    { end: 'the user stops it', after: 'the shorter route', relays: 2 },
    { end: 'the radio disconnects', after: 'the known route', relays: 1 },
    { end: 'the radio disconnects', after: 'the shorter route', relays: 2 },
  ])('a ping ends without an error when $end during the advert after $after', async (ping) => {
    const { near, mid } = RELAY_HASHES[1];
    const twoRelays = ping.relays === 2;
    useHashSize(2);
    savedHops(twoRelays ? 1 : 2);
    if (!twoRelays) rememberRoute(mid, 1);
    const learned = routedContact(0x42, [...mid, ...near]);
    getContactsMock.mockResolvedValue([
      twoRelays ? routedContact(0x42, [...near, ...mid]) : routeResetContact([]),
    ]);
    startMeshcoreTracePathMultiplexedMock.mockImplementation((...args: unknown[]) => {
      confirmSend(args);
      return Promise.reject(new Error('timeout'));
    });
    const result = await connectConfiguredRuntime();
    const stop = new AbortController();
    sendFloodAdvertMock.mockImplementation(() => {
      getContactsMock.mockResolvedValue([learned]);
      setTimeout(() => {
        if (ping.end === 'the user stops it') stop.abort();
        else void result.current.disconnect();
      }, 2_000);
      return Promise.resolve();
    });

    vi.useFakeTimers();
    let ended: unknown;
    await act(async () => {
      const outcome = result.current.traceRouteOutcome(FAR_NODE_ID, stop.signal);
      await vi.advanceTimersByTimeAsync(ONE_HOP_FULL_PRIME_MS);
      ended = (await outcome).outcome;
    });

    expect(sendFloodAdvertMock).toHaveBeenCalledTimes(1);
    expect(ended).toBe('cancelled');
    expect(sentWirePaths().at(-1)).toEqual(wireOver(2, twoRelays ? near : mid));
    expect(result.current.meshcorePingErrors.get(FAR_NODE_ID)).toBeUndefined();
  });

  it('the full-key retry to a repeater the radio lists as direct keeps its long wait', async () => {
    getContactsMock.mockResolvedValue([
      makeRoutedRadioContact({
        pubKey: FAR.pubKey,
        advName: 'DEN-FAR-RC',
        outPathLenByte: 0x00,
        route: [],
      }),
    ]);
    answerTracesLikeFirmware([NEAR]);
    const result = await connectConfiguredRuntime();

    vi.useFakeTimers();
    expect(await pingFar(result)).toBe(false);

    expect(sentWirePaths()).toEqual([[0x07], FULL_KEY_ENTRY]);
    expect(startMeshcoreTracePathMultiplexedMock.mock.calls.map((call) => call[2])).toEqual([
      8_000, 30_000,
    ]);
  });

  it('a route is not marked as failed when the radio disconnects during its try', async () => {
    const scenario = TWO_RELAY_SCENARIOS[1];
    rememberRoute(scenario.route);
    getContactsMock.mockResolvedValue([
      makeRoutedRadioContact({
        pubKey: FAR.pubKey,
        advName: 'DEN-FAR-RC',
        outPathLenByte: scenario.outPathLenByte,
        route: scenario.route,
      }),
    ]);
    const result = await connectConfiguredRuntime();
    startMeshcoreTracePathMultiplexedMock.mockImplementation(async () => {
      await result.current.disconnect();
      throw new Error('disconnect');
    });

    vi.useFakeTimers();
    expect(await pingFar(result)).toBe(false);

    expect(sentWirePaths()).toEqual([scenario.wirePath]);
    expect(usePathHistoryStore.getState().records.get(FAR_NODE_ID)).toMatchObject([
      { pathBytes: scenario.route, failureCount: 0 },
    ]);
  });

  it('a ping ends and frees node detail when the radio never answers its contact read', async () => {
    getContactsMock.mockResolvedValue([routeResetContact([])]);
    answerTracesIn(IN_RANGE);
    const result = await connectConfiguredRuntime();
    render(
      <NodeDetailModal
        node={result.current.nodes.get(FAR_NODE_ID) ?? null}
        protocol="meshcore"
        onClose={vi.fn()}
        onRequestPosition={vi.fn()}
        onTraceRoute={(nodeId) => result.current.traceRoute(nodeId)}
        onDeleteNode={vi.fn()}
        onToggleFavorite={vi.fn()}
        isConnected
        homeNode={null}
      />,
    );
    getContactsMock.mockReturnValue(new Promise(() => undefined));

    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'Trace Route' }));
    await act(() => vi.advanceTimersByTimeAsync(19_000));
    expect(screen.getByRole('button', { name: 'Tracing...' })).toBeInTheDocument();
    expect(sentWirePaths()).toEqual([]);

    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(screen.getByRole('button', { name: 'Trace Route' })).toBeInTheDocument();
    expect(sentWirePaths()).toEqual([[0x07]]);
    expect(result.current.meshcoreRepeaterRpcPending.get(FAR_NODE_ID)?.has('ping')).toBeFalsy();

    // The next ping waits no longer than that either, and goes on.
    fireEvent.click(screen.getByRole('button', { name: 'Trace Route' }));
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(screen.getByRole('button', { name: 'Trace Route' })).toBeInTheDocument();
    expect(sentWirePaths()).toEqual([[0x07], [0x07]]);
  });

  /**
   * The radio lists its contacts as meshcore.js gets them: a request starts a list unless one is
   * running, and its end ends every pending read, with the contacts that came in since that read
   * started.
   */
  function listContactsSlowly(contact: ReturnType<typeof makeRoutedRadioContact>, listMs: number) {
    const pending = new Set<{ contacts: unknown[]; resolve: (contacts: unknown[]) => void }>();
    getContactsMock.mockImplementation(
      () =>
        new Promise<unknown[]>((resolve) => {
          pending.add({ contacts: [], resolve });
          if (pending.size > 1) return;
          setTimeout(() => {
            for (const read of pending) read.contacts.push(contact);
          }, 1_000);
          setTimeout(() => {
            for (const read of pending) read.resolve(read.contacts);
            pending.clear();
          }, listMs);
        }),
    );
  }

  it.each([
    { name: 'the route lookup of the same ping', listMs: 50_000 },
    { name: 'the lookup after a dead route', listMs: 60_000, deadRoute: true },
    { name: 'the next ping', listMs: 50_000, stopFirstPing: true },
  ])('$name waits for a slow contact list and gets all of it', async (ping) => {
    useHashSize(2);
    savedHops(2);
    getContactsMock.mockResolvedValue([routeResetContact([])]);
    answerTracesLikeFirmware([NEAR, MID]);
    const result = await connectConfiguredRuntime();
    getContactsMock.mockClear();
    const { near, mid } = RELAY_HASHES[1];
    if (ping.deadRoute) rememberRoute(mid, 1);
    vi.useFakeTimers();
    listContactsSlowly(routedContact(0x42, [...near, ...mid]), ping.listMs);

    if (ping.stopFirstPing) {
      const stop = new AbortController();
      await act(async () => {
        const firstPing = result.current.traceRoute(FAR_NODE_ID, { signal: stop.signal });
        await vi.advanceTimersByTimeAsync(25_000);
        stop.abort();
        // The wait for the list, which the stop does not cut short, is over after 20 seconds.
        await vi.advanceTimersByTimeAsync(20_000);
        await firstPing;
      });
    }
    expect(await pingFar(result)).toBe(true);

    // Half a list, or an empty one, would not have this route.
    expect(sentWirePaths().at(-1)).toEqual(wireOver(2, near, mid));
  });

  it('a second ping reuses the route the first one stored', async () => {
    const scenario = RADIO_ROUTE_SCENARIOS[0];
    getContactsMock.mockResolvedValue([
      makeRoutedRadioContact({
        pubKey: FAR.pubKey,
        advName: 'DEN-FAR-RC',
        outPathLenByte: scenario.outPathLenByte,
        route: scenario.route,
        staleTail: scenario.staleTail,
      }),
    ]);
    answerTracesLikeFirmware(scenario.relays);
    const result = await connectConfiguredRuntime();

    vi.useFakeTimers();
    expect(await pingFar(result)).toBe(true);
    expect(await pingFar(result)).toBe(true);

    expect(startMeshcoreTracePathMultiplexedMock).toHaveBeenCalledTimes(2);
    const second = startMeshcoreTracePathMultiplexedMock.mock.calls[1];
    expect(Array.from(second?.[1] as Uint8Array)).toEqual(scenario.wirePath);
  });

  it('a radio-direct contact with stale UI hops is pinged zero-hop at 2-byte width', async () => {
    vi.mocked(window.electronAPI.db.getMeshcoreIdentityHydration).mockResolvedValue({
      contacts: [
        makeRepeaterContactRow({
          nodeId: FAR_NODE_ID,
          pubKeyHex: keyHex(FAR.pubKey),
          hopsAway: 1,
          advName: 'DEN-FAR-RC',
        }),
      ],
      nodes: [],
      hopHistory: [],
      messages: [],
    });
    // 0x40: radio says direct with 2-byte path hashes; UI hops are stale from an advert.
    getContactsMock.mockResolvedValue([
      makeRoutedRadioContact({
        pubKey: FAR.pubKey,
        advName: 'DEN-FAR-RC',
        outPathLenByte: 0x40,
        route: [],
      }),
    ]);
    answerTracesIn({
      companion: 'companion',
      nodes: [{ name: FAR.name, pubKey: FAR.pubKey, forwards: true }],
      links: [['companion', FAR.name]],
    });
    const result = await connectConfiguredRuntime();
    expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(1);

    vi.useFakeTimers();
    const ok = await pingFar(result);

    const call = startMeshcoreTracePathMultiplexedMock.mock.calls[0];
    expect(Array.from(call?.[1] as Uint8Array)).toEqual([0x07, 0xc3]);
    expect(call?.[4] ?? 0).toBe(1);
    expect(ok).toBe(true);
    expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(0);

    expect(await pingFar(result)).toBe(true);
    expect(startMeshcoreTracePathMultiplexedMock).toHaveBeenCalledTimes(2);
    const second = startMeshcoreTracePathMultiplexedMock.mock.calls[1];
    expect(Array.from(second?.[1] as Uint8Array)).toEqual([0x07, 0xc3]);
  });

  it('room login still reads one hop from the route a synthesized 1-byte ping stored', async () => {
    vi.mocked(window.electronAPI.db.getMeshcoreIdentityHydration).mockResolvedValue({
      contacts: [
        makeRepeaterContactRow({
          nodeId: pubkeyToNodeId(NEAR.pubKey),
          pubKeyHex: keyHex(NEAR.pubKey),
          hopsAway: 0,
          advName: 'DEN-NEAR-RC',
        }),
        makeRepeaterContactRow({
          nodeId: FAR_NODE_ID,
          pubKeyHex: keyHex(FAR.pubKey),
          hopsAway: 1,
          advName: 'DEN-FAR-RC',
        }),
      ],
      nodes: [],
      hopHistory: [],
      messages: [],
    });
    getContactsMock.mockResolvedValue([
      makeRoutedRadioContact({
        pubKey: NEAR.pubKey,
        advName: 'DEN-NEAR-RC',
        outPathLenByte: 0x00,
        route: [],
      }),
      makeRoutedRadioContact({
        pubKey: FAR.pubKey,
        advName: 'DEN-FAR-RC',
        outPathLenByte: 0xff,
        route: [],
        // Leftover evidence lets 1-hop synthesis run after direct tries miss (clean 0xFF aborts).
        staleTail: [0x99],
      }),
    ]);
    answerTracesLikeFirmware([NEAR]);
    const result = await connectConfiguredRuntime();

    vi.useFakeTimers();
    expect(await pingFar(result)).toBe(true);

    // Prefix + full-key direct tries miss; then synthesized [relay, dest] round trip.
    const routed = startMeshcoreTracePathMultiplexedMock.mock.calls[2];
    expect(Array.from(routed?.[1] as Uint8Array)).toEqual([0x57, 0x07, 0x57]);
    // The verified route goes to path history in the same bytes the shared route map holds.
    const stored = usePathHistoryStore.getState().records.get(FAR_NODE_ID)?.[0]?.pathBytes ?? [];
    expect(stored).toEqual([0x57, 0x07]);
    expect(resolveMeshcoreRoomLoginHopsAway({ hops_away: 1 }, Uint8Array.from(stored))).toBe(1);
  });

  it('a 1-hop repeater with no route and no relay fails with no route', async () => {
    vi.mocked(window.electronAPI.db.getMeshcoreIdentityHydration).mockResolvedValue({
      contacts: [
        makeRepeaterContactRow({
          nodeId: FAR_NODE_ID,
          pubKeyHex: keyHex(FAR.pubKey),
          hopsAway: 1,
          advName: 'DEN-FAR-RC',
        }),
      ],
      nodes: [],
      hopHistory: [],
      messages: [],
    });
    getContactsMock.mockResolvedValue([
      makeRoutedRadioContact({
        pubKey: FAR.pubKey,
        advName: 'DEN-FAR-RC',
        outPathLenByte: 0xff,
        route: [],
      }),
    ]);
    answerTracesLikeFirmware([NEAR]);
    const result = await connectConfiguredRuntime();
    expect(result.current.nodes.get(FAR_NODE_ID)?.hops_away).toBe(1);

    vi.useFakeTimers();
    const ok = await pingFar(result);

    expect(ok).toBe(false);
    // Hash-prefix + full-key direct tries, then abort without a relay.
    expect(startMeshcoreTracePathMultiplexedMock).toHaveBeenCalledTimes(2);
    expect(result.current.meshcorePingErrors.get(FAR_NODE_ID)).toBe(
      MESHCORE_PING_NO_ROUTE_ERROR_MSG,
    );
  });
});
