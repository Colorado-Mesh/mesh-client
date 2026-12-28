import { contextBridge, ipcRenderer } from 'electron';

import type { AiHistoryQuery } from '../shared/ai-history';
import type {
  AiEndpointConfig,
  AiModelProgress,
  AiProviderStatus,
  AiSummaryChunk,
  AiSummaryDone,
  AiSummaryError,
  AiSummaryRequest,
} from '../shared/ai-types';
import type {
  AppDataCleanupCategoryId,
  AppDataCleanupResult,
  AppDataCleanupSummary,
} from '../shared/appDataCleanup';
import type { BeaconConnectRequest, BeaconConnectResult, BeaconFeedUpdate } from '../shared/beacon';
import type { ConnectionDebugCaptureStatus } from '../shared/connectionDebugCapture';
import {
  type ConnectionPreflightRequest,
  type ConnectionPreflightResult,
  SUBNET_MISMATCH_CHANNEL,
  type SubnetMismatchEvent,
} from '../shared/connectionPreflight';
import type {
  BlePeripheralOwner,
  BleScanOwner,
  ElectronAPI,
  GattBleConnectResult,
  GattBleDevice,
  GattBleIssuePayload,
  GattBleLinkRssiPayload,
  GattBlePairResult,
  GattBlePairStateResult,
  GattBleSessionId,
  MeshNode,
  MeshProtocol,
  MQTTSettings,
  MQTTStatus,
  OutboxEntry,
  OutboxEntryInput,
  OutboxStatus,
  ReadReticulumAttachmentAsDataUrlOpts,
  ReadReticulumAttachmentAsDataUrlResult,
  ReadReticulumAttachmentBytesResult,
  ReticulumIdentityBackupImportDialogResult,
  ReticulumIdentityExportSaveResult,
  ReticulumIdentityImportDialogResult,
  SerialPort,
  SpellcheckReplacePayload,
  UpdateCheckingPayload,
} from '../shared/electron-api.types';
import type {
  ElevationCacheStats,
  ElevationHgtEstimate,
  ElevationHgtEstimateRequest,
  ElevationHgtProgress,
  ElevationProfileRequest,
  ElevationProfileResult,
  ElevationResult,
} from '../shared/elevation/types';
import type {
  EnvironmentReading,
  EnvironmentTelemetrySource,
} from '../shared/environmentTelemetry';
import type { FirmwareBackupSaveResult } from '../shared/firmwareBackup';
import type {
  BoundaryPackInfo,
  BoundaryPackPickResult,
  GeoLocatedPlace,
  GeoLocatePointRequest,
  GeoResolvedPlace,
  GeoResolvePlaceRequest,
  ImportBoundaryPackRequest,
} from '../shared/geoPlace';
import type { HeapSnapshotResult } from '../shared/heapSnapshot';
import type {
  LocalApiIdentityDescriptor,
  LocalApiRendererEvent,
  LocalApiSendBody,
  LocalApiStatus,
} from '../shared/hobbyistGapsContracts';
import type { IncidentSnapshot } from '../shared/incidentTypes';
import type {
  LiveMapNodeSelection,
  LiveMapProtocol,
  LiveMapView,
  LiveMapWindowInit,
  LiveMapWindowState,
} from '../shared/liveMapWindow';
import type { MapOverlayImportResult } from '../shared/mapOverlays/types';
import type { MeshBeaconMessageMeta } from '../shared/meshBeaconMessage';
import type { MeshcoreMqttTokenRefreshEvent } from '../shared/meshcoreMqttConnections';
import type { MeshcoreObserverConfig, MeshcoreObserverState } from '../shared/meshcoreObserver';
import type { MeshtasticWaypointInput } from '../shared/meshtasticMqttWaypoint';
import type { MqttLinkStatsSnapshot } from '../shared/mqttLinkStats';
import type {
  NotificationSoundEvent,
  NotificationSoundImport,
  NotificationSoundRecord,
} from '../shared/notificationSounds';
import type { MapSourceId } from '../shared/offlineMaps/basemapRegistry';
import type {
  AddXyzSourceRequest,
  ImportMbtilesRequest,
  ImportPmtilesRequest,
  SetAllowOfflineDownloadRequest,
} from '../shared/offlineMaps/customMapSources';
import type {
  QuantlinksObjectSummary,
  QuantlinksPairingInfo,
  QuantlinksPairingPollResult,
  QuantlinksRemoteInvitation,
  QuantlinksResourceSnapshot,
  QuantlinksStatus,
} from '../shared/quantlinks-types';
import type { LinkTestRun, RadioHealthSample } from '../shared/radioHealth';
import type {
  ReachCheckResult,
  ReachCheckServerInfo,
  ReachCheckSession,
} from '../shared/reachCheck';
import {
  RENDERER_MEMORY_AUTO_SAMPLE_CHANNEL,
  type RendererMemoryAutoSamplePayload,
} from '../shared/rendererMemoryAutoSample';
import type {
  ReticulumSidecarEvent,
  ReticulumSidecarStartOptions,
  ReticulumSidecarStatus,
  SystemReticulumInstance,
} from '../shared/reticulum-types';
import { throwIfReticulumProxyIpcError } from '../shared/reticulumProxyIpcError';
import type {
  SatellitePanelCommand,
  SatellitePanelCommandAck,
  SatellitePanelCommandAckPayload,
  SatellitePanelCommandEvent,
  SatellitePanelInit,
  SatellitePanelSlot,
  SatellitePanelState,
} from '../shared/satellitePanel';
import type {
  ScheduledBroadcastInput,
  ScheduledBroadcastLastResult,
} from '../shared/scheduledBroadcastTypes';
import type { ServiceAnnouncementFetchResult } from '../shared/serviceAnnouncementFeed';
import type {
  TAKChannelChatMessage,
  TakChatChannel,
  TAKClientInfo,
  TAKContact,
  TAKContactsUpdate,
  TAKDirectMessage,
  TakDirectPeer,
  TakDmProtocol,
  TakDmStatusUpdate,
  TAKEnrollmentRequest,
  TAKInboundChat,
  TakIncidentMarker,
  TAKNodeUpdate,
  TAKRemoteCredentialSummary,
  TAKRemoteSettings,
  TAKRemoteStatus,
  TAKServerStatus,
  TAKSettings,
  TakStyleSettings,
} from '../shared/tak-types';
import type {
  TeamMemberInput,
  TeamMemberLinkInput,
  TeamMemberLinkRosterInput,
} from '../shared/teamRosterTypes';
import type {
  LibreTranslationConfig,
  TranslationProgress,
  TranslationRequest,
} from '../shared/translation-types';
import type { UpdateErrorPayload } from '../shared/updateManifestProtocol';
import type { WadameshWebSettingsRequest } from '../shared/wadameshWebSettings';
import type {
  RadarFrames,
  WeatherGrid,
  WeatherGridRequest,
  WeatherPointForecast,
  WeatherPointRequest,
  WeatherRadarFramesRequest,
  WeatherResult,
} from '../shared/weather/types';

export type { GattBleDevice, GattBleSessionId, SerialPort };

/** Unwrap reticulum proxy soft-failure envelopes so renderer catch paths stay the same. */
async function unwrapReticulumProxy<T = unknown>(result: Promise<unknown>): Promise<T> {
  return throwIfReticulumProxyIpcError(await result) as T;
}

/**
 * Main resolves `'no-socket'` for expected disconnect races so Electron does not log handler
 * [error]. Reject here so transports still see a failed write (never replay bytes).
 */
function resolveTcpWriteResult(channel: string, result: unknown): void {
  if (result === 'no-socket') {
    throw new Error(`${channel}: no active socket`);
  }
  if (result !== undefined) {
    throw new Error(`${channel}: unexpected result`);
  }
}

