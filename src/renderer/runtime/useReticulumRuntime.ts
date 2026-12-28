import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { sanitizeLogMessage } from '@/main/sanitize-log-message';
import { pushAppToast } from '@/renderer/components/Toast';
import {
  applyRncpReceiveDestShareFromLxmf,
  rncpReceiveDestShareSavedToastMessage,
} from '@/renderer/lib/applyRncpReceiveDestShare';
import {
  isReticulumAutoResendOnAnnounceEnabled,
  isReticulumAutostartEnabled,
  isRrcUnreadAllRoomMessagesEnabled,
} from '@/renderer/lib/appSettingsStorage';
import { BatchedRingBufferAppender } from '@/renderer/lib/batchedRingBufferAppender';
import { requestChatOutboxDrain } from '@/renderer/lib/chatOutboxDrain';
import { loadMutedViews } from '@/renderer/lib/chatPanelProtocolStorage';
import {
  buildReticulumDiagnosticRows,
  mergeReticulumDiagnosticRows,
  shouldEmitAnnounceBusPressure,
} from '@/renderer/lib/diagnostics/ReticulumDiagnosticEngine';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import i18n from '@/renderer/lib/i18n';
import { asAppTranslationKey } from '@/renderer/lib/i18nKeys';
import { flushNodeWrites } from '@/renderer/lib/ingest/coalescedNodeWrites';
import {
  ingestReticulumLxmfPayloadWithSideEffects,
  isReticulumLxmfSenderBlocked,
  type ReticulumLxmfPayload,
} from '@/renderer/lib/ingest/reticulumIngest';
import { handleRrcMecpInbound } from '@/renderer/lib/mecp/rrcMecpInbound';
import {
  MAX_RAW_PACKET_LOG_ENTRIES,
  type ReticulumRawPacketEntry,
} from '@/renderer/lib/rawPacketLogConstants';
import { scheduleRrcSessionStatusReconcile } from '@/renderer/lib/reconcileRrcSessionsFromSnapshot';
import { measureRendererTiming, measureRendererTimingAsync } from '@/renderer/lib/rendererTimings';
import { announceDestinationHashes } from '@/renderer/lib/reticulum/announceDestinationHashes';
import {
  applyReticulumOutboundDeliveryStatus,
  flushPendingReticulumOutboundDeliveryStatus,
} from '@/renderer/lib/reticulum/applyReticulumOutboundDeliveryStatus';
import { catchUpRecentInboundLxmf as runInboundLxmfCatchUp } from '@/renderer/lib/reticulum/catchUpRecentInboundLxmf';
import {
  resolveReticulumOutboundViaFromPath,
  reticulumViaToMessageTransport,
} from '@/renderer/lib/reticulum/classifyReticulumVia';
import { clearReticulumInterfaceIssuesForOnlineInterfaces } from '@/renderer/lib/reticulum/clearReticulumInterfaceIssuesForOnlineInterfaces';
import { clearReticulumSessionStores } from '@/renderer/lib/reticulum/clearReticulumSessionStores';
import {
  resolveReticulumDestinationHash,
  reticulumHashToNodeId,
} from '@/renderer/lib/reticulum/destHash';
import { extractLxmfPayloadFromSendResponse } from '@/renderer/lib/reticulum/lxmfSendResponse';
import {
  markStaleReticulumOutboundInStore,
  markStaleReticulumOutboundMessages,
  RETICULUM_STALE_OUTBOUND_MS,
} from '@/renderer/lib/reticulum/markStaleReticulumOutbound';
import { queueStatusEqual } from '@/renderer/lib/reticulum/queueStatusEqual';
import { resendFailedReticulumForDestination } from '@/renderer/lib/reticulum/resendFailedReticulumForDestination';
import {
  getHotReticulumPeerInterface,
  recordReticulumPeerInterfaceSamplesFromPeersUpdated,
} from '@/renderer/lib/reticulum/reticulumAnnounceIfaceAttribution';
import { cacheReticulumInboundAttachments } from '@/renderer/lib/reticulum/reticulumAttachmentCache';
import { cacheReticulumInboundAudio } from '@/renderer/lib/reticulum/reticulumAudioAttachmentCache';
import {
  isReticulumProtocolVisible,
  RETICULUM_BACKGROUND_RESUME_COALESCE_MS,
  scaleReticulumBackgroundIntervalMs,
  shouldRunReticulumExpensiveBackgroundWork,
  shouldRunReticulumForegroundResumeRefresh,
} from '@/renderer/lib/reticulum/reticulumBackgroundPollGate';
import { isReticulumBleRnodeInterfaceRow } from '@/renderer/lib/reticulum/reticulumBleAdapterConflict';
import {
  prepareReticulumBleRnodeConnect,
  releaseReticulumBleRnodeConnect,
} from '@/renderer/lib/reticulum/reticulumBleAdapterLease';
import {
  getReticulumBleBondDesyncActive,
  setReticulumBleBondDesyncActive,
} from '@/renderer/lib/reticulum/reticulumBleBondDesync';
import {
  beginReticulumBleConnectGrace,
  getReticulumBleConnectGraceExpiresAt,
} from '@/renderer/lib/reticulum/reticulumBleConnectGrace';
import { fetchReticulumConfigAudit } from '@/renderer/lib/reticulum/reticulumConfigAudit';
import { RETICULUM_CONFIGURED_EVENT } from '@/renderer/lib/reticulum/reticulumConfiguredEvent';
import {
  buildReticulumContactNodeSlice,
  contactNodeSliceUnchanged,
} from '@/renderer/lib/reticulum/reticulumContactNodeSlice';
import { maybeNotifyInboundGamesChallenge } from '@/renderer/lib/reticulum/reticulumGamesNotifications';
import { refreshGamesSessions } from '@/renderer/lib/reticulum/reticulumGamesSession';
import {
  advanceReticulumInboundCatchUpWatermark,
  getReticulumInboundLxmfDiagnostics,
  noteReticulumEventsLagged,
  noteReticulumInboundCatchUp,
} from '@/renderer/lib/reticulum/reticulumInboundLxmfDiagnostics';
import { fetchReticulumInstanceStatus } from '@/renderer/lib/reticulum/reticulumInstanceStatus';
import {
  isReticulumIpcSendTimeout,
  withReticulumIpcSendDeadline,
} from '@/renderer/lib/reticulum/reticulumIpcDeadline';
import {
  clearLinkTimeoutDestProcessed,
  markLinkTimeoutDestProcessed,
  shouldSkipLinkTimeoutDest,
} from '@/renderer/lib/reticulum/reticulumLinkTimeoutBridgeDedup';
import { collectReticulumInterfaceAlerts } from '@/renderer/lib/reticulum/reticulumLocalInterfaceHealth';
import {
  logReticulumInterfaceStateEvent,
  logReticulumLocalInterfaceHealthChanges,
} from '@/renderer/lib/reticulum/reticulumLocalInterfaceLogging';
import {
  pickReticulumLocalHealthPollMs,
  RETICULUM_LOCAL_HEALTH_POLL_MS,
  scheduleReticulumLocalInterfaceBurst,
} from '@/renderer/lib/reticulum/reticulumLocalInterfaceRefresh';
import {
  isReticulumManualStackStopSuppress,
  setReticulumManualStackStopSuppress,
} from '@/renderer/lib/reticulum/reticulumManualStackStopSuppress';
import {
  failReticulumSendingOutboundToDestHash,
  shouldApplyLinkDeliveryTimeoutFailureBridge,
} from '@/renderer/lib/reticulum/reticulumOutboundFailureBridge';
import { shouldDeletePriorReticulumOutboundHash } from '@/renderer/lib/reticulum/reticulumOutboundRetry';
import { readReticulumPropagationMode } from '@/renderer/lib/reticulum/reticulumPropagationMode';
import {
  applyPropagationSyncEvent,
  normalizePropagationSyncProgress,
  RETICULUM_PROPAGATION_SYNC_STALL_MS,
} from '@/renderer/lib/reticulum/reticulumPropagationSync';
import { reticulumProxyErrorToI18nKey } from '@/renderer/lib/reticulum/reticulumProxyErrorHumanize';
import { reticulumWireRowToEntry } from '@/renderer/lib/reticulum/reticulumRawPacketLog';
import {
  resolveReticulumSelfFullLabel,
  resolveReticulumSelfHeaderLabel,
} from '@/renderer/lib/reticulum/reticulumSelfNodeLabel';
import { createReticulumSidecarDiagnosticsFeed } from '@/renderer/lib/reticulum/reticulumSidecarDiagnosticsFeed';
import { reticulumSidecarProblemNeedsAttention } from '@/renderer/lib/reticulum/reticulumSidecarIssues';
import {
  peersUpdatedRequiresFullRefresh,
  RETICULUM_PEER_REFRESH_STORM_COALESCE_MS,
  reticulumSidecarEventRefreshActions,
  scheduleLeadingTrailingRefresh,
  scheduleTrailingOnlyRefresh,
} from '@/renderer/lib/reticulum/reticulumSidecarPeerRefreshEvents';
import {
  fetchReticulumIdentityStatus,
  fetchReticulumInterfacesWithObservation,
  fetchReticulumSerialPorts,
  getCachedReticulumEffectivePrimaryLocalSerialInterfaceId,
  invalidateReticulumInterfacesCache,
  isReticulumSidecarRateLimitError,
  type ReticulumSidecarInterfaceRow,
} from '@/renderer/lib/reticulum/reticulumSidecarReads';
import { parseReticulumStackSettingsPayload } from '@/renderer/lib/reticulum/reticulumStackSettings';
import { aggregateReticulumLocalRfTxQueue } from '@/renderer/lib/reticulum/reticulumTxQueueAggregate';
import { useReticulumPropagationAutoSync } from '@/renderer/lib/reticulum/useReticulumPropagationAutoSync';
import { persistReticulumSelfLxmfHash } from '@/renderer/lib/reticulumLastSelfLxmfHash';
import { reconcileRncpListenerFromSidecar } from '@/renderer/lib/rncpListenerApply';
import {
  commitRncpLxmfControlHandled,
  releaseRncpLxmfControlHandled,
  resolveRncpLxmfControlMessageHash,
  takeRncpLxmfControlRetryAllowed,
  tryMarkRncpLxmfControlHandled,
  tryReserveRncpLxmfControlHandled,
} from '@/renderer/lib/rncpLxmfControlSideEffectDedup';
import { consumeRncpReceiveDestSharePending } from '@/renderer/lib/rncpReceiveDestSharePending';
import { isBlockedRrcInbound } from '@/renderer/lib/rrcBlocklist';
import { applyRrcDirectMessageRoom } from '@/renderer/lib/rrcDirectMessageRoute';
import {
  clearRrcHubAutoJoinBackoff,
  isRrcAutoJoinBackoffWorthyReason,
  recordRrcHubAutoJoinFailure,
} from '@/renderer/lib/rrcHubAutoJoinBackoff';
import { parseRrcHubLimits } from '@/renderer/lib/rrcHubLimits';
import { isRrcRoomMuted, resolveRrcAlertType } from '@/renderer/lib/rrcMention';
import {
  resolveRrcHubScopedNoticeRoom,
  resolveRrcInboundChatRoom,
  shouldDropEmptyRrcInbound,
} from '@/renderer/lib/rrcMessageDisplay';
import { applyRrcWhoInboundNotice } from '@/renderer/lib/rrcWhoInbound';
import {
  LARGE_MESH_NODE_THRESHOLD,
  MEGA_MESH_FULL_PEER_REFRESH_MAX_AGE_MS,
  MEGA_MESH_NODE_THRESHOLD,
} from '@/renderer/lib/sessionMemoryCaps';
import {
  registerReticulumSession,
  type ReticulumRestartOptions,
} from '@/renderer/lib/sessions/reticulumSession';
import {
  nodeRecordBucketToMeshNodeMap,
  reticulumDbRowToMessageRecord,
} from '@/renderer/lib/storeRecordAdapters';
import {
  getVisibleMeshProtocol,
  subscribeVisibleMeshProtocol,
} from '@/renderer/lib/visibleMeshProtocolStore';
import {
  recordConnectionFailure,
  recordConnectionTraceEvent,
} from '@/renderer/stores/connectionDiagnosticsStore';
import {
  type ReticulumIdentityStatus,
  useReticulumIdentityStore,
} from '@/renderer/stores/reticulumIdentityStore';
import { useReticulumPropagationStore } from '@/renderer/stores/reticulumPropagationStore';
import { useReticulumStampActivityStore } from '@/renderer/stores/reticulumStampActivityStore';
import type { ReticulumSidecarEvent, ReticulumWirePacketRow } from '@/shared/reticulum-types';
import { RETICULUM_INTERFACE_ISSUE_ALERT_STALE_MS } from '@/shared/reticulum-types';
import {
  lxmfBodyContainsRncpRequestEnable,
  parseRncpReceiveDestShare,
} from '@/shared/rncpRequestEnable';
import type { RrcHubInfo } from '@/shared/rrc-types';
import { touch } from '@/shared/touch';
import { parseVoiceAudioRequest } from '@/shared/voice-types';

import { getIdentityIdForProtocol } from '../lib/identityByProtocol';
import { getOfflineIdentityIdForProtocol } from '../lib/offlineProtocolIdentities';
import { decodeF32LeBase64 } from '../lib/reticulumVoiceAudio';
import { handleReticulumVoiceTerminal } from '../lib/reticulumVoiceSession';
import { resolveRrcInvoluntaryPartBannerKey } from '../lib/rrcInvoluntaryPartBanner';
import {
  isRrcJoinInfoNotice,
  isRrcModerationLanguage,
  parseRrcListNotice,
  parseRrcTopicNotice,
} from '../lib/rrcNoticeParsers';
import { rrcRoomsMatch } from '../lib/rrcRoomName';
import type { DeviceState } from '../lib/types';
import { useBlockStore } from '../stores/blockStore';
import { setConnection, useConnectionStore } from '../stores/connectionStore';
import { useDiagnosticsStore } from '../stores/diagnosticsStore';
import { useIdentityStore } from '../stores/identityStore';
import {
  mergeMessageRecordsFromDbForIdentity,
  renameMessageId,
  replaceMessageRecordsForIdentity,
  updateMessageStatus,
  useMessageStore,
} from '../stores/messageStore';
import { upsertNodeRecord, useNodeStore } from '../stores/nodeStore';
import { useNomadNetworkStore } from '../stores/nomadNetworkStore';
import { useNomadPageViewerStore } from '../stores/nomadPageViewerStore';
import {
  normalizeRmapDiscoveryRows,
  useReticulumDiscoveryMapStore,
} from '../stores/reticulumDiscoveryMapStore';
import { useReticulumGamesStore } from '../stores/reticulumGamesStore';
import {
  parseAnnounceActivityRows,
  setReticulumAnnounceBusPressureActive,
  useReticulumIdentityActivityStore,
} from '../stores/reticulumIdentityActivityStore';
import { useReticulumPacketStore } from '../stores/reticulumPacketStore';
import {
  applyReticulumAnnounceReceivedOptimistic,
  applyReticulumPeersUpdatedPatches,
  refreshReticulumPeersFromSidecar,
  RETICULUM_PEER_REFRESH_MS,
  reticulumHashForNodeId,
  reticulumSelfIdentityToNodeRecord,
  useReticulumPeerStore,
} from '../stores/reticulumPeerStore';
import { useReticulumVoiceStore } from '../stores/reticulumVoiceStore';
import { useRncpEnableRequestStore } from '../stores/rncpEnableRequestStore';
import { useRncpTransferStore } from '../stores/rncpTransferStore';
import { useRngitStore } from '../stores/rngitStore';
import { useRnshSessionStore } from '../stores/rnshSessionStore';
import { useRrcHubHostStore } from '../stores/rrcHubHostStore';
import { useRrcHubStore } from '../stores/rrcHubStore';
import { RRC_HUB_STREAM_ROOM, useRrcSessionStore } from '../stores/rrcSessionStore';
import type { ProtocolRuntime } from './protocolRuntime';

/** Safety poll interval when the path table is large (>2k peers). */
const RETICULUM_PEER_REFRESH_LARGE_MS = 120_000;
/** Periodic inbound LXMF ring catch-up (same cadence at all mesh sizes). */
const RETICULUM_INBOUND_LXMF_CATCHUP_MS = 60_000;

const INITIAL_STATE: DeviceState = {
  status: 'disconnected',
  myNodeNum: 0,
  connectionType: null,
};

/**
 * Read the room/hub context an RRC WS event should apply to: the explicit `hub_dest_hash` from
 * the event payload, or — for legacy events that omit it — the currently focused hub's mirror.
 */
function resolveRrcHubView(hubHash: string | undefined): {
  hub: string | null;
  activeRoom: string | null;
  partIntentRooms: Set<string>;
  status: string | null;
} {
  const s = useRrcSessionStore.getState();
  if (!hubHash) {
    return {
      hub: s.focusedHubHash,
      activeRoom: s.activeRoom,
      partIntentRooms: s.partIntentRooms,
      status: s.status,
    };
  }
  const hub = hubHash.toLowerCase();
  const session = s.sessionsByHub.get(hub);
  return {
    hub,
    activeRoom: session?.activeRoom ?? null,
    partIntentRooms: session?.partIntentRooms ?? new Set<string>(),
    status: session?.status ?? null,
  };
}

export type ReticulumRuntime = ReturnType<typeof useReticulumRuntime>;

type RrcInboundKind = 'msg' | 'notice' | 'action' | 'error' | 'system';
type RrcSessionState = ReturnType<typeof useRrcSessionStore.getState>;

/** Chunked `/list` directory replies open/append/replace/close the listed-rooms directory. */
function applyRrcListDirectoryNotice({
  body,
  hubDestHash,
  session,
}: {
  body: string;
  hubDestHash?: string;
  session: RrcSessionState;
}): void {
  const listed = parseRrcListNotice(body);
  if (listed?.action === 'begin') {
    session.beginListedRoomsDirectory(hubDestHash);
  } else if (listed?.action === 'replace') {
    session.setListedRooms(listed.rooms, hubDestHash);
  } else if (listed?.action === 'append') {
    if (session.isListedRoomsDirectoryOpen(hubDestHash)) {
      session.appendListedRooms(listed.rooms, hubDestHash);
    }
  } else if (listed?.action === 'end') {
    session.endListedRoomsDirectory(hubDestHash);
  } else if (session.isListedRoomsDirectoryOpen(hubDestHash) && !/^[ \t]/.test(body)) {
    // Non-directory notice (join-info, /who, greeting) closes chunked /list.
    session.endListedRoomsDirectory(hubDestHash);
  }
}

