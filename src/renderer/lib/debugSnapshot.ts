import type { RendererLivenessSnapshot } from '@/shared/electron-api.types';
import type { ReticulumSidecarStatus } from '@/shared/reticulum-types';

import { isMeshcoreRoomChatMessage } from '../hooks/meshcore/meshcoreHookPreamble';
import { useConnectionDiagnosticsStore } from '../stores/connectionDiagnosticsStore';
import type { ConnectionStatus } from '../stores/connectionStore';
import { getConnection } from '../stores/connectionStore';
import { useIdentityStore } from '../stores/identityStore';
import { useMessageStore } from '../stores/messageStore';
import { useNodeStore } from '../stores/nodeStore';
import { NODES_PANEL_INDEX } from './appTabMappings';
import {
  getSanitizedMeshcoreChatLastRead,
  getSanitizedMeshcoreRoomsLastRead,
  lastReadStorageKey,
  loadPersistedLastReadInitial,
  loadPersistedRoomsLastRead,
} from './chatPanelProtocolStorage';
import { chatReadOrderMs, isChatReadOrderPoisoned } from './chatReceiveOrder';
import { computeChannelUnreadCounts, filterRegularChatMessages } from './chatUnreadCounts';
import { type ChatWatermarkAuditEntry, getChatWatermarkAuditSnapshot } from './chatWatermarkAudit';
import { type CoiMemorySnapshot, getCoiMemorySnapshot } from './coiMemorySampler';
import {
  buildConnectionTraceForSnapshot,
  type ConnectionTraceSnapshot,
} from './connectionTroubleshooter';
import {
  type DebugSnapshotMeshcoreRadioContext,
  getDebugSnapshotMeshcoreRadioContext,
  isMeshcoreFloodFullyUnscoped,
} from './debugSnapshotMeshcoreContext';
import {
  type DebugSnapshotMeshtasticChannelConfigSummary,
  type DebugSnapshotMeshtasticChannelPill,
  getDebugSnapshotMeshtasticContext,
  setDebugSnapshotMeshtasticContext,
} from './debugSnapshotMeshtasticContext';
import { getDebugSnapshotUiContext } from './debugSnapshotUiContext';
import { errLikeToLogString } from './errLikeToLogString';
import {
  resolveIdentityIdForProtocol,
  resolvePrimaryIdentityIdForProtocol,
} from './identityByProtocol';
import { type MemoryProfile, resolveMemoryProfile } from './memoryProfile';
import {
  fetchMeshcoreContactPathDiagnostics,
  type MeshcoreContactPathDiagnosticRow,
} from './meshcoreContactPathDiagnostics';
import { meshcoreRoomServerIdsFromNodes } from './meshcoreDbCacheHydration';
import { loadPersistedMeshcoreSelfNodeId } from './meshcoreLastSelfNodeId';
import { totalRoomsUnreadCount } from './meshcoreRoomsUnread';
import { getActiveMeshProfileHistoryIdentityId } from './meshProfiles/meshProfileHistoryIdentity';
import { getOfflineIdentityIdForProtocol } from './offlineProtocolIdentities';
import { parseStoredJson } from './parseStoredJson';
import { getProtocolRegistration } from './protocols/protocolRegistry';
import { getRendererTimingsSnapshot, type RendererTimingsSnapshot } from './rendererTimings';
import {
  buildReticulumDiagnosticSnapshotSync,
  fetchReticulumDiagnosticSnapshot,
  type ReticulumDiagnosticSidecarSnapshot,
} from './reticulum/reticulumDiagnosticSnapshot';
import { MEGA_MESH_NODE_THRESHOLD } from './sessionMemoryCaps';
import { getStoredMeshProtocol } from './storedMeshProtocol';
import { messageRecordsToChatMessages, nodeRecordToMeshNode } from './storeRecordAdapters';
import type { ChatMessage, IdentityId, MeshProtocol, MQTTStatus } from './types';
import { writeClipboardText } from './writeClipboardText';

export const DEBUG_SNAPSHOT_ID_LEGEND =
  'Ids prefixed offline-* are internal store keys for the pre-connect hydration slot. When sessionSummary.liveSession is true, the device is connected even if ids contain offline-.';

export interface DebugConnectionSnapshot {
  status: ConnectionStatus;
  mqttStatus: MQTTStatus;
  connectionType: string | null;
  myNodeNum: number;
  connectionLoss: boolean;
}

/** Whether the protocol has a live RF/MQTT session vs DB-hydrated-only store. */
export type DebugSessionState = 'live' | 'hydratedOnly' | 'empty';

export interface DebugSessionSummary {
  sessionState: DebugSessionState;
  liveSession: boolean;
  rfTransportConnected: boolean;
  mqttConnected: boolean;
  uiStoreIdentityId: IdentityId | null;
}

