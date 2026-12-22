/**
 * Runtime side effects for MeshCore pushes that `MeshCoreProtocol` decodes into `DomainEvent`s
 * (hop ACK 130, message-waiting 131, RF RX 136, CLI data responses, disconnect).
 *
 * Every handler runs off `PacketRouter` — this module never subscribes to the SDK event bus.
 *
 * Failure point: DB / MQTT IPC rejections are logged; Zustand stores and hook state stay
 * authoritative for the UI.
 */
import type { Dispatch, RefObject, SetStateAction } from 'react';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { getIdentityChatMessages } from '@/renderer/lib/identityStoreReads';
import { redactMeshcoreCliSecretsInText } from '@/shared/meshcoreCliSecrets';
import { withTimeout } from '@/shared/withTimeout';

import { packetRouter } from '../../lib/drivers/PacketRouter';
import { ingestMeshcoreCompanionChannelData } from '../../lib/meshcore/meshcoreChannelDataIngest';
import {
  applyMeshcoreDmAckToPending,
  syncMeshcoreDmAckToMessageStore,
} from '../../lib/meshcore/meshcoreDmAckRuntime';
import type { DeviceLogEntry, MeshCoreConnection } from '../../lib/meshcore/meshcoreHookTypes';
import { createMeshcoreMqttPacketLogBucket } from '../../lib/meshcore/meshcoreMqttPacketLogThrottle';
import { handleMeshcoreRfRx, type MeshcoreRfRxDeps } from '../../lib/meshcore/meshcoreRfRxRuntime';
import { resetMeshcoreSessionCaches } from '../../lib/meshcore/meshcoreSessionCaches';
import { processMeshcoreWaitingMessageItem } from '../../lib/meshcoreProcessWaitingMessageItem';
import { resetMeshcoreRepeaterRpcInFlightOnDisconnect } from '../../lib/meshcoreRepeaterRpcInFlight';
import {
  meshcoreSortedStorePrior,
  upsertMeshcoreMessageWithDedup,
} from '../../lib/meshcoreStoreDedup';
import { resetMeshcoreTracePathMultiplexOnDisconnect } from '../../lib/meshcoreTracePathMultiplex';
import { meshcoreIsPlaceholderNodeLongName } from '../../lib/meshcoreUtils';
import {
  normalizeMeshcoreWaitingMessageBatch,
  normalizeMeshcoreWaitingMessageItem,
} from '../../lib/meshcoreWaitingMessageItem';
import {
  abandonMeshcoreSilentBulkAttempt,
  beginMeshcoreSilentBulkAttempt,
  isMeshcoreCompanionDrainDeferred,
  isMeshcoreGetWaitingMessagesTimeoutError,
  isMeshcoreSilentBulkAttemptCurrent,
  isMeshcoreSyncNextMessageTimeoutError,
  isMeshcoreWaitingMessagesBulkFallbackError,
  isMeshcoreWaitingMessagesTransportDeadError,
  logMeshcoreWaitingMessagesDrainError,
  markMeshcoreMsgWaitingEvent,
  noteMeshcoreSilentBulkSuccess,
  noteMeshcoreSilentBulkTimeout,
  resetMeshcoreWaitingMessagesDrainSchedule,
  scheduleMeshcoreWaitingMessagesDrain,
  shouldActivateWaitingMessagesBanner,
  shouldPreferMeshcoreSilentIncrementalDrain,
  waitingMessagesDrainTimeoutMs,
} from '../../lib/meshcoreWaitingMessagesDrain';
import type { DomainEvent } from '../../lib/protocols/Protocol';
import { noteSerialDeliveryFailure } from '../../lib/serialDeliveryHealth';
import { meshNodeToNodeRecord } from '../../lib/storeRecordAdapters';
import {
  MESHCORE_SYNC_NEXT_MESSAGE_MAX_PER_DRAIN,
  MESHCORE_SYNC_NEXT_MESSAGE_TIMEOUT_MS,
  MESHCORE_WAITING_MESSAGES_BATCH_YIELD,
} from '../../lib/timeConstants';
import type { ChatMessage, MeshNode } from '../../lib/types';
import { getConnection } from '../../stores/connectionStore';
import type { NodeRecord } from '../../stores/nodeStore';
import { upsertNodeRecordsForIdentity, useNodeStore } from '../../stores/nodeStore';
import { usePathHistoryStore } from '../../stores/pathHistoryStore';
import type {
  MeshcoreConnSideEffectsCtx,
  ProcessWaitingMessagesOptions,
  ProcessWaitingMessagesResult,
} from './meshcoreConnSideEffectsCtx';
import {
  isMeshcoreRoomChatMessage,
  MAX_DEVICE_LOGS,
  meshcoreDmAckKeyU32,
  messageToDbRow,
} from './meshcoreHookPreamble';
import {
  getMeshcoreProcessWaitingMessagesInFlight,
  requestMeshcoreWaitingMessagesFollowUp,
  requestMeshcoreWaitingMessagesForceFollowUp,
  requestMeshcoreWaitingMessagesManualFollowUp,
  resetMeshcoreProcessWaitingMessagesSync,
  resetMeshcoreWaitingMessagesSilentFollowUpChain,
  setMeshcoreProcessWaitingMessagesInFlight,
  takeMeshcoreWaitingMessagesFollowUp,
  takeMeshcoreWaitingMessagesForceFollowUp,
  takeMeshcoreWaitingMessagesManualFollowUp,
} from './meshcoreWaitingMessagesSyncState';

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

// --- Waiting messages (event 131) drain — module-level so the flush/ingest steps stay
// shallow closures instead of nesting inside attach → processWaitingMessages → async IIFE. ---