/** Room topic and join-info membership; join-info may arrive without a usable JOINED list. */
function applyRrcTopicAndJoinMembership({
  body,
  hubDestHash,
  session,
}: {
  body: string;
  hubDestHash?: string;
  session: RrcSessionState;
}): void {
  const topic = parseRrcTopicNotice(body);
  if (topic) session.setRoomTopic(topic.room, topic.topic || null, hubDestHash);
  // Never treat synthetic `[hub]` / `@dm` names as hub JOIN targets.
  if (!isRrcJoinInfoNotice(body) || !topic) return;
  if (topic.room.startsWith('[') || topic.room.startsWith('@')) return;
  session.roomJoined(topic.room, undefined, hubDestHash);
  // When actor JOINED with full roster is dropped (oversize MDU), join-info still means we are
  // in-room — seed ourselves so the nicklist is not blank.
  const selfHash = session.localIdentityHash;
  if (selfHash && selfHash.length >= 8) {
    session.mergeRoomMembers(
      topic.room,
      [{ identity_hash: selfHash, nickname: session.nickname || null }],
      'merge',
      hubDestHash,
    );
  }
}

function resolveRrcWhoInbound({
  body,
  hubDestHash,
  session,
}: {
  body: string;
  hubDestHash?: string;
  session: RrcSessionState;
}): ReturnType<typeof applyRrcWhoInboundNotice> {
  const hubKey = hubDestHash?.toLowerCase();
  const hubSession = hubKey ? session.sessionsByHub.get(hubKey) : undefined;
  // Materialize Map.keys() — one-shot iterators must not be re-walked.
  const joinedRooms = hubDestHash
    ? [...(hubSession?.rooms.keys() ?? [])]
    : [...session.rooms.keys()];
  return applyRrcWhoInboundNotice(body, joinedRooms, {
    hubDestHash,
    mergeRoomMembers: (whoRoom, members, mode, hub) => {
      session.mergeRoomMembers(whoRoom, members, mode, hub);
    },
    consumeWhoTranscriptSlot: (whoRoom, hub) => session.consumeWhoTranscriptSlot(whoRoom, hub),
    clearWhoReplyPending: (whoRoom, hub) => {
      session.clearWhoReplyPending(whoRoom, hub);
    },
  });
}

/**
 * Route an inbound RRC message to its transcript room and apply NOTICE side effects.
 * Returns `null` when the message must be dropped instead of rendered.
 */
function applyRrcInboundRoomRouting({
  body,
  roomHint,
  kind,
  isDirect,
  hubDestHash,
  view,
  session,
  room: initialRoom,
}: {
  body: string;
  roomHint?: string;
  kind: RrcInboundKind;
  isDirect: boolean;
  hubDestHash?: string;
  view: ReturnType<typeof resolveRrcHubView>;
  session: RrcSessionState;
  room: string;
}): string | null {
  let room = initialRoom;
  if (kind === 'notice') {
    applyRrcListDirectoryNotice({ body, hubDestHash, session });
    const whoResult = resolveRrcWhoInbound({ body, hubDestHash, session });
    applyRrcTopicAndJoinMembership({ body, hubDestHash, session });
    if (isRrcModerationLanguage(body)) {
      // Reserve kick/ban banner copy for moderation notices; transcript keeps hub text.
      session.setModerationBanner('rrc.moderation.removedFromRoom', hubDestHash);
    }
    // Unmatched / nicklist-only `/who` must not reach addMessage or [hub] persistence.
    if (whoResult.action === 'unjoined' || whoResult.action === 'nicklist-only') return null;
    if (whoResult.action === 'transcript') {
      room = whoResult.room;
    } else if (!isDirect) {
      // Hub-global slash replies (/list, usage, not authorized) use empty K_ROOM.
      room = resolveRrcHubScopedNoticeRoom(roomHint, view.activeRoom);
    }
  } else if ((kind === 'error' || kind === 'system') && !isDirect) {
    room = resolveRrcHubScopedNoticeRoom(roomHint, view.activeRoom);
  }
  return room;
}

interface RrcMessagePayload {
  id?: string;
  room?: string;
  kind?: string;
  body?: string;
  sender_hash?: string | null;
  nickname?: string | null;
  timestamp?: number;
  hub_dest_hash?: string | null;
  dst_hash?: string | null;
  react_to?: string | null;
  react_op?: number | null;
}

function normalizeRrcInboundKind(kind?: string): RrcInboundKind {
  return kind === 'notice' || kind === 'action' || kind === 'error' || kind === 'system'
    ? kind
    : 'msg';
}

function resolveRrcInboundMessageRoom({
  p,
  session,
  view,
  hubDestHash,
  isDirect,
}: {
  p: RrcMessagePayload;
  session: RrcSessionState;
  view: ReturnType<typeof resolveRrcHubView>;
  hubDestHash?: string;
  isDirect: boolean;
}): string {
  if (!isDirect) return resolveRrcInboundChatRoom(typeof p.room === 'string' ? p.room : undefined);
  return applyRrcDirectMessageRoom({
    dst_hash: typeof p.dst_hash === 'string' ? p.dst_hash : null,
    sender_hash: typeof p.sender_hash === 'string' ? p.sender_hash : null,
    nickname: typeof p.nickname === 'string' ? p.nickname : null,
    localIdentityHash: session.localIdentityHash,
    hubDestHash,
    fallbackRoom: view.activeRoom ?? RRC_HUB_STREAM_ROOM,
    openDm: (peer, hub, openOpts) => {
      session.openDm(peer, hub, openOpts);
    },
  });
}

/** Room chat reveals senders even before `/who` returns a roster. */
function mergeRrcOpportunisticSender({
  p,
  kind,
  isDirect,
  room,
  hubDestHash,
  session,
}: {
  p: RrcMessagePayload;
  kind: RrcInboundKind;
  isDirect: boolean;
  room: string;
  hubDestHash?: string;
  session: RrcSessionState;
}): void {
  if (kind !== 'msg' && kind !== 'action') return;
  if (isDirect) return;
  if (typeof p.sender_hash !== 'string' || p.sender_hash.length < 8) return;
  if (room.startsWith('[') || room.startsWith('@')) return;
  session.mergeRoomMembers(
    room,
    [
      {
        identity_hash: p.sender_hash.toLowerCase(),
        nickname: typeof p.nickname === 'string' ? p.nickname : null,
      },
    ],
    'merge',
    hubDestHash,
  );
}

function deliverRrcInboundMessage({
  p,
  body,
  kind,
  isDirect,
  room,
  hubDestHash,
  view,
  session,
}: {
  p: RrcMessagePayload;
  body: string;
  kind: RrcInboundKind;
  isDirect: boolean;
  room: string;
  hubDestHash?: string;
  view: ReturnType<typeof resolveRrcHubView>;
  session: RrcSessionState;
}): void {
  const messageId = typeof p.id === 'string' ? p.id : `rrc-${Date.now()}`;
  session.addMessage(
    {
      id: messageId,
      room,
      kind,
      body,
      sender_hash: p.sender_hash,
      nickname: p.nickname,
      timestamp: typeof p.timestamp === 'number' ? p.timestamp : Date.now(),
      dst_hash: p.dst_hash,
      ...(typeof p.react_to === 'string' ? { react_to: p.react_to } : {}),
      ...(typeof p.react_op === 'number' ? { react_op: p.react_op } : {}),
    },
    {
      bumpUnread:
        Boolean(view.hub) &&
        resolveRrcAlertType({
          msg: { body, room, kind, dst_hash: p.dst_hash, react_to: p.react_to },
          nickname: session.nickname,
          notifyMode: isRrcUnreadAllRoomMessagesEnabled() ? 'all' : 'mentions',
          muted: isRrcRoomMuted(view.hub!, room, loadMutedViews('reticulum')),
        }) != null,
      hubDestHash,
    },
  );
  // MECP in RRC rooms is not on messageStore — bridge into incidents / rebroadcast.
  // Prefer resolved session hub (view.hub) when the event omits hub_dest_hash.
  const mecpHub =
    typeof view.hub === 'string' && view.hub.length >= 8
      ? view.hub
      : typeof hubDestHash === 'string' && hubDestHash.length >= 8
        ? hubDestHash
        : null;
  if (kind !== 'msg' || isDirect || !mecpHub) return;
  void handleRrcMecpInbound({
    messageId,
    body,
    room,
    hubDestHash: mecpHub,
    senderHash: typeof p.sender_hash === 'string' ? p.sender_hash : null,
    nickname: typeof p.nickname === 'string' ? p.nickname : null,
    localIdentityHash: session.localIdentityHash,
    localNickname: session.nickname,
    timestampMs: typeof p.timestamp === 'number' ? p.timestamp : Date.now(),
  }).catch((err: unknown) => {
    console.warn('mcL1373 [useReticulumRuntime] RRC MECP inbound failed', err);
  });
}

/** Edge-triggered mirror of sidecar status into connectionDiagnosticsStore (one runtime mounted). */
const reticulumSidecarDiagnosticsFeed = createReticulumSidecarDiagnosticsFeed();