export interface DebugActiveTabSummary {
  protocol: MeshProtocol;
  uiStoreIdentityId: IdentityId | null;
  sessionState: DebugSessionState;
  liveSession: boolean;
}

export interface DebugIdentityBucketSnapshot {
  /** Internal pre-connect bucket id; often reused as the live session store key. */
  hydrationSlotId: IdentityId;
  /** Connected identity before offline fallback (may equal hydrationSlotId). */
  connectIdentityId: IdentityId | null;
  /** Identity bucket Chat / UI reads from. */
  uiStoreIdentityId: IdentityId | null;
  identitySplit: boolean;
  identityCount: number;
  primaryTransportStatuses: string[];
  sessionState: DebugSessionState;
  liveSession: boolean;
  rfTransportConnected: boolean;
  mqttConnected: boolean;
  /** True when live session uses the hydration slot id (connect === hydration); not disconnected. */
  hydrationSlotIsLiveSession: boolean;
  hydrationSlotMessageCount: number;
  connectMessageCount: number;
  uiStoreMessageCount: number;
  hydrationSlotNodeCount: number;
  connectNodeCount: number;
  uiStoreNodeCount: number;
  hydrationSlotNewestMessageTs: number | null;
  connectNewestMessageTs: number | null;
  uiStoreNewestMessageTs: number | null;
  lastReadWatermarkCount: number;
  /** Raw last-read map from localStorage (for badge triage; compare viewKey watermarks to newest inbound). */
  lastReadByViewKey: Record<string, number>;
  /** MeshCore one-time sanitize flag (`mesh-client:lastReadSanitized:meshcore`). */
  lastReadSanitizedFlag: string | null;
  /** Per-channel unread triage: watermark vs newest non-self inbound (top channels by volume). */
  channelLastReadTriage: DebugChannelLastReadTriageRow[];
  connection: DebugConnectionSnapshot | null;
  /** MeshCore Rooms badge triage (only populated for the meshcore bucket). */
  roomNodeCount?: number;
  roomMessageCount?: number;
  roomsUnreadEstimate?: number;
  orphanRoomMessageCount?: number;
  roomsLastReadKeyCount?: number;
}

/** Meshtastic bucket adds channel layout for inbound/outbound channel triage (no PSK). */
export interface DebugMeshtasticBucketSnapshot extends DebugIdentityBucketSnapshot {
  channelPills: DebugSnapshotMeshtasticChannelPill[];
  channelConfigsSummary: DebugSnapshotMeshtasticChannelConfigSummary[];
  mqttChannelKeyEntryCount: number | null;
  /** Main MQTTManager topic→slot map (no PSKs). */
  mqttChannelNameToIndex: Record<string, number> | null;
}

export interface DebugChannelLastReadTriageRow {
  viewKey: string;
  channelIndex: number;
  /** Raw value from `mesh-client:lastRead:protocol` localStorage. */
  lastReadWatermark: number;
  /** Sanitized watermark used for unread badge math (MeshCore only). */
  lastReadWatermarkEffective: number;
  newestInboundEffectiveTs: number | null;
  watermarkAheadOfNewestInboundMs: number | null;
  unreadEstimate: number;
  hasFuturePoisonInbound: boolean;
}

export type DebugSnapshotWarningCode =
  | 'identitySplit'
  | 'staleResolvedBucket'
  | 'chatPanelFrozen'
  | 'connectedNoPrimaryMessages'
  | 'windowHiddenOnChat'
  | 'lastReadSuppressesChannelUnread'
  | 'sidecarNotRunning'
  | 'meshcoreFloodUnscoped'
  | 'megaMeshScale';

export interface DebugSnapshotScaleSummary {
  nodesInMemory: number;
  /** Present on async export after cheap `db:countNodes`; omitted from sync builders. */
  nodesInDb?: number;
  peersInMemory: number;
  messagesInMemory: number;
  mapMarkersRendered: number;
  memoryProfile: MemoryProfile;
  virtualizingNodeList?: boolean;
}

export interface AnalyzeDebugSnapshotOptions {
  rendererTimings?: RendererTimingsSnapshot;
  scaleSummary?: DebugSnapshotScaleSummary;
}

export interface DebugReticulumSnapshot extends ReticulumDiagnosticSidecarSnapshot {
  bucket: DebugIdentityBucketSnapshot;
}

export interface DebugSnapshotWarning {
  code: DebugSnapshotWarningCode;
  protocol?: MeshProtocol;
  detail: string;
}

