import type { MeshProtocol } from '@/shared/meshProtocol';
import { MS_PER_DAY, MS_PER_HOUR } from '@/shared/timeConstants';

import type { BuiltinContactGroupFilterId } from '../contactGroupFilterIds';
import { MESHCORE_BUILTIN_CONTACT_TYPE_CHAT } from '../meshcoreContactGroupUtils';

/**
 * What a received message's packet records about the nodes that relayed it (Chat hop pill
 * tooltip): every repeater hash (MeshCore flood path), only the last relay's low byte
 * (Meshtastic `relay_node`), or nothing beyond the hop count (Reticulum).
 */
export type MessageRouteDetail = 'floodPath' | 'lastRelay' | 'none';

/**
 * Protocol-agnostic capability descriptor. Each radio protocol adapter exposes
 * one of these so UI and diagnostic engines can branch on features rather than
 * on protocol name strings.
 */
export interface ProtocolCapabilities {
  protocol: MeshProtocol;
  /**
   * Max `[i/N]` chunks the composer may emit per outbound text send.
   * MeshCore is 1 (single-packet; no multi-split). Meshtastic/Reticulum use 9
   * (keep in sync with `MAX_CHUNKS` in `chatComposerLimits.ts`).
   */
  composerMaxChunks: number;
  /** Whether hops_away is populated for peers (Meshtastic / MeshCore: true; Reticulum: false) */
  hasHopCount: boolean;
  /** [min, max] valid hop limit for this protocol */
  hopLimitRange: [number, number];
  /** Whether MQTT hybrid / MQTT-only nodes can appear in the node list */
  hasMqttHybrid: boolean;
  /** Whether the Connection panel exposes MQTT connect/disconnect UI and header status */
  hasMqttConnectionPanel: boolean;
  /** Whether the app can act as an MQTT observer for this protocol's packet analyzers */
  hasMqttObserver: boolean;
  /** Whether environment sensor telemetry (temp, humidity, pressure, IAQ) is available */
  hasEnvironmentTelemetry: boolean;
  /** Whether LocalStats RF diagnostics (channel_utilization, air_util_tx, rx_bad, rx_dupe) are available */
  hasRfStats: boolean;
  /** Whether neighbor info packets are available */
  hasNeighborInfo: boolean;
  /** Whether channel / modem config can be read and written */
  hasChannelConfig: boolean;
  /** Whether named modem presets are supported */
  hasModemPresets: boolean;
  /** Whether trace route is available */
  hasTraceRoute: boolean;
  /** Whether per-hop SNR from tracePath is available (MeshCore unique strength) */
  hasPerHopSnr: boolean;
  /**
   * Whether GPS+hop distance heuristics (hop_goblin, close-in bad_route warning) apply.
   * Meshtastic: true. MeshCore: false — multi-hop nearby contacts are poorly connected /
   * repeater-mediated, not Meshtastic-style critical over-hopping.
   */
  hasDistanceBasedHopAnomalies: boolean;
  /** Whether battery level / voltage telemetry is available */
  hasBatteryTelemetry: boolean;
  /** Whether repeater status (noise floor, air time, packet counts) is available */
  hasRepeaterStatus: boolean;
  /** Whether on-demand node status queries are supported */
  hasOnDemandNodeStatus: boolean;
  /** Whether Bluetooth config (enabled toggle, PIN) is available */
  hasBluetoothConfig: boolean;
  /** Whether device role selector is available */
  hasDeviceRoleConfig: boolean;
  /** Whether display config (screen on duration, units) is available */
  hasDisplayConfig: boolean;
  /** Whether power config (sleep timers, battery shutdown) is available */
  hasPowerConfig: boolean;
  /** Whether WiFi / Ethernet network config is available */
  hasWifiConfig: boolean;
  /** User-defined contact groups + built-in filters on the Nodes/Contacts list */
  hasUserManagedContactGroups: boolean;
  /**
   * Default Contacts list built-in filter (MeshCore Chat). Null = All contacts /
   * no built-in type filter (Meshtastic, Reticulum). Custom group IDs are not allowed.
   */
  defaultContactsGroupFilterId: BuiltinContactGroupFilterId | null;
  /** MeshCore companion: contact auto-add / manual mode and related Radio UI */
  hasCompanionContactManagementConfig: boolean;
  /** MeshCore companion: telemetry request / location / environment privacy (NodePrefs telemetry modes) */
  hasCompanionTelemetryPrivacyConfig: boolean;
  /**
   * MeshCore companion: local CLI (CMD_RUN_CLI_COMMAND) settings, remote companion CLI and
   * sensor telemetry push. Also requires companion protocol v14+ at runtime.
   */
  hasCompanionCli: boolean;
  /**
   * MeshCom Radio panel: ICSSW node `--` / APP command catalog, console, and auto `--settime`.
   * Protocol exception: MeshCom firmware console (Serial/BLE), not MeshCore companion CLI.
   */
  hasMeshcomDeviceCommands: boolean;
  /**
   * MeshCom Connection panel: gateway/network UTC (`{CET}`) mesh-liveness indicator.
   * Protocol exception: MeshCom EXTUDP/net-time beacons only.
   */
  hasMeshcomNetworkTime: boolean;
  /** Whether shutdown button is available */
  hasShutdown: boolean;
  /** Whether Reset NodeDB button is available */
  hasNodeDbReset: boolean;
  /** Whether factory reset buttons are available */
  hasFactoryReset: boolean;
  /** Whether full GPS position config is available; false = fixed lat/lon only */
  hasFullPositionConfig: boolean;
  /** Whether Security panel (PKI config) is available */
  hasSecurityPanel: boolean;
  /** Whether PKC remote node administration is available (Meshtastic 2.5+) */
  hasRemoteAdmin: boolean;
  /** Whether the TAK panel (local CoT server + remote relay) is available */
  hasTakPanel: boolean;
  /** Whether channel `!MT1` tracker fixes can feed TAK markers (MeshCore tracker firmware) */
  hasTakTrackerChannels: boolean;
  /** Whether Serial Bridge is available */
  hasSerial: boolean;
  /** Whether Range Test packets are available */
  hasRangeTest: boolean;
  /** Whether Pax Counter (people counter) is available */
  hasPaxCounter: boolean;
  /** Whether nodes broadcast a free-text status (Meshtastic NODE_STATUS_APP) */
  hasNodeStatusMessage: boolean;
  /**
   * Whether manual PKC key verification (Meshtastic KEY_VERIFICATION_APP) is available.
   * Protocol exception: Meshtastic firmware feature only; MeshCore/Reticulum have no
   * equivalent handshake.
   */
  hasKeyVerification: boolean;
  /**
   * Whether Cayenne LPP sensor payloads (Meshtastic CAYENNE_APP) are decoded and charted.
   * Protocol exception: Meshtastic firmware port only.
   */
  hasCayenneTelemetry: boolean;
  /**
   * Whether the remote shell UI (Meshtastic REMOTE_SHELL_APP PTY session) is available.
   * Protocol exception: Meshtastic firmware port only; Reticulum has its own rnsh panel.
   */
  hasRemoteShell: boolean;
  /** Whether Audio packets are available */
  hasAudio: boolean;
  /** Whether Detection Sensor packets are available */
  hasDetectionSensor: boolean;
  /** Whether Store & Forward is available */
  hasStoreForward: boolean;
  /** Whether ATAK Plugin integration is available */
  hasAtakPlugin: boolean;
  /** Whether the firmware reports lockdown status and accepts LockdownAuth (Meshtastic) */
  hasLockdown: boolean;
  /** Whether Map Report packets are available */
  hasMapReport: boolean;
  /** Whether XMODEM file transfer is available (Meshtastic local radio) */
  hasXmodem: boolean;
  /** Whether contact import/export is available (MeshCore) */
  hasContactImportExport: boolean;
  /** Whether cryptographic signing/key export is available (MeshCore) */
  hasCryptoOperations: boolean;
  /** Whether the raw RF packet log viewer is available (MeshCore LOG_RX_DATA) */
  hasRawPacketLog: boolean;
  /** Whether Monitor → Channel data (MeshCore GRP_DATA) is available. */
  hasChannelData: boolean;
  /** Whether chat messages may contain `<key:type:name>` contact cards (official MeshCore app). */
  hasContactTupleCards: boolean;
  /** Whether the mesh radar view can plot positioned RF senders (Reticulum has no positioned senders). */
  hasMeshRadar: boolean;
  /** Node list tab label uses "Contacts" instead of "Nodes" */
  nodeListTabUsesContactsLabel: boolean;
  /** Node list tab label uses "Peers" instead of "Nodes" (Reticulum) */
  nodeListTabUsesPeersLabel: boolean;
  /** Modules tab shows repeater tooling (MeshCore "Repeaters" tab slot) */
  modulesTabUsesRepeatersLabel: boolean;
  /** Dedicated Rooms tab for MeshCore room server BBS */
  hasRoomServersPanel: boolean;
  /** Radio panel: import JSON device config (MeshCore companion) */
  hasJsonRadioConfigImport: boolean;
  /** Node stale threshold in milliseconds (for node status UI) */
  nodeStaleThresholdMs: number;
  /** Node offline threshold in milliseconds (for node status UI) */
  nodeOfflineThresholdMs: number;
  /** Whether Connection panel shows firmware update check on connect */
  hasFirmwareUpdateCheck: boolean;
  /** Meshtastic: hide queue badge count of 1 while a local message is still sending */
  dedupeQueueBadgeForLocalSending: boolean;
  /** Header self-node label prefers deviceOwner.longName over picker label */
  prefersDeviceOwnerLongNameInHeader: boolean;
  /**
   * Chat: when an own message has both device `status` and `mqttStatus`, show only the
   * device badge (MeshCore — MQTT ✓ was masking RF heard-by). Meshtastic keeps dual badges.
   */
  prefersDeviceDeliveryStatusOverMqtt: boolean;
  /**
   * Channel (group) sends get a delivery signal that can fail (Meshtastic implicit ACK). MeshCore
   * channel floods only report companion accept, so failed-send auto-resend skips them.
   */
  hasChannelDeliveryAck: boolean;
  /** Relay detail a received message carries, shown when hovering its hop count in Chat. */
  messageRouteDetail: MessageRouteDetail;
  /** Meshtastic-centric routing/RF diagnostics (Hop Goblins, CU, foreign LoRa). */
  hasDiagnosticsPanel: boolean;
  /**
   * Whether peers have short numeric node ids shown as `!xxxxxxxx` (Meshtastic only).
   * MeshCore/Reticulum ids are pubkey/hash-derived; UI shows names and opens detail on click.
   */
  showsNodeNumHexId: boolean;
  /** Reticulum: Connection panel interface editor (TCP, Auto, serial) */
  hasReticulumInterfaceConfig: boolean;
  /** Reticulum: Network tab (identity, stack config, propagation) */
  hasReticulumNetworkPanel: boolean;
  /** Reticulum: RNode firmware flasher on Admin tab (ReticulumAdminPanel) */
  hasRNodeFlasher: boolean;
  /**
   * Admin tab: flash Meshtastic / MeshCore device firmware over USB (narrow board matrix in
   * `lib/flasher/deviceFirmwareBoards.ts`). Reticulum uses the RNode flasher instead.
   */
  hasDeviceFirmwareFlash: boolean;
  /** Reticulum: dedicated Peers list panel on tab 2 */
  hasReticulumPeersList: boolean;
  /** Reticulum: ping panel on Diagnostics tab */
  hasReticulumNativeDiagnostics: boolean;
  /** Reticulum: dedicated network topology tab */
  hasReticulumTopologyPanel: boolean;
  /** Reticulum: RMAP v4 discovery map tab */
  hasReticulumDiscoveryMap: boolean;
  /** Reticulum: LXMF delivery status badge on chat messages */
  hasLxmfDeliveryStatus: boolean;
  /** Reticulum: dedicated peer detail modal (hash-based peers) */
  hasReticulumPeerDetailModal: boolean;
  /** Reticulum: Nomad Network sidebar tab */
  hasNomadNetworkPanel: boolean;
  hasRrcPanel: boolean;
  /** Reticulum: dedicated RRC Hub hosting panel */
  hasRrcHubPanel: boolean;
  /**
   * Whether emoji tapback/reaction packets exist on this protocol's wire.
   * MeshCom is APRS-style text only — Chat disables React with an explicit reason.
   */
  hasTapbackReactions: boolean;
  /** Reticulum: Administration tab (flasher, factory reset) */
  hasReticulumAdminPanel: boolean;
  /** Reticulum: Remote tab (rnsh remote shell + rncp file transfer) */
  hasReticulumRemotePanel: boolean;
  /** Reticulum: rncp file transfer available from Chat DM header */
  hasRncpTransfer: boolean;
  /** Reticulum: LXST voice calls (Peers / Chat DM) */
  hasLxstVoice: boolean;
  /** Reticulum: LXMF voice memo recording + playback in DM composer / chat */
  hasReticulumVoiceMemo: boolean;
  /** Reticulum: LXMF file / photo attachments (FIELD_FILE_ATTACHMENTS / FIELD_IMAGE) in DM composer (not rncp) */
  hasReticulumFileAttachments: boolean;
  /** Reticulum: LRGP games (Games tab, Peers / Chat DM Challenge) */
  hasLrgpGames: boolean;
  /** Reticulum: rngit (Git over Reticulum) repositories + hosting pages */
  hasRngit: boolean;
  /** Whether Cancel/disconnect should stop GATT BLE scanning (Meshtastic/MeshCore). */
  hasGattBleScanning: boolean;
  /** Reticulum: LXMF encrypted paper message share/scan (Chat DM) */
  hasLxmfPaper: boolean;
  /** DM composer payload limit (Reticulum LXMF only) */
  lxmfPayloadLimit?: number;
  /**
   * Which sender block list applies on this protocol. `lora-node`: node id / pubkey / channel
   * display-name blocks checked at ingest (`lib/loraBlocklist.ts`). `reticulum-lxmf`: Reticulum
   * identity hash blocks (LXMF and RRC hub identities). `none`: no sender blocking.
   */
  senderBlocklist: SenderBlocklistKind;
}

