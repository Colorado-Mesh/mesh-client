import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { APP_SETTINGS_STORAGE_KEY } from '../lib/appSettingsStorage';
import { MESHCORE_NOISY_PORTS } from '../lib/diagnostics/RoutingDiagnosticEngine';
import {
  MESHCOM_CAPABILITIES,
  MESHCORE_CAPABILITIES,
  MESHTASTIC_CAPABILITIES,
  RETICULUM_CAPABILITIES,
} from '../lib/radio/BaseRadioProvider';
import {
  CU_HISTORY_MIN_INTERVAL_MS,
  HOP_HISTORY_MIN_INTERVAL_MS,
  MAX_CU_SAMPLES_PER_NODE,
  MAX_FOREIGN_LORA_SENDERS_PER_NODE,
  MAX_HOP_HISTORY_POINTS_PER_NODE,
  MAX_NODE_REDUNDANCY_NODES,
  MAX_NOISE_RATE_SAMPLES_PER_PORT,
  MAX_NOISE_RATE_TRACKED_NODES,
  MAX_PACKET_CACHE_ENTRIES,
  MAX_PATHS_PER_CACHED_PACKET,
} from '../lib/sessionMemoryCaps';
import type { MeshNode } from '../lib/types';
import {
  computeCuStats24h,
  getNoiseStatsForNode,
  type NodeRedundancy,
  NOISE_RATE_STATS_GLOBAL_PRUNE_EVERY,
  type NoiseRateSamples,
  type PacketRecord,
  pruneNoiseRateStatsMap,
  resetDiagnosticsDebounceStateForTests,
  useDiagnosticsStore,
} from './diagnosticsStore';

const SNAPSHOT_KEY = 'mesh-client:diagnosticRowsSnapshot';

describe('diagnosticsStore clearing behavior', () => {
  beforeEach(() => {
    localStorage.removeItem(SNAPSHOT_KEY);
    useDiagnosticsStore.getState().clearDiagnostics();
  });

  afterEach(() => {
    resetDiagnosticsDebounceStateForTests();
    localStorage.removeItem(SNAPSHOT_KEY);
    useDiagnosticsStore.getState().clearDiagnostics();
  });

  it('clearDiagnostics clears in-memory rows and persisted snapshot', () => {
    useDiagnosticsStore.setState({
      diagnosticRows: [
        {
          kind: 'routing',
          id: 'routing:1',
          nodeId: 1,
          type: 'bad_route',
          severity: 'warning',
          description: 'stale routing row',
          detectedAt: Date.now(),
        },
      ],
      diagnosticRowsRestoredAt: Date.now(),
    });
    localStorage.setItem(
      SNAPSHOT_KEY,
      JSON.stringify({
        v: 1,
        savedAt: Date.now(),
        rows: useDiagnosticsStore.getState().diagnosticRows,
      }),
    );

    useDiagnosticsStore.getState().clearDiagnostics();

    const state = useDiagnosticsStore.getState();
    expect(state.diagnosticRows).toEqual([]);
    expect(state.diagnosticRowsRestoredAt).toBeNull();
    expect(localStorage.getItem(SNAPSHOT_KEY)).toBeNull();
  });

  it('clearDiagnostics with preserveForeignLora keeps foreign LoRa detections', () => {
    useDiagnosticsStore
      .getState()
      .recordForeignLora(42, 'meshcore', -55, 9, 0xabc, undefined, 'meshtastic-rf');
    expect(useDiagnosticsStore.getState().foreignLoraDetections.get(42)?.size).toBe(1);

    useDiagnosticsStore.getState().clearDiagnostics({ preserveForeignLora: true });

    const state = useDiagnosticsStore.getState();
    expect(state.diagnosticRows).toEqual([]);
    expect(state.foreignLoraDetections.get(42)?.size).toBe(1);
  });

  it('clearDiagnostics clears noiseRateStats', () => {
    useDiagnosticsStore.getState().recordNoisePort(11, MESHCORE_NOISY_PORTS.DISCOVERY_FLOOD);
    expect(useDiagnosticsStore.getState().noiseRateStats.size).toBe(1);

    useDiagnosticsStore.getState().clearDiagnostics();

    expect(useDiagnosticsStore.getState().noiseRateStats.size).toBe(0);
  });

  it('clearDiagnosticRowsSnapshot cancels pending snapshot persistence timer', () => {
    vi.useFakeTimers();

    useDiagnosticsStore
      .getState()
      .recordForeignLora(1, 'meshcore', -70, 12, undefined, undefined, 'meshtastic-rf');
    useDiagnosticsStore.getState().clearDiagnosticRowsSnapshot();

    vi.advanceTimersByTime(3_000);

    expect(localStorage.getItem(SNAPSHOT_KEY)).toBeNull();
  });
});

