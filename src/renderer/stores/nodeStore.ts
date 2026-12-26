import { create } from 'zustand';

import { preferNonEmptyTrimmedString } from '@/shared/nodeNameUtils';

import { readStoredStaticGps, shouldPreserveStaticGpsForSelfNode } from '../lib/gpsSource';
import { loadPersistedMeshcoreSelfNodeId } from '../lib/meshcoreLastSelfNodeId';
import { capAndDedupeMeshNeighbors, capNeighborInfoReporters } from '../lib/meshNeighborLimits';
import {
  getMeshtasticConfigurePhase,
  touchMeshtasticConfigureProgress,
} from '../lib/meshtastic/meshtasticConfigurePhase';
import {
  computeNodeInfoLastHeardMs,
  mergeMeshtasticLivePacketLastHeard,
  mergeMeshtasticUserPacketLastHeard,
} from '../lib/meshtasticLastHeard';
import { trimNodeStoreWorkingSet } from '../lib/nodeRetentionPolicy';
import { mergeMeshcoreLastHeardFromAdvert } from '../lib/nodeStatus';
import type {
  CliEntry,
  NeighborInfoEvent,
  NeighborResult,
  NodeInfoEvent,
  PingResult,
  PositionEvent,
  StatusResult,
  TelemetryEvent,
  TelemetryResult,
  TraceRouteEvent,
  WaypointEvent,
} from '../lib/protocols/Protocol';
import { isPlausibleNoiseFloorDbm } from '../lib/rfNoiseFloor';
import {
  MAX_MESH_ENTITY_CAP,
  MAX_MESHCORE_CLI_HISTORY_ENTRIES,
  MAX_TRACE_ROUTES_PER_IDENTITY,
  MAX_WAYPOINTS_PER_IDENTITY,
  NODE_STORE_TRIM_SLACK,
  trimArrayTail,
} from '../lib/sessionMemoryCaps';
import type { IdentityId, MeshCoreLocalStats, MeshNeighbor } from '../lib/types';
import { getConnection } from './connectionStore';
import { getIdentity } from './identityStore';
import { omitRecordKey } from './storeUtils';

export interface NodeRecord {
  nodeId: number;
  // From NodeInfo
  longName?: string;
  shortName?: string;
  macAddr?: string;
  hwModel?: string;
  isLicensed?: boolean;
  role?: number;
  lastHeardAt?: number;
  // From Position
  latitude?: number;
  longitude?: number;
  altitude?: number;
  positionTimestamp?: number;
  groundSpeed?: number;
  groundTrack?: number;
  // From Telemetry
  batteryLevel?: number;
  voltage?: number;
  channelUtilization?: number;
  airUtilTx?: number;
  uptimeSeconds?: number;
  temperature?: number;
  relativeHumidity?: number;
  barometricPressure?: number;
  iaq?: number;
  gasResistance?: number;
  lux?: number;
  uvIndex?: number;
  windSpeed?: number;
  windDirection?: number;
  windGust?: number;
  windLull?: number;
  weight?: number;
  rainfall1h?: number;
  rainfall24h?: number;
  lightningStrikeCount1h?: number;
  lightningDistanceKm?: number;
  pm10Standard?: number;
  pm25Standard?: number;
  pm40Standard?: number;
  pm100Standard?: number;
  pmTemperature?: number;
  pmHumidity?: number;
  pmVocIdx?: number;
  pmNoxIdx?: number;
  mcuTemperature?: number;
  co2?: number;
  telemetryTimestamp?: number;
  snr?: number;
  rssi?: number;
  hopsAway?: number;
  viaMqtt?: boolean | number;
  hops?: number;
  path?: number[];
  heardViaMqttOnly?: boolean;
  heardViaMqtt?: boolean;
  source?: 'rf' | 'mqtt';
  onRadio?: boolean;
  favorited?: boolean;
  lastPositionWarning?: string;
  /** Reticulum LXMF destination hash (32 hex chars) when known. */
  reticulumDestinationHash?: string;
  numPacketsRxBad?: number;
  numRxDupe?: number;
  numPacketsRx?: number;
  numPacketsTx?: number;
  paxCount?: number;
  detectionText?: string;
  neighbors?: MeshNeighbor[];
  meshcoreLocalStats?: MeshCoreLocalStats;
  /** Session-only radio noise floor (dBm); see MeshNode.noise_floor. */
  noiseFloor?: number;
  /** Session-only observation identity for {@link noiseFloor} (telemetry timestamp ms). */
  noiseFloorObservedAt?: number;
  publicKey?: Uint8Array;
  /** Meshtastic PKC public key hex from NodeInfo/User (remote admin destination key). */
  publicKeyHex?: string;
  keyManuallyVerified?: boolean;
  hasXeddsaSigned?: boolean;
  /** MeshCom: firmware string from EXTUDP / HELLO when heard on-air (session). */
  firmwareVersion?: string;
  // MeshCore per-node op state (results of on-demand requests for repeaters /
  // remote nodes). Optional fields; non-MeshCore nodes leave them undefined.
  meshcoreNodeStatus?: StatusResult;
  meshcoreStatusError?: string;
  meshcoreTraceResult?: PingResult;
  meshcorePingError?: string;
  meshcoreCanPingTrace?: boolean;
  meshcorePingRouteReadyEpoch?: number;
  meshcoreNeighbors?: NeighborResult;
  meshcoreNeighborError?: string;
  meshcoreNodeTelemetry?: TelemetryResult;
  meshcoreTelemetryError?: string;
  meshcoreCliHistory?: CliEntry[];
  meshcoreCliError?: string;
}