export interface DebugSnapshot {
  capturedAt: string;
  legend: string;
  /** Bounded connection trace per protocol; see `connectionTroubleshooter.ts`. Absent in older snapshots. */
  connectionTrace?: ConnectionTraceSnapshot;
  sessionSummary: {
    meshtastic: DebugSessionSummary;
    meshcore: DebugSessionSummary;
    meshcom: DebugSessionSummary;
    reticulum: DebugSessionSummary;
  };
  activeTab: DebugActiveTabSummary;
  storedProtocol: MeshProtocol;
  windowHidden: boolean;
  ui: ReturnType<typeof getDebugSnapshotUiContext>;
  meshtastic: DebugMeshtasticBucketSnapshot;
  meshcore: DebugIdentityBucketSnapshot;
  meshcom: DebugIdentityBucketSnapshot;
  /** MeshCore radio params, path hash mode, and flood scope (radio default + per-view). */
  meshcoreRadio: DebugSnapshotMeshcoreRadioContext;
  reticulum: DebugReticulumSnapshot;
  /** Main-process uptime / heartbeat age (export path only). */
  mainLiveness?: RendererLivenessSnapshot | null;
  /** Bounded renderer totals, separate from Node/main-process memory. */
  rendererMemory?: CoiMemorySnapshot;
  /** Bounded high-res duration samples (Support / developer export). */
  rendererTimings?: RendererTimingsSnapshot;
  /** Durable memory sample summary plus retention-bounded timestamped rows. */
  rendererMemoryDurable?: {
    count: number;
    firstAt: number | null;
    lastAt: number | null;
    minBytes: number | null;
    maxBytes: number | null;
    spanMs: number | null;
    samples: {
      capturedAt: number;
      bytes: number;
      source: 'user-agent' | 'renderer-process';
      appVersion: string | null;
      sessionId: string | null;
      jsHeapBytes: number | null;
      totalJsHeapBytes: number | null;
      domNodes: number | null;
      /** Count-only gauges for retained renderer collections (see memoryGaugeRegistry). */
      gauges: Record<string, number> | null;
    }[];
  } | null;
  /** Bounded recent chat read-watermark changes (metadata only, no message text). */
  chatWatermarkAudit?: ChatWatermarkAuditEntry[];
  /** MeshCore SQLite contact hops + best path history bytes (redacted pubkeys). */
  meshcoreContactPathDiagnostics?: MeshcoreContactPathDiagnosticRow[];
  /** Export-time in-memory scale counts (Support / developer bundles). */
  scaleSummary?: DebugSnapshotScaleSummary;
  warnings: DebugSnapshotWarning[];
}

function newestMessageTimestamp(identityId: IdentityId | null): number | null {
  if (!identityId) return null;
  const bucket = useMessageStore.getState().messages[identityId];
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
  if (!bucket) return null;
  let max = 0;
  for (const row of Object.values(bucket)) {
    if (row.timestamp > max) max = row.timestamp;
  }
  return max > 0 ? max : null;
}

function loadLastReadByViewKey(protocol: MeshProtocol): Record<string, number> {
  return loadPersistedLastReadInitial(protocol);
}

function loadLastReadSanitizedFlag(protocol: MeshProtocol): string | null {
  if (protocol !== 'meshcore') return null;
  return localStorage.getItem('mesh-client:lastReadSanitized:meshcore');
}

function listChatMessagesForIdentity(identityId: IdentityId | null): ChatMessage[] {
  if (!identityId) return [];
  const bucket = useMessageStore.getState().messages[identityId];
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- Runtime guard protects external or callback-mutated state.
  if (!bucket) return [];
  return messageRecordsToChatMessages(Object.values(bucket));
}

function buildChannelLastReadTriage(
  protocol: MeshProtocol,
  identityId: IdentityId | null,
  persistedLastRead: Readonly<Record<string, number>>,
  ownNodeId: number,
): DebugChannelLastReadTriageRow[] {
  const nowMs = Date.now();
  const ownNodeIds = ownNodeId > 0 ? new Set([ownNodeId]) : new Set<number>();
  const messages = listChatMessagesForIdentity(identityId);
  const sanitizedLastRead =
    protocol === 'meshcore' ? getSanitizedMeshcoreChatLastRead(messages) : persistedLastRead;
  const unreadByChannel = computeChannelUnreadCounts(
    messages,
    sanitizedLastRead,
    ownNodeIds,
    protocol,
    nowMs,
  );

  const volumeByChannel = new Map<number, number>();
  const regular = filterRegularChatMessages(messages, protocol);
  for (const msg of regular) {
    if (msg.channel < 0 || msg.to) continue;
    volumeByChannel.set(msg.channel, (volumeByChannel.get(msg.channel) ?? 0) + 1);
  }

  const topChannels = [...volumeByChannel.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([ch]) => ch);

  const rows: DebugChannelLastReadTriageRow[] = [];
  for (const channelIndex of topChannels) {
    const viewKey = `ch:${channelIndex}`;
    const lastReadWatermark = persistedLastRead[viewKey] ?? 0;
    const lastReadWatermarkEffective = sanitizedLastRead[viewKey] ?? 0;
    let newestInboundEffectiveTs: number | null = null;
    let hasFuturePoisonInbound = false;
    for (const msg of regular) {
      if (msg.channel !== channelIndex) continue;
      if (ownNodeIds.has(msg.sender_id)) continue;
      if (msg.to) continue;
      if (msg.isHistory) continue;
      if (isChatReadOrderPoisoned(msg, nowMs)) {
        hasFuturePoisonInbound = true;
        continue;
      }
      const ts = chatReadOrderMs(msg, nowMs);
      if (newestInboundEffectiveTs == null || ts > newestInboundEffectiveTs) {
        newestInboundEffectiveTs = ts;
      }
    }
    rows.push({
      viewKey,
      channelIndex,
      lastReadWatermark,
      lastReadWatermarkEffective,
      newestInboundEffectiveTs,
      watermarkAheadOfNewestInboundMs:
        newestInboundEffectiveTs != null && lastReadWatermark >= newestInboundEffectiveTs
          ? lastReadWatermark - newestInboundEffectiveTs
          : null,
      unreadEstimate: unreadByChannel.get(channelIndex) ?? 0,
      hasFuturePoisonInbound,
    });
  }
  return rows;
}

