import { create } from 'zustand';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { formatMeshtasticNodeId } from '@/shared/nodeNameUtils';

import { getAppSettingsRaw, mergeAppSetting, setAppSettingsRaw } from '../lib/appSettingsStorage';
import {
  DEFAULT_RF_DIAGNOSTIC_MAX_AGE_MS,
  DEFAULT_ROUTING_DIAGNOSTIC_MAX_AGE_MS,
  diagnosticRowsToRoutingMap,
  filterRetiredRfDiagnosticRows,
  FOREIGN_LORA_RF_CONDITIONS,
  pruneDiagnosticRowsByAge,
  replaceRfRowsForNode,
  replaceRfRowsForNodes,
  replaceRoutingRowsFromMap,
} from '../lib/diagnostics/diagnosticRows';
import { isReticulumDiagnosticRow } from '../lib/diagnostics/ReticulumDiagnosticEngine';
import {
  diagnoseConnectedNode,
  diagnoseRemoteRfSnapshot,
  hasLocalStatsData,
  resetCuSpikeCooldown,
} from '../lib/diagnostics/RFDiagnosticEngine';
import {
  analyzeNode,
  MESHCORE_NOISY_PORTS,
  type NoiseStats,
  NOISY_PORTNUMS,
} from '../lib/diagnostics/RoutingDiagnosticEngine';
import {
  classifyProximity,
  type PacketClass,
  RollingRateCounter,
} from '../lib/foreignLoraDetection';
import { homeNodeForDistanceChecks, type OurPositionReference } from '../lib/locationTrust';
import { parseStoredJson } from '../lib/parseStoredJson';
import type { ProtocolCapabilities } from '../lib/radio/BaseRadioProvider';
import {
  CU_HISTORY_MIN_INTERVAL_MS,
  HOP_HISTORY_MIN_INTERVAL_MS,
  LARGE_MESH_DIAGNOSTICS_REANALYSIS_DELAY_MS,
  LARGE_MESH_NODE_THRESHOLD,
  MAX_CU_HISTORY_NODES,
  MAX_CU_SAMPLES_PER_NODE,
  MAX_DIAGNOSTICS_TRACKED_NODES,
  MAX_FOREIGN_LORA_SENDERS_PER_NODE,
  MAX_HOP_HISTORY_NODES,
  MAX_HOP_HISTORY_POINTS_PER_NODE,
  MAX_MESHCORE_DIAGNOSTICS_NODES,
  MAX_NODE_REDUNDANCY_NODES,
  MAX_NOISE_RATE_SAMPLES_PER_PORT,
  MAX_NOISE_RATE_TRACKED_NODES,
  MAX_PACKET_CACHE_ENTRIES,
  MAX_PATHS_PER_CACHED_PACKET,
  MAX_RF_ROW_COOLDOWNS,
  setWithMaxSize,
  trimMapToMaxSize,
  trimMapToMaxSizeKeeping,
} from '../lib/sessionMemoryCaps';
import type {
  DiagnosticRow,
  HopHistoryPoint,
  MeshNode,
  NodeAnomaly,
  RfDiagnosticRow,
} from '../lib/types';
import { rfRowId } from '../lib/types';
import { analysisWorkersAvailable, defaultCanUseWorkers } from '../lib/workers/analysisWorkerPool';
import { runDiagnosticsAnalyzeBatch } from '../lib/workers/runDiagnosticsAnalyzeBatch';

const TWENTY_FOUR_HOURS = 24 * 60 * 60 * 1000;
const FIFTEEN_MIN = 15 * 60 * 1000;
const DIAGNOSTICS_REANALYSIS_CHUNK_SIZE = 500;

type RemoteNodeEntry = [number, MeshNode];

function runDiagnosticsInChunks<T>(
  items: T[],
  chunkSize: number,
  processItem: (item: T) => void,
  onComplete: () => void,
): void {
  if (items.length === 0) {
    onComplete();
    return;
  }
  let offset = 0;
  const step = () => {
    const end = Math.min(offset + chunkSize, items.length);
    for (let i = offset; i < end; i++) {
      const item = items[i];
      if (item === undefined) continue;
      processItem(item);
    }
    offset = end;
    if (offset < items.length) {
      setTimeout(step, 0);
    } else {
      onComplete();
    }
  };
  step();
}

/** `path_snrs` column is JSON array of numbers; tolerate legacy or corrupt DB values. */
function meshcoreTracePathSnrsFromDbJson(raw: string | null | undefined): number[] {
  if (raw == null || raw === '') return [];
  try {
    const p = JSON.parse(raw) as unknown;
    if (!Array.isArray(p)) {
      console.warn(
        'mcL1390 [diagnosticsStore] meshcoreTracePathSnrs: unexpected non-array JSON in DB',
      );
      return [];
    }
    return p.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
  } catch (e: unknown) {
    console.debug('[renderer/stores/diagnosticsStore] catch:', e);

    return [];
  }
}

export interface PacketPath {
  transport: 'rf' | 'mqtt';
  snr?: number;
  rssi?: number;
  timestamp: number;
}

export interface PacketRecord {
  packetId: number;
  fromNodeId: number;
  firstSeen: number;
  lastSeen: number;
  paths: PacketPath[];
}

export interface NodeRedundancy {
  maxPaths: number;
  score: number; // 0-100: min(round((maxPaths-1)/3 * 100), 100)
  recentPackets: PacketRecord[]; // last 20 packets
}

export const FOREIGN_LORA_WINDOW_MS = 90 * 60 * 1000; // 90 minutes

/** Meshtastic firmware log on the Meshtastic frequency, or MeshCore radio RX (event 136). */
export type ForeignLoraDetectionSource = 'meshtastic-rf' | 'meshcore-radio-rf';

export interface ForeignLoraDetection {
  detectedAt: number;
  rssi?: number;
  snr?: number;
  proximity: 'very-close' | 'nearby' | 'distant' | 'unknown';
  packetClass: PacketClass;
  count: number;
  lastSenderId?: number;
  longName?: string;
  /** RF overhear source; absent on legacy contact-sync rows (excluded from the panel). */
  source?: ForeignLoraDetectionSource;
  /** Packet fingerprint when sender id is unknown (GRP_TXT floods, etc.). */
  rfFingerprint?: string;
}

export function isRfForeignLoraHeard(d: ForeignLoraDetection): boolean {
  return d.source === 'meshtastic-rf' || d.source === 'meshcore-radio-rf';
}

/** MeshCore overhear rows shown in Diagnostics (local RF, not stale mesh/distant clutter). */
export function isLocallyDisplayableMeshcoreForeignLora(d: ForeignLoraDetection): boolean {
  if (!isRfForeignLoraHeard(d) || d.packetClass !== 'meshcore') return false;
  if (d.proximity !== 'very-close' && d.proximity !== 'nearby') return false;
  if (d.lastSenderId != null) return true;
  return Boolean(d.rfFingerprint);
}

export function isPersistableForeignLoraDetection(d: ForeignLoraDetection): boolean {
  if (!isRfForeignLoraHeard(d)) return false;
  if (d.packetClass === 'meshtastic' || d.packetClass === 'reticulum') return true;
  return isLocallyDisplayableMeshcoreForeignLora(d);
}

/** In-memory retention predicate — more permissive than persistence.
 * Allows nearby/very-close meshcore:unknown entries to survive until a senderId arrives. */
function isInMemoryRetainableForeignLora(d: ForeignLoraDetection): boolean {
  if (!isRfForeignLoraHeard(d)) return false;
  if (d.packetClass === 'meshtastic' || d.packetClass === 'reticulum') return true;
  if (d.packetClass !== 'meshcore') return false;
  return d.proximity === 'very-close' || d.proximity === 'nearby';
}

function pruneForeignLoraBySender(bySender: Map<string, ForeignLoraDetection>): void {
  for (const [key, det] of bySender) {
    if (!isInMemoryRetainableForeignLora(det)) bySender.delete(key);
  }
}

/** Key for per-sender detection: "meshtastic:<id>", "meshcore:<id>", "reticulum", or "unknown". */
export function foreignLoraSenderKey(
  packetClass: PacketClass,
  senderId?: number,
  rfFingerprint?: string,
): string {
  if (packetClass === 'meshtastic' && senderId != null) return `meshtastic:${senderId}`;
  if (packetClass === 'reticulum') return 'reticulum';
  if (packetClass === 'meshcore') {
    if (senderId != null) return `meshcore:${senderId}`;
    if (rfFingerprint) return `meshcore:fp:${rfFingerprint}`;
    return 'meshcore:unknown';
  }
  return 'unknown';
}

/** English proximity labels for RF foreign-LoRa cause fallbacks (UI prefers proximityKey → i18n). */
function resolveProximityLabels(proximity: string | null | undefined): {
  proxLabel: string;
  proximityKey: string;
} {
  const map: Record<string, { label: string; key: string }> = {
    'very-close': { label: 'Very close', key: 'veryClose' },
    nearby: { label: 'Nearby', key: 'nearby' },
    distant: { label: 'Distant', key: 'distant' },
  };
  const entry = proximity ? map[proximity] : undefined;
  return { proxLabel: entry?.label ?? '', proximityKey: entry?.key ?? '' };
}

/** Module-level rate counter for MeshCore-class packets (Meshtastic mode). */
const meshcoreRateCounter = new RollingRateCounter(60_000);

/** Last RF row update time per `nodeId:packetClass` key (5-min cooldown). */
const rfRowCooldowns = new Map<string, number>();

export type EnvMode = 'standard' | 'city' | 'canyon';

const ENV_PARAMS: Record<EnvMode, { mult: number; hops: number }> = {
  standard: { mult: 1.0, hops: 2 },
  city: { mult: 1.6, hops: 3 },
  canyon: { mult: 2.6, hops: 4 },
};

function getEnvParams(envMode: EnvMode): { distanceMultiplier: number; hopsThreshold: number } {
  const { mult, hops } = ENV_PARAMS[envMode];
  return { distanceMultiplier: mult, hopsThreshold: hops };
}

/** CU samples for spike detection (connected node); pruned to 24h in processNodeUpdate */
export interface CuSample {
  t: number;
  cu: number;
}

export interface LocalStatsBaseline {
  rxTotal: number;
  rxDupe: number;
  rxBad: number;
  capturedAt: number;
}

export function computeCuStats24h(samples: CuSample[]): {
  average: number;
  sampleCount: number;
  spanMs: number;
} | null {
  if (samples.length === 0) return null;
  const now = Date.now();
  const pruned = samples.filter(
    (s) => Number.isFinite(s.t) && Number.isFinite(s.cu) && s.t > now - TWENTY_FOUR_HOURS,
  );
  if (pruned.length === 0) return null;
  const sum = pruned.reduce((a, s) => a + s.cu, 0);
  const oldest = pruned.reduce((m, s) => Math.min(m, s.t), pruned[0].t);
  const newest = pruned.reduce((m, s) => Math.max(m, s.t), pruned[0].t);
  return {
    average: sum / pruned.length,
    sampleCount: pruned.length,
    spanMs: newest - oldest,
  };
}