export type MeshcoreOpFields = Pick<
  NodeRecord,
  | 'meshcoreNodeStatus'
  | 'meshcoreStatusError'
  | 'meshcoreTraceResult'
  | 'meshcorePingError'
  | 'meshcoreCanPingTrace'
  | 'meshcorePingRouteReadyEpoch'
  | 'meshcoreNeighbors'
  | 'meshcoreNeighborError'
  | 'meshcoreNodeTelemetry'
  | 'meshcoreTelemetryError'
  | 'meshcoreCliHistory'
  | 'meshcoreCliError'
>;

interface NodeStoreState {
  nodes: Record<IdentityId, Record<number, NodeRecord>>;
  traceRoutes: Record<IdentityId, TraceRouteEvent[]>;
  waypoints: Record<IdentityId, Record<number, WaypointEvent>>;
  neighborInfo: Record<IdentityId, Record<number, NeighborInfoEvent>>;
}

const defaultState: NodeStoreState = {
  nodes: {},
  traceRoutes: {},
  waypoints: {},
  neighborInfo: {},
};

export const useNodeStore = create<NodeStoreState>()(() => defaultState);

function mergeNode(
  existing: NodeRecord | undefined,
  nodeId: number,
  patch: Partial<NodeRecord>,
): NodeRecord {
  // Omit undefined patch keys so stub runtime sync / partial node_info cannot wipe identity.
  const definedPatch = Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as Partial<NodeRecord>;
  return { ...(existing ?? { nodeId }), ...definedPatch, nodeId };
}

/** Advert/node_info may omit or send empty names; never wipe stored identity. */
function nodeIdentityPatch(
  existing: NodeRecord | undefined,
  event: Pick<NodeInfoEvent, 'longName' | 'shortName' | 'hwModel'>,
  nodeId: number,
  protocolType: 'meshcore' | 'meshtastic' | undefined,
): Pick<NodeRecord, 'longName' | 'shortName' | 'hwModel'> {
  const patch: Pick<NodeRecord, 'longName' | 'shortName' | 'hwModel'> = {};
  const nameOpts = protocolType === 'meshtastic' ? { nodeId } : undefined;
  const longName = preferNonEmptyTrimmedString(event.longName, existing?.longName ?? '', nameOpts);
  if (longName) patch.longName = longName;
  const shortName = preferNonEmptyTrimmedString(event.shortName, existing?.shortName ?? '');
  if (shortName) patch.shortName = shortName;
  const hwModel = preferNonEmptyTrimmedString(event.hwModel, existing?.hwModel ?? '');
  if (hwModel) patch.hwModel = hwModel;
  return patch;
}

/**
 * Live upserts only grow a bucket; trim back to the cap once it exceeds cap + slack so the sort in
 * `trimNodeStoreWorkingSet` is amortized instead of running per packet. Only checked when the
 * upsert introduced a new node id.
 */