function countLastReadWatermarks(protocol: MeshProtocol): number {
  const raw = localStorage.getItem(lastReadStorageKey(protocol));
  if (!raw) return 0;
  const parsed = parseStoredJson<unknown>(raw, 'debugSnapshot lastRead');
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return Object.keys(parsed).length;
  }
  return 0;
}

function countIdentitiesForProtocol(
  identities: ReturnType<typeof useIdentityStore.getState>['identities'],
  protocol: MeshProtocol,
): number {
  return Object.values(identities).filter((i) => i.protocol.type === protocol).length;
}

function countNodeRecordsForProtocols(protocols: ReadonlySet<MeshProtocol>): number {
  const { identities } = useIdentityStore.getState();
  const nodes = useNodeStore.getState().nodes;
  let total = 0;
  for (const [identityId, identity] of Object.entries(identities)) {
    const protocolType = identity.protocol.type as MeshProtocol;
    if (!protocols.has(protocolType)) continue;
    total += Object.keys(nodes[identityId] ?? {}).length;
  }
  return total;
}

function countAllMessagesInMemory(): number {
  const messages = useMessageStore.getState().messages;
  let total = 0;
  for (const bucket of Object.values(messages)) {
    total += Object.keys(bucket).length;
  }
  return total;
}

function inferVirtualizingNodeList(): boolean | undefined {
  const ui = getDebugSnapshotUiContext();
  if (ui.activePanelIndex !== NODES_PANEL_INDEX) return undefined;
  const { identities, activeIdentityId } = useIdentityStore.getState();
  const uiStoreIdentityId = resolveIdentityIdForProtocol(
    identities,
    activeIdentityId,
    ui.activeProtocol,
  );
  if (!uiStoreIdentityId) return undefined;
  const count = Object.keys(useNodeStore.getState().nodes[uiStoreIdentityId] ?? {}).length;
  return count > 100;
}

/** Cheap in-memory counts for export-time Support triage. */
export function buildDebugSnapshotScaleSummary(): DebugSnapshotScaleSummary {
  const ui = getDebugSnapshotUiContext();
  const summary: DebugSnapshotScaleSummary = {
    nodesInMemory: countNodeRecordsForProtocols(new Set(['meshtastic', 'meshcore', 'meshcom'])),
    peersInMemory: countNodeRecordsForProtocols(new Set(['reticulum'])),
    messagesInMemory: countAllMessagesInMemory(),
    mapMarkersRendered: ui.mapMarkersRendered ?? 0,
    memoryProfile: resolveMemoryProfile(),
  };
  const virtualizingNodeList = ui.virtualizingNodeList ?? inferVirtualizingNodeList();
  if (virtualizingNodeList !== undefined) {
    summary.virtualizingNodeList = virtualizingNodeList;
  }
  return summary;
}

function buildConnectionSnapshot(
  uiStoreIdentityId: IdentityId | null,
): DebugConnectionSnapshot | null {
  if (!uiStoreIdentityId) return null;
  const conn = getConnection(uiStoreIdentityId);
  if (!conn) return null;
  return {
    status: conn.status,
    mqttStatus: conn.mqttStatus,
    connectionType: conn.connectionType,
    myNodeNum: conn.myNodeNum,
    connectionLoss: conn.connectionLoss ?? false,
  };
}

function deriveSessionFields(
  hydrationSlotId: IdentityId,
  connectIdentityId: IdentityId | null,
  primaryTransportStatuses: string[],
  connection: DebugConnectionSnapshot | null,
  hydrationSlotMessageCount: number,
): Pick<
  DebugIdentityBucketSnapshot,
  | 'sessionState'
  | 'liveSession'
  | 'rfTransportConnected'
  | 'mqttConnected'
  | 'hydrationSlotIsLiveSession'
