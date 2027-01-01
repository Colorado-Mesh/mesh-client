/* eslint-disable react-hooks/refs -- latest refs keep App memoized callbacks from retaining historical node/message snapshots (memory leak fix). */
/**
 * App mount effect graph (order-sensitive):
 * 1. Identity / connection hydration and startup DB prune (`useAppStartupDbPrune`)
 * 2. Protocol MQTT auto-launch and tab-scoped disconnect
 * 3. Unread + tray badge sync (`useAppTrayUnreadSync`)
 * 4. Power recovery (`usePowerRecovery` in AppShell)
 */
import { Computer, Crosshair, Search, TriangleAlert } from 'lucide-react-motion';
import {
  startTransition,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from 'react';
import { useTranslation } from 'react-i18next';

import { MESHCORE_ROOM_MESSAGE_CHANNEL } from '@/renderer/hooks/meshcore/meshcoreHookPreamble';
import { useAutoResend } from '@/renderer/hooks/useAutoResend';
import { type ChatOutboxSendFn, withOutboxIdentity } from '@/renderer/hooks/useChatOutbox';
import {
  isChatOutboxSendAvailable,
  useEmergencyOutboxDrain,
} from '@/renderer/hooks/useEmergencyOutboxDrain';
import { useMecpAlertWatcher } from '@/renderer/hooks/useMecpAlertWatcher';
import { useRetainedChannelRemapContext } from '@/renderer/hooks/useRetainedChannelRemapContext';
import { useScheduledBroadcastScheduler } from '@/renderer/hooks/useScheduledBroadcastScheduler';
import { useScopeSafeCallback } from '@/renderer/hooks/useScopeSafeCallback';
import { isAppWindowInactive } from '@/renderer/lib/appWindowActivity';
import {
  buildMeshcoreChannelKeyByIndex,
  buildMeshtasticChannelKeyByIndex,
} from '@/renderer/lib/channelIdentity';
import {
  type ChatNotificationTarget,
  focusRrcNotificationTarget,
  notifyInactiveChat,
  notifyInactiveRrc,
} from '@/renderer/lib/chatDesktopNotifications';
import {
  buildChatMessageKeyCounts,
  diffNewChatMessages,
  resolveInactiveChatNotification,
} from '@/renderer/lib/chatInactiveNotifications';
import { requestChatOutboxDrain } from '@/renderer/lib/chatOutboxDrain';
import {
  clearPersistedLastReadForProtocol,
  clearPersistedRoomsLastRead,
  ensureMeshcomChatLastReadSanitized,
  ensureMeshcoreChatLastReadSanitized,
  ensureReticulumChatLastReadSanitized,
  getSanitizedMeshcomChatLastRead,
  getSanitizedMeshcoreChatLastRead,
  getSanitizedMeshcoreRoomsLastRead,
  getSanitizedMeshtasticChatLastRead,
  getSanitizedReticulumChatLastRead,
  loadMutedViews,
  removePersistedLastReadForChannel,
  subscribeMutedViewsChanged,
  subscribePersistedLastRead,
  subscribePersistedRoomsLastRead,
} from '@/renderer/lib/chatPanelProtocolStorage';
import {
  buildProtocolSwitcherUnreadByProtocol,
  type ChatUnreadDmOptions,
  computeDmUnreadCounts,
  computeReticulumChatUnread,
  partitionDmUnreadByFriends,
  totalUnreadCount,
} from '@/renderer/lib/chatUnreadCounts';
import { clearDmConversation } from '@/renderer/lib/clearDmConversation';
import {
  buildDebugSnapshotMeshcoreRadioLive,
  setDebugSnapshotMeshcoreRadioLive,
} from '@/renderer/lib/debugSnapshotMeshcoreContext';
import {
  buildDebugSnapshotMeshtasticContextFromRuntime,
  setDebugSnapshotMeshtasticContext,
} from '@/renderer/lib/debugSnapshotMeshtasticContext';
import { setDebugSnapshotUiContext } from '@/renderer/lib/debugSnapshotUiContext';
import { sendTextWithOutboxFallback } from '@/renderer/lib/emergencySend';
import { ensureNodeRecordFromDb } from '@/renderer/lib/ensureNodeRecordFromDb';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { readStoredStaticGps, resolveOurPosition } from '@/renderer/lib/gpsSource';
import {
  hydrateIdentityStoresFromDb,
  type MessageClearRefreshOptions,
} from '@/renderer/lib/hydrateIdentityStoresFromDb';
import { ConnectIcon } from '@/renderer/lib/icons/connectIcon';
import { MqttGlobeIcon } from '@/renderer/lib/icons/connectionIcons';
import { ICON_MD, ICON_SM_PLUS } from '@/renderer/lib/icons/iconClass';
import { useIconTrigger } from '@/renderer/lib/icons/iconMotionContext';
import { getIdentityIdForProtocolClear } from '@/renderer/lib/identityByProtocol';
import { loadLastChannelLayout } from '@/renderer/lib/lastChannelLayoutStorage';
import { markLaunchMilestone } from '@/renderer/lib/launchTimings';
import { publishChannelSendBlockedUntilDump } from '@/renderer/lib/liveChannelDumpGate';
import { canTransmitLocation } from '@/renderer/lib/locationTransmit';
import { ownSenderIdSet, resolveIncidentWithBeaconCancel } from '@/renderer/lib/mecp/beaconCancel';
import {
  composeIncidentAck,
  incidentAckViewKey,
  incidentNeedsBeaconAck,
  resolveIncidentAckRoute,
} from '@/renderer/lib/mecp/incidentAck';
import {
  isMeshcomLiveChannelDumpReady,
  meshcomListenGroupIdsFromSnapshot,
} from '@/renderer/lib/meshcom/meshcomDeviceSettings';
import {
  buildMeshcomChatChannels,
  formatMeshcomGrcListenList,
  MESHCOM_GRC_MAX_SLOTS,
  meshcomGrcChannelLabel,
  parseMeshcomGrcIdList,
} from '@/renderer/lib/meshcom/meshcomGrcGroups';
import {
  getMeshcomGrcHiddenChannels,
  hideMeshcomGrcChannel,
  subscribeMeshcomGrcHiddenChannels,
} from '@/renderer/lib/meshcom/meshcomGrcHiddenChannels';
import {
  addMeshcomGrcLocalChannel,
  getMeshcomGrcLocalChannels,
  removeMeshcomGrcLocalChannel,
  subscribeMeshcomGrcLocalChannels,
} from '@/renderer/lib/meshcom/meshcomGrcLocalChannels';
import { setMeshcomListenGroupIds } from '@/renderer/lib/meshcom/meshcomListenGroups';
import { meshcomPersistIdentityId } from '@/renderer/lib/meshcom/meshcomPersistIdentity';
import {
  readMeshcoreAutoOffloadWhenFull,
  readMeshcoreContactsFullAlarmDismissed,
  subscribeMeshcoreContactsFullAlarmDismissed,
  writeMeshcoreAutoOffloadWhenFull,
  writeMeshcoreContactsFullAlarmDismissed,
} from '@/renderer/lib/meshcore/meshcoreContactCapacityPush';
import { isMeshcoreTcpOpenHopDeadAccepted } from '@/renderer/lib/meshcore/meshcoreTcpInitBurst';
import {
  awaitMeshcoreColdStoreHydrationIfInFlight,
  hasMeshcoreColdStoreHydrated,
} from '@/renderer/lib/meshcoreColdStoreHydration';
import {
  meshcoreConfiguredChannelIndexSet,
  meshcoreConfiguredChatChannels,
} from '@/renderer/lib/meshcoreConfiguredChatChannels';
import { persistMeshcoreSelfNodeId } from '@/renderer/lib/meshcoreLastSelfNodeId';
import { resolveMeshcoreOwnNodeIdSet } from '@/renderer/lib/meshcoreOwnNodeIds';
import { getMeshcoreCompanionRepeaterRfBusySnapshot } from '@/renderer/lib/meshcoreRepeaterRpcInFlight';
import { totalRoomsUnreadCount } from '@/renderer/lib/meshcoreRoomsUnread';
import { getMeshcoreSilentBulkDrainSnapshot } from '@/renderer/lib/meshcoreWaitingMessagesDrain';
import { meshcoreWaitingMessagesVisibleForProtocol } from '@/renderer/lib/meshcoreWaitingMessagesStatusText';
import { getActiveMeshProfileHistoryIdentityId } from '@/renderer/lib/meshProfiles/meshProfileHistoryIdentity';
import {
  getOwnNodeHistorySnapshot,
  meshtasticMqttOwnNodeIds,
  ownNodeNumsForPublicKey,
  subscribeOwnNodeHistory,
} from '@/renderer/lib/meshtasticMqttIdentity';
import { remoteConfigChannelRetryRoute } from '@/renderer/lib/meshtasticRemoteAdminSnapshot';
import { Z_NODE_DETAIL_MODAL } from '@/renderer/lib/modalZIndex';
import { createOnlineRecoveryScheduler } from '@/renderer/lib/onlineRecoveryDebounce';
import {
  asChannelIndexPills,
  asEnvironmentTelemetryPoints,
  asGpsIntervalChange,
  asMqttConnectionLoss,
  asNeighborInfoMap,
  asNumericNodeId,
  asOurPosition,
  asRadioDeviceOwner,
  asTelemetryPoints,
  asTraceRouteResultsMap,
  asWaypointMap,
  chatChannelsFromRuntimeChannels,
  traceRouteHopLabels,
} from '@/renderer/lib/protocolRuntimeAdapters';
import {
  applyDisconnectedHistoryChannelFallback,
  chatChannelsFromHistory,
  isChannelSendBlockedUntilLiveDump,
  mergeIncompleteDumpChatChannels,
  resolveDisconnectedChatChannels,
  resolveDisconnectedConfiguredChannelIndices,
} from '@/renderer/lib/resolveDisconnectedChatChannels';
import { remapPersistedReticulumDmMutes } from '@/renderer/lib/reticulum/remapPersistedReticulumDmMutes';
import { requestReticulumAdminBluetoothFocus } from '@/renderer/lib/reticulum/reticulumAdminBluetoothFocus';
import { useReticulumRawPacketPoll } from '@/renderer/lib/reticulum/useReticulumRawPacketPoll';
import { persistReticulumSelfLxmfHash } from '@/renderer/lib/reticulumLastSelfLxmfHash';
import { resolveReticulumOwnNodeIdSet } from '@/renderer/lib/reticulumOwnNodeIds';
import { registerRoomMacroNavigator, type RoomMacroPlan } from '@/renderer/lib/roomMacros';
import {
  newestRrcMessagesByArrival,
  resolveInactiveRrcNotification,
} from '@/renderer/lib/rrcInactiveNotifications';
import { shouldPlayRrcNotification } from '@/renderer/lib/rrcNotificationGate';
import { rrcRoomsMatch } from '@/renderer/lib/rrcRoomName';
import { runUpdateAction } from '@/renderer/lib/runUpdateAction';
import { resolveUpdateErrorMessage } from '@/renderer/lib/updateErrorMessage';
import { createUpdateMenuNotifyController } from '@/renderer/lib/updateMenuNotifyController';
import { disposeAiSummaries, initializeAi } from '@/renderer/stores/aiSummaryStore';
import { useDisplayUnitsStore } from '@/renderer/stores/displayUnitsStore';
import {
  type EmergencyIncident,
  incidentTabBadgeCount,
  useIncidentStore,
} from '@/renderer/stores/incidentStore';
import type { UpdateCheckingPayload } from '@/shared/electron-api.types';
import {
  meshtasticDeviceRoleFromConfigSlice,
  resolveAppliedMeshtasticDeviceRole,
} from '@/shared/meshtasticAppliedDeviceRole';
import type { RrcChatMessage } from '@/shared/rrc-types';
import { touch } from '@/shared/touch';

import { bytesToHex, hexToBytesExact } from '../shared/hexBytes';
import { RadioChatSyncButton } from './components/chat/RadioChatSyncButton';
import ErrorBoundary from './components/ErrorBoundary';
import { FirmwareUpdateNotifier } from './components/FirmwareUpdateNotifier';
import { FirstRunProtocolPicker } from './components/FirstRunProtocolPicker';
import { FirstRunSetupTourBar } from './components/FirstRunSetupTourBar';
import { GlobalInstantTooltip } from './components/GlobalInstantTooltip';
import GlobalScanQrControl from './components/GlobalScanQrControl';
import { HelpTooltip } from './components/HelpTooltip';
import { InactiveProtocolNotifier } from './components/InactiveProtocolNotifier';
import { UnseenEmergencyBanner } from './components/incident/UnseenEmergencyBanner';
import LanguageSelector from './components/LanguageSelector';
import { MeshcoreFloodAdvertHeaderButton } from './components/MeshcoreFloodAdvertHeaderButton';
import { MeshcoreObservationAnalytics } from './components/MeshcoreObservationAnalytics';
import { MeshCoreTerminal } from './components/MeshCoreTerminal';
import { MeshcoreWaitingMessagesHeaderIndicator } from './components/MeshcoreWaitingMessagesHeaderIndicator';
import { MeshProfileSwitcher } from './components/MeshProfileSwitcher';
import {
  ProtocolAutoConnectCoordinator,
  type ProtocolRfAutoConnectId,
} from './components/ProtocolAutoConnectCoordinator';
import { ProtocolSwitcher } from './components/ProtocolSwitcher';
import RemoteAdminErrorNotifier from './components/RemoteAdminErrorNotifier';
import { ReticulumLocalDiscoverySection } from './components/ReticulumLocalDiscoverySection';
import { ReticulumPeerDetailErrorBoundary } from './components/ReticulumPeerDetailErrorBoundary';
import { ReticulumStackAutostartCoordinator } from './components/ReticulumStackAutostartCoordinator';
import { ReticulumTxBufferingHeaderIndicator } from './components/ReticulumTxBufferingHeaderIndicator';
import { RetryableLazy } from './components/RetryableLazy';
import { ServiceAnnouncementStrip } from './components/ServiceAnnouncementStrip';
import { AppRail } from './components/shell/AppRail';
import { BottomNav } from './components/shell/BottomNav';
import { QuitButton } from './components/shell/QuitButton';
import { SectionHeader } from './components/shell/SectionHeader';
import { StatusBar, StatusBarButton } from './components/shell/StatusBar';
import { TroubleshootHeaderButton } from './components/shell/TroubleshootHeaderButton';
import { ToastProvider, useToast } from './components/Toast';
import UpdateStatusIndicator from './components/UpdateStatusIndicator';
import { useAllProtocolConnectionActions } from './hooks/useAllProtocolConnectionActions';
import { useAllProtocolPanelActions } from './hooks/useAllProtocolPanelActions';
import { useAppStartupDbPrune } from './hooks/useAppStartupDbPrune';
import { useAppTrayUnreadSync } from './hooks/useAppTrayUnreadSync';
import { useBotSenderDetection } from './hooks/useBotSenderDetection';
import { useChatMacroShortcuts } from './hooks/useChatMacroShortcuts';
import { useConnectionDiagnosticsRecorder } from './hooks/useConnectionDiagnosticsRecorder';
import { useConnectionHistoryRecorder } from './hooks/useConnectionHistoryRecorder';
import { useConnectionView } from './hooks/useConnectionView';
import { useContactGroups } from './hooks/useContactGroups';
import { useConversationMuteMqttIdentity } from './hooks/useConversationMutes';
import { useProtocolDbRefresh } from './hooks/useDbRefresh';
import { useDiagnosticSeverityAlerts } from './hooks/useDiagnosticSeverityAlerts';
import { useFirstRunWizardLauncher } from './hooks/useFirstRunWizardLauncher';
import { useHasLocalSendingMessage, useHasSendingMessage } from './hooks/useHasSendingMessage';
import { useFavoriteNodeIds, useIdentityNodeViews } from './hooks/useIdentityNodeViews';
import { useLiveChannelKeysSync } from './hooks/useLiveChannelKeysSync';
import { useLocalApiBridge } from './hooks/useLocalApiBridge';
import { useLocalApiEvents } from './hooks/useLocalApiEvents';
import { useLocalApiStatus } from './hooks/useLocalApiStatus';
import { useMediaQuery } from './hooks/useMediaQuery';
import { MeshClientDeepLinkHost } from './hooks/useMeshClientDeepLink';
import type { useMeshcomPanelActions } from './hooks/useMeshcomPanelActions';
import { useMeshcoreChannelsDeviceSync } from './hooks/useMeshcoreChannelsDeviceSync';
import { useMeshcoreDistanceFilterHint } from './hooks/useMeshcoreDistanceFilterHint';
import { useMeshcoreObserver } from './hooks/useMeshcoreObserver';
import type { useMeshcorePanelActions } from './hooks/useMeshcorePanelActions';
import type { useMeshtasticPanelActions } from './hooks/useMeshtasticPanelActions';
import { useMessageCount } from './hooks/useMessageCount';
import { useMessages } from './hooks/useMessages';
import { useNodeStatusNotifier } from './hooks/useNodeStatusNotifier';
import { useNowMs } from './hooks/useNowMs';
import { useOperationalAlerts, useOperationalAlertSettings } from './hooks/useOperationalAlerts';
import { usePanelLauncherShortcuts } from './hooks/usePanelLauncherShortcuts';
import {
  type PendingSettingAnchor,
  usePendingSettingAnchor,
} from './hooks/usePendingSettingAnchor';
import { usePowerRecovery } from './hooks/usePowerRecovery';
import { useProtocolChatMessages } from './hooks/useProtocolChatMessages';
import { useProtocolConnect, useProtocolDisconnect } from './hooks/useProtocolConnection';
import { useProtocolFacade } from './hooks/useProtocolFacade';
import { useRefreshPositionOnProtocolSwitch } from './hooks/useRefreshPositionOnProtocolSwitch';
import { useRemapPersistedReticulumDmMutes } from './hooks/useRemapPersistedReticulumDmMutes';
import { useRendererHeartbeat } from './hooks/useRendererHeartbeat';
import type { useReticulumPanelActions } from './hooks/useReticulumPanelActions';
import { useRrcStartupAutoConnect } from './hooks/useRrcStartupAutoConnect';
import { useSatellitePanelCommandBridge } from './hooks/useSatellitePanelCommandBridge';
import { useSatellitePanelOpenSlots } from './hooks/useSatellitePanelOpenSlots';
import { useSendMessage } from './hooks/useSendMessage';
import { useSerialServiceListeners } from './hooks/useSerialServiceListeners';
import { useServiceAnnouncements } from './hooks/useServiceAnnouncements';
import { useSpellcheckReplaceSync } from './hooks/useSpellcheckReplaceSync';
import { useTakContacts } from './hooks/useTakContacts';
import { useTakInboundChat } from './hooks/useTakInboundChat';
import { useTakNodeReplicator } from './hooks/useTakNodeReplicator';
import { useTakRemoteStatus } from './hooks/useTakRemoteRelay';
import { useTakServer } from './hooks/useTakServer';
import { useUnseenEmergencyAlerts } from './hooks/useUnseenEmergencyAlerts';
import { useWardriveIngest } from './hooks/useWardriveIngest';
import { useWaypointGeofenceWatcher } from './hooks/useWaypointGeofenceWatcher';
import { useWeatherForecastIngest } from './hooks/useWeatherForecastIngest';
import { ChatSurface, ConnectionPanel, LogPanel, NodeListPanel } from './lazyAppPanels';
import { ContactGroupsModal, NodeDetailModal, ReticulumPeerDetailModal } from './lazyModals';
import {
  loadAppAboutSection,
  loadConfigureNodeSelector,
  loadGlobalMessageSearchDialog,
  loadKeyVerificationDialog,
  loadPanelLauncher,
  loadReticulumVoiceOverlay,
  loadRncpEnableRequestModal,
  loadStartupLocationPrompt,
  loadTroubleshootOverlay,
  loadUnifiedInboxDialog,
} from './lazyShellOverlays';
import {
  AdminPanel,
  AppPanel,
  ChannelUtilizationChart,
  DiagnosticsPanel,
  FriendsPanel,
  GamesPanel,
  IncidentPanel,
  MapPanel,
  MeshcoreChannelDataPanel,
  MessageStatsCharts,
  ModulePanel,
  NomadNetworkPanel,
  PacketDistributionPanel,
  PeerGraphPanel,
  preloadAppPanel,
  RadioPanel,
  RawPacketLogPanel,
  RepeatersPanel,
  ReticulumAdminPanel,
  ReticulumMapPanel,
  ReticulumNetworkPanel,
  ReticulumPeerListPanel,
  ReticulumRemotePanel,
  ReticulumTopologyPanel,
  RFHistogramsPanel,
  RngitHostPanel,
  RngitPanel,
  RoomServersPanel,
  RoomsPanel,
  RrcHubPanel,
  RrcPanel,
  ScheduledBroadcastsPanel,
  SecurityPanel,
  TakServerPanel,
  TeamContactsPanel,
  TeamRosterPanel,
  TelemetryPanel,
} from './lazyTabPanels';
import { announce } from './lib/a11yAnnouncer';
import {
  resolvePanelPositionSendHandler,
  resolvePanelRebootHandler,
  resolvePanelSetOwnerHandler,
} from './lib/appPanelHandlerSelection';
import { protocolRecord, selectByProtocol } from './lib/appProtocolSelect';
import {
  getAppSettingsRaw,
  getDisplayUnits,
  isRrcUnreadAllRoomMessagesEnabled,
  mergeAppSetting,
} from './lib/appSettingsStorage';
import {
  ADMIN_PANEL_INDEX,
  APP_PANEL_INDEX,
  CHANNEL_DATA_PANEL_INDEX,
  CHAT_PANEL_INDEX,
  computeTabMappings,
  DIAGNOSTICS_PANEL_INDEX,
  findFilteredTabIndexForPanel,
  FRIENDS_PANEL_INDEX,
  GAMES_PANEL_INDEX,
  GRAPH_PANEL_INDEX,
  INCIDENT_PANEL_INDEX,
  MAP_TAB_PANEL_INDEX,
  MODULES_PANEL_INDEX,
  NODES_PANEL_INDEX,
  NOMAD_NETWORK_PANEL_INDEX,
  RADIO_TAB_PANEL_INDEX,
  REMOTE_PANEL_INDEX,
  resolveSavedTabOnProtocolSwitch,
  RF_PANEL_INDEX,
  RNGIT_HOST_PANEL_INDEX,
  RNGIT_PANEL_INDEX,
  ROOM_SERVERS_PANEL_INDEX,
  ROOMS_PANEL_INDEX,
  RRC_HUB_PANEL_INDEX,
  RRC_PANEL_INDEX,
  SCHEDULED_BROADCASTS_PANEL_INDEX,
  SECURITY_PANEL_INDEX,
  SNIFFER_PANEL_INDEX,
  STATS_PANEL_INDEX,
  TAK_PANEL_INDEX,
  TEAM_CONTACTS_PANEL_INDEX,
  TEAM_ROSTER_PANEL_INDEX,
  TELEMETRY_PANEL_INDEX,
  TERMINAL_PANEL_INDEX,
  TOPOLOGY_PANEL_INDEX,
} from './lib/appTabMappings';
import { SHELL_COMPACT_QUERY } from './lib/bottomNav';
import { loadChatKeywordAlertRules } from './lib/chatKeywordAlerts';
import {
  meshcomChatMessageRoute,
  meshcoreChatMessageRoute,
  meshtasticChatMessageRoute,
} from './lib/chatMessageRoute';
import type { ChatMessageRouteMapView } from './lib/chatMessageRouteView';
import { protocolMqttProvidesChatSend } from './lib/chatMqttHybridSend';
import { playMessageNotification } from './lib/chatNotifications';
import { meshcoreMessageReceptionStats } from './lib/chatSignalReport';
import {
  getCoiMemorySnapshot,
  startCoiMemorySampler,
  subscribeCoiMemorySnapshot,
} from './lib/coiMemorySampler';
import { publishConnectionDebugCaptureStatus } from './lib/connectionDebugCaptureEvents';
import {
  buildDeviceAttentionByProtocol,
  type ConnectionHeaderVariant,
  deviceHeaderVariant,
  headerDotClass,
  headerIconClass,
  headerTextClass,
  mqttHeaderVariant,
  reconnectBannerMaxAttempts,
  takHeaderVariant,
} from './lib/connectionHeaderStatus';
import { statusBarTransportLabel, takStatusBarLabels } from './lib/connectionPanelLabels';
import { registerGlobalTroubleshooterActions } from './lib/connectionTroubleshooterActions';
import { DEFAULT_APP_SETTINGS_SHARED } from './lib/defaultAppSettings';
import { resolveDetailModalProtocol } from './lib/detailModalProtocol';
import {
  acknowledgeDeviceAttention,
  anyDeviceAttentionVisible,
  emptyAttentionRecord,
  getDeviceAttentionAckVersion,
  subscribeDeviceAttentionAck,
  visibleDeviceAttentionByProtocol,
} from './lib/deviceAttentionAck';
import { connectionDriver } from './lib/drivers/ConnectionDriver';
import {
  enabledProtocolsFrom,
  getStoredEnabledMeshProtocol,
  loadHiddenProtocols,
  newlyHiddenProtocols,
  sanitizeHiddenProtocols,
} from './lib/enabledProtocols';
import {
  type FirmwareCheckResult,
  MESHCOM_FIRMWARE_RELEASES_URL,
  MESHCORE_FIRMWARE_RELEASES_URL,
  MESHTASTIC_FIRMWARE_RELEASES_URL,
} from './lib/firmwareCheck';
import {
  getFirmwareDismissVersion,
  readDismissedFirmwareVersion,
  subscribeFirmwareDismiss,
} from './lib/firmwareUpdateDismiss';
import { firmwareUpdateNoticeCount } from './lib/firmwareUpdateNotice';
import { hiddenProtocolsForSelection, tourProtocolsForSelection } from './lib/firstRunWizard';
import { buildDetectedFlashDevice } from './lib/flasher/deviceFirmwareBoards';
import { applyFontScale, loadFontScale } from './lib/fontScale';
import {
  chatMessageFromSearchHit,
  isGlobalMessageSearchShortcut,
} from './lib/globalMessageSearchChatRow';
import type { GlobalMessageSearchHit, PendingMessageFocus } from './lib/globalMessageSearchTypes';
import { latchHiddenProtocolStop, releaseHiddenProtocolStop } from './lib/hiddenProtocolStop';
import { asAppTranslationKey } from './lib/i18nKeys';
import { loadLastConnection, resolveLastBlePeripheralId } from './lib/lastConnectionStorage';
import {
  buildLauncherMapModeItems,
  type LauncherChannelItem,
  type LauncherContactItem,
  type LauncherMapModeItem,
  type LauncherSettingItem,
} from './lib/launcherDestinations';
import {
  generateLetsMeshAuthToken,
  meshcoreClientKeyHexFromIdentity,
  readMeshcoreIdentityAsync,
} from './lib/letsMeshJwt';
import { hydrateLoraBlocklists } from './lib/loraBlocklist';
import { memoryRelief, resolveMemoryProfile } from './lib/memoryProfile';
import { loadMeshcomCallsignWatchlist } from './lib/meshcom/meshcomCallsignWatchlist';
import { meshcoreRoomServerIdsFromNodes } from './lib/meshcoreDbCacheHydration';
import {
  isMeshcoreDefaultFloodScopeSupported,
  normalizeMeshcoreDefaultFloodScopeName,
} from './lib/meshcoreDefaultFloodScope';
import { initNobleBleDualRadioStartup } from './lib/meshcoreDualNobleBleInit';
import {
  loadMeshcoreFloodScopePresets,
  rememberMeshcoreFloodScopePreset,
  saveMeshcoreFloodScopePresets,
} from './lib/meshcoreFloodScopePresetsStorage';
import { withMeshcoreFloodScopeOverride } from './lib/meshcoreFloodScopeSend';
import {
  filterMeshcoreLocalTerminalMessages,
  isMeshcoreLocalTerminalNode,
} from './lib/meshcoreLocalTerminal';
import {
  type DiscoveredMeshcoreRegion,
  discoverMeshcoreRegions,
  isMeshcoreRegionDiscoveryStatusCurrent,
  type MeshcoreRegionDiscoveryProgress,
  type MeshcoreRegionDiscoveryRun,
  selectMeshcoreRegionDiscoveryCandidates,
  shouldPersistDiscoveredMeshcoreRegions,
} from './lib/meshcoreRegionDiscovery';
import {
  loadDiscoveredMeshcoreRegions,
  saveDiscoveredMeshcoreRegions,
} from './lib/meshcoreRegionDiscoveryStorage';
import {
  buildMeshcoreRoomMembershipContext,
  isMeshcoreRoomJoined,
} from './lib/meshcoreRoomMembership';
import { isMeshcoreDmExcludedHwModel, pubkeyToNodeId } from './lib/meshcoreUtils';
import { meshNodeStubForDetailModal } from './lib/meshNodeStubForDetail';
import { autoLaunchMqttAtStartup } from './lib/meshProfiles/startupMqttAutoLaunch';
import { bootstrapMeshProfiles } from './lib/meshProfiles/switchMeshProfile';
import { shouldMaintainMeshtasticMqttConnection } from './lib/meshtasticMqttLiveIngest';
import { tryAutoLaunchMqtt } from './lib/mqttAutoLaunch';
import type { NavBadgeCounts } from './lib/navBadges';
import {
  computeNavSections,
  findNavSectionForTab,
  findTabIndexForSlot,
  NAV_SECTION_LABEL_KEYS,
  type NavSectionId,
  resolveSectionTargetTab,
} from './lib/navSections';
import { nodeDisplayName, nodeLabelForRawPacket } from './lib/nodeLongNameOrHex';
import { OPEN_NOMAD_PAGE_EVENT, type OpenNomadPageDetail } from './lib/nomad/openNomadPageFromLink';
import { loadNotificationSoundSettings } from './lib/notificationSoundSettings';
import { ensureOfflineProtocolIdentities } from './lib/offlineProtocolIdentities';
import { OPEN_RRC_HUB_EVENT } from './lib/openRrcHubFromLink';
import { requestOpenSetting, subscribeOpenSettingRequests } from './lib/openSettingRequest';
import {
  requestOpenTroubleshoot,
  subscribeOpenTroubleshootRequests,
} from './lib/openTroubleshootRequest';
import {
  formatShortcut,
  readLauncherPins,
  toggleLauncherPin,
  writeLauncherPins,
} from './lib/panelLauncher';
import { parseStoredJson } from './lib/parseStoredJson';
import {
  beginProtocolSwitch,
  ignoreProtocolSwitchAutoConnect,
  ignoreProtocolSwitchConnect,
  isCurrentProtocolSwitch,
  type ProtocolVisitFlags,
  visitFlagsForProtocolCommit,
} from './lib/protocolSwitchCommit';
import { beginProtocolSwitchTiming } from './lib/protocolSwitchTiming';
import {
  getPendingProtocolSelection,
  setPendingProtocolSelection,
} from './lib/protocolSwitchUiStore';
import { queueBadgeColorClass } from './lib/queueBadgeColors';
import { useRadioProvider } from './lib/radio/providerFactory';
import { usableRadioLongName } from './lib/radioSelfName';
import type { MeshcomRawPacketEntry, ReticulumRawPacketEntry } from './lib/rawPacketLogConstants';
import { registerStoreMemoryGauges } from './lib/registerStoreMemoryGauges';
import {
  recordRendererAppRender,
  startRendererPerfTelemetry,
  stopRendererPerfTelemetry,
} from './lib/rendererPerfTelemetry';
import { buildResendArgs } from './lib/reticulum/buildResendArgs';
import { reticulumHashToNodeId } from './lib/reticulum/destHash';
import {
  openReticulumDmFromHash,
  ReticulumChatMissingLxmfError,
} from './lib/reticulum/reticulumDestinationInput';
import {
  setReticulumGamesTabFocused,
  totalGamesUnread,
} from './lib/reticulum/reticulumGamesNotifications';
import { openReticulumGameSession } from './lib/reticulum/reticulumGamesSession';
import { setReticulumManualStackStopSuppress } from './lib/reticulum/reticulumManualStackStopSuppress';
import { resolveReticulumSelfHeaderLabel } from './lib/reticulum/reticulumSelfNodeLabel';
import { skipReticulumStartupAutostartGate } from './lib/reticulum/reticulumStartupAutostartGate';
import { startReticulumVoiceMemo } from './lib/reticulum/reticulumVoiceMemo';
import { sendReticulumVoiceMemo } from './lib/reticulum/sendReticulumVoiceMemo';
import { useReticulumSidecarRunning } from './lib/reticulum/useReticulumSidecarRunning';
import { logRfReconnectFailure, reconnectRfFromLastConnection } from './lib/rfReconnectHelper';
import { buildSettingSearchItems, type SettingSearchEntry } from './lib/settingsSearch';
import { loadSettingSearchEntries } from './lib/settingsSearchEntriesLoader';
import {
  scheduleDbMaintenanceIfNeeded,
  scheduleReticulumVacuumIfNeeded,
} from './lib/startupDbPrune';
import { MESH_PROTOCOL_STORAGE_KEY } from './lib/storedMeshProtocol';
import { TAB_SLOT_IDS, type TabSlotId } from './lib/tabSlotIds';
import { applyThemeColors, consumeThemeColorResetNotice, loadThemeColors } from './lib/themeColors';
import { applyThemeSurface, loadThemeSurfaceId } from './lib/themePresets';
import { RETICULUM_NO_PROPAGATION_TOAST_DURATION_MS } from './lib/timeConstants';
import type { ChatMessage, ConfigTargetContext, DeviceState, MeshProtocol } from './lib/types';
import { REGISTERED_MESH_PROTOCOLS } from './lib/types';
import { isUnifiedInboxShortcut } from './lib/unifiedInbox';
import { setVisibleMeshProtocol } from './lib/visibleMeshProtocolStore';
import { isSupportedLocale } from './locales/languages';
import { MeshcomRuntimeActive } from './runtime/MeshcomRuntimeActive';
import {
  ProtocolRuntimeProvider,
  type RuntimeMap,
  useAllRuntimes,
  useRuntime,
} from './runtime/ProtocolRuntimeContext';
import { getProtocolRuntimeDisabledStub } from './runtime/protocolRuntimeDisabledStubs';
import { useMeshcomProtocolEnabled } from './runtime/useMeshcomProtocolEnabled';
import type { MeshcomRuntime } from './runtime/useMeshcomRuntime';
import { useMeshcoreRuntime } from './runtime/useMeshcoreRuntime';
import { useMeshtasticRuntime } from './runtime/useMeshtasticRuntime';
import { useReticulumRuntime } from './runtime/useReticulumRuntime';
import { useDiagnosticsStore } from './stores/diagnosticsStore';
import { useFirstRunWizardStore } from './stores/firstRunWizardStore';
import { useFriendsStore } from './stores/friendsStore';
import { setActiveIdentity, useIdentityStore } from './stores/identityStore';
import { useMapLayerStore } from './stores/mapLayerStore';
import { useMapMessageRouteStore } from './stores/mapMessageRouteStore';
import { useMapTraceRouteStore } from './stores/mapTraceRouteStore';
import { useMapViewportStore } from './stores/mapViewportStore';
import { useMeshBeaconStore } from './stores/meshBeaconStore';
import { useNodeStore } from './stores/nodeStore';
import { useNomadPageViewerStore } from './stores/nomadPageViewerStore';
import { usePathHistoryStore } from './stores/pathHistoryStore';
import { usePositionHistoryStore } from './stores/positionHistoryStore';
import { useReticulumGamesStore } from './stores/reticulumGamesStore';
import { useReticulumIdentityStore } from './stores/reticulumIdentityStore';
import { useReticulumPeerStore } from './stores/reticulumPeerStore';
import { useReticulumSetupGuideStore } from './stores/reticulumSetupGuideStore';
import {
  registerReticulumTransferNavigator,
  type ReticulumTransferRequest,
  useReticulumTransferIntentStore,
} from './stores/reticulumTransferIntentStore';
import { useReticulumVoiceMemoStore } from './stores/reticulumVoiceMemoStore';
import { useRncpTransferStore } from './stores/rncpTransferStore';
import { useRrcSessionStore } from './stores/rrcSessionStore';
import { useTroubleshootStore } from './stores/troubleshootStore';
import { useWeatherFilterStore } from './stores/weatherFilterStore';
import { useWordFilterStore } from './stores/wordFilterStore';

// Tabs capability filtering lives in appTabMappings.ts (computeTabMappings).

function deviceConnectionStatusLabel(
  t: ReturnType<typeof useTranslation>['t'],
  status: DeviceState['status'],
): string {
  switch (status) {
    case 'disconnected':
      return t('app.deviceStatus.disconnected');
    case 'connecting':
      return t('app.deviceStatus.connecting');
    case 'connected':
      return t('app.deviceStatus.connected');
    case 'configured':
      return t('app.deviceStatus.configured');
    case 'stale':
      return t('app.deviceStatus.stale');
    case 'reconnecting':
      return t('app.deviceStatus.reconnecting');
    default: {
      const _x: never = status;
      throw new Error(`Unhandled device status: ${String(_x)}`);
    }
  }
}

export interface LocationFilter {
  enabled: boolean;
  maxDistance: number;
  unit: 'miles' | 'km';
  hideMqttOnly: boolean;
}

export interface UpdateState {
  phase: 'idle' | 'available' | 'downloading' | 'ready' | 'error' | 'up-to-date' | 'offline';
  version?: string;
  releaseUrl?: string;
  isPackaged?: boolean;
  isMac?: boolean;
  percent?: number;
  errorMessage?: string;
}

/** Wide enough for the Nodes/Contacts list plus a 340-400px detail pane beside it. */
const NODE_DETAIL_PANE_MEDIA_QUERY = '(min-width: 1280px)';
/** List or map beside a detail pane (Option B master-detail). */
const DETAIL_PANE_GRID_CLASS =
  'grid h-full min-h-0 grid-cols-[minmax(0,1fr)_minmax(340px,400px)] gap-4';
/** Which view a node / peer detail pane sits beside. */
type DetailPaneHost = 'list' | 'map';
const LOG_PANEL_VISIBLE_KEY = 'mesh-client:logPanelVisible';
/** Legacy key (pre–footer indicator): `checkOnStartup` / `dismissedVersion` — removed on launch so updates always check on startup. */
const LEGACY_UPDATE_SETTINGS_KEY = 'mesh-client:updateSettings';
const EMPTY_PUBKEY_BY_NODE_ID = new Map<number, Uint8Array>();
const EMPTY_PATH_CANDIDATES: { node_id: number; last_heard: number }[] = [];
const EMPTY_NUMBER_ARRAY: number[] = [];

function readLogPanelVisible(): boolean {
  try {
    return localStorage.getItem(LOG_PANEL_VISIBLE_KEY) === 'true';
  } catch (e) {
    console.debug('[App] readLogPanelVisible ' + errLikeToLogString(e));
    return false;
  }
}

function diffInactiveProtocolMessages(
  currentMessages: readonly ChatMessage[],
  prevKeysRef: { current: Map<string, number> | null },
): ChatMessage[] {
  const prevKeys = prevKeysRef.current ?? buildChatMessageKeyCounts(currentMessages);
  const { newMessages, nextCounts } = diffNewChatMessages(currentMessages, prevKeys);
  prevKeysRef.current = nextCounts;
  return newMessages;
}

function PanelSkeleton() {
  const { t } = useTranslation();
  return (
    <div
      className="border-ink-800 bg-ink-900/50 flex h-full min-h-[12rem] items-center justify-center rounded-xl border"
      role="status"
      aria-busy="true"
      data-panel-loading="true"
    >
      <span className="sr-only">{t('app.loadingPanel')}</span>
      <div className="bg-ink-700 h-8 w-8 animate-pulse rounded-full" aria-hidden />
    </div>
  );
}

function DialogLazyFallback({ onDismiss }: { onDismiss?: () => void }) {
  const { t } = useTranslation();
  const rootRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    rootRef.current?.focus();
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  useEffect(() => {
    if (!onDismiss) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onDismiss();
        return;
      }
      if (e.key !== 'Tab') return;
      // Loading shell has a single focusable root — keep Tab inside it.
      e.preventDefault();
      rootRef.current?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
    };
  }, [onDismiss]);

  return (
    <div
      ref={rootRef}
      className="fixed inset-0 flex items-center justify-center bg-black/40 outline-none"
      style={{ zIndex: Z_NODE_DETAIL_MODAL }}
      role={onDismiss ? 'dialog' : 'status'}
      aria-modal={onDismiss ? true : undefined}
      aria-busy="true"
      aria-label={onDismiss ? t('app.loadingDialog') : undefined}
      tabIndex={-1}
    >
      <span className="sr-only">{t('app.loadingDialog')}</span>
      <div className="bg-ink-600 h-10 w-10 animate-pulse rounded-full" aria-hidden />
    </div>
  );
}

function TakStatusIcon({ variant }: { variant: ReturnType<typeof takHeaderVariant> }) {
  const trigger = useIconTrigger();
  return (
    <Crosshair
      aria-hidden
      className={`${ICON_SM_PLUS} ${headerIconClass(variant)}`}
      trigger={trigger}
      size={14}
    />
  );
}

function LocalApiStatusIcon({ variant }: { variant: ConnectionHeaderVariant }) {
  const trigger = useIconTrigger();
  return (
    <Computer
      aria-hidden
      className={`${ICON_SM_PLUS} ${headerIconClass(variant)}`}
      trigger={trigger}
      size={14}
    />
  );
}

function HeaderMqttGlobeIcon({ variant }: { variant: ReturnType<typeof mqttHeaderVariant> }) {
  return <MqttGlobeIcon className={`${ICON_SM_PLUS} ${headerIconClass(variant)}`} />;
}

function AppProviders({ runtimeMap }: { runtimeMap: RuntimeMap }) {
  return (
    <ProtocolRuntimeProvider value={runtimeMap}>
      <ToastProvider>
        <AppContent />
        <RetryableLazy loader={loadRncpEnableRequestModal} fallback={null} errorVariant="strip">
          {(RncpEnableRequestModal) => <RncpEnableRequestModal />}
        </RetryableLazy>
        <RetryableLazy loader={loadReticulumVoiceOverlay} fallback={null} errorVariant="strip">
          {(ReticulumVoiceOverlay) => <ReticulumVoiceOverlay />}
        </RetryableLazy>
      </ToastProvider>
    </ProtocolRuntimeProvider>
  );
}

export default function App() {
  const meshtasticRuntime = useMeshtasticRuntime();
  const meshcoreRuntime = useMeshcoreRuntime();
  const reticulumRuntime = useReticulumRuntime();
  const meshcomEnabled = useMeshcomProtocolEnabled();
  const meshcomStub = useMemo((): MeshcomRuntime => {
    const stub = getProtocolRuntimeDisabledStub('meshcom');
    if (!stub) {
      throw new Error('meshcom disabled stub missing from PROTOCOL_RUNTIME_DISABLED_STUBS');
    }
    // Registry is ProtocolRuntime-typed; MeshCom adds deviceCommands on the stub.
    return stub as MeshcomRuntime;
  }, []);
  const [liveMeshcomRuntime, setLiveMeshcomRuntime] = useState<MeshcomRuntime | null>(null);
  const onMeshcomRuntime = useScopeSafeCallback((runtime: MeshcomRuntime) => {
    setLiveMeshcomRuntime(runtime);
  }, []);

  // Keep AppProviders mounted across MeshCom enable/disable so hide-protocol MQTT/RF
  // disconnect effects are not lost when default-hidden meshcom flips on.
  const runtimeMap = useMemo<RuntimeMap>(
    () => ({
      meshtastic: meshtasticRuntime,
      meshcore: meshcoreRuntime,
      reticulum: reticulumRuntime,
      meshcom: meshcomEnabled && liveMeshcomRuntime ? liveMeshcomRuntime : meshcomStub,
    }),
    [
      meshtasticRuntime,
      meshcoreRuntime,
      reticulumRuntime,
      meshcomEnabled,
      liveMeshcomRuntime,
      meshcomStub,
    ],
  );

  return (
    <>
      {meshcomEnabled ? <MeshcomRuntimeActive onRuntime={onMeshcomRuntime} /> : null}
      <AppProviders runtimeMap={runtimeMap} />
    </>
  );
}

function AppContent() {
  useEffect(() => {
    initializeAi();
    return disposeAiSummaries;
  }, []);
  const { t, i18n } = useTranslation();
  const { addToast } = useToast();
  useEffect(() => {
    const onOffer = (ev: Event) => {
      const detail = (ev as CustomEvent<{ file_name?: string }>).detail;
      if (detail?.file_name) {
        addToast(t('reticulumRemote.transfer.offerToast', { file: detail.file_name }), 'info');
      }
    };
    window.addEventListener('mesh-client:rncp-offer', onOffer);
    return () => {
      window.removeEventListener('mesh-client:rncp-offer', onOffer);
    };
  }, [addToast, t]);

  useEffect(() => {
    return window.electronAPI.connectionPreflight.onSubnetMismatch((event) => {
      const local =
        event.localAddresses.length > 0
          ? event.localAddresses.join(', ')
          : t('connectionPanel.subnetMismatch.localUnknown');
      addToast(
        t('connectionPanel.subnetMismatch.toast', { target: event.target, local }),
        'warning',
        10_000,
        { helpTopicId: 'tcp_subnet_mismatch', protocol: event.protocol },
      );
    });
  }, [addToast, t]);

  useEffect(() => {
    void loadNotificationSoundSettings().catch((error: unknown) => {
      console.warn('mcL0330 [App] notification sounds hydrate failed ' + errLikeToLogString(error));
    });
    void loadMeshcomCallsignWatchlist().catch((error: unknown) => {
      console.warn('mcL0331 [App] MeshCom watchlist hydrate failed ' + errLikeToLogString(error));
    });
    void loadChatKeywordAlertRules().catch((error: unknown) => {
      console.warn('mcL1667 [App] chat keyword alerts hydrate failed ' + errLikeToLogString(error));
    });
  }, []);

  const runtimes = useAllRuntimes();
  const latest_runtimesRef = useRef(runtimes);
  latest_runtimesRef.current = runtimes;
  const meshtasticRuntime = runtimes.meshtastic;
  const latest_meshtasticRuntimeRef = useRef(meshtasticRuntime);
  latest_meshtasticRuntimeRef.current = meshtasticRuntime;
  const meshcoreRuntime = runtimes.meshcore;
  const latest_meshcoreRuntimeRef = useRef(meshcoreRuntime);
  latest_meshcoreRuntimeRef.current = meshcoreRuntime;
  useMeshcoreObserver(meshcoreRuntime);
  const reticulumRuntime = runtimes.reticulum;
  const reticulumSidecarRunning = useReticulumSidecarRunning();
  const latest_reticulumRuntimeRef = useRef(reticulumRuntime);
  latest_reticulumRuntimeRef.current = reticulumRuntime;
  const meshcomRuntime = runtimes.meshcom;
  const latest_meshcomRuntimeRef = useRef(meshcomRuntime);
  latest_meshcomRuntimeRef.current = meshcomRuntime;
  const [activeTab, setActiveTab] = useState(0);
  const [launcherOpen, setLauncherOpen] = useState(false);
  const [launcherPins, setLauncherPins] = useState(readLauncherPins);
  const platform = useMemo(() => window.electronAPI.getPlatform(), []);
  /** Last panel shown per `${protocol}:${section}` so a rail click reopens it. */
  const lastPanelBySectionRef = useRef(new Map<string, number>());

  const [selectedNodeId, setSelectedNodeIdState] = useState<number | null>(null);
  /**
   * Set when the node was picked from a protocol's Nodes/Contacts list while the window had room
   * for the detail pane (Option B); null means the modal. Every other entry point (map, chat,
   * diagnostics) opens the modal.
   */
  /**
   * Where a node picked on a wide window shows its detail inline: beside the Nodes / Contacts list
   * or beside the map (maintainer + designer: inline on desktop, modal on small screens). Null
   * means the modal (picked elsewhere, or the window was narrow).
   */
  const [nodeDetailPane, setNodeDetailPane] = useState<{
    protocol: MeshProtocol;
    host: DetailPaneHost;
  } | null>(null);
  const setSelectedNodeId = useScopeSafeCallback((nodeId: number | null) => {
    setNodeDetailPane(null);
    setSelectedNodeIdState(nodeId);
  }, []);
  const nodeDetailPaneFits = useMediaQuery(NODE_DETAIL_PANE_MEDIA_QUERY);
  /** Phones and very narrow windows: bottom bar instead of the rail (future mobile builds). */
  const shellCompact = useMediaQuery(SHELL_COMPACT_QUERY);
  const coiMemorySnapshot = useSyncExternalStore(subscribeCoiMemorySnapshot, getCoiMemorySnapshot);
  const memoryProfile = useMemo(
    () =>
      resolveMemoryProfile({
        latestWorkingSetBytes: coiMemorySnapshot.samples.at(-1)?.bytes ?? null,
      }),
    [coiMemorySnapshot],
  );
  const releaseHeavyPanelsWhenParked = memoryProfile === 'constrained' && shellCompact;
  const openSatelliteSlots = useSatellitePanelOpenSlots();
  const prevMemoryProfileRef = useRef(memoryProfile);
  useEffect(() => {
    if (prevMemoryProfileRef.current !== 'constrained' && memoryProfile === 'constrained') {
      void memoryRelief();
    }
    prevMemoryProfileRef.current = memoryProfile;
  }, [memoryProfile]);
  const [selectedPeerHash, setSelectedPeerHashState] = useState<string | null>(null);
  /** Same rule as nodes: picked from the Peers list or the map on a wide window shows in a pane. */
  const [peerDetailPaneHost, setPeerDetailPaneHost] = useState<DetailPaneHost | null>(null);
  const setSelectedPeerHash = useScopeSafeCallback((hash: string | null) => {
    setPeerDetailPaneHost(null);
    setSelectedPeerHashState(hash);
  }, []);
  // Stable array ref from Map.get — safe for React 19 useSyncExternalStore (not latestPositionHistoryPoint).
  const selectedNodeHistoryPoints = usePositionHistoryStore(
    useScopeSafeCallback(
      (s) => (selectedNodeId == null ? undefined : s.history.get(selectedNodeId)),
      [selectedNodeId],
    ),
  );
  const latest_selectedNodeHistoryPointsRef = useRef(selectedNodeHistoryPoints);
  latest_selectedNodeHistoryPointsRef.current = selectedNodeHistoryPoints;
  const [locationFilterBase, setLocationFilter] = useState<LocationFilter>(() => {
    const s =
      parseStoredJson<Record<string, unknown>>(
        getAppSettingsRaw(),
        'App locationFilter initial state',
      ) ?? {};
    return {
      enabled: Boolean(s.distanceFilterEnabled),
      maxDistance:
        (Number.isFinite(Number(s.distanceFilterExact)) && Number(s.distanceFilterExact) > 0
          ? Number(s.distanceFilterExact)
          : Number(s.distanceFilterMax)) || 500,
      unit: getDisplayUnits().distance,
      hideMqttOnly: Boolean(s.filterMqttOnly),
    };
  });
  const [chatCompactMode, setChatCompactMode] = useState<boolean>(() => {
    const s =
      parseStoredJson<Record<string, unknown>>(getAppSettingsRaw(), 'App chatCompactMode') ?? {};
    return Boolean(s.chatCompactMode);
  });
  const [alwaysShowMessageActions, setAlwaysShowMessageActions] = useState<boolean>(() => {
    const s =
      parseStoredJson<Record<string, unknown>>(
        getAppSettingsRaw(),
        'App alwaysShowMessageActions',
      ) ?? {};
    return Boolean(s.alwaysShowMessageActions);
  });
  /** Peer id + protocol so a cross-protocol jump cannot open the wrong ChatPanel's DM tab. */
  const [pendingDmTarget, setPendingDmTarget] = useState<{
    protocol: MeshProtocol;
    peer: number;
  } | null>(null);
  /** Channel index + protocol so a cross-protocol jump cannot open the wrong ChatPanel. */
  const [pendingChannelTarget, setPendingChannelTarget] = useState<{
    protocol: MeshProtocol;
    channel: number;
  } | null>(null);
  const [pendingMessageFocus, setPendingMessageFocus] = useState<PendingMessageFocus | null>(null);
  const [globalMessageSearchOpen, setGlobalMessageSearchOpen] = useState(false);
  const [unifiedInboxOpen, setUnifiedInboxOpen] = useState(false);
  const [pendingSettingAnchor, setPendingSettingAnchor] = useState<PendingSettingAnchor | null>(
    null,
  );
  const [pendingRoomTarget, setPendingRoomTarget] = useState<number | null>(null);
  const [roomsSelectedRoomId, setRoomsSelectedRoomId] = useState<number | null>(null);
  const [pendingRepeaterFocusNodeId, setPendingRepeaterFocusNodeId] = useState<number | null>(null);
  const [lastReadRevision, setLastReadRevision] = useState({
    meshtastic: 0,
    meshcore: 0,
    reticulum: 0,
    meshcom: 0,
  });
  const [roomsLastReadRevision, setRoomsLastReadRevision] = useState(0);
  /** Bumps when Device ack clears ZapOff so attention maps recompute without raw-signal change. */
  const [meshcoreMutedViewsRevision, setMeshcoreMutedViewsRevision] = useState(0);
  const [logPanelVisible, setLogPanelVisible] = useState(readLogPanelVisible);
  const troubleshootOpen = useTroubleshootStore((s) => s.open);
  const closeTroubleshoot = useTroubleshootStore((s) => s.closeTroubleshoot);
  const prevMeshtasticMsgCountRef = useRef(0);
  const prevMeshcoreMsgCountRef = useRef(0);
  const prevReticulumMsgCountRef = useRef(0);
  const prevRrcMsgCountRef = useRef(0);
  const prevMeshtasticMsgKeysRef = useRef<Map<string, number> | null>(null);
  const prevMeshcoreMsgKeysRef = useRef<Map<string, number> | null>(null);
  const prevReticulumMsgKeysRef = useRef<Map<string, number> | null>(null);
  const isMeshtasticInitialRef = useRef(true);
  const isMeshcoreInitialRef = useRef(true);
  const isReticulumInitialRef = useRef(true);
  const isRrcInitialRef = useRef(true);
  const mainViewportRef = useRef<HTMLDivElement>(null);
  const activePanelIndexRef = useRef(0);
  const scrollToTopChatRef = useRef<(() => void) | null>(null);
  const scrollToTopRoomsRef = useRef<(() => void) | null>(null);
  const [showMainScrollTop, setShowMainScrollTop] = useState(false);
  const [modalCoversScrollTop, setModalCoversScrollTop] = useState(false);

  useEffect(() => {
    if (!showMainScrollTop) return;
    let active = true;
    const sync = () => {
      if (!active) return;
      setModalCoversScrollTop(document.querySelector('[aria-modal="true"]') !== null);
    };
    queueMicrotask(sync);
    if (typeof MutationObserver === 'undefined') {
      return () => {
        active = false;
      };
    }
    const observer = new MutationObserver(sync);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['aria-modal'],
    });
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [showMainScrollTop]);
  const [updateState, setUpdateState] = useState<UpdateState>(() => ({
    phase: typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'idle',
  }));
  const menuUpdateNotifyCtrl = useMemo(
    () =>
      createUpdateMenuNotifyController(t, (title, body) =>
        window.electronAPI.notify.show(title, body),
      ),
    [t],
  );
  const [firmwareCheckByProtocol, setFirmwareCheckByProtocol] = useState<
    Partial<Record<MeshProtocol, FirmwareCheckResult>>
  >({});
  const handleFirmwareResult = useScopeSafeCallback((p: MeshProtocol, r: FirmwareCheckResult) => {
    setFirmwareCheckByProtocol((prev) => {
      const cur = prev[p];
      // Keep badges visible while a re-check is in flight.
      if (r.phase === 'checking' && cur?.phase === 'update-available') return prev;
      if (cur?.phase === r.phase) {
        if (r.phase === 'idle' || r.phase === 'checking' || r.phase === 'error') return prev;
        if (
          (r.phase === 'up-to-date' || r.phase === 'update-available') &&
          cur.phase === r.phase &&
          cur.latestVersion === r.latestVersion &&
          cur.releaseUrl === r.releaseUrl
        ) {
          return prev;
        }
      }
      return { ...prev, [p]: r };
    });
  }, []);
  const [telemetryNoticeDismissed, setTelemetryNoticeDismissed] = useState(false);
  const useFahrenheit = useDisplayUnitsStore((s) => s.units.temperature === 'f');
  const setTemperature = useDisplayUnitsStore((s) => s.setTemperature);
  const toggleFahrenheit = useScopeSafeCallback(() => {
    setTemperature(useFahrenheit ? 'c' : 'f');
  }, [setTemperature, useFahrenheit]);
  const distanceUnit = useDisplayUnitsStore((s) => s.units.distance);
  const locationFilter = useMemo(
    () =>
      locationFilterBase.unit === distanceUnit
        ? locationFilterBase
        : { ...locationFilterBase, unit: distanceUnit },
    [locationFilterBase, distanceUnit],
  );

  const MESHCORE_CONTACTS_SHOW_KEYS_KEY = 'mesh-client:meshcoreContactsShowPublicKeys';
  const MESHCORE_CONTACTS_SHOW_REFRESH_KEY = 'mesh-client:meshcoreContactsShowRefreshControl';
  const [meshcoreContactsShowPublicKeys, setMeshcoreContactsShowPublicKeysState] = useState(() => {
    try {
      return localStorage.getItem(MESHCORE_CONTACTS_SHOW_KEYS_KEY) === 'true';
    } catch (e: unknown) {
      console.debug('[renderer/App] catch:', e);

      return false;
    }
  });
  const [meshcoreContactsShowRefreshControl, setMeshcoreContactsShowRefreshControlState] = useState(
    () => {
      try {
        return localStorage.getItem(MESHCORE_CONTACTS_SHOW_REFRESH_KEY) === 'true';
      } catch (e: unknown) {
        console.debug('[renderer/App] catch:', e);

        return false;
      }
    },
  );
  const [meshcoreAutoOffloadWhenFull, setMeshcoreAutoOffloadWhenFullState] = useState(() =>
    readMeshcoreAutoOffloadWhenFull(),
  );
  const [meshcoreContactsFullAlarmDismissed, setMeshcoreContactsFullAlarmDismissedState] = useState(
    () => readMeshcoreContactsFullAlarmDismissed(),
  );
  useEffect(
    () => subscribeMeshcoreContactsFullAlarmDismissed(setMeshcoreContactsFullAlarmDismissedState),
    [],
  );
  const onMeshcoreContactsShowPublicKeysChange = useScopeSafeCallback((value: boolean) => {
    setMeshcoreContactsShowPublicKeysState(value);
    try {
      localStorage.setItem(MESHCORE_CONTACTS_SHOW_KEYS_KEY, String(value));
    } catch (e: unknown) {
      console.debug('[renderer/App] catch:', e);
    }
  }, []);
  const onMeshcoreContactsShowRefreshControlChange = useScopeSafeCallback((value: boolean) => {
    setMeshcoreContactsShowRefreshControlState(value);
    try {
      localStorage.setItem(MESHCORE_CONTACTS_SHOW_REFRESH_KEY, String(value));
    } catch (e: unknown) {
      console.debug('[renderer/App] catch:', e);
    }
  }, []);
  const onMeshcoreAutoOffloadWhenFullChange = useScopeSafeCallback((value: boolean) => {
    setMeshcoreAutoOffloadWhenFullState(value);
    writeMeshcoreAutoOffloadWhenFull(value);
    if (value) setMeshcoreContactsFullAlarmDismissedState(false);
  }, []);
  const onMeshcoreContactsFullAlarmDismissedChange = useScopeSafeCallback((value: boolean) => {
    setMeshcoreContactsFullAlarmDismissedState(value);
    writeMeshcoreContactsFullAlarmDismissed(value);
  }, []);

  // ─── Auto flood advert interval (MeshCore) ───────────────────────
  const [autoFloodAdvertIntervalHours, setAutoFloodAdvertIntervalHours] = useState(() => {
    const parsed = parseStoredJson<{ autoFloodAdvertIntervalHours?: number }>(
      getAppSettingsRaw(),
      'App autoFloodAdvertIntervalHours init',
    );
    return (
      parsed?.autoFloodAdvertIntervalHours ??
      DEFAULT_APP_SETTINGS_SHARED.autoFloodAdvertIntervalHours
    );
  });
  const [autoFloodAdvertType, setAutoFloodAdvertType] = useState<'flood' | 'zeroHop'>(() => {
    const parsed = parseStoredJson<{ autoFloodAdvertType?: string }>(
      getAppSettingsRaw(),
      'App autoFloodAdvertType init',
    );
    return parsed?.autoFloodAdvertType === 'zeroHop' ? 'zeroHop' : 'flood';
  });
  const [meshcoreFloodScopeHashtag, setMeshcoreFloodScopeHashtag] = useState(() => {
    const parsed = parseStoredJson<{ meshcoreFloodScopeHashtag?: string }>(
      getAppSettingsRaw(),
      'App meshcoreFloodScopeHashtag init',
    );
    return typeof parsed?.meshcoreFloodScopeHashtag === 'string'
      ? parsed.meshcoreFloodScopeHashtag
      : DEFAULT_APP_SETTINGS_SHARED.meshcoreFloodScopeHashtag;
  });
  const latest_meshcoreFloodScopeHashtagRef = useRef(meshcoreFloodScopeHashtag);
  latest_meshcoreFloodScopeHashtagRef.current = meshcoreFloodScopeHashtag;
  const [meshcoreFloodScopePresets, setMeshcoreFloodScopePresets] = useState(() =>
    loadMeshcoreFloodScopePresets(),
  );
  const handleMeshcoreFloodScopePresetsChange = useScopeSafeCallback((presets: string[]) => {
    setMeshcoreFloodScopePresets(saveMeshcoreFloodScopePresets(presets));
  }, []);
  const [meshcoreDiscoveredSession, setMeshcoreDiscoveredSession] = useState<{
    signature: string;
    entries: DiscoveredMeshcoreRegion[];
    readAt: number;
  } | null>(null);
  const meshcoreDiscoveryGenerationRef = useRef(0);
  const meshcoreDiscoveryInFlightRef = useRef(false);

  // ─── Theme colors (localStorage overrides for @theme tokens) ─────
  useLayoutEffect(() => {
    applyThemeSurface(loadThemeSurfaceId());
    applyThemeColors(loadThemeColors());
    applyFontScale(loadFontScale());
  }, []);

  // A saved accent or fill that failed the contrast guards was put back while loading; say so
  // once, with the same notice the color picker shows.
  useEffect(() => {
    const kept = consumeThemeColorResetNotice();
    if (kept) {
      addToast(
        t(kept === 'accent' ? 'appPanel.themeAccentKept' : 'appPanel.themeFillKept'),
        'warning',
      );
    }
  }, [addToast, t]);

  useEffect(() => {
    // Defer MeshCore path-history warm load until after first paint (idle).
    const run = (): void => {
      void usePathHistoryStore.getState().loadAllFromDb();
    };
    const ric = (
      window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      }
    ).requestIdleCallback;
    if (typeof ric === 'function') {
      const id = ric(run, { timeout: 15_000 });
      return () => {
        const cancel = (window as Window & { cancelIdleCallback?: (id: number) => void })
          .cancelIdleCallback;
        cancel?.(id);
      };
    }
    const t = setTimeout(run, 2_000);
    return () => {
      clearTimeout(t);
    };
  }, []);

  useLayoutEffect(() => {
    ensureOfflineProtocolIdentities();
    void bootstrapMeshProfiles();
  }, []);

  useLayoutEffect(() => {
    initNobleBleDualRadioStartup();
  }, []);

  const [protocol, setProtocol] = useState<MeshProtocol>(() => getStoredEnabledMeshProtocol());
  const [protocolSwitchPending, startProtocolTransition] = useTransition();
  useEffect(() => {
    setVisibleMeshProtocol(protocol);
  }, [protocol]);
  /** Per-protocol Chat keep-alive (like Map) — not cleared on protocol switch. */
  const [visitedChatProtocols, setVisitedChatProtocols] = useState<ReadonlySet<MeshProtocol>>(
    () => new Set(),
  );
  const [visitedMapProtocols, setVisitedMapProtocols] = useState<ReadonlySet<MeshProtocol>>(
    () => new Set(),
  );
  const [nodeListTabVisited, setNodeListTabVisited] = useState(false);
  const [lastLoraProtocol, setLastLoraProtocol] = useState<MeshProtocol>(() =>
    protocol === 'reticulum' ? 'meshtastic' : protocol,
  );
  const [roomsTabVisited, setRoomsTabVisited] = useState(false);
  const [gamesTabVisited, setGamesTabVisited] = useState(false);
  const [rrcTabVisited, setRrcTabVisited] = useState(false);
  const [rrcHubTabVisited, setRrcHubTabVisited] = useState(false);
  const [remoteTabVisited, setRemoteTabVisited] = useState(false);
  const [nomadTabVisited, setNomadTabVisited] = useState(false);
  const [rngitTabVisited, setRngitTabVisited] = useState(false);
  const [rngitHostTabVisited, setRngitHostTabVisited] = useState(false);
  const [peersTabVisited, setPeersTabVisited] = useState(false);
  const [appTabVisited, setAppTabVisited] = useState(false);
  const visitFlagsRef = useRef<ProtocolVisitFlags>({
    rooms: false,
    games: false,
    rrc: false,
    rrcHub: false,
    remote: false,
    nomad: false,
    peers: false,
    app: false,
  });
  useEffect(() => {
    visitFlagsRef.current = {
      rooms: roomsTabVisited,
      games: gamesTabVisited,
      rrc: rrcTabVisited,
      rrcHub: rrcHubTabVisited,
      remote: remoteTabVisited,
      nomad: nomadTabVisited,
      peers: peersTabVisited,
      app: appTabVisited,
    };
  }, [
    appTabVisited,
    gamesTabVisited,
    nomadTabVisited,
    peersTabVisited,
    remoteTabVisited,
    roomsTabVisited,
    rrcHubTabVisited,
    rrcTabVisited,
  ]);
  const previousCommittedProtocolRef = useRef(protocol);
  useEffect(() => {
    const previous = previousCommittedProtocolRef.current;
    if (previous === protocol) return;
    previousCommittedProtocolRef.current = protocol;
    useDiagnosticsStore.getState().clearDiagnostics({ preserveForeignLora: true });
    localStorage.setItem(MESH_PROTOCOL_STORAGE_KEY, protocol);
  }, [protocol]);
  const [hiddenProtocols, setHiddenProtocols] = useState<MeshProtocol[]>(loadHiddenProtocols);
  const enabledProtocols = useMemo(() => enabledProtocolsFrom(hiddenProtocols), [hiddenProtocols]);
  const reticulumEnabled = enabledProtocols.includes('reticulum');
  const handleHiddenProtocolsChange = useScopeSafeCallback((hidden: MeshProtocol[]) => {
    setHiddenProtocols((prev) =>
      prev.length === hidden.length && prev.every((p) => hidden.includes(p)) ? prev : hidden,
    );
    window.dispatchEvent(new CustomEvent('mesh-client:hidden-protocols', { detail: hidden }));
  }, []);

  const protocolConnect = useProtocolConnect();
  const latest_protocolConnectRef = useRef(protocolConnect);
  latest_protocolConnectRef.current = protocolConnect;
  const protocolDisconnect = useProtocolDisconnect();
  const latest_protocolDisconnectRef = useRef(protocolDisconnect);
  latest_protocolDisconnectRef.current = protocolDisconnect;
  const allConnectionActions = useAllProtocolConnectionActions();
  const latest_allConnectionActionsRef = useRef(allConnectionActions);
  latest_allConnectionActionsRef.current = allConnectionActions;
  const meshtasticConnection = allConnectionActions.meshtastic;
  const meshcoreConnection = allConnectionActions.meshcore;
  const reticulumConnection = allConnectionActions.reticulum;
  const meshcomConnection = allConnectionActions.meshcom;
  const startReticulumStack = useScopeSafeCallback(
    () => latest_allConnectionActionsRef.current.reticulum.connectAutomatic('http'),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [reticulumConnection],
  );
  /** UI Start after Stop — clears shared suppress so connect() is allowed. Autostart must not use this. */
  const startReticulumStackManual = useScopeSafeCallback(() => {
    setReticulumManualStackStopSuppress(false);
    return latest_allConnectionActionsRef.current.reticulum.connectAutomatic('http');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [reticulumConnection]);

  usePowerRecovery({
    callbacksByProtocol: {
      meshtastic: {
        onPowerSuspend: meshtasticRuntime.onPowerSuspend,
        onPowerResume: meshtasticRuntime.onPowerResume,
      },
      meshcore: {
        onPowerSuspend: meshcoreRuntime.onPowerSuspend,
        onPowerResume: meshcoreRuntime.onPowerResume,
      },
      reticulum: {
        onPowerSuspend: reticulumRuntime.onPowerSuspend,
        onPowerResume: reticulumRuntime.onPowerResume,
      },
      meshcom: {
        onPowerSuspend: meshcomRuntime.onPowerSuspend,
        onPowerResume: meshcomRuntime.onPowerResume,
      },
    },
    hiddenProtocols,
  });
  useRendererHeartbeat();
  useConnectionHistoryRecorder();
  useConnectionDiagnosticsRecorder();
  useFirstRunWizardLauncher();
  useConversationMuteMqttIdentity();
  useRemapPersistedReticulumDmMutes();
  useEffect(() => {
    registerStoreMemoryGauges();
    startRendererPerfTelemetry();
    const stopSampler = startCoiMemorySampler();
    return () => {
      stopSampler();
      stopRendererPerfTelemetry();
    };
  }, []);
  useEffect(() => {
    recordRendererAppRender();
  });
  useWeatherForecastIngest();
  const serviceAnnouncements = useServiceAnnouncements();
  useSerialServiceListeners();
  useSpellcheckReplaceSync();

  const allPanelActions = useAllProtocolPanelActions({
    meshtastic: meshtasticRuntime,
    meshcore: meshcoreRuntime,
    reticulum: reticulumRuntime,
    meshcom: meshcomRuntime,
  });
  const latest_allPanelActionsRef = useRef(allPanelActions);
  latest_allPanelActionsRef.current = allPanelActions;
  const meshtasticPanelActions = allPanelActions.meshtastic as ReturnType<
    typeof useMeshtasticPanelActions
  >;
  const latest_meshtasticPanelActionsRef = useRef(meshtasticPanelActions);
  latest_meshtasticPanelActionsRef.current = meshtasticPanelActions;
  const meshcorePanelActions = allPanelActions.meshcore as ReturnType<
    typeof useMeshcorePanelActions
  >;
  const latest_meshcorePanelActionsRef = useRef(meshcorePanelActions);
  latest_meshcorePanelActionsRef.current = meshcorePanelActions;
  const meshcomPanelActions = allPanelActions.meshcom as ReturnType<typeof useMeshcomPanelActions>;
  const latest_meshcomPanelActionsRef = useRef(meshcomPanelActions);
  latest_meshcomPanelActionsRef.current = meshcomPanelActions;
  const reticulumPanelActions = allPanelActions.reticulum as ReturnType<
    typeof useReticulumPanelActions
  >;
  const latest_reticulumPanelActionsRef = useRef(reticulumPanelActions);
  latest_reticulumPanelActionsRef.current = reticulumPanelActions;
  useScheduledBroadcastScheduler({ sendRoomPost: meshcorePanelActions.sendRoomPost });
  const activeFacade = useProtocolFacade(protocol, allPanelActions, allConnectionActions);
  const panelActions = activeFacade.panel.actions;
  const latest_panelActionsRef = useRef(panelActions);
  latest_panelActionsRef.current = panelActions;
  const {
    identityIdByProtocol,
    focusedIdentityId,
    reticulumIdentityId,
    capabilities: activeProtocolCapabilities,
    connection: activeConnection,
  } = activeFacade;
  useLocalApiBridge(focusedIdentityId);
  useLocalApiEvents(focusedIdentityId);
  const meshtasticIdentityId = identityIdByProtocol.meshtastic;
  const meshcoreIdentityId = identityIdByProtocol.meshcore;
  const meshcomIdentityId = identityIdByProtocol.meshcom;
  const { latestBucketRef: latest_meshtasticNodesByIdRef, uiNodes: meshtasticUiNodes } =
    useIdentityNodeViews(meshtasticIdentityId);
  const { latestBucketRef: latest_meshcoreNodesByIdRef, uiNodes: meshcoreUiNodes } =
    useIdentityNodeViews(meshcoreIdentityId);
  const { latestBucketRef: latest_meshcomNodesByIdRef, uiNodes: meshcomUiNodes } =
    useIdentityNodeViews(meshcomIdentityId);
  /** Raw store rows for MECP watchers (not the Chat UI pipeline). */
  const meshtasticStoreMessages = useMessages(meshtasticIdentityId);
  const latest_meshtasticStoreMessagesRef = useRef(meshtasticStoreMessages);
  latest_meshtasticStoreMessagesRef.current = meshtasticStoreMessages;
  const meshcoreStoreMessages = useMessages(meshcoreIdentityId);
  const latest_meshcoreStoreMessagesRef = useRef(meshcoreStoreMessages);
  latest_meshcoreStoreMessagesRef.current = meshcoreStoreMessages;
  const reticulumStoreMessages = useMessages(reticulumIdentityId);
  const latest_reticulumStoreMessagesRef = useRef(reticulumStoreMessages);
  latest_reticulumStoreMessagesRef.current = reticulumStoreMessages;
  // Persist slot holds hydrated history; ConnectionDriver may also write live rows under id-*.
  const meshcomPersistId = meshcomPersistIdentityId();
  const meshcomPersistStoreMessages = useMessages(meshcomPersistId);
  const latest_meshcomPersistStoreMessagesRef = useRef(meshcomPersistStoreMessages);
  latest_meshcomPersistStoreMessagesRef.current = meshcomPersistStoreMessages;
  const meshcomLiveStoreMessages = useMessages(
    meshcomIdentityId && meshcomIdentityId !== meshcomPersistId ? meshcomIdentityId : null,
  );
  const latest_meshcomLiveStoreMessagesRef = useRef(meshcomLiveStoreMessages);
  latest_meshcomLiveStoreMessagesRef.current = meshcomLiveStoreMessages;
  const meshcomStoreMessages = useMemo(() => {
    if (latest_meshcomLiveStoreMessagesRef.current.length === 0)
      return latest_meshcomPersistStoreMessagesRef.current;
    if (latest_meshcomPersistStoreMessagesRef.current.length === 0)
      return latest_meshcomLiveStoreMessagesRef.current;
    const byId = new Map<string, (typeof meshcomPersistStoreMessages)[number]>();
    for (const msg of latest_meshcomPersistStoreMessagesRef.current) byId.set(msg.id, msg);
    for (const msg of latest_meshcomLiveStoreMessagesRef.current) byId.set(msg.id, msg);
    return [...byId.values()];
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [meshcomPersistStoreMessages, meshcomLiveStoreMessages]);
  const latest_meshcomStoreMessagesRef = useRef(meshcomStoreMessages);
  latest_meshcomStoreMessagesRef.current = meshcomStoreMessages;
  const meshtasticLiveChannelKeyByIndex = useMemo(
    () => buildMeshtasticChannelKeyByIndex(latest_meshtasticRuntimeRef.current.channelConfigs),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshtasticRuntime.channelConfigs],
  );
  const meshcoreLiveChannelKeyByIndex = useMemo(
    () => buildMeshcoreChannelKeyByIndex(latest_meshcoreRuntimeRef.current.channels),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshcoreRuntime.channels],
  );
  const meshtasticRadioNodeId = meshtasticRuntime.state.myNodeNum;
  const meshcoreRadioNodeId = meshcoreRuntime.state.myNodeNum;
  const meshcoreDefaultFloodScopeSupported = isMeshcoreDefaultFloodScopeSupported(
    meshcoreRuntime.state.companionProtocolVersion,
  );
  const meshcoreDefaultFloodScopeKnown =
    meshcoreRuntime.state.meshcoreDefaultFloodScopeVerified === true;
  // Meshtastic `Primary` is a real programmed list once the radio is configured. MeshCore
  // promotes `configured` after contacts, before the channel dump, so dump-ready is raw slots.
  const meshtasticLiveChannelDumpReady =
    meshtasticRuntime.state.status === 'configured' || meshtasticRuntime.state.status === 'stale';
  const meshcoreLiveChannelDumpReady = meshcoreRuntime.channelDumpComplete;
  const meshcoreChannelDumpSendReady = meshcoreRuntime.channelDumpSendReady;
  const meshcoreChannelDumpIncomplete =
    meshcoreRuntime.channelDumpReady && !meshcoreLiveChannelDumpReady;
  const meshtasticRfChannelDumpReady =
    meshtasticRuntime.state.status === 'disconnected' || meshtasticLiveChannelDumpReady;
  // MeshCom promotes `configured` on attach, before Serial/BLE/NET Console settings land.
  const meshcomLiveChannelDumpReady = isMeshcomLiveChannelDumpReady({
    connectionType: meshcomRuntime.state.connectionType,
    settingsComplete: meshcomPanelActions.deviceCommands.settings?.complete === true,
  });
  const meshtasticRestoredLayout = useMemo(
    () => loadLastChannelLayout('meshtastic', getActiveMeshProfileHistoryIdentityId('meshtastic')),
    // Reload after a live dump persists a new snapshot, and after a profile identity change.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- history identity is read from the profile store.
    [meshtasticIdentityId, meshtasticRuntime.channelConfigs, meshtasticRuntime.channels],
  );
  const meshcoreRestoredLayout = useMemo(
    () => loadLastChannelLayout('meshcore', getActiveMeshProfileHistoryIdentityId('meshcore')),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- history identity is read from the profile store.
    [meshcoreIdentityId, meshcoreRuntime.channels, meshcoreRuntime.restoredChatChannels],
  );
  const meshtasticChatChannelView = useMemo(
    () =>
      resolveDisconnectedChatChannels({
        liveChannels: latest_meshtasticRuntimeRef.current.channels,
        liveKeyByIndex: meshtasticLiveChannelKeyByIndex,
        liveRadioNodeId: meshtasticRadioNodeId,
        restored: meshtasticLiveChannelDumpReady ? null : meshtasticRestoredLayout,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [
      meshtasticLiveChannelDumpReady,
      meshtasticLiveChannelKeyByIndex,
      meshtasticRadioNodeId,
      meshtasticRestoredLayout,
      meshtasticRuntime.channels,
    ],
  );
  const meshcoreLiveChatChannels = useMemo(
    () => meshcoreConfiguredChatChannels(latest_meshcoreRuntimeRef.current.channels),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshcoreRuntime.channels],
  );
  const meshcoreChatChannelView = useMemo(() => {
    const runtime = latest_meshcoreRuntimeRef.current;
    const restored =
      meshcoreRestoredLayout ??
      (runtime.restoredChatChannels?.length
        ? {
            radioNodeId: runtime.channelListNodeId ?? 0,
            channels: runtime.restoredChatChannels,
            keyByIndex: runtime.restoredChannelKeyByIndex ?? {},
          }
        : null);
    if (meshcoreChannelDumpIncomplete) {
      return mergeIncompleteDumpChatChannels({
        liveChannels: meshcoreLiveChatChannels,
        liveKeyByIndex: meshcoreLiveChannelKeyByIndex,
        liveRadioNodeId: meshcoreRadioNodeId,
        restored: resolveDisconnectedChatChannels({
          liveChannels: [],
          liveKeyByIndex: {},
          liveRadioNodeId: meshcoreRadioNodeId,
          restored,
        }),
      });
    }
    return resolveDisconnectedChatChannels({
      liveChannels: meshcoreLiveChatChannels,
      liveKeyByIndex: meshcoreLiveChannelKeyByIndex,
      liveRadioNodeId: meshcoreRadioNodeId,
      restored: meshcoreLiveChannelDumpReady ? null : restored,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [
    meshcoreChannelDumpIncomplete,
    meshcoreLiveChannelDumpReady,
    meshcoreLiveChannelKeyByIndex,
    meshcoreLiveChatChannels,
    meshcoreRadioNodeId,
    meshcoreRestoredLayout,
    meshcoreRuntime.channelListNodeId,
    meshcoreRuntime.restoredChannelKeyByIndex,
    meshcoreRuntime.restoredChatChannels,
  ]);
  const meshtasticHistoryChatChannels = useMemo(
    () =>
      chatChannelsFromHistory({
        protocol: 'meshtastic',
        messages: latest_meshtasticStoreMessagesRef.current.map((record) => ({
          channel: record.channelIndex,
          channelKey: record.channelKey,
          radioNodeId: record.radioNodeId,
          to: record.to,
          roomServerId: record.roomServerId,
          receivedAt: record.receivedAt,
          timestamp: record.timestamp,
        })),
        nameForIndex: (index) => t('charts.channelN', { n: index }),
      }),
    // Identity changes reload history chips for the active mesh profile.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; identity is the history partition key.
    [meshtasticIdentityId, meshtasticStoreMessages, t],
  );
  const meshcoreHistoryChatChannels = useMemo(
    () =>
      chatChannelsFromHistory({
        protocol: 'meshcore',
        messages: latest_meshcoreStoreMessagesRef.current.map((record) => ({
          channel: record.channelIndex,
          channelKey: record.channelKey,
          radioNodeId: record.radioNodeId,
          to: record.to,
          roomServerId: record.roomServerId,
          receivedAt: record.receivedAt,
          timestamp: record.timestamp,
        })),
        nameForIndex: (index) => (index === 0 ? 'Public' : t('charts.channelN', { n: index })),
      }),
    // Identity changes reload history chips for the active mesh profile.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- identity is the history partition key.
    [meshcoreIdentityId, meshcoreStoreMessages, t],
  );
  const meshtasticDisconnectedChatChannels = useMemo(() => {
    if (meshtasticLiveChannelDumpReady) return meshtasticChatChannelView;
    if (meshtasticRestoredLayout) return meshtasticChatChannelView;
    return applyDisconnectedHistoryChannelFallback({
      view: meshtasticChatChannelView,
      history: meshtasticHistoryChatChannels,
      treatPlaceholderAsEmpty: true,
    });
  }, [
    meshtasticChatChannelView,
    meshtasticHistoryChatChannels,
    meshtasticLiveChannelDumpReady,
    meshtasticRestoredLayout,
  ]);
  const meshcoreDisconnectedChatChannels = useMemo(() => {
    if (meshcoreLiveChannelDumpReady) return meshcoreChatChannelView;
    if (meshcoreRestoredLayout) return meshcoreChatChannelView;
    return applyDisconnectedHistoryChannelFallback({
      view: meshcoreChatChannelView,
      history: meshcoreHistoryChatChannels,
    });
  }, [
    meshcoreChatChannelView,
    meshcoreHistoryChatChannels,
    meshcoreLiveChannelDumpReady,
    meshcoreRestoredLayout,
  ]);
  const meshtasticChannelKeyByIndex = meshtasticLiveChannelDumpReady
    ? meshtasticDisconnectedChatChannels.keyByIndex
    : (meshtasticRestoredLayout?.keyByIndex ?? {});
  const meshcoreChannelKeyByIndex =
    meshcoreLiveChannelDumpReady || meshcoreChannelDumpIncomplete
      ? meshcoreDisconnectedChatChannels.keyByIndex
      : (meshcoreRestoredLayout?.keyByIndex ?? {});
  /** Retained owner of MeshCore channel chips after disconnect (`myNodeNum` is 0 then). */
  const meshcoreChannelListNodeId =
    meshcoreRuntime.channelListNodeId ?? meshcoreDisconnectedChatChannels.radioNodeId;
  const meshtasticRemapCtx = useRetainedChannelRemapContext(
    meshtasticChannelKeyByIndex,
    meshtasticLiveChannelDumpReady && meshtasticRadioNodeId > 0
      ? meshtasticRadioNodeId
      : meshtasticDisconnectedChatChannels.radioNodeId,
  );
  const meshcoreRemapCtx = useRetainedChannelRemapContext(
    meshcoreChannelKeyByIndex,
    meshcoreLiveChannelDumpReady && meshcoreRadioNodeId > 0
      ? meshcoreRadioNodeId
      : meshcoreChannelListNodeId != null && meshcoreChannelListNodeId > 0
        ? meshcoreChannelListNodeId
        : null,
  );
  useLiveChannelKeysSync({
    protocol: 'meshtastic',
    identityId: meshtasticIdentityId,
    radioNodeId: meshtasticRadioNodeId,
    keyByIndex: meshtasticRadioNodeId > 0 ? meshtasticLiveChannelKeyByIndex : {},
  });
  useLiveChannelKeysSync({
    protocol: 'meshcore',
    identityId: meshcoreIdentityId,
    radioNodeId: meshcoreRadioNodeId,
    // While disconnected, do not publish retained chips as a live radio (also backfills SQLite).
    keyByIndex: meshcoreRadioNodeId > 0 ? meshcoreLiveChannelKeyByIndex : {},
  });
  useMeshcoreChannelsDeviceSync({
    identityId: meshcoreIdentityId,
    channels: meshcoreRuntime.channels,
  });
  const meshtasticUiMessages = useProtocolChatMessages('meshtastic', meshtasticIdentityId, {
    remap: meshtasticRemapCtx,
  });
  const latest_meshtasticUiMessagesRef = useRef(meshtasticUiMessages);
  latest_meshtasticUiMessagesRef.current = meshtasticUiMessages;
  const meshcoreUiMessagesRaw = useProtocolChatMessages('meshcore', meshcoreIdentityId, {
    remap: meshcoreRemapCtx,
    meshcoreSelfNodeId: meshcoreRuntime.selfNodeId,
  });
  const latest_meshcoreUiMessagesRawRef = useRef(meshcoreUiMessagesRaw);
  latest_meshcoreUiMessagesRawRef.current = meshcoreUiMessagesRaw;
  const reticulumUiMessages = useProtocolChatMessages('reticulum', reticulumIdentityId);
  const latest_reticulumUiMessagesRef = useRef(reticulumUiMessages);
  latest_reticulumUiMessagesRef.current = reticulumUiMessages;
  const meshcomUiMessages = useProtocolChatMessages('meshcom', meshcomIdentityId);
  const latest_meshcomUiMessagesRef = useRef(meshcomUiMessages);
  latest_meshcomUiMessagesRef.current = meshcomUiMessages;
  const latest_meshtasticUiNodesRef = useRef(meshtasticUiNodes);
  latest_meshtasticUiNodesRef.current = meshtasticUiNodes;
  const latest_meshcoreUiNodesRef = useRef(meshcoreUiNodes);
  latest_meshcoreUiNodesRef.current = meshcoreUiNodes;
  // Device-local "Meshcomod" replies belong in the dedicated Terminal tab, never in Chat DMs.
  const meshcoreUiMessages = useMemo(
    () =>
      filterMeshcoreLocalTerminalMessages(
        latest_meshcoreUiMessagesRawRef.current,
        latest_meshcoreUiNodesRef.current,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshcoreUiMessagesRaw, meshcoreUiNodes],
  );
  const latest_meshcoreUiMessagesRef = useRef(meshcoreUiMessages);
  latest_meshcoreUiMessagesRef.current = meshcoreUiMessages;
  const latest_meshcomUiNodesRef = useRef(meshcomUiNodes);
  latest_meshcomUiNodesRef.current = meshcomUiNodes;
  const meshcoreRadioSignature = useIdentityStore((s) =>
    meshcoreIdentityId ? s.identities[meshcoreIdentityId]?.signature : undefined,
  );
  const meshcoreLoadedDiscoveredCache = useMemo(
    () => loadDiscoveredMeshcoreRegions(meshcoreRadioSignature),
    [meshcoreRadioSignature],
  );
  const meshcoreDiscoveredRegions = useMemo(() => {
    if (
      meshcoreDiscoveredSession != null &&
      meshcoreDiscoveredSession.signature === meshcoreRadioSignature
    ) {
      return meshcoreDiscoveredSession.entries;
    }
    return meshcoreLoadedDiscoveredCache?.entries ?? [];
  }, [meshcoreDiscoveredSession, meshcoreLoadedDiscoveredCache, meshcoreRadioSignature]);
  const meshcoreDiscoveredRegionsReadAt = useMemo(() => {
    if (
      meshcoreDiscoveredSession != null &&
      meshcoreDiscoveredSession.signature === meshcoreRadioSignature
    ) {
      return meshcoreDiscoveredSession.readAt;
    }
    return meshcoreLoadedDiscoveredCache?.readAt ?? null;
  }, [meshcoreDiscoveredSession, meshcoreLoadedDiscoveredCache, meshcoreRadioSignature]);
  const meshcoreDiscoveredRegionsRef = useRef(meshcoreDiscoveredRegions);
  const meshcoreDiscoveredRegionsReadAtRef = useRef(meshcoreDiscoveredRegionsReadAt);
  const meshcoreConnectionStatusRef = useRef(meshcoreRuntime.state.status);
  const meshcoreIdentityIdRef = useRef(meshcoreIdentityId);
  useEffect(() => {
    meshcoreDiscoveredRegionsRef.current = meshcoreDiscoveredRegions;
    meshcoreDiscoveredRegionsReadAtRef.current = meshcoreDiscoveredRegionsReadAt;
    meshcoreConnectionStatusRef.current = latest_meshcoreRuntimeRef.current.state.status;
    meshcoreIdentityIdRef.current = meshcoreIdentityId;
  }, [
    meshcoreDiscoveredRegions,
    meshcoreDiscoveredRegionsReadAt,
    meshcoreIdentityId,
    meshcoreRuntime.state.status,
  ]);
  const discoverMeshcoreRegionsForRadio = useScopeSafeCallback(
    async (
      signal: AbortSignal,
      onProgress: (progress: MeshcoreRegionDiscoveryProgress) => void,
    ): Promise<
      MeshcoreRegionDiscoveryRun & {
        skipped: readonly { nodeId: number; reason: 'no-pubkey' }[];
      }
    > => {
      if (meshcoreDiscoveryInFlightRef.current) {
        return {
          entries: meshcoreDiscoveredRegionsRef.current,
          readAt: meshcoreDiscoveredRegionsReadAtRef.current ?? Date.now(),
          truncatedSources: [],
          skipped: [],
          failed: [],
          cancelled: true,
        };
      }
      meshcoreDiscoveryInFlightRef.current = true;
      const identityAtStart = meshcoreIdentityIdRef.current;
      const signatureAtStart = meshcoreRadioSignature;
      const generation = ++meshcoreDiscoveryGenerationRef.current;
      const isCurrent = () =>
        generation === meshcoreDiscoveryGenerationRef.current &&
        meshcoreIdentityIdRef.current === identityAtStart &&
        isMeshcoreRegionDiscoveryStatusCurrent(meshcoreConnectionStatusRef.current);
      try {
        const { candidates, skipped } = selectMeshcoreRegionDiscoveryCandidates(
          latest_meshcoreUiNodesRef.current.values(),
          {
            selfNodeId: meshcoreRadioNodeId > 0 ? meshcoreRadioNodeId : null,
            resolvePublicKey: (nodeId) =>
              hexToBytesExact(
                latest_meshcoreUiNodesRef.current
                  .get(nodeId)
                  ?.public_key_hex?.replace(/\s/g, '')
                  .toLowerCase(),
                32,
              ) ?? null,
          },
        );
        const run = await discoverMeshcoreRegions({
          candidates,
          query: latest_meshcoreRuntimeRef.current.queryAnonRegions,
          isCurrent,
          signal,
          onProgress,
        });
        if (run.cancelled || !signatureAtStart || !isCurrent()) {
          return { ...run, skipped };
        }
        if (!shouldPersistDiscoveredMeshcoreRegions(run)) {
          return { ...run, skipped };
        }
        const nextCache = {
          version: 1 as const,
          readAt: run.readAt,
          entries: [...run.entries],
          truncatedSources: [...run.truncatedSources],
        };
        saveDiscoveredMeshcoreRegions(signatureAtStart, nextCache);
        setMeshcoreDiscoveredSession({
          signature: signatureAtStart,
          entries: run.entries,
          readAt: run.readAt,
        });
        return { ...run, skipped };
      } finally {
        meshcoreDiscoveryInFlightRef.current = false;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [
      meshcoreRadioNodeId,
      meshcoreRadioSignature,
      meshcoreRuntime.queryAnonRegions,
      meshcoreUiNodes,
    ],
  );
  const { uiNodes: reticulumUiNodes } = useIdentityNodeViews(reticulumIdentityId);
  const latest_reticulumUiNodesRef = useRef(reticulumUiNodes);
  latest_reticulumUiNodesRef.current = reticulumUiNodes;
  const reticulumPathPeerCount = useReticulumPeerStore((s) =>
    protocol === 'reticulum' ? s.peers.size : 0,
  );

  // Prefetch MeshCom codecs when the protocol is enabled so the first CM switch
  // does not block on the lazy chunk (same class of hitch as MC→RN sidecar warm-up).
  useEffect(() => {
    if (!enabledProtocols.includes('meshcom')) return;
    void import('./lib/protocols/meshcomProtocolLoader').then(({ ensureMeshcomProtocolLoaded }) =>
      ensureMeshcomProtocolLoaded(),
    );
  }, [enabledProtocols]);

  const meshtasticDbRefresh = useProtocolDbRefresh('meshtastic', meshtasticIdentityId);
  const meshcoreDbRefresh = useProtocolDbRefresh('meshcore', meshcoreIdentityId);
  const reticulumDbRefresh = useProtocolDbRefresh('reticulum', reticulumIdentityId);
  const meshcomDbRefresh = useProtocolDbRefresh('meshcom', meshcomIdentityId);
  const { refreshAllFromDb: refreshMeshtasticAllFromDb } = meshtasticDbRefresh;
  const { refreshAllFromDb: refreshMeshcoreAllFromDb } = meshcoreDbRefresh;
  const { refreshAllFromDb: refreshReticulumAllFromDb } = reticulumDbRefresh;

  // Wait for startup prune before first hydrate (avoids double hydrate). Stagger active protocol first.
  const [startupPruneDone, setStartupPruneDone] = useState(false);
  const hydratedProtocolsRef = useRef(new Set<MeshProtocol>());
  /** Active-first hydrate ordering without re-running the effect on every protocol switch. */
  const hydrateActiveProtocolRef = useRef(protocol);
  useEffect(() => {
    hydrateActiveProtocolRef.current = protocol;
  }, [protocol]);

  useAppStartupDbPrune(
    useScopeSafeCallback(() => {
      ensureOfflineProtocolIdentities();
      markLaunchMilestone('pruneDone');
      setStartupPruneDone(true);
      scheduleReticulumVacuumIfNeeded();
      scheduleDbMaintenanceIfNeeded();
    }, []),
  );

  useEffect(() => {
    if (!startupPruneDone) return;
    let cancelled = false;
    let idleId: number | undefined;
    let idleTimeout: ReturnType<typeof setTimeout> | undefined;
    const identityByProtocol: Record<MeshProtocol, string | null | undefined> = {
      meshtastic: meshtasticIdentityId,
      meshcore: meshcoreIdentityId,
      reticulum: reticulumIdentityId,
      meshcom: identityIdByProtocol.meshcom,
    };
    const refreshByProtocol: Record<MeshProtocol, () => Promise<void>> = {
      meshtastic: refreshMeshtasticAllFromDb,
      meshcore: refreshMeshcoreAllFromDb,
      reticulum: refreshReticulumAllFromDb,
      meshcom: async () => {
        const id = identityIdByProtocol.meshcom;
        if (!id) return;
        await hydrateIdentityStoresFromDb('meshcom', id);
      },
    };

    const shouldSkipProtocol = (p: MeshProtocol): boolean => {
      if (hydratedProtocolsRef.current.has(p)) return true;
      // MeshCore mount reload is authoritative for cold identity-store hydrate.
      if (p === 'meshcore' && hasMeshcoreColdStoreHydrated(identityByProtocol.meshcore)) {
        hydratedProtocolsRef.current.add(p);
        return true;
      }
      return false;
    };

    const hydrateOne = async (p: MeshProtocol): Promise<boolean> => {
      if (cancelled || shouldSkipProtocol(p)) return false;
      const id = identityByProtocol[p];
      if (!id) return false;
      if (p === 'meshcore' && (await awaitMeshcoreColdStoreHydrationIfInFlight(id))) {
        hydratedProtocolsRef.current.add(p);
        return false;
      }
      if (cancelled || shouldSkipProtocol(p)) return false;
      hydratedProtocolsRef.current.add(p);
      try {
        await refreshByProtocol[p]();
        return true;
      } catch (e: unknown) {
        hydratedProtocolsRef.current.delete(p);
        console.warn(`mcL0332 [App] startup hydrate ${p} failed ` + errLikeToLogString(e));
        return false;
      }
    };

    const scheduleIdle = (run: () => void): void => {
      const ric = (
        window as Window & {
          requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        }
      ).requestIdleCallback;
      if (typeof ric === 'function') {
        idleId = ric(run, { timeout: 5_000 });
        return;
      }
      idleTimeout = setTimeout(run, 0);
    };

    const waitIdle = (): Promise<void> =>
      new Promise((resolve) => {
        scheduleIdle(() => {
          idleId = undefined;
          idleTimeout = undefined;
          resolve();
        });
      });

    void (async () => {
      const activeProtocol = hydrateActiveProtocolRef.current;
      const others = REGISTERED_MESH_PROTOCOLS.filter((p) => p !== activeProtocol);
      const didActive = await hydrateOne(activeProtocol);
      if (cancelled) return;
      // Only count a hydrate performed by this effect — not a prior skip/ref hit.
      if (didActive) {
        markLaunchMilestone('activeHydrateDone');
      }
      for (const p of others) {
        if (cancelled) return;
        if (shouldSkipProtocol(p) || !identityByProtocol[p]) continue;
        await waitIdle();
        if (cancelled) return;
        await hydrateOne(p);
      }
      if (!cancelled) markLaunchMilestone('inactiveHydrateDone');
    })();
    return () => {
      cancelled = true;
      if (idleId != null) {
        (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback?.(
          idleId,
        );
      }
      if (idleTimeout != null) clearTimeout(idleTimeout);
    };
  }, [
    startupPruneDone,
    meshtasticIdentityId,
    meshcoreIdentityId,
    reticulumIdentityId,
    identityIdByProtocol.meshcom,
    refreshMeshtasticAllFromDb,
    refreshMeshcoreAllFromDb,
    refreshReticulumAllFromDb,
  ]);

  useEffect(() => {
    if (!meshcoreIdentityId) return;
    const selfNum = useIdentityStore.getState().identities[meshcoreIdentityId]?.selfNodeNum;
    if (selfNum != null && selfNum > 0) {
      persistMeshcoreSelfNodeId(selfNum);
    }
  }, [meshcoreIdentityId]);

  useRrcStartupAutoConnect();
  const openReticulumPropagationSettingsRef = useRef<() => void>(() => {});
  const openReticulumPropagationSettings = useScopeSafeCallback(() => {
    openReticulumPropagationSettingsRef.current();
  }, []);
  const sendMessage = useSendMessage(focusedIdentityId, openReticulumPropagationSettings);
  const sendMeshtasticMessage = useSendMessage(meshtasticIdentityId);
  const sendMeshcoreMessage = useSendMessage(meshcoreIdentityId);
  const sendReticulumMessage = useSendMessage(
    reticulumIdentityId,
    openReticulumPropagationSettings,
  );
  const sendMeshcomMessage = useSendMessage(meshcomIdentityId);
  const meshtasticConnectionView = useConnectionView(meshtasticIdentityId);
  const meshcoreConnectionView = useConnectionView(meshcoreIdentityId);
  const reticulumConnectionView = useConnectionView(reticulumIdentityId);
  const meshcomConnectionView = useConnectionView(meshcomIdentityId);
  const meshtasticChannelSendBlockedUntilDump = isChannelSendBlockedUntilLiveDump({
    operational:
      meshtasticRuntime.state.status === 'configured' || meshtasticRuntime.state.status === 'stale',
    liveDumpReady: meshtasticRfChannelDumpReady,
    sendAvailable: isChatOutboxSendAvailable('meshtastic', meshtasticConnectionView),
  });
  const meshcoreChannelSendBlockedUntilDump = isChannelSendBlockedUntilLiveDump({
    operational:
      meshcoreRuntime.state.status === 'configured' || meshcoreRuntime.state.status === 'stale',
    liveDumpReady: meshcoreChannelDumpSendReady,
  });
  const meshcomChannelSendBlockedUntilDump = isChannelSendBlockedUntilLiveDump({
    operational:
      meshcomRuntime.state.status === 'configured' || meshcomRuntime.state.status === 'stale',
    liveDumpReady: meshcomLiveChannelDumpReady,
    sendAvailable: isChatOutboxSendAvailable('meshcom', meshcomConnectionView),
  });
  useLayoutEffect(() => {
    publishChannelSendBlockedUntilDump({
      meshtastic: meshtasticChannelSendBlockedUntilDump,
      meshcore: meshcoreChannelSendBlockedUntilDump,
      meshcom: meshcomChannelSendBlockedUntilDump,
    });
  }, [
    meshtasticChannelSendBlockedUntilDump,
    meshcoreChannelSendBlockedUntilDump,
    meshcomChannelSendBlockedUntilDump,
  ]);
  /**
   * Per-protocol startup RF auto-connect pending state. Seed from remembered connections so
   * the first render already defers the startup location prompt before the coordinator effect.
   */
  const [rfAutoConnectPending, setRfAutoConnectPending] = useState<
    Record<ProtocolRfAutoConnectId, boolean>
  >(() => ({
    meshtastic:
      enabledProtocols.includes('meshtastic') &&
      meshtasticConnectionView.state.status === 'disconnected' &&
      loadLastConnection('meshtastic') != null,
    meshcore:
      enabledProtocols.includes('meshcore') &&
      meshcoreConnectionView.state.status === 'disconnected' &&
      loadLastConnection('meshcore') != null,
    meshcom:
      enabledProtocols.includes('meshcom') &&
      meshcomConnectionView.state.status === 'disconnected' &&
      loadLastConnection('meshcom') != null,
  }));
  const handleRfAutoConnectPendingChange = useScopeSafeCallback(
    (target: ProtocolRfAutoConnectId, pending: boolean) => {
      setRfAutoConnectPending((prev) =>
        prev[target] === pending ? prev : { ...prev, [target]: pending },
      );
    },
    [],
  );

  const meshtasticCapabilities = useRadioProvider('meshtastic');
  const meshcoreCapabilities = useRadioProvider('meshcore');
  const reticulumCapabilities = useRadioProvider('reticulum');
  const meshcomCapabilities = useRadioProvider('meshcom');
  useEffect(() => {
    if (!reticulumCapabilities.hasReticulumInterfaceConfig) {
      skipReticulumStartupAutostartGate();
    }
  }, [reticulumCapabilities.hasReticulumInterfaceConfig]);
  const capabilitiesByProtocol = useMemo(
    () =>
      protocolRecord(
        meshtasticCapabilities,
        meshcoreCapabilities,
        reticulumCapabilities,
        meshcomCapabilities,
      ),
    [meshtasticCapabilities, meshcoreCapabilities, reticulumCapabilities, meshcomCapabilities],
  );
  const tabsByProtocol = useMemo(
    () =>
      protocolRecord(
        computeTabMappings(t, 'meshtastic', meshtasticCapabilities),
        computeTabMappings(t, 'meshcore', meshcoreCapabilities),
        computeTabMappings(t, 'reticulum', reticulumCapabilities),
        computeTabMappings(t, 'meshcom', meshcomCapabilities),
      ),
    [t, meshtasticCapabilities, meshcoreCapabilities, reticulumCapabilities, meshcomCapabilities],
  );
  const uiNodesByProtocol = useMemo(
    () =>
      protocolRecord(
        latest_meshtasticUiNodesRef.current,
        latest_meshcoreUiNodesRef.current,
        latest_reticulumUiNodesRef.current,
        latest_meshcomUiNodesRef.current,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshtasticUiNodes, meshcoreUiNodes, reticulumUiNodes, meshcomUiNodes],
  );
  const latest_uiNodesByProtocolRef = useRef(uiNodesByProtocol);
  latest_uiNodesByProtocolRef.current = uiNodesByProtocol;
  const uiMessagesByProtocol = useMemo(
    () =>
      protocolRecord(
        latest_meshtasticUiMessagesRef.current,
        latest_meshcoreUiMessagesRef.current,
        latest_reticulumUiMessagesRef.current,
        latest_meshcomUiMessagesRef.current,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshtasticUiMessages, meshcoreUiMessages, reticulumUiMessages, meshcomUiMessages],
  );
  const latest_uiMessagesByProtocolRef = useRef(uiMessagesByProtocol);
  latest_uiMessagesByProtocolRef.current = uiMessagesByProtocol;
  const connectionViewByProtocol = useMemo(
    () =>
      protocolRecord(
        meshtasticConnectionView,
        meshcoreConnectionView,
        reticulumConnectionView,
        meshcomConnectionView,
      ),
    [
      meshtasticConnectionView,
      meshcoreConnectionView,
      reticulumConnectionView,
      meshcomConnectionView,
    ],
  );
  const panelActionsByProtocol = useMemo(
    () =>
      protocolRecord(
        latest_meshtasticPanelActionsRef.current,
        latest_meshcorePanelActionsRef.current,
        latest_reticulumPanelActionsRef.current,
        latest_meshcomPanelActionsRef.current,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshtasticPanelActions, meshcorePanelActions, reticulumPanelActions, meshcomPanelActions],
  );
  const deviceStateByProtocol = useMemo(
    () =>
      protocolRecord(
        latest_meshtasticRuntimeRef.current.state,
        latest_meshcoreRuntimeRef.current.state,
        latest_reticulumRuntimeRef.current.state,
        latest_meshcomRuntimeRef.current.state,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshtasticRuntime.state, meshcoreRuntime.state, reticulumRuntime.state, meshcomRuntime.state],
  );
  const selfNodeIdByProtocol = useMemo(
    () =>
      protocolRecord(
        latest_meshtasticRuntimeRef.current.selfNodeId,
        latest_meshcoreRuntimeRef.current.selfNodeId,
        typeof latest_reticulumRuntimeRef.current.selfNodeId === 'number'
          ? latest_reticulumRuntimeRef.current.selfNodeId
          : null,
        typeof latest_meshcomRuntimeRef.current.selfNodeId === 'number'
          ? latest_meshcomRuntimeRef.current.selfNodeId
          : null,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [
      meshtasticRuntime.selfNodeId,
      meshcoreRuntime.selfNodeId,
      reticulumRuntime.selfNodeId,
      meshcomRuntime.selfNodeId,
    ],
  );
  useBotSenderDetection(uiMessagesByProtocol, selfNodeIdByProtocol);
  const securityLocalNodeNumByProtocol = useMemo(
    () => protocolRecord(meshtasticConnectionView.state.myNodeNum, undefined as number | undefined),
    [meshtasticConnectionView.state.myNodeNum],
  );
  const securityLocalNodeLabelByProtocol = useMemo(
    () =>
      protocolRecord(
        latest_meshtasticUiNodesRef.current.get(meshtasticConnectionView.state.myNodeNum)
          ?.long_name ?? undefined,
        latest_meshcoreRuntimeRef.current.selfInfo?.name,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshtasticUiNodes, meshtasticConnectionView.state.myNodeNum, meshcoreRuntime.selfInfo?.name],
  );
  const securityMeshcoreNodeIdByProtocol = useMemo(
    () => protocolRecord(undefined as number | undefined, meshcoreConnectionView.state.myNodeNum),
    [meshcoreConnectionView.state.myNodeNum],
  );
  const normalizedMeshtasticDeviceLogs = useMemo(
    () =>
      latest_meshtasticRuntimeRef.current.deviceLogs.map((d) => ({
        ts: d.time,
        level:
          d.level >= 40
            ? 'error'
            : d.level >= 30
              ? 'warn'
              : d.level >= 10
                ? 'log'
                : d.level > 0
                  ? 'debug'
                  : 'log',
        source: d.source,
        message: d.message,
        protocol: 'meshtastic' as const,
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshtasticRuntime.deviceLogs],
  );
  const latest_normalizedMeshtasticDeviceLogsRef = useRef(normalizedMeshtasticDeviceLogs);
  latest_normalizedMeshtasticDeviceLogsRef.current = normalizedMeshtasticDeviceLogs;
  const normalizedMeshcoreDeviceLogs = useMemo(
    () =>
      (latest_meshcoreRuntimeRef.current.deviceLogs ?? []).map((e) => ({
        ...e,
        protocol: 'meshcore' as const,
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshcoreRuntime.deviceLogs],
  );
  const latest_normalizedMeshcoreDeviceLogsRef = useRef(normalizedMeshcoreDeviceLogs);
  latest_normalizedMeshcoreDeviceLogsRef.current = normalizedMeshcoreDeviceLogs;
  const deviceLogsByProtocol = useMemo(
    () =>
      protocolRecord(
        latest_normalizedMeshtasticDeviceLogsRef.current,
        latest_normalizedMeshcoreDeviceLogsRef.current,
        [],
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [normalizedMeshtasticDeviceLogs, normalizedMeshcoreDeviceLogs],
  );
  const nodesForUi = selectByProtocol(uiNodesByProtocol, protocol);
  const latest_nodesForUiRef = useRef(nodesForUi);
  latest_nodesForUiRef.current = nodesForUi;
  const activeMessageCount = useMessageCount(focusedIdentityId);
  const meshtasticMessageCount = useMessageCount(meshtasticIdentityId);
  const meshcoreMessageCount = useMessageCount(meshcoreIdentityId);
  const reticulumMessageCount = useMessageCount(reticulumIdentityId);
  const meshcomMessageCount = useMessageCount(meshcomIdentityId);
  const { displayTabLabels, tabSlotIds, tabIndexToPanelIndex } = selectByProtocol(
    tabsByProtocol,
    protocol,
  );

  useMeshcoreDistanceFilterHint(
    protocol,
    meshcoreUiNodes,
    meshcoreConnectionView.state.myNodeNum ?? 0,
    locationFilter.enabled,
  );

  const activeConnectionView = activeFacade.connectionView;
  const activeRfAutoConnectPending =
    protocol === 'meshtastic' || protocol === 'meshcore' || protocol === 'meshcom'
      ? rfAutoConnectPending[protocol]
      : false;
  const activeQueueFromStore = activeFacade.queue;
  const myNodeNumForQueue = activeConnectionView.state.myNodeNum;
  const sendingWindowMs = 30_000;
  const hasMeshtasticSendingRow = useHasSendingMessage(
    focusedIdentityId,
    myNodeNumForQueue,
    activeProtocolCapabilities.dedupeQueueBadgeForLocalSending,
  );
  const nowMs = useNowMs(hasMeshtasticSendingRow, 5_000);
  const hasLocalSendingMessage = useHasLocalSendingMessage(
    focusedIdentityId,
    myNodeNumForQueue,
    nowMs,
    sendingWindowMs,
    hasMeshtasticSendingRow,
  );
  const handleSend = useScopeSafeCallback(
    (text: string, channel: number, destination?: number, replyRef?: number | string) => {
      if (protocolSwitchPending) return;
      const replyTo =
        replyRef == null ? undefined : typeof replyRef === 'string' ? replyRef : String(replyRef);
      return sendMessage(text, channel, destination, replyTo);
    },
    [protocolSwitchPending, sendMessage],
  );
  const { status: takStatus, error: takError, takClientLoss } = useTakServer();
  const localApiStatus = useLocalApiStatus();
  const takRemoteStatus = useTakRemoteStatus();
  useTakContacts();
  const reticulumSelfNodeId = asNumericNodeId(reticulumRuntime.selfNodeId);
  const reticulumStackUp =
    reticulumRuntime.state.status === 'configured' ||
    reticulumRuntime.state.status === 'connected' ||
    reticulumRuntime.state.status === 'stale';
  const reticulumSelfName = reticulumUiNodes.get(reticulumSelfNodeId)?.long_name ?? '';
  const takReticulumSelf = useMemo(
    () =>
      reticulumStackUp && reticulumSelfNodeId > 0
        ? { nodeId: reticulumSelfNodeId, name: reticulumSelfName }
        : null,
    [reticulumStackUp, reticulumSelfNodeId, reticulumSelfName],
  );
  useTakInboundChat({
    meshcore: { identityId: meshcoreIdentityId ?? null, channels: meshcoreRuntime.channels },
    meshtastic: {
      identityId: meshtasticIdentityId ?? null,
      channelConfigs: meshtasticRuntime.channelConfigs,
    },
    reticulum: { identityId: reticulumIdentityId ?? null },
  });
  useTakNodeReplicator({
    active: takStatus.running || takRemoteStatus.state !== 'disconnected',
    nodesByProtocol: uiNodesByProtocol,
    reticulumSelf: takReticulumSelf,
  });
  const activeRuntime = useRuntime(protocol);
  const latest_activeRuntimeRef = useRef(activeRuntime);
  latest_activeRuntimeRef.current = activeRuntime;
  const activeSelfNodeNum = asNumericNodeId(
    activeRuntime.selfNodeId,
    activeRuntime.state.myNodeNum,
  );
  const activeOurPosition = useMemo(
    () => asOurPosition(latest_activeRuntimeRef.current.ourPosition),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [activeRuntime.ourPosition],
  );
  useWardriveIngest({
    identityId: focusedIdentityId,
    protocol,
    ourPosition: activeOurPosition,
  });
  const meshtasticWaypoints = useNodeStore((s) =>
    meshtasticIdentityId ? s.waypoints[meshtasticIdentityId] : undefined,
  );
  const meshtasticFavoriteNodeIds = useFavoriteNodeIds(meshtasticIdentityId);
  const meshtasticOurPosition = useMemo(
    () => asOurPosition(latest_meshtasticRuntimeRef.current.ourPosition),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshtasticRuntime.ourPosition],
  );
  useWaypointGeofenceWatcher({
    active: Boolean(meshtasticIdentityId),
    identityId: meshtasticIdentityId,
    waypoints: meshtasticWaypoints,
    ourPosition: meshtasticOurPosition,
    favoriteNodeIds: meshtasticFavoriteNodeIds,
  });
  const activeTelemetry = asTelemetryPoints(activeRuntime.telemetry);
  const activeSignalTelemetry = asTelemetryPoints(activeRuntime.signalTelemetry);
  const activeEnvironmentTelemetry = asEnvironmentTelemetryPoints(
    activeRuntime.environmentTelemetry,
  );
  const activeTraceRouteResults = useMemo(
    () => asTraceRouteResultsMap(latest_activeRuntimeRef.current.traceRouteResults),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [activeRuntime.traceRouteResults],
  );
  const activeNeighborInfo = asNeighborInfoMap(activeRuntime.neighborInfo);
  const latest_activeNeighborInfoRef = useRef(activeNeighborInfo);
  latest_activeNeighborInfoRef.current = activeNeighborInfo;
  const activeChannelPills = useMemo(
    () => asChannelIndexPills(latest_activeRuntimeRef.current.channels),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [activeRuntime.channels],
  );
  const contactGroupsSelfId =
    typeof activeRuntime.selfNodeId === 'number' ? activeRuntime.selfNodeId : null;
  const contactGroups = useContactGroups(
    contactGroupsSelfId,
    activeProtocolCapabilities.defaultContactsGroupFilterId,
  );
  const [showGroupsModal, setShowGroupsModal] = useState(false);
  const previousDeviceStatusRef = useRef(activeConnectionView.state.status);
  const activeTabRef = useRef(activeTab);
  const protocolRef = useRef(protocol);
  const lastTabByProtocol = useRef(new Map<MeshProtocol, number>());
  const lastPanelByProtocol = useRef(new Map<MeshProtocol, number | null>());
  const rrcMsgsRef = useRef<RrcChatMessage[]>([]);
  const meshtasticMyNodeNumRef = useRef(meshtasticRuntime.state.myNodeNum);
  const meshcoreSelfIdRef = useRef(meshcoreRuntime.selfNodeId);
  const reticulumOwnNodeIdSetRef = useRef<ReadonlySet<number>>(new Set());

  useEffect(() => {
    return subscribePersistedLastRead((changedProtocol) => {
      setLastReadRevision((prev) => ({
        ...prev,
        [changedProtocol]: prev[changedProtocol] + 1,
      }));
    });
  }, []);

  useEffect(() => {
    return subscribePersistedRoomsLastRead(() => {
      setRoomsLastReadRevision((n) => n + 1);
    });
  }, []);

  useEffect(() => {
    return subscribeMutedViewsChanged((changedProtocol) => {
      if (selectByProtocol(capabilitiesByProtocol, changedProtocol).hasRoomServersPanel) {
        setMeshcoreMutedViewsRevision((n) => n + 1);
      }
    });
  }, [capabilitiesByProtocol]);

  const meshcoreLastReadSanitizedRef = useRef(false);
  useEffect(() => {
    if (!meshcoreIdentityId || meshcoreLastReadSanitizedRef.current) return;
    if (localStorage.getItem('mesh-client:lastReadSanitized:meshcore') === '1') {
      meshcoreLastReadSanitizedRef.current = true;
      return;
    }
    if (latest_meshcoreUiMessagesRef.current.length === 0) return;
    ensureMeshcoreChatLastReadSanitized(latest_meshcoreUiMessagesRef.current);
    meshcoreLastReadSanitizedRef.current = true;
    setLastReadRevision((prev) => ({ ...prev, meshcore: prev.meshcore + 1 }));
  }, [meshcoreIdentityId, meshcoreUiMessages]);

  const reticulumLastReadSanitizedRef = useRef(false);

  const meshtasticSelfPublicKeyHex =
    latest_meshtasticNodesByIdRef.current?.[
      asNumericNodeId(meshtasticRuntime.selfNodeId) || meshtasticRuntime.lastRfSelfNodeId
    ]?.publicKeyHex;
  const meshtasticOwnNodeHistory = useSyncExternalStore(
    subscribeOwnNodeHistory,
    getOwnNodeHistorySnapshot,
  );

  const meshtasticOwnNodeIdSet = useMemo(() => {
    const ids = meshtasticMqttOwnNodeIds(
      latest_meshtasticRuntimeRef.current.selfNodeId,
      latest_meshtasticRuntimeRef.current.virtualNodeId,
      latest_meshtasticRuntimeRef.current.lastRfSelfNodeId,
      ownNodeNumsForPublicKey(meshtasticOwnNodeHistory, meshtasticSelfPublicKeyHex),
    );
    return new Set(ids.filter((id) => id > 0));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [
    meshtasticRuntime.selfNodeId,
    meshtasticRuntime.virtualNodeId,
    meshtasticRuntime.lastRfSelfNodeId,
    meshtasticOwnNodeHistory,
    meshtasticSelfPublicKeyHex,
  ]);

  const meshtasticOwnNodeIdSetRef = useRef(meshtasticOwnNodeIdSet);

  const meshcoreOwnNodeIdSet = useMemo(() => {
    const identitySelfNodeNum =
      meshcoreIdentityId != null
        ? useIdentityStore.getState().identities[meshcoreIdentityId]?.selfNodeNum
        : undefined;
    const connectionMyNodeNum =
      meshcoreIdentityId != null ? meshcoreConnectionView.state.myNodeNum : undefined;
    return resolveMeshcoreOwnNodeIdSet({
      runtimeSelfNodeId: latest_meshcoreRuntimeRef.current.selfNodeId,
      identitySelfNodeNum,
      connectionMyNodeNum,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [meshcoreConnectionView.state.myNodeNum, meshcoreIdentityId, meshcoreRuntime.selfNodeId]);

  const meshcomOwnNodeIdSet = useMemo(() => {
    const selfId = asNumericNodeId(
      latest_meshcomRuntimeRef.current.selfNodeId,
      latest_meshcomRuntimeRef.current.state.myNodeNum,
    );
    return selfId > 0 ? new Set([selfId]) : new Set<number>();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [meshcomRuntime.selfNodeId, meshcomRuntime.state.myNodeNum]);

  const reticulumIdentity = useReticulumIdentityStore((s) => s.identity);
  useEffect(() => {
    const hash = reticulumIdentity?.lxmf_hash?.trim();
    if (!hash) return;
    persistReticulumSelfLxmfHash(hash);
  }, [reticulumIdentity?.lxmf_hash]);

  const reticulumOwnNodeIdSet = useMemo(
    () =>
      resolveReticulumOwnNodeIdSet({
        runtimeSelfNodeId:
          typeof latest_reticulumRuntimeRef.current.selfNodeId === 'number'
            ? latest_reticulumRuntimeRef.current.selfNodeId
            : null,
        connectionMyNodeNum: latest_reticulumRuntimeRef.current.state.myNodeNum,
        lxmfHash: reticulumIdentity?.lxmf_hash,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [reticulumIdentity, reticulumRuntime.selfNodeId, reticulumRuntime.state.myNodeNum],
  );

  const mecpMeshtasticSlice = useMemo(
    () => ({
      protocol: 'meshtastic' as const,
      messages: latest_meshtasticStoreMessagesRef.current,
      ownNodeIds: meshtasticOwnNodeIdSet,
      ownSenderId: latest_meshtasticRuntimeRef.current.state.myNodeNum,
      resolveLastKnown: (senderId: string) => {
        const hex = senderId.startsWith('!') ? senderId.slice(1) : senderId;
        const asNum = senderId.startsWith('!')
          ? Number.parseInt(hex, 16)
          : Number.parseInt(senderId, 10);
        const node = Number.isFinite(asNum)
          ? latest_meshtasticUiNodesRef.current.get(asNum)
          : undefined;
        if (node?.latitude == null || node.longitude == null) return null;
        if (!Number.isFinite(node.latitude) || !Number.isFinite(node.longitude)) return null;
        return { lat: node.latitude, lon: node.longitude };
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [
      meshtasticStoreMessages,
      meshtasticOwnNodeIdSet,
      meshtasticRuntime.state.myNodeNum,
      meshtasticUiNodes,
    ],
  );
  const mecpMeshcoreSlice = useMemo(
    () => ({
      protocol: 'meshcore' as const,
      messages: latest_meshcoreStoreMessagesRef.current,
      ownNodeIds: meshcoreOwnNodeIdSet,
      ownSenderId: latest_meshcoreRuntimeRef.current.selfNodeId,
      resolveLastKnown: (senderId: string) => {
        const asNum = Number.parseInt(senderId, 10);
        const byId = Number.isFinite(asNum)
          ? latest_meshcoreUiNodesRef.current.get(asNum)
          : undefined;
        const node =
          byId ??
          [...latest_meshcoreUiNodesRef.current.values()].find(
            (n) =>
              String(n.node_id) === senderId ||
              (typeof n.public_key_hex === 'string' &&
                n.public_key_hex.toLowerCase() === senderId.toLowerCase()),
          );
        if (node?.latitude == null || node.longitude == null) return null;
        if (!Number.isFinite(node.latitude) || !Number.isFinite(node.longitude)) return null;
        return { lat: node.latitude, lon: node.longitude };
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshcoreStoreMessages, meshcoreOwnNodeIdSet, meshcoreRuntime.selfNodeId, meshcoreUiNodes],
  );
  const mecpReticulumSlice = useMemo(
    () => ({
      protocol: 'reticulum' as const,
      messages: latest_reticulumStoreMessagesRef.current,
      ownNodeIds: reticulumOwnNodeIdSet,
      ownSenderId: latest_reticulumRuntimeRef.current.state.myNodeNum,
      resolveLastKnown: () => null,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [reticulumStoreMessages, reticulumOwnNodeIdSet, reticulumRuntime.state.myNodeNum],
  );
  const mecpMeshcomSlice = useMemo(() => {
    const selfNum = asNumericNodeId(
      latest_meshcomRuntimeRef.current.selfNodeId,
      latest_meshcomRuntimeRef.current.state.myNodeNum,
    );
    return {
      protocol: 'meshcom' as const,
      messages: latest_meshcomStoreMessagesRef.current,
      ownNodeIds: meshcomOwnNodeIdSet,
      // Keep a positive self id when known; never publish 0 as ownSenderId (remote from:0).
      ownSenderId: selfNum > 0 ? selfNum : null,
      // Local sends stamp senderName even when from stays 0 until callsign repair.
      zeroFromNamedSenderIsOwn: true,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [
    meshcomStoreMessages,
    meshcomOwnNodeIdSet,
    meshcomRuntime.selfNodeId,
    meshcomRuntime.state.myNodeNum,
  ]);
  useMecpAlertWatcher(mecpMeshtasticSlice, mecpMeshcoreSlice, mecpReticulumSlice, mecpMeshcomSlice);

  useEffect(() => {
    if (!reticulumIdentityId || reticulumLastReadSanitizedRef.current) return;
    if (localStorage.getItem('mesh-client:lastReadSanitized:reticulum') === '1') {
      reticulumLastReadSanitizedRef.current = true;
      return;
    }
    if (latest_reticulumUiMessagesRef.current.length === 0) return;
    ensureReticulumChatLastReadSanitized(
      latest_reticulumUiMessagesRef.current,
      reticulumOwnNodeIdSet,
    );
    reticulumLastReadSanitizedRef.current = true;
    setLastReadRevision((prev) => ({ ...prev, reticulum: prev.reticulum + 1 }));
  }, [reticulumIdentityId, reticulumOwnNodeIdSet, reticulumUiMessages]);

  const meshcomLastReadSanitizedRef = useRef(false);
  useEffect(() => {
    if (!meshcomIdentityId || meshcomLastReadSanitizedRef.current) return;
    if (localStorage.getItem('mesh-client:lastReadSanitized:meshcom') === '1') {
      meshcomLastReadSanitizedRef.current = true;
      return;
    }
    if (latest_meshcomUiMessagesRef.current.length === 0) return;
    ensureMeshcomChatLastReadSanitized(latest_meshcomUiMessagesRef.current, meshcomOwnNodeIdSet);
    meshcomLastReadSanitizedRef.current = true;
    setLastReadRevision((prev) => ({ ...prev, meshcom: prev.meshcom + 1 }));
  }, [meshcomIdentityId, meshcomOwnNodeIdSet, meshcomUiMessages]);

  const meshtasticConfiguredChannelIndices = useMemo(
    () => new Set(meshtasticDisconnectedChatChannels.channels.map((c) => c.index)),
    [meshtasticDisconnectedChatChannels.channels],
  );

  const meshBeaconHiddenChannels = useMeshBeaconStore((s) => s.hiddenChannels);
  const weatherHideInChannels = useWeatherFilterStore((s) => s.hideInChannels);
  const weatherFilterConfigs = useWeatherFilterStore((s) => s.configs);
  const wordFilterEnabled = useWordFilterStore((s) => s.enabled);
  const wordFilterWords = useWordFilterStore((s) => s.words);
  const wordFilterDisabledConversations = useWordFilterStore((s) => s.disabledConversations);

  const meshtasticChatUnread = useMemo(() => {
    touch(meshBeaconHiddenChannels);
    touch(lastReadRevision.meshtastic);
    touch(weatherHideInChannels);
    touch(weatherFilterConfigs);
    touch(wordFilterEnabled);
    touch(wordFilterWords);
    touch(wordFilterDisabledConversations);
    const lastRead = getSanitizedMeshtasticChatLastRead(
      latest_meshtasticUiMessagesRef.current,
      meshtasticOwnNodeIdSet,
    );
    return totalUnreadCount(
      latest_meshtasticUiMessagesRef.current,
      lastRead,
      meshtasticOwnNodeIdSet,
      'meshtastic',
      undefined,
      { configuredChannelIndices: meshtasticConfiguredChannelIndices },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [
    lastReadRevision.meshtastic,
    meshBeaconHiddenChannels,
    meshtasticConfiguredChannelIndices,
    meshtasticOwnNodeIdSet,
    meshtasticUiMessages,
    weatherHideInChannels,
    weatherFilterConfigs,
    wordFilterEnabled,
    wordFilterWords,
    wordFilterDisabledConversations,
  ]);

  const meshcoreChatLastRead = useMemo(() => {
    touch(lastReadRevision.meshcore);
    return getSanitizedMeshcoreChatLastRead(latest_meshcoreUiMessagesRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [lastReadRevision.meshcore, meshcoreUiMessages]);

  const meshcoreChatUnreadDmOptions = useMemo(
    () => ({
      excludeDmPeer: (peer: number) => {
        const node = latest_meshcoreUiNodesRef.current.get(peer);
        return isMeshcoreDmExcludedHwModel(node?.hw_model) || isMeshcoreLocalTerminalNode(node);
      },
    }),

    [],
  );
  const meshcoreOwnNodeIdSetRef = useRef(meshcoreOwnNodeIdSet);
  const meshcoreChatUnreadDmOptionsRef = useRef<ChatUnreadDmOptions>(meshcoreChatUnreadDmOptions);

  const meshcoreConfiguredChannelIndices = useMemo(
    () =>
      resolveDisconnectedConfiguredChannelIndices({
        liveConfigured: meshcoreLiveChannelDumpReady
          ? meshcoreConfiguredChannelIndexSet(latest_meshcoreRuntimeRef.current.channels)
          : new Set(),
        restoredChannels: meshcoreLiveChannelDumpReady
          ? []
          : meshcoreDisconnectedChatChannels.channels,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [
      meshcoreDisconnectedChatChannels.channels,
      meshcoreLiveChannelDumpReady,
      meshcoreRuntime.channels,
    ],
  );

  const meshcoreChatUnread = useMemo(() => {
    touch(weatherHideInChannels);
    touch(weatherFilterConfigs);
    touch(wordFilterEnabled);
    touch(wordFilterWords);
    touch(wordFilterDisabledConversations);
    return totalUnreadCount(
      latest_meshcoreUiMessagesRef.current,
      meshcoreChatLastRead,
      meshcoreOwnNodeIdSet,
      'meshcore',
      meshcoreChatUnreadDmOptions,
      { configuredChannelIndices: meshcoreConfiguredChannelIndices },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [
    meshcoreChatLastRead,
    meshcoreChatUnreadDmOptions,
    meshcoreConfiguredChannelIndices,
    meshcoreOwnNodeIdSet,
    meshcoreUiMessages,
    weatherHideInChannels,
    weatherFilterConfigs,
    wordFilterEnabled,
    wordFilterWords,
    wordFilterDisabledConversations,
  ]);

  const meshcomChatUnread = useMemo(() => {
    touch(lastReadRevision.meshcom);
    touch(weatherHideInChannels);
    touch(weatherFilterConfigs);
    touch(wordFilterEnabled);
    touch(wordFilterWords);
    touch(wordFilterDisabledConversations);
    const lastRead = getSanitizedMeshcomChatLastRead(
      latest_meshcomUiMessagesRef.current,
      meshcomOwnNodeIdSet,
    );
    return totalUnreadCount(
      latest_meshcomUiMessagesRef.current,
      lastRead,
      meshcomOwnNodeIdSet,
      'meshcom',
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [
    lastReadRevision.meshcom,
    meshcomOwnNodeIdSet,
    meshcomUiMessages,
    weatherHideInChannels,
    weatherFilterConfigs,
    wordFilterEnabled,
    wordFilterWords,
    wordFilterDisabledConversations,
  ]);

  const reticulumChatUnread = useMemo(() => {
    touch(lastReadRevision.reticulum);
    touch(wordFilterEnabled);
    touch(wordFilterWords);
    touch(wordFilterDisabledConversations);
    const lastRead = getSanitizedReticulumChatLastRead(
      latest_reticulumUiMessagesRef.current,
      reticulumOwnNodeIdSet,
    );
    return computeReticulumChatUnread(
      latest_reticulumUiMessagesRef.current,
      reticulumConnectionView.state.status,
      lastRead,
      reticulumOwnNodeIdSet,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [
    lastReadRevision.reticulum,
    reticulumConnectionView.state.status,
    reticulumOwnNodeIdSet,
    reticulumUiMessages,
    wordFilterEnabled,
    wordFilterWords,
    wordFilterDisabledConversations,
  ]);

  const rrcUnreadByRoom = useRrcSessionStore((s) => s.unreadByRoom);
  const rrcUnreadByHub = useRrcSessionStore((s) => s.unreadByHub);
  const rrcSessionsByHub = useRrcSessionStore((s) => s.sessionsByHub);
  const rrcMessages = useRrcSessionStore((s) => s.messages);
  const latest_rrcMessagesRef = useRef(rrcMessages);
  latest_rrcMessagesRef.current = rrcMessages;
  const rrcNickname = useRrcSessionStore((s) => s.nickname);
  const rrcHubDestHash = useRrcSessionStore((s) => s.hubDestHash);
  const rrcLocalIdentityHash = useRrcSessionStore((s) => s.localIdentityHash);
  const rrcUnread = useMemo(() => {
    touch(rrcUnreadByRoom);
    touch(rrcUnreadByHub);
    // Non-focused hubs only touch `sessionsByHub`, not the focused-hub mirror fields above.
    touch(rrcSessionsByHub);
    return useRrcSessionStore.getState().totalUnread();
  }, [rrcUnreadByRoom, rrcUnreadByHub, rrcSessionsByHub]);
  const remotePendingOffers = useRncpTransferStore((s) => s.pendingOffers.size);
  const gamesSessions = useReticulumGamesStore((s) => s.sessions);
  const gamesUnread = useMemo(() => totalGamesUnread(gamesSessions), [gamesSessions]);
  const rrcMessageFlat = useMemo(() => {
    const out: RrcChatMessage[] = [];
    for (const list of latest_rrcMessagesRef.current.values()) out.push(...list);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [rrcMessages]);
  const latest_rrcMessageFlatRef = useRef(rrcMessageFlat);
  latest_rrcMessageFlatRef.current = rrcMessageFlat;

  const meshcoreRoomsUnread = useMemo(() => {
    touch(roomsLastReadRevision);
    touch(meshcoreMutedViewsRevision);
    const roomsLastRead = getSanitizedMeshcoreRoomsLastRead(latest_meshcoreUiMessagesRef.current);
    const membershipCtx = buildMeshcoreRoomMembershipContext({
      nodes: latest_meshcoreUiNodesRef.current.values(),
      messages: latest_meshcoreUiMessagesRef.current,
      roomsLastRead,
    });
    // Prefer live Room contacts; also keep engaged room ids from messages when the
    // node map is empty (startup hydrate) or the contact briefly dropped.
    const knownRoomServerIds = new Set(
      [...meshcoreRoomServerIdsFromNodes(latest_meshcoreUiNodesRef.current.values())].filter((id) =>
        isMeshcoreRoomJoined(id, membershipCtx),
      ),
    );
    for (const msg of latest_meshcoreUiMessagesRef.current) {
      const id = msg.roomServerId;
      if (id != null && isMeshcoreRoomJoined(id, membershipCtx)) {
        knownRoomServerIds.add(id);
      }
    }
    const rawCount = totalRoomsUnreadCount(
      latest_meshcoreUiMessagesRef.current,
      roomsLastRead,
      meshcoreOwnNodeIdSet,
      loadMutedViews('meshcore'),
      knownRoomServerIds,
    );
    const count =
      latest_meshcoreRuntimeRef.current.state.status === 'configured' ||
      meshcoreOwnNodeIdSet.size > 0
        ? rawCount
        : 0;
    return count;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [
    meshcoreMutedViewsRevision,
    roomsLastReadRevision,
    meshcoreOwnNodeIdSet,
    meshcoreUiMessages,
    meshcoreUiNodes,
    meshcoreRuntime.state.status,
  ]);

  /** Protocol-scoped nodes for Diagnostics (Meshtastic merges MeshCore for foreign-LoRa labels). */
  const nodesForDiagnostics = useMemo(() => {
    if (protocol === 'meshtastic') {
      const merged = new Map(latest_meshtasticUiNodesRef.current);
      for (const [id, node] of latest_meshcoreUiNodesRef.current) {
        merged.set(id, node);
      }
      return merged;
    }
    return latest_nodesForUiRef.current;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [protocol, meshtasticUiNodes, meshcoreUiNodes, nodesForUi]);
  const rawPacketGetNodeLabel = useScopeSafeCallback(
    (id: number) => nodeLabelForRawPacket(latest_nodesForUiRef.current.get(id), id, protocol),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [nodesForUi, protocol],
  );
  const rawPacketGetNodeHwModel = useScopeSafeCallback(
    (id: number) => latest_nodesForUiRef.current.get(id)?.hw_model,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [nodesForUi],
  );
  const meshcorePublicKeyHexByNodeId = useMemo(() => {
    if (!meshcoreCapabilities.hasContactImportExport) return new Map<number, string>();
    return latest_meshcoreRuntimeRef.current.meshcorePubKeyHexByNodeId;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [meshcoreCapabilities.hasContactImportExport, meshcoreRuntime.meshcorePubKeyHexByNodeId]);

  const capabilities = activeProtocolCapabilities;
  const showConnectionPanel =
    capabilities.hasChannelConfig ||
    capabilities.prefersDeviceOwnerLongNameInHeader ||
    capabilities.hasReticulumInterfaceConfig;
  const showConnectionFirmwareCheck = capabilities.hasFirmwareUpdateCheck;
  // Active-protocol slice only — never show MeshCom/MeshCore/Meshtastic results on another tab.
  const firmwareCheckState = firmwareCheckByProtocol[protocol] ?? { phase: 'idle' as const };
  const openFirmwareReleases = useScopeSafeCallback(() => {
    const fallbackReleasesUrl = capabilities.hasMeshcomDeviceCommands
      ? MESHCOM_FIRMWARE_RELEASES_URL
      : capabilities.prefersDeviceOwnerLongNameInHeader
        ? MESHCORE_FIRMWARE_RELEASES_URL
        : MESHTASTIC_FIRMWARE_RELEASES_URL;
    void window.electronAPI.update.openReleases(
      firmwareCheckState.releaseUrl ?? fallbackReleasesUrl,
    );
  }, [
    capabilities.hasMeshcomDeviceCommands,
    capabilities.prefersDeviceOwnerLongNameInHeader,
    firmwareCheckState.releaseUrl,
  ]);
  const nodeCountLabel = capabilities.nodeListTabUsesContactsLabel
    ? t('common.contacts')
    : capabilities.nodeListTabUsesPeersLabel
      ? t('common.peers')
      : t('common.nodes');
  const footerNodeCount =
    protocol === 'reticulum' && reticulumPathPeerCount > 0
      ? reticulumPathPeerCount
      : nodesForUi.size;

  const operationalAlertSettings = useOperationalAlertSettings();
  useEffect(() => {
    void hydrateLoraBlocklists();
  }, []);
  useUnseenEmergencyAlerts(
    operationalAlertSettings.mecpStandingAlertEnabled,
    operationalAlertSettings.mecpRepeatAlertMinutes,
  );
  useNodeStatusNotifier(nodesForUi, capabilities, {
    silenceThresholdMinutes: operationalAlertSettings.nodeSilenceAlertMinutes,
  });
  const meshtasticLinkStatus = meshtasticConnectionView.state.status;
  const meshtasticLinkLoss = meshtasticConnectionView.state.connectionLoss;
  const meshcoreLinkStatus = meshcoreConnectionView.state.status;
  const meshcoreLinkLoss = meshcoreConnectionView.state.connectionLoss;
  const meshcomLinkStatus = meshcomConnectionView.state.status;
  const meshcomLinkLoss = meshcomConnectionView.state.connectionLoss;
  const reticulumLinkStatus = reticulumConnectionView.state.status;
  const reticulumLinkLoss = reticulumConnectionView.state.connectionLoss;
  const operationalLinks = useMemo(
    () => [
      {
        key: 'meshtastic',
        label: 'Meshtastic',
        status: meshtasticLinkStatus,
        connectionLoss: meshtasticLinkLoss,
      },
      {
        key: 'meshcore',
        label: 'MeshCore',
        status: meshcoreLinkStatus,
        connectionLoss: meshcoreLinkLoss,
      },
      {
        key: 'meshcom',
        label: 'MeshCom',
        status: meshcomLinkStatus,
        connectionLoss: meshcomLinkLoss,
      },
      {
        key: 'reticulum',
        label: 'Reticulum',
        status: reticulumLinkStatus,
        connectionLoss: reticulumLinkLoss,
      },
    ],
    [
      meshtasticLinkStatus,
      meshtasticLinkLoss,
      meshcoreLinkStatus,
      meshcoreLinkLoss,
      meshcomLinkStatus,
      meshcomLinkLoss,
      reticulumLinkStatus,
      reticulumLinkLoss,
    ],
  );
  useOperationalAlerts({
    nodes: nodesForUi,
    capabilities,
    links: operationalLinks,
    settings: operationalAlertSettings,
  });
  useDiagnosticSeverityAlerts({
    protocol,
    settings: operationalAlertSettings,
  });

  const incidentBadgeCount = useIncidentStore(incidentTabBadgeCount);

  const chatSendAvailableByProtocol = useMemo(
    () =>
      protocolRecord(
        isChatOutboxSendAvailable('meshtastic', meshtasticConnectionView),
        isChatOutboxSendAvailable('meshcore', meshcoreConnectionView),
        isChatOutboxSendAvailable('reticulum', reticulumConnectionView),
        isChatOutboxSendAvailable('meshcom', meshcomConnectionView),
      ),
    [
      meshtasticConnectionView,
      meshcoreConnectionView,
      reticulumConnectionView,
      meshcomConnectionView,
    ],
  );
  const meshtasticSendMessage = useSendMessage(meshtasticIdentityId);
  const meshcoreSendMessage = useSendMessage(meshcoreIdentityId);
  const reticulumSendMessage = useSendMessage(
    reticulumIdentityId,
    openReticulumPropagationSettings,
  );
  const meshcomSendMessage = useSendMessage(meshcomIdentityId);
  const outboxSendFnByProtocol = useMemo(() => {
    const wrap =
      (send: typeof meshtasticSendMessage): ChatOutboxSendFn =>
      (text, channel, destination, replyId) =>
        send(text, channel, destination, replyId == null ? undefined : String(replyId));
    const wrapMeshcore =
      (send: typeof meshcoreSendMessage): ChatOutboxSendFn =>
      async (text, channel, destination, replyId) => {
        let result: string | null | undefined;
        const doSend = (): Promise<void> => {
          result = send(text, channel, destination, replyId == null ? undefined : String(replyId));
          return Promise.resolve();
        };
        const apply = latest_meshcorePanelActionsRef.current.applyMeshcoreFloodScopeHashtag;
        if (typeof apply === 'function') {
          // Background emergency/scheduled rows must also serialize with temporary media scope
          // overrides and retry any pending scope restore before transmitting.
          await withMeshcoreFloodScopeOverride(
            apply,
            latest_meshcoreFloodScopeHashtagRef.current,
            undefined,
            doSend,
          );
        } else {
          await doSend();
        }
        return result;
      };
    return protocolRecord(
      wrap(meshtasticSendMessage),
      wrapMeshcore(meshcoreSendMessage),
      wrap(reticulumSendMessage),
      wrap(meshcomSendMessage),
    );
  }, [meshtasticSendMessage, meshcoreSendMessage, reticulumSendMessage, meshcomSendMessage]);
  const latest_outboxSendFnByProtocolRef = useRef(outboxSendFnByProtocol);
  latest_outboxSendFnByProtocolRef.current = outboxSendFnByProtocol;
  const emergencyOutboxDrains = useMemo(
    () =>
      REGISTERED_MESH_PROTOCOLS.map((p) => ({
        protocol: p,
        isSendAvailable: selectByProtocol(chatSendAvailableByProtocol, p),
        sendFn: selectByProtocol(latest_outboxSendFnByProtocolRef.current, p),
        connectedIdentityId: selectByProtocol(identityIdByProtocol, p) ?? null,
        channelSendBlockedUntilDump:
          p === 'meshtastic'
            ? meshtasticChannelSendBlockedUntilDump
            : p === 'meshcore'
              ? meshcoreChannelSendBlockedUntilDump
              : p === 'meshcom'
                ? meshcomChannelSendBlockedUntilDump
                : false,
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [
      chatSendAvailableByProtocol,
      identityIdByProtocol,
      meshcomChannelSendBlockedUntilDump,
      meshcoreChannelSendBlockedUntilDump,
      meshtasticChannelSendBlockedUntilDump,
      outboxSendFnByProtocol,
    ],
  );
  useEmergencyOutboxDrain({ drains: emergencyOutboxDrains });
  const autoResendSendByProtocol = useMemo(
    () =>
      protocolRecord(
        meshtasticSendMessage,
        meshcoreSendMessage,
        reticulumSendMessage,
        meshcomSendMessage,
      ),
    [meshtasticSendMessage, meshcoreSendMessage, reticulumSendMessage, meshcomSendMessage],
  );
  const latest_autoResendSendByProtocolRef = useRef(autoResendSendByProtocol);
  latest_autoResendSendByProtocolRef.current = autoResendSendByProtocol;
  useAutoResend(autoResendSendByProtocol);

  const incidentOwnSenderIds = useMemo(
    () =>
      ownSenderIdSet([
        ...meshtasticOwnNodeIdSet,
        ...meshcoreOwnNodeIdSet,
        ...reticulumOwnNodeIdSet,
        ...meshcomOwnNodeIdSet,
        latest_meshtasticRuntimeRef.current.state.myNodeNum,
        latest_meshcoreRuntimeRef.current.selfNodeId,
        latest_reticulumRuntimeRef.current.state.myNodeNum,
        asNumericNodeId(
          latest_meshcomRuntimeRef.current.selfNodeId,
          latest_meshcomRuntimeRef.current.state.myNodeNum,
        ),
      ]),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [
      meshtasticOwnNodeIdSet,
      meshcoreOwnNodeIdSet,
      reticulumOwnNodeIdSet,
      meshcomOwnNodeIdSet,
      meshtasticRuntime.state.myNodeNum,
      meshcoreRuntime.selfNodeId,
      reticulumRuntime.state.myNodeNum,
      meshcomRuntime.selfNodeId,
      meshcomRuntime.state.myNodeNum,
    ],
  );

  /** Stable across App re-renders so search/inbox effects do not restart on unrelated updates. */
  // eslint-disable-next-line react-hooks/preserve-manual-memoization -- App uses latest-ref memoization for heavy store snapshots; compiler bailout is expected.
  const ownNodeIdsByProtocol = useMemo(
    () => ({
      meshtastic: meshtasticOwnNodeIdSet,
      meshcore: meshcoreOwnNodeIdSet,
      reticulum: reticulumOwnNodeIdSet,
      meshcom: meshcomOwnNodeIdSet,
    }),
    [meshtasticOwnNodeIdSet, meshcoreOwnNodeIdSet, reticulumOwnNodeIdSet, meshcomOwnNodeIdSet],
  );

  const ownReticulumHashes = useMemo(() => {
    const hash = reticulumIdentity?.lxmf_hash?.trim().toLowerCase();
    return hash ? new Set<string>([hash]) : undefined;
  }, [reticulumIdentity?.lxmf_hash]);

  const handleIncidentAck = useScopeSafeCallback(
    (incident: EmergencyIncident) => {
      useIncidentStore.getState().markSeen(incident.id);
      const route = resolveIncidentAckRoute(
        incident,
        protocol,
        (p) => selectByProtocol(capabilitiesByProtocol, p).hasReticulumInterfaceConfig,
      );
      const text = composeIncidentAck(incident);
      const beaconAck = incidentNeedsBeaconAck(incident);
      // ACKs are routine traffic: queue as normal priority so they never compete with reports.
      // Tag viewKey so the App-level drain can send them without Chat open and recordAck on TX.
      void sendTextWithOutboxFallback(
        text,
        {
          isSendAvailable: selectByProtocol(chatSendAvailableByProtocol, route.protocol),
          sendFn: selectByProtocol(latest_outboxSendFnByProtocolRef.current, route.protocol),
          queueOutbox: async (entry) => {
            const row = await window.electronAPI.chat.outbox.add(
              withOutboxIdentity(
                entry,
                selectByProtocol(identityIdByProtocol, route.protocol) ?? null,
              ),
            );
            requestChatOutboxDrain(route.protocol);
            return row;
          },
          protocol: route.protocol,
          viewKey: incidentAckViewKey(incident.id, route),
          channel: route.channel,
          toNode: route.toNode,
        },
        'normal',
      )
        .then((outcome) => {
          // Only mark acknowledged once the ACK actually left; a queued ACK may never send.
          if (outcome === 'sent') {
            if (beaconAck) {
              useIncidentStore.getState().confirmBeacon(incident.id);
            } else {
              useIncidentStore.getState().recordAck(incident.id, 'local');
            }
          }
          addToast(
            t(outcome === 'sent' ? 'incidentPanel.ackSent' : 'incidentPanel.ackQueued', {
              sender: incident.senderName,
            }),
            outcome === 'sent' ? 'success' : 'info',
          );
        })
        .catch((e: unknown) => {
          console.warn('mcL0333 [App] incident ACK send failed: ' + errLikeToLogString(e));
          addToast(t('incidentPanel.ackFailed'), 'error');
        });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [
      protocol,
      capabilitiesByProtocol,
      chatSendAvailableByProtocol,
      identityIdByProtocol,
      outboxSendFnByProtocol,
      addToast,
      t,
    ],
  );

  const handleIncidentResolve = useScopeSafeCallback(
    (incident: EmergencyIncident) => {
      void resolveIncidentWithBeaconCancel(
        incident,
        incidentOwnSenderIds,
        {
          isSendAvailable: (p) => selectByProtocol(chatSendAvailableByProtocol, p),
          sendFn: (p) => selectByProtocol(latest_outboxSendFnByProtocolRef.current, p),
          queueOutbox: (entry) => {
            const protocolName = entry.protocol;
            const identityId =
              protocolName === 'meshtastic' ||
              protocolName === 'meshcore' ||
              protocolName === 'reticulum'
                ? (selectByProtocol(identityIdByProtocol, protocolName) ?? null)
                : null;
            return window.electronAPI.chat.outbox.add(withOutboxIdentity(entry, identityId));
          },
        },
        (p) => selectByProtocol(capabilitiesByProtocol, p).hasReticulumInterfaceConfig,
      )
        .then((result) => {
          if (result === 'cancel-sent' || result === 'cancel-queued') {
            addToast(
              t(
                result === 'cancel-sent'
                  ? 'incidentPanel.beaconCancelSent'
                  : 'incidentPanel.beaconCancelQueued',
              ),
              result === 'cancel-sent' ? 'success' : 'info',
            );
          } else if (result === 'cancel-failed') {
            addToast(t('incidentPanel.beaconCancelFailed'), 'error');
          }
        })
        .catch((e: unknown) => {
          console.warn('mcL0334 [App] beacon cancel failed: ' + errLikeToLogString(e));
          addToast(t('incidentPanel.beaconCancelFailed'), 'error');
        });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [
      incidentOwnSenderIds,
      chatSendAvailableByProtocol,
      identityIdByProtocol,
      outboxSendFnByProtocol,
      capabilitiesByProtocol,
      addToast,
      t,
    ],
  );

  const chatUnreadByProtocol = useMemo(
    () =>
      protocolRecord(
        meshtasticChatUnread,
        meshcoreChatUnread,
        reticulumChatUnread,
        meshcomChatUnread,
      ),
    [meshtasticChatUnread, meshcoreChatUnread, reticulumChatUnread, meshcomChatUnread],
  );
  const protocolSwitcherUnreadByProtocol = useMemo(
    () =>
      buildProtocolSwitcherUnreadByProtocol(
        meshtasticChatUnread,
        meshcoreChatUnread,
        reticulumChatUnread,
        rrcUnread,
        gamesUnread,
        meshcomChatUnread,
      ),
    [
      meshtasticChatUnread,
      meshcoreChatUnread,
      reticulumChatUnread,
      rrcUnread,
      gamesUnread,
      meshcomChatUnread,
    ],
  );
  const roomsUnreadByProtocol = useMemo(
    () => protocolRecord(0, meshcoreRoomsUnread, 0),
    [meshcoreRoomsUnread],
  );
  const chatUnreadTotal = selectByProtocol(chatUnreadByProtocol, protocol);
  const roomsUnread = selectByProtocol(roomsUnreadByProtocol, protocol);
  const friendsIdentityByProtocol = useMemo(
    () =>
      protocolRecord(
        meshtasticIdentityId,
        meshcoreIdentityId,
        reticulumIdentityId,
        meshcomIdentityId,
      ),
    [meshtasticIdentityId, meshcoreIdentityId, reticulumIdentityId, meshcomIdentityId],
  );
  const activeFriendsIdentityId = selectByProtocol(friendsIdentityByProtocol, protocol);
  const friendsByIdentity = useFriendsStore((s) => s.byIdentity);
  const activeFriendNodeIds = useMemo(() => {
    if (!activeFriendsIdentityId) return new Set<number>();
    return new Set(friendsByIdentity[activeFriendsIdentityId] ?? []);
  }, [activeFriendsIdentityId, friendsByIdentity]);
  const friendsMessagesByProtocol = useMemo(
    () =>
      protocolRecord(
        latest_meshtasticUiMessagesRef.current,
        latest_meshcoreUiMessagesRef.current,
        latest_reticulumUiMessagesRef.current,
        latest_meshcomUiMessagesRef.current,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshtasticUiMessages, meshcoreUiMessages, reticulumUiMessages, meshcomUiMessages],
  );
  const latest_friendsMessagesByProtocolRef = useRef(friendsMessagesByProtocol);
  latest_friendsMessagesByProtocolRef.current = friendsMessagesByProtocol;
  // eslint-disable-next-line react-hooks/preserve-manual-memoization -- App uses latest-ref memoization for heavy store snapshots; compiler bailout is expected.
  const friendsOwnNodeIdsByProtocol = useMemo(
    () =>
      protocolRecord(
        meshtasticOwnNodeIdSet,
        meshcoreOwnNodeIdSet,
        reticulumOwnNodeIdSet,
        meshcomOwnNodeIdSet,
      ),
    [meshtasticOwnNodeIdSet, meshcoreOwnNodeIdSet, reticulumOwnNodeIdSet, meshcomOwnNodeIdSet],
  );
  const latest_friendsOwnNodeIdsByProtocolRef = useRef(friendsOwnNodeIdsByProtocol);
  latest_friendsOwnNodeIdsByProtocolRef.current = friendsOwnNodeIdsByProtocol;
  const friendsUnread = useMemo(() => {
    if (activeFriendNodeIds.size === 0) return 0;
    const messages = selectByProtocol(latest_friendsMessagesByProtocolRef.current, protocol);
    const own = selectByProtocol(latest_friendsOwnNodeIdsByProtocolRef.current, protocol);
    touch(lastReadRevision.meshtastic);
    touch(lastReadRevision.meshcore);
    touch(lastReadRevision.reticulum);
    touch(lastReadRevision.meshcom);
    touch(wordFilterEnabled);
    touch(wordFilterWords);
    touch(wordFilterDisabledConversations);
    const persisted =
      protocol === 'meshtastic'
        ? getSanitizedMeshtasticChatLastRead(
            latest_meshtasticUiMessagesRef.current,
            meshtasticOwnNodeIdSet,
          )
        : protocol === 'meshcore'
          ? meshcoreChatLastRead
          : protocol === 'meshcom'
            ? getSanitizedMeshcomChatLastRead(
                latest_meshcomUiMessagesRef.current,
                meshcomOwnNodeIdSet,
              )
            : getSanitizedReticulumChatLastRead(
                latest_reticulumUiMessagesRef.current,
                reticulumOwnNodeIdSet,
              );
    const dm = computeDmUnreadCounts(
      messages,
      persisted,
      own,
      protocol,
      protocol === 'meshcore' ? meshcoreChatUnreadDmOptions : undefined,
    );
    return partitionDmUnreadByFriends(dm, activeFriendNodeIds).friendsUnread;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [
    activeFriendNodeIds,
    friendsMessagesByProtocol,
    friendsOwnNodeIdsByProtocol,
    lastReadRevision.meshtastic,
    lastReadRevision.meshcore,
    lastReadRevision.reticulum,
    lastReadRevision.meshcom,
    meshcoreChatLastRead,
    meshcoreChatUnreadDmOptions,
    meshcomOwnNodeIdSet,
    meshcomUiMessages,
    meshtasticOwnNodeIdSet,
    meshtasticUiMessages,
    protocol,
    reticulumOwnNodeIdSet,
    reticulumUiMessages,
    wordFilterDisabledConversations,
    wordFilterEnabled,
    wordFilterWords,
  ]);
  const chatUnread = Math.max(0, chatUnreadTotal - friendsUnread);
  const storeMessageCountByProtocol = useMemo(
    () =>
      protocolRecord(
        meshtasticMessageCount,
        meshcoreMessageCount,
        reticulumMessageCount,
        meshcomMessageCount,
      ),
    [meshtasticMessageCount, meshcoreMessageCount, reticulumMessageCount, meshcomMessageCount],
  );
  const meshtasticOwnNodeIdsForChat = useMemo(
    () =>
      meshtasticMqttOwnNodeIds(
        asNumericNodeId(latest_meshtasticRuntimeRef.current.selfNodeId),
        latest_meshtasticRuntimeRef.current.virtualNodeId,
        latest_meshtasticRuntimeRef.current.lastRfSelfNodeId,
        ownNodeNumsForPublicKey(meshtasticOwnNodeHistory, meshtasticSelfPublicKeyHex),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [
      meshtasticRuntime.selfNodeId,
      meshtasticRuntime.virtualNodeId,
      meshtasticRuntime.lastRfSelfNodeId,
      meshtasticOwnNodeHistory,
      meshtasticSelfPublicKeyHex,
    ],
  );
  const reticulumOwnNodeIdsForChat = useMemo(
    () => Array.from(reticulumOwnNodeIdSet),
    [reticulumOwnNodeIdSet],
  );
  const meshcoreOwnNodeIdsForChat = useMemo(
    () => Array.from(meshcoreOwnNodeIdSet),
    [meshcoreOwnNodeIdSet],
  );
  const headerMyNodeNum = (() => {
    if (protocol !== 'reticulum') return activeConnectionView.state.myNodeNum;
    const fromRuntime =
      typeof latest_reticulumRuntimeRef.current.selfNodeId === 'number'
        ? latest_reticulumRuntimeRef.current.selfNodeId
        : 0;
    const fromIdentity = reticulumIdentity?.lxmf_hash
      ? reticulumHashToNodeId(reticulumIdentity.lxmf_hash)
      : 0;
    return Math.max(activeConnectionView.state.myNodeNum, fromRuntime, fromIdentity);
  })();
  const headerSelfNodeLabel = (() => {
    if (protocol === 'reticulum') {
      const selfId = headerMyNodeNum;
      const stored =
        reticulumIdentityId && selfId > 0
          ? useNodeStore.getState().nodes[reticulumIdentityId]?.[selfId >>> 0]?.longName
          : undefined;
      return resolveReticulumSelfHeaderLabel({
        identityDisplayName: reticulumIdentity?.display_name,
        lxmfHash: reticulumIdentity?.lxmf_hash ?? null,
        storedLongName: stored,
      });
    }
    return capabilities.prefersDeviceOwnerLongNameInHeader
      ? latest_meshcoreRuntimeRef.current.deviceOwner?.longName?.trim() ||
          latest_panelActionsRef.current.getPickerStyleNodeLabel(
            activeConnectionView.state.myNodeNum,
          )
      : latest_panelActionsRef.current.getPickerStyleNodeLabel(
          activeConnectionView.state.myNodeNum,
        );
  })();
  /**
   * Radio's own name for Saved devices rows on serial / WiFi transports. BLE rows keep the
   * advertised BLE device name, so this is never applied to them.
   */
  const savedDeviceSelfName = (() => {
    if (protocol === 'reticulum') return undefined;
    const selfNum = headerMyNodeNum;
    const nodesById =
      protocol === 'meshtastic'
        ? latest_meshtasticNodesByIdRef.current
        : protocol === 'meshcore'
          ? latest_meshcoreNodesByIdRef.current
          : latest_meshcomNodesByIdRef.current;
    const fromNode = usableRadioLongName(
      selfNum > 0 ? nodesById?.[selfNum]?.longName : undefined,
      selfNum,
      protocol,
    );
    if (protocol === 'meshcore') {
      return latest_meshcoreRuntimeRef.current.deviceOwner?.longName?.trim() || fromNode;
    }
    return fromNode;
  })();

  const sendReactionByProtocol = useMemo(
    () =>
      protocolRecord(
        latest_meshtasticPanelActionsRef.current.sendReaction,
        latest_meshcoreRuntimeRef.current.sendReaction,
        latest_reticulumPanelActionsRef.current.sendReaction,
        latest_meshcomPanelActionsRef.current.sendReaction,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [
      meshtasticPanelActions.sendReaction,
      meshcoreRuntime.sendReaction,
      reticulumPanelActions.sendReaction,
      meshcomPanelActions.sendReaction,
    ],
  );
  const latest_sendReactionByProtocolRef = useRef(sendReactionByProtocol);
  latest_sendReactionByProtocolRef.current = sendReactionByProtocol;

  const activePanelIndex = tabIndexToPanelIndex[activeTab] ?? 0;

  const meshcoreSnifferPubKeyActive =
    (activePanelIndex === SNIFFER_PANEL_INDEX && protocol === 'meshcore') ||
    (activePanelIndex === MAP_TAB_PANEL_INDEX && protocol === 'meshcore') ||
    visitedMapProtocols.has('meshcore');
  const meshcoreSnifferPubKeyByNodeId = useMemo(() => {
    if (!meshcoreSnifferPubKeyActive) return EMPTY_PUBKEY_BY_NODE_ID;
    const m = new Map<number, Uint8Array>();
    const addHex = (nodeId: number, hex: string | undefined) => {
      if (hex?.length !== 64) return;
      const bytes = new Uint8Array(32);
      for (let i = 0; i < 32; i++) {
        bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      }
      m.set(nodeId, bytes);
    };
    for (const [id, node] of latest_meshcoreUiNodesRef.current) {
      addHex(id, node.public_key_hex);
    }
    const self = latest_meshcoreRuntimeRef.current.selfInfo;
    if (self?.publicKey?.length === 32) {
      m.set(pubkeyToNodeId(self.publicKey), self.publicKey);
    }
    return m;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [meshcoreSnifferPubKeyActive, meshcoreUiNodes, meshcoreRuntime.selfInfo]);
  const latest_meshcoreSnifferPubKeyByNodeIdRef = useRef(meshcoreSnifferPubKeyByNodeId);
  latest_meshcoreSnifferPubKeyByNodeIdRef.current = meshcoreSnifferPubKeyByNodeId;
  const meshcoreSnifferPathCandidatesActive =
    activePanelIndex === SNIFFER_PANEL_INDEX && protocol === 'meshcore';
  const meshcoreSnifferPathCandidates = useMemo(
    () =>
      meshcoreSnifferPathCandidatesActive
        ? Array.from(latest_meshcoreUiNodesRef.current.values()).map((n) => ({
            node_id: n.node_id,
            last_heard: n.last_heard ?? 0,
          }))
        : EMPTY_PATH_CANDIDATES,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshcoreSnifferPathCandidatesActive, meshcoreUiNodes],
  );
  const latest_meshcoreSnifferPathCandidatesRef = useRef(meshcoreSnifferPathCandidates);
  latest_meshcoreSnifferPathCandidatesRef.current = meshcoreSnifferPathCandidates;

  // Two-level navigation (issue #1062): rail sections over the same capability-gated tab list.
  const activeTabMappings = selectByProtocol(tabsByProtocol, protocol);
  const navSections = useMemo(
    () => computeNavSections(activeTabMappings, capabilities),
    [activeTabMappings, capabilities],
  );
  const activeNavSection = findNavSectionForTab(navSections, activeTab);
  // Re-renders when a firmware dismissal is written (localStorage itself is not reactive).
  const firmwareDismissVersion = useSyncExternalStore(
    subscribeFirmwareDismiss,
    getFirmwareDismissVersion,
  );
  // Active protocol only: the firmware check runs for the active protocol's radio.
  const firmwareNoticeCount =
    firmwareDismissVersion >= 0
      ? firmwareUpdateNoticeCount({
          supported: capabilities.hasFirmwareUpdateCheck,
          result: firmwareCheckByProtocol[protocol],
          dismissedVersion: readDismissedFirmwareVersion(protocol),
        })
      : 0;
  const navBadgeCounts = useMemo<NavBadgeCounts>(
    () => ({
      Chat: chatUnread,
      Friends: friendsUnread,
      Rooms: roomsUnread,
      RRC: rrcUnread,
      Games: capabilities.hasLrgpGames ? gamesUnread : 0,
      Remote: capabilities.hasReticulumRemotePanel ? remotePendingOffers : 0,
      Incident: incidentBadgeCount,
      Connection: firmwareNoticeCount,
    }),
    [
      chatUnread,
      friendsUnread,
      roomsUnread,
      rrcUnread,
      capabilities.hasLrgpGames,
      gamesUnread,
      capabilities.hasReticulumRemotePanel,
      remotePendingOffers,
      incidentBadgeCount,
      firmwareNoticeCount,
    ],
  );

  // Device triangle / protocol pills: undismissed update-available only. Toast dismiss clears
  // these (and the Connection numeric notice); visiting Connection alone does not.
  const deviceFirmwareUpdate =
    firmwareDismissVersion >= 0 &&
    capabilities.hasFirmwareUpdateCheck &&
    firmwareCheckByProtocol[protocol]?.phase === 'update-available' &&
    readDismissedFirmwareVersion(protocol) !== firmwareCheckByProtocol[protocol]?.latestVersion;
  const firmwareUpdateByProtocol = useMemo(() => {
    const out = emptyAttentionRecord();
    if (firmwareDismissVersion < 0) return out;
    for (const p of REGISTERED_MESH_PROTOCOLS) {
      const result = firmwareCheckByProtocol[p];
      out[p] =
        result?.phase === 'update-available' &&
        readDismissedFirmwareVersion(p) !== result.latestVersion;
    }
    return out;
  }, [firmwareCheckByProtocol, firmwareDismissVersion]);

  useEffect(() => {
    if (!activeNavSection) return;
    lastPanelBySectionRef.current.set(`${protocol}:${activeNavSection.id}`, activePanelIndex);
  }, [protocol, activeNavSection, activePanelIndex]);

  // Only on navigating to the tab: a MAYDAY arriving while the tab is already open keeps its
  // standing alert until dismissed, ACKed or resolved (an open tab does not mean anyone is there).
  useEffect(() => {
    if (activePanelIndex === INCIDENT_PANEL_INDEX) useIncidentStore.getState().markAllSeen();
  }, [activePanelIndex]);

  // Acknowledge Device ZapOff on any committed navigation into Device (rail, Connection,
  // launcher, pins, restored protocol tabs). A new loss while Device is already open
  // stays visible (effect deps do not re-fire). Ack store bumps trigger re-render.
  useEffect(() => {
    if (activeNavSection?.id !== 'device') return;
    acknowledgeDeviceAttention(protocol);
  }, [activeNavSection?.id, protocol]);
  const deviceAttentionAckVersion = useSyncExternalStore(
    subscribeDeviceAttentionAck,
    getDeviceAttentionAckVersion,
  );

  const handleNavSectionSelect = useScopeSafeCallback(
    (id: NavSectionId) => {
      // Same guard as handleTabSelect: sections are scoped to the displayed
      // protocol, so ignore their selections while a protocol switch is
      // pending instead of applying a stale protocol's tab index.
      if (protocolSwitchPending) return;
      const section = navSections.find((s) => s.id === id);
      if (!section) return;
      setActiveTab(
        resolveSectionTargetTab(section, lastPanelBySectionRef.current.get(`${protocol}:${id}`)),
      );
    },
    [navSections, protocol, protocolSwitchPending],
  );

  const openSlotPanel = useScopeSafeCallback(
    (slot: TabSlotId) => {
      const tabIndex = findTabIndexForSlot(activeTabMappings, slot);
      if (tabIndex >= 0) setActiveTab(tabIndex);
    },
    [activeTabMappings],
  );

  const openIncidentPanel = useScopeSafeCallback(() => {
    if (activePanelIndex === INCIDENT_PANEL_INDEX) useIncidentStore.getState().markAllSeen();
    else openSlotPanel('Incident');
  }, [activePanelIndex, openSlotPanel]);

  const openTabFromLauncher = useScopeSafeCallback((tabIndex: number) => {
    setActiveTab(tabIndex);
    setLauncherOpen(false);
  }, []);

  const closeLauncher = useScopeSafeCallback(() => {
    setLauncherOpen(false);
  }, []);

  // Launcher contact search, built once when the launcher opens: on a busy mesh the node maps
  // change many times a second, and rebuilding on each change reshuffled results while typing.
  // Matching is capped in findLauncherDestinations so 100,000 contacts stay cheap. The snapshot
  // carries its protocol: switching protocols in the phone More sheet keeps the launcher open,
  // and a MeshCore node id handed to the Reticulum peer path (or the reverse) opens nothing.
  const [launcherSnapshot, setLauncherSnapshot] = useState<{
    protocol: MeshProtocol;
    contacts: LauncherContactItem[];
    settings: LauncherSettingItem[];
  }>({ protocol, contacts: [], settings: [] });
  const launcherContacts = launcherSnapshot.contacts;
  const [settingSearchEntries, setSettingSearchEntries] = useState<
    readonly SettingSearchEntry[] | null
  >(null);
  // Warm AppPanel right after first paint so opening App settings during radio startup never hangs on chunk Suspense.
  useEffect(() => {
    void preloadAppPanel().catch((err: unknown) => {
      console.debug('[App] AppPanel preload ' + errLikeToLogString(err));
    });
  }, []);

  // Loads on mount; a failed chunk load retries the next time the launcher opens.
  useEffect(() => {
    if (settingSearchEntries) return;
    let cancelled = false;
    loadSettingSearchEntries().then(
      (entries) => {
        if (!cancelled) setSettingSearchEntries(entries);
      },
      (err: unknown) => {
        if (!cancelled)
          console.warn(
            'mcL0335 [App] settings search registry failed to load ' + errLikeToLogString(err),
          );
      },
    );
    return () => {
      cancelled = true;
    };
  }, [launcherOpen, settingSearchEntries]);
  // Settings for the active protocol only; connection state never filters them.
  const buildLauncherSettings = useScopeSafeCallback(
    (): LauncherSettingItem[] =>
      buildSettingSearchItems(
        settingSearchEntries ?? [],
        {
          capabilities,
          visibleSlots: new Set(tabIndexToPanelIndex.flatMap((i) => TAB_SLOT_IDS[i] ?? [])),
        },
        t,
      ),
    [settingSearchEntries, capabilities, tabIndexToPanelIndex, t],
  );
  const buildLauncherContacts = useScopeSafeCallback((): LauncherContactItem[] => {
    const items: LauncherContactItem[] = [];
    if (capabilities.hasReticulumPeersList) {
      for (const node of latest_reticulumUiNodesRef.current.values()) {
        const hash = node.reticulum_destination_hash;
        if (!hash) continue;
        const name = nodeDisplayName(node, 'reticulum') || hash.slice(0, 8);
        items.push({
          id: hash,
          name,
          detail: hash.slice(0, 8),
          search: `${name} ${hash}`.toLowerCase(),
        });
      }
      return items;
    }
    for (const node of latest_nodesForUiRef.current.values()) {
      if (node.node_id === activeSelfNodeNum) continue;
      const name = nodeDisplayName(node, protocol);
      const hex = (node.node_id >>> 0).toString(16).padStart(8, '0');
      const shortName = node.short_name?.trim() ?? '';
      items.push({
        id: String(node.node_id),
        name,
        detail: shortName || hex,
        search: `${name} ${shortName} ${hex}`.toLowerCase(),
      });
    }
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [
    capabilities.hasReticulumPeersList,
    reticulumUiNodes,
    nodesForUi,
    protocol,
    activeSelfNodeNum,
  ]);

  const toggleLauncher = useScopeSafeCallback(() => {
    if (!launcherOpen) {
      if (document.querySelector('[data-keyboard-owner]') !== null) return;
      setLauncherSnapshot({
        protocol,
        contacts: buildLauncherContacts(),
        settings: buildLauncherSettings(),
      });
    }
    setLauncherOpen(!launcherOpen);
  }, [launcherOpen, protocol, buildLauncherContacts, buildLauncherSettings]);

  // A protocol switch while the launcher is open rebuilds the list for the new protocol, during
  // render so the new protocol's node maps are the ones read.
  if (launcherOpen && launcherSnapshot.protocol !== protocol) {
    setLauncherSnapshot({
      protocol,
      contacts: buildLauncherContacts(),
      settings: buildLauncherSettings(),
    });
  }
  // Opened before the lazy registry arrived: fill in the settings once it does.
  const [launcherSettingsEntries, setLauncherSettingsEntries] = useState(settingSearchEntries);
  if (launcherSettingsEntries !== settingSearchEntries) {
    setLauncherSettingsEntries(settingSearchEntries);
    if (launcherOpen) {
      setLauncherSnapshot((prev) => ({ ...prev, settings: buildLauncherSettings() }));
    }
  }

  const openSettingFromLauncher = useScopeSafeCallback(
    (item: Pick<LauncherSettingItem, 'id' | 'slot'>) => {
      const tabIndex = findTabIndexForSlot(activeTabMappings, item.slot);
      if (tabIndex < 0) return;
      setActiveTab(tabIndex);
      setLauncherOpen(false);
      setPendingSettingAnchor({ id: item.id, panelIndex: TAB_SLOT_IDS.indexOf(item.slot) });
    },
    [activeTabMappings],
  );

  const launcherMapModes = useMemo(
    (): LauncherMapModeItem[] =>
      buildLauncherMapModeItems({
        hasMapTab: tabSlotIds.includes('Map'),
        hasReticulumDiscoveryMap: capabilities.hasReticulumDiscoveryMap,
        hasMeshRadar: capabilities.hasMeshRadar,
        trafficLabel: t('liveTraffic.title'),
        radarLabel: t('meshRadar.title'),
      }),
    [tabSlotIds, capabilities.hasReticulumDiscoveryMap, capabilities.hasMeshRadar, t],
  );

  const openMapModeFromLauncher = useScopeSafeCallback(
    (mode: LauncherMapModeItem['mode']) => {
      const tabIndex = findTabIndexForSlot(activeTabMappings, 'Map');
      if (tabIndex < 0) return;
      useMapViewportStore.getState().requestMapMode(mode);
      setActiveTab(tabIndex);
      setLauncherOpen(false);
    },
    [activeTabMappings],
  );

  useEffect(() => subscribeOpenSettingRequests(openSettingFromLauncher), [openSettingFromLauncher]);

  useEffect(
    () =>
      subscribeOpenTroubleshootRequests((request) => {
        useTroubleshootStore.getState().openTroubleshoot({
          ...request,
          protocol: request.protocol ?? protocol,
        });
      }),
    [protocol],
  );

  const handleToggleLauncherPin = useScopeSafeCallback(
    (slot: TabSlotId) => {
      const next = toggleLauncherPin(launcherPins, slot);
      writeLauncherPins(next);
      setLauncherPins(next);
    },
    [launcherPins],
  );

  const openPinnedPanel = useScopeSafeCallback(
    (position: number) => {
      const slot = launcherPins[position];
      if (!slot) return;
      const tabIndex = findTabIndexForSlot(activeTabMappings, slot);
      if (tabIndex < 0) return;
      setActiveTab(tabIndex);
      setLauncherOpen(false);
    },
    [launcherPins, activeTabMappings],
  );

  // Pins also show on the rail, so pinning a panel in the launcher has a visible effect. The
  // shortcut number is the pin's position, which counts pins hidden on this protocol too.
  const railPins = useMemo(
    () =>
      launcherPins.flatMap((slot, position) => {
        const tabIndex = findTabIndexForSlot(activeTabMappings, slot);
        if (tabIndex < 0) return [];
        return [
          {
            tabIndex,
            iconSlot: activeTabMappings.tabSlotIds[tabIndex] ?? slot,
            label: activeTabMappings.displayTabLabels[tabIndex] ?? slot,
            shortcut: formatShortcut(String(position + 1), platform),
          },
        ];
      }),
    [launcherPins, activeTabMappings, platform],
  );

  usePanelLauncherShortcuts({
    platform,
    onToggleLauncher: toggleLauncher,
    onPinnedShortcut: openPinnedPanel,
  });
  useChatMacroShortcuts();

  useEffect(() => {
    const BLOCKING_MODAL_SELECTOR =
      '[aria-modal="true"]:not([data-panel-launcher]):not([data-global-message-search]):not([data-unified-inbox])';
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat) return;
      const isInbox = isUnifiedInboxShortcut(e, platform);
      const isSearch = !isInbox && isGlobalMessageSearchShortcut(e, platform);
      if (!isInbox && !isSearch) return;
      if (
        document.querySelector('[data-keyboard-owner]') !== null ||
        document.querySelector(BLOCKING_MODAL_SELECTOR) !== null
      ) {
        return;
      }
      e.preventDefault();
      if (isInbox) {
        setLauncherOpen(false);
        setGlobalMessageSearchOpen(false);
        setUnifiedInboxOpen((open) => !open);
        return;
      }
      setLauncherOpen(false);
      setUnifiedInboxOpen(false);
      setGlobalMessageSearchOpen((open) => !open);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [platform]);

  // Live wire_packet WS frames are disabled (they starved LXMF). Poll while Sniffer/Stats is open.
  useReticulumRawPacketPoll({
    pollActive:
      protocol === 'reticulum' &&
      capabilities.hasRawPacketLog &&
      (activePanelIndex === SNIFFER_PANEL_INDEX || activePanelIndex === STATS_PANEL_INDEX) &&
      (reticulumRuntime.state.status === 'configured' ||
        reticulumRuntime.state.status === 'connected' ||
        reticulumRuntime.state.status === 'stale' ||
        reticulumRuntime.state.status === 'connecting'),
    hydrateRawPackets: () =>
      latest_reticulumRuntimeRef.current.hydrateRawPackets?.() ?? Promise.resolve(),
  });

  useEffect(() => {
    void useMapLayerStore.getState().hydrateFromDatabase();
  }, []);

  useEffect(() => {
    activeTabRef.current = activeTab;
    protocolRef.current = protocol;
    rrcMsgsRef.current = latest_rrcMessageFlatRef.current;
    meshtasticMyNodeNumRef.current = latest_meshtasticRuntimeRef.current.state.myNodeNum;
    meshtasticOwnNodeIdSetRef.current = meshtasticOwnNodeIdSet;
    meshcoreSelfIdRef.current = latest_meshcoreRuntimeRef.current.selfNodeId;
    meshcoreOwnNodeIdSetRef.current = meshcoreOwnNodeIdSet;
    reticulumOwnNodeIdSetRef.current = reticulumOwnNodeIdSet;
    meshcoreChatUnreadDmOptionsRef.current = meshcoreChatUnreadDmOptions;
    lastTabByProtocol.current.set(protocol, activeTab);
    lastPanelByProtocol.current.set(protocol, activePanelIndex);
    activePanelIndexRef.current = activePanelIndex;
  }, [
    activeTab,
    activePanelIndex,
    protocol,
    meshtasticUiMessages,
    meshtasticRuntime.state.myNodeNum,
    meshtasticOwnNodeIdSet,
    meshcoreUiMessages,
    meshcoreRuntime.selfNodeId,
    meshcoreOwnNodeIdSet,
    meshcoreChatUnreadDmOptions,
    reticulumUiMessages,
    reticulumOwnNodeIdSet,
    rrcMessageFlat,
  ]);

  // Reset activeTab if it's out of bounds (e.g., switching to meshcore while on Security tab)
  useEffect(() => {
    if (activeTab >= displayTabLabels.length) {
      const savedPanel = lastPanelByProtocol.current.get(protocol) ?? null;
      const savedTab = lastTabByProtocol.current.get(protocol) ?? 0;
      const targetTabs = selectByProtocol(tabsByProtocol, protocol);
      setActiveTab(resolveSavedTabOnProtocolSwitch(targetTabs, savedPanel, savedTab));
    }
  }, [activeTab, displayTabLabels.length, protocol, tabsByProtocol]);

  // Reset scroll position when switching tabs
  useEffect(() => {
    if (mainViewportRef.current) {
      mainViewportRef.current.scrollTop = 0;
    }
  }, [activeTab]);

  // Must stay below the scroll reset above, or that reset undoes the settings-search jump.
  usePendingSettingAnchor({
    anchor: pendingSettingAnchor,
    onRevealed: (id) => {
      const label = launcherSnapshot.settings.find((item) => item.id === id)?.label;
      if (label) announce(t('settingsSearch.jumpedTo', { label }));
    },
    onTimedOut: (anchor) => {
      const tabIndex = tabIndexToPanelIndex.indexOf(anchor.panelIndex);
      const panel = displayTabLabels[tabIndex];
      if (panel) announce(t('settingsSearch.openedPanel', { panel }));
    },
    onCleared: () => {
      setPendingSettingAnchor(null);
    },
  });

  useEffect(() => {
    const viewport = mainViewportRef.current;
    if (!viewport) return;
    const handleMainScroll = () => {
      const panel = activePanelIndexRef.current;
      if (panel === 1 || panel === ROOMS_PANEL_INDEX) {
        setShowMainScrollTop(false);
      } else {
        setShowMainScrollTop(viewport.scrollTop > 200);
      }
    };
    handleMainScroll();
    viewport.addEventListener('scroll', handleMainScroll);
    return () => {
      viewport.removeEventListener('scroll', handleMainScroll);
    };
  }, []);

  const scrollMainToTop = useScopeSafeCallback(() => {
    if (activePanelIndex === 1 && scrollToTopChatRef.current) {
      scrollToTopChatRef.current();
    } else if (activePanelIndex === ROOMS_PANEL_INDEX && scrollToTopRoomsRef.current) {
      scrollToTopRoomsRef.current();
    } else {
      mainViewportRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [activePanelIndex]);

  const scheduleProtocolCommit = useScopeSafeCallback(
    (input: {
      pending: MeshProtocol | null;
      nextProtocol: MeshProtocol;
      nextTab: number;
      destinationPanel: number | null;
      protocolChanged: boolean;
      enablePeers: boolean;
    }) => {
      const timing = beginProtocolSwitchTiming();
      const id = beginProtocolSwitch();
      // Rail + shell chrome (protocol / tab) update synchronously so a starved
      // useTransition cannot leave the body on the previous protocol until resize.
      // Visit-flag remounts stay transitional; storage/diagnostics follow committed protocol.
      setPendingProtocolSelection(input.pending);
      timing.markUrgent();
      timing.markCommit(() => {
        if (input.protocolChanged) useMapMessageRouteStore.getState().clear();
        setActiveTab(input.nextTab);
        if (input.nextProtocol !== 'reticulum') {
          setLastLoraProtocol(input.nextProtocol);
        }
        setProtocol(input.nextProtocol);
      });
      startProtocolTransition(() => {
        if (!isCurrentProtocolSwitch(id)) return;
        const flags = visitFlagsForProtocolCommit(
          visitFlagsRef.current,
          input.destinationPanel,
          input.protocolChanged,
          input.enablePeers,
        );
        setRoomsTabVisited(flags.rooms);
        setGamesTabVisited(flags.games);
        setRrcTabVisited(flags.rrc);
        setRrcHubTabVisited(flags.rrcHub);
        setRemoteTabVisited(flags.remote);
        setNomadTabVisited(flags.nomad);
        setPeersTabVisited(flags.peers);
        setAppTabVisited(flags.app);
      });
    },
    [startProtocolTransition],
  );

  // Clear optimistic rail pending only after the committed protocol lands — and only when
  // pending still matches (preserve a newer click target).
  useEffect(() => {
    const pending = getPendingProtocolSelection();
    if (pending == null || pending !== protocol) return;
    setPendingProtocolSelection(null);
  }, [protocol]);

  const handleProtocolChange = useScopeSafeCallback(
    (newProtocol: MeshProtocol) => {
      const pending = getPendingProtocolSelection();
      if (newProtocol === pending) return;

      // Clicking the already-active protocol while a switch is in flight must
      // cancel that pending transition (otherwise it still commits later).
      if (newProtocol === protocol) {
        if (pending == null) return;
        scheduleProtocolCommit({
          pending: null,
          nextProtocol: protocol,
          nextTab: activeTab,
          destinationPanel: null,
          protocolChanged: false,
          enablePeers: false,
        });
        return;
      }

      const savedPanel = lastPanelByProtocol.current.get(newProtocol) ?? null;
      const savedTab = lastTabByProtocol.current.get(newProtocol) ?? 0;
      const targetTabs = selectByProtocol(tabsByProtocol, newProtocol);
      const targetTab = resolveSavedTabOnProtocolSwitch(targetTabs, savedPanel, savedTab);

      lastTabByProtocol.current.set(protocol, activeTab);
      lastPanelByProtocol.current.set(protocol, activePanelIndex);

      // Protocol + tab commit synchronously (see scheduleProtocolCommit) so the
      // shell cannot stay on the previous protocol until a resize. Visit-flag
      // remounts stay in useTransition for interruptible heavy keep-alive work.
      scheduleProtocolCommit({
        pending: newProtocol,
        nextProtocol: newProtocol,
        nextTab: targetTab,
        destinationPanel: targetTabs.tabIndexToPanelIndex[targetTab] ?? null,
        protocolChanged: true,
        enablePeers: selectByProtocol(capabilitiesByProtocol, newProtocol).hasReticulumPeersList,
      });
    },
    [
      protocol,
      activeTab,
      activePanelIndex,
      tabsByProtocol,
      capabilitiesByProtocol,
      scheduleProtocolCommit,
    ],
  );

  useEffect(() => {
    const fallback = enabledProtocols[0];
    const effectiveProtocol = getPendingProtocolSelection() ?? protocol;
    if (!fallback || enabledProtocols.includes(effectiveProtocol)) return;

    handleProtocolChange(fallback);
  }, [enabledProtocols, protocol, handleProtocolChange]);

  // Troubleshooter "switch to the protocol that holds the port": the finding detail is the
  // holding protocol id. Only enabled protocols are valid targets.
  useEffect(
    () =>
      registerGlobalTroubleshooterActions({
        switch_protocol_tab: (target) => {
          const next = REGISTERED_MESH_PROTOCOLS.find((p) => p === target);
          if (next && enabledProtocols.includes(next)) handleProtocolChange(next);
        },
        open_troubleshoot_now: () => {
          requestOpenTroubleshoot({ tab: 'now' });
        },
        start_connection_capture: async () => {
          const status = await window.electronAPI.log.startConnectionDebugCapture();
          publishConnectionDebugCaptureStatus(status);
        },
      }),
    [enabledProtocols, handleProtocolChange],
  );

  // ─── First-run wizard (issue #1542) ───────────────────────────────────────
  const firstRunPickerOpen = useFirstRunWizardStore((s) => s.pickerOpen);
  const firstRunTour = useFirstRunWizardStore((s) => s.tour);
  const firstRunTourStep = useFirstRunWizardStore((s) => s.tourStep);

  /**
   * Shows `target`'s Connection panel, switching protocol through the same commit path as the
   * protocol switcher so the tab lands with the protocol. When `target` has the Reticulum
   * stack (capability-gated), its setup guide opens too.
   */
  const openProtocolConnectionForTour = useScopeSafeCallback(
    (target: MeshProtocol) => {
      const targetTabs = selectByProtocol(tabsByProtocol, target);
      const connectionTab = findFilteredTabIndexForPanel(targetTabs, 0);
      if (connectionTab < 0) return;
      if (selectByProtocol(capabilitiesByProtocol, target).hasReticulumInterfaceConfig) {
        useReticulumSetupGuideStore.getState().setOpen(true);
      }
      const effectiveProtocol = getPendingProtocolSelection() ?? protocol;
      if (effectiveProtocol === protocol && target === protocol) {
        setActiveTab(connectionTab);
        return;
      }
      if (target !== protocol) {
        lastTabByProtocol.current.set(protocol, activeTab);
        lastPanelByProtocol.current.set(protocol, activePanelIndex);
      }
      scheduleProtocolCommit({
        pending: target === protocol ? null : target,
        nextProtocol: target,
        nextTab: connectionTab,
        destinationPanel: 0,
        protocolChanged: target !== protocol,
        enablePeers: selectByProtocol(capabilitiesByProtocol, target).hasReticulumPeersList,
      });
    },
    [
      protocol,
      activeTab,
      activePanelIndex,
      tabsByProtocol,
      capabilitiesByProtocol,
      scheduleProtocolCommit,
    ],
  );

  const handleFirstRunContinue = useScopeSafeCallback(
    (selected: MeshProtocol[]) => {
      const hidden = hiddenProtocolsForSelection(selected);
      if (!hidden) return;
      const next = sanitizeHiddenProtocols(hidden);
      mergeAppSetting('hiddenProtocols', next, 'FirstRunProtocolPicker');
      handleHiddenProtocolsChange(next);
      useFirstRunWizardStore.getState().startTour(tourProtocolsForSelection(selected));
    },
    [handleHiddenProtocolsChange],
  );

  // Navigate only when the tour step changes, so a person who wanders to another tab
  // mid-tour is not pulled back; Next takes them to the next protocol's Connection panel.
  const openTourStepRef = useRef(openProtocolConnectionForTour);
  useEffect(() => {
    openTourStepRef.current = openProtocolConnectionForTour;
  }, [openProtocolConnectionForTour]);
  useEffect(() => {
    const target = firstRunTour?.[firstRunTourStep];
    if (target) openTourStepRef.current(target);
  }, [firstRunTour, firstRunTourStep]);

  // Section-tab switches (e.g. RRC <-> Chat) reactivate keep-alive panels
  // whose commit can block for hundreds of ms after time away. Rendering the
  // switch as a transition keeps the current panel interactive while the
  // incoming panel's tree renders interruptibly.
  const handleTabSelect = useScopeSafeCallback(
    (tabIndex: number) => {
      // Tab indices are scoped to the protocol that rendered them. While a
      // protocol switch is pending the visible tabs still belong to the old
      // protocol, so ignore their selections instead of queueing an
      // old-protocol index behind the switch's destination tab.
      if (protocolSwitchPending) return;
      startTransition(() => {
        setActiveTab(tabIndex);
      });
    },
    [protocolSwitchPending],
  );

  const allConnectionActionsRef = useRef(allConnectionActions);
  useEffect(() => {
    allConnectionActionsRef.current = latest_allConnectionActionsRef.current;
  }, [allConnectionActions]);
  const prevHiddenProtocolsRef = useRef(hiddenProtocols);
  const hiddenStopLatchedRef = useRef(new Set<MeshProtocol>());
  useEffect(() => {
    const prevHidden = prevHiddenProtocolsRef.current;
    const newlyHidden = newlyHiddenProtocols(prevHidden, hiddenProtocols);
    const newlyShown = prevHidden.filter((protocol) => !hiddenProtocols.includes(protocol));
    prevHiddenProtocolsRef.current = hiddenProtocols;
    for (const shown of newlyShown) {
      if (!hiddenStopLatchedRef.current.delete(shown)) continue;
      releaseHiddenProtocolStop(shown);
    }
    for (const hidden of newlyHidden) {
      // Already-disconnected protocols never ran disconnect(), so wake would rehydrate
      // a remembered session. Latch the same user-stop flag disconnect() sets.
      if (latchHiddenProtocolStop(hidden)) hiddenStopLatchedRef.current.add(hidden);
      if (hidden === 'meshcore') {
        console.debug('[App] disconnecting meshcore MQTT: disabled in App → Protocols');
        void window.electronAPI.mqtt.disconnect('meshcore').catch((e: unknown) => {
          console.warn(
            'mcL0336 [App] MQTT disconnect of disabled meshcore failed ' + errLikeToLogString(e),
          );
        });
      }
      if (hidden === 'meshcom') {
        console.debug('[App] disconnecting meshcom MQTT: disabled in App → Protocols');
        void window.electronAPI.mqtt.disconnect('meshcom').catch((e: unknown) => {
          console.warn(
            'mcL0337 [App] MQTT disconnect of disabled meshcom failed ' + errLikeToLogString(e),
          );
        });
      }
      if (
        selectByProtocol(capabilitiesByProtocol, hidden).hasMqttHybrid &&
        meshtasticConnectionView.mqttStatus !== 'disconnected'
      ) {
        console.debug(`[App] disconnecting ${hidden} MQTT: disabled in App → Protocols`);
        void window.electronAPI.mqtt.disconnect('meshtastic').catch((e: unknown) => {
          console.warn(
            `mcL0338 [App] MQTT disconnect of disabled ${hidden} failed ` + errLikeToLogString(e),
          );
        });
      }
      const actions = allConnectionActionsRef.current[hidden];
      if (actions.state.status === 'disconnected') continue;
      console.debug(`[App] disconnecting ${hidden}: disabled in App → Protocols`);
      void actions.disconnect().catch((e: unknown) => {
        console.warn(
          `mcL0339 [App] disconnect of disabled ${hidden} failed ` + errLikeToLogString(e),
        );
      });
    }
  }, [hiddenProtocols, capabilitiesByProtocol, meshtasticConnectionView.mqttStatus]);

  const handleShowOnMap = useScopeSafeCallback(
    (nodeId: number, lat: number, lon: number) => {
      useMapViewportStore.getState().requestFocus({ nodeId, lat, lon });
      setSelectedNodeId(null);
      const mapTabIndex = findFilteredTabIndexForPanel(
        selectByProtocol(tabsByProtocol, protocol),
        MAP_TAB_PANEL_INDEX,
      );
      if (mapTabIndex >= 0) {
        setActiveTab(mapTabIndex);
      }
    },
    [protocol, setSelectedNodeId, tabsByProtocol],
  );

  // Drop a message route when the owning protocol switches to another identity (even if Map is unmounted or on Traffic/Radar).
  useEffect(() => {
    const route = useMapMessageRouteStore.getState().route;
    if (!route) return;
    const currentId = selectByProtocol(identityIdByProtocol, route.protocol) ?? null;
    if (route.identityId !== currentId) {
      useMapMessageRouteStore.getState().clear();
    }
  }, [identityIdByProtocol]);

  const handleShowMessageRouteOnMap = useScopeSafeCallback(
    (route: ChatMessageRouteMapView) => {
      useMapTraceRouteStore.getState().clear();
      useMapMessageRouteStore.getState().setRoute(route, {
        protocol,
        identityId: selectByProtocol(identityIdByProtocol, protocol) ?? null,
      });
      // The route drawer renders in Overview: dock a popped-out Overview and request that mode
      // so a retained MapPanel sitting on Traffic/Radar switches back to the route.
      useMapViewportStore.getState().requestMapMode('overview');
      void window.electronAPI.satellitePanel
        .close(
          `mapOverview:${protocol}` as Parameters<
            typeof window.electronAPI.satellitePanel.close
          >[0],
        )
        .catch((e: unknown) => {
          console.debug('[App] dock map overview for route failed', e);
        });
      setSelectedNodeId(null);
      const mapTabIndex = findFilteredTabIndexForPanel(
        selectByProtocol(tabsByProtocol, protocol),
        MAP_TAB_PANEL_INDEX,
      );
      if (mapTabIndex >= 0) setActiveTab(mapTabIndex);
    },
    [identityIdByProtocol, protocol, setSelectedNodeId, tabsByProtocol],
  );

  const handleNavigateToReticulumConnection = useScopeSafeCallback(() => {
    const connectionTabIndex = findFilteredTabIndexForPanel(
      selectByProtocol(tabsByProtocol, 'reticulum'),
      0,
    );
    if (connectionTabIndex >= 0) {
      setActiveTab(connectionTabIndex);
    }
  }, [tabsByProtocol]);

  const [reticulumPropagationNavKey, setReticulumPropagationNavKey] = useState(0);
  const handleOpenReticulumPropagationSettings = useScopeSafeCallback(() => {
    const reticulumTabs = selectByProtocol(tabsByProtocol, 'reticulum');
    const radioTabIndex = findFilteredTabIndexForPanel(reticulumTabs, RADIO_TAB_PANEL_INDEX);
    if (protocol !== 'reticulum') {
      lastTabByProtocol.current.set(protocol, activeTab);
      lastPanelByProtocol.current.set(protocol, activePanelIndex);
      const nextTab = radioTabIndex >= 0 ? radioTabIndex : 0;
      scheduleProtocolCommit({
        pending: 'reticulum',
        nextProtocol: 'reticulum',
        nextTab,
        destinationPanel: reticulumTabs.tabIndexToPanelIndex[nextTab] ?? null,
        protocolChanged: true,
        enablePeers: selectByProtocol(capabilitiesByProtocol, 'reticulum').hasReticulumPeersList,
      });
    } else {
      beginProtocolSwitch();
      setPendingProtocolSelection(null);
      if (radioTabIndex >= 0) {
        setActiveTab(radioTabIndex);
      }
    }
    setReticulumPropagationNavKey((key) => key + 1);
  }, [
    activePanelIndex,
    activeTab,
    capabilitiesByProtocol,
    protocol,
    scheduleProtocolCommit,
    tabsByProtocol,
  ]);
  useEffect(() => {
    openReticulumPropagationSettingsRef.current = handleOpenReticulumPropagationSettings;
  }, [handleOpenReticulumPropagationSettings]);

  const handleRefreshReticulumDiagnostics = useScopeSafeCallback(() => {
    void latest_reticulumRuntimeRef.current.syncDiagnostics?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [reticulumRuntime]);

  const runReanalysis = useDiagnosticsStore((s) => s.runReanalysis);
  const ignoreMqttEnabled = useDiagnosticsStore((s) => s.ignoreMqttEnabled);
  const envMode = useDiagnosticsStore((s) => s.envMode);
  const ourPositionReference = useDiagnosticsStore((s) => s.ourPositionReference);

  useEffect(() => {
    runReanalysis(
      () => latest_nodesForUiRef.current,
      activeConnectionView.state.myNodeNum,
      capabilities,
    );
  }, [
    nodesForUi,
    activeConnectionView.state.myNodeNum,
    runReanalysis,
    ignoreMqttEnabled,
    envMode,
    capabilities,
    ourPositionReference,
  ]);

  const refreshActiveOurPosition = useScopeSafeCallback(() => {
    // Prefer protocol identity over MeshCore-like capability flags — MeshCom also sets
    // prefersDeviceOwnerLongNameInHeader and must not call MeshCore's refresh.
    const refresh =
      protocol === 'meshtastic'
        ? latest_meshtasticPanelActionsRef.current.refreshOurPosition
        : protocol === 'meshcore'
          ? latest_meshcorePanelActionsRef.current.refreshOurPosition
          : protocol === 'meshcom'
            ? latest_meshcomPanelActionsRef.current.refreshOurPosition
            : null;
    if (!refresh) return;
    void refresh().catch((e: unknown) => {
      console.debug('[App] refreshOurPosition after location change ' + errLikeToLogString(e));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [protocol, meshtasticPanelActions, meshcorePanelActions, meshcomPanelActions]);

  useRefreshPositionOnProtocolSwitch(protocol, refreshActiveOurPosition);

  useEffect(() => {
    const previousDeviceStatus = previousDeviceStatusRef.current;

    if (
      activeConnectionView.state.status === 'disconnected' &&
      previousDeviceStatus !== 'disconnected' &&
      telemetryNoticeDismissed
    ) {
      setTelemetryNoticeDismissed(false);
    }

    previousDeviceStatusRef.current = activeConnectionView.state.status;
  }, [activeConnectionView.state.status, telemetryNoticeDismissed]);

  const isConfigured = activeConnectionView.state.status === 'configured';
  const isOperational = isConfigured || activeConnectionView.state.status === 'stale';
  // Rooms is MeshCore-only and kept mounted across protocol switches, so its connection
  // prop must come from MeshCore's view rather than the active protocol's isOperational.
  const isMeshcoreOperational =
    meshcoreConnectionView.state.status === 'configured' ||
    meshcoreConnectionView.state.status === 'stale';
  const isReticulumConnectedOrOperational =
    reticulumConnectionView.state.status === 'configured' ||
    reticulumConnectionView.state.status === 'stale' ||
    reticulumConnectionView.state.status === 'connected';
  const isConnectedOrOperational =
    isOperational || activeConnectionView.state.status === 'connected';

  const meshtasticSelfRoleForChat = resolveAppliedMeshtasticDeviceRole(
    meshtasticDeviceRoleFromConfigSlice(meshtasticRuntime.meshtasticConfigSlices?.device),
    meshtasticUiNodes.get(meshtasticConnectionView.state.myNodeNum)?.role ?? null,
  );
  const shareLocationMeshtastic = useScopeSafeCallback(async () => {
    const pos = await latest_meshtasticPanelActionsRef.current.refreshOurPosition();
    return pos ? { lat: pos.lat, lon: pos.lon } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [meshtasticPanelActions]);
  const shareLocationMeshcore = useScopeSafeCallback(async () => {
    const pos = await latest_meshcorePanelActionsRef.current.refreshOurPosition();
    return pos ? { lat: pos.lat, lon: pos.lon } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [meshcorePanelActions]);
  const shareLocationReticulum = useScopeSafeCallback(async () => {
    const stored = readStoredStaticGps();
    const pos = await resolveOurPosition(undefined, undefined, stored?.lat, stored?.lon);
    return pos ? { lat: pos.lat, lon: pos.lon } : null;
  }, []);
  const shareLocationMeshcom = useScopeSafeCallback(async () => {
    const pos = await latest_meshcomPanelActionsRef.current.refreshOurPosition();
    return pos ? { lat: pos.lat, lon: pos.lon } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [meshcomPanelActions]);
  // Recompute each render so isShareMyLocationEnabled() / role changes apply immediately,
  // while keeping stable callback references so parked ChatSurface instances stay memoized.
  const meshtasticChatShareLocation = canTransmitLocation({
    protocol: 'meshtastic',
    meshtasticRole: meshtasticSelfRoleForChat,
  })
    ? shareLocationMeshtastic
    : undefined;
  const meshcoreChatShareLocation = canTransmitLocation({ protocol: 'meshcore' })
    ? shareLocationMeshcore
    : undefined;
  const reticulumChatShareLocation = canTransmitLocation({ protocol: 'reticulum' })
    ? shareLocationReticulum
    : undefined;
  const meshcomChatShareLocation = canTransmitLocation({ protocol: 'meshcom' })
    ? shareLocationMeshcom
    : undefined;
  const chatShareLocationByProtocol = protocolRecord(
    meshtasticChatShareLocation,
    meshcoreChatShareLocation,
    reticulumChatShareLocation,
    meshcomChatShareLocation,
  );
  const latest_chatShareLocationByProtocolRef = useRef(chatShareLocationByProtocol);
  latest_chatShareLocationByProtocolRef.current = chatShareLocationByProtocol;

  const hasLocalMeshtasticRadio =
    capabilities.hasRemoteAdmin &&
    meshtasticConnectionView.state.myNodeNum > 0 &&
    meshtasticConnectionView.state.connectionType != null &&
    meshtasticConnectionView.state.status !== 'disconnected';
  const isRemoteConfigureTarget =
    capabilities.hasRemoteAdmin && meshtasticRuntime.configureTargetNodeNum != null;
  const configTarget = useMemo((): ConfigTargetContext => {
    const remote = isRemoteConfigureTarget;
    return {
      mode: remote ? 'remote' : 'local',
      nodeNum: latest_meshtasticRuntimeRef.current.configureTargetNodeNum,
      isReady: !remote || latest_meshtasticRuntimeRef.current.remoteAdminStatus === 'ready',
      isLoading: latest_meshtasticRuntimeRef.current.remoteAdminStatus === 'loading',
      error: latest_meshtasticRuntimeRef.current.remoteAdminError,
      onRefresh:
        remote && latest_meshtasticRuntimeRef.current.configureTargetNodeNum != null
          ? () => {
              const target = latest_meshtasticRuntimeRef.current.configureTargetNodeNum;
              if (target == null) return Promise.resolve();
              return latest_meshtasticPanelActionsRef.current.refreshRemoteConfigSnapshot(
                target,
                'radio',
                {
                  force: true,
                },
              );
            }
          : undefined,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [isRemoteConfigureTarget, meshtasticRuntime, meshtasticPanelActions]);
  const effectiveChannelConfigs = isRemoteConfigureTarget
    ? (meshtasticRuntime.remoteConfigSnapshot?.channelConfigs ?? [])
    : meshtasticRuntime.channelConfigs;
  // Stable identity: RadioPanel syncs MeshCore LoRa form fields from this object, so a fresh
  // object per render would overwrite in-progress user edits.
  const meshcoreRadioFreq = meshcoreRuntime.selfInfo?.radioFreq;
  const meshcoreRadioBw = meshcoreRuntime.selfInfo?.radioBw;
  const meshcoreRadioSf = meshcoreRuntime.selfInfo?.radioSf;
  const meshcoreRadioCr = meshcoreRuntime.selfInfo?.radioCr;
  const meshcoreTxPower = meshcoreRuntime.selfInfo?.txPower;
  const hasMeshcoreSelfInfo = meshcoreRuntime.selfInfo != null;
  const meshcoreLoraConfig = useMemo(
    () =>
      capabilities.hasCompanionContactManagementConfig && hasMeshcoreSelfInfo
        ? {
            freq: meshcoreRadioFreq,
            bw: meshcoreRadioBw,
            sf: meshcoreRadioSf,
            cr: meshcoreRadioCr,
            txPower: meshcoreTxPower,
          }
        : undefined,
    [
      capabilities.hasCompanionContactManagementConfig,
      hasMeshcoreSelfInfo,
      meshcoreRadioFreq,
      meshcoreRadioBw,
      meshcoreRadioSf,
      meshcoreRadioCr,
      meshcoreTxPower,
    ],
  );
  const effectiveLoraConfig = isRemoteConfigureTarget
    ? (meshtasticRuntime.remoteConfigSnapshot?.loraConfig ?? null)
    : meshtasticRuntime.loraConfig;
  const effectiveModuleConfigs = isRemoteConfigureTarget
    ? (meshtasticRuntime.remoteConfigSnapshot?.moduleConfigs ?? {})
    : meshtasticRuntime.moduleConfigs;
  /** Live slices only (no display/last-known fallback) for Apply readiness and RadioPanel. */
  const effectiveLiveModuleConfigs = isRemoteConfigureTarget
    ? effectiveModuleConfigs
    : (meshtasticRuntime.liveModuleConfigs ?? {});
  const effectiveMeshtasticConfigSlices = isRemoteConfigureTarget
    ? (meshtasticRuntime.remoteConfigSnapshot?.configSlices ?? {})
    : meshtasticRuntime.meshtasticConfigSlices;
  const effectiveSecurityConfig = isRemoteConfigureTarget
    ? (meshtasticRuntime.remoteConfigSnapshot?.securityConfig ?? null)
    : meshtasticRuntime.securityConfig;
  const effectiveDeviceOwner = asRadioDeviceOwner(
    isRemoteConfigureTarget
      ? (meshtasticRuntime.remoteConfigSnapshot?.deviceOwner ?? null)
      : activeRuntime.deviceOwner,
  );
  const effectiveDeviceFixedPosition = isRemoteConfigureTarget
    ? (meshtasticRuntime.remoteConfigSnapshot?.deviceFixedPosition ?? null)
    : meshtasticRuntime.deviceFixedPosition;
  const effectiveRemoteChannelFailedIndices = isRemoteConfigureTarget
    ? (meshtasticRuntime.remoteConfigSnapshot?.failedChannelIndices ?? [])
    : undefined;
  const handleRetryRemoteChannelsTail = useScopeSafeCallback(() => {
    if (latest_meshtasticRuntimeRef.current.configureTargetNodeNum == null) return;
    const route = remoteConfigChannelRetryRoute(
      latest_meshtasticRuntimeRef.current.remoteConfigSnapshot ?? {},
    );
    void latest_meshtasticPanelActionsRef.current.refreshRemoteConfigSnapshot(
      latest_meshtasticRuntimeRef.current.configureTargetNodeNum,
      route,
      {
        force: true,
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [meshtasticRuntime, meshtasticPanelActions]);
  const configureNodeSelector =
    capabilities.hasRemoteAdmin && hasLocalMeshtasticRadio ? (
      <div className="mb-4">
        <RetryableLazy loader={loadConfigureNodeSelector} fallback={null} errorVariant="strip">
          {(ConfigureNodeSelector) => (
            <ConfigureNodeSelector
              nodes={latest_nodesForUiRef.current}
              myNodeNum={meshtasticConnectionView.state.myNodeNum}
              configureTargetNodeNum={latest_meshtasticRuntimeRef.current.configureTargetNodeNum}
              onConfigureTargetChange={
                latest_meshtasticPanelActionsRef.current.setConfigureTargetNodeNum
              }
              remoteAdminStatus={latest_meshtasticRuntimeRef.current.remoteAdminStatus}
              remoteAdminError={latest_meshtasticRuntimeRef.current.remoteAdminError}
              remoteAdminSessionStatus={
                latest_meshtasticRuntimeRef.current.configureTargetNodeNum != null
                  ? latest_meshtasticPanelActionsRef.current.getRemoteAdminSessionStatus(
                      latest_meshtasticRuntimeRef.current.configureTargetNodeNum,
                    )
                  : 'none'
              }
              isLocalRadioConnected={hasLocalMeshtasticRadio}
              getNodeName={latest_meshtasticPanelActionsRef.current.getNodeName}
              onRefresh={
                latest_meshtasticRuntimeRef.current.configureTargetNodeNum != null
                  ? () => {
                      const target = latest_meshtasticRuntimeRef.current.configureTargetNodeNum;
                      if (target == null) return Promise.resolve();
                      return latest_meshtasticPanelActionsRef.current.refreshRemoteConfigSnapshot(
                        target,
                        'radio',
                        {
                          force: true,
                        },
                      );
                    }
                  : undefined
              }
            />
          )}
        </RetryableLazy>
      </div>
    ) : null;

  const configureTargetNodeNum = meshtasticRuntime.configureTargetNodeNum;
  const refreshRemoteConfigSnapshot = meshtasticPanelActions.refreshRemoteConfigSnapshot;

  useEffect(() => {
    if (!isRemoteConfigureTarget || configureTargetNodeNum == null) return;
    if (!hasLocalMeshtasticRadio) return;
    if (activePanelIndex === MODULES_PANEL_INDEX) {
      void latest_meshtasticPanelActionsRef.current.refreshRemoteConfigSnapshot(
        configureTargetNodeNum,
        'modules',
      );
    } else if (activePanelIndex === SECURITY_PANEL_INDEX) {
      void latest_meshtasticPanelActionsRef.current.refreshRemoteConfigSnapshot(
        configureTargetNodeNum,
        'security',
      );
    }
  }, [
    activePanelIndex,
    configureTargetNodeNum,
    refreshRemoteConfigSnapshot,
    hasLocalMeshtasticRadio,
    isRemoteConfigureTarget,
  ]);

  const detailModalProtocol = useMemo((): MeshProtocol => {
    return resolveDetailModalProtocol(selectedNodeId, protocol, (p, nodeId) =>
      selectByProtocol(latest_uiNodesByProtocolRef.current, p).has(nodeId),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [selectedNodeId, protocol, uiNodesByProtocol]);

  const detailModalCapabilities = selectByProtocol(capabilitiesByProtocol, detailModalProtocol);
  const detailModalPanelActions = selectByProtocol(panelActionsByProtocol, detailModalProtocol);
  const latest_detailModalPanelActionsRef = useRef(detailModalPanelActions);
  latest_detailModalPanelActionsRef.current = detailModalPanelActions;

  const detailConnectionView = selectByProtocol(connectionViewByProtocol, detailModalProtocol);
  const detailIsOperational = useMemo(
    () =>
      detailConnectionView.state.status === 'configured' ||
      detailConnectionView.state.status === 'stale',
    [detailConnectionView.state.status],
  );
  const detailIsConnectedOrOperational = useMemo(
    () => detailIsOperational || detailConnectionView.state.status === 'connected',
    [detailIsOperational, detailConnectionView.state.status],
  );

  const detailModalNodes = selectByProtocol(uiNodesByProtocol, detailModalProtocol);
  const latest_detailModalNodesRef = useRef(detailModalNodes);
  latest_detailModalNodesRef.current = detailModalNodes;
  const detailMyNodeNum =
    detailModalProtocol === 'meshcore'
      ? meshcoreRuntime.selfNodeId
      : detailModalProtocol === 'meshcom'
        ? asNumericNodeId(meshcomRuntime.selfNodeId, meshcomRuntime.state.myNodeNum)
        : detailModalProtocol === 'reticulum'
          ? asNumericNodeId(reticulumRuntime.selfNodeId, reticulumRuntime.state.myNodeNum)
          : meshtasticConnectionView.state.myNodeNum;
  const detailHomeNode = detailModalNodes.get(detailMyNodeNum) ?? null;
  const latest_detailHomeNodeRef = useRef(detailHomeNode);
  latest_detailHomeNodeRef.current = detailHomeNode;

  const selectedNode = useMemo(() => {
    if (selectedNodeId == null) return null;
    const liveNode = latest_detailModalNodesRef.current.get(selectedNodeId);
    if (liveNode) return liveNode;

    const fallback = meshNodeStubForDetailModal(selectedNodeId);
    const historyPoints = latest_selectedNodeHistoryPointsRef.current;
    if (!historyPoints || historyPoints.length === 0) return fallback;

    let latest = historyPoints[0];
    for (let i = 1; i < historyPoints.length; i++) {
      if (historyPoints[i].t > latest.t) latest = historyPoints[i];
    }

    return {
      ...fallback,
      latitude: latest.lat,
      longitude: latest.lon,
      last_heard: Math.max(fallback.last_heard, Math.floor(latest.t / 1000)),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [selectedNodeId, detailModalNodes, selectedNodeHistoryPoints]);
  const latest_selectedNodeRef = useRef(selectedNode);
  latest_selectedNodeRef.current = selectedNode;

  // Staged hydrate may omit older nodes; lazy-load when opening detail for a miss.
  useEffect(() => {
    if (selectedNodeId == null) return;
    if (latest_detailModalNodesRef.current.has(selectedNodeId)) return;
    const identityId =
      detailModalProtocol === 'meshcore'
        ? meshcoreIdentityId
        : detailModalProtocol === 'meshtastic'
          ? meshtasticIdentityId
          : null;
    if (!identityId) return;
    let cancelled = false;
    void ensureNodeRecordFromDb(identityId, selectedNodeId).catch((e: unknown) => {
      if (cancelled) return;
      console.debug('[App] ensureNodeRecordFromDb failed ' + errLikeToLogString(e));
    });
    return () => {
      cancelled = true;
    };
  }, [
    selectedNodeId,
    detailModalNodes,
    detailModalProtocol,
    meshcoreIdentityId,
    meshtasticIdentityId,
  ]);

  const selectedNodeHistory = useMemo(() => {
    if (selectedNodeId == null || !latest_selectedNodeHistoryPointsRef.current) return undefined;
    return new Map([[selectedNodeId, latest_selectedNodeHistoryPointsRef.current]]);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [selectedNodeId, selectedNodeHistoryPoints]);
  const latest_selectedNodeHistoryRef = useRef(selectedNodeHistory);
  latest_selectedNodeHistoryRef.current = selectedNodeHistory;

  const handleResend = useScopeSafeCallback(
    (msg: ChatMessage) => {
      if (protocolSwitchPending) return;
      const args = buildResendArgs(msg);
      sendMessage(
        args.text,
        args.channelIndex,
        args.destination,
        args.replyTo,
        args.retryOfStoreId,
      );
    },
    [protocolSwitchPending, sendMessage],
  );

  const traceRouteHops = useMemo(() => {
    if (!latest_selectedNodeRef.current) return undefined;
    // MeshCore traceroute works without hasNeighborInfo; Meshtastic keeps the historical gate.
    if (protocol === 'meshtastic' && !capabilities.hasNeighborInfo) return undefined;
    return traceRouteHopLabels(
      asTraceRouteResultsMap(latest_activeRuntimeRef.current.traceRouteResults).get(
        latest_selectedNodeRef.current.node_id,
      ),
      activeConnectionView.state.myNodeNum,
      latest_panelActionsRef.current.getFullNodeLabel,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [
    selectedNode,
    panelActions,
    activeConnectionView.state.myNodeNum,
    capabilities.hasNeighborInfo,
    activeRuntime.traceRouteResults,
    protocol,
  ]);

  const handleShowTraceRouteOnMap = useScopeSafeCallback(
    (nodeId: number) => {
      const result = asTraceRouteResultsMap(latest_activeRuntimeRef.current.traceRouteResults).get(
        nodeId,
      );
      if (!result) return;
      const myNum = asNumericNodeId(
        latest_activeRuntimeRef.current.selfNodeId,
        activeConnectionView.state.myNodeNum,
      );
      const nodeIds = [myNum, ...result.route, result.from];
      useMapMessageRouteStore.getState().clear();
      useMapTraceRouteStore
        .getState()
        .setRoute(
          nodeIds,
          traceRouteHops && traceRouteHops.length > 0 ? traceRouteHops : undefined,
          {
            protocol,
            identityId: selectByProtocol(identityIdByProtocol, protocol) ?? null,
          },
        );
      useMapViewportStore.getState().requestMapMode('overview');
      // Match handleShowOnMap: close node detail when switching to Map.
      setSelectedNodeId(null);
      const mapTab = findTabIndexForSlot(activeTabMappings, 'Map');
      if (mapTab >= 0) setActiveTab(mapTab);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [
      activeRuntime.traceRouteResults,
      activeRuntime.selfNodeId,
      activeConnectionView.state.myNodeNum,
      activeTabMappings,
      traceRouteHops,
      protocol,
      setSelectedNodeId,
      identityIdByProtocol,
    ],
  );

  const meshcomGrcLocalEpoch = useSyncExternalStore(
    subscribeMeshcomGrcLocalChannels,
    () => getMeshcomGrcLocalChannels().join(';'),
    () => '',
  );

  const meshcomGrcHiddenEpoch = useSyncExternalStore(
    subscribeMeshcomGrcHiddenChannels,
    () => getMeshcomGrcHiddenChannels().join(';'),
    () => '',
  );

  /** MeshCom chat: ALL (*) + device listen + local opens + history-discovered GRC ids. */
  const meshcomChatChannels = useMemo(() => {
    const historyIds: number[] = [];
    const seenHist = new Set<number>();
    for (const msg of latest_meshcomUiMessagesRef.current) {
      const ch = msg.channel;
      if (typeof ch !== 'number' || ch <= 0 || seenHist.has(ch)) continue;
      seenHist.add(ch);
      historyIds.push(ch);
    }
    const listenGroupIds = meshcomListenGroupIdsFromSnapshot(
      latest_meshcomPanelActionsRef.current.deviceCommands.settings,
    );
    return buildMeshcomChatChannels({
      listenGroupIds,
      // meshcomGrcLocalEpoch is the subscribe snapshot (semicolon-joined ids).
      localGroupIds: parseMeshcomGrcIdList(meshcomGrcLocalEpoch),
      historyGroupIds: historyIds,
      hiddenGroupIds: parseMeshcomGrcIdList(meshcomGrcHiddenEpoch),
      labelAll: t('meshcom.channelAll'),
      labelGroup: (id) => t('meshcom.channelGroup', { id }),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [
    meshcomGrcHiddenEpoch,
    meshcomGrcLocalEpoch,
    meshcomPanelActions.deviceCommands.settings,
    meshcomUiMessages,
    t,
  ]);

  // Publish the radio's GRC listen filter for protocol pickers (scheduled broadcasts, macros)
  // that list MeshCom channels without access to the runtime settings object.
  useEffect(() => {
    setMeshcomListenGroupIds(
      meshcomListenGroupIdsFromSnapshot(
        latest_meshcomPanelActionsRef.current.deviceCommands.settings,
      ),
    );
  }, [meshcomPanelActions.deviceCommands.settings]);

  /** MeshCore chat: only show configured channels (key !== all zeros). */
  const chatChannelsByProtocol = useMemo(
    () =>
      protocolRecord(
        meshtasticDisconnectedChatChannels.channels,
        meshcoreDisconnectedChatChannels.channels,
        chatChannelsFromRuntimeChannels(latest_reticulumRuntimeRef.current.channels, {
          hasReticulumInterfaceConfig: reticulumCapabilities.hasReticulumInterfaceConfig,
          hasCompanionContactManagementConfig:
            reticulumCapabilities.hasCompanionContactManagementConfig,
        }),
        meshcomChatChannels,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [
      meshcomChatChannels,
      meshtasticCapabilities.hasCompanionContactManagementConfig,
      meshtasticCapabilities.hasReticulumInterfaceConfig,
      meshtasticDisconnectedChatChannels.channels,
      meshcoreCapabilities.hasCompanionContactManagementConfig,
      meshcoreCapabilities.hasReticulumInterfaceConfig,
      meshcoreDisconnectedChatChannels.channels,
      reticulumCapabilities.hasCompanionContactManagementConfig,
      reticulumCapabilities.hasReticulumInterfaceConfig,
      reticulumRuntime.channels,
    ],
  );
  const chatChannels = selectByProtocol(chatChannelsByProtocol, protocol);

  useEffect(() => {
    if (activePanelIndex !== MAP_TAB_PANEL_INDEX || visitedMapProtocols.has(protocol)) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- retain lightweight per-protocol map controllers after a visit
    setVisitedMapProtocols((previous) => new Set(previous).add(protocol));
  }, [activePanelIndex, protocol, visitedMapProtocols]);

  useEffect(() => {
    if (activePanelIndex !== CHAT_PANEL_INDEX || visitedChatProtocols.has(protocol)) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- retain per-protocol Chat after a visit (not cleared on protocol switch)
    setVisitedChatProtocols((previous) => new Set(previous).add(protocol));
  }, [activePanelIndex, protocol, visitedChatProtocols]);

  useEffect(() => {
    if (capabilities.hasRoomServersPanel && activePanelIndex === ROOMS_PANEL_INDEX) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- track Rooms tab visit for unread badge
      setRoomsTabVisited(true);
    }
  }, [activePanelIndex, capabilities.hasRoomServersPanel]);

  useEffect(() => {
    if (activePanelIndex === GAMES_PANEL_INDEX) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- track Games tab visit for keep-alive mount
      setGamesTabVisited(true);
    }
  }, [activePanelIndex]);

  useEffect(() => {
    if (activePanelIndex === RNGIT_PANEL_INDEX) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- track rngit tab visit for keep-alive mount
      setRngitTabVisited(true);
    }
    if (activePanelIndex === RNGIT_HOST_PANEL_INDEX) {
      setRngitHostTabVisited(true);
    }
  }, [activePanelIndex]);

  const handleOpenGamesSession = useScopeSafeCallback(
    (sessionId: string) => {
      // Gate on Reticulum capabilities — deep links must work while another protocol is active.
      if (!reticulumCapabilities.hasLrgpGames) return;
      if (!reticulumEnabled) {
        console.debug('[App] games deep link ignored: Reticulum disabled in App → Protocols');
        return;
      }
      void (async () => {
        const gamesTabIndex = findFilteredTabIndexForPanel(
          selectByProtocol(tabsByProtocol, 'reticulum'),
          GAMES_PANEL_INDEX,
        );
        if (protocol === 'reticulum' && getPendingProtocolSelection() == null) {
          if (gamesTabIndex >= 0) {
            setActiveTab(gamesTabIndex);
            setGamesTabVisited(true);
          }
        } else {
          if (protocol !== 'reticulum') {
            lastTabByProtocol.current.set(protocol, activeTab);
            lastPanelByProtocol.current.set(protocol, activePanelIndex);
          }
          scheduleProtocolCommit({
            pending: protocol === 'reticulum' ? null : 'reticulum',
            nextProtocol: 'reticulum',
            nextTab: gamesTabIndex >= 0 ? gamesTabIndex : 0,
            destinationPanel: gamesTabIndex >= 0 ? GAMES_PANEL_INDEX : null,
            protocolChanged: protocol !== 'reticulum',
            enablePeers: reticulumCapabilities.hasReticulumPeersList,
          });
        }
        await openReticulumGameSession(sessionId);
      })();
    },
    [
      activePanelIndex,
      activeTab,
      protocol,
      reticulumCapabilities.hasLrgpGames,
      reticulumCapabilities.hasReticulumPeersList,
      reticulumEnabled,
      scheduleProtocolCommit,
      tabsByProtocol,
    ],
  );

  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<{ sessionId?: string }>).detail;
      if (typeof detail?.sessionId === 'string' && detail.sessionId.trim()) {
        handleOpenGamesSession(detail.sessionId);
      }
    };
    window.addEventListener('mesh-client:openGamesSession', onOpen);
    return () => {
      window.removeEventListener('mesh-client:openGamesSession', onOpen);
    };
  }, [handleOpenGamesSession]);

  const handleOpenNomadPage = useScopeSafeCallback(
    (destinationHash: string, path: string) => {
      // Gate on Reticulum capabilities — links must work while another protocol is active.
      if (!reticulumCapabilities.hasNomadNetworkPanel) return;
      if (!reticulumEnabled) {
        console.debug('[App] Nomad link ignored: Reticulum disabled in App → Protocols');
        return;
      }
      const nomadTabIndex = findFilteredTabIndexForPanel(
        selectByProtocol(tabsByProtocol, 'reticulum'),
        NOMAD_NETWORK_PANEL_INDEX,
      );
      if (protocol === 'reticulum' && getPendingProtocolSelection() == null) {
        if (nomadTabIndex >= 0) {
          setActiveTab(nomadTabIndex);
          setNomadTabVisited(true);
        }
      } else {
        if (protocol !== 'reticulum') {
          lastTabByProtocol.current.set(protocol, activeTab);
          lastPanelByProtocol.current.set(protocol, activePanelIndex);
        }
        scheduleProtocolCommit({
          pending: protocol === 'reticulum' ? null : 'reticulum',
          nextProtocol: 'reticulum',
          nextTab: nomadTabIndex >= 0 ? nomadTabIndex : 0,
          destinationPanel: nomadTabIndex >= 0 ? NOMAD_NETWORK_PANEL_INDEX : null,
          protocolChanged: protocol !== 'reticulum',
          enablePeers: reticulumCapabilities.hasReticulumPeersList,
        });
      }
      void useNomadPageViewerStore.getState().loadPage(destinationHash, path);
    },
    [
      activePanelIndex,
      activeTab,
      protocol,
      reticulumCapabilities.hasNomadNetworkPanel,
      reticulumCapabilities.hasReticulumPeersList,
      reticulumEnabled,
      scheduleProtocolCommit,
      tabsByProtocol,
    ],
  );

  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<OpenNomadPageDetail>).detail;
      if (detail?.destinationHash) {
        handleOpenNomadPage(detail.destinationHash, detail.path);
      }
    };
    window.addEventListener(OPEN_NOMAD_PAGE_EVENT, onOpen);
    return () => {
      window.removeEventListener(OPEN_NOMAD_PAGE_EVENT, onOpen);
    };
  }, [handleOpenNomadPage]);

  const handleOpenRrcHubTab = useScopeSafeCallback(() => {
    // Gate on Reticulum capabilities — micron rrc:// links must work while another protocol is active.
    if (!reticulumCapabilities.hasRrcPanel) return;
    if (!reticulumEnabled) {
      console.debug('[App] rrc:// link ignored: Reticulum disabled in App → Protocols');
      return;
    }
    const rrcTabIndex = findFilteredTabIndexForPanel(
      selectByProtocol(tabsByProtocol, 'reticulum'),
      RRC_PANEL_INDEX,
    );
    if (protocol === 'reticulum' && getPendingProtocolSelection() == null) {
      if (rrcTabIndex >= 0) {
        setActiveTab(rrcTabIndex);
        setRrcTabVisited(true);
      }
    } else {
      if (protocol !== 'reticulum') {
        lastTabByProtocol.current.set(protocol, activeTab);
        lastPanelByProtocol.current.set(protocol, activePanelIndex);
      }
      scheduleProtocolCommit({
        pending: protocol === 'reticulum' ? null : 'reticulum',
        nextProtocol: 'reticulum',
        nextTab: rrcTabIndex >= 0 ? rrcTabIndex : 0,
        destinationPanel: rrcTabIndex >= 0 ? RRC_PANEL_INDEX : null,
        protocolChanged: protocol !== 'reticulum',
        enablePeers: reticulumCapabilities.hasReticulumPeersList,
      });
    }
  }, [
    activePanelIndex,
    activeTab,
    protocol,
    reticulumCapabilities.hasReticulumPeersList,
    reticulumCapabilities.hasRrcPanel,
    reticulumEnabled,
    scheduleProtocolCommit,
    tabsByProtocol,
  ]);

  const openChatFromNotification = useScopeSafeCallback(
    (target: ChatNotificationTarget) => {
      const targetProtocol = target.kind === 'rrc' ? 'reticulum' : target.protocol;
      if (!enabledProtocols.includes(targetProtocol)) {
        console.debug(
          `[App] notification click ignored: ${targetProtocol} disabled in App → Protocols`,
        );
        return;
      }
      const destinationPanelIndex = target.kind === 'rrc' ? RRC_PANEL_INDEX : CHAT_PANEL_INDEX;
      const tabIndex = findFilteredTabIndexForPanel(
        selectByProtocol(tabsByProtocol, targetProtocol),
        destinationPanelIndex,
      );
      if (protocol === targetProtocol && getPendingProtocolSelection() == null) {
        if (tabIndex >= 0) setActiveTab(tabIndex);
        if (target.kind === 'rrc') setRrcTabVisited(true);
        else {
          setVisitedChatProtocols((previous) =>
            previous.has(targetProtocol) ? previous : new Set(previous).add(targetProtocol),
          );
        }
      } else {
        if (protocol !== targetProtocol) {
          lastTabByProtocol.current.set(protocol, activeTab);
          lastPanelByProtocol.current.set(protocol, activePanelIndex);
        }
        scheduleProtocolCommit({
          pending: protocol === targetProtocol ? null : targetProtocol,
          nextProtocol: targetProtocol,
          nextTab: tabIndex >= 0 ? tabIndex : 0,
          destinationPanel: tabIndex >= 0 ? destinationPanelIndex : null,
          protocolChanged: protocol !== targetProtocol,
          enablePeers: selectByProtocol(capabilitiesByProtocol, targetProtocol)
            .hasReticulumPeersList,
        });
      }
      if (target.kind === 'rrc') {
        focusRrcNotificationTarget(target, useRrcSessionStore.getState());
      } else if (target.dmPeer != null) {
        setPendingDmTarget({ protocol: target.protocol, peer: target.dmPeer });
      } else if (target.channel != null) {
        // Explicit navigation (search / notification / starred inbox) must reopen a
        // user-hidden MeshCom GRC so ChatPanel can resolve the channel. Automatic
        // history discovery still respects the hide tombstone via buildMeshcomChatChannels.
        if (target.protocol === 'meshcom' && target.channel > 0) {
          addMeshcomGrcLocalChannel(target.channel);
        }
        setPendingChannelTarget({ protocol: target.protocol, channel: target.channel });
      }
    },
    [
      activePanelIndex,
      activeTab,
      capabilitiesByProtocol,
      enabledProtocols,
      protocol,
      scheduleProtocolCommit,
      tabsByProtocol,
    ],
  );
  const openChatFromNotificationRef = useRef(openChatFromNotification);
  useEffect(() => {
    openChatFromNotificationRef.current = openChatFromNotification;
  }, [openChatFromNotification]);
  const onChatNotificationClick = useScopeSafeCallback((target: ChatNotificationTarget) => {
    openChatFromNotificationRef.current(target);
  }, []);

  const handleTeamRosterSendDm = useScopeSafeCallback(
    (args: {
      protocol: MeshProtocol;
      destination: number;
      reticulumHash?: string | null;
      text: string;
    }): boolean => {
      if (!selectByProtocol(chatSendAvailableByProtocol, args.protocol)) {
        console.warn('mcL0340 [App] team roster send unavailable for protocol', args.protocol);
        return false;
      }
      let destination = args.destination;
      if (args.protocol === 'reticulum' && args.reticulumHash) {
        try {
          destination = openReticulumDmFromHash(args.reticulumHash);
        } catch (err) {
          console.warn(
            'mcL0341 [App] team roster Reticulum DM failed ' +
              (err instanceof Error ? err.message : String(err)),
          );
          return false;
        }
      }
      try {
        const send = selectByProtocol(latest_autoResendSendByProtocolRef.current, args.protocol);
        const storeId = send(args.text, 0, destination);
        if (storeId == null) {
          console.warn(
            'mcL0342 [App] team roster send returned no store id',
            args.protocol,
            destination,
          );
          return false;
        }
        return true;
      } catch (err) {
        console.warn(
          'mcL0343 [App] team roster send threw ' +
            (err instanceof Error ? err.message : String(err)),
        );
        return false;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [autoResendSendByProtocol, chatSendAvailableByProtocol],
  );

  useEffect(() => {
    const onOpen = () => {
      handleOpenRrcHubTab();
    };
    window.addEventListener(OPEN_RRC_HUB_EVENT, onOpen);
    return () => {
      window.removeEventListener(OPEN_RRC_HUB_EVENT, onOpen);
    };
  }, [handleOpenRrcHubTab]);

  useEffect(() => {
    setReticulumGamesTabFocused(
      protocol === 'reticulum' &&
        capabilities.hasLrgpGames &&
        activePanelIndex === GAMES_PANEL_INDEX,
    );
    return () => {
      setReticulumGamesTabFocused(false);
    };
  }, [protocol, capabilities.hasLrgpGames, activePanelIndex]);

  useEffect(() => {
    if (activePanelIndex === RRC_PANEL_INDEX) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- track RRC tab visit for keep-alive mount
      setRrcTabVisited(true);
    }
    if (activePanelIndex === RRC_HUB_PANEL_INDEX) {
      setRrcHubTabVisited(true);
    }
  }, [activePanelIndex]);

  useEffect(() => {
    if (activePanelIndex === REMOTE_PANEL_INDEX) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- track Remote tab visit for keep-alive mount
      setRemoteTabVisited(true);
    }
  }, [activePanelIndex]);

  useEffect(() => {
    if (activePanelIndex === NOMAD_NETWORK_PANEL_INDEX) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- track Nomad tab visit for keep-alive mount
      setNomadTabVisited(true);
    }
  }, [activePanelIndex]);

  useEffect(() => {
    if (activePanelIndex === NODES_PANEL_INDEX) {
      if (capabilities.hasReticulumPeersList) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- track Peers tab visit for keep-alive mount
        setPeersTabVisited(true);
      } else {
        setNodeListTabVisited(true);
      }
    }
  }, [activePanelIndex, capabilities.hasReticulumPeersList]);

  useEffect(() => {
    if (activePanelIndex === APP_PANEL_INDEX) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- track App tab visit for lazy mount
      setAppTabVisited(true);
    }
  }, [activePanelIndex]);

  // Launcher channel search, built only while the launcher is open.
  const launcherChannels = useMemo<LauncherChannelItem[]>(
    () =>
      launcherOpen
        ? chatChannels.map((ch) => ({
            index: ch.index,
            name: ch.name,
            search: ch.name.toLowerCase(),
          }))
        : [],
    [launcherOpen, chatChannels],
  );

  useEffect(() => {
    const liveResolvedMessageCount = selectByProtocol(storeMessageCountByProtocol, protocol);
    const rfBusy = getMeshcoreCompanionRepeaterRfBusySnapshot();
    const silentBulk = getMeshcoreSilentBulkDrainSnapshot();
    const storedLocale = parseStoredJson<{ locale?: unknown }>(
      getAppSettingsRaw(),
      'debug snapshot locale',
    )?.locale;
    setDebugSnapshotUiContext({
      activePanelIndex,
      chatTabVisited: visitedChatProtocols.has(protocol),
      chatPanelFrozen: false,
      frozenMessageCount: null,
      liveResolvedMessageCount,
      activeProtocol: protocol,
      appLocale: i18n.language,
      storedLocaleValid: storedLocale === undefined || isSupportedLocale(storedLocale),
      waitingMessagesSilentDrainActive:
        latest_meshcoreRuntimeRef.current.waitingMessagesSilentDrainActive,
      waitingMessagesDrainDeferred: latest_meshcoreRuntimeRef.current.waitingMessagesDrainDeferred,
      meshcoreDrain: {
        meshcoreCompanionRepeaterRfBusy: rfBusy.repeaterRfBusy,
        meshcoreCliReplyHoldCount: rfBusy.cliReplyHoldCount,
        meshcoreAdminRpcInFlightCount: rfBusy.adminRpcInFlightCount,
        meshcoreTraceRpcInFlightCount: rfBusy.traceRpcInFlightCount,
        meshcoreTraceResponsesInFlightCount: rfBusy.traceResponsesInFlightCount,
        meshcoreSilentBulkSkipped: silentBulk.silentBulkSkipped,
        meshcoreSilentBulkTimeoutStreak: silentBulk.silentBulkTimeoutStreak,
      },
    });
  }, [
    activePanelIndex,
    visitedChatProtocols,
    protocol,
    storeMessageCountByProtocol,
    meshcoreRuntime.waitingMessagesSilentDrainActive,
    meshcoreRuntime.waitingMessagesDrainDeferred,
    i18n.language,
  ]);

  useEffect(() => {
    setDebugSnapshotMeshtasticContext(
      buildDebugSnapshotMeshtasticContextFromRuntime(
        latest_meshtasticRuntimeRef.current.channels,
        latest_meshtasticRuntimeRef.current.channelConfigs,
      ),
    );
  }, [meshtasticRuntime.channels, meshtasticRuntime.channelConfigs]);

  useEffect(() => {
    setDebugSnapshotMeshcoreRadioLive(
      buildDebugSnapshotMeshcoreRadioLive(
        latest_meshcoreRuntimeRef.current.selfInfo,
        latest_meshcoreRuntimeRef.current.state,
        latest_meshcoreRuntimeRef.current.meshcoreRadioContactsLoaded
          ? latest_meshcoreRuntimeRef.current.meshcoreContactsForTelemetry.length
          : null,
      ),
    );
  }, [
    meshcoreRuntime.selfInfo,
    meshcoreRuntime.state,
    meshcoreRuntime.meshcoreContactsForTelemetry,
    meshcoreRuntime.meshcoreRadioContactsLoaded,
  ]);

  const syncWaitingMessages = meshcoreRuntime.syncWaitingMessages;
  const handleMeshcoreSyncWaitingMessages = useScopeSafeCallback(async () => {
    try {
      await latest_meshcoreRuntimeRef.current.syncWaitingMessages();
    } catch (err: unknown) {
      console.warn('mcL0344 [App] syncWaitingMessages failed ' + errLikeToLogString(err));
      addToast(
        t('chatPanel.waitingMessagesSyncFailed', {
          message: err instanceof Error ? err.message : t('appPanel.unknownError'),
        }),
        'error',
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [syncWaitingMessages, addToast, t]);

  const meshcoreWaitingMessagesInput = useMemo(
    () => ({
      waitingMessagesCount: latest_meshcoreRuntimeRef.current.waitingMessagesCount,
      waitingMessagesSyncActive: latest_meshcoreRuntimeRef.current.waitingMessagesSyncActive,
      waitingMessagesSyncProgress: latest_meshcoreRuntimeRef.current.waitingMessagesSyncProgress,
      waitingMessagesSilentDrainActive:
        latest_meshcoreRuntimeRef.current.waitingMessagesSilentDrainActive,
      waitingMessagesDrainDeferred: latest_meshcoreRuntimeRef.current.waitingMessagesDrainDeferred,
      connectionType: meshcoreConnectionView.state.connectionType,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [
      meshcoreRuntime.waitingMessagesCount,
      meshcoreRuntime.waitingMessagesSyncActive,
      meshcoreRuntime.waitingMessagesSyncProgress,
      meshcoreRuntime.waitingMessagesSilentDrainActive,
      meshcoreRuntime.waitingMessagesDrainDeferred,
      meshcoreConnectionView.state.connectionType,
    ],
  );

  const showMeshcoreWaitingMessagesIndicator =
    meshcoreCapabilities.hasCompanionContactManagementConfig &&
    meshcoreWaitingMessagesVisibleForProtocol(meshcoreWaitingMessagesInput, protocol);

  const handleDmTargetConsumed = useScopeSafeCallback(() => {
    setPendingDmTarget(null);
  }, []);
  const handleChannelTargetConsumed = useScopeSafeCallback(() => {
    setPendingChannelTarget(null);
  }, []);
  const handleMessageFocusConsumed = useScopeSafeCallback(() => {
    setPendingMessageFocus(null);
  }, []);
  const openGlobalMessageSearch = useScopeSafeCallback(() => {
    setGlobalMessageSearchOpen(true);
  }, []);
  const handleGlobalMessageSearchHit = useScopeSafeCallback(
    (hit: GlobalMessageSearchHit, query?: string) => {
      let dmPeer = hit.dmPeer;
      if (hit.protocol === 'reticulum' && hit.reticulumPeerHash) {
        try {
          dmPeer = openReticulumDmFromHash(hit.reticulumPeerHash);
        } catch (err) {
          console.warn(
            'mcL0345 [App] global search open Reticulum DM failed ' + errLikeToLogString(err),
          );
          dmPeer = null;
        }
      }
      openChatFromNotification({
        kind: 'chat',
        protocol: hit.protocol,
        channel: hit.channel,
        dmPeer,
      });
      const opened = dmPeer === hit.dmPeer ? hit : { ...hit, dmPeer };
      const highlight = query?.trim() ?? '';
      setPendingMessageFocus({
        timestamp: hit.timestamp,
        packetId: hit.packetId,
        reticulumMessageHash: hit.reticulumMessageHash,
        dbId: hit.dbId,
        ...(highlight ? { highlightQuery: highlight } : {}),
        focusRow: chatMessageFromSearchHit(opened),
        protocol: hit.protocol,
      });
    },
    [openChatFromNotification],
  );

  const { refreshMessagesFromDb: refreshMeshtasticMessagesInStore } = meshtasticDbRefresh;
  const {
    refreshNodesFromDb: refreshMeshcoreNodesInStore,
    refreshMessagesFromDb: refreshMeshcoreMessagesInStore,
  } = meshcoreDbRefresh;
  const {
    refreshNodesFromDb: refreshMeshcomNodesInStore,
    refreshMessagesFromDb: refreshMeshcomMessagesInStore,
  } = meshcomDbRefresh;

  const refreshNodesFromDb = useScopeSafeCallback(() => {
    const protocolPanelActions =
      protocol === 'meshtastic'
        ? latest_meshtasticPanelActionsRef.current
        : protocol === 'meshcore'
          ? latest_meshcorePanelActionsRef.current
          : protocol === 'reticulum'
            ? latest_reticulumPanelActionsRef.current
            : latest_meshcomPanelActionsRef.current;
    if (protocol === 'meshcom') {
      // MeshCom nodes are contacts; replace so a DB clear also empties the live bucket.
      void refreshMeshcomNodesInStore({ nodesMode: 'replace' });
    } else if (capabilities.hasRemoteAdmin) {
      // Meshtastic runtime refresh already replace-syncs the identity node store.
      void protocolPanelActions.refreshNodesFromDb();
    } else {
      void protocolPanelActions.refreshNodesFromDb();
      void refreshMeshcoreNodesInStore({ nodesMode: 'replace' });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [
    capabilities.hasRemoteAdmin,
    panelActions,
    protocol,
    refreshMeshcomNodesInStore,
    refreshMeshcoreNodesInStore,
  ]);

  const refreshMessagesFromDb = useScopeSafeCallback(
    (opts?: MessageClearRefreshOptions) => {
      const replace =
        opts?.replaceFromDb === true ||
        opts?.messagesMode === 'replace' ||
        opts?.clearedAll === true ||
        opts?.clearedChannel != null;
      const messagesMode = replace ? 'replace' : 'upsert';
      const replaceFromDb = replace;

      const protocolPanelActions =
        protocol === 'meshtastic'
          ? latest_meshtasticPanelActionsRef.current
          : protocol === 'meshcore'
            ? latest_meshcorePanelActionsRef.current
            : protocol === 'reticulum'
              ? latest_reticulumPanelActionsRef.current
              : latest_meshcomPanelActionsRef.current;
      if (protocol === 'meshcom') {
        void refreshMeshcomMessagesInStore({ messagesMode });
      } else if (capabilities.hasRemoteAdmin) {
        void protocolPanelActions.refreshMessagesFromDb({ replaceFromDb });
        void refreshMeshtasticMessagesInStore({ messagesMode });
      } else {
        void protocolPanelActions.refreshMessagesFromDb({ replaceFromDb });
        void refreshMeshcoreMessagesInStore({ messagesMode });
      }

      if (opts?.clearedAll) {
        clearPersistedLastReadForProtocol(protocol);
        if (capabilities.hasRoomServersPanel) {
          clearPersistedRoomsLastRead();
        }
      } else if (opts?.clearedChannel != null) {
        removePersistedLastReadForChannel(protocol, opts.clearedChannel);
        if (
          capabilities.hasRoomServersPanel &&
          opts.clearedChannel === MESHCORE_ROOM_MESSAGE_CHANNEL
        ) {
          clearPersistedRoomsLastRead();
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [
      protocol,
      panelActions,
      capabilities.hasRemoteAdmin,
      capabilities.hasRoomServersPanel,
      refreshMeshtasticMessagesInStore,
      refreshMeshcomMessagesInStore,
      refreshMeshcoreMessagesInStore,
    ],
  );

  // Chat's channel menu clears one MeshCore channel's saved messages, as App settings does.
  const clearMeshcoreChatChannelMessages = useScopeSafeCallback(
    async (index: number, radioNodeId: number, channelKey?: string) => {
      await window.electronAPI.db.clearMeshcoreMessagesByChannel(
        index,
        radioNodeId,
        channelKey,
        getIdentityIdForProtocolClear('meshcore'),
      );
      refreshMessagesFromDb({
        clearedChannel: index,
        replaceFromDb: true,
        messagesMode: 'replace',
      });
    },
    [refreshMessagesFromDb],
  );

  // Stable ref-backed per-protocol DM clear callbacks so parked ChatSurface instances stay memoized.
  const clearDmInputsRef = useRef({
    uiNodesByProtocol,
    uiMessagesByProtocol,
    friendsOwnNodeIdsByProtocol,
    reticulumIdentityId,
    meshtasticPanelActions,
    meshcorePanelActions,
    reticulumPanelActions,
    refreshMeshtasticMessagesInStore,
    refreshMeshcoreMessagesInStore,
    refreshMeshcomMessagesInStore,
  });
  useEffect(() => {
    clearDmInputsRef.current = {
      uiNodesByProtocol: latest_uiNodesByProtocolRef.current,
      uiMessagesByProtocol: latest_uiMessagesByProtocolRef.current,
      friendsOwnNodeIdsByProtocol: latest_friendsOwnNodeIdsByProtocolRef.current,
      reticulumIdentityId,
      meshtasticPanelActions: latest_meshtasticPanelActionsRef.current,
      meshcorePanelActions: latest_meshcorePanelActionsRef.current,
      reticulumPanelActions: latest_reticulumPanelActionsRef.current,
      refreshMeshtasticMessagesInStore,
      refreshMeshcoreMessagesInStore,
      refreshMeshcomMessagesInStore,
    };
  }, [
    uiNodesByProtocol,
    uiMessagesByProtocol,
    friendsOwnNodeIdsByProtocol,
    reticulumIdentityId,
    meshtasticPanelActions,
    meshcorePanelActions,
    reticulumPanelActions,
    refreshMeshtasticMessagesInStore,
    refreshMeshcoreMessagesInStore,
    refreshMeshcomMessagesInStore,
  ]);
  const clearDmForProtocol = useScopeSafeCallback(
    async (targetProtocol: MeshProtocol, peerNodeId: number) => {
      const latest = clearDmInputsRef.current;
      await clearDmConversation({
        protocol: targetProtocol,
        peerNodeId,
        nodes: selectByProtocol(latest.uiNodesByProtocol, targetProtocol),
        messages: selectByProtocol(latest.uiMessagesByProtocol, targetProtocol),
        ownNodeIds: selectByProtocol(latest.friendsOwnNodeIdsByProtocol, targetProtocol),
        reticulumIdentityId: latest.reticulumIdentityId,
        refreshMessages: async () => {
          if (targetProtocol === 'meshtastic') {
            latest.meshtasticPanelActions.refreshMessagesFromDb({ replaceFromDb: true });
            await latest.refreshMeshtasticMessagesInStore({ messagesMode: 'replace' });
          } else if (targetProtocol === 'meshcore') {
            await latest.meshcorePanelActions.refreshMessagesFromDb({ replaceFromDb: true });
            await latest.refreshMeshcoreMessagesInStore({ messagesMode: 'replace' });
          } else if (targetProtocol === 'reticulum') {
            await latest.reticulumPanelActions.refreshMessagesFromDb();
          } else {
            await latest.refreshMeshcomMessagesInStore({ messagesMode: 'replace' });
          }
        },
      });
    },
    [],
  );
  const handleClearMeshtasticDm = useScopeSafeCallback(
    (peerNodeId: number) => clearDmForProtocol('meshtastic', peerNodeId),
    [clearDmForProtocol],
  );
  const handleClearMeshcoreDm = useScopeSafeCallback(
    (peerNodeId: number) => clearDmForProtocol('meshcore', peerNodeId),
    [clearDmForProtocol],
  );
  const handleClearReticulumDm = useScopeSafeCallback(
    (peerNodeId: number) => clearDmForProtocol('reticulum', peerNodeId),
    [clearDmForProtocol],
  );
  const handleClearMeshcomDm = useScopeSafeCallback(
    (peerNodeId: number) => clearDmForProtocol('meshcom', peerNodeId),
    [clearDmForProtocol],
  );
  const clearDmMessagesByProtocol = useMemo(
    () =>
      ({
        meshtastic: handleClearMeshtasticDm,
        meshcore: handleClearMeshcoreDm,
        reticulum: handleClearReticulumDm,
        meshcom: handleClearMeshcomDm,
      }) as const,
    [handleClearMeshtasticDm, handleClearMeshcoreDm, handleClearReticulumDm, handleClearMeshcomDm],
  );

  // Dual-mode: each protocol manages its own MQTT connection independently.
  // Keep Meshtastic MQTT sockets across tabs; live ingest is gated separately.

  const hasMeshtasticRfDevice =
    meshtasticConnectionView.state.connectionType != null &&
    meshtasticConnectionView.state.status !== 'disconnected';

  useEffect(() => {
    if (shouldMaintainMeshtasticMqttConnection(protocol, hasMeshtasticRfDevice)) return;
    if (meshtasticConnectionView.mqttStatus === 'disconnected') return;
    void window.electronAPI.mqtt.disconnect('meshtastic').catch((e: unknown) => {
      console.debug('[App] Meshtastic MQTT disconnect on MeshCore tab ' + errLikeToLogString(e));
    });
  }, [protocol, hasMeshtasticRfDevice, meshtasticConnectionView.mqttStatus]);

  const prevProtocolForMqttAutostartRef = useRef<MeshProtocol>(protocol);

  // Connect Meshtastic MQTT when switching to the Meshtastic tab after startup skipped it.
  useEffect(() => {
    const prev = prevProtocolForMqttAutostartRef.current;
    prevProtocolForMqttAutostartRef.current = protocol;
    if (!capabilities.hasMqttHybrid) return;
    if (selectByProtocol(capabilitiesByProtocol, prev).hasMqttHybrid) return;
    if (meshtasticConnectionView.mqttStatus !== 'disconnected') return;
    void tryAutoLaunchMqtt('meshtastic').catch((e: unknown) => {
      console.warn('mcL0346 [App] MQTT auto-launch on tab switch failed ' + errLikeToLogString(e));
    });
  }, [
    protocol,
    meshtasticConnectionView.mqttStatus,
    capabilities.hasMqttHybrid,
    capabilitiesByProtocol,
  ]);

  // ─── MQTT auto-launch on startup ─────────────────────────────────
  // After the mesh-profile bootstrap has bound the runtimes to the active profile.
  useEffect(() => {
    let cancelled = false;
    void autoLaunchMqttAtStartup(() => cancelled);
    return () => {
      cancelled = true;
    };
  }, []);

  // ─── LetsMesh JWT proactive/reactive refresh ──────────────────────
  useEffect(() => {
    const off = window.electronAPI.mqtt.onRequestTokenRefresh(
      ({ connectionId, serverHost, requestId, publicKey }) => {
        const doRefresh = async () => {
          try {
            const identity = await readMeshcoreIdentityAsync();
            if (!identity?.private_key || !identity?.public_key) {
              console.warn('mcL0348 [App] token refresh requested but no identity available');
              return;
            }
            if (publicKey && meshcoreClientKeyHexFromIdentity(identity) !== publicKey) return;
            const { token, expiresAt } = await generateLetsMeshAuthToken(identity, serverHost);
            await window.electronAPI.mqtt.updateMeshcoreToken(
              connectionId,
              serverHost,
              token,
              expiresAt,
              requestId,
            );
          } catch (e) {
            console.warn('mcL0349 [App] token refresh failed ' + errLikeToLogString(e));
          }
        };
        void doRefresh();
      },
    );
    return off;
  }, []);

  // ─── Auto-update event subscriptions ─────────────────────────────
  useEffect(() => {
    const offChecking = window.electronAPI.update.onChecking((payload?: UpdateCheckingPayload) => {
      menuUpdateNotifyCtrl.onChecking(payload);
      setUpdateState({ phase: 'idle' });
    });
    const offAvailable = window.electronAPI.update.onAvailable((info) => {
      setUpdateState({
        phase: 'available',
        version: info.version,
        releaseUrl: info.releaseUrl,
        isPackaged: info.isPackaged,
        isMac: info.isMac,
      });
      menuUpdateNotifyCtrl.flushSettled('available', { version: info.version });
    });
    const offNotAvailable = window.electronAPI.update.onNotAvailable(() => {
      setUpdateState((s) => ({ ...s, phase: 'up-to-date' }));
      menuUpdateNotifyCtrl.flushSettled('upToDate');
    });
    const offProgress = window.electronAPI.update.onProgress((info) => {
      setUpdateState((s) => ({ ...s, phase: 'downloading', percent: info.percent }));
    });
    const offDownloaded = window.electronAPI.update.onDownloaded(() => {
      setUpdateState((s) => ({ ...s, phase: 'ready' }));
    });
    const offError = window.electronAPI.update.onError((info) => {
      const message = resolveUpdateErrorMessage(t, info);
      setUpdateState((s) => ({ ...s, phase: 'error', errorMessage: message }));
      menuUpdateNotifyCtrl.flushSettled('error', { message });
    });
    const offOffline = window.electronAPI.update.onOffline(() => {
      setUpdateState((s) =>
        s.phase === 'ready'
          ? { ...s, errorMessage: undefined }
          : { ...s, phase: 'offline', errorMessage: undefined },
      );
    });
    return () => {
      offChecking();
      offAvailable();
      offNotAvailable();
      offProgress();
      offDownloaded();
      offError();
      offOffline();
    };
  }, [menuUpdateNotifyCtrl, t]);

  // ─── Drop legacy update prefs (localStorage) — always check on startup below ───
  useEffect(() => {
    try {
      localStorage.removeItem(LEGACY_UPDATE_SETTINGS_KEY);
    } catch (e: unknown) {
      console.debug('[renderer/App] catch:', e);
    }
  }, []);

  // ─── Auto-check for updates on startup (+ debounced recovery when WAN returns) ────
  useEffect(() => {
    let checkInFlight = false;
    let pendingRecovery = false;
    const schedulerBox: {
      current: ReturnType<typeof createOnlineRecoveryScheduler> | null;
    } = { current: null };

    const runCheck = () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      if (checkInFlight) {
        pendingRecovery = true;
        return;
      }
      checkInFlight = true;
      void window.electronAPI.update
        .check()
        .catch((e: unknown) => {
          console.warn('mcL0350 [App] update check failed ' + errLikeToLogString(e));
          setUpdateState((s) => ({ ...s, phase: 'error' }));
        })
        .finally(() => {
          checkInFlight = false;
          if (!pendingRecovery) return;
          pendingRecovery = false;
          if (typeof navigator !== 'undefined' && !navigator.onLine) return;
          schedulerBox.current?.onOnline();
        });
    };

    let startupTimer: ReturnType<typeof setTimeout> | null = null;
    if (typeof navigator === 'undefined' || navigator.onLine) {
      startupTimer = setTimeout(runCheck, 5000);
    }

    const scheduler = createOnlineRecoveryScheduler(runCheck);
    schedulerBox.current = scheduler;
    const onOnline = () => {
      scheduler.onOnline();
    };
    const onOffline = () => {
      scheduler.onOffline();
      setUpdateState((s) =>
        s.phase === 'ready'
          ? { ...s, errorMessage: undefined }
          : { ...s, phase: 'offline', errorMessage: undefined },
      );
    };
    // Main may emit update:offline while navigator.onLine is still true (DNS/flaky WAN).
    const offUpdateOffline = window.electronAPI.update.onOffline(() => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      if (checkInFlight) {
        pendingRecovery = true;
        return;
      }
      scheduler.onOnline();
    });
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      if (startupTimer != null) clearTimeout(startupTimer);
      scheduler.dispose();
      offUpdateOffline();
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const enabledProtocolsRef = useRef(enabledProtocols);
  useEffect(() => {
    enabledProtocolsRef.current = enabledProtocols;
  }, [enabledProtocols]);

  // ─── Track Meshtastic messages arriving while inactive ──────────
  useEffect(() => {
    const currentMessages = latest_meshtasticUiMessagesRef.current;
    const count = currentMessages.length;
    if (isMeshtasticInitialRef.current) {
      prevMeshtasticMsgCountRef.current = count;
      prevMeshtasticMsgKeysRef.current = buildChatMessageKeyCounts(currentMessages);
      if (count > 0) isMeshtasticInitialRef.current = false;
      return;
    }
    const isActiveAndChatOpen =
      protocolRef.current === 'meshtastic' &&
      activePanelIndexRef.current === 1 &&
      !isAppWindowInactive();
    const newMsgs = diffInactiveProtocolMessages(currentMessages, prevMeshtasticMsgKeysRef);
    if (count > prevMeshtasticMsgCountRef.current && !isActiveAndChatOpen) {
      const mutedViews = loadMutedViews('meshtastic');
      const notification = resolveInactiveChatNotification({
        newMessages: newMsgs,
        allMessages: currentMessages,
        protocol: 'meshtastic',
        ownNodeIds: meshtasticOwnNodeIdSetRef.current,
        ownSenderId: meshtasticMyNodeNumRef.current,
        mutedViews,
        notifGloballyMuted: localStorage.getItem('mesh-client:notifMuted') === '1',
      });
      if (notification && enabledProtocolsRef.current.includes('meshtastic')) {
        playMessageNotification(notification.type);
        if (isAppWindowInactive()) {
          notifyInactiveChat({
            protocol: 'meshtastic',
            notification,
            onOpen: onChatNotificationClick,
          });
        }
      }
    }
    prevMeshtasticMsgCountRef.current = count;
  }, [meshtasticUiMessages, onChatNotificationClick]);

  // ─── Track MeshCore messages arriving while inactive ─────────────
  useEffect(() => {
    const currentMessages = latest_meshcoreUiMessagesRef.current;
    const count = currentMessages.length;
    if (isMeshcoreInitialRef.current) {
      prevMeshcoreMsgCountRef.current = count;
      prevMeshcoreMsgKeysRef.current = buildChatMessageKeyCounts(currentMessages);
      if (count > 0) isMeshcoreInitialRef.current = false;
      return;
    }
    const isActiveAndChatOpen =
      selectByProtocol(capabilitiesByProtocol, protocolRef.current)
        .prefersDeviceOwnerLongNameInHeader &&
      activePanelIndexRef.current === 1 &&
      !isAppWindowInactive();
    const newMsgs = diffInactiveProtocolMessages(currentMessages, prevMeshcoreMsgKeysRef);
    if (count > prevMeshcoreMsgCountRef.current && !isActiveAndChatOpen) {
      const notification = resolveInactiveChatNotification({
        newMessages: newMsgs,
        allMessages: currentMessages,
        protocol: 'meshcore',
        ownNodeIds: meshcoreOwnNodeIdSetRef.current,
        ownSenderId: meshcoreSelfIdRef.current,
        mutedViews: loadMutedViews('meshcore'),
        notifGloballyMuted: localStorage.getItem('mesh-client:notifMuted') === '1',
        dmOptions: meshcoreChatUnreadDmOptionsRef.current,
      });
      if (notification && enabledProtocolsRef.current.includes('meshcore')) {
        playMessageNotification(notification.type);
        if (isAppWindowInactive()) {
          notifyInactiveChat({
            protocol: 'meshcore',
            notification,
            onOpen: onChatNotificationClick,
          });
        }
      }
    }
    prevMeshcoreMsgCountRef.current = count;
  }, [meshcoreUiMessages, capabilitiesByProtocol, onChatNotificationClick]);

  // ─── Track Reticulum LXMF Chat messages arriving while inactive ──
  useEffect(() => {
    const currentMessages = latest_reticulumUiMessagesRef.current;
    const count = currentMessages.length;
    if (isReticulumInitialRef.current) {
      prevReticulumMsgCountRef.current = count;
      prevReticulumMsgKeysRef.current = buildChatMessageKeyCounts(currentMessages);
      if (count > 0) isReticulumInitialRef.current = false;
      return;
    }
    const isActiveAndChatOpen =
      protocolRef.current === 'reticulum' &&
      activePanelIndexRef.current === 1 &&
      !isAppWindowInactive();
    const newMsgs = diffInactiveProtocolMessages(currentMessages, prevReticulumMsgKeysRef);
    if (count > prevReticulumMsgCountRef.current && !isActiveAndChatOpen) {
      remapPersistedReticulumDmMutes();
      const ownNodes = reticulumOwnNodeIdSetRef.current;
      const ownSenderId = [...ownNodes][0] ?? 0;
      const notification = resolveInactiveChatNotification({
        newMessages: newMsgs,
        allMessages: currentMessages,
        protocol: 'reticulum',
        ownNodeIds: ownNodes,
        ownSenderId,
        mutedViews: loadMutedViews('reticulum'),
        notifGloballyMuted: localStorage.getItem('mesh-client:notifMuted') === '1',
      });
      if (notification && enabledProtocolsRef.current.includes('reticulum')) {
        playMessageNotification(notification.type);
        if (isAppWindowInactive()) {
          notifyInactiveChat({
            protocol: 'reticulum',
            notification,
            onOpen: onChatNotificationClick,
          });
        }
      }
    }
    prevReticulumMsgCountRef.current = count;
  }, [reticulumUiMessages, onChatNotificationClick]);

  // ─── Track RRC messages arriving while inactive ──────────────────
  useEffect(() => {
    const count = latest_rrcMessageFlatRef.current.length;
    if (isRrcInitialRef.current) {
      prevRrcMsgCountRef.current = count;
      if (count > 0) isRrcInitialRef.current = false;
      return;
    }
    if (count <= prevRrcMsgCountRef.current) {
      prevRrcMsgCountRef.current = count;
      return;
    }
    const delta = count - prevRrcMsgCountRef.current;
    prevRrcMsgCountRef.current = count;
    // Flat map order is room-keyed, not append order, so take the newest by arrival.
    const newMsgs = newestRrcMessagesByArrival(rrcMsgsRef.current, delta);

    const onRrcPanel =
      protocolRef.current === 'reticulum' && activePanelIndexRef.current === RRC_PANEL_INDEX;
    const activeRoom = useRrcSessionStore.getState().activeRoom;
    const forOtherRoom = newMsgs.some((m) => {
      const room = m.room?.trim() || '[hub]';
      return activeRoom == null || !rrcRoomsMatch(activeRoom, room);
    });

    const notification = resolveInactiveRrcNotification({
      newMessages: newMsgs,
      nickname: rrcNickname,
      hubDestHash: rrcHubDestHash,
      mutedViews: loadMutedViews('reticulum'),
      notifGloballyMuted: localStorage.getItem('mesh-client:notifMuted') === '1',
      localIdentityHash: rrcLocalIdentityHash,
      notifyMode: isRrcUnreadAllRoomMessagesEnabled() ? 'all' : 'mentions',
    });
    const windowInactive = isAppWindowInactive();
    // Watching the active room: still ping on whisper / @nick (IRC highlight); stay silent on channel.
    if (
      notification &&
      enabledProtocolsRef.current.includes('reticulum') &&
      shouldPlayRrcNotification({
        onRrcPanel,
        windowInactive,
        forOtherRoom,
        type: notification.type,
      })
    ) {
      playMessageNotification(notification.type);
      if (windowInactive) {
        notifyInactiveRrc({
          message: notification.message,
          room: notification.room,
          hubHash: rrcHubDestHash,
          onOpen: onChatNotificationClick,
        });
      }
    }
  }, [
    rrcMessageFlat.length,
    rrcNickname,
    rrcHubDestHash,
    rrcLocalIdentityHash,
    onChatNotificationClick,
  ]);

  // ─── Auto flood advert (MeshCore) ────────────────────────────────
  const advertSentRef = useRef(false);

  useEffect(() => {
    if (!capabilities.hasRoomServersPanel || !isOperational || autoFloodAdvertIntervalHours <= 0) {
      return;
    }
    if (!meshcoreIdentityId || !connectionDriver.getHandle(meshcoreIdentityId)) return;

    const sendScheduledAdvert = () => {
      // OpenHop: configured session may have a dead TCP bridge after contacts FIN.
      // Flood advert would tcp-write-fail and thrash reconnect.
      const openHop = isMeshcoreTcpOpenHopDeadAccepted();
      if (openHop) {
        console.debug('[App] auto flood advert skipped (OpenHop dead bridge)');
        return;
      }
      const action =
        autoFloodAdvertType === 'zeroHop'
          ? latest_meshcorePanelActionsRef.current.sendZeroHopAdvert
          : latest_meshcorePanelActionsRef.current.sendAdvert;
      void action().catch((e: unknown) => {
        console.warn('mcL0351 [App] auto flood advert failed', e instanceof Error ? e.message : e);
      });
    };

    if (!advertSentRef.current) {
      advertSentRef.current = true;
      sendScheduledAdvert();
    }

    const ms = autoFloodAdvertIntervalHours * 60 * 60 * 1000;
    const id = setInterval(sendScheduledAdvert, ms);

    return () => {
      clearInterval(id);
    };
  }, [
    capabilities.hasRoomServersPanel,
    isOperational,
    autoFloodAdvertIntervalHours,
    autoFloodAdvertType,
    meshcorePanelActions,
    meshcoreIdentityId,
  ]);

  // Manual reconnect from banner
  const reconnectInFlightRef = useRef(false);
  const handleReconnect = useScopeSafeCallback(() => {
    if (protocolSwitchPending) return;
    if (reconnectInFlightRef.current) return;
    reconnectInFlightRef.current = true;

    const serialNeedsReselect = activeConnectionView.state.serialNeedsReselect ?? false;
    const lastStored = loadLastConnection(protocol);
    // Failed BLE opens set connectionType=ble + connectionLoss without always having a
    // remembered peripheral id (MeshCom especially, before provisional latch). Prefer the
    // stored last connection when banner state says BLE but storage has no peripheral.
    let lastType =
      activeConnectionView.state.connectionType ?? lastStored?.type ?? ('ble' as const);
    if (
      lastType === 'ble' &&
      !resolveLastBlePeripheralId(protocol) &&
      lastStored?.type &&
      lastStored.type !== 'ble'
    ) {
      lastType = lastStored.type;
    }

    void latest_protocolDisconnectRef
      .current(protocol)
      .then(() => {
        setTimeout(() => {
          const finish = () => {
            reconnectInFlightRef.current = false;
          };

          if (serialNeedsReselect && lastType === 'serial') {
            void latest_protocolConnectRef
              .current(protocol, 'serial')
              .catch((err: unknown) => {
                logRfReconnectFailure('[App] handleReconnect serial reselect failed', err);
              })
              .finally(finish);
            return;
          }

          void reconnectRfFromLastConnection(protocol, lastType, {
            connectBleAutomatic: (bleDeviceId) =>
              latest_allConnectionActionsRef.current[protocol].connectAutomatic(
                'ble',
                undefined,
                undefined,
                bleDeviceId,
              ),
            connectBleDirect: (bleDeviceId) =>
              latest_protocolConnectRef.current(protocol, 'ble', undefined, bleDeviceId),
            connectSerialAutomatic: (serialPortId) =>
              latest_allConnectionActionsRef.current[protocol].connectAutomatic(
                'serial',
                undefined,
                serialPortId,
              ),
            connectHttp: (httpAddress) =>
              latest_protocolConnectRef.current(protocol, 'http', httpAddress),
            connectTcp: (httpAddress) =>
              latest_protocolConnectRef.current(protocol, 'tcp', httpAddress),
            connectUdp: (httpAddress) =>
              latest_protocolConnectRef.current(protocol, 'udp', httpAddress),
            connectNetconsole: (httpAddress) =>
              latest_protocolConnectRef.current(protocol, 'netconsole', httpAddress),
          })
            .catch((err: unknown) => {
              logRfReconnectFailure('[App] handleReconnect failed', err);
            })
            .finally(finish);
        }, 500);
      })
      .catch((err: unknown) => {
        reconnectInFlightRef.current = false;
        logRfReconnectFailure('[App] handleReconnect disconnect failed', err);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [
    activeConnectionView.state.connectionType,
    activeConnectionView.state.serialNeedsReselect,
    activeConnection,
    protocol,
    protocolSwitchPending,
    protocolConnect,
    protocolDisconnect,
  ]);

  const handleMessageNode = useScopeSafeCallback(
    (nodeNum: number) => {
      const messageProtocol =
        detailModalProtocol === 'meshcore' ||
        detailModalProtocol === 'meshtastic' ||
        detailModalProtocol === 'meshcom'
          ? detailModalProtocol
          : protocol;
      setPendingDmTarget({ protocol: messageProtocol, peer: nodeNum });
      // Chat is not always filtered index 1 (Reticulum has no Connection tab).
      const chatTabIndex = findFilteredTabIndexForPanel(
        selectByProtocol(tabsByProtocol, messageProtocol),
        CHAT_PANEL_INDEX,
      );
      if (chatTabIndex >= 0) setActiveTab(chatTabIndex);
    },
    [detailModalProtocol, protocol, tabsByProtocol],
  );

  const handleOpenFriendDm = useScopeSafeCallback(
    (nodeNum: number) => {
      setPendingDmTarget({ protocol, peer: nodeNum });
      // Resolve Chat in this protocol's filtered tab list — index 1 is Nodes (or another tab)
      // once Connection is capability-gated away, e.g. Reticulum.
      const chatTabIndex = findFilteredTabIndexForPanel(
        selectByProtocol(tabsByProtocol, protocol),
        CHAT_PANEL_INDEX,
      );
      if (chatTabIndex >= 0) setActiveTab(chatTabIndex);
    },
    [protocol, tabsByProtocol],
  );

  const handleDeleteNode = useScopeSafeCallback(
    async (nodeNum: number) => {
      if (detailModalProtocol === 'meshcore') {
        await latest_meshcorePanelActionsRef.current.deleteNode(nodeNum);
      } else if (detailModalProtocol === 'meshcom') {
        await latest_meshcomPanelActionsRef.current.deleteNode(nodeNum);
      } else {
        await latest_meshtasticPanelActionsRef.current.deleteNode(nodeNum);
      }
      setSelectedNodeId(null);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [
      detailModalProtocol,
      meshcomPanelActions,
      meshcorePanelActions,
      meshtasticPanelActions,
      setSelectedNodeId,
    ],
  );

  const handleOpenReticulumDmByHash = useScopeSafeCallback(
    (hash: string) => {
      try {
        const nodeId = openReticulumDmFromHash(hash);
        setPendingDmTarget({ protocol: 'reticulum', peer: nodeId });
        const chatTabIndex = findFilteredTabIndexForPanel(
          tabsByProtocol.reticulum,
          CHAT_PANEL_INDEX,
        );
        if (chatTabIndex >= 0) setActiveTab(chatTabIndex);
      } catch (e) {
        if (e instanceof ReticulumChatMissingLxmfError) {
          addToast(t('chatPanel.reticulumChatNeedsLxmfDelivery'), 'error');
          return;
        }
        console.warn('mcL0352 [App] open Reticulum DM by hash failed ' + errLikeToLogString(e));
        addToast(t('chatPanel.dmAddressInvalid'), 'error');
      }
    },
    [addToast, setActiveTab, t, tabsByProtocol.reticulum],
  );

  const handleOpenMeshcoreDm = useScopeSafeCallback(
    (nodeNum: number) => {
      setPendingDmTarget({ protocol: 'meshcore', peer: nodeNum });
      const chatTabIndex = findFilteredTabIndexForPanel(tabsByProtocol.meshcore, CHAT_PANEL_INDEX);
      if (chatTabIndex >= 0) setActiveTab(chatTabIndex);
    },
    [setActiveTab, tabsByProtocol.meshcore],
  );

  const handleOpenRoom = useScopeSafeCallback(
    (nodeNum: number) => {
      setPendingRoomTarget(nodeNum);
      const filteredIndex = findFilteredTabIndexForPanel(
        tabsByProtocol.meshcore,
        ROOMS_PANEL_INDEX,
      );
      if (filteredIndex >= 0) {
        setActiveTab(filteredIndex);
      }
    },
    [tabsByProtocol.meshcore],
  );

  /**
   * F-key / macro-bar room/channel jump. Mirrors notification navigation (protocol enable check +
   * scheduleProtocolCommit). Missing destination tab → debug + false (do not swallow the key).
   */
  const openRoomMacroTarget = useScopeSafeCallback(
    (plan: RoomMacroPlan): boolean => {
      const targetProtocol = plan.protocol;
      if (!enabledProtocols.includes(targetProtocol)) {
        console.debug(`[App] room macro ignored: ${targetProtocol} disabled in App → Protocols`);
        return false;
      }
      if (plan.kind === 'meshcore-room' || plan.kind === 'meshcore-channel') {
        const identities = useIdentityStore.getState().identities;
        const saved = identities[plan.identityId];
        if (saved?.protocol.type !== 'meshcore') {
          console.debug('[App] room macro ignored: saved MeshCore identity missing');
          return false;
        }
      }
      if (plan.kind === 'meshtastic-channel') {
        const identities = useIdentityStore.getState().identities;
        const saved = identities[plan.identityId];
        if (saved?.protocol.type !== 'meshtastic') {
          console.debug('[App] room macro ignored: saved Meshtastic identity missing');
          return false;
        }
      }
      if (plan.kind === 'meshcom-channel') {
        const identities = useIdentityStore.getState().identities;
        const saved = identities[plan.identityId];
        if (saved?.protocol.type !== 'meshcom') {
          console.debug('[App] room macro ignored: saved MeshCom identity missing');
          return false;
        }
      }
      const destinationPanelIndex =
        plan.kind === 'meshcore-room'
          ? ROOMS_PANEL_INDEX
          : plan.kind === 'rrc-room'
            ? RRC_PANEL_INDEX
            : CHAT_PANEL_INDEX;
      const tabIndex = findFilteredTabIndexForPanel(
        selectByProtocol(tabsByProtocol, targetProtocol),
        destinationPanelIndex,
      );
      // No destination tab for this protocol (capability gated off) — do not claim the key.
      if (tabIndex < 0) {
        console.debug(`[App] room macro ignored: ${targetProtocol} has no destination panel tab`);
        return false;
      }
      if (
        (plan.kind === 'meshcore-room' || plan.kind === 'meshcore-channel') &&
        plan.identityId !== meshcoreIdentityId
      ) {
        setActiveIdentity(plan.identityId);
      }
      if (plan.kind === 'meshtastic-channel' && plan.identityId !== meshtasticIdentityId) {
        setActiveIdentity(plan.identityId);
      }
      if (plan.kind === 'meshcom-channel' && plan.identityId !== meshcomIdentityId) {
        setActiveIdentity(plan.identityId);
      }
      if (protocol === targetProtocol && getPendingProtocolSelection() == null) {
        setActiveTab(tabIndex);
        if (plan.kind === 'meshcore-room') setRoomsTabVisited(true);
        else if (plan.kind === 'rrc-room') setRrcTabVisited(true);
      } else {
        if (protocol !== targetProtocol) {
          lastTabByProtocol.current.set(protocol, activeTab);
          lastPanelByProtocol.current.set(protocol, activePanelIndex);
        }
        scheduleProtocolCommit({
          pending: protocol === targetProtocol ? null : targetProtocol,
          nextProtocol: targetProtocol,
          nextTab: tabIndex,
          destinationPanel: destinationPanelIndex,
          protocolChanged: protocol !== targetProtocol,
          enablePeers: selectByProtocol(capabilitiesByProtocol, targetProtocol)
            .hasReticulumPeersList,
        });
      }
      if (plan.kind === 'meshcore-room') {
        setPendingRoomTarget(plan.roomNodeId);
      } else if (
        plan.kind === 'meshcore-channel' ||
        plan.kind === 'meshtastic-channel' ||
        plan.kind === 'meshcom-channel'
      ) {
        // Explicit navigation must reopen a user-hidden MeshCom GRC so ChatPanel can resolve it
        // (automatic history discovery still respects the hide tombstone).
        if (plan.kind === 'meshcom-channel' && plan.channelIndex > 0) {
          addMeshcomGrcLocalChannel(plan.channelIndex);
        }
        setPendingChannelTarget({ protocol: plan.protocol, channel: plan.channelIndex });
      } else {
        const hub = plan.hubDestHash;
        const room = plan.room;
        const rrc = useRrcSessionStore.getState();
        focusRrcNotificationTarget({ kind: 'rrc', room, hubHash: hub }, rrc);
        const session = rrc.sessionsByHub.get(hub.toLowerCase());
        const joined =
          session != null && [...session.rooms.keys()].some((name) => rrcRoomsMatch(name, room));
        if (!joined) {
          void window.electronAPI.reticulum.rrc
            .join({ hub_dest_hash: hub, room })
            .catch((err: unknown) => {
              console.warn('mcL0353 [App] room macro RRC join failed: ' + errLikeToLogString(err));
            });
        }
      }
      return true;
    },
    [
      activePanelIndex,
      activeTab,
      capabilitiesByProtocol,
      enabledProtocols,
      meshcomIdentityId,
      meshcoreIdentityId,
      meshtasticIdentityId,
      protocol,
      scheduleProtocolCommit,
      tabsByProtocol,
    ],
  );

  useEffect(() => {
    return registerRoomMacroNavigator((plan) => openRoomMacroTarget(plan));
  }, [openRoomMacroTarget]);

  /**
   * Peer-name "Send file"/"Receive file" hand-off: open Remote → Transfer. The transfer section
   * applies the prefill from the same store; the panel clears the intent when it leaves Remote.
   */
  const navigateReticulumTransfer = useScopeSafeCallback(
    (request: ReticulumTransferRequest) => {
      const clearRequest = () => {
        useReticulumTransferIntentStore.getState().clear(request.nonce);
      };
      if (
        !enabledProtocols.includes('reticulum') ||
        !capabilitiesByProtocol.reticulum.hasReticulumRemotePanel
      ) {
        addToast(t('reticulumTransferMenu.panelUnavailable'), 'error');
        clearRequest();
        return;
      }
      const tabIndex = findFilteredTabIndexForPanel(
        selectByProtocol(tabsByProtocol, 'reticulum'),
        REMOTE_PANEL_INDEX,
      );
      if (tabIndex < 0) {
        addToast(t('reticulumTransferMenu.panelUnavailable'), 'error');
        clearRequest();
        return;
      }
      setRemoteTabVisited(true);
      if (protocol === 'reticulum' && getPendingProtocolSelection() == null) {
        setActiveTab(tabIndex);
        return;
      }
      if (protocol !== 'reticulum') {
        lastTabByProtocol.current.set(protocol, activeTab);
        lastPanelByProtocol.current.set(protocol, activePanelIndex);
      }
      scheduleProtocolCommit({
        pending: protocol === 'reticulum' ? null : 'reticulum',
        nextProtocol: 'reticulum',
        nextTab: tabIndex,
        destinationPanel: REMOTE_PANEL_INDEX,
        protocolChanged: protocol !== 'reticulum',
        enablePeers: capabilitiesByProtocol.reticulum.hasReticulumPeersList,
      });
    },
    [
      activePanelIndex,
      activeTab,
      addToast,
      capabilitiesByProtocol,
      enabledProtocols,
      protocol,
      scheduleProtocolCommit,
      t,
      tabsByProtocol,
    ],
  );

  useEffect(
    () => registerReticulumTransferNavigator(navigateReticulumTransfer),
    [navigateReticulumTransfer],
  );

  const handleOpenRepeaterOps = useScopeSafeCallback(
    (nodeNum: number) => {
      setPendingRepeaterFocusNodeId(nodeNum);
      const filteredIndex = findFilteredTabIndexForPanel(
        tabsByProtocol.meshcore,
        MODULES_PANEL_INDEX,
      );
      if (filteredIndex >= 0) {
        setActiveTab(filteredIndex);
      }
    },
    [tabsByProtocol.meshcore],
  );

  const handleOpenRoomServers = useScopeSafeCallback(() => {
    const filteredIndex = findFilteredTabIndexForPanel(
      tabsByProtocol.meshcore,
      ROOM_SERVERS_PANEL_INDEX,
    );
    if (filteredIndex >= 0) {
      setActiveTab(filteredIndex);
    }
  }, [tabsByProtocol.meshcore]);

  const handleRoomTargetConsumed = useScopeSafeCallback(() => {
    setPendingRoomTarget(null);
  }, []);

  const handleRepeaterFocusConsumed = useScopeSafeCallback(() => {
    setPendingRepeaterFocusNodeId(null);
  }, []);

  const handleLocationFilterChange = useScopeSafeCallback((f: LocationFilter) => {
    setLocationFilter(f);
  }, []);

  const handleChatCompactModeChange = useScopeSafeCallback((compact: boolean) => {
    setChatCompactMode(compact);
  }, []);

  const handleAlwaysShowMessageActionsChange = useScopeSafeCallback((alwaysShow: boolean) => {
    setAlwaysShowMessageActions(alwaysShow);
  }, []);

  const mqttLoss = asMqttConnectionLoss(activeRuntime.mqttConnectionLoss);
  const mqttVariant = mqttHeaderVariant(
    activeConnectionView.mqttStatus ?? 'disconnected',
    mqttLoss,
  );
  const deviceLoss = activeConnectionView.state.connectionLoss ?? false;
  const deviceVariant = deviceHeaderVariant(activeConnectionView.state.status, deviceLoss);
  const takServerError = !takStatus.running && !!(takStatus.error || takError);
  const takVariant = takHeaderVariant(
    takStatus.running,
    takServerError,
    takClientLoss,
    takRemoteStatus,
  );
  const attentionByProtocolRaw = useMemo(
    () =>
      buildDeviceAttentionByProtocol({
        enabledProtocols,
        entries: [
          {
            protocol: 'meshtastic',
            deviceStatus: meshtasticConnectionView.state.status,
            deviceConnectionLoss: meshtasticConnectionView.state.connectionLoss ?? false,
            hasMqtt: meshtasticCapabilities.hasMqttConnectionPanel,
            mqttStatus: meshtasticConnectionView.mqttStatus ?? 'disconnected',
            mqttConnectionLoss: asMqttConnectionLoss(
              latest_meshtasticRuntimeRef.current.mqttConnectionLoss,
            ),
            hasTak: meshtasticCapabilities.hasTakPanel,
          },
          {
            protocol: 'meshcore',
            deviceStatus: meshcoreConnectionView.state.status,
            deviceConnectionLoss: meshcoreConnectionView.state.connectionLoss ?? false,
            hasMqtt: meshcoreCapabilities.hasMqttConnectionPanel,
            mqttStatus: meshcoreConnectionView.mqttStatus ?? 'disconnected',
            mqttConnectionLoss: asMqttConnectionLoss(
              latest_meshcoreRuntimeRef.current.mqttConnectionLoss,
            ),
            hasTak: meshcoreCapabilities.hasTakPanel,
          },
          {
            protocol: 'meshcom',
            deviceStatus: meshcomConnectionView.state.status,
            deviceConnectionLoss: meshcomConnectionView.state.connectionLoss ?? false,
            hasMqtt: meshcomCapabilities.hasMqttConnectionPanel,
            mqttStatus: meshcomConnectionView.mqttStatus ?? 'disconnected',
            mqttConnectionLoss: asMqttConnectionLoss(
              latest_meshcomRuntimeRef.current.mqttConnectionLoss,
            ),
            hasTak: meshcomCapabilities.hasTakPanel,
          },
          {
            protocol: 'reticulum',
            deviceStatus: reticulumConnectionView.state.status,
            deviceConnectionLoss: reticulumConnectionView.state.connectionLoss ?? false,
            hasMqtt: reticulumCapabilities.hasMqttConnectionPanel,
            mqttStatus: reticulumConnectionView.mqttStatus ?? 'disconnected',
            mqttConnectionLoss: asMqttConnectionLoss(
              latest_reticulumRuntimeRef.current.mqttConnectionLoss,
            ),
            hasTak: reticulumCapabilities.hasTakPanel,
            reticulumInterfaceAttention:
              latest_reticulumRuntimeRef.current.localInterfaceNeedsAttention === true ||
              latest_reticulumRuntimeRef.current.sidecarIssueNeedsAttention === true,
          },
        ],
        takRunning: takStatus.running,
        takServerError,
        takClientLoss,
        takRemoteStatus,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [
      enabledProtocols,
      meshtasticConnectionView,
      meshcoreConnectionView,
      meshcomConnectionView,
      reticulumConnectionView,
      meshtasticRuntime,
      meshcoreRuntime,
      meshcomRuntime,
      reticulumRuntime,
      meshtasticCapabilities,
      meshcoreCapabilities,
      meshcomCapabilities,
      reticulumCapabilities,
      takStatus.running,
      takServerError,
      takClientLoss,
      takRemoteStatus,
    ],
  );
  // deviceAttentionAckVersion (useSyncExternalStore) re-renders after Device ack bumps.
  const attentionByProtocol = visibleDeviceAttentionByProtocol(attentionByProtocolRaw);
  const deviceAttention = deviceAttentionAckVersion >= 0 && attentionByProtocol[protocol];
  const trayConnectionAttention = anyDeviceAttentionVisible(attentionByProtocol);
  useAppTrayUnreadSync(
    meshtasticChatUnread,
    meshcoreChatUnread,
    meshcoreRoomsUnread,
    reticulumChatUnread,
    rrcUnread,
    meshcomChatUnread,
    trayConnectionAttention,
  );
  const legacyQueue = activeRuntime.queueStatus;
  const activeQueue =
    activeQueueFromStore ??
    (legacyQueue != null ? { free: legacyQueue.free, maxlen: legacyQueue.maxlen } : null);
  const rawQueueUsed = activeQueue ? activeQueue.maxlen - activeQueue.free : 0;
  const queueUsed =
    capabilities.dedupeQueueBadgeForLocalSending && rawQueueUsed === 1 && !hasLocalSendingMessage
      ? 0
      : rawQueueUsed;
  const queueShowBadge = activeQueue != null;
  const queueColorClass = queueBadgeColorClass(
    queueUsed,
    activeQueue?.maxlen ?? 0,
    protocol === 'reticulum' ? 'ratio' : 'absolute',
  );
  const reticulumQueueIfaceName =
    legacyQueue != null &&
    'interfaceName' in legacyQueue &&
    typeof legacyQueue.interfaceName === 'string'
      ? legacyQueue.interfaceName.trim()
      : '';
  const queueTooltipText =
    protocol === 'reticulum'
      ? reticulumQueueIfaceName
        ? t('app.reticulumQueueTooltip', { name: reticulumQueueIfaceName })
        : t('app.reticulumQueueTooltipGeneric')
      : capabilities.modulesTabUsesRepeatersLabel
        ? t('app.meshcoreQueueTooltip')
        : t('app.meshtasticQueueTooltip');
  const reticulumQueueBuffering =
    protocol === 'reticulum' &&
    legacyQueue != null &&
    'buffering' in legacyQueue &&
    legacyQueue.buffering === true;
  const reticulumTxBuffering = reticulumQueueBuffering;
  const connectionTakSummary = useMemo(
    () =>
      capabilities.hasTakPanel
        ? {
            running: takStatus.running,
            port: takStatus.port,
            serverError: takServerError,
            clientLoss: takClientLoss,
            remote: takRemoteStatus,
            onOpen: () => {
              openSlotPanel('TAK');
            },
          }
        : undefined,
    [
      capabilities.hasTakPanel,
      openSlotPanel,
      takClientLoss,
      takRemoteStatus,
      takServerError,
      takStatus.port,
      takStatus.running,
    ],
  );
  const { label: takStatusLabel, ariaLabel: takStatusAriaLabel } = takStatusBarLabels(
    t,
    takStatus.running,
    takClientLoss,
    takRemoteStatus,
  );
  const localApiVariant: ConnectionHeaderVariant = localApiStatus.listening ? 'ok' : 'warn';
  const localApiStatusLabel = localApiStatus.listening
    ? t('localApi.statusListening')
    : t('localApi.statusNotListening');
  const localApiStatusAria = localApiStatus.listening
    ? t('localApi.statusListeningAria', { port: localApiStatus.port })
    : t('localApi.statusNotListeningAria', { port: localApiStatus.port });
  const mqttStatusLabel =
    activeConnectionView.mqttStatus === 'connected'
      ? t('app.mqttConnected')
      : activeConnectionView.mqttStatus === 'connecting'
        ? t('app.mqttConnecting')
        : activeConnectionView.mqttStatus === 'error' || mqttLoss
          ? t('app.mqttError')
          : t('app.mqttDisconnected');
  const deviceStatusLabel = deviceConnectionStatusLabel(t, activeConnectionView.state.status);
  const radioTransport = statusBarTransportLabel(
    t,
    activeConnectionView.state.connectionType,
    protocol,
  );
  const deviceStatusText = `${deviceStatusLabel}${radioTransport ? ` (${radioTransport})` : ''}`;
  const showStatusBarNode =
    headerMyNodeNum > 0 &&
    Boolean(headerSelfNodeLabel) &&
    (protocol === 'reticulum'
      ? isConnectedOrOperational
      : !capabilities.prefersDeviceOwnerLongNameInHeader ||
        activeConnectionView.state.status === 'configured');
  const radioStatusText = showStatusBarNode
    ? t('shell.status.radioNode', {
        node: headerSelfNodeLabel,
        detail:
          activeConnectionView.state.status === 'configured' && radioTransport
            ? radioTransport
            : deviceStatusText,
      })
    : deviceStatusText;
  const radioStatusAria = showStatusBarNode
    ? t('shell.status.radioWithNode', { status: deviceStatusText, node: headerSelfNodeLabel })
    : t('shell.status.radio', { status: deviceStatusText });
  const launcherButtonLabel = t('shell.openLauncher', {
    shortcut: formatShortcut('K', platform),
  });

  const panelIndexForPaneHost = (host: DetailPaneHost) =>
    host === 'map' ? MAP_TAB_PANEL_INDEX : NODES_PANEL_INDEX;
  const onNodePaneHostPanel =
    nodeDetailPane?.protocol === protocol &&
    nodeDetailPane != null &&
    activePanelIndex === panelIndexForPaneHost(nodeDetailPane.host);
  const nodeDetailPaneOpen =
    selectedNodeId !== null &&
    nodeDetailPaneFits &&
    onNodePaneHostPanel &&
    !capabilities.hasReticulumPeersList;
  const nodeDetailPaneOnList = nodeDetailPaneOpen && nodeDetailPane?.host === 'list';
  const nodeDetailPaneOnMap = nodeDetailPaneOpen && nodeDetailPane?.host === 'map';
  // A pane selection stays hidden on other panels and protocols and comes back on the list or map
  // it was picked from; it only falls back to the modal when the window gets too narrow there.
  const nodeDetailModalOpen =
    selectedNodeId !== null &&
    (nodeDetailPane === null || (!nodeDetailPaneFits && onNodePaneHostPanel));
  /** Node clicks on the list or the map: inline pane on a wide window, modal otherwise. */
  const selectNodeFrom = useScopeSafeCallback(
    (host: DetailPaneHost, nodeId: number) => {
      setNodeDetailPane(nodeDetailPaneFits ? { protocol, host } : null);
      setSelectedNodeIdState(nodeId);
    },
    [nodeDetailPaneFits, protocol],
  );
  const handleNodeListNodeClick = useScopeSafeCallback(
    (node: { node_id: number }) => {
      selectNodeFrom('list', node.node_id);
    },
    [selectNodeFrom],
  );
  const handleMapNodeClick = useScopeSafeCallback(
    (nodeId: number) => {
      selectNodeFrom('map', nodeId);
    },
    [selectNodeFrom],
  );

  const onPeerPaneHostPanel =
    peerDetailPaneHost !== null &&
    capabilities.hasReticulumPeersList &&
    activePanelIndex === panelIndexForPaneHost(peerDetailPaneHost);
  const peerDetailPaneOpen = selectedPeerHash !== null && nodeDetailPaneFits && onPeerPaneHostPanel;
  const peerDetailPaneOnList = peerDetailPaneOpen && peerDetailPaneHost === 'list';
  const peerDetailPaneOnMap = peerDetailPaneOpen && peerDetailPaneHost === 'map';
  const peerDetailModalOpen =
    capabilities.hasReticulumPeerDetailModal &&
    selectedPeerHash !== null &&
    (peerDetailPaneHost === null || (!nodeDetailPaneFits && onPeerPaneHostPanel));
  const selectPeerFrom = useScopeSafeCallback(
    (host: DetailPaneHost, hash: string) => {
      setPeerDetailPaneHost(nodeDetailPaneFits ? host : null);
      setSelectedPeerHashState(hash);
    },
    [nodeDetailPaneFits],
  );
  const handlePeerListPeerClick = useScopeSafeCallback(
    (hash: string) => {
      selectPeerFrom('list', hash);
    },
    [selectPeerFrom],
  );
  const handleMapPeerClick = useScopeSafeCallback(
    (hash: string) => {
      selectPeerFrom('map', hash);
    },
    [selectPeerFrom],
  );
  const handleOpenGroupsModal = useScopeSafeCallback(() => {
    setShowGroupsModal(true);
  }, []);
  const handleOpenReticulumRmapSettings = useScopeSafeCallback(() => {
    const networkTabIdx = selectByProtocol(tabsByProtocol, 'reticulum').tabSlotIds.indexOf('Radio');
    if (networkTabIdx >= 0) {
      setActiveTab(networkTabIdx);
    }
  }, [tabsByProtocol]);
  const handleOpenReticulumSetupDestination = useScopeSafeCallback(
    (destination: TabSlotId) => {
      const target = selectByProtocol(tabsByProtocol, 'reticulum').tabSlotIds.indexOf(destination);
      if (target >= 0) setActiveTab(target);
      return target >= 0;
    },
    [tabsByProtocol],
  );
  const handleOpenReticulumAppGpsSettings = useScopeSafeCallback(() => {
    const appTabIdx = selectByProtocol(tabsByProtocol, 'reticulum').tabSlotIds.indexOf('App');
    if (appTabIdx >= 0) {
      setAppTabVisited(true);
      setActiveTab(appTabIdx);
    }
  }, [tabsByProtocol]);
  const handleOpenReticulumAdminBluetooth = useScopeSafeCallback(() => {
    const adminTabIdx = findFilteredTabIndexForPanel(
      selectByProtocol(tabsByProtocol, 'reticulum'),
      ADMIN_PANEL_INDEX,
    );
    if (adminTabIdx >= 0) {
      setActiveTab(adminTabIdx);
      requestReticulumAdminBluetoothFocus();
    }
  }, [tabsByProtocol]);
  const handleLogPanelVisibleChange = useScopeSafeCallback((visible: boolean) => {
    setLogPanelVisible(visible);
    try {
      localStorage.setItem(LOG_PANEL_VISIBLE_KEY, visible ? 'true' : 'false');
    } catch (e) {
      console.debug('[App] persist logPanelVisible ' + errLikeToLogString(e));
    }
  }, []);

  // Stable refs + memoized callbacks so parked keep-alive panels (ChatSurface, MapPanel,
  // ReticulumStackPanel, ReticulumPeerListPanel, NodeListPanel, ReticulumMapPanel) stay memoized
  // across unrelated AppContent renders and protocol switches.
  const handleSendRef = useRef(handleSend);
  const handleResendRef = useRef(handleResend);
  const sendMessageByProtocolRef = useRef({
    meshtastic: sendMeshtasticMessage,
    meshcore: sendMeshcoreMessage,
    reticulum: sendReticulumMessage,
    meshcom: sendMeshcomMessage,
  });
  const meshcomDeviceCommandsRef = useRef(meshcomPanelActions.deviceCommands);
  const meshcomOurPositionRef = useRef(meshcomRuntime.ourPosition);
  const meshcoreUiNodesRef = useRef(meshcoreUiNodes);
  const meshcomSelfNodeNum = asNumericNodeId(
    meshcomRuntime.selfNodeId,
    meshcomRuntime.state.myNodeNum,
  );
  const meshcomSelfNodeNumRef = useRef(meshcomSelfNodeNum);
  useEffect(() => {
    handleSendRef.current = handleSend;
    handleResendRef.current = handleResend;
    sendMessageByProtocolRef.current = {
      meshtastic: sendMeshtasticMessage,
      meshcore: sendMeshcoreMessage,
      reticulum: sendReticulumMessage,
      meshcom: sendMeshcomMessage,
    };
    meshcomDeviceCommandsRef.current = latest_meshcomPanelActionsRef.current.deviceCommands;
    meshcomOurPositionRef.current = latest_meshcomRuntimeRef.current.ourPosition;
    meshcoreUiNodesRef.current = latest_meshcoreUiNodesRef.current;
    meshcomSelfNodeNumRef.current = meshcomSelfNodeNum;
  }, [
    handleSend,
    handleResend,
    sendMeshtasticMessage,
    sendMeshcoreMessage,
    sendReticulumMessage,
    sendMeshcomMessage,
    meshcomPanelActions.deviceCommands,
    meshcomRuntime.ourPosition,
    meshcoreUiNodes,
    meshcomSelfNodeNum,
  ]);
  const sendChatForProtocol = useScopeSafeCallback(
    (
      targetProtocol: MeshProtocol,
      text: string,
      channel: number,
      destination?: number,
      replyRef?: number | string,
    ) => {
      if (protocolRef.current === targetProtocol) {
        return handleSendRef.current(text, channel, destination, replyRef);
      }
      // Async continuations (e.g. Share Location after GPS resolves) may fire after the user
      // switched protocols; route them to the originating protocol's identity instead of the
      // newly focused protocol.
      const replyTo =
        replyRef == null ? undefined : typeof replyRef === 'string' ? replyRef : String(replyRef);
      return sendMessageByProtocolRef.current[targetProtocol](text, channel, destination, replyTo);
    },
    [],
  );
  const handleSendMeshtasticChat = useScopeSafeCallback(
    (text: string, channel: number, destination?: number, replyRef?: number | string) =>
      sendChatForProtocol('meshtastic', text, channel, destination, replyRef),
    [sendChatForProtocol],
  );
  const handleSendMeshcoreChat = useScopeSafeCallback(
    (text: string, channel: number, destination?: number, replyRef?: number | string) =>
      sendChatForProtocol('meshcore', text, channel, destination, replyRef),
    [sendChatForProtocol],
  );
  const handleSendReticulumChat = useScopeSafeCallback(
    (text: string, channel: number, destination?: number, replyRef?: number | string) =>
      sendChatForProtocol('reticulum', text, channel, destination, replyRef),
    [sendChatForProtocol],
  );
  const handleSendMeshcomChat = useScopeSafeCallback(
    (text: string, channel: number, destination?: number, replyRef?: number | string) =>
      sendChatForProtocol('meshcom', text, channel, destination, replyRef),
    [sendChatForProtocol],
  );
  const chatOnSendByProtocol = useMemo(
    () => ({
      meshtastic: handleSendMeshtasticChat,
      meshcore: handleSendMeshcoreChat,
      reticulum: handleSendReticulumChat,
      meshcom: handleSendMeshcomChat,
    }),
    [
      handleSendMeshtasticChat,
      handleSendMeshcoreChat,
      handleSendReticulumChat,
      handleSendMeshcomChat,
    ],
  );
  const latest_chatOnSendByProtocolRef = useRef(chatOnSendByProtocol);
  latest_chatOnSendByProtocolRef.current = chatOnSendByProtocol;
  const resendChatForProtocol = useScopeSafeCallback(
    (targetProtocol: MeshProtocol, msg: ChatMessage) => {
      if (protocolRef.current === targetProtocol) {
        handleResendRef.current(msg);
        return;
      }
      const args = buildResendArgs(msg);
      sendMessageByProtocolRef.current[targetProtocol](
        args.text,
        args.channelIndex,
        args.destination,
        args.replyTo,
        args.retryOfStoreId,
      );
    },
    [],
  );
  const handleResendMeshtasticChat = useScopeSafeCallback(
    (msg: ChatMessage) => {
      resendChatForProtocol('meshtastic', msg);
    },
    [resendChatForProtocol],
  );
  const handleResendMeshcoreChat = useScopeSafeCallback(
    (msg: ChatMessage) => {
      resendChatForProtocol('meshcore', msg);
    },
    [resendChatForProtocol],
  );
  const handleResendReticulumChat = useScopeSafeCallback(
    (msg: ChatMessage) => {
      resendChatForProtocol('reticulum', msg);
    },
    [resendChatForProtocol],
  );
  const handleResendMeshcomChat = useScopeSafeCallback(
    (msg: ChatMessage) => {
      resendChatForProtocol('meshcom', msg);
    },
    [resendChatForProtocol],
  );
  const chatOnResendByProtocol = useMemo(
    () => ({
      meshtastic: handleResendMeshtasticChat,
      meshcore: handleResendMeshcoreChat,
      reticulum: handleResendReticulumChat,
      meshcom: handleResendMeshcomChat,
    }),
    [
      handleResendMeshtasticChat,
      handleResendMeshcoreChat,
      handleResendReticulumChat,
      handleResendMeshcomChat,
    ],
  );
  const latest_chatOnResendByProtocolRef = useRef(chatOnResendByProtocol);
  latest_chatOnResendByProtocolRef.current = chatOnResendByProtocol;
  const getMeshcoreReceptionStats = useScopeSafeCallback(
    (message: ChatMessage) =>
      meshcoreMessageReceptionStats(
        message,
        latest_meshcoreRuntimeRef.current.rawPackets,
        latest_meshcoreRuntimeRef.current.channels,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshcoreRuntime.rawPackets, meshcoreRuntime.channels],
  );
  const getMeshcoreMessageRoute = useScopeSafeCallback(
    (message: ChatMessage) =>
      meshcoreChatMessageRoute(
        message,
        latest_meshcoreRuntimeRef.current.rawPackets,
        latest_meshcoreRuntimeRef.current.channels,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshcoreRuntime.rawPackets, meshcoreRuntime.channels],
  );
  const getMeshcomMessageRoute = useScopeSafeCallback(
    (message: ChatMessage) => meshcomChatMessageRoute(message),
    [],
  );
  const getMeshtasticMessageRoute = useScopeSafeCallback(
    (message: ChatMessage) =>
      meshtasticChatMessageRoute(message, latest_meshtasticRuntimeRef.current.rawPackets),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshtasticRuntime.rawPackets],
  );
  const meshtasticChannelSecurityByIndex = useMemo(() => {
    const map = new Map<
      number,
      {
        psk: Uint8Array;
        uplinkEnabled: boolean;
        positionPrecision: number;
      }
    >();
    for (const cfg of latest_meshtasticRuntimeRef.current.channelConfigs ?? []) {
      map.set(cfg.index, {
        psk: cfg.psk,
        uplinkEnabled: cfg.uplinkEnabled,
        positionPrecision: cfg.positionPrecision,
      });
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [meshtasticRuntime.channelConfigs]);
  const meshcomGrcListenIds = useMemo(
    () =>
      meshcomListenGroupIdsFromSnapshot(
        latest_meshcomPanelActionsRef.current.deviceCommands.settings,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshcomPanelActions.deviceCommands.settings],
  );
  const meshcomOwnNodeIdsForChat = useMemo(
    () => (meshcomSelfNodeNum > 0 ? [meshcomSelfNodeNum] : EMPTY_NUMBER_ARRAY),
    [meshcomSelfNodeNum],
  );
  const handleMeshcomBookGrc = useScopeSafeCallback(async (ids: readonly number[]) => {
    const booked = ids.slice(0, MESHCOM_GRC_MAX_SLOTS);
    const arg = formatMeshcomGrcListenList(booked);
    const line = arg ? `--setgrc ${arg}` : '--setgrc';
    await meshcomDeviceCommandsRef.current.run(line);
    // Publish before settings snapshot refresh so ExtUDP/KISS chat gating
    // does not drop the newly booked GRC during the stale-cache window.
    setMeshcomListenGroupIds(booked);
    await meshcomDeviceCommandsRef.current.refreshSettings();
  }, []);
  const handleRemoveMeshcomGrc = useScopeSafeCallback(
    async (id: number, radioNodeId: number) => {
      // Local hide is independent of which radio is connected.
      removeMeshcomGrcLocalChannel(id);
      hideMeshcomGrcChannel(id);
      const listenGroupIds = meshcomListenGroupIdsFromSnapshot(
        meshcomDeviceCommandsRef.current.settings,
      );
      const wasBooked = listenGroupIds.includes(id);
      if (!wasBooked) return;
      const name = meshcomGrcChannelLabel(id, (gid) => t('meshcom.channelGroup', { id: gid }));
      // Unbook only on the radio that owned the pill when
      // the confirm opened — a reconnect mid-dialog must not
      // rewrite another node's --setgrc list.
      if (
        radioNodeId <= 0 ||
        meshcomSelfNodeNumRef.current <= 0 ||
        radioNodeId !== meshcomSelfNodeNumRef.current
      ) {
        addToast(
          t('meshcom.grc.removeGroupListenRadioChanged', {
            name,
          }),
          'warning',
        );
        return;
      }
      if (!meshcomDeviceCommandsRef.current.available) {
        addToast(
          t('meshcom.grc.removeGroupListenNotUpdated', {
            name,
          }),
          'warning',
        );
        return;
      }
      const next = listenGroupIds.filter((x) => x !== id);
      const arg = formatMeshcomGrcListenList(next.slice(0, MESHCOM_GRC_MAX_SLOTS));
      const line = arg ? `--setgrc ${arg}` : '--setgrc';
      await meshcomDeviceCommandsRef.current.run(line);
      setMeshcomListenGroupIds(next);
      await meshcomDeviceCommandsRef.current.refreshSettings();
    },
    [addToast, t],
  );
  const handleReticulumVoiceMemo = useScopeSafeCallback(
    (destination: number) => {
      if (!reticulumIdentityId) return;
      const phase = useReticulumVoiceMemoStore.getState().phase;
      if (phase === 'sending' || phase === 'starting' || phase === 'stopping') {
        return;
      }
      if (phase === 'recording' || phase === 'ready') {
        sendReticulumVoiceMemo({
          identityId: reticulumIdentityId,
          destination,
          onOversize: () => {
            addToast(t('chatPanel.voiceMemo.tooLargeForWire'), 'warning');
          },
          onNoPropagationNode: () => {
            addToast(
              t('chatPanel.reticulumNoPropagationNode'),
              'error',
              RETICULUM_NO_PROPAGATION_TOAST_DURATION_MS,
              {
                action: {
                  label: t('reticulumPropagation.notice.openSettings'),
                  onClick: openReticulumPropagationSettings,
                },
              },
            );
          },
          onTooLargeForPropagation: () => {
            addToast(t('chatPanel.voiceMemo.tooLargeForPropagation'), 'info');
          },
          onMissingLxmfDelivery: () => {
            addToast(t('chatPanel.reticulumChatNeedsLxmfDelivery'), 'error');
          },
        });
        return;
      }
      void startReticulumVoiceMemo()
        .then((ok) => {
          if (!ok) {
            const err = useReticulumVoiceMemoStore.getState().lastError;
            if (err === 'call_busy') {
              addToast(t('chatPanel.voiceMemo.callBusy'), 'warning');
            } else if (err === 'mic_denied') {
              addToast(t('chatPanel.voiceMemo.micDenied'), 'error');
            } else if (err === 'sidecar_unavailable' || err === 'start_failed' || err) {
              useReticulumVoiceMemoStore.getState().reset();
              addToast(t('chatPanel.voiceMemo.startFailed'), 'error');
            }
          }
        })
        .catch((e: unknown) => {
          console.warn('mcL0354 [App] startReticulumVoiceMemo rejected:', errLikeToLogString(e));
          useReticulumVoiceMemoStore.getState().reset();
          addToast(t('chatPanel.voiceMemo.startFailed'), 'error');
        });
    },
    [reticulumIdentityId, addToast, openReticulumPropagationSettings, t],
  );
  const handleRememberMeshcoreFloodScopePreset = useScopeSafeCallback((hashtag: string) => {
    setMeshcoreFloodScopePresets((prev) => rememberMeshcoreFloodScopePreset(prev, hashtag));
  }, []);
  const handleApplyMeshcoreDefaultFloodScope = useScopeSafeCallback(async (name: string) => {
    const apply = latest_meshcorePanelActionsRef.current.applyMeshcoreDefaultFloodScope;
    if (typeof apply !== 'function') {
      throw new Error('Flood advert scope is unavailable');
    }
    await apply(name);
    const normalized = normalizeMeshcoreDefaultFloodScopeName(name);
    if (normalized) {
      setMeshcoreFloodScopePresets((prev) => rememberMeshcoreFloodScopePreset(prev, normalized));
    }
  }, []);
  const handleFetchMeshtasticStoreForwardHistory = useScopeSafeCallback(
    () =>
      latest_meshtasticPanelActionsRef.current.requestStoreForwardHistory({
        manual: true,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshtasticPanelActions],
  );
  const handleSendMeshtasticLocationWaypoint = useScopeSafeCallback(
    async (lat: number, lon: number, channel: number) => {
      const id = crypto.getRandomValues(new Uint32Array(1))[0] >>> 0 || 1;
      await latest_meshtasticPanelActionsRef.current.sendWaypoint(
        {
          id,
          latitude: lat,
          longitude: lon,
          name: t('chatPanel.shareLocationLabel'),
          description: '',
          expire: 0,
          lockedTo: 0,
        },
        0xffffffff,
        channel,
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshtasticPanelActions, t],
  );
  const onToggleFavoriteByProtocol = useMemo(
    () =>
      protocolRecord(
        latest_meshtasticPanelActionsRef.current.setNodeFavorited,
        latest_meshcorePanelActionsRef.current.setNodeFavorited,
        latest_reticulumPanelActionsRef.current.setNodeFavorited,
        latest_meshcomPanelActionsRef.current.setNodeFavorited,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [
      meshtasticPanelActions.setNodeFavorited,
      meshcorePanelActions.setNodeFavorited,
      reticulumPanelActions.setNodeFavorited,
      meshcomPanelActions.setNodeFavorited,
    ],
  );
  const locateMeByProtocol = useMemo(
    () =>
      protocolRecord(
        () =>
          latest_meshtasticPanelActionsRef.current
            .refreshOurPosition()
            .then((p) => (p ? { lat: p.lat, lon: p.lon } : null)),
        () =>
          latest_meshcorePanelActionsRef.current
            .refreshOurPosition()
            .then((p) => (p ? { lat: p.lat, lon: p.lon } : null)),
        undefined,
        () =>
          latest_meshcomPanelActionsRef.current
            .refreshOurPosition()
            .then((p) => (p ? { lat: p.lat, lon: p.lon } : null)),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
    [meshtasticPanelActions, meshcorePanelActions, meshcomPanelActions],
  );
  const latest_locateMeByProtocolRef = useRef(locateMeByProtocol);
  latest_locateMeByProtocolRef.current = locateMeByProtocol;
  const handleMapForecastSenderClickFor = useScopeSafeCallback(
    (mapProtocol: MeshProtocol, senderProtocol: MeshProtocol, senderId: number) => {
      if (senderProtocol === mapProtocol || meshcoreUiNodesRef.current.has(senderId)) {
        selectNodeFrom('map', senderId);
      }
    },
    [selectNodeFrom],
  );
  const handleMeshtasticMapForecastSenderClick = useScopeSafeCallback(
    (senderProtocol: MeshProtocol, senderId: number) => {
      handleMapForecastSenderClickFor('meshtastic', senderProtocol, senderId);
    },
    [handleMapForecastSenderClickFor],
  );
  const handleMeshcoreMapForecastSenderClick = useScopeSafeCallback(
    (senderProtocol: MeshProtocol, senderId: number) => {
      handleMapForecastSenderClickFor('meshcore', senderProtocol, senderId);
    },
    [handleMapForecastSenderClickFor],
  );
  const handleMeshcomMapForecastSenderClick = useScopeSafeCallback(
    (senderProtocol: MeshProtocol, senderId: number) => {
      handleMapForecastSenderClickFor('meshcom', senderProtocol, senderId);
    },
    [handleMapForecastSenderClickFor],
  );
  const mapForecastSenderClickByProtocol = useMemo(
    () => ({
      meshtastic: handleMeshtasticMapForecastSenderClick,
      meshcore: handleMeshcoreMapForecastSenderClick,
      reticulum: undefined,
      meshcom: handleMeshcomMapForecastSenderClick,
    }),
    [
      handleMeshtasticMapForecastSenderClick,
      handleMeshcoreMapForecastSenderClick,
      handleMeshcomMapForecastSenderClick,
    ],
  );
  const latest_mapForecastSenderClickByProtocolRef = useRef(mapForecastSenderClickByProtocol);
  latest_mapForecastSenderClickByProtocolRef.current = mapForecastSenderClickByProtocol;
  const handleMapLiveWindowNodeClickFor = useScopeSafeCallback(
    (mapProtocol: MeshProtocol, nodeId: number) => {
      // The modal shows on any panel; the map pane would stay
      // hidden until the Map tab was opened again.
      if (mapProtocol === protocolRef.current) {
        setSelectedNodeId(nodeId);
        return;
      }
      // Details and their actions (Message opens this protocol's
      // Chat) follow the active protocol, so switch to the window's
      // protocol first. Selecting in the same transition commits
      // both together.
      handleProtocolChange(mapProtocol);
      startProtocolTransition(() => {
        setSelectedNodeId(nodeId);
      });
    },
    [handleProtocolChange, setSelectedNodeId, startProtocolTransition],
  );
  const handleMeshtasticMapLiveWindowNodeClick = useScopeSafeCallback(
    (nodeId: number) => {
      handleMapLiveWindowNodeClickFor('meshtastic', nodeId);
    },
    [handleMapLiveWindowNodeClickFor],
  );
  const handleMeshcoreMapLiveWindowNodeClick = useScopeSafeCallback(
    (nodeId: number) => {
      handleMapLiveWindowNodeClickFor('meshcore', nodeId);
    },
    [handleMapLiveWindowNodeClickFor],
  );
  const handleMeshcomMapLiveWindowNodeClick = useScopeSafeCallback(
    (nodeId: number) => {
      handleMapLiveWindowNodeClickFor('meshcom', nodeId);
    },
    [handleMapLiveWindowNodeClickFor],
  );
  const mapLiveWindowNodeClickByProtocol = useMemo(
    () => ({
      meshtastic: handleMeshtasticMapLiveWindowNodeClick,
      meshcore: handleMeshcoreMapLiveWindowNodeClick,
      reticulum: undefined,
      meshcom: handleMeshcomMapLiveWindowNodeClick,
    }),
    [
      handleMeshtasticMapLiveWindowNodeClick,
      handleMeshcoreMapLiveWindowNodeClick,
      handleMeshcomMapLiveWindowNodeClick,
    ],
  );
  const latest_mapLiveWindowNodeClickByProtocolRef = useRef(mapLiveWindowNodeClickByProtocol);
  latest_mapLiveWindowNodeClickByProtocolRef.current = mapLiveWindowNodeClickByProtocol;
  useSatellitePanelCommandBridge({
    selectMapNode: handleMapLiveWindowNodeClickFor,
    selectPeer: (hash) => {
      if (protocolRef.current === 'reticulum') {
        handleMapPeerClick(hash);
        return;
      }
      handleProtocolChange('reticulum');
      startProtocolTransition(() => {
        setPeerDetailPaneHost(nodeDetailPaneFits ? 'map' : null);
        setSelectedPeerHashState(hash);
      });
    },
    loginRoom: meshcorePanelActions.loginRoom,
    cancelRoomLogin: meshcorePanelActions.cancelRoomLogin,
    leaveRoom: meshcorePanelActions.leaveRoom,
    postRoom: meshcorePanelActions.sendRoomPost,
    sendReaction: (targetProtocol, glyph, replyId, channel) =>
      selectByProtocol(latest_sendReactionByProtocolRef.current, targetProtocol)(
        glyph,
        replyId,
        channel,
      ),
    resendChat: (targetProtocol, hint) => {
      const list = selectByProtocol(latest_uiMessagesByProtocolRef.current, targetProtocol);
      const live = list.find(
        (row) =>
          (hint.storeId != null && row.storeId === hint.storeId) ||
          (hint.id != null && row.id === hint.id),
      );
      if (!live) return;
      const channelBlocked =
        targetProtocol === 'meshtastic'
          ? meshtasticChannelSendBlockedUntilDump
          : targetProtocol === 'meshcore'
            ? meshcoreChannelSendBlockedUntilDump
            : targetProtocol === 'meshcom'
              ? meshcomChannelSendBlockedUntilDump
              : false;
      if (channelBlocked && live.channel !== -1) return;
      latest_chatOnResendByProtocolRef.current[targetProtocol](live);
    },
    channelSendBlockedUntilDump: (targetProtocol) =>
      targetProtocol === 'meshtastic'
        ? meshtasticChannelSendBlockedUntilDump
        : targetProtocol === 'meshcore'
          ? meshcoreChannelSendBlockedUntilDump
          : targetProtocol === 'meshcom'
            ? meshcomChannelSendBlockedUntilDump
            : false,
    openDm: handleOpenReticulumDmByHash,
    openMeshcoreDm: handleOpenMeshcoreDm,
    selectRoom: setRoomsSelectedRoomId,
    openGlobalSearch: openGlobalMessageSearch,
    openRepeaterOps: handleOpenRepeaterOps,
    openRoomServers: handleOpenRoomServers,
    openRmapSettings: () => {
      handleProtocolChange('reticulum');
      // Network → Rmap settings live under App for Reticulum; open App panel when asked.
      const appTab = findFilteredTabIndexForPanel(
        selectByProtocol(tabsByProtocol, 'reticulum'),
        APP_PANEL_INDEX,
      );
      if (appTab >= 0) setActiveTab(appTab);
    },
    clearRrcHistory: (hubDestHash, room) => {
      void import('./lib/rrcRoomHistory').then(({ clearRrcRoomHistory }) => {
        void clearRrcRoomHistory(hubDestHash, room);
      });
    },
  });
  const handleMeshcomSendPositionOnAir = useScopeSafeCallback(async () => {
    const startSelfNodeNum = meshcomSelfNodeNumRef.current;
    const pos = asOurPosition(meshcomOurPositionRef.current);
    if (pos && Number.isFinite(pos.lat) && Number.isFinite(pos.lon)) {
      await latest_meshcomPanelActionsRef.current.sendPositionToDevice(
        pos.lat,
        pos.lon,
        pos.altitudeMeters,
      );
    }
    // Never transmit --sendpos on a different MeshCom radio if the active radio changed mid-write.
    if (meshcomSelfNodeNumRef.current !== startSelfNodeNum) {
      return;
    }
    await meshcomDeviceCommandsRef.current.run('--sendpos');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest-ref reads current App snapshots; original deps still drive recompute timing.
  }, [meshcomPanelActions]);

  const renderPeerDetail = (variant: 'modal' | 'pane') =>
    selectedPeerHash === null ? null : (
      <ReticulumPeerDetailErrorBoundary
        peerHash={selectedPeerHash}
        onClose={() => {
          setSelectedPeerHash(null);
        }}
        suspenseFallback={<DialogLazyFallback />}
      >
        <ReticulumPeerDetailModal
          // One instance per peer: the pane stays mounted while the list selection changes, and a
          // half-typed rename (or path / probe state) must not carry over to the next peer.
          key={selectedPeerHash}
          variant={variant}
          peerHash={selectedPeerHash}
          onClose={() => {
            setSelectedPeerHash(null);
          }}
          onSendMessage={handleMessageNode}
        />
      </ReticulumPeerDetailErrorBoundary>
    );

  const renderNodeDetail = (variant: 'modal' | 'pane') => (
    <Suspense fallback={<DialogLazyFallback />}>
      <NodeDetailModal
        // One instance per node, like the peer pane: an admin key draft or an open delete confirm
        // must not carry over to the next node selected in the list.
        key={latest_selectedNodeRef.current?.node_id ?? 'none'}
        variant={variant}
        nodes={latest_detailModalNodesRef.current}
        node={latest_selectedNodeRef.current}
        onClose={() => {
          setSelectedNodeId(null);
        }}
        onRequestPosition={
          detailModalCapabilities.hasTraceRoute
            ? detailModalProtocol === 'meshcore'
              ? latest_meshcorePanelActionsRef.current.requestPosition
              : latest_meshtasticPanelActionsRef.current.requestPosition
            : undefined
        }
        onTraceRoute={
          detailModalCapabilities.hasTraceRoute
            ? detailModalProtocol === 'meshcore'
              ? latest_meshcorePanelActionsRef.current.traceRoute
              : async (nodeNum: number) => {
                  await latest_meshtasticPanelActionsRef.current.traceRoute(nodeNum);
                  return undefined;
                }
            : undefined
        }
        traceRouteHops={traceRouteHops}
        onTraceRouteOutcome={
          detailModalProtocol === 'meshcore'
            ? latest_meshcorePanelActionsRef.current.traceRouteOutcome
            : undefined
        }
        onShowTraceRouteOnMap={handleShowTraceRouteOnMap}
        onDeleteNode={
          detailModalProtocol === 'meshcore' ||
          detailModalProtocol === 'meshtastic' ||
          detailModalProtocol === 'meshcom'
            ? handleDeleteNode
            : undefined
        }
        onForgetContactAdvert={
          detailModalCapabilities.hasCompanionContactManagementConfig
            ? latest_meshcorePanelActionsRef.current.forgetContactAdvert
            : undefined
        }
        onMessageNode={
          latest_selectedNodeRef.current?.node_id !== detailMyNodeNum &&
          !(
            detailModalProtocol === 'meshcore' &&
            (isMeshcoreDmExcludedHwModel(latest_selectedNodeRef.current?.hw_model) ||
              isMeshcoreLocalTerminalNode(latest_selectedNodeRef.current))
          )
            ? handleMessageNode
            : undefined
        }
        isFriend={Boolean(
          latest_selectedNodeRef.current &&
          (() => {
            const identityId = selectByProtocol(friendsIdentityByProtocol, detailModalProtocol);
            return (
              identityId != null &&
              (friendsByIdentity[identityId] ?? []).includes(latest_selectedNodeRef.current.node_id)
            );
          })(),
        )}
        onToggleFriend={
          latest_selectedNodeRef.current?.node_id !== detailMyNodeNum &&
          !(
            detailModalProtocol === 'meshcore' &&
            (isMeshcoreDmExcludedHwModel(latest_selectedNodeRef.current?.hw_model) ||
              isMeshcoreLocalTerminalNode(latest_selectedNodeRef.current))
          )
            ? (nodeNum, next) => {
                const identityId = selectByProtocol(friendsIdentityByProtocol, detailModalProtocol);
                if (!identityId) return;
                if (next) useFriendsStore.getState().addFriend(identityId, nodeNum);
                else useFriendsStore.getState().removeFriend(identityId, nodeNum);
              }
            : undefined
        }
        onOpenRoom={
          detailModalProtocol === 'meshcore' &&
          latest_selectedNodeRef.current?.hw_model === 'Room' &&
          latest_selectedNodeRef.current.node_id !== detailMyNodeNum
            ? handleOpenRoom
            : undefined
        }
        onToggleFavorite={latest_detailModalPanelActionsRef.current.setNodeFavorited}
        remoteAdminKey={
          detailModalProtocol === 'meshtastic' && latest_selectedNodeRef.current != null
            ? latest_meshtasticRuntimeRef.current.getRemoteAdminKeyForNode(
                latest_selectedNodeRef.current.node_id,
              )
            : undefined
        }
        onSaveRemoteAdminKey={
          detailModalProtocol === 'meshtastic' && hasLocalMeshtasticRadio
            ? latest_meshtasticRuntimeRef.current.setRemoteAdminKeyForNode
            : undefined
        }
        hasRemoteAdminKey={
          detailModalProtocol === 'meshtastic' && latest_selectedNodeRef.current != null
            ? Boolean(
                latest_meshtasticRuntimeRef.current.getRemoteAdminKeyForNode(
                  latest_selectedNodeRef.current.node_id,
                ),
              )
            : false
        }
        onConfigureRemotely={
          detailModalProtocol === 'meshtastic' && hasLocalMeshtasticRadio
            ? (nodeNum) => {
                latest_meshtasticPanelActionsRef.current.setConfigureTargetNodeNum(nodeNum);
                setSelectedNodeId(null);
                const radioTabIndex = findFilteredTabIndexForPanel(
                  tabsByProtocol.meshtastic,
                  RADIO_TAB_PANEL_INDEX,
                );
                if (radioTabIndex >= 0) {
                  setActiveTab(radioTabIndex);
                }
              }
            : undefined
        }
        isConnected={detailIsOperational}
        mqttConnected={detailConnectionView.mqttStatus === 'connected'}
        radioConnected={detailIsConnectedOrOperational}
        homeNode={latest_detailHomeNodeRef.current}
        neighborInfo={latest_activeNeighborInfoRef.current}
        useFahrenheit={useFahrenheit}
        protocol={detailModalProtocol}
        meshcoreTraceResult={
          detailModalProtocol === 'meshcore' && latest_selectedNodeRef.current
            ? latest_meshcoreRuntimeRef.current.meshcoreTraceResults.get(
                latest_selectedNodeRef.current.node_id,
              )
            : undefined
        }
        meshcorePingError={
          detailModalProtocol === 'meshcore' && latest_selectedNodeRef.current
            ? latest_meshcoreRuntimeRef.current.meshcorePingErrors.get(
                latest_selectedNodeRef.current.node_id,
              )
            : undefined
        }
        meshcoreRepeaterStatus={
          detailModalProtocol === 'meshcore' && latest_selectedNodeRef.current
            ? latest_meshcoreRuntimeRef.current.meshcoreNodeStatus.get(
                latest_selectedNodeRef.current.node_id,
              )
            : undefined
        }
        meshcoreStatusError={
          detailModalProtocol === 'meshcore' && latest_selectedNodeRef.current
            ? latest_meshcoreRuntimeRef.current.meshcoreStatusErrors.get(
                latest_selectedNodeRef.current.node_id,
              )
            : undefined
        }
        onRequestRepeaterStatus={
          detailModalProtocol === 'meshcom' && detailModalCapabilities.hasOnDemandNodeStatus
            ? latest_meshcomRuntimeRef.current.requestMeshcomMheard
            : detailModalProtocol === 'meshcore' && detailModalCapabilities.hasOnDemandNodeStatus
              ? latest_meshcorePanelActionsRef.current.requestRepeaterStatus
              : undefined
        }
        meshcoreNodeTelemetry={
          detailModalProtocol === 'meshcore' && latest_selectedNodeRef.current
            ? latest_meshcoreRuntimeRef.current.meshcoreNodeTelemetry.get(
                latest_selectedNodeRef.current.node_id,
              )
            : undefined
        }
        meshcoreTelemetryError={
          detailModalProtocol === 'meshcore' && latest_selectedNodeRef.current
            ? latest_meshcoreRuntimeRef.current.meshcoreTelemetryErrors.get(
                latest_selectedNodeRef.current.node_id,
              )
            : undefined
        }
        onRequestTelemetry={
          detailModalProtocol === 'meshcore'
            ? latest_meshcorePanelActionsRef.current.requestTelemetry
            : undefined
        }
        meshcoreNeighbors={
          detailModalProtocol === 'meshcore' && latest_selectedNodeRef.current
            ? latest_meshcoreRuntimeRef.current.meshcoreNeighbors.get(
                latest_selectedNodeRef.current.node_id,
              )
            : undefined
        }
        onRequestNeighbors={
          detailModalProtocol === 'meshcore'
            ? latest_meshcorePanelActionsRef.current.requestNeighbors
            : undefined
        }
        meshcoreNeighborError={
          detailModalProtocol === 'meshcore' && latest_selectedNodeRef.current
            ? latest_meshcoreRuntimeRef.current.meshcoreNeighborErrors.get(
                latest_selectedNodeRef.current.node_id,
              )
            : undefined
        }
        meshcoreOwnerInfo={
          detailModalProtocol === 'meshcore' && latest_selectedNodeRef.current != null
            ? latest_meshcoreRuntimeRef.current.meshcoreOwnerInfo.get(
                latest_selectedNodeRef.current.node_id,
              )
            : undefined
        }
        onRequestMeshcoreOwnerInfo={
          detailModalProtocol === 'meshcore'
            ? latest_meshcoreRuntimeRef.current.requestNodeOwnerInfo
            : undefined
        }
        meshcoreAnonBasic={
          detailModalProtocol === 'meshcore' && latest_selectedNodeRef.current != null
            ? latest_meshcoreRuntimeRef.current.meshcoreAnonBasic.get(
                latest_selectedNodeRef.current.node_id,
              )
            : undefined
        }
        onRequestMeshcoreAnonBasic={
          detailModalProtocol === 'meshcore'
            ? latest_meshcoreRuntimeRef.current.requestNodeAnonBasic
            : undefined
        }
        paxCounterData={
          detailModalCapabilities.hasPaxCounter
            ? latest_meshtasticRuntimeRef.current.paxCounterData
            : undefined
        }
        nodeStatuses={
          detailModalCapabilities.hasNodeStatusMessage
            ? latest_meshtasticRuntimeRef.current.nodeStatuses
            : undefined
        }
        detectionSensorEvents={
          detailModalCapabilities.hasDetectionSensor
            ? latest_meshtasticRuntimeRef.current.detectionSensorEvents
            : undefined
        }
        rangeTestPackets={
          detailModalCapabilities.hasRangeTest
            ? latest_meshtasticRuntimeRef.current.rangeTestPackets
            : undefined
        }
        mapReports={
          detailModalCapabilities.hasMapReport
            ? latest_meshtasticRuntimeRef.current.mapReports
            : undefined
        }
        onExportContact={
          detailModalProtocol === 'meshcore'
            ? latest_meshcoreRuntimeRef.current.exportContact
            : undefined
        }
        onShareContact={
          detailModalProtocol === 'meshcore'
            ? latest_meshcoreRuntimeRef.current.shareContact
            : undefined
        }
        meshcoreLocalStats={
          detailModalProtocol === 'meshcore' &&
          latest_selectedNodeRef.current?.node_id ===
            latest_meshcoreRuntimeRef.current.state.myNodeNum
            ? latest_meshcoreRuntimeRef.current.meshcoreLocalStats
            : null
        }
        identityId={selectByProtocol(identityIdByProtocol, detailModalProtocol) ?? null}
        meshcoreManufacturerModel={
          detailModalProtocol === 'meshcore'
            ? latest_meshcoreRuntimeRef.current.state.manufacturerModel
            : undefined
        }
        positionHistory={latest_selectedNodeHistoryRef.current}
        onShowOnMap={handleShowOnMap}
        meshcoreRemoteCli={
          detailModalCapabilities.hasCompanionCli &&
          latest_meshcorePanelActionsRef.current.companionCli.available &&
          latest_selectedNodeRef.current
            ? {
                remote: latest_meshcorePanelActionsRef.current.companionRemote,
                history:
                  latest_meshcoreRuntimeRef.current.meshcoreCliHistories.get(
                    latest_selectedNodeRef.current.node_id,
                  ) ?? [],
                onClearHistory: latest_meshcorePanelActionsRef.current.clearCliHistory,
              }
            : undefined
        }
        meshcoreTelemetryPush={
          detailModalCapabilities.hasCompanionCli &&
          latest_meshcorePanelActionsRef.current.companionCli.available
            ? latest_meshcorePanelActionsRef.current.telemetryPush
            : undefined
        }
      />
    </Suspense>
  );

  const activeOnReticulumPeers =
    activePanelIndex === NODES_PANEL_INDEX && capabilities.hasReticulumPeersList;
  const activeOnLoraNodes =
    activePanelIndex === NODES_PANEL_INDEX && !capabilities.hasReticulumPeersList;
  const showReticulumPeersPanel =
    reticulumEnabled &&
    reticulumCapabilities.hasReticulumPeersList &&
    (activeOnReticulumPeers || peersTabVisited);
  const nodeListProtocol = protocol === 'reticulum' ? lastLoraProtocol : protocol;
  const nodeListCapabilities = selectByProtocol(capabilitiesByProtocol, nodeListProtocol);
  const nodeListRuntime = runtimes[nodeListProtocol];
  const nodeListConnectionView = selectByProtocol(connectionViewByProtocol, nodeListProtocol);
  const nodeListSelfNodeNum = asNumericNodeId(
    nodeListRuntime.selfNodeId,
    nodeListRuntime.state.myNodeNum,
  );
  const nodeListRadioConnected =
    nodeListConnectionView.state.status === 'configured' ||
    nodeListConnectionView.state.status === 'stale' ||
    nodeListConnectionView.state.status === 'connected';
  const showLoraNodesPanel =
    activeOnLoraNodes || (nodeListTabVisited && enabledProtocols.includes(nodeListProtocol));
  const activeOnReticulumMap =
    activePanelIndex === MAP_TAB_PANEL_INDEX && capabilities.hasReticulumDiscoveryMap;
  const showReticulumMapPanel =
    reticulumEnabled &&
    reticulumCapabilities.hasReticulumDiscoveryMap &&
    (activeOnReticulumMap ||
      openSatelliteSlots.has('reticulumMap') ||
      (visitedMapProtocols.has('reticulum') && !releaseHeavyPanelsWhenParked));

  return (
    <>
      <GlobalInstantTooltip />
      <MeshClientDeepLinkHost />
      {/* Global live regions written by lib/a11yAnnouncer (assertive: critical; polite: chat) */}
      <div aria-live="assertive" aria-atomic="true" className="sr-only" id="app-announcer" />
      <div aria-live="polite" aria-atomic="true" className="sr-only" id="app-announcer-polite" />
      {firstRunPickerOpen ? (
        <FirstRunProtocolPicker
          onContinue={handleFirstRunContinue}
          onSkip={useFirstRunWizardStore.getState().skip}
        />
      ) : null}
      {/* Passive notifications for inactive protocol activity */}
      <InactiveProtocolNotifier
        activeProtocol={protocol}
        ownNodeIdsByProtocol={ownNodeIdsByProtocol}
        messagesByProtocol={uiMessagesByProtocol}
        enabledProtocols={enabledProtocols}
      />
      {capabilities.hasRemoteAdmin && (
        <RemoteAdminErrorNotifier
          status={meshtasticRuntime.remoteAdminStatus}
          errorKey={meshtasticRuntime.remoteAdminError}
        />
      )}
      <FirmwareUpdateNotifier
        deviceStateByProtocol={deviceStateByProtocol}
        capabilitiesByProtocol={capabilitiesByProtocol}
        activeProtocol={protocol}
        onResult={handleFirmwareResult}
      />
      {/* On wide windows the log panel docks: the shell gives up its width (max-w-md, 28rem), so the
          panel never covers a control and keyboard focus never lands under it. */}
      <div
        data-app-shell=""
        className={`bg-app-bg flex h-screen w-screen min-w-0 flex-col overflow-hidden ${
          logPanelVisible ? 'lg:pr-[28rem]' : ''
        }`}
      >
        <div className="flex min-h-0 min-w-0 flex-1">
          {!shellCompact && (
            <AppRail
              header={
                enabledProtocols.length > 1 ? (
                  <ProtocolSwitcher
                    protocol={protocol}
                    followPendingSelection
                    protocols={enabledProtocols}
                    unreadByProtocol={protocolSwitcherUnreadByProtocol}
                    attentionByProtocol={attentionByProtocol}
                    firmwareUpdateByProtocol={firmwareUpdateByProtocol}
                    onProtocolChange={handleProtocolChange}
                  />
                ) : undefined
              }
              sections={navSections}
              activeSectionId={activeNavSection?.id}
              badgeCounts={navBadgeCounts}
              deviceAttention={deviceAttention}
              deviceFirmwareUpdate={deviceFirmwareUpdate}
              onSectionSelect={handleNavSectionSelect}
              pins={railPins}
              activeTabIndex={activeTab}
              onPinSelect={handleTabSelect}
            />
          )}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <SectionHeader
              section={activeNavSection}
              sectionLabel={
                activeNavSection
                  ? t(asAppTranslationKey(NAV_SECTION_LABEL_KEYS[activeNavSection.id]))
                  : ''
              }
              activeTabIndex={activeTab}
              badgeCounts={navBadgeCounts}
              onTabSelect={handleTabSelect}
              actions={
                <>
                  {capabilities.hasRoomServersPanel ? (
                    <MeshcoreFloodAdvertHeaderButton
                      disabled={!isOperational}
                      onSend={meshcorePanelActions.sendAdvert}
                      onSendZeroHop={meshcorePanelActions.sendZeroHopAdvert}
                      floodScopeSupported={meshcoreDefaultFloodScopeSupported}
                      floodScopeName={meshcoreRuntime.state.meshcoreDefaultFloodScope?.name}
                      floodScopeKnown={meshcoreDefaultFloodScopeKnown}
                      floodScopePresets={meshcoreFloodScopePresets}
                      onChangeFloodScope={
                        meshcoreDefaultFloodScopeSupported &&
                        typeof meshcorePanelActions.applyMeshcoreDefaultFloodScope === 'function'
                          ? handleApplyMeshcoreDefaultFloodScope
                          : undefined
                      }
                    />
                  ) : null}
                  {capabilities.hasCompanionContactManagementConfig ? (
                    <RadioChatSyncButton
                      onSync={meshcorePanelActions.syncRadioChats}
                      disabled={!isOperational}
                      feedback="toast"
                    />
                  ) : null}
                  <button
                    type="button"
                    onClick={toggleLauncher}
                    aria-haspopup="dialog"
                    aria-expanded={launcherOpen}
                    aria-label={launcherButtonLabel}
                    title={launcherButtonLabel}
                    className="text-muted hover:bg-sidebar-active-bg hover:text-ink-200 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg transition-colors"
                  >
                    <Search aria-hidden className={ICON_MD} size={16} />
                  </button>
                  <MeshProfileSwitcher />
                  <div className="shrink-0">
                    <LanguageSelector />
                  </div>
                  <TroubleshootHeaderButton />
                  <QuitButton />
                </>
              }
            />
            <main className="bg-app-bg flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              {/* Connection Status Banner */}
              <ConnectionBanner
                status={activeConnectionView.state.status}
                connectionLoss={deviceLoss}
                serialNeedsReselect={activeConnectionView.state.serialNeedsReselect}
                connectionType={activeConnectionView.state.connectionType}
                reconnectAttempt={activeConnectionView.state.reconnectAttempt}
                plannedReboot={activeConnectionView.state.plannedReboot}
                onReconnect={handleReconnect}
              />
              {operationalAlertSettings.mecpStandingAlertEnabled ? (
                <UnseenEmergencyBanner onView={openIncidentPanel} />
              ) : null}
              <ServiceAnnouncementStrip
                announcements={serviceAnnouncements.visible}
                onDismiss={serviceAnnouncements.dismiss}
                onOpenUrl={serviceAnnouncements.openUrl}
              />
              {firstRunTour ? (
                <FirstRunSetupTourBar
                  protocols={firstRunTour}
                  step={firstRunTourStep}
                  onNext={useFirstRunWizardStore.getState().nextTourStep}
                  onSkip={useFirstRunWizardStore.getState().endTour}
                />
              ) : null}
              {/* Telemetry disabled notice */}
              {isOperational &&
                activeRuntime.telemetryEnabled === false &&
                !telemetryNoticeDismissed && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="border-ink-700 bg-ink-900 flex items-center justify-between gap-3 border-b px-4 py-2 text-sm"
                  >
                    <span className="text-ink-300">{t('app.telemetryDisabled')}</span>
                    <button
                      type="button"
                      onClick={() => {
                        setTelemetryNoticeDismissed(true);
                      }}
                      aria-label={t('common.dismiss')}
                      className="border-ink-600 text-ink-400 hover:border-ink-500 hover:text-ink-300 shrink-0 rounded border px-2 py-1 text-xs font-medium transition-colors"
                    >
                      {t('common.dismiss')}
                    </button>
                  </div>
                )}
              <RetryableLazy
                loader={loadStartupLocationPrompt}
                fallback={null}
                errorVariant="strip"
              >
                {(StartupLocationPrompt) => (
                  <StartupLocationPrompt
                    ourPosition={activeOurPosition}
                    enabled={capabilities.hasHopCount}
                    connectionStatus={activeConnectionView.state.status}
                    autoConnectPending={activeRfAutoConnectPending}
                    graceResetKey={`${protocol}:${focusedIdentityId ?? ''}`}
                    onLocationChanged={refreshActiveOurPosition}
                  />
                )}
              </RetryableLazy>

              {/* Main Viewport - scrollable panel area */}
              <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                {/* Scroll container - no padding so scrollbars pin to viewport edges */}
                <div ref={mainViewportRef} className="bg-app-bg h-full w-full overflow-auto">
                  {/* Content wrapper - padding lives here, not on the scroll container */}
                  <div className="h-full min-h-full min-w-0 p-1.5 sm:p-2.5 lg:p-4">
                    <ProtocolAutoConnectCoordinator
                      meshtastic={{
                        state: meshtasticConnection.state,
                        connectAutomatic: meshtasticConnection.connectAutomatic,
                        enabled: enabledProtocols.includes('meshtastic'),
                      }}
                      meshcore={{
                        state: meshcoreConnection.state,
                        connectAutomatic: meshcoreConnection.connectAutomatic,
                        enabled: enabledProtocols.includes('meshcore'),
                      }}
                      meshcom={{
                        state: meshcomConnection.state,
                        connectAutomatic: meshcomConnection.connectAutomatic,
                        enabled: enabledProtocols.includes('meshcom'),
                      }}
                      onPendingChange={handleRfAutoConnectPendingChange}
                    />
                    {reticulumCapabilities.hasReticulumInterfaceConfig ? (
                      <ReticulumStackAutostartCoordinator
                        connecting={reticulumConnection.state.status === 'connecting'}
                        onStartStack={startReticulumStack}
                        enabled={reticulumEnabled}
                      />
                    ) : null}
                    <ErrorBoundary>
                      <div
                        id="panel-0"
                        role="tabpanel"
                        aria-labelledby="tab-0"
                        hidden={activePanelIndex !== 0}
                        className="w-full min-w-0"
                      >
                        <Suspense fallback={<PanelSkeleton />}>
                          {showConnectionPanel && (
                            <ConnectionPanel
                              state={activeConnection.state}
                              onConnect={
                                protocolSwitchPending
                                  ? ignoreProtocolSwitchConnect
                                  : activeConnection.connect
                              }
                              onAutoConnect={
                                protocolSwitchPending
                                  ? ignoreProtocolSwitchAutoConnect
                                  : activeConnection.connectAutomatic
                              }
                              onDisconnect={activeConnection.disconnect}
                              mqttStatus={activeConnection.mqttStatus}
                              mqttConnectionLoss={mqttLoss}
                              myNodeLabel={
                                activeRuntime.state.myNodeNum > 0
                                  ? activeRuntime.getPickerStyleNodeLabel(
                                      activeRuntime.state.myNodeNum,
                                    )
                                  : undefined
                              }
                              myNodeName={savedDeviceSelfName}
                              radioKey={
                                protocol === 'meshcore' && meshcoreRuntime.selfInfo?.publicKey
                                  ? bytesToHex(meshcoreRuntime.selfInfo.publicKey)
                                  : undefined
                              }
                              protocol={protocol}
                              tak={connectionTakSummary}
                              firmwareCheckState={
                                showConnectionFirmwareCheck ? firmwareCheckState : undefined
                              }
                              onOpenFirmwareReleases={
                                showConnectionFirmwareCheck ? openFirmwareReleases : undefined
                              }
                              ensureMeshcoreMqttIdentity={
                                capabilities.hasMqttConnectionPanel &&
                                capabilities.prefersDeviceOwnerLongNameInHeader
                                  ? meshcoreRuntime.ensureMeshcoreMqttIdentity
                                  : undefined
                              }
                              isActive={activePanelIndex === 0}
                              onStartReticulumStack={
                                capabilities.hasReticulumInterfaceConfig
                                  ? startReticulumStack
                                  : undefined
                              }
                              onOpenReticulumRmapSettings={
                                capabilities.hasReticulumInterfaceConfig
                                  ? handleOpenReticulumRmapSettings
                                  : undefined
                              }
                              onOpenReticulumSetupDestination={
                                capabilities.hasReticulumInterfaceConfig
                                  ? handleOpenReticulumSetupDestination
                                  : undefined
                              }
                              onOpenAppGpsSettings={
                                capabilities.hasReticulumInterfaceConfig
                                  ? handleOpenReticulumAppGpsSettings
                                  : undefined
                              }
                              onOpenAdminBluetooth={
                                capabilities.hasReticulumInterfaceConfig
                                  ? handleOpenReticulumAdminBluetooth
                                  : undefined
                              }
                            />
                          )}
                        </Suspense>
                      </div>
                      {(activePanelIndex === CHAT_PANEL_INDEX || visitedChatProtocols.size > 0) && (
                        <div
                          id="panel-1"
                          role="tabpanel"
                          aria-labelledby="tab-1"
                          hidden={activePanelIndex !== CHAT_PANEL_INDEX}
                          className="h-full w-full min-w-0"
                        >
                          <Suspense fallback={<PanelSkeleton />}>
                            {REGISTERED_MESH_PROTOCOLS.filter((chatProtocol) => {
                              if (!enabledProtocols.includes(chatProtocol)) return false;
                              if (visitedChatProtocols.has(chatProtocol)) return true;
                              // First Chat paint before the visit effect: keep the active protocol mounted.
                              return (
                                activePanelIndex === CHAT_PANEL_INDEX && chatProtocol === protocol
                              );
                            }).map((chatProtocol) => {
                              const chatCapabilities = selectByProtocol(
                                capabilitiesByProtocol,
                                chatProtocol,
                              );
                              const chatNodes = selectByProtocol(
                                latest_uiNodesByProtocolRef.current,
                                chatProtocol,
                              );
                              const chatIdentityId = selectByProtocol(
                                identityIdByProtocol,
                                chatProtocol,
                              );
                              const chatChannelsForProtocol = selectByProtocol(
                                chatChannelsByProtocol,
                                chatProtocol,
                              );
                              const chatConnectionView = selectByProtocol(
                                connectionViewByProtocol,
                                chatProtocol,
                              );
                              const chatRuntime = latest_runtimesRef.current[chatProtocol];
                              const chatSelfNodeNum = asNumericNodeId(
                                chatRuntime.selfNodeId,
                                chatRuntime.state.myNodeNum,
                              );
                              const chatOperational =
                                chatConnectionView.state.status === 'configured' ||
                                chatConnectionView.state.status === 'stale';
                              const chatActive =
                                activePanelIndex === CHAT_PANEL_INDEX && protocol === chatProtocol;
                              const chatShareLocation = selectByProtocol(
                                latest_chatShareLocationByProtocolRef.current,
                                chatProtocol,
                              );
                              return (
                                <div
                                  key={chatProtocol}
                                  hidden={!chatActive}
                                  className="h-full w-full min-w-0"
                                >
                                  <ChatSurface
                                    protocol={chatProtocol}
                                    identityId={chatIdentityId}
                                    messages={selectByProtocol(
                                      latest_uiMessagesByProtocolRef.current,
                                      chatProtocol,
                                    )}
                                    getReceptionStats={
                                      chatProtocol === 'meshcore'
                                        ? getMeshcoreReceptionStats
                                        : undefined
                                    }
                                    onShowMessageRouteOnMap={handleShowMessageRouteOnMap}
                                    getMessageRoute={
                                      chatProtocol === 'meshcore' &&
                                      chatCapabilities.messageRouteDetail === 'floodPath'
                                        ? getMeshcoreMessageRoute
                                        : chatProtocol === 'meshcom' &&
                                            chatCapabilities.messageRouteDetail === 'floodPath'
                                          ? getMeshcomMessageRoute
                                          : chatProtocol === 'meshtastic' &&
                                              chatCapabilities.messageRouteDetail === 'lastRelay'
                                            ? getMeshtasticMessageRoute
                                            : undefined
                                    }
                                    channels={chatChannelsForProtocol}
                                    channelKeyByIndex={
                                      chatProtocol === 'meshtastic'
                                        ? meshtasticChannelKeyByIndex
                                        : undefined
                                    }
                                    channelSecurityByIndex={
                                      chatCapabilities.hasChannelConfig
                                        ? meshtasticChannelSecurityByIndex
                                        : undefined
                                    }
                                    meshcoreChannelSources={
                                      chatCapabilities.hasCompanionContactManagementConfig
                                        ? latest_meshcoreRuntimeRef.current.channels
                                        : undefined
                                    }
                                    onSetMeshcoreChannel={
                                      chatCapabilities.hasCompanionContactManagementConfig
                                        ? latest_meshcorePanelActionsRef.current.meshcoreSetChannel
                                        : undefined
                                    }
                                    reachCheckAvailable={
                                      chatCapabilities.hasCompanionContactManagementConfig
                                    }
                                    onDeleteMeshcoreChannel={
                                      chatCapabilities.hasCompanionContactManagementConfig
                                        ? latest_meshcorePanelActionsRef.current
                                            .meshcoreDeleteChannel
                                        : undefined
                                    }
                                    meshcomGrcListenIds={
                                      chatProtocol === 'meshcom' ? meshcomGrcListenIds : undefined
                                    }
                                    meshcomGrcCanApplyToDevice={
                                      chatProtocol === 'meshcom' &&
                                      latest_meshcomPanelActionsRef.current.deviceCommands.available
                                    }
                                    onMeshcomBookGrc={
                                      chatProtocol === 'meshcom' &&
                                      latest_meshcomPanelActionsRef.current.deviceCommands.available
                                        ? handleMeshcomBookGrc
                                        : undefined
                                    }
                                    onRemoveMeshcomGrc={
                                      chatProtocol === 'meshcom'
                                        ? handleRemoveMeshcomGrc
                                        : undefined
                                    }
                                    onImportContactFromQr={
                                      chatCapabilities.hasContactImportExport
                                        ? latest_meshcorePanelActionsRef.current.importContactFromQr
                                        : undefined
                                    }
                                    onClearChannelMessages={
                                      chatCapabilities.hasCompanionContactManagementConfig
                                        ? clearMeshcoreChatChannelMessages
                                        : undefined
                                    }
                                    onClearDmMessages={clearDmMessagesByProtocol[chatProtocol]}
                                    meshcoreChannelManagementDisabled={!chatOperational}
                                    myNodeNum={chatSelfNodeNum}
                                    ownNodeIds={
                                      chatProtocol === 'reticulum'
                                        ? reticulumOwnNodeIdsForChat
                                        : chatProtocol === 'meshcom'
                                          ? meshcomOwnNodeIdsForChat
                                          : chatCapabilities.hasMqttHybrid
                                            ? meshtasticOwnNodeIdsForChat
                                            : meshcoreOwnNodeIdsForChat
                                    }
                                    onSend={latest_chatOnSendByProtocolRef.current[chatProtocol]}
                                    composerDisabled={protocolSwitchPending || !chatActive}
                                    channelSendBlockedUntilDump={
                                      chatProtocol === 'meshtastic'
                                        ? meshtasticChannelSendBlockedUntilDump
                                        : chatProtocol === 'meshcore'
                                          ? meshcoreChannelSendBlockedUntilDump
                                          : chatProtocol === 'meshcom'
                                            ? meshcomChannelSendBlockedUntilDump
                                            : false
                                    }
                                    onReact={selectByProtocol(
                                      latest_sendReactionByProtocolRef.current,
                                      chatProtocol,
                                    )}
                                    onResend={
                                      latest_chatOnResendByProtocolRef.current[chatProtocol]
                                    }
                                    onCancelPendingDmAck={
                                      chatCapabilities.hasCompanionCli
                                        ? latest_meshcorePanelActionsRef.current.cancelPendingDmAck
                                        : undefined
                                    }
                                    onNodeClick={setSelectedNodeId}
                                    onOpenRoom={
                                      chatProtocol === 'meshcore' ? handleOpenRoom : undefined
                                    }
                                    onPeerClick={setSelectedPeerHash}
                                    isConnected={
                                      chatOperational ||
                                      (chatConnectionView.mqttStatus === 'connected' &&
                                        protocolMqttProvidesChatSend(chatProtocol))
                                    }
                                    isMqttOnly={
                                      !chatOperational &&
                                      chatConnectionView.mqttStatus === 'connected' &&
                                      protocolMqttProvidesChatSend(chatProtocol)
                                    }
                                    connectionType={chatConnectionView.state.connectionType}
                                    nodes={chatNodes}
                                    initialDmTarget={
                                      chatActive && pendingDmTarget?.protocol === chatProtocol
                                        ? pendingDmTarget.peer
                                        : null
                                    }
                                    onDmTargetConsumed={
                                      chatActive ? handleDmTargetConsumed : undefined
                                    }
                                    initialChannelTarget={
                                      chatActive && pendingChannelTarget?.protocol === chatProtocol
                                        ? pendingChannelTarget.channel
                                        : null
                                    }
                                    onChannelTargetConsumed={
                                      chatActive && pendingChannelTarget?.protocol === chatProtocol
                                        ? handleChannelTargetConsumed
                                        : undefined
                                    }
                                    initialMessageFocus={
                                      chatActive && pendingMessageFocus?.protocol === chatProtocol
                                        ? pendingMessageFocus
                                        : null
                                    }
                                    onMessageFocusConsumed={
                                      chatActive && pendingMessageFocus?.protocol === chatProtocol
                                        ? handleMessageFocusConsumed
                                        : undefined
                                    }
                                    onOpenGlobalMessageSearch={openGlobalMessageSearch}
                                    isActive={chatActive}
                                    dmOnlyChat={chatCapabilities.hasReticulumInterfaceConfig}
                                    hasRncpTransfer={chatCapabilities.hasRncpTransfer}
                                    hasLxstVoice={chatCapabilities.hasLxstVoice}
                                    hasReticulumVoiceMemo={chatCapabilities.hasReticulumVoiceMemo}
                                    hasReticulumFileAttachments={
                                      chatCapabilities.hasReticulumFileAttachments
                                    }
                                    onVoiceMemo={
                                      chatCapabilities.hasReticulumVoiceMemo && reticulumIdentityId
                                        ? handleReticulumVoiceMemo
                                        : undefined
                                    }
                                    hasLrgpGames={chatCapabilities.hasLrgpGames}
                                    hasLxmfPaper={chatCapabilities.hasLxmfPaper}
                                    showLxmfDeliveryStatus={chatCapabilities.hasLxmfDeliveryStatus}
                                    showLxmfAttachmentLine={
                                      chatCapabilities.hasReticulumInterfaceConfig
                                    }
                                    composerPayloadLimit={chatCapabilities.lxmfPayloadLimit}
                                    lxmfReplyHashReplies={chatCapabilities.hasLxmfDeliveryStatus}
                                    scrollToTopRef={chatActive ? scrollToTopChatRef : undefined}
                                    outerScrollMetricsRootRef={mainViewportRef}
                                    compactMode={chatCompactMode}
                                    alwaysShowMessageActions={alwaysShowMessageActions}
                                    meshcoreFloodScopeHashtag={
                                      chatCapabilities.modulesTabUsesRepeatersLabel
                                        ? meshcoreFloodScopeHashtag
                                        : undefined
                                    }
                                    meshcoreFloodScopePresets={
                                      chatCapabilities.modulesTabUsesRepeatersLabel
                                        ? meshcoreFloodScopePresets
                                        : undefined
                                    }
                                    onRememberMeshcoreFloodScopePreset={
                                      chatCapabilities.modulesTabUsesRepeatersLabel
                                        ? handleRememberMeshcoreFloodScopePreset
                                        : undefined
                                    }
                                    applyMeshcoreFloodScopeHashtag={
                                      chatCapabilities.modulesTabUsesRepeatersLabel
                                        ? latest_meshcorePanelActionsRef.current
                                            .applyMeshcoreFloodScopeHashtag
                                        : undefined
                                    }
                                    onFetchStoreForwardHistory={
                                      chatCapabilities.hasStoreForward
                                        ? handleFetchMeshtasticStoreForwardHistory
                                        : undefined
                                    }
                                    onOpenPropagationSettings={
                                      chatProtocol === 'reticulum'
                                        ? openReticulumPropagationSettings
                                        : undefined
                                    }
                                    reticulumStackLive={
                                      chatProtocol === 'reticulum' &&
                                      isReticulumConnectedOrOperational
                                    }
                                    resolveShareLocation={chatShareLocation}
                                    onSendLocationWaypoint={
                                      chatProtocol === 'meshtastic' && chatShareLocation
                                        ? handleSendMeshtasticLocationWaypoint
                                        : undefined
                                    }
                                    sarnegLicensedBlocked={
                                      asRadioDeviceOwner(chatRuntime.deviceOwner)?.isLicensed ===
                                      true
                                    }
                                  />
                                </div>
                              );
                            })}
                          </Suspense>
                        </div>
                      )}

                      <div
                        id={`panel-${GAMES_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), GAMES_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== GAMES_PANEL_INDEX}
                        className="h-full w-full min-w-0"
                      >
                        {reticulumEnabled &&
                          reticulumCapabilities.hasLrgpGames &&
                          ((activePanelIndex === GAMES_PANEL_INDEX && capabilities.hasLrgpGames) ||
                            (gamesTabVisited && !releaseHeavyPanelsWhenParked)) && (
                            <ErrorBoundary>
                              <Suspense fallback={<PanelSkeleton />}>
                                <div
                                  className="h-full w-full min-w-0"
                                  hidden={
                                    activePanelIndex !== GAMES_PANEL_INDEX ||
                                    !capabilities.hasLrgpGames
                                  }
                                >
                                  <GamesPanel
                                    isActive={
                                      activePanelIndex === GAMES_PANEL_INDEX &&
                                      capabilities.hasLrgpGames
                                    }
                                  />
                                </div>
                              </Suspense>
                            </ErrorBoundary>
                          )}
                      </div>
                      <div
                        id={`panel-${RRC_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), RRC_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== RRC_PANEL_INDEX}
                        className="h-full w-full min-w-0"
                      >
                        {reticulumEnabled &&
                          reticulumCapabilities.hasRrcPanel &&
                          ((activePanelIndex === RRC_PANEL_INDEX && capabilities.hasRrcPanel) ||
                            rrcTabVisited) && (
                            <ErrorBoundary>
                              <Suspense fallback={<PanelSkeleton />}>
                                <div
                                  className="h-full w-full min-w-0"
                                  hidden={
                                    activePanelIndex !== RRC_PANEL_INDEX ||
                                    !capabilities.hasRrcPanel
                                  }
                                >
                                  <RrcPanel
                                    isActive={
                                      activePanelIndex === RRC_PANEL_INDEX &&
                                      capabilities.hasRrcPanel
                                    }
                                    alwaysShowMessageActions={alwaysShowMessageActions}
                                    onOpenDm={handleOpenReticulumDmByHash}
                                  />
                                </div>
                              </Suspense>
                            </ErrorBoundary>
                          )}
                      </div>
                      <div
                        id={`panel-${REMOTE_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), REMOTE_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== REMOTE_PANEL_INDEX}
                        className="h-full w-full min-w-0"
                      >
                        {reticulumEnabled &&
                          reticulumCapabilities.hasReticulumRemotePanel &&
                          ((activePanelIndex === REMOTE_PANEL_INDEX &&
                            capabilities.hasReticulumRemotePanel) ||
                            remoteTabVisited) && (
                            <ErrorBoundary>
                              <Suspense fallback={<PanelSkeleton />}>
                                <div
                                  className="h-full w-full min-w-0"
                                  hidden={
                                    activePanelIndex !== REMOTE_PANEL_INDEX ||
                                    !capabilities.hasReticulumRemotePanel
                                  }
                                >
                                  <ReticulumRemotePanel
                                    isActive={
                                      activePanelIndex === REMOTE_PANEL_INDEX &&
                                      capabilities.hasReticulumRemotePanel
                                    }
                                  />
                                </div>
                              </Suspense>
                            </ErrorBoundary>
                          )}
                      </div>
                      <div
                        id={`panel-${RRC_HUB_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), RRC_HUB_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== RRC_HUB_PANEL_INDEX}
                        className="h-full w-full min-w-0"
                      >
                        {reticulumEnabled &&
                          reticulumCapabilities.hasRrcHubPanel &&
                          ((activePanelIndex === RRC_HUB_PANEL_INDEX &&
                            capabilities.hasRrcHubPanel) ||
                            rrcHubTabVisited) && (
                            <ErrorBoundary>
                              <Suspense fallback={<PanelSkeleton />}>
                                <div
                                  className="h-full w-full min-w-0"
                                  hidden={
                                    activePanelIndex !== RRC_HUB_PANEL_INDEX ||
                                    !capabilities.hasRrcHubPanel
                                  }
                                >
                                  <RrcHubPanel
                                    isActive={
                                      activePanelIndex === RRC_HUB_PANEL_INDEX &&
                                      capabilities.hasRrcHubPanel
                                    }
                                  />
                                </div>
                              </Suspense>
                            </ErrorBoundary>
                          )}
                      </div>
                      <div
                        id={`panel-${NOMAD_NETWORK_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), NOMAD_NETWORK_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== NOMAD_NETWORK_PANEL_INDEX}
                        className="h-full w-full min-w-0"
                      >
                        {reticulumEnabled &&
                          reticulumCapabilities.hasNomadNetworkPanel &&
                          ((activePanelIndex === NOMAD_NETWORK_PANEL_INDEX &&
                            capabilities.hasNomadNetworkPanel) ||
                            nomadTabVisited) && (
                            <ErrorBoundary>
                              <Suspense fallback={<PanelSkeleton />}>
                                <div
                                  className="h-full w-full min-w-0"
                                  hidden={
                                    activePanelIndex !== NOMAD_NETWORK_PANEL_INDEX ||
                                    !capabilities.hasNomadNetworkPanel
                                  }
                                >
                                  <NomadNetworkPanel
                                    isActive={
                                      activePanelIndex === NOMAD_NETWORK_PANEL_INDEX &&
                                      capabilities.hasNomadNetworkPanel
                                    }
                                    onOpenDm={handleOpenReticulumDmByHash}
                                  />
                                </div>
                              </Suspense>
                            </ErrorBoundary>
                          )}
                      </div>
                      <div
                        id={`panel-${RNGIT_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), RNGIT_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== RNGIT_PANEL_INDEX}
                        className="h-full w-full min-w-0"
                      >
                        {reticulumEnabled &&
                          reticulumCapabilities.hasRngit &&
                          ((activePanelIndex === RNGIT_PANEL_INDEX && capabilities.hasRngit) ||
                            rngitTabVisited) && (
                            <ErrorBoundary>
                              <Suspense fallback={<PanelSkeleton />}>
                                <div
                                  className="h-full w-full min-w-0"
                                  hidden={
                                    activePanelIndex !== RNGIT_PANEL_INDEX || !capabilities.hasRngit
                                  }
                                >
                                  <RngitPanel
                                    isActive={
                                      activePanelIndex === RNGIT_PANEL_INDEX &&
                                      capabilities.hasRngit
                                    }
                                  />
                                </div>
                              </Suspense>
                            </ErrorBoundary>
                          )}
                      </div>
                      <div
                        id={`panel-${RNGIT_HOST_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), RNGIT_HOST_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== RNGIT_HOST_PANEL_INDEX}
                        className="h-full w-full min-w-0"
                      >
                        {reticulumEnabled &&
                          reticulumCapabilities.hasRngit &&
                          ((activePanelIndex === RNGIT_HOST_PANEL_INDEX && capabilities.hasRngit) ||
                            rngitHostTabVisited) && (
                            <ErrorBoundary>
                              <Suspense fallback={<PanelSkeleton />}>
                                <div
                                  className="h-full w-full min-w-0"
                                  hidden={
                                    activePanelIndex !== RNGIT_HOST_PANEL_INDEX ||
                                    !capabilities.hasRngit
                                  }
                                >
                                  <RngitHostPanel
                                    isActive={
                                      activePanelIndex === RNGIT_HOST_PANEL_INDEX &&
                                      capabilities.hasRngit
                                    }
                                  />
                                </div>
                              </Suspense>
                            </ErrorBoundary>
                          )}
                      </div>
                      <div
                        id={`panel-${NODES_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), NODES_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== NODES_PANEL_INDEX}
                        className="h-full min-h-0 w-full min-w-0"
                      >
                        {(showReticulumPeersPanel || showLoraNodesPanel) && (
                          <Suspense fallback={<PanelSkeleton />}>
                            {showReticulumPeersPanel && (
                              <div
                                className="h-full min-h-0 w-full min-w-0"
                                hidden={!activeOnReticulumPeers}
                              >
                                <div
                                  className={
                                    activeOnReticulumPeers && peerDetailPaneOnList
                                      ? DETAIL_PANE_GRID_CLASS
                                      : 'h-full min-h-0 min-w-0'
                                  }
                                >
                                  <div className="h-full min-h-0 min-w-0">
                                    <ReticulumPeerListPanel
                                      isActive={activeOnReticulumPeers}
                                      isConnected={isReticulumConnectedOrOperational}
                                      contactNodes={reticulumUiNodes}
                                      onPeerClick={handlePeerListPeerClick}
                                      selectedPeerHash={
                                        activeOnReticulumPeers && peerDetailPaneOnList
                                          ? selectedPeerHash
                                          : null
                                      }
                                      onSendMessage={handleMessageNode}
                                      onRefresh={reticulumPanelActions.requestRefresh}
                                      onSoftRefresh={reticulumPanelActions.requestSoftRefresh}
                                      onToggleFavorite={reticulumPanelActions.setNodeFavorited}
                                      groups={contactGroups.groups}
                                      selectedGroupId={contactGroups.selectedGroupId}
                                      onGroupChange={contactGroups.setSelectedGroupId}
                                      onManageGroups={
                                        reticulumCapabilities.hasUserManagedContactGroups
                                          ? handleOpenGroupsModal
                                          : undefined
                                      }
                                      groupMemberIds={contactGroups.groupMemberIds}
                                      contactGroupsEnabled={
                                        reticulumCapabilities.hasUserManagedContactGroups
                                      }
                                      hasLxstVoice={reticulumCapabilities.hasLxstVoice}
                                      hasLrgpGames={reticulumCapabilities.hasLrgpGames}
                                    />
                                  </div>
                                  {activeOnReticulumPeers &&
                                    peerDetailPaneOnList &&
                                    renderPeerDetail('pane')}
                                </div>
                              </div>
                            )}
                            {showLoraNodesPanel && (
                              <div
                                className="h-full min-h-0 w-full min-w-0"
                                hidden={!activeOnLoraNodes}
                              >
                                <div
                                  className={
                                    activeOnLoraNodes && nodeDetailPaneOnList
                                      ? DETAIL_PANE_GRID_CLASS
                                      : 'h-full min-h-0 min-w-0'
                                  }
                                >
                                  <div className="h-full min-h-0 min-w-0">
                                    <NodeListPanel
                                      nodes={selectByProtocol(uiNodesByProtocol, nodeListProtocol)}
                                      myNodeNum={nodeListSelfNodeNum}
                                      active={activeOnLoraNodes}
                                      onNodeClick={handleNodeListNodeClick}
                                      selectedNodeId={
                                        activeOnLoraNodes && nodeDetailPaneOnList
                                          ? selectedNodeId
                                          : null
                                      }
                                      mqttConnected={
                                        nodeListConnectionView.mqttStatus === 'connected'
                                      }
                                      radioConnected={nodeListRadioConnected}
                                      locationFilter={locationFilter}
                                      onToggleFavorite={selectByProtocol(
                                        onToggleFavoriteByProtocol,
                                        nodeListProtocol,
                                      )}
                                      mode={nodeListProtocol}
                                      groups={contactGroups.groups}
                                      selectedGroupId={contactGroups.selectedGroupId}
                                      onGroupChange={contactGroups.setSelectedGroupId}
                                      onManageGroups={
                                        nodeListCapabilities.hasUserManagedContactGroups
                                          ? handleOpenGroupsModal
                                          : undefined
                                      }
                                      groupMemberIds={contactGroups.groupMemberIds}
                                      contactGroupsEnabled={
                                        nodeListCapabilities.hasUserManagedContactGroups
                                      }
                                      onImportContacts={
                                        nodeListProtocol === 'meshcom'
                                          ? meshcomPanelActions.importContacts
                                          : nodeListCapabilities.hasContactImportExport
                                            ? meshcorePanelActions.importContacts
                                            : undefined
                                      }
                                      onImportContactFromQr={
                                        nodeListCapabilities.hasContactImportExport
                                          ? meshcorePanelActions.importContactFromQr
                                          : undefined
                                      }
                                      meshcoreShowRefreshControl={
                                        nodeListCapabilities.hasContactImportExport
                                          ? meshcoreContactsShowRefreshControl
                                          : false
                                      }
                                      onRefreshContacts={
                                        nodeListCapabilities.hasContactImportExport
                                          ? meshcorePanelActions.refreshContacts
                                          : undefined
                                      }
                                      meshcoreShowPublicKeys={
                                        nodeListCapabilities.hasContactImportExport
                                          ? meshcoreContactsShowPublicKeys
                                          : false
                                      }
                                      meshcorePublicKeyHexByNodeId={
                                        nodeListCapabilities.hasContactImportExport
                                          ? meshcorePublicKeyHexByNodeId
                                          : undefined
                                      }
                                      onOffloadContactsFromRadio={
                                        nodeListCapabilities.hasContactImportExport
                                          ? meshcorePanelActions.offloadContactsFromRadio
                                          : undefined
                                      }
                                      onShowOnMap={handleShowOnMap}
                                    />
                                  </div>
                                  {activeOnLoraNodes &&
                                    nodeDetailPaneOnList &&
                                    renderNodeDetail('pane')}
                                </div>
                              </div>
                            )}
                          </Suspense>
                        )}
                      </div>
                      <div
                        id={`panel-${MAP_TAB_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), MAP_TAB_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== MAP_TAB_PANEL_INDEX}
                        className="h-full w-full min-w-0"
                      >
                        {activePanelIndex === MAP_TAB_PANEL_INDEX ||
                        visitedMapProtocols.size > 0 ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              <div
                                className={
                                  nodeDetailPaneOnMap || peerDetailPaneOnMap
                                    ? DETAIL_PANE_GRID_CLASS
                                    : 'h-full min-h-0 min-w-0'
                                }
                              >
                                <div className="h-full min-h-0 min-w-0">
                                  {showReticulumMapPanel ? (
                                    <div
                                      hidden={!activeOnReticulumMap}
                                      className="h-full min-h-0 min-w-0"
                                    >
                                      <ReticulumMapPanel
                                        isActive={activeOnReticulumMap}
                                        stackConfigured={
                                          reticulumConnection.state.status === 'configured'
                                        }
                                        onPeerClick={handleMapPeerClick}
                                        onOpenRmapSettings={handleOpenReticulumRmapSettings}
                                        onOpenAppGpsSettings={handleOpenReticulumAppGpsSettings}
                                      />
                                    </div>
                                  ) : null}
                                  {(['meshtastic', 'meshcore', 'meshcom'] as const).map(
                                    (mapProtocol) => {
                                      const mapCapabilities = selectByProtocol(
                                        capabilitiesByProtocol,
                                        mapProtocol,
                                      );
                                      const active =
                                        activePanelIndex === MAP_TAB_PANEL_INDEX &&
                                        protocol === mapProtocol;
                                      const mapParkedKeepAlive =
                                        visitedMapProtocols.has(mapProtocol) &&
                                        (!releaseHeavyPanelsWhenParked ||
                                          openSatelliteSlots.has(`mapOverview:${mapProtocol}`) ||
                                          openSatelliteSlots.has(`mapRadar:${mapProtocol}`));
                                      if (
                                        !enabledProtocols.includes(mapProtocol) ||
                                        (!active && !mapParkedKeepAlive) ||
                                        !(
                                          mapCapabilities.hasFullPositionConfig ||
                                          mapCapabilities.nodeListTabUsesContactsLabel
                                        )
                                      )
                                        return null;
                                      const mapRuntime = latest_runtimesRef.current[mapProtocol];
                                      return (
                                        <MapPanel
                                          key={mapProtocol}
                                          active={active}
                                          isCurrentProtocol={protocol === mapProtocol}
                                          nodes={selectByProtocol(
                                            latest_uiNodesByProtocolRef.current,
                                            mapProtocol,
                                          )}
                                          hasMeshRadar={mapCapabilities.hasMeshRadar}
                                          myNodeNum={asNumericNodeId(
                                            mapRuntime.selfNodeId,
                                            mapRuntime.state.myNodeNum,
                                          )}
                                          meshcorePackets={
                                            mapProtocol === 'meshcore'
                                              ? latest_meshcoreRuntimeRef.current.rawPackets
                                              : undefined
                                          }
                                          meshtasticPackets={
                                            mapProtocol === 'meshtastic'
                                              ? latest_meshtasticRuntimeRef.current.rawPackets
                                              : undefined
                                          }
                                          meshcomPackets={
                                            mapProtocol === 'meshcom'
                                              ? (latest_meshcomRuntimeRef.current
                                                  .rawPackets as MeshcomRawPacketEntry[])
                                              : undefined
                                          }
                                          pubKeyByNodeId={
                                            mapProtocol === 'meshcore'
                                              ? latest_meshcoreSnifferPubKeyByNodeIdRef.current
                                              : undefined
                                          }
                                          locationFilter={locationFilter}
                                          ourPosition={asOurPosition(mapRuntime.ourPosition)}
                                          onLocateMe={selectByProtocol(
                                            latest_locateMeByProtocolRef.current,
                                            mapProtocol,
                                          )}
                                          waypoints={asWaypointMap(mapRuntime.waypoints)}
                                          onSendWaypoint={
                                            mapCapabilities.hasFullPositionConfig
                                              ? latest_meshtasticPanelActionsRef.current
                                                  .sendWaypoint
                                              : undefined
                                          }
                                          onDeleteWaypoint={
                                            mapCapabilities.hasFullPositionConfig
                                              ? latest_meshtasticPanelActionsRef.current
                                                  .deleteWaypoint
                                              : undefined
                                          }
                                          onNodeClick={handleMapNodeClick}
                                          onForecastSenderClick={
                                            latest_mapForecastSenderClickByProtocolRef.current[
                                              mapProtocol
                                            ]
                                          }
                                          onLiveWindowNodeClick={
                                            latest_mapLiveWindowNodeClickByProtocolRef.current[
                                              mapProtocol
                                            ]
                                          }
                                          protocol={mapProtocol}
                                          useFahrenheit={useFahrenheit}
                                          onSendPositionOnAir={
                                            mapProtocol === 'meshcom' &&
                                            latest_meshcomPanelActionsRef.current.deviceCommands
                                              .available &&
                                            canTransmitLocation({ protocol: 'meshcom' })
                                              ? handleMeshcomSendPositionOnAir
                                              : undefined
                                          }
                                          neighborInfo={
                                            mapProtocol === 'meshtastic'
                                              ? asNeighborInfoMap(
                                                  latest_meshtasticRuntimeRef.current.neighborInfo,
                                                )
                                              : undefined
                                          }
                                          meshcoreNeighbors={
                                            mapProtocol === 'meshcore'
                                              ? latest_meshcoreRuntimeRef.current.meshcoreNeighbors
                                              : undefined
                                          }
                                        />
                                      );
                                    },
                                  )}
                                </div>
                                {nodeDetailPaneOnMap && renderNodeDetail('pane')}
                                {peerDetailPaneOnMap && renderPeerDetail('pane')}
                              </div>
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                      <div
                        id={`panel-${RADIO_TAB_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), RADIO_TAB_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== RADIO_TAB_PANEL_INDEX}
                        className="w-full min-w-0"
                      >
                        {activePanelIndex === RADIO_TAB_PANEL_INDEX ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              {capabilities.hasReticulumNetworkPanel ? (
                                <>
                                  <ReticulumLocalDiscoverySection
                                    sidecarApiReady={
                                      reticulumSidecarRunning &&
                                      reticulumConnectionView.state.status !== 'connecting'
                                    }
                                    sidecarRunning={reticulumSidecarRunning}
                                  />
                                  <ReticulumNetworkPanel
                                    connecting={
                                      reticulumConnectionView.state.status === 'connecting'
                                    }
                                    onStartStack={startReticulumStackManual}
                                    propagationSectionOpenKey={reticulumPropagationNavKey}
                                    onOpenInterfaces={handleNavigateToReticulumConnection}
                                    onOpenSetupGuide={() => {
                                      const target = findFilteredTabIndexForPanel(
                                        selectByProtocol(tabsByProtocol, 'reticulum'),
                                        0,
                                      );
                                      if (target < 0) return false;
                                      useReticulumSetupGuideStore.getState().setOpen(true);
                                      setActiveTab(target);
                                      return true;
                                    }}
                                    onOpenAppGpsSettings={() => {
                                      const appTabIdx = tabSlotIds.indexOf('App');
                                      if (appTabIdx >= 0) {
                                        setAppTabVisited(true);
                                        setActiveTab(appTabIdx);
                                      }
                                    }}
                                  />
                                </>
                              ) : (
                                <>
                                  {configureNodeSelector}
                                  <RadioPanel
                                    configTarget={configTarget}
                                    onSetConfig={meshtasticPanelActions.setConfig}
                                    onCommit={meshtasticPanelActions.commitConfig}
                                    onSetChannel={meshtasticPanelActions.setDeviceChannel}
                                    onClearChannel={meshtasticPanelActions.clearChannel}
                                    channelConfigs={effectiveChannelConfigs}
                                    meshBeacons={
                                      isRemoteConfigureTarget
                                        ? undefined
                                        : meshtasticRuntime.meshBeacons
                                    }
                                    getNodeName={meshtasticPanelActions.getNodeName}
                                    getMeshcoreNodes={() => latest_meshcoreRuntimeRef.current.nodes}
                                    meshcoreScanRadio={{
                                      captureWriteToken:
                                        meshcorePanelActions.captureMeshcoreRadioWriteToken,
                                      isWriteTokenCurrent:
                                        meshcorePanelActions.isMeshcoreRadioWriteTokenCurrent,
                                      applyRadioParamsWithToken:
                                        meshcorePanelActions.setRadioParamsWithToken,
                                      getCurrentRadioParams:
                                        meshcorePanelActions.getCurrentMeshcoreRadioParams,
                                    }}
                                    remoteChannelFailedIndices={effectiveRemoteChannelFailedIndices}
                                    remoteChannelsTailStatus={
                                      isRemoteConfigureTarget
                                        ? meshtasticRuntime.remoteConfigChannelsTailStatus
                                        : undefined
                                    }
                                    onRetryRemoteChannelsTail={
                                      isRemoteConfigureTarget
                                        ? handleRetryRemoteChannelsTail
                                        : undefined
                                    }
                                    meshtasticLoraConfig={
                                      capabilities.hasChannelConfig
                                        ? effectiveLoraConfig
                                        : undefined
                                    }
                                    meshtasticConfigSlices={
                                      capabilities.hasChannelConfig
                                        ? effectiveMeshtasticConfigSlices
                                        : undefined
                                    }
                                    moduleConfigs={
                                      capabilities.hasChannelConfig
                                        ? effectiveLiveModuleConfigs
                                        : undefined
                                    }
                                    onSetModuleConfig={
                                      capabilities.hasChannelConfig
                                        ? meshtasticPanelActions.setModuleConfig
                                        : undefined
                                    }
                                    onApplyChannelSet={
                                      capabilities.hasChannelConfig
                                        ? meshtasticPanelActions.applyChannelSet
                                        : undefined
                                    }
                                    isConnected={isOperational}
                                    deviceFixedPosition={effectiveDeviceFixedPosition}
                                    ourPosition={activeOurPosition}
                                    onSendPositionToDevice={resolvePanelPositionSendHandler(
                                      capabilities,
                                      meshtasticPanelActions.sendPositionToDevice,
                                      meshcorePanelActions.sendPositionToDevice,
                                      meshcomPanelActions.sendPositionToDevice,
                                    )}
                                    deviceOwner={effectiveDeviceOwner}
                                    onSetOwner={resolvePanelSetOwnerHandler(
                                      capabilities,
                                      meshtasticPanelActions.setOwner,
                                      meshcorePanelActions.setOwner,
                                      meshcomPanelActions.setOwner,
                                    )}
                                    capabilities={capabilities}
                                    onSendLockdownAuth={
                                      // Lockdown auth always addresses 'self', so offering it
                                      // while the panel targets a remote node would silently
                                      // act on the local radio instead.
                                      capabilities.hasLockdown && !isRemoteConfigureTarget
                                        ? meshtasticPanelActions.sendLockdownAuth
                                        : undefined
                                    }
                                    meshcoreChannels={
                                      capabilities.hasCompanionContactManagementConfig
                                        ? meshcoreRuntime.channels
                                        : undefined
                                    }
                                    identityId={focusedIdentityId}
                                    onMeshcoreSetChannel={
                                      capabilities.hasCompanionContactManagementConfig
                                        ? meshcorePanelActions.meshcoreSetChannel
                                        : undefined
                                    }
                                    onMeshcoreDeleteChannel={
                                      capabilities.hasCompanionContactManagementConfig
                                        ? meshcorePanelActions.meshcoreDeleteChannel
                                        : undefined
                                    }
                                    onImportContactFromQr={
                                      capabilities.hasContactImportExport
                                        ? meshcorePanelActions.importContactFromQr
                                        : undefined
                                    }
                                    onImportMeshcoreDeviceBackup={
                                      capabilities.hasCompanionContactManagementConfig
                                        ? meshcorePanelActions.importDeviceBackup
                                        : undefined
                                    }
                                    onApplyLoraParams={
                                      capabilities.hasCompanionContactManagementConfig
                                        ? meshcorePanelActions.setRadioParams
                                        : undefined
                                    }
                                    loraConfig={meshcoreLoraConfig}
                                    meshcoreSelfInfo={
                                      capabilities.hasCompanionContactManagementConfig
                                        ? meshcoreRuntime.selfInfo
                                        : undefined
                                    }
                                    meshcoreContactsForTelemetry={
                                      capabilities.hasCompanionContactManagementConfig
                                        ? meshcoreRuntime.meshcoreContactsForTelemetry
                                        : undefined
                                    }
                                    onApplyMeshcoreTelemetryPrivacy={
                                      capabilities.hasCompanionTelemetryPrivacyConfig
                                        ? meshcorePanelActions.applyMeshcoreTelemetryPrivacy
                                        : undefined
                                    }
                                    meshcoreCompanionCli={
                                      capabilities.hasCompanionCli
                                        ? meshcorePanelActions.companionCli
                                        : undefined
                                    }
                                    meshcomDeviceCommands={
                                      capabilities.hasMeshcomDeviceCommands
                                        ? meshcomPanelActions.deviceCommands
                                        : undefined
                                    }
                                    meshcoreAutoadd={
                                      capabilities.hasCompanionContactManagementConfig
                                        ? meshcoreRuntime.meshcoreAutoadd
                                        : undefined
                                    }
                                    onApplyMeshcoreContactAutoAdd={
                                      capabilities.hasCompanionContactManagementConfig
                                        ? meshcorePanelActions.applyMeshcoreContactAutoAdd
                                        : undefined
                                    }
                                    onRefreshMeshcoreAutoaddFromDevice={
                                      capabilities.hasCompanionContactManagementConfig
                                        ? meshcorePanelActions.refreshMeshcoreAutoaddFromDevice
                                        : undefined
                                    }
                                    meshcoreContactsShowPublicKeys={
                                      capabilities.hasContactImportExport
                                        ? meshcoreContactsShowPublicKeys
                                        : undefined
                                    }
                                    onMeshcoreContactsShowPublicKeysChange={
                                      capabilities.hasContactImportExport
                                        ? onMeshcoreContactsShowPublicKeysChange
                                        : undefined
                                    }
                                    meshcoreContactsShowRefreshControl={
                                      capabilities.hasContactImportExport
                                        ? meshcoreContactsShowRefreshControl
                                        : undefined
                                    }
                                    onMeshcoreContactsShowRefreshControlChange={
                                      capabilities.hasContactImportExport
                                        ? onMeshcoreContactsShowRefreshControlChange
                                        : undefined
                                    }
                                    meshcoreAutoOffloadWhenFull={
                                      capabilities.hasContactImportExport
                                        ? meshcoreAutoOffloadWhenFull
                                        : undefined
                                    }
                                    onMeshcoreAutoOffloadWhenFullChange={
                                      capabilities.hasContactImportExport
                                        ? onMeshcoreAutoOffloadWhenFullChange
                                        : undefined
                                    }
                                    meshcoreContactsFullAlarmDismissed={
                                      capabilities.hasContactImportExport
                                        ? meshcoreContactsFullAlarmDismissed
                                        : undefined
                                    }
                                    onMeshcoreContactsFullAlarmDismissedChange={
                                      capabilities.hasContactImportExport
                                        ? onMeshcoreContactsFullAlarmDismissedChange
                                        : undefined
                                    }
                                    onClearAllMeshcoreContacts={
                                      capabilities.hasContactImportExport
                                        ? meshcorePanelActions.clearAllMeshcoreContacts
                                        : undefined
                                    }
                                    onSendAdvert={
                                      capabilities.hasContactImportExport
                                        ? meshcorePanelActions.sendAdvert
                                        : undefined
                                    }
                                    onSendZeroHopAdvert={
                                      capabilities.hasContactImportExport
                                        ? meshcorePanelActions.sendZeroHopAdvert
                                        : undefined
                                    }
                                    onApplyMeshcoreFloodScopeHashtag={
                                      capabilities.hasContactImportExport
                                        ? meshcorePanelActions.applyMeshcoreFloodScopeHashtag
                                        : undefined
                                    }
                                    meshcoreFloodScopeHashtag={
                                      capabilities.hasContactImportExport
                                        ? meshcoreFloodScopeHashtag
                                        : ''
                                    }
                                    meshcoreDefaultFloodScope={
                                      meshcoreRuntime.state.meshcoreDefaultFloodScope
                                    }
                                    meshcoreDefaultFloodScopeKnown={meshcoreDefaultFloodScopeKnown}
                                    meshcoreDefaultFloodScopeSupported={
                                      !isOperational || meshcoreDefaultFloodScopeSupported
                                    }
                                    onApplyMeshcoreDefaultFloodScope={
                                      capabilities.hasContactImportExport &&
                                      typeof meshcorePanelActions.applyMeshcoreDefaultFloodScope ===
                                        'function'
                                        ? handleApplyMeshcoreDefaultFloodScope
                                        : undefined
                                    }
                                    onMeshcoreFloodScopeHashtagChange={setMeshcoreFloodScopeHashtag}
                                    meshcoreFloodScopePresets={
                                      capabilities.hasContactImportExport
                                        ? meshcoreFloodScopePresets
                                        : []
                                    }
                                    onMeshcoreFloodScopePresetsChange={
                                      capabilities.hasContactImportExport
                                        ? handleMeshcoreFloodScopePresetsChange
                                        : undefined
                                    }
                                    meshcoreDiscoveredRegions={
                                      capabilities.hasContactImportExport
                                        ? meshcoreDiscoveredRegions
                                        : []
                                    }
                                    meshcoreDiscoveredRegionsReadAt={
                                      capabilities.hasContactImportExport
                                        ? meshcoreDiscoveredRegionsReadAt
                                        : null
                                    }
                                    onDiscoverMeshcoreRegions={
                                      capabilities.hasContactImportExport
                                        ? discoverMeshcoreRegionsForRadio
                                        : undefined
                                    }
                                    onXmodemUpload={
                                      capabilities.hasXmodem &&
                                      isOperational &&
                                      !isRemoteConfigureTarget
                                        ? meshtasticPanelActions.xmodemUpload
                                        : undefined
                                    }
                                    onXmodemDownload={
                                      capabilities.hasXmodem &&
                                      isOperational &&
                                      !isRemoteConfigureTarget
                                        ? meshtasticPanelActions.xmodemDownload
                                        : undefined
                                    }
                                    onSyncClock={
                                      capabilities.hasCompanionContactManagementConfig
                                        ? meshcorePanelActions.syncClock
                                        : undefined
                                    }
                                    deviceReportedPathHashMode={
                                      capabilities.hasCompanionContactManagementConfig
                                        ? (meshcoreRuntime.state.pathHashMode ?? null)
                                        : null
                                    }
                                    onApplyMeshcorePathHashMode={
                                      capabilities.hasCompanionContactManagementConfig
                                        ? meshcorePanelActions.applyMeshcorePathHashMode
                                        : undefined
                                    }
                                    onRefreshContacts={
                                      capabilities.hasContactImportExport
                                        ? meshcorePanelActions.refreshContacts
                                        : undefined
                                    }
                                    onOffloadContactsFromRadio={
                                      capabilities.hasContactImportExport
                                        ? meshcorePanelActions.offloadContactsFromRadio
                                        : undefined
                                    }
                                  />
                                </>
                              )}
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                      <div
                        id={`panel-${MODULES_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), MODULES_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== MODULES_PANEL_INDEX}
                        className="h-full min-h-0 w-full min-w-0"
                      >
                        {activePanelIndex === MODULES_PANEL_INDEX &&
                        capabilities.modulesTabUsesRepeatersLabel ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              <RepeatersPanel
                                key={meshcoreIdentityId ?? 'meshcore'}
                                nodes={meshcoreUiNodes}
                                meshcoreNodeStatus={meshcoreRuntime.meshcoreNodeStatus}
                                meshcoreStatusErrors={meshcoreRuntime.meshcoreStatusErrors}
                                meshcoreTraceResults={meshcoreRuntime.meshcoreTraceResults}
                                meshcorePingErrors={meshcoreRuntime.meshcorePingErrors}
                                meshcoreCanPingTrace={meshcoreRuntime.meshcoreCanPingTrace}
                                onRequestRepeaterStatus={meshcorePanelActions.requestRepeaterStatus}
                                onPing={meshcorePanelActions.traceRoute}
                                onDeleteRepeater={meshcorePanelActions.deleteNode}
                                isConnected={isOperational}
                                onRequestNeighbors={meshcorePanelActions.requestNeighbors}
                                meshcoreNeighbors={meshcoreRuntime.meshcoreNeighbors}
                                meshcoreNeighborErrors={meshcoreRuntime.meshcoreNeighborErrors}
                                onRequestTelemetry={meshcorePanelActions.requestTelemetry}
                                meshcoreTelemetry={meshcoreRuntime.meshcoreNodeTelemetry}
                                meshcoreTelemetryErrors={meshcoreRuntime.meshcoreTelemetryErrors}
                                onSelectRepeater={(node) => {
                                  setSelectedNodeId(node.node_id);
                                }}
                                onSendCliCommand={meshcorePanelActions.sendRepeaterCliCommand}
                                resolveCliHopsAway={
                                  meshcoreRuntime.repeaterAdminRouting.resolveHopsAway
                                }
                                meshcoreCliHistories={meshcoreRuntime.meshcoreCliHistories}
                                meshcoreCliErrors={meshcoreRuntime.meshcoreCliErrors}
                                onClearCliHistory={meshcorePanelActions.clearCliHistory}
                                onToggleFavorite={meshcorePanelActions.setNodeFavorited}
                                meshcoreRepeaterRpcPending={
                                  meshcoreRuntime.meshcoreRepeaterRpcPending
                                }
                                onOpenRoom={handleOpenRoom}
                                pendingFocusNodeId={pendingRepeaterFocusNodeId}
                                onPendingFocusConsumed={handleRepeaterFocusConsumed}
                              />
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                        {activePanelIndex === MODULES_PANEL_INDEX &&
                        !capabilities.modulesTabUsesRepeatersLabel ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              {configureNodeSelector}
                              <ModulePanel
                                configTarget={configTarget}
                                moduleConfigs={effectiveModuleConfigs}
                                liveModuleConfigs={effectiveLiveModuleConfigs}
                                channelConfigs={effectiveChannelConfigs}
                                meshBeacons={
                                  isRemoteConfigureTarget
                                    ? undefined
                                    : meshtasticRuntime.meshBeacons
                                }
                                getNodeName={meshtasticPanelActions.getNodeName}
                                loraConfig={effectiveLoraConfig}
                                onSetChannel={meshtasticPanelActions.setDeviceChannel}
                                onSetConfig={meshtasticPanelActions.setConfig}
                                onSetModuleConfig={meshtasticPanelActions.setModuleConfig}
                                onSetCannedMessages={meshtasticPanelActions.setCannedMessages}
                                onSetRingtone={meshtasticPanelActions.setRingtone}
                                ringtone={meshtasticRuntime.ringtone}
                                onCommit={meshtasticPanelActions.commitConfig}
                                isConnected={isOperational}
                                deviceNetwork={{
                                  hasWifi: meshtasticConnectionView.state.deviceHasWifi,
                                  hasEthernet: meshtasticConnectionView.state.deviceHasEthernet,
                                }}
                                storeForwardMessages={meshtasticRuntime.storeForwardMessages}
                                rangeTestPackets={meshtasticRuntime.rangeTestPackets}
                                serialMessages={meshtasticRuntime.serialMessages}
                                remoteHardwareMessages={meshtasticRuntime.remoteHardwareMessages}
                                ipTunnelMessages={
                                  isRemoteConfigureTarget
                                    ? undefined
                                    : meshtasticRuntime.ipTunnelMessages
                                }
                                audioMessages={
                                  isRemoteConfigureTarget
                                    ? undefined
                                    : meshtasticRuntime.audioMessages
                                }
                                simulatorPackets={
                                  isRemoteConfigureTarget
                                    ? undefined
                                    : meshtasticRuntime.simulatorPackets
                                }
                                privateMessages={
                                  isRemoteConfigureTarget
                                    ? undefined
                                    : meshtasticRuntime.privateMessages
                                }
                                pingResponses={
                                  isRemoteConfigureTarget
                                    ? undefined
                                    : meshtasticRuntime.pingResponses
                                }
                                hasAudio={capabilities.hasAudio}
                              />
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                      <div
                        id={`panel-${ADMIN_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), ADMIN_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== ADMIN_PANEL_INDEX}
                        className="h-full w-full min-w-0"
                      >
                        {activePanelIndex === ADMIN_PANEL_INDEX ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              {capabilities.hasReticulumAdminPanel ? (
                                <ReticulumAdminPanel
                                  connecting={reticulumConnectionView.state.status === 'connecting'}
                                  onStartStack={startReticulumStackManual}
                                />
                              ) : (
                                <AdminPanel
                                  configTarget={configTarget}
                                  capabilities={capabilities}
                                  isConnected={isOperational}
                                  onReboot={resolvePanelRebootHandler(
                                    capabilities,
                                    meshtasticPanelActions.reboot,
                                    meshcorePanelActions.reboot,
                                    async () => {},
                                  )}
                                  onShutdown={
                                    capabilities.hasShutdown
                                      ? meshtasticPanelActions.shutdown
                                      : async () => {}
                                  }
                                  onFactoryReset={
                                    capabilities.hasFactoryReset
                                      ? meshtasticPanelActions.factoryReset
                                      : async () => {}
                                  }
                                  onResetNodeDb={
                                    capabilities.hasNodeDbReset
                                      ? meshtasticPanelActions.resetNodeDb
                                      : async () => {}
                                  }
                                  onRebootOta={
                                    capabilities.hasNodeDbReset
                                      ? meshtasticPanelActions.rebootOta
                                      : undefined
                                  }
                                  onEnterDfu={
                                    capabilities.hasNodeDbReset
                                      ? meshtasticPanelActions.enterDfuMode
                                      : undefined
                                  }
                                  onFactoryResetConfig={
                                    capabilities.hasNodeDbReset
                                      ? meshtasticPanelActions.factoryResetConfig
                                      : undefined
                                  }
                                  firmwareFlashDevice={buildDetectedFlashDevice(protocol, {
                                    isConnected: isOperational,
                                    state: activeConnectionView.state,
                                    meshtasticHwModel: meshtasticUiNodes.get(
                                      meshtasticConnectionView.state.myNodeNum,
                                    )?.hw_model,
                                  })}
                                  protocol={protocol}
                                  onSetConfig={meshtasticPanelActions.setConfig}
                                  onCommit={meshtasticPanelActions.commitConfig}
                                  securityConfig={effectiveSecurityConfig}
                                  onExportPrivateKey={
                                    capabilities.hasCryptoOperations
                                      ? meshcorePanelActions.exportPrivateKey
                                      : undefined
                                  }
                                  onImportPrivateKey={
                                    capabilities.hasCryptoOperations
                                      ? meshcorePanelActions.importPrivateKey
                                      : undefined
                                  }
                                  localNodeNum={selectByProtocol(
                                    securityLocalNodeNumByProtocol,
                                    protocol,
                                  )}
                                  localNodeLabel={selectByProtocol(
                                    securityLocalNodeLabelByProtocol,
                                    protocol,
                                  )}
                                  meshcorePublicKey={meshcoreRuntime.selfInfo?.publicKey ?? null}
                                  meshcoreNodeId={selectByProtocol(
                                    securityMeshcoreNodeIdByProtocol,
                                    protocol,
                                  )}
                                  onExportDeviceBackup={
                                    protocol === 'meshcore'
                                      ? meshcorePanelActions.exportDeviceBackup
                                      : meshtasticPanelActions.exportDeviceBackup
                                  }
                                  onImportDeviceBackup={
                                    protocol === 'meshcore'
                                      ? meshcorePanelActions.importDeviceBackup
                                      : meshtasticPanelActions.importDeviceBackup
                                  }
                                />
                              )}
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                      <div
                        id={`panel-${FRIENDS_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), FRIENDS_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== FRIENDS_PANEL_INDEX}
                        className="h-full w-full min-w-0"
                      >
                        {activePanelIndex === FRIENDS_PANEL_INDEX ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              <FriendsPanel
                                protocol={protocol}
                                identityId={activeFriendsIdentityId}
                                nodes={nodesForUi}
                                messages={selectByProtocol(friendsMessagesByProtocol, protocol)}
                                ownNodeIds={selectByProtocol(friendsOwnNodeIdsByProtocol, protocol)}
                                persistedLastRead={
                                  protocol === 'meshtastic'
                                    ? getSanitizedMeshtasticChatLastRead(
                                        meshtasticUiMessages,
                                        meshtasticOwnNodeIdSet,
                                      )
                                    : protocol === 'meshcore'
                                      ? meshcoreChatLastRead
                                      : protocol === 'meshcom'
                                        ? getSanitizedMeshcomChatLastRead(
                                            meshcomUiMessages,
                                            meshcomOwnNodeIdSet,
                                          )
                                        : getSanitizedReticulumChatLastRead(
                                            reticulumUiMessages,
                                            reticulumOwnNodeIdSet,
                                          )
                                }
                                excludeDmPeer={
                                  protocol === 'meshcore'
                                    ? meshcoreChatUnreadDmOptions.excludeDmPeer
                                    : undefined
                                }
                                onOpenDm={handleOpenFriendDm}
                                onClearDmMessages={clearDmMessagesByProtocol[protocol]}
                                isActive={activePanelIndex === FRIENDS_PANEL_INDEX}
                              />
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                      <div
                        id={`panel-${ROOMS_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), ROOMS_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== ROOMS_PANEL_INDEX}
                        className="h-full w-full min-w-0"
                      >
                        {(activePanelIndex === ROOMS_PANEL_INDEX || roomsTabVisited) &&
                        enabledProtocols.includes('meshcore') &&
                        meshcoreCapabilities.hasRoomServersPanel ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              <div
                                className="h-full w-full min-w-0"
                                hidden={activePanelIndex !== ROOMS_PANEL_INDEX}
                              >
                                <RoomsPanel
                                  nodes={meshcoreUiNodes}
                                  messages={meshcoreUiMessages}
                                  myNodeNum={meshcoreRuntime.selfNodeId}
                                  isConnected={isMeshcoreOperational}
                                  connectionType={meshcoreConnectionView.state.connectionType}
                                  isActive={activePanelIndex === ROOMS_PANEL_INDEX}
                                  initialRoomTarget={pendingRoomTarget}
                                  selectedRoomId={roomsSelectedRoomId}
                                  onSelectedRoomIdChange={setRoomsSelectedRoomId}
                                  onInitialRoomConsumed={handleRoomTargetConsumed}
                                  onSyncRadioChats={meshcorePanelActions.syncRadioChats}
                                  onLoginRoom={meshcorePanelActions.loginRoom}
                                  onLoginAllSaved={meshcorePanelActions.loginAllSavedRooms}
                                  onLoginRoomWithSaved={meshcorePanelActions.loginRoomWithSaved}
                                  onCancelRoomLogin={meshcorePanelActions.cancelRoomLogin}
                                  onLeaveRoom={meshcorePanelActions.leaveRoom}
                                  onSendRoomPost={meshcorePanelActions.sendRoomPost}
                                  onSendRoomAdminCli={meshcorePanelActions.sendRoomAdminCliCommand}
                                  onOpenRepeaterOps={handleOpenRepeaterOps}
                                  onOpenRoomServers={handleOpenRoomServers}
                                  onMessageNode={handleMessageNode}
                                  onToggleFavorite={meshcorePanelActions.setNodeFavorited}
                                  scrollToTopRef={scrollToTopRoomsRef}
                                  outerScrollMetricsRootRef={mainViewportRef}
                                  compactMode={chatCompactMode}
                                  alwaysShowMessageActions={alwaysShowMessageActions}
                                  onOpenGlobalMessageSearch={openGlobalMessageSearch}
                                  identityId={meshcoreIdentityId ?? null}
                                />
                              </div>
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                      <div
                        id={`panel-${ROOM_SERVERS_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), ROOM_SERVERS_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== ROOM_SERVERS_PANEL_INDEX}
                        className="h-full w-full min-w-0"
                      >
                        {activePanelIndex === ROOM_SERVERS_PANEL_INDEX &&
                        capabilities.hasRoomServersPanel ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              <RoomServersPanel
                                nodes={meshcoreUiNodes}
                                messages={meshcoreUiMessages}
                                onOpenRoom={handleOpenRoom}
                                onToggleFavorite={meshcorePanelActions.setNodeFavorited}
                                isActive={activePanelIndex === ROOM_SERVERS_PANEL_INDEX}
                              />
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                      <div
                        id={`panel-${TELEMETRY_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), TELEMETRY_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== TELEMETRY_PANEL_INDEX}
                        className="w-full min-w-0"
                      >
                        {activePanelIndex === TELEMETRY_PANEL_INDEX ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              <TelemetryPanel
                                telemetry={activeTelemetry}
                                signalTelemetry={activeSignalTelemetry}
                                environmentTelemetry={activeEnvironmentTelemetry}
                                useFahrenheit={useFahrenheit}
                                onToggleFahrenheit={toggleFahrenheit}
                                onRefresh={panelActions.requestRefresh}
                                isConnected={isOperational}
                                capabilities={capabilities}
                                myNodeNum={activeConnectionView.state.myNodeNum}
                                nodesById={nodesForUi}
                                onRequestSensorTelemetry={
                                  capabilities.hasRepeaterStatus
                                    ? meshcorePanelActions.requestTelemetry
                                    : undefined
                                }
                                meshcorePacketStats={
                                  capabilities.hasRepeaterStatus
                                    ? meshcoreRuntime.meshcoreLocalStats
                                    : null
                                }
                              />
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                      <div
                        id={`panel-${SECURITY_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), SECURITY_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== SECURITY_PANEL_INDEX}
                        className="w-full min-w-0"
                      >
                        {activePanelIndex === SECURITY_PANEL_INDEX ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              {configureNodeSelector}
                              <SecurityPanel
                                configTarget={configTarget}
                                onSetConfig={
                                  capabilities.hasSecurityPanel
                                    ? meshcorePanelActions.setConfig
                                    : meshtasticPanelActions.setConfig
                                }
                                onCommit={
                                  capabilities.hasSecurityPanel
                                    ? meshcorePanelActions.commitConfig
                                    : meshtasticPanelActions.commitConfig
                                }
                                isConnected={isOperational}
                                securityConfig={effectiveSecurityConfig}
                                protocol={protocol}
                                meshcorePublicKey={meshcoreRuntime.selfInfo?.publicKey ?? null}
                                onSignData={
                                  capabilities.hasCryptoOperations
                                    ? meshcorePanelActions.signData
                                    : undefined
                                }
                                onExportPrivateKey={
                                  capabilities.hasCryptoOperations
                                    ? meshcorePanelActions.exportPrivateKey
                                    : undefined
                                }
                                onImportPrivateKey={
                                  capabilities.hasCryptoOperations
                                    ? meshcorePanelActions.importPrivateKey
                                    : undefined
                                }
                              />
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                      <div
                        id={`panel-${TAK_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), TAK_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== TAK_PANEL_INDEX}
                        className="w-full min-w-0"
                      >
                        {activePanelIndex === TAK_PANEL_INDEX ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              <TakServerPanel
                                atakMessages={
                                  capabilities.hasAtakPlugin
                                    ? meshtasticRuntime.atakMessages
                                    : undefined
                                }
                                capabilities={capabilities}
                                meshtasticIdentityId={meshtasticIdentityId}
                                meshcoreIdentityId={meshcoreIdentityId}
                                reticulumIdentityId={reticulumIdentityId}
                              />
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                      <div
                        id={`panel-${SCHEDULED_BROADCASTS_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), SCHEDULED_BROADCASTS_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== SCHEDULED_BROADCASTS_PANEL_INDEX}
                        className="h-full w-full min-w-0"
                      >
                        {activePanelIndex === SCHEDULED_BROADCASTS_PANEL_INDEX ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              <ScheduledBroadcastsPanel />
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                      <div
                        id={`panel-${TEAM_CONTACTS_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), TEAM_CONTACTS_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== TEAM_CONTACTS_PANEL_INDEX}
                        className="h-full w-full min-w-0"
                      >
                        {activePanelIndex === TEAM_CONTACTS_PANEL_INDEX ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              <TeamContactsPanel
                                messagesByProtocol={uiMessagesByProtocol}
                                onOpenChat={openChatFromNotification}
                                onSendDm={handleTeamRosterSendDm}
                              />
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                      <div
                        id={`panel-${TEAM_ROSTER_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), TEAM_ROSTER_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== TEAM_ROSTER_PANEL_INDEX}
                        className="h-full w-full min-w-0"
                      >
                        {activePanelIndex === TEAM_ROSTER_PANEL_INDEX ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              <TeamRosterPanel
                                messagesByProtocol={uiMessagesByProtocol}
                                onOpenChat={openChatFromNotification}
                                onSendDm={handleTeamRosterSendDm}
                              />
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                      <div
                        id={`panel-${INCIDENT_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), INCIDENT_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== INCIDENT_PANEL_INDEX}
                        className="h-full w-full min-w-0"
                      >
                        {activePanelIndex === INCIDENT_PANEL_INDEX ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              <IncidentPanel
                                onAck={handleIncidentAck}
                                onResolve={handleIncidentResolve}
                                ownSenderIds={incidentOwnSenderIds}
                              />
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                      <div
                        id={`panel-${TERMINAL_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), TERMINAL_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== TERMINAL_PANEL_INDEX}
                        className="w-full min-w-0"
                      >
                        {capabilities.hasCompanionCli ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              <div className="p-4">
                                <MeshCoreTerminal
                                  key={meshcoreIdentityId ?? 'meshcore-terminal'}
                                  cli={meshcorePanelActions.companionCli}
                                  disabled={!isConnectedOrOperational}
                                  active={activePanelIndex === TERMINAL_PANEL_INDEX}
                                  selfName={meshcoreRuntime.selfInfo?.name}
                                  firmwareVersion={meshcoreConnectionView.state.firmwareVersion}
                                />
                              </div>
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                      <div
                        id={`panel-${APP_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), APP_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== APP_PANEL_INDEX}
                        className="w-full min-w-0"
                      >
                        {(activePanelIndex === APP_PANEL_INDEX || appTabVisited) && (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              <div
                                className="h-full w-full min-w-0"
                                hidden={activePanelIndex !== APP_PANEL_INDEX}
                              >
                                <AppPanel
                                  protocol={protocol}
                                  isActive={activePanelIndex === APP_PANEL_INDEX}
                                  logPanelVisible={logPanelVisible}
                                  onLogPanelVisibleChange={handleLogPanelVisibleChange}
                                  nodeCount={nodesForUi.size}
                                  myNodeNum={activeRuntime.state.myNodeNum}
                                  messageCount={activeMessageCount}
                                  channels={activeChannelPills}
                                  onLocationFilterChange={handleLocationFilterChange}
                                  ourPosition={activeOurPosition}
                                  onRefreshGps={
                                    protocol === 'meshtastic'
                                      ? meshtasticPanelActions.refreshOurPosition
                                      : protocol === 'meshcore'
                                        ? meshcorePanelActions.refreshOurPosition
                                        : protocol === 'meshcom'
                                          ? meshcomPanelActions.refreshOurPosition
                                          : undefined
                                  }
                                  onLocationChanged={refreshActiveOurPosition}
                                  gpsLoading={activeRuntime.gpsLoading}
                                  onGpsIntervalChange={asGpsIntervalChange(
                                    activeRuntime.updateGpsInterval,
                                  )}
                                  onNodesPruned={refreshNodesFromDb}
                                  onMessagesPruned={refreshMessagesFromDb}
                                  onClearMeshcoreRepeaters={
                                    capabilities.modulesTabUsesRepeatersLabel
                                      ? meshcorePanelActions.clearAllRepeaters
                                      : undefined
                                  }
                                  onClearMeshcoreRooms={
                                    capabilities.hasRoomServersPanel
                                      ? meshcorePanelActions.clearAllRooms
                                      : undefined
                                  }
                                  onAutoFloodAdvertIntervalChange={setAutoFloodAdvertIntervalHours}
                                  onAutoFloodAdvertTypeChange={setAutoFloodAdvertType}
                                  onChatCompactModeChange={handleChatCompactModeChange}
                                  onAlwaysShowMessageActionsChange={
                                    handleAlwaysShowMessageActionsChange
                                  }
                                  onHiddenProtocolsChange={handleHiddenProtocolsChange}
                                  reticulumIdentityId={reticulumIdentityId}
                                  reticulumSidecarReady={
                                    reticulumRuntime.state.status !== 'disconnected'
                                  }
                                  isLicensed={
                                    asRadioDeviceOwner(activeRuntime.deviceOwner)?.isLicensed ===
                                    true
                                  }
                                  resolveShareLocation={selectByProtocol(
                                    chatShareLocationByProtocol,
                                    protocol,
                                  )}
                                />
                                <RetryableLazy
                                  loader={loadAppAboutSection}
                                  fallback={null}
                                  errorVariant="strip"
                                >
                                  {(AppAboutSection) => <AppAboutSection />}
                                </RetryableLazy>
                              </div>
                            </Suspense>
                          </ErrorBoundary>
                        )}
                      </div>
                      <div
                        id={`panel-${DIAGNOSTICS_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), DIAGNOSTICS_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== DIAGNOSTICS_PANEL_INDEX}
                        className="w-full min-w-0"
                      >
                        {activePanelIndex === DIAGNOSTICS_PANEL_INDEX ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              <DiagnosticsPanel
                                nodes={nodesForDiagnostics}
                                meshcoreNodes={meshcoreUiNodes}
                                myNodeNum={asNumericNodeId(activeRuntime.selfNodeId)}
                                meshtasticListenerNodeId={
                                  meshtasticRuntime.state.myNodeNum > 0
                                    ? meshtasticRuntime.state.myNodeNum
                                    : meshtasticRuntime.selfNodeId
                                }
                                onTraceRoute={
                                  capabilities.prefersDeviceOwnerLongNameInHeader
                                    ? meshcorePanelActions.traceRoute
                                    : capabilities.hasChannelConfig
                                      ? async (nodeNum: number) => {
                                          await latest_meshtasticPanelActionsRef.current.traceRoute(
                                            nodeNum,
                                          );
                                          return undefined;
                                        }
                                      : () => Promise.resolve(undefined)
                                }
                                isConnected={isOperational}
                                traceRouteResults={activeTraceRouteResults}
                                getFullNodeLabel={panelActions.getFullNodeLabel}
                                ourPosition={activeOurPosition}
                                onLocationChanged={refreshActiveOurPosition}
                                onNodeClick={(node) => {
                                  setSelectedNodeId(node.node_id);
                                }}
                                capabilities={capabilities}
                                protocol={protocol}
                                onNavigateToReticulumConnection={
                                  protocol === 'reticulum'
                                    ? handleNavigateToReticulumConnection
                                    : undefined
                                }
                                onRefreshReticulumDiagnostics={
                                  protocol === 'reticulum'
                                    ? handleRefreshReticulumDiagnostics
                                    : undefined
                                }
                              />
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                      <div
                        id={`panel-${STATS_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), STATS_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== STATS_PANEL_INDEX}
                        className="w-full min-w-0"
                      >
                        {activePanelIndex === STATS_PANEL_INDEX && capabilities.hasRawPacketLog ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              <div className="p-4">
                                {protocol === 'reticulum' ? (
                                  <PacketDistributionPanel
                                    variant="reticulum"
                                    packets={
                                      reticulumRuntime.rawPackets as ReticulumRawPacketEntry[]
                                    }
                                    getNodeLabel={rawPacketGetNodeLabel}
                                  />
                                ) : protocol === 'meshcom' ? (
                                  <PacketDistributionPanel
                                    variant="meshcom"
                                    packets={meshcomRuntime.rawPackets as MeshcomRawPacketEntry[]}
                                    getNodeLabel={rawPacketGetNodeLabel}
                                  />
                                ) : capabilities.modulesTabUsesRepeatersLabel ? (
                                  <PacketDistributionPanel
                                    variant="meshcore"
                                    packets={meshcoreRuntime.rawPackets}
                                    getNodeLabel={rawPacketGetNodeLabel}
                                  />
                                ) : (
                                  <PacketDistributionPanel
                                    variant="meshtastic"
                                    packets={meshtasticRuntime.rawPackets}
                                    getNodeLabel={rawPacketGetNodeLabel}
                                  />
                                )}
                                {protocol === 'meshcore' && (
                                  <MeshcoreObservationAnalytics
                                    packets={meshcoreRuntime.rawPackets}
                                    nodes={nodesForUi}
                                    ourPosition={
                                      activeOurPosition
                                        ? { lat: activeOurPosition.lat, lon: activeOurPosition.lon }
                                        : null
                                    }
                                  />
                                )}
                                {capabilities.hasRfStats &&
                                  !capabilities.modulesTabUsesRepeatersLabel && (
                                    <ChannelUtilizationChart nodes={nodesForUi} />
                                  )}
                                <MessageStatsCharts
                                  messages={selectByProtocol(uiMessagesByProtocol, protocol)}
                                  channels={chatChannels}
                                />
                              </div>
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                      <div
                        id={`panel-${SNIFFER_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), SNIFFER_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== SNIFFER_PANEL_INDEX}
                        className="h-full w-full min-w-0"
                        style={{ height: 'calc(100vh - 140px)' }}
                      >
                        {activePanelIndex === SNIFFER_PANEL_INDEX &&
                        capabilities.hasRawPacketLog ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              <div className="flex h-full min-h-0 flex-col">
                                {protocol === 'reticulum' ? (
                                  <RawPacketLogPanel
                                    variant="reticulum"
                                    packets={
                                      reticulumRuntime.rawPackets as ReticulumRawPacketEntry[]
                                    }
                                    onClear={() => {
                                      void latest_reticulumPanelActionsRef.current.clearRawPackets?.();
                                    }}
                                    getNodeLabel={rawPacketGetNodeLabel}
                                  />
                                ) : protocol === 'meshcom' ? (
                                  <RawPacketLogPanel
                                    variant="meshcom"
                                    packets={meshcomRuntime.rawPackets as MeshcomRawPacketEntry[]}
                                    onClear={() => {
                                      void latest_meshcomRuntimeRef.current.clearRawPackets?.();
                                    }}
                                    getNodeLabel={rawPacketGetNodeLabel}
                                    onNodeClick={setSelectedNodeId}
                                  />
                                ) : capabilities.modulesTabUsesRepeatersLabel ? (
                                  <RawPacketLogPanel
                                    variant="meshcore"
                                    packets={meshcoreRuntime.rawPackets}
                                    onClear={meshcorePanelActions.clearRawPackets}
                                    getNodeLabel={rawPacketGetNodeLabel}
                                    getNodeHwModel={rawPacketGetNodeHwModel}
                                    pubKeyByNodeId={meshcoreSnifferPubKeyByNodeId}
                                    pathCandidates={meshcoreSnifferPathCandidates}
                                    onNodeClick={setSelectedNodeId}
                                    onPing={meshcorePanelActions.traceRoute}
                                    floodScopeHashtag={meshcoreFloodScopeHashtag}
                                  />
                                ) : (
                                  <RawPacketLogPanel
                                    variant="meshtastic"
                                    packets={meshtasticRuntime.rawPackets}
                                    onClear={meshtasticPanelActions.clearRawPackets}
                                    getNodeLabel={rawPacketGetNodeLabel}
                                    onNodeClick={setSelectedNodeId}
                                  />
                                )}
                              </div>
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                      <div
                        id={`panel-${CHANNEL_DATA_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), CHANNEL_DATA_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== CHANNEL_DATA_PANEL_INDEX}
                        className="h-full w-full min-w-0"
                        style={{ height: 'calc(100vh - 140px)' }}
                      >
                        {activePanelIndex === CHANNEL_DATA_PANEL_INDEX &&
                        capabilities.hasChannelData ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              <MeshcoreChannelDataPanel identityId={meshcoreIdentityId ?? null} />
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                      <div
                        id={`panel-${RF_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), RF_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== RF_PANEL_INDEX}
                        className="w-full min-w-0"
                      >
                        {activePanelIndex === RF_PANEL_INDEX ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              <RFHistogramsPanel
                                nodes={nodesForUi}
                                myNodeId={activeSelfNodeNum}
                                protocol={protocol}
                              />
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                      <div
                        id={`panel-${GRAPH_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), GRAPH_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== GRAPH_PANEL_INDEX}
                        className="w-full min-w-0"
                        style={{ height: 'calc(100vh - 140px)' }}
                      >
                        {activePanelIndex === GRAPH_PANEL_INDEX &&
                        (capabilities.hasNeighborInfo ||
                          capabilities.nodeListTabUsesContactsLabel) ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              <PeerGraphPanel
                                nodes={nodesForUi}
                                myNodeId={activeSelfNodeNum}
                                hopLimitMax={capabilities.hopLimitRange[1]}
                                protocol={protocol}
                                onNodeClick={setSelectedNodeId}
                              />
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                      <div
                        id={`panel-${TOPOLOGY_PANEL_INDEX}`}
                        role="tabpanel"
                        aria-labelledby={`tab-${Math.max(0, findFilteredTabIndexForPanel(selectByProtocol(tabsByProtocol, protocol), TOPOLOGY_PANEL_INDEX))}`}
                        hidden={activePanelIndex !== TOPOLOGY_PANEL_INDEX}
                        className="h-full w-full min-w-0"
                        style={{ height: 'calc(100vh - 140px)' }}
                      >
                        {activePanelIndex === TOPOLOGY_PANEL_INDEX &&
                        capabilities.hasReticulumTopologyPanel ? (
                          <ErrorBoundary>
                            <Suspense fallback={<PanelSkeleton />}>
                              <ReticulumTopologyPanel onPeerClick={setSelectedPeerHash} />
                            </Suspense>
                          </ErrorBoundary>
                        ) : null}
                      </div>
                    </ErrorBoundary>
                  </div>
                </div>
              </div>

              {showMainScrollTop &&
                !modalCoversScrollTop &&
                activePanelIndex !== 1 &&
                activePanelIndex !== ROOMS_PANEL_INDEX && (
                  <button
                    type="button"
                    onClick={scrollMainToTop}
                    className={`bg-brand-green text-app-bg shadow-level-3 fixed bottom-[calc(var(--shell-bottom-chrome,0px)+1rem)] z-20 rounded-full px-3 py-2 text-xs font-semibold transition-colors hover:brightness-110 md:bottom-12 ${
                      logPanelVisible ? 'right-6 lg:right-[29.5rem]' : 'right-6 md:right-28'
                    }`}
                    title={t('aria.backToTop')}
                    aria-label={t('aria.backToTop')}
                  >
                    {t('app.scrollToTop')}
                  </button>
                )}
            </main>
          </div>
        </div>

        <StatusBar
          liveStatus={deviceStatusText}
          stats={t('app.footerStats', {
            nodeCount: footerNodeCount,
            nodeLabel: nodeCountLabel,
            count: activeMessageCount,
          })}
          update={
            <UpdateStatusIndicator
              updateState={updateState}
              onCheck={() => {
                void window.electronAPI.update.check().catch((e: unknown) => {
                  console.warn('mcL0355 [App] update check failed ' + errLikeToLogString(e));
                  setUpdateState((s) => ({ ...s, phase: 'error' }));
                });
              }}
              onDownload={() => {
                void window.electronAPI.update.download().catch((e: unknown) => {
                  console.warn('mcL0356 [App] update download failed ' + errLikeToLogString(e));
                  setUpdateState((s) => ({
                    ...s,
                    phase: 'error',
                    errorMessage: errLikeToLogString(e),
                  }));
                });
              }}
              onInstall={() => {
                runUpdateAction(
                  () => window.electronAPI.update.install(),
                  setUpdateState,
                  'update install',
                );
              }}
              onViewRelease={() => {
                void window.electronAPI.update
                  .openReleases(updateState.releaseUrl)
                  .catch((e: unknown) => {
                    console.warn('mcL0357 [App] open release failed ' + errLikeToLogString(e));
                    setUpdateState((s) => ({
                      ...s,
                      phase: 'error',
                      errorMessage: errLikeToLogString(e),
                    }));
                  });
              }}
            />
          }
        >
          <StatusBarButton
            icon={
              activeConnectionView.state.status === 'connecting' ? (
                <ConnectIcon
                  animated
                  className={`h-3.5 w-3.5 ${headerIconClass('warn')}`}
                  size={14}
                  aria-hidden="true"
                />
              ) : (
                <span
                  aria-hidden="true"
                  className={`h-2 w-2 shrink-0 rounded-full ${headerDotClass(deviceVariant)}`}
                />
              )
            }
            ariaLabel={radioStatusAria}
            textClass={headerTextClass(deviceVariant)}
            onClick={() => {
              openSlotPanel('Connection');
            }}
          >
            {radioStatusText}
          </StatusBarButton>
          {capabilities.hasMqttConnectionPanel && (
            <StatusBarButton
              icon={<HeaderMqttGlobeIcon variant={mqttVariant} />}
              ariaLabel={mqttStatusLabel}
              textClass={headerTextClass(mqttVariant)}
              onClick={() => {
                openSlotPanel('Connection');
              }}
            >
              {mqttStatusLabel}
            </StatusBarButton>
          )}
          {capabilities.hasTakPanel && (
            <StatusBarButton
              icon={<TakStatusIcon variant={takVariant} />}
              ariaLabel={takStatusAriaLabel}
              textClass={headerTextClass(takVariant)}
              onClick={() => {
                openSlotPanel('TAK');
              }}
            >
              {takStatusLabel}
            </StatusBarButton>
          )}
          {localApiStatus.enabled ? (
            <StatusBarButton
              icon={<LocalApiStatusIcon variant={localApiVariant} />}
              ariaLabel={localApiStatusAria}
              textClass={headerTextClass(localApiVariant)}
              onClick={() => {
                requestOpenSetting({ slot: 'App', id: 'app.localApi.enabled' });
              }}
            >
              {localApiStatusLabel}
            </StatusBarButton>
          ) : null}
          {/* Queue status badge: absolute thresholds for LoRa; ratio for Reticulum */}
          {queueShowBadge && activeQueue && (
            <HelpTooltip text={queueTooltipText} className="shrink-0 px-1">
              <div
                aria-label={t('app.queueBadge', {
                  used: queueUsed,
                  max: activeQueue.maxlen,
                })}
                className={`text-label flex h-5 shrink-0 items-center rounded px-1.5 font-medium ${queueColorClass}`}
              >
                {t('app.queueBadge', { used: queueUsed, max: activeQueue.maxlen })}
              </div>
            </HelpTooltip>
          )}
          {showMeshcoreWaitingMessagesIndicator && (
            <MeshcoreWaitingMessagesHeaderIndicator
              waitingMessagesCount={meshcoreWaitingMessagesInput.waitingMessagesCount}
              waitingMessagesSyncActive={meshcoreWaitingMessagesInput.waitingMessagesSyncActive}
              waitingMessagesSyncProgress={meshcoreWaitingMessagesInput.waitingMessagesSyncProgress}
              waitingMessagesSilentDrainActive={
                meshcoreWaitingMessagesInput.waitingMessagesSilentDrainActive
              }
              waitingMessagesDrainDeferred={
                meshcoreWaitingMessagesInput.waitingMessagesDrainDeferred
              }
              connectionType={meshcoreWaitingMessagesInput.connectionType}
              onSync={() => void handleMeshcoreSyncWaitingMessages()}
            />
          )}
          {reticulumTxBuffering && (
            <ReticulumTxBufferingHeaderIndicator
              buffering
              interfaceName={reticulumQueueIfaceName || null}
            />
          )}
        </StatusBar>
        {shellCompact && (
          <BottomNav
            sections={navSections}
            activeSectionId={activeNavSection?.id}
            badgeCounts={navBadgeCounts}
            deviceAttention={deviceAttention}
            deviceFirmwareUpdate={deviceFirmwareUpdate}
            onSectionSelect={handleNavSectionSelect}
            moreOpen={launcherOpen}
            onMore={toggleLauncher}
          />
        )}
      </div>

      {launcherOpen && (
        <RetryableLazy
          loader={loadPanelLauncher}
          fallback={<DialogLazyFallback onDismiss={closeLauncher} />}
        >
          {(PanelLauncher) => (
            <PanelLauncher
              sections={navSections}
              badgeCounts={navBadgeCounts}
              pins={launcherPins}
              platform={platform}
              onTogglePin={handleToggleLauncherPin}
              onOpenTab={openTabFromLauncher}
              onClose={closeLauncher}
              variant={shellCompact ? 'sheet' : 'dialog'}
              channels={tabSlotIds.includes('Chat') ? launcherChannels : undefined}
              contacts={tabSlotIds.includes('Nodes') ? launcherContacts : undefined}
              contactsLabel={displayTabLabels[tabSlotIds.indexOf('Nodes')]}
              onOpenChannel={(index) => {
                if (protocol === 'meshcom' && index > 0) {
                  addMeshcomGrcLocalChannel(index);
                }
                setPendingChannelTarget({ protocol, channel: index });
                openTabFromLauncher(tabSlotIds.indexOf('Chat'));
              }}
              onOpenContact={(id) => {
                openTabFromLauncher(tabSlotIds.indexOf('Nodes'));
                if (capabilities.hasReticulumPeersList) selectPeerFrom('list', id);
                else selectNodeFrom('list', Number(id));
              }}
              settings={launcherSnapshot.settings}
              onOpenSetting={openSettingFromLauncher}
              mapModes={launcherMapModes.length > 0 ? launcherMapModes : undefined}
              onOpenMapMode={launcherMapModes.length > 0 ? openMapModeFromLauncher : undefined}
              scanControl={
                <GlobalScanQrControl
                  importMeshcoreContactFromQr={
                    capabilities.hasContactImportExport
                      ? latest_meshcorePanelActionsRef.current.importContactFromQr
                      : undefined
                  }
                  onHandled={closeLauncher}
                />
              }
              header={
                shellCompact && enabledProtocols.length > 1 ? (
                  <ProtocolSwitcher
                    orientation="horizontal"
                    protocol={protocol}
                    followPendingSelection
                    protocols={enabledProtocols}
                    unreadByProtocol={protocolSwitcherUnreadByProtocol}
                    attentionByProtocol={attentionByProtocol}
                    firmwareUpdateByProtocol={firmwareUpdateByProtocol}
                    onProtocolChange={handleProtocolChange}
                  />
                ) : undefined
              }
            />
          )}
        </RetryableLazy>
      )}

      {troubleshootOpen ? (
        <RetryableLazy
          loader={loadTroubleshootOverlay}
          fallback={
            <DialogLazyFallback
              onDismiss={() => {
                closeTroubleshoot();
              }}
            />
          }
        >
          {(TroubleshootOverlay) => <TroubleshootOverlay />}
        </RetryableLazy>
      ) : null}

      {logPanelVisible && (
        <Suspense
          fallback={
            <DialogLazyFallback
              onDismiss={() => {
                setLogPanelVisible(false);
              }}
            />
          }
        >
          <LogPanel
            protocol={protocol}
            deviceLogs={selectByProtocol(deviceLogsByProtocol, protocol)}
            variant="overlay"
            onClose={() => {
              setLogPanelVisible(false);
              try {
                localStorage.setItem(LOG_PANEL_VISIBLE_KEY, 'false');
              } catch (e) {
                console.debug('[App] persist logPanelVisible ' + errLikeToLogString(e));
              }
            }}
          />
        </Suspense>
      )}

      {/* Contact Groups Modal */}
      {showGroupsModal && capabilities.hasUserManagedContactGroups && (
        <Suspense
          fallback={
            <DialogLazyFallback
              onDismiss={() => {
                setShowGroupsModal(false);
              }}
            />
          }
        >
          <ContactGroupsModal
            groups={contactGroups.groups}
            contacts={nodesForUi}
            selfNodeId={selectByProtocol(selfNodeIdByProtocol, protocol)}
            protocol={protocol}
            onClose={() => {
              setShowGroupsModal(false);
            }}
            onCreate={contactGroups.createGroup}
            onRename={contactGroups.updateGroup}
            onDelete={contactGroups.deleteGroup}
            onAddMember={contactGroups.addMember}
            onRemoveMember={contactGroups.removeMember}
            onLoadMembers={contactGroups.loadMembers}
            memberIds={contactGroups.managerMemberIds}
          />
        </Suspense>
      )}

      {/* Node Detail Modal — rendered outside main for proper z-indexing */}
      {nodeDetailModalOpen && renderNodeDetail('modal')}

      {peerDetailModalOpen && renderPeerDetail('modal')}

      {/* Meshtastic-only: renders nothing unless a key-verification handshake is active. */}
      <RetryableLazy loader={loadKeyVerificationDialog} fallback={null} errorVariant="strip">
        {(KeyVerificationDialog) => <KeyVerificationDialog />}
      </RetryableLazy>

      {globalMessageSearchOpen ? (
        <RetryableLazy
          loader={loadGlobalMessageSearchDialog}
          fallback={
            <DialogLazyFallback
              onDismiss={() => {
                setGlobalMessageSearchOpen(false);
              }}
            />
          }
        >
          {(GlobalMessageSearchDialog) => (
            <GlobalMessageSearchDialog
              open
              onClose={() => {
                setGlobalMessageSearchOpen(false);
              }}
              enabledProtocols={enabledProtocols}
              meshtasticIdentityId={meshtasticIdentityId}
              meshcoreIdentityId={meshcoreIdentityId}
              reticulumIdentityId={reticulumIdentityId}
              meshcomIdentityId={meshcomPersistId}
              ownNodeIdsByProtocol={ownNodeIdsByProtocol}
              ownReticulumHashes={ownReticulumHashes}
              onSelectHit={handleGlobalMessageSearchHit}
              onOpenInbox={() => {
                setGlobalMessageSearchOpen(false);
                setUnifiedInboxOpen(true);
              }}
            />
          )}
        </RetryableLazy>
      ) : null}

      {unifiedInboxOpen ? (
        <RetryableLazy
          loader={loadUnifiedInboxDialog}
          fallback={
            <DialogLazyFallback
              onDismiss={() => {
                setUnifiedInboxOpen(false);
              }}
            />
          }
        >
          {(UnifiedInboxDialog) => (
            <UnifiedInboxDialog
              open
              onClose={() => {
                setUnifiedInboxOpen(false);
              }}
              enabledProtocols={enabledProtocols}
              messagesByProtocol={latest_uiMessagesByProtocolRef.current}
              ownNodeIdsByProtocol={ownNodeIdsByProtocol}
              ownReticulumHashes={ownReticulumHashes}
              reticulumIdentityId={reticulumIdentityId}
              onSelectItem={handleGlobalMessageSearchHit}
            />
          )}
        </RetryableLazy>
      ) : null}
    </>
  );
}

// ─── Connection Status Banner ─────────────────────────────────────
function ConnectionBanner({
  status,
  connectionLoss,
  serialNeedsReselect,
  connectionType,
  reconnectAttempt,
  plannedReboot,
  onReconnect,
}: {
  status: string;
  connectionLoss?: boolean;
  serialNeedsReselect?: boolean;
  connectionType?: string | null;
  reconnectAttempt?: number;
  plannedReboot?: boolean;
  onReconnect: () => void;
}) {
  const { t } = useTranslation();

  if (
    status === 'disconnected' &&
    connectionLoss &&
    serialNeedsReselect &&
    connectionType === 'serial'
  ) {
    return (
      <div
        role="region"
        aria-label={t('connectionBanner.statusRegion')}
        className="flex items-center justify-between border-b border-red-700 bg-red-900/80 px-4 py-2"
      >
        <div className="flex items-center gap-2">
          <TriangleAlert aria-hidden className="h-4 w-4 shrink-0 text-red-400" />
          <span className="text-sm text-red-200">{t('connectionBanner.serialReselect')}</span>
        </div>
        <button
          type="button"
          onClick={onReconnect}
          aria-label={t('connectionBanner.serialReselectAction')}
          className="text-sm font-medium text-red-300 underline hover:text-red-100"
        >
          {t('connectionBanner.serialReselectAction')}
        </button>
      </div>
    );
  }

  if (status === 'disconnected' && connectionLoss) {
    return (
      <div
        role="region"
        aria-label={t('connectionBanner.statusRegion')}
        className="flex items-center justify-between border-b border-red-700 bg-red-900/80 px-4 py-2"
      >
        <div className="flex items-center gap-2">
          <TriangleAlert aria-hidden className="h-4 w-4 shrink-0 text-red-400" />
          <span className="text-sm text-red-200">{t('connectionBanner.disconnectedLoss')}</span>
        </div>
        <button
          type="button"
          onClick={onReconnect}
          aria-label={t('connectionBanner.reconnect')}
          className="text-sm font-medium text-red-300 underline hover:text-red-100"
        >
          {t('connectionBanner.reconnect')}
        </button>
      </div>
    );
  }

  if (status === 'stale') {
    return (
      <div
        role="region"
        aria-label={t('connectionBanner.statusRegion')}
        className="flex items-center justify-between border-b border-orange-700 bg-orange-900/80 px-4 py-2"
      >
        <div className="flex items-center gap-2">
          <TriangleAlert aria-hidden className="h-4 w-4 shrink-0 text-orange-400" />
          <span className="text-sm text-orange-200">{t('connectionBanner.staleLoss')}</span>
        </div>
        <button
          type="button"
          onClick={onReconnect}
          aria-label={t('connectionBanner.reconnect')}
          className="text-sm font-medium text-orange-300 underline hover:text-orange-100"
        >
          {t('connectionBanner.reconnect')}
        </button>
      </div>
    );
  }

  if (status === 'reconnecting') {
    return (
      <div
        role="region"
        aria-label={t('connectionBanner.statusRegion')}
        className="flex items-center gap-2 border-b border-orange-700 bg-orange-900/80 px-4 py-2"
      >
        <span aria-hidden className="inline-block animate-spin text-orange-200">
          ⟳
        </span>
        <span className="text-sm text-orange-200">
          {t(
            plannedReboot
              ? 'connectionBanner.rebootingReconnectAttempt'
              : 'connectionBanner.reconnectingAttempt',
            {
              attempt: reconnectAttempt ?? 1,
              max: reconnectBannerMaxAttempts(connectionType),
            },
          )}
        </span>
      </div>
    );
  }

  return null;
}