export type SenderBlocklistKind = 'lora-node' | 'reticulum-lxmf' | 'none';

export const MESHTASTIC_CAPABILITIES: ProtocolCapabilities = {
  protocol: 'meshtastic',
  hasContactTupleCards: false,
  hasMeshRadar: true,
  senderBlocklist: 'lora-node',
  hasTapbackReactions: true,
  composerMaxChunks: 9,
  hasHopCount: true,
  hopLimitRange: [1, 7],
  hasMqttHybrid: true,
  hasMqttConnectionPanel: true,
  hasMqttObserver: false,
  hasEnvironmentTelemetry: true,
  hasRfStats: true,
  hasNeighborInfo: true,
  hasChannelConfig: true,
  hasModemPresets: true,
  hasTraceRoute: true,
  hasPerHopSnr: false,
  hasDistanceBasedHopAnomalies: true,
  hasBatteryTelemetry: true,
  hasRepeaterStatus: false,
  hasOnDemandNodeStatus: false,
  hasBluetoothConfig: true,
  hasDeviceRoleConfig: true,
  hasDisplayConfig: true,
  hasPowerConfig: true,
  hasWifiConfig: true,
  hasUserManagedContactGroups: true,
  defaultContactsGroupFilterId: null,
  hasCompanionContactManagementConfig: false,
  hasCompanionTelemetryPrivacyConfig: false,
  hasCompanionCli: false,
  hasMeshcomDeviceCommands: false,
  hasMeshcomNetworkTime: false,
  hasShutdown: true,
  hasNodeDbReset: true,
  hasFactoryReset: true,
  hasFullPositionConfig: true,
  hasSecurityPanel: true,
  hasRemoteAdmin: true,
  hasTakPanel: true,
  hasTakTrackerChannels: false,
  hasSerial: true,
  hasRangeTest: true,
  hasPaxCounter: true,
  hasNodeStatusMessage: true,
  hasKeyVerification: true,
  hasCayenneTelemetry: true,
  hasRemoteShell: true,
  hasAudio: true,
  hasDetectionSensor: true,
  hasStoreForward: true,
  hasAtakPlugin: true,
  hasLockdown: true,
  hasMapReport: true,
  hasXmodem: true,
  hasContactImportExport: false,
  hasCryptoOperations: true,
  hasRawPacketLog: true,
  hasChannelData: false,
  nodeListTabUsesContactsLabel: false,
  nodeListTabUsesPeersLabel: false,
  modulesTabUsesRepeatersLabel: false,
  hasRoomServersPanel: false,
  hasJsonRadioConfigImport: false,
  nodeStaleThresholdMs: 2 * MS_PER_HOUR,
  nodeOfflineThresholdMs: 7 * MS_PER_DAY,
  hasFirmwareUpdateCheck: true,
  dedupeQueueBadgeForLocalSending: true,
  prefersDeviceOwnerLongNameInHeader: false,
  prefersDeviceDeliveryStatusOverMqtt: false,
  hasChannelDeliveryAck: true,
  messageRouteDetail: 'lastRelay',
  hasDiagnosticsPanel: true,
  showsNodeNumHexId: true,
  hasReticulumInterfaceConfig: false,
  hasReticulumNetworkPanel: false,
  hasRNodeFlasher: false,
  hasDeviceFirmwareFlash: true,
  hasReticulumPeersList: false,
  hasReticulumNativeDiagnostics: false,
  hasReticulumTopologyPanel: false,
  hasReticulumDiscoveryMap: false,
  hasLxmfDeliveryStatus: false,
  hasReticulumPeerDetailModal: false,
  hasNomadNetworkPanel: false,
  hasRrcPanel: false,
  hasRrcHubPanel: false,
  hasReticulumAdminPanel: false,
  hasReticulumRemotePanel: false,
  hasRncpTransfer: false,
  hasLxstVoice: false,
  hasReticulumVoiceMemo: false,
  hasReticulumFileAttachments: false,
  hasLrgpGames: false,
  hasRngit: false,
  hasGattBleScanning: true,
  hasLxmfPaper: false,
};