> {
  const rfTransportConnected = primaryTransportStatuses.includes('connected');
  const mqttConnected = connection?.mqttStatus === 'connected';
  const rfConfigured =
    connection?.status === 'configured' ||
    connection?.status === 'connected' ||
    connection?.status === 'connecting';
  const liveSession = rfTransportConnected || mqttConnected || rfConfigured;
  let sessionState: DebugSessionState = 'empty';
  if (liveSession) sessionState = 'live';
  else if (hydrationSlotMessageCount > 0) sessionState = 'hydratedOnly';
  return {
    sessionState,
    liveSession,
    rfTransportConnected,
    mqttConnected,
    hydrationSlotIsLiveSession: Boolean(
      connectIdentityId && connectIdentityId === hydrationSlotId && liveSession,
    ),
  };
}

function toSessionSummary(bucket: DebugIdentityBucketSnapshot): DebugSessionSummary {
  return {
    sessionState: bucket.sessionState,
    liveSession: bucket.liveSession,
    rfTransportConnected: bucket.rfTransportConnected,
    mqttConnected: bucket.mqttConnected,
    uiStoreIdentityId: bucket.uiStoreIdentityId,
  };
}

function buildProtocolBucketSnapshot(protocol: MeshProtocol): DebugIdentityBucketSnapshot {
  const { identities, activeIdentityId } = useIdentityStore.getState();
  const hydrationSlotId =
    protocol === 'meshtastic' || protocol === 'meshcore'
      ? getActiveMeshProfileHistoryIdentityId(protocol)
      : getOfflineIdentityIdForProtocol(protocol);
  const connectIdentityId = resolvePrimaryIdentityIdForProtocol(
    identities,
    activeIdentityId,
    protocol,
  );
  const uiStoreIdentityId = resolveIdentityIdForProtocol(identities, activeIdentityId, protocol);
  const messages = useMessageStore.getState().messages;
  const nodes = useNodeStore.getState().nodes;
  const connectRec = connectIdentityId ? identities[connectIdentityId] : undefined;
  const hydrationSlotMessageCount = Object.keys(messages[hydrationSlotId] ?? {}).length;
  const connection = buildConnectionSnapshot(uiStoreIdentityId);
  const primaryTransportStatuses = connectRec?.transports.map((t) => t.status) ?? [];
  const lastReadByViewKey = loadLastReadByViewKey(protocol);
  const ownNodeId = connection?.myNodeNum ?? 0;
  const roomsTriage = getProtocolRegistration(protocol)?.capabilities.hasRoomServersPanel
    ? buildMeshcoreRoomsTriage(uiStoreIdentityId, ownNodeId)
    : undefined;

  return {
    hydrationSlotId,
    connectIdentityId,
    uiStoreIdentityId,
    identitySplit: Boolean(
      connectIdentityId && uiStoreIdentityId && connectIdentityId !== uiStoreIdentityId,
    ),
    identityCount: countIdentitiesForProtocol(identities, protocol),
    primaryTransportStatuses,
    ...deriveSessionFields(
      hydrationSlotId,
      connectIdentityId,
      primaryTransportStatuses,
      connection,
      hydrationSlotMessageCount,
    ),
    hydrationSlotMessageCount,
    connectMessageCount: connectIdentityId
      ? Object.keys(messages[connectIdentityId] ?? {}).length
      : 0,
    uiStoreMessageCount: uiStoreIdentityId
      ? Object.keys(messages[uiStoreIdentityId] ?? {}).length
      : 0,
    hydrationSlotNodeCount: Object.keys(nodes[hydrationSlotId] ?? {}).length,
    connectNodeCount: connectIdentityId ? Object.keys(nodes[connectIdentityId] ?? {}).length : 0,
    uiStoreNodeCount: uiStoreIdentityId ? Object.keys(nodes[uiStoreIdentityId] ?? {}).length : 0,
    hydrationSlotNewestMessageTs: newestMessageTimestamp(hydrationSlotId),
    connectNewestMessageTs: newestMessageTimestamp(connectIdentityId),
    uiStoreNewestMessageTs: newestMessageTimestamp(uiStoreIdentityId),
    lastReadWatermarkCount: countLastReadWatermarks(protocol),
    lastReadByViewKey,
    lastReadSanitizedFlag: loadLastReadSanitizedFlag(protocol),
    channelLastReadTriage: buildChannelLastReadTriage(
      protocol,
      uiStoreIdentityId,
      lastReadByViewKey,
      ownNodeId,
    ),
    connection,
    ...roomsTriage,
  };
}

function buildMeshcoreRoomsTriage(
  uiStoreIdentityId: IdentityId | null,
  connectionOwnNodeId: number,
): Pick<
  DebugIdentityBucketSnapshot,
  | 'roomNodeCount'
  | 'roomMessageCount'
  | 'roomsUnreadEstimate'
  | 'orphanRoomMessageCount'
  | 'roomsLastReadKeyCount'