function trimBucketIfOverCap(
  identityId: IdentityId,
  byId: Record<number, NodeRecord>,
  addedNewNode: boolean,
): Record<number, NodeRecord> {
  if (!addedNewNode) return byId;
  const ctx = nodeRetentionContextForIdentity(identityId);
  if (Object.keys(byId).length <= ctx.maxNodes + NODE_STORE_TRIM_SLACK) return byId;
  return trimNodeStoreWorkingSet(byId, ctx);
}

export function upsertNode(identityId: IdentityId, event: NodeInfoEvent): void {
  useNodeStore.setState((s) => {
    const byId = s.nodes[identityId] ?? {};
    const existing = byId[event.nodeId];
    const {
      nodeId,
      longName,
      shortName,
      macAddr,
      hwModel,
      isLicensed,
      role,
      lastHeardAt: eventLastHeardAt,
      publicKey,
    } = event;
    let lastHeardAt = eventLastHeardAt;
    const protocolType = getIdentity(identityId)?.protocol.type;
    if (
      protocolType === 'meshcore' &&
      eventLastHeardAt != null &&
      Number.isFinite(eventLastHeardAt)
    ) {
      const merged = mergeMeshcoreLastHeardFromAdvert(
        eventLastHeardAt,
        existing?.lastHeardAt,
        Math.floor(Date.now() / 1000),
      );
      if (merged > 0) lastHeardAt = merged;
    } else if (protocolType === 'meshtastic') {
      const selfNum = getConnection(identityId)?.myNodeNum ?? 0;
      const isSelf = selfNum > 0 && nodeId === selfNum;
      if (event.fromUserPacket) {
        lastHeardAt = mergeMeshtasticUserPacketLastHeard(
          existing?.lastHeardAt ?? 0,
          eventLastHeardAt ?? 0,
          getMeshtasticConfigurePhase(),
        );
      } else {
        lastHeardAt = computeNodeInfoLastHeardMs(
          eventLastHeardAt,
          existing?.lastHeardAt ?? 0,
          isSelf,
        );
      }
      if (getMeshtasticConfigurePhase() && !event.fromUserPacket) {
        touchMeshtasticConfigureProgress();
      }
    }
    const identityFields = nodeIdentityPatch(
      existing,
      { longName, shortName, hwModel },
      nodeId,
      protocolType === 'meshcore' || protocolType === 'meshtastic' ? protocolType : undefined,
    );

    const nextById = {
      ...byId,
      [nodeId]: mergeNode(existing, nodeId, {
        ...identityFields,
        macAddr,
        isLicensed,
        role,
        lastHeardAt,
        ...(publicKey ? { publicKey } : {}),
      }),
    };
    return {
      nodes: {
        ...s.nodes,
        [identityId]: trimBucketIfOverCap(identityId, nextById, existing === undefined),
      },
    };
  });
}

/** Full MeshCore (or other) node record merge — use when syncing from MeshNode / DB rows. */
export function upsertNodeRecord(identityId: IdentityId, record: NodeRecord): void {
  useNodeStore.setState((s) => {
    const byId = s.nodes[identityId] ?? {};
    const { nodeId, ...patch } = record;
    const nextById = { ...byId, [nodeId]: mergeNode(byId[nodeId], nodeId, patch) };
    return {
      nodes: {
        ...s.nodes,
        [identityId]: trimBucketIfOverCap(identityId, nextById, byId[nodeId] === undefined),
      },
    };
  });
}

/** Single setState merge for many nodes (avoids losing updates when syncing large radio contact lists). */
export function upsertNodeRecordsForIdentity(identityId: IdentityId, records: NodeRecord[]): void {
  if (records.length === 0) return;
  useNodeStore.setState((s) => {
    const byId = { ...s.nodes[identityId] };
    let addedNewNode = false;
    for (const record of records) {
      const { nodeId, ...patch } = record;
      if (byId[nodeId] === undefined) addedNewNode = true;
      byId[nodeId] = mergeNode(byId[nodeId], nodeId, patch);
    }
    return {
      nodes: {
        ...s.nodes,
        [identityId]: trimBucketIfOverCap(identityId, byId, addedNewNode),
      },
    };
  });
}

/** Replace the full node bucket for an identity (post-delete DB reload). Empty clears nodes only. */
function nodeRetentionContextForIdentity(identityId: IdentityId): {
  selfNodeId?: number | null;
  maxNodes: number;
} {
  const selfNodeId = getConnection(identityId)?.myNodeNum ?? null;
  return { selfNodeId, maxNodes: MAX_MESH_ENTITY_CAP };
}