export const MESHCORE_CAPABILITIES: ProtocolCapabilities = {
  protocol: 'meshcore',
  hasContactTupleCards: true,
  hasMeshRadar: true,
  senderBlocklist: 'lora-node',
  hasTapbackReactions: true,
  composerMaxChunks: 1,
  hasHopCount: true,
  hopLimitRange: [1, 64],
  /** MeshCore session is RF-first; MQTT bridge is optional and not shown as a node column. */
  hasMqttHybrid: false,
  hasMqttConnectionPanel: true,
  hasMqttObserver: true,
  hasEnvironmentTelemetry: true,
  hasRfStats: true,
  hasNeighborInfo: false,
  hasChannelConfig: false,
  hasModemPresets: false,
  hasTraceRoute: true,
  hasPerHopSnr: true,
  hasDistanceBasedHopAnomalies: false,
  hasBatteryTelemetry: true,
  hasRepeaterStatus: true,
  hasOnDemandNodeStatus: true,
  hasBluetoothConfig: false,
  hasDeviceRoleConfig: false,
  hasDisplayConfig: false,
  hasPowerConfig: false,
  hasWifiConfig: false,
  hasUserManagedContactGroups: true,
  /** MeshCore Contacts defaults to Chat users (Repeaters/Rooms have their own tabs). */
  defaultContactsGroupFilterId: MESHCORE_BUILTIN_CONTACT_TYPE_CHAT,
  hasCompanionContactManagementConfig: true,
  hasCompanionTelemetryPrivacyConfig: true,
  hasCompanionCli: true,
  hasMeshcomDeviceCommands: false,
  hasMeshcomNetworkTime: false,
  hasShutdown: false,
  hasNodeDbReset: false,
  hasFactoryReset: false,
  hasFullPositionConfig: false,
  hasSecurityPanel: true,
  hasRemoteAdmin: false,
  hasTakPanel: true,
  hasTakTrackerChannels: true,
  hasSerial: false,
  hasRangeTest: false,
  hasPaxCounter: false,
  hasNodeStatusMessage: false,
  hasKeyVerification: false,
  hasCayenneTelemetry: false,
  hasRemoteShell: false,
  hasAudio: false,
  hasDetectionSensor: false,
  hasStoreForward: false,
  hasAtakPlugin: false,
  hasLockdown: false,
  hasMapReport: false,
  hasXmodem: false,
  hasContactImportExport: true,
  hasCryptoOperations: true,
  hasRawPacketLog: true,
  hasChannelData: true,
  nodeListTabUsesContactsLabel: true,
  nodeListTabUsesPeersLabel: false,
  modulesTabUsesRepeatersLabel: true,
  hasRoomServersPanel: true,
  hasJsonRadioConfigImport: true,
  nodeStaleThresholdMs: 48 * MS_PER_HOUR,
  nodeOfflineThresholdMs: 96 * MS_PER_HOUR,
  hasFirmwareUpdateCheck: true,
  dedupeQueueBadgeForLocalSending: false,
  prefersDeviceOwnerLongNameInHeader: true,
  prefersDeviceDeliveryStatusOverMqtt: true,
  hasChannelDeliveryAck: false,
  messageRouteDetail: 'floodPath',
  hasDiagnosticsPanel: true,
  showsNodeNumHexId: false,
  hasReticulumInterfaceConfig: false,
  hasReticulumNetworkPanel: false,
  hasRNodeFlasher: false,
  hasDeviceFirmwareFlash: true,
  hasReticulumPeersList: false,
  hasReticulumNativeDiagnostics: false,
  hasReticulumTopologyPanel: false,
  hasReticulumDiscoveryMap: false,
  hasLxmfDeliveryStatus: false,
  hasReticulumPeerDetailModal: false,
  hasNomadNetworkPanel: false,
  hasRrcPanel: false,
  hasRrcHubPanel: false,
  hasReticulumAdminPanel: false,
  hasReticulumRemotePanel: false,
  hasRncpTransfer: false,
  hasLxstVoice: false,
  hasReticulumVoiceMemo: false,
  hasReticulumFileAttachments: false,
  hasLrgpGames: false,
  hasRngit: false,
  hasGattBleScanning: true,
  hasLxmfPaper: false,
};

