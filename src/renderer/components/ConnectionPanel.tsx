/* eslint-disable react-hooks/set-state-in-effect, react-hooks/refs */
import { PARENT_HOVER_ATTR, Unplug } from 'lucide-react-motion';
import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { createPortal } from 'react-dom';
import { Trans, useTranslation } from 'react-i18next';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { formatDisplayTime } from '@/renderer/lib/formatDisplayTime';
import { ConnectionIcon } from '@/renderer/lib/icons/connectionIcons';
import { ICON_MD } from '@/renderer/lib/icons/iconClass';
import { useParentIconTrigger } from '@/renderer/lib/icons/iconMotionContext';
import { SpinnerIcon, SpinnerIconLg } from '@/renderer/lib/icons/spinnerIcon';
import { meshcoreTargetsSharedMeshtasticBlePeripheral } from '@/renderer/lib/meshcoreDualNobleBleInit';
import { turnOffMeshcoreObserver } from '@/renderer/lib/meshcoreObserverSettings';
import { markMqttUserDisconnect } from '@/renderer/lib/mqttDisconnectIntent';
import { parseTcpAddress } from '@/renderer/lib/parseTcpAddress';
import { cancelProtocolRfAutoConnect } from '@/renderer/lib/protocolRfAutoConnectGate';
import { pushHelpAwareErrorToast } from '@/renderer/lib/pushHelpAwareErrorToast';
import { useRadioProvider } from '@/renderer/lib/radio/providerFactory';
import { removeRendererStorageItem, setRendererStorageItem } from '@/renderer/lib/rendererStorage';
import type { RfConnectAutomaticFn, RfConnectFn } from '@/renderer/lib/rfConnectionTypes';
import {
  cancelAllLoraRfAutoConnect,
  listAnyInAppSerialHolders,
  listInAppSerialHolders,
  peekLastSerialClaimPort,
} from '@/renderer/lib/serialPortClaim';
import type { Translate } from '@/renderer/lib/translateTypes';
import { isPairingRelatedError } from '@/shared/blePairingError';
import {
  LETSMESH_MQTT_AUTH_DOCS_URL,
  protocolGuideDocsUrl,
  troubleshootingDocsUrl,
} from '@/shared/docsSite';
import type { GattBleDevice } from '@/shared/electron-api.types';
import { helpTopicIdFromMqttErrorMessage } from '@/shared/helpTopics';
import {
  MAX_MESHCORE_MQTT_ENABLED_PUBLISH_FEEDS,
  MAX_MESHCORE_MQTT_PUBLISH_FEEDS,
  MESHCORE_MQTT_CHAT_CONNECTION_ID,
} from '@/shared/meshcoreMqttConnections';
import { isMeshcoreObserverConnectionId } from '@/shared/meshcoreObserver';
import {
  clampMqttMaxRetries,
  MQTT_DEFAULT_RECONNECT_ATTEMPTS,
  MQTT_MAX_RECONNECT_ATTEMPTS,
} from '@/shared/meshtasticMqttReconnect';
import { mqttUsesTls } from '@/shared/mqttTls';
import { formatMeshtasticNodeId } from '@/shared/nodeNameUtils';
import {
  bleIdsMatch,
  type BlePickerIdentity,
  isTwelveHexBleMac,
  normalizeBleMac,
  resolveBlePickerIdentity,
} from '@/shared/normalizeBleMac';
import { clampTcpPort, parseTcpPortFromString } from '@/shared/tcpPort';
import { composeCompanionWsHostAddress, splitCompanionWsForForm } from '@/shared/wsEndpoint';

import { useActiveMeshIdentity } from '../hooks/useActiveMeshIdentity';
import { useHostLinkMeter } from '../hooks/useHostLinkMeter';
import { useNowMs } from '../hooks/useNowMs';
import {
  flushPendingMqttSave,
  flushPendingMqttSaveAsync,
  getMqttSettingsStorageKey,
  loadProtocolMqttSettings,
  persistMqttSettingsIfChanged,
} from '../hooks/useProtocolMqttSettings';
import {
  extractGattBleErrorCode,
  shouldClearMeshcoreBleSelectionForError,
} from '../lib/bleConnectErrors';
import {
  cacheBleDeviceMac,
  getBleDeviceMac,
  loadBleDeviceMacCache,
} from '../lib/bleDeviceMacCache';
import {
  isGattScanCancelledError,
  reconnectBleWithScan,
  startGattScanningWithRetry,
} from '../lib/bleReconnectHelper';
import { deviceHeaderVariant } from '../lib/connectionHeaderStatus';
import {
  connectionHistoryIdentityKey,
  deleteConnectionHistory,
  isConnectionHistoryProtocol,
  loadConnectionHistory,
  type SavedConnection,
  savedConnectionPrimaryLabel,
  upsertConnectionHistory,
} from '../lib/connectionHistoryStorage';
import {
  humanizeBleError,
  humanizeHttpError,
  humanizeReticulumSidecarError,
  humanizeSerialError,
  inAppSerialHoldHint,
} from '../lib/connectionPanelErrorHumanize';
import { helpTopicFromConnectionErrorInput } from '../lib/connectionPanelHelpTopic';
import {
  connectionPanelConnectionTypeLabel,
  connectionPanelRadioStatusLabel,
} from '../lib/connectionPanelLabels';
import {
  COLORADO_MQTT_REGION_ACK_KEY,
  meshcoreMqttNeedsColoradoRegionAck,
  runConnectionPanelStorageMigrations,
} from '../lib/connectionPanelStorageMigrations';
import { reconnectProgressForTile } from '../lib/connectionReconnectProgress';
import { registerTroubleshooterActions } from '../lib/connectionTroubleshooterActions';
import { requestCloseConnectionTroubleshooterModal } from '../lib/connectionTroubleshooterModalClose';
import { connectStageIdFromKey } from '../lib/connectStages';
import type { FirmwareCheckResult } from '../lib/firmwareCheck';
import { asAppTranslationKey } from '../lib/i18nKeys';
import {
  BLE_SELECTION_CLEARED_EVENT,
  type BleSelectionClearedDetail,
  clearLastConnection,
  resolveLastSerialPortId,
  resolveMeshcomKissReconnectAddress,
} from '../lib/lastConnectionStorage';
import { letsMeshPresetConfigurationDeviation } from '../lib/letsMeshConnectionGuards';
import {
  COLORADO_MESH_HOST,
  LETSMESH_HOST_EU,
  LETSMESH_HOST_US,
  letsMeshMqttUsernameFromIdentity,
  MESHCORE_CA_HOST_BACKUP,
  MESHCORE_CA_HOST_PRIMARY,
  meshcoreClientKeyHexFromIdentity,
  meshcoreIdentityHasPrivateKey,
  readMeshcoreIdentity,
} from '../lib/letsMeshJwt';
import { looksLikeRnodeBleName, meshcomBlePickerDisplayName } from '../lib/meshcom/meshcomBleName';
import {
  getMeshcomNetworkTime,
  subscribeMeshcomNetworkTime,
} from '../lib/meshcom/meshcomNetworkTime';
import {
  getMeshcomNodePasswd,
  meshcomAuthTransportFromConnectionType,
  setMeshcomNodePasswd,
} from '../lib/meshcom/meshcomNodePasswd';
import { shouldOpenMeshcomMqttPanel } from '../lib/meshcomMqttPanelOpen';
import { MESHCOM_MQTT_SETTINGS_KEY } from '../lib/meshcomMqttSettingsStorage';
import { translateMeshcoreUserMessage } from '../lib/meshcore/meshcoreMessageI18n';
import {
  connectMeshcoreMqttFeed,
  MeshcoreMqttConnectError,
  prepareMeshcoreMqttConnect,
} from '../lib/meshcoreMqttConnect';
import { MESHCORE_MQTT_DEFAULTS } from '../lib/meshcoreMqttDefaults';
import {
  canEnableMeshcoreMqttFeed,
  createMeshcoreMqttFeed,
  deleteMeshcoreMqttFeed,
  loadMeshcoreMqttChatName,
  loadMeshcoreMqttFeeds,
  MESHCORE_MQTT_FEED_NAME_MAX_LENGTH,
  meshcoreFeedOverrideWarning,
  type MeshcoreMqttFeed,
  meshcorePacketTopic,
  persistMeshcoreMqttFeeds,
  updateMeshcoreMqttFeed,
} from '../lib/meshcoreMqttFeeds';
import {
  applyMeshcoreMqttPreset,
  isDeviceSigningMeshcorePreset,
  type MeshcoreMqttPreset,
  readStoredMeshcoreMqttPreset,
  usesMeshcoreDeviceSigningMqtt,
} from '../lib/meshcoreMqttPresets';
import {
  beginMeshcoreChatClear,
  bumpMeshcoreChatRevision,
  endMeshcoreChatClear,
  getMeshcoreChatRevision,
  isMeshcoreChatClearInFlight,
} from '../lib/meshcoreMqttSettingsStorage';
import {
  isIataScopedMeshcoreMqtt,
  parseMeshcoreIataTopicPrefix,
} from '../lib/meshcoreMqttTopicPrefix';
import { meshcoreMqttUserFacingHint } from '../lib/meshcoreMqttUserHint';
import {
  MESH_PROFILE_MQTT_FLUSH_EVENT,
  MESH_PROFILE_MQTT_REBOUND_EVENT,
} from '../lib/meshProfiles/meshProfileMqtt';
import {
  meshtasticMqttTopicPrefixesDiverge,
  meshtasticRadioMqttRootFromModuleConfigs,
  normalizeMeshtasticMqttTopicPrefix,
} from '../lib/meshtastic/meshtasticMqttTopicPrefixOverlay';
import {
  formatChannelPskInput,
  manualChannelPsksDeclareSlotIndices,
  parseChannelPskInput,
  validateChannelPskEntries,
} from '../lib/meshtasticChannelPskInput';
import { MESHTASTIC_MQTT_SETTINGS_KEY } from '../lib/meshtasticMqttSettingsStorage';
import {
  isLiamBrokerSettings,
  isMeshtasticOfficialBrokerSettings,
  MESHTASTIC_LIAM_1883,
  MESHTASTIC_OFFICIAL_1883,
  meshtasticMqttErrorUserHint,
} from '../lib/meshtasticMqttTlsMigration';
import { tryAutoLaunchMqtt } from '../lib/mqttAutoLaunch';
import {
  applyMqttProfile,
  createMqttProfile,
  deleteMqttProfile,
  loadMqttProfiles,
  matchMqttProfile,
  type MqttProfile,
  mqttProfileApplyEffect,
  mqttProfileIdFromSelectValue,
  mqttProfileSelectValue,
  normalizeLiveTopicPrefix,
  renameMqttProfile,
  saveMqttProfiles,
} from '../lib/mqttProfiles';
import { requestOpenSetting } from '../lib/openSettingRequest';
import { parseStoredJson } from '../lib/parseStoredJson';
import { notePickedPortId } from '../lib/pickedSerialPorts';
import {
  blePickerDisplayName,
  defaultPickerSort,
  nextPickerSort,
  sortPickerItems,
  useDebouncedPickerSort,
} from '../lib/pickerListSort';
import { savedConnectionMetaParts } from '../lib/savedConnectionMeta';
import {
  loadSerialDeassertControlLines,
  saveSerialDeassertControlLines,
} from '../lib/serialControlLinesPref';
import { getSerialPortNodeName } from '../lib/serialPortNodeNames';
import { LAST_SERIAL_PORT_KEY } from '../lib/serialPortSignature';
import { isWeakBleRssi } from '../lib/signal';
import { resolveTroubleshooterPreflightTarget } from '../lib/troubleshooterPreflightTarget';
import type {
  ConnectionType,
  DeviceState,
  MeshProtocol,
  MQTTSettings,
  MQTTStatus,
  SerialPortInfo,
} from '../lib/types';
import {
  clearWindowsBleReconnectSkip,
  getWindowsBlePairState,
  pairWindowsBle,
  peekWindowsBleReconnectSkip,
  shouldOfferWindowsRePair,
  submitBlePairingPin,
  subscribeWindowsBleReconnectSkip,
  unpairWindowsBle,
  windowsPairingFailureMessage,
} from '../lib/windowsBlePairing';
import { setConnectionAttemptTarget, setConnectStage } from '../stores/connectionDiagnosticsStore';
import { useDeviceStore } from '../stores/deviceStore';
import { useMeshcoreMqttFeedStatusStore } from '../stores/meshcoreMqttFeedStatusStore';
import { useMeshtasticMqttFeedStatusStore } from '../stores/meshtasticMqttFeedStatusStore';
import { useTimeFormatStore } from '../stores/timeFormatStore';
import { useTroubleshootStore } from '../stores/troubleshootStore';
import { BleWeakSignalBanner } from './BleWeakSignalBanner';
import { HostLinkChart } from './charts/HostLinkChart';
import { ColoradoMeshIataWarning } from './ColoradoMeshIataWarning';
import { ConfirmModal } from './ConfirmModal';
import { ConnectingStepper } from './ConnectingStepper';
import {
  ConnectionStatusTiles,
  type ConnectionTakSummary,
} from './connection/ConnectionStatusTiles';
import { SavedDeviceLiveBadge } from './connection/SavedDeviceLiveBadge';
import ConnectionBatteryGauge from './ConnectionBatteryGauge';
import { ConnectionErrorHelpBar } from './ConnectionErrorHelpBar';
import ConnectionLinkMeter from './ConnectionLinkMeter';
import { ConnectionTroubleshooterCard } from './ConnectionTroubleshooterCard';
import FirmwareStatusIndicator from './FirmwareStatusIndicator';
import { HelpTooltip } from './HelpTooltip';
import { MeshComConnectionHints } from './MeshComConnectionHints';
import { MeshcoreMqttIataSelect } from './MeshcoreMqttIataSelect';
import { MeshcoreObserverSection } from './MeshcoreObserverSection';
import { MeshcorePacketLoggerField } from './MeshcorePacketLoggerField';
import { MeshtasticMqttFeedsSection } from './MeshtasticMqttFeedsSection';
import { MqttBrokerEditor } from './MqttBrokerEditor';
import { MqttBrokerRow } from './MqttBrokerRow';
import { MqttLinkActivity } from './MqttLinkActivity';
import { MqttNetworkPresetSelect } from './MqttNetworkPresetSelect';
import { MqttProfileControls } from './MqttProfileControls';
import { MqttProtocolRateSection } from './MqttProtocolRateSection';
import { PickerSortControls } from './PickerSortControls';
import type { ReticulumSetupDestination } from './reticulum/ReticulumSetupGuide';
import { ReticulumStackPanel } from './ReticulumStackPanel';
import SignalBars from './SignalBars';
import { Button } from './ui/Button';
import { CopyField } from './ui/CopyField';
import { DocsSiteLink } from './ui/DocsSiteLink';
import {
  CHECKBOX_CLASS,
  chipClass,
  FIELD_LABEL_CLASS,
  INPUT_CLASS,
  NOTICE_CLASS,
  TEXTAREA_CLASS,
} from './ui/formClasses';
import { LabelValue, LabelValueGrid } from './ui/LabelValue';
import { type MenuEntry, SplitButton } from './ui/Menu';
import { Panel } from './ui/Panel';
import { SegmentedControl, type SegmentedOption } from './ui/SegmentedControl';
import { SettingsCollapsible } from './ui/SettingsSection';
import { Stepper } from './ui/Stepper';
import { Switch } from './ui/Switch';
import { WadameshDeviceCard } from './WadameshDeviceCard';
// ─── Last Connection (localStorage) ───────────────────────────────
interface LastConnection {
  type: ConnectionType;
  httpAddress?: string;
  /** Radio's own name for the Saved devices row (serial / WiFi; BLE uses `bleDeviceName`). */
  deviceName?: string;
  bleDeviceId?: string;
  bleDeviceName?: string;
  /** Formatted BLE MAC when known (macOS UUID deviceId + CoreBluetoothCache address). */
  bleMac?: string;
  /** Last known BLE host RSSI (dBm) for Connection panel seed after reconnect. */
  bleRssi?: number;
  serialPortId?: string;
  manufacturerModel?: string;
  usbVendorId?: number;
  usbProductId?: number;
}

function lastBleDeviceKey(p: MeshProtocol) {
  return `mesh-client:lastBleDevice:${p}`;
}

function lastConnectionKey(p: MeshProtocol) {
  return `mesh-client:lastConnection:${p}`;
}

function shouldShowLinuxRePairFromBleError(err: unknown, bleErrMsg: string): boolean {
  const rawMessage = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const pairingFlag = isPairingRelatedError(err);
  const domPairingSignal =
    err instanceof DOMException && (err.name === 'SecurityError' || err.name === 'NetworkError');
  // High-confidence pairing indicators only; avoid broad "connection failed" matching.
  return (
    pairingFlag ||
    domPairingSignal ||
    /GATT Error:\s*Not supported/i.test(rawMessage) ||
    /authentication failed/i.test(rawMessage) ||
    /not be properly paired/i.test(bleErrMsg) ||
    /pairing issue/i.test(rawMessage)
  );
}

const STAGE_LINUX_UNPAIRED = 'connectionPanel.stageLinuxUnpaired';

function resolveConnectionStageText(
  stage: string,
  autoConnectTarget: string | null,
  t: Translate,
): string {
  if (!stage) return '';
  if (autoConnectTarget) {
    if (
      stage === 'connectionPanel.stageConnecting' ||
      stage === 'connectionPanel.stageConnectingLast'
    ) {
      return t('connectionPanel.stageAutoConnectingBle', { deviceName: autoConnectTarget });
    }
  }
  return t(asAppTranslationKey(stage));
}

/** Static-key lookup for the MeshCore device-signing preset deviation banner (keeps i18n scanner happy). */
function meshcorePresetDeviationText(t: Translate, preset: MeshcoreMqttPreset): string {
  switch (preset) {
    case 'coloradomesh':
      return t('connectionPanel.meshcorePresetDeviation.coloradomesh');
    case 'meshmapper':
      return t('connectionPanel.meshcorePresetDeviation.meshmapper');
    case 'waev':
      return t('connectionPanel.meshcorePresetDeviation.waev');
    case 'meshatse':
      return t('connectionPanel.meshcorePresetDeviation.meshatse');
    case 'meshcoreca':
      return t('connectionPanel.meshcorePresetDeviation.meshcoreca');
    case 'eastmesh':
      return t('connectionPanel.meshcorePresetDeviation.eastmesh');
    case 'rflab':
      return t('connectionPanel.meshcorePresetDeviation.rflab');
    case 'chimesh':
      return t('connectionPanel.meshcorePresetDeviation.chimesh');
    default:
      return t('connectionPanel.meshcorePresetDeviation.letsmesh');
  }
}

/** User-facing preset name; also the default name for the chat entry. */
function meshcorePresetLabel(t: Translate, preset: MeshcoreMqttPreset): string {
  switch (preset) {
    case 'letsmesh':
      return t('connectionPanel.meshcorePreset.letsmesh');
    case 'meshmapper':
      return t('connectionPanel.meshcorePreset.meshmapper');
    case 'coloradomesh':
      return t('connectionPanel.meshcorePreset.coloradomesh');
    case 'waev':
      return t('connectionPanel.meshcorePreset.waev');
    case 'meshatse':
      return t('connectionPanel.meshcorePreset.meshatse');
    case 'meshcoreca':
      return t('connectionPanel.meshcorePreset.meshcoreca');
    case 'eastmesh':
      return t('connectionPanel.meshcorePreset.eastmesh');
    case 'rflab':
      return t('connectionPanel.meshcorePreset.rflab');
    case 'chimesh':
      return t('connectionPanel.meshcorePreset.chimesh');
    case 'ripple':
      return t('connectionPanel.meshcorePreset.ripple');
    default:
      return t('connectionPanel.meshcorePreset.custom');
  }
}

/** BLE pairing PIN: 1–6 digits (BlueZ / WinRT; MeshCore may show shorter codes). */
function normalizePairingPin(raw: string): string | null {
  const digits = raw.replace(/\D/g, '');
  return /^\d{1,6}$/.test(digits) ? digits : null;
}

function loadLastConnection(p: MeshProtocol): LastConnection | null {
  return parseStoredJson<LastConnection>(
    localStorage.getItem(lastConnectionKey(p)),
    'ConnectionPanel loadLastConnection',
  );
}

function saveLastConnection(p: MeshProtocol, c: LastConnection) {
  try {
    setRendererStorageItem(lastConnectionKey(p), JSON.stringify(c));
  } catch (e) {
    console.debug('[ConnectionPanel] saveLastConnection ' + errLikeToLogString(e));
  }
}

function loadLastBleDevice(protocol: MeshProtocol): string | null {
  try {
    return localStorage.getItem(lastBleDeviceKey(protocol));
  } catch (e) {
    console.debug('[ConnectionPanel] loadLastBleDevice ' + errLikeToLogString(e));
    return null;
  }
}

function saveLastBleDevice(protocol: MeshProtocol, id: string) {
  try {
    setRendererStorageItem(lastBleDeviceKey(protocol), id);
  } catch (e) {
    console.debug('[ConnectionPanel] saveLastBleDevice ' + errLikeToLogString(e));
  }
}

function clearLastBleDevice(protocol: MeshProtocol) {
  try {
    removeRendererStorageItem(lastBleDeviceKey(protocol));
  } catch (e) {
    console.debug('[ConnectionPanel] clearLastBleDevice ' + errLikeToLogString(e));
  }
}

function saveLastSerialPort(id: string) {
  try {
    setRendererStorageItem(LAST_SERIAL_PORT_KEY, id);
  } catch (e) {
    console.debug('[ConnectionPanel] saveLastSerialPort ' + errLikeToLogString(e));
  }
}

function getBleDeviceName(deviceId: string): string | null {
  const cache =
    parseStoredJson<Record<string, string>>(
      localStorage.getItem('mesh-client:bleDeviceNames'),
      'ConnectionPanel bleDeviceNames',
    ) ?? {};
  return cache[deviceId] ?? null;
}

function resolveLastBleIdentity(
  last: LastConnection | null,
  protocol: MeshProtocol,
): BlePickerIdentity | null {
  // Do not borrow another row's remembered BLE id when this record only has a MAC.
  const deviceId =
    last?.bleDeviceId?.trim() || (last == null ? (loadLastBleDevice(protocol) ?? '') : '');
  if (!deviceId && !last?.bleMac) return null;
  const identity = resolveBlePickerIdentity({
    deviceId,
    address: last?.bleMac,
    cachedMac: deviceId ? getBleDeviceMac(deviceId) : null,
  });
  return identity.display ? identity : null;
}

/** BLE reconnect id from the row itself — never another row's remembered device. */
function resolveSavedBleConnectId(target: LastConnection): string | null {
  const deviceId = target.bleDeviceId?.trim();
  if (deviceId) return deviceId;
  const mac = target.bleMac?.trim();
  if (mac && isTwelveHexBleMac(mac)) return normalizeBleMac(mac);
  return null;
}

/** Accessible name for saved-device actions; append the endpoint identity only when it adds information. */
function savedDeviceActionName(primary: string, detail: string | null): string {
  const extra = detail?.trim();
  if (!extra) return primary;
  if (primary === extra) return primary;
  if (primary.toLowerCase().includes(extra.toLowerCase())) return primary;
  return `${primary} (${extra})`;
}

/** True when this saved row is the endpoint currently in use (show Connected, not Reconnect). */
function isActiveSavedConnection(
  entry: LastConnection,
  active: LastConnection | null,
  protocol: MeshProtocol,
): boolean {
  if (!active) return false;
  const activeKey = connectionHistoryIdentityKey(active, protocol);
  const entryKey = connectionHistoryIdentityKey(entry, protocol);
  if (!activeKey || !entryKey) return false;
  return activeKey === entryKey;
}

const LETS_MESH_USERNAME_SYNC_DEBOUNCE_MS = 100;

function loadMqttSettings(): MQTTSettings {
  return loadProtocolMqttSettings('meshtastic');
}

function loadMeshcoreMqttSettings(): MQTTSettings {
  return loadProtocolMqttSettings('meshcore');
}

function loadMeshcomMqttSettings(): MQTTSettings {
  return loadProtocolMqttSettings('meshcom');
}

export interface Props {
  state: DeviceState;
  onConnect: RfConnectFn;
  onAutoConnect: RfConnectAutomaticFn;
  onDisconnect: () => Promise<void>;
  mqttStatus: MQTTStatus;
  /** The drop was unexpected; the MQTT tile then reads as an error, like the status bar. */
  mqttConnectionLoss?: boolean;
  myNodeLabel?: string;
  /** Radio's own long name/callsign for Saved devices rows (serial / WiFi; BLE uses its own name). */
  myNodeName?: string;
  /** Connected MeshCore radio's stable key (public key hex); keys the saved WADAMESH console address. */
  radioKey?: string;
  protocol: MeshProtocol;
  manualAddContacts?: boolean;
  onToggleManualContacts?: (manual: boolean) => Promise<void>;
  firmwareCheckState?: FirmwareCheckResult;
  onOpenFirmwareReleases?: () => void;
  /** MeshCore: export private key from connected radio when MQTT identity cache is incomplete. */
  ensureMeshcoreMqttIdentity?: () => Promise<boolean>;
  /** Reticulum: start or restart the AGPL sidecar stack. */
  onStartReticulumStack?: () => Promise<void>;
  /** Reticulum: open Network tab RMAP discovery settings. */
  onOpenReticulumRmapSettings?: () => void;
  /** Reticulum: open App tab GPS settings for RMAP coordinates. */
  onOpenAppGpsSettings?: () => void;
  /** Reticulum: open Admin Bluetooth for USB Clear paired / Start pairing. */
  onOpenAdminBluetooth?: () => void;
  onOpenReticulumSetupDestination?: (destination: ReticulumSetupDestination) => boolean;
  /** TAK server summary for the link tiles; omitted when the protocol has no TAK panel. */
  tak?: ConnectionTakSummary;
  /** False when the Connection tab is parked hidden; pauses background link/interface polling. */
  isActive?: boolean;
}

interface LoraConnectionPanelProps extends Props {
  hidden: boolean;
}

/** "1200D35FA9246B15…7F9F81F3F92F6B4AEE65": enough of a 64-char key to recognize it. */
function shortenClientKey(hex: string): string {
  return hex.length > 40 ? `${hex.slice(0, 16)}…${hex.slice(-20)}` : hex;
}

/** `RfConnectFn` and `RfConnectAutomaticFn` without their rules for the arguments. */
type OpenAnyRadio = (...args: unknown[]) => Promise<void>;

