import '../hooks/meshcore/meshcoreHookPreamble';

import type { Connection } from '@liamcottle/meshcore.js';
import { CayenneLpp } from '@liamcottle/meshcore.js';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import { requestChatOutboxDrain } from '@/renderer/lib/chatOutboxDrain';
/* eslint-disable @typescript-eslint/no-confusing-void-expression */
import {
  clearMeshcoreBleMacSuppression,
  commitConnectedMeshcoreBleSuppression,
  prearmMeshcoreBleMacSuppressionFromStorage,
  preserveOrClearMeshcoreBleSuppression,
  resolveConnectedMeshcoreBleIdentity,
} from '@/renderer/lib/connectedMeshcoreBleMac';
import { isDeviceChooserCancel } from '@/renderer/lib/deviceChooserCancel';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import {
  isMeshcoreOffloadAbortError,
  type MeshcoreOffloadFromRadioOptions,
  throwIfMeshcoreOffloadAborted,
} from '@/renderer/lib/meshcoreOffload';
import {
  createMeshcoreRepeaterCliQueue,
  redactMeshcoreCliSecrets,
} from '@/renderer/lib/meshcoreRepeaterCliQueue';
import {
  getActiveMeshProfileHistoryIdentityId,
  meshcoreDbIdentityId,
} from '@/renderer/lib/meshProfiles/meshProfileHistoryIdentity';
import { getMeshProfileState } from '@/renderer/lib/meshProfiles/meshProfileStore';
import {
  MESH_PROFILE_HISTORY_IDENTITY_EVENT,
  type MeshProfileHistoryIdentityDetail,
} from '@/renderer/lib/meshProfiles/meshProfileSwitchTeardown';
import { clearMeshcoreScanRecoveryAfterOperatorWrite } from '@/renderer/lib/radioProfileScan/meshcoreScan';
import { BLE_ADAPTER_LEASE_RELEASED_EVENT } from '@/renderer/lib/reticulum/reticulumBleAdapterLease';
import { getReticulumBleBondDesyncActive } from '@/renderer/lib/reticulum/reticulumBleBondDesync';
import { MAX_MESH_ENTITY_CAP, trimMapToMaxSizeKeeping } from '@/renderer/lib/sessionMemoryCaps';
import type { MeshProfileId } from '@/shared/hobbyistGapsContracts';
import { MESHCORE_MQTT_CHAT_CONNECTION_ID } from '@/shared/meshcoreMqttConnections';
import { RADIO_HEALTH_SAMPLE_INTERVAL_MS } from '@/shared/radioHealth';
import { touch } from '@/shared/touch';
import { sanitizeMeshcoreOutgoingText } from '@/shared/utf8Text';

import { bytesToHex } from '../../shared/hexBytes';
import {
  isMeshcorePathHashMode,
  meshcoreCompanionSupportsMultibytePathHash,
  type MeshcorePathHashMode,
  meshcorePathHashSizeFromTraceFlags,
  meshcorePubkeyPathPrefix,
  meshcoreRadioContactRoute,
} from '../../shared/meshcorePathHash';
import { withTimeout } from '../../shared/withTimeout';
import { pushAppToast } from '../components/Toast';
import { attachMeshcoreConnSideEffects } from '../hooks/meshcore/meshcoreConnSideEffects';
import type {
  MeshcoreConnSideEffectsCtx,
  ProcessWaitingMessagesOptions,
  ProcessWaitingMessagesResult,
} from '../hooks/meshcore/meshcoreConnSideEffectsCtx';
import {
  buildMeshcoreNodeMapFromDb,
  contactToDbRow,
  findMeshcoreCrossTransportDuplicate,
  formatStructuredLogDetail,
  INITIAL_STATE,
  isMeshcoreRoomChatMessage,
  MANUAL_CONTACTS_KEY,
  mapMeshcoreDbRowsToChatMessages,
  MAX_ENV_TELEMETRY_POINTS,
  MAX_TELEMETRY_POINTS,
  mergeMeshcoreContactsFromDbIntoNodeMap,
  mergeMeshcoreDbHydrationWithLive,
  mergeStubNodesFromMeshcoreMessages,
  MESHCORE_DEVICE_QUERY_APP_VER,
  MESHCORE_INIT_TIMEOUT_MS,
  MESHCORE_NEIGHBORS_PAGE_SIZE,
  MESHCORE_NEIGHBORS_TIMEOUT_MS,
  MESHCORE_PING_NO_ROUTE_ERROR_MSG,
  MESHCORE_RESPONSE_DEVICE_INFO,
  MESHCORE_ROOM_MESSAGE_CHANNEL,
  MESHCORE_SEND_FLOOD_ADVERT_TIMEOUT_MS,
  MESHCORE_STATUS_TIMEOUT_MS,
  MESHCORE_TELEMETRY_TIMEOUT_MS,
  MESHCORE_TRACE_PRIME_CONTACT_REFRESH_MS,
  MESHCORE_TRACE_TIMEOUT_MS,
  meshcoreContactRawFromDevice,
  meshcoreDmAckKeyU32,
  meshcoreMessageDedupeKey,
  meshcorePendingDmAckMapKeys,
  meshcoreTraceRouteRejectReason,
  messageToDbRow,
  normalizeMeshCoreError,
  type PendingDmAckEntry,
  persistMeshcoreMessageSenderRepairs,
  registerMeshcorePubKeysFromContactDbRows,
  reloadMeshcorePubKeyIfNodeIdMismatch,
  removeMeshcoreContactFromRadio,
  resolveMeshcoreNodePubKey,
  retryRadioRemoveDeletedContacts,
  serializeErrorLike,
  upgradeMeshcoreCrossTransportMessage,
} from '../hooks/meshcore/meshcoreHookPreamble';
import { useMeshcoreCompanionCli } from '../hooks/meshcore/useMeshcoreCompanionCli';
import { useMeshcoreCompanionRemote } from '../hooks/meshcore/useMeshcoreCompanionRemote';
import { useMeshcoreTelemetryPush } from '../hooks/meshcore/useMeshcoreTelemetryPush';
import { openMeshCoreTransport } from '../hooks/openMeshCoreTransport';
import {
  getAppSettingsRaw,
  getMeshcoreReactionWire,
  isMeshcoreOpenWireCompatEnabled,
  mergeAppSetting,
  mergeAppSettingsPartial,
} from '../lib/appSettingsStorage';
import {
  classifyMeshcoreBleTimeoutStage,
  isMeshcoreMissingServicesErrorMessage,
  isMeshcoreSetupAbortError,
  isMeshcoreTcpTransportDeadError,
  MESHCORE_SETUP_ABORT_MESSAGE,
  rethrowMeshcoreSetupAbortFromTcpDead,
} from '../lib/bleConnectErrors';
import {
  createBleReconnectExhaustLatch,
  prepareNobleYieldReleasedReconnectNudge,
  shouldSkipBleReconnectAfterExhaustion,
} from '../lib/bleReconnectExhaustLatch';
import { verifyGattRfLink } from '../lib/bleReconnectHelper';
import { cayenneWireEntriesToEnvironmentReading } from '../lib/cayenneToEnvironmentReading';
import { buildMeshcoreChannelKeyByIndex } from '../lib/channelIdentity';
import { createMeshcoreDeviceBackupBridge } from '../lib/deviceBackup/meshcoreDeviceBackupBridge';
import { parseDeviceBackupJson } from '../lib/deviceBackup/parseDeviceBackup';
import { setMeshcoreDiagnosticsNodes } from '../lib/diagnosticsNodesRef';
import { connectionDriver } from '../lib/drivers/ConnectionDriver';
import type { OurPosition } from '../lib/gpsSource';
import {
  hasStoredStaticGps,
  isLowAccuracyPosition,
  overlayStoredStaticGpsOnSelfNode,
  persistStoredStaticGps,
  readStoredStaticGps,
  resolveOurPosition,
  shouldPreserveStaticGpsForSelfNode,
} from '../lib/gpsSource';
import {
  loadMeshcoreIdentityHydrationSnapshot,
  loadMeshcoreMessagesForHydration,
  meshcoreHydratedMessageRecords,
  syncNodesMapToIdentityStore,
} from '../lib/hydrateIdentityStoresFromDb';
import i18n from '../lib/i18n';
import { getIdentityIdForProtocol, getIdentityIdForProtocolClear } from '../lib/identityByProtocol';
import {
  getIdentityChatMessages,
  getIdentityNode,
  getIdentityNodeMap,
} from '../lib/identityStoreReads';
import { saveMeshcoreMessageInsteadOfQueued } from '../lib/ingest/coalescedMeshcoreMessageWrites';
import { commitNodeFavorited, discardNodeWrites } from '../lib/ingest/coalescedNodeWrites';
import {
  attachMeshcoreIngest,
  relayInsertedMeshcoreMqttChannel,
} from '../lib/ingest/meshcoreIngest';
import { repairMeshcoreChannelSenderIdsInStore } from '../lib/ingest/meshcoreSenderRepair';
import {
  applyConfirmedMeshcoreChannelSlotToLastLayout,
  loadLastChannelLayout,
  mergeReportedMeshcoreChannelsIntoLastLayout,
  saveLastChannelLayout,
} from '../lib/lastChannelLayoutStorage';
import {
  rehydrateMeshcoreConnectionParamsFromStorage,
  resolveLastBlePeripheralId,
  resolveLastHttpAddress,
} from '../lib/lastConnectionStorage';
import {
  meshcoreIdentityHasFullKeyPair,
  tryPersistMeshcorePublicKeyFromRadio,
} from '../lib/letsMeshJwt';
import type {
  LinkTestTraceResult,
  MeshcoreTraceRouteOptions,
  MeshcoreTraceRouteOutcome,
} from '../lib/linkTestTrace';
import { createIdleLinkProbe, createInboundSilenceWatchdog } from '../lib/linkWatchdogs';
import { canTransmitLocation } from '../lib/locationTransmit';
import { isMeshcoreChannelSenderBlocked } from '../lib/loraBlocklist';
import { runLoraRfReconnectAttempt } from '../lib/loraRfReconnectAttempt';
import {
  clearHeardRepeatWindow,
  clearHeardRepeatWindowIfMessage,
  clearMeshcoreHeardRepeatChannelSecrets,
  openHeardRepeatWindow,
  renameHeardRepeatWindowMessageId,
  setMeshcoreHeardRepeatChannelSecrets,
} from '../lib/meshcore/heardRepeatTracker';
import { assignCayenneTemperatureFields } from '../lib/meshcore/meshcoreCayenneTemperature';
import { ensureMeshcoreChatSenderInNodeStore } from '../lib/meshcore/meshcoreChatSenderNode';
import { clearMeshcoreRepeaters } from '../lib/meshcore/meshcoreClearRepeaters';
import { clearMeshcoreRooms } from '../lib/meshcore/meshcoreClearRooms';
import { meshcoreCompanionProtocolVersionFromDeviceQuery } from '../lib/meshcore/meshcoreCompanionCli';
import {
  attachMeshcoreContactCapacityPush,
  getMeshcoreRadioMaxContacts,
  maybeRequestMeshcoreAutoOffloadForCount,
  maybeRequestMeshcoreAutoOffloadForError,
  registerMeshcoreContactsFullOffloadRunner,
  requestMeshcoreAutoOffload,
  setMeshcoreRadioMaxContacts,
} from '../lib/meshcore/meshcoreContactCapacityPush';
import { registerMeshcoreContactFlagsListener } from '../lib/meshcore/meshcoreContactOnRadio';
import { takeMeshcoreDiscoverSelfCache } from '../lib/meshcore/meshcoreDiscoverSelfCache';
import {
  armMeshcoreDmAckPending,
  syncMeshcoreDmAckToMessageStore,
} from '../lib/meshcore/meshcoreDmAckRuntime';
import {
  meshcoreSendChannelTextMessageWithTimestamp,
  meshcoreSendTextMessageWithNotFoundRestore,
} from '../lib/meshcore/meshcoreDmSend';
import type {
  CayenneLppEntry,
  DeviceLogEntry,
  MeshCoreConnection,
  MeshcoreContactDbRow,
  MeshCoreContactRaw,
  MeshCoreNeighborEntry,
  MeshCoreNeighborResult,
  MeshCoreNodeTelemetry,
  MeshCorePacketStatsData,
  MeshCoreRadioStatsData,
  MeshcoreRadioWriteToken,
  MeshcoreRepeaterCliOptions,
  MeshCoreRepeaterStatus,
  MeshcoreRequestNeighborsOpts,
  MeshCoreSelfInfo,
  MeshCoreStatsResponse,
  MeshcoreTraceResultEntry,
  RxPacketEntry,
} from '../lib/meshcore/meshcoreHookTypes';
import {
  fetchMeshcoreContactsForInit,
  getMeshcoreContacts,
  isCompleteMeshcoreContactList,
  MeshcoreContactsStallError,
  MeshcoreContactsTimeoutError,
} from '../lib/meshcore/meshcoreInitContacts';
import {
  rememberedMeshcoreLiveAdvertName,
  rememberMeshcoreLiveAdvertName,
} from '../lib/meshcore/meshcoreLiveContactPersist';
import {
  MESHCORE_ERR_NODE_NOT_FOUND,
  MESHCORE_ERR_NOT_CONNECTED,
  MESHCORE_ERR_REQUEST_FAILED,
  meshcoreRepeaterAdminRpcErrorBudgetMs,
  meshcoreRepeaterRpcErrorMessage,
  meshcoreStoredUserMessage,
  type MeshcoreUserMessage,
  meshcoreUserMessageKey,
  serializeMeshcoreUserMessage,
} from '../lib/meshcore/meshcoreMessageI18n';
import {
  MESHCORE_PATH_UPDATED_CONTACTS_REBUILD_DEBOUNCE_MS,
  rebuildMeshcoreContactsAfterPathUpdated,
  refreshMeshcoreOutPathAfterPathUpdated,
} from '../lib/meshcore/meshcorePathUpdatedRuntime';
import {
  clearMeshcorePubKeyRegistry,
  copyMeshcorePubKeyRegistryToRefs,
  registerMeshcorePubKey,
  replaceMeshcorePubKeyRegistry,
  setMeshcorePubKeyRegistryRefSync,
} from '../lib/meshcore/meshcorePubKeyRegistry';
import {
  applyMeshcoreQrImportToNodesMap,
  importMeshcoreQr,
  type MeshcoreQrImportResult,
} from '../lib/meshcore/meshcoreQrIngest';
import {
  mergeLiveMapChanges,
  readRadioChannels,
  readRadioChats,
  reconcileRadioChatChannels,
  runRadioChatOperation,
  waitForRadioChatSetup,
} from '../lib/meshcore/meshcoreRadioChatSync';
import {
  applyMeshcoreRadioParamsWithToken,
  createMeshcoreRadioWriteToken,
  readMeshcoreRadioParams,
} from '../lib/meshcore/meshcoreRadioWrite';
import {
  attachMeshcoreSerialTransportLossWatch,
  getSerialPortFromMeshcoreConnection,
} from '../lib/meshcore/meshcoreSerialTransportLoss';
import {
  forgetMeshcoreNodeSessionCaches,
  resetMeshcoreSessionCaches,
} from '../lib/meshcore/meshcoreSessionCaches';
import {
  isMeshcoreStatsTimeoutError,
  withMeshcoreStatsTimeout,
} from '../lib/meshcore/meshcoreStatsRpc';
import { releaseMeshcoreOpen } from '../lib/meshcore/meshcoreSupersededOpen';
import {
  clearMeshcoreOpenHopPendingUserTx,
  decideOpenHopUserTxAfterEnsureFailure,
  forgetMeshcoreTcpUserTxSends,
  isMeshcoreTcpBurstDeadBridge,
  isMeshcoreTcpOpenHopDeadAccepted,
  MESHCORE_TCP_OPENHOP_BRIDGE_DIED_DURING_OP,
  MESHCORE_TCP_OPENHOP_USER_TX_REOPEN_DELAY_MS,
  MESHCORE_TCP_USER_TX_LIVE_TIMEOUT_MS,
  MeshcoreRadioLeftError,
  MeshcoreTcpClosedDuringSetupError,
  type MeshcoreUserTxOptions,
  notifyMeshcoreTcpLiveForUserTx,
  pauseMeshcoreTcpLiveDeadline,
  rejectMeshcoreTcpLiveForUserTx,
  runMeshcoreOpenHopPendingUserTx,
  runWithMeshcoreTcpDeadWriteRetry,
  setMeshcoreOpenHopPendingUserTx,
  setMeshcoreTcpOpenHopDeadAccepted,
  setMeshcoreTcpWriteDeadListener,
  settleOpenHopPendingResult,
  shouldDeferMeshcoreTcpReconnectAfterBurst,
  throwIfMeshcoreTcpBridgeDiedDuringOpenHopOp,
  trackMeshcoreTcpUserTxSend,
  waitForMeshcoreTcpLiveForUserTx,
  yieldToMeshcoreTcpUserTxSends,
} from '../lib/meshcore/meshcoreTcpInitBurst';
import type { MeshcoreLppChannelEntry } from '../lib/meshcore/meshcoreTelemetryPush';
import { rememberMqttPlaceholderSaved } from '../lib/meshcore/mqttPlaceholderSavedSet';
import { type MeshcoreAnonBasicEntry, meshcoreAnonBasicFromParsed } from '../lib/meshcoreAnonBasic';
import {
  runMeshcoreAnonBasicRequest,
  runMeshcoreAnonOwnerRequest,
  runMeshcoreAnonRegionsRequest,
} from '../lib/meshcoreAnonRequestRpc';
import { fetchMeshcoreInitChannels } from '../lib/meshcoreChannelFetch';
import {
  buildMeshcoreOutboundTapbackWire,
  MESHCORE_TXT_TYPE_CLI_COMMAND,
  MESHCORE_TXT_TYPE_CLI_DATA,
  MESHCORE_TXT_TYPE_PLAIN,
  meshcoreChatMessagesForDisplay,
  normalizeMeshcoreIncomingText,
  parseMeshcoreChannelIncomingFromThread,
  resolveMeshcoreChannelMessageSender,
  resolveMeshcoreOutboundWireText,
} from '../lib/meshcoreChannelText';
import {
  markMeshcoreColdStoreHydrated,
  trackMeshcoreColdStoreHydration,
} from '../lib/meshcoreColdStoreHydration';
import { meshcoreConfiguredChatChannels } from '../lib/meshcoreConfiguredChatChannels';
import {
  buildSetAutoaddConfigFrame,
  fetchMeshcoreAutoaddConfigFromConn,
  mergeAutoaddConfigByte,
  type MeshcoreAutoaddWireState,
} from '../lib/meshcoreContactAutoAdd';
import { queueLenFromMeshCoreCoreStatsRaw } from '../lib/meshcoreCoreStatsQueue';
import {
  meshcoreRoomServerIdsFromContacts,
  meshcoreRoomServerIdsFromNodes,
  repairMeshcoreHydratedMessages,
} from '../lib/meshcoreDbCacheHydration';
import {
  ensureMeshcoreDefaultFloodScopeForConnection,
  isMeshcoreDefaultFloodScopeSupersededError,
  isMeshcoreDefaultFloodScopeSupported,
  loadMeshcoreDefaultFloodScopeForConnection,
  meshcoreDefaultFloodScopeSupersededError,
  type MeshcoreDefaultFloodScopeVerification,
  readMeshcoreDefaultFloodScope,
  setMeshcoreDefaultFloodScopeForConnection,
} from '../lib/meshcoreDefaultFloodScope';
import { setMeshcoreDmAckPendingImpl } from '../lib/meshcoreDmAckDelivery';
import {
  awaitDualNobleBleMeshtasticSettle,
  isRendererGattBlePlatform,
  needsSequentialMeshcoreRadioInit,
} from '../lib/meshcoreDualNobleBleInit';
import { applyMeshcoreFloodScope } from '../lib/meshcoreFloodScope';
import {
  clearPendingMeshcoreFloodScopeRestores,
  hasPendingMeshcoreFloodScopeRestore,
  withMeshcoreFloodScopeOverride,
} from '../lib/meshcoreFloodScopeSend';
import {
  buildMeshcoreGetNeighboursRequest,
  parseMeshcoreGetNeighboursResponse,
} from '../lib/meshcoreGetNeighboursBinary';
import {
  hasResolvableAdminPassword,
  resolveRoomAdminPassword,
} from '../lib/meshcoreInfraAdminSecrets';
import { persistMeshcoreSelfNodeId } from '../lib/meshcoreLastSelfNodeId';
import {
  cancelMeshcoreRadioRemoves,
  clearMeshcoreLocallyDeletedContact,
  filterOutMeshcoreLocallyDeletedContacts,
  isMeshcoreLocallyDeletedContact,
  markMeshcoreLocallyDeletedContact,
  meshcoreContactListOrigin,
  requestMeshcoreRadioRemove,
  restoreMeshcoreLocallyDeletedContactsFromStorage,
  shouldApplyMeshcoreContact,
} from '../lib/meshcoreLocallyDeletedContacts';
import { trimMeshcoreChatMessages } from '../lib/meshcoreMessageMemoryWindow';
import { exportAndPersistMeshcoreMqttIdentity } from '../lib/meshcoreMqttIdentityExport';
import { mergeMeshcoreNeighborPage } from '../lib/meshcoreNeighborPageMerge';
import { buildMeshcoreOneReactionWire } from '../lib/meshcoreOneReaction';
import { buildMeshcoreOpenReactionWire } from '../lib/meshcoreOpenReaction';
import {
  type MeshcoreOwnerInfoEntry,
  meshcoreOwnerInfoFromAnon,
  meshcoreOwnerInfoSupported,
  readMeshcoreOwnerInfo,
} from '../lib/meshcoreOwnerInfo';
import {
  parsePathHashModeFromDeviceQuery,
  resolveMeshcoreCompanionPathHashMode,
  setMeshcorePathHashModeOnRadio,
} from '../lib/meshcorePathHashMode';
import {
  meshcorePingPrimeConn,
  readMeshcoreContactsForPing,
} from '../lib/meshcorePingContactsRead';
import {
  meshcoreContactOutPathBytesForTrace,
  type MeshcoreRadioContactPathSnapshot,
  meshcoreSnapshotContactPathFromContacts,
} from '../lib/meshcoreRadioContactPath';
import { MeshcoreRadioRejectedError } from '../lib/meshcoreRadioErr';
import { waitForMeshcoreRadioSentAck } from '../lib/meshcoreRadioSentWait';
import type { MeshcoreRegionDiscoveryCandidate } from '../lib/meshcoreRegionDiscovery';
import {
  type MeshcoreRepeaterRpcPendingMap,
  setRepeaterAdminRpcPending,
} from '../lib/meshcoreRepeaterAdminPending';
import {
  resolveMeshcoreAdminHopsAway,
  resolveMeshcorePingHopsAway,
} from '../lib/meshcoreRepeaterAdminRouting';
import { runMeshcoreRepeaterBinaryRequest } from '../lib/meshcoreRepeaterBinaryRequestRpc';
import {
  isMeshcoreRepeaterCliDangerCommand,
  isMeshcoreRepeaterRebootCommand,
} from '../lib/meshcoreRepeaterCliDanger';
import {
  createRepeaterPostRebootStatusScheduler,
  type RepeaterPostRebootStatusScheduler,
} from '../lib/meshcoreRepeaterPostRebootStatus';
import {
  clearMeshcoreRepeaterRouteEscalationForScope,
  MESHCORE_OUT_PATH_UNKNOWN_BYTE,
  meshcoreLearnedPathSinceRadioReset,
  MeshcoreRepeaterEscalationStaleError,
  type MeshcoreRepeaterRouteEscalationDeps,
  type MeshcoreRepeaterRouteKind,
  meshcoreRepeaterRouteKind,
  type MeshcoreRepeaterRouteMode,
  noteRadioContactReadded,
  noteRadioContactRouteUnknown,
  prepareMeshcoreZeroHopRouteAfterLogin,
  withMeshcoreRepeaterLoginFallback,
  withMeshcoreRepeaterRouteEscalation,
} from '../lib/meshcoreRepeaterRouteEscalation';
import { getMeshcoreRepeaterRouteMode } from '../lib/meshcoreRepeaterRouteModeStorage';
import {
  beginMeshcoreCliReplyHold,
  endMeshcoreCliReplyHold,
  meshcoreCliReplyHoldActive,
  meshcoreCompanionRepeaterRfBusy,
  resetMeshcoreRepeaterRpcInFlightOnDisconnect,
  runMeshcoreRepeaterRpcOnce,
} from '../lib/meshcoreRepeaterRpcInFlight';
import {
  assertMeshcoreRepeaterLoginOk,
  meshcoreRepeaterHasResolvablePassword,
  meshcoreRepeaterLoginTimeoutPolicy,
  meshcoreRepeaterTryLoginWithPassword,
} from '../lib/meshcoreRepeaterSession';
import { runMeshcoreRepeaterStatusRequest } from '../lib/meshcoreRepeaterStatusRpc';
import { runMeshcoreRepeaterTelemetryRequest } from '../lib/meshcoreRepeaterTelemetryRpc';
import {
  beginMeshcoreRepeaterTiming,
  logMeshcoreRepeaterTimingSuccess,
  logMeshcoreRepeaterTimingTimeout,
  markMeshcoreRepeaterTimingPhase,
} from '../lib/meshcoreRepeaterTiming';
import {
  computeMeshcoreTracePrimeStrategy,
  evaluateMeshcorePingRouteAbort,
  MESHCORE_CLI_PREEMPT_TRACE_REASON,
  meshcoreBestInboundRfOutboundPath,
  meshcoreBlindSynthLacksRouteEvidence,
  meshcoreCanSynthesizeTracePath,
  meshcoreDirectRepeaterRelayPubKeys,
  meshcoreHashSizeForTraceSeed,
  meshcoreIsUsableTraceStoredPath,
  meshcoreTraceCancelledForCliPreempt,
  meshcoreTraceDirectRetryEligible,
  meshcoreTraceOutboundLegOfRoundTrip,
  meshcoreTracePathMinByteLength,
  meshcoreTracePingHeldRoute,
  meshcoreTracePingRadioHasNoRoute,
  meshcoreTracePingRadioSaysDirect,
  meshcoreTracePingTriesDirectFirst,
  meshcoreTraceRouteForShownHops,
  meshcoreTraceRouteLearnedByRadio,
  meshcoreTraceRouteOverHeld,
  meshcoreTraceRouteWithoutLastRelay,
  meshcoreTraceStoredPathFromOutbound,
  meshcoreTraceZeroHopStoredPath,
  planMeshcoreRepeaterTraceRoute,
  resolveMeshcoreTraceOutPathSeed,
} from '../lib/meshcoreRepeaterTracePath';
import { resolveMeshcoreActiveConnection } from '../lib/meshcoreResolveActiveConnection';
import {
  clearMeshcoreRoomAutoLoginFailure,
  shouldSkipMeshcoreRoomAutoLogin,
} from '../lib/meshcoreRoomAutoLoginFailure';
import {
  isMeshcoreRoomAutoLoginGenerationCurrent,
  meshcoreRoomAutoLoginGeneration,
  meshcoreRoomAutoLoginReadyKey,
  resetMeshcoreRoomAutoLoginSingleFlight,
  runMeshcoreRoomAutoLoginSingleFlight,
  selectMeshcoreRoomAutoLoginTargets,
} from '../lib/meshcoreRoomAutoLoginOnConnect';
import {
  getMeshcoreRoomCredential,
  listMeshcoreRoomCredentialNodeIds,
  MESHCORE_ROOM_CREDENTIAL_SETTING_PREFIX,
  meshcoreRoomCredentialMatchesPubKey,
  meshcoreRoomHasSavedGuestCredential,
  setMeshcoreRoomCredential,
} from '../lib/meshcoreRoomCredentialStorage';
import {
  addMeshcoreNodeContactToRadio,
  resetMeshcoreRoomCompanionSyncSinceForCatchUp,
  setMeshcoreRadioContactZeroHop,
  syncMeshcoreRoomContactPathBeforeLogin,
} from '../lib/meshcoreRoomLoginPathSync';
import { meshcoreIsRoomLoginQueued } from '../lib/meshcoreRoomLoginQueue';
import { resolveMeshcoreRoomLoginRouteBytes } from '../lib/meshcoreRoomLoginRouteResolve';
import { buildSendTxtMsgFrame } from '../lib/meshcoreRoomPostRpc';
import {
  applyMeshcoreRoomLoginFailure,
  meshcoreRoomRememberedCredential,
} from '../lib/meshcoreRoomSavedSecrets';
import {
  meshcoreRoomPostSendErrorMessage,
  meshcoreRoomPostSendErrorStored,
  sendMeshcoreRoomPostWithSentWait,
} from '../lib/meshcoreRoomSentWait';
import {
  MESHCORE_ROOM_LOGIN_ABORT_MESSAGE,
  MESHCORE_ROOM_LOGIN_NO_ROUTE_MESSAGE,
  MESHCORE_ROOM_LOGIN_PATH_SYNC_FAILED_MESSAGE,
  meshcoreAbortablePromise,
  meshcoreBeginRoomLoginOperation,
  meshcoreCancelRoomLogin,
  meshcoreClearAllRoomSessions,
  meshcoreClearRoomSession,
  meshcoreEndRoomLoginOperation,
  meshcoreGetRoomSession,
  meshcoreIsRoomLoggedIn,
  meshcoreIsRoomLoginAbortError,
  meshcoreRoomCanPost,
  meshcoreRoomEffectiveGuestPassword,
  meshcoreRoomLogin,
  meshcoreRoomLoginErrorIsAuthFailure,
  meshcoreRoomLoginErrorIsNoRoute,
  meshcoreRoomLogout,
  meshcoreRoomLogoutFailureMessage,
  meshcoreRoomTryEnsureCanPost,
  meshcoreThrowIfRoomLoginAborted,
  meshcoreTryRemoteServerLogin,
} from '../lib/meshcoreRoomSession';
import {
  meshcoreRoomStatusPingTraceResult,
  meshcoreShouldPingRoomViaStatus,
  runMeshcoreRoomStatusWithNotFoundRestore,
} from '../lib/meshcoreRoomStatusPing';
import {
  isMeshcoreRoomSyncSelectable,
  pickMostOverdueRoom,
  type RoomSyncSchedulerNode,
} from '../lib/meshcoreRoomSyncScheduler';
import {
  getMeshcoreRoomLastPostAt,
  getMeshcoreRoomSyncConfig,
  listMeshcoreRoomAutoLoginOnConnectNodeIds,
  listMeshcoreRoomSyncEnabledNodeIds,
  MESHCORE_ROOM_SYNC_SETTING_PREFIX,
  setMeshcoreRoomLastPostAt,
  setMeshcoreRoomSyncConfig,
  touchMeshcoreRoomLastSyncAt,
} from '../lib/meshcoreRoomSyncStorage';
import { setMeshcoreRuntimeMemorySnapshot } from '../lib/meshcoreRuntimeMemoryGauges';
import { runMeshcoreSelfTelemetryRequest } from '../lib/meshcoreSelfTelemetryRpc';
import {
  currentMeshcoreReplyTo,
  meshcoreMessageStoreId,
  meshcoreSortedStorePrior,
  pickedMeshcoreMessages,
  upsertMeshcoreMessageWithDedup,
} from '../lib/meshcoreStoreDedup';
import {
  buildMeshcoreSetOtherParamsFrame,
  enrichMeshCoreSelfInfo,
  MESHCORE_CONTACT_FLAG_FAVORITE,
  packMeshcoreTelemetryModesByte,
} from '../lib/meshcoreTelemetryPrivacy';
import {
  cancelAllPendingMeshcoreTracePaths,
  type MeshcoreTracePathResult,
  resetMeshcoreTracePathMultiplexOnDisconnect,
  startMeshcoreTracePathMultiplexed,
} from '../lib/meshcoreTracePathMultiplex';
import {
  awaitMeshcoreRepeaterAdminRfIdle,
  awaitMeshcoreRepeaterPingSettleForNode,
} from '../lib/meshcoreTraceRadioIdle';
import {
  meshcoreTracePrimeFloodWhenForPing,
  type MeshcoreTraceRoutePrimeMetrics,
  primeMeshcoreTraceRoute,
  primeMeshcoreTraceRouteWithFallback,
} from '../lib/meshcoreTraceRoutePrime';
import { type MeshcoreTraceWirePath, meshcoreTraceWirePath } from '../lib/meshcoreTraceWirePath';
import {
  coerceMeshcoreExportPrivateKeyResult,
  CONTACT_TYPE_LABELS,
  isMeshcoreTransportStatusChatLine,
  mergeHwModelOnContactUpdate,
  mergeMeshcoreChatStubNodes,
  MESHCORE_CHANNEL_NAME_MAX_LEN,
  MESHCORE_COORD_SCALE,
  MESHCORE_RPC_SNR_RAW_TO_DB,
  meshcoreConnectionImpliesUsbPower,
  meshcoreContactThresholds,
  meshcoreContactToMeshNode,
  meshcoreIsChatStubNodeId,
  meshcoreIsPlaceholderNodeLongName,
  meshcoreIsSyntheticPlaceholderPubKeyHex,
  meshcoreManufacturerModelFromDeviceQuery,
  meshcoreMaxContactsFromDeviceQuery,
  meshcoreMergeChannelDisplayNameOntoNode,
  meshcoreMergeContactAdvNameFromPrevious,
  meshcoreMergeContactHopsAwayFromPrevious,
  meshcoreMilliVoltsToApproximateBatteryPercent,
  meshcoreMinimalNodeFromAdvertEvent,
  meshcorePreviousAdvertNameForRebuild,
  meshcoreRemoveContactErrorMessage,
  meshcoreReportedMaxContactsIsProtocolCeiling,
  meshcoreScaledAdvLatLonToDeg,
  meshcoreSyntheticPlaceholderPubKeyHex,
  meshcoreTelemetryGpsAltitudeMeters,
  meshcoreTracePathLenToHops,
  meshcoreTraceResultToOutPathBytes,
  minimalMeshcoreChatNode,
  pubkeyToNodeId,
  resolveMeshcoreRoomLoginHopsAway,
} from '../lib/meshcoreUtils';
import {
  awaitMeshcoreWaitingMessagesDrainIdle,
  endMeshcoreSilentBulkCliPreempt,
  isMeshcoreWaitingMessagesTransportDeadError,
  logMeshcoreWaitingMessagesDrainError,
  markMeshcoreCompanionTx,
  meshcoreWaitingMessagesPeriodicPollDue,
  preemptMeshcoreSilentBulkForCli,
  resetMeshcoreWaitingMessagesDrainSchedule,
  scheduleMeshcoreWaitingMessagesDrain,
  shouldRunMeshcoreWaitingMessagesPeriodicPoll,
} from '../lib/meshcoreWaitingMessagesDrain';
import {
  attachMeshcoreProtocolIngress,
  finalizeMeshcoreDriverIdentity,
  meshcoreTransportParams,
} from '../lib/meshIdentityBridge';
import { tryAutoLaunchMqtt } from '../lib/mqttAutoLaunch';
import { consumeMqttUserDisconnect } from '../lib/mqttDisconnectIntent';
import {
  effectiveMessageTimestampMs,
  lastHeardToUnixSeconds,
  mergeMeshcoreLastHeardFromAdvert,
} from '../lib/nodeStatus';
import { claimLegacyMtMcIdentity } from '../lib/offlineProtocolIdentities';
import { publishOurPositionReference } from '../lib/ourPositionReference';
import { parseStoredJson } from '../lib/parseStoredJson';
import {
  consumeProtocolSerialAutoConnectOpenGuard,
  getProtocolSerialRfAutoConnectEpoch,
  isProtocolRfAutoConnectCancelled,
  isProtocolSerialAutoConnectOpenRejected,
  isProtocolSerialRfAutoConnectInFlight,
  resetProtocolRfAutoConnectCancel,
} from '../lib/protocolRfAutoConnectGate';
import { runExclusiveRadioWrite } from '../lib/radioProfileScan/scanOwnership';
import {
  clearRadioSelfPosition,
  readRadioSelfPosition,
  recordRadioSelfPosition,
} from '../lib/radioSelfPosition';
import { reactionGlyphFromPicker } from '../lib/reactions';
import { useRelayCoverageStore } from '../lib/relayCoverage/relayCoverageStore';
import {
  assertMeshcoreRepeaterCliCommand,
  calculateRepeaterCliTimeout,
  type CliHistoryEntry,
  computeRepeaterCliHopCount,
  createRepeaterCommandService,
  padRepeaterCliTimeoutForWaitingDrain,
  type RepeaterCommandService,
} from '../lib/repeaterCommandService';
import { createRepeaterRemoteRpcQueue } from '../lib/repeaterRemoteRpcQueue';
import { shouldReplaceRetainedChannelList } from '../lib/retainedChannelListOwner';
import { createRfReconnectController } from '../lib/rfReconnectController';
import { shouldPreferStaticOverDeviceGps } from '../lib/savedLocations';
import { isSerialPostWakeUntrusted, noteSerialDeliveryFailure } from '../lib/serialDeliveryHealth';
import {
  beginSerialPostWakeUntrustedWindow,
  runSerialDeliveryProbe,
  serialDeadThresholdMs,
} from '../lib/serialDeliveryProbe';
import { registerMeshcoreSerialDisconnectTarget } from '../lib/serialDisconnectRouter';
import {
  captureSerialIdentityForRediscovery,
  startSerialBackoffNudge,
  startSerialRediscovery,
} from '../lib/serialPortAutoRediscovery';
import {
  bindSerialClaimAttemptEpoch,
  forgetLostSerialPort,
  getSerialOpenHold,
  releasePublishedSerialOpenHold,
} from '../lib/serialPortClaim';
import {
  escalateSerialReconnectExhaustion,
  SERIAL_STALE_THRESHOLD_MS,
  SERIAL_WATCHDOG_INTERVAL_MS,
} from '../lib/serialPortRecovery';
import {
  isSerialPortTakenError,
  LAST_SERIAL_PORT_KEY,
  persistSerialPortIdentity,
} from '../lib/serialPortSignature';
import { registerMeshcoreSession } from '../lib/sessions/meshcoreSession';
import { afterStartupDbPrune } from '../lib/startupDbPrune';
import { getStoredMeshProtocol } from '../lib/storedMeshProtocol';
import {
  messageRecordsToChatMessages,
  nodeRecordBucketToMeshNodeMap,
} from '../lib/storeRecordAdapters';
import {
  computeMeshcoreDmAckWaitMs,
  computeRoomPostTotalTimeoutMs,
  MESHCORE_CONFIGURE_STALL_MS,
  MESHCORE_IDLE_LINK_PROBE_AFTER_MS,
  MESHCORE_IDLE_LINK_PROBE_TIMEOUT_MS,
  MESHCORE_LINK_WATCHDOG_CHECK_MS,
  MESHCORE_MAX_RECONNECT_DELAY_MS,
  MESHCORE_PLANNED_REBOOT_RECONNECT_DELAY_MS,
  MESHCORE_POST_CONNECT_SELF_TELEMETRY_DRAIN_WAIT_MS,
  MESHCORE_POST_CONNECT_SELF_TELEMETRY_TIMEOUT_MS,
  MESHCORE_REPEATER_ADMIN_RF_IDLE_MS,
  MESHCORE_REPEATER_ADMIN_SENT_WAIT_MS,
  MESHCORE_REPEATER_PING_SETTLE_SOFT_MS,
  MESHCORE_ROOM_AUTO_LOGIN_DEBOUNCE_MS,
  MESHCORE_ROOM_LOGIN_ROUTE_RESOLVE_MAX_MS,
  MESHCORE_ROOM_LOGIN_TOTAL_TIMEOUT_MS,
  MESHCORE_ROOM_SYNC_MIN_MESH_TX_SPACING_MS,
  MESHCORE_ROOM_SYNC_ROUTE_RESOLVE_FAST_MS,
  MESHCORE_ROOM_SYNC_TICK_MS,
  MESHCORE_SETUP_REPLY_TIMEOUT_MS,
  MESHCORE_STATS_POLL_MS,
  MESHCORE_STATS_RPC_TIMEOUT_MS,
  MESHCORE_TRACE_PING_DIRECT_FIRST_EXTRA_MS,
  MESHCORE_TRACE_PING_TOTAL_TIMEOUT_MS,
  MESHCORE_WAITING_MESSAGES_POLL_MS,
  MESHCORE_WAITING_MESSAGES_SILENT_TIMEOUT_MS,
  POWER_RESUME_MESHCORE_MESHTASTIC_SETTLE_MS,
  RF_SERIAL_OPEN_RETRY_DELAY_MS,
} from '../lib/timeConstants';
import type {
  ChatMessage,
  DeviceState,
  EnvironmentTelemetryPoint,
  IdentityId,
  MeshCoreLocalStats,
  MeshNode,
  MQTTStatus,
  TelemetryPoint,
} from '../lib/types';
import { setConnection } from '../stores/connectionStore';
import { useDiagnosticsStore } from '../stores/diagnosticsStore';
import {
  recordEnvironmentReading,
  subscribeEnvironmentHistoryCleared,
} from '../stores/environmentTelemetryStore';
import {
  aggregateMeshcoreMqttStatus,
  isMeshcoreMqttPublishEligible,
  useMeshcoreMqttFeedStatusStore,
} from '../stores/meshcoreMqttFeedStatusStore';
import {
  updateMessageStatus,
  upsertMessageRecordsForIdentity,
  useMessageStore,
} from '../stores/messageStore';
import { mirrorMqttStatusForProtocol } from '../stores/mqttConnectionMirror';
import { patchMeshcoreNodeLastHeardAt, removeNode, useNodeStore } from '../stores/nodeStore';
import { useNoiseFloorHistoryStore } from '../stores/noiseFloorHistoryStore';
import { computePathHash, usePathHistoryStore } from '../stores/pathHistoryStore';
import { useRepeaterSignalStore } from '../stores/repeaterSignalStore';
/** Wait for companion OK (event 0) / ERR (event 1) after sending a config frame. */
async function awaitMeshcoreCompanionConfigAck(
  conn: Pick<Connection, 'once' | 'off' | 'sendToRadioFrame'>,
  frame: Uint8Array,
  rejectedMessage: string,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const onOk = () => {
      conn.off(0, onOk);
      conn.off(1, onErr);
      resolve();
    };
    const onErr = () => {
      conn.off(0, onOk);
      conn.off(1, onErr);
      reject(new Error(rejectedMessage));
    };
    conn.once(0, onOk);
    conn.once(1, onErr);
    void conn.sendToRadioFrame(frame).catch((e: unknown) => {
      conn.off(0, onOk);
      conn.off(1, onErr);
      reject(e instanceof Error ? e : new Error(String(e)));
    });
  });
}

/** Path-updated rebuild merges chat stubs without nesting a setState updater in the debounce. */
function meshcorePathUpdatedNodesMergeUpdater(
  newNodes: Map<number, MeshNode>,
): (prev: Map<number, MeshNode>) => Map<number, MeshNode> {
  // Do not revive user-deleted contacts on a path-updated rebuild (unlike a full `fromRadio`
  // apply, a successful radio remove must keep its tombstone here).
  return (prev) =>
    filterOutMeshcoreLocallyDeletedContacts(mergeMeshcoreChatStubNodes(prev, newNodes));
}

/**
 * Merge live radio-contact pubkeys into the existing node-id → hex map (same style as
 * `offloadContactsFromRadio`). Replacing the map would drop SQLite-hydrated off-radio entries
 * that are no longer on the radio but still shown in the Contacts list, so start from `prev`,
 * prune locally-deleted ids (so a removed contact's key does not linger), then upsert self +
 * current radio contacts.
 */
function mergeMeshcorePubKeyHexFromContacts(
  contacts: MeshCoreContactRaw[],
  self?: MeshCoreSelfInfo | null,
): (prev: Map<number, string>) => Map<number, string> {
  return (prev) => {
    const next = filterOutMeshcoreLocallyDeletedContacts(new Map(prev));
    if (self?.publicKey?.length === 32) {
      const selfId = pubkeyToNodeId(self.publicKey);
      if (selfId !== 0) next.set(selfId, bytesToHex(self.publicKey));
    }
    for (const c of contacts) {
      const id = pubkeyToNodeId(c.publicKey);
      if (id !== 0) next.set(id, bytesToHex(c.publicKey));
    }
    return next;
  };
}

interface MeshcoreDbContactRow {
  node_id: number;
  adv_name: string | null;
  contact_type: number;
  last_advert: number | null;
  adv_lat: number | null;
  adv_lon: number | null;
  last_snr: number | null;
  last_rssi: number | null;
  favorited: number;
  hops_away: number | null;
}

function mergeMeshcoreDbHopsAway(
  existing: MeshNode | undefined,
  row: MeshcoreDbContactRow,
): number | undefined {
  if (row.hops_away == null) return existing?.hops_away;
  if (existing?.hops_away == null) return row.hops_away;
  return Math.min(existing.hops_away, row.hops_away);
}

function meshcoreNodeFromDbContact(
  row: MeshcoreDbContactRow,
  selfId: number,
  mergedHopsAway: number | undefined,
): MeshNode {
  const useStatic = shouldPreserveStaticGpsForSelfNode(row.node_id, selfId);
  const storedStatic = useStatic ? readStoredStaticGps() : null;
  return {
    node_id: row.node_id,
    long_name: row.adv_name ?? `Node-${row.node_id.toString(16).toUpperCase()}`,
    short_name: '',
    hw_model: CONTACT_TYPE_LABELS[row.contact_type] ?? 'Unknown',
    battery: 0,
    snr: row.last_snr ?? 0,
    rssi: row.last_rssi ?? 0,
    last_heard: row.last_advert ?? 0,
    latitude: storedStatic?.lat ?? row.adv_lat ?? null,
    longitude: storedStatic?.lon ?? row.adv_lon ?? null,
    favorited: row.favorited === 1,
    ...(mergedHopsAway != null ? { hops_away: mergedHopsAway } : {}),
  };
}

interface MeshcoreSavedHopRow {
  node_id: number;
  hops?: number | null;
  hops_away?: number | null;
}

async function loadSavedHopsByNodeId(): Promise<Map<number, number>> {
  const savedHopsByNodeId = new Map<number, number>();
  try {
    const savedRows = (await window.electronAPI.db.getNodes()) as MeshcoreSavedHopRow[];
    for (const r of savedRows) {
      const h = r.hops ?? r.hops_away;
      if (h != null && Number.isFinite(h)) savedHopsByNodeId.set(r.node_id, h);
    }
  } catch (e) {
    console.warn(
      'mcL1198 [useMeshcoreRuntime] buildNodesFromContacts: getNodes for hops fallback ' +
        errLikeToLogString(e),
    );
  }
  return savedHopsByNodeId;
}

interface MeshcoreContactPersistOpts {
  assertCurrent?: () => void;
  awaitPersistence?: boolean;
  radioSnapshotBefore?: string;
}

async function persistMeshcoreContactRows(
  rows: ReturnType<typeof contactToDbRow>[],
  opts: MeshcoreContactPersistOpts | undefined,
  identityId: string,
): Promise<void> {
  if (rows.length === 0 && opts?.radioSnapshotBefore === undefined) return;
  const persist = window.electronAPI.db.saveMeshcoreContactsBatch(
    rows,
    opts?.radioSnapshotBefore,
    identityId,
  );
  if (opts?.awaitPersistence) {
    await persist;
    opts.assertCurrent?.();
    return;
  }
  void persist.catch((e: unknown) => {
    console.warn(
      'mcL1199 [useMeshcoreRuntime] saveMeshcoreContactsBatch error ' + errLikeToLogString(e),
    );
  });
}

interface MeshcoreSelfBattery {
  voltage: number;
  battery: number | undefined;
}

interface MeshcoreSelfAdv {
  lat: number | null;
  lon: number | null;
}

interface MeshcoreStaticGps {
  lat: number;
  lon: number;
}

function resolveMeshcoreSelfDisplayName(
  self: MeshCoreSelfInfo,
  selfNode: MeshNode | undefined,
  myNodeId: number,
): string {
  const trimmed = typeof self.name === 'string' ? self.name.trim() : '';
  return trimmed || selfNode?.long_name || `Node-${myNodeId.toString(16).toUpperCase()}`;
}

function resolveMeshcoreSelfBattery(
  batteryMilliVolts: number | null | undefined,
): MeshcoreSelfBattery | null {
  if (batteryMilliVolts == null || !Number.isFinite(batteryMilliVolts)) return null;
  return {
    voltage: batteryMilliVolts / 1000,
    battery: meshcoreMilliVoltsToApproximateBatteryPercent(batteryMilliVolts),
  };
}

function mergeMeshcoreSelfNode(
  selfNode: MeshNode,
  displayLongName: string,
  battery: MeshcoreSelfBattery | null,
  adv: MeshcoreSelfAdv,
  storedStatic: MeshcoreStaticGps | null,
): MeshNode {
  return {
    ...selfNode,
    long_name: displayLongName,
    short_name: '',
    hops_away: 0,
    latitude: storedStatic?.lat ?? adv.lat ?? selfNode.latitude ?? null,
    longitude: storedStatic?.lon ?? adv.lon ?? selfNode.longitude ?? null,
    ...battery,
  };
}

function buildMeshcoreSelfNode(
  myNodeId: number,
  self: MeshCoreSelfInfo,
  displayLongName: string,
  battery: MeshcoreSelfBattery | null,
  adv: MeshcoreSelfAdv,
  storedStatic: MeshcoreStaticGps | null,
): MeshNode {
  return {
    node_id: myNodeId,
    long_name: displayLongName,
    short_name: '',
    hw_model: CONTACT_TYPE_LABELS[self.type] ?? 'Unknown',
    battery: battery?.battery ?? 0,
    snr: 0,
    rssi: 0,
    last_heard: Math.floor(Date.now() / 1000),
    latitude: storedStatic?.lat ?? adv.lat,
    longitude: storedStatic?.lon ?? adv.lon,
    hops_away: 0,
    ...(battery?.voltage != null ? { voltage: battery.voltage } : {}),
  };
}

function applyMeshcoreSelfNodeToMap(
  nextNodes: Map<number, MeshNode>,
  myNodeId: number,
  self: MeshCoreSelfInfo,
): void {
  const selfNode = nextNodes.get(myNodeId);
  const displayLongName = resolveMeshcoreSelfDisplayName(self, selfNode, myNodeId);
  const battery = resolveMeshcoreSelfBattery(self.batteryMilliVolts);
  const adv = meshcoreScaledAdvLatLonToDeg(self.advLat ?? 0, self.advLon ?? 0);
  // Hard-set / advert position is a configured radio position, not live device GPS. Record it
  // once: a later self-info snapshot can still carry the previous advert after setAdvertLatLong,
  // and recordRadioSelfPosition only refuses advert-over-live, not advert-over-advert.
  if (adv.lat != null && adv.lon != null && readRadioSelfPosition('meshcore') == null) {
    recordRadioSelfPosition('meshcore', adv.lat, adv.lon, null, 'advert');
  }
  const storedStatic = hasStoredStaticGps() ? readStoredStaticGps() : null;
  nextNodes.set(
    myNodeId,
    selfNode
      ? mergeMeshcoreSelfNode(selfNode, displayLongName, battery, adv, storedStatic)
      : buildMeshcoreSelfNode(myNodeId, self, displayLongName, battery, adv, storedStatic),
  );
}

function applyMeshcoreTraceHopsToMap(
  nextNodes: Map<number, MeshNode>,
  myNodeId: number,
  traceResults: Map<number, MeshcoreTraceResultEntry>,
): void {
  for (const [nodeId, tr] of traceResults) {
    if (myNodeId > 0 && nodeId === myNodeId) continue;
    // Room Status-ping synthetics are not TraceData — do not stamp hops_away from them.
    if (tr.fromStatusPing) continue;
    const existing = nextNodes.get(nodeId);
    if (!existing) continue;
    nextNodes.set(nodeId, { ...existing, hops_away: meshcoreTracePathLenToHops(tr.pathLen) });
  }
}

function applySavedHopsFallback(
  nextNodes: Map<number, MeshNode>,
  savedHopsByNodeId: Map<number, number>,
): void {
  for (const [nodeId, node] of nextNodes) {
    if (node.hops_away !== undefined) continue;
    const savedHops = savedHopsByNodeId.get(nodeId);
    if (savedHops != null) nextNodes.set(nodeId, { ...node, hops_away: savedHops });
  }
}

function parseMeshcoreTelemetryEntries(lppSensorData: Uint8Array | undefined): CayenneLppEntry[] {
  if (!lppSensorData) return [];
  try {
    return CayenneLpp.parse(lppSensorData) as CayenneLppEntry[];
  } catch (parseErr: unknown) {
    console.warn(
      'mcL1280 [useMeshcoreRuntime] telemetry CayenneLpp.parse error ' +
        errLikeToLogString(parseErr),
    );
    return [];
  }
}

function applyCayenneEntryFields(entries: CayenneLppEntry[], result: MeshCoreNodeTelemetry): void {
  const temps = assignCayenneTemperatureFields(entries, CayenneLpp.LPP_TEMPERATURE);
  result.temperature = temps.temperature;
  result.mcuTemperature = temps.mcuTemperature;
  for (const entry of entries) {
    if (entry.type === CayenneLpp.LPP_TEMPERATURE) {
      // handled above (env vs MCU by channel)
    } else if (entry.type === CayenneLpp.LPP_RELATIVE_HUMIDITY && typeof entry.value === 'number') {
      result.relativeHumidity = entry.value;
    } else if (
      entry.type === CayenneLpp.LPP_BAROMETRIC_PRESSURE &&
      typeof entry.value === 'number'
    ) {
      result.barometricPressure = entry.value;
    } else if (entry.type === CayenneLpp.LPP_VOLTAGE && typeof entry.value === 'number') {
      result.voltage = entry.value;
    } else if (
      entry.type === CayenneLpp.LPP_GPS &&
      typeof entry.value === 'object' &&
      entry.value !== null
    ) {
      result.gps = entry.value;
    }
  }
}

function buildMeshcoreTelemetryResult(entries: CayenneLppEntry[]): MeshCoreNodeTelemetry {
  const result: MeshCoreNodeTelemetry = { fetchedAt: Date.now(), entries };
  applyCayenneEntryFields(entries, result);
  return result;
}

function hasMeshcoreEnvironmentReading(
  fromWire: ReturnType<typeof cayenneWireEntriesToEnvironmentReading>,
  result: MeshCoreNodeTelemetry,
): boolean {
  return (
    fromWire != null ||
    result.temperature != null ||
    result.mcuTemperature != null ||
    result.relativeHumidity != null ||
    result.barometricPressure != null
  );
}

function buildMeshcoreEnvironmentPoint(
  nodeId: number,
  result: MeshCoreNodeTelemetry,
  fromWire: ReturnType<typeof cayenneWireEntriesToEnvironmentReading>,
): EnvironmentTelemetryPoint {
  return {
    timestamp: result.fetchedAt,
    nodeNum: nodeId,
    temperature: fromWire?.temperature ?? result.temperature,
    mcuTemperature: fromWire?.mcuTemperature ?? result.mcuTemperature,
    relativeHumidity: fromWire?.relativeHumidity ?? result.relativeHumidity,
    barometricPressure: fromWire?.barometricPressure ?? result.barometricPressure,
    lux: fromWire?.lux,
    windDirection: fromWire?.windDirection,
    co2: fromWire?.co2,
  };
}

function withNodeAltitude(
  nodes: Map<number, MeshNode>,
  nodeId: number,
  altitude: number,
): Map<number, MeshNode> {
  const current = nodes.get(nodeId);
  if (!current) return nodes;
  const next = new Map(nodes);
  next.set(nodeId, { ...current, altitude });
  return next;
}

interface OutgoingMeshcoreDmSave {
  identityId: string;
  senderId: number;
  senderName: string;
  payload: string;
  timestamp: number;
  status: 'sending' | 'acked';
  packetId?: number;
  replyId?: number;
  toNode: number;
  onError: (e: unknown) => void;
}

function saveOutgoingMeshcoreDm(args: OutgoingMeshcoreDmSave): void {
  void window.electronAPI.db
    .saveMeshcoreMessage({
      identity_id: args.identityId,
      sender_id: args.senderId || null,
      sender_name: args.senderName,
      payload: args.payload,
      channel_idx: -1,
      timestamp: args.timestamp,
      status: args.status,
      ...(args.packetId != null ? { packet_id: args.packetId } : {}),
      reply_id: args.replyId ?? null,
      to_node: args.toNode,
    })
    .catch(args.onError);
}

interface MeshcoreContactKeyRow {
  node_id: number;
  nickname?: string | null;
  adv_name: string | null;
  public_key: string;
}

/**
 * Records each saved contact's nickname and the name it advertises. Nodes built from these rows
 * show the nickname as `long_name`, so a rebuild from the radio's contacts needs both to tell the
 * nickname from the name on air; without them it saves the nickname as `adv_name`.
 */
function seedMeshcoreContactNamesFromRows(
  rows: readonly Pick<MeshcoreContactKeyRow, 'node_id' | 'nickname' | 'adv_name'>[],
  nicknameMap: Map<number, string>,
): void {
  for (const row of rows) {
    if (row.nickname) nicknameMap.set(row.node_id, row.nickname);
    rememberMeshcoreLiveAdvertName(row.node_id, row.adv_name);
  }
}

/** Registers DB contact public keys/prefixes and returns full 64-hex keys by node id. */
function populateMeshcorePubKeyMapsFromRows(
  rows: readonly MeshcoreContactKeyRow[],
  nicknameMap: Map<number, string>,
  pubKeyMap: Map<number, Uint8Array>,
  prefixMap: Map<string, number>,
): Map<number, string> {
  const dbPubKeyHexByNodeId = new Map<number, string>();
  seedMeshcoreContactNamesFromRows(rows, nicknameMap);
  for (const row of rows) {
    const hex = row.public_key.replace(/\s/g, '').toLowerCase();
    if (meshcoreIsSyntheticPlaceholderPubKeyHex(hex) || hex.length < 12) continue;
    const pairs = hex.match(/.{2}/g);
    if (!pairs) continue;
    pubKeyMap.set(row.node_id, new Uint8Array(pairs.map((b) => parseInt(b, 16))));
    prefixMap.set(hex.slice(0, 12), row.node_id);
    if (hex.length === 64) dbPubKeyHexByNodeId.set(row.node_id, hex);
  }
  return dbPubKeyHexByNodeId;
}

function addMeshcoreSelfHexFromSelfInfo(
  map: Map<number, string>,
  self: MeshCoreSelfInfo | null | undefined,
): void {
  if (self?.publicKey?.length !== 32) return;
  const selfId = pubkeyToNodeId(self.publicKey);
  if (selfId !== 0) map.set(selfId, bytesToHex(self.publicKey));
}

function repairMeshcoreHydrationMessages(
  mappedPreview: ChatMessage[],
  initial: Map<number, MeshNode>,
  myNodeNum: number,
): ChatMessage[] {
  return repairMeshcoreHydratedMessages(
    mappedPreview,
    meshcoreRoomServerIdsFromNodes(initial.values()),
    myNodeNum,
  );
}

function meshcorePubKeyHexForNode(pubKey: Uint8Array | undefined, nodeId: number): string {
  if (pubKey == null) return meshcoreSyntheticPlaceholderPubKeyHex(nodeId);
  return Array.from(pubKey)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function patchNodeFavoritedInMap(
  prev: Map<number, MeshNode>,
  nodeId: number,
  favorited: boolean,
  fallback: MeshNode | undefined,
): Map<number, MeshNode> {
  const node = prev.get(nodeId) ?? fallback;
  if (!node) return prev;
  const next = new Map(prev);
  next.set(nodeId, { ...node, favorited });
  return next;
}

interface NormalizedMeshcoreConnectError {
  error: Error;
  bleTimeoutStage: ReturnType<typeof classifyMeshcoreBleTimeoutStage>;
  isBleConnectTimeout: boolean;
}

/** Map a transport error message onto the user-facing MeshCore error key. */
function resolveMeshcoreConnectErrorKey(args: {
  safeMessage: string;
  bleTimeoutStage: ReturnType<typeof classifyMeshcoreBleTimeoutStage>;
  isBleConnectTimeout: boolean;
  displayMessage: string;
}): string {
  if (/already in progress|Connection already in progress/i.test(args.safeMessage)) {
    return 'meshcore.errors.bleAlreadyInProgress';
  }
  if (isMeshcoreMissingServicesErrorMessage(args.safeMessage)) {
    return 'meshcore.errors.bleMissingServices';
  }
  if (/already in use by the/i.test(args.safeMessage)) {
    return 'meshcore.errors.blePeripheralInUse';
  }
  if (!args.isBleConnectTimeout) return args.displayMessage;
  return args.bleTimeoutStage === 'protocol-handshake'
    ? 'meshcore.errors.bleTimeoutHandshake'
    : 'meshcore.errors.bleTimeoutGatt';
}

/** Map transport errors onto user-facing MeshCore error keys. */
function normalizeMeshcoreConnectError(
  type: 'ble' | 'serial' | 'tcp',
  err: unknown,
): NormalizedMeshcoreConnectError {
  const safeMessage =
    (serializeErrorLike(err) || 'meshcore.errors.connectionFailed').trim() ||
    'meshcore.errors.connectionFailed';
  const bleTimeoutStage = type === 'ble' ? classifyMeshcoreBleTimeoutStage(safeMessage) : 'unknown';
  const isBleConnectTimeout = bleTimeoutStage !== 'unknown';
  // meshcore.js rejects with no value when the radio never answers (or answers with an error frame).
  // Over USB that is most often firmware with no USB companion interface.
  const fallbackMessage =
    err == null && type === 'ble'
      ? 'meshcore.errors.bleNoDetails'
      : err == null && type === 'serial'
        ? 'meshcore.errors.serialNoAnswer'
        : 'meshcore.errors.connectionFailed';
  const displayMessage =
    safeMessage !== 'meshcore.errors.connectionFailed' && safeMessage !== 'Connection failed'
      ? safeMessage
      : fallbackMessage;
  const message = resolveMeshcoreConnectErrorKey({
    safeMessage,
    bleTimeoutStage,
    isBleConnectTimeout,
    displayMessage,
  });
  return { error: new Error(message), bleTimeoutStage, isBleConnectTimeout };
}

/** Air-utilization delta since the previous stats poll (undefined on first/degenerate delta). */
function computeMeshcoreAirUtil(args: {
  txAirSecs: number;
  prevTxAirSecs: number | null;
  prevTimestamp: number | null;
  now: number;
}): { airUtilTx: number | undefined; channelUtilization: number | undefined } {
  if (args.prevTxAirSecs === null || args.prevTimestamp === null) {
    return { airUtilTx: undefined, channelUtilization: undefined };
  }
  const deltaTxAirSecs = args.txAirSecs - args.prevTxAirSecs;
  const deltaTimeSecs = (args.now - args.prevTimestamp) / 1000;
  if (deltaTimeSecs <= 0 || deltaTxAirSecs < 0) {
    return { airUtilTx: undefined, channelUtilization: undefined };
  }
  const airUtilTx = (deltaTxAirSecs / deltaTimeSecs) * 100;
  return { airUtilTx, channelUtilization: airUtilTx };
}

interface MeshcoreLocalStatsInput {
  batteryMilliVolts: number;
  uptimeSecs: number;
  queueLen: number;
  noiseFloor: number;
  lastRssi: number;
  lastSnr: number;
  txAirSecs: number;
  rxAirSecs: number;
  recv: number;
  sent: number;
  nSentFlood: number;
  nSentDirect: number;
  nRecvFlood: number;
  nRecvDirect: number;
  nRecvErrors: number | undefined;
  channelUtilization: number | undefined;
  airUtilTx: number | undefined;
  fetchedAt: number;
}

function buildMeshcoreLocalStats(input: MeshcoreLocalStatsInput): MeshCoreLocalStats {
  return {
    batteryMilliVolts: input.batteryMilliVolts,
    uptimeSecs: input.uptimeSecs,
    queueLen: input.queueLen,
    noiseFloor: input.noiseFloor,
    lastRssi: input.lastRssi,
    lastSnr: input.lastSnr,
    txAirSecs: input.txAirSecs,
    rxAirSecs: input.rxAirSecs,
    recv: input.recv,
    sent: input.sent,
    nSentFlood: input.nSentFlood,
    nSentDirect: input.nSentDirect,
    nRecvFlood: input.nRecvFlood,
    nRecvDirect: input.nRecvDirect,
    nRecvErrors: input.nRecvErrors ?? undefined,
    channelUtilization: input.channelUtilization,
    airUtilTx: input.airUtilTx,
    fetchedAt: input.fetchedAt,
  };
}

/** Persists offloaded contact rows, reporting progress and rethrowing save failures. */
async function saveOffloadedContactRows(
  rows: ReturnType<typeof contactToDbRow>[],
  onProgress: MeshcoreOffloadFromRadioOptions['onProgress'],
  identityId: string,
): Promise<void> {
  onProgress?.({ phase: 'saving', current: 0, total: rows.length });
  if (rows.length === 0) return;
  try {
    await window.electronAPI.db.saveMeshcoreContactsBatch(rows, undefined, identityId);
  } catch (e: unknown) {
    console.warn(
      'mcL1258 [useMeshcoreRuntime] offloadContactsFromRadio saveMeshcoreContactsBatch error ' +
        errLikeToLogString(e),
    );
    throw e;
  }
}

/** Drops the favorites: starred in the app, or with the favorite flag on the radio. */
async function withoutMeshcoreFavorites(
  contacts: MeshCoreContactRaw[],
  identityId: string,
): Promise<MeshCoreContactRaw[]> {
  const rows = (await window.electronAPI.db.getMeshcoreContacts(
    identityId,
  )) as MeshcoreContactDbRow[];
  const starred = new Set(rows.filter((row) => row.favorited).map((row) => row.node_id));
  return contacts.filter(
    (c) =>
      (c.flags & MESHCORE_CONTACT_FLAG_FAVORITE) === 0 && !starred.has(pubkeyToNodeId(c.publicKey)),
  );
}

/** Merge an offloaded radio contact with live advert/nickname state into a DB row. */
function buildOffloadedContactRow(args: {
  contact: ReturnType<typeof meshcoreContactRawFromDevice>;
  now: string;
  prevNode: MeshNode | undefined;
  nickname: string | undefined;
  prevHops: number | undefined;
}): ReturnType<typeof contactToDbRow> {
  const id = pubkeyToNodeId(args.contact.publicKey);
  const base = meshcoreContactToMeshNode(args.contact);
  const mergedHops = meshcoreMergeContactHopsAwayFromPrevious(base.hops_away, args.prevHops, 0);
  const mergedAdvName = meshcoreMergeContactAdvNameFromPrevious(
    base.long_name,
    meshcorePreviousAdvertNameForRebuild(
      args.prevNode?.long_name,
      args.nickname,
      rememberedMeshcoreLiveAdvertName(id),
      id,
    ),
    id,
    {
      prevLastHeard: args.prevNode?.last_heard,
      radioLastAdvert: args.contact.lastAdvert,
    },
  );
  rememberMeshcoreLiveAdvertName(id, mergedAdvName);
  return contactToDbRow(
    { ...args.contact, advName: mergedAdvName },
    args.nickname ?? null,
    1,
    args.now,
    mergedHops,
  );
}

/** 12-hex prefix used for MeshCore pubkey-prefix routing maps. */
function meshcorePubKeyPrefixHex(publicKey: Uint8Array): string {
  return Array.from(publicKey.slice(0, 6))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function applyMeshcoreContactStats(node: MeshNode, prevNode: MeshNode | undefined): void {
  if (prevNode?.channel_utilization != null) {
    node.channel_utilization = prevNode.channel_utilization;
  }
  if (prevNode?.air_util_tx != null) node.air_util_tx = prevNode.air_util_tx;
  if (prevNode?.meshcore_local_stats != null) {
    node.meshcore_local_stats = prevNode.meshcore_local_stats;
  }
  const mergedHwModel = mergeHwModelOnContactUpdate(prevNode?.hw_model, node.hw_model);
  if (mergedHwModel !== node.hw_model) node.hw_model = mergedHwModel;
}

interface MeshcoreContactNodeBuild {
  node: MeshNode;
  mergedAdvName: string;
  slicedPath: Uint8Array;
}

/** Merge one radio contact with prior UI state, saved hops and nickname overlays. */
function buildMeshcoreContactNode(
  contact: MeshCoreContactRaw,
  prevSnap: Map<number, MeshNode>,
  savedHopsByNodeId: Map<number, number>,
  nicknameMap: Map<number, string>,
): MeshcoreContactNodeBuild {
  const base = meshcoreContactToMeshNode(contact);
  const prevNode = prevSnap.get(base.node_id);
  const slicedPath = meshcoreContactOutPathBytesForTrace(contact);
  const last_heard = mergeMeshcoreLastHeardFromAdvert(contact.lastAdvert, prevNode?.last_heard);
  const effectivePrevHops = prevNode?.hops_away ?? savedHopsByNodeId.get(base.node_id);
  const hopsAway = meshcoreMergeContactHopsAwayFromPrevious(
    base.hops_away,
    effectivePrevHops,
    slicedPath.length,
  );
  const nick = nicknameMap.get(base.node_id);
  // Nickname overlay runs after this loop; merge stored advert name, not the nick.
  const mergedAdvName = meshcoreMergeContactAdvNameFromPrevious(
    base.long_name,
    meshcorePreviousAdvertNameForRebuild(
      prevNode?.long_name,
      nick,
      rememberedMeshcoreLiveAdvertName(base.node_id),
      base.node_id,
    ),
    base.node_id,
    { prevLastHeard: prevNode?.last_heard, radioLastAdvert: contact.lastAdvert },
  );
  const node: MeshNode = { ...base, last_heard, hops_away: hopsAway, long_name: mergedAdvName };
  applyMeshcoreContactStats(node, prevNode);
  return { node, mergedAdvName, slicedPath };
}

function recordMeshcoreContactPathHistory(
  node: MeshNode,
  slicedPath: Uint8Array,
  outPathLen: number | undefined,
): void {
  if (slicedPath.length === 0) return;
  const contactPathBytes = Array.from(slicedPath);
  const pathHash = computePathHash(contactPathBytes);
  // Displayed hops keep the lowest count ever seen, so a route of the radio brings its own, also
  // to a record that was saved with the displayed one.
  const routeHops = meshcoreRadioContactRoute(outPathLen)?.hopCount;
  const existing = usePathHistoryStore.getState().records.get(node.node_id) ?? [];
  if (existing.some((r) => r.pathHash === pathHash && r.hopCount === (routeHops ?? r.hopCount))) {
    return;
  }
  const hops = routeHops ?? node.hops_away ?? Math.max(0, contactPathBytes.length - 1);
  usePathHistoryStore.getState().recordPathUpdated(node.node_id, contactPathBytes, hops, false);
}

function buildMeshcoreContactDbRow(
  contact: MeshCoreContactRaw,
  mergedAdvName: string,
  contactsFromRadio: boolean,
  hopsAway: number | undefined,
  prevHopsAway: number | undefined,
): ReturnType<typeof contactToDbRow> {
  // Save with on_radio=1 when contacts came from radio.
  return contactToDbRow(
    { ...contact, advName: mergedAdvName },
    undefined,
    contactsFromRadio ? 1 : 0,
    new Date().toISOString(),
    hopsAway ?? prevHopsAway ?? undefined,
  );
}

/** For setup calls without a limit of their own. The caller logs the timeout and carries on. */
function limitMeshcoreSetupReply<T>(reply: Promise<T>, label: string): Promise<T> {
  return withTimeout(reply, MESHCORE_SETUP_REPLY_TIMEOUT_MS, label);
}

/** The user left the radio these commands wait for: the next one must never get them. */
function endWaitingMeshcoreUserTx(): void {
  const left = new MeshcoreRadioLeftError();
  rejectMeshcoreTcpLiveForUserTx(left);
  for (const end of meshcoreReadsToEnd) end(left);
}

const meshcoreReadsToEnd = new Set<(left: MeshcoreRadioLeftError) => void>();

/** Ends `read` for its caller when the user leaves the radio, which may never answer it. */
function endMeshcoreReadWithRadio(read: Promise<void>): Promise<void> {
  return new Promise((resolve, reject) => {
    meshcoreReadsToEnd.add(reject);
    void read.then(resolve, reject).finally(() => meshcoreReadsToEnd.delete(reject));
  });
}

function readMeshcoreFloodScopeHashtagSetting(): string {
  const settings = parseStoredJson<{ meshcoreFloodScopeHashtag?: string }>(
    getAppSettingsRaw(),
    'meshcore flood scope',
  );
  return typeof settings?.meshcoreFloodScopeHashtag === 'string'
    ? settings.meshcoreFloodScopeHashtag
    : '';
}

export function useMeshcoreRuntime() {
  // Restore tombstones before any contact/message hydration in this session.
  restoreMeshcoreLocallyDeletedContactsFromStorage();
  const [state, setState] = useState<DeviceState>(INITIAL_STATE);
  const [queueStatus, setQueueStatus] = useState<{
    free: number;
    maxlen: number;
    res: number;
  } | null>(null);
  const [nodes, setNodes] = useState<Map<number, MeshNode>>(new Map());
  const latest_nodesRef = useRef(nodes);
  latest_nodesRef.current = nodes;
  /** The mesh profile `nodes` belongs to. During a switch it is still the one that is left. */
  const nodesProfileIdentityIdRef = useRef(getActiveMeshProfileHistoryIdentityId('meshcore'));
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const latest_messagesRef = useRef(messages);
  latest_messagesRef.current = messages;
  const [channels, setChannels] = useState<{ index: number; name: string; secret: Uint8Array }[]>(
    [],
  );
  const latest_channelsRef = useRef(channels);
  latest_channelsRef.current = channels;
  /**
   * Node id that owns `channels` after disconnect. Cleared only when a different
   * radio's self-info arrives or the mesh profile history rebinds — so Chat can
   * keep showing the last radio's channel chips while read-only.
   */
  const [channelListNodeId, setChannelListNodeId] = useState<number | null>(null);
  const channelListNodeIdRef = useRef<number | null>(null);
  /** Last radio Chat chips restored without secrets after a cold start. */
  const [restoredChatChannels, setRestoredChatChannels] = useState<
    { index: number; name: string }[]
  >([]);
  const [restoredChannelKeyByIndex, setRestoredChannelKeyByIndex] = useState<
    Record<number, string>
  >({});
  /** True after a successful init channel dump this session, including an empty table. */
  const [channelDumpReady, setChannelDumpReady] = useState(false);
  /** Indexed dumps may replace the saved Chat layout. A single-slot edit does not. */
  const [channelDumpComplete, setChannelDumpComplete] = useState(false);
  const channelDumpCompleteRef = useRef(false);
  channelDumpCompleteRef.current = channelDumpComplete;
  /** Pre-v3 SDK dumps can be send-ready without proving a complete table. */
  const [channelDumpSendReady, setChannelDumpSendReady] = useState(false);
  const [selfInfo, setSelfInfo] = useState<MeshCoreSelfInfo | null>(null);
  const [meshcoreContactsForTelemetry, setMeshcoreContactsForTelemetry] = useState<
    MeshCoreContactRaw[]
  >([]);
  const latest_meshcoreContactsForTelemetryRef = useRef(meshcoreContactsForTelemetry);
  latest_meshcoreContactsForTelemetryRef.current = meshcoreContactsForTelemetry;
  /** True once a contacts dump from the connected radio has been applied this session. */
  const [meshcoreRadioContactsLoaded, setMeshcoreRadioContactsLoaded] = useState(false);
  const meshcoreRadioContactsLoadedRef = useRef(false);
  const [meshcorePubKeyHexByNodeId, setMeshcorePubKeyHexByNodeId] = useState<Map<number, string>>(
    new Map(),
  );
  const latest_meshcorePubKeyHexByNodeIdRef = useRef(meshcorePubKeyHexByNodeId);
  latest_meshcorePubKeyHexByNodeIdRef.current = meshcorePubKeyHexByNodeId;
  const [meshcoreAutoadd, setMeshcoreAutoadd] = useState<MeshcoreAutoaddWireState | null>(null);
  const [ourPosition, setOurPosition] = useState<OurPosition | null>(null);
  const [deviceLogs, setDeviceLogs] = useState<DeviceLogEntry[]>([]);
  const latest_deviceLogsRef = useRef(deviceLogs);
  latest_deviceLogsRef.current = deviceLogs;
  const [rawPackets, setRawPackets] = useState<RxPacketEntry[]>([]);
  const latest_rawPacketsRef = useRef(rawPackets);
  latest_rawPacketsRef.current = rawPackets;
  const [telemetry, setTelemetry] = useState<TelemetryPoint[]>([]);
  const latest_telemetryRef = useRef(telemetry);
  latest_telemetryRef.current = telemetry;
  const [signalTelemetry, setSignalTelemetry] = useState<TelemetryPoint[]>([]);
  const latest_signalTelemetryRef = useRef(signalTelemetry);
  latest_signalTelemetryRef.current = signalTelemetry;
  const [meshcoreTraceResults, setMeshcoreTraceResults] = useState<
    Map<number, MeshcoreTraceResultEntry>
  >(new Map());
  const latest_meshcoreTraceResultsRef = useRef(meshcoreTraceResults);
  latest_meshcoreTraceResultsRef.current = meshcoreTraceResults;
  const meshcoreTraceResultsRef = useRef<Map<number, MeshcoreTraceResultEntry>>(new Map());
  const meshcoreTracePingPendingCountRef = useRef<Map<number, number>>(new Map());
  const [meshcoreNodeStatus, setMeshcoreNodeStatus] = useState<Map<number, MeshCoreRepeaterStatus>>(
    new Map(),
  );
  const latest_meshcoreNodeStatusRef = useRef(meshcoreNodeStatus);
  latest_meshcoreNodeStatusRef.current = meshcoreNodeStatus;
  const [meshcoreNodeTelemetry, setMeshcoreNodeTelemetry] = useState<
    Map<number, MeshCoreNodeTelemetry>
  >(new Map());
  const latest_meshcoreNodeTelemetryRef = useRef(meshcoreNodeTelemetry);
  latest_meshcoreNodeTelemetryRef.current = meshcoreNodeTelemetry;
  const [meshcoreTelemetryErrors, setMeshcoreTelemetryErrors] = useState<Map<number, string>>(
    new Map(),
  );
  /** LPP channel/type pairs from each sensor's latest telemetry (telemetry push min-deltas). */
  const meshcoreTelemetryChannelsRef = useRef(new Map<number, MeshcoreLppChannelEntry[]>());
  const [meshcoreStatusErrors, setMeshcoreStatusErrors] = useState<Map<number, string>>(new Map());
  const [meshcorePingErrors, setMeshcorePingErrors] = useState<Map<number, string>>(new Map());
  const [meshcoreRepeaterRpcPending, setMeshcoreRepeaterRpcPending] =
    useState<MeshcoreRepeaterRpcPendingMap>(new Map());
  const [meshcoreNeighbors, setMeshcoreNeighbors] = useState<Map<number, MeshCoreNeighborResult>>(
    new Map(),
  );
  const latest_meshcoreNeighborsRef = useRef(meshcoreNeighbors);
  latest_meshcoreNeighborsRef.current = meshcoreNeighbors;
  const [meshcoreNeighborErrors, setMeshcoreNeighborErrors] = useState<Map<number, string>>(
    new Map(),
  );
  const [meshcoreOwnerInfo, setMeshcoreOwnerInfo] = useState<Map<number, MeshcoreOwnerInfoEntry>>(
    new Map(),
  );
  const latest_meshcoreOwnerInfoRef = useRef(meshcoreOwnerInfo);
  latest_meshcoreOwnerInfoRef.current = meshcoreOwnerInfo;
  const meshcoreOwnerInfoRef = useRef<Map<number, MeshcoreOwnerInfoEntry>>(new Map());
  const meshcoreOwnerInfoInFlightRef = useRef<Map<number, Promise<MeshcoreOwnerInfoEntry>>>(
    new Map(),
  );
  /** Setup generation / identity that minted the current owner-info cache (invalid across reconnect). */
  const meshcoreOwnerInfoCacheGenRef = useRef(-1);
  const meshcoreOwnerInfoCacheIdentityRef = useRef<string | null>(null);
  const [meshcoreAnonBasic, setMeshcoreAnonBasic] = useState<Map<number, MeshcoreAnonBasicEntry>>(
    new Map(),
  );
  const latest_meshcoreAnonBasicRef = useRef(meshcoreAnonBasic);
  latest_meshcoreAnonBasicRef.current = meshcoreAnonBasic;
  const meshcoreAnonBasicRef = useRef<Map<number, MeshcoreAnonBasicEntry>>(new Map());
  const meshcoreAnonBasicInFlightRef = useRef<Map<number, Promise<MeshcoreAnonBasicEntry>>>(
    new Map(),
  );
  const meshcoreAnonBasicCacheGenRef = useRef(-1);
  const meshcoreAnonBasicCacheIdentityRef = useRef<string | null>(null);
  const [meshcoreCliHistories, setMeshcoreCliHistories] = useState<Map<number, CliHistoryEntry[]>>(
    new Map(),
  );
  const latest_meshcoreCliHistoriesRef = useRef(meshcoreCliHistories);
  latest_meshcoreCliHistoriesRef.current = meshcoreCliHistories;
  const [meshcoreCliErrors, setMeshcoreCliErrors] = useState<Map<number, string>>(new Map());
  const [manualAddContacts, setManualAddContacts] = useState<boolean>(() => {
    try {
      return localStorage.getItem(MANUAL_CONTACTS_KEY) === 'true';
    } catch (e: unknown) {
      console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);

      return false;
    }
  });
  const [environmentTelemetry, setEnvironmentTelemetry] = useState<EnvironmentTelemetryPoint[]>([]);
  const latest_environmentTelemetryRef = useRef(environmentTelemetry);
  useEffect(
    () =>
      subscribeEnvironmentHistoryCleared(() => {
        setEnvironmentTelemetry([]);
      }),
    [],
  );
  latest_environmentTelemetryRef.current = environmentTelemetry;
  const [mqttStatus, setMqttStatus] = useState<MQTTStatus>('disconnected');
  const [mqttConnectionLoss, setMqttConnectionLoss] = useState(false);
  const [waitingMessagesCount, setWaitingMessagesCount] = useState(0);
  const waitingMessagesCountRef = useRef(0);
  const [waitingMessagesSyncActive, setWaitingMessagesSyncActive] = useState(false);
  const [waitingMessagesSyncProgress, setWaitingMessagesSyncProgress] = useState<{
    processed: number;
    total: number;
  } | null>(null);
  const [waitingMessagesSilentDrainActive, setWaitingMessagesSilentDrainActive] = useState(false);
  const [waitingMessagesDrainDeferred, setWaitingMessagesDrainDeferred] = useState(false);
  /** True while silent or manual waiting-message drain holds the companion RPC lane. */
  const waitingMessagesDrainBusyRef = useRef(false);
  const mqttStatusRef = useRef<MQTTStatus>('disconnected');

  const connRef = useRef<MeshCoreConnection | null>(null);
  /** Connection on which the default flood scope was last successfully read/written. */
  const meshcoreDefaultFloodScopeVerificationRef = useRef<MeshcoreDefaultFloodScopeVerification>({
    conn: null,
  });
  /** True once this connection's DeviceInfo carried a path hash mode byte (v1.14+ frame). */
  const meshcoreDeviceReportedPathHashModeRef = useRef(false);
  const meshcoreConnectTypeRef = useRef<'ble' | 'serial' | 'tcp'>('ble');
  const meshcoreIngressDetachRef = useRef<(() => void) | null>(null);
  const meshcoreIngestDetachRef = useRef<(() => void) | null>(null);
  const meshcoreContactCapacityPushDetachRef = useRef<(() => void) | null>(null);
  const meshcoreIdentityIdRef = useRef<string | null>(null);
  /** Driver identity from connect until initConn binds the store identity. */
  const meshcorePendingDriverIdentityRef = useRef<string | null>(null);
  const meshcoreDriverConnectedRef = useRef(false);
  const [meshcoreIdentityId, setMeshcoreIdentityId] = useState<string | null>(null);
  const bleConnectInProgressRef = useRef(false);
  /** True while reconnect open/attach is in flight (single-flight + deferred Noble flush). */
  const meshcoreReconnectConnectInFlightRef = useRef(false);
  /** Set when Noble drops during an in-flight connect; reconnect runs after connect() settles. */
  const meshcoreDeferredReconnectRef = useRef(false);
  /** Single-owner reconnect scheduler (shared MeshCore/Meshtastic invariant). */
  const meshcoreRfReconnectRef = useRef(
    createRfReconnectController({ logTag: 'useMeshcoreRuntime', protocol: 'meshcore' }),
  );
  /** After one BLE 8-attempt cycle, block auto-reconnect until user/power clears. */
  const meshcoreBleReconnectExhaustedRef = useRef(createBleReconnectExhaustLatch());
  const meshcoreConnectionParamsRef = useRef<{
    rfType: 'ble' | 'serial' | 'tcp';
    httpAddress?: string;
    blePeripheralId?: string;
    serialPortId?: string | null;
    serialPort?: SerialPort | null;
  } | null>(null);
  /** Cleared on successful connect; set when user explicitly disconnects (blocks auto-reconnect). */
  const meshcoreExplicitDisconnectRef = useRef(false);
  /** True after at least one successful configure; blocks reconnect loop on first-connect failures. */
  const meshcoreEverConfiguredRef = useRef(false);
  /**
   * Set when main emits meshcore:tcp-disconnected (or write fail-closed). Cleared on prepareRfConnect
   * for a new TCP open. Lets initConn abort before contacts→UI / getChannels even if the IPC
   * event arrives a tick before setup-generation bump is observed (Fuzzy OpenHop write storms).
   */
  const meshcoreTcpBridgeDeadRef = useRef(false);
  /**
   * TCP/WebSocket: no close reported and no failed write since this open began. Main does not
   * report closes the app makes itself, so `isRadioLinkClosed` checks OpenHop-accepted too. A
   * stalled contacts dump sets `meshcoreTcpBridgeDeadRef` on an open socket, to cut the setup short.
   */
  const meshcoreTcpSocketOpenRef = useRef(false);
  /**
   * The WebSocket companion closed the link. That starts no reconnect, so the session stays
   * configured. State, so that the Observer gets a new `isRadioLinkClosed` and looks at once.
   */
  const [webSocketClosed, setWebSocketClosed] = useState(false);
  const isRadioLinkClosed = useCallback(
    () =>
      webSocketClosed ||
      (meshcoreTcpBridgeDeadRef.current &&
        (isMeshcoreTcpOpenHopDeadAccepted() || !meshcoreTcpSocketOpenRef.current)),
    [webSocketClosed],
  );
  /**
   * TCP: set once getSelfInfo + getContacts have resolved (contact payload held). OpenHop/pyMC often
   * clean-FINs at that moment — after capture we complete configured from the burst and defer
   * reconnect instead of aborting into a never-configured loop (Neal).
   */
  const meshcoreTcpInitBurstCapturedRef = useRef(false);
  /**
   * TCP: true while post-configure getContacts is in flight. Peer FIN during the dump must
   * latch bridge-dead without handleMeshcoreConnectionLost (session already configured).
   */
  const meshcoreTcpContactsDumpInFlightRef = useRef(false);
  /**
   * OpenHop user TX: true while `ensureTcpLiveForUserTx` has started a quiet `connect()`
   * reopen (not handleMeshcoreConnectionLost). Concurrent sends await the same live window.
   */
  const meshcoreOpenHopUserTxReopenInFlightRef = useRef(false);
  /** The newest such reopen. Settles once the flag above is cleared, and never rejects. */
  const meshcoreOpenHopUserTxReopenRef = useRef<Promise<void> | null>(null);
  /**
   * True for the duration of `initConn`. After configure-before-dump, peer FIN once the contacts
   * burst is held must defer reconnect (not bump setup gen) until init finishes.
   * Cleared in finally only when `meshcoreInitConnInFlightSetupGenRef` still matches the
   * owning setupGen (superseded opens must not clear a newer initConn).
   */
  const meshcoreInitConnInFlightRef = useRef(false);
  const meshcoreInitConnInFlightSetupGenRef = useRef<number | null>(null);
  /**
   * Active session configured (Meshtastic `deviceConfiguredRef` parity). Cleared on disconnect /
   * new connect; set when initConn reaches configured so post-configure Noble drops during
   * remaining init work are not deferred behind reconnect/connect in-flight flags.
   */
  const meshcoreDeviceConfiguredRef = useRef(false);
  const meshcoreReconnectAttemptRef = useRef(0);
  const meshcoreReconnectGenerationRef = useRef(0);
  const meshcoreIsReconnectingRef = useRef(false);
  /** Cleanup for post-exhaustion serial port rediscovery poll. */
  const serialRediscoveryStopRef = useRef<(() => void) | null>(null);
  const meshcoreLastDataReceivedRef = useRef<number>(Date.now());
  const meshcoreSerialWatchdogRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const meshcoreSerialLossCleanupRef = useRef<(() => void) | null>(null);
  const handleMeshcoreConnectionLostRef = useRef<() => boolean>(() => false);
  /** User asked the companion to reboot; the next link loss reconnects with a longer first delay. */
  const meshcorePlannedRebootRef = useRef(false);
  /** Forget telemetry push subscriptions on manual disconnect (set once the hook mounts). */
  const meshcoreTelemetryPushClearRef = useRef<() => void>(() => {});
  const attemptMeshcoreReconnectRef = useRef<() => Promise<void>>(async () => {});
  const scheduleMeshcoreReconnectAttemptRef = useRef<() => void>(() => {});
  /** Incremented on `disconnect()` so in-flight `initConn` can abort instead of timing out. */
  const meshcoreSetupGenerationRef = useRef(0);
  /**
   * Changes when a connect that is not an auto-reconnect starts, and again when its preparation
   * is done. The reconnect generation changes only at the end of that preparation, and also when
   * nothing replaced the attempt (link lost, power suspend).
   */
  const meshcoreConnectRequestRef = useRef(0);
  /**
   * Changes when the user or the app picks a radio or disconnects, but not when the same link comes
   * back: by auto-reconnect, or reopened for an OpenHop send.
   */
  const meshcoreRadioSessionRef = useRef(0);
  /** The identity whose link an OpenHop send reopens. There is no live one until that is done. */
  const meshcoreReopeningIdentityRef = useRef<string | null>(null);
  /** The request of the newest such connect. Equal to the one above only while it prepares. */
  const meshcoreWaitingConnectRequestRef = useRef<number | null>(null);
  // Map pubKeyPrefix (6-byte hex) → nodeId for DM routing
  const pubKeyPrefixMapRef = useRef<Map<string, number>>(new Map());
  // Full pubKey → nodeId for sending
  const pubKeyMapRef = useRef<Map<number, Uint8Array>>(new Map());
  // nodeId → outPath bytes (sliced to outPathLen) for tracePath calls
  const outPathMapRef = useRef<Map<number, Uint8Array>>(new Map());
  /** Last-seen companion outPathLen per node (packed hash size survives intermittent getContacts misses). */
  const radioContactPathLenByNodeRef = useRef<Map<number, number>>(new Map());
  const radioContactFlagsByNodeRef = useRef<Map<number, number>>(new Map());
  /** Learned path kept for a node when its contact was re-added; the radio no longer uses it. */
  const droppedOutPathByNodeRef = useRef<Map<number, Uint8Array>>(new Map());
  /** Filled after route-escalation deps useMemo; Room Ping reads this before that declaration. */
  const meshcoreRepeaterRouteEscalationSharedDepsRef = useRef<
    Pick<
      MeshcoreRepeaterRouteEscalationDeps,
      | 'resetContactPath'
      | 'resolveRouteKind'
      | 'resolveCurrentRouteKind'
      | 'escalationScope'
      | 'captureEscalationContext'
      | 'isEscalationContextCurrent'
      | 'routeMode'
      | 'ensureZeroHopRoute'
    >
  >({
    resetContactPath: () => Promise.resolve(false),
    resolveRouteKind: () => 'unknown',
    escalationScope: () => null,
    captureEscalationContext: () => ({ identity: null, connection: null }),
    isEscalationContextCurrent: () => false,
  });
  const pathHashModeRef = useRef(state.pathHashMode);
  // nodeId → nickname (from JSON import or DB)
  const nicknameMapRef = useRef<Map<number, string>>(new Map());
  /** Skip mount DB hydration commit when live ingest/import ran before async reload finishes. */
  const skipMountDbHydrationCommitRef = useRef(false);
  /** SQLite hydration snapshot set synchronously before `setNodes` so initConn can merge hops before the store catches up. */
  const meshcoreLastPersistedNodesRef = useRef<Map<number, MeshNode>>(new Map());
  /**
   * True once this runtime applied a node map (initConn cache or radio contacts). The mount DB
   * load is per-instance, so it cannot use store emptiness — App hydration fills the same bucket.
   */
  const meshcoreNodesAppliedRef = useRef(false);
  /**
   * Store bucket for this tab: live, pending or reopening identity, else the active mesh
   * profile's. Home's offline slot would take another profile's deletes and contacts.
   */
  const resolveMeshcoreStoreIdentityId = useCallback((): string | null => {
    return (
      meshcoreIdentityIdRef.current ??
      meshcorePendingDriverIdentityRef.current ??
      meshcoreReopeningIdentityRef.current ??
      getActiveMeshProfileHistoryIdentityId('meshcore')
    );
  }, []);
  /**
   * Canonical node map for this identity. `nodeStore` sees both ingress paths
   * (Protocol → PacketRouter and this runtime), so send/RPC/dedup read it directly.
   */
  const readMeshcoreNodes = useCallback(
    (): Map<number, MeshNode> => getIdentityNodeMap(resolveMeshcoreStoreIdentityId()),
    [resolveMeshcoreStoreIdentityId],
  );
  const readMeshcoreMessages = useCallback(
    (): ChatMessage[] => getIdentityChatMessages(resolveMeshcoreStoreIdentityId()),
    [resolveMeshcoreStoreIdentityId],
  );
  /** Mount DB load — initConn awaits this so an immediate connect does not skip persisted hop counts. */
  /** Same baseline as initConn: avoid an empty store map during contact rebuilds (debounced 129 / refresh). */
  const meshcorePreviousNodesBaselineForBuild = useCallback(() => {
    const fromStore = readMeshcoreNodes();
    return fromStore.size > 0 ? fromStore : meshcoreLastPersistedNodesRef.current;
  }, [readMeshcoreNodes]);
  const mqttPlaceholderSavedRef = useRef<Set<number>>(new Set());
  const rawPacketsRef = useRef<RxPacketEntry[]>([]);
  // Stable ref to own node ID so event listeners don't form stale closures
  const myNodeNumRef = useRef<number>(0);
  // Pending ACK tracking: CRC key (raw and/or u32) → shared entry for one in-flight DM
  const pendingAcksRef = useRef<Map<number, PendingDmAckEntry>>(new Map());
  const selfInfoRef = useRef<MeshCoreSelfInfo | null>(null);
  /** Post-connect GPS refresh; assigned to {@link refreshOurPositionNoop} below (initConn runs earlier in the hook). */
  const refreshOurPositionMeshCoreRef = useRef<() => Promise<OurPosition | null>>(() =>
    Promise.resolve(null),
  );
  /** Drop superseded host/IP lookups so they cannot overwrite newer radio GPS. */
  const refreshOurPositionGenerationRef = useRef(0);
  /**
   * Post-connect companion self telemetry (4-byte CMD_SEND_TELEMETRY_REQ → LPP GPS/altitude).
   * Assigned to {@link requestSelfTelemetry} below (initConn runs earlier in the hook).
   */
  const requestSelfTelemetryMeshCoreRef = useRef<(opts?: { timeoutMs?: number }) => Promise<void>>(
    async () => {},
  );
  /** Rate-limit debug logs when optional packet-logger IPC publish fails. */
  const lastPacketLogPublishFailureLogAtRef = useRef(0);
  const meshcoreHookMountedRef = useRef(true);
  const repeaterCommandServiceRef = useRef<RepeaterCommandService | null>(null);
  const repeaterCliQueueRef = useRef(createMeshcoreRepeaterCliQueue());
  /** Monotonic id so CLI exchanges never share an in-flight coalesce slot. */
  const repeaterCliCoalesceSeqRef = useRef(0);
  const repeaterRemoteRpcRef = useRef(createRepeaterRemoteRpcQueue());
  const lastMeshcoreRoomSyncTxAtRef = useRef(0);
  const roomSyncSchedulerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const roomAutoLoginRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const roomSyncSchedulerInFlightRef = useRef(false);
  /** NodeIds that already logged a scheduler no-route warn this session (subsequent → debug). */
  const roomSyncSchedulerWarnedNodesRef = useRef(new Set<number>());
  const meshcoreRoomReconnectSyncRef = useRef<() => void>(() => {});
  const triggerRoomAutoLoginRef = useRef<() => void>(() => {});
  /** True after the post-connect channel dump finishes; gates early room auto-login triggers. */
  const initChannelsReadyRef = useRef(false);
  /** Debounced contacts refresh after path updates (event 129). */
  const meshcoreContactsRefreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** NodeIds that fired event 129 since last debounced contacts refresh (for path history recording). */
  const meshcorePathUpdatePendingRef = useRef<Set<number>>(new Set());
  /** Session-scoped: nodeIds that received PathUpdated (129) this connection (Ping/trace gating). */
  const meshcoreSessionPathUpdatedNodeIdsRef = useRef<Set<number>>(new Set());
  /** Bumps when {@link meshcoreSessionPathUpdatedNodeIdsRef} gains a node so UI re-evaluates Ping enablement. */
  const [meshcorePingRouteReadyEpoch, setMeshcorePingRouteReadyEpoch] = useState(0);
  /** Periodic poll for waiting messages when event 131 may have been missed. */
  const meshcoreWaitingMessagesPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** Stable ref to the current connection's processWaitingMessages fn (set by setupEventListeners). */
  const processWaitingMessagesRef = useRef<
    ((options?: ProcessWaitingMessagesOptions) => Promise<ProcessWaitingMessagesResult>) | null
  >(null);
  /**
   * OpenHop / dead-bridge TX helper — assigned after `runMeshcoreUserTxWithLiveTcp` is defined.
   * initConn schedules a drain-only reopen through this when TCP burst leaves a dead bridge.
   */
  const runMeshcoreUserTxWithLiveTcpRef = useRef<
    (<T>(op: () => Promise<T>, opts?: MeshcoreUserTxOptions) => Promise<T>) | null
  >(null);
  /** Previous txAirSecs value for calculating channel utilization delta. */
  const prevTxAirSecsRef = useRef<number | null>(null);
  /** Previous timestamp for calculating channel utilization delta. */
  const prevStatsTimestampRef = useRef<number | null>(null);
  /** Last local radio-health sample write per identity+radio (persist at most once a minute). */
  const lastRadioHealthPersistRef = useRef<Map<string, number>>(new Map());
  /** Periodic poll for local radio stats ({@link MESHCORE_STATS_POLL_MS}). */
  const meshcoreStatsPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /**
   * Connection that currently owns the in-flight stats poll. Concurrent getStats* on the same
   * conn share one Stats event and hang; a newer conn supersedes so reconnect is not blocked by
   * a retired promise, and late finally from the retired fetch cannot clear the new owner.
   */
  const meshcoreStatsInFlightConnRef = useRef<MeshCoreConnection | null>(null);
  const requestRepeaterStatusRef = useRef<((nodeId: number) => Promise<unknown>) | null>(null);
  const postRebootStatusSchedulerRef = useRef<RepeaterPostRebootStatusScheduler | null>(null);
  postRebootStatusSchedulerRef.current ??= createRepeaterPostRebootStatusScheduler(
    (nodeId) => requestRepeaterStatusRef.current?.(nodeId) ?? Promise.resolve(),
  );
  /** Clears pending no-route expiry timers when a new ping starts (legacy; errors persist until next ping). */
  const meshcorePingNoRouteExpiryTimersRef = useRef<Map<number, number>>(new Map());

  const clearMeshcorePingNoRouteExpiryTimer = useCallback((nodeId: number) => {
    const t = meshcorePingNoRouteExpiryTimersRef.current.get(nodeId);
    if (t != null) {
      clearTimeout(t);
      meshcorePingNoRouteExpiryTimersRef.current.delete(nodeId);
    }
  }, []);

  const resolveMeshcoreConn = useCallback((): MeshCoreConnection | null => {
    return resolveMeshcoreActiveConnection({
      connRef,
      meshcoreDriverConnectedRef,
      meshcoreIdentityIdRef,
      meshcorePendingDriverIdentityRef,
    });
  }, []);

  /** Fetch and update local radio stats (core, radio, packet). Called by requestRefresh and on connect. */
  const fetchAndUpdateLocalStats = useCallback(async () => {
    // OpenHop accepted dead bridge — companion RPCs only reopen on user TX.
    if (isMeshcoreTcpOpenHopDeadAccepted()) return;
    const conn = connRef.current;
    if (!conn) return;
    // OpenHop: peer FIN left a dead bridge — stats RPCs only spam tcp-write errors.
    if (meshcoreTcpBridgeDeadRef.current) {
      return;
    }
    // meshcore.js getStats uses once(Stats)+type filter; overlapping polls / Promise.all drop waiters.
    // Same connection: skip. Different/retired owner: supersede so reconnect can poll.
    if (meshcoreStatsInFlightConnRef.current === conn) return;
    meshcoreStatsInFlightConnRef.current = conn;
    const applyMeshcoreSelfLocalStats = (args: {
      myNodeId: number;
      batteryMilliVolts: number;
      lastSnr: number;
      lastRssi: number;
      channelUtilization: number | undefined;
      airUtilTx: number | undefined;
      localStats: MeshCoreLocalStats;
      now: number;
    }): void => {
      const { myNodeId, batteryMilliVolts, lastSnr, lastRssi, localStats, now } = args;
      setNodes((prev) => {
        const updated = new Map(prev);
        const node = prev.get(myNodeId);
        const fallbackName =
          selfInfoRef.current?.name?.trim() || `Node-${myNodeId.toString(16).toUpperCase()}`;
        updated.set(myNodeId, {
          ...(node ?? {
            node_id: myNodeId,
            long_name: fallbackName,
            short_name: '',
            hw_model: 'Unknown',
            battery: meshcoreMilliVoltsToApproximateBatteryPercent(batteryMilliVolts) ?? 0,
            snr: lastSnr,
            rssi: lastRssi,
            last_heard: Math.floor(now / 1000),
            latitude: null,
            longitude: null,
            hops_away: 0,
          }),
          voltage: batteryMilliVolts / 1000,
          channel_utilization: args.channelUtilization ?? node?.channel_utilization,
          air_util_tx: args.airUtilTx ?? node?.air_util_tx,
          meshcore_local_stats: localStats,
        });
        return updated;
      });
    };
    try {
      let coreStats: Awaited<ReturnType<MeshCoreConnection['getStatsCore']>>;
      try {
        coreStats = await withMeshcoreStatsTimeout(
          conn.getStatsCore(MESHCORE_STATS_RPC_TIMEOUT_MS),
          'core',
        );
      } catch (e: unknown) {
        // Radio silent: surface to the caller's warn (mcL1190 periodic, mcL1191 initial).
        if (isMeshcoreStatsTimeoutError(e)) throw e;
        console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);

        return;
      }
      // Retired after reconnect — do not write into the active session.
      if (connRef.current !== conn) return;

      const core = coreStats.data;
      // STATS CORE queue_len = PacketManager outbound total (MeshCore stats_binary_frames.md).
      // Do not merge conn.getStatus(self): companion CMD_SEND_STATUS_REQ resolves the pubkey via
      // lookupContactByPubKey; self is often not a contact row, so the request fails with NOT_FOUND.
      const queueLenCapped = Math.min(
        queueLenFromMeshCoreCoreStatsRaw(coreStats.raw, core.queueLen),
        256,
      );
      if (queueLenCapped >= 250) {
        const raw = coreStats.raw;
        const rawHex =
          raw != null && raw.length > 0
            ? Array.from(raw)
                .map((b) => b.toString(16).padStart(2, '0'))
                .join('')
            : 'none';
        console.debug(
          `[useMeshcoreRuntime] high queue depth=${queueLenCapped} meshcoreJsParsed=${core.queueLen} rawLen=${raw?.length ?? 0} rawHex=${rawHex}`,
        );
      }
      setQueueStatus({ free: 256 - queueLenCapped, maxlen: 256, res: 0 });
      const now = Date.now();
      setSelfInfo((prev) => (prev ? { ...prev, batteryMilliVolts: core.batteryMilliVolts } : prev));

      if (core.batteryMilliVolts > 0) {
        const batteryLevel = meshcoreMilliVoltsToApproximateBatteryPercent(core.batteryMilliVolts);
        const voltage = core.batteryMilliVolts / 1000;
        setTelemetry((prev) =>
          [...prev, { timestamp: now, voltage, batteryLevel }].slice(-MAX_TELEMETRY_POINTS),
        );
      }

      let radioStats: Awaited<ReturnType<MeshCoreConnection['getStatsRadio']>>;
      let packetStats: Awaited<ReturnType<MeshCoreConnection['getStatsPackets']>>;
      // Sequential: meshcore.js once(Stats) + type filter drops a parallel waiter on the first reply.
      try {
        radioStats = await withMeshcoreStatsTimeout(
          conn.getStatsRadio(MESHCORE_STATS_RPC_TIMEOUT_MS),
          'radio',
        );
      } catch (e: unknown) {
        if (isMeshcoreStatsTimeoutError(e)) throw e;
        console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);

        return;
      }
      if (connRef.current !== conn) return;

      try {
        packetStats = await withMeshcoreStatsTimeout(
          conn.getStatsPackets(MESHCORE_STATS_RPC_TIMEOUT_MS),
          'packets',
        );
      } catch (e: unknown) {
        if (isMeshcoreStatsTimeoutError(e)) throw e;
        console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);

        return;
      }
      if (connRef.current !== conn) return;

      const radio = radioStats.data;
      const packet = packetStats.data;

      const { airUtilTx, channelUtilization } = computeMeshcoreAirUtil({
        txAirSecs: radio.txAirSecs,
        prevTxAirSecs: prevTxAirSecsRef.current,
        prevTimestamp: prevStatsTimestampRef.current,
        now,
      });

      prevTxAirSecsRef.current = radio.txAirSecs;
      prevStatsTimestampRef.current = now;

      const localStats = buildMeshcoreLocalStats({
        batteryMilliVolts: core.batteryMilliVolts,
        uptimeSecs: core.uptimeSecs,
        queueLen: queueLenCapped,
        noiseFloor: radio.noiseFloor,
        lastRssi: radio.lastRssi,
        lastSnr: radio.lastSnr,
        txAirSecs: radio.txAirSecs,
        rxAirSecs: radio.rxAirSecs,
        recv: packet.recv,
        sent: packet.sent,
        nSentFlood: packet.nSentFlood,
        nSentDirect: packet.nSentDirect,
        nRecvFlood: packet.nRecvFlood,
        nRecvDirect: packet.nRecvDirect,
        nRecvErrors: packet.nRecvErrors ?? undefined,
        channelUtilization,
        airUtilTx,
        fetchedAt: now,
      });

      const myNodeId = myNodeNumRef.current || state.myNodeNum;
      const healthIdentityId = meshcoreIdentityIdRef.current;
      const healthThrottleKey =
        myNodeId > 0 && healthIdentityId != null && healthIdentityId.length > 0
          ? `${healthIdentityId}:${myNodeId}`
          : '';
      const lastHealthPersist =
        healthThrottleKey.length > 0
          ? (lastRadioHealthPersistRef.current.get(healthThrottleKey) ?? 0)
          : 0;
      if (
        myNodeId > 0 &&
        healthIdentityId != null &&
        healthIdentityId.length > 0 &&
        healthThrottleKey.length > 0 &&
        now - lastHealthPersist >= RADIO_HEALTH_SAMPLE_INTERVAL_MS
      ) {
        const persistedAt = lastRadioHealthPersistRef.current;
        if (persistedAt.size > 128) persistedAt.clear();
        persistedAt.set(healthThrottleKey, now);
        void window.electronAPI.db
          .saveRadioHealthSample({
            protocol: 'meshcore',
            identityId: healthIdentityId,
            radioId: myNodeId,
            recordedAt: now,
            rxAirSecs: radio.rxAirSecs,
            txAirSecs: radio.txAirSecs,
            recvPackets: packet.recv,
            recvErrors: packet.nRecvErrors ?? null,
            noiseFloorDbm: radio.noiseFloor,
          })
          .catch((e: unknown) => {
            console.debug(
              '[useMeshcoreRuntime] save radio health sample failed ' + errLikeToLogString(e),
            );
          });
      }
      if (myNodeId > 0) {
        applyMeshcoreSelfLocalStats({
          myNodeId,
          batteryMilliVolts: core.batteryMilliVolts,
          lastSnr: radio.lastSnr,
          lastRssi: radio.lastRssi,
          channelUtilization,
          airUtilTx,
          localStats,
          now,
        });
      }
      meshcoreLastDataReceivedRef.current = Date.now();
    } finally {
      if (meshcoreStatsInFlightConnRef.current === conn) {
        meshcoreStatsInFlightConnRef.current = null;
      }
    }
  }, [state.myNodeNum]);

  const buildNodesFromContactsRef = useRef<
    | ((
        contacts: MeshCoreContactRaw[],
        profileId: MeshProfileId | null,
        opts?: {
          self?: MeshCoreSelfInfo | null;
          myNodeId?: number;
          previousNodes?: Map<number, MeshNode>;
        },
      ) => Promise<Map<number, MeshNode>>)
    | null
  >(null);

  const addCliHistoryEntry = useCallback((nodeId: number, entry: CliHistoryEntry) => {
    setMeshcoreCliHistories((prev) => {
      const next = new Map(prev);
      const existing = next.get(nodeId) ?? [];
      const updated = [...existing, entry];
      if (updated.length > 100) {
        next.set(nodeId, updated.slice(-100));
      } else {
        next.set(nodeId, updated);
      }
      return next;
    });
  }, []);

  const clearCliHistory = useCallback((nodeId: number) => {
    setMeshcoreCliHistories((prev) => {
      const next = new Map(prev);
      next.delete(nodeId);
      return next;
    });
  }, []);

  useEffect(() => {
    meshcoreHookMountedRef.current = true;
    // Pre-arm before Meshtastic configure can dump NodeDB for the companion's old !node id.
    prearmMeshcoreBleMacSuppressionFromStorage(resolveLastBlePeripheralId('meshcore') ?? null);
    const pingNoRouteTimers = meshcorePingNoRouteExpiryTimersRef.current;
    return () => {
      meshcoreHookMountedRef.current = false;
      if (meshcoreWaitingMessagesPollRef.current) {
        clearInterval(meshcoreWaitingMessagesPollRef.current);
        meshcoreWaitingMessagesPollRef.current = null;
      }
      if (meshcoreStatsPollRef.current) {
        clearInterval(meshcoreStatsPollRef.current);
        meshcoreStatsPollRef.current = null;
      }
      pingNoRouteTimers.forEach((timerId) => {
        clearTimeout(timerId);
      });
      pingNoRouteTimers.clear();
    };
  }, []);

  useEffect(() => {
    selfInfoRef.current = selfInfo;
  }, [selfInfo]);

  useEffect(() => {
    setMeshcoreHeardRepeatChannelSecrets(latest_channelsRef.current);
  }, [channels]);

  useEffect(() => clearMeshcoreHeardRepeatChannelSecrets, []);

  useEffect(() => {
    setMeshcoreDiagnosticsNodes(latest_nodesRef.current, myNodeNumRef.current);
  }, [nodes, state.myNodeNum]);

  // Push runtime node map into identity-scoped Zustand after commit (mirrors Meshtastic #375 path).
  useEffect(() => {
    const storeId =
      meshcoreIdentityIdRef.current ?? meshcorePendingDriverIdentityRef.current ?? null;
    if (!storeId) return;
    syncNodesMapToIdentityStore(storeId, latest_nodesRef.current, { monotonicLastHeard: true });
  }, [nodes, meshcoreIdentityId]);

  useEffect(() => {
    meshcoreTraceResultsRef.current = latest_meshcoreTraceResultsRef.current;
  }, [meshcoreTraceResults]);

  useEffect(() => {
    meshcoreOwnerInfoRef.current = latest_meshcoreOwnerInfoRef.current;
  }, [meshcoreOwnerInfo]);

  useEffect(() => {
    meshcoreAnonBasicRef.current = latest_meshcoreAnonBasicRef.current;
  }, [meshcoreAnonBasic]);

  useEffect(() => {
    meshcoreRadioContactsLoadedRef.current = meshcoreRadioContactsLoaded;
  }, [meshcoreRadioContactsLoaded]);

  useEffect(() => {
    waitingMessagesCountRef.current = waitingMessagesCount;
  }, [waitingMessagesCount]);

  useEffect(() => {
    setMeshcoreRuntimeMemorySnapshot({
      contacts: latest_meshcoreContactsForTelemetryRef.current.length,
      waitingMessages: waitingMessagesCount,
      pubKeyHexEntries: latest_meshcorePubKeyHexByNodeIdRef.current.size,
    });
  }, [meshcoreContactsForTelemetry, waitingMessagesCount, meshcorePubKeyHexByNodeId]);

  useEffect(
    () => () => {
      setMeshcoreRuntimeMemorySnapshot({ contacts: 0, waitingMessages: 0, pubKeyHexEntries: 0 });
    },
    [],
  );

  useEffect(() => {
    waitingMessagesDrainBusyRef.current =
      waitingMessagesSyncActive || waitingMessagesSilentDrainActive;
  }, [waitingMessagesSyncActive, waitingMessagesSilentDrainActive]);

  useEffect(() => {
    rawPacketsRef.current = latest_rawPacketsRef.current;
  }, [rawPackets]);

  useEffect(() => {
    myNodeNumRef.current = state.myNodeNum;
  }, [state.myNodeNum]);

  useEffect(() => {
    const prev = pathHashModeRef.current;
    pathHashModeRef.current = state.pathHashMode;
    // Radio 0xFF does not encode path-hash width; stale history at the old width must not
    // seed TRACE after the companion mode changes.
    if (
      isMeshcorePathHashMode(prev) &&
      isMeshcorePathHashMode(state.pathHashMode) &&
      prev !== state.pathHashMode
    ) {
      usePathHistoryStore.getState().clearAll();
      outPathMapRef.current.clear();
      radioContactPathLenByNodeRef.current.clear();
    }
  }, [state.pathHashMode]);

  // Start stats polling when configured (after contacts dump — not during initConn).
  useEffect(() => {
    if (state.status === 'configured') {
      if (meshcoreStatsPollRef.current) clearInterval(meshcoreStatsPollRef.current);
      meshcoreStatsPollRef.current = setInterval(() => {
        if (!meshcoreHookMountedRef.current) return;
        if (meshcoreInitConnInFlightRef.current) return;
        if (isMeshcoreTcpOpenHopDeadAccepted()) return;
        void fetchAndUpdateLocalStats().catch((e: unknown) => {
          console.warn(
            'mcL1190 [useMeshcoreRuntime] periodic stats poll failed ' + errLikeToLogString(e),
          );
        });
      }, MESHCORE_STATS_POLL_MS);

      // Initial stats fetch on connect — skip while initConn still owns the radio (configure-
      // before-dump can already show configured; interval will pick up once init finishes).
      if (!meshcoreInitConnInFlightRef.current) {
        void fetchAndUpdateLocalStats().catch((e: unknown) => {
          console.warn(
            'mcL1191 [useMeshcoreRuntime] initial stats fetch failed ' + errLikeToLogString(e),
          );
        });
      }
    }
    return () => {
      if (meshcoreStatsPollRef.current) {
        clearInterval(meshcoreStatsPollRef.current);
        meshcoreStatsPollRef.current = null;
      }
    };
  }, [state.status, state.myNodeNum, fetchAndUpdateLocalStats]);

  // Idle-link probe (BLE/TCP): a configured link with no inbound bytes for a while gets one
  // getSelfInfo round trip. Serial has its own watchdog. Skipped whenever Room login/sync, a
  // repeater RPC/CLI, the contacts dump, stats, or a reconnect already owns the radio.
  useEffect(() => {
    if (state.status !== 'configured') return;
    const transport = meshcoreConnectTypeRef.current;
    if (transport !== 'ble' && transport !== 'tcp') return;
    const probe = createIdleLinkProbe({
      idleMs: MESHCORE_IDLE_LINK_PROBE_AFTER_MS,
      checkMs: MESHCORE_LINK_WATCHDOG_CHECK_MS,
      probeTimeoutMs: MESHCORE_IDLE_LINK_PROBE_TIMEOUT_MS,
      getLastDataAt: () => {
        const driverId = meshcorePendingDriverIdentityRef.current ?? meshcoreIdentityIdRef.current;
        return driverId ? connectionDriver.getLastDataAtForIdentity(driverId) : null;
      },
      isBusy: () =>
        !meshcoreHookMountedRef.current ||
        meshcoreInitConnInFlightRef.current ||
        meshcoreTcpContactsDumpInFlightRef.current ||
        meshcoreOpenHopUserTxReopenInFlightRef.current ||
        meshcoreIsReconnectingRef.current ||
        roomSyncSchedulerInFlightRef.current ||
        repeaterRemoteRpcRef.current.pendingCount() > 0 ||
        meshcoreStatsInFlightConnRef.current != null ||
        meshcoreTcpBridgeDeadRef.current ||
        isMeshcoreTcpOpenHopDeadAccepted(),
      probe: () => {
        const conn = connRef.current;
        if (!conn) return Promise.reject(new Error('no MeshCore connection'));
        return conn.getSelfInfo(MESHCORE_IDLE_LINK_PROBE_TIMEOUT_MS);
      },
      onDead: (silentMs) => {
        console.warn(
          `mcL1576 [useMeshcoreRuntime] idle ${transport} link unresponsive after ${silentMs}ms — reconnecting`,
        );
        handleMeshcoreConnectionLostRef.current();
      },
    });
    probe.start();
    return () => {
      probe.stop();
    };
  }, [state.status]);

  useEffect(() => {
    if (state.status !== 'configured') return;
    void window.electronAPI.appSettings
      .getAll()
      .then((all) => {
        const partial: Record<string, string> = {};
        for (const [key, value] of Object.entries(all)) {
          if (typeof value !== 'string' || value.trim() === '') continue;
          if (
            key.startsWith(MESHCORE_ROOM_CREDENTIAL_SETTING_PREFIX) ||
            key.startsWith(MESHCORE_ROOM_SYNC_SETTING_PREFIX)
          ) {
            partial[key] = value;
          }
        }
        if (Object.keys(partial).length === 0) return;
        mergeAppSettingsPartial(partial, 'useMeshcoreRuntime hydrate room settings');
        // Wait for the channel dump — login RPCs must not contend with getChannels.
        if (initChannelsReadyRef.current) {
          triggerRoomAutoLoginRef.current();
        }
      })
      .catch((e: unknown) => {
        console.warn(
          'mcL1192 [useMeshcoreRuntime] hydrate room settings failed ' + errLikeToLogString(e),
        );
      });
  }, [state.status]);

  useEffect(() => {
    mqttStatusRef.current = mqttStatus;
  }, [mqttStatus]);

  useEffect(() => {
    return window.electronAPI.mqtt.onStatus(({ status: s, protocol, connectionId, role }) => {
      if (protocol !== 'meshcore') return;
      const id = connectionId ?? MESHCORE_MQTT_CHAT_CONNECTION_ID;
      useMeshcoreMqttFeedStatusStore.getState().setStatus(id, s);
      const statuses = useMeshcoreMqttFeedStatusStore.getState().statuses;
      mirrorMqttStatusForProtocol('meshcore', aggregateMeshcoreMqttStatus(statuses));
      // Chat send/connection-loss state follows the single bidirectional broker only.
      if (role !== 'chat' && id !== MESHCORE_MQTT_CHAT_CONNECTION_ID) return;
      const prev = mqttStatusRef.current;
      const st = s;
      mqttStatusRef.current = st;
      setMqttStatus(st);
      if (st === 'connected') {
        setMqttConnectionLoss(false);
      } else if (consumeMqttUserDisconnect()) {
        setMqttConnectionLoss(false);
      } else if (prev === 'connected') {
        setMqttConnectionLoss(true);
      }
    });
  }, []);

  const maybeAutoLaunchMeshcoreMqttAfterIdentity = useCallback(() => {
    void (async () => {
      // Startup may have opened the chat session before RF identity/JWT was ready — replace only
      // that stale session; enabled analyzer feeds keep running.
      if (mqttStatusRef.current === 'connecting') {
        await window.electronAPI.mqtt
          .disconnect('meshcore', MESHCORE_MQTT_CHAT_CONNECTION_ID)
          .catch((e: unknown) => {
            console.debug(
              '[useMeshcoreRuntime] MQTT stale connecting chat disconnect ' + errLikeToLogString(e),
            );
          });
        mqttStatusRef.current = 'disconnected';
        setMqttStatus('disconnected');
      }
      // Handles chat auto-launch and enabled feeds independently.
      await tryAutoLaunchMqtt('meshcore');
    })().catch((e: unknown) => {
      console.warn(
        'mcL1193 [useMeshcoreRuntime] MQTT auto-launch after identity persist failed ' +
          errLikeToLogString(e),
      );
    });
  }, []);

  /** Reload MeshCore contacts + hop counts from SQLite (mount, and after disconnect). */
  const reloadMeshcoreNodesFromDb = useCallback(
    async (opts?: { hydrateMessages?: boolean; beforeCommit?: () => boolean }) => {
      // The mount load runs before App's post-prune hydrate; without this wait it reads rows the
      // startup prune is about to delete, and the later upsert hydrate never removes them.
      await afterStartupDbPrune();
      const profileIdentityId = getActiveMeshProfileHistoryIdentityId('meshcore');
      const hydrateId =
        resolveMeshcoreStoreIdentityId() ?? meshcoreDbIdentityId(meshcoreIdentityIdRef.current);
      // App skips its own claim+hydrate when this mount snapshot lands, so attribute legacy rows first.
      const legacyClaimed = opts?.hydrateMessages
        ? await claimLegacyMtMcIdentity('meshcore', hydrateId)
        : true;
      const snap = await loadMeshcoreIdentityHydrationSnapshot(hydrateId);
      // These rows belong to a mesh profile that was left during the load.
      if (getActiveMeshProfileHistoryIdentityId('meshcore') !== profileIdentityId) return;
      if (opts?.beforeCommit && !opts.beforeCommit()) return;

      const dbContacts = snap.contacts;
      const meshcoreRows = snap.messages;
      const mappedPreview = mapMeshcoreDbRowsToChatMessages(meshcoreRows);
      const initial = buildMeshcoreNodeMapFromDb(
        dbContacts,
        snap.savedNodes,
        mappedPreview,
        myNodeNumRef.current,
      );
      const dbPubKeyHexByNodeId = populateMeshcorePubKeyMapsFromRows(
        dbContacts,
        nicknameMapRef.current,
        pubKeyMapRef.current,
        pubKeyPrefixMapRef.current,
      );
      addMeshcoreSelfHexFromSelfInfo(dbPubKeyHexByNodeId, selfInfoRef.current);
      setMeshcorePubKeyHexByNodeId(dbPubKeyHexByNodeId);
      const mapped = repairMeshcoreHydrationMessages(mappedPreview, initial, myNodeNumRef.current);
      void persistMeshcoreMessageSenderRepairs(meshcoreRows, mapped);
      const mergedInitial = filterOutMeshcoreLocallyDeletedContacts(
        mergeStubNodesFromMeshcoreMessages(initial, mapped),
      );
      if (opts?.beforeCommit && !opts.beforeCommit()) return;

      meshcoreLastPersistedNodesRef.current = new Map(mergedInitial);

      setNodes(mergedInitial);
      if (mergedInitial.size > 0) meshcoreNodesAppliedRef.current = true;
      const storeId = resolveMeshcoreStoreIdentityId();
      if (storeId) {
        syncNodesMapToIdentityStore(storeId, mergedInitial, { monotonicLastHeard: true });
      }
      if (opts?.hydrateMessages && mapped.length > 0) {
        setMessages((prev) => mergeMeshcoreDbHydrationWithLive(prev, mapped));
        // Send/reply/dedup read `messageStore`, so mount hydration has to land there too.
        if (storeId) {
          upsertMessageRecordsForIdentity(
            storeId,
            meshcoreHydratedMessageRecords(mapped, meshcoreRows),
          );
        }
      }
      if (opts?.hydrateMessages && storeId && legacyClaimed) {
        // App post-prune MeshCore refresh skips only for this identity bucket. A failed legacy
        // claim leaves it unmarked so App retries the claim and hydrates.
        markMeshcoreColdStoreHydrated(storeId);
      }
    },
    [resolveMeshcoreStoreIdentityId],
  );

  useEffect(() => {
    const initialId =
      resolveMeshcoreStoreIdentityId() ?? meshcoreDbIdentityId(meshcoreIdentityIdRef.current);
    const mountReload = Promise.resolve().then(() =>
      reloadMeshcoreNodesFromDb({
        hydrateMessages: true,
        beforeCommit: () =>
          !skipMountDbHydrationCommitRef.current && !meshcoreNodesAppliedRef.current,
      }),
    );
    void trackMeshcoreColdStoreHydration(initialId, mountReload).catch((e: unknown) => {
      console.warn(
        'mcL1194 [useMeshcoreRuntime] initial db reload failed ' + errLikeToLogString(e),
      );
    });
  }, [reloadMeshcoreNodesFromDb, resolveMeshcoreStoreIdentityId]);

  // Mirror self radio battery into the home MeshNode (node list + node detail); refreshContacts rebuilds from selfInfo
  useEffect(() => {
    const myId = state.myNodeNum;
    const mV = selfInfo?.batteryMilliVolts;
    if (myId <= 0 || mV == null || !Number.isFinite(mV)) return;
    const voltage = mV / 1000;
    const battery = meshcoreMilliVoltsToApproximateBatteryPercent(mV) ?? 0;
    queueMicrotask(() => {
      setNodes((prev) => {
        const existing = prev.get(myId);
        if (!existing) return prev;
        if (existing.voltage === voltage && existing.battery === battery) return prev;
        const next = new Map(prev);
        next.set(myId, { ...existing, voltage, battery });
        return next;
      });
    });
  }, [state.myNodeNum, selfInfo?.batteryMilliVolts]);

  // Connection panel: meshcore.js exposes only millivolts—no charging bit (unlike Meshtastic batteryLevel > 100).
  // We set batteryCharging from transport: USB serial usually means VBUS. BLE/TCP cannot detect wall charging.
  useEffect(() => {
    const mV = selfInfo?.batteryMilliVolts;
    if (mV == null || !Number.isFinite(mV)) {
      queueMicrotask(() => {
        setState((prev) => {
          if (prev.batteryPercent === undefined && prev.batteryCharging === undefined) return prev;
          return { ...prev, batteryPercent: undefined, batteryCharging: undefined };
        });
      });
      return;
    }
    const pct = meshcoreMilliVoltsToApproximateBatteryPercent(mV);
    const charging = meshcoreConnectionImpliesUsbPower(state.connectionType);
    queueMicrotask(() => {
      setState((prev) => {
        if (prev.batteryPercent === pct && prev.batteryCharging === charging) return prev;
        return { ...prev, batteryPercent: pct, batteryCharging: charging };
      });
    });
  }, [selfInfo?.batteryMilliVolts, state.connectionType]);

  const addMessage = useCallback(
    (
      msg: ChatMessage,
    ): {
      canonicalId: string | undefined;
      inserted: boolean;
      message: ChatMessage;
    } => {
      const storeId = resolveMeshcoreStoreIdentityId();
      let result: {
        inserted: boolean;
        storeUpdated: boolean;
        message: ChatMessage;
        canonicalId: string;
      };
      if (storeId) {
        result = upsertMeshcoreMessageWithDedup(storeId, msg);
      } else {
        let inserted = false;
        flushSync(() => {
          setMessages((prev) => {
            const incomingKey = meshcoreMessageDedupeKey(msg);
            if (prev.some((m) => meshcoreMessageDedupeKey(m) === incomingKey)) {
              return prev;
            }
            const crossTransportDup = findMeshcoreCrossTransportDuplicate(prev, msg);
            if (crossTransportDup) {
              const { messages: next, matched } = upgradeMeshcoreCrossTransportMessage(prev, msg);
              if (matched) return next;
              return prev;
            }
            inserted = true;
            return trimMeshcoreChatMessages([...prev, msg]);
          });
        });
        result = {
          inserted,
          storeUpdated: inserted,
          message: msg,
          canonicalId: meshcoreMessageStoreId(msg),
        };
      }

      const incomingKey = meshcoreMessageDedupeKey(result.message);
      if (storeId) {
        flushSync(() => {
          setMessages((prev) => {
            const exactDup = prev.some((m) => meshcoreMessageDedupeKey(m) === incomingKey);
            if (exactDup) {
              if (!result.inserted) {
                return prev.map((m) =>
                  meshcoreMessageDedupeKey(m) === incomingKey
                    ? { ...m, receivedVia: result.message.receivedVia }
                    : m,
                );
              }
              return prev;
            }
            if (!result.inserted) {
              const crossDup = findMeshcoreCrossTransportDuplicate(prev, msg);
              if (crossDup) {
                const { messages: next, matched } = upgradeMeshcoreCrossTransportMessage(prev, msg);
                if (matched) return next;
              }
              return prev;
            }
            return trimMeshcoreChatMessages([...prev, result.message]);
          });
        });
      }

      if (result.inserted || result.storeUpdated) {
        const skipSendingRoomPersist =
          result.message.status === 'sending' && isMeshcoreRoomChatMessage(result.message);
        if (!skipSendingRoomPersist) {
          const row = messageToDbRow(
            result.message,
            myNodeNumRef.current,
            meshcoreDbIdentityId(meshcoreIdentityIdRef.current),
          );
          void saveMeshcoreMessageInsteadOfQueued(row).catch((e: unknown) => {
            console.warn(
              'mcL1195 [useMeshcoreRuntime] saveMeshcoreMessage error ' + errLikeToLogString(e),
            );
          });
        }
      }
      return {
        canonicalId: storeId ? result.canonicalId : undefined,
        inserted: result.inserted,
        message: result.message,
      };
    },
    [resolveMeshcoreStoreIdentityId],
  );

  const addMessagesBatch = useCallback((batch: ChatMessage[]) => {
    if (batch.length === 0) return;
    const storeId = meshcoreIdentityIdRef.current;
    const uiMessages: ChatMessage[] = [];
    for (const msg of batch) {
      if (storeId) {
        const result = upsertMeshcoreMessageWithDedup(storeId, msg);
        if (result.inserted || result.storeUpdated) {
          uiMessages.push(result.message);
          const skipSendingRoomPersist =
            result.message.status === 'sending' && isMeshcoreRoomChatMessage(result.message);
          if (!skipSendingRoomPersist) {
            void window.electronAPI.db
              .saveMeshcoreMessage(
                messageToDbRow(
                  result.message,
                  myNodeNumRef.current,
                  meshcoreDbIdentityId(meshcoreIdentityIdRef.current),
                ),
              )
              .catch((e: unknown) => {
                console.warn(
                  'mcL1196 [useMeshcoreRuntime] saveMeshcoreMessage (batch) error ' +
                    errLikeToLogString(e),
                );
              });
          }
        }
      } else {
        uiMessages.push(msg);
      }
    }
    if (uiMessages.length === 0) return;
    flushSync(() => {
      setMessages((prev) => {
        let next = prev;
        for (const msg of uiMessages) {
          const incomingKey = meshcoreMessageDedupeKey(msg);
          const exactDup = next.some((m) => meshcoreMessageDedupeKey(m) === incomingKey);
          if (exactDup) {
            if (storeId) {
              next = next.map((m) =>
                meshcoreMessageDedupeKey(m) === incomingKey
                  ? { ...m, receivedVia: msg.receivedVia ?? m.receivedVia }
                  : m,
              );
            }
            continue;
          }
          const crossTransportDup = findMeshcoreCrossTransportDuplicate(next, msg);
          if (crossTransportDup) {
            const { messages: merged, matched } = upgradeMeshcoreCrossTransportMessage(next, msg);
            if (matched) {
              next = merged;
              continue;
            }
          }
          next = trimMeshcoreChatMessages([...next, msg]);
        }
        return next;
      });
    });
  }, []);

  useEffect(() => {
    channelListNodeIdRef.current = channelListNodeId;
  }, [channelListNodeId]);

  const applyRestoredMeshcoreChannelLayout = useCallback((identityId: string) => {
    const layout = loadLastChannelLayout('meshcore', identityId);
    if (!layout) {
      setRestoredChatChannels([]);
      setRestoredChannelKeyByIndex({});
      return;
    }
    setRestoredChatChannels(layout.channels);
    setRestoredChannelKeyByIndex(layout.keyByIndex);
    if (layout.radioNodeId > 0) {
      setChannelListNodeId(layout.radioNodeId);
      channelListNodeIdRef.current = layout.radioNodeId;
    }
  }, []);

  // Cold start: Chat has no live channel dump yet, so restore the last radio's chips.
  useEffect(() => {
    if (latest_channelsRef.current.length > 0) return;
    applyRestoredMeshcoreChannelLayout(getActiveMeshProfileHistoryIdentityId('meshcore'));
  }, [applyRestoredMeshcoreChannelLayout]);

  useEffect(() => {
    if (state.myNodeNum <= 0) return;
    if (!channelDumpReady || !channelDumpComplete) return;
    const pills = meshcoreConfiguredChatChannels(channels);
    const keyByIndex = buildMeshcoreChannelKeyByIndex(channels);
    if (pills.length > 0 && Object.keys(keyByIndex).length === 0) return;
    saveLastChannelLayout('meshcore', getActiveMeshProfileHistoryIdentityId('meshcore'), {
      radioNodeId: state.myNodeNum,
      channels: pills,
      keyByIndex,
    });
  }, [channelDumpComplete, channelDumpReady, channels, state.myNodeNum]);

  // Incomplete dumps can still name configured slots the saved layout lacks.
  // Add those reported slots; do not treat missing dump slots as deletions.
  useEffect(() => {
    if (state.myNodeNum <= 0) return;
    if (!channelDumpReady || channelDumpComplete) return;
    const pills = meshcoreConfiguredChatChannels(channels);
    if (pills.length === 0) return;
    mergeReportedMeshcoreChannelsIntoLastLayout({
      identityId: getActiveMeshProfileHistoryIdentityId('meshcore'),
      radioNodeId: state.myNodeNum,
      channels: pills,
      keyByIndex: buildMeshcoreChannelKeyByIndex(channels),
    });
  }, [channelDumpComplete, channelDumpReady, channels, state.myNodeNum]);

  // Mesh profile switch: after RF teardown, bind MQTT ingest to the target profile history id.
  useEffect(() => {
    const onHistoryIdentity = (ev: Event) => {
      const detail = (ev as CustomEvent<MeshProfileHistoryIdentityDetail>).detail;
      if (!detail?.meshcore) return;
      nodesProfileIdentityIdRef.current = detail.meshcore;
      if (connRef.current || meshcoreDriverConnectedRef.current) return;
      // Drop retained chips before rebinding — otherwise deviceStore sync would
      // stamp the previous radio's channels onto the other profile.
      setChannels([]);
      setChannelListNodeId(null);
      channelListNodeIdRef.current = null;
      setRestoredChatChannels([]);
      setRestoredChannelKeyByIndex({});
      setChannelDumpReady(false);
      setChannelDumpComplete(false);
      setChannelDumpSendReady(false);
      applyRestoredMeshcoreChannelLayout(detail.meshcore);
      meshcoreIdentityIdRef.current = detail.meshcore;
      setMeshcoreIdentityId(detail.meshcore);
      mqttPlaceholderSavedRef.current.clear();
      // The runtime maps still hold the profile that was left. Empty them in the same commit as
      // the rebind, or its contacts are synced into the bucket of this one.
      pubKeyMapRef.current.clear();
      nicknameMapRef.current.clear();
      setNodes(new Map());
      setMessages([]);
      void reloadMeshcoreNodesFromDb().catch((e: unknown) => {
        console.warn(
          'mcL1674 [useMeshcoreRuntime] mesh profile contact reload failed ' +
            errLikeToLogString(e),
        );
      });
    };
    window.addEventListener(MESH_PROFILE_HISTORY_IDENTITY_EVENT, onHistoryIdentity);
    return () => {
      window.removeEventListener(MESH_PROFILE_HISTORY_IDENTITY_EVENT, onHistoryIdentity);
    };
  }, [applyRestoredMeshcoreChannelLayout, reloadMeshcoreNodesFromDb]);

  useEffect(() => {
    return window.electronAPI.mqtt.onMeshcoreChat((raw) => {
      const m = raw as {
        text?: string;
        channelIdx?: number;
        senderName?: string;
        senderNodeId?: number;
        timestamp?: number;
      };
      if (typeof m.text !== 'string' || m.channelIdx == null) return;
      if (isMeshcoreTransportStatusChatLine(m.text)) {
        return;
      }
      const ts = effectiveMessageTimestampMs(m.timestamp ?? Date.now());
      const tsSec = Math.floor(ts / 1000);
      const fromNodeId =
        m.senderNodeId != null && Number.isFinite(m.senderNodeId) ? m.senderNodeId >>> 0 : 0;
      const resolved = resolveMeshcoreChannelMessageSender({
        rawText: m.text,
        fromNodeId,
        recordSenderName: m.senderName,
        nodes: readMeshcoreNodes(),
      });
      const resolvedId = resolved.senderId;
      const displayName = resolved.displayName;
      // Blocked sender (id, pubkey, or channel name): same drop as the RF router, before any write.
      if (isMeshcoreChannelSenderBlocked({ senderId: resolvedId, displayName })) return;
      const storeId = resolveMeshcoreStoreIdentityId();
      const senderDisplayName =
        m.senderName && m.senderName !== 'Unknown' ? m.senderName : displayName;
      // Read before the sender is added below, or a new contact is saved without its name.
      const existingLongName = readMeshcoreNodes().get(resolvedId)?.long_name;
      if (resolvedId !== 0 && shouldApplyMeshcoreContact(resolvedId)) {
        if (storeId) {
          ensureMeshcoreChatSenderInNodeStore(storeId, resolvedId, {
            lastHeardAtMs: ts,
            displayName: senderDisplayName,
            source: 'mqtt',
            heardViaMqtt: true,
          });
        }
        setNodes((prev) => {
          const next = new Map(prev);
          const existing = next.get(resolvedId);
          const merged: MeshNode = existing
            ? meshcoreMergeChannelDisplayNameOntoNode(
                {
                  ...existing,
                  short_name: '',
                  last_heard: Math.max(existing.last_heard ?? 0, tsSec),
                  heard_via_mqtt: true,
                },
                senderDisplayName,
              )
            : minimalMeshcoreChatNode(resolvedId, displayName, tsSec, 'mqtt');
          next.set(resolvedId, merged);
          return trimMapToMaxSizeKeeping(next, MAX_MESH_ENTITY_CAP, [resolvedId]);
        });
      }
      if (
        resolvedId !== 0 &&
        shouldApplyMeshcoreContact(resolvedId) &&
        !meshcoreIsChatStubNodeId(resolvedId) &&
        !pubKeyMapRef.current.has(resolvedId) &&
        rememberMqttPlaceholderSaved(mqttPlaceholderSavedRef.current, resolvedId)
      ) {
        const shouldProtectExistingName =
          typeof existingLongName === 'string' &&
          existingLongName.trim().length > 0 &&
          !meshcoreIsPlaceholderNodeLongName(existingLongName, resolvedId);
        void window.electronAPI.db
          .saveMeshcoreContact({
            identity_id: meshcoreDbIdentityId(storeId),
            node_id: resolvedId,
            public_key: meshcoreSyntheticPlaceholderPubKeyHex(resolvedId),
            adv_name: shouldProtectExistingName ? null : senderDisplayName,
            contact_type: 1,
            last_advert: tsSec,
            nickname: null,
            on_radio: 0,
          })
          .catch((e: unknown) => {
            console.warn(
              'mcL1197 [useMeshcoreRuntime] saveMeshcoreContact (mqtt chat) error ' +
                errLikeToLogString(e),
            );
          });
      }
      const normProbe = normalizeMeshcoreIncomingText(m.text);
      const rawForBuild = normProbe.senderName ? m.text : `${displayName}: ${m.text}`;
      const prior = storeId ? meshcoreSortedStorePrior(storeId) : [];
      const added = addMessage(
        parseMeshcoreChannelIncomingFromThread(prior, {
          rawText: rawForBuild,
          senderId: resolvedId,
          displayName,
          channel: m.channelIdx,
          timestamp: ts,
          receivedVia: 'mqtt',
        }),
      );
      const boundIdentityId = meshcoreIdentityIdRef.current;
      if (boundIdentityId) {
        relayInsertedMeshcoreMqttChannel({
          inserted: added.inserted,
          identityId: boundIdentityId,
          message: added.message,
          wireText: m.text,
          displayName,
          prior,
        });
      }
    });
  }, [addMessage, readMeshcoreNodes, resolveMeshcoreStoreIdentityId]);

  const buildNodesFromContacts = useCallback(
    async (
      contacts: MeshCoreContactRaw[],
      /** The mesh profile that requested the list. */
      profileId: MeshProfileId | null,
      opts?: {
        self?: MeshCoreSelfInfo | null;
        myNodeId?: number;
        /** Prior UI node map so `last_heard` from live events is preserved when device sends `lastAdvert: 0`. */
        previousNodes?: Map<number, MeshNode>;
        /** If true, save contacts with on_radio=1. */
        contactsFromRadio?: boolean;
        /** Skip SQLite merge (show radio contacts immediately; merge in background). */
        deferDbMerge?: boolean;
        /** Skip path-history writes during large radio contact sync. */
        deferPathHistory?: boolean;
        /** Explicit sync must never publish a snapshot from a disconnected generation. */
        assertCurrent?: () => void;
        awaitPersistence?: boolean;
        radioSnapshotBefore?: string;
      },
    ): Promise<Map<number, MeshNode>> => {
      // Bind the batch to this sync's profile now: teardown nulls the live ref mid-sync.
      const persistIdentityId = meshcoreDbIdentityId(meshcoreIdentityIdRef.current);
      const prevSnap = opts?.previousNodes ?? new Map<number, MeshNode>();
      const nextNodes = new Map<number, MeshNode>();
      // Persisted hop counts from `nodes` are the source of truth across app restarts and
      // contact-table cleanups. Pre-fetch so each contact merge can fall back when the radio
      // reports no outPath and prevSnap has no entry yet.
      const savedHopsByNodeId = await loadSavedHopsByNodeId();
      opts?.assertCurrent?.();
      const staged = opts?.awaitPersistence === true;
      const baselinePubKeys = new Map(pubKeyMapRef.current);
      const baselinePrefixes = new Map(pubKeyPrefixMapRef.current);
      const baselinePaths = new Map(outPathMapRef.current);
      const baselineNames = new Map(
        contacts.map((contact) => {
          const id = pubkeyToNodeId(contact.publicKey);
          return [id, rememberedMeshcoreLiveAdvertName(id)] as const;
        }),
      );
      const buildPubKeys = staged ? new Map<number, Uint8Array>() : pubKeyMapRef.current;
      const buildPrefixes = staged ? new Map<string, number>() : pubKeyPrefixMapRef.current;
      const buildPaths = staged ? new Map<number, Uint8Array>() : outPathMapRef.current;
      const baselinePathLens = new Map(radioContactPathLenByNodeRef.current);
      const buildPathLens = staged
        ? new Map<number, number>()
        : radioContactPathLenByNodeRef.current;
      const baselineFlags = new Map(radioContactFlagsByNodeRef.current);
      const buildFlags = staged ? new Map<number, number>() : radioContactFlagsByNodeRef.current;
      const advertNames = new Map<number, string>();
      buildPubKeys.clear();
      buildPrefixes.clear();
      buildPaths.clear();
      buildPathLens.clear();
      buildFlags.clear();
      const pendingDbRows: ReturnType<typeof contactToDbRow>[] = [];
      for (const contact of contacts) {
        // Removed by the user, maybe while the saved hops were read.
        const nodeId = pubkeyToNodeId(contact.publicKey);
        if (isMeshcoreLocallyDeletedContact(nodeId, profileId)) continue;
        const { node, mergedAdvName, slicedPath } = buildMeshcoreContactNode(
          contact,
          prevSnap,
          savedHopsByNodeId,
          nicknameMapRef.current,
        );
        if (staged) advertNames.set(node.node_id, mergedAdvName);
        else rememberMeshcoreLiveAdvertName(node.node_id, mergedAdvName);
        nextNodes.set(node.node_id, node);
        buildPubKeys.set(node.node_id, contact.publicKey);
        buildPaths.set(node.node_id, slicedPath);
        // Keep the radio's own path length: 0 (zero-hop direct) and 0xFF/-1 (flood) both have
        // an empty path, and the repeater route kind needs to tell them apart.
        if (
          opts?.contactsFromRadio &&
          typeof contact.outPathLen === 'number' &&
          Number.isFinite(contact.outPathLen)
        ) {
          buildPathLens.set(node.node_id, contact.outPathLen);
        }
        if (
          opts?.contactsFromRadio &&
          typeof contact.flags === 'number' &&
          Number.isFinite(contact.flags)
        ) {
          buildFlags.set(node.node_id, contact.flags);
        }
        if (!opts?.deferPathHistory) {
          recordMeshcoreContactPathHistory(node, slicedPath, contact.outPathLen);
        }
        buildPrefixes.set(meshcorePubKeyPrefixHex(contact.publicKey), node.node_id);
        pendingDbRows.push(
          buildMeshcoreContactDbRow(
            contact,
            mergedAdvName,
            opts?.contactsFromRadio === true,
            node.hops_away,
            prevSnap.get(node.node_id)?.hops_away,
          ),
        );
      }
      await persistMeshcoreContactRows(pendingDbRows, opts, persistIdentityId);
      if (staged) {
        opts?.assertCurrent?.();
        mergeLiveMapChanges(baselinePubKeys, pubKeyMapRef.current, buildPubKeys);
        mergeLiveMapChanges(baselinePrefixes, pubKeyPrefixMapRef.current, buildPrefixes);
        mergeLiveMapChanges(baselinePaths, outPathMapRef.current, buildPaths);
        pubKeyMapRef.current = buildPubKeys;
        pubKeyPrefixMapRef.current = buildPrefixes;
        outPathMapRef.current = buildPaths;
        mergeLiveMapChanges(baselinePathLens, radioContactPathLenByNodeRef.current, buildPathLens);
        radioContactPathLenByNodeRef.current = buildPathLens;
        mergeLiveMapChanges(baselineFlags, radioContactFlagsByNodeRef.current, buildFlags);
        radioContactFlagsByNodeRef.current = buildFlags;
        for (const [id, name] of advertNames) {
          const liveName = rememberedMeshcoreLiveAdvertName(id);
          if (liveName === baselineNames.get(id)) rememberMeshcoreLiveAdvertName(id, name);
          else if (liveName && nextNodes.has(id))
            nextNodes.set(id, { ...nextNodes.get(id)!, long_name: liveName });
        }
      }
      replaceMeshcorePubKeyRegistry([...buildPubKeys].filter(([id]) => id !== 0));
      copyMeshcorePubKeyRegistryToRefs(buildPubKeys, buildPrefixes);
      if (!opts?.deferDbMerge) {
        try {
          await mergeMeshcoreContactsFromDbIntoNodeMap(
            meshcoreDbIdentityId(meshcoreIdentityIdRef.current),
            nextNodes,
            prevSnap,
            {
              pubKeyByNodeId: pubKeyMapRef.current,
              pubKeyPrefixByHex: pubKeyPrefixMapRef.current,
              nicknameByNodeId: nicknameMapRef.current,
            },
          );
        } catch (e) {
          console.warn(
            'mcL1200 [useMeshcoreRuntime] loadContactsFromDb error ' + errLikeToLogString(e),
          );
        }
      }

      for (const [nodeId, node] of nextNodes) {
        const nick = nicknameMapRef.current.get(nodeId);
        if (nick) nextNodes.set(nodeId, { ...node, long_name: nick, short_name: '' });
      }

      const myNodeId = opts?.myNodeId ?? 0;
      const self = opts?.self;
      if (myNodeId > 0 && self) {
        applyMeshcoreSelfNodeToMap(nextNodes, myNodeId, self);
      }

      applyMeshcoreTraceHopsToMap(nextNodes, myNodeId, meshcoreTraceResultsRef.current);

      // Final fallback: nodes still missing hops_away after radio/contact/trace merges fall back
      // to persisted `nodes` rows. Critical when `meshcore_contacts` is sparse (off-radio cleanup).
      applySavedHopsFallback(nextNodes, savedHopsByNodeId);

      return nextNodes;
    },
    [],
  );

  useEffect(() => {
    buildNodesFromContactsRef.current = buildNodesFromContacts;
  }, [buildNodesFromContacts]);

  useEffect(() => {
    registerMeshcoreContactFlagsListener((conn, nodeId, flags) => {
      if (conn === connRef.current) radioContactFlagsByNodeRef.current.set(nodeId, flags);
    });
    return () => registerMeshcoreContactFlagsListener(null);
  }, []);

  const applyMeshcoreNodesToUi = useCallback(
    (nodeMap: Map<number, MeshNode>) => {
      const incoming = filterOutMeshcoreLocallyDeletedContacts(nodeMap);
      const prev = filterOutMeshcoreLocallyDeletedContacts(readMeshcoreNodes());
      const mergedForStore = filterOutMeshcoreLocallyDeletedContacts(
        mergeMeshcoreChatStubNodes(prev, incoming),
      );
      setNodes(mergedForStore);
      if (mergedForStore.size > 0) meshcoreNodesAppliedRef.current = true;
      // Publish before React commits — connect-time side effects (room auto-login) filter on hw_model.
      const storeId = resolveMeshcoreStoreIdentityId();
      if (storeId) {
        syncNodesMapToIdentityStore(storeId, mergedForStore, { monotonicLastHeard: true });
      }
    },
    [resolveMeshcoreStoreIdentityId, readMeshcoreNodes],
  );

  const deferMeshcoreDbContactMerge = useCallback(
    async (
      nodeMap: Map<number, MeshNode>,
      prevSnap: Map<number, MeshNode>,
      assertCurrent?: () => void,
    ) => {
      try {
        const pubKeys = assertCurrent ? new Map(pubKeyMapRef.current) : pubKeyMapRef.current;
        const prefixes = assertCurrent
          ? new Map(pubKeyPrefixMapRef.current)
          : pubKeyPrefixMapRef.current;
        const nicknames = assertCurrent ? new Map(nicknameMapRef.current) : nicknameMapRef.current;
        await mergeMeshcoreContactsFromDbIntoNodeMap(
          meshcoreDbIdentityId(meshcoreIdentityIdRef.current),
          nodeMap,
          prevSnap,
          {
            pubKeyByNodeId: pubKeys,
            pubKeyPrefixByHex: prefixes,
            nicknameByNodeId: nicknames,
          },
        );
        assertCurrent?.();
        if (assertCurrent) {
          // Preserve live updates received while SQLite was loading this same session.
          for (const [key, value] of pubKeyMapRef.current) pubKeys.set(key, value);
          for (const [key, value] of pubKeyPrefixMapRef.current) prefixes.set(key, value);
          for (const [key, value] of nicknameMapRef.current) nicknames.set(key, value);
          pubKeyMapRef.current = pubKeys;
          pubKeyPrefixMapRef.current = prefixes;
          nicknameMapRef.current = nicknames;
        }
        for (const [nodeId, node] of nodeMap) {
          const nick = nicknameMapRef.current.get(nodeId);
          if (nick) nodeMap.set(nodeId, { ...node, long_name: nick, short_name: '' });
        }
        applyMeshcoreNodesToUi(nodeMap);
      } catch (e) {
        console.warn(
          'mcL1201 [useMeshcoreRuntime] deferred db contact merge failed ' + errLikeToLogString(e),
        );
        if (assertCurrent) throw e;
      }
    },
    [applyMeshcoreNodesToUi],
  );

  const handleMeshcorePathUpdatedFromIngest = useCallback(
    (nodeId: number, publicKey: Uint8Array, isNewContact: boolean) => {
      if (!shouldApplyMeshcoreContact(nodeId)) return;
      registerMeshcorePubKey(nodeId, publicKey);
      copyMeshcorePubKeyRegistryToRefs(pubKeyMapRef.current, pubKeyPrefixMapRef.current);
      if (!meshcoreSessionPathUpdatedNodeIdsRef.current.has(nodeId)) {
        meshcoreSessionPathUpdatedNodeIdsRef.current.add(nodeId);
        setMeshcorePingRouteReadyEpoch((e) => e + 1);
      }
      const nowSec = Math.floor(Date.now() / 1000);
      if (isNewContact) {
        setNodes((prev) => {
          const built = meshcoreMinimalNodeFromAdvertEvent(publicKey, { nowSec });
          if (!built) return prev;
          const nick = nicknameMapRef.current.get(nodeId);
          const nodeWithNick = nick
            ? { ...built.node, long_name: nick, short_name: '' }
            : built.node;
          const next = new Map(prev);
          next.set(nodeId, nodeWithNick);
          return next;
        });
      } else {
        setNodes((prev) => {
          // Live RF/advert upserts nodeStore, not this useState map. Seed from Zustand so the
          // syncNodesMapToIdentityStore effect cannot restore the companion's old advName.
          const fromStore = readMeshcoreNodes().get(nodeId);
          const existing = fromStore ?? prev.get(nodeId);
          if (!existing) return prev;
          const next = new Map(prev);
          next.set(nodeId, {
            ...existing,
            last_heard: Math.max(existing.last_heard ?? 0, nowSec),
          });
          return next;
        });
      }
      meshcorePathUpdatePendingRef.current.add(nodeId);
      const conn = connRef.current;
      if (conn) {
        void refreshMeshcoreOutPathAfterPathUpdated(
          conn,
          nodeId,
          outPathMapRef.current,
          meshcorePathUpdatePendingRef.current,
          () => radioContactPathLenByNodeRef.current,
        );
      }
      // Path updates change hop counts; debounce a full contacts rebuild for updated outPathLen.
      if (meshcoreContactsRefreshTimerRef.current) {
        clearTimeout(meshcoreContactsRefreshTimerRef.current);
      }
      meshcoreContactsRefreshTimerRef.current = setTimeout(() => {
        meshcoreContactsRefreshTimerRef.current = null;
        const liveConn = connRef.current;
        const buildFn = buildNodesFromContactsRef.current;
        if (!liveConn || !buildFn) return;
        const pendingIds = meshcorePathUpdatePendingRef.current;
        meshcorePathUpdatePendingRef.current = new Set();
        void rebuildMeshcoreContactsAfterPathUpdated({
          conn: liveConn,
          buildNodesFromContacts: buildFn,
          self: selfInfoRef.current,
          myNodeId: myNodeNumRef.current,
          previousNodes: meshcorePreviousNodesBaselineForBuild(),
          pendingPathUpdateNodeIds: pendingIds,
          onContacts: (contacts, complete) => {
            setMeshcoreContactsForTelemetry(contacts);
            setMeshcoreRadioContactsLoaded(true);
            setMeshcorePubKeyHexByNodeId(
              mergeMeshcorePubKeyHexFromContacts(contacts, selfInfoRef.current),
            );
            maybeRequestMeshcoreAutoOffloadForCount(contacts.length, complete);
          },
          onNodes: (newNodes) => {
            setNodes(meshcorePathUpdatedNodesMergeUpdater(newNodes));
          },
          onPendingRetained: (retainedIds) => {
            for (const id of retainedIds) meshcorePathUpdatePendingRef.current.add(id);
          },
        });
      }, MESHCORE_PATH_UPDATED_CONTACTS_REBUILD_DEBOUNCE_MS);
      requestChatOutboxDrain('meshcore');
    },
    [meshcorePreviousNodesBaselineForBuild, readMeshcoreNodes],
  );

  /** Returned by {@link setupEventListeners}; run before `conn.close()` or replacing the connection. */
  const meshcoreConnEventListenersTeardownRef = useRef<(() => void) | null>(null);
  const teardownMeshcoreConnEventListeners = useCallback(
    (opts?: { driverDisconnect?: boolean; driverIdentityId?: string }): Promise<void> => {
      if (meshcoreIngestDetachRef.current) {
        meshcoreIngestDetachRef.current();
        meshcoreIngestDetachRef.current = null;
      }
      if (meshcoreContactCapacityPushDetachRef.current) {
        meshcoreContactCapacityPushDetachRef.current();
        meshcoreContactCapacityPushDetachRef.current = null;
      }
      const driverIdentity =
        opts?.driverIdentityId ??
        (meshcoreDriverConnectedRef.current
          ? (meshcoreIdentityIdRef.current ?? meshcorePendingDriverIdentityRef.current)
          : null);
      const shouldDriverDisconnect = opts?.driverDisconnect !== false;
      let driverDisconnectPromise = Promise.resolve();
      if (driverIdentity && shouldDriverDisconnect) {
        meshcoreDriverConnectedRef.current = false;
        meshcorePendingDriverIdentityRef.current = null;
        driverDisconnectPromise = connectionDriver
          .disconnect(driverIdentity)
          .catch((e: unknown) => {
            console.debug('[useMeshcoreRuntime] driver disconnect ' + errLikeToLogString(e));
          });
      } else if (meshcoreIngressDetachRef.current) {
        try {
          meshcoreIngressDetachRef.current();
        } catch (e) {
          console.debug('[useMeshcoreRuntime] ingress detach error ' + errLikeToLogString(e));
        }
        meshcoreIngressDetachRef.current = null;
      }
      const coverageIdentity =
        driverIdentity ?? meshcoreIdentityIdRef.current ?? meshcorePendingDriverIdentityRef.current;
      meshcoreIdentityIdRef.current = null;
      meshcorePendingDriverIdentityRef.current = null;
      setMeshcoreIdentityId(null);
      if (coverageIdentity) {
        clearHeardRepeatWindow(coverageIdentity);
        useRelayCoverageStore.getState().clearIdentity(coverageIdentity);
        clearMeshcoreRepeaterRouteEscalationForScope(coverageIdentity);
      }
      clearMeshcorePubKeyRegistry();
      resetMeshcoreSessionCaches(coverageIdentity);
      meshcoreConnEventListenersTeardownRef.current?.();
      meshcoreConnEventListenersTeardownRef.current = null;
      return driverDisconnectPromise;
    },
    [],
  );

  const getRemoteAdminKeyForNode = useCallback((nodeNum: number): string | undefined => {
    touch(nodeNum);
    return undefined;
  }, []);

  const setRemoteAdminKeyForNode = useCallback((nodeNum: number, key: string): Promise<void> => {
    touch(nodeNum);
    touch(key);
    // Meshtastic-only remote admin; MeshCore has no equivalent.
    return Promise.resolve();
  }, []);

  const bumpMeshcoreLastDataReceived = useCallback(() => {
    meshcoreLastDataReceivedRef.current = Date.now();
    setState((s) => {
      if (s.status === 'stale') {
        return { ...s, status: 'configured', lastDataReceived: Date.now() };
      }
      return s;
    });
  }, []);

  const stopMeshcoreSerialWatchdog = useCallback(() => {
    if (meshcoreSerialWatchdogRef.current) {
      clearInterval(meshcoreSerialWatchdogRef.current);
      meshcoreSerialWatchdogRef.current = null;
    }
    meshcoreSerialLossCleanupRef.current?.();
    meshcoreSerialLossCleanupRef.current = null;
  }, []);

  const startMeshcoreSerialWatchdog = useCallback(
    (conn: MeshCoreConnection) => {
      if (meshcoreConnectionParamsRef.current?.rfType !== 'serial') return;
      stopMeshcoreSerialWatchdog();
      meshcoreLastDataReceivedRef.current = Date.now();
      meshcoreSerialLossCleanupRef.current = attachMeshcoreSerialTransportLossWatch(
        conn as unknown as Connection & { writable: WritableStream<Uint8Array> },
        () => {
          if (meshcoreIsReconnectingRef.current) return;
          handleMeshcoreConnectionLostRef.current();
        },
      );
      meshcoreSerialWatchdogRef.current = setInterval(() => {
        if (meshcoreIsReconnectingRef.current) return;
        if (meshcoreConnectionParamsRef.current?.rfType !== 'serial') return;
        const identityId =
          meshcoreIdentityIdRef.current ?? meshcorePendingDriverIdentityRef.current;
        const driverLast = identityId
          ? connectionDriver.getLastDataAtForIdentity(identityId)
          : null;
        const lastAt = Math.max(meshcoreLastDataReceivedRef.current, driverLast ?? 0);
        const elapsed = Date.now() - lastAt;
        const deadMs = serialDeadThresholdMs(isSerialPostWakeUntrusted());
        if (elapsed > deadMs) {
          console.warn(
            `mcL1202 [useMeshcoreRuntime] watchdog: serial dead for ${elapsed}ms, triggering reconnect`,
          );
          noteSerialDeliveryFailure({ reason: 'watchdog-dead', connectionType: 'serial' });
          handleMeshcoreConnectionLostRef.current();
        } else if (elapsed > SERIAL_STALE_THRESHOLD_MS) {
          console.warn(`mcL1203 [useMeshcoreRuntime] watchdog: serial stale for ${elapsed}ms`);
          setState((s) => {
            if (s.status === 'configured' || s.status === 'connected') {
              return { ...s, status: 'stale', lastDataReceived: lastAt };
            }
            return s;
          });
        }
      }, SERIAL_WATCHDOG_INTERVAL_MS);
    },
    [stopMeshcoreSerialWatchdog],
  );

  const meshcoreConnSideEffectsCtx = useMemo<MeshcoreConnSideEffectsCtx>(
    () => ({
      resolveIdentityId: () =>
        meshcoreIdentityIdRef.current ?? meshcorePendingDriverIdentityRef.current,
      meshcoreIdentityIdRef,
      meshcoreDriverConnectedRef,
      connRef,
      lastPacketLogPublishFailureLogAtRef,
      meshcoreContactsRefreshTimerRef,
      meshcoreHookMountedRef,
      meshcoreSessionPathUpdatedNodeIdsRef,
      meshcoreWaitingMessagesPollRef,
      meshcoreConnectTypeRef,
      isMqttPublishEligible: isMeshcoreMqttPublishEligible,
      myNodeNumRef,
      nicknameMapRef,
      readNodes: readMeshcoreNodes,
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
      handleConnectionLostRef: handleMeshcoreConnectionLostRef,
      meshcoreExplicitDisconnectRef,
      bumpLastDataReceived: bumpMeshcoreLastDataReceived,
    }),
    [
      readMeshcoreNodes,
      addMessagesBatch,
      addCliHistoryEntry,
      teardownMeshcoreConnEventListeners,
      bumpMeshcoreLastDataReceived,
    ],
  );

  useEffect(() => {
    return window.electronAPI.onGattAdapterState((state) => {
      if (state !== 'poweredOn') return;
      if (meshcoreConnectionParamsRef.current?.rfType !== 'ble') {
        const rehydrated = rehydrateMeshcoreConnectionParamsFromStorage();
        if (rehydrated?.rfType !== 'ble') return;
        meshcoreConnectionParamsRef.current = rehydrated;
      }
      if (meshcoreExplicitDisconnectRef.current) {
        console.debug(
          '[useMeshcoreRuntime] BLE adapter poweredOn — skip reconnect (user disconnect)',
        );
        return;
      }
      console.debug('[useMeshcoreRuntime] BLE adapter poweredOn — resetting reconnect budget');
      meshcoreReconnectAttemptRef.current = 0;
      meshcoreReconnectGenerationRef.current += 1;
      meshcoreIsReconnectingRef.current = false;
      bleConnectInProgressRef.current = false;
      meshcoreBleReconnectExhaustedRef.current.clear();
      void (async () => {
        if (isRendererGattBlePlatform()) {
          await awaitDualNobleBleMeshtasticSettle(POWER_RESUME_MESHCORE_MESHTASTIC_SETTLE_MS);
        }
        if (meshcoreExplicitDisconnectRef.current) return;
        handleMeshcoreConnectionLostRef.current();
      })().catch((e: unknown) => {
        console.warn(
          'mcL1204 [useMeshcoreRuntime] BLE poweredOn settle/reconnect ' + errLikeToLogString(e),
        );
      });
    });
  }, []);

  useEffect(() => {
    return window.electronAPI.onGattDisconnected((sessionId) => {
      if (sessionId !== 'meshcore') return;
      // prepareRfConnect(tcp|serial) disconnects Noble as intentional teardown. That async
      // disconnect must not call handleMeshcoreConnectionLost — it bumps setupGeneration and
      // aborts the in-flight TCP/serial connect (Mac: BLE auto then manual TCP).
      if (meshcoreConnectTypeRef.current !== 'ble') {
        console.debug(
          `[useMeshcoreRuntime] Noble BLE disconnected — skip (connectType=${meshcoreConnectTypeRef.current ?? 'null'})`,
        );
        return;
      }
      // Defer only before active configure (not meshcoreEverConfiguredRef). Once initConn has
      // marked the session configured, Noble drops must reach handleMeshcoreConnectionLost even
      // if bleConnectInProgress / reconnect open is still true for remaining init work.
      if (
        (bleConnectInProgressRef.current ||
          (meshcoreIsReconnectingRef.current && meshcoreReconnectConnectInFlightRef.current)) &&
        !meshcoreDeviceConfiguredRef.current
      ) {
        meshcoreDeferredReconnectRef.current = true;
        console.debug(
          '[useMeshcoreRuntime] Noble BLE disconnected — defer reconnect until connect settles',
        );
        return;
      }
      if (!meshcoreConnectionParamsRef.current) {
        if (meshcoreExplicitDisconnectRef.current) {
          console.debug(
            '[useMeshcoreRuntime] Noble BLE disconnected — skip reconnect (user disconnect)',
          );
          return;
        }
        const rehydrated = rehydrateMeshcoreConnectionParamsFromStorage();
        if (!rehydrated) {
          console.debug(
            '[useMeshcoreRuntime] Noble BLE disconnected — skip reconnect (no stored session)',
          );
          return;
        }
        meshcoreConnectionParamsRef.current = rehydrated;
        console.debug(
          '[useMeshcoreRuntime] Noble BLE disconnected — rehydrated reconnect params from storage',
        );
      }
      if (
        shouldSkipBleReconnectAfterExhaustion({
          bleExhausted: meshcoreBleReconnectExhaustedRef.current.isExhausted(),
          isReconnecting: meshcoreIsReconnectingRef.current,
        })
      ) {
        console.debug(
          '[useMeshcoreRuntime] Noble BLE disconnected — skip reconnect (BLE budget exhausted)',
        );
        return;
      }
      console.warn('mcL1205 [useMeshcoreRuntime] Noble BLE disconnected');
      handleMeshcoreConnectionLostRef.current();
    });
  }, []);

  useEffect(() => {
    const onBleLeaseReleased = () => {
      if (meshcoreConnectionParamsRef.current?.rfType !== 'ble') return;
      if (meshcoreExplicitDisconnectRef.current) return;
      if (getReticulumBleBondDesyncActive()) {
        console.debug(
          '[useMeshcoreRuntime] Noble BLE yield released — skip nudge (RNode bond recovery)',
        );
        return;
      }
      if (meshcoreDriverConnectedRef.current || connRef.current) {
        return;
      }
      const nudge = prepareNobleYieldReleasedReconnectNudge({
        latch: meshcoreBleReconnectExhaustedRef.current,
        isReconnecting: meshcoreIsReconnectingRef.current,
        bleConnectInProgress: bleConnectInProgressRef.current,
      });
      if (nudge === 'skip-in-progress') {
        console.debug(
          '[useMeshcoreRuntime] Noble BLE yield released — skip nudge (reconnect in progress)',
        );
        return;
      }
      console.debug('[useMeshcoreRuntime] Noble BLE yield released — nudging MeshCore reconnect');
      meshcoreReconnectAttemptRef.current = 0;
      meshcoreIsReconnectingRef.current = false;
      handleMeshcoreConnectionLostRef.current();
    };
    window.addEventListener(BLE_ADAPTER_LEASE_RELEASED_EVENT, onBleLeaseReleased);
    return () => {
      window.removeEventListener(BLE_ADAPTER_LEASE_RELEASED_EVENT, onBleLeaseReleased);
    };
  }, []);

  const setupEventListeners = useCallback(
    (conn: MeshCoreConnection) => attachMeshcoreConnSideEffects(conn, meshcoreConnSideEffectsCtx),
    [meshcoreConnSideEffectsCtx],
  );

  /** Reject promptly when `disconnect()` bumps `meshcoreSetupGenerationRef` (avoids hanging on getChannels, etc.). */
  const awaitUnlessMeshcoreSetupCancelled = useCallback(
    async <T>(setupGen: number, promise: Promise<T>, isLinkClosed?: () => boolean): Promise<T> => {
      if (meshcoreSetupGenerationRef.current !== setupGen) {
        throw new DOMException(MESHCORE_SETUP_ABORT_MESSAGE, 'AbortError');
      }
      return new Promise<T>((resolve, reject) => {
        const id = setInterval(() => {
          if (meshcoreSetupGenerationRef.current !== setupGen) {
            clearInterval(id);
            reject(new DOMException(MESHCORE_SETUP_ABORT_MESSAGE, 'AbortError'));
          } else if (isLinkClosed?.()) {
            clearInterval(id);
            reject(new Error(MESHCORE_TCP_OPENHOP_BRIDGE_DIED_DURING_OP));
          }
        }, 50);
        promise.then(
          (v) => {
            clearInterval(id);
            if (meshcoreSetupGenerationRef.current !== setupGen) {
              reject(new DOMException(MESHCORE_SETUP_ABORT_MESSAGE, 'AbortError'));
            } else {
              resolve(v);
            }
          },
          (e: unknown) => {
            clearInterval(id);
            reject(
              e instanceof Error ? e : new Error(serializeErrorLike(e) || 'Connection failed'),
            );
          },
        );
      });
    },
    [],
  );

  /**
   * Parallel init RPCs can reject with setup AbortError while another await is in flight
   * (e.g. DB cache). Attach early so sibling cancels do not surface as unhandledrejection.
   */
  const observeMeshcoreSetupAbort = useCallback((promise: Promise<unknown>): void => {
    void promise.catch((e: unknown) => {
      if (isMeshcoreSetupAbortError(e)) return;
      console.warn(
        'mcL1206 [useMeshcoreRuntime] observed parallel setup rejection ' + errLikeToLogString(e),
      );
    });
  }, []);

  const refreshMeshcoreAutoaddFromDevice = useCallback(async () => {
    const conn = connRef.current;
    if (!conn) return;
    try {
      const outcome = await fetchMeshcoreAutoaddConfigFromConn(conn);
      if (outcome.kind === 'ok') {
        setMeshcoreAutoadd(outcome.state);
        return;
      }
      console.debug(
        `[useMeshcoreRuntime] refreshMeshcoreAutoaddFromDevice skipped (${outcome.kind})`,
      );
    } catch (e: unknown) {
      console.warn(
        'mcL1207 [useMeshcoreRuntime] refreshMeshcoreAutoaddFromDevice error ' +
          errLikeToLogString(e),
      );
    }
  }, []);

  /** Shared post-connection handshake: wire events, fetch self info, contacts, channels. */
  /** Capture DeviceInfo before the first await so path-hash mode and firmware land early. */
  const registerMeshcoreDeviceInfoHandler = useCallback((conn: MeshCoreConnection) => {
    // meshcore.js runs deviceQuery(SupportedCompanionProtocolVersion) from onConnected() on the next
    // macrotask; register before any await so we capture that DeviceInfo (manufacturer string, build date).
    conn.once(MESHCORE_RESPONSE_DEVICE_INFO, (response: unknown) => {
      // A DeviceInfo from a session that already ended must not repaint firmware.
      if (connRef.current !== conn) return;
      if (isMeshcorePathHashMode(parsePathHashModeFromDeviceQuery(response).pathHashMode)) {
        meshcoreDeviceReportedPathHashModeRef.current = true;
      }
      setState((prev) => {
        const next = { ...prev };
        const r = response as { firmware_build_date?: string };
        if (typeof r?.firmware_build_date === 'string' && r.firmware_build_date.trim()) {
          next.firmwareVersion = r.firmware_build_date.trim();
        }
        const { firmwareVersion } = parsePathHashModeFromDeviceQuery(response);
        if (firmwareVersion) next.firmwareVersion = firmwareVersion;
        const ver = meshcoreCompanionProtocolVersionFromDeviceQuery(response);
        if (ver !== null) next.companionProtocolVersion = ver;
        const mm = meshcoreManufacturerModelFromDeviceQuery(response);
        if (mm) next.manufacturerModel = mm;
        return next;
      });
    });
  }, []);

  /** Load persisted messages in the background (not required for contact/repeater list). */
  const hydrateMeshcoreDbMessagesInBackground = useCallback(
    (setupGen: number) => {
      void (async () => {
        try {
          const dbMsgs = await awaitUnlessMeshcoreSetupCancelled(
            setupGen,
            loadMeshcoreMessagesForHydration(meshcoreDbIdentityId(meshcoreIdentityIdRef.current)),
          );
          if (dbMsgs.length > 0) {
            const contactRows = (await window.electronAPI.db.getMeshcoreContacts(
              meshcoreDbIdentityId(meshcoreIdentityIdRef.current),
            )) as MeshcoreContactDbRow[];
            const mapped = repairMeshcoreHydratedMessages(
              mapMeshcoreDbRowsToChatMessages(dbMsgs),
              meshcoreRoomServerIdsFromContacts(contactRows),
              myNodeNumRef.current,
            );
            setNodes((prev) => mergeStubNodesFromMeshcoreMessages(prev, mapped));
            setMessages((prev) => mergeMeshcoreDbHydrationWithLive(prev, mapped));
          }
        } catch (e) {
          if (isMeshcoreSetupAbortError(e)) return;
          console.warn(
            'mcL1208 [useMeshcoreRuntime] loadMessagesFromDb error ' + errLikeToLogString(e),
          );
        }
      })();
    },
    [awaitUnlessMeshcoreSetupCancelled],
  );

  const initConn = useCallback(
    async (conn: MeshCoreConnection, setupGen: number, opts?: { driverIdentityId?: string }) => {
      meshcoreInitConnInFlightRef.current = true;
      meshcoreDeviceReportedPathHashModeRef.current = false;
      meshcoreInitConnInFlightSetupGenRef.current = setupGen;
      // Progress-aware configure stall watchdog: any inbound frame restarts the clock, so a long
      // contacts dump stays alive while a wedged handshake tears down into the reconnect path.
      const configureStallWatchdog = createInboundSilenceWatchdog({
        stallMs: MESHCORE_CONFIGURE_STALL_MS,
        checkMs: MESHCORE_LINK_WATCHDOG_CHECK_MS,
        getLastDataAt: () => {
          const driverId = opts?.driverIdentityId ?? meshcorePendingDriverIdentityRef.current;
          // Unknown driver identity: report "progress now" so an unattributable link never stalls.
          return driverId ? connectionDriver.getLastDataAtForIdentity(driverId) : Date.now();
        },
        onStall: (silentMs) => {
          if (meshcoreSetupGenerationRef.current !== setupGen) return;
          console.warn(
            `mcL1575 [useMeshcoreRuntime] configure stalled — no inbound data for ${silentMs}ms; reconnecting`,
          );
          // Bump first so the wedged initConn rejects as a setup abort instead of timing out later.
          meshcoreSetupGenerationRef.current += 1;
          handleMeshcoreConnectionLostRef.current();
        },
      });
      configureStallWatchdog.start();
      try {
        connRef.current = conn;
        meshcoreConnEventListenersTeardownRef.current?.();
        meshcoreConnEventListenersTeardownRef.current = setupEventListeners(conn);

        registerMeshcoreDeviceInfoHandler(conn);
        hydrateMeshcoreDbMessagesInBackground(setupGen);

        const initConnPerfStart = performance.now();
        const driverStoreId = opts?.driverIdentityId ?? resolveMeshcoreStoreIdentityId();
        if (driverStoreId) {
          meshcoreIdentityIdRef.current = driverStoreId;
          setMeshcoreIdentityId(driverStoreId);
        }

        const sequentialRadioInit = needsSequentialMeshcoreRadioInit(
          meshcoreConnectTypeRef.current,
        );
        const getSelfInfoStart = performance.now();
        let getContactsStart = getSelfInfoStart;
        let parallelSelfInfoPromise: ReturnType<MeshCoreConnection['getSelfInfo']> | undefined;
        let parallelContactsPromise: Promise<MeshCoreContactRaw[]> | undefined;
        // The contacts are requested after this; which radio it is comes with the self info.
        const contactList = meshcoreContactListOrigin(0);
        const initContactsOpts = {
          totalTimeoutMs: MESHCORE_INIT_TIMEOUT_MS,
          isCancelled: () => meshcoreSetupGenerationRef.current !== setupGen,
          onStallRetry: (info: { contactsBeforeStall: number; idleTimeoutMs: number }) => {
            console.warn(
              `mcL1209 [useMeshcoreRuntime] initConn getContacts stalled after ${info.idleTimeoutMs}ms idle ` +
                `(${info.contactsBeforeStall} contacts) — retrying on same link`,
            );
          },
        };
        if (!sequentialRadioInit) {
          parallelSelfInfoPromise = awaitUnlessMeshcoreSetupCancelled(
            setupGen,
            conn.getSelfInfo(5000),
          );
          observeMeshcoreSetupAbort(parallelSelfInfoPromise);
          getContactsStart = performance.now();
          parallelContactsPromise = awaitUnlessMeshcoreSetupCancelled(
            setupGen,
            (async () => {
              if (meshcoreConnectTypeRef.current === 'ble') {
                await awaitDualNobleBleMeshtasticSettle();
              }
              return fetchMeshcoreContactsForInit(conn, initContactsOpts);
            })(),
          );
          observeMeshcoreSetupAbort(parallelContactsPromise);
        }

        /** Runs the commands parked for an OpenHop link, then lets the other waiting ones go. */
        const runWaitingUserTx = async (): Promise<void> => {
          try {
            const bridgeDeadBefore = meshcoreTcpBridgeDeadRef.current;
            // The user can disconnect, or connect elsewhere, while the send waits for its reply.
            const resumeDeadline = pauseMeshcoreTcpLiveDeadline();
            try {
              await awaitUnlessMeshcoreSetupCancelled(setupGen, runMeshcoreOpenHopPendingUserTx());
            } finally {
              resumeDeadline();
            }
            // meshcore.js may resolve Ok while peer FIN latches write-dead — reject so OpenHop
            // retry runs (do not notify live on this path).
            throwIfMeshcoreTcpBridgeDiedDuringOpenHopOp(
              bridgeDeadBefore,
              meshcoreTcpBridgeDeadRef.current,
            );
            notifyMeshcoreTcpLiveForUserTx();
          } catch (e: unknown) {
            // No longer this session's link: what follows would mark the ended session connected
            // again and close the newer one's socket.
            if (meshcoreSetupGenerationRef.current !== setupGen) throw e;
            const err =
              e instanceof Error
                ? e
                : new Error(errLikeToLogString(e) || 'OpenHop pending user TX failed');
            console.warn(
              'mcL1211 [useMeshcoreRuntime] OpenHop user-TX first-RPC failed ' +
                errLikeToLogString(err),
            );
            rejectMeshcoreTcpLiveForUserTx(err);
          }
        };

        // OpenHop user-TX reopen: skip getSelfInfo / contacts — run parked user command as the
        // first companion RPC (peer FINs ~160ms after self-info; notify→setChannel always loses).
        const openHopUserTxReopen = meshcoreOpenHopUserTxReopenInFlightRef.current;
        if (openHopUserTxReopen) {
          console.debug(
            '[useMeshcoreRuntime] OpenHop user-TX reopen — first-RPC path (skip getSelfInfo)',
          );
          const transportType = meshcoreConnectTypeRef.current;
          const myNodeId = myNodeNumRef.current;
          const priorSelf = selfInfoRef.current;
          // Stay configured for the whole OpenHop reopen (no connected→configured header flicker).
          setState((prev) => ({
            ...prev,
            myNodeNum: myNodeId || prev.myNodeNum,
            status: 'configured',
            connectionLoss: false,
            serialNeedsReselect: false,
          }));
          meshcoreDeviceConfiguredRef.current = true;
          meshcoreEverConfiguredRef.current = true;
          const identityId = opts?.driverIdentityId ?? meshcoreIdentityIdRef.current;
          if (identityId && priorSelf?.publicKey) {
            finalizeMeshcoreDriverIdentity(identityId, meshcoreTransportParams(transportType, {}), {
              myNodeNum: myNodeId,
              publicKey: priorSelf.publicKey,
            });
            meshcoreIdentityIdRef.current = identityId;
            setMeshcoreIdentityId(identityId);
            setConnection(identityId, {
              status: 'configured',
              connectionType: transportType === 'tcp' ? 'http' : transportType,
              myNodeNum: myNodeId,
            });
          }
          const promoteConfiguredOpenHop = (): void => {
            setState((prev) => ({
              ...prev,
              myNodeNum: myNodeId || prev.myNodeNum,
              status: 'configured',
              connectionLoss: false,
              serialNeedsReselect: false,
            }));
            meshcoreDeviceConfiguredRef.current = true;
            meshcoreEverConfiguredRef.current = true;
            if (identityId) {
              setConnection(identityId, {
                status: 'configured',
                connectionType: transportType === 'tcp' ? 'http' : transportType,
                myNodeNum: myNodeId,
              });
            }
          };
          await runWaitingUserTx();
          console.debug(
            '[useMeshcoreRuntime] OpenHop user-TX reopen — skip contacts dump after live send',
          );
          // OpenHop-accept + configured before intentional disconnect (quiet teardown).
          meshcoreTcpInitBurstCapturedRef.current = true;
          meshcoreTcpBridgeDeadRef.current = true;
          setMeshcoreTcpOpenHopDeadAccepted(true);
          promoteConfiguredOpenHop();
          void window.electronAPI.meshcore.tcp.disconnect().catch((e: unknown) => {
            console.debug(
              '[useMeshcoreRuntime] OpenHop user-TX reopen tcp.disconnect ' + errLikeToLogString(e),
            );
          });
          return;
        }

        // Show persisted contacts immediately while the radio contact dump runs over BLE.
        const dbCacheStart = performance.now();
        let dbCacheNodeCount = 0;
        if (driverStoreId) {
          try {
            const [rows, dbMsgs, savedNodes] = await Promise.all([
              window.electronAPI.db.getMeshcoreContacts(
                meshcoreDbIdentityId(meshcoreIdentityIdRef.current),
              ),
              loadMeshcoreMessagesForHydration(meshcoreDbIdentityId(meshcoreIdentityIdRef.current)),
              window.electronAPI.db.getNodes(),
            ]);
            const contactRows = rows as MeshcoreContactDbRow[];
            // The nodes applied below show nicknames, and applying them makes a mount load that
            // is still reading SQLite skip its own seeding, so the names have to be known here.
            seedMeshcoreContactNamesFromRows(contactRows, nicknameMapRef.current);
            registerMeshcorePubKeysFromContactDbRows(contactRows);
            copyMeshcorePubKeyRegistryToRefs(pubKeyMapRef.current, pubKeyPrefixMapRef.current);
            const mapped = repairMeshcoreHydratedMessages(
              mapMeshcoreDbRowsToChatMessages(dbMsgs),
              meshcoreRoomServerIdsFromContacts(contactRows),
              myNodeNumRef.current,
            );
            const cachedNodes = buildMeshcoreNodeMapFromDb(
              contactRows,
              savedNodes,
              mapped,
              myNodeNumRef.current,
            );
            dbCacheNodeCount = cachedNodes.size;
            meshcoreLastPersistedNodesRef.current = new Map(cachedNodes);
            applyMeshcoreNodesToUi(cachedNodes);
          } catch (e) {
            if (isMeshcoreSetupAbortError(e)) throw e;
            console.warn(
              'mcL1212 [useMeshcoreRuntime] initConn db cache hydrate failed ' +
                errLikeToLogString(e),
            );
          }
        }
        const dbCacheMs = Math.round(performance.now() - dbCacheStart);
        console.debug(
          `[useMeshcoreRuntime] initConn dbCache→UI ${dbCacheMs}ms (${dbCacheNodeCount} nodes)`,
        );

        // TCP: ConnectionDriver.discoverSelf already ran getSelfInfo — reuse to avoid a second
        // companion RPC that OpenHop often FINs after (Neal/Fuzzy).
        const reusedDiscoverSelf =
          sequentialRadioInit && meshcoreConnectTypeRef.current === 'tcp'
            ? takeMeshcoreDiscoverSelfCache(conn)
            : undefined;
        const rawInfo =
          reusedDiscoverSelf ??
          (sequentialRadioInit
            ? await awaitUnlessMeshcoreSetupCancelled(setupGen, conn.getSelfInfo(5000))
            : await parallelSelfInfoPromise!);
        const getSelfInfoMs = Math.round(performance.now() - getSelfInfoStart);
        console.debug(
          reusedDiscoverSelf
            ? `[useMeshcoreRuntime] initConn getSelfInfo ${getSelfInfoMs}ms (reused discoverSelf)`
            : `[useMeshcoreRuntime] initConn getSelfInfo ${getSelfInfoMs}ms`,
        );
        const info = enrichMeshCoreSelfInfo(rawInfo);
        const myNodeId = pubkeyToNodeId(info.publicKey);
        // Packet-log signing reads these refs; latch them before React flushes state.
        selfInfoRef.current = info;
        myNodeNumRef.current = myNodeId;
        setSelfInfo(info);
        setState((prev) => ({ ...prev, status: 'connected' }));
        // Different radio: drop retained chips before identity rebind so
        // reconcileRadioChatChannels cannot merge the previous radio's slots.
        if (shouldReplaceRetainedChannelList(channelListNodeIdRef.current, myNodeId)) {
          setChannels([]);
          setChannelListNodeId(null);
          channelListNodeIdRef.current = null;
          setRestoredChatChannels([]);
          setRestoredChannelKeyByIndex({});
        }
        persistMeshcoreSelfNodeId(myNodeId);
        void tryPersistMeshcorePublicKeyFromRadio(info.publicKey);
        const transportType = meshcoreConnectTypeRef.current;
        // Latch session readiness after self-info (reconnect / FIN races), but keep UI status at
        // `connected` until the contacts dump settles. Promoting `configured` early starts App
        // flood-advert, stats poll, and static-GPS writes that interleave with getContacts —
        // OpenHop then FINs mid-dump and meshcore.js Ok/Err listeners race (first-connect hang).
        const configureBeforeContactsDump = true;
        setState((prev) => ({
          ...prev,
          myNodeNum: myNodeId,
          status: 'connected',
          connectionLoss: false,
          serialNeedsReselect: false,
        }));
        meshcoreDeviceConfiguredRef.current = true;
        meshcoreEverConfiguredRef.current = true;
        if (getStoredMeshProtocol() === 'meshcore') {
          useDiagnosticsStore.getState().migrateForeignLoraFromZero(myNodeId);
        }

        const discovery = { myNodeNum: myNodeId, publicKey: info.publicKey };
        let identityId = opts?.driverIdentityId ?? null;
        if (identityId) {
          if (meshcoreIngressDetachRef.current) {
            meshcoreIngressDetachRef.current();
            meshcoreIngressDetachRef.current = null;
          }
          finalizeMeshcoreDriverIdentity(
            identityId,
            meshcoreTransportParams(transportType, {}),
            discovery,
          );
          meshcoreIdentityIdRef.current = identityId;
          setMeshcoreIdentityId(identityId);
        } else {
          if (meshcoreIngressDetachRef.current) {
            meshcoreIngressDetachRef.current();
          }
          // MeshCore protocol ingress owns every inbound push; companion RPCs
          // (stats, repeater admin) remain hook-owned request/response paths.
          const ingress = attachMeshcoreProtocolIngress(
            conn as unknown as Connection,
            transportType,
            {},
            discovery,
          );
          meshcoreIngressDetachRef.current = ingress.detach;
          identityId = ingress.identityId;
          meshcoreIdentityIdRef.current = identityId;
          setMeshcoreIdentityId(identityId);
        }
        if (meshcoreIngestDetachRef.current) {
          meshcoreIngestDetachRef.current();
        }
        if (meshcoreContactCapacityPushDetachRef.current) {
          meshcoreContactCapacityPushDetachRef.current();
        }
        if (identityId) {
          meshcoreIngestDetachRef.current = attachMeshcoreIngest(identityId, {
            onPathUpdated: handleMeshcorePathUpdatedFromIngest,
            rawPacketsForHopCorrelation: () => rawPacketsRef.current,
          });
          meshcoreContactCapacityPushDetachRef.current =
            attachMeshcoreContactCapacityPush(identityId);
          setConnection(identityId, {
            status: 'connected',
            connectionType: transportType === 'tcp' ? 'http' : transportType,
            myNodeNum: myNodeId,
          });
        }

        const promoteConfiguredAfterContactsDump = (): void => {
          setState((prev) => ({
            ...prev,
            myNodeNum: myNodeId,
            status: 'configured',
            connectionLoss: false,
            serialNeedsReselect: false,
          }));
          meshcoreDeviceConfiguredRef.current = true;
          meshcoreEverConfiguredRef.current = true;
          if (identityId) {
            setConnection(identityId, {
              status: 'configured',
              connectionType: transportType === 'tcp' ? 'http' : transportType,
              myNodeNum: myNodeId,
            });
          }
        };

        // OpenHop user TX: release waiters while the socket is still live — companions often
        // FIN immediately after getContacts. Await tracked sends before starting the dump.
        // (OpenHop user-TX reopen returns earlier via first-RPC path above.)
        // An auto-reconnect can find commands parked for such a reopen.
        if (transportType === 'tcp' && !meshcoreTcpBridgeDeadRef.current) {
          await runWaitingUserTx();
          await yieldToMeshcoreTcpUserTxSends();
        }
        /** Nothing answers on such a link: the setup ends, and a waiting command opens the next. */
        const isTcpLinkClosed = (): boolean =>
          meshcoreTcpBridgeDeadRef.current && !meshcoreTcpSocketOpenRef.current;

        // TCP: after session latch, peer FIN during contacts dump is tolerated (do not abort initConn).
        // Before latch (should not happen for TCP now), dead bridge still aborts.
        const assertInitConnStillLive = (): void => {
          if (meshcoreSetupGenerationRef.current !== setupGen) {
            throw new DOMException(MESHCORE_SETUP_ABORT_MESSAGE, 'AbortError');
          }
          if (transportType === 'tcp' && meshcoreDeviceConfiguredRef.current) {
            return;
          }
          const tcpBurstOk = transportType === 'tcp' && meshcoreTcpInitBurstCapturedRef.current;
          if (tcpBurstOk) return;
          if (transportType === 'tcp' && meshcoreTcpBridgeDeadRef.current) {
            throw new DOMException(MESHCORE_SETUP_ABORT_MESSAGE, 'AbortError');
          }
          if (transportType === 'tcp' && connRef.current !== conn) {
            throw new DOMException(MESHCORE_SETUP_ABORT_MESSAGE, 'AbortError');
          }
        };

        if (sequentialRadioInit) {
          getContactsStart = performance.now();
        }
        setMeshcoreRadioContactsLoaded(false);
        // TCP only: FIN during dump must not reconnect-loop (BLE/serial ignore this latch path).
        meshcoreTcpContactsDumpInFlightRef.current = transportType === 'tcp';
        let contactsRaw: MeshCoreContactRaw[] = [];
        let contactsDumpOk = false;
        let initOnRadioContactCount: number | null = null;
        try {
          contactsRaw = sequentialRadioInit
            ? await awaitUnlessMeshcoreSetupCancelled(
                setupGen,
                fetchMeshcoreContactsForInit(conn, initContactsOpts),
                isTcpLinkClosed,
              )
            : await parallelContactsPromise!;
          contactsDumpOk = true;
        } catch (e) {
          // Soft-fail is TCP OpenHop only — BLE/serial getContacts failures must abort.
          if (
            transportType === 'tcp' &&
            configureBeforeContactsDump &&
            meshcoreDeviceConfiguredRef.current &&
            meshcoreSetupGenerationRef.current === setupGen
          ) {
            meshcoreTcpBridgeDeadRef.current = true;
            console.warn(
              'mcL1213 [useMeshcoreRuntime] initConn getContacts failed after configured — keeping session ' +
                errLikeToLogString(e),
            );
            contactsRaw = [];
            contactsDumpOk = false;
          } else {
            throw e;
          }
        } finally {
          meshcoreTcpContactsDumpInFlightRef.current = false;
        }
        const getContactsMs = Math.round(performance.now() - getContactsStart);
        console.debug(
          `[useMeshcoreRuntime] initConn getContacts ${getContactsMs}ms (total ${Math.round(performance.now() - initConnPerfStart)}ms)`,
        );
        // Contact payload held (or dump soft-failed) — TCP peer FIN from here is non-fatal.
        if (transportType === 'tcp') {
          meshcoreTcpInitBurstCapturedRef.current = true;
        }
        // Fuzzy OpenHop: peer FIN often lands between getContacts resolve and contacts→UI —
        // abort before DB/UI work when burst was not yet captured (pre-TCP path above).
        assertInitConnStillLive();
        // Do not mark-all-off-radio + apply an empty dump on soft-fail — that would wipe the
        // dbCache→UI hydration shown before getContacts (SQLite contacts already on screen).
        let previousNodesBaseline = meshcorePreviousNodesBaselineForBuild();
        let newNodes = previousNodesBaseline;
        if (contactsDumpOk) {
          if (isCompleteMeshcoreContactList(contactsRaw)) {
            try {
              await window.electronAPI.db.markAllMeshcoreContactsOffRadio(
                meshcoreDbIdentityId(identityId),
              );
            } catch (e) {
              console.warn(
                'mcL1214 [useMeshcoreRuntime] initConn markAllMeshcoreContactsOffRadio failed ' +
                  errLikeToLogString(e),
              );
            }
          }
          assertInitConnStillLive();
          // At app start the mesh profiles can still be loading when the list is requested.
          const profileId = contactList.profileId ?? getMeshProfileState().activeProfileId;
          const contacts = await retryRadioRemoveDeletedContacts(conn, contactsRaw, {
            ...contactList,
            radioId: myNodeId,
            profileId,
          });
          assertInitConnStillLive();
          initOnRadioContactCount = contacts.length;
          setMeshcoreContactsForTelemetry(contacts);
          setMeshcoreRadioContactsLoaded(true);
          setMeshcorePubKeyHexByNodeId(mergeMeshcorePubKeyHexFromContacts(contacts, info));
          previousNodesBaseline = meshcorePreviousNodesBaselineForBuild();
          newNodes = await awaitUnlessMeshcoreSetupCancelled(
            setupGen,
            buildNodesFromContacts(contacts, profileId, {
              self: info,
              myNodeId,
              previousNodes: previousNodesBaseline,
              contactsFromRadio: true,
              deferDbMerge: true,
              deferPathHistory: true,
            }),
          );
          assertInitConnStillLive();
          applyMeshcoreNodesToUi(newNodes);
          if (identityId) {
            repairMeshcoreChannelSenderIdsInStore(identityId);
          }
          const contactsToUiMs = Math.round(performance.now() - initConnPerfStart);
          console.debug(
            `[useMeshcoreRuntime] initConn contacts→UI ${contactsToUiMs}ms (${newNodes.size} nodes)`,
          );
          void deferMeshcoreDbContactMerge(newNodes, previousNodesBaseline);
        } else {
          console.debug(
            '[useMeshcoreRuntime] initConn contacts dump soft-failed — preserving dbCache hydration',
          );
        }
        promoteConfiguredAfterContactsDump();
        assertInitConnStillLive();
        const tcpBurstDeadBridge = isMeshcoreTcpBurstDeadBridge({
          transportType,
          burstCaptured: meshcoreTcpInitBurstCapturedRef.current,
          bridgeDead: meshcoreTcpBridgeDeadRef.current,
        });

        if (sequentialRadioInit) {
          const skipChannelsForDeadBurst = isMeshcoreTcpBurstDeadBridge({
            transportType,
            burstCaptured: meshcoreTcpInitBurstCapturedRef.current,
            bridgeDead: meshcoreTcpBridgeDeadRef.current,
          });
          if (skipChannelsForDeadBurst) {
            console.debug(
              '[useMeshcoreRuntime] initConn getChannels skipped (TCP burst-complete, bridge dead)',
            );
          } else {
            assertInitConnStillLive();
            const getChannelsStart = performance.now();
            try {
              // Race: peer FIN after burst must not hang getChannels until MESHCORE_INIT_TIMEOUT.
              const assertCurrent = () => {
                if (meshcoreSetupGenerationRef.current !== setupGen) {
                  throw new DOMException(MESHCORE_SETUP_ABORT_MESSAGE, 'AbortError');
                }
              };
              const channelsWork = fetchMeshcoreInitChannels(conn, {
                isCancelled: () => meshcoreSetupGenerationRef.current !== setupGen,
                assertCurrent,
                sdkRead: () =>
                  withTimeout(conn.getChannels(), MESHCORE_INIT_TIMEOUT_MS, 'getChannels'),
              });
              const channelDump = await awaitUnlessMeshcoreSetupCancelled(
                setupGen,
                (async () => {
                  let settled = false;
                  const deadWatch =
                    transportType === 'tcp'
                      ? new Promise<never>((_, reject) => {
                          const id = setInterval(() => {
                            if (
                              settled ||
                              !isMeshcoreTcpBurstDeadBridge({
                                transportType,
                                burstCaptured: meshcoreTcpInitBurstCapturedRef.current,
                                bridgeDead: meshcoreTcpBridgeDeadRef.current,
                              })
                            ) {
                              return;
                            }
                            clearInterval(id);
                            reject(new Error('meshcore:tcp-write: no active socket'));
                          }, 20);
                          // Attach .catch before finally cleanup so a losing race rejection
                          // cannot become an unhandled rejection after Promise.race settles.
                          void channelsWork
                            .catch((e: unknown) => {
                              console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);
                            })
                            .finally(() => {
                              settled = true;
                              clearInterval(id);
                            });
                        })
                      : null;
                  return deadWatch
                    ? await Promise.race([channelsWork, deadWatch])
                    : await channelsWork;
                })(),
              );
              setChannels((previous) => reconcileRadioChatChannels(previous, channelDump.channels));
              setChannelDumpComplete(channelDump.complete);
              setChannelDumpSendReady(channelDump.sendReady);
              if (channelDump.complete || channelDump.channels.length > 0) {
                setChannelDumpReady(true);
              }
              if (myNodeId > 0) {
                setChannelListNodeId(myNodeId);
                channelListNodeIdRef.current = myNodeId;
              }
              const getChannelsMs = Math.round(performance.now() - getChannelsStart);
              console.debug(
                `[useMeshcoreRuntime] initConn getChannels ${getChannelsMs}ms (${channelDump.channels.length} channels)`,
              );
            } catch (e) {
              if (isMeshcoreSetupAbortError(e)) throw e;
              // Burst already held: soft-skip channels on dead bridge rather than abort configured.
              if (meshcoreTcpInitBurstCapturedRef.current && isMeshcoreTcpTransportDeadError(e)) {
                meshcoreTcpBridgeDeadRef.current = true;
                if (
                  shouldDeferMeshcoreTcpReconnectAfterBurst({
                    burstCaptured: true,
                    everConfigured: meshcoreEverConfiguredRef.current,
                    deviceConfigured: meshcoreDeviceConfiguredRef.current,
                    initConnInFlight: meshcoreInitConnInFlightRef.current,
                  })
                ) {
                  meshcoreDeferredReconnectRef.current = true;
                }
                console.warn(
                  'mcL1215 [useMeshcoreRuntime] getChannels skipped after TCP burst (bridge dead) ' +
                    errLikeToLogString(e),
                );
              } else {
                rethrowMeshcoreSetupAbortFromTcpDead(e);
                console.warn(
                  'mcL1216 [useMeshcoreRuntime] getChannels error ' + errLikeToLogString(e),
                );
                assertInitConnStillLive();
              }
            }
          }
        } else {
          // BLE / parallel init: dump channels only after contacts→UI, before waiting-messages /
          // deviceQuery. Prefer indexed reads (SDK getChannels truncates on concurrent Err).
          assertInitConnStillLive();
          const getChannelsStart = performance.now();
          try {
            const assertCurrent = () => {
              if (meshcoreSetupGenerationRef.current !== setupGen) {
                throw new DOMException(MESHCORE_SETUP_ABORT_MESSAGE, 'AbortError');
              }
            };
            const channelDump = await awaitUnlessMeshcoreSetupCancelled(
              setupGen,
              fetchMeshcoreInitChannels(conn, {
                isCancelled: () => meshcoreSetupGenerationRef.current !== setupGen,
                assertCurrent,
                sdkRead: () =>
                  withTimeout(conn.getChannels(), MESHCORE_INIT_TIMEOUT_MS, 'getChannels'),
              }),
            );
            setChannels((previous) => reconcileRadioChatChannels(previous, channelDump.channels));
            setChannelDumpComplete(channelDump.complete);
            setChannelDumpSendReady(channelDump.sendReady);
            if (channelDump.complete || channelDump.channels.length > 0) {
              setChannelDumpReady(true);
            }
            if (myNodeId > 0) {
              setChannelListNodeId(myNodeId);
              channelListNodeIdRef.current = myNodeId;
            }
            const getChannelsMs = Math.round(performance.now() - getChannelsStart);
            console.debug(
              `[useMeshcoreRuntime] initConn getChannels ${getChannelsMs}ms (${channelDump.channels.length} channels)`,
            );
          } catch (e) {
            if (isMeshcoreSetupAbortError(e)) throw e;
            console.warn('mcL1210 [useMeshcoreRuntime] getChannels error ' + errLikeToLogString(e));
            assertInitConnStillLive();
          }
        }

        assertInitConnStillLive();
        // Room auto-login after the channel dump so login RPCs cannot truncate getChannels /
        // indexed reads. TCP also needs a live bridge after the post-configure dump.
        initChannelsReadyRef.current = true;
        if (transportType !== 'tcp') {
          triggerRoomAutoLoginRef.current();
        } else if (configureBeforeContactsDump) {
          if (!tcpBurstDeadBridge && !meshcoreTcpBridgeDeadRef.current) {
            triggerRoomAutoLoginRef.current();
          } else {
            console.debug(
              '[useMeshcoreRuntime] initConn skip room auto-login (TCP post-configure dump, bridge dead)',
            );
          }
        }

        // Await MsgWaiting drain before post-init side effects so syncDeviceTime / autoadd /
        // MQTT export cannot contend with syncNextMessage on the companion TCP/RF lane.
        const runPostConnectSelfTelemetryIfReady = async (): Promise<void> => {
          await awaitMeshcoreWaitingMessagesDrainIdle(
            () => waitingMessagesDrainBusyRef.current,
            MESHCORE_POST_CONNECT_SELF_TELEMETRY_DRAIN_WAIT_MS,
          );
          if (meshcoreSetupGenerationRef.current !== setupGen || connRef.current !== conn) {
            return;
          }
          if (
            waitingMessagesCountRef.current > 0 ||
            shouldRunMeshcoreWaitingMessagesPeriodicPoll(waitingMessagesCountRef.current)
          ) {
            console.debug(
              '[useMeshcoreRuntime] post-connect self telemetry skipped (waiting messages pending)',
            );
            return;
          }
          if (waitingMessagesDrainBusyRef.current) {
            console.debug(
              '[useMeshcoreRuntime] post-connect self telemetry skipped (waiting-message drain still busy)',
            );
            return;
          }
          const telemetryTimeoutMs =
            transportType === 'tcp' ? MESHCORE_POST_CONNECT_SELF_TELEMETRY_TIMEOUT_MS : undefined;
          await requestSelfTelemetryMeshCoreRef
            .current({ timeoutMs: telemetryTimeoutMs })
            .catch((e: unknown) => {
              if (isMeshcoreTcpTransportDeadError(e) || isMeshcoreSetupAbortError(e)) return;
              console.debug(
                '[useMeshcoreRuntime] post-connect self telemetry ' + errLikeToLogString(e),
              );
            });
        };

        let proactiveWaitingDrainTransportDead = false;
        try {
          const proactiveDrainResult = isTcpLinkClosed()
            ? undefined
            : await processWaitingMessagesRef.current?.({ showSyncBanner: false });
          // Silent incremental path returns transport-dead without throwing — do not rely on
          // waitingMessagesCountRef (state commit) to decide the drain-only reopen.
          if (proactiveDrainResult === 'transport-dead') {
            proactiveWaitingDrainTransportDead = true;
          }
        } catch (e: unknown) {
          console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);

          logMeshcoreWaitingMessagesDrainError(
            'initConn: proactive getWaitingMessages failed',
            e,
            false,
          );
          if (
            transportType === 'tcp' &&
            (isMeshcoreTcpTransportDeadError(e) || isMeshcoreWaitingMessagesTransportDeadError(e))
          ) {
            proactiveWaitingDrainTransportDead = true;
            // Fail open to Sync now when TCP died before a queue depth was known.
            setWaitingMessagesCount((n) => (n > 0 ? n : 1));
          }
        }

        let connectedCompanionProtocolVersion: number | null = null;
        const skipTcpSocketWork = isMeshcoreTcpBurstDeadBridge({
          transportType,
          burstCaptured: meshcoreTcpInitBurstCapturedRef.current,
          bridgeDead: meshcoreTcpBridgeDeadRef.current,
        });

        if (!skipTcpSocketWork) {
          // Re-resolve map/App GPS after the node store picks up getSelfInfo advert coords (same tick as setNodes is too early).
          requestAnimationFrame(() => {
            queueMicrotask(() => {
              if (meshcoreSetupGenerationRef.current !== setupGen || connRef.current !== conn) {
                return;
              }
              void refreshOurPositionMeshCoreRef.current().catch((e: unknown) => {
                if (isMeshcoreTcpTransportDeadError(e) || isMeshcoreSetupAbortError(e)) return;
                console.debug(
                  '[useMeshcoreRuntime] post-connect refreshOurPosition ' + errLikeToLogString(e),
                );
              });
            });
          });

          // Post-init side-effects — run sequentially to avoid shared Ok/Err listener races
          // with user-initiated commands (e.g. config import right after connect).
          assertInitConnStillLive();
          // Apply saved manual contacts preference
          try {
            const savedManual = localStorage.getItem(MANUAL_CONTACTS_KEY) === 'true';
            if (savedManual) {
              await awaitUnlessMeshcoreSetupCancelled(
                setupGen,
                limitMeshcoreSetupReply(conn.setManualAddContacts(), 'setManualAddContacts'),
              );
            }
          } catch (e) {
            if (isMeshcoreSetupAbortError(e)) throw e;
            rethrowMeshcoreSetupAbortFromTcpDead(e);
            console.warn(
              'mcL1217 [useMeshcoreRuntime] setManualAddContacts (init) error ' +
                errLikeToLogString(e),
            );
          }

          await awaitUnlessMeshcoreSetupCancelled(
            setupGen,
            limitMeshcoreSetupReply(conn.syncDeviceTime(), 'syncDeviceTime').catch((e: unknown) => {
              rethrowMeshcoreSetupAbortFromTcpDead(e);
              console.warn(
                'mcL1218 [useMeshcoreRuntime] syncDeviceTime error ' + errLikeToLogString(e),
              );
            }),
          );
          await awaitUnlessMeshcoreSetupCancelled(
            setupGen,
            limitMeshcoreSetupReply(conn.getBatteryVoltage(), 'getBatteryVoltage')
              .then(({ batteryMilliVolts }) => {
                setSelfInfo((prev) => (prev ? { ...prev, batteryMilliVolts } : prev));
              })
              .catch((e: unknown) => {
                rethrowMeshcoreSetupAbortFromTcpDead(e);
                console.warn(
                  'mcL1219 [useMeshcoreRuntime] getBatteryVoltage error ' + errLikeToLogString(e),
                );
              }),
          );

          try {
            await awaitUnlessMeshcoreSetupCancelled(setupGen, refreshMeshcoreAutoaddFromDevice());
          } catch (e) {
            if (isMeshcoreSetupAbortError(e)) throw e;
            rethrowMeshcoreSetupAbortFromTcpDead(e);
            console.warn(
              'mcL1220 [useMeshcoreRuntime] refreshMeshcoreAutoaddFromDevice error ' +
                errLikeToLogString(e),
            );
          }

          try {
            const floodHashtag = readMeshcoreFloodScopeHashtagSetting();
            if (floodHashtag || hasPendingMeshcoreFloodScopeRestore()) {
              await awaitUnlessMeshcoreSetupCancelled(
                setupGen,
                limitMeshcoreSetupReply(
                  applyMeshcoreFloodScope(conn, floodHashtag),
                  'applyMeshcoreFloodScope',
                ),
              );
              clearPendingMeshcoreFloodScopeRestores();
            }
          } catch (e) {
            if (isMeshcoreSetupAbortError(e)) throw e;
            rethrowMeshcoreSetupAbortFromTcpDead(e);
            console.warn(
              'mcL1221 [useMeshcoreRuntime] initConn reapply flood scope failed ' +
                errLikeToLogString(e),
            );
          }

          try {
            const deviceInfo = await awaitUnlessMeshcoreSetupCancelled(
              setupGen,
              limitMeshcoreSetupReply(
                conn.deviceQuery(MESHCORE_DEVICE_QUERY_APP_VER),
                'deviceQuery',
              ),
            );
            const pathFields = parsePathHashModeFromDeviceQuery(deviceInfo);
            if (isMeshcorePathHashMode(pathFields.pathHashMode)) {
              meshcoreDeviceReportedPathHashModeRef.current = true;
            }
            setMeshcoreRadioMaxContacts(meshcoreMaxContactsFromDeviceQuery(deviceInfo));
            setState((prev) => {
              const next = { ...prev };
              if (deviceInfo?.firmware_build_date) {
                next.firmwareVersion = deviceInfo.firmware_build_date;
              }
              if (pathFields.firmwareVersion) {
                next.firmwareVersion = pathFields.firmwareVersion;
              }
              const mm =
                pathFields.manufacturerModel ??
                meshcoreManufacturerModelFromDeviceQuery(deviceInfo);
              if (mm) {
                next.manufacturerModel = mm;
              }
              if (isMeshcorePathHashMode(pathFields.pathHashMode)) {
                next.pathHashMode = pathFields.pathHashMode;
              }
              const ver = meshcoreCompanionProtocolVersionFromDeviceQuery(deviceInfo);
              if (ver !== null) next.companionProtocolVersion = ver;
              return next;
            });
            connectedCompanionProtocolVersion =
              meshcoreCompanionProtocolVersionFromDeviceQuery(deviceInfo);

            // Companion is source of truth on connect — do not push App settings onto the radio.
            // Sync UI preference FROM the device so a stamped default (1-byte) cannot fight MeshCore app.
            try {
              if (isMeshcorePathHashMode(pathFields.pathHashMode)) {
                mergeAppSetting(
                  'meshcorePathHashMode',
                  pathFields.pathHashMode,
                  'initConn adopt pathHashMode from radio',
                );
              }
            } catch (e) {
              if (isMeshcoreSetupAbortError(e)) throw e;
              console.warn(
                'mcL1222 [useMeshcoreRuntime] initConn adopt path hash mode failed ' +
                  errLikeToLogString(e),
              );
            }
          } catch (e) {
            console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);
            if (isMeshcoreSetupAbortError(e)) throw e;
            rethrowMeshcoreSetupAbortFromTcpDead(e);
            // A previous radio's table size must not drive this radio's capacity checks.
            setMeshcoreRadioMaxContacts(null);
          }

          try {
            await loadMeshcoreDefaultFloodScopeForConnection(
              conn,
              isMeshcoreDefaultFloodScopeSupported(connectedCompanionProtocolVersion),
              meshcoreDefaultFloodScopeVerificationRef.current,
              () => meshcoreSetupGenerationRef.current === setupGen && connRef.current === conn,
              () =>
                awaitUnlessMeshcoreSetupCancelled(setupGen, readMeshcoreDefaultFloodScope(conn)),
              setState,
            );
          } catch (e) {
            if (isMeshcoreSetupAbortError(e)) throw e;
            rethrowMeshcoreSetupAbortFromTcpDead(e);
            console.warn(
              'mcL1661 [useMeshcoreRuntime] initConn read default flood scope failed ' +
                errLikeToLogString(e),
            );
          }

          // MQTT private key export runs after other init RPCs to avoid meshcore.js listener races
          // (BLE init RPCs must complete before key export).
          try {
            await awaitUnlessMeshcoreSetupCancelled(
              setupGen,
              exportAndPersistMeshcoreMqttIdentity(conn, info.publicKey, transportType),
            );
          } catch (e) {
            if (isMeshcoreSetupAbortError(e)) throw e;
            rethrowMeshcoreSetupAbortFromTcpDead(e);
            console.warn(
              'mcL1223 [useMeshcoreRuntime] initConn MQTT identity export failed ' +
                errLikeToLogString(e),
            );
          }
          assertInitConnStillLive();
          maybeAutoLaunchMeshcoreMqttAfterIdentity();

          // meshcore.js treats any Err as an export failure, including a rejection of self
          // telemetry. Start telemetry only after export settles, without holding up connect.
          void runPostConnectSelfTelemetryIfReady();

          // After deviceQuery so the radio's real table size is known; after init RPCs so the
          // offload's removeContact loop does not race the setup sequence.
          if (initOnRadioContactCount !== null) {
            maybeRequestMeshcoreAutoOffloadForCount(
              initOnRadioContactCount,
              isCompleteMeshcoreContactList(contactsRaw),
            );
          }

          // Messages often land during post-init (autoadd / time sync). pyMC TCP may not push
          // event 131, so run one follow-up silent drain after the companion lane is free.
          scheduleMeshcoreWaitingMessagesDrain(
            async () => {
              try {
                await processWaitingMessagesRef.current?.({ showSyncBanner: false });
              } catch (e: unknown) {
                console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);

                logMeshcoreWaitingMessagesDrainError(
                  'initConn: post-init follow-up getWaitingMessages failed',
                  e,
                  false,
                );
              }
            },
            {
              isMounted: () => meshcoreHookMountedRef.current,
              onDeferredChange: setWaitingMessagesDrainDeferred,
            },
          );

          // Periodic safety-net poll in case the device never re-sends event 131.
          // Tick at the base interval; gate with circuit-open stretch via last-run timestamp.
          if (meshcoreWaitingMessagesPollRef.current)
            clearInterval(meshcoreWaitingMessagesPollRef.current);
          let lastPeriodicWaitingMessagesDrainAt = Date.now();
          meshcoreWaitingMessagesPollRef.current = setInterval(() => {
            if (!meshcoreHookMountedRef.current) return;
            if (!shouldRunMeshcoreWaitingMessagesPeriodicPoll(waitingMessagesCountRef.current)) {
              return;
            }
            const now = Date.now();
            if (!meshcoreWaitingMessagesPeriodicPollDue(lastPeriodicWaitingMessagesDrainAt, now)) {
              return;
            }
            lastPeriodicWaitingMessagesDrainAt = now;
            scheduleMeshcoreWaitingMessagesDrain(
              async () => {
                try {
                  await processWaitingMessagesRef.current?.({ showSyncBanner: false });
                } catch (e: unknown) {
                  console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);

                  logMeshcoreWaitingMessagesDrainError(
                    'periodic getWaitingMessages failed',
                    e,
                    false,
                  );
                }
              },
              {
                isMounted: () => meshcoreHookMountedRef.current,
                onDeferredChange: setWaitingMessagesDrainDeferred,
              },
            );
          }, MESHCORE_WAITING_MESSAGES_POLL_MS);

          meshcoreRoomReconnectSyncRef.current();
        } else {
          console.debug(
            '[useMeshcoreRuntime] initConn TCP burst-complete with dead bridge — skip post-connect RPCs',
          );
          // Do not auto-launch MQTT here: identity export was skipped with the dead bridge.
          // Reconnect's full init will export JWT then call maybeAutoLaunchMeshcoreMqttAfterIdentity.

          // MsgWaiting may still sit on the companion after peer FIN. After initConn clears
          // inFlight, reopen once for a drain-only window (same path as OpenHop user TX).
          const needsDeadBridgeDrain =
            proactiveWaitingDrainTransportDead || waitingMessagesCountRef.current > 0;
          if (needsDeadBridgeDrain) {
            const setupGenAtDeadBridge = setupGen;
            queueMicrotask(() => {
              void (async () => {
                // Yield so initConn's finally can clear meshcoreInitConnInFlightRef.
                await Promise.resolve();
                await Promise.resolve();
                if (meshcoreSetupGenerationRef.current !== setupGenAtDeadBridge) return;
                if (meshcoreExplicitDisconnectRef.current) return;
                if (!isMeshcoreTcpOpenHopDeadAccepted() && !meshcoreTcpBridgeDeadRef.current) {
                  return;
                }
                const runTx = runMeshcoreUserTxWithLiveTcpRef.current;
                if (!runTx) {
                  setWaitingMessagesCount((n) => (n > 0 ? n : 1));
                  return;
                }
                try {
                  console.debug(
                    '[useMeshcoreRuntime] TCP dead-bridge — OpenHop drain-only reopen for MsgWaiting',
                  );
                  // Resolve the drain after reopen so we use the new attach's processWaitingMessages
                  // (bound to the live conn), not the retired pre-FIN closure.
                  await runTx(
                    async () => {
                      const drain = processWaitingMessagesRef.current;
                      if (!drain) {
                        setWaitingMessagesCount((n) => (n > 0 ? n : 1));
                        return;
                      }
                      await drain({ showSyncBanner: false, incrementalOnly: true });
                    },
                    { noTimeLimit: true },
                  );
                } catch (e: unknown) {
                  console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);
                  logMeshcoreWaitingMessagesDrainError(
                    'initConn: dead-bridge MsgWaiting reopen failed',
                    e,
                    false,
                  );
                  setWaitingMessagesCount((n) => (n > 0 ? n : 1));
                }
              })();
            });
          }
        }
        meshcoreEverConfiguredRef.current = true;
      } finally {
        configureStallWatchdog.stop();
        if (meshcoreInitConnInFlightSetupGenRef.current === setupGen) {
          meshcoreInitConnInFlightRef.current = false;
          meshcoreInitConnInFlightSetupGenRef.current = null;
        }
      }
    },
    [
      awaitUnlessMeshcoreSetupCancelled,
      applyMeshcoreNodesToUi,
      buildNodesFromContacts,
      hydrateMeshcoreDbMessagesInBackground,
      registerMeshcoreDeviceInfoHandler,
      deferMeshcoreDbContactMerge,
      handleMeshcorePathUpdatedFromIngest,
      maybeAutoLaunchMeshcoreMqttAfterIdentity,
      meshcorePreviousNodesBaselineForBuild,
      observeMeshcoreSetupAbort,
      refreshMeshcoreAutoaddFromDevice,
      resolveMeshcoreStoreIdentityId,
      setupEventListeners,
    ],
  );

  /** Resolves to false when a cancel or a newer connect came first. The caller must stop then. */
  const prepareRfConnect = useCallback(
    async (
      type: 'ble' | 'serial' | 'tcp',
      opts?: { preserveReconnectState?: boolean; openHopUserTxReopen?: boolean },
    ): Promise<boolean> => {
      // Always bump: abort in-flight initConn/attach when another connect supersedes
      // (BLE auto-connect vs manual TCP race — openMeshCoreTransport can leave a live
      // meshcore:tcp socket before attachRfSession sets driverConnected).
      meshcoreSetupGenerationRef.current += 1;
      if (opts?.openHopUserTxReopen) {
        // Null when the reopen before this one failed. It is still the same session then.
        meshcoreReopeningIdentityRef.current =
          meshcoreIdentityIdRef.current ?? meshcoreReopeningIdentityRef.current;
      } else {
        meshcoreReopeningIdentityRef.current = null;
      }
      if (!opts?.preserveReconnectState) {
        meshcoreConnectRequestRef.current += 1;
        if (!opts?.openHopUserTxReopen) {
          meshcoreRadioSessionRef.current += 1;
          // An OpenHop send may still be reopening the old link. This connect is not that reopen.
          meshcoreOpenHopUserTxReopenInFlightRef.current = false;
          endWaitingMeshcoreUserTx();
        }
        meshcoreWaitingConnectRequestRef.current = meshcoreConnectRequestRef.current;
      }
      const connectRequest = meshcoreConnectRequestRef.current;
      const isReplaced = (): boolean => {
        if (meshcoreConnectRequestRef.current === connectRequest) return false;
        console.debug('[useMeshcoreRuntime] connect replaced while the older radio was closing');
        return true;
      };
      radioChatSyncInFlightRef.current = null;
      resetMeshcoreWaitingMessagesDrainSchedule();
      resetMeshcoreRepeaterRpcInFlightOnDisconnect();
      setMeshcoreRepeaterRpcPending(new Map());
      repeaterCommandServiceRef.current?.cancelPending();
      resetMeshcoreRoomAutoLoginSingleFlight();
      if (!(meshcoreOpenHopUserTxReopenInFlightRef.current && type === 'tcp')) {
        meshcoreClearAllRoomSessions();
      }
      // Owner-info cache is connection-scoped; a new prepare replaces the session.
      setMeshcoreOwnerInfo(new Map());
      meshcoreOwnerInfoRef.current.clear();
      meshcoreOwnerInfoInFlightRef.current.clear();
      meshcoreOwnerInfoCacheGenRef.current = -1;
      meshcoreOwnerInfoCacheIdentityRef.current = null;
      setMeshcoreAnonBasic(new Map());
      meshcoreAnonBasicRef.current.clear();
      meshcoreAnonBasicInFlightRef.current.clear();
      meshcoreAnonBasicCacheGenRef.current = -1;
      meshcoreAnonBasicCacheIdentityRef.current = null;
      // Drop prior radio's session GPS before opening a (possibly different) transport.
      clearRadioSelfPosition('meshcore');
      refreshOurPositionGenerationRef.current += 1;
      const handleBleSupersede = (): void => {
        if (!bleConnectInProgressRef.current) return;
        // Any new connect (BLE or not) supersedes the in-flight BLE attempt and owns cleanup.
        console.debug('[useMeshcoreRuntime] prepareRfConnect BLE superseding in-flight connect');
        bleConnectInProgressRef.current = false;
        meshcoreDeferredReconnectRef.current = false;
      };
      handleBleSupersede();
      // BLE: keep sticky suppress MAC so Meshtastic NodeDB cannot revive the companion ghost
      // during the open gap. Non-BLE: drop suppress entirely (no MAC-derived ghost risk).
      preserveOrClearMeshcoreBleSuppression(
        type === 'ble',
        resolveLastBlePeripheralId('meshcore') ?? null,
      );
      // Prefer pending (set right after openMeshCoreTransport) so a mid-open supersede can
      // disconnect the driver before attachRfSession latches driverConnected.
      const teardownPreviousTransport = async (): Promise<void> => {
        stopMeshcoreSerialWatchdog();
        const driverIdentity =
          meshcorePendingDriverIdentityRef.current ??
          (meshcoreDriverConnectedRef.current ? meshcoreIdentityIdRef.current : null);
        const staleConn = connRef.current;
        connRef.current = null;
        if (driverIdentity) {
          meshcoreDriverConnectedRef.current = false;
          meshcorePendingDriverIdentityRef.current = null;
          void teardownMeshcoreConnEventListeners({
            driverDisconnect: false,
            driverIdentityId: driverIdentity,
          });
          await connectionDriver.disconnect(driverIdentity).catch((e: unknown) => {
            console.debug(
              '[useMeshcoreRuntime] prepareRfConnect driver disconnect ' + errLikeToLogString(e),
            );
          });
          return;
        }
        if (!staleConn) return;
        void teardownMeshcoreConnEventListeners({ driverDisconnect: false });
        await staleConn.close().catch((e: unknown) => {
          console.debug('[useMeshcoreRuntime] prepareRfConnect close ' + errLikeToLogString(e));
        });
      };
      await teardownPreviousTransport();
      // Closing can take seconds. A newer connect can be opening one of the sockets closed below.
      if (isReplaced()) return false;
      // Always clear the main-process TCP bridge. openMeshCoreTransport can leave
      // meshcoreTcpSocket live while driverConnected/connRef are still unset — a racing
      // BLE prepare used to orphan that socket and let TCP init continue with connectType=ble.
      await window.electronAPI.meshcore.tcp.disconnect().catch((e: unknown) => {
        console.debug(
          '[useMeshcoreRuntime] prepareRfConnect tcp.disconnect ' + errLikeToLogString(e),
        );
      });
      await window.electronAPI.meshcore.ws.disconnect().catch((e: unknown) => {
        console.debug(
          '[useMeshcoreRuntime] prepareRfConnect ws.disconnect ' + errLikeToLogString(e),
        );
      });
      if (isReplaced()) return false;
      meshcoreConnectTypeRef.current = type;
      // Manual / new connect: drop prior-session params so mid-open loss cannot rehydrate
      // stale BLE and prepareRfConnect(ble) while TCP is still opening (Mac race after race-fix).
      if (!opts?.preserveReconnectState) {
        meshcoreConnectionParamsRef.current = null;
      }
      // Release superseded initConn for all RF transports (not TCP-only) so stats/GPS gates
      // and reconnect deferral cannot stick after BLE/serial prepare aborts a prior open.
      meshcoreInitConnInFlightRef.current = false;
      meshcoreInitConnInFlightSetupGenRef.current = null;
      // OpenHop dead-bridge latch can outlive a TCP session — clear on every prepare so
      // BLE/serial opens do not inherit a stale "accepted dead bridge" TX path.
      meshcoreTcpBridgeDeadRef.current = false;
      meshcoreTcpSocketOpenRef.current = type === 'tcp';
      setWebSocketClosed(false);
      setMeshcoreTcpOpenHopDeadAccepted(false);
      forgetMeshcoreTcpUserTxSends();
      if (type === 'tcp') {
        meshcoreTcpInitBurstCapturedRef.current = false;
        meshcoreTcpContactsDumpInFlightRef.current = false;
        if (!opts?.preserveReconnectState) {
          meshcoreDeferredReconnectRef.current = false;
        }
      }
      // Manual / new connect cancels background serial rediscovery.
      if (!opts?.preserveReconnectState) {
        serialRediscoveryStopRef.current?.();
        serialRediscoveryStopRef.current = null;
      }
      // OpenHop chat reopen: keep configured UI (do not flash connecting / wipe myNodeNum).
      // Full connect/reconnect still uses status=connecting below.
      if (meshcoreOpenHopUserTxReopenInFlightRef.current && type === 'tcp') {
        setState((s) => ({
          ...s,
          connectionType: 'http',
          connectionLoss: false,
          serialNeedsReselect: false,
          firmwareVersion: undefined,
        }));
      } else {
        // Keep pathHashMode so the adopt effect can compare prior vs radio mode and clear
        // path history only when the companion width actually changes (not on every reconnect).
        // Reconnect preserve keeps connectionLoss armed (MeshCom / ops-alert latch parity).
        setState((s) => ({
          status: opts?.preserveReconnectState ? 'reconnecting' : 'connecting',
          myNodeNum: 0,
          connectionType: type === 'tcp' ? 'http' : type,
          connectionLoss: opts?.preserveReconnectState === true,
          serialNeedsReselect: false,
          firmwareVersion: undefined,
          ...(isMeshcorePathHashMode(s.pathHashMode) ? { pathHashMode: s.pathHashMode } : {}),
        }));
      }
      meshcoreDeviceConfiguredRef.current = false;
      initChannelsReadyRef.current = false;
      // Same-session OpenHop user-TX reopen skips the channel dump. Keep the prior
      // readiness so Chat does not stay read-only after a DM or channel send.
      const openHopQuietReopen = meshcoreOpenHopUserTxReopenInFlightRef.current && type === 'tcp';
      if (!openHopQuietReopen) {
        setChannelDumpReady(false);
        setChannelDumpComplete(false);
        setChannelDumpSendReady(false);
      }
      // Drop deferred auto-login from the prior session so it cannot fire mid channel dump.
      if (roomAutoLoginRetryTimerRef.current) {
        clearTimeout(roomAutoLoginRetryTimerRef.current);
        roomAutoLoginRetryTimerRef.current = null;
      }
      if (type === 'ble') bleConnectInProgressRef.current = true;
      meshcoreExplicitDisconnectRef.current = false;
      if (!opts?.preserveReconnectState) {
        meshcoreConnectRequestRef.current += 1;
        meshcoreReconnectAttemptRef.current = 0;
        meshcoreIsReconnectingRef.current = false;
        meshcoreRfReconnectRef.current.cancel();
        meshcoreReconnectGenerationRef.current = meshcoreRfReconnectRef.current.generation;
        meshcoreBleReconnectExhaustedRef.current.clear();
      }
      return true;
    },
    [stopMeshcoreSerialWatchdog, teardownMeshcoreConnEventListeners],
  );

  const attachRfSession = useCallback(
    async (
      driverIdentityId: string,
      type: 'ble' | 'serial' | 'tcp',
      transportId?: string,
    ): Promise<void> => {
      const setupGen = meshcoreSetupGenerationRef.current;
      meshcoreDriverConnectedRef.current = true;
      meshcorePendingDriverIdentityRef.current = driverIdentityId;
      // The identity's first slot can still be a replaced attempt that has not been released yet.
      const handle = transportId
        ? connectionDriver.getSlot(transportId)?.handle
        : connectionDriver.getHandle(driverIdentityId);
      const conn = (handle ?? null) as MeshCoreConnection | null;
      if (!conn) {
        throw new Error(
          '[useMeshcoreRuntime] attachRfSession: ConnectionDriver returned no handle',
        );
      }
      if (meshcoreSetupGenerationRef.current !== setupGen) {
        meshcoreDriverConnectedRef.current = false;
        await connectionDriver.disconnect(driverIdentityId).catch((e: unknown) => {
          console.debug(
            '[useMeshcoreRuntime] attachRfSession abort disconnect ' + errLikeToLogString(e),
          );
        });
        throw new DOMException(MESHCORE_SETUP_ABORT_MESSAGE, 'AbortError');
      }
      connRef.current = conn;
      meshcoreConnEventListenersTeardownRef.current?.();
      meshcoreConnEventListenersTeardownRef.current = setupEventListeners(conn);
      await initConn(conn, setupGen, { driverIdentityId });
      if (type === 'serial') {
        if (meshcoreConnectionParamsRef.current) {
          meshcoreConnectionParamsRef.current.serialPort =
            getSerialPortFromMeshcoreConnection(conn);
        }
        startMeshcoreSerialWatchdog(conn);
        if (isSerialPostWakeUntrusted()) {
          const probeConn = conn;
          const probeSetupGen = setupGen;
          void runSerialDeliveryProbe('meshcore', () => probeConn.getSelfInfo(5000), {
            isCurrent: () =>
              meshcoreSetupGenerationRef.current === probeSetupGen && connRef.current === probeConn,
          }).then((result) => {
            if (
              result === 'failed' &&
              meshcoreSetupGenerationRef.current === probeSetupGen &&
              connRef.current === probeConn
            ) {
              handleMeshcoreConnectionLostRef.current();
            }
          });
        }
        const portId = localStorage.getItem(LAST_SERIAL_PORT_KEY);
        const nodeName = selfInfoRef.current?.name?.trim() || null;
        if (portId && nodeName) {
          try {
            const key = 'mesh-client:serialPortNodeNames';
            const cache =
              parseStoredJson<Record<string, string>>(
                localStorage.getItem(key),
                'useMeshcoreRuntime serialPortNodeNames cache',
              ) ?? {};
            cache[portId] = nodeName;
            localStorage.setItem(key, JSON.stringify(cache));
          } catch (e: unknown) {
            console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);
          }
        }
      }
      if (type === 'ble') {
        bleConnectInProgressRef.current = false;
      }
    },
    [initConn, setupEventListeners, startMeshcoreSerialWatchdog],
  );

  const handleRfConnectFailure = useCallback(
    (type: 'ble' | 'serial' | 'tcp', driverIdentityId?: string): Promise<void> => {
      // OpenHop chat reopen failed mid-handshake: restore accepted dead-bridge session.
      // Leaving disconnected here stranded OpenHop TX with no reconnect owner (post-fix logs).
      if (type === 'tcp' && meshcoreOpenHopUserTxReopenInFlightRef.current) {
        meshcoreTcpBridgeDeadRef.current = true;
        setMeshcoreTcpOpenHopDeadAccepted(true);
        meshcoreDeferredReconnectRef.current = false;
        meshcoreDeviceConfiguredRef.current = true;
        meshcoreEverConfiguredRef.current = true;
        const myNodeNum = myNodeNumRef.current;
        setState((s) => ({
          ...s,
          status: 'configured',
          connectionLoss: false,
          connectionType: 'http',
          myNodeNum: myNodeNum || s.myNodeNum,
        }));
        console.debug(
          '[useMeshcoreRuntime] OpenHop user-TX reopen failed — restore OpenHop-accepted configured',
        );
        clearMeshcoreOpenHopPendingUserTx(new Error('MeshCore OpenHop user-TX reopen failed'));
        void teardownMeshcoreConnEventListeners({
          driverDisconnect: true,
          driverIdentityId,
        });
        connRef.current = null;
        return Promise.resolve();
      }
      if (type === 'serial') {
        stopMeshcoreSerialWatchdog();
      }
      setState({ status: 'disconnected', myNodeNum: 0, connectionType: null });
      selfInfoRef.current = null;
      myNodeNumRef.current = 0;
      setSelfInfo(null);
      meshcoreDeviceConfiguredRef.current = false;
      // Keep sticky suppress across failed BLE open so NodeDB cannot revive Blue.
      preserveOrClearMeshcoreBleSuppression(
        type === 'ble',
        resolveLastBlePeripheralId('meshcore') ?? null,
      );
      void teardownMeshcoreConnEventListeners({
        driverDisconnect: true,
        driverIdentityId,
      });
      connRef.current = null;
      if (type === 'ble') {
        bleConnectInProgressRef.current = false;
      }
      if (meshcoreConnectionParamsRef.current?.rfType === 'serial') {
        meshcoreConnectionParamsRef.current.serialPort = null;
      }
      return Promise.resolve();
    },
    [stopMeshcoreSerialWatchdog, teardownMeshcoreConnEventListeners],
  );

  const finalizeDriverDisconnect = useCallback(
    async (opts?: { disconnectDriver?: boolean }) => {
      const disconnectDriver = opts?.disconnectDriver !== false;
      meshcoreExplicitDisconnectRef.current = true;
      meshcoreRadioSessionRef.current += 1;
      endWaitingMeshcoreUserTx();
      // A closed OpenHop link reopens for the next command. Not once the user has left the radio.
      meshcoreOpenHopUserTxReopenInFlightRef.current = false;
      setMeshcoreTcpOpenHopDeadAccepted(false);
      meshcoreTcpBridgeDeadRef.current = false;
      meshcoreReopeningIdentityRef.current = null;
      // Ends a connect that still waits for the older radio to close.
      meshcoreConnectRequestRef.current += 1;
      serialRediscoveryStopRef.current?.();
      serialRediscoveryStopRef.current = null;
      meshcoreEverConfiguredRef.current = false;
      meshcoreDeviceConfiguredRef.current = false;
      initChannelsReadyRef.current = false;
      meshcoreConnectionParamsRef.current = null;
      // Sticky suppress survives user disconnect so the next Meshtastic configure still
      // skips the companion ghost until a non-BLE transport (or Forget) clears it.
      prearmMeshcoreBleMacSuppressionFromStorage(resolveLastBlePeripheralId('meshcore') ?? null);
      meshcoreIsReconnectingRef.current = false;
      meshcoreReconnectAttemptRef.current = 0;
      meshcoreReconnectGenerationRef.current += 1;
      meshcoreRfReconnectRef.current.cancel();
      meshcoreSetupGenerationRef.current += 1;
      radioChatSyncInFlightRef.current = null;
      const ackEntries = new Set(pendingAcksRef.current.values());
      for (const e of ackEntries) {
        clearTimeout(e.timeoutId);
      }
      pendingAcksRef.current.clear();
      repeaterCommandServiceRef.current?.cancelPending();

      const usedDriverConnect = meshcoreDriverConnectedRef.current;
      const disconnectConn = connRef.current;
      if (disconnectConn) {
        resetMeshcoreTracePathMultiplexOnDisconnect(disconnectConn);
      }
      resetMeshcoreRepeaterRpcInFlightOnDisconnect();
      repeaterRemoteRpcRef.current = createRepeaterRemoteRpcQueue();
      setMeshcoreRepeaterRpcPending(new Map());
      setMeshcorePingErrors(new Map());
      setMeshcoreStatusErrors(new Map());
      setMeshcoreNeighborErrors(new Map());
      setMeshcoreTelemetryErrors(new Map());
      if (roomAutoLoginRetryTimerRef.current) {
        clearTimeout(roomAutoLoginRetryTimerRef.current);
        roomAutoLoginRetryTimerRef.current = null;
      }
      resetMeshcoreRoomAutoLoginSingleFlight();
      await teardownMeshcoreConnEventListeners({ driverDisconnect: disconnectDriver });
      if (!usedDriverConnect) {
        try {
          await connRef.current?.close();
        } catch (e) {
          console.warn(
            'mcL1224 [useMeshcoreRuntime] finalizeDriverDisconnect close ' + errLikeToLogString(e),
          );
        }
      }
      connRef.current = null;
      meshcoreSessionPathUpdatedNodeIdsRef.current = new Set();
      setMeshcorePingRouteReadyEpoch((e) => e + 1);
      pubKeyMapRef.current.clear();
      pubKeyPrefixMapRef.current.clear();
      outPathMapRef.current.clear();
      radioContactPathLenByNodeRef.current.clear();
      radioContactFlagsByNodeRef.current.clear();
      nicknameMapRef.current.clear();
      mqttPlaceholderSavedRef.current.clear();
      setMessages([]);
      try {
        await reloadMeshcoreNodesFromDb({ hydrateMessages: false });
      } catch (e: unknown) {
        console.warn(
          'mcL1225 [useMeshcoreRuntime] finalizeDriverDisconnect rehydrate failed ' +
            errLikeToLogString(e),
        );
        setNodes(new Map());
      }
      // Keep channel chips after disconnect so unread conversations stay openable
      // while read-only. A different radio's self-info drops them before identity rebind.
      setChannelDumpReady(false);
      setChannelDumpComplete(false);
      setChannelDumpSendReady(false);
      selfInfoRef.current = null;
      myNodeNumRef.current = 0;
      setSelfInfo(null);
      clearRadioSelfPosition('meshcore');
      setMeshcoreContactsForTelemetry([]);
      setMeshcoreRadioContactsLoaded(false);
      setMeshcoreAutoadd(null);
      setDeviceLogs([]);
      setTelemetry([]);
      setSignalTelemetry([]);
      setMeshcoreTraceResults(new Map());
      postRebootStatusSchedulerRef.current?.cancelAll();
      setMeshcoreNodeStatus(new Map());
      setMeshcoreNodeTelemetry(new Map());
      setMeshcoreTelemetryErrors(new Map());
      setMeshcoreNeighbors(new Map());
      setMeshcoreOwnerInfo(new Map());
      meshcoreOwnerInfoRef.current.clear();
      meshcoreOwnerInfoInFlightRef.current.clear();
      meshcoreOwnerInfoCacheGenRef.current = -1;
      meshcoreOwnerInfoCacheIdentityRef.current = null;
      setMeshcoreAnonBasic(new Map());
      meshcoreAnonBasicRef.current.clear();
      meshcoreAnonBasicInFlightRef.current.clear();
      meshcoreAnonBasicCacheGenRef.current = -1;
      meshcoreAnonBasicCacheIdentityRef.current = null;
      setMeshcoreCliHistories(new Map());
      setMeshcoreCliErrors(new Map());
      meshcoreClearAllRoomSessions();
      stopMeshcoreSerialWatchdog();
      setEnvironmentTelemetry([]);
      setState({ ...INITIAL_STATE, firmwareVersion: undefined });
      if (meshcoreStatsPollRef.current) {
        clearInterval(meshcoreStatsPollRef.current);
        meshcoreStatsPollRef.current = null;
      }
      if (roomSyncSchedulerRef.current) {
        clearInterval(roomSyncSchedulerRef.current);
        roomSyncSchedulerRef.current = null;
      }
      prevTxAirSecsRef.current = null;
      prevStatsTimestampRef.current = null;
      // Keep per-radio sampling throttles across manual disconnect/reconnect.
      if (lastRadioHealthPersistRef.current.size > 128) lastRadioHealthPersistRef.current.clear();
      bleConnectInProgressRef.current = false;
    },
    [teardownMeshcoreConnEventListeners, reloadMeshcoreNodesFromDb, stopMeshcoreSerialWatchdog],
  );

  const attemptMeshcoreReconnect = useCallback(async () => {
    let opened: Awaited<ReturnType<typeof openMeshCoreTransport>> | undefined;
    const connectRequest = meshcoreConnectRequestRef.current;
    /** Cancelled, or a connect the user or the app started owns the session, even if preparing. */
    const isReplaced = (): boolean => meshcoreConnectRequestRef.current !== connectRequest;
    await runLoraRfReconnectAttempt({
      logTag: 'useMeshcoreRuntime',
      protocol: 'meshcore',
      controller: meshcoreRfReconnectRef.current,
      getParams: () => meshcoreConnectionParamsRef.current,
      getTransportType: (p) => p.rfType,
      isBle: (p) => p.rfType === 'ble',
      getBlePeripheralId: (p) => (p.rfType === 'ble' ? p.blePeripheralId : undefined),
      isExplicitDisconnect: () => meshcoreExplicitDisconnectRef.current,
      isReconnecting: {
        get: () => meshcoreIsReconnectingRef.current,
        set: (v) => {
          meshcoreIsReconnectingRef.current = v;
        },
      },
      generation: {
        get: () => meshcoreReconnectGenerationRef.current,
        set: (v) => {
          meshcoreReconnectGenerationRef.current = v;
        },
      },
      attemptCounter: {
        get: () => meshcoreReconnectAttemptRef.current,
        set: (v) => {
          meshcoreReconnectAttemptRef.current = v;
        },
      },
      deferredReconnect: {
        get: () => meshcoreDeferredReconnectRef.current,
        set: (v) => {
          meshcoreDeferredReconnectRef.current = v;
        },
      },
      connectInFlight: {
        get: () => meshcoreReconnectConnectInFlightRef.current,
        set: (v) => {
          meshcoreReconnectConnectInFlightRef.current = v;
        },
      },
      bleConnectInProgress: {
        get: () => bleConnectInProgressRef.current,
        set: (v) => {
          // The flag belongs to the connect that replaced this attempt.
          if (isReplaced()) return;
          bleConnectInProgressRef.current = v;
        },
      },
      scheduleAttempt: () => {
        scheduleMeshcoreReconnectAttemptRef.current();
      },
      setReconnectingUi: (attempt) => {
        const plannedReboot = meshcorePlannedRebootRef.current;
        setState((s) => ({
          ...s,
          status: 'reconnecting',
          connectionLoss: !plannedReboot,
          plannedReboot,
          reconnectAttempt: attempt,
        }));
      },
      setDisconnectedUi: () => {
        meshcorePlannedRebootRef.current = false;
        setState((s) =>
          s.status === 'reconnecting'
            ? {
                ...s,
                status: 'disconnected',
                connectionLoss: true,
                plannedReboot: false,
              }
            : s,
        );
      },
      maxDelayMs: MESHCORE_MAX_RECONNECT_DELAY_MS,
      firstAttemptMinDelayMs: () =>
        meshcorePlannedRebootRef.current ? MESHCORE_PLANNED_REBOOT_RECONNECT_DELAY_MS : null,
      // USB radio re-enumerated mid-backoff: run the attempt now instead of waiting it out.
      onBackoffStart: ({ params, wake }) =>
        params.rfType === 'serial'
          ? startSerialBackoffNudge({
              port: params.serialPort ?? null,
              portId: params.serialPortId,
              onReappeared: wake,
            })
          : undefined,
      overlapCheck: 'afterOpening',
      // Keyed by transport: the identity can already hold the slot of the connect that replaced us.
      disconnectIdentity: async () => {
        if (opened) await releaseMeshcoreOpen(opened);
      },
      onExhausted: async (params) => {
        meshcorePlannedRebootRef.current = false;
        setState((s) => ({ ...s, plannedReboot: false }));
        if (params.rfType === 'tcp') {
          rejectMeshcoreTcpLiveForUserTx(new Error('MeshCore TCP reconnect exhausted'));
        }
        if (params.rfType === 'ble') {
          bleConnectInProgressRef.current = false;
          meshcoreBleReconnectExhaustedRef.current.markExhausted();
          console.debug(
            '[useMeshcoreRuntime] BLE reconnect budget exhausted — latch until user reconnect',
          );
        }
        stopMeshcoreSerialWatchdog();
        if (params.rfType === 'serial') {
          const exhaustedSerialPort = params.serialPort ?? null;
          const captured = captureSerialIdentityForRediscovery(exhaustedSerialPort);
          await escalateSerialReconnectExhaustion(exhaustedSerialPort, { forgetPort: false });
          serialRediscoveryStopRef.current?.();
          serialRediscoveryStopRef.current = startSerialRediscovery({
            signature: captured.signature,
            portId: captured.portId,
            lostPort: exhaustedSerialPort,
            onFound: (port) => {
              serialRediscoveryStopRef.current = null;
              if (
                meshcoreExplicitDisconnectRef.current ||
                meshcoreConnectionParamsRef.current?.rfType !== 'serial'
              ) {
                return;
              }
              persistSerialPortIdentity(port);
              const current = meshcoreConnectionParamsRef.current;
              if (current?.rfType === 'serial') {
                current.serialPort = port;
                const foundId = (port as SerialPort & { portId?: string }).portId;
                if (foundId) current.serialPortId = foundId;
              }
              setState((s) => ({
                ...s,
                serialNeedsReselect: false,
                connectionLoss: true,
                status: 'reconnecting',
              }));
              meshcoreIsReconnectingRef.current = true;
              meshcoreReconnectAttemptRef.current = 0;
              // Re-enter through the controller after markExhausted (idle → owner).
              const linkLost = meshcoreRfReconnectRef.current.onLinkLost();
              meshcoreReconnectGenerationRef.current = linkLost.generation;
              if (linkLost.shouldStartOwner) {
                scheduleMeshcoreReconnectAttemptRef.current();
              } else {
                meshcoreDeferredReconnectRef.current = true;
              }
            },
            onTimeout: () => {
              void forgetLostSerialPort('meshcore', exhaustedSerialPort);
            },
          });
        }
        setState((s) => ({
          ...s,
          status: 'disconnected',
          connectionType: params.rfType === 'serial' ? 'serial' : null,
          connectionLoss: true,
          serialNeedsReselect: params.rfType === 'serial',
        }));
      },
      runOpenAndAttach: async (ctx, params) => {
        const { generation, attemptActive, lateTransport } = ctx;
        const isSuperseded = (): boolean =>
          isReplaced() || meshcoreReconnectGenerationRef.current !== generation || !attemptActive();
        // Checked before preparing too: that closes the shared sockets, one of which a connect
        // that is already under way can be opening.
        if (!isSuperseded()) {
          await prepareRfConnect(params.rfType, { preserveReconnectState: true });
        }
        if (isSuperseded()) {
          throw new Error('MeshCore reconnect superseded before open');
        }
        opened = await openMeshCoreTransport(params.rfType, {
          blePeripheralId: params.blePeripheralId,
          host: params.rfType === 'tcp' ? (params.httpAddress ?? 'localhost') : undefined,
          portSignature:
            params.rfType === 'serial' ? (params.serialPortId ?? undefined) : undefined,
          reopen: true,
        });
        const { driverIdentityId, transportId } = opened;
        if (isSuperseded()) {
          await lateTransport.cleanup(transportId);
          throw new Error('MeshCore reconnect superseded after open');
        }
        meshcorePendingDriverIdentityRef.current = driverIdentityId;
        await attachRfSession(driverIdentityId, params.rfType, transportId);
        if (isSuperseded()) {
          await lateTransport.cleanup(transportId);
          throw new Error('MeshCore reconnect superseded during attach');
        }
        if (!(await verifyGattRfLink(params.rfType, 'meshcore'))) {
          await lateTransport.cleanup(transportId);
          throw new Error('RF link lost after MeshCore reconnect attach');
        }
        if (isSuperseded()) {
          await lateTransport.cleanup(transportId);
          throw new Error('MeshCore reconnect superseded after attach');
        }
        console.debug(
          `[useMeshcoreRuntime] Reconnect succeeded on attempt ${meshcoreReconnectAttemptRef.current}`,
        );
        if (params.rfType === 'ble') {
          const bleIdentityOpts = {
            blePeripheralId: params.blePeripheralId,
            fallbackLastBlePeripheralId: resolveLastBlePeripheralId('meshcore') ?? null,
          };
          const bleId = resolveConnectedMeshcoreBleIdentity(bleIdentityOpts);
          if (bleId) {
            params.blePeripheralId = bleId;
          }
          commitConnectedMeshcoreBleSuppression(bleIdentityOpts);
        } else {
          clearMeshcoreBleMacSuppression();
        }
        // Burst-complete attach left a dead bridge (OpenHop FIN after contacts). UI is configured
        // from the contacts burst — accept that session. Forcing an immediate live-socket retry
        // loops forever on companions that FIN after every contacts dump (WAN :5054 / OpenHop).
        // OpenHop-accepted: keep configured; background write-dead must not reconnect-loop.
        // Deferred alone does not mean this socket closed: main also reports the close of an earlier
        // refused try, which lands between tries. Nor does bridgeDead, which a stalled contacts
        // dump sets on an open socket. bridgeDead and the socket-open ref are reset before every open.
        if (
          params.rfType === 'tcp' &&
          meshcoreDeferredReconnectRef.current &&
          meshcoreTcpBridgeDeadRef.current &&
          !meshcoreTcpSocketOpenRef.current
        ) {
          meshcoreDeferredReconnectRef.current = false;
          setMeshcoreTcpOpenHopDeadAccepted(true);
          rejectMeshcoreTcpLiveForUserTx(new MeshcoreTcpClosedDuringSetupError());
          console.debug(
            '[useMeshcoreRuntime] TCP burst-complete reconnect attach — accepting dead bridge (configured)',
          );
        }
        meshcoreReconnectAttemptRef.current = 0;
        meshcoreIsReconnectingRef.current = false;
        meshcoreDeferredReconnectRef.current = false;
        meshcoreRfReconnectRef.current.markSuccess();
        meshcoreBleReconnectExhaustedRef.current.clear();
        meshcorePlannedRebootRef.current = false;
        setState((s) => ({
          ...s,
          serialNeedsReselect: false,
          connectionLoss: false,
          plannedReboot: false,
        }));
        // OpenHop dead bridge: outbox drain would tcp-write-fail → reconnect thrash.
        if (!(params.rfType === 'tcp' && meshcoreTcpBridgeDeadRef.current)) {
          requestChatOutboxDrain('meshcore');
        }
      },
      onAttemptError: async (err, { lateTransport }) => {
        // Stop background initConn RPCs (getSelfInfo/getContacts/getChannels/etc.) if open
        // resolved into attach after the budget fired. Not BLE-specific: raceWithDeadline now
        // guards every transport's reconnect attempt, so a TCP/serial attempt can hit this same
        // path — bumping only for BLE here left non-BLE stale setup RPCs free to keep running
        // and apply state after the attempt was already declared failed.
        // Not when another connect replaced this attempt: that connect bumped it when it started,
        // and a second bump would drop the radio it is opening. It also owns what happens next, so
        // release our own link and schedule nothing.
        if (isReplaced()) {
          await lateTransport.cleanup(opened?.transportId);
          console.debug(
            '[useMeshcoreRuntime] reconnect replaced by another connect ' + errLikeToLogString(err),
          );
          return 'defer';
        }
        meshcoreSetupGenerationRef.current += 1;
        radioChatSyncInFlightRef.current = null;
        if (isMeshcoreSetupAbortError(err)) {
          // Setup abort means connection-lost (or a newer connect) bumped setup generation while
          // this attempt's initConn was still running. Do NOT clear isReconnecting — that flag is
          // what finally's deferred restart and delayUnlessSuspended use to keep the cycle alive.
          // Clearing it here left status=reconnecting with no further attempts (n7eal TCP #792).
          console.debug('[useMeshcoreRuntime] reconnect aborted (setup superseded)');
          // Clean up any transport this (now-doomed) attempt opened before deferring, otherwise a
          // late-opened driver leaks while the deferred restart brings up a fresh one.
          await lateTransport.cleanup(opened?.transportId);
          if (meshcoreIsReconnectingRef.current) {
            meshcoreDeferredReconnectRef.current = true;
          }
          return 'defer';
        }
        await lateTransport.cleanup(opened?.transportId);
        console.warn(
          `mcL1226 [useMeshcoreRuntime] Reconnect attempt ${meshcoreReconnectAttemptRef.current} failed: ` +
            errLikeToLogString(err),
        );
        // Retry only if this generation is still current. Deferred Noble drops are flushed in finally.
        return 'retry';
      },
    });
  }, [attachRfSession, prepareRfConnect, stopMeshcoreSerialWatchdog]);

  useLayoutEffect(() => {
    attemptMeshcoreReconnectRef.current = attemptMeshcoreReconnect;
  }, [attemptMeshcoreReconnect]);

  const scheduleMeshcoreReconnectAttempt = useCallback(() => {
    meshcoreRfReconnectRef.current.scheduleOwner(() => {
      if (
        meshcoreConnectionParamsRef.current?.rfType === 'ble' &&
        getReticulumBleBondDesyncActive()
      ) {
        console.debug(
          '[useMeshcoreRuntime] abort reconnect schedule — RNode bond recovery holds the adapter',
        );
        meshcoreIsReconnectingRef.current = false;
        meshcoreDeferredReconnectRef.current = false;
        // Without this, the next lost link would count as part of this cycle and start nothing.
        meshcoreRfReconnectRef.current.endAttempt({ keepReconnecting: false });
        return;
      }
      if (!meshcoreIsReconnectingRef.current || meshcoreExplicitDisconnectRef.current) {
        return;
      }
      if (meshcoreReconnectConnectInFlightRef.current) {
        meshcoreDeferredReconnectRef.current = true;
        meshcoreRfReconnectRef.current.markDirty();
        return;
      }
      void attemptMeshcoreReconnectRef.current();
    });
  }, []);
  useLayoutEffect(() => {
    scheduleMeshcoreReconnectAttemptRef.current = scheduleMeshcoreReconnectAttempt;
  }, [scheduleMeshcoreReconnectAttempt]);

  const handleMeshcoreConnectionLost = useCallback((): boolean => {
    const shouldSkipReconnect = (): boolean => {
      if (meshcoreExplicitDisconnectRef.current) {
        console.debug('[useMeshcoreRuntime] skip reconnect (user disconnect)');
        return true;
      }
      // The user picked another radio, and that connect opens its link once the older one is closed.
      if (meshcoreWaitingConnectRequestRef.current === meshcoreConnectRequestRef.current) {
        console.debug('[useMeshcoreRuntime] skip reconnect (a connect waits for the older radio)');
        return true;
      }
      const isBle = meshcoreConnectionParamsRef.current?.rfType === 'ble';
      if (isBle && getReticulumBleBondDesyncActive()) {
        console.debug(
          '[useMeshcoreRuntime] skip BLE reconnect — RNode bond recovery holds the adapter',
        );
        return true;
      }
      if (
        isBle &&
        shouldSkipBleReconnectAfterExhaustion({
          bleExhausted: meshcoreBleReconnectExhaustedRef.current.isExhausted(),
          isReconnecting: meshcoreIsReconnectingRef.current,
        })
      ) {
        console.debug('[useMeshcoreRuntime] skip reconnect (BLE budget exhausted)');
        return true;
      }
      return false;
    };

    if (shouldSkipReconnect()) return false;

    // Detach serial loss watch before closing the port so in-flight writes cannot
    // emit mcL1131 / CLOSED-writable races during intentional reconnect teardown.
    stopMeshcoreSerialWatchdog();

    // Abort in-flight initConn immediately (before async driver teardown). Neal TCP: peer FIN
    // after getContacts raced past a gen bump that used to live only inside the async IIFE.
    meshcoreSetupGenerationRef.current += 1;
    initChannelsReadyRef.current = false;
    setChannelDumpReady(false);
    setChannelDumpComplete(false);
    setChannelDumpSendReady(false);
    if (roomAutoLoginRetryTimerRef.current) {
      clearTimeout(roomAutoLoginRetryTimerRef.current);
      roomAutoLoginRetryTimerRef.current = null;
    }
    radioChatSyncInFlightRef.current = null;
    resetMeshcoreWaitingMessagesDrainSchedule();
    resetMeshcoreRepeaterRpcInFlightOnDisconnect();
    setMeshcoreRepeaterRpcPending(new Map());
    repeaterCommandServiceRef.current?.cancelPending();
    resetMeshcoreRoomAutoLoginSingleFlight();
    meshcoreClearAllRoomSessions();
    // Connection-lost reconnect replaces the session — drop owner-info cache (not only finalize).
    setMeshcoreOwnerInfo(new Map());
    meshcoreOwnerInfoRef.current.clear();
    meshcoreOwnerInfoInFlightRef.current.clear();
    meshcoreOwnerInfoCacheGenRef.current = -1;
    meshcoreOwnerInfoCacheIdentityRef.current = null;
    setMeshcoreAnonBasic(new Map());
    meshcoreAnonBasicRef.current.clear();
    meshcoreAnonBasicInFlightRef.current.clear();
    meshcoreAnonBasicCacheGenRef.current = -1;
    meshcoreAnonBasicCacheIdentityRef.current = null;

    const resolvePreConfigureReconnect = (): boolean => {
      if (
        meshcoreEverConfiguredRef.current ||
        meshcoreReconnectAttemptRef.current !== 0 ||
        meshcoreIsReconnectingRef.current
      ) {
        return true;
      }
      const hasStoredSession =
        meshcoreConnectionParamsRef.current != null ||
        rehydrateMeshcoreConnectionParamsFromStorage() != null;
      if (!hasStoredSession) {
        console.debug(
          '[useMeshcoreRuntime] Connection lost before first configure — skip reconnect (auto-connect owns retry)',
        );
        return false;
      }
      meshcoreConnectionParamsRef.current ??= rehydrateMeshcoreConnectionParamsFromStorage();
      console.debug(
        '[useMeshcoreRuntime] Connection lost with stored session before everConfigured — reconnecting',
      );
      return true;
    };

    if (!resolvePreConfigureReconnect()) return false;

    const ensureReconnectParams = (): boolean => {
      if (meshcoreConnectionParamsRef.current) return true;
      if (meshcoreExplicitDisconnectRef.current) return false;
      const rehydrated = rehydrateMeshcoreConnectionParamsFromStorage();
      if (!rehydrated) return false;
      meshcoreConnectionParamsRef.current = rehydrated;
      return true;
    };

    if (!ensureReconnectParams()) return false;
    // Single-owner: while a cycle is active, onLinkLost only dirties — never schedules after
    // await disconnect (n7eal TCP dual attempt 2+3 / #792–#796).
    const wasReconnecting = meshcoreIsReconnectingRef.current;
    const linkLost = meshcoreRfReconnectRef.current.onLinkLost();
    meshcoreReconnectGenerationRef.current = linkLost.generation;
    if (!linkLost.shouldStartOwner) {
      meshcoreDeferredReconnectRef.current = true;
    }
    meshcoreDeviceConfiguredRef.current = false;
    // Keep sticky BLE suppress while reconnecting so Meshtastic cannot revive the ghost.
    prearmMeshcoreBleMacSuppressionFromStorage(resolveLastBlePeripheralId('meshcore') ?? null);
    if (!wasReconnecting) {
      console.warn('mcL1227 [useMeshcoreRuntime] Connection lost — initiating reconnect');
      meshcoreIsReconnectingRef.current = true;
    } else {
      console.warn(
        'mcL1228 [useMeshcoreRuntime] Connection lost during reconnect — restarting reconnect cycle',
      );
    }

    void (async () => {
      const driverIdentity =
        meshcoreIdentityIdRef.current ?? meshcorePendingDriverIdentityRef.current;
      // Ask the driver for every close before anything is awaited. It opens and closes one at a
      // time, so a radio the user picks meanwhile opens after these. A later close would end that
      // one, as it is on the same identity.
      const teardown = teardownMeshcoreConnEventListeners({ driverDisconnect: true });
      const driverClose = driverIdentity
        ? connectionDriver.disconnect(driverIdentity).catch((e: unknown) => {
            console.debug(
              '[useMeshcoreRuntime] handleMeshcoreConnectionLost driver disconnect ' +
                errLikeToLogString(e),
            );
          })
        : undefined;
      connRef.current = null;
      meshcoreDriverConnectedRef.current = false;
      meshcorePendingDriverIdentityRef.current = null;
      await teardown;
      await driverClose;
      // Owner (attempt finally / delay-abort) schedules follow-ups. Lost-handler must not
      // schedule when a cycle was already active — even if inFlight cleared during await.
      if (!linkLost.shouldStartOwner) {
        meshcoreDeferredReconnectRef.current = true;
        console.debug(
          meshcoreRfReconnectRef.current.phase === 'opening' ||
            meshcoreReconnectConnectInFlightRef.current
            ? '[useMeshcoreRuntime] Connection lost — defer reconnect until in-flight open settles'
            : '[useMeshcoreRuntime] Connection lost during reconnect backoff — defer until delay settles',
        );
        return;
      }
      scheduleMeshcoreReconnectAttemptRef.current();
    })().catch((e: unknown) => {
      console.warn(
        'mcL1229 [useMeshcoreRuntime] handleMeshcoreConnectionLost async ' + errLikeToLogString(e),
      );
    });
    return true;
  }, [stopMeshcoreSerialWatchdog, teardownMeshcoreConnEventListeners]);

  // Cleanup on unmount — tear down listeners and release connection/driver.
  useEffect(() => {
    const postRebootStatusScheduler = postRebootStatusSchedulerRef.current;
    return () => {
      postRebootStatusScheduler?.cancelAll();
      serialRediscoveryStopRef.current?.();
      serialRediscoveryStopRef.current = null;
      resetMeshcoreRoomAutoLoginSingleFlight();
      meshcoreClearAllRoomSessions();
      // Serial watchdog interval and unplug watch must not outlive the runtime.
      stopMeshcoreSerialWatchdog();
      void teardownMeshcoreConnEventListeners({ driverDisconnect: true });
      const conn = connRef.current;
      connRef.current = null;
      if (conn) {
        void conn.close().catch((e: unknown) => {
          console.debug('[useMeshcoreRuntime] unmount close ' + errLikeToLogString(e));
        });
      }
    };
  }, [teardownMeshcoreConnEventListeners, stopMeshcoreSerialWatchdog]);

  handleMeshcoreConnectionLostRef.current = handleMeshcoreConnectionLost;

  /** Set after `connect` is defined — OpenHop user TX reopen must not use connection-lost. */
  const meshcoreConnectForOpenHopTxRef = useRef<
    | ((
        type: 'ble' | 'serial' | 'tcp',
        tcpHost?: string,
        blePeripheralId?: string,
        opts?: { openHopUserTxReopen?: boolean },
      ) => Promise<void>)
    | null
  >(null);

  const ensureTcpLiveForUserTx = useCallback(async (): Promise<void> => {
    const bridgeDead = meshcoreTcpBridgeDeadRef.current;
    const openHop = isMeshcoreTcpOpenHopDeadAccepted();
    if (!openHop && !bridgeDead) {
      return;
    }
    // Already opening — wait for the post-getSelfInfo live window (OpenHop quiet reopen or
    // reconnect). OpenHop reopen clears bridgeDead before connect settles; do not require live.
    if (
      meshcoreConnectTypeRef.current === 'tcp' &&
      (meshcoreInitConnInFlightRef.current ||
        meshcoreIsReconnectingRef.current ||
        meshcoreOpenHopUserTxReopenInFlightRef.current)
    ) {
      await waitForMeshcoreTcpLiveForUserTx();
      return;
    }
    // OpenHop-accepted dead bridge: reopen via connect() — not handleMeshcoreConnectionLost.
    // Connection-lost sets connectionLoss + 2s backoff and looks like a drop on every chat send.
    if (openHop) {
      const host = meshcoreConnectionParamsRef.current?.httpAddress?.trim();
      const connectFn = meshcoreConnectForOpenHopTxRef.current;
      if (!host || !connectFn) {
        throw new Error('MeshCore OpenHop user-TX reopen missing TCP host or connect');
      }
      // Keep OpenHop latch during settle so background writes stay suppressed. Immediate
      // reconnect FINs in <200ms (post-fix); match reconnect attempt-1 backoff.
      meshcoreOpenHopUserTxReopenInFlightRef.current = true;
      console.debug(
        `[useMeshcoreRuntime] OpenHop user TX — settle ${MESHCORE_TCP_OPENHOP_USER_TX_REOPEN_DELAY_MS}ms before quiet reopen`,
      );
      const live = waitForMeshcoreTcpLiveForUserTx(
        MESHCORE_TCP_OPENHOP_USER_TX_REOPEN_DELAY_MS + MESHCORE_TCP_USER_TX_LIVE_TIMEOUT_MS,
      );
      try {
        // Rejects at once when the user picks another radio or disconnects.
        await Promise.race([
          live,
          new Promise<void>((resolve) => {
            setTimeout(resolve, MESHCORE_TCP_OPENHOP_USER_TX_REOPEN_DELAY_MS);
          }),
        ]);
        if (meshcoreExplicitDisconnectRef.current) {
          throw new Error('MeshCore OpenHop user-TX reopen aborted (user disconnect)');
        }
      } catch (e) {
        meshcoreOpenHopUserTxReopenInFlightRef.current = false;
        throw e;
      }
      setMeshcoreTcpOpenHopDeadAccepted(false);
      meshcoreTcpBridgeDeadRef.current = false;
      console.debug('[useMeshcoreRuntime] OpenHop user TX — quiet TCP reopen (no connection-lost)');
      meshcoreOpenHopUserTxReopenRef.current = connectFn('tcp', host, undefined, {
        openHopUserTxReopen: true,
      })
        .catch((e: unknown) => {
          console.warn(
            'mcL1230 [useMeshcoreRuntime] OpenHop user-TX reopen failed ' + errLikeToLogString(e),
          );
          rejectMeshcoreTcpLiveForUserTx(
            e instanceof Error ? e : new Error(errLikeToLogString(e) || 'OpenHop reopen failed'),
          );
        })
        .finally(() => {
          meshcoreOpenHopUserTxReopenInFlightRef.current = false;
        });
      await live;
      return;
    }
    // Mid-session dead bridge (not OpenHop-accepted): normal reconnect recovery.
    setMeshcoreTcpOpenHopDeadAccepted(false);
    handleMeshcoreConnectionLostRef.current();
    await waitForMeshcoreTcpLiveForUserTx();
  }, []);

  /** OpenHop / dead-bridge user TX: park op for OpenHop first-RPC reopen; retry once on dead write. */
  const runMeshcoreUserTxWithLiveTcp = useCallback(
    async <T>(op: () => Promise<T>, opts?: MeshcoreUserTxOptions): Promise<T> => {
      // The link is still closing. A reply that gets lost with it would be waited for without end.
      if (meshcoreExplicitDisconnectRef.current) throw new MeshcoreRadioLeftError();
      // While the link reopens for another command, this one joins the queue: that link closes
      // when the queue is empty, and the radio's Ok does not say which command it answers.
      const openHopIntent =
        isMeshcoreTcpOpenHopDeadAccepted() || meshcoreOpenHopUserTxReopenInFlightRef.current;
      if (!openHopIntent && !meshcoreTcpBridgeDeadRef.current) {
        return op();
      }
      // The user already picked another radio, which only waits for this link to close. An OpenHop
      // reopen waits for that too, but it is for the same radio.
      if (
        meshcoreWaitingConnectRequestRef.current === meshcoreConnectRequestRef.current &&
        !meshcoreOpenHopUserTxReopenInFlightRef.current
      ) {
        throw new MeshcoreRadioLeftError();
      }
      const session = meshcoreRadioSessionRef.current;
      /** Leaving the radio can itself fail the first write. Its retry must not reach the next one. */
      const assertSameRadio = (): void => {
        if (meshcoreRadioSessionRef.current !== session) throw new MeshcoreRadioLeftError();
      };
      // Mid-session dead bridge (not OpenHop): reconnect then run op after live window.
      if (!openHopIntent) {
        try {
          return await runWithMeshcoreTcpDeadWriteRetry(async () => {
            assertSameRadio();
            await ensureTcpLiveForUserTx();
          }, op);
        } catch (e) {
          if (!(e instanceof MeshcoreTcpClosedDuringSetupError)) throw e;
          // The link is now as an OpenHop one that has closed, so the command opens it below.
        }
      }

      let lastErr: unknown;
      for (let attempt = 0; attempt < 2; attempt++) {
        // The reopen that failed is still ending. Before that, this attempt would wait for it
        // instead of opening the link again.
        if (attempt > 0) await meshcoreOpenHopUserTxReopenRef.current;
        assertSameRadio();
        // OpenHop quiet reopen must stay OpenHop across retries (clearing accepted mid-open
        // sent attempt 2 into handleMeshcoreConnectionLost + discoverSelf reuse).
        setMeshcoreTcpOpenHopDeadAccepted(true);
        const resultPromise = setMeshcoreOpenHopPendingUserTx(op, opts);
        try {
          await ensureTcpLiveForUserTx();
          return await resultPromise;
        } catch (e: unknown) {
          clearMeshcoreOpenHopPendingUserTx(
            e instanceof Error ? e : new Error(errLikeToLogString(e) || 'OpenHop TX failed'),
          );
          // Late write-dead latch after meshcore.js Ok: resultPromise is already fulfilled —
          // return that value. Re-parking would double-send chat.
          const opSettlement = await settleOpenHopPendingResult(resultPromise);
          const decision = decideOpenHopUserTxAfterEnsureFailure({ opSettlement });
          if (decision.action === 'return') return decision.value;
          if (decision.action === 'throw') throw decision.error;
          lastErr = opSettlement.status === 'rejected' ? opSettlement.reason : e;
          // That was the end of the running setup. This command has not opened a link yet.
          if (e instanceof MeshcoreTcpClosedDuringSetupError) attempt--;
          continue;
        }
      }
      throw lastErr;
    },
    [ensureTcpLiveForUserTx],
  );
  runMeshcoreUserTxWithLiveTcpRef.current = runMeshcoreUserTxWithLiveTcp;
  const onPowerSuspend = useCallback(() => {
    meshcoreReconnectGenerationRef.current += 1;
    meshcoreIsReconnectingRef.current = false;
    meshcoreRfReconnectRef.current.cancel();
    // The recovery after the wake looks for the radio itself.
    serialRediscoveryStopRef.current?.();
    serialRediscoveryStopRef.current = null;
  }, []);

  const onPowerResume = useCallback(() => {
    if (!meshcoreConnectionParamsRef.current) {
      if (meshcoreExplicitDisconnectRef.current) {
        console.debug('[useMeshcoreRuntime] power resume — skip reconnect (user disconnect)');
        return;
      }
      const rehydrated = rehydrateMeshcoreConnectionParamsFromStorage();
      if (!rehydrated) {
        console.debug('[useMeshcoreRuntime] power resume — skip reconnect (no stored session)');
        return;
      }
      meshcoreConnectionParamsRef.current = rehydrated;
      console.debug('[useMeshcoreRuntime] power resume — rehydrated reconnect params from storage');
    }
    if (meshcoreConnectionParamsRef.current?.rfType === 'serial') {
      beginSerialPostWakeUntrustedWindow();
    }
    console.debug('[useMeshcoreRuntime] power resume — resetting reconnect budget');
    // Also one that has started since the sleep.
    serialRediscoveryStopRef.current?.();
    serialRediscoveryStopRef.current = null;
    meshcoreReconnectAttemptRef.current = 0;
    meshcoreReconnectGenerationRef.current += 1;
    meshcoreIsReconnectingRef.current = false;
    bleConnectInProgressRef.current = false;
    meshcoreBleReconnectExhaustedRef.current.clear();
    void (async () => {
      if (isRendererGattBlePlatform() && meshcoreConnectionParamsRef.current?.rfType === 'ble') {
        console.debug(
          '[useMeshcoreRuntime] power resume — waiting for Meshtastic Noble BLE to settle',
        );
        await awaitDualNobleBleMeshtasticSettle(POWER_RESUME_MESHCORE_MESHTASTIC_SETTLE_MS);
      }
      if (meshcoreExplicitDisconnectRef.current) {
        console.debug(
          '[useMeshcoreRuntime] power resume — skip reconnect (user disconnect after settle wait)',
        );
        return;
      }
      console.debug('[useMeshcoreRuntime] power resume — triggering reconnect');
      handleMeshcoreConnectionLostRef.current();
    })().catch((e: unknown) => {
      console.warn(
        'mcL1231 [useMeshcoreRuntime] power resume settle/reconnect ' + errLikeToLogString(e),
      );
    });
  }, []);

  const connect = useCallback(
    async (
      type: 'ble' | 'serial' | 'tcp',
      tcpHost?: string,
      blePeripheralId?: string,
      opts?: { openHopUserTxReopen?: boolean },
    ) => {
      if (!(await prepareRfConnect(type, opts))) {
        // A parked OpenHop send waits for this connect, so it has to hear that it ended.
        if (opts?.openHopUserTxReopen) {
          throw new DOMException(MESHCORE_SETUP_ABORT_MESSAGE, 'AbortError');
        }
        return;
      }
      const connectSetupGen = meshcoreSetupGenerationRef.current;
      // Provisional reconnect target for the intended transport before open/attach completes.
      // Without this, a peer FIN mid-open used lastConnection BLE and tore down TCP.
      meshcoreConnectionParamsRef.current = {
        rfType: type,
        httpAddress: type === 'tcp' ? tcpHost : undefined,
        blePeripheralId: type === 'ble' ? blePeripheralId : undefined,
        serialPortId: type === 'serial' ? localStorage.getItem(LAST_SERIAL_PORT_KEY) : undefined,
        serialPort: null,
      };

      let opened: Awaited<ReturnType<typeof openMeshCoreTransport>> | undefined;
      let connectSucceeded = false;
      try {
        if (type === 'ble' && !blePeripheralId) {
          throw new Error('BLE peripheral ID required');
        }
        const openTransport = () =>
          openMeshCoreTransport(type, {
            blePeripheralId,
            host: type === 'tcp' ? (tcpHost ?? 'localhost') : undefined,
            skipDiscoverSelf: meshcoreOpenHopUserTxReopenInFlightRef.current,
          });
        opened = await openTransport();
        // Latch pending before attach so a racing prepareRfConnect can driver-disconnect
        // this open (attachRfSession previously left a gap where TCP stayed orphaned).
        meshcorePendingDriverIdentityRef.current = opened.driverIdentityId;
        if (meshcoreSetupGenerationRef.current !== connectSetupGen) {
          meshcorePendingDriverIdentityRef.current = null;
          await releaseMeshcoreOpen(opened);
          throw new DOMException(MESHCORE_SETUP_ABORT_MESSAGE, 'AbortError');
        }
        await attachRfSession(opened.driverIdentityId, type, opened.transportId);
        const bleIdentityOpts =
          type === 'ble'
            ? {
                blePeripheralId,
                fallbackLastBlePeripheralId: resolveLastBlePeripheralId('meshcore') ?? null,
              }
            : null;
        const bleId = bleIdentityOpts ? resolveConnectedMeshcoreBleIdentity(bleIdentityOpts) : null;
        meshcoreConnectionParamsRef.current = {
          rfType: type,
          httpAddress: type === 'tcp' ? tcpHost : undefined,
          blePeripheralId: type === 'ble' ? (bleId ?? undefined) : undefined,
          serialPortId: type === 'serial' ? localStorage.getItem(LAST_SERIAL_PORT_KEY) : undefined,
          serialPort: getSerialPortFromMeshcoreConnection(connRef.current),
        };
        if (bleIdentityOpts) {
          commitConnectedMeshcoreBleSuppression(bleIdentityOpts);
        } else {
          clearMeshcoreBleMacSuppression();
        }
        meshcoreExplicitDisconnectRef.current = false;
        meshcoreReconnectAttemptRef.current = 0;
        meshcoreIsReconnectingRef.current = false;
        meshcoreReconnectGenerationRef.current += 1;
        connectSucceeded = true;
        meshcoreEverConfiguredRef.current = true;
        // Neal OpenHop: peer FIN after contacts — initConn completed configured from the burst
        // with a dead bridge. Do not force an immediate live-socket reconnect (companions that
        // FIN after every contacts dump would loop forever). OpenHop-accepted suppresses
        // background write-dead → reconnect (flood advert / outbox thrash).
        if (type === 'tcp' && meshcoreDeferredReconnectRef.current) {
          meshcoreDeferredReconnectRef.current = false;
          setMeshcoreTcpOpenHopDeadAccepted(true);
          rejectMeshcoreTcpLiveForUserTx(new MeshcoreTcpClosedDuringSetupError());
          console.debug(
            '[useMeshcoreRuntime] TCP burst-complete configure — accepting dead bridge',
          );
        }
      } catch (err) {
        // A newer connect owns the generation now; do not tear down the winner's session.
        if (meshcoreSetupGenerationRef.current !== connectSetupGen) {
          throw err;
        }
        const isSetupAbort = isMeshcoreSetupAbortError(err);
        if (isSetupAbort) {
          await handleRfConnectFailure(type, opened?.driverIdentityId);
          throw err;
        }
        const normalized = normalizeMeshcoreConnectError(type, err);
        const { error: normalizedErr, bleTimeoutStage, isBleConnectTimeout } = normalized;
        if (isBleConnectTimeout) {
          console.warn(
            `mcL1232 [useMeshcoreRuntime] connect: BLE GATT timed out; advise retry, BLE power-cycle, or Serial/TCP fallback ${formatStructuredLogDetail(
              { stage: bleTimeoutStage },
            )}`,
          );
        }
        const errForLog = serializeErrorLike(err) || '(no error object)';
        // Closing the port or device chooser is a choice, not a failure.
        if (isDeviceChooserCancel(err)) {
          console.debug('[useMeshcoreRuntime] connect cancelled at the device chooser');
        } else {
          console.error(
            `mcL1233 [useMeshcoreRuntime] connect error ${formatStructuredLogDetail({
              userMessage: normalizedErr.message,
              raw: errForLog,
              bleTimeoutStage: isBleConnectTimeout ? bleTimeoutStage : null,
            })}`,
          );
        }
        await handleRfConnectFailure(type, opened?.driverIdentityId);
        throw normalizedErr;
      } finally {
        // A newer connect superseded this BLE attempt: its prepare cleared the shared flag and
        // owns the deferred-loss decision. Clearing it again could drop the winner's state.
        if (type === 'ble' && meshcoreSetupGenerationRef.current === connectSetupGen) {
          bleConnectInProgressRef.current = false;
          if (meshcoreDeferredReconnectRef.current && !connectSucceeded) {
            meshcoreDeferredReconnectRef.current = false;
            console.debug(
              '[useMeshcoreRuntime] connect settled — running deferred reconnect after Noble drop',
            );
            queueMicrotask(() => handleMeshcoreConnectionLostRef.current());
          }
        }
      }
    },
    [prepareRfConnect, attachRfSession, handleRfConnectFailure],
  );
  useLayoutEffect(() => {
    meshcoreConnectForOpenHopTxRef.current = connect;
  }, [connect]);

  /**
   * Gesture-free reconnect — called on startup when a last connection is remembered.
   * Serial: uses navigator.serial.getPorts() to find the previously granted port by ID.
   * HTTP: delegates to connect() directly.
   * BLE: requires a user gesture, not supported here.
   */
  const connectAutomatic = useCallback(
    async (
      type: 'ble' | 'serial' | 'http',
      httpAddress?: string,
      lastSerialPortId?: string | null,
      blePeripheralId?: string,
    ) => {
      if (type === 'ble') {
        const resolvedBleId = blePeripheralId ?? resolveLastBlePeripheralId('meshcore');
        if (!resolvedBleId) {
          throw new Error('No BLE device remembered for MeshCore auto-connect');
        }
        await connect('ble', undefined, resolvedBleId);
        return;
      }
      if (type === 'serial') {
        const serialOpenGuard = consumeProtocolSerialAutoConnectOpenGuard('meshcore');
        if (serialOpenGuard === undefined) {
          // Fresh automatic reconnect (power resume / banner): an earlier manual cancel or peer
          // serial claim must not suppress this attempt's single open retry.
          resetProtocolRfAutoConnectCancel('meshcore');
        }
        if (!(await prepareRfConnect('serial'))) return;
        const autoConnectSetupGen = meshcoreSetupGenerationRef.current;
        const serialAttemptEpoch = isProtocolSerialRfAutoConnectInFlight('meshcore')
          ? getProtocolSerialRfAutoConnectEpoch('meshcore')
          : undefined;
        bindSerialClaimAttemptEpoch('meshcore', serialAttemptEpoch);
        let opened: Awaited<ReturnType<typeof openMeshCoreTransport>> | undefined;
        const attachSerialSession = async (retry = false) => {
          opened = await openMeshCoreTransport('serial', {
            portSignature: lastSerialPortId,
            retry,
          });
          // A newer connect superseded this open: release it without touching its params.
          if (
            meshcoreSetupGenerationRef.current !== autoConnectSetupGen ||
            isProtocolSerialAutoConnectOpenRejected(serialOpenGuard)
          ) {
            await releaseMeshcoreOpen(opened);
            throw new DOMException(MESHCORE_SETUP_ABORT_MESSAGE, 'AbortError');
          }
          // prepareRfConnect cleared the params; attachRfSession starts the serial watchdog
          // and unplug watch only when they already say serial (as manual connect sets them).
          // Like manual connect, they stay set if the attach fails: a reconnect started by a
          // loss during initConn reads them.
          meshcoreConnectionParamsRef.current = {
            rfType: 'serial',
            serialPortId: lastSerialPortId ?? localStorage.getItem(LAST_SERIAL_PORT_KEY),
            serialPort: null,
          };
          await attachRfSession(opened.driverIdentityId, 'serial', opened.transportId);
          meshcoreConnectionParamsRef.current = {
            rfType: 'serial',
            serialPortId: lastSerialPortId ?? localStorage.getItem(LAST_SERIAL_PORT_KEY),
            serialPort: getSerialPortFromMeshcoreConnection(connRef.current),
          };
          clearMeshcoreBleMacSuppression();
          meshcoreExplicitDisconnectRef.current = false;
          meshcoreReconnectAttemptRef.current = 0;
          meshcoreIsReconnectingRef.current = false;
        };
        try {
          try {
            await attachSerialSession();
          } catch (firstErr) {
            const firstSetupAbort = isMeshcoreSetupAbortError(firstErr);
            if (firstSetupAbort || opened) {
              throw firstErr;
            }
            console.debug(
              '[useMeshcoreRuntime] connectAutomatic serial open failed — retrying once',
            );
            await new Promise<void>((resolve) => {
              setTimeout(resolve, RF_SERIAL_OPEN_RETRY_DELAY_MS);
            });
            if (
              meshcoreSetupGenerationRef.current !== autoConnectSetupGen ||
              isProtocolRfAutoConnectCancelled('meshcore') ||
              (serialAttemptEpoch !== undefined &&
                getProtocolSerialRfAutoConnectEpoch('meshcore') !== serialAttemptEpoch)
            ) {
              console.debug(
                '[useMeshcoreRuntime] connectAutomatic serial retry skipped — superseded or cancelled',
              );
              throw firstErr;
            }
            opened = undefined;
            try {
              await attachSerialSession(true);
            } catch (e: unknown) {
              // catch-no-log-ok: the caller reports it, or the first one.
              throw isSerialPortTakenError(e) ? firstErr : e;
            }
          }
        } catch (err) {
          // A newer connect owns the session (state, connRef, listeners, params): this stale
          // attempt released its own open above and must not run the failure handler.
          if (meshcoreSetupGenerationRef.current !== autoConnectSetupGen) {
            throw err;
          }
          const isSetupAbort = isMeshcoreSetupAbortError(err);
          if (!isSetupAbort) {
            const normalized = normalizeMeshCoreError(err, 'meshcore.errors.serialNoAnswer');
            const stage = opened ? 'attachRfSession' : 'openMeshCoreTransport';
            console.warn(
              `mcL1234 [useMeshcoreRuntime] connectAutomatic serial error stage=${stage} ${errLikeToLogString(normalized)} raw=${errLikeToLogString(err)}`,
            );
            await handleRfConnectFailure('serial', opened?.driverIdentityId);
            throw normalized;
          }
          await handleRfConnectFailure('serial', opened?.driverIdentityId);
          throw err;
        } finally {
          bindSerialClaimAttemptEpoch('meshcore', undefined);
        }
      } else if (type === 'http') {
        const addr = httpAddress?.trim() ? httpAddress : resolveLastHttpAddress('meshcore');
        await connect('tcp', addr);
      }
      // BLE: requires user gesture — not supported for auto-connect
    },
    [prepareRfConnect, attachRfSession, handleRfConnectFailure, connect],
  );

  const disconnect = useCallback(async () => {
    meshcorePlannedRebootRef.current = false;
    meshcoreTelemetryPushClearRef.current();
    await finalizeDriverDisconnect({ disconnectDriver: true });
  }, [finalizeDriverDisconnect]);

  /** Captures the outbound path hash and records it for delivery attribution. */
  const recordMeshcoreOutboundPath = useCallback((destNodeId: number, hopsAway: number): string => {
    const outPathRaw = outPathMapRef.current.get(destNodeId);
    const sendPathBytes = outPathRaw && outPathRaw.length > 0 ? Array.from(outPathRaw) : [];
    const sendPathHash = sendPathBytes.length > 0 ? computePathHash(sendPathBytes) : '';
    if (sendPathBytes.length > 0) {
      usePathHistoryStore.getState().recordPathUpdated(destNodeId, sendPathBytes, hopsAway, false);
    }
    return sendPathHash;
  }, []);

  /** Schedules the DM ack timeout that marks the row failed and clears pending ack keys. */
  const scheduleMeshcoreDmAckTimeout = useCallback(
    (args: {
      ackKey: number;
      pendingMapKeys: number[];
      destNodeId: number;
      sendPathHash: string;
      estTimeout: number;
      /** Bucket the outbound row was saved under (bound at send time). */
      dbIdentityId: string;
    }): ReturnType<typeof setTimeout> => {
      const { ackKey, pendingMapKeys, destNodeId, sendPathHash, estTimeout, dbIdentityId } = args;
      return setTimeout(() => {
        for (const k of pendingMapKeys) pendingAcksRef.current.delete(k);
        if (sendPathHash) {
          usePathHistoryStore.getState().recordOutcome(destNodeId, sendPathHash, false);
        }
        setMessages((prev) =>
          prev.map((m) =>
            m.packetId != null &&
            meshcoreDmAckKeyU32(m.packetId) === ackKey &&
            m.status === 'sending'
              ? { ...m, status: 'failed' as const }
              : m,
          ),
        );
        void window.electronAPI.db
          .updateMeshcoreMessageStatus(dbIdentityId, ackKey, 'failed')
          .catch((e: unknown) => {
            console.warn(
              'mcL1237 [useMeshcoreRuntime] updateMeshcoreMessageStatus (timeout) error ' +
                errLikeToLogString(e),
            );
          });
      }, estTimeout);
    },
    [],
  );

  const sendMeshcoreDirectMessage = useCallback(
    async (text: string, channelIdx: number, destNodeId: number, replyId?: number) => {
      if (!connRef.current) {
        throw new Error(MESHCORE_ERR_NOT_CONNECTED);
      }
      const pubKey = pubKeyMapRef.current.get(destNodeId);
      if (!pubKey) {
        throw new Error('chatPanel.sendErrors.missingDestinationKey');
      }
      const sentAt = Date.now();
      const openWireCompat = isMeshcoreOpenWireCompatEnabled();
      const { wireText: textToSend, displayPayload } = resolveMeshcoreOutboundWireText({
        text,
        replyTo: replyId != null ? String(replyId) : undefined,
        channelIndex: channelIdx,
        destination: destNodeId,
        myNodeNum: myNodeNumRef.current,
        messages: readMeshcoreMessages(),
        openWireCompat,
      });
      const replyField: number | undefined =
        replyId != null && displayPayload.trim() && textToSend !== displayPayload
          ? replyId
          : undefined;
      // Optimistically add own message with 'sending' status (DM uses channel -1, not UI sendChannel)
      const tempMsg: ChatMessage = {
        sender_id: myNodeNumRef.current,
        sender_name: selfInfo?.name ?? 'Me',
        payload: displayPayload,
        meshcoreWireText: textToSend,
        channel: -1,
        timestamp: sentAt,
        status: 'sending',
        to: destNodeId,
        replyId: replyField,
      };
      setMessages((prev) => trimMeshcoreChatMessages([...prev, tempMsg]));

      // Calculate dynamic timeout based on hop count for multi-hop paths
      const destNode = getIdentityNode(meshcoreIdentityIdRef.current, destNodeId);
      const hopsAway = destNode?.hops_away ?? 0;

      try {
        const liveConn = connRef.current;
        const result = await meshcoreSendTextMessageWithNotFoundRestore(
          liveConn as unknown as Connection,
          pubKey,
          textToSend,
          async () => {
            const nodeForRadio = destNode ?? {
              node_id: destNodeId,
              long_name: '',
              hw_model: '',
              last_heard: 0,
              latitude: null,
              longitude: null,
            };
            await addMeshcoreNodeContactToRadio(
              liveConn,
              pubKey,
              nodeForRadio,
              repeaterRemoteRpcRef.current,
            );
            noteRadioContactReadded(
              radioContactPathLenByNodeRef.current,
              droppedOutPathByNodeRef.current,
              outPathMapRef.current,
              destNodeId,
            );
          },
          Math.floor(sentAt / 1000),
        );
        markMeshcoreCompanionTx();
        void fetchAndUpdateLocalStats().catch((e: unknown) => {
          console.warn(
            'mcL1235 [useMeshcoreRuntime] fetchAndUpdateLocalStats (DM send) error ' +
              errLikeToLogString(e),
          );
        });
        const ackCrc = result?.expectedAckCrc;
        const estTimeout = computeMeshcoreDmAckWaitMs(result?.estTimeout, hopsAway);

        if (ackCrc !== undefined) {
          const ackKey = meshcoreDmAckKeyU32(ackCrc);
          const pendingMapKeys = meshcorePendingDmAckMapKeys(ackCrc);
          // Update the temp message with the real packetId
          setMessages((prev) =>
            prev.map((m) =>
              m === tempMsg || (m.timestamp === sentAt && m.status === 'sending')
                ? { ...m, sender_id: myNodeNumRef.current, packetId: ackKey }
                : m,
            ),
          );
          // Persist the outgoing DM with packet_id for status tracking. Its ACK, timeout and
          // cancel update this same bucket, even after a mesh-profile switch.
          const dmDbIdentityId = meshcoreDbIdentityId(meshcoreIdentityIdRef.current);
          saveOutgoingMeshcoreDm({
            identityId: dmDbIdentityId,
            senderId: myNodeNumRef.current,
            senderName: selfInfo?.name ?? 'Me',
            payload: displayPayload,
            timestamp: sentAt,
            status: 'sending',
            packetId: ackKey,
            replyId: replyField,
            toNode: destNodeId,
            onError: (e: unknown) => {
              console.warn(
                'mcL1236 [useMeshcoreRuntime] saveMeshcoreMessage (outgoing) error ' +
                  errLikeToLogString(e),
              );
            },
          });

          // Capture outbound path for delivery outcome attribution
          const sendPathHash = recordMeshcoreOutboundPath(destNodeId, hopsAway);

          // Schedule failure timeout
          const timeoutId = scheduleMeshcoreDmAckTimeout({
            ackKey,
            pendingMapKeys,
            destNodeId,
            sendPathHash,
            estTimeout,
            dbIdentityId: dmDbIdentityId,
          });
          const pendingEntry: PendingDmAckEntry = {
            timeoutId,
            mapKeys: pendingMapKeys,
            canonicalPacketIdU32: ackKey,
            destNodeId,
            pathHash: sendPathHash,
            dbIdentityId: dmDbIdentityId,
          };
          for (const k of pendingMapKeys) {
            pendingAcksRef.current.set(k, pendingEntry);
          }
        } else {
          // No ackCrc — mark as acked immediately
          setMessages((prev) =>
            prev.map((m) =>
              m === tempMsg || (m.timestamp === sentAt && m.status === 'sending')
                ? { ...m, sender_id: myNodeNumRef.current, status: 'acked' as const }
                : m,
            ),
          );
          saveOutgoingMeshcoreDm({
            identityId: meshcoreDbIdentityId(meshcoreIdentityIdRef.current),
            senderId: myNodeNumRef.current,
            senderName: selfInfo?.name ?? 'Me',
            payload: displayPayload,
            timestamp: sentAt,
            status: 'acked',
            replyId: replyField,
            toNode: destNodeId,
            onError: (e: unknown) => {
              console.warn(
                'mcL1238 [useMeshcoreRuntime] saveMeshcoreMessage (outgoing-no-ack) error ' +
                  errLikeToLogString(e),
              );
            },
          });
        }
      } catch (e) {
        console.warn('mcL1239 [useMeshcoreRuntime] sendTextMessage error ' + errLikeToLogString(e));
        setMessages((prev) =>
          prev.map((m) =>
            m === tempMsg || (m.timestamp === sentAt && m.status === 'sending')
              ? { ...m, status: 'failed' as const }
              : m,
          ),
        );
      }
    },
    [
      selfInfo,
      fetchAndUpdateLocalStats,
      readMeshcoreMessages,
      recordMeshcoreOutboundPath,
      scheduleMeshcoreDmAckTimeout,
    ],
  );

  const sendMeshcoreChannelViaRadio = useCallback(
    async (args: {
      textToSend: string;
      displayPayload: string;
      channelIdx: number;
      sentAt: number;
      replyField: number | undefined;
      heardIdentityId: string | null;
      provisionalHeardId: string;
    }) => {
      const {
        textToSend,
        displayPayload,
        channelIdx,
        sentAt,
        replyField,
        heardIdentityId,
        provisionalHeardId,
      } = args;
      try {
        await runMeshcoreUserTxWithLiveTcp(async () => {
          const liveConn = connRef.current;
          if (!liveConn) throw new Error('Not connected to radio');
          const work = meshcoreSendChannelTextMessageWithTimestamp(
            liveConn as unknown as Connection,
            channelIdx,
            textToSend,
            Math.floor(sentAt / 1000),
          );
          if (
            isMeshcoreTcpOpenHopDeadAccepted() ||
            meshcoreOpenHopUserTxReopenInFlightRef.current
          ) {
            trackMeshcoreTcpUserTxSend(work);
          }
          await work;
        });
      } catch (txErr) {
        if (heardIdentityId) {
          clearHeardRepeatWindowIfMessage(heardIdentityId, provisionalHeardId);
          useRelayCoverageStore.getState().remove(heardIdentityId, provisionalHeardId);
        }
        throw txErr;
      }
      markMeshcoreCompanionTx();
      void fetchAndUpdateLocalStats().catch((e: unknown) => {
        console.warn(
          'mcL1240 [useMeshcoreRuntime] fetchAndUpdateLocalStats (channel send) error ' +
            errLikeToLogString(e),
        );
      });
      const channelMsgId = addMessage({
        sender_id: myNodeNumRef.current,
        sender_name: selfInfo?.name ?? 'Me',
        payload: displayPayload,
        channel: channelIdx,
        timestamp: sentAt,
        status: 'acked',
        replyId: replyField,
      }).canonicalId;
      if (channelMsgId && heardIdentityId && channelMsgId !== provisionalHeardId) {
        renameHeardRepeatWindowMessageId(heardIdentityId, provisionalHeardId, channelMsgId);
        useRelayCoverageStore
          .getState()
          .renameMessage(heardIdentityId, provisionalHeardId, channelMsgId);
      }
    },
    [addMessage, fetchAndUpdateLocalStats, runMeshcoreUserTxWithLiveTcp, selfInfo],
  );

  const sendMeshcoreChannelViaMqtt = useCallback(
    async (args: {
      textToSend: string;
      displayPayload: string;
      channelIdx: number;
      sentAt: number;
      replyField: number | undefined;
    }) => {
      const { textToSend, displayPayload, channelIdx, sentAt, replyField } = args;
      await window.electronAPI.mqtt.publishMeshcore({
        text: textToSend,
        channelIdx,
        senderNodeId: myNodeNumRef.current || undefined,
        senderName: selfInfo?.name,
        timestamp: sentAt,
      });
      addMessage({
        sender_id: myNodeNumRef.current,
        sender_name: selfInfo?.name ?? 'Me',
        payload: displayPayload,
        meshcoreWireText: textToSend,
        channel: channelIdx,
        timestamp: sentAt,
        status: 'acked',
        receivedVia: 'mqtt',
        replyId: replyField,
      });
    },
    [addMessage, selfInfo],
  );

  const sendMeshcoreChannelMessage = useCallback(
    async (text: string, channelIdx: number, replyId?: number) => {
      const sentAt = Date.now();
      const openWireCompat = isMeshcoreOpenWireCompatEnabled();
      const { wireText: textToSend, displayPayload } = resolveMeshcoreOutboundWireText({
        text,
        replyTo: replyId != null ? String(replyId) : undefined,
        channelIndex: channelIdx,
        myNodeNum: myNodeNumRef.current,
        messages: readMeshcoreMessages(),
        openWireCompat,
      });
      const replyField: number | undefined =
        replyId != null && displayPayload.trim() && textToSend !== displayPayload
          ? replyId
          : undefined;
      try {
        const hadRadioConn =
          connRef.current != null ||
          isMeshcoreTcpOpenHopDeadAccepted() ||
          meshcoreOpenHopUserTxReopenInFlightRef.current ||
          meshcoreTcpBridgeDeadRef.current;
        const heardIdentityId = meshcoreIdentityIdRef.current;
        const provisionalHeardId = `out:mc-ch:${sentAt}:${channelIdx}`;
        if (hadRadioConn && heardIdentityId) {
          // Open before TX so fast repeater overhears during send can still credit.
          openHeardRepeatWindow(
            heardIdentityId,
            provisionalHeardId,
            undefined,
            undefined,
            selfInfo?.name
              ? {
                  channelIndex: channelIdx,
                  senderName: selfInfo.name,
                  wireText: textToSend,
                  sentAtSec: Math.floor(sentAt / 1000),
                }
              : undefined,
          );
        }
        if (hadRadioConn) {
          await sendMeshcoreChannelViaRadio({
            textToSend,
            displayPayload,
            channelIdx,
            sentAt,
            replyField,
            heardIdentityId,
            provisionalHeardId,
          });
        } else if (mqttStatusRef.current === 'connected') {
          await sendMeshcoreChannelViaMqtt({
            textToSend,
            displayPayload,
            channelIdx,
            sentAt,
            replyField,
          });
        } else {
          throw new Error('Not connected — connect radio or MQTT to send channel messages');
        }
      } catch (e) {
        console.warn(
          'mcL1242 [useMeshcoreRuntime] sendChannelTextMessage / publishMeshcore error ' +
            errLikeToLogString(e),
        );
        throw e;
      }
    },
    [readMeshcoreMessages, selfInfo, sendMeshcoreChannelViaMqtt, sendMeshcoreChannelViaRadio],
  );

  const sendMessage = useCallback(
    async (text: string, channelIdx: number, destNodeId?: number, replyId?: number) => {
      if (destNodeId !== undefined) {
        await sendMeshcoreDirectMessage(text, channelIdx, destNodeId, replyId);
        return;
      }
      await sendMeshcoreChannelMessage(text, channelIdx, replyId);
    },
    [sendMeshcoreDirectMessage, sendMeshcoreChannelMessage],
  );

  const readChatContacts = useCallback(
    async (conn: MeshCoreConnection, generation: number) => {
      try {
        return await fetchMeshcoreContactsForInit(conn, {
          totalTimeoutMs: MESHCORE_INIT_TIMEOUT_MS,
          isCancelled: () => meshcoreSetupGenerationRef.current !== generation,
        });
      } catch (error) {
        // Only an incomplete dump can still own untagged replies after rejection.
        if (
          (error instanceof MeshcoreContactsStallError ||
            error instanceof MeshcoreContactsTimeoutError) &&
          connRef.current === conn &&
          meshcoreSetupGenerationRef.current === generation
        ) {
          await disconnect().catch((closeError: unknown) => {
            console.warn(
              'mcL1243 [useMeshcoreRuntime] close after contact stall failed ' +
                errLikeToLogString(closeError),
            );
          });
        }
        throw error;
      }
    },
    [disconnect],
  );

  const radioChatSyncInFlightRef = useRef<Promise<void> | null>(null);
  const refreshContacts = useCallback(async () => {
    const conn = connRef.current;
    if (!conn) return;
    const generation = meshcoreSetupGenerationRef.current;
    const assertCurrent = () => {
      if (connRef.current !== conn || meshcoreSetupGenerationRef.current !== generation)
        throw new Error('Radio disconnected during contact refresh');
    };
    try {
      await radioChatSyncInFlightRef.current?.catch((e: unknown) => {
        console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);
      });
      assertCurrent();
      await runRadioChatOperation(conn, async () => {
        const radioSnapshotBefore = new Date().toISOString();
        const contactList = meshcoreContactListOrigin(myNodeNumRef.current);

        const contactsRaw = await readChatContacts(conn, generation);
        assertCurrent();
        const contacts = await retryRadioRemoveDeletedContacts(conn, contactsRaw, contactList);
        assertCurrent();
        setMeshcoreContactsForTelemetry(contacts);
        setMeshcoreRadioContactsLoaded(true);
        setMeshcorePubKeyHexByNodeId(mergeMeshcorePubKeyHexFromContacts(contacts, selfInfo));
        const previousNodesBaseline = meshcorePreviousNodesBaselineForBuild();
        const newNodes = await buildNodesFromContacts(contacts, contactList.profileId, {
          self: selfInfo,
          myNodeId: myNodeNumRef.current,
          previousNodes: previousNodesBaseline,
          contactsFromRadio: true,
          deferDbMerge: true,
          deferPathHistory: true,
          assertCurrent,
          awaitPersistence: true,
          radioSnapshotBefore: isCompleteMeshcoreContactList(contactsRaw)
            ? radioSnapshotBefore
            : undefined,
        });
        applyMeshcoreNodesToUi(newNodes);
        const identityId = meshcoreIdentityIdRef.current;
        if (identityId) {
          repairMeshcoreChannelSenderIdsInStore(identityId);
        }
        await deferMeshcoreDbContactMerge(newNodes, previousNodesBaseline, assertCurrent);

        const radioMax = getMeshcoreRadioMaxContacts();
        if (
          !meshcoreReportedMaxContactsIsProtocolCeiling(radioMax) &&
          contacts.length > meshcoreContactThresholds(radioMax).warning
        ) {
          console.warn(
            `mcL1244 [useMeshcoreRuntime] refreshContacts: radio contacts near limit (${contacts.length}/${radioMax})`,
          );
        }
        maybeRequestMeshcoreAutoOffloadForCount(
          contacts.length,
          isCompleteMeshcoreContactList(contactsRaw),
        );
      });
    } catch (e) {
      console.error('mcL1245 [useMeshcoreRuntime] refreshContacts error ' + errLikeToLogString(e));
      throw e;
    }
  }, [
    buildNodesFromContacts,
    readChatContacts,
    meshcorePreviousNodesBaselineForBuild,
    selfInfo,
    applyMeshcoreNodesToUi,
    deferMeshcoreDbContactMerge,
  ]);

  const syncRadioChats = useCallback((): Promise<void> => {
    const conn = connRef.current;
    if (radioChatSyncInFlightRef.current) return radioChatSyncInFlightRef.current;
    if (!conn || !meshcoreDeviceConfiguredRef.current)
      return Promise.reject(new Error('Radio is not connected'));
    const generation = meshcoreSetupGenerationRef.current;
    const assertCurrent = () => {
      if (connRef.current !== conn || meshcoreSetupGenerationRef.current !== generation) {
        throw new Error('Radio disconnected during chat sync');
      }
    };
    const work = (async () => {
      await waitForRadioChatSetup(() => meshcoreInitConnInFlightRef.current, assertCurrent);
      return runRadioChatOperation(conn, async () => {
        const radioSnapshotBefore = new Date().toISOString();
        const contactList = meshcoreContactListOrigin(myNodeNumRef.current);
        const snapshot = await readRadioChats(
          {
            getContacts: () => readChatContacts(conn, generation),
            getChannels: () => readRadioChannels(conn, assertCurrent),
          },
          assertCurrent,
        );
        const contacts = await retryRadioRemoveDeletedContacts(
          conn,
          snapshot.contacts,
          contactList,
        );
        assertCurrent();
        const previousNodes = meshcorePreviousNodesBaselineForBuild();
        const merged = await buildNodesFromContacts(contacts, contactList.profileId, {
          self: selfInfo,
          myNodeId: myNodeNumRef.current,
          previousNodes,
          contactsFromRadio: true,
          deferDbMerge: true,
          deferPathHistory: true,
          assertCurrent,
          awaitPersistence: true,
          radioSnapshotBefore: isCompleteMeshcoreContactList(snapshot.contacts)
            ? radioSnapshotBefore
            : undefined,
        });
        assertCurrent();
        applyMeshcoreNodesToUi(merged);
        setChannels((previous) => reconcileRadioChatChannels(previous, snapshot.channels));
        setChannelDumpReady(true);
        setChannelDumpComplete(true);
        setChannelDumpSendReady(true);
        const ownerNodeId = myNodeNumRef.current;
        if (ownerNodeId > 0) {
          setChannelListNodeId(ownerNodeId);
          channelListNodeIdRef.current = ownerNodeId;
        }
        setMeshcoreContactsForTelemetry(contacts);
        setMeshcoreRadioContactsLoaded(true);
        setMeshcorePubKeyHexByNodeId(mergeMeshcorePubKeyHexFromContacts(contacts, selfInfo));
        await deferMeshcoreDbContactMerge(merged, previousNodes, assertCurrent);
        maybeRequestMeshcoreAutoOffloadForCount(
          contacts.length,
          isCompleteMeshcoreContactList(snapshot.contacts),
        );
      });
    })();
    radioChatSyncInFlightRef.current = work;
    void work
      .finally(() => {
        if (radioChatSyncInFlightRef.current === work) radioChatSyncInFlightRef.current = null;
      })
      .catch((e: unknown) => {
        console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);
      });
    return work;
  }, [
    applyMeshcoreNodesToUi,
    buildNodesFromContacts,
    readChatContacts,
    deferMeshcoreDbContactMerge,
    meshcorePreviousNodesBaselineForBuild,
    selfInfo,
  ]);

  const sendAdvert = useCallback(async () => {
    const conn = connRef.current;
    if (!conn) {
      throw new Error('Not connected to radio');
    }
    // Bind this async attempt to the identity, profile, and radio that owned the connection
    // when it started; a superseded attempt must not transmit on the retired handle.
    const setupGen = meshcoreSetupGenerationRef.current;
    const identityId = meshcoreIdentityIdRef.current;
    const profileIdentityId = getActiveMeshProfileHistoryIdentityId('meshcore');
    const isCurrent = (): boolean =>
      connRef.current === conn &&
      meshcoreSetupGenerationRef.current === setupGen &&
      meshcoreIdentityIdRef.current === identityId &&
      getActiveMeshProfileHistoryIdentityId('meshcore') === profileIdentityId;
    try {
      await ensureMeshcoreDefaultFloodScopeForConnection(
        conn,
        isMeshcoreDefaultFloodScopeSupported(state.companionProtocolVersion),
        meshcoreDefaultFloodScopeVerificationRef.current,
        isCurrent,
        setState,
      );
    } catch (e: unknown) {
      // A superseded connection is a real loss of ownership, not an unreadable scope: propagate
      // it so callers do not report a flood advert sent on a retired handle.
      if (isMeshcoreDefaultFloodScopeSupersededError(e)) throw e;
      // Refreshing the displayed scope is best-effort; the radio keeps sending adverts with
      // its persisted default scope even when the read query fails or times out.
      console.debug(
        '[renderer/runtime/useMeshcoreRuntime] sendAdvert: default flood scope refresh failed',
        e,
      );
    }
    if (!isCurrent()) throw meshcoreDefaultFloodScopeSupersededError();
    try {
      await withTimeout(
        conn.sendFloodAdvert(),
        MESHCORE_SEND_FLOOD_ADVERT_TIMEOUT_MS,
        'MeshCore send flood advert',
      );
    } catch (e: unknown) {
      if (e == null || (e instanceof Error && e.message === '')) {
        console.warn('mcL1246 [useMeshcoreRuntime] sendAdvert: empty rejection from radio');
        throw new Error('MeshCore advert rejected by radio');
      }
      throw e;
    }
  }, [state.companionProtocolVersion]);

  const sendZeroHopAdvert = useCallback(async () => {
    const conn = connRef.current;
    if (!conn) {
      throw new Error('Not connected to radio');
    }
    try {
      await withTimeout(
        conn.sendZeroHopAdvert(),
        MESHCORE_SEND_FLOOD_ADVERT_TIMEOUT_MS,
        'MeshCore send zero-hop advert',
      );
    } catch (e: unknown) {
      if (e == null || (e instanceof Error && e.message === '')) {
        console.warn('mcL1247 [useMeshcoreRuntime] sendZeroHopAdvert: empty rejection from radio');
        throw new Error('MeshCore zero-hop advert rejected by radio');
      }
      throw e;
    }
  }, []);

  const applyMeshcoreFloodScopeHashtag = useCallback(async (hashtag: string) => {
    const conn = connRef.current;
    if (!conn) throw new Error('Not connected to radio');
    await applyMeshcoreFloodScope(conn, hashtag);
    // An explicit saved-scope apply supersedes any deferred restore of the old setting.
    clearPendingMeshcoreFloodScopeRestores();
  }, []);

  const applyMeshcoreDefaultFloodScope = useCallback(
    async (name: string): Promise<void> => {
      const conn = connRef.current;
      if (!conn) throw new Error('Not connected to radio');
      if (!isMeshcoreDefaultFloodScopeSupported(state.companionProtocolVersion)) {
        throw new Error('Flood advert scope requires companion firmware v1.15.0 or newer');
      }
      await setMeshcoreDefaultFloodScopeForConnection(
        conn,
        name.trim() ? name : null,
        meshcoreDefaultFloodScopeVerificationRef.current,
        () => connRef.current === conn,
        setState,
      );
    },
    [state.companionProtocolVersion],
  );

  const applyMeshcorePathHashMode = useCallback(
    async (mode: MeshcorePathHashMode) => {
      const conn = connRef.current;
      if (!conn) throw new Error('Not connected to radio');
      if (!isMeshcorePathHashMode(mode)) {
        throw new Error('Invalid path hash mode');
      }
      const fw = state.firmwareVersion;
      if (
        mode !== 0 &&
        !meshcoreCompanionSupportsMultibytePathHash(
          fw,
          meshcoreDeviceReportedPathHashModeRef.current,
        )
      ) {
        throw new Error('Path hash mode requires companion firmware v1.14.0 or newer');
      }
      if (typeof conn.setPathHashMode === 'function') {
        await conn.setPathHashMode(mode);
      } else {
        await setMeshcorePathHashModeOnRadio(conn, mode);
      }
      setState((prev) => ({ ...prev, pathHashMode: mode }));
    },
    [state.firmwareVersion],
  );

  const syncClock = useCallback(async () => {
    if (!connRef.current) return;
    await connRef.current.syncDeviceTime();
  }, []);

  const reboot = useCallback(async () => {
    if (!connRef.current) return;
    try {
      await connRef.current.reboot();
    } catch (e) {
      console.warn('mcL1248 [useMeshcoreRuntime] reboot error ' + errLikeToLogString(e));
    }
    await disconnect();
  }, [disconnect]);

  const companionCli = useMeshcoreCompanionCli({
    connRef,
    companionProtocolVersion: state.companionProtocolVersion,
    plannedRebootRef: meshcorePlannedRebootRef,
    connectionLostRef: handleMeshcoreConnectionLostRef,
    disconnect,
  });

  /** True when the radio/session changed while an await was in flight. */
  const isMeshcoreSessionStale = useCallback(
    (setupGen: number, identityId: string | null, conn: MeshCoreConnection | null): boolean =>
      meshcoreSetupGenerationRef.current !== setupGen ||
      meshcoreIdentityIdRef.current !== identityId ||
      connRef.current !== conn,
    [],
  );

  const forgetContactAdvert = useCallback(
    async (nodeId: number) => {
      const identityId = meshcoreIdentityIdRef.current;
      const setupGen = meshcoreSetupGenerationRef.current;
      const conn = connRef.current;
      await window.electronAPI.db.forgetMeshcoreContactAdvert(
        meshcoreDbIdentityId(identityId),
        nodeId,
      );
      // Drop mutations if the radio/session changed while the DB call was in flight.
      // Do not gate on pubKeyMap object identity — a staged contacts refresh may replace the Map.
      if (isMeshcoreSessionStale(setupGen, identityId, conn)) return;
      if (identityId) {
        useNodeStore.setState((s) => {
          const byId = s.nodes[identityId] ?? {};
          const existing = byId[nodeId];
          if (!existing) return s;
          return {
            nodes: {
              ...s.nodes,
              [identityId]: {
                ...byId,
                [nodeId]: { ...existing, lastHeardAt: undefined },
              },
            },
          };
        });
      }
      // MeshNode.last_heard is a number; 0 is the cleared value adapters use when absent.
      // Prefer the identity-store snapshot so newer fields survive a stale useState prev map.
      setNodes((prev) => {
        const existing = readMeshcoreNodes().get(nodeId) ?? prev.get(nodeId);
        if (!existing) return prev;
        const next = new Map(prev);
        next.set(nodeId, { ...existing, last_heard: 0 });
        return next;
      });
      const pubKey = pubKeyMapRef.current.get(nodeId);
      if (pubKey && conn) {
        try {
          const contacts = await conn.getContacts();
          if (isMeshcoreSessionStale(setupGen, identityId, conn)) return;
          const contact = contacts.find((c) => {
            const key = c.publicKey;
            if (key?.length !== pubKey.length) return false;
            for (let i = 0; i < key.length; i++) if (key[i] !== pubKey[i]) return false;
            return true;
          });
          if (contact) {
            await conn.addOrUpdateContact(
              contact.publicKey,
              contact.type,
              contact.flags,
              contact.outPathLen ?? -1,
              contact.outPath ?? new Uint8Array(0),
              contact.advName ?? '',
              0,
              contact.advLat ?? 0,
              contact.advLon ?? 0,
            );
          }
        } catch (e) {
          console.warn(
            'mcL1249 [useMeshcoreRuntime] forgetContactAdvert radio update failed ' +
              errLikeToLogString(e),
          );
        }
      }
    },
    [isMeshcoreSessionStale, readMeshcoreNodes],
  );

  const cancelPendingDmAck = useCallback((packetId: number) => {
    const key = meshcoreDmAckKeyU32(packetId);
    const entry = pendingAcksRef.current.get(key);
    if (!entry) return false;
    clearTimeout(entry.timeoutId);
    for (const k of entry.mapKeys) {
      pendingAcksRef.current.delete(k);
    }
    const ackKey = entry.canonicalPacketIdU32;
    setMessages((prev) =>
      prev.map((m) =>
        m.packetId != null && meshcoreDmAckKeyU32(m.packetId) === ackKey && m.status === 'sending'
          ? { ...m, status: 'failed' as const }
          : m,
      ),
    );
    const identityId = meshcoreIdentityIdRef.current;
    if (identityId) {
      syncMeshcoreDmAckToMessageStore(identityId, ackKey, myNodeNumRef.current, 'failed');
    }
    void window.electronAPI.db
      .updateMeshcoreMessageStatus(
        entry.dbIdentityId ?? meshcoreDbIdentityId(identityId),
        ackKey,
        'failed',
      )
      .catch((e: unknown) => {
        console.warn(
          'mcL1250 [useMeshcoreRuntime] updateMeshcoreMessageStatus (cancel) error ' +
            errLikeToLogString(e),
        );
      });
    return true;
  }, []);

  const deleteNode = useCallback(
    async (nodeId: number) => {
      // The contact is deleted from the profile it is shown in, also when that is left meanwhile.
      const storeId = resolveMeshcoreStoreIdentityId();
      const { activeProfileId } = getMeshProfileState();
      const conn = connRef.current;
      const radioId = myNodeNumRef.current;
      // Tombstone first so concurrent MQTT/stub merges cannot resurrect during awaits.
      markMeshcoreLocallyDeletedContact(nodeId);
      requestMeshcoreRadioRemove(nodeId, conn ? radioId : undefined);
      // Capture the live key before cache cleanup removes it from pubKeyMapRef.
      const livePubKey = pubKeyMapRef.current.get(nodeId);
      forgetMeshcoreNodeSessionCaches(nodeId);
      meshcoreCancelRoomLogin(nodeId);
      meshcoreClearRoomSession(nodeId);
      radioContactFlagsByNodeRef.current.delete(nodeId);
      let pubKey = livePubKey;
      if (!pubKey) {
        const dbContacts = (await window.electronAPI.db.getMeshcoreContacts(
          meshcoreDbIdentityId(meshcoreIdentityIdRef.current),
        )) as MeshcoreContactDbRow[];
        const dbRow = dbContacts.find((c) => c.node_id === nodeId);
        if (dbRow) {
          const hex = dbRow.public_key.replace(/\s/g, '');
          const pairs = hex.match(/.{2}/g);
          if (pairs) {
            pubKey = new Uint8Array(pairs.map((b) => parseInt(b, 16)));
          }
        }
      }
      let radioRemoveFailed = false;
      if (pubKey && conn) {
        try {
          await removeMeshcoreContactFromRadio(conn, pubKey, radioId, activeProfileId);
        } catch (e) {
          radioRemoveFailed = true;
          console.warn(
            'mcL1251 [useMeshcoreRuntime] removeContact error ' +
              meshcoreRemoveContactErrorMessage(e),
          );
        }
      } else if (meshcoreIsChatStubNodeId(nodeId)) {
        // stub node: skip radio removal
      } else {
        // no pubKey: skip radio removal
      }
      // After a profile switch these maps hold the contacts of the other profile.
      if (resolveMeshcoreStoreIdentityId() === storeId) {
        pubKeyMapRef.current.delete(nodeId);
        // Remove the 6-byte prefix mapping too
        for (const [prefix, id] of pubKeyPrefixMapRef.current) {
          if (id === nodeId) {
            pubKeyPrefixMapRef.current.delete(prefix);
            break;
          }
        }
        setNodes((prev) => {
          const next = new Map(prev);
          next.delete(nodeId);
          return next;
        });
      }
      if (storeId) {
        removeNode(storeId, nodeId);
        // Drop queued RF writes first so a flush cannot recreate the contact after the row is deleted.
        discardNodeWrites(storeId, nodeId);
      }
      try {
        await window.electronAPI.db.deleteMeshcoreContact(meshcoreDbIdentityId(storeId), nodeId);
      } catch (e: unknown) {
        clearMeshcoreLocallyDeletedContact(nodeId, activeProfileId);
        console.warn(
          'mcL1252 [useMeshcoreRuntime] deleteMeshcoreContact error ' + errLikeToLogString(e),
        );
      }
      if (radioRemoveFailed) {
        pushAppToast(i18n.t('meshcore.errors.removeContactFailed'), 'warning');
      }
    },
    [resolveMeshcoreStoreIdentityId],
  );

  const clearRawPackets = useCallback(() => {
    setRawPackets([]);
  }, []);

  /** `storeId`: the store bucket from before the clear, as the profile can be left meanwhile. */
  const applyMeshcoreContactRemoval = useCallback(
    (storeId: string | null, removedNodeIds: number[], radioRemoveFailures: number) => {
      if (radioRemoveFailures > 0) {
        pushAppToast(i18n.t('meshcore.errors.removeContactFailed'), 'warning');
      }
      const removedIds = new Set(removedNodeIds);
      if (storeId) {
        for (const id of removedIds) removeNode(storeId, id);
      }
      // After a profile switch the maps below hold the contacts of the other profile.
      if (resolveMeshcoreStoreIdentityId() !== storeId) return;
      setNodes((prev) => {
        const next = new Map(prev);
        for (const id of removedIds) next.delete(id);
        return next;
      });
      for (const id of removedIds) {
        pubKeyMapRef.current.delete(id);
        outPathMapRef.current.delete(id);
        radioContactPathLenByNodeRef.current.delete(id);
        radioContactFlagsByNodeRef.current.delete(id);
        meshcoreCancelRoomLogin(id);
        meshcoreClearRoomSession(id);
      }
      for (const [prefix, id] of pubKeyPrefixMapRef.current) {
        if (removedIds.has(id)) pubKeyPrefixMapRef.current.delete(prefix);
      }
      setMeshcorePubKeyHexByNodeId((prev) => {
        const next = new Map(prev);
        for (const id of removedIds) next.delete(id);
        return next;
      });
    },
    [resolveMeshcoreStoreIdentityId],
  );

  const clearAllRepeaters = useCallback(async () => {
    const profileIdentityId = getActiveMeshProfileHistoryIdentityId('meshcore');
    const storeId = resolveMeshcoreStoreIdentityId();
    const dbIdentityId = meshcoreDbIdentityId(meshcoreIdentityIdRef.current);
    const startedOnRadio = connRef.current != null;
    let dbContacts: MeshcoreContactDbRow[];
    try {
      dbContacts = (await window.electronAPI.db.getMeshcoreContacts(
        dbIdentityId,
      )) as MeshcoreContactDbRow[];
    } catch (e: unknown) {
      console.warn(
        'mcL1253 [useMeshcoreRuntime] clearAllRepeaters getMeshcoreContacts error ' +
          errLikeToLogString(e),
      );
      throw e instanceof Error ? e : new Error(String(e));
    }
    // After a profile switch the radio and the nodes are those of the other profile.
    const profileLeft = getActiveMeshProfileHistoryIdentityId('meshcore') !== profileIdentityId;
    const conn = profileLeft ? null : connRef.current;
    const { removedNodeIds, radioRemoveFailures } = await clearMeshcoreRepeaters({
      conn,
      selfNodeId: myNodeNumRef.current,
      nodes: profileLeft ? new Map() : latest_nodesRef.current,
      dbContacts,
      clearDbRepeaters: () => window.electronAPI.db.clearMeshcoreRepeaters(dbIdentityId),
    });
    // The radio it was started on still has its repeaters.
    const leftOnRadio = startedOnRadio && !conn ? 1 : 0;
    applyMeshcoreContactRemoval(storeId, removedNodeIds, radioRemoveFailures + leftOnRadio);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current runtime snapshots; original deps still drive recompute timing.
  }, [applyMeshcoreContactRemoval, nodes, resolveMeshcoreStoreIdentityId]);

  const clearAllRooms = useCallback(async () => {
    const sessionConn = connRef.current;
    const sessionIdentity = meshcoreIdentityIdRef.current;
    const sessionGeneration = meshcoreSetupGenerationRef.current;
    const sessionStillCurrent = (): boolean =>
      connRef.current === sessionConn &&
      meshcoreIdentityIdRef.current === sessionIdentity &&
      meshcoreSetupGenerationRef.current === sessionGeneration;

    const dbIdentityId = meshcoreDbIdentityId(sessionIdentity);
    let dbContacts: MeshcoreContactDbRow[];
    try {
      dbContacts = (await window.electronAPI.db.getMeshcoreContacts(
        dbIdentityId,
      )) as MeshcoreContactDbRow[];
    } catch (e: unknown) {
      console.warn(
        'mcL1254 [useMeshcoreRuntime] clearAllRooms getMeshcoreContacts error ' +
          errLikeToLogString(e),
      );
      throw e instanceof Error ? e : new Error(String(e));
    }

    // Disconnected: DB/UI-only clear — do not enter the radio chat operation lane.
    if (!sessionConn) {
      if (!sessionStillCurrent()) return;
      const { removedNodeIds, radioRemoveFailures } = await clearMeshcoreRooms({
        conn: null,
        selfNodeId: myNodeNumRef.current,
        nodes: latest_nodesRef.current,
        dbContacts,
        clearDbRooms: () => window.electronAPI.db.clearMeshcoreRooms(dbIdentityId),
      });
      if (!sessionStillCurrent()) return;
      applyMeshcoreContactRemoval(
        resolveMeshcoreStoreIdentityId(),
        removedNodeIds,
        radioRemoveFailures,
      );
      return;
    }

    if (!sessionStillCurrent()) return;
    const { removedNodeIds, radioRemoveFailures } = await runRadioChatOperation(
      sessionConn,
      async () => {
        if (!sessionStillCurrent()) {
          return { removedNodeIds: [] as number[], radioRemoveFailures: 0 };
        }
        return clearMeshcoreRooms({
          conn: sessionConn,
          selfNodeId: myNodeNumRef.current,
          nodes: latest_nodesRef.current,
          dbContacts,
          clearDbRooms: () => window.electronAPI.db.clearMeshcoreRooms(dbIdentityId),
        });
      },
    );
    if (!sessionStillCurrent()) return;
    applyMeshcoreContactRemoval(
      resolveMeshcoreStoreIdentityId(),
      removedNodeIds,
      radioRemoveFailures,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current runtime snapshots; original deps still drive recompute timing.
  }, [applyMeshcoreContactRemoval, nodes, resolveMeshcoreStoreIdentityId]);

  const clearStoredMeshcoreContacts = useCallback(
    async (storeId: string | null) => {
      const myId = myNodeNumRef.current;
      try {
        await window.electronAPI.db.clearMeshcoreContacts(meshcoreDbIdentityId(storeId));
      } catch (e: unknown) {
        console.warn(
          'mcL1257 [useMeshcoreRuntime] clearMeshcoreContacts DB error ' + errLikeToLogString(e),
        );
        throw e instanceof Error ? e : new Error(String(e));
      }
      // After a profile switch the runtime holds the contacts of the other profile.
      if (resolveMeshcoreStoreIdentityId() !== storeId) return;
      setMeshcoreContactsForTelemetry([]);
      setNodes((prev) => {
        const self = prev.get(myId);
        if (myId === 0) return new Map();
        const next = new Map<number, MeshNode>();
        if (self) next.set(myId, self);
        return next;
      });
      const pk = pubKeyMapRef.current.get(myId);
      pubKeyMapRef.current.clear();
      pubKeyPrefixMapRef.current.clear();
      outPathMapRef.current.clear();
      radioContactPathLenByNodeRef.current.clear();
      radioContactFlagsByNodeRef.current.clear();
      if (pk && myId !== 0) {
        pubKeyMapRef.current.set(myId, pk);
        const prefix = Array.from(pk.slice(0, 6))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
        pubKeyPrefixMapRef.current.set(prefix, myId);
        setMeshcorePubKeyHexByNodeId(new Map([[myId, bytesToHex(pk)]]));
      } else {
        setMeshcorePubKeyHexByNodeId(new Map());
      }
    },
    [resolveMeshcoreStoreIdentityId],
  );

  const clearAllMeshcoreContacts = useCallback(async () => {
    const storeId = resolveMeshcoreStoreIdentityId();
    const conn = connRef.current;
    const myId = myNodeNumRef.current;
    if (conn && myId !== 0) {
      let raw: Awaited<ReturnType<typeof conn.getContacts>>;
      try {
        raw = await conn.getContacts();
      } catch (e: unknown) {
        console.warn(
          'mcL1256 [useMeshcoreRuntime] clearAllMeshcoreContacts getContacts error ' +
            errLikeToLogString(e),
        );
        throw e instanceof Error ? e : new Error(String(e));
      }
      for (const c of raw) {
        const id = pubkeyToNodeId(c.publicKey);
        if (id === myId) continue;
        await conn.removeContact(c.publicKey).catch((e: unknown) => {
          console.warn(
            'mcL1255 [useMeshcoreRuntime] clearAllMeshcoreContacts removeContact error ' +
              meshcoreRemoveContactErrorMessage(e),
          );
        });
      }
    }
    await clearStoredMeshcoreContacts(storeId);
  }, [clearStoredMeshcoreContacts, resolveMeshcoreStoreIdentityId]);

  const offloadContactsFromRadio = useCallback(
    async (options?: MeshcoreOffloadFromRadioOptions): Promise<number> => {
      const { signal, onProgress, confirmFull } = options ?? {};
      const conn = connRef.current;
      if (!conn) {
        throw new Error('Not connected to radio');
      }
      const myId = myNodeNumRef.current;
      const identityId = meshcoreIdentityIdRef.current;
      const dbIdentityId = meshcoreDbIdentityId(identityId);
      const listed = await getMeshcoreContacts(conn);
      const onRadio = listed.filter((c) => pubkeyToNodeId(c.publicKey) !== myId);
      throwIfMeshcoreOffloadAborted(signal);
      if (confirmFull && !confirmFull(onRadio.length, isCompleteMeshcoreContactList(listed))) {
        return 0;
      }
      const raw = confirmFull ? await withoutMeshcoreFavorites(onRadio, dbIdentityId) : onRadio;
      const contacts = raw.map(meshcoreContactRawFromDevice);
      const now = new Date().toISOString();
      const pendingDbRows: ReturnType<typeof contactToDbRow>[] = [];
      const liveNodes = readMeshcoreNodes();
      const nicknameMap = nicknameMapRef.current;
      for (const contact of contacts) {
        const id = pubkeyToNodeId(contact.publicKey);
        pendingDbRows.push(
          buildOffloadedContactRow({
            contact,
            now,
            prevNode: liveNodes.get(id),
            nickname: nicknameMap.get(id),
            prevHops: getIdentityNode(identityId, id)?.hops_away,
          }),
        );
      }
      const toRemove = pendingDbRows.length;
      await saveOffloadedContactRows(pendingDbRows, onProgress, dbIdentityId);
      throwIfMeshcoreOffloadAborted(signal);
      // Offloaded contacts leave the radio but stay in SQLite — keep their pubkey
      // hex in the map so the Contacts list / node detail can still show/copy the real key.
      setMeshcorePubKeyHexByNodeId((prev) => {
        const next = new Map(prev);
        for (const contact of contacts) {
          const id = pubkeyToNodeId(contact.publicKey);
          if (id !== 0) next.set(id, bytesToHex(contact.publicKey));
        }
        return next;
      });
      let removed = 0;
      for (const c of raw) {
        throwIfMeshcoreOffloadAborted(signal, removed);
        // The user can star a contact while the others are saved or removed.
        const starred = getIdentityNode(identityId, pubkeyToNodeId(c.publicKey))?.favorited;
        if (confirmFull && starred) continue;
        try {
          await conn.removeContact(c.publicKey);
          removed += 1;
          onProgress?.({ phase: 'removing', current: removed, total: toRemove });
          // The row was saved as on the radio; it has just left it.
          await window.electronAPI.db.markMeshcoreContactOffRadio(
            dbIdentityId,
            bytesToHex(c.publicKey),
          );
        } catch (e: unknown) {
          if (isMeshcoreOffloadAbortError(e)) {
            throw e;
          }
          console.warn(
            'mcL1259 [useMeshcoreRuntime] offloadContactsFromRadio removeContact error ' +
              meshcoreRemoveContactErrorMessage(e),
          );
        }
      }
      return removed;
    },
    [readMeshcoreNodes],
  );

  const setOwner = useCallback(
    async (owner: { longName: string; shortName: string; isLicensed: boolean }) => {
      if (!connRef.current) {
        console.warn('mcL1260 [useMeshcoreRuntime] setOwner: connRef.current is null, aborting');
        return;
      }
      try {
        await connRef.current.setAdvertName(owner.longName);
      } catch (e) {
        console.error('mcL1261 [useMeshcoreRuntime] setAdvertName threw: ' + errLikeToLogString(e));
        throw e;
      }
      setSelfInfo((prev) => (prev ? { ...prev, name: owner.longName } : prev));
    },
    [],
  );

  const captureMeshcoreRadioWriteToken = useCallback(
    () => createMeshcoreRadioWriteToken(connRef.current, meshcoreSetupGenerationRef.current),
    [],
  );

  const isMeshcoreRadioWriteTokenCurrent = useCallback(
    (token: MeshcoreRadioWriteToken) =>
      token.connection === connRef.current &&
      token.setupGeneration === meshcoreSetupGenerationRef.current,
    [],
  );

  const setRadioParamsWithToken = useCallback(
    async (
      token: MeshcoreRadioWriteToken,
      p: { freq: number; bw: number; sf: number; cr: number; txPower: number },
      expected?: { freq: number; bw: number; sf: number; cr: number; txPower: number },
    ) => {
      await applyMeshcoreRadioParamsWithToken(
        token,
        p,
        {
          connRef,
          setupGenerationRef: meshcoreSetupGenerationRef,
          selfInfoRef,
          setSelfInfo,
        },
        expected,
      );
    },
    [],
  );

  const setRadioParams = useCallback(
    async (p: { freq: number; bw: number; sf: number; cr: number; txPower: number }) => {
      await runExclusiveRadioWrite('meshcore:', async () => {
        const token = captureMeshcoreRadioWriteToken();
        if (!token) {
          console.warn(
            'mcL1262 [useMeshcoreRuntime] setRadioParams: connRef.current is null, aborting',
          );
          throw new Error('Not connected to radio');
        }
        await setRadioParamsWithToken(token, p);
        clearMeshcoreScanRecoveryAfterOperatorWrite(meshcoreIdentityIdRef.current);
      });
    },
    [captureMeshcoreRadioWriteToken, setRadioParamsWithToken],
  );

  const getCurrentMeshcoreRadioParams = useCallback(
    () => readMeshcoreRadioParams(selfInfoRef.current),
    [],
  );

  const sendPositionToDeviceMeshCore = useCallback(
    async (lat: number, lon: number) => {
      const conn = connRef.current;
      const setupGen = meshcoreSetupGenerationRef.current;
      if (!conn) return;
      if (!canTransmitLocation({ protocol: 'meshcore' })) return;
      const latInt = Math.round(lat * MESHCORE_COORD_SCALE);
      const lonInt = Math.round(lon * MESHCORE_COORD_SCALE);
      try {
        await conn.setAdvertLatLong(latInt, lonInt);
        if (connRef.current !== conn || meshcoreSetupGenerationRef.current !== setupGen) return;
        // The radio now advertises this point. Cache it so clearing a saved location cannot
        // fall back to the connect-time advert and share that stale fix back to the radio.
        // (0,0) is a no-fix write: drop a cached advert, but keep a live GPS fix.
        if (lat === 0 && lon === 0) {
          if (readRadioSelfPosition('meshcore')?.origin !== 'live') {
            clearRadioSelfPosition('meshcore');
          }
        } else {
          recordRadioSelfPosition('meshcore', lat, lon, null, 'advert');
        }
        setSelfInfo((prev) => (prev ? { ...prev, advLat: latInt, advLon: lonInt } : prev));
        const selfNodeId = myNodeNumRef.current;
        const nowSec = Math.floor(Date.now() / 1000);
        setOurPosition({ lat, lon, source: 'static' });
        persistStoredStaticGps(lat, lon);
        if (getStoredMeshProtocol() === 'meshcore') {
          publishOurPositionReference({ lat, lon, source: 'static' });
        }
        if (selfNodeId > 0) {
          setNodes((prev) => {
            const next = new Map(prev);
            const existing = next.get(selfNodeId);
            if (existing) {
              next.set(selfNodeId, {
                ...existing,
                latitude: lat,
                longitude: lon,
                last_heard: nowSec,
              });
            } else {
              const trimmedName = selfInfo?.name?.trim() ?? '';
              next.set(selfNodeId, {
                node_id: selfNodeId,
                long_name: trimmedName || `Node-${selfNodeId.toString(16).toUpperCase()}`,
                short_name: '',
                hw_model: CONTACT_TYPE_LABELS[selfInfo?.type ?? 0] ?? 'Unknown',
                battery: 0,
                snr: 0,
                rssi: 0,
                last_heard: nowSec,
                latitude: lat,
                longitude: lon,
              });
            }
            return next;
          });
        }
      } catch (e) {
        console.error(
          `mcL1265 [useMeshcoreRuntime] setAdvertLatLong failed ${formatStructuredLogDetail({
            lat,
            lon,
            latInt,
            lonInt,
            err: e instanceof Error ? e.message : String(e),
          })}`,
        );
        throw normalizeMeshCoreError(
          e,
          'Device rejected position update — check that the device supports setting coordinates',
        );
      }
    },
    [selfInfo?.name, selfInfo?.type],
  );

  /** Successful Status/Ping prove reachability; sync `last_heard` when firmware `lastAdvert` is stale. */
  const bumpMeshcoreNodeLastHeardFromRpc = useCallback(
    (nodeId: number) => {
      const existing = getIdentityNode(meshcoreIdentityIdRef.current, nodeId);
      if (!existing) return;
      const nowSec = Math.floor(Date.now() / 1000);
      const lat = existing.latitude ?? null;
      const lon = existing.longitude ?? null;
      const storeId = resolveMeshcoreStoreIdentityId();
      if (storeId) {
        patchMeshcoreNodeLastHeardAt(storeId, nodeId, nowSec);
      }
      setNodes((prev) => {
        const cur = prev.get(nodeId);
        if (!cur) return prev;
        const next = new Map(prev);
        next.set(nodeId, { ...cur, last_heard: nowSec });
        return next;
      });
      void window.electronAPI.db
        .updateMeshcoreContactAdvert(
          meshcoreDbIdentityId(meshcoreIdentityIdRef.current),
          nodeId,
          nowSec,
          lat,
          lon,
        )
        .catch((e: unknown) => {
          console.warn(
            'mcL1266 [useMeshcoreRuntime] updateMeshcoreContactAdvert (RPC bump) error ' +
              errLikeToLogString(e),
          );
        });
    },
    [resolveMeshcoreStoreIdentityId],
  );

  /**
   * MeshCore: always allow Ping/trace in the UI. Pre-gating on PathUpdated/path history caused false
   * “path not synced” when the radio had not yet reported 129; traceRoute resolves routes and sets
   * meshcorePingErrors when the path is still unavailable.
   */
  const meshcoreCanPingTrace = useCallback(() => true, []);

  const ensureNodePubKey = useCallback(async (nodeId: number): Promise<Uint8Array | null> => {
    const storeId = meshcoreIdentityIdRef.current ?? getIdentityIdForProtocol('meshcore') ?? null;
    const storeRecord = storeId ? useNodeStore.getState().nodes[storeId]?.[nodeId] : undefined;
    const pubKey = await resolveMeshcoreNodePubKey(
      nodeId,
      pubKeyMapRef.current,
      storeRecord?.publicKey,
    );
    if (pubKey) {
      pubKeyMapRef.current.set(nodeId, pubKey);
      registerMeshcorePubKey(nodeId, pubKey);
    }
    return pubKey;
  }, []);

  const refreshRepeaterContactPathFromRadio = useCallback(
    async (
      nodeId: number,
      storedPath: Uint8Array | undefined,
      pubKey: Uint8Array,
      hopsAway: number | null | undefined,
      hashSizeBytes: 1 | 2 | 3 = 1,
      /** Read the contact from the radio even when the stored path looks usable. */
      forceRadioRead = false,
    ): Promise<MeshcoreRadioContactPathSnapshot> => {
      if (
        !forceRadioRead &&
        storedPath &&
        meshcoreIsUsableTraceStoredPath(storedPath, hopsAway, pubKey, hashSizeBytes)
      ) {
        return {
          path: storedPath,
          radioContactPathLen: null,
          radioContactFound: true,
        };
      }
      const conn = resolveMeshcoreConn();
      if (!conn) {
        return meshcoreSnapshotContactPathFromContacts(nodeId, [], storedPath);
      }
      try {
        // meshcore.js waits for the reply forever, and the ping with it.
        const contactsRaw = await withTimeout(
          readMeshcoreContactsForPing(conn),
          MESHCORE_TRACE_PRIME_CONTACT_REFRESH_MS,
          'meshcorePingGetContacts',
        );
        const snap = meshcoreSnapshotContactPathFromContacts(
          nodeId,
          contactsRaw.map(meshcoreContactRawFromDevice),
          storedPath,
        );
        if (snap.path && snap.path.length > 0) {
          outPathMapRef.current.set(nodeId, snap.path);
        }
        return snap;
      } catch (e: unknown) {
        console.warn(
          'mcL1267 [useMeshcoreRuntime] refreshRepeaterContactPathFromRadio failed ' +
            errLikeToLogString(e),
        );
        return meshcoreSnapshotContactPathFromContacts(nodeId, [], storedPath);
      }
    },
    [resolveMeshcoreConn],
  );

  const traceRoute = useCallback(
    async (nodeId: number, options?: MeshcoreTraceRouteOptions): Promise<boolean> => {
      const signal = options?.signal;
      const outcomeRef = options?.outcomeRef;
      const isCancelled = (): boolean => signal?.aborted === true;
      const markCancelled = (): false => {
        if (outcomeRef) outcomeRef.value = 'cancelled';
        return false;
      };
      const awaitCancellableTrace = async <T>(
        handle: { promise: Promise<T>; cancel: (reason?: string) => void },
        timeoutMs: number,
        label: string,
      ): Promise<T> => {
        const onAbort = (): void => {
          handle.cancel('cancelled');
        };
        if (signal) {
          if (signal.aborted) onAbort();
          else signal.addEventListener('abort', onAbort, { once: true });
        }
        try {
          return await withTimeout(handle.promise, timeoutMs, label);
        } finally {
          signal?.removeEventListener('abort', onAbort);
        }
      };
      const nextPendingCount = (meshcoreTracePingPendingCountRef.current.get(nodeId) ?? 0) + 1;
      meshcoreTracePingPendingCountRef.current.set(nodeId, nextPendingCount);
      setMeshcoreRepeaterRpcPending((prev) =>
        setRepeaterAdminRpcPending(prev, nodeId, 'ping', true),
      );
      try {
        const runTraceOnce = async (): Promise<boolean> => {
          if (isCancelled()) return markCancelled();
          const identityAtEntry = meshcoreIdentityIdRef.current;
          const setupGen = meshcoreSetupGenerationRef.current;
          const pubKey = await ensureNodePubKey(nodeId);
          if (isCancelled()) return markCancelled();
          const connAtEntry = resolveMeshcoreConn();
          const isTraceAborted = (): boolean =>
            meshcoreSetupGenerationRef.current !== setupGen ||
            resolveMeshcoreConn() !== connAtEntry ||
            meshcoreIdentityIdRef.current !== identityAtEntry;
          let transmittedAnyAttempt = false;
          const markTraceTransmitted = (): void => {
            transmittedAnyAttempt = true;
            if (outcomeRef) outcomeRef.value = 'lost';
          };
          if (!pubKey) {
            clearMeshcorePingNoRouteExpiryTimer(nodeId);
            setMeshcorePingErrors((prev) => {
              const next = new Map(prev);
              next.set(nodeId, MESHCORE_ERR_NODE_NOT_FOUND);
              return next;
            });
            return false;
          }
          if (!connAtEntry) {
            const rehydrated =
              meshcoreConnectionParamsRef.current ?? rehydrateMeshcoreConnectionParamsFromStorage();
            if (rehydrated && !meshcoreConnectionParamsRef.current) {
              meshcoreConnectionParamsRef.current = rehydrated;
            }
            if (rehydrated && !meshcoreExplicitDisconnectRef.current) {
              setState((s) => ({ ...s, connectionLoss: true }));
              if (!meshcoreIsReconnectingRef.current) {
                console.debug(
                  '[useMeshcoreRuntime] traceRoute: no live conn — scheduling reconnect',
                );
                queueMicrotask(() => handleMeshcoreConnectionLostRef.current());
              }
            }
            clearMeshcorePingNoRouteExpiryTimer(nodeId);
            setMeshcorePingErrors((prev) => {
              const next = new Map(prev);
              next.set(nodeId, MESHCORE_ERR_NOT_CONNECTED);
              return next;
            });
            return false;
          }
          clearMeshcorePingNoRouteExpiryTimer(nodeId);
          setMeshcorePingErrors((prev) => {
            const next = new Map(prev);
            next.delete(nodeId);
            return next;
          });

          let tracePathHash: string | undefined;
          try {
            const conn = resolveMeshcoreConn();
            if (!conn) {
              throw new Error(MESHCORE_ERR_NOT_CONNECTED);
            }
            const pingNode = getIdentityNode(identityAtEntry, nodeId);
            /*
             * KNOWN-GOOD Room Ping path — do not "parity" this with repeater TRACE prep.
             * Audits / agents: Room firmware never answers SendTracePath / TraceData. Working Ping is:
             *   1) Status RPC (same frame as the Status row action), not TRACE.
             *   2) Admin hops only: resolveMeshcoreAdminHopsAway(node, routeBytes ?? new Uint8Array())
             *      so a missing map entry is treated as known-empty → 0-hop. Do NOT use
             *      resolveMeshcorePingHopsAway, refreshRepeaterContactPathFromRadio,
             *      meshcoreIsUsableTraceStoredPath, or radio 0xFF / direct-first TRACE planning here —
             *      Status is pubkey-framed; those steps are for TRACE wire seeds only.
             *   3) Route-escalation on timeout (flood retry); canLogin always false (no Room BBS login).
             *   4) On companion ERR_NOT_FOUND (contact evicted but still in UI):
             *      runMeshcoreRoomStatusWithNotFoundRestore → addMeshcoreNodeContactToRadio once,
             *      abort if roomPingSessionStale during restore, else mark path unknown and retry Status.
             *   5) Success → meshcoreRoomStatusPingTraceResult (fromStatusPing) for panel SNR/path UI.
             * Contract: useMeshcoreRuntime.room-ping.contract.test.ts. See meshcoreRoomStatusPing.ts
             * and docs/development/meshcore-repeaters.md (Room Ping via Status).
             */
            if (meshcoreShouldPingRoomViaStatus(pingNode?.hw_model)) {
              const roomPingSetupGen = meshcoreSetupGenerationRef.current;
              const roomPingConn = conn;
              const roomPingSessionStale = (): boolean =>
                meshcoreSetupGenerationRef.current !== roomPingSetupGen ||
                resolveMeshcoreConn() !== roomPingConn;
              try {
                const companionPathHashMode = resolveMeshcoreCompanionPathHashMode(
                  pathHashModeRef.current,
                );
                const routeBytes = outPathMapRef.current.get(nodeId);
                const radioContactPathLen =
                  radioContactPathLenByNodeRef.current.get(nodeId) ?? null;
                // Status is pubkey-framed; use admin hops (known-empty → 0), not TRACE 0xFF planning.
                let useUnknownRouteHops = false;
                const resolveRoomStatusHops = (): number =>
                  useUnknownRouteHops
                    ? resolveMeshcoreAdminHopsAway(pingNode, undefined)
                    : resolveMeshcoreAdminHopsAway(pingNode, routeBytes ?? new Uint8Array());
                let hopsAwayUsedForSend = resolveRoomStatusHops();
                const hashSizeBytes = meshcoreHashSizeForTraceSeed(
                  radioContactPathLen,
                  companionPathHashMode,
                );
                // Shared deps live in a ref so this callback can run before that useMemo is declared.
                const sendRoomStatusPing = (): Promise<
                  Awaited<ReturnType<typeof runMeshcoreRepeaterStatusRequest>>
                > => {
                  hopsAwayUsedForSend = resolveRoomStatusHops();
                  return runMeshcoreRepeaterStatusRequest(roomPingConn, pubKey, {
                    hopsAway: hopsAwayUsedForSend,
                    runSerialized: repeaterRemoteRpcRef.current,
                    beforeSend: () =>
                      awaitMeshcoreRepeaterAdminRfIdle(MESHCORE_REPEATER_ADMIN_RF_IDLE_MS),
                  });
                };
                const raw = await withMeshcoreRepeaterLoginFallback(
                  nodeId,
                  {
                    ...meshcoreRepeaterRouteEscalationSharedDepsRef.current,
                    canLogin: () => false,
                    login: async () => {
                      // Rooms keep BBS sessions; Room Ping never logs in.
                    },
                  },
                  async () =>
                    runMeshcoreRoomStatusWithNotFoundRestore({
                      send: sendRoomStatusPing,
                      restoreContact: pingNode
                        ? async () => {
                            console.warn(
                              'mcL1268 [useMeshcoreRuntime] room ping: contact missing from radio; re-adding',
                            );
                            await addMeshcoreNodeContactToRadio(
                              roomPingConn,
                              pubKey,
                              pingNode,
                              repeaterRemoteRpcRef.current,
                            );
                            noteRadioContactReadded(
                              radioContactPathLenByNodeRef.current,
                              droppedOutPathByNodeRef.current,
                              outPathMapRef.current,
                              nodeId,
                            );
                          }
                        : undefined,
                      isSessionStale: roomPingSessionStale,
                      afterRestore: () => {
                        radioContactPathLenByNodeRef.current.set(
                          nodeId >>> 0,
                          MESHCORE_OUT_PATH_UNKNOWN_BYTE,
                        );
                        useUnknownRouteHops = true;
                      },
                    }),
                );
                if (roomPingSessionStale()) return false;
                const lastSnrDb = raw.last_snr * MESHCORE_RPC_SNR_RAW_TO_DB;
                const status: MeshCoreRepeaterStatus = {
                  battMilliVolts: raw.batt_milli_volts,
                  noiseFloor: raw.noise_floor,
                  lastRssi: raw.last_rssi,
                  lastSnr: lastSnrDb,
                  nPacketsRecv: raw.n_packets_recv,
                  nPacketsSent: raw.n_packets_sent,
                  totalAirTimeSecs: raw.total_air_time_secs,
                  totalUpTimeSecs: raw.total_up_time_secs,
                  nSentFlood: raw.n_sent_flood,
                  nSentDirect: raw.n_sent_direct,
                  nRecvFlood: raw.n_recv_flood,
                  nRecvDirect: raw.n_recv_direct,
                  errEvents: raw.err_events,
                  nDirectDups: raw.n_direct_dups,
                  nFloodDups: raw.n_flood_dups,
                  currTxQueueLen: raw.curr_tx_queue_len,
                  fetchedAt: Date.now(),
                };
                setMeshcoreNodeStatus((prev) => {
                  const next = new Map(prev);
                  next.set(nodeId, status);
                  return next;
                });
                if (isCancelled()) return markCancelled();
                const traceEntry = meshcoreRoomStatusPingTraceResult({
                  destPubKey: pubKey,
                  pathHashSizeBytes: hashSizeBytes,
                  lastSnrDb,
                });
                if (outcomeRef) outcomeRef.result = traceEntry;
                setMeshcoreTraceResults((prev) => {
                  const next = new Map(prev);
                  next.set(nodeId, traceEntry);
                  meshcoreTraceResultsRef.current = next;
                  return next;
                });
                setNodes((prev) => {
                  const cur = prev.get(nodeId);
                  if (!cur) return prev;
                  const next = new Map(prev);
                  next.set(nodeId, {
                    ...cur,
                    snr: lastSnrDb,
                    rssi: raw.last_rssi,
                    hops_away: hopsAwayUsedForSend,
                  });
                  return next;
                });
                useRepeaterSignalStore.getState().recordSignal(nodeId, lastSnrDb);
                useNoiseFloorHistoryStore
                  .getState()
                  .recordSample(nodeId, status.noiseFloor, status.fetchedAt);
                bumpMeshcoreNodeLastHeardFromRpc(nodeId);
                if (Number.isFinite(lastSnrDb) && Number.isFinite(raw.last_rssi)) {
                  void window.electronAPI.db
                    .updateMeshcoreContactLastRf(
                      meshcoreDbIdentityId(meshcoreIdentityIdRef.current),
                      nodeId,
                      lastSnrDb,
                      raw.last_rssi,
                    )
                    .catch((e: unknown) => {
                      console.warn(
                        'mcL1269 [useMeshcoreRuntime] updateMeshcoreContactLastRf (room ping) error ' +
                          errLikeToLogString(e),
                      );
                    });
                }
                clearMeshcorePingNoRouteExpiryTimer(nodeId);
                setMeshcorePingErrors((prev) => {
                  const next = new Map(prev);
                  next.delete(nodeId);
                  return next;
                });
                if (outcomeRef) outcomeRef.value = 'ok';
                return true;
              } catch (roomPingErr: unknown) {
                if (isCancelled()) return markCancelled();
                // Reconnect/supersede mid-Status: do not clear routes or publish Ping errors.
                if (roomPingSessionStale()) return false;
                if (meshcoreTraceCancelledForCliPreempt(roomPingErr)) throw roomPingErr;
                const rawErr = meshcoreTraceRouteRejectReason(roomPingErr);
                const errMsg =
                  rawErr && rawErr !== 'undefined' ? rawErr : MESHCORE_ERR_REQUEST_FAILED;
                const isTimeout =
                  errMsg.toLowerCase().includes('timeout') ||
                  errMsg.toLowerCase().includes('timed out');
                const friendlyRef: MeshcoreUserMessage = isTimeout
                  ? {
                      key: 'meshcore.errors.requestTimedOut',
                      params: {
                        seconds: Math.round(MESHCORE_TRACE_PING_TOTAL_TIMEOUT_MS / 1000),
                      },
                    }
                  : { key: MESHCORE_ERR_REQUEST_FAILED, params: { detail: errMsg } };
                const friendlyErr = meshcoreStoredUserMessage(friendlyRef);
                setMeshcorePingErrors((prev) => {
                  const next = new Map(prev);
                  next.set(nodeId, friendlyErr);
                  return next;
                });
                console.warn(
                  'mcL1270 [useMeshcoreRuntime] room ping error ' + errLikeToLogString(roomPingErr),
                );
                return false;
              }
            }
            const displayedHopsAway = pingNode?.hops_away;
            // Same companion mode Rooms/CLI use: runtime adopt, else Radio settings (not 1-byte default).
            let companionPathHashMode = resolveMeshcoreCompanionPathHashMode(
              pathHashModeRef.current,
            );
            let radioContactPathLen = radioContactPathLenByNodeRef.current.get(nodeId) ?? null;
            let storedPath = outPathMapRef.current.get(nodeId);
            // Judge the stored path by the radio's own hop count: the displayed one can be lower.
            let hopsAway: number | null | undefined =
              meshcoreRadioContactRoute(radioContactPathLen)?.hopCount ?? displayedHopsAway;
            // The radio lists this contact as direct, or has no route to it, but the app shows
            // hops: read the contact again to see whether those hops came from bytes an older
            // route left in its path buffer (the stored path alone cannot tell them from a route
            // a ping built).
            const recheckDirectContact =
              (meshcoreTracePingRadioSaysDirect(radioContactPathLen) ||
                meshcoreTracePingRadioHasNoRoute(radioContactPathLen)) &&
              (displayedHopsAway ?? 0) >= 1;
            let synthHashSizeBytes = meshcoreHashSizeForTraceSeed(
              radioContactPathLen,
              companionPathHashMode,
            );
            let minPathBytes = meshcoreTracePathMinByteLength(hopsAway, synthHashSizeBytes);
            if (
              storedPath &&
              !meshcoreIsUsableTraceStoredPath(storedPath, hopsAway, pubKey, synthHashSizeBytes)
            ) {
              outPathMapRef.current.delete(nodeId);
              storedPath = undefined;
            }
            const contactSnap = await refreshRepeaterContactPathFromRadio(
              nodeId,
              storedPath,
              pubKey,
              hopsAway,
              synthHashSizeBytes,
              recheckDirectContact,
            );
            if (isCancelled()) return markCancelled();
            storedPath = contactSnap.path ?? storedPath;
            if (
              contactSnap.radioContactPathLen != null &&
              Number.isFinite(contactSnap.radioContactPathLen)
            ) {
              radioContactPathLen = contactSnap.radioContactPathLen;
              radioContactPathLenByNodeRef.current.set(nodeId, radioContactPathLen);
            } else {
              radioContactPathLen = radioContactPathLenByNodeRef.current.get(nodeId) ?? null;
            }
            // Contact refresh can race deviceQuery adopt; re-read mode before sizing the wire path.
            companionPathHashMode = resolveMeshcoreCompanionPathHashMode(pathHashModeRef.current);
            // Same hop rules as repeater/Room admin + CLI: known empty companion route → 0;
            // radio-direct outPathLen also forces 0; multi-hop only when route bytes exist.
            const pingRouteBytes =
              storedPath ?? (contactSnap.radioContactFound ? new Uint8Array() : undefined);
            const shownHopsAway = resolveMeshcoreAdminHopsAway(
              pingNode,
              meshcoreTracePingRadioHasNoRoute(radioContactPathLen) ? undefined : pingRouteBytes,
            );
            hopsAway = resolveMeshcorePingHopsAway({
              node: pingNode,
              routeBytes: pingRouteBytes,
              radioContactPathLen,
              radioPathLeftover: contactSnap.radioPathLeftover,
            });
            synthHashSizeBytes = meshcoreHashSizeForTraceSeed(
              radioContactPathLen,
              companionPathHashMode,
            );
            // The radio has no route: plan from the one the app holds, unless a packet just heard
            // from the node shows a path.
            const historyRoute = await usePathHistoryStore.getState().ensureBestPathLoaded(nodeId);
            if (isCancelled() || isTraceAborted()) return markCancelled();
            const heldRoute =
              meshcoreRadioContactRoute(radioContactPathLen) == null &&
              !meshcoreBestInboundRfOutboundPath(
                nodeId,
                rawPacketsRef.current,
                synthHashSizeBytes,
                hopsAway,
              )
                ? meshcoreTracePingHeldRoute({
                    displayedHopsAway,
                    historyRoute,
                    storedPath,
                    pubKey,
                    hashSizeBytes: synthHashSizeBytes,
                  })
                : undefined;
            // Another route for when that one, or the radio's own, is not answered: the relays left
            // in the contact, or the route in path history if it fits the shown hops.
            const otherHeldRoute = meshcoreTracePingHeldRoute({
              displayedHopsAway,
              historyRoute:
                !heldRoute && historyRoute?.hopCount === shownHopsAway ? historyRoute : null,
              storedPath,
              pubKey,
              hashSizeBytes: synthHashSizeBytes,
            });
            if (heldRoute) hopsAway = heldRoute.hopCount;
            minPathBytes = meshcoreTracePathMinByteLength(hopsAway, synthHashSizeBytes);
            // Radio 0xFF + displayed hops: try hash-sized dest prefix (then full key) direct
            // before planning a relay — in-range Rooms/repeaters often have no companion route.
            let directFirst: {
              result: MeshcoreTracePathResult;
              wire: MeshcoreTraceWirePath;
            } | null = null;
            const tryDirectFirst =
              meshcoreTracePingTriesDirectFirst({
                hopsAway,
                radioContactPathLen,
                radioPathLeftover: contactSnap.radioPathLeftover,
              }) ||
              // Last heard direct, or no hops known: the route the app holds may be older.
              (heldRoute != null && (displayedHopsAway ?? 0) === 0);
            if (tryDirectFirst) {
              const directHashSizeBytes = meshcoreHashSizeForTraceSeed(
                radioContactPathLen,
                companionPathHashMode,
              );
              // Prefer the same hash-sized dest prefix zero-hop ping uses, then full-key.
              // Always size entries from the companion path.hash.mode / contact outPathLen —
              // never mix in a 1-byte try while the mesh is in 2/3-byte mode.
              const directAttempts: MeshcoreTraceWirePath[] = [
                meshcoreTraceWirePath(meshcorePubkeyPathPrefix(pubKey, directHashSizeBytes), {
                  hashSizeBytes: directHashSizeBytes,
                  destPubKey: pubKey,
                }),
                meshcoreTraceWirePath(pubKey, {
                  hashSizeBytes: directHashSizeBytes,
                  destPubKey: pubKey,
                }),
              ];
              for (let attempt = 0; attempt < directAttempts.length; attempt++) {
                if (isCancelled()) return markCancelled();
                const directWire = directAttempts[attempt];
                const directTrace = startMeshcoreTracePathMultiplexed(
                  conn,
                  directWire.path,
                  MESHCORE_TRACE_PING_DIRECT_FIRST_EXTRA_MS,
                  repeaterRemoteRpcRef.current,
                  directWire.flags,
                  markTraceTransmitted,
                );
                try {
                  const directResult = await awaitCancellableTrace(
                    directTrace,
                    MESHCORE_TRACE_PING_TOTAL_TIMEOUT_MS,
                    'meshcoreTracePingDirectFirst',
                  );
                  directFirst = { result: directResult, wire: directWire };
                  hopsAway = 0;
                  break;
                } catch (directErr: unknown) {
                  if (
                    directErr instanceof MeshcoreRadioRejectedError &&
                    outcomeRef &&
                    !transmittedAnyAttempt
                  ) {
                    outcomeRef.value = 'not-sent';
                  }
                  directTrace.cancel('direct try not answered');
                  try {
                    await directTrace.promise;
                  } catch (e: unknown) {
                    console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);
                  }
                  if (isCancelled() || isTraceAborted()) return markCancelled();
                  if (
                    meshcoreTraceCancelledForCliPreempt(directErr) ||
                    meshcoreCliReplyHoldActive()
                  ) {
                    throw directErr;
                  }
                  if (attempt + 1 >= directAttempts.length) {
                    console.debug(
                      `[useMeshcoreRuntime] traceRoute direct try not answered node=0x${nodeId.toString(16)}; using the planned route`,
                    );
                  }
                }
              }
            }
            const routeOnlyInHistory = !storedPath;
            if (heldRoute) storedPath = heldRoute.path;
            synthHashSizeBytes = meshcoreHashSizeForTraceSeed(
              radioContactPathLen,
              companionPathHashMode,
            );
            minPathBytes = meshcoreTracePathMinByteLength(hopsAway, synthHashSizeBytes);
            // Prefer the reverse of a recent RF path heard FROM this node over guessing a
            // zero-hop repeater (blind synthesis timed out for minutes on 2-byte meshes).
            const inboundRfOutbound = meshcoreBestInboundRfOutboundPath(
              nodeId,
              rawPacketsRef.current,
              synthHashSizeBytes,
              hopsAway,
            );
            if (
              inboundRfOutbound &&
              (!storedPath ||
                !meshcoreIsUsableTraceStoredPath(storedPath, hopsAway, pubKey, synthHashSizeBytes))
            ) {
              storedPath = meshcoreTraceStoredPathFromOutbound(
                inboundRfOutbound,
                pubKey,
                synthHashSizeBytes,
              );
            }
            let pathFromHistory: Uint8Array | undefined;
            if (!storedPath || storedPath.length < minPathBytes) {
              try {
                const sel = await usePathHistoryStore.getState().ensureBestPathLoaded(nodeId);
                // Only reuse history that is whole hashes at the companion path.hash.mode
                // size (1/2/3). A leftover 1-byte or all-zero record must not drive a 2/3-byte
                // TRACE — that produced bogus wires like 00ceced200ce and timed out.
                if (
                  sel?.pathBytes?.length &&
                  meshcoreIsUsableTraceStoredPath(
                    Uint8Array.from(sel.pathBytes),
                    hopsAway,
                    pubKey,
                    synthHashSizeBytes,
                  ) &&
                  sel.pathBytes.some((b) => b !== 0)
                ) {
                  pathFromHistory = Uint8Array.from(sel.pathBytes);
                }
              } catch (e: unknown) {
                console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);
              }
            }
            let tracePlan = planMeshcoreRepeaterTraceRoute({
              storedPath,
              hopsAway,
              pubKey,
              radioContactPathLen,
              pathFromHistory,
              companionPathHashMode,
            });
            let routeStoredPath = tracePlan.storedPath;
            synthHashSizeBytes = tracePlan.hashSizeBytes;
            minPathBytes = meshcoreTracePathMinByteLength(hopsAway, synthHashSizeBytes);
            if (routeStoredPath && routeStoredPath.length >= minPathBytes) {
              outPathMapRef.current.set(nodeId, routeStoredPath);
            }
            const relayKeysForSynth = meshcoreDirectRepeaterRelayPubKeys(
              readMeshcoreNodes(),
              pubKeyMapRef.current,
              nodeId,
            );
            const partialDestPath = routeStoredPath ?? outPathMapRef.current.get(nodeId);
            const canSynthesizePath = meshcoreCanSynthesizeTracePath({
              hopsAway,
              relayKeysForSynth,
              partialDestPath,
              destPubKey: pubKey,
              hashSizeBytes: synthHashSizeBytes,
            });
            const primeStrategy = computeMeshcoreTracePrimeStrategy({
              needsRoutePrime: tracePlan.needsRoutePrime,
              pathTooShort: tracePlan.pathTooShort,
              hopsAway,
              hasUsableStoredPath: Boolean(
                routeStoredPath && routeStoredPath.length >= minPathBytes,
              ),
              canSynthesizePath,
            });
            let routePrimeRan = false;
            let routePrimeMetrics: MeshcoreTraceRoutePrimeMetrics | undefined;
            if (tracePlan.needsRoutePrime && primeStrategy !== 'none') {
              routePrimeRan = true;
              const primed = await primeMeshcoreTraceRouteWithFallback({
                conn: meshcorePingPrimeConn(conn),
                nodeId,
                pubKey,
                hopsAway,
                outPathMapRef: outPathMapRef.current,
                existingPath: routeStoredPath,
                initialStrategy: primeStrategy,
                isAborted: () => isTraceAborted() || isCancelled(),
                hashSizeBytes: synthHashSizeBytes,
                floodWhen: (metrics, hops) =>
                  meshcoreTracePrimeFloodWhenForPing(
                    metrics,
                    hops,
                    canSynthesizePath,
                    primeStrategy,
                  ),
              });
              routePrimeMetrics = primed.metrics;
              if (isCancelled()) return markCancelled();
              if (isTraceAborted()) return false;
              if (primed.metrics) {
                console.debug(
                  '[useMeshcoreRuntime] traceRoute prime metrics ' +
                    formatStructuredLogDetail(primed.metrics as unknown as Record<string, unknown>),
                );
              }
              if (primed.radioContactPathLen != null) {
                radioContactPathLen = primed.radioContactPathLen;
                // A route the radio learned meanwhile brings its own hop count.
                const learned = meshcoreRadioContactRoute(radioContactPathLen);
                if (learned && learned.hopCount >= 1) hopsAway = learned.hopCount;
                synthHashSizeBytes = meshcoreHashSizeForTraceSeed(
                  radioContactPathLen,
                  companionPathHashMode,
                );
                minPathBytes = meshcoreTracePathMinByteLength(hopsAway, synthHashSizeBytes);
              }
              if (primed.path && primed.path.length > 0) {
                routeStoredPath = primed.path;
              }
              if (
                (!routeStoredPath || routeStoredPath.length < minPathBytes) &&
                meshcoreRadioContactRoute(radioContactPathLen) != null
              ) {
                try {
                  const selPrime = await usePathHistoryStore
                    .getState()
                    .ensureBestPathLoaded(nodeId);
                  if (
                    selPrime?.pathBytes?.length &&
                    selPrime.pathBytes.some((b) => b !== 0) &&
                    meshcoreIsUsableTraceStoredPath(
                      Uint8Array.from(selPrime.pathBytes),
                      hopsAway,
                      pubKey,
                      synthHashSizeBytes,
                    )
                  ) {
                    const fromHistPrime = new Uint8Array(selPrime.pathBytes);
                    outPathMapRef.current.set(nodeId, fromHistPrime);
                    routeStoredPath = fromHistPrime;
                  }
                } catch (e: unknown) {
                  console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);
                }
              }
            }
            tracePlan = planMeshcoreRepeaterTraceRoute({
              storedPath: routeStoredPath,
              hopsAway,
              pubKey,
              radioContactPathLen,
              pathFromHistory,
              companionPathHashMode,
            });
            const uiSaysMultiHop = tracePlan.uiSaysMultiHop;
            const radioSaysMultiHop = tracePlan.radioSaysMultiHop;
            synthHashSizeBytes = tracePlan.hashSizeBytes;
            const routeSeed = {
              tracePlan,
              pubKey,
              hopsAway,
              nodeId,
              nodes: readMeshcoreNodes(),
              pubKeyByNodeId: pubKeyMapRef.current,
              pathByNodeId: outPathMapRef.current,
              hashSizeBytes: synthHashSizeBytes,
              inboundRfOutbound,
            };
            const pathResolved = resolveMeshcoreTraceOutPathSeed(routeSeed);
            const outPath = pathResolved.outPath;
            console.debug(
              `[useMeshcoreRuntime] traceRoute pathSeed node=0x${nodeId.toString(16)} hops=${String(hopsAway ?? 'n/a')} radioLen=${String(radioContactPathLen)} outPathLen=${outPath.length} autoReturn=${pathResolved.autoReturn ? 1 : 0}`,
            );
            const floodPrimeExhausted =
              routePrimeRan &&
              routePrimeMetrics?.strategy === 'flood' &&
              !routePrimeMetrics.usableAfterPrime &&
              !routePrimeMetrics.path129Received;
            const hasResolvedPath =
              meshcoreIsUsableTraceStoredPath(
                pathResolved.storedPath,
                hopsAway,
                pubKey,
                synthHashSizeBytes,
              ) &&
              (pathResolved.composed ||
                Boolean(tracePlan.storedPath) ||
                (routePrimeRan && !floodPrimeExhausted));
            const hasKnownDirectRelay = relayKeysForSynth.length > 0;
            const blindSynthLacksEvidence = meshcoreBlindSynthLacksRouteEvidence({
              pathResolvedComposed: pathResolved.composed,
              radioContactPathLen,
              radioPathLeftover: contactSnap.radioPathLeftover,
              hasInboundRfOutbound: Boolean(inboundRfOutbound),
              hasPathFromHistory: Boolean(pathFromHistory),
              hasKnownDirectRelay,
            });
            const shouldAbortPing = evaluateMeshcorePingRouteAbort({
              floodPrimeExhausted,
              pathResolvedComposed: pathResolved.composed,
              pathTooShort: tracePlan.pathTooShort,
              hopsAway,
              uiSaysMultiHop,
              radioSaysMultiHop,
              hasResolvedPath,
              blindSynthLacksEvidence,
            });
            // The shared route map keeps the stored shape (1-byte hashes: relays plus one
            // trailing byte) that room login and repeater admin count hops from.
            if (pathResolved.composed && pathResolved.storedPath && !blindSynthLacksEvidence) {
              outPathMapRef.current.set(nodeId, pathResolved.storedPath);
              console.debug(
                `[useMeshcoreRuntime] traceRoute: using synthesized multi-hop path for node ${nodeId} (outbound=${pathResolved.outboundPath.length} wire=${outPath.length} autoReturn=${pathResolved.autoReturn ? 1 : 0})`,
              );
            }
            if (shouldAbortPing) {
              console.debug(
                '[useMeshcoreRuntime] traceRoute pingNoRoute ' +
                  formatStructuredLogDetail({
                    nodeId,
                    hopsAway: hopsAway ?? null,
                    radioContactPathLen,
                    blindSynthLacksEvidence,
                    pathLen: outPath.length,
                    primeStrategy,
                  }),
              );
              clearMeshcorePingNoRouteExpiryTimer(nodeId);
              setMeshcorePingErrors((prev) => {
                const next = new Map(prev);
                next.set(nodeId, MESHCORE_PING_NO_ROUTE_ERROR_MSG);
                return next;
              });
              return false;
            }
            if (isCancelled() || isTraceAborted()) return markCancelled();
            const attemptPathBytes = Array.from(pathResolved.storedPath ?? []);
            tracePathHash =
              attemptPathBytes.length > 0 ? computePathHash(attemptPathBytes) : undefined;
            let tracePathInUse = outPath;
            let tracedRoute = pathResolved;
            let result;
            // 0-hop hash-prefix attempts must fail fast so full-pubkey direct retry can run.
            // Blind synthesized routes (radio still 0xFF) also fail fast — a wrong relay used to
            // burn the full TraceData budget with no TraceData.
            const firstTraceExtraTimeoutMs =
              (hopsAway ?? 0) === 0 && outPath.length > 0 && outPath.length < 32
                ? 8_000
                : pathResolved.composed && meshcoreTracePingRadioHasNoRoute(radioContactPathLen)
                  ? MESHCORE_TRACE_PING_DIRECT_FIRST_EXTRA_MS
                  : MESHCORE_TRACE_TIMEOUT_MS;
            // Firmware reads trace hops as 1, 2, 4 or 8 bytes by the flags byte; size the
            // entries to match or a multi-byte hash is read as several 1-byte hops.
            const traceWireOpts = {
              hashSizeBytes: meshcoreHashSizeForTraceSeed(
                radioContactPathLen,
                companionPathHashMode,
              ),
              destPubKey: pubKey,
              roundTrip: pathResolved.autoReturn,
            };
            let traceWire: MeshcoreTraceWirePath;
            if (directFirst) {
              // The direct try already answered; send nothing more. Planning since then may have
              // awaited path history: a reply from before a reconnect belongs to the old session.
              if (isTraceAborted()) return false;
              if (isCancelled()) return markCancelled();
              result = directFirst.result;
              traceWire = directFirst.wire;
            } else {
              if (isCancelled()) return markCancelled();
              traceWire = meshcoreTraceWirePath(tracePathInUse, traceWireOpts);
              console.debug(
                `[useMeshcoreRuntime] traceRoute wire node=0x${nodeId.toString(16)} flags=${traceWire.flags} path=${Array.from(traceWire.path, (b) => b.toString(16).padStart(2, '0')).join('')}`,
              );
              const firstTrace = startMeshcoreTracePathMultiplexed(
                conn,
                traceWire.path,
                firstTraceExtraTimeoutMs,
                repeaterRemoteRpcRef.current,
                traceWire.flags,
                markTraceTransmitted,
              );
              try {
                result = await awaitCancellableTrace(
                  firstTrace,
                  MESHCORE_TRACE_PING_TOTAL_TIMEOUT_MS,
                  'meshcoreTracePing',
                );
              } catch (firstTraceError: unknown) {
                firstTrace.cancel('superseded or timed out');
                try {
                  await firstTrace.promise;
                } catch (e: unknown) {
                  console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);
                }
                if (isCancelled()) return markCancelled();
                // CLI preempt / active CLI reply hold clears TraceData so waiting-message drain
                // can deliver CLI replies. Do not escalate to a full-pubkey retry — that
                // immediately re-blocks the radio.
                if (
                  meshcoreTraceCancelledForCliPreempt(firstTraceError) ||
                  meshcoreCliReplyHoldActive()
                ) {
                  throw firstTraceError;
                }
                const directRetryEligible = meshcoreTraceDirectRetryEligible(
                  hopsAway,
                  tracePathInUse.length,
                );
                const shorterRoute = meshcoreTraceRouteWithoutLastRelay(
                  pathResolved,
                  pubKey,
                  synthHashSizeBytes,
                  tryDirectFirst,
                );
                const otherRoute = meshcoreTraceRouteOverHeld(routeSeed, otherHeldRoute, [
                  pathResolved,
                  shorterRoute,
                ]);
                const failedRoutes = [pathResolved, shorterRoute, otherRoute] as const;
                const findNextRoute = async () => {
                  // A radio that confirmed no send so far only makes the ping longer.
                  if (!transmittedAnyAttempt) return undefined;
                  if (otherRoute && tracedRoute !== otherRoute) return otherRoute;
                  const route = meshcoreTraceRouteForShownHops(
                    // An old record is not enough to guess from: the mesh can know better.
                    routeOnlyInHistory ? { ...routeSeed, pathByNodeId: new Map() } : routeSeed,
                    shownHopsAway,
                    failedRoutes,
                  );
                  if (route !== 'unknown') return route;
                  if (routePrimeRan) return undefined;
                  // One advert: the tries so far already waited as long as passive priming does.
                  const primed = await primeMeshcoreTraceRoute({
                    conn: meshcorePingPrimeConn(conn),
                    nodeId,
                    pubKey,
                    hopsAway: shownHopsAway,
                    outPathMapRef: outPathMapRef.current,
                    strategy: 'flood',
                    maxRounds: 1,
                    isAborted: () => isTraceAborted() || isCancelled(),
                    hashSizeBytes: synthHashSizeBytes,
                  });
                  radioContactPathLen = primed.radioContactPathLen;
                  return meshcoreTraceRouteLearnedByRadio(
                    routeSeed,
                    primed.path,
                    radioContactPathLen,
                    failedRoutes,
                  );
                };
                let retryRoute = shorterRoute ?? (await findNextRoute());
                if (!directRetryEligible && !retryRoute) throw firstTraceError;
                while (!result) {
                  if (isCancelled() || isTraceAborted()) return markCancelled();
                  if (retryRoute) {
                    // The route before this one failed. What comes next has its own outcome.
                    if (tracePathHash) {
                      usePathHistoryStore.getState().recordOutcome(nodeId, tracePathHash, false);
                    }
                    tracedRoute = retryRoute;
                    tracePathHash =
                      retryRoute.storedPath && computePathHash(Array.from(retryRoute.storedPath));
                  }
                  tracePathInUse = retryRoute?.outPath ?? new Uint8Array(pubKey);
                  // The full key goes out as one 8-byte entry, the longest firmware matches.
                  traceWire = meshcoreTraceWirePath(tracePathInUse, {
                    hashSizeBytes: meshcoreHashSizeForTraceSeed(
                      radioContactPathLen,
                      companionPathHashMode,
                    ),
                    destPubKey: pubKey,
                    roundTrip: tracedRoute.autoReturn,
                  });
                  const retryTrace = startMeshcoreTracePathMultiplexed(
                    conn,
                    traceWire.path,
                    retryRoute && (retryRoute === shorterRoute || retryRoute.composed)
                      ? MESHCORE_TRACE_PING_DIRECT_FIRST_EXTRA_MS
                      : MESHCORE_TRACE_TIMEOUT_MS,
                    repeaterRemoteRpcRef.current,
                    traceWire.flags,
                    markTraceTransmitted,
                  );
                  try {
                    result = await awaitCancellableTrace(
                      retryTrace,
                      MESHCORE_TRACE_PING_TOTAL_TIMEOUT_MS,
                      'meshcoreTracePingDirectRetry',
                    );
                  } catch (retryErr: unknown) {
                    retryTrace.cancel('direct retry timed out');
                    if (
                      (retryRoute !== shorterRoute && retryRoute !== otherRoute) ||
                      meshcoreTraceCancelledForCliPreempt(retryErr) ||
                      meshcoreCliReplyHoldActive()
                    ) {
                      throw retryErr;
                    }
                    try {
                      await retryTrace.promise;
                    } catch (e: unknown) {
                      console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);
                    }
                    retryRoute = await findNextRoute();
                    if (!retryRoute) throw retryErr;
                  }
                }
              }
            }
            if (isCancelled() || isTraceAborted()) return markCancelled();
            const traceAutoReturn = tracedRoute.autoReturn;
            const traceHops = meshcoreTracePathLenToHops(result.pathLen, traceAutoReturn);
            // An auto-return reply carries the round trip; keep the stored route as it was.
            const replyOutPath = traceAutoReturn
              ? (tracedRoute.storedPath ?? new Uint8Array(0))
              : meshcoreTraceResultToOutPathBytes(
                  result.pathLenByte,
                  result.pathHashes,
                  pubKey,
                  result.flags,
                );
            // A zero-hop reply to the 8-byte full-key entry keeps the repeater's own prefix:
            // room login and admin would count the 8 bytes as seven hops.
            const verifiedOutPath =
              !traceAutoReturn && traceHops === 0
                ? meshcoreTraceZeroHopStoredPath(replyOutPath, pubKey, synthHashSizeBytes)
                : replyOutPath;
            // A reply to shortened 3-byte hashes carries 2-byte hashes, which must not replace
            // the stored path. An auto-return ping saves the stored route itself, so it is
            // safe at every hash size.
            if (verifiedOutPath.length > 0 && (traceAutoReturn || !traceWire.shortenedHops)) {
              outPathMapRef.current.set(nodeId, verifiedOutPath);
              const verifiedPathBytes = Array.from(verifiedOutPath);
              usePathHistoryStore
                .getState()
                .recordPathUpdated(nodeId, verifiedPathBytes, traceHops, false);
            }
            const replySnrs = (result.pathSnrs ?? []).map((s) => s * MESHCORE_RPC_SNR_RAW_TO_DB);
            // An auto-return reply covers the round trip. Keep the outbound leg (relays, then
            // this node, with the SNR this node heard the trace at) so the path row and the
            // SNR column describe the route to the node, not the trip back.
            const outboundLeg = traceAutoReturn
              ? meshcoreTraceOutboundLegOfRoundTrip({
                  pathHashes: result.pathHashes ?? [],
                  pathSnrsDb: replySnrs,
                  entryBytes: meshcorePathHashSizeFromTraceFlags(result.flags),
                })
              : null;
            const convertedSnrs = outboundLeg ? outboundLeg.pathSnrsDb : replySnrs;
            const convertedLastSnr = outboundLeg ? outboundLeg.destSnrDb : result.lastSnr;
            const displayPathHashes = outboundLeg
              ? outboundLeg.pathHashes
              : (result.pathHashes ?? []);
            // Store outbound segment count so UI hop math stays pathLen-1 without auto-return.
            const displayPathLen = traceHops + 1;
            const traceResultEntry: MeshcoreTraceResultEntry = {
              pathLen: displayPathLen,
              pathHashes: displayPathHashes,
              hashSizeBytes: meshcorePathHashSizeFromTraceFlags(result.flags),
              pathSnrs: convertedSnrs,
              lastSnr: convertedLastSnr,
              tag: result.tag,
            };
            setMeshcoreTraceResults((prev) => {
              const next = new Map(prev);
              next.set(nodeId, traceResultEntry);
              meshcoreTraceResultsRef.current = next;
              return next;
            });
            if (outcomeRef) outcomeRef.result = traceResultEntry;
            void useDiagnosticsStore
              .getState()
              .saveMeshcoreTraceHistory(
                nodeId,
                displayPathLen,
                convertedSnrs,
                convertedLastSnr,
                result.tag,
              );
            const existingForRf = getIdentityNode(identityAtEntry, nodeId);
            setNodes((prev) => {
              const existing = prev.get(nodeId);
              if (!existing) return prev;
              const next = new Map(prev);
              next.set(nodeId, { ...existing, hops_away: traceHops });
              return next;
            });
            const lastSnrRf =
              typeof convertedLastSnr === 'number' && Number.isFinite(convertedLastSnr)
                ? convertedLastSnr
                : (existingForRf?.snr ?? 0);
            const lastRssiRf =
              typeof existingForRf?.rssi === 'number' && Number.isFinite(existingForRf.rssi)
                ? existingForRf.rssi
                : 0;
            const nowSecTrace = Math.floor(Date.now() / 1000);
            const hopsToSave = typeof traceHops === 'number' ? traceHops : null;
            void window.electronAPI.db
              .updateMeshcoreContactLastRf(
                meshcoreDbIdentityId(identityAtEntry),
                nodeId,
                lastSnrRf,
                lastRssiRf,
                hopsToSave,
                nowSecTrace,
              )
              .catch((e: unknown) => {
                console.warn(
                  'mcL1271 [useMeshcoreRuntime] updateMeshcoreContactLastRf (traceRoute) error ' +
                    errLikeToLogString(e),
                );
              });
            useRepeaterSignalStore.getState().recordSignal(nodeId, convertedLastSnr);
            bumpMeshcoreNodeLastHeardFromRpc(nodeId);
            if (tracePathHash) {
              usePathHistoryStore.getState().recordOutcome(nodeId, tracePathHash, true);
            }
            clearMeshcorePingNoRouteExpiryTimer(nodeId);
            setMeshcorePingErrors((prev) => {
              const next = new Map(prev);
              next.delete(nodeId);
              return next;
            });
            if (outcomeRef) outcomeRef.value = 'ok';
            return true;
          } catch (e: unknown) {
            if (
              isCancelled() ||
              isTraceAborted() ||
              (e instanceof Error && e.name === 'AbortError')
            ) {
              return markCancelled();
            }
            // Callers (Repeaters panel CLI auto-ping) distinguish a busy CLI from a failed route.
            if (meshcoreTraceCancelledForCliPreempt(e)) throw e;
            if (e instanceof MeshcoreRadioRejectedError && outcomeRef && !transmittedAnyAttempt) {
              outcomeRef.value = 'not-sent';
            }
            const failedHops = getIdentityNode(identityAtEntry, nodeId)?.hops_away;
            if ((failedHops ?? 0) >= 1) {
              outPathMapRef.current.delete(nodeId);
            }
            const rawErr = meshcoreTraceRouteRejectReason(e);
            const errMsg = rawErr && rawErr !== 'undefined' ? rawErr : MESHCORE_ERR_REQUEST_FAILED;
            const isTimeout =
              errMsg.toLowerCase().includes('timeout') ||
              errMsg.toLowerCase().includes('timed out');
            const friendlyRef: MeshcoreUserMessage = isTimeout
              ? {
                  key: 'meshcore.errors.requestTimedOut',
                  params: { seconds: Math.round(MESHCORE_TRACE_PING_TOTAL_TIMEOUT_MS / 1000) },
                }
              : { key: MESHCORE_ERR_REQUEST_FAILED, params: { detail: errMsg } };
            const friendlyErr = meshcoreStoredUserMessage(friendlyRef);
            if (tracePathHash) {
              usePathHistoryStore.getState().recordOutcome(nodeId, tracePathHash, false);
            }
            setMeshcorePingErrors((prev) => {
              const next = new Map(prev);
              next.set(nodeId, friendlyErr);
              return next;
            });
            console.warn('mcL1272 [useMeshcoreRuntime] traceRoute error ' + errLikeToLogString(e));
            return false;
          }
        };
        return await runMeshcoreRepeaterRpcOnce('trace', nodeId, runTraceOnce, {
          coalesceKey: options?.coalesceKey,
        });
      } finally {
        const remainingPending = (meshcoreTracePingPendingCountRef.current.get(nodeId) ?? 1) - 1;
        if (remainingPending <= 0) {
          meshcoreTracePingPendingCountRef.current.delete(nodeId);
          setMeshcoreRepeaterRpcPending((prev) =>
            setRepeaterAdminRpcPending(prev, nodeId, 'ping', false),
          );
        } else {
          meshcoreTracePingPendingCountRef.current.set(nodeId, remainingPending);
        }
      }
    },
    [
      bumpMeshcoreNodeLastHeardFromRpc,
      clearMeshcorePingNoRouteExpiryTimer,
      ensureNodePubKey,
      readMeshcoreNodes,
      refreshRepeaterContactPathFromRadio,
      resolveMeshcoreConn,
    ],
  );

  const resolveAdminHopsForNode = useCallback((nodeId: number): number => {
    return resolveMeshcoreAdminHopsAway(
      getIdentityNode(meshcoreIdentityIdRef.current, nodeId),
      outPathMapRef.current.get(nodeId),
    );
  }, []);

  const traceRouteAttemptCounterRef = useRef(0);
  const traceRouteOutcome = useCallback(
    async (nodeId: number, signal?: AbortSignal): Promise<LinkTestTraceResult> => {
      const outcomeRef: { value: MeshcoreTraceRouteOutcome; result?: MeshcoreTraceResultEntry } = {
        value: 'not-sent',
      };
      traceRouteAttemptCounterRef.current += 1;
      const ok = await traceRoute(nodeId, {
        signal,
        coalesceKey: `link-test:${traceRouteAttemptCounterRef.current}`,
        outcomeRef,
      });
      return { outcome: ok ? 'ok' : outcomeRef.value, result: outcomeRef.result };
    },
    [traceRoute],
  );

  const resolveAdminRouteKindForNode = useCallback((nodeId: number): MeshcoreRepeaterRouteKind => {
    const id = nodeId >>> 0;
    return meshcoreRepeaterRouteKind(
      outPathMapRef.current.get(id),
      radioContactPathLenByNodeRef.current.get(id),
    );
  }, []);

  /** As above, without a learned path the radio dropped at a re-add (Direct only reads this). */
  const resolveAdminCurrentRouteKindForNode = useCallback(
    (nodeId: number): MeshcoreRepeaterRouteKind => {
      const id = nodeId >>> 0;
      return meshcoreRepeaterRouteKind(
        meshcoreLearnedPathSinceRadioReset(
          outPathMapRef.current,
          droppedOutPathByNodeRef.current,
          id,
        ),
        radioContactPathLenByNodeRef.current.get(id),
      );
    },
    [],
  );

  /** Per-repeater route mode (issue 1566); a node with no known public key stays on Auto. */
  const resolveAdminRouteModeForNode = useCallback((nodeId: number): MeshcoreRepeaterRouteMode => {
    const id = nodeId >>> 0;
    const pubKey = pubKeyMapRef.current.get(id);
    if (pubKey) return getMeshcoreRepeaterRouteMode(bytesToHex(pubKey));
    // Same key the Repeaters badge reads, for a node whose key map entry is not loaded yet.
    const nodeKeyHex = getIdentityNode(meshcoreIdentityIdRef.current, id)?.public_key_hex;
    return nodeKeyHex ? getMeshcoreRepeaterRouteMode(nodeKeyHex) : 'auto';
  }, []);

  /**
   * Zero-hop route mode: point the radio contact at the node with a zero-hop route before a send.
   * Skips the radio round trip when the radio is already known to hold one: zero hops in its
   * packed length (0x00, 0x40 or 0x80 by path hash size) and no relays in the stored path.
   * Failure point: no connection, key or node, or a radio error, rejects and nothing is sent.
   */
  const ensureZeroHopRouteForNode = useCallback(
    async (nodeId: number): Promise<void> => {
      const id = nodeId >>> 0;
      const node = getIdentityNode(meshcoreIdentityIdRef.current, id);
      const stored = outPathMapRef.current.get(id);
      if (
        meshcoreRadioContactRoute(radioContactPathLenByNodeRef.current.get(id))?.hopCount === 0 &&
        (stored === undefined || resolveMeshcoreAdminHopsAway(node, stored) === 0)
      ) {
        return;
      }
      const conn = resolveMeshcoreConn();
      if (!conn) throw new Error(MESHCORE_ERR_NOT_CONNECTED);
      const pubKey = pubKeyMapRef.current.get(id) ?? (await ensureNodePubKey(id)) ?? undefined;
      if (!pubKey || !node) throw new Error(MESHCORE_ERR_NODE_NOT_FOUND);
      const written = await setMeshcoreRadioContactZeroHop(
        conn,
        id,
        pubKey,
        node,
        repeaterRemoteRpcRef.current,
        // Same resolution Ping sizes its seed from (live mode, else the synced setting).
        resolveMeshcoreCompanionPathHashMode(pathHashModeRef.current),
      );
      outPathMapRef.current.set(id, new Uint8Array(0));
      radioContactPathLenByNodeRef.current.set(id, written);
    },
    [ensureNodePubKey, resolveMeshcoreConn],
  );

  const resetContactPathForEscalation = useCallback(
    async (nodeId: number): Promise<boolean> => {
      const conn = resolveMeshcoreConn();
      if (!conn) return false;
      let pubKey = pubKeyMapRef.current.get(nodeId);
      pubKey ??= (await ensureNodePubKey(nodeId)) ?? undefined;
      if (!pubKey) {
        console.warn(
          'mcL1273 [useMeshcoreRuntime] resetContactPathForEscalation: no public key for node',
          nodeId,
        );
        return false;
      }
      try {
        await conn.resetPath(pubKey);
        outPathMapRef.current.delete(nodeId >>> 0);
        // The radio now floods to this contact; keep the cached length in step.
        radioContactPathLenByNodeRef.current.set(nodeId >>> 0, MESHCORE_OUT_PATH_UNKNOWN_BYTE);
        return true;
      } catch (e: unknown) {
        console.warn(
          'mcL1274 [useMeshcoreRuntime] resetContactPathForEscalation error ' +
            errLikeToLogString(e),
        );
        return false;
      }
    },
    [ensureNodePubKey, resolveMeshcoreConn],
  );

  const meshcoreRepeaterRouteEscalationScope = useCallback(
    () => meshcoreIdentityIdRef.current ?? meshcorePendingDriverIdentityRef.current ?? null,
    [],
  );

  const meshcoreRepeaterRouteEscalationSharedDeps = useMemo(
    (): Pick<
      MeshcoreRepeaterRouteEscalationDeps,
      | 'resetContactPath'
      | 'resolveRouteKind'
      | 'resolveCurrentRouteKind'
      | 'escalationScope'
      | 'captureEscalationContext'
      | 'isEscalationContextCurrent'
      | 'routeMode'
      | 'ensureZeroHopRoute'
    > => ({
      resetContactPath: resetContactPathForEscalation,
      resolveRouteKind: resolveAdminRouteKindForNode,
      resolveCurrentRouteKind: resolveAdminCurrentRouteKindForNode,
      routeMode: resolveAdminRouteModeForNode,
      ensureZeroHopRoute: ensureZeroHopRouteForNode,
      escalationScope: meshcoreRepeaterRouteEscalationScope,
      captureEscalationContext: () => ({
        identity: meshcoreIdentityIdRef.current ?? meshcorePendingDriverIdentityRef.current ?? null,
        connection: connRef.current,
      }),
      // Pre-reset / same-route retries: require the captured handle to still be connRef.
      // Auto flood after a successful resetPath skips this check in route escalation — configure
      // can rewrite connRef mid-await on macOS while the closed-over request handle stays up.
      isEscalationContextCurrent: (ctx) => ctx.connection === connRef.current,
    }),
    [
      resetContactPathForEscalation,
      resolveAdminRouteKindForNode,
      resolveAdminCurrentRouteKindForNode,
      resolveAdminRouteModeForNode,
      ensureZeroHopRouteForNode,
      meshcoreRepeaterRouteEscalationScope,
    ],
  );
  meshcoreRepeaterRouteEscalationSharedDepsRef.current = meshcoreRepeaterRouteEscalationSharedDeps;

  const makeRepeaterLoginOpts = useCallback(
    (conn: MeshCoreConnection, nodeId: number, pubKey: Uint8Array) => {
      const node = getIdentityNode(meshcoreIdentityIdRef.current, nodeId);
      if (!node) return undefined;
      return {
        hopsAway: resolveAdminHopsForNode(nodeId),
        restoreRadioContact: async () => {
          try {
            await addMeshcoreNodeContactToRadio(conn, pubKey, node, repeaterRemoteRpcRef.current);
            noteRadioContactReadded(
              radioContactPathLenByNodeRef.current,
              droppedOutPathByNodeRef.current,
              outPathMapRef.current,
              nodeId,
            );
          } catch (e: unknown) {
            maybeRequestMeshcoreAutoOffloadForError(e instanceof Error ? e.cause : e);
            throw e;
          }
        },
      };
    },
    [resolveAdminHopsForNode],
  );

  const requestRepeaterStatus = useCallback(
    async (nodeId: number) => {
      setMeshcoreRepeaterRpcPending((prev) =>
        setRepeaterAdminRpcPending(prev, nodeId, 'status', true),
      );
      try {
        return await runMeshcoreRepeaterRpcOnce('status', nodeId, async () => {
          // TCP/serial promote `configured` before the channel dump finishes; status must not
          // share the companion link with indexed getChannel reads (Err listeners + frames).
          await waitForRadioChatSetup(
            () => !initChannelsReadyRef.current || meshcoreInitConnInFlightRef.current,
            () => {
              if (!resolveMeshcoreConn()) throw new Error(MESHCORE_ERR_NOT_CONNECTED);
            },
          );
          const pubKey = await ensureNodePubKey(nodeId);
          if (!pubKey) {
            const msg = MESHCORE_ERR_NODE_NOT_FOUND;
            setMeshcoreStatusErrors((prev) => {
              const next = new Map(prev);
              next.set(nodeId, msg);
              return next;
            });
            throw new Error(msg);
          }
          if (!resolveMeshcoreConn()) {
            setMeshcoreStatusErrors((prev) => {
              const next = new Map(prev);
              next.set(nodeId, MESHCORE_ERR_NOT_CONNECTED);
              return next;
            });
            throw new Error(MESHCORE_ERR_NOT_CONNECTED);
          }
          const hopsAway = resolveAdminHopsForNode(nodeId);
          const timeoutMs = MESHCORE_STATUS_TIMEOUT_MS;
          const timing = beginMeshcoreRepeaterTiming({
            op: 'status',
            nodeId,
            hops: hopsAway,
            pathSource: resolveAdminRouteKindForNode(nodeId),
          });
          setMeshcoreStatusErrors((prev) => {
            const next = new Map(prev);
            next.delete(nodeId);
            return next;
          });
          let roomStatusSessionStale: (() => boolean) | undefined;
          try {
            const conn = resolveMeshcoreConn();
            if (!conn) {
              throw new Error(MESHCORE_ERR_NOT_CONNECTED);
            }
            const settle = await awaitMeshcoreRepeaterPingSettleForNode(
              nodeId,
              MESHCORE_REPEATER_PING_SETTLE_SOFT_MS,
            );
            markMeshcoreRepeaterTimingPhase(timing, 'settle');
            if (settle.proceededBusy) {
              console.warn(
                `mcL1275 [useMeshcoreRuntime] status proceeding while ping busy node=${nodeId} waitedMs=${settle.waitedMs}`,
              );
            }
            const statusNode = getIdentityNode(meshcoreIdentityIdRef.current, nodeId);
            const statusHwModel = statusNode?.hw_model;
            const raw = await (async () => {
              if (meshcoreShouldPingRoomViaStatus(statusHwModel)) {
                const statusSetupGen = meshcoreSetupGenerationRef.current;
                const statusConn = conn;
                const statusSessionStale = (): boolean =>
                  meshcoreSetupGenerationRef.current !== statusSetupGen ||
                  resolveMeshcoreConn() !== statusConn;
                roomStatusSessionStale = statusSessionStale;
                const routeBytes = outPathMapRef.current.get(nodeId);
                let useUnknownRouteHops = false;
                const resolveRoomStatusHops = (): number =>
                  useUnknownRouteHops
                    ? resolveMeshcoreAdminHopsAway(statusNode, undefined)
                    : resolveMeshcoreAdminHopsAway(statusNode, routeBytes ?? new Uint8Array());
                const sendRoomStatus = (): Promise<
                  Awaited<ReturnType<typeof runMeshcoreRepeaterStatusRequest>>
                > =>
                  runMeshcoreRepeaterStatusRequest(statusConn, pubKey, {
                    hopsAway: resolveRoomStatusHops(),
                    runSerialized: repeaterRemoteRpcRef.current,
                    beforeSend: () =>
                      awaitMeshcoreRepeaterAdminRfIdle(MESHCORE_REPEATER_ADMIN_RF_IDLE_MS),
                  });
                const roomRaw = await withMeshcoreRepeaterLoginFallback(
                  nodeId,
                  {
                    ...meshcoreRepeaterRouteEscalationSharedDeps,
                    canLogin: () => false,
                    login: async () => {
                      // Rooms keep BBS sessions; Room Status never logs in.
                    },
                  },
                  async () =>
                    runMeshcoreRoomStatusWithNotFoundRestore({
                      send: sendRoomStatus,
                      restoreContact: statusNode
                        ? async () => {
                            console.warn(
                              'mcL1276 [useMeshcoreRuntime] room status: contact missing from radio; re-adding',
                            );
                            try {
                              await addMeshcoreNodeContactToRadio(
                                statusConn,
                                pubKey,
                                statusNode,
                                repeaterRemoteRpcRef.current,
                              );
                              noteRadioContactReadded(
                                radioContactPathLenByNodeRef.current,
                                droppedOutPathByNodeRef.current,
                                outPathMapRef.current,
                                nodeId,
                              );
                            } catch (e: unknown) {
                              if (!statusSessionStale()) {
                                maybeRequestMeshcoreAutoOffloadForError(
                                  e instanceof Error ? e.cause : e,
                                );
                              }
                              throw e;
                            }
                          }
                        : undefined,
                      isSessionStale: statusSessionStale,
                      afterRestore: () => {
                        radioContactPathLenByNodeRef.current.set(
                          nodeId >>> 0,
                          MESHCORE_OUT_PATH_UNKNOWN_BYTE,
                        );
                        useUnknownRouteHops = true;
                      },
                    }),
                );
                if (statusSessionStale()) {
                  throw new Error(MESHCORE_ERR_NOT_CONNECTED);
                }
                return roomRaw;
              }
              let loginConn: MeshCoreConnection | null = null;
              return withMeshcoreRepeaterLoginFallback(
                nodeId,
                {
                  ...meshcoreRepeaterRouteEscalationSharedDeps,
                  // Rooms keep their own BBS session; only repeater passwords are used here.
                  canLogin: (id) =>
                    statusHwModel !== 'Room' && meshcoreRepeaterHasResolvablePassword(id),
                  login: () => {
                    const loginHandle = resolveMeshcoreConn() ?? conn;
                    loginConn = loginHandle;
                    return meshcoreTryRemoteServerLogin(
                      loginHandle,
                      nodeId,
                      pubKey,
                      statusHwModel,
                      repeaterRemoteRpcRef.current,
                      makeRepeaterLoginOpts(loginHandle, nodeId, pubKey),
                    );
                  },
                },
                async ({ escalated, loggedIn }) => {
                  if (escalated) markMeshcoreRepeaterTimingPhase(timing, 'escalated');
                  // Prefer the live handle after resetPath: configure can rewrite connRef while
                  // CMD_RESET_PATH is in flight; the closed-over conn may no longer write frames.
                  const sendConn = resolveMeshcoreConn() ?? conn;
                  // Login must authorize the same session that sends. If the handle changed
                  // between login and send, stop rather than send from an unauthenticated
                  // replacement session.
                  if (loggedIn && loginConn != null && sendConn !== loginConn) {
                    throw new MeshcoreRepeaterEscalationStaleError();
                  }
                  // Bounded idle returns promptly when no TraceData is in flight.
                  return runMeshcoreRepeaterStatusRequest(sendConn, pubKey, {
                    hopsAway: escalated ? resolveAdminHopsForNode(nodeId) : hopsAway,
                    runSerialized: repeaterRemoteRpcRef.current,
                    beforeSend: () =>
                      awaitMeshcoreRepeaterAdminRfIdle(MESHCORE_REPEATER_ADMIN_RF_IDLE_MS),
                  });
                },
              );
            })();
            logMeshcoreRepeaterTimingSuccess(timing);
            const lastSnrDb = raw.last_snr * MESHCORE_RPC_SNR_RAW_TO_DB;
            const status: MeshCoreRepeaterStatus = {
              battMilliVolts: raw.batt_milli_volts,
              noiseFloor: raw.noise_floor,
              lastRssi: raw.last_rssi,
              lastSnr: lastSnrDb,
              nPacketsRecv: raw.n_packets_recv,
              nPacketsSent: raw.n_packets_sent,
              totalAirTimeSecs: raw.total_air_time_secs,
              totalUpTimeSecs: raw.total_up_time_secs,
              nSentFlood: raw.n_sent_flood,
              nSentDirect: raw.n_sent_direct,
              nRecvFlood: raw.n_recv_flood,
              nRecvDirect: raw.n_recv_direct,
              errEvents: raw.err_events,
              nDirectDups: raw.n_direct_dups,
              nFloodDups: raw.n_flood_dups,
              currTxQueueLen: raw.curr_tx_queue_len,
              fetchedAt: Date.now(),
            };
            setMeshcoreNodeStatus((prev) => {
              const next = new Map(prev);
              next.set(nodeId, status);
              return next;
            });
            setNodes((prev) => {
              const cur = prev.get(nodeId);
              if (!cur) return prev;
              const next = new Map(prev);
              next.set(nodeId, { ...cur, snr: lastSnrDb, rssi: raw.last_rssi });
              return next;
            });
            useRepeaterSignalStore.getState().recordSignal(nodeId, status.lastSnr);
            useNoiseFloorHistoryStore
              .getState()
              .recordSample(nodeId, status.noiseFloor, status.fetchedAt);
            bumpMeshcoreNodeLastHeardFromRpc(nodeId);
            if (Number.isFinite(lastSnrDb) && Number.isFinite(raw.last_rssi)) {
              void window.electronAPI.db
                .updateMeshcoreContactLastRf(
                  meshcoreDbIdentityId(meshcoreIdentityIdRef.current),
                  nodeId,
                  lastSnrDb,
                  raw.last_rssi,
                )
                .catch((e: unknown) => {
                  console.warn(
                    'mcL1277 [useMeshcoreRuntime] updateMeshcoreContactLastRf error ' +
                      errLikeToLogString(e),
                  );
                });
            }
          } catch (e: unknown) {
            if (roomStatusSessionStale?.()) {
              console.warn(
                'mcL1278 [useMeshcoreRuntime] requestRepeaterStatus abandoned (session stale) ' +
                  errLikeToLogString(e),
              );
              throw e instanceof Error ? e : new Error(String(e));
            }
            const rawErr = e instanceof Error ? e.message : String(e);
            const errMsg = rawErr && rawErr !== 'undefined' ? rawErr : MESHCORE_ERR_REQUEST_FAILED;
            if (
              errMsg.toLowerCase().includes('timeout') ||
              errMsg.toLowerCase().includes('timed out')
            ) {
              logMeshcoreRepeaterTimingTimeout(timing);
            }
            const friendlyErr = meshcoreStoredUserMessage(
              meshcoreRepeaterRpcErrorMessage(
                errMsg,
                meshcoreRepeaterAdminRpcErrorBudgetMs(errMsg, timeoutMs),
              ),
            );
            setMeshcoreStatusErrors((prev) => {
              const next = new Map(prev);
              next.set(nodeId, friendlyErr);
              return next;
            });
            console.warn(
              'mcL1279 [useMeshcoreRuntime] requestRepeaterStatus error ' + errLikeToLogString(e),
            );
            throw new Error(friendlyErr);
          }
        });
      } finally {
        setMeshcoreRepeaterRpcPending((prev) =>
          setRepeaterAdminRpcPending(prev, nodeId, 'status', false),
        );
      }
    },
    [
      bumpMeshcoreNodeLastHeardFromRpc,
      ensureNodePubKey,
      makeRepeaterLoginOpts,
      meshcoreRepeaterRouteEscalationSharedDeps,
      resolveAdminHopsForNode,
      resolveAdminRouteKindForNode,
      resolveMeshcoreConn,
    ],
  );
  requestRepeaterStatusRef.current = requestRepeaterStatus;

  /** Drop pre-reboot Status counters and re-query once the repeater has had time to boot. */
  const scheduleRepeaterPostRebootStatus = useCallback((nodeId: number) => {
    const connectionAtReboot = connRef.current;
    const identityAtReboot = meshcoreIdentityIdRef.current;
    const setupGenerationAtReboot = meshcoreSetupGenerationRef.current;
    setMeshcoreNodeStatus((prev) => {
      if (!prev.has(nodeId)) return prev;
      const next = new Map(prev);
      next.delete(nodeId);
      return next;
    });
    setMeshcoreStatusErrors((prev) => {
      if (!prev.has(nodeId)) return prev;
      const next = new Map(prev);
      next.delete(nodeId);
      return next;
    });
    postRebootStatusSchedulerRef.current?.schedule(
      nodeId,
      () =>
        connectionAtReboot != null &&
        connectionAtReboot === connRef.current &&
        identityAtReboot === meshcoreIdentityIdRef.current &&
        setupGenerationAtReboot === meshcoreSetupGenerationRef.current,
    );
  }, []);

  /** Repeater login options: hop-aware receipt waits and re-add on SendLogin ERR_CODE_NOT_FOUND. */
  /** Decode Cayenne LPP from a telemetry reply or push and update the per-node telemetry stores. */
  const applyMeshcoreTelemetryLpp = useCallback(
    (nodeId: number, lppSensorData: Uint8Array | undefined, source: 'rpc' | 'push') => {
      const entries = parseMeshcoreTelemetryEntries(lppSensorData);
      const result = buildMeshcoreTelemetryResult(entries);
      setMeshcoreNodeTelemetry((prev) => {
        const next = new Map(prev);
        next.set(nodeId, result);
        return next;
      });
      setMeshcoreTelemetryErrors((prev) => {
        const next = new Map(prev);
        next.delete(nodeId);
        return next;
      });
      const fromWire = cayenneWireEntriesToEnvironmentReading(entries);
      const hasEnv = hasMeshcoreEnvironmentReading(fromWire, result);
      if (hasEnv) {
        const point = buildMeshcoreEnvironmentPoint(nodeId, result, fromWire);
        setEnvironmentTelemetry((prev) => [...prev, point].slice(-MAX_ENV_TELEMETRY_POINTS));
        const identityId = meshcoreIdentityIdRef.current;
        if (identityId) {
          recordEnvironmentReading(
            'meshcore',
            identityId,
            nodeId,
            fromWire ?? {
              temperature: result.temperature,
              mcuTemperature: result.mcuTemperature,
              relativeHumidity: result.relativeHumidity,
              barometricPressure: result.barometricPressure,
            },
            source,
            point.timestamp,
          );
        }
      }
      const altM = meshcoreTelemetryGpsAltitudeMeters(result.gps);
      if (altM !== undefined) {
        setNodes((prev) => withNodeAltitude(prev, nodeId, altM));
      }
      // Companion self LPP GPS is the only MeshCore radio fix that counts as device GPS
      // (advert lat/lon can be user- or app-set via setAdvertLatLong).
      if (nodeId === myNodeNumRef.current && result.gps) {
        const gpsLat = result.gps.latitude;
        const gpsLon = result.gps.longitude;
        if (typeof gpsLat === 'number' && typeof gpsLon === 'number') {
          recordRadioSelfPosition('meshcore', gpsLat, gpsLon, result.gps.altitude);
          void refreshOurPositionMeshCoreRef.current().catch((e: unknown) => {
            console.debug(
              '[useMeshcoreRuntime] refreshOurPosition after self telemetry GPS ' +
                errLikeToLogString(e),
            );
          });
        }
      }
      meshcoreTelemetryChannelsRef.current.set(
        nodeId,
        entries.map((e) => ({ channel: e.channel, type: e.type })),
      );
      if (source === 'push') bumpMeshcoreNodeLastHeardFromRpc(nodeId);
    },
    [bumpMeshcoreNodeLastHeardFromRpc],
  );

  const requestTelemetry = useCallback(
    async (nodeId: number, opts?: { timeoutMs?: number }) => {
      setMeshcoreRepeaterRpcPending((prev) =>
        setRepeaterAdminRpcPending(prev, nodeId, 'telemetry', true),
      );
      try {
        return await runMeshcoreRepeaterRpcOnce('telemetry', nodeId, async () => {
          await waitForRadioChatSetup(
            () => !initChannelsReadyRef.current || meshcoreInitConnInFlightRef.current,
            () => {
              if (!resolveMeshcoreConn()) throw new Error(MESHCORE_ERR_NOT_CONNECTED);
            },
          );
          setMeshcoreTelemetryErrors((prev) => {
            const next = new Map(prev);
            next.delete(nodeId);
            return next;
          });
          const pubKey = await ensureNodePubKey(nodeId);
          if (!pubKey) {
            const msg = MESHCORE_ERR_NODE_NOT_FOUND;
            setMeshcoreTelemetryErrors((prev) => {
              const next = new Map(prev);
              next.set(nodeId, msg);
              return next;
            });
            throw new Error(msg);
          }
          if (!resolveMeshcoreConn()) {
            setMeshcoreTelemetryErrors((prev) => {
              const next = new Map(prev);
              next.set(nodeId, MESHCORE_ERR_NOT_CONNECTED);
              return next;
            });
            throw new Error(MESHCORE_ERR_NOT_CONNECTED);
          }
          const hopsAway = resolveAdminHopsForNode(nodeId);
          const timeoutMs = opts?.timeoutMs ?? MESHCORE_TELEMETRY_TIMEOUT_MS;
          const timing = beginMeshcoreRepeaterTiming({
            op: 'telemetry',
            nodeId,
            hops: hopsAway,
            pathSource: resolveAdminRouteKindForNode(nodeId),
          });
          try {
            const conn = resolveMeshcoreConn();
            if (!conn) {
              throw new Error(MESHCORE_ERR_NOT_CONNECTED);
            }
            const settle = await awaitMeshcoreRepeaterPingSettleForNode(
              nodeId,
              MESHCORE_REPEATER_PING_SETTLE_SOFT_MS,
            );
            markMeshcoreRepeaterTimingPhase(timing, 'settle');
            if (settle.proceededBusy) {
              console.warn(
                `mcL1281 [useMeshcoreRuntime] telemetry proceeding while ping busy node=${nodeId} waitedMs=${settle.waitedMs}`,
              );
            }
            await withMeshcoreRepeaterRouteEscalation(
              nodeId,
              meshcoreRepeaterRouteEscalationSharedDeps,
              async ({ escalated }) => {
                if (escalated) markMeshcoreRepeaterTimingPhase(timing, 'escalated');
                await meshcoreTryRemoteServerLogin(
                  conn,
                  nodeId,
                  pubKey,
                  getIdentityNode(meshcoreIdentityIdRef.current, nodeId)?.hw_model,
                  repeaterRemoteRpcRef.current,
                  makeRepeaterLoginOpts(conn, nodeId, pubKey),
                );
                await prepareMeshcoreZeroHopRouteAfterLogin(
                  meshcoreRepeaterRouteEscalationSharedDeps,
                  nodeId,
                );
                // Bounded idle returns promptly when no TraceData is in flight.
                const raw = await runMeshcoreRepeaterTelemetryRequest(conn, pubKey, {
                  hopsAway,
                  ...(opts?.timeoutMs != null ? { replyWaitCapMs: opts.timeoutMs } : {}),
                  runSerialized: repeaterRemoteRpcRef.current,
                  beforeSend: () =>
                    awaitMeshcoreRepeaterAdminRfIdle(MESHCORE_REPEATER_ADMIN_RF_IDLE_MS),
                });
                applyMeshcoreTelemetryLpp(nodeId, raw.lppSensorData, 'rpc');
              },
            );
            logMeshcoreRepeaterTimingSuccess(timing);
          } catch (e: unknown) {
            const rawErr = e instanceof Error ? e.message : String(e);
            const errMsg = rawErr && rawErr !== 'undefined' ? rawErr : MESHCORE_ERR_REQUEST_FAILED;
            if (
              errMsg.toLowerCase().includes('timeout') ||
              errMsg.toLowerCase().includes('timed out')
            ) {
              logMeshcoreRepeaterTimingTimeout(timing);
            }
            const friendlyErr = meshcoreStoredUserMessage(
              meshcoreRepeaterRpcErrorMessage(
                errMsg,
                meshcoreRepeaterAdminRpcErrorBudgetMs(errMsg, timeoutMs),
              ),
            );
            setMeshcoreTelemetryErrors((prev) => {
              const next = new Map(prev);
              next.set(nodeId, friendlyErr);
              return next;
            });
            console.warn(
              'mcL1282 [useMeshcoreRuntime] requestTelemetry error ' + errLikeToLogString(e),
            );
            throw new Error(friendlyErr);
          }
        });
      } finally {
        setMeshcoreRepeaterRpcPending((prev) =>
          setRepeaterAdminRpcPending(prev, nodeId, 'telemetry', false),
        );
      }
    },
    [
      applyMeshcoreTelemetryLpp,
      ensureNodePubKey,
      makeRepeaterLoginOpts,
      meshcoreRepeaterRouteEscalationSharedDeps,
      resolveAdminHopsForNode,
      resolveAdminRouteKindForNode,
      resolveMeshcoreConn,
    ],
  );

  const requestSelfTelemetry = useCallback(
    async (opts?: { timeoutMs?: number }) => {
      const conn = resolveMeshcoreConn();
      if (!conn) {
        throw new Error(MESHCORE_ERR_NOT_CONNECTED);
      }
      const selfKey = selfInfoRef.current?.publicKey;
      if (!(selfKey instanceof Uint8Array) || selfKey.length < 6) {
        throw new Error(MESHCORE_ERR_NODE_NOT_FOUND);
      }
      const myNodeId = myNodeNumRef.current;
      if (myNodeId <= 0) {
        throw new Error(MESHCORE_ERR_NODE_NOT_FOUND);
      }
      const setupGen = meshcoreSetupGenerationRef.current;
      const raw = await runMeshcoreSelfTelemetryRequest(conn, selfKey, {
        timeoutMs: opts?.timeoutMs,
      });
      // prepareRfConnect bumps setup generation; do not apply a superseded radio's LPP/GPS.
      if (meshcoreSetupGenerationRef.current !== setupGen || connRef.current !== conn) {
        return;
      }
      applyMeshcoreTelemetryLpp(myNodeId, raw.lppSensorData, 'rpc');
    },
    [applyMeshcoreTelemetryLpp, resolveMeshcoreConn],
  );

  requestSelfTelemetryMeshCoreRef.current = requestSelfTelemetry;

  /** Binary request to a sensor after the same login path as Sensor telemetry. */
  const sendMeshcoreSensorRequest = useCallback(
    async (nodeId: number, payload: Uint8Array): Promise<Uint8Array> => {
      const pubKey = await ensureNodePubKey(nodeId);
      if (!pubKey) throw new Error(MESHCORE_ERR_NODE_NOT_FOUND);
      const conn = resolveMeshcoreConn();
      if (!conn) throw new Error(MESHCORE_ERR_NOT_CONNECTED);
      const hopsAway = resolveAdminHopsForNode(nodeId);
      await awaitMeshcoreRepeaterPingSettleForNode(nodeId, MESHCORE_REPEATER_PING_SETTLE_SOFT_MS);
      return withMeshcoreRepeaterRouteEscalation(
        nodeId,
        meshcoreRepeaterRouteEscalationSharedDeps,
        async () => {
          await meshcoreTryRemoteServerLogin(
            conn,
            nodeId,
            pubKey,
            getIdentityNode(meshcoreIdentityIdRef.current, nodeId)?.hw_model,
            repeaterRemoteRpcRef.current,
            makeRepeaterLoginOpts(conn, nodeId, pubKey),
          );
          await prepareMeshcoreZeroHopRouteAfterLogin(
            meshcoreRepeaterRouteEscalationSharedDeps,
            nodeId,
          );
          return runMeshcoreRepeaterBinaryRequest(
            conn,
            pubKey,
            payload,
            { hopsAway },
            repeaterRemoteRpcRef.current,
            () => awaitMeshcoreRepeaterAdminRfIdle(MESHCORE_REPEATER_ADMIN_RF_IDLE_MS),
          );
        },
      );
    },
    [
      ensureNodePubKey,
      makeRepeaterLoginOpts,
      meshcoreRepeaterRouteEscalationSharedDeps,
      resolveAdminHopsForNode,
      resolveMeshcoreConn,
    ],
  );

  const getMeshcoreTelemetryChannels = useCallback(
    async (nodeId: number): Promise<readonly MeshcoreLppChannelEntry[]> => {
      const cached = meshcoreTelemetryChannelsRef.current.get(nodeId);
      if (cached && cached.length > 0) return cached;
      await requestTelemetry(nodeId);
      return meshcoreTelemetryChannelsRef.current.get(nodeId) ?? [];
    },
    [requestTelemetry],
  );

  const onMeshcoreTelemetryPush = useCallback(
    (nodeId: number, lpp: Uint8Array) => {
      applyMeshcoreTelemetryLpp(nodeId, lpp, 'push');
    },
    [applyMeshcoreTelemetryLpp],
  );

  const telemetryPush = useMeshcoreTelemetryPush({
    connRef,
    connected: state.status === 'configured' || state.status === 'connected',
    getTelemetryChannels: getMeshcoreTelemetryChannels,
    sendSensorRequest: sendMeshcoreSensorRequest,
    onPushTelemetry: onMeshcoreTelemetryPush,
  });
  useEffect(() => {
    meshcoreTelemetryPushClearRef.current = telemetryPush.clearAll;
  }, [telemetryPush.clearAll]);

  const requestNeighbors = useCallback(
    async (nodeId: number, opts?: MeshcoreRequestNeighborsOpts) => {
      const offset = Math.max(0, Math.min(0xffff, Math.floor(opts?.offset ?? 0)));
      // Keep this request bound to the identity/profile/session that owned it when it began.
      // The live connection handle may still change for configure during the same session.
      const requestSetupGen = meshcoreSetupGenerationRef.current;
      const requestIdentityId =
        meshcoreIdentityIdRef.current ?? meshcorePendingDriverIdentityRef.current;
      const requestProfileIdentityId = getActiveMeshProfileHistoryIdentityId('meshcore');
      const isRequestSessionCurrent = (): boolean =>
        meshcoreSetupGenerationRef.current === requestSetupGen &&
        (meshcoreIdentityIdRef.current ?? meshcorePendingDriverIdentityRef.current) ===
          requestIdentityId &&
        getActiveMeshProfileHistoryIdentityId('meshcore') === requestProfileIdentityId;
      setMeshcoreRepeaterRpcPending((prev) =>
        setRepeaterAdminRpcPending(prev, nodeId, 'neighbors', true),
      );
      try {
        return await runMeshcoreRepeaterRpcOnce(
          'neighbors',
          nodeId,
          async () => {
            await waitForRadioChatSetup(
              () => !initChannelsReadyRef.current || meshcoreInitConnInFlightRef.current,
              () => {
                if (!resolveMeshcoreConn()) throw new Error(MESHCORE_ERR_NOT_CONNECTED);
              },
            );
            if (!isRequestSessionCurrent()) throw new MeshcoreRepeaterEscalationStaleError();
            const pubKey = await ensureNodePubKey(nodeId);
            if (!pubKey) {
              const msg = meshcoreStoredUserMessage(MESHCORE_ERR_NODE_NOT_FOUND);
              setMeshcoreNeighborErrors((prev) => {
                const next = new Map(prev);
                next.set(nodeId, msg);
                return next;
              });
              throw new Error(MESHCORE_ERR_NODE_NOT_FOUND);
            }
            if (!isRequestSessionCurrent()) throw new MeshcoreRepeaterEscalationStaleError();
            if (!resolveMeshcoreConn()) {
              const msg = meshcoreStoredUserMessage(MESHCORE_ERR_NOT_CONNECTED);
              setMeshcoreNeighborErrors((prev) => {
                const next = new Map(prev);
                next.set(nodeId, msg);
                return next;
              });
              throw new Error(MESHCORE_ERR_NOT_CONNECTED);
            }
            const hopsAway = resolveAdminHopsForNode(nodeId);
            const timeoutMs = MESHCORE_NEIGHBORS_TIMEOUT_MS;
            const timing = beginMeshcoreRepeaterTiming({
              op: 'neighbors',
              nodeId,
              hops: hopsAway,
              pathSource: resolveAdminRouteKindForNode(nodeId),
            });
            setMeshcoreNeighborErrors((prev) => {
              const next = new Map(prev);
              next.delete(nodeId);
              return next;
            });
            try {
              const settle = await awaitMeshcoreRepeaterPingSettleForNode(
                nodeId,
                MESHCORE_REPEATER_PING_SETTLE_SOFT_MS,
              );
              markMeshcoreRepeaterTimingPhase(timing, 'settle');
              if (settle.proceededBusy) {
                console.warn(
                  `mcL1283 [useMeshcoreRuntime] neighbors proceeding while ping busy node=${nodeId} waitedMs=${settle.waitedMs}`,
                );
              }
              if (!isRequestSessionCurrent()) throw new MeshcoreRepeaterEscalationStaleError();
              const conn = resolveMeshcoreConn();
              if (!conn) {
                throw new Error(MESHCORE_ERR_NOT_CONNECTED);
              }
              const neighbourPrefixLen = 6;
              const reqBytes = buildMeshcoreGetNeighboursRequest({
                count: MESHCORE_NEIGHBORS_PAGE_SIZE,
                offset,
                orderBy: 0,
                pubKeyPrefixLength: neighbourPrefixLen,
              });
              const neighborsHwModel = getIdentityNode(
                meshcoreIdentityIdRef.current,
                nodeId,
              )?.hw_model;
              let loginConn: MeshCoreConnection | null = null;
              const responseData = await withMeshcoreRepeaterLoginFallback(
                nodeId,
                {
                  ...meshcoreRepeaterRouteEscalationSharedDeps,
                  // Rooms keep their own BBS session; only repeater passwords are used here.
                  canLogin: (id) =>
                    neighborsHwModel !== 'Room' && meshcoreRepeaterHasResolvablePassword(id),
                  login: () => {
                    if (!isRequestSessionCurrent()) {
                      throw new MeshcoreRepeaterEscalationStaleError();
                    }
                    const loginHandle = resolveMeshcoreConn() ?? conn;
                    loginConn = loginHandle;
                    return meshcoreTryRemoteServerLogin(
                      loginHandle,
                      nodeId,
                      pubKey,
                      neighborsHwModel,
                      repeaterRemoteRpcRef.current,
                      makeRepeaterLoginOpts(loginHandle, nodeId, pubKey),
                    );
                  },
                },
                async ({ escalated, loggedIn }) => {
                  if (escalated) markMeshcoreRepeaterTimingPhase(timing, 'escalated');
                  if (!isRequestSessionCurrent()) throw new MeshcoreRepeaterEscalationStaleError();
                  // Prefer the live handle after resetPath: configure can rewrite connRef while
                  // CMD_RESET_PATH is in flight; the closed-over conn may no longer write frames.
                  const sendConn = resolveMeshcoreConn() ?? conn;
                  // Login must authorize the same session that sends. Stop rather than send from
                  // an unauthenticated replacement session.
                  if (loggedIn && loginConn != null && sendConn !== loginConn) {
                    throw new MeshcoreRepeaterEscalationStaleError();
                  }
                  // Bounded idle returns promptly when no TraceData is in flight.
                  return runMeshcoreRepeaterBinaryRequest(
                    sendConn,
                    pubKey,
                    reqBytes,
                    { hopsAway },
                    repeaterRemoteRpcRef.current,
                    () => awaitMeshcoreRepeaterAdminRfIdle(MESHCORE_REPEATER_ADMIN_RF_IDLE_MS),
                  );
                },
              );
              if (!isRequestSessionCurrent()) throw new MeshcoreRepeaterEscalationStaleError();
              logMeshcoreRepeaterTimingSuccess(timing);
              const raw = parseMeshcoreGetNeighboursResponse(responseData, neighbourPrefixLen);
              const neighbours: MeshCoreNeighborEntry[] = raw.neighbours.map((nb) => {
                const prefixHex = Array.from(nb.publicKeyPrefix)
                  .map((b) => b.toString(16).padStart(2, '0'))
                  .join('');
                const resolvedNodeId = pubKeyPrefixMapRef.current.get(prefixHex) ?? 0;
                return {
                  publicKeyPrefix: nb.publicKeyPrefix,
                  prefixHex,
                  resolvedNodeId,
                  heardSecondsAgo: nb.heardSecondsAgo,
                  // parseMeshcoreGetNeighboursResponse already returns dB (int8/4).
                  snr: nb.snr,
                };
              });
              const page: MeshCoreNeighborResult = {
                totalNeighboursCount: raw.totalNeighboursCount,
                neighbours,
                fetchedAt: Date.now(),
              };
              console.debug(
                '[useMeshcoreRuntime] requestNeighbors ok nodeId=' +
                  String(nodeId) +
                  ' offset=' +
                  String(offset) +
                  ' returned=' +
                  String(neighbours.length) +
                  ' total=' +
                  String(raw.totalNeighboursCount),
              );
              setMeshcoreNeighbors((prev) => {
                const outcome = mergeMeshcoreNeighborPage(prev.get(nodeId), page, offset);
                if (outcome.action === 'skip') {
                  return prev;
                }
                const next = new Map(prev);
                next.set(nodeId, outcome.result);
                return next;
              });
              setMeshcoreNeighborErrors((prev) => {
                const next = new Map(prev);
                next.delete(nodeId);
                return next;
              });
            } catch (e: unknown) {
              const rawErr = e instanceof Error ? e.message : String(e);
              const errMsg =
                rawErr && rawErr !== 'undefined' ? rawErr : MESHCORE_ERR_REQUEST_FAILED;
              if (
                errMsg.toLowerCase().includes('timeout') ||
                errMsg.toLowerCase().includes('timed out')
              ) {
                logMeshcoreRepeaterTimingTimeout(timing);
              }
              const friendlyErr = meshcoreStoredUserMessage(
                meshcoreRepeaterRpcErrorMessage(
                  errMsg,
                  meshcoreRepeaterAdminRpcErrorBudgetMs(errMsg, timeoutMs),
                ),
              );
              setMeshcoreNeighborErrors((prev) => {
                const next = new Map(prev);
                next.set(nodeId, friendlyErr);
                return next;
              });
              console.warn(
                'mcL1284 [useMeshcoreRuntime] requestNeighbors error ' + errLikeToLogString(e),
              );
              throw new Error(friendlyErr);
            }
          },
          { coalesceKey: String(offset) },
        );
      } finally {
        setMeshcoreRepeaterRpcPending((prev) =>
          setRepeaterAdminRpcPending(prev, nodeId, 'neighbors', false),
        );
      }
    },
    [
      ensureNodePubKey,
      makeRepeaterLoginOpts,
      meshcoreRepeaterRouteEscalationSharedDeps,
      resolveAdminHopsForNode,
      resolveAdminRouteKindForNode,
      resolveMeshcoreConn,
    ],
  );

  const sendRepeaterCliCommand = useCallback(
    async (nodeId: number, command: string, opts?: MeshcoreRepeaterCliOptions): Promise<string> => {
      const connectionAtRequest = connRef.current;
      const identityAtRequest = meshcoreIdentityIdRef.current;
      const setupGenerationAtRequest = meshcoreSetupGenerationRef.current;
      const isCompanionTarget = opts?.target === 'companion';
      const assertRequestCurrent = () => {
        if (
          (opts?.isCurrent && !opts.isCurrent()) ||
          !connectionAtRequest ||
          connectionAtRequest !== connRef.current ||
          identityAtRequest !== meshcoreIdentityIdRef.current ||
          setupGenerationAtRequest !== meshcoreSetupGenerationRef.current
        ) {
          throw new Error(MESHCORE_ERR_NOT_CONNECTED);
        }
      };
      const trimmed = assertMeshcoreRepeaterCliCommand(command);
      return repeaterCliQueueRef.current(`${identityAtRequest}:${nodeId}`, async () => {
        assertRequestCurrent();
        setMeshcoreRepeaterRpcPending((prev) =>
          setRepeaterAdminRpcPending(prev, nodeId, 'cli', true),
        );
        beginMeshcoreCliReplyHold();
        preemptMeshcoreSilentBulkForCli();
        let cliReplyDrainKickTimer: ReturnType<typeof setInterval> | undefined;
        let cliPendingToken: string | undefined;
        let rebootCommandSent = false;
        const service = repeaterCommandServiceRef.current ?? createRepeaterCommandService();
        repeaterCommandServiceRef.current ??= service;
        try {
          if (isMeshcoreRepeaterCliDangerCommand(trimmed) && !opts?.confirmedDanger) {
            throw new Error(serializeMeshcoreUserMessage('meshcore.errors.cliDangerNotConfirmed'));
          }

          // Cancel in-flight BBS login before room ACL SendLogin (firmware isAdmin()).
          if (getIdentityNode(meshcoreIdentityIdRef.current, nodeId)?.hw_model === 'Room') {
            meshcoreCancelRoomLogin(nodeId);
          }

          const drainBusyAtStart = waitingMessagesDrainBusyRef.current;
          const hopsForDrain = resolveAdminHopsForNode(nodeId);
          // 0-hop: do not block CLI behind a stuck/long waiting-message drain (common right after
          // connect when silent bulk times out). Multi-hop still waits so path/CLI replies can flush.
          const drainWaitMs = hopsForDrain <= 0 ? 0 : MESHCORE_WAITING_MESSAGES_SILENT_TIMEOUT_MS;
          console.debug(
            `[useMeshcoreRuntime] CLI beforeDrain node=0x${nodeId.toString(16)} hops=${hopsForDrain} drainBusy=${drainBusyAtStart} waitMs=${drainWaitMs}`,
          );
          const drainIdle =
            drainWaitMs <= 0
              ? !drainBusyAtStart
              : await awaitMeshcoreWaitingMessagesDrainIdle(
                  () => waitingMessagesDrainBusyRef.current,
                  drainWaitMs,
                );
          console.debug(
            `[useMeshcoreRuntime] CLI afterDrain node=0x${nodeId.toString(16)} drainIdle=${drainIdle} drainBusy=${waitingMessagesDrainBusyRef.current}`,
          );

          let cliTimeoutMs = calculateRepeaterCliTimeout(0, trimmed.length);
          try {
            // CLI is non-idempotent: never coalesce exchanges. Admin per-node queue still
            // serializes. Return the reply promise from the once slot so the slot frees at
            // SENT (reply wait continues outside) without ending the CLI reply hold early.
            const cliCoalesceKey = `${identityAtRequest ?? 'none'}:${++repeaterCliCoalesceSeqRef.current}`;
            const onceResult = await runMeshcoreRepeaterRpcOnce(
              'cli',
              nodeId,
              async (): Promise<{ responsePromise: Promise<string>; timeoutMs: number }> => {
                assertRequestCurrent();
                const pubKey = await ensureNodePubKey(nodeId);
                assertRequestCurrent();
                if (!pubKey) {
                  throw new Error(MESHCORE_ERR_NODE_NOT_FOUND);
                }
                const conn = resolveMeshcoreConn();
                if (!conn) {
                  throw new Error(MESHCORE_ERR_NOT_CONNECTED);
                }

                setMeshcoreCliErrors((prev) => {
                  const next = new Map(prev);
                  next.delete(nodeId);
                  return next;
                });

                {
                  const hopsAwayCli = resolveAdminHopsForNode(nodeId);
                  if (hopsAwayCli > 0) {
                    await awaitMeshcoreRepeaterPingSettleForNode(
                      nodeId,
                      MESHCORE_REPEATER_PING_SETTLE_SOFT_MS,
                    );
                  } else {
                    // 0-hop CLI is a pubkey DM. Clear any in-flight TraceData so waiting-message
                    // drain is not deferred (CLI replies arrive as waiting messages).
                    cancelAllPendingMeshcoreTracePaths(conn, MESHCORE_CLI_PREEMPT_TRACE_REASON);
                  }
                }
                // Remote RF CLI requires server ACL admin (firmware: client->isAdmin()).
                assertRequestCurrent();
                // Guest BBS SendLogin is NOT enough — Room path used to skip ACL login when a
                // guest session existed, so CLI_DATA was ignored with no reply.
                const hwModelForCli = getIdentityNode(
                  meshcoreIdentityIdRef.current,
                  nodeId,
                )?.hw_model;
                const loginOpts = makeRepeaterLoginOpts(conn, nodeId, pubKey);
                if (isCompanionTarget) {
                  // Companion targets have no login; their contact flag 0x10 is the permission.
                } else if (hwModelForCli === 'Room') {
                  const adminPw = resolveRoomAdminPassword(
                    nodeId,
                    meshcoreGetRoomSession(nodeId)?.adminPassword,
                    { pubKey },
                  );
                  if (!adminPw) {
                    throw new Error(
                      serializeMeshcoreUserMessage('repeatersPanel.roomCliNeedsAdminPassword'),
                    );
                  }
                  await withMeshcoreRepeaterRouteEscalation(
                    nodeId,
                    meshcoreRepeaterRouteEscalationSharedDeps,
                    async () => {
                      const aclLogin = await meshcoreRepeaterTryLoginWithPassword(
                        conn,
                        pubKey,
                        adminPw,
                        {
                          runSerialized: repeaterRemoteRpcRef.current,
                          restoreRadioContact: loginOpts?.restoreRadioContact,
                          ...meshcoreRepeaterLoginTimeoutPolicy(loginOpts?.hopsAway),
                        },
                      );
                      assertMeshcoreRepeaterLoginOk(aclLogin);
                      await prepareMeshcoreZeroHopRouteAfterLogin(
                        meshcoreRepeaterRouteEscalationSharedDeps,
                        nodeId,
                      );
                    },
                  );
                } else {
                  // Repeater CLI requires admin ACL; skip/no-password must not send a frame.
                  if (!meshcoreRepeaterHasResolvablePassword(nodeId)) {
                    throw new Error(
                      serializeMeshcoreUserMessage('repeatersPanel.repeaterCliNeedsAdminPassword'),
                    );
                  }
                  await withMeshcoreRepeaterRouteEscalation(
                    nodeId,
                    meshcoreRepeaterRouteEscalationSharedDeps,
                    async () => {
                      await meshcoreTryRemoteServerLogin(
                        conn,
                        nodeId,
                        pubKey,
                        hwModelForCli,
                        repeaterRemoteRpcRef.current,
                        loginOpts,
                      );
                      await prepareMeshcoreZeroHopRouteAfterLogin(
                        meshcoreRepeaterRouteEscalationSharedDeps,
                        nodeId,
                      );
                    },
                  );
                }

                assertRequestCurrent();
                const trace = latest_meshcoreTraceResultsRef.current.get(nodeId);
                const hopCount = computeRepeaterCliHopCount(
                  resolveAdminHopsForNode(nodeId),
                  trace != null ? meshcoreTracePathLenToHops(trace.pathLen) : null,
                );
                const cliBaseTimeoutMs = calculateRepeaterCliTimeout(hopCount, trimmed.length);
                const drainBusyNow = waitingMessagesDrainBusyRef.current;
                const timeoutMs = padRepeaterCliTimeoutForWaitingDrain(
                  cliBaseTimeoutMs,
                  drainBusyAtStart || drainBusyNow || !drainIdle,
                  MESHCORE_WAITING_MESSAGES_SILENT_TIMEOUT_MS,
                );
                const { token, promise, wireTimestampSec } = service.registerPendingCommand(
                  trimmed,
                  [],
                  {
                    timeoutMs,
                    senderNodeId: nodeId,
                  },
                );
                // A queued send can be cancelled before its reply promise reaches the caller.
                void promise.catch((e: unknown) => {
                  console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);
                });
                cliPendingToken = token;
                const commandWithToken = service.formatCommandWithToken(trimmed, token, nodeId);
                const cliWireTimestampSec = wireTimestampSec;

                addCliHistoryEntry(nodeId, {
                  type: 'sent',
                  text: redactMeshcoreCliSecrets(trimmed),
                  timestamp: Date.now(),
                });

                if (trimmed.toLowerCase() === 'clock sync') {
                  try {
                    await conn.syncDeviceTime();
                  } catch (e: unknown) {
                    console.debug(
                      '[useMeshcoreRuntime] companion syncDeviceTime before repeater clock sync ' +
                        errLikeToLogString(e),
                    );
                  }
                }

                console.debug(
                  `[useMeshcoreRuntime] CLI beforeSend node=0x${nodeId.toString(16)} token=${cliPendingToken ?? '?'}`,
                );

                const cliSendStartedAt = Date.now();
                try {
                  await repeaterRemoteRpcRef.current(async () => {
                    {
                      const hopsAwayCli = resolveAdminHopsForNode(nodeId);
                      if (hopsAwayCli > 0) {
                        await awaitMeshcoreRepeaterAdminRfIdle(MESHCORE_REPEATER_ADMIN_RF_IDLE_MS);
                      }
                    }
                    await waitForMeshcoreRadioSentAck(
                      conn,
                      async () => {
                        assertRequestCurrent();
                        const frame = buildSendTxtMsgFrame(
                          isCompanionTarget
                            ? MESHCORE_TXT_TYPE_CLI_COMMAND
                            : MESHCORE_TXT_TYPE_CLI_DATA,
                          0,
                          cliWireTimestampSec,
                          pubKey,
                          new TextEncoder().encode(commandWithToken),
                        );
                        await conn.sendToRadioFrame(frame);
                      },
                      {
                        timeoutMs: MESHCORE_REPEATER_ADMIN_SENT_WAIT_MS,
                        rejectErrMsg: 'radio rejected repeater CLI command',
                      },
                    );
                    markMeshcoreCompanionTx();
                  });
                } catch (sendErr: unknown) {
                  if (cliPendingToken) {
                    const err =
                      sendErr instanceof Error
                        ? sendErr
                        : new Error(errLikeToLogString(sendErr) || 'CLI send failed');
                    service.rejectPending(cliPendingToken, err, nodeId);
                    cliPendingToken = undefined;
                  }
                  throw sendErr;
                }
                if (!isCompanionTarget && isMeshcoreRepeaterRebootCommand(trimmed)) {
                  rebootCommandSent = true;
                }
                const cliSendWaitMs = Date.now() - cliSendStartedAt;
                console.debug(
                  `[useMeshcoreRuntime] CLI sent node=0x${nodeId.toString(16)} token=${cliPendingToken ?? '?'} sendWaitMs=${cliSendWaitMs}`,
                );

                // Reply window starts at SENT — not at pre-send register (send can wait behind drain).
                const drainBusyAtSent = waitingMessagesDrainBusyRef.current;
                const replyTimeoutMs = padRepeaterCliTimeoutForWaitingDrain(
                  cliBaseTimeoutMs,
                  drainBusyAtSent,
                  MESHCORE_WAITING_MESSAGES_SILENT_TIMEOUT_MS,
                );
                if (cliPendingToken) {
                  service.restartPendingTimeoutFromNow(cliPendingToken, replyTimeoutMs, nodeId);
                }
                return { responsePromise: promise, timeoutMs: replyTimeoutMs };
              },
              { coalesceKey: cliCoalesceKey },
            );
            cliTimeoutMs = onceResult.timeoutMs;
            const kickCliReplyDrain = () => {
              void processWaitingMessagesRef
                .current?.({
                  showSyncBanner: false,
                  force: true,
                  incrementalOnly: true,
                })
                ?.catch((e: unknown) => {
                  logMeshcoreWaitingMessagesDrainError('getWaitingMessages error', e, false);
                });
            };
            kickCliReplyDrain();
            cliReplyDrainKickTimer = setInterval(kickCliReplyDrain, 1_000);
            const response = await onceResult.responsePromise;
            assertRequestCurrent();
            // Wire-originated `<` lines are appended only in handleCliResponse (single writer).
            bumpMeshcoreNodeLastHeardFromRpc(nodeId);
            return response;
          } catch (e: unknown) {
            if (cliPendingToken && service.hasPendingCommand(cliPendingToken, nodeId)) {
              const err =
                e instanceof Error ? e : new Error(errLikeToLogString(e) || 'CLI command failed');
              service.rejectPending(cliPendingToken, err, nodeId);
              cliPendingToken = undefined;
            }
            assertRequestCurrent();
            const rawErr = e instanceof Error ? e.message : String(e);
            const errMsg = rawErr && rawErr !== 'undefined' ? rawErr : MESHCORE_ERR_REQUEST_FAILED;
            const friendlyErr = meshcoreStoredUserMessage(
              meshcoreRepeaterRpcErrorMessage(errMsg, cliTimeoutMs),
            );
            setMeshcoreCliErrors((prev) => {
              const next = new Map(prev);
              next.set(nodeId, friendlyErr);
              return next;
            });
            addCliHistoryEntry(nodeId, {
              type: 'received', // source-policy-ok meshcore-cli-received-single-writer local error path only
              text: `[Error: ${friendlyErr}]`,
              timestamp: Date.now(),
            });
            console.warn(
              'mcL1285 [useMeshcoreRuntime] sendRepeaterCliCommand error ' + errLikeToLogString(e),
            );
            throw new Error(friendlyErr);
          }
        } finally {
          if (cliReplyDrainKickTimer != null) {
            clearInterval(cliReplyDrainKickTimer);
          }
          if (
            identityAtRequest === meshcoreIdentityIdRef.current &&
            setupGenerationAtRequest === meshcoreSetupGenerationRef.current
          ) {
            endMeshcoreSilentBulkCliPreempt();
            endMeshcoreCliReplyHold();
            setMeshcoreRepeaterRpcPending((prev) =>
              setRepeaterAdminRpcPending(prev, nodeId, 'cli', false),
            );
            if (rebootCommandSent) scheduleRepeaterPostRebootStatus(nodeId);
          }
        }
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current runtime snapshots; original deps still drive recompute timing.
    [
      addCliHistoryEntry,
      bumpMeshcoreNodeLastHeardFromRpc,
      ensureNodePubKey,
      makeRepeaterLoginOpts,
      meshcoreRepeaterRouteEscalationSharedDeps,
      meshcoreTraceResults,
      resolveAdminHopsForNode,
      resolveMeshcoreConn,
      scheduleRepeaterPostRebootStatus,
    ],
  );

  const companionRemote = useMeshcoreCompanionRemote({ connRef, sendRepeaterCliCommand });

  const setOwnerInfoEntry = useCallback((nodeId: number, entry: MeshcoreOwnerInfoEntry) => {
    meshcoreOwnerInfoCacheGenRef.current = meshcoreSetupGenerationRef.current;
    meshcoreOwnerInfoCacheIdentityRef.current = meshcoreIdentityIdRef.current;
    meshcoreOwnerInfoRef.current.set(nodeId, entry);
    setMeshcoreOwnerInfo((prev) => {
      const next = new Map(prev);
      next.set(nodeId, entry);
      return next;
    });
  }, []);

  const requestNodeOwnerInfo = useCallback(
    async (nodeId: number, opts?: { force?: boolean }): Promise<MeshcoreOwnerInfoEntry | null> => {
      if (!connRef.current) return null;
      if (!meshcoreRadioContactsLoadedRef.current) return null;
      const node = getIdentityNode(meshcoreIdentityIdRef.current, nodeId);
      const hwModel = node?.hw_model;
      if (!meshcoreOwnerInfoSupported(hwModel)) return null;

      if (!opts?.force) {
        const cacheMatchesSession =
          meshcoreOwnerInfoCacheGenRef.current === meshcoreSetupGenerationRef.current &&
          meshcoreOwnerInfoCacheIdentityRef.current === meshcoreIdentityIdRef.current;
        if (!cacheMatchesSession) {
          meshcoreOwnerInfoRef.current.clear();
          meshcoreOwnerInfoInFlightRef.current.clear();
          meshcoreOwnerInfoCacheGenRef.current = meshcoreSetupGenerationRef.current;
          meshcoreOwnerInfoCacheIdentityRef.current = meshcoreIdentityIdRef.current;
        } else {
          const cached = meshcoreOwnerInfoRef.current.get(nodeId);
          if (cached) return cached;
          const inFlight = meshcoreOwnerInfoInFlightRef.current.get(nodeId);
          if (inFlight) return inFlight;
        }
      }

      // CLI cancels an in-flight Room BBS login. Do not hijack that: skip and let Refresh try later.
      if (hwModel === 'Room' && meshcoreIsRoomLoginQueued(nodeId)) return null;

      const identityAtRequest = meshcoreIdentityIdRef.current;
      const generationAtRequest = meshcoreSetupGenerationRef.current;
      const useAnon = !hasResolvableAdminPassword(nodeId, hwModel);

      const ownerFlight: { promise?: Promise<MeshcoreOwnerInfoEntry> } = {};
      ownerFlight.promise = (async (): Promise<MeshcoreOwnerInfoEntry> => {
        try {
          let entry: MeshcoreOwnerInfoEntry;
          if (useAnon) {
            const conn = resolveMeshcoreConn();
            const pubKey = await ensureNodePubKey(nodeId);
            if (!conn || !pubKey) {
              entry = {
                status: 'error',
                fetchedAt: Date.now(),
                reason: 'no-pubkey',
              };
            } else {
              try {
                const hopsAway = resolveAdminHopsForNode(nodeId);
                const parsed = await runMeshcoreAnonOwnerRequest(
                  conn,
                  pubKey,
                  {
                    hopsAway,
                    radioContactPathLen: radioContactPathLenByNodeRef.current.get(nodeId) ?? null,
                  },
                  repeaterRemoteRpcRef.current,
                );
                entry = meshcoreOwnerInfoFromAnon(parsed.ownerInfo, Date.now(), parsed.clock);
              } catch (e) {
                const message = e instanceof Error ? e.message : String(e);
                const reason = /timeout|timed out/i.test(message)
                  ? 'timeout'
                  : /flood/i.test(message)
                    ? 'unreachable'
                    : 'failed';
                console.debug('[useMeshcoreRuntime] anon owner failed ' + message);
                entry = { status: 'error', fetchedAt: Date.now(), reason };
              }
            }
          } else {
            entry = await readMeshcoreOwnerInfo({
              hwModel,
              hasAdminPassword: true,
              send: (command) => sendRepeaterCliCommand(nodeId, command),
            });
          }
          if (
            meshcoreIdentityIdRef.current === identityAtRequest &&
            meshcoreSetupGenerationRef.current === generationAtRequest
          ) {
            setOwnerInfoEntry(nodeId, entry);
          }
          return entry;
        } finally {
          if (meshcoreOwnerInfoInFlightRef.current.get(nodeId) === ownerFlight.promise) {
            meshcoreOwnerInfoInFlightRef.current.delete(nodeId);
          }
        }
      })();
      meshcoreOwnerInfoInFlightRef.current.set(nodeId, ownerFlight.promise);
      return ownerFlight.promise;
    },
    [
      ensureNodePubKey,
      resolveMeshcoreConn,
      resolveAdminHopsForNode,
      sendRepeaterCliCommand,
      setOwnerInfoEntry,
    ],
  );

  const setAnonBasicEntry = useCallback((nodeId: number, entry: MeshcoreAnonBasicEntry) => {
    meshcoreAnonBasicCacheGenRef.current = meshcoreSetupGenerationRef.current;
    meshcoreAnonBasicCacheIdentityRef.current = meshcoreIdentityIdRef.current;
    meshcoreAnonBasicRef.current.set(nodeId, entry);
    setMeshcoreAnonBasic((prev) => {
      const next = new Map(prev);
      next.set(nodeId, entry);
      return next;
    });
  }, []);

  const requestNodeAnonBasic = useCallback(
    async (nodeId: number, opts?: { force?: boolean }): Promise<MeshcoreAnonBasicEntry | null> => {
      if (!connRef.current) return null;
      if (!meshcoreRadioContactsLoadedRef.current) return null;
      const node = getIdentityNode(meshcoreIdentityIdRef.current, nodeId);
      const hwModel = node?.hw_model;
      if (!meshcoreOwnerInfoSupported(hwModel)) return null;

      if (!opts?.force) {
        const cacheMatchesSession =
          meshcoreAnonBasicCacheGenRef.current === meshcoreSetupGenerationRef.current &&
          meshcoreAnonBasicCacheIdentityRef.current === meshcoreIdentityIdRef.current;
        if (!cacheMatchesSession) {
          meshcoreAnonBasicRef.current.clear();
          meshcoreAnonBasicInFlightRef.current.clear();
          // Establish session gen before in-flight reuse so concurrent non-forced calls share one request.
          meshcoreAnonBasicCacheGenRef.current = meshcoreSetupGenerationRef.current;
          meshcoreAnonBasicCacheIdentityRef.current = meshcoreIdentityIdRef.current;
        } else {
          const cached = meshcoreAnonBasicRef.current.get(nodeId);
          if (cached) return cached;
          const inFlight = meshcoreAnonBasicInFlightRef.current.get(nodeId);
          if (inFlight) return inFlight;
        }
      }

      // Prefer clock already obtained from ANON OWNER (saves rate-limit slots).
      // Clock-only: leave feature flags unknown until a BASIC reply arrives.
      if (!opts?.force) {
        const owner = meshcoreOwnerInfoRef.current.get(nodeId);
        if (owner?.clock != null && Number.isFinite(owner.clock)) {
          const reused: MeshcoreAnonBasicEntry = {
            status: 'ok',
            fetchedAt: owner.fetchedAt,
            clock: owner.clock,
          };
          setAnonBasicEntry(nodeId, reused);
          return reused;
        }
      }

      const identityAtRequest = meshcoreIdentityIdRef.current;
      const generationAtRequest = meshcoreSetupGenerationRef.current;
      const basicFlight: { promise?: Promise<MeshcoreAnonBasicEntry> } = {};
      basicFlight.promise = (async (): Promise<MeshcoreAnonBasicEntry> => {
        try {
          const conn = resolveMeshcoreConn();
          const pubKey = await ensureNodePubKey(nodeId);
          let entry: MeshcoreAnonBasicEntry;
          if (!conn || !pubKey) {
            entry = { status: 'error', fetchedAt: Date.now(), reason: 'unreachable' };
          } else {
            try {
              const hopsAway = resolveAdminHopsForNode(nodeId);
              const parsed = await runMeshcoreAnonBasicRequest(
                conn,
                pubKey,
                {
                  hopsAway,
                  radioContactPathLen: radioContactPathLenByNodeRef.current.get(nodeId) ?? null,
                },
                repeaterRemoteRpcRef.current,
              );
              entry = meshcoreAnonBasicFromParsed(parsed);
            } catch (e) {
              const message = e instanceof Error ? e.message : String(e);
              const reason = /timeout|timed out/i.test(message)
                ? 'timeout'
                : /flood/i.test(message)
                  ? 'unreachable'
                  : 'failed';
              console.debug('[useMeshcoreRuntime] anon basic failed ' + message);
              entry = { status: 'error', fetchedAt: Date.now(), reason };
            }
          }
          if (
            meshcoreIdentityIdRef.current === identityAtRequest &&
            meshcoreSetupGenerationRef.current === generationAtRequest
          ) {
            setAnonBasicEntry(nodeId, entry);
          }
          return entry;
        } finally {
          if (meshcoreAnonBasicInFlightRef.current.get(nodeId) === basicFlight.promise) {
            meshcoreAnonBasicInFlightRef.current.delete(nodeId);
          }
        }
      })();
      meshcoreAnonBasicInFlightRef.current.set(nodeId, basicFlight.promise);
      return basicFlight.promise;
    },
    [ensureNodePubKey, resolveAdminHopsForNode, resolveMeshcoreConn, setAnonBasicEntry],
  );

  const queryAnonRegions = useCallback(
    async (
      candidate: MeshcoreRegionDiscoveryCandidate,
      opts?: { isCurrent?: () => boolean },
    ): Promise<readonly string[]> => {
      if (opts?.isCurrent && !opts.isCurrent()) {
        throw new Error('session changed');
      }
      const conn = resolveMeshcoreConn();
      if (!conn) throw new Error('Not connected');
      if (candidate.publicKey.length !== 32) throw new Error('contact not found');
      const hopsAway = resolveAdminHopsForNode(candidate.nodeId);
      const parsed = await runMeshcoreAnonRegionsRequest(
        conn,
        candidate.publicKey,
        {
          hopsAway,
          radioContactPathLen: radioContactPathLenByNodeRef.current.get(candidate.nodeId) ?? null,
        },
        repeaterRemoteRpcRef.current,
      );
      if (opts?.isCurrent && !opts.isCurrent()) {
        throw new Error('session changed');
      }
      return parsed.names;
    },
    [resolveAdminHopsForNode, resolveMeshcoreConn],
  );

  const resolveRoomLoginHopsForNode = useCallback((nodeId: number): number => {
    return resolveMeshcoreRoomLoginHopsAway(
      getIdentityNode(meshcoreIdentityIdRef.current, nodeId),
      outPathMapRef.current.get(nodeId),
    );
  }, []);

  const resolveRoomLoginStoredPath = useCallback(
    async (
      nodeId: number,
      loginHopsAway: number,
      pubKey: Uint8Array,
      opts?: { schedulerFastPath?: boolean },
    ): Promise<Uint8Array | undefined> => {
      const fromMap = outPathMapRef.current.get(nodeId);
      if (fromMap && fromMap.length > 1) return fromMap;
      let pathFromHistory: Uint8Array | undefined;
      if (loginHopsAway > 0) {
        const best = await usePathHistoryStore.getState().ensureBestPathLoaded(nodeId);
        if (best?.pathBytes?.length && best.pathBytes.length > 1) {
          pathFromHistory = Uint8Array.from(best.pathBytes);
        }
      }
      const conn = connRef.current;
      if (!conn || loginHopsAway <= 0) {
        return fromMap && fromMap.length > 0 ? fromMap : pathFromHistory;
      }
      const schedulerFastPath = opts?.schedulerFastPath === true;
      const resolved = await withTimeout(
        resolveMeshcoreRoomLoginRouteBytes(conn, nodeId, {
          pubKey,
          outPathFromMap: fromMap,
          pathFromHistory,
          loginHopsAway,
          allowPrime: schedulerFastPath ? false : fromMap == null || fromMap.length <= 1,
          skipTrace: schedulerFastPath,
          traceTimeoutMs: schedulerFastPath ? 0 : MESHCORE_TRACE_TIMEOUT_MS,
          companionPathHashMode: isMeshcorePathHashMode(pathHashModeRef.current)
            ? pathHashModeRef.current
            : null,
          runSerialized: (fn) => repeaterRemoteRpcRef.current(fn),
        }),
        schedulerFastPath
          ? MESHCORE_ROOM_SYNC_ROUTE_RESOLVE_FAST_MS
          : MESHCORE_ROOM_LOGIN_ROUTE_RESOLVE_MAX_MS,
        'meshcoreRoomLoginRouteResolve',
      ).catch((e: unknown) => {
        console.debug(
          '[useMeshcoreRuntime] meshcoreRoomLoginRouteResolve ' + errLikeToLogString(e),
        );
        return undefined;
      });
      if (resolved && resolved.length > 0) {
        outPathMapRef.current.set(nodeId, resolved);
      }
      return resolved;
    },
    [],
  );

  const loginRoom = useCallback(
    async (
      nodeId: number,
      password: string,
      opts?: {
        adminPassword?: string;
        guestPassword?: string;
        rememberPassword?: boolean;
        forceRelogin?: boolean;
        abortIfStale?: () => boolean;
        /** Skip trace/prime during background auto-sync (short route-resolve budget). */
        schedulerFastPath?: boolean;
        /** Saved credential: refuse to send unless the current room key matches its binding. */
        savedCredential?: boolean;
        savedCredentialPublicKeyHex?: string;
      },
    ): Promise<void> => {
      let pubKey = pubKeyMapRef.current.get(nodeId);
      if (!pubKey) {
        throw new Error('Room not found (no encryption key)');
      }
      const pubKeyHex = Array.from(pubKey)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      if (meshcoreIsSyntheticPlaceholderPubKeyHex(pubKeyHex)) {
        throw new Error(
          'Room has no RF encryption key — wait for contact sync or reconnect radio.',
        );
      }
      pubKey = await reloadMeshcorePubKeyIfNodeIdMismatch(
        nodeId,
        pubKey,
        pubKeyMapRef.current,
        'useMeshcoreRuntime loginRoom',
      );
      const currentPubKeyHex = bytesToHex(pubKey).toLowerCase();
      if (opts?.savedCredential) {
        // Bound credentials must match the live key. Unbound (legacy) credentials fail closed —
        // store/SQLite keys are refreshable from RF contacts and are not immutable provenance.
        // Log in manually once with Remember to bind publicKeyHex.
        if (
          !opts.savedCredentialPublicKeyHex ||
          currentPubKeyHex !== opts.savedCredentialPublicKeyHex
        ) {
          throw new Error(
            serializeMeshcoreUserMessage({ key: 'meshcore.errors.roomLogin.keyMismatch' }),
          );
        }
      } else {
        // Manual logins have no credential binding; compare the live key with the contact key
        // already stored for this folded id so a colliding advert cannot be re-added/retried.
        const storedContactKeyHex = getIdentityNode(meshcoreIdentityIdRef.current, nodeId)
          ?.public_key_hex?.trim()
          .toLowerCase();
        if (
          storedContactKeyHex &&
          /^[0-9a-f]{64}$/.test(storedContactKeyHex) &&
          !meshcoreIsSyntheticPlaceholderPubKeyHex(storedContactKeyHex) &&
          storedContactKeyHex !== currentPubKeyHex
        ) {
          throw new Error(
            serializeMeshcoreUserMessage({ key: 'meshcore.errors.roomLogin.keyMismatch' }),
          );
        }
      }
      const conn = connRef.current;
      if (!conn) {
        throw new Error(MESHCORE_ERR_NOT_CONNECTED);
      }
      if (meshcoreIsRoomLoggedIn(nodeId) && !opts?.forceRelogin) {
        return;
      }
      const guestPassword = opts?.guestPassword ?? password;
      const adminPassword = opts?.adminPassword ?? '';
      const hopsAway = resolveRoomLoginHopsForNode(nodeId);
      const uiHops = getIdentityNode(meshcoreIdentityIdRef.current, nodeId)?.hops_away;
      const outPathLen = outPathMapRef.current.get(nodeId)?.length ?? 0;
      console.debug(
        `[useMeshcoreRuntime] loginRoom node=0x${nodeId.toString(16)} hopsAway=${hopsAway} uiHops=${String(uiHops ?? 'n/a')} outPathLen=${outPathLen}`,
      );
      // Outer abort covers path resolve + SendLogin so Cancel works before the login queue starts.
      const loginAbortSignal = meshcoreBeginRoomLoginOperation(nodeId);
      try {
        await withTimeout(
          (async (): Promise<void> => {
            meshcoreThrowIfRoomLoginAborted(loginAbortSignal);
            if (opts?.abortIfStale?.()) {
              throw new DOMException(MESHCORE_ROOM_LOGIN_ABORT_MESSAGE, 'AbortError');
            }
            const activeConn = connRef.current;
            if (!activeConn) {
              throw new Error(MESHCORE_ERR_NOT_CONNECTED);
            }
            const restoreRoomContactForLogin = async (
              restoreConn: MeshCoreConnection,
              reason: 'catch-up-reset' | 'send-login',
            ): Promise<void> => {
              const node = getIdentityNode(meshcoreIdentityIdRef.current, nodeId);
              if (!node) return;
              console.warn(
                `mcL1597 [useMeshcoreRuntime] loginRoom restoring radio contact node=0x${nodeId.toString(16)} reason=${reason}`,
              );
              try {
                await addMeshcoreNodeContactToRadio(restoreConn, pubKey, node);
                noteRadioContactReadded(
                  radioContactPathLenByNodeRef.current,
                  droppedOutPathByNodeRef.current,
                  outPathMapRef.current,
                  nodeId,
                );
              } catch (e: unknown) {
                maybeRequestMeshcoreAutoOffloadForError(e instanceof Error ? e.cause : e);
                throw e;
              }
            };
            // Route prime can take 10s+ — do not hold repeaterRemoteRpc (SendLogin) mutex during flood/path wait.
            const storedPath = await meshcoreAbortablePromise(
              resolveRoomLoginStoredPath(nodeId, hopsAway, pubKey, {
                schedulerFastPath: opts?.schedulerFastPath,
              }),
              loginAbortSignal,
            );
            meshcoreThrowIfRoomLoginAborted(loginAbortSignal);
            if (opts?.abortIfStale?.()) {
              throw new DOMException(MESHCORE_ROOM_LOGIN_ABORT_MESSAGE, 'AbortError');
            }
            if (hopsAway > 0 && (!storedPath || storedPath.length <= 1)) {
              throw new Error(MESHCORE_ROOM_LOGIN_NO_ROUTE_MESSAGE);
            }
            const pathSync = await meshcoreAbortablePromise(
              syncMeshcoreRoomContactPathBeforeLogin(
                activeConn,
                nodeId,
                pubKey,
                getIdentityNode(meshcoreIdentityIdRef.current, nodeId),
                storedPath,
                hopsAway,
                (fn) => repeaterRemoteRpcRef.current(fn),
                {
                  companionPathHashMode: isMeshcorePathHashMode(pathHashModeRef.current)
                    ? pathHashModeRef.current
                    : undefined,
                  radioContactPathLen: radioContactPathLenByNodeRef.current.get(nodeId) ?? null,
                  contactFlags: radioContactFlagsByNodeRef.current.get(nodeId),
                },
              ),
              loginAbortSignal,
            );
            meshcoreThrowIfRoomLoginAborted(loginAbortSignal);
            if (pathSync.tableFull) {
              requestMeshcoreAutoOffload('table_full_error');
            }
            if (hopsAway > 0 && !pathSync.synced) {
              throw new Error(
                serializeMeshcoreUserMessage(
                  pathSync.reason === 'no_path'
                    ? MESHCORE_ROOM_LOGIN_NO_ROUTE_MESSAGE
                    : pathSync.error
                      ? {
                          key: 'meshcore.errors.roomLogin.pathSyncFailedDetail',
                          params: { detail: ` (${pathSync.error})` },
                        }
                      : MESHCORE_ROOM_LOGIN_PATH_SYNC_FAILED_MESSAGE,
                ),
              );
            }
            console.debug(
              `[useMeshcoreRuntime] loginRoom pathSync node=0x${nodeId.toString(16)} ${JSON.stringify(pathSync)} storedPathLen=${storedPath?.length ?? 0}`,
            );
            // No local posts yet → zero companion sync_since so login requests ring-buffer catch-up.
            if (getMeshcoreRoomLastPostAt(nodeId) == null) {
              const syncSinceReset = await meshcoreAbortablePromise(
                resetMeshcoreRoomCompanionSyncSinceForCatchUp(
                  activeConn,
                  nodeId,
                  pubKey,
                  loginAbortSignal,
                ),
                loginAbortSignal,
              );
              if (syncSinceReset === 'failed') {
                // removeContact succeeded but the re-add failed: the contact may be gone now.
                // Restore it before SendLogin instead of knowingly sending to a missing contact.
                await meshcoreAbortablePromise(
                  repeaterRemoteRpcRef.current(() =>
                    restoreRoomContactForLogin(connRef.current ?? activeConn, 'catch-up-reset'),
                  ),
                  loginAbortSignal,
                );
              }
            }
            if (opts?.abortIfStale?.()) {
              throw new DOMException(MESHCORE_ROOM_LOGIN_ABORT_MESSAGE, 'AbortError');
            }
            await meshcoreAbortablePromise(
              repeaterRemoteRpcRef.current(async () => {
                meshcoreThrowIfRoomLoginAborted(loginAbortSignal);
                if (opts?.abortIfStale?.()) {
                  throw new DOMException(MESHCORE_ROOM_LOGIN_ABORT_MESSAGE, 'AbortError');
                }
                const rpcConn = connRef.current;
                if (!rpcConn) {
                  throw new Error(MESHCORE_ERR_NOT_CONNECTED);
                }
                await meshcoreRoomLogin(rpcConn, nodeId, pubKey, password, {
                  adminPassword,
                  guestPassword,
                  hopsAway,
                  companionTransport: meshcoreConnectTypeRef.current,
                  forceRelogin: opts?.forceRelogin,
                  signal: loginAbortSignal,
                  restoreRadioContact: async () => {
                    await restoreRoomContactForLogin(rpcConn, 'send-login');
                  },
                });
              }),
              loginAbortSignal,
            );
            if (opts?.rememberPassword) {
              const existingRoomCred = getMeshcoreRoomCredential(nodeId);
              const inheritedAdmin = meshcoreRoomCredentialMatchesPubKey(existingRoomCred, pubKey)
                ? existingRoomCred?.adminPassword
                : undefined;
              await setMeshcoreRoomCredential(
                nodeId,
                meshcoreRoomRememberedCredential(
                  guestPassword,
                  adminPassword,
                  inheritedAdmin,
                  bytesToHex(pubKey).toLowerCase(),
                ),
              );
              const syncCfg = getMeshcoreRoomSyncConfig(nodeId);
              await setMeshcoreRoomSyncConfig(nodeId, {
                enabled: syncCfg.enabled,
                intervalMinutes: syncCfg.intervalMinutes,
                autoLoginOnConnect: true,
              });
            }
            clearMeshcoreRoomAutoLoginFailure(nodeId);
            // Room servers begin pushing ring-buffer posts ~2s after LoginSuccess; drain may have
            // been busy/timed out during SendLogin — kick silent drains to ingest history.
            for (const delayMs of [2_500, 8_000, 20_000]) {
              window.setTimeout(() => {
                scheduleMeshcoreWaitingMessagesDrain(
                  async () => {
                    try {
                      await processWaitingMessagesRef.current?.({ showSyncBanner: false });
                    } catch (e: unknown) {
                      console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);

                      logMeshcoreWaitingMessagesDrainError(
                        'post-login room history drain failed',
                        e,
                        false,
                      );
                    }
                  },
                  { isMounted: () => meshcoreHookMountedRef.current },
                );
              }, delayMs);
            }
          })(),
          MESHCORE_ROOM_LOGIN_TOTAL_TIMEOUT_MS,
          'loginRoom',
        );
      } catch (e: unknown) {
        if (!meshcoreIsRoomLoginAbortError(e)) {
          meshcoreCancelRoomLogin(nodeId);
        }
        throw e;
      } finally {
        meshcoreEndRoomLoginOperation(nodeId, loginAbortSignal);
      }
    },
    [resolveRoomLoginHopsForNode, resolveRoomLoginStoredPath],
  );

  const cancelRoomLogin = useCallback((nodeId: number): void => {
    meshcoreCancelRoomLogin(nodeId);
  }, []);

  const leaveRoom = useCallback(async (nodeId: number): Promise<void> => {
    let pubKey = pubKeyMapRef.current.get(nodeId);
    if (!pubKey) {
      throw new Error('Room not found (no encryption key)');
    }
    const pubKeyHex = Array.from(pubKey)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    if (meshcoreIsSyntheticPlaceholderPubKeyHex(pubKeyHex)) {
      throw new Error('Room has no RF encryption key — wait for contact sync or reconnect radio.');
    }
    pubKey = await reloadMeshcorePubKeyIfNodeIdMismatch(
      nodeId,
      pubKey,
      pubKeyMapRef.current,
      'useMeshcoreRuntime leaveRoom',
    );
    const conn = connRef.current;
    if (!conn) {
      throw new Error(MESHCORE_ERR_NOT_CONNECTED);
    }
    try {
      await repeaterRemoteRpcRef.current(async () => {
        const activeConn = connRef.current;
        if (!activeConn) {
          throw new Error(MESHCORE_ERR_NOT_CONNECTED);
        }
        await meshcoreRoomLogout(activeConn, nodeId, pubKey, {
          companionTransport: meshcoreConnectTypeRef.current,
        });
      });
    } catch (e: unknown) {
      console.warn('mcL1286 [useMeshcoreRuntime] leaveRoom failed ' + errLikeToLogString(e));
      throw new Error(serializeMeshcoreUserMessage(meshcoreRoomLogoutFailureMessage(e)));
    }
  }, []);

  const loginRoomWithSaved = useCallback(
    async (nodeId: number, loginOpts?: { abortIfStale?: () => boolean }): Promise<void> => {
      const cred = getMeshcoreRoomCredential(nodeId);
      if (!cred || !meshcoreRoomHasSavedGuestCredential(nodeId)) {
        throw new Error('No saved room guest credential');
      }
      const password = meshcoreRoomEffectiveGuestPassword(cred.guestPassword ?? '');
      await loginRoom(nodeId, password, {
        guestPassword: password,
        adminPassword: cred.adminPassword ?? '',
        abortIfStale: loginOpts?.abortIfStale,
        savedCredential: true,
        savedCredentialPublicKeyHex: cred.publicKeyHex,
      });
    },
    [loginRoom],
  );

  const loginAllSavedRooms = useCallback(
    async (roomNodeIds?: number[]): Promise<void> => {
      if (!connRef.current) {
        throw new Error(MESHCORE_ERR_NOT_CONNECTED);
      }
      const savedIds = new Set(listMeshcoreRoomCredentialNodeIds());
      const fromUi =
        roomNodeIds?.filter((id) => Number.isFinite(id) && id >= 0 && savedIds.has(id)) ?? [];
      const candidateIds =
        fromUi.length > 0
          ? fromUi
          : [...savedIds].filter(
              (id) => getIdentityNode(meshcoreIdentityIdRef.current, id)?.hw_model === 'Room',
            );
      const nodeIds = candidateIds.filter((id) => !meshcoreIsRoomLoggedIn(id));
      for (const nodeId of nodeIds) {
        const cred = getMeshcoreRoomCredential(nodeId);
        if (!cred || !meshcoreRoomHasSavedGuestCredential(nodeId)) continue;
        const guestPassword = meshcoreRoomEffectiveGuestPassword(cred.guestPassword ?? '');
        try {
          await loginRoom(nodeId, guestPassword, {
            guestPassword,
            adminPassword: cred.adminPassword ?? '',
            savedCredential: true,
            savedCredentialPublicKeyHex: cred.publicKeyHex,
          });
          clearMeshcoreRoomAutoLoginFailure(nodeId);
        } catch (e: unknown) {
          if (!meshcoreIsRoomLoginAbortError(e)) {
            await applyMeshcoreRoomLoginFailure(nodeId, e, 'useMeshcoreRuntime loginAllSavedRooms');
          }
          console.warn(
            'mcL1287 [useMeshcoreRuntime] loginAllSavedRooms failed ' +
              `node=0x${nodeId.toString(16)} ` +
              errLikeToLogString(e),
          );
        }
      }
    },
    [loginRoom],
  );

  const runRoomSyncSchedulerTickBody = useCallback(async (): Promise<void> => {
    if (meshcoreCompanionRepeaterRfBusy()) {
      console.debug('[useMeshcoreRuntime] room sync deferred (repeater RF busy)');
      return;
    }
    const now = Date.now();
    if (now - lastMeshcoreRoomSyncTxAtRef.current < MESHCORE_ROOM_SYNC_MIN_MESH_TX_SPACING_MS) {
      return;
    }

    const resolveRoomSyncTarget = (): RoomSyncSchedulerNode | undefined => {
      const roomNodes: RoomSyncSchedulerNode[] = listMeshcoreRoomSyncEnabledNodeIds()
        .filter((id) => getIdentityNode(meshcoreIdentityIdRef.current, id)?.hw_model === 'Room')
        .filter((id) =>
          isMeshcoreRoomSyncSelectable({
            hasSavedGuestCredential: meshcoreRoomHasSavedGuestCredential(id),
            hasActiveSession: meshcoreIsRoomLoggedIn(id),
          }),
        )
        .map((id) => {
          const cfg = getMeshcoreRoomSyncConfig(id);
          return {
            nodeId: id,
            roomSyncEnabled: cfg.enabled,
            roomSyncIntervalMinutes: cfg.intervalMinutes,
            lastRoomSyncAt: cfg.lastSyncAt,
          };
        });
      return pickMostOverdueRoom(roomNodes, now);
    };

    const target = resolveRoomSyncTarget();
    if (!target) return;

    const markSynced = async (): Promise<void> => {
      lastMeshcoreRoomSyncTxAtRef.current = Date.now();
      await touchMeshcoreRoomLastSyncAt(target.nodeId, Date.now());
      roomSyncSchedulerWarnedNodesRef.current.delete(target.nodeId);
    };

    if (meshcoreIsRoomLoggedIn(target.nodeId)) {
      await markSynced();
      return;
    }

    const cred = getMeshcoreRoomCredential(target.nodeId);
    if (!cred || !meshcoreRoomHasSavedGuestCredential(target.nodeId)) return;

    const pubKey = pubKeyMapRef.current.get(target.nodeId);
    if (!pubKey) return;

    if (meshcoreIsRoomLoginQueued(target.nodeId)) {
      return;
    }

    const handleRoomSyncLoginError = async (e: unknown): Promise<void> => {
      if (meshcoreRoomLoginErrorIsNoRoute(e)) {
        await touchMeshcoreRoomLastSyncAt(target.nodeId, Date.now());
        return;
      }
      if (meshcoreRoomLoginErrorIsAuthFailure(e)) {
        await applyMeshcoreRoomLoginFailure(
          target.nodeId,
          e,
          'useMeshcoreRuntime room sync scheduler',
        );
      }
      const logLine =
        '[useMeshcoreRuntime] room sync scheduler login failed ' + errLikeToLogString(e);
      if (roomSyncSchedulerWarnedNodesRef.current.has(target.nodeId)) {
        console.debug(logLine);
        return;
      }
      roomSyncSchedulerWarnedNodesRef.current.add(target.nodeId);
      console.warn(`mcL1288 ${logLine}`);
    };

    try {
      const password = meshcoreRoomEffectiveGuestPassword(cred.guestPassword ?? '');
      if (!connRef.current) return;
      await loginRoom(target.nodeId, password, {
        guestPassword: password,
        adminPassword: cred.adminPassword ?? '',
        schedulerFastPath: true,
        savedCredential: true,
        savedCredentialPublicKeyHex: cred.publicKeyHex,
      });
      await markSynced();
    } catch (e: unknown) {
      // catch-no-log-ok routed to handleRoomSyncLoginError (warn/debug there).
      await handleRoomSyncLoginError(e);
    }
  }, [loginRoom]);

  const runRoomSyncSchedulerTick = useCallback(async (): Promise<void> => {
    if (!connRef.current || (state.status !== 'configured' && state.status !== 'connected')) {
      return;
    }
    // Room-sync login RPCs must not contend with the post-connect channel dump.
    if (!initChannelsReadyRef.current) {
      return;
    }
    if (roomSyncSchedulerInFlightRef.current) {
      return;
    }
    roomSyncSchedulerInFlightRef.current = true;
    try {
      await runRoomSyncSchedulerTickBody();
    } finally {
      roomSyncSchedulerInFlightRef.current = false;
    }
  }, [state.status, runRoomSyncSchedulerTickBody]);

  const runRoomAutoLoginOnConnect = useCallback(async (): Promise<void> => {
    await runMeshcoreRoomAutoLoginSingleFlight(async () => {
      const gen = meshcoreRoomAutoLoginGeneration();
      if (!connRef.current) return;
      if (meshcoreCompanionRepeaterRfBusy()) {
        console.debug('[useMeshcoreRuntime] room auto-login deferred (repeater RF busy)');
        roomAutoLoginRetryTimerRef.current ??= setTimeout(() => {
          roomAutoLoginRetryTimerRef.current = null;
          triggerRoomAutoLoginRef.current();
        }, MESHCORE_ROOM_SYNC_TICK_MS);
        return;
      }
      const configuredIds = listMeshcoreRoomAutoLoginOnConnectNodeIds();
      const targets = selectMeshcoreRoomAutoLoginTargets(configuredIds, (nodeId) => ({
        isRoom: getIdentityNode(meshcoreIdentityIdRef.current, nodeId)?.hw_model === 'Room',
        hasCredential: meshcoreRoomHasSavedGuestCredential(nodeId),
        hasPubKey: Boolean(pubKeyMapRef.current.get(nodeId)),
        loggedIn: meshcoreIsRoomLoggedIn(nodeId),
        queued: meshcoreIsRoomLoginQueued(nodeId),
        autoLoginFailed: shouldSkipMeshcoreRoomAutoLogin(nodeId),
      }));
      await Promise.allSettled(
        targets.map(async (nodeId) => {
          if (!isMeshcoreRoomAutoLoginGenerationCurrent(gen)) return;
          try {
            await loginRoomWithSaved(nodeId, {
              abortIfStale: () => !isMeshcoreRoomAutoLoginGenerationCurrent(gen),
            });
            lastMeshcoreRoomSyncTxAtRef.current = Date.now();
          } catch (e: unknown) {
            if (meshcoreIsRoomLoginAbortError(e)) return;
            await applyMeshcoreRoomLoginFailure(
              nodeId,
              e,
              'useMeshcoreRuntime room auto-login on connect',
            );
            console.warn(
              'mcL1289 [useMeshcoreRuntime] room auto-login on connect failed ' +
                errLikeToLogString(e),
            );
          }
        }),
      );
    });
  }, [loginRoomWithSaved]);

  const runRoomReconnectSync = useCallback(async (): Promise<void> => {
    if (!connRef.current) return;
    if (meshcoreCompanionRepeaterRfBusy()) {
      console.debug('[useMeshcoreRuntime] room reconnect sync deferred (repeater RF busy)');
      return;
    }
    const now = Date.now();
    const roomNodes: RoomSyncSchedulerNode[] = listMeshcoreRoomSyncEnabledNodeIds()
      .filter((id) => getIdentityNode(meshcoreIdentityIdRef.current, id)?.hw_model === 'Room')
      .filter((id) =>
        isMeshcoreRoomSyncSelectable({
          hasSavedGuestCredential: meshcoreRoomHasSavedGuestCredential(id),
          hasActiveSession: meshcoreIsRoomLoggedIn(id),
        }),
      )
      .map((id) => {
        const cfg = getMeshcoreRoomSyncConfig(id);
        return {
          nodeId: id,
          roomSyncEnabled: cfg.enabled,
          roomSyncIntervalMinutes: cfg.intervalMinutes,
          lastRoomSyncAt: cfg.lastSyncAt,
        };
      });
    const target = pickMostOverdueRoom(roomNodes, now);
    if (!target) return;
    if (meshcoreIsRoomLoggedIn(target.nodeId)) {
      lastMeshcoreRoomSyncTxAtRef.current = Date.now();
      await touchMeshcoreRoomLastSyncAt(target.nodeId, Date.now());
      return;
    }
    const cred = getMeshcoreRoomCredential(target.nodeId);
    if (!cred || !meshcoreRoomHasSavedGuestCredential(target.nodeId)) return;
    const pubKey = pubKeyMapRef.current.get(target.nodeId);
    if (!pubKey) return;
    if (meshcoreIsRoomLoginQueued(target.nodeId)) {
      return;
    }
    try {
      const password = meshcoreRoomEffectiveGuestPassword(cred.guestPassword ?? '');
      if (!connRef.current) return;
      await loginRoom(target.nodeId, password, {
        guestPassword: password,
        adminPassword: cred.adminPassword ?? '',
        savedCredential: true,
        savedCredentialPublicKeyHex: cred.publicKeyHex,
      });
      lastMeshcoreRoomSyncTxAtRef.current = Date.now();
      await touchMeshcoreRoomLastSyncAt(target.nodeId, Date.now());
    } catch (e: unknown) {
      console.debug('[useMeshcoreRuntime] room reconnect sync failed ' + errLikeToLogString(e));
    }
  }, [loginRoom]);

  meshcoreRoomReconnectSyncRef.current = () => {
    triggerRoomAutoLoginRef.current();
    void runRoomReconnectSync();
  };

  triggerRoomAutoLoginRef.current = () => {
    void runRoomAutoLoginOnConnect().catch((e: unknown) => {
      console.warn(
        'mcL1290 [useMeshcoreRuntime] room auto-login on connect ' + errLikeToLogString(e),
      );
    });
  };

  const [roomAutoLoginIds, setRoomAutoLoginIds] = useState(() =>
    listMeshcoreRoomAutoLoginOnConnectNodeIds().sort((a, b) => a - b),
  );

  useEffect(() => {
    const syncRoomAutoLoginIds = () => {
      const next = listMeshcoreRoomAutoLoginOnConnectNodeIds().sort((a, b) => a - b);
      setRoomAutoLoginIds((prev) => {
        if (prev.length === next.length && prev.every((id, i) => id === next[i])) return prev;
        return next;
      });
    };
    window.addEventListener('mesh-client:appSettings', syncRoomAutoLoginIds);
    return () => {
      window.removeEventListener('mesh-client:appSettings', syncRoomAutoLoginIds);
    };
  }, []);

  const roomAutoLoginReadyKey = useMemo(
    () =>
      meshcoreRoomAutoLoginReadyKey(
        roomAutoLoginIds,
        (id) => latest_nodesRef.current.get(id)?.hw_model === 'Room',
        (id) =>
          Boolean(pubKeyMapRef.current.get(id) ?? latest_nodesRef.current.get(id)?.public_key_hex),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current runtime snapshots; original deps still drive recompute timing.
    [nodes, roomAutoLoginIds],
  );

  useEffect(() => {
    if (state.status !== 'configured') return;
    const timer = setTimeout(() => {
      if (!initChannelsReadyRef.current) return;
      triggerRoomAutoLoginRef.current();
    }, MESHCORE_ROOM_AUTO_LOGIN_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [state.status, roomAutoLoginReadyKey]);

  useEffect(() => {
    const operational = state.status === 'configured' || state.status === 'connected';
    if (!operational) {
      if (roomSyncSchedulerRef.current) {
        clearInterval(roomSyncSchedulerRef.current);
        roomSyncSchedulerRef.current = null;
      }
      roomSyncSchedulerWarnedNodesRef.current.clear();
      return;
    }
    if (roomSyncSchedulerRef.current) return;
    roomSyncSchedulerRef.current = setInterval(() => {
      void runRoomSyncSchedulerTick();
    }, MESHCORE_ROOM_SYNC_TICK_MS);
    return () => {
      if (roomSyncSchedulerRef.current) {
        clearInterval(roomSyncSchedulerRef.current);
        roomSyncSchedulerRef.current = null;
      }
    };
  }, [state.status, runRoomSyncSchedulerTick]);

  const sendRoomPost = useCallback(
    async (nodeId: number, text: string): Promise<void> => {
      const pubKey = pubKeyMapRef.current.get(nodeId);
      const conn = connRef.current;
      if (!pubKey) {
        throw new Error('Room not found (no encryption key)');
      }
      if (!conn) {
        throw new Error(MESHCORE_ERR_NOT_CONNECTED);
      }
      cancelMeshcoreRadioRemoves(nodeId);
      if (meshcoreIsRoomLoginQueued(nodeId)) {
        meshcoreCancelRoomLogin(nodeId);
      }
      if (!meshcoreRoomCanPost(nodeId)) {
        const ensured = await meshcoreRoomTryEnsureCanPost(conn, nodeId, pubKey, {
          hopsAway: resolveRoomLoginHopsForNode(nodeId),
          companionTransport: meshcoreConnectTypeRef.current,
        });
        if (!ensured || !meshcoreRoomCanPost(nodeId)) {
          throw new Error('Room session expired — log in again to post');
        }
      }
      const sentAt = Date.now();
      // v1.19 firmware drops text payloads with invalid UTF-8 or C0 controls; keep the row,
      // dedupe key and DB status lookup on the same sanitized body that goes on air.
      const sanitizedText = sanitizeMeshcoreOutgoingText(text);
      const tempMsg: ChatMessage = {
        sender_id: myNodeNumRef.current,
        sender_name: selfInfo?.name ?? 'Me',
        payload: sanitizedText,
        meshcoreWireText: sanitizedText,
        meshcoreDedupeKey: sanitizedText,
        channel: MESHCORE_ROOM_MESSAGE_CHANNEL,
        timestamp: sentAt,
        status: 'sending',
        roomServerId: nodeId,
        to: nodeId,
      };
      const storeId = meshcoreIdentityIdRef.current;
      const canonicalId = addMessage(tempMsg).canonicalId;
      const logRoomPostAttempt = (mode: string, hopsAway: number): void => {
        console.debug(
          `[useMeshcoreRuntime] sendRoomPost mode=${mode} txtType=${MESHCORE_TXT_TYPE_PLAIN} bodyLen=${new TextEncoder().encode(sanitizedText).length} room=0x${nodeId.toString(16)} hops=${hopsAway} transport=${meshcoreConnectTypeRef.current ?? 'unknown'}`,
        );
      };
      try {
        const hopsAway = resolveRoomLoginHopsForNode(nodeId);
        logRoomPostAttempt('post', hopsAway);
        const session = meshcoreGetRoomSession(nodeId);
        const postOpts = {
          hopsAway,
          companionTransport: meshcoreConnectTypeRef.current,
        };
        const postTimeoutMs = computeRoomPostTotalTimeoutMs(
          hopsAway,
          meshcoreConnectTypeRef.current,
        );
        const runPostRpc = <T>(fn: () => Promise<T>): Promise<T> =>
          withTimeout(repeaterRemoteRpcRef.current(fn), postTimeoutMs, 'sendRoomPost');
        const sendOnce = async (): Promise<{ expectedAckCrc?: number; estTimeout?: number }> => {
          const activeConn = connRef.current;
          if (!activeConn) {
            throw new Error(MESHCORE_ERR_NOT_CONNECTED);
          }
          return sendMeshcoreRoomPostWithSentWait(activeConn, pubKey, sanitizedText, postOpts);
        };
        const runWithAdminRetry = async (): Promise<{
          expectedAckCrc?: number;
          estTimeout?: number;
        }> => {
          try {
            return await runPostRpc(sendOnce);
          } catch (firstErr: unknown) {
            const postErr = meshcoreRoomPostSendErrorMessage(firstErr);
            const adminPassword = session?.adminPassword?.trim() ?? '';
            if (
              adminPassword.length === 0 ||
              meshcoreUserMessageKey(postErr) !== 'meshcore.errors.roomPost.badState' ||
              !connRef.current
            ) {
              throw firstErr;
            }
            logRoomPostAttempt('admin-retry', hopsAway);
            await runPostRpc(async () => {
              const activeConn = connRef.current;
              if (!activeConn) return;
              await meshcoreRoomLogin(activeConn, nodeId, pubKey, adminPassword, {
                guestPassword: meshcoreRoomEffectiveGuestPassword(session?.guestPassword ?? ''),
                adminPassword,
                hopsAway,
                companionTransport: meshcoreConnectTypeRef.current,
                forceRelogin: true,
              });
            });
            return runPostRpc(sendOnce);
          }
        };
        const result = await runWithAdminRetry();
        void fetchAndUpdateLocalStats().catch((e: unknown) => {
          console.warn(
            'mcL1291 [useMeshcoreRuntime] fetchAndUpdateLocalStats (room post) error ' +
              errLikeToLogString(e),
          );
        });
        const acked: ChatMessage = {
          ...tempMsg,
          status: 'acked',
          packetId: result?.expectedAckCrc,
        };
        if (storeId) {
          upsertMeshcoreMessageWithDedup(storeId, acked);
          if (canonicalId) {
            updateMessageStatus(storeId, canonicalId, 'acked');
          }
        }
        setMessages((prev) =>
          prev.map((m) =>
            m === tempMsg || (m.timestamp === sentAt && m.status === 'sending') ? acked : m,
          ),
        );
        // The post's row and its status fix-up share one bucket.
        const postDbIdentityId = meshcoreDbIdentityId(meshcoreIdentityIdRef.current);
        void window.electronAPI.db
          .saveMeshcoreMessage(messageToDbRow(acked, myNodeNumRef.current, postDbIdentityId))
          .catch((e: unknown) => {
            console.warn(
              'mcL1292 [useMeshcoreRuntime] saveMeshcoreMessage (room post) error ' +
                errLikeToLogString(e),
            );
          });
        if (acked.packetId == null) {
          void window.electronAPI.db
            .updateMeshcoreMessageStatusByKey(
              postDbIdentityId,
              myNodeNumRef.current,
              sentAt,
              MESHCORE_ROOM_MESSAGE_CHANNEL,
              sanitizedText,
              'acked',
            )
            .catch((e: unknown) => {
              console.warn(
                'mcL1293 [useMeshcoreRuntime] updateMeshcoreMessageStatusByKey (room post) error ' +
                  errLikeToLogString(e),
              );
            });
        }
        void setMeshcoreRoomLastPostAt(nodeId, sentAt).catch((e: unknown) => {
          console.warn(
            'mcL1294 [useMeshcoreRuntime] setMeshcoreRoomLastPostAt failed ' +
              errLikeToLogString(e),
          );
        });
      } catch (e: unknown) {
        const errMsg = meshcoreRoomPostSendErrorStored(e);
        const failed: ChatMessage = { ...tempMsg, status: 'failed', error: errMsg };
        if (storeId) {
          upsertMeshcoreMessageWithDedup(storeId, failed);
          if (canonicalId) {
            updateMessageStatus(storeId, canonicalId, 'failed', errMsg);
          }
        }
        setMessages((prev) =>
          prev.map((m) =>
            m === tempMsg || (m.timestamp === sentAt && m.status === 'sending') ? failed : m,
          ),
        );
        throw new Error(errMsg);
      }
    },
    [addMessage, fetchAndUpdateLocalStats, resolveRoomLoginHopsForNode, selfInfo?.name],
  );

  const sendRoomAdminCliCommand = useCallback(
    async (nodeId: number, command: string, opts?: MeshcoreRepeaterCliOptions): Promise<string> => {
      // Rooms Members "get acl" and App wiring call this; Room ACL cancel + send live in
      // sendRepeaterCliCommand so callers need not branch on hw_model.
      return sendRepeaterCliCommand(nodeId, command, opts);
    },
    [sendRepeaterCliCommand],
  );

  const applyMeshcoreTelemetryPrivacyPolicy = useCallback(
    async (modes: {
      telemetryModeBase: number;
      telemetryModeLoc: number;
      telemetryModeEnv: number;
    }) => {
      const conn = connRef.current;
      const s = selfInfoRef.current;
      if (!conn || !s) return;
      const manualByte = s.manualAddContacts ? 1 : 0;
      const frame = buildMeshcoreSetOtherParamsFrame(
        manualByte,
        packMeshcoreTelemetryModesByte(
          modes.telemetryModeBase,
          modes.telemetryModeLoc,
          modes.telemetryModeEnv,
        ),
        s.advertLocPolicy ?? 0,
        s.multiAcks ?? 0,
      );
      await awaitMeshcoreCompanionConfigAck(
        conn,
        frame,
        'MeshCore rejected telemetry privacy settings',
      );
      setSelfInfo((prev) =>
        prev
          ? {
              ...prev,
              telemetryModeBase: modes.telemetryModeBase,
              telemetryModeLoc: modes.telemetryModeLoc,
              telemetryModeEnv: modes.telemetryModeEnv,
            }
          : prev,
      );
    },
    [],
  );

  const applyMeshcoreContactAutoAdd = useCallback(
    async (params: {
      autoAddAll: boolean;
      overwriteOldest: boolean;
      chat: boolean;
      repeater: boolean;
      roomServer: boolean;
      sensor: boolean;
      maxHopsWire: number;
    }) => {
      const conn = connRef.current;
      if (!conn) throw new Error('Not connected');
      if (params.autoAddAll) {
        await conn.setAutoAddContacts();
        setManualAddContacts(false);
      } else {
        await conn.setManualAddContacts();
        setManualAddContacts(true);
      }
      try {
        localStorage.setItem(MANUAL_CONTACTS_KEY, String(!params.autoAddAll));
      } catch (e: unknown) {
        console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);
      }
      setSelfInfo((prev) => (prev ? { ...prev, manualAddContacts: !params.autoAddAll } : prev));

      const configByte = mergeAutoaddConfigByte({
        overwriteOldest: params.overwriteOldest,
        chat: params.chat,
        repeater: params.repeater,
        roomServer: params.roomServer,
        sensor: params.sensor,
      });
      const hops = Math.max(0, Math.min(params.maxHopsWire, 64));
      const frame = buildSetAutoaddConfigFrame(configByte, hops);
      await awaitMeshcoreCompanionConfigAck(
        conn,
        frame,
        'MeshCore rejected contact auto-add settings',
      );
      setMeshcoreAutoadd({ autoaddConfig: configByte, autoaddMaxHops: hops });
    },
    [],
  );

  const toggleManualAddContacts = useCallback(async (manual: boolean) => {
    if (!connRef.current) return;
    try {
      if (manual) {
        await connRef.current.setManualAddContacts();
      } else {
        await connRef.current.setAutoAddContacts();
      }
      setManualAddContacts(manual);
      setSelfInfo((prev) => (prev ? { ...prev, manualAddContacts: manual } : prev));
      try {
        localStorage.setItem(MANUAL_CONTACTS_KEY, String(manual));
      } catch (e: unknown) {
        console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);
      }
    } catch (e) {
      console.warn(
        'mcL1295 [useMeshcoreRuntime] toggleManualAddContacts error ' + errLikeToLogString(e),
      );
    }
  }, []);

  const setMeshcoreChannel = useCallback(
    async (idx: number, name: string, secret: Uint8Array) => {
      // Validate parameters before OpenHop reopen (avoid pointless TCP churn).
      if (!Number.isInteger(idx) || idx < 0 || idx > 39) {
        console.warn('mcL1296 [useMeshcoreRuntime] setMeshcoreChannel: invalid channel index', idx);
        throw new Error(`Invalid channel index: ${idx}. Must be 0-39.`);
      }

      if (typeof name !== 'string' || name.length === 0) {
        console.warn('mcL1297 [useMeshcoreRuntime] setMeshcoreChannel: invalid name', name);
        throw new Error('Channel name must be a non-empty string');
      }

      if (name.length > MESHCORE_CHANNEL_NAME_MAX_LEN) {
        console.warn('mcL1298 [useMeshcoreRuntime] setMeshcoreChannel: name too long', name.length);
        throw new Error(`Channel name must be at most ${MESHCORE_CHANNEL_NAME_MAX_LEN} characters`);
      }

      if (!(secret instanceof Uint8Array) || secret.length === 0) {
        console.warn(
          `mcL1299 [useMeshcoreRuntime] setMeshcoreChannel: invalid secret length=${
            secret instanceof Uint8Array ? secret.length : 'n/a'
          }`,
        );
        throw new Error('Channel secret must be a non-empty Uint8Array');
      }

      try {
        const historyId = getActiveMeshProfileHistoryIdentityId('meshcore');
        const ownerNodeId = myNodeNumRef.current;
        await runMeshcoreUserTxWithLiveTcp(async () => {
          const liveConn = connRef.current;
          if (!liveConn) {
            console.warn('mcL1300 [useMeshcoreRuntime] setMeshcoreChannel: no connection');
            throw new Error('Not connected to radio');
          }
          const work = runRadioChatOperation(liveConn, () =>
            withTimeout(liveConn.setChannel(idx, name, secret), 10_000, 'setChannel'),
          );
          if (
            isMeshcoreTcpOpenHopDeadAccepted() ||
            meshcoreOpenHopUserTxReopenInFlightRef.current
          ) {
            trackMeshcoreTcpUserTxSend(work);
          }
          await work;
        });
        setChannels((prev) => {
          const next = prev.filter((c) => c.index !== idx);
          return [...next, { index: idx, name, secret }].sort((a, b) => a.index - b.index);
        });
        // A single-slot write does not finish an incomplete SDK dump. Leave
        // completeness unchanged so a partial table cannot replace the saved layout.
        setChannelDumpReady(true);
        if (ownerNodeId > 0) {
          setChannelListNodeId(ownerNodeId);
          channelListNodeIdRef.current = ownerNodeId;
        }
        if (!channelDumpCompleteRef.current) {
          const configured = meshcoreConfiguredChatChannels([{ index: idx, name, secret }])[0];
          const key = buildMeshcoreChannelKeyByIndex([{ index: idx, name, secret }])[idx] ?? null;
          if (
            applyConfirmedMeshcoreChannelSlotToLastLayout({
              identityId: historyId,
              radioNodeId: ownerNodeId,
              index: idx,
              channel: configured ? { name: configured.name, key } : null,
            })
          ) {
            applyRestoredMeshcoreChannelLayout(historyId);
          }
        }
      } catch (e) {
        const error = normalizeMeshCoreError(e, 'Failed to save channel to device');
        console.warn(
          `mcL1301 [useMeshcoreRuntime] setMeshcoreChannel error ${formatStructuredLogDetail({
            errorMessage: error.message,
            errorType: typeof e,
            idx,
            name,
            secretLength: secret?.length,
          })}`,
        );
        throw error;
      }
    },
    [applyRestoredMeshcoreChannelLayout, runMeshcoreUserTxWithLiveTcp],
  );

  const deleteMeshcoreChannel = useCallback(
    async (idx: number) => {
      try {
        const historyId = getActiveMeshProfileHistoryIdentityId('meshcore');
        const ownerNodeId = myNodeNumRef.current;
        await runMeshcoreUserTxWithLiveTcp(async () => {
          const liveConn = connRef.current;
          if (!liveConn) {
            throw new Error('Not connected to radio');
          }
          const work = runRadioChatOperation(liveConn, () => liveConn.deleteChannel(idx));
          if (
            isMeshcoreTcpOpenHopDeadAccepted() ||
            meshcoreOpenHopUserTxReopenInFlightRef.current
          ) {
            trackMeshcoreTcpUserTxSend(work);
          }
          await work;
        });
        setChannels((prev) => prev.filter((c) => c.index !== idx));
        // Same as setMeshcoreChannel: deleting one slot does not complete a partial dump.
        setChannelDumpReady(true);
        if (ownerNodeId > 0) {
          setChannelListNodeId(ownerNodeId);
          channelListNodeIdRef.current = ownerNodeId;
        }
        if (!channelDumpCompleteRef.current) {
          if (
            applyConfirmedMeshcoreChannelSlotToLastLayout({
              identityId: historyId,
              radioNodeId: ownerNodeId,
              index: idx,
              channel: null,
            })
          ) {
            applyRestoredMeshcoreChannelLayout(historyId);
          }
        }
      } catch (e) {
        console.warn(
          'mcL1302 [useMeshcoreRuntime] deleteMeshcoreChannel error ' + errLikeToLogString(e),
        );
        // Callers say so on screen; a swallowed failure looked like a removed channel.
        throw e;
      }
    },
    [applyRestoredMeshcoreChannelLayout, runMeshcoreUserTxWithLiveTcp],
  );

  const meshcoreBackupImportPinRef = useRef<{
    conn: MeshCoreConnection | null;
    identityId: string | null;
    nodeId: number;
    profileId: MeshProfileId | null;
  } | null>(null);

  const meshcoreDeviceBackupBridge = useMemo(
    () =>
      createMeshcoreDeviceBackupBridge({
        channels: latest_channelsRef.current,
        contacts: latest_meshcoreContactsForTelemetryRef.current,
        selfName: selfInfo?.name,
        selfPublicKey: selfInfo?.publicKey instanceof Uint8Array ? selfInfo.publicKey : undefined,
        getNodeId: () => myNodeNumRef.current || null,
        setChannel: setMeshcoreChannel,
        deleteChannel: deleteMeshcoreChannel,
        getContactsFromRadio: async () => {
          const liveConn = connRef.current;
          if (!liveConn) throw new Error('Not connected to radio');
          return runRadioChatOperation(liveConn, () => liveConn.getContacts());
        },
        getChannelsFromRadio: async () => {
          const liveConn = connRef.current;
          if (!liveConn) throw new Error('Not connected to radio');
          const raw = await runRadioChatOperation(liveConn, () =>
            readRadioChannels(liveConn, () => undefined),
          );
          return raw.map((c) => ({ index: c.channelIdx, name: c.name, secret: c.secret }));
        },
        willWriteContact: (contact) => {
          cancelMeshcoreRadioRemoves(
            pubkeyToNodeId(contact.publicKey),
            meshcoreBackupImportPinRef.current?.profileId,
          );
        },
        addOrUpdateContact: async (contact) => {
          const pin = meshcoreBackupImportPinRef.current;
          if (
            pin &&
            (connRef.current !== pin.conn || meshcoreIdentityIdRef.current !== pin.identityId)
          ) {
            throw new Error('Mesh profile changed during backup import');
          }
          const liveConn = pin?.conn ?? connRef.current;
          if (!liveConn) throw new Error('Not connected to radio');
          await runRadioChatOperation(liveConn, () =>
            liveConn.addOrUpdateContact(
              contact.publicKey,
              contact.type,
              contact.flags,
              contact.outPathLen,
              contact.outPath,
              contact.advName,
              contact.lastAdvert,
              contact.advLat,
              contact.advLon,
            ),
          );
          clearMeshcoreLocallyDeletedContact(pubkeyToNodeId(contact.publicKey), pin?.profileId);
        },
        removeContact: async (publicKey) => {
          const pin = meshcoreBackupImportPinRef.current;
          if (
            pin &&
            (connRef.current !== pin.conn || meshcoreIdentityIdRef.current !== pin.identityId)
          ) {
            throw new Error('Mesh profile changed during backup import');
          }
          const liveConn = pin?.conn ?? connRef.current;
          if (!liveConn) throw new Error('Not connected to radio');
          if (pubkeyToNodeId(publicKey) === (pin ? pin.nodeId : myNodeNumRef.current)) return;
          await runRadioChatOperation(liveConn, () => liveConn.removeContact(publicKey));
        },
        clearStoredContacts: async () => {
          const pin = meshcoreBackupImportPinRef.current;
          if (
            pin &&
            (connRef.current !== pin.conn || meshcoreIdentityIdRef.current !== pin.identityId)
          ) {
            throw new Error('Mesh profile changed during backup import');
          }
          await clearStoredMeshcoreContacts(resolveMeshcoreStoreIdentityId());
        },
        applyRadioSettings: async (settings) => {
          if (
            typeof settings.frequency === 'number' &&
            typeof settings.bandwidth === 'number' &&
            typeof settings.spreading_factor === 'number' &&
            typeof settings.coding_rate === 'number' &&
            typeof settings.tx_power === 'number'
          ) {
            await setRadioParams({
              freq: settings.frequency * 1000,
              bw: settings.bandwidth,
              sf: settings.spreading_factor,
              cr: settings.coding_rate,
              txPower: settings.tx_power,
            });
          }
        },
        setOwner: async (name) => {
          await setOwner({ longName: name, shortName: '', isLicensed: false });
        },
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current runtime snapshots; original deps still drive recompute timing.
    [
      channels,
      meshcoreContactsForTelemetry,
      selfInfo,
      setMeshcoreChannel,
      deleteMeshcoreChannel,
      clearStoredMeshcoreContacts,
      setRadioParams,
      setOwner,
    ],
  );

  const exportDeviceBackup = useCallback(
    () => meshcoreDeviceBackupBridge.exportToJson(),
    [meshcoreDeviceBackupBridge],
  );

  const importDeviceBackup = useCallback(
    async (raw: string, mode: 'replace' | 'merge') => {
      const parsed = parseDeviceBackupJson(raw);
      if (!parsed.companion) throw new Error('deviceBackup.parseFailed');
      meshcoreBackupImportPinRef.current = {
        conn: connRef.current,
        identityId: meshcoreIdentityIdRef.current,
        nodeId: myNodeNumRef.current,
        profileId: getMeshProfileState().activeProfileId,
      };
      try {
        return await meshcoreDeviceBackupBridge.applyImport(parsed.companion, mode);
      } finally {
        meshcoreBackupImportPinRef.current = null;
      }
    },
    [meshcoreDeviceBackupBridge],
  );

  const importContacts = useCallback(async (): Promise<{
    imported: number;
    skipped: number;
    errors: string[];
  }> => {
    const raw = await window.electronAPI.meshcore.openJsonFile();
    if (raw == null) {
      return { imported: 0, skipped: 0, errors: [] };
    }

    let parsed: unknown[];
    try {
      const val = JSON.parse(raw) as unknown;
      // Accept root array or root object with any array-valued key (e.g. { repeaters: [...] })
      if (Array.isArray(val)) {
        parsed = val;
      } else if (val && typeof val === 'object') {
        const arrays = Object.values(val as Record<string, unknown>).filter(Array.isArray);
        if (arrays.length === 0) throw new Error('JSON contains no array of entries');
        parsed = arrays[0] as unknown[];
      } else {
        throw new Error('JSON root must be an array or an object containing an array');
      }
    } catch (e) {
      console.warn(
        'mcL1303 [useMeshcoreRuntime] importContacts: parse error ' + errLikeToLogString(e),
      );
      return { imported: 0, skipped: 0, errors: [e instanceof Error ? e.message : String(e)] };
    }

    function parsePublicKey(rawKey: string): Uint8Array | null {
      const s = rawKey.trim().replace(/-/g, '+').replace(/_/g, '/');
      if (/^[0-9a-fA-F]{64}$/.test(s)) {
        const bytes = new Uint8Array(32);
        for (let i = 0; i < 32; i++) bytes[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
        return bytes;
      }
      try {
        const decoded = atob(s);
        if (decoded.length === 32) return Uint8Array.from(decoded, (c) => c.charCodeAt(0));
      } catch (e: unknown) {
        console.debug('[renderer/runtime/useMeshcoreRuntime] catch:', e);
      }
      return null;
    }

    let skipped = 0;
    const errors: string[] = [];
    const validEntries: {
      nodeId: number;
      name: string;
      pubKey: Uint8Array;
      latitude: number | null;
      longitude: number | null;
    }[] = [];

    for (const r of parsed) {
      if (!r || typeof r !== 'object') {
        skipped++;
        continue;
      }
      const rec = r as Record<string, unknown>;
      const firstString = (...vals: unknown[]) => {
        for (const v of vals) {
          if (typeof v === 'string' && v.trim()) return v.trim();
        }
        return '';
      };
      const name = firstString(rec.name, rec.label, rec.title, rec.node_name);
      const rawKey = firstString(rec.public_key, rec.pubkey, rec.key, rec.publicKey);
      if (!name || !rawKey) {
        skipped++;
        continue;
      }
      const pubKey = parsePublicKey(rawKey);
      if (!pubKey) {
        console.warn(
          'mcL1304 [useMeshcoreRuntime] importContacts: invalid public key for',
          name,
          rawKey,
        );
        errors.push(`Skipped "${name}": invalid public key`);
        skipped++;
        continue;
      }
      const nodeId = pubkeyToNodeId(pubKey);
      const parseCoord = (value: unknown): number | null => {
        if (value == null) return null;
        const n = Number(value);
        return Number.isFinite(n) ? n : null;
      };
      const latitude = parseCoord(rec.latitude ?? rec.lat ?? rec.adv_lat ?? rec.advLat);
      const longitude = parseCoord(
        rec.longitude ?? rec.lon ?? rec.lng ?? rec.adv_lon ?? rec.advLon,
      );
      nicknameMapRef.current.set(nodeId, name);
      pubKeyMapRef.current.set(nodeId, pubKey);
      cancelMeshcoreRadioRemoves(nodeId);
      validEntries.push({ nodeId, name, pubKey, latitude, longitude });
    }

    if (validEntries.length > 0) {
      const storeId = resolveMeshcoreStoreIdentityId();
      skipMountDbHydrationCommitRef.current = true;
      const importSec = Math.floor(Date.now() / 1000);
      let dbRows: { node_id: number; last_advert: number | null; hops_away: number | null }[] = [];
      try {
        dbRows = (await window.electronAPI.db.getMeshcoreContacts(
          meshcoreDbIdentityId(storeId),
        )) as {
          node_id: number;
          last_advert: number | null;
          hops_away: number | null;
        }[];
      } catch (e: unknown) {
        console.warn(
          'mcL1305 [useMeshcoreRuntime] importContacts: getMeshcoreContacts for last_advert merge ' +
            errLikeToLogString(e),
        );
      }
      const dbLastAdvertById = new Map(dbRows.map((r) => [r.node_id, r.last_advert]));
      const dbHopsById = new Map(dbRows.map((r) => [r.node_id, r.hops_away]));
      /** Built inside `setNodes` so we read merged `last_heard` before the store catches up. */
      const lastAdvertForDbByNodeId = new Map<number, number>();

      const addImported = (prev: Map<number, MeshNode>): Map<number, MeshNode> => {
        const next = new Map(prev);
        for (const { nodeId, name, pubKey, latitude, longitude } of validEntries) {
          const existing = next.get(nodeId);
          const hasImportGps = latitude != null && longitude != null;
          const existingHasGps = existing?.latitude != null && existing?.longitude != null;
          // Per-repeater settings (route mode) key on the public key, so imported rows carry it.
          const publicKeyHex = bytesToHex(pubKey);
          if (existing) {
            const prevSec = lastHeardToUnixSeconds(existing.last_heard ?? 0);
            next.set(nodeId, {
              ...existing,
              public_key_hex: existing.public_key_hex ?? publicKeyHex,
              long_name: name,
              short_name: '',
              latitude: hasImportGps && !existingHasGps ? latitude : existing.latitude,
              longitude: hasImportGps && !existingHasGps ? longitude : existing.longitude,
              ...(prevSec <= 0 ? { last_heard: importSec } : {}),
            });
          } else {
            // Create a stub node for pre-loaded repeaters
            const prefix = Array.from(pubKey.slice(0, 6))
              .map((b) => b.toString(16).padStart(2, '0'))
              .join('');
            pubKeyPrefixMapRef.current.set(prefix, nodeId);
            const dbHops = dbHopsById.get(nodeId);
            next.set(nodeId, {
              node_id: nodeId,
              public_key_hex: publicKeyHex,
              long_name: name,
              short_name: '',
              hw_model: 'Repeater',
              battery: 0,
              snr: 0,
              rssi: 0,
              last_heard: importSec,
              latitude: hasImportGps ? latitude : null,
              longitude: hasImportGps ? longitude : null,
              favorited: false,
              ...(dbHops != null ? { hops_away: dbHops } : {}),
            });
          }
          const rowPrior = dbLastAdvertById.get(nodeId);
          const merged = next.get(nodeId);
          const uiPriorSec = merged != null ? lastHeardToUnixSeconds(merged.last_heard ?? 0) : 0;
          const lastAdvertForDb =
            rowPrior != null && rowPrior > 0 ? rowPrior : uiPriorSec > 0 ? uiPriorSec : importSec;
          lastAdvertForDbByNodeId.set(nodeId, lastAdvertForDb);
        }
        if (storeId) {
          syncNodesMapToIdentityStore(storeId, next);
        }
        return next;
      };
      // After a profile switch the runtime holds the contacts of the other profile.
      if (resolveMeshcoreStoreIdentityId() === storeId) setNodes(addImported);

      for (const { nodeId, name, pubKey, latitude, longitude } of validEntries) {
        const publicKeyHex = Array.from(pubKey)
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
        const hasImportGps = latitude != null && longitude != null;
        const lastAdvertForDb =
          lastAdvertForDbByNodeId.get(nodeId) ?? dbLastAdvertById.get(nodeId) ?? importSec;
        void window.electronAPI.db
          .saveMeshcoreContact({
            identity_id: meshcoreDbIdentityId(storeId),
            node_id: nodeId,
            public_key: publicKeyHex,
            adv_name: null,
            contact_type: 2, // Repeater
            last_advert: lastAdvertForDb,
            adv_lat: hasImportGps ? latitude : null,
            adv_lon: hasImportGps ? longitude : null,
            last_snr: null,
            last_rssi: null,
            nickname: name,
            on_radio: 0,
          })
          .catch((e: unknown) => {
            console.warn(
              'mcL1306 [useMeshcoreRuntime] saveMeshcoreContact (import contacts) error ' +
                errLikeToLogString(e),
            );
          });
      }
    }

    return { imported: validEntries.length, skipped, errors };
  }, [resolveMeshcoreStoreIdentityId]);

  /** Scan MeshCore contact QR: DB + identity store immediately (works offline). */
  const importContactFromQr = useCallback(
    async (text: string): Promise<MeshcoreQrImportResult> => {
      // Offline under a travel profile this is that profile's bucket, not Home's offline slot.
      const identityId = meshcoreIdentityIdRef.current ?? getIdentityIdForProtocolClear('meshcore');
      const { activeProfileId } = getMeshProfileState();
      const result = await importMeshcoreQr(text, {
        identityId,
        skipMountDbHydrationCommit: () => {
          skipMountDbHydrationCommitRef.current = true;
        },
      });
      if (result.ok && result.kind === 'contact' && result.nodeId != null && result.node) {
        const nodeId = result.nodeId;
        const node = result.node;
        // Explicit re-import clears a local delete tombstone so the contact can reappear.
        clearMeshcoreLocallyDeletedContact(nodeId, activeProfileId);
        if (result.publicKey) {
          pubKeyMapRef.current.set(nodeId, result.publicKey);
          nicknameMapRef.current.set(nodeId, node.long_name);
          const prefix = Array.from(result.publicKey.slice(0, 6))
            .map((b) => b.toString(16).padStart(2, '0'))
            .join('');
          pubKeyPrefixMapRef.current.set(prefix, nodeId);
        }
        // Seed from readMeshcoreNodes() so RF updates during the pending save are not dropped.
        const liveNodes = readMeshcoreNodes();
        setNodes((prev) => applyMeshcoreQrImportToNodesMap(prev, nodeId, node, liveNodes));
      }
      return result;
    },
    [readMeshcoreNodes],
  );

  const setNodeFavorited = useCallback(
    async (nodeId: number, favorited: boolean) => {
      const storeId =
        meshcoreIdentityIdRef.current ??
        getIdentityIdForProtocol('meshcore') ??
        resolveMeshcoreStoreIdentityId();
      const storeRecord = storeId ? useNodeStore.getState().nodes[storeId]?.[nodeId] : undefined;
      // Local nodes map can lead the identity store briefly after commit; don't no-op favoriting.
      const localNode = latest_nodesRef.current.get(nodeId);
      if (!storeRecord && !localNode) return;
      if (favorited) cancelMeshcoreRadioRemoves(nodeId);

      const prevFav = storeRecord?.favorited ?? localNode?.favorited ?? false;
      if (storeId) {
        commitNodeFavorited(storeId, nodeId, favorited);
      }
      setNodes((prev) => patchNodeFavoritedInMap(prev, nodeId, favorited, localNode));
      const hex = meshcorePubKeyHexForNode(
        pubKeyMapRef.current.get(nodeId) ?? storeRecord?.publicKey,
        nodeId,
      );
      try {
        // Same bucket the store patch above used, so the favorite stays in this profile.
        await window.electronAPI.db.updateMeshcoreContactFavorited(
          storeId ?? meshcoreDbIdentityId(null),
          nodeId,
          favorited,
          hex,
        );
      } catch (e) {
        console.warn(
          'mcL1307 [useMeshcoreRuntime] updateMeshcoreContactFavorited error ' +
            errLikeToLogString(e),
        );
        if (storeId) {
          commitNodeFavorited(storeId, nodeId, prevFav);
        }
        setNodes((prev) => patchNodeFavoritedInMap(prev, nodeId, prevFav, localNode));
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current runtime snapshots; original deps still drive recompute timing.
    [nodes, resolveMeshcoreStoreIdentityId],
  );

  const sendReaction = useCallback(
    async (glyph: string, replyId: number, channel: number) => {
      if (
        !connRef.current &&
        !isMeshcoreTcpOpenHopDeadAccepted() &&
        !meshcoreOpenHopUserTxReopenInFlightRef.current &&
        !meshcoreTcpBridgeDeadRef.current
      ) {
        throw new Error('Not connected to radio');
      }
      const entrySession = meshcoreRadioSessionRef.current;
      const { activeProfileId } = getMeshProfileState();
      const parsed = reactionGlyphFromPicker(glyph);
      if (!parsed) {
        throw new Error('Invalid reaction emoji');
      }
      const storeId = resolveMeshcoreStoreIdentityId();
      const picked = pickedMeshcoreMessages(
        storeId ?? '',
        channel,
        String(replyId),
        readMeshcoreMessages(),
      );
      const movedTo = Number(currentMeshcoreReplyTo(storeId ?? '', channel, String(replyId)));
      const reactedTo =
        picked.find((m) => m.packetId === replyId || m.timestamp === replyId) ??
        picked.find((m) => m.timestamp === movedTo);
      if (reactedTo == null) {
        throw new Error('Reaction target message not found');
      }
      const targetName = reactedTo.sender_name || 'Unknown';
      const replyKey = reactedTo.packetId ?? reactedTo.timestamp;
      const reactionWire = getMeshcoreReactionWire();
      const isDm = reactedTo.to != null;
      const openReactionWire =
        reactionWire === 'meshcore-open'
          ? buildMeshcoreOpenReactionWire(reactedTo, parsed.glyph, { isDm })
          : null;
      const oneReactionWire =
        reactionWire === 'meshcore-one'
          ? buildMeshcoreOneReactionWire(reactedTo, parsed.glyph, { isDm })
          : null;
      const tapbackText =
        oneReactionWire ??
        openReactionWire ??
        buildMeshcoreOutboundTapbackWire(targetName, parsed.glyph);
      const me = myNodeNumRef.current;

      const publishTapback = (tapbackMsg: ChatMessage) => {
        addMessage(tapbackMsg);
      };

      const sendDmReaction = async (): Promise<void> => {
        const peerNodeId =
          reactedTo.sender_id === me && reactedTo.to != null ? reactedTo.to : reactedTo.sender_id;
        const pubKey = pubKeyMapRef.current.get(peerNodeId);
        if (!pubKey) {
          throw new Error(
            'Cannot send reaction: no encryption key for this contact. Wait for a full contact exchange, refresh contacts, or remove name-only stubs.',
          );
        }
        cancelMeshcoreRadioRemoves(peerNodeId, activeProfileId);
        await runMeshcoreUserTxWithLiveTcp(async () => {
          const liveConn = connRef.current;
          if (!liveConn) throw new Error('Not connected to radio');
          const peerNode = getIdentityNode(meshcoreIdentityIdRef.current, peerNodeId);
          const work = meshcoreSendTextMessageWithNotFoundRestore(
            liveConn as unknown as Connection,
            pubKey,
            tapbackText,
            async () => {
              const nodeForRadio = peerNode ?? {
                node_id: peerNodeId,
                long_name: '',
                hw_model: '',
                last_heard: 0,
                latitude: null,
                longitude: null,
              };
              await addMeshcoreNodeContactToRadio(
                liveConn,
                pubKey,
                nodeForRadio,
                repeaterRemoteRpcRef.current,
              );
              noteRadioContactReadded(
                radioContactPathLenByNodeRef.current,
                droppedOutPathByNodeRef.current,
                outPathMapRef.current,
                peerNodeId,
              );
            },
          );
          if (
            isMeshcoreTcpOpenHopDeadAccepted() ||
            meshcoreOpenHopUserTxReopenInFlightRef.current
          ) {
            trackMeshcoreTcpUserTxSend(work);
          }
          await work;
        });
        markMeshcoreCompanionTx();
        const tapbackTs = Date.now();
        const tapbackMsg: ChatMessage = {
          sender_id: me,
          sender_name: selfInfo?.name ?? 'Me',
          payload: parsed.glyph,
          channel: -1,
          timestamp: tapbackTs,
          status: 'acked',
          emoji: parsed.scalar,
          replyId: replyKey,
          to: peerNodeId,
        };
        publishTapback(tapbackMsg);
      };

      const sendChannelReaction = async (): Promise<void> => {
        const outboundChannel =
          reactedTo != null && typeof reactedTo.channel === 'number' && reactedTo.channel >= 0
            ? reactedTo.channel
            : channel === -1
              ? 0
              : channel;
        await runMeshcoreUserTxWithLiveTcp(async () => {
          const liveConn = connRef.current;
          if (!liveConn) throw new Error('Not connected to radio');
          const work = liveConn.sendChannelTextMessage(outboundChannel, tapbackText);
          if (
            isMeshcoreTcpOpenHopDeadAccepted() ||
            meshcoreOpenHopUserTxReopenInFlightRef.current
          ) {
            trackMeshcoreTcpUserTxSend(work);
          }
          await work;
        });
        markMeshcoreCompanionTx();
        publishTapback({
          sender_id: me,
          sender_name: selfInfo?.name ?? 'Me',
          payload: parsed.glyph,
          channel: outboundChannel,
          timestamp: Date.now(),
          status: 'acked',
          emoji: parsed.scalar,
          // The message can have got the radio's time while this was sent.
          replyId: Number(currentMeshcoreReplyTo(storeId ?? '', outboundChannel, String(replyKey))),
        });
      };

      const sendReactionNow = async (): Promise<void> => {
        if (meshcoreRadioSessionRef.current !== entrySession) {
          throw new Error('MeshCore radio changed while preparing the reaction');
        }
        if (reactedTo.to != null) {
          await sendDmReaction();
          return;
        }
        await sendChannelReaction();
      };
      // Reactions bypass ChatPanel's send wrapper, so restore any pending temporary scope here
      // before transmitting on the same radio.
      await withMeshcoreFloodScopeOverride(
        applyMeshcoreFloodScopeHashtag,
        readMeshcoreFloodScopeHashtagSetting(),
        undefined,
        sendReactionNow,
      );
    },
    [
      addMessage,
      applyMeshcoreFloodScopeHashtag,
      readMeshcoreMessages,
      resolveMeshcoreStoreIdentityId,
      runMeshcoreUserTxWithLiveTcp,
      selfInfo?.name,
    ],
  );

  // ─── MeshCore Device Time ────────────────────────────────────────
  const getDeviceTime = useCallback(async (): Promise<number | null> => {
    const conn = connRef.current;
    if (!conn) return null;
    try {
      const result = await conn.getDeviceTime();
      return result?.time ?? null;
    } catch (e: unknown) {
      console.warn('mcL1308 [useMeshcoreRuntime] getDeviceTime error ' + errLikeToLogString(e));
      return null;
    }
  }, []);

  const syncDeviceTime = useCallback(async () => {
    const conn = connRef.current;
    if (!conn) return;
    try {
      await conn.setDeviceTime(Math.floor(Date.now() / 1000));
    } catch (e: unknown) {
      console.warn('mcL1309 [useMeshcoreRuntime] syncDeviceTime error ' + errLikeToLogString(e));
      throw e;
    }
  }, []);

  // ─── MeshCore Device Query ─────────────────────────────────────
  const getDeviceInfo = useCallback(
    async (appTargetVer?: number): Promise<Record<string, unknown> | null> => {
      const conn = connRef.current;
      if (!conn) return null;
      try {
        const result = await conn.deviceQuery(appTargetVer ?? MESHCORE_DEVICE_QUERY_APP_VER);
        const mm = meshcoreManufacturerModelFromDeviceQuery(result);
        if (mm) {
          setState((prev) => ({ ...prev, manufacturerModel: mm }));
        }
        return result;
      } catch (e: unknown) {
        console.warn('mcL1310 [useMeshcoreRuntime] getDeviceInfo error ' + errLikeToLogString(e));
        return null;
      }
    },
    [],
  );

  // ─── MeshCore Contact Import/Export ───────────────────────────
  const importContact = useCallback(
    async (advertBytes: Uint8Array): Promise<boolean> => {
      const conn = connRef.current;
      if (!conn) return false;
      try {
        await conn.importContact(advertBytes);
        await refreshContacts();
        return true;
      } catch (e: unknown) {
        console.warn('mcL1311 [useMeshcoreRuntime] importContact error ' + errLikeToLogString(e));
        maybeRequestMeshcoreAutoOffloadForError(e);
        return false;
      }
    },
    [refreshContacts],
  );

  const exportContact = useCallback(
    async (nodeId: number): Promise<Uint8Array | null> => {
      const conn = connRef.current;
      if (!conn) return null;
      const pubKey = await ensureNodePubKey(nodeId);
      if (!pubKey) {
        console.warn('mcL1312 [useMeshcoreRuntime] exportContact: no public key for node', nodeId);
        return null;
      }
      try {
        const result = await conn.exportContact(pubKey);
        return result;
      } catch (e: unknown) {
        console.warn('mcL1313 [useMeshcoreRuntime] exportContact error ' + errLikeToLogString(e));
        return null;
      }
    },
    [ensureNodePubKey],
  );

  const shareContact = useCallback(
    async (nodeId: number): Promise<boolean> => {
      const conn = connRef.current;
      if (!conn) return false;
      const pubKey = await ensureNodePubKey(nodeId);
      if (!pubKey) {
        console.warn('mcL1314 [useMeshcoreRuntime] shareContact: no public key for node', nodeId);
        return false;
      }
      try {
        await conn.shareContact(pubKey);
        return true;
      } catch (e: unknown) {
        console.warn('mcL1315 [useMeshcoreRuntime] shareContact error ' + errLikeToLogString(e));
        return false;
      }
    },
    [ensureNodePubKey],
  );

  // ─── MeshCore Contact Path Management ──────────────────────────
  // Note: setContactPath requires full contact object from meshcore.js.
  // Use resetContactPath to clear path, or implement setContactPath with contact data.
  const setContactPath = useCallback(async (nodeId: number, path: number[]): Promise<boolean> => {
    const conn = connRef.current;
    if (!conn || path.length === 0) return false;
    const pubKey = pubKeyMapRef.current.get(nodeId);
    if (!pubKey) {
      console.warn('mcL1316 [useMeshcoreRuntime] setContactPath: no public key for node', nodeId);
      return false;
    }
    try {
      const hops = resolveMeshcoreRoomLoginHopsAway(
        getIdentityNode(meshcoreIdentityIdRef.current, nodeId),
        outPathMapRef.current.get(nodeId),
      );
      const result = await syncMeshcoreRoomContactPathBeforeLogin(
        conn,
        nodeId,
        pubKey,
        getIdentityNode(meshcoreIdentityIdRef.current, nodeId),
        Uint8Array.from(path),
        hops,
        undefined,
        {
          companionPathHashMode: isMeshcorePathHashMode(pathHashModeRef.current)
            ? pathHashModeRef.current
            : undefined,
          radioContactPathLen: radioContactPathLenByNodeRef.current.get(nodeId) ?? null,
          contactFlags: radioContactFlagsByNodeRef.current.get(nodeId),
        },
      );
      if (result.tableFull) {
        requestMeshcoreAutoOffload('table_full_error');
      }
      return result.synced;
    } catch (e: unknown) {
      console.warn('mcL1317 [useMeshcoreRuntime] setContactPath error ' + errLikeToLogString(e));
      return false;
    }
  }, []);

  const resetContactPath = useCallback(async (nodeId: number): Promise<boolean> => {
    const conn = connRef.current;
    if (!conn) return false;
    const pubKey = pubKeyMapRef.current.get(nodeId);
    if (!pubKey) {
      console.warn('mcL1318 [useMeshcoreRuntime] resetContactPath: no public key for node', nodeId);
      return false;
    }
    try {
      await conn.resetPath(pubKey);
      // As in resetContactPathForEscalation: the radio route is gone, so is the learned one.
      outPathMapRef.current.delete(nodeId >>> 0);
      noteRadioContactRouteUnknown(radioContactPathLenByNodeRef.current, nodeId);
      return true;
    } catch (e: unknown) {
      console.warn('mcL1319 [useMeshcoreRuntime] resetContactPath error ' + errLikeToLogString(e));
      return false;
    }
  }, []);

  // ─── MeshCore Statistics ───────────────────────────────────────
  const getRadioStats =
    useCallback(async (): Promise<MeshCoreStatsResponse<MeshCoreRadioStatsData> | null> => {
      const conn = connRef.current;
      if (!conn) return null;
      try {
        const result = await conn.getStatsRadio(MESHCORE_STATS_RPC_TIMEOUT_MS);
        return result;
      } catch (e: unknown) {
        console.warn('mcL1320 [useMeshcoreRuntime] getRadioStats error ' + errLikeToLogString(e));
        return null;
      }
    }, []);

  const getPacketStats =
    useCallback(async (): Promise<MeshCoreStatsResponse<MeshCorePacketStatsData> | null> => {
      const conn = connRef.current;
      if (!conn) return null;
      try {
        const result = await conn.getStatsPackets(MESHCORE_STATS_RPC_TIMEOUT_MS);
        return result;
      } catch (e: unknown) {
        console.warn('mcL1321 [useMeshcoreRuntime] getPacketStats error ' + errLikeToLogString(e));
        return null;
      }
    }, []);

  // ─── MeshCore Channel Data ──────────────────────────────────────
  const sendChannelData = useCallback(
    async (
      channelIdx: number,
      pathLen: number,
      path: Uint8Array,
      dataType: number,
      payload: Uint8Array,
    ): Promise<boolean> => {
      const conn = connRef.current;
      if (!conn) return false;
      try {
        await conn.sendChannelData(channelIdx, pathLen, path, dataType, payload);
        markMeshcoreCompanionTx();
        return true;
      } catch (e: unknown) {
        console.warn('mcL1322 [useMeshcoreRuntime] sendChannelData error ' + errLikeToLogString(e));
        return false;
      }
    },
    [],
  );

  // ─── MeshCore Cryptographic Operations ───────────────────────────
  const signData = useCallback(async (data: Uint8Array): Promise<Uint8Array | null> => {
    const conn = connRef.current;
    if (!conn) return null;
    try {
      const signature = await conn.sign(data);
      return signature;
    } catch (e: unknown) {
      console.warn('mcL1323 [useMeshcoreRuntime] signData error ' + errLikeToLogString(e));
      return null;
    }
  }, []);

  const exportPrivateKey = useCallback(async (): Promise<Uint8Array | null> => {
    const conn = connRef.current;
    if (!conn) return null;
    try {
      const raw = await conn.exportPrivateKey();
      return coerceMeshcoreExportPrivateKeyResult(raw);
    } catch (e: unknown) {
      console.warn('mcL1324 [useMeshcoreRuntime] exportPrivateKey error ' + errLikeToLogString(e));
      return null;
    }
  }, []);

  const importPrivateKey = useCallback(async (privateKey: Uint8Array): Promise<boolean> => {
    const conn = connRef.current;
    if (!conn) return false;
    try {
      await conn.importPrivateKey(privateKey);
      return true;
    } catch (e: unknown) {
      console.warn('mcL1325 [useMeshcoreRuntime] importPrivateKey error ' + errLikeToLogString(e));
      return false;
    }
  }, []);

  const ensureMeshcoreMqttIdentity = useCallback(async (): Promise<boolean> => {
    if (meshcoreIdentityHasFullKeyPair()) return true;
    const conn = connRef.current;
    const publicKey = selfInfoRef.current?.publicKey;
    if (
      !conn ||
      !publicKey?.length ||
      (state.status !== 'configured' && state.status !== 'connected')
    ) {
      return false;
    }
    const ok = await exportAndPersistMeshcoreMqttIdentity(
      conn,
      publicKey,
      meshcoreConnectTypeRef.current,
    );
    if (ok) {
      maybeAutoLaunchMeshcoreMqttAfterIdentity();
    }
    return ok;
  }, [maybeAutoLaunchMeshcoreMqttAfterIdentity, state.status]);

  // ─── MeshCore Waiting Messages ───────────────────────────────────
  const getWaitingMessages = useCallback(async (): Promise<unknown[] | null> => {
    const conn = connRef.current;
    if (!conn) return null;
    try {
      const messages = await conn.getWaitingMessages();
      return messages;
    } catch (e: unknown) {
      console.warn(
        'mcL1326 [useMeshcoreRuntime] getWaitingMessages error ' + errLikeToLogString(e),
      );
      return null;
    }
  }, []);

  const syncWaitingMessages = useCallback(async (): Promise<void> => {
    // OpenHop / dead-bridge: reopen via live-TCP helper, then drain with the post-attach fn.
    const runTx = runMeshcoreUserTxWithLiveTcpRef.current;
    if (!runTx) {
      await processWaitingMessagesRef.current?.({ showSyncBanner: true });
      return;
    }
    await endMeshcoreReadWithRadio(
      runTx(
        async () => {
          await processWaitingMessagesRef.current?.({ showSyncBanner: true });
        },
        { noTimeLimit: true },
      ),
    );
  }, []);

  const syncNextMessage = useCallback(async (): Promise<unknown> => {
    const conn = connRef.current;
    if (!conn) return null;
    try {
      const msg = await conn.syncNextMessage();
      return msg;
    } catch (e: unknown) {
      console.warn('mcL1327 [useMeshcoreRuntime] syncNextMessage error ' + errLikeToLogString(e));
      return null;
    }
  }, []);

  // No-op stubs to satisfy the same interface shape used in App.tsx
  const noopAsync = useCallback(async () => {}, []);
  const noopVoid = useCallback(() => {}, []);

  const requestRefresh = useCallback(async () => {
    await fetchAndUpdateLocalStats();
  }, [fetchAndUpdateLocalStats]);

  const refreshOurPositionNoop = useCallback(async () => {
    // Dual-protocol: this hook stays mounted on other protocols; skip OS geolocation and
    // ipapi.co unless MeshCore is the stored protocol.
    if (getStoredMeshProtocol() !== 'meshcore') {
      return null;
    }
    const generation = ++refreshOurPositionGenerationRef.current;
    const storedStatic = readStoredStaticGps();
    const staticLat = storedStatic?.lat;
    const staticLon = storedStatic?.lon;
    // Live device GPS (self LPP) wins over static unless the active saved location opts into
    // preferOverDevice. Hard-set advert coords are only a configured fallback below app static,
    // never live device GPS. Never read the self node row as device GPS.
    const radioSelf = readRadioSelfPosition('meshcore');
    const liveRadio =
      !shouldPreferStaticOverDeviceGps() && radioSelf?.origin === 'live' ? radioSelf : null;
    const advertRadio = radioSelf?.origin === 'advert' ? radioSelf : null;
    const pos = await resolveOurPosition(
      liveRadio?.lat,
      liveRadio?.lon,
      staticLat,
      staticLon,
      liveRadio?.altitudeMeters,
      advertRadio?.lat,
      advertRadio?.lon,
    );
    if (generation !== refreshOurPositionGenerationRef.current) {
      return null;
    }
    setOurPosition(pos);
    if (getStoredMeshProtocol() === 'meshcore') {
      publishOurPositionReference(pos);
    }

    if (pos && !isLowAccuracyPosition(pos.source)) {
      const selfNodeId = myNodeNumRef.current;
      if (selfNodeId > 0) {
        const nowSec = Math.floor(Date.now() / 1000);
        setNodes((prev) => {
          const next = new Map(prev);
          const existing = next.get(selfNodeId);
          if (existing) {
            next.set(selfNodeId, {
              ...existing,
              latitude: pos.lat,
              longitude: pos.lon,
              last_heard: nowSec,
              lastPositionWarning: undefined,
            });
          } else {
            const trimmedName = selfInfo?.name?.trim() ?? '';
            next.set(selfNodeId, {
              node_id: selfNodeId,
              long_name: trimmedName || `Node-${selfNodeId.toString(16).toUpperCase()}`,
              short_name: '',
              hw_model: CONTACT_TYPE_LABELS[selfInfo?.type ?? 0] ?? 'Unknown',
              battery: 0,
              snr: 0,
              rssi: 0,
              last_heard: nowSec,
              latitude: pos.lat,
              longitude: pos.lon,
            });
          }
          return next;
        });
      }

      if (
        pos.source === 'static' &&
        connRef.current &&
        canTransmitLocation({ protocol: 'meshcore' })
      ) {
        // Do not write SetAdvertLatLon during initConn contacts dump — OpenHop FINs mid-dump when
        // GPS/stats/advert RPCs interleave with getContacts (meshcore.js shared Ok/Err).
        if (meshcoreInitConnInFlightRef.current) {
          return pos;
        }
        sendPositionToDeviceMeshCore(pos.lat, pos.lon).catch((e: unknown) => {
          console.debug(
            '[useMeshcoreRuntime] refreshOurPosition setAdvertLatLong non-fatal ' +
              errLikeToLogString(e),
          );
        });
      }
    }

    return pos;
  }, [selfInfo?.name, selfInfo?.type, sendPositionToDeviceMeshCore]);

  refreshOurPositionMeshCoreRef.current = refreshOurPositionNoop;

  // Same as useMeshtasticRuntime: resolve map/static GPS on startup so MapPanel receives ourPosition.
  useEffect(() => {
    void refreshOurPositionMeshCoreRef.current().catch((e: unknown) => {
      console.debug('[useMeshcoreRuntime] refreshOurPosition on mount ' + errLikeToLogString(e));
    });
  }, [refreshOurPositionNoop]);

  // Telemetry may populate self-node altitude after the first refreshOurPosition; merge into device GPS.
  useEffect(() => {
    if (getStoredMeshProtocol() !== 'meshcore') return;
    const selfId = state.myNodeNum;
    if (selfId <= 0) return;
    const alt = latest_nodesRef.current.get(selfId)?.altitude;
    if (alt == null || !Number.isFinite(alt)) return;
    queueMicrotask(() => {
      setOurPosition((prev) => {
        if (prev?.source !== 'device') return prev;
        if (prev.altitudeMeters === alt) return prev;
        return { ...prev, altitudeMeters: alt };
      });
    });
  }, [nodes, state.myNodeNum]);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current runtime snapshots; original deps still drive recompute timing.
  const getNodes = useCallback(() => latest_nodesRef.current, [nodes]);
  const getFullNodeLabel = useCallback(
    (id: number) => latest_nodesRef.current.get(id)?.long_name ?? id.toString(16).toUpperCase(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current runtime snapshots; original deps still drive recompute timing.
    [nodes],
  );
  const getPickerStyleNodeLabel = useCallback(
    (id: number) => latest_nodesRef.current.get(id)?.long_name ?? id.toString(16).toUpperCase(),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current runtime snapshots; original deps still drive recompute timing.
    [nodes],
  );
  const refreshNodesFromDb = useCallback(async () => {
    try {
      const profileIdentityId = nodesProfileIdentityIdRef.current;
      const dbContacts = (await window.electronAPI.db.getMeshcoreContacts(
        meshcoreDbIdentityId(meshcoreIdentityIdRef.current),
      )) as MeshcoreDbContactRow[];
      // These rows, or `nodes`, belong to a mesh profile that was left.
      if (getActiveMeshProfileHistoryIdentityId('meshcore') !== profileIdentityId) return;
      const nextMapRef: { map: Map<number, MeshNode> | null } = { map: null };
      setNodes((prev) => {
        const next = new Map(prev);
        const selfId = myNodeNumRef.current;
        for (const row of dbContacts) {
          const existing = next.get(row.node_id);
          const mergedHopsAway = mergeMeshcoreDbHopsAway(existing, row);
          if (existing) {
            if (existing.hops_away === mergedHopsAway) continue;
            next.set(row.node_id, { ...existing, hops_away: mergedHopsAway });
            continue;
          }
          next.set(row.node_id, meshcoreNodeFromDbContact(row, selfId, mergedHopsAway));
        }
        overlayStoredStaticGpsOnSelfNode(next, selfId);
        nextMapRef.map = next;
        return next;
      });
      const storeId = resolveMeshcoreStoreIdentityId();
      const nextMap = nextMapRef.map;
      if (storeId && nextMap) {
        syncNodesMapToIdentityStore(storeId, nextMap);
      }
    } catch (e) {
      console.warn(
        'mcL1328 [useMeshcoreRuntime] refreshNodesFromDb error ' + errLikeToLogString(e),
      );
    }
  }, [resolveMeshcoreStoreIdentityId]);
  const refreshMessagesFromDb = useCallback(
    async (opts?: { replaceFromDb?: boolean }) => {
      try {
        const profileIdentityId = getActiveMeshProfileHistoryIdentityId('meshcore');
        const hydrateId =
          resolveMeshcoreStoreIdentityId() ?? meshcoreDbIdentityId(meshcoreIdentityIdRef.current);
        const dbMsgs = await loadMeshcoreMessagesForHydration(hydrateId);
        // These rows belong to a mesh profile that was left during the load.
        if (getActiveMeshProfileHistoryIdentityId('meshcore') !== profileIdentityId) return;
        const mapped = repairMeshcoreHydratedMessages(
          mapMeshcoreDbRowsToChatMessages(dbMsgs),
          meshcoreRoomServerIdsFromNodes(readMeshcoreNodes().values()),
          myNodeNumRef.current,
        );
        void persistMeshcoreMessageSenderRepairs(dbMsgs, mapped);
        setNodes((prev) => mergeStubNodesFromMeshcoreMessages(prev, mapped));
        setMessages((prev) => mergeMeshcoreDbHydrationWithLive(prev, mapped, opts));
      } catch (e) {
        console.warn(
          'mcL1329 [useMeshcoreRuntime] refreshMessagesFromDb error ' + errLikeToLogString(e),
        );
      }
    },
    [readMeshcoreNodes, resolveMeshcoreStoreIdentityId],
  );

  const meshcoreMessagesFromStore = useMessageStore((s) =>
    meshcoreIdentityId ? s.messages[meshcoreIdentityId] : undefined,
  );
  const latest_meshcoreMessagesFromStoreRef = useRef(meshcoreMessagesFromStore);
  latest_meshcoreMessagesFromStoreRef.current = meshcoreMessagesFromStore;
  const meshcoreNodesFromStore = useNodeStore((s) =>
    meshcoreIdentityId ? s.nodes[meshcoreIdentityId] : undefined,
  );
  const latest_meshcoreNodesFromStoreRef = useRef(meshcoreNodesFromStore);
  latest_meshcoreNodesFromStoreRef.current = meshcoreNodesFromStore;

  const resolvedMessages = useMemo(() => {
    if (!meshcoreIdentityId) return latest_messagesRef.current;
    const storeMessages = latest_meshcoreMessagesFromStoreRef.current;
    if (!storeMessages) return latest_messagesRef.current;
    const repairOpts = { selfNodeId: state.myNodeNum };
    const fromStore = meshcoreChatMessagesForDisplay(
      messageRecordsToChatMessages(Object.values(storeMessages)),
      repairOpts,
    );
    return fromStore.length > 0
      ? fromStore
      : meshcoreChatMessagesForDisplay(latest_messagesRef.current, repairOpts);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current runtime snapshots; original deps still drive recompute timing.
  }, [meshcoreIdentityId, messages, meshcoreMessagesFromStore, state.myNodeNum]);
  const latest_resolvedMessagesRef = useRef(resolvedMessages);
  latest_resolvedMessagesRef.current = resolvedMessages;
  const resolvedNodes = useMemo(() => {
    if (!meshcoreIdentityId) return latest_nodesRef.current;
    const storeNodes = latest_meshcoreNodesFromStoreRef.current;
    if (!storeNodes) return latest_nodesRef.current;
    const fromStore = nodeRecordBucketToMeshNodeMap(storeNodes);
    return fromStore.size > 0 ? fromStore : latest_nodesRef.current;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current runtime snapshots; original deps still drive recompute timing.
  }, [meshcoreIdentityId, nodes, meshcoreNodesFromStore]);
  const latest_resolvedNodesRef = useRef(resolvedNodes);
  latest_resolvedNodesRef.current = resolvedNodes;

  const anyMqttStatus = useMeshcoreMqttFeedStatusStore((s) =>
    aggregateMeshcoreMqttStatus(s.statuses),
  );
  useEffect(() => {
    const identityId = getIdentityIdForProtocol('meshcore') ?? meshcoreIdentityId;
    if (!identityId) return;
    setConnection(identityId, {
      status: state.status,
      connectionLoss: state.connectionLoss,
      serialNeedsReselect: state.serialNeedsReselect,
      plannedReboot: state.plannedReboot,
      myNodeNum: state.myNodeNum,
      connectionType: state.connectionType,
      reconnectAttempt: state.reconnectAttempt,
      lastDataReceivedAt: state.lastDataReceived ? new Date(state.lastDataReceived) : undefined,
      firmwareVersion: state.firmwareVersion,
      manufacturerModel: state.manufacturerModel,
      batteryPercent: state.batteryPercent,
      batteryCharging: state.batteryCharging,
      // Chat and every analyzer, as onStatus mirrors it; `mqttStatus` here is chat alone.
      mqttStatus: anyMqttStatus,
    });
  }, [meshcoreIdentityId, state, anyMqttStatus]);

  useEffect(() => {
    const active = ['connected', 'configured', 'stale', 'reconnecting'].includes(state.status);
    if (active) window.electronAPI.notifyDeviceConnected('meshcore', state.connectionType);
    else if (state.status === 'disconnected')
      window.electronAPI.notifyDeviceDisconnected('meshcore');
  }, [state.status, state.connectionType]);

  // Clear main's connection flag if this runtime unmounts while still "live"
  // (e.g. protocol disabled); status-driven notifyDeviceDisconnected alone would not run.
  useEffect(() => {
    return () => {
      window.electronAPI.notifyDeviceDisconnected('meshcore');
    };
  }, []);

  const scheduleMeshcoreDmAckPendingImpl = useCallback(
    (params: {
      identityId: IdentityId;
      ackKeyU32: number;
      estTimeoutMs: number;
      destNodeId?: number;
    }) => {
      const destNodeId = params.destNodeId;
      const outPathRaw = destNodeId != null ? outPathMapRef.current.get(destNodeId) : undefined;
      const hopsAway =
        destNodeId != null
          ? (getIdentityNode(meshcoreIdentityIdRef.current, destNodeId)?.hops_away ?? 0)
          : 0;
      const effectiveWaitMs = computeMeshcoreDmAckWaitMs(params.estTimeoutMs, hopsAway);
      console.debug(
        `[meshcoreDmAck] wait firmware=${params.estTimeoutMs} hops=${hopsAway} effective=${effectiveWaitMs}`,
      );
      armMeshcoreDmAckPending(
        { ...params, estTimeoutMs: effectiveWaitMs },
        {
          pendingAcks: pendingAcksRef.current,
          getSelfNodeId: () => myNodeNumRef.current,
          outPath: outPathRaw,
          hopsAway,
        },
      );
    },
    [],
  );

  useEffect(() => {
    setMeshcoreDmAckPendingImpl(scheduleMeshcoreDmAckPendingImpl);
    return () => setMeshcoreDmAckPendingImpl(null);
  }, [scheduleMeshcoreDmAckPendingImpl]);

  useEffect(() => {
    setMeshcorePubKeyRegistryRefSync(() => {
      copyMeshcorePubKeyRegistryToRefs(pubKeyMapRef.current, pubKeyPrefixMapRef.current);
    });
    return () => setMeshcorePubKeyRegistryRefSync(null);
  }, []);

  // Main reports the raw TCP socket's own 'close'/'error' event within milliseconds of the
  // real network failure (clean FIN or RST alike). Without this, TCP relied solely on the
  // passive stale/dead watchdog — which, unlike serial, doesn't exist for MeshCore's TCP
  // transport at all (see startMeshcoreSerialWatchdog), so a dropped TCP connection had no
  // automatic recovery path whatsoever. Mirrors the equivalent Meshtastic fix in
  // meshtasticTransportLossDetection.ts.
  // After getContacts burst is captured: mark dead + defer reconnect — do not sync-bump
  // setupGeneration via handleMeshcoreConnectionLost (that cancels initConn before configured).
  useEffect(() => {
    const latchTcpBridgeDeadForBurst = (source: 'ipc' | 'write'): void => {
      // Params are only written after a successful attachRfSession. Mid-first-connect peer FIN
      // (Neal: after getContacts) must still abort initConn — gate on the in-flight connect type too.
      const storedTcp = meshcoreConnectionParamsRef.current?.rfType === 'tcp';
      const connectingTcp = meshcoreConnectTypeRef.current === 'tcp';
      if (!storedTcp && !connectingTcp) return;
      // A write that fails as the user disconnects. Later commands would wait for that link.
      if (meshcoreExplicitDisconnectRef.current) return;
      meshcoreTcpBridgeDeadRef.current = true;
      meshcoreTcpSocketOpenRef.current = false;
      // Post-configure contacts dump: keep the configured session; do not reconnect-loop.
      if (meshcoreTcpContactsDumpInFlightRef.current) {
        setMeshcoreTcpOpenHopDeadAccepted(true);
        console.debug(
          source === 'write'
            ? '[useMeshcoreRuntime] TCP write-dead during post-configure contacts dump — keep configured'
            : '[useMeshcoreRuntime] TCP closed during post-configure contacts dump — keep configured',
        );
        return;
      }
      // Defer while this open can still finish from the contacts burst (!everConfigured covers
      // late IPC after premature deviceConfigured; !deviceConfigured covers mid-reconnect opens).
      const defer = shouldDeferMeshcoreTcpReconnectAfterBurst({
        burstCaptured: meshcoreTcpInitBurstCapturedRef.current,
        everConfigured: meshcoreEverConfiguredRef.current,
        deviceConfigured: meshcoreDeviceConfiguredRef.current,
        initConnInFlight: meshcoreInitConnInFlightRef.current,
      });
      // OpenHop-accepted dead bridge: flood advert / outbox / intentional OpenHop reopen
      // tcp.disconnect must not reconnect-loop (ipc or write). OpenHop user-TX reopen-in-flight
      // must also stay quiet (accepted cleared mid-open; FIN must not flash connectionLoss).
      const openHopAccepted = isMeshcoreTcpOpenHopDeadAccepted();
      const openHopUserTxReopen = meshcoreOpenHopUserTxReopenInFlightRef.current;
      if (defer) {
        meshcoreDeferredReconnectRef.current = true;
        // Latch OpenHop-accepted as soon as configured+deferred so flood advert cannot
        // write-dead→lost in the gap before connect() clears deferredReconnect.
        if (meshcoreDeviceConfiguredRef.current && meshcoreEverConfiguredRef.current) {
          setMeshcoreTcpOpenHopDeadAccepted(true);
        }
        console.debug(
          source === 'write'
            ? '[useMeshcoreRuntime] TCP write-dead after init burst — latch bridge dead, defer reconnect'
            : '[useMeshcoreRuntime] TCP closed after init burst — defer reconnect until configured',
        );
        return;
      }
      if (openHopAccepted || openHopUserTxReopen) {
        if (openHopUserTxReopen) {
          setMeshcoreTcpOpenHopDeadAccepted(true);
        }
        console.debug(
          openHopUserTxReopen
            ? source === 'write'
              ? '[useMeshcoreRuntime] TCP write-dead during OpenHop user-TX reopen — keep configured'
              : '[useMeshcoreRuntime] TCP closed during OpenHop user-TX reopen — keep configured'
            : source === 'write'
              ? '[useMeshcoreRuntime] TCP write-dead on OpenHop-accepted dead bridge — keep configured'
              : '[useMeshcoreRuntime] TCP closed on OpenHop-accepted dead bridge — keep configured',
        );
        return;
      }
      // Mid-session TCP death (not OpenHop-accepted): ipc/write own recovery. OpenHop accept
      // intentionally leaves a dead bridge — do not immediate-reconnect on accept.
      handleMeshcoreConnectionLostRef.current();
    };

    setMeshcoreTcpWriteDeadListener(() => {
      latchTcpBridgeDeadForBurst('write');
    });
    const unsub = window.electronAPI.meshcore.tcp.onDisconnected(() => {
      latchTcpBridgeDeadForBurst('ipc');
    });
    // A WebSocket companion's close is only noted here. It does not start a reconnect.
    const unsubWs = window.electronAPI.meshcore.ws.onDisconnected(() => {
      meshcoreTcpSocketOpenRef.current = false;
      setWebSocketClosed(true);
    });
    return () => {
      setMeshcoreTcpWriteDeadListener(null);
      unsub();
      unsubWs();
    };
  }, []);

  const latchExplicitDisconnect = useCallback(() => {
    const already = meshcoreExplicitDisconnectRef.current;
    meshcoreExplicitDisconnectRef.current = true;
    return !already;
  }, []);
  const clearExplicitDisconnectLatch = useCallback(() => {
    meshcoreExplicitDisconnectRef.current = false;
  }, []);

  const releaseSerialHoldRef = useRef<() => Promise<void>>(async () => {});
  releaseSerialHoldRef.current = async () => {
    // Another protocol takes the port. If only an older radio is on it, that is no reason to give up
    // the one in use, or the one the user has just picked.
    const hasLeftSerial = (): boolean => meshcoreConnectTypeRef.current !== 'serial';
    // Unless it is the app that closes that radio, to open it again.
    const reconnecting =
      meshcoreIsReconnectingRef.current &&
      meshcoreWaitingConnectRequestRef.current !== meshcoreConnectRequestRef.current;
    const connectRequest = meshcoreConnectRequestRef.current;
    const closed = await connectionDriver.runQueuedDisconnects('meshcore');
    // The user can pick another radio during each of these waits.
    const keepsSession = (): boolean =>
      (closed && !reconnecting) ||
      hasLeftSerial() ||
      meshcoreConnectRequestRef.current !== connectRequest;
    if (!keepsSession()) latchExplicitDisconnect();
    await releasePublishedSerialOpenHold('meshcore');
    if (keepsSession()) return;
    await finalizeDriverDisconnect({ disconnectDriver: true });
  };

  useEffect(() => {
    registerMeshcoreSerialDisconnectTarget({
      isSerialConnected: () =>
        getSerialOpenHold('meshcore') != null ||
        (meshcoreConnectionParamsRef.current?.rfType === 'serial' && connRef.current != null),
      getOpenSerialPort: () => {
        const fromParams = meshcoreConnectionParamsRef.current?.serialPort ?? null;
        if (fromParams) return fromParams;
        return (
          getSerialPortFromMeshcoreConnection(connRef.current) ?? getSerialOpenHold('meshcore')
        );
      },
      onDisconnected: () => handleMeshcoreConnectionLostRef.current(),
      releaseHold: () => releaseSerialHoldRef.current(),
      keepsLastPort: () =>
        meshcoreConnectionParamsRef.current?.rfType === 'serial' &&
        !meshcoreExplicitDisconnectRef.current,
    });
    return () => registerMeshcoreSerialDisconnectTarget(null);
  }, []);

  useEffect(() => {
    registerMeshcoreSession({
      connect,
      prepareRfConnect,
      attachRfSession,
      handleRfConnectFailure,
      finalizeDriverDisconnect,
      latchExplicitDisconnect,
      clearExplicitDisconnectLatch,
      connectAutomatic,
      getDestinationPubKey: (nodeId) => pubKeyMapRef.current.get(nodeId),
      getSelfName: (nodeId) => {
        const self = selfInfoRef.current;
        return self && nodeId > 0 && pubkeyToNodeId(self.publicKey) === nodeId
          ? self.name
          : undefined;
      },
      ensureTcpLiveForUserTx,
      runMeshcoreUserTxWithLiveTcp,
      isOpenHopReopening: () => meshcoreOpenHopUserTxReopenInFlightRef.current,
    });
    return () => registerMeshcoreSession(null);
  }, [
    connect,
    prepareRfConnect,
    attachRfSession,
    handleRfConnectFailure,
    finalizeDriverDisconnect,
    latchExplicitDisconnect,
    clearExplicitDisconnectLatch,
    connectAutomatic,
    ensureTcpLiveForUserTx,
    runMeshcoreUserTxWithLiveTcp,
  ]);

  useEffect(() => {
    registerMeshcoreContactsFullOffloadRunner(async (confirmFull) => {
      let full = false;
      const removedFromRadio = await offloadContactsFromRadio({
        confirmFull: (onRadioCount, complete) => (full = confirmFull(onRadioCount, complete)),
      });
      if (!full) return undefined;
      try {
        await refreshContacts();
      } catch (e) {
        console.warn(
          'mcL1330 [useMeshcoreRuntime] refreshContacts after contacts-full offload failed ' +
            errLikeToLogString(e),
        );
        pushAppToast(i18n.t('radioPanel.offloadReconcileRefreshFailed'), 'error');
        // Latch/debounce ownership stays with runContactsFullOffload (zero removals keep latch).
        return removedFromRadio;
      }
      pushAppToast(i18n.t('radioPanel.offloadedContacts', { count: removedFromRadio }), 'success');
      return removedFromRadio;
    });
    return () => registerMeshcoreContactsFullOffloadRunner(null);
  }, [offloadContactsFromRadio, refreshContacts]);

  return useMemo(
    () => ({
      state,
      nodes: latest_resolvedNodesRef.current,
      messages: latest_resolvedMessagesRef.current,
      channels: latest_channelsRef.current,
      /** Owns `channels` across disconnect for Chat remap / unread chips. */
      channelListNodeId,
      restoredChatChannels,
      restoredChannelKeyByIndex,
      channelDumpReady,
      channelDumpComplete,
      channelDumpSendReady,
      selfInfo,
      meshcoreLocalStats:
        getIdentityNode(meshcoreIdentityIdRef.current, myNodeNumRef.current)
          ?.meshcore_local_stats ?? null,
      isRadioLinkClosed,
      connect,
      disconnect,
      onPowerSuspend,
      onPowerResume,
      prepareRfConnect,
      attachRfSession,
      handleRfConnectFailure,
      finalizeDriverDisconnect,
      sendMessage,
      sendAdvert,
      sendZeroHopAdvert,
      applyMeshcoreFloodScopeHashtag,
      applyMeshcoreDefaultFloodScope,
      applyMeshcorePathHashMode,
      syncClock,
      refreshContacts,
      syncRadioChats,
      reboot,
      companionCli,
      companionRemote,
      telemetryPush,
      deleteNode,
      forgetContactAdvert,
      cancelPendingDmAck,
      clearAllRepeaters,
      clearAllRooms,
      clearAllMeshcoreContacts,
      offloadContactsFromRadio,
      setOwner,
      traceRoute,
      traceRouteOutcome,
      meshcoreCanPingTrace,
      repeaterAdminRouting: { resolveHopsAway: resolveAdminHopsForNode },
      meshcorePingRouteReadyEpoch,
      requestRepeaterStatus,
      requestTelemetry,
      requestNeighbors,
      importContacts,
      importContactFromQr,
      toggleManualAddContacts,
      setMeshcoreChannel,
      deleteMeshcoreChannel,
      deviceLogs: latest_deviceLogsRef.current,
      rawPackets: latest_rawPacketsRef.current,
      clearRawPackets,
      meshcoreTraceResults: latest_meshcoreTraceResultsRef.current,
      meshcoreNodeStatus: latest_meshcoreNodeStatusRef.current,
      meshcoreStatusErrors,
      meshcoreNodeTelemetry: latest_meshcoreNodeTelemetryRef.current,
      meshcoreTelemetryErrors,
      meshcorePingErrors,
      meshcoreRepeaterRpcPending,
      meshcoreNeighbors: latest_meshcoreNeighborsRef.current,
      meshcoreNeighborErrors,
      meshcoreOwnerInfo: latest_meshcoreOwnerInfoRef.current,
      requestNodeOwnerInfo,
      meshcoreAnonBasic: latest_meshcoreAnonBasicRef.current,
      requestNodeAnonBasic,
      queryAnonRegions,
      meshcoreCliHistories: latest_meshcoreCliHistoriesRef.current,
      meshcoreCliErrors,
      sendRepeaterCliCommand,
      loginRoom,
      loginRoomWithSaved,
      loginAllSavedRooms,
      cancelRoomLogin,
      leaveRoom,
      sendRoomPost,
      sendRoomAdminCliCommand,
      clearCliHistory,
      manualAddContacts,
      mqttStatus,
      mqttConnectionLoss,
      waitingMessagesCount,
      waitingMessagesSyncActive,
      waitingMessagesSyncProgress,
      waitingMessagesSilentDrainActive,
      waitingMessagesDrainDeferred,
      selfNodeId: state.myNodeNum,
      identityId: meshcoreIdentityId,
      getNodes,
      getFullNodeLabel,
      getPickerStyleNodeLabel,
      traceRouteResults: new Map(
        Array.from(latest_meshcoreTraceResultsRef.current.entries()).map(([id, res]) => [
          id,
          { route: res.pathHashes, from: id, timestamp: Date.now() },
        ]),
      ),
      queueStatus,
      neighborInfo: new Map<number, unknown>(),
      waypoints: [] as unknown[],
      telemetry: latest_telemetryRef.current,
      signalTelemetry: latest_signalTelemetryRef.current,
      environmentTelemetry: latest_environmentTelemetryRef.current,
      channelConfigs: [] as unknown[],
      moduleConfigs: {},
      deviceOwner: selfInfo ? { longName: selfInfo.name, shortName: '', isLicensed: false } : null,
      ourPosition,
      gpsLoading: false,
      telemetryEnabled: null,
      sendReaction,
      requestPosition: noopAsync,
      setNodeFavorited,
      shutdown: noopAsync,
      factoryReset: noopAsync,
      resetNodeDb: noopAsync,
      commitConfig: noopAsync,
      setConfig: noopAsync,
      setDeviceChannel: noopAsync,
      clearChannel: noopAsync,
      rebootOta: noopAsync,
      enterDfuMode: noopAsync,
      factoryResetConfig: noopAsync,
      sendWaypoint: noopAsync,
      deleteWaypoint: noopAsync,
      setModuleConfig: noopAsync,
      setCannedMessages: noopAsync,
      requestRefresh,
      refreshOurPosition: refreshOurPositionNoop,
      sendPositionToDevice: sendPositionToDeviceMeshCore,
      updateGpsInterval: noopVoid,
      refreshNodesFromDb,
      refreshMessagesFromDb,
      connectAutomatic,
      telemetryDeviceUpdateInterval: undefined as number | undefined,
      setRadioParams,
      setRadioParamsWithToken,
      captureMeshcoreRadioWriteToken,
      isMeshcoreRadioWriteTokenCurrent,
      getCurrentMeshcoreRadioParams,
      meshcoreContactsForTelemetry: latest_meshcoreContactsForTelemetryRef.current,
      meshcoreRadioContactsLoaded,
      meshcorePubKeyHexByNodeId: latest_meshcorePubKeyHexByNodeIdRef.current,
      meshcoreAutoadd,
      applyMeshcoreContactAutoAdd,
      refreshMeshcoreAutoaddFromDevice,
      applyMeshcoreTelemetryPrivacyPolicy,
      // MeshCore new methods
      getDeviceTime,
      syncDeviceTime,
      getDeviceInfo,
      importContact,
      exportContact,
      shareContact,
      setContactPath,
      resetContactPath,
      getRadioStats,
      getPacketStats,
      sendChannelData,
      signData,
      exportPrivateKey,
      importPrivateKey,
      exportDeviceBackup,
      importDeviceBackup,
      ensureMeshcoreMqttIdentity,
      getWaitingMessages,
      syncWaitingMessages,
      syncNextMessage,
      getRemoteAdminKeyForNode,
      setRemoteAdminKeyForNode,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current runtime snapshots; original deps still drive recompute timing.
    [
      state,
      resolvedNodes,
      resolvedMessages,
      channels,
      channelListNodeId,
      restoredChatChannels,
      restoredChannelKeyByIndex,
      channelDumpReady,
      channelDumpComplete,
      channelDumpSendReady,
      selfInfo,
      meshcoreIdentityId,
      isRadioLinkClosed,
      connect,
      disconnect,
      onPowerSuspend,
      onPowerResume,
      prepareRfConnect,
      attachRfSession,
      handleRfConnectFailure,
      finalizeDriverDisconnect,
      sendMessage,
      getNodes,
      getFullNodeLabel,
      getPickerStyleNodeLabel,
      refreshNodesFromDb,
      refreshMessagesFromDb,
      sendAdvert,
      sendZeroHopAdvert,
      applyMeshcoreFloodScopeHashtag,
      applyMeshcoreDefaultFloodScope,
      applyMeshcorePathHashMode,
      syncClock,
      refreshContacts,
      syncRadioChats,
      reboot,
      companionCli,
      companionRemote,
      telemetryPush,
      deleteNode,
      forgetContactAdvert,
      cancelPendingDmAck,
      clearAllRepeaters,
      clearAllRooms,
      clearAllMeshcoreContacts,
      offloadContactsFromRadio,
      setOwner,
      traceRoute,
      traceRouteOutcome,
      meshcoreCanPingTrace,
      resolveAdminHopsForNode,
      meshcorePingRouteReadyEpoch,
      requestRepeaterStatus,
      requestTelemetry,
      requestNeighbors,
      importContacts,
      importContactFromQr,
      toggleManualAddContacts,
      setMeshcoreChannel,
      deleteMeshcoreChannel,
      deviceLogs,
      rawPackets,
      clearRawPackets,
      meshcoreTraceResults,
      meshcoreNodeStatus,
      meshcoreStatusErrors,
      meshcoreNodeTelemetry,
      meshcoreTelemetryErrors,
      meshcorePingErrors,
      meshcoreRepeaterRpcPending,
      meshcoreNeighbors,
      meshcoreNeighborErrors,
      meshcoreOwnerInfo,
      requestNodeOwnerInfo,
      meshcoreAnonBasic,
      requestNodeAnonBasic,
      queryAnonRegions,
      meshcoreCliHistories,
      meshcoreCliErrors,
      sendRepeaterCliCommand,
      loginRoom,
      loginRoomWithSaved,
      loginAllSavedRooms,
      cancelRoomLogin,
      leaveRoom,
      sendRoomPost,
      sendRoomAdminCliCommand,
      clearCliHistory,
      manualAddContacts,
      mqttStatus,
      mqttConnectionLoss,
      waitingMessagesCount,
      waitingMessagesSyncActive,
      waitingMessagesSyncProgress,
      waitingMessagesSilentDrainActive,
      waitingMessagesDrainDeferred,
      queueStatus,
      telemetry,
      signalTelemetry,
      environmentTelemetry,
      ourPosition,
      sendReaction,
      setNodeFavorited,
      requestRefresh,
      refreshOurPositionNoop,
      sendPositionToDeviceMeshCore,
      noopVoid,
      noopAsync,
      connectAutomatic,
      setRadioParams,
      setRadioParamsWithToken,
      captureMeshcoreRadioWriteToken,
      isMeshcoreRadioWriteTokenCurrent,
      getCurrentMeshcoreRadioParams,
      meshcoreContactsForTelemetry,
      meshcoreRadioContactsLoaded,
      meshcorePubKeyHexByNodeId,
      meshcoreAutoadd,
      applyMeshcoreContactAutoAdd,
      refreshMeshcoreAutoaddFromDevice,
      applyMeshcoreTelemetryPrivacyPolicy,
      // MeshCore new methods
      getDeviceTime,
      syncDeviceTime,
      getDeviceInfo,
      importContact,
      exportContact,
      shareContact,
      setContactPath,
      resetContactPath,
      getRadioStats,
      getPacketStats,
      sendChannelData,
      signData,
      exportPrivateKey,
      importPrivateKey,
      exportDeviceBackup,
      importDeviceBackup,
      ensureMeshcoreMqttIdentity,
      getWaitingMessages,
      syncWaitingMessages,
      syncNextMessage,
      getRemoteAdminKeyForNode,
      setRemoteAdminKeyForNode,
    ],
  );
}

export type MeshcoreRuntime = ReturnType<typeof useMeshcoreRuntime>;