/**
 * MeshCom 4.0 companion capabilities (EXTUDP / KISS / serial / BLE).
 * Mirrors MeshCore's shared shell where firmware supports it; omits Rooms,
 * MeshCore repeater RPC, and Meshtastic channel-crypto surfaces.
 */
export const MESHCOM_CAPABILITIES: ProtocolCapabilities = {
  protocol: 'meshcom',
  hasContactTupleCards: false,
  hasMeshRadar: true,
  senderBlocklist: 'lora-node',
  hasTapbackReactions: false,
  // App-level `[i/N]` splits (same as Meshtastic/Reticulum). MeshCore stays at 1 —
  // its busy-repeater drop issue is not known for MeshCom.
  composerMaxChunks: 9,
  hasHopCount: true,
  hopLimitRange: [1, 7],
  hasMqttHybrid: false,
  // Custom broker form + own saved-profile list (no Meshtastic/MeshCore network presets).
  hasMqttConnectionPanel: true,
  hasMqttObserver: false,
  hasEnvironmentTelemetry: true,
  hasRfStats: true,
  hasNeighborInfo: false,
  hasChannelConfig: false,
  hasModemPresets: false,
  hasTraceRoute: false,
  hasPerHopSnr: false,
  hasDistanceBasedHopAnomalies: false,
  hasBatteryTelemetry: true,
  hasRepeaterStatus: false,
  hasOnDemandNodeStatus: true,
  // BLE PIN is `--btcode` in MeshCom device commands — not Meshtastic BluetoothConfig.
  hasBluetoothConfig: false,
  hasDeviceRoleConfig: false,
  hasDisplayConfig: false,
  hasPowerConfig: false,
  hasWifiConfig: false,
  hasUserManagedContactGroups: true,
  defaultContactsGroupFilterId: null,
  hasCompanionContactManagementConfig: false,
  hasCompanionTelemetryPrivacyConfig: false,
  hasCompanionCli: false,
  hasMeshcomDeviceCommands: true,
  hasMeshcomNetworkTime: true,
  hasShutdown: false,
  hasNodeDbReset: false,
  hasFactoryReset: false,
  hasFullPositionConfig: false,
  hasSecurityPanel: false,
  hasRemoteAdmin: false,
  hasTakPanel: true,
  hasTakTrackerChannels: false,
  hasSerial: true,
  hasRangeTest: false,
  hasPaxCounter: false,
  hasNodeStatusMessage: false,
  hasKeyVerification: false,
  hasCayenneTelemetry: false,
  hasRemoteShell: false,
  hasAudio: false,
  hasDetectionSensor: false,
  hasStoreForward: false,
  hasAtakPlugin: false,
  hasLockdown: false,
  hasMapReport: false,
  hasXmodem: false,
  hasContactImportExport: false,
  hasCryptoOperations: false,
  // No MeshCore-style corescope / live packet sniffer on MeshCom firmware — keep off so
  // Stats/Sniffer do not fall through to Meshtastic/MeshCore packet buffers.
  hasRawPacketLog: true,
  hasChannelData: false,
  nodeListTabUsesContactsLabel: true,
  nodeListTabUsesPeersLabel: false,
  modulesTabUsesRepeatersLabel: false,
  hasRoomServersPanel: false,
  hasJsonRadioConfigImport: false,
  nodeStaleThresholdMs: 48 * MS_PER_HOUR,
  nodeOfflineThresholdMs: 96 * MS_PER_HOUR,
  hasFirmwareUpdateCheck: true,
  dedupeQueueBadgeForLocalSending: false,
  prefersDeviceOwnerLongNameInHeader: true,
  prefersDeviceDeliveryStatusOverMqtt: true,
  // DM / gateway ACK frames settle outbound chat (see meshcomRoutingAckSideEffects).
  // Group (ALL/GRC) floods stay ineligible for auto-resend via isAutoResendEligible.
  hasChannelDeliveryAck: true,
  messageRouteDetail: 'floodPath',
  hasDiagnosticsPanel: true,
  showsNodeNumHexId: false,
  hasReticulumInterfaceConfig: false,
  hasReticulumNetworkPanel: false,
  hasRNodeFlasher: false,
  hasDeviceFirmwareFlash: false,
  hasReticulumPeersList: false,
  hasReticulumNativeDiagnostics: false,
  hasReticulumTopologyPanel: false,
  hasReticulumDiscoveryMap: false,
  hasLxmfDeliveryStatus: false,
  hasReticulumPeerDetailModal: false,
  hasNomadNetworkPanel: false,
  hasRrcPanel: false,
  hasRrcHubPanel: false,
  hasReticulumAdminPanel: false,
  hasReticulumRemotePanel: false,
  hasRncpTransfer: false,
  hasLxstVoice: false,
  hasReticulumVoiceMemo: false,
  hasReticulumFileAttachments: false,
  hasLrgpGames: false,
  hasRngit: false,
  hasGattBleScanning: true,
  hasLxmfPaper: false,
};

