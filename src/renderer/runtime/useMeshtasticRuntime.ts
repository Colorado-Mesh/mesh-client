/* eslint-disable react-hooks/refs, react-hooks/set-state-in-effect, react-hooks/purity, @typescript-eslint/no-confusing-void-expression */
import { create, type DescMessage, toBinary } from '@bufbuild/protobuf';
import type { MeshDevice } from '@meshtastic/core';
import {
  Admin,
  CannedMessages,
  Channel as ProtobufChannel,
  Config,
  Mesh,
  Portnums,
} from '@meshtastic/protobufs';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

import {
  getStoreForwardHistoryProfile,
  isShareMyLocationEnabled,
} from '@/renderer/lib/appSettingsStorage';
import { requestChatOutboxDrain } from '@/renderer/lib/chatOutboxDrain';
import { CHAT_SEND_ERROR_MQTT_ORIGIN_REACTION_KEY } from '@/renderer/lib/chatSendErrorI18n';
import { getConnectedMeshcoreBleMac } from '@/renderer/lib/connectedMeshcoreBleMac';
import { setDebugSnapshotMeshtasticContext } from '@/renderer/lib/debugSnapshotMeshtasticContext';
import { isDeviceChooserCancel } from '@/renderer/lib/deviceChooserCancel';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { canTransmitLocation } from '@/renderer/lib/locationTransmit';
import { shouldSuppressMeshtasticNodeHear } from '@/renderer/lib/meshcoreBleMacMeshtasticNodeId';
import {
  capAndDedupeMeshNeighbors,
  capNeighborInfoReporterMap,
} from '@/renderer/lib/meshNeighborLimits';
import {
  getActiveMeshProfileHistoryIdentityId,
  meshtasticDbIdentityId,
} from '@/renderer/lib/meshProfiles/meshProfileHistoryIdentity';
import {
  MESH_PROFILE_HISTORY_IDENTITY_EVENT,
  type MeshProfileHistoryIdentityDetail,
} from '@/renderer/lib/meshProfiles/meshProfileSwitchTeardown';
import {
  attachConfigureFailureAction,
  isMeshtasticAttachSupersededError,
  MESHTASTIC_ATTACH_SUPERSEDED_MESSAGE,
  releaseMeshtasticOpen,
} from '@/renderer/lib/meshtastic/meshtasticAttachSuperseded';
import {
  clearMeshtasticLockdownStatus,
  encodeMeshtasticLockdownAuth,
  type MeshtasticLockdownAuthRequest,
} from '@/renderer/lib/meshtastic/meshtasticLockdown';
import {
  buildStoreForwardHistoryToRadioBytes,
  clearSfHistoryFetch,
  getLastSfHistoryFetchMs,
  MQTT_RECONNECT_BACKLOG_MS,
  mqttMessageTreatAsHistory,
  recordSfHistoryFetch,
  registerSfHistoryWirePacket,
  releaseStoreForwardHistoryRequest,
  reserveStoreForwardHistoryRequest,
  resolveAutoStoreForwardHistoryWindowMinutes,
  resolveStoreForwardHistoryTuning,
  resolveStoreForwardServerFromObservedPackets,
  SF_MANUAL_HISTORY_MESSAGE_CAP,
  shouldAutoRequestStoreForwardHistoryOnHeartbeat,
  writeToRadioWithoutQueue,
} from '@/renderer/lib/meshtasticBacklogUtils';
import {
  getOwnNodeHistorySnapshot,
  hydrateLastRfSelfNodeIdFromAppSettings,
  loadPersistedLastRfSelfNodeId,
  meshtasticMqttOwnNodeIds,
  mqttOnlyIdentitySource,
  ownNodeNumsForPublicKey,
  resolveMeshtasticOutboundFromNodeId,
  resolveMqttOnlyFromNodeId,
  shouldAdoptHydratedLastRfSelfNodeId,
} from '@/renderer/lib/meshtasticMqttIdentity';
import {
  buildMeshtasticMqttOnlyChannelState,
  loadMeshtasticMqttManualChannelPsks,
  meshtasticMqttChannelKeyEntries,
  meshtasticMqttChannelKeyEntriesFromManual,
  meshtasticOwnMqttPublishPlan,
  resolveMeshtasticMqttPublishFieldsForChannel,
  type ResolveMeshtasticMqttPublishOptions,
} from '@/renderer/lib/meshtasticMqttPublish';
import { readMeshtasticMqttSettingsFromStorage } from '@/renderer/lib/meshtasticMqttSettingsStorage';
import {
  buildLocalAddContactToRadioBytes,
  canBuildMeshtasticSharedContact,
} from '@/renderer/lib/meshtasticSharedContact';
import { BLE_ADAPTER_LEASE_RELEASED_EVENT } from '@/renderer/lib/reticulum/reticulumBleAdapterLease';
import { getReticulumBleBondDesyncActive } from '@/renderer/lib/reticulum/reticulumBleBondDesync';
import {
  environmentReadingFromNodePatch,
  takeEnvironmentNodeUpdateMarker,
} from '@/shared/environmentTelemetry';
import {
  meshtasticDeviceRoleFromConfigSlice,
  resolveAppliedMeshtasticDeviceRole,
} from '@/shared/meshtasticAppliedDeviceRole';
import {
  type ApplyChannelSetResult,
  channelNameExists,
  countFreeChannelSlots,
  findNextFreeChannelSlot,
} from '@/shared/meshtasticChannelApply';
import { markDeleteActiveMqttIdentityError } from '@/shared/meshtasticDeleteNodeError';
import { assertMeshtasticLongNameValid } from '@/shared/meshtasticLongNameLimits';
import { assertMeshtasticShortNameValid } from '@/shared/meshtasticShortNameLimits';
import {
  MESHTASTIC_CHANNEL_ROLE,
  type MeshtasticLoraConfig,
  type ParsedChannelSet,
} from '@/shared/meshtasticUrlEncoder';
import { isStoredMqttVirtualNodeId, randomMqttVirtualNodeId } from '@/shared/mqttVirtualNodeId';

import {
  formatMeshtasticNodeId,
  meshtasticShortNameAfterClearingDefault,
  preferNonEmptyTrimmedString,
} from '../../shared/nodeNameUtils';
import {
  MESHTASTIC_TAPBACK_DATA_EMOJI_FLAG,
  meshtasticWireUint32AllowZero,
  sanitizeUnicodeReactionScalar,
} from '../../shared/reactionEmoji';
import { pushAppToast } from '../components/Toast';
import {
  getAppSettingsRaw,
  mergeAppSetting,
  mergeAppSettingsPartial,
} from '../lib/appSettingsStorage';
import {
  createBleReconnectExhaustLatch,
  prepareNobleYieldReleasedReconnectNudge,
  shouldSkipBleReconnectAfterExhaustion,
} from '../lib/bleReconnectExhaustLatch';
import { verifyGattRfLink } from '../lib/bleReconnectHelper';
import {
  buildMeshtasticChannelKeyByIndex,
  withMeshtasticChannelIdentity,
} from '../lib/channelIdentity';
import { MAX_IN_MEMORY_CHAT_MESSAGES, trimChatMessagesToMax } from '../lib/chatInMemoryBuffer';
import { nextChatReceivedAt } from '../lib/chatReceiveOrder';
import {
  getBlePeripheralIdFromMeshTransport,
  getSerialPortFromMeshTransport,
  safeDisconnect,
} from '../lib/connection';
import { validateCoords } from '../lib/coordUtils';
import { createMeshtasticDeviceBackupBridge } from '../lib/deviceBackup/meshtasticDeviceBackupBridge';
import {
  getMergedNodesForForeignLoraDiagnostics,
  getMeshcoreDiagnosticsSelfNodeId,
} from '../lib/diagnosticsNodesRef';
import { connectionDriver } from '../lib/drivers/ConnectionDriver';
import { matchForeignLoraFromMeshtasticLog } from '../lib/foreignLoraDetection';
import type { OurPosition } from '../lib/gpsSource';
import {
  isLowAccuracyPosition,
  readGpsRefreshIntervalSecs,
  readStoredStaticGps,
  resolveOurPosition,
  subscribeStaticGpsChanged,
} from '../lib/gpsSource';
import {
  hydrateMeshtasticMessagesFromDb,
  replaceNodesMapInIdentityStore,
  syncNodesMapToIdentityStore,
} from '../lib/hydrateIdentityStoresFromDb';
import i18n from '../lib/i18n';
import { getIdentityIdForProtocol, getIdentityIdForProtocolClear } from '../lib/identityByProtocol';
import { sameIdentityRefreshSession } from '../lib/identityHydrationCoordinator';
import {
  getIdentityChatMessages,
  getIdentityNode,
  getIdentityNodeMap,
} from '../lib/identityStoreReads';
import { commitNodeRecordNow, discardNodeWrites } from '../lib/ingest/coalescedNodeWrites';
import type { MeshtasticIngestSession } from '../lib/ingest/meshtasticIngest';
import { loadLastChannelLayout, saveLastChannelLayout } from '../lib/lastChannelLayoutStorage';
import { rehydrateMeshtasticConnectionParamsFromStorage } from '../lib/lastConnectionStorage';
import { isLoraSenderBlocked } from '../lib/loraBlocklist';
import { runLoraRfReconnectAttempt } from '../lib/loraRfReconnectAttempt';
import { meshtasticTransportParams } from '../lib/meshIdentityBridge';
import {
  MESHTASTIC_PRIMARY_CHANNEL,
  toMeshtasticChannelNumber,
} from '../lib/meshtastic/meshtasticChannelNumber';
import { resolveMeshtasticModuleConfigs } from '../lib/meshtastic/meshtasticConfigApply';
import { setMeshtasticRemoteConfigTarget } from '../lib/meshtastic/meshtasticConfigIngressGuard';
import { setMeshtasticConfigurePhase } from '../lib/meshtastic/meshtasticConfigurePhase';
import { configureMeshtasticDeviceWithRetry } from '../lib/meshtastic/meshtasticConfigureRetry';
import {
  MESHTASTIC_FEED_PRESENCE_INTERVAL_MS,
  publishMeshtasticFeedPresence,
} from '../lib/meshtastic/meshtasticFeedPresence';
import {
  buildSetFixedPositionAdminBytes,
  meshtasticFirmwareSupportsSetFixedPosition,
} from '../lib/meshtastic/meshtasticFixedPosition';
import {
  applyMeshtasticBroadcastTransportStatus,
  isMeshtasticBroadcastDestination,
  markMeshtasticBroadcastPending,
} from '../lib/meshtastic/meshtasticHeardRepeat';
import { formatMeshtasticLinkStats } from '../lib/meshtastic/meshtasticLinkStats';
import { meshtasticLoraConfigToProtobuf } from '../lib/meshtastic/meshtasticLocalLoraConfig';
import type {
  HeardMeshBeacon,
  ModulePortEvent,
  NodeStatusEntry,
  PaxCounterPoint,
} from '../lib/meshtastic/meshtasticModuleEvents';
import { createDebouncedMqttChannelKeysPush } from '../lib/meshtastic/meshtasticMqttChannelKeysDebounce';
import {
  isMeshtasticMqttThirdPartyDm,
  normalizeMeshtasticMqttChatMessage,
} from '../lib/meshtastic/meshtasticMqttChatNormalize';
import { MeshtasticMqttClientProxyBridge } from '../lib/meshtastic/meshtasticMqttClientProxy';
import {
  isMeshtasticMqttProxyActive,
  mqttSettingsFromMeshtasticModuleConfig,
} from '../lib/meshtastic/meshtasticMqttModuleSettings';
import {
  meshtasticMqttTopicPrefixesDiverge,
  meshtasticRadioMqttRootFromModuleConfigs,
  overlayMeshtasticMqttTopicPrefixForRadio,
} from '../lib/meshtastic/meshtasticMqttTopicPrefixOverlay';
import {
  beginMeshtasticNonChatOutbound,
  endMeshtasticNonChatOutbound,
  registerMeshtasticNonChatWirePacketId,
} from '../lib/meshtastic/meshtasticOutboundCoordination';
import { createMeshtasticPostConfigureSilenceTracker } from '../lib/meshtastic/meshtasticPostConfigureSilence';
import {
  attachMeshtasticRuntimeWireEffects,
  type MeshtasticRuntimeWireEffectsDeps,
} from '../lib/meshtastic/meshtasticRuntimeWireEffects';
import { normalizeWaypointGeofenceForWire } from '../lib/meshtastic/meshtasticWaypointGeofence';
import {
  meshtasticXmodemDownload,
  meshtasticXmodemUpload,
} from '../lib/meshtastic/meshtasticXmodemTransfer';
import {
  isPlaceholderChannelList,
  resolveMeshtasticChannels,
} from '../lib/meshtastic/resolveMeshtasticChannels';
import { setRemoteAdminReadsActive } from '../lib/meshtasticBacklogUtils';
import { setMeshtasticConnectedMyNodeNum } from '../lib/meshtasticConnectedNodeRef';
import {
  loadMeshtasticMessagesFromDb,
  loadMeshtasticNodeMapFromDb,
  mergeMeshtasticDbHydrationWithLive,
} from '../lib/meshtasticDbCacheHydration';
import {
  isMeshtasticMqttOnlyChannelDump,
  shouldPersistMeshtasticLastChannelLayout,
} from '../lib/meshtasticLastChannelLayoutPersist';
import {
  findMeshtasticCrossTransportDuplicate,
  findMeshtasticStoreForwardDuplicate,
  mapMeshtasticCrossTransportUpgrade,
  meshtasticPacketDedupKey,
  meshtasticPacketIdsEqual,
  meshtasticStoreForwardContentMatch,
  normalizeMeshtasticPacketId,
} from '../lib/meshtasticMessageDedup';
import { shouldIngestMeshtasticMqttLive } from '../lib/meshtasticMqttLiveIngest';
import {
  createSerialTaskQueue,
  MeshtasticRemoteAdminClient,
  normalizeRemoteAdminError,
  type RemoteAdminSessionStatus,
  remoteConfigLoadingWatchdogMsForRoute,
  resolveMeshtasticDestPublicKeyBytes,
} from '../lib/meshtasticRemoteAdmin';
import {
  getMeshtasticRemoteAdminKeyForNode,
  isValidMeshtasticAdminKeyBase64,
  MESHTASTIC_REMOTE_ADMIN_KEY_SETTING_PREFIX,
  readMeshtasticRemoteAdminKeyMap,
  setMeshtasticRemoteAdminKeyForNode,
} from '../lib/meshtasticRemoteAdminKeyStorage';
import {
  fetchMeshtasticRemoteConfigChannelsTail,
  fetchMeshtasticRemoteConfigModules,
  fetchMeshtasticRemoteConfigOwner,
  fetchMeshtasticRemoteConfigSecurity,
  fetchMeshtasticRemoteConfigSnapshotRadio,
  mergeMeshtasticRemoteConfigSnapshots,
} from '../lib/meshtasticRemoteAdminSnapshot';
import { mergeMeshtasticTraceRouteIntoResultsMap } from '../lib/meshtasticTraceRouteLookupKeys';
import { consumeMqttUserDisconnect } from '../lib/mqttDisconnectIntent';
import { publishOurPositionReference } from '../lib/ourPositionReference';
import { parseStoredJson } from '../lib/parseStoredJson';
import {
  consumeProtocolSerialAutoConnectOpenGuard,
  isProtocolRfAutoConnectCancelled,
  isProtocolSerialAutoConnectOpenRejected,
  resetProtocolRfAutoConnectCancel,
} from '../lib/protocolRfAutoConnectGate';
import { MESHTASTIC_CAPABILITIES } from '../lib/radio/BaseRadioProvider';
import { clearRadioSelfPosition, readRadioSelfPosition } from '../lib/radioSelfPosition';
import type { MeshtasticRawPacketEntry } from '../lib/rawPacketLogConstants';
import { reactionGlyphFromPicker } from '../lib/reactions';
import { useRelayCoverageStore } from '../lib/relayCoverage/relayCoverageStore';
import { enrichMeshtasticReplyPreviews, resolveMeshtasticWireReplyId } from '../lib/replyPreview';
import { rfConnectionTransportOpts } from '../lib/rfConnectionTypes';
import { createRfReconnectController } from '../lib/rfReconnectController';
import { shouldPreferStaticOverDeviceGps } from '../lib/savedLocations';
import { isSerialPostWakeUntrusted, noteSerialDeliveryFailure } from '../lib/serialDeliveryHealth';
import {
  beginSerialPostWakeUntrustedWindow,
  runSerialDeliveryProbe,
  serialDeadThresholdMs,
} from '../lib/serialDeliveryProbe';
import { registerMeshtasticSerialDisconnectTarget } from '../lib/serialDisconnectRouter';
import {
  captureSerialIdentityForRediscovery,
  startSerialBackoffNudge,
  startSerialRediscovery,
} from '../lib/serialPortAutoRediscovery';
import {
  forgetLostSerialPort,
  getSerialOpenHold,
  releasePublishedSerialOpenHold,
} from '../lib/serialPortClaim';
import {
  escalateSerialReconnectExhaustion,
  SERIAL_DEAD_THRESHOLD_MS,
  SERIAL_STALE_THRESHOLD_MS,
} from '../lib/serialPortRecovery';
import {
  isSerialPortTakenError,
  loadLastSerialPortId,
  persistSerialPortIdentity,
} from '../lib/serialPortSignature';
import { MAX_OUTBOUND_TEMP_ID_ENTRIES, setWithMaxSize } from '../lib/sessionMemoryCaps';
import {
  clearMeshtasticOutboundTempId,
  registerMeshtasticSession,
  resolveMeshtasticOutboundStoreKey,
  trackMeshtasticOutboundTempId,
} from '../lib/sessions/meshtasticSession';
import { getStoredMeshProtocol } from '../lib/storedMeshProtocol';
import {
  chatMessageToMessageRecord,
  meshNodeToNodeRecord,
  messageRecordsToChatMessages,
  messageRecordToChatMessage,
  neighborInfoEventsToRecordMap,
  nodeRecordBucketToMeshNodeMap,
  traceRouteEventsToResultsMap,
  waypointEventsToMeshWaypointMap,
} from '../lib/storeRecordAdapters';
import { relayMeshtasticChatToTak } from '../lib/tak/takChannelRelay';
import {
  MESHTASTIC_MQTT_CHANNEL_KEYS_DEBOUNCE_MS,
  MESHTASTIC_PACKET_DEDUP_FALLBACK_MAX_ENTRIES,
  MESHTASTIC_PACKET_DEDUP_TTL_MS,
  MESHTASTIC_POST_REBOOT_RECONNECT_DELAY_MS,
  RF_SERIAL_OPEN_RETRY_DELAY_MS,
} from '../lib/timeConstants';
import { TransportManager } from '../lib/transport/TransportManager';
import type { StatusUpdateEvent } from '../lib/transport/types';
import type {
  ChatMessage,
  ConnectionType,
  DeviceState,
  EnvironmentTelemetryPoint,
  MeshNeighbor,
  MeshNode,
  MeshtasticRemoteConfigSnapshot,
  MeshWaypoint,
  MQTTStatus,
  NeighborInfoRecord,
  RemoteAdminStatus,
  RemoteConfigChannelsTailStatus,
  TelemetryPoint,
} from '../lib/types';
import { setConnection, useConnectionStore } from '../stores/connectionStore';
import { useDeviceStore } from '../stores/deviceStore';
import { useDiagnosticsStore } from '../stores/diagnosticsStore';
import {
  recordEnvironmentReading,
  subscribeEnvironmentHistoryCleared,
} from '../stores/environmentTelemetryStore';
import { useMeshBeaconStore } from '../stores/meshBeaconStore';
import {
  isMeshtasticMqttUplinkAvailable,
  useMeshtasticMqttFeedStatusStore,
} from '../stores/meshtasticMqttFeedStatusStore';
import {
  addMessage,
  renameMessageId,
  updateMessageMqttStatus,
  updateMessageStatus,
  upsertMessage,
  useMessageStore,
} from '../stores/messageStore';
import { mirrorMqttStatusForProtocol } from '../stores/mqttConnectionMirror';
import {
  patchNodeFavorited,
  removeNode,
  upsertNeighborInfo,
  upsertNodeRecord,
  useNodeStore,
} from '../stores/nodeStore';
import { usePositionHistoryStore } from '../stores/positionHistoryStore';

type CannedMessageConfigType = Parameters<MeshDevice['setCannedMessages']>[0];
type PositionType = Parameters<MeshDevice['setPosition']>[0];
type RemoteConfigRoute = 'radio' | 'channelsTail' | 'owner' | 'security' | 'modules';

const meshtasticChannelProtobuf = ProtobufChannel as unknown as {
  readonly ChannelSchema: DescMessage;
  readonly ChannelSettingsSchema: DescMessage;
  readonly ModuleSettingsSchema: DescMessage;
  readonly Channel_Role: { readonly DISABLED: number };
};
const meshtasticMeshProtobuf = Mesh as unknown as {
  readonly UserSchema: DescMessage;
  readonly WaypointSchema: DescMessage;
  readonly BoundingBoxSchema: DescMessage;
  readonly PositionSchema: DescMessage;
};
const meshtasticCannedMessagesProtobuf = CannedMessages as unknown as {
  readonly CannedMessageModuleConfigSchema: DescMessage;
};
const meshtasticPortnums = Portnums as unknown as {
  readonly PortNum: { readonly ADMIN_APP: number };
};

function createMeshtasticMessage(schema: DescMessage, value: Record<string, unknown>): unknown {
  // @meshtastic/protobufs schema namespaces lose their generated type parameters through
  // the JSR package export; this is the single boundary where the SDK parameter type is restored.
  return create(schema, value);
}

const BROADCAST_ADDR = 0xffffffff;

// ─── Connection watchdog thresholds (per transport) ────────────────
const BLE_STALE_THRESHOLD_MS = 90_000; // 90s — show warning
const BLE_DEAD_THRESHOLD_MS = 180_000; // 3min — trigger reconnect
// SERIAL_STALE_THRESHOLD_MS / SERIAL_DEAD_THRESHOLD_MS imported from serialPortRecovery
// HTTP: align closer to BLE thresholds so WiFi behaves similarly for staleness/reconnect.
const HTTP_STALE_THRESHOLD_MS = 90_000; // 90s — show warning
const HTTP_DEAD_THRESHOLD_MS = 180_000; // 3min — trigger reconnect
const WATCHDOG_INTERVAL_MS = 15_000; // Check every 15s
const MESHTASTIC_SILENT_AFTER_CONFIGURE_TOAST_MS = 12_000;

function persistMeshtasticNode(node: MeshNode): void {
  void window.electronAPI.db.saveNode(node).catch((e: unknown) => {
    console.debug('[useMeshtasticRuntime] saveNode failed ' + errLikeToLogString(e));
  });
}

function persistMeshtasticMessage(message: ChatMessage, identityId: string): void {
  void window.electronAPI.db
    .saveMessage({
      ...withMeshtasticChannelIdentity(message),
      identity_id: identityId,
    })
    .catch((e: unknown) => {
      console.warn('mcL1331 [useMeshtasticRuntime] saveMessage failed ' + errLikeToLogString(e));
    });
}

function getOrCreateVirtualNodeId(): number {
  const key = 'mesh-client:mqttVirtualNodeId';
  const existing = localStorage.getItem(key);
  if (existing) {
    const n = parseInt(existing, 10);
    if (isStoredMqttVirtualNodeId(n)) return n;
  }
  let id: number;
  if (typeof window !== 'undefined') {
    const buf = new Uint32Array(1);
    window.crypto.getRandomValues(buf);
    id = randomMqttVirtualNodeId(buf[0]);
  } else {
    id = randomMqttVirtualNodeId((Math.random() * 0xffffffff) >>> 0); // NOSONAR non-crypto fallback id when getRandomValues is unavailable
  }
  localStorage.setItem(key, String(id));
  return id;
}

function clearVirtualNodeId(): void {
  localStorage.removeItem('mesh-client:mqttVirtualNodeId');
}

export type RequestStoreForwardHistoryResult =
  | { ok: true }
  | {
      ok: false;
      code:
        | 'no_server'
        | 'not_configured'
        | 'local_is_server'
        | 'send_failed'
        | 'cooldown'
        | 'offline_gate'
        | 'already_requested'
        | 'missing_router_key';
    };

const MQTT_ONLY_VIRTUAL_LONG_NAME = 'MQTT-only Virtual Address';
const ROLE_CLIENT = 0;

function readAppliedMeshtasticRole(identityId: string | null, nodeNum: number): number | null {
  const nodeRole =
    identityId && nodeNum > 0 ? (getIdentityNode(identityId, nodeNum)?.role ?? null) : null;
  const deviceRecord = identityId ? useDeviceStore.getState().devices[identityId] : undefined;
  const configRole = meshtasticDeviceRoleFromConfigSlice(
    deviceRecord?.meshtasticConfigSlices?.device,
  );
  return resolveAppliedMeshtasticDeviceRole(configRole, nodeRole);
}

function readLiveMeshtasticModuleConfigs(
  identityId: string | null,
  localModuleConfigs: Record<string, unknown>,
): Record<string, unknown> {
  const fromStore = identityId
    ? (useDeviceStore.getState().devices[identityId]?.moduleConfigs ?? {})
    : {};
  return resolveMeshtasticModuleConfigs({
    fromStore,
    fromLocal: localModuleConfigs,
    lastKnown: {},
  }).live;
}

function meshtasticMqttPublishOpts(
  mqttOnly: boolean,
): ResolveMeshtasticMqttPublishOptions | undefined {
  return mqttOnly ? { preferManualOverRadio: true } : undefined;
}

type MeshtasticMqttNodeUpdate = Partial<MeshNode> & {
  node_id: number;
  from_mqtt?: boolean;
  protocol?: 'meshtastic' | 'meshcore';
  positionWarning?: string | null;
  neighbors?: MeshNeighbor[];
  portnum?: number;
};

function applyMeshtasticMqttPositionFields(
  node: MeshNode,
  existing: MeshNode,
  update: MeshtasticMqttNodeUpdate,
): void {
  if (update.latitude != null || update.longitude != null) {
    const result = validateCoords(update.latitude ?? 0, update.longitude ?? 0);
    if (!result.valid) {
      node.latitude = existing.latitude;
      node.longitude = existing.longitude;
      node.lastPositionWarning = result.warning;
    } else {
      node.lastPositionWarning = undefined;
    }
  }
  // Apply positionWarning emitted by mqtt-manager (bad coords, no position change)
  if (update.positionWarning) {
    node.lastPositionWarning = update.positionWarning;
  } else if (update.positionWarning === null) {
    node.lastPositionWarning = undefined;
  }
}

/** Merge an MQTT node patch into the existing node without clobbering RF-only data. */
function buildMeshtasticMqttNode(args: {
  existing: MeshNode;
  update: MeshtasticMqttNodeUpdate;
  heardViaRF: boolean;
  isActiveVirtualIdentity: boolean;
}): MeshNode {
  const { existing, update, heardViaRF, isActiveVirtualIdentity } = args;
  const node: MeshNode = {
    ...existing,
    ...update,
    heard_via_mqtt_only: isActiveVirtualIdentity ? true : !heardViaRF,
    via_mqtt: true,
    heard_via_mqtt: true,
    source: isActiveVirtualIdentity ? 'mqtt' : heardViaRF ? 'rf' : 'mqtt',
    last_heard: update.last_heard ?? Date.now(),
    long_name: preferNonEmptyTrimmedString(update.long_name, existing.long_name, {
      nodeId: update.node_id,
    }),
    // Explicitly handle role to ensure it's properly updated from MQTT
    role: update.role ?? existing.role,
    // MeshCore routing info: derive hops from path if needed
    hops: update.hops ?? (update.path ? update.path.length : existing.hops),
    path: update.path ?? existing.path,
  };
  // Keep hops_away consistent for the UI
  node.hops_away = node.hops ?? update.hops_away ?? existing.hops_away;

  // Don't overwrite RF signal data with MQTT-sourced node data
  if (!heardViaRF) {
    node.snr = existing.snr;
    node.rssi = existing.rssi;
  }
  applyMeshtasticMqttPositionFields(node, existing, update);
  node.short_name = meshtasticShortNameAfterClearingDefault(
    node.long_name ?? '',
    node.short_name ?? '',
    node.node_id,
  );
  return node;
}

/** Self node id that should receive an app-resolved position (0 when none). */
function resolvePositionSelfNodeId(args: {
  hasDevice: boolean;
  myNodeNum: number;
  mqttConnected: boolean;
  virtualNodeId: number;
}): number {
  if (args.hasDevice && args.myNodeNum > 0) return args.myNodeNum;
  if (args.mqttConnected) return args.virtualNodeId;
  return 0;
}

/** Push an app-resolved position to the radio only for static/browser fixes and allowed roles. */
function shouldSendResolvedPositionToDevice(args: {
  position: OurPosition;
  allowTransmit: boolean;
  meshtasticRole: ReturnType<typeof readAppliedMeshtasticRole>;
  deviceGpsMode: number | undefined;
  hasDevice: boolean;
}): boolean {
  if (!args.hasDevice || !args.allowTransmit) return false;
  if (!canTransmitLocation({ protocol: 'meshtastic', meshtasticRole: args.meshtasticRole })) {
    return false;
  }
  return (
    args.position.source === 'static' ||
    (args.position.source === 'browser' && args.deviceGpsMode === 2)
  );
}

/** Sends a NODEINFO request to a Store & Forward router whose key is still unknown. */
function requestStoreForwardRouterNodeInfo(args: {
  device: MeshDevice;
  myNode: number;
  serverNodeId: number;
  selfNode: MeshNode | undefined;
  now: number;
  lastNodeInfoRequestAt: Map<number, number>;
}): void {
  const selfLong = args.selfNode?.long_name?.trim() ?? '';
  const selfShort = args.selfNode?.short_name?.trim() ?? '';
  const lastNi = args.lastNodeInfoRequestAt.get(args.serverNodeId) ?? 0;
  if (!selfLong || !selfShort || args.now - lastNi < 120_000) return;
  args.lastNodeInfoRequestAt.set(args.serverNodeId, args.now);
  const selfPublicKey = resolveMeshtasticDestPublicKeyBytes({
    publicKeyHex: args.selfNode?.public_key_hex,
  });
  const ownerUser = createMeshtasticMessage(meshtasticMeshProtobuf.UserSchema, {
    id: formatMeshtasticNodeId(args.myNode),
    longName: selfLong,
    shortName: selfShort,
    ...(selfPublicKey ? { publicKey: selfPublicKey } : {}),
  });
  const ownerUserBytes = toBinary(
    meshtasticMeshProtobuf.UserSchema,
    ownerUser as Parameters<typeof toBinary>[1],
  );
  void args.device
    // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access -- External SDK value is validated by surrounding boundary logic.
    .sendPacket(ownerUserBytes, Portnums.PortNum.NODEINFO_APP, args.serverNodeId)
    .then(() => {
      console.debug(
        `[useMeshtasticRuntime] NODEINFO request sent for S&F router 0x${args.serverNodeId.toString(16)}`,
      );
    })
    .catch((e: unknown) => {
      console.debug('[useMeshtasticRuntime] NODEINFO request failed ' + errLikeToLogString(e));
    });
}