type WaitingMessageItemDeps = Parameters<typeof processMeshcoreWaitingMessageItem>[1];

interface MeshcoreWaitingMessagesDrainDeps {
  meshcoreHookMountedRef: RefObject<boolean>;
  meshcoreIdentityIdRef: RefObject<string | null>;
  /** True while this attach's drain is still the live session (false after detach). */
  isDrainCurrent: () => boolean;
  /** Identity captured when this drain started — flush must not follow a later identity switch. */
  boundIdentityId: string | null;
  /** Companion node id captured with the identity. Fallback DB rows must stay on this radio. */
  boundRadioNodeId: number;
  /** Live radio number, used only while this drain's identity is still current. */
  readRadioNodeId: () => number;
  connectionType: 'ble' | 'serial' | 'tcp';
  readNodes: () => Map<number, MeshNode>;
  addMessagesBatch: (msgs: ChatMessage[]) => void;
  buildItemDeps: (workingNodes: Map<number, MeshNode>) => WaitingMessageItemDeps;
  setWaitingMessagesSyncActive: Dispatch<SetStateAction<boolean>>;
  setWaitingMessagesSyncProgress: Dispatch<
    SetStateAction<{ processed: number; total: number } | null>
  >;
  setWaitingMessagesCount: Dispatch<SetStateAction<number>>;
  setWaitingMessagesSilentDrainActive: Dispatch<SetStateAction<boolean>>;
}

interface MeshcoreWaitingMessagesDrainState {
  processed: number;
  bannerActive: boolean;
  /** Silent bulk X/Y or Sync-now banner; fallback uses processed-only (syncTotal 0). */
  progressActive: boolean;
  /** When progressActive and syncTotal > 0 → X/Y; when syncTotal === 0 → processed-only. */
  syncTotal: number;
  /** Mutated in place (pushed/cleared) rather than reassigned so helpers can share the reference. */
  pendingMessages: ChatMessage[];
  dirtyNodeIds: Set<number>;
  workingNodes: Map<number, MeshNode>;
}

/**
 * Waiting-drain mutations are last_heard (+ optional channel display-name). Rebuild patches
 * against the live store row so concurrent RF SNR/RSSI / advert-name writes aren't overwritten
 * by the start-of-drain `workingNodes` snapshot. Only apply snapshot names when live is empty
 * or a Node-HEX placeholder (channel enrichment upgrades placeholders only).
 */
function collectDirtyWaitingNodeRecords(
  identityId: string,
  dirtyNodeIds: Set<number>,
  workingNodes: Map<number, MeshNode>,
): NodeRecord[] {
  const liveById = useNodeStore.getState().nodes[identityId] ?? {};
  const out: NodeRecord[] = [];
  for (const nodeId of dirtyNodeIds) {
    const working = workingNodes.get(nodeId);
    if (!working) continue;
    const live = liveById[nodeId];
    if (!live) {
      out.push(meshNodeToNodeRecord(working));
      continue;
    }
    const nextLastHeard = Math.max(live.lastHeardAt ?? 0, working.last_heard ?? 0);
    const patch: NodeRecord = { nodeId, lastHeardAt: nextLastHeard };
    const workingLong = working.long_name?.trim();
    const workingShort = working.short_name?.trim();
    const liveLong = (live.longName ?? '').trim();
    const liveShort = (live.shortName ?? '').trim();
    if (
      workingLong &&
      workingLong !== liveLong &&
      (!liveLong || meshcoreIsPlaceholderNodeLongName(liveLong, nodeId))
    ) {
      patch.longName = workingLong;
    }
    if (
      workingShort &&
      workingShort !== liveShort &&
      (!liveShort || meshcoreIsPlaceholderNodeLongName(liveShort, nodeId))
    ) {
      patch.shortName = workingShort;
    }
    if (
      nextLastHeard === (live.lastHeardAt ?? 0) &&
      patch.longName === undefined &&
      patch.shortName === undefined
    ) {
      continue;
    }
    out.push(patch);
  }
  return out;
}

interface FlushMeshcoreWaitingBatchOptions {
  pendingMessages: ChatMessage[];
  dirtyNodeIds: Set<number>;
  workingNodes: Map<number, MeshNode>;
  identityId: string | null;
  addMessagesBatch: (msgs: ChatMessage[]) => void;
}

function flushMeshcoreWaitingBatch(opts: FlushMeshcoreWaitingBatchOptions): void {
  if (opts.pendingMessages.length > 0) {
    opts.addMessagesBatch(opts.pendingMessages);
    opts.pendingMessages.length = 0;
  }
  if (opts.dirtyNodeIds.size === 0) return;
  // Retain dirty ids when identity isn't bound yet so the next flush can retry.
  if (!opts.identityId) return;
  const dirtyRecords = collectDirtyWaitingNodeRecords(
    opts.identityId,
    opts.dirtyNodeIds,
    opts.workingNodes,
  );
  if (dirtyRecords.length > 0) {
    upsertNodeRecordsForIdentity(opts.identityId, dirtyRecords);
  }
  opts.dirtyNodeIds.clear();
}

/** Persist under the drain's identity. addMessagesBatch follows the live ref, which teardown nulls. */
function persistMeshcoreWaitingMessages(
  identityId: string,
  batch: ChatMessage[],
  radioNodeId: number,
): void {
  for (const msg of batch) {
    const result = upsertMeshcoreMessageWithDedup(identityId, msg);
    if (!(result.inserted || result.storeUpdated)) continue;
    const skipSendingRoomPersist =
      result.message.status === 'sending' && isMeshcoreRoomChatMessage(result.message);
    if (skipSendingRoomPersist) continue;
    void window.electronAPI.db
      .saveMeshcoreMessage(messageToDbRow(result.message, radioNodeId, identityId))
      .catch((e: unknown) => {
        console.warn(
          'mcL1547 [meshcoreConnSideEffects] saveMeshcoreMessage (waiting batch) error ' +
            errLikeToLogString(e),
        );
      });
  }
}

