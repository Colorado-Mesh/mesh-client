// Single source of truth for the Electron context bridge API surface.
import type { MeshNode, MQTTSettings, MQTTStatus } from '../renderer/lib/types';
import type { AiAPI } from './ai-types';
import type {
  AppDataCleanupCategoryId,
  AppDataCleanupResult,
  AppDataCleanupSummary,
} from './appDataCleanup';
import type { BeaconFeedApi } from './beacon';
import type { ConnectionDebugCaptureStatus } from './connectionDebugCapture';
import type { ConnectionPreflightApi } from './connectionPreflight';
import type {
  DeviceBackupExportDialogResult,
  DeviceBackupExportRequest,
  DeviceBackupImportDialogResult,
} from './deviceBackupTypes';
import type {
  ElevationCacheStats,
  ElevationHgtEstimate,
  ElevationHgtEstimateRequest,
  ElevationHgtProgress,
  ElevationProfileRequest,
  ElevationProfileResult,
  ElevationResult,
} from './elevation/types';
import type {
  EnvironmentReading,
  EnvironmentTelemetryRow,
  EnvironmentTelemetrySource,
} from './environmentTelemetry';
import type { FirmwareBackupSaveResult } from './firmwareBackup';
import type {
  GamesActionRequest,
  GamesActionResult,
  GamesAppManifest,
  GamesListSessionsResponse,
  GamesOkResponse,
  GamesSessionDetailResponse,
  GamesStatusResponse,
} from './games-types';
import type {
  BoundaryPackInfo,
  BoundaryPackPickResult,
  GeoLocatedPlace,
  GeoLocatePointRequest,
  GeoResolvedPlace,
  GeoResolvePlaceRequest,
  ImportBoundaryPackRequest,
} from './geoPlace';
import type { HeapSnapshotResult } from './heapSnapshot';
import type {
  LocalApiCredentialsInput,
  LocalApiFocus,
  LocalApiIdentityDescriptor,
  LocalApiListenInfo,
  LocalApiRendererEvent,
  LocalApiSendBody,
  LocalApiStatus,
  MeshProfileId,
  MeshProfileRecord,
  WardriveSessionSummary,
} from './hobbyistGapsContracts';
import type { IncidentSnapshot } from './incidentTypes';
import type { LiveMapWindowApi } from './liveMapWindow';
import type { MapOverlayImportResult } from './mapOverlays/types';
import type {
  MeshcoreMqttConnectionRole,
  MeshcoreMqttTokenRefreshEvent,
} from './meshcoreMqttConnections';
import type { MeshcoreObserverConfig, MeshcoreObserverState } from './meshcoreObserver';
import type { MeshProtocol } from './meshProtocol';
import type { MeshtasticWaypointInput } from './meshtasticMqttWaypoint';
import type { MqttLinkStatsSnapshot } from './mqttLinkStats';
import type { NotificationSoundsApi } from './notificationSounds';
import type { MapSourceId } from './offlineMaps/basemapRegistry';
import type {
  AddXyzSourceRequest,
  CustomMapSourceInfo,
  CustomMapSourceResult,
  ImportMbtilesRequest,
  ImportPmtilesRequest,
  MbtilesPickResult,
  PmtilesPickResult,
  SetAllowOfflineDownloadRequest,
} from './offlineMaps/customMapSources';
import type {
  QuantlinksObjectSummary,
  QuantlinksPairingInfo,
  QuantlinksPairingPollResult,
  QuantlinksProtectionMode,
  QuantlinksRemoteInvitation,
  QuantlinksResourceSnapshot,
  QuantlinksStatus,
} from './quantlinks-types';
import type { LinkTestRun, RadioHealthSample } from './radioHealth';
import type { ReachCheckApi } from './reachCheck';
import type {
  PathCapability,
  RemoteAddressBookRow,
  RemoteFileDialogResult,
  RemoteIdentityResponse,
  RemoteInboundPolicyRow,
  RemoteOkResponse,
  RemotePathCapabilityRequest,
  RncpFetchRequest,
  RncpListenerRequest,
  RncpListenerStatus,
  RncpSendRequest,
  RncpSendResponse,
  RncpStatusResponse,
  RncpTransferIdRequest,
  RnshConnectRequest,
  RnshConnectResponse,
  RnshDisconnectRequest,
  RnshInputRequest,
  RnshResizeRequest,
  RnshStatusResponse,
  UpsertRemoteAddressRequest,
  UpsertRemoteInboundPolicyRequest,
} from './remote-types';
import type { RendererMemoryAutoSamplePayload } from './rendererMemoryAutoSample';
import type {
  ReticulumConfigValidateResult,
  ReticulumSidecarEvent,
  ReticulumSidecarStartOptions,
  ReticulumSidecarStatus,
  SystemReticulumInstance,
} from './reticulum-types';
import type {
  VoiceMemoAudioRequest,
  VoiceMemoOkResponse,
  VoiceMemoSessionRequest,
  VoiceMemoStartResponse,
} from './reticulum-voice-memo-types';
import type {
  RrcConnectRequest,
  RrcDisconnectRequest,
  RrcHubInfo,
  RrcJoinRequest,
  RrcMultiSessionSnapshot,
  RrcPartRequest,
  RrcSendRequest,
  RrcSendResponse,
  RrcSessionSnapshot,
  RrcSetNicknameRequest,
  RrcUpsertHubRequest,
} from './rrc-types';
import type {
  RrcHubAuditResponse,
  RrcHubBansResponse,
  RrcHubConfig,
  RrcHubModerationRequest,
  RrcHubModerationResponse,
  RrcHubPeopleResponse,
  RrcHubRoomRow,
  RrcHubRoomsResponse,
  RrcHubStatusResponse,
} from './rrcHub-types';
import type { SatellitePanelApi } from './satellitePanel';
import type {
  ScheduledBroadcastInput,
  ScheduledBroadcastLastResult,
  ScheduledBroadcastRow,
} from './scheduledBroadcastTypes';
import type { ServiceAnnouncementFetchResult } from './serviceAnnouncementFeed';
import type { SupportBundleMode } from './support-bundle.types';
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
} from './tak-types';
import type {
  TeamMember,
  TeamMemberInput,
  TeamMemberLinkInput,
  TeamMemberLinkRosterInput,
} from './teamRosterTypes';
import type { TranslationAPI } from './translation-types';
import type { UpdateErrorPayload } from './updateManifestProtocol';
import type {
  VoiceAudioRequest,
  VoiceCallRequest,
  VoiceMuteRequest,
  VoiceOkResponse,
  VoiceStatusResponse,
} from './voice-types';
import type {
  WadameshWebSettingsAuthResult,
  WadameshWebSettingsRequest,
  WadameshWebSettingsResponse,
} from './wadameshWebSettings';
import type {
  RadarFrames,
  WeatherGrid,
  WeatherGridRequest,
  WeatherPointForecast,
  WeatherPointRequest,
  WeatherRadarFramesRequest,
  WeatherResult,
} from './weather/types';

export type { MeshProtocol, SupportBundleMode };

export type { MeshNode, MQTTSettings, MQTTStatus };

export interface IdentityVaultStatus {
  configured: boolean;
  unlocked: boolean;
}

export interface IdentityVaultActionResult {
  ok: boolean;
  error?: string;
}

export interface ReticulumIdentityImportDialogResult {
  path: string | null;
  contentBase64: string | null;
  byteLength: number | null;
  error: 'invalid_private_key_length' | 'read_failed' | null;
}

export interface ReticulumIdentityBackupImportDialogResult {
  path: string | null;
  contentText: string | null;
  error: 'read_failed' | 'too_large' | null;
}

export interface ReticulumIdentityExportSaveResult {
  path: string | null;
  error: 'write_failed' | 'invalid_opts' | 'content_too_large' | null;
}
//
// Rules for maintaining this file:
// - Every method here must have a matching ipcMain.handle/on in src/main/**
//   (index.ts plus namespaced modules under src/main/ipc/, and a few sibling files).
//   `pnpm run check:ipc-contract` (scripts/check-ipc-contract.mjs) enforces preload↔main
//   channel alignment.
// - Every method here must be present in the mock in src/renderer/vitest.setup.ts
// - The preload (src/preload/index.ts) annotates its exposeInMainWorld call with `satisfies ElectronAPI`
//
// When AI assistants modify the preload or main process, TypeScript will catch any drift
// at the `typecheck` step in .githooks/pre-commit.

// ─── Database types ───────────────────────────────────────────────────────────

import type { MeshBeaconMessageMeta } from './meshBeaconMessage';

export interface DbPruneResult {
  changes: number;
}

/** Distinct DM peer row from `db:list*DmPeers` (History tab). */
export interface DmPeerRow {
  node_id: number;
  last_message_at: number;
}

export interface SavedMessage {
  id: number;
  sender_id: number;
  sender_name: string;
  payload: string;
  channel: number;
  timestamp: number;
  packetId: number | null;
  status: string;
  error: string | null;
  emoji: number | null;
  replyId: number | null;
  to: number | undefined;
  mqttStatus: string | null;
  receivedVia: string | null;
  viaStoreForward?: boolean;
  rxHops?: number | null;
  /** Radio that stored the row (null for pre-scoping history). */
  radioNodeId?: number | null;
  /** Channel identity key (`channelIdentityKey.ts`); null for DMs or unkeyed history. */
  channelKey?: string | null;
  /** First local receipt in ms (`chatReceivedAt.ts`); null for rows saved before it was kept. */
  receivedAt?: number | null;
  /** Meshtastic Mesh Beacon annotation; absent for ordinary rows. */
  meshBeacon?: MeshBeaconMessageMeta | null;
  /** True when this app originated the outbound message. */
  localOutbound?: boolean | null;
}

export interface SavedNode {
  node_id: number;
  long_name: string | null;
  short_name: string | null;
  hw_model: string | null;
  snr: number | null;
  rssi: number | null;
  battery: number | null;
  last_heard: number | null;
  latitude: number | null;
  longitude: number | null;
  role: string | null;
  hops_away: number | null;
  via_mqtt: number | null;
  voltage: number | null;
  channel_utilization: number | null;
  air_util_tx: number | null;
  altitude: number | null;
  favorited: number;
  source: string;
  num_packets_rx_bad: number | null;
  num_rx_dupe: number | null;
  num_packets_rx: number | null;
  num_packets_tx: number | null;
  hops: number | null;
  path: string | null;
  /** Meshtastic PKC public key (64 lowercase hex); absent on rows saved before it was stored. */
  public_key?: string | null;
}

/** Result of `db:migrateMeshtasticNodeNum` (node renumbered with the same public key). */
export interface MigrateMeshtasticNodeNumResult {
  migrated: boolean;
  messagesUpdated: number;
  /** True only when this call retired the shared old node row. */
  retiredSharedNode?: boolean;
}

// ─── Shared sub-types ─────────────────────────────────────────────────────────

/** Payload for main → renderer `update:checking` (footer progress + menu completion toasts). */
export interface UpdateCheckingPayload {
  notifyOnSettled?: boolean;
}

export interface GattBleDevice {
  deviceId: string;
  deviceName: string;
  /** Advertised / last-seen BLE RSSI in dBm; null when unavailable from the native adapter. */
  rssi?: number | null;
  /**
   * Hardware BLE MAC when the OS exposes one.
   * On macOS this is typically empty until after a prior GATT connect (CoreBluetoothCache).
   */
  address?: string | null;
}

export type GattBleSessionId = MeshProtocol;
export type GattBleConnectResult = { ok: true } | { ok: false; error: string; code?: string };
/** Windows in-app pairing (`code: 'unsupported'` on other platforms). */
export type GattBlePairStateResult =
  { ok: true; paired: boolean } | { ok: false; code: string; error: string };
export type GattBlePairResult = { ok: true } | { ok: false; code: string; error: string };

/** Host↔radio BLE RSSI while GATT is connected. */
export interface GattBleLinkRssiPayload {
  sessionId: GattBleSessionId;
  /** RSSI in dBm; null when the last poll failed or returned non-finite. */
  rssi: number | null;
}

export interface GattBleIssuePayload {
  sessionId?: GattBleSessionId;
  code: string;
  message: string;
}

export interface SerialPort {
  portId: string;
  displayName: string;
  portName: string;
  vendorId?: string;
  productId?: string;
}

export interface ContactGroup {
  group_id: number;
  name: string;
  member_count: number;
}

/** Aggregate-only warning/error summary of the rotated backup log (no raw messages). */
export interface BackupLogSummary {
  errors: number;
  warnings: number;
  mcLSamples: string[];
}