contextBridge.exposeInMainWorld('electronAPI', {
  beacon: {
    connect: (request: BeaconConnectRequest) =>
      ipcRenderer.invoke('beacon:connect', request) as Promise<BeaconConnectResult>,
    disconnect: () => ipcRenderer.invoke('beacon:disconnect') as Promise<void>,
    onUpdate: (callback: (update: BeaconFeedUpdate) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, update: BeaconFeedUpdate): void => {
        callback(update);
      };
      ipcRenderer.on('beacon:update', handler);
      return () => ipcRenderer.removeListener('beacon:update', handler);
    },
  },
  connectionPreflight: {
    runPreflight: (request: ConnectionPreflightRequest) =>
      ipcRenderer.invoke('connDiag:runPreflight', request) as Promise<ConnectionPreflightResult>,
    onSubnetMismatch: (callback: (event: SubnetMismatchEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, payload: SubnetMismatchEvent): void => {
        callback(payload);
      };
      ipcRenderer.on(SUBNET_MISMATCH_CHANNEL, handler);
      return () => ipcRenderer.off(SUBNET_MISMATCH_CHANNEL, handler);
    },
  },
  reachCheck: {
    bootstrap: (origin: string) =>
      ipcRenderer.invoke('reachCheck:bootstrap', origin) as Promise<
        ReachCheckResult<ReachCheckServerInfo>
      >,
    createSession: (origin: string) =>
      ipcRenderer.invoke('reachCheck:createSession', origin) as Promise<
        ReachCheckResult<ReachCheckSession>
      >,
    getSession: (origin: string, id: string) =>
      ipcRenderer.invoke('reachCheck:getSession', origin, id) as Promise<
        ReachCheckResult<ReachCheckSession>
      >,
  },
  liveMap: {
    available: true,
    open: (protocol: LiveMapProtocol, view: LiveMapView | null) =>
      ipcRenderer.invoke('liveMap:open', protocol, view) as Promise<void>,
    close: (protocol: LiveMapProtocol) =>
      ipcRenderer.invoke('liveMap:close', protocol) as Promise<void>,
    getOpen: () => ipcRenderer.invoke('liveMap:getOpen') as Promise<LiveMapProtocol[]>,
    publish: (protocol: LiveMapProtocol, snapshot: unknown) => {
      ipcRenderer.send('liveMap:publish', protocol, snapshot);
    },
    onState: (callback: (state: LiveMapWindowState) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: LiveMapWindowState): void => {
        callback(state);
      };
      ipcRenderer.on('liveMap:state', handler);
      return () => ipcRenderer.removeListener('liveMap:state', handler);
    },
    onNodeSelected: (callback: (selection: LiveMapNodeSelection) => void) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        selection: LiveMapNodeSelection,
      ): void => {
        callback(selection);
      };
      ipcRenderer.on('liveMap:nodeSelected', handler);
      return () => ipcRenderer.removeListener('liveMap:nodeSelected', handler);
    },
    init: () => ipcRenderer.invoke('liveMap:init') as Promise<LiveMapWindowInit | null>,
    onSnapshot: (callback: (snapshot: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, snapshot: unknown): void => {
        callback(snapshot);
      };
      ipcRenderer.on('liveMap:snapshot', handler);
      return () => ipcRenderer.removeListener('liveMap:snapshot', handler);
    },
    onApplyView: (callback: (view: LiveMapView) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, view: LiveMapView): void => {
        callback(view);
      };
      ipcRenderer.on('liveMap:applyView', handler);
      return () => ipcRenderer.removeListener('liveMap:applyView', handler);
    },
    reportView: (view: LiveMapView) => {
      ipcRenderer.send('liveMap:reportView', view);
    },
    selectNode: (nodeId: number) => {
      ipcRenderer.send('liveMap:selectNode', nodeId);
    },
    setAlwaysOnTop: (value: boolean) =>
      ipcRenderer.invoke('liveMap:setAlwaysOnTop', value) as Promise<boolean>,
    dock: () => ipcRenderer.invoke('liveMap:dock') as Promise<void>,
  },
  satellitePanel: {
    available: true,
    open: (slot: SatellitePanelSlot) =>
      ipcRenderer.invoke('satellitePanel:open', slot) as Promise<void>,
    close: (slot: SatellitePanelSlot) =>
      ipcRenderer.invoke('satellitePanel:close', slot) as Promise<void>,
    getOpen: () => ipcRenderer.invoke('satellitePanel:getOpen') as Promise<SatellitePanelSlot[]>,
    publish: (slot: SatellitePanelSlot, snapshot: unknown) => {
      ipcRenderer.send('satellitePanel:publish', slot, snapshot);
    },
    onState: (callback: (state: SatellitePanelState) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: SatellitePanelState): void => {
        callback(state);
      };
      ipcRenderer.on('satellitePanel:state', handler);
      return () => ipcRenderer.removeListener('satellitePanel:state', handler);
    },
    onCommand: (callback: (event: SatellitePanelCommandEvent) => void) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        commandEvent: SatellitePanelCommandEvent,
      ): void => {
        callback(commandEvent);
      };
      ipcRenderer.on('satellitePanel:command', handler);
      return () => ipcRenderer.removeListener('satellitePanel:command', handler);
    },
    init: () => ipcRenderer.invoke('satellitePanel:init') as Promise<SatellitePanelInit | null>,
    onSnapshot: (callback: (snapshot: unknown) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, snapshot: unknown): void => {
        callback(snapshot);
      };
      ipcRenderer.on('satellitePanel:snapshot', handler);
      return () => ipcRenderer.removeListener('satellitePanel:snapshot', handler);
    },
    command: (command: SatellitePanelCommand) => {
      ipcRenderer.send('satellitePanel:command', command);
    },
    commandWithAck: (command: SatellitePanelCommand) => {
      const requestId = crypto.randomUUID().replace(/-/g, '').slice(0, 32);
      const basePayload =
        command.payload && typeof command.payload === 'object' && !Array.isArray(command.payload)
          ? (command.payload as Record<string, unknown>)
          : {};
      const withId: SatellitePanelCommand = {
        ...command,
        payload: { ...basePayload, requestId },
      };
      return ipcRenderer.invoke(
        'satellitePanel:commandWithAck',
        withId,
      ) as Promise<SatellitePanelCommandAck>;
    },
    ackCommand: (payload: SatellitePanelCommandAckPayload) => {
      ipcRenderer.send('satellitePanel:commandAck', payload);
    },
    setAlwaysOnTop: (value: boolean) =>
      ipcRenderer.invoke('satellitePanel:setAlwaysOnTop', value) as Promise<boolean>,
    dock: () => ipcRenderer.invoke('satellitePanel:dock') as Promise<void>,
  },
  ai: {
    getHistory: (query: AiHistoryQuery) => ipcRenderer.invoke('ai:getHistory', query),
    getStatus: () => ipcRenderer.invoke('ai:getStatus'),
    setEnabled: (enabled: boolean) => ipcRenderer.invoke('ai:setEnabled', enabled),
    probeOsAi: () => ipcRenderer.invoke('ai:probeOsAi'),
    setConfig: (config: AiEndpointConfig) => ipcRenderer.invoke('ai:setConfig', config),
    testConfig: () => ipcRenderer.invoke('ai:testConfig'),
    listEndpointModels: () => ipcRenderer.invoke('ai:listEndpointModels'),
    listLocalModels: () => ipcRenderer.invoke('ai:listLocalModels'),
    installLocalModel: (id: string) => ipcRenderer.invoke('ai:installLocalModel', id),
    cancelLocalModel: (id: string) => ipcRenderer.invoke('ai:cancelLocalModel', id),
    removeLocalModel: (id: string) => ipcRenderer.invoke('ai:removeLocalModel', id),
    selectLocalModel: (id: string | null) => ipcRenderer.invoke('ai:selectLocalModel', id),
    ensureMlxHelper: () => ipcRenderer.invoke('ai:ensureMlxHelper'),
    summarize: (request: AiSummaryRequest) => ipcRenderer.invoke('ai:summarize', request),
    cancel: (requestId: string) => ipcRenderer.invoke('ai:cancel', requestId),
    onSummaryChunk: (cb: (value: AiSummaryChunk) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: AiSummaryChunk) => {
        cb(value);
      };
      ipcRenderer.on('ai:summaryChunk', handler);
      return () => ipcRenderer.removeListener('ai:summaryChunk', handler);
    },
    onSummaryDone: (cb: (value: AiSummaryDone) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: AiSummaryDone) => {
        cb(value);
      };
      ipcRenderer.on('ai:summaryDone', handler);
      return () => ipcRenderer.removeListener('ai:summaryDone', handler);
    },
    onSummaryError: (cb: (value: AiSummaryError) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: AiSummaryError) => {
        cb(value);
      };
      ipcRenderer.on('ai:summaryError', handler);
      return () => ipcRenderer.removeListener('ai:summaryError', handler);
    },
    onModelProgress: (cb: (value: AiModelProgress) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: AiModelProgress) => {
        cb(value);
      };
      ipcRenderer.on('ai:modelProgress', handler);
      return () => ipcRenderer.removeListener('ai:modelProgress', handler);
    },
    onStatusChanged: (cb: (value: AiProviderStatus) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: AiProviderStatus) => {
        cb(value);
      };
      ipcRenderer.on('ai:statusChanged', handler);
      return () => ipcRenderer.removeListener('ai:statusChanged', handler);
    },
  },
  translation: {
    getStatus: () => ipcRenderer.invoke('translation:getStatus'),
    setEnabled: (enabled: boolean) => ipcRenderer.invoke('translation:setEnabled', enabled),
    translate: (request: TranslationRequest) =>
      ipcRenderer.invoke('translation:translate', request),
    detect: (text: string) => ipcRenderer.invoke('translation:detect', text),
    listPacks: () => ipcRenderer.invoke('translation:listPacks'),
    installPack: (id: string) => ipcRenderer.invoke('translation:installPack', id),
    cancelInstall: (id: string) => ipcRenderer.invoke('translation:cancelInstall', id),
    deletePack: (id: string) => ipcRenderer.invoke('translation:deletePack', id),
    removeAll: () => ipcRenderer.invoke('translation:removeAll'),
    setLibreConfig: (config: LibreTranslationConfig) =>
      ipcRenderer.invoke('translation:setLibreConfig', config),
    testLibreConfig: () => ipcRenderer.invoke('translation:testLibreConfig'),
    onPackProgress: (callback: (progress: TranslationProgress) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: TranslationProgress) => {
        callback(progress);
      };
      ipcRenderer.on('translation:packProgress', handler);
      return () => ipcRenderer.removeListener('translation:packProgress', handler);
    },
  },
  // ─── Database operations ────────────────────────────────────────
  db: {
    wasCreatedThisLaunch: () => ipcRenderer.invoke('db:wasCreatedThisLaunch'),
    getIncidents: () => ipcRenderer.invoke('db:getIncidents'),
    saveIncidents: (snapshot: IncidentSnapshot) => ipcRenderer.invoke('db:saveIncidents', snapshot),
    seedIncidents: (legacyJson: string | null) =>
      ipcRenderer.invoke('db:seedIncidents', legacyJson),
    listScheduledBroadcasts: () => ipcRenderer.invoke('db:listScheduledBroadcasts'),
    saveScheduledBroadcast: (input: ScheduledBroadcastInput) =>
      ipcRenderer.invoke('db:saveScheduledBroadcast', input),
    deleteScheduledBroadcast: (slot: number) =>
      ipcRenderer.invoke('db:deleteScheduledBroadcast', slot),
    clearScheduledBroadcasts: () => ipcRenderer.invoke('db:clearScheduledBroadcasts'),
    claimScheduledBroadcastDue: (
      slot: number,
      expectedNextDueAt: number,
      nextDueAt: number,
      claimedAt: number,
    ) =>
      ipcRenderer.invoke(
        'db:claimScheduledBroadcastDue',
        slot,
        expectedNextDueAt,
        nextDueAt,
        claimedAt,
      ),
    setScheduledBroadcastResult: (
      slot: number,
      lastAttemptAt: number,
      lastResult: ScheduledBroadcastLastResult,
    ) => ipcRenderer.invoke('db:setScheduledBroadcastResult', slot, lastAttemptAt, lastResult),
    listTeamMembers: () => ipcRenderer.invoke('db:listTeamMembers'),
    allocateTeamUnitId: () => ipcRenderer.invoke('db:allocateTeamUnitId'),
    upsertTeamMember: (input: TeamMemberInput) => ipcRenderer.invoke('db:upsertTeamMember', input),
    deleteTeamMember: (unitId: number) => ipcRenderer.invoke('db:deleteTeamMember', unitId),
    setTeamMemberLink: (input: TeamMemberLinkInput) =>
      ipcRenderer.invoke('db:setTeamMemberLink', input),
    setTeamMemberLinkRoster: (input: TeamMemberLinkRosterInput) =>
      ipcRenderer.invoke('db:setTeamMemberLinkRoster', input),
    removeTeamMemberLink: (unitId: number, protocol: MeshProtocol, durableKey: string) =>
      ipcRenderer.invoke('db:removeTeamMemberLink', unitId, protocol, durableKey),
    clearTeamMembers: () => ipcRenderer.invoke('db:clearTeamMembers'),
    saveMessage: (message: {
      identity_id?: string;
      sender_id: number;
      sender_name: string;
      payload: string;
      channel: number;
      timestamp: number;
      to?: number;
      meshBeacon?: MeshBeaconMessageMeta;
      localOutbound?: boolean;
    }) => ipcRenderer.invoke('db:saveMessage', message),

    getMessages: (identityId: string, channel?: number, limit?: number) =>
      ipcRenderer.invoke('db:getMessages', identityId, channel, limit),
    getMeshtasticIdentityHydration: (
      identityId: string,
      messageLimit?: number,
      nodeLimit?: number,
    ) =>
      ipcRenderer.invoke('db:getMeshtasticIdentityHydration', identityId, messageLimit, nodeLimit),
    claimLegacyMtMcIdentity: (protocol: 'meshtastic' | 'meshcore', identityId: string) =>
      ipcRenderer.invoke('db:claimLegacyMtMcIdentity', protocol, identityId),
    listMeshtasticDmPeers: (ownNodeId: number, limit?: number, identityId?: string) =>
      ipcRenderer.invoke('db:listMeshtasticDmPeers', ownNodeId, limit, identityId),

    saveNode: (node: MeshNode) => ipcRenderer.invoke('db:saveNode', node),
    saveNodes: (nodes: MeshNode[]) => ipcRenderer.invoke('db:saveNodes', nodes),

    saveNodePath: (nodeId: number, lastHeard: number, buffer: Buffer) =>
      ipcRenderer.invoke('db:saveNodePath', nodeId, lastHeard, buffer),

    getNodes: (limit?: number) => ipcRenderer.invoke('db:getNodes', limit),
    countNodes: () => ipcRenderer.invoke('db:countNodes'),
    countNodeListRows: (protocol: 'meshtastic' | 'meshcore', identityId?: string) =>
      ipcRenderer.invoke('db:countNodeListRows', protocol, identityId),
    getNodeById: (nodeId: number) => ipcRenderer.invoke('db:getNodeById', nodeId),
    getNodesByIds: (nodeIds: number[]) => ipcRenderer.invoke('db:getNodesByIds', nodeIds),

    clearMessages: (identityId: string) => ipcRenderer.invoke('db:clearMessages', identityId),
    clearNodes: () => ipcRenderer.invoke('db:clearNodes'),
    deleteNode: (nodeId: number) => ipcRenderer.invoke('db:deleteNode', nodeId),
    migrateMeshtasticNodeNum: (
      oldNodeId: number,
      newNodeId: number,
      publicKeyHex: string,
      identityId: string,
    ) =>
      ipcRenderer.invoke(
        'db:migrateMeshtasticNodeNum',
        oldNodeId,
        newNodeId,
        publicKeyHex,
        identityId,
      ),
    updateMessageStatus: (
      identityId: string,
      packetId: number,
      status: string,
      error?: string,
      mqttStatus?: string,
    ) =>
      ipcRenderer.invoke('db:updateMessageStatus', identityId, packetId, status, error, mqttStatus),
    updateMessagePacketId: (
      identityId: string,
      oldPacketId: number,
      newPacketId: number,
      senderId?: number,
    ) =>
      ipcRenderer.invoke(
        'db:updateMessagePacketId',
        identityId,
        oldPacketId,
        newPacketId,
        senderId,
      ),
    exportDb: () => ipcRenderer.invoke('db:export'),
    importDb: () => ipcRenderer.invoke('db:import'),
    deleteNodesByAge: (days: number) => ipcRenderer.invoke('db:deleteNodesByAge', days),
    deleteNodesNeverHeard: () => ipcRenderer.invoke('db:deleteNodesNeverHeard'),
    pruneNodesByCount: (maxCount: number) => ipcRenderer.invoke('db:pruneNodesByCount', maxCount),
    pruneMessagesByCount: (maxCount: number) =>
      ipcRenderer.invoke('db:pruneMessagesByCount', maxCount),
    pruneMeshcoreMessagesByCount: (maxCount: number) =>
      ipcRenderer.invoke('db:pruneMeshcoreMessagesByCount', maxCount),
    pruneMeshcomMessagesByCount: (maxCount: number) =>
      ipcRenderer.invoke('db:pruneMeshcomMessagesByCount', maxCount),
    pruneMeshcomContactsByCount: (maxCount: number) =>
      ipcRenderer.invoke('db:pruneMeshcomContactsByCount', maxCount),
    pruneReticulumMessagesByCount: (maxCount: number) =>
      ipcRenderer.invoke('db:pruneReticulumMessagesByCount', maxCount),
    listRrcMessages: (hubHash: string, room: string, limit?: number) =>
      ipcRenderer.invoke('db:listRrcMessages', hubHash, room, limit),
    insertRrcMessage: (message: {
      message_id: string;
      hub_hash: string;
      room: string;
      sender_hash?: string | null;
      nickname?: string | null;
      kind: string;
      body: string;
      timestamp: number;
      react_to?: string | null;
      react_op?: number | null;
    }) => ipcRenderer.invoke('db:insertRrcMessage', message),
    listRrcNicks: (hubHash: string, limit?: number) =>
      ipcRenderer.invoke('db:listRrcNicks', hubHash, limit),
    upsertRrcNick: (nick: {
      hub_hash: string;
      identity_hash: string;
      nickname: string;
      last_seen: number;
    }) => ipcRenderer.invoke('db:upsertRrcNick', nick),
    deleteRrcMessagesByRoom: (hubHash: string, room: string) =>
      ipcRenderer.invoke('db:deleteRrcMessagesByRoom', hubHash, room),
    pruneRrcMessagesByCount: (maxCount: number) =>
      ipcRenderer.invoke('db:pruneRrcMessagesByCount', maxCount),
    pruneRrcMessagesByAge: (maxAgeDays: number) =>
      ipcRenderer.invoke('db:pruneRrcMessagesByAge', maxAgeDays),
    pruneReticulumDestinationsByCount: (maxCount: number) =>
      ipcRenderer.invoke('db:pruneReticulumDestinationsByCount', maxCount),
    deleteReticulumDestinationsByAge: (days: number) =>
      ipcRenderer.invoke('db:deleteReticulumDestinationsByAge', days),
    pruneReticulumIdentityActivityByAge: (days: number) =>
      ipcRenderer.invoke('db:pruneReticulumIdentityActivityByAge', days),
    deleteNodesBatch: (nodeIds: number[]) => ipcRenderer.invoke('db:deleteNodesBatch', nodeIds),
    clearMessagesByChannel: (
      channel: number,
      radioNodeId: number | undefined,
      channelKey: string | undefined,
      identityId: string,
    ) =>
      ipcRenderer.invoke('db:clearMessagesByChannel', channel, radioNodeId, channelKey, identityId),
    clearMeshtasticDmMessages: (identityId: string, peerNodeId: number, ownNodeIds?: number[]) =>
      ipcRenderer.invoke('db:clearMeshtasticDmMessages', identityId, peerNodeId, ownNodeIds),
    backfillChannelKeys: (
      protocol: 'meshtastic' | 'meshcore',
      radioNodeId: number,
      entries: { index: number; key: string }[],
    ) => ipcRenderer.invoke('db:backfillChannelKeys', protocol, radioNodeId, entries),
    getMessageChannels: () => ipcRenderer.invoke('db:getMessageChannels'),
    setNodeFavorited: (nodeId: number, favorited: boolean) =>
      ipcRenderer.invoke('db:setNodeFavorited', nodeId, favorited),
    getNodeNote: (nodeId: number) => ipcRenderer.invoke('db:getNodeNote', nodeId),
    setNodeNote: (nodeId: number, note: string) =>
      ipcRenderer.invoke('db:setNodeNote', nodeId, note),
    recordRendererMemorySample: (sample: {
      capturedAt: number;
      bytes: number;
      source: 'user-agent' | 'renderer-process';
      sessionId?: string;
      jsHeapBytes?: number;
      totalJsHeapBytes?: number;
      domNodes?: number;
      gauges?: Record<string, number>;
    }) => ipcRenderer.invoke('db:recordRendererMemorySample', sample),
    annotateRendererMemorySample: (sample: {
      capturedAt: number;
      jsHeapBytes?: number;
      totalJsHeapBytes?: number;
      domNodes?: number;
      gauges?: Record<string, number>;
    }) => ipcRenderer.invoke('db:annotateRendererMemorySample', sample),
    getRendererMemorySampleSummary: () => ipcRenderer.invoke('db:getRendererMemorySampleSummary'),
    onRendererMemoryAutoSample: (callback: (sample: RendererMemoryAutoSamplePayload) => void) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        sample: RendererMemoryAutoSamplePayload,
      ): void => {
        callback(sample);
      };
      ipcRenderer.on(RENDERER_MEMORY_AUTO_SAMPLE_CHANNEL, handler);
      return () => ipcRenderer.removeListener(RENDERER_MEMORY_AUTO_SAMPLE_CHANNEL, handler);
    },
    deleteNodesBySource: (source: string) => ipcRenderer.invoke('db:deleteNodesBySource', source),
    migrateRfStubNodes: () => ipcRenderer.invoke('db:migrateRfStubNodes'),
    deleteNodesWithoutLongname: () => ipcRenderer.invoke('db:deleteNodesWithoutLongname'),
    prunePositionHistory: (days: number, exemptNodeIds?: string[]) =>
      ipcRenderer.invoke('db:prunePositionHistory', days, exemptNodeIds),
    prunePositionHistoryPerNode: (maxPerNode: number, exemptNodeIds?: string[]) =>
      ipcRenderer.invoke('db:prunePositionHistoryPerNode', maxPerNode, exemptNodeIds),
    clearNodePositions: () => ipcRenderer.invoke('db:clearNodePositions'),
    updateMessageReceivedVia: (
      identityId: string,
      packetId: number,
      rxHops?: number | null,
      senderId?: number,
    ) => ipcRenderer.invoke('db:updateMessageReceivedVia', identityId, packetId, rxHops, senderId),

    getMeshcoreMessages: (identityId: string, channelIdx?: number, limit?: number) =>
      ipcRenderer.invoke('db:getMeshcoreMessages', identityId, channelIdx, limit),
    getMeshcoreMessagesForHydration: (
      identityId: string,
      limits?: {
        globalLimit?: number;
        perChannelLimit?: number;
        roomLimit?: number;
      },
    ) => ipcRenderer.invoke('db:getMeshcoreMessagesForHydration', identityId, limits),
    getMeshcoreIdentityHydration: (
      identityId: string,
      limits?: {
        globalLimit?: number;
        perChannelLimit?: number;
        roomLimit?: number;
      },
    ) => ipcRenderer.invoke('db:getMeshcoreIdentityHydration', identityId, limits),
    listMeshcoreDmPeers: (ownNodeId: number, limit?: number, identityId?: string) =>
      ipcRenderer.invoke('db:listMeshcoreDmPeers', ownNodeId, limit, identityId),
    searchMessages: (identityId: string, query: string, limit?: number, offset?: number) =>
      ipcRenderer.invoke('db:searchMessages', identityId, query, limit, offset),
    searchMeshcoreMessages: (identityId: string, query: string, limit?: number, offset?: number) =>
      ipcRenderer.invoke('db:searchMeshcoreMessages', identityId, query, limit, offset),
    getMeshcoreContacts: (identityId: string) =>
      ipcRenderer.invoke('db:getMeshcoreContacts', identityId),
    getMeshcomMessages: (identityId?: string, channelIdx?: number, limit?: number) =>
      ipcRenderer.invoke('db:getMeshcomMessages', identityId, channelIdx, limit),
    searchMeshcomMessages: (identityId: string, query: string, limit?: number, offset?: number) =>
      ipcRenderer.invoke('db:searchMeshcomMessages', identityId, query, limit, offset),
    getMeshcomMessageChannels: (identityId: string) =>
      ipcRenderer.invoke('db:getMeshcomMessageChannels', identityId),
    clearMeshcomMessages: (identityId: string) =>
      ipcRenderer.invoke('db:clearMeshcomMessages', identityId),
    clearMeshcomMessagesByChannel: (channelIdx: number, identityId: string) =>
      ipcRenderer.invoke('db:clearMeshcomMessagesByChannel', channelIdx, identityId),
    clearMeshcomDmMessages: (identityId: string, peerCallsigns: string[]) =>
      ipcRenderer.invoke('db:clearMeshcomDmMessages', identityId, peerCallsigns),
    saveMeshcomMessage: (message: {
      identity_id?: string | null;
      msg_id?: string | null;
      from_call?: string | null;
      to_call_or_group?: string | null;
      text: string;
      channel_idx?: number | null;
      path?: string | null;
      rssi?: number | null;
      snr?: number | null;
      hw_id?: number | null;
      received_via?: string | null;
      timestamp: number;
      status?: string | null;
      received_at?: number | null;
    }) => ipcRenderer.invoke('db:saveMeshcomMessage', message),
    updateMeshcomMessageStatus: (args: { identity_id: string; msg_id: string; status: string }) =>
      ipcRenderer.invoke('db:updateMeshcomMessageStatus', args),
    getMeshcomContacts: (identityId?: string) =>
      ipcRenderer.invoke('db:getMeshcomContacts', identityId),
    getMeshcomDbDegraded: () => ipcRenderer.invoke('meshcom:db-degraded'),
    saveMeshcomContact: (contact: {
      callsign: string;
      identity_id?: string | null;
      node_id: number;
      lat?: number | null;
      lon?: number | null;
      batt?: number | null;
      hw_id?: number | null;
      last_heard?: number | null;
      favorited?: number | boolean | null;
    }) => ipcRenderer.invoke('db:saveMeshcomContact', contact),
    deleteMeshcomContact: (identityId: string, callsign: string) =>
      ipcRenderer.invoke('db:deleteMeshcomContact', identityId, callsign),
    clearMeshcomContacts: (identityId: string) =>
      ipcRenderer.invoke('db:clearMeshcomContacts', identityId),
    rebindMeshcomIdentity: (fromId: string, toId: string) =>
      ipcRenderer.invoke('db:rebindMeshcomIdentity', fromId, toId),
    updateMeshcoreMessageSender: (messageId: number, senderId: number, senderName: string) =>
      ipcRenderer.invoke('db:updateMeshcoreMessageSender', messageId, senderId, senderName),
    saveMeshcoreMessage: (message: {
      sender_id?: number | null;
      sender_name?: string | null;
      payload: string;
      meshcore_wire_text?: string | null;
      channel_idx?: number;
      timestamp: number;
      status?: string;
      packet_id?: number | null;
      emoji?: number | null;
      reply_id?: number | null;
      to_node?: number | null;
      received_via?: string | null;
      rx_packet_fingerprint?: string | null;
      reply_preview_text?: string | null;
      reply_preview_sender?: string | null;
      rx_hops?: number | null;
      room_server_id?: number | null;
    }) => ipcRenderer.invoke('db:saveMeshcoreMessage', message),
    saveMeshcoreMessages: (messages: Parameters<ElectronAPI['db']['saveMeshcoreMessages']>[0]) =>
      ipcRenderer.invoke('db:saveMeshcoreMessages', messages),
    saveMeshcoreMessagesSync: (
      messages: Parameters<ElectronAPI['db']['saveMeshcoreMessagesSync']>[0],
    ) =>
      ipcRenderer.sendSync('db:saveMeshcoreMessagesSync', messages) as {
        ok: boolean;
        changes: number;
      },
    deleteUnresolvedMeshcoreRoomMessage: (
      identityId: string,
      key: { roomServerId: number; timestamp: number; payload: string },
    ) => ipcRenderer.invoke('db:deleteUnresolvedMeshcoreRoomMessage', identityId, key),
    getReticulumMessages: (identityId: string, limit?: number) =>
      ipcRenderer.invoke('db:getReticulumMessages', identityId, limit),
    searchReticulumMessages: (identityId: string, query: string, limit?: number, offset?: number) =>
      ipcRenderer.invoke('db:searchReticulumMessages', identityId, query, limit, offset),
    deleteReticulumMessage: (identityId: string, messageHash: string) =>
      ipcRenderer.invoke('db:deleteReticulumMessage', identityId, messageHash),
    clearReticulumMessages: (identityId: string) =>
      ipcRenderer.invoke('db:clearReticulumMessages', identityId),
    clearReticulumDmMessages: (identityId: string, peerHashes: string[]) =>
      ipcRenderer.invoke('db:clearReticulumDmMessages', identityId, peerHashes),
    clearReticulumContactDestinations: () =>
      ipcRenderer.invoke('db:clearReticulumContactDestinations'),
    saveReticulumMessage: (message: {
      identity_id: string;
      sender_id: string;
      sender_name?: string | null;
      payload: string;
      timestamp: number;
      to_hash?: string | null;
      reply_to_hash?: string | null;
      message_hash?: string | null;
      replaces_message_hash?: string | null;
      received_via?: string | null;
      delivery_status?: string | null;
      delivery_method?: string | null;
      delivery_attempts?: number | null;
      next_delivery_attempt_at?: number | null;
      attachment_path?: string | null;
      audio_mode?: number | null;
      audio_duration_sec?: number | null;
    }) => ipcRenderer.invoke('db:saveReticulumMessage', message),
    markStaleReticulumOutbound: (identityId: string, staleAfterMs?: number) =>
      ipcRenderer.invoke('db:markStaleReticulumOutbound', identityId, staleAfterMs),
    vacuumReticulumTables: () => ipcRenderer.invoke('db:vacuumReticulumTables'),
    runMaintenance: () => ipcRenderer.invoke('db:runMaintenance'),
    getReticulumDestinations: () => ipcRenderer.invoke('db:getReticulumDestinations'),
    deleteReticulumDestination: (destinationHash: string) =>
      ipcRenderer.invoke('db:deleteReticulumDestination', destinationHash),
    upsertReticulumDestination: (row: {
      destination_hash: string;
      display_name?: string | null;
      last_heard?: number | null;
      favorited?: boolean | number | null;
      icon_name?: string | null;
      icon_color?: string | null;
    }) => ipcRenderer.invoke('db:upsertReticulumDestination', row),
    setReticulumDestinationVerified: (opts: {
      destination_hash: string;
      verified: boolean;
      identity_hash?: string;
    }) =>
      ipcRenderer.invoke('db:setReticulumDestinationVerified', opts) as Promise<{
        changes: number;
      }>,
    getBlockedContacts: (protocol: string, identityId: string) =>
      ipcRenderer.invoke('db:getBlockedContacts', protocol, identityId),
    blockContact: (protocol: string, identityId: string, blockedHash: string) =>
      ipcRenderer.invoke('db:blockContact', protocol, identityId, blockedHash),
    unblockContact: (protocol: string, identityId: string, blockedHash: string) =>
      ipcRenderer.invoke('db:unblockContact', protocol, identityId, blockedHash),
    exportBlockedContacts: (protocol: string, identityId: string) =>
      ipcRenderer.invoke('db:exportBlockedContacts', protocol, identityId),
    importBlockedContacts: (protocol: string, identityId: string, hashes: string[]) =>
      ipcRenderer.invoke('db:importBlockedContacts', protocol, identityId, hashes),
    getReticulumIdentityActivity: (destinationHash: string) =>
      ipcRenderer.invoke('db:getReticulumIdentityActivity', destinationHash),
    getReticulumIdentityActivityByIdentity: (identityHash: string) =>
      ipcRenderer.invoke('db:getReticulumIdentityActivityByIdentity', identityHash),
    upsertReticulumIdentityActivity: (row: {
      destination_hash: string;
      aspect: string;
      identity_hash?: string | null;
      last_seen: number;
      hops?: number | null;
    }) => ipcRenderer.invoke('db:upsertReticulumIdentityActivity', row),
    upsertReticulumIdentityActivityBatch: (
      rows: {
        destination_hash: string;
        aspect: string;
        identity_hash?: string | null;
        last_seen: number;
        hops?: number | null;
      }[],
    ) => ipcRenderer.invoke('db:upsertReticulumIdentityActivityBatch', rows),
    listReticulumRemoteAddresses: () => ipcRenderer.invoke('db:listReticulumRemoteAddresses'),
    upsertReticulumRemoteAddress: (row: {
      id?: string;
      label: string;
      service: 'rnsh' | 'rncp';
      destination_hash: string;
      identity_hash?: string | null;
      lxmf_peer_hash?: string | null;
      last_used_at?: number | null;
    }) => ipcRenderer.invoke('db:upsertReticulumRemoteAddress', row),
    deleteReticulumRemoteAddress: (id: string) =>
      ipcRenderer.invoke('db:deleteReticulumRemoteAddress', id),
    listReticulumInboundPolicy: () => ipcRenderer.invoke('db:listReticulumInboundPolicy'),
    upsertReticulumInboundPolicy: (row: {
      identity_hash: string;
      decision: 'allow' | 'block';
      label?: string | null;
      auto_save_dir?: string | null;
    }) => ipcRenderer.invoke('db:upsertReticulumInboundPolicy', row),
    deleteReticulumInboundPolicy: (identityHash: string) =>
      ipcRenderer.invoke('db:deleteReticulumInboundPolicy', identityHash),
    saveMeshcoreContact: (contact: {
      identity_id: string;
      node_id: number;
      public_key: string;
      /** Card import: reject a different persisted key for the same folded node id. */
      create_only?: boolean;
      adv_name?: string | null;
      contact_type?: number;
      last_advert?: number | null;
      adv_lat?: number | null;
      adv_lon?: number | null;
      last_snr?: number | null;
      last_rssi?: number | null;
      nickname?: string | null;
      contact_flags?: number | null;
      hops_away?: number | null;
      on_radio?: number | null;
      last_synced_from_radio?: string | null;
    }) => ipcRenderer.invoke('db:saveMeshcoreContact', contact),
    saveMeshcoreContactsBatch: (
      contacts: {
        node_id: number;
        public_key: string;
        adv_name?: string | null;
        contact_type?: number;
        last_advert?: number | null;
        adv_lat?: number | null;
        adv_lon?: number | null;
        last_snr?: number | null;
        last_rssi?: number | null;
        nickname?: string | null;
        contact_flags?: number | null;
        hops_away?: number | null;
        on_radio?: number | null;
        last_synced_from_radio?: string | null;
      }[],
      radioSnapshotBefore: string | undefined,
      identityId: string,
    ) =>
      ipcRenderer.invoke('db:saveMeshcoreContactsBatch', contacts, radioSnapshotBefore, identityId),
    updateMeshcoreContactRfTransport: (
      identityId: string,
      nodeId: number,
      transportScope: number | null,
      transportReturn: number | null,
    ) =>
      ipcRenderer.invoke(
        'db:updateMeshcoreContactRfTransport',
        identityId,
        nodeId,
        transportScope,
        transportReturn,
      ),
    updateMeshcoreContactAdvert: (
      identityId: string,
      nodeId: number,
      lastAdvert: number | null,
      advLat: number | null,
      advLon: number | null,
      advName?: string | null,
    ) =>
      ipcRenderer.invoke(
        'db:updateMeshcoreContactAdvert',
        identityId,
        nodeId,
        lastAdvert,
        advLat,
        advLon,
        advName,
      ),
    forgetMeshcoreContactAdvert: (
      identityId: string,
      nodeId: number,
      opts?: { clearPosition?: boolean },
    ) => ipcRenderer.invoke('db:forgetMeshcoreContactAdvert', identityId, nodeId, opts),
    updateMeshcoreContactType: (identityId: string, nodeId: number, contactType: number) =>
      ipcRenderer.invoke('db:updateMeshcoreContactType', identityId, nodeId, contactType),
    updateMeshcoreContactLastRf: (
      identityId: string,
      nodeId: number,
      lastSnr: number,
      lastRssi: number,
      hops?: number | null,
      timestamp?: number | null,
    ) =>
      ipcRenderer.invoke(
        'db:updateMeshcoreContactLastRf',
        identityId,
        nodeId,
        lastSnr,
        lastRssi,
        hops,
        timestamp,
      ),
    updateMeshcoreMessageStatus: (identityId: string, packetId: number, status: string) =>
      ipcRenderer.invoke('db:updateMeshcoreMessageStatus', identityId, packetId, status),
    deleteFailedOutboundMessage: (
      protocol: 'meshtastic' | 'meshcore',
      identityId: string,
      packetId: number,
    ) => ipcRenderer.invoke('db:deleteFailedOutboundMessage', protocol, identityId, packetId),
    updateMeshcoreMessageStatusByKey: (
      identityId: string,
      senderId: number,
      timestamp: number,
      channelIdx: number,
      payload: string,
      status: string,
    ) =>
      ipcRenderer.invoke(
        'db:updateMeshcoreMessageStatusByKey',
        identityId,
        senderId,
        timestamp,
        channelIdx,
        payload,
        status,
      ),
    deleteMeshcoreContact: (identityId: string, nodeId: number) =>
      ipcRenderer.invoke('db:deleteMeshcoreContact', identityId, nodeId),
    clearMeshcoreMessages: (identityId: string) =>
      ipcRenderer.invoke('db:clearMeshcoreMessages', identityId),
    getMeshcoreMessageChannels: () => ipcRenderer.invoke('db:getMeshcoreMessageChannels'),
    clearMeshcoreMessagesByChannel: (
      channelIdx: number,
      radioNodeId: number,
      channelKey: string | undefined,
      identityId: string,
    ) =>
      ipcRenderer.invoke(
        'db:clearMeshcoreMessagesByChannel',
        channelIdx,
        radioNodeId,
        channelKey,
        identityId,
      ),
    clearMeshcoreDmMessages: (identityId: string, peerNodeId: number, ownNodeIds?: number[]) =>
      ipcRenderer.invoke('db:clearMeshcoreDmMessages', identityId, peerNodeId, ownNodeIds),
    clearMeshcoreContacts: (identityId: string) =>
      ipcRenderer.invoke('db:clearMeshcoreContacts', identityId),
    clearAllProfilesChatHistory: (protocol: MeshProtocol) =>
      ipcRenderer.invoke('db:clearAllProfilesChatHistory', protocol),
    deleteMeshcoreContactsNeverAdvertised: () =>
      ipcRenderer.invoke('db:deleteMeshcoreContactsNeverAdvertised'),
    deleteMeshcoreContactsByAge: (days: number) =>
      ipcRenderer.invoke('db:deleteMeshcoreContactsByAge', days),
    pruneMeshcoreContactsByCount: (maxCount: number) =>
      ipcRenderer.invoke('db:pruneMeshcoreContactsByCount', maxCount),
    clearMeshcoreRepeaters: (identityId: string) =>
      ipcRenderer.invoke('db:clearMeshcoreRepeaters', identityId),
    clearMeshcoreRooms: (identityId: string) =>
      ipcRenderer.invoke('db:clearMeshcoreRooms', identityId),
    markAllMeshcoreContactsOffRadio: (identityId: string) =>
      ipcRenderer.invoke('db:markAllMeshcoreContactsOffRadio', identityId),
    getMeshcoreContactCount: (identityId: string) =>
      ipcRenderer.invoke('db:getMeshcoreContactCount', identityId),
    deleteMeshcoreContactsWithoutPubkey: (identityId: string) =>
      ipcRenderer.invoke('db:deleteMeshcoreContactsWithoutPubkey', identityId),
    offloadAllMeshcoreContacts: (identityId: string) =>
      ipcRenderer.invoke('db:offloadAllMeshcoreContacts', identityId),
    markMeshcoreContactOffRadio: (identityId: string, publicKeyHex: string) =>
      ipcRenderer.invoke('db:markMeshcoreContactOffRadio', identityId, publicKeyHex),
    getMeshcoreContactById: (identityId: string | null, nodeId: number) =>
      ipcRenderer.invoke('db:getMeshcoreContactById', identityId, nodeId),
    updateMeshcoreContactNickname: (identityId: string, nodeId: number, nickname: string | null) =>
      ipcRenderer.invoke('db:updateMeshcoreContactNickname', identityId, nodeId, nickname),
    updateMeshcoreContactFavorited: (
      identityId: string,
      nodeId: number,
      favorited: boolean,
      publicKeyHex?: string | null,
    ) =>
      ipcRenderer.invoke(
        'db:updateMeshcoreContactFavorited',
        identityId,
        nodeId,
        favorited,
        publicKeyHex,
      ),
    savePositionHistory: (
      nodeId: number,
      lat: number,
      lon: number,
      recordedAt: number,
      source: string,
    ) => ipcRenderer.invoke('db:savePositionHistory', nodeId, lat, lon, recordedAt, source),
    getPositionHistory: (sinceMs: number) => ipcRenderer.invoke('db:getPositionHistory', sinceMs),
    clearPositionHistory: () => ipcRenderer.invoke('db:clearPositionHistory'),
    saveEnvironmentTelemetry: (
      protocol: MeshProtocol,
      identityId: string,
      nodeId: number,
      recordedAt: number,
      reading: EnvironmentReading,
      source: EnvironmentTelemetrySource,
    ) =>
      ipcRenderer.invoke(
        'db:saveEnvironmentTelemetry',
        protocol,
        identityId,
        nodeId,
        recordedAt,
        reading,
        source,
      ),
    getEnvironmentTelemetry: (sinceMs: number) =>
      ipcRenderer.invoke('db:getEnvironmentTelemetry', sinceMs),
    claimLegacyEnvironmentTelemetryIdentity: (protocol: MeshProtocol, identityId: string) =>
      ipcRenderer.invoke('db:claimLegacyEnvironmentTelemetryIdentity', protocol, identityId),
    clearEnvironmentTelemetry: () => ipcRenderer.invoke('db:clearEnvironmentTelemetry'),
    pruneEnvironmentTelemetry: () => ipcRenderer.invoke('db:pruneEnvironmentTelemetry'),
    saveRadioHealthSample: (sample: RadioHealthSample) =>
      ipcRenderer.invoke('db:saveRadioHealthSample', sample),
    getRadioHealthSamples: (
      protocol: MeshProtocol,
      identityId: string,
      radioId: number,
      sinceMs: number,
    ) => ipcRenderer.invoke('db:getRadioHealthSamples', protocol, identityId, radioId, sinceMs),
    clearRadioHealth: () => ipcRenderer.invoke('db:clearRadioHealth'),
    pruneRadioHealth: () => ipcRenderer.invoke('db:pruneRadioHealth'),
    saveLinkTestRun: (run: Omit<LinkTestRun, 'id'>) =>
      ipcRenderer.invoke('db:saveLinkTestRun', run),
    saveLinkTestRunSync: (run: Omit<LinkTestRun, 'id'>) =>
      ipcRenderer.sendSync('db:saveLinkTestRunSync', run) as { id: number | null },
    getLinkTestRuns: (protocol: MeshProtocol, identityId: string, targetId: number | null) =>
      ipcRenderer.invoke('db:getLinkTestRuns', protocol, identityId, targetId),
    clearLinkTestRuns: () => ipcRenderer.invoke('db:clearLinkTestRuns'),
    probeWadameshConsole: (url: string) => ipcRenderer.invoke('wadamesh:probeConsole', url), // ipc-contract-ok wadamesh-console.ts
    openWadameshConsole: (url: string, tab: string) =>
      ipcRenderer.invoke('wadamesh:openConsole', url, tab), // ipc-contract-ok wadamesh-console.ts
    wadameshWebSettingsConnect: (url: string, clientId: string) =>
      ipcRenderer.invoke('wadamesh:webSettingsConnect', url, clientId),
    wadameshWebSettingsCode: (url: string, clientId: string, code: string) =>
      ipcRenderer.invoke('wadamesh:webSettingsCode', url, clientId, code),
    wadameshWebSettingsRequest: (
      url: string,
      clientId: string,
      request: WadameshWebSettingsRequest,
    ) => ipcRenderer.invoke('wadamesh:webSettingsRequest', url, clientId, request),
    saveMeshcoreHopHistory: (
      nodeId: number,
      timestamp: number,
      hops: number | null,
      snr: number | null,
      rssi: number | null,
    ) => ipcRenderer.invoke('db:saveMeshcoreHopHistory', nodeId, timestamp, hops, snr, rssi),
    getMeshcoreHopHistory: (nodeId: number) =>
      ipcRenderer.invoke('db:getMeshcoreHopHistory', nodeId),
    getAllMeshcoreHopHistory: () => ipcRenderer.invoke('db:getAllMeshcoreHopHistory'),
    saveMeshcoreTraceHistory: (
      nodeId: number,
      timestamp: number,
      pathLen: number | null,
      pathSnrs: number[],
      lastSnr: number | null,
      tag: number,
    ) =>
      ipcRenderer.invoke(
        'db:saveMeshcoreTraceHistory',
        nodeId,
        timestamp,
        pathLen,
        pathSnrs,
        lastSnr,
        tag,
      ),
    getMeshcoreTraceHistory: (nodeId: number) =>
      ipcRenderer.invoke('db:getMeshcoreTraceHistory', nodeId),
    pruneMeshcorePathHistory: (nodeId: number) =>
      ipcRenderer.invoke('db:pruneMeshcorePathHistory', nodeId),
    upsertMeshcorePathHistory: (
      nodeId: number,
      pathHash: string,
      hopCount: number,
      pathBytes: number[],
      wasFloodDiscovery: boolean,
      routeWeight: number,
    ) =>
      ipcRenderer.invoke(
        'db:upsertMeshcorePathHistory',
        nodeId,
        pathHash,
        hopCount,
        pathBytes,
        wasFloodDiscovery,
        routeWeight,
      ),
    recordMeshcorePathOutcome: (
      nodeId: number,
      pathHash: string,
      success: boolean,
      tripTimeMs?: number,
    ) => ipcRenderer.invoke('db:recordMeshcorePathOutcome', nodeId, pathHash, success, tripTimeMs),
    getMeshcorePathHistory: (nodeId: number) =>
      ipcRenderer.invoke('db:getMeshcorePathHistory', nodeId),
    getAllMeshcorePathHistory: () => ipcRenderer.invoke('db:getAllMeshcorePathHistory'),
    deleteMeshcorePathHistoryForNode: (nodeId: number) =>
      ipcRenderer.invoke('db:deleteMeshcorePathHistoryForNode', nodeId),
    deleteAllMeshcorePathHistory: () => ipcRenderer.invoke('db:deleteAllMeshcorePathHistory'),
    getContactGroups: (selfNodeId: number) => ipcRenderer.invoke('db:getContactGroups', selfNodeId),
    createContactGroup: (selfNodeId: number, name: string) =>
      ipcRenderer.invoke('db:createContactGroup', selfNodeId, name),
    updateContactGroup: (groupId: number, name: string) =>
      ipcRenderer.invoke('db:updateContactGroup', groupId, name),
    deleteContactGroup: (groupId: number) => ipcRenderer.invoke('db:deleteContactGroup', groupId),
    addContactToGroup: (groupId: number, contactNodeId: number) =>
      ipcRenderer.invoke('db:addContactToGroup', groupId, contactNodeId),
    removeContactFromGroup: (groupId: number, contactNodeId: number) =>
      ipcRenderer.invoke('db:removeContactFromGroup', groupId, contactNodeId),
    getContactGroupMembers: (groupId: number) =>
      ipcRenderer.invoke('db:getContactGroupMembers', groupId),
  },

  // ─── MQTT ──────────────────────────────────────────────────────
  mqtt: {
    connect: (
      settings: MQTTSettings & {
        connectionId?: string;
        role?: 'chat' | 'feed';
        publishJsonMirror?: boolean;
      },
    ) => ipcRenderer.invoke('mqtt:connect', settings),
    disconnect: (protocol?: MeshProtocol, connectionId?: string) =>
      ipcRenderer.invoke('mqtt:disconnect', protocol, connectionId),
    powerResume: () => ipcRenderer.invoke('mqtt:powerResume'),
    powerSuspend: () => ipcRenderer.invoke('mqtt:powerSuspend'),
    onStatus: (
      cb: (payload: {
        status: MQTTStatus;
        protocol: MeshProtocol;
        connectionId?: string;
        role?: 'chat' | 'feed';
      }) => void,
    ) => {
      const handler = (
        _: unknown,
        payload: {
          status: MQTTStatus;
          protocol: MeshProtocol;
          connectionId?: string;
          role?: 'chat' | 'feed';
        },
      ) => {
        cb(payload);
      };
      ipcRenderer.on('mqtt:status', handler);
      return () => ipcRenderer.off('mqtt:status', handler);
    },
    onError: (
      cb: (payload: {
        error: string;
        protocol: MeshProtocol;
        connectionId?: string;
        role?: 'chat' | 'feed';
      }) => void,
    ) => {
      const handler = (
        _: unknown,
        payload: {
          error: string;
          protocol: MeshProtocol;
          connectionId?: string;
          role?: 'chat' | 'feed';
        },
      ) => {
        cb(payload);
      };
      ipcRenderer.on('mqtt:error', handler);
      return () => ipcRenderer.off('mqtt:error', handler);
    },
    onWarning: (
      cb: (payload: {
        warning: string;
        protocol: MeshProtocol;
        connectionId?: string;
        role?: 'chat' | 'feed';
      }) => void,
    ) => {
      const handler = (
        _: unknown,
        payload: {
          warning: string;
          protocol: MeshProtocol;
          connectionId?: string;
          role?: 'chat' | 'feed';
        },
      ) => {
        cb(payload);
      };
      ipcRenderer.on('mqtt:warning', handler);
      return () => ipcRenderer.off('mqtt:warning', handler);
    },
    onNodeUpdate: (
      cb: (node: Partial<MeshNode> & { node_id: number; protocol?: MeshProtocol }) => void,
    ) => {
      const handler = (_: unknown, n: unknown) => {
        cb(n as Partial<MeshNode> & { node_id: number; protocol?: MeshProtocol });
      };
      ipcRenderer.on('mqtt:node-update', handler);
      return () => ipcRenderer.off('mqtt:node-update', handler);
    },
    onMessage: (cb: (msg: unknown) => void) => {
      const handler = (_: unknown, m: unknown) => {
        cb(m);
      };
      ipcRenderer.on('mqtt:message', handler);
      return () => ipcRenderer.off('mqtt:message', handler);
    },
    onBrokerRaw: (
      cb: (payload: { topic: string; payload: Uint8Array; retained: boolean }) => void,
    ) => {
      const handler = (_: unknown, p: unknown) => {
        cb(p as { topic: string; payload: Uint8Array; retained: boolean });
      };
      ipcRenderer.on('mqtt:brokerRaw', handler);
      return () => ipcRenderer.off('mqtt:brokerRaw', handler);
    },
    onTraceRouteReply: (
      cb: (payload: {
        meshFrom: number;
        route: number[];
        routeBack: number[];
        protocol: 'meshtastic';
      }) => void,
    ) => {
      const handler = (_: unknown, p: unknown) => {
        cb(
          p as {
            meshFrom: number;
            route: number[];
            routeBack: number[];
            protocol: 'meshtastic';
          },
        );
      };
      ipcRenderer.on('mqtt:trace-route-reply', handler);
      return () => ipcRenderer.off('mqtt:trace-route-reply', handler);
    },
    onClientId: (
      cb: (payload: {
        clientId: string;
        protocol: MeshProtocol;
        connectionId?: string;
        role?: 'chat' | 'feed';
      }) => void,
    ) => {
      const handler = (
        _: unknown,
        payload: {
          clientId: string;
          protocol: MeshProtocol;
          connectionId?: string;
          role?: 'chat' | 'feed';
        },
      ) => {
        cb(payload);
      };
      ipcRenderer.on('mqtt:clientId', handler);
      return () => ipcRenderer.off('mqtt:clientId', handler);
    },
    getClientId: (protocol?: MeshProtocol, connectionId?: string): Promise<string> =>
      ipcRenderer.invoke('mqtt:getClientId', protocol, connectionId),
    getLinkStats: (
      protocol?: MeshProtocol,
      connectionId?: string,
    ): Promise<MqttLinkStatsSnapshot | null> =>
      ipcRenderer.invoke('mqtt:getLinkStats', protocol, connectionId),
    getAggregatedLinkStats: (protocol?: MeshProtocol): Promise<MqttLinkStatsSnapshot | null> =>
      ipcRenderer.invoke('mqtt:getAggregatedLinkStats', protocol),
    setBrokerRawInterest: (delta: 1 | -1) => ipcRenderer.invoke('mqtt:setBrokerRawInterest', delta),
    getCachedNodes: () => ipcRenderer.invoke('mqtt:getCachedNodes'),
    getChannelNameToIndex: () => ipcRenderer.invoke('mqtt:getChannelNameToIndex'),
    updateChannelKeys: (args: {
      entries: { name: string; pskBase64: string; index?: number }[];
      radioSessionId?: string;
    }) => ipcRenderer.invoke('mqtt:updateChannelKeys', args),
    updateTopicPrefix: (args: { topicPrefix: string }) =>
      ipcRenderer.invoke('mqtt:updateTopicPrefix', args),
    publish: (args: {
      text: string;
      from: number;
      channel: number;
      destination?: number;
      channelName?: string;
      pskBase64?: string;
      emoji?: number;
      replyId?: number;
      publishJsonMirror: boolean;
      primaryOnly?: boolean;
    }) => ipcRenderer.invoke('mqtt:publish', args),
    publishProxy: (args: { topic: string; data?: Uint8Array; text?: string; retained?: boolean }) =>
      ipcRenderer.invoke('mqtt:publishProxy', args),
    publishNodeInfo: (args: {
      from: number;
      longName: string;
      shortName: string;
      channelName?: string;
      hwModel?: number;
      pskBase64?: string;
      publishJsonMirror: boolean;
      feedsOnly?: boolean;
    }) => ipcRenderer.invoke('mqtt:publishNodeInfo', args),
    publishPosition: (args: {
      from: number;
      channel: number;
      channelName: string;
      latitudeI: number;
      longitudeI: number;
      altitude?: number;
      pskBase64?: string;
      publishJsonMirror: boolean;
      feedsOnly?: boolean;
    }) => ipcRenderer.invoke('mqtt:publishPosition', args),
    publishWaypoint: (args: {
      from: number;
      to: number;
      channel: number;
      channelName: string;
      pskBase64?: string;
      publishJsonMirror: boolean;
      waypoint: MeshtasticWaypointInput;
      primaryOnly?: boolean;
    }) => ipcRenderer.invoke('mqtt:publishWaypoint', args),
    publishMeshcore: (args: {
      text: string;
      channelIdx: number;
      senderName?: string;
      senderNodeId?: number;
      timestamp?: number;
    }) => ipcRenderer.invoke('mqtt:publishMeshcore', args),
    publishMeshcorePacketLog: (args: {
      origin: string;
      publicKey?: string;
      snr: number;
      rssi: number;
      rawHex: string;
    }) => ipcRenderer.invoke('mqtt:publishMeshcorePacketLog', args),
    setMeshcoreObserver: (config: MeshcoreObserverConfig | null): Promise<void> =>
      ipcRenderer.invoke('mqtt:setMeshcoreObserver', config),
    getMeshcoreObserverState: (): Promise<MeshcoreObserverState> =>
      ipcRenderer.invoke('mqtt:getMeshcoreObserverState'),
    onMeshcoreChat: (cb: (msg: unknown) => void) => {
      const handler = (_: unknown, m: unknown) => {
        cb(m);
      };
      ipcRenderer.on('mqtt:meshcore-chat', handler);
      return () => ipcRenderer.off('mqtt:meshcore-chat', handler);
    },
    refreshMeshcoreToken: (
      connectionId: string,
    ): Promise<{ token: string; expiresAt: number } | null> =>
      ipcRenderer.invoke('mqtt:refreshMeshcoreToken', connectionId),
    updateMeshcoreToken: (
      connectionId: string,
      serverHost: string,
      token: string,
      expiresAt: number,
      requestId?: number,
    ): Promise<void> =>
      ipcRenderer.invoke('mqtt:updateMeshcoreToken', {
        connectionId,
        serverHost,
        token,
        expiresAt,
        requestId,
      }),
    onRequestTokenRefresh: (cb: (payload: MeshcoreMqttTokenRefreshEvent) => void): (() => void) => {
      const handler = (_: unknown, payload: MeshcoreMqttTokenRefreshEvent) => {
        cb(payload);
      };
      ipcRenderer.on('mqtt:requestTokenRefresh', handler);
      return () => ipcRenderer.off('mqtt:requestTokenRefresh', handler);
    },
  },

  bleCoexistence: {
    register: (mac: string, owner: BlePeripheralOwner) =>
      ipcRenderer.invoke('bleCoexistence:register', mac, owner),
    unregister: (mac: string, owner: BlePeripheralOwner) =>
      ipcRenderer.invoke('bleCoexistence:unregister', mac, owner),
    assertCanConnect: (owner: BlePeripheralOwner, mac: string) =>
      ipcRenderer.invoke('bleCoexistence:assertCanConnect', owner, mac),
    getState: () => ipcRenderer.invoke('bleCoexistence:getState'),
    acquireScan: (owner: BleScanOwner) => ipcRenderer.invoke('bleCoexistence:acquireScan', owner),
    releaseScan: (owner: BleScanOwner) => ipcRenderer.invoke('bleCoexistence:releaseScan', owner),
    suspendForReticulumBleConnect: () =>
      ipcRenderer.invoke('bleCoexistence:suspendForReticulumBleConnect'),
  },

  // ─── GATT BLE (sidecar proxy) ───────────────────────────────────
  onGattAdapterState: (cb: (state: string) => void) => {
    const handler = (_: unknown, state: string) => {
      cb(state);
    };
    ipcRenderer.on('gatt-adapter-state', handler);
    return () => ipcRenderer.off('gatt-adapter-state', handler);
  },
  onGattDeviceDiscovered: (cb: (device: GattBleDevice) => void) => {
    const handler = (_: unknown, device: GattBleDevice) => {
      cb(device);
    };
    ipcRenderer.on('gatt-device-discovered', handler);
    return () => ipcRenderer.off('gatt-device-discovered', handler);
  },
  onGattLinkRssi: (cb: (payload: GattBleLinkRssiPayload) => void) => {
    const handler = (_: unknown, payload: GattBleLinkRssiPayload) => {
      cb(payload);
    };
    ipcRenderer.on('gatt-link-rssi', handler);
    return () => ipcRenderer.off('gatt-link-rssi', handler);
  },
  onGattConnected: (cb: (sessionId: GattBleSessionId) => void) => {
    const handler = (_: unknown, payload: { sessionId: GattBleSessionId }) => {
      cb(payload.sessionId);
    };
    ipcRenderer.on('gatt-connected', handler);
    return () => ipcRenderer.off('gatt-connected', handler);
  },
  onGattDisconnected: (cb: (sessionId: GattBleSessionId) => void) => {
    const handler = (_: unknown, payload: { sessionId: GattBleSessionId }) => {
      cb(payload.sessionId);
    };
    ipcRenderer.on('gatt-disconnected', handler);
    return () => ipcRenderer.off('gatt-disconnected', handler);
  },
  onGattConnectAborted: (
    cb: (payload: { sessionId: GattBleSessionId; message: string }) => void,
  ) => {
    const handler = (_: unknown, payload: { sessionId: GattBleSessionId; message: string }) => {
      cb(payload);
    };
    ipcRenderer.on('gatt-connect-aborted', handler);
    return () => ipcRenderer.off('gatt-connect-aborted', handler);
  },
  onGattFromRadio: (cb: (payload: { sessionId: GattBleSessionId; bytes: Uint8Array }) => void) => {
    const handler = (_: unknown, payload: { sessionId: GattBleSessionId; bytes: Uint8Array }) => {
      cb(payload);
    };
    ipcRenderer.on('gatt-from-radio', handler);
    return () => ipcRenderer.off('gatt-from-radio', handler);
  },
  onGattIssue: (cb: (payload: GattBleIssuePayload) => void) => {
    const handler = (_: unknown, payload: GattBleIssuePayload) => {
      cb(payload);
    };
    ipcRenderer.on('gatt:issue', handler);
    return () => ipcRenderer.off('gatt:issue', handler);
  },
  onBleCoexistenceReleased: (cb: (payload: { reason: 'scan' | 'rnode-bond-recovery' }) => void) => {
    const handler = (_: unknown, payload: { reason: 'scan' | 'rnode-bond-recovery' }) => {
      cb(payload);
    };
    ipcRenderer.on('bleCoexistence:released', handler);
    return () => ipcRenderer.off('bleCoexistence:released', handler);
  },
  startGattScanning: (sessionId: GattBleSessionId, opts?: { timeoutSecs?: number }) =>
    ipcRenderer.invoke('gatt:start-scan', sessionId, opts),
  stopGattScanning: (sessionId: GattBleSessionId): Promise<void> =>
    ipcRenderer.invoke('gatt:stop-scan', sessionId),
  connectGatt: (sessionId: GattBleSessionId, peripheralId: string): Promise<GattBleConnectResult> =>
    ipcRenderer.invoke('gatt:connect', sessionId, peripheralId),
  disconnectGatt: (sessionId: GattBleSessionId): Promise<void> =>
    ipcRenderer.invoke('gatt:disconnect', sessionId),
  releaseGattBleCentral: (): Promise<void> => ipcRenderer.invoke('gatt:release-ble-central'),
  clearGattBondRecoveryExclusive: (): Promise<void> =>
    ipcRenderer.invoke('gatt:clear-bond-recovery-exclusive'),
  isGattConnected: (sessionId: GattBleSessionId): Promise<boolean> =>
    ipcRenderer.invoke('gatt:is-connected', sessionId),
  gattToRadio: (sessionId: GattBleSessionId, bytes: Uint8Array): Promise<void> =>
    ipcRenderer.invoke('gatt:to-radio', sessionId, bytes),
  gattPairState: (peripheralId: string): Promise<GattBlePairStateResult> =>
    ipcRenderer.invoke('gatt:pair-state', peripheralId),
  gattPair: (peripheralId: string, pin: string, attempt?: string): Promise<GattBlePairResult> =>
    ipcRenderer.invoke('gatt:pair', peripheralId, pin, attempt),
  gattSubmitPairPin: (
    peripheralId: string,
    pin: string,
    attempt: string,
  ): Promise<GattBlePairResult> => ipcRenderer.invoke('gatt:pair-pin', peripheralId, pin, attempt),
  gattUnpair: (peripheralId: string): Promise<GattBlePairResult> =>
    ipcRenderer.invoke('gatt:unpair', peripheralId),

  // ─── Serial port selection ──────────────────────────────────────
  // Main process intercepts select-serial-port and sends the port
  // list here. Renderer shows a picker, then calls selectSerialPort.
  onSerialPortsDiscovered: (callback: (ports: SerialPort[]) => void) => {
    const handler = (_event: unknown, ports: SerialPort[]) => {
      callback(ports);
    };
    ipcRenderer.on('serial-ports-discovered', handler);
    return () => {
      ipcRenderer.removeListener('serial-ports-discovered', handler);
    };
  },

  selectSerialPort: (portId: string) => {
    ipcRenderer.send('serial-port-selected', portId);
  },

  cancelSerialSelection: () => {
    ipcRenderer.send('serial-port-cancelled');
  },

  // ─── Session management ────────────────────────────────────────
  clearSessionData: () => ipcRenderer.invoke('session:clearData'),

  // ─── GPS ───────────────────────────────────────────────────────
  getGpsFix: (): Promise<
    | { lat: number; lon: number; source: string }
    | { status: 'error'; message: string; code?: string }
  > => ipcRenderer.invoke('gps:getFix'),

  // ─── Update notifications ──────────────────────────────────────
  update: {
    check: () => ipcRenderer.invoke('update:check'),
    download: () => ipcRenderer.invoke('update:download'),
    install: () => ipcRenderer.invoke('update:install'),
    openReleases: (url?: string) => ipcRenderer.invoke('update:open-releases', url),
    onAvailable: (
      cb: (info: {
        version: string;
        releaseUrl: string;
        isPackaged: boolean;
        isMac: boolean;
      }) => void,
    ) => {
      const handler = (
        _: unknown,
        info: { version: string; releaseUrl: string; isPackaged: boolean; isMac: boolean },
      ) => {
        cb(info);
      };
      ipcRenderer.on('update:available', handler);
      return () => ipcRenderer.off('update:available', handler);
    },
    onNotAvailable: (cb: () => void) => {
      const handler = () => {
        cb();
      };
      ipcRenderer.on('update:not-available', handler);
      return () => ipcRenderer.off('update:not-available', handler);
    },
    onChecking: (cb: (payload?: UpdateCheckingPayload) => void) => {
      const handler = (_: unknown, payload?: UpdateCheckingPayload) => {
        cb(payload);
      };
      ipcRenderer.on('update:checking', handler);
      return () => ipcRenderer.off('update:checking', handler);
    },
    onProgress: (cb: (info: { percent: number }) => void) => {
      const handler = (_: unknown, info: { percent: number }) => {
        cb(info);
      };
      ipcRenderer.on('update:progress', handler);
      return () => ipcRenderer.off('update:progress', handler);
    },
    onDownloaded: (cb: () => void) => {
      const handler = () => {
        cb();
      };
      ipcRenderer.on('update:downloaded', handler);
      return () => ipcRenderer.off('update:downloaded', handler);
    },
    onError: (cb: (info: UpdateErrorPayload) => void) => {
      const handler = (_: unknown, info: UpdateErrorPayload) => {
        cb(info);
      };
      ipcRenderer.on('update:error', handler);
      return () => ipcRenderer.off('update:error', handler);
    },
    onOffline: (cb: () => void) => {
      const handler = () => {
        cb();
      };
      ipcRenderer.on('update:offline', handler);
      return () => ipcRenderer.off('update:offline', handler);
    },
  },

  serviceAnnouncements: {
    fetch: (): Promise<ServiceAnnouncementFetchResult> =>
      ipcRenderer.invoke('serviceAnnouncements:fetch'),
    openUrl: (url: string): Promise<boolean> =>
      ipcRenderer.invoke('serviceAnnouncements:open-url', url),
  },

  mapOverlays: {
    import: (): Promise<MapOverlayImportResult> => ipcRenderer.invoke('mapOverlays:import'),
  },

  offlineMaps: {
    estimate: (req: {
      bounds: { north: number; south: number; east: number; west: number };
      minZoom: number;
      maxZoom: number;
      basemapId: MapSourceId;
      retina?: boolean;
    }) => ipcRenderer.invoke('offline-maps:estimate', req),
    download: (req: {
      bounds: { north: number; south: number; east: number; west: number };
      minZoom: number;
      maxZoom: number;
      basemapId: MapSourceId;
      retina?: boolean;
    }) => ipcRenderer.invoke('offline-maps:download', req),
    cancel: (jobId: string) => ipcRenderer.invoke('offline-maps:cancel', jobId),
    status: () => ipcRenderer.invoke('offline-maps:status'),
    clear: (source?: MapSourceId | 'all') => ipcRenderer.invoke('offline-maps:clear', source),
    custom: {
      list: () => ipcRenderer.invoke('offline-maps:custom-list'),
      addXyz: (req: AddXyzSourceRequest) => ipcRenderer.invoke('offline-maps:custom-add-xyz', req),
      setAllowOfflineDownload: (req: SetAllowOfflineDownloadRequest) =>
        ipcRenderer.invoke('offline-maps:custom-set-allow-offline-download', req),
      remove: (id: string) => ipcRenderer.invoke('offline-maps:custom-remove', id),
      pickMbtiles: () => ipcRenderer.invoke('offline-maps:custom-pick-mbtiles'),
      importMbtiles: (req: ImportMbtilesRequest) =>
        ipcRenderer.invoke('offline-maps:custom-import-mbtiles', req),
      pickPmtiles: () => ipcRenderer.invoke('offline-maps:custom-pick-pmtiles'),
      importPmtiles: (req: ImportPmtilesRequest) =>
        ipcRenderer.invoke('offline-maps:custom-import-pmtiles', req),
    },
    onProgress: (
      cb: (info: {
        jobId: string;
        source: MapSourceId;
        completed: number;
        total: number;
        failed: number;
        bytes: number;
        paused: boolean;
      }) => void,
    ) => {
      const handler = (
        _: unknown,
        info: {
          jobId: string;
          source: MapSourceId;
          completed: number;
          total: number;
          failed: number;
          bytes: number;
          paused: boolean;
        },
      ) => {
        cb(info);
      };
      ipcRenderer.on('offline-maps:progress', handler);
      return () => ipcRenderer.off('offline-maps:progress', handler);
    },
    onDone: (
      cb: (info: {
        jobId: string;
        completed: number;
        failed: number;
        bytes: number;
        cancelled: boolean;
      }) => void,
    ) => {
      const handler = (
        _: unknown,
        info: {
          jobId: string;
          completed: number;
          failed: number;
          bytes: number;
          cancelled: boolean;
        },
      ) => {
        cb(info);
      };
      ipcRenderer.on('offline-maps:done', handler);
      return () => ipcRenderer.off('offline-maps:done', handler);
    },
    onError: (cb: (info: { jobId: string; message: string }) => void) => {
      const handler = (_: unknown, info: { jobId: string; message: string }) => {
        cb(info);
      };
      ipcRenderer.on('offline-maps:error', handler);
      return () => ipcRenderer.off('offline-maps:error', handler);
    },
  },

  // ─── Connection status ─────────────────────────────────────────
  notifyDeviceConnected: (source?: 'meshtastic' | 'meshcore', connectionType?: string | null) => {
    ipcRenderer.send(
      'device-connected',
      source === 'meshcore' ? 'meshcore' : 'meshtastic',
      connectionType ?? null,
    );
  },
  notifyDeviceDisconnected: (source?: 'meshtastic' | 'meshcore') => {
    ipcRenderer.send('device-disconnected', source === 'meshcore' ? 'meshcore' : 'meshtastic');
  },
  setTrayUnread: (countOrStatus: number | { unread: number; connectionAttention?: boolean }) => {
    ipcRenderer.send('set-tray-unread', countOrStatus);
  },
  quitApp: () => ipcRenderer.invoke('app:quit'),
  restartApp: () => ipcRenderer.invoke('app:relaunch'),

  // ─── OS emoji panel ──────────────────────────────────────────────────────────
  getPlatform: () => process.platform,
  showEmojiPanel: () => ipcRenderer.invoke('app:showEmojiPanel'),

  // ─── Microphone / camera ─────────────────────────────────────────────────────
  media: {
    ensureMicrophoneAccess: (): Promise<{ granted: boolean; status: string }> =>
      ipcRenderer.invoke('media:ensureMicrophoneAccess'),
    ensureCameraAccess: (): Promise<{ granted: boolean; status: string }> =>
      ipcRenderer.invoke('media:ensureCameraAccess'),
  },

  // ─── System clipboard (main process; preload direct access is unreliable on macOS) ─
  clipboard: {
    writeText: (text: string): Promise<void> => ipcRenderer.invoke('clipboard:writeText', text),
    readText: (): Promise<string> => ipcRenderer.invoke('clipboard:readText'),
  },

  // ─── Native OS notifications ───────────────────────────────────
  notify: {
    show: (title: string, body: string): Promise<void> =>
      ipcRenderer.invoke('notify:message', title, body),
  },

  notificationSounds: {
    choose: (): Promise<NotificationSoundImport | null> =>
      ipcRenderer.invoke('notificationSounds:choose'),
    save: (
      event: NotificationSoundEvent,
      sound: NotificationSoundImport,
      previousId?: string,
    ): Promise<NotificationSoundRecord> =>
      ipcRenderer.invoke('notificationSounds:save', event, sound, previousId),
    read: (event: NotificationSoundEvent, id: string): Promise<string | null> =>
      ipcRenderer.invoke('notificationSounds:read', event, id),
    playWav: (dataBase64: string): Promise<void> =>
      ipcRenderer.invoke('notificationSounds:playWav', dataBase64),
    stopWav: (): Promise<void> => ipcRenderer.invoke('notificationSounds:stopWav'),
  },

  // ─── Main-owned secure secret storage ──────────────────────────
  secureSecrets: {
    status: (): Promise<{ available: boolean; persistent: boolean }> =>
      ipcRenderer.invoke('secureSecrets:status'),
    list: (): Promise<string[]> => ipcRenderer.invoke('secureSecrets:list'),
    getAll: (): Promise<Record<string, string>> => ipcRenderer.invoke('secureSecrets:getAll'),
    get: (key: string): Promise<string | null> => ipcRenderer.invoke('secureSecrets:get', key),
    set: (
      key: string,
      value: string,
      requirePersistent?: boolean,
    ): Promise<{ available: boolean; persistent: boolean; verified: boolean }> =>
      ipcRenderer.invoke('secureSecrets:set', key, value, requirePersistent),
    remove: (key: string): Promise<void> => ipcRenderer.invoke('secureSecrets:remove', key),
    migrateLegacyIdentityCiphertext: (
      ciphertext: string,
    ): Promise<{ available: boolean; persistent: boolean; verified: boolean }> =>
      ipcRenderer.invoke('secureSecrets:migrateLegacyIdentityCiphertext', ciphertext),
    migrateLegacyBackupCiphertext: (
      protocol: 'meshcore' | 'meshtastic',
      id: number,
      format: 'per-node' | 'meshtastic-single',
      ciphertext: string,
    ): Promise<{ available: boolean; persistent: boolean; verified: boolean }> =>
      ipcRenderer.invoke(
        'secureSecrets:migrateLegacyBackupCiphertext',
        protocol,
        id,
        format,
        ciphertext,
      ),
  },

  // ─── App settings ──────────────────────────────────────────────
  appSettings: {
    getLoginItem: (): Promise<{ openAtLogin: boolean }> => ipcRenderer.invoke('app:getLoginItem'),
    setLoginItem: (openAtLogin: boolean): Promise<void> =>
      ipcRenderer.invoke('app:setLoginItem', openAtLogin),
    getAll: (): Promise<Record<string, string>> => ipcRenderer.invoke('appSettings:get'),
    set: (key: string, value: string): Promise<{ changes: number }> =>
      ipcRenderer.invoke('appSettings:set', key, value),
    remove: (key: string): Promise<{ changes: number }> =>
      ipcRenderer.invoke('appSettings:remove', key),
  },

  // ─── Power events ──────────────────────────────────────────────
  onPowerSuspend: (cb: () => void) => {
    const handler = () => {
      cb();
    };
    ipcRenderer.on('power:suspend', handler);
    return () => ipcRenderer.off('power:suspend', handler);
  },
  onPowerResume: (cb: () => void) => {
    const handler = () => {
      cb();
    };
    ipcRenderer.on('power:resume', handler);
    return () => ipcRenderer.off('power:resume', handler);
  },
  sendRendererHeartbeat: (payload?: { ts: number; hidden?: boolean }) =>
    ipcRenderer.invoke('app:rendererHeartbeat', payload),
  getProcessUptimeSec: (): Promise<number> => ipcRenderer.invoke('app:getProcessUptimeSec'),
  app: {
    getRendererLiveness: () => ipcRenderer.invoke('app:getRendererLiveness'),
    focusWindow: (): Promise<void> => ipcRenderer.invoke('app:focusWindow'),
    requestAttention: (): Promise<void> => ipcRenderer.invoke('app:requestAttention'),
    captureRendererHeapSnapshot: (): Promise<HeapSnapshotResult> =>
      ipcRenderer.invoke('app:captureRendererHeapSnapshot'),
    revealRendererHeapSnapshot: (): Promise<boolean> =>
      ipcRenderer.invoke('app:revealRendererHeapSnapshot'),
  },
  appData: {
    cleanupSummary: (): Promise<AppDataCleanupSummary> =>
      ipcRenderer.invoke('appData:cleanupSummary'),
    cleanup: (categories: readonly AppDataCleanupCategoryId[]): Promise<AppDataCleanupResult> =>
      ipcRenderer.invoke('appData:cleanup', { categories }),
  },
  onSpellcheckReplace: (cb: (payload: SpellcheckReplacePayload) => void) => {
    const handler = (_: unknown, payload: SpellcheckReplacePayload) => {
      cb(payload);
    };
    ipcRenderer.on('spellcheck:replace', handler);
    return () => ipcRenderer.off('spellcheck:replace', handler);
  },

  // ─── MeshCore TCP bridge ────────────────────────────────────────
  meshcore: {
    tcp: {
      connect: (host: string, port: number) =>
        ipcRenderer.invoke('meshcore:tcp-connect', host, port),
      write: async (bytes: number[]) => {
        const result: unknown = await ipcRenderer.invoke('meshcore:tcp-write', bytes);
        resolveTcpWriteResult('meshcore:tcp-write', result);
      },
      disconnect: () => ipcRenderer.invoke('meshcore:tcp-disconnect'),
      onData: (cb: (bytes: Uint8Array) => void) => {
        const handler = (_: unknown, bytes: Uint8Array) => {
          cb(bytes);
        };
        ipcRenderer.on('meshcore:tcp-data', handler);
        return () => ipcRenderer.off('meshcore:tcp-data', handler);
      },
      onDisconnected: (cb: () => void) => {
        const handler = () => {
          cb();
        };
        ipcRenderer.on('meshcore:tcp-disconnected', handler);
        return () => ipcRenderer.off('meshcore:tcp-disconnected', handler);
      },
    },
    ws: {
      connect: (url: string) => ipcRenderer.invoke('meshcore:ws-connect', url),
      write: async (bytes: number[]) => {
        const result: unknown = await ipcRenderer.invoke('meshcore:ws-write', bytes);
        resolveTcpWriteResult('meshcore:ws-write', result);
      },
      disconnect: () => ipcRenderer.invoke('meshcore:ws-disconnect'),
      onData: (cb: (bytes: Uint8Array) => void) => {
        const handler = (_: unknown, bytes: Uint8Array) => {
          cb(bytes);
        };
        ipcRenderer.on('meshcore:ws-data', handler);
        return () => ipcRenderer.off('meshcore:ws-data', handler);
      },
      onDisconnected: (cb: () => void) => {
        const handler = () => {
          cb();
        };
        ipcRenderer.on('meshcore:ws-disconnected', handler);
        return () => ipcRenderer.off('meshcore:ws-disconnected', handler);
      },
    },
    openJsonFile: (): Promise<string | null> => ipcRenderer.invoke('meshcore:openJsonFile'),
  },

  // ─── MeshCom EXTUDP + KISS/TCP bridges ────────────────────────────
  meshcom: {
    udp: {
      connect: (host: string) => ipcRenderer.invoke('meshcom:udp-connect', host),
      write: (bytes: number[]) => ipcRenderer.invoke('meshcom:udp-write', bytes),
      disconnect: () => ipcRenderer.invoke('meshcom:udp-disconnect'),
      getLinkMeter: (): Promise<{ rttMs: number | null }> =>
        ipcRenderer.invoke('meshcom:udp-link-meter'),
      onData: (cb: (bytes: Uint8Array) => void) => {
        const handler = (_: unknown, bytes: number[] | Uint8Array) => {
          cb(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
        };
        ipcRenderer.on('meshcom:udp-data', handler);
        return () => ipcRenderer.off('meshcom:udp-data', handler);
      },
      onDisconnected: (cb: () => void) => {
        const handler = () => {
          cb();
        };
        ipcRenderer.on('meshcom:udp-disconnected', handler);
        return () => ipcRenderer.off('meshcom:udp-disconnected', handler);
      },
    },
    openContactsImportFile: (): Promise<string | null> =>
      ipcRenderer.invoke('meshcom:openContactsImportFile'),
    tcp: {
      connect: (host: string, port: number) =>
        ipcRenderer.invoke('meshcom:tcp-connect', host, port),
      write: async (bytes: number[]) => {
        const result: unknown = await ipcRenderer.invoke('meshcom:tcp-write', bytes);
        resolveTcpWriteResult('meshcom:tcp-write', result);
      },
      disconnect: () => ipcRenderer.invoke('meshcom:tcp-disconnect'),
      onData: (cb: (bytes: Uint8Array) => void) => {
        const handler = (_: unknown, bytes: Uint8Array) => {
          cb(bytes);
        };
        ipcRenderer.on('meshcom:tcp-data', handler);
        return () => ipcRenderer.off('meshcom:tcp-data', handler);
      },
      onDisconnected: (cb: () => void) => {
        const handler = () => {
          cb();
        };
        ipcRenderer.on('meshcom:tcp-disconnected', handler);
        return () => ipcRenderer.off('meshcom:tcp-disconnected', handler);
      },
    },
  },

  // ─── Meshtastic HTTP bridge ───────────────────────────────────────
  http: {
    preflight: (host: string, tls: boolean): Promise<void> =>
      ipcRenderer.invoke('http:preflight', host, tls),
    connect: (host: string, tls: boolean): Promise<void> =>
      ipcRenderer.invoke('http:connect', host, tls),
    write: (bytes: number[] | Uint8Array): Promise<void> => ipcRenderer.invoke('http:write', bytes),
    disconnect: (): Promise<void> => ipcRenderer.invoke('http:disconnect'),
    onData: (cb: (bytes: Uint8Array) => void): (() => void) => {
      const handler = (_: unknown, bytes: Uint8Array) => {
        cb(bytes);
      };
      ipcRenderer.on('http:data', handler);
      return () => ipcRenderer.off('http:data', handler);
    },
  },

  // ─── Host↔radio link quality (Connection panel) ───────────────────
  hostLink: {
    probeHttpRtt: (host: string, tls: boolean): Promise<number | null> =>
      ipcRenderer.invoke('hostLink:probeHttpRtt', host, tls),
    probeTcpRtt: (host: string, port: number): Promise<number | null> =>
      ipcRenderer.invoke('hostLink:probeTcpRtt', host, port),
    getSessionMeter: (
      protocol: 'meshtastic' | 'meshcore' | 'meshcom',
    ): Promise<{ rttMs: number | null } | null> =>
      ipcRenderer.invoke('hostLink:getSessionMeter', protocol),
  },

  // ─── Meshtastic TCP bridge ────────────────────────────────────────
  meshtastic: {
    tcp: {
      connect: (host: string, port: number): Promise<void> =>
        ipcRenderer.invoke('meshtastic:tcp-connect', host, port),
      write: async (bytes: number[]) => {
        const result: unknown = await ipcRenderer.invoke('meshtastic:tcp-write', bytes);
        resolveTcpWriteResult('meshtastic:tcp-write', result);
      },
      disconnect: (): Promise<void> => ipcRenderer.invoke('meshtastic:tcp-disconnect'),
      onData: (cb: (bytes: Uint8Array) => void): (() => void) => {
        const handler = (_: unknown, bytes: Uint8Array) => {
          cb(bytes);
        };
        ipcRenderer.on('meshtastic:tcp-data', handler);
        return () => ipcRenderer.off('meshtastic:tcp-data', handler);
      },
      onDisconnected: (cb: () => void): (() => void) => {
        const handler = () => {
          cb();
        };
        ipcRenderer.on('meshtastic:tcp-disconnected', handler);
        return () => ipcRenderer.off('meshtastic:tcp-disconnected', handler);
      },
    },
  },

  // ─── TAK server ──────────────────────────────────────────────────
  tak: {
    start: (settings: TAKSettings): Promise<void> => ipcRenderer.invoke('tak:start', settings),
    stop: (): Promise<void> => ipcRenderer.invoke('tak:stop'),
    getStatus: (): Promise<TAKServerStatus> => ipcRenderer.invoke('tak:getStatus'),
    getSettings: (): Promise<TAKSettings | null> => ipcRenderer.invoke('tak:getSettings'),
    getConnectedClients: (): Promise<TAKClientInfo[]> =>
      ipcRenderer.invoke('tak:getConnectedClients'),
    generateDataPackage: (): Promise<void> => ipcRenderer.invoke('tak:generateDataPackage'),
    regenerateCertificates: (): Promise<void> => ipcRenderer.invoke('tak:regenerateCertificates'),
    pushNodeUpdates: (nodes: TAKNodeUpdate[]): Promise<void> =>
      ipcRenderer.invoke('tak:pushNodeUpdates', nodes),
    onStatus: (cb: (status: TAKServerStatus) => void): (() => void) => {
      const handler = (_: unknown, status: TAKServerStatus) => {
        cb(status);
      };
      ipcRenderer.on('tak:status', handler);
      return () => ipcRenderer.off('tak:status', handler);
    },
    onClientConnected: (cb: (client: TAKClientInfo) => void): (() => void) => {
      const handler = (_: unknown, client: TAKClientInfo) => {
        cb(client);
      };
      ipcRenderer.on('tak:clientConnected', handler);
      return () => ipcRenderer.off('tak:clientConnected', handler);
    },
    onClientDisconnected: (cb: (clientId: string) => void): (() => void) => {
      const handler = (_: unknown, clientId: string) => {
        cb(clientId);
      };
      ipcRenderer.on('tak:clientDisconnected', handler);
      return () => ipcRenderer.off('tak:clientDisconnected', handler);
    },
    onClientUpdated: (cb: (client: TAKClientInfo) => void): (() => void) => {
      const handler = (_: unknown, client: TAKClientInfo) => {
        cb(client);
      };
      ipcRenderer.on('tak:clientUpdated', handler);
      return () => ipcRenderer.off('tak:clientUpdated', handler);
    },
    getContacts: (): Promise<TAKContact[]> => ipcRenderer.invoke('tak:getContacts'),
    onContacts: (cb: (update: TAKContactsUpdate) => void): (() => void) => {
      const handler = (_: unknown, update: TAKContactsUpdate) => {
        cb(update);
      };
      ipcRenderer.on('tak:contacts', handler);
      return () => ipcRenderer.off('tak:contacts', handler);
    },
    onInboundChat: (cb: (message: TAKInboundChat) => void): (() => void) => {
      const handler = (_: unknown, message: TAKInboundChat) => {
        cb(message);
      };
      ipcRenderer.on('tak:inboundChat', handler);
      return () => ipcRenderer.off('tak:inboundChat', handler);
    },
    remoteStart: (settings: TAKRemoteSettings): Promise<void> =>
      ipcRenderer.invoke('tak:remoteStart', settings),
    remoteStop: (): Promise<void> => ipcRenderer.invoke('tak:remoteStop'),
    remoteGetStatus: (): Promise<TAKRemoteStatus> => ipcRenderer.invoke('tak:remoteGetStatus'),
    remoteGetSettings: (): Promise<TAKRemoteSettings | null> =>
      ipcRenderer.invoke('tak:remoteGetSettings'),
    remoteGetCredentials: (): Promise<TAKRemoteCredentialSummary> =>
      ipcRenderer.invoke('tak:remoteGetCredentials'),
    remoteImportCredentials: (password?: string): Promise<TAKRemoteCredentialSummary | null> =>
      ipcRenderer.invoke('tak:remoteImportCredentials', password),
    remoteEnroll: (request: TAKEnrollmentRequest): Promise<TAKRemoteCredentialSummary> =>
      ipcRenderer.invoke('tak:remoteEnroll', request),
    remoteClearCredentials: (): Promise<TAKRemoteCredentialSummary> =>
      ipcRenderer.invoke('tak:remoteClearCredentials'),
    onRemoteStatus: (cb: (status: TAKRemoteStatus) => void): (() => void) => {
      const handler = (_: unknown, status: TAKRemoteStatus) => {
        cb(status);
      };
      ipcRenderer.on('tak:remoteStatus', handler);
      return () => ipcRenderer.off('tak:remoteStatus', handler);
    },
    pushChatMessage: (message: TAKChannelChatMessage): Promise<void> =>
      ipcRenderer.invoke('tak:pushChatMessage', message),
    setChatChannels: (channels: TakChatChannel[]): Promise<void> =>
      ipcRenderer.invoke('tak:setChatChannels', channels),
    retireChatRooms: (rooms: string[]): Promise<void> =>
      ipcRenderer.invoke('tak:retireChatRooms', rooms),
    pushDirectMessage: (message: TAKDirectMessage): Promise<void> =>
      ipcRenderer.invoke('tak:pushDirectMessage', message),
    setDirectMessaging: (protocols: TakDmProtocol[]): Promise<void> =>
      ipcRenderer.invoke('tak:setDirectMessaging', protocols),
    dmStatus: (update: TakDmStatusUpdate): Promise<void> =>
      ipcRenderer.invoke('tak:dmStatus', update),
    setDirectPeers: (peers: TakDirectPeer[]): Promise<void> =>
      ipcRenderer.invoke('tak:setDirectPeers', peers),
    setIncidentMarkers: (markers: TakIncidentMarker[]): Promise<void> =>
      ipcRenderer.invoke('tak:setIncidentMarkers', markers),
    getStyleSettings: (): Promise<TakStyleSettings> => ipcRenderer.invoke('tak:getStyleSettings'),
    setStyleSettings: (settings: TakStyleSettings): Promise<TakStyleSettings> =>
      ipcRenderer.invoke('tak:setStyleSettings', settings),
  },

  // ─── Reticulum sidecar ───────────────────────────────────────────
  reticulum: {
    start: (opts?: ReticulumSidecarStartOptions): Promise<ReticulumSidecarStatus> =>
      ipcRenderer.invoke('reticulum:start', opts),
    stop: (): Promise<void> => ipcRenderer.invoke('reticulum:stop'),
    getStatus: (): Promise<ReticulumSidecarStatus> => ipcRenderer.invoke('reticulum:getStatus'),
    syncInterfaceIssueScope: (enabledInterfaceNames: string[]): Promise<ReticulumSidecarStatus> =>
      ipcRenderer.invoke('reticulum:syncInterfaceIssueScope', enabledInterfaceNames),
    clearInterfaceIssuesForOnlineInterfaces: (
      onlineInterfaceNames: string[],
      observedAtMs: number,
    ): Promise<ReticulumSidecarStatus> =>
      ipcRenderer.invoke(
        'reticulum:clearInterfaceIssuesForOnlineInterfaces',
        onlineInterfaceNames,
        observedAtMs,
      ),
    proxyGet: (apiPath: string): Promise<unknown> =>
      unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyGet', apiPath)),
    proxyPost: (apiPath: string, body: unknown): Promise<unknown> =>
      unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyPost', apiPath, body)),
    proxyPut: (apiPath: string, body: unknown): Promise<unknown> =>
      unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyPut', apiPath, body)),
    proxyDelete: (apiPath: string): Promise<unknown> =>
      unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyDelete', apiPath)),
    factoryReset: (): Promise<unknown> => ipcRenderer.invoke('reticulum:factoryReset'),
    readDefaultConfigFile: (): Promise<{ path: string | null; content: string | null }> =>
      ipcRenderer.invoke('reticulum:readDefaultConfigFile'),
    detectSystemInstance: (): Promise<SystemReticulumInstance> =>
      ipcRenderer.invoke('reticulum:detectSystemInstance'),
    showConfigImportDialog: (): Promise<{ path: string | null; content: string | null }> =>
      ipcRenderer.invoke('reticulum:showConfigImportDialog'),
    showIdentityImportDialog: (): Promise<ReticulumIdentityImportDialogResult> =>
      ipcRenderer.invoke('reticulum:showIdentityImportDialog'),
    showIdentityBackupImportDialog: (): Promise<ReticulumIdentityBackupImportDialogResult> =>
      ipcRenderer.invoke('reticulum:showIdentityBackupImportDialog'),
    saveIdentityExportDialog: (opts: {
      defaultPath: string;
      contentBase64: string;
    }): Promise<ReticulumIdentityExportSaveResult> =>
      ipcRenderer.invoke('reticulum:saveIdentityExportDialog', opts),
    saveBlocklistDialog: (
      hashes: string[],
    ): Promise<{ path: string | null; error: string | null }> =>
      ipcRenderer.invoke('reticulum:saveBlocklistDialog', hashes),
    openBlocklistDialog: (): Promise<{
      hashes: string[] | null;
      skipped: number;
      error: string | null;
    }> => ipcRenderer.invoke('reticulum:openBlocklistDialog'),
    showNomadContentSourceDialog: (): Promise<{ canceled: boolean; path: string | null }> =>
      ipcRenderer.invoke('reticulum:showNomadContentSourceDialog'),
    setNomadContentSource: (path: string): Promise<unknown> =>
      ipcRenderer.invoke('reticulum:setNomadContentSource', path),
    validateConfig: () => ipcRenderer.invoke('reticulum:validateConfig'),
    onEvent: (cb: (event: ReticulumSidecarEvent) => void): (() => void) => {
      const handler = (_: unknown, event: ReticulumSidecarEvent) => {
        cb(event);
      };
      ipcRenderer.on('reticulum:event', handler);
      return () => ipcRenderer.off('reticulum:event', handler);
    },
    onVoiceAudio: (cb: (event: ReticulumSidecarEvent) => void): (() => void) => {
      const handler = (_: unknown, event: ReticulumSidecarEvent) => {
        cb(event);
      };
      ipcRenderer.on('reticulum:voiceAudio', handler);
      return () => ipcRenderer.off('reticulum:voiceAudio', handler);
    },
    onStatus: (cb: (status: ReticulumSidecarStatus) => void): (() => void) => {
      const handler = (_: unknown, status: ReticulumSidecarStatus) => {
        cb(status);
      };
      ipcRenderer.on('reticulum:status', handler);
      return () => ipcRenderer.off('reticulum:status', handler);
    },
    rrcHub: {
      getStatus: () =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyGet', '/api/v1/rrc/hub/status')),
      updateConfig: (config: unknown) =>
        unwrapReticulumProxy(
          ipcRenderer.invoke('reticulum:proxyPut', '/api/v1/rrc/hub/config', config),
        ),
      setEnabled: (enabled: boolean) =>
        unwrapReticulumProxy(
          ipcRenderer.invoke('reticulum:proxyPut', '/api/v1/rrc/hub/enabled', { enabled }),
        ),
      announceNow: () =>
        unwrapReticulumProxy(
          ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/rrc/hub/announce', {}),
        ),
      regenerateIdentity: () =>
        unwrapReticulumProxy(
          ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/rrc/hub/identity/regenerate', {}),
        ),
      listRooms: () =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyGet', '/api/v1/rrc/hub/rooms')),
      upsertRoom: (room: unknown) =>
        unwrapReticulumProxy(
          ipcRenderer.invoke('reticulum:proxyPut', '/api/v1/rrc/hub/rooms', room),
        ),
      deleteRoom: (name: string) =>
        unwrapReticulumProxy(
          ipcRenderer.invoke(
            'reticulum:proxyDelete',
            `/api/v1/rrc/hub/rooms?name=${encodeURIComponent(name)}`,
          ),
        ),
      listPeople: (query: string) =>
        unwrapReticulumProxy(
          ipcRenderer.invoke(
            'reticulum:proxyGet',
            `/api/v1/rrc/hub/people?q=${encodeURIComponent(query)}`,
          ),
        ),
      listBans: () =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyGet', '/api/v1/rrc/hub/bans')),
      listAudit: () =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyGet', '/api/v1/rrc/hub/audit')),
      clearAudit: () =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyDelete', '/api/v1/rrc/hub/audit')),
      moderate: (request: unknown) =>
        unwrapReticulumProxy(
          ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/rrc/hub/moderate', request),
        ),
    },
    rrc: {
      listHubs: () =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyGet', '/api/v1/rrc/hubs')),
      upsertHub: (opts: { dest_hash: string; label?: string; favorited?: boolean }) =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/rrc/hubs', opts)),
      setFavorite: (destHash: string, favorited: boolean) =>
        unwrapReticulumProxy(
          ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/rrc/hubs/favorite', {
            dest_hash: destHash,
            favorited,
          }),
        ),
      connect: (opts: { dest_hash: string; nickname?: string }) =>
        unwrapReticulumProxy(
          ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/rrc/connect', opts),
        ),
      disconnect: (opts?: { dest_hash?: string }) =>
        unwrapReticulumProxy(
          ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/rrc/disconnect', opts ?? {}),
        ),
      getStatus: () =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyGet', '/api/v1/rrc/status')),
      join: (opts: { hub_dest_hash: string; room: string; key?: string }) =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/rrc/join', opts)),
      part: (opts: { hub_dest_hash: string; room: string }) =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/rrc/part', opts)),
      send: (opts: {
        hub_dest_hash: string;
        room?: string;
        body: string;
        type?: string;
        dst_hash?: string;
        react_to?: string;
        react_op?: 0 | 1;
      }) =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/rrc/send', opts)),
      setNickname: (opts: { nickname: string; hub_dest_hash?: string }) =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/rrc/nick', opts)),
      getRooms: (hubDestHash?: string) => {
        const q = hubDestHash?.trim()
          ? `?hub_dest_hash=${encodeURIComponent(hubDestHash.trim().toLowerCase())}`
          : '';
        return unwrapReticulumProxy(
          ipcRenderer.invoke('reticulum:proxyGet', `/api/v1/rrc/rooms${q}`),
        );
      },
    },
    rnsh: {
      connect: (opts: { destination_hash: string }) =>
        unwrapReticulumProxy(
          ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/rnsh/connect', opts),
        ),
      input: (opts: { session_id: string; data: string; encoding?: 'base64' }) =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/rnsh/input', opts)),
      resize: (opts: { session_id: string; rows?: number; cols?: number }) =>
        unwrapReticulumProxy(
          ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/rnsh/resize', opts),
        ),
      disconnect: (opts: { session_id: string }) =>
        unwrapReticulumProxy(
          ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/rnsh/disconnect', opts),
        ),
      getStatus: () =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyGet', '/api/v1/rnsh/status')),
    },
    voice: {
      getStatus: () =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyGet', '/api/v1/voice/status')),
      call: (opts: { identity_hash: string }) =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/voice/call', opts)),
      answer: () =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/voice/answer', {})),
      reject: () =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/voice/reject', {})),
      hangup: () =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/voice/hangup', {})),
      mute: (opts: { muted: boolean }) =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/voice/mute', opts)),
      sendAudio: (opts: { profile?: number; channels: number; samples_b64: string }) =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:voiceSendAudio', opts)),
    },
    voiceMemo: {
      start: () => unwrapReticulumProxy(ipcRenderer.invoke('reticulum:voiceMemoStart', {})),
      sendAudio: (opts: { session_id: string; channels: 1; samples_b64: string }) =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:voiceMemoSendAudio', opts)),
      stop: (opts: { session_id: string }) =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:voiceMemoStop', opts)),
      cancel: (opts: { session_id: string }) =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:voiceMemoCancel', opts)),
    },
    /** LRGP games — dedicated IPC (blocked on generic proxy). */
    games: {
      getStatus: () => unwrapReticulumProxy(ipcRenderer.invoke('reticulum:gamesStatus')),
      listApps: () => unwrapReticulumProxy(ipcRenderer.invoke('reticulum:gamesApps')),
      listSessions: (peer?: string) =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:gamesSessions', peer)),
      getSession: (sessionId: string) =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:gamesSessionDetail', sessionId)),
      sendAction: (opts: {
        dest_hash: string;
        app_id: string;
        command: string;
        session_id?: string;
        payload?: Record<string, unknown>;
        delivery_method?: string;
      }) => unwrapReticulumProxy(ipcRenderer.invoke('reticulum:gamesAction', opts)),
      resend: (sessionId: string) =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:gamesResend', sessionId)),
      markRead: (sessionId: string) =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:gamesMarkRead', sessionId)),
      deleteSession: (sessionId: string) =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:gamesDeleteSession', sessionId)),
    },
    rncp: {
      send: (opts: { destination_hash: string; path: string }) =>
        ipcRenderer.invoke('reticulum:rncpSend', opts),
      fetch: (opts: { destination_hash: string; remote_path: string; save_path?: string }) =>
        ipcRenderer.invoke('reticulum:rncpFetch', opts),
      cancel: (opts: { transfer_id: string }) =>
        unwrapReticulumProxy(
          ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/rncp/cancel', opts),
        ),
      accept: (opts: { transfer_id: string }) =>
        unwrapReticulumProxy(
          ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/rncp/accept', opts),
        ),
      reject: (opts: { transfer_id: string }) =>
        unwrapReticulumProxy(
          ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/rncp/reject', opts),
        ),
      getStatus: () =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyGet', '/api/v1/rncp/status')),
      getListener: () =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyGet', '/api/v1/rncp/listener')),
      setListener: (opts: {
        enabled: boolean;
        save_dir?: string;
        allow_fetch?: boolean;
        fetch_jail?: string;
        overwrite?: boolean;
        allowed?: string[];
        blocked?: string[];
      }) => ipcRenderer.invoke('reticulum:setRncpListener', opts),
      announce: (): Promise<{ ok: boolean; error?: string }> =>
        unwrapReticulumProxy(
          ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/rncp/announce', {}),
        ),
      showOpenFileDialog: (): Promise<{ canceled: boolean; path: string | null }> =>
        ipcRenderer.invoke('reticulum:showRncpOpenFileDialog'),
      showSaveDirectoryDialog: (): Promise<{ canceled: boolean; path: string | null }> =>
        ipcRenderer.invoke('reticulum:showRncpSaveDirectoryDialog'),
      revealInFolder: (path: string): Promise<{ ok: boolean; error?: string }> =>
        ipcRenderer.invoke('reticulum:revealInFolder', path),
    },
    rngit: {
      chooseCloneParent: (): Promise<{ canceled: boolean; path: string | null }> =>
        ipcRenderer.invoke('reticulum:rngitChooseCloneParent'),
      clone: (opts: { url: string; parent_dir: string; name?: string }) =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:rngitClone', opts)),
      startJob: (opts: { kind: 'update' | 'push_all'; [key: string]: unknown }) =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:rngitJob', opts)),
      chooseDownloadDir: (): Promise<{ canceled: boolean; path: string | null }> =>
        ipcRenderer.invoke('reticulum:rngitChooseDownloadDir'),
      downloadRelease: (opts: {
        url: string;
        tag: string;
        artifact: string;
        dest_dir: string;
        expected_signer?: string;
      }) => unwrapReticulumProxy(ipcRenderer.invoke('reticulum:rngitDownloadRelease', opts)),
      chooseHostContentSource: (): Promise<{ canceled: boolean; path: string | null }> =>
        ipcRenderer.invoke('reticulum:rngitChooseHostContentSource'),
      setHostContentSource: (path: string) =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:rngitSetHostContentSource', path)),
      revealPath: (path: string): Promise<{ ok: boolean; error?: string }> =>
        ipcRenderer.invoke('reticulum:rngitRevealPath', path),
    },
    remote: {
      pathCapability: (opts: { destination_hash: string }) =>
        unwrapReticulumProxy(
          ipcRenderer.invoke('reticulum:proxyPost', '/api/v1/remote/path-capability', opts),
        ),
      getIdentity: () =>
        unwrapReticulumProxy(ipcRenderer.invoke('reticulum:proxyGet', '/api/v1/remote/identity')),
    },
  },

  // ─── Quantlinks integration ──────────────────────────────────────
  quantlinks: {
    status: (): Promise<QuantlinksStatus> => ipcRenderer.invoke('quantlinks:status'),
    chooseNodeStateDir: (): Promise<{ selected: boolean }> =>
      ipcRenderer.invoke('quantlinks:chooseNodeStateDir'),
    pairingBegin: (label?: string): Promise<QuantlinksPairingInfo> =>
      ipcRenderer.invoke('quantlinks:pairingBegin', label),
    remotePairingBegin: (invitation: QuantlinksRemoteInvitation): Promise<QuantlinksPairingInfo> =>
      ipcRenderer.invoke('quantlinks:remotePairingBegin', invitation),
    pairingPoll: (): Promise<QuantlinksPairingPollResult> =>
      ipcRenderer.invoke('quantlinks:pairingPoll'),
    listResources: (kind: string): Promise<{ resources: QuantlinksResourceSnapshot[] }> =>
      ipcRenderer.invoke('quantlinks:listResources', kind),
    applyChange: (request: {
      resource: string;
      expectedRevision: number;
      set: Record<string, unknown>;
    }): Promise<{ outcome: unknown }> => ipcRenderer.invoke('quantlinks:applyChange', request),
    listObjects: (mailbox: string): Promise<{ objects: QuantlinksObjectSummary[] }> =>
      ipcRenderer.invoke('quantlinks:listObjects', mailbox),
    downloadSave: (request: {
      mailbox: string;
      objectId: number[];
      offset?: number;
      length?: number;
    }): Promise<{ saved: boolean; destination?: string; filename?: string }> =>
      ipcRenderer.invoke('quantlinks:downloadSave', request),
  },

  // ─── Reticulum identity vault ────────────────────────────────────
  vault: {
    setPasscode: (passcode: string, secret: string) =>
      ipcRenderer.invoke('vault:setPasscode', passcode, secret),
    unlock: (passcode: string) => ipcRenderer.invoke('vault:unlock', passcode),
    lock: () => ipcRenderer.invoke('vault:lock'),
    status: () => ipcRenderer.invoke('vault:status'),
  },

  geo: {
    resolvePlace: (request: GeoResolvePlaceRequest) =>
      ipcRenderer.invoke('geo:resolvePlace', request) as Promise<GeoResolvedPlace | null>,
    locatePoint: (request: GeoLocatePointRequest) =>
      ipcRenderer.invoke('geo:locatePoint', request) as Promise<GeoLocatedPlace | null>,
    boundaryPacks: {
      list: () => ipcRenderer.invoke('geo:boundary-pack-list') as Promise<BoundaryPackInfo[]>,
      pick: () => ipcRenderer.invoke('geo:boundary-pack-pick') as Promise<BoundaryPackPickResult>,
      import: (request: ImportBoundaryPackRequest) =>
        ipcRenderer.invoke('geo:boundary-pack-import', request) as Promise<BoundaryPackInfo>,
      remove: (id: string) =>
        ipcRenderer.invoke('geo:boundary-pack-remove', id) as Promise<{ ok: boolean }>,
    },
  },

  weather: {
    pointForecast: (request: WeatherPointRequest) =>
      ipcRenderer.invoke('weather:pointForecast', request) as Promise<
        WeatherResult<WeatherPointForecast>
      >,
    grid: (request: WeatherGridRequest) =>
      ipcRenderer.invoke('weather:grid', request) as Promise<WeatherResult<WeatherGrid>>,
    radarFrames: (request: WeatherRadarFramesRequest) =>
      ipcRenderer.invoke('weather:radarFrames', request) as Promise<WeatherResult<RadarFrames>>,
    clearMemoryCache: () => ipcRenderer.invoke('weather:clearMemoryCache') as Promise<{ ok: true }>,
  },

  elevation: {
    sampleProfile: (request: ElevationProfileRequest) =>
      ipcRenderer.invoke('elevation:sampleProfile', request) as Promise<
        ElevationResult<ElevationProfileResult>
      >,
    estimateHgt: (request: ElevationHgtEstimateRequest) =>
      ipcRenderer.invoke('elevation:estimateHgt', request) as Promise<
        ElevationResult<ElevationHgtEstimate>
      >,
    downloadHgt: (request: ElevationHgtEstimateRequest & { jobId?: string }) =>
      ipcRenderer.invoke('elevation:downloadHgt', request) as Promise<
        ElevationResult<{ completed: number; failed: number }>
      >,
    cancelHgtDownload: (jobId: string) =>
      ipcRenderer.invoke('elevation:cancelHgtDownload', jobId) as Promise<{ ok: boolean }>,
    cacheStats: () => ipcRenderer.invoke('elevation:cacheStats') as Promise<ElevationCacheStats>,
    clearCache: () => ipcRenderer.invoke('elevation:clearCache') as Promise<{ ok: true }>,
    onHgtProgress: (cb: (progress: ElevationHgtProgress) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: ElevationHgtProgress) => {
        cb(progress);
      };
      ipcRenderer.on('elevation:hgtProgress', handler);
      return () => {
        ipcRenderer.removeListener('elevation:hgtProgress', handler);
      };
    },
  },

  // ─── Chat export ─────────────────────────────────────────────────
  gps: {
    exportGpx: (opts?: { nodeId?: number; sinceMs?: number }) =>
      ipcRenderer.invoke('gps:exportGpx', opts ?? {}) as Promise<{
        success: boolean;
        path?: string;
        reason?: 'empty' | 'cancelled' | 'no_db' | 'no_window';
      }>,
  },
  mecp: {
    appendReceived: (entry: unknown) =>
      ipcRenderer.invoke('mecp:appendReceived', entry) as Promise<{ ok: true }>,
    exportReceivedLog: () =>
      ipcRenderer.invoke('mecp:exportReceivedLog') as Promise<{
        success: boolean;
        path?: string;
        reason?: 'empty' | 'cancelled' | 'error';
      }>,
  },

  chat: {
    export: (messages: unknown[]) =>
      ipcRenderer.invoke('chat:export', messages) as Promise<{ success: boolean; path?: string }>,
    exportHistory: (request: unknown) =>
      ipcRenderer.invoke('chat:exportHistory', request) as Promise<{
        success: boolean;
        path?: string;
        count?: number;
        reason?: 'cancelled' | 'empty';
      }>,
    saveReticulumAttachment: (opts: {
      fileName: string;
      mimeType?: string;
      dataBase64: string;
      promptSave?: boolean;
    }) =>
      ipcRenderer.invoke('chat:saveReticulumAttachment', opts) as Promise<{
        success: boolean;
        path?: string;
      }>,
    showItemInFolder: (filePath: string) =>
      ipcRenderer.invoke('chat:showItemInFolder', filePath) as Promise<{ ok: boolean }>,
    readReticulumAttachmentAsDataUrl: (opts: ReadReticulumAttachmentAsDataUrlOpts) =>
      ipcRenderer.invoke(
        'chat:readReticulumAttachmentAsDataUrl',
        opts,
      ) as Promise<ReadReticulumAttachmentAsDataUrlResult>,
    readReticulumAttachmentBytes: (filePath: string) =>
      ipcRenderer.invoke(
        'chat:readReticulumAttachmentBytes',
        filePath,
      ) as Promise<ReadReticulumAttachmentBytesResult>,
    linkPreview: {
      fetch: (url: string) =>
        ipcRenderer.invoke('chat:fetchLinkPreview', url) as Promise<{
          title: string;
          description?: string;
          image?: string;
          kind?: 'image';
        } | null>,
    },
    outbox: {
      list: (protocol: string) =>
        ipcRenderer.invoke('chat:outbox:list', protocol) as Promise<OutboxEntry[]>,
      add: (entry: OutboxEntryInput) =>
        ipcRenderer.invoke('chat:outbox:add', entry) as Promise<OutboxEntry>,
      updateStatus: (
        id: number,
        status: OutboxStatus,
        error?: string,
        nextRetryAt?: number,
        attemptCount?: number,
      ) =>
        ipcRenderer.invoke(
          'chat:outbox:updateStatus',
          id,
          status,
          error,
          nextRetryAt,
          attemptCount,
        ),
      remove: (id: number) => ipcRenderer.invoke('chat:outbox:remove', id),
    },
  },

  meshtasticXmodem: {
    pickUploadFile: () =>
      ipcRenderer.invoke('meshtastic:xmodemPickUpload') as Promise<{
        filename: string;
        data: Uint8Array;
      } | null>,
    saveDownloadFile: (filename: string, data: Uint8Array) =>
      ipcRenderer.invoke('meshtastic:xmodemSaveDownload', filename, data) as Promise<{
        success: boolean;
        path?: string;
      }>,
  },

  flasher: {
    saveFirmwareBackup: (filename: string, data: Uint8Array) =>
      ipcRenderer.invoke(
        'flasher:saveFirmwareBackup',
        filename,
        data,
      ) as Promise<FirmwareBackupSaveResult>,
  },

  // ─── Support / bug-report bundles ────────────────────────────────
  support: {
    exportBundle: (mode: 'github' | 'developer', debugSnapshotJson: string) =>
      ipcRenderer.invoke('support:exportBundle', mode, debugSnapshotJson),
  },

  deepLink: {
    onOpenUrl: (cb: (url: string) => void) => {
      const handler = (_: unknown, url: string) => {
        if (typeof url === 'string') cb(url);
      };
      ipcRenderer.on('mesh-client:openUrl', handler);
      return () => ipcRenderer.off('mesh-client:openUrl', handler);
    },
  },

  // ─── Log panel ───────────────────────────────────────────────────
  log: {
    getPath: (): Promise<string> => ipcRenderer.invoke('log:getPath'),
    getRecentLines: (): Promise<{ ts: number; level: string; source: string; message: string }[]> =>
      ipcRenderer.invoke('log:getRecentLines'),
    getBackupLogSummary: (
      protocol: string,
    ): Promise<{ errors: number; warnings: number; mcLSamples: string[] }> =>
      ipcRenderer.invoke('log:getBackupLogSummary', protocol),
    clear: () => ipcRenderer.invoke('log:clear'),
    export: (): Promise<string | null> => ipcRenderer.invoke('log:export'),
    onLine: (
      cb: (entry: { ts: number; level: string; source: string; message: string }) => void,
    ) => {
      const handler = (
        _: unknown,
        entry: { ts: number; level: string; source: string; message: string },
      ) => {
        cb(entry);
      };
      ipcRenderer.on('log:line', handler);
      return () => ipcRenderer.off('log:line', handler);
    },
    isVerboseEnabled: (): Promise<boolean> => ipcRenderer.invoke('log:isVerboseEnabled'),
    startConnectionDebugCapture: (durationMs?: number): Promise<ConnectionDebugCaptureStatus> =>
      ipcRenderer.invoke('log:startConnectionDebugCapture', durationMs),
    getConnectionDebugCaptureStatus: (): Promise<ConnectionDebugCaptureStatus> =>
      ipcRenderer.invoke('log:getConnectionDebugCaptureStatus'),
    setLineInterest: (delta: 1 | -1): Promise<number> =>
      ipcRenderer.invoke('log:setLineInterest', delta),
    onVerboseChanged: (cb: (enabled: boolean) => void) => {
      const handler = (_: unknown, payload: { enabled?: boolean }) => {
        cb(payload?.enabled === true);
      };
      ipcRenderer.on('log:verboseChanged', handler);
      return () => ipcRenderer.off('log:verboseChanged', handler);
    },
    logDeviceConnection: (detail: string) => ipcRenderer.invoke('log:device-connection', detail),
  },

  // ─── Hobbyist gaps pack (handlers filled by feature workstreams) ─
  meshProfiles: {
    list: () => ipcRenderer.invoke('meshProfile:list'),
    create: (name: string, notes?: string) => ipcRenderer.invoke('meshProfile:create', name, notes),
    rename: (id: string, name: string) => ipcRenderer.invoke('meshProfile:rename', id, name),
    archive: (id: string) => ipcRenderer.invoke('meshProfile:archive', id),
    setActive: (id: string | null) => ipcRenderer.invoke('meshProfile:setActive', id),
  },
  deviceBackup: {
    exportDialog: (payload) => ipcRenderer.invoke('deviceBackup:exportDialog', payload),
    importDialog: () => ipcRenderer.invoke('deviceBackup:importDialog'),
  },
  localApi: {
    getStatus: () => ipcRenderer.invoke('localApi:getStatus'),
    setEnabled: (enabled: boolean) => ipcRenderer.invoke('localApi:setEnabled', enabled),
    setAuthEnabled: (enabled: boolean) => ipcRenderer.invoke('localApi:setAuthEnabled', enabled),
    setCredentials: (creds: { userId: string; password: string }) =>
      ipcRenderer.invoke('localApi:setCredentials', creds),
    forgetCredentials: () => ipcRenderer.invoke('localApi:forgetCredentials'),
    getListenInfo: () => ipcRenderer.invoke('localApi:getListenInfo'),
    onStatus: (listener) => {
      const channel = 'localApi:status';
      const handler = (_event: Electron.IpcRendererEvent, status: LocalApiStatus) => {
        listener(status);
      };
      ipcRenderer.on(channel, handler);
      return () => {
        ipcRenderer.removeListener(channel, handler);
      };
    },
    onSendRequest: (listener) => {
      const channel = 'localApi:bridgeSendRequest';
      const handler = (
        _event: Electron.IpcRendererEvent,
        payload: { id: string; body: LocalApiSendBody },
      ) => {
        listener(payload);
      };
      ipcRenderer.on(channel, handler);
      return () => {
        ipcRenderer.removeListener(channel, handler);
      };
    },
    respondSend: (id, result) => {
      ipcRenderer.send('localApi:bridgeSendResponse', id, result);
    },
    publishEvents: (events: LocalApiRendererEvent[]) => {
      ipcRenderer.send('localApi:bridgePublishEvents', events);
    },
    reportIdentities: (identities: LocalApiIdentityDescriptor[]) => {
      ipcRenderer.send('localApi:bridgeIdentities', identities);
    },
    reportFocus: (focus) => {
      ipcRenderer.send('localApi:bridgeFocus', focus);
    },
  },
  wardrive: {
    start: (opts?: { label?: string; identityId?: string }) =>
      ipcRenderer.invoke('wardrive:start', opts),
    stop: () => ipcRenderer.invoke('wardrive:stop'),
    list: () => ipcRenderer.invoke('wardrive:list'),
    getActive: () => ipcRenderer.invoke('wardrive:getActive'),
    getTrack: (sessionId: string) => ipcRenderer.invoke('wardrive:getTrack', sessionId),
    recordPoint: (input: {
      sessionId: string;
      point: {
        recordedAt: number;
        lat: number;
        lon: number;
        altM?: number | null;
        accuracyM?: number | null;
      };
    }) => ipcRenderer.invoke('wardrive:recordPoint', input),
    recordPacket: (input: {
      sessionId: string;
      recordedAt: number;
      protocol: string;
      source: 'rf' | 'mqtt';
      lat?: number | null;
      lon?: number | null;
      portLabel?: string;
      fromNodeId?: number | null;
      snr?: number | null;
      rssi?: number | null;
      packetId?: number | null;
      hopsAway?: number | null;
      payloadPreview?: string;
    }) => ipcRenderer.invoke('wardrive:recordPacket', input),
    export: (sessionId: string, format: 'gpx' | 'geojson' | 'csv' | 'zip') =>
      ipcRenderer.invoke('wardrive:export', sessionId, format),
    clearAll: () => ipcRenderer.invoke('wardrive:clearAll'),
  },
} satisfies ElectronAPI);