describe('diagnosticsStore analysis timers', () => {
  function sampleNode(nodeId: number): MeshNode {
    return {
      node_id: nodeId,
      long_name: `Node ${nodeId}`,
      short_name: `N${nodeId}`,
      hw_model: 'TBEAM',
      snr: 5,
      battery: 100,
      last_heard: Date.now(),
      latitude: null,
      longitude: null,
      hops_away: 2,
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.removeItem(SNAPSHOT_KEY);
    useDiagnosticsStore.getState().clearDiagnostics();
  });

  afterEach(() => {
    resetDiagnosticsDebounceStateForTests();
    localStorage.removeItem(SNAPSHOT_KEY);
    useDiagnosticsStore.getState().clearDiagnostics();
  });

  it('runReanalysis does not cancel incremental analysis timer', () => {
    const store = useDiagnosticsStore.getState();
    const node = sampleNode(42);
    store.processNodeUpdate(node, null);
    expect(vi.getTimerCount()).toBe(1);
    store.runReanalysis(() => new Map([[42, node]]), 1);
    expect(vi.getTimerCount()).toBe(2);
  });

  it('runReanalysis clears pending incremental buffer at schedule time', () => {
    const store = useDiagnosticsStore.getState();
    store.processNodeUpdate(sampleNode(99), null);
    store.runReanalysis(() => new Map(), 1);
    vi.advanceTimersByTime(2000);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('runReanalysis clears LoRa diagnostic rows for Reticulum but keeps native reticulum rows', () => {
    vi.useFakeTimers();
    const store = useDiagnosticsStore.getState();
    const reticulumRow = {
      kind: 'rf' as const,
      id: 'rf:0:reticulum/rns-not-ready',
      nodeId: 0,
      condition: 'reticulum/rns-not-ready',
      cause: 'RNS stack is not ready',
      severity: 'warning' as const,
      detectedAt: Date.now(),
    };
    useDiagnosticsStore.setState({
      diagnosticRows: [
        {
          kind: 'routing',
          id: 'routing:1',
          nodeId: 1,
          type: 'bad_route',
          severity: 'warning',
          description: 'stale routing row',
          detectedAt: Date.now(),
        },
        reticulumRow,
      ],
      diagnosticRowsRestoredAt: Date.now(),
    });
    store.runReanalysis(() => new Map(), 0, RETICULUM_CAPABILITIES);
    vi.advanceTimersByTime(2000);
    expect(useDiagnosticsStore.getState().diagnosticRows).toEqual([reticulumRow]);
    expect(useDiagnosticsStore.getState().diagnosticRowsRestoredAt).toBeNull();
  });

  it('runReanalysis preserves restored rows when node map is not hydrated yet', () => {
    const store = useDiagnosticsStore.getState();
    const restoredAt = Date.now() - 3 * 60 * 1000;
    useDiagnosticsStore.setState({
      diagnosticRows: [
        {
          kind: 'routing',
          id: 'routing:5',
          nodeId: 5,
          type: 'hop_goblin',
          severity: 'error',
          description: 'restored hop goblin',
          detectedAt: restoredAt,
        },
        {
          kind: 'rf',
          id: 'rf:0x1234:mesh_congestion',
          nodeId: 0x1234,
          condition: 'Mesh Congestion',
          cause: 'dupes',
          severity: 'warning',
          detectedAt: restoredAt,
        },
      ],
      diagnosticRowsRestoredAt: restoredAt,
    });
    store.runReanalysis(() => new Map(), 0x1234);
    vi.advanceTimersByTime(2000);
    const state = useDiagnosticsStore.getState();
    expect(state.diagnosticRows).toHaveLength(2);
    expect(state.diagnosticRowsRestoredAt).toBe(restoredAt);
  });

  it('runReanalysis preserves restored RF rows when nodes hydrate before live telemetry', () => {
    const store = useDiagnosticsStore.getState();
    const restoredAt = Date.now() - 3 * 60 * 1000;
    const remote = sampleNode(5);
    useDiagnosticsStore.setState({
      diagnosticRows: [
        {
          kind: 'rf',
          id: 'rf:5:channel_utilization_spike',
          nodeId: 5,
          condition: 'Channel Utilization Spike',
          cause: 'restored spike',
          severity: 'warning',
          detectedAt: restoredAt,
        },
      ],
      diagnosticRowsRestoredAt: restoredAt,
    });
    store.runReanalysis(() => new Map([[5, remote]]), 1);
    vi.advanceTimersByTime(2000);
    const state = useDiagnosticsStore.getState();
    expect(
      state.diagnosticRows.some(
        (r) => r.kind === 'rf' && r.condition === 'Channel Utilization Spike',
      ),
    ).toBe(true);
    expect(state.diagnosticRowsRestoredAt).toBeNull();
  });

  it.each([MESHTASTIC_CAPABILITIES, MESHCORE_CAPABILITIES, MESHCOM_CAPABILITIES])(
    'ages remote RF warnings from last contact across repeated analyses ($protocol)',
    (capabilities) => {
      const store = useDiagnosticsStore.getState();
      const heard = Math.floor(Date.now() / 1000) - 3500;
      const remote = {
        ...sampleNode(5),
        last_heard: heard,
        channel_utilization: 32,
        air_util_tx: 4,
      };
      const analyze = () => {
        store.runReanalysis(() => new Map([[5, remote]]), 1, capabilities);
        vi.advanceTimersByTime(2000);
        return useDiagnosticsStore.getState().diagnosticRows.filter((r) => r.kind === 'rf');
      };

      expect(analyze()).toMatchObject([
        { condition: 'External Interference', detectedAt: heard * 1000 },
      ]);
      vi.advanceTimersByTime(30_000);
      expect(analyze()).toMatchObject([{ detectedAt: heard * 1000 }]);
      vi.advanceTimersByTime(70_000);
      expect(analyze()).toEqual([]);
      remote.last_heard = Date.now();
      expect(analyze()).toMatchObject([{ detectedAt: remote.last_heard }]);
    },
  );

  it('drops a restored warning when the remote node was last heard days ago', () => {
    const remote = {
      ...sampleNode(5),
      last_heard: Date.now() - 5 * 86_400_000,
      channel_utilization: 32,
      air_util_tx: 4,
    };
    useDiagnosticsStore.setState({
      diagnosticRows: [
        {
          kind: 'rf',
          id: 'rf:5:external_interference',
          nodeId: 5,
          condition: 'External Interference',
          cause: 'cached',
          severity: 'warning',
          detectedAt: Date.now(),
        },
      ],
      diagnosticRowsRestoredAt: Date.now(),
    });
    useDiagnosticsStore.getState().runReanalysis(() => new Map([[5, remote]]), 1);
    vi.advanceTimersByTime(2000);
    expect(useDiagnosticsStore.getState().diagnosticRows).toEqual([]);
  });

  it('runReanalysis clears pending large-mesh timer when superseded', () => {
    const store = useDiagnosticsStore.getState();
    const largeMap = new Map<number, MeshNode>();
    largeMap.set(1, sampleNode(1));
    for (let i = 2; i <= 2002; i++) {
      largeMap.set(i, sampleNode(i));
    }
    store.runReanalysis(() => largeMap, 1);
    expect(vi.getTimerCount()).toBe(1);
    store.runReanalysis(() => new Map([[2, sampleNode(2)]]), 1);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(10_000);
    vi.runAllTimers();
  });

  it('superseded runReanalysis generation does not mutate diagnostic rows', () => {
    const store = useDiagnosticsStore.getState();
    useDiagnosticsStore.setState({
      diagnosticRows: [
        {
          kind: 'routing',
          id: 'routing:stale-marker',
          nodeId: 99,
          type: 'bad_route',
          severity: 'warning',
          description: 'stale marker row',
          detectedAt: Date.now(),
        },
      ],
      diagnosticRowsRestoredAt: null,
    });

    const largeMap = new Map<number, MeshNode>();
    for (let i = 1; i <= 2001; i++) {
      largeMap.set(i, sampleNode(i));
    }
    store.runReanalysis(() => largeMap, 1);
    store.runReanalysis(() => new Map([[2, sampleNode(2)]]), 1);

    vi.advanceTimersByTime(2_001);
    vi.runOnlyPendingTimers();
    const rowsAfterLatest = useDiagnosticsStore.getState().diagnosticRows;
    const markerAfterLatest = rowsAfterLatest.some((r) => r.id === 'routing:stale-marker');

    vi.advanceTimersByTime(10_000);
    vi.runOnlyPendingTimers();
    const rowsAfterStaleWindow = useDiagnosticsStore.getState().diagnosticRows;

    expect(markerAfterLatest).toBe(
      rowsAfterStaleWindow.some((r) => r.id === 'routing:stale-marker'),
    );
    expect(rowsAfterStaleWindow).toEqual(rowsAfterLatest);
  });

  it('clearDiagnostics cancels both pending analysis timers', () => {
    const store = useDiagnosticsStore.getState();
    store.processNodeUpdate(sampleNode(1), null);
    store.runReanalysis(() => new Map(), 1);
    expect(vi.getTimerCount()).toBe(2);
    store.clearDiagnostics();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('processNodeUpdate records channel_utilization in cuHistory', () => {
    const store = useDiagnosticsStore.getState();
    const node: MeshNode = {
      ...sampleNode(7),
      channel_utilization: 18.5,
    };
    store.processNodeUpdate(node, null);
    const samples = useDiagnosticsStore.getState().cuHistory.get(7);
    expect(samples).toBeDefined();
    expect(samples!.length).toBe(1);
    expect(samples![0].cu).toBe(18.5);
  });

  it('persists cuHistory to localStorage and clears it with clearDiagnostics', () => {
    vi.useFakeTimers();
    const CU_KEY = 'mesh-client:cuHistorySnapshot';
    localStorage.removeItem(CU_KEY);
    const store = useDiagnosticsStore.getState();
    store.processNodeUpdate({ ...sampleNode(9), channel_utilization: 22 }, null);
    vi.advanceTimersByTime(600);
    const raw = localStorage.getItem(CU_KEY);
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw!) as {
      v: number;
      entries: [number, { t: number; cu: number }[]][];
    };
    expect(parsed.v).toBe(1);
    expect(parsed.entries.some(([id]) => id === 9)).toBe(true);
    store.clearDiagnostics();
    expect(localStorage.getItem(CU_KEY)).toBeNull();
    expect(useDiagnosticsStore.getState().cuHistory.size).toBe(0);
    vi.useRealTimers();
  });

  it('persists cuHistory entries ranked by latest sample freshness so long-lived self node is retained', () => {
    vi.useFakeTimers();
    const CU_KEY = 'mesh-client:cuHistorySnapshot';
    localStorage.removeItem(CU_KEY);
    const baseTime = Date.now();
    // Seed self node (id=1) inserted first with the freshest sample, followed by 505 older remotes.
    const seeded = new Map<number, { t: number; cu: number }[]>();
    seeded.set(1, [{ t: baseTime + 10_000, cu: 33 }]);
    for (let id = 2; id <= 506; id += 1) {
      seeded.set(id, [{ t: baseTime + id, cu: 10 }]);
    }
    useDiagnosticsStore.setState({ cuHistory: seeded });

    // Trigger a fresh CU sample on node 1 to schedule persistence.
    vi.setSystemTime(baseTime + 20_000);
    useDiagnosticsStore
      .getState()
      .processNodeUpdate({ ...sampleNode(1), channel_utilization: 35 }, null);
    vi.advanceTimersByTime(600);

    const raw = localStorage.getItem(CU_KEY);
    expect(raw).toBeTruthy();
    const parsed = JSON.parse(raw!) as {
      v: number;
      entries: [number, { t: number; cu: number }[]][];
    };
    expect(parsed.entries).toHaveLength(500);
    expect(parsed.entries.some(([id]) => id === 1)).toBe(true);
    expect(parsed.entries.some(([id]) => id === 2)).toBe(false);
    localStorage.removeItem(CU_KEY);
    vi.useRealTimers();
  });
});

describe('diagnosticsStore reference position gates distance checks', () => {
  const DENVER = { lat: 39.7392, lon: -104.9903 };
  const KANSAS_CITY = { lat: 39.0997, lon: -94.5786 };

  function node(nodeId: number, lat: number, lon: number, hops: number): MeshNode {
    return {
      node_id: nodeId,
      long_name: `Node ${nodeId}`,
      short_name: `N${nodeId}`,
      hw_model: 'TBEAM',
      snr: 5,
      battery: 100,
      last_heard: Date.now(),
      latitude: lat,
      longitude: lon,
      hops_away: hops,
    };
  }

  function impossibleHopRowsAfterReanalysis(): number {
    const nodes = new Map<number, MeshNode>([
      [1, node(1, DENVER.lat, DENVER.lon, 0)],
      [2, node(2, KANSAS_CITY.lat, KANSAS_CITY.lon, 0)],
    ]);
    useDiagnosticsStore.getState().runReanalysis(() => nodes, 1);
    vi.advanceTimersByTime(2000);
    return useDiagnosticsStore
      .getState()
      .diagnosticRows.filter((r) => r.kind === 'routing' && r.type === 'impossible_hop').length;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.removeItem(SNAPSHOT_KEY);
    useDiagnosticsStore.getState().clearDiagnostics();
  });

  afterEach(() => {
    resetDiagnosticsDebounceStateForTests();
    useDiagnosticsStore.getState().setOurPositionReference(null);
    useDiagnosticsStore.getState().clearDiagnostics();
    localStorage.removeItem(SNAPSHOT_KEY);
    vi.useRealTimers();
  });

  it('skips impossible-hop when our position is an approximate IP fix', () => {
    useDiagnosticsStore
      .getState()
      .setOurPositionReference({ ...DENVER, source: 'ip', trust: 'approximate' });
    expect(impossibleHopRowsAfterReanalysis()).toBe(0);
  });

  it('skips impossible-hop for an unconfirmed saved location (laptop may have moved)', () => {
    useDiagnosticsStore
      .getState()
      .setOurPositionReference({ ...DENVER, source: 'static', trust: 'needsConfirm' });
    expect(impossibleHopRowsAfterReanalysis()).toBe(0);
  });

  it('skips impossible-hop when no reference was published, even with SQLite self coords', () => {
    expect(impossibleHopRowsAfterReanalysis()).toBe(0);
  });

  it('reports impossible-hop once the reference is trusted', () => {
    useDiagnosticsStore
      .getState()
      .setOurPositionReference({ ...DENVER, source: 'static', trust: 'trusted' });
    expect(impossibleHopRowsAfterReanalysis()).toBe(1);
  });
});

describe('diagnosticsStore distanceOffsetKm', () => {
  afterEach(() => {
    useDiagnosticsStore.getState().setDistanceOffsetKm(0);
  });

  it('setDistanceOffsetKm clamps to 0–50', () => {
    useDiagnosticsStore.getState().setDistanceOffsetKm(-5);
    expect(useDiagnosticsStore.getState().distanceOffsetKm).toBe(0);
    useDiagnosticsStore.getState().setDistanceOffsetKm(50.5);
    expect(useDiagnosticsStore.getState().distanceOffsetKm).toBe(50);
    useDiagnosticsStore.getState().setDistanceOffsetKm(12.5);
    expect(useDiagnosticsStore.getState().distanceOffsetKm).toBe(12.5);
  });

  it('setDistanceOffsetKm ignores non-finite values', () => {
    useDiagnosticsStore.getState().setDistanceOffsetKm(3);
    useDiagnosticsStore.getState().setDistanceOffsetKm(Number.NaN);
    expect(useDiagnosticsStore.getState().distanceOffsetKm).toBe(3);
  });

  it('analyzeNode call sites pass store distanceOffsetKm not a hardcoded 0', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const src = readFileSync(resolve(__dirname, 'diagnosticsStore.ts'), 'utf8');
    expect(src).toMatch(/analyzeNode\([\s\S]*?s\.distanceOffsetKm/);
    expect(src).toMatch(/analyzeNode\([\s\S]*?state\.distanceOffsetKm/);
    expect(src).not.toMatch(/analyzeNode\([\s\S]*?distanceMultiplier,\s*0,/);
  });
});

describe('recordPacketPath redundancy', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-15T12:00:00.000Z'));
    useDiagnosticsStore.getState().clearDiagnostics();
  });

  afterEach(() => {
    useDiagnosticsStore.getState().clearDiagnostics();
    vi.useRealTimers();
  });

  it('tracks last-20 packets incrementally without requiring a full cache scan', () => {
    const store = useDiagnosticsStore.getState();
    const path = { transport: 'rf' as const, timestamp: Date.now(), snr: 5 };
    for (let i = 1; i <= 25; i += 1) {
      store.recordPacketPath(1000 + i, 42, path);
    }
    // Second sighting of an older packet updates paths and re-enters the recent window.
    store.recordPacketPath(1001, 42, { ...path, snr: 6 });
    const redundancy = useDiagnosticsStore.getState().nodeRedundancy.get(42);
    expect(redundancy).toBeDefined();
    expect(redundancy!.recentPackets).toHaveLength(20);
    expect(redundancy!.recentPackets.some((p) => p.packetId === 1001)).toBe(true);
    // Tied lastSeen: new record precedes retained ones so 1025 stays in the window.
    expect(redundancy!.recentPackets.some((p) => p.packetId === 1025)).toBe(true);
    expect(redundancy!.maxPaths).toBeGreaterThanOrEqual(2);
    expect(redundancy!.score).toBeGreaterThan(0);
  });
});

describe('diagnosticsStore history caps', () => {
  function sampleNode(nodeId: number): MeshNode {
    return {
      node_id: nodeId,
      long_name: `Node ${nodeId}`,
      short_name: `N${nodeId}`,
      hw_model: 'TBEAM',
      snr: 5,
      battery: 100,
      last_heard: Date.now(),
      latitude: null,
      longitude: null,
      hops_away: 2,
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-15T12:00:00.000Z'));
    useDiagnosticsStore.getState().clearDiagnostics();
  });

  afterEach(() => {
    resetDiagnosticsDebounceStateForTests();
    useDiagnosticsStore.getState().clearDiagnostics();
    vi.useRealTimers();
  });

  it('skips an unchanged hop count seen within the min interval, but records changes', () => {
    const store = useDiagnosticsStore.getState();
    const node = { ...sampleNode(5), hops_away: 2 };
    store.processNodeUpdate(node, null);
    vi.advanceTimersByTime(1_000);
    store.processNodeUpdate(node, null);
    expect(useDiagnosticsStore.getState().hopHistory.get(5)).toHaveLength(1);
    vi.advanceTimersByTime(1_000);
    store.processNodeUpdate({ ...node, hops_away: 3 }, null);
    expect(useDiagnosticsStore.getState().hopHistory.get(5)).toHaveLength(2);
    vi.advanceTimersByTime(HOP_HISTORY_MIN_INTERVAL_MS);
    store.processNodeUpdate({ ...node, hops_away: 3 }, null);
    expect(useDiagnosticsStore.getState().hopHistory.get(5)).toHaveLength(3);
  });

  it('caps hop-history points per node, keeping the newest', () => {
    const store = useDiagnosticsStore.getState();
    const total = MAX_HOP_HISTORY_POINTS_PER_NODE + 20;
    for (let i = 0; i < total; i += 1) {
      // Alternate hops so no sample is redundant.
      store.processNodeUpdate({ ...sampleNode(6), hops_away: i % 2 }, null);
      vi.advanceTimersByTime(10);
    }
    const points = useDiagnosticsStore.getState().hopHistory.get(6) ?? [];
    expect(points).toHaveLength(MAX_HOP_HISTORY_POINTS_PER_NODE);
    expect(points.at(-1)?.h).toBe((total - 1) % 2);
  });

  it('caps channel-utilization samples per node', () => {
    const store = useDiagnosticsStore.getState();
    const total = MAX_CU_SAMPLES_PER_NODE + 10;
    for (let i = 0; i < total; i += 1) {
      store.processNodeUpdate({ ...sampleNode(8), channel_utilization: i }, null);
      vi.advanceTimersByTime(10);
    }
    const samples = useDiagnosticsStore.getState().cuHistory.get(8) ?? [];
    expect(samples).toHaveLength(MAX_CU_SAMPLES_PER_NODE);
    expect(samples.at(-1)?.cu).toBe(total - 1);
  });

  it('caps paths retained per cached packet', () => {
    const store = useDiagnosticsStore.getState();
    const total = MAX_PATHS_PER_CACHED_PACKET + 10;
    for (let i = 0; i < total; i += 1) {
      store.recordPacketPath(777, 42, { transport: 'rf', timestamp: i, snr: i });
    }
    const record = useDiagnosticsStore.getState().packetCache.get(777);
    expect(record?.paths).toHaveLength(MAX_PATHS_PER_CACHED_PACKET);
    expect(record?.paths.at(-1)?.snr).toBe(total - 1);
  });

  it('skips unchanged channel_utilization within CU_HISTORY_MIN_INTERVAL_MS and records changes', () => {
    const store = useDiagnosticsStore.getState();
    const node = { ...sampleNode(10), channel_utilization: 14.5 };
    store.processNodeUpdate(node, null);
    const firstMapRef = useDiagnosticsStore.getState().cuHistory;
    expect(firstMapRef.get(10)).toHaveLength(1);

    vi.advanceTimersByTime(5_000);
    store.processNodeUpdate(node, null);
    expect(useDiagnosticsStore.getState().cuHistory).toBe(firstMapRef);
    expect(useDiagnosticsStore.getState().cuHistory.get(10)).toHaveLength(1);

    vi.advanceTimersByTime(1_000);
    store.processNodeUpdate({ ...node, channel_utilization: 16.0 }, null);
    expect(useDiagnosticsStore.getState().cuHistory.get(10)).toHaveLength(2);

    vi.advanceTimersByTime(CU_HISTORY_MIN_INTERVAL_MS);
    store.processNodeUpdate({ ...node, channel_utilization: 16.0 }, null);
    expect(useDiagnosticsStore.getState().cuHistory.get(10)).toHaveLength(3);
  });

  it('bounds nodeRedundancy and packetCache under high node/packet churn', () => {
    const store = useDiagnosticsStore.getState();
    const now = Date.now();
    // Pre-populate near caps so the test runs fast while verifying cap enforcement.
    const seedRedundancy = new Map<number, NodeRedundancy>();
    for (let i = 1; i <= MAX_NODE_REDUNDANCY_NODES; i += 1) {
      seedRedundancy.set(i, { maxPaths: 1, score: 0, recentPackets: [] });
    }
    const seedPacketCache = new Map<number, PacketRecord>();
    for (let i = 1; i <= MAX_PACKET_CACHE_ENTRIES; i += 1) {
      seedPacketCache.set(i, {
        packetId: i,
        fromNodeId: 1,
        paths: [{ transport: 'rf', timestamp: now }],
        firstSeen: now,
        lastSeen: now,
      });
    }
    useDiagnosticsStore.setState({
      nodeRedundancy: seedRedundancy,
      packetCache: seedPacketCache,
    });

    for (let extra = 1; extra <= 5; extra += 1) {
      store.recordPacketPath(MAX_PACKET_CACHE_ENTRIES + extra, MAX_NODE_REDUNDANCY_NODES + extra, {
        transport: 'rf',
        timestamp: now,
      });
    }

    const state = useDiagnosticsStore.getState();
    expect(state.nodeRedundancy.size).toBeLessThanOrEqual(MAX_NODE_REDUNDANCY_NODES);
    expect(state.nodeRedundancy.has(MAX_NODE_REDUNDANCY_NODES + 5)).toBe(true);
    expect(state.packetCache.size).toBeLessThanOrEqual(MAX_PACKET_CACHE_ENTRIES);
  });

  it('bounds foreignLoraDetections inner bySender map per receiver node', () => {
    const store = useDiagnosticsStore.getState();
    const total = MAX_FOREIGN_LORA_SENDERS_PER_NODE + 15;
    for (let sender = 1; sender <= total; sender += 1) {
      store.recordForeignLora(99, 'meshcore', -80, 4, sender, undefined, 'meshtastic-rf');
    }
    const bySender = useDiagnosticsStore.getState().foreignLoraDetections.get(99);
    expect(bySender).toBeDefined();
    expect(bySender!.size).toBeLessThanOrEqual(MAX_FOREIGN_LORA_SENDERS_PER_NODE);
  });
});

describe('computeCuStats24h', () => {
  it('returns null for empty samples', () => {
    expect(computeCuStats24h([])).toBeNull();
  });

  it('returns null when all samples are older than 24h', () => {
    const old = Date.now() - 25 * 60 * 60 * 1000;
    expect(computeCuStats24h([{ t: old, cu: 10 }])).toBeNull();
  });

  it('computes average and span for fresh samples', () => {
    const now = Date.now();
    const samples = [
      { t: now - 60_000, cu: 10 },
      { t: now - 120_000, cu: 20 },
      { t: now - 180_000, cu: 30 },
    ];
    const result = computeCuStats24h(samples);
    expect(result).not.toBeNull();
    expect(result!.sampleCount).toBe(3);
    expect(result!.average).toBeCloseTo(20);
    expect(result!.spanMs).toBeGreaterThan(0);
  });

  it('prunes samples older than 24h before computing', () => {
    const now = Date.now();
    const samples = [
      { t: now - 25 * 60 * 60 * 1000, cu: 100 },
      { t: now - 1000, cu: 10 },
    ];
    const result = computeCuStats24h(samples);
    expect(result).not.toBeNull();
    expect(result!.sampleCount).toBe(1);
    expect(result!.average).toBe(10);
  });

  it('returns spanMs of 0 for a single sample', () => {
    const now = Date.now();
    const result = computeCuStats24h([{ t: now - 1000, cu: 15 }]);
    expect(result).not.toBeNull();
    expect(result!.spanMs).toBe(0);
    expect(result!.sampleCount).toBe(1);
  });
});

describe('noiseRateStats retention', () => {
  function noiseSamples(timestamps: number[], saturated = false): NoiseRateSamples {
    return { timestamps, saturated };
  }

  beforeEach(() => {
    useDiagnosticsStore.getState().clearDiagnostics();
  });

  afterEach(() => {
    resetDiagnosticsDebounceStateForTests();
    useDiagnosticsStore.getState().clearDiagnostics();
  });

  it('pruneNoiseRateStatsMap drops departed senders whose window has expired', () => {
    const now = Date.now();
    const cutoff = now - 60 * 60 * 1000;
    const map = new Map<number, Map<number, NoiseRateSamples>>([
      [1, new Map([[MESHCORE_NOISY_PORTS.DISCOVERY_FLOOD, noiseSamples([cutoff - 1])]])],
      [2, new Map([[MESHCORE_NOISY_PORTS.ROOM_ADVERT, noiseSamples([now])]])],
    ]);
    const pruned = pruneNoiseRateStatsMap(map, cutoff);
    expect(pruned.has(1)).toBe(false);
    expect(pruned.get(2)?.get(MESHCORE_NOISY_PORTS.ROOM_ADVERT)).toEqual(noiseSamples([now]));
  });

  it('recordNoisePort filters only the current sender+port on the hot path', () => {
    const stale = Date.now() - 2 * 60 * 60 * 1000;
    useDiagnosticsStore.setState({
      noiseRateStats: new Map([
        [99, new Map([[MESHCORE_NOISY_PORTS.DISCOVERY_FLOOD, noiseSamples([stale])]])],
      ]),
    });

    useDiagnosticsStore.getState().recordNoisePort(7, MESHCORE_NOISY_PORTS.FLOOD_REQUEST);

    const stats = useDiagnosticsStore.getState().noiseRateStats;
    // Departed senders stay until the deferred global sweep.
    expect(stats.has(99)).toBe(true);
    expect(stats.get(7)?.get(MESHCORE_NOISY_PORTS.FLOOD_REQUEST)?.timestamps.length).toBe(1);
  });

  it('recordNoisePort runs a global expiry sweep every N writes', () => {
    const stale = Date.now() - 2 * 60 * 60 * 1000;
    useDiagnosticsStore.setState({
      noiseRateStats: new Map([
        [99, new Map([[MESHCORE_NOISY_PORTS.DISCOVERY_FLOOD, noiseSamples([stale])]])],
      ]),
    });

    for (let i = 0; i < NOISE_RATE_STATS_GLOBAL_PRUNE_EVERY; i++) {
      useDiagnosticsStore.getState().recordNoisePort(7, MESHCORE_NOISY_PORTS.FLOOD_REQUEST);
    }

    const stats = useDiagnosticsStore.getState().noiseRateStats;
    expect(stats.has(99)).toBe(false);
    expect(stats.get(7)?.get(MESHCORE_NOISY_PORTS.FLOOD_REQUEST)?.timestamps.length).toBe(
      NOISE_RATE_STATS_GLOBAL_PRUNE_EVERY,
    );
  });

  it('caps noisy-port timestamps per sender and marks capped counts saturated', () => {
    for (let i = 0; i < MAX_NOISE_RATE_SAMPLES_PER_PORT + 5; i += 1) {
      useDiagnosticsStore.getState().recordNoisePort(7, MESHCORE_NOISY_PORTS.FLOOD_REQUEST);
    }
    const stored = useDiagnosticsStore
      .getState()
      .noiseRateStats.get(7)
      ?.get(MESHCORE_NOISY_PORTS.FLOOD_REQUEST);
    expect(stored?.timestamps.length).toBe(MAX_NOISE_RATE_SAMPLES_PER_PORT);
    expect(stored?.saturated).toBe(true);

    const stats = getNoiseStatsForNode(useDiagnosticsStore.getState().noiseRateStats, 7);
    expect(stats?.counts[MESHCORE_NOISY_PORTS.FLOOD_REQUEST]).toBe(MAX_NOISE_RATE_SAMPLES_PER_PORT);
    expect(stats?.saturatedPorts).toEqual([MESHCORE_NOISY_PORTS.FLOOD_REQUEST]);

    const noisy = new Map<number, Map<number, NoiseRateSamples>>();
    for (let i = 1; i <= MAX_NOISE_RATE_TRACKED_NODES; i += 1) {
      noisy.set(i, new Map([[MESHCORE_NOISY_PORTS.FLOOD_REQUEST, noiseSamples([Date.now()])]]));
    }
    useDiagnosticsStore.setState({ noiseRateStats: noisy });
    useDiagnosticsStore.getState().recordNoisePort(999_999, MESHCORE_NOISY_PORTS.FLOOD_REQUEST);
    expect(useDiagnosticsStore.getState().noiseRateStats.size).toBeLessThanOrEqual(
      MAX_NOISE_RATE_TRACKED_NODES,
    );
    expect(useDiagnosticsStore.getState().noiseRateStats.has(999_999)).toBe(true);
  });

  it('pruneNoiseRateStatsMap clamps oversized persisted arrays and preserves saturation', () => {
    const now = Date.now();
    const cutoff = now - 60 * 60 * 1000;
    const huge = Array.from({ length: MAX_NOISE_RATE_SAMPLES_PER_PORT + 10 }, (_, i) => now + i);
    const map = new Map<number, Map<number, NoiseRateSamples>>([
      [1, new Map([[MESHCORE_NOISY_PORTS.DISCOVERY_FLOOD, noiseSamples(huge)]])],
    ]);
    const pruned = pruneNoiseRateStatsMap(map, cutoff);
    const capped = pruned.get(1)?.get(MESHCORE_NOISY_PORTS.DISCOVERY_FLOOD);
    expect(capped?.timestamps.length).toBe(MAX_NOISE_RATE_SAMPLES_PER_PORT);
    expect(capped?.saturated).toBe(true);
    expect(getNoiseStatsForNode(pruned, 1)?.saturatedPorts).toEqual([
      MESHCORE_NOISY_PORTS.DISCOVERY_FLOOD,
    ]);

    const expired = new Map<number, Map<number, NoiseRateSamples>>([
      [
        2,
        new Map([
          [
            MESHCORE_NOISY_PORTS.DISCOVERY_FLOOD,
            noiseSamples([cutoff - 1, now - 1_000, now], true),
          ],
        ]),
      ],
    ]);
    expect(
      pruneNoiseRateStatsMap(expired, cutoff).get(2)?.get(MESHCORE_NOISY_PORTS.DISCOVERY_FLOOD)
        ?.saturated,
    ).toBe(false);
  });
});

describe('diagnosticsStore audit regressions (MAP-21, MAP-23, MAP-25, MAP-26)', () => {
  function sampleNode(nodeId: number, overrides: Partial<MeshNode> = {}): MeshNode {
    return {
      node_id: nodeId,
      long_name: `Node ${nodeId}`,
      short_name: `N${nodeId}`,
      hw_model: 'TBEAM',
      snr: 5,
      battery: 100,
      last_heard: Date.now(),
      latitude: null,
      longitude: null,
      hops_away: 2,
      ...overrides,
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-15T12:00:00.000Z'));
    useDiagnosticsStore.getState().clearDiagnostics();
  });

  afterEach(() => {
    resetDiagnosticsDebounceStateForTests();
    useDiagnosticsStore.getState().clearDiagnostics();
    vi.useRealTimers();
  });

  it('MAP-21: reads newest MeshCore trace [0] instead of oldest .at(-1) for weak_link', () => {
    const store = useDiagnosticsStore.getState();
    const target = sampleNode(50, { hops_away: 2, snr: 5 });

    // Newest trace [0] is healthy, oldest [1] had a weak hop — should NOT emit weak_link.
    useDiagnosticsStore.setState({
      meshcoreTraceHistory: new Map([
        [
          50,
          [
            { id: 2, timestamp: Date.now(), pathLen: 2, pathSnrs: [7, 6], lastSnr: 6, tag: 2 },
            {
              id: 1,
              timestamp: Date.now() - 60_000,
              pathLen: 2,
              pathSnrs: [-12, 4],
              lastSnr: 4,
              tag: 1,
            },
          ],
        ],
      ]),
    });
    store.runReanalysis(() => new Map([[50, target]]), 1, MESHCORE_CAPABILITIES);
    vi.advanceTimersByTime(2_100);
    expect(
      useDiagnosticsStore
        .getState()
        .diagnosticRows.some((r) => r.kind === 'routing' && r.type === 'weak_link'),
    ).toBe(false);

    // Reverse: newest trace [0] has weak hop, oldest [1] was healthy — SHOULD emit weak_link.
    useDiagnosticsStore.setState({
      meshcoreTraceHistory: new Map([
        [
          50,
          [
            { id: 3, timestamp: Date.now(), pathLen: 2, pathSnrs: [-12, 4], lastSnr: 4, tag: 3 },
            {
              id: 2,
              timestamp: Date.now() - 60_000,
              pathLen: 2,
              pathSnrs: [7, 6],
              lastSnr: 6,
              tag: 2,
            },
          ],
        ],
      ]),
    });
    store.processNodeUpdate(target, null, 1, MESHCORE_CAPABILITIES);
    vi.advanceTimersByTime(2_100);
    expect(
      useDiagnosticsStore
        .getState()
        .diagnosticRows.some(
          (r) => r.kind === 'routing' && r.nodeId === 50 && r.type === 'weak_link',
        ),
    ).toBe(true);
  });

  it('MAP-23: preserves undefined num_packets_rx_bad and resets baselines on counter rollover', () => {
    const store = useDiagnosticsStore.getState();
    // Pre-seed baseline at 0 so deltas reflect current values.
    useDiagnosticsStore.setState({
      localStatsBaselines: new Map([
        [1, { rxTotal: 0, rxDupe: 0, rxBad: 0, capturedAt: Date.now() }],
      ]),
    });

    // num_packets_rx_bad is undefined: must NOT turn into 0 and false-fire Non-LoRa Noise / RFI.
    const selfNoBad = sampleNode(1, {
      channel_utilization: 50,
      num_packets_rx: 100,
      num_packets_rx_bad: undefined,
    });
    store.processNodeUpdate(selfNoBad, selfNoBad, 1, MESHTASTIC_CAPABILITIES);
    vi.advanceTimersByTime(2_100);
    expect(
      useDiagnosticsStore
        .getState()
        .diagnosticRows.some((r) => r.kind === 'rf' && r.condition === 'Non-LoRa Noise / RFI'),
    ).toBe(false);

    // Simulate radio reboot: counters drop below existing baseline (rxTotal 500 -> 20, rxBad 100 -> 10).
    useDiagnosticsStore.setState({
      localStatsBaselines: new Map([
        [1, { rxTotal: 500, rxDupe: 50, rxBad: 100, capturedAt: Date.now() }],
      ]),
    });
    const postReboot = sampleNode(1, {
      channel_utilization: 45,
      num_packets_rx: 20,
      num_packets_rx_bad: 10,
      num_rx_dupe: 0,
    });
    store.processNodeUpdate(postReboot, postReboot, 1, MESHTASTIC_CAPABILITIES);
    vi.advanceTimersByTime(2_100);
    expect(
      useDiagnosticsStore
        .getState()
        .diagnosticRows.some(
          (r) => r.kind === 'rf' && r.condition === '900MHz Industrial Interference',
        ),
    ).toBe(true);
    expect(useDiagnosticsStore.getState().localStatsBaselines.get(1)?.rxTotal).toBe(0);
  });

  it('MAP-23: evaluates connected node with only meshcore_local_stats', () => {
    const store = useDiagnosticsStore.getState();
    const selfMeshcore = sampleNode(1, {
      channel_utilization: undefined,
      num_packets_rx: undefined,
      num_packets_rx_bad: undefined,
      meshcore_local_stats: {
        batteryMilliVolts: 4000,
        uptimeSecs: 100,
        queueLen: 255,
        noiseFloor: -110,
        lastRssi: -80,
        lastSnr: 5,
        txAirSecs: 1,
        rxAirSecs: 1,
        recv: 10,
        sent: 10,
        nSentFlood: 0,
        nSentDirect: 10,
        nRecvFlood: 0,
        nRecvDirect: 10,
      },
    });
    store.processNodeUpdate(selfMeshcore, selfMeshcore, 1, MESHCORE_CAPABILITIES);
    vi.advanceTimersByTime(2_100);
    expect(
      useDiagnosticsStore
        .getState()
        .diagnosticRows.some(
          (r) =>
            r.kind === 'rf' && r.condition === 'High Companion TX Queue' && r.severity === 'error',
        ),
    ).toBe(true);
  });

  it('MAP-25: preserves connected-node diagnosis across remote updates and keeps Reticulum rows across reanalysis/clear', () => {
    const store = useDiagnosticsStore.getState();
    const selfNode = sampleNode(1, {
      channel_utilization: 55,
      air_util_tx: 1,
    });
    const remoteNode = sampleNode(2, { hops_away: 1 });
    // Queue connected-node update, then immediately queue remote update without myNodeNum.
    store.processNodeUpdate(selfNode, selfNode, 1, MESHTASTIC_CAPABILITIES);
    store.processNodeUpdate(remoteNode, selfNode, undefined, MESHTASTIC_CAPABILITIES);
    vi.advanceTimersByTime(2_100);
    expect(
      useDiagnosticsStore
        .getState()
        .diagnosticRows.some((r) => r.kind === 'rf' && r.condition === 'Utilization vs. TX'),
    ).toBe(true);

    // Concurrent Reticulum row added while runReanalysis is pending must survive commit.
    const reticulumRow = {
      kind: 'rf' as const,
      id: 'rf:1:reticulum/rns-not-ready',
      nodeId: 1,
      condition: 'reticulum/rns-not-ready',
      cause: 'RNS stack is not ready',
      severity: 'warning' as const,
      detectedAt: Date.now(),
    };
    store.runReanalysis(
      () =>
        new Map([
          [1, selfNode],
          [2, remoteNode],
        ]),
      1,
      MESHTASTIC_CAPABILITIES,
    );
    useDiagnosticsStore.setState((s) => ({
      diagnosticRows: [...s.diagnosticRows, reticulumRow],
    }));
    vi.advanceTimersByTime(2_100);
    expect(
      useDiagnosticsStore.getState().diagnosticRows.some((r) => r.id === reticulumRow.id),
    ).toBe(true);

    // Protocol-switch clear with preserveForeignLora preserves Reticulum rows.
    store.clearDiagnostics({ preserveForeignLora: true });
    expect(useDiagnosticsStore.getState().diagnosticRows).toEqual([reticulumRow]);
  });

  it('MAP-26: ignores NaN channel_utilization samples so 24h CU stats are never poisoned', () => {
    const store = useDiagnosticsStore.getState();
    store.processNodeUpdate(sampleNode(7, { channel_utilization: Number.NaN }), null);
    expect(useDiagnosticsStore.getState().cuHistory.get(7)).toBeUndefined();
    const stats = computeCuStats24h([
      { t: Date.now() - 60_000, cu: 10 },
      { t: Date.now() - 30_000, cu: Number.NaN },
      { t: Date.now() - 10_000, cu: 20 },
    ]);
    expect(stats?.sampleCount).toBe(2);
    expect(stats?.average).toBeCloseTo(15);
  });
});

describe('diagnosticsStore auto-traceroute preference routing', () => {
  beforeEach(() => {
    localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
    useDiagnosticsStore.setState({
      autoTracerouteEnabledMeshtastic: false,
      autoTracerouteEnabledMeshcore: false,
    });
  });

  afterEach(() => {
    localStorage.removeItem(APP_SETTINGS_STORAGE_KEY);
  });

  it('writes each supported protocol to its own preference key', () => {
    useDiagnosticsStore.getState().setAutoTracerouteEnabled('meshtastic', true);
    expect(useDiagnosticsStore.getState().autoTracerouteEnabledMeshtastic).toBe(true);
    expect(useDiagnosticsStore.getState().autoTracerouteEnabledMeshcore).toBe(false);

    useDiagnosticsStore.getState().setAutoTracerouteEnabled('meshcore', true);
    expect(useDiagnosticsStore.getState().autoTracerouteEnabledMeshcore).toBe(true);
    expect(useDiagnosticsStore.getState().autoTracerouteEnabledMeshtastic).toBe(true);

    useDiagnosticsStore.getState().setAutoTracerouteEnabled('meshcore', false);
    expect(useDiagnosticsStore.getState().autoTracerouteEnabledMeshcore).toBe(false);
    expect(useDiagnosticsStore.getState().autoTracerouteEnabledMeshtastic).toBe(true);
  });

  it('ignores unsupported protocols instead of writing the Meshtastic preference', () => {
    useDiagnosticsStore
      .getState()
      .setAutoTracerouteEnabled('meshcom' as unknown as 'meshtastic', true);
    expect(useDiagnosticsStore.getState().autoTracerouteEnabledMeshtastic).toBe(false);
    expect(useDiagnosticsStore.getState().autoTracerouteEnabledMeshcore).toBe(false);
    expect(localStorage.getItem(APP_SETTINGS_STORAGE_KEY)).toBeNull();
  });
});

describe('diagnosticsStore snapshot entry validation', () => {
  const FOREIGN_KEY = 'mesh-client:foreignLoraDetectionsSnapshot';
  const CU_KEY = 'mesh-client:cuHistorySnapshot';

  afterEach(() => {
    localStorage.removeItem(FOREIGN_KEY);
    localStorage.removeItem(CU_KEY);
    vi.resetModules();
  });

  it('skips malformed foreign-LoRa and CU snapshot entry tuples on load', async () => {
    const now = Date.now();
    localStorage.setItem(
      FOREIGN_KEY,
      JSON.stringify({
        v: 1,
        savedAt: now,
        entries: [
          null,
          [0, null],
          [
            42,
            [
              null,
              [
                'meshtastic:2748',
                {
                  detectedAt: now,
                  count: 1,
                  packetClass: 'meshtastic',
                  proximity: 'nearby',
                  source: 'meshtastic-rf',
                },
              ],
            ],
          ],
        ],
      }),
    );
    localStorage.setItem(
      CU_KEY,
      JSON.stringify({
        v: 1,
        savedAt: now,
        entries: [null, [0, null], [7, [null, { t: now, cu: 25 }]]],
      }),
    );

    vi.resetModules();
    const reloaded = await import('./diagnosticsStore');

    expect(reloaded.useDiagnosticsStore.getState().foreignLoraDetections.get(42)?.size).toBe(1);
    expect(
      reloaded.useDiagnosticsStore.getState().foreignLoraDetections.get(42)?.has('meshtastic:2748'),
    ).toBe(true);
    expect(reloaded.useDiagnosticsStore.getState().cuHistory.get(7)).toEqual([{ t: now, cu: 25 }]);
  });
});