export interface LogEntry {
  ts: number;
  level: string;
  source: string;
  message: string;
  /**
   * Owning radio stack. Absent means shared/app-wide (shown in every tab).
   * Stamped in the main process; persisted as `proto=<value>` in the log file.
   */
  protocol?: MeshProtocol;
}

export interface ChatExportMessage {
  timestamp: number;
  sender_name: string;
  payload: string;
  channel: number;
  to?: number;
}

export type ChatHistoryScope =
  | { kind: 'all' }
  | { kind: 'channel'; channel: number }
  | { kind: 'dm'; peerNodeId?: number; peerHash?: string; peerCallsign?: string };

export interface ChatHistoryExportRequest {
  protocol: MeshProtocol;
  identityId: string;
  scope?: ChatHistoryScope;
  format?: 'txt' | 'jsonl' | 'csv';
  fromTs?: number;
  toTs?: number;
}

export interface ChatHistoryExportResult {
  success: boolean;
  path?: string;
  count?: number;
  reason?: 'cancelled' | 'empty' | 'limit';
}

/** IPC request for `chat:readReticulumAttachmentAsDataUrl`. */
export interface ReadReticulumAttachmentAsDataUrlOpts {
  filePath: string;
  mimeType?: string;
}

/** IPC response for `chat:readReticulumAttachmentAsDataUrl`. */
export interface ReadReticulumAttachmentAsDataUrlResult {
  dataUrl: string | null;
}

/**
 * IPC response for `chat:readReticulumAttachmentBytes`.
 * Used to read a jailed OggS audio file (≤256 KiB).
 */
export interface ReadReticulumAttachmentBytesResult {
  /** Base64-encoded file contents, or null on failure / out-of-jail / rate-limit. */
  dataBase64: string | null;
}

export type OutboxStatus = 'queued' | 'sending' | 'blocked' | 'failed';

export interface OutboxEntry {
  id: number;
  protocol: string;
  viewKey: string;
  channel: number;
  toNode: number | null;
  payload: string;
  replyId: number | null;
  status: OutboxStatus;
  error: string | null;
  attemptCount: number;
  nextRetryAt: number | null;
  createdAt: number;
  updatedAt: number;
  groupId: string | null;
  groupIndex: number | null;
  groupTotal: number | null;
  /** `'emergency'` rows skip the 24h drain age cap and retry indefinitely (EMCOMM WS2). */
  priority: OutboxPriority;
  /**
   * Identity that queued the row. Null on legacy rows: those still drain with whichever
   * radio for `protocol` is connected. A set id drains and shows only while that identity
   * is the connected one.
   */
  identityId?: string | null;
}

export type OutboxPriority = 'normal' | 'emergency';

/** `priority` defaults to `'normal'` when omitted. */
export type OutboxEntryInput = Omit<
  OutboxEntry,
  'id' | 'attemptCount' | 'updatedAt' | 'createdAt' | 'priority'
> & { priority?: OutboxPriority };

export interface SpellcheckReplacePayload {
  suggestion: string;
  misspelledWord: string;
  selectionStartOffset?: number;
}

/** Main-process hang/liveness fields embedded in support debug snapshots. */
export interface RendererLivenessSnapshot {
  mainUptimeSec: number;
  lastRendererHeartbeatAgeMs: number | null;
  rendererUnresponsiveSeen: boolean;
  rss: number;
  heapUsed: number;
  /** Physical RAM for the requesting renderer process; distinct from main rss/heapUsed. */
  rendererProcessMemoryBytes?: number;
}

// ─── ElectronAPI interface ────────────────────────────────────────────────────

export type BlePeripheralOwner = 'gatt:meshtastic' | 'gatt:meshcore' | 'gatt:meshcom' | 'reticulum';

export type BleScanOwner = 'gatt' | 'reticulum';

export type GattBleStartScanResult =
  | { ok: true }
  | { ok: false; code: 'scan_busy'; owner: string }
  | { ok: false; code: string; error: string };

export interface BleRegisteredConnection {
  mac: string;
  owner: BlePeripheralOwner;
}

export interface BleCoexistenceState {
  connections: BleRegisteredConnection[];
  scanOwner: BleScanOwner | null;
  /**
   * True while main has decided a Reticulum BLE RNode Noble yield is required but has not yet
   * finished acquire/skip. RF auto-connect must wait so it does not race fire-and-forget yield.
   * Optional on older IPC shapes; treat missing as false.
   */
  nobleYieldDecisionPending?: boolean;
}

/** Result of bleCoexistence:acquireScan — busy is a normal Result, not an IPC throw. */
export type BleCoexistenceAcquireScanResult =
  | ({ ok: true } & BleCoexistenceState)
  | ({ ok: false; code: 'scan_busy'; owner: BleScanOwner } & BleCoexistenceState);

export interface ElectronAPI {
  beacon: BeaconFeedApi;
  reachCheck: ReachCheckApi;
  connectionPreflight: ConnectionPreflightApi;
  liveMap: LiveMapWindowApi;
  satellitePanel: SatellitePanelApi;
  translation: TranslationAPI;
  ai: AiAPI;
  // ─── Database operations ────────────────────────────────────────────────────
  db: {
    /** True when this launch created the SQLite database (a fresh install). */
    wasCreatedThisLaunch: () => Promise<boolean>;
    getIncidents: () => Promise<IncidentSnapshot>;
    saveIncidents: (snapshot: IncidentSnapshot) => Promise<void>;
    seedIncidents: (legacyJson: string | null) => Promise<IncidentSnapshot>;
    listScheduledBroadcasts: () => Promise<ScheduledBroadcastRow[]>;
    saveScheduledBroadcast: (input: ScheduledBroadcastInput) => Promise<ScheduledBroadcastRow>;
    deleteScheduledBroadcast: (slot: number) => Promise<void>;
    clearScheduledBroadcasts: () => Promise<void>;
    claimScheduledBroadcastDue: (
      slot: number,
      expectedNextDueAt: number,
      nextDueAt: number,
      claimedAt: number,
    ) => Promise<{ claimed: boolean }>;
    setScheduledBroadcastResult: (
      slot: number,
      lastAttemptAt: number,
      lastResult: ScheduledBroadcastLastResult,
    ) => Promise<void>;
    listTeamMembers: () => Promise<TeamMember[]>;
    allocateTeamUnitId: () => Promise<number>;
    upsertTeamMember: (input: TeamMemberInput) => Promise<TeamMember>;
    deleteTeamMember: (unitId: number) => Promise<void>;
    setTeamMemberLink: (input: TeamMemberLinkInput) => Promise<TeamMember>;
    setTeamMemberLinkRoster: (input: TeamMemberLinkRosterInput) => Promise<TeamMember>;
    removeTeamMemberLink: (
      unitId: number,
      protocol: MeshProtocol,
      durableKey: string,
    ) => Promise<TeamMember>;
    clearTeamMembers: () => Promise<void>;
    saveMessage: (message: {
      identity_id?: string;
      sender_id: number;
      sender_name: string;
      payload: string;
      channel: number;
      timestamp: number;
      to?: number;
      packetId?: number;
      status?: string;
      error?: string;
      mqttStatus?: string;
      emoji?: number;
      replyId?: number;
      receivedVia?: string;
      viaStoreForward?: boolean;
      rxHops?: number;
      radioNodeId?: number;
      channelKey?: string;
      /** First local receipt in ms; stored on the first save only. */
      receivedAt?: number;
      /** Meshtastic Mesh Beacon annotation (display-only, never channel PSKs). */
      meshBeacon?: MeshBeaconMessageMeta;
      /** True when this app originated the outbound message. */
      localOutbound?: boolean;
    }) => Promise<void>;

    getMessages: (identityId: string, channel?: number, limit?: number) => Promise<SavedMessage[]>;
    claimLegacyMtMcIdentity: (
      protocol: 'meshtastic' | 'meshcore',
      identityId: string,
    ) => Promise<{ messages: number; contacts: number }>;
    /**
     * One-shot Meshtastic cold hydrate: nodes + MeshCore contact hops + messages.
     * Prefer over separate getNodes / getMeshcoreContacts / getMessages round-trips.
     */
    getMeshtasticIdentityHydration: (
      identityId: string,
      messageLimit?: number,
      nodeLimit?: number,
    ) => Promise<{
      nodes: SavedNode[];
      meshcoreContacts: unknown[];
      messages: SavedMessage[];
    }>;
    /** Distinct Meshtastic DM peers for History (survives message hydrate cap). */
    listMeshtasticDmPeers: (
      ownNodeId: number,
      limit?: number,
      identityId?: string,
    ) => Promise<DmPeerRow[]>;

    saveNode: (node: MeshNode) => Promise<void>;
    /** Batched NodeDB / reconnect upserts (one SQLite transaction per chunk). */
    saveNodes: (nodes: MeshNode[]) => Promise<{ saved: number; dropped: number }>;

    saveNodePath: (nodeId: number, lastHeard: number, buffer: Buffer) => Promise<void>;

    /** When `limit` is set, returns newest rows by `last_heard` (staged hydrate first page). */
    getNodes: (limit?: number) => Promise<SavedNode[]>;
    /** Cheap `COUNT(*)` for Support scaleSummary — not a full table read. */
    countNodes: () => Promise<number>;
    /**
     * Rows the Nodes/Contacts list can load for this protocol (Meshtastic excludes
     * MeshCore contact-type `hw_model` labels; MeshCore counts `meshcore_contacts`).
     */
    countNodeListRows: (
      protocol: 'meshtastic' | 'meshcore',
      identityId?: string,
    ) => Promise<number>;
    getNodeById: (nodeId: number) => Promise<SavedNode | null>;
    getNodesByIds: (nodeIds: number[]) => Promise<SavedNode[]>;
    clearMessages: (identityId: string) => Promise<void>;
    clearNodes: () => Promise<void>;
    deleteNode: (nodeId: number) => Promise<void>;
    migrateMeshtasticNodeNum: (
      oldNodeId: number,
      newNodeId: number,
      publicKeyHex: string,
      identityId: string,
    ) => Promise<MigrateMeshtasticNodeNumResult | undefined>;
    updateMessageStatus: (
      identityId: string,
      packetId: number,
      status: string,
      error?: string,
      mqttStatus?: string,
    ) => Promise<void>;
    exportDb: () => Promise<string | null>;
    importDb: () => Promise<{ nodesAdded: number; messagesAdded: number } | null>;
    deleteNodesByAge: (days: number) => Promise<void>;
    pruneNodesByCount: (maxCount: number) => Promise<DbPruneResult>;
    pruneMessagesByCount: (maxCount: number) => Promise<DbPruneResult>;
    pruneMeshcoreMessagesByCount: (maxCount: number) => Promise<DbPruneResult>;
    pruneMeshcomMessagesByCount: (maxCount: number) => Promise<DbPruneResult>;
    pruneMeshcomContactsByCount: (maxCount: number) => Promise<DbPruneResult>;
    pruneReticulumMessagesByCount: (maxCount: number) => Promise<DbPruneResult>;
    listRrcMessages: (
      hubHash: string,
      room: string,
      limit?: number,
    ) => Promise<
      {
        message_id: string;
        hub_hash: string;
        room: string;
        sender_hash: string | null;
        nickname: string | null;
        kind: string;
        body: string;
        timestamp: number;
        react_to?: string | null;
        react_op?: number | null;
        /** First local receipt in ms; null on lines saved before it was kept. */
        received_at?: number | null;
      }[]
    >;
    insertRrcMessage: (message: {
      message_id: string;
      hub_hash: string;
      room: string;
      sender_hash?: string | null;
      nickname?: string | null;
      kind: string;
      body: string;
      timestamp: number;
      /** rrc-extensions.md `K_REACT_TO` target id (16 hex). */
      react_to?: string | null;
      react_op?: number | null;
      /** First local receipt in ms; stored on the first insert only. */
      received_at?: number | null;
    }) => Promise<{ changes: number }>;
    /**
     * Nick cache for one hub. Survives transcript clears / retention pruning, so
     * the RRC nicklist can still name a peer that only ever spoke once.
     */
    listRrcNicks: (
      hubHash: string,
      limit?: number,
    ) => Promise<
      {
        identity_hash: string;
        nickname: string;
        last_seen: number;
      }[]
    >;
    upsertRrcNick: (nick: {
      hub_hash: string;
      identity_hash: string;
      nickname: string;
      last_seen: number;
    }) => Promise<{ changes: number }>;
    deleteRrcMessagesByRoom: (hubHash: string, room: string) => Promise<{ changes: number }>;
    pruneRrcMessagesByCount: (maxCount: number) => Promise<DbPruneResult>;
    pruneRrcMessagesByAge: (maxAgeDays: number) => Promise<DbPruneResult>;
    pruneReticulumDestinationsByCount: (maxCount: number) => Promise<DbPruneResult>;
    deleteReticulumDestinationsByAge: (days: number) => Promise<DbPruneResult>;
    pruneReticulumIdentityActivityByAge: (days: number) => Promise<DbPruneResult>;
    deleteNodesNeverHeard: () => Promise<number>;
    deleteNodesBatch: (nodeIds: number[]) => Promise<number>;
    /** With `channelKey`, also removes that channel's history recorded in other slots. */
    clearMessagesByChannel: (
      channel: number,
      radioNodeId: number | undefined,
      channelKey: string | undefined,
      identityId: string,
    ) => Promise<void>;
    /** Clear saved Meshtastic direct messages with a single peer in one identity bucket. */
    clearMeshtasticDmMessages: (
      identityId: string,
      peerNodeId: number,
      ownNodeIds?: number[],
    ) => Promise<{ changes: number }>;
    /** Stamp unkeyed group-channel rows for `radioNodeId` with its current slot → key mapping. */
    backfillChannelKeys: (
      protocol: 'meshtastic' | 'meshcore',
      radioNodeId: number,
      entries: { index: number; key: string }[],
    ) => Promise<{ changes: number }>;
    getMessageChannels: () => Promise<{ channel: number }[]>;
    setNodeFavorited: (nodeId: number, favorited: boolean) => Promise<void>;
    getNodeNote: (nodeId: number) => Promise<string | null>;
    setNodeNote: (nodeId: number, note: string) => Promise<void>;
    /** Persist a COI / process memory sample (retention-bounded in main). */
    recordRendererMemorySample: (sample: {
      capturedAt: number;
      bytes: number;
      source: 'user-agent' | 'renderer-process';
      sessionId?: string;
      jsHeapBytes?: number;
      totalJsHeapBytes?: number;
      domNodes?: number;
      gauges?: Record<string, number>;
    }) => Promise<void>;
    /**
     * Fill JS heap / DOM / collection gauges on a main-owned auto sample (matched by `capturedAt`).
     * Never overwrites a row that already has diagnostics.
     */
    annotateRendererMemorySample: (sample: {
      capturedAt: number;
      jsHeapBytes?: number;
      totalJsHeapBytes?: number;
      domNodes?: number;
      gauges?: Record<string, number>;
    }) => Promise<void>;
    /**
     * Summary plus retention-bounded timestamped rows for Support / debug exports
     * (GitHub and Developer).
     */
    getRendererMemorySampleSummary: () => Promise<{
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
        gauges: Record<string, number> | null;
      }[];
    }>;
    /** Main-owned start + ~15 min process memory samples (already persisted in SQLite). */
    onRendererMemoryAutoSample: (
      callback: (sample: RendererMemoryAutoSamplePayload) => void,
    ) => () => void;
    deleteNodesBySource: (source: string) => Promise<number>;
    migrateRfStubNodes: () => Promise<number>;
    deleteNodesWithoutLongname: () => Promise<number>;
    /** `exemptNodeIds`: node ids (`!hex`, `0x` hex, or decimal) whose rows are never pruned. */
    prunePositionHistory: (days: number, exemptNodeIds?: string[]) => Promise<number>;
    prunePositionHistoryPerNode: (maxPerNode: number, exemptNodeIds?: string[]) => Promise<number>;
    clearNodePositions: () => Promise<void>;
    updateMessageReceivedVia: (
      identityId: string,
      packetId: number,
      rxHops?: number | null,
      senderId?: number,
    ) => Promise<void>;
    /** Meshtastic: replace optimistic temp `packet_id` with RF `sendText()` id for `reply_id` / tapback matching. */
    updateMessagePacketId: (
      identityId: string,
      oldPacketId: number,
      newPacketId: number,
      senderId?: number,
    ) => Promise<void>;