/** Pushes a SharedContact so firmware can PKI-encrypt the history request. */
async function pushStoreForwardSharedContact(args: {
  device: MeshDevice;
  myNode: number;
  serverNodeId: number;
  serverNode: MeshNode;
  destPublicKey: Uint8Array;
}): Promise<boolean> {
  if (
    !canBuildMeshtasticSharedContact({
      publicKeyHex: args.serverNode.public_key_hex,
      longName: args.serverNode.long_name,
      shortName: args.serverNode.short_name,
    })
  ) {
    return false;
  }
  const contactPacketId = (Math.floor(Math.random() * 0xfffffffe) + 1) >>> 0; // NOSONAR non-crypto Meshtastic packet id
  registerMeshtasticNonChatWirePacketId(contactPacketId);
  try {
    const contactBytes = buildLocalAddContactToRadioBytes({
      myNodeNum: args.myNode,
      packetId: contactPacketId,
      nodeNum: args.serverNodeId,
      longName: args.serverNode.long_name,
      shortName: args.serverNode.short_name,
      publicKey: args.destPublicKey,
    });
    await writeToRadioWithoutQueue(args.device, contactBytes);
    console.debug(
      `[useMeshtasticRuntime] Store & Forward SharedContact pushed for 0x${args.serverNodeId.toString(16)}`,
    );
    return true;
  } catch (e: unknown) {
    console.debug(
      '[useMeshtasticRuntime] Store & Forward SharedContact push failed ' + errLikeToLogString(e),
    );
    return false;
  }
}

/** Auto-fetch gates for Store & Forward history; null means "may request". */
function resolveStoreForwardAutoFetchSkip(args: {
  historyTuning: ReturnType<typeof resolveStoreForwardHistoryTuning>;
  now: number;
  alreadyRequested: boolean;
  lastFetchMs: number | null;
  lastDisconnectMs: number | null;
}): RequestStoreForwardHistoryResult | null {
  const settings = parseStoredJson<Record<string, unknown>>(
    getAppSettingsRaw(),
    'useMeshtasticRuntime storeForwardAutoFetchHistory',
  );
  const sfAuto = settings?.storeForwardAutoFetchHistory;
  const autoFetchEnabled = sfAuto !== false && sfAuto !== 'false';
  const allowed = shouldAutoRequestStoreForwardHistoryOnHeartbeat({
    heartbeatSecondary: 0,
    connectedIsStoreForwardServer: false,
    alreadyRequestedServer: args.alreadyRequested,
    deviceConfigured: true,
    autoFetchEnabled,
    now: args.now,
    lastFetchMs: args.lastFetchMs,
    lastDisconnectMs: args.lastDisconnectMs,
    cooldownMs: args.historyTuning.cooldownMs,
    offlineMinMs: args.historyTuning.offlineMinMs,
  });
  if (allowed) return null;
  if (!autoFetchEnabled) return { ok: false, code: 'no_server' };
  const { lastFetchMs, lastDisconnectMs } = args;
  if (lastFetchMs != null && args.now - lastFetchMs < args.historyTuning.cooldownMs) {
    return { ok: false, code: 'cooldown' };
  }
  if (lastDisconnectMs != null && args.now - lastDisconnectMs < args.historyTuning.offlineMinMs) {
    return { ok: false, code: 'offline_gate' };
  }
  return { ok: false, code: 'no_server' };
}