export function useReticulumRuntime(): ProtocolRuntime {
  const identityId =
    useIdentityStore(() => getIdentityIdForProtocol('reticulum')) ??
    getOfflineIdentityIdForProtocol('reticulum');
  const [state, setState] = useState<DeviceState>(INITIAL_STATE);
  useReticulumPropagationAutoSync(state.status === 'configured');
  const [selfLxmfHash, setSelfLxmfHash] = useState<string | null>(null);
  const [rawPackets, setRawPackets] = useState<ReticulumRawPacketEntry[]>([]);
  const [queueStatus, setQueueStatusState] = useState<ProtocolRuntime['queueStatus']>(null);
  const [localInterfaceNeedsAttention, setLocalInterfaceNeedsAttention] = useState(false);
  /** Sidecar issue or shared-instance conflict banner is showing on Connection (Device ZapOff). */
  const [sidecarIssueNeedsAttention, setSidecarIssueNeedsAttention] = useState(false);
  /** Latest attention flags for the visibility listener without restarting its resume timer. */
  const localInterfaceNeedsAttentionRef = useRef(localInterfaceNeedsAttention);
  const sidecarIssueNeedsAttentionRef = useRef(sidecarIssueNeedsAttention);
  const lastQueueStatusRef = useRef<ProtocolRuntime['queueStatus']>(null);
  const setQueueStatus = useCallback((next: ProtocolRuntime['queueStatus']) => {
    if (queueStatusEqual(lastQueueStatusRef.current, next)) return;
    lastQueueStatusRef.current = next;
    setQueueStatusState(next);
  }, []);
  const rawPacketAppenderRef = useRef<BatchedRingBufferAppender<ReticulumRawPacketEntry> | null>(
    null,
  );
  rawPacketAppenderRef.current ??= new BatchedRingBufferAppender(
    setRawPackets,
    MAX_RAW_PACKET_LOG_ENTRIES,
  );
  const unsubEventRef = useRef<(() => void) | null>(null);
  const unsubVoiceAudioRef = useRef<(() => void) | null>(null);
  const connectRef = useRef<((opts?: { reuseIfRunning?: boolean }) => Promise<void>) | null>(null);
  const restartStackRef = useRef<((opts?: ReticulumRestartOptions) => Promise<void>) | null>(null);
  /** sendMessage is defined below the event handler; announce auto-resend calls it via ref. */
  const sendMessageRef = useRef<
    ((text: string, to: number | string, replyToHash?: string, pendingId?: string) => void) | null
  >(null);
  const connectInFlightRef = useRef(false);
  const connectInFlightDoneRef = useRef<Promise<void> | null>(null);
  const restartInFlightRef = useRef<{
    promise: Promise<void>;
    generation: number;
    suppressAnnounces: boolean;
  } | null>(null);
  const suppressReconnectRef = useRef(false);
  /** Set on power-suspend when an enabled BLE RNode was configured — wake must not reuseIfRunning. */
  const powerSuspendHadBleRnodeRef = useRef(false);
  /**
   * True once this recovery episode has run releaseGattBleCentral + scan-lease hold.
   * Distinct from {@link getReticulumBleBondDesyncActive}: `BleLtkDesync` can set the
   * shared flag before `onStatus` arrives, which must not skip the hold setup.
   * Exclusive LoRa GATT dispose is only for bleBondRemoved / LTK desync recovery — not
   * while a healthy BLE RNode is online (that blocked MeshCore/Meshtastic BLE coexistence).
   */
  const bondRecoveryHoldAppliedRef = useRef(false);
  /**
   * Bumped when bond recovery clears / disconnect / teardown so a stale recovery IIFE
   * cannot reacquire the Reticulum scan lease after release.
   */
  const bondRecoveryGenerationRef = useRef(0);
  /**
   * Bumped on every power-suspend so a `connect()` flight started before an earlier suspend
   * (and still in flight when a *later* suspend/resume pair fires) can detect it has been
   * superseded and skip finalizing a stale "configured" state. Independent of `suppressReconnectRef`
   * (B1's sticky user-disconnect): that flag decides whether to reconnect at all; this one decides
   * whether an already-in-flight connect's result is still safe to apply.
   */
  const resumeGenerationRef = useRef(0);
  /** Bumped on disconnect/teardown so delayed interface refreshes cannot stamp stale queueStatus. */
  const queueRefreshGenerationRef = useRef(0);
  /** Bumped on sidecar stop and disconnect so an in-flight instance-status read cannot re-arm attention. */
  const sidecarLifecycleGenerationRef = useRef(0);
  const sidecarDiagnosticsSyncSeqRef = useRef(0);
  /** Reconcile attention when the sidecar alert's 5-minute stale window expires. */
  const sidecarAlertExpiryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Last pushed interfaceIssueAlert signature (detects clears, not only new alerts). */
  const lastSidecarIssueAlertSigRef = useRef<string>('null');
  const peerRefreshDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const backgroundResumeDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const diagnosticsRefreshDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const localInterfaceBurstCancelRef = useRef<(() => void) | null>(null);
  const localInterfacePollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * Replaces any pending interface poll with an immediate tick (resume path).
   * Pass `skipDiagnostics` when the resume refresh already ran diagnostics.
   */
  const rearmLocalInterfacePollRef = useRef<
    ((opts?: { skipDiagnostics?: boolean }) => void) | null
  >(null);
  const stateRef = useRef(state);
  const localInterfacesRef = useRef<ReticulumSidecarInterfaceRow[]>([]);
  const processedLinkTimeoutDestsRef = useRef(new Set<string>());
  /** Defer link-timeout failure bridge until first propagation store refresh completes. */
  const propagationHydratedForBridgeRef = useRef(false);
  /** Bumped on identity change / tearDown / disconnect to abort stale bridge IIFEs. */
  const linkTimeoutBridgeGenerationRef = useRef(0);
  const identityIdRef = useRef(identityId);
  const selfLxmfHashRef = useRef<string | null>(selfLxmfHash);
  const nodeStoreSlice = useNodeStore((s) => (identityId ? s.nodes[identityId] : undefined));

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    localInterfaceNeedsAttentionRef.current = localInterfaceNeedsAttention;
    sidecarIssueNeedsAttentionRef.current = sidecarIssueNeedsAttention;
  }, [localInterfaceNeedsAttention, sidecarIssueNeedsAttention]);

  useLayoutEffect(() => {
    identityIdRef.current = identityId;
  }, [identityId]);

  useLayoutEffect(() => {
    selfLxmfHashRef.current = selfLxmfHash;
  }, [selfLxmfHash]);

  useEffect(() => {
    processedLinkTimeoutDestsRef.current.clear();
    propagationHydratedForBridgeRef.current = false;
    linkTimeoutBridgeGenerationRef.current += 1;
  }, [identityId]);

  const selfNodeId = useMemo(
    () => (selfLxmfHash ? reticulumHashToNodeId(selfLxmfHash) : null),
    [selfLxmfHash],
  );

  const nodes = useMemo(() => nodeRecordBucketToMeshNodeMap(nodeStoreSlice), [nodeStoreSlice]);

  const syncConnectionStore = useCallback(
    (patch: Partial<DeviceState>) => {
      if (!identityId) return;
      setConnection(identityId, {
        status: patch.status,
        myNodeNum: patch.myNodeNum ?? selfNodeId ?? 0,
        connectionType: patch.connectionType,
      });
    },
    [identityId, selfNodeId],
  );

  const applyContactNodesFromStore = useCallback(() => {
    const activeIdentityId = identityIdRef.current;
    if (!activeIdentityId) return;
    const liveSelfHash =
      selfLxmfHashRef.current ?? useReticulumIdentityStore.getState().identity?.lxmf_hash ?? null;
    const liveSelfNodeId = liveSelfHash ? reticulumHashToNodeId(liveSelfHash) : selfNodeId;
    measureRendererTiming('reticulumApplyContacts', () => {
      const dismissed = useReticulumPeerStore.getState().dismissedContactHashes;
      const { contacts, history } = useReticulumPeerStore.getState();
      const priorNodes = useNodeStore.getState().nodes[activeIdentityId] ?? {};
      const nextSlice = buildReticulumContactNodeSlice({
        contacts: contacts.values(),
        history: history.values(),
        dismissed,
        prior: priorNodes,
        selfNodeId: liveSelfNodeId,
      });
      // One setState: drop stale path-table peers and merge Contacts/History (avoids a double AppContent render).
      useNodeStore.setState((s) => {
        const prior = s.nodes[activeIdentityId] ?? {};
        if (contactNodeSliceUnchanged(prior, nextSlice)) return s;
        return { nodes: { ...s.nodes, [activeIdentityId]: nextSlice } };
      });
    });
  }, [selfNodeId]);

  const refreshContactsFromSidecar = useCallback(
    async (opts?: { forceRefresh?: boolean; skipNomad?: boolean }) => {
      const generation = resumeGenerationRef.current;
      await measureRendererTimingAsync('reticulumRefresh:peers', () =>
        refreshReticulumPeersFromSidecar(opts),
      );
      // Disconnect clears the peer store while this fetch is in flight.
      if (resumeGenerationRef.current !== generation) return;
      applyContactNodesFromStore();
    },
    [applyContactNodesFromStore],
  );

  const refreshContactsFromSidecarForced = useCallback(async () => {
    await refreshContactsFromSidecar({ forceRefresh: true });
  }, [refreshContactsFromSidecar]);

  const refreshContactsFromSidecarSoft = useCallback(async () => {
    await refreshContactsFromSidecar();
  }, [refreshContactsFromSidecar]);

  const syncSelfNodeFromIdentityStatus = useCallback(
    (lxmfHash: string, displayName: string | null) => {
      if (!identityId) return;
      const record = reticulumSelfIdentityToNodeRecord(lxmfHash, displayName);
      const existing = useNodeStore.getState().nodes[identityId]?.[record.nodeId];
      if (existing) {
        upsertNodeRecord(identityId, {
          ...existing,
          reticulumDestinationHash: record.reticulumDestinationHash,
          longName: record.longName,
          shortName: record.shortName,
        });
        return;
      }
      upsertNodeRecord(identityId, record);
    },
    [identityId],
  );

  const applyIdentityStatusToStores = useCallback(
    (status: {
      configured: boolean;
      lxmfHash: string | null;
      displayName: string | null;
      identityHash?: string | null;
    }) => {
      if (!status.lxmfHash) return null;
      const existing = useReticulumIdentityStore.getState().identity;
      const nextIdentity: ReticulumIdentityStatus = {
        configured: status.configured,
        identity_hash: status.identityHash?.trim() || existing?.identity_hash || '',
        lxmf_hash: status.lxmfHash,
        display_name: status.displayName,
      };
      useReticulumIdentityStore.getState().setIdentity(nextIdentity);
      selfLxmfHashRef.current = status.lxmfHash;
      setSelfLxmfHash(status.lxmfHash);
      persistReticulumSelfLxmfHash(status.lxmfHash);
      syncSelfNodeFromIdentityStatus(status.lxmfHash, status.displayName);
      return status.lxmfHash;
    },
    [syncSelfNodeFromIdentityStatus],
  );

  const refreshIdentityFromSidecar = useCallback(async (): Promise<string | null> => {
    const status = await fetchReticulumIdentityStatus();
    return applyIdentityStatusToStores(status);
  }, [applyIdentityStatusToStores]);

  /**
   * Refresh local identity display name into Zustand stores only.
   * Avoid React setState here — this is polled from an effect.
   */
  const refreshSelfNodeDisplayNameFromSidecar = useCallback(async () => {
    if (!identityId || !selfLxmfHash) return;
    const status = await fetchReticulumIdentityStatus();
    if (!status.lxmfHash) return;
    const existing = useReticulumIdentityStore.getState().identity;
    useReticulumIdentityStore.getState().setIdentity({
      configured: status.configured,
      identity_hash: status.identityHash?.trim() || existing?.identity_hash || '',
      lxmf_hash: status.lxmfHash,
      display_name: status.displayName,
    });
    syncSelfNodeFromIdentityStatus(status.lxmfHash, status.displayName);
  }, [identityId, selfLxmfHash, syncSelfNodeFromIdentityStatus]);

  const refreshLocalInterfacesFromSidecar = useCallback(async () => {
    // Monotonic request id: only the latest refresh may write attention / queue / ref.
    // On failure we do not write — existing attention is preserved.
    const generation = ++queueRefreshGenerationRef.current;
    const [interfaceObservation, osSerialPorts] = await Promise.all([
      fetchReticulumInterfacesWithObservation(),
      fetchReticulumSerialPorts(),
    ]);
    const interfaces = interfaceObservation.interfaces;
    const health = {
      interfaces,
      osSerialPorts,
      observedAtMs: interfaceObservation.observedAtMs,
      refreshGeneration: generation,
    };
    if (generation !== queueRefreshGenerationRef.current) {
      return health;
    }
    localInterfacesRef.current = interfaces;
    const onlineNames = logReticulumLocalInterfaceHealthChanges(interfaces, osSerialPorts);
    if (onlineNames.length > 0 && interfaceObservation.observedAtMs != null) {
      void clearReticulumInterfaceIssuesForOnlineInterfaces(
        onlineNames,
        interfaceObservation.observedAtMs,
      );
    }
    setQueueStatus(aggregateReticulumLocalRfTxQueue(interfaces));
    const bleConnectGraceExpiresAt = getReticulumBleConnectGraceExpiresAt();
    setLocalInterfaceNeedsAttention(
      collectReticulumInterfaceAlerts(interfaces, osSerialPorts, {
        bleConnectGraceExpiresAt,
        now: Date.now(),
      }).length > 0,
    );
    return health;
  }, [setQueueStatus]);

  const syncDiagnosticsFromSidecar = useCallback(
    async (prefetchedHealth?: Awaited<ReturnType<typeof refreshLocalInterfacesFromSidecar>>) => {
      // Captured before any await: a stop/disconnect (generation) or a newer sync (sequence)
      // during the diagnostics bundle or instance-status read makes this sync's attention stale.
      const lifecycleGeneration = sidecarLifecycleGenerationRef.current;
      const syncSequence = ++sidecarDiagnosticsSyncSeqRef.current;
      const isCurrentAttentionSync = () =>
        lifecycleGeneration === sidecarLifecycleGenerationRef.current &&
        syncSequence === sidecarDiagnosticsSyncSeqRef.current;
      await measureRendererTimingAsync('reticulumRefresh:diagnostics', async () => {
        try {
          // Mirror sidecar errors / hung-sidecar detection into the shared connection trace as soon
          // as status arrives: the proxied reads below reject while the helper is down, which is
          // exactly when `lastError` is set.
          const statusPromise = window.electronAPI.reticulum.getStatus().then((status) => {
            reticulumSidecarDiagnosticsFeed.observe(status);
            return status;
          });
          const [snapshot, health, auditIssues, sidecarStatus, stackRaw] = await Promise.all([
            window.electronAPI.reticulum.proxyGet('/api/v1/diagnostics') as Promise<
              Parameters<typeof buildReticulumDiagnosticRows>[0]
            >,
            prefetchedHealth
              ? Promise.resolve(prefetchedHealth)
              : refreshLocalInterfacesFromSidecar(),
            fetchReticulumConfigAudit().catch((e: unknown) => {
              console.debug('[useReticulumRuntime] config audit failed ' + String(e));
              return [];
            }),
            statusPromise,
            window.electronAPI.reticulum.proxyGet('/api/v1/stack/settings').catch((e: unknown) => {
              console.debug('[renderer/runtime/useReticulumRuntime] catch:', e);
              return null;
            }),
          ]);
          // Superseded interface rows must not write attention or replace diagnostics.
          if (health.refreshGeneration !== queueRefreshGenerationRef.current) return;
          const { interfaces, osSerialPorts, observedAtMs } = health;
          if (!sidecarStatus.running) {
            if (isCurrentAttentionSync()) setSidecarIssueNeedsAttention(false);
          } else {
            // Failure keeps the last value: a missed read must not hide an active conflict.
            const instanceStatus = await fetchReticulumInstanceStatus().catch((e: unknown) => {
              console.debug('[useReticulumRuntime] instance status ' + errLikeToLogString(e));
              return null;
            });
            // Another refresh may have started while instance status was loading.
            if (health.refreshGeneration !== queueRefreshGenerationRef.current) return;
            // Stop/disconnect already cleared attention and a newer sync owns the result; drop stale replies.
            if (instanceStatus != null && isCurrentAttentionSync()) {
              setSidecarIssueNeedsAttention(
                reticulumSidecarProblemNeedsAttention({
                  alert: sidecarStatus.interfaceIssueAlert,
                  interfaces,
                  observedAtMs,
                  sharedInstanceConflict: instanceStatus.sharedInstanceConflict,
                }),
              );
            }
          }
          const liveSelfHash =
            selfLxmfHashRef.current ??
            useReticulumIdentityStore.getState().identity?.lxmf_hash ??
            null;
          const selfNodeId = liveSelfHash ? reticulumHashToNodeId(liveSelfHash) : 0;
          const shareInstanceEnabled =
            stackRaw != null ? parseReticulumStackSettingsPayload(stackRaw).share_instance : false;
          const propState = useReticulumPropagationStore.getState();
          const inboundLxmf = getReticulumInboundLxmfDiagnostics();
          const announcePressure = shouldEmitAnnounceBusPressure(snapshot.announce_ws, inboundLxmf);
          setReticulumAnnounceBusPressureActive(announcePressure);
          const rows = buildReticulumDiagnosticRows(snapshot, {
            selfNodeId,
            interfaces,
            osSerialPorts,
            auditIssues,
            autoBeaconAlert: sidecarStatus.autoBeaconAlert ?? null,
            interfaceIssueAlert: sidecarStatus.interfaceIssueAlert ?? null,
            stackFastFlapSuspected: sidecarStatus.stackFastFlapSuspected === true,
            shareInstanceEnabled,
            sidecarRunning: sidecarStatus.running,
            sidecarHealthy: sidecarStatus.healthy,
            sidecarUnhealthySince: sidecarStatus.unhealthySince,
            inboundLxmf,
            hotPeerInterface: getHotReticulumPeerInterface(),
            propagation: {
              syncActive: propState.sync.active,
              syncProgress: propState.sync.progress,
              lastSyncError: propState.lastSyncError,
              lastAttemptAt:
                propState.activePropagationSyncAttemptAt ?? propState.lastPropagationSyncAttemptAt,
            },
          });
          useDiagnosticsStore.setState((s) => ({
            diagnosticRows: mergeReticulumDiagnosticRows(s.diagnosticRows, rows),
          }));
        } catch (e) {
          console.debug('[useReticulumRuntime] diagnostics ' + errLikeToLogString(e));
        }
      });
    },
    [refreshLocalInterfacesFromSidecar],
  );

  const scheduleLocalInterfaceStatusBurst = useCallback(() => {
    localInterfaceBurstCancelRef.current?.();
    localInterfaceBurstCancelRef.current = scheduleReticulumLocalInterfaceBurst(() => {
      void refreshLocalInterfacesFromSidecar();
    });
  }, [refreshLocalInterfacesFromSidecar]);

  const scheduleFullPeerRefresh = useCallback(() => {
    if (!shouldRunReticulumExpensiveBackgroundWork()) return;
    const peerCount = useReticulumPeerStore.getState().peers.size;
    const onRefresh = () => {
      if (!shouldRunReticulumExpensiveBackgroundWork()) return;
      const currentPeerCount = useReticulumPeerStore.getState().peers.size;
      void refreshContactsFromSidecar({
        skipNomad: currentPeerCount > LARGE_MESH_NODE_THRESHOLD,
      }).catch((e: unknown) => {
        console.debug('[renderer/runtime/useReticulumRuntime] catch:', e);
      });
      if (isReticulumProtocolVisible()) {
        void syncDiagnosticsFromSidecar();
      }
    };
    if (peerCount > LARGE_MESH_NODE_THRESHOLD) {
      scheduleTrailingOnlyRefresh({
        timerRef: peerRefreshDebounceRef,
        onRefresh,
        coalesceMs: RETICULUM_PEER_REFRESH_STORM_COALESCE_MS,
      });
      return;
    }
    scheduleLeadingTrailingRefresh({
      timerRef: peerRefreshDebounceRef,
      onRefresh,
    });
  }, [refreshContactsFromSidecar, syncDiagnosticsFromSidecar]);

  const scheduleDebouncedDiagnosticsRefresh = useCallback(() => {
    // Off-protocol / hidden: skip; resume coalesce refreshes diagnostics once.
    if (!shouldRunReticulumExpensiveBackgroundWork()) return;
    if (getVisibleMeshProtocol() != null && getVisibleMeshProtocol() !== 'reticulum') return;
    if (diagnosticsRefreshDebounceRef.current) {
      clearTimeout(diagnosticsRefreshDebounceRef.current);
    }
    diagnosticsRefreshDebounceRef.current = setTimeout(() => {
      diagnosticsRefreshDebounceRef.current = null;
      void syncDiagnosticsFromSidecar();
    }, 2_000);
  }, [syncDiagnosticsFromSidecar]);

  // Refresh diagnostics when propagation sync starts/ends outside WS (startSync fail, stall cancel).
  useEffect(() => {
    let prevActive = useReticulumPropagationStore.getState().sync.active;
    let prevError = useReticulumPropagationStore.getState().lastSyncError;
    let stallRefreshTimer: ReturnType<typeof setTimeout> | null = null;
    const clearStallRefresh = () => {
      if (stallRefreshTimer) {
        clearTimeout(stallRefreshTimer);
        stallRefreshTimer = null;
      }
    };
    const unsub = useReticulumPropagationStore.subscribe((state) => {
      const activeChanged = state.sync.active !== prevActive;
      const errorChanged = state.lastSyncError !== prevError;
      if (state.sync.active && !prevActive) {
        clearStallRefresh();
        // Catch stuck/failing shortly after the establishing stall window.
        stallRefreshTimer = setTimeout(() => {
          stallRefreshTimer = null;
          scheduleDebouncedDiagnosticsRefresh();
        }, RETICULUM_PROPAGATION_SYNC_STALL_MS + 1_000);
      }
      if (!state.sync.active) {
        clearStallRefresh();
      }
      prevActive = state.sync.active;
      prevError = state.lastSyncError;
      if (activeChanged || errorChanged) {
        scheduleDebouncedDiagnosticsRefresh();
      }
    });
    return () => {
      clearStallRefresh();
      unsub();
    };
  }, [scheduleDebouncedDiagnosticsRefresh]);

  const appendRawPacket = useCallback((entry: ReticulumRawPacketEntry) => {
    rawPacketAppenderRef.current?.append(entry);
    useReticulumPacketStore.getState().appendPacket(entry);
  }, []);

  const hydrateRawPackets = useCallback(async () => {
    const generation = resumeGenerationRef.current;
    try {
      await useReticulumPacketStore.getState().hydrateFromSidecar();
      if (resumeGenerationRef.current !== generation) return;
      const fromStore = useReticulumPacketStore.getState().packets;
      setRawPackets(fromStore.slice(-MAX_RAW_PACKET_LOG_ENTRIES));
    } catch (e) {
      console.debug('[useReticulumRuntime] hydrate raw packets ' + errLikeToLogString(e));
    }
  }, []);

  const clearRawPackets = useCallback(async () => {
    rawPacketAppenderRef.current?.clearPending();
    setRawPackets([]);
    await useReticulumPacketStore.getState().clearSidecarBuffer();
  }, []);

  const ingestLxmfPayload = useCallback(
    // Uses live refs so WS ingest always sees fresh selfLxmfHash and identityId.
    (p: ReticulumLxmfPayload) => {
      const activeIdentityId = identityIdRef.current;
      if (!activeIdentityId) return;
      void (async () => {
        let attachmentPath: string | null = null;
        let attachments: Awaited<ReturnType<typeof cacheReticulumInboundAttachments>> | null = null;
        let attachmentKind: 'image' | 'audio' | undefined;
        let audioMode: number | null = null;
        // A blocked sender must not land attachment bytes on disk before the drop.
        const senderBlocked = isReticulumLxmfSenderBlocked(p.sender_hash);
        if (
          !senderBlocked &&
          p.direction !== 'outbound' &&
          (p.attachment?.data_base64 ||
            (Array.isArray(p.attachment?.attachments) && p.attachment.attachments.length > 0))
        ) {
          attachments = await cacheReticulumInboundAttachments(p.attachment);
          attachmentPath = attachments[0]?.path ?? null;
          if (attachmentPath) attachmentKind = 'image';
        } else if (!senderBlocked && p.audio?.data_base64) {
          // Cache inbound always. For outbound echoes, fill a path when the optimistic
          // row lost the race with an early Completes (rename used to drop pending path).
          const known = p.message_hash
            ? useMessageStore.getState().messages[activeIdentityId]?.[p.message_hash]
            : undefined;
          if (!known?.reticulumAttachmentPath) {
            attachmentPath = await cacheReticulumInboundAudio(p.audio);
            if (attachmentPath) {
              attachmentKind = 'audio';
              audioMode = p.audio.mode;
            }
          }
        }
        // A block that lands while attachment bytes are caching must still skip RNCP.
        const senderBlockedNow = isReticulumLxmfSenderBlocked(p.sender_hash);
        // Already-known rows (DB hydrate / prior session) must not re-fire RNCP
        // control side effects after a cold start clears the in-memory dedup map.
        const controlHashForKnown = resolveRncpLxmfControlMessageHash(p);
        const knownBucket = useMessageStore.getState().messages[activeIdentityId] as
          Record<string, unknown> | undefined;
        const alreadyKnownControl = Boolean(
          controlHashForKnown && knownBucket && Object.hasOwn(knownBucket, controlHashForKnown),
        );
        const liveSelfHash =
          selfLxmfHashRef.current ??
          useReticulumIdentityStore.getState().identity?.lxmf_hash ??
          undefined;
        ingestReticulumLxmfPayloadWithSideEffects(activeIdentityId, p, {
          selfLxmfHash: liveSelfHash,
          attachmentPath,
          ...(attachments?.length ? { attachments } : {}),
          ...(attachmentKind ? { attachmentKind } : {}),
          ...(audioMode != null ? { audioMode } : {}),
        });
        // Keep periodic catch-up cursor ahead of live traffic so older ring rows do not loop.
        if (
          p.direction !== 'outbound' &&
          typeof p.timestamp === 'number' &&
          Number.isFinite(p.timestamp)
        ) {
          advanceReticulumInboundCatchUpWatermark(
            p.timestamp,
            typeof p.ring_seq === 'number' ? p.ring_seq : null,
          );
        }
        // A blocked LXMF peer gets no RNCP enable prompt or receive-dest share (its row is not stored).
        if (
          p.direction !== 'outbound' &&
          p.sender_hash &&
          !senderBlockedNow &&
          lxmfBodyContainsRncpRequestEnable(p.text)
        ) {
          // Catch-up / WS duplicates must not re-open the enable modal or auto-share.
          const controlHash = controlHashForKnown;
          if (
            !alreadyKnownControl &&
            (!controlHash || tryMarkRncpLxmfControlHandled(controlHash))
          ) {
            useRncpEnableRequestStore.getState().enqueue({
              peerHash: p.sender_hash,
              peerLabel: p.sender_name ?? null,
              receivedAt: Date.now(),
            });
          }
        }
        if (
          p.direction !== 'outbound' &&
          p.sender_hash &&
          !senderBlockedNow &&
          parseRncpReceiveDestShare(p.text)
        ) {
          // Hydrated rows already in messageStore must not re-apply after cold start (empty
          // dedup map). upsert_failed releases leave a one-shot retry token so catch-up can
          // still re-apply even though ingest already stored the chat row.
          const controlHash = controlHashForKnown;
          if (alreadyKnownControl) {
            const retryAllowed =
              controlHash != null && takeRncpLxmfControlRetryAllowed(controlHash);
            if (!retryAllowed) {
              if (controlHash) tryMarkRncpLxmfControlHandled(controlHash);
              return;
            }
          }
          // Reservation dedup (not messageStore): upsert_failed must be allowed to retry.
          const reservation = controlHash ? tryReserveRncpLxmfControlHandled(controlHash) : null;
          if (controlHash && !reservation) {
            return;
          }
          // Prefer request-enable pending (consumes the slot). Older peers may paste the
          // share sentinel into chat without that round-trip — still apply so Chat can autofill.
          const hadPending = consumeRncpReceiveDestSharePending(p.sender_hash);
          if (!hadPending) {
            console.debug(
              '[useReticulumRuntime] applying rncp receive-dest share without pending request-enable',
            );
          }
          const share = await applyRncpReceiveDestShareFromLxmf({
            senderHash: p.sender_hash,
            senderName: p.sender_name,
            text: p.text,
          });
          if (reservation) {
            // Commit success + terminal invalid; release upsert_failed so catch-up can retry.
            if (share.ok || share.reason === 'no_share' || share.reason === 'invalid_sender') {
              commitRncpLxmfControlHandled(reservation);
            } else {
              releaseRncpLxmfControlHandled(reservation);
            }
          }
          if (share.ok) {
            const peer = p.sender_name?.trim() || share.lxmfPeerHash.slice(0, 12);
            pushAppToast(rncpReceiveDestShareSavedToastMessage(peer), 'success');
          } else if (share.reason !== 'no_share') {
            console.warn(
              'mcL1366 [useReticulumRuntime] rncp receive-dest share failed reason=' + share.reason,
            );
            pushAppToast(i18n.t('reticulumRemote.transfer.receiveDestShareFailed'), 'error');
          }
        }
      })().catch((e: unknown) => {
        console.warn(
          'mcL1367 [useReticulumRuntime] ingestLxmfPayload failed ' + errLikeToLogString(e),
        );
      });
    },
    [],
  );

  const catchUpRecentInboundLxmf = useCallback(
    async (opts?: { sinceTs?: number; sinceSeq?: number; reason?: string }) => {
      const activeIdentityId = identityIdRef.current;
      if (!activeIdentityId) return null;
      const outcome = await runInboundLxmfCatchUp({
        identityId: activeIdentityId,
        ingest: (payload) => {
          // Guard against active-identity changes while the catch-up fetch was
          // in flight so rows deduplicated against the prior identity cannot be
          // filed under the newly active identity.
          if (identityIdRef.current !== activeIdentityId) return;
          ingestLxmfPayload(payload);
        },
        ...(opts?.sinceTs != null ? { sinceTs: opts.sinceTs } : {}),
        ...(opts?.sinceSeq != null ? { sinceSeq: opts.sinceSeq } : {}),
        ...(opts?.reason != null ? { reason: opts.reason } : {}),
      });
      if (!outcome || identityIdRef.current !== activeIdentityId) return null;
      noteReticulumInboundCatchUp(outcome.count);
      if (outcome.watermarkTs != null) {
        advanceReticulumInboundCatchUpWatermark(outcome.watermarkTs, outcome.watermarkSeq);
      }
      return outcome;
    },
    [ingestLxmfPayload],
  );

  const loadMessagesFromDb = useCallback(
    async (mode: 'replace' | 'merge') => {
      if (!identityId) return;
      const generation = resumeGenerationRef.current;
      try {
        const rows = (await window.electronAPI.db.getReticulumMessages(identityId, 500)) as {
          sender_id: string;
          sender_name?: string;
          payload: string;
          timestamp: number;
          to_hash?: string | null;
          reply_to_hash?: string | null;
          message_hash?: string | null;
          received_via?: string | null;
          delivery_status?: string | null;
          attachment_path?: string | null;
        }[];
        if (resumeGenerationRef.current !== generation) return;
        const records = rows.map((row) => reticulumDbRowToMessageRecord(row));
        if (mode === 'merge') {
          mergeMessageRecordsFromDbForIdentity(identityId, records);
        } else {
          replaceMessageRecordsForIdentity(identityId, records);
        }
      } catch (e) {
        console.warn('mcL1368 [useReticulumRuntime] refresh messages ' + errLikeToLogString(e));
      }
    },
    [identityId],
  );

  /** Full replace — prune / manual reload. Connect uses merge via loadMessagesFromDb. */
  const refreshMessagesFromDb = useCallback(async () => {
    await loadMessagesFromDb('replace');
  }, [loadMessagesFromDb]);

  const recordAnnounceActivity = useCallback((payload: unknown, defaultAspect?: string) => {
    const rows = parseAnnounceActivityRows(payload);
    if (rows.length === 0 && defaultAspect && payload && typeof payload === 'object') {
      const p = payload as Record<string, unknown>;
      const destinationHash =
        typeof p.destination_hash === 'string' ? p.destination_hash : undefined;
      if (destinationHash) {
        rows.push({
          destination_hash: destinationHash,
          aspect: defaultAspect,
          identity_hash: typeof p.identity_hash === 'string' ? p.identity_hash : null,
          last_seen: Date.now(),
          hops: typeof p.hops === 'number' && Number.isFinite(p.hops) ? Math.trunc(p.hops) : null,
        });
      }
    }
    for (const row of rows) {
      void useReticulumIdentityActivityStore.getState().upsertActivity(row);
    }
  }, []);

  const handleSidecarEvent = useCallback(
    (evt: ReticulumSidecarEvent) => {
      const handleSidecarEvent_rnsh_stdout = (evt: ReticulumSidecarEvent): void => {
        if (evt.type === 'rnsh.stdout' || evt.type === 'rnsh.stderr') {
          const p = evt.payload as { session_id?: string; data?: string } | undefined;
          if (p?.session_id && typeof p.data === 'string') {
            useRnshSessionStore
              .getState()
              .applyOutput(p.session_id, evt.type === 'rnsh.stdout' ? 'stdout' : 'stderr', p.data);
          }
        }
      };
      const handlePropagationSyncEvent = (evt: ReticulumSidecarEvent): void => {
        if (
          (evt.type === 'propagation_sync' || evt.type === 'propagation.sync_progress') &&
          evt.payload &&
          typeof evt.payload === 'object'
        ) {
          const p = evt.payload as {
            progress?: number;
            active?: boolean;
            message?: string | null;
          };
          const wasSyncActive = useReticulumPropagationStore.getState().sync.active;
          applyPropagationSyncEvent(p);
          scheduleDebouncedDiagnosticsRefresh();
          // Sync Completes can leave inbound LXMF only in the sidecar ring until the next
          // periodic catch-up — pull immediately so Chat updates without waiting ~60s.
          const normalizedProgress = normalizePropagationSyncProgress(
            typeof p.progress === 'number' ? p.progress : 0,
          );
          if (
            wasSyncActive &&
            p.active === false &&
            normalizedProgress >= 100 &&
            (p.message == null || p.message === '')
          ) {
            void catchUpRecentInboundLxmf({ reason: 'propagation_sync' })
              .then((outcome) => {
                // null = empty ring / no watermark advance (HaveAll with no new mail).
                const count = outcome?.count ?? 0;
                console.debug(
                  `[useReticulumRuntime] propagation-retrieve catch-up after sync Completes count=${count}${
                    outcome == null ? ' (empty ring)' : ''
                  }`,
                );
              })
              .catch((e: unknown) => {
                console.warn(
                  'mcL1372 [useReticulumRuntime] propagation_sync catch-up failed ' +
                    errLikeToLogString(e),
                );
              });
          }
        }
      };
      const earlyEventHandlers: Record<string, (evt: ReticulumSidecarEvent) => void> = {
        wire_packet: (evt) => {
          if (evt.type === 'wire_packet' && evt.payload && typeof evt.payload === 'object') {
            appendRawPacket(reticulumWireRowToEntry(evt.payload as ReticulumWirePacketRow));
          }
        },
        lxmf_message: (evt) => {
          if (evt.type === 'lxmf_message' && evt.payload && typeof evt.payload === 'object') {
            ingestLxmfPayload(evt.payload);
          }
        },
        'resource.received': (evt) => {
          if (evt.type === 'resource.received' && evt.payload && typeof evt.payload === 'object') {
            ingestLxmfPayload(evt.payload);
          }
        },
        events_lagged: (evt) => {
          if (evt.type === 'events_lagged') {
            const skipped =
              evt.payload && typeof evt.payload === 'object'
                ? (evt.payload as { skipped?: number }).skipped
                : undefined;
            noteReticulumEventsLagged(skipped);
            // Gate unknown identity-activity SQLite writes as soon as lag indicates pressure.
            if (shouldEmitAnnounceBusPressure(undefined, getReticulumInboundLxmfDiagnostics())) {
              setReticulumAnnounceBusPressureActive(true);
            }
            console.warn(
              `mcL1369 [useReticulumRuntime] sidecar WS lagged skipped=${skipped ?? '?'} — catching up inbound LXMF`,
            );
            void catchUpRecentInboundLxmf({ reason: 'events_lagged' }).catch((e: unknown) => {
              console.warn(
                'mcL1370 [useReticulumRuntime] catch-up after events_lagged failed ' +
                  errLikeToLogString(e),
              );
            });
            void scheduleRrcSessionStatusReconcile('events_lagged');
            void useRngitStore.getState().refreshAll();
          }
        },
        ws_connected: (evt) => {
          if (evt.type === 'ws_connected' && evt.payload && typeof evt.payload === 'object') {
            const reconnect = (evt.payload as { reconnect?: boolean }).reconnect === true;
            if (reconnect) {
              console.debug(
                '[useReticulumRuntime] sidecar WS reconnected — catching up inbound LXMF',
              );
              void catchUpRecentInboundLxmf({ reason: 'ws_reconnect' }).catch((e: unknown) => {
                console.warn(
                  'mcL1371 [useReticulumRuntime] catch-up after ws_reconnect failed ' +
                    errLikeToLogString(e),
                );
              });
              void scheduleRrcSessionStatusReconcile('ws_reconnect');
              void useRngitStore.getState().refreshAll();
            }
          }
        },
        lxmf_outbound_status: (evt) => {
          if (
            evt.type === 'lxmf_outbound_status' &&
            evt.payload &&
            typeof evt.payload === 'object'
          ) {
            const p = evt.payload as {
              message_hash?: string;
              status?: string;
              sent_via?: string;
              delivery_method?: string;
              delivery_attempts?: number;
              error?: string;
            };
            const activeIdentityId = identityIdRef.current;
            if (activeIdentityId && p.message_hash && p.status) {
              applyReticulumOutboundDeliveryStatus(activeIdentityId, p.message_hash, p.status, {
                sentVia: p.sent_via,
                deliveryMethod: p.delivery_method,
                deliveryAttempts: p.delivery_attempts,
                error: p.error,
              });
            }
          }
        },
        propagation_sync: handlePropagationSyncEvent,
        'propagation.sync_progress': handlePropagationSyncEvent,
        'propagation.discovered': (evt) => {
          if (
            evt.type === 'propagation.discovered' &&
            evt.payload &&
            typeof evt.payload === 'object'
          ) {
            const p = evt.payload as {
              destination_hash?: string;
              identity_hash?: string | null;
              public_key?: string | null;
              display_name?: string | null;
              hops?: number | null;
              last_seen?: number | null;
              node_state?: boolean;
              peering_cost?: number;
              medium?: string | null;
            };
            if (typeof p.destination_hash === 'string') {
              useReticulumPropagationStore.getState().upsertDiscovered({
                destination_hash: p.destination_hash,
                identity_hash: p.identity_hash,
                public_key: p.public_key,
                display_name: p.display_name,
                hops: p.hops,
                last_seen: p.last_seen,
                node_state: p.node_state !== false,
                peering_cost: typeof p.peering_cost === 'number' ? p.peering_cost : 0,
                medium: p.medium === 'rf' || p.medium === 'network' ? p.medium : null,
              });
            }
          }
        },
        'rmap.discovery': (evt) => {
          if (evt.type === 'rmap.discovery' && evt.payload && typeof evt.payload === 'object') {
            const p = evt.payload as { discovered?: unknown };
            if (Array.isArray(p.discovered)) {
              useReticulumDiscoveryMapStore
                .getState()
                .setDiscovered(normalizeRmapDiscoveryRows(p.discovered));
            }
          }
        },
        'nomadnetwork.node': (evt) => {
          if (evt.type === 'nomadnetwork.node') {
            void useNomadNetworkStore.getState().refreshFromSidecar();
            recordAnnounceActivity(evt.payload, 'nomadnetwork.node');
          }
        },
        'nomad.page_progress': (evt) => {
          if (
            evt.type === 'nomad.page_progress' &&
            evt.payload &&
            typeof evt.payload === 'object'
          ) {
            useNomadPageViewerStore.getState().applyPageProgress(evt.payload);
          }
        },
        'stamp.activity': (evt) => {
          if (evt.type === 'stamp.activity') {
            useReticulumStampActivityStore.getState().apply(evt.payload);
          }
        },
        'rrc.hub': (evt) => {
          if (evt.type === 'rrc.hub' && evt.payload && typeof evt.payload === 'object') {
            const p = evt.payload as {
              destination_hash?: string;
              identity_hash?: string | null;
              display_name?: string | null;
              hops?: number | null;
              source?: string;
              name_source?: string;
              announce_stamped?: boolean | null;
            };
            if (typeof p.destination_hash === 'string') {
              useRrcHubStore.getState().upsertFromEvent({
                destination_hash: p.destination_hash,
                identity_hash: p.identity_hash,
                display_name: p.display_name,
                hops: p.hops,
                source: (p.source as 'discovered' | undefined) ?? 'discovered',
                name_source:
                  (p.name_source as RrcHubInfo['name_source']) ??
                  (p.display_name ? 'announce' : undefined),
                announce_stamped:
                  typeof p.announce_stamped === 'boolean' ? p.announce_stamped : undefined,
              });
            }
          }
        },
        'rrc.connected': (evt) => {
          if (evt.type === 'rrc.connected' && evt.payload && typeof evt.payload === 'object') {
            const p = evt.payload as {
              hub_dest_hash?: string;
              hub_name?: string | null;
              status?: string;
              capabilities?: {
                direct_notice?: boolean;
                action?: boolean;
                resource_envelope?: boolean;
              };
              limits?: {
                max_nick_bytes?: number | null;
                max_room_name_bytes?: number | null;
                max_msg_body_bytes?: number | null;
                max_rooms_per_session?: number | null;
                rate_limit_msgs_per_minute?: number | null;
              };
            };
            const hubDestHash = p.hub_dest_hash ?? undefined;
            const st =
              p.status === 'connecting'
                ? 'connecting'
                : p.status === 'active'
                  ? 'active'
                  : 'awaiting_welcome';
            useRrcSessionStore.getState().applyStatus(st, hubDestHash ?? null, p.hub_name ?? null);
            if (st === 'active') {
              useRrcSessionStore.getState().setError(null, hubDestHash);
              if (hubDestHash) clearRrcHubAutoJoinBackoff(hubDestHash);
            }
            if (p.capabilities) {
              useRrcSessionStore.getState().setCapabilities(
                {
                  direct_notice: Boolean(p.capabilities.direct_notice),
                  action: Boolean(p.capabilities.action),
                  resource_envelope: Boolean(p.capabilities.resource_envelope),
                },
                hubDestHash,
              );
            }
            // Always apply: absent WELCOME limits normalize to {} and clear stale caps.
            useRrcSessionStore.getState().setLimits(parseRrcHubLimits(p.limits), hubDestHash);
            if (st === 'active' && hubDestHash && p.hub_name) {
              useRrcHubStore.getState().applyWelcomeName(hubDestHash, p.hub_name);
            }
            void window.electronAPI.reticulum.rrc
              .getStatus()
              .then((snap) => {
                if (typeof snap.identity_hash === 'string' && snap.identity_hash) {
                  useRrcSessionStore.getState().setLocalIdentityHash(snap.identity_hash);
                }
                const sessionSnap = hubDestHash
                  ? snap.sessions?.find(
                      (s) => s.hub_dest_hash?.toLowerCase() === hubDestHash.toLowerCase(),
                    )
                  : undefined;
                if (sessionSnap?.capabilities) {
                  useRrcSessionStore.getState().setCapabilities(
                    {
                      direct_notice: Boolean(sessionSnap.capabilities.direct_notice),
                      action: Boolean(sessionSnap.capabilities.action),
                      resource_envelope: Boolean(sessionSnap.capabilities.resource_envelope),
                    },
                    hubDestHash,
                  );
                }
                if (sessionSnap) {
                  useRrcSessionStore
                    .getState()
                    .setLimits(parseRrcHubLimits(sessionSnap.limits), hubDestHash);
                }
              })
              .catch((e: unknown) => {
                console.debug(
                  '[useReticulumRuntime] rrc getStatus identity ' + errLikeToLogString(e),
                );
              });
          }
        },
        'rrc.disconnected': (evt) => {
          if (evt.type === 'rrc.disconnected' && evt.payload && typeof evt.payload === 'object') {
            const p = evt.payload as {
              reason?: string;
              hub_dest_hash?: string | null;
              will_reconnect?: boolean;
            };
            const hubDestHash = p.hub_dest_hash ?? undefined;
            if (hubDestHash) {
              const session = useRrcSessionStore.getState();
              const hubSession = session.sessionsByHub.get(hubDestHash.toLowerCase());
              const disconnectIntentForHub = hubSession?.disconnectIntent ?? false;
              const willReconnect = p.will_reconnect === true;
              console.debug(
                '[useReticulumRuntime] rrc.disconnected hub=' +
                  sanitizeLogMessage(hubDestHash) +
                  ' reason=' +
                  sanitizeLogMessage(p.reason ?? '') +
                  ' will_reconnect=' +
                  String(p.will_reconnect) +
                  ' disconnectIntent=' +
                  String(disconnectIntentForHub),
              );
              if (
                p.reason === 'local_disconnect' ||
                disconnectIntentForHub ||
                p.will_reconnect === false
              ) {
                if (
                  p.will_reconnect === false &&
                  !disconnectIntentForHub &&
                  isRrcAutoJoinBackoffWorthyReason(p.reason)
                ) {
                  // Initial handshake failed — back off hub auto-join so we do not thrash every ~21s.
                  recordRrcHubAutoJoinFailure(hubDestHash);
                }
                session.clearHubSession(hubDestHash);
              } else if (willReconnect || p.will_reconnect === undefined) {
                // Sidecar auto-reconnects unintended drops; keep volatile rooms until reconnect settles.
                // Older sidecars omit will_reconnect — treat as reconnecting unless local disconnect.
                session.applyStatus('reconnecting', hubDestHash);
                if (p.reason) session.setError(p.reason, hubDestHash);
                session.setModerationBanner(null, hubDestHash);
              } else {
                session.clearHubSession(hubDestHash);
              }
            }
          }
        },
        'rrc.room.joined': (evt) => {
          if (evt.type === 'rrc.room.joined' && evt.payload && typeof evt.payload === 'object') {
            const p = evt.payload as {
              room?: string;
              members?: { identity_hash: string; nickname?: string | null }[];
              hub_dest_hash?: string | null;
            };
            if (typeof p.room === 'string') {
              useRrcSessionStore
                .getState()
                .roomJoined(p.room, p.members, p.hub_dest_hash ?? undefined);
            }
          }
        },
        'rrc.room.peer_parted': (evt) => {
          if (
            evt.type === 'rrc.room.peer_parted' &&
            evt.payload &&
            typeof evt.payload === 'object'
          ) {
            const p = evt.payload as {
              room?: string;
              members?: { identity_hash: string; nickname?: string | null }[];
              hub_dest_hash?: string | null;
            };
            if (typeof p.room === 'string' && Array.isArray(p.members)) {
              const validMembers = p.members.flatMap((m) => {
                if (m == null || typeof m !== 'object') return [];
                const identity_hash = (m as { identity_hash?: unknown }).identity_hash;
                if (typeof identity_hash !== 'string' || identity_hash.length === 0) return [];
                const nickname = (m as { nickname?: unknown }).nickname;
                return [
                  {
                    identity_hash,
                    nickname: typeof nickname === 'string' ? nickname : null,
                  },
                ];
              });
              if (validMembers.length > 0) {
                useRrcSessionStore
                  .getState()
                  .removeRoomMembers(p.room, validMembers, p.hub_dest_hash ?? undefined);
              }
            }
          }
        },
        'rrc.room.parted': (evt) => {
          if (evt.type === 'rrc.room.parted' && evt.payload && typeof evt.payload === 'object') {
            const p = evt.payload as { room?: string; hub_dest_hash?: string | null };
            if (typeof p.room === 'string') {
              const hubDestHash = p.hub_dest_hash ?? undefined;
              const view = resolveRrcHubView(hubDestHash);
              const session = useRrcSessionStore.getState();
              const voluntary = [...view.partIntentRooms].some((k) => rrcRoomsMatch(k, p.room!));
              const bannerKey = resolveRrcInvoluntaryPartBannerKey({
                voluntary,
                sessionStatus: view.status,
              });
              console.debug(
                '[useReticulumRuntime] rrc.room.parted hub=' +
                  sanitizeLogMessage(hubDestHash ?? '') +
                  ' room=' +
                  sanitizeLogMessage(p.room) +
                  ' voluntary=' +
                  String(voluntary) +
                  ' status=' +
                  sanitizeLogMessage(view.status ?? '') +
                  ' banner=' +
                  sanitizeLogMessage(bannerKey ?? 'none'),
              );
              if (!voluntary) {
                if (bannerKey) session.setModerationBanner(bannerKey, hubDestHash);
                session.addMessage(
                  {
                    id: `part-${Date.now()}`,
                    room: view.activeRoom ?? RRC_HUB_STREAM_ROOM,
                    kind: 'system',
                    body: i18n.t('rrc.moderation.removedFromRoomSystem', { room: p.room }),
                    timestamp: Date.now(),
                  },
                  { hubDestHash },
                );
              }
              session.roomParted(p.room, { forced: !voluntary }, hubDestHash);
            }
          }
        },
        'rrc.message': (evt) => {
          if (!(evt.type === 'rrc.message' && evt.payload && typeof evt.payload === 'object')) {
            return;
          }
          const p = evt.payload as RrcMessagePayload;
          if (typeof p.body !== 'string') return;
          const body = p.body;
          const hubDestHash = p.hub_dest_hash ?? undefined;
          const view = resolveRrcHubView(hubDestHash);
          const session = useRrcSessionStore.getState();
          const kind = normalizeRrcInboundKind(p.kind);
          // Blocked RRC identity: dropped first, so a blocked sender's notice cannot drive room
          // routing (who/topic/moderation state) and nothing is stored, counted, notified, or
          // handed to MECP.
          if (
            isBlockedRrcInbound({
              kind,
              senderHash: p.sender_hash,
              localIdentityHash: session.localIdentityHash,
            })
          ) {
            return;
          }
          const isDirect = Boolean(p.dst_hash);
          const room = resolveRrcInboundMessageRoom({ p, session, view, hubDestHash, isDirect });
          const routedRoom = applyRrcInboundRoomRouting({
            body,
            roomHint: typeof p.room === 'string' ? p.room : undefined,
            kind,
            isDirect,
            hubDestHash,
            view,
            session,
            room,
          });
          if (routedRoom === null) return;
          mergeRrcOpportunisticSender({
            p,
            kind,
            isDirect,
            room: routedRoom,
            hubDestHash,
            session,
          });
          // Empty notice/system/error would render as a lone IRC `*` — skip transcript.
          if (shouldDropEmptyRrcInbound(kind, body)) return;
          deliverRrcInboundMessage({
            p,
            body,
            kind,
            isDirect,
            room: routedRoom,
            hubDestHash,
            view,
            session,
          });
        },
        'rrc.host.started': (evt) => {
          if (evt.type === 'rrc.host.started') {
            useRrcHubHostStore.getState().noteHostEvent(evt.type);
          }
        },
        'rrc.host.stopped': (evt) => {
          if (evt.type === 'rrc.host.stopped') {
            useRrcHubHostStore.getState().noteHostEvent(evt.type);
          }
        },
        'rrc.host.error': (evt) => {
          if (evt.type === 'rrc.host.error') {
            useRrcHubHostStore.getState().noteHostEvent(evt.type);
          }
        },
        'rrc.error': (evt) => {
          if (evt.type === 'rrc.error' && evt.payload && typeof evt.payload === 'object') {
            const p = evt.payload as { message?: string; hub_dest_hash?: string | null };
            if (typeof p.message === 'string') {
              const hubDestHash = p.hub_dest_hash ?? undefined;
              const view = resolveRrcHubView(hubDestHash);
              const session = useRrcSessionStore.getState();
              // Keep raw message; panel humanizes for display. Do not freeze UI on timeouts.
              session.setError(p.message, hubDestHash);
              if (isRrcModerationLanguage(p.message)) {
                session.setModerationBanner('rrc.moderation.removedFromRoom', hubDestHash);
              }
              if (view.hub) {
                session.addMessage(
                  {
                    id: `err-${Date.now()}`,
                    room: resolveRrcHubScopedNoticeRoom(undefined, view.activeRoom),
                    kind: 'error',
                    body: p.message,
                    timestamp: Date.now(),
                  },
                  { hubDestHash },
                );
              }
            }
          }
        },
        'rnsh.stdout': handleSidecarEvent_rnsh_stdout,
        'rnsh.stderr': handleSidecarEvent_rnsh_stdout,
        'rnsh.status': (evt) => {
          if (evt.type === 'rnsh.status' && evt.payload && typeof evt.payload === 'object') {
            const p = evt.payload as {
              session_id?: string;
              status?: 'connecting' | 'active' | 'closed' | 'error';
              destination_hash?: string;
            };
            if (p.session_id && p.status) {
              useRnshSessionStore
                .getState()
                .applyStatus(p.session_id, p.status, p.destination_hash);
              if (p.status === 'active') {
                useRnshSessionStore.getState().resetReconnectAttempts(p.session_id);
              }
            }
          }
        },
        'rnsh.closed': (evt) => {
          if (evt.type === 'rnsh.closed' && evt.payload && typeof evt.payload === 'object') {
            const p = evt.payload as {
              session_id?: string;
              return_code?: number | null;
              reason_key?: string | null;
            };
            if (p.session_id) {
              useRnshSessionStore.getState().applyClosed(p.session_id, p.return_code, p.reason_key);
            }
          }
        },
        'rnsh.error': (evt) => {
          if (evt.type === 'rnsh.error' && evt.payload && typeof evt.payload === 'object') {
            const p = evt.payload as { session_id?: string; reason_key?: string; message?: string };
            if (p.session_id) {
              useRnshSessionStore
                .getState()
                .applyError(p.session_id, p.reason_key ?? 'error', p.message ?? '');
            }
          }
        },
        'voice.update': (evt) => {
          if (evt.type === 'voice.update' && evt.payload && typeof evt.payload === 'object') {
            useReticulumVoiceStore.getState().applyUpdate(evt.payload);
          }
        },
        'voice.incoming': (evt) => {
          if (evt.type === 'voice.incoming' && evt.payload && typeof evt.payload === 'object') {
            useReticulumVoiceStore.getState().applyIncoming(evt.payload);
          }
        },
        'voice.stats': (evt) => {
          if (evt.type === 'voice.stats' && evt.payload && typeof evt.payload === 'object') {
            useReticulumVoiceStore.getState().applyStats(evt.payload);
          }
        },
        'voice.terminated': (evt) => {
          if (evt.type === 'voice.terminated' && evt.payload && typeof evt.payload === 'object') {
            const p = evt.payload as { link_id?: string; reason?: string | null };
            handleReticulumVoiceTerminal({
              linkId: p.link_id ?? null,
              reason: p.reason ?? null,
              callGeneration: useReticulumVoiceStore.getState().callGeneration,
            });
          }
        },
        'voice.error': (evt) => {
          if (evt.type === 'voice.error' && evt.payload && typeof evt.payload === 'object') {
            const p = evt.payload as {
              message?: string;
              link_id?: string;
              remote_identity?: string;
            };
            handleReticulumVoiceTerminal({
              linkId: typeof p.link_id === 'string' ? p.link_id : null,
              errorMessage:
                typeof p.message === 'string' && p.message.trim() ? p.message : 'failed',
              remoteIdentity: typeof p.remote_identity === 'string' ? p.remote_identity : null,
              callGeneration: useReticulumVoiceStore.getState().callGeneration,
            });
          }
        },
        'games.update': (evt) => {
          if (evt.type === 'games.update' && evt.payload && typeof evt.payload === 'object') {
            useReticulumGamesStore.getState().applyGamesUpdate(evt.payload);
            maybeNotifyInboundGamesChallenge(evt.payload);
          }
        },
        'rngit.job': (evt) => {
          if (evt.type === 'rngit.job' && evt.payload && typeof evt.payload === 'object') {
            useRngitStore.getState().applyJobEvent(evt.payload);
          }
        },
        'rngit.nodes_updated': () => {
          useRngitStore.getState().applyNodesUpdated();
        },
        'games.action_result': (evt) => {
          if (
            evt.type === 'games.action_result' &&
            evt.payload &&
            typeof evt.payload === 'object'
          ) {
            const p = evt.payload as { ok?: boolean };
            useReticulumGamesStore.getState().applyActionResult(evt.payload);
            // Sidecar may have rolled back state on failure — refresh so boards match.
            if (p.ok === false) {
              void refreshGamesSessions();
            }
          }
        },
        BleLtkDesync: (evt) => {
          if (evt.type === 'BleLtkDesync' && evt.payload && typeof evt.payload === 'object') {
            const p = evt.payload as {
              device_address?: string;
              bond_purged?: boolean;
              message?: string;
            };
            setReticulumBleBondDesyncActive(true);
            pushAppToast(
              p.bond_purged === true
                ? i18n.t('connectionPanel.reticulumSidecarIssues.bleLtkDesyncPurged')
                : i18n.t('connectionPanel.reticulumSidecarIssues.bleLtkDesyncManualForget'),
              'error',
              12_000,
            );
          }
        },
        'rncp.progress': (evt) => {
          if (evt.type === 'rncp.progress' && evt.payload && typeof evt.payload === 'object') {
            const p = evt.payload as { transfer_id?: string; progress?: number };
            if (p.transfer_id && typeof p.progress === 'number') {
              useRncpTransferStore.getState().applyProgress(p.transfer_id, p.progress);
            }
          }
        },
        'rncp.completed': (evt) => {
          if (evt.type === 'rncp.completed' && evt.payload && typeof evt.payload === 'object') {
            const p = evt.payload as {
              transfer_id?: string;
              file_name?: string;
              bytes?: number;
              path?: string;
              destination_hash?: string;
              identity_hash?: string | null;
            };
            if (typeof p.file_name === 'string' && typeof p.bytes === 'number') {
              useRncpTransferStore.getState().applyCompleted({
                transfer_id: p.transfer_id,
                file_name: p.file_name,
                bytes: p.bytes,
                path: p.path,
                destination_hash: p.destination_hash,
                identity_hash: p.identity_hash,
              });
            }
          }
        },
        'rncp.failed': (evt) => {
          if (evt.type === 'rncp.failed' && evt.payload && typeof evt.payload === 'object') {
            const p = evt.payload as {
              transfer_id?: string;
              error?: string;
              reason?: string;
              file_name?: string;
              destination_hash?: string;
              identity_hash?: string | null;
            };
            const errPart =
              typeof p.error === 'string' && p.error.trim()
                ? sanitizeLogMessage(p.error.trim())
                : '';
            const reasonPart =
              typeof p.reason === 'string' && p.reason.trim()
                ? ' reason=' + sanitizeLogMessage(p.reason.trim())
                : '';
            const destPart =
              typeof p.destination_hash === 'string' && p.destination_hash.trim()
                ? ' dest=' + sanitizeLogMessage(p.destination_hash.trim().slice(0, 32))
                : '';
            console.warn(
              `mcL1374 [useReticulumRuntime] rncp.failed${errPart ? ' ' + errPart : ''}${reasonPart}${destPart}`,
            );
            useRncpTransferStore.getState().applyFailed(p);
          }
        },
        'rncp.cancelled': (evt) => {
          if (evt.type === 'rncp.cancelled' && evt.payload && typeof evt.payload === 'object') {
            const p = evt.payload as { transfer_id?: string; reason?: string };
            if (p.transfer_id) {
              useRncpTransferStore.getState().applyCancelled({
                transfer_id: p.transfer_id,
                reason: p.reason,
              });
            }
          }
        },
        'rncp.offer': (evt) => {
          if (evt.type === 'rncp.offer' && evt.payload && typeof evt.payload === 'object') {
            const p = evt.payload as {
              transfer_id?: string;
              file_name?: string;
              bytes?: number;
              identity_hash?: string | null;
            };
            if (p.transfer_id && typeof p.file_name === 'string' && typeof p.bytes === 'number') {
              useRncpTransferStore.getState().applyOffer({
                transfer_id: p.transfer_id,
                file_name: p.file_name,
                bytes: p.bytes,
                identity_hash: p.identity_hash,
              });
              // Toast so offers are visible even when the user is not on Remote/Chat DM.
              console.debug(
                `[useReticulumRuntime] rncp.offer ${sanitizeLogMessage(p.file_name.slice(0, 200))}`,
              );
              try {
                window.dispatchEvent(
                  new CustomEvent('mesh-client:rncp-offer', {
                    detail: { transfer_id: p.transfer_id, file_name: p.file_name },
                  }),
                );
              } catch (e: unknown) {
                console.debug('[renderer/runtime/useReticulumRuntime] catch:', e);
              }
            }
          }
        },
      };
      earlyEventHandlers[evt.type]?.(evt);

      const refreshActions = reticulumSidecarEventRefreshActions(evt.type);
      if (refreshActions.interfaces) {
        logReticulumInterfaceStateEvent(evt.payload);
        invalidateReticulumInterfacesCache();
        void refreshLocalInterfacesFromSidecar();
      }
      const lateEventHandlers: Record<string, (evt: ReticulumSidecarEvent) => void> = {
        stack_restart_requested: (evt) => {
          if (evt.type === 'stack_restart_requested') {
            void restartStackRef.current?.().catch((e: unknown) => {
              console.error(
                'mcL1375 [useReticulumRuntime] stack_restart_requested failed ' +
                  errLikeToLogString(e),
              );
            });
          }
        },
        'announce.received': (evt) => {
          if (evt.type === 'announce.received') {
            applyReticulumAnnounceReceivedOptimistic(evt.payload);
            recordAnnounceActivity(evt.payload);
            requestChatOutboxDrain('reticulum');
            // Opt-in: a fresh announce means failed sends to that peer are worth one retry.
            const autoResendEnabled = isReticulumAutoResendOnAnnounceEnabled();
            if (autoResendEnabled) {
              const activeIdentityId = identityIdRef.current;
              for (const destinationHash of announceDestinationHashes(evt.payload)) {
                resendFailedReticulumForDestination({
                  identityId: activeIdentityId,
                  destinationHash,
                  enabled: autoResendEnabled,
                  send: (text, destination, retryOfStoreId) => {
                    sendMessageRef.current?.(text, destination, undefined, retryOfStoreId);
                  },
                });
              }
            }
          }
        },
        peers_updated: (evt) => {
          if (evt.type === 'peers_updated' && refreshActions.peerPatches) {
            recordReticulumPeerInterfaceSamplesFromPeersUpdated(evt.payload);
            if (peersUpdatedRequiresFullRefresh(evt.payload)) {
              scheduleFullPeerRefresh();
            } else {
              applyReticulumPeersUpdatedPatches(evt.payload);
            }
          }
        },
      };
      lateEventHandlers[evt.type]?.(evt);

      if (refreshActions.peers) {
        scheduleFullPeerRefresh();
      } else if (refreshActions.diagnostics) {
        scheduleDebouncedDiagnosticsRefresh();
      }
    },
    [
      appendRawPacket,
      ingestLxmfPayload,
      catchUpRecentInboundLxmf,
      recordAnnounceActivity,
      refreshLocalInterfacesFromSidecar,
      scheduleDebouncedDiagnosticsRefresh,
      scheduleFullPeerRefresh,
    ],
  );

  const handleSidecarEventRef = useRef(handleSidecarEvent);
  useLayoutEffect(() => {
    handleSidecarEventRef.current = handleSidecarEvent;
  }, [handleSidecarEvent]);

  const subscribeSidecarEventBridges = useCallback(() => {
    unsubEventRef.current?.();
    unsubVoiceAudioRef.current?.();
    unsubEventRef.current = window.electronAPI.reticulum.onEvent((evt) => {
      handleSidecarEventRef.current(evt);
    });
    unsubVoiceAudioRef.current = window.electronAPI.reticulum.onVoiceAudio((evt) => {
      if (evt.type !== 'voice.audio' || !evt.payload || typeof evt.payload !== 'object') return;
      const p = evt.payload as { link_id?: string; channels?: number; samples_b64?: string };
      const parsed = parseVoiceAudioRequest({
        channels: p.channels,
        samples_b64: p.samples_b64,
      });
      if ('error' in parsed) return;
      const active = useReticulumVoiceStore.getState().activeCall;
      const status = active?.status;
      if (status !== 'established' && status !== 'connecting') return;
      const eventLink = typeof p.link_id === 'string' ? p.link_id.trim().toLowerCase() : '';
      const activeLink = (active?.link_id ?? '').trim().toLowerCase();
      // After establish, require an exact link_id match (drop stale/malformed frames).
      if (status === 'established') {
        if (!eventLink || !activeLink || eventLink !== activeLink) return;
      } else if (eventLink && activeLink && eventLink !== activeLink) {
        return;
      }
      const samples = decodeF32LeBase64(parsed.samples_b64);
      useReticulumVoiceStore.getState().emitAudio(parsed.channels, samples);
    });
  }, []);

  const tearDownFromSidecarStop = useCallback(() => {
    unsubEventRef.current?.();
    unsubEventRef.current = null;
    unsubVoiceAudioRef.current?.();
    unsubVoiceAudioRef.current = null;
    localInterfacesRef.current = [];
    queueRefreshGenerationRef.current += 1;
    setQueueStatus(null);
    setLocalInterfaceNeedsAttention(false);
    if (sidecarAlertExpiryTimerRef.current) {
      clearTimeout(sidecarAlertExpiryTimerRef.current);
      sidecarAlertExpiryTimerRef.current = null;
    }
    lastSidecarIssueAlertSigRef.current = 'null';
    sidecarLifecycleGenerationRef.current += 1;
    setSidecarIssueNeedsAttention(false);
    selfLxmfHashRef.current = null;
    setSelfLxmfHash(null);
    rawPacketAppenderRef.current?.clearPending();
    setRawPackets([]);
    clearReticulumSessionStores();
    processedLinkTimeoutDestsRef.current.clear();
    propagationHydratedForBridgeRef.current = false;
    linkTimeoutBridgeGenerationRef.current += 1;
    setReticulumBleBondDesyncActive(false);
    bondRecoveryHoldAppliedRef.current = false;
    bondRecoveryGenerationRef.current += 1;
    void window.electronAPI.clearGattBondRecoveryExclusive().catch((e: unknown) => {
      console.debug(
        '[useReticulumRuntime] clearGattBondRecoveryExclusive on stop ' + errLikeToLogString(e),
      );
    });
    setReticulumAnnounceBusPressureActive(false);
    reticulumSidecarDiagnosticsFeed.reset();
    setState(INITIAL_STATE);
    syncConnectionStore(INITIAL_STATE);
  }, [setQueueStatus, syncConnectionStore]);

  useEffect(() => {
    const unsubStatus = window.electronAPI.reticulum.onStatus((status) => {
      reticulumSidecarDiagnosticsFeed.observe(status);
      const alertSig = JSON.stringify(status.interfaceIssueAlert ?? null);
      const alertChanged = alertSig !== lastSidecarIssueAlertSigRef.current;
      lastSidecarIssueAlertSigRef.current = alertSig;
      if (sidecarAlertExpiryTimerRef.current) {
        clearTimeout(sidecarAlertExpiryTimerRef.current);
        sidecarAlertExpiryTimerRef.current = null;
      }
      const alertLastAtMs = status.running ? status.interfaceIssueAlert?.lastAtMs : null;
      if (alertLastAtMs != null && Number.isFinite(alertLastAtMs)) {
        // Main prunes stale tracker latches lazily; reconcile at the boundary so an old
        // transient alert cannot keep the rail ZapOff lit after the 5-minute window.
        const remainingMs =
          alertLastAtMs + RETICULUM_INTERFACE_ISSUE_ALERT_STALE_MS + 1 - Date.now();
        sidecarAlertExpiryTimerRef.current = setTimeout(
          () => {
            sidecarAlertExpiryTimerRef.current = null;
            void syncDiagnosticsFromSidecar();
          },
          Math.max(0, remainingMs),
        );
      }
      const bondRemoved = status.interfaceIssueAlert?.bleBondRemoved ?? [];
      // Peer-removed recovery needs exclusive adapter time on macOS. Dual LoRa GATT
      // centrals in the same sidecar precipitate repeated CBError 14 — pause LoRa BLE
      // instead of releasing the lease (which nudges MeshCore/Meshtastic to reconnect).
      if (bondRemoved.length > 0) {
        const firstLatch = !bondRecoveryHoldAppliedRef.current;
        setReticulumBleBondDesyncActive(true);
        // Only dispose once per episode — re-entrant status updates were recreating
        // the LoRa CBCentralManager between RNode retries (had_backend:true again).
        if (firstLatch) {
          bondRecoveryHoldAppliedRef.current = true;
          const recoveryGeneration = bondRecoveryGenerationRef.current;
          void (async () => {
            try {
              await window.electronAPI.releaseGattBleCentral();
            } catch (e: unknown) {
              console.debug(
                '[useReticulumRuntime] releaseGattBleCentral during bond recovery ' +
                  errLikeToLogString(e),
              );
            }
            if (bondRecoveryGenerationRef.current !== recoveryGeneration) {
              // Only clear shared GATT bond-recovery exclusivity when no newer
              // recovery episode currently owns the hold.
              if (!bondRecoveryHoldAppliedRef.current) {
                void window.electronAPI.clearGattBondRecoveryExclusive().catch((e: unknown) => {
                  console.debug(
                    '[useReticulumRuntime] clearGattBondRecoveryExclusive on stale bond recovery ' +
                      errLikeToLogString(e),
                  );
                });
              }
              return;
            }
            try {
              await prepareReticulumBleRnodeConnect();
            } catch (e: unknown) {
              console.debug(
                '[useReticulumRuntime] hold scan lease during bond recovery ' +
                  errLikeToLogString(e),
              );
              return;
            }
            if (bondRecoveryGenerationRef.current !== recoveryGeneration) {
              void releaseReticulumBleRnodeConnect({ notify: false }).catch((e: unknown) => {
                console.debug(
                  '[useReticulumRuntime] release stale bond-recovery lease ' +
                    errLikeToLogString(e),
                );
              });
            }
          })();
        }
      } else if (getReticulumBleBondDesyncActive()) {
        setReticulumBleBondDesyncActive(false);
        bondRecoveryHoldAppliedRef.current = false;
        bondRecoveryGenerationRef.current += 1;
        void window.electronAPI.clearGattBondRecoveryExclusive().catch((e: unknown) => {
          console.debug(
            '[useReticulumRuntime] clearGattBondRecoveryExclusive ' + errLikeToLogString(e),
          );
        });
        void releaseReticulumBleRnodeConnect().catch((e: unknown) => {
          console.debug(
            '[useReticulumRuntime] release lease after bond recovery ' + errLikeToLogString(e),
          );
        });
      }
      if (
        status.interfaceIssueAlert ||
        status.autoBeaconAlert ||
        status.healthy === false ||
        alertChanged
      ) {
        void syncDiagnosticsFromSidecar();
        const timeouts = status.interfaceIssueAlert?.linkDeliveryTimeouts;
        if (identityId && timeouts?.length) {
          const bridgeIdentityId = identityId;
          const bridgeGeneration = linkTimeoutBridgeGenerationRef.current;
          void (async () => {
            if (!propagationHydratedForBridgeRef.current) {
              const stampBefore = useReticulumPropagationStore.getState().lastRefreshedAt;
              try {
                await useReticulumPropagationStore.getState().refreshFromSidecar();
              } catch (e: unknown) {
                console.debug(
                  '[useReticulumRuntime] propagation hydrate for link-timeout bridge ' +
                    errLikeToLogString(e),
                );
              }
              if (
                identityIdRef.current !== bridgeIdentityId ||
                linkTimeoutBridgeGenerationRef.current !== bridgeGeneration
              ) {
                console.debug(
                  '[useReticulumRuntime] link-timeout bridge abort — generation stale after hydrate',
                );
                return;
              }
              const stampAfter = useReticulumPropagationStore.getState().lastRefreshedAt;
              const hydratedOk = stampAfter != null && stampAfter !== stampBefore;
              if (!hydratedOk) {
                console.debug(
                  '[useReticulumRuntime] link-timeout bridge skip — propagation hydrate failed/uncertain',
                );
                return;
              }
              propagationHydratedForBridgeRef.current = true;
            }
            if (
              identityIdRef.current !== bridgeIdentityId ||
              linkTimeoutBridgeGenerationRef.current !== bridgeGeneration
            ) {
              return;
            }
            const propState = useReticulumPropagationStore.getState();
            // Empty + no preferred + never refreshed: cascade capacity unknown — do not fail DMs.
            if (
              propState.nodes.length === 0 &&
              propState.preferredId == null &&
              propState.lastRefreshedAt == null
            ) {
              console.debug(
                '[useReticulumRuntime] link-timeout bridge skip — propagation state uncertain',
              );
              return;
            }
            const applyBridge = shouldApplyLinkDeliveryTimeoutFailureBridge(
              propState.nodes,
              propState.preferredId,
              readReticulumPropagationMode(),
              propState.discovered,
              propState.autoBlacklist,
            );
            console.debug(
              `[useReticulumRuntime] link-timeout bridge apply=${applyBridge} preferred=${propState.preferredId ?? 'none'} nodes=${propState.nodes.length}`,
            );
            for (const { destinationHash } of timeouts) {
              if (
                identityIdRef.current !== bridgeIdentityId ||
                linkTimeoutBridgeGenerationRef.current !== bridgeGeneration
              ) {
                return;
              }
              if (
                shouldSkipLinkTimeoutDest(processedLinkTimeoutDestsRef.current, destinationHash)
              ) {
                continue;
              }
              const norm = destinationHash.replace(/[^0-9a-f]/gi, '').toLowerCase();
              // PN cascade (remote or local-prop): sidecar owns outcome via WS.
              if (!applyBridge) {
                console.debug(
                  `[useReticulumRuntime] link-timeout bridge skip dest=${norm.slice(0, 8)}… (cascade eligible)`,
                );
                continue;
              }
              const marked = markLinkTimeoutDestProcessed(
                processedLinkTimeoutDestsRef.current,
                destinationHash,
              );
              if (!marked) continue;
              failReticulumSendingOutboundToDestHash(
                bridgeIdentityId,
                marked,
                i18n.t('chatPanel.reticulumSendFailed'),
              );
            }
          })();
        }
      }
      if (status.running) return;
      if (connectInFlightRef.current) return;
      const wasActive =
        stateRef.current.status === 'configured' ||
        stateRef.current.status === 'connected' ||
        stateRef.current.status === 'stale';
      if (wasActive) {
        recordConnectionTraceEvent('reticulum', {
          kind: 'stage',
          stage: 'sidecar_stopped',
          code: status.lastError ? 'sidecar_error' : undefined,
        });
        tearDownFromSidecarStop();
        // Sticky until intentional connect() — do not clear here or power-resume /
        // later stop events can restart after a manual Disconnect/Stop.
        if (!suppressReconnectRef.current && isReticulumAutostartEnabled()) {
          void connectRef.current?.().catch((e: unknown) => {
            console.warn(
              'mcL1376 [useReticulumRuntime] autostart reconnect failed ' + errLikeToLogString(e),
            );
          });
        }
      }
    });
    return () => {
      unsubStatus();
      if (sidecarAlertExpiryTimerRef.current) {
        clearTimeout(sidecarAlertExpiryTimerRef.current);
        sidecarAlertExpiryTimerRef.current = null;
      }
    };
  }, [tearDownFromSidecarStop, syncDiagnosticsFromSidecar, identityId]);

  useEffect(() => {
    return () => {
      if (peerRefreshDebounceRef.current) {
        clearTimeout(peerRefreshDebounceRef.current);
        peerRefreshDebounceRef.current = null;
      }
      if (backgroundResumeDebounceRef.current) {
        clearTimeout(backgroundResumeDebounceRef.current);
        backgroundResumeDebounceRef.current = null;
      }
      if (diagnosticsRefreshDebounceRef.current) {
        clearTimeout(diagnosticsRefreshDebounceRef.current);
        diagnosticsRefreshDebounceRef.current = null;
      }
      unsubEventRef.current?.();
      unsubEventRef.current = null;
      unsubVoiceAudioRef.current?.();
      unsubVoiceAudioRef.current = null;
      // Dev HMR remounts App without an explicit disconnect — keep the sidecar alive.
      if (!import.meta.env.DEV) {
        void window.electronAPI.reticulum.stop().catch((e: unknown) => {
          console.warn(
            'mcL1377 [useReticulumRuntime] unmount stop failed ' + errLikeToLogString(e),
          );
        });
      }
    };
  }, []);

  const connect = useCallback(
    async (opts?: { reuseIfRunning?: boolean }) => {
      let startFailureRecorded = false;
      if (connectInFlightRef.current) {
        const pending = connectInFlightDoneRef.current;
        if (pending) {
          await pending.catch((e: unknown) => {
            console.debug(
              '[useReticulumRuntime] coalesced connect waited on failed in-flight attempt ' +
                errLikeToLogString(e),
            );
          });
          // Fresh-start callers (e.g. BLE RNode power-resume) must not reuse the settled flight —
          // fall through so this invocation starts a new connect (in-flight flag cleared in finally).
          if (opts?.reuseIfRunning !== false) {
            return;
          }
        } else {
          throw new Error('Reticulum connect already in progress');
        }
      }
      // Defense in depth: AutostartCoordinator (or any stale caller) must not defeat Stop.
      // Intentional Start clears this via notifyManualStackStart / clear helpers first.
      if (isReticulumManualStackStopSuppress()) {
        console.debug('[useReticulumRuntime] connect skipped — manual stack stop suppress');
        return;
      }
      // Intentional Start / reconnect clears sticky user-disconnect suppress.
      suppressReconnectRef.current = false;
      connectInFlightRef.current = true;
      const generation = resumeGenerationRef.current;
      const reuseIfRunning = opts?.reuseIfRunning ?? true;
      const flight = (async () => {
        recordConnectionTraceEvent('reticulum', {
          kind: 'stage',
          stage: 'sidecar_starting',
        });
        setState((s) => ({ ...s, status: 'connecting', connectionType: null }));
        syncConnectionStore({ status: 'connecting', connectionType: null });
        let started;
        try {
          started = await window.electronAPI.reticulum.start({ reuseIfRunning });
        } catch (e: unknown) {
          startFailureRecorded = true;
          recordConnectionFailure('reticulum', 'sidecar_start_failed', errLikeToLogString(e));
          throw e;
        }
        if (!started.running) {
          // Stop/quit aborted the start before a child existed — main resolves the idle
          // status instead of rejecting, so exit is not reported as a connect failure.
          console.debug('[useReticulumRuntime] connect aborted before the sidecar started');
          recordConnectionTraceEvent('reticulum', {
            kind: 'stage',
            stage: 'start_aborted',
          });
          setState(INITIAL_STATE);
          syncConnectionStore(INITIAL_STATE);
          return;
        }
        recordConnectionTraceEvent('reticulum', {
          kind: 'stage',
          stage: 'sidecar_started',
        });
        // BLE RNodes bond/reconnect for up to a minute after the stack comes up. Start the
        // shared grace clock here even when the Connection panel is not mounted, so the first
        // interface poll does not flag the RNode as offline and flash the attention badge.
        beginReticulumBleConnectGrace();
        subscribeSidecarEventBridges();
        const lxmfHash = await refreshIdentityFromSidecar();
        const connectedNodeId = lxmfHash ? reticulumHashToNodeId(lxmfHash) : 0;
        if (connectedNodeId > 0) {
          syncConnectionStore({ myNodeNum: connectedNodeId });
        }
        // Mark usable as soon as the sidecar HTTP API is up + identity is known.
        // Peer/DB hydration and live RNS/BLE attach continue in the background so
        // Chat/RRC/Nomad are not gated on a large path table or BLE RNode.
        if (resumeGenerationRef.current !== generation) {
          console.debug(
            '[useReticulumRuntime] connect superseded by newer power-suspend generation — skip applying stale configured state',
          );
          return;
        }
        if (lxmfHash) {
          recordConnectionTraceEvent('reticulum', {
            kind: 'stage',
            stage: 'identity_loaded',
          });
        }
        setState({ status: 'configured', myNodeNum: connectedNodeId, connectionType: null });
        syncConnectionStore({
          status: 'configured',
          connectionType: null,
          myNodeNum: connectedNodeId,
        });
        scheduleLocalInterfaceStatusBurst();
        void reconcileRncpListenerFromSidecar().catch((e: unknown) => {
          console.debug('[useReticulumRuntime] rncp reconcile ' + errLikeToLogString(e));
        });
        recordConnectionTraceEvent('reticulum', {
          kind: 'stage',
          stage: 'configured',
        });
        window.dispatchEvent(new CustomEvent(RETICULUM_CONFIGURED_EVENT));
        void (async () => {
          try {
            await Promise.all([
              refreshContactsFromSidecar(),
              refreshLocalInterfacesFromSidecar().then((health) =>
                resumeGenerationRef.current === generation
                  ? syncDiagnosticsFromSidecar(health)
                  : undefined,
              ),
              hydrateRawPackets(),
              (async () => {
                if (!identityId) return;
                await markStaleReticulumOutboundMessages(identityId, RETICULUM_STALE_OUTBOUND_MS);
                if (resumeGenerationRef.current !== generation) return;
                markStaleReticulumOutboundInStore(identityId, RETICULUM_STALE_OUTBOUND_MS);
                await loadMessagesFromDb('merge');
              })(),
            ]);
            if (resumeGenerationRef.current !== generation) return;
            await catchUpRecentInboundLxmf({ reason: 'connect' });
          } catch (e: unknown) {
            console.debug(
              '[useReticulumRuntime] background connect hydrate ' + errLikeToLogString(e),
            );
          }
        })();
      })();
      connectInFlightDoneRef.current = flight;
      try {
        await flight;
      } catch (e) {
        if (!startFailureRecorded) {
          recordConnectionFailure('reticulum', 'connect_failed', errLikeToLogString(e));
        }
        console.error('mcL1378 [useReticulumRuntime] connect failed ' + errLikeToLogString(e));
        setState(INITIAL_STATE);
        syncConnectionStore(INITIAL_STATE);
        throw e instanceof Error ? e : new Error(String(e));
      } finally {
        connectInFlightRef.current = false;
        connectInFlightDoneRef.current = null;
      }
    },
    [
      subscribeSidecarEventBridges,
      refreshContactsFromSidecar,
      refreshIdentityFromSidecar,
      refreshLocalInterfacesFromSidecar,
      loadMessagesFromDb,
      syncDiagnosticsFromSidecar,
      hydrateRawPackets,
      catchUpRecentInboundLxmf,
      identityId,
      syncConnectionStore,
      scheduleLocalInterfaceStatusBurst,
    ],
  );

  const disconnect = useCallback(async () => {
    suppressReconnectRef.current = true;
    // Invalidate in-flight connect hydrate / configured apply across stop paths.
    resumeGenerationRef.current += 1;
    await flushNodeWrites();
    // Same latch as Stop button — covers any disconnect path (panel, protocol facade, etc.).
    setReticulumManualStackStopSuppress(true);
    if (peerRefreshDebounceRef.current) {
      clearTimeout(peerRefreshDebounceRef.current);
      peerRefreshDebounceRef.current = null;
    }
    if (backgroundResumeDebounceRef.current) {
      clearTimeout(backgroundResumeDebounceRef.current);
      backgroundResumeDebounceRef.current = null;
    }
    if (diagnosticsRefreshDebounceRef.current) {
      clearTimeout(diagnosticsRefreshDebounceRef.current);
      diagnosticsRefreshDebounceRef.current = null;
    }
    unsubEventRef.current?.();
    unsubEventRef.current = null;
    unsubVoiceAudioRef.current?.();
    unsubVoiceAudioRef.current = null;
    try {
      await window.electronAPI.reticulum.stop();
    } catch (e) {
      console.warn('mcL1379 [useReticulumRuntime] disconnect stop failed ' + errLikeToLogString(e));
    }
    localInterfacesRef.current = [];
    queueRefreshGenerationRef.current += 1;
    setQueueStatus(null);
    setLocalInterfaceNeedsAttention(false);
    if (sidecarAlertExpiryTimerRef.current) {
      clearTimeout(sidecarAlertExpiryTimerRef.current);
      sidecarAlertExpiryTimerRef.current = null;
    }
    lastSidecarIssueAlertSigRef.current = 'null';
    sidecarLifecycleGenerationRef.current += 1;
    setSidecarIssueNeedsAttention(false);
    selfLxmfHashRef.current = null;
    setSelfLxmfHash(null);
    rawPacketAppenderRef.current?.clearPending();
    setRawPackets([]);
    clearReticulumSessionStores();
    processedLinkTimeoutDestsRef.current.clear();
    propagationHydratedForBridgeRef.current = false;
    linkTimeoutBridgeGenerationRef.current += 1;
    setReticulumBleBondDesyncActive(false);
    bondRecoveryHoldAppliedRef.current = false;
    bondRecoveryGenerationRef.current += 1;
    void window.electronAPI.clearGattBondRecoveryExclusive().catch((e: unknown) => {
      console.debug(
        '[useReticulumRuntime] clearGattBondRecoveryExclusive on disconnect ' +
          errLikeToLogString(e),
      );
    });
    setReticulumAnnounceBusPressureActive(false);
    reticulumSidecarDiagnosticsFeed.reset();
    recordConnectionTraceEvent('reticulum', { kind: 'stage', stage: 'disconnected' });
    setState(INITIAL_STATE);
    syncConnectionStore(INITIAL_STATE);
  }, [setQueueStatus, syncConnectionStore]);

  const restartStackOnce = useCallback(
    async (opts?: ReticulumRestartOptions) => {
      const generation = resumeGenerationRef.current;
      const suppressAnnounces = opts?.suppressAnnounces === true;
      if (connectInFlightRef.current) {
        const pending = connectInFlightDoneRef.current;
        if (pending) {
          await pending.catch((e: unknown) => {
            console.debug(
              '[useReticulumRuntime] restart waited on failed in-flight connect ' +
                errLikeToLogString(e),
            );
          });
        }
        if (connectInFlightRef.current) {
          throw new Error('Reticulum stack operation already in progress');
        }
      }
      if (resumeGenerationRef.current !== generation) return;
      connectInFlightRef.current = true;
      recordConnectionTraceEvent('reticulum', {
        kind: 'stage',
        stage: 'stack_restart_requested',
      });
      console.warn(
        'mcL1380 [useReticulumRuntime] soft-restarting live RNS (HTTP + LoRa GATT preserved)',
      );
      const priorSuppress = suppressReconnectRef.current;
      suppressReconnectRef.current = true;
      const flight = (async () => {
        setState((s) => ({ ...s, status: 'connecting', connectionType: null }));
        syncConnectionStore({ status: 'connecting', connectionType: null });
        // Soft restart keeps the sidecar process (and LoRa GATT sessions) alive —
        // do not stop()/start() which SIGTERM the binary.
        const soft = (
          suppressAnnounces
            ? await window.electronAPI.reticulum.proxyPost(
                '/api/v1/stack/restart?suppress_announces=true',
                {},
              )
            : await window.electronAPI.reticulum.proxyPost('/api/v1/stack/restart', {})
        ) as {
          ok?: boolean;
          error?: string;
        };
        if (resumeGenerationRef.current !== generation) return;
        if (soft?.ok === false) {
          throw new Error(
            typeof soft.error === 'string' ? soft.error : 'stack soft restart failed',
          );
        }
        beginReticulumBleConnectGrace();
        const lxmfHash = await refreshIdentityFromSidecar();
        if (resumeGenerationRef.current !== generation) return;
        const connectedNodeId = lxmfHash ? reticulumHashToNodeId(lxmfHash) : 0;
        await refreshContactsFromSidecar();
        if (resumeGenerationRef.current !== generation) return;
        await refreshLocalInterfacesFromSidecar();
        if (resumeGenerationRef.current !== generation) return;
        await syncDiagnosticsFromSidecar();
        if (resumeGenerationRef.current !== generation) return;
        await hydrateRawPackets();
        if (resumeGenerationRef.current !== generation) return;
        if (identityId) {
          await markStaleReticulumOutboundMessages(identityId, RETICULUM_STALE_OUTBOUND_MS);
          if (resumeGenerationRef.current !== generation) return;
          markStaleReticulumOutboundInStore(identityId, RETICULUM_STALE_OUTBOUND_MS);
          await loadMessagesFromDb('merge');
          if (resumeGenerationRef.current !== generation) return;
        }
        await catchUpRecentInboundLxmf({ reason: 'restartStack' });
        if (resumeGenerationRef.current !== generation) return;
        setState({ status: 'configured', myNodeNum: connectedNodeId, connectionType: null });
        syncConnectionStore({
          status: 'configured',
          connectionType: null,
          myNodeNum: connectedNodeId,
        });
        recordConnectionTraceEvent('reticulum', {
          kind: 'stage',
          stage: 'stack_restarted',
        });
        scheduleLocalInterfaceStatusBurst();
        void reconcileRncpListenerFromSidecar().catch((e: unknown) => {
          console.debug('[useReticulumRuntime] rncp reconcile ' + errLikeToLogString(e));
        });
      })();
      connectInFlightDoneRef.current = flight;
      try {
        await flight;
      } catch (e) {
        if (resumeGenerationRef.current !== generation) return;
        recordConnectionFailure('reticulum', 'stack_restart_failed', errLikeToLogString(e));
        console.error(
          'mcL1381 [useReticulumRuntime] stack restart failed ' + errLikeToLogString(e),
        );
        // Soft restart failed with process still up — do not tearDownFromSidecarStop
        // (that assumes a hard stop). Leave disconnected for a manual Start.
        setState((s) => ({ ...s, status: 'disconnected', connectionType: null }));
        syncConnectionStore({ status: 'disconnected', connectionType: null });
        throw e instanceof Error ? e : new Error(String(e));
      } finally {
        // Stop owns the sticky suppress flag; a sleep-only cancellation still permits wake recovery.
        if (!isReticulumManualStackStopSuppress()) suppressReconnectRef.current = priorSuppress;
        connectInFlightRef.current = false;
        connectInFlightDoneRef.current = null;
      }
    },
    [
      refreshContactsFromSidecar,
      refreshIdentityFromSidecar,
      refreshLocalInterfacesFromSidecar,
      loadMessagesFromDb,
      syncConnectionStore,
      syncDiagnosticsFromSidecar,
      hydrateRawPackets,
      catchUpRecentInboundLxmf,
      identityId,
      scheduleLocalInterfaceStatusBurst,
    ],
  );

  const restartStack = useCallback(
    async (opts?: ReticulumRestartOptions): Promise<void> => {
      // Overlapping callers (manual Restart, interface edits, TCP auto-recovery) share one
      // soft restart instead of the later one failing with "already in progress".
      // A restart from an older resume generation bails out early, so only join a same-generation
      // one; a newer caller starts its own and waits on the old flight via connectInFlightDoneRef.
      const generation = resumeGenerationRef.current;
      const suppressAnnounces = opts?.suppressAnnounces === true;
      const running = restartInFlightRef.current;
      if (running?.generation === generation) {
        if (running.suppressAnnounces === suppressAnnounces) {
          return running.promise;
        }
        await running.promise.catch(() => {
          // The prior caller reports its own failure; continue with the requested policy.
        });
        if (resumeGenerationRef.current !== generation) return;
      }
      const promise = restartStackOnce({ suppressAnnounces });
      const entry = { promise, generation, suppressAnnounces };
      restartInFlightRef.current = entry;
      try {
        await promise;
      } finally {
        if (restartInFlightRef.current === entry) restartInFlightRef.current = null;
      }
    },
    [restartStackOnce],
  );

  useEffect(() => {
    connectRef.current = connect;
    restartStackRef.current = restartStack;
  }, [connect, restartStack]);

  useEffect(() => {
    if (state.status !== 'configured' && state.status !== 'connected' && state.status !== 'stale') {
      return;
    }
    if (shouldRunReticulumExpensiveBackgroundWork()) {
      void refreshContactsFromSidecar().catch((e: unknown) => {
        console.debug('[renderer/runtime/useReticulumRuntime] catch:', e);
      });
      void refreshSelfNodeDisplayNameFromSidecar();
    }
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const scheduleNext = () => {
      const peerCount = useReticulumPeerStore.getState().peers.size;
      const baseMs =
        peerCount > LARGE_MESH_NODE_THRESHOLD
          ? RETICULUM_PEER_REFRESH_LARGE_MS
          : RETICULUM_PEER_REFRESH_MS;
      const ms = scaleReticulumBackgroundIntervalMs(baseMs);
      timeoutId = setTimeout(() => {
        if (!shouldRunReticulumExpensiveBackgroundWork()) {
          scheduleNext();
          return;
        }
        const store = useReticulumPeerStore.getState();
        const count = store.peers.size;
        const lastRefreshAt = store.lastRefreshAt ?? 0;
        if (
          count > MEGA_MESH_NODE_THRESHOLD &&
          lastRefreshAt > 0 &&
          Date.now() - lastRefreshAt < MEGA_MESH_FULL_PEER_REFRESH_MAX_AGE_MS
        ) {
          void refreshSelfNodeDisplayNameFromSidecar();
          scheduleNext();
          return;
        }
        void refreshContactsFromSidecar({
          skipNomad: count > LARGE_MESH_NODE_THRESHOLD,
        }).catch((e: unknown) => {
          console.debug('[renderer/runtime/useReticulumRuntime] catch:', e);
        });
        void refreshSelfNodeDisplayNameFromSidecar();
        scheduleNext();
      }, ms);
    };
    scheduleNext();
    return () => {
      if (timeoutId != null) clearTimeout(timeoutId);
    };
  }, [state.status, refreshContactsFromSidecar, refreshSelfNodeDisplayNameFromSidecar]);

  /** Watermarked ring catch-up — safety net when WS lag notices are missed (O(1) work). */
  useEffect(() => {
    if (state.status !== 'configured' && state.status !== 'connected' && state.status !== 'stale') {
      return;
    }
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const scheduleNext = () => {
      timeoutId = setTimeout(() => {
        const diag = getReticulumInboundLxmfDiagnostics();
        const sinceTs = diag.inboundCatchUpWatermarkTs ?? undefined;
        const sinceSeq = diag.inboundCatchUpWatermarkSeq ?? undefined;
        void catchUpRecentInboundLxmf({
          ...(sinceTs != null ? { sinceTs } : {}),
          ...(sinceSeq != null ? { sinceSeq } : {}),
          reason: 'periodic',
        }).catch((e: unknown) => {
          console.warn(
            'mcL1382 [useReticulumRuntime] periodic inbound LXMF catch-up failed ' +
              errLikeToLogString(e),
          );
        });
        scheduleNext();
      }, RETICULUM_INBOUND_LXMF_CATCHUP_MS);
    };
    scheduleNext();
    return () => {
      if (timeoutId != null) clearTimeout(timeoutId);
    };
  }, [state.status, catchUpRecentInboundLxmf]);

  /** Keep nodeStore longName in sync when Network panel updates identity display_name. */
  useEffect(() => {
    return useReticulumIdentityStore.subscribe((identityState, prev) => {
      const next = identityState.identity;
      const prevIdentity = prev.identity;
      if (
        next?.display_name === prevIdentity?.display_name &&
        next?.lxmf_hash === prevIdentity?.lxmf_hash
      ) {
        return;
      }
      if (!next?.lxmf_hash) return;
      selfLxmfHashRef.current = next.lxmf_hash;
      setSelfLxmfHash(next.lxmf_hash);
      persistReticulumSelfLxmfHash(next.lxmf_hash);
      syncSelfNodeFromIdentityStatus(next.lxmf_hash, next.display_name?.trim() || null);
      const nodeId = reticulumHashToNodeId(next.lxmf_hash);
      if (nodeId > 0 && identityId) {
        const connStatus = useConnectionStore.getState().connections[identityId]?.status;
        if (connStatus && connStatus !== 'disconnected') {
          setConnection(identityId, { myNodeNum: nodeId });
        }
      }
    });
  }, [identityId, syncSelfNodeFromIdentityStatus]);

  useEffect(() => {
    if (state.status !== 'configured' && state.status !== 'connected' && state.status !== 'stale') {
      if (localInterfacePollTimeoutRef.current !== null) {
        clearTimeout(localInterfacePollTimeoutRef.current);
      }
      localInterfacePollTimeoutRef.current = null;
      localInterfaceBurstCancelRef.current?.();
      localInterfaceBurstCancelRef.current = null;
      return;
    }

    let cancelled = false;

    let pendingTickOpts: { skipDiagnostics?: boolean } | undefined;

    const scheduleNextPoll = (delayMs: number, opts?: { skipDiagnostics?: boolean }) => {
      if (cancelled) return;
      if (localInterfacePollTimeoutRef.current != null) {
        clearTimeout(localInterfacePollTimeoutRef.current);
      }
      pendingTickOpts = opts;
      localInterfacePollTimeoutRef.current = setTimeout(() => {
        const tickOpts = pendingTickOpts;
        pendingTickOpts = undefined;
        void tick(tickOpts);
      }, delayMs);
    };

    const tick = async (opts?: { skipDiagnostics?: boolean }) => {
      if (!shouldRunReticulumExpensiveBackgroundWork()) {
        scheduleNextPoll(scaleReticulumBackgroundIntervalMs(RETICULUM_LOCAL_HEALTH_POLL_MS));
        return;
      }
      await measureRendererTimingAsync('reticulumPoll:interfaces', async () => {
        try {
          // Propagate rate-limit so we can back off; other refreshLocalInterfaces
          // callers keep the cached-fallback default.
          const generation = ++queueRefreshGenerationRef.current;
          const [interfaceObservation, osSerialPorts] = await Promise.all([
            fetchReticulumInterfacesWithObservation({ propagateRateLimit: true }),
            fetchReticulumSerialPorts({ propagateRateLimit: true }),
          ]);
          const interfaces = interfaceObservation.interfaces;
          if (cancelled) return;
          // Superseded by a newer refresh: keep polling, but do not apply this response.
          if (generation !== queueRefreshGenerationRef.current) {
            scheduleNextPoll(scaleReticulumBackgroundIntervalMs(RETICULUM_LOCAL_HEALTH_POLL_MS));
            return;
          }
          localInterfacesRef.current = interfaces;
          const onlineNames = logReticulumLocalInterfaceHealthChanges(interfaces, osSerialPorts);
          if (onlineNames.length > 0 && interfaceObservation.observedAtMs != null) {
            void clearReticulumInterfaceIssuesForOnlineInterfaces(
              onlineNames,
              interfaceObservation.observedAtMs,
            );
          }
          const queueAgg = aggregateReticulumLocalRfTxQueue(interfaces);
          setQueueStatus(queueAgg);
          const bleConnectGraceExpiresAt = getReticulumBleConnectGraceExpiresAt();
          setLocalInterfaceNeedsAttention(
            collectReticulumInterfaceAlerts(interfaces, osSerialPorts, {
              bleConnectGraceExpiresAt,
              now: Date.now(),
            }).length > 0,
          );
          const health = {
            interfaces,
            osSerialPorts,
            observedAtMs: interfaceObservation.observedAtMs,
            refreshGeneration: generation,
          };
          const peerCount = useReticulumPeerStore.getState().peers.size;
          // Large meshes: rely on WS-debounced diagnostics; avoid pairing a heavy
          // diagnostics bundle with every interface health tick.
          // Resume re-arm passes skipDiagnostics when diagnostics just ran.
          if (peerCount <= LARGE_MESH_NODE_THRESHOLD && !opts?.skipDiagnostics) {
            void syncDiagnosticsFromSidecar(health);
          }
          scheduleNextPoll(
            scaleReticulumBackgroundIntervalMs(
              pickReticulumLocalHealthPollMs(health.interfaces, health.osSerialPorts),
            ),
          );
        } catch (e) {
          if (cancelled) return;
          if (isReticulumSidecarRateLimitError(e)) {
            console.debug('[useReticulumRuntime] local interface poll rate-limited — backing off');
            scheduleNextPoll(scaleReticulumBackgroundIntervalMs(RETICULUM_LOCAL_HEALTH_POLL_MS));
            return;
          }
          console.debug('[useReticulumRuntime] local interface poll ' + errLikeToLogString(e));
          scheduleNextPoll(scaleReticulumBackgroundIntervalMs(RETICULUM_LOCAL_HEALTH_POLL_MS));
        }
      });
    };

    rearmLocalInterfacePollRef.current = (opts) => {
      scheduleNextPoll(0, opts);
    };
    void tick();

    return () => {
      cancelled = true;
      rearmLocalInterfacePollRef.current = null;
      if (localInterfacePollTimeoutRef.current) {
        clearTimeout(localInterfacePollTimeoutRef.current);
        localInterfacePollTimeoutRef.current = null;
      }
      localInterfaceBurstCancelRef.current?.();
      localInterfaceBurstCancelRef.current = null;
    };
  }, [setQueueStatus, state.status, syncDiagnosticsFromSidecar]);

  /** One coalesced full refresh when the window becomes visible on Reticulum or Reticulum becomes active. */
  useEffect(() => {
    if (state.status !== 'configured' && state.status !== 'connected' && state.status !== 'stale') {
      return;
    }
    const onResumeBackground = () => {
      if (!shouldRunReticulumForegroundResumeRefresh()) return;
      // Dedicated timer ref so live WS peer events (which use peerRefreshDebounceRef and skip
      // Nomad on large meshes) cannot cancel foreground Nomad reconciliation or interface rearm.
      scheduleTrailingOnlyRefresh({
        timerRef: backgroundResumeDebounceRef,
        onRefresh: () => {
          if (!shouldRunReticulumExpensiveBackgroundWork() || !isReticulumProtocolVisible()) return;
          void (async () => {
            // Reconcile contacts + Nomad nodes once on foreground resume (500 ms trailing debounce
            // after Reticulum is visible); live WS events do not catch up missed Nomad announces
            // while minimized even on large meshes.
            await Promise.all([
              refreshContactsFromSidecar().catch((e: unknown) => {
                console.debug('[renderer/runtime/useReticulumRuntime] catch:', e);
              }),
              syncDiagnosticsFromSidecar(),
            ]);
            if (!shouldRunReticulumExpensiveBackgroundWork() || !isReticulumProtocolVisible()) {
              return;
            }
            // Diagnostics already refreshed above — skip duplicate work on the rearmed tick.
            rearmLocalInterfacePollRef.current?.({ skipDiagnostics: true });
          })();
        },
        coalesceMs: RETICULUM_BACKGROUND_RESUME_COALESCE_MS,
      });
    };
    const onVisibility = () => {
      // Only fire the full Reticulum resume burst when Reticulum is actually visible;
      // unminimizing on MT/MC/CM must not start a Reticulum refresh storm right before a switch.
      if (shouldRunReticulumForegroundResumeRefresh()) {
        onResumeBackground();
        return;
      }
      // Off-protocol wake: reconcile only when a Reticulum attention badge is showing, so
      // sleep/wake interface latches do not leave a stale ZapOff on the rail. Read the refs
      // so an attention update does not re-run this effect and cancel a pending resume timer.
      if (!shouldRunReticulumExpensiveBackgroundWork()) return;
      if (!localInterfaceNeedsAttentionRef.current && !sidecarIssueNeedsAttentionRef.current) {
        return;
      }
      void (async () => {
        try {
          const lifecycleGeneration = sidecarLifecycleGenerationRef.current;
          const health = await refreshLocalInterfacesFromSidecar();
          if (
            health.refreshGeneration !== queueRefreshGenerationRef.current ||
            lifecycleGeneration !== sidecarLifecycleGenerationRef.current
          ) {
            return;
          }
          await syncDiagnosticsFromSidecar(health);
        } catch (e: unknown) {
          console.debug(
            '[useReticulumRuntime] visibility attention reconcile failed ' + errLikeToLogString(e),
          );
        }
      })();
    };
    document.addEventListener('visibilitychange', onVisibility);
    let previousVisible = getVisibleMeshProtocol();
    const unsubVisible = subscribeVisibleMeshProtocol(() => {
      const next = getVisibleMeshProtocol();
      if (previousVisible !== 'reticulum' && next === 'reticulum') {
        onResumeBackground();
      }
      previousVisible = next;
    });
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      unsubVisible();
      if (backgroundResumeDebounceRef.current) {
        clearTimeout(backgroundResumeDebounceRef.current);
        backgroundResumeDebounceRef.current = null;
      }
    };
  }, [
    state.status,
    refreshContactsFromSidecar,
    syncDiagnosticsFromSidecar,
    refreshLocalInterfacesFromSidecar,
  ]);

  const connectAutomatic = useCallback(async () => {
    await connect();
  }, [connect]);

  const resolveOutboundVia = useCallback((destinationHash: string) => {
    const peer = useReticulumPeerStore.getState().getPeer(destinationHash);
    const pathIface = peer?.interface?.trim() || null;
    return reticulumViaToMessageTransport(
      resolveReticulumOutboundViaFromPath(
        pathIface,
        localInterfacesRef.current,
        getCachedReticulumEffectivePrimaryLocalSerialInterfaceId(),
      ),
    );
  }, []);

  const sendMessage = useCallback(
    async (
      text: string,
      to: number | string,
      replyToHash?: string,
      pendingId?: string,
      replyPreviewText?: string,
    ) => {
      if (!identityId) return;
      const destination =
        typeof to === 'string'
          ? to
          : (reticulumHashForNodeId(to) ?? resolveReticulumDestinationHash(to) ?? String(to));
      // New outbound: allow a later link-timeout bridge to fail this attempt
      // (do not permanently skip the dest after a prior bridge apply).
      clearLinkTimeoutDestProcessed(processedLinkTimeoutDestsRef.current, destination);
      const body: Record<string, unknown> = {
        destination_hash: destination,
        text,
      };
      if (replyToHash) {
        body.reply_to_hash = replyToHash;
        body.reply_to_id = replyToHash;
      }
      const quote = replyPreviewText?.trim();
      if (quote) {
        body.reply_preview_text = quote;
      }
      try {
        const res = (await withReticulumIpcSendDeadline(
          window.electronAPI.reticulum.proxyPost('/api/v1/lxmf/send', body),
        )) as {
          ok?: boolean;
          error?: string;
          message?: ReticulumLxmfPayload;
          sent_via?: string;
          delivery_method?: string;
          delivery_status?: string;
        };
        if (res?.ok === false) {
          if (res.error === 'no_propagation_node') {
            throw new Error('no_propagation_node');
          }
          throw new Error(res.error ?? 'LXMF send rejected by sidecar');
        }
        const lxmfPayload = extractLxmfPayloadFromSendResponse(res);
        if (lxmfPayload) {
          const hash = lxmfPayload.message_hash;
          const outboundStatus = 'sending' as const;
          // Sync ingest on the send path so Completes cannot race behind a demoting echo.
          const ingestOutboundSend = () => {
            ingestReticulumLxmfPayloadWithSideEffects(identityId, lxmfPayload, {
              selfLxmfHash: selfLxmfHash ?? undefined,
            });
          };
          if (pendingId && hash) {
            renameMessageId(identityId, pendingId, hash);
            const replacesMessageHash = shouldDeletePriorReticulumOutboundHash(pendingId, hash)
              ? pendingId
              : undefined;
            ingestReticulumLxmfPayloadWithSideEffects(identityId, lxmfPayload, {
              selfLxmfHash: selfLxmfHash ?? undefined,
              replacesMessageHash,
            });
            // Terminal WS may have arrived before rename; apply buffered Completes/Fails.
            flushPendingReticulumOutboundDeliveryStatus(identityId, hash);
            const afterFlush = useMessageStore.getState().messages[identityId]?.[hash]?.status;
            if (afterFlush !== 'acked' && afterFlush !== 'failed') {
              updateMessageStatus(identityId, hash, outboundStatus);
            }
          } else {
            ingestOutboundSend();
            if (hash) {
              flushPendingReticulumOutboundDeliveryStatus(identityId, hash);
            }
            if (pendingId) {
              const afterFlush = hash
                ? useMessageStore.getState().messages[identityId]?.[hash]?.status
                : undefined;
              if (afterFlush !== 'acked' && afterFlush !== 'failed') {
                updateMessageStatus(identityId, pendingId, outboundStatus);
              }
            }
          }
        } else if (pendingId) {
          updateMessageStatus(identityId, pendingId, 'failed', 'LXMF send returned no payload');
        }
      } catch (e) {
        if (pendingId) {
          const errStr = errLikeToLogString(e);
          const proxyKey = reticulumProxyErrorToI18nKey(errStr);
          const userMessage = errStr.includes('no_propagation_node')
            ? i18n.t('chatPanel.reticulumNoPropagationNode')
            : proxyKey
              ? i18n.t(asAppTranslationKey(proxyKey))
              : isReticulumIpcSendTimeout(e)
                ? i18n.t('chatPanel.reticulumSendTimeout')
                : i18n.t('chatPanel.reticulumSendFailed');
          updateMessageStatus(identityId, pendingId, 'failed', userMessage);
        }
        throw e;
      }
    },
    [identityId, selfLxmfHash],
  );

  useEffect(() => {
    sendMessageRef.current = (text, to, replyToHash, pendingId) => {
      void sendMessage(text, to, replyToHash, pendingId).catch((e: unknown) => {
        console.warn(
          'mcL1383 [useReticulumRuntime] auto-resend send failed ' + errLikeToLogString(e),
        );
      });
    };
  }, [sendMessage]);

  const sendReaction = useCallback(
    async (glyph: string, replyId: number, channel: number) => {
      touch(channel);
      if (!identityId) throw new Error('chatPanel.reactionFailed');
      const storeMessages = Object.values(useMessageStore.getState().messages[identityId] ?? {});
      const targetMsg = storeMessages.find(
        (m) => m.timestamp === replyId || m.reticulumMessageHash === String(replyId),
      );
      if (!targetMsg?.reticulumMessageHash) throw new Error('chatPanel.reactionFailed');
      const peerHash =
        targetMsg.from === selfNodeId
          ? resolveReticulumDestinationHash(targetMsg.to)
          : targetMsg.reticulumSenderHash;
      if (!peerHash) throw new Error('chatPanel.reactionFailed');
      const res = (await withReticulumIpcSendDeadline(
        window.electronAPI.reticulum.proxyPost('/api/v1/lxmf/reaction', {
          destination_hash: peerHash,
          target_hash: targetMsg.reticulumMessageHash,
          emoji: glyph,
        }),
      )) as { ok?: boolean; message?: ReticulumLxmfPayload; error?: string };
      if (res?.ok === false) {
        throw new Error(res.error ?? 'LXMF reaction failed');
      }
      if (res?.message) {
        const payload = extractLxmfPayloadFromSendResponse(res) ?? res.message;
        if (payload) ingestLxmfPayload(payload);
      }
    },
    [identityId, ingestLxmfPayload, selfNodeId],
  );

  const getFullNodeLabel = useCallback(
    (nodeId: number) => {
      if (!identityId) return String(nodeId);
      const normalizedId = nodeId >>> 0;
      const isSelf = selfNodeId != null && normalizedId === selfNodeId;
      if (isSelf) {
        const identity = useReticulumIdentityStore.getState().identity;
        const stored = useNodeStore.getState().nodes[identityId]?.[normalizedId]?.longName;
        return resolveReticulumSelfFullLabel(
          {
            identityDisplayName: identity?.display_name,
            lxmfHash: selfLxmfHash ?? identity?.lxmf_hash ?? null,
            storedLongName: stored,
          },
          normalizedId,
        );
      }
      const stored = useNodeStore.getState().nodes[identityId]?.[normalizedId]?.longName;
      if (stored) return stored;
      const hash = resolveReticulumDestinationHash(normalizedId);
      return (
        hash?.replace(/[^0-9a-f]/gi, '').slice(0, 12) ?? normalizedId.toString(16).toUpperCase()
      );
    },
    [identityId, selfNodeId, selfLxmfHash],
  );

  const getPickerStyleNodeLabel = useCallback(
    (nodeId: number) => {
      if (!identityId) return String(nodeId);
      const normalizedId = nodeId >>> 0;
      const isSelf = selfNodeId != null && normalizedId === selfNodeId;
      if (isSelf) {
        const identity = useReticulumIdentityStore.getState().identity;
        const stored = useNodeStore.getState().nodes[identityId]?.[normalizedId]?.longName;
        return resolveReticulumSelfHeaderLabel({
          identityDisplayName: identity?.display_name,
          lxmfHash: selfLxmfHash ?? identity?.lxmf_hash ?? null,
          storedLongName: stored,
        });
      }
      return getFullNodeLabel(normalizedId);
    },
    [identityId, selfNodeId, selfLxmfHash, getFullNodeLabel],
  );

  const getNodes = useCallback(() => [...nodes.values()], [nodes]);

  const refreshNodesFromDb = useCallback(async () => {
    await refreshContactsFromSidecar();
  }, [refreshContactsFromSidecar]);

  const setNodeFavorited = useCallback(
    async (nodeId: number, favorited: boolean) => {
      if (!identityId) return;
      const hash = resolveReticulumDestinationHash(nodeId);
      if (!hash) return;
      const existing = useNodeStore.getState().nodes[identityId]?.[nodeId];
      if (existing) {
        upsertNodeRecord(identityId, { ...existing, favorited });
      }
      await useReticulumPeerStore.getState().toggleFavorite(hash, favorited);
    },
    [identityId],
  );

  const onPowerSuspend = useCallback(() => {
    resumeGenerationRef.current += 1;
    // Pause shell auto-reconnect / transfer retry storms while the machine sleeps.
    useRnshSessionStore.getState().clearAll();
    useRncpTransferStore.getState().clearAll();
    const hadBleRnode = localInterfacesRef.current.some(
      (row) => row.enabled && isReticulumBleRnodeInterfaceRow(row),
    );
    powerSuspendHadBleRnodeRef.current = hadBleRnode;
    if (!hadBleRnode) {
      return;
    }
    // Stop the sidecar so CoreBluetooth/btleplug does not keep a zombie BLE RNode session
    // across sleep (macOS tears GATT without a cooperative detach).
    void window.electronAPI.reticulum.stop().catch((e: unknown) => {
      console.debug('[useReticulumRuntime] power suspend stop ' + errLikeToLogString(e));
    });
  }, []);

  const onPowerResume = useCallback(() => {
    if (suppressReconnectRef.current) {
      console.debug('[useReticulumRuntime] power resume — skip reconnect (user disconnect)');
      return;
    }
    const forceFresh = powerSuspendHadBleRnodeRef.current;
    powerSuspendHadBleRnodeRef.current = false;
    void connect({ reuseIfRunning: !forceFresh }).catch((e: unknown) => {
      console.warn(
        'mcL1384 [useReticulumRuntime] power resume reconnect failed ' + errLikeToLogString(e),
      );
    });
  }, [connect]);

  const resolvedQueueStatus =
    state.status === 'configured' || state.status === 'connected' || state.status === 'stale'
      ? queueStatus
      : null;

  const runtime = useMemo(
    () => ({
      state,
      identityId: identityId,
      selfNodeId,
      mqttStatus: null,
      mqttConnectionLoss: null,
      localInterfaceNeedsAttention,
      sidecarIssueNeedsAttention,
      messages: [],
      nodes,
      deviceOwner: null,
      deviceLogs: [],
      rawPackets,
      clearRawPackets,
      hydrateRawPackets,
      queueStatus: resolvedQueueStatus,
      ourPosition: null,
      gpsLoading: false,
      telemetry: null,
      signalTelemetry: null,
      environmentTelemetry: null,
      traceRouteResults: new Map(),
      neighborInfo: new Map(),
      channels: [],
      channelConfigs: [],
      moduleConfigs: {},
      waypoints: [],
      telemetryEnabled: null,
      telemetryDeviceUpdateInterval: undefined,
      connect,
      connectAutomatic,
      disconnect,
      restartStack,
      onPowerSuspend,
      onPowerResume,
      prepareRfConnect: async () => {},
      attachRfSession: async () => {},
      handleRfConnectFailure: async () => {},
      finalizeDriverDisconnect: async () => {
        await disconnect();
      },
      sendMessage,
      sendReaction,
      resolveOutboundVia,
      setNodeFavorited,
      refreshNodesFromDb,
      refreshMessagesFromDb,
      requestRefresh: refreshContactsFromSidecarForced,
      requestSoftRefresh: refreshContactsFromSidecarSoft,
      syncDiagnostics: syncDiagnosticsFromSidecar,
      getNodes,
      getFullNodeLabel,
      getPickerStyleNodeLabel,
    }),
    [
      state,
      identityId,
      selfNodeId,
      localInterfaceNeedsAttention,
      sidecarIssueNeedsAttention,
      nodes,
      connect,
      connectAutomatic,
      disconnect,
      restartStack,
      onPowerSuspend,
      onPowerResume,
      clearRawPackets,
      hydrateRawPackets,
      rawPackets,
      resolvedQueueStatus,
      sendMessage,
      sendReaction,
      resolveOutboundVia,
      setNodeFavorited,
      refreshNodesFromDb,
      refreshMessagesFromDb,
      refreshContactsFromSidecarForced,
      refreshContactsFromSidecarSoft,
      syncDiagnosticsFromSidecar,
      getNodes,
      getFullNodeLabel,
      getPickerStyleNodeLabel,
    ],
  );

  useEffect(() => {
    if (!identityId) return;
    void useBlockStore.getState().load('reticulum', identityId);
  }, [identityId]);

  useEffect(() => {
    registerReticulumSession({
      connect,
      connectAutomatic,
      disconnect,
      restartStack,
      finalizeDriverDisconnect: disconnect,
      selfNodeId,
      getFullNodeLabel,
      sendMessage,
      sendReaction,
      handleSidecarEvent,
      resolveOutboundVia,
    });
    return () => {
      registerReticulumSession(null);
    };
  }, [
    connect,
    connectAutomatic,
    disconnect,
    restartStack,
    selfNodeId,
    getFullNodeLabel,
    sendMessage,
    sendReaction,
    handleSidecarEvent,
    resolveOutboundVia,
  ]);

  return runtime;
}