function finiteCounter(v: number | undefined): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function hasConnectedRfStats(node: MeshNode): boolean {
  return (
    hasLocalStatsData(node) ||
    (typeof node.channel_utilization === 'number' && Number.isFinite(node.channel_utilization)) ||
    node.meshcore_local_stats != null
  );
}

/**
 * Compute baseline-adjusted LocalStats counters for the connected node without coercing
 * absent (`undefined`) counters to `0`, and reset baselines when counters roll over / reboot.
 */
function adjustConnectedNodeLocalStats(
  node: MeshNode,
  baselines: Map<number, LocalStatsBaseline>,
  now: number,
): {
  adjustedNode: MeshNode;
  nextBaseline?: LocalStatsBaseline;
} {
  if (!hasLocalStatsData(node)) {
    return { adjustedNode: node };
  }

  const rxTotal = finiteCounter(node.num_packets_rx);
  const rxDupe = finiteCounter(node.num_rx_dupe);
  const rxBad = finiteCounter(node.num_packets_rx_bad);

  let baselineValue = baselines.get(node.node_id);
  let nextBaseline: LocalStatsBaseline | undefined;

  if (!baselineValue) {
    baselineValue = {
      rxTotal: rxTotal ?? 0,
      rxDupe: rxDupe ?? 0,
      rxBad: rxBad ?? 0,
      capturedAt: now,
    };
    nextBaseline = baselineValue;
  } else {
    const rolledOver =
      (rxTotal !== undefined && rxTotal < baselineValue.rxTotal) ||
      (rxDupe !== undefined && rxDupe < baselineValue.rxDupe) ||
      (rxBad !== undefined && rxBad < baselineValue.rxBad);
    if (rolledOver) {
      baselineValue = {
        rxTotal: 0,
        rxDupe: 0,
        rxBad: 0,
        capturedAt: now,
      };
      nextBaseline = baselineValue;
    } else if (now - baselineValue.capturedAt > LOCAL_STATS_BASELINE_RESET_MS) {
      baselineValue = {
        rxTotal: rxTotal ?? 0,
        rxDupe: rxDupe ?? 0,
        rxBad: rxBad ?? 0,
        capturedAt: now,
      };
      nextBaseline = baselineValue;
    }
  }

  const adjustedNode: MeshNode = {
    ...node,
    num_packets_rx:
      rxTotal !== undefined ? Math.max(0, rxTotal - baselineValue.rxTotal) : undefined,
    num_rx_dupe: rxDupe !== undefined ? Math.max(0, rxDupe - baselineValue.rxDupe) : undefined,
    num_packets_rx_bad: rxBad !== undefined ? Math.max(0, rxBad - baselineValue.rxBad) : undefined,
  };
  return { adjustedNode, nextBaseline };
}

const DIAGNOSTIC_ROWS_STORAGE_KEY = 'mesh-client:diagnosticRowsSnapshot';
const FOREIGN_LORA_STORAGE_KEY = 'mesh-client:foreignLoraDetectionsSnapshot';
const CU_HISTORY_STORAGE_KEY = 'mesh-client:cuHistorySnapshot';

interface ForeignLoraSnapshot {
  v: 1;
  savedAt: number;
  entries: [number, [string, ForeignLoraDetection][]][];
}

function isValidForeignLoraDetection(o: unknown): o is ForeignLoraDetection {
  if (!o || typeof o !== 'object') return false;
  const d = o as ForeignLoraDetection;
  return (
    typeof d.detectedAt === 'number' &&
    typeof d.count === 'number' &&
    typeof d.packetClass === 'string' &&
    typeof d.proximity === 'string'
  );
}

function loadForeignLoraSnapshot(): Map<number, Map<string, ForeignLoraDetection>> {
  const raw = localStorage.getItem(FOREIGN_LORA_STORAGE_KEY);
  const parsed = parseStoredJson<ForeignLoraSnapshot>(
    raw,
    'diagnosticsStore loadForeignLoraSnapshot',
  );
  if (parsed?.v !== 1 || !Array.isArray(parsed.entries)) return new Map();
  const now = Date.now();
  const cutoff = now - FOREIGN_LORA_WINDOW_MS;
  const out = new Map<number, Map<string, ForeignLoraDetection>>();
  for (const entry of parsed.entries as unknown[]) {
    if (!Array.isArray(entry) || entry.length !== 2) continue;
    const [nodeId, pairs] = entry as [unknown, unknown];
    if (typeof nodeId !== 'number' || !Array.isArray(pairs)) continue;
    const bySender = new Map<string, ForeignLoraDetection>();
    for (const pair of pairs as unknown[]) {
      if (!Array.isArray(pair) || pair.length !== 2) continue;
      const [key, det] = pair as [unknown, unknown];
      if (typeof key !== 'string' || !isValidForeignLoraDetection(det)) continue;
      if (det.detectedAt < cutoff) continue;
      if (!isPersistableForeignLoraDetection(det)) continue;
      bySender.set(key, det);
    }
    pruneForeignLoraBySender(bySender);
    if (bySender.size > 0) out.set(nodeId, bySender);
  }
  return out;
}

let foreignLoraPersistTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePersistForeignLora(
  getMap: () => Map<number, Map<string, ForeignLoraDetection>>,
): void {
  if (foreignLoraPersistTimer) clearTimeout(foreignLoraPersistTimer);
  foreignLoraPersistTimer = setTimeout(() => {
    foreignLoraPersistTimer = null;
    const map = getMap();
    const now = Date.now();
    const cutoff = now - FOREIGN_LORA_WINDOW_MS;
    const entries: ForeignLoraSnapshot['entries'] = [];
    for (const [nodeId, bySender] of map) {
      const pairs: [string, ForeignLoraDetection][] = [];
      for (const [key, det] of bySender) {
        if (det.detectedAt >= cutoff && isPersistableForeignLoraDetection(det)) {
          pairs.push([key, det]);
        }
      }
      if (pairs.length > 0) entries.push([nodeId, pairs]);
    }
    try {
      if (entries.length === 0) {
        localStorage.removeItem(FOREIGN_LORA_STORAGE_KEY);
        return;
      }
      const payload: ForeignLoraSnapshot = { v: 1, savedAt: now, entries };
      localStorage.setItem(FOREIGN_LORA_STORAGE_KEY, JSON.stringify(payload));
    } catch (e) {
      console.warn(
        'mcL1391 [diagnosticsStore] persist foreignLora failed ' + errLikeToLogString(e),
      );
    }
  }, 500);
}

function clearPersistedForeignLoraSnapshot(): void {
  if (foreignLoraPersistTimer) {
    clearTimeout(foreignLoraPersistTimer);
    foreignLoraPersistTimer = null;
  }
  try {
    localStorage.removeItem(FOREIGN_LORA_STORAGE_KEY);
  } catch (e: unknown) {
    console.debug('[renderer/stores/diagnosticsStore] catch:', e);
  }
}

interface CuHistorySnapshot {
  v: 1;
  savedAt: number;
  entries: [number, CuSample[]][];
}

function isValidCuSample(o: unknown): o is CuSample {
  if (!o || typeof o !== 'object') return false;
  const s = o as CuSample;
  return (
    typeof s.t === 'number' &&
    Number.isFinite(s.t) &&
    typeof s.cu === 'number' &&
    Number.isFinite(s.cu)
  );
}

function loadCuHistoryPersistEnabled(): boolean {
  try {
    const raw = localStorage.getItem('mesh-client:cuHistoryPersistEnabled');
    if (raw === '0') return false;
    if (raw === '1') return true;
  } catch (e: unknown) {
    console.debug('[renderer/stores/diagnosticsStore] catch:', e);
  }
  return true;
}

function loadCuHistorySnapshot(): Map<number, CuSample[]> {
  if (!loadCuHistoryPersistEnabled()) return new Map();
  let raw: string | null;
  try {
    raw = localStorage.getItem(CU_HISTORY_STORAGE_KEY);
  } catch (e: unknown) {
    console.debug('[renderer/stores/diagnosticsStore] catch:', e);

    return new Map();
  }
  const parsed = parseStoredJson<CuHistorySnapshot>(raw, 'diagnosticsStore loadCuHistorySnapshot');
  if (parsed?.v !== 1 || !Array.isArray(parsed.entries)) return new Map();
  const now = Date.now();
  const cutoff = now - TWENTY_FOUR_HOURS;
  const out = new Map<number, CuSample[]>();
  for (const entry of parsed.entries as unknown[]) {
    if (!Array.isArray(entry) || entry.length !== 2) continue;
    const [nodeId, samples] = entry as [unknown, unknown];
    if (typeof nodeId !== 'number' || !Array.isArray(samples)) continue;
    const pruned = samples.filter(isValidCuSample).filter((s) => s.t > cutoff);
    if (pruned.length > 0) out.set(nodeId, pruned);
  }
  return out;
}

let cuHistoryPersistTimer: ReturnType<typeof setTimeout> | null = null;

const MAX_PERSISTED_CU_HISTORY_NODES = 500;
const MAX_PERSISTED_CU_SAMPLES_PER_NODE = 200;

function schedulePersistCuHistory(getMap: () => Map<number, CuSample[]>): void {
  if (!loadCuHistoryPersistEnabled()) return;
  if (cuHistoryPersistTimer) clearTimeout(cuHistoryPersistTimer);
  cuHistoryPersistTimer = setTimeout(() => {
    cuHistoryPersistTimer = null;
    const map = getMap();
    const now = Date.now();
    const cutoff = now - TWENTY_FOUR_HOURS;
    const entries: CuHistorySnapshot['entries'] = [];
    for (const [nodeId, samples] of map) {
      const pruned = samples.filter((s) => s.t > cutoff);
      if (pruned.length > 0) {
        entries.push([
          nodeId,
          pruned.length > MAX_PERSISTED_CU_SAMPLES_PER_NODE
            ? pruned.slice(-MAX_PERSISTED_CU_SAMPLES_PER_NODE)
            : pruned,
        ]);
      }
    }
    let boundedEntries = entries;
    if (entries.length > MAX_PERSISTED_CU_HISTORY_NODES) {
      // Keep the freshest nodes by latest sample timestamp (so long-lived self/active nodes stay).
      entries.sort((a, b) => (b[1].at(-1)?.t ?? 0) - (a[1].at(-1)?.t ?? 0));
      boundedEntries = entries.slice(0, MAX_PERSISTED_CU_HISTORY_NODES);
    }
    try {
      if (boundedEntries.length === 0) {
        localStorage.removeItem(CU_HISTORY_STORAGE_KEY);
        return;
      }
      const payload: CuHistorySnapshot = { v: 1, savedAt: now, entries: boundedEntries };
      localStorage.setItem(CU_HISTORY_STORAGE_KEY, JSON.stringify(payload));
    } catch (e) {
      console.warn('mcL1392 [diagnosticsStore] persist cuHistory failed ' + errLikeToLogString(e));
    }
  }, 500);
}