export const RETICULUM_CAPABILITIES: ProtocolCapabilities = {
  protocol: 'reticulum',
  hasContactTupleCards: false,
  hasMeshRadar: false,
  senderBlocklist: 'reticulum-lxmf',
  hasTapbackReactions: true,
  composerMaxChunks: 9,
  hasHopCount: false,
  hopLimitRange: [1, 128],
  hasMqttHybrid: false,
  hasMqttConnectionPanel: false,
  hasMqttObserver: false,
  hasEnvironmentTelemetry: false,
  hasRfStats: false,
  hasNeighborInfo: false,
  hasChannelConfig: false,
  hasModemPresets: false,
  hasTraceRoute: true,
  hasPerHopSnr: false,
  hasDistanceBasedHopAnomalies: false,
  hasBatteryTelemetry: false,
  hasRepeaterStatus: true,
  hasOnDemandNodeStatus: false,
  hasBluetoothConfig: false,
  hasDeviceRoleConfig: false,
  hasDisplayConfig: false,
  hasPowerConfig: false,
  hasWifiConfig: false,
  hasUserManagedContactGroups: true,
  defaultContactsGroupFilterId: null,
  hasCompanionContactManagementConfig: false,
  hasCompanionTelemetryPrivacyConfig: false,
  hasCompanionCli: false,
  hasMeshcomDeviceCommands: false,
  hasMeshcomNetworkTime: false,
  hasShutdown: false,
  hasNodeDbReset: false,
  hasFactoryReset: false,
  hasFullPositionConfig: false,
  hasSecurityPanel: false,
  hasRemoteAdmin: false,
  hasTakPanel: true,
  hasTakTrackerChannels: false,
  hasSerial: false,
  hasRangeTest: false,
  hasPaxCounter: false,
  hasNodeStatusMessage: false,
  hasKeyVerification: false,
  hasCayenneTelemetry: false,
  hasRemoteShell: false,
  hasAudio: false,
  hasDetectionSensor: false,
  hasStoreForward: false,
  hasAtakPlugin: false,
  hasLockdown: false,
  hasMapReport: false,
  hasXmodem: false,
  hasContactImportExport: false,
  hasCryptoOperations: false,
  hasRawPacketLog: true,
  hasChannelData: false,
  nodeListTabUsesContactsLabel: false,
  nodeListTabUsesPeersLabel: true,
  modulesTabUsesRepeatersLabel: false,
  hasRoomServersPanel: false,
  hasJsonRadioConfigImport: true,
  nodeStaleThresholdMs: 7 * MS_PER_DAY,
  nodeOfflineThresholdMs: 30 * MS_PER_DAY,
  hasFirmwareUpdateCheck: false,
  dedupeQueueBadgeForLocalSending: false,
  prefersDeviceOwnerLongNameInHeader: false,
  prefersDeviceDeliveryStatusOverMqtt: false,
  hasChannelDeliveryAck: true,
  messageRouteDetail: 'none',
  hasDiagnosticsPanel: true,
  showsNodeNumHexId: false,
  hasReticulumInterfaceConfig: true,
  hasReticulumNetworkPanel: true,
  hasRNodeFlasher: true,
  hasDeviceFirmwareFlash: false,
  hasReticulumPeersList: true,
  hasReticulumNativeDiagnostics: true,
  hasReticulumTopologyPanel: true,
  hasReticulumDiscoveryMap: true,
  hasLxmfDeliveryStatus: true,
  hasReticulumPeerDetailModal: true,
  hasNomadNetworkPanel: true,
  hasRrcPanel: true,
  hasRrcHubPanel: true,
  hasReticulumAdminPanel: true,
  hasReticulumRemotePanel: true,
  hasRncpTransfer: true,
  hasLxstVoice: true,
  hasReticulumVoiceMemo: true,
  hasReticulumFileAttachments: true,
  hasLrgpGames: true,
  hasRngit: true,
  hasGattBleScanning: false,
  hasLxmfPaper: true,
  // Keep in sync with RETICULUM_LXMF_PAYLOAD_LIMIT in chatComposerLimits.ts (no import — avoids cycle).
  lxmfPayloadLimit: 4096,
};