> {
  const chatMessages = listChatMessagesForIdentity(uiStoreIdentityId);
  const nodeBucket = uiStoreIdentityId
    ? useNodeStore.getState().nodes[uiStoreIdentityId]
    : undefined;
  const meshNodes = nodeBucket ? Object.values(nodeBucket).map((r) => nodeRecordToMeshNode(r)) : [];
  const knownRoomIds = meshcoreRoomServerIdsFromNodes(meshNodes);
  const selfId = connectionOwnNodeId > 0 ? connectionOwnNodeId : loadPersistedMeshcoreSelfNodeId();
  const ownNodeIds = new Set(selfId > 0 ? [selfId] : []);
  let roomMessageCount = 0;
  let orphanRoomMessageCount = 0;
  for (const msg of chatMessages) {
    if (!isMeshcoreRoomChatMessage(msg)) continue;
    roomMessageCount += 1;
    const roomId = msg.roomServerId ?? msg.to;
    if (roomId == null || !knownRoomIds.has(roomId)) orphanRoomMessageCount += 1;
  }
  const roomsLastRead = getSanitizedMeshcoreRoomsLastRead(chatMessages);
  return {
    roomNodeCount: knownRoomIds.size,
    roomMessageCount,
    roomsUnreadEstimate: totalRoomsUnreadCount(
      chatMessages,
      roomsLastRead,
      ownNodeIds,
      undefined,
      knownRoomIds,
    ),
    orphanRoomMessageCount,
    roomsLastReadKeyCount: Object.keys(loadPersistedRoomsLastRead()).length,
  };
}

function analyzeProtocolBucket(
  protocol: MeshProtocol,
  bucket: DebugIdentityBucketSnapshot,
): DebugSnapshotWarning[] {
  const warnings: DebugSnapshotWarning[] = [];
  const connected = bucket.primaryTransportStatuses.includes('connected');

  if (bucket.identitySplit && connected) {
    warnings.push({
      code: 'identitySplit',
      protocol,
      detail: `UI store ${bucket.uiStoreIdentityId} differs from connect identity ${bucket.connectIdentityId} while transport is connected`,
    });
  }

  if (
    bucket.connectIdentityId &&
    bucket.uiStoreIdentityId &&
    bucket.connectIdentityId !== bucket.uiStoreIdentityId &&
    bucket.connectNewestMessageTs != null &&
    bucket.hydrationSlotNewestMessageTs != null &&
    bucket.connectNewestMessageTs > bucket.hydrationSlotNewestMessageTs
  ) {
    warnings.push({
      code: 'staleResolvedBucket',
      protocol,
      detail: 'Connect identity has newer messages than hydration slot but UI reads hydration slot',
    });
  }

  if (connected && bucket.connectMessageCount === 0 && bucket.hydrationSlotMessageCount > 0) {
    warnings.push({
      code: 'connectedNoPrimaryMessages',
      protocol,
      detail: 'Connect identity store empty while hydration slot has messages',
    });
  }

  for (const row of bucket.channelLastReadTriage) {
    if (
      row.watermarkAheadOfNewestInboundMs != null &&
      row.watermarkAheadOfNewestInboundMs > 0 &&
      row.unreadEstimate === 0
    ) {
      warnings.push({
        code: 'lastReadSuppressesChannelUnread',
        protocol,
        detail: `${row.viewKey} lastRead watermark is ${row.watermarkAheadOfNewestInboundMs}ms ahead of newest inbound; unread badge likely suppressed`,
      });
    }
    if (row.hasFuturePoisonInbound) {
      warnings.push({
        code: 'lastReadSuppressesChannelUnread',
        protocol,
        detail: `${row.viewKey} has future-dated inbound messages (RTC skew); last-read watermarks may be unreliable until clamped`,
      });
    }
  }

  return warnings;
}

function analyzeReticulumSnapshot(reticulum: DebugReticulumSnapshot): DebugSnapshotWarning[] {
  const warnings = analyzeProtocolBucket('reticulum', reticulum.bucket);
  const identityConfigured = reticulum.stack?.identityStatus?.configured === true;
  const hasLocalData =
    reticulum.bucket.hydrationSlotMessageCount > 0 || reticulum.bucket.uiStoreMessageCount > 0;
  const expectsSidecar = identityConfigured || hasLocalData || reticulum.bucket.liveSession;

  if (reticulum.sidecarStatusKnown !== false && !reticulum.sidecar.running && expectsSidecar) {
    warnings.push({
      code: 'sidecarNotRunning',
      protocol: 'reticulum',
      detail: reticulum.sidecar.lastError ?? 'Reticulum sidecar is not running',
    });
  }

  return warnings;
}

function buildReticulumSnapshot(
  sidecarSnapshot: ReticulumDiagnosticSidecarSnapshot,
): DebugReticulumSnapshot {
  return {
    bucket: buildProtocolBucketSnapshot('reticulum'),
    ...sidecarSnapshot,
  };
}