export function replaceNodeRecordsForIdentity(identityId: IdentityId, records: NodeRecord[]): void {
  useNodeStore.setState((s) => {
    const prior = s.nodes[identityId] ?? {};
    const byId: Record<number, NodeRecord> = {};
    for (const record of records) {
      const { nodeId, ...patch } = record;
      byId[nodeId] = mergeNode(prior[nodeId], nodeId, patch);
    }
    const trimmed = trimNodeStoreWorkingSet(byId, nodeRetentionContextForIdentity(identityId));
    return {
      nodes: {
        ...s.nodes,
        [identityId]: trimmed,
      },
    };
  });
}

function meshtasticLastHeardPatch(
  identityId: IdentityId,
  packetTimestampMs: number,
  existingLastHeardAt: number | undefined,
): number | undefined {
  if (getIdentity(identityId)?.protocol.type !== 'meshtastic') return undefined;
  const merged = mergeMeshtasticLivePacketLastHeard(
    existingLastHeardAt ?? 0,
    packetTimestampMs,
    getMeshtasticConfigurePhase(),
  );
  return merged > 0 ? merged : undefined;
}

function maybeTouchMeshtasticNodeDbConfigureProgress(identityId: IdentityId): void {
  if (getIdentity(identityId)?.protocol.type !== 'meshtastic') return;
  if (getMeshtasticConfigurePhase()) {
    touchMeshtasticConfigureProgress();
  }
}

/** Toggle favorite flag on a node in the identity-scoped store (UI reads this bucket). */
export function patchNodeFavorited(
  identityId: IdentityId,
  nodeId: number,
  favorited: boolean,
): void {
  useNodeStore.setState((s) => {
    const byId = s.nodes[identityId] ?? {};
    const existing = byId[nodeId];
    return {
      nodes: {
        ...s.nodes,
        [identityId]: {
          ...byId,
          [nodeId]: mergeNode(existing, nodeId, { favorited }),
        },
      },
    };
  });
}

/** Mirror `NodeInfo.is_key_manually_verified` after a successful Meshtastic key verification. */
export function patchNodeKeyManuallyVerified(
  identityId: IdentityId,
  nodeId: number,
  keyManuallyVerified: boolean,
): void {
  useNodeStore.setState((s) => {
    const byId = s.nodes[identityId] ?? {};
    const existing = byId[nodeId];
    if (!existing) return s;
    return {
      nodes: {
        ...s.nodes,
        [identityId]: { ...byId, [nodeId]: mergeNode(existing, nodeId, { keyManuallyVerified }) },
      },
    };
  });
}

/** Bump MeshCore `lastHeardAt` in the identity store (path-updated / RPC reachability). */
export function patchMeshcoreNodeLastHeardAt(
  identityId: IdentityId,
  nodeId: number,
  lastHeardSec: number,
  extra?: Partial<NodeRecord>,
): void {
  if (nodeId <= 0 || !Number.isFinite(lastHeardSec) || lastHeardSec <= 0) return;
  useNodeStore.setState((s) => {
    const byId = s.nodes[identityId] ?? {};
    const existing = byId[nodeId];
    if (!existing) return s;
    const merged = mergeMeshcoreLastHeardFromAdvert(
      lastHeardSec,
      existing.lastHeardAt,
      Math.floor(Date.now() / 1000),
    );
    return {
      nodes: {
        ...s.nodes,
        [identityId]: {
          ...byId,
          [nodeId]: mergeNode(existing, nodeId, {
            lastHeardAt: merged > 0 ? merged : lastHeardSec,
            ...extra,
          }),
        },
      },
    };
  });
}

export function bumpMeshtasticNodesLastHeardAt(
  identityId: IdentityId,
  nodeIds: number[],
  packetTimestampMs: number,
): void {
  if (getIdentity(identityId)?.protocol.type !== 'meshtastic' || nodeIds.length === 0) return;
  useNodeStore.setState((s) => {
    const byId = { ...s.nodes[identityId] };
    let changed = false;
    let addedNew = false;
    for (const nodeId of nodeIds) {
      if (nodeId <= 0) continue;
      const existing = byId[nodeId];
      const lastHeardAt = meshtasticLastHeardPatch(
        identityId,
        packetTimestampMs,
        existing?.lastHeardAt,
      );
      if (lastHeardAt == null) continue;
      if (!existing) addedNew = true;
      byId[nodeId] = mergeNode(existing, nodeId, { lastHeardAt });
      changed = true;
    }
    if (!changed) return s;
    return {
      nodes: { ...s.nodes, [identityId]: trimBucketIfOverCap(identityId, byId, addedNew) },
    };
  });
}

