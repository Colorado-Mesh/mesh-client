import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  type MeshtasticExtraConfigFieldsState,
  useMeshtasticExtraConfigFields,
} from '@/renderer/hooks/useMeshtasticExtraConfigFields';
import { useSyncFormFromConfig } from '@/renderer/hooks/useSyncFormFromConfig';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { MESHTASTIC_CHANNEL_ROLE_SECONDARY } from '@/renderer/lib/meshtastic/meshBeaconJoin';
import { formatMeshtasticModuleApplyError } from '@/renderer/lib/meshtastic/meshtasticApplyErrorMessage';
import { clearMeshtasticClientNotification } from '@/renderer/lib/meshtastic/meshtasticClientNotification';
import {
  buildMeshtasticModuleApplyValue,
  mergeMeshtasticConfigApplyValue,
  meshtasticConfigSlice,
  meshtasticConfigSliceHydrated,
} from '@/renderer/lib/meshtastic/meshtasticConfigApply';
import {
  isMeshtasticConfigApplyTimeout,
  withMeshtasticConfigApplyTimeout,
} from '@/renderer/lib/meshtastic/meshtasticConfigApplyTimeout';
import {
  AUDIO_MODULE_FIELDS,
  DETECTION_SENSOR_EXTRA_FIELDS,
  PAXCOUNTER_EXTRA_FIELDS,
  RANGE_TEST_EXTRA_FIELDS,
  remoteHardwarePinsFromConfig,
  remoteHardwarePinTypeLabel,
  TELEMETRY_EXTRA_FIELDS,
} from '@/renderer/lib/meshtastic/meshtasticExtraConfigFields';
import type { HeardMeshBeacon } from '@/renderer/lib/meshtastic/meshtasticModuleEvents';
import {
  buildMeshtasticMqttModuleApplyValue,
  type MeshtasticDeviceNetworkCapabilities,
  meshtasticDeviceRequiresMqttProxyToClient,
  validateMeshtasticMqttModuleApply,
} from '@/renderer/lib/meshtastic/meshtasticMqttModuleApply';
import { validateMeshtasticSerialModuleApply } from '@/renderer/lib/meshtastic/meshtasticSerialModuleApply';
import { MESHTASTIC_LIAM_1883 } from '@/renderer/lib/meshtasticMqttFeedPresets';
import type { ConfigTargetContext } from '@/renderer/lib/types';
import { useDisplayUnitsStore } from '@/renderer/stores/displayUnitsStore';
import { MESHTASTIC_MODULES_DOCS_URL } from '@/shared/docsSite';

import { asAppTranslationKey } from '../lib/i18nKeys';
import { ConfigApplyNotice } from './ConfigApplyNotice';
import { ConfirmModal } from './ConfirmModal';
import { MeshBeaconHeardList } from './MeshBeaconHeardList';
import { type MeshBeaconChannelConfig, MeshBeaconModuleSection } from './MeshBeaconModuleSection';
import {
  MeshtasticAdvancedHardwareGroup,
  MeshtasticExtraConfigField,
} from './MeshtasticExtraConfigField';
import {
  cfgBool,
  cfgNum,
  cfgStr,
  ConfigNumber,
  ConfigSelect,
  ConfigText,
  ConfigToggle,
  ModuleSection,
  ModuleStatus,
  StatusOnlySection,
} from './moduleConfigControls';
import { useToast } from './Toast';
import { Button } from './ui/Button';
import { DocsSiteLink } from './ui/DocsSiteLink';
import { SELECT_BOX_CLASS, TEXTAREA_BOX_SM_CLASS } from './ui/formClasses';

export interface PacketMessage {
  from: number;
  data: Uint8Array;
  timestamp: number;
}

function storeForwardRecordsFromCfg(cfg: Record<string, unknown>): number {
  return cfgNum(cfg.records ?? cfg.numRecords, 0);
}

export interface Props {
  configTarget?: ConfigTargetContext;
  /** Display map (may include last-known modules for visibility during rehydrate). */
  moduleConfigs: Record<string, unknown>;
  /**
   * Live device/local slices only. Apply readiness and merge base; defaults to
   * `moduleConfigs` when omitted (tests / remote snapshot).
   */
  liveModuleConfigs?: Record<string, unknown>;
  onSetModuleConfig: (config: unknown) => Promise<void>;
  onSetCannedMessages: (messages: string[]) => Promise<void>;
  onSetRingtone?: (ringtone: string) => Promise<void>;
  ringtone?: string;
  onCommit: () => Promise<void>;
  isConnected: boolean;
  /** Meshtastic DeviceMetadata network flags; used for MQTT proxy requirement. */
  deviceNetwork?: MeshtasticDeviceNetworkCapabilities;
  storeForwardMessages?: Map<number, PacketMessage[]>;
  rangeTestPackets?: Map<number, PacketMessage[]>;
  serialMessages?: Map<number, PacketMessage[]>;
  remoteHardwareMessages?: Map<number, PacketMessage[]>;
  /** IP tunnel packet stream; null/absent = daemon not running. */
  ipTunnelMessages?: Map<number, PacketMessage[]>;
  audioMessages?: Map<number, PacketMessage[]>;
  simulatorPackets?: Map<number, PacketMessage[]>;
  privateMessages?: Map<number, PacketMessage[]>;
  pingResponses?: Map<number, PacketMessage>;
  hasAudio?: boolean;
  /** Radio channel table; MeshBeacon offers and broadcast targets reference it. */
  channelConfigs?: readonly MeshBeaconChannelConfig[];
  /** Beacons heard by the connected radio; omitted while configuring a remote node. */
  meshBeacons?: ReadonlyMap<number, HeardMeshBeacon>;
  getNodeName?: (nodeNum: number) => string;
  /** Connected radio LoRa config; used to validate a beacon's radio offer. */
  loraConfig?: unknown;
  onSetChannel?: (config: {
    index: number;
    role: number;
    settings: {
      name: string;
      psk: Uint8Array;
      uplinkEnabled: boolean;
      downlinkEnabled: boolean;
      positionPrecision: number;
    };
  }) => Promise<void>;
  onSetConfig?: (config: unknown) => Promise<void>;
}

const RTTTL_PRESETS = [
  { name: 'Beep', value: 'Beep:d=8,o=5,b=180:a' },
  { name: 'Two Beeps', value: 'TwoBeeps:d=8,o=5,b=180:a,p,a' },
  {
    name: 'Thunderbirds',
    value:
      'Thunderbirds:d=4,o=5,b=160:32c,32d#,32f,32g,16a#,16a,16g,16f,16d#,32c,32d#,32f,16g,8a#,8a,8g,8f,8d#,8c',
  },
  {
    name: 'Star Wars',
    value:
      'StarWars:d=4,o=5,b=45:32p,32f#,32f#,32f#,8b.,8f#.16p,16e,16d#,16c#,8b.16p,32f#,32f#,32f#,8e.,16p,16e,16d#,16c#,8b.',
  },
  { name: 'Nokia', value: 'NokiaTune:d=4,o=5,b=225:8e6,8d6,f#,g#,8c#6,8b,d,e,8b,8a,c#,e,2a' },
];

function isValidRtttl(s: string): boolean {
  const parts = s.split(':');
  return (
    parts.length === 3 &&
    parts[0].trim().length > 0 &&
    /d=\d+/.test(parts[1]) &&
    /o=\d+/.test(parts[1]) &&
    /b=\d+/.test(parts[1])
  );
}

const INPUT_EVENT_VALUES = [0, 10, 17, 18, 19, 20, 27, 24] as const;

const SERIAL_MODE_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

/** Modes present in the protobuf enum but not implemented by firmware (verified
 *  v2.7.26.54e0d8d and master, 2026-11-18: SerialModule.cpp handleReceived has no
 *  LOG/LOGTEXT branch and console override is disallowed for them). */
const SERIAL_MODES_UNIMPLEMENTED_BY_FIRMWARE = new Set([9 /* LOG */, 10 /* LOGTEXT */]);

const TAK_TEAM_COLOR_VALUES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14] as const;

const TAK_TEAM_ROLE_VALUES = [1, 2, 3, 4, 5, 6, 7, 8] as const;

const EMPTY_CHANNEL_CONFIGS: readonly MeshBeaconChannelConfig[] = [];