function activeTabSummaryForProtocol(
  protocol: MeshProtocol,
  snap: Pick<DebugSnapshot, 'meshtastic' | 'meshcore' | 'meshcom' | 'reticulum'>,
): DebugActiveTabSummary {
  const bucket =
    protocol === 'reticulum'
      ? snap.reticulum.bucket
      : protocol === 'meshcore'
        ? snap.meshcore
        : protocol === 'meshcom'
          ? snap.meshcom
          : snap.meshtastic;
  return {
    protocol,
    uiStoreIdentityId: bucket.uiStoreIdentityId,
    sessionState: bucket.sessionState,
    liveSession: bucket.liveSession,
  };
}

function buildMeshtasticBucketSnapshot(): DebugMeshtasticBucketSnapshot {
  const base = buildProtocolBucketSnapshot('meshtastic');
  const channelCtx = getDebugSnapshotMeshtasticContext();
  return {
    ...base,
    channelPills: channelCtx.channelPills,
    channelConfigsSummary: channelCtx.channelConfigsSummary,
    mqttChannelKeyEntryCount: channelCtx.mqttChannelKeyEntryCount,
    mqttChannelNameToIndex: channelCtx.mqttChannelNameToIndex,
  };
}

function buildDebugSnapshotBase(
  reticulumSidecar: ReticulumDiagnosticSidecarSnapshot,
): Omit<DebugSnapshot, 'warnings'> {
  const meshtastic = buildMeshtasticBucketSnapshot();
  const meshcore = buildProtocolBucketSnapshot('meshcore');
  const meshcom = buildProtocolBucketSnapshot('meshcom');
  const reticulum = buildReticulumSnapshot(reticulumSidecar);
  const ui = getDebugSnapshotUiContext();
  const storedProtocol = getStoredMeshProtocol();

  return {
    capturedAt: new Date().toISOString(),
    legend: DEBUG_SNAPSHOT_ID_LEGEND,
    connectionTrace: buildConnectionTraceForSnapshot(
      useConnectionDiagnosticsStore.getState().byProtocol,
    ),
    sessionSummary: {
      meshtastic: toSessionSummary(meshtastic),
      meshcore: toSessionSummary(meshcore),
      meshcom: toSessionSummary(meshcom),
      reticulum: toSessionSummary(reticulum.bucket),
    },
    activeTab: activeTabSummaryForProtocol(ui.activeProtocol, {
      meshtastic,
      meshcore,
      meshcom,
      reticulum,
    }),
    storedProtocol,
    windowHidden: typeof document !== 'undefined' ? document.hidden : false,
    ui,
    meshtastic,
    meshcore,
    meshcom,
    meshcoreRadio: getDebugSnapshotMeshcoreRadioContext(),
    reticulum,
  };
}

/** Pure triage helper — flags common stuck-chat / UI failure signatures. */
export function analyzeDebugSnapshot(
  snap: Omit<DebugSnapshot, 'warnings'>,
  opts?: AnalyzeDebugSnapshotOptions,
): DebugSnapshotWarning[] {
  const warnings: DebugSnapshotWarning[] = [
    ...analyzeProtocolBucket('meshtastic', snap.meshtastic),
    ...analyzeProtocolBucket('meshcore', snap.meshcore),
    ...analyzeProtocolBucket('meshcom', snap.meshcom),
    ...analyzeReticulumSnapshot(snap.reticulum),
  ];

  const { ui } = snap;
  if (
    (snap.storedProtocol === 'meshcore' || ui.activeProtocol === 'meshcore') &&
    isMeshcoreFloodFullyUnscoped(snap.meshcoreRadio)
  ) {
    warnings.push({
      code: 'meshcoreFloodUnscoped',
      protocol: 'meshcore',
      detail:
        'No MeshCore flood scope set (radio default empty, no per-view named scope); floods are unscoped and may be dropped by region-restricted repeaters',
    });
  }

  if (
    ui.chatPanelFrozen &&
    ui.frozenMessageCount != null &&
    ui.frozenMessageCount < ui.liveResolvedMessageCount
  ) {
    warnings.push({
      code: 'chatPanelFrozen',
      detail: `Chat panel frozen with ${ui.frozenMessageCount} messages but live store has ${ui.liveResolvedMessageCount}`,
    });
  }

  if (snap.windowHidden && ui.activePanelIndex === 1) {
    warnings.push({
      code: 'windowHiddenOnChat',
      detail: 'Window hidden while Chat panel is active',
    });
  }

  const scaleSummary = opts?.scaleSummary;
  const timings = opts?.rendererTimings;
  if (
    scaleSummary &&
    scaleSummary.nodesInMemory > MEGA_MESH_NODE_THRESHOLD &&
    timings?.samples.some((sample) => sample.name === 'longTask')
  ) {
    warnings.push({
      code: 'megaMeshScale',
      detail: `In-memory node count ${scaleSummary.nodesInMemory} exceeds mega-mesh threshold and long tasks were recorded`,
    });
  }

  return warnings;
}