function clearPersistedCuHistorySnapshot(): void {
  if (cuHistoryPersistTimer) {
    clearTimeout(cuHistoryPersistTimer);
    cuHistoryPersistTimer = null;
  }
  try {
    localStorage.removeItem(CU_HISTORY_STORAGE_KEY);
  } catch (e: unknown) {
    console.debug('[renderer/stores/diagnosticsStore] catch:', e);
  }
}

const PERSIST_DEBOUNCE_MS = 2500;
const LOCAL_STATS_BASELINE_RESET_MS = 60 * 60 * 1000;

interface DiagnosticRowsSnapshot {
  v: 1;
  savedAt: number;
  rows: DiagnosticRow[];
}

function isValidDiagnosticRow(r: unknown): r is DiagnosticRow {
  if (r == null || typeof r !== 'object') return false;
  const o = r as Record<string, unknown>;
  if (o.kind === 'routing') {
    return (
      typeof o.id === 'string' &&
      typeof o.nodeId === 'number' &&
      typeof o.type === 'string' &&
      typeof o.severity === 'string' &&
      typeof o.description === 'string' &&
      typeof o.detectedAt === 'number'
    );
  }
  if (o.kind === 'rf') {
    return (
      typeof o.id === 'string' &&
      typeof o.nodeId === 'number' &&
      typeof o.condition === 'string' &&
      typeof o.cause === 'string' &&
      typeof o.severity === 'string' &&
      typeof o.detectedAt === 'number'
    );
  }
  return false;
}

/** Routing diagnostic max age from app settings (hours); default 24. */
function loadRoutingDiagnosticMaxAgeMs(): number {
  const raw = getAppSettingsRaw();
  const o = parseStoredJson<{ diagnosticRowsMaxAgeHours?: number }>(
    raw,
    'diagnosticsStore loadRoutingDiagnosticMaxAgeMs',
  );
  const h = o?.diagnosticRowsMaxAgeHours;
  if (typeof h === 'number' && Number.isFinite(h) && h >= 1 && h <= 168) {
    return Math.round(h * 60 * 60 * 1000);
  }
  return DEFAULT_ROUTING_DIAGNOSTIC_MAX_AGE_MS;
}

/** Current routing max-age setting in hours (1–168), for UI. */
function loadDiagnosticRowsMaxAgeHours(): number {
  const ms = loadRoutingDiagnosticMaxAgeMs();
  const h = Math.round(ms / (60 * 60 * 1000));
  if (h >= 1 && h <= 168) return h;
  return 24;
}

const DISTANCE_OFFSET_KM_MIN = 0;
const DISTANCE_OFFSET_KM_MAX = 50;

/** Absolute distance floor (km) added to hop-goblin / bad-route thresholds; default 0. */
function loadDistanceOffsetKm(): number {
  const raw = getAppSettingsRaw();
  const o = parseStoredJson<{ distanceOffsetKm?: number }>(
    raw,
    'diagnosticsStore loadDistanceOffsetKm',
  );
  const km = o?.distanceOffsetKm;
  if (typeof km === 'number' && Number.isFinite(km)) {
    return Math.min(DISTANCE_OFFSET_KM_MAX, Math.max(DISTANCE_OFFSET_KM_MIN, km));
  }
  return 0;
}

function loadDiagnosticRowsSnapshot(): { rows: DiagnosticRow[]; savedAt: number } | null {
  const raw = localStorage.getItem(DIAGNOSTIC_ROWS_STORAGE_KEY);
  const parsed = parseStoredJson<DiagnosticRowsSnapshot>(
    raw,
    'diagnosticsStore loadDiagnosticRowsSnapshot',
  );
  if (parsed?.v !== 1 || !Array.isArray(parsed.rows)) return null;
  let rows = parsed.rows.filter(isValidDiagnosticRow);
  const droppedCount = parsed.rows.length - rows.length;
  if (droppedCount > 0) {
    console.warn(
      `mcL1393 [diagnosticsStore] dropped ${droppedCount} invalid diagnostic rows on load`,
    );
  }
  rows = filterRetiredRfDiagnosticRows(rows);
  if (rows.length === 0 && parsed.rows.length > 0) return null;
  const now = Date.now();
  rows = pruneDiagnosticRowsByAge(
    rows,
    now,
    loadRoutingDiagnosticMaxAgeMs(),
    DEFAULT_RF_DIAGNOSTIC_MAX_AGE_MS,
  );
  if (rows.length === 0) return null;
  return { rows, savedAt: parsed.savedAt };
}

let persistTimer: ReturnType<typeof setTimeout> | null = null;
function clearPersistedDiagnosticRowsSnapshot(): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  try {
    localStorage.removeItem(DIAGNOSTIC_ROWS_STORAGE_KEY);
  } catch (e: unknown) {
    console.debug('[renderer/stores/diagnosticsStore] catch:', e);
  }
}

function schedulePersistDiagnosticRows(getRows: () => DiagnosticRow[]): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    let rows = getRows();
    const now = Date.now();
    rows = pruneDiagnosticRowsByAge(
      rows,
      now,
      loadRoutingDiagnosticMaxAgeMs(),
      DEFAULT_RF_DIAGNOSTIC_MAX_AGE_MS,
    );
    try {
      if (rows.length === 0) {
        localStorage.removeItem(DIAGNOSTIC_ROWS_STORAGE_KEY);
        return;
      }
      const payload: DiagnosticRowsSnapshot = {
        v: 1,
        savedAt: now,
        rows,
      };
      localStorage.setItem(DIAGNOSTIC_ROWS_STORAGE_KEY, JSON.stringify(payload));
    } catch (e) {
      console.warn(
        'mcL1394 [diagnosticsStore] persist diagnosticRows failed ' + errLikeToLogString(e),
      );
    }
  }, PERSIST_DEBOUNCE_MS);
}

export interface NoiseRateSamples {
  timestamps: number[];
  /** True when the per-port cap dropped older in-window timestamps (count is a lower bound). */
  saturated: boolean;
}

export interface DiagnosticsState {
  /** Routing + RF findings as table rows (replaces anomalies map). */
  diagnosticRows: DiagnosticRow[];
  /** When non-null, rows were restored from disk (savedAt from snapshot) — clear on first live update. */
  diagnosticRowsRestoredAt: number | null;
  hopHistory: Map<number, HopHistoryPoint[]>;
  /** Per-node channel_utilization samples (24h rolling) for CU spike detection */
  cuHistory: Map<number, CuSample[]>;
  /** Baseline connected-node LocalStats counters so clearDiagnostics starts fresh ratios. */
  localStatsBaselines: Map<number, LocalStatsBaseline>;
  packetStats: Map<number, { total: number; duplicates: number }>;
  /** Rolling window of timestamps per node per noisy portnum (1h window). Outer key: nodeId, inner key: portnum. */
  noiseRateStats: Map<number, Map<number, NoiseRateSamples>>;
  packetCache: Map<number, PacketRecord>;
  nodeRedundancy: Map<number, NodeRedundancy>;
  congestionHalosEnabled: boolean;
  anomalyHalosEnabled: boolean;
  /** Persisted per protocol: survives Diagnostics tab unmount (panel is not kept mounted when hidden). */
  autoTracerouteEnabledMeshtastic: boolean;
  autoTracerouteEnabledMeshcore: boolean;
  ignoreMqttEnabled: boolean;
  mqttIgnoredNodes: Set<number>;
  ourPositionReference: OurPositionReference | null;
  envMode: EnvMode;
  /** Meshtastic listener nodeId -> senderKey -> detection (90-min window, persisted). */
  foreignLoraDetections: Map<number, Map<string, ForeignLoraDetection>>;
  /** MeshCore hop history from database (single record per node, upsert on newer timestamp). */
  meshcoreHopHistory: Map<
    number,
    { timestamp: number; hops: number | null; snr: number | null; rssi: number | null }
  >;
  /** Detections for a node in the last 90 minutes, sorted by detectedAt desc. */
  getForeignLoraDetectionsList(nodeId: number): ForeignLoraDetection[];
  /** MeshCore transmitters heard by the Meshtastic radio (per-sender, last 90 min). */
  getMeshcoreHeardByMeshtasticList(nodeId: number): ForeignLoraDetection[];
  /** MeshCore trace history from database (up to 5 records per node). */
  meshcoreTraceHistory: Map<
    number,
    {
      id: number;
      timestamp: number;
      pathLen: number | null;
      pathSnrs: number[];
      lastSnr: number | null;
      tag: number | null;
    }[]
  >;
  /** Rolling timestamps of PathUpdated (0x81) events per contact (10-min window). MeshCore only. */
  pathUpdatedTimestamps: Map<number, number[]>;
  processNodeUpdate(
    node: MeshNode,
    homeNode: MeshNode | null,
    myNodeNum?: number,
    capabilities?: ProtocolCapabilities,
  ): void;
  recordDuplicate(fromNodeId: number): void;
  /** Record a MeshCore PathUpdated (0x81) event; used for path-instability detection. */
  recordPathUpdated(nodeId: number): void;
  recordForeignLora(
    nodeId: number,
    packetClass: PacketClass,
    rssi?: number,
    snr?: number,
    senderId?: number,
    getNodes?: () => Map<number, MeshNode>,
    source?: ForeignLoraDetectionSource,
    rfFingerprint?: string,
    displayName?: string,
  ): void;
  recordPacketPath(packetId: number, fromNodeId: number, path: PacketPath): void;
  recordNoisePort(fromNodeId: number, portnum: number): void;
  runReanalysis(
    getNodes: () => Map<number, MeshNode>,
    myNodeNum: number,
    capabilities?: ProtocolCapabilities,
  ): void;
  setCongestionHalosEnabled(enabled: boolean): void;
  setAnomalyHalosEnabled(enabled: boolean): void;
  setAutoTracerouteEnabled(protocol: 'meshtastic' | 'meshcore', enabled: boolean): void;
  setIgnoreMqttEnabled(enabled: boolean): void;
  setNodeMqttIgnored(nodeId: number, ignored: boolean): void;
  /** Reference position for distance checks; untrusted references skip those checks. */
  setOurPositionReference(reference: OurPositionReference | null): void;
  setEnvMode(mode: EnvMode): void;
  /** Hours (1–168) routing diagnostic rows are kept before pruning; RF rows use fixed 1h. */
  diagnosticRowsMaxAgeHours: number;
  /** Persist max age (hours) for routing diagnostic rows; 1–168; RF stays 1h. */
  setDiagnosticRowsMaxAgeHours(hours: number): void;
  /**
   * Absolute km floor added to distance-based routing thresholds (hop goblin / bad route).
   * Persisted 0–50; complements envMode distanceMultiplier.
   */
  distanceOffsetKm: number;
  setDistanceOffsetKm(km: number): void;
  clearDiagnostics(options?: { preserveForeignLora?: boolean; preserveReticulum?: boolean }): void;
  /** Clear persisted snapshot only (rows unchanged until next analysis). */
  clearDiagnosticRowsSnapshot(): void;
  /** Load MeshCore hop/trace history from database for a node */
  loadMeshcorePathHistory(nodeId: number): void;
  /** Save MeshCore hop count to database (MeshCore only) */
  saveMeshcoreHopHistory(
    nodeId: number,
    timestamp: number,
    hops: number | null,
    snr: number | null,
    rssi: number | null,
  ): Promise<void>;
  /** Save MeshCore trace result to database (MeshCore only) */
  saveMeshcoreTraceHistory(
    nodeId: number,
    pathLen: number | null,
    pathSnrs: number[],
    lastSnr: number | null,
    tag: number,
  ): Promise<void>;
  /** Prune MeshCore path history when node goes offline */
  pruneMeshcorePathHistory(nodeId: number): Promise<void>;
  getCuStats24h(nodeId: number): ReturnType<typeof computeCuStats24h>;
  /** Move foreign LoRa detection and RF rows from nodeId 0 to real self node (call when self ID first known). */
  migrateForeignLoraFromZero(toNodeId: number): void;
}