    getMeshcoreMessages: (
      identityId: string,
      channelIdx?: number,
      limit?: number,
    ) => Promise<unknown[]>;
    /**
     * Fair MeshCore hydrate: newest global rows ∪ newest per logical channel
     * (quiet group slots are not crowded out by Public traffic).
     */
    getMeshcoreMessagesForHydration: (
      identityId: string,
      limits?: {
        globalLimit?: number;
        perChannelLimit?: number;
        roomLimit?: number;
      },
    ) => Promise<unknown[]>;
    /**
     * One-shot MeshCore cold hydrate: contacts + nodes + hop history + fair message window.
     * Prefer over separate getMeshcoreContacts / getNodes / hop / messages round-trips.
     */
    getMeshcoreIdentityHydration: (
      identityId: string,
      limits?: {
        globalLimit?: number;
        perChannelLimit?: number;
        roomLimit?: number;
        nodeLimit?: number;
      },
    ) => Promise<{
      contacts: unknown[];
      nodes: SavedNode[];
      hopHistory: {
        node_id: number;
        timestamp: number;
        hops: number | null;
        snr: number | null;
        rssi: number | null;
      }[];
      messages: unknown[];
    }>;
    /** Distinct MeshCore DM peers (`channel_idx = -1`) for History. */
    listMeshcoreDmPeers: (
      ownNodeId: number,
      limit?: number,
      identityId?: string,
    ) => Promise<DmPeerRow[]>;
    searchMessages: (
      identityId: string,
      query: string,
      limit?: number,
      offset?: number,
    ) => Promise<SavedMessage[]>;
    searchMeshcoreMessages: (
      identityId: string,
      query: string,
      limit?: number,
      offset?: number,
    ) => Promise<unknown[]>;
    getMeshcoreContacts: (identityId: string) => Promise<unknown[]>;
    getMeshcomMessages: (
      identityId?: string,
      channelIdx?: number,
      limit?: number,
    ) => Promise<unknown[]>;
    searchMeshcomMessages: (
      identityId: string,
      query: string,
      limit?: number,
      offset?: number,
    ) => Promise<unknown[]>;
    /** Distinct saved MeshCom message channels for one identity (ALL / DM / GRC). */
    getMeshcomMessageChannels: (identityId: string) => Promise<{ channel: number }[]>;
    /** Clear one MeshCom identity's saved messages (all channels). */
    clearMeshcomMessages: (identityId: string) => Promise<{ changes: number }>;
    /** Clear one MeshCom identity's saved messages for a single channel (-1/0/GRC id). */
    clearMeshcomMessagesByChannel: (
      channelIdx: number,
      identityId: string,
    ) => Promise<{ changes: number }>;
    /** Clear one MeshCom identity's saved direct messages with a single peer (callsigns). */
    clearMeshcomDmMessages: (
      identityId: string,
      peerCallsigns: string[],
    ) => Promise<{ changes: number }>;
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
    }) => Promise<{ changes: number }>;
    /** Status-only update — does not overwrite text or timestamp. */
    updateMeshcomMessageStatus: (args: {
      identity_id: string;
      msg_id: string;
      status: string;
    }) => Promise<{ changes: number }>;
    getMeshcomContacts: (identityId?: string) => Promise<unknown[]>;
    getMeshcomDbDegraded: () => Promise<{ degraded: boolean }>;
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
    }) => Promise<{ changes: number }>;
    deleteMeshcomContact: (identityId: string, callsign: string) => Promise<{ changes: number }>;
    /** Clear one MeshCom identity's saved contacts (App → Clear Nodes). */
    clearMeshcomContacts: (identityId: string) => Promise<{ changes: number }>;
    /**
     * Move MeshCom messages/contacts from `fromId` → `toId`.
     * Pass `fromId` `*` to consolidate every other identity into `toId` (orphan recovery).
     */
    rebindMeshcomIdentity: (fromId: string, toId: string) => Promise<{ changes: number }>;
    updateMeshcoreMessageSender: (
      messageId: number,
      senderId: number,
      senderName: string,
    ) => Promise<void>;
    getReticulumMessages: (identityId: string, limit?: number) => Promise<unknown[]>;
    searchReticulumMessages: (
      identityId: string,
      query: string,
      limit?: number,
      offset?: number,
    ) => Promise<unknown[]>;
    deleteReticulumMessage: (
      identityId: string,
      messageHash: string,
    ) => Promise<{ changes: number }>;
    clearReticulumMessages: (identityId: string) => Promise<{ changes: number }>;
    /** Clear saved Reticulum direct messages for one peer (by canonical destination hashes). */
    clearReticulumDmMessages: (
      identityId: string,
      peerHashes: string[],
    ) => Promise<{ changes: number }>;
    /** Clears last_heard on LXMF contact destinations; preserves display_name / favorite / icon peer meta. */
    clearReticulumContactDestinations: () => Promise<{ changes: number }>;
    saveReticulumMessage: (message: {
      identity_id: string;
      sender_id: string;
      sender_name?: string | null;
      payload: string;
      timestamp: number;
      to_hash?: string | null;
      reply_to_hash?: string | null;
      message_hash?: string | null;
      /** Exact prior row to replace (optimistic pending or failed hash) in the same transaction. */
      replaces_message_hash?: string | null;
      received_via?: string | null;
      delivery_status?: string | null;
      delivery_method?: string | null;
      delivery_attempts?: number | null;
      next_delivery_attempt_at?: number | null;
      attachment_path?: string | null;
      /** JSON array of `{ path, fileName, mimeType }` for multi-file LXMF attachments. */
      attachments_json?: string | null;
      audio_mode?: number | null;
      audio_duration_sec?: number | null;
      /** First local receipt in ms; stored when the row is first inserted only. */
      received_at?: number | null;
    }) => Promise<{ changes: number }>;
    markStaleReticulumOutbound: (
      identityId: string,
      staleAfterMs?: number,
    ) => Promise<{ changes?: number }>;
    vacuumReticulumTables: () => Promise<{ ok?: boolean }>;
    /** Idle post-paint maintenance (PRAGMA optimize, diagnostics prune). */
    runMaintenance: () => Promise<{ ok: boolean; durationMs?: number }>;
    getReticulumDestinations: () => Promise<unknown[]>;
    deleteReticulumDestination: (destinationHash: string) => Promise<{ changes: number }>;
    upsertReticulumDestination: (row: {
      destination_hash: string;
      display_name?: string | null;
      last_heard?: number | null;
      favorited?: boolean | number | null;
      /** Explicit saved contact (Contacts tab). Omitted patches must not clear. */
      is_contact?: boolean | number | null;
      icon_name?: string | null;
      icon_color?: string | null;
    }) => Promise<void>;
    setReticulumDestinationVerified: (opts: {
      destination_hash: string;
      verified: boolean;
      identity_hash?: string;
    }) => Promise<{ changes: number }>;
    getBlockedContacts: (
      protocol: string,
      identityId: string,
    ) => Promise<{ blocked_hash: string; created_at: number }[]>;
    blockContact: (
      protocol: string,
      identityId: string,
      blockedHash: string,
    ) => Promise<{ changes: number }>;
    unblockContact: (
      protocol: string,
      identityId: string,
      blockedHash: string,
    ) => Promise<{ changes: number }>;
    /** All blocked hashes for bulk export (newest first). */
    exportBlockedContacts: (protocol: string, identityId: string) => Promise<string[]>;
    /** Bulk upsert; malformed, duplicate and already-blocked entries count as skipped. */
    importBlockedContacts: (
      protocol: string,
      identityId: string,
      hashes: string[],
    ) => Promise<{ imported: number; skipped: number }>;
    getReticulumIdentityActivity: (destinationHash: string) => Promise<
      {
        destination_hash: string;
        aspect: string;
        identity_hash?: string | null;
        last_seen: number;
        hops?: number | null;
      }[]
    >;
    getReticulumIdentityActivityByIdentity: (identityHash: string) => Promise<
      {
        destination_hash: string;
        aspect: string;
        identity_hash?: string | null;
        last_seen: number;
        hops?: number | null;
      }[]
    >;
    upsertReticulumIdentityActivity: (row: {
      destination_hash: string;
      aspect: string;
      identity_hash?: string | null;
      last_seen: number;
      hops?: number | null;
    }) => Promise<{ changes: number }>;
    upsertReticulumIdentityActivityBatch: (
      rows: {
        destination_hash: string;
        aspect: string;
        identity_hash?: string | null;
        last_seen: number;
        hops?: number | null;
      }[],
    ) => Promise<{ changes: number }>;
    listReticulumRemoteAddresses: () => Promise<RemoteAddressBookRow[]>;
    upsertReticulumRemoteAddress: (row: UpsertRemoteAddressRequest) => Promise<{ changes: number }>;
    deleteReticulumRemoteAddress: (id: string) => Promise<{ changes: number }>;
    listReticulumInboundPolicy: () => Promise<RemoteInboundPolicyRow[]>;
    upsertReticulumInboundPolicy: (
      row: UpsertRemoteInboundPolicyRequest,
    ) => Promise<{ changes: number }>;
    deleteReticulumInboundPolicy: (identityHash: string) => Promise<{ changes: number }>;
    saveMeshcoreMessage: (message: {
      identity_id?: string;
      sender_id?: number | null;
      sender_name?: string | null;
      payload: string;
      meshcore_wire_text?: string | null;
      channel_idx?: number;
      local_order?: number | null;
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
      /** MeshCore on-air path hash width (1/2/3); null when unknown or direct. */
      rx_path_hash_bytes?: number | null;
      room_server_id?: number | null;
      radio_node_id?: number | null;
      channel_key?: string | null;
      /** First local receipt in ms; stored when the row is first inserted only. */
      received_at?: number | null;
    }) => Promise<void>;
    saveMeshcoreMessages: (
      messages: {
        identity_id?: string;
        sender_id?: number | null;
        sender_name?: string | null;
        payload: string;
        meshcore_wire_text?: string | null;
        channel_idx?: number;
        local_order?: number | null;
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
        rx_path_hash_bytes?: number | null;
        room_server_id?: number | null;
        radio_node_id?: number | null;
        channel_key?: string | null;
        received_at?: number | null;
      }[],
    ) => Promise<{ changes: number }>;
    /**
     * Sync pagehide/beforeunload drain (≤200 rows per call).
     * `ok: false` is a failed write. `changes: 0` with `ok: true` is a successful no-op
     * (INSERT OR IGNORE), not a failure.
     */
    saveMeshcoreMessagesSync: (
      messages: Parameters<ElectronAPI['db']['saveMeshcoreMessages']>[0],
    ) => { ok: boolean; changes: number };
    /** Drop one unresolved MeshCore room post (sender unknown) after a blocked-author replay. */
    deleteUnresolvedMeshcoreRoomMessage: (
      identityId: string,
      key: { roomServerId: number; timestamp: number; payload: string },
    ) => Promise<{ changes: number }>;
    saveMeshcoreContact: (contact: {
      /** Mesh-profile bucket (required: main refuses a contact without one). */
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
    }) => Promise<void>;
    saveMeshcoreContactsBatch: (
      contacts: {
        identity_id?: string;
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
      /** Mesh-profile bucket the batch belongs to (rows default to it; snapshot reset is scoped). */
      identityId: string,
    ) => Promise<number>;
    // MeshCore contact and message updates take the mesh-profile bucket first and change
    // only that profile's row.
    updateMeshcoreContactRfTransport: (
      identityId: string,
      nodeId: number,
      transportScope: number | null,
      transportReturn: number | null,
    ) => Promise<void>;
    updateMeshcoreContactAdvert: (
      identityId: string,
      nodeId: number,
      lastAdvert: number | null,
      advLat: number | null,
      advLon: number | null,
      advName?: string | null,
    ) => Promise<void>;
    /** Clears last_advert (and optional position) ignoring the monotonic update guard. */
    forgetMeshcoreContactAdvert: (
      identityId: string,
      nodeId: number,
      opts?: { clearPosition?: boolean },
    ) => Promise<void>;
    updateMeshcoreContactType: (
      identityId: string,
      nodeId: number,
      contactType: number,
    ) => Promise<void>;
    updateMeshcoreContactLastRf: (
      identityId: string,
      nodeId: number,
      lastSnr: number,
      lastRssi: number,
      hops?: number | null,
      timestamp?: number | null,
    ) => Promise<void>;
    updateMeshcoreMessageStatus: (
      identityId: string,
      packetId: number,
      status: string,
    ) => Promise<void>;
    /** Delete a `failed` outbound row (by packet id) superseded by an automatic resend. */
    deleteFailedOutboundMessage: (
      protocol: 'meshtastic' | 'meshcore',
      identityId: string,
      packetId: number,
    ) => Promise<{ changes: number } | undefined>;
    updateMeshcoreMessageStatusByKey: (
      identityId: string,
      senderId: number,
      timestamp: number,
      channelIdx: number,
      payload: string,
      status: string,
    ) => Promise<{ changes: number }>;
    deleteMeshcoreContact: (identityId: string, nodeId: number) => Promise<void>;
    clearMeshcoreMessages: (identityId: string) => Promise<void>;
    getMeshcoreMessageChannels: () => Promise<{ channel: number }[]>;
    clearMeshcoreMessagesByChannel: (
      channelIdx: number,
      radioNodeId: number,
      channelKey: string | undefined,
      identityId: string,
    ) => Promise<void>;
    /** Clear saved MeshCore direct messages with a single peer in one identity bucket. */
    clearMeshcoreDmMessages: (
      identityId: string,
      peerNodeId: number,
      ownNodeIds?: number[],
    ) => Promise<{ changes: number }>;
    clearMeshcoreContacts: (identityId: string) => Promise<void>;
    /**
     * Clear All Local Data: every mesh profile's chat history for one protocol (Meshtastic
     * messages; MeshCore/MeshCom messages and contacts; Reticulum LXMF/RRC + destinations).
     * Per-profile clears use the identity-scoped calls.
     */
    clearAllProfilesChatHistory: (protocol: MeshProtocol) => Promise<{ changes: number }>;
    deleteMeshcoreContactsNeverAdvertised: () => Promise<void>;
    deleteMeshcoreContactsByAge: (days: number) => Promise<void>;
    pruneMeshcoreContactsByCount: (maxCount: number) => Promise<DbPruneResult>;
    clearMeshcoreRepeaters: (identityId: string) => Promise<void>;
    clearMeshcoreRooms: (identityId: string) => Promise<void>;
    markAllMeshcoreContactsOffRadio: (identityId: string) => Promise<void>;
    getMeshcoreContactCount: (identityId: string) => Promise<number>;
    deleteMeshcoreContactsWithoutPubkey: (identityId: string) => Promise<{
      deleted: number;
      excludedStubCount: number;
    }>;
    offloadAllMeshcoreContacts: (identityId: string) => Promise<number>;
    markMeshcoreContactOffRadio: (
      identityId: string,
      publicKeyHex: string,
    ) => Promise<{ changes: number }>;
    /** `identityId` null reads any profile's row (public-key lookups). */
    getMeshcoreContactById: (
      identityId: string | null,
      nodeId: number,
    ) => Promise<{
      node_id: number;
      public_key: string;
      on_radio: number;
    } | null>;
    updateMeshcoreContactNickname: (
      identityId: string,
      nodeId: number,
      nickname: string | null,
    ) => Promise<void>;
    updateMeshcoreContactFavorited: (
      identityId: string,
      nodeId: number,
      favorited: boolean,
      publicKeyHex?: string | null,
    ) => Promise<void>;
    savePositionHistory: (
      nodeId: number,
      lat: number,
      lon: number,
      recordedAt: number,
      source: string,
    ) => Promise<void>;
    getPositionHistory: (sinceMs: number) => Promise<
      {
        node_id: number;
        latitude: number;
        longitude: number;
        recorded_at: number;
        source: string;
      }[]
    >;
    clearPositionHistory: () => Promise<void>;
    saveEnvironmentTelemetry: (
      protocol: MeshProtocol,
      identityId: string,
      nodeId: number,
      recordedAt: number,
      reading: EnvironmentReading,
      source: EnvironmentTelemetrySource,
    ) => Promise<{ changes: number } | undefined>;
    getEnvironmentTelemetry: (sinceMs: number) => Promise<EnvironmentTelemetryRow[]>;
    claimLegacyEnvironmentTelemetryIdentity: (
      protocol: MeshProtocol,
      identityId: string,
    ) => Promise<{ changes: number } | undefined>;
    clearEnvironmentTelemetry: () => Promise<{ changes: number } | undefined>;
    pruneEnvironmentTelemetry: () => Promise<number | undefined>;
    saveRadioHealthSample: (sample: RadioHealthSample) => Promise<{ changes: number } | undefined>;
    getRadioHealthSamples: (
      protocol: MeshProtocol,
      identityId: string,
      radioId: number,
      sinceMs: number,
    ) => Promise<RadioHealthSample[]>;
    clearRadioHealth: () => Promise<{ changes: number } | undefined>;
    pruneRadioHealth: () => Promise<number | undefined>;
    saveLinkTestRun: (run: Omit<LinkTestRun, 'id'>) => Promise<{ id: number | null } | undefined>;
    /** Sync pagehide/beforeunload drain for an active Link Test run. */
    saveLinkTestRunSync: (run: Omit<LinkTestRun, 'id'>) => { id: number | null };
    getLinkTestRuns: (
      protocol: MeshProtocol,
      identityId: string,
      targetId: number | null,
    ) => Promise<LinkTestRun[]>;
    clearLinkTestRuns: () => Promise<{ changes: number } | undefined>;
    probeWadameshConsole: (url: string) => Promise<{
      ok: boolean;
      url?: string;
      tabs?: {
        dashboard: boolean;
        mesh: boolean;
        screen: boolean;
        files: boolean;
        settings: boolean;
      };
      error?: string;
    }>;
    openWadameshConsole: (
      url: string,
      tab: 'dashboard' | 'mesh' | 'screen' | 'files' | 'settings',
    ) => Promise<{ ok: boolean; error?: string }>;
    wadameshWebSettingsConnect: (
      url: string,
      clientId: string,
    ) => Promise<WadameshWebSettingsAuthResult>;
    wadameshWebSettingsCode: (
      url: string,
      clientId: string,
      code: string,
    ) => Promise<WadameshWebSettingsAuthResult>;
    wadameshWebSettingsRequest: (
      url: string,
      clientId: string,
      request: WadameshWebSettingsRequest,
    ) => Promise<WadameshWebSettingsResponse>;
    saveMeshcoreHopHistory: (
      nodeId: number,
      timestamp: number,
      hops: number | null,
      snr: number | null,
      rssi: number | null,
    ) => Promise<boolean>;
    getMeshcoreHopHistory: (nodeId: number) => Promise<{
      node_id: number;
      timestamp: number;
      hops: number | null;
      snr: number | null;
      rssi: number | null;
    } | null>;
    getAllMeshcoreHopHistory: () => Promise<
      {
        node_id: number;
        timestamp: number;
        hops: number | null;
        snr: number | null;
        rssi: number | null;
      }[]
    >;
    saveMeshcoreTraceHistory: (
      nodeId: number,
      timestamp: number,
      pathLen: number | null,
      pathSnrs: number[],
      lastSnr: number | null,
      tag: number,
    ) => Promise<boolean>;
    getMeshcoreTraceHistory: (nodeId: number) => Promise<
      {
        id: number;
        node_id: number;
        timestamp: number;
        path_len: number | null;
        path_snrs: string | null;
        last_snr: number | null;
        tag: number | null;
      }[]
    >;
    pruneMeshcorePathHistory: (nodeId: number) => Promise<boolean>;
    upsertMeshcorePathHistory: (
      nodeId: number,
      pathHash: string,
      hopCount: number,
      pathBytes: number[],
      wasFloodDiscovery: boolean,
      routeWeight: number,
    ) => Promise<boolean>;
    recordMeshcorePathOutcome: (
      nodeId: number,
      pathHash: string,
      success: boolean,
      tripTimeMs?: number,
    ) => Promise<boolean>;
    getMeshcorePathHistory: (nodeId: number) => Promise<
      {
        id: number;
        node_id: number;
        path_hash: string;
        hop_count: number;
        path_bytes: string;
        was_flood_discovery: number;
        success_count: number;
        failure_count: number;
        trip_time_ms: number;
        route_weight: number;
        last_success_ts: number | null;
        created_at: number;
        updated_at: number;
      }[]
    >;
    getAllMeshcorePathHistory: () => Promise<
      {
        id: number;
        node_id: number;
        path_hash: string;
        hop_count: number;
        path_bytes: string;
        was_flood_discovery: number;
        success_count: number;
        failure_count: number;
        trip_time_ms: number;
        route_weight: number;
        last_success_ts: number | null;
        created_at: number;
        updated_at: number;
      }[]
    >;
    deleteMeshcorePathHistoryForNode: (nodeId: number) => Promise<boolean>;
    deleteAllMeshcorePathHistory: () => Promise<boolean>;
    getContactGroups: (selfNodeId: number) => Promise<ContactGroup[]>;
    createContactGroup: (selfNodeId: number, name: string) => Promise<number>;
    updateContactGroup: (groupId: number, name: string) => Promise<void>;
    deleteContactGroup: (groupId: number) => Promise<void>;
    addContactToGroup: (groupId: number, contactNodeId: number) => Promise<void>;
    removeContactFromGroup: (groupId: number, contactNodeId: number) => Promise<void>;
    getContactGroupMembers: (groupId: number) => Promise<number[]>;
  };

  // ─── MQTT ────────────────────────────────────────────────────────────────────
  mqtt: {
    connect: (
      settings: MQTTSettings & {
        connectionId?: string;
        role?: MeshcoreMqttConnectionRole;
        /** Meshtastic publish-only feeds: also publish the cleartext JSON mirror. */
        publishJsonMirror?: boolean;
      },
    ) => Promise<void>;
    disconnect: (protocol?: MeshProtocol, connectionId?: string) => Promise<void>;
    powerResume: () => Promise<void>;
    powerSuspend: () => Promise<void>;
    onStatus: (
      cb: (payload: {
        status: MQTTStatus;
        protocol: MeshProtocol;
        connectionId?: string;
        role?: MeshcoreMqttConnectionRole;
      }) => void,
    ) => () => void;
    onError: (
      cb: (payload: {
        error: string;
        protocol: MeshProtocol;
        connectionId?: string;
        role?: MeshcoreMqttConnectionRole;
      }) => void,
    ) => () => void;
    onWarning: (
      cb: (payload: {
        warning: string;
        protocol: MeshProtocol;
        connectionId?: string;
        role?: MeshcoreMqttConnectionRole;
      }) => void,
    ) => () => void;
    onNodeUpdate: (
      cb: (node: Partial<MeshNode> & { node_id: number; protocol?: MeshProtocol }) => void,
    ) => () => void;
    onMessage: (cb: (msg: unknown) => void) => () => void;
    onBrokerRaw: (
      cb: (payload: { topic: string; payload: Uint8Array; retained: boolean }) => void,
    ) => () => void;
    onTraceRouteReply: (
      cb: (payload: {
        meshFrom: number;
        route: number[];
        routeBack: number[];
        protocol: 'meshtastic';
      }) => void,
    ) => () => void;
    onClientId: (
      cb: (payload: {
        clientId: string;
        protocol: MeshProtocol;
        connectionId?: string;
        role?: MeshcoreMqttConnectionRole;
      }) => void,
    ) => () => void;
    getClientId: (protocol?: MeshProtocol, connectionId?: string) => Promise<string>;
    /** Per-session publish counters; null when no session exists for that protocol/feed. */
    getLinkStats: (
      protocol?: MeshProtocol,
      connectionId?: string,
    ) => Promise<MqttLinkStatsSnapshot | null>;
    /** Sum of publish counters across every MQTT session for one protocol. */
    getAggregatedLinkStats: (protocol?: MeshProtocol) => Promise<MqttLinkStatsSnapshot | null>;
    /** Renderer MQTT client proxy: increment/decrement broker raw downlink interest. */
    setBrokerRawInterest: (delta: 1 | -1) => Promise<number>;
    getCachedNodes: () => Promise<unknown>;
    getChannelNameToIndex: () => Promise<Record<string, number>>;
    updateChannelKeys: (args: {
      entries: { name: string; pskBase64: string; index?: number }[];
      radioSessionId?: string;
    }) => Promise<void>;
    updateTopicPrefix: (args: { topicPrefix: string }) => Promise<void>;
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
      /** Publish only to the primary broker (relayed RF packets never go to uplink feeds). */
      primaryOnly?: boolean;
    }) => Promise<number>;
    publishNodeInfo: (args: {
      from: number;
      longName: string;
      shortName: string;
      channelName?: string;
      hwModel?: number;
      pskBase64?: string;
      publishJsonMirror: boolean;
      /** Publish only to Meshtastic uplink feeds (skip the primary broker). */
      feedsOnly?: boolean;
    }) => Promise<number | null>;
    publishPosition: (args: {
      from: number;
      channel: number;
      channelName: string;
      latitudeI: number;
      longitudeI: number;
      altitude?: number;
      pskBase64?: string;
      publishJsonMirror: boolean;
      /** Publish only to Meshtastic uplink feeds (skip the primary broker). */
      feedsOnly?: boolean;
    }) => Promise<number | null>;
    publishWaypoint: (args: {
      from: number;
      to: number;
      channel: number;
      channelName: string;
      pskBase64?: string;
      publishJsonMirror: boolean;
      waypoint: MeshtasticWaypointInput;
      /** Publish only to the primary broker (relayed RF packets never go to uplink feeds). */
      primaryOnly?: boolean;
    }) => Promise<number>;
    publishProxy: (args: {
      topic: string;
      data?: Uint8Array;
      text?: string;
      retained?: boolean;
    }) => Promise<void>;
    publishMeshcore: (args: {
      text: string;
      channelIdx: number;
      senderName?: string;
      senderNodeId?: number;
      timestamp?: number;
    }) => Promise<void>;
    publishMeshcorePacketLog: (args: {
      origin: string;
      /** Radio that heard the packet; logins of another radio skip it. */
      publicKey?: string;
      snr: number;
      rssi: number;
      rawHex: string;
    }) => Promise<void>;
    /** Start, update, renew or (null) stop the MeshCore observer. */
    setMeshcoreObserver: (config: MeshcoreObserverConfig | null) => Promise<void>;
    getMeshcoreObserverState: () => Promise<MeshcoreObserverState>;
    onMeshcoreChat: (cb: (msg: unknown) => void) => () => void;
    refreshMeshcoreToken: (
      connectionId: string,
    ) => Promise<{ token: string; expiresAt: number } | null>;
    updateMeshcoreToken: (
      connectionId: string,
      serverHost: string,
      token: string,
      expiresAt: number,
      requestId?: number,
    ) => Promise<void>;
    onRequestTokenRefresh: (cb: (payload: MeshcoreMqttTokenRefreshEvent) => void) => () => void;
  };

  // ─── BLE coexistence (multi-protocol peripheral registry + scan mutex) ─────
  bleCoexistence: {
    register: (mac: string, owner: BlePeripheralOwner) => Promise<BleCoexistenceState>;
    unregister: (mac: string, owner: BlePeripheralOwner) => Promise<BleCoexistenceState>;
    assertCanConnect: (owner: BlePeripheralOwner, mac: string) => Promise<BleCoexistenceState>;
    getState: () => Promise<BleCoexistenceState>;
    acquireScan: (owner: BleScanOwner) => Promise<BleCoexistenceAcquireScanResult>;
    releaseScan: (owner: BleScanOwner) => Promise<BleCoexistenceState>;
    /** Disconnect LoRa GATT sessions and hold scan mutex for Reticulum BLE RNode connect. */
    suspendForReticulumBleConnect: () => Promise<BleCoexistenceState>;
  };

  // ─── GATT BLE (sidecar proxy) ────────────────────────────────────────────────
  onGattAdapterState: (cb: (state: string) => void) => () => void;
  onGattDeviceDiscovered: (cb: (device: GattBleDevice) => void) => () => void;
  onGattLinkRssi: (cb: (payload: GattBleLinkRssiPayload) => void) => () => void;
  onGattConnected: (cb: (sessionId: GattBleSessionId) => void) => () => void;
  onGattDisconnected: (cb: (sessionId: GattBleSessionId) => void) => () => void;
  onGattConnectAborted: (
    cb: (payload: { sessionId: GattBleSessionId; message: string }) => void,
  ) => () => void;
  onGattFromRadio: (
    cb: (payload: { sessionId: GattBleSessionId; bytes: Uint8Array }) => void,
  ) => () => void;
  onGattIssue: (cb: (payload: GattBleIssuePayload) => void) => () => void;
  /** Adapter lease released (Reticulum scan ended or RNode bond recovery cleared). */
  onBleCoexistenceReleased: (
    cb: (payload: { reason: 'scan' | 'rnode-bond-recovery' }) => void,
  ) => () => void;
  startGattScanning: (
    sessionId: GattBleSessionId,
    opts?: { timeoutSecs?: number },
  ) => Promise<GattBleStartScanResult>;
  stopGattScanning: (sessionId: GattBleSessionId) => Promise<void>;
  connectGatt: (sessionId: GattBleSessionId, peripheralId: string) => Promise<GattBleConnectResult>;
  disconnectGatt: (sessionId: GattBleSessionId) => Promise<void>;
  /** Drop LoRa GATT sessions + sidecar CBCentralManager for RNode bond recovery. */
  releaseGattBleCentral: () => Promise<void>;
  /** End exclusive RNode bond-recovery hold so LoRa GATT may scan/connect again. */
  clearGattBondRecoveryExclusive: () => Promise<void>;
  isGattConnected: (sessionId: GattBleSessionId) => Promise<boolean>;
  gattToRadio: (sessionId: GattBleSessionId, bytes: Uint8Array) => Promise<void>;
  /** Windows/Linux: whether the OS holds a pairing for this radio (via sidecar). */
  gattPairState: (peripheralId: string) => Promise<GattBlePairStateResult>;
  /** Windows/Linux: pair in-app with the radio's PIN. On Linux an empty PIN starts an interactive pair. */
  gattPair: (peripheralId: string, pin: string, attempt?: string) => Promise<GattBlePairResult>;
  /** Linux: PIN for the `gattPair(id, '', attempt)` still in progress; an empty PIN cancels it. */
  gattSubmitPairPin: (
    peripheralId: string,
    pin: string,
    attempt: string,
  ) => Promise<GattBlePairResult>;
  /** Windows/Linux: remove the OS pairing so it can be redone in-app. */
  gattUnpair: (peripheralId: string) => Promise<GattBlePairResult>;

  // ─── Serial port selection ───────────────────────────────────────────────────
  onSerialPortsDiscovered: (callback: (ports: SerialPort[]) => void) => () => void;
  selectSerialPort: (portId: string) => void;
  cancelSerialSelection: () => void;

  // ─── Bluetooth pairing (Linux) ──────────────────────────────────────────────

  // ─── Session management ──────────────────────────────────────────────────────
  clearSessionData: () => Promise<void>;

  // ─── GPS ─────────────────────────────────────────────────────────────────────
  getGpsFix: () => Promise<
    | { lat: number; lon: number; source: string }
    | { status: 'error'; message: string; code?: string }
  >;

  // ─── Update notifications ────────────────────────────────────────────────────
  update: {
    check: () => Promise<void>;
    download: () => Promise<void>;
    install: () => Promise<void>;
    openReleases: (url?: string) => Promise<void>;
    onAvailable: (
      cb: (info: {
        version: string;
        releaseUrl: string;
        isPackaged: boolean;
        isMac: boolean;
      }) => void,
    ) => () => void;
    onNotAvailable: (cb: () => void) => () => void;
    onChecking: (cb: (payload?: UpdateCheckingPayload) => void) => () => void;
    onProgress: (cb: (info: { percent: number }) => void) => () => void;
    onDownloaded: (cb: () => void) => () => void;
    onError: (cb: (info: UpdateErrorPayload) => void) => () => void;
    onOffline: (cb: () => void) => () => void;
  };

  // ─── Developer service announcements ─────────────────────────────────────────
  serviceAnnouncements: {
    /** Never rejects for feed/network problems; `offline` / `error` mean "keep what you have". */
    fetch: () => Promise<ServiceAnnouncementFetchResult>;
    /** Opens only an https link present in the last validated feed; false otherwise. */
    openUrl: (url: string) => Promise<boolean>;
  };

  // ─── Local vector map overlays (KML / KMZ / GeoJSON) ─────────────────────────
  mapOverlays: {
    /** Opens the OS file dialog in main; the renderer never supplies a path. */
    import: () => Promise<MapOverlayImportResult>;
  };

  // ─── Offline map tile cache ──────────────────────────────────────────────────
  offlineMaps: {
    estimate: (req: {
      bounds: { north: number; south: number; east: number; west: number };
      minZoom: number;
      maxZoom: number;
      basemapId: MapSourceId;
      /** Legacy flag; current basemap sources do not serve retina variants. */
      retina?: boolean;
    }) => Promise<{ tileCount: number; sizeEstimateBytes: number; withinCaps: boolean }>;
    download: (req: {
      bounds: { north: number; south: number; east: number; west: number };
      minZoom: number;
      maxZoom: number;
      basemapId: MapSourceId;
      /** Legacy flag; current basemap sources do not serve retina variants. */
      retina?: boolean;
    }) => Promise<{ jobId: string }>;
    cancel: (jobId: string) => Promise<{ cancelled: boolean }>;
    status: () => Promise<{
      activeJobs: {
        jobId: string;
        source: MapSourceId;
        completed: number;
        total: number;
        failed: number;
        bytes: number;
        paused: boolean;
      }[];
      stats: { tileCount: number; diskBytes: number };
      regions: {
        id: string;
        basemapId: MapSourceId;
        bounds: { north: number; south: number; east: number; west: number };
        minZoom: number;
        maxZoom: number;
        completedAt: number;
        tileCount: number;
      }[];
      sources: Record<string, { tileCount: number; diskBytes: number }>;
    }>;
    clear: (source?: MapSourceId | 'all') => Promise<{ ok: boolean }>;
    /** User-confirmed custom XYZ sources and imported MBTiles packages (main-process allowlist). */
    custom: {
      list: () => Promise<CustomMapSourceInfo[]>;
      addXyz: (req: AddXyzSourceRequest) => Promise<CustomMapSourceResult>;
      setAllowOfflineDownload: (
        req: SetAllowOfflineDownloadRequest,
      ) => Promise<CustomMapSourceResult>;
      remove: (id: string) => Promise<{ ok: boolean }>;
      /** Opens the OS file dialog in main; the renderer never supplies a path. */
      pickMbtiles: () => Promise<MbtilesPickResult>;
      importMbtiles: (req: ImportMbtilesRequest) => Promise<CustomMapSourceResult>;
      /** PMTiles: the archive is referenced in place, never copied. */
      pickPmtiles: () => Promise<PmtilesPickResult>;
      importPmtiles: (req: ImportPmtilesRequest) => Promise<CustomMapSourceResult>;
    };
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
    ) => () => void;
    onDone: (
      cb: (info: {
        jobId: string;
        completed: number;
        failed: number;
        bytes: number;
        cancelled: boolean;
      }) => void,
    ) => () => void;
    onError: (cb: (info: { jobId: string; message: string }) => void) => () => void;
  };

  // ─── Meshtastic XMODEM (local radio file transfer) ───────────────────────────
  meshtasticXmodem: {
    pickUploadFile: () => Promise<{ filename: string; data: Uint8Array } | null>;
    saveDownloadFile: (
      filename: string,
      data: Uint8Array,
    ) => Promise<{ success: boolean; path?: string }>;
  };

  // ─── RNode flasher (ESP32 firmware backup save) ──────────────────────────────
  flasher: {
    saveFirmwareBackup: (filename: string, data: Uint8Array) => Promise<FirmwareBackupSaveResult>;
  };

  // ─── Connection status ───────────────────────────────────────────────────────
  /** `connectionType` is the renderer's ConnectionType (ble/serial/tcp/http) when known. */
  notifyDeviceConnected: (
    source?: 'meshtastic' | 'meshcore',
    connectionType?: string | null,
  ) => void;
  notifyDeviceDisconnected: (source?: 'meshtastic' | 'meshcore') => void;
  /**
   * Sync native tray / dock chrome. Pass a count for unread-only, or
   * `{ unread, connectionAttention }` when Connection ZapOff should paint the tray.
   */
  setTrayUnread: (
    countOrStatus: number | { unread: number; connectionAttention?: boolean },
  ) => void;
  quitApp: () => Promise<void>;
  /** Full process relaunch. */
  restartApp: () => Promise<void>;

  // ─── Native OS notifications ─────────────────────────────────────────────────
  notify: {
    show: (title: string, body: string) => Promise<void>;
  };

  notificationSounds: NotificationSoundsApi;

  // ─── Main-owned secure secret storage ───────────────────────────────────────
  secureSecrets: {
    status: () => Promise<{ available: boolean; persistent: boolean }>;
    list: () => Promise<string[]>;
    getAll: () => Promise<Record<string, string>>;
    get: (key: string) => Promise<string | null>;
    set: (
      key: string,
      value: string,
      requirePersistent?: boolean,
    ) => Promise<{ available: boolean; persistent: boolean; verified: boolean }>;
    remove: (key: string) => Promise<void>;
    migrateLegacyIdentityCiphertext: (
      ciphertext: string,
    ) => Promise<{ available: boolean; persistent: boolean; verified: boolean }>;
    migrateLegacyBackupCiphertext: (
      protocol: 'meshcore' | 'meshtastic',
      id: number,
      format: 'per-node' | 'meshtastic-single',
      ciphertext: string,
    ) => Promise<{ available: boolean; persistent: boolean; verified: boolean }>;
  };

  // ─── App settings ────────────────────────────────────────────────────────────
  appSettings: {
    getLoginItem: () => Promise<{ openAtLogin: boolean }>;
    setLoginItem: (openAtLogin: boolean) => Promise<void>;
    /** Read all SQLite-backed app settings as raw string key/value pairs. */
    getAll: () => Promise<Record<string, string>>;
    /** Write a single SQLite-backed app setting. Keys are allow-listed in main. */
    set: (key: string, value: string) => Promise<{ changes: number }>;
    /** Remove an allow-listed SQLite-backed app setting. */
    remove: (key: string) => Promise<{ changes: number }>;
  };

  // ─── OS emoji panel ──────────────────────────────────────────────────────────
  getPlatform: () => string;
  showEmojiPanel: () => Promise<void>;

  // ─── Microphone / camera (OS privacy + Chromium media) ───────────────────────
  media: {
    ensureMicrophoneAccess: () => Promise<{ granted: boolean; status: string }>;
    ensureCameraAccess: () => Promise<{ granted: boolean; status: string }>;
  };

  // ─── System clipboard (main process; renderer Async Clipboard API is unreliable in Electron) ─
  clipboard: {
    writeText: (text: string) => Promise<void>;
    readText: () => Promise<string>;
  };

  // ─── Power events ────────────────────────────────────────────────────────────
  onPowerSuspend: (cb: () => void) => () => void;
  onPowerResume: (cb: () => void) => () => void;

  /** Spellchecker context-menu pick — syncs React-controlled inputs after replaceMisspelling. */
  onSpellcheckReplace: (cb: (payload: SpellcheckReplacePayload) => void) => () => void;

  /** Renderer liveness ping for hang detection (resume + visible-window stall). */
  sendRendererHeartbeat: (payload?: { ts: number; hidden?: boolean }) => Promise<void>;
  /** Main-process uptime in seconds (for long-session restart nudge). */
  getProcessUptimeSec: () => Promise<number>;
  /**
   * App-process diagnostics (IPC `app:*`).
   * Liveness fields for support debug snapshots — namespaced (not root).
   */
  app: {
    getRendererLiveness: () => Promise<RendererLivenessSnapshot>;
    /** Restore, show and focus the calling window (desktop notification click). */
    focusWindow: () => Promise<void>;
    /** Flash the taskbar / bounce the dock until the window is focused (unseen MAYDAY/URGENT). */
    requestAttention: () => Promise<void>;
    /**
     * Capture a V8 heap snapshot of this renderer into `userData/diagnostics/` (pauses the UI for
     * the duration; the file contains in-memory message text). Refused while DevTools is open.
     */
    captureRendererHeapSnapshot: () => Promise<HeapSnapshotResult>;
    /** Reveal the last snapshot this session wrote in the OS file manager; false when none. */
    revealRendererHeapSnapshot: () => Promise<boolean>;
  };

  /** App-data storage cleanup (old logs, caches, snapshots, legacy leftovers). */
  appData: {
    cleanupSummary: () => Promise<AppDataCleanupSummary>;
    cleanup: (categories: readonly AppDataCleanupCategoryId[]) => Promise<AppDataCleanupResult>;
  };

  // ─── MeshCore TCP bridge ─────────────────────────────────────────────────────
  meshcore: {
    tcp: {
      connect: (host: string, port: number) => Promise<void>;
      /**
       * Write one companion frame. Rejects with `meshcore:tcp-write: no active socket` when main
       * has no socket (reconnect race); main resolves a sentinel so Electron does not log a
       * handler error. Do not replay the payload on a later socket.
       */
      write: (bytes: number[]) => Promise<void>;
      disconnect: () => Promise<void>;
      onData: (cb: (bytes: Uint8Array) => void) => () => void;
      onDisconnected: (cb: () => void) => () => void;
    };
    ws: {
      connect: (url: string) => Promise<void>;
      write: (bytes: number[]) => Promise<void>;
      disconnect: () => Promise<void>;
      onData: (cb: (bytes: Uint8Array) => void) => () => void;
      onDisconnected: (cb: () => void) => () => void;
    };
    openJsonFile: () => Promise<string | null>;
  };

  /** MeshCom EXTUDP (:1799) + KISS/TCP (:8001) bridges. */
  meshcom: {
    openContactsImportFile: () => Promise<string | null>;
    udp: {
      connect: (host: string) => Promise<void>;
      write: (bytes: number[]) => Promise<void>;
      disconnect: () => Promise<void>;
      /** Passive write→first-datagram latency from the EXTUDP bridge (null until a reply is seen). */
      getLinkMeter: () => Promise<{ rttMs: number | null }>;
      onData: (cb: (bytes: Uint8Array) => void) => () => void;
      onDisconnected: (cb: () => void) => () => void;
    };
    tcp: {
      connect: (host: string, port: number) => Promise<void>;
      /**
       * Write one KISS/TCP frame. Rejects with `meshcom:tcp-write: no active socket` when main
       * has no socket (reconnect race); main resolves a sentinel so Electron does not log a
       * handler error. Do not replay the payload on a later socket.
       */
      write: (bytes: number[]) => Promise<void>;
      disconnect: () => Promise<void>;
      onData: (cb: (bytes: Uint8Array) => void) => () => void;
      onDisconnected: (cb: () => void) => () => void;
    };
  };

  // ─── Meshtastic HTTP bridge ───────────────────────────────────────────────────
  http: {
    preflight: (host: string, tls: boolean) => Promise<void>;
    connect: (host: string, tls: boolean) => Promise<void>;
    write: (bytes: number[] | Uint8Array) => Promise<void>;
    disconnect: () => Promise<void>;
    onData: (cb: (bytes: Uint8Array) => void) => () => void;
  };

  /**
   * Host↔radio link-quality probes (Connection panel meter).
   * HTTP/TCP connect probes return RTT in ms, or null when the probe fails / times out.
   * Live TCP sessions use getSessionMeter (passive write→data EWMA) — never a second connect.
   */
  hostLink: {
    probeHttpRtt: (host: string, tls: boolean) => Promise<number | null>;
    probeTcpRtt: (host: string, port: number) => Promise<number | null>;
    getSessionMeter: (
      protocol: 'meshtastic' | 'meshcore' | 'meshcom',
    ) => Promise<{ rttMs: number | null } | null>;
  };

  // ─── Meshtastic TCP bridge ────────────────────────────────────────────────────
  meshtastic: {
    tcp: {
      connect: (host: string, port: number) => Promise<void>;
      /**
       * Write one length-prefixed toRadio frame. Rejects with
       * `meshtastic:tcp-write: no active socket` when main has no socket
       * (reconnect race). Main resolves a sentinel so Electron does not log
       * handler [error]; preload maps that to this rejection. Do not replay
       * the payload on a later socket.
       */
      write: (bytes: number[]) => Promise<void>;
      disconnect: () => Promise<void>;
      onData: (cb: (bytes: Uint8Array) => void) => () => void;
      onDisconnected: (cb: () => void) => () => void;
    };
  };

  // ─── Place lookup (weather forecast map layer) ──────────────────────────────
  geo: {
    resolvePlace: (request: GeoResolvePlaceRequest) => Promise<GeoResolvedPlace | null>;
    locatePoint: (request: GeoLocatePointRequest) => Promise<GeoLocatedPlace | null>;
    boundaryPacks: {
      list: () => Promise<BoundaryPackInfo[]>;
      pick: () => Promise<BoundaryPackPickResult>;
      import: (request: ImportBoundaryPackRequest) => Promise<BoundaryPackInfo>;
      remove: (id: string) => Promise<{ ok: boolean }>;
    };
  };

  // ─── Internet weather (map overlays; main-side fetches) ─────────────────────
  weather: {
    pointForecast: (request: WeatherPointRequest) => Promise<WeatherResult<WeatherPointForecast>>;
    grid: (request: WeatherGridRequest) => Promise<WeatherResult<WeatherGrid>>;
    radarFrames: (request: WeatherRadarFramesRequest) => Promise<WeatherResult<RadarFrames>>;
    clearMemoryCache: () => Promise<{ ok: true }>;
  };

  // ─── Terrain elevation / LOS profile (map tool; main-side fetches + HGT cache)
  elevation: {
    sampleProfile: (
      request: ElevationProfileRequest,
    ) => Promise<ElevationResult<ElevationProfileResult>>;
    estimateHgt: (
      request: ElevationHgtEstimateRequest,
    ) => Promise<ElevationResult<ElevationHgtEstimate>>;
    downloadHgt: (
      request: ElevationHgtEstimateRequest & { jobId?: string },
    ) => Promise<ElevationResult<{ completed: number; failed: number }>>;
    cancelHgtDownload: (jobId: string) => Promise<{ ok: boolean }>;
    cacheStats: () => Promise<ElevationCacheStats>;
    clearCache: () => Promise<{ ok: true }>;
    onHgtProgress: (cb: (progress: ElevationHgtProgress) => void) => () => void;
  };

  // ─── GPS / position export ───────────────────────────────────────────────────
  gps: {
    exportGpx: (opts?: { nodeId?: number; sinceMs?: number }) => Promise<{
      success: boolean;
      path?: string;
      reason?: 'empty' | 'cancelled' | 'no_db' | 'no_window';
    }>;
  };

  // ─── MECP received audit log ─────────────────────────────────────────────────
  mecp: {
    appendReceived: (entry: {
      protocol: string;
      severity: number | null;
      drill: boolean;
      from?: string;
      channel?: number | string;
      payload: string;
      decoded?: string;
      direction?: 'received' | 'rebroadcast';
      toProtocol?: string;
      toChannel?: number | string;
      bidirectional?: boolean;
      messageId?: string;
      /** Sender is on the local MECP blocklist (audited only). */
      blocked?: boolean;
    }) => Promise<{ ok: true }>;
    exportReceivedLog: () => Promise<{
      success: boolean;
      path?: string;
      reason?: 'empty' | 'cancelled' | 'error';
    }>;
  };

  // ─── Chat export ─────────────────────────────────────────────────────────────
  chat: {
    export: (messages: ChatExportMessage[]) => Promise<{ success: boolean; path?: string }>;
    exportHistory: (request: ChatHistoryExportRequest) => Promise<ChatHistoryExportResult>;
    saveReticulumAttachment: (opts: {
      fileName: string;
      mimeType?: string;
      dataBase64: string;
      /** When false, save under app userData without a dialog. */
      promptSave?: boolean;
    }) => Promise<{ success: boolean; path?: string }>;
    showItemInFolder: (filePath: string) => Promise<{ ok: boolean }>;
    readReticulumAttachmentAsDataUrl: (
      opts: ReadReticulumAttachmentAsDataUrlOpts,
    ) => Promise<ReadReticulumAttachmentAsDataUrlResult>;
    /** Read a jailed OggS audio attachment (≤256 KiB) as base64. */
    readReticulumAttachmentBytes: (filePath: string) => Promise<ReadReticulumAttachmentBytesResult>;
    linkPreview: {
      fetch: (url: string) => Promise<{
        title: string;
        description?: string;
        image?: string;
        kind?: 'image';
      } | null>;
    };
    outbox: {
      list: (protocol: string) => Promise<OutboxEntry[]>;
      add: (entry: OutboxEntryInput) => Promise<OutboxEntry>;
      updateStatus: (
        id: number,
        status: OutboxStatus,
        error?: string,
        nextRetryAt?: number,
        attemptCount?: number,
      ) => Promise<void>;
      remove: (id: number) => Promise<void>;
    };
  };

  // ─── TAK server ──────────────────────────────────────────────────────────────
  tak: {
    start: (settings: TAKSettings) => Promise<void>;
    stop: () => Promise<void>;
    getStatus: () => Promise<TAKServerStatus>;
    /** Persisted server settings, or null when none were saved. */
    getSettings: () => Promise<TAKSettings | null>;
    getConnectedClients: () => Promise<TAKClientInfo[]>;
    generateDataPackage: () => Promise<void>;
    regenerateCertificates: () => Promise<void>;
    /** Up to `TAK_NODE_UPDATE_BATCH_MAX` updates; dropped in main while no TAK sink is active. */
    pushNodeUpdates: (nodes: TAKNodeUpdate[]) => Promise<void>;
    onStatus: (cb: (status: TAKServerStatus) => void) => () => void;
    onClientConnected: (cb: (client: TAKClientInfo) => void) => () => void;
    onClientDisconnected: (cb: (clientId: string) => void) => () => void;
    /** A connected client's info changed (its callsign, once its first unit event arrives). */
    onClientUpdated: (cb: (client: TAKClientInfo) => void) => () => void;
    /** Unexpired CoT contacts received from local ATAK clients and the remote TAK server. */
    getContacts: () => Promise<TAKContact[]>;
    /** Batched contact changes, at most about once per second. */
    onContacts: (cb: (update: TAKContactsUpdate) => void) => () => void;
    /**
     * A GeoChat message a local TAK client sent. The renderer sends it on the mesh only when its
     * room is bridged to a channel that allows sending.
     */
    onInboundChat: (cb: (message: TAKInboundChat) => void) => () => void;
    /** Start (or restart) the relay to a remote TAK server; saves the settings. */
    remoteStart: (settings: TAKRemoteSettings) => Promise<void>;
    remoteStop: () => Promise<void>;
    remoteGetStatus: () => Promise<TAKRemoteStatus>;
    /** Saved relay settings, or null when none were saved. */
    remoteGetSettings: () => Promise<TAKRemoteSettings | null>;
    remoteGetCredentials: () => Promise<TAKRemoteCredentialSummary>;
    /**
     * Open a file chooser for PEM / DER / PKCS#12 credentials and store them in main.
     * Resolves null when the chooser is cancelled. Key material never reaches the renderer.
     */
    remoteImportCredentials: (password?: string) => Promise<TAKRemoteCredentialSummary | null>;
    /**
     * Enroll for a client certificate with a TAK Server username and password (as ATAK does).
     * The key is generated and kept in main; the password is not stored.
     */
    remoteEnroll: (request: TAKEnrollmentRequest) => Promise<TAKRemoteCredentialSummary>;
    remoteClearCredentials: () => Promise<TAKRemoteCredentialSummary>;
    onRemoteStatus: (cb: (status: TAKRemoteStatus) => void) => () => void;
    /** Deliver one message heard on a served channel to TAK clients; dropped with no sink. */
    pushChatMessage: (message: TAKChannelChatMessage) => Promise<void>;
    /**
     * Replace the mesh channels served to TAK clients. Each is announced to clients as a
     * contact; ignored while no sink has started.
     */
    setChatChannels: (channels: TakChatChannel[]) => Promise<void>;
    /**
     * Name the previous version's GeoChat rooms, whose contacts TAK clients should drop;
     * ignored while no sink has started.
     */
    retireChatRooms: (rooms: string[]) => Promise<void>;
    /** Deliver one direct message heard from a companion to TAK clients; dropped with no sink. */
    pushDirectMessage: (message: TAKDirectMessage) => Promise<void>;
    /**
     * Set the radios whose companions TAK clients may message; ignored while no sink has
     * started.
     */
    setDirectMessaging: (protocols: TakDmProtocol[]) => Promise<void>;
    /**
     * Report how a TAK client's direct message ended, so its device gets a receipt or a note;
     * dropped with no sink.
     */
    dmStatus: (update: TakDmStatusUpdate) => Promise<void>;
    /**
     * Set the peers this app has a direct conversation with, which TAK clients may message even
     * with no marker; ignored while no sink has started.
     */
    setDirectPeers: (peers: TakDirectPeer[]) => Promise<void>;
    /**
     * Replace the open MECP emergencies shown as markers on TAK clients' maps; ignored while no
     * sink has started.
     */
    setIncidentMarkers: (markers: TakIncidentMarker[]) => Promise<void>;
    /** How relayed nodes are styled: user unit filters over each node's advertised role. */
    getStyleSettings: () => Promise<TakStyleSettings>;
    /** Validate, save, and apply style settings; resolves with what was saved. */
    setStyleSettings: (settings: TakStyleSettings) => Promise<TakStyleSettings>;
  };

  // ─── Reticulum sidecar ───────────────────────────────────────────────────────
  reticulum: {
    start: (opts?: ReticulumSidecarStartOptions) => Promise<ReticulumSidecarStatus>;
    stop: () => Promise<void>;
    getStatus: () => Promise<ReticulumSidecarStatus>;
    /** Drop latched TCP/TX issues for interfaces not in the enabled set; returns updated status. */
    syncInterfaceIssueScope: (enabledInterfaceNames: string[]) => Promise<ReticulumSidecarStatus>;
    /**
     * Clear BLE bond/pairing and TCP connect/RST/EOF latches after named interfaces report online.
     * Only failures latched at or before `observedAtMs` are cleared.
     * Returns updated sidecar status (emits onStatus when the alert changes).
     */
    clearInterfaceIssuesForOnlineInterfaces: (
      onlineInterfaceNames: string[],
      observedAtMs: number,
    ) => Promise<ReticulumSidecarStatus>;
    proxyGet: (apiPath: string) => Promise<unknown>;
    proxyPost: (apiPath: string, body: unknown) => Promise<unknown>;
    proxyPut: (apiPath: string, body: unknown) => Promise<unknown>;
    proxyDelete: (apiPath: string) => Promise<unknown>;
    /** Dedicated factory reset (blocked on generic proxyPost). UI must confirm first. */
    factoryReset: () => Promise<unknown>;
    readDefaultConfigFile: () => Promise<{ path: string | null; content: string | null }>;
    /** Read-only probe for a system rnsd / other Reticulum app (never writes its config). */
    detectSystemInstance: () => Promise<SystemReticulumInstance>;
    showConfigImportDialog: () => Promise<{ path: string | null; content: string | null }>;
    showIdentityImportDialog: () => Promise<ReticulumIdentityImportDialogResult>;
    showIdentityBackupImportDialog: () => Promise<ReticulumIdentityBackupImportDialogResult>;
    saveIdentityExportDialog: (opts: {
      defaultPath: string;
      contentBase64: string;
    }) => Promise<ReticulumIdentityExportSaveResult>;
    /** Save dialog + write of the blocked-contact list. `path` is null when cancelled. */
    saveBlocklistDialog: (
      hashes: string[],
    ) => Promise<{ path: string | null; error: string | null }>;
    /**
     * Open dialog + bounded read + parse of a blocklist file. `hashes` is null when
     * cancelled or unreadable; `skipped` counts entries rejected while parsing.
     */
    openBlocklistDialog: () => Promise<{
      hashes: string[] | null;
      skipped: number;
      error: string | null;
    }>;
    /** Pick a Nomad site root or pages directory for watched hosting. */
    showNomadContentSourceDialog: () => Promise<{ canceled: boolean; path: string | null }>;
    /**
     * Apply Nomad watched content source. Path must match the last
     * {@link showNomadContentSourceDialog} result (picker capability).
     */
    setNomadContentSource: (path: string) => Promise<unknown>;
    validateConfig: () => Promise<ReticulumConfigValidateResult>;
    onEvent: (cb: (event: ReticulumSidecarEvent) => void) => () => void;
    /**
     * High-rate LXST PCM receive frames (`voice.audio` via `/ws/voice`).
     * Not delivered on {@link onEvent} / shared `/ws`.
     */
    onVoiceAudio: (cb: (event: ReticulumSidecarEvent) => void) => () => void;
    onStatus: (cb: (status: ReticulumSidecarStatus) => void) => () => void;
    /** Local RRC hub hosting controls (`/api/v1/rrc/hub/*`). */
    rrcHub: {
      getStatus: () => Promise<RrcHubStatusResponse>;
      updateConfig: (config: RrcHubConfig) => Promise<RrcHubStatusResponse>;
      setEnabled: (enabled: boolean) => Promise<RrcHubStatusResponse>;
      announceNow: () => Promise<RrcHubStatusResponse>;
      regenerateIdentity: () => Promise<RrcHubStatusResponse>;
      listRooms: () => Promise<RrcHubRoomsResponse>;
      upsertRoom: (room: RrcHubRoomRow & { create_only?: boolean }) => Promise<RrcHubRoomsResponse>;
      deleteRoom: (name: string) => Promise<RrcHubRoomsResponse>;
      listPeople: (query: string) => Promise<RrcHubPeopleResponse>;
      listBans: () => Promise<RrcHubBansResponse>;
      listAudit: () => Promise<RrcHubAuditResponse>;
      clearAudit: () => Promise<RrcHubAuditResponse>;
      moderate: (request: RrcHubModerationRequest) => Promise<RrcHubModerationResponse>;
    };
    /** Thin typed wrappers over proxyGet/proxyPost for RRC. */
    rrc: {
      listHubs: () => Promise<{ hubs: RrcHubInfo[] }>;
      upsertHub: (
        opts: RrcUpsertHubRequest,
      ) => Promise<{ ok: boolean; hub?: RrcHubInfo; error?: string }>;
      setFavorite: (
        destHash: string,
        favorited: boolean,
      ) => Promise<{ ok: boolean; error?: string }>;
      connect: (opts: RrcConnectRequest) => Promise<{ ok: boolean; error?: string }>;
      disconnect: (opts?: RrcDisconnectRequest) => Promise<{ ok: boolean }>;
      getStatus: () => Promise<RrcMultiSessionSnapshot>;
      join: (opts: RrcJoinRequest) => Promise<{ ok: boolean; error?: string }>;
      part: (opts: RrcPartRequest) => Promise<{ ok: boolean; error?: string }>;
      send: (opts: RrcSendRequest) => Promise<RrcSendResponse>;
      setNickname: (opts: RrcSetNicknameRequest) => Promise<{ ok: boolean; error?: string }>;
      getRooms: (hubDestHash?: string) => Promise<{ rooms: RrcSessionSnapshot['rooms'] }>;
    };
    /** Thin typed wrappers over proxyGet/proxyPost for rnsh (remote shell). */
    rnsh: {
      connect: (opts: RnshConnectRequest) => Promise<RnshConnectResponse>;
      input: (opts: RnshInputRequest) => Promise<RemoteOkResponse>;
      resize: (opts: RnshResizeRequest) => Promise<RemoteOkResponse>;
      disconnect: (opts: RnshDisconnectRequest) => Promise<RemoteOkResponse>;
      getStatus: () => Promise<RnshStatusResponse>;
    };
    /** LXST voice (rsLXST telephony) — thin wrappers over `/api/v1/voice/*`. */
    voice: {
      getStatus: () => Promise<VoiceStatusResponse>;
      call: (opts: VoiceCallRequest) => Promise<VoiceOkResponse>;
      answer: () => Promise<VoiceOkResponse>;
      reject: () => Promise<VoiceOkResponse>;
      hangup: () => Promise<VoiceOkResponse>;
      mute: (opts: VoiceMuteRequest) => Promise<VoiceOkResponse>;
      sendAudio: (opts: VoiceAudioRequest) => Promise<VoiceOkResponse>;
    };
    /**
     * LXMF voice memos (FIELD_AUDIO Ogg Opus). Dedicated IPC — generic proxyPost
     * rejects `/api/v1/voice/memo/*` paths so memo PCM does not share the proxy bucket.
     */
    voiceMemo: {
      start: () => Promise<VoiceMemoStartResponse>;
      sendAudio: (opts: VoiceMemoAudioRequest) => Promise<VoiceMemoOkResponse>;
      stop: (opts: VoiceMemoSessionRequest) => Promise<VoiceMemoOkResponse>;
      cancel: (opts: VoiceMemoSessionRequest) => Promise<VoiceMemoOkResponse>;
    };
    /**
     * LRGP games (lrgp-rs). Dedicated IPC channels — generic `proxyGet`/`proxyPost`
     * reject `/api/v1/games/*` so session polls/moves do not share the 900/min proxy bucket.
     */
    games: {
      getStatus: () => Promise<GamesStatusResponse>;
      listApps: () => Promise<{ apps?: GamesAppManifest[] } | GamesStatusResponse>;
      listSessions: (peer?: string) => Promise<GamesListSessionsResponse>;
      getSession: (sessionId: string) => Promise<GamesSessionDetailResponse>;
      sendAction: (opts: GamesActionRequest) => Promise<GamesActionResult>;
      resend: (sessionId: string) => Promise<GamesActionResult | GamesOkResponse>;
      markRead: (sessionId: string) => Promise<GamesOkResponse>;
      deleteSession: (sessionId: string) => Promise<GamesOkResponse>;
    };
    /**
     * rncp (file transfer). `send` / `fetch` / `setListener` are picker-backed
     * (path must match the last `showOpenFileDialog` / `showSaveDirectoryDialog`
     * result) — see `reticulum-remote-paths.ts`.
     */
    rncp: {
      send: (opts: RncpSendRequest) => Promise<RncpSendResponse>;
      fetch: (opts: RncpFetchRequest) => Promise<RncpSendResponse>;
      cancel: (opts: RncpTransferIdRequest) => Promise<RemoteOkResponse>;
      accept: (opts: RncpTransferIdRequest) => Promise<unknown>;
      reject: (opts: RncpTransferIdRequest) => Promise<RemoteOkResponse>;
      getStatus: () => Promise<RncpStatusResponse>;
      getListener: () => Promise<RncpListenerStatus>;
      setListener: (opts: RncpListenerRequest) => Promise<RemoteOkResponse>;
      /** Force one `rncp.receive` announce while the inbound listener is enabled. */
      announce: () => Promise<RemoteOkResponse>;
      /** Pick a local file to send. */
      showOpenFileDialog: () => Promise<RemoteFileDialogResult>;
      /** Pick a local directory for listener save_dir / fetch_jail or fetch save_path. */
      showSaveDirectoryDialog: () => Promise<RemoteFileDialogResult>;
      /** Reveal a path in the OS file manager; must match a prior picker result. */
      revealInFolder: (path: string) => Promise<RemoteOkResponse>;
    };
    /** rngit (Git over Reticulum) picker-backed paths + jobs. */
    rngit: {
      chooseCloneParent: () => Promise<RemoteFileDialogResult>;
      clone: (opts: { url: string; parent_dir: string; name?: string }) => Promise<unknown>;
      startJob: (opts: { kind: 'update' | 'push_all'; [key: string]: unknown }) => Promise<unknown>;
      chooseDownloadDir: () => Promise<RemoteFileDialogResult>;
      downloadRelease: (opts: {
        url: string;
        tag: string;
        artifact: string;
        dest_dir: string;
        expected_signer?: string;
      }) => Promise<unknown>;
      chooseHostContentSource: () => Promise<RemoteFileDialogResult>;
      setHostContentSource: (path: string) => Promise<unknown>;
      revealPath: (path: string) => Promise<RemoteOkResponse>;
    };
    /** Remote identity + rnsh/rncp path-capability gating. */
    remote: {
      pathCapability: (opts: RemotePathCapabilityRequest) => Promise<PathCapability>;
      getIdentity: () => Promise<RemoteIdentityResponse>;
    };
  };

  // ─── Quantlinks integration ────────────────────────────────────────────────
  quantlinks: {
    status: () => Promise<QuantlinksStatus>;
    chooseNodeStateDir: () => Promise<{ selected: boolean }>;
    pairingBegin: (label?: string) => Promise<QuantlinksPairingInfo>;
    remotePairingBegin: (invitation: QuantlinksRemoteInvitation) => Promise<QuantlinksPairingInfo>;
    pairingPoll: () => Promise<QuantlinksPairingPollResult>;
    listResources: (kind: string) => Promise<{ resources: QuantlinksResourceSnapshot[] }>;
    applyChange: (request: {
      resource: string;
      expectedRevision: number;
      set: Record<string, unknown>;
    }) => Promise<{ outcome: unknown }>;
    listObjects: (mailbox: string) => Promise<{ objects: QuantlinksObjectSummary[] }>;
    downloadSave: (request: {
      mailbox: string;
      objectId: number[];
      offset?: number;
      length?: number;
    }) => Promise<{
      saved: boolean;
      destination?: string;
      mode?: QuantlinksProtectionMode;
      filename?: string;
    }>;
  };

  // ─── Reticulum identity vault ────────────────────────────────────────────────
  vault: {
    setPasscode: (passcode: string, secret: string) => Promise<IdentityVaultActionResult>;
    unlock: (passcode: string) => Promise<IdentityVaultActionResult>;
    lock: () => Promise<IdentityVaultActionResult>;
    status: () => Promise<IdentityVaultStatus>;
  };

  // ─── Deep links (custom protocol) ───────────────────────────────────────────
  deepLink: {
    onOpenUrl: (cb: (url: string) => void) => () => void;
  };

  // ─── Support / bug-report bundles ───────────────────────────────────────────
  support: {
    exportBundle: (mode: SupportBundleMode, debugSnapshotJson: string) => Promise<string | null>;
  };

  // ─── Log panel ───────────────────────────────────────────────────────────────
  log: {
    getPath: () => Promise<string>;
    getRecentLines: () => Promise<LogEntry[]>;
    /** Aggregate-only summary of the rotated/backup log (`mesh-client.log.1`). */
    getBackupLogSummary?: (protocol: MeshProtocol) => Promise<BackupLogSummary>;
    clear: () => Promise<void>;
    export: () => Promise<string | null>;
    onLine: (cb: (entry: LogEntry) => void) => () => void;
    /** Whether debug/info/log are persisted (warn/error always are). */
    isVerboseEnabled: () => Promise<boolean>;
    /** Opens the connection-only debug window (file-only; auto-reverts). Default 10 minutes. */
    startConnectionDebugCapture: (durationMs?: number) => Promise<ConnectionDebugCaptureStatus>;
    getConnectionDebugCaptureStatus: () => Promise<ConnectionDebugCaptureStatus>;
    /** Refcount live `log:line` IPC while the Log panel listens. */
    setLineInterest: (delta: 1 | -1) => Promise<number>;
    onVerboseChanged: (cb: (enabled: boolean) => void) => () => void;
    /** Main-process log line: `[Connection] …` + runtime tag (sanitized in main). */
    logDeviceConnection: (detail: string) => Promise<void>;
  };

  // ─── Hobbyist gaps pack (stubs filled by feature workstreams) ───────────────
  meshProfiles: {
    list: () => Promise<MeshProfileRecord[]>;
    create: (name: string, notes?: string) => Promise<MeshProfileRecord>;
    rename: (id: MeshProfileId, name: string) => Promise<MeshProfileRecord>;
    archive: (id: MeshProfileId) => Promise<void>;
    setActive: (id: MeshProfileId | null) => Promise<void>;
  };
  deviceBackup: {
    exportDialog: (payload: DeviceBackupExportRequest) => Promise<DeviceBackupExportDialogResult>;
    importDialog: () => Promise<DeviceBackupImportDialogResult>;
  };
  localApi: {
    getStatus: () => Promise<LocalApiStatus>;
    setEnabled: (enabled: boolean) => Promise<LocalApiStatus>;
    setAuthEnabled: (enabled: boolean) => Promise<LocalApiStatus>;
    setCredentials: (creds: LocalApiCredentialsInput) => Promise<LocalApiStatus>;
    forgetCredentials: () => Promise<LocalApiStatus>;
    getListenInfo: () => Promise<LocalApiListenInfo>;
    /** Live status pushes when enable/auth/credentials/listen changes. */
    onStatus: (listener: (status: LocalApiStatus) => void) => () => void;
    onSendRequest: (
      listener: (payload: { id: string; body: LocalApiSendBody }) => void,
    ) => () => void;
    respondSend: (
      id: string,
      result: { ok: true; messageId?: string } | { ok: false; error: string },
    ) => void;
    /** Publish validated live events to WebSocket subscribers. */
    publishEvents: (events: LocalApiRendererEvent[]) => void;
    /** Tell main which identity the focused tab shows, so `/nodes` and `/messages` read its rows. */
    reportFocus: (focus: LocalApiFocus | null) => void;
    /** Report the identity directory and connection summaries for `/identities`. */
    reportIdentities: (identities: LocalApiIdentityDescriptor[]) => void;
  };
  wardrive: {
    start: (opts?: { label?: string; identityId?: string }) => Promise<WardriveSessionSummary>;
    stop: () => Promise<WardriveSessionSummary | null>;
    list: () => Promise<WardriveSessionSummary[]>;
    getActive: () => Promise<WardriveSessionSummary | null>;
    getTrack: (sessionId: string) => Promise<{
      points: {
        recordedAt: number;
        lat: number;
        lon: number;
        altM?: number | null;
        accuracyM?: number | null;
      }[];
    }>;
    recordPoint: (input: {
      sessionId: string;
      point: {
        recordedAt: number;
        lat: number;
        lon: number;
        altM?: number | null;
        accuracyM?: number | null;
      };
    }) => Promise<{ ok: boolean }>;
    recordPacket: (input: {
      sessionId: string;
      recordedAt: number;
      protocol: MeshProtocol;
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
    }) => Promise<{ ok: boolean }>;
    export: (
      sessionId: string,
      format: 'gpx' | 'geojson' | 'csv' | 'zip',
    ) => Promise<{ cancelled: boolean; path?: string }>;
    /** Deletes every wardrive session, track point and packet (Clear All Local Data). */
    clearAll: () => Promise<{ ok: true }>;
  };
}