function selfNodeIdForStaticGpsPreserve(identityId: IdentityId): number {
  const fromConn = getConnection(identityId)?.myNodeNum ?? 0;
  if (fromConn > 0) return fromConn;
  if (getIdentity(identityId)?.protocol.type === 'meshcore') {
    return loadPersistedMeshcoreSelfNodeId();
  }
  return 0;
}

export function updatePosition(identityId: IdentityId, event: PositionEvent): void {
  useNodeStore.setState((s) => {
    const byId = s.nodes[identityId] ?? {};
    const { nodeId, latitude, longitude, altitude, timestamp, groundSpeed, groundTrack } = event;
    const existing = byId[nodeId];
    const lastHeardAt = meshtasticLastHeardPatch(identityId, timestamp, existing?.lastHeardAt);
    maybeTouchMeshtasticNodeDbConfigureProgress(identityId);
    const preserveStatic = shouldPreserveStaticGpsForSelfNode(
      nodeId,
      selfNodeIdForStaticGpsPreserve(identityId),
    );
    let positionPatch: { latitude?: number; longitude?: number } = {
      latitude,
      longitude,
    };
    if (preserveStatic) {
      const stored = readStoredStaticGps();
      positionPatch = stored ? { latitude: stored.lat, longitude: stored.lon } : {};
    }
    const nextById: Record<number, NodeRecord> = {
      ...byId,
      [nodeId]: mergeNode(existing, nodeId, {
        ...positionPatch,
        altitude,
        positionTimestamp: timestamp,
        groundSpeed,
        groundTrack,
        ...(lastHeardAt != null ? { lastHeardAt } : {}),
      }),
    };
    return {
      nodes: {
        ...s.nodes,
        [identityId]: trimBucketIfOverCap(identityId, nextById, existing === undefined),
      },
    };
  });
}

export function updateTelemetry(identityId: IdentityId, event: TelemetryEvent): void {
  useNodeStore.setState((s) => {
    const byId = s.nodes[identityId] ?? {};
    const {
      nodeId,
      timestamp,
      batteryLevel,
      voltage,
      channelUtilization,
      airUtilTx,
      uptimeSeconds,
      temperature,
      relativeHumidity,
      barometricPressure,
      iaq,
      noiseFloor,
    } = event;
    const existing = byId[nodeId];
    const lastHeardAt = meshtasticLastHeardPatch(identityId, timestamp, existing?.lastHeardAt);
    maybeTouchMeshtasticNodeDbConfigureProgress(identityId);
    const plausibleNoise = isPlausibleNoiseFloorDbm(noiseFloor);
    const nextById: Record<number, NodeRecord> = {
      ...byId,
      [nodeId]: mergeNode(existing, nodeId, {
        batteryLevel,
        voltage,
        channelUtilization,
        airUtilTx,
        uptimeSeconds,
        temperature,
        relativeHumidity,
        barometricPressure,
        iaq,
        // Never write protobuf default 0 — that would wipe a prior LocalStats reading.
        ...(plausibleNoise ? { noiseFloor, noiseFloorObservedAt: timestamp } : {}),
        telemetryTimestamp: timestamp,
        ...(lastHeardAt != null ? { lastHeardAt } : {}),
      }),
    };
    return {
      nodes: {
        ...s.nodes,
        [identityId]: trimBucketIfOverCap(identityId, nextById, existing === undefined),
      },
    };
  });
}

export function addTraceRoute(identityId: IdentityId, event: TraceRouteEvent): void {
  useNodeStore.setState((s) => ({
    traceRoutes: {
      ...s.traceRoutes,
      [identityId]: trimArrayTail(
        [...(s.traceRoutes[identityId] ?? []), event],
        MAX_TRACE_ROUTES_PER_IDENTITY,
      ),
    },
  }));
}