/** Debounce timers live outside the store factory to avoid cross-cancellation between incremental and full reanalysis. */
const diagnosticsDebounce = {
  incrementalAnalysisTimer: null as ReturnType<typeof setTimeout> | null,
  fullReanalysisTimer: null as ReturnType<typeof setTimeout> | null,
  pendingAnalyses: new Map<
    number,
    {
      node: MeshNode;
      homeNode: MeshNode | null;
      myNodeNum?: number;
      capabilities?: ProtocolCapabilities;
    }
  >(),
};
let diagnosticsReanalysisGeneration = 0;

function capDiagnosticsNodeMaps<
  T extends {
    hopHistory: Map<number, HopHistoryPoint[]>;
    cuHistory: Map<number, CuSample[]>;
    packetStats: Map<number, { total: number; duplicates: number }>;
    pathUpdatedTimestamps: Map<number, number[]>;
    noiseRateStats: Map<number, Map<number, NoiseRateSamples>>;
  },
>(maps: T, keepNodeIds: Iterable<number>): T {
  return {
    ...maps,
    hopHistory: trimMapToMaxSizeKeeping(maps.hopHistory, MAX_HOP_HISTORY_NODES, keepNodeIds),
    cuHistory: trimMapToMaxSizeKeeping(maps.cuHistory, MAX_CU_HISTORY_NODES, keepNodeIds),
    packetStats: trimMapToMaxSizeKeeping(
      maps.packetStats,
      MAX_DIAGNOSTICS_TRACKED_NODES,
      keepNodeIds,
    ),
    pathUpdatedTimestamps: trimMapToMaxSizeKeeping(
      maps.pathUpdatedTimestamps,
      MAX_MESHCORE_DIAGNOSTICS_NODES,
      keepNodeIds,
    ),
    noiseRateStats: trimMapToMaxSizeKeeping(
      maps.noiseRateStats,
      MAX_NOISE_RATE_TRACKED_NODES,
      keepNodeIds,
    ),
  };
}

/**
 * Drop expired timestamps / empty port maps / empty senders from noiseRateStats.
 * Exported for unit tests.
 */
export function pruneNoiseRateStatsMap(
  noiseRateStats: Map<number, Map<number, NoiseRateSamples>>,
  cutoff: number,
): Map<number, Map<number, NoiseRateSamples>> {
  const next = new Map<number, Map<number, NoiseRateSamples>>();
  for (const [nodeId, byPortnum] of noiseRateStats) {
    const prunedPorts = new Map<number, NoiseRateSamples>();
    for (const [portnum, samples] of byPortnum) {
      const inWindow = samples.timestamps.filter((t) => t >= cutoff);
      const overflowed = inWindow.length > MAX_NOISE_RATE_SAMPLES_PER_PORT;
      const timestamps = overflowed ? inWindow.slice(-MAX_NOISE_RATE_SAMPLES_PER_PORT) : inWindow;
      const saturated =
        overflowed || (samples.saturated && timestamps.length >= MAX_NOISE_RATE_SAMPLES_PER_PORT);
      if (timestamps.length > 0) prunedPorts.set(portnum, { timestamps, saturated });
    }
    if (prunedPorts.size > 0) next.set(nodeId, prunedPorts);
  }
  return next;
}

/** Test-only: clear debounce state to prevent timer leakage across vitest cases. */
export function resetDiagnosticsDebounceStateForTests(): void {
  if (diagnosticsDebounce.incrementalAnalysisTimer) {
    clearTimeout(diagnosticsDebounce.incrementalAnalysisTimer);
  }
  if (diagnosticsDebounce.fullReanalysisTimer) {
    clearTimeout(diagnosticsDebounce.fullReanalysisTimer);
  }
  diagnosticsDebounce.incrementalAnalysisTimer = null;
  diagnosticsDebounce.fullReanalysisTimer = null;
  diagnosticsDebounce.pendingAnalyses.clear();
}

const NOISE_WINDOW_MS = 60 * 60 * 1000; // 1 hour rolling window
/** Full-map expiry sweep every N accepted noisy packets (not on every write). */
export const NOISE_RATE_STATS_GLOBAL_PRUNE_EVERY = 64;
let noiseRateStatsWritesSinceGlobalPrune = 0;

export function getNoiseStatsForNode(
  noiseRateStats: Map<number, Map<number, NoiseRateSamples>>,
  nodeId: number,
): NoiseStats | null {
  const byPortnum = noiseRateStats.get(nodeId);
  if (!byPortnum || byPortnum.size === 0) return null;
  const cutoff = Date.now() - NOISE_WINDOW_MS;
  const counts: Record<number, number> = {};
  const saturatedPorts: number[] = [];
  for (const [portnum, samples] of byPortnum) {
    const inWindow = samples.timestamps.filter((t) => t >= cutoff).length;
    if (inWindow > 0) {
      counts[portnum] = inWindow;
      if (samples.saturated && inWindow >= MAX_NOISE_RATE_SAMPLES_PER_PORT) {
        saturatedPorts.push(portnum);
      }
    }
  }
  if (Object.keys(counts).length === 0) return null;
  return {
    nodeId,
    counts,
    windowMs: NOISE_WINDOW_MS,
    ...(saturatedPorts.length > 0 ? { saturatedPorts } : {}),
  };
}

function loadPersistedBool(key: string): boolean {
  const raw = getAppSettingsRaw();
  const o = parseStoredJson<Record<string, unknown>>(raw, 'diagnosticsStore loadPersistedBool');
  if (!o) return false;
  return (o[key] ?? false) as boolean;
}

function loadEnvMode(): EnvMode {
  const raw = getAppSettingsRaw();
  const o = parseStoredJson<{ envMode?: string }>(raw, 'diagnosticsStore loadEnvMode');
  const val = o?.envMode;
  if (val === 'city' || val === 'canyon') return val;
  return 'standard';
}

/**
 * One-time: split legacy `autoTracerouteEnabled` into per-protocol keys so MeshCore and Meshtastic toggles don't share state.
 */
function migrateLegacyAutoTracerouteKeysOnce(): void {
  try {
    const raw = getAppSettingsRaw();
    const o = parseStoredJson<Record<string, unknown>>(
      raw,
      'diagnosticsStore migrateLegacyAutoTracerouteKeysOnce',
    );
    if (!o || typeof o.autoTracerouteEnabled !== 'boolean') return;
    if (
      typeof o.autoTracerouteEnabledMeshtastic === 'boolean' ||
      typeof o.autoTracerouteEnabledMeshcore === 'boolean'
    ) {
      return;
    }
    const v = o.autoTracerouteEnabled;
    const next: Record<string, unknown> = { ...o };
    delete next.autoTracerouteEnabled;
    next.autoTracerouteEnabledMeshtastic = v;
    next.autoTracerouteEnabledMeshcore = v;
    setAppSettingsRaw(JSON.stringify(next));
  } catch (e) {
    console.warn(
      'mcL1395 [diagnosticsStore] migrateLegacyAutoTracerouteKeysOnce failed ' +
        errLikeToLogString(e),
    );
  }
}

function loadMqttIgnoredNodes(): Set<number> {
  const raw = localStorage.getItem('mesh-client:mqttIgnoredNodes');
  const arr = parseStoredJson<unknown>(raw, 'diagnosticsStore loadMqttIgnoredNodes');
  if (Array.isArray(arr) && arr.every((n) => typeof n === 'number')) {
    return new Set<number>(arr);
  }
  return new Set();
}

function saveMqttIgnoredNodes(nodes: Set<number>): void {
  try {
    console.debug('[diagnosticsStore] saveMqttIgnoredNodes');
    localStorage.setItem('mesh-client:mqttIgnoredNodes', JSON.stringify([...nodes]));
  } catch (e) {
    console.warn('mcL1396 [diagnosticsStore] saveMqttIgnoredNodes failed ' + errLikeToLogString(e));
  }
}

migrateLegacyAutoTracerouteKeysOnce();
const initialSnapshot = loadDiagnosticRowsSnapshot();
const initialForeignLora = loadForeignLoraSnapshot();
const initialCuHistory = loadCuHistorySnapshot();