export function useMeshtasticRuntime() {
  const deviceRef = useRef<MeshDevice | null>(null);
  // Track own node number in a ref so event callbacks can access it
  // without relying on the private device.myNodeInfo property
  const myNodeNumRef = useRef<number>(0);
  // Track event unsubscribe functions for cleanup
  const unsubscribesRef = useRef<(() => void)[]>([]);
  /** Protocol ingress + ConnectionDriver handle registration (issues #375 / #377). */
  const meshtasticIngressDetachRef = useRef<(() => void) | null>(null);
  const meshtasticIngestSessionRef = useRef<MeshtasticIngestSession | null>(null);
  /** True when `connectionDriver.connect` opened the transport (serial/http). */
  const meshtasticDriverConnectedRef = useRef(false);
  /** Driver identity from connect until wire subscriptions bind the store identity. */
  const meshtasticPendingDriverIdentityRef = useRef<string | null>(null);
  const meshtasticIdentityIdRef = useRef<string | null>(null);
  const [meshtasticIdentityId, setMeshtasticIdentityId] = useState<string | null>(null);

  // ─── Connection watchdog refs ─────────────────────────────────
  const lastDataReceivedRef = useRef<number>(Date.now());
  const [postConfigureSilence] = useState(createMeshtasticPostConfigureSilenceTracker);
  const watchdogRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const reconnectAttemptRef = useRef<number>(0);
  /** Attempts of this reconnect before the radio last finished its setup. */
  const earlierReconnectAttemptsRef = useRef<number>(0);
  const connectionParamsRef = useRef<{
    type: ConnectionType;
    httpAddress?: string;
    blePeripheralId?: string;
    lastSerialPortId?: string | null;
    serialPort?: SerialPort | null;
  } | null>(null);
  /** Cleared on successful connect; set when user explicitly disconnects (blocks auto-reconnect). */
  const meshtasticExplicitDisconnectRef = useRef(false);
  const isReconnectingRef = useRef<boolean>(false);
  /** True while an intentional BLE connect (manual or auto) owns the Noble session. */
  const bleConnectInProgressRef = useRef(false);
  /** Disconnect during connect — run handleConnectionLost after connect settles. */
  const meshtasticDeferredReconnectRef = useRef(false);
  /** Single-owner reconnect scheduler (shared MeshCore/Meshtastic invariant). */
  const meshtasticRfReconnectRef = useRef(
    createRfReconnectController({ logTag: 'useMeshtasticRuntime', protocol: 'meshtastic' }),
  );
  /** After one BLE reconnect budget cycle, stop auto-reconnect until user/power clears. */
  const meshtasticBleReconnectExhaustedRef = useRef(createBleReconnectExhaustLatch());
  /** True while reconnect open+configure owns the session (single-flight; blocks overlapping opens). */
  const reconnectConnectInFlightRef = useRef(false);
  /** Only counts up, so that a number is never given out twice (the controller's count is lower). */
  const reconnectGenerationRef = useRef<number>(0);
  /**
   * Generation of the newest connect. Unlike `reconnectGenerationRef`, a cancel, a link loss or a
   * power suspend does not change it: a connect that fails after one of those still has to clean up.
   * Null once a wake reconnect has taken the session over.
   */
  const newestConnectGenerationRef = useRef<number | null>(0);
  /** Cleanup for post-exhaustion serial port rediscovery poll. */
  const serialRediscoveryStopRef = useRef<(() => void) | null>(null);
  const postRebootRecoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const postRebootRecoveryScheduledRef = useRef(false);
  const transportManagerRef = useRef<TransportManager | null>(null);
  const onStatusUpdateRef = useRef<(event: StatusUpdateEvent) => void>(() => {});
  // Tracks the tempId of an in-flight optimistic message (device path) so the echo can be skipped
  const pendingTempIdRef = useRef<number | undefined>(undefined);
  /** After device ack, optimistic `tempId` → RF `packet_id` so MQTT status callbacks still find the row. */
  const ackMeshPacketIdByTempIdRef = useRef<Map<number, number>>(new Map());
  const outboundSendByTempIdRef = useRef<
    Map<number, { sender_id: number; timestamp: number; payload: string; channel: number }>
  >(new Map());

  const meshtasticOutboundSendMatchesTempId = useCallback(
    (m: ChatMessage, tempId: number): boolean => {
      if (m.packetId === tempId) return true;
      const meta = outboundSendByTempIdRef.current.get(tempId);
      if (!meta) return false;
      return (
        m.sender_id === meta.sender_id &&
        m.channel === meta.channel &&
        m.payload === meta.payload &&
        Math.abs(m.timestamp - meta.timestamp) <= 120_000
      );
    },
    [],
  );
  // True while the device is in the configuring phase (replaying queued packets); messages
  // received during this window are historical and should not increment the unread counter.
  const isConfiguringRef = useRef<boolean>(false);
  const configureTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearMeshtasticConfigureState = (): void => {
    isConfiguringRef.current = false;
    setMeshtasticConfigurePhase(false);
    meshtasticIngestSessionRef.current?.setConfiguring(false);
  };

  // ─── GPS tracking ─────────────────────────────────────────────
  const deviceGpsModeRef = useRef<number>(0); // 0=DISABLED,1=ENABLED,2=NOT_PRESENT
  /** Mirrors DeviceState.firmwareVersion for sendPositionToDevice admin vs setPosition gate. */
  const firmwareVersionRef = useRef<string | undefined>(undefined);
  const gpsIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** Bumped on each refreshOurPosition entry so superseded awaits skip commits. */
  const refreshOurPositionGenerationRef = useRef(0);
  const refreshOurPositionRef = useRef<
    (opts?: { allowTransmit?: boolean }) => Promise<OurPosition | null>
  >(() => Promise.resolve(null));
  // ─── MQTT session tracking ────────────────────────────────────
  // Tracks current MQTT connection status in a ref for use in callbacks
  const mqttStatusRef = useRef<MQTTStatus>('disconnected');
  // Periodic NodeInfo broadcast when MQTT-only so other nodes see this client
  const mqttPresenceIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // Initial 10-second delay before starting presence broadcasts — tracked so it can be cancelled on unmount
  const mqttPresenceInitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Mirror channelConfigs state into a ref so MQTT callbacks don't have stale closures
  const channelConfigsRef = useRef<typeof channelConfigs>([]);
  // Nodes heard via RF this session — prevents MQTT-only flag from being set
  const rfHeardNodeIds = useRef<Set<number>>(new Set());
  const lastRfSelfNodeIdRef = useRef<number>(loadPersistedLastRfSelfNodeId());
  /**
   * Last real (device-record-backed) channel list. Bridges the brief gap between
   * disconnect and wire-effect rebind (`meshtasticIdentityId` transiently null)
   * so `resolvedChannels` doesn't collapse to the single-channel placeholder
   * (which used to clobber ChatPanel selection on reconnect). Also kept after
   * user disconnect so unread channel chips stay openable while read-only;
   * profile-history rebind clears it, and a newly bound identity refuses it via
   * resolveMeshtasticChannels.
   */
  const lastKnownChannelsRef = useRef<{ index: number; name: string }[]>([]);
  const lastKnownChannelsIdentityRef = useRef<string | null>(null);
  const virtualNodeIdRef = useRef<number>(getOrCreateVirtualNodeId());
  // MQTT-only fallback; RF sessions use the ingest session's shared RF/MQTT registry.
  const mqttOnlySeenPacketIdsRef = useRef<Map<string, number>>(new Map());
  /** Last time we sent a proactive NODEINFO_APP request for each node (debounce). */
  const lastNodeInfoRequestAtRef = useRef<Map<number, number>>(new Map());

  const [mqttStatus, setMqttStatus] = useState<MQTTStatus>('disconnected');
  const [mqttConnectionLoss, setMqttConnectionLoss] = useState(false);
  const [ourPosition, setOurPosition] = useState<OurPosition | null>(null);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [deviceGpsMode, setDeviceGpsMode] = useState<number>(0);
  const [deviceFixedPosition, setDeviceFixedPosition] = useState<boolean | null>(null);
  const [telemetryDeviceUpdateInterval, setTelemetryDeviceUpdateInterval] = useState<number | null>(
    null,
  );

  const [state, setState] = useState<DeviceState>({
    status: 'disconnected',
    myNodeNum: 0,
    connectionType: null,
  });
  const [deviceOwner, setDeviceOwner] = useState<{
    longName: string;
    shortName: string;
    isLicensed: boolean;
  } | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [nodes, setNodes] = useState<Map<number, MeshNode>>(new Map());
  const [telemetry, setTelemetry] = useState<TelemetryPoint[]>([]);
  const [signalTelemetry, setSignalTelemetry] = useState<TelemetryPoint[]>([]);
  const [environmentTelemetry, setEnvironmentTelemetry] = useState<EnvironmentTelemetryPoint[]>([]);
  useEffect(
    () =>
      subscribeEnvironmentHistoryCleared(() => {
        setEnvironmentTelemetry([]);
      }),
    [],
  );
  const [traceRouteResults, setTraceRouteResults] = useState<
    Map<number, { route: number[]; from: number; timestamp: number }>
  >(new Map());
  const pendingTraceRequestsRef = useRef<Map<number, number>>(new Map());
  /** Outbound trace packet id (`traceRoute()` return) → user-requested destination node */
  const pendingTracePacketIdToTargetRef = useRef<Map<number, number>>(new Map());
  const [channels, setChannels] = useState<{ index: number; name: string }[]>([
    { index: 0, name: 'Primary' },
  ]);
  const [channelConfigs, setChannelConfigs] = useState<
    {
      index: number;
      name: string;
      role: number;
      psk: Uint8Array;
      uplinkEnabled: boolean;
      downlinkEnabled: boolean;
      positionPrecision: number;
    }[]
  >([]);

  const [queueStatus, setQueueStatus] = useState<{
    free: number;
    maxlen: number;
    res: number;
  } | null>(null);
  const [deviceLogs, setDeviceLogs] = useState<
    { message: string; time: number; source: string; level: number }[]
  >([]);
  const [rawPackets, setRawPackets] = useState<MeshtasticRawPacketEntry[]>([]);
  const [neighborInfo, setNeighborInfo] = useState<Map<number, NeighborInfoRecord>>(new Map());
  const [waypoints, setWaypoints] = useState<Map<number, MeshWaypoint>>(new Map());
  const [moduleConfigs, setModuleConfigs] = useState<Record<string, unknown>>({});
  const moduleConfigsRef = useRef(moduleConfigs);
  const storeModuleConfigs = useDeviceStore((s) =>
    meshtasticIdentityId ? s.devices[meshtasticIdentityId]?.moduleConfigs : undefined,
  );
  const liveModuleConfigs = useMemo(
    () =>
      resolveMeshtasticModuleConfigs({
        fromStore: storeModuleConfigs ?? {},
        fromLocal: moduleConfigs,
        lastKnown: {},
      }).live,
    [storeModuleConfigs, moduleConfigs],
  );
  /** Survives transient deviceStore clears / partial configure so Modules UI keeps hydrated keys. */
  const lastKnownModuleConfigsRef = useRef<Record<string, unknown>>({});
  const lastKnownModuleConfigsIdentityRef = useRef<string | null>(null);
  const mqttClientProxyBridgeRef = useRef<MeshtasticMqttClientProxyBridge | null>(null);
  const sfHistoryRequestedServersRef = useRef<Set<number>>(new Set());
  const lastRfDisconnectAtRef = useRef<number | null>(null);
  const lastSfHeartbeatServerRef = useRef<number | null>(null);
  const lastSfHeartbeatChannelRef = useRef(0);
  const lastSfHeartbeatPeriodRef = useRef(0);
  const deviceConfiguredRef = useRef(false);
  const mqttReconnectBacklogUntilRef = useRef(0);
  const [securityConfig, setSecurityConfig] = useState<{
    publicKey: Uint8Array;
    privateKey: Uint8Array;
    adminKey: Uint8Array[];
    isManaged: boolean;
    serialEnabled: boolean;
    debugLogApiEnabled: boolean;
    adminChannelEnabled: boolean;
  } | null>(null);
  const [configureTargetNodeNum, setConfigureTargetNodeNumState] = useState<number | null>(null);
  const configureTargetNodeNumRef = useRef<number | null>(null);
  const configureTargetPersistRestoredRef = useRef(false);
  const skipLocalLoraConfigRef = useRef(false);
  const localLoraConfigTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [remoteAdminStatus, setRemoteAdminStatus] = useState<RemoteAdminStatus>('idle');
  const remoteAdminStatusRef = useRef<RemoteAdminStatus>('idle');
  const [remoteAdminError, setRemoteAdminError] = useState<string | undefined>();
  const [remoteConfigSnapshot, setRemoteConfigSnapshot] =
    useState<MeshtasticRemoteConfigSnapshot | null>(null);
  const remoteAdminClientRef = useRef<MeshtasticRemoteAdminClient | null>(null);
  const remoteConfigFetchGenerationRef = useRef(0);
  const remoteConfigLoadedRoutesRef = useRef<Set<RemoteConfigRoute>>(new Set());
  const remoteConfigInflightRoutesRef = useRef<Set<RemoteConfigRoute>>(new Set());
  const remoteConfigFetchChainRef = useRef(createSerialTaskQueue());
  const [remoteConfigChannelsTailStatus, setRemoteConfigChannelsTailStatus] =
    useState<RemoteConfigChannelsTailStatus>('idle');
  const [remoteAdminKeysByNode, setRemoteAdminKeysByNode] = useState<Record<string, string>>({});
  const remoteAdminKeysByNodeRef = useRef<Record<string, string>>({});
  const [loraConfig, setLoraConfig] = useState<MeshtasticLoraConfig | null>(null);
  const loraConfigRef = useRef<MeshtasticLoraConfig | null>(null);
  loraConfigRef.current = loraConfig;

  // ─── Additional packet type state ─────────────────────────────────
  const [remoteHardwareMessages, setRemoteHardwareMessages] = useState<
    Map<number, { from: number; data: Uint8Array; timestamp: number }[]>
  >(new Map());
  const [audioMessages, setAudioMessages] = useState<
    Map<number, { from: number; data: Uint8Array; timestamp: number }[]>
  >(new Map());
  const [detectionSensorEvents, setDetectionSensorEvents] = useState<
    Map<number, ModulePortEvent[]>
  >(new Map());
  const [pingResponses, setPingResponses] = useState<
    Map<number, { from: number; data: Uint8Array; timestamp: number }>
  >(new Map());
  const [ipTunnelMessages, setIpTunnelMessages] = useState<
    Map<number, { from: number; data: Uint8Array; timestamp: number }[]>
  >(new Map());
  const [paxCounterData, setPaxCounterData] = useState<Map<number, PaxCounterPoint[]>>(new Map());
  const [meshBeacons, setMeshBeacons] = useState<Map<number, HeardMeshBeacon>>(new Map());
  const [nodeStatuses, setNodeStatuses] = useState<Map<number, NodeStatusEntry>>(new Map());
  const [serialMessages, setSerialMessages] = useState<
    Map<number, { from: number; data: Uint8Array; timestamp: number }[]>
  >(new Map());
  const [storeForwardMessages, setStoreForwardMessages] = useState<
    Map<number, { from: number; data: Uint8Array; timestamp: number }[]>
  >(new Map());
  const storeForwardMessagesRef = useRef(storeForwardMessages);
  const [rangeTestPackets, setRangeTestPackets] = useState<Map<number, ModulePortEvent[]>>(
    new Map(),
  );
  const [zpsMessages, setZpsMessages] = useState<
    Map<number, { from: number; data: Uint8Array; timestamp: number }[]>
  >(new Map());
  const [simulatorPackets, setSimulatorPackets] = useState<
    Map<number, { from: number; data: Uint8Array; timestamp: number }[]>
  >(new Map());
  const [atakMessages, setAtakMessages] = useState<
    Map<number, { from: number; data: Uint8Array; timestamp: number }[]>
  >(new Map());
  const [mapReports, setMapReports] = useState<
    Map<number, { from: number; data: unknown; timestamp: number }>
  >(new Map());
  const [privateMessages, setPrivateMessages] = useState<
    Map<number, { from: number; data: Uint8Array; timestamp: number }[]>
  >(new Map());

  const ensureNonConflictingVirtualNodeId = useCallback((): number => {
    let virtualId = virtualNodeIdRef.current;
    const conflictsWithKnownRfNode = (id: number): boolean => {
      const existing = getIdentityNode(meshtasticIdentityIdRef.current, id);
      return !!existing && existing.source === 'rf' && id !== myNodeNumRef.current;
    };
    if (conflictsWithKnownRfNode(virtualId)) {
      clearVirtualNodeId();
      do {
        virtualId = getOrCreateVirtualNodeId();
      } while (conflictsWithKnownRfNode(virtualId));
      virtualNodeIdRef.current = virtualId;
    }
    return virtualId;
  }, []);

  /**
   * Store bucket the node list and Chat show: live or pending identity, else the active mesh
   * profile's, as while the app reconnects to the radio.
   */
  const resolveMeshtasticStoreIdentityId = useCallback(
    (): string =>
      meshtasticIdentityIdRef.current ??
      meshtasticPendingDriverIdentityRef.current ??
      getActiveMeshProfileHistoryIdentityId('meshtastic'),
    [],
  );

  const updateNodes = useCallback(
    (updater: (prev: Map<number, MeshNode>) => Map<number, MeshNode>) => {
      // Identity-scoped nodeStore is canonical once an identity exists. Hook-local
      // `nodes` is only a pre-identity snapshot (MQTT-only before hydrate / no RF id).
      const identityId =
        meshtasticIdentityIdRef.current ?? meshtasticPendingDriverIdentityRef.current;
      if (identityId) {
        const base = getIdentityNodeMap(identityId);
        const next = updater(base);
        for (const nodeId of base.keys()) {
          if (!next.has(nodeId)) removeNode(identityId, nodeId);
        }
        syncNodesMapToIdentityStore(identityId, next);
        return;
      }
      setNodes((prev) => updater(prev));
    },
    [],
  );

  // `nodeStore` / `messageStore` see both ingress paths (Protocol → PacketRouter
  // and this runtime), so they are the only read source for send/dedup/RPC.
  const readIdentityNodes = useCallback(
    (): Map<number, MeshNode> => getIdentityNodeMap(meshtasticIdentityIdRef.current),
    [],
  );

  const readIdentityMessages = useCallback(
    (): ChatMessage[] => getIdentityChatMessages(resolveMeshtasticStoreIdentityId()),
    [resolveMeshtasticStoreIdentityId],
  );

  const ensureNodeExists = useCallback(
    (nodeNum: number, source: 'rf' | 'mqtt') => {
      const identityId = resolveMeshtasticStoreIdentityId();
      if (nodeNum === 0 || getIdentityNode(identityId, nodeNum) != null) {
        return;
      }
      if (shouldSuppressMeshtasticNodeHear(nodeNum, getConnectedMeshcoreBleMac())) {
        return;
      }
      const created = createChatStubNode(nodeNum, source);
      upsertNodeRecord(identityId, meshNodeToNodeRecord(created));
      persistMeshtasticNode(created);
    },
    [resolveMeshtasticStoreIdentityId],
  );

  // Announce this radio to publish-only uplink feeds (e.g. Liam's map) while one is connected.
  // Keyed on the connected feed ids (not just "any feed") so a feed that connects or reconnects
  // later, while another stays up, is announced right away instead of at the next interval tick.
  const meshtasticFeedUplinkConnectedIds = useMeshtasticMqttFeedStatusStore((s) =>
    Object.entries(s.statuses)
      .filter(([, status]) => status === 'connected')
      .map(([id]) => id)
      .sort()
      .join(','),
  );
  useEffect(() => {
    if (meshtasticFeedUplinkConnectedIds === '' || state.status !== 'configured') return;
    const announce = () => {
      if (!deviceRef.current) return;
      const nodeNum = myNodeNumRef.current;
      const self = getIdentityNode(meshtasticIdentityIdRef.current, nodeNum);
      if (!self) return;
      void publishMeshtasticFeedPresence({
        self: {
          nodeNum,
          longName: self.long_name,
          shortName: self.short_name,
          latitude: self.latitude,
          longitude: self.longitude,
          altitude: self.altitude,
        },
        channelConfigs: channelConfigsRef.current,
        manualPsks: loadMeshtasticMqttManualChannelPsks(),
      });
    };
    announce();
    const timer = setInterval(announce, MESHTASTIC_FEED_PRESENCE_INTERVAL_MS);
    return () => {
      clearInterval(timer);
    };
  }, [meshtasticFeedUplinkConnectedIds, state.status]);

  const pushMqttChannelKeys = useCallback(() => {
    if (mqttStatusRef.current !== 'connected') return;
    const radioSessionId =
      myNodeNumRef.current > 0 && deviceRef.current != null
        ? `rf:${myNodeNumRef.current >>> 0}`
        : 'rf:none';
    let entries =
      radioSessionId === 'rf:none'
        ? meshtasticMqttChannelKeyEntriesFromManual()
        : meshtasticMqttChannelKeyEntries(channelConfigsRef.current);
    if (radioSessionId !== 'rf:none' && entries.length === 0) {
      entries = meshtasticMqttChannelKeyEntriesFromManual();
    }
    // Allow empty entries with rf:none so RF disconnect clears prior radio maps while MQTT stays up.
    if (entries.length === 0 && radioSessionId !== 'rf:none') return;
    void window.electronAPI.mqtt
      .updateChannelKeys({ entries, radioSessionId })
      .then(() => window.electronAPI.mqtt.getChannelNameToIndex())
      .then((map) => {
        setDebugSnapshotMeshtasticContext({ mqttChannelNameToIndex: map });
      })
      .catch((e: unknown) => {
        console.warn(
          'mcL1332 [useMeshtasticRuntime] mqtt.updateChannelKeys failed ' + errLikeToLogString(e),
        );
      });
  }, []);

  const mqttChannelKeysPushLatestRef = useRef(pushMqttChannelKeys);
  mqttChannelKeysPushLatestRef.current = pushMqttChannelKeys;

  const mqttChannelKeysDebouncerRef = useRef(
    createDebouncedMqttChannelKeysPush(() => {
      mqttChannelKeysPushLatestRef.current();
    }, MESHTASTIC_MQTT_CHANNEL_KEYS_DEBOUNCE_MS),
  );

  const schedulePushMqttChannelKeys = useCallback(() => {
    mqttChannelKeysDebouncerRef.current.schedule();
  }, []);

  useEffect(() => {
    const debouncer = mqttChannelKeysDebouncerRef.current;
    return () => {
      debouncer.cancel();
    };
  }, []);

  useEffect(() => {
    const initial = lastRfSelfNodeIdRef.current;
    void hydrateLastRfSelfNodeIdFromAppSettings()
      .then((nodeNum) => {
        if (
          shouldAdoptHydratedLastRfSelfNodeId({
            hydrated: nodeNum,
            initial,
            current: lastRfSelfNodeIdRef.current,
            liveNodeNum: myNodeNumRef.current,
            hasDevice: !!deviceRef.current,
          })
        ) {
          lastRfSelfNodeIdRef.current = nodeNum;
        }
      })
      .catch((e: unknown) => {
        console.debug(
          '[useMeshtasticRuntime] hydrateLastRfSelfNodeId failed ' + errLikeToLogString(e),
        );
      });
  }, []);

  // mqttStatus alone: connect-time push (may be empty / MQTT-only until RF channels arrive).
  // Radio configs land in deviceStore → resolvedChannelConfigs (effect below) and must re-push.
  useEffect(() => {
    pushMqttChannelKeys();
  }, [mqttStatus, pushMqttChannelKeys]);

  const overlayMqttTopicPrefixFromRadioRef = useRef<string | null>(null);

  useEffect(() => {
    if (mqttStatus !== 'connected') {
      overlayMqttTopicPrefixFromRadioRef.current = null;
    }
  }, [mqttStatus]);

  useEffect(() => {
    if (state.status !== 'configured') return;
    if (isMeshtasticMqttProxyActive(liveModuleConfigs)) return;
    if (mqttStatusRef.current !== 'connected') return;

    const radioRoot = meshtasticRadioMqttRootFromModuleConfigs(liveModuleConfigs);
    if (!radioRoot) return;

    const appSettings = readMeshtasticMqttSettingsFromStorage();
    if (!meshtasticMqttTopicPrefixesDiverge(appSettings.topicPrefix, radioRoot)) return;

    const overlay = overlayMeshtasticMqttTopicPrefixForRadio(appSettings.topicPrefix, radioRoot);
    if (overlayMqttTopicPrefixFromRadioRef.current === overlay) return;
    overlayMqttTopicPrefixFromRadioRef.current = overlay;

    if (overlay === appSettings.topicPrefix.trim()) return;

    void window.electronAPI.mqtt.updateTopicPrefix({ topicPrefix: overlay }).catch((e: unknown) => {
      console.warn(
        'mcL1333 [useMeshtasticRuntime] mqtt.updateTopicPrefix failed ' + errLikeToLogString(e),
      );
    });
  }, [liveModuleConfigs, state.status]);

  // ─── Packet dedup helper (shared by RF and MQTT handlers) ──────
  const pruneMqttOnlySeenPacketIds = useCallback((now: number): void => {
    const map = mqttOnlySeenPacketIdsRef.current;
    for (const [id, expiresAt] of map) {
      if (expiresAt <= now) map.delete(id);
    }
    if (map.size <= MESHTASTIC_PACKET_DEDUP_FALLBACK_MAX_ENTRIES) return;
    // Drop oldest expiries until under the hard cap (Map insertion order).
    const overflow = map.size - MESHTASTIC_PACKET_DEDUP_FALLBACK_MAX_ENTRIES;
    let removed = 0;
    for (const id of map.keys()) {
      map.delete(id);
      removed += 1;
      if (removed >= overflow) break;
    }
  }, []);

  const isDuplicate = useCallback(
    (senderId: number, packetId: number): boolean => {
      const session = meshtasticIngestSessionRef.current;
      if (session) return session.isDuplicatePacket(senderId, packetId);
      const now = Date.now();
      const key = meshtasticPacketDedupKey(senderId, packetId);
      const expiry = mqttOnlySeenPacketIdsRef.current.get(key);
      mqttOnlySeenPacketIdsRef.current.set(key, now + MESHTASTIC_PACKET_DEDUP_TTL_MS);
      if (mqttOnlySeenPacketIdsRef.current.size > MESHTASTIC_PACKET_DEDUP_FALLBACK_MAX_ENTRIES) {
        pruneMqttOnlySeenPacketIds(now);
      }
      return expiry !== undefined && expiry > now;
    },
    [pruneMqttOnlySeenPacketIds],
  );

  const markPacketSeen = useCallback(
    (senderId: number, packetId: number): void => {
      const session = meshtasticIngestSessionRef.current;
      if (session) {
        session.markPacketSeen(senderId, packetId);
        return;
      }
      const now = Date.now();
      mqttOnlySeenPacketIdsRef.current.set(
        meshtasticPacketDedupKey(senderId, packetId),
        now + MESHTASTIC_PACKET_DEDUP_TTL_MS,
      );
      if (mqttOnlySeenPacketIdsRef.current.size > MESHTASTIC_PACKET_DEDUP_FALLBACK_MAX_ENTRIES) {
        pruneMqttOnlySeenPacketIds(now);
      }
    },
    [pruneMqttOnlySeenPacketIds],
  );

  // Compact display name: short_name, truncated long_name, or hex ID
  const getNodeName = useCallback((nodeNum: number): string => {
    const node = getIdentityNode(meshtasticIdentityIdRef.current, nodeNum);
    if (node?.short_name) return node.short_name;
    if (node?.long_name)
      return node.long_name.length > 7 ? node.long_name.slice(0, 7) : node.long_name;
    return formatMeshtasticNodeId(nodeNum);
  }, []);

  // Picker-style label: "icon_XXXX" (same format as BLE picker). If short_name
  // already ends with _ + 4 hex digits, use it; else append _ + last 4 hex of node ID.
  const getPickerStyleNodeLabel = useCallback((nodeNum: number): string => {
    const node = getIdentityNode(meshtasticIdentityIdRef.current, nodeNum);
    const fourHex = nodeNum.toString(16).slice(-4);
    if (node?.short_name) {
      if (/_[0-9a-fA-F]{4}$/.test(node.short_name)) return node.short_name;
      return `${node.short_name}_${fourHex}`;
    }
    if (node?.long_name)
      return node.long_name.length > 7
        ? `${node.long_name.slice(0, 7)}_${fourHex}`
        : `${node.long_name}_${fourHex}`;
    return formatMeshtasticNodeId(nodeNum);
  }, []);

  // Extended label: short_name + hex suffix, long_name, or hex fallback.
  // Used in the header for the connected node display.
  const getFullNodeLabel = useCallback((nodeNum: number): string => {
    const node = getIdentityNode(meshtasticIdentityIdRef.current, nodeNum);
    const hexId = formatMeshtasticNodeId(nodeNum);
    if (node?.short_name) {
      // Avoid double-appending hex if short_name already contains it
      return node.short_name.includes(hexId) ? node.short_name : `${node.short_name} ${hexId}`;
    }
    if (node?.long_name) return node.long_name;
    return hexId;
  }, []);

  // ─── Mark data as freshly received ────────────────────────────
  const touchLastData = useCallback(() => {
    lastDataReceivedRef.current = Date.now();
    postConfigureSilence.markData();
    // If we were in "stale" state, recover to "configured"
    setState((s) => {
      if (s.status === 'stale') {
        console.debug('[useMeshtasticRuntime] watchdog: recovered from stale → configured');
        return { ...s, status: 'configured', lastDataReceived: Date.now() };
      }
      return s;
    });
  }, [postConfigureSilence]);

  /** Meshtastic `DeviceMetrics.batteryLevel`: 0–100; values above 100 mean USB powered (protobuf). */
  const applyOwnNodeBatteryFromDeviceMetrics = useCallback((batteryLevel: number) => {
    const charging = batteryLevel > 100;
    const pct = Math.min(100, batteryLevel);
    setState((s) => ({ ...s, batteryPercent: pct, batteryCharging: charging }));
  }, []);

  // ─── Helper: clean up all event subscriptions ───────────────────
  const cleanupSubscriptions = useCallback(() => {
    if (meshtasticIngestSessionRef.current) {
      meshtasticIngestSessionRef.current.detach();
      meshtasticIngestSessionRef.current = null;
    }
    if (meshtasticIngressDetachRef.current) {
      try {
        meshtasticIngressDetachRef.current();
      } catch (e) {
        console.debug(
          '[useMeshtasticRuntime] ingress detach error (ignored) ' + errLikeToLogString(e),
        );
      }
      meshtasticIngressDetachRef.current = null;
    }
    const clearedIdentity = meshtasticIdentityIdRef.current;
    meshtasticIdentityIdRef.current = null;
    meshtasticDriverConnectedRef.current = false;
    setMeshtasticIdentityId(null);
    // Keep lastKnownChannels across disconnect (including user-initiated) so Chat
    // can still show the last radio's channel chips while read-only. A newly bound
    // identity refuses that cache via resolveMeshtasticChannels; profile-history
    // rebind clears it explicitly below.
    for (const unsub of unsubscribesRef.current) {
      try {
        unsub();
      } catch (e) {
        console.debug(
          '[useMeshtasticRuntime] unsubscribe error (ignored) ' + errLikeToLogString(e),
        );
      }
    }
    unsubscribesRef.current = [];
    ackMeshPacketIdByTempIdRef.current.clear();
    outboundSendByTempIdRef.current.clear();
    // Lockdown state is per-radio module state. Cleared here rather than on the
    // DeviceDisconnected event because radio replacement tears down subscriptions
    // before disconnecting, so that event never reaches the removed listener.
    clearMeshtasticLockdownStatus();
    if (clearedIdentity) {
      useRelayCoverageStore.getState().clearIdentity(clearedIdentity);
    }
  }, []);

  const clearConfigureTimeout = useCallback(() => {
    if (configureTimeoutRef.current) {
      clearTimeout(configureTimeoutRef.current);
      configureTimeoutRef.current = null;
    }
  }, []);

  // ─── Watchdog: get thresholds per transport type ──────────────
  const getThresholds = useCallback(() => {
    const type = connectionParamsRef.current?.type;
    switch (type) {
      case 'ble':
        return { stale: BLE_STALE_THRESHOLD_MS, dead: BLE_DEAD_THRESHOLD_MS };
      case 'serial':
        return {
          stale: SERIAL_STALE_THRESHOLD_MS,
          dead: serialDeadThresholdMs(isSerialPostWakeUntrusted()),
        };
      case 'tcp':
        return { stale: SERIAL_STALE_THRESHOLD_MS, dead: SERIAL_DEAD_THRESHOLD_MS };
      case 'http':
        return { stale: HTTP_STALE_THRESHOLD_MS, dead: HTTP_DEAD_THRESHOLD_MS };
      default:
        return { stale: 90_000, dead: 180_000 };
    }
  }, []);

  // ─── Watchdog: stop watchdog ──────────────────────────────────
  const stopWatchdog = useCallback(() => {
    if (watchdogRef.current) {
      clearInterval(watchdogRef.current);
      watchdogRef.current = null;
    }
  }, []);

  // ─── GPS interval management ───────────────────────────────────
  const stopGpsInterval = useCallback(() => {
    if (gpsIntervalRef.current) {
      clearInterval(gpsIntervalRef.current);
      gpsIntervalRef.current = null;
    }
  }, []);

  const startGpsInterval = useCallback(() => {
    stopGpsInterval();
    const intervalSecs = readGpsRefreshIntervalSecs();
    if (intervalSecs > 0) {
      gpsIntervalRef.current = setInterval(() => {
        // Dual-protocol: avoid host IP/geo refresh churn while MeshCore is the active UI protocol.
        if (getStoredMeshProtocol() !== 'meshtastic') return;
        refreshOurPositionRef.current().catch((err: unknown) => {
          console.error(
            'mcL1334 [useMeshtasticRuntime] GPS interval refresh error: ' + errLikeToLogString(err),
          );
        });
      }, intervalSecs * 1000);
    }
  }, [stopGpsInterval]);

  // ─── Forward declarations for mutual recursion ────────────────
  const handleConnectionLostRef = useRef<() => void>(() => {});
  const attemptReconnectRef = useRef<() => Promise<void>>(async () => {});
  const scheduleMeshtasticReconnectAttemptRef = useRef<() => void>(() => {});
  const schedulePostCommitRebootRecoveryRef = useRef<(source?: string) => void>(() => {});
  const clearPostCommitRebootRecoveryRef = useRef<() => void>(() => {});

  const clearPostCommitRebootRecovery = useCallback(() => {
    if (postRebootRecoveryTimerRef.current != null) {
      clearTimeout(postRebootRecoveryTimerRef.current);
      postRebootRecoveryTimerRef.current = null;
    }
    postRebootRecoveryScheduledRef.current = false;
  }, []);

  const schedulePostCommitRebootRecovery = useCallback(
    (source = 'unknown') => {
      const params = connectionParamsRef.current;
      if (!params || (params.type !== 'ble' && params.type !== 'serial')) return;
      if (isReconnectingRef.current) return;
      if (source !== 'DeviceRestarting' && postRebootRecoveryScheduledRef.current) return;

      postRebootRecoveryScheduledRef.current = true;
      deviceConfiguredRef.current = false;
      isConfiguringRef.current = true;
      setMeshtasticConfigurePhase(true);
      meshtasticIngestSessionRef.current?.setConfiguring(true);
      stopWatchdog();
      stopGpsInterval();

      console.warn(
        `mcL1335 [useMeshtasticRuntime] post-commit reboot recovery scheduled (${source}) — ` +
          `transport reset in ${MESHTASTIC_POST_REBOOT_RECONNECT_DELAY_MS}ms`,
      );

      if (postRebootRecoveryTimerRef.current != null) {
        clearTimeout(postRebootRecoveryTimerRef.current);
      }
      postRebootRecoveryTimerRef.current = setTimeout(() => {
        postRebootRecoveryTimerRef.current = null;
        postRebootRecoveryScheduledRef.current = false;
        if (!connectionParamsRef.current) return;
        handleConnectionLostRef.current();
      }, MESHTASTIC_POST_REBOOT_RECONNECT_DELAY_MS);
    },
    [stopWatchdog, stopGpsInterval],
  );

  clearPostCommitRebootRecoveryRef.current = clearPostCommitRebootRecovery;
  schedulePostCommitRebootRecoveryRef.current = schedulePostCommitRebootRecovery;

  // ─── Watchdog: start monitoring data freshness ────────────────
  const startWatchdog = useCallback(() => {
    if (watchdogRef.current) return;
    watchdogRef.current = setInterval(() => {
      if (isReconnectingRef.current) return;
      const elapsed = Date.now() - lastDataReceivedRef.current;
      const { stale, dead } = getThresholds();
      const transport = connectionParamsRef.current?.type ?? 'unknown';
      if (elapsed > dead) {
        const linkStats = formatMeshtasticLinkStats(deviceRef.current?.transport);
        console.warn(
          `mcL1336 [useMeshtasticRuntime] watchdog: ${transport} dead for ${elapsed}ms, triggering reconnect${linkStats}`,
        );
        if (transport === 'serial') {
          noteSerialDeliveryFailure({ reason: 'watchdog-dead', connectionType: 'serial' });
        }
        if (postConfigureSilence.noteDead()) {
          pushAppToast(
            i18n.t('connectionPanel.meshtasticSilentAfterConfigure'),
            'warning',
            MESHTASTIC_SILENT_AFTER_CONFIGURE_TOAST_MS,
          );
        }
        handleConnectionLostRef.current();
      } else if (elapsed > stale) {
        const linkStats = formatMeshtasticLinkStats(deviceRef.current?.transport);
        console.warn(
          `mcL1337 [useMeshtasticRuntime] watchdog: ${transport} stale for ${elapsed}ms${linkStats}`,
        );
        setState((s) => {
          if (s.status === 'configured' || s.status === 'connected') {
            return { ...s, status: 'stale', lastDataReceived: lastDataReceivedRef.current };
          }
          return s;
        });
      }
    }, WATCHDOG_INTERVAL_MS);
    if (
      connectionParamsRef.current?.type === 'serial' &&
      isSerialPostWakeUntrusted() &&
      deviceRef.current
    ) {
      const probeGeneration = reconnectGenerationRef.current;
      void runSerialDeliveryProbe(
        'meshtastic',
        async () => {
          const device = deviceRef.current;
          if (!device) throw new Error('no device for post-wake probe');
          // Active ToRadio round-trip — configure-completion alone must not clear untrusted.
          // Any packet counts as the answer, because nothing arrives through a dead port. The
          // promise of the library is no answer: it can stay open for 60 s on a healthy radio.
          await new Promise<void>((resolve, reject) => {
            device.events.onFromRadio.one(() => {
              resolve();
            });
            device.getMetadata(myNodeNumRef.current).catch(reject);
          });
        },
        {
          isCurrent: () => reconnectGenerationRef.current === probeGeneration,
        },
      ).then((result) => {
        if (result === 'failed' && reconnectGenerationRef.current === probeGeneration) {
          // Its setup does not count as finished, or the app would open a deaf port again for ever.
          if (isReconnectingRef.current) {
            reconnectAttemptRef.current += earlierReconnectAttemptsRef.current;
            earlierReconnectAttemptsRef.current = 0;
          }
          handleConnectionLostRef.current();
        }
      });
    }
  }, [getThresholds, postConfigureSilence]);

  useEffect(() => {
    moduleConfigsRef.current = moduleConfigs;
  }, [moduleConfigs]);

  useEffect(() => {
    mqttClientProxyBridgeRef.current = new MeshtasticMqttClientProxyBridge({
      isProxyActive: () =>
        isMeshtasticMqttProxyActive(
          readLiveMeshtasticModuleConfigs(
            meshtasticIdentityIdRef.current,
            moduleConfigsRef.current,
          ),
        ),
      isDeviceConfigured: () => deviceConfiguredRef.current,
      publishToBroker: async (args) => {
        await window.electronAPI.mqtt.publishProxy(args);
      },
      writeToRadio: async (bytes) => {
        const device = deviceRef.current;
        if (!device) throw new Error('No Meshtastic device for MQTT proxy downlink');
        await writeToRadioWithoutQueue(device, bytes);
      },
    });
    return () => {
      mqttClientProxyBridgeRef.current?.clearPending();
      mqttClientProxyBridgeRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!isMeshtasticMqttProxyActive(liveModuleConfigs)) return undefined;
    void window.electronAPI.mqtt.setBrokerRawInterest(1).catch((e: unknown) => {
      console.warn(
        'mcL1566 [useMeshtasticRuntime] setBrokerRawInterest failed ' + errLikeToLogString(e),
      );
    });
    return () => {
      void window.electronAPI.mqtt.setBrokerRawInterest(-1).catch((e: unknown) => {
        console.warn(
          'mcL1567 [useMeshtasticRuntime] clearBrokerRawInterest failed ' + errLikeToLogString(e),
        );
      });
    };
  }, [liveModuleConfigs]);

  useEffect(() => {
    if (!isMeshtasticMqttProxyActive(liveModuleConfigs)) return;
    if (!deviceRef.current || state.status !== 'configured') return;
    const settings = mqttSettingsFromMeshtasticModuleConfig(liveModuleConfigs);
    if (!settings) return;
    if (mqttStatusRef.current === 'connected' || mqttStatusRef.current === 'connecting') return;
    void window.electronAPI.mqtt.connect(settings).catch((e: unknown) => {
      console.warn(
        'mcL1338 [useMeshtasticRuntime] MQTT proxy gateway connect failed ' + errLikeToLogString(e),
      );
    });
  }, [liveModuleConfigs, state.status]);

  useEffect(() => {
    configureTargetNodeNumRef.current = configureTargetNodeNum;
  }, [configureTargetNodeNum]);

  useEffect(() => {
    if (!meshtasticIdentityId) return;
    setMeshtasticRemoteConfigTarget(meshtasticIdentityId, configureTargetNodeNum);
    return () => setMeshtasticRemoteConfigTarget(meshtasticIdentityId, null);
  }, [configureTargetNodeNum, meshtasticIdentityId]);

  // Module-port display maps and MQTT neighbor rows are keyed by node number only.
  // Clear them on identity change so a prior radio session cannot stay pinned in state.
  useEffect(() => {
    setRemoteHardwareMessages(new Map());
    setAudioMessages(new Map());
    setDetectionSensorEvents(new Map());
    setPingResponses(new Map());
    setIpTunnelMessages(new Map());
    setPaxCounterData(new Map());
    setMeshBeacons(new Map());
    setNodeStatuses(new Map());
    setSerialMessages(new Map());
    setStoreForwardMessages(new Map());
    setRangeTestPackets(new Map());
    setZpsMessages(new Map());
    setSimulatorPackets(new Map());
    setAtakMessages(new Map());
    setMapReports(new Map());
    setPrivateMessages(new Map());
    setNeighborInfo(new Map());
  }, [meshtasticIdentityId]);

  useEffect(() => {
    remoteAdminStatusRef.current = remoteAdminStatus;
  }, [remoteAdminStatus]);

  useEffect(() => {
    firmwareVersionRef.current = state.firmwareVersion;
  }, [state.firmwareVersion]);

  useEffect(() => {
    remoteAdminKeysByNodeRef.current = remoteAdminKeysByNode;
  }, [remoteAdminKeysByNode]);

  useEffect(() => {
    if (state.status !== 'configured') return;
    const map = readMeshtasticRemoteAdminKeyMap();
    setRemoteAdminKeysByNode(map);
    remoteAdminKeysByNodeRef.current = map;
  }, [state.status]);

  useEffect(() => {
    if (state.status !== 'configured') return;
    void window.electronAPI.appSettings
      .getAll()
      .then((all) => {
        const partial: Record<string, string> = {};
        for (const [key, value] of Object.entries(all)) {
          if (
            key.startsWith(MESHTASTIC_REMOTE_ADMIN_KEY_SETTING_PREFIX) &&
            typeof value === 'string' &&
            value.trim() !== ''
          ) {
            partial[key] = value;
          }
        }
        if (Object.keys(partial).length === 0) return;
        mergeAppSettingsPartial(partial, 'useMeshtasticRuntime hydrate remote admin keys');
        const map = readMeshtasticRemoteAdminKeyMap();
        setRemoteAdminKeysByNode(map);
        remoteAdminKeysByNodeRef.current = map;
      })
      .catch((e: unknown) => {
        console.warn(
          'mcL1339 [useMeshtasticRuntime] hydrate remote admin keys failed ' +
            errLikeToLogString(e),
        );
      });
  }, [state.status]);

  useEffect(() => {
    remoteAdminClientRef.current = new MeshtasticRemoteAdminClient(
      () => deviceRef.current,
      () => myNodeNumRef.current,
      (nodeNum) =>
        resolveMeshtasticDestPublicKeyBytes({
          publicKeyHex: getIdentityNode(meshtasticIdentityIdRef.current, nodeNum)?.public_key_hex,
          adminKeyBase64: remoteAdminKeysByNodeRef.current[String(nodeNum)],
        }),
    );
    return () => {
      remoteAdminClientRef.current?.dispose();
      remoteAdminClientRef.current = null;
    };
  }, []);

  useEffect(() => {
    storeForwardMessagesRef.current = storeForwardMessages;
  }, [storeForwardMessages]);

  // Mesh profile switch: after RF teardown, bind MQTT ingest to the target profile history id.
  useEffect(() => {
    const onHistoryIdentity = (ev: Event) => {
      const detail = (ev as CustomEvent<MeshProfileHistoryIdentityDetail>).detail;
      if (!detail?.meshtastic) return;
      // RF session owns the live identity; profile history rebind applies when disconnected.
      if (deviceRef.current) return;
      lastKnownChannelsRef.current = [];
      // Hook MQTT-only channels survive teardown; drop them so the save effect
      // cannot write the previous profile's table under the destination identity.
      setChannels([{ index: 0, name: 'Primary' }]);
      setChannelConfigs([]);
      channelConfigsRef.current = [];
      // An empty profile would show the messages of the one that was left.
      setMessages([]);
      meshtasticIdentityIdRef.current = detail.meshtastic;
      setMeshtasticIdentityId(detail.meshtastic);
    };
    window.addEventListener(MESH_PROFILE_HISTORY_IDENTITY_EVENT, onHistoryIdentity);
    return () => {
      window.removeEventListener(MESH_PROFILE_HISTORY_IDENTITY_EVENT, onHistoryIdentity);
    };
  }, []);

  // ─── MQTT event subscriptions (independent of RF device) ──────
  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.mqtt) {
      console.error(
        'mcL1340 [useMeshtasticRuntime] electronAPI.mqtt unavailable — preload not loaded; MQTT subscriptions skipped',
      );
      return;
    }

    const offlineMeshtasticId = getIdentityIdForProtocol('meshtastic');
    if (offlineMeshtasticId && !meshtasticIdentityIdRef.current) {
      meshtasticIdentityIdRef.current = offlineMeshtasticId;
      setMeshtasticIdentityId(offlineMeshtasticId);
    }

    const unsubStatus = api.mqtt.onStatus(({ status: s, protocol, connectionId, role }) => {
      if (protocol !== 'meshtastic') return;
      // Publish-only uplink feeds never touch the primary broker's connection state or chat flow.
      if (role === 'feed' && connectionId) {
        useMeshtasticMqttFeedStatusStore.getState().setStatus(connectionId, s);
        return;
      }
      const prev = mqttStatusRef.current;
      mqttStatusRef.current = s;
      setMqttStatus(s);
      mirrorMqttStatusForProtocol('meshtastic', s);
      if (s === 'connected') {
        setMqttConnectionLoss(false);
        if (prev !== 'connected') {
          mqttReconnectBacklogUntilRef.current = Date.now() + MQTT_RECONNECT_BACKLOG_MS;
          requestChatOutboxDrain('meshtastic');
        }
        pushMqttChannelKeys();
      } else if (consumeMqttUserDisconnect()) {
        setMqttConnectionLoss(false);
      } else if (prev === 'connected') {
        setMqttConnectionLoss(true);
      }
      if (s !== 'connected') {
        setMessages((prev) =>
          prev.map((m) =>
            m.mqttStatus === 'sending' ? { ...m, mqttStatus: 'failed' as const } : m,
          ),
        );
      }
      if (s === 'connected' && !deviceRef.current) {
        rfHeardNodeIds.current.clear();
        startGpsInterval();
        const mqttOnlyState = buildMeshtasticMqttOnlyChannelState();
        if (mqttOnlyState.channelConfigs.length > 0) {
          const mqttOnlyConfigs = mqttOnlyState.channelConfigs.map((c) => ({
            index: c.index,
            name: c.name,
            role: c.role,
            psk: c.psk,
            uplinkEnabled: c.uplinkEnabled ?? true,
            downlinkEnabled: c.downlinkEnabled ?? true,
            positionPrecision: c.positionPrecision ?? 0,
          }));
          setChannels(mqttOnlyState.channels);
          setChannelConfigs(mqttOnlyConfigs);
          channelConfigsRef.current = mqttOnlyConfigs;
          pushMqttChannelKeys();
        }
        const persistedLastRf = loadPersistedLastRfSelfNodeId();
        if (persistedLastRf > 0) lastRfSelfNodeIdRef.current = persistedLastRf;
        const virtualId = ensureNonConflictingVirtualNodeId();
        const mqttOnlyId = resolveMqttOnlyFromNodeId(lastRfSelfNodeIdRef.current, virtualId);
        myNodeNumRef.current = mqttOnlyId;
        setState((prev) => ({ ...prev, myNodeNum: mqttOnlyId }));
        console.debug(
          `[useMeshtasticRuntime] MQTT-only identity: from=${formatMeshtasticNodeId(mqttOnlyId)} source=${mqttOnlyIdentitySource(lastRfSelfNodeIdRef.current)}`,
        );
        let mqttSelfNodeToPersist: MeshNode | undefined;
        updateNodes((prev) => {
          const updated = new Map(prev);
          if (lastRfSelfNodeIdRef.current > 0 && mqttOnlyId === lastRfSelfNodeIdRef.current) {
            const staleVirtualId = virtualNodeIdRef.current;
            if (staleVirtualId !== mqttOnlyId) {
              updated.delete(staleVirtualId);
              void window.electronAPI.db.deleteNode(staleVirtualId).catch((e: unknown) => {
                console.debug(
                  '[useMeshtasticRuntime] deleteNode stale virtual ' + errLikeToLogString(e),
                );
              });
            }
            const existing = updated.get(mqttOnlyId) ?? emptyNode(mqttOnlyId);
            const rfNode: MeshNode = {
              ...existing,
              node_id: mqttOnlyId,
              role: existing.role ?? ROLE_CLIENT,
              hops_away: 0,
              via_mqtt: true,
              heard_via_mqtt: true,
              heard_via_mqtt_only: true,
            };
            updated.set(mqttOnlyId, rfNode);
            mqttSelfNodeToPersist = rfNode;
            return updated;
          }
          const existing = updated.get(virtualId) ?? emptyNode(virtualId);
          const virtualNode: MeshNode = {
            ...existing,
            node_id: virtualId,
            long_name: MQTT_ONLY_VIRTUAL_LONG_NAME,
            role: ROLE_CLIENT,
            hops_away: 0,
            source: 'mqtt',
            via_mqtt: true,
            heard_via_mqtt: true,
            heard_via_mqtt_only: true,
          };
          updated.set(virtualId, virtualNode);
          mqttSelfNodeToPersist = virtualNode;
          return updated;
        });
        if (mqttSelfNodeToPersist) persistMeshtasticNode(mqttSelfNodeToPersist);
        // Periodic NodeInfo broadcast so other nodes see this client (every 5 min)
        if (mqttPresenceIntervalRef.current) clearInterval(mqttPresenceIntervalRef.current);
        const sendPresence = () => {
          if (deviceRef.current || mqttStatusRef.current !== 'connected') {
            if (mqttPresenceIntervalRef.current) {
              clearInterval(mqttPresenceIntervalRef.current);
              mqttPresenceIntervalRef.current = null;
            }
            return;
          }
          const presenceFrom = resolveMqttOnlyFromNodeId(
            lastRfSelfNodeIdRef.current,
            virtualNodeIdRef.current,
          );
          const selfNode = getIdentityNode(meshtasticIdentityIdRef.current, presenceFrom);
          const useRealIdentity =
            lastRfSelfNodeIdRef.current > 0 && presenceFrom === lastRfSelfNodeIdRef.current;
          const presenceMqtt = resolveMeshtasticMqttPublishFieldsForChannel(
            0,
            channelConfigsRef.current,
            loadMeshtasticMqttManualChannelPsks(),
            meshtasticMqttPublishOpts(true),
          );
          if (!presenceMqtt.channelName) return;
          window.electronAPI.mqtt
            .publishNodeInfo({
              from: presenceFrom,
              longName:
                useRealIdentity && selfNode?.long_name
                  ? selfNode.long_name
                  : MQTT_ONLY_VIRTUAL_LONG_NAME,
              shortName: useRealIdentity && selfNode?.short_name ? selfNode.short_name : 'MQTT',
              channelName: presenceMqtt.channelName,
              pskBase64: presenceMqtt.pskBase64,
              publishJsonMirror: presenceMqtt.publishJsonMirror,
            })
            .catch((e: unknown) => {
              console.warn(
                'mcL1341 [useMeshtasticRuntime] MQTT presence publish failed ' +
                  errLikeToLogString(e),
              );
            });
        };
        if (mqttPresenceInitTimerRef.current) clearTimeout(mqttPresenceInitTimerRef.current);
        // Announce immediately so early MQTT-only messages are not dropped by peers awaiting node identity.
        sendPresence();
        mqttPresenceInitTimerRef.current = setTimeout(sendPresence, 10_000);
        mqttPresenceIntervalRef.current = setInterval(sendPresence, 5 * 60 * 1000);
      } else if (s !== 'connected') {
        if (!deviceRef.current) {
          myNodeNumRef.current = 0;
          setMeshtasticConnectedMyNodeNum(0);
          setState((prev) => ({ ...prev, myNodeNum: 0 }));
        }
        if (mqttPresenceIntervalRef.current) {
          clearInterval(mqttPresenceIntervalRef.current);
          mqttPresenceIntervalRef.current = null;
        }
      }
    });

    const unsubNode = window.electronAPI.mqtt.onNodeUpdate((rawNode) => {
      if (!shouldIngestMeshtasticMqttLive(getStoredMeshProtocol(), !!deviceRef.current)) {
        return;
      }
      const nodeUpdate = rawNode as Partial<MeshNode> & {
        node_id: number;
        from_mqtt?: boolean;
        protocol?: 'meshtastic' | 'meshcore';
        positionWarning?: string | null;
        neighbors?: MeshNeighbor[];
        portnum?: number;
        /** Coalesce window accumulator — every portnum seen for this node before flush. */
        portnums?: number[];
      };
      const envRecordedAt = takeEnvironmentNodeUpdateMarker(nodeUpdate);
      if (!nodeUpdate.node_id) return;

      if (shouldSuppressMeshtasticNodeHear(nodeUpdate.node_id, getConnectedMeshcoreBleMac())) {
        return;
      }

      // Record every coalesced noisy portnum (merge keeps the full set, not only the last).
      const noisePorts =
        Array.isArray(nodeUpdate.portnums) && nodeUpdate.portnums.length > 0
          ? nodeUpdate.portnums
          : nodeUpdate.portnum != null
            ? [nodeUpdate.portnum]
            : [];
      for (const portnum of noisePorts) {
        if (typeof portnum === 'number') {
          useDiagnosticsStore.getState().recordNoisePort(nodeUpdate.node_id, portnum);
        }
      }

      // Skip if protocol doesn't match current mode (backward compat: no protocol = process)
      if (nodeUpdate.protocol && nodeUpdate.protocol !== getStoredMeshProtocol()) {
        return;
      }

      // Handle neighbor info from MQTT. Replace the list; keeping the first non-empty
      // rows pinned a stale reporter in the cap and hid later neighbors.
      if (nodeUpdate.neighbors && nodeUpdate.neighbors.length > 0) {
        const record: NeighborInfoRecord = {
          nodeId: nodeUpdate.node_id,
          neighbors: capAndDedupeMeshNeighbors(nodeUpdate.neighbors),
          timestamp: Date.now(),
        };
        setNeighborInfo((prev) => {
          const updated = new Map(prev);
          updated.set(nodeUpdate.node_id, record);
          return capNeighborInfoReporterMap(updated);
        });
        const neighborIdentityId =
          meshtasticIdentityIdRef.current ?? meshtasticPendingDriverIdentityRef.current;
        if (neighborIdentityId) upsertNeighborInfo(neighborIdentityId, record);
      }

      const mqttIdentityId = resolveMeshtasticStoreIdentityId();
      const existing =
        getIdentityNode(mqttIdentityId, nodeUpdate.node_id) ?? emptyNode(nodeUpdate.node_id);
      const node = buildMeshtasticMqttNode({
        existing,
        update: nodeUpdate,
        heardViaRF: rfHeardNodeIds.current.has(nodeUpdate.node_id),
        isActiveVirtualIdentity:
          !deviceRef.current && nodeUpdate.node_id === virtualNodeIdRef.current,
      });
      // Commit now rather than via the coalesced queue: a deferred full-record snapshot would
      // overwrite newer RF fields at flush and could resurrect a node deleted in the window.
      commitNodeRecordNow(mqttIdentityId, meshNodeToNodeRecord(node));
      persistMeshtasticNode(node);
      if (getStoredMeshProtocol() === 'meshtastic') {
        useDiagnosticsStore
          .getState()
          .processNodeUpdate(
            node,
            getIdentityNode(meshtasticIdentityIdRef.current, myNodeNumRef.current) ?? null,
            myNodeNumRef.current,
            MESHTASTIC_CAPABILITIES,
          );
      }
      if (nodeUpdate.latitude != null && nodeUpdate.longitude != null) {
        if (validateCoords(nodeUpdate.latitude, nodeUpdate.longitude).valid) {
          usePositionHistoryStore
            .getState()
            .recordPosition(nodeUpdate.node_id, nodeUpdate.latitude, nodeUpdate.longitude);
        }
      }
      if (typeof envRecordedAt === 'number') {
        const reading = environmentReadingFromNodePatch(nodeUpdate);
        const identityId = meshtasticIdentityIdRef.current;
        if (reading && identityId) {
          recordEnvironmentReading('meshtastic', identityId, nodeUpdate.node_id, reading, 'mqtt');
        }
      }
    });

    const unsubMsg = window.electronAPI.mqtt.onMessage((rawMsg) => {
      if (!shouldIngestMeshtasticMqttLive(getStoredMeshProtocol(), !!deviceRef.current)) {
        return;
      }
      const msg = normalizeMeshtasticMqttChatMessage(rawMsg);
      if (!msg) return;
      if (isLoraSenderBlocked('meshtastic', msg.sender_id)) return;
      const selfNodeNum = myNodeNumRef.current || lastRfSelfNodeIdRef.current;
      const selfPublicKeyHex =
        selfNodeNum > 0
          ? getIdentityNode(meshtasticIdentityIdRef.current, selfNodeNum)?.public_key_hex
          : undefined;
      if (
        isMeshtasticMqttThirdPartyDm(
          msg,
          meshtasticMqttOwnNodeIds(
            myNodeNumRef.current,
            virtualNodeIdRef.current,
            lastRfSelfNodeIdRef.current,
            ownNodeNumsForPublicKey(getOwnNodeHistorySnapshot(), selfPublicKeyHex),
          ),
        )
      ) {
        return;
      }

      if (msg.sender_id) {
        ensureNodeExists(msg.sender_id, 'mqtt');
      }
      // Record MQTT path before dedup check (captures all copies, new and duplicate). Skip packetId 0 (no unique id per protobuf).
      const rawPacketId = Number(msg.packetId);
      const packetId = rawPacketId >>> 0;
      if (
        getStoredMeshProtocol() === 'meshtastic' &&
        msg.sender_id &&
        Number.isInteger(rawPacketId) &&
        packetId !== 0
      ) {
        useDiagnosticsStore.getState().recordPacketPath(packetId, msg.sender_id, {
          transport: 'mqtt',
          timestamp: Date.now(),
        });
      }

      const applyDuplicateMqttPacketUpgrade = (): void => {
        if (getStoredMeshProtocol() === 'meshtastic') {
          useDiagnosticsStore.getState().recordDuplicate(msg.sender_id);
        }
        const storeId = resolveMeshtasticStoreIdentityId();
        // Upgrade receivedVia to 'both' if this packet was already saved via RF
        setMessages((prev) =>
          prev.map((m) =>
            meshtasticPacketIdsEqual(m.packetId, packetId) && m.receivedVia === 'rf'
              ? { ...m, receivedVia: 'both' as const, packetId }
              : m,
          ),
        );
        if (storeId) {
          const storeMsgs = messageRecordsToChatMessages(
            Object.values(useMessageStore.getState().messages[storeId] ?? {}),
          );
          for (const m of storeMsgs) {
            if (meshtasticPacketIdsEqual(m.packetId, packetId) && m.receivedVia === 'rf') {
              upsertMessage(
                storeId,
                chatMessageToMessageRecord({ ...m, receivedVia: 'both', packetId }),
              );
            }
          }
        }
        meshtasticIngestSessionRef.current?.markPacketSeen(msg.sender_id, packetId);
        if (packetId !== 0 && storeId) {
          void window.electronAPI.db
            .updateMessageReceivedVia(storeId, packetId, null, msg.sender_id)
            .catch((e: unknown) => {
              console.debug(
                '[useMeshtasticRuntime] updateMessageReceivedVia failed ' + errLikeToLogString(e),
              );
            });
        }
      };
      // Packet ID dedup (catches our own uplink echoes)
      if (packetId !== 0 && isDuplicate(msg.sender_id, packetId)) {
        applyDuplicateMqttPacketUpgrade();
        return;
      }

      const normalizedPacketId = normalizeMeshtasticPacketId(msg.packetId);
      const mqttTreatAsBacklog = mqttMessageTreatAsHistory(
        Date.now(),
        mqttReconnectBacklogUntilRef.current,
      );
      const mqttMsg: ChatMessage = {
        ...msg,
        ...(normalizedPacketId !== undefined ? { packetId: normalizedPacketId } : {}),
        receivedVia: 'mqtt',
        isHistory: mqttTreatAsBacklog || undefined,
      };
      const storeId = resolveMeshtasticStoreIdentityId();
      const dedupSource = getIdentityChatMessages(storeId);
      const mqttWithPreviews = enrichMeshtasticReplyPreviews(mqttMsg, dedupSource, getNodeName);

      const applyCrossTransportMqttUpgrade = (crossDup: ChatMessage): void => {
        setMessages((prev) => {
          const { messages: next, matched } = mapMeshtasticCrossTransportUpgrade(
            prev,
            mqttWithPreviews,
          );
          if (!matched) return prev;
          return next;
        });
        if (storeId) {
          const { messages: storeNext, matched } = mapMeshtasticCrossTransportUpgrade(
            dedupSource,
            mqttWithPreviews,
          );
          if (matched) {
            for (const m of storeNext) {
              if (m.receivedVia === 'both') {
                upsertMessage(storeId, chatMessageToMessageRecord(m));
              }
            }
          }
        }
        const pid =
          normalizedPacketId !== undefined && normalizedPacketId !== 0
            ? normalizedPacketId
            : normalizeMeshtasticPacketId(crossDup.packetId);
        if (pid !== undefined && pid !== 0) {
          isDuplicate(mqttWithPreviews.sender_id, pid); // registers as seen to suppress future duplicates
          meshtasticIngestSessionRef.current?.markPacketSeen(mqttWithPreviews.sender_id, pid);
          if (storeId) {
            void window.electronAPI.db
              .updateMessageReceivedVia(storeId, pid, null, mqttWithPreviews.sender_id)
              .catch((e: unknown) => {
                console.debug(
                  '[useMeshtasticRuntime] updateMessageReceivedVia failed ' + errLikeToLogString(e),
                );
              });
          }
        }
      };
      const crossDup = findMeshtasticCrossTransportDuplicate(dedupSource, mqttWithPreviews);
      if (crossDup) {
        applyCrossTransportMqttUpgrade(crossDup);
        return;
      }

      const applyStoreForwardMqttUpgrade = (): void => {
        setMessages((prev) =>
          prev.map((m) =>
            meshtasticStoreForwardContentMatch(m, mqttWithPreviews)
              ? { ...m, viaStoreForward: true }
              : m,
          ),
        );
        if (storeId) {
          for (const row of Object.values(useMessageStore.getState().messages[storeId] ?? {})) {
            const chat = messageRecordToChatMessage(row);
            if (meshtasticStoreForwardContentMatch(chat, mqttWithPreviews)) {
              upsertMessage(
                storeId,
                chatMessageToMessageRecord({ ...chat, viaStoreForward: true }),
              );
              break;
            }
          }
        }
      };
      const sfDup = mqttWithPreviews.viaStoreForward
        ? findMeshtasticStoreForwardDuplicate(dedupSource, mqttWithPreviews)
        : undefined;
      if (sfDup) {
        applyStoreForwardMqttUpgrade();
        return;
      }

      const isSameMqttMessage = (m: ChatMessage) =>
        m.sender_id === mqttWithPreviews.sender_id &&
        m.timestamp === mqttWithPreviews.timestamp &&
        m.payload === mqttWithPreviews.payload &&
        m.channel === mqttWithPreviews.channel &&
        (m.to ?? undefined) === (mqttWithPreviews.to ?? undefined);
      const alreadyStored = dedupSource.some(isSameMqttMessage);
      // Ordered by when it reached this app, not by the gateway radio's clock. A copy already in
      // the store keeps its earlier receipt, and the save carries that receipt too, in case the
      // first save never reached SQLite (which keeps the first saved row).
      const storedCopy = alreadyStored ? dedupSource.find(isSameMqttMessage) : undefined;
      const mqttReceived: ChatMessage = storedCopy
        ? {
            ...mqttWithPreviews,
            ...(storedCopy.receivedAt != null ? { receivedAt: storedCopy.receivedAt } : {}),
          }
        : { ...mqttWithPreviews, receivedAt: nextChatReceivedAt() };
      setMessages((prev) => {
        if (prev.some(isSameMqttMessage)) return prev;
        return trimChatMessagesToMax([...prev, mqttReceived], MAX_IN_MEMORY_CHAT_MESSAGES);
      });
      if (storeId) {
        upsertMessage(storeId, chatMessageToMessageRecord(mqttReceived));
      }
      // TAK gets it only under a bound identity, not while the app reconnects to the radio.
      if (meshtasticIdentityIdRef.current) {
        if (!mqttTreatAsBacklog && !alreadyStored) {
          relayMeshtasticChatToTak(storeId, mqttWithPreviews);
        }
      }
      persistMeshtasticMessage(
        mqttReceived,
        meshtasticDbIdentityId(meshtasticIdentityIdRef.current),
      );
    });

    const unsubBrokerRaw = window.electronAPI.mqtt.onBrokerRaw((payload) => {
      if (
        !isMeshtasticMqttProxyActive(
          readLiveMeshtasticModuleConfigs(
            meshtasticIdentityIdRef.current,
            moduleConfigsRef.current,
          ),
        )
      ) {
        return;
      }
      void mqttClientProxyBridgeRef.current?.handleBrokerRaw(
        payload.topic,
        payload.payload,
        payload.retained,
      );
    });

    const unsubTraceRouteMqtt = window.electronAPI.mqtt.onTraceRouteReply((payload) => {
      if (payload.protocol !== 'meshtastic') return;
      if (!shouldIngestMeshtasticMqttLive(getStoredMeshProtocol(), !!deviceRef.current)) {
        return;
      }
      const rd = {
        route: payload.route as readonly number[],
        routeBack: payload.routeBack as readonly number[],
      };
      setTraceRouteResults((prev) =>
        mergeMeshtasticTraceRouteIntoResultsMap(prev, payload.meshFrom, rd, undefined),
      );
    });

    return () => {
      unsubStatus();
      unsubNode();
      unsubMsg();
      unsubBrokerRaw();
      unsubTraceRouteMqtt();
      if (mqttPresenceInitTimerRef.current) {
        clearTimeout(mqttPresenceInitTimerRef.current);
        mqttPresenceInitTimerRef.current = null;
      }
      if (mqttPresenceIntervalRef.current) {
        clearInterval(mqttPresenceIntervalRef.current);
        mqttPresenceIntervalRef.current = null;
      }
    };
  }, [
    updateNodes,
    isDuplicate,
    startGpsInterval,
    ensureNodeExists,
    getNodeName,
    ensureNonConflictingVirtualNodeId,
    resolveMeshtasticStoreIdentityId,
    state.myNodeNum,
    pushMqttChannelKeys,
  ]);

  // Cleanup on unmount — disconnect before unsubscribing so toDevice stays defined for SDK close.
  useEffect(() => {
    return () => {
      serialRediscoveryStopRef.current?.();
      serialRediscoveryStopRef.current = null;
      clearConfigureTimeout();
      stopWatchdog();
      stopGpsInterval();
      isReconnectingRef.current = false;
      reconnectConnectInFlightRef.current = false;
      const device = deviceRef.current;
      deviceRef.current = null;
      if (device) {
        void safeDisconnect(device)
          .catch((e: unknown) => {
            console.debug('[useMeshtasticRuntime] unmount safeDisconnect ' + errLikeToLogString(e));
          })
          .finally(() => {
            cleanupSubscriptions();
          });
      } else {
        cleanupSubscriptions();
      }
    };
  }, [cleanupSubscriptions, clearConfigureTimeout, stopWatchdog, stopGpsInterval]);

  const applyMeshtasticForeignLoraFromLog = useCallback(
    (message: string) => {
      if (myNodeNumRef.current === 0) return;
      const match = matchForeignLoraFromMeshtasticLog(message);
      if (!match) return;
      const meshcoreSelfId = getMeshcoreDiagnosticsSelfNodeId();
      const senderId = match.packetClass === 'meshcore' ? match.senderId : undefined;
      let displayName: string | undefined;
      if (match.packetClass === 'meshcore' && meshcoreSelfId > 0 && senderId === meshcoreSelfId) {
        const selfNode =
          getMergedNodesForForeignLoraDiagnostics(readIdentityNodes()).get(meshcoreSelfId);
        displayName = selfNode?.long_name ?? selfNode?.short_name;
      }
      useDiagnosticsStore
        .getState()
        .recordForeignLora(
          myNodeNumRef.current,
          match.packetClass,
          match.rssi,
          match.snr,
          senderId,
          () => getMergedNodesForForeignLoraDiagnostics(readIdentityNodes()),
          'meshtastic-rf',
          undefined,
          displayName,
        );
    },
    [readIdentityNodes],
  );

  const requestStoreForwardHistoryRef = useRef<
    (options?: {
      serverNodeId?: number;
      manual?: boolean;
    }) => Promise<RequestStoreForwardHistoryResult>
  >(() => Promise.resolve({ ok: false, code: 'no_server' }));

  const requestStoreForwardHistory = useCallback(
    async (options?: {
      serverNodeId?: number;
      manual?: boolean;
    }): Promise<RequestStoreForwardHistoryResult> => {
      const manual = options?.manual === true;
      let serverNodeId = options?.serverNodeId ?? lastSfHeartbeatServerRef.current;
      let heartbeatPeriod = lastSfHeartbeatPeriodRef.current;

      if (serverNodeId == null || manual) {
        const resolved = resolveStoreForwardServerFromObservedPackets(
          storeForwardMessagesRef.current,
          serverNodeId ?? lastSfHeartbeatServerRef.current,
        );
        if (resolved) {
          serverNodeId = resolved.serverNodeId;
          if (resolved.heartbeatPeriod > 0) {
            heartbeatPeriod = resolved.heartbeatPeriod;
          }
        }
      }

      if (serverNodeId == null) {
        if (!manual) {
          console.debug(
            '[useMeshtasticRuntime] Store & Forward history skipped: no server node yet',
          );
        }
        return { ok: false, code: 'no_server' };
      }

      const myNode = myNodeNumRef.current;
      const activeDevice = deviceRef.current;
      if (!myNode || !activeDevice || !deviceConfiguredRef.current) {
        if (!manual) {
          console.debug(
            '[useMeshtasticRuntime] Store & Forward history skipped: radio not configured',
          );
        }
        return { ok: false, code: 'not_configured' };
      }

      const sfCfg = readLiveMeshtasticModuleConfigs(
        meshtasticIdentityIdRef.current,
        moduleConfigsRef.current,
      ).storeForward as { isServer?: boolean } | undefined;
      if (sfCfg?.isServer === true) {
        return { ok: false, code: 'local_is_server' };
      }

      const now = Date.now();
      const channel = lastSfHeartbeatChannelRef.current;

      const historyTuning = resolveStoreForwardHistoryTuning(getStoreForwardHistoryProfile());

      if (!manual) {
        const skip = resolveStoreForwardAutoFetchSkip({
          historyTuning,
          now,
          alreadyRequested: sfHistoryRequestedServersRef.current.has(serverNodeId),
          lastFetchMs: getLastSfHistoryFetchMs(serverNodeId),
          lastDisconnectMs: lastRfDisconnectAtRef.current,
        });
        if (skip) return skip;
      }

      const serverNode = getIdentityNode(meshtasticIdentityIdRef.current, serverNodeId);
      const destPublicKey = resolveMeshtasticDestPublicKeyBytes({
        publicKeyHex: serverNode?.public_key_hex,
      });
      if (!destPublicKey) {
        // Router key is missing. Ask for NODEINFO and stop. Do not reserve this
        // session or record a fetch cooldown — history was not requested.
        requestStoreForwardRouterNodeInfo({
          device: activeDevice,
          myNode,
          serverNodeId,
          selfNode: getIdentityNode(meshtasticIdentityIdRef.current, myNode),
          now,
          lastNodeInfoRequestAt: lastNodeInfoRequestAtRef.current,
        });
        return { ok: false, code: 'missing_router_key' };
      }

      if (!manual) {
        if (
          !reserveStoreForwardHistoryRequest(sfHistoryRequestedServersRef.current, serverNodeId)
        ) {
          return { ok: false, code: 'already_requested' };
        }
      }

      // Attach publicKey on CLIENT_HISTORY only after a successful SharedContact push.
      // If that push fails, omit the wire key so firmware can auto-PKI from NodeDB.
      const radioHasMatchingDestKey =
        serverNode != null &&
        (await pushStoreForwardSharedContact({
          device: activeDevice,
          myNode,
          serverNodeId,
          serverNode,
          destPublicKey,
        }));

      const packetId = (Math.floor(Math.random() * 0xfffffffe) + 1) >>> 0; // NOSONAR non-crypto Meshtastic packet id
      const toRadioBytes = buildStoreForwardHistoryToRadioBytes({
        from: myNode,
        to: serverNodeId,
        channel,
        packetId,
        windowMinutes: resolveAutoStoreForwardHistoryWindowMinutes(heartbeatPeriod),
        messageCap: manual ? SF_MANUAL_HISTORY_MESSAGE_CAP : historyTuning.messageCap,
        ...(radioHasMatchingDestKey && destPublicKey ? { publicKey: destPublicKey } : {}),
      });
      // Routing NAKs for this id (e.g. PKI_SEND_FAIL_PUBLIC_KEY) must not fail a pending chat row.
      registerMeshtasticNonChatWirePacketId(packetId);
      registerSfHistoryWirePacket(
        packetId,
        serverNodeId,
        manual ? null : sfHistoryRequestedServersRef.current,
      );
      // Record before write: a local PKI NAK can arrive before the write promise resolves;
      // clearSfHistoryFetchForWirePacket must see an existing cooldown entry to clear.
      recordSfHistoryFetch(serverNodeId, now);

      try {
        await writeToRadioWithoutQueue(activeDevice, toRadioBytes);
        console.debug(
          `[useMeshtasticRuntime] Store & Forward CLIENT_HISTORY sent to 0x${serverNodeId.toString(16)} ch=${channel} manual=${manual}`,
        );
        return { ok: true };
      } catch (e: unknown) {
        clearSfHistoryFetch(serverNodeId);
        if (!manual) {
          releaseStoreForwardHistoryRequest(sfHistoryRequestedServersRef.current, serverNodeId);
        }
        console.error(
          'mcL1342 [useMeshtasticRuntime] Store & Forward history request failed ' +
            errLikeToLogString(e),
        );
        return { ok: false, code: 'send_failed' };
      }
    },
    [],
  );

  useEffect(() => {
    requestStoreForwardHistoryRef.current = requestStoreForwardHistory;
  }, [requestStoreForwardHistory]);

  /** All transports use `ConnectionDriver.connect`; SDK handlers stay in `wireSubscriptions`. */
  const openMeshtasticTransport = useCallback(
    async (
      type: ConnectionType,
      fields: {
        httpAddress?: string;
        blePeripheralId?: string;
        lastSerialPortId?: string | null;
        reopen?: boolean;
        retry?: boolean;
      },
    ): Promise<{ device: MeshDevice; driverIdentityId: string; transportId: string }> => {
      const transportOpts = rfConnectionTransportOpts(type, fields);
      const params = meshtasticTransportParams(transportOpts.type, {
        peripheralId: transportOpts.type === 'ble' ? transportOpts.blePeripheralId : undefined,
        portSignature:
          transportOpts.type === 'serial'
            ? (transportOpts.lastSerialPortId ?? undefined)
            : undefined,
        host:
          transportOpts.type === 'http' || transportOpts.type === 'tcp'
            ? transportOpts.httpAddress
            : undefined,
        reopen: fields.reopen,
        retry: fields.retry,
      });
      const { identityId, transportId } = await connectionDriver.connect('meshtastic', params);
      // Read this open's slot, not the identity's first slot: a superseded attempt can still be
      // present until its cleanup releases it.
      const device = connectionDriver.getSlot(transportId)?.handle as MeshDevice | null;
      if (!device) {
        await connectionDriver.disconnectTransport(transportId).catch((e: unknown) => {
          console.debug(
            '[useMeshtasticRuntime] openMeshtasticTransport rollback ' + errLikeToLogString(e),
          );
        });
        throw new Error('[useMeshtasticRuntime] ConnectionDriver.connect returned no handle');
      }
      return { device, driverIdentityId: identityId, transportId };
    },
    [],
  );

  // ─── Wire up all event subscriptions for a device ─────────────
  const meshtasticRuntimeWireEffectsDeps = useMemo<MeshtasticRuntimeWireEffectsDeps>(
    () => ({
      channelConfigsRef,
      configureTargetNodeNumRef,
      configureTargetPersistRestoredRef,
      configureTimeoutRef,
      connectionParamsRef,
      deviceConfiguredRef,
      deviceGpsModeRef,
      deviceRef,
      handleConnectionLostRef,
      schedulePostCommitRebootRecoveryRef,
      clearPostCommitRebootRecoveryRef,
      isConfiguringRef,
      lastDataReceivedRef,
      lastNodeInfoRequestAtRef,
      lastRfDisconnectAtRef,
      lastRfSelfNodeIdRef,
      lastSfHeartbeatChannelRef,
      lastSfHeartbeatPeriodRef,
      lastSfHeartbeatServerRef,
      localLoraConfigTimerRef,
      meshtasticIdentityIdRef,
      meshtasticIngestSessionRef,
      meshtasticIngressDetachRef,
      mqttStatusRef,
      myNodeNumRef,
      ackMeshPacketIdByTempIdRef,
      pendingTracePacketIdToTargetRef,
      pendingTraceRequestsRef,
      refreshOurPositionRef,
      remoteAdminClientRef,
      remoteAdminStatusRef,
      requestStoreForwardHistoryRef,
      rfHeardNodeIds,
      sfHistoryRequestedServersRef,
      skipLocalLoraConfigRef,
      loraConfigRef,
      unsubscribesRef,
      virtualNodeIdRef,
      touchLastData,
      postConfigureSilence,
      // A radio that finishes its setup gets all attempts again. The waits still grow until a link
      // has held for about a minute: only then does the attempt that opened it end, because
      // configure() waits 60 s.
      onSetupFinished: () => {
        earlierReconnectAttemptsRef.current += reconnectAttemptRef.current;
        reconnectAttemptRef.current = 0;
      },
      applyOwnNodeBatteryFromDeviceMetrics,
      getNodeName,
      updateNodes,
      startWatchdog,
      stopWatchdog,
      cleanupSubscriptions,
      startGpsInterval,
      stopGpsInterval,
      isDuplicate,
      ensureNodeExists,
      clearConfigureTimeout,
      // isReconnectingRef only — not reconnectConnectInFlightRef. Manual prepareRfConnect clears
      // reconnecting while a superseded attempt may still hold in-flight; OR-ing would skip the
      // 60s configure watchdog on the new connect (which has no 90s reconnect budget).
      isBleReconnectAttemptActive: () => isReconnectingRef.current,
      isMqttProxyActive: () =>
        isMeshtasticMqttProxyActive(
          readLiveMeshtasticModuleConfigs(
            meshtasticIdentityIdRef.current,
            moduleConfigsRef.current,
          ),
        ),
      applyMeshtasticForeignLoraFromLog,
      emptyNode,
      setMeshtasticIdentityId,
      setState,
      setQueueStatus,
      setDeviceLogs,
      setTraceRouteResults,
      setNeighborInfo,
      setWaypoints,
      setModuleConfigs,
      setSecurityConfig,
      setLoraConfig,
      setConfigureTargetNodeNumState,
      setRemoteConfigSnapshot,
      setRemoteAdminStatus,
      setRemoteAdminError,
      setTelemetry,
      setSignalTelemetry,
      setEnvironmentTelemetry,
      setDeviceOwner,
      setDeviceGpsMode,
      setDeviceFixedPosition,
      setTelemetryDeviceUpdateInterval,
      setRawPackets,
      setRemoteHardwareMessages,
      setAudioMessages,
      setDetectionSensorEvents,
      setPingResponses,
      setIpTunnelMessages,
      setPaxCounterData,
      setMeshBeacons,
      setNodeStatuses,
      setSerialMessages,
      setStoreForwardMessages,
      setRangeTestPackets,
      setZpsMessages,
      setSimulatorPackets,
      setAtakMessages,
      setMapReports,
      setPrivateMessages,
      mqttClientProxyBridgeRef,
    }),
    [
      touchLastData,
      applyOwnNodeBatteryFromDeviceMetrics,
      getNodeName,
      updateNodes,
      startWatchdog,
      stopWatchdog,
      cleanupSubscriptions,
      startGpsInterval,
      stopGpsInterval,
      isDuplicate,
      ensureNodeExists,
      clearConfigureTimeout,
      applyMeshtasticForeignLoraFromLog,
      postConfigureSilence,
    ],
  );

  const wireSubscriptions = useCallback(
    (device: MeshDevice, type: ConnectionType, opts?: { driverIdentityId?: string }) => {
      attachMeshtasticRuntimeWireEffects(device, type, opts, meshtasticRuntimeWireEffectsDeps);
    },
    [meshtasticRuntimeWireEffectsDeps],
  );

  const restoreMqttOnlyChannelConfigs = useCallback(() => {
    if (deviceRef.current || mqttStatusRef.current !== 'connected') return;
    const mqttOnlyState = buildMeshtasticMqttOnlyChannelState();
    if (mqttOnlyState.channelConfigs.length === 0) return;
    const mqttOnlyConfigs = mqttOnlyState.channelConfigs.map((c) => ({
      index: c.index,
      name: c.name,
      role: c.role,
      psk: c.psk,
      uplinkEnabled: c.uplinkEnabled ?? true,
      downlinkEnabled: c.downlinkEnabled ?? true,
      positionPrecision: c.positionPrecision ?? 0,
    }));
    setChannels(mqttOnlyState.channels);
    setChannelConfigs(mqttOnlyConfigs);
    channelConfigsRef.current = mqttOnlyConfigs;
    pushMqttChannelKeys();
  }, [pushMqttChannelKeys]);

  // ─── Connection lost handler ──────────────────────────────────
  const nobleYieldReconnectNudgeRef = useRef(false);

  const handleConnectionLost = useCallback(() => {
    if (meshtasticExplicitDisconnectRef.current) {
      console.debug('[useMeshtasticRuntime] skip reconnect (user disconnect)');
      return;
    }
    if (connectionParamsRef.current?.type === 'ble' && getReticulumBleBondDesyncActive()) {
      console.debug(
        '[useMeshtasticRuntime] skip BLE reconnect — RNode bond recovery holds the adapter',
      );
      return;
    }
    if (
      connectionParamsRef.current?.type === 'ble' &&
      shouldSkipBleReconnectAfterExhaustion({
        bleExhausted: meshtasticBleReconnectExhaustedRef.current.isExhausted(),
        isReconnecting: isReconnectingRef.current,
      })
    ) {
      console.debug('[useMeshtasticRuntime] skip reconnect (BLE budget exhausted)');
      return;
    }
    // Single-owner: while a cycle is active, onLinkLost only dirties — never schedules after
    // await disconnect (MeshCore n7eal TCP parity / #792–#796).
    const wasReconnecting = isReconnectingRef.current;
    const linkLost = meshtasticRfReconnectRef.current.onLinkLost();
    reconnectGenerationRef.current += 1;
    if (!linkLost.shouldStartOwner) {
      meshtasticDeferredReconnectRef.current = true;
    }
    const afterNobleYieldRelease = nobleYieldReconnectNudgeRef.current;
    nobleYieldReconnectNudgeRef.current = false;
    if (!wasReconnecting) {
      if (afterNobleYieldRelease) {
        console.debug(
          '[useMeshtasticRuntime] Noble BLE yield released — initiating Meshtastic reconnect',
        );
      } else {
        console.warn('mcL1343 [useMeshtasticRuntime] Connection lost — initiating reconnect');
      }
      isReconnectingRef.current = true;
      earlierReconnectAttemptsRef.current = 0;
    } else if (afterNobleYieldRelease) {
      console.debug(
        '[useMeshtasticRuntime] Noble BLE yield released during reconnect — restarting reconnect cycle',
      );
    } else {
      console.warn(
        'mcL1344 [useMeshtasticRuntime] Connection lost during reconnect — restarting reconnect cycle',
      );
    }

    void (async () => {
      clearPostCommitRebootRecovery();
      deviceConfiguredRef.current = false;
      isConfiguringRef.current = false;
      setMeshtasticConfigurePhase(false);
      meshtasticIngestSessionRef.current?.setConfiguring(false);
      // Tear down GATT/SDK before unsubscribing so toDevice stays defined for disconnect.
      clearConfigureTimeout();
      const staleDevice = deviceRef.current;
      const driverIdentity =
        meshtasticIdentityIdRef.current ?? meshtasticPendingDriverIdentityRef.current;
      stopWatchdog();
      stopGpsInterval();
      deviceRef.current = null;
      myNodeNumRef.current = 0;
      restoreMqttOnlyChannelConfigs();
      // MQTT may stay up across RF link-loss; drop prior radio topic→index / PSKs (rf:none).
      pushMqttChannelKeys();
      meshtasticDriverConnectedRef.current = false;
      meshtasticPendingDriverIdentityRef.current = null;
      // Close through the driver only, and before anything is awaited. It opens and closes one at a
      // time, so a radio the user picks meanwhile opens after this. A later close would end that one:
      // it is on the same identity, and main has one session per kind of link.
      if (driverIdentity) {
        await connectionDriver.disconnect(driverIdentity).catch((e: unknown) => {
          console.debug(
            '[useMeshtasticRuntime] handleConnectionLost driver disconnect ' +
              errLikeToLogString(e),
          );
        });
      } else if (staleDevice) {
        await safeDisconnect(staleDevice).catch((e: unknown) => {
          console.debug(
            '[useMeshtasticRuntime] handleConnectionLost safeDisconnect ' + errLikeToLogString(e),
          );
        });
      }
      // After disconnect: detach wire effects / loss-watch (restores toDevice; never deletes).
      cleanupSubscriptions();
      // A newer connect or a cancel ended this reconnect cycle while the link was closing.
      if (!isReconnectingRef.current) return;
      // Owner (attempt finally / delay-abort) schedules follow-ups. Lost-handler must not
      // schedule when a cycle was already active — even if inFlight cleared during await.
      if (!linkLost.shouldStartOwner) {
        meshtasticDeferredReconnectRef.current = true;
        console.debug(
          meshtasticRfReconnectRef.current.phase === 'opening' ||
            reconnectConnectInFlightRef.current
            ? '[useMeshtasticRuntime] Connection lost — defer reconnect until in-flight open settles'
            : '[useMeshtasticRuntime] Connection lost during reconnect backoff — defer until delay settles',
        );
        return;
      }
      scheduleMeshtasticReconnectAttemptRef.current();
    })().catch((e: unknown) => {
      console.warn(
        'mcL1345 [useMeshtasticRuntime] handleConnectionLost async ' + errLikeToLogString(e),
      );
    });
  }, [
    clearConfigureTimeout,
    cleanupSubscriptions,
    stopWatchdog,
    stopGpsInterval,
    clearPostCommitRebootRecovery,
    pushMqttChannelKeys,
    restoreMqttOnlyChannelConfigs,
  ]);

  // Keep the ref in sync
  handleConnectionLostRef.current = handleConnectionLost;

  // ─── Reconnection with exponential backoff ────────────────────
  const attemptReconnect = useCallback(async () => {
    let opened: Awaited<ReturnType<typeof openMeshtasticTransport>> | undefined;
    const newestConnectAtStart = newestConnectGenerationRef.current;
    await runLoraRfReconnectAttempt({
      logTag: 'useMeshtasticRuntime',
      protocol: 'meshtastic',
      controller: meshtasticRfReconnectRef.current,
      getParams: () => connectionParamsRef.current,
      getTransportType: (p) => p.type,
      isBle: (p) => p.type === 'ble',
      getBlePeripheralId: (p) => (p.type === 'ble' ? p.blePeripheralId : undefined),
      isExplicitDisconnect: () => meshtasticExplicitDisconnectRef.current,
      isReconnecting: {
        get: () => isReconnectingRef.current,
        set: (v) => {
          isReconnectingRef.current = v;
        },
      },
      generation: {
        get: () => reconnectGenerationRef.current,
        set: (v) => {
          reconnectGenerationRef.current = v;
        },
      },
      attemptCounter: {
        get: () => reconnectAttemptRef.current,
        set: (v) => {
          reconnectAttemptRef.current = v;
        },
      },
      earlierAttempts: () => earlierReconnectAttemptsRef.current,
      deferredReconnect: {
        get: () => meshtasticDeferredReconnectRef.current,
        set: (v) => {
          meshtasticDeferredReconnectRef.current = v;
        },
      },
      connectInFlight: {
        get: () => reconnectConnectInFlightRef.current,
        set: (v) => {
          reconnectConnectInFlightRef.current = v;
        },
      },
      bleConnectInProgress: {
        get: () => bleConnectInProgressRef.current,
        set: (v) => {
          // The flag belongs to a connect that started since. A wake (null) is not one: its
          // reconnect waits for this attempt to end, and then sets the flag itself.
          const newestConnect = newestConnectGenerationRef.current;
          if (newestConnect !== null && newestConnect !== newestConnectAtStart) return;
          bleConnectInProgressRef.current = v;
        },
      },
      scheduleAttempt: () => {
        scheduleMeshtasticReconnectAttemptRef.current();
      },
      setReconnectingUi: (attempt) => {
        setState((s) => ({
          ...s,
          status: 'reconnecting',
          connectionLoss: true,
          reconnectAttempt: attempt,
        }));
      },
      setDisconnectedUi: () => {
        setState((s) =>
          s.status === 'reconnecting'
            ? {
                ...s,
                status: 'disconnected',
                connectionLoss: true,
              }
            : s,
        );
      },
      // USB radio re-enumerated mid-backoff: run the attempt now instead of waiting it out.
      onBackoffStart: ({ params, wake }) =>
        params.type === 'serial'
          ? startSerialBackoffNudge({
              port: params.serialPort ?? null,
              portId: params.lastSerialPortId,
              onReappeared: wake,
            })
          : undefined,
      overlapCheck: 'beforeOpening',
      // Keyed by transport: the identity can already hold the slot of the connect that replaced us.
      disconnectIdentity: releaseMeshtasticOpen,
      onMissingParams: () => {
        setState((s) => ({
          ...s,
          status: 'disconnected',
          connectionType: null,
          connectionLoss: false,
          batteryPercent: undefined,
          batteryCharging: undefined,
        }));
      },
      onExhausted: async (params) => {
        cleanupSubscriptions();
        stopWatchdog();
        stopGpsInterval();
        if (params.type === 'ble') {
          bleConnectInProgressRef.current = false;
          meshtasticBleReconnectExhaustedRef.current.markExhausted();
          console.debug(
            '[useMeshtasticRuntime] BLE reconnect budget exhausted — latch until user reconnect',
          );
        }
        const exhaustedSerialPort = params.type === 'serial' ? (params.serialPort ?? null) : null;
        if (params.type === 'serial') {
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
                meshtasticExplicitDisconnectRef.current ||
                connectionParamsRef.current?.type !== 'serial'
              ) {
                return;
              }
              persistSerialPortIdentity(port);
              if (connectionParamsRef.current?.type === 'serial') {
                connectionParamsRef.current.serialPort = port;
                connectionParamsRef.current.lastSerialPortId =
                  (port as SerialPort & { portId?: string }).portId ??
                  connectionParamsRef.current.lastSerialPortId;
              }
              setState((s) => ({
                ...s,
                serialNeedsReselect: false,
                connectionLoss: true,
                status: 'reconnecting',
              }));
              isReconnectingRef.current = true;
              reconnectAttemptRef.current = 0;
              earlierReconnectAttemptsRef.current = 0;
              // Re-enter through the controller after markExhausted (idle → owner).
              const linkLost = meshtasticRfReconnectRef.current.onLinkLost();
              reconnectGenerationRef.current += 1;
              if (linkLost.shouldStartOwner) {
                scheduleMeshtasticReconnectAttemptRef.current();
              } else {
                meshtasticDeferredReconnectRef.current = true;
              }
            },
            onTimeout: () => {
              void forgetLostSerialPort('meshtastic', exhaustedSerialPort);
            },
          });
        }
        deviceRef.current = null;
        meshtasticDriverConnectedRef.current = false;
        meshtasticPendingDriverIdentityRef.current = null;
        setState((s) => ({
          ...s,
          status: 'disconnected',
          connectionType: params.type === 'serial' ? 'serial' : null,
          connectionLoss: true,
          serialNeedsReselect: params.type === 'serial',
          batteryPercent: undefined,
          batteryCharging: undefined,
        }));
      },
      runOpenAndAttach: async (ctx, params) => {
        const { generation, attemptActive, lateTransport } = ctx;
        const bleBondRecoveryBlocks = () =>
          params.type === 'ble' && getReticulumBleBondDesyncActive();
        const isSuperseded = () =>
          reconnectGenerationRef.current !== generation ||
          !attemptActive() ||
          bleBondRecoveryBlocks();
        if (isSuperseded()) {
          throw new Error('Reconnect superseded before open');
        }
        opened = await openMeshtasticTransport(params.type, {
          httpAddress: params.httpAddress,
          blePeripheralId: params.blePeripheralId,
          lastSerialPortId: params.lastSerialPortId,
          reopen: true,
        });
        const { device, driverIdentityId, transportId } = opened;
        if (isSuperseded()) {
          await lateTransport.cleanup(transportId);
          throw new Error('Reconnect superseded after open');
        }
        deviceRef.current = device;
        meshtasticDriverConnectedRef.current = true;
        setChannels([{ index: 0, name: 'Primary' }]);
        setChannelConfigs([]);
        channelConfigsRef.current = [];
        // Auto-reconnect does not go through prepareRfConnect — drop prior-radio firmware
        // before wire effects so set_fixed_position cannot use the previous node's version.
        firmwareVersionRef.current = undefined;
        setState((s) => ({ ...s, firmwareVersion: undefined }));
        wireSubscriptions(device, params.type, { driverIdentityId });
        if (isSuperseded()) {
          await lateTransport.cleanup(transportId);
          throw new Error('Reconnect superseded before configure');
        }
        isConfiguringRef.current = true;
        setMeshtasticConfigurePhase(true);
        meshtasticIngestSessionRef.current?.setConfiguring(true);
        await configureMeshtasticDeviceWithRetry(device, {
          logTag: 'useMeshtasticRuntime reconnect',
        });

        if (isSuperseded()) {
          await lateTransport.cleanup(transportId);
          throw new Error('Reconnect superseded during configure');
        }
        if (
          !(await verifyGattRfLink(
            params.type === 'ble' || params.type === 'serial' || params.type === 'http'
              ? params.type
              : 'tcp',
            'meshtastic',
          ))
        ) {
          await lateTransport.cleanup(transportId);
          throw new Error('RF link lost after reconnect configure');
        }
        if (isSuperseded()) {
          await lateTransport.cleanup(transportId);
          throw new Error('Reconnect superseded after configure');
        }

        // Success — configure() completed; force UI out of Connecting even if DeviceConfigured
        // status events were missed under dual-radio BLE load.
        console.debug(
          `[useMeshtasticRuntime] Reconnect succeeded on attempt ${meshtasticRfReconnectRef.current.attempt}`,
        );
        if (params.type === 'serial' && connectionParamsRef.current) {
          connectionParamsRef.current.serialPort = getSerialPortFromMeshTransport(device.transport);
        }
        reconnectAttemptRef.current = 0;
        isReconnectingRef.current = false;
        meshtasticDeferredReconnectRef.current = false;
        meshtasticRfReconnectRef.current.markSuccess();
        meshtasticBleReconnectExhaustedRef.current.clear();
        deviceConfiguredRef.current = true;
        isConfiguringRef.current = false;
        setMeshtasticConfigurePhase(false);
        setState((s) => ({
          ...s,
          status: 'configured',
          serialNeedsReselect: false,
          connectionLoss: false,
        }));
        requestChatOutboxDrain('meshtastic');
      },
      onAttemptError: async (err, { generation, lateTransport }) => {
        // Something else owns the session now: a connect, a disconnect, or the next reconnect. The
        // state below is theirs, so release our own link only. Going to sleep also ends an attempt,
        // but leaves its device in place; then the state is still ours to clear.
        if (reconnectGenerationRef.current !== generation && deviceRef.current !== opened?.device) {
          await lateTransport.cleanup(opened?.transportId);
          console.debug(
            '[useMeshtasticRuntime] replaced reconnect attempt ended ' + errLikeToLogString(err),
          );
          return 'defer';
        }
        clearMeshtasticConfigureState();
        deviceRef.current = null;
        meshtasticDriverConnectedRef.current = false;
        meshtasticPendingDriverIdentityRef.current = null;
        await lateTransport.cleanup(opened?.transportId);
        // wireSubscriptions() already ran for this attempt's device by the time raceWithDeadline
        // can time out (it's called synchronously right after open, before any long await); if we
        // don't detach here, the loss-watch listener and wrapped toDevice stream stay live against
        // the now-abandoned device until something else happens to tear them down.
        cleanupSubscriptions();
        console.warn(
          `mcL1346 [useMeshtasticRuntime] Reconnect attempt ${meshtasticRfReconnectRef.current.attempt} failed:` +
            ' ' +
            errLikeToLogString(err),
        );
        // Retry only if this generation is still current. Deferred Noble drops are flushed in finally.
        return 'retry';
      },
    });
  }, [
    wireSubscriptions,
    openMeshtasticTransport,
    cleanupSubscriptions,
    stopWatchdog,
    stopGpsInterval,
  ]);

  const onPowerSuspend = useCallback(() => {
    reconnectGenerationRef.current += 1;
    isReconnectingRef.current = false;
    meshtasticRfReconnectRef.current.cancel();
    // The recovery after the wake looks for the radio itself.
    serialRediscoveryStopRef.current?.();
    serialRediscoveryStopRef.current = null;
  }, []);

  const onPowerResume = useCallback(() => {
    if (!connectionParamsRef.current) {
      if (meshtasticExplicitDisconnectRef.current) {
        console.debug('[useMeshtasticRuntime] power resume — skip reconnect (user disconnect)');
        return;
      }
      const rehydrated = rehydrateMeshtasticConnectionParamsFromStorage();
      if (!rehydrated) {
        console.debug('[useMeshtasticRuntime] power resume — skip reconnect (no stored session)');
        return;
      }
      connectionParamsRef.current = rehydrated;
      console.debug(
        '[useMeshtasticRuntime] power resume — rehydrated reconnect params from storage',
      );
    }
    if (connectionParamsRef.current?.type === 'serial') {
      beginSerialPostWakeUntrustedWindow();
    }
    console.debug('[useMeshtasticRuntime] power resume — resetting reconnect budget');
    // Also one that has started since the sleep.
    serialRediscoveryStopRef.current?.();
    serialRediscoveryStopRef.current = null;
    reconnectAttemptRef.current = 0;
    reconnectGenerationRef.current += 1;
    isReconnectingRef.current = false;
    meshtasticBleReconnectExhaustedRef.current.clear();
    handleConnectionLostRef.current();
    // That reconnect owns the session now: a connect still pending from before the sleep must not
    // end it when it fails.
    if (isReconnectingRef.current) newestConnectGenerationRef.current = null;
  }, []);

  useEffect(() => {
    return window.electronAPI.onGattDisconnected((sessionId) => {
      if (sessionId !== 'meshtastic') return;
      const liveType = connectionParamsRef.current?.type;
      if (liveType !== undefined && liveType !== 'ble') {
        // Also reported when the app itself closes an abandoned Bluetooth open.
        console.debug(
          `[useMeshtasticRuntime] Noble BLE disconnected — skip (connectType=${liveType})`,
        );
        return;
      }
      if (
        bleConnectInProgressRef.current &&
        newestConnectGenerationRef.current === null &&
        !reconnectConnectInFlightRef.current
      ) {
        bleConnectInProgressRef.current = false;
        console.debug(
          '[useMeshtasticRuntime] Noble BLE disconnected — skip (own close of a connect from before the wake)',
        );
        return;
      }
      if (
        bleConnectInProgressRef.current ||
        (isReconnectingRef.current &&
          reconnectConnectInFlightRef.current &&
          !deviceConfiguredRef.current)
      ) {
        meshtasticDeferredReconnectRef.current = true;
        console.debug(
          '[useMeshtasticRuntime] Noble BLE disconnected — defer reconnect until connect settles',
        );
        return;
      }
      // Reconnect owner is tearing down / backing off: this GATT drop is its own safeDisconnect,
      // not a new link loss — re-entering handleConnectionLost would restart the cycle (#1142).
      if (isReconnectingRef.current && !reconnectConnectInFlightRef.current) {
        console.debug(
          '[useMeshtasticRuntime] Noble BLE disconnected — skip (reconnect owner teardown in progress)',
        );
        return;
      }
      if (!connectionParamsRef.current) {
        if (meshtasticExplicitDisconnectRef.current) {
          console.debug(
            '[useMeshtasticRuntime] Noble BLE disconnected — skip reconnect (user disconnect)',
          );
          return;
        }
        const rehydrated = rehydrateMeshtasticConnectionParamsFromStorage();
        if (!rehydrated) {
          console.debug(
            '[useMeshtasticRuntime] Noble BLE disconnected — skip reconnect (no stored session)',
          );
          return;
        }
        connectionParamsRef.current = rehydrated;
        console.debug(
          '[useMeshtasticRuntime] Noble BLE disconnected — rehydrated reconnect params from storage',
        );
      }
      if (
        shouldSkipBleReconnectAfterExhaustion({
          bleExhausted: meshtasticBleReconnectExhaustedRef.current.isExhausted(),
          isReconnecting: isReconnectingRef.current,
        })
      ) {
        console.debug(
          '[useMeshtasticRuntime] Noble BLE disconnected — skip reconnect (BLE budget exhausted)',
        );
        return;
      }
      console.warn('mcL1347 [useMeshtasticRuntime] Noble BLE disconnected');
      handleConnectionLostRef.current();
    });
  }, []);

  useEffect(() => {
    const onBleLeaseReleased = () => {
      if (connectionParamsRef.current?.type !== 'ble') return;
      if (meshtasticExplicitDisconnectRef.current) return;
      if (getReticulumBleBondDesyncActive()) {
        console.debug(
          '[useMeshtasticRuntime] Noble BLE yield released — skip nudge (RNode bond recovery)',
        );
        return;
      }
      if (meshtasticDriverConnectedRef.current && deviceConfiguredRef.current) {
        return;
      }
      const nudge = prepareNobleYieldReleasedReconnectNudge({
        latch: meshtasticBleReconnectExhaustedRef.current,
        isReconnecting: isReconnectingRef.current,
        bleConnectInProgress: bleConnectInProgressRef.current,
      });
      if (nudge === 'skip-in-progress') {
        console.debug(
          '[useMeshtasticRuntime] Noble BLE yield released — skip nudge (reconnect in progress)',
        );
        return;
      }
      console.debug(
        '[useMeshtasticRuntime] Noble BLE yield released — nudging Meshtastic reconnect',
      );
      reconnectAttemptRef.current = 0;
      isReconnectingRef.current = false;
      nobleYieldReconnectNudgeRef.current = true;
      handleConnectionLostRef.current();
    };
    window.addEventListener(BLE_ADAPTER_LEASE_RELEASED_EVENT, onBleLeaseReleased);
    return () => {
      window.removeEventListener(BLE_ADAPTER_LEASE_RELEASED_EVENT, onBleLeaseReleased);
    };
  }, []);

  // Keep the ref in sync
  attemptReconnectRef.current = attemptReconnect;

  const scheduleMeshtasticReconnectAttempt = useCallback(() => {
    meshtasticRfReconnectRef.current.scheduleOwner(() => {
      if (connectionParamsRef.current?.type === 'ble' && getReticulumBleBondDesyncActive()) {
        console.debug(
          '[useMeshtasticRuntime] abort reconnect schedule — RNode bond recovery holds the adapter',
        );
        // Bump reconnectGenerationRef too so an in-flight runOpenAndAttach sees supersession
        // (endAttempt alone leaves generation unchanged).
        meshtasticRfReconnectRef.current.cancel();
        reconnectGenerationRef.current += 1;
        isReconnectingRef.current = false;
        meshtasticDeferredReconnectRef.current = false;
        return;
      }
      if (!isReconnectingRef.current || meshtasticExplicitDisconnectRef.current) {
        return;
      }
      if (reconnectConnectInFlightRef.current) {
        meshtasticDeferredReconnectRef.current = true;
        meshtasticRfReconnectRef.current.markDirty();
        return;
      }
      void attemptReconnectRef.current();
    });
  }, []);
  useLayoutEffect(() => {
    scheduleMeshtasticReconnectAttemptRef.current = scheduleMeshtasticReconnectAttempt;
  }, [scheduleMeshtasticReconnectAttempt]);

  const prepareRfConnect = useCallback(
    async (
      type: ConnectionType,
      httpAddress?: string,
      blePeripheralId?: string,
      lastSerialPortId?: string | null,
    ): Promise<number | null> => {
      clearConfigureTimeout();
      clearPostCommitRebootRecovery();
      deviceConfiguredRef.current = false;
      let replacedIdentity: string | null = null;
      if (deviceRef.current || meshtasticDriverConnectedRef.current) {
        // Before the cleanup, which clears it.
        replacedIdentity =
          meshtasticIdentityIdRef.current ?? meshtasticPendingDriverIdentityRef.current;
        cleanupSubscriptions();
        stopWatchdog();
        deviceRef.current = null;
        meshtasticDriverConnectedRef.current = false;
        meshtasticPendingDriverIdentityRef.current = null;
      }
      const resolvedSerialPortId =
        type === 'serial' ? (lastSerialPortId ?? loadLastSerialPortId()) : undefined;
      // Manual / new connect cancels background serial rediscovery.
      serialRediscoveryStopRef.current?.();
      serialRediscoveryStopRef.current = null;
      connectionParamsRef.current = {
        type,
        httpAddress,
        blePeripheralId,
        lastSerialPortId: resolvedSerialPortId,
        serialPort: null,
      };
      meshtasticExplicitDisconnectRef.current = false;
      postConfigureSilence.reset();
      reconnectAttemptRef.current = 0;
      isReconnectingRef.current = false;
      // Supersede any in-flight reconnect open so configure-timeout gating does not stick.
      reconnectConnectInFlightRef.current = false;
      reconnectGenerationRef.current++;
      const attemptGeneration = reconnectGenerationRef.current;
      newestConnectGenerationRef.current = attemptGeneration;
      meshtasticRfReconnectRef.current.cancel();
      meshtasticBleReconnectExhaustedRef.current.clear();
      // Also clears the flag of a BLE attempt this connect replaces: that one leaves it alone now.
      bleConnectInProgressRef.current = type === 'ble';
      // Drop prior-radio metadata so firmware-gated sends (e.g. set_fixed_position) use the
      // unknown-firmware fallback until this device's metadata arrives.
      firmwareVersionRef.current = undefined;
      setState((s) => ({
        ...s,
        status: 'connecting',
        connectionType: type,
        connectionLoss: false,
        serialNeedsReselect: false,
        batteryPercent: undefined,
        batteryCharging: undefined,
        firmwareVersion: undefined,
      }));
      // Everything above claims the session, so do not wait before it: closing can take seconds, and
      // the user can cancel or pick another radio meanwhile.
      if (replacedIdentity) {
        await connectionDriver.disconnect(replacedIdentity).catch((e: unknown) => {
          console.debug(
            '[useMeshtasticRuntime] prepareRfConnect driver disconnect ' + errLikeToLogString(e),
          );
        });
        // The driver marked the identity as disconnected, and the newer radio has the same one.
        // Publish the current state again.
        setState((s) => ({ ...s }));
        if (
          newestConnectGenerationRef.current !== attemptGeneration ||
          meshtasticExplicitDisconnectRef.current
        ) {
          console.debug(
            '[useMeshtasticRuntime] connect replaced while the older radio was closing',
          );
          // Until the reconnect after a wake opens, the flag is still this connect's.
          if (newestConnectGenerationRef.current === null) bleConnectInProgressRef.current = false;
          return null;
        }
      }
      // Also a loss reported for the Bluetooth link that was just closed.
      if (type === 'ble') {
        meshtasticDeferredReconnectRef.current = false;
      }
      return attemptGeneration;
    },
    [
      clearConfigureTimeout,
      cleanupSubscriptions,
      stopWatchdog,
      clearPostCommitRebootRecovery,
      postConfigureSilence,
    ],
  );

  const applyMeshtasticNodesToUi = useCallback(
    (driverIdentityId: string, nodeMap: Map<number, MeshNode>) => {
      syncNodesMapToIdentityStore(driverIdentityId, nodeMap);
    },
    [],
  );

  const cleanupSupersededAttachAttempt = useCallback(async (attemptDevice: MeshDevice) => {
    if (deviceRef.current === attemptDevice) {
      deviceRef.current = null;
    }
    const transportId = connectionDriver.findTransportIdForHandle(attemptDevice);
    if (!transportId) return;
    await releaseMeshtasticOpen(transportId).catch((e: unknown) => {
      console.debug(
        '[useMeshtasticRuntime] superseded attach attempt cleanup ' + errLikeToLogString(e),
      );
    });
  }, []);

  /** Only a sleep ended this connect, and the wake started no reconnect. Nothing else shows it. */
  const showConnectEndedBySleep = useCallback((generation: number) => {
    if (newestConnectGenerationRef.current !== generation || isReconnectingRef.current) return;
    // The link was lost, and a reconnect has opened the radio again since.
    if (deviceRef.current) return;
    bleConnectInProgressRef.current = false;
    // A disconnect by the user shows it itself, after it has let go of the identity. Node number 0
    // before that keeps MQTT from taking over the identity, and the first text is refused.
    if (meshtasticExplicitDisconnectRef.current) return;
    setState((s) => ({ ...s, status: 'disconnected', myNodeNum: 0, connectionType: null }));
  }, []);

  const attachRfSession = useCallback(
    async (
      driverIdentityId: string,
      type: ConnectionType,
      device?: MeshDevice,
      attemptGeneration?: number,
    ): Promise<void> => {
      // Prefer the generation captured at prepareRfConnect — re-reading here would adopt a
      // newer connect's generation if prepare raced between open and attach.
      const generation = attemptGeneration ?? reconnectGenerationRef.current;
      meshtasticDriverConnectedRef.current = true;
      meshtasticPendingDriverIdentityRef.current = driverIdentityId;
      const activeDevice =
        device ?? (connectionDriver.getHandle(driverIdentityId) as MeshDevice | null);
      if (!activeDevice) {
        throw new Error(
          '[useMeshtasticRuntime] attachRfSession: ConnectionDriver returned no handle',
        );
      }
      if (reconnectGenerationRef.current !== generation) {
        // Retire only this attempt's local transport — never identity-wide driver disconnect.
        await cleanupSupersededAttachAttempt(activeDevice);
        showConnectEndedBySleep(generation);
        throw new Error(MESHTASTIC_ATTACH_SUPERSEDED_MESSAGE);
      }
      deviceRef.current = activeDevice;
      setChannels([{ index: 0, name: 'Primary' }]);
      setChannelConfigs([]);
      channelConfigsRef.current = [];
      if (type === 'ble') {
        bleConnectInProgressRef.current = false;
      }
      if (type === 'serial' && connectionParamsRef.current) {
        connectionParamsRef.current.serialPort = getSerialPortFromMeshTransport(
          activeDevice.transport,
        );
        // The port that the user has just picked. Without an id, a reconnect asks them to pick again.
        connectionParamsRef.current.lastSerialPortId =
          loadLastSerialPortId() ?? connectionParamsRef.current.lastSerialPortId;
      }
      // Manual BLE connects (e.g. ConnectionPanel's Reconnect button) may call
      // prepareRfConnect without a peripheralId; backfill it here so a later automatic
      // reconnect can target the same native peripheral without another scan.
      // Generation-gated: a superseded attempt (newer prepareRfConnect already bumped
      // reconnectGenerationRef and replaced connectionParamsRef.current) must not stamp
      // its resolved device id onto a different, newer session's params.
      if (
        type === 'ble' &&
        reconnectGenerationRef.current === generation &&
        connectionParamsRef.current &&
        !connectionParamsRef.current.blePeripheralId
      ) {
        const resolvedPeripheralId = getBlePeripheralIdFromMeshTransport(activeDevice.transport);
        if (resolvedPeripheralId) {
          connectionParamsRef.current.blePeripheralId = resolvedPeripheralId;
        }
      }
      wireSubscriptions(activeDevice, type, { driverIdentityId });

      // Configure immediately (same as reconnect). Do not await SQLite hydrate first —
      // a multi-hundred-ms gap before wantConfigId lets an orphaned PhoneAPI dump
      // (nodeInfo/fileInfo) overlap a late configure and drop serial on some RAK4631s (#895).
      isConfiguringRef.current = true;
      setMeshtasticConfigurePhase(true);
      meshtasticIngestSessionRef.current?.setConfiguring(true);

      // Show persisted nodes/messages in parallel while NodeDB configure replays.
      void (async () => {
        const dbCacheStart = performance.now();
        let dbCacheNodeCount = 0;
        try {
          const cachedNodes = await loadMeshtasticNodeMapFromDb();
          // Superseded attach must not stamp a stale snapshot onto a newer session (#895).
          if (reconnectGenerationRef.current !== generation) {
            return;
          }
          dbCacheNodeCount = cachedNodes.size;
          applyMeshtasticNodesToUi(driverIdentityId, cachedNodes);
        } catch (e) {
          console.warn(
            'mcL1348 [useMeshtasticRuntime] attachRfSession db cache hydrate failed ' +
              errLikeToLogString(e),
          );
        }
        if (reconnectGenerationRef.current !== generation) {
          return;
        }
        console.debug(
          `[useMeshtasticRuntime] attachRfSession dbCache→UI ${Math.round(performance.now() - dbCacheStart)}ms (${dbCacheNodeCount} nodes)`,
        );
      })();

      void (async () => {
        try {
          const fromDb = await loadMeshtasticMessagesFromDb(
            meshtasticDbIdentityId(meshtasticIdentityIdRef.current),
          );
          for (const m of fromDb) {
            if (m.packetId && m.sender_id) {
              markPacketSeen(m.sender_id, m.packetId);
            }
          }
          setMessages((prev) => mergeMeshtasticDbHydrationWithLive(prev, fromDb));
          await hydrateMeshtasticMessagesFromDb(driverIdentityId);
        } catch (e) {
          console.warn(
            'mcL1349 [useMeshtasticRuntime] attachRfSession message cache hydrate failed ' +
              errLikeToLogString(e),
          );
        }
      })();

      try {
        await configureMeshtasticDeviceWithRetry(activeDevice, {
          logTag: 'useMeshtasticRuntime attachRfSession',
        });
      } catch (err) {
        // Configure failed after a newer connect bumped generation — surface as superseded so
        // callers clean up only this opened device and skip handleRfConnectFailure.
        if (
          attachConfigureFailureAction(reconnectGenerationRef.current, generation) === 'superseded'
        ) {
          await cleanupSupersededAttachAttempt(activeDevice);
          showConnectEndedBySleep(generation);
          throw new Error(MESHTASTIC_ATTACH_SUPERSEDED_MESSAGE);
        }
        throw err;
      }

      if (reconnectGenerationRef.current !== generation) {
        await cleanupSupersededAttachAttempt(activeDevice);
        showConnectEndedBySleep(generation);
        throw new Error(MESHTASTIC_ATTACH_SUPERSEDED_MESSAGE);
      }
    },
    [
      applyMeshtasticNodesToUi,
      cleanupSupersededAttachAttempt,
      markPacketSeen,
      showConnectEndedBySleep,
      wireSubscriptions,
    ],
  );

  const handleRfConnectFailure = useCallback(
    async (
      driverIdentityId?: string,
      reason?: unknown,
      attemptGeneration?: number,
    ): Promise<void> => {
      const isReplaced = () =>
        attemptGeneration !== undefined && newestConnectGenerationRef.current !== attemptGeneration;
      if (isReplaced()) {
        // A newer connect owns the session. Everything below would tear that one down.
        console.debug(
          '[useMeshtasticRuntime] replaced connect failed, newer one kept ' +
            errLikeToLogString(reason),
        );
        // The reconnect after a wake sets this flag only when it opens, and on Windows it can stop
        // before that. Until then the flag is still this connect's.
        if (newestConnectGenerationRef.current === null) bleConnectInProgressRef.current = false;
        return;
      }
      clearConfigureTimeout();
      clearMeshtasticConfigureState();
      // Closing the port or device chooser is a choice, not a failure.
      if (isDeviceChooserCancel(reason)) {
        console.debug('[useMeshtasticRuntime] Connect cancelled at the device chooser');
      } else {
        console.error(
          'mcL1350 [useMeshtasticRuntime] Connection failed: ' +
            errLikeToLogString(reason ?? new Error('unknown connection failure')),
        );
      }
      isReconnectingRef.current = false;
      reconnectGenerationRef.current += 1;
      cleanupSubscriptions();
      stopWatchdog();
      deviceRef.current = null;
      const identityToDisconnect =
        driverIdentityId ??
        meshtasticIdentityIdRef.current ??
        meshtasticPendingDriverIdentityRef.current;
      if (identityToDisconnect) {
        await connectionDriver.disconnect(identityToDisconnect).catch((e: unknown) => {
          console.debug(
            '[useMeshtasticRuntime] handleRfConnectFailure driver disconnect ' +
              errLikeToLogString(e),
          );
        });
        // Closing can take seconds, and the user can have started another connect meanwhile.
        if (isReplaced()) return;
      }
      meshtasticPendingDriverIdentityRef.current = null;
      meshtasticDriverConnectedRef.current = false;
      bleConnectInProgressRef.current = false;
      setState({
        status: 'disconnected',
        myNodeNum: 0,
        connectionType: null,
        batteryPercent: undefined,
        batteryCharging: undefined,
      });
      myNodeNumRef.current = 0;
      if (connectionParamsRef.current?.type === 'serial') {
        connectionParamsRef.current.serialPort = null;
      }
      restoreMqttOnlyChannelConfigs();
      pushMqttChannelKeys();
    },
    [
      clearConfigureTimeout,
      cleanupSubscriptions,
      stopWatchdog,
      pushMqttChannelKeys,
      restoreMqttOnlyChannelConfigs,
    ],
  );

  const finalizeDriverDisconnect = useCallback(
    async (opts?: { disconnectDriver?: boolean }) => {
      const disconnectDriver = opts?.disconnectDriver !== false;
      clearConfigureTimeout();
      clearPostCommitRebootRecovery();
      deviceConfiguredRef.current = false;
      const driverIdentity =
        meshtasticDriverConnectedRef.current &&
        (meshtasticIdentityIdRef.current ?? meshtasticPendingDriverIdentityRef.current)
          ? (meshtasticIdentityIdRef.current ?? meshtasticPendingDriverIdentityRef.current)
          : null;
      stopWatchdog();
      stopGpsInterval();
      meshtasticExplicitDisconnectRef.current = true;
      serialRediscoveryStopRef.current?.();
      serialRediscoveryStopRef.current = null;
      isReconnectingRef.current = false;
      reconnectConnectInFlightRef.current = false;
      reconnectAttemptRef.current = 0;
      reconnectGenerationRef.current++;
      meshtasticRfReconnectRef.current.cancel();
      connectionParamsRef.current = null;

      const device = deviceRef.current;
      deviceRef.current = null;
      if (disconnectDriver && driverIdentity) {
        await connectionDriver.disconnect(driverIdentity).catch((e: unknown) => {
          console.debug('[useMeshtasticRuntime] driver disconnect ' + errLikeToLogString(e));
        });
      } else if (!disconnectDriver && device) {
        await safeDisconnect(device).catch((e: unknown) => {
          console.debug('[useMeshtasticRuntime] finalize safeDisconnect ' + errLikeToLogString(e));
        });
      } else if (disconnectDriver && device && !driverIdentity) {
        await safeDisconnect(device);
      }
      // After disconnect: detach wire effects / loss-watch (restores toDevice; never deletes).
      cleanupSubscriptions();
      meshtasticDriverConnectedRef.current = false;
      meshtasticPendingDriverIdentityRef.current = null;
      setState({
        status: 'disconnected',
        myNodeNum: 0,
        connectionType: null,
        connectionLoss: false,
        batteryPercent: undefined,
        batteryCharging: undefined,
      });
      myNodeNumRef.current = 0;
      clearRadioSelfPosition('meshtastic');
      // Drop prior radio topic→index / PSKs while MQTT may stay connected across RF swaps.
      pushMqttChannelKeys();
      setConfigureTargetNodeNumState(null);
      configureTargetNodeNumRef.current = null;
      configureTargetPersistRestoredRef.current = false;
      setRemoteConfigSnapshot(null);
      setRemoteAdminStatus('idle');
      setRemoteAdminError(undefined);
      remoteAdminClientRef.current?.resetEditState();
      remoteAdminClientRef.current?.sessionStore.clear();
    },
    [
      cleanupSubscriptions,
      stopWatchdog,
      stopGpsInterval,
      clearConfigureTimeout,
      clearPostCommitRebootRecovery,
      pushMqttChannelKeys,
    ],
  );
  const cleanupStaleOpenedOnAttachSuperseded = useCallback(
    async (opened: Awaited<ReturnType<typeof openMeshtasticTransport>> | undefined) => {
      if (!opened) return;
      // Ownership-aware: soft-retire shared GATT when a newer device owns the session;
      // never identity-wide disconnect (shared offline-* identity would tear down the live slot).
      await cleanupSupersededAttachAttempt(opened.device);
    },
    [cleanupSupersededAttachAttempt],
  );

  const connect = useCallback(
    async (type: ConnectionType, httpAddress?: string, blePeripheralId?: string) => {
      const serialPortId = type === 'serial' ? loadLastSerialPortId() : undefined;
      const attemptGeneration = await prepareRfConnect(
        type,
        httpAddress,
        blePeripheralId,
        serialPortId,
      );
      if (attemptGeneration === null) return;
      let opened: Awaited<ReturnType<typeof openMeshtasticTransport>> | undefined;
      let connectSucceeded = false;
      // handleRfConnectFailure bumps reconnectGenerationRef — do not use generation equality
      // alone in finally, or a failed owner would skip deferred reconnect settlement.
      let settleBleSideEffects = true;
      try {
        console.debug('[useMeshtasticRuntime] connect', type, httpAddress ?? blePeripheralId);
        opened = await openMeshtasticTransport(type, {
          httpAddress,
          blePeripheralId,
          lastSerialPortId: serialPortId,
        });
        await attachRfSession(opened.driverIdentityId, type, opened.device, attemptGeneration);
        connectSucceeded = true;
      } catch (err) {
        if (isMeshtasticAttachSupersededError(err)) {
          console.debug(
            '[useMeshtasticRuntime] connect abandoned — attach superseded by a newer session',
          );
          await cleanupStaleOpenedOnAttachSuperseded(opened);
          // Newer attempt owns deferred BLE reconnect / bleConnectInProgress.
          settleBleSideEffects = false;
          return;
        }
        await handleRfConnectFailure(opened?.driverIdentityId, err, attemptGeneration);
        // A newer connect also owns the BLE flags that `finally` settles.
        settleBleSideEffects = newestConnectGenerationRef.current === attemptGeneration;
        throw err;
      } finally {
        if (type === 'ble' && settleBleSideEffects) {
          bleConnectInProgressRef.current = false;
          if (meshtasticDeferredReconnectRef.current) {
            meshtasticDeferredReconnectRef.current = false;
            if (!connectSucceeded) {
              console.debug(
                '[useMeshtasticRuntime] connect settled — running deferred reconnect after Noble drop',
              );
              queueMicrotask(() => handleConnectionLostRef.current());
            }
          }
        }
      }
    },
    [
      prepareRfConnect,
      attachRfSession,
      handleRfConnectFailure,
      openMeshtasticTransport,
      cleanupStaleOpenedOnAttachSuperseded,
    ],
  );

  /**
   * Like connect(), but for auto-connect paths that don't require a user gesture.
   * @param lastSerialPortId - Stored portId from previous manual selection (serial only).
   * @param blePeripheralId - Noble peripheral ID from previous BLE selection (BLE only).
   */
  const connectAutomatic = useCallback(
    async (
      type: ConnectionType,
      httpAddress?: string,
      lastSerialPortId?: string | null,
      blePeripheralId?: string,
    ) => {
      const serialOpenGuard =
        type === 'serial' ? consumeProtocolSerialAutoConnectOpenGuard('meshtastic') : undefined;
      if (type === 'serial' && serialOpenGuard === undefined) {
        // Fresh automatic reconnect (power resume / banner): an earlier manual cancel or peer
        // serial claim must not suppress this attempt's single open retry.
        resetProtocolRfAutoConnectCancel('meshtastic');
      }
      const attemptGeneration = await prepareRfConnect(
        type,
        httpAddress,
        blePeripheralId,
        lastSerialPortId,
      );
      if (attemptGeneration === null) return;
      let opened: Awaited<ReturnType<typeof openMeshtasticTransport>> | undefined;
      let connectSucceeded = false;
      let settleBleSideEffects = true;
      const openAndAttach = async (retry = false) => {
        opened = await openMeshtasticTransport(type, {
          httpAddress,
          blePeripheralId,
          lastSerialPortId,
          retry,
        });
        if (type === 'serial' && isProtocolSerialAutoConnectOpenRejected(serialOpenGuard)) {
          throw new Error(MESHTASTIC_ATTACH_SUPERSEDED_MESSAGE);
        }
        await attachRfSession(opened.driverIdentityId, type, opened.device, attemptGeneration);
      };
      try {
        console.debug(
          '[useMeshtasticRuntime] connectAutomatic',
          type,
          httpAddress ?? blePeripheralId,
        );
        try {
          await openAndAttach();
        } catch (firstErr) {
          if (type !== 'serial' || opened) {
            throw firstErr;
          }
          console.debug(
            '[useMeshtasticRuntime] connectAutomatic serial open failed — retrying once',
          );
          await new Promise<void>((resolve) => {
            setTimeout(resolve, RF_SERIAL_OPEN_RETRY_DELAY_MS);
          });
          if (
            reconnectGenerationRef.current !== attemptGeneration ||
            isProtocolRfAutoConnectCancelled('meshtastic')
          ) {
            console.debug(
              '[useMeshtasticRuntime] connectAutomatic serial retry skipped — superseded or cancelled',
            );
            throw firstErr;
          }
          opened = undefined;
          try {
            await openAndAttach(true);
          } catch (e: unknown) {
            // catch-no-log-ok: the caller reports it, or the first one.
            throw isSerialPortTakenError(e) ? firstErr : e;
          }
        }
        connectSucceeded = true;
      } catch (err) {
        if (isMeshtasticAttachSupersededError(err)) {
          console.debug(
            '[useMeshtasticRuntime] connectAutomatic abandoned — attach superseded by a newer session',
          );
          await cleanupStaleOpenedOnAttachSuperseded(opened);
          settleBleSideEffects = false;
          return;
        }
        await handleRfConnectFailure(opened?.driverIdentityId, err, attemptGeneration);
        // A newer connect also owns the BLE flags that `finally` settles.
        settleBleSideEffects = newestConnectGenerationRef.current === attemptGeneration;
        throw err;
      } finally {
        if (type === 'ble' && settleBleSideEffects) {
          bleConnectInProgressRef.current = false;
          if (meshtasticDeferredReconnectRef.current) {
            meshtasticDeferredReconnectRef.current = false;
            if (!connectSucceeded) {
              console.debug(
                '[useMeshtasticRuntime] connectAutomatic settled — running deferred reconnect after Noble drop',
              );
              queueMicrotask(() => handleConnectionLostRef.current());
            }
          }
        }
      }
    },
    [
      prepareRfConnect,
      attachRfSession,
      handleRfConnectFailure,
      openMeshtasticTransport,
      cleanupStaleOpenedOnAttachSuperseded,
    ],
  );

  const disconnect = useCallback(async () => {
    meshtasticExplicitDisconnectRef.current = true;
    postConfigureSilence.reset();
    await finalizeDriverDisconnect({ disconnectDriver: true });
  }, [finalizeDriverDisconnect, postConfigureSilence]);

  // ─── TransportManager status handler ─────────────────────────────────────
  // Defined as useCallback so it's stable; stored in a ref so TransportManager
  // always calls the latest version without needing re-initialization.
  const handleTransportStatus = useCallback(
    (event: StatusUpdateEvent) => {
      const { tempId, transport, status, finalPacketId, error } = event;
      const tempIdStr = String(tempId);
      const storeKeyNow = resolveMeshtasticOutboundStoreKey(tempId, tempIdStr);
      const { messages: histories } = useMessageStore.getState();
      const activeId = resolveMeshtasticStoreIdentityId();
      // The user can have left the mesh profile of the message since.
      const identityId =
        [activeId, ...Object.keys(histories)].find((id) =>
          Object.hasOwn(histories[id] ?? {}, storeKeyNow),
        ) ?? activeId;

      const applyDeviceTransportAck = (): void => {
        const resolvedPid =
          finalPacketId !== undefined
            ? (meshtasticWireUint32AllowZero(finalPacketId) ?? tempId)
            : tempId;
        if (finalPacketId !== undefined && myNodeNumRef.current > 0) {
          isDuplicate(myNodeNumRef.current, resolvedPid);
        }
        if (resolvedPid !== tempId) {
          // Kept for a later MQTT status on the same send; bounded for device-only sends.
          setWithMaxSize(
            ackMeshPacketIdByTempIdRef.current,
            tempId,
            resolvedPid,
            MAX_OUTBOUND_TEMP_ID_ENTRIES,
          );
        }
        const resolvedIdStr = String(resolvedPid);
        const storeKeyBeforeAck = resolveMeshtasticOutboundStoreKey(tempId, tempIdStr);
        setMessages((prev) =>
          prev.map((m) =>
            meshtasticOutboundSendMatchesTempId(m, tempId)
              ? {
                  ...m,
                  status: 'acked' as const,
                  ...(resolvedPid !== tempId ? { packetId: resolvedPid } : {}),
                }
              : m,
          ),
        );
        if (identityId) {
          if (resolvedPid !== tempId) {
            renameMessageId(identityId, storeKeyBeforeAck, resolvedIdStr);
          }
          trackMeshtasticOutboundTempId(tempId, resolvedIdStr);
          updateMessageStatus(identityId, resolvedIdStr, 'acked');
          applyMeshtasticBroadcastTransportStatus({
            identityId,
            transport: 'device',
            status: 'acked',
            messageIdBefore: storeKeyBeforeAck,
            messageIdAfter: resolvedIdStr,
          });
        }
        const ackSenderId = outboundSendByTempIdRef.current.get(tempId)?.sender_id;
        outboundSendByTempIdRef.current.delete(tempId);
        if (identityId) {
          void (
            resolvedPid !== tempId
              ? window.electronAPI.db.updateMessagePacketId(
                  identityId,
                  tempId,
                  resolvedPid,
                  ackSenderId,
                )
              : Promise.resolve()
          )
            .then(() => window.electronAPI.db.updateMessageStatus(identityId, resolvedPid, 'acked'))
            .catch((err: unknown) => {
              console.error(
                'mcL1351 [useMeshtasticRuntime] device ack DB update failed:',
                err instanceof Error ? err.message : String(err),
              );
            });
        }
      };

      const applyDeviceTransportFailure = (): void => {
        setMessages((prev) =>
          prev.map((m) =>
            meshtasticOutboundSendMatchesTempId(m, tempId)
              ? { ...m, status: 'failed' as const, error }
              : m,
          ),
        );
        if (identityId) {
          const storeKey = resolveMeshtasticOutboundStoreKey(tempId, tempIdStr);
          updateMessageStatus(identityId, storeKey, 'failed', error);
          clearMeshtasticOutboundTempId(tempId);
          applyMeshtasticBroadcastTransportStatus({
            identityId,
            transport: 'device',
            status: 'failed',
            messageIdBefore: storeKey,
            messageIdAfter: storeKey,
          });
          void window.electronAPI.db
            .updateMessageStatus(identityId, tempId, 'failed', error)
            .catch((e: unknown) => {
              console.warn(
                'mcL1352 [useMeshtasticRuntime] updateMessageStatus failed ' +
                  errLikeToLogString(e),
              );
            });
        }
        outboundSendByTempIdRef.current.delete(tempId);
        ackMeshPacketIdByTempIdRef.current.delete(tempId);
      };

      const applyMqttTransportStatus = (): void => {
        const rowPacketId = ackMeshPacketIdByTempIdRef.current.get(tempId) ?? tempId;
        const rowPacketIdStr = String(rowPacketId);
        const storeMessageId = resolveMeshtasticOutboundStoreKey(tempId, rowPacketIdStr);
        setMessages((prev) => {
          const existing = prev.find((m) => m.packetId === rowPacketId);
          if (status !== 'sending' && existing && identityId) {
            const deviceStatus = existing.status ?? 'acked';
            void window.electronAPI.db
              .updateMessageStatus(identityId, rowPacketId, deviceStatus, existing.error, status)
              .catch((e: unknown) => {
                console.warn(
                  'mcL1353 [useMeshtasticRuntime] updateMessageStatus (mqtt) failed ' +
                    errLikeToLogString(e),
                );
              });
          }
          return prev.map((m) => (m.packetId === rowPacketId ? { ...m, mqttStatus: status } : m));
        });
        if (identityId) {
          updateMessageMqttStatus(identityId, storeMessageId, status);
          if (status === 'acked' || status === 'failed') {
            clearMeshtasticOutboundTempId(tempId);
          }
        }
        // MQTT is the last transport to report; nothing reads the wire-id mapping after this.
        if (status === 'acked' || status === 'failed') {
          ackMeshPacketIdByTempIdRef.current.delete(tempId);
        }
      };

      if (transport === 'device') {
        if (status === 'acked') {
          applyDeviceTransportAck();
        } else {
          applyDeviceTransportFailure();
        }
        return;
      }
      applyMqttTransportStatus();
    },
    [isDuplicate, meshtasticOutboundSendMatchesTempId, resolveMeshtasticStoreIdentityId],
  );

  // Keep the ref in sync so TransportManager always invokes the latest handler
  onStatusUpdateRef.current = handleTransportStatus;

  const sendMessage = useCallback(
    (text: string, channel = 0, destination?: number, replyId?: number) => {
      const hasMqtt = mqttStatusRef.current === 'connected';
      if (!deviceRef.current && !hasMqtt) throw new Error('Not connected');

      const from = resolveMeshtasticOutboundFromNodeId({
        hasDevice: !!deviceRef.current,
        myNodeNum: myNodeNumRef.current,
        lastRfSelfNodeId: lastRfSelfNodeIdRef.current,
        virtualNodeId: virtualNodeIdRef.current,
      });
      if (!deviceRef.current && myNodeNumRef.current !== from) {
        myNodeNumRef.current = from;
        setState((prev) => ({ ...prev, myNodeNum: from }));
      }
      const tempId = Math.floor(Math.random() * 0xffffffff); // NOSONAR non-crypto local temp message id

      let wireReplyId: number | undefined;
      if (replyId != null) {
        wireReplyId = resolveMeshtasticWireReplyId(readIdentityMessages(), replyId);
        if (wireReplyId == null || wireReplyId === 0) {
          throw new Error(
            'Reply requires the message RF packet id (wait for send ack or refresh chat).',
          );
        }
      }

      // Determine initial MQTT display state (TransportManager will confirm/update asynchronously)
      const chCfg = channelConfigsRef.current.find((c) => c.index === channel);
      const mqttPlan = meshtasticOwnMqttPublishPlan({
        uplinkEnabled: Boolean(chCfg?.uplinkEnabled),
        destination,
      });
      const shouldUplink = hasMqtt && from > 0 && mqttPlan.publish;
      if (!deviceRef.current && !shouldUplink) {
        throw new Error('Not connected');
      }

      const msg: ChatMessage = enrichMeshtasticReplyPreviews(
        {
          sender_id: from,
          sender_name: getNodeName(from),
          payload: text,
          channel,
          timestamp: Date.now(),
          // Taken before the save so the saved row keeps the receipt the live row holds.
          receivedAt: nextChatReceivedAt(),
          packetId: tempId,
          receivedVia: deviceRef.current ? ('rf' as const) : ('mqtt' as const),
          status: deviceRef.current ? ('sending' as const) : undefined,
          mqttStatus: shouldUplink ? ('sending' as const) : undefined,
          localOutbound: true,
          to: destination != null && destination >>> 0 !== BROADCAST_ADDR ? destination : undefined,
          replyId: wireReplyId,
        },
        readIdentityMessages(),
        getNodeName,
      );
      outboundSendByTempIdRef.current.set(tempId, {
        sender_id: from,
        timestamp: msg.timestamp,
        payload: text,
        channel,
      });
      setMessages((prev) => trimChatMessagesToMax([...prev, msg], MAX_IN_MEMORY_CHAT_MESSAGES));
      persistMeshtasticMessage(msg, meshtasticDbIdentityId(meshtasticIdentityIdRef.current));
      const identityId = resolveMeshtasticStoreIdentityId();
      if (identityId) {
        trackMeshtasticOutboundTempId(tempId, String(tempId));
        addMessage(identityId, chatMessageToMessageRecord(msg));
        if (deviceRef.current && isMeshtasticBroadcastDestination(destination)) {
          markMeshtasticBroadcastPending(identityId, String(tempId));
        }
      }

      // For device path: track this tempId so the RF echo can be suppressed (avoids duplicate)
      if (deviceRef.current) {
        pendingTempIdRef.current = tempId;
      }

      // Lazy-init TransportManager (stable deps are all refs)
      transportManagerRef.current ??= new TransportManager({
        deviceRef,
        myNodeNumRef,
        mqttStatusRef,
        channelConfigsRef,
        isDuplicate,
        onStatusUpdateRef,
      });
      transportManagerRef.current.sendMessage(
        text,
        channel,
        destination,
        wireReplyId,
        tempId,
        from,
      );
      return String(tempId);
    },
    [getNodeName, isDuplicate, readIdentityMessages, resolveMeshtasticStoreIdentityId],
  );

  const clearRemoteAdminLoadingIfNoForegroundInflight = (): void => {
    const hasForegroundInflight = [...remoteConfigInflightRoutesRef.current].some(
      (r) => r !== 'channelsTail' && r !== 'owner',
    );
    if (!hasForegroundInflight && remoteAdminStatusRef.current === 'loading') {
      setRemoteAdminStatus('idle');
    }
  };

  const setRemoteAdminKeyForNode = useCallback(
    async (nodeNum: number, adminKeyBase64: string | null) => {
      try {
        const map = await setMeshtasticRemoteAdminKeyForNode(nodeNum, adminKeyBase64);
        setRemoteAdminKeysByNode(map);
        remoteAdminKeysByNodeRef.current = map;
      } catch (e) {
        const msg = normalizeRemoteAdminError(e);
        console.warn(
          'mcL1354 [useMeshtasticRuntime] setRemoteAdminKeyForNode failed ' + errLikeToLogString(e),
        );
        throw new Error(msg);
      }
    },
    [],
  );

  const getRemoteAdminKeyForNode = useCallback((nodeNum: number): string | undefined => {
    return (
      remoteAdminKeysByNodeRef.current[String(nodeNum >>> 0)] ??
      getMeshtasticRemoteAdminKeyForNode(nodeNum)
    );
  }, []);

  const enqueueRemoteConfigFetch = useCallback((task: () => Promise<void>): Promise<void> => {
    return remoteConfigFetchChainRef.current.enqueue(task);
  }, []);

  const refreshRemoteConfigSnapshot = useCallback(
    async (
      destNodeNum: number,
      route: RemoteConfigRoute = 'radio',
      options?: { force?: boolean },
    ) => {
      const client = remoteAdminClientRef.current;
      if (!client || !deviceRef.current) {
        setRemoteAdminStatus('error');
        setRemoteAdminError('remoteAdmin.errors.noLocalRadio');
        return;
      }
      const destNode = getIdentityNode(meshtasticIdentityIdRef.current, destNodeNum);
      const configuredAdminKey = getRemoteAdminKeyForNode(destNodeNum);
      if (!configuredAdminKey || !isValidMeshtasticAdminKeyBase64(configuredAdminKey)) {
        setRemoteAdminStatus('error');
        setRemoteAdminError('remoteAdmin.errors.noAdminKeyConfigured');
        return;
      }
      const destPublicKey = resolveMeshtasticDestPublicKeyBytes({
        publicKeyHex: destNode?.public_key_hex,
        adminKeyBase64: configuredAdminKey,
      });
      if (!destPublicKey) {
        setRemoteAdminStatus('error');
        setRemoteAdminError('remoteAdmin.errors.noRemotePublicKey');
        return;
      }
      if (state.status !== 'configured') return;
      if (!options?.force && remoteConfigLoadedRoutesRef.current.has(route)) return;
      if (remoteConfigInflightRoutesRef.current.has(route)) return;

      await enqueueRemoteConfigFetch(async () => {
        if (!options?.force && remoteConfigLoadedRoutesRef.current.has(route)) return;
        if (remoteConfigInflightRoutesRef.current.has(route)) return;

        const generation = remoteConfigFetchGenerationRef.current;
        const isBackgroundRoute = route === 'channelsTail' || route === 'owner';
        remoteConfigInflightRoutesRef.current.add(route);
        if (route === 'channelsTail') {
          setRemoteConfigChannelsTailStatus('loading');
        }
        if (!isBackgroundRoute) {
          setRemoteAdminStatus('loading');
          setRemoteAdminError(undefined);
        }

        const applyIfCurrent = (): boolean =>
          generation === remoteConfigFetchGenerationRef.current &&
          configureTargetNodeNumRef.current === destNodeNum;

        let loadingWatchdogFired = false;
        let modulesPartialApplied = false;
        let loadingWatchdogId: ReturnType<typeof setTimeout> | undefined;
        const foregroundRoute = !isBackgroundRoute ? route : null;
        if (foregroundRoute != null) {
          loadingWatchdogId = setTimeout(() => {
            if (!applyIfCurrent()) return;
            if (remoteAdminStatusRef.current !== 'loading') return;
            loadingWatchdogFired = true;
            remoteConfigInflightRoutesRef.current.delete(route);
            remoteAdminClientRef.current?.resetEditState(new Error('remoteAdmin.errors.timeout'));
            if (foregroundRoute === 'modules' && modulesPartialApplied) {
              remoteConfigLoadedRoutesRef.current.add(route);
              setRemoteAdminStatus('ready');
              setRemoteAdminError('remoteAdmin.errors.moduleConfigPartial');
            } else {
              setRemoteAdminStatus('error');
              setRemoteAdminError('remoteAdmin.errors.timeout');
            }
          }, remoteConfigLoadingWatchdogMsForRoute(foregroundRoute));
        }

        setRemoteAdminReadsActive(true);
        try {
          if (loadingWatchdogFired) return;
          const applyPartial = (partial: Partial<MeshtasticRemoteConfigSnapshot>): void => {
            if (!applyIfCurrent()) return;
            setRemoteConfigSnapshot((prev) =>
              prev == null
                ? { moduleConfigs: {}, ...partial }
                : mergeMeshtasticRemoteConfigSnapshots(prev, partial),
            );
          };

          let routeResult: Partial<MeshtasticRemoteConfigSnapshot>;
          if (route === 'radio') {
            routeResult = await fetchMeshtasticRemoteConfigSnapshotRadio(client, destNodeNum);
          } else if (route === 'channelsTail') {
            routeResult = await fetchMeshtasticRemoteConfigChannelsTail(client, destNodeNum);
          } else if (route === 'owner') {
            routeResult = await fetchMeshtasticRemoteConfigOwner(client, destNodeNum);
          } else if (route === 'security') {
            routeResult = await fetchMeshtasticRemoteConfigSecurity(client, destNodeNum);
          } else {
            routeResult = await fetchMeshtasticRemoteConfigModules(client, destNodeNum, {
              onPartial: (partial) => {
                modulesPartialApplied = Object.keys(partial.moduleConfigs ?? {}).length > 0;
                applyPartial(partial);
              },
            });
          }

          if (loadingWatchdogFired) return;
          if (!applyIfCurrent()) {
            clearRemoteAdminLoadingIfNoForegroundInflight();
            return;
          }
          applyPartial(routeResult);
          remoteConfigLoadedRoutesRef.current.add(route);
          if (route === 'channelsTail') {
            const tailFailed = (routeResult.failedChannelIndices?.length ?? 0) > 0;
            setRemoteConfigChannelsTailStatus(tailFailed ? 'partial' : 'ready');
          }
          setRemoteAdminStatus('ready');
          setRemoteAdminError(
            routeResult.loraConfigFetchError ??
              (route === 'modules' && modulesPartialApplied
                ? undefined
                : routeResult.primaryChannelConfigFetchFailed ||
                    routeResult.channelConfigFetchFailed
                  ? 'remoteAdmin.errors.channelConfigPartial'
                  : undefined),
          );

          if (route === 'radio') {
            void enqueueRemoteConfigFetch(async () => {
              const backgroundRoutes: {
                route: Extract<RemoteConfigRoute, 'channelsTail' | 'owner'>;
                fetch: () => Promise<Partial<MeshtasticRemoteConfigSnapshot>>;
              }[] = [
                {
                  route: 'channelsTail',
                  fetch: () => fetchMeshtasticRemoteConfigChannelsTail(client, destNodeNum),
                },
                {
                  route: 'owner',
                  fetch: () => fetchMeshtasticRemoteConfigOwner(client, destNodeNum),
                },
              ];
              for (const background of backgroundRoutes) {
                if (!applyIfCurrent()) return;
                if (remoteConfigLoadedRoutesRef.current.has(background.route)) continue;
                if (remoteConfigInflightRoutesRef.current.has(background.route)) continue;
                remoteConfigInflightRoutesRef.current.add(background.route);
                if (background.route === 'channelsTail') {
                  setRemoteConfigChannelsTailStatus('loading');
                }
                setRemoteAdminReadsActive(true);
                try {
                  const partial = await background.fetch();
                  if (!applyIfCurrent()) return;
                  applyPartial(partial);
                  remoteConfigLoadedRoutesRef.current.add(background.route);
                  if (background.route === 'channelsTail') {
                    const tailFailed = (partial.failedChannelIndices?.length ?? 0) > 0;
                    setRemoteConfigChannelsTailStatus(tailFailed ? 'partial' : 'ready');
                  }
                } catch (e) {
                  if (!applyIfCurrent()) return;
                  if (background.route === 'channelsTail') {
                    setRemoteConfigChannelsTailStatus('partial');
                  }
                  console.warn(
                    'mcL1355 [useMeshtasticRuntime] remote config background fetch failed ' +
                      errLikeToLogString(e),
                  );
                } finally {
                  setRemoteAdminReadsActive(false);
                  remoteConfigInflightRoutesRef.current.delete(background.route);
                }
              }
            });
          }
        } catch (e) {
          if (loadingWatchdogFired) return;
          if (!applyIfCurrent()) {
            clearRemoteAdminLoadingIfNoForegroundInflight();
            return;
          }
          if (isBackgroundRoute) {
            if (route === 'channelsTail') {
              setRemoteConfigChannelsTailStatus('partial');
            }
            console.warn(
              'mcL1356 [useMeshtasticRuntime] remote config background fetch failed ' +
                errLikeToLogString(e),
            );
            return;
          }
          const msg = normalizeRemoteAdminError(e);
          setRemoteAdminStatus('error');
          setRemoteAdminError(msg);
          console.warn(
            'mcL1357 [useMeshtasticRuntime] remote config fetch failed ' + errLikeToLogString(e),
          );
        } finally {
          setRemoteAdminReadsActive(false);
          if (loadingWatchdogId != null) clearTimeout(loadingWatchdogId);
          remoteConfigInflightRoutesRef.current.delete(route);
        }
      });
    },
    [enqueueRemoteConfigFetch, getRemoteAdminKeyForNode, state.status],
  );

  useEffect(() => {
    if (configureTargetNodeNum == null) return;
    if (state.status !== 'configured') return;
    void refreshRemoteConfigSnapshot(configureTargetNodeNum, 'radio').catch((e: unknown) => {
      console.warn(
        'mcL1358 [useMeshtasticRuntime] refreshRemoteConfigSnapshot effect failed ' +
          errLikeToLogString(e),
      );
    });
  }, [configureTargetNodeNum, state.status, refreshRemoteConfigSnapshot]);

  const runRemoteAdminOp = useCallback(
    async <T>(operation: () => Promise<T>): Promise<T> => {
      const run = async (): Promise<T> => {
        try {
          return await operation();
        } catch (e) {
          const msg = normalizeRemoteAdminError(e);
          setRemoteAdminStatus('error');
          setRemoteAdminError(msg);
          console.warn(
            'mcL1359 [useMeshtasticRuntime] remote admin operation failed ' + errLikeToLogString(e),
          );
          throw e;
        }
      };
      if (configureTargetNodeNumRef.current != null) {
        return new Promise<T>((resolve, reject) => {
          void enqueueRemoteConfigFetch(async () => {
            try {
              resolve(await run());
            } catch (e) {
              console.debug('[renderer/runtime/useMeshtasticRuntime] catch:', e);

              reject(e instanceof Error ? e : new Error(String(e)));
            }
          });
        });
      }
      return run();
    },
    [enqueueRemoteConfigFetch],
  );

  const setConfigureTargetNodeNum = useCallback((nodeNum: number | null) => {
    const prevTarget = configureTargetNodeNumRef.current;
    const normalized =
      nodeNum != null && nodeNum > 0 && nodeNum !== myNodeNumRef.current ? nodeNum : null;
    setConfigureTargetNodeNumState(normalized);
    configureTargetNodeNumRef.current = normalized;
    if (normalized != null) {
      skipLocalLoraConfigRef.current = true;
      if (localLoraConfigTimerRef.current != null) {
        clearTimeout(localLoraConfigTimerRef.current);
        localLoraConfigTimerRef.current = undefined;
      }
    } else {
      skipLocalLoraConfigRef.current = false;
    }
    const persistValue = normalized == null ? '' : String(normalized);
    mergeAppSetting(
      'meshtasticConfigureTargetNodeNum',
      persistValue,
      'useMeshtasticRuntime setConfigureTargetNodeNum',
    );
    void window.electronAPI.appSettings
      .set('meshtasticConfigureTargetNodeNum', persistValue)
      .catch((e: unknown) => {
        console.warn(
          'mcL1360 [useMeshtasticRuntime] meshtasticConfigureTargetNodeNum persist failed ' +
            errLikeToLogString(e),
        );
      });
    if (normalized == null) {
      remoteConfigFetchGenerationRef.current += 1;
      remoteConfigLoadedRoutesRef.current.clear();
      remoteConfigInflightRoutesRef.current.clear();
      remoteAdminClientRef.current?.resetEditState();
      setRemoteConfigSnapshot(null);
      setRemoteConfigChannelsTailStatus('idle');
      setRemoteAdminStatus('idle');
      setRemoteAdminError(undefined);
      remoteAdminClientRef.current?.sessionStore.clear();
      return;
    }
    if (prevTarget !== normalized) {
      remoteConfigFetchGenerationRef.current += 1;
      remoteConfigLoadedRoutesRef.current.clear();
      remoteConfigInflightRoutesRef.current.clear();
      remoteAdminClientRef.current?.resetEditState();
      remoteAdminClientRef.current?.sessionStore.clear();
      setRemoteConfigSnapshot(null);
      setRemoteConfigChannelsTailStatus('idle');
      setRemoteAdminStatus('loading');
      setRemoteAdminError(undefined);
    }
  }, []);

  useEffect(() => {
    if (configureTargetPersistRestoredRef.current) return;
    if (state.status !== 'configured') return;
    configureTargetPersistRestoredRef.current = true;

    // Radio / Security / Modules configure dropdown always starts on local radio after startup.
    const settings = parseStoredJson<Record<string, unknown>>(
      getAppSettingsRaw(),
      'useMeshtasticRuntime meshtasticConfigureTargetNodeNum startup',
    );
    const raw = settings?.meshtasticConfigureTargetNodeNum;
    if (
      configureTargetNodeNumRef.current != null ||
      (raw != null && raw !== '' && raw !== 'null')
    ) {
      setConfigureTargetNodeNumState(null);
      configureTargetNodeNumRef.current = null;
      remoteConfigLoadedRoutesRef.current.clear();
      remoteConfigInflightRoutesRef.current.clear();
      remoteConfigFetchGenerationRef.current += 1;
      setRemoteConfigSnapshot(null);
      setRemoteConfigChannelsTailStatus('idle');
      setRemoteAdminStatus('idle');
      setRemoteAdminError(undefined);
      remoteAdminClientRef.current?.resetEditState();
      remoteAdminClientRef.current?.sessionStore.clear();
      if (raw != null && raw !== '' && raw !== 'null') {
        mergeAppSetting(
          'meshtasticConfigureTargetNodeNum',
          '',
          'useMeshtasticRuntime startup default local configure target',
        );
        void window.electronAPI.appSettings
          .set('meshtasticConfigureTargetNodeNum', '')
          .catch((e: unknown) => {
            console.debug('[renderer/runtime/useMeshtasticRuntime] catch:', e);
          });
      }
      console.debug('[useMeshtasticRuntime] configure target defaulted to local radio on startup');
    }
  }, [state.status]);

  const setConfig = useCallback(
    async (config: unknown, localOnly = false) => {
      const dest = localOnly ? null : configureTargetNodeNumRef.current;
      const client = remoteAdminClientRef.current;
      if (dest != null && client) {
        await runRemoteAdminOp(() => client.setRemoteConfig(dest, config));
        return;
      }
      if (!deviceRef.current) return;
      await deviceRef.current.setConfig(config as Parameters<MeshDevice['setConfig']>[0]);
    },
    [runRemoteAdminOp],
  );

  const commitConfig = useCallback(
    async (localOnly = false) => {
      const dest = localOnly ? null : configureTargetNodeNumRef.current;
      const client = remoteAdminClientRef.current;
      if (dest != null && client) {
        await runRemoteAdminOp(() => client.commitRemoteEdit(dest));
        await refreshRemoteConfigSnapshot(dest, 'radio', { force: true });
        return;
      }
      if (!deviceRef.current) return;
      await deviceRef.current.commitEditSettings();
    },
    [refreshRemoteConfigSnapshot, runRemoteAdminOp],
  );

  const setDeviceChannel = useCallback(
    async (
      args: {
        index: number;
        role: number;
        settings: {
          name: string;
          psk: Uint8Array;
          uplinkEnabled: boolean;
          downlinkEnabled: boolean;
          positionPrecision: number;
        };
      },
      localOnly = false,
    ) => {
      const dest = localOnly ? null : configureTargetNodeNumRef.current;
      const client = remoteAdminClientRef.current;
      const channel: unknown = createMeshtasticMessage(meshtasticChannelProtobuf.ChannelSchema, {
        index: args.index,
        role: args.role,
        settings: createMeshtasticMessage(meshtasticChannelProtobuf.ChannelSettingsSchema, {
          name: args.settings.name,
          psk: args.settings.psk,
          uplinkEnabled: args.settings.uplinkEnabled,
          downlinkEnabled: args.settings.downlinkEnabled,
          moduleSettings: createMeshtasticMessage(meshtasticChannelProtobuf.ModuleSettingsSchema, {
            positionPrecision: args.settings.positionPrecision,
          }),
        }),
      });
      if (dest != null && client) {
        await runRemoteAdminOp(() => client.setRemoteChannel(dest, channel));
        return;
      }
      if (!deviceRef.current) return;
      await deviceRef.current.setChannel(channel);
    },
    [runRemoteAdminOp],
  );

  const clearChannel = useCallback(
    async (index: number, localOnly = false) => {
      const dest = localOnly ? null : configureTargetNodeNumRef.current;
      const client = remoteAdminClientRef.current;
      if (dest != null && client) {
        const channel: unknown = createMeshtasticMessage(meshtasticChannelProtobuf.ChannelSchema, {
          index,
          role: meshtasticChannelProtobuf.Channel_Role.DISABLED,
        });
        await runRemoteAdminOp(() => client.setRemoteChannel(dest, channel));
        return;
      }
      if (!deviceRef.current) return;
      await deviceRef.current.clearChannel(index);
    },
    [runRemoteAdminOp],
  );

  const applyChannelSet = useCallback(
    async (
      parsed: ParsedChannelSet,
      options?: { applyLora?: boolean; localOnly?: boolean },
    ): Promise<ApplyChannelSetResult> => {
      if (!deviceRef.current) {
        throw new Error('Not connected to a device');
      }

      const localOnly = options?.localOnly === true;
      const applyLora =
        options?.applyLora ?? (parsed.mode === 'replace' && parsed.loraConfig != null);

      const snapshotChannelSlots = () =>
        channelConfigsRef.current.map((c) => ({
          index: c.index,
          role: c.role,
          name: c.name,
        }));

      const applyReplaceMode = async (): Promise<number> => {
        // Device backups may carry sparse slot indexes; channel URLs pack into 0..n-1.
        const usedIndexes = new Set<number>();
        let applied = 0;
        for (let i = 0; i < parsed.settings.length; i++) {
          const settings = parsed.settings[i];
          if (!settings) continue;
          const index =
            typeof settings.index === 'number' &&
            Number.isInteger(settings.index) &&
            settings.index >= 0 &&
            settings.index < 8
              ? settings.index
              : i;
          usedIndexes.add(index);
          await setDeviceChannel(
            {
              index,
              role:
                index === 0 ? MESHTASTIC_CHANNEL_ROLE.PRIMARY : MESHTASTIC_CHANNEL_ROLE.SECONDARY,
              settings,
            },
            localOnly,
          );
          applied++;
        }
        for (let i = 0; i < 8; i++) {
          if (!usedIndexes.has(i)) await clearChannel(i, localOnly);
        }
        return applied;
      };

      const applyMergeMode = async (): Promise<{
        applied: number;
        skipped: ApplyChannelSetResult['skipped'];
      }> => {
        const skippedEntries: ApplyChannelSetResult['skipped'] = [];
        const toApply: typeof parsed.settings = [];
        for (const settings of parsed.settings) {
          if (!settings.name) {
            skippedEntries.push({ name: '', reason: 'empty_name' });
            continue;
          }
          if (channelNameExists(snapshotChannelSlots(), settings.name)) {
            skippedEntries.push({ name: settings.name, reason: 'duplicate_name' });
            continue;
          }
          toApply.push(settings);
        }
        const freeSlots = countFreeChannelSlots(snapshotChannelSlots());
        if (toApply.length > freeSlots) {
          throw new Error(
            `Need ${toApply.length} free channel slots but only ${freeSlots} available`,
          );
        }
        const reserved = new Set<number>();
        let applied = 0;
        for (const settings of toApply) {
          const freeIndex = findNextFreeChannelSlot(snapshotChannelSlots(), reserved);
          if (freeIndex === null) {
            throw new Error('No free channel slots');
          }
          reserved.add(freeIndex);
          await setDeviceChannel(
            {
              index: freeIndex,
              role: MESHTASTIC_CHANNEL_ROLE.SECONDARY,
              settings,
            },
            localOnly,
          );
          applied++;
        }
        return { applied, skipped: skippedEntries };
      };

      const { applied: appliedCount, skipped } =
        parsed.mode === 'replace'
          ? { applied: await applyReplaceMode(), skipped: [] as ApplyChannelSetResult['skipped'] }
          : await applyMergeMode();

      if (applyLora && parsed.loraConfig) {
        await setConfig(
          create(Config.ConfigSchema, {
            payloadVariant: {
              case: 'lora',
              value: meshtasticLoraConfigToProtobuf(parsed.loraConfig),
            },
          }),
          localOnly,
        );
      }
      await commitConfig(localOnly);
      return { appliedCount, skipped };
    },
    [setDeviceChannel, clearChannel, setConfig, commitConfig],
  );

  const setOwner = useCallback(
    async (
      owner: { longName: string; shortName: string; isLicensed: boolean },
      localOnly = false,
    ) => {
      assertMeshtasticShortNameValid(owner.shortName);
      assertMeshtasticLongNameValid(owner.longName);
      const dest = localOnly ? null : configureTargetNodeNumRef.current;
      const client = remoteAdminClientRef.current;
      const user: unknown = createMeshtasticMessage(meshtasticMeshProtobuf.UserSchema, {
        longName: owner.longName,
        shortName: owner.shortName,
        isLicensed: owner.isLicensed,
      });
      if (dest != null && client) {
        await runRemoteAdminOp(() => client.setRemoteOwner(dest, user));
        return;
      }
      if (!deviceRef.current) return;
      await deviceRef.current.setOwner(user);
    },
    [runRemoteAdminOp],
  );

  const meshtasticDeviceBackupBridge = useMemo(
    () =>
      createMeshtasticDeviceBackupBridge({
        getChannelConfigs: () => channelConfigsRef.current,
        loraConfig,
        deviceOwner,
        nodeNum: state.myNodeNum > 0 ? state.myNodeNum : null,
        publicKey: securityConfig?.publicKey,
        applyChannelSet: (parsed, options) =>
          applyChannelSet(parsed, { ...options, localOnly: true }),
        setOwner: (owner) => setOwner(owner, true),
      }),
    [loraConfig, deviceOwner, state.myNodeNum, securityConfig, applyChannelSet, setOwner],
  );

  const exportDeviceBackup = useCallback(
    () => meshtasticDeviceBackupBridge.exportToJson(),
    [meshtasticDeviceBackupBridge],
  );

  const importDeviceBackup = useCallback(
    (raw: string, mode: 'replace' | 'merge') => meshtasticDeviceBackupBridge.applyImport(raw, mode),
    [meshtasticDeviceBackupBridge],
  );

  const reboot = useCallback(
    async (delay: number) => {
      const dest = configureTargetNodeNumRef.current;
      const client = remoteAdminClientRef.current;
      if (dest != null && client) {
        await runRemoteAdminOp(() => client.remoteReboot(dest, delay));
        return;
      }
      if (!deviceRef.current) return;
      await deviceRef.current.reboot(delay);
    },
    [runRemoteAdminOp],
  );

  const shutdown = useCallback(
    async (delay: number) => {
      const dest = configureTargetNodeNumRef.current;
      const client = remoteAdminClientRef.current;
      if (dest != null && client) {
        await runRemoteAdminOp(() => client.remoteShutdown(dest, delay));
        return;
      }
      if (!deviceRef.current) return;
      await deviceRef.current.shutdown(delay);
    },
    [runRemoteAdminOp],
  );

  const factoryReset = useCallback(async () => {
    const dest = configureTargetNodeNumRef.current;
    const client = remoteAdminClientRef.current;
    if (dest != null && client) {
      await runRemoteAdminOp(() => client.remoteFactoryResetDevice(dest));
      return;
    }
    if (!deviceRef.current) return;
    await deviceRef.current.factoryResetDevice();
  }, [runRemoteAdminOp]);

  const resetNodeDb = useCallback(
    async (preserveFavorites = false) => {
      const dest = configureTargetNodeNumRef.current;
      const client = remoteAdminClientRef.current;
      if (dest != null && client) {
        await runRemoteAdminOp(() => client.remoteResetNodeDb(dest, preserveFavorites));
        return;
      }
      if (!deviceRef.current) return;
      await deviceRef.current.resetNodes();
    },
    [runRemoteAdminOp],
  );

  const rebootOta = useCallback(async (delay = 2) => {
    if (!deviceRef.current) return;
    await deviceRef.current.rebootOta(delay);
  }, []);

  const enterDfuMode = useCallback(async () => {
    if (!deviceRef.current) return;
    await deviceRef.current.enterDfuMode();
  }, []);

  const xmodemUpload = useCallback(async () => {
    if (!deviceRef.current) throw new Error('Not connected to radio');
    const picked = await window.electronAPI.meshtasticXmodem.pickUploadFile();
    if (!picked) return;
    await meshtasticXmodemUpload(deviceRef.current, picked.filename, picked.data);
  }, []);

  const xmodemDownload = useCallback(async (filename: string) => {
    if (!deviceRef.current) throw new Error('Not connected to radio');
    const trimmed = filename.trim();
    if (!trimmed) throw new Error('Filename required');
    const data = await meshtasticXmodemDownload(deviceRef.current, trimmed);
    await window.electronAPI.meshtasticXmodem.saveDownloadFile(trimmed, data);
  }, []);

  const factoryResetConfig = useCallback(async () => {
    const dest = configureTargetNodeNumRef.current;
    const client = remoteAdminClientRef.current;
    if (dest != null && client) {
      await runRemoteAdminOp(() => client.remoteFactoryResetConfig(dest));
      return;
    }
    if (!deviceRef.current) return;
    await deviceRef.current.factoryResetConfig();
  }, [runRemoteAdminOp]);

  const sendWaypoint = useCallback(
    async (wp: Omit<MeshWaypoint, 'from' | 'timestamp'>, dest = 0xffffffff, channel = 0) => {
      if (!deviceRef.current) {
        throw new Error('No Meshtastic device connected');
      }
      const geo = normalizeWaypointGeofenceForWire(wp);
      const waypoint: unknown = createMeshtasticMessage(meshtasticMeshProtobuf.WaypointSchema, {
        id: wp.id,
        latitudeI: Math.round(wp.latitude * 1e7),
        longitudeI: Math.round(wp.longitude * 1e7),
        name: wp.name,
        description: wp.description ?? '',
        icon: wp.icon ?? 0,
        lockedTo: wp.lockedTo ?? 0,
        expire: wp.expire ?? 0,
        geofenceRadius: geo.geofenceRadius,
        ...(geo.boundingBox
          ? {
              boundingBox: createMeshtasticMessage(meshtasticMeshProtobuf.BoundingBoxSchema, {
                longitudeWestI: geo.boundingBox.longitudeWestI,
                latitudeSouthI: geo.boundingBox.latitudeSouthI,
                longitudeEastI: geo.boundingBox.longitudeEastI,
                latitudeNorthI: geo.boundingBox.latitudeNorthI,
              }),
            }
          : {}),
        notifyOnEnter: geo.notifyOnEnter,
        notifyOnExit: geo.notifyOnExit,
        notifyFavoritesOnly: geo.notifyFavoritesOnly,
      });
      beginMeshtasticNonChatOutbound();
      try {
        const wpWireId = await deviceRef.current.sendWaypoint(
          waypoint,
          dest,
          toMeshtasticChannelNumber(channel),
        );
        registerMeshtasticNonChatWirePacketId(wpWireId);
      } catch (wpErr) {
        // Routing NAK rejections carry the waypoint's wire id — register it so the
        // chat routing-error fallback never attributes this NAK to a chat row.
        const wpRej = wpErr as { id?: number; packetId?: number };
        registerMeshtasticNonChatWirePacketId(
          typeof wpRej.id === 'number' ? wpRej.id : wpRej.packetId,
        );
        throw wpErr;
      } finally {
        endMeshtasticNonChatOutbound();
      }

      const chCfg = channelConfigsRef.current.find((c) => c.index === channel);
      const fromNum = resolveMeshtasticOutboundFromNodeId({
        hasDevice: !!deviceRef.current,
        myNodeNum: myNodeNumRef.current,
        lastRfSelfNodeId: lastRfSelfNodeIdRef.current,
        virtualNodeId: virtualNodeIdRef.current,
      });
      if (
        isMeshtasticMqttUplinkAvailable(mqttStatusRef.current, deviceRef.current != null, dest) &&
        fromNum > 0 &&
        chCfg?.uplinkEnabled
      ) {
        const sendWpMqtt = resolveMeshtasticMqttPublishFieldsForChannel(
          channel,
          channelConfigsRef.current,
          loadMeshtasticMqttManualChannelPsks(),
          meshtasticMqttPublishOpts(!deviceRef.current),
        );
        if (sendWpMqtt.channelName) {
          void window.electronAPI.mqtt
            .publishWaypoint({
              from: fromNum,
              to: dest >>> 0,
              channel,
              channelName: sendWpMqtt.channelName,
              pskBase64: sendWpMqtt.pskBase64,
              publishJsonMirror: sendWpMqtt.publishJsonMirror,
              waypoint: {
                id: wp.id,
                latitudeI: Math.round(wp.latitude * 1e7),
                longitudeI: Math.round(wp.longitude * 1e7),
                name: wp.name,
                description: wp.description ?? '',
                icon: wp.icon ?? 0,
                lockedTo: wp.lockedTo ?? 0,
                expire: wp.expire ?? 0,
                geofenceRadius: geo.geofenceRadius,
                boundingBox: geo.boundingBox,
                notifyOnEnter: geo.notifyOnEnter,
                notifyOnExit: geo.notifyOnExit,
                notifyFavoritesOnly: geo.notifyFavoritesOnly,
              },
            })
            .catch((e: unknown) => {
              console.debug(
                '[useMeshtasticRuntime] MQTT publishWaypoint failed ' + errLikeToLogString(e),
              );
            });
        }
      }
    },
    [],
  );

  const deleteWaypoint = useCallback(async (id: number) => {
    if (!deviceRef.current) return;
    const waypoint: unknown = createMeshtasticMessage(meshtasticMeshProtobuf.WaypointSchema, {
      id,
      expire: 1,
    });
    await deviceRef.current.sendWaypoint(waypoint, 0xffffffff, MESHTASTIC_PRIMARY_CHANNEL);

    const chCfg = channelConfigsRef.current.find((c) => c.index === 0);
    const fromNum = resolveMeshtasticOutboundFromNodeId({
      hasDevice: !!deviceRef.current,
      myNodeNum: myNodeNumRef.current,
      lastRfSelfNodeId: lastRfSelfNodeIdRef.current,
      virtualNodeId: virtualNodeIdRef.current,
    });
    if (
      isMeshtasticMqttUplinkAvailable(mqttStatusRef.current, deviceRef.current != null) &&
      fromNum > 0 &&
      chCfg?.uplinkEnabled
    ) {
      const delWpMqtt = resolveMeshtasticMqttPublishFieldsForChannel(
        0,
        channelConfigsRef.current,
        loadMeshtasticMqttManualChannelPsks(),
        meshtasticMqttPublishOpts(!deviceRef.current),
      );
      if (delWpMqtt.channelName) {
        void window.electronAPI.mqtt
          .publishWaypoint({
            from: fromNum,
            to: BROADCAST_ADDR,
            channel: 0,
            channelName: delWpMqtt.channelName,
            pskBase64: delWpMqtt.pskBase64,
            publishJsonMirror: delWpMqtt.publishJsonMirror,
            waypoint: {
              id,
              latitudeI: 0,
              longitudeI: 0,
              name: '',
              description: '',
              icon: 0,
              lockedTo: 0,
              expire: 1,
            },
          })
          .catch((e: unknown) => {
            console.debug(
              '[useMeshtasticRuntime] MQTT publishWaypoint (delete) failed ' +
                errLikeToLogString(e),
            );
          });
      }
    }
  }, []);

  const setModuleConfig = useCallback(
    async (config: unknown) => {
      const dest = configureTargetNodeNumRef.current;
      const client = remoteAdminClientRef.current;
      if (dest != null && client) {
        await runRemoteAdminOp(() => client.setRemoteModuleConfig(dest, config));
        return;
      }
      if (!deviceRef.current) return;
      await deviceRef.current.setModuleConfig(
        config as Parameters<MeshDevice['setModuleConfig']>[0],
      );
    },
    [runRemoteAdminOp],
  );

  const setCannedMessages = useCallback(
    async (messages: string[]) => {
      const dest = configureTargetNodeNumRef.current;
      const client = remoteAdminClientRef.current;
      if (dest != null && client) {
        await runRemoteAdminOp(() => client.setRemoteCannedMessages(dest, messages.join('\n')));
        return;
      }
      if (!deviceRef.current) return;
      await deviceRef.current.setCannedMessages(
        createMeshtasticMessage(meshtasticCannedMessagesProtobuf.CannedMessageModuleConfigSchema, {
          messages: messages.join('\n'),
        }) as CannedMessageConfigType,
      );
    },
    [runRemoteAdminOp],
  );

  const [ringtone, setRingtoneState] = useState<string>('');

  const setRingtone = useCallback(
    async (ringtoneStr: string) => {
      const dest = configureTargetNodeNumRef.current;
      const client = remoteAdminClientRef.current;
      if (dest != null && client) {
        await runRemoteAdminOp(() => client.setRemoteRingtone(dest, ringtoneStr));
        setRingtoneState(ringtoneStr);
        return;
      }
      if (!deviceRef.current) return;
      const msg = create(Admin.AdminMessageSchema, {
        payloadVariant: { case: 'setRingtoneMessage', value: ringtoneStr }, // eslint-disable-line @typescript-eslint/no-deprecated -- Meshtastic AdminMessage marks one payloadVariant arm deprecated; this case is not it and typescript-eslint 8.74 cannot narrow by case
      });
      await deviceRef.current.sendPacket(
        toBinary(Admin.AdminMessageSchema, msg),
        meshtasticPortnums.PortNum.ADMIN_APP,
        'self',
      );
      setRingtoneState(ringtoneStr);
    },
    [runRemoteAdminOp],
  );

  /**
   * `AdminMessage.lockdown_auth` (104) to the local radio. Lockdown is a property of the
   * attached device, so this never goes through the remote-admin client.
   */
  const sendLockdownAuth = useCallback(async (auth: MeshtasticLockdownAuthRequest) => {
    if (!deviceRef.current) return;
    await deviceRef.current.sendPacket(
      encodeMeshtasticLockdownAuth(auth),
      meshtasticPortnums.PortNum.ADMIN_APP,
      'self',
    );
  }, []);

  const getRemoteAdminSessionStatus = useCallback((nodeNum: number): RemoteAdminSessionStatus => {
    return remoteAdminClientRef.current?.sessionStore.getStatus(nodeNum) ?? 'none';
  }, []);

  const requestPosition = useCallback(async (nodeNum: number) => {
    if (!deviceRef.current) return;
    await deviceRef.current.requestPosition(nodeNum);
  }, []);

  const traceRoute = useCallback(async (nodeNum: number) => {
    if (!deviceRef.current) return;
    pendingTraceRequestsRef.current.set(nodeNum, Date.now());
    const packetId = await deviceRef.current.traceRoute(nodeNum);
    pendingTracePacketIdToTargetRef.current.set(packetId >>> 0, nodeNum);
  }, []);

  const deleteNode = useCallback(
    async (nodeId: number) => {
      const activeVirtualNodeId = virtualNodeIdRef.current;
      if (nodeId === activeVirtualNodeId && mqttStatusRef.current === 'connected') {
        throw markDeleteActiveMqttIdentityError(
          'Cannot delete active MQTT identity while MQTT is connected',
        );
      }
      if (nodeId === activeVirtualNodeId) {
        clearVirtualNodeId();
        virtualNodeIdRef.current = getOrCreateVirtualNodeId();
      }
      const storeId = resolveMeshtasticStoreIdentityId();
      // Drop queued radio and MQTT writes before the row is deleted, so a flush cannot recreate it.
      discardNodeWrites(storeId, nodeId);
      await window.electronAPI.db.deleteNode(nodeId);
      console.debug(
        `[useMeshtasticRuntime] deleteNode: removed 0x${nodeId.toString(16).toUpperCase()} from memory`,
      );
      removeNode(storeId, nodeId);
    },
    [resolveMeshtasticStoreIdentityId],
  );

  const refreshNodesFromDb = useCallback(() => {
    const storeIdAtStart = resolveMeshtasticStoreIdentityId();
    const generationAtStart = reconnectGenerationRef.current;
    void loadMeshtasticNodeMapFromDb()
      .then((nodeMap) => {
        const storeIdNow = resolveMeshtasticStoreIdentityId();
        if (
          !sameIdentityRefreshSession(
            { identityId: storeIdAtStart, generation: generationAtStart },
            { identityId: storeIdNow, generation: reconnectGenerationRef.current },
          )
        ) {
          return;
        }
        console.debug(`[useMeshtasticRuntime] refreshNodesFromDb: loaded ${nodeMap.size} nodes`);
        setNodes(nodeMap);
        replaceNodesMapInIdentityStore(storeIdNow, nodeMap);
      })
      .catch((err: unknown) => {
        console.error(
          'mcL1361 [useMeshtasticRuntime] Failed to refresh nodes: ' + errLikeToLogString(err),
        );
      });
  }, [resolveMeshtasticStoreIdentityId]);

  const refreshMessagesFromDb = useCallback(
    (opts?: { replaceFromDb?: boolean }) => {
      const profileIdentityId = getActiveMeshProfileHistoryIdentityId('meshtastic');
      void loadMeshtasticMessagesFromDb(meshtasticDbIdentityId(meshtasticIdentityIdRef.current))
        .then((fromDb) => {
          // These rows belong to a mesh profile that was left during the load.
          if (getActiveMeshProfileHistoryIdentityId('meshtastic') !== profileIdentityId) return;
          console.debug(
            `[useMeshtasticRuntime] refreshMessagesFromDb: loaded ${fromDb.length} messages`,
          );
          for (const m of fromDb) {
            if (m.packetId && m.sender_id) {
              markPacketSeen(m.sender_id, m.packetId);
            }
          }
          setMessages((prev) => mergeMeshtasticDbHydrationWithLive(prev, fromDb, opts));
          const storeId =
            meshtasticIdentityIdRef.current ?? meshtasticPendingDriverIdentityRef.current;
          if (storeId) {
            void hydrateMeshtasticMessagesFromDb(
              storeId,
              opts?.replaceFromDb ? 'replace' : 'upsert',
            ).catch((err: unknown) => {
              console.warn(
                'mcL1362 [useMeshtasticRuntime] refreshMessagesFromDb identity hydrate failed ' +
                  errLikeToLogString(err),
              );
            });
          }
        })
        .catch((err: unknown) => {
          console.error(
            'mcL1363 [useMeshtasticRuntime] Failed to refresh messages: ' + errLikeToLogString(err),
          );
        });
    },
    [markPacketSeen],
  );

  const setNodeFavorited = useCallback(async (nodeId: number, favorited: boolean) => {
    await window.electronAPI.db.setNodeFavorited(nodeId, favorited);
    // Prefer the active mesh-profile history bucket (travel ≠ Home) when no radio is bound.
    const storeId = meshtasticIdentityIdRef.current ?? getIdentityIdForProtocolClear('meshtastic');
    if (storeId) {
      patchNodeFavorited(storeId, nodeId, favorited);
      return;
    }
    setNodes((prev) => {
      const updated = new Map(prev);
      const existing = updated.get(nodeId);
      if (existing) updated.set(nodeId, { ...existing, favorited });
      return updated;
    });
  }, []);

  const refreshOurPosition = useCallback(
    async (opts?: { allowTransmit?: boolean }): Promise<OurPosition | null> => {
      const generation = ++refreshOurPositionGenerationRef.current;
      // Dual-protocol: Meshtastic hook stays mounted when user switches to MeshCore; skip host
      // GPS/IP and radio TX, but still apply a precise radio/static fix for geofences.
      if (getStoredMeshProtocol() !== 'meshtastic') {
        try {
          const storedStatic = readStoredStaticGps();
          const radioSelf = shouldPreferStaticOverDeviceGps()
            ? null
            : readRadioSelfPosition('meshtastic');
          const hasRadio =
            radioSelf?.lat != null &&
            radioSelf?.lon != null &&
            (Math.abs(radioSelf.lat) > 0.0001 || Math.abs(radioSelf.lon) > 0.0001);
          if (!hasRadio && storedStatic == null) {
            if (generation === refreshOurPositionGenerationRef.current) setOurPosition(null);
            return null;
          }
          const pos = await resolveOurPosition(
            radioSelf?.lat,
            radioSelf?.lon,
            storedStatic?.lat,
            storedStatic?.lon,
            radioSelf?.altitudeMeters,
          );
          if (generation !== refreshOurPositionGenerationRef.current) return null;
          if (pos && (pos.source === 'device' || pos.source === 'static')) {
            setOurPosition(pos);
            return pos;
          }
          setOurPosition(null);
          return null;
        } finally {
          if (generation === refreshOurPositionGenerationRef.current) {
            setGpsLoading(false);
          }
        }
      }
      setGpsLoading(true);
      const applyResolvedPositionToSelfNode = (
        pos: OurPosition,
        selfNodeId: number,
        isVirtualNode: boolean,
      ): void => {
        let selfNodeToPersist: MeshNode | undefined;
        updateNodes((prev) => {
          const updated = new Map(prev);
          const existing = updated.get(selfNodeId) ?? emptyNode(selfNodeId);
          const node: MeshNode = {
            ...existing,
            node_id: selfNodeId,
            latitude: pos.lat,
            longitude: pos.lon,
            last_heard: Date.now(),
            lastPositionWarning: undefined,
            ...(isVirtualNode
              ? { long_name: MQTT_ONLY_VIRTUAL_LONG_NAME, role: ROLE_CLIENT, hops_away: 0 }
              : {}),
          };
          updated.set(selfNodeId, node);
          if (!isVirtualNode) selfNodeToPersist = node;
          return updated;
        });
        if (selfNodeToPersist) persistMeshtasticNode(selfNodeToPersist);
      };
      try {
        const storedStatic = readStoredStaticGps();
        const staticLat = storedStatic?.lat;
        const staticLon = storedStatic?.lon;
        // Device GPS wins over static unless the active saved location opts into preferOverDevice.
        // Never read the self node row (app-resolved / SQLite-restored) as device GPS.
        const radioSelf = shouldPreferStaticOverDeviceGps()
          ? null
          : readRadioSelfPosition('meshtastic');
        const pos = await resolveOurPosition(
          radioSelf?.lat,
          radioSelf?.lon,
          staticLat,
          staticLon,
          radioSelf?.altitudeMeters,
        );
        if (generation !== refreshOurPositionGenerationRef.current) {
          return null;
        }
        setOurPosition(pos);
        if (getStoredMeshProtocol() === 'meshtastic') {
          publishOurPositionReference(pos);
        }

        // IP/browser fixes are city-level: never write them into the self node or SQLite.
        if (pos && !isLowAccuracyPosition(pos.source)) {
          const hasDevice = !!deviceRef.current;
          const selfNodeId = resolvePositionSelfNodeId({
            hasDevice,
            myNodeNum: myNodeNumRef.current,
            mqttConnected: mqttStatusRef.current === 'connected',
            virtualNodeId: virtualNodeIdRef.current,
          });
          if (selfNodeId > 0) {
            applyResolvedPositionToSelfNode(
              pos,
              selfNodeId,
              !hasDevice && selfNodeId === virtualNodeIdRef.current,
            );
          }

          // Radio-driven local re-resolve (onSelfRadioPosition) must not push setPosition.
          const shouldSendToDevice = shouldSendResolvedPositionToDevice({
            position: pos,
            allowTransmit: opts?.allowTransmit !== false,
            meshtasticRole: readAppliedMeshtasticRole(
              meshtasticIdentityIdRef.current,
              myNodeNumRef.current,
            ),
            deviceGpsMode: deviceGpsModeRef.current,
            hasDevice: !!deviceRef.current,
          });

          if (shouldSendToDevice && deviceRef.current) {
            deviceRef.current
              .setPosition(
                create(meshtasticMeshProtobuf.PositionSchema, {
                  latitudeI: Math.round(pos.lat * 1e7),
                  longitudeI: Math.round(pos.lon * 1e7),
                  time: Math.floor(Date.now() / 1000),
                }),
              )
              .catch((e: unknown) => {
                console.debug(
                  '[useMeshtasticRuntime] setPosition non-fatal ' + errLikeToLogString(e),
                );
              });
          }
        }
        return pos;
      } finally {
        if (generation === refreshOurPositionGenerationRef.current) {
          setGpsLoading(false);
        }
      }
    },
    [updateNodes],
  );

  // Keep ref in sync so intervals/callbacks always call the latest version
  refreshOurPositionRef.current = refreshOurPosition;

  // Resolve position on app startup regardless of device connection
  useEffect(() => {
    void refreshOurPositionRef.current().catch((e: unknown) => {
      console.debug(
        '[useMeshtasticRuntime] initial refreshOurPosition failed ' + errLikeToLogString(e),
      );
    });
  }, []);

  useEffect(
    () =>
      subscribeStaticGpsChanged(() => {
        void refreshOurPositionRef.current().catch((e: unknown) => {
          console.debug(
            '[useMeshtasticRuntime] refreshOurPosition after static GPS change ' +
              errLikeToLogString(e),
          );
        });
      }),
    [],
  );

  const sendPositionToDevice = useCallback(async (lat: number, lon: number, alt?: number) => {
    if (!deviceRef.current) return;
    const meshtasticRole = readAppliedMeshtasticRole(
      meshtasticIdentityIdRef.current,
      myNodeNumRef.current,
    );
    if (!canTransmitLocation({ protocol: 'meshtastic', meshtasticRole })) return;

    // Firmware ≥2.3.3: AdminMessage.set_fixed_position (issue #1711). Older/unknown: setPosition.
    if (meshtasticFirmwareSupportsSetFixedPosition(firmwareVersionRef.current)) {
      await deviceRef.current.sendPacket(
        buildSetFixedPositionAdminBytes(lat, lon, alt),
        meshtasticPortnums.PortNum.ADMIN_APP,
        'self',
      );
      return;
    }

    await deviceRef.current.setPosition(
      createMeshtasticMessage(meshtasticMeshProtobuf.PositionSchema, {
        latitudeI: Math.round(lat * 1e7),
        longitudeI: Math.round(lon * 1e7),
        altitude: alt ?? 0,
        time: Math.floor(Date.now() / 1000),
      }) as PositionType,
    );
  }, []);

  const updateGpsInterval = useCallback(
    (secs: number) => {
      stopGpsInterval();
      if (secs > 0 && isShareMyLocationEnabled()) {
        gpsIntervalRef.current = setInterval(() => {
          refreshOurPositionRef.current().catch((err: unknown) => {
            console.error(
              'mcL1364 [useMeshtasticRuntime] GPS interval refresh error: ' +
                errLikeToLogString(err),
            );
          });
        }, secs * 1000);
      }
    },
    [stopGpsInterval],
  );

  const requestRefresh = useCallback(async () => {
    if (!deviceRef.current) return;
    isConfiguringRef.current = true;
    setMeshtasticConfigurePhase(true);
    meshtasticIngestSessionRef.current?.setConfiguring(true);
    try {
      await deviceRef.current.configure();
    } finally {
      clearMeshtasticConfigureState();
    }
  }, []);

  const sendReaction = useCallback(
    (glyph: string, replyId: number, channel: number): Promise<void> => {
      const hasMqtt = mqttStatusRef.current === 'connected';
      if (!deviceRef.current && !hasMqtt) return Promise.reject(new Error('Not connected'));
      const from = resolveMeshtasticOutboundFromNodeId({
        hasDevice: !!deviceRef.current,
        myNodeNum: myNodeNumRef.current,
        lastRfSelfNodeId: lastRfSelfNodeIdRef.current,
        virtualNodeId: virtualNodeIdRef.current,
      });
      if (!deviceRef.current && myNodeNumRef.current !== from) {
        myNodeNumRef.current = from;
        setState((prev) => ({ ...prev, myNodeNum: from }));
      }
      const identityId = resolveMeshtasticStoreIdentityId();
      const storeMsgs = readIdentityMessages();
      const repliedMsg =
        storeMsgs.find((m) => m.packetId === replyId) ??
        storeMsgs.find((m) => m.timestamp === replyId) ??
        null;
      const wireReplyId = repliedMsg?.packetId;
      if (wireReplyId == null || wireReplyId === 0) {
        return Promise.reject(
          new Error(
            'Tapback requires the message RF packet id (wait for send ack or refresh chat).',
          ),
        );
      }
      const replyTargetsMqttOnly = repliedMsg?.receivedVia === 'mqtt';
      if (hasMqtt && replyTargetsMqttOnly) {
        // Meshtastic MQTT server does not support tapbacks (#341).
        return Promise.reject(new Error(CHAT_SEND_ERROR_MQTT_ORIGIN_REACTION_KEY));
      }
      const parsed = reactionGlyphFromPicker(glyph);
      if (!parsed) {
        return Promise.reject(new Error('Invalid reaction emoji'));
      }
      const tapPayload = parsed.glyph;
      const safeScalar = sanitizeUnicodeReactionScalar(parsed.scalar);
      if (safeScalar === undefined) {
        return Promise.reject(new Error('Invalid reaction emoji'));
      }

      const reactionMqttPlan = meshtasticOwnMqttPublishPlan({
        uplinkEnabled: Boolean(
          channelConfigsRef.current.find((c) => c.index === channel)?.uplinkEnabled,
        ),
        destination: BROADCAST_ADDR,
      });
      // MQTT-only reactions follow the same uplink rule as chat: no publish when uplink is off.
      if (!deviceRef.current && hasMqtt && !reactionMqttPlan.publish) {
        return Promise.reject(new Error('No MQTT channel configured for reaction'));
      }

      const msg: ChatMessage = {
        sender_id: from,
        sender_name: getNodeName(from),
        payload: tapPayload,
        channel,
        timestamp: Date.now(),
        emoji: safeScalar,
        replyId: wireReplyId,
        localOutbound: true,
      };

      if (identityId) {
        const reactionTempId = (Math.floor(Math.random() * 0xfffffffe) + 1) >>> 0; // NOSONAR non-crypto local temp reaction id
        upsertMessage(identityId, {
          id: String(reactionTempId),
          from,
          senderName: getNodeName(from),
          to: BROADCAST_ADDR,
          payload: tapPayload,
          channelIndex: channel,
          timestamp: msg.timestamp,
          status: 'sending',
          localOutbound: true,
          tapback: true,
          replyTo: String(wireReplyId),
        });
        trackMeshtasticOutboundTempId(reactionTempId, String(reactionTempId));
        persistMeshtasticMessage(
          { ...msg, packetId: reactionTempId },
          meshtasticDbIdentityId(meshtasticIdentityIdRef.current),
        );
      }

      // Device transport — mesh.proto: `emoji` is a boolean flag; the glyph is UTF-8 in `payload`.
      if (deviceRef.current) {
        deviceRef.current
          .sendText(
            tapPayload,
            'broadcast',
            true,
            toMeshtasticChannelNumber(channel),
            wireReplyId,
            MESHTASTIC_TAPBACK_DATA_EMOJI_FLAG,
          )
          .then(() => {})
          .catch((e: unknown) => {
            console.warn(
              'mcL1365 [useMeshtasticRuntime] sendReaction device sendText failed ' +
                errLikeToLogString(e),
            );
          });
      } else if (hasMqtt) {
        const reactionMqtt = resolveMeshtasticMqttPublishFieldsForChannel(
          channel,
          channelConfigsRef.current,
          loadMeshtasticMqttManualChannelPsks(),
          meshtasticMqttPublishOpts(true),
        );
        if (!reactionMqtt.channelName) {
          return Promise.reject(new Error('No MQTT channel configured for reaction'));
        }
        return window.electronAPI.mqtt
          .publish({
            text: tapPayload,
            from,
            channel,
            destination: BROADCAST_ADDR,
            channelName: reactionMqtt.channelName,
            pskBase64: reactionMqtt.pskBase64,
            emoji: MESHTASTIC_TAPBACK_DATA_EMOJI_FLAG,
            replyId: wireReplyId,
            publishJsonMirror: reactionMqtt.publishJsonMirror,
            primaryOnly: reactionMqttPlan.primaryOnly,
          })
          .then((packetId) => {
            isDuplicate(from, packetId);
          });
      }

      return Promise.resolve();
    },
    [getNodeName, isDuplicate, readIdentityMessages, resolveMeshtasticStoreIdentityId],
  );

  const sendStatusEvents = useCallback(() => {
    const activeStatuses = ['connected', 'configured', 'stale', 'reconnecting'];
    if (activeStatuses.includes(state.status)) {
      window.electronAPI.notifyDeviceConnected(undefined, state.connectionType);
    } else if (state.status === 'disconnected') {
      window.electronAPI.notifyDeviceDisconnected();
    }
  }, [state.status, state.connectionType]);

  useEffect(() => {
    sendStatusEvents();
  }, [sendStatusEvents]);

  // Clear main's connection flag if this runtime unmounts while still "live"
  // (e.g. protocol disabled); status-driven notifyDeviceDisconnected alone would not run.
  useEffect(() => {
    return () => {
      window.electronAPI.notifyDeviceDisconnected();
    };
  }, []);

  useEffect(() => {
    if (state.status === 'disconnected') {
      setTelemetryDeviceUpdateInterval(null);
    }
  }, [state.status]);

  const telemetryEnabled =
    telemetryDeviceUpdateInterval === null ? null : telemetryDeviceUpdateInterval > 0;

  const selfNodeId =
    state.myNodeNum > 0
      ? state.myNodeNum
      : mqttStatus === 'connected'
        ? resolveMqttOnlyFromNodeId(lastRfSelfNodeIdRef.current, virtualNodeIdRef.current)
        : 0;
  const virtualNodeId = virtualNodeIdRef.current;

  const getNodes = useCallback(() => readIdentityNodes(), [readIdentityNodes]);

  const clearRawPackets = useCallback(() => {
    setRawPackets([]);
  }, []);

  // Read identity-scoped store slices synchronously (no zustand subscribe here — App
  // subscribes via useMessages/useNodes; hook setState still triggers re-renders).
  const meshtasticDeviceRecord = useDeviceStore((s) =>
    meshtasticIdentityId ? s.devices[meshtasticIdentityId] : undefined,
  );
  const meshtasticNodesFromStore = useNodeStore((s) =>
    meshtasticIdentityId ? s.nodes[meshtasticIdentityId] : undefined,
  );
  const meshtasticTraceRoutesFromStore = useNodeStore((s) =>
    meshtasticIdentityId ? s.traceRoutes[meshtasticIdentityId] : undefined,
  );
  const meshtasticWaypointsFromStore = useNodeStore((s) =>
    meshtasticIdentityId ? s.waypoints[meshtasticIdentityId] : undefined,
  );
  const meshtasticNeighborInfoFromStore = useNodeStore((s) =>
    meshtasticIdentityId ? s.neighborInfo[meshtasticIdentityId] : undefined,
  );
  const meshtasticConnectionFromStore = useConnectionStore((s) =>
    meshtasticIdentityId ? s.connections[meshtasticIdentityId] : undefined,
  );
  const meshtasticMessagesFromStore = useMessageStore((s) =>
    meshtasticIdentityId ? s.messages[meshtasticIdentityId] : undefined,
  );

  const resolvedMessages = useMemo(() => {
    if (!meshtasticIdentityId) return messages;
    if (!meshtasticMessagesFromStore) return messages;
    const fromStore = messageRecordsToChatMessages(Object.values(meshtasticMessagesFromStore));
    return fromStore.length > 0 ? fromStore : messages;
  }, [meshtasticIdentityId, messages, meshtasticMessagesFromStore]);

  const resolvedNodes = useMemo(() => {
    if (!meshtasticIdentityId) return nodes;
    if (!meshtasticNodesFromStore) return nodes;
    // Empty store is valid (e.g. after delete); do not fall back to stale hook-local Map.
    return nodeRecordBucketToMeshNodeMap(meshtasticNodesFromStore);
  }, [meshtasticIdentityId, nodes, meshtasticNodesFromStore]);

  const resolvedTraceRouteResults = useMemo(() => {
    if (!meshtasticIdentityId) return traceRouteResults;
    const traceRoutesFromStore = meshtasticTraceRoutesFromStore ?? [];
    if (traceRoutesFromStore.length === 0) return traceRouteResults;
    return traceRouteEventsToResultsMap(traceRoutesFromStore);
  }, [meshtasticIdentityId, traceRouteResults, meshtasticTraceRoutesFromStore]);

  const resolvedWaypoints = useMemo(() => {
    if (!meshtasticIdentityId) return waypoints;
    const waypointsFromStore = meshtasticWaypointsFromStore ?? {};
    if (Object.keys(waypointsFromStore).length === 0) return waypoints;
    return waypointEventsToMeshWaypointMap(waypointsFromStore);
  }, [meshtasticIdentityId, waypoints, meshtasticWaypointsFromStore]);

  const resolvedNeighborInfo = useMemo(() => {
    if (!meshtasticIdentityId) return neighborInfo;
    return neighborInfoEventsToRecordMap(meshtasticNeighborInfoFromStore ?? {});
  }, [meshtasticIdentityId, neighborInfo, meshtasticNeighborInfoFromStore]);

  const resolvedQueueStatus = useMemo(() => {
    if (!meshtasticIdentityId) return queueStatus;
    const conn = meshtasticConnectionFromStore;
    if (conn?.queueFree != null && conn.queueMax != null) {
      return { free: conn.queueFree, maxlen: conn.queueMax, res: 0 };
    }
    return queueStatus;
  }, [meshtasticIdentityId, queueStatus, meshtasticConnectionFromStore]);

  const persistedChannelLayout = useMemo(
    () => loadLastChannelLayout('meshtastic', getActiveMeshProfileHistoryIdentityId('meshtastic')),
    // History identity is read from the profile store; identity rebind reloads the bucket.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- history identity is read from the profile store.
    [meshtasticIdentityId],
  );
  const resolvedChannels = useMemo(
    () =>
      resolveMeshtasticChannels({
        meshtasticIdentityId,
        deviceRecordChannels: meshtasticDeviceRecord?.channels,
        hookChannels: channels,
        lastKnownChannels: lastKnownChannelsRef.current,
        persistedLastChannels: persistedChannelLayout?.channels,
        hookChannelsArePlaceholder:
          isPlaceholderChannelList(channels) &&
          channelConfigs.length === 0 &&
          !meshtasticDeviceRecord?.channelConfigs.length,
      }),
    [
      meshtasticIdentityId,
      channels,
      channelConfigs,
      meshtasticDeviceRecord,
      persistedChannelLayout,
    ],
  );
  // Cache the last known real channel list post-commit — never mutate the ref
  // inside the useMemo above; React may replay or discard a render, which
  // would leak an uncommitted device's channels into the cache. A different
  // non-null identity drops the previous radio's cache; a null gap keeps it.
  useEffect(() => {
    if (!meshtasticIdentityId) return;
    if (
      lastKnownChannelsIdentityRef.current != null &&
      lastKnownChannelsIdentityRef.current !== meshtasticIdentityId
    ) {
      lastKnownChannelsRef.current = [];
    }
    lastKnownChannelsIdentityRef.current = meshtasticIdentityId;
    if (meshtasticDeviceRecord?.channels.length) {
      lastKnownChannelsRef.current = meshtasticDeviceRecord.channels;
    }
  }, [meshtasticIdentityId, meshtasticDeviceRecord]);

  // Persist names + channel keys (never PSKs) so Chat can restore chips after a restart.
  useEffect(() => {
    const radioNodeId = state.myNodeNum;
    const rfDumpReady = state.status === 'configured' || state.status === 'stale';
    const configs = meshtasticDeviceRecord?.channelConfigs.length
      ? meshtasticDeviceRecord.channelConfigs
      : channelConfigs;
    const pills = rfDumpReady
      ? (meshtasticDeviceRecord?.channels ?? [])
      : meshtasticDeviceRecord?.channels.length
        ? meshtasticDeviceRecord.channels
        : channels;
    const keyByIndex = buildMeshtasticChannelKeyByIndex(configs);
    const mqttOnlyDump = isMeshtasticMqttOnlyChannelDump({
      rfDevicePresent: deviceRef.current != null,
      mqttConnected: mqttStatus === 'connected',
      configCount: configs.length,
    });
    if (
      !shouldPersistMeshtasticLastChannelLayout({
        pillsLength: pills.length,
        keyCount: Object.keys(keyByIndex).length,
        rfDumpReady,
        mqttOnlyDump,
      })
    ) {
      return;
    }
    const historyId = getActiveMeshProfileHistoryIdentityId('meshtastic');
    const existing = loadLastChannelLayout('meshtastic', historyId);
    // Disconnect keeps chips while myNodeNum drops to 0; do not forget the last radio id.
    const persistedRadioNodeId = radioNodeId > 0 ? radioNodeId : (existing?.radioNodeId ?? 0);
    saveLastChannelLayout('meshtastic', historyId, {
      radioNodeId: persistedRadioNodeId,
      channels: pills,
      keyByIndex,
    });
  }, [
    channelConfigs,
    channels,
    meshtasticDeviceRecord,
    meshtasticIdentityId,
    mqttStatus,
    state.myNodeNum,
    state.status,
  ]);

  const resolvedChannelConfigs = useMemo(() => {
    if (!meshtasticIdentityId) return channelConfigs;
    if (meshtasticDeviceRecord?.channelConfigs.length) return meshtasticDeviceRecord.channelConfigs;
    return channelConfigs;
  }, [meshtasticIdentityId, channelConfigs, meshtasticDeviceRecord]);

  // Channel configs now arrive through MeshtasticProtocol → deviceStore, so the
  // ref MQTT uplink reads must follow the resolved list (store first, hook state
  // for MQTT-only presets) rather than the hook state alone. Re-push topic→index
  // when RF channels land after a cold-start MQTT connect (LongFast may be non-0).
  // Debounce while channels stream one-by-one; main-process updateChannelKeys is
  // also merge-safe so a partial OnTrail-only push cannot wipe LongFast@1.
  useEffect(() => {
    channelConfigsRef.current = resolvedChannelConfigs;
    schedulePushMqttChannelKeys();
  }, [resolvedChannelConfigs, schedulePushMqttChannelKeys]);

  const resolvedModuleConfigMaps = useMemo(() => {
    const fromStore = meshtasticDeviceRecord?.moduleConfigs ?? {};
    const fromLocal = moduleConfigs;
    const cacheMatchesIdentity =
      meshtasticIdentityId != null &&
      lastKnownModuleConfigsIdentityRef.current === meshtasticIdentityId;
    const lastKnown = cacheMatchesIdentity ? lastKnownModuleConfigsRef.current : {};
    if (!meshtasticIdentityId) {
      return resolveMeshtasticModuleConfigs({
        fromStore: {},
        fromLocal,
        lastKnown: {},
      });
    }
    return resolveMeshtasticModuleConfigs({
      fromStore,
      fromLocal,
      lastKnown,
    });
  }, [meshtasticIdentityId, moduleConfigs, meshtasticDeviceRecord]);

  // Cache display map post-commit — never mutate the refs inside the useMemo above.
  useEffect(() => {
    if (!meshtasticIdentityId) return;
    if (
      lastKnownModuleConfigsIdentityRef.current != null &&
      lastKnownModuleConfigsIdentityRef.current !== meshtasticIdentityId
    ) {
      lastKnownModuleConfigsRef.current = {};
    }
    lastKnownModuleConfigsIdentityRef.current = meshtasticIdentityId;
    if (Object.keys(resolvedModuleConfigMaps.display).length > 0) {
      lastKnownModuleConfigsRef.current = resolvedModuleConfigMaps.display;
    }
  }, [meshtasticIdentityId, resolvedModuleConfigMaps]);

  const resolvedModuleConfigs = resolvedModuleConfigMaps.display;
  const resolvedLiveModuleConfigs = resolvedModuleConfigMaps.live;

  // Remember our own MeshBeacon broadcast settings for own-node text beacon badges.
  // Only explicit live module config (never disconnect/remote-target snapshots) updates it.
  useEffect(() => {
    if (configureTargetNodeNumRef.current != null) return;
    if (!Object.hasOwn(resolvedLiveModuleConfigs, 'meshBeacon')) return;
    const nodeNum = myNodeNumRef.current || state.myNodeNum || lastRfSelfNodeIdRef.current;
    if (!Number.isFinite(nodeNum) || nodeNum <= 0) return;
    useMeshBeaconStore.getState().syncOwnFingerprint(nodeNum, resolvedLiveModuleConfigs.meshBeacon);
  }, [configureTargetNodeNum, resolvedLiveModuleConfigs, state.myNodeNum]);

  const resolvedMeshtasticConfigSlices = useMemo(() => {
    if (!meshtasticIdentityId) return {};
    return meshtasticDeviceRecord?.meshtasticConfigSlices ?? {};
  }, [meshtasticIdentityId, meshtasticDeviceRecord]);

  const resolvedDeviceLogs = useMemo(() => {
    if (!meshtasticIdentityId) return deviceLogs;
    if (meshtasticDeviceRecord?.deviceLogs.length) return meshtasticDeviceRecord.deviceLogs;
    return deviceLogs;
  }, [meshtasticIdentityId, deviceLogs, meshtasticDeviceRecord]);

  const resolvedRawPackets = useMemo(() => {
    if (!meshtasticIdentityId) return rawPackets;
    if (meshtasticDeviceRecord?.rawPackets.length) return meshtasticDeviceRecord.rawPackets;
    return rawPackets;
  }, [meshtasticIdentityId, rawPackets, meshtasticDeviceRecord]);

  useEffect(() => {
    const identityId = getIdentityIdForProtocol('meshtastic') ?? meshtasticIdentityId;
    if (!identityId) return;
    setConnection(identityId, {
      status: state.status,
      connectionLoss: state.connectionLoss,
      serialNeedsReselect: state.serialNeedsReselect,
      myNodeNum: state.myNodeNum,
      connectionType: state.connectionType,
      reconnectAttempt: state.reconnectAttempt,
      lastDataReceivedAt: state.lastDataReceived ? new Date(state.lastDataReceived) : undefined,
      firmwareVersion: state.firmwareVersion,
      manufacturerModel: state.manufacturerModel,
      batteryPercent: state.batteryPercent,
      batteryCharging: state.batteryCharging,
      mqttStatus,
    });
  }, [meshtasticIdentityId, state, mqttStatus]);

  const latchExplicitDisconnect = useCallback(() => {
    const already = meshtasticExplicitDisconnectRef.current;
    meshtasticExplicitDisconnectRef.current = true;
    return !already;
  }, []);
  const clearExplicitDisconnectLatch = useCallback(() => {
    meshtasticExplicitDisconnectRef.current = false;
  }, []);

  const releaseSerialHoldRef = useRef<() => Promise<void>>(async () => {});
  releaseSerialHoldRef.current = async () => {
    // Another protocol takes the port. If only an older radio is on it, that is no reason to give up
    // the one in use, or the one the user has just picked.
    const hasLeftSerial = (): boolean => {
      const type = connectionParamsRef.current?.type;
      return type !== undefined && type !== 'serial';
    };
    // Unless it is the app that closes that radio, to open it again.
    const reconnecting = isReconnectingRef.current;
    const newestConnect = newestConnectGenerationRef.current;
    const closed = await connectionDriver.runQueuedDisconnects('meshtastic');
    // The user can pick another radio during each of these waits. A wake (null) is no such pick.
    const isReplaced = (): boolean =>
      newestConnectGenerationRef.current !== null &&
      newestConnectGenerationRef.current !== newestConnect;
    const keepsSession = (): boolean =>
      (closed && !reconnecting) || hasLeftSerial() || isReplaced();
    if (!keepsSession()) {
      serialRediscoveryStopRef.current?.();
      serialRediscoveryStopRef.current = null;
      latchExplicitDisconnect();
    }
    await releasePublishedSerialOpenHold('meshtastic');
    if (keepsSession()) return;
    await finalizeDriverDisconnect({ disconnectDriver: true });
  };

  useEffect(() => {
    registerMeshtasticSerialDisconnectTarget({
      isSerialConnected: () =>
        getSerialOpenHold('meshtastic') != null ||
        (connectionParamsRef.current?.type === 'serial' &&
          (deviceRef.current != null || meshtasticDriverConnectedRef.current)),
      getOpenSerialPort: () => {
        const fromParams = connectionParamsRef.current?.serialPort ?? null;
        if (fromParams) return fromParams;
        const device = deviceRef.current;
        const fromDevice = device ? getSerialPortFromMeshTransport(device.transport) : null;
        return fromDevice ?? getSerialOpenHold('meshtastic');
      },
      onDisconnected: () => handleConnectionLostRef.current(),
      releaseHold: () => releaseSerialHoldRef.current(),
      keepsLastPort: () =>
        connectionParamsRef.current?.type === 'serial' && !meshtasticExplicitDisconnectRef.current,
    });
    return () => registerMeshtasticSerialDisconnectTarget(null);
  }, []);

  useEffect(() => {
    registerMeshtasticSession({
      prepareRfConnect,
      attachRfSession,
      handleRfConnectFailure,
      finalizeDriverDisconnect,
      latchExplicitDisconnect,
      clearExplicitDisconnectLatch,
      hasRadio: () => deviceRef.current != null,
      isReconnecting: () => isReconnectingRef.current,
      connectAutomatic,
      sendChatMessage: sendMessage,
    });
    return () => registerMeshtasticSession(null);
  }, [
    prepareRfConnect,
    attachRfSession,
    handleRfConnectFailure,
    finalizeDriverDisconnect,
    latchExplicitDisconnect,
    clearExplicitDisconnectLatch,
    connectAutomatic,
    sendMessage,
  ]);

  return useMemo(
    () => ({
      state,
      mqttStatus,
      mqttConnectionLoss,
      messages: resolvedMessages,
      nodes: resolvedNodes,
      telemetry,
      signalTelemetry,
      environmentTelemetry,
      channels: resolvedChannels,
      channelConfigs: resolvedChannelConfigs,
      loraConfig,
      traceRouteResults: resolvedTraceRouteResults,
      ourPosition,
      selfNodeId,
      virtualNodeId,
      lastRfSelfNodeId: lastRfSelfNodeIdRef.current,
      deviceGpsMode,
      deviceFixedPosition,
      telemetryEnabled,
      telemetryDeviceUpdateInterval,
      connect,
      connectAutomatic,
      disconnect,
      onPowerSuspend,
      onPowerResume,
      prepareRfConnect,
      attachRfSession,
      handleRfConnectFailure,
      finalizeDriverDisconnect,
      sendMessage,
      sendReaction,
      setConfig,
      commitConfig,
      setDeviceChannel,
      clearChannel,
      applyChannelSet,
      exportDeviceBackup,
      importDeviceBackup,
      reboot,
      shutdown,
      factoryReset,
      resetNodeDb,
      requestPosition,
      traceRoute,
      deleteNode,
      setNodeFavorited,
      refreshNodesFromDb,
      refreshMessagesFromDb,
      requestRefresh,
      gpsLoading,
      refreshOurPosition,
      sendPositionToDevice,
      updateGpsInterval,
      getNodeName,
      getPickerStyleNodeLabel,
      getFullNodeLabel,
      getNodes,
      deviceOwner,
      setOwner,
      queueStatus: resolvedQueueStatus,
      deviceLogs: resolvedDeviceLogs,
      rawPackets: resolvedRawPackets,
      clearRawPackets,
      neighborInfo: resolvedNeighborInfo,
      waypoints: resolvedWaypoints,
      rebootOta,
      enterDfuMode,
      xmodemUpload,
      xmodemDownload,
      factoryResetConfig,
      sendWaypoint,
      deleteWaypoint,
      moduleConfigs: resolvedModuleConfigs,
      liveModuleConfigs: resolvedLiveModuleConfigs,
      meshtasticConfigSlices: resolvedMeshtasticConfigSlices,
      setModuleConfig,
      setCannedMessages,
      ringtone,
      setRingtone,
      sendLockdownAuth,
      securityConfig,
      remoteAdminKeysByNode,
      getRemoteAdminKeyForNode,
      setRemoteAdminKeyForNode,
      getRemoteAdminSessionStatus,
      configureTargetNodeNum,
      setConfigureTargetNodeNum,
      remoteAdminStatus,
      remoteAdminError,
      remoteConfigSnapshot,
      remoteConfigChannelsTailStatus,
      refreshRemoteConfigSnapshot,
      // ─── Additional packet type state ───────────────────────────────
      remoteHardwareMessages,
      audioMessages,
      detectionSensorEvents,
      pingResponses,
      ipTunnelMessages,
      paxCounterData,
      meshBeacons,
      nodeStatuses,
      serialMessages,
      storeForwardMessages,
      requestStoreForwardHistory,
      rangeTestPackets,
      zpsMessages,
      simulatorPackets,
      atakMessages,
      mapReports,
      privateMessages,
      /** Identity id for protocol-scoped stores; null when disconnected. */
      identityId: meshtasticIdentityId,
    }),
    [
      state,
      mqttStatus,
      mqttConnectionLoss,
      resolvedMessages,
      resolvedNodes,
      telemetry,
      signalTelemetry,
      environmentTelemetry,
      resolvedChannels,
      resolvedChannelConfigs,
      loraConfig,
      resolvedTraceRouteResults,
      ourPosition,
      selfNodeId,
      virtualNodeId,
      deviceGpsMode,
      deviceFixedPosition,
      telemetryEnabled,
      telemetryDeviceUpdateInterval,
      connect,
      connectAutomatic,
      disconnect,
      onPowerSuspend,
      onPowerResume,
      prepareRfConnect,
      attachRfSession,
      handleRfConnectFailure,
      finalizeDriverDisconnect,
      sendMessage,
      sendReaction,
      setConfig,
      commitConfig,
      setDeviceChannel,
      clearChannel,
      applyChannelSet,
      exportDeviceBackup,
      importDeviceBackup,
      reboot,
      shutdown,
      factoryReset,
      resetNodeDb,
      requestPosition,
      traceRoute,
      deleteNode,
      setNodeFavorited,
      refreshNodesFromDb,
      refreshMessagesFromDb,
      requestRefresh,
      gpsLoading,
      refreshOurPosition,
      sendPositionToDevice,
      updateGpsInterval,
      getNodeName,
      getPickerStyleNodeLabel,
      getFullNodeLabel,
      getNodes,
      deviceOwner,
      setOwner,
      resolvedQueueStatus,
      resolvedDeviceLogs,
      resolvedRawPackets,
      clearRawPackets,
      resolvedNeighborInfo,
      resolvedWaypoints,
      rebootOta,
      enterDfuMode,
      xmodemUpload,
      xmodemDownload,
      factoryResetConfig,
      sendWaypoint,
      deleteWaypoint,
      resolvedModuleConfigs,
      resolvedLiveModuleConfigs,
      resolvedMeshtasticConfigSlices,
      setModuleConfig,
      setCannedMessages,
      ringtone,
      setRingtone,
      sendLockdownAuth,
      securityConfig,
      remoteAdminKeysByNode,
      getRemoteAdminKeyForNode,
      setRemoteAdminKeyForNode,
      getRemoteAdminSessionStatus,
      configureTargetNodeNum,
      setConfigureTargetNodeNum,
      remoteAdminStatus,
      remoteAdminError,
      remoteConfigSnapshot,
      remoteConfigChannelsTailStatus,
      refreshRemoteConfigSnapshot,
      remoteHardwareMessages,
      audioMessages,
      detectionSensorEvents,
      pingResponses,
      ipTunnelMessages,
      paxCounterData,
      meshBeacons,
      nodeStatuses,
      serialMessages,
      storeForwardMessages,
      requestStoreForwardHistory,
      rangeTestPackets,
      zpsMessages,
      simulatorPackets,
      atakMessages,
      mapReports,
      privateMessages,
      meshtasticIdentityId,
    ],
  );
}

export function emptyNode(nodeId: number): MeshNode {
  return {
    node_id: nodeId,
    short_name: '',
    long_name: '',
    hw_model: '',
    snr: 0,
    battery: 0,
    last_heard: 0,
    latitude: null,
    longitude: null,
    role: undefined,
  };
}

export {
  computeNodeInfoLastHeardMs,
  mergeMeshtasticUserPacketLastHeard,
} from '../lib/meshtasticLastHeard';

export function createChatStubNode(nodeId: number, source: 'rf' | 'mqtt'): MeshNode {
  const base = emptyNode(nodeId);
  return {
    ...base,
    long_name: '',
    short_name: '',
    source,
    heard_via_mqtt_only: source === 'mqtt',
    last_heard: Date.now(),
  };
}

export type MeshtasticRuntime = ReturnType<typeof useMeshtasticRuntime>;