function LoraConnectionPanelImpl({
  state,
  onConnect: openRadio,
  onAutoConnect: openRadioAutomatically,
  onDisconnect,
  mqttStatus,
  mqttConnectionLoss = false,
  myNodeLabel,
  myNodeName,
  radioKey,
  protocol,
  manualAddContacts,
  onToggleManualContacts,
  firmwareCheckState,
  onOpenFirmwareReleases,
  ensureMeshcoreMqttIdentity,
  tak,
  isActive = true,
  hidden,
}: LoraConnectionPanelProps) {
  const { t } = useTranslation();
  const capabilities = useRadioProvider(protocol);
  const parentIconTrigger = useParentIconTrigger();
  const use24HourTime = useTimeFormatStore((s) => s.use24HourTime);
  const letsMeshUsernameSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    runConnectionPanelStorageMigrations();
  }, []);

  const [connectionType, setConnectionType] = useState<ConnectionType>('ble');
  const [httpAddress, setHttpAddress] = useState(() => {
    const last = loadLastConnection(protocol);
    if (
      last?.httpAddress &&
      (last.type === 'http' || last.type === 'udp' || last.type === 'netconsole')
    ) {
      return last.httpAddress;
    }
    // MeshCom EXTUDP / KISS / NET Console need a real gateway address; never prefill the
    // KISS loopback port, which is meaningless for UDP and misleads on first run.
    return protocol === 'meshcom' ? '' : 'meshtastic.local';
  });
  const [tcpAddress, setTcpAddress] = useState(() => {
    // Meshtastic native TCP only — MeshCom KISS uses httpAddress / host:port fields.
    if (protocol !== 'meshtastic') return 'meshtastic.local:4403';
    const last = loadLastConnection(protocol);
    return last?.type === 'tcp' && last.httpAddress ? last.httpAddress : 'meshtastic.local:4403';
  });
  const [tcpHost, setTcpHost] = useState(() => {
    const last = loadLastConnection(protocol);
    if (
      last?.httpAddress &&
      (protocol === 'meshcore' || protocol === 'meshcom') &&
      (last.type === 'http' || last.type === 'tcp' || last.type === 'udp')
    ) {
      if (protocol === 'meshcore') {
        const wsForm = splitCompanionWsForForm(last.httpAddress);
        if (wsForm) return wsForm.host;
      }
      return parseTcpAddress(last.httpAddress).host;
    }
    return 'localhost';
  });
  const [tcpPortStr, setTcpPortStr] = useState<string>(() => {
    const last = loadLastConnection(protocol);
    if (last?.type === 'http' && last.httpAddress && protocol === 'meshcore') {
      const wsForm = splitCompanionWsForForm(last.httpAddress);
      if (wsForm) return wsForm.port;
      return String(parseTcpAddress(last.httpAddress).port);
    }
    if (
      last?.httpAddress &&
      protocol === 'meshcom' &&
      (last.type === 'http' || last.type === 'udp')
    ) {
      return String(parseTcpAddress(last.httpAddress).port);
    }
    return protocol === 'meshcom' ? '8001' : '5000';
  });
  const [tcpPortTouched, setTcpPortTouched] = useState<boolean>(() => {
    const last = loadLastConnection(protocol);
    if (last?.type === 'http' && last.httpAddress && protocol === 'meshcore') {
      if (splitCompanionWsForForm(last.httpAddress)) return true;
      return parseTcpAddress(last.httpAddress).port !== 5000;
    }
    return false;
  });
  const tcpPort = parseTcpPortFromString(tcpPortStr, protocol === 'meshcom' ? 8001 : 5000);
  // MeshCore accepts raw TCP (default 5000) or a WebSocket companion URL for WADAMESH/meshcomod.
  // Keep the host + port fields, but do not append a second port to a pasted ws:// URL.
  const meshcoreHostAddress = composeCompanionWsHostAddress(
    tcpHost,
    tcpPortStr,
    tcpPortTouched,
    tcpPort,
  );
  const [error, setError] = useState<string | null>(null);
  const [errorHelpTopicId, setErrorHelpTopicId] = useState<string | null>(null);
  useEffect(() => {
    if (!error) setErrorHelpTopicId(null);
  }, [error]);
  const [connecting, setConnecting] = useState(false);
  const [connectionStage, setConnectionStage] = useState('');
  const activeConnectStage = connectStageIdFromKey(connectionStage);
  // Mirror the panel's connect stage into the diagnostics store so the trace, the troubleshooter,
  // and the stepper agree on where a stalled connect stopped. Cleared when the attempt ends.
  useEffect(() => {
    setConnectStage(protocol, activeConnectStage);
  }, [protocol, activeConnectStage]);
  /** The radio "Remove & Re-pair Device" is offered for, for each protocol. */
  const [rePairDeviceIds, setRePairDeviceIds] = useState<
    Partial<Record<MeshProtocol, string | null>>
  >({});
  const rePairDeviceId = rePairDeviceIds[protocol] ?? null;
  const setRePairDeviceId = useCallback(
    (deviceId: string | null) => {
      setRePairDeviceIds((prev) => ({ ...prev, [protocol]: deviceId }));
    },
    [protocol],
  );
  const [showPinPrompt, setShowPinPrompt] = useState(false);
  const [manualPairingFallback, setManualPairingFallback] = useState(false);
  const [pinInputValue, setPinInputValue] = useState('');
  const activeHostAddress =
    protocol === 'meshcore'
      ? meshcoreHostAddress
      : protocol === 'meshcom'
        ? httpAddress
        : connectionType === 'tcp' || state.connectionType === 'tcp'
          ? tcpAddress
          : httpAddress;
  // ─── MQTT settings state ───────────────────────────────────────
  const [mqttSettings, setMqttSettings] = useState<MQTTSettings>(loadMqttSettings);
  const [meshcoreMqttSettings, setMeshcoreMqttSettings] =
    useState<MQTTSettings>(loadMeshcoreMqttSettings);
  const [meshcomMqttSettings, setMeshcomMqttSettings] =
    useState<MQTTSettings>(loadMeshcomMqttSettings);
  const [showMqttPassword, setShowMqttPassword] = useState(false);
  const [meshcomNodePassword, setMeshcomNodePassword] = useState('');
  const [showMeshcomNodePassword, setShowMeshcomNodePassword] = useState(false);
  // Load/clear the MeshCom node password for the currently selected host + transport.
  useEffect(() => {
    if (protocol !== 'meshcom') {
      setMeshcomNodePassword('');
      return;
    }
    const authTransport = meshcomAuthTransportFromConnectionType(connectionType);
    if (!authTransport) {
      setMeshcomNodePassword('');
      return;
    }
    setMeshcomNodePassword(getMeshcomNodePasswd(authTransport, httpAddress));
  }, [protocol, connectionType, httpAddress]);
  const [mqttError, setMqttError] = useState<string | null>(null);
  const [mqttHelpTopicId, setMqttHelpTopicId] = useState<string | null>(null);
  useEffect(() => {
    if (!mqttError) setMqttHelpTopicId(null);
  }, [mqttError]);
  const [mqttWarning, setMqttWarning] = useState<string | null>(null);
  const [channelPskWarn, setChannelPskWarn] = useState<string | null>(null);
  const [channelPskDraft, setChannelPskDraft] = useState(() =>
    formatChannelPskInput(
      (protocol === 'meshcore'
        ? loadMeshcoreMqttSettings()
        : protocol === 'meshcom'
          ? loadMeshcomMqttSettings()
          : loadMqttSettings()
      ).channelPsks,
    ),
  );
  const mqttSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const meshcoreMqttSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const meshcomMqttSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mqttSettingsRef = useRef(mqttSettings);
  mqttSettingsRef.current = mqttSettings;
  const meshcoreMqttSettingsRef = useRef(meshcoreMqttSettings);
  meshcoreMqttSettingsRef.current = meshcoreMqttSettings;
  const meshcomMqttSettingsRef = useRef(meshcomMqttSettings);
  meshcomMqttSettingsRef.current = meshcomMqttSettings;
  const [meshcorePreset, setMeshcorePreset] = useState<MeshcoreMqttPreset>(() =>
    readStoredMeshcoreMqttPreset(),
  );
  // ─── MeshCore analyzer feeds (publish-only extra brokers) ──────────
  const [meshcoreFeeds, setMeshcoreFeeds] = useState<MeshcoreMqttFeed[]>(() =>
    loadMeshcoreMqttFeeds(),
  );
  const [meshcoreChatName, setMeshcoreChatName] = useState(() => loadMeshcoreMqttChatName());
  const meshcoreFeedsRef = useRef(meshcoreFeeds);
  meshcoreFeedsRef.current = meshcoreFeeds;
  const meshcoreChatConfigured =
    Boolean(meshcoreMqttSettings.server.trim()) || meshcorePreset !== 'custom';
  const meshcoreChatLabel =
    meshcoreChatName.trim() ||
    (meshcorePreset === 'custom'
      ? meshcoreMqttSettings.server.trim() || t('connectionPanel.meshcoreFeeds.chatOption')
      : meshcorePresetLabel(t, meshcorePreset));
  const [meshcoreEditorTarget, setMeshcoreEditorTarget] = useState<string | null>(null);
  const [meshcoreFeedError, setMeshcoreFeedError] = useState<string | null>(null);
  const meshcoreFeedsSectionRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    // A closed section must not hide why a feed failed.
    if (meshcoreFeedError && meshcoreFeedsSectionRef.current) {
      meshcoreFeedsSectionRef.current.open = true;
    }
  }, [meshcoreFeedError]);
  const [meshcoreEditorNonce, setMeshcoreEditorNonce] = useState(0);
  const meshcoreFeedStatuses = useMeshcoreMqttFeedStatusStore((s) => s.statuses);
  const meshtasticFeedStatuses = useMeshtasticMqttFeedStatusStore((s) => s.statuses);
  // Reconnect applies edited settings, so only offer it when something actually changed.
  const [meshcoreDirtyConnections, setMeshcoreDirtyConnections] = useState<Record<string, boolean>>(
    {},
  );
  const meshcoreFeedRevisionRef = useRef<Record<string, number>>({});
  const meshcoreFeedAttemptRef = useRef<Record<string, number>>({});
  const meshcoreAttemptSeqRef = useRef(0);
  const markMeshcoreDirty = useCallback((connectionId: string) => {
    setMeshcoreDirtyConnections((prev) =>
      prev[connectionId] ? prev : { ...prev, [connectionId]: true },
    );
  }, []);
  const clearMeshcoreDirty = useCallback((connectionId: string) => {
    setMeshcoreDirtyConnections((prev) => {
      if (!prev[connectionId]) return prev;
      return Object.fromEntries(Object.entries(prev).filter(([id]) => id !== connectionId));
    });
  }, []);
  // Bumped when a preset selection is cancelled (Ripple / Colorado confirm) so the controlled
  // <select> remounts and re-applies `meshcorePreset`, discarding the user's cancelled choice.
  const [meshcorePresetSelectNonce, setMeshcorePresetSelectNonce] = useState(0);
  const [coloradoRegionGateOpen, setColoradoRegionGateOpen] = useState(false);
  const [meshtasticPreset, setMeshtasticPreset] = useState<'official-plain' | 'liam' | 'custom'>(
    () => {
      const s = loadMqttSettings();
      if (isLiamBrokerSettings(s)) return 'liam';
      if (!isMeshtasticOfficialBrokerSettings(s)) return 'custom';
      if (s.port === 1883) return 'official-plain';
      return 'custom';
    },
  );
  const [mqttProfiles, setMqttProfiles] = useState<MqttProfile[]>(() =>
    loadMqttProfiles('meshtastic'),
  );
  const mqttProfilesRef = useRef(mqttProfiles);
  mqttProfilesRef.current = mqttProfiles;
  const persistedMqttProfilesRef = useRef(mqttProfiles);
  const mqttProfileSaveRequestRef = useRef(0);
  const [meshcomMqttProfiles, setMeshcomMqttProfiles] = useState<MqttProfile[]>(() =>
    loadMqttProfiles('meshcom'),
  );
  const meshcomMqttProfilesRef = useRef(meshcomMqttProfiles);
  meshcomMqttProfilesRef.current = meshcomMqttProfiles;
  const persistedMeshcomMqttProfilesRef = useRef(meshcomMqttProfiles);
  const meshcomMqttProfileSaveRequestRef = useRef(0);
  // Profile chosen while connected whose broker/credentials differ; applied once MQTT disconnects
  // so the live session's settings and matched profile stay accurate.
  const [pendingMqttProfile, setPendingMqttProfile] = useState<MqttProfile | null>(null);
  const activeMqttProfile = useMemo(
    () =>
      protocol === 'meshcom'
        ? matchMqttProfile(meshcomMqttProfiles, meshcomMqttSettings)
        : matchMqttProfile(mqttProfiles, mqttSettings),
    [protocol, meshcomMqttProfiles, meshcomMqttSettings, mqttProfiles, mqttSettings],
  );
  const updateMqttProfiles = (next: MqttProfile[]) => {
    const requestId = ++mqttProfileSaveRequestRef.current;
    mqttProfilesRef.current = next;
    setMqttProfiles(next);
    void saveMqttProfiles(next, 'meshtastic')
      .then(() => {
        persistedMqttProfilesRef.current = next;
      })
      .catch((e: unknown) => {
        console.warn(
          'mcL0398 [ConnectionPanel] MQTT profile persistence failed ' + errLikeToLogString(e),
        );
        if (mqttProfileSaveRequestRef.current === requestId) {
          const persisted = persistedMqttProfilesRef.current;
          mqttProfilesRef.current = persisted;
          setMqttProfiles(persisted);
        }
      });
  };
  const updateMeshcomMqttProfiles = (next: MqttProfile[]) => {
    const requestId = ++meshcomMqttProfileSaveRequestRef.current;
    meshcomMqttProfilesRef.current = next;
    setMeshcomMqttProfiles(next);
    void saveMqttProfiles(next, 'meshcom')
      .then(() => {
        persistedMeshcomMqttProfilesRef.current = next;
      })
      .catch((e: unknown) => {
        console.warn(
          'mcL0399 [ConnectionPanel] MeshCom MQTT profile persistence failed ' +
            errLikeToLogString(e),
        );
        if (meshcomMqttProfileSaveRequestRef.current === requestId) {
          const persisted = persistedMeshcomMqttProfilesRef.current;
          meshcomMqttProfilesRef.current = persisted;
          setMeshcomMqttProfiles(persisted);
        }
      });
  };
  // Async topic updates apply only if they are still the latest selection on a live session.
  const mqttProfileRequestRef = useRef(0);
  const mqttStatusRef = useRef(mqttStatus);
  useEffect(() => {
    mqttStatusRef.current = mqttStatus;
    // Replies from a prior session must not apply after a reconnect.
    if (mqttStatus !== 'connected') mqttProfileRequestRef.current++;
  }, [mqttStatus]);
  const applyMeshtasticMqttProfile = (profile: MqttProfile) => {
    // An in-flight connect already captured the current settings.
    if (mqttStatus === 'connecting') return;
    const requestId = ++mqttProfileRequestRef.current;
    const next = applyMqttProfile(mqttSettings, profile);
    const effect = mqttProfileApplyEffect(mqttSettings, next);
    if (mqttStatus === 'connected' && effect === 'reconnect') {
      setPendingMqttProfile(profile);
      return;
    }
    if (mqttStatus === 'connected' && effect === 'topicPrefix') {
      const topicPrefix = normalizeLiveTopicPrefix(next.topicPrefix);
      if (topicPrefix == null) {
        console.warn(
          'mcL0400 [ConnectionPanel] MQTT profile topic prefix rejected for live session',
        );
        return;
      }
      // Settings follow the live subscription only once main accepts the new prefix.
      void window.electronAPI.mqtt
        .updateTopicPrefix({ topicPrefix })
        .then(() => {
          if (
            requestId !== mqttProfileRequestRef.current ||
            mqttStatusRef.current !== 'connected'
          ) {
            return;
          }
          setPendingMqttProfile(null);
          setMeshtasticPreset('custom');
          setMqttSettings((prev) => ({ ...applyMqttProfile(prev, profile), topicPrefix }));
        })
        .catch((e: unknown) => {
          console.warn(
            'mcL0401 [ConnectionPanel] mqtt.updateTopicPrefix failed ' + errLikeToLogString(e),
          );
        });
      return;
    }
    setPendingMqttProfile(null);
    setMeshtasticPreset('custom');
    setMqttSettings(next);
  };

  useEffect(() => {
    if (mqttStatus !== 'disconnected' || !pendingMqttProfile) return;
    if (protocol === 'meshcom') {
      setMeshcomMqttSettings((prev) => applyMqttProfile(prev, pendingMqttProfile));
    } else {
      setMeshtasticPreset('custom');
      setMqttSettings((prev) => applyMqttProfile(prev, pendingMqttProfile));
    }
    setPendingMqttProfile(null);
  }, [mqttStatus, pendingMqttProfile, protocol]);

  const applyMeshcomMqttProfile = (profile: MqttProfile) => {
    if (mqttStatus === 'connecting') return;
    const next = applyMqttProfile(meshcomMqttSettings, profile);
    const effect = mqttProfileApplyEffect(meshcomMqttSettings, next);
    // MeshCom has no live topicPrefix IPC — any live change needs reconnect.
    if (mqttStatus === 'connected' && effect !== 'none') {
      setPendingMqttProfile(profile);
      return;
    }
    setPendingMqttProfile(null);
    setMeshcomMqttSettings(next);
  };

  // Persist Meshtastic MQTT settings with debounce
  useEffect(() => {
    if (mqttSaveTimerRef.current) clearTimeout(mqttSaveTimerRef.current);
    mqttSaveTimerRef.current = setTimeout(() => {
      persistMqttSettingsIfChanged(MESHTASTIC_MQTT_SETTINGS_KEY, mqttSettingsRef.current);
      mqttSaveTimerRef.current = null;
    }, 300);
    return () => {
      if (mqttSaveTimerRef.current) {
        clearTimeout(mqttSaveTimerRef.current);
        mqttSaveTimerRef.current = null;
      }
    };
  }, [mqttSettings]);

  useEffect(() => {
    const flushMeshtasticMqtt = () => {
      flushPendingMqttSave(mqttSaveTimerRef, MESHTASTIC_MQTT_SETTINGS_KEY, mqttSettingsRef.current);
    };
    window.addEventListener('beforeunload', flushMeshtasticMqtt);
    return () => {
      window.removeEventListener('beforeunload', flushMeshtasticMqtt);
      flushPendingMqttSave(mqttSaveTimerRef, MESHTASTIC_MQTT_SETTINGS_KEY, mqttSettingsRef.current);
    };
  }, []);

  // Persist MeshCore preset selection
  useEffect(() => {
    setRendererStorageItem('mesh-client:mqttPreset:meshcore', meshcorePreset);
  }, [meshcorePreset]);

  // Persist analyzer feeds (metadata sync + credentials via the secure service). Skip the first
  // render so a tab switch does not rewrite an unchanged feed list.
  const meshcoreFeedsHydratedRef = useRef(false);
  /** Skip one persist after mesh-profile MQTT rebound reloads feeds from storage. */
  const suppressMeshcoreFeedPersistRef = useRef(false);
  useEffect(() => {
    if (!meshcoreFeedsHydratedRef.current) {
      meshcoreFeedsHydratedRef.current = true;
      return;
    }
    if (suppressMeshcoreFeedPersistRef.current) {
      suppressMeshcoreFeedPersistRef.current = false;
      return;
    }
    void persistMeshcoreMqttFeeds(meshcoreFeeds, meshcoreChatName).catch((e: unknown) => {
      setMeshcoreFeedError(t('connectionPanel.meshcoreFeeds.saveFailed'));
      console.warn('mcL1514 [ConnectionPanel] feed persist failed ' + errLikeToLogString(e));
    });
  }, [meshcoreFeeds, meshcoreChatName, t]);

  // One-time Colorado region gate for existing Colorado MQTT users (blocks auto-launch until ack)
  useEffect(() => {
    if (protocol !== 'meshcore') return;
    if (meshcoreMqttNeedsColoradoRegionAck()) {
      setColoradoRegionGateOpen(true);
    }
  }, [protocol]);

  // Persist MeshCore MQTT settings with debounce
  useEffect(() => {
    if (meshcoreMqttSaveTimerRef.current) clearTimeout(meshcoreMqttSaveTimerRef.current);
    meshcoreMqttSaveTimerRef.current = setTimeout(() => {
      persistMqttSettingsIfChanged(
        getMqttSettingsStorageKey('meshcore'),
        meshcoreMqttSettingsRef.current,
      );
      meshcoreMqttSaveTimerRef.current = null;
    }, 300);
    return () => {
      if (meshcoreMqttSaveTimerRef.current) {
        clearTimeout(meshcoreMqttSaveTimerRef.current);
        meshcoreMqttSaveTimerRef.current = null;
      }
    };
  }, [meshcoreMqttSettings]);

  useEffect(() => {
    const flushMeshcoreMqtt = () => {
      flushPendingMqttSave(
        meshcoreMqttSaveTimerRef,
        getMqttSettingsStorageKey('meshcore'),
        meshcoreMqttSettingsRef.current,
      );
    };
    window.addEventListener('beforeunload', flushMeshcoreMqtt);
    return () => {
      window.removeEventListener('beforeunload', flushMeshcoreMqtt);
      flushPendingMqttSave(
        meshcoreMqttSaveTimerRef,
        getMqttSettingsStorageKey('meshcore'),
        meshcoreMqttSettingsRef.current,
      );
    };
  }, []);

  // Persist MeshCom MQTT settings with debounce
  useEffect(() => {
    if (meshcomMqttSaveTimerRef.current) clearTimeout(meshcomMqttSaveTimerRef.current);
    meshcomMqttSaveTimerRef.current = setTimeout(() => {
      persistMqttSettingsIfChanged(MESHCOM_MQTT_SETTINGS_KEY, meshcomMqttSettingsRef.current);
      meshcomMqttSaveTimerRef.current = null;
    }, 300);
    return () => {
      if (meshcomMqttSaveTimerRef.current) {
        clearTimeout(meshcomMqttSaveTimerRef.current);
        meshcomMqttSaveTimerRef.current = null;
      }
    };
  }, [meshcomMqttSettings]);

  useEffect(() => {
    const flushMeshcomMqtt = () => {
      flushPendingMqttSave(
        meshcomMqttSaveTimerRef,
        MESHCOM_MQTT_SETTINGS_KEY,
        meshcomMqttSettingsRef.current,
      );
    };
    window.addEventListener('beforeunload', flushMeshcomMqtt);
    return () => {
      window.removeEventListener('beforeunload', flushMeshcomMqtt);
      flushPendingMqttSave(
        meshcomMqttSaveTimerRef,
        MESHCOM_MQTT_SETTINGS_KEY,
        meshcomMqttSettingsRef.current,
      );
    };
  }, []);

  // Listen for MQTT events from main process (dual-mode: only errors for the active protocol)
  useEffect(() => {
    return window.electronAPI.mqtt.onError(({ error, protocol: mqttProtocol, connectionId }) => {
      if (mqttProtocol !== protocol) return;
      // Meshtastic publish-only feed errors are shown by MeshtasticMqttFeedsSection.
      if (protocol === 'meshtastic' && connectionId) return;
      // Observer errors are shown beside each analyzer by MeshcoreObserverSection.
      if (connectionId && isMeshcoreObserverConnectionId(connectionId)) return;
      if (connectionId) markMeshcoreDirty(connectionId);
      const meshcoreHint =
        protocol === 'meshcore'
          ? translateMeshcoreUserMessage(t, meshcoreMqttUserFacingHint(error))
          : null;
      // Analyzer feeds: feed-list error surface + dirty reconnect — not the chat MQTT card.
      if (
        protocol === 'meshcore' &&
        connectionId != null &&
        connectionId !== MESHCORE_MQTT_CHAT_CONNECTION_ID
      ) {
        if (meshcoreHint) {
          const feed = meshcoreFeedsRef.current.find((current) => current.id === connectionId);
          const name = feed?.name.trim() || t('connectionPanel.meshcoreFeeds.unnamedFeed');
          setMeshcoreFeedError(
            t('connectionPanel.meshcoreFeeds.brokerError', { name, reason: meshcoreHint }),
          );
        }
        return;
      }
      const msg =
        meshcoreHint ?? (protocol === 'meshcom' ? error : meshtasticMqttErrorUserHint(error, t));
      const topicId = helpTopicIdFromMqttErrorMessage(error);
      setMqttError(msg);
      setMqttHelpTopicId(topicId);
      if (topicId) pushHelpAwareErrorToast(msg, topicId, 6000, protocol);
    });
  }, [protocol, t, markMeshcoreDirty]);
  useEffect(() => {
    return window.electronAPI.mqtt.onWarning(
      ({ warning, protocol: mqttProtocol, connectionId }) => {
        if (mqttProtocol !== protocol) return;
        // Publish-only feed warnings must not appear on the primary broker card.
        if (protocol === 'meshtastic' && connectionId) return;
        setMqttWarning(
          protocol === 'meshcore'
            ? translateMeshcoreUserMessage(t, meshcoreMqttUserFacingHint(warning))
            : warning,
        );
      },
    );
  }, [protocol, t]);

  // Clear MQTT error on reconnect attempt / success; leave it visible on disconnect so the user can read it.
  useEffect(() => {
    if (mqttStatus === 'connected' || mqttStatus === 'connecting') setMqttError(null);
    if (mqttStatus === 'disconnected') {
      setMqttWarning(null);
    }
    if (mqttStatus === 'connecting') setMqttWarning(null);
  }, [mqttStatus]);

  // Keep LetsMesh MQTT username in sync with imported MeshCore identity (v1_<64-hex public key>).
  useEffect(() => {
    const syncLetsMeshUsername = () => {
      if (protocol !== 'meshcore' || !isDeviceSigningMeshcorePreset(meshcorePreset)) return;
      const u = letsMeshMqttUsernameFromIdentity(readMeshcoreIdentity());
      if (!u) return;
      setMeshcoreMqttSettings((prev) => (prev.username === u ? prev : { ...prev, username: u }));
    };
    const scheduleSync = () => {
      if (letsMeshUsernameSyncTimerRef.current) {
        clearTimeout(letsMeshUsernameSyncTimerRef.current);
      }
      letsMeshUsernameSyncTimerRef.current = setTimeout(() => {
        letsMeshUsernameSyncTimerRef.current = null;
        syncLetsMeshUsername();
      }, LETS_MESH_USERNAME_SYNC_DEBOUNCE_MS);
    };
    syncLetsMeshUsername();
    window.addEventListener('meshclient:meshcoreIdentityUpdated', scheduleSync);
    return () => {
      window.removeEventListener('meshclient:meshcoreIdentityUpdated', scheduleSync);
      if (letsMeshUsernameSyncTimerRef.current) {
        clearTimeout(letsMeshUsernameSyncTimerRef.current);
        letsMeshUsernameSyncTimerRef.current = null;
      }
    };
  }, [protocol, meshcorePreset]);

  // Travel/mesh profile switch: flush debounced MQTT edits, then reload live MQTT UI from storage.
  useEffect(() => {
    const onFlush = () => {
      // Switching mesh profiles supersedes any pending MeshCore chat clear before it can commit.
      bumpMeshcoreChatRevision();
      flushPendingMqttSave(mqttSaveTimerRef, MESHTASTIC_MQTT_SETTINGS_KEY, mqttSettingsRef.current);
      flushPendingMqttSave(
        meshcoreMqttSaveTimerRef,
        getMqttSettingsStorageKey('meshcore'),
        meshcoreMqttSettingsRef.current,
      );
      flushPendingMqttSave(
        meshcomMqttSaveTimerRef,
        MESHCOM_MQTT_SETTINGS_KEY,
        meshcomMqttSettingsRef.current,
      );
    };
    const onRebound = () => {
      bumpMeshcoreChatRevision();
      const nextMt = loadMqttSettings();
      const nextMc = loadMeshcoreMqttSettings();
      const nextCm = loadMeshcomMqttSettings();
      setMqttSettings(nextMt);
      setMeshcoreMqttSettings(nextMc);
      setMeshcomMqttSettings(nextCm);
      const nextMtProfiles = loadMqttProfiles('meshtastic');
      mqttProfilesRef.current = nextMtProfiles;
      persistedMqttProfilesRef.current = nextMtProfiles;
      setMqttProfiles(nextMtProfiles);
      const nextCmProfiles = loadMqttProfiles('meshcom');
      meshcomMqttProfilesRef.current = nextCmProfiles;
      persistedMeshcomMqttProfilesRef.current = nextCmProfiles;
      setMeshcomMqttProfiles(nextCmProfiles);
      suppressMeshcoreFeedPersistRef.current = true;
      setMeshcoreFeeds(loadMeshcoreMqttFeeds());
      setMeshcoreChatName(loadMeshcoreMqttChatName());
      setMeshcorePreset(readStoredMeshcoreMqttPreset());
      setMeshcoreEditorTarget(null);
      setMeshcoreFeedError(null);
      setMeshcoreDirtyConnections({});
      if (isLiamBrokerSettings(nextMt)) setMeshtasticPreset('liam');
      else if (!isMeshtasticOfficialBrokerSettings(nextMt)) setMeshtasticPreset('custom');
      else if (nextMt.port === 1883) setMeshtasticPreset('official-plain');
      else setMeshtasticPreset('custom');
    };
    window.addEventListener(MESH_PROFILE_MQTT_FLUSH_EVENT, onFlush);
    window.addEventListener(MESH_PROFILE_MQTT_REBOUND_EVENT, onRebound);
    return () => {
      window.removeEventListener(MESH_PROFILE_MQTT_FLUSH_EVENT, onFlush);
      window.removeEventListener(MESH_PROFILE_MQTT_REBOUND_EVENT, onRebound);
    };
  }, []);

  const [hasPrivateKey, setHasPrivateKey] = useState(() => meshcoreIdentityHasPrivateKey());
  const meshcoreClientKeyHex = hasPrivateKey
    ? (meshcoreClientKeyHexFromIdentity(readMeshcoreIdentity()) ?? '')
    : '';
  useEffect(() => {
    const sync = () => {
      setHasPrivateKey(meshcoreIdentityHasPrivateKey());
    };
    window.addEventListener('meshclient:meshcoreIdentityUpdated', sync);
    return () => {
      window.removeEventListener('meshclient:meshcoreIdentityUpdated', sync);
    };
  }, []);

  // The dropdown can point the editor at the chat broker or one analyzer feed.
  const editingMeshcoreFeed =
    protocol === 'meshcore' &&
    meshcoreEditorTarget !== null &&
    meshcoreEditorTarget !== MESHCORE_MQTT_CHAT_CONNECTION_ID
      ? (meshcoreFeeds.find((feed) => feed.id === meshcoreEditorTarget) ?? null)
      : null;
  const activeMeshcorePreset: MeshcoreMqttPreset = editingMeshcoreFeed
    ? editingMeshcoreFeed.preset
    : meshcorePreset;
  const setActiveMeshcorePreset = (preset: MeshcoreMqttPreset) => {
    if (editingMeshcoreFeed) {
      setMeshcoreFeeds((prev) =>
        prev.map((feed) => (feed.id === editingMeshcoreFeed.id ? { ...feed, preset } : feed)),
      );
      return;
    }
    setMeshcorePreset(preset);
  };

  const activeMqttSettings =
    protocol === 'meshcore'
      ? editingMeshcoreFeed
        ? editingMeshcoreFeed.settings
        : meshcoreMqttSettings
      : protocol === 'meshcom'
        ? meshcomMqttSettings
        : mqttSettings;
  const editingMeshcoreFeedId = editingMeshcoreFeed?.id ?? null;
  const mqttEditTargetRef = useRef<{ protocol: MeshProtocol; feedId: string | null }>(null);
  mqttEditTargetRef.current = { protocol, feedId: editingMeshcoreFeedId };
  /** Edit the chat connection (`null`) or one feed, whichever the open editor is on. */
  const setMeshcoreConnectionSettings = useCallback(
    (feedId: string | null, value: React.SetStateAction<MQTTSettings>) => {
      if (feedId === null && isMeshcoreChatClearInFlight()) return;
      markMeshcoreDirty(feedId ?? MESHCORE_MQTT_CHAT_CONNECTION_ID);
      if (feedId === null) {
        bumpMeshcoreChatRevision();
        setMeshcoreMqttSettings(value);
        return;
      }
      meshcoreFeedRevisionRef.current[feedId] = (meshcoreFeedRevisionRef.current[feedId] ?? 0) + 1;
      setMeshcoreFeeds((prev) =>
        prev.map((feed) => {
          if (feed.id !== feedId) return feed;
          const next = typeof value === 'function' ? value(feed.settings) : value;
          return { ...feed, settings: next };
        }),
      );
    },
    [markMeshcoreDirty, setMeshcoreMqttSettings],
  );
  const setActiveMqttSettings = useCallback<React.Dispatch<React.SetStateAction<MQTTSettings>>>(
    (value) => {
      const target = mqttEditTargetRef.current;
      if (!target) return;
      if (target.protocol === 'meshcore') setMeshcoreConnectionSettings(target.feedId, value);
      else if (target.protocol === 'meshcom') setMeshcomMqttSettings(value);
      else setMqttSettings(value);
    },
    [setMeshcoreConnectionSettings, setMeshcomMqttSettings, setMqttSettings],
  );
  const activeMqttTls = mqttUsesTls(activeMqttSettings);
  const { focusedIdentityId } = useActiveMeshIdentity(protocol);
  const radioModuleConfigs = useDeviceStore((s) =>
    protocol === 'meshtastic' && focusedIdentityId
      ? (s.devices[focusedIdentityId]?.moduleConfigs ?? null)
      : null,
  );
  const radioMqttRoot =
    protocol === 'meshtastic' && state.status === 'configured' && radioModuleConfigs
      ? meshtasticRadioMqttRootFromModuleConfigs(radioModuleConfigs)
      : null;
  const radioMqttRootDiverges =
    radioMqttRoot != null &&
    meshtasticMqttTopicPrefixesDiverge(activeMqttSettings.topicPrefix, radioMqttRoot);
  const showMqttOnlyChannelPskIndexHint =
    protocol === 'meshtastic' &&
    state.status !== 'configured' &&
    !manualChannelPsksDeclareSlotIndices(parseChannelPskInput(channelPskDraft));

  const updateMqtt = <K extends keyof MQTTSettings>(
    key: K,
    value: MQTTSettings[K],
    affectsPreset = true,
  ) => {
    if (affectsPreset) {
      if (protocol === 'meshcore') {
        setActiveMeshcorePreset('custom');
      } else if (protocol === 'meshtastic') {
        setMeshtasticPreset('custom');
      }
    }
    setActiveMqttSettings((prev) => {
      const next = { ...prev, [key]: value };
      if (key === 'autoLaunch' && !editingMeshcoreFeed) {
        persistMqttSettingsIfChanged(getMqttSettingsStorageKey(protocol), next);
      }
      return next;
    });
  };

  useEffect(() => {
    setChannelPskDraft(formatChannelPskInput(activeMqttSettings.channelPsks));
  }, [protocol, activeMqttSettings.channelPsks]);

  const commitChannelPskDraft = useCallback((): string[] => {
    const lines = parseChannelPskInput(channelPskDraft);
    setActiveMqttSettings((prev) => ({
      ...prev,
      channelPsks: lines.length > 0 ? lines : undefined,
    }));
    const validation = validateChannelPskEntries(lines);
    if (validation === 'invalidLength') {
      setChannelPskWarn(t('connectionPanel.channelPsksInvalidLength'));
    } else if (validation === 'invalidBase64') {
      setChannelPskWarn(t('connectionPanel.channelPsksInvalidBase64'));
    } else {
      setChannelPskWarn(null);
    }
    return lines;
  }, [channelPskDraft, t, setActiveMqttSettings]);

  // ─── BLE device picker state ──────────────────────────────────
  const [bleDevices, setBleDevices] = useState<GattBleDevice[]>([]);
  const [showBlePicker, setShowBlePicker] = useState(false);
  /** True after the current manual GATT scan HTTP round-trip finished (empty or not). */
  const [bleScanFinished, setBleScanFinished] = useState(false);
  const [blePickerSort, setBlePickerSort] = useState(() => defaultPickerSort('ble'));
  const bleDeviceNamesCache = useMemo(() => {
    const parsed =
      parseStoredJson<Record<string, string>>(
        localStorage.getItem('mesh-client:bleDeviceNames'),
        'ConnectionPanel bleDeviceNames list',
      ) ?? {};
    const cache: Record<string, string> = {};
    for (const device of bleDevices) {
      const cached = parsed[device.deviceId];
      if (cached) cache[device.deviceId] = cached;
    }
    return cache;
  }, [bleDevices]);
  const bleDeviceMacsCache = useMemo(() => {
    const parsed = loadBleDeviceMacCache();
    const cache: Record<string, string> = {};
    for (const device of bleDevices) {
      const cached = parsed[device.deviceId];
      if (cached) cache[device.deviceId] = cached;
    }
    return cache;
  }, [bleDevices]);
  const getBlePickerName = useCallback(
    (device: GattBleDevice) => {
      const cached = bleDeviceNamesCache[device.deviceId];
      if (protocol === 'meshcom') {
        return meshcomBlePickerDisplayName(
          device.deviceId,
          device.deviceName,
          cached,
          blePickerDisplayName,
        );
      }
      return blePickerDisplayName(device.deviceId, device.deviceName, cached);
    },
    [bleDeviceNamesCache, protocol],
  );
  const getBlePickerId = useCallback((device: GattBleDevice) => device.deviceId, []);
  const getBlePickerRssi = useCallback((device: GattBleDevice) => device.rssi, []);
  const sortedBleDevices = useDebouncedPickerSort(
    bleDevices,
    blePickerSort.key,
    blePickerSort.dir,
    { getName: getBlePickerName, getId: getBlePickerId, getRssi: getBlePickerRssi },
  );
  // MeshCom reuses MeshCore NUS scan (unfiltered) — hide obvious RNode adverts so users
  // do not GATT-connect a Reticulum radio and get a silent HELLO (no MeshCom TYP JSON).
  const visibleBleDevices = useMemo(() => {
    if (protocol !== 'meshcom') return sortedBleDevices;
    return sortedBleDevices.filter((d) => !looksLikeRnodeBleName(d.deviceName));
  }, [protocol, sortedBleDevices]);
  const isLinux = window.electronAPI.getPlatform() === 'linux';
  const isWindows = window.electronAPI.getPlatform() === 'win32';
  // OS-specific: Windows (WinRT) and Linux (BlueZ agent) pair in-app through the sidecar; macOS
  // CoreBluetooth shows its own pairing dialog.
  const usesInAppBlePairing = (isWindows || isLinux) && capabilities.hasGattBleScanning;
  const [serialDeassertControlLines, setSerialDeassertControlLines] = useState(() =>
    loadSerialDeassertControlLines(),
  );

  // ─── Serial port picker state ─────────────────────────────────
  const [serialPorts, setSerialPorts] = useState<SerialPortInfo[]>([]);
  const [showSerialPicker, setShowSerialPicker] = useState(false);
  const [serialPickerSort, setSerialPickerSort] = useState(() => defaultPickerSort('serial'));
  const getSerialPickerName = useCallback(
    (port: SerialPortInfo) => getSerialPortNodeName(port.portId) ?? port.displayName,
    [],
  );
  const getSerialPickerId = useCallback((port: SerialPortInfo) => port.portId, []);
  const sortedSerialPorts = useMemo(
    () =>
      sortPickerItems(serialPorts, serialPickerSort.key, serialPickerSort.dir, {
        getName: getSerialPickerName,
        getId: getSerialPickerId,
      }),
    [
      getSerialPickerId,
      getSerialPickerName,
      serialPickerSort.dir,
      serialPickerSort.key,
      serialPorts,
    ],
  );

  // ─── Last connection + reconnect UI state ─────────────────────
  const [lastConnection, setLastConnection] = useState<LastConnection | null>(() =>
    loadLastConnection(protocol),
  );
  /**
   * Per-protocol endpoint for the live RF session (Saved-devices Connected badge).
   * Independent of MRU `lastConnection`, which delete/promote can rewrite while the radio stays up.
   * Keyed by protocol so switching tabs cannot reuse another protocol's live endpoint.
   */
  const [liveSessionByProtocol, setLiveSessionByProtocol] = useState<
    Partial<Record<MeshProtocol, LastConnection | null>>
  >({});
  const liveSessionEndpoint = liveSessionByProtocol[protocol] ?? null;
  /** In-flight BLE reconnect target — UI/RSSI only until configure promotes to MRU. */
  const [pendingBleReconnect, setPendingBleReconnect] = useState<LastConnection | null>(null);
  const [connectionHistory, setConnectionHistory] = useState<SavedConnection[]>(() =>
    loadConnectionHistory(protocol),
  );
  const bleHostSeedRssi = useMemo(() => {
    if (state.connectionType !== 'ble' && !(connecting && connectionType === 'ble')) {
      return null;
    }
    const id = lastConnection?.bleDeviceId ?? loadLastBleDevice(protocol);
    if (id) {
      const found = bleDevices.find((d) => d.deviceId === id);
      if (found?.rssi != null && Number.isFinite(found.rssi)) return found.rssi;
    }
    const stored = lastConnection?.bleRssi;
    return stored != null && Number.isFinite(stored) ? stored : null;
  }, [
    bleDevices,
    connecting,
    connectionType,
    lastConnection?.bleDeviceId,
    lastConnection?.bleRssi,
    protocol,
    state.connectionType,
  ]);
  const hostLinkMeter = useHostLinkMeter({
    protocol,
    connectionType: state.connectionType,
    status: state.status,
    hostAddress:
      state.connectionType === 'tcp'
        ? tcpAddress
        : state.connectionType === 'http'
          ? protocol === 'meshcore'
            ? meshcoreHostAddress
            : httpAddress
          : activeHostAddress,
    platform: window.electronAPI.getPlatform() as NodeJS.Platform,
    bleSeedRssi: bleHostSeedRssi,
    enabled: !hidden && isActive,
  });
  const autoConnectTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isAutoConnectingRef = useRef(false);
  const [isAutoConnecting, setIsAutoConnecting] = useState(false);
  const [autoConnectBleTarget, setAutoConnectBleTarget] = useState<string | null>(null);
  // Tracks BLE device name at selection time, used when saving LastConnection
  const lastSelectedBleNameRef = useRef<string | null>(null);
  // Advertised hardware address at selection time.
  const lastSelectedBleAddressRef = useRef<string | null>(null);
  // Tracks BLE device MAC for potential re-pairing on Linux, for each protocol
  const lastSelectedBleMacRef = useRef<Partial<Record<MeshProtocol, string>>>({});
  /**
   * Linux (BlueZ D-Bus) / Windows (WinRT in-app) pairing completes before opening the
   * sidecar GATT session.
   */
  const pendingPairBleDeviceRef = useRef<{ deviceId: string } | null>(null);
  /**
   * The saved Bluetooth radio that is being searched for or opened, on every platform. It owns the
   * progress view until it ends. Cancel, Disconnect and a newer connect clear this.
   */
  const windowsReconnectAttemptRef = useRef<object | null>(null);
  /**
   * Ownership generation for any connect attempt (manual Connect, Reconnect, Cancel). Advanced so a
   * stale BLE pairing probe cannot clear `connecting` / pending state after a later attempt —
   * including non-BLE connects and connects on another protocol, which share that state.
   */
  const connectOwnershipSeqRef = useRef(0);
  /** Newest attempt of each protocol: a connect on one does not replace a connect on another. */
  const connectOwnershipRef = useRef<Partial<Record<MeshProtocol, number>>>({});
  const takeConnectOwnership = useCallback((): number => {
    const ownership = ++connectOwnershipSeqRef.current;
    connectOwnershipRef.current[protocol] = ownership;
    // A saved Bluetooth radio still being scanned for must not open over this connect.
    windowsReconnectAttemptRef.current = null;
    return ownership;
  }, [protocol]);
  /** True when Cancel or a later connect replaced this one: log its error, show nothing. */
  const isReplacedConnect = useCallback(
    (ownership: number | undefined, err: unknown): boolean => {
      if (connectOwnershipRef.current[protocol] === ownership) return false;
      console.debug('[ConnectionPanel] replaced connect failed ' + errLikeToLogString(err));
      return true;
    },
    [protocol],
  );
  /** Saved-devices row id chosen for reconnect — configure updates that row instead of duplicating. */
  const pendingHistoryRowIdRef = useRef<string | null>(null);
  const clearPendingHistoryReplace = useCallback(() => {
    pendingHistoryRowIdRef.current = null;
  }, []);
  /** Monotonic source of BLE Connect attempt IDs (never reset on Cancel). */
  const manualBleScanAttemptSeqRef = useRef(0);
  /** Active manual BLE Connect attempt id; `0` when idle. Cancel / reset clears only this. */
  const manualBleScanAttemptRef = useRef(0);
  const lastConnectionBleDeviceNameFallbackRef = useRef(lastConnection?.bleDeviceName);
  lastConnectionBleDeviceNameFallbackRef.current = lastConnection?.bleDeviceName;
  const lastConnectionBleMacFallbackRef = useRef(lastConnection?.bleMac);
  lastConnectionBleMacFallbackRef.current = lastConnection?.bleMac;
  /** Prior store status for distinguishing pre-connect BLE scan from failed RF attempts. */
  const prevStoreStatusRef = useRef(state.status);
  /** Mount-only auto-connect reads latest props/state via refs so the effect can stay `[]`. */
  const deviceStateRef = useRef(state);
  deviceStateRef.current = state;
  const lastConnectionRef = useRef(lastConnection);
  lastConnectionRef.current = lastConnection;
  // Attribute failures to a saved device: while an attempt or live session exists, publish its
  // identity key. Keep the last key afterwards so a late failure still lands on the right row.
  const attemptInFlight = connecting || isAutoConnecting || state.status !== 'disconnected';
  const attemptTargetKey = attemptInFlight
    ? (() => {
        const endpoint = pendingBleReconnect ?? liveSessionEndpoint ?? lastConnection;
        return endpoint ? connectionHistoryIdentityKey(endpoint, protocol) : null;
      })()
    : null;
  useEffect(() => {
    if (attemptTargetKey) setConnectionAttemptTarget(protocol, attemptTargetKey);
  }, [protocol, attemptTargetKey]);
  /** The configure effect stays status-keyed but needs the radio the re-pair button is for. */
  const rePairDeviceIdRef = useRef(rePairDeviceId);
  rePairDeviceIdRef.current = rePairDeviceId;
  /** Latest radio name; the configure effect stays status-keyed but captures the current name. */
  const myNodeNameRef = useRef(myNodeName);
  myNodeNameRef.current = myNodeName;
  /** Track displayed protocol so MeshCore-only storage clears skip when the panel switched away. */
  const displayedProtocolRef = useRef(protocol);
  displayedProtocolRef.current = protocol;
  /** Failures to show when the user returns to the protocol they belong to. */
  const hiddenConnectFailureRef = useRef<Partial<Record<MeshProtocol, () => void>>>({});
  /** Runs `show` now, or on return when the panel shows another protocol by now. */
  const showConnectFailure = useCallback(
    (show: () => void): void => {
      if (displayedProtocolRef.current === protocol) show();
      else hiddenConnectFailureRef.current[protocol] = show;
    },
    [protocol],
  );

  /**
   * A connect can end without an error and without opening a radio: the app ignores it while it
   * still switches the protocol. No status change follows, so close the progress view here. A
   * radio that is up is the older one, or the new one that is already done.
   */
  const closeViewUnlessOpened = useCallback(
    async (connect: Promise<void>): Promise<void> => {
      const ownership = connectOwnershipRef.current[protocol];
      await connect;
      if (
        displayedProtocolRef.current !== protocol ||
        connectOwnershipRef.current[protocol] !== ownership ||
        !['disconnected', 'configured'].includes(deviceStateRef.current.status)
      ) {
        return;
      }
      isAutoConnectingRef.current = false;
      setIsAutoConnecting(false);
      setConnecting(false);
      setConnectionStage('');
    },
    [protocol],
  );
  const onConnect = useCallback(
    (...args: unknown[]) => closeViewUnlessOpened((openRadio as OpenAnyRadio)(...args)),
    [closeViewUnlessOpened, openRadio],
  ) as RfConnectFn;
  const onAutoConnect = useCallback(
    (...args: unknown[]) =>
      closeViewUnlessOpened((openRadioAutomatically as OpenAnyRadio)(...args)),
    [closeViewUnlessOpened, openRadioAutomatically],
  ) as RfConnectAutomaticFn;

  const clearMeshcoreBleSelectionOnMissingServices = useCallback(
    (err: unknown, failedEndpoint: LastConnection) => {
      if (protocol !== 'meshcore' || !shouldClearMeshcoreBleSelectionForError(err)) return;
      const failedKey = connectionHistoryIdentityKey(failedEndpoint, 'meshcore');
      if (!failedKey) return;

      // Clear remembered BLE id only when it belongs to the failed endpoint — keep MRU
      // for a different transport/device (deleteConnectionHistory updates MRU if needed).
      const storedBleId = loadLastBleDevice('meshcore');
      if (storedBleId) {
        const storedKey = connectionHistoryIdentityKey(
          { type: 'ble', bleDeviceId: storedBleId },
          'meshcore',
        );
        if (storedKey === failedKey) clearLastBleDevice('meshcore');
      }

      let next = loadConnectionHistory('meshcore');
      for (const entry of [...next]) {
        if (connectionHistoryIdentityKey(entry, 'meshcore') === failedKey) {
          const deleted = deleteConnectionHistory('meshcore', entry.id);
          if (deleted) next = deleted;
        }
      }

      // MRU may still match the failed endpoint when no history row shared its identity key
      // (e.g. MAC-only MRU vs UUID history). Promote/clear like deleteConnectionHistory.
      const mru = loadLastConnection('meshcore');
      const mruKey = mru ? connectionHistoryIdentityKey(mru, 'meshcore') : null;
      if (mruKey === failedKey) {
        const promoted = next.at(0);
        if (!promoted) {
          clearLastConnection('meshcore');
        } else {
          saveLastConnection('meshcore', {
            type: promoted.type,
            httpAddress: promoted.httpAddress,
            bleDeviceId: promoted.bleDeviceId,
            bleDeviceName: promoted.bleDeviceName,
            bleMac: promoted.bleMac,
            bleRssi: promoted.bleRssi,
            serialPortId: promoted.serialPortId,
          });
        }
      }

      // Panel may have switched protocols while this MeshCore attempt was in flight.
      if (displayedProtocolRef.current !== 'meshcore') return;
      setConnectionHistory(next);
      setLastConnection(loadLastConnection('meshcore'));
      setPendingBleReconnect(null);
    },
    [protocol, setLastConnection, setConnectionHistory],
  );
  const connectionTypeRef = useRef(connectionType);
  connectionTypeRef.current = connectionType;
  const connectingRef = useRef(connecting);
  connectingRef.current = connecting;
  const onAutoConnectRef = useRef(onAutoConnect);
  onAutoConnectRef.current = onAutoConnect;

  // Reload last connection + host fields when protocol switches (one panel instance for all protocols).
  // Without rehydrating tcpHost/httpAddress/tcpAddress, a Meshtastic-first mount leaves MeshCore
  // TCP at default localhost and a later configured-save overwrites the real stored IP.
  // MeshCom must not inherit Meshtastic's native TCP selection (`meshtastic.local:4403`).
  useEffect(() => {
    const loaded = loadLastConnection(protocol);
    setLastConnection(loaded);
    setConnectionHistory(loadConnectionHistory(protocol));
    setPendingBleReconnect(null);
    pendingHistoryRowIdRef.current = null;
    // The error and the PIN are for a radio of the protocol shown before.
    setError(null);
    setShowPinPrompt(false);
    setManualPairingFallback(false);
    if (protocol === 'meshcore') {
      if (loaded?.type === 'http' && loaded.httpAddress) {
        const wsForm = splitCompanionWsForForm(loaded.httpAddress);
        if (wsForm) {
          setTcpHost(wsForm.host);
          setTcpPortStr(wsForm.port);
          setTcpPortTouched(true);
        } else {
          const { host, port } = parseTcpAddress(loaded.httpAddress);
          setTcpHost(host);
          setTcpPortStr(String(port));
          setTcpPortTouched(port !== 5000);
        }
        setConnectionType('http');
      } else if (loaded?.type === 'ble' || loaded?.type === 'serial') {
        setConnectionType(loaded.type);
      } else {
        setConnectionType('ble');
      }
    } else if (protocol === 'meshcom') {
      // KISS is stored as `http`; mistyped tcp with a usable address rehydrates as http.
      // Meshtastic-only tcp bleed is ignored.
      const kissAddr = loaded ? resolveMeshcomKissReconnectAddress(loaded) : null;
      if (loaded?.type === 'netconsole' && loaded.httpAddress) {
        setHttpAddress(loaded.httpAddress);
        setConnectionType('netconsole');
      } else if (kissAddr) {
        setHttpAddress(kissAddr);
        setConnectionType('http');
      } else if (loaded?.type === 'udp' && loaded.httpAddress) {
        setHttpAddress(loaded.httpAddress);
        setConnectionType('udp');
      } else if (loaded?.type === 'ble' || loaded?.type === 'serial') {
        // Do not carry another protocol's address into MeshCom; UDP/KISS/NET Console
        // fields must start empty until the user enters a gateway.
        setHttpAddress('');
        setConnectionType(loaded.type);
      } else {
        setConnectionType('ble');
        setHttpAddress('');
      }
    } else if (protocol === 'meshtastic') {
      if (loaded?.type === 'http' && loaded.httpAddress) {
        setHttpAddress(loaded.httpAddress);
        setConnectionType('http');
      } else if (loaded?.type === 'tcp' && loaded.httpAddress) {
        setTcpAddress(loaded.httpAddress);
        setConnectionType('tcp');
      } else if (loaded?.type === 'ble' || loaded?.type === 'serial') {
        setConnectionType(loaded.type);
      } else {
        setConnectionType('ble');
        setHttpAddress('meshtastic.local');
        setTcpAddress('meshtastic.local:4403');
      }
    }
  }, [protocol]);

  useEffect(() => {
    const handleBleSelectionCleared = (event: Event) => {
      const detail = (event as CustomEvent<BleSelectionClearedDetail>).detail;
      if (!detail?.protocol || !isConnectionHistoryProtocol(detail.protocol)) return;
      // Always remove the failed endpoint from that protocol's history (even if the panel
      // is showing a different protocol). Refresh the visible list only when it matches.
      const endpoint: LastConnection = {
        type: 'ble',
        bleDeviceId: detail.bleDeviceId,
        bleMac: detail.bleMac,
      };
      const key = connectionHistoryIdentityKey(endpoint, detail.protocol);
      if (key) {
        let next = loadConnectionHistory(detail.protocol);
        for (const entry of [...next]) {
          if (connectionHistoryIdentityKey(entry, detail.protocol) === key) {
            const deleted = deleteConnectionHistory(detail.protocol, entry.id);
            if (deleted) next = deleted;
          }
        }
        if (detail.protocol === protocol) {
          setConnectionHistory(next);
          setLastConnection(loadLastConnection(protocol));
        }
      } else if (detail.protocol === protocol) {
        setConnectionHistory(loadConnectionHistory(protocol));
      }
    };
    window.addEventListener(BLE_SELECTION_CLEARED_EVENT, handleBleSelectionCleared);
    return () => {
      window.removeEventListener(BLE_SELECTION_CLEARED_EVENT, handleBleSelectionCleared);
    };
  }, [protocol, setLastConnection, setConnectionHistory]);

  /** Linux: radio whose Remove & Re-pair is waiting for confirmation. */
  const [rePairConfirmMac, setRePairConfirmMac] = useState<string | null>(null);
  /** Linux: the pairing that is running and can take a PIN. */
  const linuxPairingRef = useRef<{ deviceId: string; attempt: string } | null>(null);
  const startLinuxPairingRef = useRef<(deviceId: string, unpairFirst: boolean) => void>(() => {});
  const linuxCancelRef = useRef<Promise<unknown>>(Promise.resolve());
  /** Resolves once the sidecar has released the pairing, including a cancel already in flight. */
  const cancelLinuxPairing = useCallback(() => {
    const pairing = linuxPairingRef.current;
    if (!pairing) return linuxCancelRef.current;
    linuxPairingRef.current = null;
    linuxCancelRef.current = submitBlePairingPin(pairing.deviceId, '', pairing.attempt).catch(
      (e: unknown) => {
        console.debug('[ConnectionPanel] pairing cancel ' + errLikeToLogString(e));
      },
    );
    return linuxCancelRef.current;
  }, []);
  /** Cancel a running Linux pairing together with its PIN prompt. */
  const abandonLinuxPairing = useCallback(() => {
    if (!linuxPairingRef.current) return;
    setShowPinPrompt(false);
    setPinInputValue('');
    void cancelLinuxPairing();
  }, [cancelLinuxPairing]);

  useEffect(() => {
    // ConnectionPanel is one instance for every LoRa protocol and stays mounted (hidden) while
    // viewing Reticulum. A Windows Reconnect still awaiting pair-state must be invalidated on
    // protocol change or when parked so it cannot start a scan/connect after leaving the protocol
    // (without touching an already established connection).
    if (hidden) {
      windowsReconnectAttemptRef.current = null;
    }
    pendingPairBleDeviceRef.current = null;
    abandonLinuxPairing();
    // Its radio was just forgotten.
    setShowPinPrompt(false);
    setManualPairingFallback(false);
    setRePairConfirmMac(null);
    manualBleScanAttemptRef.current = 0;
    isAutoConnectingRef.current = false;
    setIsAutoConnecting(false);
    setConnecting(false);
    // The effects below run before the next render does this.
    connectingRef.current = false;
    setConnectionStage('');
    setBleScanFinished(false);
    setShowBlePicker(false);
    setBleDevices([]);
    return () => {
      pendingPairBleDeviceRef.current = null;
      manualBleScanAttemptRef.current = 0;
      windowsReconnectAttemptRef.current = null;
      isAutoConnectingRef.current = false;
    };
  }, [protocol, hidden, abandonLinuxPairing]);

  // After the reset above, which clears what this shows.
  useEffect(() => {
    const show = hiddenConnectFailureRef.current[protocol];
    hiddenConnectFailureRef.current[protocol] = undefined;
    // The radio can have connected since, for example with an auto-reconnect.
    if (deviceStateRef.current.status === 'disconnected') show?.();
  }, [protocol]);

  // Unmount only: as part of the reset cleanup above it would run before the prompt is cleared.
  useEffect(
    () => () => {
      void cancelLinuxPairing();
    },
    [cancelLinuxPairing],
  );

  // Update connection stage based on state transitions, and save last connection on success
  const prevProtocolForSaveRef = useRef(protocol);

  useEffect(() => {
    const protocolChanged = prevProtocolForSaveRef.current !== protocol;
    prevProtocolForSaveRef.current = protocol;

    if (state.status === 'connecting') {
      if (showPinPrompt) return;
      if (showBlePicker) setConnectionStage('connectionPanel.stageSelectDevice');
      else if (showSerialPicker) setConnectionStage('connectionPanel.stageSelectSerial');
      else if (connectionType === 'ble' && isAutoConnectingRef.current) {
        setConnectionStage('connectionPanel.stageConnectingLast');
      } else setConnectionStage('connectionPanel.stagePleaseWait');
    } else if (state.status === 'connected') {
      setConnectionStage('connectionPanel.stageConfiguring');
    } else if (state.status === 'configured') {
      const becameConfigured = prevStoreStatusRef.current !== 'configured';
      // While a radio stays up (stale is only quiet), this is a connect to another one, which has
      // just started.
      if (becameConfigured && prevStoreStatusRef.current !== 'stale') {
        // Another radio can have failed to pair meanwhile: its error stays, with its re-pair button.
        const openedBleId =
          state.connectionType === 'ble'
            ? (loadLastBleDevice(protocol) ?? lastConnectionRef.current?.bleDeviceId)
            : null;
        const toRePair = rePairDeviceIdRef.current;
        const isOtherRadioToRePair =
          toRePair != null && !(openedBleId && bleIdsMatch(toRePair, openedBleId));
        if (!protocolChanged && !isOtherRadioToRePair) setError(null);
        if (!windowsReconnectAttemptRef.current) {
          setConnectionStage('');
          setConnecting(false);
          isAutoConnectingRef.current = false;
          setIsAutoConnecting(false);
        }
      }
      setAutoConnectBleTarget(null);
      if (autoConnectTimeoutRef.current) {
        clearTimeout(autoConnectTimeoutRef.current);
        autoConnectTimeoutRef.current = null;
      }
      // Persist only on a real configure transition for the visible protocol. Switching the shared
      // panel onto an already-configured radio (or rehydrate updating connectionType afterward)
      // must not rewrite lastConnection with a stale tcpHost/httpAddress.
      if (state.connectionType && becameConfigured && !protocolChanged) {
        setPendingBleReconnect(null);
        // MeshCom KISS UI is `http` (`meshcomConnectionType`); never persist native `tcp`.
        const storedType: ConnectionType =
          protocol === 'meshcom' && state.connectionType === 'tcp' ? 'http' : state.connectionType;
        const conn: LastConnection = { type: storedType };
        if (
          state.connectionType === 'http' ||
          state.connectionType === 'tcp' ||
          state.connectionType === 'udp' ||
          state.connectionType === 'netconsole'
        ) {
          // Prefer the address field for the configured transport (not UI radio selection).
          // MeshCom KISS/EXTUDP/NET Console never use Meshtastic native TCP (`tcpAddress` / :4403).
          conn.httpAddress =
            protocol === 'meshcore'
              ? meshcoreHostAddress
              : protocol === 'meshcom'
                ? httpAddress
                : state.connectionType === 'tcp'
                  ? tcpAddress
                  : httpAddress;
        } else if (state.connectionType === 'ble') {
          const prev = lastConnectionRef.current;
          const bleId = loadLastBleDevice(protocol) ?? prev?.bleDeviceId;
          if (bleId) {
            conn.bleDeviceId = bleId;
            conn.bleDeviceName =
              getBleDeviceName(bleId) ??
              lastSelectedBleNameRef.current ??
              lastConnectionBleDeviceNameFallbackRef.current ??
              prev?.bleDeviceName;
            const bleIdentity = resolveBlePickerIdentity({
              deviceId: bleId,
              address: lastSelectedBleAddressRef.current,
              cachedMac: getBleDeviceMac(bleId) ?? lastConnectionBleMacFallbackRef.current,
            });
            if (bleIdentity.isMac) conn.bleMac = bleIdentity.display;
            const scanned = bleDevices.find((d) => d.deviceId === bleId)?.rssi;
            const rssiSeed =
              scanned != null && Number.isFinite(scanned)
                ? scanned
                : hostLinkMeter.rssi != null && Number.isFinite(hostLinkMeter.rssi)
                  ? hostLinkMeter.rssi
                  : prev?.bleRssi;
            if (rssiSeed != null && Number.isFinite(rssiSeed)) conn.bleRssi = rssiSeed;
          }
        } else if (state.connectionType === 'serial') {
          const serialId =
            lastConnectionRef.current?.serialPortId?.trim() || resolveLastSerialPortId(protocol);
          if (serialId) conn.serialPortId = serialId;
        }
        // Radio's own name (BLE rows keep the advertised device name instead).
        if (myNodeNameRef.current && conn.type !== 'ble') conn.deviceName = myNodeNameRef.current;
        saveLastConnection(protocol, conn);
        setLastConnection(conn);
        setLiveSessionByProtocol((prev) => ({ ...prev, [protocol]: conn }));
        // Auto-save into multi-device history (all transports); MRU stays in lastConnection.
        const replaceEntryId = pendingHistoryRowIdRef.current ?? undefined;
        pendingHistoryRowIdRef.current = null;
        const nextHistory = upsertConnectionHistory(
          protocol,
          conn,
          Date.now(),
          crypto.randomUUID(),
          {
            replaceEntryId,
          },
        );
        if (nextHistory) {
          setConnectionHistory(nextHistory);
        } else {
          console.warn(
            'mcL1498 [ConnectionPanel] connection history upsert failed after configure',
          );
        }
      }
    } else if (state.status === 'disconnected') {
      setLiveSessionByProtocol((prev) => ({ ...prev, [protocol]: null }));
      const prevStatus = prevStoreStatusRef.current;
      const hadRfAttempt =
        prevStatus === 'connecting' ||
        prevStatus === 'connected' ||
        prevStatus === 'configured' ||
        prevStatus === 'stale' ||
        prevStatus === 'reconnecting';
      if (hadRfAttempt && !windowsReconnectAttemptRef.current) {
        setConnectionStage('');
        setConnecting(false);
        isAutoConnectingRef.current = false;
        setIsAutoConnecting(false);
        if (showBlePicker || showSerialPicker) {
          setShowBlePicker(false);
          setShowSerialPicker(false);
        }
      }
    }

    prevStoreStatusRef.current = state.status;
  }, [
    state.status,
    state.connectionType,
    showBlePicker,
    showPinPrompt,
    showSerialPicker,
    httpAddress,
    tcpAddress,
    tcpHost,
    tcpPort,
    meshcoreHostAddress,
    connectionType,
    connecting,
    protocol,
    bleDevices,
    hostLinkMeter.rssi,
  ]);

  // Recorder upserts localStorage without updating this panel's React state (e.g. mount
  // while already configured). Refresh Saved devices whenever we are configured or idle.
  useEffect(() => {
    if (protocol !== 'meshtastic' && protocol !== 'meshcore' && protocol !== 'meshcom') return;
    if (state.status !== 'configured' && state.status !== 'disconnected') return;
    setConnectionHistory(loadConnectionHistory(protocol));
    if (state.status === 'disconnected') {
      setLastConnection(loadLastConnection(protocol));
    }
  }, [protocol, state.status, setLastConnection, setConnectionHistory]);

  // Backfill / refresh the radio's own name on the saved endpoint. Meshtastic can flip to
  // `configured` on MyNodeInfo before the self NodeInfo (long name) arrives, and a rename
  // while connected must reach the Saved devices row.
  // Gate on this protocol's stored MRU identity: on protocol switch, lastConnectionRef can
  // still hold the previous protocol's endpoint until rehydrate commits (same render cycle).
  // Depend on `lastConnection` so backfill re-runs once rehydrate replaces that stale ref.
  useEffect(() => {
    if (!myNodeName) return;
    if (state.status !== 'configured') return;
    if (protocol !== 'meshtastic' && protocol !== 'meshcore' && protocol !== 'meshcom') return;
    const current = lastConnectionRef.current;
    if (!current || current.type === 'ble') return;
    // MeshCom KISS: configure writer stores `http` even when live state reports `tcp`.
    const liveType: ConnectionType | null =
      protocol === 'meshcom' && state.connectionType === 'tcp' ? 'http' : state.connectionType;
    if (liveType != null && current.type !== liveType) return;
    const storedMru = loadLastConnection(protocol);
    const currentKey = connectionHistoryIdentityKey(current, protocol);
    const storedKey = storedMru ? connectionHistoryIdentityKey(storedMru, protocol) : null;
    if (!currentKey || !storedKey || currentKey !== storedKey) return;
    if ((current.deviceName ?? '').trim() === myNodeName) return;
    const next = upsertConnectionHistory(protocol, { ...current, deviceName: myNodeName });
    if (!next) return;
    setConnectionHistory(next);
    setLastConnection(loadLastConnection(protocol));
  }, [
    myNodeName,
    protocol,
    state.status,
    state.connectionType,
    lastConnection,
    setLastConnection,
    setConnectionHistory,
  ]);

  // Backfill hardware identity (radio model; USB ids for serial) on the saved endpoint once the
  // radio is configured. Display-only, so it never changes which endpoint a row reconnects to.
  // Same MRU identity gate as the name backfill above.
  const liveManufacturerModel = state.manufacturerModel?.trim() || undefined;
  useEffect(() => {
    if (state.status !== 'configured') return;
    if (protocol !== 'meshtastic' && protocol !== 'meshcore' && protocol !== 'meshcom') return;
    const current = lastConnectionRef.current;
    if (!current) return;
    const liveType: ConnectionType | null =
      protocol === 'meshcom' && state.connectionType === 'tcp' ? 'http' : state.connectionType;
    if (liveType != null && current.type !== liveType) return;
    const storedMru = loadLastConnection(protocol);
    const currentKey = connectionHistoryIdentityKey(current, protocol);
    const storedKey = storedMru ? connectionHistoryIdentityKey(storedMru, protocol) : null;
    if (!currentKey || !storedKey || currentKey !== storedKey) return;
    const usbInfo =
      current.type === 'serial' ? peekLastSerialClaimPort(protocol)?.getInfo() : undefined;
    const usbVendorId = usbInfo?.usbVendorId;
    const usbProductId = usbInfo?.usbProductId;
    const hasUsb = usbVendorId != null && usbProductId != null;
    const modelChanged =
      liveManufacturerModel !== undefined && current.manufacturerModel !== liveManufacturerModel;
    const usbChanged =
      hasUsb && (current.usbVendorId !== usbVendorId || current.usbProductId !== usbProductId);
    if (!modelChanged && !usbChanged) return;
    const next = upsertConnectionHistory(protocol, {
      ...current,
      ...(liveManufacturerModel !== undefined ? { manufacturerModel: liveManufacturerModel } : {}),
      ...(hasUsb ? { usbVendorId, usbProductId } : {}),
    });
    if (!next) return;
    setConnectionHistory(next);
    setLastConnection(loadLastConnection(protocol));
  }, [
    liveManufacturerModel,
    protocol,
    state.status,
    state.connectionType,
    lastConnection,
    setLastConnection,
    setConnectionHistory,
  ]);

  // Persist live / scan BLE RSSI onto lastConnection so reconnect can seed the host meter.
  // Pending reconnect RSSI stays in UI state only — do not promote to MRU before configure.
  useEffect(() => {
    if (state.connectionType !== 'ble' && !(connecting && connectionType === 'ble')) return;
    if (pendingBleReconnect?.type === 'ble') {
      const pendingTarget = pendingBleReconnect;
      const pendingId = resolveSavedBleConnectId(pendingTarget);
      if (!pendingId) return;
      const scanned = bleDevices.find((d) => d.deviceId === pendingId)?.rssi;
      const next =
        scanned != null && Number.isFinite(scanned)
          ? scanned
          : hostLinkMeter.rssi != null && Number.isFinite(hostLinkMeter.rssi)
            ? hostLinkMeter.rssi
            : null;
      if (next == null || pendingTarget.bleRssi === next) return;
      setPendingBleReconnect((current) => {
        if (current !== pendingTarget || current?.type !== 'ble') return current;
        return { ...current, bleRssi: next };
      });
      return;
    }
    const id = lastConnection?.bleDeviceId ?? loadLastBleDevice(protocol);
    if (!id) return;
    const scanned = bleDevices.find((d) => d.deviceId === id)?.rssi;
    const next =
      scanned != null && Number.isFinite(scanned)
        ? scanned
        : hostLinkMeter.rssi != null && Number.isFinite(hostLinkMeter.rssi)
          ? hostLinkMeter.rssi
          : null;
    if (next == null) return;
    if (lastConnection?.bleRssi === next) return;
    const updated: LastConnection = {
      ...(lastConnection ?? { type: 'ble', bleDeviceId: id }),
      type: 'ble',
      bleDeviceId: id,
      bleRssi: next,
    };
    saveLastConnection(protocol, updated);
    setLastConnection(updated);
  }, [
    bleDevices,
    connecting,
    connectionType,
    hostLinkMeter.rssi,
    lastConnection,
    pendingBleReconnect,
    protocol,
    state.connectionType,
  ]);

  // Listen for sidecar GATT discovery events.
  useEffect(() => {
    return window.electronAPI.onGattDeviceDiscovered((device) => {
      if (device.address) cacheBleDeviceMac(device.deviceId, device.address);
      setBleDevices((prev) => {
        const idx = prev.findIndex((d) => d.deviceId === device.deviceId);
        if (idx >= 0) {
          const existing = prev[idx];
          if (!existing) return prev;
          const nextRssi = device.rssi !== undefined ? device.rssi : existing.rssi;
          const nextAddress = device.address ?? existing.address;
          if (
            existing.deviceName === device.deviceName &&
            existing.rssi === nextRssi &&
            existing.address === nextAddress
          ) {
            return prev;
          }
          const next = [...prev];
          next[idx] = {
            ...existing,
            deviceName: device.deviceName,
            rssi: nextRssi,
            address: nextAddress,
          };
          return next;
        }
        return [...prev, device];
      });
      if (isAutoConnectingRef.current) {
        const lastId = lastConnection?.bleDeviceId ?? loadLastBleDevice(protocol);
        if (
          protocol === 'meshcore' &&
          lastId &&
          meshcoreTargetsSharedMeshtasticBlePeripheral(lastId)
        ) {
          return;
        }
        if (lastId && device.deviceId === lastId) {
          // reconnectBleWithScan + connectAutomatic already owns Noble auto-connect; a second
          // onConnect here races prepareRfConnect / Noble IPC (dual-protocol startup).
          return;
        }
      }
      if (manualBleScanAttemptRef.current !== 0 && connectionTypeRef.current === 'ble') {
        setShowBlePicker(true);
        setConnectionStage('connectionPanel.stageScanning');
      }
    });
  }, [lastConnection, onConnect, protocol, t]); // isAutoConnecting intentionally omitted — ref handles it

  // Handle re-pair button click. Windows captures the PIN first; Linux starts pairing first.
  const rePair = useCallback(
    (deviceId: string | null | undefined) => {
      console.debug('[ConnectionPanel] handleRePair START');
      const mac = deviceId ?? lastSelectedBleMacRef.current[protocol];
      if (!mac) {
        console.debug('[ConnectionPanel] handleRePair: no MAC available');
        setError(t('connectionPanel.error.noMacRePair'));
        return;
      }

      console.debug('[ConnectionPanel] handleRePair: MAC=', mac);
      setError(null);
      if (isLinux) {
        // The bond is removed before the new PIN can appear, so ask first.
        setRePairConfirmMac(mac);
        return;
      }
      lastSelectedBleMacRef.current[protocol] = mac;
      setRePairDeviceId(null);
      setManualPairingFallback(true);
      setPinInputValue(protocol === 'meshtastic' ? '123456' : '');
      setShowPinPrompt(true);
      setConnecting(false);
      setConnectionStage('connectionPanel.stageEnterPinPair');
      console.debug('[ConnectionPanel] handleRePair END');
    },
    [protocol, isLinux, setRePairDeviceId, t],
  );
  const handleRePair = useCallback(() => {
    rePair(rePairDeviceId);
  }, [rePair, rePairDeviceId]);

  // One-click fixes the troubleshooter can offer for this protocol tab (see
  // `connectionTroubleshooterActions.ts`). Each one reuses an existing panel behavior.
  useEffect(
    () =>
      registerTroubleshooterActions(protocol, {
        repair_device: (_pairState, checkedId) => {
          rePair(checkedId ?? rePairDeviceId);
        },
        reselect_serial: () => {
          setConnectionType('serial');
        },
        open_mqtt_settings: () => {
          useTroubleshootStore.getState().closeTroubleshoot();
          requestCloseConnectionTroubleshooterModal();
          requestOpenSetting({ slot: 'Connection', id: 'connection.mqtt.server' });
        },
        switch_to_sibling_port: (portText) => {
          const port = clampTcpPort(portText ?? '', 0);
          if (!port) return;
          // The troubleshooter probed the saved connection, not whatever the form is editing.
          const last = loadLastConnection(protocol);
          const savedHost =
            last &&
            (last.type === 'http' || last.type === 'tcp' || last.type === 'udp') &&
            last.httpAddress
              ? parseTcpAddress(last.httpAddress).host
              : '';
          if (protocol === 'meshtastic') {
            if (!savedHost) return;
            if (port === 80) {
              setHttpAddress(savedHost);
              setConnectionType('http');
            } else {
              setTcpAddress(`${savedHost}:${port}`);
              setConnectionType('tcp');
            }
            return;
          }
          if (savedHost) setTcpHost(savedHost);
          setTcpPortStr(String(port));
          setTcpPortTouched(true);
          if (protocol === 'meshcore' && (last?.type === 'http' || last?.type === 'tcp')) {
            setConnectionType('http');
          }
        },
      }),
    [protocol, rePair, rePairDeviceId],
  );

  const connectSelectedBleDevice = useCallback(
    async (deviceId: string) => {
      const ownership = connectOwnershipRef.current[protocol];
      setConnectionStage('connectionPanel.stageConnecting');
      try {
        await onConnect('ble', undefined, deviceId);
      } catch (err) {
        if (isReplacedConnect(ownership, err)) return;
        console.warn(
          'mcL0402 [ConnectionPanel] BLE connect after selection failed ' + errLikeToLogString(err),
        );
        clearMeshcoreBleSelectionOnMissingServices(err, { type: 'ble', bleDeviceId: deviceId });
        const bleErrMsg = humanizeBleError(err, t);
        showConnectFailure(() => {
          if (bleErrMsg) {
            setError(bleErrMsg);
            setErrorHelpTopicId(
              helpTopicFromConnectionErrorInput({ gattCode: extractGattBleErrorCode(err) }),
            );
          }
          if (
            (isLinux &&
              (shouldShowLinuxRePairFromBleError(err, bleErrMsg) ||
                shouldOfferWindowsRePair(err))) ||
            (isWindows && shouldOfferWindowsRePair(err))
          ) {
            setRePairDeviceId(deviceId);
            setConnectionStage('connectionPanel.stagePairingFailed');
          } else {
            setConnectionStage('');
          }
          setConnecting(false);
        });
      }
    },
    [
      onConnect,
      clearMeshcoreBleSelectionOnMissingServices,
      isLinux,
      isReplacedConnect,
      isWindows,
      protocol,
      setRePairDeviceId,
      showConnectFailure,
      t,
    ],
  );

  /**
   * Windows: pair-state timed out or WinRT failed. Do not connect — that call wedges btleplug.
   * Offer Remove & Re-pair instead.
   */
  const showWindowsPairStateBlocked = useCallback(
    (deviceId: string) => {
      pendingPairBleDeviceRef.current = null;
      windowsReconnectAttemptRef.current = null;
      lastSelectedBleMacRef.current[protocol] = deviceId;
      isAutoConnectingRef.current = false;
      setIsAutoConnecting(false);
      setShowPinPrompt(false);
      setShowBlePicker(false);
      setManualPairingFallback(false);
      setRePairDeviceId(deviceId);
      setConnecting(false);
      setConnectionStage('connectionPanel.stagePairingFailed');
      setError(t('connectionPanel.error.windowsPairStateBlocked'));
    },
    [protocol, setRePairDeviceId, t],
  );

  /**
   * Linux: dismissing the PIN prompt must not drop a pairing BlueZ already finished.
   * Connect only when the panel is idle so a replacement pairing or connect keeps the radio.
   */
  const connectIfLinuxPairingBonded = useCallback(
    async (deviceId: string, bonded: boolean, ownership: number | undefined) => {
      const isIdle = (): boolean =>
        pendingPairBleDeviceRef.current == null &&
        linuxPairingRef.current == null &&
        displayedProtocolRef.current === protocol &&
        connectOwnershipRef.current[protocol] === ownership;
      if (!isIdle()) return;
      if (!bonded) {
        const pairState = await getWindowsBlePairState(deviceId);
        if (pairState !== 'paired') return;
      }
      if (!isIdle()) return;
      saveLastBleDevice(protocol, deviceId);
      setShowPinPrompt(false);
      setPinInputValue('');
      setRePairDeviceId(null);
      setConnecting(true);
      await connectSelectedBleDevice(deviceId);
    },
    [connectSelectedBleDevice, protocol, setRePairDeviceId],
  );

  // OS-specific: the BlueZ agent can wait for the PIN. Windows still collects it first, because
  // the WinRT path (`windows_pairing.rs`) takes it with the pair request.
  /**
   * Linux: start pairing, then ask for the PIN. A radio using a random PIN only displays it once
   * pairing is under way. A radio with no PIN finishes without the prompt being used.
   */
  const startLinuxPairing = useCallback(
    async (deviceId: string, unpairFirst: boolean) => {
      const ownership = connectOwnershipRef.current[protocol];
      const previousCancelled = cancelLinuxPairing();
      const pendingDevice = { deviceId };
      pendingPairBleDeviceRef.current = pendingDevice;
      lastSelectedBleMacRef.current[protocol] = deviceId;
      setManualPairingFallback(false);
      setPinInputValue(protocol === 'meshtastic' ? '123456' : '');
      setError(null);
      try {
        await previousCancelled;
        if (pendingPairBleDeviceRef.current !== pendingDevice) return;
        if (unpairFirst) {
          setConnecting(true);
          setConnectionStage('connectionPanel.stageRemoving');
          await unpairWindowsBle(deviceId);
          if (pendingPairBleDeviceRef.current !== pendingDevice) return;
        }
        const attempt = crypto.randomUUID();
        linuxPairingRef.current = { deviceId, attempt };
        const pairing = pairWindowsBle(deviceId, '', attempt);
        setShowPinPrompt(true);
        setConnecting(false);
        setConnectionStage('connectionPanel.stageEnterPinLinux');
        await pairing;
        if (pendingPairBleDeviceRef.current !== pendingDevice) {
          await connectIfLinuxPairingBonded(deviceId, true, ownership);
          return;
        }
        linuxPairingRef.current = null;
        pendingPairBleDeviceRef.current = null;
        saveLastBleDevice(protocol, deviceId);
        setShowPinPrompt(false);
        setPinInputValue('');
        setRePairDeviceId(null);
        setConnecting(true);
        await connectSelectedBleDevice(deviceId);
      } catch (err) {
        if (pendingPairBleDeviceRef.current !== pendingDevice) {
          await connectIfLinuxPairingBonded(deviceId, false, ownership);
          return;
        }
        linuxPairingRef.current = null;
        console.warn('mcL1672 [ConnectionPanel] in-app pairing failed: ' + errLikeToLogString(err));
        setError(windowsPairingFailureMessage(err, t, 'linux'));
        setShowPinPrompt(false);
        setRePairDeviceId(deviceId);
        setConnecting(false);
        setConnectionStage('connectionPanel.stagePairingFailed');
      }
    },
    [
      cancelLinuxPairing,
      connectIfLinuxPairingBonded,
      connectSelectedBleDevice,
      protocol,
      setRePairDeviceId,
      t,
    ],
  );
  useEffect(() => {
    startLinuxPairingRef.current = (deviceId, unpairFirst) => {
      void startLinuxPairing(deviceId, unpairFirst);
    };
  }, [startLinuxPairing]);

  /** Windows/Linux: show the in-app PIN prompt for a radio the OS has no bond for. */
  const promptBlePairing = useCallback(
    (deviceId: string) => {
      if (isLinux) {
        void startLinuxPairing(deviceId, false);
        return;
      }
      pendingPairBleDeviceRef.current = { deviceId };
      lastSelectedBleMacRef.current[protocol] = deviceId;
      setManualPairingFallback(false);
      setPinInputValue(protocol === 'meshtastic' ? '123456' : '');
      setShowPinPrompt(true);
      setConnecting(false);
      setConnectionStage('connectionPanel.stageEnterPinWindows');
    },
    [protocol, isLinux, startLinuxPairing],
  );

  const surfaceWindowsAutoReconnectSkip = useCallback(
    (deviceId: string, state: 'blocked' | 'unpaired') => {
      setConnectionType('ble');
      if (state === 'unpaired') {
        windowsReconnectAttemptRef.current = null;
        isAutoConnectingRef.current = false;
        setIsAutoConnecting(false);
        setConnecting(false);
        promptBlePairing(deviceId);
        return;
      }
      showWindowsPairStateBlocked(deviceId);
    },
    [promptBlePairing, showWindowsPairStateBlocked],
  );

  useEffect(() => {
    if (!isWindows || !capabilities.hasGattBleScanning) return;
    const rememberedBleId = (): string | null => {
      const last = loadLastConnection(protocol);
      if (last?.type !== 'ble') return null;
      return last.bleDeviceId ?? loadLastBleDevice(protocol);
    };
    const apply = (peripheralId: string, state: 'blocked' | 'unpaired'): void => {
      const lastId = rememberedBleId();
      if (!lastId || !bleIdsMatch(lastId, peripheralId)) return;
      clearWindowsBleReconnectSkip(peripheralId);
      const picked =
        connectionTypeRef.current === 'ble' ? lastSelectedBleMacRef.current[protocol] : null;
      if (
        (connectingRef.current || pendingPairBleDeviceRef.current) &&
        !(picked && bleIdsMatch(picked, peripheralId))
      ) {
        console.debug('[ConnectionPanel] auto-reconnect pair state ignored: newer connect');
        return;
      }
      surfaceWindowsAutoReconnectSkip(peripheralId, state);
    };
    const unsubscribe = subscribeWindowsBleReconnectSkip((detail) => {
      apply(detail.peripheralId, detail.state);
    });
    const lastId = rememberedBleId();
    if (lastId) {
      const pending = peekWindowsBleReconnectSkip(lastId);
      if (pending) apply(pending.peripheralId, pending.state);
    }
    return unsubscribe;
  }, [isWindows, capabilities.hasGattBleScanning, protocol, surfaceWindowsAutoReconnectSkip]);

  /** Windows/Linux: pair in-app with the PIN, then connect. Wrong PIN keeps the prompt open. */
  const pairBleThenConnect = useCallback(
    async (deviceId: string, pin: string, unpairFirst: boolean) => {
      const pendingDevice = { deviceId };
      pendingPairBleDeviceRef.current = pendingDevice;
      // Track whether removal finished so a failed unpair keeps `manualPairingFallback` set for
      // the next Submit, while a failed PIN after a successful unpair retries pair-only.
      let removed = !unpairFirst;
      try {
        setError(null);
        setConnecting(true);
        if (unpairFirst) {
          setShowPinPrompt(false);
          setConnectionStage('connectionPanel.stageRemoving');
          await unpairWindowsBle(deviceId);
          removed = true;
          if (pendingPairBleDeviceRef.current !== pendingDevice) return;
        }
        setConnectionStage(
          isLinux ? 'connectionPanel.stagePairingPin' : 'connectionPanel.stagePairingWindows',
        );
        await pairWindowsBle(deviceId, pin);
        if (pendingPairBleDeviceRef.current !== pendingDevice) return;
        saveLastBleDevice(protocol, deviceId);
        pendingPairBleDeviceRef.current = null;
        setShowPinPrompt(false);
        setPinInputValue('');
        setManualPairingFallback(false);
        setRePairDeviceId(null);
        await connectSelectedBleDevice(deviceId);
      } catch (err) {
        if (pendingPairBleDeviceRef.current !== pendingDevice) return;
        console.warn('mcL0403 [ConnectionPanel] in-app pairing failed: ' + errLikeToLogString(err));
        setError(windowsPairingFailureMessage(err, t, window.electronAPI.getPlatform()));
        setManualPairingFallback(unpairFirst && !removed);
        setShowPinPrompt(true);
        setConnectionStage(
          isLinux ? 'connectionPanel.stageEnterPinLinux' : 'connectionPanel.stageEnterPinWindows',
        );
        setConnecting(false);
      }
    },
    [connectSelectedBleDevice, protocol, isLinux, setRePairDeviceId, t],
  );

  // Handle PIN submission for pairing
  const handlePinSubmit = useCallback(async () => {
    const normalizedPin = normalizePairingPin(pinInputValue);
    if (!normalizedPin) {
      setError(t('connectionPanel.error.pinFormat'));
      return;
    }
    const pendingDevice = pendingPairBleDeviceRef.current;
    const linuxPairing = linuxPairingRef.current;
    if (linuxPairing) {
      if (!/^\d{4,6}$/.test(normalizedPin)) {
        setError(t('connectionPanel.error.pinFormat'));
        return;
      }
      setError(null);
      setShowPinPrompt(false);
      setConnecting(true);
      setConnectionStage('connectionPanel.stagePairingPin');
      // The pending `gattPair` call reports the outcome of a delivered PIN.
      try {
        await submitBlePairingPin(linuxPairing.deviceId, normalizedPin, linuxPairing.attempt);
        // A newer attempt may already hold its own PIN draft.
        if (linuxPairingRef.current === linuxPairing) setPinInputValue('');
      } catch (e: unknown) {
        console.debug('[ConnectionPanel] PIN submit ' + errLikeToLogString(e));
        if (linuxPairingRef.current !== linuxPairing) return;
        // Typically the pair is still queued behind a scan: keep the PIN and let them resend.
        setError(t('connectionPanel.error.pinNotDelivered'));
        setShowPinPrompt(true);
        setConnecting(false);
        setConnectionStage('connectionPanel.stageEnterPinLinux');
      }
      return;
    }
    if (usesInAppBlePairing) {
      // OS-specific: WinRT (Windows) / BlueZ agent (Linux) PIN pairing via the sidecar.
      const deviceId = manualPairingFallback
        ? lastSelectedBleMacRef.current[protocol]
        : pendingDevice?.deviceId;
      if (deviceId) {
        if (!/^\d{4,6}$/.test(normalizedPin)) {
          setError(t('connectionPanel.error.pinFormat'));
          return;
        }
        await pairBleThenConnect(deviceId, normalizedPin, manualPairingFallback);
        return;
      }
    }
    setShowPinPrompt(false);
    setPinInputValue('');
  }, [pinInputValue, manualPairingFallback, usesInAppBlePairing, pairBleThenConnect, protocol, t]);

  // Cancel also invalidates an in-flight OS pairing result.
  const handlePinCancel = useCallback(() => {
    void cancelLinuxPairing();
    pendingPairBleDeviceRef.current = null;
    setShowPinPrompt(false);
    setManualPairingFallback(false);
    setPinInputValue('');
    setConnecting(false);
    setConnectionStage('');
  }, [cancelLinuxPairing]);

  // Listen for serial ports discovered by main process
  useEffect(() => {
    return window.electronAPI.onSerialPortsDiscovered((ports) => {
      setSerialPorts(ports);
      if (isAutoConnecting) {
        // MeshCom: only match this protocol's remembered port — never the shared last-serial key
        // (that belongs to Meshtastic/MeshCore and would open the wrong USB radio).
        const lastId =
          lastConnectionRef.current?.serialPortId?.trim() || resolveLastSerialPortId(protocol);
        if (lastId) {
          const match = ports.find((p) => p.portId === lastId);
          if (match) {
            if (autoConnectTimeoutRef.current) {
              clearTimeout(autoConnectTimeoutRef.current);
              autoConnectTimeoutRef.current = null;
            }
            notePickedPortId(match.portId);
            window.electronAPI.selectSerialPort(match.portId);
            setConnectionStage('connectionPanel.stageConnecting');
            return;
          }
        }
      }
      setShowSerialPicker(true);
      setConnectionStage('connectionPanel.stageSelectSerial');
    });
  }, [isAutoConnecting, lastConnection, protocol]);

  const handleConnect = useCallback(
    async (override?: { type: ConnectionType; address: string }) => {
      const selectedType = override?.type ?? connectionType;
      const hostAddress = override?.address ?? activeHostAddress;
      const ownership = takeConnectOwnership();
      clearPendingHistoryReplace();
      // Cancel deferred dual-Noble BLE auto-connect so it cannot race prepareRfConnect against
      // a manual TCP/serial/HTTP connect (orphan TCP socket + connectType flip).
      // Mount auto-connect lives in ProtocolAutoConnectCoordinator — cancel that gate too.
      // Serial: cancel every LoRa protocol so a background Meshtastic serial auto-connect cannot
      // re-grab the port while the MeshCore/MeshCom picker is open.
      if (selectedType === 'serial') {
        cancelAllLoraRfAutoConnect();
      } else {
        cancelProtocolRfAutoConnect(protocol);
      }
      if (isAutoConnectingRef.current) {
        console.debug('[ConnectionPanel] cancelling in-flight BLE auto-connect for manual connect');
      }
      isAutoConnectingRef.current = false;
      setIsAutoConnecting(false);
      setAutoConnectBleTarget(null);
      if (autoConnectTimeoutRef.current) {
        clearTimeout(autoConnectTimeoutRef.current);
        autoConnectTimeoutRef.current = null;
      }
      setError(null);
      setRePairDeviceId(null);
      setConnecting(true);
      setBleDevices([]);
      setSerialPorts([]);
      setShowBlePicker(false);
      setBleScanFinished(false);
      setShowSerialPicker(false);
      setShowPinPrompt(false);
      pendingPairBleDeviceRef.current = null;
      void cancelLinuxPairing();
      manualBleScanAttemptRef.current = 0;
      setConnectionStage('connectionPanel.stagePleaseWait');

      if (selectedType === 'ble') {
        // Manual Connect always scans so users can choose another radio.
        const bleScanAttempt = ++manualBleScanAttemptSeqRef.current;
        manualBleScanAttemptRef.current = bleScanAttempt;
        setConnectionStage('connectionPanel.stageScanning');
        try {
          await startGattScanningWithRetry(protocol, {
            shouldAbort: () => manualBleScanAttemptRef.current !== bleScanAttempt,
          });
          // Scan HTTP finished (0+ devices already emitted). Always open the picker so an empty
          // result is not an indefinite "Scanning" lockup with no list UI.
          if (manualBleScanAttemptRef.current !== bleScanAttempt) return;
          setBleScanFinished(true);
          setShowBlePicker(true);
          setConnectionStage('connectionPanel.stageSelectDevice');
        } catch (err) {
          if (isGattScanCancelledError(err) || manualBleScanAttemptRef.current !== bleScanAttempt) {
            return;
          }
          manualBleScanAttemptRef.current = 0;
          setBleScanFinished(false);
          clearPendingHistoryReplace();
          console.warn(
            'mcL0407 [ConnectionPanel] startGattScanning failed: ' + errLikeToLogString(err),
          );
          const bleErrMsg = humanizeBleError(err, t);
          if (bleErrMsg) {
            setError(bleErrMsg);
            setErrorHelpTopicId(
              helpTopicFromConnectionErrorInput({ gattCode: extractGattBleErrorCode(err) }),
            );
          }
          setConnecting(false);
          setConnectionStage('');
          setShowBlePicker(false);
        }
        return;
      }

      try {
        console.debug('[ConnectionPanel] handleConnect', selectedType, hostAddress);
        if (protocol === 'meshcom' && (selectedType === 'http' || selectedType === 'netconsole')) {
          const authTransport = meshcomAuthTransportFromConnectionType(selectedType);
          if (authTransport) {
            void setMeshcomNodePasswd(authTransport, hostAddress, meshcomNodePassword).catch(
              (err: unknown) => {
                console.warn(
                  'mcL0413 [ConnectionPanel] MeshCom node password persist failed ' +
                    errLikeToLogString(err),
                );
              },
            );
          }
        }
        if (selectedType === 'http') {
          await onConnect('http', hostAddress);
        } else if (selectedType === 'tcp') {
          await onConnect('tcp', hostAddress);
        } else if (selectedType === 'udp') {
          await onConnect('udp', hostAddress);
        } else if (selectedType === 'netconsole') {
          await onConnect('netconsole', hostAddress);
        } else {
          await onConnect('serial');
        }
      } catch (err) {
        if (isReplacedConnect(ownership, err)) return;
        console.warn('mcL0408 [ConnectionPanel] handleConnect failed ' + errLikeToLogString(err));
        let errorMsg: string;
        if (selectedType === 'serial') {
          errorMsg = humanizeSerialError(err, t, {
            protocol,
            inAppHolders: listInAppSerialHolders(protocol, peekLastSerialClaimPort(protocol)),
          });
        } else if (
          selectedType === 'http' ||
          selectedType === 'tcp' ||
          selectedType === 'udp' ||
          selectedType === 'netconsole'
        ) {
          errorMsg = humanizeHttpError(hostAddress, err, t);
        } else {
          errorMsg =
            err instanceof Error ? err.message : t('connectionPanel.error.connectionFailed');
        }
        showConnectFailure(() => {
          clearPendingHistoryReplace();
          // Empty humanize = MeshCore setup AbortError (supersede/cancel); do not setError('').
          if (errorMsg) setError(errorMsg);
          setConnecting(false);
          setConnectionStage('');
        });
      }
    },
    [
      cancelLinuxPairing,
      clearPendingHistoryReplace,
      connectionType,
      activeHostAddress,
      isReplacedConnect,
      meshcomNodePassword,
      onConnect,
      protocol,
      showConnectFailure,
      t,
      takeConnectOwnership,
      setRePairDeviceId,
    ],
  );

  const handleConnectWadameshCompanion = useCallback(
    async (wsUrl: string) => {
      const alreadyConnected =
        state.status === 'connecting' ||
        state.status === 'connected' ||
        state.status === 'configured' ||
        state.status === 'stale' ||
        state.status === 'reconnecting';
      if (alreadyConnected) {
        setError(t('wadameshDevice.disconnectFirst'));
        return;
      }
      let parsed: URL;
      try {
        parsed = new URL(wsUrl);
      } catch (e: unknown) {
        console.warn(
          'mcL0410 [ConnectionPanel] invalid WADAMESH companion URL ' + errLikeToLogString(e),
        );
        return;
      }
      if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') return;
      // Keep the visible MeshCore host/port fields in sync with the one-click action.
      setConnectionType('http');
      const wsForm = splitCompanionWsForForm(wsUrl);
      setTcpHost(wsForm?.host ?? `${parsed.protocol}//${parsed.hostname}`);
      setTcpPortStr(wsForm?.port ?? '8765');
      setTcpPortTouched(true);
      cancelProtocolRfAutoConnect('meshcore');
      await handleConnect({ type: 'http', address: wsUrl });
    },
    [handleConnect, state.status, t],
  );

  const handleCancelConnection = useCallback(() => {
    void cancelLinuxPairing();
    takeConnectOwnership();
    cancelProtocolRfAutoConnect(protocol);
    isAutoConnectingRef.current = false;
    setIsAutoConnecting(false);
    windowsReconnectAttemptRef.current = null;
    setPendingBleReconnect(null);
    if (autoConnectTimeoutRef.current) {
      clearTimeout(autoConnectTimeoutRef.current);
      autoConnectTimeoutRef.current = null;
    }
    if (showBlePicker || connectionType === 'ble') {
      manualBleScanAttemptRef.current = 0;
      pendingPairBleDeviceRef.current = null;
      setShowPinPrompt(false);
      setManualPairingFallback(false);
      if (capabilities.hasGattBleScanning) {
        void window.electronAPI.stopGattScanning(protocol).catch((e: unknown) => {
          console.debug('[ConnectionPanel] stopGattScanning failed ' + errLikeToLogString(e));
        });
      }
    }
    if (showSerialPicker) {
      window.electronAPI.cancelSerialSelection();
    }
    setShowBlePicker(false);
    setBleScanFinished(false);
    setShowSerialPicker(false);
    manualBleScanAttemptRef.current = 0;
    setConnecting(false);
    setConnectionStage('');
    // Tear down connection without blocking Cancel UI on sidecar cargo/BLE start.
    console.debug('[ConnectionPanel] handleCancelConnection onDisconnect');
    void onDisconnect().catch((e: unknown) => {
      console.debug('[ConnectionPanel] onDisconnect best-effort cleanup ' + errLikeToLogString(e));
    });
  }, [
    cancelLinuxPairing,
    showBlePicker,
    showSerialPicker,
    onDisconnect,
    connectionType,
    protocol,
    capabilities.hasGattBleScanning,
    takeConnectOwnership,
  ]);

  const handleSelectBleDevice = useCallback(
    (deviceId: string) => {
      console.debug(
        `[ConnectionPanel] BLE device selected deviceId=${deviceId} isLinux=${isLinux}`,
      );
      saveLastBleDevice(protocol, deviceId);
      // Save BLE advertisement name for use in LastConnection display
      const found = bleDevices.find((d) => d.deviceId === deviceId);
      lastSelectedBleNameRef.current = found?.deviceName ?? null;
      if (found?.address) {
        cacheBleDeviceMac(deviceId, found.address);
        lastSelectedBleAddressRef.current = found.address;
      } else {
        lastSelectedBleAddressRef.current = getBleDeviceMac(deviceId);
      }
      // Persist scan RSSI immediately — CoreBluetooth rarely provides live GATT RSSI, and
      // reconnect clears bleDevices before the host meter can read the picker list.
      {
        const bleIdentity = resolveBlePickerIdentity({
          deviceId,
          address: lastSelectedBleAddressRef.current,
          cachedMac: getBleDeviceMac(deviceId) ?? lastConnectionBleMacFallbackRef.current,
        });
        const selected: LastConnection = {
          type: 'ble',
          bleDeviceId: deviceId,
          bleDeviceName: found?.deviceName ?? lastConnectionBleDeviceNameFallbackRef.current,
          ...(bleIdentity.isMac ? { bleMac: bleIdentity.display } : {}),
          ...(found?.rssi != null && Number.isFinite(found.rssi) ? { bleRssi: found.rssi } : {}),
        };
        saveLastConnection(protocol, selected);
        setLastConnection(selected);
      }
      // Store MAC address for potential re-pairing on Linux
      lastSelectedBleMacRef.current[protocol] = deviceId;
      setShowBlePicker(false);
      manualBleScanAttemptRef.current = 0;
      setRePairDeviceId(null);
      if (capabilities.hasGattBleScanning) {
        void window.electronAPI.stopGattScanning(protocol).catch((e: unknown) => {
          console.debug('[ConnectionPanel] stopGattScanning failed ' + errLikeToLogString(e));
        });
      }
      if (usesInAppBlePairing) {
        // OS-specific: an unpaired radio can wedge btleplug's WinRT connect and fails BlueZ
        // connect without a bond; pair in-app first.
        const pendingDevice = { deviceId };
        pendingPairBleDeviceRef.current = pendingDevice;
        setConnectionStage('connectionPanel.stageCheckingPairing');
        void (async () => {
          const pairState = await getWindowsBlePairState(deviceId);
          if (pendingPairBleDeviceRef.current !== pendingDevice) return;
          if (pairState === 'unpaired') {
            promptBlePairing(deviceId);
            return;
          }
          if (pairState === 'blocked') {
            showWindowsPairStateBlocked(deviceId);
            return;
          }
          pendingPairBleDeviceRef.current = null;
          await connectSelectedBleDevice(deviceId);
        })();
        return;
      }
      void connectSelectedBleDevice(deviceId);
    },
    [
      bleDevices,
      isLinux,
      usesInAppBlePairing,
      connectSelectedBleDevice,
      promptBlePairing,
      showWindowsPairStateBlocked,
      protocol,
      capabilities.hasGattBleScanning,
      setLastConnection,
      setRePairDeviceId,
    ],
  );

  const handleSelectSerialPort = useCallback(
    (portId: string) => {
      // Keep the shared key for Meshtastic/MeshCore reconnect UX; MeshCom only stores per-protocol.
      if (protocol !== 'meshcom') {
        saveLastSerialPort(portId);
      }
      const conn: LastConnection = { type: 'serial', serialPortId: portId };
      saveLastConnection(protocol, conn);
      setLastConnection(conn);
      notePickedPortId(portId);
      window.electronAPI.selectSerialPort(portId);
      setShowSerialPicker(false);
      setConnectionStage('connectionPanel.stageConnecting');
    },
    [protocol, setLastConnection],
  );

  // Cold-start RF auto-connect (serial/BLE/TCP/HTTP) is owned by
  // ProtocolAutoConnectCoordinator / useProtocolRfAutoConnect — not this panel.

  // Cleanup timeout on unmount
  useEffect(
    () => () => {
      if (autoConnectTimeoutRef.current) clearTimeout(autoConnectTimeoutRef.current);
    },
    [],
  );

  const reconnectFromSaved = useCallback(
    (target: LastConnection) => {
      // Advance before transport branches so a pending BLE pair-state probe cannot clear state
      // belonging to this Reconnect (including non-BLE http/tcp/serial).
      takeConnectOwnership();
      // Same cancel as handleConnect — Reconnect must not race deferred ProtocolAutoConnectCoordinator
      // BLE/serial auto-connect (orphan socket / connectType flip).
      if (target.type === 'serial') {
        cancelAllLoraRfAutoConnect();
      } else {
        cancelProtocolRfAutoConnect(protocol);
      }
      if (isAutoConnectingRef.current) {
        console.debug('[ConnectionPanel] cancelling in-flight BLE auto-connect for reconnect');
      }
      isAutoConnectingRef.current = false;
      setIsAutoConnecting(false);
      setAutoConnectBleTarget(null);
      if (autoConnectTimeoutRef.current) {
        clearTimeout(autoConnectTimeoutRef.current);
        autoConnectTimeoutRef.current = null;
      }
      setError(null);
      setRePairDeviceId(null);
      // Discard stale pairing UI for any transport before branching — a new BLE attempt may set its own.
      const previousPairingCancelled = cancelLinuxPairing();
      pendingPairBleDeviceRef.current = null;
      setShowPinPrompt(false);
      setPinInputValue('');
      setManualPairingFallback(false);
      pendingHistoryRowIdRef.current =
        'id' in target && typeof (target as SavedConnection).id === 'string'
          ? (target as SavedConnection).id
          : null;
      // BLE reconnect stays pending until configure — do not overwrite persisted MRU early.
      if (target.type === 'ble') {
        setPendingBleReconnect(target);
      } else {
        setPendingBleReconnect(null);
        setLastConnection(target);
      }

      const ownership = takeConnectOwnership();

      if (target.type === 'ble') {
        void (async () => {
          const bleConnectId = resolveSavedBleConnectId(target);
          if (!bleConnectId) {
            setPendingBleReconnect(null);
            return;
          }
          setConnectionType('ble');
          setBleDevices([]);
          setShowBlePicker(false);
          manualBleScanAttemptRef.current = 0;
          isAutoConnectingRef.current = true;
          setIsAutoConnecting(true);
          setConnecting(true);
          const matchIds = [bleConnectId, target.bleDeviceId, target.bleMac].filter(
            (id): id is string => typeof id === 'string' && id.trim().length > 0,
          );
          // Seed metadata from this row only — never reuse another attempt's MAC/address.
          lastSelectedBleNameRef.current = target.bleDeviceName ?? null;
          const knownMac =
            target.bleMac?.trim() && isTwelveHexBleMac(target.bleMac)
              ? normalizeBleMac(target.bleMac)
              : null;
          lastSelectedBleAddressRef.current = knownMac;
          lastSelectedBleMacRef.current[protocol] = bleConnectId;
          const attempt = {};
          windowsReconnectAttemptRef.current = attempt;
          if (usesInAppBlePairing) {
            // OS-specific: skip a doomed WinRT connect (wedges for ~41s) when the bond is gone.
            setConnectionStage('connectionPanel.stageCheckingPairing');
            // A cancelled Linux pairing holds the radio until the sidecar has released it.
            await previousPairingCancelled;
            const pairState = await getWindowsBlePairState(bleConnectId);
            // Cancel, manual connect, protocol change, or a newer Reconnect superseded this attempt.
            if (
              windowsReconnectAttemptRef.current !== attempt ||
              connectOwnershipSeqRef.current !== ownership
            ) {
              // Flags were set just before this await. A newer Reconnect, manual Connect (any
              // transport), or Cancel already owns them; clearing would stick that attempt.
              // Otherwise this return left Connecting on (panel is not remounted on protocol change).
              const supersededByNewerReconnect =
                isAutoConnectingRef.current &&
                windowsReconnectAttemptRef.current !== null &&
                windowsReconnectAttemptRef.current !== attempt;
              const supersededByLaterConnect = connectOwnershipSeqRef.current !== ownership;
              if (
                !supersededByNewerReconnect &&
                !supersededByLaterConnect &&
                manualBleScanAttemptRef.current === 0
              ) {
                isAutoConnectingRef.current = false;
                setIsAutoConnecting(false);
                setConnecting(false);
                setConnectionStage('');
                setPendingBleReconnect(null);
                clearPendingHistoryReplace();
              }
              return;
            }
            if (pairState === 'unpaired') {
              windowsReconnectAttemptRef.current = null;
              isAutoConnectingRef.current = false;
              setIsAutoConnecting(false);
              setPendingBleReconnect(null);
              clearPendingHistoryReplace();
              promptBlePairing(bleConnectId);
              return;
            }
            if (pairState === 'blocked') {
              windowsReconnectAttemptRef.current = null;
              setPendingBleReconnect(null);
              clearPendingHistoryReplace();
              showWindowsPairStateBlocked(bleConnectId);
              return;
            }
          }
          setConnectionStage('connectionPanel.stageConnecting');
          const firstTry: { error: Error | null } = { error: null };
          try {
            await reconnectBleWithScan(
              protocol,
              bleConnectId,
              async (resolvedId) => {
                if (windowsReconnectAttemptRef.current !== attempt) {
                  // The user left while it was searched for again: the first try is what failed.
                  if (firstTry.error) throw firstTry.error;
                  return;
                }
                const connectId = resolvedId ?? bleConnectId;
                lastSelectedBleMacRef.current[protocol] = connectId;
                const discoveredMac = getBleDeviceMac(connectId);
                if (discoveredMac) {
                  lastSelectedBleAddressRef.current = discoveredMac;
                } else if (!knownMac) {
                  lastSelectedBleAddressRef.current = null;
                }
                saveLastBleDevice(protocol, connectId);
                try {
                  await onConnect('ble', undefined, connectId);
                } catch (err: unknown) {
                  firstTry.error = err instanceof Error ? err : new Error(errLikeToLogString(err));
                  throw err;
                }
              },
              { matchIds },
            );
            if (
              windowsReconnectAttemptRef.current === attempt &&
              manualBleScanAttemptRef.current === 0
            ) {
              windowsReconnectAttemptRef.current = null;
              isAutoConnectingRef.current = false;
              setIsAutoConnecting(false);
              setConnecting(false);
              setConnectionStage('');
            }
          } catch (lastErr: unknown) {
            // Also when the search that the user left found no radio.
            const err =
              windowsReconnectAttemptRef.current === attempt
                ? lastErr
                : (firstTry.error ?? lastErr);
            if (isReplacedConnect(ownership, err)) return;
            console.debug('[ConnectionPanel] saved Bluetooth connect ' + errLikeToLogString(err));
            if (windowsReconnectAttemptRef.current === attempt) {
              windowsReconnectAttemptRef.current = null;
            }
            clearMeshcoreBleSelectionOnMissingServices(err, target);
            const bleErrMsg = humanizeBleError(err, t);
            showConnectFailure(() => {
              clearPendingHistoryReplace();
              isAutoConnectingRef.current = false;
              setIsAutoConnecting(false);
              setPendingBleReconnect(null);
              if (bleErrMsg) {
                setError(bleErrMsg);
                setErrorHelpTopicId(
                  helpTopicFromConnectionErrorInput({ gattCode: extractGattBleErrorCode(err) }),
                );
              }
              const isPairingRelatedError = isWindows
                ? shouldOfferWindowsRePair(err)
                : shouldShowLinuxRePairFromBleError(err, bleErrMsg) ||
                  shouldOfferWindowsRePair(err);
              if ((isLinux || isWindows) && isPairingRelatedError) {
                setRePairDeviceId(lastSelectedBleMacRef.current[protocol] ?? bleConnectId);
                setShowBlePicker(false);
                setConnectionStage('connectionPanel.stagePairingFailed');
                setConnecting(false);
              } else {
                setConnecting(false);
                setConnectionStage('');
              }
            });
          }
        })();
      } else if (target.type === 'http' || target.type === 'udp' || target.type === 'netconsole') {
        const fallbackAddress = protocol === 'meshcore' ? tcpHost : httpAddress;
        const addr = target.httpAddress ?? fallbackAddress;
        if (protocol === 'meshcore') {
          const wsForm = splitCompanionWsForForm(addr);
          if (wsForm) {
            setTcpHost(wsForm.host);
            setTcpPortStr(wsForm.port);
            setTcpPortTouched(true);
          } else {
            const { host, port } = parseTcpAddress(addr);
            setTcpHost(host);
            setTcpPortStr(String(port));
            setTcpPortTouched(port !== 5000);
          }
        } else {
          setHttpAddress(addr);
        }
        setConnectionType(target.type);
        setConnecting(true);
        setBleDevices([]);
        setSerialPorts([]);
        setShowBlePicker(false);
        setShowSerialPicker(false);
        setConnectionStage('connectionPanel.stagePleaseWait');
        onConnect(target.type, addr).catch((err: unknown) => {
          console.debug('[renderer/components/ConnectionPanel] catch:', err);
          if (isReplacedConnect(ownership, err)) return;
          showConnectFailure(() => {
            clearPendingHistoryReplace();
            // Empty humanize = MeshCore setup AbortError (supersede/cancel); do not setError('').
            const httpErr = humanizeHttpError(addr, err, t);
            if (httpErr) setError(httpErr);
            setConnecting(false);
            setConnectionStage('');
          });
        });
      } else if (target.type === 'tcp') {
        // MeshCom KISS is stored as `http`. Mistyped tcp with a usable address reconnects
        // as http; Meshtastic-only tcp bleed is cleared.
        if (protocol === 'meshcom') {
          const kissAddr = resolveMeshcomKissReconnectAddress(target);
          if (!kissAddr) {
            const savedId =
              'id' in target && typeof (target as SavedConnection).id === 'string'
                ? (target as SavedConnection).id
                : null;
            if (savedId) {
              const next = deleteConnectionHistory(protocol, savedId);
              if (next) {
                setConnectionHistory(next);
                setLastConnection(loadLastConnection(protocol));
              }
            }
            return;
          }
          // Do not promote MRU until configure succeeds — only drive the connect attempt.
          setHttpAddress(kissAddr);
          setConnectionType('http');
          setConnecting(true);
          setBleDevices([]);
          setSerialPorts([]);
          setShowBlePicker(false);
          setShowSerialPicker(false);
          setConnectionStage('connectionPanel.stagePleaseWait');
          onConnect('http', kissAddr).catch((err: unknown) => {
            console.debug('[renderer/components/ConnectionPanel] catch:', err);
            if (isReplacedConnect(ownership, err)) return;
            showConnectFailure(() => {
              const httpErr = humanizeHttpError(kissAddr, err, t);
              if (httpErr) setError(httpErr);
              setConnecting(false);
              setConnectionStage('');
              clearPendingHistoryReplace();
            });
          });
          return;
        }
        const addr = target.httpAddress ?? tcpAddress;
        setTcpAddress(addr);
        setConnectionType('tcp');
        setConnecting(true);
        setBleDevices([]);
        setSerialPorts([]);
        setShowBlePicker(false);
        setShowSerialPicker(false);
        setConnectionStage('connectionPanel.stagePleaseWait');
        onConnect('tcp', addr).catch((err: unknown) => {
          console.debug('[renderer/components/ConnectionPanel] catch:', err);
          if (isReplacedConnect(ownership, err)) return;
          showConnectFailure(() => {
            clearPendingHistoryReplace();
            // Empty humanize = MeshCore setup AbortError (supersede/cancel); do not setError('').
            const tcpErr = humanizeHttpError(addr, err, t);
            if (tcpErr) setError(tcpErr);
            setConnecting(false);
            setConnectionStage('');
          });
        });
      } else if (target.type === 'serial') {
        isAutoConnectingRef.current = true;
        setIsAutoConnecting(true);
        setConnectionType('serial');
        setConnecting(true);
        setConnectionStage('connectionPanel.stagePleaseWait');
        onAutoConnect('serial', undefined, target.serialPortId).catch((err: unknown) => {
          if (isReplacedConnect(ownership, err)) return;
          const serialErr = humanizeSerialError(err, t, {
            protocol,
            inAppHolders: listInAppSerialHolders(protocol, peekLastSerialClaimPort(protocol)),
          });
          showConnectFailure(() => {
            isAutoConnectingRef.current = false;
            setIsAutoConnecting(false);
            clearPendingHistoryReplace();
            setError(serialErr);
            setConnecting(false);
            setConnectionStage('');
          });
        });
      }
    },
    [
      cancelLinuxPairing,
      clearPendingHistoryReplace,
      setLastConnection,
      onConnect,
      onAutoConnect,
      httpAddress,
      tcpAddress,
      protocol,
      tcpHost,
      isLinux,
      isReplacedConnect,
      isWindows,
      usesInAppBlePairing,
      promptBlePairing,
      showConnectFailure,
      showWindowsPairStateBlocked,
      clearMeshcoreBleSelectionOnMissingServices,
      t,
      takeConnectOwnership,
      setRePairDeviceId,
    ],
  );

  const handleDeleteSavedConnection = useCallback(
    (id: string) => {
      const removed = connectionHistory.find((entry) => entry.id === id);
      const next = deleteConnectionHistory(protocol, id);
      if (!next) return;
      setConnectionHistory(next);
      setLastConnection(loadLastConnection(protocol));
      if (removed?.type === 'ble') {
        const storedBleId = loadLastBleDevice(protocol);
        if (storedBleId) {
          const removedKey = connectionHistoryIdentityKey(removed, protocol);
          const storedKey = connectionHistoryIdentityKey(
            { type: 'ble', bleDeviceId: storedBleId },
            protocol,
          );
          if (removedKey && storedKey && removedKey === storedKey) {
            clearLastBleDevice(protocol);
          }
        }
      }
    },
    [protocol, connectionHistory, setLastConnection, setConnectionHistory],
  );

  /** Tear down radio and reset connect UI so Saved devices / transport picker reappear. */
  const disconnectRadio = useCallback(() => {
    takeConnectOwnership();
    cancelProtocolRfAutoConnect(protocol);
    isAutoConnectingRef.current = false;
    setIsAutoConnecting(false);
    setPendingBleReconnect(null);
    setAutoConnectBleTarget(null);
    if (autoConnectTimeoutRef.current) {
      clearTimeout(autoConnectTimeoutRef.current);
      autoConnectTimeoutRef.current = null;
    }
    // A radio that is being paired must not open after this.
    handlePinCancel();
    setShowBlePicker(false);
    setShowSerialPicker(false);
    manualBleScanAttemptRef.current = 0;
    onDisconnect().catch((err: unknown) => {
      console.warn('mcL0415 [ConnectionPanel] radio disconnect failed: ' + errLikeToLogString(err));
    });
  }, [protocol, onDisconnect, takeConnectOwnership, handlePinCancel]);

  const isConnected =
    state.status === 'connected' ||
    state.status === 'configured' ||
    state.status === 'stale' ||
    state.status === 'reconnecting';
  // Sticky live-session endpoint: seed once when already configured (no configure transition).
  // Functional update preserves a same-commit configure write; do not re-read lastConnection
  // after seed — delete promotes MRU while the radio stays up.
  useEffect(() => {
    if (!isConnected) return;
    if (!lastConnection) return;
    setLiveSessionByProtocol((prev) => {
      if (prev[protocol]) return prev;
      return { ...prev, [protocol]: lastConnection };
    });
  }, [isConnected, lastConnection, protocol]);
  const lastBleIdentity = resolveLastBleIdentity(lastConnection, protocol);

  // ─── Connecting Progress View ───────────────────────────────────
  const radioUp =
    state.status === 'configured' || state.status === 'connected' || state.status === 'stale';
  const showAutoReconnectBanner =
    state.status === 'reconnecting' || (!radioUp && (isAutoConnecting || connecting));
  // Prefer live store transport when mid-connect; UI radio can lag one frame behind rehydrate.
  const serialConnectInProgress = connectionType === 'serial' || state.connectionType === 'serial';
  const showSerialHeldBanner =
    serialConnectInProgress &&
    (showAutoReconnectBanner || state.status === 'connecting' || connecting);
  // Re-sample holders while Connecting — peer serial sessions update off this panel's React tree.
  const [serialHoldPollTick, setSerialHoldPollTick] = useState(0);
  useEffect(() => {
    if (!showSerialHeldBanner || hidden || !isActive) {
      return;
    }
    const id = window.setInterval(() => {
      setSerialHoldPollTick((n) => n + 1);
    }, 1000);
    return () => {
      window.clearInterval(id);
    };
  }, [showSerialHeldBanner, hidden, isActive]);
  // Re-read on each render while polling (serialHoldPollTick) so peer holds off this tree appear.
  const serialHeldByOtherProtocols =
    showSerialHeldBanner && serialHoldPollTick >= 0
      ? listAnyInAppSerialHolders(protocol)
      : ([] as MeshProtocol[]);

  /** Linux BLE / MeshCore pairing PIN entry, shared by the connecting and disconnected views. */
  const renderPinForm = (onSubmit: () => void) => (
    <>
      <p className="text-ink-200 mb-2 text-sm">{t('connectionPanel.enterPin')}</p>
      <div className="flex flex-wrap gap-2">
        <div className="w-40">
          <input
            type="text"
            value={pinInputValue}
            onChange={(e) => {
              setPinInputValue(e.target.value.replace(/\D/g, '').slice(0, 6));
            }}
            placeholder={t('connectionPanel.pinPlaceholder')}
            aria-label={t('connectionPanel.enterPin')}
            className={`${INPUT_CLASS} font-mono`}
            maxLength={6}
            inputMode="numeric"
            pattern="[0-9]*"
          />
        </div>
        <Button variant="primary" onClick={onSubmit} disabled={!normalizePairingPin(pinInputValue)}>
          {t('connectionPanel.submit')}
        </Button>
        <Button onClick={handlePinCancel}>{t('common.cancel')}</Button>
      </div>
    </>
  );

  const renderAutoReconnectBanner = (): ReactNode =>
    showAutoReconnectBanner ? (
      <div
        role="status"
        aria-live="polite"
        className="rounded-lg border border-cyan-700/45 bg-cyan-950/40 px-4 py-3 text-sm text-cyan-100"
      >
        {t('connectionPanel.autoReconnectInProgress')}
      </div>
    ) : null;

  const renderSerialHeldByOtherBanner = (): ReactNode =>
    serialHeldByOtherProtocols.length > 0 ? (
      <div
        role="status"
        aria-live="polite"
        className="rounded-lg border border-orange-500/45 bg-orange-950/40 px-4 py-3 text-sm text-orange-200"
      >
        {inAppSerialHoldHint(serialHeldByOtherProtocols, t)}
      </div>
    ) : null;

  let connectingProgressView: ReactNode = null;
  if (!capabilities.hasReticulumInterfaceConfig && connecting && !isConnected) {
    connectingProgressView = (
      <div className="flex w-full flex-col items-center justify-center space-y-6 py-10">
        {renderAutoReconnectBanner()}
        {renderSerialHeldByOtherBanner()}
        <SpinnerIconLg className="text-bright-green" />
        <div className="space-y-2 text-center">
          <h2 className="text-ink-200 text-lg font-semibold">
            {showPinPrompt
              ? t('connectionPanel.pairWithDevice')
              : showBlePicker
                ? t('connectionPanel.scanningBluetooth')
                : isAutoConnecting && autoConnectBleTarget
                  ? t('connectionPanel.autoConnectingTo', { deviceName: autoConnectBleTarget })
                  : isAutoConnecting
                    ? t('connectionPanel.autoConnecting')
                    : t('connectionPanel.connecting')}
          </h2>
          <div role="status" aria-live="polite" aria-atomic="true">
            <p
              className={
                connectionStage === STAGE_LINUX_UNPAIRED
                  ? 'rounded-lg border border-orange-500/45 bg-orange-950/40 px-4 py-3 text-sm text-orange-200'
                  : 'text-muted text-sm'
              }
            >
              {resolveConnectionStageText(connectionStage, autoConnectBleTarget, t)}
            </p>
            <ConnectingStepper activeStage={activeConnectStage} />
            <p className="text-muted/80 mt-1 text-xs">{t('connectionPanel.stayOnTab')}</p>
            {(() => {
              const pendingId = pendingBleReconnect
                ? resolveSavedBleConnectId(pendingBleReconnect)
                : null;
              const targetId =
                pendingId ??
                lastConnection?.bleDeviceId ??
                loadLastBleDevice(protocol) ??
                undefined;
              const targetRssi =
                pendingBleReconnect?.bleRssi ??
                (targetId ? bleDevices.find((d) => d.deviceId === targetId)?.rssi : undefined) ??
                bleDevices.find((d) => d.deviceName === autoConnectBleTarget)?.rssi ??
                null;
              return isWeakBleRssi(targetRssi) ? (
                <BleWeakSignalBanner
                  rssi={targetRssi}
                  className="mt-2 rounded-lg border border-orange-800/60 bg-orange-900/40 px-3 py-2 text-xs text-orange-200"
                />
              ) : null;
            })()}
          </div>
        </div>

        {/* Embedded BLE Device Picker — hide while PIN entry is primary (Linux pairing / MeshCore pre-connect) */}
        {showBlePicker && !showPinPrompt && (
          <div
            role="region"
            aria-labelledby="ble-device-picker-heading"
            className="bg-deep-black border-ink-800 w-full overflow-hidden rounded-xl border"
          >
            <div className="border-ink-800 flex min-h-12 items-center justify-between gap-2 border-b px-4 py-2">
              <span id="ble-device-picker-heading" className="text-ink-200 text-sm font-semibold">
                {t('connectionPanel.selectBluetoothDevice')}
              </span>
              <div className="flex items-center gap-2">
                <span className="text-ink-300 text-xs" aria-live="polite">
                  {t('connectionPanel.devicesFound', { count: visibleBleDevices.length })}
                </span>
                {visibleBleDevices.length > 0 ? (
                  <PickerSortControls
                    mode="ble"
                    sortKey={blePickerSort.key}
                    sortDir={blePickerSort.dir}
                    onSortClick={(key) => {
                      setBlePickerSort((prev) => nextPickerSort(prev, key));
                    }}
                  />
                ) : null}
              </div>
            </div>
            <div className="max-h-60 overflow-y-auto">
              {visibleBleDevices.length === 0 ? (
                <div className="text-muted px-4 py-6 text-center text-sm">
                  {bleScanFinished ? (
                    t('connectionPanel.blePickerEmpty')
                  ) : (
                    <>
                      <SpinnerIcon className="text-muted mx-auto mb-2 h-5 w-5" />
                      {t('connectionPanel.scanningDevices', {
                        protocol:
                          protocol === 'meshcore'
                            ? 'MeshCore'
                            : protocol === 'meshcom'
                              ? 'MeshCom'
                              : 'Meshtastic',
                      })}
                    </>
                  )}
                </div>
              ) : (
                visibleBleDevices.map((device) => {
                  const displayName = getBlePickerName(device);
                  const identity = resolveBlePickerIdentity({
                    deviceId: device.deviceId,
                    address: device.address,
                    cachedMac: bleDeviceMacsCache[device.deviceId],
                  });
                  const hasRssi = device.rssi != null && Number.isFinite(device.rssi);
                  const bleAriaLabel = hasRssi
                    ? t('connectionPanel.pickerDeviceAriaWithRssi', {
                        name: displayName,
                        address: identity.display,
                        rssi: Math.round(device.rssi!),
                      })
                    : t('connectionPanel.pickerDeviceAria', {
                        name: displayName,
                        address: identity.display,
                      });
                  return (
                    <button
                      key={device.deviceId}
                      type="button"
                      aria-label={bleAriaLabel}
                      {...{ [PARENT_HOVER_ATTR]: '' }}
                      onClick={() => {
                        handleSelectBleDevice(device.deviceId);
                      }}
                      className="hover:bg-sidebar-active-bg border-ink-800 w-full border-b px-4 py-3 text-left transition-colors last:border-b-0"
                    >
                      <div className="text-ink-200 flex items-center gap-2 text-sm">
                        <ConnectionIcon type="ble" trigger={parentIconTrigger} />
                        <span className="min-w-0 flex-1 truncate">{displayName}</span>
                        {hasRssi ? (
                          <span className="text-muted flex shrink-0 items-center gap-1 text-xs">
                            <SignalBars rssi={device.rssi} className="h-3 w-4" />
                            {t('connectionPanel.bleRssiDbm', {
                              rssi: Math.round(device.rssi!),
                            })}
                          </span>
                        ) : null}
                      </div>
                      {identity.display !== displayName ? (
                        <div className="text-muted ml-7 font-mono text-xs">{identity.display}</div>
                      ) : null}
                    </button>
                  );
                })
              )}
            </div>
            {(() => {
              const weakListed = bleDevices
                .map((d) => d.rssi)
                .filter((r): r is number => r != null && Number.isFinite(r) && isWeakBleRssi(r));
              const weakest = weakListed.length > 0 ? Math.min(...weakListed) : null;
              return <BleWeakSignalBanner rssi={weakest} />;
            })()}
            {bleDevices.some((d) => d.deviceName === 'AdaDFU') && (
              <p className="text-muted border-ink-800 border-t px-4 py-2 text-xs">
                {t('connectionPanel.hintAdaDfuBle')}
              </p>
            )}
            {protocol === 'meshcore' && (
              <p className="border-ink-800 border-t px-4 py-2 text-xs text-orange-400">
                <Trans
                  i18nKey="connectionPanel.meshcoreBlePairingHint"
                  components={{ strong: <strong /> }}
                />
                {isWindows && <> {t('connectionPanel.meshcoreBleWindowsInAppPairingHint')}</>}
              </p>
            )}
          </div>
        )}

        {/* Embedded Serial Port Picker */}
        {showSerialPicker && (
          <div
            role="region"
            aria-labelledby="serial-port-picker-heading"
            className="bg-deep-black border-ink-800 w-full overflow-hidden rounded-xl border"
          >
            <div className="border-ink-800 flex min-h-12 items-center justify-between gap-2 border-b px-4 py-2">
              <span id="serial-port-picker-heading" className="text-ink-200 text-sm font-semibold">
                {t('connectionPanel.selectSerialPort')}
              </span>
              <div className="flex items-center gap-2">
                <span className="text-ink-300 text-xs" aria-live="polite">
                  {t('connectionPanel.devicesFound', { count: serialPorts.length })}
                </span>
                {serialPorts.length > 0 ? (
                  <PickerSortControls
                    mode="serial"
                    sortKey={serialPickerSort.key}
                    sortDir={serialPickerSort.dir}
                    onSortClick={(key) => {
                      setSerialPickerSort((prev) => nextPickerSort(prev, key));
                    }}
                  />
                ) : null}
              </div>
            </div>
            <div className="max-h-60 overflow-y-auto">
              {serialPorts.length === 0 ? (
                <div className="text-muted px-4 py-6 text-center text-sm">
                  {t('connectionPanel.noSerialPorts')}
                </div>
              ) : (
                sortedSerialPorts.map((port) => {
                  const cachedNodeName = getSerialPortNodeName(port.portId);
                  const serialDetails = `${port.portName}${port.vendorId ? ` (VID: ${port.vendorId})` : ''}${port.productId ? ` PID: ${port.productId}` : ''}`;
                  const serialAriaLabel = `${cachedNodeName ? `${cachedNodeName} ` : ''}${port.displayName} ${serialDetails}`;
                  return (
                    <button
                      key={port.portId}
                      type="button"
                      aria-label={serialAriaLabel}
                      {...{ [PARENT_HOVER_ATTR]: '' }}
                      onClick={() => {
                        handleSelectSerialPort(port.portId);
                      }}
                      className="hover:bg-sidebar-active-bg border-ink-800 w-full border-b px-4 py-3 text-left transition-colors last:border-b-0"
                    >
                      <div className="text-ink-200 flex items-center gap-2 text-sm">
                        <ConnectionIcon type="serial" trigger={parentIconTrigger} />
                        {cachedNodeName ?? port.displayName}
                      </div>
                      <div className="text-muted ml-7 font-mono text-xs">
                        {port.portName}
                        {port.vendorId && ` (VID: ${port.vendorId})`}
                        {port.productId && ` PID: ${port.productId}`}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* Error in progress view */}
        {error && (
          <div role="alert" className={`w-full ${NOTICE_CLASS.error}`}>
            {error}
            <ConnectionErrorHelpBar helpTopicId={errorHelpTopicId} protocol={protocol} />
          </div>
        )}

        {/* Re-pair button for Linux / Windows BLE pairing issues */}
        {rePairDeviceId && (
          <Button variant="primary" onClick={handleRePair}>
            {t('connectionPanel.rePairDevice')}
          </Button>
        )}

        {/* PIN input prompt for Linux BLE pairing (connecting view) */}
        {showPinPrompt && (
          <div className={`w-full ${NOTICE_CLASS.info}`}>
            {renderPinForm(() => {
              void handlePinSubmit();
            })}
          </div>
        )}

        <Button onClick={handleCancelConnection}>{t('common.cancel')}</Button>
      </div>
    );
  }

  // ─── Shared MQTT section ────────────────────────────────────────
  const disconnectMqttAsync = (
    reason: string,
    connectionId?: string,
  ): Promise<{ ok: true } | { ok: false; message: string }> => {
    markMqttUserDisconnect();
    const mqttProtocol =
      protocol === 'meshcore' ? 'meshcore' : protocol === 'meshcom' ? 'meshcom' : 'meshtastic';
    const request = connectionId
      ? window.electronAPI.mqtt.disconnect(mqttProtocol, connectionId)
      : window.electronAPI.mqtt.disconnect(mqttProtocol);
    return request
      .then(() => ({ ok: true as const }))
      .catch((err: unknown) => {
        console.warn(
          `mcL0409 [ConnectionPanel] mqtt.disconnect (${reason}) failed: ` +
            errLikeToLogString(err),
        );
        return { ok: false as const, message: err instanceof Error ? err.message : String(err) };
      });
  };

  const disconnectMqtt = (reason: string, connectionId?: string) => {
    void disconnectMqttAsync(reason, connectionId);
  };

  const mqttAuthDocsLink =
    protocol === 'meshcore' ? (
      <DocsSiteLink
        href={LETSMESH_MQTT_AUTH_DOCS_URL}
        labelKey="connectionPanel.mqttAuthDocsLink"
        className="hover:text-bright-green text-muted text-xs transition-colors"
      />
    ) : null;

  const mqttPrimaryStatusLabel = (status: MQTTStatus): string => {
    switch (status) {
      case 'connected':
        return t('connectionPanel.mqttFeeds.statusConnected');
      case 'connecting':
        return t('connectionPanel.mqttFeeds.statusConnecting');
      case 'error':
        return t('connectionPanel.mqttFeeds.statusError');
      default:
        return t('connectionPanel.mqttFeeds.statusDisconnected');
    }
  };

  const connectMqttPrimary = () => {
    setMqttError(null);
    const committedPsks = commitChannelPskDraft();
    const settings: Parameters<typeof window.electronAPI.mqtt.connect>[0] = {
      ...activeMqttSettings,
      channelPsks:
        protocol === 'meshtastic' && committedPsks.length > 0 ? committedPsks : undefined,
      mqttTransportProtocol: protocol === 'meshcom' ? 'meshcom' : 'meshtastic',
    };
    window.electronAPI.mqtt.connect(settings).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      const topicId = helpTopicIdFromMqttErrorMessage(msg);
      setMqttError(msg);
      setMqttHelpTopicId(topicId);
      pushHelpAwareErrorToast(msg, topicId, 6000, protocol);
      console.warn('mcL0411 [ConnectionPanel] mqtt.connect failed: ' + errLikeToLogString(err));
    });
  };

  // ─── MeshCore analyzer feeds (publish-only extra brokers) ──────────
  const meshcoreFeedLabel = (feed: MeshcoreMqttFeed): string =>
    feed.name.trim() || t('connectionPanel.meshcoreFeeds.unnamedFeed');

  // `mqttStatus` covers chat and every analyzer, so each row reads its own connection.
  const meshcoreConnectionStatus = (connectionId: string): MQTTStatus =>
    meshcoreFeedStatuses[connectionId] ?? 'disconnected';

  /** Any live MQTT session for this protocol (primary broker or publish-only feeds). */
  const mqttRateActive =
    mqttStatus === 'connected' ||
    mqttStatus === 'connecting' ||
    (protocol === 'meshcore' &&
      Object.values(meshcoreFeedStatuses).some(
        (status) => status === 'connected' || status === 'connecting',
      )) ||
    (protocol === 'meshtastic' &&
      Object.values(meshtasticFeedStatuses).some(
        (status) => status === 'connected' || status === 'connecting',
      ));

  const meshcoreFeedStatusLabel = (status: MQTTStatus): string => {
    switch (status) {
      case 'connected':
        return t('connectionPanel.meshcoreFeeds.statusConnected');
      case 'connecting':
        return t('connectionPanel.meshcoreFeeds.statusConnecting');
      case 'error':
        return t('connectionPanel.meshcoreFeeds.statusError');
      default:
        return t('connectionPanel.meshcoreFeeds.statusDisconnected');
    }
  };

  const disconnectMeshcoreFeed = (connectionId: string) => {
    if (connectionId === MESHCORE_MQTT_CHAT_CONNECTION_ID) {
      disconnectMqtt('feed-list', MESHCORE_MQTT_CHAT_CONNECTION_ID);
      return;
    }
    // Feed drops must not suppress the chat broker's connection-loss notice.
    window.electronAPI.mqtt.disconnect('meshcore', connectionId).catch((err: unknown) => {
      console.warn(
        'mcL1512 [ConnectionPanel] mqtt.disconnect (feed) failed: ' + errLikeToLogString(err),
      );
    });
  };

  const connectMeshcoreChatNow = () => {
    if (isMeshcoreChatClearInFlight()) return;
    setMqttError(null);
    void (async () => {
      // Always the chat entry, even when the editor is pointed at an analyzer feed.
      const chatSettings = meshcoreMqttSettings;
      const revision = bumpMeshcoreChatRevision();
      const prepared = await prepareMeshcoreMqttConnect({
        preset: meshcorePreset,
        settings: { ...chatSettings, mqttTransportProtocol: 'meshcore' },
        ensureIdentity: ensureMeshcoreMqttIdentity
          ? async () => {
              await ensureMeshcoreMqttIdentity();
            }
          : undefined,
      });
      if (!prepared.ok) {
        if (getMeshcoreChatRevision() !== revision) return;
        const { failure } = prepared;
        setMqttError(
          failure.errorKey
            ? t(asAppTranslationKey(failure.errorKey), failure.params ?? {})
            : failure.message,
        );
        return;
      }
      if (getMeshcoreChatRevision() !== revision) return;
      // Never overwrite a newer draft edited while preparation was awaiting.
      if (prepared.settings.topicPrefix !== chatSettings.topicPrefix) {
        setMeshcoreMqttSettings((prev) => ({
          ...prev,
          topicPrefix: prepared.settings.topicPrefix,
        }));
      }
      try {
        await window.electronAPI.mqtt.connect(prepared.settings);
        if (getMeshcoreChatRevision() === revision) {
          clearMeshcoreDirty(MESHCORE_MQTT_CHAT_CONNECTION_ID);
        }
      } catch (err: unknown) {
        markMeshcoreDirty(MESHCORE_MQTT_CHAT_CONNECTION_ID);
        const msg = err instanceof Error ? err.message : String(err);
        const topicId = helpTopicIdFromMqttErrorMessage(msg);
        setMqttError(msg);
        setMqttHelpTopicId(topicId);
        pushHelpAwareErrorToast(msg, topicId, 6000, protocol);
        console.warn('mcL0411 [ConnectionPanel] mqtt.connect failed: ' + errLikeToLogString(err));
      }
    })();
  };

  const connectMeshcoreFeedNow = (feed: MeshcoreMqttFeed) => {
    setMeshcoreFeedError(null);
    const attempt = ++meshcoreAttemptSeqRef.current;
    meshcoreFeedAttemptRef.current[feed.id] = attempt;
    const revision = meshcoreFeedRevisionRef.current[feed.id] ?? 0;
    void connectMeshcoreMqttFeed(feed, {
      isStillCurrent: () =>
        meshcoreFeedAttemptRef.current[feed.id] === attempt &&
        (meshcoreFeedRevisionRef.current[feed.id] ?? 0) === revision &&
        meshcoreFeedsRef.current.some((current) => current.id === feed.id),
    })
      .then((connected) => {
        if (!connected) return;
        if (meshcoreFeedAttemptRef.current[feed.id] !== attempt) return;
        if ((meshcoreFeedRevisionRef.current[feed.id] ?? 0) !== revision) return;
        clearMeshcoreDirty(feed.id);
      })
      .catch((e: unknown) => {
        const failure = e instanceof MeshcoreMqttConnectError ? e.failure : null;
        setMeshcoreFeedError(
          failure?.errorKey
            ? t(asAppTranslationKey(failure.errorKey), failure.params ?? {})
            : (failure?.message ?? (e instanceof Error ? e.message : String(e))),
        );
        console.warn('mcL1511 [ConnectionPanel] feed connect failed ' + errLikeToLogString(e));
      });
  };

  const setMeshcoreFeedEnabled = (feed: MeshcoreMqttFeed, enabled: boolean) => {
    setMeshcoreFeedError(null);
    if (enabled && !canEnableMeshcoreMqttFeed(meshcoreFeeds)) {
      setMeshcoreFeedError(
        t('connectionPanel.meshcoreFeeds.enabledLimit', {
          max: MAX_MESHCORE_MQTT_ENABLED_PUBLISH_FEEDS,
        }),
      );
      return;
    }
    const duplicate =
      enabled && meshcoreFeedOverrideWarning(meshcoreFeeds, { ...feed, enabled: true });
    setMeshcoreFeeds((prev) => updateMeshcoreMqttFeed(prev, feed.id, { enabled }));
    if (enabled) {
      connectMeshcoreFeedNow({ ...feed, enabled: true });
    } else {
      meshcoreFeedAttemptRef.current[feed.id] = -1;
      disconnectMeshcoreFeed(feed.id);
    }
    // Set after connectMeshcoreFeedNow clears errors so the advisory survives a successful start.
    if (duplicate) setMeshcoreFeedError(t('connectionPanel.meshcoreFeeds.duplicateWarning'));
  };

  const closeMeshcoreBrokerEditor = () => {
    setMeshcoreEditorTarget(null);
    setMeshcoreEditorNonce((n) => n + 1);
  };

  const addMeshcoreBroker = () => {
    setMeshcoreFeedError(null);
    if (meshcoreFeeds.length >= MAX_MESHCORE_MQTT_PUBLISH_FEEDS) {
      setMeshcoreFeedError(
        t('connectionPanel.meshcoreFeeds.savedLimit', { max: MAX_MESHCORE_MQTT_PUBLISH_FEEDS }),
      );
      return;
    }
    const preset: MeshcoreMqttPreset = 'meshmapper';
    const seed = applyMeshcoreMqttPreset(preset, {
      ...meshcoreMqttSettings,
      password: '',
      username: '',
      tokenExpiresAt: undefined,
      autoLaunch: false,
      // Legacy cross-protocol migrations can leave Meshtastic PSKs on the chat record.
      channelPsks: undefined,
    });
    // Keep the mesh's regional topic prefix so feeds publish to the same stream as chat.
    const chatPrefix = parseMeshcoreIataTopicPrefix(meshcoreMqttSettings.topicPrefix);
    if (chatPrefix.ok) seed.topicPrefix = chatPrefix.normalized;
    const feed = createMeshcoreMqttFeed({
      name: t('connectionPanel.meshcoreFeeds.newBrokerName'),
      preset,
      settings: { ...seed, meshcorePacketLoggerEnabled: true },
    });
    if (!feed) return;
    setMeshcoreFeeds((prev) => [...prev, feed]);
  };

  const deleteMeshcoreFeedNow = (feed: MeshcoreMqttFeed) => {
    meshcoreFeedAttemptRef.current[feed.id] = -1;
    // Status is `disconnected` during reconnect backoff while lastSettings is still set.
    disconnectMeshcoreFeed(feed.id);
    setMeshcoreFeeds((prev) => deleteMeshcoreMqttFeed(prev, feed.id));
    setMeshcoreFeedError(null);
    if (meshcoreEditorTarget === feed.id) setMeshcoreEditorTarget(null);
  };

  /** Remove the MeshCore chat broker after main disconnect and durable persistence succeed. */
  const clearMeshcoreChatNow = async () => {
    if (isMeshcoreChatClearInFlight()) return;
    const revision = beginMeshcoreChatClear();
    try {
      const disconnected = await disconnectMqttAsync(
        'clear-chat',
        MESHCORE_MQTT_CHAT_CONNECTION_ID,
      );
      if (getMeshcoreChatRevision() !== revision) return;
      if (!disconnected.ok) {
        setMqttError(disconnected.message);
        return;
      }
      const cleared: MQTTSettings = {
        ...MESHCORE_MQTT_DEFAULTS,
        server: '',
        username: '',
        password: '',
        autoLaunch: false,
        meshcorePacketLoggerEnabled: false,
        tokenExpiresAt: undefined,
      };
      const persisted = await flushPendingMqttSaveAsync(
        meshcoreMqttSaveTimerRef,
        getMqttSettingsStorageKey('meshcore'),
        cleared,
        () => getMeshcoreChatRevision() === revision,
      );
      if (getMeshcoreChatRevision() !== revision) return;
      if (!persisted) {
        setMqttError(t('connectionPanel.meshcoreFeeds.saveFailed'));
        return;
      }
      clearMeshcoreDirty(MESHCORE_MQTT_CHAT_CONNECTION_ID);
      setMqttError(null);
      setMqttWarning(null);
      setMeshcoreChatName('');
      setMeshcorePreset('custom');
      meshcoreMqttSettingsRef.current = cleared;
      setMeshcoreMqttSettings(cleared);
      setRendererStorageItem('mesh-client:mqttPreset:meshcore', 'custom');
      if (meshcoreEditorTarget === MESHCORE_MQTT_CHAT_CONNECTION_ID) setMeshcoreEditorTarget(null);
    } finally {
      endMeshcoreChatClear();
    }
  };

  const connectMeshcoreBroker = (connectionId: string): void => {
    closeMeshcoreBrokerEditor();
    if (connectionId === MESHCORE_MQTT_CHAT_CONNECTION_ID) {
      connectMeshcoreChatNow();
      return;
    }
    const feed = meshcoreFeedsRef.current.find((current) => current.id === connectionId);
    if (feed) connectMeshcoreFeedNow(feed);
  };

  const meshcoreBrokerRow = (args: {
    id: string;
    name: string;
    isChat: boolean;
    status: MQTTStatus;
    settings: MQTTSettings;
    feed?: MeshcoreMqttFeed;
    /** A feed's open editor, shown under its row. */
    editor?: ReactNode;
  }) => {
    const { id, name, isChat, status, settings, feed, editor } = args;
    const dirty = meshcoreDirtyConnections[id];
    const base = settings.topicPrefix.endsWith('/')
      ? settings.topicPrefix
      : `${settings.topicPrefix}/`;
    const topic = isChat ? `${base}#` : meshcorePacketTopic(settings);
    return (
      <MqttBrokerRow
        key={id}
        name={name}
        roleLabel={
          isChat
            ? t('connectionPanel.meshcoreFeeds.roleChat')
            : t('connectionPanel.meshcoreFeeds.roleFeed')
        }
        status={status}
        statusLabel={meshcoreFeedStatusLabel(status)}
        endpoint={`${settings.server}:${settings.port}`}
        topic={topic}
        enabled={isChat ? meshcoreMqttSettings.autoLaunch : (feed?.enabled ?? false)}
        dirty={dirty}
        editExpanded={isChat ? undefined : editor != null}
        activity={
          <MqttLinkActivity
            compact
            protocol="meshcore"
            connectionId={id}
            active={status === 'connected'}
            expectsInbound={isChat}
          />
        }
        labels={{
          connectAria: t('connectionPanel.meshcoreFeeds.connectAria', { name }),
          cancelAria: t('connectionPanel.meshcoreFeeds.cancelAria', { name }),
          disconnectAria: t('connectionPanel.meshcoreFeeds.disconnectAria', { name }),
          reconnectAria: t('connectionPanel.meshcoreFeeds.reconnectAria', { name }),
          editAria: t('connectionPanel.meshcoreFeeds.editAria', { name }),
          enabledAria: t('connectionPanel.meshcoreFeeds.enabledAria', { name }),
          deleteAria: t('connectionPanel.meshcoreFeeds.deleteAria', { name }),
          connect: t('connectionPanel.meshcoreFeeds.connect'),
          cancel: t('connectionPanel.cancelMqttConnect'),
          disconnect: t('connectionPanel.meshcoreFeeds.disconnect'),
          reconnect: t('connectionPanel.meshcoreFeeds.reconnect'),
          edit: t('connectionPanel.meshcoreFeeds.edit'),
          autoConnect: t('connectionPanel.meshcoreFeeds.autoConnect'),
          deleteLabel: t('common.delete'),
        }}
        onConnect={() => {
          connectMeshcoreBroker(id);
        }}
        onCancel={() => {
          disconnectMeshcoreFeed(id);
        }}
        onDisconnect={() => {
          disconnectMeshcoreFeed(id);
        }}
        onReconnect={() => {
          connectMeshcoreBroker(id);
        }}
        onEdit={() => {
          setMeshcoreEditorTarget(editor != null ? null : id);
          setMeshcoreEditorNonce((n) => n + 1);
        }}
        onToggleEnabled={(next) => {
          if (isChat) {
            setMeshcoreMqttSettings((prev) => ({ ...prev, autoLaunch: next }));
          } else if (feed) {
            setMeshcoreFeedEnabled(feed, next);
          }
        }}
        onDelete={
          isChat
            ? () => {
                void clearMeshcoreChatNow();
              }
            : feed
              ? () => {
                  deleteMeshcoreFeedNow(feed);
                }
              : undefined
        }
      >
        {editor}
      </MqttBrokerRow>
    );
  };

  const meshcoreBrokersPanel =
    protocol === 'meshcore' ? (
      <div data-setting-anchor="connection.mqtt.meshcoreChat" className="space-y-2">
        <p id="conn-meshcore-chat" className="text-muted text-xs">
          {t('connectionPanel.meshcoreFeeds.chatOption')}
        </p>
        {meshcoreChatConfigured ? (
          <ul className="space-y-1.5" aria-labelledby="conn-meshcore-chat">
            {meshcoreBrokerRow({
              id: MESHCORE_MQTT_CHAT_CONNECTION_ID,
              name: meshcoreChatLabel,
              isChat: true,
              status: meshcoreConnectionStatus(MESHCORE_MQTT_CHAT_CONNECTION_ID),
              settings: meshcoreMqttSettings,
            })}
          </ul>
        ) : (
          <div className="border-ink-700 bg-ink-950/40 flex flex-wrap items-center justify-between gap-2 rounded border px-2 py-1.5">
            <p className="text-muted text-xs">{t('connectionPanel.meshcoreFeeds.noChatBroker')}</p>
            <Button
              size="sm"
              onClick={() => {
                setMeshcoreEditorTarget(MESHCORE_MQTT_CHAT_CONNECTION_ID);
                setMeshcoreEditorNonce((n) => n + 1);
              }}
            >
              {t('connectionPanel.meshcoreFeeds.addChatBroker')}
            </Button>
          </div>
        )}
      </div>
    ) : null;

  const meshtasticPrimaryBrokerName = activeMqttProfile
    ? activeMqttProfile.name
    : meshtasticPreset === 'official-plain'
      ? t('connectionPanel.meshtasticPreset.officialPlain')
      : meshtasticPreset === 'liam'
        ? t('connectionPanel.meshtasticPreset.liam')
        : t('connectionPanel.meshtasticPreset.custom');
  const meshtasticPrimaryBrokerTopic = `${
    activeMqttSettings.topicPrefix.endsWith('/')
      ? activeMqttSettings.topicPrefix
      : `${activeMqttSettings.topicPrefix}/`
  }#`;
  const meshtasticPrimaryBrokerRow =
    protocol === 'meshtastic' ? (
      <MqttBrokerRow
        name={meshtasticPrimaryBrokerName}
        roleLabel={t('connectionPanel.mqttFeeds.roleChat')}
        status={mqttStatus}
        statusLabel={mqttPrimaryStatusLabel(mqttStatus)}
        endpoint={`${activeMqttSettings.server}:${activeMqttSettings.port}`}
        topic={meshtasticPrimaryBrokerTopic}
        enabled={activeMqttSettings.autoLaunch}
        labels={{
          connectAria: t('connectionPanel.mqttFeeds.connectAria', {
            name: meshtasticPrimaryBrokerName,
          }),
          cancelAria: t('connectionPanel.mqttFeeds.cancelAria', {
            name: meshtasticPrimaryBrokerName,
          }),
          disconnectAria: t('connectionPanel.mqttFeeds.disconnectAria', {
            name: meshtasticPrimaryBrokerName,
          }),
          reconnectAria: t('connectionPanel.mqttFeeds.reconnectAria', {
            name: meshtasticPrimaryBrokerName,
          }),
          editAria: t('connectionPanel.mqttFeeds.editAria', { name: meshtasticPrimaryBrokerName }),
          enabledAria: t('connectionPanel.mqttFeeds.enabledAria', {
            name: meshtasticPrimaryBrokerName,
          }),
          deleteAria: t('connectionPanel.mqttFeeds.deleteAria', {
            name: meshtasticPrimaryBrokerName,
          }),
          connect: t('connectionPanel.mqttFeeds.connect'),
          cancel: t('connectionPanel.cancelMqttConnect'),
          disconnect: t('connectionPanel.mqttFeeds.disconnect'),
          reconnect: t('connectionPanel.mqttFeeds.reconnect'),
          edit: t('connectionPanel.mqttFeeds.edit'),
          autoConnect: t('connectionPanel.mqttFeeds.autoConnect'),
          deleteLabel: t('common.delete'),
        }}
        onConnect={connectMqttPrimary}
        onCancel={() => {
          disconnectMqtt('cancel');
        }}
        onDisconnect={() => {
          disconnectMqtt('primary');
        }}
        onReconnect={connectMqttPrimary}
        onEdit={() => {
          const field = document.getElementById('mqtt-server');
          if (field) {
            field.scrollIntoView({ block: 'center' });
            field.focus();
            return;
          }
          document.getElementById('mqtt-broker-summary')?.scrollIntoView({ block: 'center' });
        }}
        onToggleEnabled={(next) => {
          updateMqtt('autoLaunch', next, false);
        }}
      />
    ) : null;

  const meshtasticFeedsSection =
    protocol === 'meshtastic' ? (
      <MeshtasticMqttFeedsSection
        primarySettings={mqttSettings}
        primaryBrokerRow={meshtasticPrimaryBrokerRow}
      />
    ) : null;

  const meshcoreConnectionNameField =
    protocol === 'meshcore' ? (
      <div data-setting-anchor="connection.mqtt.meshcoreFeedName" className="space-y-1">
        <label htmlFor="meshcore-feed-name" className="text-muted text-xs">
          {t('connectionPanel.meshcoreFeeds.nameLabel')}
        </label>
        <input
          id="meshcore-feed-name"
          type="text"
          value={editingMeshcoreFeed ? editingMeshcoreFeed.name : meshcoreChatName}
          maxLength={MESHCORE_MQTT_FEED_NAME_MAX_LENGTH}
          placeholder={meshcoreChatLabel}
          onChange={(e) => {
            const value = e.target.value;
            if (editingMeshcoreFeed) {
              setMeshcoreFeeds((prev) =>
                updateMeshcoreMqttFeed(prev, editingMeshcoreFeed.id, { name: value }),
              );
            } else {
              setMeshcoreChatName(value);
            }
          }}
          onBlur={(e) => {
            const trimmed = e.currentTarget.value.trim();
            if (editingMeshcoreFeed) {
              setMeshcoreFeeds((prev) =>
                updateMeshcoreMqttFeed(prev, editingMeshcoreFeed.id, { name: trimmed }),
              );
            } else {
              setMeshcoreChatName(trimmed);
            }
          }}
          className={INPUT_CLASS}
        />
      </div>
    ) : null;

  const meshcorePresetEditor =
    protocol === 'meshcore' ? (
      <>
        {protocol === 'meshcore' && (
          <div data-setting-anchor="connection.mqtt.meshcorePreset" className="space-y-1">
            <p id="conn-meshcore-network-preset" className="text-muted text-xs">
              {t('connectionPanel.networkPreset')}
            </p>
            <MqttNetworkPresetSelect
              key={`meshcore-preset-${meshcoreEditorTarget}-${meshcorePresetSelectNonce}`}
              id="conn-meshcore-network-preset-select"
              labelledById="conn-meshcore-network-preset"
              value={activeMeshcorePreset}
              options={[
                { value: 'letsmesh', label: t('connectionPanel.meshcorePreset.letsmesh') },
                { value: 'meshmapper', label: t('connectionPanel.meshcorePreset.meshmapper') },
                {
                  value: 'coloradomesh',
                  label: t('connectionPanel.meshcorePreset.coloradomesh'),
                },
                { value: 'waev', label: t('connectionPanel.meshcorePreset.waev') },
                { value: 'meshatse', label: t('connectionPanel.meshcorePreset.meshatse') },
                { value: 'meshcoreca', label: t('connectionPanel.meshcorePreset.meshcoreca') },
                { value: 'eastmesh', label: t('connectionPanel.meshcorePreset.eastmesh') },
                { value: 'rflab', label: t('connectionPanel.meshcorePreset.rflab') },
                { value: 'chimesh', label: t('connectionPanel.meshcorePreset.chimesh') },
                { value: 'ripple', label: t('connectionPanel.meshcorePreset.ripple') },
                { value: 'custom', label: t('connectionPanel.meshcorePreset.custom') },
              ]}
              onSelect={(value) => {
                const id = value as MeshcoreMqttPreset;
                if (id === 'custom') {
                  setActiveMeshcorePreset(id);
                  return;
                }
                if (id === 'ripple') {
                  if (!window.confirm(t('connectionPanel.ripplePresetConfirm'))) {
                    // Cancelled: force the controlled select to snap back to the current preset.
                    setMeshcorePresetSelectNonce((n) => n + 1);
                    return;
                  }
                }
                if (id === 'coloradomesh') {
                  if (!window.confirm(t('connectionPanel.coloradoPresetConfirm'))) {
                    setMeshcorePresetSelectNonce((n) => n + 1);
                    return;
                  }
                  setRendererStorageItem(COLORADO_MQTT_REGION_ACK_KEY, '1');
                }
                setActiveMeshcorePreset(id);
                const fromIdentity = letsMeshMqttUsernameFromIdentity(readMeshcoreIdentity());
                setActiveMqttSettings((prev) => {
                  const next = {
                    ...applyMeshcoreMqttPreset(id, prev),
                    username: fromIdentity || prev.username,
                  };
                  // Device-signing presets omit topicPrefix; keep a prior valid IATA, else clear
                  // so the picklist prompts instead of leaving a stale non-IATA value.
                  if (
                    isDeviceSigningMeshcorePreset(id) &&
                    !parseMeshcoreIataTopicPrefix(prev.topicPrefix).ok
                  ) {
                    next.topicPrefix = '';
                  }
                  return next;
                });
              }}
            />
            {activeMeshcorePreset === 'coloradomesh' && (
              <p className="text-xs text-orange-400">{t('connectionPanel.coloradoServerNote')}</p>
            )}
            {activeMeshcorePreset === 'meshcoreca' && (
              <div
                data-setting-anchor="connection.mqtt.meshcoreCaBroker"
                className="flex flex-wrap items-center gap-2 pt-1"
                role="group"
                aria-label={t('connectionPanel.meshcoreCaBroker')}
              >
                <span className="text-muted text-xs">{t('connectionPanel.broker')}</span>
                <button
                  type="button"
                  aria-pressed={activeMqttSettings.server === MESHCORE_CA_HOST_PRIMARY}
                  onClick={() => {
                    const fromIdentity = letsMeshMqttUsernameFromIdentity(readMeshcoreIdentity());
                    setActiveMqttSettings((prev) => ({
                      ...prev,
                      server: MESHCORE_CA_HOST_PRIMARY,
                      port: 443,
                      useWebSocket: true,
                      tlsEnabled: true,
                      wsPath: '/mqtt',
                      keepalive: 30,
                      username: fromIdentity || prev.username,
                    }));
                  }}
                  className={chipClass(activeMqttSettings.server === MESHCORE_CA_HOST_PRIMARY)}
                >
                  {t('connectionPanel.meshcoreCaPrimary')}
                </button>
                <button
                  type="button"
                  aria-pressed={activeMqttSettings.server === MESHCORE_CA_HOST_BACKUP}
                  onClick={() => {
                    const fromIdentity = letsMeshMqttUsernameFromIdentity(readMeshcoreIdentity());
                    setActiveMqttSettings((prev) => ({
                      ...prev,
                      server: MESHCORE_CA_HOST_BACKUP,
                      port: 443,
                      useWebSocket: true,
                      tlsEnabled: true,
                      wsPath: '/mqtt',
                      keepalive: 30,
                      username: fromIdentity || prev.username,
                    }));
                  }}
                  className={chipClass(activeMqttSettings.server === MESHCORE_CA_HOST_BACKUP)}
                >
                  {t('connectionPanel.meshcoreCaBackup')}
                </button>
              </div>
            )}
            {activeMeshcorePreset === 'letsmesh' && (
              <div
                data-setting-anchor="connection.mqtt.letsMeshRegion"
                className="flex flex-wrap items-center gap-2 pt-1"
                role="group"
                aria-label={t('connectionPanel.letsMeshRegion')}
              >
                <span className="text-muted text-xs">{t('connectionPanel.region')}</span>
                <button
                  type="button"
                  aria-pressed={activeMqttSettings.server === LETSMESH_HOST_US}
                  onClick={() => {
                    const fromIdentity = letsMeshMqttUsernameFromIdentity(readMeshcoreIdentity());
                    setActiveMqttSettings((prev) => ({
                      ...prev,
                      server: LETSMESH_HOST_US,
                      port: 443,
                      useWebSocket: true,
                      tlsEnabled: true,
                      wsPath: '/ws',
                      keepalive: 60,
                      username: fromIdentity || prev.username,
                    }));
                  }}
                  className={chipClass(activeMqttSettings.server === LETSMESH_HOST_US)}
                >
                  {t('connectionPanel.letsMeshRegionUs')}
                </button>
                <button
                  type="button"
                  aria-pressed={activeMqttSettings.server === LETSMESH_HOST_EU}
                  onClick={() => {
                    const fromIdentity = letsMeshMqttUsernameFromIdentity(readMeshcoreIdentity());
                    setActiveMqttSettings((prev) => ({
                      ...prev,
                      server: LETSMESH_HOST_EU,
                      port: 443,
                      useWebSocket: true,
                      tlsEnabled: true,
                      wsPath: '/ws',
                      keepalive: 60,
                      username: fromIdentity || prev.username,
                    }));
                  }}
                  className={chipClass(activeMqttSettings.server === LETSMESH_HOST_EU)}
                >
                  {t('connectionPanel.letsMeshRegionEu')}
                </button>
              </div>
            )}
          </div>
        )}
        {protocol === 'meshcore' &&
          usesMeshcoreDeviceSigningMqtt(activeMeshcorePreset, activeMqttSettings) &&
          letsMeshPresetConfigurationDeviation(activeMqttSettings) && (
            <div className={NOTICE_CLASS.warn}>
              {meshcorePresetDeviationText(t, activeMeshcorePreset)}
            </div>
          )}
        {protocol === 'meshcore' &&
          usesMeshcoreDeviceSigningMqtt(activeMeshcorePreset, activeMqttSettings) && (
            <div className={hasPrivateKey ? NOTICE_CLASS.success : NOTICE_CLASS.warn}>
              {hasPrivateKey && readMeshcoreIdentity()?.public_key
                ? t('connectionPanel.meshcoreMqttIdentity.hasPrivateKey')
                : t('connectionPanel.meshcoreMqttIdentity.noPrivateKey')}
            </div>
          )}
        {protocol === 'meshcore' &&
          usesMeshcoreDeviceSigningMqtt(activeMeshcorePreset, activeMqttSettings) &&
          hasPrivateKey &&
          meshcoreClientKeyHex !== '' && (
            <div className="space-y-1">
              <span className={FIELD_LABEL_CLASS}>
                {t('connectionPanel.meshcoreMqttIdentity.clientKey')}
              </span>
              <CopyField
                value={meshcoreClientKeyHex}
                display={shortenClientKey(meshcoreClientKeyHex)}
                copyLabel={t('connectionPanel.meshcoreMqttIdentity.copyClientKey')}
              />
            </div>
          )}
        {protocol === 'meshcore' && editingMeshcoreFeed && (
          <div className={`flex items-start gap-2 ${NOTICE_CLASS.info}`}>
            <span className="leading-snug">
              {t('connectionPanel.meshcoreFeeds.packetLoggerAlwaysOn', {
                topic: `{topicPrefix}/meshcore/packets`,
              })}
            </span>
          </div>
        )}
        {protocol === 'meshcore' && !editingMeshcoreFeed && (
          <MeshcorePacketLoggerField
            preset={activeMeshcorePreset}
            checked={activeMqttSettings.meshcorePacketLoggerEnabled ?? false}
            onChange={(checked) => {
              updateMqtt('meshcorePacketLoggerEnabled', checked);
            }}
          />
        )}
      </>
    ) : null;

  /** Shared MQTT broker fields (all protocols); the MeshCore preset/identity block is separate. */
  const mqttConnectionFields = (
    <>
      <div className="grid grid-cols-[minmax(0,1fr)_7rem] gap-3">
        <div data-setting-anchor="connection.mqtt.server" className="space-y-1">
          <label htmlFor="mqtt-server" className="text-muted text-xs">
            {t('connectionPanel.server')}
          </label>
          <input
            id="mqtt-server"
            type="text"
            value={activeMqttSettings.server}
            onChange={(e) => {
              updateMqtt('server', e.target.value);
            }}
            className={INPUT_CLASS}
          />
        </div>
        <div data-setting-anchor="connection.mqtt.port" className="space-y-1">
          <label htmlFor="mqtt-port" className="text-muted text-xs">
            {t('connectionPanel.port')}
          </label>
          <input
            id="mqtt-port"
            type="number"
            value={activeMqttSettings.port}
            onChange={(e) => {
              updateMqtt('port', clampTcpPort(e.target.value, 1883));
            }}
            className={INPUT_CLASS}
          />
        </div>
      </div>
      <div data-setting-anchor="connection.mqtt.tls" className="flex items-center gap-2">
        <input
          type="checkbox"
          id="mqtt-tls-enabled"
          checked={
            activeMqttSettings.tlsEnabled === true ||
            (activeMqttSettings.tlsEnabled !== false && activeMqttTls)
          }
          onChange={(e) => {
            updateMqtt('tlsEnabled', e.target.checked);
          }}
          className={CHECKBOX_CLASS}
        />
        <label htmlFor="mqtt-tls-enabled" className="text-body text-ink-200 cursor-pointer">
          {t('connectionPanel.mqttTlsEnabled')}
        </label>
      </div>
      {activeMqttTls && (
        <div
          data-setting-anchor="connection.mqtt.tlsInsecure"
          className={`flex items-center gap-2 ${NOTICE_CLASS.warn}`}
        >
          <input
            type="checkbox"
            id="mqtt-tls-insecure"
            checked={activeMqttSettings.tlsInsecure ?? false}
            onChange={(e) => {
              updateMqtt('tlsInsecure', e.target.checked);
            }}
            className={CHECKBOX_CLASS}
          />
          <label htmlFor="mqtt-tls-insecure" className="cursor-pointer text-xs text-orange-200">
            {t('connectionPanel.mqttTlsInsecure')}
          </label>
        </div>
      )}
      <div data-setting-anchor="connection.mqtt.webSocket" className="flex items-center gap-2">
        <input
          type="checkbox"
          id="mqtt-websocket"
          checked={activeMqttSettings.useWebSocket ?? false}
          onChange={(e) => {
            updateMqtt('useWebSocket', e.target.checked);
          }}
          className={CHECKBOX_CLASS}
        />
        <label htmlFor="mqtt-websocket" className="text-body text-ink-200 cursor-pointer">
          {t('connectionPanel.useWebSocket')}{' '}
          <span className="text-muted">{t('connectionPanel.wsRequired')}</span>
        </label>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div data-setting-anchor="connection.mqtt.username" className="space-y-1">
          <label htmlFor="mqtt-username" className="text-muted text-xs">
            {t('connectionPanel.username')}
          </label>
          <input
            id="mqtt-username"
            type="text"
            value={activeMqttSettings.username}
            onChange={(e) => {
              updateMqtt('username', e.target.value);
            }}
            className={INPUT_CLASS}
          />
        </div>
        <div data-setting-anchor="connection.mqtt.password" className="space-y-1">
          <label htmlFor="mqtt-password" className="text-muted text-xs">
            {t('connectionPanel.password')}
          </label>
          <div className="relative">
            <input
              id="mqtt-password"
              type={showMqttPassword ? 'text' : 'password'}
              value={activeMqttSettings.password}
              onChange={(e) => {
                updateMqtt('password', e.target.value);
              }}
              className={`${INPUT_CLASS} pr-14`}
            />
            <button
              type="button"
              onClick={() => {
                setShowMqttPassword((v) => !v);
              }}
              aria-label={
                showMqttPassword
                  ? t('connectionPanel.hidePassword')
                  : t('connectionPanel.showPassword')
              }
              className="text-muted hover:text-ink-200 absolute top-1/2 right-2.5 -translate-y-1/2 text-xs"
            >
              {showMqttPassword
                ? t('connectionPanel.hidePassword')
                : t('connectionPanel.showPassword')}
            </button>
          </div>
        </div>
      </div>
      <div data-setting-anchor="connection.mqtt.topicPrefix" className="space-y-1">
        <div className="flex items-center gap-1.5">
          <label
            htmlFor={
              protocol === 'meshcore' &&
              isIataScopedMeshcoreMqtt(activeMeshcorePreset, activeMqttSettings)
                ? 'mqtt-topic-prefix-iata'
                : 'mqtt-topic-prefix'
            }
            id="mqtt-topic-prefix-label"
            className="text-muted text-xs"
          >
            {protocol === 'meshcore' &&
            isIataScopedMeshcoreMqtt(activeMeshcorePreset, activeMqttSettings)
              ? t('connectionPanel.iataPicklist.label')
              : t('connectionPanel.topicPrefix')}
          </label>
          <HelpTooltip
            text={
              protocol === 'meshtastic'
                ? t('connectionPanel.topicPrefixHelp.meshtastic')
                : protocol === 'meshcom'
                  ? t('connectionPanel.topicPrefixHelp.meshcom')
                  : isDeviceSigningMeshcorePreset(activeMeshcorePreset) ||
                      isIataScopedMeshcoreMqtt(activeMeshcorePreset, activeMqttSettings)
                    ? t('connectionPanel.topicPrefixHelp.meshcoreLetsmesh')
                    : t('connectionPanel.topicPrefixHelp.meshcoreDefault')
            }
          />
        </div>
        {protocol === 'meshcore' &&
        isIataScopedMeshcoreMqtt(activeMeshcorePreset, activeMqttSettings) ? (
          <MeshcoreMqttIataSelect
            id="mqtt-topic-prefix-iata"
            labelledById="mqtt-topic-prefix-label"
            topicPrefix={activeMqttSettings.topicPrefix}
            onSelectTopicPrefix={(next) => {
              updateMqtt('topicPrefix', next, false);
            }}
            invalid={!parseMeshcoreIataTopicPrefix(activeMqttSettings.topicPrefix).ok}
          />
        ) : (
          <input
            id="mqtt-topic-prefix"
            type="text"
            value={activeMqttSettings.topicPrefix}
            onChange={(e) => {
              updateMqtt('topicPrefix', e.target.value, false);
            }}
            className={INPUT_CLASS}
            placeholder={t('connectionPanel.topicPrefixPlaceholder')}
          />
        )}
        {protocol === 'meshcore' &&
        isIataScopedMeshcoreMqtt(activeMeshcorePreset, activeMqttSettings) &&
        !parseMeshcoreIataTopicPrefix(activeMqttSettings.topicPrefix).ok ? (
          <p id="mqtt-topic-prefix-iata-invalid" className="text-xs text-orange-400" role="alert">
            {t('connectionPanel.topicPrefixInvalidIata')}
          </p>
        ) : null}
        {protocol === 'meshcore' &&
        (activeMeshcorePreset === 'coloradomesh' ||
          activeMqttSettings.server.trim().toLowerCase() === COLORADO_MESH_HOST) ? (
          <ColoradoMeshIataWarning
            topicPrefix={activeMqttSettings.topicPrefix}
            onApplyTopicPrefix={(next) => {
              updateMqtt('topicPrefix', next, false);
            }}
          />
        ) : null}
        {radioMqttRootDiverges ? (
          <p className="text-xs text-orange-400" role="status">
            {t('connectionPanel.radioMqttRootDivergesWarning', {
              radioRoot: radioMqttRoot,
              appPrefix: normalizeMeshtasticMqttTopicPrefix(activeMqttSettings.topicPrefix),
            })}
          </p>
        ) : null}
      </div>
    </>
  );

  /** One set of fields for chat and feeds, shown in whichever editor is open. */
  const meshcoreEditorBody = (feedOptions: ReactNode) => (
    <>
      <div className="flex justify-end">
        <Button size="sm" onClick={closeMeshcoreBrokerEditor}>
          {t('common.close')}
        </Button>
      </div>
      {meshcoreConnectionNameField}
      {meshcorePresetEditor}
      {mqttConnectionFields}
      {feedOptions}
      <div className="flex justify-end">
        <Button size="sm" onClick={closeMeshcoreBrokerEditor}>
          {t('connectionPanel.meshcoreFeeds.done')}
        </Button>
      </div>
    </>
  );

  /** The primary broker, also while the editor is on a MeshCore feed further down. */
  const mqttSummarySettings = editingMeshcoreFeed ? meshcoreMqttSettings : activeMqttSettings;
  const mqttSummaryTopic = `${mqttSummarySettings.topicPrefix.endsWith('/') ? mqttSummarySettings.topicPrefix : `${mqttSummarySettings.topicPrefix}/`}#`;
  const mqttConnected = mqttStatus === 'connected';
  const mqttLive = mqttConnected || mqttStatus === 'connecting';

  const mqttAlerts = (
    <>
      {mqttError && (
        <div role="alert" className={NOTICE_CLASS.error}>
          {mqttError}
          <ConnectionErrorHelpBar helpTopicId={mqttHelpTopicId} protocol={protocol} />
        </div>
      )}
      {mqttWarning && <div className={NOTICE_CLASS.warn}>{mqttWarning}</div>}
    </>
  );

  const mqttBrokerSummary =
    protocol === 'meshcore' && !meshcoreChatConfigured ? null : (
      <div data-testid="mqtt-broker-summary" className="space-y-2">
        <LabelValueGrid>
          <LabelValue label={t('connectionPanel.server')} mono>
            {mqttSummarySettings.server}:{mqttSummarySettings.port}
          </LabelValue>
          {protocol === 'meshcore' &&
            /^v1_[0-9a-f]{64}$/i.test(mqttSummarySettings.username ?? '') && (
              <LabelValue label={t('connectionPanel.from')} mono>
                {mqttSummarySettings.username?.slice(3)}
              </LabelValue>
            )}
          {protocol === 'meshtastic' && state.myNodeNum > 0 && (
            <LabelValue label={t('connectionPanel.from')} mono>
              {formatMeshtasticNodeId(state.myNodeNum)}
            </LabelValue>
          )}
          <LabelValue label={t('connectionPanel.topic')} mono>
            {mqttSummaryTopic}
          </LabelValue>
        </LabelValueGrid>
        {protocol !== 'meshcore' ? (
          <MqttLinkActivity protocol={protocol} active={mqttLive} expectsInbound />
        ) : null}
      </div>
    );

  const meshtasticPresetPicker = (
    <div data-setting-anchor="connection.mqtt.meshtasticPreset" className="space-y-1">
      <p id="conn-meshtastic-network-preset" className="text-muted text-xs">
        {t('connectionPanel.networkPreset')}
      </p>
      <MqttNetworkPresetSelect
        id="conn-meshtastic-network-preset-select"
        labelledById="conn-meshtastic-network-preset"
        disabled={mqttStatus === 'connecting'}
        value={activeMqttProfile ? mqttProfileSelectValue(activeMqttProfile.id) : meshtasticPreset}
        options={[
          {
            value: 'official-plain',
            label: t('connectionPanel.meshtasticPreset.officialPlain'),
          },
          { value: 'liam', label: t('connectionPanel.meshtasticPreset.liam') },
          { value: 'custom', label: t('connectionPanel.meshtasticPreset.custom') },
          ...mqttProfiles.map((p) => ({
            value: mqttProfileSelectValue(p.id),
            label: t('mqttProfiles.optionLabel', { name: p.name }),
          })),
        ]}
        onSelect={(value) => {
          const profileId = mqttProfileIdFromSelectValue(value);
          if (profileId != null) {
            const profile = mqttProfiles.find((p) => p.id === profileId);
            if (profile) applyMeshtasticMqttProfile(profile);
            return;
          }
          const id = value as 'official-plain' | 'liam' | 'custom';
          setMeshtasticPreset(id);
          if (id === 'official-plain') {
            setMqttSettings({
              ...MESHTASTIC_OFFICIAL_1883,
              topicPrefix: mqttSettings.topicPrefix,
              autoLaunch: mqttSettings.autoLaunch,
            });
          } else if (id === 'liam') {
            setMqttSettings({
              ...MESHTASTIC_LIAM_1883,
              topicPrefix: mqttSettings.topicPrefix,
              autoLaunch: mqttSettings.autoLaunch,
            });
          }
        }}
      />
      {meshtasticPreset === 'liam' && !activeMqttProfile && (
        <p className="text-xs text-orange-400">{t('connectionPanel.liamServerNote')}</p>
      )}
      <MqttProfileControls
        activeProfile={activeMqttProfile}
        onSave={(name) => {
          updateMqttProfiles(createMqttProfile(mqttProfiles, name, mqttSettings));
        }}
        onRename={(id, name) => {
          updateMqttProfiles(renameMqttProfile(mqttProfiles, id, name));
        }}
        onDelete={(id) => {
          updateMqttProfiles(deleteMqttProfile(mqttProfiles, id));
        }}
      />
    </div>
  );

  const meshtasticLiveProfileSwitcher =
    mqttProfiles.length > 0 ? (
      <div data-setting-anchor="connection.mqtt.switchProfile" className="space-y-1">
        <p id="conn-meshtastic-live-profile" className="text-muted text-xs">
          {t('mqttProfiles.switchLabel')}
        </p>
        <MqttNetworkPresetSelect
          id="conn-meshtastic-live-profile-select"
          labelledById="conn-meshtastic-live-profile"
          value={activeMqttProfile ? mqttProfileSelectValue(activeMqttProfile.id) : ''}
          options={[
            ...(activeMqttProfile ? [] : [{ value: '', label: t('mqttProfiles.noneSelected') }]),
            ...mqttProfiles.map((p) => ({
              value: mqttProfileSelectValue(p.id),
              label: p.name,
            })),
          ]}
          onSelect={(value) => {
            const profileId = mqttProfileIdFromSelectValue(value);
            const profile = mqttProfiles.find((p) => p.id === profileId);
            if (profile) applyMeshtasticMqttProfile(profile);
          }}
        />
        {pendingMqttProfile ? (
          <p className="text-xs text-orange-400" role="status">
            {t('mqttProfiles.reconnectNeeded')}
          </p>
        ) : null}
      </div>
    ) : null;

  const meshcomProfilePicker = (
    <div data-setting-anchor="connection.mqtt.meshcomProfiles" className="space-y-1">
      <p id="conn-meshcom-saved-profiles" className="text-muted text-xs">
        {t('mqttProfiles.listLabel')}
      </p>
      {meshcomMqttProfiles.length > 0 ? (
        <MqttNetworkPresetSelect
          id="conn-meshcom-saved-profiles-select"
          labelledById="conn-meshcom-saved-profiles"
          disabled={mqttStatus === 'connecting'}
          value={activeMqttProfile ? mqttProfileSelectValue(activeMqttProfile.id) : ''}
          options={[
            ...(activeMqttProfile ? [] : [{ value: '', label: t('mqttProfiles.noneSelected') }]),
            ...meshcomMqttProfiles.map((p) => ({
              value: mqttProfileSelectValue(p.id),
              label: t('mqttProfiles.optionLabel', { name: p.name }),
            })),
          ]}
          onSelect={(value) => {
            const profileId = mqttProfileIdFromSelectValue(value);
            if (profileId == null) return;
            const profile = meshcomMqttProfiles.find((p) => p.id === profileId);
            if (profile) applyMeshcomMqttProfile(profile);
          }}
        />
      ) : null}
      <MqttProfileControls
        activeProfile={activeMqttProfile}
        onSave={(name) => {
          updateMeshcomMqttProfiles(
            createMqttProfile(meshcomMqttProfiles, name, meshcomMqttSettings),
          );
        }}
        onRename={(id, name) => {
          updateMeshcomMqttProfiles(renameMqttProfile(meshcomMqttProfiles, id, name));
        }}
        onDelete={(id) => {
          updateMeshcomMqttProfiles(deleteMqttProfile(meshcomMqttProfiles, id));
        }}
      />
    </div>
  );

  const meshcomLiveProfileSwitcher =
    meshcomMqttProfiles.length > 0 ? (
      <div data-setting-anchor="connection.mqtt.meshcomSwitchProfile" className="space-y-1">
        <p id="conn-meshcom-live-profile" className="text-muted text-xs">
          {t('mqttProfiles.switchLabel')}
        </p>
        <MqttNetworkPresetSelect
          id="conn-meshcom-live-profile-select"
          labelledById="conn-meshcom-live-profile"
          value={activeMqttProfile ? mqttProfileSelectValue(activeMqttProfile.id) : ''}
          options={[
            ...(activeMqttProfile ? [] : [{ value: '', label: t('mqttProfiles.noneSelected') }]),
            ...meshcomMqttProfiles.map((p) => ({
              value: mqttProfileSelectValue(p.id),
              label: p.name,
            })),
          ]}
          onSelect={(value) => {
            const profileId = mqttProfileIdFromSelectValue(value);
            const profile = meshcomMqttProfiles.find((p) => p.id === profileId);
            if (profile) applyMeshcomMqttProfile(profile);
          }}
        />
        {pendingMqttProfile ? (
          <p className="text-xs text-orange-400" role="status">
            {t('mqttProfiles.reconnectNeeded')}
          </p>
        ) : null}
      </div>
    ) : null;

  const mqttBrokersBlock = (
    <>
      {meshcoreBrokersPanel}
      {protocol === 'meshtastic' && !mqttConnected ? meshtasticPresetPicker : null}
      {protocol === 'meshtastic' && mqttConnected ? meshtasticLiveProfileSwitcher : null}
      {protocol === 'meshcom' && !mqttConnected ? meshcomProfilePicker : null}
      {protocol === 'meshcom' && mqttConnected ? meshcomLiveProfileSwitcher : null}
      {meshtasticFeedsSection}
    </>
  );

  const mqttBrokerDetails =
    protocol === 'meshcore' ? (
      meshcoreChatConfigured || meshcoreEditorTarget === MESHCORE_MQTT_CHAT_CONNECTION_ID ? (
        <MqttBrokerEditor
          key={`meshcore-chat-editor-${meshcoreEditorNonce}`}
          title={t('connectionPanel.meshcoreFeeds.editSettingsFor', { name: meshcoreChatLabel })}
          defaultOpen={meshcoreEditorTarget === MESHCORE_MQTT_CHAT_CONNECTION_ID}
          onToggle={(open) => {
            // Opened by its own bar while a feed is being edited: the fields move here.
            if (open && editingMeshcoreFeed) {
              setMeshcoreEditorTarget(MESHCORE_MQTT_CHAT_CONNECTION_ID);
            } else if (
              !open &&
              !meshcoreChatConfigured &&
              meshcoreEditorTarget === MESHCORE_MQTT_CHAT_CONNECTION_ID
            ) {
              setMeshcoreEditorTarget(null);
            }
          }}
        >
          {editingMeshcoreFeed ? null : meshcoreEditorBody(null)}
        </MqttBrokerEditor>
      ) : null
    ) : !mqttConnected ? (
      <MqttBrokerEditor title={t('connectionPanel.mqttBrokerSettings')}>
        {mqttConnectionFields}
      </MqttBrokerEditor>
    ) : null;

  const mqttRetriesHint = mqttConnected
    ? protocol === 'meshcore'
      ? t('connectionPanel.maxRetriesHelpConnected.meshcore', {
          max: MQTT_MAX_RECONNECT_ATTEMPTS,
        })
      : protocol === 'meshcom'
        ? t('connectionPanel.maxRetriesHelpConnected.meshcom', {
            max: MQTT_MAX_RECONNECT_ATTEMPTS,
          })
        : t('connectionPanel.maxRetriesHelpConnected.meshtastic', {
            max: MQTT_MAX_RECONNECT_ATTEMPTS,
          })
    : protocol === 'meshcore'
      ? t('connectionPanel.maxRetriesHelp.meshcore')
      : protocol === 'meshcom'
        ? t('connectionPanel.maxRetriesHelp.meshcom', {
            max: MQTT_MAX_RECONNECT_ATTEMPTS,
          })
        : t('connectionPanel.maxRetriesHelp.meshtastic', {
            max: MQTT_MAX_RECONNECT_ATTEMPTS,
          });

  const maxRetriesStepper = (
    id: string,
    settings: MQTTSettings,
    onChange: (maxRetries: number) => void,
  ) => (
    <Stepper
      id={id}
      label={
        mqttConnected ? t('connectionPanel.maxReconnectAttempts') : t('connectionPanel.maxRetries')
      }
      min={1}
      max={MQTT_MAX_RECONNECT_ATTEMPTS}
      value={settings.maxRetries ?? MQTT_DEFAULT_RECONNECT_ATTEMPTS}
      onChange={(value) => {
        onChange(clampMqttMaxRetries(value));
      }}
      hint={mqttRetriesHint}
    />
  );

  const mqttSharedOptions =
    protocol === 'meshcore' && !meshcoreChatConfigured ? null : (
      <>
        <div data-setting-anchor="connection.mqtt.maxRetries">
          {maxRetriesStepper(
            mqttConnected ? 'mqtt-max-retries-when-connected' : 'mqtt-max-retries',
            mqttSummarySettings,
            (maxRetries) => {
              if (editingMeshcoreFeed) {
                setMeshcoreConnectionSettings(null, (prev) => ({ ...prev, maxRetries }));
              } else {
                updateMqtt('maxRetries', maxRetries, false);
              }
            },
          )}
        </div>
        {!mqttConnected && protocol === 'meshtastic' && (
          <div data-setting-anchor="connection.mqtt.channelPsks" className="space-y-1">
            <div className="flex items-center gap-1.5">
              <label htmlFor="mqtt-channel-psks" className="text-muted text-xs">
                {t('connectionPanel.channelPsks')}
              </label>
              <HelpTooltip text={t('connectionPanel.channelPsksHelp')} />
            </div>
            <textarea
              id="mqtt-channel-psks"
              rows={5}
              value={channelPskDraft}
              onChange={(e) => {
                setChannelPskDraft(e.target.value);
                setChannelPskWarn(null);
              }}
              onBlur={() => {
                commitChannelPskDraft();
              }}
              className={`${TEXTAREA_CLASS} resize-none font-mono`}
              placeholder={t('connectionPanel.channelPsksPlaceholder')}
              spellCheck={false}
            />
            {channelPskWarn && (
              <p className="text-xs text-orange-300/90" role="status">
                {channelPskWarn}
              </p>
            )}
            {showMqttOnlyChannelPskIndexHint && (
              <p className="text-xs text-orange-300/90" role="status">
                {t('connectionPanel.channelPsksMqttOnlyIndexHint')}
              </p>
            )}
            <p className="text-muted text-xs">
              {t('connectionPanel.channelPsksPrivateUplinkNote')}
            </p>
          </div>
        )}
        {!mqttConnected && protocol !== 'meshcore' && (
          <div
            data-setting-anchor="connection.mqtt.autoConnect"
            className="flex items-center gap-2"
          >
            <input
              type="checkbox"
              id="mqttAutoLaunch"
              checked={activeMqttSettings.autoLaunch}
              onChange={(e) => {
                updateMqtt('autoLaunch', e.target.checked, false);
              }}
              className={CHECKBOX_CLASS}
            />
            <label htmlFor="mqttAutoLaunch" className="text-body text-ink-200 cursor-pointer">
              {t('connectionPanel.autoConnect')}
            </label>
          </div>
        )}
      </>
    );

  const mqttConnectActions =
    !mqttConnected && protocol !== 'meshcore' ? (
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button
          data-setting-anchor="connection.mqtt.connect"
          variant="primary"
          onClick={connectMqttPrimary}
          disabled={mqttStatus === 'connecting'}
        >
          {t('connectionPanel.connectMqtt')}
        </Button>
        {mqttStatus === 'connecting' && (
          <Button
            aria-label={t('connectionPanel.cancelMqttConnect')}
            onClick={() => {
              disconnectMqtt('cancel');
            }}
          >
            {t('connectionPanel.cancelMqttConnect')}
          </Button>
        )}
      </div>
    ) : null;

  const meshcoreFeedEditor = editingMeshcoreFeed ? (
    <MqttBrokerEditor
      key={`meshcore-feed-editor-${meshcoreEditorNonce}`}
      title={t('connectionPanel.meshcoreFeeds.editSettingsFor', {
        name: meshcoreFeedLabel(editingMeshcoreFeed),
      })}
    >
      {meshcoreEditorBody(
        maxRetriesStepper('mqtt-feed-max-retries', editingMeshcoreFeed.settings, (maxRetries) => {
          updateMqtt('maxRetries', maxRetries, false);
        }),
      )}
    </MqttBrokerEditor>
  ) : null;

  /** Publish-only feeds, for brokers the observer does not cover. */
  const meshcoreFeedsSection =
    protocol === 'meshcore' ? (
      <SettingsCollapsible
        ref={meshcoreFeedsSectionRef}
        title={t('connectionPanel.meshcoreFeeds.advancedTitle')}
        description={t('connectionPanel.meshcoreFeeds.advancedHelp', {
          maxSaved: MAX_MESHCORE_MQTT_PUBLISH_FEEDS,
          maxEnabled: MAX_MESHCORE_MQTT_ENABLED_PUBLISH_FEEDS,
        })}
        defaultOpen={meshcoreFeeds.length > 0}
        anchorId="connection.mqtt.meshcoreFeeds"
      >
        {meshcoreFeedError && (
          <p role="status" className="text-xs text-orange-400">
            {meshcoreFeedError}
          </p>
        )}
        {meshcoreFeeds.length > 0 ? (
          <ul className="space-y-1.5" aria-label={t('connectionPanel.meshcoreFeeds.advancedTitle')}>
            {meshcoreFeeds.map((feed) =>
              meshcoreBrokerRow({
                id: feed.id,
                name: meshcoreFeedLabel(feed),
                isChat: false,
                status: meshcoreConnectionStatus(feed.id),
                settings: feed.settings,
                feed,
                editor: feed.id === editingMeshcoreFeedId ? meshcoreFeedEditor : null,
              }),
            )}
          </ul>
        ) : null}
        <Button size="sm" onClick={addMeshcoreBroker}>
          {t('connectionPanel.meshcoreFeeds.addFeed')}
        </Button>
      </SettingsCollapsible>
    ) : null;

  const mqttSectionBody = (
    <div className="max-w-3xl space-y-4">
      {mqttAlerts}
      <MqttProtocolRateSection protocol={protocol} active={mqttRateActive} />
      {mqttBrokersBlock}
      {mqttBrokerSummary}
      {mqttBrokerDetails}
      {mqttSharedOptions}
      {mqttConnectActions}
      {capabilities.hasMqttObserver ? (
        <MeshcoreObserverSection
          active={!hidden}
          chatTopicPrefix={meshcoreMqttSettings.topicPrefix}
        />
      ) : null}
      {meshcoreFeedsSection}
    </div>
  );

  const mqttSection = mqttConnected ? (
    <Panel
      title={t('connectionPanel.mqttConnection')}
      actions={
        <>
          {mqttAuthDocsLink}
          <Button
            data-setting-anchor="connection.mqtt.disconnect"
            variant="danger"
            size="sm"
            icon={<Unplug aria-hidden className={ICON_MD} size={16} />}
            onClick={() => {
              disconnectMqtt('panel');
              // Left on, the observer would reconnect at once.
              if (capabilities.hasMqttObserver) turnOffMeshcoreObserver();
            }}
          >
            {protocol === 'meshcore'
              ? t('connectionPanel.meshcoreFeeds.disconnectAll')
              : t('connectionPanel.disconnectMqtt')}
          </Button>
        </>
      }
    >
      {mqttSectionBody}
    </Panel>
  ) : (
    <Panel title={t('connectionPanel.mqttConnection')} actions={mqttAuthDocsLink}>
      {mqttSectionBody}
    </Panel>
  );

  // MeshCom national brokers are typically node-gateway only — collapse the MQTT panel
  // unless the user already has broker data or an active MQTT session.
  const hasMeshcomMqttData = shouldOpenMeshcomMqttPanel({
    server: meshcomMqttSettings.server,
    profileCount: meshcomMqttProfiles.length,
    mqttStatus,
  });
  const mqttSectionWrapped =
    protocol === 'meshcom' ? (
      <SettingsCollapsible
        title={t('connectionPanel.mqttConnection')}
        description={t('connectionPanel.meshcomMqttGatewayHint')}
        defaultOpen={hasMeshcomMqttData}
        anchorId="connection.mqtt.meshcom"
      >
        {mqttSection}
      </SettingsCollapsible>
    ) : (
      mqttSection
    );

  // Portal to body: MeshCore ConnectionPanel stays mounted under a `hidden` ancestor when
  // another protocol tab is active — without a portal the gate would never paint.
  const rePairConfirmModal =
    rePairConfirmMac && !hidden
      ? createPortal(
          <ConfirmModal
            title={t('connectionPanel.rePairDevice')}
            message={t('connectionPanel.rePairConfirmMessage')}
            confirmLabel={t('connectionPanel.rePairDevice')}
            danger
            onConfirm={() => {
              setRePairConfirmMac(null);
              setRePairDeviceId(null);
              startLinuxPairingRef.current(rePairConfirmMac, true);
            }}
            onCancel={() => {
              setRePairConfirmMac(null);
            }}
          />,
          document.body,
        )
      : null;

  const coloradoRegionGateModal =
    coloradoRegionGateOpen && protocol === 'meshcore'
      ? createPortal(
          <ConfirmModal
            title={t('connectionPanel.coloradoRegionGateTitle')}
            message={t('connectionPanel.coloradoRegionGateMessage')}
            confirmLabel={t('connectionPanel.coloradoRegionGateStay')}
            cancelLabel={t('connectionPanel.coloradoRegionGateSwitch')}
            onConfirm={() => {
              setRendererStorageItem(COLORADO_MQTT_REGION_ACK_KEY, '1');
              setColoradoRegionGateOpen(false);
              if (meshcoreMqttSettingsRef.current.autoLaunch) {
                void tryAutoLaunchMqtt('meshcore').catch((err: unknown) => {
                  console.warn(
                    'mcL0412 [ConnectionPanel] MQTT auto-launch after Colorado stay failed: ' +
                      errLikeToLogString(err),
                  );
                });
              }
            }}
            onCancel={() => {
              void (async () => {
                const fromIdentity = letsMeshMqttUsernameFromIdentity(readMeshcoreIdentity());
                const next = {
                  ...applyMeshcoreMqttPreset('letsmesh', meshcoreMqttSettingsRef.current),
                  username: fromIdentity || meshcoreMqttSettingsRef.current.username,
                };
                setMeshcorePreset('letsmesh');
                setMeshcoreMqttSettings(next);
                setRendererStorageItem('mesh-client:mqttPreset:meshcore', 'letsmesh');
                persistMqttSettingsIfChanged(getMqttSettingsStorageKey('meshcore'), next);
                setRendererStorageItem(COLORADO_MQTT_REGION_ACK_KEY, '1');
                setColoradoRegionGateOpen(false);
                if (mqttStatus === 'connected' || mqttStatus === 'connecting') {
                  markMqttUserDisconnect();
                  try {
                    await window.electronAPI.mqtt.disconnect('meshcore');
                  } catch (err: unknown) {
                    console.warn(
                      'mcL0413 [ConnectionPanel] mqtt.disconnect after Colorado switch failed: ' +
                        errLikeToLogString(err),
                    );
                  }
                }
                if (next.autoLaunch) {
                  try {
                    await tryAutoLaunchMqtt('meshcore');
                  } catch (err: unknown) {
                    console.warn(
                      'mcL0414 [ConnectionPanel] MQTT auto-launch after Colorado switch failed: ' +
                        errLikeToLogString(err),
                    );
                  }
                }
              })();
            }}
          />,
          document.body,
        )
      : null;

  const connectingRadio = connecting && !isConnected;
  const meshcomNetworkTime = useSyncExternalStore(
    subscribeMeshcomNetworkTime,
    getMeshcomNetworkTime,
    getMeshcomNetworkTime,
  );
  const meshcomNetworkNowMs = useNowMs(
    capabilities.hasMeshcomNetworkTime && meshcomNetworkTime != null,
  );
  const meshcomNetworkTimeDetail =
    capabilities.hasMeshcomNetworkTime && meshcomNetworkTime && meshcomNetworkNowMs > 0
      ? (() => {
          const ageMs = Math.max(0, meshcomNetworkNowMs - meshcomNetworkTime.heardAtMs);
          const age =
            ageMs < 60_000
              ? t('connectionPanel.tiles.meshcomNetworkTimeJustNow')
              : t('connectionPanel.tiles.meshcomNetworkTimeAgeMinutes', {
                  count: Math.max(1, Math.round(ageMs / 60_000)),
                });
          return t('connectionPanel.tiles.meshcomNetworkTime', {
            time: meshcomNetworkTime.text,
            age,
          });
        })()
      : null;
  // Shared LoRa reconnect runner publishes `reconnectAttempt`; show "attempt X of N" while it retries.
  const reconnectProgress = reconnectProgressForTile({
    connected: isConnected,
    status: state.status,
    reconnectAttempt: state.reconnectAttempt,
    transport: state.connectionType ?? connectionType,
  });
  const reconnectTileDetail = reconnectProgress
    ? t('connectionPanel.tiles.reconnectAttempt', {
        attempt: reconnectProgress.attempt,
        max: reconnectProgress.max,
      })
    : null;
  const radioTileDetail = isConnected
    ? [
        state.connectionType
          ? connectionPanelConnectionTypeLabel(t, state.connectionType, protocol)
          : null,
        state.myNodeNum > 0
          ? (myNodeLabel ??
            (protocol === 'meshtastic'
              ? formatMeshtasticNodeId(state.myNodeNum)
              : String(state.myNodeNum)))
          : null,
        meshcomNetworkTimeDetail,
      ]
        .filter((part): part is string => !!part)
        .join(' · ')
    : [reconnectTileDetail, meshcomNetworkTimeDetail]
        .filter((part): part is string => !!part)
        .join(' · ');
  /** The broker whose address the MQTT tile shows; with only analyzers up there is none. */
  const tileBrokerStatus =
    protocol === 'meshcore'
      ? meshcoreConnectionStatus(MESHCORE_MQTT_CHAT_CONNECTION_ID)
      : mqttStatus;
  const statusTiles = (
    <ConnectionStatusTiles
      link={{
        label: t('connectionPanel.tiles.radioLink'),
        icon: <ConnectionIcon type={state.connectionType ?? connectionType} />,
        status: connectingRadio
          ? connectionPanelRadioStatusLabel(t, 'connecting')
          : connectionPanelRadioStatusLabel(t, state.status),
        variant: connectingRadio
          ? 'warn'
          : deviceHeaderVariant(state.status, state.connectionLoss ?? false),
        detail: radioTileDetail || undefined,
      }}
      mqtt={
        capabilities.hasMqttConnectionPanel
          ? {
              status: mqttStatus,
              connectionLoss: mqttConnectionLoss,
              server:
                tileBrokerStatus === 'connected' || tileBrokerStatus === 'connecting'
                  ? `${mqttSummarySettings.server}:${mqttSummarySettings.port}`
                  : undefined,
            }
          : undefined
      }
      tak={tak}
    />
  );

  const docsLinkClass = 'hover:text-bright-green text-muted text-xs transition-colors';
  const protocolGuideUrl = protocolGuideDocsUrl(protocol);
  const docsLink = (
    <>
      <DocsSiteLink
        href={troubleshootingDocsUrl(protocol)}
        labelKey="diagnosticsPanel.docsLink"
        className={docsLinkClass}
      />
      <DocsSiteLink
        href={protocolGuideUrl}
        labelKey="connectionPanel.protocolGuideLink"
        className={docsLinkClass}
      />
    </>
  );

  if (connectingProgressView) {
    return (
      <div data-panel-anchor={hidden ? undefined : 'Connection'} className="w-full space-y-4">
        {statusTiles}
        {protocol === 'meshcom' ? <MeshComConnectionHints /> : null}
        {connectingProgressView}
        {mqttSectionWrapped}
        {coloradoRegionGateModal}
        {rePairConfirmModal}
      </div>
    );
  }

  // Saved devices: show whenever we have history, including while connected (manage /
  // switch endpoints). Hide only during an in-progress local connect on the
  // disconnected view so Reconnect is not duplicated under the spinner.
  const showSavedDevices =
    connectionHistory.length > 0 && (isConnected || (!connecting && !isAutoConnecting));
  const mostRecentSavedId = connectionHistory.reduce<SavedConnection | null>(
    (best, entry) => (best === null || entry.lastUsedAt > best.lastUsedAt ? entry : best),
    null,
  )?.id;
  const savedDevicesSection = showSavedDevices ? (
    <div
      data-setting-anchor="connection.savedDevices"
      className="bg-deep-black border-ink-800 space-y-3 rounded-xl border px-4.5 py-4"
    >
      <p className="text-muted text-xs">{t('connectionPanel.savedDevicesLabel')}</p>
      <ul className="space-y-2">
        {connectionHistory.map((entry) => {
          const endpointLabel = savedConnectionPrimaryLabel(entry);
          // Serial / WiFi rows show the radio's own name when known; BLE keeps its BLE name.
          // Whitespace-only names must fall through to endpointLabel (?? does not treat '').
          const savedName =
            entry.type !== 'ble' ? entry.deviceName?.trim() || undefined : undefined;
          const primary =
            savedName ??
            endpointLabel ??
            (entry.type === 'ble'
              ? t('connectionPanel.bluetoothDevice')
              : entry.type === 'serial'
                ? t('connectionPanel.serialDevice')
                : t('connectionPanel.wifiDevice'));
          const bleIdentity = entry.type === 'ble' ? resolveLastBleIdentity(entry, protocol) : null;
          const detailIdentity = savedName ? endpointLabel : (bleIdentity?.display ?? null);
          const actionName = savedDeviceActionName(primary, detailIdentity);
          const canReconnectBle = entry.type !== 'ble' || resolveSavedBleConnectId(entry) != null;
          const savedRowShowsConnected =
            (state.status === 'connected' || state.status === 'configured') &&
            isActiveSavedConnection(entry, liveSessionEndpoint, protocol);
          // Live badge: the active endpoint is mid-reconnect (shared runner "attempt X of N").
          const savedRowReconnecting =
            reconnectProgress != null &&
            isActiveSavedConnection(entry, liveSessionEndpoint, protocol);
          const metaParts = savedConnectionMetaParts(entry, t);
          return (
            <li
              key={entry.id}
              className="border-ink-800 bg-ink-900 rounded-control flex flex-wrap items-center gap-3 border px-3 py-2.5"
            >
              <span className="bg-sidebar-active-bg text-ink-300 flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]">
                <ConnectionIcon type={entry.type} />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-ink-200 truncate text-sm font-semibold">{primary}</p>
                {detailIdentity ? (
                  <p className="text-muted font-mono text-xs">{detailIdentity}</p>
                ) : (
                  <p className="text-muted text-xs">
                    {connectionPanelConnectionTypeLabel(t, entry.type, protocol)}
                  </p>
                )}
                {metaParts.length > 0 ? (
                  <p className="text-ink-300 text-xs">{metaParts.join(' · ')}</p>
                ) : null}
                <SavedDeviceLiveBadge
                  protocol={protocol}
                  entryType={entry.type}
                  bleConnectId={entry.type === 'ble' ? resolveSavedBleConnectId(entry) : null}
                  isActive={isActiveSavedConnection(entry, liveSessionEndpoint, protocol)}
                  entryKey={connectionHistoryIdentityKey(entry, protocol)}
                  isMostRecent={entry.id === mostRecentSavedId}
                  connected={state.status === 'connected' || state.status === 'configured'}
                  fallbackReconnectDetail={savedRowReconnecting ? reconnectTileDetail : null}
                />
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {savedRowShowsConnected ? (
                  <span
                    className="text-muted text-label px-2 font-medium"
                    aria-label={t('connectionPanel.savedDevicesConnectedAria', {
                      name: actionName,
                    })}
                  >
                    {t('connectionPanel.savedDevicesConnected')}
                  </span>
                ) : canReconnectBle ? (
                  <Button
                    data-setting-anchor="connection.savedDevices.connect"
                    variant="primary"
                    size="sm"
                    aria-label={t('connectionPanel.savedDevicesConnectAria', {
                      name: actionName,
                    })}
                    onClick={() => {
                      reconnectFromSaved(entry);
                    }}
                  >
                    {t('connectionPanel.reconnect')}
                  </Button>
                ) : null}
                <Button
                  data-setting-anchor="connection.savedDevices.delete"
                  variant="ghost"
                  size="sm"
                  aria-label={t('connectionPanel.savedDevicesDeleteAria', { name: actionName })}
                  onClick={() => {
                    handleDeleteSavedConnection(entry.id);
                  }}
                >
                  {t('common.delete')}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  ) : null;

  // A saved radio can also be picked while another one is connected.
  const errorNotice = error ? (
    <div role="alert" className={NOTICE_CLASS.error}>
      {error}
      <ConnectionErrorHelpBar helpTopicId={errorHelpTopicId} protocol={protocol} />
    </div>
  ) : null;
  const rePairButton =
    rePairDeviceId && (isLinux || isWindows) && connectionType === 'ble' ? (
      <Button variant="primary" onClick={handleRePair}>
        {t('connectionPanel.rePairDevice')}
      </Button>
    ) : null;
  const pinPrompt = showPinPrompt ? (
    <div className={NOTICE_CLASS.info}>
      {renderPinForm(() => {
        void handlePinSubmit();
      })}
    </div>
  ) : null;

  // ─── Connected View ────────────────────────────────────────────
  if (isConnected) {
    const mqttActive = mqttStatus === 'connected' || mqttStatus === 'connecting';
    const radioDisconnectEntries: MenuEntry[] = [
      {
        id: 'disconnect-all',
        label: t('connectionPanel.disconnectAll'),
        onSelect: () => {
          disconnectMqtt('disconnect all');
          disconnectRadio();
        },
      },
    ];
    const unplugIcon = <Unplug aria-hidden className={ICON_MD} size={16} />;
    return (
      <div data-panel-anchor={hidden ? undefined : 'Connection'} className="w-full space-y-4">
        {statusTiles}
        {renderAutoReconnectBanner()}
        {renderSerialHeldByOtherBanner()}
        {protocol === 'meshcom' ? <MeshComConnectionHints /> : null}
        {savedDevicesSection}

        {/* Radio and MQTT side by side on wide windows (Option B), stacked below xl. */}
        <div className="grid items-start gap-4 xl:grid-cols-2">
          <div className="min-w-0 space-y-4">
            <Panel
              title={t('connectionPanel.radioConnection')}
              actions={
                <>
                  {docsLink}
                  {mqttActive ? (
                    <SplitButton
                      variant="danger"
                      label={t('connectionPanel.disconnectRadio')}
                      icon={unplugIcon}
                      onClick={disconnectRadio}
                      groupLabel={t('connectionPanel.disconnectRadioGroup')}
                      menuTriggerLabel={t('connectionPanel.moreDisconnectOptions')}
                      menuLabel={t('connectionPanel.disconnectOptions')}
                      entries={radioDisconnectEntries}
                    />
                  ) : (
                    <Button variant="danger" size="sm" icon={unplugIcon} onClick={disconnectRadio}>
                      {t('connectionPanel.disconnectRadio')}
                    </Button>
                  )}
                </>
              }
            >
              <div className="space-y-5">
                {errorNotice}
                {error ? rePairButton : null}
                {pinPrompt}
                <LabelValueGrid>
                  <LabelValue
                    label={t('connectionPanel.connectionType')}
                    span={protocol === 'meshcom' && state.connectionType === 'http'}
                  >
                    {state.connectionType
                      ? connectionPanelConnectionTypeLabel(t, state.connectionType, protocol)
                      : null}
                    {protocol === 'meshcom' && state.connectionType === 'http' ? (
                      <p className="text-muted mt-1.5 text-xs">
                        {t('meshcom.kissTcpConnectedHint')}
                      </p>
                    ) : null}
                  </LabelValue>
                  {state.connectionType === 'ble' && lastBleIdentity ? (
                    <LabelValue
                      label={t(
                        lastBleIdentity.isMac
                          ? 'connectionPanel.bluetoothMac'
                          : 'connectionPanel.bluetoothId',
                      )}
                      mono
                    >
                      {lastBleIdentity.display}
                    </LabelValue>
                  ) : null}
                  {state.myNodeNum > 0 && (
                    <LabelValue label={t('connectionPanel.myNode')} mono>
                      {myNodeLabel ??
                        (protocol === 'meshtastic'
                          ? formatMeshtasticNodeId(state.myNodeNum)
                          : String(state.myNodeNum))}
                    </LabelValue>
                  )}
                  {state.myNodeNum > 0 && state.batteryPercent !== undefined && (
                    <LabelValue label={t('connectionPanel.battery')}>
                      <ConnectionBatteryGauge
                        percent={state.batteryPercent}
                        charging={state.batteryCharging === true}
                      />
                    </LabelValue>
                  )}
                  {state.manufacturerModel && (
                    <LabelValue label={t('connectionPanel.model')}>
                      <span className="text-body-lg">{state.manufacturerModel}</span>
                    </LabelValue>
                  )}
                  {state.queueMax !== undefined && state.queueMax > 0 && (
                    <LabelValue label={t('connectionPanel.txQueue')}>
                      <span className="text-body-lg font-mono">
                        {`${state.queueFree ?? 0} / ${state.queueMax}`}
                      </span>
                    </LabelValue>
                  )}
                  {state.firmwareVersion && (
                    <LabelValue label={t('connectionPanel.firmware')}>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="text-body-lg font-mono">{state.firmwareVersion}</span>
                        {firmwareCheckState && onOpenFirmwareReleases && (
                          <FirmwareStatusIndicator
                            phase={firmwareCheckState.phase}
                            latestVersion={firmwareCheckState.latestVersion}
                            onOpenReleases={onOpenFirmwareReleases}
                          />
                        )}
                      </span>
                    </LabelValue>
                  )}
                  {state.lastDataReceived && (
                    <LabelValue label={t('connectionPanel.lastData')}>
                      {formatDisplayTime(state.lastDataReceived, { use24Hour: use24HourTime })}
                    </LabelValue>
                  )}
                </LabelValueGrid>
                {hostLinkMeter.kind != null && (
                  <>
                    <ConnectionLinkMeter
                      kind={hostLinkMeter.kind}
                      rssi={hostLinkMeter.rssi}
                      rttMs={hostLinkMeter.rttMs}
                      level={hostLinkMeter.level}
                    />
                    <HostLinkChart samples={hostLinkMeter.samples} />
                  </>
                )}
                {onToggleManualContacts !== undefined && (
                  <div className="border-ink-800 border-t pt-4">
                    <Switch
                      checked={manualAddContacts ?? false}
                      onChange={(next) => {
                        onToggleManualContacts(next).catch((err: unknown) => {
                          console.warn(
                            'mcL0416 [ConnectionPanel] manual contact approval toggle failed: ' +
                              errLikeToLogString(err),
                          );
                        });
                      }}
                      label={t('connectionPanel.manualContactApproval')}
                      description={t('connectionPanel.manualContactApprovalDesc')}
                    />
                  </div>
                )}
              </div>
            </Panel>
            <WadameshDeviceCard
              protocol={protocol}
              connectionType={state.connectionType ?? connectionType}
              address={
                protocol === 'meshcore' && (state.connectionType ?? connectionType) === 'http'
                  ? activeHostAddress
                  : undefined
              }
              radioKey={radioKey}
              isConnected={isConnected}
              connecting={connecting || state.status === 'connecting'}
              onConnectCompanion={handleConnectWadameshCompanion}
            />
          </div>

          {mqttSectionWrapped}
        </div>
        {coloradoRegionGateModal}
        {rePairConfirmModal}
      </div>
    );
  }

  // ─── Disconnected View ─────────────────────────────────────────
  const connectionTypeOptions: SegmentedOption<ConnectionType>[] = (
    protocol === 'meshtastic'
      ? (['ble', 'serial', 'http', 'tcp'] as const)
      : protocol === 'meshcom'
        ? (['udp', 'http', 'netconsole', 'ble', 'serial'] as const) // http = KISS :8001
        : (['ble', 'serial', 'http'] as const)
  ).map((type) => ({
    value: type,
    label: connectionPanelConnectionTypeLabel(t, type, protocol),
    icon: <ConnectionIcon type={type} />,
  }));
  return (
    <div data-panel-anchor={hidden ? undefined : 'Connection'} className="w-full space-y-4">
      {statusTiles}
      {renderAutoReconnectBanner()}
      {renderSerialHeldByOtherBanner()}
      {protocol === 'meshcom' ? <MeshComConnectionHints /> : null}
      {savedDevicesSection}

      {/* Radio and MQTT side by side on wide windows (Option B), stacked below xl. */}
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <div className="min-w-0 space-y-4">
          <Panel title={t('connectionPanel.radioConnection')} actions={docsLink}>
            <div className="max-w-3xl space-y-4">
              {errorNotice}
              {rePairButton}
              {pinPrompt}

              <fieldset
                data-setting-anchor="connection.radio.connectionType"
                className="min-w-0 space-y-2 border-0 p-0"
              >
                <legend className={`${FIELD_LABEL_CLASS} mb-2`}>
                  {t('connectionPanel.connectionType')}
                </legend>
                <SegmentedControl
                  size="md"
                  aria-label={t('connectionPanel.connectionType')}
                  value={connectionType}
                  onChange={setConnectionType}
                  options={connectionTypeOptions}
                />
              </fieldset>

              {/* HTTP / TCP address input */}
              {connectionType === 'http' && protocol === 'meshtastic' && (
                <div
                  data-setting-anchor="connection.radio.httpAddress"
                  className="max-w-md space-y-1"
                >
                  <label htmlFor="connection-meshtastic-host" className="text-muted text-xs">
                    {t('connectionPanel.deviceAddress')}
                  </label>
                  <input
                    id="connection-meshtastic-host"
                    type="text"
                    value={httpAddress}
                    onChange={(e) => {
                      setHttpAddress(e.target.value);
                    }}
                    placeholder={t('connectionPanel.deviceAddressPlaceholder')}
                    className={INPUT_CLASS}
                    autoComplete="off"
                  />
                  <p className="text-muted text-xs">{t('connectionPanel.deviceAddressHint')}</p>
                  {navigator.userAgent.toLowerCase().includes('windows') && (
                    <p className="text-xs text-orange-400">
                      {t('connectionPanel.windowsMdnsNote')}
                    </p>
                  )}
                </div>
              )}
              {connectionType === 'tcp' && protocol === 'meshtastic' && (
                <div
                  data-setting-anchor="connection.radio.tcpAddress"
                  className="max-w-md space-y-1"
                >
                  <label htmlFor="connection-meshtastic-tcp-host" className="text-muted text-xs">
                    {t('connectionPanel.deviceAddress')}
                  </label>
                  <input
                    id="connection-meshtastic-tcp-host"
                    type="text"
                    value={tcpAddress}
                    onChange={(e) => {
                      setTcpAddress(e.target.value);
                    }}
                    placeholder={t('connectionPanel.tcpAddressPlaceholder')}
                    className={INPUT_CLASS}
                    autoComplete="off"
                  />
                  <p className="text-muted text-xs">{t('connectionPanel.tcpAddressHint')}</p>
                </div>
              )}
              {connectionType === 'http' && protocol === 'meshcore' && (
                <div className="max-w-md space-y-1">
                  <div className="flex gap-2">
                    <div
                      data-setting-anchor="connection.radio.meshcoreHost"
                      className="min-w-0 flex-1 space-y-1"
                    >
                      <label htmlFor="connection-meshcore-tcp-host" className="text-muted text-xs">
                        {t('connectionPanel.meshcoreHost')}
                      </label>
                      <input
                        id="connection-meshcore-tcp-host"
                        type="text"
                        value={tcpHost}
                        onChange={(e) => {
                          setTcpHost(e.target.value);
                        }}
                        placeholder={t('connectionPanel.meshcoreHostPlaceholder')}
                        className={INPUT_CLASS}
                        autoComplete="off"
                        aria-label={t('connectionPanel.meshcoreHost')}
                      />
                    </div>
                    <div
                      data-setting-anchor="connection.radio.meshcorePort"
                      className="w-24 space-y-1"
                    >
                      <label htmlFor="connection-meshcore-tcp-port" className="text-muted text-xs">
                        {t('connectionPanel.meshcorePort')}
                      </label>
                      <input
                        id="connection-meshcore-tcp-port"
                        type="number"
                        min={1}
                        max={65535}
                        value={tcpPortStr}
                        onChange={(e) => {
                          setTcpPortStr(e.target.value);
                          setTcpPortTouched(true);
                        }}
                        className={INPUT_CLASS}
                        aria-label={t('connectionPanel.meshcorePort')}
                      />
                    </div>
                  </div>
                  <p className="text-muted text-xs">{t('connectionPanel.meshcoreHostHint')}</p>
                </div>
              )}
              {(connectionType === 'udp' ||
                (connectionType === 'http' && protocol === 'meshcom') ||
                (connectionType === 'netconsole' && protocol === 'meshcom')) && (
                <div
                  data-setting-anchor="connection.radio.meshcomHost"
                  className="max-w-md space-y-1"
                >
                  <label htmlFor="connection-meshcom-host" className="text-muted text-xs">
                    {t('connectionPanel.deviceAddress')}
                  </label>
                  <input
                    id="connection-meshcom-host"
                    type="text"
                    value={httpAddress}
                    onChange={(e) => {
                      setHttpAddress(e.target.value);
                    }}
                    placeholder={
                      connectionType === 'udp'
                        ? '192.168.1.x'
                        : connectionType === 'netconsole'
                          ? '192.168.1.x:2323'
                          : '192.168.1.x:8001'
                    }
                    className={INPUT_CLASS}
                    autoComplete="off"
                    aria-label={t('connectionPanel.deviceAddress')}
                  />
                  <p className="text-muted text-xs">
                    {connectionType === 'udp'
                      ? t('meshcom.extUdpHint')
                      : connectionType === 'netconsole'
                        ? t('meshcom.netConsoleHint')
                        : t('meshcom.kissTcpHint')}
                  </p>
                  {(connectionType === 'http' || connectionType === 'netconsole') && (
                    <div
                      data-setting-anchor="connection.radio.meshcomNodePassword"
                      className="space-y-1 pt-2"
                    >
                      <label htmlFor="connection-meshcom-passwd" className="text-muted text-xs">
                        {t('connectionPanel.kissPassword')}
                      </label>
                      <div className="flex gap-2">
                        <input
                          id="connection-meshcom-passwd"
                          type={showMeshcomNodePassword ? 'text' : 'password'}
                          value={meshcomNodePassword}
                          onChange={(e) => {
                            setMeshcomNodePassword(e.target.value.slice(0, 14));
                          }}
                          className={INPUT_CLASS}
                          autoComplete="off"
                          aria-label={t('connectionPanel.kissPasswordAria')}
                        />
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          aria-label={
                            showMeshcomNodePassword
                              ? t('connectionPanel.hidePassword')
                              : t('connectionPanel.showPassword')
                          }
                          onClick={() => {
                            setShowMeshcomNodePassword((v) => !v);
                          }}
                        >
                          {showMeshcomNodePassword
                            ? t('connectionPanel.hidePassword')
                            : t('connectionPanel.showPassword')}
                        </Button>
                      </div>
                      <p className="text-muted text-xs">{t('connectionPanel.kissPasswordHelp')}</p>
                    </div>
                  )}
                </div>
              )}

              {/* OS-specific: Windows CP210x DTR/RTS deassert opt-out (#1651); other OSes never deassert. */}
              {isWindows && connectionType === 'serial' && (
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      id="serial-deassert-control-lines"
                      checked={serialDeassertControlLines}
                      onChange={(e) => {
                        // Persist first: on failure keep the previous value so the checkbox
                        // matches what the next connect reads (a missing key means enabled).
                        if (saveSerialDeassertControlLines(e.target.checked)) {
                          setSerialDeassertControlLines(e.target.checked);
                        }
                      }}
                      className={CHECKBOX_CLASS}
                    />
                    <label
                      htmlFor="serial-deassert-control-lines"
                      className="text-body text-ink-200 cursor-pointer"
                    >
                      {t('connectionPanel.serialDeassertControlLines')}
                    </label>
                  </div>
                  <p className="text-muted text-xs">
                    {t('connectionPanel.serialDeassertControlLinesHelp')}
                  </p>
                </div>
              )}

              {/* Connection hints */}
              {protocol !== 'meshcom' && (
                <div data-testid="connection-hints" className={`space-y-1 ${NOTICE_CLASS.info}`}>
                  {connectionType === 'ble' && protocol === 'meshtastic' && (
                    <>
                      <p>{t('connectionPanel.hintMeshtasticBle1')}</p>
                      <p>{t('connectionPanel.hintMeshtasticBle2')}</p>
                    </>
                  )}
                  {connectionType === 'ble' && protocol === 'meshcore' && (
                    <>
                      <p>{t('connectionPanel.hintMeshcoreBle1')}</p>
                      <p>{t('connectionPanel.hintMeshcoreBle2')}</p>
                    </>
                  )}
                  {connectionType === 'serial' && protocol === 'meshtastic' && (
                    <>
                      <p>{t('connectionPanel.hintMeshtasticSerial1')}</p>
                      <p>{t('connectionPanel.hintMeshtasticSerial2')}</p>
                    </>
                  )}
                  {connectionType === 'serial' && protocol === 'meshcore' && (
                    <>
                      <p>{t('connectionPanel.hintMeshcoreSerial1')}</p>
                      <p>{t('connectionPanel.hintMeshcoreSerial2')}</p>
                    </>
                  )}
                  {connectionType === 'http' && protocol === 'meshtastic' && (
                    <>
                      <p>{t('connectionPanel.hintMeshtasticHttp1')}</p>
                      <p>{t('connectionPanel.hintMeshtasticHttp2')}</p>
                    </>
                  )}
                  {connectionType === 'tcp' && protocol === 'meshtastic' && (
                    <>
                      <p>{t('connectionPanel.hintMeshtasticTcp1')}</p>
                      <p>{t('connectionPanel.hintMeshtasticTcp2')}</p>
                    </>
                  )}
                  {connectionType === 'http' && protocol === 'meshcore' && (
                    <p>{t('connectionPanel.hintMeshcoreHttp')}</p>
                  )}
                </div>
              )}

              {/* Connect button: primary unless the last-connection card already offers Reconnect */}
              <div className="pt-1">
                <Button
                  data-setting-anchor="connection.radio.connect"
                  variant={showSavedDevices ? 'secondary' : 'primary'}
                  onClick={() => {
                    void handleConnect();
                  }}
                  disabled={
                    connecting ||
                    state.status === 'connecting' ||
                    ((connectionType === 'http' ||
                      connectionType === 'tcp' ||
                      connectionType === 'udp' ||
                      connectionType === 'netconsole') &&
                      !activeHostAddress.trim())
                  }
                >
                  {t('connectionPanel.connectButton')}
                </Button>
              </div>
            </div>
          </Panel>
          <WadameshDeviceCard
            protocol={protocol}
            connectionType={state.connectionType ?? connectionType}
            address={undefined}
            radioKey={radioKey}
            isConnected={false}
            connecting={connecting || state.status === 'connecting'}
            onConnectCompanion={handleConnectWadameshCompanion}
          />
        </div>

        {mqttSectionWrapped}
      </div>
      {coloradoRegionGateModal}
      {rePairConfirmModal}
    </div>
  );
}

const LoraConnectionPanel = memo(
  LoraConnectionPanelImpl,
  (prev, next) => prev.hidden && next.hidden,
);

/**
 * Keep LoRa Connection UI and ReticulumStackPanel mounted as hidden siblings once visited so
 * MT/MC/CM ↔ RN switches do not unmount and remount the full Connection DOM on every switch.
 */
export default function ConnectionPanel(props: Props) {
  const { t } = useTranslation();
  const { protocol, isActive = true } = props;
  const capabilities = useRadioProvider(protocol);
  const isReticulum = capabilities.hasReticulumInterfaceConfig;
  const [reticulumStackError, setReticulumStackError] = useState<string | null>(null);
  const [reticulumVisited, setReticulumVisited] = useState(() => isReticulum && isActive);
  const [loraVisited, setLoraVisited] = useState(() => !isReticulum);
  const lastLoraPropsRef = useRef<Props | null>(isReticulum ? null : props);
  const lastReticulumPropsRef = useRef<Props | null>(isReticulum ? props : null);

  if (!isReticulum) {
    lastLoraPropsRef.current = props;
  } else {
    lastReticulumPropsRef.current = props;
  }

  useEffect(() => {
    if (isReticulum && isActive && !reticulumVisited) {
      setReticulumVisited(true);
    }
    if (!isReticulum && !loraVisited) {
      setLoraVisited(true);
    }
  }, [isReticulum, isActive, reticulumVisited, loraVisited]);

  const handleStartReticulumStack = useCallback(async () => {
    setReticulumStackError(null);
    try {
      await lastReticulumPropsRef.current?.onStartReticulumStack?.();
    } catch (err: unknown) {
      setReticulumStackError(humanizeReticulumSidecarError(err, t));
      throw err;
    }
  }, [t]);

  const handleStopReticulumStack = useCallback(async () => {
    setReticulumStackError(null);
    await lastReticulumPropsRef.current?.onDisconnect();
  }, []);

  const showReticulumStack = reticulumVisited || (isReticulum && isActive);
  const showLoraConnection = loraVisited || !isReticulum;
  const loraProps = isReticulum ? lastLoraPropsRef.current : props;
  const retProps = isReticulum ? props : lastReticulumPropsRef.current;

  const troubleshooterConnected =
    props.state.status === 'connected' || props.state.status === 'configured';

  return (
    <>
      <ConnectionTroubleshooterCard
        protocol={protocol}
        connected={troubleshooterConnected}
        target={resolveTroubleshooterPreflightTarget(protocol)}
      />
      {showLoraConnection && loraProps ? (
        <div hidden={isReticulum} className="w-full">
          <LoraConnectionPanel {...loraProps} hidden={isReticulum} />
        </div>
      ) : null}
      {showReticulumStack && retProps ? (
        <div
          data-panel-anchor={isReticulum ? 'Connection' : undefined}
          hidden={!isReticulum}
          className="w-full space-y-4"
        >
          <ReticulumStackPanel
            isActive={isReticulum && isActive}
            tak={retProps.tak}
            connecting={isReticulum && retProps.state.status === 'connecting'}
            stackError={reticulumStackError}
            onOpenReticulumRmapSettings={retProps.onOpenReticulumRmapSettings}
            onOpenAppGpsSettings={retProps.onOpenAppGpsSettings}
            onOpenAdminBluetooth={retProps.onOpenAdminBluetooth}
            onOpenSetupDestination={retProps.onOpenReticulumSetupDestination}
            onStartStack={handleStartReticulumStack}
            onStopStack={handleStopReticulumStack}
          />
        </div>
      ) : null}
    </>
  );
}
