import {
  app,
  BrowserWindow,
  clipboard,
  crashReporter,
  dialog,
  type Event as ElectronEvent,
  ipcMain,
  Menu,
  type NativeImage,
  nativeImage,
  net,
  Notification,
  powerMonitor,
  powerSaveBlocker,
  protocol,
  screen,
  type SerialPort,
  type Session,
  shell,
  systemPreferences,
  Tray,
  type WebContents,
} from 'electron';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import zlib from 'zlib';

import type { MQTTSettings } from '../renderer/lib/types';
import {
  MESHCORE_REPEATER_CREDENTIAL_SETTING_PREFIX,
  MESHCORE_ROOM_CREDENTIAL_SETTING_PREFIX,
  MESHCORE_ROOM_LAST_POST_SETTING_PREFIX,
  MESHCORE_ROOM_SYNC_SETTING_PREFIX,
  MESHTASTIC_REMOTE_ADMIN_KEY_SETTING_PREFIX,
} from '../shared/appSettingsKeyPrefixes';
import { APP_ABOUT_TAGLINE } from '../shared/appTagline';
import { isChannelIdentityKey } from '../shared/channelIdentityKey';
import { maxQueryableChatReceiptMs, SQL_CHAT_RECEIPT_ORDER_MS } from '../shared/chatReceiptDbOrder';
import { chatReceivedAtForDb } from '../shared/chatReceivedAt';
import { clampQueryLimit } from '../shared/clampQueryLimit';
import {
  CLOSE_TO_TRAY_SETTING_KEY,
  closeToTrayEnabledFromStored,
  resolveWindowCloseAction,
} from '../shared/closeToTray';
import { normalizeValidatedHttpAuthority, parseConnectHostPort } from '../shared/connectHost';
import { clampConnectionDebugCaptureMs } from '../shared/connectionDebugCapture';
import { docsSitePageUrl } from '../shared/docsSite';
import { HOBBYIST_SETTING_KEYS } from '../shared/hobbyistGapsContracts';
import {
  IDENTITY_HYDRATION_INITIAL_NODE_LIMIT,
  IDENTITY_HYDRATION_NODE_LIMIT_MAX,
} from '../shared/identityNodeHydrationLimits';
import { NODES_LAST_HEARD_SEC_SQL, normalizeLastHeardToUnixSec } from '../shared/lastHeardUnits';
import { sanitizeMemoryGauges } from '../shared/memoryGauges';
import {
  normalizeMeshBeaconMessageMeta,
  serializeMeshBeaconMessageMeta,
} from '../shared/meshBeaconMessage';
import { findLxmUrlInArgv, isForwardableMeshClientOpenUrl } from '../shared/meshClientDeepLink';
import {
  sanitizeMeshcoreAdvLatLonForDb,
  sanitizeMeshcoreLastAdvertForDb,
} from '../shared/meshcoreContactSanitize';
import { MESHCORE_CONTACTS_BATCH_MAX } from '../shared/meshcoreContactsBatchLimit';
import { meshcoreMessageChannelIndex } from '../shared/meshcoreMessageChannel';
import { isMeshProtocol, MESH_PROTOCOL_SET, type MeshProtocol } from '../shared/meshProtocol';
import {
  normalizeOptionalMeshtasticConnectionId,
  resolveMeshtasticConnectTarget,
} from '../shared/meshtasticMqttConnections';
import type { MeshtasticWaypointInput } from '../shared/meshtasticMqttWaypoint';
import { effectiveMessageTimestampMs } from '../shared/messageTimestampSkew';
import { aggregateMqttLinkStats } from '../shared/mqttLinkStats';
import {
  DEFAULT_POWER_SAVE_MODE,
  normalizePowerSaveLinkType,
  type PowerSaveLinkType,
  type PowerSaveMode,
  powerSaveModeFromStored,
  PREVENT_SLEEP_SETTING_KEY,
  shouldHoldPowerSaveBlocker,
} from '../shared/powerSavePolicy';
import { sanitizeUnicodeReactionScalar } from '../shared/reactionEmoji';
import {
  DURABLE_RENDERER_SETTING_MAX_LENGTH,
  DURABLE_RENDERER_STORAGE_MIGRATIONS,
  isRendererStorageDeletionSetting,
  RENDERER_INDEX_URL,
  RENDERER_SCHEME,
  RENDERER_STORAGE_DELETION_SETTING_PREFIX,
} from '../shared/rendererOrigin';
import {
  parseRendererStorageDeletionState,
  RENDERER_STORAGE_DELETION_STATE_MAX_LENGTH,
} from '../shared/rendererStorageIntent';
import type { ReticulumSidecarStatus } from '../shared/reticulum-types';
import type { TAKServerStatus, TAKSettings } from '../shared/tak-types';
import { MS_PER_MINUTE } from '../shared/timeConstants';
import type { AppDataCleanupDeps, CleanupProgress } from './app-data-cleanup';
import {
  bleCoexistenceCoordinator,
  BlePeripheralConflictError,
  type BlePeripheralOwner,
  BleScanBusyError,
  type BleScanOwner,
} from './ble-coexistence-coordinator';
import { ensureCameraAccess, isAllowedCameraPrivacySettingsUrl } from './cameraAccess';
import {
  backfillChannelKeys,
  type ChannelKeyBackfillEntry,
  clearChannelMessagesByKey,
  clearMeshtasticMessagesByChannel,
} from './channelIdentityDb';
import {
  assertChatExportMessageSizes,
  formatChatExportLinesWithTotalCap,
} from './chatExportFormat';
import { outboxIdentityIdForInsert } from './chatOutboxIdentity';
import { countNodeListRows, readMeshtasticListableNodesPage } from './countNodeListRows';
import { setCrashReportDiagnosticsProvider, showCrashReportDialog } from './crash-report-dialog';
import {
  addContactToGroup,
  clearAllProfilesChatHistoryOn,
  clearMeshcoreRepeatersOn,
  clearMeshcoreRoomsOn,
  closeDatabase,
  countMeshcoreContactsOnRadioOn,
  createContactGroup,
  DB_SAVE_NODE_PATH_MAX_BYTES,
  deleteAllMeshcorePathHistory,
  deleteContactGroup,
  deleteFailedMeshcoreOutboundOn,
  deleteMeshcoreContactOn,
  deleteMeshcoreContactsByAge,
  deleteMeshcoreContactsNeverAdvertised,
  deleteMeshcoreContactsWithoutPubkeyOn,
  deleteMeshcorePathHistoryForNode,
  deleteNodesBySource,
  deleteNodesWithoutLongname,
  deleteUnresolvedMeshcoreRoomMessageOn,
  exportDatabase,
  forgetMeshcoreContactAdvertOn,
  getAllMeshcoreHopHistoryRows,
  getAllMeshcorePathHistory,
  getContactGroupMembers,
  getContactGroups,
  getDatabase,
  getDatabaseIfOpen,
  getMeshcoreContactByIdOn,
  getMeshcoreHopHistory,
  getMeshcorePathHistory,
  getMeshcoreTraceHistory,
  initDatabase,
  isDatabaseSchemaTooNewError,
  isDatabaseSchemaUpgradeDeclinedError,
  markAllMeshcoreContactsOffRadioOn,
  markMeshcoreContactOffRadioOn,
  MAX_SAVE_NODES_BATCH,
  mergeDatabase,
  type MeshcoreContactUpsertParams,
  migrateRfStubNodes,
  offloadAllMeshcoreContactsOn,
  pruneMeshcoreContactsByCount,
  pruneMeshcoreMessagesByCountOn,
  pruneMeshcorePathHistory,
  pruneMessagesByCountOn,
  prunePositionHistory,
  prunePositionHistoryPerNode,
  recordMeshcorePathOutcome,
  removeContactFromGroup,
  sanitizeExemptNodeIdsArg,
  saveMeshcoreContactsBatch,
  saveMeshcoreHopHistory,
  saveMeshcoreTraceHistory,
  saveNodeRow,
  saveNodesBatch,
  searchMeshcoreMessages,
  searchMessages,
  toNodeUpsertParams,
  updateContactGroup,
  updateMeshcoreContactAdvertOn,
  updateMeshcoreContactFavoritedOn,
  updateMeshcoreContactLastRfOn,
  updateMeshcoreContactNicknameOn,
  updateMeshcoreContactRfTransportOn,
  updateMeshcoreContactTypeOn,
  updateMeshcoreMessageStatusByKeyOn,
  updateMeshcoreMessageStatusOn,
  upsertMeshcorePathHistory,
  upsertNodePath,
  wasDatabaseCreatedThisLaunch,
} from './database';
import { finishDbIpcHandler, finishDbIpcReadHandler, getDbForIpc } from './db-ipc-lifecycle';
import { runDatabaseMaintenance } from './dbMaintenance';
import {
  clearMeshcoreDmMessages,
  clearMeshtasticDmMessages,
  parseClearDmOwnNodeIds,
  parseClearDmPeerNodeId,
} from './dmMessageClear';
import { resetDurableRendererData, seedDurableRendererSettings } from './durableRendererSettings';
import { formatDatabaseSchemaTooNewMessage, showFatalStartupError } from './fatal-startup-dialog';
import {
  type GattDiscoveredDevice,
  type GattSessionProfile,
  gattSidecarProxy,
  isGattSessionProfile,
} from './gatt-sidecar-proxy';
import { writeGattToRadio } from './gattIpcWrite';
import { formatGpxTracks, GPX_EXPORT_MAX_POINTS } from './gpxExportFormat';
import {
  isHarmlessSocketOptionError,
  isHarmlessStdioBrokenPipeError,
} from './harmlessSocketOptionError';
import { probeHttpRttMs, probeTcpRttMs } from './host-link-rtt';
import { createMeshtasticHttpBridge, httpPreflight } from './http-bridge';
import { isValidHttpHostname } from './httpHostValidation';
import { seedIncidentsOn } from './incident-database';
import { notifyAiStatusForCleanup, registerAiHandlers, stopAiForCleanup } from './ipc/ai-handlers';
import { registerDeviceBackupHandlers } from './ipc/device-backup-handlers';
import {
  clearRegisteredElevationCache,
  registerElevationIpcHandlers,
} from './ipc/elevation-handlers';
import type {
  EnvironmentTelemetryIpcDeps,
  EnvironmentTelemetryIpcHandles,
} from './ipc/environment-telemetry-handlers';
import { registerFlasherHandlers } from './ipc/flasher-handlers';
import type { GattPairingIpcDeps } from './ipc/gatt-pairing-handlers';
import { registerGeoIpcHandlers } from './ipc/geo-ipc-loader';
import { registerGpsIpcHandlers } from './ipc/gps-handlers';
import { registerIncidentIpcHandlers } from './ipc/incident-handlers';
import { registerLiveMapWindows } from './ipc/live-map-handlers';
import { registerMapOverlayIpcHandlers } from './ipc/map-overlay-handlers';
import type { MeshcomDbIpcDeps } from './ipc/meshcom-db-handlers';
import {
  registerMtMcIdentityDbIpcHandlers,
  resolvePersistedMtMcIdentityId,
} from './ipc/mt-mc-identity-db-handlers';
import { registerNotificationSoundHandlers } from './ipc/notification-sound-handlers';
import { registerOfflineMapsIpcHandlers } from './ipc/offline-maps-handlers';
import type * as QuantlinksIntegration from './ipc/quantlinks-handlers';
import { registerReticulumIpcHandlers, wireReticulumSidecarBridge } from './ipc/reticulum-handlers';
import { registerReticulumIdentityIpcHandlers } from './ipc/reticulum-identity-handlers';
import { registerRrcDbIpcHandlers } from './ipc/rrc-db-handlers';
import { registerScheduledBroadcastIpcHandlers } from './ipc/scheduled-broadcast-handlers';
import { registerServiceAnnouncementIpcHandlers } from './ipc/service-announcement-handlers';
import { registerTakIpcHandlers } from './ipc/tak-handlers';
import { registerTranslationHandlers } from './ipc/translation-handlers';
import { registerWeatherIpcHandlers } from './ipc/weather-handlers';
import { createIpcRateLimiter } from './ipcRateLimit';
import { listMeshcoreDmPeersFromDb, listMeshtasticDmPeersFromDb } from './listDmPeers';
import { snapshotLiveSessionMeter } from './live-session-meter';
import {
  formatChatHistoryExport,
  loadChatHistoryRows,
  parseChatHistoryExportRequest,
} from './loadChatHistoryExport';
import { fetchLinkPreview } from './loadFetchLinkPreview';
import { loadMeshcoreMqttAdapterClass, loadMeshcoreMqttPoolClass } from './loadMeshcoreMqttPool';
import { loadMeshtasticFeedPoolClass } from './loadMeshtasticFeedPool';
import { migrateMeshtasticNodeNumInDb } from './loadMeshtasticNodeRenumber';
import {
  flushMqttNodeUpdateCoalesceViaSibling,
  forwardMqttNodeUpdateCoalescedViaSibling,
} from './loadMqttNodeUpdateCoalesce';
import { loadValidateMqttPublishWaypointArgs } from './loadMqttPublishWaypointValidation';
import { loadPaintTrayUnreadDot } from './loadTrayUnreadDot';
import { configureUpdaterRuntime, getCheckNowFromMenu, initUpdater } from './loadUpdater';
import {
  clearLogFile,
  exportLogTo,
  flushLogBeforeQuit,
  formatRuntimeLogTag,
  forwardRendererConsoleMessage,
  getConnectionDebugCaptureStatus,
  getLogPath,
  getRecentLines,
  initLogFile,
  isVerboseLoggingEnabled,
  logDeviceConnection,
  patchMainConsole,
  sanitizeLogMessage,
  setMainWindow,
  setVerboseLoggingEnabled,
  startConnectionDebugCapture,
  VERBOSE_LOGGING_SETTING_KEY,
} from './log-service';
import { adjustLogLineInterest, resetLogLineInterest } from './logLineInterest';
import {
  appendMecpReceivedLog,
  clearMecpReceivedLog,
  isValidMecpAppendPayload,
  readMecpReceivedLogForExport,
} from './mecp-received-log';
import {
  normalizeOptionalMeshcoreConnectionId,
  resolveMeshcoreConnectionId,
  resolveMeshcoreConnectTarget,
} from './meshcore-mqtt-connection-id';
import type {
  MeshcoreMqttAdapter,
  MeshcoreMqttClientIdEvent,
  MeshcoreMqttErrorEvent,
  MeshcoreMqttStatusEvent,
  MeshcoreMqttTokenRefreshEvent,
  MeshcoreMqttWarningEvent,
} from './meshcore-mqtt-pool';
import { decodePathPayload, isPathPacket } from './meshcore-path-decoder';
import {
  isMeshcoreLastSyncedFromRadioValue,
  meshcoreContactInputToUpsertParams,
} from './meshcoreContactInput';
import {
  clearMeshcoreMessagesByChannel,
  MESHCORE_MESSAGE_CHANNEL_SQL,
  persistMeshcoreMessage,
  persistMeshcoreMessagesBatch,
  validateMeshcoreMessageLocalOrder,
} from './meshcoreMessageChannel';
import type {
  MeshtasticFeedClientIdEvent,
  MeshtasticFeedErrorEvent,
  MeshtasticFeedStatusEvent,
} from './meshtastic-mqtt-feed-pool';
import {
  deleteFailedMeshtasticOutboundOn,
  deleteMeshtasticMessageByPacketIdOn,
  persistMeshtasticMessage,
  updateMeshtasticMessagePacketIdOn,
  updateMeshtasticMessageReceivedViaOn,
  updateMeshtasticMessageStatusOn,
} from './meshtasticMessageRow';
import { ensureMicrophoneAccess, isAllowedMicrophonePrivacySettingsUrl } from './microphoneAccess';
import { resolveMqttBrokerClientId } from './mqtt-broker-client-id';
import { type CachedNode, MQTTManager, parsePsk } from './mqtt-manager';
import { isPublishProxyDataWithinLimit } from './mqtt-packet-limits';
import {
  adjustMqttBrokerRawInterest,
  getMqttBrokerRawInterest,
  resetMqttBrokerRawInterest,
} from './mqttBrokerRawInterest';
import { mtMcIdentityMatchSql, offlineIdentityIdForMtMcProtocol } from './mtMcIdentityDb';
import { CustomMapSourceStore } from './offline-maps/custom-sources';
import { CustomMapSourcesService } from './offline-maps/custom-sources-service';
import { createMeshTilesProtocolHandler } from './offline-maps/protocol';
import { createTileCache, type TileCache } from './offline-maps/tile-cache';
import { PermissionDecisionLogger } from './permissionDecisionLog';
import { readFileUpTo } from './readFileUpTo';
import { createRendererMemoryAutoSampler } from './renderer-memory-auto-sampler';
import {
  annotateRendererMemorySample,
  exportRendererMemorySamples,
  insertRendererMemorySample,
} from './renderer-memory-samples';
import { createRendererHeartbeatWatchdog } from './rendererHeartbeatWatchdog';
import {
  isAllowedRendererDeviceOrigin,
  isAllowedRendererNavigation,
  isAllowedRendererPermission,
} from './rendererNavigationPolicy';
import { createRendererOriginProtocolHandler } from './rendererOriginProtocol';
import { rendererProcessCpuPercent, rendererProcessMemoryBytes } from './rendererProcessMemory';
import {
  commitImportedRendererStorageIntents,
  writeRendererStorageDeletionState,
} from './rendererStorageIntentMigration';
import { resolveRendererLoadUrl } from './resolveRendererLoadUrl';
import {
  readReticulumAttachmentBytes,
  takeReticulumAttachmentAudioRateToken,
} from './reticulum-attachment-audio';
import {
  readReticulumAttachmentAsDataUrl,
  takeReticulumAttachmentImageRateToken,
} from './reticulum-attachment-image';
import { assertReticulumAttachmentPathJailed } from './reticulum-attachment-path';
import { writeReticulumAttachmentCacheFile } from './reticulum-attachment-store';
import { reticulumConfigDirHasEnabledLocalRadio } from './reticulum-ble-rnode-config';
import { reticulumUserConfigDir } from './reticulum-config-validate';
import { ReticulumSidecarManager } from './reticulum-sidecar-manager';
import { SecureSecretStore } from './secure-secret-store';
import {
  buildSupportBundleZip,
  defaultSupportBundleFilename,
  isSupportBundleMode,
} from './support-bundle';
import { parseMeshtasticMqttTakNodeUpdate } from './tak/node-update';
import { canAutoConnectTakRemote, loadTakRemoteSettings } from './tak/remote-settings';
import type { TakServerManager } from './tak-server-manager';
import { updateUnreadAppBadge } from './unreadAppBadge';
import { assertIpcSender, suspendIpcSender, validateIpcSender } from './validate-ipc-sender';
import { createWeatherProtocolHandler } from './weather/weather-protocol';
import {
  beginRendererStorageReset,
  checkRendererOriginStorageHealth,
  resumePendingRendererStorageReset,
  runWebStorageOriginMigration,
} from './webStorageOriginMigration';
import { attachWindowContextMenu } from './windowContextMenu';
import { buildWindowsAboutDocumentHtml } from './windows-about-html';
import {
  attachWindowStatePersistence,
  DEFAULT_WINDOW_STATE,
  isWindowStateOnScreen,
  readWindowState,
  writeWindowState,
} from './windowState';

// Route main-process console through log file + Log panel (must run before other code logs)
patchMainConsole();

// Capture native minidumps locally (no upload). Failure point: crashReporter unavailable in some test harnesses.
try {
  crashReporter.start({ uploadToServer: false });
  console.debug('[main] crashReporter started (uploadToServer: false)');
} catch (e: unknown) {
  console.warn(
    'mcL0039 [main] crashReporter.start failed:',
    sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
  );
}

// Custom scheme for offline map tiles (must register before app.whenReady).
protocol.registerSchemesAsPrivileged([
  {
    scheme: RENDERER_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
      allowServiceWorkers: false,
    },
  },
  {
    scheme: 'mesh-ai',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
  {
    scheme: 'mesh-tiles',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
  {
    scheme: 'mesh-weather',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);

// Linux: SIGSEGV in Electron GPU process on some Wayland / driver stacks (electron#41980).
// Must run before app.whenReady(). CLI flags --disable-gpu also work; env avoids wrapper scripts.
if (process.platform === 'linux' && process.env.MESH_CLIENT_DISABLE_GPU === '1') {
  app.disableHardwareAcceleration();
}

// ─── Single instance lock ───────────────────────────────────────────
// Must run before app.whenReady() to take effect. Second instance will
// focus the existing window and exit.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

if (process.platform === 'win32') {
  app.setAppUserModelId('com.meshclient.app');
}

/** Trusted Help menu / About credits URLs (static, not user-controlled). */
const HELP_URL_WEBSITE = 'https://coloradomesh.org/';
const HELP_URL_GITHUB = 'https://github.com/Colorado-Mesh/mesh-client';
const HELP_URL_DISCORD = 'https://discord.com/invite/McChKR5NpS';

// ─── Window state persistence ───────────────────────────────────────
const WINDOW_STATE_PATH = path.join(app.getPath('userData'), 'window-state.json');

const mqttManager = new MQTTManager();
/** Publish-only Meshtastic uplink feeds (e.g. Liam's map); the primary stays `mqttManager`. */
const meshtasticFeedPool = new (loadMeshtasticFeedPoolClass())();
/** Chat connection + publish-only analyzer feeds (N brokers). */
const meshcoreMqttPool = new (loadMeshcoreMqttPoolClass())();
meshcoreMqttPool.setClientVersion(`mesh-client/${app.getVersion()}`);
/** MeshCom uses the same generic MQTT.js adapter; envelopes are MeshCore-specific and ignored. */
const meshcomMqttAdapter = new (loadMeshcoreMqttAdapterClass())('meshcom');

/** TAK status before the lazy-loaded `TakServerManager` module is imported. */
const IDLE_TAK_STATUS: TAKServerStatus = { running: false, port: 8089, clientCount: 0 };

const IDLE_RETICULUM_STATUS: ReticulumSidecarStatus = {
  running: false,
  port: 0,
  pid: null,
};

let takServerManager: TakServerManager | null = null;
let takServerManagerLoadPromise: Promise<TakServerManager> | null = null;

let reticulumSidecarManager: ReticulumSidecarManager | null = null;
type QuantlinksIntegrationModule = typeof QuantlinksIntegration;
let quantlinksIntegrationModule: QuantlinksIntegrationModule | null = null;

function ensureReticulumSidecarManager(): ReticulumSidecarManager {
  if (!reticulumSidecarManager) {
    reticulumSidecarManager = new ReticulumSidecarManager();
    reticulumSidecarManager.on('status', () => {
      syncPowerSaveBlocker();
    });
    wireReticulumSidecarBridge(reticulumSidecarManager, () => mainWindow);
  }
  return reticulumSidecarManager;
}

gattSidecarProxy.setEnsureSidecar(async () => {
  if (isQuitting) {
    throw new Error('gatt sidecar ensure blocked: app is quitting');
  }
  const mgr = ensureReticulumSidecarManager();
  const port = await mgr.ensureForBle();
  gattSidecarProxy.setPort(port, mgr.getAuthTokenForLocalProxy());
  return port;
});
bleCoexistenceCoordinator.setGattProxy(gattSidecarProxy);

// When the shared sidecar process exits (Stop / Quit / crash), clear GATT's
// cached port so LoRa reconnect does not hammer a dead HTTP port.
{
  const mgr = ensureReticulumSidecarManager();
  mgr.on('status', (status: { running: boolean; processRunning?: boolean; port: number }) => {
    if (!(status.processRunning ?? status.running)) {
      gattSidecarProxy.invalidateAfterSidecarExit();
    } else if (status.port > 0) {
      gattSidecarProxy.setPort(status.port, mgr.getAuthTokenForLocalProxy());
    }
  });
}

function attachTakForwarders(manager: TakServerManager): void {
  manager.on('status', (status) => {
    if (mainWindow) mainWindow.webContents.send('tak:status', status);
    else console.debug('[main] tak:status dropped (mainWindow not ready)');
  });
  manager.on('client-connected', (client) => {
    if (mainWindow) mainWindow.webContents.send('tak:clientConnected', client);
    else console.debug('[main] tak:clientConnected dropped (mainWindow not ready)');
  });
  manager.on('client-disconnected', (clientId) => {
    if (mainWindow) mainWindow.webContents.send('tak:clientDisconnected', clientId);
    else console.debug('[main] tak:clientDisconnected dropped (mainWindow not ready)');
  });
  manager.on('remote-status', (status) => {
    if (mainWindow) mainWindow.webContents.send('tak:remoteStatus', status);
    else console.debug('[main] tak:remoteStatus dropped (mainWindow not ready)');
  });
  manager.on('client-updated', (client) => {
    if (mainWindow) mainWindow.webContents.send('tak:clientUpdated', client);
    else console.debug('[main] tak:clientUpdated dropped (mainWindow not ready)');
  });
  // Dropped while the window is down: a chat message must not be sent on the mesh late.
  manager.on('client-chat', (message) => {
    if (mainWindow) mainWindow.webContents.send('tak:inboundChat', message);
    else console.debug('[main] tak:inboundChat dropped (mainWindow not ready)');
  });
  // The renderer re-reads tak:getContacts on mount, so a dropped batch is recovered there.
  manager.on('contacts', (update) => {
    if (mainWindow) mainWindow.webContents.send('tak:contacts', update);
  });
}

async function ensureTakServerManager(): Promise<TakServerManager> {
  if (takServerManager) return takServerManager;
  takServerManagerLoadPromise ??= import('./tak-server-manager').then((mod) => {
    const manager = new mod.TakServerManager();
    attachTakForwarders(manager);
    takServerManager = manager;
    return manager;
  });
  return takServerManagerLoadPromise;
}

/** Min node ID for MeshCore chat stub nodes (derived from meshcoreUtils). */
const MESHCORE_CHAT_STUB_ID_MIN = 0xa0000000 >>> 0;
/** Max node ID for MeshCore chat stub nodes (derived from meshcoreUtils). */
const MESHCORE_CHAT_STUB_ID_MAX = 0xafffffff >>> 0;
/** Max bytes per BLE write IPC (DoS guard). */
const GATT_TO_RADIO_MAX_BYTES = 512;
/** Max bytes for Meshtastic Xmodem file upload (DoS guard; matches meshcore:openJsonFile). */
const MESHTASTIC_XMODEM_UPLOAD_MAX_BYTES = 5 * 1024 * 1024;

function isAnyMqttConnected(): boolean {
  return (
    mqttManager.getStatus() === 'connected' ||
    meshtasticFeedPool.isAnyConnected() ||
    meshcoreMqttPool.isAnyConnected() ||
    meshcomMqttAdapter.getStatus() === 'connected'
  );
}

function isReticulumSidecarRunning(): boolean {
  return reticulumSidecarManager?.getStatus().running === true;
}

/** Meshtastic, MeshCore, the Reticulum sidecar, and MQTT are independent. */
function hasLiveConnection(): boolean {
  return (
    meshtasticDeviceConnected ||
    meshcoreDeviceConnected ||
    isReticulumSidecarRunning() ||
    isAnyMqttConnected()
  );
}

/** Last computed decision; used only to avoid a debug line per status event. */
let lastPowerSaveHold: boolean | null = null;

function syncPowerSaveBlocker(): void {
  const mode = readPowerSaveMode();
  const sidecarRunning = isReticulumSidecarRunning();
  const hold = shouldHoldPowerSaveBlocker(mode, {
    meshtastic: { connected: meshtasticDeviceConnected, link: meshtasticConnectionType },
    meshcore: { connected: meshcoreDeviceConnected, link: meshcoreConnectionType },
    mqtt: isAnyMqttConnected(),
    reticulumSidecar: sidecarRunning,
    reticulumLocalRadio:
      sidecarRunning && reticulumConfigDirHasEnabledLocalRadio(reticulumUserConfigDir()),
  });
  if (hold !== lastPowerSaveHold) {
    lastPowerSaveHold = hold;
    console.debug('[main] power-save policy:', mode, hold ? 'hold' : 'release');
  }
  if (hold) startPowerSaveBlocker();
  else stopPowerSaveBlocker();
}

let mainWindow: BrowserWindow | null = null;
/** Set when MeshCom UDP bridge sibling chunk loads (out of measured main budget). */
let destroyRegisteredTcpBridgeSocketsRef: ((reason: string) => void) | null = null;
let destroyRegisteredUdpBridgeSocketsRef: ((reason: string) => void) | null = null;
let wadameshSessionsRef: EnvironmentTelemetryIpcHandles | null = null;
let reloadMainRenderer: ((beforeLoad?: () => void) => Promise<void>) | null = null;
let rendererLoadPromise: Promise<void> | null = null;
let rendererMemoryAutoSampler: ReturnType<typeof createRendererMemoryAutoSampler> | null = null;
const rendererHeartbeatWatchdog = createRendererHeartbeatWatchdog();
setCrashReportDiagnosticsProvider({
  getMainLiveness: () => ({
    mainUptimeSec: Math.floor(process.uptime()),
    ...rendererHeartbeatWatchdog.getLivenessSnapshot(),
  }),
  getRendererMemoryDurable: () => exportRendererMemorySamples(getDatabase()),
});
let offlineTileCache: TileCache | null = null;
let customMapSources: CustomMapSourcesService | null = null;
/** Win32 About: native About panel can hard-crash; use a small HTML BrowserWindow instead (#406). */
let windowsAboutWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
/** Retain tray context menu so macOS menu bridge does not see a freed model (avoids console warning / crashes). */
let trayContextMenu: Menu | null = null;
/** Retain application menu on macOS so the menu bridge has a stable model. */
let appMenu: Menu | null = null;
let meshtasticDeviceConnected = false;
let meshcoreDeviceConnected = false;
let meshtasticConnectionType: PowerSaveLinkType | null = null;
let meshcoreConnectionType: PowerSaveLinkType | null = null;
let isQuitting = false;
let shutdownDone = false;
/** Shared quit/relaunch single-flight (app:quit, app:relaunch). */
let quitMainInFlight = false;
/** Last tray unread count for Dock/taskbar badge. */
let lastTrayUnreadCount = 0;
/** Last connection-attention latch for tray / dock chrome (ZapOff aggregate). */
let lastTrayConnectionAttention = false;

/**
 * Graceful main-process exit used by app:quit / app:relaunch.
 * Mirrors historical app:quit cleanup; optional relaunch schedules a new instance before exit.
 */
/** Relaunch after quit, tolerating platforms where relaunch throws. */
function relaunchMainApp(): void {
  try {
    app.relaunch();
  } catch (e: unknown) {
    console.debug(
      '[main/index] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }
}

async function quitMainProcess(opts: { relaunch?: boolean } = {}): Promise<void> {
  if (quitMainInFlight) return;
  quitMainInFlight = true;
  isQuitting = true;
  meshtasticDeviceConnected = false;
  meshcoreDeviceConnected = false;
  meshtasticConnectionType = null;
  meshcoreConnectionType = null;
  gattSidecarProxy.setQuitting();
  // Drop exclusive hold locally without HTTP so quit never ensurePort()-respawns sidecar.
  gattSidecarProxy.setRnodeBondRecoveryExclusive(false);
  try {
    try {
      await gattSidecarProxy.disconnectAll();
    } catch (err) {
      console.error(
        'mcL0040 [main] quitMainProcess GATT disconnectAll failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
    }

    await shutdownAppResources();

    httpBridge.disconnect();
    destroyRegisteredTcpBridgeSocketsRef?.('quitMainProcess TCP socket destroy (ignored)');
    destroyRegisteredUdpBridgeSocketsRef?.('quitMainProcess UDP socket destroy (ignored)');
    wadameshSessionsRef?.closeWadameshSessionsForQuit();
    stopPowerSaveBlocker();

    tray?.destroy();
    tray = null;
    if (opts.relaunch) relaunchMainApp();
    // Close windows gracefully so renderer beforeunload can drain pending writes while SQLite is still open.
    // will-quit closes the database. app.exit() would skip that drain.
    const win = mainWindow;
    if (win && !win.isDestroyed()) {
      win.close();
      // Bounded fallback if a wedged renderer blocks window close indefinitely.
      setTimeout(() => {
        if (!win.isDestroyed()) win.destroy();
        app.quit();
      }, 5000).unref();
    }
    app.quit();
  } catch (err) {
    console.error(
      'mcL0041 [main] quitMainProcess failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    shutdownDone = true;
    if (opts.relaunch) relaunchMainApp();
    app.quit();
  }
}

let shutdownResourcesPromise: Promise<void> | null = null;
let beforeQuitInFlight = false;

/** Stop network services and flush logs. SQLite stays open until will-quit. */
async function shutdownAppResources(): Promise<void> {
  if (shutdownDone) return;
  if (shutdownResourcesPromise) {
    await shutdownResourcesPromise;
    return;
  }
  isQuitting = true;
  shutdownResourcesPromise = (async () => {
    httpBridge.disconnect();
    try {
      takServerManager?.stop();
      takServerManager?.stopRemote();
    } catch (err) {
      console.debug(
        '[main] TAK server stop during shutdown (ignored):',
        err instanceof Error ? err.message : err,
      ); // log-injection-ok internal cleanup
    }
    try {
      await reticulumSidecarManager?.stop({ forQuit: true });
    } catch (err) {
      console.debug(
        '[main] Reticulum sidecar stop during shutdown (ignored):',
        err instanceof Error ? err.message : err,
      ); // log-injection-ok internal cleanup
    }
    try {
      await quantlinksIntegrationModule?.stopQuantlinksSidecarManager();
    } catch (err) {
      console.debug(
        '[main] Quantlinks sidecar stop during shutdown (ignored):',
        err instanceof Error ? err.message : err,
      ); // log-injection-ok internal cleanup
    }
    try {
      flushMqttNodeUpdateCoalesceViaSibling((update) => {
        deliverMeshtasticMqttNodeUpdate(update);
      });
    } catch (err) {
      console.debug(
        '[main] MQTT node-update coalesce flush during shutdown (ignored):',
        err instanceof Error ? err.message : err,
      ); // log-injection-ok internal cleanup
    }
    try {
      mqttManager.disconnect();
      meshtasticFeedPool.disconnect();
      meshcoreMqttPool.disconnect();
      meshcomMqttAdapter.disconnect();
      // A running observer's "offline" message leaves before the process does.
      await meshcoreMqttPool.settleGracefulEnds();
    } catch (err) {
      console.debug(
        '[main] MQTT disconnect during shutdown (ignored):',
        err instanceof Error ? err.message : err,
      ); // log-injection-ok internal library error during cleanup
    }
    await flushLogBeforeQuit();
    shutdownDone = true;
  })().finally(() => {
    if (!shutdownDone) shutdownResourcesPromise = null;
  });
  await shutdownResourcesPromise;
}

/** powerSaveBlocker ID while a device is connected; null when not active. */
let powerSaveBlockerId: number | null = null;

// ─── Windows taskbar overlay badge icon ────────────────────────────
/** Build a minimal 16×16 RGBA PNG buffer for use as the Windows taskbar overlay icon. */
function buildBadgePng(): Buffer {
  const W = 16,
    H = 16;
  // CRC32 (used by PNG chunk format)
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c;
  }
  function crc32(buf: Buffer): number {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function chunk(type: string, data: Buffer): Buffer {
    const typeBytes = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.allocUnsafe(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.allocUnsafe(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
    return Buffer.concat([lenBuf, typeBytes, data, crcBuf]);
  }
  // IHDR: 16×16, 8-bit RGBA
  const ihdr = Buffer.allocUnsafe(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type: RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  // Raw scanlines: filter byte (0) + RGBA per pixel — red with circular alpha mask
  const rows: Buffer[] = [];
  const cx = (W - 1) / 2,
    cy = (H - 1) / 2,
    r2 = (W / 2) * (W / 2);
  for (let y = 0; y < H; y++) {
    const row = Buffer.allocUnsafe(1 + W * 4);
    row[0] = 0; // filter: None
    for (let x = 0; x < W; x++) {
      const off = 1 + x * 4;
      const inside = (x - cx) * (x - cx) + (y - cy) * (y - cy) <= r2;
      row[off] = 220; // R
      row[off + 1] = 53; // G
      row[off + 2] = 69; // B
      row[off + 3] = inside ? 255 : 0; // A
    }
    rows.push(row);
  }
  const idat = zlib.deflateSync(Buffer.concat(rows));
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Pending Serial callback
let pendingSerialCallback: ((portId: string) => void) | null = null;
let pendingSerialSelectionTimer: ReturnType<typeof setTimeout> | null = null;
const SERIAL_PORT_SELECTION_TIMEOUT_MS = 120_000;

function clearPendingSerialSelectionTimer(): void {
  if (pendingSerialSelectionTimer) {
    clearTimeout(pendingSerialSelectionTimer);
    pendingSerialSelectionTimer = null;
  }
}
// Last serial port discovery set: only allow selection IPC to resolve with ids from this set
// (empty string always allowed = cancel). Prevents arbitrary id injection from a compromised renderer.
let lastSerialPortIds = new Set<string>();
/** Short-lived metadata from the pending select-serial-port list (for support-bundle logs). */
interface PendingSerialPortMeta {
  displayName: string;
  portName: string;
  vendorId: string | number | undefined;
  productId: string | number | undefined;
}
let lastSerialPortsById = new Map<string, PendingSerialPortMeta>();

function clearLastSerialPortDiscovery(): void {
  lastSerialPortIds.clear();
  lastSerialPortsById.clear();
}

let hasInstalledOsmReferrerHook = false;
const OSM_HTTP_REFERRER = 'https://meshtastic-client.app/';

// ─── Global error handlers (prevent silent crashes in packaged app) ──
process.on('uncaughtException', (error) => {
  if (isHarmlessSocketOptionError(error)) {
    console.warn(
      'mcL0042 [main] Ignoring best-effort socket QoS failure:',
      sanitizeLogMessage(error.message),
    );
    return;
  }
  if (isHarmlessStdioBrokenPipeError(error)) {
    // Terminal echo lost its pipe (GUI/AppImage); disk log still works (#1492).
    console.warn(
      'mcL0043 [main] Ignoring broken stdout/stderr pipe:',
      sanitizeLogMessage(error.message),
    );
    return;
  }
  console.error(
    'mcL0044 [main] Uncaught exception:',
    sanitizeLogMessage(error?.stack ?? error?.message ?? String(error)),
  );
  void flushLogBeforeQuit();
  // Offer a consent-gated crash report. The dialog throttles itself (60s) and
  // fails silently if a native dialog is unavailable (early startup / after quit).
  showCrashReportDialog({ source: 'uncaughtException', error });
});

process.on('unhandledRejection', (reason) => {
  if (isHarmlessSocketOptionError(reason)) {
    console.warn(
      'mcL0045 [main] Ignoring best-effort socket QoS failure:',
      sanitizeLogMessage(reason instanceof Error ? reason.message : String(reason)),
    );
    return;
  }
  if (isHarmlessStdioBrokenPipeError(reason)) {
    console.warn(
      'mcL0046 [main] Ignoring broken stdout/stderr pipe:',
      sanitizeLogMessage(reason instanceof Error ? reason.message : String(reason)),
    );
    return;
  }
  console.error(
    'mcL0047 [main] Unhandled rejection:',
    sanitizeLogMessage(reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)),
  );
  void flushLogBeforeQuit();
  // Normalize to an Error so the report includes a stack trace where possible.
  const error = reason instanceof Error ? reason : new Error(String(reason));
  showCrashReportDialog({ source: 'unhandledRejection', error });
});

// ─── IPC validation helpers (main process boundary) ───────────────────
const MAX_PAYLOAD_LENGTH = 1024 * 1024; // 1MB cap for message payload
const MAX_STATUS_STRING = 1024;
// Align with reasonable Meshtastic/DB bounds to prevent unbounded string allocation
const MAX_NODE_STRING = 512;
const MAX_HW_MODEL = 128;
const MAX_GROUP_NAME = 100;

function safeNonNegativeInt(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new Error('Invalid non-negative integer');
  return n >>> 0;
}

/** Full-range non-negative safe integer (no 32-bit `>>> 0` coercion; numbers only). */
function safeNonNegativeSafeInteger(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error('Invalid non-negative safe integer');
  }
  return value;
}

/** Optional non-negative safe integer; `undefined` / `null` → null. */
function optionalNonNegativeSafeInteger(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  return safeNonNegativeSafeInteger(value);
}

/** MeshCore chat channel index (-2 Rooms, -1 DMs, 0+ group channels). */
function safeMeshcoreChannelIndex(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < -2 || n > 1_000_000) {
    throw new Error('Invalid MeshCore channel index');
  }
  return Math.trunc(n);
}

/** 0 means the connected radio is unknown. Positive values are companion node ids. */
function safeMeshcoreRadioNodeId(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new Error(
      'db:clearMeshcoreMessagesByChannel: radioNodeId must be a non-negative integer',
    );
  }
  return n;
}

type SaveMessageInput = Record<string, unknown> & {
  sender_id: number;
  sender_name: string;
  payload: string;
  channel: number;
  timestamp: number;
  packetId?: number;
  status?: string;
  error?: string;
  emoji?: number;
  replyId?: number;
  to?: number;
  mqttStatus?: string;
  receivedVia?: string;
  meshBeacon?: unknown;
};

type SaveMeshcoreMessageInput = Record<string, unknown> & {
  payload: string;
  timestamp: number;
};

type ValidationRule = readonly [ok: boolean, message: string];

/** Throws the first failing rule's message, preserving declaration order. */
function assertValidationRules(rules: readonly ValidationRule[]): void {
  for (const rule of rules) {
    if (!rule[0]) throw new Error(rule[1]);
  }
}

function isOptionalStringWithin(value: unknown, max: number): boolean {
  return value == null || typeof value !== 'string' || value.length <= max;
}

function isOptionalIntWithin(value: unknown, min: number, max: number): boolean {
  if (value == null) return true;
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max;
}

function isOptionalSafeNonNegativeInt(value: unknown): boolean {
  if (value == null) return true;
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= 0;
}

function requireFiniteNodeId(target: Record<string, unknown>, key: string, message: string): void {
  const raw = Number(target[key]);
  if (!Number.isFinite(raw)) throw new Error(message);
  target[key] = raw >>> 0;
}

function normalizeOptionalNodeId(
  target: Record<string, unknown>,
  key: string,
  message: string,
): void {
  if (target[key] == null) return;
  const raw = Number(target[key]);
  if (!Number.isFinite(raw)) throw new Error(message);
  target[key] = raw >>> 0;
}

function validateSaveMessage(message: unknown): asserts message is SaveMessageInput {
  if (!message || typeof message !== 'object')
    throw new Error('db:saveMessage: message must be an object');
  const m = message as Record<string, unknown>;
  assertValidationRules([
    [typeof m.payload === 'string', 'db:saveMessage: payload must be a string'],
    [
      typeof m.payload === 'string' && m.payload.length <= MAX_PAYLOAD_LENGTH,
      'db:saveMessage: payload too long',
    ],
  ]);
  requireFiniteNodeId(m, 'sender_id', 'db:saveMessage: sender_id must be a finite number');
  normalizeOptionalNodeId(m, 'to', 'db:saveMessage: to must be a finite number');
  safeNonNegativeInt(m.channel);
  assertValidationRules([
    [typeof m.sender_name === 'string', 'db:saveMessage: sender_name must be a string'],
    [
      typeof m.sender_name === 'string' && m.sender_name.length <= MAX_NODE_STRING,
      'db:saveMessage: sender_name too long',
    ],
    [isOptionalStringWithin(m.status, MAX_STATUS_STRING), 'db:saveMessage: status too long'],
    [isOptionalStringWithin(m.error, MAX_STATUS_STRING), 'db:saveMessage: error too long'],
    [
      isOptionalStringWithin(m.mqttStatus, MAX_STATUS_STRING),
      'db:saveMessage: mqttStatus too long',
    ],
    [
      typeof m.timestamp === 'number' || typeof m.timestamp === 'undefined',
      'db:saveMessage: timestamp must be a number',
    ],
    [m.timestamp == null || Number.isFinite(m.timestamp), 'db:saveMessage: invalid timestamp'],
    [
      isOptionalIntWithin(m.rxHops, 0, Number.MAX_SAFE_INTEGER),
      'db:saveMessage: rxHops must be a non-negative integer',
    ],
    [
      isOptionalSafeNonNegativeInt(m.radioNodeId),
      'db:saveMessage: radioNodeId must be a non-negative integer',
    ],
    [
      m.channelKey == null || isChannelIdentityKey(m.channelKey),
      'db:saveMessage: channelKey must be a channel identity key',
    ],
    [
      m.meshBeacon == null || normalizeMeshBeaconMessageMeta(m.meshBeacon) != null,
      'db:saveMessage: invalid meshBeacon metadata',
    ],
    [
      m.localOutbound == null || typeof m.localOutbound === 'boolean',
      'db:saveMessage: localOutbound must be a boolean',
    ],
  ]);
}

function validateSaveNode(
  node: unknown,
): asserts node is Record<string, unknown> & { node_id: number } {
  if (!node || typeof node !== 'object') throw new Error('db:saveNode: node must be an object');
  const n = node as Record<string, unknown>;
  const rawNodeId = Number(n.node_id);
  if (!Number.isFinite(rawNodeId)) throw new Error('db:saveNode: node_id must be a finite number');
  n.node_id = rawNodeId >>> 0;
  const checkStr = (key: string, max: number) => {
    const v = n[key];
    if (v != null && typeof v === 'string' && v.length > max)
      throw new Error(`db:saveNode: ${key} exceeds maximum length`);
  };
  checkStr('long_name', MAX_NODE_STRING);
  checkStr('short_name', 64);
  checkStr('hw_model', MAX_HW_MODEL);
  checkStr('source', 64);
}

function validateSaveMeshcoreMessage(msg: unknown): asserts msg is SaveMeshcoreMessageInput {
  if (!msg || typeof msg !== 'object')
    throw new Error('db:saveMeshcoreMessage: message must be an object');
  const m = msg as Record<string, unknown>;
  assertValidationRules([
    [typeof m.payload === 'string', 'db:saveMeshcoreMessage: payload must be a string'],
    [
      typeof m.payload === 'string' && m.payload.length <= MAX_PAYLOAD_LENGTH,
      'db:saveMeshcoreMessage: payload too long',
    ],
    [
      typeof m.timestamp === 'number' && Number.isFinite(m.timestamp),
      'db:saveMeshcoreMessage: timestamp must be a finite number',
    ],
    [
      isOptionalStringWithin(m.sender_name, MAX_NODE_STRING),
      'db:saveMeshcoreMessage: sender_name too long',
    ],
    [
      isOptionalStringWithin(m.status, MAX_STATUS_STRING),
      'db:saveMeshcoreMessage: status too long',
    ],
    [
      isOptionalStringWithin(m.meshcore_wire_text, MAX_PAYLOAD_LENGTH),
      'db:saveMeshcoreMessage: meshcore_wire_text too long',
    ],
    [
      m.received_via == null || (typeof m.received_via === 'string' && m.received_via.length <= 8),
      'db:saveMeshcoreMessage: received_via invalid',
    ],
    [
      m.received_via == null || ['rf', 'mqtt', 'both'].includes(m.received_via as string),
      'db:saveMeshcoreMessage: received_via must be rf, mqtt, or both',
    ],
    [
      m.rx_packet_fingerprint == null ||
        (typeof m.rx_packet_fingerprint === 'string' &&
          /^[0-9A-Fa-f]{8}$/.test(m.rx_packet_fingerprint)),
      'db:saveMeshcoreMessage: rx_packet_fingerprint must be 8 hex chars',
    ],
  ]);
  validateMeshcoreMessageLocalOrder(m.local_order);
  assertValidationRules([
    [
      isOptionalIntWithin(m.rx_hops, 0, Number.MAX_SAFE_INTEGER),
      'db:saveMeshcoreMessage: rx_hops must be a non-negative integer',
    ],
    [
      isOptionalIntWithin(m.room_server_id, 0, Number.MAX_SAFE_INTEGER),
      'db:saveMeshcoreMessage: room_server_id must be a non-negative integer',
    ],
  ]);
  normalizeOptionalNodeId(
    m,
    'sender_id',
    'db:saveMeshcoreMessage: sender_id must be a finite number',
  );
  normalizeOptionalNodeId(m, 'to_node', 'db:saveMeshcoreMessage: to_node must be a finite number');
  assertValidationRules([
    [
      isOptionalSafeNonNegativeInt(m.radio_node_id),
      'db:saveMeshcoreMessage: radio_node_id must be a non-negative integer',
    ],
    [
      m.channel_key == null || isChannelIdentityKey(m.channel_key),
      'db:saveMeshcoreMessage: channel_key must be a channel identity key',
    ],
  ]);
}

function validateSaveMeshcoreContact(contact: unknown): asserts contact is Record<
  string,
  unknown
> & {
  node_id: number;
  public_key: string;
} {
  if (!contact || typeof contact !== 'object')
    throw new Error('db:saveMeshcoreContact: contact must be an object');
  const c = contact as Record<string, unknown>;
  const nodeId = Number(c.node_id);
  assertValidationRules([
    [
      Number.isFinite(nodeId) && nodeId >= 0,
      'db:saveMeshcoreContact: node_id must be a finite non-negative number',
    ],
    [typeof c.public_key === 'string', 'db:saveMeshcoreContact: public_key must be a string'],
    [
      typeof c.public_key === 'string' && c.public_key.length <= 128,
      'db:saveMeshcoreContact: public_key too long',
    ],
    [
      isOptionalStringWithin(c.adv_name, MAX_NODE_STRING),
      'db:saveMeshcoreContact: adv_name too long',
    ],
    [
      isOptionalStringWithin(c.nickname, MAX_NODE_STRING),
      'db:saveMeshcoreContact: nickname too long',
    ],
    [
      isOptionalIntWithin(c.contact_flags, 0, 255),
      'db:saveMeshcoreContact: contact_flags must be 0–255',
    ],
    [
      isOptionalIntWithin(c.hops_away, 0, Number.MAX_SAFE_INTEGER),
      'db:saveMeshcoreContact: hops_away must be a non-negative integer',
    ],
    [
      c.on_radio == null || Number(c.on_radio) === 0 || Number(c.on_radio) === 1,
      'db:saveMeshcoreContact: on_radio must be 0 or 1',
    ],
    [
      isMeshcoreLastSyncedFromRadioValue(c.last_synced_from_radio),
      'db:saveMeshcoreContact: last_synced_from_radio must be a string <= 128',
    ],
    [
      c.create_only == null || typeof c.create_only === 'boolean',
      'db:saveMeshcoreContact: create_only must be a boolean',
    ],
  ]);
}

function buildMeshtasticMessageCore(
  message: SaveMessageInput,
): Pick<
  Parameters<typeof persistMeshtasticMessage>[1],
  | 'sender_id'
  | 'sender_name'
  | 'payload'
  | 'channel'
  | 'timestamp'
  | 'packet_id'
  | 'status'
  | 'error'
  | 'emoji'
  | 'reply_id'
  | 'to_node'
> {
  return {
    sender_id: safeNonNegativeInt(message.sender_id),
    sender_name: message.sender_name,
    payload: message.payload,
    channel: safeNonNegativeInt(message.channel),
    timestamp: message.timestamp,
    packet_id: message.packetId != null ? safeNonNegativeInt(message.packetId) : null,
    status: message.status ?? 'acked',
    error: message.error ?? null,
    emoji: message.emoji != null ? (sanitizeUnicodeReactionScalar(message.emoji) ?? null) : null,
    reply_id: message.replyId != null ? safeNonNegativeInt(message.replyId) : null,
    to_node: message.to != null ? safeNonNegativeInt(message.to) : null,
  };
}

function buildMeshtasticMessageMeta(
  message: SaveMessageInput,
): Pick<
  Parameters<typeof persistMeshtasticMessage>[1],
  | 'mqtt_status'
  | 'received_via'
  | 'reply_preview_text'
  | 'reply_preview_sender'
  | 'rx_hops'
  | 'via_store_forward'
  | 'radio_node_id'
  | 'channel_key'
  | 'received_at'
  | 'mesh_beacon'
  | 'local_outbound'
> {
  const radioNodeId = message.radioNodeId != null ? Number(message.radioNodeId) >>> 0 : 0;
  const validReceivedVia = ['rf', 'mqtt', 'both'];
  return {
    mqtt_status: message.mqttStatus ?? null,
    received_via:
      message.receivedVia != null && validReceivedVia.includes(message.receivedVia)
        ? message.receivedVia
        : null,
    reply_preview_text:
      typeof message.replyPreviewText === 'string' ? message.replyPreviewText : null,
    reply_preview_sender:
      typeof message.replyPreviewSender === 'string' ? message.replyPreviewSender : null,
    rx_hops:
      message.rxHops != null &&
      typeof message.rxHops === 'number' &&
      Number.isFinite(message.rxHops)
        ? Math.trunc(message.rxHops)
        : null,
    via_store_forward: message.viaStoreForward ? 1 : 0,
    radio_node_id: radioNodeId > 0 ? radioNodeId : null,
    channel_key: isChannelIdentityKey(message.channelKey) ? message.channelKey : null,
    received_at: chatReceivedAtForDb(message.receivedAt),
    mesh_beacon: serializeMeshBeaconMessageMeta(message.meshBeacon),
    local_outbound: message.localOutbound === true ? 1 : 0,
  };
}

function buildPersistableMeshtasticMessage(
  message: SaveMessageInput,
): Parameters<typeof persistMeshtasticMessage>[1] {
  const identity_id = resolvePersistedMtMcIdentityId(
    message.identity_id ?? message.identityId,
    'db:saveMessage',
  );
  return {
    identity_id,
    ...buildMeshtasticMessageCore(message),
    ...buildMeshtasticMessageMeta(message),
  };
}

function resolveMeshcoreReplyId(m: SaveMeshcoreMessageInput): number | null {
  const replyId = m.reply_id != null ? Number(m.reply_id) : null;
  if (replyId != null && (!Number.isFinite(replyId) || replyId < 0)) {
    throw new Error('db:saveMeshcoreMessage: reply_id must be a non-negative finite number');
  }
  return replyId;
}

function buildMeshcoreMessageIdentity(
  m: SaveMeshcoreMessageInput,
  replyId: number | null,
): Pick<
  Parameters<typeof persistMeshcoreMessage>[1],
  | 'sender_id'
  | 'sender_name'
  | 'payload'
  | 'meshcore_wire_text'
  | 'channel_idx'
  | 'local_order'
  | 'packet_id'
  | 'reply_id'
  | 'to_node'
  | 'room_server_id'
  | 'radio_node_id'
  | 'channel_key'
> {
  const radioNodeId = (() => {
    if (m.radio_node_id == null) return null;
    const radio = Number(m.radio_node_id) >>> 0;
    return radio > 0 ? radio : null;
  })();
  return {
    sender_id: m.sender_id != null ? Number(m.sender_id) >>> 0 : null,
    sender_name: typeof m.sender_name === 'string' ? m.sender_name : null,
    payload: m.payload,
    meshcore_wire_text:
      typeof m.meshcore_wire_text === 'string'
        ? m.meshcore_wire_text.slice(0, MAX_PAYLOAD_LENGTH)
        : null,
    channel_idx: meshcoreMessageChannelIndex(
      m.channel_idx != null ? Math.trunc(Number(m.channel_idx)) : 0,
      m.to_node != null ? Number(m.to_node) >>> 0 : null,
      m.room_server_id != null ? Number(m.room_server_id) : null,
    ),
    local_order: m.local_order != null ? Number(m.local_order) : null,
    packet_id: m.packet_id != null ? Number(m.packet_id) : null,
    reply_id: replyId,
    to_node: m.to_node != null ? Number(m.to_node) >>> 0 : null,
    room_server_id:
      m.room_server_id != null && Number.isFinite(Number(m.room_server_id))
        ? Math.trunc(Number(m.room_server_id))
        : null,
    radio_node_id: radioNodeId,
    channel_key: isChannelIdentityKey(m.channel_key) ? m.channel_key : null,
  };
}

function buildMeshcoreMessageDelivery(
  m: SaveMeshcoreMessageInput,
): Pick<
  Parameters<typeof persistMeshcoreMessage>[1],
  | 'timestamp'
  | 'status'
  | 'emoji'
  | 'received_via'
  | 'rx_packet_fingerprint'
  | 'reply_preview_text'
  | 'reply_preview_sender'
  | 'rx_hops'
  | 'rx_path_hash_bytes'
  | 'received_at'
> {
  const validReceivedVia = ['rf', 'mqtt', 'both'] as const;
  const receivedViaRaw = m.received_via;
  const received_via =
    typeof receivedViaRaw === 'string' &&
    (validReceivedVia as readonly string[]).includes(receivedViaRaw)
      ? receivedViaRaw
      : null;
  return {
    timestamp: effectiveMessageTimestampMs(m.timestamp),
    status: typeof m.status === 'string' ? m.status : 'acked',
    emoji: m.emoji != null ? (sanitizeUnicodeReactionScalar(m.emoji) ?? null) : null,
    received_via,
    rx_packet_fingerprint:
      typeof m.rx_packet_fingerprint === 'string' ? m.rx_packet_fingerprint.toUpperCase() : null,
    reply_preview_text:
      typeof m.reply_preview_text === 'string' ? m.reply_preview_text.slice(0, 50) : null,
    reply_preview_sender:
      typeof m.reply_preview_sender === 'string' ? m.reply_preview_sender.slice(0, 64) : null,
    rx_hops:
      m.rx_hops != null && Number.isFinite(Number(m.rx_hops))
        ? Math.trunc(Number(m.rx_hops))
        : null,
    rx_path_hash_bytes: m.rx_path_hash_bytes == null ? null : Number(m.rx_path_hash_bytes),
    received_at: chatReceivedAtForDb(m.received_at),
  };
}

function buildMeshcoreMessageRowParams(
  m: SaveMeshcoreMessageInput,
): Parameters<typeof persistMeshcoreMessage>[1] {
  const replyId = resolveMeshcoreReplyId(m);
  const identity_id = resolvePersistedMtMcIdentityId(
    m.identity_id ?? m.identityId,
    'db:saveMeshcoreMessage',
  );
  return {
    identity_id,
    ...buildMeshcoreMessageIdentity(m, replyId),
    ...buildMeshcoreMessageDelivery(m),
  };
}

function validateTakSettings(settings: unknown): asserts settings is TAKSettings {
  if (!settings || typeof settings !== 'object')
    throw new Error('tak:start: settings must be an object');
  const s = settings as Record<string, unknown>;
  if (typeof s.enabled !== 'boolean') throw new Error('tak:start: enabled must be boolean');
  const port = Number(s.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error('tak:start: port must be an integer 1024–65535');
  if (typeof s.serverName !== 'string' || s.serverName.length === 0 || s.serverName.length > 256)
    throw new Error('tak:start: serverName must be a non-empty string ≤ 256 chars');
  if (typeof s.requireClientCert !== 'boolean')
    throw new Error('tak:start: requireClientCert must be boolean');
  if (typeof s.autoStart !== 'boolean') throw new Error('tak:start: autoStart must be boolean');
}

function validateMqttSettings(settings: unknown): void {
  if (!settings || typeof settings !== 'object')
    throw new Error('mqtt:connect: settings must be an object');
  const s = settings as Record<string, unknown>;
  if (typeof s.server !== 'string' || !s.server.trim())
    throw new Error('mqtt:connect: server must be a non-empty string');
  if (!isValidHttpHostname(s.server.trim()))
    throw new Error('mqtt:connect: server hostname invalid');
  const port = Number(s.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('mqtt:connect: port must be 1–65535');
  assertOptionalString(s.topicPrefix, 'mqtt:connect: topicPrefix must be a string');
  assertOptionalString(s.username, 'mqtt:connect: username must be a string');
  assertOptionalString(s.password, 'mqtt:connect: password must be a string');
  assertOptionalBoolean(s.tlsInsecure, 'mqtt:connect: tlsInsecure must be a boolean');
  assertOptionalBoolean(s.tlsEnabled, 'mqtt:connect: tlsEnabled must be a boolean');
  assertOptionalBoolean(s.useWebSocket, 'mqtt:connect: useWebSocket must be a boolean');
  assertOptionalBoolean(
    s.meshcorePacketLoggerEnabled,
    'mqtt:connect: meshcorePacketLoggerEnabled must be a boolean',
  );
  assertOptionalBoolean(s.publishJsonMirror, 'mqtt:connect: publishJsonMirror must be a boolean');
  assertOptionalString(s.connectionId, 'mqtt:connect: connectionId must be a string');
  if (typeof s.connectionId === 'string' && s.connectionId.length > 64) {
    throw new Error('mqtt:connect: connectionId too long');
  }
  if (s.role !== undefined && s.role !== 'chat' && s.role !== 'feed') {
    throw new Error("mqtt:connect: role must be 'chat' or 'feed'");
  }
  assertMqttTransportProtocol(s.mqttTransportProtocol);
}

const MAX_MESHCORE_MQTT_TEXT = 16000;

function validateMqttPublishMeshcoreArgs(args: unknown): void {
  if (!args || typeof args !== 'object')
    throw new Error('mqtt:publishMeshcore: args must be an object');
  const a = args as Record<string, unknown>;
  const ch = Number(a.channelIdx);
  assertValidationRules([
    [typeof a.text === 'string', 'mqtt:publishMeshcore: text must be a string'],
    [
      typeof a.text === 'string' && a.text.length <= MAX_MESHCORE_MQTT_TEXT,
      'mqtt:publishMeshcore: text too long',
    ],
    [Number.isFinite(ch) && ch >= 0 && ch <= 255, 'mqtt:publishMeshcore: channelIdx must be 0–255'],
    [
      a.senderName == null || (typeof a.senderName === 'string' && a.senderName.length <= 200),
      'mqtt:publishMeshcore: senderName invalid',
    ],
    [
      a.senderNodeId == null ||
        (Number.isFinite(Number(a.senderNodeId)) && Number(a.senderNodeId) >= 0),
      'mqtt:publishMeshcore: senderNodeId invalid',
    ],
    [
      a.timestamp == null || Number.isFinite(Number(a.timestamp)),
      'mqtt:publishMeshcore: timestamp invalid',
    ],
  ]);
}

const MAX_MESHCORE_PACKET_LOG_ORIGIN = 200;
const MAX_MESHCORE_PACKET_LOG_RAW_HEX = 2048;

function validateMqttPublishMeshcorePacketLogArgs(args: unknown): void {
  if (!args || typeof args !== 'object')
    throw new Error('mqtt:publishMeshcorePacketLog: args must be an object');
  const a = args as Record<string, unknown>;
  if (typeof a.origin !== 'string' || a.origin.length === 0)
    throw new Error('mqtt:publishMeshcorePacketLog: origin must be a non-empty string');
  if (a.origin.length > MAX_MESHCORE_PACKET_LOG_ORIGIN)
    throw new Error('mqtt:publishMeshcorePacketLog: origin too long');
  if (
    a.publicKey !== undefined &&
    (typeof a.publicKey !== 'string' || !/^[0-9a-fA-F]{64}$/.test(a.publicKey))
  )
    throw new Error('mqtt:publishMeshcorePacketLog: publicKey must be 64 hex digits');
  const snr = Number(a.snr);
  const rssi = Number(a.rssi);
  if (!Number.isFinite(snr)) throw new Error('mqtt:publishMeshcorePacketLog: snr must be finite');
  if (!Number.isFinite(rssi)) throw new Error('mqtt:publishMeshcorePacketLog: rssi must be finite');
  if (typeof a.rawHex !== 'string')
    throw new Error('mqtt:publishMeshcorePacketLog: rawHex invalid');
  if (a.rawHex.length > MAX_MESHCORE_PACKET_LOG_RAW_HEX)
    throw new Error('mqtt:publishMeshcorePacketLog: rawHex too long');
  if (a.rawHex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(a.rawHex))
    throw new Error('mqtt:publishMeshcorePacketLog: rawHex must be hex');
}

function validateOptionalPskBase64(value: unknown, channel: string): void {
  if (value == null) return;
  if (typeof value !== 'string') throw new Error(`${channel}: pskBase64 must be a string`);
  if (!parsePsk(value)) throw new Error(`${channel}: pskBase64 must decode to 16 or 32 bytes`);
}

function validateMqttChannelKeyEntry(entry: unknown): void {
  if (!entry || typeof entry !== 'object')
    throw new Error('mqtt:updateChannelKeys: each entry must be an object');
  const e = entry as Record<string, unknown>;
  assertValidationRules([
    [
      typeof e.name === 'string' && e.name.trim().length > 0,
      'mqtt:updateChannelKeys: name must be a non-empty string',
    ],
    [typeof e.name === 'string' && e.name.length <= 64, 'mqtt:updateChannelKeys: name too long'],
  ]);
  if (typeof e.pskBase64 !== 'string')
    throw new Error('mqtt:updateChannelKeys: pskBase64 must be a string');
  validateOptionalPskBase64(e.pskBase64, 'mqtt:updateChannelKeys');
  assertValidationRules([
    [
      e.index === undefined ||
        (typeof e.index === 'number' && Number.isInteger(e.index) && e.index >= 0 && e.index <= 7),
      'mqtt:updateChannelKeys: index must be an integer 0–7',
    ],
  ]);
}

function validateMqttUpdateChannelKeysArgs(args: unknown): void {
  if (!args || typeof args !== 'object')
    throw new Error('mqtt:updateChannelKeys: args must be an object');
  const a = args as Record<string, unknown>;
  if (!Array.isArray(a.entries))
    throw new Error('mqtt:updateChannelKeys: entries must be an array');
  if (a.entries.length > 32) throw new Error('mqtt:updateChannelKeys: too many entries');
  for (const entry of a.entries) validateMqttChannelKeyEntry(entry);
  assertValidationRules([
    [
      a.radioSessionId === undefined || typeof a.radioSessionId === 'string',
      'mqtt:updateChannelKeys: radioSessionId must be a string',
    ],
    [
      a.radioSessionId === undefined ||
        (typeof a.radioSessionId === 'string' && a.radioSessionId.length <= 64),
      'mqtt:updateChannelKeys: radioSessionId too long',
    ],
  ]);
}

function validateMqttUpdateTopicPrefixArgs(args: unknown): void {
  if (!args || typeof args !== 'object')
    throw new Error('mqtt:updateTopicPrefix: args must be an object');
  const a = args as Record<string, unknown>;
  if (typeof a.topicPrefix !== 'string')
    throw new Error('mqtt:updateTopicPrefix: topicPrefix must be a string');
  if (a.topicPrefix.length > 128) throw new Error('mqtt:updateTopicPrefix: topicPrefix too long');
}

function assertPositiveFiniteNodeId(value: unknown, label: string): void {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`mqtt:publish: ${label} must be a positive node id`);
  }
}

function assertNonNegativeInteger(value: unknown, label: string): void {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`mqtt:publish: ${label} must be a non-negative integer`);
  }
}

function assertOptionalNonNegativeInteger(value: unknown, label: string): void {
  if (value == null) return;
  assertNonNegativeInteger(value, label);
}

function assertOptionalString(value: unknown, message: string): void {
  if (value != null && typeof value !== 'string') throw new Error(message);
}

function assertOptionalBoolean(value: unknown, message: string): void {
  if (value != null && typeof value !== 'boolean') throw new Error(message);
}

function assertMqttTransportProtocol(value: unknown): void {
  if (value == null) return;
  if (value === 'meshtastic' || value === 'meshcore' || value === 'meshcom') return;
  throw new Error('mqtt:connect: mqttTransportProtocol must be meshtastic, meshcore, or meshcom');
}

function validateMqttPublishArgs(args: unknown): void {
  if (!args || typeof args !== 'object') throw new Error('mqtt:publish: args must be an object');
  const a = args as Record<string, unknown>;
  if (typeof a.text !== 'string') throw new Error('mqtt:publish: text must be a string');
  if (a.text.length > MAX_PAYLOAD_LENGTH) throw new Error('mqtt:publish: text too long');
  assertPositiveFiniteNodeId(a.from, 'from');
  assertNonNegativeInteger(a.channel, 'channel');
  assertOptionalNonNegativeInteger(a.destination, 'destination');
  assertOptionalString(a.channelName, 'mqtt:publish: channelName must be a string');
  assertOptionalNonNegativeInteger(a.emoji, 'emoji');
  assertOptionalNonNegativeInteger(a.replyId, 'replyId');
  if (typeof a.publishJsonMirror !== 'boolean') {
    throw new Error('mqtt:publish: publishJsonMirror must be a boolean');
  }
  assertOptionalBoolean(a.primaryOnly, 'mqtt:publish: primaryOnly must be a boolean');
  validateOptionalPskBase64(a.pskBase64, 'mqtt:publish');
}

function validateMqttPublishProxyArgs(args: unknown): void {
  if (!args || typeof args !== 'object') {
    throw new Error('mqtt:publishProxy: args must be an object');
  }
  const a = args as Record<string, unknown>;
  const hasData = a.data != null;
  const hasText = typeof a.text === 'string';
  assertValidationRules([
    [
      typeof a.topic === 'string' && a.topic.trim().length > 0,
      'mqtt:publishProxy: topic must be a non-empty string',
    ],
    [typeof a.topic === 'string' && a.topic.length <= 512, 'mqtt:publishProxy: topic too long'],
    [hasData || hasText, 'mqtt:publishProxy: data or text required'],
    [!hasText || (a.text as string).length <= 512 * 1024, 'mqtt:publishProxy: text too long'],
    [
      !hasData || a.data instanceof Uint8Array || ArrayBuffer.isView(a.data),
      'mqtt:publishProxy: data must be Uint8Array',
    ],
    [!hasData || isPublishProxyDataWithinLimit(a.data), 'mqtt:publishProxy: data too long'],
    [
      a.retained == null || typeof a.retained === 'boolean',
      'mqtt:publishProxy: retained must be a boolean',
    ],
  ]);
}

// Enable Web Serial at the process level (LoRa BLE uses sidecar btleplug, not Web Bluetooth).
app.commandLine.appendSwitch('enable-blink-features', 'Serial');
if (process.platform === 'linux') {
  app.commandLine.appendSwitch('enable-experimental-web-platform-features');
}
// OS-specific (#1487): Chromium audio utility can open no WASAPI session on some Win11 USB outs.
if (process.platform === 'win32') {
  app.commandLine.appendSwitch('disable-features', 'AudioServiceOutOfProcess,AudioServiceSandbox');
}

// ─── Icon Path Helper ──────────────────────────────────────────────
/**
 * Resolves the correct icon file based on the platform and package status.
 */
function getAppIconPath() {
  if (process.platform === 'win32') {
    return app.isPackaged
      ? path.join(process.resourcesPath, 'colorado-mesh.ico')
      : path.join(__dirname, '../../resources/icons/win/colorado-mesh.ico');
  }
  if (process.platform === 'darwin') {
    return app.isPackaged
      ? path.join(process.resourcesPath, 'icon.icns')
      : path.join(__dirname, '../../resources/icons/mac/icon.icns');
  }
  // Linux
  return app.isPackaged
    ? path.join(process.resourcesPath, '256x256.png')
    : path.join(__dirname, '../../resources/icons/linux/256x256.png');
}

function buildTrayIcon(hasUnread: boolean): Electron.NativeImage {
  let base = nativeImage.createEmpty();
  try {
    if (process.platform === 'darwin') {
      const trayIconPath = app.isPackaged
        ? path.join(process.resourcesPath, 'macos-menubar-icon-Template.png')
        : path.join(
            __dirname,
            '../../resources/icons/mac/macos-menubar-icon-Template/macos-menubar-icon-Template.png',
          );
      base = nativeImage.createFromPath(trayIconPath);
      base.setTemplateImage(true);
    } else {
      const trayIconPath = app.isPackaged
        ? path.join(process.resourcesPath, '256x256.png')
        : path.join(__dirname, '../../resources/icons/linux/256x256.png');
      base = nativeImage.createFromPath(trayIconPath).resize({ width: 22, height: 22 });
    }
  } catch (e) {
    console.error(
      'mcL0048 [main] tray icon load failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }

  if (!hasUnread) return base;

  try {
    // Overlay the red unread dot (BGRA + halo; see paintTrayUnreadDot / #1455).
    // Use getSize() after resize so the dot scales correctly with retina/2x template images.
    // toBitmap() on macOS template images may return a buffer that is not exactly
    // width*height*4 bytes, so we allocate the expected size and copy what we have.
    const { width: actualW, height: actualH } = base.getSize();
    const expectedSize = actualW * actualH * 4;
    const rawBitmap = base.toBitmap();
    const bitmap = Buffer.alloc(expectedSize, 0);
    rawBitmap.copy(bitmap, 0, 0, Math.min(rawBitmap.length, expectedSize));

    // Production ships `tray-unread-dot.js` beside index.js (out of measured budget).
    loadPaintTrayUnreadDot()(bitmap, actualW, actualH);
    // OS-specific: createFromBitmap() builds a fresh NSImage and drops the template flag
    // set on the base load above. Leave unread non-template so the red badge stays colored.
    return nativeImage.createFromBitmap(bitmap, { width: actualW, height: actualH });
  } catch (e) {
    console.error(
      'mcL0049 [main] tray unread icon overlay failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return base;
  }
}

function setupTray() {
  if (tray && !tray.isDestroyed()) return;
  try {
    tray = new Tray(buildTrayIcon(false));
    tray.setToolTip('Mesh-Client');
    tray.on('click', () => {
      showOrCreateMainWindow();
    });
    trayContextMenu = Menu.buildFromTemplate([
      {
        label: 'Show Mesh-Client',
        click: () => {
          showOrCreateMainWindow();
        },
      },
      { type: 'separator' },
      {
        label: `About ${app.name}`,
        click: () => {
          showAboutDialog();
        },
      },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          void quitMainProcess();
        },
      },
    ]);
    tray.setContextMenu(trayContextMenu);
  } catch (e) {
    console.error(
      'mcL0050 [main] tray setup failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    tray = null;
    trayContextMenu = null;
  }
}

function applyAboutPanelOptions(): void {
  // GitHub #406: On Windows 11, Electron’s native About path (`setAboutPanelOptions` / `showAboutPanel`)
  // can fault the process with no JS exception (upstream Electron + Win32 shell bug). We skip
  // registering the panel on win32 because `showAboutDialog` uses the HTML fallback instead.
  if (process.platform === 'win32') {
    return;
  }
  const version = app.getVersion();
  const credits = [
    `Version ${version}`,
    '',
    APP_ABOUT_TAGLINE,
    '',
    `Reticulum support uses a bundled AGPL-3.0-or-later sidecar (mesh-client-reticulum). See ${docsSitePageUrl('reticulum')} and ${docsSitePageUrl('license')}.`,
    '',
    'Reticulum stack inspiration: Ratspeak (https://github.com/ratspeak/Ratspeak)',
    '',
    'License: GPL-3.0-or-later (application code). AGPL-3.0-or-later applies to the bundled Reticulum sidecar binary.',
    'Author: Colorado Mesh',
    '',
    `Website:  ${HELP_URL_WEBSITE}`,
    `GitHub:   ${HELP_URL_GITHUB}`,
    `Discord:  ${HELP_URL_DISCORD}`,
  ].join('\n');

  const iconCandidate = path.join(process.resourcesPath, '256x256.png');
  const iconPath = fs.existsSync(iconCandidate) ? iconCandidate : undefined;

  try {
    if (process.platform === 'linux') {
      app.setAboutPanelOptions({
        applicationName: app.name,
        applicationVersion: version,
        copyright: 'Copyright © Colorado Mesh',
        credits,
        authors: ['Colorado Mesh'],
        website: HELP_URL_WEBSITE,
        ...(iconPath ? { iconPath } : {}),
      });
    } else {
      app.setAboutPanelOptions({
        applicationName: app.name,
        applicationVersion: version,
        copyright: 'Copyright © Colorado Mesh',
        credits,
        ...(iconPath ? { iconPath } : {}),
      });
    }
  } catch (e: unknown) {
    console.warn(
      'mcL0051 [main] setAboutPanelOptions failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }
}

function openHelpExternalLink(rawUrl: string): void {
  const target = parseHttpOrHttpsUrl(rawUrl);
  if (!target) {
    console.warn('mcL0052 [main] help link: invalid url', sanitizeLogMessage(rawUrl.slice(0, 200)));
    return;
  }
  console.debug(`[main] help link: openExternal url=${sanitizeLogMessage(target.toString())}`);
  void shell.openExternal(target.toString() /* parseHttpOrHttpsUrl */).catch((e: unknown) => {
    console.error(
      'mcL0053 [main] help link: openExternal failed',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  });
}

function buildHelpMenuExternalLinkItems(): (
  { type: 'separator' } | { label: string; click: () => void }
)[] {
  return [
    { type: 'separator' as const },
    {
      label: 'Colorado Mesh Website',
      click: () => {
        openHelpExternalLink(HELP_URL_WEBSITE);
      },
    },
    {
      label: 'GitHub Repository',
      click: () => {
        openHelpExternalLink(HELP_URL_GITHUB);
      },
    },
    {
      label: 'Discord',
      click: () => {
        openHelpExternalLink(HELP_URL_DISCORD);
      },
    },
  ];
}

/**
 * GitHub #406: Windows 11 can hard-exit the app inside Electron’s native About APIs (`showAboutPanel`
 * and related Win32 shell UI) before any try/catch — upstream Electron/Win32 bug. This replaces
 * that path with a sandboxed data-URL window; https navigations are routed to `openHelpExternalLink`.
 */
function showWindowsAboutFallbackWindow(): void {
  try {
    if (windowsAboutWindow && !windowsAboutWindow.isDestroyed()) {
      windowsAboutWindow.show();
      windowsAboutWindow.focus();
      return;
    }

    const parent = BrowserWindow.getFocusedWindow() ?? mainWindow ?? undefined;
    const html = buildWindowsAboutDocumentHtml(app.name, app.getVersion());
    const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;

    console.debug(
      '[main] about: opening Windows HTML fallback',
      sanitizeLogMessage(`parent=${Boolean(parent)}`),
    );

    const win = new BrowserWindow({
      width: 440,
      height: 480,
      resizable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      parent: parent ?? undefined,
      modal: Boolean(parent),
      title: `About ${app.name}`,
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: false,
      },
    });

    windowsAboutWindow = win;

    win.webContents.on('will-navigate', (event, url) => {
      if (url.startsWith('data:') || url === 'about:blank') return;
      const t = parseHttpOrHttpsUrl(url);
      if (t) {
        event.preventDefault();
        openHelpExternalLink(t.toString());
        return;
      }
      event.preventDefault();
    });

    win.webContents.setWindowOpenHandler(({ url }) => {
      // deny unexpected child windows (check:electron-security scans this block)
      const t = parseHttpOrHttpsUrl(url);
      if (t) {
        openHelpExternalLink(t.toString());
      }
      return { action: 'deny' };
    });

    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.show();
    });

    win.on('closed', () => {
      if (windowsAboutWindow === win) windowsAboutWindow = null;
    });

    void win.loadURL(dataUrl).catch((e: unknown) => {
      console.error(
        'mcL0054 [main] about: Windows HTML load failed',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      if (!win.isDestroyed()) win.destroy();
      if (windowsAboutWindow === win) windowsAboutWindow = null;
    });
  } catch (e: unknown) {
    console.error(
      'mcL0055 [main] about: Windows HTML fallback failed',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    try {
      dialog.showErrorBox(
        `About ${app.name}`,
        `${app.name}\nVersion ${app.getVersion()}\n\nCould not open the About window.`,
      );
    } catch (e: unknown) {
      console.debug(
        '[main/index] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
  }
}

function showAboutDialog(): void {
  const appName = app.name;
  const version = app.getVersion();

  try {
    console.debug(`[main] about dialog: opening app=${sanitizeLogMessage(appName)}`);
    // GitHub #406: same Electron/Win32 native About bug as above — do not call `showAboutPanel` here.
    if (process.platform === 'win32') {
      showWindowsAboutFallbackWindow();
      return;
    }
    app.showAboutPanel();
  } catch (e) {
    console.error(
      'mcL0056 [main] about dialog failed',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );

    try {
      dialog.showErrorBox(`About ${appName}`, `${appName}\nVersion ${version}`);
    } catch (fallbackError) {
      console.error(
        'mcL0057 [main] about dialog fallback failed',
        sanitizeLogMessage(
          fallbackError instanceof Error ? fallbackError.message : String(fallbackError),
        ),
      );
    }
  }
}

/**
 * Application menu: macOS uses the app-name menu (About, updates, Hide, Quit), editMenu,
 * and Help (project links). Windows/Linux get File (Quit), Edit, and Help (About, updates, links)
 * so About is reachable from the menu bar and standard edit shortcuts work.
 */
function setupAppMenu() {
  applyAboutPanelOptions();

  if (process.platform === 'darwin') {
    appMenu = Menu.buildFromTemplate([
      {
        label: app.name,
        submenu: [
          {
            label: `About ${app.name}`,
            click: () => {
              showAboutDialog();
            },
          },
          { type: 'separator' as const },
          {
            label: 'Check for Updates\u2026',
            click: () => getCheckNowFromMenu()?.(),
          },
          { type: 'separator' as const },
          {
            label: 'Hide',
            accelerator: 'Command+H',
            click: () => {
              app.hide();
            },
          },
          { type: 'separator' as const },
          {
            label: 'Quit',
            accelerator: 'Command+Q',
            click: () => {
              isQuitting = true;
              mqttManager.disconnect();
              meshtasticFeedPool.disconnect();
              meshcoreMqttPool.disconnect();
              meshcomMqttAdapter.disconnect();
              app.quit();
            },
          },
        ],
      },
      { role: 'editMenu' as const },
      {
        label: 'Help',
        submenu: buildHelpMenuExternalLinkItems().filter(
          (item): item is { label: string; click: () => void } => !('type' in item),
        ),
      },
    ]);
  } else {
    appMenu = Menu.buildFromTemplate([
      {
        label: 'File',
        submenu: [
          {
            label: 'Quit',
            accelerator: 'Ctrl+Q',
            click: () => {
              isQuitting = true;
              mqttManager.disconnect();
              meshtasticFeedPool.disconnect();
              meshcoreMqttPool.disconnect();
              meshcomMqttAdapter.disconnect();
              app.quit();
            },
          },
        ],
      },
      { role: 'editMenu' as const },
      {
        label: 'Help',
        submenu: [
          {
            label: `About ${app.name}`,
            click: () => {
              showAboutDialog();
            },
          },
          { type: 'separator' as const },
          {
            label: 'Check for Updates\u2026',
            click: () => getCheckNowFromMenu()?.(),
          },
          ...buildHelpMenuExternalLinkItems(),
        ],
      },
    ]);
  }
  Menu.setApplicationMenu(appMenu);
}

/**
 * Win/Linux: Hunspell only runs after languages are set (see Electron spellchecker tutorial).
 * macOS: native checker; still ensure the session flag is on. Re-run after load in case
 * dictionary lists populate asynchronously.
 */
function pickSpellcheckerLanguages(available: string[], locale: string): string[] {
  // Normalize codes for matching (both sides to hyphens) but pass original codes through.
  const normAvailable = available.map((c) => c.replace(/_/g, '-'));
  const loc = locale.replace(/_/g, '-');
  const picked: string[] = [];

  const exactIdx = normAvailable.indexOf(loc);
  if (exactIdx !== -1) picked.push(available[exactIdx]);
  const region = loc.split(/[-_]/)[0];
  if (region) {
    for (let i = 0; i < available.length; i++) {
      const normCode = normAvailable[i];
      if (
        (normCode === region || normCode.startsWith(`${region}-`)) &&
        !picked.includes(available[i])
      ) {
        picked.push(available[i]);
      }
    }
  }
  if (picked.length === 0) {
    const enIdx = normAvailable.indexOf('en-US');
    if (enIdx !== -1) picked.push(available[enIdx]);
  }
  if (picked.length === 0) picked.push(available[0]);
  return picked.slice(0, 3);
}

function configureRendererSpellcheck(sess: Session): void {
  try {
    sess.setSpellCheckerEnabled(true);

    const available = sess.availableSpellCheckerLanguages;
    if (!Array.isArray(available) || available.length === 0) {
      console.warn('mcL0058 [main] spellcheck: no dictionaries listed yet (retry after load)');
      return;
    }
    sess.setSpellCheckerLanguages(pickSpellcheckerLanguages(available, app.getLocale()));
  } catch (e) {
    console.warn(
      'mcL0059 [main] configureRendererSpellcheck',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }
}

function retryRendererSpellcheck(sess: Session): void {
  configureRendererSpellcheck(sess);
  for (const delayMs of [250, 1000, 5000]) {
    setTimeout(() => {
      configureRendererSpellcheck(sess);
    }, delayMs);
  }
}

interface SpellcheckReplacePayload {
  suggestion: string;
  misspelledWord: string;
  selectionStartOffset?: number;
}

/** Chromium replaceMisspelling does not update React-controlled fields; renderer syncs via IPC. */
function applySpellcheckSuggestion(
  win: BrowserWindow,
  suggestion: string,
  misspelledWord: string,
  selectionStartOffset?: number,
): void {
  const wc = win.webContents;
  wc.replaceMisspelling(suggestion);
  if (!misspelledWord) return;
  const payload: SpellcheckReplacePayload = {
    suggestion,
    misspelledWord,
    ...(selectionStartOffset != null ? { selectionStartOffset } : {}),
  };
  wc.send('spellcheck:replace', payload);
}

function parseHttpOrHttpsUrl(raw: string): URL | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed;
  } catch (e: unknown) {
    console.debug(
      '[main/index] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }
  return null;
}

function openExternalHttpOrHttpsIfExternal(currentUrl: string, targetUrl: string): boolean {
  const target = parseHttpOrHttpsUrl(targetUrl);
  if (!target) return false;

  // Keep same-origin navigations inside Electron; only external websites are routed to the system browser.
  const current = parseHttpOrHttpsUrl(currentUrl);
  if (current?.origin === target.origin) return false;

  shell.openExternal(target.toString()).catch((e: unknown) => {
    console.error(
      'mcL0060 [main] external link open failed',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  });
  return true;
}

/**
 * Whether the App → Window "close to tray" setting is on. Main reads only SQLite
 * (the renderer persists via appSettings:set), so no extra IPC channel is needed.
 * A read error is not a stored "off" value; fall back to the first-run default (on).
 */
function readCloseToTrayEnabled(): boolean {
  try {
    const row = getDatabase()
      .prepareOnce('SELECT value FROM app_settings WHERE key = ?')
      .get<{ value: string }>(CLOSE_TO_TRAY_SETTING_KEY);
    return closeToTrayEnabledFromStored(row?.value);
  } catch (e) {
    console.debug(
      '[main] close-to-tray flag read failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return true;
  }
}

/**
 * App → Window keep-awake mode. Main reads only SQLite (the renderer persists via
 * appSettings:set), so no extra IPC channel is needed. A read error is not a stored
 * "off"; fall back to the default (radio hardware only).
 */
function readPowerSaveMode(): PowerSaveMode {
  try {
    const row = getDatabase()
      .prepareOnce('SELECT value FROM app_settings WHERE key = ?')
      .get<{ value: string }>(PREVENT_SLEEP_SETTING_KEY);
    return powerSaveModeFromStored(row?.value);
  } catch (e) {
    console.debug(
      '[main] power-save mode read failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return DEFAULT_POWER_SAVE_MODE;
  }
}

function createWindow() {
  rendererHeartbeatWatchdog.expectVisibleHeartbeat();
  const savedState = readWindowState(WINDOW_STATE_PATH);
  const bounds = isWindowStateOnScreen(savedState, screen.getAllDisplays())
    ? savedState
    : DEFAULT_WINDOW_STATE;
  const center = bounds === DEFAULT_WINDOW_STATE;

  const win = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: center ? undefined : bounds.x,
    y: center ? undefined : bounds.y,
    minWidth: 900,
    minHeight: 600,
    title: 'Mesh Client',
    // Use the helper to select .ico, .icns, or .png automatically
    icon: getAppIconPath(),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      webviewTag: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Inline misspelling marks and context-menu suggestions (all platforms). macOS app menu
      // stays minimal (no role-based Edit menu) to reduce WeakPtr menu-bridge noise.
      spellcheck: true,
      // Security note: experimentalFeatures enables Web Serial for direct serial communication.
      // Its origin-scoped grants use setPermissionCheckHandler and the guarded serial picker.
      // LoRa BLE uses the native sidecar, not Chromium Web Bluetooth permissions.
      experimentalFeatures: true,
    },
  });
  mainWindow = win;
  rendererMemoryAutoSampler?.stop();
  rendererMemoryAutoSampler = createRendererMemoryAutoSampler({
    getWindow: () => mainWindow,
    getDb: () => getDatabaseIfOpen(),
    getAppMetrics: () => app.getAppMetrics(),
    getAppVersion: () => app.getVersion(),
  });
  let trustedRendererUrl = '';

  // Save listeners first, then restore, so a maximized/full-screen relaunch is persisted.
  attachWindowStatePersistence(win, {
    initialState: bounds,
    writeState: (state) => {
      writeWindowState(WINDOW_STATE_PATH, state);
    },
  });

  // External link handling: route http/https websites to the system browser.
  // Failure point: malicious URL schemes attempting protocol-handler abuse.
  // Guardrail: only pass validated http:/https: URLs to `shell.openExternal()`.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (typeof url === 'string') openExternalHttpOrHttpsIfExternal(trustedRendererUrl, url);
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedRendererNavigation(trustedRendererUrl, url)) {
      event.preventDefault();
      openExternalHttpOrHttpsIfExternal(trustedRendererUrl, url);
    }
  });
  win.webContents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame && !isAllowedRendererNavigation(trustedRendererUrl, event.url)) {
      event.preventDefault();
    }
  });
  win.webContents.on('will-redirect', (event, url) => {
    if (!isAllowedRendererNavigation(trustedRendererUrl, url)) event.preventDefault();
  });

  configureRendererSpellcheck(win.webContents.session);
  // Reset after a committed main-frame navigation. did-start-navigation also fires for
  // navigations that are later cancelled; did-navigate only runs once the load commits.
  // Same-document hash changes use did-navigate-in-page and do not clear interest.
  win.webContents.on('did-navigate', () => {
    resetLogLineInterest();
    resetMqttBrokerRawInterest();
    // The page decides whether to observe; the next one asks again if it is still on.
    meshcoreMqttPool.setObserver(null);
  });
  win.webContents.on('did-finish-load', () => {
    retryRendererSpellcheck(win.webContents.session);
    flushPendingOpenUrl();
  });

  // Electron does not show any context menu by default. Spell suggestions only exist on this
  // event (see spellchecker tutorial). Text fields get cut/copy/paste even with no misspelling;
  // selected read-only text (trace results, node details, logs) gets Copy.
  attachWindowContextMenu(win, (params) => ({
    replaceMisspelling: (suggestion) => {
      applySpellcheckSuggestion(
        win,
        suggestion,
        params.misspelledWord ?? '',
        params.selectionStartOffset,
      );
    },
    addToDictionary: (word) => {
      win.webContents.session.addWordToSpellCheckerDictionary(word);
    },
  }));

  // ─── Web Serial: Port Selection ────────────────────────────────────
  // Electron requires this handler for navigator.serial.requestPort()
  // to work. Without it, the Web Serial API throws.
  const winContents = win.webContents;
  const serialSession = winContents.session;
  const handleSelectSerialPort = (
    event: ElectronEvent,
    portList: SerialPort[],
    requestingContents: WebContents,
    callback: (portId: string) => void,
  ): void => {
    event.preventDefault();
    // Session-scoped handlers outlive the window; never dereference a destroyed WebContents.
    try {
      if (
        winContents.isDestroyed() ||
        requestingContents !== winContents ||
        requestingContents.isDestroyed() ||
        !isAllowedRendererNavigation(trustedRendererUrl, requestingContents.mainFrame.url)
      ) {
        callback('');
        return;
      }
    } catch (e: unknown) {
      console.debug(
        '[IPC] select-serial-port origin check failed ' +
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      callback('');
      return;
    }

    // Warn if a previous callback is being replaced (renderer re-triggered before resolving)
    if (pendingSerialCallback) {
      console.warn('mcL0061 [IPC] select-serial-port: replacing stale pendingSerialCallback');
    }

    // Store callback so we can resolve it when the user picks a port
    pendingSerialCallback = callback;
    clearPendingSerialSelectionTimer();

    console.debug(`[IPC] select-serial-port: discovered ${portList.length} port(s)`);

    // Auto-cancel if the picker is left open too long (flashing can take longer than 60s)
    pendingSerialSelectionTimer = setTimeout(() => {
      if (pendingSerialCallback === callback) {
        console.warn(
          'mcL0062 [IPC] Serial port selection callback stale after timeout — auto-cancelling',
        );
        pendingSerialCallback('');
        pendingSerialCallback = null;
        clearLastSerialPortDiscovery();
      }
      pendingSerialSelectionTimer = null;
    }, SERIAL_PORT_SELECTION_TIMEOUT_MS);

    lastSerialPortIds = new Set(portList.map((p) => p.portId));
    lastSerialPortsById = new Map(
      portList.map((p) => [
        p.portId,
        {
          displayName: p.displayName || p.portName || `Port ${p.portId}`,
          portName: p.portName || '',
          vendorId: p.vendorId,
          productId: p.productId,
        },
      ]),
    );
    // Send port list to renderer for selection
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(
          'serial-ports-discovered',
          portList.map((p) => ({
            portId: p.portId,
            displayName: p.displayName || p.portName || `Port ${p.portId}`,
            portName: p.portName || '',
            vendorId: p.vendorId,
            productId: p.productId,
          })),
        );
      }
    } catch (e: unknown) {
      console.debug(
        '[IPC] serial-ports-discovered send failed ' +
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      callback('');
      return;
    }
  };
  serialSession.on('select-serial-port', handleSelectSerialPort);
  win.once('closed', () => {
    serialSession.removeListener('select-serial-port', handleSelectSerialPort);
  });

  // ─── Legacy Chromium Bluetooth chooser cancellation ───────────────────
  // LoRa BLE uses sidecar GATT on all platforms. Cancel Chromium's chooser so a
  // stray requestDevice() cannot hang the session.
  mainWindow.webContents.on('select-bluetooth-device', (event, deviceList, callback) => {
    event.preventDefault();
    console.debug(
      `[IPC] select-bluetooth-device: cancelling (${deviceList.length} device(s); Web BT LoRa removed)`,
    );
    callback('');
  });

  const permissionLog = new PermissionDecisionLogger();
  // Session-scoped handlers outlive this window. Read only captured values plus guarded
  // WebContents APIs; touching the window's webContents after close throws
  // "Object has been destroyed" from Chromium's callback (see #1641).
  const sameRendererContents = (contents: WebContents | null | undefined): boolean =>
    contents === winContents;
  const requestingFrameUrl = (
    contents: WebContents | null | undefined,
    requestUrl: string | undefined,
  ): string => {
    if (requestUrl) return requestUrl;
    try {
      if (contents && !contents.isDestroyed()) return contents.mainFrame.url;
    } catch (e: unknown) {
      console.debug(
        '[main] permission requesting frame url failed ' +
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
    return '';
  };
  const rendererContentsAvailable = (): boolean => !winContents.isDestroyed();

  // Allow serial, geolocation, and media (camera / future live audio). Deny web-app-installation etc.
  serialSession.setPermissionCheckHandler(
    (requestingContents, permission, requestingOrigin, details) => {
      try {
        if (!rendererContentsAvailable()) return false;
        const trusted = isAllowedRendererPermission({
          rendererUrl: trustedRendererUrl,
          sameWebContents: sameRendererContents(requestingContents),
          isMainFrame: details.isMainFrame,
          requestingUrl: requestingFrameUrl(requestingContents, details.requestingUrl),
          requestingOrigin,
        });
        const granted =
          trusted &&
          (permission === 'serial' ||
            permission === 'geolocation' ||
            permission === 'media' ||
            permission === 'notifications');
        permissionLog.log('checkHandler', permission, granted);
        return granted;
      } catch (e: unknown) {
        console.debug(
          '[main] permission check handler failed ' +
            sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
        );
        return false;
      }
    },
  );

  // Grant geolocation (browser GPS fallback), media (camera QR; microphone reserved for future LXST)
  // and notifications (renderer `new Notification` for chat / node / ops / MECP alerts).
  serialSession.setPermissionRequestHandler((requestingContents, permission, callback, details) => {
    try {
      if (!rendererContentsAvailable()) {
        callback(false);
        return;
      }
      const trusted = isAllowedRendererPermission({
        rendererUrl: trustedRendererUrl,
        sameWebContents: sameRendererContents(requestingContents),
        isMainFrame: details.isMainFrame,
        requestingUrl: requestingFrameUrl(requestingContents, details.requestingUrl),
      });
      const grant =
        trusted &&
        (permission === 'geolocation' || permission === 'media' || permission === 'notifications');
      permissionLog.log('requestHandler', permission, grant);
      callback(grant);
    } catch (e: unknown) {
      console.debug(
        '[main] permission request handler failed ' +
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      callback(false);
    }
  });

  // ─── Device permission (serial / HID / USB only) ───────────────────
  // setDevicePermissionHandler covers navigator.serial / hid / usb — not Bluetooth.
  // Bluetooth uses select-bluetooth-device above. Without a handler, Chromium can
  // show a blank overlay for device permission prompts.
  serialSession.setDevicePermissionHandler((details) => {
    try {
      return (
        details.deviceType === 'serial' &&
        isAllowedRendererDeviceOrigin(trustedRendererUrl, details.origin)
      );
    } catch (e: unknown) {
      console.debug(
        '[main] device permission handler failed ' +
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      return false;
    }
  });

  if (!hasInstalledOsmReferrerHook) {
    hasInstalledOsmReferrerHook = true;
    mainWindow.webContents.session.webRequest.onBeforeSendHeaders(
      { urls: ['https://*.tile.openstreetmap.org/*'] },
      (details, callback) => {
        const nextHeaders = details.requestHeaders;
        nextHeaders.Referer = OSM_HTTP_REFERRER;
        callback({ requestHeaders: nextHeaders });
      },
    );
  }

  // ─── Renderer crash / load failure detection ──────────────────────
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    // Drop stale +1 from the dead renderer; survivors remount after reload.
    resetLogLineInterest();
    resetMqttBrokerRawInterest();
    // The page decides whether to observe; the next one asks again if it is still on.
    meshcoreMqttPool.setObserver(null);
    if (details.reason === 'clean-exit' || isQuitting) {
      return;
    }
    const detail = `reason=${details.reason} exit=${String(details.exitCode ?? 'n/a')}`;
    console.error('mcL0065 [main] Renderer process gone:', sanitizeLogMessage(detail));
    showCrashReportDialog({
      source: 'render-process-gone',
      error: new Error(`Renderer process gone: ${detail}`),
      details: {
        reason: details.reason,
        exitCode: details.exitCode ?? null,
      },
      omitSyntheticStack: true,
    });
  });

  mainWindow.webContents.on('unresponsive', () => {
    rendererHeartbeatWatchdog.markRendererUnresponsive();
  });
  mainWindow.webContents.on('responsive', () => {
    rendererHeartbeatWatchdog.markRendererResponsive();
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDesc, validatedURL) => {
    console.error(
      'mcL0066 [main] Failed to load:',
      errorCode,
      sanitizeLogMessage(errorDesc),
      sanitizeLogMessage(validatedURL),
    );
    // ERR_ABORTED (-3) often means navigation was cancelled; avoid noisy dialog
    if (errorCode === -3) return;
    try {
      const isDev = Boolean(process.env.VITE_DEV_SERVER_URL);
      const hint = isDev
        ? 'Ensure the dev server is running (pnpm run dev) and the URL is reachable.'
        : 'The app bundle may be missing or damaged. Try reinstalling or run from source with pnpm run build && pnpm start.';
      dialog.showErrorBox(
        'Mesh-Client — Failed to Load',
        `Could not load the application UI (code ${errorCode}: ${errorDesc}).\n\n${hint}\n\nURL: ${validatedURL}`,
      );
    } catch (e: unknown) {
      console.debug(
        '[main/index] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
  });

  setMainWindow(mainWindow);
  mainWindow.webContents.on('console-message', (details) => {
    forwardRendererConsoleMessage(details);
  });

  // Load the app
  const loadRenderer = async (beforeLoad?: () => void) => {
    const distIndexPath = path.join(__dirname, '../../dist/renderer/index.html');
    const devServerUrl = process.env.VITE_DEV_SERVER_URL;
    const migrationOptions = {
      devServerUrl,
      userDataPath: app.getPath('userData'),
      legacyMigrationUrl: pathToFileURL(path.join(__dirname, '../../dist/renderer/migration.html'))
        .href,
      appVersion: app.getVersion(),
      unloadRendererBeforeRepair: async () => {
        await win.loadURL('about:blank');
        if (win.isDestroyed()) throw new Error('Renderer window closed before storage repair');
      },
      readStorageDeletionStates: () => {
        const rows = getDatabase()
          .prepareOnce('SELECT key, value FROM app_settings WHERE key LIKE ?')
          .all<{ key: string; value: string }>(`${RENDERER_STORAGE_DELETION_SETTING_PREFIX}%`);
        return Object.fromEntries(
          rows
            .filter((row) => isRendererStorageDeletionSetting(row.key))
            .map((row) => [
              row.key.slice(RENDERER_STORAGE_DELETION_SETTING_PREFIX.length),
              parseRendererStorageDeletionState(row.value),
            ]),
        );
      },
      commitImportedStorageIntents: (
        intents: Parameters<typeof commitImportedRendererStorageIntents>[1],
      ) => {
        commitImportedRendererStorageIntents(getDatabase(), intents);
      },
      seedDurableStorage: (entries: Record<string, string>) => {
        seedDurableRendererSettings(getDatabase(), entries);
        seedIncidentsOn(getDatabase(), entries['mesh-client:incidents'] ?? null);
      },
    };
    // Explicit resets take priority over origin recovery flags and must finish before any UI loads.
    await resumePendingRendererStorageReset({
      ...migrationOptions,
      clearSessionStorage: async () => {
        await win.webContents.session.clearStorageData({
          storages: ['cookies', 'localstorage', 'cachestorage', 'shadercache', 'serviceworkers'],
        });
        win.webContents.session.flushStorageData();
        await win.webContents.session.clearCache();
        await wadameshSessionsRef?.clearWadameshSessions();
      },
      resetDurableStorage: () => {
        resetDurableRendererData(getDatabase());
      },
    });
    const migrationResult = await runWebStorageOriginMigration(migrationOptions);
    const resolved = resolveRendererLoadUrl({
      devServerUrl,
      distIndexPath,
      customProtocolUrl: RENDERER_INDEX_URL,
      migrationCompleted: migrationResult === 'completed',
    });
    if (win.isDestroyed()) return;
    beforeLoad?.();
    trustedRendererUrl = resolved.url;
    console.debug('[Startup] renderer URL:', sanitizeLogMessage(resolved.url));
    console.debug('[Startup] app.isPackaged:', app.isPackaged);
    console.debug('[Startup] userData:', sanitizeLogMessage(app.getPath('userData')));
    if (resolved.openDevTools) {
      win.webContents.openDevTools();
    }
    let source = resolved.source;
    let phase: string = migrationResult;
    if (resolved.source === 'dist' || resolved.source === 'custom-protocol') {
      await win.loadURL(resolved.url, {
        httpReferrer: OSM_HTTP_REFERRER,
      });
      if (resolved.source === 'custom-protocol') {
        let health = await checkRendererOriginStorageHealth(migrationOptions, win.webContents);
        if (win.isDestroyed()) return;
        if (health === 'repaired') {
          phase = 'repaired';
          await win.loadURL(resolved.url, { httpReferrer: OSM_HTTP_REFERRER });
          if (win.isDestroyed()) return;
          health = await checkRendererOriginStorageHealth(migrationOptions, win.webContents, false);
          if (win.isDestroyed()) return;
        }
        if (health === 'failed') {
          phase = 'health-failed';
          source = 'dist';
          trustedRendererUrl = pathToFileURL(distIndexPath).href;
          await win.loadURL(trustedRendererUrl, { httpReferrer: OSM_HTTP_REFERRER });
        }
      }
    } else {
      await win.loadURL(resolved.url);
    }
    if (win.isDestroyed()) return;
    // One start baseline + ~15 min cadence after the trusted app URL (not about:blank repair loads).
    const loadedUrl = win.webContents.getURL();
    if (loadedUrl && loadedUrl !== 'about:blank' && !loadedUrl.startsWith('data:')) {
      rendererMemoryAutoSampler?.stop();
      rendererMemoryAutoSampler?.start();
    }
    // Diagnostics must not delay startup or poison the promise awaited by data reset.
    void (async () => {
      let isolated: boolean | 'unknown' = 'unknown';
      try {
        isolated =
          (await win.webContents.executeJavaScript('globalThis.crossOriginIsolated === true')) ===
          true;
      } catch (e: unknown) {
        console.debug(
          '[main/index] catch:',
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
        );
      }
      console.debug(
        '[Startup] renderer load source:',
        source,
        'phase:',
        phase,
        'crossOriginIsolated:',
        isolated,
      );
    })();
    console.debug('[Startup] renderer loaded:', sanitizeLogMessage(win.webContents.getURL()));
  };
  reloadMainRenderer = loadRenderer;
  rendererLoadPromise = loadRenderer();
  void rendererLoadPromise.catch((e: unknown) => {
    console.error(
      'mcL0067 [main] Failed to load renderer:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  });

  mainWindow.on('closed', () => {
    // Session handlers capture this window; clear them so a later Chromium callback cannot
    // dereference the destroyed window (#1641). createWindow re-registers on the next open.
    try {
      serialSession.setPermissionCheckHandler(null);
      serialSession.setPermissionRequestHandler(null);
      serialSession.setDevicePermissionHandler(null);
    } catch (e: unknown) {
      console.debug(
        '[main] session handler cleanup failed ' +
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
    rendererMemoryAutoSampler?.stop();
    rendererMemoryAutoSampler = null;
    setMainWindow(null);
    mainWindow = null;
    reloadMainRenderer = null;
    rendererLoadPromise = null;
  });
  // Handle window close event (prevent-close when device connected).
  // Close-to-tray (default on) hides the window when a tray exists; if tray
  // setup failed, the helper falls back to the legacy hide/minimize behaviour
  // so the window is not stranded hidden with nothing to restore it from.
  win.on('close', (event) => {
    const action = resolveWindowCloseAction({
      platform: process.platform,
      isQuitting,
      hasConnection: hasLiveConnection(),
      closeToTrayEnabled: readCloseToTrayEnabled(),
      trayAvailable: tray !== null,
    });
    if (action === 'allow') return;
    event.preventDefault();
    if (action === 'hide') {
      console.debug('[main] window close event: hiding to tray (device connected)');
      win.hide();
    } else {
      console.debug('[main] window close event: minimizing (device connected)');
      win.minimize();
    }
  });

  win.on('focus', () => {
    rendererHeartbeatWatchdog.expectVisibleHeartbeat();
    refreshUnreadAppBadge();
  });

  setupTray();

  if (!offlineTileCache) {
    offlineTileCache = createTileCache(app.getPath('userData'));
    // Custom XYZ / MBTiles live outside tile-cache/ so "Clear tile cache" never drops the allowlist.
    customMapSources = new CustomMapSourcesService(
      new CustomMapSourceStore(path.join(app.getPath('userData'), 'offline-maps')),
      () => offlineTileCache,
      async (kind: 'mbtiles' | 'pmtiles') => {
        const opts: Electron.OpenDialogOptions = {
          properties: ['openFile'],
          filters: [{ name: kind === 'pmtiles' ? 'PMTiles' : 'MBTiles', extensions: [kind] }],
        };
        const result = mainWindow
          ? await dialog.showOpenDialog(mainWindow, opts)
          : await dialog.showOpenDialog(opts);
        return result.canceled ? null : (result.filePaths[0] ?? null);
      },
    );
    protocol.handle(
      'mesh-tiles',
      createMeshTilesProtocolHandler({
        cache: offlineTileCache,
        getAppVersion: () => app.getVersion(),
        customSources: customMapSources,
      }),
    );
    registerOfflineMapsIpcHandlers(
      () => mainWindow,
      () => offlineTileCache,
      () => customMapSources,
    );
    registerMapOverlayIpcHandlers(() => mainWindow);
    protocol.handle(
      'mesh-weather',
      createWeatherProtocolHandler({
        getAppVersion: () => app.getVersion(),
      }),
    );
    registerWeatherIpcHandlers({ getAppVersion: () => app.getVersion() });
    registerElevationIpcHandlers({
      getAppVersion: () => app.getVersion(),
      userDataPath: app.getPath('userData'),
      getMainWindow: () => mainWindow,
      isOnline: () => net.isOnline(),
    });
  }
}

// ─── Tray unread badge ──────────────────────────────────────────────
let _cachedBadgeIcon: ReturnType<typeof nativeImage.createFromBuffer> | null = null;
let _cachedTrayIconUnread: Electron.NativeImage | null = null;
let _cachedTrayIconRead: Electron.NativeImage | null = null;
let _lastTrayUnreadVariant: boolean | null = null;
function refreshUnreadAppBadge(): void {
  try {
    updateUnreadAppBadge(
      lastTrayUnreadCount,
      {
        platform: process.platform,
        initializeNotifications: () => {
          // OS-specific: Electron 44 initializes UNUserNotificationCenter and requests
          // badge authorization here. setBadge alone does not request permission.
          // https://github.com/electron/electron/blob/v44.1.1/shell/browser/notifications/mac/notification_presenter_mac.mm
          Notification.isSupported();
        },
        suppressDockBadge: () => false,
        setDockBadge: (text) => {
          app.dock?.setBadge(text);
        },
        setLauncherBadge: (count) => {
          app.setBadgeCount(count);
        },
        setTaskbarBadge: (count) => {
          if (!mainWindow || mainWindow.isDestroyed()) return;
          if (count > 0) {
            _cachedBadgeIcon ??= nativeImage.createFromBuffer(buildBadgePng());
            const description =
              lastTrayUnreadCount > 0
                ? `${lastTrayUnreadCount} unread messages`
                : 'Connection needs attention';
            mainWindow.setOverlayIcon(_cachedBadgeIcon, description);
          } else {
            mainWindow.setOverlayIcon(null, '');
          }
        },
      },
      { connectionAttention: lastTrayConnectionAttention },
    );
  } catch (e) {
    console.error(
      'mcL0068 [main] app unread badge update failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }
}

function parseTrayUnreadPayload(payload: unknown): {
  unread: number;
  connectionAttention: boolean;
} {
  if (payload != null && typeof payload === 'object' && !Array.isArray(payload)) {
    const record = payload as { unread?: unknown; connectionAttention?: unknown };
    const unread = Math.max(0, Math.min(Math.floor(Number(record.unread)) || 0, 99999));
    return {
      unread,
      connectionAttention: record.connectionAttention === true,
    };
  }
  return {
    unread: Math.max(0, Math.min(Math.floor(Number(payload)) || 0, 99999)),
    connectionAttention: false,
  };
}

ipcMain.on('set-tray-unread', (event, payload: unknown) => {
  if (!validateIpcSender(event)) {
    console.warn('mcL0069 [IPC] set-tray-unread: unauthorized sender');
    return;
  }
  try {
    const { unread: n, connectionAttention } = parseTrayUnreadPayload(payload);
    lastTrayUnreadCount = n;
    lastTrayConnectionAttention = connectionAttention;
    refreshUnreadAppBadge();
    const showDot = n > 0 || connectionAttention;
    if (_lastTrayUnreadVariant !== showDot) {
      _lastTrayUnreadVariant = showDot;
      let img: NativeImage;
      if (showDot) {
        _cachedTrayIconUnread ??= buildTrayIcon(true);
        img = _cachedTrayIconUnread;
      } else {
        _cachedTrayIconRead ??= buildTrayIcon(false);
        img = _cachedTrayIconRead;
      }
      tray?.setImage(img);
    }
    let tooltip = 'Mesh-Client';
    if (n > 0 && connectionAttention) {
      tooltip = `Mesh-Client (${n} unread, connection needs attention)`;
    } else if (n > 0) {
      tooltip = `Mesh-Client (${n} unread)`;
    } else if (connectionAttention) {
      tooltip = 'Mesh-Client (connection needs attention)';
    }
    tray?.setToolTip(tooltip);
  } catch (e) {
    console.error(
      'mcL0070 [main] tray unread update failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }
});

function startPowerSaveBlocker(): void {
  if (powerSaveBlockerId !== null) return;
  try {
    powerSaveBlockerId = powerSaveBlocker.start('prevent-app-suspension');
    console.debug('[main] powerSaveBlocker started, id =', powerSaveBlockerId);
  } catch (e) {
    console.error(
      'mcL0071 [main] powerSaveBlocker start failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    powerSaveBlockerId = null;
  }
}

function stopPowerSaveBlocker(): void {
  if (powerSaveBlockerId === null) return;
  try {
    if (powerSaveBlocker.isStarted(powerSaveBlockerId)) {
      powerSaveBlocker.stop(powerSaveBlockerId);
      console.debug('[main] powerSaveBlocker stopped, id =', powerSaveBlockerId);
    }
  } catch (e) {
    console.error(
      'mcL0072 [main] powerSaveBlocker stop failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  } finally {
    powerSaveBlockerId = null;
  }
}

// ─── IPC: Serial port selected by user ──────────────────────────────
ipcMain.on('serial-port-selected', (event, portId: unknown) => {
  if (!validateIpcSender(event)) {
    console.warn('mcL0073 [IPC] serial-port-selected: unauthorized sender');
    return;
  }
  if (!pendingSerialCallback) return;
  const id = typeof portId === 'string' ? portId : '';
  if (id !== '' && !lastSerialPortIds.has(id)) {
    console.warn('mcL0074 [IPC] serial-port-selected: ignoring unknown portId');
    return;
  }
  if (id === '') {
    console.debug('[IPC] serial-port-selected:', '(cancelled)');
  } else {
    const meta = lastSerialPortsById.get(id);
    console.debug(
      '[IPC] serial-port-selected:',
      sanitizeLogMessage(id),
      sanitizeLogMessage(meta?.displayName || ''),
      sanitizeLogMessage(meta?.portName || ''),
      `vid=${sanitizeLogMessage(meta?.vendorId != null ? String(meta.vendorId) : '')}`,
      `pid=${sanitizeLogMessage(meta?.productId != null ? String(meta.productId) : '')}`,
    );
  }
  clearPendingSerialSelectionTimer();
  pendingSerialCallback(id);
  pendingSerialCallback = null;
  clearLastSerialPortDiscovery();
});

// ─── IPC: Cancel Serial selection ───────────────────────────────────
ipcMain.on('serial-port-cancelled', (event) => {
  if (!validateIpcSender(event)) {
    console.warn('mcL0075 [IPC] serial-port-cancelled: unauthorized sender');
    return;
  }
  clearPendingSerialSelectionTimer();
  if (pendingSerialCallback) {
    pendingSerialCallback(''); // Empty string cancels the request
    pendingSerialCallback = null;
  }
  clearLastSerialPortDiscovery();
});

// ─── IPC: Connection status tracking (module-scope, not per-window) ─
ipcMain.on('device-connected', (event, source: unknown, connectionType: unknown) => {
  if (!validateIpcSender(event)) {
    console.warn('mcL0080 [IPC] device-connected: unauthorized sender');
    return;
  }
  const link = normalizePowerSaveLinkType(connectionType);
  if (source === 'meshcore') {
    meshcoreDeviceConnected = true;
    meshcoreConnectionType = link;
  } else {
    meshtasticDeviceConnected = true;
    meshtasticConnectionType = link;
  }
  console.debug('[main] device-connected');
  syncPowerSaveBlocker();
});
ipcMain.on('device-disconnected', (event, source: unknown) => {
  if (!validateIpcSender(event)) {
    console.warn('mcL0081 [IPC] device-disconnected: unauthorized sender');
    return;
  }
  if (source === 'meshcore') {
    meshcoreDeviceConnected = false;
    meshcoreConnectionType = null;
  } else {
    meshtasticDeviceConnected = false;
    meshtasticConnectionType = null;
  }
  console.debug('[main] device-disconnected');
  syncPowerSaveBlocker();
});

// ─── GATT BLE: Forward proxy events to renderer ─────────────────────
gattSidecarProxy.on('adapterState', (state: string) => {
  mainWindow?.webContents.send('gatt-adapter-state', state);
});
gattSidecarProxy.on('deviceDiscovered', (device: GattDiscoveredDevice) => {
  mainWindow?.webContents.send('gatt-device-discovered', device);
});
gattSidecarProxy.on(
  'linkRssi',
  ({ sessionId, rssi }: { sessionId: GattSessionProfile; rssi: number | null }) => {
    mainWindow?.webContents.send('gatt-link-rssi', { sessionId, rssi });
  },
);
gattSidecarProxy.on('connected', ({ sessionId }: { sessionId: GattSessionProfile }) => {
  mainWindow?.webContents.send('gatt-connected', { sessionId });
});
gattSidecarProxy.on('disconnected', ({ sessionId }: { sessionId: GattSessionProfile }) => {
  mainWindow?.webContents.send('gatt-disconnected', { sessionId });
});
gattSidecarProxy.on(
  'connect-aborted',
  ({ sessionId, message }: { sessionId: GattSessionProfile; message: string }) => {
    mainWindow?.webContents.send('gatt-connect-aborted', { sessionId, message });
  },
);
gattSidecarProxy.on(
  'fromRadio',
  ({ sessionId, bytes }: { sessionId: GattSessionProfile; bytes: Uint8Array }) => {
    mainWindow?.webContents.send('gatt-from-radio', { sessionId, bytes });
  },
);
gattSidecarProxy.on(
  'issue',
  (payload: { sessionId?: GattSessionProfile; code: string; message: string }) => {
    mainWindow?.webContents.send('gatt:issue', payload);
  },
);
// Event-driven BLE coexistence: a Reticulum scan lease or RNode bond recovery releasing the
// adapter wakes busy-retrying reconnects immediately (no blind poll wait).
const sendBleCoexistenceReleased = (reason: 'scan' | 'rnode-bond-recovery'): void => {
  mainWindow?.webContents.send('bleCoexistence:released', { reason });
};
bleCoexistenceCoordinator.onScanReleased(() => {
  sendBleCoexistenceReleased('scan');
});
gattSidecarProxy.on('rnodeBondRecoveryCleared', () => {
  sendBleCoexistenceReleased('rnode-bond-recovery');
});

// ─── GATT BLE: IPC command handlers ─────────────────────────────────
const BLE_PERIPHERAL_OWNERS = new Set<BlePeripheralOwner>([
  'gatt:meshtastic',
  'gatt:meshcore',
  'gatt:meshcom',
  'reticulum',
]);
const BLE_SCAN_OWNERS = new Set<BleScanOwner>(['gatt', 'reticulum']);

ipcMain.handle('bleCoexistence:register', (event, mac: unknown, owner: unknown) => {
  assertIpcSender(event, 'bleCoexistence:register');
  if (
    typeof mac !== 'string' ||
    typeof owner !== 'string' ||
    !BLE_PERIPHERAL_OWNERS.has(owner as BlePeripheralOwner)
  ) {
    throw new Error('bleCoexistence:register: invalid mac or owner');
  }
  bleCoexistenceCoordinator.register(mac, owner as BlePeripheralOwner);
  return bleCoexistenceCoordinator.getState();
});
ipcMain.handle('bleCoexistence:unregister', (event, mac: unknown, owner: unknown) => {
  assertIpcSender(event, 'bleCoexistence:unregister');
  if (
    typeof mac !== 'string' ||
    typeof owner !== 'string' ||
    !BLE_PERIPHERAL_OWNERS.has(owner as BlePeripheralOwner)
  ) {
    throw new Error('bleCoexistence:unregister: invalid mac or owner');
  }
  bleCoexistenceCoordinator.unregister(mac, owner as BlePeripheralOwner);
  return bleCoexistenceCoordinator.getState();
});
ipcMain.handle('bleCoexistence:assertCanConnect', (event, owner: unknown, mac: unknown) => {
  assertIpcSender(event, 'bleCoexistence:assertCanConnect');
  if (
    typeof mac !== 'string' ||
    typeof owner !== 'string' ||
    !BLE_PERIPHERAL_OWNERS.has(owner as BlePeripheralOwner)
  ) {
    throw new Error('bleCoexistence:assertCanConnect: invalid mac or owner');
  }
  bleCoexistenceCoordinator.assertCanConnect(owner as BlePeripheralOwner, mac);
  return bleCoexistenceCoordinator.getState();
});
ipcMain.handle('bleCoexistence:getState', (event) => {
  assertIpcSender(event, 'bleCoexistence:getState');
  return bleCoexistenceCoordinator.getState();
});
ipcMain.handle('bleCoexistence:acquireScan', async (event, owner: unknown) => {
  assertIpcSender(event, 'bleCoexistence:acquireScan');
  if (typeof owner !== 'string' || !BLE_SCAN_OWNERS.has(owner as BleScanOwner)) {
    throw new Error('bleCoexistence:acquireScan: owner must be gatt or reticulum');
  }
  try {
    await bleCoexistenceCoordinator.acquireScan(owner as BleScanOwner);
    return { ok: true as const, ...bleCoexistenceCoordinator.getState() };
  } catch (err) {
    if (err instanceof BleScanBusyError) {
      console.debug('[main] bleCoexistence:acquireScan busy:', sanitizeLogMessage(err.message));
      return {
        ok: false as const,
        code: 'scan_busy' as const,
        owner: err.scanOwner,
        ...bleCoexistenceCoordinator.getState(),
      };
    }
    console.error(
      'mcL0082 [main] bleCoexistence:acquireScan failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});
ipcMain.handle('bleCoexistence:releaseScan', (event, owner: unknown) => {
  assertIpcSender(event, 'bleCoexistence:releaseScan');
  if (typeof owner !== 'string' || !BLE_SCAN_OWNERS.has(owner as BleScanOwner)) {
    throw new Error('bleCoexistence:releaseScan: owner must be gatt or reticulum');
  }
  bleCoexistenceCoordinator.releaseScan(owner as BleScanOwner);
  return bleCoexistenceCoordinator.getState();
});
ipcMain.handle('bleCoexistence:suspendForReticulumBleConnect', async (event) => {
  assertIpcSender(event, 'bleCoexistence:suspendForReticulumBleConnect');
  await bleCoexistenceCoordinator.suspendForReticulumBleConnect();
  return bleCoexistenceCoordinator.getState();
});

ipcMain.handle('gatt:start-scan', async (event, sessionId: unknown, opts?: unknown) => {
  assertIpcSender(event, 'gatt:start-scan');
  if (!isGattSessionProfile(sessionId)) {
    throw new Error('gatt:start-scan: sessionId must be meshtastic, meshcore, or meshcom');
  }
  if (isQuitting) {
    console.debug('[main] gatt:start-scan: ignoring (app is quitting)');
    return { ok: true as const };
  }
  const rawTimeout =
    opts && typeof opts === 'object' ? (opts as { timeoutSecs?: unknown }).timeoutSecs : undefined;
  const scanOpts = typeof rawTimeout === 'number' ? { timeoutSecs: rawTimeout } : undefined;
  try {
    return await bleCoexistenceCoordinator.withScan('gatt', () =>
      gattSidecarProxy.startScan(sessionId, scanOpts),
    );
  } catch (err) {
    if (err instanceof BleScanBusyError) {
      return { ok: false as const, code: 'scan_busy' as const, owner: err.scanOwner };
    }
    throw err;
  }
});
ipcMain.handle('gatt:stop-scan', async (event, sessionId: unknown) => {
  assertIpcSender(event, 'gatt:stop-scan');
  if (!isGattSessionProfile(sessionId)) {
    throw new Error('gatt:stop-scan: sessionId must be meshtastic, meshcore, or meshcom');
  }
  try {
    await gattSidecarProxy.stopScan(sessionId);
  } catch (err) {
    console.error(
      `mcL0083 [main] gatt:stop-scan failed: session=${sessionId} message=${sanitizeLogMessage(err instanceof Error ? err.message : String(err))}`,
    );
    throw err;
  }
});
ipcMain.handle('gatt:connect', async (event, sessionId: unknown, peripheralId: unknown) => {
  assertIpcSender(event, 'gatt:connect');
  if (!isGattSessionProfile(sessionId)) {
    throw new Error('gatt:connect: sessionId must be meshtastic, meshcore, or meshcom');
  }
  if (typeof peripheralId !== 'string')
    throw new Error('gatt:connect: peripheralId must be a string');
  if (isQuitting) {
    console.debug(`[main] gatt:connect: ignoring session=${sessionId} (app is quitting)`);
    return { ok: false as const, error: 'App is quitting' };
  }
  try {
    if (gattSidecarProxy.isRnodeBondRecoveryExclusive()) {
      return {
        ok: false as const,
        error: 'RNode bond recovery holds the Bluetooth adapter',
        code: 'rnode_bond_recovery' as const,
      };
    }
    return await bleCoexistenceCoordinator.withScan('gatt', () =>
      gattSidecarProxy.connect(sessionId, peripheralId),
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.debug(
      `[main] gatt:connect failed: session=${sessionId} peripheral=${peripheralId} message=${sanitizeLogMessage(message)}`,
    );
    return {
      ok: false as const,
      error: sanitizeLogMessage(message),
      ...(err instanceof BleScanBusyError ? { code: 'scan_busy' } : {}),
      ...(err instanceof BlePeripheralConflictError ? { code: 'mac_conflict' } : {}),
    };
  }
});
ipcMain.handle('gatt:disconnect', async (event, sessionId: unknown) => {
  assertIpcSender(event, 'gatt:disconnect');
  if (!isGattSessionProfile(sessionId)) {
    throw new Error('gatt:disconnect: sessionId must be meshtastic, meshcore, or meshcom');
  }
  try {
    await gattSidecarProxy.disconnect(sessionId);
  } catch (err) {
    console.error(
      `mcL0084 [main] gatt:disconnect failed: session=${sessionId} message=${sanitizeLogMessage(err instanceof Error ? err.message : String(err))}`,
    );
    throw err;
  }
});
ipcMain.handle('gatt:release-ble-central', async (event) => {
  assertIpcSender(event, 'gatt:release-ble-central');
  if (isQuitting) {
    console.debug('[main] gatt:release-ble-central: ignoring (app is quitting)');
    return;
  }
  try {
    await gattSidecarProxy.releaseBleCentral();
  } catch (err) {
    console.error(
      `mcL0085 [main] gatt:release-ble-central failed: message=${sanitizeLogMessage(err instanceof Error ? err.message : String(err))}`,
    );
    throw err;
  }
});
ipcMain.handle('gatt:clear-bond-recovery-exclusive', (event) => {
  assertIpcSender(event, 'gatt:clear-bond-recovery-exclusive');
  if (isQuitting) {
    console.debug('[main] gatt:clear-bond-recovery-exclusive: ignoring (app is quitting)');
    return;
  }
  gattSidecarProxy.setRnodeBondRecoveryExclusive(false);
});
ipcMain.handle('gatt:is-connected', async (event, sessionId: unknown) => {
  assertIpcSender(event, 'gatt:is-connected');
  if (!isGattSessionProfile(sessionId)) {
    throw new Error('gatt:is-connected: sessionId must be meshtastic, meshcore, or meshcom');
  }
  return gattSidecarProxy.isConnected(sessionId);
});
ipcMain.handle('gatt:to-radio', async (event, sessionId: unknown, bytes: unknown) => {
  assertIpcSender(event, 'gatt:to-radio');
  if (!isGattSessionProfile(sessionId)) {
    throw new Error('gatt:to-radio: sessionId must be meshtastic, meshcore, or meshcom');
  }
  if (isQuitting) {
    console.debug(`[main] gatt:to-radio: ignoring session=${sessionId} (app is quitting)`);
    return;
  }
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes as Uint8Array);
  if (buf.length > GATT_TO_RADIO_MAX_BYTES) {
    throw new Error(
      `gatt:to-radio: payload exceeds ${GATT_TO_RADIO_MAX_BYTES} bytes (${buf.length})`,
    );
  }
  await writeGattToRadio(gattSidecarProxy, sessionId, buf);
});
async function registerGattPairingIpc(): Promise<void> {
  // Production ships `gatt-pairing-handlers.js` beside index.js (out of measured budget). No fallback:
  // if it fails to load, renderer invokes reject and in-app pairing is unavailable.
  try {
    const mod = (
      process.env.VITEST
        ? await import('./ipc/gatt-pairing-handlers')
        : await import(pathToFileURL(path.join(__dirname, 'gatt-pairing-handlers.js')).href)
    ) as { registerGattPairingIpcHandlers: (deps: GattPairingIpcDeps) => void };
    mod.registerGattPairingIpcHandlers({
      proxy: gattSidecarProxy,
      withGattScan: (operation) => bleCoexistenceCoordinator.withScan('gatt', operation),
      isQuitting: () => isQuitting,
      assertIpcSender,
    });
  } catch (err: unknown) {
    console.error(
      'mcL1673 [main] GATT pairing IPC registration failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
  }
}
const gattPairingIpcReady = registerGattPairingIpc();

// ─── MQTT: Forward manager events to renderer ───────────────────────

const MAX_SAVE_MESHCORE_MESSAGES_BATCH = 200;

function deliverMeshtasticMqttNodeUpdate(n: Record<string, unknown> & { node_id: number }): void {
  if (mainWindow) {
    mainWindow.webContents.send('mqtt:node-update', {
      ...n,
      protocol: 'meshtastic' as const,
    });
  } else {
    console.debug('[main] mqtt:node-update dropped (mainWindow not ready)');
  }
  const takUpdate = parseMeshtasticMqttTakNodeUpdate(n);
  if (takUpdate) takServerManager?.onNodeUpdate(takUpdate);
}

mqttManager.on('status', (s: string) => {
  syncPowerSaveBlocker();
  if (mainWindow) mainWindow.webContents.send('mqtt:status', { status: s, protocol: 'meshtastic' });
  else console.debug('[main] mqtt:status dropped (mainWindow not ready)', sanitizeLogMessage(s));
});
mqttManager.on('error', (msg: string) => {
  if (mainWindow) mainWindow.webContents.send('mqtt:error', { error: msg, protocol: 'meshtastic' });
  else console.debug('[main] mqtt:error dropped (mainWindow not ready)', sanitizeLogMessage(msg));
});
mqttManager.on('clientId', (id: string) => {
  if (mainWindow)
    mainWindow.webContents.send('mqtt:clientId', { clientId: id, protocol: 'meshtastic' });
  else console.debug('[main] mqtt:clientId dropped (mainWindow not ready)', sanitizeLogMessage(id));
});
mqttManager.on('nodeUpdate', (n: CachedNode) => {
  forwardMqttNodeUpdateCoalescedViaSibling(
    n as unknown as Record<string, unknown> & { node_id: number },
    deliverMeshtasticMqttNodeUpdate,
  );
});
mqttManager.on(
  'traceRouteReply',
  (p: { meshFrom: number; route: number[]; routeBack: number[] }) => {
    if (mainWindow)
      mainWindow.webContents.send('mqtt:trace-route-reply', {
        ...p,
        protocol: 'meshtastic' as const,
      });
    else console.debug('[main] mqtt:trace-route-reply dropped (mainWindow not ready)');
  },
);
mqttManager.on('message', (m) => {
  if (mainWindow) mainWindow.webContents.send('mqtt:message', m);
  else console.debug('[main] mqtt:message dropped (mainWindow not ready)');
});
mqttManager.on('brokerRaw', (payload: { topic: string; payload: Buffer; retained: boolean }) => {
  if (getMqttBrokerRawInterest() <= 0) return;
  if (mainWindow) {
    mainWindow.webContents.send('mqtt:brokerRaw', {
      topic: payload.topic,
      payload: new Uint8Array(payload.payload),
      retained: payload.retained,
    });
  } else {
    console.debug('[main] mqtt:brokerRaw dropped (mainWindow not ready)');
  }
});

/** Shared MeshCore / MeshCom MQTT → renderer event fan-out (keeps main bundle lean). */
function attachMqttAdapterUiEvents(
  adapter: MeshcoreMqttAdapter,
  protocol: 'meshcore' | 'meshcom',
): void {
  adapter.on('status', (s: string) => {
    syncPowerSaveBlocker();
    if (mainWindow) mainWindow.webContents.send('mqtt:status', { status: s, protocol });
    else
      console.debug(
        '[main] mqtt:status (%s) dropped (mainWindow not ready)',
        protocol,
        sanitizeLogMessage(s),
      );
  });
  adapter.on('error', (msg: string) => {
    if (mainWindow) mainWindow.webContents.send('mqtt:error', { error: msg, protocol });
    else
      console.debug(
        '[main] mqtt:error (%s) dropped (mainWindow not ready)',
        protocol,
        sanitizeLogMessage(msg),
      );
  });
  adapter.on('clientId', (id: string) => {
    if (mainWindow) mainWindow.webContents.send('mqtt:clientId', { clientId: id, protocol });
    else
      console.debug(
        '[main] mqtt:clientId (%s) dropped (mainWindow not ready)',
        protocol,
        sanitizeLogMessage(id),
      );
  });
  adapter.on('subscribeWarning', (msg: string) => {
    if (mainWindow) mainWindow.webContents.send('mqtt:warning', { warning: msg, protocol });
    else
      console.debug(
        '[main] mqtt:warning (%s) dropped (mainWindow not ready)',
        protocol,
        sanitizeLogMessage(msg),
      );
  });
}

attachMqttAdapterUiEvents(meshcomMqttAdapter, 'meshcom');

// Meshtastic feeds are publish-only brokers; their events carry the feed's connection id so the
// renderer never confuses them with the primary broker.
meshtasticFeedPool.on('status', ({ status, connectionId }: MeshtasticFeedStatusEvent) => {
  syncPowerSaveBlocker();
  if (mainWindow) {
    mainWindow.webContents.send('mqtt:status', {
      status,
      protocol: 'meshtastic',
      connectionId,
      role: 'feed',
    });
  } else {
    console.debug(
      '[main] mqtt:status (meshtastic feed %s/%s) dropped (mainWindow not ready)',
      sanitizeLogMessage(connectionId),
      sanitizeLogMessage(status),
    );
  }
});
meshtasticFeedPool.on('error', ({ error, connectionId }: MeshtasticFeedErrorEvent) => {
  if (mainWindow) {
    mainWindow.webContents.send('mqtt:error', {
      error,
      protocol: 'meshtastic',
      connectionId,
      role: 'feed',
    });
  } else {
    console.debug(
      '[main] mqtt:error (meshtastic feed %s) dropped (mainWindow not ready)',
      sanitizeLogMessage(connectionId),
    );
  }
});
meshtasticFeedPool.on('clientId', ({ clientId, connectionId }: MeshtasticFeedClientIdEvent) => {
  if (mainWindow) {
    mainWindow.webContents.send('mqtt:clientId', {
      clientId,
      protocol: 'meshtastic',
      connectionId,
      role: 'feed',
    });
  }
});

// MeshCore has N connections (chat + analyzer feeds); each event carries its connection id.
meshcoreMqttPool.on('status', ({ status, connectionId, role }: MeshcoreMqttStatusEvent) => {
  syncPowerSaveBlocker();
  if (mainWindow) {
    mainWindow.webContents.send('mqtt:status', {
      status,
      protocol: 'meshcore',
      connectionId,
      role,
    });
  } else {
    console.debug(
      '[main] mqtt:status (%s/%s) dropped (mainWindow not ready)',
      sanitizeLogMessage(connectionId),
      sanitizeLogMessage(status),
    );
  }
});

meshcoreMqttPool.on('error', ({ error, connectionId, role }: MeshcoreMqttErrorEvent) => {
  if (mainWindow) {
    mainWindow.webContents.send('mqtt:error', {
      error,
      protocol: 'meshcore',
      connectionId,
      role,
    });
  } else {
    console.debug(
      '[main] mqtt:error (%s) dropped (mainWindow not ready)',
      sanitizeLogMessage(connectionId),
    );
  }
});

meshcoreMqttPool.on('warning', ({ warning, connectionId, role }: MeshcoreMqttWarningEvent) => {
  if (mainWindow) {
    mainWindow.webContents.send('mqtt:warning', {
      warning,
      protocol: 'meshcore',
      connectionId,
      role,
    });
  } else {
    console.debug(
      '[main] mqtt:warning (%s) dropped (mainWindow not ready)',
      sanitizeLogMessage(connectionId),
    );
  }
});

meshcoreMqttPool.on('clientId', ({ clientId, connectionId, role }: MeshcoreMqttClientIdEvent) => {
  if (mainWindow) {
    mainWindow.webContents.send('mqtt:clientId', {
      clientId,
      protocol: 'meshcore',
      connectionId,
      role,
    });
  } else {
    console.debug(
      '[main] mqtt:clientId (%s) dropped (mainWindow not ready)',
      sanitizeLogMessage(connectionId),
    );
  }
});

meshcoreMqttPool.on('chatMessage', (m: unknown) => {
  if (mainWindow) mainWindow.webContents.send('mqtt:meshcore-chat', m);
  else console.debug('[main] mqtt:meshcore-chat dropped (mainWindow not ready)');
});

const forwardMeshcoreTokenRefresh = (event: MeshcoreMqttTokenRefreshEvent): void => {
  if (mainWindow) {
    mainWindow.webContents.send('mqtt:requestTokenRefresh', event);
  } else {
    console.warn('mcL0086 [main] token refresh: mainWindow not ready');
  }
};

meshcoreMqttPool.on('proactiveTokenRefresh', forwardMeshcoreTokenRefresh);
meshcoreMqttPool.on('tokenRefreshNeeded', forwardMeshcoreTokenRefresh);

meshcoreMqttPool.setDuplicateFeedWarningHandler((message) => {
  if (mainWindow)
    mainWindow.webContents.send('mqtt:warning', { warning: message, protocol: 'meshcore' });
});

// ─── IPC: MQTT connect/disconnect ───────────────────────────────────
ipcMain.handle('mqtt:connect', (event, settings) => {
  assertIpcSender(event, 'mqtt:connect');
  try {
    console.debug('[IPC] mqtt:connect');
    validateMqttSettings(settings);
    const s = settings as {
      mqttTransportProtocol?: string;
      connectionId?: string;
      role?: string;
    };
    const mode =
      s.mqttTransportProtocol === 'meshcore'
        ? 'meshcore'
        : s.mqttTransportProtocol === 'meshcom'
          ? 'meshcom'
          : 'meshtastic';
    // Dual-mode: only disconnect the target manager before reconnecting it.
    // The other manager stays connected independently.
    const mqttSettings = settings as MQTTSettings;
    if (mode === 'meshcore') {
      // Each broker keeps its own session: chat + publish-only analyzer feeds.
      const { connectionId, role } = resolveMeshcoreConnectTarget(s.connectionId, s.role);
      const clientId = resolveMqttBrokerClientId(mode, mqttSettings, connectionId);
      meshcoreMqttPool.connect(
        connectionId,
        { ...mqttSettings, clientId },
        { role, publishOnly: role === 'feed' },
      );
    } else if (mode === 'meshtastic' && s.connectionId !== undefined) {
      // Publish-only uplink feed. Omitting `connectionId` keeps the legacy primary connection.
      const { connectionId, role } = resolveMeshtasticConnectTarget(s.connectionId, s.role);
      if (role === 'feed') {
        if (/[+#]/.test(mqttSettings.topicPrefix ?? '')) {
          throw new Error('mqtt:connect: feed topicPrefix must not contain wildcards');
        }
        const clientId = resolveMqttBrokerClientId(mode, mqttSettings, connectionId);
        meshtasticFeedPool.connect(
          connectionId,
          { ...mqttSettings, clientId },
          {
            publishJsonMirror:
              (settings as { publishJsonMirror?: unknown }).publishJsonMirror === true,
          },
        );
      } else {
        mqttManager.disconnect();
        mqttManager.connect({
          ...mqttSettings,
          clientId: resolveMqttBrokerClientId(mode, mqttSettings),
        });
      }
    } else {
      const clientId = resolveMqttBrokerClientId(mode, mqttSettings);
      const settingsWithClientId: MQTTSettings = { ...mqttSettings, clientId };
      if (mode === 'meshcom') {
        meshcomMqttAdapter.disconnect();
        meshcomMqttAdapter.connect(settingsWithClientId);
      } else {
        mqttManager.disconnect();
        mqttManager.connect(settingsWithClientId);
      }
    }
  } catch (err) {
    console.error(
      'mcL0088 [IPC] mqtt:connect failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});
ipcMain.handle('mqtt:disconnect', (event, protocol?: MeshProtocol, connectionId?: string) => {
  assertIpcSender(event, 'mqtt:disconnect');
  try {
    const targetId = normalizeOptionalMeshcoreConnectionId(connectionId, 'mqtt:disconnect');
    console.debug(
      '[IPC] mqtt:disconnect',
      protocol ?? 'all',
      targetId ? sanitizeLogMessage(targetId) : '',
    );
    if (!protocol || protocol === 'meshtastic') {
      // A targeted Meshtastic disconnect closes one feed; `primary`/omitted closes the primary.
      const meshtasticTarget = normalizeOptionalMeshtasticConnectionId(
        connectionId,
        'mqtt:disconnect',
      );
      if (meshtasticTarget && meshtasticTarget !== 'primary') {
        meshtasticFeedPool.disconnect(meshtasticTarget);
      } else {
        mqttManager.disconnect();
        // An all-protocol disconnect also closes every uplink feed; a Meshtastic-only one leaves
        // them running (feeds are independent of the primary broker).
        if (!protocol) meshtasticFeedPool.disconnect();
      }
    }
    if (!protocol || protocol === 'meshcore') {
      if (targetId) meshcoreMqttPool.disconnect(targetId);
      else meshcoreMqttPool.disconnect();
    }
    if (!protocol || protocol === 'meshcom') meshcomMqttAdapter.disconnect();
  } catch (err) {
    console.error(
      'mcL0089 [IPC] mqtt:disconnect failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});
ipcMain.handle('mqtt:powerResume', (event) => {
  assertIpcSender(event, 'mqtt:powerResume');
  try {
    console.debug('[IPC] mqtt:powerResume');
    mqttManager.handlePowerResume();
    meshtasticFeedPool.handlePowerResume();
    meshcoreMqttPool.handlePowerResume();
    meshcomMqttAdapter.handlePowerResume();
  } catch (err) {
    console.error(
      'mcL0090 [IPC] mqtt:powerResume failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});
ipcMain.handle('mqtt:powerSuspend', (event) => {
  assertIpcSender(event, 'mqtt:powerSuspend');
  try {
    console.debug('[IPC] mqtt:powerSuspend');
    mqttManager.handlePowerSuspend();
    meshtasticFeedPool.handlePowerSuspend();
    meshcoreMqttPool.handlePowerSuspend();
    meshcomMqttAdapter.handlePowerSuspend();
  } catch (err) {
    console.error(
      'mcL0091 [IPC] mqtt:powerSuspend failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});
ipcMain.handle('mqtt:getClientId', (event, protocol?: MeshProtocol, connectionId?: string) => {
  assertIpcSender(event, 'mqtt:getClientId');
  try {
    const targetId = normalizeOptionalMeshcoreConnectionId(connectionId, 'mqtt:getClientId');
    console.debug('[IPC] mqtt:getClientId', protocol, targetId ? sanitizeLogMessage(targetId) : '');
    if (protocol === 'meshcore') return meshcoreMqttPool.getClientId(targetId ?? undefined);
    if (protocol === 'meshcom') return meshcomMqttAdapter.getClientId();
    if (protocol === 'meshtastic') return mqttManager.getClientId();
    // Fallback: return whichever is connected
    if (meshcoreMqttPool.isAnyConnected()) return meshcoreMqttPool.getClientId();
    if (meshcomMqttAdapter.getStatus() === 'connected') return meshcomMqttAdapter.getClientId();
    return mqttManager.getClientId();
  } catch (err) {
    console.error(
      'mcL0092 [IPC] mqtt:getClientId failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});
/** Per-session MQTT publish counters for the Connection panel (never throws; null when idle). */
ipcMain.handle('mqtt:getLinkStats', (event, protocol?: MeshProtocol, connectionId?: string) => {
  assertIpcSender(event, 'mqtt:getLinkStats');
  const targetId = normalizeOptionalMeshcoreConnectionId(connectionId, 'mqtt:getLinkStats');
  if (protocol === 'meshcore') {
    return meshcoreMqttPool.getLinkStats(targetId ?? undefined);
  }
  if (protocol === 'meshcom') return meshcomMqttAdapter.getLinkStats();
  if (protocol === 'meshtastic') return mqttManager.getLinkStats();
  return null;
});
/** Sum of publish counters across every MQTT session for one protocol (rate chart). */
ipcMain.handle('mqtt:getAggregatedLinkStats', (event, protocol?: MeshProtocol) => {
  assertIpcSender(event, 'mqtt:getAggregatedLinkStats');
  if (protocol === 'meshcore') return meshcoreMqttPool.getAggregatedLinkStats();
  if (protocol === 'meshcom') return meshcomMqttAdapter.getLinkStats();
  if (protocol === 'meshtastic') {
    return aggregateMqttLinkStats([
      mqttManager.getLinkStats(),
      meshtasticFeedPool.getAggregatedLinkStats(),
    ]);
  }
  return null;
});
const MQTT_MESHCORE_TOKEN_MAX_LENGTH = 8192;

function assertMeshcoreConnectionId(connectionId: unknown, channel: string): string {
  return resolveMeshcoreConnectionId(connectionId, channel);
}

ipcMain.handle('mqtt:refreshMeshcoreToken', (event, connectionId: unknown) => {
  assertIpcSender(event, 'mqtt:refreshMeshcoreToken');
  try {
    const id = assertMeshcoreConnectionId(connectionId, 'mqtt:refreshMeshcoreToken');
    console.debug('[IPC] mqtt:refreshMeshcoreToken', sanitizeLogMessage(id));
    return meshcoreMqttPool.getTokenInfo(id);
  } catch (err) {
    console.error(
      'mcL0093 [IPC] mqtt:refreshMeshcoreToken failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});
ipcMain.handle(
  'mqtt:updateMeshcoreToken',
  (
    event,
    {
      connectionId,
      serverHost,
      token,
      expiresAt,
      requestId,
    }: {
      connectionId?: string;
      serverHost?: string;
      token: string;
      expiresAt: number;
      requestId?: number;
    },
  ) => {
    assertIpcSender(event, 'mqtt:updateMeshcoreToken');
    try {
      const id = assertMeshcoreConnectionId(connectionId, 'mqtt:updateMeshcoreToken');
      if (serverHost !== undefined && (typeof serverHost !== 'string' || serverHost.length > 256)) {
        throw new Error(
          'mqtt:updateMeshcoreToken: serverHost must be a string of at most 256 characters',
        );
      }
      if (typeof token !== 'string' || token.length === 0) {
        throw new Error('mqtt:updateMeshcoreToken: token must be a non-empty string');
      }
      if (token.length > MQTT_MESHCORE_TOKEN_MAX_LENGTH) {
        throw new Error('mqtt:updateMeshcoreToken: token too long');
      }
      if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) {
        throw new Error('mqtt:updateMeshcoreToken: expiresAt must be a finite number');
      }
      console.debug('[IPC] mqtt:updateMeshcoreToken', sanitizeLogMessage(id), expiresAt);
      if (requestId !== undefined && (!Number.isSafeInteger(requestId) || requestId <= 0)) {
        throw new Error('mqtt:updateMeshcoreToken: invalid request id');
      }
      meshcoreMqttPool.updateToken(id, token, expiresAt, serverHost, requestId);
    } catch (err) {
      console.error(
        'mcL0094 [IPC] mqtt:updateMeshcoreToken failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  },
);
ipcMain.handle('mqtt:updateChannelKeys', (event, args) => {
  assertIpcSender(event, 'mqtt:updateChannelKeys');
  try {
    console.debug('[IPC] mqtt:updateChannelKeys');
    validateMqttUpdateChannelKeysArgs(args);
    const a = args as {
      entries: { name: string; pskBase64: string; index?: number }[];
      radioSessionId?: string;
    };
    mqttManager.updateChannelKeys(a.entries, {
      radioSessionId: a.radioSessionId,
    });
  } catch (err) {
    console.error(
      'mcL0095 [IPC] mqtt:updateChannelKeys failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});
ipcMain.handle('mqtt:updateTopicPrefix', (event, args) => {
  assertIpcSender(event, 'mqtt:updateTopicPrefix');
  try {
    console.debug('[IPC] mqtt:updateTopicPrefix');
    validateMqttUpdateTopicPrefixArgs(args);
    const a = args as { topicPrefix: string };
    mqttManager.updateTopicPrefix(a.topicPrefix);
  } catch (err) {
    console.error(
      'mcL0096 [IPC] mqtt:updateTopicPrefix failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});
/**
 * Meshtastic uplink fan-out shared by the publish handlers: primary first (its packet id wins),
 * then every connected publish-only feed with that id. A failing primary never blocks feeds, and
 * with no feed connected this is exactly the legacy primary-only path (including its errors).
 */
function publishWithMeshtasticFeeds(
  channelName: string,
  pskBase64: string | undefined,
  feedsOnly: boolean,
  publishPrimary: () => number,
  publishFeeds: (route: { psk: Buffer; packetId?: number }) => {
    published: number;
    packetId: number;
  },
): number {
  if (!meshtasticFeedPool.isAnyConnected()) {
    if (feedsOnly) throw new Error('MQTT not connected');
    return publishPrimary();
  }
  let packetId: number | undefined;
  let primaryError: unknown;
  if (!feedsOnly && mqttManager.getStatus() === 'connected') {
    try {
      packetId = publishPrimary();
    } catch (err) {
      // catch-no-log-ok kept in primaryError and rethrown below when no feed published
      primaryError = err;
    }
  }
  const feeds = publishFeeds({
    psk: mqttManager.resolveUplinkPsk(channelName, pskBase64),
    packetId,
  });
  if (packetId !== undefined) return packetId;
  if (feeds.published > 0) return feeds.packetId;
  throw primaryError instanceof Error ? primaryError : new Error('MQTT not connected');
}

ipcMain.handle('mqtt:publish', (event, args) => {
  assertIpcSender(event, 'mqtt:publish');
  try {
    console.debug('[IPC] mqtt:publish');
    validateMqttPublishArgs(args);
    const a = args as {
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
    };
    const channelName = a.channelName ?? 'LongFast';
    const publishPrimary = (): number =>
      mqttManager.publish({
        text: a.text,
        from: a.from,
        channel: a.channel,
        destination: a.destination,
        channelName: a.channelName,
        pskBase64: a.pskBase64,
        emoji: a.emoji,
        replyId: a.replyId,
        publishJsonMirror: a.publishJsonMirror,
      });
    // Relayed RF packets (other nodes' text) stay on the primary broker, never uplink feeds.
    if (a.primaryOnly === true) return publishPrimary();
    return publishWithMeshtasticFeeds(channelName, a.pskBase64, false, publishPrimary, (route) =>
      meshtasticFeedPool.publishText({
        ...route,
        text: a.text,
        from: a.from,
        destination: a.destination,
        channelName,
        emoji: a.emoji,
        replyId: a.replyId,
        publishJsonMirror: a.publishJsonMirror,
      }),
    );
  } catch (err) {
    console.error(
      'mcL0097 [IPC] mqtt:publish failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

ipcMain.handle('mqtt:publishProxy', (event, args) => {
  assertIpcSender(event, 'mqtt:publishProxy');
  try {
    console.debug('[IPC] mqtt:publishProxy');
    validateMqttPublishProxyArgs(args);
    const a = args as {
      topic: string;
      data?: Uint8Array;
      text?: string;
      retained?: boolean;
    };
    mqttManager.publishProxyRaw({
      topic: a.topic,
      data: a.data,
      text: a.text,
      retained: a.retained,
    });
  } catch (err) {
    console.error(
      'mcL0098 [IPC] mqtt:publishProxy failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

ipcMain.handle('mqtt:setBrokerRawInterest', (event, delta: unknown) => {
  assertIpcSender(event, 'mqtt:setBrokerRawInterest');
  if (delta !== 1 && delta !== -1) {
    throw new Error('mqtt:setBrokerRawInterest: delta must be 1 or -1');
  }
  return adjustMqttBrokerRawInterest(delta);
});

ipcMain.handle('mqtt:publishMeshcore', (event, args) => {
  assertIpcSender(event, 'mqtt:publishMeshcore');
  try {
    console.debug('[IPC] mqtt:publishMeshcore');
    validateMqttPublishMeshcoreArgs(args);
    const a = args as {
      text: string;
      channelIdx: number;
      senderName?: string;
      senderNodeId?: number;
      timestamp?: number;
    };
    meshcoreMqttPool.publishChat({
      v: 1,
      text: a.text,
      channelIdx: a.channelIdx,
      senderName: a.senderName,
      senderNodeId: a.senderNodeId,
      timestamp: a.timestamp,
    });
  } catch (err) {
    console.error(
      'mcL0099 [IPC] mqtt:publishMeshcore failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

ipcMain.handle('mqtt:publishMeshcorePacketLog', (event, args) => {
  assertIpcSender(event, 'mqtt:publishMeshcorePacketLog');
  try {
    validateMqttPublishMeshcorePacketLogArgs(args);
    const a = args as {
      origin: string;
      publicKey?: string;
      snr: number;
      rssi: number;
      rawHex: string;
    };
    meshcoreMqttPool.publishPacketLog({
      origin: a.origin,
      publicKey: a.publicKey,
      snr: a.snr,
      rssi: a.rssi,
      rawHex: a.rawHex,
    });
  } catch (err) {
    console.error(
      'mcL0100 [IPC] mqtt:publishMeshcorePacketLog failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

/** MeshCore observer: start, update, renew, or stop with `null`. The pool validates the config. */
ipcMain.handle('mqtt:setMeshcoreObserver', (event, config: unknown) => {
  assertIpcSender(event, 'mqtt:setMeshcoreObserver');
  // The page sees its connections close during shutdown and would ask for them again.
  if (isQuitting) return;
  meshcoreMqttPool.setObserver(config);
});
ipcMain.handle('mqtt:getMeshcoreObserverState', (event) => {
  assertIpcSender(event, 'mqtt:getMeshcoreObserverState');
  return meshcoreMqttPool.getObserverState();
});

ipcMain.handle('mqtt:getCachedNodes', (event) => {
  assertIpcSender(event, 'mqtt:getCachedNodes');
  try {
    return mqttManager.getCachedNodes();
  } catch (err) {
    console.error(
      'mcL0101 [IPC] mqtt:getCachedNodes failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});
ipcMain.handle('mqtt:getChannelNameToIndex', (event) => {
  assertIpcSender(event, 'mqtt:getChannelNameToIndex');
  try {
    return mqttManager.getChannelNameToIndex();
  } catch (err) {
    console.error(
      'mcL0102 [IPC] mqtt:getChannelNameToIndex failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});
ipcMain.handle('mqtt:publishNodeInfo', (event, args) => {
  assertIpcSender(event, 'mqtt:publishNodeInfo');
  try {
    const a = args as {
      from: number;
      longName: string;
      shortName: string;
      channelName?: string;
      hwModel?: number;
      pskBase64?: string;
      publishJsonMirror: boolean;
      feedsOnly?: boolean;
    };
    if (
      typeof a.from !== 'number' ||
      typeof a.longName !== 'string' ||
      typeof a.shortName !== 'string' ||
      typeof a.publishJsonMirror !== 'boolean'
    ) {
      throw new Error(
        'mqtt:publishNodeInfo requires from (number), longName (string), shortName (string), publishJsonMirror (boolean)',
      );
    }
    validateOptionalPskBase64(a.pskBase64, 'mqtt:publishNodeInfo');
    const channelName = a.channelName ?? 'LongFast';
    return publishWithMeshtasticFeeds(
      channelName,
      a.pskBase64,
      a.feedsOnly === true,
      () =>
        mqttManager.publishNodeInfo(
          a.from,
          a.longName,
          a.shortName,
          channelName,
          a.hwModel,
          a.publishJsonMirror,
          a.pskBase64,
        ),
      (route) =>
        meshtasticFeedPool.publishNodeInfo({
          ...route,
          from: a.from,
          longName: a.longName,
          shortName: a.shortName,
          hwModel: a.hwModel,
          channelName,
          publishJsonMirror: a.publishJsonMirror,
        }),
    );
  } catch (err) {
    // Presence broadcast is fire-and-forget; silently ignore if MQTT just disconnected
    if (err instanceof Error && err.message === 'MQTT not connected') {
      return null;
    }
    console.error(
      'mcL0103 [IPC] mqtt:publishNodeInfo failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});
ipcMain.handle('mqtt:publishPosition', (event, args) => {
  assertIpcSender(event, 'mqtt:publishPosition');
  try {
    const a = args as {
      from: number;
      channel: number;
      channelName: string;
      latitudeI: number;
      longitudeI: number;
      altitude?: number;
      pskBase64?: string;
      publishJsonMirror: boolean;
      feedsOnly?: boolean;
    };
    if (
      typeof a.from !== 'number' ||
      typeof a.channel !== 'number' ||
      typeof a.channelName !== 'string' ||
      typeof a.latitudeI !== 'number' ||
      typeof a.longitudeI !== 'number' ||
      typeof a.publishJsonMirror !== 'boolean'
    ) {
      throw new Error(
        'mqtt:publishPosition requires from, channel, channelName, latitudeI, longitudeI, publishJsonMirror',
      );
    }
    validateOptionalPskBase64(a.pskBase64, 'mqtt:publishPosition');
    return publishWithMeshtasticFeeds(
      a.channelName,
      a.pskBase64,
      a.feedsOnly === true,
      () =>
        mqttManager.publishPosition(
          a.from,
          a.channel,
          a.channelName,
          a.latitudeI,
          a.longitudeI,
          a.altitude,
          a.publishJsonMirror,
          a.pskBase64,
        ),
      (route) =>
        meshtasticFeedPool.publishPosition({
          ...route,
          from: a.from,
          latitudeI: a.latitudeI,
          longitudeI: a.longitudeI,
          altitude: a.altitude,
          channelName: a.channelName,
          publishJsonMirror: a.publishJsonMirror,
        }),
    );
  } catch (err) {
    // Feed presence is fire-and-forget; a feed that just disconnected is not an error.
    if (err instanceof Error && err.message === 'MQTT not connected') return null;
    console.error(
      'mcL0104 [IPC] mqtt:publishPosition failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

ipcMain.handle('mqtt:publishWaypoint', (event, args) => {
  assertIpcSender(event, 'mqtt:publishWaypoint');
  try {
    console.debug('[IPC] mqtt:publishWaypoint');
    // Production: sibling mqtt-publish-waypoint-validation.js (out of measured index.js).
    loadValidateMqttPublishWaypointArgs()(args);
    const a = args as {
      from: number;
      to: number;
      channel: number;
      channelName: string;
      pskBase64?: string;
      publishJsonMirror: boolean;
      waypoint: MeshtasticWaypointInput;
      primaryOnly?: boolean;
    };
    validateOptionalPskBase64(a.pskBase64, 'mqtt:publishWaypoint');
    const publishPrimary = (): number =>
      mqttManager.publishWaypoint(
        a.from,
        a.to,
        a.channel,
        a.channelName,
        a.waypoint,
        a.publishJsonMirror,
        a.pskBase64,
      );
    // Relayed RF waypoints from other nodes stay on the primary broker, never uplink feeds.
    if (a.primaryOnly === true) return publishPrimary();
    return publishWithMeshtasticFeeds(a.channelName, a.pskBase64, false, publishPrimary, (route) =>
      meshtasticFeedPool.publishWaypoint({
        ...route,
        from: a.from,
        to: a.to,
        waypoint: a.waypoint,
        channelName: a.channelName,
        publishJsonMirror: a.publishJsonMirror,
      }),
    );
  } catch (err) {
    console.error(
      'mcL0105 [IPC] mqtt:publishWaypoint failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

registerGeoIpcHandlers();
const popOutWindowDeps = {
  getMainWindow: () => mainWindow,
  preloadPath: path.join(__dirname, '../preload/index.js'),
  iconPath: getAppIconPath(),
  allowDevServer: !app.isPackaged,
  openExternal: openExternalHttpOrHttpsIfExternal,
};
registerLiveMapWindows({
  ...popOutWindowDeps,
  statePath: path.join(app.getPath('userData'), 'live-map-window-state.json'),
});
void registerSatellitePanelWindows({
  ...popOutWindowDeps,
  statePath: path.join(app.getPath('userData'), 'satellite-panel-window-state.json'),
  validateIpcSender,
});
registerGpsIpcHandlers();
registerNotificationSoundHandlers();
const disposeAi = registerAiHandlers({
  getSetting: (key) =>
    getDatabase()
      .prepareOnce('SELECT value FROM app_settings WHERE key = ?')
      .get<{ value: string }>(key)?.value,
  setSetting: (key, value) => {
    getDatabase()
      .prepareOnce('INSERT OR REPLACE INTO app_settings(key, value) VALUES (?, ?)')
      .run(key, value);
  },
  getWebContents: () => mainWindow?.webContents,
});
app.on('before-quit', () => {
  customMapSources?.dispose();
});
app.on('before-quit', disposeAi);
const disposeTranslation = registerTranslationHandlers({
  getSetting: (key) =>
    getDatabase()
      .prepareOnce('SELECT value FROM app_settings WHERE key = ?')
      .get<{ value: string }>(key)?.value,
  setSetting: (key, value) => {
    getDatabase()
      .prepareOnce('INSERT OR REPLACE INTO app_settings(key, value) VALUES (?, ?)')
      .run(key, value);
  },
  onProgress: (progress) => {
    if (mainWindow && !mainWindow.isDestroyed())
      mainWindow.webContents.send('translation:packProgress', progress);
  },
});
app.on('before-quit', disposeTranslation);
registerFlasherHandlers();
registerServiceAnnouncementIpcHandlers({ ipcMain });

// ─── IPC: Force quit (disconnect all, then quit) ────────────────────
// ─── IPC: Native OS notification ───────────────────────────────────
ipcMain.handle('notify:message', (event, title: unknown, body: unknown) => {
  assertIpcSender(event, 'notify:message');
  if (typeof title !== 'string' || title.length > 128) return;
  if (typeof body !== 'string' || body.length > 512) return;
  try {
    if (Notification.isSupported()) {
      new Notification({ title, body }).show();
    }
  } catch (e) {
    console.warn(
      'mcL0106 [IPC] notify:message failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }
});

// ─── IPC: Main-owned secure secret storage ─────────────────────────
/** Export / import dialogs — max 5 / 60s. */
const exportIpcRateLimit = createIpcRateLimiter({
  max: 5,
  windowMs: MS_PER_MINUTE,
  label: 'export',
});
/** Typed secure-secret operations — max 120 / 60s for startup hydration and migrations. */
const secureSecretIpcRateLimit = createIpcRateLimiter({
  max: 120,
  windowMs: MS_PER_MINUTE,
  label: 'secureSecrets',
});
const secureSecretStore = new SecureSecretStore(getDatabase);

ipcMain.handle('secureSecrets:status', (event) => {
  assertIpcSender(event, 'secureSecrets:status');
  secureSecretIpcRateLimit.checkOrThrow();
  return secureSecretStore.status();
});

ipcMain.handle('secureSecrets:list', (event) => {
  assertIpcSender(event, 'secureSecrets:list');
  secureSecretIpcRateLimit.checkOrThrow();
  return secureSecretStore.list();
});

ipcMain.handle('secureSecrets:getAll', (event) => {
  assertIpcSender(event, 'secureSecrets:getAll');
  secureSecretIpcRateLimit.checkOrThrow();
  return secureSecretStore.getAll();
});

ipcMain.handle('secureSecrets:get', (event, key: unknown) => {
  assertIpcSender(event, 'secureSecrets:get');
  secureSecretIpcRateLimit.checkOrThrow();
  return secureSecretStore.get(key);
});

ipcMain.handle(
  'secureSecrets:set',
  (event, key: unknown, value: unknown, requirePersistent?: unknown) => {
    assertIpcSender(event, 'secureSecrets:set');
    secureSecretIpcRateLimit.checkOrThrow();
    return secureSecretStore.set(key, value, requirePersistent);
  },
);

ipcMain.handle('secureSecrets:remove', (event, key: unknown) => {
  assertIpcSender(event, 'secureSecrets:remove');
  secureSecretIpcRateLimit.checkOrThrow();
  secureSecretStore.remove(key);
});

ipcMain.handle('secureSecrets:migrateLegacyIdentityCiphertext', (event, ciphertext: unknown) => {
  assertIpcSender(event, 'secureSecrets:migrateLegacyIdentityCiphertext');
  secureSecretIpcRateLimit.checkOrThrow();
  return secureSecretStore.migrateLegacyIdentityCiphertext(ciphertext);
});

ipcMain.handle(
  'secureSecrets:migrateLegacyBackupCiphertext',
  (event, protocol: unknown, id: unknown, format: unknown, ciphertext: unknown) => {
    assertIpcSender(event, 'secureSecrets:migrateLegacyBackupCiphertext');
    secureSecretIpcRateLimit.checkOrThrow();
    return secureSecretStore.migrateLegacyBackupCiphertext(protocol, id, format, ciphertext);
  },
);

// ─── IPC: Login item (launch at startup) ───────────────────────────
ipcMain.handle('app:getProcessUptimeSec', (event) => {
  assertIpcSender(event, 'app:getProcessUptimeSec');
  return Math.floor(process.uptime());
});

ipcMain.handle('app:getRendererLiveness', (event) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  const mem = process.memoryUsage();
  const hb = rendererHeartbeatWatchdog.getLivenessSnapshot();
  let rendererMemory: number | undefined;
  let rendererCpu: number | undefined;
  try {
    const metrics = app.getAppMetrics();
    const pid = event.sender.getOSProcessId();
    rendererMemory = rendererProcessMemoryBytes(metrics, pid);
    rendererCpu = rendererProcessCpuPercent(metrics, pid);
  } catch (error) {
    console.warn(
      'mcL0107 [IPC] Renderer process memory unavailable:',
      sanitizeLogMessage(error instanceof Error ? error.message : String(error)),
    );
  }
  return {
    ...(rendererMemory === undefined ? {} : { rendererProcessMemoryBytes: rendererMemory }),
    ...(rendererCpu === undefined ? {} : { rendererCpuPercent: rendererCpu }),
    mainUptimeSec: Math.floor(process.uptime()),
    lastRendererHeartbeatAgeMs: hb.lastRendererHeartbeatAgeMs,
    rendererUnresponsiveSeen: hb.rendererUnresponsiveSeen,
    rss: mem.rss,
    heapUsed: mem.heapUsed,
  };
});

ipcMain.handle('app:getLoginItem', (event) => {
  assertIpcSender(event, 'app:getLoginItem');
  try {
    const settings = app.getLoginItemSettings();
    return { openAtLogin: settings.openAtLogin };
  } catch (e) {
    console.error(
      'mcL0108 [IPC] app:getLoginItem failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    throw e;
  }
});

ipcMain.handle('app:setLoginItem', (event, openAtLogin: unknown) => {
  assertIpcSender(event, 'app:setLoginItem');
  if (typeof openAtLogin !== 'boolean')
    throw new Error('app:setLoginItem: openAtLogin must be a boolean');
  try {
    app.setLoginItemSettings({ openAtLogin });
  } catch (e) {
    console.error(
      'mcL0109 [IPC] app:setLoginItem failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    throw e;
  }
});

// ─── IPC: Persistent app settings (SQLite-backed key/value) ────────
// Allow-list keys to prevent arbitrary writes from a compromised renderer.
const APP_SETTINGS_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  ...DURABLE_RENDERER_STORAGE_MIGRATIONS.map(([, databaseKey]) => databaseKey),
  ...(['meshtastic', 'meshcore', 'meshcom', 'reticulum', 'rrc'] as const).flatMap((p) => [
    `${p}MessageRetentionEnabled`,
    `${p}MessageRetentionCount`,
  ]),
  'locale',
  'mapBasemapId',
  'meshtasticMqttClientId',
  'meshcoreMqttClientId',
  'meshcomMqttClientId',
  'meshtasticConfigureTargetNodeNum',
  'meshtasticLastRfSelfNodeId',
  'meshtasticOwnNodeNumsByPublicKey',
  'meshcoreLastSelfNodeId',
  'storeForwardAutoFetchHistory',
  'storeForwardHistoryProfile',
  'reduceMotion',
  'use24HourTime',
  'displayUnits',
  'notificationSounds',
  'alwaysShowMessageActions',
  'reticulumAutostart',
  'reticulumAutoResendOnAnnounce',
  'autoUpdateDownloadEnabled',
  'closeToTray',
  'preventSleepWhileConnected',
  'reticulumLastSelfLxmfHash',
  'reticulumRmapAnnounceIntervalMin',
  'reticulumRmapReachableOn',
  'reticulumRmapHeightMeters',
  'reticulumRmapDiscoveryLxmfAddress',
  'reticulumRmapDiscoveryStampValue',
  'reticulumRmapDiscoveryEncrypt',
  'reticulumRmapPublishIfac',
  /** Legacy blob; prefer meshtasticRemoteAdminKey:<nodeNum> per-node keys. */
  'meshtasticRemoteAdminKeyByNode',
  'scheduledBroadcastsEnabled',
  'meshcomCallsignWatchlist',
  'chatKeywordAlerts',
  HOBBYIST_SETTING_KEYS.localApiEnabled,
  HOBBYIST_SETTING_KEYS.localApiAuthEnabled,
  HOBBYIST_SETTING_KEYS.localApiPort,
  // Keep the string literal so index.contract.test allowlist scanning sees it.
  'verboseLogging',
]);
const APP_SETTINGS_MAX_VALUE_LENGTH = 256;
/** JSON array of up to 50 base callsigns (see MESHCOM_CALLSIGN_WATCHLIST_MAX). */
const MESHCOM_CALLSIGN_WATCHLIST_MAX_VALUE_LENGTH = 2048;
/** JSON array of up to 50 keyword/regex rules (200-char patterns). */
const CHAT_KEYWORD_ALERTS_MAX_VALUE_LENGTH = 32768;

function isAppSettingsKeyAllowed(key: string): boolean {
  return (
    APP_SETTINGS_ALLOWED_KEYS.has(key) ||
    isRendererStorageDeletionSetting(key) ||
    key.startsWith(MESHTASTIC_REMOTE_ADMIN_KEY_SETTING_PREFIX) ||
    key.startsWith(MESHCORE_ROOM_SYNC_SETTING_PREFIX) ||
    key.startsWith(MESHCORE_ROOM_LAST_POST_SETTING_PREFIX) ||
    key.startsWith(MESHCORE_ROOM_CREDENTIAL_SETTING_PREFIX) ||
    key.startsWith(MESHCORE_REPEATER_CREDENTIAL_SETTING_PREFIX)
  );
}

function isLegacyPlaintextCredentialKey(key: string): boolean {
  return (
    key.startsWith(MESHCORE_ROOM_CREDENTIAL_SETTING_PREFIX) ||
    key.startsWith(MESHCORE_REPEATER_CREDENTIAL_SETTING_PREFIX)
  );
}

function appSettingsMaxValueLengthForKey(key: string): number {
  if (isRendererStorageDeletionSetting(key)) return RENDERER_STORAGE_DELETION_STATE_MAX_LENGTH;
  if (DURABLE_RENDERER_STORAGE_MIGRATIONS.some(([, databaseKey]) => databaseKey === key)) {
    return DURABLE_RENDERER_SETTING_MAX_LENGTH;
  }
  if (key === 'notificationSounds') return 4096;
  if (key === 'meshtasticOwnNodeNumsByPublicKey') return 4096;
  if (key === 'meshcomCallsignWatchlist') return MESHCOM_CALLSIGN_WATCHLIST_MAX_VALUE_LENGTH;
  if (key === 'chatKeywordAlerts') return CHAT_KEYWORD_ALERTS_MAX_VALUE_LENGTH;
  if (
    key.startsWith(MESHCORE_ROOM_CREDENTIAL_SETTING_PREFIX) ||
    key.startsWith(MESHCORE_REPEATER_CREDENTIAL_SETTING_PREFIX)
  ) {
    return 512;
  }
  return APP_SETTINGS_MAX_VALUE_LENGTH;
}

ipcMain.handle('app:rendererHeartbeat', (event, payload?: { ts?: number; hidden?: boolean }) => {
  if (!validateIpcSender(event)) return;
  if (event.sender !== mainWindow?.webContents) return;
  rendererHeartbeatWatchdog.recordHeartbeat(payload?.ts, payload?.hidden === true);
});

ipcMain.handle('appSettings:get', (event) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  try {
    const rows = getDatabase().prepareOnce('SELECT key, value FROM app_settings').all<{
      key: string;
      value: string;
    }>();
    const out: Record<string, string> = {};
    for (const row of rows) {
      if (
        row.key !== 'aiProviderConfig' &&
        typeof row.key === 'string' &&
        typeof row.value === 'string'
      ) {
        out[row.key] = row.value;
      }
    }
    return out;
  } catch (err) {
    console.error(
      'mcL0110 [IPC] appSettings:get failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

ipcMain.handle('appSettings:set', (event, key: unknown, value: unknown) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  if (typeof key !== 'string' || !isAppSettingsKeyAllowed(key)) {
    throw new Error('appSettings:set: key not allowed');
  }
  if (isLegacyPlaintextCredentialKey(key)) {
    throw new Error('appSettings:set: plaintext credentials are not allowed');
  }
  const maxValueLength = appSettingsMaxValueLengthForKey(key);
  if (typeof value !== 'string' || value.length > maxValueLength) {
    throw new Error(`appSettings:set: value must be a string under ${maxValueLength} chars`);
  }
  try {
    const db = getDatabase();
    const result = isRendererStorageDeletionSetting(key)
      ? writeRendererStorageDeletionState(db, key, value)
      : db
          .prepareOnce('INSERT OR REPLACE INTO app_settings(key, value) VALUES (?, ?)')
          .run(key, value);
    console.debug(`[IPC] appSettings:set: ${sanitizeLogMessage(key)} (${result.changes} rows)`);
    if (key === PREVENT_SLEEP_SETTING_KEY) syncPowerSaveBlocker();
    if (key === VERBOSE_LOGGING_SETTING_KEY) setVerboseLoggingEnabled(value === '1');
    return { changes: Number(result.changes) };
  } catch (err) {
    console.error(
      'mcL0111 [IPC] appSettings:set failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

ipcMain.handle('appSettings:remove', (event, key: unknown) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  if (
    typeof key !== 'string' ||
    !isAppSettingsKeyAllowed(key) ||
    isRendererStorageDeletionSetting(key)
  ) {
    throw new Error('appSettings:remove: key not allowed');
  }
  const result = getDatabase().prepareOnce('DELETE FROM app_settings WHERE key = ?').run(key);
  if (key === PREVENT_SLEEP_SETTING_KEY) syncPowerSaveBlocker();
  if (key === VERBOSE_LOGGING_SETTING_KEY) setVerboseLoggingEnabled(false);
  return { changes: Number(result.changes) };
});

/** Notification click → bring the sender's window forward (restores from minimize / tray). */
ipcMain.handle('app:focusWindow', (event) => {
  assertIpcSender(event, 'app:focusWindow');
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window || window.isDestroyed()) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
});

const windowsRequestingAttention = new WeakSet<BrowserWindow>();

/**
 * Unseen MAYDAY/URGENT: flash the taskbar entry / bounce the dock without stealing focus.
 * Electron maps `flashFrame` per OS, so there is no platform branch; cleared on next focus.
 */
ipcMain.handle('app:requestAttention', (event) => {
  assertIpcSender(event, 'app:requestAttention');
  const window = BrowserWindow.fromWebContents(event.sender);
  if (!window || window.isDestroyed() || window.isFocused()) return;
  window.flashFrame(true);
  if (windowsRequestingAttention.has(window)) return;
  windowsRequestingAttention.add(window);
  window.once('focus', () => {
    windowsRequestingAttention.delete(window);
    if (!window.isDestroyed()) window.flashFrame(false);
  });
});

ipcMain.handle('app:showEmojiPanel', (event) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  if (process.platform === 'darwin' || process.platform === 'win32') {
    try {
      app.showEmojiPanel();
    } catch (e) {
      console.error(
        'mcL0112 [IPC] app:showEmojiPanel failed:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      throw e;
    }
  }
});

const CLIPBOARD_WRITE_TEXT_MAX_CHARS = 256 * 1024;

ipcMain.handle('clipboard:readText', async (event) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  try {
    return await clipboard.readText();
  } catch (e: unknown) {
    console.debug(
      '[main] clipboard readText failed ' +
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return '';
  }
});

ipcMain.handle('clipboard:writeText', async (event, text: unknown) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  if (typeof text !== 'string') {
    throw new Error('clipboard:writeText: text must be a string');
  }
  if (text.length > CLIPBOARD_WRITE_TEXT_MAX_CHARS) {
    throw new Error('clipboard:writeText: text too long');
  }
  try {
    await clipboard.writeText(text);
  } catch (e) {
    console.warn(
      'mcL0113 [IPC] clipboard:writeText failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    throw e;
  }
});

ipcMain.handle('media:ensureMicrophoneAccess', async (event) => {
  assertIpcSender(event, 'media:ensureMicrophoneAccess');
  try {
    return await ensureMicrophoneAccess({
      platform: process.platform,
      getMediaAccessStatus: (mediaType) => systemPreferences.getMediaAccessStatus(mediaType),
      askForMediaAccess: (mediaType) => systemPreferences.askForMediaAccess(mediaType),
      openExternal: (url) => {
        const validateUrl = isAllowedMicrophonePrivacySettingsUrl;
        if (!validateUrl(url)) {
          return Promise.reject(new Error('Blocked unexpected microphone privacy settings URL'));
        }
        return shell.openExternal(url);
      },
    });
  } catch (e) {
    console.warn(
      'mcL0114 [IPC] media:ensureMicrophoneAccess failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return { granted: false, status: 'denied' };
  }
});

ipcMain.handle('media:ensureCameraAccess', async (event) => {
  assertIpcSender(event, 'media:ensureCameraAccess');
  try {
    return await ensureCameraAccess({
      platform: process.platform,
      getMediaAccessStatus: (mediaType) => systemPreferences.getMediaAccessStatus(mediaType),
      askForMediaAccess: (mediaType) => systemPreferences.askForMediaAccess(mediaType),
      openExternal: (url) => {
        const validateUrl = isAllowedCameraPrivacySettingsUrl;
        if (!validateUrl(url)) {
          return Promise.reject(new Error('Blocked unexpected camera privacy settings URL'));
        }
        return shell.openExternal(url);
      },
    });
  } catch (e) {
    console.warn(
      'mcL0115 [IPC] media:ensureCameraAccess failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return { granted: false, status: 'denied' };
  }
});

ipcMain.handle('app:quit', async (event) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  await quitMainProcess({ relaunch: false });
});

ipcMain.handle('app:relaunch', async (event) => {
  assertIpcSender(event, 'app:relaunch');
  await quitMainProcess({ relaunch: true });
});

// ─── IPC: Database operations ──────────────────────────────────────
registerMtMcIdentityDbIpcHandlers({
  ipcMain,
  assertIpcSender: (event, channel) => {
    assertIpcSender(event as Parameters<typeof assertIpcSender>[0], channel);
  },
  getDbForIpc,
  finishDbIpcHandler,
});

ipcMain.handle('db:saveMessage', (event, message) => {
  if (!validateIpcSender(event)) throw new Error('db:saveMessage: unauthorized sender');
  try {
    validateSaveMessage(message);
    const db = getDbForIpc('db:saveMessage');
    if (!db) return { changes: 0 };
    return persistMeshtasticMessage(db, buildPersistableMeshtasticMessage(message));
  } catch (err) {
    finishDbIpcHandler('db:saveMessage', err);
  }
});

// `db:getMessages` lives in `identity-hydration.js` beside the Meshtastic cold-hydrate query
// it shares columns and load order with (out of the measured main bundle).

ipcMain.handle(
  'db:listMeshtasticDmPeers',
  (event, ownNodeId: unknown, limit?: unknown, identityId?: unknown) => {
    try {
      assertIpcSender(event, 'db:listMeshtasticDmPeers');
      if (typeof ownNodeId !== 'number' || !Number.isFinite(ownNodeId)) return [];
      const db = getDbForIpc('db:listMeshtasticDmPeers');
      if (!db) return [];
      return listMeshtasticDmPeersFromDb(db, ownNodeId, limit, identityId);
    } catch (err) {
      return finishDbIpcReadHandler('db:listMeshtasticDmPeers', err, []);
    }
  },
);

ipcMain.handle(
  'db:listMeshcoreDmPeers',
  (event, ownNodeId: unknown, limit?: unknown, identityId?: unknown) => {
    try {
      assertIpcSender(event, 'db:listMeshcoreDmPeers');
      if (typeof ownNodeId !== 'number' || !Number.isFinite(ownNodeId)) return [];
      const db = getDbForIpc('db:listMeshcoreDmPeers');
      if (!db) return [];
      return listMeshcoreDmPeersFromDb(db, ownNodeId, limit, identityId);
    } catch (err) {
      return finishDbIpcReadHandler('db:listMeshcoreDmPeers', err, []);
    }
  },
);

ipcMain.handle('db:saveNode', (event, node) => {
  if (!validateIpcSender(event)) throw new Error('db:saveNode: unauthorized sender');
  try {
    validateSaveNode(node);
    if (node.path != null) {
      const pathJson = JSON.stringify(node.path);
      if (pathJson.length > DB_SAVE_NODE_PATH_MAX_BYTES) {
        throw new Error('db:saveNode: path too large');
      }
    }
    if (!getDbForIpc('db:saveNode')) return { changes: 0 };
    return saveNodeRow(toNodeUpsertParams(node));
  } catch (err) {
    finishDbIpcHandler('db:saveNode', err);
  }
});

ipcMain.handle('db:saveNodes', (event, nodes) => {
  if (!validateIpcSender(event)) throw new Error('db:saveNodes: unauthorized sender');
  try {
    if (!Array.isArray(nodes)) throw new Error('db:saveNodes: nodes must be an array');
    if (nodes.length > MAX_SAVE_NODES_BATCH) {
      throw new Error(`db:saveNodes: array exceeds ${MAX_SAVE_NODES_BATCH} rows`);
    }
    if (!getDbForIpc('db:saveNodes')) {
      if (nodes.length > 0) throw new Error('db:saveNodes: database unavailable');
      return { saved: 0, dropped: 0 };
    }
    const { params, dropped } = buildNodeUpsertParams(nodes);
    const result = saveNodesBatch(params);
    return { saved: result.saved, dropped: result.dropped + dropped };
  } catch (err) {
    finishDbIpcHandler('db:saveNodes', err);
  }
});

ipcMain.handle('db:migrateMeshtasticNodeNum', (event, oldNum, newNum, key, identityId) => {
  if (!validateIpcSender(event)) {
    throw new Error('db:migrateMeshtasticNodeNum: unauthorized sender');
  }
  try {
    const db = getDbForIpc('db:migrateMeshtasticNodeNum');
    if (!db) return { migrated: false, messagesUpdated: 0, retiredSharedNode: false };
    return migrateMeshtasticNodeNumInDb(
      db,
      oldNum,
      newNum,
      key,
      resolvePersistedMtMcIdentityId(identityId, 'db:migrateMeshtasticNodeNum'),
    );
  } catch (err) {
    finishDbIpcHandler('db:migrateMeshtasticNodeNum', err);
  }
});

ipcMain.handle('db:saveNodePath', (event, nodeId: number, lastHeard: number, buffer: Buffer) => {
  if (!validateIpcSender(event)) throw new Error('db:saveNodePath: unauthorized sender');
  try {
    if (!getDbForIpc('db:saveNodePath')) return undefined;
    if (!isPathPacket(buffer)) {
      throw new Error('Not a PATH packet');
    }
    const { hops, path } = decodePathPayload(buffer);
    upsertNodePath(nodeId, normalizeLastHeardToUnixSec(lastHeard), hops, path);
    return { success: true, hops, path };
  } catch (err) {
    finishDbIpcHandler('db:saveNodePath', err);
  }
});

ipcMain.handle('db:setNodeFavorited', (event, nodeId: number, favorited: boolean) => {
  if (!validateIpcSender(event)) throw new Error('db:setNodeFavorited: unauthorized sender');
  try {
    const id = safeNonNegativeInt(nodeId);
    if (typeof favorited !== 'boolean')
      throw new Error('db:setNodeFavorited: favorited must be a boolean');
    const db = getDbForIpc('db:setNodeFavorited');
    if (!db) return { changes: 0 };
    return db
      .prepareOnce('UPDATE nodes SET favorited = ? WHERE node_id = ?')
      .run(favorited ? 1 : 0, id);
  } catch (err) {
    finishDbIpcHandler('db:setNodeFavorited', err);
  }
});

ipcMain.handle('db:getNodeNote', (event, nodeId: number) => {
  try {
    assertIpcSender(event, 'db:getNodeNote');
    const id = safeNonNegativeInt(nodeId);
    const db = getDbForIpc('db:getNodeNote');
    if (!db) return null;
    const row = db
      .prepareOnce('SELECT notes FROM node_notes WHERE node_id = ?')
      .get<{ notes: string }>(id);
    return row?.notes ?? null;
  } catch (err) {
    finishDbIpcHandler('db:getNodeNote', err);
  }
});

ipcMain.handle('db:setNodeNote', (event, nodeId: number, note: string) => {
  if (!validateIpcSender(event)) throw new Error('db:setNodeNote: unauthorized sender');
  try {
    const id = safeNonNegativeInt(nodeId);
    if (typeof note !== 'string') throw new Error('db:setNodeNote: note must be a string');
    if (note.length > 4000) throw new Error('db:setNodeNote: note too long (max 4000 chars)');
    const db = getDbForIpc('db:setNodeNote');
    if (!db) return { changes: 0 };
    db.prepareOnce(
      'INSERT INTO node_notes (node_id, notes, updated_at) VALUES (?, ?, ?) ON CONFLICT(node_id) DO UPDATE SET notes = excluded.notes, updated_at = excluded.updated_at',
    ).run(id, note, Date.now());
  } catch (err) {
    finishDbIpcHandler('db:setNodeNote', err);
  }
});

ipcMain.handle(
  'db:recordRendererMemorySample',
  (
    event,
    sample: {
      capturedAt?: unknown;
      bytes?: unknown;
      source?: unknown;
      sessionId?: unknown;
      jsHeapBytes?: unknown;
      totalJsHeapBytes?: unknown;
      domNodes?: unknown;
      gauges?: unknown;
    },
  ) => {
    if (!validateIpcSender(event)) {
      throw new Error('db:recordRendererMemorySample: unauthorized sender');
    }
    try {
      const capturedAt = safeNonNegativeSafeInteger(sample?.capturedAt);
      const bytes = safeNonNegativeSafeInteger(sample?.bytes);
      const source = sample?.source;
      if (source !== 'user-agent' && source !== 'renderer-process') {
        throw new Error('db:recordRendererMemorySample: invalid source');
      }
      const sessionId =
        typeof sample?.sessionId === 'string' && sample.sessionId.length <= 64
          ? sample.sessionId
          : null;
      const db = getDbForIpc('db:recordRendererMemorySample');
      if (!db) return;
      insertRendererMemorySample(db, {
        captured_at: capturedAt,
        bytes,
        source,
        app_version: app.getVersion(),
        session_id: sessionId,
        js_heap_bytes: optionalNonNegativeSafeInteger(sample?.jsHeapBytes),
        total_js_heap_bytes: optionalNonNegativeSafeInteger(sample?.totalJsHeapBytes),
        dom_nodes: optionalNonNegativeSafeInteger(sample?.domNodes),
        gauges: sanitizeMemoryGauges(sample?.gauges),
      });
    } catch (err) {
      finishDbIpcHandler('db:recordRendererMemorySample', err);
    }
  },
);

/** Fill JS heap / DOM / gauges on a main-owned auto sample row (renderer-only diagnostics). */
ipcMain.handle(
  'db:annotateRendererMemorySample',
  (
    event,
    sample: {
      capturedAt?: unknown;
      jsHeapBytes?: unknown;
      totalJsHeapBytes?: unknown;
      domNodes?: unknown;
      gauges?: unknown;
    },
  ) => {
    if (!validateIpcSender(event)) {
      throw new Error('db:annotateRendererMemorySample: unauthorized sender');
    }
    try {
      const capturedAt = safeNonNegativeSafeInteger(sample?.capturedAt);
      const db = getDbForIpc('db:annotateRendererMemorySample');
      if (!db) return;
      annotateRendererMemorySample(db, capturedAt, {
        js_heap_bytes: optionalNonNegativeSafeInteger(sample?.jsHeapBytes),
        total_js_heap_bytes: optionalNonNegativeSafeInteger(sample?.totalJsHeapBytes),
        dom_nodes: optionalNonNegativeSafeInteger(sample?.domNodes),
        gauges: sanitizeMemoryGauges(sample?.gauges),
      });
    } catch (err) {
      finishDbIpcHandler('db:annotateRendererMemorySample', err);
    }
  },
);

ipcMain.handle('db:runMaintenance', (event) => {
  try {
    assertIpcSender(event, 'db:runMaintenance');
    const db = getDbForIpc('db:runMaintenance');
    if (!db) return { ok: false };
    return runDatabaseMaintenance(db);
  } catch (err) {
    finishDbIpcHandler('db:runMaintenance', err);
  }
});

ipcMain.handle('db:getRendererMemorySampleSummary', (event) => {
  if (!validateIpcSender(event)) {
    throw new Error('db:getRendererMemorySampleSummary: unauthorized sender');
  }
  try {
    const db = getDbForIpc('db:getRendererMemorySampleSummary');
    if (!db) {
      return {
        count: 0,
        firstAt: null,
        lastAt: null,
        minBytes: null,
        maxBytes: null,
        spanMs: null,
        samples: [],
      };
    }
    return exportRendererMemorySamples(db);
  } catch (err) {
    finishDbIpcHandler('db:getRendererMemorySampleSummary', err);
  }
});

ipcMain.handle('db:getNodes', (event, limit?: unknown) => {
  try {
    assertIpcSender(event, 'db:getNodes');
    const db = getDbForIpc('db:getNodes');
    if (!db) return [];
    if (limit === undefined) {
      return db.prepareOnce('SELECT * FROM nodes ORDER BY last_heard DESC, node_id DESC').all();
    }
    const safeLimit = clampQueryLimit(limit, {
      default: IDENTITY_HYDRATION_INITIAL_NODE_LIMIT,
      max: IDENTITY_HYDRATION_NODE_LIMIT_MAX,
    });
    return readMeshtasticListableNodesPage(db, safeLimit);
  } catch (err) {
    finishDbIpcHandler('db:getNodes', err);
  }
});

ipcMain.handle('db:countNodes', (event) => {
  try {
    assertIpcSender(event, 'db:countNodes');
    const db = getDbForIpc('db:countNodes');
    if (!db) return 0;
    const row = db.prepareOnce('SELECT COUNT(*) AS count FROM nodes').get<{ count: number }>();
    return typeof row?.count === 'number' ? row.count : 0;
  } catch (err) {
    finishDbIpcHandler('db:countNodes', err);
  }
});

/** Protocol-scoped COUNT for the Nodes/Contacts partial-hydrate banner (not Support scaleSummary). */
ipcMain.handle('db:countNodeListRows', (event, protocol: unknown, identityId: unknown) => {
  try {
    assertIpcSender(event, 'db:countNodeListRows');
    if (protocol !== 'meshtastic' && protocol !== 'meshcore') {
      throw new Error('db:countNodeListRows: protocol must be meshtastic or meshcore');
    }
    const db = getDbForIpc('db:countNodeListRows');
    if (!db) return 0;
    const identity =
      protocol === 'meshcore'
        ? resolvePersistedMtMcIdentityId(identityId, 'db:countNodeListRows')
        : undefined;
    return countNodeListRows(db, protocol, identity);
  } catch (err) {
    finishDbIpcHandler('db:countNodeListRows', err);
  }
});

ipcMain.handle('db:getNodeById', (event, nodeId: unknown) => {
  try {
    assertIpcSender(event, 'db:getNodeById');
    const db = getDbForIpc('db:getNodeById');
    if (!db) return null;
    const id = safeNonNegativeInt(nodeId);
    return db.prepareOnce('SELECT * FROM nodes WHERE node_id = ?').get(id) ?? null;
  } catch (err) {
    finishDbIpcHandler('db:getNodeById', err);
  }
});

ipcMain.handle('db:getNodesByIds', (event, nodeIds: unknown) => {
  try {
    assertIpcSender(event, 'db:getNodesByIds');
    const db = getDbForIpc('db:getNodesByIds');
    if (!db) return [];
    if (!Array.isArray(nodeIds) || nodeIds.length === 0) return [];
    const safe: number[] = [];
    for (const id of nodeIds) {
      if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) continue;
      safe.push(id);
      if (safe.length >= 10_000) break;
    }
    if (safe.length === 0) return [];
    const placeholders = safe.map(() => '?').join(', ');
    const stmt = db.prepareOnce(`SELECT * FROM nodes WHERE node_id IN (${placeholders})`);
    return stmt.all(...safe);
  } catch (err) {
    finishDbIpcHandler('db:getNodesByIds', err);
  }
});

ipcMain.handle('db:clearMessages', (event, identityId: unknown) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  try {
    const db = getDbForIpc('db:clearMessages');
    if (!db) return { changes: 0 };
    const identity = resolvePersistedMtMcIdentityId(identityId, 'db:clearMessages');
    const result = db.prepareOnce(`DELETE FROM messages WHERE ${mtMcIdentityMatchSql()}`).run({
      identity_id: identity,
      offline_identity_id: offlineIdentityIdForMtMcProtocol('meshtastic'),
    });
    console.debug(`[IPC] db:clearMessages: deleted ${result.changes} messages`);
    return result;
  } catch (err) {
    finishDbIpcHandler('db:clearMessages', err);
  }
});

ipcMain.handle('db:clearNodes', (event) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  try {
    const db = getDbForIpc('db:clearNodes');
    if (!db) return { changes: 0 };
    const result = db.prepareOnce('DELETE FROM nodes').run();
    console.debug(`[IPC] db:clearNodes: deleted ${result.changes} nodes`);
    return result;
  } catch (err) {
    finishDbIpcHandler('db:clearNodes', err);
  }
});

ipcMain.handle('db:clearNodePositions', (event) => {
  if (!validateIpcSender(event)) throw new Error('db:clearNodePositions: unauthorized sender');
  try {
    const db = getDbForIpc('db:clearNodePositions');
    if (!db) return { changes: 0 };
    const result = db
      .prepareOnce('UPDATE nodes SET latitude = NULL, longitude = NULL, altitude = NULL')
      .run();
    console.debug(`[IPC] db:clearNodePositions: cleared positions for ${result.changes} nodes`);
    return result;
  } catch (err) {
    finishDbIpcHandler('db:clearNodePositions', err);
  }
});

ipcMain.handle('db:deleteNode', (event, nodeId: number) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  try {
    const id = safeNonNegativeInt(nodeId);
    const db = getDbForIpc('db:deleteNode');
    if (!db) return { changes: 0 };
    const result = db.prepareOnce('DELETE FROM nodes WHERE node_id = ?').run(id);
    console.debug(
      `[IPC] db:deleteNode: deleted node 0x${id.toString(16).toUpperCase()} (${result.changes} rows)`,
    );
    return result;
  } catch (err) {
    finishDbIpcHandler('db:deleteNode', err);
  }
});

ipcMain.handle('db:deleteNodesNeverHeard', (event) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  try {
    const db = getDbForIpc('db:deleteNodesNeverHeard');
    if (!db) return { changes: 0 };
    const result = db
      .prepareOnce(
        "DELETE FROM nodes WHERE (last_heard IS NULL OR last_heard = 0) AND (favorited IS NULL OR favorited = 0) AND source != 'meshcore'",
      )
      .run();
    if (result.changes > 0) {
      console.debug(`[IPC] db:deleteNodesNeverHeard: pruned ${result.changes} never-heard nodes`);
    }
    return result;
  } catch (err) {
    finishDbIpcHandler('db:deleteNodesNeverHeard', err);
  }
});

ipcMain.handle('db:deleteNodesByAge', (event, days: number) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  try {
    const db = getDbForIpc('db:deleteNodesByAge');
    if (!db) return 0;
    if (typeof days !== 'number' || days < 1 || !isFinite(days)) return { changes: 0 };
    const cutoff = Math.floor(Date.now() / 1000) - days * 86400;
    const result = db
      .prepareOnce(
        `DELETE FROM nodes WHERE (${NODES_LAST_HEARD_SEC_SQL} < ? OR last_heard IS NULL OR last_heard = 0) AND (favorited IS NULL OR favorited = 0) AND source != 'meshcore'`,
      )
      .run(cutoff);
    if (result.changes > 0) {
      console.debug(
        `[IPC] db:deleteNodesByAge: pruned ${result.changes} nodes older than ${days}d`,
      );
    }
    return result;
  } catch (err) {
    finishDbIpcHandler('db:deleteNodesByAge', err);
  }
});

ipcMain.handle('db:pruneNodesByCount', (event, maxCount: number) => {
  if (!validateIpcSender(event)) throw new Error('db:pruneNodesByCount: unauthorized sender');
  try {
    const db = getDbForIpc('db:pruneNodesByCount');
    if (!db) return 0;
    if (typeof maxCount !== 'number' || maxCount < 1 || !isFinite(maxCount)) return { changes: 0 };
    const total =
      db.prepareOnce('SELECT COUNT(*) as cnt FROM nodes').get<{ cnt: number }>()?.cnt ?? 0;
    if (total <= maxCount) return { changes: 0 };
    const deletable =
      db
        .prepareOnce('SELECT COUNT(*) as cnt FROM nodes WHERE (favorited IS NULL OR favorited = 0)')
        .get<{ cnt: number }>()?.cnt ?? 0;
    const toDelete = Math.min(total - maxCount, deletable);
    if (toDelete <= 0) return { changes: 0 };
    const result = db
      .prepareOnce(
        `DELETE FROM nodes
         WHERE (favorited IS NULL OR favorited = 0)
           AND node_id IN (
             SELECT node_id FROM nodes
             WHERE (favorited IS NULL OR favorited = 0)
             ORDER BY ${NODES_LAST_HEARD_SEC_SQL} ASC
             LIMIT ?
           )`,
      )
      .run(toDelete);
    if (result.changes > 0) {
      console.debug(
        `[IPC] db:pruneNodesByCount: pruned ${result.changes} nodes, keeping top ${maxCount}`,
      );
    }
    return { changes: Number(result.changes) };
  } catch (err) {
    finishDbIpcHandler('db:pruneNodesByCount', err);
  }
});

ipcMain.handle('db:pruneMessagesByCount', (event, maxCount: number) => {
  if (!validateIpcSender(event)) throw new Error('db:pruneMessagesByCount: unauthorized sender');
  try {
    const db = getDbForIpc('db:pruneMessagesByCount');
    if (!db) return 0;
    if (typeof maxCount !== 'number' || maxCount < 100 || !isFinite(maxCount))
      return { changes: 0 };
    const cap = Math.floor(maxCount);
    const changes = pruneMessagesByCountOn(db, cap);
    if (changes > 0) {
      console.debug(
        `[IPC] db:pruneMessagesByCount: pruned ${changes} messages, keeping newest ${cap} per identity`,
      );
    }
    return { changes };
  } catch (err) {
    finishDbIpcHandler('db:pruneMessagesByCount', err);
  }
});

ipcMain.handle('db:pruneMeshcoreMessagesByCount', (event, maxCount: number) => {
  if (!validateIpcSender(event))
    throw new Error('db:pruneMeshcoreMessagesByCount: unauthorized sender');
  try {
    const db = getDbForIpc('db:pruneMeshcoreMessagesByCount');
    if (!db) return 0;
    if (typeof maxCount !== 'number' || maxCount < 100 || !isFinite(maxCount))
      return { changes: 0 };
    const cap = Math.floor(maxCount);
    // Room posts keep their own newest `cap` rows (see pruneMeshcoreMessagesByCountOn).
    const { chat, room } = pruneMeshcoreMessagesByCountOn(db, cap);
    const changes = chat + room;
    if (changes > 0) {
      console.debug(
        `[IPC] db:pruneMeshcoreMessagesByCount: pruned ${changes} messages (${room} room posts), keeping newest ${cap} messages and ${cap} room posts`,
      );
    }
    return { changes };
  } catch (err) {
    finishDbIpcHandler('db:pruneMeshcoreMessagesByCount', err);
  }
});

ipcMain.handle('db:deleteNodesBatch', (event, nodeIds: number[]) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  try {
    const db = getDbForIpc('db:deleteNodesBatch');
    if (!db) return 0;
    if (!Array.isArray(nodeIds) || nodeIds.length === 0) return 0;
    const safe = nodeIds
      .filter((id) => typeof id === 'number' && Number.isInteger(id) && id > 0)
      .slice(0, 10_000);
    if (safe.length === 0) return 0;
    const placeholders = safe.map(() => '?').join(', ');
    const result = db
      .prepareOnce(`DELETE FROM nodes WHERE node_id IN (${placeholders})`)
      .run(...safe);
    console.debug(`[IPC] db:deleteNodesBatch: deleted ${result.changes} nodes`);
    return result.changes;
  } catch (err) {
    finishDbIpcHandler('db:deleteNodesBatch', err);
  }
});

ipcMain.handle(
  'db:backfillChannelKeys',
  (event, protocol: unknown, radioNodeId: unknown, entries: unknown) => {
    assertIpcSender(event, 'db:backfillChannelKeys');
    try {
      if (protocol !== 'meshtastic' && protocol !== 'meshcore') {
        throw new Error('db:backfillChannelKeys: protocol must be meshtastic or meshcore');
      }
      const radio = Number(radioNodeId);
      if (!Number.isSafeInteger(radio) || radio <= 0) {
        throw new Error('db:backfillChannelKeys: radioNodeId must be a positive integer');
      }
      if (!Array.isArray(entries) || entries.length > 256) {
        throw new Error('db:backfillChannelKeys: entries must be an array (max 256)');
      }
      const safeEntries: ChannelKeyBackfillEntry[] = [];
      for (const raw of entries as unknown[]) {
        const rec = raw as { index?: unknown; key?: unknown } | null;
        const index = Number(rec?.index);
        if (!Number.isInteger(index) || index < 0 || index > 255) {
          throw new Error('db:backfillChannelKeys: entry index must be 0..255');
        }
        if (!isChannelIdentityKey(rec?.key)) {
          throw new Error('db:backfillChannelKeys: entry key must be a channel identity key');
        }
        safeEntries.push({ index, key: rec.key });
      }
      const db = getDbForIpc('db:backfillChannelKeys');
      if (!db) return { changes: 0 };
      const result = backfillChannelKeys(db, protocol, radio, safeEntries);
      if (result.changes > 0) {
        console.debug(
          `[IPC] db:backfillChannelKeys: stamped ${result.changes} ${protocol} rows for radio ${radio}`,
        );
      }
      return result;
    } catch (err) {
      finishDbIpcHandler('db:backfillChannelKeys', err);
    }
  },
);

ipcMain.handle(
  'db:clearMessagesByChannel',
  (event, channel: number, radioNodeId?: unknown, channelKey?: unknown, identityId?: unknown) => {
    if (!validateIpcSender(event)) {
      throw new Error('IPC sender validation failed');
    }
    try {
      const db = getDbForIpc('db:clearMessagesByChannel');
      if (!db) return { changes: 0 };
      const identity = resolvePersistedMtMcIdentityId(identityId, 'db:clearMessagesByChannel');
      const ch = safeNonNegativeInt(channel);
      const radio = radioNodeId != null ? safeMeshcoreRadioNodeId(radioNodeId) : 0;
      const result = clearMeshtasticMessagesByChannel(db, identity, ch, radio, channelKey);
      console.debug(
        `[IPC] db:clearMessagesByChannel: deleted ${result.changes} messages for channel ${ch}`,
      );
      return result;
    } catch (err) {
      finishDbIpcHandler('db:clearMessagesByChannel', err);
    }
  },
);

ipcMain.handle(
  'db:clearMeshtasticDmMessages',
  (event, identityId: unknown, peerNodeId: unknown, ownNodeIds?: unknown) => {
    try {
      assertIpcSender(event, 'db:clearMeshtasticDmMessages');
      const db = getDbForIpc('db:clearMeshtasticDmMessages');
      if (!db) return { changes: 0 };
      const identity = resolvePersistedMtMcIdentityId(identityId, 'db:clearMeshtasticDmMessages');
      const peer = parseClearDmPeerNodeId(peerNodeId, 'db:clearMeshtasticDmMessages');
      const own = parseClearDmOwnNodeIds(ownNodeIds);
      const result = clearMeshtasticDmMessages(db, identity, peer, own);
      console.debug(
        `[IPC] db:clearMeshtasticDmMessages: deleted ${result.changes} messages for peer ${peer}`,
      );
      return result;
    } catch (err) {
      finishDbIpcHandler('db:clearMeshtasticDmMessages', err);
    }
  },
);

ipcMain.handle('db:getMessageChannels', (event) => {
  try {
    assertIpcSender(event, 'db:getMessageChannels');
    const db = getDbForIpc('db:getMessageChannels');
    if (!db) return [];
    return db.prepareOnce('SELECT DISTINCT channel FROM messages ORDER BY channel').all();
  } catch (err) {
    finishDbIpcHandler('db:getMessageChannels', err);
  }
});

ipcMain.handle('db:deleteNodesBySource', (event, source: string) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  try {
    if (!getDbForIpc('db:deleteNodesBySource')) return 0;
    if (typeof source !== 'string')
      throw new Error('db:deleteNodesBySource: source must be a string');
    if (source.length > 64) throw new Error('db:deleteNodesBySource: source string too long');
    const changes = deleteNodesBySource(source);
    console.debug(
      `[IPC] db:deleteNodesBySource(${sanitizeLogMessage(source)}): pruned ${changes} nodes`,
    );
    return changes;
  } catch (err) {
    finishDbIpcHandler('db:deleteNodesBySource', err);
  }
});

ipcMain.handle('db:migrateRfStubNodes', (event) => {
  if (!validateIpcSender(event)) throw new Error('db:migrateRfStubNodes: unauthorized sender');
  try {
    if (!getDbForIpc('db:migrateRfStubNodes')) return 0;
    const changes = migrateRfStubNodes();
    if (changes > 0) {
      console.debug(`[IPC] db:migrateRfStubNodes: renamed ${changes} RF stub nodes`);
    }
    return changes;
  } catch (err) {
    finishDbIpcHandler('db:migrateRfStubNodes', err);
  }
});

ipcMain.handle('db:deleteNodesWithoutLongname', (event) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  try {
    if (!getDbForIpc('db:deleteNodesWithoutLongname')) return 0;
    const changes = deleteNodesWithoutLongname();
    if (changes > 0) {
      console.debug(`[IPC] db:deleteNodesWithoutLongname: pruned ${changes} unnamed nodes`);
    }
    return changes;
  } catch (err) {
    finishDbIpcHandler('db:deleteNodesWithoutLongname', err);
  }
});

ipcMain.handle('db:prunePositionHistory', (event, days: number, exemptNodeIds?: unknown) => {
  if (!validateIpcSender(event)) throw new Error('db:prunePositionHistory: unauthorized sender');
  try {
    if (!getDbForIpc('db:prunePositionHistory')) return 0;
    const safeDays = typeof days === 'number' && days > 0 ? Math.floor(days) : 30;
    const changes = prunePositionHistory(safeDays, sanitizeExemptNodeIdsArg(exemptNodeIds));
    if (changes > 0) {
      console.debug(
        `[IPC] db:prunePositionHistory: pruned ${changes} rows older than ${safeDays}d`,
      );
    }
    return changes;
  } catch (err) {
    finishDbIpcHandler('db:prunePositionHistory', err);
  }
});

ipcMain.handle(
  'db:prunePositionHistoryPerNode',
  (event, maxPerNode: number, exemptNodeIds?: unknown) => {
    if (!validateIpcSender(event))
      throw new Error('db:prunePositionHistoryPerNode: unauthorized sender');
    try {
      if (!getDbForIpc('db:prunePositionHistoryPerNode')) return 0;
      const cap = typeof maxPerNode === 'number' && maxPerNode > 0 ? Math.floor(maxPerNode) : 2000;
      const changes = prunePositionHistoryPerNode(cap, sanitizeExemptNodeIdsArg(exemptNodeIds));
      if (changes > 0) {
        console.debug(
          `[IPC] db:prunePositionHistoryPerNode: pruned ${changes} rows, keeping ${cap} per node`,
        );
      }
      return changes;
    } catch (err) {
      finishDbIpcHandler('db:prunePositionHistoryPerNode', err);
    }
  },
);

ipcMain.handle('db:deleteMeshcoreContactsNeverAdvertised', (event) => {
  if (!validateIpcSender(event))
    throw new Error('db:deleteMeshcoreContactsNeverAdvertised: unauthorized sender');
  try {
    if (!getDbForIpc('db:deleteMeshcoreContactsNeverAdvertised')) return 0;
    const changes = deleteMeshcoreContactsNeverAdvertised();
    if (changes > 0) {
      console.debug(`[IPC] db:deleteMeshcoreContactsNeverAdvertised: removed ${changes} contacts`);
    }
    return changes;
  } catch (err) {
    finishDbIpcHandler('db:deleteMeshcoreContactsNeverAdvertised', err);
  }
});

ipcMain.handle('db:deleteMeshcoreContactsByAge', (event, days: number) => {
  if (!validateIpcSender(event))
    throw new Error('db:deleteMeshcoreContactsByAge: unauthorized sender');
  try {
    if (!getDbForIpc('db:deleteMeshcoreContactsByAge')) return 0;
    const safeDays = typeof days === 'number' && days > 0 ? Math.floor(days) : 30;
    const changes = deleteMeshcoreContactsByAge(safeDays);
    if (changes > 0) {
      console.debug(
        `[IPC] db:deleteMeshcoreContactsByAge: removed ${changes} contacts older than ${safeDays}d`,
      );
    }
    return changes;
  } catch (err) {
    finishDbIpcHandler('db:deleteMeshcoreContactsByAge', err);
  }
});

ipcMain.handle('db:pruneMeshcoreContactsByCount', (event, maxCount: number) => {
  if (!validateIpcSender(event))
    throw new Error('db:pruneMeshcoreContactsByCount: unauthorized sender');
  try {
    if (!getDbForIpc('db:pruneMeshcoreContactsByCount')) return 0;
    const safeMax = typeof maxCount === 'number' && maxCount > 0 ? Math.floor(maxCount) : 5000;
    const changes = pruneMeshcoreContactsByCount(safeMax);
    if (changes > 0) {
      console.debug(`[IPC] db:pruneMeshcoreContactsByCount: removed ${changes} excess contacts`);
    }
    return { changes };
  } catch (err) {
    finishDbIpcHandler('db:pruneMeshcoreContactsByCount', err);
  }
});

function capStatusString(label: string, value: string | undefined | null): string | null {
  if (value == null) return null;
  if (value.length > MAX_STATUS_STRING)
    throw new Error(`${label} exceeds maximum length (${MAX_STATUS_STRING})`);
  return value;
}

// ─── IPC: Update message delivery status (scoped to mesh-profile identity) ─
ipcMain.handle(
  'db:updateMessageStatus',
  (
    event,
    identityId: unknown,
    packetId: number,
    status: string,
    error?: string,
    mqttStatus?: string,
  ) => {
    if (!validateIpcSender(event)) throw new Error('db:updateMessageStatus: unauthorized sender');
    try {
      const identity = resolvePersistedMtMcIdentityId(identityId, 'db:updateMessageStatus');
      const pid = safeNonNegativeInt(packetId);
      if (typeof status !== 'string')
        throw new Error('db:updateMessageStatus: status must be a string');
      const statusSafe = capStatusString('db:updateMessageStatus: status', status)!;
      const errorSafe = capStatusString('db:updateMessageStatus: error', error);
      const db = getDbForIpc('db:updateMessageStatus');
      if (!db) return { changes: 0 };
      if (mqttStatus !== undefined) {
        if (typeof mqttStatus !== 'string')
          throw new Error('db:updateMessageStatus: mqttStatus must be a string');
        const mqttSafe = capStatusString('db:updateMessageStatus: mqttStatus', mqttStatus)!;
        return updateMeshtasticMessageStatusOn(
          db,
          identity,
          pid,
          statusSafe,
          errorSafe ?? null,
          mqttSafe,
        );
      }
      return updateMeshtasticMessageStatusOn(db, identity, pid, statusSafe, errorSafe ?? null);
    } catch (err) {
      finishDbIpcHandler('db:updateMessageStatus', err);
    }
  },
);

// ─── IPC: Upgrade received_via to 'both' when packet arrives on second transport ─
ipcMain.handle(
  'db:updateMessageReceivedVia',
  (event, identityId: unknown, packetId: number, rxHops?: number | null, senderId?: number) => {
    if (!validateIpcSender(event))
      throw new Error('db:updateMessageReceivedVia: unauthorized sender');
    try {
      const identity = resolvePersistedMtMcIdentityId(identityId, 'db:updateMessageReceivedVia');
      const pid = safeNonNegativeInt(packetId);
      const sender = senderId != null ? safeNonNegativeInt(senderId) : undefined;
      const db = getDbForIpc('db:updateMessageReceivedVia');
      if (!db) return { changes: 0 };
      const hopBind =
        rxHops != null && typeof rxHops === 'number' && Number.isFinite(rxHops)
          ? Math.trunc(rxHops)
          : null;
      return updateMeshtasticMessageReceivedViaOn(db, identity, pid, hopBind, sender);
    } catch (err) {
      finishDbIpcHandler('db:updateMessageReceivedVia', err);
    }
  },
);

/** Replace optimistic temp `packet_id` with the real mesh id from `sendText()` (tapbacks key on `reply_id`). */
ipcMain.handle(
  'db:updateMessagePacketId',
  (event, identityId: unknown, oldPacketId: number, newPacketId: number, senderId?: number) => {
    if (!validateIpcSender(event)) throw new Error('db:updateMessagePacketId: unauthorized sender');
    const identity = resolvePersistedMtMcIdentityId(identityId, 'db:updateMessagePacketId');
    const oldPid = safeNonNegativeInt(oldPacketId);
    const newPid = safeNonNegativeInt(newPacketId);
    if (oldPid === newPid) return;
    const db = getDbForIpc('db:updateMessagePacketId');
    if (!db) return;
    try {
      const scopedSenderId =
        senderId != null && Number.isFinite(senderId) ? safeNonNegativeInt(senderId) : undefined;
      const updated = updateMeshtasticMessagePacketIdOn(
        db,
        identity,
        oldPid,
        newPid,
        scopedSenderId,
      );
      if (updated.changes > 0) return;
      // RF echo may have inserted the real packet_id before this runs; drop orphan temp row.
      deleteMeshtasticMessageByPacketIdOn(db, identity, oldPid);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('UNIQUE constraint failed')) {
        deleteMeshtasticMessageByPacketIdOn(db, identity, oldPid);
        return;
      }
      finishDbIpcHandler('db:updateMessagePacketId', err);
    }
  },
);

// ─── IPC: Export database ───────────────────────────────────────────
ipcMain.handle('db:export', async (event) => {
  if (!validateIpcSender(event)) throw new Error('db:export: unauthorized sender');
  exportIpcRateLimit.checkOrThrow();
  try {
    if (!getDbForIpc('db:export')) return null;
    if (!mainWindow) return null;
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Export Database',
      defaultPath: `mesh-client-backup-${new Date().toISOString().slice(0, 10)}.db`,
      filters: [{ name: 'SQLite Database', extensions: ['db'] }],
    });
    if (!result.canceled && result.filePath) {
      exportDatabase(result.filePath);
      return result.filePath;
    }
    return null;
  } catch (err) {
    finishDbIpcHandler('db:export', err);
  }
});

// ─── IPC: Import / merge database ───────────────────────────────────
ipcMain.handle('db:import', async (event) => {
  if (!validateIpcSender(event)) throw new Error('db:import: unauthorized sender');
  exportIpcRateLimit.checkOrThrow();
  try {
    if (!getDbForIpc('db:import')) return null;
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Import Database',
      filters: [{ name: 'SQLite Database', extensions: ['db'] }],
      properties: ['openFile'],
    });
    if (!result.canceled && result.filePaths.length > 0) {
      return mergeDatabase(result.filePaths[0]);
    }
    return null;
  } catch (err) {
    if (isDatabaseSchemaTooNewError(err)) {
      showFatalStartupError('Mesh-Client — Import Blocked', formatDatabaseSchemaTooNewMessage(err));
    }
    finishDbIpcHandler('db:import', err);
  }
});

// ─── IPC: Clear Chromium session data (BLE cache, cookies, etc.) ──
ipcMain.handle('session:clearData', async (event) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  let resumeIpc: (() => void) | undefined;
  let resetStarted = false;
  try {
    const win = mainWindow;
    const reload = reloadMainRenderer;
    if (!reload || event.sender !== win?.webContents) {
      throw new Error('Data reset requires the main renderer');
    }
    // Suspend synchronously: a second clear or queued store write cannot pass its IPC guard.
    resumeIpc = suspendIpcSender(win.webContents);
    // Finish any startup health probe before it can race the explicit reset baseline.
    await rendererLoadPromise;
    // A rename may persist the intent even if its final directory fsync throws: stay fenced.
    resetStarted = true;
    beginRendererStorageReset({ userDataPath: app.getPath('userData') });
    // Destroy React stores and their retry journals before clearing persistent data. Queued IPC
    // is fenced until reset and migration finish; branch-owned durable writes are synchronous.
    await win.loadURL('about:blank');
    rendererLoadPromise = reload(resumeIpc);
    await rendererLoadPromise;
  } catch (err) {
    if (!resetStarted) resumeIpc?.();
    console.error(
      'mcL0116 [IPC] session:clearData failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    dialog.showErrorBox(
      'Mesh-Client — Data Reset Failed',
      'The data reset could not finish. Restart Mesh Client to retry before opening your data.',
    );
    throw err;
  }
});

// ─── IPC: Log panel ─────────────────────────────────────────────────
ipcMain.handle('log:getPath', (event) => {
  assertIpcSender(event, 'log:getPath');
  try {
    return getLogPath();
  } catch (err) {
    console.error(
      'mcL0117 [IPC] log:getPath failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

ipcMain.handle('log:getRecentLines', (event) => {
  assertIpcSender(event, 'log:getRecentLines');
  try {
    return getRecentLines();
  } catch (err) {
    console.error(
      'mcL0118 [IPC] log:getRecentLines failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

ipcMain.handle('log:getBackupLogSummary', async (event, protocol: unknown) => {
  assertIpcSender(event, 'log:getBackupLogSummary');
  if (typeof protocol !== 'string' || !isMeshProtocol(protocol)) {
    return { errors: 0, warnings: 0, mcLSamples: [] };
  }
  try {
    const mod = (await import(
      pathToFileURL(path.join(__dirname, 'reticulum-db-handlers.js')).href
    )) as {
      getBackupLogSummary: (
        protocol: MeshProtocol,
      ) => Promise<{ errors: number; warnings: number; mcLSamples: string[] }>;
    };
    return await mod.getBackupLogSummary(protocol);
  } catch (err) {
    console.debug(
      '[IPC] log:getBackupLogSummary failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    return { errors: 0, warnings: 0, mcLSamples: [] };
  }
});

ipcMain.handle('log:isVerboseEnabled', (event) => {
  assertIpcSender(event, 'log:isVerboseEnabled');
  return isVerboseLoggingEnabled();
});

// Connection-only debug window: file-only, auto-reverting, does not change verboseLogging.
ipcMain.handle('log:startConnectionDebugCapture', (event, durationMs: unknown) => {
  assertIpcSender(event, 'log:startConnectionDebugCapture');
  const ms = clampConnectionDebugCaptureMs(durationMs);
  if (ms === null) throw new Error('log:startConnectionDebugCapture: durationMs must be a number');
  startConnectionDebugCapture(ms);
  return getConnectionDebugCaptureStatus();
});
ipcMain.handle('log:getConnectionDebugCaptureStatus', (event) => {
  assertIpcSender(event, 'log:getConnectionDebugCaptureStatus');
  return getConnectionDebugCaptureStatus();
});

ipcMain.handle('log:setLineInterest', (event, delta: unknown) => {
  assertIpcSender(event, 'log:setLineInterest');
  if (delta !== 1 && delta !== -1) {
    throw new Error('log:setLineInterest: delta must be 1 or -1');
  }
  return adjustLogLineInterest(delta);
});

ipcMain.handle('log:clear', (event) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  try {
    clearLogFile();
  } catch (err) {
    console.error(
      'mcL0119 [IPC] log:clear failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

ipcMain.handle('log:device-connection', (event, detail: unknown) => {
  if (!validateIpcSender(event)) return;
  if (typeof detail !== 'string' || detail.length > 8192) return;
  logDeviceConnection(detail);
});

ipcMain.handle('log:export', async (event) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  exportIpcRateLimit.checkOrThrow();
  try {
    if (!mainWindow) return null;
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Export log',
      defaultPath: `mesh-client-log-${new Date().toISOString().slice(0, 10)}.log`,
      filters: [{ name: 'Log file', extensions: ['log', 'txt'] }],
    });
    if (!result.canceled && result.filePath) {
      await exportLogTo(result.filePath);
      return result.filePath;
    }
    return null;
  } catch (err) {
    console.error(
      'mcL0120 [IPC] log:export failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

ipcMain.handle('support:exportBundle', async (event, mode: unknown, debugSnapshotJson: unknown) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  exportIpcRateLimit.checkOrThrow();
  if (!isSupportBundleMode(mode)) {
    throw new Error('support:exportBundle: invalid mode');
  }
  if (typeof debugSnapshotJson !== 'string') {
    throw new Error('support:exportBundle: debugSnapshotJson must be a string');
  }
  try {
    if (mode === 'developer' && !getDbForIpc('support:exportBundle')) return null;
    if (!mainWindow) return null;
    const title =
      mode === 'github'
        ? 'Export support bundle for GitHub'
        : 'Export support bundle for developer';
    const result = await dialog.showSaveDialog(mainWindow, {
      title,
      defaultPath: defaultSupportBundleFilename(mode),
      filters: [{ name: 'ZIP archive', extensions: ['zip'] }],
    });
    if (!result.canceled && result.filePath) {
      await buildSupportBundleZip(result.filePath, mode, debugSnapshotJson);
      return result.filePath;
    }
    return null;
  } catch (err) {
    console.error(
      'mcL0121 [IPC] support:exportBundle failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

ipcMain.handle('chat:export', async (event, messages: unknown) => {
  if (!validateIpcSender(event)) throw new Error('IPC sender validation failed');
  exportIpcRateLimit.checkOrThrow();
  if (!Array.isArray(messages)) throw new Error('messages must be an array');
  if (messages.length > CHAT_EXPORT_MAX_MESSAGES) {
    throw new Error(`chat:export: too many messages (max ${CHAT_EXPORT_MAX_MESSAGES})`);
  }
  assertChatExportMessageSizes(messages);
  if (!mainWindow) return { success: false };
  try {
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Export chat',
      defaultPath: `mesh-chat-${new Date().toISOString().slice(0, 10)}.txt`,
      filters: [{ name: 'Text file', extensions: ['txt'] }],
    });
    if (result.canceled || !result.filePath) return { success: false };
    const text = formatChatExportLinesWithTotalCap(messages);
    await fs.promises.writeFile(result.filePath, text, 'utf8');
    return { success: true, path: result.filePath };
  } catch (err) {
    console.error(
      'mcL0122 [IPC] chat:export failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

ipcMain.handle('chat:exportHistory', async (event, rawRequest: unknown) => {
  if (!validateIpcSender(event)) throw new Error('IPC sender validation failed');
  exportIpcRateLimit.checkOrThrow();
  const req = parseChatHistoryExportRequest(rawRequest);
  const formatRaw = req.format ?? 'jsonl';
  const db = getDbForIpc('chat:exportHistory');
  if (!db) return { success: false, reason: 'empty' };
  let rows;
  try {
    rows = loadChatHistoryRows(db, req);
  } catch (err) {
    if (String(err).includes('exceeds max')) return { success: false, reason: 'limit' };
    throw err;
  }
  if (rows.length === 0) return { success: false, reason: 'empty' };
  if (!mainWindow) return { success: false, reason: 'cancelled' };
  try {
    const ext = formatRaw === 'jsonl' ? 'jsonl' : formatRaw;
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Export chat history',
      defaultPath: `mesh-chat-history-${new Date().toISOString().slice(0, 10)}.${ext}`,
      filters: [
        { name: 'JSON Lines', extensions: ['jsonl'] },
        { name: 'CSV', extensions: ['csv'] },
        { name: 'Text', extensions: ['txt'] },
      ],
    });
    if (result.canceled || !result.filePath) return { success: false, reason: 'cancelled' };
    const chosenExt = path.extname(result.filePath).toLowerCase();
    const chosenFormat = chosenExt === '.csv' ? 'csv' : chosenExt === '.txt' ? 'txt' : 'jsonl';
    const body = formatChatHistoryExport(rows, chosenFormat);
    const targetPath = result.filePath;
    const tempDir = await fs.promises.mkdtemp(path.join(path.dirname(targetPath), '.mesh-export-'));
    try {
      const tempPath = path.join(tempDir, path.basename(targetPath));
      await fs.promises.writeFile(tempPath, body, 'utf8');
      // Replace only after the complete write succeeds; a failed write leaves the prior
      // destination file untouched.
      await fs.promises.rename(tempPath, targetPath);
    } finally {
      await fs.promises
        .rm(tempDir, { recursive: true, force: true })
        .catch((cleanupErr: unknown) => {
          console.debug(
            '[IPC] chat:exportHistory temp cleanup failed:',
            sanitizeLogMessage(
              cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr),
            ),
          );
        });
    }
    return { success: true, path: targetPath, count: rows.length };
  } catch (err) {
    console.error(
      'mcL1666 [IPC] chat:exportHistory failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

ipcMain.handle('mecp:appendReceived', async (event, entry: unknown) => {
  if (!validateIpcSender(event)) throw new Error('IPC sender validation failed');
  if (!isValidMecpAppendPayload(entry)) {
    throw new Error('mecp:appendReceived: invalid entry');
  }
  await appendMecpReceivedLog(entry);
  return { ok: true as const };
});

ipcMain.handle('mecp:exportReceivedLog', async (event) => {
  if (!validateIpcSender(event)) throw new Error('IPC sender validation failed');
  exportIpcRateLimit.checkOrThrow();
  if (!mainWindow) return { success: false as const, reason: 'error' as const };
  try {
    const text = await readMecpReceivedLogForExport();
    if (!text.trim()) return { success: false as const, reason: 'empty' as const };
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Export MECP received log',
      defaultPath: `mecp-received-${new Date().toISOString().slice(0, 10)}.txt`,
      filters: [
        { name: 'Text file', extensions: ['txt'] },
        { name: 'JSON Lines', extensions: ['jsonl'] },
      ],
    });
    if (result.canceled || !result.filePath) {
      return { success: false as const, reason: 'cancelled' as const };
    }
    await fs.promises.writeFile(result.filePath, text, 'utf8');
    return { success: true as const, path: result.filePath };
  } catch (err) {
    console.error(
      'mcL0123 [IPC] mecp:exportReceivedLog failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

interface GpsHistoryRow {
  node_id: number;
  latitude: number;
  longitude: number;
  recorded_at: number;
  source: string;
}

function parseGpsExportOptions(opts: unknown): { nodeId: number | undefined; sinceMs: number } {
  const o = opts && typeof opts === 'object' ? (opts as Record<string, unknown>) : {};
  const nodeId = typeof o.nodeId === 'number' && Number.isFinite(o.nodeId) ? o.nodeId : undefined;
  const sinceMs =
    typeof o.sinceMs === 'number' && Number.isFinite(o.sinceMs) && o.sinceMs >= 0 ? o.sinceMs : 0;
  return { nodeId, sinceMs };
}

function queryGpsHistoryRows(
  db: NonNullable<ReturnType<typeof getDbForIpc>>,
  nodeId: number | undefined,
  sinceMs: number,
): GpsHistoryRow[] {
  if (nodeId !== undefined) {
    return db
      .prepareOnce(
        'SELECT node_id, latitude, longitude, recorded_at, source FROM position_history WHERE recorded_at >= ? AND node_id = ? ORDER BY recorded_at ASC LIMIT ?',
      )
      .all<GpsHistoryRow>(sinceMs, nodeId, GPX_EXPORT_MAX_POINTS);
  }
  return db
    .prepareOnce(
      'SELECT node_id, latitude, longitude, recorded_at, source FROM position_history WHERE recorded_at >= ? ORDER BY node_id, recorded_at ASC LIMIT ?',
    )
    .all<GpsHistoryRow>(sinceMs, GPX_EXPORT_MAX_POINTS);
}

function parseAttachmentSaveOptions(opts: unknown): {
  fileName: string;
  dataBase64: string;
  promptSave: boolean;
} {
  if (!opts || typeof opts !== 'object') throw new Error('opts must be an object');
  const o = opts as Record<string, unknown>;
  return {
    fileName: typeof o.fileName === 'string' ? path.basename(o.fileName) : 'attachment',
    dataBase64: typeof o.dataBase64 === 'string' ? o.dataBase64 : '',
    promptSave: o.promptSave !== false,
  };
}

interface NodeUpsertBatch {
  params: ReturnType<typeof toNodeUpsertParams>[];
  dropped: number;
}

function buildNodeUpsertParams(nodes: unknown[]): NodeUpsertBatch {
  const params: ReturnType<typeof toNodeUpsertParams>[] = [];
  let dropped = 0;
  for (const node of nodes) {
    try {
      validateSaveNode(node);
      if (node.path != null) {
        const pathJson = JSON.stringify(node.path);
        if (pathJson.length > DB_SAVE_NODE_PATH_MAX_BYTES) {
          dropped++;
          continue;
        }
      }
      params.push(toNodeUpsertParams(node));
    } catch (e: unknown) {
      console.debug(
        '[main/index] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
      dropped++;
    }
  }
  return { params, dropped };
}

ipcMain.handle('gps:exportGpx', async (event, opts: unknown) => {
  if (!validateIpcSender(event)) throw new Error('IPC sender validation failed');
  const { nodeId, sinceMs } = parseGpsExportOptions(opts);
  try {
    const db = getDbForIpc('gps:exportGpx');
    if (!db) return { success: false, reason: 'no_db' as const };
    if (!mainWindow) return { success: false, reason: 'no_window' as const };
    const rows = queryGpsHistoryRows(db, nodeId, sinceMs);
    if (rows.length === 0) return { success: false, reason: 'empty' as const };
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Export GPX',
      defaultPath: `mesh-track-${new Date().toISOString().slice(0, 10)}.gpx`,
      filters: [{ name: 'GPX', extensions: ['gpx'] }],
    });
    if (result.canceled || !result.filePath)
      return { success: false, reason: 'cancelled' as const };
    const xml = formatGpxTracks(rows);
    await fs.promises.writeFile(result.filePath, xml, 'utf8');
    return { success: true, path: result.filePath };
  } catch (err) {
    console.error(
      'mcL0124 [IPC] gps:exportGpx failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

ipcMain.handle('chat:saveReticulumAttachment', async (event, opts: unknown) => {
  if (!validateIpcSender(event)) throw new Error('IPC sender validation failed');
  const { fileName, dataBase64, promptSave } = parseAttachmentSaveOptions(opts);
  if (!dataBase64 || dataBase64.length > 16 * 1024 * 1024) {
    throw new Error('dataBase64 invalid or too large');
  }
  try {
    const buf = Buffer.from(dataBase64, 'base64');
    if (buf.length > 16 * 1024 * 1024) throw new Error('decoded attachment too large');
    if (!promptSave) {
      // Safe-receive: sanitised name, risky extensions quarantined, mode 0600, no overwrite.
      const written = await writeReticulumAttachmentCacheFile(
        path.join(app.getPath('userData'), 'reticulum', 'attachments'),
        fileName,
        buf,
      );
      return { success: true, path: written.path };
    }
    const targetPath = await showAttachmentSaveDialog(fileName);
    if (!targetPath) return { success: false };
    await fs.promises.writeFile(targetPath, buf);
    return { success: true, path: targetPath };
  } catch (err) {
    console.error(
      'mcL0125 [IPC] chat:saveReticulumAttachment failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

ipcMain.handle('chat:showItemInFolder', (event, filePath: unknown) => {
  if (!validateIpcSender(event)) throw new Error('IPC sender validation failed');
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw new Error('filePath must be a non-empty string');
  }
  try {
    shell.showItemInFolder(assertReticulumAttachmentPathJailed(filePath));
    return { ok: true };
  } catch (err) {
    console.error(
      'mcL0126 [IPC] chat:showItemInFolder failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

ipcMain.handle('chat:readReticulumAttachmentAsDataUrl', async (event, opts: unknown) => {
  if (!validateIpcSender(event)) throw new Error('IPC sender validation failed');
  if (!opts || typeof opts !== 'object') throw new Error('opts must be an object');
  const o = opts as Record<string, unknown>;
  if (typeof o.filePath !== 'string' || !o.filePath.trim() || o.filePath.length > 512) {
    throw new Error('filePath must be a non-empty string');
  }
  // Optional mimeType on the wire is ignored — magic bytes alone decide embed MIME.
  if (!takeReticulumAttachmentImageRateToken()) {
    console.debug('[IPC] chat:readReticulumAttachmentAsDataUrl rate limited');
    return { dataUrl: null };
  }
  try {
    const dataUrl = await readReticulumAttachmentAsDataUrl(o.filePath);
    return { dataUrl };
  } catch (err) {
    console.error(
      'mcL0127 [IPC] chat:readReticulumAttachmentAsDataUrl failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

ipcMain.handle('chat:readReticulumAttachmentBytes', async (event, filePath: unknown) => {
  if (!validateIpcSender(event)) throw new Error('IPC sender validation failed');
  if (typeof filePath !== 'string' || !filePath.trim() || filePath.length > 512) {
    throw new Error('filePath must be a non-empty string');
  }
  if (!takeReticulumAttachmentAudioRateToken()) {
    console.debug('[IPC] chat:readReticulumAttachmentBytes rate limited');
    return { dataBase64: null };
  }
  try {
    const dataBase64 = await readReticulumAttachmentBytes(filePath);
    return { dataBase64 };
  } catch (err) {
    console.error(
      'mcL0128 [IPC] chat:readReticulumAttachmentBytes failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

ipcMain.handle('meshtastic:xmodemPickUpload', async (event) => {
  if (!validateIpcSender(event)) throw new Error('IPC sender validation failed');
  if (!mainWindow) return null;
  try {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Select file to upload',
      properties: ['openFile'],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    const filePath = result.filePaths[0];
    let data: Buffer;
    try {
      data = await readFileUpTo(filePath, MESHTASTIC_XMODEM_UPLOAD_MAX_BYTES);
    } catch (err) {
      if (err instanceof Error && err.message === 'File too large') {
        throw new Error(
          `File too large (max ${MESHTASTIC_XMODEM_UPLOAD_MAX_BYTES / (1024 * 1024)} MB)`,
        );
      }
      throw err;
    }
    const filename = path.basename(filePath);
    return { filename, data: new Uint8Array(data) };
  } catch (err) {
    console.error(
      'mcL0129 [IPC] meshtastic:xmodemPickUpload failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

ipcMain.handle('meshtastic:xmodemSaveDownload', async (event, filename: unknown, data: unknown) => {
  if (!validateIpcSender(event)) throw new Error('IPC sender validation failed');
  if (typeof filename !== 'string' || filename.length === 0 || filename.length > 256) {
    throw new Error('meshtastic:xmodemSaveDownload: invalid filename');
  }
  if (!(data instanceof Uint8Array) || data.length === 0) {
    throw new Error('meshtastic:xmodemSaveDownload: data must be non-empty Uint8Array');
  }
  if (data.byteLength > MESHTASTIC_XMODEM_UPLOAD_MAX_BYTES) {
    throw new Error(
      `File too large (max ${MESHTASTIC_XMODEM_UPLOAD_MAX_BYTES / (1024 * 1024)} MB)`,
    );
  }
  if (!mainWindow) return { success: false };
  try {
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Save downloaded file',
      defaultPath: path.basename(filename),
    });
    if (result.canceled || !result.filePath) return { success: false };
    await fs.promises.writeFile(result.filePath, data);
    return { success: true, path: result.filePath };
  } catch (err) {
    console.error(
      'mcL0130 [IPC] meshtastic:xmodemSaveDownload failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

// ─── IPC: Chat link preview ──────────────────────────────────────────
ipcMain.handle('chat:fetchLinkPreview', async (event, url: unknown) => {
  if (!validateIpcSender(event)) throw new Error('chat:fetchLinkPreview: unauthorized sender');
  if (typeof url !== 'string' || url.length === 0 || url.length > 2048) return null;
  return await fetchLinkPreview(url);
});

// ─── IPC: Chat outbox ─────────────────────────────────────────────────
const OUTBOX_VALID_PROTOCOLS = MESH_PROTOCOL_SET;
const OUTBOX_VALID_STATUSES = new Set(['queued', 'sending', 'blocked', 'failed']);

ipcMain.handle('chat:outbox:list', (event, protocol: unknown) => {
  try {
    assertIpcSender(event, 'chat:outbox:list');
    if (typeof protocol !== 'string' || !OUTBOX_VALID_PROTOCOLS.has(protocol)) {
      throw new Error('chat:outbox:list: invalid protocol');
    }
    const db = getDbForIpc('chat:outbox:list');
    if (!db) return [];
    const rows = db
      .prepareOnce('SELECT * FROM chat_outbox WHERE protocol = ? ORDER BY created_at ASC')
      .all<Record<string, unknown>>(protocol);
    return rows.map(rowToOutboxEntry);
  } catch (err) {
    return finishDbIpcReadHandler('chat:outbox:list', err, []);
  }
});

function validateOutboxAddEntry(entry: unknown): Record<string, unknown> {
  if (!entry || typeof entry !== 'object') throw new Error('chat:outbox:add: invalid entry');
  const e = entry as Record<string, unknown>;
  assertValidationRules([
    [
      typeof e.protocol === 'string' && OUTBOX_VALID_PROTOCOLS.has(e.protocol),
      'chat:outbox:add: invalid protocol',
    ],
    [typeof e.viewKey === 'string', 'chat:outbox:add: invalid viewKey'],
    [typeof e.channel === 'number', 'chat:outbox:add: invalid channel'],
    [
      typeof e.payload === 'string' && !(e.payload.length === 0 || e.payload.length > 2048),
      'chat:outbox:add: invalid payload',
    ],
  ]);
  return e;
}

ipcMain.handle('chat:outbox:add', (event, entry: unknown) => {
  try {
    assertIpcSender(event, 'chat:outbox:add');
    const e = validateOutboxAddEntry(entry);
    const now = Date.now();
    const db = getDbForIpc('chat:outbox:add');
    if (!db) throw new Error('chat:outbox:add: database closed');
    const result = db
      .prepareOnce(
        `INSERT INTO chat_outbox
        (protocol, view_key, channel, to_node, payload, reply_id, status, error,
         attempt_count, next_retry_at, created_at, updated_at, group_id, group_index, group_total,
         priority, identity_id)
       VALUES (?,?,?,?,?,?,?,?,0,?,?,?,?,?,?,?,?)`,
      )
      .run(
        e.protocol,
        e.viewKey,
        e.channel,
        e.toNode ?? null,
        e.payload,
        e.replyId ?? null,
        typeof e.status === 'string' && OUTBOX_VALID_STATUSES.has(e.status) ? e.status : 'queued',
        e.error ?? null,
        e.nextRetryAt ?? null,
        e.createdAt ?? now,
        now,
        e.groupId ?? null,
        e.groupIndex ?? null,
        e.groupTotal ?? null,
        e.priority === 'emergency' ? 'emergency' : 'normal',
        outboxIdentityIdForInsert(e.identityId),
      );
    const row = db
      .prepareOnce('SELECT * FROM chat_outbox WHERE id = ?')
      .get<Record<string, unknown>>(result.lastInsertRowid);
    if (!row) throw new Error('chat:outbox:add: inserted row missing');
    return rowToOutboxEntry(row);
  } catch (err) {
    finishDbIpcHandler('chat:outbox:add', err);
  }
});

/** Save dialog for a chat attachment; null when cancelled or no window. */
async function showAttachmentSaveDialog(fileName: string): Promise<string | null> {
  if (!mainWindow) return null;
  const ext = path.extname(fileName) || '';
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Save attachment',
    defaultPath: fileName,
    filters: ext ? [{ name: ext.slice(1), extensions: [ext.slice(1)] }] : undefined,
  });
  return result.canceled || !result.filePath ? null : result.filePath;
}

interface OutboxStatusUpdate {
  id: number;
  status: string;
  error: string | null;
  nextRetryAt: number | null;
  attemptCount: number | undefined;
}

function parseOutboxStatusUpdate(args: {
  id: unknown;
  status: unknown;
  error: unknown;
  nextRetryAt: unknown;
  attemptCount: unknown;
}): OutboxStatusUpdate {
  if (typeof args.id !== 'number' || !Number.isInteger(args.id)) {
    throw new Error('chat:outbox:updateStatus: invalid id');
  }
  if (typeof args.status !== 'string' || !OUTBOX_VALID_STATUSES.has(args.status)) {
    throw new Error('chat:outbox:updateStatus: invalid status');
  }
  return {
    id: args.id,
    status: args.status,
    error: typeof args.error === 'string' ? args.error : null,
    nextRetryAt: typeof args.nextRetryAt === 'number' ? args.nextRetryAt : null,
    attemptCount:
      typeof args.attemptCount === 'number' && Number.isInteger(args.attemptCount)
        ? args.attemptCount
        : undefined,
  };
}

ipcMain.handle(
  'chat:outbox:updateStatus',
  (
    event,
    id: unknown,
    status: unknown,
    error?: unknown,
    nextRetryAt?: unknown,
    attemptCount?: unknown,
  ) => {
    try {
      assertIpcSender(event, 'chat:outbox:updateStatus');
      const update = parseOutboxStatusUpdate({ id, status, error, nextRetryAt, attemptCount });
      const db = getDbForIpc('chat:outbox:updateStatus');
      if (!db) return;
      if (update.attemptCount !== undefined) {
        db.prepareOnce(
          'UPDATE chat_outbox SET status = ?, error = ?, next_retry_at = ?, attempt_count = ?, updated_at = ? WHERE id = ?',
        ).run(
          update.status,
          update.error,
          update.nextRetryAt,
          update.attemptCount,
          Date.now(),
          update.id,
        );
        return;
      }
      db.prepareOnce(
        'UPDATE chat_outbox SET status = ?, error = ?, next_retry_at = ?, updated_at = ? WHERE id = ?',
      ).run(update.status, update.error, update.nextRetryAt, Date.now(), update.id);
    } catch (err) {
      finishDbIpcHandler('chat:outbox:updateStatus', err);
    }
  },
);

ipcMain.handle('chat:outbox:remove', (event, id: unknown) => {
  try {
    assertIpcSender(event, 'chat:outbox:remove');
    if (typeof id !== 'number' || !Number.isInteger(id))
      throw new Error('chat:outbox:remove: invalid id');
  } catch (err) {
    finishDbIpcHandler('chat:outbox:remove', err);
    throw err;
  }
  const db = getDbForIpc('chat:outbox:remove');
  if (!db) {
    // Renderer's discard() contract must reject when deletion cannot be persisted.
    throw new Error('chat:outbox:remove: database unavailable');
  }
  try {
    db.prepareOnce('DELETE FROM chat_outbox WHERE id = ?').run(id);
  } catch (err) {
    finishDbIpcHandler('chat:outbox:remove', err);
    throw err;
  }
});

function rowToOutboxEntry(row: Record<string, unknown>) {
  return {
    id: row.id as number,
    protocol: row.protocol as string,
    viewKey: row.view_key as string,
    channel: row.channel as number,
    toNode: (row.to_node as number | null) ?? null,
    payload: row.payload as string,
    replyId: (row.reply_id as number | null) ?? null,
    status: row.status as string,
    error: (row.error as string | null) ?? null,
    attemptCount: (row.attempt_count as number) ?? 0,
    nextRetryAt: (row.next_retry_at as number | null) ?? null,
    createdAt: row.created_at as number,
    updatedAt: row.updated_at as number,
    groupId: (row.group_id as string | null) ?? null,
    groupIndex: (row.group_index as number | null) ?? null,
    groupTotal: (row.group_total as number | null) ?? null,
    priority: (row.priority as string) === 'emergency' ? 'emergency' : 'normal',
    identityId:
      typeof row.identity_id === 'string' && row.identity_id.length > 0 ? row.identity_id : null,
  };
}

// ─── IPC: MeshCore database operations ──────────────────────────────
ipcMain.handle(
  'db:getMeshcoreMessages',
  (event, identityId: unknown, channelIdx?: number, limit = 200) => {
    try {
      assertIpcSender(event, 'db:getMeshcoreMessages');
      const safeLimit = clampQueryLimit(limit, { default: 200, max: 10000 });
      const db = getDbForIpc('db:getMeshcoreMessages');
      if (!db) return [];
      const identity = resolvePersistedMtMcIdentityId(identityId, 'db:getMeshcoreMessages');
      const offlineIdentityId = offlineIdentityIdForMtMcProtocol('meshcore');
      const identityMatch = mtMcIdentityMatchSql();
      const maxReceipt = maxQueryableChatReceiptMs();
      const order = `ORDER BY ${SQL_CHAT_RECEIPT_ORDER_MS} DESC, id DESC LIMIT @limit`;
      if (channelIdx != null) {
        const ch = typeof channelIdx === 'number' ? Math.trunc(channelIdx) : 0;
        const rows = db
          .prepareOnce(
            `SELECT * FROM meshcore_messages WHERE ${identityMatch} AND ${MESHCORE_MESSAGE_CHANNEL_SQL} = @channel ${order}`,
          )
          .all<Record<string, unknown>>({
            identity_id: identity,
            offline_identity_id: offlineIdentityId,
            channel: ch,
            limit: safeLimit,
            max_receipt: maxReceipt,
          });
        rows.reverse();
        return rows.map((row) => ({
          ...row,
          timestamp: effectiveMessageTimestampMs(Number(row.timestamp)),
        }));
      }
      const rows = db
        .prepareOnce(`SELECT * FROM meshcore_messages WHERE ${identityMatch} ${order}`)
        .all<Record<string, unknown>>({
          identity_id: identity,
          offline_identity_id: offlineIdentityId,
          limit: safeLimit,
          max_receipt: maxReceipt,
        });
      rows.reverse();
      return rows.map((row) => ({
        ...row,
        timestamp: effectiveMessageTimestampMs(Number(row.timestamp)),
      }));
    } catch (err) {
      finishDbIpcHandler('db:getMeshcoreMessages', err);
    }
  },
);

ipcMain.handle(
  'db:getMeshcoreMessagesForHydration',
  async (
    event,
    identityId: unknown,
    limits?: {
      globalLimit?: number;
      perChannelLimit?: number;
      roomLimit?: number;
    },
  ) => {
    try {
      assertIpcSender(event, 'db:getMeshcoreMessagesForHydration');
      const db = getDbForIpc('db:getMeshcoreMessagesForHydration');
      if (!db) return [];
      const identity = resolvePersistedMtMcIdentityId(
        identityId,
        'db:getMeshcoreMessagesForHydration',
      );
      const mod: unknown = process.env.VITEST
        ? await import('./meshcoreHydrationSelect')
        : await import(pathToFileURL(path.join(__dirname, 'identity-hydration.js')).href);
      if (
        typeof mod !== 'object' ||
        mod == null ||
        !('selectMeshcoreMessagesForHydration' in mod) ||
        typeof mod.selectMeshcoreMessagesForHydration !== 'function'
      ) {
        throw new Error(
          'db:getMeshcoreMessagesForHydration: missing selectMeshcoreMessagesForHydration',
        );
      }
      const { selectMeshcoreMessagesForHydration } = mod as {
        selectMeshcoreMessagesForHydration: (
          database: NonNullable<ReturnType<typeof getDbForIpc>>,
          identityId: string,
          loadLimits?: {
            globalLimit?: number;
            perChannelLimit?: number;
            roomLimit?: number;
          },
        ) => Record<string, unknown>[];
      };
      // Defaults match src/shared/meshcoreMessageHydration.ts (500 / 100 / 200).
      const rows = selectMeshcoreMessagesForHydration(db, identity, {
        globalLimit: clampQueryLimit(limits?.globalLimit, { default: 500, max: 10000 }),
        perChannelLimit: clampQueryLimit(limits?.perChannelLimit, { default: 100, max: 10000 }),
        roomLimit: clampQueryLimit(limits?.roomLimit, { default: 200, max: 10000 }),
      });
      return rows.map((row) => ({
        ...row,
        timestamp: effectiveMessageTimestampMs(Number(row.timestamp)),
      }));
    } catch (err) {
      finishDbIpcHandler('db:getMeshcoreMessagesForHydration', err);
    }
  },
);

/** Production ships `identity-hydration.js` beside index.js (out of measured budget). */
async function registerIdentityHydrationIpc(): Promise<void> {
  try {
    const mod = (
      process.env.VITEST
        ? await import('./identityHydrationSnapshot')
        : await import(pathToFileURL(path.join(__dirname, 'identity-hydration.js')).href)
    ) as {
      registerIdentityHydrationIpcHandlers: (deps: {
        ipcMain: typeof ipcMain;
        assertIpcSender: typeof assertIpcSender;
        getDbForIpc: typeof getDbForIpc;
        finishDbIpcHandler: typeof finishDbIpcHandler;
        wasDatabaseCreatedThisLaunch: typeof wasDatabaseCreatedThisLaunch;
      }) => void;
    };
    mod.registerIdentityHydrationIpcHandlers({
      ipcMain,
      assertIpcSender,
      getDbForIpc,
      finishDbIpcHandler,
      wasDatabaseCreatedThisLaunch,
    });
  } catch (err: unknown) {
    console.error(
      'mcL0131 [main] identity hydration IPC register failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
  }
}

ipcMain.handle(
  'db:searchMessages',
  (event, identityId: unknown, query: string, limit?: number, offset?: number) => {
    try {
      assertIpcSender(event, 'db:searchMessages');
      if (!getDbForIpc('db:searchMessages')) return [];
      if (typeof query !== 'string' || query.length > 500) return [];
      const identity = resolvePersistedMtMcIdentityId(identityId, 'db:searchMessages');
      const safeLimit = Math.min(Math.max(1, Math.floor(limit ?? 50)), 200);
      const safeOffset = Math.min(Math.max(0, Math.floor(offset ?? 0)), 100_000);
      return searchMessages(identity, query, safeLimit, safeOffset);
    } catch (err) {
      finishDbIpcHandler('db:searchMessages', err);
    }
  },
);

ipcMain.handle(
  'db:searchMeshcoreMessages',
  (event, identityId: unknown, query: string, limit?: number, offset?: number) => {
    try {
      assertIpcSender(event, 'db:searchMeshcoreMessages');
      if (!getDbForIpc('db:searchMeshcoreMessages')) return [];
      if (typeof query !== 'string' || query.length > 500) return [];
      const identity = resolvePersistedMtMcIdentityId(identityId, 'db:searchMeshcoreMessages');
      const safeLimit = Math.min(Math.max(1, Math.floor(limit ?? 50)), 200);
      const safeOffset = Math.min(Math.max(0, Math.floor(offset ?? 0)), 100_000);
      return searchMeshcoreMessages(identity, query, safeLimit, safeOffset);
    } catch (err) {
      finishDbIpcHandler('db:searchMeshcoreMessages', err);
    }
  },
);

ipcMain.handle('db:getMeshcoreContacts', (event, identityId: unknown) => {
  try {
    assertIpcSender(event, 'db:getMeshcoreContacts');
    const db = getDbForIpc('db:getMeshcoreContacts');
    if (!db) return [];
    const identity = resolvePersistedMtMcIdentityId(identityId, 'db:getMeshcoreContacts');
    return db.prepareOnce(`SELECT * FROM meshcore_contacts WHERE ${mtMcIdentityMatchSql()}`).all({
      identity_id: identity,
      offline_identity_id: offlineIdentityIdForMtMcProtocol('meshcore'),
    });
  } catch (err) {
    finishDbIpcHandler('db:getMeshcoreContacts', err);
  }
});

ipcMain.handle('db:saveMeshcoreMessage', (event, message) => {
  if (!validateIpcSender(event)) throw new Error('db:saveMeshcoreMessage: unauthorized sender');
  try {
    validateSaveMeshcoreMessage(message);
    const rowParams = buildMeshcoreMessageRowParams(message);
    const db = getDbForIpc('db:saveMeshcoreMessage');
    if (!db) return { changes: 0 };
    return persistMeshcoreMessage(db, rowParams);
  } catch (err) {
    finishDbIpcHandler('db:saveMeshcoreMessage', err);
  }
});

function saveMeshcoreMessagesBatchIpc(
  messages: unknown,
  channel: 'db:saveMeshcoreMessages' | 'db:saveMeshcoreMessagesSync',
): { ok: boolean; changes: number } {
  if (!Array.isArray(messages)) {
    throw new Error(`${channel}: messages must be an array`);
  }
  if (messages.length > MAX_SAVE_MESHCORE_MESSAGES_BATCH) {
    throw new Error(`${channel}: array exceeds ${MAX_SAVE_MESHCORE_MESSAGES_BATCH} rows`);
  }
  const db = getDbForIpc(channel);
  // A missing database is a failed save. A finished INSERT OR IGNORE is ok with changes 0.
  if (!db) return { ok: false, changes: 0 };
  const rowParams: Parameters<typeof persistMeshcoreMessagesBatch>[1] = [];
  for (const message of messages) {
    validateSaveMeshcoreMessage(message);
    rowParams.push(buildMeshcoreMessageRowParams(message));
  }
  const saved = persistMeshcoreMessagesBatch(db, rowParams);
  return { ok: true, changes: saved.changes };
}

ipcMain.handle('db:saveMeshcoreMessages', (event, messages) => {
  if (!validateIpcSender(event)) throw new Error('db:saveMeshcoreMessages: unauthorized sender');
  try {
    return saveMeshcoreMessagesBatchIpc(messages, 'db:saveMeshcoreMessages');
  } catch (err) {
    finishDbIpcHandler('db:saveMeshcoreMessages', err);
  }
});

/** Sync drain for renderer pagehide/beforeunload — one slice per call (≤200 rows). */
ipcMain.on('db:saveMeshcoreMessagesSync', (event, messages) => {
  if (!validateIpcSender(event)) {
    event.returnValue = { ok: false, changes: 0 };
    return;
  }
  try {
    const saved = saveMeshcoreMessagesBatchIpc(messages, 'db:saveMeshcoreMessagesSync');
    event.returnValue = { ok: saved.ok, changes: saved.changes };
  } catch (err) {
    console.warn(
      'mcL1569 [db:saveMeshcoreMessagesSync] ' +
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    event.returnValue = { ok: false, changes: 0 };
  }
});

ipcMain.handle(
  'db:deleteUnresolvedMeshcoreRoomMessage',
  (event, identityId: unknown, key: unknown) => {
    if (!validateIpcSender(event)) {
      throw new Error('db:deleteUnresolvedMeshcoreRoomMessage: unauthorized sender');
    }
    try {
      const db = getDbForIpc('db:deleteUnresolvedMeshcoreRoomMessage');
      if (!db) return { changes: 0 };
      if (key == null || typeof key !== 'object') {
        throw new Error('db:deleteUnresolvedMeshcoreRoomMessage: invalid key');
      }
      const rec = key as Record<string, unknown>;
      const roomServerId = rec.roomServerId;
      const timestamp = rec.timestamp;
      const payload = rec.payload;
      if (
        typeof roomServerId !== 'number' ||
        !Number.isInteger(roomServerId) ||
        roomServerId <= 0
      ) {
        throw new Error('db:deleteUnresolvedMeshcoreRoomMessage: invalid roomServerId');
      }
      if (typeof timestamp !== 'number' || !Number.isFinite(timestamp)) {
        throw new Error('db:deleteUnresolvedMeshcoreRoomMessage: invalid timestamp');
      }
      if (typeof payload !== 'string' || payload.length > MAX_PAYLOAD_LENGTH) {
        throw new Error('db:deleteUnresolvedMeshcoreRoomMessage: invalid payload');
      }
      const identity = resolvePersistedMtMcIdentityId(
        identityId,
        'db:deleteUnresolvedMeshcoreRoomMessage',
      );
      return deleteUnresolvedMeshcoreRoomMessageOn(db, identity, {
        roomServerId,
        timestamp,
        payload,
      });
    } catch (err) {
      finishDbIpcHandler('db:deleteUnresolvedMeshcoreRoomMessage', err);
    }
  },
);

ipcMain.handle('db:saveMeshcoreContact', (event, contact) => {
  if (!validateIpcSender(event)) throw new Error('db:saveMeshcoreContact: unauthorized sender');
  try {
    if (!getDbForIpc('db:saveMeshcoreContact')) return { changes: 0 };
    validateSaveMeshcoreContact(contact);
    // The renderer names the mesh profile: a contact without one would land in Home.
    const identity = resolvePersistedMtMcIdentityId(contact.identity_id, 'db:saveMeshcoreContact');
    if (contact.create_only === true) {
      const existing = getMeshcoreContactByIdOn(getDatabase(), identity, contact.node_id);
      const incomingKey = contact.public_key.toLowerCase();
      if (
        existing?.public_key &&
        /^[0-9a-f]{64}$/i.test(existing.public_key) &&
        existing.public_key.toLowerCase() !== incomingKey
      ) {
        throw new Error('db:saveMeshcoreContact: folded node id already has a different key');
      }
    }
    return saveMeshcoreContactsBatch(
      [meshcoreContactInputToUpsertParams(contact)],
      undefined,
      identity,
    );
  } catch (err) {
    finishDbIpcHandler('db:saveMeshcoreContact', err);
  }
});

ipcMain.handle(
  'db:saveMeshcoreContactsBatch',
  (event, contacts: unknown, radioSnapshotBefore: unknown, identityId: unknown) => {
    if (!validateIpcSender(event))
      throw new Error('db:saveMeshcoreContactsBatch: unauthorized sender');
    try {
      if (!getDbForIpc('db:saveMeshcoreContactsBatch')) return { changes: 0 };
      if (!Array.isArray(contacts)) {
        throw new Error('db:saveMeshcoreContactsBatch: contacts must be an array');
      }
      // The batch's mesh profile: rows default to it and the snapshot reset touches only it.
      const identity = resolvePersistedMtMcIdentityId(identityId, 'db:saveMeshcoreContactsBatch');
      if (
        radioSnapshotBefore !== undefined &&
        (typeof radioSnapshotBefore !== 'string' ||
          new Date(radioSnapshotBefore).toJSON() !== radioSnapshotBefore)
      ) {
        throw new Error('Invalid snapshot');
      }
      const rows: MeshcoreContactUpsertParams[] = [];
      for (let i = 0; i < contacts.length; i += MESHCORE_CONTACTS_BATCH_MAX) {
        const slice = contacts.slice(i, i + MESHCORE_CONTACTS_BATCH_MAX);
        for (const contact of slice) {
          validateSaveMeshcoreContact(contact);
          rows.push(meshcoreContactInputToUpsertParams(contact));
        }
      }
      return saveMeshcoreContactsBatch(rows, radioSnapshotBefore, identity);
    } catch (err) {
      finishDbIpcHandler('db:saveMeshcoreContactsBatch', err);
    }
  },
);

ipcMain.handle(
  'db:updateMeshcoreContactRfTransport',
  (
    event,
    identityId: unknown,
    nodeId: number,
    transportScope: unknown,
    transportReturn: unknown,
  ) => {
    if (!validateIpcSender(event))
      throw new Error('db:updateMeshcoreContactRfTransport: unauthorized sender');
    try {
      const db = getDbForIpc('db:updateMeshcoreContactRfTransport');
      if (!db) return { changes: 0 };
      const identity = resolvePersistedMtMcIdentityId(
        identityId,
        'db:updateMeshcoreContactRfTransport',
      );
      const id = safeNonNegativeInt(nodeId);
      const ts =
        transportScope != null &&
        typeof transportScope === 'number' &&
        Number.isFinite(transportScope)
          ? Math.trunc(transportScope) & 0xffff
          : null;
      const tr =
        transportReturn != null &&
        typeof transportReturn === 'number' &&
        Number.isFinite(transportReturn)
          ? Math.trunc(transportReturn) & 0xffff
          : null;
      updateMeshcoreContactRfTransportOn(db, identity, id, ts, tr);
    } catch (err) {
      finishDbIpcHandler('db:updateMeshcoreContactRfTransport', err);
    }
  },
);

ipcMain.handle(
  'db:updateMeshcoreContactNickname',
  (event, identityId: unknown, nodeId: number, nickname: string | null) => {
    if (!validateIpcSender(event))
      throw new Error('db:updateMeshcoreContactNickname: unauthorized sender');
    try {
      const db = getDbForIpc('db:updateMeshcoreContactNickname');
      if (!db) return { changes: 0 };
      const identity = resolvePersistedMtMcIdentityId(
        identityId,
        'db:updateMeshcoreContactNickname',
      );
      const id = safeNonNegativeInt(nodeId);
      if (nickname != null && (typeof nickname !== 'string' || nickname.length > MAX_NODE_STRING))
        throw new Error('db:updateMeshcoreContactNickname: invalid nickname');
      updateMeshcoreContactNicknameOn(db, identity, id, nickname ?? null);
    } catch (err) {
      finishDbIpcHandler('db:updateMeshcoreContactNickname', err);
    }
  },
);

ipcMain.handle(
  'db:updateMeshcoreContactFavorited',
  (
    event,
    identityId: unknown,
    nodeId: number,
    favorited: boolean,
    publicKeyHex?: string | null,
  ) => {
    if (!validateIpcSender(event))
      throw new Error('db:updateMeshcoreContactFavorited: unauthorized sender');
    try {
      const identity = resolvePersistedMtMcIdentityId(
        identityId,
        'db:updateMeshcoreContactFavorited',
      );
      const id = safeNonNegativeInt(nodeId);
      if (typeof favorited !== 'boolean') {
        throw new Error('db:updateMeshcoreContactFavorited: favorited must be a boolean');
      }
      if (publicKeyHex != null && typeof publicKeyHex !== 'string') {
        throw new Error('db:updateMeshcoreContactFavorited: publicKeyHex must be a string or null');
      }
      if (publicKeyHex != null && publicKeyHex.length > 128) {
        throw new Error('db:updateMeshcoreContactFavorited: publicKeyHex too long');
      }
      const db = getDbForIpc('db:updateMeshcoreContactFavorited');
      if (!db) return null;
      return updateMeshcoreContactFavoritedOn(db, identity, id, favorited, publicKeyHex);
    } catch (err) {
      finishDbIpcHandler('db:updateMeshcoreContactFavorited', err);
    }
  },
);

ipcMain.handle('meshcore:openJsonFile', async (event) => {
  assertIpcSender(event, 'meshcore:openJsonFile');
  try {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Import Contacts JSON',
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    const raw = await fs.promises.readFile(result.filePaths[0], 'utf-8');
    if (raw.length > 5 * 1024 * 1024) throw new Error('File too large (max 5 MB)');
    return raw;
  } catch (err) {
    console.error(
      'mcL0132 [IPC] meshcore:openJsonFile failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

ipcMain.handle('meshcom:openContactsImportFile', async (event) => {
  assertIpcSender(event, 'meshcom:openContactsImportFile');
  try {
    if (!mainWindow) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Import MeshCom Contacts',
      filters: [
        { name: 'JSON / CSV', extensions: ['json', 'csv'] },
        { name: 'JSON', extensions: ['json'] },
        { name: 'CSV', extensions: ['csv'] },
      ],
      properties: ['openFile'],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    const CONTACT_IMPORT_MAX_BYTES = 5 * 1024 * 1024;
    try {
      const buf = await readFileUpTo(result.filePaths[0], CONTACT_IMPORT_MAX_BYTES);
      return buf.toString('utf-8');
    } catch (err) {
      if (err instanceof Error && err.message === 'File too large') {
        throw new Error('File too large (max 5 MB)');
      }
      throw err;
    }
  } catch (err) {
    console.error(
      'mcL1515 [IPC] meshcom:openContactsImportFile failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    throw err;
  }
});

ipcMain.handle(
  'db:updateMeshcoreMessageSender',
  (event, messageId: number, senderId: number, senderName: string) => {
    if (!validateIpcSender(event))
      throw new Error('db:updateMeshcoreMessageSender: unauthorized sender');
    try {
      const id = messageId;
      const sid = senderId;
      if (!Number.isFinite(id) || id < 1) {
        throw new Error('db:updateMeshcoreMessageSender: invalid messageId');
      }
      if (!Number.isFinite(sid) || sid < 1) {
        throw new Error('db:updateMeshcoreMessageSender: invalid senderId');
      }
      const name = typeof senderName === 'string' ? senderName.trim().slice(0, 64) : '';
      if (!name) throw new Error('db:updateMeshcoreMessageSender: senderName required');
      const db = getDbForIpc('db:updateMeshcoreMessageSender');
      if (!db) return { changes: 0 };
      return db
        .prepareOnce(
          'UPDATE meshcore_messages SET sender_id = @sender_id, sender_name = @sender_name WHERE id = @id',
        )
        .run({ id, sender_id: sid, sender_name: name });
    } catch (err) {
      finishDbIpcHandler('db:updateMeshcoreMessageSender', err);
    }
  },
);

// ─── IPC: Drop a failed outbound row superseded by an automatic resend ─────
// Only `status = 'failed'` rows match, so a packet-id collision cannot delete delivered or
// inbound history.
ipcMain.handle(
  'db:deleteFailedOutboundMessage',
  (
    event,
    protocol: unknown,
    identityId: unknown,
    packetId: unknown,
  ): { changes: number } | undefined => {
    if (!validateIpcSender(event))
      throw new Error('db:deleteFailedOutboundMessage: unauthorized sender');
    try {
      if (protocol !== 'meshtastic' && protocol !== 'meshcore')
        throw new Error('db:deleteFailedOutboundMessage: invalid protocol');
      const identity = resolvePersistedMtMcIdentityId(identityId, 'db:deleteFailedOutboundMessage');
      const pid = safeNonNegativeInt(packetId);
      const db = getDbForIpc('db:deleteFailedOutboundMessage');
      if (!db) return { changes: 0 };
      if (protocol === 'meshtastic') {
        return deleteFailedMeshtasticOutboundOn(db, identity, pid);
      }
      return deleteFailedMeshcoreOutboundOn(db, identity, pid);
    } catch (err) {
      finishDbIpcHandler('db:deleteFailedOutboundMessage', err);
    }
  },
);

ipcMain.handle(
  'db:updateMeshcoreMessageStatus',
  (event, identityId: unknown, packetId: number, status: string) => {
    if (!validateIpcSender(event))
      throw new Error('db:updateMeshcoreMessageStatus: unauthorized sender');
    try {
      const db = getDbForIpc('db:updateMeshcoreMessageStatus');
      if (!db) return { changes: 0 };
      // Two profiles can hold the same packet id; only the sending profile's copy changes.
      const identity = resolvePersistedMtMcIdentityId(identityId, 'db:updateMeshcoreMessageStatus');
      const pid = packetId;
      if (!Number.isFinite(pid))
        throw new Error('db:updateMeshcoreMessageStatus: invalid packetId');
      if (typeof status !== 'string' || status.length > MAX_STATUS_STRING)
        throw new Error('db:updateMeshcoreMessageStatus: invalid status');
      return updateMeshcoreMessageStatusOn(db, identity, pid, status);
    } catch (err) {
      finishDbIpcHandler('db:updateMeshcoreMessageStatus', err);
    }
  },
);

ipcMain.handle(
  'db:updateMeshcoreMessageStatusByKey',
  (
    event,
    identityId: unknown,
    senderId: number,
    timestamp: number,
    channelIdx: number,
    payload: string,
    status: string,
  ) => {
    if (!validateIpcSender(event))
      throw new Error('db:updateMeshcoreMessageStatusByKey: unauthorized sender');
    try {
      const db = getDbForIpc('db:updateMeshcoreMessageStatusByKey');
      if (!db) return { changes: 0 };
      const identity = resolvePersistedMtMcIdentityId(
        identityId,
        'db:updateMeshcoreMessageStatusByKey',
      );
      const sid = senderId;
      const ts = timestamp;
      const ch = Math.trunc(channelIdx);
      if (!Number.isFinite(sid) || sid < 0)
        throw new Error('db:updateMeshcoreMessageStatusByKey: invalid senderId');
      if (!Number.isFinite(ts))
        throw new Error('db:updateMeshcoreMessageStatusByKey: invalid timestamp');
      if (!Number.isFinite(ch))
        throw new Error('db:updateMeshcoreMessageStatusByKey: invalid channelIdx');
      if (typeof payload !== 'string')
        throw new Error('db:updateMeshcoreMessageStatusByKey: payload must be a string');
      if (payload.length > MAX_PAYLOAD_LENGTH)
        throw new Error('db:updateMeshcoreMessageStatusByKey: payload too long');
      if (typeof status !== 'string' || status.length > MAX_STATUS_STRING)
        throw new Error('db:updateMeshcoreMessageStatusByKey: invalid status');
      return updateMeshcoreMessageStatusByKeyOn(
        db,
        identity,
        { senderId: sid, timestamp: ts, channelIdx: ch, payload },
        status,
      );
    } catch (err) {
      finishDbIpcHandler('db:updateMeshcoreMessageStatusByKey', err);
    }
  },
);

ipcMain.handle('db:deleteMeshcoreContact', (event, identityId: unknown, nodeId: number) => {
  if (!validateIpcSender(event)) throw new Error('db:deleteMeshcoreContact: unauthorized sender');
  try {
    const db = getDbForIpc('db:deleteMeshcoreContact');
    if (!db) return { changes: 0 };
    const identity = resolvePersistedMtMcIdentityId(identityId, 'db:deleteMeshcoreContact');
    const id = safeNonNegativeInt(nodeId);
    return deleteMeshcoreContactOn(db, identity, id);
  } catch (err) {
    finishDbIpcHandler('db:deleteMeshcoreContact', err);
  }
});

ipcMain.handle('db:clearMeshcoreMessages', (event, identityId: unknown) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  try {
    const db = getDbForIpc('db:clearMeshcoreMessages');
    if (!db) return { changes: 0 };
    const identity = resolvePersistedMtMcIdentityId(identityId, 'db:clearMeshcoreMessages');
    return db.prepareOnce(`DELETE FROM meshcore_messages WHERE ${mtMcIdentityMatchSql()}`).run({
      identity_id: identity,
      offline_identity_id: offlineIdentityIdForMtMcProtocol('meshcore'),
    });
  } catch (err) {
    finishDbIpcHandler('db:clearMeshcoreMessages', err);
  }
});

ipcMain.handle('db:getMeshcoreMessageChannels', (event) => {
  try {
    assertIpcSender(event, 'db:getMeshcoreMessageChannels');
    const db = getDbForIpc('db:getMeshcoreMessageChannels');
    if (!db) return [];
    return db
      .prepareOnce(
        `SELECT DISTINCT ${MESHCORE_MESSAGE_CHANNEL_SQL} AS channel FROM meshcore_messages ORDER BY channel`,
      )
      .all();
  } catch (err) {
    finishDbIpcHandler('db:getMeshcoreMessageChannels', err);
  }
});

ipcMain.handle(
  'db:clearMeshcoreMessagesByChannel',
  (event, channelIdx: number, radioNodeId: number, channelKey?: unknown, identityId?: unknown) => {
    if (!validateIpcSender(event)) {
      throw new Error('IPC sender validation failed');
    }
    try {
      const db = getDbForIpc('db:clearMeshcoreMessagesByChannel');
      if (!db) return { changes: 0 };
      const ch = safeMeshcoreChannelIndex(channelIdx);
      const radio = safeMeshcoreRadioNodeId(radioNodeId);
      const identity = resolvePersistedMtMcIdentityId(
        identityId,
        'db:clearMeshcoreMessagesByChannel',
      );
      const result =
        ch >= 0 && isChannelIdentityKey(channelKey)
          ? clearChannelMessagesByKey(db, 'meshcore', identity, ch, radio, channelKey)
          : clearMeshcoreMessagesByChannel(db, identity, ch, radio);
      console.debug(
        `[IPC] db:clearMeshcoreMessagesByChannel: deleted ${result.changes} messages from channel_idx ${ch} radio_node_id ${radio}`,
      );
      return result;
    } catch (err) {
      finishDbIpcHandler('db:clearMeshcoreMessagesByChannel', err);
    }
  },
);

ipcMain.handle(
  'db:clearMeshcoreDmMessages',
  (event, identityId: unknown, peerNodeId: unknown, ownNodeIds?: unknown) => {
    try {
      assertIpcSender(event, 'db:clearMeshcoreDmMessages');
      const db = getDbForIpc('db:clearMeshcoreDmMessages');
      if (!db) return { changes: 0 };
      const identity = resolvePersistedMtMcIdentityId(identityId, 'db:clearMeshcoreDmMessages');
      const peer = parseClearDmPeerNodeId(peerNodeId, 'db:clearMeshcoreDmMessages');
      const own = parseClearDmOwnNodeIds(ownNodeIds);
      const result = clearMeshcoreDmMessages(db, identity, peer, own);
      console.debug(
        `[IPC] db:clearMeshcoreDmMessages: deleted ${result.changes} messages for peer ${peer}`,
      );
      return result;
    } catch (err) {
      finishDbIpcHandler('db:clearMeshcoreDmMessages', err);
    }
  },
);

ipcMain.handle('db:clearMeshcoreContacts', (event, identityId: unknown) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  try {
    const db = getDbForIpc('db:clearMeshcoreContacts');
    if (!db) return { changes: 0 };
    const identity = resolvePersistedMtMcIdentityId(identityId, 'db:clearMeshcoreContacts');
    return db.prepareOnce(`DELETE FROM meshcore_contacts WHERE ${mtMcIdentityMatchSql()}`).run({
      identity_id: identity,
      offline_identity_id: offlineIdentityIdForMtMcProtocol('meshcore'),
    });
  } catch (err) {
    finishDbIpcHandler('db:clearMeshcoreContacts', err);
  }
});

// Clear All Local Data: every mesh profile's chat history for one protocol.
ipcMain.handle('db:clearAllProfilesChatHistory', (event, protocol: unknown) => {
  if (!validateIpcSender(event)) {
    throw new Error('db:clearAllProfilesChatHistory: unauthorized sender');
  }
  try {
    if (typeof protocol !== 'string' || !isMeshProtocol(protocol)) {
      throw new Error('db:clearAllProfilesChatHistory: invalid protocol');
    }
    const db = getDbForIpc('db:clearAllProfilesChatHistory');
    if (!db) return { changes: 0 };
    return clearAllProfilesChatHistoryOn(db, protocol);
  } catch (err) {
    finishDbIpcHandler('db:clearAllProfilesChatHistory', err);
  }
});

// Deletes only non-favorited Repeater-type contacts (contact_type = 2), leaving Chat and Room contacts intact.
ipcMain.handle('db:clearMeshcoreRepeaters', (event, identityId: unknown) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  try {
    const db = getDbForIpc('db:clearMeshcoreRepeaters');
    if (!db) return { changes: 0 };
    const identity = resolvePersistedMtMcIdentityId(identityId, 'db:clearMeshcoreRepeaters');
    return clearMeshcoreRepeatersOn(db, identity);
  } catch (err) {
    finishDbIpcHandler('db:clearMeshcoreRepeaters', err);
  }
});

// Deletes only non-favorited Room-type contacts (contact_type = 3), leaving Chat and Repeater contacts intact.
ipcMain.handle('db:clearMeshcoreRooms', (event, identityId: unknown) => {
  if (!validateIpcSender(event)) {
    throw new Error('IPC sender validation failed');
  }
  try {
    const db = getDbForIpc('db:clearMeshcoreRooms');
    if (!db) return { changes: 0 };
    const identity = resolvePersistedMtMcIdentityId(identityId, 'db:clearMeshcoreRooms');
    return clearMeshcoreRoomsOn(db, identity);
  } catch (err) {
    finishDbIpcHandler('db:clearMeshcoreRooms', err);
  }
});

// Marks one mesh profile's contacts as not on radio (on_radio = 0).
ipcMain.handle('db:markAllMeshcoreContactsOffRadio', (event, identityId: unknown) => {
  if (!validateIpcSender(event))
    throw new Error('db:markAllMeshcoreContactsOffRadio: unauthorized sender');
  try {
    const db = getDbForIpc('db:markAllMeshcoreContactsOffRadio');
    if (!db) return { changes: 0 };
    const identity = resolvePersistedMtMcIdentityId(
      identityId,
      'db:markAllMeshcoreContactsOffRadio',
    );
    return markAllMeshcoreContactsOffRadioOn(db, identity);
  } catch (err) {
    finishDbIpcHandler('db:markAllMeshcoreContactsOffRadio', err);
  }
});

// Returns count of contacts currently marked as on_radio = 1.
// Contacts on the radio for one mesh profile (other profiles' rows are other radios' tables).
ipcMain.handle('db:getMeshcoreContactCount', (event, identityId: unknown) => {
  try {
    assertIpcSender(event, 'db:getMeshcoreContactCount');
    const db = getDbForIpc('db:getMeshcoreContactCount');
    if (!db) return 0;
    const identity = resolvePersistedMtMcIdentityId(identityId, 'db:getMeshcoreContactCount');
    return countMeshcoreContactsOnRadioOn(db, identity);
  } catch (err) {
    finishDbIpcHandler('db:getMeshcoreContactCount', err);
  }
});

// Deletes one profile's contacts without pubkey, excluding chat stub nodes.
// Returns { deleted, excludedStubCount }.
ipcMain.handle('db:deleteMeshcoreContactsWithoutPubkey', (event, identityId: unknown) => {
  if (!validateIpcSender(event))
    throw new Error('db:deleteMeshcoreContactsWithoutPubkey: unauthorized sender');
  try {
    const db = getDbForIpc('db:deleteMeshcoreContactsWithoutPubkey');
    if (!db) return { changes: 0 };
    const identity = resolvePersistedMtMcIdentityId(
      identityId,
      'db:deleteMeshcoreContactsWithoutPubkey',
    );
    return deleteMeshcoreContactsWithoutPubkeyOn(
      db,
      identity,
      MESHCORE_CHAT_STUB_ID_MIN,
      MESHCORE_CHAT_STUB_ID_MAX,
    );
  } catch (err) {
    finishDbIpcHandler('db:deleteMeshcoreContactsWithoutPubkey', err);
  }
});

// Offloads one profile's contacts with pubkey from radio (sets on_radio = 0). Returns count offloaded.
ipcMain.handle('db:offloadAllMeshcoreContacts', (event, identityId: unknown) => {
  if (!validateIpcSender(event))
    throw new Error('db:offloadAllMeshcoreContacts: unauthorized sender');
  try {
    const db = getDbForIpc('db:offloadAllMeshcoreContacts');
    if (!db) return { changes: 0 };
    const identity = resolvePersistedMtMcIdentityId(identityId, 'db:offloadAllMeshcoreContacts');
    return offloadAllMeshcoreContactsOn(db, identity);
  } catch (err) {
    finishDbIpcHandler('db:offloadAllMeshcoreContacts', err);
  }
});

// Mark one profile's contact off-radio by public_key (CONTACT_DELETED push). Returns { changes }.
ipcMain.handle(
  'db:markMeshcoreContactOffRadio',
  (event, identityId: unknown, publicKeyHex: unknown) => {
    if (!validateIpcSender(event))
      throw new Error('db:markMeshcoreContactOffRadio: unauthorized sender');
    try {
      if (typeof publicKeyHex !== 'string' || !/^[0-9a-fA-F]{64}$/.test(publicKeyHex)) {
        throw new Error('db:markMeshcoreContactOffRadio: public_key must be 64 hex chars');
      }
      const db = getDbForIpc('db:markMeshcoreContactOffRadio');
      if (!db) return { changes: 0 };
      const identity = resolvePersistedMtMcIdentityId(identityId, 'db:markMeshcoreContactOffRadio');
      return markMeshcoreContactOffRadioOn(db, identity, publicKeyHex.toLowerCase());
    } catch (err) {
      return finishDbIpcReadHandler('db:markMeshcoreContactOffRadio', err, { changes: 0 });
    }
  },
);

// Get a single contact by node_id (returns on_radio status).
ipcMain.handle('db:getMeshcoreContactById', (event, identityId: unknown, nodeId: number) => {
  try {
    assertIpcSender(event, 'db:getMeshcoreContactById');
    const db = getDbForIpc('db:getMeshcoreContactById');
    if (!db) return null;
    // null asks for any profile's row (public-key lookups); otherwise one profile's row.
    const identity =
      identityId === null
        ? null
        : resolvePersistedMtMcIdentityId(identityId, 'db:getMeshcoreContactById');
    return getMeshcoreContactByIdOn(db, identity, safeNonNegativeInt(nodeId)) ?? null;
  } catch (err) {
    finishDbIpcHandler('db:getMeshcoreContactById', err);
  }
});

// ─── IPC: Contact groups ──────────────────────────────────────────────────────

ipcMain.handle('db:getContactGroups', (event, selfNodeId: number) => {
  try {
    assertIpcSender(event, 'db:getContactGroups');
    if (!getDbForIpc('db:getContactGroups')) return [];
    return getContactGroups(safeNonNegativeInt(selfNodeId));
  } catch (err) {
    finishDbIpcHandler('db:getContactGroups', err);
  }
});

ipcMain.handle('db:createContactGroup', (event, selfNodeId: number, name: string) => {
  if (!validateIpcSender(event)) throw new Error('db:createContactGroup: unauthorized sender');
  try {
    if (!getDbForIpc('db:createContactGroup')) return null;
    const id = safeNonNegativeInt(selfNodeId);
    if (typeof name !== 'string' || name.trim().length === 0)
      throw new Error('db:createContactGroup: name must be a non-empty string');
    if (name.length > MAX_GROUP_NAME) throw new Error('db:createContactGroup: name too long');
    return createContactGroup(id, name.trim());
  } catch (err) {
    finishDbIpcHandler('db:createContactGroup', err);
  }
});

ipcMain.handle('db:updateContactGroup', (event, groupId: number, name: string) => {
  if (!validateIpcSender(event)) throw new Error('db:updateContactGroup: unauthorized sender');
  try {
    if (!getDbForIpc('db:updateContactGroup')) return;
    const id = safeNonNegativeInt(groupId);
    if (typeof name !== 'string' || name.trim().length === 0)
      throw new Error('db:updateContactGroup: name must be a non-empty string');
    if (name.length > MAX_GROUP_NAME) throw new Error('db:updateContactGroup: name too long');
    updateContactGroup(id, name.trim());
  } catch (err) {
    finishDbIpcHandler('db:updateContactGroup', err);
  }
});

ipcMain.handle('db:deleteContactGroup', (event, groupId: number) => {
  if (!validateIpcSender(event)) throw new Error('db:deleteContactGroup: unauthorized sender');
  try {
    if (!getDbForIpc('db:deleteContactGroup')) return;
    deleteContactGroup(safeNonNegativeInt(groupId));
  } catch (err) {
    finishDbIpcHandler('db:deleteContactGroup', err);
  }
});

ipcMain.handle('db:addContactToGroup', (event, groupId: number, contactNodeId: number) => {
  if (!validateIpcSender(event)) throw new Error('db:addContactToGroup: unauthorized sender');
  try {
    if (!getDbForIpc('db:addContactToGroup')) return;
    addContactToGroup(safeNonNegativeInt(groupId), safeNonNegativeInt(contactNodeId));
  } catch (err) {
    finishDbIpcHandler('db:addContactToGroup', err);
  }
});

ipcMain.handle('db:removeContactFromGroup', (event, groupId: number, contactNodeId: number) => {
  if (!validateIpcSender(event)) throw new Error('db:removeContactFromGroup: unauthorized sender');
  try {
    if (!getDbForIpc('db:removeContactFromGroup')) return;
    removeContactFromGroup(safeNonNegativeInt(groupId), safeNonNegativeInt(contactNodeId));
  } catch (err) {
    finishDbIpcHandler('db:removeContactFromGroup', err);
  }
});

ipcMain.handle('db:getContactGroupMembers', (event, groupId: number) => {
  try {
    assertIpcSender(event, 'db:getContactGroupMembers');
    if (!getDbForIpc('db:getContactGroupMembers')) return [];
    return getContactGroupMembers(safeNonNegativeInt(groupId));
  } catch (err) {
    finishDbIpcHandler('db:getContactGroupMembers', err);
  }
});

ipcMain.handle(
  'db:updateMeshcoreContactAdvert',
  (
    event,
    identityId: unknown,
    nodeId: number,
    lastAdvert: number | null,
    advLat: number | null,
    advLon: number | null,
    advName?: string | null,
  ) => {
    if (!validateIpcSender(event))
      throw new Error('db:updateMeshcoreContactAdvert: unauthorized sender');
    try {
      const identity = resolvePersistedMtMcIdentityId(identityId, 'db:updateMeshcoreContactAdvert');
      const safeNodeId = safeNonNegativeInt(nodeId);
      if (advName != null && (typeof advName !== 'string' || advName.length > MAX_NODE_STRING)) {
        throw new Error('db:updateMeshcoreContactAdvert: invalid adv_name');
      }
      const db = getDbForIpc('db:updateMeshcoreContactAdvert');
      if (!db) return { changes: 0 };
      const coords = sanitizeMeshcoreAdvLatLonForDb(advLat, advLon);
      updateMeshcoreContactAdvertOn(
        db,
        identity,
        safeNodeId,
        sanitizeMeshcoreLastAdvertForDb(lastAdvert),
        coords.adv_lat,
        coords.adv_lon,
        advName === undefined ? undefined : (advName ?? null),
      );
    } catch (err) {
      console.error(
        'mcL0133 [IPC] db:updateMeshcoreContactAdvert error:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  },
);

ipcMain.handle(
  'db:forgetMeshcoreContactAdvert',
  (event, identityId: unknown, nodeId: number, opts?: { clearPosition?: boolean }) => {
    if (!validateIpcSender(event))
      throw new Error('db:forgetMeshcoreContactAdvert: unauthorized sender');
    try {
      const db = getDbForIpc('db:forgetMeshcoreContactAdvert');
      if (!db) return { changes: 0 };
      const identity = resolvePersistedMtMcIdentityId(identityId, 'db:forgetMeshcoreContactAdvert');
      return forgetMeshcoreContactAdvertOn(
        db,
        identity,
        safeNonNegativeInt(nodeId),
        opts?.clearPosition === true,
      );
    } catch (err) {
      console.error(
        'mcL0134 [IPC] db:forgetMeshcoreContactAdvert error:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  },
);

ipcMain.handle(
  'db:updateMeshcoreContactType',
  (event, identityId: unknown, nodeId: number, contactType: number) => {
    if (!validateIpcSender(event))
      throw new Error('db:updateMeshcoreContactType: unauthorized sender');
    try {
      const db = getDbForIpc('db:updateMeshcoreContactType');
      if (!db) return { changes: 0 };
      const identity = resolvePersistedMtMcIdentityId(identityId, 'db:updateMeshcoreContactType');
      updateMeshcoreContactTypeOn(
        db,
        identity,
        safeNonNegativeInt(nodeId),
        safeNonNegativeInt(contactType),
      );
    } catch (err) {
      console.error(
        'mcL0135 [IPC] db:updateMeshcoreContactType error:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  },
);

ipcMain.handle(
  'db:updateMeshcoreContactLastRf',
  (
    event,
    identityId: unknown,
    nodeId: number,
    lastSnr: number,
    lastRssi: number,
    hops?: number | null,
    timestamp?: number | null,
  ) => {
    if (!validateIpcSender(event))
      throw new Error('db:updateMeshcoreContactLastRf: unauthorized sender');
    try {
      const db = getDbForIpc('db:updateMeshcoreContactLastRf');
      if (!db) return { changes: 0 };
      const identity = resolvePersistedMtMcIdentityId(identityId, 'db:updateMeshcoreContactLastRf');
      const safeNodeId = safeNonNegativeInt(nodeId);
      if (typeof lastSnr !== 'number' || !Number.isFinite(lastSnr)) {
        throw new Error('db:updateMeshcoreContactLastRf: lastSnr must be a finite number');
      }
      if (typeof lastRssi !== 'number' || !Number.isFinite(lastRssi)) {
        throw new Error('db:updateMeshcoreContactLastRf: lastRssi must be a finite number');
      }
      updateMeshcoreContactLastRfOn(
        db,
        identity,
        safeNodeId,
        lastSnr,
        lastRssi,
        hops ?? null,
        sanitizeMeshcoreLastAdvertForDb(timestamp ?? null),
      );
    } catch (err) {
      console.error(
        'mcL0136 [IPC] db:updateMeshcoreContactLastRf error:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
      throw err;
    }
  },
);

// ─── IPC: Position history ────────────────────────────────────────
ipcMain.handle(
  'db:savePositionHistory',
  (event, nodeId: number, lat: number, lon: number, recordedAt: number, source: string) => {
    if (!validateIpcSender(event)) throw new Error('db:savePositionHistory: unauthorized sender');
    try {
      const db = getDbForIpc('db:savePositionHistory');
      if (!db) return { changes: 0 };
      const id = safeNonNegativeInt(nodeId);
      if (
        typeof lat !== 'number' ||
        !isFinite(lat) ||
        typeof lon !== 'number' ||
        !isFinite(lon) ||
        typeof recordedAt !== 'number' ||
        !isFinite(recordedAt)
      )
        return;
      const src = typeof source === 'string' ? source.slice(0, 16) : 'rf';
      db.prepareOnce(
        'INSERT INTO position_history (node_id, latitude, longitude, recorded_at, source) VALUES (?, ?, ?, ?, ?)',
      ).run(id, lat, lon, recordedAt, src);
    } catch (err) {
      finishDbIpcHandler('db:savePositionHistory', err);
    }
  },
);

ipcMain.handle('db:getPositionHistory', (event, sinceMs: number) => {
  try {
    assertIpcSender(event, 'db:getPositionHistory');
    const db = getDbForIpc('db:getPositionHistory');
    if (!db) return [];
    const since = typeof sinceMs === 'number' && isFinite(sinceMs) ? sinceMs : 0;
    return db
      .prepareOnce(
        'SELECT node_id, latitude, longitude, recorded_at, source FROM position_history WHERE recorded_at >= ? ORDER BY node_id, recorded_at',
      )
      .all(since);
  } catch (err) {
    return finishDbIpcReadHandler('db:getPositionHistory', err, []);
  }
});

ipcMain.handle('db:clearPositionHistory', (event) => {
  if (!validateIpcSender(event)) throw new Error('db:clearPositionHistory: unauthorized sender');
  try {
    const db = getDbForIpc('db:clearPositionHistory');
    if (!db) return { changes: 0 };
    return db.prepareOnce('DELETE FROM position_history').run();
  } catch (err) {
    finishDbIpcHandler('db:clearPositionHistory', err);
  }
});

// ─── MeshCore Path History ───────────────────────────────────────────────

ipcMain.handle(
  'db:saveMeshcoreHopHistory',
  (
    event,
    nodeId: number,
    timestamp: number,
    hops: number | null,
    snr: number | null,
    rssi: number | null,
  ) => {
    if (!validateIpcSender(event))
      throw new Error('db:saveMeshcoreHopHistory: unauthorized sender');
    try {
      if (!getDbForIpc('db:saveMeshcoreHopHistory')) return false;
      saveMeshcoreHopHistory(nodeId, timestamp, hops, snr, rssi);
      return true;
    } catch (err) {
      finishDbIpcHandler('db:saveMeshcoreHopHistory', err);
    }
  },
);

ipcMain.handle('db:getMeshcoreHopHistory', (event, nodeId: number) => {
  try {
    assertIpcSender(event, 'db:getMeshcoreHopHistory');
    if (!getDbForIpc('db:getMeshcoreHopHistory')) return [];
    return getMeshcoreHopHistory(nodeId);
  } catch (err) {
    finishDbIpcHandler('db:getMeshcoreHopHistory', err);
  }
});

ipcMain.handle('db:getAllMeshcoreHopHistory', (event) => {
  try {
    assertIpcSender(event, 'db:getAllMeshcoreHopHistory');
    if (!getDbForIpc('db:getAllMeshcoreHopHistory')) return [];
    return getAllMeshcoreHopHistoryRows();
  } catch (err) {
    finishDbIpcHandler('db:getAllMeshcoreHopHistory', err);
  }
});

ipcMain.handle(
  'db:saveMeshcoreTraceHistory',
  (
    event,
    nodeId: number,
    timestamp: number,
    pathLen: number | null,
    pathSnrs: number[],
    lastSnr: number | null,
    tag: number,
  ) => {
    if (!validateIpcSender(event))
      throw new Error('db:saveMeshcoreTraceHistory: unauthorized sender');
    try {
      if (!getDbForIpc('db:saveMeshcoreTraceHistory')) return false;
      saveMeshcoreTraceHistory(nodeId, timestamp, pathLen, pathSnrs, lastSnr, tag);
      return true;
    } catch (err) {
      finishDbIpcHandler('db:saveMeshcoreTraceHistory', err);
    }
  },
);

ipcMain.handle('db:getMeshcoreTraceHistory', (event, nodeId: number) => {
  try {
    assertIpcSender(event, 'db:getMeshcoreTraceHistory');
    if (!getDbForIpc('db:getMeshcoreTraceHistory')) return [];
    return getMeshcoreTraceHistory(nodeId);
  } catch (err) {
    finishDbIpcHandler('db:getMeshcoreTraceHistory', err);
  }
});

ipcMain.handle('db:pruneMeshcorePathHistory', (event, nodeId: number) => {
  if (!validateIpcSender(event))
    throw new Error('db:pruneMeshcorePathHistory: unauthorized sender');
  try {
    if (!getDbForIpc('db:pruneMeshcorePathHistory')) return false;
    pruneMeshcorePathHistory(nodeId);
    return true;
  } catch (err) {
    finishDbIpcHandler('db:pruneMeshcorePathHistory', err);
  }
});

ipcMain.handle(
  'db:upsertMeshcorePathHistory',
  (
    event,
    nodeId: number,
    pathHash: string,
    hopCount: number,
    pathBytes: number[],
    wasFloodDiscovery: boolean,
    routeWeight: number,
  ) => {
    if (!validateIpcSender(event))
      throw new Error('db:upsertMeshcorePathHistory: unauthorized sender');
    try {
      if (!getDbForIpc('db:upsertMeshcorePathHistory')) return false;
      upsertMeshcorePathHistory(
        nodeId,
        pathHash,
        hopCount,
        pathBytes,
        wasFloodDiscovery,
        routeWeight,
      );
      return true;
    } catch (err) {
      finishDbIpcHandler('db:upsertMeshcorePathHistory', err);
    }
  },
);

ipcMain.handle(
  'db:recordMeshcorePathOutcome',
  (event, nodeId: number, pathHash: string, success: boolean, tripTimeMs?: number) => {
    if (!validateIpcSender(event))
      throw new Error('db:recordMeshcorePathOutcome: unauthorized sender');
    try {
      if (!getDbForIpc('db:recordMeshcorePathOutcome')) return false;
      recordMeshcorePathOutcome(nodeId, pathHash, success, tripTimeMs);
      return true;
    } catch (err) {
      finishDbIpcHandler('db:recordMeshcorePathOutcome', err);
    }
  },
);

ipcMain.handle('db:getAllMeshcorePathHistory', (event) => {
  try {
    assertIpcSender(event, 'db:getAllMeshcorePathHistory');
    if (!getDbForIpc('db:getAllMeshcorePathHistory')) return [];
    return getAllMeshcorePathHistory();
  } catch (err) {
    finishDbIpcHandler('db:getAllMeshcorePathHistory', err);
  }
});

ipcMain.handle('db:getMeshcorePathHistory', (event, nodeId: number) => {
  try {
    assertIpcSender(event, 'db:getMeshcorePathHistory');
    if (!getDbForIpc('db:getMeshcorePathHistory')) return [];
    return getMeshcorePathHistory(nodeId);
  } catch (err) {
    finishDbIpcHandler('db:getMeshcorePathHistory', err);
  }
});

ipcMain.handle('db:deleteMeshcorePathHistoryForNode', (event, nodeId: number) => {
  if (!validateIpcSender(event))
    throw new Error('db:deleteMeshcorePathHistoryForNode: unauthorized sender');
  try {
    if (!getDbForIpc('db:deleteMeshcorePathHistoryForNode')) return false;
    deleteMeshcorePathHistoryForNode(nodeId);
    return true;
  } catch (err) {
    finishDbIpcHandler('db:deleteMeshcorePathHistoryForNode', err);
  }
});

ipcMain.handle('db:deleteAllMeshcorePathHistory', (event) => {
  if (!validateIpcSender(event))
    throw new Error('db:deleteAllMeshcorePathHistory: unauthorized sender');
  try {
    if (!getDbForIpc('db:deleteAllMeshcorePathHistory')) return false;
    deleteAllMeshcorePathHistory();
    return true;
  } catch (err) {
    finishDbIpcHandler('db:deleteAllMeshcorePathHistory', err);
  }
});

// MeshCore / Meshtastic / MeshCom TCP bridges: sibling `tcp-bridge.js` (loaded in whenReady).

// ─── Meshtastic HTTP bridge ─────────────────────────────────────────
const httpBridge = createMeshtasticHttpBridge({
  onData: (data) => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('http:data', data);
    }
  },
  onOversizedResponse: () => {
    console.error(
      'mcL0137 [IPC] http:connect: fromradio response exceeded size cap, disconnecting',
    );
  },
});

const CHAT_EXPORT_MAX_MESSAGES = 10_000;
/** Max Meshtastic HTTP toRadio payload (aligned with meshcore:tcp-write cap). */
const HTTP_WRITE_TO_RADIO_MAX_BYTES = 256 * 1024;
const MAX_HOST_LENGTH = 253;

function validateHttpHost(host: unknown): asserts host is string {
  if (typeof host !== 'string' || host.length === 0 || host.length > MAX_HOST_LENGTH) {
    throw new Error('Invalid host');
  }
  const normalized = normalizeValidatedHttpAuthority(host);
  if (!normalized) {
    throw new Error('Invalid host format');
  }
  const bareHost = parseConnectHostPort(normalized, 0).host;
  if (!isValidHttpHostname(bareHost)) {
    throw new Error('Invalid host format');
  }
}

ipcMain.handle('http:preflight', async (event, host: unknown, tls: unknown) => {
  if (!validateIpcSender(event)) throw new Error('http:preflight: unauthorized sender');
  validateHttpHost(host);
  if (typeof tls !== 'boolean') {
    throw new Error('Invalid tls');
  }
  await httpPreflight(host, tls);
});

ipcMain.handle('hostLink:probeHttpRtt', async (event, host: unknown, tls: unknown) => {
  assertIpcSender(event, 'hostLink:probeHttpRtt');
  validateHttpHost(host);
  if (typeof tls !== 'boolean') {
    throw new Error('Invalid tls');
  }
  return probeHttpRttMs(host, tls);
});

ipcMain.handle('hostLink:probeTcpRtt', async (event, host: unknown, port: unknown) => {
  assertIpcSender(event, 'hostLink:probeTcpRtt');
  validateHttpHost(host);
  if (!Number.isInteger(port) || (port as number) < 1 || (port as number) > 65535) {
    throw new Error('Invalid port');
  }
  return probeTcpRttMs(host, port as number);
});

ipcMain.handle('hostLink:getSessionMeter', (event, protocol: unknown) => {
  assertIpcSender(event, 'hostLink:getSessionMeter');
  if (protocol !== 'meshtastic' && protocol !== 'meshcore' && protocol !== 'meshcom') {
    throw new Error('Invalid protocol');
  }
  return snapshotLiveSessionMeter(protocol);
});

ipcMain.handle('http:connect', async (event, host: unknown, tls: unknown) => {
  if (!validateIpcSender(event)) throw new Error('http:connect: unauthorized sender');
  validateHttpHost(host);
  if (typeof tls !== 'boolean') {
    throw new Error('Invalid tls');
  }
  const authority = await httpBridge.connect(host, tls);
  if (authority) {
    logDeviceConnection(
      `transport=http stack=meshtastic host=${sanitizeLogMessage(authority)} tls=${tls}`,
      'meshtastic',
    );
  }
});

function normalizeHttpWritePayload(data: unknown): Uint8Array {
  if (data instanceof Uint8Array) {
    if (data.length > HTTP_WRITE_TO_RADIO_MAX_BYTES) {
      throw new Error(
        `http:write: invalid or oversized payload (max ${HTTP_WRITE_TO_RADIO_MAX_BYTES} bytes)`,
      );
    }
    return data;
  }
  if (ArrayBuffer.isView(data)) {
    const view = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (view.length > HTTP_WRITE_TO_RADIO_MAX_BYTES) {
      throw new Error(
        `http:write: invalid or oversized payload (max ${HTTP_WRITE_TO_RADIO_MAX_BYTES} bytes)`,
      );
    }
    return view;
  }
  if (!Array.isArray(data) || data.length > HTTP_WRITE_TO_RADIO_MAX_BYTES) {
    throw new Error(
      `http:write: invalid or oversized payload (max ${HTTP_WRITE_TO_RADIO_MAX_BYTES} bytes)`,
    );
  }
  if (!data.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) {
    throw new Error('http:write: byte values must be integers 0-255');
  }
  return new Uint8Array(data);
}

ipcMain.handle('http:write', async (event, data: unknown) => {
  assertIpcSender(event, 'http:write');
  const bytes = normalizeHttpWritePayload(data);
  await httpBridge.write(bytes);
});

ipcMain.handle('http:disconnect', (event) => {
  assertIpcSender(event, 'http:disconnect');
  if (httpBridge.disconnect()) {
    console.debug('[IPC] http:disconnect');
  }
});

registerTakIpcHandlers({
  idleTakStatus: IDLE_TAK_STATUS,
  ensureTakServerManager,
  getTakServerManager: () => takServerManager,
  validateTakSettings,
});

registerDeviceBackupHandlers(ipcMain);

registerReticulumIpcHandlers({
  idleStatus: IDLE_RETICULUM_STATUS,
  ensureManager: ensureReticulumSidecarManager,
  getManager: () => reticulumSidecarManager,
  getMainWindow: () => mainWindow,
});
// Production ships `quantlinks-handlers.js` beside index.js (out of measured budget).
void (async () => {
  const module: QuantlinksIntegrationModule =
    process.env.VITEST === 'true'
      ? await import('./ipc/quantlinks-handlers')
      : ((await import(
          pathToFileURL(path.join(__dirname, 'quantlinks-handlers.js')).href
        )) as QuantlinksIntegrationModule);
  quantlinksIntegrationModule = module;
  module.registerQuantlinksIpcHandlers({
    ipcMain,
    getMainWindow: () => mainWindow,
    assertIpcSender,
  });
})().catch((err: unknown) => {
  console.debug(
    '[main] Quantlinks integration failed to load (ignored):',
    err instanceof Error ? err.message : err,
  ); // log-injection-ok internal optional integration
});
registerRrcDbIpcHandlers({ ipcMain });
registerReticulumIdentityIpcHandlers({ ipcMain });

// ─── App lifecycle ─────────────────────────────────────────────────
/** Pending lxm:// URL until mainWindow is ready (cold start / race). */
let pendingOpenUrl: string | null = null;

function forwardOpenUrlToRenderer(url: string): void {
  const trimmed = url.trim();
  if (!trimmed) return;
  if (!isForwardableMeshClientOpenUrl(trimmed)) {
    console.debug('[main] ignoring non-mesh open URL:', sanitizeLogMessage(trimmed.slice(0, 120)));
    return;
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('mesh-client:openUrl', trimmed);
    return;
  }
  pendingOpenUrl = trimmed;
}

function flushPendingOpenUrl(): void {
  if (!pendingOpenUrl || !mainWindow || mainWindow.isDestroyed()) return;
  const url = pendingOpenUrl;
  pendingOpenUrl = null;
  mainWindow.webContents.send('mesh-client:openUrl', url);
}

// macOS: custom protocol open-url (must register before ready).
app.on('open-url', (event, url) => {
  event.preventDefault();
  forwardOpenUrlToRenderer(url);
});

// ─── Second-instance handler ────────────────────────────────────────
// Registered here (before whenReady) so it's ready before any second
// instance can send its data.
app.on('second-instance', (_event, argv) => {
  const url = findLxmUrlInArgv(argv);
  if (url) forwardOpenUrlToRenderer(url);
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.on('child-process-gone', (_event, details) => {
  console.error(
    'mcL0138 [main] child-process-gone:',
    sanitizeLogMessage(
      `${details.type} ${details.reason ?? ''} exit=${String(details.exitCode ?? 'n/a')}`,
    ),
  );
});

async function registerMeshcomDbIpcWithFallback(): Promise<void> {
  // Production ships `meshcom-db-handlers.js` beside index.js (out of measured budget).
  try {
    const meshcomDbMod = (
      process.env.VITEST
        ? await import('./ipc/meshcom-db-handlers')
        : await import(pathToFileURL(path.join(__dirname, 'meshcom-db-handlers.js')).href)
    ) as {
      registerMeshcomDbIpcHandlers: (deps: MeshcomDbIpcDeps) => void;
    };
    // Main's guard + DB lifecycle: sibling must not ship its own session:clearData or dbClosed.
    meshcomDbMod.registerMeshcomDbIpcHandlers({
      ipcMain,
      assertIpcSender,
      getDbForIpc,
      finishDbIpcHandler,
    });
  } catch (err: unknown) {
    console.error(
      'mcL0143 [main] meshcom-db IPC registration failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    const meshcomDbFallbackMod = (
      process.env.VITEST
        ? await import('./ipc/meshcom-db-handlers-fallback')
        : await import(pathToFileURL(path.join(__dirname, 'meshcom-db-handlers-fallback.js')).href)
    ) as {
      registerMeshcomDbIpcFallbackHandlers: (deps: {
        ipcMain: typeof ipcMain;
        assertIpcSender: typeof assertIpcSender;
      }) => void;
    };
    meshcomDbFallbackMod.registerMeshcomDbIpcFallbackHandlers({ ipcMain, assertIpcSender });
  }
}

async function registerReticulumDbIpcWithFallback(): Promise<void> {
  // Production ships `reticulum-db-handlers.js` beside index.js (out of measured budget).
  try {
    const reticulumDbMod = (
      process.env.VITEST
        ? await import('./ipc/reticulum-db-handlers')
        : await import(pathToFileURL(path.join(__dirname, 'reticulum-db-handlers.js')).href)
    ) as {
      registerReticulumDbIpcHandlers: (deps: {
        ipcMain: typeof ipcMain;
        assertIpcSender: typeof assertIpcSender;
        getDbForIpc: typeof getDbForIpc;
        finishDbIpcHandler: typeof finishDbIpcHandler;
      }) => void;
    };
    // Main's guard + DB lifecycle: sibling must not ship its own session:clearData or dbClosed.
    reticulumDbMod.registerReticulumDbIpcHandlers({
      ipcMain,
      assertIpcSender,
      getDbForIpc,
      finishDbIpcHandler,
    });
  } catch (err: unknown) {
    console.error(
      'mcL1554 [main] reticulum-db IPC registration failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    const reticulumDbFallbackMod = (
      process.env.VITEST
        ? await import('./ipc/reticulum-db-handlers-fallback')
        : await import(
            pathToFileURL(path.join(__dirname, 'reticulum-db-handlers-fallback.js')).href
          )
    ) as {
      registerReticulumDbIpcFallbackHandlers: (deps: {
        ipcMain: typeof ipcMain;
        assertIpcSender: typeof assertIpcSender;
      }) => void;
    };
    reticulumDbFallbackMod.registerReticulumDbIpcFallbackHandlers({ ipcMain, assertIpcSender });
  }
}

let disposeLocalApiIpc: (() => void) | null = null;

app.on('before-quit', () => {
  disposeLocalApiIpc?.();
  disposeLocalApiIpc = null;
});

async function registerLocalApiIpcWithFallback(): Promise<void> {
  try {
    const mod = (
      process.env.VITEST
        ? await import('./ipc/local-api-handlers')
        : await import(pathToFileURL(path.join(__dirname, 'local-api-handlers.js')).href)
    ) as {
      registerLocalApiIpcHandlers: (deps: {
        ipcMain: typeof ipcMain;
        assertIpcSender: typeof assertIpcSender;
        validateIpcSender: typeof validateIpcSender;
        getDatabase: typeof getDatabase;
        secureSecrets: typeof secureSecretStore;
        getMainWindow: () => BrowserWindow | null;
        getAppVersion: () => string;
        isRadioConnected: () => boolean;
      }) => () => void;
    };
    disposeLocalApiIpc = mod.registerLocalApiIpcHandlers({
      ipcMain,
      assertIpcSender,
      validateIpcSender,
      getDatabase,
      secureSecrets: secureSecretStore,
      getMainWindow: () => mainWindow,
      getAppVersion: () => app.getVersion(),
      isRadioConnected: () => {
        const retStatus = reticulumSidecarManager?.getStatus();
        return meshtasticDeviceConnected || meshcoreDeviceConnected || Boolean(retStatus?.running);
      },
    });
  } catch (err: unknown) {
    console.error(
      'mcL1524 [main] local-api IPC registration failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
  }
}

async function registerMeshProfileIpcWithFallback(): Promise<void> {
  try {
    const mod = (
      process.env.VITEST
        ? await import('./ipc/mesh-profile-handlers')
        : await import(pathToFileURL(path.join(__dirname, 'mesh-profile-handlers.js')).href)
    ) as {
      registerMeshProfileHandlers: (deps: {
        ipcMain: typeof ipcMain;
        assertIpcSender: (event: unknown, channel: string) => void;
        getDatabase: typeof getDatabase;
        finishDbIpcHandler: typeof finishDbIpcHandler;
      }) => void;
    };
    mod.registerMeshProfileHandlers({
      ipcMain,
      assertIpcSender: (event, channel) => {
        assertIpcSender(event as Parameters<typeof assertIpcSender>[0], channel);
      },
      getDatabase,
      finishDbIpcHandler,
    });
  } catch (err: unknown) {
    console.error(
      'mcL1532 [main] mesh-profile IPC registration failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
  }
}

async function registerWardriveIpcWithFallback(): Promise<void> {
  try {
    const mod = (
      process.env.VITEST
        ? await import('./ipc/wardrive-handlers')
        : await import(pathToFileURL(path.join(__dirname, 'wardrive-handlers.js')).href)
    ) as {
      registerWardriveHandlers: (
        ipc: typeof ipcMain,
        deps: {
          getDatabase: () => ReturnType<typeof getDatabase>;
          getMainWindow: () => BrowserWindow | null;
          assertIpcSender: typeof assertIpcSender;
        },
      ) => void;
    };
    mod.registerWardriveHandlers(ipcMain, {
      getDatabase: () => {
        const db = getDbForIpc('wardrive:start');
        if (!db) throw new Error('Database not ready');
        return db;
      },
      getMainWindow: () => mainWindow,
      // Main's guard: the sibling bundle's own copy would miss the session:clearData fence.
      assertIpcSender,
    });
  } catch (err: unknown) {
    console.error(
      'mcL1531 [main] wardrive IPC registration failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    const fallbackMod = (
      process.env.VITEST
        ? await import('./ipc/wardrive-handlers-fallback')
        : await import(pathToFileURL(path.join(__dirname, 'wardrive-handlers-fallback.js')).href)
    ) as {
      registerWardriveIpcFallbackHandlers: (deps: {
        ipcMain: typeof ipcMain;
        assertIpcSender: typeof assertIpcSender;
      }) => void;
    };
    fallbackMod.registerWardriveIpcFallbackHandlers({ ipcMain, assertIpcSender });
  }
}
async function registerTeamRosterIpcWithFallback(): Promise<void> {
  // Production ships `team-roster-handlers.js` beside index.js (out of measured budget).
  try {
    const mod = (
      process.env.VITEST
        ? await import('./ipc/team-roster-handlers')
        : await import(pathToFileURL(path.join(__dirname, 'team-roster-handlers.js')).href)
    ) as {
      registerTeamRosterIpcHandlers: (deps: {
        ipcMain: typeof ipcMain;
        assertIpcSender: typeof assertIpcSender;
        getDatabase: typeof getDatabase;
      }) => void;
    };
    mod.registerTeamRosterIpcHandlers({ ipcMain, assertIpcSender, getDatabase });
  } catch (err: unknown) {
    console.error(
      'mcL0141 [main] team-roster IPC registration failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    const fallbackMod = (
      process.env.VITEST
        ? await import('./ipc/team-roster-handlers-fallback')
        : await import(pathToFileURL(path.join(__dirname, 'team-roster-handlers-fallback.js')).href)
    ) as {
      registerTeamRosterIpcFallbackHandlers: (deps: {
        ipcMain: typeof ipcMain;
        assertIpcSender: typeof assertIpcSender;
      }) => void;
    };
    fallbackMod.registerTeamRosterIpcFallbackHandlers({ ipcMain, assertIpcSender });
  }
}

async function registerBeaconIpc(): Promise<void> {
  // Production ships `beacon-handlers.js` beside index.js (out of measured budget). No fallback:
  // if it fails to load, beacon invokes reject and the regional map shows its error state.
  try {
    const mod = (
      process.env.VITEST
        ? await import('./ipc/beacon-handlers')
        : await import(pathToFileURL(path.join(__dirname, 'beacon-handlers.js')).href)
    ) as {
      registerBeaconIpcHandlers: (deps: {
        ipcMain: typeof ipcMain;
        assertIpcSender: typeof assertIpcSender;
      }) => void;
    };
    mod.registerBeaconIpcHandlers({ ipcMain, assertIpcSender });
  } catch (err: unknown) {
    console.error(
      'mcL1549 [main] beacon IPC registration failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
  }
}

/**
 * Connection troubleshooter preflight (read-only probes). Ships as sibling
 * `connection-preflight-handlers.js`. A load failure only disables the on-demand probes;
 * the renderer reports the preflight as unavailable and the inline causes still show.
 */
async function registerConnectionPreflightIpc(): Promise<void> {
  try {
    const mod = (
      process.env.VITEST
        ? await import('./ipc/connection-preflight-handlers')
        : await import(pathToFileURL(path.join(__dirname, 'connection-preflight-handlers.js')).href)
    ) as {
      registerConnectionPreflightIpcHandlers: (deps: {
        ipcMain: typeof ipcMain;
        assertIpcSender: typeof assertIpcSender;
        probeBleAdapter: () => Promise<{ ok: boolean; code: string }>;
      }) => void;
    };
    mod.registerConnectionPreflightIpcHandlers({
      ipcMain,
      assertIpcSender,
      probeBleAdapter: () => gattSidecarProxy.adapterAvailability(),
    });
  } catch (err: unknown) {
    console.error(
      'mcL1573 [main] connection preflight IPC registration failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
  }
}

/**
 * Panel pop-out windows (map, chat, rooms, RRC, Nomad). Ships as sibling
 * `satellite-panel-handlers.js` so the handlers stay out of measured `index.js`.
 */
async function registerSatellitePanelWindows(deps: {
  getMainWindow: () => BrowserWindow | null;
  preloadPath: string;
  iconPath?: string;
  statePath: string;
  allowDevServer: boolean;
  openExternal: (currentUrl: string, targetUrl: string) => boolean;
  validateIpcSender: typeof validateIpcSender;
}): Promise<void> {
  try {
    const mod = (
      process.env.VITEST
        ? await import('./ipc/satellite-panel-handlers')
        : await import(pathToFileURL(path.join(__dirname, 'satellite-panel-handlers.js')).href)
    ) as {
      registerSatellitePanelHandlers: (windowDeps: typeof deps) => void;
    };
    mod.registerSatellitePanelHandlers(deps);
  } catch (err: unknown) {
    console.error(
      'mcL1616 [satellite-panel] register failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
  }
}

/**
 * Renderer heap snapshot (Support memory card). Ships as sibling `heap-snapshot-handlers.js`.
 * A load failure only disables the capture button; the invoke rejects and Support shows it.
 */
async function registerHeapSnapshotIpc(): Promise<void> {
  try {
    const mod = (
      process.env.VITEST
        ? await import('./ipc/heap-snapshot-handlers')
        : await import(pathToFileURL(path.join(__dirname, 'heap-snapshot-handlers.js')).href)
    ) as {
      registerHeapSnapshotIpcHandlers: (deps: {
        ipcMain: typeof ipcMain;
        assertIpcSender: typeof assertIpcSender;
        getUserDataPath: () => string;
        getRendererMemoryBytes: (webContents: Electron.WebContents) => number | undefined;
        showItemInFolder: (fullPath: string) => void;
        onCaptureComplete?: (rendererPid: number) => void;
      }) => void;
    };
    mod.registerHeapSnapshotIpcHandlers({
      ipcMain,
      assertIpcSender,
      getUserDataPath: () => app.getPath('userData'),
      getRendererMemoryBytes: (webContents) =>
        rendererProcessMemoryBytes(app.getAppMetrics(), webContents.getOSProcessId()),
      showItemInFolder: (fullPath) => {
        shell.showItemInFolder(fullPath);
      },
      onCaptureComplete: (rendererPid) => {
        rendererMemoryAutoSampler?.noteSnapshot(rendererPid);
      },
    });
  } catch (err: unknown) {
    console.error(
      'mcL1578 [main] heap snapshot IPC registration failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
  }
}

/**
 * Storage-cleanup scan/delete IPC. Ships as sibling `app-data-cleanup-handlers.js` to stay out
 * of the measured main bundle.
 */
async function clearRrcHubAuditForCleanup(): Promise<CleanupProgress | undefined> {
  const storageDir = path.join(app.getPath('userData'), 'reticulum', 'storage');
  const auditPath = path.join(storageDir, 'rrc_hub_audit.json');
  let size = 0;
  try {
    const stat = await fs.promises.lstat(auditPath);
    if (stat.isFile() && !stat.isSymbolicLink()) size = stat.size;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { bytesFreed: 0, itemsRemoved: 0, failedCount: 0 };
    }
    throw err;
  }
  const manager = reticulumSidecarManager;
  const status = manager?.getStatus();
  if (manager && (status?.running === true || status?.processRunning === true)) {
    const result = (await manager.proxyDelete('/api/v1/rrc/hub/audit')) as {
      ok?: boolean;
      error?: string;
    };
    if (!result?.ok) throw new Error(result?.error ?? 'RRC hub audit clear failed');
  } else {
    await fs.promises.rm(auditPath, { force: true });
  }
  return { bytesFreed: size, itemsRemoved: size > 0 ? 1 : 0, failedCount: 0 };
}

async function registerAppDataCleanupIpc(): Promise<void> {
  try {
    const mod = (
      process.env.VITEST
        ? await import('./ipc/app-data-cleanup-handlers')
        : await import(pathToFileURL(path.join(__dirname, 'app-data-cleanup-handlers.js')).href)
    ) as {
      registerAppDataCleanupIpcHandlers: (deps: {
        ipcMain: typeof ipcMain;
        assertIpcSender: typeof assertIpcSender;
        cleanup: AppDataCleanupDeps;
      }) => void;
    };
    mod.registerAppDataCleanupIpcHandlers({
      ipcMain,
      assertIpcSender,
      cleanup: {
        getUserDataPath: () => app.getPath('userData'),
        getCrashDumpsPath: () => app.getPath('crashDumps'),
        getBrowserSession: () =>
          mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.session : null,
        getAppPath: () => app.getAppPath(),
        getResourcesPath: () => process.resourcesPath,
        isPackaged: () => app.isPackaged,
        stopAiHelpers: stopAiForCleanup,
        notifyAiChanged: notifyAiStatusForCleanup,
        clearElevationCache: clearRegisteredElevationCache,
        clearMecpAuditLog: clearMecpReceivedLog,
        clearRrcHubAuditLog: clearRrcHubAuditForCleanup,
      },
    });
  } catch (err: unknown) {
    console.error(
      'mcL1640 [main] app data cleanup IPC registration failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
  }
}

async function registerReachCheckIpc(): Promise<void> {
  // Production ships `reach-check-handlers.js` beside index.js (out of measured budget). No fallback:
  // if it fails to load, renderer invokes reject and the reach check reports the server unreachable.
  try {
    const mod = (
      process.env.VITEST
        ? await import('./ipc/reach-check-handlers')
        : await import(pathToFileURL(path.join(__dirname, 'reach-check-handlers.js')).href)
    ) as {
      registerReachCheckIpcHandlers: (deps: {
        ipcMain: typeof ipcMain;
        assertIpcSender: typeof assertIpcSender;
        isPackaged: boolean;
      }) => void;
    };
    mod.registerReachCheckIpcHandlers({ ipcMain, assertIpcSender, isPackaged: app.isPackaged });
  } catch (err: unknown) {
    console.error(
      'mcL1548 [main] reach check IPC registration failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
  }
}

async function registerEnvironmentTelemetryIpcWithFallback(): Promise<void> {
  // Production ships `environment-telemetry-handlers.js` beside index.js (out of measured budget).
  try {
    const envTelMod = (
      process.env.VITEST
        ? await import('./ipc/environment-telemetry-handlers')
        : await import(
            pathToFileURL(path.join(__dirname, 'environment-telemetry-handlers.js')).href
          )
    ) as {
      registerEnvironmentTelemetryIpcHandlers: (
        deps: EnvironmentTelemetryIpcDeps,
      ) => EnvironmentTelemetryIpcHandles;
    };
    // Main's guard + DB lifecycle: sibling must not bundle its own SQLite singleton.
    wadameshSessionsRef = envTelMod.registerEnvironmentTelemetryIpcHandlers({
      ipcMain,
      assertIpcSender,
      getDbForIpc,
      finishDbIpcHandler,
      finishDbIpcReadHandler,
    });
  } catch (err: unknown) {
    console.error(
      'mcL0142 [main] environment-telemetry IPC registration failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    const envTelFallbackMod = (
      process.env.VITEST
        ? await import('./ipc/environment-telemetry-handlers-fallback')
        : await import(
            pathToFileURL(path.join(__dirname, 'environment-telemetry-handlers-fallback.js')).href
          )
    ) as {
      registerEnvironmentTelemetryIpcFallbackHandlers: (deps: {
        ipcMain: typeof ipcMain;
        assertIpcSender: typeof assertIpcSender;
      }) => EnvironmentTelemetryIpcHandles;
    };
    wadameshSessionsRef = envTelFallbackMod.registerEnvironmentTelemetryIpcFallbackHandlers({
      ipcMain,
      assertIpcSender,
    });
  }
}

function registerLxmProtocolClient(): string | null | undefined {
  // Register lxm:// deep links (dev + packaged). OS-specific: argv in defaultApp.
  if (process.defaultApp) {
    if (process.argv.length >= 2) {
      app.setAsDefaultProtocolClient('lxm', process.execPath, [path.resolve(process.argv[1])]);
    }
  } else {
    app.setAsDefaultProtocolClient('lxm');
  }
  const coldStartUrl = findLxmUrlInArgv(process.argv);
  return coldStartUrl;
}

function loadVerboseLoggingSetting(): void {
  try {
    const verboseRow = getDatabase()
      .prepareOnce('SELECT value FROM app_settings WHERE key = ?')
      .get<{ value: string }>(VERBOSE_LOGGING_SETTING_KEY);
    if (verboseRow?.value === '1' || process.env.MESH_CLIENT_VERBOSE_LOG === '1') {
      setVerboseLoggingEnabled(true);
    } else {
      setVerboseLoggingEnabled(false);
    }
  } catch (e: unknown) {
    console.warn(
      'mcL0140 [main] verboseLogging setting load failed:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }
}

void app
  .whenReady()
  .then(async () => {
    try {
      initLogFile();
      // Verbose gate from env is already applied in initLogFile; DB override loaded after initDatabase.
      console.debug(`[Startup] runtime ${formatRuntimeLogTag()}`);
      try {
        console.debug('[main] crashDumps path:', sanitizeLogMessage(app.getPath('crashDumps')));
      } catch (e: unknown) {
        console.warn(
          'mcL0139 [main] crashDumps path unavailable:',
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
        );
      }

      initDatabase();
      loadVerboseLoggingSetting();
      await Promise.all([
        gattPairingIpcReady,
        registerIdentityHydrationIpc(),
        registerLocalApiIpcWithFallback(),
        registerMeshProfileIpcWithFallback(),
        registerTeamRosterIpcWithFallback(),
        registerWardriveIpcWithFallback(),
        registerEnvironmentTelemetryIpcWithFallback(),
        registerMeshcomDbIpcWithFallback(),
        registerReticulumDbIpcWithFallback(),
        registerReachCheckIpc(),
        registerConnectionPreflightIpc(),
        registerBeaconIpc(),
        registerHeapSnapshotIpc(),
        registerAppDataCleanupIpc(),
        (
          (process.env.VITEST
            ? import('./ipc/loadTcpBridge')
            : import(pathToFileURL(path.join(__dirname, 'loadTcpBridge.js')).href)) as Promise<{
            loadTcpBridge: (deps: {
              dirname: string;
              getMainWindow: () => BrowserWindow | null;
              validateHost: typeof validateHttpHost;
              assertIpcSender: typeof assertIpcSender;
            }) => Promise<((reason: string) => void) | null>;
          }>
        ).then(async (loadTcpBridgeMod) => {
          destroyRegisteredTcpBridgeSocketsRef = await loadTcpBridgeMod.loadTcpBridge({
            dirname: __dirname,
            getMainWindow: () => mainWindow,
            validateHost: validateHttpHost,
            assertIpcSender,
          });
        }),
        (
          (process.env.VITEST
            ? import('./ipc/loadMeshcomUdpBridge')
            : import(
                pathToFileURL(path.join(__dirname, 'loadMeshcomUdpBridge.js')).href
              )) as Promise<{
            loadMeshcomUdpBridge: (deps: {
              dirname: string;
              getMainWindow: () => BrowserWindow | null;
              validateHost: typeof validateHttpHost;
              assertIpcSender: typeof assertIpcSender;
            }) => Promise<((reason: string) => void) | null>;
          }>
        ).then(async (loadUdpBridgeMod) => {
          destroyRegisteredUdpBridgeSocketsRef = await loadUdpBridgeMod.loadMeshcomUdpBridge({
            dirname: __dirname,
            getMainWindow: () => mainWindow,
            validateHost: validateHttpHost,
            assertIpcSender,
          });
        }),
      ]);
      const coldStartUrl = registerLxmProtocolClient();
      if (coldStartUrl) pendingOpenUrl = coldStartUrl;
      registerIncidentIpcHandlers();
      registerScheduledBroadcastIpcHandlers();
      protocol.handle(
        RENDERER_SCHEME,
        createRendererOriginProtocolHandler({
          distRoot: path.join(__dirname, '../../dist/renderer'),
        }),
      );

      // Force the dock icon in development on macOS
      if (!app.isPackaged && process.platform === 'darwin') {
        const iconPath = path.join(
          __dirname,
          '../../resources/icons/mac/iconset/icon_256x256@1x.png',
        );
        app.dock?.setIcon(iconPath);
      }
      configureUpdaterRuntime({ getDatabase, assertIpcSender });
      initUpdater(() => mainWindow);
      // Window first — TAK restore is not required for first paint.
      createWindow();

      // Auto-restore TAK after window so sync FS/JSON does not delay createWindow.
      setImmediate(() => {
        const takSettingsPath = path.join(app.getPath('userData'), 'tak-settings.json');
        try {
          if (fs.existsSync(takSettingsPath)) {
            const raw: unknown = JSON.parse(fs.readFileSync(takSettingsPath, 'utf-8'));
            // Backfill autoStart for settings files saved before the field was added.
            if (
              raw != null &&
              typeof raw === 'object' &&
              typeof (raw as Record<string, unknown>).autoStart !== 'boolean'
            ) {
              (raw as Record<string, unknown>).autoStart = false;
            }
            const saved = raw;
            validateTakSettings(saved);
            if (saved.autoStart) {
              void ensureTakServerManager()
                .then((m) => m.start(saved))
                .catch((e: unknown) => {
                  console.error(
                    'mcL0144 [TAK] Auto-start failed:',
                    sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
                  );
                });
            }
          }
        } catch (e: unknown) {
          console.warn(
            'mcL0145 [TAK] Settings restore failed:',
            sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
          );
        }

        // Reconnect the remote TAK relay when it was saved with autoConnect. An unverified or
        // unencrypted relay is only started by hand, so a hand-edited settings file cannot make it
        // connect at launch.
        try {
          const remoteSettings = loadTakRemoteSettings();
          if (remoteSettings?.autoConnect && canAutoConnectTakRemote(remoteSettings)) {
            void ensureTakServerManager()
              .then((m) => m.startRemote(remoteSettings))
              .catch((e: unknown) => {
                console.error(
                  'mcL0146 [TAK] Remote relay auto-connect failed:',
                  sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
                );
              });
          }
        } catch (e: unknown) {
          console.warn(
            'mcL0147 [TAK] Remote relay settings restore failed:',
            sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
          );
        }
      });

      rendererHeartbeatWatchdog.startStallWatchdog(() => {
        const win = mainWindow;
        if (!win || win.isDestroyed()) return false;
        return win.isVisible() && !win.isMinimized();
      });

      const MAIN_PROCESS_HEALTH_LOG_INTERVAL_MS = 60 * 60 * 1000;
      const MAIN_PROCESS_HEALTH_UPTIME_THRESHOLD_SEC = 24 * 60 * 60;
      setInterval(() => {
        if (process.uptime() < MAIN_PROCESS_HEALTH_UPTIME_THRESHOLD_SEC) return;
        const uptimeSec = Math.floor(process.uptime());
        const mem = process.memoryUsage();
        console.debug(
          `[main] long-session health uptimeSec=${uptimeSec} rss=${mem.rss} heapUsed=${mem.heapUsed}`,
        );
      }, MAIN_PROCESS_HEALTH_LOG_INTERVAL_MS).unref();

      setupAppMenu();

      // ─── Power monitor: notify renderer on suspend/resume ──────────
      powerMonitor.on('suspend', () => {
        console.debug('[main] System suspending');
        rendererHeartbeatWatchdog.clearResumeWatchdog();
        mqttManager.handlePowerSuspend();
        meshtasticFeedPool.handlePowerSuspend();
        meshcoreMqttPool.handlePowerSuspend();
        meshcomMqttAdapter.handlePowerSuspend();
        mainWindow?.webContents.send('power:suspend');
      });
      powerMonitor.on('resume', () => {
        console.debug('[main] System resumed');
        rendererHeartbeatWatchdog.startResumeWatchdog(() => {
          const win = mainWindow;
          if (!win || win.isDestroyed()) return false;
          return win.isVisible() && !win.isMinimized();
        });
        mainWindow?.webContents.send('power:resume');
      });
    } catch (error) {
      if (isDatabaseSchemaUpgradeDeclinedError(error)) {
        console.debug(
          '[main] Schema upgrade declined; quitting without changing database:',
          sanitizeLogMessage(error.message),
        );
        app.quit();
        return;
      }
      console.error(
        'mcL0148 [main] Fatal startup error:',
        sanitizeLogMessage(error instanceof Error ? (error.stack ?? error.message) : String(error)),
      );
      const isNativeModuleError =
        error instanceof Error && (error as NodeJS.ErrnoException).code === 'ERR_DLOPEN_FAILED';
      const message = isDatabaseSchemaTooNewError(error)
        ? formatDatabaseSchemaTooNewMessage(error)
        : isNativeModuleError
          ? `A native module failed to load. This usually means the app needs to be rebuilt for this version of Electron.\n\nFix: run "pnpm install" in the project directory, then restart.\n\nDetails: ${error.message}`
          : `The application failed to start:\n\n${error instanceof Error ? error.message : String(error)}\n\nPlease report this issue.`;
      showFatalStartupError('Mesh-Client — Startup Error', message);
      app.quit();
      return;
    }

    app.on('activate', () => {
      showOrCreateMainWindow();
    });
  })
  .catch((error: unknown) => {
    console.error(
      'mcL0150 [main] app.whenReady failed:',
      sanitizeLogMessage(error instanceof Error ? (error.stack ?? error.message) : String(error)),
    );
    showFatalStartupError(
      'Mesh-Client — Startup Error',
      `The application failed to start:\n\n${error instanceof Error ? error.message : String(error)}\n\nPlease report this issue.`,
    );
    app.quit();
  });

function showOrCreateMainWindow(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  if (BrowserWindow.getAllWindows().length === 0) {
    try {
      createWindow();
    } catch (error) {
      console.error(
        'mcL0149 [main] Window creation error:',
        sanitizeLogMessage(error instanceof Error ? error.message : String(error)),
      );
    }
  }
}

app.on('before-quit', (event) => {
  rendererHeartbeatWatchdog.stopStallWatchdog();
  rendererHeartbeatWatchdog.clearResumeWatchdog();

  if (shutdownDone) {
    return;
  }

  // Latch before async teardown so late gatt:to-radio / MQTT IPC ignore dead-sidecar races.
  isQuitting = true;
  gattSidecarProxy.setQuitting();
  event.preventDefault();
  if (beforeQuitInFlight || quitMainInFlight) {
    return;
  }
  beforeQuitInFlight = true;
  void (async () => {
    try {
      await gattSidecarProxy.disconnectAll();
    } catch (err) {
      console.error(
        'mcL0151 [main] GATT shutdown failed:',
        sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
      );
    } finally {
      // quit() must run even if shutdown throws: before-quit was prevented, so an
      // escaping rejection here would leave the app running with no path to exit.
      try {
        await shutdownAppResources();
      } catch (err) {
        console.error(
          'mcL0152 [main] shutdownAppResources failed before quit:',
          sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
        );
      }
      app.quit();
    }
  })();
});

app.on('will-quit', (event) => {
  event.preventDefault();
  void (async () => {
    console.debug(
      `[main] will-quit userInitiated=${isQuitting} shutdownDone=${shutdownDone} uptimeSec=${Math.floor(process.uptime())}`,
    );
    // beforeunload has already run, so the renderer sync drain saw an open database.
    closeDatabase();
    await Promise.race([
      flushLogBeforeQuit(),
      new Promise<void>((resolve) => {
        setTimeout(resolve, 500);
      }),
    ]);
    try {
      takServerManager?.stop();
      takServerManager?.stopRemote();
    } catch (err) {
      console.debug(
        '[main] TAK server stop during will-quit (ignored):',
        err instanceof Error ? err.message : err,
      ); // log-injection-ok internal cleanup
    }
    try {
      await reticulumSidecarManager?.stop({ forQuit: true });
    } catch (err) {
      console.debug(
        '[main] Reticulum sidecar stop during will-quit (ignored):',
        err instanceof Error ? err.message : err,
      ); // log-injection-ok internal cleanup
    }
    try {
      await quantlinksIntegrationModule?.stopQuantlinksSidecarManager();
    } catch (err) {
      console.debug(
        '[main] Quantlinks sidecar stop during will-quit (ignored):',
        err instanceof Error ? err.message : err,
      ); // log-injection-ok internal cleanup
    }
    try {
      mqttManager.disconnect();
      meshtasticFeedPool.disconnect();
      meshcoreMqttPool.disconnect();
      meshcomMqttAdapter.disconnect();
    } catch (err) {
      console.debug(
        '[main] MQTT disconnect during will-quit (ignored):',
        err instanceof Error ? err.message : err,
      ); // log-injection-ok internal library error during cleanup
    }
    httpBridge.disconnect();
    destroyRegisteredTcpBridgeSocketsRef?.('TCP socket destroy during will-quit (ignored)');
    destroyRegisteredUdpBridgeSocketsRef?.('UDP socket destroy during will-quit (ignored)');
    wadameshSessionsRef?.closeWadameshSessionsForQuit();
    stopPowerSaveBlocker();
    tray?.destroy();
    tray = null;
    app.exit(0);
  })();
});

app.on('window-all-closed', () => {
  const hasConnection = hasLiveConnection();
  // On macOS: quit when user chose Quit, or when there's no connection (window closed with nothing to keep running for)
  if (process.platform !== 'darwin' || isQuitting || !hasConnection) {
    app.quit();
  }
});