export default function ModulePanel({
  configTarget,
  moduleConfigs,
  liveModuleConfigs,
  onSetModuleConfig,
  onSetCannedMessages,
  onSetRingtone,
  ringtone,
  onCommit,
  isConnected,
  deviceNetwork,
  storeForwardMessages,
  rangeTestPackets,
  serialMessages,
  remoteHardwareMessages,
  ipTunnelMessages,
  audioMessages,
  simulatorPackets,
  privateMessages,
  pingResponses,
  hasAudio,
  channelConfigs = EMPTY_CHANNEL_CONFIGS,
  meshBeacons,
  getNodeName,
  loraConfig,
  onSetChannel,
  onSetConfig,
}: Props) {
  const { addToast } = useToast();
  const { t } = useTranslation();
  const secondsUnit = t('radioPanel.secondsUnit');
  const inputEventOptions = useMemo(
    () =>
      INPUT_EVENT_VALUES.map((value) => ({
        value,
        label: t(`modulePanel.inputEvents.${value}.label`),
      })),
    [t],
  );
  const serialModeOptions = useMemo(
    () =>
      SERIAL_MODE_VALUES.map((value) => ({
        value,
        label: t(`modulePanel.serialModes.${value}.label`),
      })),
    [t],
  );
  const takTeamColorOptions = useMemo(
    () => [
      { value: 0, label: t('modulePanel.fields.takTeamUnspecified') },
      ...TAK_TEAM_COLOR_VALUES.map((value) => ({
        value,
        label: t(`modulePanel.takTeamColors.${value}.label`),
      })),
    ],
    [t],
  );
  const takTeamRoleOptions = useMemo(
    () => [
      { value: 0, label: t('modulePanel.fields.takRoleUnspecified') },
      ...TAK_TEAM_ROLE_VALUES.map((value) => ({
        value,
        label: t(`modulePanel.teamRoles.${value}.label`),
      })),
    ],
    [t],
  );
  const disabled = !isConnected || (configTarget?.mode === 'remote' && !configTarget.isReady);
  const remoteTarget = configTarget?.mode === 'remote';
  const liveConfigs = liveModuleConfigs ?? moduleConfigs;
  const moduleSliceReady = (key: string) => meshtasticConfigSliceHydrated(liveConfigs[key]);
  const moduleSectionProps = (key: string) => ({
    sliceReady: moduleSliceReady(key),
    showSliceWaiting: isConnected,
    globalApplyLocked: applyingSection !== null,
  });
  const [applyingSection, setApplyingSection] = useState<string | null>(null);
  const applyGenerationRef = useRef(0);
  // Unlock Apply when the radio drops mid-setModuleConfig/commit (SDK promise may never settle).
  useEffect(() => {
    if (isConnected) return;
    if (applyingSection == null) return;
    applyGenerationRef.current += 1;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- transport drop mid-admin; SDK promises may never settle
    setApplyingSection(null);
  }, [isConnected, applyingSection]);
  const [rhPendingConfirm, setRhPendingConfirm] = useState<'enable' | 'undefinedPins' | null>(null);

  // ─── Telemetry module ──────────────────────────────────────────
  const telCfg = meshtasticConfigSlice(moduleConfigs.telemetry);
  const [telDeviceTelemetryEnabled, setTelDeviceTelemetryEnabled] = useState<boolean>(
    cfgBool(telCfg.deviceTelemetryEnabled, false),
  );
  const [telDeviceInterval, setTelDeviceInterval] = useState<number>(
    cfgNum(telCfg.deviceUpdateInterval, 1800),
  );
  const [telEnvEnabled, setTelEnvEnabled] = useState<boolean>(
    cfgBool(telCfg.environmentMeasurementEnabled, false),
  );
  const [telEnvInterval, setTelEnvInterval] = useState<number>(
    cfgNum(telCfg.environmentUpdateInterval, 1800),
  );
  const [telEnvScreenEnabled, setTelEnvScreenEnabled] = useState<boolean>(
    cfgBool(telCfg.environmentScreenEnabled, false),
  );
  const [telEnvFahrenheit, setTelEnvFahrenheit] = useState<boolean>(
    cfgBool(telCfg.environmentDisplayFahrenheit, false),
  );
  const [telAirQualityEnabled, setTelAirQualityEnabled] = useState<boolean>(
    cfgBool(telCfg.airQualityEnabled, false),
  );
  const [telAirQualityInterval, setTelAirQualityInterval] = useState<number>(
    cfgNum(telCfg.airQualityInterval, 0),
  );
  const [telPowerEnabled, setTelPowerEnabled] = useState<boolean>(
    cfgBool(telCfg.powerMeasurementEnabled, false),
  );
  const [telPowerInterval, setTelPowerInterval] = useState<number>(
    cfgNum(telCfg.powerUpdateInterval, 0),
  );
  const [telPowerScreenEnabled, setTelPowerScreenEnabled] = useState<boolean>(
    cfgBool(telCfg.powerScreenEnabled, false),
  );

  // ─── MQTT relay module ─────────────────────────────────────────
  const mqttCfg = meshtasticConfigSlice(moduleConfigs.mqtt);
  const [mqttEnabled, setMqttEnabled] = useState<boolean>(cfgBool(mqttCfg.enabled, false));
  const [mqttAddress, setMqttAddress] = useState<string>(cfgStr(mqttCfg.address, ''));
  const [mqttUsername, setMqttUsername] = useState<string>(cfgStr(mqttCfg.username, ''));
  const [mqttPassword, setMqttPassword] = useState<string>(cfgStr(mqttCfg.password, ''));
  const [mqttEncryption, setMqttEncryption] = useState<boolean>(
    cfgBool(mqttCfg.encryptionEnabled, false),
  );
  const [mqttJson, setMqttJson] = useState<boolean>(cfgBool(mqttCfg.jsonEnabled, false));
  const [mqttTls, setMqttTls] = useState<boolean>(cfgBool(mqttCfg.tlsEnabled, false));
  const [mqttRoot, setMqttRoot] = useState<string>(cfgStr(mqttCfg.root, ''));
  const [mqttMapReporting, setMqttMapReporting] = useState<boolean>(
    cfgBool(mqttCfg.mapReportingEnabled, false),
  );
  const mapReportCfg =
    mqttCfg.mapReportSettings && typeof mqttCfg.mapReportSettings === 'object'
      ? (mqttCfg.mapReportSettings as Record<string, unknown>)
      : {};
  const [mqttMapReportInterval, setMqttMapReportInterval] = useState<number>(
    cfgNum(mapReportCfg.publishIntervalSecs, 0),
  );
  const [mqttMapReportPrecision, setMqttMapReportPrecision] = useState<number>(
    cfgNum(mapReportCfg.positionPrecision, 10),
  );
  const [mqttMapReportLocation, setMqttMapReportLocation] = useState<boolean>(
    cfgBool(mapReportCfg.shouldReportLocation, false),
  );
  const [mqttProxyToClient, setMqttProxyToClient] = useState<boolean>(
    cfgBool(mqttCfg.proxyToClientEnabled, false),
  );
  const mqttProxyForced = mqttEnabled && meshtasticDeviceRequiresMqttProxyToClient(deviceNetwork);
  const mqttProxyToClientChecked = mqttProxyForced || mqttProxyToClient;

  const buildMqttUiValues = () => ({
    enabled: mqttEnabled,
    address: mqttAddress,
    username: mqttUsername,
    password: mqttPassword,
    encryptionEnabled: mqttEncryption,
    jsonEnabled: mqttJson,
    tlsEnabled: mqttTls,
    root: mqttRoot,
    mapReportingEnabled: mqttMapReporting,
    mapReportPublishIntervalSecs: mqttMapReportInterval,
    mapReportPositionPrecision: mqttMapReportPrecision,
    mapReportShouldReportLocation: mqttMapReportLocation,
    proxyToClientEnabled: mqttProxyToClientChecked,
  });

  // ─── Declarative extra fields (2.8 parity) ────────────────────
  const rangeExtra = useMeshtasticExtraConfigFields(
    moduleConfigs.rangeTest,
    RANGE_TEST_EXTRA_FIELDS,
  );
  const telemetryExtra = useMeshtasticExtraConfigFields(
    moduleConfigs.telemetry,
    TELEMETRY_EXTRA_FIELDS,
  );
  const detectionExtra = useMeshtasticExtraConfigFields(
    moduleConfigs.detectionSensor,
    DETECTION_SENSOR_EXTRA_FIELDS,
  );
  const paxExtra = useMeshtasticExtraConfigFields(
    moduleConfigs.paxcounter,
    PAXCOUNTER_EXTRA_FIELDS,
  );
  const audioExtra = useMeshtasticExtraConfigFields(moduleConfigs.audio, AUDIO_MODULE_FIELDS);
  const remoteHardwarePins = useMemo(
    () => remoteHardwarePinsFromConfig(moduleConfigs.remoteHardware),
    [moduleConfigs.remoteHardware],
  );

  // ─── Canned messages ──────────────────────────────────────────
  const cannedCfg = meshtasticConfigSlice(moduleConfigs.cannedMessage);
  const [cannedEnabled, setCannedEnabled] = useState<boolean>(cfgBool(cannedCfg.enabled, false));
  const [cannedRotary1Enabled, setCannedRotary1Enabled] = useState<boolean>(
    cfgBool(cannedCfg.rotary1Enabled, false),
  );
  const [cannedPinA, setCannedPinA] = useState<number>(cfgNum(cannedCfg.inputbrokerPinA, 0));
  const [cannedPinB, setCannedPinB] = useState<number>(cfgNum(cannedCfg.inputbrokerPinB, 0));
  const [cannedPinPress, setCannedPinPress] = useState<number>(
    cfgNum(cannedCfg.inputbrokerPinPress, 0),
  );
  const [cannedEventCw, setCannedEventCw] = useState<number>(
    cfgNum(cannedCfg.inputbrokerEventCw, 0),
  );
  const [cannedEventCcw, setCannedEventCcw] = useState<number>(
    cfgNum(cannedCfg.inputbrokerEventCcw, 0),
  );
  const [cannedEventPress, setCannedEventPress] = useState<number>(
    cfgNum(cannedCfg.inputbrokerEventPress, 0),
  );
  const [cannedUpdown1Enabled, setCannedUpdown1Enabled] = useState<boolean>(
    cfgBool(cannedCfg.updown1Enabled, false),
  );
  const [cannedAllowInputSource, setCannedAllowInputSource] = useState<string>(
    cfgStr(cannedCfg.allowInputSource, ''),
  );
  const [cannedSendBell, setCannedSendBell] = useState<boolean>(cfgBool(cannedCfg.sendBell, false));
  const [cannedText, setCannedText] = useState<string>(cfgStr(cannedCfg.messages, ''));

  // ─── Serial module ─────────────────────────────────────────────
  const serialCfg = meshtasticConfigSlice(moduleConfigs.serial);
  const [serialEnabled, setSerialEnabled] = useState<boolean>(cfgBool(serialCfg.enabled, false));
  const [serialEcho, setSerialEcho] = useState<boolean>(cfgBool(serialCfg.echo, false));
  const [serialRxd, setSerialRxd] = useState<number>(cfgNum(serialCfg.rxd, 0));
  const [serialTxd, setSerialTxd] = useState<number>(cfgNum(serialCfg.txd, 0));
  const [serialBaud, setSerialBaud] = useState<number>(cfgNum(serialCfg.baud, 0));
  const [serialTimeout, setSerialTimeout] = useState<number>(cfgNum(serialCfg.timeout, 0));
  const [serialMode, setSerialMode] = useState<number>(cfgNum(serialCfg.mode, 0));
  const [serialOverrideConsole, setSerialOverrideConsole] = useState<boolean>(
    cfgBool(serialCfg.overrideConsoleSerialPort, false),
  );

  // ─── Range test module ─────────────────────────────────────────
  const rangeCfg = meshtasticConfigSlice(moduleConfigs.rangeTest);
  const [rangeEnabled, setRangeEnabled] = useState<boolean>(cfgBool(rangeCfg.enabled, false));
  const [rangeSenderInterval, setRangeSenderInterval] = useState<number>(
    cfgNum(rangeCfg.sender, 0),
  );
  const [rangeSave, setRangeSave] = useState<boolean>(cfgBool(rangeCfg.save, false));

  // ─── Store and Forward module ──────────────────────────────────
  const sfCfg = meshtasticConfigSlice(moduleConfigs.storeForward);
  const [sfEnabled, setSfEnabled] = useState<boolean>(cfgBool(sfCfg.enabled, false));
  const [sfHeartbeat, setSfHeartbeat] = useState<boolean>(cfgBool(sfCfg.heartbeat, false));
  const [sfNumRecords, setSfNumRecords] = useState<number>(storeForwardRecordsFromCfg(sfCfg));
  const [sfHistoryMax, setSfHistoryMax] = useState<number>(cfgNum(sfCfg.historyReturnMax, 25));
  const [sfHistoryWindow, setSfHistoryWindow] = useState<number>(
    cfgNum(sfCfg.historyReturnWindow, 7200),
  );

  // ─── Detection sensor module ──────────────────────────────────
  const detectCfg = meshtasticConfigSlice(moduleConfigs.detectionSensor);
  const [detectEnabled, setDetectEnabled] = useState<boolean>(cfgBool(detectCfg.enabled, false));
  const [detectName, setDetectName] = useState<string>(cfgStr(detectCfg.name, ''));
  const [detectMinBroadcast, setDetectMinBroadcast] = useState<number>(
    cfgNum(detectCfg.minimumBroadcastSecs, 0),
  );
  const [detectStateBroadcast, setDetectStateBroadcast] = useState<number>(
    cfgNum(detectCfg.stateBroadcastSecs, 0),
  );

  // ─── Remote Hardware module ────────────────────────────────────
  const remoteHardwareCfg = meshtasticConfigSlice(moduleConfigs.remoteHardware);
  const [remoteHardwareEnabled, setRemoteHardwareEnabled] = useState<boolean>(
    cfgBool(remoteHardwareCfg.enabled, false),
  );
  const [remoteHardwareAllowUndefinedPins, setRemoteHardwareAllowUndefinedPins] = useState<boolean>(
    cfgBool(remoteHardwareCfg.allowUndefinedPinAccess, false),
  );

  // ─── Neighbor Info module ──────────────────────────────────────
  const neighborInfoCfg = meshtasticConfigSlice(moduleConfigs.neighborInfo);
  const [neighborInfoEnabled, setNeighborInfoEnabled] = useState<boolean>(
    cfgBool(neighborInfoCfg.enabled, false),
  );
  const [neighborInfoUpdateInterval, setNeighborInfoUpdateInterval] = useState<number>(
    cfgNum(neighborInfoCfg.updateInterval, 0),
  );
  const [neighborInfoTransmitOverLora, setNeighborInfoTransmitOverLora] = useState<boolean>(
    cfgBool(neighborInfoCfg.transmitOverLora, false),
  );

  // ─── TAK module ────────────────────────────────────────────────
  const takCfg = meshtasticConfigSlice(moduleConfigs.tak);
  const [takTeam, setTakTeam] = useState<number>(cfgNum(takCfg.team, 0));
  const [takRole, setTakRole] = useState<number>(cfgNum(takCfg.role, 0));

  // ─── Traffic Management module ─────────────────────────────────
  const trafficMgmtCfg = meshtasticConfigSlice(moduleConfigs.trafficManagement);
  const [tmEnabled, setTmEnabled] = useState<boolean>(cfgBool(trafficMgmtCfg.enabled, false));
  const [tmPositionDedupEnabled, setTmPositionDedupEnabled] = useState<boolean>(
    cfgBool(trafficMgmtCfg.positionDedupEnabled, false),
  );
  const [tmPositionPrecisionBits, setTmPositionPrecisionBits] = useState<number>(
    cfgNum(trafficMgmtCfg.positionPrecisionBits, 0),
  );
  const [tmPositionMinIntervalSecs, setTmPositionMinIntervalSecs] = useState<number>(
    cfgNum(trafficMgmtCfg.positionMinIntervalSecs, 0),
  );
  const [tmNodeinfoDirectResponse, setTmNodeinfoDirectResponse] = useState<boolean>(
    cfgBool(trafficMgmtCfg.nodeinfoDirectResponse, false),
  );
  const [tmNodeinfoDirectResponseMaxHops, setTmNodeinfoDirectResponseMaxHops] = useState<number>(
    cfgNum(trafficMgmtCfg.nodeinfoDirectResponseMaxHops, 0),
  );
  const [tmRateLimitEnabled, setTmRateLimitEnabled] = useState<boolean>(
    cfgBool(trafficMgmtCfg.rateLimitEnabled, false),
  );
  const [tmRateLimitWindowSecs, setTmRateLimitWindowSecs] = useState<number>(
    cfgNum(trafficMgmtCfg.rateLimitWindowSecs, 0),
  );
  const [tmRateLimitMaxPackets, setTmRateLimitMaxPackets] = useState<number>(
    cfgNum(trafficMgmtCfg.rateLimitMaxPackets, 0),
  );
  const [tmDropUnknownEnabled, setTmDropUnknownEnabled] = useState<boolean>(
    cfgBool(trafficMgmtCfg.dropUnknownEnabled, false),
  );
  const [tmUnknownPacketThreshold, setTmUnknownPacketThreshold] = useState<number>(
    cfgNum(trafficMgmtCfg.unknownPacketThreshold, 0),
  );
  const [tmExhaustHopTelemetry, setTmExhaustHopTelemetry] = useState<boolean>(
    cfgBool(trafficMgmtCfg.exhaustHopTelemetry, false),
  );
  const [tmExhaustHopPosition, setTmExhaustHopPosition] = useState<boolean>(
    cfgBool(trafficMgmtCfg.exhaustHopPosition, false),
  );
  const [tmRouterPreserveHops, setTmRouterPreserveHops] = useState<boolean>(
    cfgBool(trafficMgmtCfg.routerPreserveHops, false),
  );

  // ─── Status Message module ─────────────────────────────────────
  const statusMsgCfg = meshtasticConfigSlice(moduleConfigs.statusmessage);
  const [nodeStatusText, setNodeStatusText] = useState<string>(cfgStr(statusMsgCfg.nodeStatus, ''));

  // ─── Pax counter module ────────────────────────────────────────
  const paxCfg = meshtasticConfigSlice(moduleConfigs.paxcounter);
  const [paxEnabled, setPaxEnabled] = useState<boolean>(cfgBool(paxCfg.enabled, false));
  const [paxInterval, setPaxInterval] = useState<number>(
    cfgNum(paxCfg.paxcounterUpdateInterval, 0),
  );

  // ─── External Notification module ─────────────────────────────
  const extNotifCfg = meshtasticConfigSlice(moduleConfigs.externalNotification);
  const [extEnabled, setExtEnabled] = useState<boolean>(cfgBool(extNotifCfg.enabled, false));
  const [extActive, setExtActive] = useState<boolean>(cfgBool(extNotifCfg.active, false));
  const [extOutput, setExtOutput] = useState<number>(cfgNum(extNotifCfg.output, 0));
  const [extOutputBuzzer, setExtOutputBuzzer] = useState<number>(
    cfgNum(extNotifCfg.outputBuzzer, 0),
  );
  const [extOutputVibra, setExtOutputVibra] = useState<number>(cfgNum(extNotifCfg.outputVibra, 0));
  const [extOutputMs, setExtOutputMs] = useState<number>(cfgNum(extNotifCfg.outputMs, 1000));
  const [extNagTimeout, setExtNagTimeout] = useState<number>(cfgNum(extNotifCfg.nagTimeout, 0));
  const [extAlertMessage, setExtAlertMessage] = useState<boolean>(
    cfgBool(extNotifCfg.alertMessage, false),
  );
  const [extAlertMessageBuzzer, setExtAlertMessageBuzzer] = useState<boolean>(
    cfgBool(extNotifCfg.alertMessageBuzzer, false),
  );
  const [extAlertMessageVibra, setExtAlertMessageVibra] = useState<boolean>(
    cfgBool(extNotifCfg.alertMessageVibra, false),
  );
  const [extAlertBell, setExtAlertBell] = useState<boolean>(cfgBool(extNotifCfg.alertBell, false));
  const [extAlertBellBuzzer, setExtAlertBellBuzzer] = useState<boolean>(
    cfgBool(extNotifCfg.alertBellBuzzer, false),
  );
  const [extAlertBellVibra, setExtAlertBellVibra] = useState<boolean>(
    cfgBool(extNotifCfg.alertBellVibra, false),
  );
  const [extUsePwm, setExtUsePwm] = useState<boolean>(cfgBool(extNotifCfg.usePwm, false));
  const [extUseI2sAsBuzzer, setExtUseI2sAsBuzzer] = useState<boolean>(
    cfgBool(extNotifCfg.useI2sAsBuzzer, false),
  );

  // ─── Ambient Lighting module ───────────────────────────────────
  const ambientCfg = meshtasticConfigSlice(moduleConfigs.ambientLighting);
  const [ambientLedState, setAmbientLedState] = useState<boolean>(
    cfgBool(ambientCfg.ledState, false),
  );
  const [ambientRed, setAmbientRed] = useState<number>(cfgNum(ambientCfg.red, 0));
  const [ambientGreen, setAmbientGreen] = useState<number>(cfgNum(ambientCfg.green, 0));
  const [ambientBlue, setAmbientBlue] = useState<number>(cfgNum(ambientCfg.blue, 0));
  const [ambientCurrent, setAmbientCurrent] = useState<number>(cfgNum(ambientCfg.current, 10));

  // ─── RTTTL Ringtone ───────────────────────────────────────────
  const [ringtoneText, setRingtoneText] = useState<string>(ringtone ?? '');

  useSyncFormFromConfig(moduleConfigs.telemetry, (cfg) => {
    setTelDeviceTelemetryEnabled(cfgBool(cfg.deviceTelemetryEnabled, false));
    setTelDeviceInterval(cfgNum(cfg.deviceUpdateInterval, 1800));
    setTelEnvEnabled(cfgBool(cfg.environmentMeasurementEnabled, false));
    setTelEnvInterval(cfgNum(cfg.environmentUpdateInterval, 1800));
    setTelEnvScreenEnabled(cfgBool(cfg.environmentScreenEnabled, false));
    // Device env-screen °F is form state only — do not clobber App °C/°F on hydrate
    // (Radio Display Units / Telemetry / Layers own the App preference; hydrate often
    // ships environmentDisplayFahrenheit=false even when Display Units is Imperial).
    setTelEnvFahrenheit(cfgBool(cfg.environmentDisplayFahrenheit, false));
    setTelAirQualityEnabled(cfgBool(cfg.airQualityEnabled, false));
    setTelAirQualityInterval(cfgNum(cfg.airQualityInterval, 0));
    setTelPowerEnabled(cfgBool(cfg.powerMeasurementEnabled, false));
    setTelPowerInterval(cfgNum(cfg.powerUpdateInterval, 0));
    setTelPowerScreenEnabled(cfgBool(cfg.powerScreenEnabled, false));
  });

  useSyncFormFromConfig(moduleConfigs.mqtt, (cfg) => {
    setMqttEnabled(cfgBool(cfg.enabled, false));
    setMqttAddress(cfgStr(cfg.address, ''));
    setMqttUsername(cfgStr(cfg.username, ''));
    setMqttPassword(cfgStr(cfg.password, ''));
    setMqttEncryption(cfgBool(cfg.encryptionEnabled, false));
    setMqttJson(cfgBool(cfg.jsonEnabled, false));
    setMqttTls(cfgBool(cfg.tlsEnabled, false));
    setMqttRoot(cfgStr(cfg.root, ''));
    setMqttMapReporting(cfgBool(cfg.mapReportingEnabled, false));
    const mrs =
      cfg.mapReportSettings && typeof cfg.mapReportSettings === 'object'
        ? (cfg.mapReportSettings as Record<string, unknown>)
        : {};
    setMqttMapReportInterval(cfgNum(mrs.publishIntervalSecs, 0));
    setMqttMapReportPrecision(cfgNum(mrs.positionPrecision, 10));
    setMqttMapReportLocation(cfgBool(mrs.shouldReportLocation, false));
    setMqttProxyToClient(cfgBool(cfg.proxyToClientEnabled, false));
  });

  useSyncFormFromConfig(moduleConfigs.cannedMessage, (cfg) => {
    setCannedEnabled(cfgBool(cfg.enabled, false));
    setCannedText(cfgStr(cfg.messages, ''));
  });

  useSyncFormFromConfig(moduleConfigs.serial, (cfg) => {
    setSerialEnabled(cfgBool(cfg.enabled, false));
    setSerialEcho(cfgBool(cfg.echo, false));
    setSerialBaud(cfgNum(cfg.baud, 38400));
    setSerialMode(cfgNum(cfg.mode, 0));
    setSerialOverrideConsole(cfgBool(cfg.overrideConsoleSerialPort, false));
  });

  useSyncFormFromConfig(moduleConfigs.rangeTest, (cfg) => {
    setRangeEnabled(cfgBool(cfg.enabled, false));
    setRangeSenderInterval(cfgNum(cfg.sender, 0));
    setRangeSave(cfgBool(cfg.save, false));
  });

  useSyncFormFromConfig(moduleConfigs.storeForward, (cfg) => {
    setSfEnabled(cfgBool(cfg.enabled, false));
    setSfHeartbeat(cfgBool(cfg.heartbeat, false));
    setSfNumRecords(storeForwardRecordsFromCfg(cfg));
    setSfHistoryMax(cfgNum(cfg.historyReturnMax, 25));
    setSfHistoryWindow(cfgNum(cfg.historyReturnWindow, 7200));
  });

  useSyncFormFromConfig(moduleConfigs.detectionSensor, (cfg) => {
    setDetectEnabled(cfgBool(cfg.enabled, false));
    setDetectName(cfgStr(cfg.name, ''));
    setDetectMinBroadcast(cfgNum(cfg.minimumBroadcastSecs, 0));
    setDetectStateBroadcast(cfgNum(cfg.stateBroadcastSecs, 0));
  });

  useSyncFormFromConfig(moduleConfigs.remoteHardware, (cfg) => {
    setRemoteHardwareEnabled(cfgBool(cfg.enabled, false));
    setRemoteHardwareAllowUndefinedPins(cfgBool(cfg.allowUndefinedPinAccess, false));
  });

  useSyncFormFromConfig(moduleConfigs.paxcounter, (cfg) => {
    setPaxEnabled(cfgBool(cfg.enabled, false));
    setPaxInterval(cfgNum(cfg.paxcounterUpdateInterval, 0));
  });
  useSyncFormFromConfig(moduleConfigs.neighborInfo, (cfg) => {
    setNeighborInfoEnabled(cfgBool(cfg.enabled, false));
    setNeighborInfoUpdateInterval(cfgNum(cfg.updateInterval, 0));
    setNeighborInfoTransmitOverLora(cfgBool(cfg.transmitOverLora, false));
  });

  useSyncFormFromConfig(moduleConfigs.statusmessage, (cfg) => {
    setNodeStatusText(cfgStr(cfg.nodeStatus, ''));
  });

  useSyncFormFromConfig(moduleConfigs.tak, (cfg) => {
    setTakTeam(cfgNum(cfg.team, 0));
    setTakRole(cfgNum(cfg.role, 0));
  });

  useSyncFormFromConfig(moduleConfigs.trafficManagement, (cfg) => {
    setTmEnabled(cfgBool(cfg.enabled, false));
    setTmPositionDedupEnabled(cfgBool(cfg.positionDedupEnabled, false));
    setTmPositionPrecisionBits(cfgNum(cfg.positionPrecisionBits, 0));
    setTmPositionMinIntervalSecs(cfgNum(cfg.positionMinIntervalSecs, 0));
    setTmNodeinfoDirectResponse(cfgBool(cfg.nodeinfoDirectResponse, false));
    setTmNodeinfoDirectResponseMaxHops(cfgNum(cfg.nodeinfoDirectResponseMaxHops, 0));
    setTmRateLimitEnabled(cfgBool(cfg.rateLimitEnabled, false));
    setTmRateLimitWindowSecs(cfgNum(cfg.rateLimitWindowSecs, 0));
    setTmRateLimitMaxPackets(cfgNum(cfg.rateLimitMaxPackets, 0));
    setTmDropUnknownEnabled(cfgBool(cfg.dropUnknownEnabled, false));
    setTmUnknownPacketThreshold(cfgNum(cfg.unknownPacketThreshold, 0));
    setTmExhaustHopTelemetry(cfgBool(cfg.exhaustHopTelemetry, false));
    setTmExhaustHopPosition(cfgBool(cfg.exhaustHopPosition, false));
    setTmRouterPreserveHops(cfgBool(cfg.routerPreserveHops, false));
  });

  useSyncFormFromConfig(moduleConfigs.externalNotification, (cfg) => {
    setExtEnabled(cfgBool(cfg.enabled, false));
    setExtActive(cfgBool(cfg.active, false));
    setExtOutput(cfgNum(cfg.output, 0));
    setExtOutputBuzzer(cfgNum(cfg.outputBuzzer, 0));
    setExtOutputVibra(cfgNum(cfg.outputVibra, 0));
    setExtOutputMs(cfgNum(cfg.outputMs, 1000));
    setExtNagTimeout(cfgNum(cfg.nagTimeout, 0));
    setExtAlertMessage(cfgBool(cfg.alertMessage, false));
    setExtAlertMessageBuzzer(cfgBool(cfg.alertMessageBuzzer, false));
    setExtAlertMessageVibra(cfgBool(cfg.alertMessageVibra, false));
    setExtAlertBell(cfgBool(cfg.alertBell, false));
    setExtAlertBellBuzzer(cfgBool(cfg.alertBellBuzzer, false));
    setExtAlertBellVibra(cfgBool(cfg.alertBellVibra, false));
    setExtUsePwm(cfgBool(cfg.usePwm, false));
    setExtUseI2sAsBuzzer(cfgBool(cfg.useI2sAsBuzzer, false));
  });

  useSyncFormFromConfig(moduleConfigs.ambientLighting, (cfg) => {
    setAmbientLedState(cfgBool(cfg.ledState, false));
    setAmbientRed(cfgNum(cfg.red, 0));
    setAmbientGreen(cfgNum(cfg.green, 0));
    setAmbientBlue(cfgNum(cfg.blue, 0));
    setAmbientCurrent(cfgNum(cfg.current, 10));
  });

  const ambientHex = `#${[ambientRed, ambientGreen, ambientBlue].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  const parseAmbientHexByte = (hex: string) => {
    const n = parseInt(hex, 16);
    return Number.isFinite(n) ? Math.min(255, Math.max(0, n)) : 0;
  };
  const handleAmbientColorChange = (hex: string) => {
    setAmbientRed(parseAmbientHexByte(hex.slice(1, 3)));
    setAmbientGreen(parseAmbientHexByte(hex.slice(3, 5)));
    setAmbientBlue(parseAmbientHexByte(hex.slice(5, 7)));
  };

  const applyModule = async (sectionLabel: string, moduleCase: string, value: unknown) => {
    clearMeshtasticClientNotification();
    const applyGen = ++applyGenerationRef.current;
    setApplyingSection(moduleCase);
    const stillCurrent = () => applyGen === applyGenerationRef.current;
    try {
      await withMeshtasticConfigApplyTimeout(
        onSetModuleConfig({ payloadVariant: { case: moduleCase, value } }),
      );
      if (!stillCurrent()) return;
      try {
        await withMeshtasticConfigApplyTimeout(onCommit());
        if (!stillCurrent()) return;
        addToast(t('modulePanel.sectionSent', { name: sectionLabel }), 'success');
      } catch (err: unknown) {
        console.debug('[renderer/components/ModulePanel] catch:', err);

        if (!stillCurrent()) return;
        addToast(
          t('modulePanel.commitFailed', {
            message: isMeshtasticConfigApplyTimeout(err)
              ? t('modulePanel.errors.timeout')
              : formatMeshtasticModuleApplyError(err, t),
          }),
          'error',
        );
      }
    } catch (err: unknown) {
      if (!stillCurrent()) return;
      console.warn('mcL0467 [ModulePanel] apply failed ' + errLikeToLogString(err));
      addToast(
        t('modulePanel.failed', {
          message: isMeshtasticConfigApplyTimeout(err)
            ? t('modulePanel.errors.timeout')
            : formatMeshtasticModuleApplyError(err, t),
        }),
        'error',
      );
    } finally {
      if (stillCurrent()) {
        setApplyingSection(null);
      }
    }
  };

  const applyMeshtasticModule = (
    sectionLabel: string,
    moduleCase: string,
    _deviceSlice: unknown,
    uiOverrides: Record<string, unknown>,
  ) => {
    let value: unknown;
    try {
      // Apply base must be the live slice — never last-known-only display merge.
      value = buildMeshtasticModuleApplyValue(moduleCase, liveConfigs[moduleCase], uiOverrides);
    } catch (err: unknown) {
      console.warn('mcL0468 [ModulePanel] build apply value failed ' + errLikeToLogString(err));
      addToast(
        t('modulePanel.failed', {
          message: formatMeshtasticModuleApplyError(err, t),
        }),
        'error',
      );
      return;
    }
    void applyModule(sectionLabel, moduleCase, value);
  };

  const applyMeshtasticModuleWithExtra = (
    sectionLabel: string,
    moduleCase: string,
    deviceSlice: unknown,
    uiOverrides: Record<string, unknown>,
    extra: MeshtasticExtraConfigFieldsState,
  ) => {
    if (!extra.result.ok) {
      addToast(t('meshtasticExtraConfig.applyInvalid', { section: sectionLabel }), 'error');
      return;
    }
    applyMeshtasticModule(sectionLabel, moduleCase, deviceSlice, {
      ...uiOverrides,
      ...extra.result.overrides,
    });
  };

  /** Fills the form with Liam Cottle's map uplink settings; nothing is sent until Apply. */
  const applyLiamMapMqttSettings = () => {
    setMqttEnabled(true);
    setMqttAddress(MESHTASTIC_LIAM_1883.server);
    setMqttUsername(MESHTASTIC_LIAM_1883.username ?? '');
    setMqttPassword(MESHTASTIC_LIAM_1883.password);
    setMqttEncryption(true);
    setMqttJson(false);
    setMqttTls(false);
  };

  const validateMqttRelayBeforeApply = (): string | null => {
    const merged = buildMeshtasticMqttModuleApplyValue(mqttCfg, buildMqttUiValues(), deviceNetwork);
    return validateMeshtasticMqttModuleApply(merged, t, deviceNetwork);
  };

  return (
    <div data-panel-anchor="Modules" className="w-full space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-ink-200 text-xl font-semibold">{t('modulePanel.title')}</h2>
        <DocsSiteLink href={MESHTASTIC_MODULES_DOCS_URL} />
      </div>

      {!isConnected && (
        <div className="rounded-lg border border-orange-700 bg-orange-900/30 px-4 py-2 text-sm text-orange-300">
          {t('modulePanel.connectToDevice')}
        </div>
      )}

      {configTarget?.mode === 'remote' && configTarget.isLoading && (
        <p className="text-muted text-sm">{t('configureNode.loading')}</p>
      )}

      {configTarget?.mode === 'remote' && configTarget.error && (
        <p className="text-sm text-red-400">{t(asAppTranslationKey(configTarget.error))}</p>
      )}

      <ConfigApplyNotice />

      {Object.keys(moduleConfigs).length === 0 && isConnected && (
        <div className="bg-deep-black/50 text-muted border-ink-700 rounded-lg border px-4 py-3 text-sm">
          {t('modulePanel.waitingForModuleConfig')}
        </div>
      )}

      {/* ═══ MQTT Relay Module ═══ */}
      <ModuleSection
        title={t('modulePanel.sectionMqttRelay')}
        anchorId="modules.mqttRelay"
        {...moduleSectionProps('mqtt')}
        onApply={() => {
          const validationError = validateMqttRelayBeforeApply();
          if (validationError) {
            addToast(validationError, 'error');
            return;
          }
          void applyModule(
            t('modulePanel.sectionMqttRelay'),
            'mqtt',
            buildMeshtasticMqttModuleApplyValue(mqttCfg, buildMqttUiValues(), deviceNetwork),
          );
        }}
        applying={applyingSection === 'mqtt'}
        disabled={disabled}
      >
        <ConfigToggle
          label={t('modulePanel.fields.mqttRelayEnabled')}
          checked={mqttEnabled}
          onChange={setMqttEnabled}
          disabled={disabled}
          description={t('modulePanel.fields.mqttRelayEnabledDesc')}
        />
        <ConfigToggle
          label={t('modulePanel.fields.mqttProxyToClientEnabled')}
          anchorId="modules.mqttRelay.proxyToClient"
          checked={mqttProxyToClientChecked}
          onChange={setMqttProxyToClient}
          disabled={disabled || !mqttEnabled || mqttProxyForced}
          description={t('modulePanel.fields.mqttProxyToClientEnabledDesc')}
        />
        {mqttProxyToClientChecked && !remoteTarget && (
          <p className="text-muted text-xs">{t('modulePanel.fields.mqttProxyGatewayHint')}</p>
        )}
        <ConfigText
          label={t('modulePanel.fields.serverAddress')}
          anchorId="modules.mqttRelay.serverAddress"
          value={mqttAddress}
          onChange={setMqttAddress}
          disabled={disabled || !mqttEnabled}
          description={t('modulePanel.fields.serverAddressDesc')}
        />
        <ConfigText
          label={t('modulePanel.fields.username')}
          value={mqttUsername}
          onChange={setMqttUsername}
          disabled={disabled || !mqttEnabled}
        />
        <ConfigText
          label={t('modulePanel.fields.password')}
          value={mqttPassword}
          onChange={setMqttPassword}
          disabled={disabled || !mqttEnabled}
          password
        />
        <ConfigText
          label={t('modulePanel.fields.rootTopic')}
          anchorId="modules.mqttRelay.rootTopic"
          value={mqttRoot}
          onChange={setMqttRoot}
          disabled={disabled || !mqttEnabled}
          description={t('modulePanel.fields.rootTopicDesc')}
        />
        <ConfigToggle
          label={t('modulePanel.fields.encryptionEnabled')}
          anchorId="modules.mqttRelay.encryption"
          checked={mqttEncryption}
          onChange={setMqttEncryption}
          disabled={disabled || !mqttEnabled}
          description={t('modulePanel.fields.encryptionEnabledDesc')}
        />
        <ConfigToggle
          label={t('modulePanel.fields.jsonOutputEnabled')}
          checked={mqttJson}
          onChange={setMqttJson}
          disabled={disabled || !mqttEnabled}
          description={t('modulePanel.fields.jsonOutputEnabledDesc')}
        />
        <ConfigToggle
          label={t('modulePanel.fields.tlsEnabled')}
          anchorId="modules.mqttRelay.tls"
          checked={mqttTls}
          onChange={setMqttTls}
          disabled={disabled || !mqttEnabled}
        />
        <div className="space-y-1" data-setting-anchor="modules.mqttRelay.liamPreset">
          <Button
            size="sm"
            disabled={disabled}
            aria-label={t('modulePanel.fields.applyLiamMapSettingsAria')}
            onClick={applyLiamMapMqttSettings}
          >
            {t('modulePanel.fields.applyLiamMapSettings')}
          </Button>
          <p className="text-muted text-xs">{t('modulePanel.fields.applyLiamMapSettingsDesc')}</p>
        </div>
      </ModuleSection>

      {/* ═══ Map Report (MQTT module fields) ═══ */}
      <ModuleSection
        title={t('modulePanel.sectionMapReport')}
        anchorId="modules.mapReport"
        {...moduleSectionProps('mqtt')}
        onApply={() => {
          const validationError = validateMqttRelayBeforeApply();
          if (validationError) {
            addToast(validationError, 'error');
            return;
          }
          void applyModule(
            t('modulePanel.sectionMapReport'),
            'mqtt',
            buildMeshtasticMqttModuleApplyValue(mqttCfg, buildMqttUiValues(), deviceNetwork),
          );
        }}
        applying={applyingSection === 'mqtt'}
        disabled={disabled}
      >
        <p className="text-muted text-xs">{t('modulePanel.sectionMapReportHint')}</p>
        <ConfigToggle
          label={t('modulePanel.fields.mapReportingEnabled')}
          checked={mqttMapReporting}
          onChange={setMqttMapReporting}
          disabled={disabled || !mqttEnabled}
          description={t('modulePanel.fields.mapReportingEnabledDesc')}
        />
        {mqttMapReporting && (
          <>
            <ConfigNumber
              label={t('modulePanel.fields.mapReportPublishInterval')}
              value={mqttMapReportInterval}
              onChange={setMqttMapReportInterval}
              disabled={disabled || !mqttEnabled}
              min={0}
              max={86400}
              unit={secondsUnit}
              description={t('modulePanel.fields.mapReportPublishIntervalDesc')}
            />
            <ConfigNumber
              label={t('modulePanel.fields.mapReportPositionPrecision')}
              value={mqttMapReportPrecision}
              onChange={setMqttMapReportPrecision}
              disabled={disabled || !mqttEnabled}
              min={0}
              max={32}
              description={t('modulePanel.fields.mapReportPositionPrecisionDesc')}
            />
            <ConfigToggle
              label={t('meshtasticExtraConfig.shouldReportLocation')}
              checked={mqttMapReportLocation}
              onChange={setMqttMapReportLocation}
              disabled={disabled || !mqttEnabled}
              description={t('meshtasticExtraConfig.shouldReportLocationDesc')}
            />
          </>
        )}
      </ModuleSection>

      {/* ═══ Serial Module ═══ */}
      <ModuleSection
        title={t('modulePanel.sectionSerialModule')}
        anchorId="modules.serial"
        {...moduleSectionProps('serial')}
        onApply={() => {
          const merged = buildMeshtasticModuleApplyValue('serial', serialCfg, {
            enabled: serialEnabled,
            echo: serialEcho,
            rxd: serialRxd,
            txd: serialTxd,
            baud: serialBaud,
            timeout: serialTimeout,
            mode: serialMode,
            overrideConsoleSerialPort: serialOverrideConsole,
          });
          const validationError = validateMeshtasticSerialModuleApply(merged, t);
          if (validationError) {
            addToast(validationError, 'error');
            return;
          }
          void applyModule(t('modulePanel.sectionSerialModule'), 'serial', merged);
        }}
        applying={applyingSection === 'serial'}
        disabled={disabled}
      >
        <ModuleStatus packets={serialMessages} label={t('modulePanel.statusLabels.serial')} />
        <ConfigToggle
          label={t('modulePanel.fields.serialModuleEnabled')}
          checked={serialEnabled}
          onChange={setSerialEnabled}
          disabled={disabled}
          description={t('modulePanel.fields.serialModuleEnabledDesc')}
        />
        <ConfigToggle
          label={t('modulePanel.fields.echoMode')}
          checked={serialEcho}
          onChange={setSerialEcho}
          disabled={disabled || !serialEnabled}
          description={t('modulePanel.fields.serialEchoDesc')}
        />
        <ConfigNumber
          label={t('modulePanel.fields.serialRxd')}
          value={serialRxd}
          onChange={setSerialRxd}
          disabled={disabled || !serialEnabled}
          min={0}
          description={t('modulePanel.fields.serialRxdDesc')}
        />
        <ConfigNumber
          label={t('modulePanel.fields.serialTxd')}
          value={serialTxd}
          onChange={setSerialTxd}
          disabled={disabled || !serialEnabled}
          min={0}
          description={t('modulePanel.fields.serialTxdDesc')}
        />
        <ConfigSelect
          label={t('modulePanel.fields.baudRate')}
          anchorId="modules.serial.baudRate"
          value={serialBaud}
          onChange={setSerialBaud}
          disabled={disabled || !serialEnabled}
          options={[
            { value: 0, label: 'Default' },
            { value: 1, label: '110' },
            { value: 2, label: '300' },
            { value: 3, label: '600' },
            { value: 4, label: '1200' },
            { value: 5, label: '2400' },
            { value: 6, label: '4800' },
            { value: 7, label: '9600' },
            { value: 8, label: '19200' },
            { value: 9, label: '38400' },
            { value: 10, label: '57600' },
            { value: 11, label: '115200' },
            { value: 12, label: '230400' },
            { value: 13, label: '460800' },
            { value: 14, label: '576000' },
            { value: 15, label: '921600' },
          ]}
        />
        <ConfigNumber
          label={t('modulePanel.fields.serialTimeout')}
          value={serialTimeout}
          onChange={setSerialTimeout}
          disabled={disabled || !serialEnabled}
          min={0}
          unit="ms"
          description={t('modulePanel.fields.serialTimeoutDesc')}
        />
        <ConfigSelect
          label={t('modulePanel.fields.serialMode')}
          anchorId="modules.serial.mode"
          value={serialMode}
          onChange={setSerialMode}
          disabled={disabled || !serialEnabled}
          options={serialModeOptions}
          description={t('modulePanel.fields.serialModeDesc')}
        />
        {SERIAL_MODES_UNIMPLEMENTED_BY_FIRMWARE.has(serialMode) ? (
          <p className="text-xs text-orange-300" role="note">
            {t('modulePanel.hints.serialLogModeUnsupported')}
          </p>
        ) : null}
        <ConfigToggle
          label={t('modulePanel.fields.serialOverrideConsole')}
          checked={serialOverrideConsole}
          onChange={setSerialOverrideConsole}
          disabled={disabled || !serialEnabled}
          description={t('modulePanel.fields.serialOverrideConsoleDesc')}
        />
      </ModuleSection>

      {/* ═══ External Notification Module ═══ */}
      <ModuleSection
        title={t('modulePanel.sectionExternalNotification')}
        anchorId="modules.externalNotification"
        {...moduleSectionProps('externalNotification')}
        onApply={() => {
          applyMeshtasticModule(
            t('modulePanel.sectionExternalNotification'),
            'externalNotification',
            extNotifCfg,
            {
              enabled: extEnabled,
              active: extActive,
              output: extOutput,
              outputBuzzer: extOutputBuzzer,
              outputVibra: extOutputVibra,
              outputMs: extOutputMs,
              nagTimeout: extNagTimeout,
              alertMessage: extAlertMessage,
              alertMessageBuzzer: extAlertMessageBuzzer,
              alertMessageVibra: extAlertMessageVibra,
              alertBell: extAlertBell,
              alertBellBuzzer: extAlertBellBuzzer,
              alertBellVibra: extAlertBellVibra,
              usePwm: extUsePwm,
              useI2sAsBuzzer: extUseI2sAsBuzzer,
            },
          );
        }}
        applying={applyingSection === 'externalNotification'}
        disabled={disabled}
      >
        <ConfigToggle
          label={t('modulePanel.fields.extNotifModuleEnabled')}
          checked={extEnabled}
          onChange={setExtEnabled}
          disabled={disabled}
          description={t('modulePanel.fields.extNotifModuleDesc')}
        />
        <ConfigToggle
          label={t('modulePanel.fields.activeHigh')}
          checked={extActive}
          onChange={setExtActive}
          disabled={disabled || !extEnabled}
          description={t('modulePanel.fields.activeHighDesc')}
        />
        <ConfigNumber
          label={t('modulePanel.fields.primaryOutputGpio')}
          value={extOutput}
          onChange={setExtOutput}
          disabled={disabled || !extEnabled}
          min={0}
          max={48}
          description={t('modulePanel.fields.primaryOutputGpioDesc')}
        />
        <ConfigNumber
          label={t('modulePanel.fields.buzzerGpio')}
          value={extOutputBuzzer}
          onChange={setExtOutputBuzzer}
          disabled={disabled || !extEnabled}
          min={0}
          max={48}
          description={t('modulePanel.fields.buzzerGpioDesc')}
        />
        <ConfigNumber
          label={t('modulePanel.fields.vibrationGpio')}
          value={extOutputVibra}
          onChange={setExtOutputVibra}
          disabled={disabled || !extEnabled}
          min={0}
          max={48}
          description={t('modulePanel.fields.vibrationGpioDesc')}
        />
        <ConfigNumber
          label={t('modulePanel.fields.outputDuration')}
          value={extOutputMs}
          onChange={setExtOutputMs}
          disabled={disabled || !extEnabled}
          min={0}
          max={32767}
          unit="ms"
          description={t('modulePanel.fields.outputDurationDesc')}
        />
        <ConfigNumber
          label={t('modulePanel.fields.nagTimeout')}
          value={extNagTimeout}
          onChange={setExtNagTimeout}
          disabled={disabled || !extEnabled}
          min={0}
          max={32767}
          unit={secondsUnit}
          description={t('modulePanel.fields.nagTimeoutDesc')}
        />
        <ConfigToggle
          label={t('modulePanel.fields.alertOnMessage')}
          checked={extAlertMessage}
          onChange={setExtAlertMessage}
          disabled={disabled || !extEnabled}
          description={t('modulePanel.fields.alertOnMessageDesc')}
        />
        <ConfigToggle
          label={t('modulePanel.fields.buzzerOnMessage')}
          checked={extAlertMessageBuzzer}
          onChange={setExtAlertMessageBuzzer}
          disabled={disabled || !extEnabled || !extAlertMessage}
          description={t('modulePanel.fields.buzzerOnMessageDesc')}
        />
        <ConfigToggle
          label={t('modulePanel.fields.vibrationOnMessage')}
          checked={extAlertMessageVibra}
          onChange={setExtAlertMessageVibra}
          disabled={disabled || !extEnabled || !extAlertMessage}
          description={t('modulePanel.fields.vibrationOnMessageDesc')}
        />
        <ConfigToggle
          label={t('modulePanel.fields.alertOnBell')}
          checked={extAlertBell}
          onChange={setExtAlertBell}
          disabled={disabled || !extEnabled}
          description={t('modulePanel.fields.alertOnBellDesc')}
        />
        <ConfigToggle
          label={t('modulePanel.fields.buzzerOnBell')}
          checked={extAlertBellBuzzer}
          onChange={setExtAlertBellBuzzer}
          disabled={disabled || !extEnabled || !extAlertBell}
          description={t('modulePanel.fields.buzzerOnBellDesc')}
        />
        <ConfigToggle
          label={t('modulePanel.fields.vibrationOnBell')}
          checked={extAlertBellVibra}
          onChange={setExtAlertBellVibra}
          disabled={disabled || !extEnabled || !extAlertBell}
          description={t('modulePanel.fields.vibrationOnBellDesc')}
        />
        <ConfigToggle
          label={t('modulePanel.fields.usePwmBuzzer')}
          checked={extUsePwm}
          onChange={setExtUsePwm}
          disabled={disabled || !extEnabled}
          description={t('modulePanel.fields.usePwmBuzzerDesc')}
        />
        <ConfigToggle
          label={t('modulePanel.fields.useI2sBuzzer')}
          checked={extUseI2sAsBuzzer}
          onChange={setExtUseI2sAsBuzzer}
          disabled={disabled || !extEnabled}
          description={t('modulePanel.fields.useI2sBuzzerDesc')}
        />
      </ModuleSection>

      {/* ═══ Store & Forward Module ═══ */}
      <ModuleSection
        title={t('modulePanel.sectionStoreForward')}
        anchorId="modules.storeForward"
        {...moduleSectionProps('storeForward')}
        onApply={() => {
          applyMeshtasticModule(t('modulePanel.sectionStoreForward'), 'storeForward', sfCfg, {
            enabled: sfEnabled,
            heartbeat: sfHeartbeat,
            records: sfNumRecords,
            historyReturnMax: sfHistoryMax,
            historyReturnWindow: sfHistoryWindow,
          });
        }}
        applying={applyingSection === 'storeForward'}
        disabled={disabled}
      >
        <ModuleStatus
          packets={storeForwardMessages}
          label={t('modulePanel.statusLabels.storeForward')}
        />
        <ConfigToggle
          label={t('modulePanel.fields.storeForwardEnabled')}
          checked={sfEnabled}
          onChange={setSfEnabled}
          disabled={disabled}
          description={t('modulePanel.fields.sfEnabledDesc')}
        />
        <ConfigToggle
          label={t('modulePanel.fields.sendHeartbeat')}
          checked={sfHeartbeat}
          onChange={setSfHeartbeat}
          disabled={disabled || !sfEnabled}
          description={t('modulePanel.fields.sfHeartbeatDesc')}
        />
        <ConfigNumber
          label={t('modulePanel.fields.maxStoredRecords')}
          value={sfNumRecords}
          onChange={setSfNumRecords}
          disabled={disabled || !sfEnabled}
          min={0}
          description={t('modulePanel.fields.sfNumRecordsDesc')}
        />
        <ConfigNumber
          label={t('modulePanel.fields.historyReturnMax')}
          value={sfHistoryMax}
          onChange={setSfHistoryMax}
          disabled={disabled || !sfEnabled}
          min={1}
          max={300}
          description={t('modulePanel.fields.historyReturnMaxDesc')}
        />
        <ConfigNumber
          label={t('modulePanel.fields.historyReturnWindow')}
          value={sfHistoryWindow}
          onChange={setSfHistoryWindow}
          disabled={disabled || !sfEnabled}
          min={0}
          unit={secondsUnit}
          description={t('modulePanel.fields.historyReturnWindowDesc')}
        />
      </ModuleSection>

      {/* ═══ Range Test Module ═══ */}
      <ModuleSection
        title={t('modulePanel.sectionRangeTest')}
        anchorId="modules.rangeTest"
        {...moduleSectionProps('rangeTest')}
        onApply={() => {
          applyMeshtasticModuleWithExtra(
            t('modulePanel.sectionRangeTest'),
            'rangeTest',
            rangeCfg,
            {
              enabled: rangeEnabled,
              sender: rangeSenderInterval,
              save: rangeSave,
            },
            rangeExtra,
          );
        }}
        applying={applyingSection === 'rangeTest'}
        disabled={disabled}
      >
        <ModuleStatus packets={rangeTestPackets} label={t('modulePanel.statusLabels.rangeTest')} />
        <ConfigToggle
          label={t('modulePanel.fields.rangeTestEnabled')}
          checked={rangeEnabled}
          onChange={setRangeEnabled}
          disabled={disabled}
        />
        <ConfigNumber
          label={t('modulePanel.fields.senderInterval')}
          value={rangeSenderInterval}
          onChange={setRangeSenderInterval}
          disabled={disabled || !rangeEnabled}
          min={0}
          max={3600}
          unit={secondsUnit}
          description={t('modulePanel.fields.senderIntervalDesc')}
        />
        <ConfigToggle
          label={t('modulePanel.fields.saveResultsToFile')}
          checked={rangeSave}
          onChange={setRangeSave}
          disabled={disabled || !rangeEnabled}
          description={t('modulePanel.fields.saveResultsToFileDesc')}
        />
        <MeshtasticExtraConfigField
          spec={RANGE_TEST_EXTRA_FIELDS.clearOnReboot}
          state={rangeExtra}
          disabled={disabled || !rangeEnabled || !rangeSave}
        />
      </ModuleSection>

      {/* ═══ Telemetry Module ═══ */}
      {'telemetry' in moduleConfigs && (
        <ModuleSection
          title={t('modulePanel.sectionTelemetryModule')}
          anchorId="modules.telemetry"
          {...moduleSectionProps('telemetry')}
          onApply={() => {
            applyMeshtasticModuleWithExtra(
              t('modulePanel.sectionTelemetryModule'),
              'telemetry',
              telCfg,
              {
                deviceTelemetryEnabled: telDeviceTelemetryEnabled,
                deviceUpdateInterval: telDeviceInterval,
                environmentMeasurementEnabled: telEnvEnabled,
                environmentUpdateInterval: telEnvInterval,
                environmentScreenEnabled: telEnvScreenEnabled,
                environmentDisplayFahrenheit: telEnvFahrenheit,
                airQualityEnabled: telAirQualityEnabled,
                airQualityInterval: telAirQualityInterval,
                powerMeasurementEnabled: telPowerEnabled,
                powerUpdateInterval: telPowerInterval,
                powerScreenEnabled: telPowerScreenEnabled,
              },
              telemetryExtra,
            );
          }}
          applying={applyingSection === 'telemetry'}
          disabled={disabled}
        >
          <ConfigToggle
            label={t('modulePanel.fields.telDeviceTelemetryEnabled')}
            checked={telDeviceTelemetryEnabled}
            onChange={setTelDeviceTelemetryEnabled}
            disabled={disabled}
            description={t('modulePanel.fields.telDeviceTelemetryEnabledDesc')}
          />
          <ConfigNumber
            label={t('modulePanel.fields.telDeviceInterval')}
            anchorId="modules.telemetry.deviceInterval"
            value={telDeviceInterval}
            onChange={setTelDeviceInterval}
            disabled={disabled || !telDeviceTelemetryEnabled}
            min={0}
            max={86400}
            unit={t('radioPanel.secondsUnit')}
            description={t('modulePanel.telemetryDeviceMetricsDescription')}
            tooltip={t('modulePanel.telemetryDeviceMetricsTooltip')}
          />
          <ConfigToggle
            label={t('modulePanel.fields.telEnvEnabled')}
            anchorId="modules.telemetry.environment"
            checked={telEnvEnabled}
            onChange={setTelEnvEnabled}
            disabled={disabled}
            description={t('modulePanel.fields.telEnvEnabledDesc')}
          />
          <ConfigNumber
            label={t('modulePanel.fields.telEnvInterval')}
            value={telEnvInterval}
            onChange={setTelEnvInterval}
            disabled={disabled || !telEnvEnabled}
            min={0}
            max={86400}
            unit={secondsUnit}
            description={t('modulePanel.fields.telEnvIntervalDesc')}
          />
          <ConfigToggle
            label={t('modulePanel.fields.telEnvScreenEnabled')}
            checked={telEnvScreenEnabled}
            onChange={setTelEnvScreenEnabled}
            disabled={disabled || !telEnvEnabled}
            description={t('modulePanel.fields.telEnvScreenEnabledDesc')}
          />
          <ConfigToggle
            label={t('modulePanel.fields.telEnvFahrenheit')}
            checked={telEnvFahrenheit}
            onChange={(v) => {
              setTelEnvFahrenheit(v);
              useDisplayUnitsStore.getState().setTemperature(v ? 'f' : 'c');
            }}
            disabled={disabled || !telEnvEnabled}
            description={t('modulePanel.fields.telEnvFahrenheitDesc')}
          />
          <ConfigToggle
            label={t('modulePanel.fields.telAirQualityEnabled')}
            checked={telAirQualityEnabled}
            onChange={setTelAirQualityEnabled}
            disabled={disabled}
            description={t('modulePanel.fields.telAirQualityEnabledDesc')}
          />
          <ConfigNumber
            label={t('modulePanel.fields.telAirQualityInterval')}
            value={telAirQualityInterval}
            onChange={setTelAirQualityInterval}
            disabled={disabled || !telAirQualityEnabled}
            min={0}
            max={86400}
            unit={secondsUnit}
            description={t('modulePanel.fields.telAirQualityIntervalDesc')}
          />
          <ConfigToggle
            label={t('modulePanel.fields.telPowerEnabled')}
            checked={telPowerEnabled}
            onChange={setTelPowerEnabled}
            disabled={disabled}
            description={t('modulePanel.fields.telPowerEnabledDesc')}
          />
          <ConfigNumber
            label={t('modulePanel.fields.telPowerInterval')}
            value={telPowerInterval}
            onChange={setTelPowerInterval}
            disabled={disabled || !telPowerEnabled}
            min={0}
            max={86400}
            unit={secondsUnit}
            description={t('modulePanel.fields.telPowerIntervalDesc')}
          />
          <ConfigToggle
            label={t('modulePanel.fields.telPowerScreenEnabled')}
            checked={telPowerScreenEnabled}
            onChange={setTelPowerScreenEnabled}
            disabled={disabled || !telPowerEnabled}
            description={t('modulePanel.fields.telPowerScreenEnabledDesc')}
          />
          <MeshtasticExtraConfigField
            spec={TELEMETRY_EXTRA_FIELDS.airQualityScreenEnabled}
            state={telemetryExtra}
            disabled={disabled || !telAirQualityEnabled}
          />
          <MeshtasticExtraConfigField
            spec={TELEMETRY_EXTRA_FIELDS.healthMeasurementEnabled}
            state={telemetryExtra}
            disabled={disabled}
          />
          <MeshtasticExtraConfigField
            spec={TELEMETRY_EXTRA_FIELDS.healthUpdateInterval}
            state={telemetryExtra}
            disabled={disabled || telemetryExtra.values.healthMeasurementEnabled !== true}
          />
          <MeshtasticExtraConfigField
            spec={TELEMETRY_EXTRA_FIELDS.healthScreenEnabled}
            state={telemetryExtra}
            disabled={disabled || telemetryExtra.values.healthMeasurementEnabled !== true}
          />
        </ModuleSection>
      )}

      {/* ═══ Canned Messages ═══ */}
      <ModuleSection
        title={t('modulePanel.sectionCannedMessages')}
        anchorId="modules.cannedMessages"
        {...moduleSectionProps('cannedMessage')}
        onApply={async () => {
          const applyGen = ++applyGenerationRef.current;
          setApplyingSection('cannedMessage');
          const stillCurrent = () => applyGen === applyGenerationRef.current;
          try {
            const lines = cannedText
              .split('\n')
              .map((l) => l.trim())
              .filter(Boolean);
            await withMeshtasticConfigApplyTimeout(onSetCannedMessages(lines));
            if (!stillCurrent()) return;
            await withMeshtasticConfigApplyTimeout(
              onSetModuleConfig({
                payloadVariant: {
                  case: 'cannedMessage',
                  value: mergeMeshtasticConfigApplyValue(liveConfigs.cannedMessage, {
                    enabled: cannedEnabled,
                    rotary1Enabled: cannedRotary1Enabled,
                    inputbrokerPinA: cannedPinA,
                    inputbrokerPinB: cannedPinB,
                    inputbrokerPinPress: cannedPinPress,
                    inputbrokerEventCw: cannedEventCw,
                    inputbrokerEventCcw: cannedEventCcw,
                    inputbrokerEventPress: cannedEventPress,
                    updown1Enabled: cannedUpdown1Enabled,
                    allowInputSource: cannedAllowInputSource,
                    sendBell: cannedSendBell,
                  }),
                },
              }),
            );
            if (!stillCurrent()) return;
            await withMeshtasticConfigApplyTimeout(onCommit());
            if (!stillCurrent()) return;
            addToast(t('modulePanel.cannedMessagesApplied'), 'success');
          } catch (err) {
            if (!stillCurrent()) return;
            console.warn('mcL0469 [ModulePanel] canned messages failed ' + errLikeToLogString(err));
            addToast(
              t('modulePanel.failed', {
                message: isMeshtasticConfigApplyTimeout(err)
                  ? t('modulePanel.errors.timeout')
                  : formatMeshtasticModuleApplyError(err, t),
              }),
              'error',
            );
          } finally {
            if (stillCurrent()) {
              setApplyingSection(null);
            }
          }
        }}
        applying={applyingSection === 'cannedMessage'}
        disabled={disabled || remoteTarget}
      >
        <ConfigToggle
          label={t('modulePanel.fields.cannedMessagesEnabled')}
          checked={cannedEnabled}
          onChange={setCannedEnabled}
          disabled={disabled}
        />
        <ConfigToggle
          label={t('modulePanel.fields.cannedRotary1Enabled')}
          checked={cannedRotary1Enabled}
          onChange={setCannedRotary1Enabled}
          disabled={disabled}
          description={t('modulePanel.fields.cannedRotary1EnabledDesc')}
        />
        <ConfigNumber
          label={t('modulePanel.fields.cannedPinA')}
          value={cannedPinA}
          onChange={setCannedPinA}
          disabled={disabled || !cannedRotary1Enabled}
          min={0}
          description={t('modulePanel.fields.cannedPinADesc')}
        />
        <ConfigNumber
          label={t('modulePanel.fields.cannedPinB')}
          value={cannedPinB}
          onChange={setCannedPinB}
          disabled={disabled || !cannedRotary1Enabled}
          min={0}
          description={t('modulePanel.fields.cannedPinBDesc')}
        />
        <ConfigNumber
          label={t('modulePanel.fields.cannedPinPress')}
          value={cannedPinPress}
          onChange={setCannedPinPress}
          disabled={disabled || !cannedRotary1Enabled}
          min={0}
          description={t('modulePanel.fields.cannedPinPressDesc')}
        />
        <ConfigSelect
          label={t('modulePanel.fields.cannedEventCw')}
          value={cannedEventCw}
          onChange={setCannedEventCw}
          disabled={disabled || !cannedRotary1Enabled}
          options={inputEventOptions}
          description={t('modulePanel.fields.cannedEventCwDesc')}
        />
        <ConfigSelect
          label={t('modulePanel.fields.cannedEventCcw')}
          value={cannedEventCcw}
          onChange={setCannedEventCcw}
          disabled={disabled || !cannedRotary1Enabled}
          options={inputEventOptions}
          description={t('modulePanel.fields.cannedEventCcwDesc')}
        />
        <ConfigSelect
          label={t('modulePanel.fields.cannedEventPress')}
          value={cannedEventPress}
          onChange={setCannedEventPress}
          disabled={disabled || !cannedRotary1Enabled}
          options={inputEventOptions}
          description={t('modulePanel.fields.cannedEventPressDesc')}
        />
        <ConfigToggle
          label={t('modulePanel.fields.cannedUpdown1Enabled')}
          checked={cannedUpdown1Enabled}
          onChange={setCannedUpdown1Enabled}
          disabled={disabled}
          description={t('modulePanel.fields.cannedUpdown1EnabledDesc')}
        />
        <ConfigText
          label={t('modulePanel.fields.cannedAllowInputSource')}
          value={cannedAllowInputSource}
          onChange={setCannedAllowInputSource}
          disabled={disabled}
          description={t('modulePanel.fields.cannedAllowInputSourceDesc')}
        />
        <ConfigToggle
          label={t('modulePanel.fields.cannedSendBell')}
          checked={cannedSendBell}
          onChange={setCannedSendBell}
          disabled={disabled}
          description={t('modulePanel.fields.cannedSendBellDesc')}
        />
        <div data-setting-anchor="modules.cannedMessages.messages" className="space-y-1">
          <label htmlFor="module-canned-messages" className="text-muted text-sm">
            {t('modulePanel.fields.messagesOnePerLine')}
          </label>
          <textarea
            id="module-canned-messages"
            value={cannedText}
            onChange={(e) => {
              setCannedText(e.target.value);
            }}
            disabled={disabled || !cannedEnabled}
            rows={6}
            placeholder={t('modulePanel.fields.cannedMessagesPlaceholder')}
            spellCheck={false}
            className={`${TEXTAREA_BOX_SM_CLASS} w-full resize-y font-mono`}
          />
          <p className="text-muted text-xs">{t('modulePanel.fields.cannedMessagesHint')}</p>
        </div>
      </ModuleSection>

      {/* ═══ Neighbor Info Module ═══ */}
      <ModuleSection
        title={t('modulePanel.sectionNeighborInfo')}
        anchorId="modules.neighborInfo"
        {...moduleSectionProps('neighborInfo')}
        onApply={() => {
          applyMeshtasticModule(
            t('modulePanel.sectionNeighborInfo'),
            'neighborInfo',
            neighborInfoCfg,
            {
              enabled: neighborInfoEnabled,
              updateInterval: neighborInfoUpdateInterval,
              transmitOverLora: neighborInfoTransmitOverLora,
            },
          );
        }}
        applying={applyingSection === 'neighborInfo'}
        disabled={disabled}
      >
        <ConfigToggle
          label={t('modulePanel.fields.neighborInfoEnabled')}
          checked={neighborInfoEnabled}
          onChange={setNeighborInfoEnabled}
          disabled={disabled}
          description={t('modulePanel.fields.neighborInfoEnabledDesc')}
        />
        <ConfigNumber
          label={t('modulePanel.fields.neighborInfoUpdateInterval')}
          value={neighborInfoUpdateInterval}
          onChange={setNeighborInfoUpdateInterval}
          disabled={disabled || !neighborInfoEnabled}
          min={0}
          unit={secondsUnit}
          description={t('modulePanel.fields.neighborInfoUpdateIntervalDesc')}
        />
        <ConfigToggle
          label={t('modulePanel.fields.neighborInfoTransmitOverLora')}
          checked={neighborInfoTransmitOverLora}
          onChange={setNeighborInfoTransmitOverLora}
          disabled={disabled || !neighborInfoEnabled}
          description={t('modulePanel.fields.neighborInfoTransmitOverLoraDesc')}
        />
      </ModuleSection>

      {/* ═══ Ambient Lighting Module ═══ */}
      <ModuleSection
        title={t('modulePanel.sectionAmbientLighting')}
        anchorId="modules.ambientLighting"
        {...moduleSectionProps('ambientLighting')}
        onApply={() => {
          applyMeshtasticModule(
            t('modulePanel.sectionAmbientLighting'),
            'ambientLighting',
            ambientCfg,
            {
              ledState: ambientLedState,
              red: ambientRed,
              green: ambientGreen,
              blue: ambientBlue,
              current: ambientCurrent,
            },
          );
        }}
        applying={applyingSection === 'ambientLighting'}
        disabled={disabled}
      >
        <ConfigToggle
          label={t('modulePanel.fields.ledEnabled')}
          checked={ambientLedState}
          onChange={setAmbientLedState}
          disabled={disabled}
          description={t('modulePanel.fields.ledEnabledDesc')}
        />
        <div className="space-y-1">
          <label htmlFor="module-ambient-color" className="text-muted text-sm">
            {t('modulePanel.fields.color')}
          </label>
          <div className="flex items-center gap-3">
            <input
              id="module-ambient-color"
              type="color"
              value={ambientHex}
              onChange={(e) => {
                handleAmbientColorChange(e.target.value);
              }}
              disabled={disabled || !ambientLedState}
              className="bg-secondary-dark border-ink-600 h-9 w-16 cursor-pointer rounded border p-0.5 disabled:opacity-50"
            />
            <span className="text-ink-400 font-mono text-sm">{ambientHex.toUpperCase()}</span>
            <span className="text-muted text-xs">
              {t('modulePanel.ambientColors.rgbComponents', {
                red: ambientRed,
                green: ambientGreen,
                blue: ambientBlue,
              })}
            </span>
          </div>
        </div>
        <div className="space-y-1">
          <label htmlFor="module-ambient-current" className="text-muted text-sm">
            {t('modulePanel.fields.brightnessCurrent', { value: ambientCurrent })}
          </label>
          <input
            id="module-ambient-current"
            type="range"
            min={0}
            max={31}
            value={ambientCurrent}
            onChange={(e) => {
              setAmbientCurrent(Number(e.target.value));
            }}
            disabled={disabled || !ambientLedState}
            className="accent-brand-green w-full disabled:opacity-50"
          />
          <p className="text-muted text-xs">{t('modulePanel.fields.brightnessHint')}</p>
        </div>
      </ModuleSection>

      {/* ═══ Detection Sensor Module ═══ */}
      <ModuleSection
        title={t('modulePanel.sectionDetectionSensor')}
        anchorId="modules.detectionSensor"
        {...moduleSectionProps('detectionSensor')}
        onApply={() => {
          applyMeshtasticModuleWithExtra(
            t('modulePanel.sectionDetectionSensor'),
            'detectionSensor',
            detectCfg,
            {
              enabled: detectEnabled,
              name: detectName,
              minimumBroadcastSecs: detectMinBroadcast,
              stateBroadcastSecs: detectStateBroadcast,
            },
            detectionExtra,
          );
        }}
        applying={applyingSection === 'detectionSensor'}
        disabled={disabled}
      >
        <ConfigToggle
          label={t('modulePanel.fields.detectionSensorEnabled')}
          checked={detectEnabled}
          onChange={setDetectEnabled}
          disabled={disabled}
          description={t('modulePanel.fields.detectionSensorDesc')}
        />
        <ConfigText
          label={t('modulePanel.fields.sensorName')}
          value={detectName}
          onChange={setDetectName}
          disabled={disabled || !detectEnabled}
          description={t('modulePanel.fields.sensorNameDesc')}
        />
        <ConfigNumber
          label={t('modulePanel.fields.minBroadcastInterval')}
          value={detectMinBroadcast}
          onChange={setDetectMinBroadcast}
          disabled={disabled || !detectEnabled}
          min={0}
          unit={secondsUnit}
          description={t('modulePanel.fields.minBroadcastIntervalDesc')}
        />
        <ConfigNumber
          label={t('modulePanel.fields.stateBroadcastInterval')}
          value={detectStateBroadcast}
          onChange={setDetectStateBroadcast}
          disabled={disabled || !detectEnabled}
          min={0}
          unit={secondsUnit}
          description={t('modulePanel.fields.stateBroadcastIntervalDesc')}
        />
        <MeshtasticExtraConfigField
          spec={DETECTION_SENSOR_EXTRA_FIELDS.detectionTriggerType}
          state={detectionExtra}
          disabled={disabled || !detectEnabled}
        />
        <MeshtasticAdvancedHardwareGroup>
          <MeshtasticExtraConfigField
            spec={DETECTION_SENSOR_EXTRA_FIELDS.monitorPin}
            state={detectionExtra}
            disabled={disabled || !detectEnabled}
          />
          <MeshtasticExtraConfigField
            spec={DETECTION_SENSOR_EXTRA_FIELDS.usePullup}
            state={detectionExtra}
            disabled={disabled || !detectEnabled}
          />
        </MeshtasticAdvancedHardwareGroup>
      </ModuleSection>

      {/* ═══ Pax Counter Module ═══ */}
      {'paxcounter' in moduleConfigs && (
        <ModuleSection
          title={t('modulePanel.sectionPaxCounter')}
          anchorId="modules.paxCounter"
          {...moduleSectionProps('paxcounter')}
          onApply={() => {
            applyMeshtasticModuleWithExtra(
              t('modulePanel.sectionPaxCounter'),
              'paxcounter',
              paxCfg,
              {
                enabled: paxEnabled,
                paxcounterUpdateInterval: paxInterval,
              },
              paxExtra,
            );
          }}
          applying={applyingSection === 'paxcounter'}
          disabled={disabled}
        >
          <ConfigToggle
            label={t('modulePanel.fields.paxCounterEnabled')}
            checked={paxEnabled}
            onChange={setPaxEnabled}
            disabled={disabled}
            description={t('modulePanel.fields.paxCounterEnabledDesc')}
          />
          <ConfigNumber
            label={t('modulePanel.fields.paxUpdateInterval')}
            value={paxInterval}
            onChange={setPaxInterval}
            disabled={disabled || !paxEnabled}
            min={0}
            unit={secondsUnit}
            description={t('modulePanel.fields.paxUpdateIntervalDesc')}
          />
          <MeshtasticExtraConfigField
            spec={PAXCOUNTER_EXTRA_FIELDS.wifiThreshold}
            state={paxExtra}
            disabled={disabled || !paxEnabled}
          />
          <MeshtasticExtraConfigField
            spec={PAXCOUNTER_EXTRA_FIELDS.bleThreshold}
            state={paxExtra}
            disabled={disabled || !paxEnabled}
          />
        </ModuleSection>
      )}

      {/* ═══ Remote Hardware Module ═══ */}
      {'remoteHardware' in moduleConfigs && (
        <ModuleSection
          title={t('modulePanel.sectionRemoteHardware')}
          anchorId="modules.remoteHardware"
          {...moduleSectionProps('remoteHardware')}
          onApply={() => {
            applyMeshtasticModule(
              t('modulePanel.sectionRemoteHardware'),
              'remoteHardware',
              remoteHardwareCfg,
              {
                enabled: remoteHardwareEnabled,
                allowUndefinedPinAccess: remoteHardwareEnabled && remoteHardwareAllowUndefinedPins,
              },
            );
          }}
          applying={applyingSection === 'remoteHardware'}
          disabled={disabled}
        >
          {remoteHardwareMessages != null && (
            <ModuleStatus
              packets={remoteHardwareMessages}
              label={t('modulePanel.statusLabels.gpio')}
            />
          )}
          <ConfigToggle
            label={t('modulePanel.fields.remoteHardwareEnabled')}
            checked={remoteHardwareEnabled}
            onChange={(enabled) => {
              if (enabled && !remoteHardwareEnabled) {
                setRhPendingConfirm('enable');
                return;
              }
              setRemoteHardwareEnabled(enabled);
              if (!enabled) setRemoteHardwareAllowUndefinedPins(false);
            }}
            disabled={disabled}
            description={t('modulePanel.fields.remoteHardwareEnabledDesc')}
          />
          <ConfigToggle
            label={t('modulePanel.fields.remoteHardwareAllowUndefinedPins')}
            checked={remoteHardwareAllowUndefinedPins}
            onChange={(allow) => {
              if (allow && !remoteHardwareAllowUndefinedPins) {
                setRhPendingConfirm('undefinedPins');
                return;
              }
              setRemoteHardwareAllowUndefinedPins(allow);
            }}
            disabled={disabled || !remoteHardwareEnabled}
            description={t('modulePanel.fields.remoteHardwareAllowUndefinedPinsDesc')}
          />
          <p className="text-muted text-xs">{t('modulePanel.fields.remoteHardwareHint')}</p>
          <div className="space-y-1">
            <p className="text-muted text-sm">{t('meshtasticExtraConfig.availablePins')}</p>
            {remoteHardwarePins.length === 0 ? (
              <p className="text-muted text-xs">{t('meshtasticExtraConfig.availablePinsNone')}</p>
            ) : (
              <ul
                aria-label={t('meshtasticExtraConfig.availablePins')}
                className="text-ink-300 space-y-0.5 text-xs"
              >
                {remoteHardwarePins.map((pin) => (
                  <li key={pin.gpioPin}>
                    {t('meshtasticExtraConfig.availablePinRow', {
                      pin: pin.gpioPin,
                      name: pin.name || '—',
                      type: remoteHardwarePinTypeLabel(pin.type, t),
                    })}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </ModuleSection>
      )}

      {/* ═══ Traffic Management Module ═══ */}
      {'trafficManagement' in moduleConfigs && (
        <ModuleSection
          title={t('modulePanel.sectionTrafficManagement')}
          anchorId="modules.trafficManagement"
          {...moduleSectionProps('trafficManagement')}
          onApply={() => {
            applyMeshtasticModule(
              t('modulePanel.sectionTrafficManagement'),
              'trafficManagement',
              trafficMgmtCfg,
              {
                enabled: tmEnabled,
                positionDedupEnabled: tmPositionDedupEnabled,
                positionPrecisionBits: tmPositionPrecisionBits,
                positionMinIntervalSecs: tmPositionMinIntervalSecs,
                nodeinfoDirectResponse: tmNodeinfoDirectResponse,
                nodeinfoDirectResponseMaxHops: tmNodeinfoDirectResponseMaxHops,
                rateLimitEnabled: tmRateLimitEnabled,
                rateLimitWindowSecs: tmRateLimitWindowSecs,
                rateLimitMaxPackets: tmRateLimitMaxPackets,
                dropUnknownEnabled: tmDropUnknownEnabled,
                unknownPacketThreshold: tmUnknownPacketThreshold,
                exhaustHopTelemetry: tmExhaustHopTelemetry,
                exhaustHopPosition: tmExhaustHopPosition,
                routerPreserveHops: tmRouterPreserveHops,
              },
            );
          }}
          applying={applyingSection === 'trafficManagement'}
          disabled={disabled}
        >
          <ConfigToggle
            label={t('modulePanel.fields.tmEnabled')}
            checked={tmEnabled}
            onChange={setTmEnabled}
            disabled={disabled}
            description={t('modulePanel.fields.tmEnabledDesc')}
          />
          <ConfigToggle
            label={t('modulePanel.fields.tmPositionDedupEnabled')}
            checked={tmPositionDedupEnabled}
            onChange={setTmPositionDedupEnabled}
            disabled={disabled || !tmEnabled}
            description={t('modulePanel.fields.tmPositionDedupEnabledDesc')}
          />
          <ConfigNumber
            label={t('modulePanel.fields.tmPositionPrecisionBits')}
            value={tmPositionPrecisionBits}
            onChange={setTmPositionPrecisionBits}
            disabled={disabled || !tmEnabled || !tmPositionDedupEnabled}
            min={0}
            max={32}
            description={t('modulePanel.fields.tmPositionPrecisionBitsDesc')}
          />
          <ConfigNumber
            label={t('modulePanel.fields.tmPositionMinIntervalSecs')}
            value={tmPositionMinIntervalSecs}
            onChange={setTmPositionMinIntervalSecs}
            disabled={disabled || !tmEnabled}
            min={0}
            unit={secondsUnit}
            description={t('modulePanel.fields.tmPositionMinIntervalSecsDesc')}
          />
          <ConfigToggle
            label={t('modulePanel.fields.tmNodeinfoDirectResponse')}
            checked={tmNodeinfoDirectResponse}
            onChange={setTmNodeinfoDirectResponse}
            disabled={disabled || !tmEnabled}
            description={t('modulePanel.fields.tmNodeinfoDirectResponseDesc')}
          />
          <ConfigNumber
            label={t('modulePanel.fields.tmNodeinfoDirectResponseMaxHops')}
            value={tmNodeinfoDirectResponseMaxHops}
            onChange={setTmNodeinfoDirectResponseMaxHops}
            disabled={disabled || !tmEnabled || !tmNodeinfoDirectResponse}
            min={0}
            description={t('modulePanel.fields.tmNodeinfoDirectResponseMaxHopsDesc')}
          />
          <ConfigToggle
            label={t('modulePanel.fields.tmRateLimitEnabled')}
            anchorId="modules.trafficManagement.rateLimit"
            checked={tmRateLimitEnabled}
            onChange={setTmRateLimitEnabled}
            disabled={disabled || !tmEnabled}
            description={t('modulePanel.fields.tmRateLimitEnabledDesc')}
          />
          <ConfigNumber
            label={t('modulePanel.fields.tmRateLimitWindowSecs')}
            value={tmRateLimitWindowSecs}
            onChange={setTmRateLimitWindowSecs}
            disabled={disabled || !tmEnabled || !tmRateLimitEnabled}
            min={0}
            unit={secondsUnit}
            description={t('modulePanel.fields.tmRateLimitWindowSecsDesc')}
          />
          <ConfigNumber
            label={t('modulePanel.fields.tmRateLimitMaxPackets')}
            value={tmRateLimitMaxPackets}
            onChange={setTmRateLimitMaxPackets}
            disabled={disabled || !tmEnabled || !tmRateLimitEnabled}
            min={0}
            description={t('modulePanel.fields.tmRateLimitMaxPacketsDesc')}
          />
          <ConfigToggle
            label={t('modulePanel.fields.tmDropUnknownEnabled')}
            checked={tmDropUnknownEnabled}
            onChange={setTmDropUnknownEnabled}
            disabled={disabled || !tmEnabled}
            description={t('modulePanel.fields.tmDropUnknownEnabledDesc')}
          />
          <ConfigNumber
            label={t('modulePanel.fields.tmUnknownPacketThreshold')}
            value={tmUnknownPacketThreshold}
            onChange={setTmUnknownPacketThreshold}
            disabled={disabled || !tmEnabled || !tmDropUnknownEnabled}
            min={0}
            description={t('modulePanel.fields.tmUnknownPacketThresholdDesc')}
          />
          <ConfigToggle
            label={t('modulePanel.fields.tmExhaustHopTelemetry')}
            checked={tmExhaustHopTelemetry}
            onChange={setTmExhaustHopTelemetry}
            disabled={disabled || !tmEnabled}
            description={t('modulePanel.fields.tmExhaustHopTelemetryDesc')}
          />
          <ConfigToggle
            label={t('modulePanel.fields.tmExhaustHopPosition')}
            checked={tmExhaustHopPosition}
            onChange={setTmExhaustHopPosition}
            disabled={disabled || !tmEnabled}
            description={t('modulePanel.fields.tmExhaustHopPositionDesc')}
          />
          <ConfigToggle
            label={t('modulePanel.fields.tmRouterPreserveHops')}
            checked={tmRouterPreserveHops}
            onChange={setTmRouterPreserveHops}
            disabled={disabled || !tmEnabled}
            description={t('modulePanel.fields.tmRouterPreserveHopsDesc')}
          />
        </ModuleSection>
      )}

      {/* ═══ TAK Module ═══ */}
      {'tak' in moduleConfigs && (
        <ModuleSection
          title={t('modulePanel.sectionTak')}
          anchorId="modules.tak"
          {...moduleSectionProps('tak')}
          onApply={() => {
            applyMeshtasticModule(t('modulePanel.sectionTak'), 'tak', takCfg, {
              team: takTeam,
              role: takRole,
            });
          }}
          applying={applyingSection === 'tak'}
          disabled={disabled}
        >
          <ConfigSelect
            label={t('modulePanel.fields.takTeam')}
            value={takTeam}
            onChange={setTakTeam}
            disabled={disabled}
            description={t('modulePanel.fields.takTeamDesc')}
            options={takTeamColorOptions}
          />
          <ConfigSelect
            label={t('modulePanel.fields.takRole')}
            value={takRole}
            onChange={setTakRole}
            disabled={disabled}
            description={t('modulePanel.fields.takRoleDesc')}
            options={takTeamRoleOptions}
          />
        </ModuleSection>
      )}

      {/* ═══ Status Message Module ═══ */}
      {'statusmessage' in moduleConfigs && (
        <ModuleSection
          title={t('modulePanel.sectionStatusMessage')}
          anchorId="modules.statusMessage"
          {...moduleSectionProps('statusmessage')}
          onApply={() => {
            applyMeshtasticModule(
              t('modulePanel.sectionStatusMessage'),
              'statusmessage',
              statusMsgCfg,
              { nodeStatus: nodeStatusText.trim() },
            );
          }}
          applying={applyingSection === 'statusmessage'}
          disabled={disabled}
        >
          <ConfigText
            label={t('modulePanel.fields.nodeStatus')}
            value={nodeStatusText}
            onChange={setNodeStatusText}
            disabled={disabled}
            description={t('modulePanel.fields.nodeStatusDesc')}
          />
        </ModuleSection>
      )}

      {/* ═══ Mesh Beacon Module ═══ */}
      {'meshBeacon' in moduleConfigs && (
        <MeshBeaconModuleSection
          moduleConfig={moduleConfigs.meshBeacon}
          channelConfigs={channelConfigs}
          {...moduleSectionProps('meshBeacon')}
          onApply={(label, slice, overrides) => {
            applyMeshtasticModule(label, 'meshBeacon', slice, overrides);
          }}
          applying={applyingSection === 'meshBeacon'}
          disabled={disabled}
        >
          {meshBeacons && onSetChannel && onSetConfig && (
            <MeshBeaconHeardList
              beacons={meshBeacons}
              getNodeName={getNodeName ?? ((n) => `!${n.toString(16).padStart(8, '0')}`)}
              channelConfigs={channelConfigs}
              loraConfig={loraConfig ? meshtasticConfigSlice(loraConfig) : null}
              disabled={disabled}
              canJoin={!remoteTarget}
              onJoinChannel={async (slot, offer) => {
                await onSetChannel({
                  index: slot,
                  role: MESHTASTIC_CHANNEL_ROLE_SECONDARY,
                  settings: {
                    name: offer.name,
                    psk: offer.psk,
                    uplinkEnabled: false,
                    downlinkEnabled: false,
                    positionPrecision: 0,
                  },
                });
                await onCommit();
              }}
              onApplyLora={async (overrides) => {
                await onSetConfig({
                  payloadVariant: {
                    case: 'lora',
                    value: mergeMeshtasticConfigApplyValue(loraConfig, overrides),
                  },
                });
                await onCommit();
              }}
            />
          )}
        </MeshBeaconModuleSection>
      )}

      {/* ═══ IP Tunnel ═══ */}
      {'audio' in moduleConfigs && (
        <ModuleSection
          title={t('modulePanel.sectionAudio')}
          anchorId="modules.audio"
          {...moduleSectionProps('audio')}
          onApply={() => {
            applyMeshtasticModuleWithExtra(
              t('modulePanel.sectionAudio'),
              'audio',
              moduleConfigs.audio,
              {},
              audioExtra,
            );
          }}
          applying={applyingSection === 'audio'}
          disabled={disabled}
        >
          {!remoteTarget && audioMessages != null && (
            <ModuleStatus packets={audioMessages} label={t('modulePanel.statusLabels.audio')} />
          )}
          <MeshtasticExtraConfigField
            spec={AUDIO_MODULE_FIELDS.codec2Enabled}
            state={audioExtra}
            disabled={disabled}
          />
          <MeshtasticExtraConfigField
            spec={AUDIO_MODULE_FIELDS.bitrate}
            state={audioExtra}
            disabled={disabled || audioExtra.values.codec2Enabled !== true}
          />
          <MeshtasticAdvancedHardwareGroup>
            <MeshtasticExtraConfigField
              spec={AUDIO_MODULE_FIELDS.pttPin}
              state={audioExtra}
              disabled={disabled}
            />
            <MeshtasticExtraConfigField
              spec={AUDIO_MODULE_FIELDS.i2sWs}
              state={audioExtra}
              disabled={disabled}
            />
            <MeshtasticExtraConfigField
              spec={AUDIO_MODULE_FIELDS.i2sSd}
              state={audioExtra}
              disabled={disabled}
            />
            <MeshtasticExtraConfigField
              spec={AUDIO_MODULE_FIELDS.i2sDin}
              state={audioExtra}
              disabled={disabled}
            />
            <MeshtasticExtraConfigField
              spec={AUDIO_MODULE_FIELDS.i2sSck}
              state={audioExtra}
              disabled={disabled}
            />
          </MeshtasticAdvancedHardwareGroup>
        </ModuleSection>
      )}

      {!('audio' in moduleConfigs) && !remoteTarget && hasAudio && audioMessages != null && (
        <StatusOnlySection title={t('modulePanel.sectionAudio')}>
          <ModuleStatus packets={audioMessages} label={t('modulePanel.statusLabels.audio')} />
        </StatusOnlySection>
      )}

      {!remoteTarget &&
        (simulatorPackets != null || privateMessages != null || pingResponses != null) && (
          <StatusOnlySection title={t('modulePanel.sectionDebugModules')}>
            {simulatorPackets != null && (
              <ModuleStatus
                packets={simulatorPackets}
                label={t('modulePanel.debugSimulatorPackets')}
              />
            )}
            {privateMessages != null && (
              <ModuleStatus
                packets={privateMessages}
                label={t('modulePanel.debugPrivateAppMessages')}
              />
            )}
            {pingResponses != null && pingResponses.size > 0 && (
              <ModuleStatus
                packets={
                  new Map(
                    Array.from(pingResponses.entries()).map(([nodeId, pkt]) => [nodeId, [pkt]]),
                  )
                }
                label={t('modulePanel.debugPingResponses')}
              />
            )}
          </StatusOnlySection>
        )}

      {!remoteTarget && ipTunnelMessages != null && (
        <StatusOnlySection title={t('modulePanel.sectionIpTunnel')}>
          <ModuleStatus packets={ipTunnelMessages} label={t('modulePanel.statusLabels.ipTunnel')} />
          <p className="text-muted text-xs">{t('modulePanel.fields.ipTunnelHint')}</p>
        </StatusOnlySection>
      )}

      {/* ═══ RTTTL Ringtone ═══ */}
      {onSetRingtone && (
        <ModuleSection
          title={t('modulePanel.sectionRtttlRingtone')}
          anchorId="modules.rtttlRingtone"
          onApply={async () => {
            if (ringtoneText.length > 0 && !isValidRtttl(ringtoneText)) {
              addToast(t('modulePanel.fields.invalidRtttl'), 'error');
              return;
            }
            const applyGen = ++applyGenerationRef.current;
            setApplyingSection('rtttlRingtone');
            const stillCurrent = () => applyGen === applyGenerationRef.current;
            try {
              await withMeshtasticConfigApplyTimeout(onSetRingtone(ringtoneText));
              if (!stillCurrent()) return;
              await withMeshtasticConfigApplyTimeout(onCommit());
              if (!stillCurrent()) return;
              addToast(t('modulePanel.rtttlSaved'), 'success');
            } catch (err) {
              if (!stillCurrent()) return;
              console.warn('mcL0470 [ModulePanel] RTTTL apply failed ' + errLikeToLogString(err));
              addToast(
                t('modulePanel.failed', {
                  message: isMeshtasticConfigApplyTimeout(err)
                    ? t('modulePanel.errors.timeout')
                    : formatMeshtasticModuleApplyError(err, t),
                }),
                'error',
              );
            } finally {
              if (stillCurrent()) {
                setApplyingSection(null);
              }
            }
          }}
          applying={applyingSection === 'rtttlRingtone'}
          disabled={disabled || remoteTarget}
          globalApplyLocked={applyingSection !== null}
        >
          <div className="space-y-1">
            <label htmlFor="module-rtttl-preset" className="text-muted text-sm">
              {t('modulePanel.fields.loadPreset')}
            </label>
            <select
              id="module-rtttl-preset"
              disabled={disabled}
              className={`${SELECT_BOX_CLASS} w-full`}
              value=""
              onChange={(e) => {
                if (e.target.value) setRingtoneText(e.target.value);
              }}
            >
              <option value="">{t('modulePanel.selectPreset')}</option>
              {RTTTL_PRESETS.map((p) => (
                <option key={p.name} value={p.value}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label htmlFor="module-rtttl-ringtone" className="text-muted text-sm">
              {t('modulePanel.fields.ringtoneStringLabel')}
            </label>
            <textarea
              id="module-rtttl-ringtone"
              value={ringtoneText}
              onChange={(e) => {
                setRingtoneText(e.target.value.slice(0, 230));
              }}
              disabled={disabled}
              rows={4}
              placeholder={t('modulePanel.fields.rtttlPlaceholder')}
              spellCheck={false}
              className={`${TEXTAREA_BOX_SM_CLASS} w-full resize-y font-mono`}
            />
            <div className="text-muted flex justify-between text-xs">
              <span>
                {ringtoneText.length > 0 && !isValidRtttl(ringtoneText) && (
                  <span className="text-red-400">{t('modulePanel.fields.invalidRtttl')}</span>
                )}
              </span>
              <span>{ringtoneText.length}/230</span>
            </div>
          </div>
        </ModuleSection>
      )}

      {rhPendingConfirm === 'enable' && (
        <ConfirmModal
          title={t('modulePanel.remoteHardwareConfirmEnableTitle')}
          message={t('modulePanel.remoteHardwareConfirmEnableMessage')}
          confirmLabel={t('modulePanel.remoteHardwareConfirmEnableLabel')}
          onConfirm={() => {
            setRemoteHardwareEnabled(true);
            setRhPendingConfirm(null);
          }}
          onCancel={() => {
            setRhPendingConfirm(null);
          }}
        />
      )}
      {rhPendingConfirm === 'undefinedPins' && (
        <ConfirmModal
          title={t('modulePanel.remoteHardwareConfirmUndefinedPinsTitle')}
          message={t('modulePanel.remoteHardwareConfirmUndefinedPinsMessage')}
          confirmLabel={t('modulePanel.remoteHardwareConfirmUndefinedPinsLabel')}
          danger
          onConfirm={() => {
            setRemoteHardwareAllowUndefinedPins(true);
            setRhPendingConfirm(null);
          }}
          onCancel={() => {
            setRhPendingConfirm(null);
          }}
        />
      )}
    </div>
  );
}