function flushMeshcoreWaitingState(
  state: MeshcoreWaitingMessagesDrainState,
  deps: Pick<
    MeshcoreWaitingMessagesDrainDeps,
    | 'isDrainCurrent'
    | 'boundIdentityId'
    | 'boundRadioNodeId'
    | 'readRadioNodeId'
    | 'addMessagesBatch'
    | 'meshcoreIdentityIdRef'
  >,
): void {
  // No identity to attach the cursor to — the batch cannot be stored.
  if (!deps.boundIdentityId) {
    if (!deps.isDrainCurrent()) {
      state.pendingMessages.length = 0;
      state.dirtyNodeIds.clear();
    } else {
      flushMeshcoreWaitingBatch({
        pendingMessages: state.pendingMessages,
        dirtyNodeIds: state.dirtyNodeIds,
        workingNodes: state.workingNodes,
        identityId: null,
        addMessagesBatch: deps.addMessagesBatch,
      });
    }
    return;
  }
  const liveMatches =
    deps.isDrainCurrent() && deps.meshcoreIdentityIdRef.current === deps.boundIdentityId;
  flushMeshcoreWaitingBatch({
    pendingMessages: state.pendingMessages,
    dirtyNodeIds: state.dirtyNodeIds,
    workingNodes: state.workingNodes,
    identityId: deps.boundIdentityId,
    // Identity switch or detach: do not write through the live ref.
    addMessagesBatch: liveMatches
      ? deps.addMessagesBatch
      : (msgs) => {
          const liveRadio = deps.readRadioNodeId();
          const radioNodeId =
            deps.boundRadioNodeId > 0
              ? deps.boundRadioNodeId
              : deps.meshcoreIdentityIdRef.current === deps.boundIdentityId && liveRadio > 0
                ? liveRadio
                : deps.boundRadioNodeId;
          persistMeshcoreWaitingMessages(deps.boundIdentityId!, msgs, radioNodeId);
        },
  });
}

async function ingestMeshcoreWaitingMessageItem(
  item: ReturnType<typeof normalizeMeshcoreWaitingMessageItem>,
  state: MeshcoreWaitingMessagesDrainState,
  deps: Pick<MeshcoreWaitingMessagesDrainDeps, 'buildItemDeps' | 'setWaitingMessagesSyncProgress'>,
): Promise<void> {
  if (!item) return;
  try {
    const result = processMeshcoreWaitingMessageItem(item, deps.buildItemDeps(state.workingNodes));
    if (result.nodesDirty) {
      for (const nodeId of result.updatedNodeIds) state.dirtyNodeIds.add(nodeId);
    }
    if (result.pendingMessages.length > 0) {
      state.pendingMessages.push(...result.pendingMessages);
    }
    state.processed += 1;
    if (state.progressActive) {
      deps.setWaitingMessagesSyncProgress({
        processed: state.processed,
        total: state.syncTotal,
      });
    }
  } catch (e: unknown) {
    console.warn(
      'mcL0701 [meshcoreConnSideEffects] processWaitingMessages ingest error ' +
        errLikeToLogString(e),
    );
  }
  await yieldToEventLoop();
}

/** Manual sync (Chat "Sync now") — fetches the full queue and shows the sync-progress banner. */
async function drainWaitingMessagesManual(
  conn: MeshCoreConnection,
  state: MeshcoreWaitingMessagesDrainState,
  deps: MeshcoreWaitingMessagesDrainDeps,
): Promise<void> {
  const msgs = await withTimeout(
    conn.getWaitingMessages(),
    waitingMessagesDrainTimeoutMs(true, deps.connectionType),
    'MeshCore getWaitingMessages',
  );
  if (!deps.meshcoreHookMountedRef.current) return;
  const arr = normalizeMeshcoreWaitingMessageBatch(msgs);
  const total = arr.length;
  state.syncTotal = total;
  if (shouldActivateWaitingMessagesBanner(true, total)) {
    state.bannerActive = true;
    state.progressActive = true;
    deps.setWaitingMessagesSyncActive(true);
    deps.setWaitingMessagesSyncProgress(null);
    deps.setWaitingMessagesCount(total);
    deps.setWaitingMessagesSyncProgress({ processed: 0, total });
  } else if (total === 0) {
    return;
  }
  for (const m of arr) {
    if (!deps.meshcoreHookMountedRef.current) break;
    await ingestMeshcoreWaitingMessageItem(m, state, deps);
    if (
      state.processed % MESHCORE_WAITING_MESSAGES_BATCH_YIELD === 0 ||
      state.pendingMessages.length >= MESHCORE_WAITING_MESSAGES_BATCH_YIELD
    ) {
      flushMeshcoreWaitingState(state, deps);
    }
  }
  flushMeshcoreWaitingState(state, deps);
}

/** Result of one incremental MsgWaiting drain pass. */
type MeshcoreIncrementalDrainResult = 'ok' | 'stopped' | 'transport-dead';