export interface BuildDebugSnapshotOptions {
  /**
   * Live sidecar status from the main process. When present, snapshot warnings can truthfully
   * evaluate Reticulum sidecar health without doing the full async proxy fetch.
   */
  reticulumSidecarStatus?: ReticulumSidecarStatus;
}

/** Renderer-side support snapshot (sync — sidecar APIs omitted; use buildDebugSnapshotAsync for exports). */
export function buildDebugSnapshot(opts?: BuildDebugSnapshotOptions): DebugSnapshot {
  const sidecarSnapshot = buildReticulumDiagnosticSnapshotSync();
  if (opts?.reticulumSidecarStatus) {
    sidecarSnapshot.sidecar = opts.reticulumSidecarStatus;
    sidecarSnapshot.sidecarStatusKnown = true;
  }
  const base = buildDebugSnapshotBase(sidecarSnapshot);
  return {
    ...base,
    warnings: analyzeDebugSnapshot(base),
  };
}

/** Full support snapshot including live Reticulum sidecar state for GitHub/developer bundles. */
export async function buildDebugSnapshotAsync(): Promise<DebugSnapshot> {
  const reticulumSidecar = await fetchReticulumDiagnosticSnapshot();
  try {
    const map = await window.electronAPI.mqtt.getChannelNameToIndex();
    setDebugSnapshotMeshtasticContext({ mqttChannelNameToIndex: map });
  } catch (e: unknown) {
    console.warn(
      'mcL0817 [debugSnapshot] mqtt.getChannelNameToIndex failed ' + errLikeToLogString(e),
    );
  }
  let mainLiveness: RendererLivenessSnapshot | null = null;
  try {
    mainLiveness = await window.electronAPI.app.getRendererLiveness();
  } catch (e: unknown) {
    console.warn('mcL0818 [debugSnapshot] getRendererLiveness failed ' + errLikeToLogString(e));
  }
  let rendererMemoryDurable: DebugSnapshot['rendererMemoryDurable'] = null;
  try {
    rendererMemoryDurable = await window.electronAPI.db.getRendererMemorySampleSummary();
  } catch (e: unknown) {
    console.warn(
      'mcL0819 [debugSnapshot] getRendererMemorySampleSummary failed ' + errLikeToLogString(e),
    );
  }
  const base = buildDebugSnapshotBase(reticulumSidecar);
  const activeProtocolIsMeshcore =
    base.ui.activeProtocol === 'meshcore' || base.storedProtocol === 'meshcore';
  const meshcoreContactPathDiagnostics = await fetchMeshcoreContactPathDiagnostics({
    activeProtocolIsMeshcore,
  });
  const cappedMemoryDurable = capRendererMemoryDurableSamples(rendererMemoryDurable);
  const rendererTimings = getRendererTimingsSnapshot();
  const scaleSummary = buildDebugSnapshotScaleSummary();
  try {
    const nodesInDb = await window.electronAPI.db.countNodes();
    if (typeof nodesInDb === 'number' && Number.isFinite(nodesInDb)) {
      scaleSummary.nodesInDb = nodesInDb;
    }
  } catch (e: unknown) {
    console.debug('[debugSnapshot] countNodes failed ' + errLikeToLogString(e));
  }
  return {
    ...base,
    mainLiveness,
    rendererMemory: getCoiMemorySnapshot(),
    rendererTimings,
    rendererMemoryDurable: cappedMemoryDurable,
    chatWatermarkAudit: getChatWatermarkAuditSnapshot(),
    meshcoreContactPathDiagnostics,
    scaleSummary,
    warnings: analyzeDebugSnapshot(base, { rendererTimings, scaleSummary }),
  };
}

/** Compact JSON for zip/clipboard exports — pretty-print wasted ~30% on large contact dumps. */
export function serializeDebugSnapshotForExport(snap: DebugSnapshot): string {
  return JSON.stringify(snap);
}

const MAX_RENDERER_MEMORY_DURABLE_SAMPLES = 96;

/** Cap exported sample rows only — preserve durable.count / firstAt / lastAt / min/max / spanMs. */
export function capRendererMemoryDurableSamples(
  durable: DebugSnapshot['rendererMemoryDurable'],
): DebugSnapshot['rendererMemoryDurable'] {
  if (!durable || durable.samples.length <= MAX_RENDERER_MEMORY_DURABLE_SAMPLES) return durable;
  const samples = durable.samples.slice(-MAX_RENDERER_MEMORY_DURABLE_SAMPLES);
  return { ...durable, samples };
}

export async function copyDebugSnapshotToClipboard(): Promise<boolean> {
  const text = serializeDebugSnapshotForExport(await buildDebugSnapshotAsync());
  await writeClipboardText(text);
  return true;
}