export function upsertWaypoint(identityId: IdentityId, event: WaypointEvent): void {
  useNodeStore.setState((s) => {
    const nextWaypoints: Record<number, WaypointEvent> = {
      ...s.waypoints[identityId],
      [event.id]: event,
    };
    const entries = Object.values(nextWaypoints);
    let bounded = nextWaypoints;
    if (entries.length > MAX_WAYPOINTS_PER_IDENTITY) {
      // Keep the newest waypoints (highest expiry, then most recently updated) plus the incoming one.
      entries.sort(
        (a, b) => (b.expire ?? 0) - (a.expire ?? 0) || (b.timestamp ?? 0) - (a.timestamp ?? 0),
      );
      bounded = {};
      let kept = 0;
      for (const wp of entries) {
        if (wp.id === event.id) continue;
        if (kept >= MAX_WAYPOINTS_PER_IDENTITY - 1) break;
        bounded[wp.id] = wp;
        kept += 1;
      }
      bounded[event.id] = event;
    }
    return {
      waypoints: {
        ...s.waypoints,
        [identityId]: bounded,
      },
    };
  });
}

export function upsertNeighborInfo(identityId: IdentityId, event: NeighborInfoEvent): void {
  const capped: NeighborInfoEvent = {
    ...event,
    neighbors: capAndDedupeMeshNeighbors(event.neighbors),
  };
  useNodeStore.setState((s) => {
    const nextForIdentity = {
      ...s.neighborInfo[identityId],
      [event.nodeId]: capped,
    };
    return {
      neighborInfo: {
        ...s.neighborInfo,
        [identityId]: capNeighborInfoReporters(nextForIdentity),
      },
    };
  });
}

export function updateMeshcoreOp(
  identityId: IdentityId,
  nodeId: number,
  patch: Partial<MeshcoreOpFields>,
): void {
  useNodeStore.setState((s) => {
    const byId = s.nodes[identityId] ?? {};
    const existing = byId[nodeId];
    const nextById: Record<number, NodeRecord> = {
      ...byId,
      [nodeId]: mergeNode(existing, nodeId, patch),
    };
    return {
      nodes: {
        ...s.nodes,
        [identityId]: trimBucketIfOverCap(identityId, nextById, existing === undefined),
      },
    };
  });
}

export function appendMeshcoreCliEntry(
  identityId: IdentityId,
  nodeId: number,
  entry: CliEntry,
): void {
  useNodeStore.setState((s) => {
    const byId = s.nodes[identityId] ?? {};
    const existing = byId[nodeId];
    const next = trimArrayTail(
      [...(existing?.meshcoreCliHistory ?? []), entry],
      MAX_MESHCORE_CLI_HISTORY_ENTRIES,
    );
    const nextById: Record<number, NodeRecord> = {
      ...byId,
      [nodeId]: mergeNode(existing, nodeId, { meshcoreCliHistory: next }),
    };
    return {
      nodes: {
        ...s.nodes,
        [identityId]: trimBucketIfOverCap(identityId, nextById, existing === undefined),
      },
    };
  });
}

export function clearMeshcoreCliHistory(identityId: IdentityId, nodeId: number): void {
  useNodeStore.setState((s) => {
    const byId = s.nodes[identityId] ?? {};
    const existing = byId[nodeId];
    if (!existing) return s;
    return {
      nodes: {
        ...s.nodes,
        [identityId]: {
          ...byId,
          [nodeId]: mergeNode(existing, nodeId, { meshcoreCliHistory: [] }),
        },
      },
    };
  });
}

export function clearNodeIdentity(identityId: IdentityId): void {
  useNodeStore.setState((s) => ({
    nodes: omitRecordKey(s.nodes, identityId),
    traceRoutes: omitRecordKey(s.traceRoutes, identityId),
    waypoints: omitRecordKey(s.waypoints, identityId),
    neighborInfo: omitRecordKey(s.neighborInfo, identityId),
  }));
}

/** Remove a single node from an identity bucket (deleteNode UI / MQTT identity cleanup). */
export function removeNode(identityId: IdentityId, nodeId: number): void {
  useNodeStore.setState((s) => {
    const byId = s.nodes[identityId];
    if (!byId || !(nodeId in byId)) return s;
    const nextById: Record<number, NodeRecord> = {};
    for (const [key, value] of Object.entries(byId)) {
      if (Number(key) !== nodeId) {
        nextById[Number(key)] = value;
      }
    }
    return {
      nodes: {
        ...s.nodes,
        [identityId]: nextById,
      },
    };
  });
}