/** Pull queued messages via syncNextMessage (fallback / empty-queue end). */
async function drainWaitingMessagesIncremental(
  conn: MeshCoreConnection,
  state: MeshcoreWaitingMessagesDrainState,
  deps: MeshcoreWaitingMessagesDrainDeps,
  syncNextTimeoutMs: number = MESHCORE_SYNC_NEXT_MESSAGE_TIMEOUT_MS,
): Promise<MeshcoreIncrementalDrainResult> {
  let silentDrainExhaustedCap = false;
  for (let i = 0; i < MESHCORE_SYNC_NEXT_MESSAGE_MAX_PER_DRAIN; i += 1) {
    if (!deps.meshcoreHookMountedRef.current) break;
    let raw: unknown;
    try {
      raw = await withTimeout(
        conn.syncNextMessage(),
        syncNextTimeoutMs,
        'MeshCore syncNextMessage',
      );
    } catch (e: unknown) {
      console.debug('[renderer/hooks/meshcore/meshcoreConnSideEffects] catch:', e);
      if (isMeshcoreSyncNextMessageTimeoutError(e)) {
        break;
      }
      if (isMeshcoreWaitingMessagesTransportDeadError(e)) {
        // TCP OpenHop / peer FIN mid-drain — leave Sync now visible; reopen owns recovery.
        logMeshcoreWaitingMessagesDrainError(
          'incremental syncNextMessage transport dead',
          e,
          false,
        );
        flushMeshcoreWaitingState(state, deps);
        return 'transport-dead';
      }
      throw e;
    }
    const item = normalizeMeshcoreWaitingMessageItem(raw);
    if (!item) break;
    await ingestMeshcoreWaitingMessageItem(item, state, deps);
    // Re-check after await — unmount during ingest must not flush / chain follow-ups.
    if (!deps.meshcoreHookMountedRef.current) return 'stopped';
    if (i === MESHCORE_SYNC_NEXT_MESSAGE_MAX_PER_DRAIN - 1) {
      silentDrainExhaustedCap = true;
    }
  }
  if (!deps.meshcoreHookMountedRef.current) return 'stopped';
  if (silentDrainExhaustedCap) {
    requestMeshcoreWaitingMessagesFollowUp();
  }
  flushMeshcoreWaitingState(state, deps);
  return 'ok';
}

/**
 * Silent auto-drain (event 131): prefer bulk getWaitingMessages for speed; on timeout/transient
 * fall back to syncNextMessage. Never tears down the connection from this path.
 */
async function drainWaitingMessagesSilent(
  conn: MeshCoreConnection,
  state: MeshcoreWaitingMessagesDrainState,
  deps: MeshcoreWaitingMessagesDrainDeps,
  opts?: { incrementalOnly?: boolean; syncNextTimeoutMs?: number },
): Promise<ProcessWaitingMessagesResult> {
  const syncNextTimeoutMs = opts?.syncNextTimeoutMs ?? MESHCORE_SYNC_NEXT_MESSAGE_TIMEOUT_MS;
  const preferIncremental =
    opts?.incrementalOnly || shouldPreferMeshcoreSilentIncrementalDrain(deps.connectionType);
  if (preferIncremental) {
    // Incremental success must not clear the silent-bulk timeout circuit — only a real
    // getWaitingMessages success (below) or disconnect/teardown reset may re-probe bulk.
    const incrementalResult = await drainWaitingMessagesIncremental(
      conn,
      state,
      deps,
      syncNextTimeoutMs,
    );
    if (incrementalResult === 'transport-dead') {
      // Fail open to Sync now when TCP died before we knew a queue depth.
      if (deps.isDrainCurrent()) {
        deps.setWaitingMessagesCount((n) => (n > 0 ? n : 1));
      }
      return 'transport-dead';
    }
    return incrementalResult === 'stopped' ? 'skipped' : 'ok';
  }

  const attemptId = beginMeshcoreSilentBulkAttempt();

  try {
    const msgs = await withTimeout(
      conn.getWaitingMessages(),
      waitingMessagesDrainTimeoutMs(false, deps.connectionType),
      'MeshCore getWaitingMessages',
    );
    if (!isMeshcoreSilentBulkAttemptCurrent(attemptId)) {
      console.debug(
        '[renderer/hooks/meshcore/meshcoreConnSideEffects] late bulk after abandon ignored',
      );
      return 'skipped';
    }
    if (!deps.meshcoreHookMountedRef.current) return 'skipped';
    noteMeshcoreSilentBulkSuccess();
    const arr = normalizeMeshcoreWaitingMessageBatch(msgs);
    if (arr.length === 0) {
      return 'ok';
    }
    state.syncTotal = arr.length;
    state.progressActive = true;
    deps.setWaitingMessagesSyncProgress({ processed: 0, total: arr.length });
    for (const m of arr) {
      if (!deps.meshcoreHookMountedRef.current) return 'skipped';
      if (!isMeshcoreSilentBulkAttemptCurrent(attemptId)) return 'skipped';
      await ingestMeshcoreWaitingMessageItem(m, state, deps);
      // Re-check after await — unmount/supersession must not flush partial state.
      if (!deps.meshcoreHookMountedRef.current) return 'skipped';
      if (!isMeshcoreSilentBulkAttemptCurrent(attemptId)) return 'skipped';
      if (
        state.processed % MESHCORE_WAITING_MESSAGES_BATCH_YIELD === 0 ||
        state.pendingMessages.length >= MESHCORE_WAITING_MESSAGES_BATCH_YIELD
      ) {
        flushMeshcoreWaitingState(state, deps);
      }
    }
    if (!deps.meshcoreHookMountedRef.current) return 'skipped';
    if (!isMeshcoreSilentBulkAttemptCurrent(attemptId)) return 'skipped';
    flushMeshcoreWaitingState(state, deps);
    return 'ok';
  } catch (e: unknown) {
    if (isMeshcoreWaitingMessagesTransportDeadError(e)) {
      // Transport dead — reconnect owns link; do not fallback or disconnect here.
      logMeshcoreWaitingMessagesDrainError('silent bulk transport dead', e, false);
      if (deps.isDrainCurrent()) {
        deps.setWaitingMessagesCount((n) => (n > 0 ? n : 1));
      }
      return 'transport-dead';
    }
    if (
      isMeshcoreWaitingMessagesBulkFallbackError(e) ||
      isMeshcoreGetWaitingMessagesTimeoutError(e)
    ) {
      // Lifecycle reset / a newer drain may have already superseded this attempt.
      const stillOwner = isMeshcoreSilentBulkAttemptCurrent(attemptId);
      // Abandon bulk ownership so a late getWaitingMessages resolve cannot ingest.
      abandonMeshcoreSilentBulkAttempt(attemptId);
      if (!stillOwner || !deps.meshcoreHookMountedRef.current) return 'skipped';
      if (isMeshcoreGetWaitingMessagesTimeoutError(e)) {
        const tripped = noteMeshcoreSilentBulkTimeout();
        if (tripped) {
          console.debug(
            '[useMeshcoreRuntime] silent bulk getWaitingMessages circuit-open; skipping bulk until reconnect',
          );
        }
      }
      logMeshcoreWaitingMessagesDrainError('silent bulk fallback to syncNextMessage', e, false);
      state.syncTotal = 0;
      state.progressActive = true;
      deps.setWaitingMessagesSyncProgress({ processed: 0, total: 0 });
      if (!deps.meshcoreHookMountedRef.current) return 'skipped';
      const incrementalResult = await drainWaitingMessagesIncremental(
        conn,
        state,
        deps,
        syncNextTimeoutMs,
      );
      if (incrementalResult === 'transport-dead') {
        if (deps.isDrainCurrent()) {
          deps.setWaitingMessagesCount((n) => (n > 0 ? n : 1));
        }
        return 'transport-dead';
      }
      return incrementalResult === 'stopped' ? 'skipped' : 'ok';
    }
    throw e;
  }
}