export const useDiagnosticsStore = create<DiagnosticsState>((set, get) => ({
  diagnosticRows: initialSnapshot?.rows ?? [],
  diagnosticRowsRestoredAt: initialSnapshot ? initialSnapshot.savedAt : null,
  hopHistory: new Map(),
  cuHistory: initialCuHistory,
  packetStats: new Map(),
  noiseRateStats: new Map(),
  packetCache: new Map(),
  nodeRedundancy: new Map(),
  congestionHalosEnabled: loadPersistedBool('congestionHalosEnabled'),
  anomalyHalosEnabled: loadPersistedBool('anomalyHalosEnabled'),
  autoTracerouteEnabledMeshtastic: loadPersistedBool('autoTracerouteEnabledMeshtastic'),
  autoTracerouteEnabledMeshcore: loadPersistedBool('autoTracerouteEnabledMeshcore'),
  ignoreMqttEnabled: loadPersistedBool('ignoreMqttEnabled'),
  mqttIgnoredNodes: loadMqttIgnoredNodes(),
  ourPositionReference: null,
  envMode: loadEnvMode(),
  diagnosticRowsMaxAgeHours: loadDiagnosticRowsMaxAgeHours(),
  distanceOffsetKm: loadDistanceOffsetKm(),
  foreignLoraDetections: initialForeignLora,
  meshcoreHopHistory: new Map(),
  meshcoreTraceHistory: new Map(),
  localStatsBaselines: new Map(),
  pathUpdatedTimestamps: new Map(),

  getForeignLoraDetectionsList(nodeId: number) {
    const bySender = get().foreignLoraDetections.get(nodeId);
    if (!bySender) return [];
    const cutoff = Date.now() - FOREIGN_LORA_WINDOW_MS;
    const list = [...bySender.values()].filter((d) => d.detectedAt >= cutoff);
    list.sort((a, b) => b.detectedAt - a.detectedAt);
    return list;
  },

  getMeshcoreHeardByMeshtasticList(nodeId: number) {
    const bySender = get().foreignLoraDetections.get(nodeId);
    if (!bySender) return [];
    const cutoff = Date.now() - FOREIGN_LORA_WINDOW_MS;
    const list = [...bySender.values()].filter(
      (d) => d.packetClass === 'meshcore' && isRfForeignLoraHeard(d) && d.detectedAt >= cutoff,
    );
    list.sort((a, b) => b.detectedAt - a.detectedAt);
    return list;
  },

  loadMeshcorePathHistory(nodeId: number) {
    const dbApi = window.electronAPI?.db;
    if (!dbApi) return;
    dbApi
      .getMeshcoreHopHistory(nodeId)
      .then((hopRow) => {
        if (hopRow) {
          set((state) => {
            const newMap = new Map(state.meshcoreHopHistory);
            newMap.set(nodeId, {
              timestamp: hopRow.timestamp,
              hops: hopRow.hops,
              snr: hopRow.snr,
              rssi: hopRow.rssi,
            });
            return {
              meshcoreHopHistory: trimMapToMaxSizeKeeping(newMap, MAX_MESHCORE_DIAGNOSTICS_NODES, [
                nodeId,
              ]),
            };
          });
        }
      })
      .catch((e: unknown) => {
        console.warn(
          'mcL1397 [diagnosticsStore] loadMeshcoreHopHistory failed ' + errLikeToLogString(e),
        );
      });
    dbApi
      .getMeshcoreTraceHistory(nodeId)
      .then((traceRows) => {
        if (traceRows && traceRows.length > 0) {
          const parsed = traceRows.map((traceRow) => ({
            id: traceRow.id,
            timestamp: traceRow.timestamp,
            pathLen: traceRow.path_len,
            pathSnrs: meshcoreTracePathSnrsFromDbJson(traceRow.path_snrs),
            lastSnr: traceRow.last_snr,
            tag: traceRow.tag,
          }));
          set((state) => {
            const newMap = new Map(state.meshcoreTraceHistory);
            newMap.set(nodeId, parsed);
            return {
              meshcoreTraceHistory: trimMapToMaxSizeKeeping(
                newMap,
                MAX_MESHCORE_DIAGNOSTICS_NODES,
                [nodeId],
              ),
            };
          });
        }
      })
      .catch((e: unknown) => {
        console.warn(
          'mcL1398 [diagnosticsStore] loadMeshcoreTraceHistory failed ' + errLikeToLogString(e),
        );
      });
  },

  async saveMeshcoreHopHistory(
    nodeId: number,
    timestamp: number,
    hops: number | null,
    snr: number | null,
    rssi: number | null,
  ) {
    const dbApi = window.electronAPI?.db as {
      saveMeshcoreHopHistory?: (
        nodeId: number,
        timestamp: number,
        hops: number | null,
        snr: number | null,
        rssi: number | null,
      ) => Promise<boolean>;
    } | null;
    if (!dbApi) return;
    try {
      await dbApi.saveMeshcoreHopHistory?.(nodeId, timestamp, hops, snr, rssi);
      set((state) => {
        const newMap = new Map(state.meshcoreHopHistory);
        newMap.set(nodeId, { timestamp, hops, snr, rssi });
        return {
          meshcoreHopHistory: trimMapToMaxSizeKeeping(newMap, MAX_MESHCORE_DIAGNOSTICS_NODES, [
            nodeId,
          ]),
        };
      });
    } catch (e) {
      console.warn(
        'mcL1399 [diagnosticsStore] saveMeshcoreHopHistory failed ' + errLikeToLogString(e),
      );
    }
  },

  async saveMeshcoreTraceHistory(
    nodeId: number,
    pathLen: number | null,
    pathSnrs: number[],
    lastSnr: number | null,
    tag: number,
  ) {
    const dbApi = window.electronAPI?.db as {
      saveMeshcoreTraceHistory?: (
        nodeId: number,
        timestamp: number,
        pathLen: number | null,
        pathSnrs: number[],
        lastSnr: number | null,
        tag: number,
      ) => Promise<boolean>;
    } | null;
    if (!dbApi) {
      return;
    }
    const timestamp = Date.now();
    try {
      await dbApi.saveMeshcoreTraceHistory?.(nodeId, timestamp, pathLen, pathSnrs, lastSnr, tag);
      const newEntry = { id: 0, timestamp, pathLen, pathSnrs, lastSnr, tag };
      set((state) => {
        const newMap = new Map(state.meshcoreTraceHistory);
        const existing = newMap.get(nodeId) ?? [];
        const updated = [newEntry, ...existing].slice(0, 5);
        newMap.set(nodeId, updated);
        return {
          meshcoreTraceHistory: trimMapToMaxSizeKeeping(newMap, MAX_MESHCORE_DIAGNOSTICS_NODES, [
            nodeId,
          ]),
        };
      });
    } catch (e) {
      console.warn(
        'mcL1400 [diagnosticsStore] saveMeshcoreTraceHistory failed ' + errLikeToLogString(e),
      );
    }
  },

  async pruneMeshcorePathHistory(nodeId: number) {
    const dbApi = window.electronAPI?.db as {
      pruneMeshcorePathHistory?: (nodeId: number) => Promise<boolean>;
    } | null;
    if (!dbApi) return;
    try {
      await dbApi.pruneMeshcorePathHistory?.(nodeId);
      set((state) => {
        const newHopMap = new Map(state.meshcoreHopHistory);
        newHopMap.delete(nodeId);
        const newTraceMap = new Map(state.meshcoreTraceHistory);
        newTraceMap.delete(nodeId);
        return { meshcoreHopHistory: newHopMap, meshcoreTraceHistory: newTraceMap };
      });
    } catch (e) {
      console.warn(
        'mcL1401 [diagnosticsStore] pruneMeshcorePathHistory failed ' + errLikeToLogString(e),
      );
    }
  },

  processNodeUpdate(
    node: MeshNode,
    homeNode: MeshNode | null,
    myNodeNum?: number,
    capabilities?: ProtocolCapabilities,
  ) {
    const now = Date.now();
    let cuHistoryChanged = false;
    set((state) => {
      // Record hop history (keep last 24h)
      const existing = state.hopHistory.get(node.node_id) ?? [];
      const pruned = existing.filter((p) => p.t > now - TWENTY_FOUR_HOURS);
      if (node.hops_away !== undefined) {
        const last = pruned.at(-1);
        // Unchanged hop count seen moments ago adds no information; skip to bound growth.
        const redundant = last?.h === node.hops_away && now - last.t < HOP_HISTORY_MIN_INTERVAL_MS;
        if (!redundant) pruned.push({ t: now, h: node.hops_away });
      }
      if (pruned.length > MAX_HOP_HISTORY_POINTS_PER_NODE) {
        pruned.splice(0, pruned.length - MAX_HOP_HISTORY_POINTS_PER_NODE);
      }
      const newHopHistory = new Map(state.hopHistory);
      newHopHistory.set(node.node_id, pruned);

      // CU history for spike detection (24h rolling); skip unchanged values within min interval
      // because callers pass merged MeshNode snapshots on non-telemetry packets too.
      let newCuHistory = state.cuHistory;
      const finiteCu =
        typeof node.channel_utilization === 'number' && Number.isFinite(node.channel_utilization)
          ? node.channel_utilization
          : null;
      if (finiteCu !== null) {
        const cuExisting = state.cuHistory.get(node.node_id) ?? [];
        const lastCu = cuExisting.at(-1);
        const redundantCu = lastCu?.cu === finiteCu && now - lastCu.t < CU_HISTORY_MIN_INTERVAL_MS;
        if (!redundantCu) {
          const cuPruned = cuExisting.filter((s) => s.t > now - TWENTY_FOUR_HOURS);
          cuPruned.push({ t: now, cu: finiteCu });
          if (cuPruned.length > MAX_CU_SAMPLES_PER_NODE) {
            cuPruned.splice(0, cuPruned.length - MAX_CU_SAMPLES_PER_NODE);
          }
          newCuHistory = new Map(state.cuHistory);
          newCuHistory.set(node.node_id, cuPruned);
          cuHistoryChanged = true;
        }
      }

      // Increment total packet count
      const stats = state.packetStats.get(node.node_id) ?? { total: 0, duplicates: 0 };
      const newPacketStats = new Map(state.packetStats);
      newPacketStats.set(node.node_id, { ...stats, total: stats.total + 1 });

      return capDiagnosticsNodeMaps(
        {
          hopHistory: newHopHistory,
          cuHistory: newCuHistory,
          packetStats: newPacketStats,
          pathUpdatedTimestamps: state.pathUpdatedTimestamps,
          noiseRateStats: state.noiseRateStats,
        },
        [node.node_id],
      );
    });
    if (cuHistoryChanged) {
      schedulePersistCuHistory(() => get().cuHistory);
    }

    // Buffer this node for debounced analysis (keep per-entry myNodeNum/capabilities so later
    // remote updates cannot clobber a queued connected-node update). Bound map size under
    // continuous traffic so debounce resets cannot grow pendingAnalyses without limit.
    if (
      !diagnosticsDebounce.pendingAnalyses.has(node.node_id) &&
      diagnosticsDebounce.pendingAnalyses.size >= MAX_HOP_HISTORY_NODES
    ) {
      const oldest = diagnosticsDebounce.pendingAnalyses.keys().next();
      if (!oldest.done) diagnosticsDebounce.pendingAnalyses.delete(oldest.value);
    }
    diagnosticsDebounce.pendingAnalyses.set(node.node_id, {
      node,
      homeNode,
      myNodeNum,
      capabilities,
    });

    if (diagnosticsDebounce.incrementalAnalysisTimer)
      clearTimeout(diagnosticsDebounce.incrementalAnalysisTimer);
    diagnosticsDebounce.incrementalAnalysisTimer = setTimeout(() => {
      diagnosticsDebounce.incrementalAnalysisTimer = null;
      const now = Date.now();
      set((s) => {
        const newAnomalies = new Map<number, NodeAnomaly>();
        for (const [id, a] of diagnosticRowsToRoutingMap(s.diagnosticRows)) {
          newAnomalies.set(id, a);
        }
        const { distanceMultiplier, hopsThreshold } = getEnvParams(s.envMode);
        for (const [
          nodeId,
          { node: n, homeNode: pendingHome, capabilities: entryCapabilities },
        ] of diagnosticsDebounce.pendingAnalyses) {
          const hn = homeNodeForDistanceChecks(pendingHome, s.ourPositionReference);
          const history = s.hopHistory.get(nodeId) ?? [];
          const stats = s.packetStats.get(nodeId);
          const ignoreMqtt = s.ignoreMqttEnabled || s.mqttIgnoredNodes.has(nodeId);
          const noiseData = getNoiseStatsForNode(s.noiseRateStats, nodeId);
          const traceHistory = s.meshcoreTraceHistory.get(nodeId);
          const tracePathSnrs = traceHistory?.[0]?.pathSnrs;
          const pathUpdatedTs = s.pathUpdatedTimestamps.get(nodeId);
          const anomaly = analyzeNode(
            n,
            stats,
            hn,
            history,
            ignoreMqtt,
            distanceMultiplier,
            s.distanceOffsetKm,
            hopsThreshold,
            entryCapabilities,
            noiseData,
            tracePathSnrs,
            pathUpdatedTs,
          );
          if (anomaly) newAnomalies.set(nodeId, anomaly);
          else newAnomalies.delete(nodeId);
        }
        let diagnosticRows = replaceRoutingRowsFromMap(s.diagnosticRows, newAnomalies);
        let localStatsBaselines = s.localStatsBaselines;
        for (const [
          nodeId,
          { node: pendingNode, myNodeNum: entryMyNodeNum, capabilities: entryCapabilities },
        ] of diagnosticsDebounce.pendingAnalyses) {
          if (entryMyNodeNum == null || nodeId !== entryMyNodeNum) continue;
          if (!hasConnectedRfStats(pendingNode)) continue;
          const { adjustedNode, nextBaseline } = adjustConnectedNodeLocalStats(
            pendingNode,
            localStatsBaselines,
            now,
          );
          if (nextBaseline) {
            localStatsBaselines = new Map(localStatsBaselines);
            localStatsBaselines.set(entryMyNodeNum, nextBaseline);
          }
          const cuStats24h = computeCuStats24h(s.cuHistory.get(entryMyNodeNum) ?? []);
          const findings = diagnoseConnectedNode(adjustedNode, {
            cuStats24h: cuStats24h ?? undefined,
            capabilities: entryCapabilities,
          });
          if (findings.length > 0) {
            diagnosticRows = replaceRfRowsForNode(diagnosticRows, entryMyNodeNum, findings);
          } else {
            diagnosticRows = diagnosticRows.filter(
              (r) =>
                r.kind !== 'rf' ||
                r.nodeId !== entryMyNodeNum ||
                FOREIGN_LORA_RF_CONDITIONS.has(r.condition) ||
                isReticulumDiagnosticRow(r),
            );
          }
        }
        diagnosticRows = pruneDiagnosticRowsByAge(
          diagnosticRows,
          now,
          loadRoutingDiagnosticMaxAgeMs(),
          DEFAULT_RF_DIAGNOSTIC_MAX_AGE_MS,
        );
        diagnosticsDebounce.pendingAnalyses.clear();
        schedulePersistDiagnosticRows(() => get().diagnosticRows);
        return { diagnosticRows, diagnosticRowsRestoredAt: null, localStatsBaselines };
      });
    }, 2000);
  },

  recordDuplicate(fromNodeId: number) {
    set((state) => {
      const stats = state.packetStats.get(fromNodeId) ?? { total: 0, duplicates: 0 };
      const newPacketStats = new Map(state.packetStats);
      newPacketStats.set(fromNodeId, { ...stats, duplicates: stats.duplicates + 1 });
      return {
        packetStats: trimMapToMaxSizeKeeping(newPacketStats, MAX_DIAGNOSTICS_TRACKED_NODES, [
          fromNodeId,
        ]),
      };
    });
  },

  recordPathUpdated(nodeId: number) {
    const now = Date.now();
    const cutoff = now - 10 * 60 * 1000;
    set((state) => {
      const existing = state.pathUpdatedTimestamps.get(nodeId) ?? [];
      const pruned = existing.filter((t) => t >= cutoff);
      pruned.push(now);
      const next = new Map(state.pathUpdatedTimestamps);
      next.set(nodeId, pruned);
      return {
        pathUpdatedTimestamps: trimMapToMaxSizeKeeping(next, MAX_MESHCORE_DIAGNOSTICS_NODES, [
          nodeId,
        ]),
      };
    });
  },

  recordNoisePort(fromNodeId: number, portnum: number) {
    const noisyPortnumValues: readonly number[] = Object.values(NOISY_PORTNUMS);
    const isMeshCorePort = (Object.values(MESHCORE_NOISY_PORTS) as readonly number[]).includes(
      portnum,
    );
    if (!isMeshCorePort && !noisyPortnumValues.includes(portnum)) return;
    const now = Date.now();
    const cutoff = now - NOISE_WINDOW_MS;
    set((state) => {
      const byPortnum = state.noiseRateStats.get(fromNodeId) ?? new Map<number, NoiseRateSamples>();
      const existing = byPortnum.get(portnum) ?? { timestamps: [], saturated: false };
      // Hot path: filter only this sender+port. getNoiseStatsForNode still filters at read time.
      let timestamps = existing.timestamps.filter((t) => t >= cutoff);
      let saturated = existing.saturated && timestamps.length >= MAX_NOISE_RATE_SAMPLES_PER_PORT;
      timestamps.push(now);
      if (timestamps.length > MAX_NOISE_RATE_SAMPLES_PER_PORT) {
        timestamps = timestamps.slice(-MAX_NOISE_RATE_SAMPLES_PER_PORT);
        saturated = true;
      }
      const newByPortnum = new Map(byPortnum);
      newByPortnum.set(portnum, { timestamps, saturated });
      let next = new Map(state.noiseRateStats);
      next.set(fromNodeId, newByPortnum);
      noiseRateStatsWritesSinceGlobalPrune += 1;
      if (noiseRateStatsWritesSinceGlobalPrune >= NOISE_RATE_STATS_GLOBAL_PRUNE_EVERY) {
        noiseRateStatsWritesSinceGlobalPrune = 0;
        next = pruneNoiseRateStatsMap(next, cutoff);
      }
      const noiseRateStats = trimMapToMaxSizeKeeping(next, MAX_NOISE_RATE_TRACKED_NODES, [
        fromNodeId,
      ]);
      return { noiseRateStats };
    });
  },

  recordForeignLora(
    nodeId: number,
    packetClass: PacketClass,
    rssi?: number,
    snr?: number,
    senderId?: number,
    getNodes?: () => Map<number, MeshNode>,
    source?: ForeignLoraDetectionSource,
    rfFingerprint?: string,
    displayName?: string,
  ) {
    const now = Date.now();
    const proximity = classifyProximity(rssi, snr);
    const senderKey = foreignLoraSenderKey(packetClass, senderId, rfFingerprint);
    const resolvedFromNodes =
      senderId != null
        ? (getNodes?.()?.get(senderId)?.long_name ?? getNodes?.()?.get(senderId)?.short_name)
        : undefined;
    const longName = displayName ?? resolvedFromNodes;
    set((state) => {
      const bySender = new Map(state.foreignLoraDetections.get(nodeId) ?? []);
      const existing = bySender.get(senderKey);
      const updated: ForeignLoraDetection = {
        detectedAt: now,
        rssi,
        snr,
        proximity,
        packetClass,
        count: (existing?.count ?? 0) + 1,
        lastSenderId: senderId ?? existing?.lastSenderId,
        longName: longName ?? existing?.longName,
        source: source ?? existing?.source,
        rfFingerprint: senderId != null ? undefined : (rfFingerprint ?? existing?.rfFingerprint),
      };
      bySender.set(senderKey, updated);
      if (packetClass === 'meshcore' && senderId != null) {
        bySender.delete('meshcore:unknown');
      }
      // Prune entries older than 90 minutes
      const cutoff = now - FOREIGN_LORA_WINDOW_MS;
      for (const [k, d] of bySender.entries()) {
        if (d.detectedAt < cutoff) bySender.delete(k);
      }
      pruneForeignLoraBySender(bySender);
      const boundedBySender = trimMapToMaxSizeKeeping(bySender, MAX_FOREIGN_LORA_SENDERS_PER_NODE, [
        senderKey,
      ]);
      const next = new Map(state.foreignLoraDetections);
      next.set(nodeId, boundedBySender);
      return { foreignLoraDetections: next };
    });

    schedulePersistForeignLora(() => get().foreignLoraDetections);

    // MeshCore-on-Meshtastic-frequency: per-sender store only; optional repeater-conflict RF row.
    if (packetClass === 'meshcore') {
      meshcoreRateCounter.record();
      const meshcoreRfCooldown = `${nodeId}:meshcore-rf`;
      const lastRfUpdate = rfRowCooldowns.get(meshcoreRfCooldown) ?? 0;
      if (now - lastRfUpdate >= 5 * 60 * 1000) {
        setWithMaxSize(rfRowCooldowns, meshcoreRfCooldown, now, MAX_RF_ROW_COOLDOWNS);
        const extraRows: RfDiagnosticRow[] = [];
        if (meshcoreRateCounter.getRate() > 5) {
          extraRows.push({
            kind: 'rf',
            id: rfRowId(nodeId, 'Potential MeshCore Repeater Conflict'),
            nodeId,
            condition: 'Potential MeshCore Repeater Conflict',
            cause:
              'High MeshCore packet rate detected (>5/min). A nearby MeshCore repeater may be causing packet collisions.',
            severity: 'warning',
            detectedAt: now,
            causeI18n: { key: 'diagnosticsPanel.foreignLoraCause.potentialRepeaterConflict' },
          });
        }
        set((state) => {
          const withoutMeshcoreForeign = state.diagnosticRows.filter(
            (r) =>
              !(
                r.kind === 'rf' &&
                r.nodeId === nodeId &&
                (r.condition === 'MeshCore Activity Detected' ||
                  r.condition === 'Potential MeshCore Repeater Conflict')
              ),
          );
          const diagnosticRows = [...withoutMeshcoreForeign, ...extraRows];
          schedulePersistDiagnosticRows(() => get().diagnosticRows);
          return { diagnosticRows };
        });
      }
      return;
    }

    // RF row cooldown: only update diagnostic rows every 5 minutes per nodeId+class
    const cooldownKey = `${nodeId}:${packetClass}`;
    const lastUpdate = rfRowCooldowns.get(cooldownKey) ?? 0;
    if (now - lastUpdate < 5 * 60 * 1000) return;
    setWithMaxSize(rfRowCooldowns, cooldownKey, now, MAX_RF_ROW_COOLDOWNS);

    // Build cause text
    const nodes = getNodes?.();
    let condition: string;
    let cause: string;
    let causeI18n: RfDiagnosticRow['causeI18n'];

    if (packetClass === 'meshtastic') {
      condition = 'Meshtastic Traffic Detected';
      const senderHex = senderId ? formatMeshtasticNodeId(senderId) : 'unknown';
      const senderNode = senderId ? nodes?.get(senderId) : undefined;
      const senderName = senderNode?.long_name || senderNode?.short_name;
      const senderLabel = senderName ? `${senderHex} (${senderName})` : senderHex;
      const { proxLabel, proximityKey } = resolveProximityLabels(proximity);
      cause = `Meshtastic node transmitting on this frequency. Sender: ${senderLabel}. ${proxLabel ? proxLabel + '. ' : ''}This node may be in your MeshCore repeater area.`;
      causeI18n = {
        key: 'diagnosticsPanel.foreignLoraCause.meshtastic',
        params: { sender: senderLabel, proximityKey },
      };
    } else if (packetClass === 'reticulum') {
      condition = 'Reticulum Traffic Detected';
      const { proxLabel, proximityKey } = resolveProximityLabels(proximity);
      cause = `Reticulum (RNode/RNS) traffic on this frequency. ${proxLabel ? proxLabel + '. ' : ''}May be a nearby Reticulum node on the same LoRa band.`;
      causeI18n = {
        key: 'diagnosticsPanel.foreignLoraCause.reticulum',
        params: { proximityKey },
      };
    } else {
      condition = 'Unknown LoRa Traffic';
      cause = `Unrecognized LoRa signal detected (RSSI ${rssi ?? '?'} dBm, SNR ${snr ?? '?'} dB).`;
      causeI18n = {
        key: 'diagnosticsPanel.foreignLoraCause.unknownLora',
        params: { rssi: rssi ?? '?', snr: snr ?? '?' },
      };
    }

    const mainRow: RfDiagnosticRow = {
      kind: 'rf',
      id: rfRowId(nodeId, condition),
      nodeId,
      condition,
      cause,
      severity: 'info',
      detectedAt: now,
      causeI18n,
      foreignSenderId: senderId,
    };

    set((state) => {
      // Replace only foreign LoRa rows (preserve CU spike and other RF rows)
      const withoutForeign = state.diagnosticRows.filter(
        (r) =>
          !(r.kind === 'rf' && r.nodeId === nodeId && FOREIGN_LORA_RF_CONDITIONS.has(r.condition)),
      );
      const diagnosticRows = [...withoutForeign, mainRow];
      schedulePersistDiagnosticRows(() => get().diagnosticRows);
      return { diagnosticRows };
    });
  },

  recordPacketPath(packetId: number, fromNodeId: number, path: PacketPath) {
    set((state) => {
      // Reject invalid cache keys: must be a non-zero finite integer (id 0 = no unique id per protobuf)
      if (!Number.isInteger(packetId) || packetId === 0) return state;
      const now = Date.now();
      const existing = state.packetCache.get(packetId);

      const newPacketCache = new Map(state.packetCache);
      let record: PacketRecord;

      if (!existing || now - existing.firstSeen > FIFTEEN_MIN) {
        record = { packetId, fromNodeId, firstSeen: now, lastSeen: now, paths: [path] };
      } else {
        const paths = [...existing.paths, path];
        if (paths.length > MAX_PATHS_PER_CACHED_PACKET) {
          paths.splice(0, paths.length - MAX_PATHS_PER_CACHED_PACKET);
        }
        record = { ...existing, lastSeen: now, paths };
      }
      newPacketCache.set(packetId, record);

      // Periodic TTL cleanup when cache gets large, plus hard ceiling for high packet rates.
      let boundedPacketCache = newPacketCache;
      if (boundedPacketCache.size > 2000) {
        for (const [id, rec] of boundedPacketCache) {
          if (now - rec.firstSeen > FIFTEEN_MIN) boundedPacketCache.delete(id);
        }
        if (boundedPacketCache.size > MAX_PACKET_CACHE_ENTRIES) {
          boundedPacketCache = trimMapToMaxSize(boundedPacketCache, MAX_PACKET_CACHE_ENTRIES);
        }
      }

      // Incremental last-20 by lastSeen (avoid full packetCache scan+sort on every ingest).
      // New record first so stable sort keeps it ahead of same-timestamp retained rows.
      const prevRecent = state.nodeRedundancy.get(fromNodeId)?.recentPackets ?? [];
      const recentPackets = [record, ...prevRecent.filter((r) => r.packetId !== packetId)]
        .sort((a, b) => b.lastSeen - a.lastSeen)
        .slice(0, 20);
      const maxPaths = recentPackets.reduce((m, r) => Math.max(m, r.paths.length), 0);
      const score = Math.max(0, Math.min(Math.round(((maxPaths - 1) / 3) * 100), 100));

      const newNodeRedundancy = new Map(state.nodeRedundancy);
      newNodeRedundancy.set(fromNodeId, { maxPaths, score, recentPackets });
      const boundedNodeRedundancy = trimMapToMaxSizeKeeping(
        newNodeRedundancy,
        MAX_NODE_REDUNDANCY_NODES,
        [fromNodeId],
      );

      return { packetCache: boundedPacketCache, nodeRedundancy: boundedNodeRedundancy };
    });
  },

  runReanalysis(
    getNodes: () => Map<number, MeshNode>,
    myNodeNum: number,
    capabilities?: ProtocolCapabilities,
  ) {
    diagnosticsDebounce.pendingAnalyses.clear();
    if (diagnosticsDebounce.fullReanalysisTimer)
      clearTimeout(diagnosticsDebounce.fullReanalysisTimer);
    const generation = ++diagnosticsReanalysisGeneration;
    const nodes = getNodes();
    const reanalysisDelayMs =
      nodes.size > LARGE_MESH_NODE_THRESHOLD ? LARGE_MESH_DIAGNOSTICS_REANALYSIS_DELAY_MS : 2000;
    diagnosticsDebounce.fullReanalysisTimer = setTimeout(() => {
      diagnosticsDebounce.fullReanalysisTimer = null;
      if (generation !== diagnosticsReanalysisGeneration) return;
      if (capabilities?.hasHopCount === false) {
        set((state) => ({
          diagnosticRows: state.diagnosticRows.filter(isReticulumDiagnosticRow),
          diagnosticRowsRestoredAt: null,
        }));
        schedulePersistDiagnosticRows(() => get().diagnosticRows);
        return;
      }
      const state = get();
      const nodes = getNodes();
      const restoredAt = state.diagnosticRowsRestoredAt;
      let remoteNodeCount = 0;
      for (const nodeId of nodes.keys()) {
        if (nodeId !== myNodeNum) remoteNodeCount++;
      }
      // Startup: snapshot rows load before nodeStore hydration — defer wipe until nodes exist.
      if (restoredAt != null && remoteNodeCount === 0) {
        return;
      }
      const homeNode = homeNodeForDistanceChecks(
        nodes.get(myNodeNum) ?? null,
        state.ourPositionReference,
      );
      const { distanceMultiplier, hopsThreshold } = getEnvParams(state.envMode);
      const newAnomalies = new Map<number, NodeAnomaly>();
      if (restoredAt != null) {
        for (const [id, anomaly] of diagnosticRowsToRoutingMap(state.diagnosticRows)) {
          newAnomalies.set(id, anomaly);
        }
      }
      const remoteEntries: RemoteNodeEntry[] = [];
      for (const [nodeId, node] of nodes) {
        if (nodeId !== myNodeNum) remoteEntries.push([nodeId, node]);
      }

      const applyRoutingAnomalies = (routingAnomalies: Map<number, NodeAnomaly>) => {
        for (const [nodeId, anomaly] of routingAnomalies) {
          newAnomalies.set(nodeId, anomaly);
        }
        for (const [nodeId] of remoteEntries) {
          if (!routingAnomalies.has(nodeId)) newAnomalies.delete(nodeId);
        }
      };

      const finishAfterRouting = () => {
        if (generation !== diagnosticsReanalysisGeneration) return;
        const preserveRestoredRf = restoredAt != null;
        const selfNode = nodes.get(myNodeNum);
        const remoteRfFindings = new Map<number, ReturnType<typeof diagnoseRemoteRfSnapshot>>();
        runDiagnosticsInChunks(
          remoteEntries,
          DIAGNOSTICS_REANALYSIS_CHUNK_SIZE,
          ([nodeId, node]) => {
            const cuStats24h = get().getCuStats24h(nodeId);
            const snapshot = diagnoseRemoteRfSnapshot(node, {
              cuStats24h: cuStats24h ?? undefined,
              capabilities,
            });
            remoteRfFindings.set(nodeId, snapshot);
          },
          () => {
            if (generation !== diagnosticsReanalysisGeneration) return;
            const now = Date.now();
            set((latest) => {
              let diagnosticRows = replaceRoutingRowsFromMap(latest.diagnosticRows, newAnomalies);
              let localStatsBaselines = latest.localStatsBaselines;
              if (selfNode && hasConnectedRfStats(selfNode)) {
                const { adjustedNode, nextBaseline } = adjustConnectedNodeLocalStats(
                  selfNode,
                  localStatsBaselines,
                  now,
                );
                if (nextBaseline) {
                  localStatsBaselines = new Map(localStatsBaselines);
                  localStatsBaselines.set(myNodeNum, nextBaseline);
                }
                const cuStats24h = computeCuStats24h(latest.cuHistory.get(myNodeNum) ?? []);
                const findings = diagnoseConnectedNode(adjustedNode, {
                  cuStats24h: cuStats24h ?? undefined,
                  capabilities,
                });
                if (findings.length > 0) {
                  diagnosticRows = replaceRfRowsForNode(diagnosticRows, myNodeNum, findings);
                } else if (!preserveRestoredRf) {
                  diagnosticRows = diagnosticRows.filter(
                    (r) =>
                      r.kind !== 'rf' ||
                      r.nodeId !== myNodeNum ||
                      FOREIGN_LORA_RF_CONDITIONS.has(r.condition) ||
                      isReticulumDiagnosticRow(r),
                  );
                }
              }
              diagnosticRows = replaceRfRowsForNodes(
                diagnosticRows,
                remoteRfFindings,
                preserveRestoredRf,
              );
              diagnosticRows = pruneDiagnosticRowsByAge(
                diagnosticRows,
                now,
                loadRoutingDiagnosticMaxAgeMs(),
                DEFAULT_RF_DIAGNOSTIC_MAX_AGE_MS,
              );
              return {
                diagnosticRows,
                diagnosticRowsRestoredAt: null,
                localStatsBaselines,
              };
            });
            schedulePersistDiagnosticRows(() => get().diagnosticRows);
          },
        );
      };

      const buildAnalyzeInputs = () =>
        remoteEntries.map(([nodeId, node]) => ({
          nodeId,
          node,
          stats: state.packetStats.get(nodeId),
          hopHistory: state.hopHistory.get(nodeId) ?? [],
          ignoreMqtt: state.ignoreMqttEnabled || state.mqttIgnoredNodes.has(nodeId),
          noiseStats: getNoiseStatsForNode(state.noiseRateStats, nodeId),
          tracePathSnrs: state.meshcoreTraceHistory.get(nodeId)?.[0]?.pathSnrs,
          pathUpdatedTimestamps: state.pathUpdatedTimestamps.get(nodeId),
        }));

      const runChunkedRouting = () => {
        runDiagnosticsInChunks(
          remoteEntries,
          DIAGNOSTICS_REANALYSIS_CHUNK_SIZE,
          ([nodeId, node]) => {
            const anomaly = analyzeNode(
              node,
              state.packetStats.get(nodeId),
              homeNode,
              state.hopHistory.get(nodeId) ?? [],
              state.ignoreMqttEnabled || state.mqttIgnoredNodes.has(nodeId),
              distanceMultiplier,
              state.distanceOffsetKm,
              hopsThreshold,
              capabilities,
              getNoiseStatsForNode(state.noiseRateStats, nodeId),
              state.meshcoreTraceHistory.get(nodeId)?.[0]?.pathSnrs,
              state.pathUpdatedTimestamps.get(nodeId),
            );
            if (anomaly) newAnomalies.set(nodeId, anomaly);
            else newAnomalies.delete(nodeId);
          },
          finishAfterRouting,
        );
      };

      // Non-COI: keep the chunked main-thread path synchronous. COI+SAB: offload only when a
      // worker is budgeted and attached after Vite pool settle (else chunked after settle).
      if (!defaultCanUseWorkers()) {
        runChunkedRouting();
        return;
      }
      void analysisWorkersAvailable().then((workersReady) => {
        if (generation !== diagnosticsReanalysisGeneration) return;
        if (!workersReady) {
          runChunkedRouting();
          return;
        }
        void runDiagnosticsAnalyzeBatch({
          homeNode,
          distanceMultiplier,
          distanceOffsetKm: state.distanceOffsetKm,
          hopsThreshold,
          capabilities,
          nodes: buildAnalyzeInputs(),
        })
          .then(({ anomalies }) => {
            if (generation !== diagnosticsReanalysisGeneration) return;
            applyRoutingAnomalies(anomalies);
            finishAfterRouting();
          })
          .catch((err: unknown) => {
            console.warn(
              'mcL1402 [diagnosticsStore] worker analyze batch failed; inline ' +
                errLikeToLogString(err),
            );
            if (generation !== diagnosticsReanalysisGeneration) return;
            runChunkedRouting();
          });
      });
    }, reanalysisDelayMs);
  },

  setCongestionHalosEnabled(enabled: boolean) {
    mergeAppSetting(
      'congestionHalosEnabled',
      enabled,
      'diagnosticsStore setCongestionHalosEnabled',
    );
    set({ congestionHalosEnabled: enabled });
  },

  setAnomalyHalosEnabled(enabled: boolean) {
    mergeAppSetting('anomalyHalosEnabled', enabled, 'diagnosticsStore setAnomalyHalosEnabled');
    set({ anomalyHalosEnabled: enabled });
  },

  setAutoTracerouteEnabled(protocol: 'meshtastic' | 'meshcore', enabled: boolean) {
    switch (protocol) {
      case 'meshcore':
        mergeAppSetting(
          'autoTracerouteEnabledMeshcore',
          enabled,
          'diagnosticsStore setAutoTracerouteEnabled meshcore',
        );
        set({ autoTracerouteEnabledMeshcore: enabled });
        return;
      case 'meshtastic':
        mergeAppSetting(
          'autoTracerouteEnabledMeshtastic',
          enabled,
          'diagnosticsStore setAutoTracerouteEnabled meshtastic',
        );
        set({ autoTracerouteEnabledMeshtastic: enabled });
        return;
      default:
        return;
    }
  },

  setIgnoreMqttEnabled(enabled: boolean) {
    mergeAppSetting('ignoreMqttEnabled', enabled, 'diagnosticsStore setIgnoreMqttEnabled');
    set({ ignoreMqttEnabled: enabled });
  },

  setNodeMqttIgnored(nodeId: number, ignored: boolean) {
    set((state) => {
      const next = new Set(state.mqttIgnoredNodes);
      if (ignored) next.add(nodeId);
      else next.delete(nodeId);
      saveMqttIgnoredNodes(next);
      return { mqttIgnoredNodes: next };
    });
  },

  setOurPositionReference(reference: OurPositionReference | null) {
    const prev = get().ourPositionReference;
    if (
      prev?.lat === reference?.lat &&
      prev?.lon === reference?.lon &&
      prev?.source === reference?.source &&
      prev?.trust === reference?.trust
    ) {
      return;
    }
    set({ ourPositionReference: reference });
  },

  setEnvMode(mode: EnvMode) {
    mergeAppSetting('envMode', mode, 'diagnosticsStore setEnvMode');
    set({ envMode: mode });
  },

  setDiagnosticRowsMaxAgeHours(hours: number) {
    const h = Math.round(hours);
    if (!Number.isFinite(h) || h < 1 || h > 168) return;
    mergeAppSetting(
      'diagnosticRowsMaxAgeHours',
      h,
      'diagnosticsStore setDiagnosticRowsMaxAgeHours',
    );
    const now = Date.now();
    set((s) => ({
      diagnosticRowsMaxAgeHours: h,
      diagnosticRows: pruneDiagnosticRowsByAge(
        s.diagnosticRows,
        now,
        h * 60 * 60 * 1000,
        DEFAULT_RF_DIAGNOSTIC_MAX_AGE_MS,
      ),
    }));
    schedulePersistDiagnosticRows(() => get().diagnosticRows);
  },

  setDistanceOffsetKm(km: number) {
    if (!Number.isFinite(km)) return;
    const clamped = Math.min(DISTANCE_OFFSET_KM_MAX, Math.max(DISTANCE_OFFSET_KM_MIN, km));
    mergeAppSetting('distanceOffsetKm', clamped, 'diagnosticsStore setDistanceOffsetKm');
    set({ distanceOffsetKm: clamped });
  },

  getCuStats24h(nodeId: number) {
    const samples = get().cuHistory.get(nodeId) ?? [];
    return computeCuStats24h(samples);
  },

  clearDiagnosticRowsSnapshot() {
    clearPersistedDiagnosticRowsSnapshot();
    set({ diagnosticRowsRestoredAt: null });
  },

  clearDiagnostics(options) {
    const preserveForeignLora = options?.preserveForeignLora === true;
    const preserveReticulum = options?.preserveReticulum ?? preserveForeignLora;
    // Invalidate in-flight reanalysis so worker/chunked results cannot restore cleared rows.
    diagnosticsReanalysisGeneration += 1;
    if (diagnosticsDebounce.incrementalAnalysisTimer)
      clearTimeout(diagnosticsDebounce.incrementalAnalysisTimer);
    diagnosticsDebounce.incrementalAnalysisTimer = null;
    if (diagnosticsDebounce.fullReanalysisTimer)
      clearTimeout(diagnosticsDebounce.fullReanalysisTimer);
    diagnosticsDebounce.fullReanalysisTimer = null;
    diagnosticsDebounce.pendingAnalyses.clear();
    meshcoreRateCounter.reset();
    resetCuSpikeCooldown();
    clearPersistedDiagnosticRowsSnapshot();
    clearPersistedCuHistorySnapshot();
    if (!preserveForeignLora) {
      clearPersistedForeignLoraSnapshot();
    }
    rfRowCooldowns.clear();
    noiseRateStatsWritesSinceGlobalPrune = 0;
    let remainingRows: DiagnosticRow[] = [];
    set((state) => {
      remainingRows = preserveReticulum
        ? state.diagnosticRows.filter(isReticulumDiagnosticRow)
        : [];
      const foreignLoraDetections = preserveForeignLora
        ? state.foreignLoraDetections
        : new Map<number, Map<string, ForeignLoraDetection>>();
      return {
        diagnosticRows: remainingRows,
        diagnosticRowsRestoredAt: null,
        hopHistory: new Map(),
        cuHistory: new Map(),
        localStatsBaselines: new Map(),
        packetStats: new Map(),
        packetCache: new Map(),
        nodeRedundancy: new Map(),
        foreignLoraDetections,
        meshcoreHopHistory: new Map(),
        meshcoreTraceHistory: new Map(),
        pathUpdatedTimestamps: new Map(),
        noiseRateStats: new Map(),
      };
    });
    if (remainingRows.length > 0) {
      schedulePersistDiagnosticRows(() => get().diagnosticRows);
    }
  },

  migrateForeignLoraFromZero(toNodeId: number) {
    if (toNodeId === 0) return;
    set((state) => {
      const bySenderAtZero = state.foreignLoraDetections.get(0);
      if (!bySenderAtZero) return state;
      const nextDetections = new Map(state.foreignLoraDetections);
      nextDetections.delete(0);
      const mergedAtTarget = new Map(nextDetections.get(toNodeId) ?? []);
      for (const [key, detection] of bySenderAtZero) {
        const existing = mergedAtTarget.get(key);
        if (!existing || detection.detectedAt >= existing.detectedAt) {
          mergedAtTarget.set(key, detection);
        }
      }
      nextDetections.set(toNodeId, mergedAtTarget);
      const rowsById = new Map<string, DiagnosticRow>();
      for (const r of state.diagnosticRows) {
        const row =
          r.kind === 'rf' && r.nodeId === 0 && FOREIGN_LORA_RF_CONDITIONS.has(r.condition)
            ? { ...r, nodeId: toNodeId, id: rfRowId(toNodeId, r.condition) }
            : r;
        const existing = rowsById.get(row.id);
        if (!existing || row.detectedAt > existing.detectedAt) rowsById.set(row.id, row);
      }
      const diagnosticRows = [...rowsById.values()];
      schedulePersistDiagnosticRows(() => get().diagnosticRows);
      return { foreignLoraDetections: nextDetections, diagnosticRows };
    });
  },
}));