/**
 * Runs one waiting-messages drain (manual full sync or silent incremental) and manages the
 * sync-progress banner / silent-drain UI flag around it. Mirrors the original inline async IIFE
 * inside `processWaitingMessages`, minus the in-flight bookkeeping (owned by the caller).
 */
async function runMeshcoreWaitingMessagesDrain(
  conn: MeshCoreConnection,
  options: { showSyncBanner: boolean; incrementalOnly?: boolean; syncNextTimeoutMs?: number },
  deps: MeshcoreWaitingMessagesDrainDeps,
): Promise<ProcessWaitingMessagesResult> {
  const state: MeshcoreWaitingMessagesDrainState = {
    processed: 0,
    bannerActive: false,
    progressActive: false,
    syncTotal: 0,
    pendingMessages: [],
    dirtyNodeIds: new Set<number>(),
    workingNodes: new Map(deps.readNodes()),
  };
  let silentDrainUiActive = false;
  if (!options.showSyncBanner) {
    deps.setWaitingMessagesSilentDrainActive(true);
    silentDrainUiActive = true;
  }
  let result: ProcessWaitingMessagesResult = 'ok';
  try {
    if (options.showSyncBanner) {
      await drainWaitingMessagesManual(conn, state, deps);
    } else {
      result = await drainWaitingMessagesSilent(conn, state, deps, {
        incrementalOnly: options.incrementalOnly,
        syncNextTimeoutMs: options.syncNextTimeoutMs,
      });
    }
  } finally {
    if (silentDrainUiActive) {
      deps.setWaitingMessagesSilentDrainActive(false);
    }
    if (state.bannerActive) {
      deps.setWaitingMessagesCount(0);
      deps.setWaitingMessagesSyncActive(false);
      deps.setWaitingMessagesSyncProgress(null);
    } else if (state.progressActive) {
      deps.setWaitingMessagesSyncProgress(null);
    }
  }
  return result;
}

export function attachMeshcoreConnSideEffects(
  conn: MeshCoreConnection,
  ctx: MeshcoreConnSideEffectsCtx,
): () => void {
  const {
    resolveIdentityId,
    meshcoreIdentityIdRef,
    meshcoreDriverConnectedRef,
    connRef,
    lastPacketLogPublishFailureLogAtRef,
    meshcoreContactsRefreshTimerRef,
    meshcoreHookMountedRef,
    meshcoreSessionPathUpdatedNodeIdsRef,
    meshcoreWaitingMessagesPollRef,
    meshcoreConnectTypeRef,
    isMqttPublishEligible,
    myNodeNumRef,
    nicknameMapRef,
    readNodes,
    pendingAcksRef,
    processWaitingMessagesRef,
    pubKeyMapRef,
    pubKeyPrefixMapRef,
    rawPacketsRef,
    repeaterCommandServiceRef,
    selfInfoRef,
    setDeviceLogs,
    setMeshcorePingRouteReadyEpoch,
    setMessages,
    setQueueStatus,
    setRawPackets,
    setSignalTelemetry,
    setState,
    setWaitingMessagesCount,
    setWaitingMessagesSyncActive,
    setWaitingMessagesSyncProgress,
    setWaitingMessagesSilentDrainActive,
    setWaitingMessagesDrainDeferred,
    addMessagesBatch,
    addCliHistoryEntry,
    teardownMeshcoreConnEventListeners,
    handleConnectionLostRef,
    meshcoreExplicitDisconnectRef,
    bumpLastDataReceived,
  } = ctx;

  // Capture identity at attach; prefer finalized identity once configure completes.
  const identityIdAtAttach = resolveIdentityId();
  const mqttPacketLogBucket = createMeshcoreMqttPacketLogBucket();

  const logTransportLineAsDevice = (line: string) => {
    const now = Date.now();
    const entry: DeviceLogEntry = {
      ts: now,
      level: 'info',
      source: 'meshcore',
      message: line.length > 220 ? `${line.slice(0, 220)}…` : line,
    };
    setDeviceLogs((prev) => {
      const next = [...prev, entry];
      return next.length > MAX_DEVICE_LOGS ? next.slice(next.length - MAX_DEVICE_LOGS) : next;
    });
  };

  // --- Hop ACK (event 130) ---

  const handleDmAck = (
    identityId: string,
    payload: Extract<DomainEvent, { type: 'meshcore_dm_ack' }>['payload'],
  ) => {
    const { pending, isNack, newStatus, ackKeyU32 } = applyMeshcoreDmAckToPending(
      payload.ackCode,
      pendingAcksRef.current,
    );
    const selfId = myNodeNumRef.current;

    if (!pending) {
      const hadLateOutbound = getIdentityChatMessages(identityId).some(
        (m) =>
          m.packetId != null &&
          meshcoreDmAckKeyU32(m.packetId) === ackKeyU32 &&
          m.sender_id === selfId &&
          m.to != null &&
          (m.status === 'sending' || m.status === 'failed'),
      );
      if (hadLateOutbound) {
        setMessages((prev) =>
          prev.map((m) =>
            m.packetId != null &&
            meshcoreDmAckKeyU32(m.packetId) === ackKeyU32 &&
            m.sender_id === selfId &&
            m.to != null &&
            (m.status === 'sending' || m.status === 'failed')
              ? { ...m, status: newStatus }
              : m,
          ),
        );
      }
      syncMeshcoreDmAckToMessageStore(identityId, ackKeyU32, selfId, newStatus);
      // A late ACK arrives on the connection that sent the DM, so its identity is the row's.
      void window.electronAPI.db
        .updateMeshcoreMessageStatus(identityId, ackKeyU32, newStatus)
        .catch((e: unknown) => {
          console.warn(
            'mcL0702 [meshcoreConnSideEffects] updateMeshcoreMessageStatus (late 130) error ' +
              errLikeToLogString(e),
          );
        });
      return;
    }

    if (pending.destNodeId != null && pending.pathHash != null) {
      usePathHistoryStore
        .getState()
        .recordOutcome(
          pending.destNodeId,
          pending.pathHash,
          !isNack,
          !isNack && typeof payload.roundTrip === 'number' ? payload.roundTrip : undefined,
        );
    }
    console.warn(
      `mcL0703 [meshcoreDmAck] ${isNack ? 'NACK' : 'ACK'} packetId=${ackKeyU32} dest=${pending.destNodeId ?? '?'} detail=event-130`,
    );
    if (isNack) {
      noteSerialDeliveryFailure({
        reason: 'delivery-ack-timeout',
        connectionType: getConnection(identityId)?.connectionType ?? null,
        identityId,
      });
    }
    setMessages((prev) =>
      prev.map((m) =>
        m.packetId != null && meshcoreDmAckKeyU32(m.packetId) === ackKeyU32
          ? { ...m, status: newStatus }
          : m,
      ),
    );
    syncMeshcoreDmAckToMessageStore(identityId, ackKeyU32, selfId, newStatus);
    void window.electronAPI.db
      .updateMeshcoreMessageStatus(pending.dbIdentityId ?? identityId, ackKeyU32, newStatus)
      .catch((e: unknown) => {
        console.warn(
          'mcL0704 [meshcoreConnSideEffects] updateMeshcoreMessageStatus error ' +
            errLikeToLogString(e),
        );
      });
  };

  // --- Waiting messages (event 131) ---

  const waitingMessageDrainScheduleOptions = {
    isMounted: () => meshcoreHookMountedRef.current,
    onDeferredChange: setWaitingMessagesDrainDeferred,
  };

  const scheduleSilentWaitingMessageDrain = (drain: () => Promise<unknown>) => {
    scheduleMeshcoreWaitingMessagesDrain(drain, waitingMessageDrainScheduleOptions);
  };

  const maybeChainWaitingMessageFollowUp = () => {
    if (!meshcoreHookMountedRef.current) return;
    // Force follow-up (CLI reply kicks) must run immediately — scheduleMeshcoreWaitingMessagesDrain
    // defers while meshcoreCliReplyHoldActive(), which deadlocks reply delivery.
    const forceFollow = takeMeshcoreWaitingMessagesForceFollowUp();
    if (forceFollow) {
      void processWaitingMessages({
        showSyncBanner: false,
        force: true,
        incrementalOnly: forceFollow.incrementalOnly,
      }).catch((e: unknown) => {
        logMeshcoreWaitingMessagesDrainError('getWaitingMessages error', e, false);
      });
      return;
    }
    const manual = takeMeshcoreWaitingMessagesManualFollowUp();
    const silent = takeMeshcoreWaitingMessagesFollowUp();
    if (!manual && !silent) {
      resetMeshcoreWaitingMessagesSilentFollowUpChain();
      return;
    }
    const showSyncBanner = manual;
    scheduleSilentWaitingMessageDrain(async () => {
      try {
        await processWaitingMessages({ showSyncBanner });
      } catch (e: unknown) {
        console.debug('[renderer/hooks/meshcore/meshcoreConnSideEffects] catch:', e);
        logMeshcoreWaitingMessagesDrainError('getWaitingMessages error', e, showSyncBanner);
      }
    });
  };

  let drainAttachLive = true;
  const isDrainCurrent = (): boolean =>
    drainAttachLive && meshcoreHookMountedRef.current && processWaitingMessagesRef.current != null;

  const processWaitingMessages = async (
    options?: ProcessWaitingMessagesOptions,
  ): Promise<ProcessWaitingMessagesResult> => {
    if (getMeshcoreProcessWaitingMessagesInFlight()) {
      if (options?.force) {
        requestMeshcoreWaitingMessagesForceFollowUp(options.incrementalOnly === true);
      } else if (options?.showSyncBanner !== false) {
        requestMeshcoreWaitingMessagesManualFollowUp();
      } else {
        requestMeshcoreWaitingMessagesFollowUp();
      }
      return getMeshcoreProcessWaitingMessagesInFlight()!;
    }
    const showSyncBanner = options?.showSyncBanner !== false;
    if (!showSyncBanner && !options?.force && isMeshcoreCompanionDrainDeferred()) {
      scheduleSilentWaitingMessageDrain(async () => {
        try {
          await processWaitingMessages(options);
        } catch (e: unknown) {
          console.debug('[renderer/hooks/meshcore/meshcoreConnSideEffects] catch:', e);
          logMeshcoreWaitingMessagesDrainError('getWaitingMessages error', e, false);
        }
      });
      return 'skipped';
    }
    const drainDeps: MeshcoreWaitingMessagesDrainDeps = {
      meshcoreHookMountedRef,
      meshcoreIdentityIdRef,
      isDrainCurrent,
      // Bind identity and radio at drain start so a later switch cannot redirect the flush.
      boundIdentityId: meshcoreIdentityIdRef.current,
      boundRadioNodeId: myNodeNumRef.current,
      readRadioNodeId: () => myNodeNumRef.current,
      connectionType: meshcoreConnectTypeRef.current,
      readNodes,
      addMessagesBatch,
      buildItemDeps: (() => {
        // Freeze the identity inputs that fetched this drain. Later items must not
        // decode against a switched live ref.
        const identityId = meshcoreIdentityIdRef.current;
        const prefixMap = new Map(pubKeyPrefixMapRef.current);
        const nodeNum = myNodeNumRef.current || 0;
        return (workingNodes: Map<number, MeshNode>) => ({
          workingNodes,
          pubKeyPrefixMap: prefixMap,
          myNodeNum: nodeNum,
          meshcoreIdentityId: identityId,
          storePriorForBatch: () => (identityId ? meshcoreSortedStorePrior(identityId) : []),
          logTransportLineAsDevice,
        });
      })(),
      setWaitingMessagesSyncActive,
      setWaitingMessagesSyncProgress,
      setWaitingMessagesCount,
      setWaitingMessagesSilentDrainActive,
    };
    const inFlight = runMeshcoreWaitingMessagesDrain(
      conn,
      {
        showSyncBanner,
        incrementalOnly: options?.incrementalOnly === true,
        // CLI reply polls need a short empty-queue timeout so kicks stay inside the CLI window.
        syncNextTimeoutMs: options?.incrementalOnly === true ? 3_000 : undefined,
      },
      drainDeps,
    ).finally(() => {
      setMeshcoreProcessWaitingMessagesInFlight(null);
      maybeChainWaitingMessageFollowUp();
    });
    setMeshcoreProcessWaitingMessagesInFlight(inFlight);
    return inFlight;
  };
  processWaitingMessagesRef.current = processWaitingMessages;

  const handleWaitingMessages = () => {
    markMeshcoreMsgWaitingEvent();
    scheduleMeshcoreWaitingMessagesDrain(
      async () => {
        try {
          await processWaitingMessages({ showSyncBanner: false });
        } catch (e) {
          const errMsg = errLikeToLogString(e);
          logMeshcoreWaitingMessagesDrainError('getWaitingMessages error', e, false);
          if (errMsg.includes('timed out')) {
            return;
          }
          // Single retry — device may be busy during BLE reconnect
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 2_000);
          });
          if (!meshcoreHookMountedRef.current) return;
          try {
            await processWaitingMessages({ showSyncBanner: false });
          } catch (retryErr: unknown) {
            console.debug('[renderer/hooks/meshcore/meshcoreConnSideEffects] catch:', retryErr);

            logMeshcoreWaitingMessagesDrainError('getWaitingMessages error', retryErr, false);
          }
        }
      },
      {
        isMounted: () => meshcoreHookMountedRef.current,
        onDeferredChange: setWaitingMessagesDrainDeferred,
      },
    );
  };

  // --- CLI data response (direct message, txtType 1) ---

  const handleCliResponse = (
    payload: Extract<DomainEvent, { type: 'meshcore_cli_response' }>['payload'],
  ) => {
    const senderId = payload.senderNodeId;
    const service = repeaterCommandServiceRef.current;
    if (!service) {
      console.warn(
        'mcL0705 [meshcoreConnSideEffects] CLI response received but no command service active (sender:',
        senderId.toString(16).toUpperCase(),
        ')',
      );
      // No service — still surface the wire reply once under the looked-up sender.
      if (senderId !== 0) {
        addCliHistoryEntry(senderId, {
          type: 'received',
          text: redactMeshcoreCliSecretsInText(
            payload.text.replace(/^password now:.*$/i, '[redacted]'),
          ),
          timestamp: Date.now(),
        });
      }
      return;
    }

    const result = service.ingestResponse(payload.text, senderId);
    if (result.kind === 'duplicate') {
      const { token } = service.parseResponseToken(payload.text);
      console.debug(
        '[meshcoreConnSideEffects] duplicate CLI reply frame ignored (token:',
        token ?? '?',
        'prefix:',
        payload.pubKeyPrefixHex,
        ')',
      );
      return;
    }

    // Sole writer of wire-originated received lines (resolved or unmatched/stray/late).
    const nodeId = result.kind === 'resolved' ? result.nodeId : senderId;
    if (nodeId === 0) return;
    addCliHistoryEntry(nodeId, {
      type: 'received',
      text: result.historyText,
      timestamp: Date.now(),
    });
  };

  // --- RF RX (event 136) ---

  const handleRfRx = (payload: Extract<DomainEvent, { type: 'meshcore_rf_rx' }>['payload']) => {
    const deps: MeshcoreRfRxDeps = {
      myNodeNumRef,
      meshcoreIdentityIdRef,
      readNodes,
      pubKeyMapRef,
      pubKeyPrefixMapRef,
      nicknameMapRef,
      selfInfoRef,
      rawPacketsRef,
      isMqttPublishEligible,
      lastPacketLogPublishFailureLogAtRef,
      mqttPacketLogBucket,
      setDeviceLogs,
      setSignalTelemetry,
      setRawPackets,
    };
    handleMeshcoreRfRx(payload, deps);
  };

  // --- Companion ChannelDataRecv push (0x1B) ---

  const handleChannelData = (
    payload: Extract<DomainEvent, { type: 'meshcore_channel_data' }>['payload'],
    identityId: string,
  ) => {
    ingestMeshcoreCompanionChannelData(identityId, {
      snr: payload.snr,
      channelIdx: payload.channelIdx,
      pathLen: payload.pathLen,
      dataType: payload.dataType,
      data: payload.data,
    });
  };

  // --- Disconnect ---

  const handleDisconnected = () => {
    // TCP: runtime meshcore.tcp.onDisconnected / write-dead own bridge-dead + reconnect (#792).
    // OpenHop often FINs after contacts; TcpOverIpc still emits device_status disconnected.
    // Tearing down the driver here left "accepting dead bridge" with no ConnectionDriver handle
    // and no scheduled reconnect (deferred flag cleared without schedule) — send then logs
    // "no handle for offline-meshcore" and never reaches write-dead recovery.
    if (meshcoreConnectTypeRef.current === 'tcp') {
      return;
    }
    let shouldReconnect = false;
    setState((prev) => {
      const wasOperational =
        prev.status === 'connected' || prev.status === 'configured' || prev.status === 'stale';
      shouldReconnect = wasOperational;
      return {
        ...prev,
        status: 'disconnected',
        connectionLoss: wasOperational,
      };
    });
    const usedDriverConnect = meshcoreDriverConnectedRef.current;
    const staleConn = connRef.current;
    connRef.current = null;
    void teardownMeshcoreConnEventListeners({ driverDisconnect: usedDriverConnect });
    queueMicrotask(() => {
      meshcoreSessionPathUpdatedNodeIdsRef.current = new Set();
      setMeshcorePingRouteReadyEpoch((e) => e + 1);
      setQueueStatus(null);
      if (meshcoreContactsRefreshTimerRef.current) {
        clearTimeout(meshcoreContactsRefreshTimerRef.current);
        meshcoreContactsRefreshTimerRef.current = null;
      }
      if (meshcoreWaitingMessagesPollRef.current) {
        clearInterval(meshcoreWaitingMessagesPollRef.current);
        meshcoreWaitingMessagesPollRef.current = null;
      }
      resetMeshcoreProcessWaitingMessagesSync(
        setWaitingMessagesCount,
        setWaitingMessagesSyncActive,
        setWaitingMessagesSyncProgress,
        setWaitingMessagesSilentDrainActive,
        setWaitingMessagesDrainDeferred,
      );
      resetMeshcoreWaitingMessagesDrainSchedule();
      resetMeshcoreRepeaterRpcInFlightOnDisconnect();
      resetMeshcoreSessionCaches();
      if (staleConn) {
        resetMeshcoreTracePathMultiplexOnDisconnect(staleConn);
      }
      repeaterCommandServiceRef.current?.cancelPending();
      if (staleConn && !usedDriverConnect) {
        void staleConn.close().catch((e: unknown) => {
          console.debug('[meshcoreConnSideEffects] stale conn close ' + errLikeToLogString(e));
        });
      }
      if (shouldReconnect && !meshcoreExplicitDisconnectRef.current) {
        handleConnectionLostRef.current();
      }
    });
  };

  const detachListener = packetRouter.addListener((event, routedIdentityId) => {
    const expectedIdentityId = meshcoreIdentityIdRef.current ?? identityIdAtAttach;
    if (!expectedIdentityId || routedIdentityId !== expectedIdentityId) return;
    bumpLastDataReceived?.();
    switch (event.type) {
      case 'meshcore_dm_ack':
        handleDmAck(routedIdentityId, event.payload);
        break;
      case 'meshcore_waiting_messages':
        handleWaitingMessages();
        break;
      case 'meshcore_cli_response':
        handleCliResponse(event.payload);
        break;
      case 'meshcore_rf_rx':
        handleRfRx(event.payload);
        break;
      case 'meshcore_channel_data':
        handleChannelData(event.payload, routedIdentityId);
        break;
      case 'device_status':
        if (event.payload.status === 'disconnected') {
          handleDisconnected();
        }
        break;
      default:
        break;
    }
  });

  return () => {
    drainAttachLive = false;
    detachListener();
    resetMeshcoreProcessWaitingMessagesSync(
      setWaitingMessagesCount,
      setWaitingMessagesSyncActive,
      setWaitingMessagesSyncProgress,
      setWaitingMessagesSilentDrainActive,
      setWaitingMessagesDrainDeferred,
    );
    resetMeshcoreWaitingMessagesDrainSchedule();
    processWaitingMessagesRef.current = null;
  };
}
