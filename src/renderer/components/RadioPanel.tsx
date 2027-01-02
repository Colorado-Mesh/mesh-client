/* eslint-disable react-hooks/set-state-in-effect */
import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ChannelSecurityBadges } from '@/renderer/components/chat/ChannelSecurityBadges';
import { DocsSiteLink } from '@/renderer/components/ui/DocsSiteLink';
import { useFloodScopeOverride } from '@/renderer/hooks/useFloodScopeOverride';
import { channelSecurityLevel } from '@/renderer/lib/channelSecurityBadges';
import {
  FLOOD_SCOPE_OVERRIDE_UNSCOPED,
  loadFloodScopeOverridesInitial,
  saveFloodScopeOverride,
} from '@/renderer/lib/chatPanelProtocolStorage';
import { parseDeviceBackupJson } from '@/renderer/lib/deviceBackup/parseDeviceBackup';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { asAppTranslationKey } from '@/renderer/lib/i18nKeys';
import { resolveMtMcDbIdentityId } from '@/renderer/lib/identityByProtocol';
import {
  meshcorePublicKeyBytesFromUnknown,
  tryPersistMeshcoreIdentityFromRadioExport,
  tryPersistMeshcorePublicKeyFromRadio,
} from '@/renderer/lib/letsMeshJwt';
import { applyMeshcoreContactAdd } from '@/renderer/lib/meshClientDeepLinkApply';
import type { MeshcoreQrImportResult } from '@/renderer/lib/meshcore/meshcoreQrIngest';
import { classifyMeshcoreQr } from '@/renderer/lib/meshcore/meshcoreQrIngest';
import {
  effectiveMeshcoreChannelScope,
  meshcoreChannelScopeKey,
  meshcoreScopeOverrideForQr,
  meshcoreScopeOverrideFromQr,
} from '@/renderer/lib/meshcoreChannelScope';
import { normalizeMeshcoreFloodScopeHashtag } from '@/renderer/lib/meshcoreFloodScope';
import { isValidMeshcoreFloodScopeHashtag } from '@/renderer/lib/meshcoreFloodScopePresetsStorage';
import type {
  DiscoveredMeshcoreRegion,
  MeshcoreRegionDiscoveryProgress,
  MeshcoreRegionDiscoveryRun,
} from '@/renderer/lib/meshcoreRegionDiscovery';
import {
  formatMeshtasticModuleApplyError,
  isMeshtasticSendCutOff,
} from '@/renderer/lib/meshtastic/meshtasticApplyErrorMessage';
import { clearMeshtasticClientNotification } from '@/renderer/lib/meshtastic/meshtasticClientNotification';
import {
  mergeMeshtasticConfigApplyValue,
  meshtasticConfigSignature,
  meshtasticConfigSlice,
  meshtasticConfigSliceHydrated,
  stripMeshtasticProtobufMeta,
} from '@/renderer/lib/meshtastic/meshtasticConfigApply';
import {
  isMeshtasticConfigApplyTimeout,
  withMeshtasticConfigApplyTimeout,
} from '@/renderer/lib/meshtastic/meshtasticConfigApplyTimeout';
import {
  DEVICE_EXTRA_FIELDS,
  DISPLAY_EXTRA_FIELDS,
  LORA_EXTRA_FIELDS,
  MESHTASTIC_ADDRESS_MODE_STATIC,
  NETWORK_EXTRA_FIELDS,
  POSITION_EXTRA_FIELDS,
  POWER_EXTRA_FIELDS,
} from '@/renderer/lib/meshtastic/meshtasticExtraConfigFields';
import type { MeshtasticLockdownAuthRequest } from '@/renderer/lib/meshtastic/meshtasticLockdown';
import {
  filterMeshtasticPresetsForRegion,
  MESHTASTIC_REGION_PRESETS_SLICE_KEY,
  meshtasticPresetAfterRegionChange,
  meshtasticRegionPresetRule,
  parseMeshtasticRegionPresetMap,
} from '@/renderer/lib/meshtastic/meshtasticRegionPresets';
import {
  DEVICE_ROLE_OPTIONS,
  DISPLAY_UNIT_OPTIONS,
  humanizeEnumName,
  MODEM_PRESET_OPTIONS,
  OLED_TYPE_OPTIONS,
  type ProtobufEnumOption,
  REBROADCAST_MODE_OPTIONS,
  REGION_OPTIONS,
} from '@/renderer/lib/meshtastic/protobufEnumOptions';
import { syncAppUnitsFromMeshtasticDisplayUnits } from '@/renderer/lib/meshtasticDisplayUnitsSync';
import {
  takePendingMeshcoreChannelQr,
  takePendingMeshtasticChannelQr,
} from '@/renderer/lib/qrChannelHandoff';
import type { Translate } from '@/renderer/lib/translateTypes';
import type { IdentityId } from '@/renderer/lib/types';
import { writeClipboardText } from '@/renderer/lib/writeClipboardText';
import { useIdentityStore } from '@/renderer/stores/identityStore';
import { panelDocsUrl } from '@/shared/docsSite';
import { bytesToHex, hexToBytesExactOrThrow } from '@/shared/hexBytes';
import { buildMeshcoreChannelAddUri } from '@/shared/meshClientDeepLink';
import { isMeshcorePathHashMode, type MeshcorePathHashMode } from '@/shared/meshcorePathHash';
import {
  meshtasticDeviceRoleFromConfigSlice,
  resolveAppliedMeshtasticDeviceRole,
} from '@/shared/meshtasticAppliedDeviceRole';
import {
  formatMeshtasticBluetoothPin,
  parseMeshtasticBluetoothPin,
  sanitizeMeshtasticBluetoothPinInput,
} from '@/shared/meshtasticBluetoothPin';
import type { ApplyChannelSetResult } from '@/shared/meshtasticChannelApply';
import {
  MESHTASTIC_LONG_NAME_VALIDATION_I18N_KEYS,
  MeshtasticLongNameValidationError,
  truncateMeshtasticLongName,
  validateMeshtasticLongName,
} from '@/shared/meshtasticLongNameLimits';
import {
  MESHTASTIC_SHORT_NAME_VALIDATION_I18N_KEYS,
  MeshtasticShortNameValidationError,
  truncateMeshtasticShortName,
  validateMeshtasticShortName,
} from '@/shared/meshtasticShortNameLimits';
import {
  generateConfigUrl,
  type MeshtasticLoraConfig,
  MeshtasticUrlError,
  parseConfigUrl,
  type ParsedChannelSet,
  pskFingerprint,
} from '@/shared/meshtasticUrlEncoder';

/** Catalog UI stays out of the Radio sync graph / App chunk budget. */
const MeshComDeviceCommandsSection = lazy(() => import('./MeshComDeviceCommandsSection'));

import { serializeErrorLike } from '../hooks/meshcore/meshcoreHookPreamble';

function setOwnerApplyErrorMessage(err: unknown, t: Translate): string {
  if (
    err instanceof MeshtasticShortNameValidationError ||
    err instanceof MeshtasticLongNameValidationError
  ) {
    return t(asAppTranslationKey(err.i18nKey));
  }
  return err instanceof Error ? err.message : t('common.unknown');
}

import type { MeshcomDeviceCommandsActions } from '../hooks/meshcom/useMeshcomDeviceCommands';
import type { MeshcoreCompanionCliActions } from '../hooks/meshcore/useMeshcoreCompanionCli';
import {
  type OffloadContactsFromRadioFn,
  useMeshcoreContactCapacity,
} from '../hooks/useMeshcoreContactCapacity';
import {
  type MeshtasticExtraConfigFieldsState,
  useMeshtasticExtraConfigFields,
} from '../hooks/useMeshtasticExtraConfigFields';
import { useSyncFormFromConfig } from '../hooks/useSyncFormFromConfig';
import {
  getAppSettingsRaw,
  getMeshcoreReactionWire,
  hasExplicitMeshcoreReactionWire,
  mergeAppSetting,
} from '../lib/appSettingsStorage';
import { DEFAULT_APP_SETTINGS_SHARED } from '../lib/defaultAppSettings';
import type { OurPosition } from '../lib/gpsSource';
import { canTransmitLocation } from '../lib/locationTransmit';
import {
  canonicalMeshcomCountryCode,
  getMeshcomCountryByCode,
  MESHCOM_COUNTRY_PROFILES,
  meshcomCountryOptionLabel,
} from '../lib/meshcom/meshcomCountryProfiles';
import type {
  MeshCoreContactRaw,
  MeshcoreScanRadioBridge,
  MeshCoreSelfInfo,
} from '../lib/meshcore/meshcoreHookTypes';
import type { MeshcoreAutoaddWireState } from '../lib/meshcoreContactAutoAdd';
import { type MeshcoreDefaultFloodScope } from '../lib/meshcoreDefaultFloodScope';
import {
  isMeshcoreOffloadAbortError,
  meshcoreOffloadAbortRemovedCount,
} from '../lib/meshcoreOffload';
import {
  formatMeshcoreAdvertisedPositionDegrees,
  MESHCORE_CHANNEL_INDEX_MAX,
  MESHCORE_CHANNEL_NAME_MAX_LEN,
  meshcoreChannelNameFromQr,
  meshcoreContactThresholds,
  meshcoreDeriveChannelKeyHexFromName,
  meshcoreReportedMaxContactsIsProtocolCeiling,
  meshcoreResolvedTxPowerMax,
  meshcoreScaledAdvLatLonToDeg,
  meshcoreSelfInfoBwToDisplayKhz,
  meshcoreSelfInfoFreqToDisplayHz,
} from '../lib/meshcoreUtils';
import {
  buildClientMuteMqttSuppressValue,
  buildClientMutePositionSuppressValue,
  MESHTASTIC_CLIENT_MUTE_ROLE,
} from '../lib/meshtastic/meshtasticClientMuteGpsSuppression';
import type { HeardMeshBeacon } from '../lib/meshtastic/meshtasticModuleEvents';
import { parseStoredJson } from '../lib/parseStoredJson';
import type { ProtocolCapabilities } from '../lib/radio/BaseRadioProvider';
import type { ConfigTargetContext, MeshNode, RemoteConfigChannelsTailStatus } from '../lib/types';
import { ConfigApplyNotice } from './ConfigApplyNotice';
import { ConfirmModal } from './ConfirmModal';
import { HelpTooltip } from './HelpTooltip';
import { LocalMeshDiscoverySection } from './LocalMeshDiscoverySection';
import LockdownSection from './LockdownSection';
import {
  type MeshcoreAdvertFloodScopeHandle,
  MeshcoreAdvertFloodScopeSection,
} from './MeshcoreAdvertFloodScopeSection';
import MeshcoreCompanionCliSection from './MeshcoreCompanionCliSection';
import MeshcoreContactSettingsSection from './MeshcoreContactSettingsSection';
import {
  type MeshcoreFloodScopeHandle,
  MeshcoreFloodScopeSection,
} from './MeshcoreFloodScopeSection';
import MeshcoreTelemetryPrivacySection from './MeshcoreTelemetryPrivacySection';
import {
  MeshtasticAdvancedHardwareGroup,
  MeshtasticExtraConfigField,
} from './MeshtasticExtraConfigField';
import QrCodeImage from './QrCodeImage';
import QrIngestControl from './QrIngestControl';
import { RadioXmodemSection } from './RadioXmodemSection';
import { useToast } from './Toast';
import { buttonClassName } from './ui/Button';
import { INPUT_BOX_CLASS, INPUT_BOX_SM_CLASS, SELECT_BOX_CLASS } from './ui/formClasses';
import { SettingsCollapsible } from './ui/SettingsSection';
import { Switch } from './ui/Switch';

export interface ChannelConfig {
  index: number;
  name: string;
  role: number;
  psk: Uint8Array;
  uplinkEnabled: boolean;
  downlinkEnabled: boolean;
  positionPrecision: number;
}

function isStringKeyedRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function numericArray(value: unknown): number[] | null {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'number')) return null;
  return value;
}

function loadMeshcoreRadioExperimentalSettings(): {
  meshcoreOpenWireCompatEnabled: boolean;
  meshcorePathHashMode: MeshcorePathHashMode;
} {
  const parsed = parseStoredJson<{
    meshcoreOpenWireCompatEnabled?: boolean;
    meshcorePathHashMode?: unknown;
  }>(getAppSettingsRaw(), 'RadioPanel meshcore experimental');
  const mode = parsed?.meshcorePathHashMode;
  return {
    meshcoreOpenWireCompatEnabled:
      typeof parsed?.meshcoreOpenWireCompatEnabled === 'boolean'
        ? parsed.meshcoreOpenWireCompatEnabled
        : DEFAULT_APP_SETTINGS_SHARED.meshcoreOpenWireCompatEnabled,
    meshcorePathHashMode: isMeshcorePathHashMode(mode)
      ? mode
      : DEFAULT_APP_SETTINGS_SHARED.meshcorePathHashMode,
  };
}

export interface Props {
  configTarget?: ConfigTargetContext;
  onSetConfig: (config: unknown) => Promise<void>;
  onCommit: () => Promise<void>;
  onSetChannel: (config: {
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
  onClearChannel: (index: number) => Promise<void>;
  channelConfigs: ChannelConfig[];
  /** Meshtastic MeshBeacon discovery list (local target only). */
  meshBeacons?: ReadonlyMap<number, HeardMeshBeacon>;
  getNodeName?: (nodeNum: number) => string;
  /** MeshCore discovery scan node snapshot getter. */
  getMeshcoreNodes?: () => ReadonlyMap<number, MeshNode>;
  meshcoreScanRadio?: MeshcoreScanRadioBridge;
  isConnected: boolean;
  deviceFixedPosition?: boolean | null;
  ourPosition?: OurPosition | null;
  onSendPositionToDevice?: (lat: number, lon: number, alt?: number) => Promise<void>;
  deviceOwner?: { longName: string; shortName: string; isLicensed: boolean } | null;
  onSetOwner?: (owner: {
    longName: string;
    shortName: string;
    isLicensed: boolean;
  }) => Promise<void>;
  capabilities?: ProtocolCapabilities;
  onSendLockdownAuth?: (auth: MeshtasticLockdownAuthRequest) => Promise<void>;
  meshcoreChannels?: { index: number; name: string; secret: Uint8Array }[];
  identityId?: IdentityId | null;
  onMeshcoreSetChannel?: (idx: number, name: string, secret: Uint8Array) => Promise<void>;
  onMeshcoreDeleteChannel?: (idx: number) => Promise<void>;
  /** MeshCore: prefer runtime import so contact QR updates the Contacts list immediately. */
  onImportContactFromQr?: (text: string) => Promise<MeshcoreQrImportResult>;
  onApplyLoraParams?: (params: {
    freq: number;
    bw: number;
    sf: number;
    cr: number;
    txPower: number;
  }) => Promise<void>;
  loraConfig?: { freq?: number; bw?: number; sf?: number; cr?: number; txPower?: number };
  meshcoreSelfInfo?: MeshCoreSelfInfo | null;
  meshcoreContactsForTelemetry?: MeshCoreContactRaw[];
  onApplyMeshcoreTelemetryPrivacy?: (modes: {
    telemetryModeBase: number;
    telemetryModeLoc: number;
    telemetryModeEnv: number;
  }) => Promise<void>;
  /** MeshCore companion CLI (firmware v1.18+): device, radio tuning, WiFi, power, console. */
  meshcoreCompanionCli?: MeshcoreCompanionCliActions;
  /** MeshCom ICSSW node `--` / APP commands (Serial/BLE). */
  meshcomDeviceCommands?: MeshcomDeviceCommandsActions;
  meshcoreAutoadd?: MeshcoreAutoaddWireState | null;
  meshtasticLoraConfig?: MeshtasticLoraConfig | null;
  /** Cached Meshtastic ModuleConfig slices for merge-on-apply (local device or remote snapshot). */
  moduleConfigs?: Record<string, unknown>;
  onSetModuleConfig?: (payload: {
    payloadVariant: { case: string; value: Record<string, unknown> };
  }) => Promise<void>;
  /** Cached Meshtastic Config slices for merge-on-apply (local device or remote snapshot). */
  meshtasticConfigSlices?: Record<string, unknown>;
  onApplyChannelSet?: (
    parsed: ParsedChannelSet,
    options?: { applyLora?: boolean },
  ) => Promise<ApplyChannelSetResult>;
  onApplyMeshcoreContactAutoAdd?: (params: {
    autoAddAll: boolean;
    overwriteOldest: boolean;
    chat: boolean;
    repeater: boolean;
    roomServer: boolean;
    sensor: boolean;
    maxHopsWire: number;
  }) => Promise<void>;
  onRefreshMeshcoreAutoaddFromDevice?: () => Promise<void>;
  meshcoreContactsShowPublicKeys?: boolean;
  onMeshcoreContactsShowPublicKeysChange?: (value: boolean) => void;
  meshcoreContactsShowRefreshControl?: boolean;
  onMeshcoreContactsShowRefreshControlChange?: (value: boolean) => void;
  meshcoreAutoOffloadWhenFull?: boolean;
  onMeshcoreAutoOffloadWhenFullChange?: (value: boolean) => void;
  meshcoreContactsFullAlarmDismissed?: boolean;
  onMeshcoreContactsFullAlarmDismissedChange?: (value: boolean) => void;
  onClearAllMeshcoreContacts?: () => Promise<void>;
  onSendAdvert?: () => Promise<void>;
  onSendZeroHopAdvert?: () => Promise<void>;
  onApplyMeshcoreFloodScopeHashtag?: (hashtag: string) => Promise<void>;
  meshcoreFloodScopeHashtag?: string;
  /** MeshCore: persisted radio default flood scope used by flood adverts (firmware v1.15+). */
  meshcoreDefaultFloodScope?: MeshcoreDefaultFloodScope | null;
  /** False when the default flood scope was not verified on the active connection. */
  meshcoreDefaultFloodScopeKnown?: boolean;
  meshcoreDefaultFloodScopeSupported?: boolean;
  onApplyMeshcoreDefaultFloodScope?: (name: string) => Promise<void>;
  onMeshcoreFloodScopeHashtagChange?: (hashtag: string) => void;
  meshcoreFloodScopePresets?: string[];
  onMeshcoreFloodScopePresetsChange?: (presets: string[]) => void;
  meshcoreDiscoveredRegions?: readonly DiscoveredMeshcoreRegion[];
  meshcoreDiscoveredRegionsReadAt?: number | null;
  onDiscoverMeshcoreRegions?: (
    signal: AbortSignal,
    onProgress: (progress: MeshcoreRegionDiscoveryProgress) => void,
  ) => Promise<
    MeshcoreRegionDiscoveryRun & {
      skipped: readonly { nodeId: number; reason: 'no-pubkey' }[];
    }
  >;
  onXmodemUpload?: () => Promise<void>;
  onXmodemDownload?: (filename: string) => Promise<void>;
  onSyncClock?: () => Promise<void>;
  deviceReportedPathHashMode?: MeshcorePathHashMode | null;
  onApplyMeshcorePathHashMode?: (mode: MeshcorePathHashMode) => Promise<void>;
  onRefreshContacts?: () => Promise<void>;
  onOffloadContactsFromRadio?: () => Promise<number>;
  /** Remote admin: channel indices that failed to load from the target node. */
  remoteChannelFailedIndices?: number[];
  /** Remote admin: background fetch status for channels 1–7. */
  remoteChannelsTailStatus?: RemoteConfigChannelsTailStatus;
  onRetryRemoteChannelsTail?: () => void;
  /** MeshCore: full companion / device-backup JSON (channels, contacts, radio). */
  /** The restore summary it resolves with is not read here; this panel shows its own toast. */
  onImportMeshcoreDeviceBackup?: (raw: string, mode: 'merge' | 'replace') => Promise<unknown>;
}

const DISPLAY_MODES = [
  { value: 0, label: 'Default' },
  { value: 1, label: 'Two Color' },
  { value: 2, label: 'Inverted' },
  { value: 3, label: 'Color' },
];

const BT_PAIRING_MODES = [
  { value: 0, label: 'Random PIN' },
  { value: 1, label: 'Fixed PIN' },
  { value: 2, label: 'No PIN' },
];

/** Contact count badge with offload button for MeshCore */
function ContactCountBadge({
  onRefreshContacts,
  onOffloadContactsFromRadio,
}: {
  onRefreshContacts?: () => Promise<void>;
  onOffloadContactsFromRadio?: OffloadContactsFromRadioFn;
}) {
  const { contactCount, loading, offloadProgress, cancelOffload, offloadAndReconcile, summary } =
    useMeshcoreContactCapacity();
  const { addToast } = useToast();
  const { t } = useTranslation();

  const handleOffload = async () => {
    try {
      const { offloadedCount, reconciledCount, refreshFailed } = await offloadAndReconcile(
        onRefreshContacts,
        onOffloadContactsFromRadio,
      );
      addToast(t('radioPanel.offloadedContacts', { count: offloadedCount }), 'success');
      // Protocol ceiling (510) is not a reliable table size — skip count-based reconcile alarms.
      if (
        reconciledCount !== null &&
        !meshcoreReportedMaxContactsIsProtocolCeiling(summary.max) &&
        reconciledCount >= summary.max
      ) {
        addToast(t('radioPanel.offloadReconcileStillFull', { count: reconciledCount }), 'error');
      } else if (
        reconciledCount !== null &&
        !meshcoreReportedMaxContactsIsProtocolCeiling(summary.max) &&
        reconciledCount >= meshcoreContactThresholds(summary.max).warning
      ) {
        addToast(
          t('radioPanel.offloadReconcileStillNearFull', { count: reconciledCount }),
          'error',
        );
      } else if (refreshFailed) {
        addToast(t('radioPanel.offloadReconcileRefreshFailed'), 'error');
      }
    } catch (e) {
      if (isMeshcoreOffloadAbortError(e)) {
        const removed = meshcoreOffloadAbortRemovedCount(e);
        addToast(
          removed > 0
            ? t('radioPanel.offloadCancelledPartial', { count: removed })
            : t('radioPanel.offloadCancelled'),
          'info',
        );
        return;
      }
      console.warn(
        'mcL0510 [RadioPanel] offloadAllMeshcoreContacts error ' + errLikeToLogString(e),
      );
      addToast(t('radioPanel.failedOffloadContacts'), 'error');
    }
  };

  const isNearCapacity = summary.isCritical;

  return (
    <div data-setting-anchor="radio.contacts.offloadContacts" className="flex items-center gap-2">
      <span
        className={`font-mono text-xs ${isNearCapacity ? 'text-red-400' : 'text-ink-400'}`}
        title={t('radioPanel.contactsOnRadioBadgeTitle', {
          part: `${contactCount ?? '?'} / ${summary.max}`,
        })}
      >
        {contactCount ?? '?'}/{summary.max}
      </span>
      {contactCount !== null &&
        contactCount > 0 &&
        (loading ? (
          <div
            className="flex items-center gap-2"
            role="status"
            aria-live="polite"
            aria-label={t('radioPanel.offloading')}
          >
            <span className="inline-block h-3 w-3 animate-spin rounded-full border border-orange-300 border-t-transparent" />
            <span>
              {offloadProgress?.phase === 'removing' && offloadProgress.total > 0
                ? t('radioPanel.offloadingProgress', {
                    current: offloadProgress.current,
                    total: offloadProgress.total,
                  })
                : t('radioPanel.offloading')}
            </span>
            <button
              type="button"
              onClick={cancelOffload}
              aria-label={t('common.cancel')}
              className="rounded border border-orange-700 bg-orange-900/30 px-2 py-0.5 text-xs font-medium text-orange-300 transition-colors hover:bg-orange-800/50"
            >
              {t('common.cancel')}
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              void handleOffload();
            }}
            className="rounded border border-orange-700 bg-orange-900/30 px-2 py-0.5 text-xs font-medium text-orange-300 transition-colors hover:bg-orange-800/50"
            title={t('radioPanel.removeAllContactsTitle')}
          >
            {t('radioPanel.offloadContacts')}
          </button>
        ))}
    </div>
  );
}

/**
 * `LoRaConfig.bandwidth` is a uint32 kHz code; firmware `bwCodeToKHz` maps the fractional
 * bandwidths (21 -> 20.8, 31 -> 31.25, 42 -> 41.7, 62 -> 62.5).
 */
const MESHTASTIC_BANDWIDTH_OPTIONS = [
  { value: 21, khz: '20.8' },
  { value: 31, khz: '31.25' },
  { value: 42, khz: '41.7' },
  { value: 62, khz: '62.5' },
  { value: 125, khz: '125' },
  { value: 250, khz: '250' },
  { value: 500, khz: '500' },
] as const;

/** Firmware accepts SF5..SF12 (RF95 radios fall back to the default for SF5/SF6). */
const MESHTASTIC_SPREAD_FACTOR_LABEL_KEYS = [
  'radioPanel.spreadFactors.SF5.label',
  'radioPanel.spreadFactors.SF6.label',
  'radioPanel.spreadFactors.SF7.label',
  'radioPanel.spreadFactors.SF8.label',
  'radioPanel.spreadFactors.SF9.label',
  'radioPanel.spreadFactors.SF10.label',
  'radioPanel.spreadFactors.SF11.label',
  'radioPanel.spreadFactors.SF12.label',
] as const;

/** Curated label for a proto enum wire value, falling back to the humanized name or the number. */
function enumOptionLabel(
  options: readonly ProtobufEnumOption[],
  value: number,
  i18nGroup: 'regions' | 'modemPresets',
  t: Translate,
): string {
  const option = options.find((o) => o.value === value);
  if (!option) return String(value);
  const key =
    i18nGroup === 'regions'
      ? `radioPanel.regions.${option.enumName}.label`
      : `radioPanel.modemPresets.${option.enumName}.label`;
  return t(asAppTranslationKey(key), { defaultValue: '' }) || humanizeEnumName(option.enumName);
}

/** Reusable select component */
function ConfigSelect({
  label,
  value,
  options,
  onChange,
  disabled,
  description,
  tooltip,
  anchorId,
}: {
  label: string;
  value: number;
  options: { value: number; label: string; description?: string }[];
  onChange: (val: number) => void;
  disabled: boolean;
  description?: string;
  tooltip?: string;
  /** Settings-search anchor id (`data-setting-anchor`). */
  anchorId?: string;
}) {
  const { t } = useTranslation();
  const selectId = useId();
  const valueKnown = options.some((o) => o.value === value);
  return (
    <div data-setting-anchor={anchorId} className="space-y-1">
      <div className="flex items-center gap-1.5">
        <label htmlFor={selectId} className="text-muted text-sm">
          {label}
        </label>
        {tooltip && <HelpTooltip text={tooltip} />}
      </div>
      <select
        id={selectId}
        value={value}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (!Number.isFinite(n)) return;
          onChange(n);
        }}
        disabled={disabled}
        className={`${SELECT_BOX_CLASS} w-full`}
      >
        {!valueKnown && (
          <option value={value} disabled>
            {t('radioPanel.unknownEnumValue', { value })}
          </option>
        )}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {description && <p className="text-muted text-xs">{description}</p>}
    </div>
  );
}

/** Reusable toggle switch */
function ConfigToggle({
  label,
  checked,
  onChange,
  disabled,
  description,
  anchorId,
}: {
  label: string;
  checked: boolean;
  onChange: (val: boolean) => void;
  disabled: boolean;
  description?: string;
  /** Settings-search anchor id (`data-setting-anchor`). */
  anchorId?: string;
}) {
  return (
    <div data-setting-anchor={anchorId}>
      <Switch
        checked={checked}
        onChange={onChange}
        label={label}
        description={description}
        disabled={disabled}
      />
    </div>
  );
}

/** Reusable number input */
export function ConfigNumber({
  label,
  value,
  onChange,
  disabled,
  min,
  max,
  step,
  unit,
  description,
  tooltip,
  anchorId,
}: {
  label: string;
  value: number;
  onChange: (val: number) => void;
  disabled: boolean;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  description?: string;
  tooltip?: string;
  /** Settings-search anchor id (`data-setting-anchor`). */
  anchorId?: string;
}) {
  return (
    <div data-setting-anchor={anchorId} className="space-y-1">
      <div className="flex items-center gap-1.5">
        <label className="text-muted text-sm">{label}</label>
        {tooltip && <HelpTooltip text={tooltip} />}
      </div>
      <div className="flex items-center gap-2">
        <input
          type="number"
          value={value}
          onChange={(e) => {
            const n = Number(e.target.value);
            if (!Number.isFinite(n)) return;
            onChange(n);
          }}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          className={`${INPUT_BOX_CLASS} w-28`}
        />
        {unit && <span className="text-muted text-sm">{unit}</span>}
      </div>
      {description && <p className="text-muted text-xs">{description}</p>}
    </div>
  );
}

function ConfigBluetoothPin({
  label,
  value,
  onChange,
  disabled,
  description,
  anchorId,
}: {
  label: string;
  value: string;
  onChange: (val: string) => void;
  disabled: boolean;
  description?: string;
  /** Settings-search anchor id (`data-setting-anchor`). */
  anchorId?: string;
}) {
  const { t } = useTranslation();
  const inputId = useId();
  const [show, setShow] = useState(false);
  // Protobufs 2.8.3 marks BluetoothConfig.fixed_pin (and the other pairing secrets)
  // field_metadata sensitive: mask by default, reveal only on an explicit click.
  return (
    <div data-setting-anchor={anchorId} className="space-y-1">
      <label htmlFor={inputId} className="text-muted text-sm">
        {label}
      </label>
      <div className="flex items-center gap-2">
        <input
          id={inputId}
          type={show ? 'text' : 'password'}
          inputMode="numeric"
          autoComplete="off"
          maxLength={6}
          value={value}
          onChange={(e) => {
            onChange(sanitizeMeshtasticBluetoothPinInput(e.target.value));
          }}
          disabled={disabled}
          className={`${INPUT_BOX_CLASS} w-28 font-mono`}
        />
        <button
          type="button"
          onClick={() => {
            setShow((s) => !s);
          }}
          disabled={disabled}
          aria-label={show ? t('common.hide') : t('common.show')}
          className="text-muted hover:text-ink-300 px-1 py-1 text-xs disabled:opacity-50"
        >
          {show ? t('common.hide') : t('common.show')}
        </button>
      </div>
      {description && <p className="text-muted text-xs">{description}</p>}
    </div>
  );
}

/** Collapsible section wrapper */
/** Apply result / progress text. Rendered inline under a section's Apply button. */
/** Outcome of a reported status. Drives styling — never infer this from message text. */
type StatusKind = 'success' | 'error' | 'neutral';

interface PanelStatus {
  message: string;
  kind: StatusKind;
}

const STATUS_KIND_CLASSES: Record<StatusKind, string> = {
  error: 'border border-red-700 bg-red-900/50 text-red-300',
  success: 'bg-brand-green/10 border-brand-green text-bright-green border',
  neutral: 'bg-deep-black text-muted',
};

function StatusMessage({ status }: { status: PanelStatus | null }) {
  if (!status) return null;
  return (
    <div
      role="status"
      className={`rounded-lg px-4 py-2 text-sm ${STATUS_KIND_CLASSES[status.kind]}`}
    >
      {status.message}
    </div>
  );
}

function ConfigSection({
  title,
  children,
  onApply,
  applying,
  disabled,
  hideApply = false,
  status = null,
  anchorId,
}: {
  title: string;
  children: React.ReactNode;
  onApply?: () => void;
  applying: boolean;
  disabled: boolean;
  hideApply?: boolean;
  /** Status for this section's own Apply action, shown directly under the button. */
  status?: PanelStatus | null;
  /** Settings-search anchor id (`data-setting-anchor`). */
  anchorId?: string;
}) {
  const { t } = useTranslation();
  return (
    <SettingsCollapsible title={title} anchorId={anchorId} titleAs="span">
      {children}
      {onApply && !hideApply && (
        <button
          type="button"
          onClick={onApply}
          disabled={disabled || applying}
          className={buttonClassName('primary', 'md')}
        >
          {applying
            ? t('modulePanel.applyingButton')
            : t('modulePanel.applySection', { section: title })}
        </button>
      )}
      <StatusMessage status={status} />
    </SettingsCollapsible>
  );
}

function pskToBase64(psk: Uint8Array): string {
  return btoa(String.fromCharCode(...psk));
}

function base64ToPsk(b64: string): Uint8Array {
  try {
    const binary = atob(b64);
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch (e) {
    console.debug('[RadioPanel] base64ToPsk invalid ' + errLikeToLogString(e));
    throw new Error('Invalid base64 PSK');
  }
}

function generateRandomPsk(length: 16 | 32 = 32): Uint8Array {
  const psk = new Uint8Array(length);
  crypto.getRandomValues(psk);
  return psk;
}

type KeySize = 'none' | 'simple' | 'aes128' | 'aes256';

function pskToKeySize(psk: Uint8Array): KeySize {
  if (psk.length === 0 || (psk.length === 1 && psk[0] === 0)) return 'none';
  if (psk.length === 1) return 'simple';
  if (psk.length === 16) return 'aes128';
  if (psk.length === 32) return 'aes256';
  return 'aes256';
}

function keySizeDefaultPsk(size: KeySize): Uint8Array {
  switch (size) {
    case 'none':
      return new Uint8Array([0x00]);
    case 'simple':
      return new Uint8Array([0x01]);
    case 'aes128':
      return generateRandomPsk(16);
    case 'aes256':
      return generateRandomPsk(32);
  }
}

function WifiPasswordField({
  value,
  onChange,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const [show, setShow] = useState(false);
  const wifiPwdId = useId();
  return (
    <div data-setting-anchor="radio.wifi.password" className="space-y-1">
      <label htmlFor={wifiPwdId} className="text-muted text-sm">
        {t('radioPanel.wifiPasswordLabel')}
      </label>
      <div className="flex items-center gap-1">
        <input
          id={wifiPwdId}
          type={show ? 'text' : 'password'}
          value={value}
          onChange={(e) => {
            onChange(e.target.value);
          }}
          disabled={disabled}
          placeholder={t('radioPanel.wifiPasswordPlaceholder')}
          maxLength={64}
          className={`${INPUT_BOX_CLASS} flex-1`}
        />
        <button
          type="button"
          onClick={() => {
            setShow((s) => !s);
          }}
          disabled={disabled}
          aria-label={show ? t('common.hide') : t('common.show')}
          className="text-muted hover:text-ink-300 px-2 py-2 text-xs disabled:opacity-50"
        >
          {show ? t('common.hide') : t('common.show')}
        </button>
      </div>
    </div>
  );
}

/**
 * MeshCore LoRa frequency limits the Radio panel accepts, in MHz. Matches companion firmware
 * CMD_SET_RADIO_PARAMS (150000-2500000 kHz) and the repeater config panel, so 2.4 GHz radios fit.
 */
const MESHCORE_FREQ_MIN_MHZ = 150;
const MESHCORE_FREQ_MAX_MHZ = 2500;

/**
 * True when text holds only digits, "." and "," (no sign, exponent, hex or units). Number() then
 * rejects a second separator as NaN, and empty text becomes 0, below the range.
 */
function isPlainDecimalText(text: string): boolean {
  for (const ch of text) {
    if ((ch < '0' || ch > '9') && ch !== '.' && ch !== ',') return false;
  }
  return true;
}

/** Parse typed MHz text to Hz; null when it is not a plain decimal in the accepted range. */
function parseMeshcoreFreqMhzToHz(text: string): number | null {
  const trimmed = text.trim();
  if (!isPlainDecimalText(trimmed)) return null;
  const mhz = Number(trimmed.replace(',', '.'));
  if (!Number.isFinite(mhz) || mhz < MESHCORE_FREQ_MIN_MHZ || mhz > MESHCORE_FREQ_MAX_MHZ) {
    return null;
  }
  // Whole kHz: the radio takes kHz, so the field (3 decimals) and the sent value always agree.
  return Math.round(mhz * 1000) * 1000;
}

function applyLoraNumberFields(
  lora: Record<string, unknown>,
  fields: readonly (readonly [string, (value: number) => void])[],
): void {
  for (const [key, set] of fields) {
    const value = lora[key];
    if (typeof value === 'number') set(value);
  }
}

function applyLoraBooleanFields(
  lora: Record<string, unknown>,
  fields: readonly (readonly [string, (value: boolean) => void])[],
): void {
  for (const [key, set] of fields) {
    const value = lora[key];
    if (typeof value === 'boolean') set(value);
  }
}

export default function RadioPanel({
  configTarget,
  onSetConfig,
  onCommit,
  onSetChannel,
  onClearChannel,
  channelConfigs,
  meshBeacons,
  getNodeName,
  getMeshcoreNodes,
  meshcoreScanRadio,
  isConnected,
  deviceFixedPosition,
  ourPosition,
  onSendPositionToDevice,
  deviceOwner,
  onSetOwner,
  capabilities,
  onSendLockdownAuth,
  meshcoreChannels,
  identityId,
  onMeshcoreSetChannel,
  onMeshcoreDeleteChannel,
  onImportContactFromQr,
  onApplyLoraParams,
  loraConfig,
  meshtasticLoraConfig,
  meshtasticConfigSlices,
  moduleConfigs,
  onSetModuleConfig,
  onApplyChannelSet,
  meshcoreSelfInfo,
  meshcoreContactsForTelemetry,
  onApplyMeshcoreTelemetryPrivacy,
  meshcoreCompanionCli,
  meshcomDeviceCommands,
  meshcoreAutoadd,
  onApplyMeshcoreContactAutoAdd,
  onRefreshMeshcoreAutoaddFromDevice,
  meshcoreContactsShowPublicKeys = false,
  onMeshcoreContactsShowPublicKeysChange,
  meshcoreContactsShowRefreshControl = false,
  onMeshcoreContactsShowRefreshControlChange,
  meshcoreAutoOffloadWhenFull = false,
  onMeshcoreAutoOffloadWhenFullChange,
  meshcoreContactsFullAlarmDismissed = false,
  onMeshcoreContactsFullAlarmDismissedChange,
  onClearAllMeshcoreContacts,
  onSendAdvert,
  onSendZeroHopAdvert,
  onApplyMeshcoreFloodScopeHashtag,
  meshcoreFloodScopeHashtag = '',
  meshcoreDefaultFloodScope,
  meshcoreDefaultFloodScopeKnown = true,
  meshcoreDefaultFloodScopeSupported = false,
  onApplyMeshcoreDefaultFloodScope,
  onMeshcoreFloodScopeHashtagChange,
  meshcoreFloodScopePresets = [],
  onMeshcoreFloodScopePresetsChange,
  meshcoreDiscoveredRegions = [],
  meshcoreDiscoveredRegionsReadAt = null,
  onDiscoverMeshcoreRegions,
  onXmodemUpload,
  onXmodemDownload,
  onSyncClock,
  deviceReportedPathHashMode = null,
  onApplyMeshcorePathHashMode,
  onRefreshContacts,
  onOffloadContactsFromRadio,
  remoteChannelFailedIndices,
  remoteChannelsTailStatus,
  onRetryRemoteChannelsTail,
  onImportMeshcoreDeviceBackup,
}: Props) {
  // ─── User / Identity settings ─────────────────────────────────
  const [longName, setLongName] = useState('');
  const [shortName, setShortName] = useState('');
  const [isLicensed, setIsLicensed] = useState(false);
  const [meshcomCountryCode, setMeshcomCountryCode] = useState(() => {
    const parsed = parseStoredJson<{ meshcomCountryCode?: unknown }>(
      getAppSettingsRaw(),
      'RadioPanel meshcomCountry',
    );
    return typeof parsed?.meshcomCountryCode === 'string' && parsed.meshcomCountryCode
      ? canonicalMeshcomCountryCode(parsed.meshcomCountryCode)
      : 'EU8';
  });
  /** Last device-reported owner applied to the form (skip redundant overwrites while editing). */
  const syncedDeviceOwnerRef = useRef<string | null>(null);
  /** Last device-reported MeshCore LoRa params applied to the form. */
  const syncedMeshcoreLoraRef = useRef<string | null>(null);
  /** Last device-reported Meshtastic LoRa slice applied to the form. */
  const syncedMeshtasticLoraRef = useRef<string | null>(null);

  useEffect(() => {
    if (deviceOwner) {
      const signature = meshtasticConfigSignature([
        deviceOwner.longName,
        deviceOwner.shortName,
        deviceOwner.isLicensed,
      ]);
      if (syncedDeviceOwnerRef.current === signature) return;
      syncedDeviceOwnerRef.current = signature;
      setLongName(deviceOwner.longName);
      setShortName(
        capabilities?.hasMeshcomDeviceCommands
          ? deviceOwner.shortName
          : truncateMeshtasticShortName(deviceOwner.shortName),
      );
      setIsLicensed(deviceOwner.isLicensed);
    }
  }, [capabilities?.hasMeshcomDeviceCommands, deviceOwner]);

  useEffect(() => {
    const rawCode = meshcomDeviceCommands?.settings?.countryCode?.trim();
    if (!rawCode || !capabilities?.hasMeshcomDeviceCommands) return;
    if (!getMeshcomCountryByCode(rawCode)) return;
    const code = canonicalMeshcomCountryCode(rawCode);
    setMeshcomCountryCode((prev) => (prev === code ? prev : code));
  }, [capabilities?.hasMeshcomDeviceCommands, meshcomDeviceCommands?.settings?.countryCode]);

  const shortNameValidationIssue = capabilities?.hasChannelConfig
    ? validateMeshtasticShortName(shortName)
    : null;
  const shortNameValidationError = shortNameValidationIssue
    ? MESHTASTIC_SHORT_NAME_VALIDATION_I18N_KEYS[shortNameValidationIssue]
    : null;
  const longNameValidationIssue = capabilities?.hasChannelConfig
    ? validateMeshtasticLongName(longName)
    : null;
  const longNameValidationError = longNameValidationIssue
    ? MESHTASTIC_LONG_NAME_VALIDATION_I18N_KEYS[longNameValidationIssue]
    : null;

  // ─── LoRa settings ────────────────────────────────────────────
  const [region, setRegion] = useState(1);
  const [modemPreset, setModemPreset] = useState(0);
  const [hopLimit, setHopLimit] = useState(3);
  const [loraUsePreset, setUsePreset] = useState(true);
  const hasModemPresets = capabilities?.hasModemPresets ?? true;
  const usePreset = hasModemPresets && loraUsePreset;
  const [bandwidth, setBandwidth] = useState(250);
  const [spreadFactor, setSpreadFactor] = useState(12);
  const [codingRate, setCodingRate] = useState(8);
  const [txPower, setTxPower] = useState(17);
  const meshcoreTxPowerLimit = useMemo(
    () => meshcoreResolvedTxPowerMax(meshcoreSelfInfo),
    [meshcoreSelfInfo],
  );
  const meshcoreTxPowerMax = meshcoreTxPowerLimit.max;
  const floodScopeRef = useRef<MeshcoreFloodScopeHandle>(null);
  const advertFloodScopeRef = useRef<MeshcoreAdvertFloodScopeHandle>(null);
  const [rxBoostedGain, setRxBoostedGain] = useState(false);
  const [txEnabled, setTxEnabled] = useState(true);
  const [channelNum, setChannelNum] = useState(0);
  const [overrideDutyCycle, setOverrideDutyCycle] = useState(false);
  const [overrideFrequency, setOverrideFrequency] = useState(0);
  const [frequencyOffset, setFrequencyOffset] = useState(0);
  const [paFanDisabled, setPaFanDisabled] = useState(false);
  const [ignoreMqtt, setIgnoreMqtt] = useState(false);
  const [configOkToMqtt, setConfigOkToMqtt] = useState(false);
  // MeshCore: selfInfo freq/BW units vary by firmware — normalize in meshcoreUtils.
  const [radioFreqHz, setRadioFreqHz] = useState(() =>
    loraConfig?.freq != null ? meshcoreSelfInfoFreqToDisplayHz(loraConfig.freq) : 915000000,
  );
  // Text the user is typing into the frequency field; null shows radioFreqHz formatted.
  // Kept as typed so a partial value ("9", "91", "") is never rewritten mid-entry.
  const [radioFreqDraft, setRadioFreqDraft] = useState<string | null>(null);
  const [showRadioFreqError, setShowRadioFreqError] = useState(false);
  const radioFreqInputRef = useRef<HTMLInputElement>(null);
  const radioFreqDraftInvalid =
    radioFreqDraft != null && parseMeshcoreFreqMhzToHz(radioFreqDraft) == null;
  const setRadioFreqFromDevice = useCallback((hz: number) => {
    setRadioFreqHz(hz);
    setRadioFreqDraft(null);
    setShowRadioFreqError(false);
  }, []);

  // The connected radio's public key (App supplies loraConfig only alongside this self info).
  const meshcoreRadioKey = meshcoreSelfInfo?.publicKey
    ? bytesToHex(meshcoreSelfInfo.publicKey)
    : null;

  // Sync LoRa state from loraConfig prop (MeshCore device info)
  useEffect(() => {
    if (!loraConfig) return;
    // Only apply when the device-reported values actually changed, so a repeated sync does not
    // overwrite edits the user is still typing. The radio's key is part of it: another radio's
    // values replace any draft even when they match the previous radio's. (Not identityId: that
    // can move to the offline bucket and back for the same radio when the link drops.)
    const signature = JSON.stringify([
      meshcoreRadioKey,
      loraConfig.freq,
      loraConfig.bw,
      loraConfig.sf,
      loraConfig.cr,
      loraConfig.txPower,
      meshcoreTxPowerMax,
    ]);
    if (syncedMeshcoreLoraRef.current === signature) return;
    syncedMeshcoreLoraRef.current = signature;
    if (loraConfig.freq != null) {
      setRadioFreqFromDevice(meshcoreSelfInfoFreqToDisplayHz(loraConfig.freq));
    }
    if (loraConfig.bw != null) setBandwidth(meshcoreSelfInfoBwToDisplayKhz(loraConfig.bw));
    if (loraConfig.sf != null) setSpreadFactor(loraConfig.sf);
    if (loraConfig.cr != null) setCodingRate(loraConfig.cr);
    if (loraConfig.txPower != null) {
      setTxPower(Math.min(loraConfig.txPower, meshcoreTxPowerMax));
    }
  }, [loraConfig, meshcoreRadioKey, meshcoreTxPowerMax, setRadioFreqFromDevice]);

  useEffect(() => {
    if (!meshcoreSelfInfo) return;
    setTxPower((prev) => Math.min(Math.max(1, prev), meshcoreTxPowerMax));
  }, [meshcoreSelfInfo, meshcoreTxPowerMax]);

  // ─── Device settings ──────────────────────────────────────────
  const [deviceRole, setDeviceRole] = useState(0);
  const [rebroadcastMode, setRebroadcastMode] = useState(0);
  const [nodeInfoBroadcastSecs, setNodeInfoBroadcastSecs] = useState(900);
  const [doubleTapAsButtonPress, setDoubleTapAsButtonPress] = useState(false);
  const [disableTripleClick, setDisableTripleClick] = useState(false);
  const [tzdef, setTzdef] = useState('');
  const [ledHeartbeatDisabled, setLedHeartbeatDisabled] = useState(false);
  const [buttonGpio, setButtonGpio] = useState(0);
  const [buzzerGpio, setBuzzerGpio] = useState(0);

  // ─── Position settings ────────────────────────────────────────
  const [positionBroadcastSecs, setPositionBroadcastSecs] = useState(900);
  const [gpsUpdateInterval, setGpsUpdateInterval] = useState(120);
  const [fixedPosition, setFixedPosition] = useState(false);
  // String state for position inputs to allow typing negative values (e.g. "-105.06")
  const [latStr, setLatStr] = useState(() => String(ourPosition?.lat ?? 0));
  const [lonStr, setLonStr] = useState(() => String(ourPosition?.lon ?? 0));
  const [altStr, setAltStr] = useState(() => {
    const a = ourPosition?.altitudeMeters;
    return a != null && Number.isFinite(a) ? String(a) : '0';
  });
  /** True after the user edits lat/lon (or Use current GPS) until a successful send. */
  const meshcorePositionFormDirtyRef = useRef(false);
  /** Last MeshCore advert lat/lon strings applied to the form (skip overwrite while dirty). */
  const syncedMeshcoreAdvertRef = useRef<{ lat: string; lon: string } | null>(null);
  const [gpsMode, setGpsMode] = useState(0);
  const [positionPrecision, setPositionPrecision] = useState(10);
  const [smartPositionEnabled, setSmartPositionEnabled] = useState(false);
  const [smartPositionMinDistance, setSmartPositionMinDistance] = useState(100);
  const [smartPositionMinInterval, setSmartPositionMinInterval] = useState(30);

  // ─── Power settings ───────────────────────────────────────────
  const [isPowerSaving, setIsPowerSaving] = useState(false);
  const [minWakeSecs, setMinWakeSecs] = useState(0);
  const [waitBluetoothSecs, setWaitBluetoothSecs] = useState(0);
  const [sdsSecs, setSdsSecs] = useState(0);
  const [lsSecs, setLsSecs] = useState(0);
  const [onBatteryShutdownAfterSecs, setOnBatteryShutdownAfterSecs] = useState(0);

  // ─── WiFi / Network settings ─────────────────────────────────
  const [wifiEnabled, setWifiEnabled] = useState(false);
  const [wifiSsid, setWifiSsid] = useState('');
  const [wifiPsk, setWifiPsk] = useState('');
  const [ntpServer, setNtpServer] = useState('');
  const [ethEnabled, setEthEnabled] = useState(false);

  // ─── Bluetooth settings ───────────────────────────────────────
  const [btEnabled, setBtEnabled] = useState(true);
  const [btFixedPin, setBtFixedPin] = useState('123456');
  const [btPairingMode, setBtPairingMode] = useState(0);

  // ─── Display settings ─────────────────────────────────────────
  const [screenOnSecs, setScreenOnSecs] = useState(60);
  const [displayUnits, setDisplayUnits] = useState(0);
  const [autoScreenCarouselSecs, setAutoScreenCarouselSecs] = useState(0);
  const [flipScreen, setFlipScreen] = useState(false);
  const [oled, setOled] = useState(0);
  const [displaymode, setDisplaymode] = useState(0);
  const [headingBold, setHeadingBold] = useState(false);
  const [wakeOnTapOrMotion, setWakeOnTapOrMotion] = useState(false);
  const [use12hClock, setUse12hClock] = useState(false);
  const [useLongNodeName, setUseLongNodeName] = useState(false);
  const [enableMessageBubbles, setEnableMessageBubbles] = useState(false);

  useEffect(() => {
    if (typeof deviceFixedPosition === 'boolean') {
      setFixedPosition(deviceFixedPosition);
    }
  }, [deviceFixedPosition]);

  useSyncFormFromConfig(meshtasticConfigSlices?.bluetooth, (cfg) => {
    if (typeof cfg.enabled === 'boolean') setBtEnabled(cfg.enabled);
    if (typeof cfg.fixedPin === 'number') {
      setBtFixedPin(formatMeshtasticBluetoothPin(cfg.fixedPin));
    }
    if (typeof cfg.mode === 'number') setBtPairingMode(cfg.mode);
  });

  useSyncFormFromConfig(meshtasticConfigSlices?.device, (cfg) => {
    if (typeof cfg.role === 'number') setDeviceRole(cfg.role);
    if (typeof cfg.rebroadcastMode === 'number') setRebroadcastMode(cfg.rebroadcastMode);
    if (typeof cfg.nodeInfoBroadcastSecs === 'number')
      setNodeInfoBroadcastSecs(cfg.nodeInfoBroadcastSecs);
    if (typeof cfg.doubleTapAsButtonPress === 'boolean')
      setDoubleTapAsButtonPress(cfg.doubleTapAsButtonPress);
    if (typeof cfg.disableTripleClick === 'boolean') setDisableTripleClick(cfg.disableTripleClick);
    if (typeof cfg.tzdef === 'string') setTzdef(cfg.tzdef);
    if (typeof cfg.ledHeartbeatDisabled === 'boolean')
      setLedHeartbeatDisabled(cfg.ledHeartbeatDisabled);
    if (typeof cfg.buttonGpio === 'number') setButtonGpio(cfg.buttonGpio);
    if (typeof cfg.buzzerGpio === 'number') setBuzzerGpio(cfg.buzzerGpio);
  });

  useSyncFormFromConfig(meshtasticConfigSlices?.display, (cfg) => {
    if (typeof cfg.screenOnSecs === 'number') setScreenOnSecs(cfg.screenOnSecs);
    // Form only — do not push device units into App prefs on hydrate (wipes persisted Layers °F/mph/in).
    if (typeof cfg.units === 'number') setDisplayUnits(cfg.units);
    if (typeof cfg.autoScreenCarouselSecs === 'number')
      setAutoScreenCarouselSecs(cfg.autoScreenCarouselSecs);
    if (typeof cfg.flipScreen === 'boolean') setFlipScreen(cfg.flipScreen);
    if (typeof cfg.oled === 'number') setOled(cfg.oled);
    const displayModeVal = cfg.displaymode ?? cfg.displayMode;
    if (typeof displayModeVal === 'number') setDisplaymode(displayModeVal);
    if (typeof cfg.headingBold === 'boolean') setHeadingBold(cfg.headingBold);
    if (typeof cfg.wakeOnTapOrMotion === 'boolean') setWakeOnTapOrMotion(cfg.wakeOnTapOrMotion);
    if (typeof cfg.use12hClock === 'boolean') setUse12hClock(cfg.use12hClock);
    if (typeof cfg.useLongNodeName === 'boolean') setUseLongNodeName(cfg.useLongNodeName);
    if (typeof cfg.enableMessageBubbles === 'boolean')
      setEnableMessageBubbles(cfg.enableMessageBubbles);
  });

  useSyncFormFromConfig(meshtasticConfigSlices?.position, (cfg) => {
    if (typeof cfg.positionBroadcastSecs === 'number') {
      setPositionBroadcastSecs(cfg.positionBroadcastSecs);
    }
    if (typeof cfg.gpsUpdateInterval === 'number') setGpsUpdateInterval(cfg.gpsUpdateInterval);
    if (typeof cfg.fixedPosition === 'boolean') setFixedPosition(cfg.fixedPosition);
    if (typeof cfg.gpsMode === 'number') setGpsMode(cfg.gpsMode);
    if (typeof cfg.positionPrecision === 'number') setPositionPrecision(cfg.positionPrecision);
    if (typeof cfg.positionBroadcastSmartEnabled === 'boolean') {
      setSmartPositionEnabled(cfg.positionBroadcastSmartEnabled);
    }
    if (typeof cfg.broadcastSmartMinimumDistance === 'number') {
      setSmartPositionMinDistance(cfg.broadcastSmartMinimumDistance);
    }
    if (typeof cfg.broadcastSmartMinimumIntervalSecs === 'number') {
      setSmartPositionMinInterval(cfg.broadcastSmartMinimumIntervalSecs);
    }
  });

  useSyncFormFromConfig(meshtasticConfigSlices?.power, (cfg) => {
    if (typeof cfg.isPowerSaving === 'boolean') setIsPowerSaving(cfg.isPowerSaving);
    if (typeof cfg.minWakeSecs === 'number') setMinWakeSecs(cfg.minWakeSecs);
    if (typeof cfg.waitBluetoothSecs === 'number') setWaitBluetoothSecs(cfg.waitBluetoothSecs);
    if (typeof cfg.sdsSecs === 'number') setSdsSecs(cfg.sdsSecs);
    if (typeof cfg.lsSecs === 'number') setLsSecs(cfg.lsSecs);
    if (typeof cfg.onBatteryShutdownAfterSecs === 'number') {
      setOnBatteryShutdownAfterSecs(cfg.onBatteryShutdownAfterSecs);
    }
  });

  useSyncFormFromConfig(meshtasticConfigSlices?.network, (cfg) => {
    if (typeof cfg.wifiEnabled === 'boolean') setWifiEnabled(cfg.wifiEnabled);
    if (typeof cfg.wifiSsid === 'string') setWifiSsid(cfg.wifiSsid);
    if (typeof cfg.wifiPsk === 'string') setWifiPsk(cfg.wifiPsk);
    if (typeof cfg.ntpServer === 'string') setNtpServer(cfg.ntpServer);
    if (typeof cfg.ethEnabled === 'boolean') setEthEnabled(cfg.ethEnabled);
  });

  const deviceExtra = useMeshtasticExtraConfigFields(
    meshtasticConfigSlices?.device,
    DEVICE_EXTRA_FIELDS,
  );
  const displayExtra = useMeshtasticExtraConfigFields(
    meshtasticConfigSlices?.display,
    DISPLAY_EXTRA_FIELDS,
  );
  const positionExtra = useMeshtasticExtraConfigFields(
    meshtasticConfigSlices?.position,
    POSITION_EXTRA_FIELDS,
  );
  const powerExtra = useMeshtasticExtraConfigFields(
    meshtasticConfigSlices?.power,
    POWER_EXTRA_FIELDS,
  );
  const networkExtra = useMeshtasticExtraConfigFields(
    meshtasticConfigSlices?.network,
    NETWORK_EXTRA_FIELDS,
  );
  const loraExtra = useMeshtasticExtraConfigFields(
    meshtasticLoraConfig ?? meshtasticConfigSlices?.lora,
    LORA_EXTRA_FIELDS,
  );

  useEffect(() => {
    const loraRaw = meshtasticLoraConfig ?? meshtasticConfigSlices?.lora;
    const lora = meshtasticConfigSlice(loraRaw);
    if (Object.keys(lora).length === 0) return;
    // Skip unchanged re-pushes (the radio can resend an identical config) so a sync cannot
    // overwrite edits the user is still typing.
    const signature = meshtasticConfigSignature(stripMeshtasticProtobufMeta(lora));
    if (syncedMeshtasticLoraRef.current === signature) return;
    syncedMeshtasticLoraRef.current = signature;
    const values = lora;
    applyLoraNumberFields(values, [
      ['region', setRegion],
      ['modemPreset', setModemPreset],
      ['hopLimit', setHopLimit],
      ['bandwidth', setBandwidth],
      ['spreadFactor', setSpreadFactor],
      ['codingRate', setCodingRate],
      ['txPower', setTxPower],
      ['channelNum', setChannelNum],
      ['overrideFrequency', setOverrideFrequency],
      ['frequencyOffset', setFrequencyOffset],
    ]);
    applyLoraBooleanFields(values, [
      ['usePreset', setUsePreset],
      ['sx126xRxBoostedGain', setRxBoostedGain],
      ['txEnabled', setTxEnabled],
      ['overrideDutyCycle', setOverrideDutyCycle],
      ['paFanDisabled', setPaFanDisabled],
      ['ignoreMqtt', setIgnoreMqtt],
      ['configOkToMqtt', setConfigOkToMqtt],
    ]);
  }, [meshtasticLoraConfig, meshtasticConfigSlices?.lora]);

  useEffect(() => {
    const a = ourPosition?.altitudeMeters;
    if (a == null || !Number.isFinite(a)) return;
    setAltStr(String(a));
  }, [ourPosition?.altitudeMeters]);

  // MeshCore: sync lat/lon from companion advert when the form has not been user-edited.
  useEffect(() => {
    if (capabilities?.hasFullPositionConfig !== false) return;
    if (!meshcoreSelfInfo) return;
    const { lat, lon } = meshcoreScaledAdvLatLonToDeg(
      meshcoreSelfInfo.advLat,
      meshcoreSelfInfo.advLon,
    );
    if (lat == null || lon == null) return;
    const nextLat = String(lat);
    const nextLon = String(lon);
    const synced = syncedMeshcoreAdvertRef.current;
    if (synced?.lat === nextLat && synced?.lon === nextLon) {
      return;
    }
    if (meshcorePositionFormDirtyRef.current) return;
    syncedMeshcoreAdvertRef.current = { lat: nextLat, lon: nextLon };
    setLatStr(nextLat);
    setLonStr(nextLon);
  }, [
    capabilities?.hasFullPositionConfig,
    meshcoreSelfInfo,
    meshcoreSelfInfo?.advLat,
    meshcoreSelfInfo?.advLon,
  ]);

  // ─── Shared state ─────────────────────────────────────────────
  const [applyingSection, setApplyingSection] = useState<string | null>(null);
  const applyGenerationRef = useRef(0);
  const beginSectionApply = (section: string): number => {
    const gen = ++applyGenerationRef.current;
    setApplyingSection(section);
    return gen;
  };
  // Unlock Apply when the radio drops mid-setConfig/commit (SDK promise may never settle).
  useEffect(() => {
    if (isConnected) return;
    if (applyingSection == null) return;
    applyGenerationRef.current += 1;
    setApplyingSection(null);
  }, [isConnected, applyingSection]);
  /** Current status plus the section it belongs to; a null section means panel-level. */
  const [status, setStatus] = useState<(PanelStatus & { section: string | null }) | null>(null);
  /** Report an apply result inline under the given section's Apply button. */
  const showSectionStatus = (section: string, message: string, kind: StatusKind): void => {
    setStatus({ section, message, kind });
  };
  /** Status for a section, so unrelated sections stay quiet. */
  const sectionStatus = (section: string): PanelStatus | null =>
    status?.section === section ? status : null;
  /** Report a status not tied to a section's Apply button (channel URL, channel list edits). */
  const showPanelStatus = (message: string, kind: StatusKind): void => {
    setStatus({ section: null, message, kind });
  };

  const { addToast } = useToast();
  const { t } = useTranslation();
  const scopeRadioSignature = useIdentityStore((s) =>
    identityId ? s.identities[identityId]?.signature : undefined,
  );
  const discoveredScopeHashtags = useMemo(
    () => [
      ...new Set(
        meshcoreDiscoveredRegions
          .map((region) => region.scopeHashtag)
          .filter((tag): tag is string => tag != null),
      ),
    ],
    [meshcoreDiscoveredRegions],
  );
  /**
   * Labels come from the proto enum name, not the wire number, so a new upstream value
   * lands in the dropdown with a humanized fallback instead of silently shifting labels.
   */
  const enumLabel = useCallback(
    (option: ProtobufEnumOption, translated: string): string => {
      const label = translated || humanizeEnumName(option.enumName);
      return option.deprecated ? `${label} ${t('radioPanel.enumDeprecatedSuffix')}` : label;
    },
    [t],
  );

  const deviceRoleOptions = useMemo(
    () =>
      DEVICE_ROLE_OPTIONS.map((r) => ({
        value: r.value,
        label: enumLabel(
          r,
          t(asAppTranslationKey(`radioPanel.deviceRoles.${r.enumName}.label`), {
            defaultValue: '',
          }),
        ),
        description: t(asAppTranslationKey(`radioPanel.deviceRoles.${r.enumName}.description`), {
          defaultValue: '',
        }),
      })),
    [enumLabel, t],
  );
  const rebroadcastModeOptions = useMemo(
    () =>
      REBROADCAST_MODE_OPTIONS.map((m) => ({
        value: m.value,
        label: enumLabel(
          m,
          t(asAppTranslationKey(`radioPanel.rebroadcastModes.${m.enumName}.label`), {
            defaultValue: '',
          }),
        ),
        description: t(
          asAppTranslationKey(`radioPanel.rebroadcastModes.${m.enumName}.description`),
          {
            defaultValue: '',
          },
        ),
      })),
    [enumLabel, t],
  );
  const displayUnitOptions = useMemo(
    () =>
      DISPLAY_UNIT_OPTIONS.map((u) => ({
        value: u.value,
        label: enumLabel(
          u,
          t(asAppTranslationKey(`radioPanel.displayUnits.${u.enumName}.label`), {
            defaultValue: '',
          }),
        ),
      })),
    [enumLabel, t],
  );
  const regionPresetRules = useMemo(
    () =>
      parseMeshtasticRegionPresetMap(meshtasticConfigSlices?.[MESHTASTIC_REGION_PRESETS_SLICE_KEY]),
    [meshtasticConfigSlices],
  );
  const regionPresetRule = meshtasticRegionPresetRule(regionPresetRules, region);
  const regionOptions = useMemo(
    () =>
      REGION_OPTIONS.map((r) => {
        const label = enumLabel(
          r,
          t(asAppTranslationKey(`radioPanel.regions.${r.enumName}.label`), { defaultValue: '' }),
        );
        return {
          value: r.value,
          label: meshtasticRegionPresetRule(regionPresetRules, r.value)?.licensedOnly
            ? `${label} ${t('radioPanel.enumLicensedOnlySuffix')}`
            : label,
        };
      }),
    [enumLabel, regionPresetRules, t],
  );
  const modemPresetOptions = useMemo(
    () =>
      filterMeshtasticPresetsForRegion(MODEM_PRESET_OPTIONS, regionPresetRule, modemPreset).map(
        (p) => ({
          value: p.value,
          label: enumLabel(
            p,
            t(asAppTranslationKey(`radioPanel.modemPresets.${p.enumName}.label`), {
              defaultValue: '',
            }),
          ),
        }),
      ),
    [enumLabel, modemPreset, regionPresetRule, t],
  );
  const meshtasticBandwidthOptions = useMemo(
    () =>
      MESHTASTIC_BANDWIDTH_OPTIONS.map((option) => ({
        value: option.value,
        label: t('radioPanel.bandwidthKhz', { value: option.khz }),
      })),
    [t],
  );
  const meshtasticSpreadFactorOptions = useMemo(
    () =>
      MESHTASTIC_SPREAD_FACTOR_LABEL_KEYS.map((key, index) => ({
        value: index + 5,
        label: t(key),
      })),
    [t],
  );
  const handleRegionChange = (nextRegion: number) => {
    setRegion(nextRegion);
    const nextPreset = meshtasticPresetAfterRegionChange(
      meshtasticRegionPresetRule(regionPresetRules, nextRegion),
      modemPreset,
    );
    if (nextPreset !== null) setModemPreset(nextPreset);
  };

  const oledTypeOptions = useMemo(
    () =>
      OLED_TYPE_OPTIONS.map((o) => ({
        value: o.value,
        label: enumLabel(
          o,
          t(asAppTranslationKey(`radioPanel.oledTypes.${o.enumName}.label`), { defaultValue: '' }),
        ),
      })),
    [enumLabel, t],
  );

  const displayModeOptions = useMemo(
    () =>
      DISPLAY_MODES.map((m) => ({
        value: m.value,
        label: t(asAppTranslationKey(`radioPanel.displayModes.${m.value}.label`)),
      })),
    [t],
  );

  const btPairingModeOptions = useMemo(
    () =>
      BT_PAIRING_MODES.map((m) => ({
        value: m.value,
        label: t(asAppTranslationKey(`radioPanel.btPairingModes.${m.value}.label`)),
      })),
    [t],
  );
  const [applyingMeshcoreTelemetryPrivacy, setApplyingMeshcoreTelemetryPrivacy] = useState(false);
  const [applyingMeshcoreContactMgmt, setApplyingMeshcoreContactMgmt] = useState(false);
  const [advertLoading, setAdvertLoading] = useState(false);
  const [zeroHopAdvertLoading, setZeroHopAdvertLoading] = useState(false);
  const [syncClockLoading, setSyncClockLoading] = useState(false);
  const pathHashModeUserChangedRef = useRef(false);
  const [meshcoreOpenWireCompatEnabled, setMeshcoreOpenWireCompatEnabled] = useState(
    () => loadMeshcoreRadioExperimentalSettings().meshcoreOpenWireCompatEnabled,
  );
  const [meshcoreReactionWire, setMeshcoreReactionWire] = useState(() => getMeshcoreReactionWire());
  const [meshcorePathHashMode, setMeshcorePathHashMode] = useState<MeshcorePathHashMode>(
    () => loadMeshcoreRadioExperimentalSettings().meshcorePathHashMode,
  );

  // Older settings only have the Open-wire checkbox; keep the visible reaction-format select in
  // sync with that fallback until the user chooses an explicit format.
  useEffect(() => {
    if (hasExplicitMeshcoreReactionWire()) return;
    setMeshcoreReactionWire(meshcoreOpenWireCompatEnabled ? 'meshcore-open' : 'official');
  }, [meshcoreOpenWireCompatEnabled]);

  useEffect(() => {
    if (!isMeshcorePathHashMode(deviceReportedPathHashMode)) return;
    if (pathHashModeUserChangedRef.current) return;
    setMeshcorePathHashMode((prev) =>
      prev === deviceReportedPathHashMode ? prev : deviceReportedPathHashMode,
    );
  }, [deviceReportedPathHashMode]);

  const disabled = !isConnected || (configTarget?.mode === 'remote' && !configTarget.isReady);
  const loraDisabled =
    disabled || (configTarget?.mode === 'remote' && meshtasticLoraConfig == null);
  // Applying before this session's LoRa config arrives would write form defaults
  // (US / LongFast). A `lora` slice left from the previous connection is not live.
  const loraConfigReady = meshtasticConfigSliceHydrated(meshtasticLoraConfig);
  const meshtasticLoraDisabled = loraDisabled || !loraConfigReady;

  const deviceConfigReady = meshtasticConfigSliceHydrated(meshtasticConfigSlices?.device);
  const displayConfigReady = meshtasticConfigSliceHydrated(meshtasticConfigSlices?.display);
  const bluetoothConfigReady = meshtasticConfigSliceHydrated(meshtasticConfigSlices?.bluetooth);
  const powerConfigReady = meshtasticConfigSliceHydrated(meshtasticConfigSlices?.power);
  const positionConfigReady = meshtasticConfigSliceHydrated(meshtasticConfigSlices?.position);
  const networkConfigReady = meshtasticConfigSliceHydrated(meshtasticConfigSlices?.network);
  const mqttModuleConfigReady = meshtasticConfigSliceHydrated(moduleConfigs?.mqtt);
  // Client Mute follow-up writes MQTT module config; do not Apply until that slice is live.
  const deviceApplyDisabled =
    disabled ||
    !deviceConfigReady ||
    (deviceRole === MESHTASTIC_CLIENT_MUTE_ROLE && !!onSetModuleConfig && !mqttModuleConfigReady);
  const displayApplyDisabled = disabled || !displayConfigReady;
  const btFixedPinWireValue = parseMeshtasticBluetoothPin(btFixedPin);
  const bluetoothApplyDisabled =
    disabled ||
    !bluetoothConfigReady ||
    (btEnabled && btPairingMode === 1 && btFixedPinWireValue === null);
  const powerApplyDisabled = disabled || !powerConfigReady;
  const positionApplyDisabled =
    disabled || !positionConfigReady || capabilities?.hasFullPositionConfig === false;
  const networkApplyDisabled = disabled || !networkConfigReady;

  const locationSendAllowed = useMemo(() => {
    if (capabilities?.hasMeshcomDeviceCommands) {
      return canTransmitLocation({ protocol: 'meshcom' });
    }
    if (capabilities?.hasCompanionContactManagementConfig) {
      return canTransmitLocation({ protocol: 'meshcore' });
    }
    if (capabilities?.hasReticulumNetworkPanel) {
      return canTransmitLocation({ protocol: 'reticulum' });
    }
    const appliedRole = resolveAppliedMeshtasticDeviceRole(
      meshtasticDeviceRoleFromConfigSlice(meshtasticConfigSlices?.device),
      null,
    );
    return canTransmitLocation({ protocol: 'meshtastic', meshtasticRole: appliedRole });
  }, [
    capabilities?.hasMeshcomDeviceCommands,
    capabilities?.hasCompanionContactManagementConfig,
    capabilities?.hasReticulumNetworkPanel,
    meshtasticConfigSlices?.device,
  ]);

  const applyClientMuteGpsSuppression = async () => {
    if (!onSetModuleConfig) return;
    const positionMerged = buildClientMutePositionSuppressValue(meshtasticConfigSlices?.position);
    await onSetConfig({
      payloadVariant: {
        case: 'position',
        value: positionMerged,
      },
    });
    const mqttMerged = buildClientMuteMqttSuppressValue(moduleConfigs?.mqtt);
    await onSetModuleConfig({
      payloadVariant: {
        case: 'mqtt',
        value: mqttMerged,
      },
    });
    await onCommit();
    setGpsMode(0);
    setPositionBroadcastSecs(0);
  };

  const applyConfig = async (
    sectionLabel: string,
    configCase: string,
    configValue: Record<string, unknown>,
  ): Promise<boolean> => {
    if (!isConnected) return false;
    if (configCase === 'lora' && !meshtasticConfigSliceHydrated(meshtasticLoraConfig)) {
      return false;
    }
    clearMeshtasticClientNotification();
    const applyGen = beginSectionApply(configCase);
    const stillCurrent = () => applyGen === applyGenerationRef.current;
    const formatApplyErr = (err: unknown): string =>
      isMeshtasticConfigApplyTimeout(err)
        ? t('modulePanel.errors.timeout')
        : formatMeshtasticModuleApplyError(err, t);
    showSectionStatus(
      configCase,
      t('radioPanel.applyStatusApplying', { section: sectionLabel }),
      'neutral',
    );
    const deviceSlice =
      configCase === 'lora' && meshtasticLoraConfig
        ? meshtasticLoraConfig
        : meshtasticConfigSlices?.[configCase];
    const merged = mergeMeshtasticConfigApplyValue(deviceSlice, configValue);
    try {
      await withMeshtasticConfigApplyTimeout(
        onSetConfig({
          payloadVariant: {
            case: configCase,
            value: merged,
          },
        }),
      );
      if (!stillCurrent()) return false;
      try {
        await withMeshtasticConfigApplyTimeout(onCommit());
        if (!stillCurrent()) return false;
        showSectionStatus(
          configCase,
          t('radioPanel.applyStatusSuccess', { section: sectionLabel }),
          'success',
        );
        return true;
      } catch (err: unknown) {
        console.debug('[renderer/components/RadioPanel] catch:', err);

        if (!stillCurrent()) return false;
        showSectionStatus(
          configCase,
          t('radioPanel.applyStatusCommitFailed', {
            section: sectionLabel,
            message: formatApplyErr(err),
          }),
          'error',
        );
        return false;
      }
    } catch (err) {
      if (!stillCurrent()) return false;
      console.warn('mcL0511 [RadioPanel] apply section failed ' + errLikeToLogString(err));
      showSectionStatus(
        configCase,
        t('radioPanel.applyStatusFailed', {
          message: formatApplyErr(err),
        }),
        'error',
      );
      return false;
    } finally {
      if (stillCurrent()) {
        setApplyingSection(null);
      }
    }
  };

  const applyConfigWithExtra = (
    sectionLabel: string,
    configCase: string,
    configValue: Record<string, unknown>,
    extra: MeshtasticExtraConfigFieldsState,
  ): Promise<boolean> => {
    if (!extra.result.ok) {
      showSectionStatus(
        configCase,
        t('meshtasticExtraConfig.applyInvalid', { section: sectionLabel }),
        'error',
      );
      return Promise.resolve(false);
    }
    return applyConfig(sectionLabel, configCase, { ...configValue, ...extra.result.overrides });
  };

  const handleSendAdvert = async () => {
    if (!onSendAdvert) return;
    setAdvertLoading(true);
    try {
      await onSendAdvert();
      addToast(t('radioPanel.floodAdvertSent'), 'success');
    } catch (e) {
      console.warn('mcL0512 [RadioPanel] sendAdvert failed:', e instanceof Error ? e.message : e);
      addToast(
        t('radioPanel.advertFailed', { message: e instanceof Error ? e.message : String(e) }),
        'error',
      );
    } finally {
      setAdvertLoading(false);
    }
  };

  const handleSendZeroHopAdvert = async () => {
    if (!onSendZeroHopAdvert) return;
    setZeroHopAdvertLoading(true);
    try {
      await onSendZeroHopAdvert();
      addToast(t('radioPanel.zeroHopAdvertSent'), 'success');
    } catch (e) {
      console.warn(
        'mcL0513 [RadioPanel] sendZeroHopAdvert failed:',
        e instanceof Error ? e.message : e,
      );
      addToast(
        t('radioPanel.advertFailed', { message: e instanceof Error ? e.message : String(e) }),
        'error',
      );
    } finally {
      setZeroHopAdvertLoading(false);
    }
  };

  const handleSyncClock = async () => {
    if (!onSyncClock) return;
    setSyncClockLoading(true);
    try {
      await onSyncClock();
      addToast(t('radioPanel.clockSynced'), 'success');
    } catch (e) {
      console.warn('mcL0514 [RadioPanel] syncClock failed:', e instanceof Error ? e.message : e);
      addToast(
        t('radioPanel.syncFailed', { message: e instanceof Error ? e.message : String(e) }),
        'error',
      );
    } finally {
      setSyncClockLoading(false);
    }
  };

  const handleImportConfig = useCallback(() => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) return;
      void (async () => {
        try {
          const raw = await file.text();
          // Reject unrecognized / unsupported backup shapes before touching identity storage.
          const backupParsed = parseDeviceBackupJson(raw);
          const parsed: unknown = JSON.parse(raw);
          if (!isStringKeyedRecord(parsed)) throw new Error('Invalid config JSON');
          const cfg = parsed;
          // Do not log the parsed backup: it carries channel PSKs and peer keys (field_metadata
          // sensitive in protobufs 2.8.3). Log only the top-level shape.
          console.debug(
            `[RadioPanel] parsed config JSON with ${String(Object.keys(cfg).length)} top-level keys`,
          );
          console.debug(
            `[RadioPanel] current device state before import: radioFreqHz=${radioFreqHz} bandwidth=${bandwidth}`,
          );

          // Persist MQTT identity before any live-radio companion merge so offline imports
          // still cache keys for MeshCore MQTT (device-signing JWT).
          let identitySaved = false;
          if (cfg.public_key || cfg.private_key) {
            try {
              const privateKeyNumbers = numericArray(cfg.private_key);
              const pubArr = meshcorePublicKeyBytesFromUnknown(cfg.public_key);
              const privArr = privateKeyNumbers ? Uint8Array.from(privateKeyNumbers) : null;
              if (pubArr && privArr && privArr.length >= 32) {
                identitySaved = await tryPersistMeshcoreIdentityFromRadioExport(pubArr, privArr);
              } else if (pubArr) {
                identitySaved = await tryPersistMeshcorePublicKeyFromRadio(pubArr);
              }
            } catch (e: unknown) {
              console.debug('[renderer/components/RadioPanel] catch:', e);
            }
          }

          const hasCompanionLists =
            backupParsed.companion != null &&
            ((Array.isArray(backupParsed.companion.channels) &&
              backupParsed.companion.channels.length > 0) ||
              (Array.isArray(backupParsed.companion.contacts) &&
                backupParsed.companion.contacts.length > 0));
          // Merge adds the file's channels and contacts but keeps the radio's name and radio
          // settings, so the name and radio settings below are still applied from this file.
          // Soft-fail when disconnected — identity persist above is independent of this merge.
          let listsImported = false;
          let listsApplyFailed = false;
          if (hasCompanionLists && onImportMeshcoreDeviceBackup) {
            try {
              await onImportMeshcoreDeviceBackup(raw, 'merge');
              listsImported = true;
            } catch (listErr) {
              listsApplyFailed = true;
              console.warn(
                'mcL1611 [RadioPanel] companion list import skipped: ' +
                  errLikeToLogString(listErr),
              );
              addToast(
                t(
                  identitySaved
                    ? 'radioPanel.configCompanionListsApplyFailed'
                    : 'radioPanel.configCompanionListsApplyFailedNoIdentity',
                  {
                    message: listErr instanceof Error ? listErr.message : t('common.unknown'),
                  },
                ),
                'warning',
              );
            }
          }

          // ── Extract values ───────────────────────────────────────────
          const importedName = typeof cfg.name === 'string' && cfg.name ? cfg.name : null;
          let importedFreqHz: number | null = null;
          let importedBwKhz: number | null = null;
          let importedSf: number | null = null;
          let importedCr: number | null = null;
          let importedTxPower: number | null = null;

          if (importedName) setLongName(importedName);

          if (isStringKeyedRecord(cfg.radio_settings)) {
            const rs = cfg.radio_settings;
            console.debug(
              `[RadioPanel] radio_settings from config: frequency=${rs.frequency} bandwidth=${rs.bandwidth} spreading_factor=${rs.spreading_factor} coding_rate=${rs.coding_rate} tx_power=${rs.tx_power}`,
            );
            // frequency: kHz in config file → Hz for state
            if (typeof rs.frequency === 'number') {
              importedFreqHz = rs.frequency * 1000;
              setRadioFreqFromDevice(importedFreqHz);
            }
            // bandwidth: Hz in config → kHz (float ok, e.g. 62500 → 62.5)
            if (typeof rs.bandwidth === 'number') {
              const bwKhz = rs.bandwidth / 1000;
              importedBwKhz = bwKhz;
              setBandwidth(bwKhz);
            }
            if (typeof rs.spreading_factor === 'number') {
              importedSf = rs.spreading_factor;
              setSpreadFactor(rs.spreading_factor);
            }
            // coding_rate: denominator (4–8); state stores denominator directly (display adds 4)
            if (typeof rs.coding_rate === 'number') {
              importedCr = rs.coding_rate;
              setCodingRate(rs.coding_rate);
            }
            if (typeof rs.tx_power === 'number') {
              importedTxPower = rs.tx_power;
              setTxPower(rs.tx_power);
            }
            console.debug(
              `[RadioPanel] extracted lora values: importedFreqHz=${importedFreqHz} importedBwKhz=${importedBwKhz} importedSf=${importedSf} importedCr=${importedCr} importedTxPower=${importedTxPower}`,
            );
          } else {
            console.warn('mcL0515 [RadioPanel] no radio_settings in config');
          }

          // ── Auto-apply to device ─────────────────────────────────────
          const applied: string[] = [];
          const notSupported: string[] = [];

          if (importedName && onSetOwner) {
            console.debug('[RadioPanel] calling onSetOwner with name:', importedName);
            try {
              await onSetOwner({ longName: importedName, shortName, isLicensed });
              console.debug('[RadioPanel] onSetOwner succeeded');
              applied.push('name');
            } catch (e) {
              console.error('mcL0516 [RadioPanel] onSetOwner threw: ' + errLikeToLogString(e));
              notSupported.push('name');
            }
          } else {
            console.debug(
              '[RadioPanel] skipping onSetOwner — name:',
              importedName,
              'handler:',
              !!onSetOwner,
            );
          }

          const hasLoraData =
            importedFreqHz !== null &&
            importedBwKhz !== null &&
            importedSf !== null &&
            importedCr !== null &&
            importedTxPower !== null;
          console.debug(
            '[RadioPanel] hasLoraData:',
            hasLoraData,
            'onApplyLoraParams:',
            !!onApplyLoraParams,
          );
          if (hasLoraData && onApplyLoraParams) {
            const loraPayload = {
              freq: importedFreqHz!,
              bw: importedBwKhz! * 1000,
              sf: importedSf!,
              cr: importedCr!,
              txPower: importedTxPower!,
            };
            console.debug(
              `[RadioPanel] calling onApplyLoraParams with: freq=${loraPayload.freq} bw=${loraPayload.bw} sf=${loraPayload.sf} cr=${loraPayload.cr} txPower=${loraPayload.txPower}`,
            );
            try {
              await onApplyLoraParams(loraPayload);
              console.debug('[RadioPanel] onApplyLoraParams succeeded');
              applied.push('radio settings');
            } catch (e) {
              console.error(
                'mcL0517 [RadioPanel] onApplyLoraParams threw: ' + errLikeToLogString(e),
              );
              notSupported.push('radio settings');
            }
          }

          if (notSupported.length > 0) {
            addToast(
              applied.length > 0
                ? t('radioPanel.configImportedPartialApplied', {
                    applied: applied.join(', '),
                    notSupported: notSupported.join(', '),
                  })
                : t('radioPanel.configImportedPartialNoApplied', {
                    notSupported: notSupported.join(', '),
                  }),
              'warning',
            );
          } else if (applied.length > 0 || listsImported || identitySaved) {
            if (!listsApplyFailed) {
              addToast(t('radioPanel.configImported'), 'success');
            }
          } else if (!listsApplyFailed) {
            addToast(t('radioPanel.configImportedNoChanges'), 'success');
          }
        } catch (err) {
          console.error('mcL0518 [RadioPanel] config import error: ' + errLikeToLogString(err));
          addToast(
            t('radioPanel.configParseFailed', {
              message: err instanceof Error ? err.message : t('common.unknown'),
            }),
            'error',
          );
        }
      })();
    };
    input.click();
  }, [
    addToast,
    onSetOwner,
    onApplyLoraParams,
    onImportMeshcoreDeviceBackup,
    shortName,
    isLicensed,
    bandwidth,
    radioFreqHz,
    setRadioFreqFromDevice,
    t,
  ]);

  return (
    <div data-panel-anchor="Radio" className="w-full space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-ink-200 text-xl font-semibold">{t('radioPanel.title')}</h2>
        <DocsSiteLink href={panelDocsUrl('radio', capabilities?.protocol ?? 'meshtastic')} />
      </div>

      {capabilities?.hasJsonRadioConfigImport && (
        <div className="flex justify-end">
          <button
            type="button"
            data-setting-anchor="radio.config.importJson"
            onClick={handleImportConfig}
            className="bg-secondary-dark border-ink-600 text-ink-300 hover:bg-ink-700 rounded-lg border px-3 py-1.5 text-sm transition-colors"
          >
            {t('radioPanel.importConfigJson')}
          </button>
        </div>
      )}

      <LocalMeshDiscoverySection
        capabilities={capabilities}
        isConnected={isConnected}
        meshcoreSelfInfo={meshcoreSelfInfo}
        onApplyMeshcoreRadioParams={onApplyLoraParams}
        getMeshcoreNodes={getMeshcoreNodes}
        meshcoreScanRadio={meshcoreScanRadio}
        identityId={identityId}
        meshcomCountryCode={meshcomCountryCode}
        meshtasticBeacon={
          capabilities?.hasChannelConfig &&
          meshBeacons &&
          getNodeName &&
          configTarget?.mode !== 'remote'
            ? {
                beacons: meshBeacons,
                getNodeName,
                channelConfigs,
                loraConfig: meshtasticLoraConfig
                  ? meshtasticConfigSlice(meshtasticLoraConfig)
                  : null,
                canJoin: isConnected,
                onJoinChannel: async (slot, offer) => {
                  await onSetChannel({
                    index: slot,
                    role: 2,
                    settings: {
                      name: offer.name,
                      psk: offer.psk,
                      uplinkEnabled: false,
                      downlinkEnabled: false,
                      positionPrecision: 0,
                    },
                  });
                  await onCommit();
                },
                onApplyLora: async (overrides) => {
                  await onSetConfig({
                    payloadVariant: {
                      case: 'lora',
                      value: mergeMeshtasticConfigApplyValue(meshtasticLoraConfig, overrides),
                    },
                  });
                  await onCommit();
                },
              }
            : undefined
        }
      />

      {capabilities?.hasLockdown && onSendLockdownAuth && (
        <LockdownSection isConnected={isConnected} onSendLockdownAuth={onSendLockdownAuth} />
      )}

      {!isConnected && (
        <div className="rounded-lg border border-orange-700 bg-orange-900/30 px-4 py-2 text-sm text-orange-300">
          {t('radioPanel.connectToConfigure')}
        </div>
      )}

      {configTarget?.mode === 'remote' && configTarget.isLoading && (
        <p className="text-muted text-sm">{t('configureNode.loading')}</p>
      )}

      {configTarget?.mode === 'remote' && configTarget.error && (
        <p className="text-sm text-red-400">{t(asAppTranslationKey(configTarget.error))}</p>
      )}

      <ConfigApplyNotice />

      {/* ═══ Device User / Identity ═══ */}
      <ConfigSection
        anchorId="radio.user.section"
        title={t('radioPanel.sectionDeviceUser')}
        onApply={async () => {
          if (!onSetOwner) return;
          const ownerValidationError = shortNameValidationError ?? longNameValidationError;
          if (ownerValidationError) {
            showSectionStatus(
              'user',
              t('radioPanel.applyStatusFailed', {
                message: t(asAppTranslationKey(ownerValidationError)),
              }),
              'error',
            );
            return;
          }
          const applyGen = beginSectionApply('user');
          const stillCurrent = () => applyGen === applyGenerationRef.current;
          showSectionStatus('user', t('radioPanel.applyUserApplying'), 'neutral');
          try {
            await onSetOwner({ longName, shortName, isLicensed });
            if (!stillCurrent()) return;
            showSectionStatus('user', t('radioPanel.applyUserSuccess'), 'success');
          } catch (err) {
            if (!stillCurrent()) return;
            console.warn(
              'mcL0519 [RadioPanel] setOwner failed:',
              err instanceof Error ? err.message : err,
            );
            showSectionStatus(
              'user',
              t('radioPanel.applyStatusFailed', {
                message: setOwnerApplyErrorMessage(err, t),
              }),
              'error',
            );
          } finally {
            if (stillCurrent()) setApplyingSection(null);
          }
        }}
        applying={applyingSection === 'user'}
        status={sectionStatus('user')}
        disabled={
          disabled || !onSetOwner || !!shortNameValidationIssue || !!longNameValidationIssue
        }
      >
        <div data-setting-anchor="radio.user.meshcomCallsign">
          <div data-setting-anchor="radio.user.longName" className="space-y-1">
            <label htmlFor="radio-long-name" className="text-muted text-sm">
              {capabilities?.hasCompanionContactManagementConfig
                ? t('radioPanel.meshcoreNameFieldLabel')
                : capabilities?.hasMeshcomDeviceCommands
                  ? t('meshcom.callsignFieldLabel')
                  : t('radioPanel.longNameFieldLabel')}
            </label>
            <input
              id="radio-long-name"
              data-setting-anchor="radio.user.meshcoreName"
              type="text"
              value={longName}
              onChange={(e) => {
                setLongName(
                  capabilities?.hasCompanionContactManagementConfig
                    ? e.target.value
                    : capabilities?.hasChannelConfig
                      ? truncateMeshtasticLongName(e.target.value)
                      : e.target.value.slice(0, 39),
                );
              }}
              maxLength={
                capabilities?.hasCompanionContactManagementConfig || capabilities?.hasChannelConfig
                  ? undefined
                  : 39
              }
              disabled={disabled}
              placeholder={t('radioPanel.yourNamePlaceholder')}
              aria-invalid={longNameValidationIssue != null}
              aria-describedby={longNameValidationIssue ? 'radio-long-name-error' : undefined}
              className={`${INPUT_BOX_CLASS} w-full`}
            />
            <p className="text-muted text-xs">
              {capabilities?.hasCompanionContactManagementConfig
                ? t('radioPanel.longNameHintMeshcore')
                : capabilities?.hasMeshcomDeviceCommands
                  ? t('meshcom.callsignHint')
                  : t('radioPanel.longNameHintMeshtasticBytes')}
            </p>
            {longNameValidationError ? (
              <p id="radio-long-name-error" className="text-xs text-red-400" role="alert">
                {t(asAppTranslationKey(longNameValidationError))}
              </p>
            ) : null}
          </div>
        </div>
        {capabilities?.hasMeshcomDeviceCommands && (
          <div data-setting-anchor="radio.user.meshcomOperator" className="space-y-1">
            <label htmlFor="radio-meshcom-operator" className="text-muted text-sm">
              {t('meshcom.operatorNameFieldLabel')}
            </label>
            <input
              id="radio-meshcom-operator"
              type="text"
              value={shortName}
              onChange={(e) => {
                setShortName(e.target.value.slice(0, 19));
              }}
              maxLength={19}
              disabled={disabled}
              placeholder={t('meshcom.operatorNamePlaceholder')}
              className={`${INPUT_BOX_CLASS} w-full`}
              aria-label={t('meshcom.operatorNameFieldLabel')}
            />
            <p className="text-muted text-xs">{t('meshcom.operatorNameHint')}</p>
          </div>
        )}
        {capabilities?.hasChannelConfig && (
          <>
            <div data-setting-anchor="radio.user.shortName" className="space-y-1">
              <label htmlFor="radio-short-name" className="text-muted text-sm">
                {t('radioPanel.shortNameFieldLabel')}
              </label>
              <input
                id="radio-short-name"
                type="text"
                value={shortName}
                onChange={(e) => {
                  setShortName(truncateMeshtasticShortName(e.target.value));
                }}
                disabled={disabled}
                placeholder={t('radioPanel.namePlaceholder')}
                aria-invalid={shortNameValidationIssue != null}
                aria-describedby={shortNameValidationIssue ? 'radio-short-name-error' : undefined}
                className={`${INPUT_BOX_CLASS} w-full`}
              />
              <p className="text-muted text-xs">{t('radioPanel.shortNameHint')}</p>
              {shortNameValidationIssue ? (
                <p id="radio-short-name-error" className="text-xs text-red-400" role="alert">
                  {t(asAppTranslationKey(shortNameValidationError!))}
                </p>
              ) : null}
            </div>
            <ConfigToggle
              anchorId="radio.user.licensedHam"
              label={t('radioPanel.licensedHamLabel')}
              checked={isLicensed}
              onChange={setIsLicensed}
              disabled={disabled}
              description={t('radioPanel.licensedHamDescription')}
            />
          </>
        )}
      </ConfigSection>

      {capabilities?.hasMeshcomDeviceCommands && (
        <ConfigSection
          anchorId="radio.meshcom.country"
          title={t('meshcom.countrySettingLabel')}
          onApply={async () => {
            const applyGen = beginSectionApply('meshcomCountry');
            const stillCurrent = () => applyGen === applyGenerationRef.current;
            try {
              const applyCode = canonicalMeshcomCountryCode(meshcomCountryCode);
              mergeAppSetting('meshcomCountryCode', applyCode, 'RadioPanel meshcomCountry');
              if (meshcomDeviceCommands?.available) {
                await meshcomDeviceCommands.run(`--setctry ${applyCode}`);
                if (!stillCurrent()) return;
                showSectionStatus(
                  'meshcomCountry',
                  t('meshcomDeviceCommands.setctrySent', { code: applyCode }),
                  'success',
                );
              } else {
                if (!stillCurrent()) return;
                showSectionStatus(
                  'meshcomCountry',
                  t('meshcomDeviceCommands.setctrySavedLocal'),
                  'success',
                );
              }
            } catch (e) {
              if (!stillCurrent()) return;
              const detail = errLikeToLogString(e);
              console.warn('mcL0520 [RadioPanel] meshcom setctry failed ' + detail);
              showSectionStatus(
                'meshcomCountry',
                t('meshcomDeviceCommands.sendFailed', { detail }),
                'error',
              );
            } finally {
              if (stillCurrent()) setApplyingSection(null);
            }
          }}
          applying={applyingSection === 'meshcomCountry'}
          status={sectionStatus('meshcomCountry')}
          disabled={disabled}
        >
          <div data-setting-anchor="radio.meshcom.countrySetting" className="space-y-1">
            <label htmlFor="radio-meshcom-country" className="text-muted text-sm">
              {t('meshcom.countrySettingLabel')}
            </label>
            <select
              id="radio-meshcom-country"
              className={`${SELECT_BOX_CLASS} w-full`}
              value={meshcomCountryCode}
              disabled={disabled}
              aria-label={t('meshcom.countrySettingLabel')}
              onChange={(e) => {
                setMeshcomCountryCode(e.target.value);
              }}
            >
              {MESHCOM_COUNTRY_PROFILES.map((profile) => (
                <option key={profile.code} value={profile.code}>
                  {meshcomCountryOptionLabel(profile)}
                </option>
              ))}
            </select>
            <p className="text-muted text-xs">{t('meshcom.connectionHint')}</p>
          </div>
        </ConfigSection>
      )}

      {/* ═══ LoRa / Radio ═══ */}
      {onApplyLoraParams ? (
        /* MeshCore path: direct radio params (freq, bw, sf, cr, txPower) */
        <>
          <ConfigSection
            anchorId="radio.lora.meshcoreSection"
            title={t('radioPanel.sectionLora')}
            onApply={async () => {
              if (!onApplyLoraParams) return;
              if (radioFreqDraftInvalid) {
                // Never send a frequency the field does not show; ask for a valid one instead,
                // and drop an earlier "applied" result so it cannot read as this attempt's.
                setShowRadioFreqError(true);
                setStatus((current) => (current?.section === 'lora' ? null : current));
                radioFreqInputRef.current?.focus();
                return;
              }
              const applyGen = beginSectionApply('lora');
              const stillCurrent = () => applyGen === applyGenerationRef.current;
              showSectionStatus(
                'lora',
                t('radioPanel.applyStatusApplying', { section: t('radioPanel.sectionLora') }),
                'neutral',
              );
              try {
                const clampedTxPower = Math.min(Math.max(1, txPower), meshcoreTxPowerMax);
                await onApplyLoraParams({
                  freq: radioFreqHz,
                  bw: bandwidth * 1000,
                  sf: spreadFactor,
                  cr: codingRate,
                  txPower: clampedTxPower,
                });
                if (!stillCurrent()) return;
                showSectionStatus('lora', t('radioPanel.applyLoraSuccess'), 'success');
              } catch (err) {
                if (!stillCurrent()) return;
                console.warn(
                  'mcL0521 [RadioPanel] setLoRaConfig failed:',
                  err instanceof Error ? err.message : err,
                );
                showSectionStatus(
                  'lora',
                  t('radioPanel.applyStatusFailed', {
                    message: err instanceof Error ? err.message : t('common.unknown'),
                  }),
                  'error',
                );
              } finally {
                if (stillCurrent()) setApplyingSection(null);
              }
            }}
            applying={applyingSection === 'lora'}
            status={sectionStatus('lora')}
            disabled={loraDisabled}
          >
            <div data-setting-anchor="radio.lora.frequency" className="space-y-1">
              <label htmlFor="radio-freq-mhz" className="text-muted text-sm">
                {t('radioPanel.frequencyMhzLabel')}
              </label>
              <input
                ref={radioFreqInputRef}
                id="radio-freq-mhz"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                value={radioFreqDraft ?? (radioFreqHz / 1e6).toFixed(3)}
                onChange={(e) => {
                  // Keep exactly what was typed; only a complete in-range value updates the radio params.
                  const text = e.target.value;
                  setRadioFreqDraft(text);
                  const hz = parseMeshcoreFreqMhzToHz(text);
                  if (hz != null) {
                    setRadioFreqHz(hz);
                    setShowRadioFreqError(false);
                  }
                }}
                onBlur={() => {
                  if (radioFreqDraft == null) return;
                  if (radioFreqDraftInvalid) setShowRadioFreqError(true);
                  else setRadioFreqDraft(null);
                }}
                disabled={disabled || applyingSection !== null}
                aria-invalid={showRadioFreqError && radioFreqDraftInvalid}
                aria-describedby={
                  showRadioFreqError && radioFreqDraftInvalid ? 'radio-freq-mhz-error' : undefined
                }
                className={`${INPUT_BOX_CLASS} w-36`}
              />
              {/* The error takes the hint's line instead of adding one: a line appearing on blur
                  would push Apply down between mouse press and release and swallow the click. */}
              {showRadioFreqError && radioFreqDraftInvalid ? (
                <p id="radio-freq-mhz-error" className="text-xs text-red-400" role="alert">
                  {t('radioPanel.frequencyRangeError', {
                    min: MESHCORE_FREQ_MIN_MHZ,
                    max: MESHCORE_FREQ_MAX_MHZ,
                  })}
                </p>
              ) : (
                <p className="text-muted text-xs">{t('radioPanel.frequencyHint')}</p>
              )}
            </div>
            <div className="border-ink-700 space-y-4 border-l pl-3">
              <ConfigSelect
                anchorId="radio.lora.meshcoreBandwidth"
                label={t('radioPanel.bandwidthLabel')}
                value={bandwidth}
                options={[
                  { value: 31.25, label: '31.25 kHz' },
                  { value: 62.5, label: '62.5 kHz' },
                  { value: 125, label: '125 kHz' },
                  { value: 250, label: '250 kHz' },
                  { value: 500, label: '500 kHz' },
                ]}
                onChange={setBandwidth}
                disabled={disabled || applyingSection !== null}
                tooltip={t('radioPanel.bandwidthTooltip')}
              />
              <ConfigSelect
                anchorId="radio.lora.meshcoreSpreadFactor"
                label={t('radioPanel.spreadFactorLabel')}
                value={spreadFactor}
                options={Array.from({ length: 6 }, (_, i) => ({
                  value: i + 7,
                  label: `SF${i + 7}`,
                }))}
                onChange={setSpreadFactor}
                disabled={disabled || applyingSection !== null}
                description={t('radioPanel.spreadFactorDesc')}
              />
              <ConfigSelect
                anchorId="radio.lora.meshcoreCodingRate"
                label={t('radioPanel.codingRateLabel')}
                value={codingRate}
                options={[
                  { value: 5, label: '4/5' },
                  { value: 6, label: '4/6' },
                  { value: 7, label: '4/7' },
                  { value: 8, label: '4/8' },
                ]}
                onChange={setCodingRate}
                disabled={disabled || applyingSection !== null}
                tooltip={t('radioPanel.codingRateTooltip')}
              />
            </div>
          </ConfigSection>
          <ConfigSection
            anchorId="radio.txPower.meshcoreTxPower"
            title={t('radioPanel.sectionTxPower')}
            onApply={async () => {
              if (!onApplyLoraParams) return;
              const applyGen = beginSectionApply('txPower');
              const stillCurrent = () => applyGen === applyGenerationRef.current;
              showSectionStatus(
                'txPower',
                t('radioPanel.applyStatusApplying', { section: t('radioPanel.sectionTxPower') }),
                'neutral',
              );
              try {
                const clampedTxPower = Math.min(Math.max(1, txPower), meshcoreTxPowerMax);
                await onApplyLoraParams({
                  freq: radioFreqHz,
                  bw: bandwidth * 1000,
                  sf: spreadFactor,
                  cr: codingRate,
                  txPower: clampedTxPower,
                });
                if (!stillCurrent()) return;
                showSectionStatus('txPower', t('radioPanel.applyTxPowerSuccess'), 'success');
              } catch (err) {
                if (!stillCurrent()) return;
                console.warn(
                  'mcL0522 [RadioPanel] setTxPower failed:',
                  err instanceof Error ? err.message : err,
                );
                showSectionStatus(
                  'txPower',
                  t('radioPanel.applyStatusFailed', {
                    message: err instanceof Error ? err.message : t('common.unknown'),
                  }),
                  'error',
                );
              } finally {
                if (stillCurrent()) setApplyingSection(null);
              }
            }}
            applying={applyingSection === 'txPower'}
            status={sectionStatus('txPower')}
            disabled={loraDisabled}
          >
            <ConfigNumber
              label={t('radioPanel.txPowerLabel')}
              value={txPower}
              onChange={setTxPower}
              disabled={disabled || applyingSection !== null}
              min={1}
              max={meshcoreTxPowerMax}
              unit="dBm"
              description={
                meshcoreTxPowerLimit.fromFirmware
                  ? t('radioPanel.txPowerMax', { max: meshcoreTxPowerMax })
                  : t('radioPanel.txPowerMaxUnknown', { max: meshcoreTxPowerMax })
              }
              tooltip={t('radioPanel.txPowerTooltip')}
            />
            {meshcoreSelfInfo?.txPower != null && (
              <p className="text-muted text-xs">
                {t('radioPanel.txPowerDeviceCurrent', {
                  current: meshcoreSelfInfo.txPower,
                  max: meshcoreTxPowerMax,
                })}
              </p>
            )}
          </ConfigSection>
          {onApplyMeshcoreDefaultFloodScope && (
            <ConfigSection
              anchorId="radio.advertFloodScope.section"
              title={t('radioPanel.advertFloodScopeTitle')}
              onApply={async () => {
                const applyGen = beginSectionApply('advertFloodScope');
                const stillCurrent = () => applyGen === applyGenerationRef.current;
                showSectionStatus(
                  'advertFloodScope',
                  t('radioPanel.applyStatusApplying', {
                    section: t('radioPanel.advertFloodScopeTitle'),
                  }),
                  'neutral',
                );
                try {
                  await advertFloodScopeRef.current?.apply();
                  if (!stillCurrent()) return;
                  showSectionStatus(
                    'advertFloodScope',
                    t('radioPanel.advertFloodScopeApplySuccess'),
                    'success',
                  );
                } catch (err) {
                  if (!stillCurrent()) return;
                  console.debug('[renderer/components/RadioPanel] catch:', err);

                  showSectionStatus(
                    'advertFloodScope',
                    t('radioPanel.applyStatusFailed', {
                      message: err instanceof Error ? err.message : t('common.unknown'),
                    }),
                    'error',
                  );
                } finally {
                  if (stillCurrent()) setApplyingSection(null);
                }
              }}
              applying={applyingSection === 'advertFloodScope'}
              status={sectionStatus('advertFloodScope')}
              disabled={loraDisabled || !meshcoreDefaultFloodScopeSupported}
            >
              <MeshcoreAdvertFloodScopeSection
                key={identityId ?? 'meshcore-advert-flood-scope'}
                ref={advertFloodScopeRef}
                embedded
                disabled={loraDisabled}
                isConnected={isConnected}
                supported={meshcoreDefaultFloodScopeSupported}
                currentScopeName={meshcoreDefaultFloodScope?.name ?? null}
                currentScopeKnown={meshcoreDefaultFloodScopeKnown}
                savedPresets={meshcoreFloodScopePresets}
                onApplyFloodScope={onApplyMeshcoreDefaultFloodScope}
              />
            </ConfigSection>
          )}
          {onApplyMeshcoreFloodScopeHashtag && (
            <ConfigSection
              anchorId="radio.floodScope.section"
              title={t('radioPanel.floodScopeTitle')}
              onApply={async () => {
                const applyGen = beginSectionApply('floodScope');
                const stillCurrent = () => applyGen === applyGenerationRef.current;
                showSectionStatus(
                  'floodScope',
                  t('radioPanel.applyStatusApplying', {
                    section: t('radioPanel.floodScopeTitle'),
                  }),
                  'neutral',
                );
                try {
                  await floodScopeRef.current?.apply();
                  if (!stillCurrent()) return;
                  showSectionStatus(
                    'floodScope',
                    t('radioPanel.floodScopeApplySuccess'),
                    'success',
                  );
                } catch (err) {
                  if (!stillCurrent()) return;
                  console.debug('[renderer/components/RadioPanel] catch:', err);

                  showSectionStatus(
                    'floodScope',
                    t('radioPanel.applyStatusFailed', {
                      message: err instanceof Error ? err.message : t('common.unknown'),
                    }),
                    'error',
                  );
                } finally {
                  if (stillCurrent()) setApplyingSection(null);
                }
              }}
              applying={applyingSection === 'floodScope'}
              status={sectionStatus('floodScope')}
              disabled={loraDisabled}
            >
              <MeshcoreFloodScopeSection
                key={identityId ?? 'meshcore-flood-scope'}
                ref={floodScopeRef}
                embedded
                disabled={disabled}
                isConnected={isConnected}
                savedHashtag={meshcoreFloodScopeHashtag}
                savedPresets={meshcoreFloodScopePresets}
                onSavedPresetsChange={onMeshcoreFloodScopePresetsChange ?? (() => {})}
                onApplyFloodScope={onApplyMeshcoreFloodScopeHashtag}
                onSavedHashtagChange={onMeshcoreFloodScopeHashtagChange}
                discoveredRegions={meshcoreDiscoveredRegions}
                discoveredRegionsReadAt={meshcoreDiscoveredRegionsReadAt}
                onDiscoverRegions={onDiscoverMeshcoreRegions}
              />
            </ConfigSection>
          )}
        </>
      ) : capabilities?.hasMeshcomDeviceCommands ? null : (
        /* Meshtastic path: region, presets, hop limit (MeshCom uses --setctry instead) */
        <ConfigSection
          anchorId="radio.lora.section"
          title={t('radioPanel.sectionLora')}
          onApply={() =>
            applyConfigWithExtra(
              t('radioPanel.sectionLora'),
              'lora',
              {
                region,
                modemPreset,
                usePreset,
                hopLimit,
                txEnabled,
                channelNum,
                overrideDutyCycle,
                overrideFrequency,
                frequencyOffset,
                paFanDisabled,
                ignoreMqtt,
                configOkToMqtt,
                ...(usePreset
                  ? {}
                  : {
                      bandwidth,
                      spreadFactor,
                      codingRate,
                      txPower,
                      sx126xRxBoostedGain: rxBoostedGain,
                    }),
              },
              loraExtra,
            )
          }
          applying={applyingSection === 'lora'}
          status={sectionStatus('lora')}
          disabled={meshtasticLoraDisabled}
        >
          {!loraConfigReady && isConnected && (
            <p className="text-xs text-orange-300/90">
              {t('radioPanel.waitingForConfigSection', { section: t('radioPanel.sectionLora') })}
            </p>
          )}
          <ConfigSelect
            anchorId="radio.lora.region"
            label={t('radioPanel.regionLabel')}
            value={region}
            options={regionOptions}
            onChange={handleRegionChange}
            disabled={meshtasticLoraDisabled || applyingSection !== null}
          />
          {hasModemPresets && (
            <ConfigToggle
              anchorId="radio.lora.usePreset"
              label={t('radioPanel.useModemPresetLabel')}
              checked={usePreset}
              onChange={setUsePreset}
              disabled={meshtasticLoraDisabled || applyingSection !== null}
              description={t('radioPanel.useModemPresetDesc')}
            />
          )}
          {usePreset ? (
            <ConfigSelect
              anchorId="radio.lora.modemPreset"
              label={t('radioPanel.modemPresetLabel')}
              value={modemPreset}
              options={modemPresetOptions}
              onChange={setModemPreset}
              disabled={meshtasticLoraDisabled || applyingSection !== null}
            />
          ) : (
            <div className="border-ink-700 space-y-4 border-l pl-3">
              <ConfigSelect
                anchorId="radio.lora.bandwidth"
                label={t('radioPanel.bandwidthLabel')}
                value={bandwidth}
                options={meshtasticBandwidthOptions}
                onChange={setBandwidth}
                disabled={meshtasticLoraDisabled || applyingSection !== null}
                tooltip={t('radioPanel.bandwidthTooltip')}
              />
              <ConfigSelect
                anchorId="radio.lora.spreadFactor"
                label={t('radioPanel.spreadFactorLabel')}
                value={spreadFactor}
                options={meshtasticSpreadFactorOptions}
                onChange={setSpreadFactor}
                disabled={meshtasticLoraDisabled || applyingSection !== null}
                description={t('radioPanel.spreadFactorDesc')}
              />
              <ConfigSelect
                anchorId="radio.lora.codingRate"
                label={t('radioPanel.codingRateLabel')}
                value={codingRate}
                options={[
                  { value: 5, label: '4/5' },
                  { value: 6, label: '4/6' },
                  { value: 7, label: '4/7' },
                  { value: 8, label: '4/8' },
                ]}
                onChange={setCodingRate}
                disabled={meshtasticLoraDisabled || applyingSection !== null}
                tooltip={t('radioPanel.codingRateTooltip')}
              />
              <ConfigNumber
                anchorId="radio.lora.txPower"
                label={t('radioPanel.txPowerLabel')}
                value={txPower}
                onChange={setTxPower}
                disabled={meshtasticLoraDisabled || applyingSection !== null}
                min={1}
                max={30}
                unit="dBm"
                description={t('radioPanel.txPowerDesc')}
                tooltip={t('radioPanel.txPowerTooltip')}
              />
              <ConfigToggle
                anchorId="radio.lora.rxBoostedGain"
                label={t('radioPanel.sx126xRxBoostedLabel')}
                checked={rxBoostedGain}
                onChange={setRxBoostedGain}
                disabled={meshtasticLoraDisabled || applyingSection !== null}
                description={t('radioPanel.sx126xRxBoostedDesc')}
              />
            </div>
          )}
          <div data-setting-anchor="radio.lora.hopLimit" className="space-y-1">
            <label htmlFor="radio-hop-limit" className="text-muted text-sm">
              {t('radioPanel.hopLimitLabel')}
            </label>
            <div className="flex items-center gap-3">
              <input
                id="radio-hop-limit"
                type="range"
                min={1}
                max={7}
                value={hopLimit}
                onChange={(e) => {
                  setHopLimit(Number(e.target.value));
                }}
                disabled={meshtasticLoraDisabled || applyingSection !== null}
                className="flex-1 accent-green-500 disabled:opacity-50"
              />
              <span className="text-ink-200 w-6 text-center font-mono text-lg">{hopLimit}</span>
            </div>
            <p className="text-muted text-xs">{t('radioPanel.hopLimitDescription')}</p>
          </div>
          <ConfigToggle
            anchorId="radio.lora.txEnabled"
            label={t('radioPanel.txEnabledLabel')}
            checked={txEnabled}
            onChange={setTxEnabled}
            disabled={meshtasticLoraDisabled || applyingSection !== null}
            description={t('radioPanel.txEnabledDesc')}
          />
          <ConfigNumber
            anchorId="radio.lora.channelNum"
            label={t('radioPanel.channelNumLabel')}
            value={channelNum}
            onChange={setChannelNum}
            disabled={meshtasticLoraDisabled || applyingSection !== null}
            min={0}
            description={t('radioPanel.channelNumDesc')}
          />
          <ConfigNumber
            anchorId="radio.lora.overrideFrequency"
            label={t('radioPanel.overrideFrequencyLabel')}
            value={overrideFrequency}
            onChange={setOverrideFrequency}
            disabled={meshtasticLoraDisabled || applyingSection !== null}
            min={0}
            unit="MHz"
            description={t('radioPanel.overrideFrequencyDesc')}
          />
          <ConfigNumber
            anchorId="radio.lora.frequencyOffset"
            label={t('radioPanel.frequencyOffsetLabel')}
            value={frequencyOffset}
            onChange={setFrequencyOffset}
            disabled={meshtasticLoraDisabled || applyingSection !== null}
            step={0.001}
            unit="MHz"
            description={t('radioPanel.frequencyOffsetDesc')}
          />
          <ConfigToggle
            anchorId="radio.lora.ignoreMqtt"
            label={t('radioPanel.ignoreMqttLabel')}
            checked={ignoreMqtt}
            onChange={setIgnoreMqtt}
            disabled={meshtasticLoraDisabled || applyingSection !== null}
            description={t('radioPanel.ignoreMqttDesc')}
          />
          <ConfigToggle
            anchorId="radio.lora.okToMqtt"
            label={t('radioPanel.configOkToMqttLabel')}
            checked={configOkToMqtt}
            onChange={setConfigOkToMqtt}
            disabled={meshtasticLoraDisabled || applyingSection !== null}
            description={t('radioPanel.configOkToMqttDesc')}
          />
          <ConfigToggle
            anchorId="radio.lora.overrideDutyCycle"
            label={t('radioPanel.overrideDutyCycleLabel')}
            checked={overrideDutyCycle}
            onChange={setOverrideDutyCycle}
            disabled={meshtasticLoraDisabled || applyingSection !== null}
            description={t('radioPanel.overrideDutyCycleDesc')}
          />
          <ConfigToggle
            anchorId="radio.lora.paFanDisabled"
            label={t('radioPanel.paFanDisabledLabel')}
            checked={paFanDisabled}
            onChange={setPaFanDisabled}
            disabled={meshtasticLoraDisabled || applyingSection !== null}
            description={t('radioPanel.paFanDisabledDesc')}
          />
          <MeshtasticExtraConfigField
            anchorId="radio.lora.ignoreIncoming"
            spec={LORA_EXTRA_FIELDS.ignoreIncoming}
            state={loraExtra}
            disabled={meshtasticLoraDisabled || applyingSection !== null}
          />
          <MeshtasticExtraConfigField
            anchorId="radio.lora.femLnaMode"
            spec={LORA_EXTRA_FIELDS.femLnaMode}
            state={loraExtra}
            disabled={meshtasticLoraDisabled || applyingSection !== null}
          />
          <MeshtasticExtraConfigField
            spec={LORA_EXTRA_FIELDS.serialHalOnly}
            state={loraExtra}
            disabled={meshtasticLoraDisabled || applyingSection !== null}
          />
        </ConfigSection>
      )}

      {/* ═══ Channels ═══ */}
      {capabilities?.hasChannelConfig !== false && (
        <ChannelSection
          channelConfigs={channelConfigs}
          onSetChannel={onSetChannel}
          onClearChannel={onClearChannel}
          onCommit={onCommit}
          disabled={disabled}
          setStatus={showPanelStatus}
          meshtasticLoraConfig={meshtasticLoraConfig}
          onApplyChannelSet={onApplyChannelSet}
          remoteChannelFailedIndices={remoteChannelFailedIndices}
          remoteChannelsTailStatus={remoteChannelsTailStatus}
          onRetryRemoteChannelsTail={onRetryRemoteChannelsTail}
        />
      )}

      {!capabilities?.hasChannelConfig && meshcoreChannels !== undefined && (
        <MeshcoreChannelSection
          channels={meshcoreChannels}
          identityId={identityId}
          radioSignature={scopeRadioSignature}
          radioScope={meshcoreFloodScopeHashtag}
          scopePresets={[...new Set([...meshcoreFloodScopePresets, ...discoveredScopeHashtags])]}
          onSetChannel={onMeshcoreSetChannel ?? (async () => {})}
          onDeleteChannel={onMeshcoreDeleteChannel ?? (async () => {})}
          onImportContactFromQr={onImportContactFromQr}
          disabled={disabled}
        />
      )}

      {capabilities?.hasXmodem &&
        configTarget?.mode !== 'remote' &&
        (onXmodemUpload || onXmodemDownload) && (
          <ConfigSection
            anchorId="radio.xmodem.transfer"
            title={t('radioPanel.xmodemSection')}
            applying={false}
            disabled={disabled}
            hideApply
          >
            <RadioXmodemSection
              configTarget={configTarget}
              isConnected={isConnected}
              onXmodemUpload={onXmodemUpload}
              onXmodemDownload={onXmodemDownload}
            />
          </ConfigSection>
        )}

      {capabilities?.hasCompanionContactManagementConfig &&
        meshcoreSelfInfo &&
        onApplyMeshcoreContactAutoAdd &&
        onMeshcoreContactsShowPublicKeysChange &&
        onMeshcoreContactsShowRefreshControlChange &&
        onMeshcoreAutoOffloadWhenFullChange &&
        onMeshcoreContactsFullAlarmDismissedChange && (
          <MeshcoreContactSettingsSection
            selfInfo={meshcoreSelfInfo}
            autoadd={meshcoreAutoadd ?? null}
            disabled={disabled}
            applying={applyingMeshcoreContactMgmt}
            meshcoreContactsShowPublicKeys={meshcoreContactsShowPublicKeys}
            onMeshcoreContactsShowPublicKeysChange={onMeshcoreContactsShowPublicKeysChange}
            meshcoreContactsShowRefreshControl={meshcoreContactsShowRefreshControl}
            onMeshcoreContactsShowRefreshControlChange={onMeshcoreContactsShowRefreshControlChange}
            meshcoreAutoOffloadWhenFull={meshcoreAutoOffloadWhenFull}
            onMeshcoreAutoOffloadWhenFullChange={onMeshcoreAutoOffloadWhenFullChange}
            meshcoreContactsFullAlarmDismissed={meshcoreContactsFullAlarmDismissed}
            onMeshcoreContactsFullAlarmDismissedChange={onMeshcoreContactsFullAlarmDismissedChange}
            onApply={async (params) => {
              setApplyingMeshcoreContactMgmt(true);
              try {
                await onApplyMeshcoreContactAutoAdd(params);
                if (onRefreshMeshcoreAutoaddFromDevice) {
                  await onRefreshMeshcoreAutoaddFromDevice();
                }
                addToast(t('radioPanel.contactManagementUpdated'), 'success');
              } catch (e) {
                console.warn(
                  'mcL0523 [RadioPanel] meshcore contact management apply failed ' +
                    errLikeToLogString(e),
                );
                addToast(
                  e instanceof Error ? e.message : t('radioPanel.contactMgmtFailed'),
                  'error',
                );
              } finally {
                setApplyingMeshcoreContactMgmt(false);
              }
            }}
            onClearAllContacts={onClearAllMeshcoreContacts}
          />
        )}

      <h3 className="border-ink-700 text-ink-200 border-t pt-4 text-xl font-semibold">
        {t('radioPanel.sectionGroupDevice')}
      </h3>

      {/* MeshCom: ICSSW node commands as first-class Radio sections (Display, GPS, Wi‑Fi, …). */}
      {capabilities?.hasMeshcomDeviceCommands && meshcomDeviceCommands ? (
        <Suspense
          fallback={
            <p className="text-muted text-sm">{t('meshcomDeviceCommands.loadingConfig')}</p>
          }
        >
          <MeshComDeviceCommandsSection
            key={identityId ?? 'meshcom-device-commands'}
            commands={meshcomDeviceCommands}
            disabled={disabled}
            onToast={addToast}
          />
        </Suspense>
      ) : null}

      {/* ═══ Device Role ═══ */}
      {capabilities?.hasDeviceRoleConfig !== false && !capabilities?.hasMeshcomDeviceCommands && (
        <ConfigSection
          anchorId="radio.device.section"
          title={t('radioPanel.sectionDeviceRole')}
          onApply={async () => {
            const applied = await applyConfigWithExtra(
              t('radioPanel.sectionDeviceRole'),
              'device',
              {
                role: deviceRole,
                rebroadcastMode,
                nodeInfoBroadcastSecs,
                doubleTapAsButtonPress,
                disableTripleClick,
                tzdef,
                ledHeartbeatDisabled,
                buttonGpio,
                buzzerGpio,
              },
              deviceExtra,
            );
            if (
              applied &&
              deviceRole === MESHTASTIC_CLIENT_MUTE_ROLE &&
              onSetModuleConfig &&
              mqttModuleConfigReady
            ) {
              const applyGen = beginSectionApply('clientMuteGps');
              const stillCurrent = () => applyGen === applyGenerationRef.current;
              try {
                clearMeshtasticClientNotification();
                await applyClientMuteGpsSuppression();
                if (!stillCurrent()) return;
                showSectionStatus('device', t('radioPanel.clientMuteGpsSuppressed'), 'success');
              } catch (err) {
                if (!stillCurrent()) return;
                console.warn(
                  'mcL0524 [RadioPanel] Client Mute GPS suppression failed ' +
                    errLikeToLogString(err),
                );
                showSectionStatus(
                  'device',
                  t('radioPanel.applyStatusFailed', {
                    message: formatMeshtasticModuleApplyError(err, t),
                  }),
                  'error',
                );
              } finally {
                if (stillCurrent()) setApplyingSection(null);
              }
            }
          }}
          applying={applyingSection === 'device'}
          status={sectionStatus('device')}
          disabled={deviceApplyDisabled}
        >
          {!deviceConfigReady && isConnected && (
            <p className="text-xs text-orange-300/90">
              {t('radioPanel.waitingForConfigSection', {
                section: t('radioPanel.sectionDeviceRole'),
              })}
            </p>
          )}
          <ConfigSelect
            anchorId="radio.device.role"
            label={t('radioPanel.roleFieldLabel')}
            value={deviceRole}
            options={deviceRoleOptions}
            onChange={setDeviceRole}
            disabled={disabled || applyingSection !== null}
            description={deviceRoleOptions.find((r) => r.value === deviceRole)?.description}
          />
          <ConfigSelect
            anchorId="radio.device.rebroadcastMode"
            label={t('radioPanel.rebroadcastModeLabel')}
            value={rebroadcastMode}
            options={rebroadcastModeOptions}
            onChange={setRebroadcastMode}
            disabled={disabled || applyingSection !== null}
            description={
              rebroadcastModeOptions.find((r) => r.value === rebroadcastMode)?.description
            }
          />
          <ConfigNumber
            anchorId="radio.device.nodeInfoInterval"
            label={t('radioPanel.nodeInfoBroadcastSecsLabel')}
            value={nodeInfoBroadcastSecs}
            onChange={setNodeInfoBroadcastSecs}
            disabled={disabled || applyingSection !== null}
            min={0}
            unit="s"
            description={t('radioPanel.nodeInfoBroadcastSecsDesc')}
          />
          <ConfigToggle
            anchorId="radio.device.doubleTap"
            label={t('radioPanel.doubleTapAsButtonPressLabel')}
            checked={doubleTapAsButtonPress}
            onChange={setDoubleTapAsButtonPress}
            disabled={disabled || applyingSection !== null}
            description={t('radioPanel.doubleTapAsButtonPressDesc')}
          />
          <ConfigToggle
            anchorId="radio.device.disableTripleClick"
            label={t('radioPanel.disableTripleClickLabel')}
            checked={disableTripleClick}
            onChange={setDisableTripleClick}
            disabled={disabled || applyingSection !== null}
            description={t('radioPanel.disableTripleClickDesc')}
          />
          <ConfigToggle
            anchorId="radio.device.ledHeartbeat"
            label={t('radioPanel.ledHeartbeatDisabledLabel')}
            checked={ledHeartbeatDisabled}
            onChange={setLedHeartbeatDisabled}
            disabled={disabled || applyingSection !== null}
            description={t('radioPanel.ledHeartbeatDisabledDesc')}
          />
          <MeshtasticExtraConfigField
            anchorId="radio.device.buzzerMode"
            spec={DEVICE_EXTRA_FIELDS.buzzerMode}
            state={deviceExtra}
            disabled={disabled || applyingSection !== null}
          />
          <ConfigNumber
            anchorId="radio.device.buttonGpio"
            label={t('radioPanel.buttonGpioLabel')}
            value={buttonGpio}
            onChange={setButtonGpio}
            disabled={disabled || applyingSection !== null}
            min={0}
            description={t('radioPanel.buttonGpioDesc')}
          />
          <ConfigNumber
            anchorId="radio.device.buzzerGpio"
            label={t('radioPanel.buzzerGpioLabel')}
            value={buzzerGpio}
            onChange={setBuzzerGpio}
            disabled={disabled || applyingSection !== null}
            min={0}
            description={t('radioPanel.buzzerGpioDesc')}
          />
          <div data-setting-anchor="radio.device.timezone" className="space-y-1">
            <label className="text-muted text-sm">{t('radioPanel.tzdefLabel')}</label>
            <input
              type="text"
              value={tzdef}
              onChange={(e) => {
                setTzdef(e.target.value);
              }}
              disabled={disabled || applyingSection !== null}
              placeholder={t('radioPanel.tzdefPlaceholder')}
              className={`${INPUT_BOX_CLASS} w-full`}
            />
            <p className="text-muted text-xs">{t('radioPanel.tzdefDesc')}</p>
          </div>
        </ConfigSection>
      )}

      {/* ═══ Position / GPS ═══ (Meshtastic / MeshCore — MeshCom uses ICSSW --setlat/--gps/…) */}
      {!capabilities?.hasMeshcomDeviceCommands && (
        <ConfigSection
          anchorId="radio.position.section"
          title={t('radioPanel.sectionPositionGps')}
          onApply={
            capabilities?.hasFullPositionConfig === false
              ? undefined
              : () =>
                  applyConfigWithExtra(
                    t('radioPanel.sectionPositionGps'),
                    'position',
                    {
                      positionBroadcastSecs,
                      gpsUpdateInterval,
                      fixedPosition,
                      gpsMode,
                      positionPrecision,
                      positionBroadcastSmartEnabled: smartPositionEnabled,
                      broadcastSmartMinimumDistance: smartPositionMinDistance,
                      broadcastSmartMinimumIntervalSecs: smartPositionMinInterval,
                    },
                    positionExtra,
                  )
          }
          applying={applyingSection === 'position'}
          status={sectionStatus('position')}
          disabled={positionApplyDisabled}
        >
          {capabilities?.hasFullPositionConfig !== false && !positionConfigReady && isConnected && (
            <p className="text-xs text-orange-300/90">
              {t('radioPanel.waitingForConfigSection', {
                section: t('radioPanel.sectionPositionGps'),
              })}
            </p>
          )}
          {capabilities?.hasFullPositionConfig !== false && (
            <>
              <ConfigNumber
                anchorId="radio.position.broadcastInterval"
                label={t('radioPanel.positionBroadcastIntervalLabel')}
                value={positionBroadcastSecs}
                onChange={setPositionBroadcastSecs}
                disabled={disabled || applyingSection !== null}
                min={0}
                max={86400}
                unit={t('radioPanel.secondsUnit')}
                description={t('radioPanel.positionBroadcastIntervalDesc')}
              />
              <ConfigNumber
                anchorId="radio.position.gpsUpdateInterval"
                label={t('radioPanel.gpsUpdateIntervalLabel')}
                value={gpsUpdateInterval}
                onChange={setGpsUpdateInterval}
                disabled={disabled || applyingSection !== null}
                min={0}
                max={86400}
                unit={t('radioPanel.secondsUnit')}
                description={t('radioPanel.gpsUpdateIntervalDesc')}
              />
              <ConfigSelect
                anchorId="radio.position.gpsMode"
                label={t('radioPanel.gpsModeLabel')}
                value={gpsMode}
                options={[
                  { value: 0, label: t('radioPanel.gpsModeDisabled') },
                  { value: 1, label: t('radioPanel.gpsModeEnabled') },
                  { value: 2, label: t('radioPanel.gpsModeNotPresent') },
                ]}
                onChange={setGpsMode}
                disabled={disabled || applyingSection !== null}
                description={t('radioPanel.gpsModeDesc')}
              />
              <ConfigNumber
                anchorId="radio.position.precision"
                label={t('radioPanel.positionPrecisionLabel')}
                value={positionPrecision}
                onChange={setPositionPrecision}
                disabled={disabled || applyingSection !== null}
                min={1}
                max={19}
                description={t('radioPanel.positionPrecisionDesc')}
              />
              <ConfigToggle
                anchorId="radio.position.smartBroadcast"
                label={t('radioPanel.smartPositionBroadcastLabel')}
                checked={smartPositionEnabled}
                onChange={setSmartPositionEnabled}
                disabled={disabled || applyingSection !== null}
                description={t('radioPanel.smartPositionBroadcastDesc')}
              />
              {smartPositionEnabled && (
                <div className="border-ink-700 space-y-4 border-l pl-3">
                  <ConfigNumber
                    anchorId="radio.position.smartMinDistance"
                    label={t('radioPanel.minDistanceTriggerLabel')}
                    value={smartPositionMinDistance}
                    onChange={setSmartPositionMinDistance}
                    disabled={disabled || applyingSection !== null}
                    min={0}
                    unit={t('radioPanel.metersUnit')}
                  />
                  <ConfigNumber
                    anchorId="radio.position.smartMinInterval"
                    label={t('radioPanel.minIntervalLabel')}
                    value={smartPositionMinInterval}
                    onChange={setSmartPositionMinInterval}
                    disabled={disabled || applyingSection !== null}
                    min={0}
                    unit={t('radioPanel.secondsUnit')}
                  />
                </div>
              )}
              <ConfigToggle
                anchorId="radio.position.fixedPosition"
                label={t('radioPanel.fixedPositionLabel')}
                checked={fixedPosition}
                onChange={setFixedPosition}
                disabled={disabled || applyingSection !== null}
                description={t('radioPanel.fixedPositionDesc')}
              />
              <MeshtasticExtraConfigField
                anchorId="radio.position.flags"
                spec={POSITION_EXTRA_FIELDS.positionFlags}
                state={positionExtra}
                disabled={disabled || applyingSection !== null}
              />
              <MeshtasticAdvancedHardwareGroup>
                <MeshtasticExtraConfigField
                  spec={POSITION_EXTRA_FIELDS.rxGpio}
                  state={positionExtra}
                  disabled={disabled || applyingSection !== null}
                />
                <MeshtasticExtraConfigField
                  spec={POSITION_EXTRA_FIELDS.txGpio}
                  state={positionExtra}
                  disabled={disabled || applyingSection !== null}
                />
                <MeshtasticExtraConfigField
                  spec={POSITION_EXTRA_FIELDS.gpsEnGpio}
                  state={positionExtra}
                  disabled={disabled || applyingSection !== null}
                />
              </MeshtasticAdvancedHardwareGroup>
            </>
          )}
          {/* For Meshtastic: lat/lon shown when fixedPosition toggle is on */}
          {/* For MeshCore: lat/lon always shown (fixed position is the only option) */}
          {(fixedPosition || capabilities?.hasFullPositionConfig === false) && (
            <div
              data-setting-anchor="radio.position.sendToDevice"
              className="border-ink-700 space-y-3 border-t pt-2"
            >
              {capabilities?.hasFullPositionConfig === false &&
                (() => {
                  const advertised = formatMeshcoreAdvertisedPositionDegrees(
                    meshcoreSelfInfo?.advLat,
                    meshcoreSelfInfo?.advLon,
                  );
                  if (!advertised) return null;
                  return (
                    <p className="text-muted text-xs">
                      {t('radioPanel.advertisedPositionLabel', {
                        lat: advertised.lat,
                        lon: advertised.lon,
                      })}
                    </p>
                  );
                })()}
              <p className="text-muted text-xs">
                {t('radioPanel.setCoordinatesHint')}
                {ourPosition && (
                  <button
                    type="button"
                    onClick={() => {
                      meshcorePositionFormDirtyRef.current = true;
                      setLatStr(String(ourPosition.lat));
                      setLonStr(String(ourPosition.lon));
                      const a = ourPosition.altitudeMeters;
                      if (a != null && Number.isFinite(a)) {
                        setAltStr(String(a));
                      }
                    }}
                    className="text-brand-green ml-2 underline hover:opacity-80"
                  >
                    {t('radioPanel.useCurrentGps')}
                  </button>
                )}
              </p>
              <div className="space-y-1">
                <label htmlFor="radio-fixed-lat" className="text-muted text-sm">
                  {t('radioPanel.latitudeLabel')}
                </label>
                <input
                  id="radio-fixed-lat"
                  type="text"
                  inputMode="decimal"
                  value={latStr}
                  onChange={(e) => {
                    meshcorePositionFormDirtyRef.current = true;
                    setLatStr(e.target.value);
                  }}
                  disabled={disabled || applyingSection !== null}
                  placeholder="0.000000"
                  className={`${INPUT_BOX_CLASS} w-36`}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="radio-fixed-lon" className="text-muted text-sm">
                  {t('radioPanel.longitudeLabel')}
                </label>
                <input
                  id="radio-fixed-lon"
                  type="text"
                  inputMode="decimal"
                  value={lonStr}
                  onChange={(e) => {
                    meshcorePositionFormDirtyRef.current = true;
                    setLonStr(e.target.value);
                  }}
                  disabled={disabled || applyingSection !== null}
                  placeholder="0.000000"
                  className={`${INPUT_BOX_CLASS} w-36`}
                />
              </div>
              {(capabilities?.hasFullPositionConfig !== false ||
                capabilities?.hasMeshcomDeviceCommands) && (
                <div className="space-y-1">
                  <label htmlFor="radio-fixed-alt" className="text-muted text-sm">
                    {t('radioPanel.altitudeMetersLabel')}
                  </label>
                  <input
                    id="radio-fixed-alt"
                    type="text"
                    inputMode="decimal"
                    value={altStr}
                    onChange={(e) => {
                      setAltStr(e.target.value);
                    }}
                    disabled={disabled || applyingSection !== null}
                    placeholder="0"
                    className={`${INPUT_BOX_CLASS} w-36`}
                  />
                </div>
              )}
              <button
                type="button"
                onClick={async () => {
                  if (!onSendPositionToDevice) return;
                  const lat = parseFloat(latStr);
                  const lon = parseFloat(lonStr);
                  const alt = parseFloat(altStr);
                  if (!isFinite(lat) || !isFinite(lon)) {
                    addToast(t('radioPanel.invalidCoordinates'), 'error');
                    return;
                  }
                  try {
                    await onSendPositionToDevice(lat, lon, isFinite(alt) ? alt : 0);
                    syncedMeshcoreAdvertRef.current = {
                      lat: String(lat),
                      lon: String(lon),
                    };
                    meshcorePositionFormDirtyRef.current = false;
                    addToast(t('radioPanel.positionSent'), 'success');
                  } catch (err) {
                    console.warn(
                      'mcL0525 [RadioPanel] send position to device failed ' +
                        errLikeToLogString(err),
                    );
                    if (isMeshtasticSendCutOff(err)) return;
                    addToast(
                      capabilities?.hasCompanionContactManagementConfig
                        ? t('radioPanel.meshcoreGpsFailed', {
                            message: err instanceof Error ? err.message : t('common.unknown'),
                          })
                        : t('radioPanel.actionFailed', {
                            message: err instanceof Error ? err.message : t('common.unknown'),
                          }),
                      'error',
                    );
                  }
                }}
                disabled={disabled || !onSendPositionToDevice || !locationSendAllowed}
                title={
                  !locationSendAllowed ? t('radioPanel.sendPositionDisabledShareOff') : undefined
                }
                className={buttonClassName('primary', 'md')}
              >
                {t('radioPanel.sendPositionToDevice')}
              </button>
            </div>
          )}
        </ConfigSection>
      )}

      {/* ═══ Power ═══ */}
      {capabilities?.hasPowerConfig !== false && !capabilities?.hasMeshcomDeviceCommands && (
        <ConfigSection
          anchorId="radio.power.section"
          title={t('radioPanel.sectionPower')}
          onApply={() =>
            applyConfigWithExtra(
              t('radioPanel.sectionPower'),
              'power',
              {
                isPowerSaving,
                minWakeSecs,
                waitBluetoothSecs,
                sdsSecs,
                lsSecs,
                onBatteryShutdownAfterSecs,
              },
              powerExtra,
            )
          }
          applying={applyingSection === 'power'}
          status={sectionStatus('power')}
          disabled={powerApplyDisabled}
        >
          {!powerConfigReady && isConnected && (
            <p className="text-xs text-orange-300/90">
              {t('radioPanel.waitingForConfigSection', { section: t('radioPanel.sectionPower') })}
            </p>
          )}
          <ConfigToggle
            anchorId="radio.power.powerSaving"
            label={t('radioPanel.powerSavingModeLabel')}
            checked={isPowerSaving}
            onChange={setIsPowerSaving}
            disabled={disabled || applyingSection !== null}
            description={t('radioPanel.powerSavingModeDesc')}
          />
          <ConfigNumber
            anchorId="radio.power.minWake"
            label={t('radioPanel.minWakeDurationLabel')}
            value={minWakeSecs}
            onChange={setMinWakeSecs}
            disabled={disabled || applyingSection !== null}
            min={0}
            unit={t('radioPanel.secondsUnit')}
            description={t('radioPanel.minWakeDurationDesc')}
          />
          <ConfigNumber
            anchorId="radio.power.bluetoothIdle"
            label={t('radioPanel.bluetoothIdleTimeoutLabel')}
            value={waitBluetoothSecs}
            onChange={setWaitBluetoothSecs}
            disabled={disabled || applyingSection !== null}
            min={0}
            unit={t('radioPanel.secondsUnit')}
            description={t('radioPanel.bluetoothIdleTimeoutDesc')}
          />
          <ConfigNumber
            anchorId="radio.power.superDeepSleep"
            label={t('radioPanel.superDeepSleepLabel')}
            value={sdsSecs}
            onChange={setSdsSecs}
            disabled={disabled || applyingSection !== null}
            min={0}
            unit={t('radioPanel.secondsUnit')}
            description={t('radioPanel.superDeepSleepDesc')}
          />
          <ConfigNumber
            anchorId="radio.power.lightSleep"
            label={t('radioPanel.lightSleepDurationLabel')}
            value={lsSecs}
            onChange={setLsSecs}
            disabled={disabled || applyingSection !== null}
            min={0}
            unit={t('radioPanel.secondsUnit')}
            description={t('radioPanel.lightSleepDurationDesc')}
          />
          <ConfigNumber
            anchorId="radio.power.batteryShutdown"
            label={t('radioPanel.batteryShutdownLabel')}
            value={onBatteryShutdownAfterSecs}
            onChange={setOnBatteryShutdownAfterSecs}
            disabled={disabled || applyingSection !== null}
            min={0}
            unit={t('radioPanel.secondsUnit')}
            description={t('radioPanel.batteryShutdownDesc')}
          />
          <MeshtasticAdvancedHardwareGroup>
            <MeshtasticExtraConfigField
              spec={POWER_EXTRA_FIELDS.adcMultiplierOverride}
              state={powerExtra}
              disabled={disabled || applyingSection !== null}
            />
            <MeshtasticExtraConfigField
              spec={POWER_EXTRA_FIELDS.deviceBatteryInaAddress}
              state={powerExtra}
              disabled={disabled || applyingSection !== null}
            />
            <MeshtasticExtraConfigField
              spec={POWER_EXTRA_FIELDS.powermonEnables}
              state={powerExtra}
              disabled={disabled || applyingSection !== null}
            />
          </MeshtasticAdvancedHardwareGroup>
        </ConfigSection>
      )}

      {capabilities?.hasCompanionTelemetryPrivacyConfig &&
        meshcoreSelfInfo &&
        meshcoreContactsForTelemetry &&
        onApplyMeshcoreTelemetryPrivacy && (
          <MeshcoreTelemetryPrivacySection
            selfInfo={meshcoreSelfInfo}
            contacts={meshcoreContactsForTelemetry}
            disabled={disabled}
            applying={applyingMeshcoreTelemetryPrivacy}
            onApply={async (modes) => {
              setApplyingMeshcoreTelemetryPrivacy(true);
              try {
                await onApplyMeshcoreTelemetryPrivacy(modes);
                addToast(t('radioPanel.telemetryPrivacyUpdated'), 'success');
              } catch (e) {
                console.warn(
                  'mcL0526 [RadioPanel] meshcore telemetry privacy apply failed ' +
                    errLikeToLogString(e),
                );
                addToast(
                  e instanceof Error ? e.message : t('radioPanel.telemetryPrivacyFailed'),
                  'error',
                );
              } finally {
                setApplyingMeshcoreTelemetryPrivacy(false);
              }
            }}
          />
        )}

      {capabilities?.hasCompanionCli && meshcoreCompanionCli && (
        <MeshcoreCompanionCliSection
          key={identityId ?? 'meshcore-companion-cli'}
          cli={meshcoreCompanionCli}
          disabled={disabled}
          radioKey={meshcoreRadioKey}
          onToast={addToast}
        />
      )}

      {/* ═══ WiFi / Network ═══ */}
      {capabilities?.hasWifiConfig !== false && !capabilities?.hasMeshcomDeviceCommands && (
        <ConfigSection
          anchorId="radio.wifi.section"
          title={t('radioPanel.sectionWifi')}
          onApply={() =>
            applyConfigWithExtra(
              t('radioPanel.sectionWifi'),
              'network',
              {
                wifiEnabled,
                wifiSsid,
                wifiPsk,
                ntpServer,
                ethEnabled,
              },
              networkExtra,
            )
          }
          applying={applyingSection === 'network'}
          status={sectionStatus('network')}
          disabled={networkApplyDisabled}
        >
          {!networkConfigReady && isConnected && (
            <p className="text-xs text-orange-300/90">
              {t('radioPanel.waitingForConfigSection', { section: t('radioPanel.sectionWifi') })}
            </p>
          )}
          <ConfigToggle
            anchorId="radio.wifi.enabled"
            label={t('radioPanel.wifiEnabledLabel')}
            checked={wifiEnabled}
            onChange={setWifiEnabled}
            disabled={disabled || applyingSection !== null}
            description={t('radioPanel.wifiEnabledDesc')}
          />
          <div data-setting-anchor="radio.wifi.ssid" className="space-y-1">
            <label htmlFor="radio-wifi-ssid" className="text-muted text-sm">
              {t('radioPanel.wifiSsidLabel')}
            </label>
            <input
              id="radio-wifi-ssid"
              type="text"
              value={wifiSsid}
              onChange={(e) => {
                setWifiSsid(e.target.value);
              }}
              disabled={disabled || !wifiEnabled || applyingSection !== null}
              placeholder={t('radioPanel.networkNamePlaceholder')}
              maxLength={33}
              className={`${INPUT_BOX_CLASS} w-full`}
            />
          </div>
          <WifiPasswordField
            value={wifiPsk}
            onChange={setWifiPsk}
            disabled={disabled || !wifiEnabled || applyingSection !== null}
          />
          <div data-setting-anchor="radio.wifi.ntpServer" className="space-y-1">
            <label htmlFor="radio-ntp-server" className="text-muted text-sm">
              {t('radioPanel.ntpServerLabel')}
            </label>
            <input
              id="radio-ntp-server"
              type="text"
              value={ntpServer}
              onChange={(e) => {
                setNtpServer(e.target.value);
              }}
              disabled={disabled || applyingSection !== null}
              placeholder="0.pool.ntp.org"
              className={`${INPUT_BOX_CLASS} w-full`}
            />
            <p className="text-muted text-xs">{t('radioPanel.ntpHint')}</p>
          </div>
          <ConfigToggle
            anchorId="radio.wifi.ethernet"
            label={t('radioPanel.ethernetEnabledLabel')}
            checked={ethEnabled}
            onChange={setEthEnabled}
            disabled={disabled || applyingSection !== null}
            description={t('radioPanel.ethernetEnabledDesc')}
          />
          <MeshtasticExtraConfigField
            anchorId="radio.wifi.addressMode"
            spec={NETWORK_EXTRA_FIELDS.addressMode}
            state={networkExtra}
            disabled={disabled || applyingSection !== null}
          />
          {networkExtra.values.addressMode === MESHTASTIC_ADDRESS_MODE_STATIC && (
            <div className="border-ink-700 space-y-4 border-l pl-3">
              <MeshtasticExtraConfigField
                spec={NETWORK_EXTRA_FIELDS.ip}
                state={networkExtra}
                disabled={disabled || applyingSection !== null}
              />
              <MeshtasticExtraConfigField
                spec={NETWORK_EXTRA_FIELDS.gateway}
                state={networkExtra}
                disabled={disabled || applyingSection !== null}
              />
              <MeshtasticExtraConfigField
                spec={NETWORK_EXTRA_FIELDS.subnet}
                state={networkExtra}
                disabled={disabled || applyingSection !== null}
              />
              <MeshtasticExtraConfigField
                spec={NETWORK_EXTRA_FIELDS.dns}
                state={networkExtra}
                disabled={disabled || applyingSection !== null}
              />
            </div>
          )}
          <MeshtasticExtraConfigField
            anchorId="radio.wifi.rsyslog"
            spec={NETWORK_EXTRA_FIELDS.rsyslogServer}
            state={networkExtra}
            disabled={disabled || applyingSection !== null}
          />
          <MeshtasticExtraConfigField
            spec={NETWORK_EXTRA_FIELDS.enabledProtocols}
            state={networkExtra}
            disabled={disabled || applyingSection !== null}
          />
          <MeshtasticExtraConfigField
            spec={NETWORK_EXTRA_FIELDS.ipv6Enabled}
            state={networkExtra}
            disabled={disabled || applyingSection !== null}
          />
        </ConfigSection>
      )}

      {/* ═══ Display ═══ */}
      {capabilities?.hasDisplayConfig !== false && !capabilities?.hasMeshcomDeviceCommands && (
        <ConfigSection
          anchorId="radio.display.section"
          title={t('radioPanel.sectionDisplay')}
          onApply={() =>
            applyConfigWithExtra(
              t('radioPanel.sectionDisplay'),
              'display',
              {
                screenOnSecs,
                units: displayUnits,
                autoScreenCarouselSecs,
                flipScreen,
                oled,
                displaymode,
                headingBold,
                wakeOnTapOrMotion,
                use12hClock,
                useLongNodeName,
                enableMessageBubbles,
              },
              displayExtra,
            )
          }
          applying={applyingSection === 'display'}
          status={sectionStatus('display')}
          disabled={displayApplyDisabled}
        >
          {!displayConfigReady && isConnected && (
            <p className="text-xs text-orange-300/90">
              {t('radioPanel.waitingForConfigSection', { section: t('radioPanel.sectionDisplay') })}
            </p>
          )}
          <ConfigNumber
            anchorId="radio.display.screenOn"
            label={t('radioPanel.screenOnDurationLabel')}
            value={screenOnSecs}
            onChange={setScreenOnSecs}
            disabled={disabled || applyingSection !== null}
            min={0}
            max={3600}
            unit={t('radioPanel.secondsUnit')}
            description={t('radioPanel.screenOnDurationDesc')}
          />
          <ConfigSelect
            anchorId="radio.display.units"
            label={t('radioPanel.displayUnitsFieldLabel')}
            value={displayUnits}
            options={displayUnitOptions}
            onChange={(v) => {
              setDisplayUnits(v);
              syncAppUnitsFromMeshtasticDisplayUnits(v);
            }}
            disabled={disabled || applyingSection !== null}
          />
          <ConfigNumber
            anchorId="radio.display.carousel"
            label={t('radioPanel.autoScreenCarouselSecsLabel')}
            value={autoScreenCarouselSecs}
            onChange={setAutoScreenCarouselSecs}
            disabled={disabled || applyingSection !== null}
            min={0}
            max={3600}
            unit={t('radioPanel.secondsUnit')}
            description={t('radioPanel.autoScreenCarouselSecsDesc')}
          />
          <ConfigSelect
            anchorId="radio.display.oledType"
            label={t('radioPanel.oledTypeLabel')}
            value={oled}
            options={oledTypeOptions}
            onChange={setOled}
            disabled={disabled || applyingSection !== null}
          />
          <ConfigSelect
            anchorId="radio.display.mode"
            label={t('radioPanel.displayModeLabel')}
            value={displaymode}
            options={displayModeOptions}
            onChange={setDisplaymode}
            disabled={disabled || applyingSection !== null}
          />
          <ConfigToggle
            anchorId="radio.display.flipScreen"
            label={t('radioPanel.flipScreenLabel')}
            checked={flipScreen}
            onChange={setFlipScreen}
            disabled={disabled || applyingSection !== null}
            description={t('radioPanel.flipScreenDesc')}
          />
          <ConfigToggle
            anchorId="radio.display.headingBold"
            label={t('radioPanel.headingBoldLabel')}
            checked={headingBold}
            onChange={setHeadingBold}
            disabled={disabled || applyingSection !== null}
          />
          <ConfigToggle
            anchorId="radio.display.wakeOnTap"
            label={t('radioPanel.wakeOnTapOrMotionLabel')}
            checked={wakeOnTapOrMotion}
            onChange={setWakeOnTapOrMotion}
            disabled={disabled || applyingSection !== null}
            description={t('radioPanel.wakeOnTapOrMotionDesc')}
          />
          <ConfigToggle
            anchorId="radio.display.use12hClock"
            label={t('radioPanel.use12hClockLabel')}
            checked={use12hClock}
            onChange={setUse12hClock}
            disabled={disabled || applyingSection !== null}
          />
          <ConfigToggle
            anchorId="radio.display.longNodeName"
            label={t('radioPanel.useLongNodeNameLabel')}
            checked={useLongNodeName}
            onChange={setUseLongNodeName}
            disabled={disabled || applyingSection !== null}
            description={t('radioPanel.useLongNodeNameDesc')}
          />
          <ConfigToggle
            anchorId="radio.display.messageBubbles"
            label={t('radioPanel.enableMessageBubblesLabel')}
            checked={enableMessageBubbles}
            onChange={setEnableMessageBubbles}
            disabled={disabled || applyingSection !== null}
            description={t('radioPanel.enableMessageBubblesDesc')}
          />
          <MeshtasticExtraConfigField
            anchorId="radio.display.compass"
            spec={DISPLAY_EXTRA_FIELDS.compassNorthTop}
            state={displayExtra}
            disabled={disabled || applyingSection !== null}
          />
          <MeshtasticExtraConfigField
            spec={DISPLAY_EXTRA_FIELDS.compassOrientation}
            state={displayExtra}
            disabled={disabled || applyingSection !== null}
          />
        </ConfigSection>
      )}

      {/* ═══ Bluetooth ═══ */}
      {capabilities?.hasBluetoothConfig !== false && !capabilities?.hasMeshcomDeviceCommands && (
        <ConfigSection
          anchorId="radio.bluetooth.section"
          title={t('radioPanel.sectionBluetooth')}
          onApply={() => {
            const fixedPin = parseMeshtasticBluetoothPin(btFixedPin);
            if (fixedPin === null) return;
            void applyConfig(t('radioPanel.sectionBluetooth'), 'bluetooth', {
              enabled: btEnabled,
              mode: btPairingMode,
              fixedPin,
            });
          }}
          applying={applyingSection === 'bluetooth'}
          status={sectionStatus('bluetooth')}
          disabled={bluetoothApplyDisabled}
        >
          {!bluetoothConfigReady && isConnected && (
            <p className="text-xs text-orange-300/90">
              {t('radioPanel.waitingForConfigSection', {
                section: t('radioPanel.sectionBluetooth'),
              })}
            </p>
          )}
          <ConfigToggle
            anchorId="radio.bluetooth.enabled"
            label={t('radioPanel.bluetoothEnabled')}
            checked={btEnabled}
            onChange={setBtEnabled}
            disabled={disabled || applyingSection !== null}
            description={t('radioPanel.bluetoothToggleDesc')}
          />
          <ConfigSelect
            anchorId="radio.bluetooth.pairingMode"
            label={t('radioPanel.btPairingModeLabel')}
            value={btPairingMode}
            options={btPairingModeOptions}
            onChange={setBtPairingMode}
            disabled={disabled || applyingSection !== null || !btEnabled}
          />
          <ConfigBluetoothPin
            anchorId="radio.bluetooth.pin"
            label={t('radioPanel.pairingPin')}
            value={btFixedPin}
            onChange={setBtFixedPin}
            disabled={disabled || applyingSection !== null || !btEnabled || btPairingMode !== 1}
            description={t('radioPanel.pairingPinDesc')}
          />
        </ConfigSection>
      )}

      {/* Status for actions outside a section's Apply button (section results render inline) */}
      {status?.section === null && <StatusMessage status={status} />}

      {/* Device Actions (MeshCore) — non-destructive commands */}
      {(onSendAdvert ||
        onSendZeroHopAdvert ||
        onSyncClock ||
        capabilities?.hasCompanionContactManagementConfig) && (
        <div className="space-y-3">
          <h3 className="text-muted text-sm font-medium">{t('radioPanel.deviceActions')}</h3>
          <div className="border-ink-700 bg-ink-800/50 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2">
            {onSendAdvert && (
              <button
                type="button"
                data-setting-anchor="radio.actions.floodAdvert"
                onClick={() => void handleSendAdvert()}
                disabled={!isConnected || advertLoading || zeroHopAdvertLoading}
                className="bg-brand-green/20 text-brand-green border-brand-green/30 hover:bg-brand-green/30 rounded border px-3 py-1 text-xs font-medium transition-colors disabled:opacity-40"
                aria-label={t('radioPanel.floodAdvertButton')}
              >
                {advertLoading ? (
                  <span className="border-brand-green inline-block h-3 w-3 animate-spin rounded-full border border-t-transparent" />
                ) : (
                  t('radioPanel.floodAdvertButton')
                )}
              </button>
            )}
            {onSendZeroHopAdvert && (
              <button
                type="button"
                data-setting-anchor="radio.actions.zeroHopAdvert"
                onClick={() => void handleSendZeroHopAdvert()}
                disabled={!isConnected || zeroHopAdvertLoading || advertLoading}
                className="rounded border border-teal-700 bg-teal-900/40 px-3 py-1 text-xs font-medium text-teal-300 transition-colors hover:bg-teal-800/50 disabled:opacity-40"
                aria-label={t('radioPanel.zeroHopAdvertButton')}
              >
                {zeroHopAdvertLoading ? (
                  <span className="inline-block h-3 w-3 animate-spin rounded-full border border-teal-400 border-t-transparent" />
                ) : (
                  t('radioPanel.zeroHopAdvertButton')
                )}
              </button>
            )}
            {onSyncClock && (
              <button
                type="button"
                data-setting-anchor="radio.actions.syncClock"
                onClick={() => void handleSyncClock()}
                disabled={!isConnected || syncClockLoading}
                className={buttonClassName('secondary', 'sm')}
              >
                {syncClockLoading ? (
                  <span className="inline-block h-3 w-3 animate-spin rounded-full border border-indigo-400 border-t-transparent" />
                ) : (
                  t('radioPanel.syncClockButton')
                )}
              </button>
            )}
            {capabilities?.hasCompanionContactManagementConfig && (
              <ContactCountBadge
                onRefreshContacts={onRefreshContacts}
                onOffloadContactsFromRadio={onOffloadContactsFromRadio}
              />
            )}
          </div>
        </div>
      )}

      {capabilities?.hasCompanionContactManagementConfig && (
        <>
          <div className="space-y-2">
            <h3 className="text-muted text-sm font-medium">
              {t('appPanel.meshcoreOpenWireExperimentalTitle')}
            </h3>
            <div
              data-setting-anchor="radio.experimental.openWireCompat"
              className="space-y-3 rounded-lg border border-orange-700 bg-orange-900/30 px-4 py-3"
            >
              <div className="flex items-start gap-2">
                <input
                  type="checkbox"
                  id="meshcoreOpenWireCompat"
                  checked={meshcoreOpenWireCompatEnabled}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setMeshcoreOpenWireCompatEnabled(next);
                    mergeAppSetting(
                      'meshcoreOpenWireCompatEnabled',
                      next,
                      'RadioPanel meshcoreOpenWire',
                    );
                  }}
                  aria-label={t('appPanel.meshcoreOpenWireCompatLabel')}
                  className="accent-brand-green mt-0.5"
                />
                <label
                  htmlFor="meshcoreOpenWireCompat"
                  className="flex-1 cursor-pointer text-sm text-orange-100"
                >
                  {t('appPanel.meshcoreOpenWireCompatLabel')}
                </label>
              </div>
              <p className="text-xs leading-relaxed text-orange-300/90">
                {t('appPanel.meshcoreOpenWireCompatHint')}
              </p>
              <div data-setting-anchor="radio.experimental.reactionWire" className="space-y-1">
                <label htmlFor="meshcoreReactionWire" className="block text-xs text-orange-100">
                  {t('appPanel.meshcoreReactionWireLabel')}
                </label>
                <select
                  id="meshcoreReactionWire"
                  className={SELECT_BOX_CLASS}
                  value={meshcoreReactionWire}
                  onChange={(e) => {
                    const next = e.target.value;
                    if (
                      next !== 'official' &&
                      next !== 'meshcore-open' &&
                      next !== 'meshcore-one'
                    ) {
                      return;
                    }
                    setMeshcoreReactionWire(next);
                    mergeAppSetting(
                      'meshcoreReactionWire',
                      next,
                      'RadioPanel meshcoreReactionWire',
                    );
                  }}
                  aria-label={t('appPanel.meshcoreReactionWireLabel')}
                >
                  <option value="official">{t('appPanel.meshcoreReactionWireOfficial')}</option>
                  <option value="meshcore-open">{t('appPanel.meshcoreReactionWireOpen')}</option>
                  <option value="meshcore-one">{t('appPanel.meshcoreReactionWireOne')}</option>
                </select>
                <p className="text-xs leading-relaxed text-orange-300/90">
                  {t('appPanel.meshcoreReactionWireHint')}
                </p>
              </div>
            </div>
          </div>
          <div className="space-y-2">
            <h3 className="text-muted text-sm font-medium">
              {t('appPanel.meshcorePathHashExperimentalTitle')}
            </h3>
            <div
              data-setting-anchor="radio.experimental.pathHashMode"
              className="space-y-3 rounded-lg border border-orange-700 bg-orange-900/30 px-4 py-3"
            >
              <label htmlFor="meshcore-path-hash-mode" className="text-sm text-orange-100">
                {t('appPanel.meshcorePathHashModeLabel')}
              </label>
              <select
                id="meshcore-path-hash-mode"
                value={meshcorePathHashMode}
                onChange={(e) => {
                  const raw = Number.parseInt(e.target.value, 10);
                  if (!isMeshcorePathHashMode(raw)) return;
                  pathHashModeUserChangedRef.current = true;
                  setMeshcorePathHashMode(raw);
                  mergeAppSetting('meshcorePathHashMode', raw, 'RadioPanel meshcorePathHash');
                  if (isConnected && onApplyMeshcorePathHashMode) {
                    void onApplyMeshcorePathHashMode(raw).catch((err: unknown) => {
                      addToast(
                        t('appPanel.meshcorePathHashApplyFailed', {
                          message: err instanceof Error ? err.message : t('common.unknown'),
                        }),
                        'error',
                      );
                    });
                  }
                }}
                aria-label={t('appPanel.meshcorePathHashModeLabel')}
                className={`${SELECT_BOX_CLASS} w-full max-w-md`}
              >
                <option value={0}>{t('appPanel.meshcorePathHashMode1Byte')}</option>
                <option value={1}>{t('appPanel.meshcorePathHashMode2Byte')}</option>
                <option value={2}>{t('appPanel.meshcorePathHashMode3Byte')}</option>
              </select>
              {deviceReportedPathHashMode != null && isConnected ? (
                <p className="text-xs text-orange-200/90">
                  {t('appPanel.meshcorePathHashDeviceReported', {
                    mode:
                      deviceReportedPathHashMode === 0
                        ? t('appPanel.meshcorePathHashModeShort0')
                        : deviceReportedPathHashMode === 1
                          ? t('appPanel.meshcorePathHashModeShort1')
                          : t('appPanel.meshcorePathHashModeShort2'),
                  })}
                </p>
              ) : null}
              <p className="text-xs leading-relaxed text-orange-300/90">
                {t('appPanel.meshcorePathHashModeHint')}
              </p>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function radioChannelSecurityLabel(t: Translate, cfg: ChannelConfig): string {
  const level = channelSecurityLevel(cfg);
  switch (level) {
    case 'encrypted':
      return t('radioPanel.aesEncryptedTooltip');
    case 'open-location-uplink':
      return t('radioPanel.securityOpenLocationUplinkTooltip');
    case 'open-location':
      return t('radioPanel.securityOpenLocationTooltip');
    case 'open':
      return t('radioPanel.securityNoEncryptionTooltip');
  }
}

// ─── Channel URL import / export (Meshtastic) ───────────────────
function ChannelUrlImportExport({
  channelConfigs,
  meshtasticLoraConfig,
  onApplyChannelSet,
  disabled,
  setStatus,
}: {
  channelConfigs: ChannelConfig[];
  meshtasticLoraConfig?: MeshtasticLoraConfig | null;
  onApplyChannelSet?: (
    parsed: ParsedChannelSet,
    options?: { applyLora?: boolean },
  ) => Promise<ApplyChannelSetResult>;
  disabled: boolean;
  setStatus: (message: string, kind: StatusKind) => void;
}) {
  const { t } = useTranslation();
  const [includeSecondary, setIncludeSecondary] = useState(true);
  const [httpsUrl, setHttpsUrl] = useState('');
  const [meshtasticUrl, setMeshtasticUrl] = useState('');
  const [importUrl, setImportUrl] = useState('');
  const [parsed, setParsed] = useState<ParsedChannelSet | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [applyLoraOnAdd, setApplyLoraOnAdd] = useState(false);
  const [applying, setApplying] = useState(false);
  const [confirmApply, setConfirmApply] = useState<ParsedChannelSet | null>(null);

  const channelRowsForExport = useMemo(
    () =>
      channelConfigs.map((c) => ({
        index: c.index,
        role: c.role,
        name: c.name,
        psk: c.psk,
        uplinkEnabled: c.uplinkEnabled,
        downlinkEnabled: c.downlinkEnabled,
        positionPrecision: c.positionPrecision,
      })),
    [channelConfigs],
  );

  const handleGenerate = () => {
    try {
      const urls = generateConfigUrl(channelRowsForExport, meshtasticLoraConfig ?? undefined, {
        includeAll: includeSecondary,
      });
      setHttpsUrl(urls.httpsUrl);
      setMeshtasticUrl(urls.meshtasticUrl);
    } catch (e) {
      console.debug('[RadioPanel] channel URL export failed ' + errLikeToLogString(e));
      if (e instanceof MeshtasticUrlError && e.message.includes('No channels selected')) {
        setStatus(t('radioPanel.channelUrl.noChannelsToExport'), 'error');
      } else {
        const msg = e instanceof Error ? e.message : t('common.unknown');
        setStatus(t('radioPanel.channelUrl.exportFailed', { message: msg }), 'error');
      }
    }
  };

  const handleCopy = async (text: string) => {
    if (!text) return;
    try {
      await writeClipboardText(text);
      setStatus(t('radioPanel.channelUrl.copied'), 'success');
    } catch (e) {
      console.warn('mcL0527 [RadioPanel] channel URL copy failed ' + errLikeToLogString(e));
      setStatus(t('radioPanel.channelUrl.copyFailed'), 'error');
    }
  };

  useEffect(() => {
    const trimmed = importUrl.trim();
    if (!trimmed) {
      setParsed(null);
      setParseError(null);
      return;
    }
    const timer = window.setTimeout(() => {
      try {
        setParsed(parseConfigUrl(trimmed));
        setParseError(null);
      } catch (e) {
        console.debug('[renderer/components/RadioPanel] catch:', e);

        setParsed(null);
        setParseError(
          e instanceof MeshtasticUrlError
            ? t('radioPanel.channelUrl.parseFailed', { message: e.message })
            : t('radioPanel.channelUrl.parseFailed', { message: t('common.unknown') }),
        );
      }
    }, 300);
    return () => {
      window.clearTimeout(timer);
    };
  }, [importUrl, t]);

  useEffect(() => {
    const applyChannelUrl = (raw: unknown) => {
      let url = '';
      let settle: ((outcome: 'accepted' | 'rejected') => void) | undefined;
      if (typeof raw === 'string') {
        url = raw.trim();
      } else if (raw && typeof raw === 'object' && 'url' in raw) {
        const detail = raw as { url?: unknown; settle?: (o: 'accepted' | 'rejected') => void };
        url = typeof detail.url === 'string' ? detail.url.trim() : '';
        settle = detail.settle;
      }
      if (!url) {
        settle?.('rejected');
        return;
      }
      setImportUrl(url);
      settle?.('accepted');
    };

    const pending = takePendingMeshtasticChannelQr();
    if (pending) applyChannelUrl(pending.url);

    const onChannelDeepLink = (ev: Event) => {
      applyChannelUrl((ev as CustomEvent<unknown>).detail);
    };
    window.addEventListener('mesh-client:meshtasticChannelUrl', onChannelDeepLink);
    return () => {
      window.removeEventListener('mesh-client:meshtasticChannelUrl', onChannelDeepLink);
    };
  }, []);

  const runApply = async (target: ParsedChannelSet) => {
    if (!onApplyChannelSet) return;
    setApplying(true);
    try {
      const result = await onApplyChannelSet(target, {
        applyLora: target.mode === 'replace' ? true : applyLoraOnAdd,
      });
      if (result.skipped.length > 0) {
        setStatus(
          t('radioPanel.channelUrl.applySuccessWithSkipped', {
            applied: result.appliedCount,
            skipped: result.skipped.length,
          }),
          'success',
        );
      } else {
        setStatus(t('radioPanel.channelUrl.applySuccess'), 'success');
      }
      setImportUrl('');
      setConfirmApply(null);
    } catch (e) {
      console.warn('mcL0528 [RadioPanel] apply channel URL failed ' + errLikeToLogString(e));
      setStatus(
        t('radioPanel.channelUrl.applyFailed', {
          message: e instanceof Error ? e.message : t('common.unknown'),
        }),
        'error',
      );
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="border-ink-700/80 space-y-4 border-t pt-3">
      <h4 className="text-ink-300 text-sm font-medium">
        {t('radioPanel.channelUrl.sectionTitle')}
      </h4>

      <div data-setting-anchor="radio.channels.shareUrl" className="space-y-2">
        <p className="text-muted text-xs font-medium">{t('radioPanel.channelUrl.exportTitle')}</p>
        <label className="text-ink-300 flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={includeSecondary}
            onChange={(e) => {
              setIncludeSecondary(e.target.checked);
            }}
            disabled={disabled}
            className="rounded"
          />
          {t('radioPanel.channelUrl.includeSecondary')}
        </label>
        {!meshtasticLoraConfig && (
          <p className="text-xs text-orange-500/90">
            {t('radioPanel.channelUrl.loraMissingWarning')}
          </p>
        )}
        <button
          type="button"
          onClick={handleGenerate}
          disabled={disabled}
          className="bg-secondary-dark disabled:text-muted text-ink-200 hover:bg-ink-600 rounded-lg px-3 py-1.5 text-sm disabled:opacity-50"
          aria-label={t('radioPanel.channelUrl.generateLink')}
        >
          {t('radioPanel.channelUrl.generateLink')}
        </button>
        {httpsUrl && (
          <div className="space-y-2">
            <div className="space-y-1">
              <label className="text-muted text-xs">
                {t('radioPanel.channelUrl.httpsUrlLabel')}
              </label>
              <input
                readOnly
                value={httpsUrl}
                className={`${INPUT_BOX_SM_CLASS} w-full font-mono`}
                aria-label={t('radioPanel.channelUrl.httpsUrlLabel')}
              />
              <button
                type="button"
                onClick={() => {
                  void handleCopy(httpsUrl);
                }}
                className="text-bright-green text-xs hover:underline"
                aria-label={t('radioPanel.channelUrl.copyHttps')}
              >
                {t('radioPanel.channelUrl.copyHttps')}
              </button>
            </div>
            <div className="space-y-1">
              <label className="text-muted text-xs">
                {t('radioPanel.channelUrl.meshtasticUrlLabel')}
              </label>
              <input
                readOnly
                value={meshtasticUrl}
                className={`${INPUT_BOX_SM_CLASS} w-full font-mono`}
                aria-label={t('radioPanel.channelUrl.meshtasticUrlLabel')}
              />
              <button
                type="button"
                onClick={() => {
                  void handleCopy(meshtasticUrl);
                }}
                className="text-bright-green text-xs hover:underline"
                aria-label={t('radioPanel.channelUrl.copyMeshtastic')}
              >
                {t('radioPanel.channelUrl.copyMeshtastic')}
              </button>
            </div>
            <div className="space-y-1">
              <p className="text-muted text-xs">{t('radioPanel.channelUrl.qrHeading')}</p>
              <QrCodeImage
                value={httpsUrl}
                ariaLabel={t('radioPanel.channelUrl.qrAria')}
                size={160}
              />
            </div>
          </div>
        )}
      </div>

      <div data-setting-anchor="radio.channels.importUrl" className="space-y-2">
        <p className="text-muted text-xs font-medium">{t('radioPanel.channelUrl.importTitle')}</p>
        <label className="text-muted text-xs">{t('radioPanel.channelUrl.pasteUrlLabel')}</label>
        <input
          type="text"
          value={importUrl}
          onChange={(e) => {
            setImportUrl(e.target.value);
          }}
          placeholder={t('radioPanel.channelUrl.pasteUrlPlaceholder')}
          disabled={disabled || applying}
          className={`${INPUT_BOX_CLASS} w-full`}
          aria-label={t('radioPanel.channelUrl.pasteUrlLabel')}
        />
        {parseError && <p className="text-xs text-red-400">{parseError}</p>}
        {parsed && (
          <div className="bg-deep-black/40 border-ink-700/60 space-y-2 rounded-lg border p-3 text-xs">
            <span
              className={`inline-block rounded px-2 py-0.5 font-medium ${
                parsed.mode === 'add'
                  ? 'bg-indigo-900/50 text-indigo-300'
                  : 'bg-orange-900/40 text-orange-300'
              }`}
            >
              {parsed.mode === 'add'
                ? t('radioPanel.channelUrl.modeAdd')
                : t('radioPanel.channelUrl.modeReplace')}
            </span>
            <p className="text-muted">
              {parsed.mode === 'add'
                ? t('radioPanel.channelUrl.addWarning')
                : t('radioPanel.channelUrl.replaceWarning')}
            </p>
            <p className="text-ink-300 font-medium">{t('radioPanel.channelUrl.previewChannels')}</p>
            <ul className="text-muted space-y-1">
              {parsed.settings.map((ch, i) => (
                <li key={i}>
                  {t('radioPanel.channelUrl.channelRow', {
                    role:
                      parsed.mode === 'add' || i > 0
                        ? t('radioPanel.channelUrl.roleSecondary')
                        : t('radioPanel.channelUrl.rolePrimary'),
                    name: ch.name || t('radioPanel.channelUrl.unnamedChannel'),
                    psk: pskFingerprint(ch.psk),
                    uplink: ch.uplinkEnabled ? '✓' : '✗',
                    downlink: ch.downlinkEnabled ? '✓' : '✗',
                  })}
                </li>
              ))}
            </ul>
            {parsed.loraConfig && (
              <p className="text-muted">
                {typeof parsed.loraConfig.region === 'number'
                  ? t('radioPanel.channelUrl.previewLora', {
                      region: enumOptionLabel(
                        REGION_OPTIONS,
                        parsed.loraConfig.region,
                        'regions',
                        t,
                      ),
                      preset: enumOptionLabel(
                        MODEM_PRESET_OPTIONS,
                        parsed.loraConfig.modemPreset ?? 0,
                        'modemPresets',
                        t,
                      ),
                      usePreset: String(parsed.loraConfig.usePreset ?? true),
                    })
                  : t('radioPanel.channelUrl.previewLoraUnknown')}
              </p>
            )}
            {parsed.mode === 'add' && parsed.loraConfig && (
              <label className="text-ink-300 flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={applyLoraOnAdd}
                  onChange={(e) => {
                    setApplyLoraOnAdd(e.target.checked);
                  }}
                  className="rounded"
                />
                {t('radioPanel.channelUrl.applyLoraOnAdd')}
              </label>
            )}
            {!onApplyChannelSet ? (
              <p className="text-orange-500/90">{t('radioPanel.channelUrl.connectToImport')}</p>
            ) : (
              <button
                type="button"
                disabled={disabled || applying}
                onClick={() => {
                  setConfirmApply(parsed);
                }}
                className="bg-brand-green hover:bg-brand-green/90 disabled:text-muted text-app-bg disabled:bg-ink-600 rounded-lg px-3 py-1.5 text-sm font-medium"
                aria-label={t('radioPanel.channelUrl.apply')}
              >
                {applying ? t('radioPanel.channelUrl.applying') : t('radioPanel.channelUrl.apply')}
              </button>
            )}
          </div>
        )}
      </div>

      {confirmApply && (
        <ConfirmModal
          title={
            confirmApply.mode === 'add'
              ? t('radioPanel.channelUrl.confirmAddTitle')
              : t('radioPanel.channelUrl.confirmReplaceTitle')
          }
          message={
            confirmApply.mode === 'add'
              ? t('radioPanel.channelUrl.confirmAddMessage')
              : t('radioPanel.channelUrl.confirmReplaceMessage')
          }
          confirmLabel={t('radioPanel.channelUrl.confirmApply')}
          danger={confirmApply.mode === 'replace'}
          confirmDisabled={applying}
          onConfirm={() => void runApply(confirmApply)}
          onCancel={() => {
            setConfirmApply(null);
          }}
        />
      )}
    </div>
  );
}

// ─── Channel Management Section ─────────────────────────────────
function ChannelSection({
  channelConfigs,
  onSetChannel,
  onClearChannel,
  onCommit,
  disabled,
  setStatus,
  meshtasticLoraConfig,
  onApplyChannelSet,
  remoteChannelFailedIndices,
  remoteChannelsTailStatus,
  onRetryRemoteChannelsTail,
}: {
  channelConfigs: ChannelConfig[];
  onSetChannel: Props['onSetChannel'];
  onClearChannel: Props['onClearChannel'];
  onCommit: Props['onCommit'];
  disabled: boolean;
  setStatus: (message: string, kind: StatusKind) => void;
  meshtasticLoraConfig?: MeshtasticLoraConfig | null;
  onApplyChannelSet?: (
    parsed: ParsedChannelSet,
    options?: { applyLora?: boolean },
  ) => Promise<ApplyChannelSetResult>;
  remoteChannelFailedIndices?: number[];
  remoteChannelsTailStatus?: RemoteConfigChannelsTailStatus;
  onRetryRemoteChannelsTail?: () => void;
}) {
  const { t } = useTranslation();
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editRole, setEditRole] = useState<number>(0);
  const [editKeySize, setEditKeySize] = useState<KeySize>('simple');
  const [editPskB64, setEditPskB64] = useState('AQ==');
  // Channel PSK is field_metadata sensitive upstream (protobufs 2.8.3): masked until revealed.
  const [showEditPsk, setShowEditPsk] = useState(false);
  const [editUplink, setEditUplink] = useState(false);
  const [editDownlink, setEditDownlink] = useState(false);
  const [editPosPrecision, setEditPosPrecision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const formRef = useRef<HTMLDivElement>(null);

  // Populate edit state when selection changes
  useEffect(() => {
    if (selectedIndex === null) return;
    const cfg = channelConfigs.find((c) => c.index === selectedIndex);
    if (cfg) {
      setEditName(cfg.name);
      setEditRole(cfg.role);
      setEditKeySize(pskToKeySize(cfg.psk));
      setEditPskB64(pskToBase64(cfg.psk));
      setEditUplink(cfg.uplinkEnabled);
      setEditDownlink(cfg.downlinkEnabled);
      setEditPosPrecision(cfg.positionPrecision);
    } else {
      setEditName('');
      setEditRole(selectedIndex === 0 ? 1 : 0);
      setEditKeySize('simple');
      setEditPskB64('AQ==');
      setEditUplink(false);
      setEditDownlink(false);
      setEditPosPrecision(0);
    }
    setValidationError(null);
    setShowEditPsk(false);
  }, [selectedIndex, channelConfigs]);

  useEffect(() => {
    if (selectedIndex !== null && detailsRef.current) {
      detailsRef.current.open = true;
    }
  }, [selectedIndex]);

  useEffect(() => {
    if (selectedIndex !== null && formRef.current) {
      formRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [selectedIndex]);

  const handleKeySizeChange = (size: KeySize) => {
    setEditKeySize(size);
    setEditPskB64(pskToBase64(keySizeDefaultPsk(size)));
    setValidationError(null);
  };

  const saveChannel = async () => {
    if (selectedIndex === null || saving) return;
    setValidationError(null);
    let psk: Uint8Array;
    try {
      psk = base64ToPsk(editPskB64);
    } catch (e: unknown) {
      console.debug('[renderer/components/RadioPanel] catch:', e);

      setValidationError(t('radioPanel.validationInvalidPsk'));
      return;
    }
    if (editKeySize === 'aes128' && psk.length !== 16) {
      setValidationError(t('radioPanel.validationAes128'));
      return;
    }
    if (editKeySize === 'aes256' && psk.length !== 32) {
      setValidationError(t('radioPanel.validationAes256'));
      return;
    }
    setSaving(true);
    try {
      await onSetChannel({
        index: selectedIndex,
        role: editRole,
        settings: {
          name: editName,
          psk,
          uplinkEnabled: editUplink,
          downlinkEnabled: editDownlink,
          positionPrecision: editPosPrecision,
        },
      });
      await onCommit();
      setStatus(t('radioPanel.channelSavedStatus', { index: selectedIndex }), 'success');
    } catch (err) {
      console.warn('mcL0529 [RadioPanel] save channel failed ' + errLikeToLogString(err));
      setStatus(
        t('radioPanel.channelSaveFailed', {
          message: err instanceof Error ? err.message : t('common.unknown'),
        }),
        'error',
      );
    } finally {
      setSaving(false);
    }
  };

  const resetChannel = async () => {
    if (selectedIndex === null || saving) return;
    setSaving(true);
    try {
      if (selectedIndex === 0) {
        await onSetChannel({
          index: 0,
          role: 1,
          settings: {
            name: '',
            psk: new Uint8Array([0x01]),
            uplinkEnabled: false,
            downlinkEnabled: false,
            positionPrecision: 0,
          },
        });
      } else {
        await onClearChannel(selectedIndex);
      }
      await onCommit();
      setStatus(t('radioPanel.channelResetStatus', { index: selectedIndex }), 'success');
    } catch (err) {
      console.warn('mcL0530 [RadioPanel] reset channel failed ' + errLikeToLogString(err));
      setStatus(
        t('radioPanel.channelSaveFailed', {
          message: err instanceof Error ? err.message : t('common.unknown'),
        }),
        'error',
      );
    } finally {
      setSaving(false);
    }
  };

  // Always show 8 slots
  const slots = Array.from({ length: 8 }, (_, i) => {
    return channelConfigs.find((ch) => ch.index === i) ?? null;
  });

  const isAesKey = editKeySize === 'aes128' || editKeySize === 'aes256';

  const renderEditForm = () => {
    if (selectedIndex === null) return null;
    return (
      <div
        ref={formRef}
        className="bg-deep-black/60 border-ink-600 mt-1 space-y-3 rounded-lg border p-3"
      >
        <h4 className="text-ink-200 text-sm font-medium">
          {t('radioPanel.editChannelTitle', { index: selectedIndex })}
        </h4>

        {/* Name */}
        <div className="space-y-1">
          <div className="flex items-center justify-between">
            <label htmlFor="radio-mt-ch-name" className="text-muted text-xs">
              {t('radioPanel.channelNameLabel')}
            </label>
            <span className="text-muted text-xs">{editName.length}/11</span>
          </div>
          <input
            id="radio-mt-ch-name"
            type="text"
            value={editName}
            onChange={(e) => {
              setEditName(e.target.value);
            }}
            maxLength={11}
            disabled={disabled}
            placeholder={
              selectedIndex === 0
                ? t('radioPanel.channelNamePrimary')
                : t('radioPanel.channelNameSecondary')
            }
            className={`${INPUT_BOX_CLASS} w-full`}
          />
        </div>

        {/* Role — locked for ch0 */}
        {selectedIndex !== 0 && (
          <div className="space-y-1">
            <label htmlFor="radio-mt-ch-role" className="text-muted text-xs">
              {t('radioPanel.channelRoleLabel')}
            </label>
            <select
              id="radio-mt-ch-role"
              value={editRole}
              onChange={(e) => {
                setEditRole(Number(e.target.value));
              }}
              disabled={disabled}
              className={`${SELECT_BOX_CLASS} w-full`}
            >
              <option value={0}>{t('radioPanel.channelRoleDisabled')}</option>
              <option value={2}>{t('radioPanel.channelRoleSecondary')}</option>
            </select>
          </div>
        )}

        {/* Key Size */}
        <div className="space-y-1">
          <div className="flex items-center gap-1.5">
            <label htmlFor="radio-mt-ch-key-size" className="text-muted text-xs">
              {t('radioPanel.keySizeLabel')}
            </label>
            <HelpTooltip text={t('radioPanel.keySizeTooltip')} />
          </div>
          <select
            id="radio-mt-ch-key-size"
            value={editKeySize}
            onChange={(e) => {
              handleKeySizeChange(e.target.value as KeySize);
            }}
            disabled={disabled}
            className={`${SELECT_BOX_CLASS} w-full`}
          >
            <option value="none">{t('radioPanel.encryptionNone')}</option>
            <option value="simple">{t('radioPanel.encryptionSimple')}</option>
            <option value="aes128">{t('radioPanel.encryptionAes128')}</option>
            <option value="aes256">{t('radioPanel.encryptionAes256')}</option>
          </select>
        </div>

        {/* Encryption Key */}
        <div className="space-y-1">
          <div className="flex items-center gap-1.5">
            <label htmlFor="radio-mt-ch-psk" className="text-muted text-xs">
              {t('radioPanel.encryptionKeyLabel')}
            </label>
            <HelpTooltip text={t('radioPanel.encryptionKeyTooltip')} />
          </div>
          <div className="flex items-center gap-2">
            <input
              id="radio-mt-ch-psk"
              type={showEditPsk ? 'text' : 'password'}
              value={editPskB64}
              onChange={(e) => {
                setEditPskB64(e.target.value);
                setValidationError(null);
              }}
              disabled={disabled || !isAesKey}
              readOnly={!isAesKey}
              placeholder={t('radioPanel.pskBase64Placeholder')}
              className={`${INPUT_BOX_SM_CLASS} flex-1 font-mono read-only:opacity-60`}
            />
            <button
              type="button"
              onClick={() => {
                setShowEditPsk((s) => !s);
              }}
              disabled={!isAesKey}
              aria-label={showEditPsk ? t('common.hide') : t('common.show')}
              className="text-muted hover:text-ink-300 px-1.5 py-1 text-xs disabled:opacity-50"
            >
              {showEditPsk ? t('common.hide') : t('common.show')}
            </button>
            {isAesKey && (
              <button
                type="button"
                onClick={() => {
                  setEditPskB64(pskToBase64(generateRandomPsk(editKeySize === 'aes128' ? 16 : 32)));
                }}
                disabled={disabled}
                className="bg-secondary-dark text-ink-300 border-ink-600 hover:text-ink-200 rounded border px-2 py-1.5 text-xs whitespace-nowrap disabled:opacity-50"
                title={t('radioPanel.generateRandomKey')}
              >
                {t('radioPanel.regeneratePsk')}
              </button>
            )}
          </div>
          {validationError && <p className="text-xs text-red-400">{validationError}</p>}
        </div>

        {/* MQTT Uplink */}
        <ConfigToggle
          label={t('radioPanel.mqttUplinkLabel')}
          checked={editUplink}
          onChange={setEditUplink}
          disabled={disabled}
          description={t('radioPanel.mqttUplinkDesc')}
        />

        {/* MQTT Downlink */}
        <ConfigToggle
          label={t('radioPanel.mqttDownlinkLabel')}
          checked={editDownlink}
          onChange={setEditDownlink}
          disabled={disabled}
          description={t('radioPanel.mqttDownlinkDesc')}
        />

        {/* Position Precision */}
        <div className="space-y-1">
          <label htmlFor="radio-mt-ch-pos-precision" className="text-muted text-xs">
            {t('radioPanel.positionPrecisionChannelLabel')}
          </label>
          <input
            id="radio-mt-ch-pos-precision"
            type="number"
            value={editPosPrecision}
            onChange={(e) => {
              setEditPosPrecision(Number(e.target.value));
            }}
            min={0}
            max={32}
            disabled={disabled}
            className={`${INPUT_BOX_CLASS} w-28`}
          />
        </div>

        {/* Actions */}
        <div className="flex gap-2 pt-1">
          <button
            type="button"
            onClick={saveChannel}
            disabled={disabled || saving}
            className="bg-brand-green hover:bg-brand-green/90 disabled:text-muted text-app-bg disabled:bg-ink-600 flex-1 rounded px-3 py-1.5 text-xs font-medium transition-colors"
          >
            {saving ? t('radioPanel.savingChannel') : t('radioPanel.saveChannel')}
          </button>
          <button
            type="button"
            onClick={resetChannel}
            disabled={disabled || saving}
            className="bg-ink-700 text-ink-300 hover:bg-ink-600 rounded px-3 py-1.5 text-xs font-medium transition-colors disabled:opacity-50"
            title={
              selectedIndex === 0
                ? t('radioPanel.resetChannelDefaults')
                : t('radioPanel.disableChannel')
            }
          >
            {selectedIndex === 0
              ? t('radioPanel.resetChannelDefaults')
              : t('radioPanel.disableChannel')}
          </button>
        </div>
      </div>
    );
  };

  return (
    <SettingsCollapsible
      ref={detailsRef}
      title={t('radioPanel.channels')}
      titleAs="span"
      anchorId="radio.channels.list"
    >
      <>
        {/* Scan first (parity with MeshCore Channels) — fills the import form below. */}
        <div data-setting-anchor="radio.channels.scanQr" className="space-y-1">
          <p className="text-ink-300 text-label font-medium">
            {t('qrIngest.meshtasticScanHeading')}
          </p>
          <p className="text-muted text-label">{t('qrIngest.meshtasticScanHint')}</p>
          <QrIngestControl
            onDecoded={(text) => {
              window.dispatchEvent(
                new CustomEvent('mesh-client:meshtasticChannelUrl', { detail: text }),
              );
            }}
          />
        </div>

        {/* ── Channel List ── */}
        <div className="space-y-1">
          {slots.map((cfg, i) => {
            const isSelected = selectedIndex === i;
            const role = cfg?.role ?? 0;
            const showSecurity = Boolean(cfg && role !== 0);
            const isFailed = remoteChannelFailedIndices?.includes(i) ?? false;
            const isPendingTail =
              i >= 1 && !cfg && !isFailed && remoteChannelsTailStatus === 'loading';
            const slotLabel = cfg?.name
              ? cfg.name
              : isFailed
                ? t('radioPanel.channelLoadFailed')
                : isPendingTail
                  ? t('radioPanel.channelLoading')
                  : i === 0
                    ? t('radioPanel.channelRolePrimary')
                    : role !== 0
                      ? t('radioPanel.channelN', { num: i })
                      : t('radioPanel.channelRoleDisabled');
            return (
              <div key={i} className="space-y-1">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedIndex(i);
                  }}
                  className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors ${
                    isSelected
                      ? 'border-ink-500 bg-ink-700 border'
                      : 'bg-deep-black/60 border-ink-700/50 hover:bg-ink-800 border'
                  }`}
                >
                  {/* Index badge */}
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-xs font-medium ${
                      i === 0 ? 'bg-indigo-900/60 text-indigo-300' : 'bg-ink-700 text-ink-400'
                    }`}
                  >
                    {i}
                  </span>
                  {/* Name */}
                  <span
                    className={`flex-1 text-sm ${
                      isFailed
                        ? 'text-orange-400 italic'
                        : isPendingTail
                          ? 'text-muted italic'
                          : role !== 0
                            ? 'text-ink-200'
                            : 'text-muted italic'
                    }`}
                  >
                    {slotLabel}
                  </span>
                  {/* Role badge */}
                  <span
                    className={`rounded px-1.5 py-0.5 text-xs ${
                      isFailed
                        ? 'bg-orange-900/40 text-orange-300'
                        : isPendingTail
                          ? 'text-muted bg-ink-800'
                          : role === 1
                            ? 'bg-brand-green/10 text-bright-green'
                            : role === 2
                              ? 'bg-indigo-900/50 text-indigo-400'
                              : 'text-muted bg-ink-800'
                    }`}
                  >
                    {isFailed
                      ? t('radioPanel.channelLoadFailed')
                      : isPendingTail
                        ? t('radioPanel.channelLoading')
                        : role === 1
                          ? t('radioPanel.channelRolePrimary')
                          : role === 2
                            ? t('radioPanel.channelRoleSecondary')
                            : t('radioPanel.channelRoleDisabled')}
                  </span>
                  {/* Security indicator */}
                  {showSecurity && cfg ? (
                    <ChannelSecurityBadges
                      channel={cfg}
                      label={radioChannelSecurityLabel(t, cfg)}
                      size={14}
                    />
                  ) : null}
                </button>
                {isSelected && renderEditForm()}
              </div>
            );
          })}
        </div>

        {(remoteChannelsTailStatus === 'partial' ||
          (remoteChannelFailedIndices?.length ?? 0) > 0) &&
          onRetryRemoteChannelsTail && (
            <button
              type="button"
              onClick={() => {
                onRetryRemoteChannelsTail();
              }}
              disabled={disabled || remoteChannelsTailStatus === 'loading'}
              className="text-bright-green hover:text-bright-green text-xs underline disabled:opacity-50"
              aria-label={t('radioPanel.retryRemoteChannels')}
            >
              {t('radioPanel.retryRemoteChannels')}
            </button>
          )}

        <p className="text-muted text-xs">{t('radioPanel.channelsEditHint')}</p>

        <ChannelUrlImportExport
          channelConfigs={channelConfigs}
          meshtasticLoraConfig={meshtasticLoraConfig}
          onApplyChannelSet={onApplyChannelSet}
          disabled={disabled}
          setStatus={setStatus}
        />
      </>
    </SettingsCollapsible>
  );
}

// ─── MeshCore Channel Management Section ─────────────────────────────────
function hexToBytes(hex: string): Uint8Array {
  return hexToBytesExactOrThrow(hex, 16);
}

function MeshcoreChannelScopeSummary({
  scopeKey,
  radioScope,
}: {
  scopeKey: string | null;
  radioScope: string;
}) {
  const { t } = useTranslation();
  const override = useFloodScopeOverride('meshcore', scopeKey);
  return (
    <p className="text-muted px-3 text-xs break-words">
      {scopeKey
        ? t('radioPanel.meshcoreChannel.scopeEffective', {
            scope:
              effectiveMeshcoreChannelScope(override, radioScope) ||
              t('chatPanel.floodScopeOverrideUnscoped'),
          })
        : t('radioPanel.meshcoreChannel.scopeNeedsIdentity')}
    </p>
  );
}

function MeshcoreChannelSection({
  channels,
  identityId,
  onSetChannel,
  onDeleteChannel,
  onImportContactFromQr,
  disabled,
  radioSignature,
  radioScope,
  scopePresets,
}: {
  channels: { index: number; name: string; secret: Uint8Array }[];
  identityId?: IdentityId | null;
  onSetChannel: (idx: number, name: string, secret: Uint8Array) => Promise<void>;
  onDeleteChannel: (idx: number) => Promise<void>;
  onImportContactFromQr?: (text: string) => Promise<MeshcoreQrImportResult>;
  disabled: boolean;
  radioSignature?: string;
  radioScope: string;
  scopePresets: string[];
}) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editKeyHex, setEditKeyHex] = useState('');
  // Channel secret is masked by default (same convention as the Meshtastic channel PSK).
  const [showEditKey, setShowEditKey] = useState(false);
  const [editScope, setEditScope] = useState('');
  const [customScope, setCustomScope] = useState('');
  const [revealedIdx, setRevealedIdx] = useState<Set<number>>(new Set());
  const [saving, setSaving] = useState(false);
  const [confirmDeleteIdx, setConfirmDeleteIdx] = useState<number | null>(null);
  const [addingNew, setAddingNew] = useState(false);
  const [newIdx, setNewIdx] = useState('');
  const [deriveKeyBusy, setDeriveKeyBusy] = useState(false);
  const [shareQrIdx, setShareQrIdx] = useState<number | null>(null);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const formRef = useRef<HTMLDivElement>(null);
  const shareQrRef = useRef<HTMLDivElement>(null);
  const previousRadioSignature = useRef(radioSignature);
  const radioSwitchGeneration = useRef(0);

  useEffect(() => {
    const previous = previousRadioSignature.current;
    previousRadioSignature.current = radioSignature;
    // Keep a queued QR draft when first discovering the recipient radio.
    if (!previous?.startsWith('meshcore:pk:') || previous === radioSignature) return;
    radioSwitchGeneration.current += 1;
    setEditingIdx(null);
    setAddingNew(false);
    setShareQrIdx(null);
    setConfirmDeleteIdx(null);
    setRevealedIdx(new Set());
  }, [radioSignature]);

  const isValidHex = editKeyHex.length === 32 && /^[0-9a-fA-F]{32}$/.test(editKeyHex);
  const shareScopeKey = meshcoreChannelScopeKey(
    radioSignature,
    channels.find((ch) => ch.index === shareQrIdx),
  );
  const shareScopeOverride = useFloodScopeOverride('meshcore', shareScopeKey);
  const canSaveScope = /^meshcore:pk:[0-9a-f]{64}$/i.test(radioSignature ?? '');
  const selectedScope =
    editScope === 'custom' ? normalizeMeshcoreFloodScopeHashtag(customScope) : editScope;
  const scopeValid = editScope !== 'custom' || isValidMeshcoreFloodScopeHashtag(selectedScope);
  const namedScopes = [
    ...new Set([...scopePresets, ...(editScope.startsWith('#') ? [editScope] : [])]),
  ];

  useEffect(() => {
    const applyChannelQr = (detail: {
      name?: string;
      secretHex?: string;
      regionScope?: string;
      settle?: (outcome: 'accepted' | 'rejected') => void;
    }) => {
      if (!detail?.name || !detail.secretHex) {
        detail.settle?.('rejected');
        return;
      }
      const name = meshcoreChannelNameFromQr(detail.name);
      if (!name) {
        detail.settle?.('rejected');
        return;
      }
      const used = new Set(channels.map((c) => c.index));
      let idx = 0;
      while (used.has(idx) && idx <= MESHCORE_CHANNEL_INDEX_MAX) idx += 1;
      if (idx > MESHCORE_CHANNEL_INDEX_MAX) {
        addToast(t('qrIngest.meshcoreChannelNoFreeIndex'), 'error');
        detail.settle?.('rejected');
        return;
      }
      setAddingNew(true);
      setEditingIdx(null);
      setNewIdx(String(idx));
      setEditName(name);
      setEditKeyHex(detail.secretHex);
      setEditScope(meshcoreScopeOverrideFromQr(detail.regionScope));
      setCustomScope('');
      if (detailsRef.current) detailsRef.current.open = true;
      addToast(t('qrIngest.meshcoreChannelPrefill'), 'success');
      detail.settle?.('accepted');
    };

    const pending = takePendingMeshcoreChannelQr();
    if (pending) applyChannelQr(pending.payload);

    const onChannelQr = (ev: Event) => {
      applyChannelQr(
        (
          ev as CustomEvent<{
            name: string;
            secretHex: string;
            regionScope?: string;
            settle?: (outcome: 'accepted' | 'rejected') => void;
          }>
        ).detail,
      );
    };
    window.addEventListener('mesh-client:meshcoreChannelFromQr', onChannelQr);
    return () => {
      window.removeEventListener('mesh-client:meshcoreChannelFromQr', onChannelQr);
    };
  }, [addToast, channels, t]);

  useEffect(() => {
    if (editingIdx !== null || addingNew) {
      if (detailsRef.current) detailsRef.current.open = true;
    }
  }, [editingIdx, addingNew]);

  useEffect(() => {
    if ((editingIdx !== null || addingNew) && formRef.current) {
      formRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [editingIdx, addingNew]);

  useEffect(() => {
    if (shareQrIdx != null && shareQrRef.current) {
      shareQrRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [shareQrIdx]);

  function openEdit(ch: { index: number; name: string; secret: Uint8Array }) {
    setEditingIdx(ch.index);
    setEditName(ch.name);
    setEditKeyHex(ch.secret?.length === 16 ? bytesToHex(ch.secret) : '');
    const key = meshcoreChannelScopeKey(radioSignature, ch);
    setEditScope(key ? (loadFloodScopeOverridesInitial('meshcore')[key] ?? '') : '');
    setCustomScope('');
    setAddingNew(false);
    setShareQrIdx(null);
  }

  function openAdd() {
    setAddingNew(true);
    setEditingIdx(null);
    setNewIdx('');
    setEditName('');
    setEditKeyHex('');
    setEditScope('');
    setCustomScope('');
  }

  async function handleSave() {
    const idx = addingNew ? parseInt(newIdx, 10) : editingIdx!;
    if (isNaN(idx) || idx < 0 || idx > MESHCORE_CHANNEL_INDEX_MAX) return;
    if (!isValidHex) return;
    const finalName = editName.trim();
    if (!finalName) {
      addToast(t('radioPanel.meshcoreChannelNameRequired'), 'error');
      return;
    }
    const operationGeneration = radioSwitchGeneration.current;
    setSaving(true);
    try {
      const secret = hexToBytes(editKeyHex);
      const scope =
        editScope === 'custom' ? normalizeMeshcoreFloodScopeHashtag(customScope) : editScope;
      if (editScope === 'custom' && !isValidMeshcoreFloodScopeHashtag(scope)) return;
      await onSetChannel(idx, finalName, secret);
      if (radioSwitchGeneration.current !== operationGeneration) return;
      const identityDiscoveredDuringSave =
        !canSaveScope && scope === '' && previousRadioSignature.current?.startsWith('meshcore:pk:');
      if (previousRadioSignature.current !== radioSignature && !identityDiscoveredDuringSave)
        return;
      const key = meshcoreChannelScopeKey(radioSignature, { index: idx, name: finalName, secret });
      if (key && !saveFloodScopeOverride('meshcore', key, scope)) {
        addToast(t('radioPanel.meshcoreChannel.scopeSaveFailed'), 'error');
        return;
      }
      setEditingIdx(null);
      setAddingNew(false);
    } catch (e) {
      const errorMsg = serializeErrorLike(e) || t('common.unknown');
      console.warn(`mcL0531 [MeshcoreChannelSection] save failed ${errorMsg}`);
      addToast(t('radioPanel.channelSaveFailed', { message: errorMsg }), 'error');
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(idx: number) {
    const operationGeneration = radioSwitchGeneration.current;
    setSaving(true);
    try {
      await onDeleteChannel(idx);
      if (radioSwitchGeneration.current !== operationGeneration) return;
      const key = meshcoreChannelScopeKey(
        radioSignature,
        channels.find((ch) => ch.index === idx),
      );
      if (key) saveFloodScopeOverride('meshcore', key, '');
      setConfirmDeleteIdx(null);
      if (editingIdx === idx) setEditingIdx(null);
      if (shareQrIdx === idx) setShareQrIdx(null);
    } catch (e) {
      console.warn('mcL0532 [MeshcoreChannelSection] delete failed ' + errLikeToLogString(e));
    } finally {
      setSaving(false);
    }
  }

  function generateKey() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    setEditKeyHex(bytesToHex(bytes));
  }

  async function handleDeriveKeyFromChannelName() {
    if (!editName.trim()) return;
    setDeriveKeyBusy(true);
    try {
      const hex = await meshcoreDeriveChannelKeyHexFromName(editName);
      setEditKeyHex(hex);
    } catch (e) {
      console.warn('mcL0533 [MeshcoreChannelSection] derive key failed ' + errLikeToLogString(e));
    } finally {
      setDeriveKeyBusy(false);
    }
  }

  const renderChannelForm = (mode: 'edit' | 'add') => (
    <div
      ref={formRef}
      className="bg-deep-black/60 border-ink-600 mt-1 space-y-3 rounded-lg border p-3"
    >
      <h3 className="text-ink-200 text-sm font-medium">
        {mode === 'add'
          ? t('radioPanel.meshcoreChannel.addTitle')
          : t('radioPanel.meshcoreChannel.editTitle', { index: editingIdx })}
      </h3>

      {mode === 'add' && (
        <div className="space-y-1">
          <label htmlFor="radio-mc-ch-idx" className="text-muted text-xs">
            {t('radioPanel.meshcoreChannel.indexLabel', {
              max: MESHCORE_CHANNEL_INDEX_MAX,
            })}
          </label>
          <input
            id="radio-mc-ch-idx"
            type="number"
            value={newIdx}
            onChange={(e) => {
              setNewIdx(e.target.value);
            }}
            min={0}
            max={MESHCORE_CHANNEL_INDEX_MAX}
            disabled={disabled}
            className={`${INPUT_BOX_CLASS} w-20`}
          />
        </div>
      )}

      <div className="space-y-1">
        <div className="flex items-center justify-between">
          <label htmlFor="radio-mc-ch-name" className="text-muted text-xs">
            {t('radioPanel.meshcoreChannelNameLabel')}
          </label>
          <span className="text-muted text-xs">
            {editName.length}/{MESHCORE_CHANNEL_NAME_MAX_LEN}
          </span>
        </div>
        <input
          id="radio-mc-ch-name"
          type="text"
          value={editName}
          onChange={(e) => {
            setEditName(e.target.value);
          }}
          maxLength={MESHCORE_CHANNEL_NAME_MAX_LEN}
          disabled={disabled}
          className={`${INPUT_BOX_CLASS} w-full`}
        />
      </div>

      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor="radio-mc-ch-key" className="text-muted text-xs">
            {t('radioPanel.meshcoreChannelKeyLabel')}
          </label>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                void handleDeriveKeyFromChannelName();
              }}
              disabled={disabled || deriveKeyBusy || !editName.trim()}
              className="text-brand-green hover:text-bright-green px-1 text-xs disabled:opacity-50"
              title={t('radioPanel.meshcoreSha256KeyTitle')}
            >
              {deriveKeyBusy
                ? t('radioPanel.meshcoreDeriving')
                : t('radioPanel.meshcoreDeriveFromName')}
            </button>
            <button
              type="button"
              onClick={generateKey}
              className="text-xs text-indigo-400 hover:text-indigo-300"
            >
              {t('radioPanel.meshcoreGenerateRandomKey')}
            </button>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <input
            id="radio-mc-ch-key"
            type={showEditKey ? 'text' : 'password'}
            value={editKeyHex}
            onChange={(e) => {
              setEditKeyHex(e.target.value.toLowerCase());
            }}
            maxLength={32}
            placeholder={t('radioPanel.meshcorePskHexPlaceholder')}
            disabled={disabled}
            aria-invalid={editKeyHex.length > 0 && !isValidHex}
            className={`${INPUT_BOX_CLASS} min-w-0 flex-1 font-mono aria-invalid:text-red-400`}
          />
          <button
            type="button"
            onClick={() => {
              setShowEditKey((s) => !s);
            }}
            disabled={disabled}
            aria-label={showEditKey ? t('common.hide') : t('common.show')}
            className="text-muted hover:text-ink-300 px-1 py-1 text-xs disabled:opacity-50"
          >
            {showEditKey ? t('common.hide') : t('common.show')}
          </button>
        </div>
        {editKeyHex.length > 0 && !isValidHex && (
          <p className="text-xs text-red-400">{t('radioPanel.meshcoreChannel.invalidHex')}</p>
        )}
      </div>

      <div className="space-y-2" data-setting-anchor="radio.channels.meshcoreScope">
        <label htmlFor="radio-mc-ch-scope" className="text-muted text-xs">
          {t('radioPanel.meshcoreChannel.scopeLabel')}
        </label>
        <select
          id="radio-mc-ch-scope"
          value={editScope}
          onChange={(event) => {
            setEditScope(event.target.value);
          }}
          disabled={disabled || saving || !canSaveScope}
          aria-label={t('radioPanel.meshcoreChannel.scopeLabel')}
          className={`${SELECT_BOX_CLASS} w-full`}
        >
          <option value="">{t('chatPanel.floodScopeOverrideDefault')}</option>
          <option value={FLOOD_SCOPE_OVERRIDE_UNSCOPED}>
            {t('chatPanel.floodScopeOverrideUnscoped')}
          </option>
          {namedScopes.map((scope) => (
            <option key={scope} value={scope}>
              {scope}
            </option>
          ))}
          <option value="custom">{t('chatPanel.floodScopeOverrideCustom')}</option>
        </select>
        {editScope === 'custom' ? (
          <input
            value={customScope}
            onChange={(event) => {
              setCustomScope(event.target.value);
            }}
            disabled={disabled || saving || !canSaveScope}
            aria-label={t('chatPanel.floodScopeOverrideCustomLabel')}
            placeholder={t('chatPanel.floodScopeOverrideCustomPlaceholder')}
            aria-invalid={customScope.length > 0 && !scopeValid}
            className={`${INPUT_BOX_CLASS} w-full`}
          />
        ) : null}
        <p className="text-muted text-xs break-words" role="status">
          {t('radioPanel.meshcoreChannel.scopeEffective', {
            scope:
              effectiveMeshcoreChannelScope(selectedScope, radioScope) ||
              t('chatPanel.floodScopeOverrideUnscoped'),
          })}
        </p>
        <p className="text-muted text-xs">{t('radioPanel.meshcoreChannel.scopeHint')}</p>
        {!canSaveScope ? (
          <p className="text-muted text-xs">{t('radioPanel.meshcoreChannel.scopeNeedsIdentity')}</p>
        ) : null}
      </div>

      <div className="flex gap-2 pt-1">
        <button
          type="button"
          onClick={handleSave}
          disabled={
            disabled ||
            saving ||
            !isValidHex ||
            !scopeValid ||
            (!canSaveScope && selectedScope !== '') ||
            (mode === 'add' && newIdx === '')
          }
          className="bg-brand-green hover:bg-brand-green/90 disabled:text-muted text-app-bg disabled:bg-ink-600 flex-1 rounded px-3 py-1.5 text-xs font-medium transition-colors"
        >
          {saving ? t('common.saving') : t('common.save')}
        </button>
        <button
          type="button"
          onClick={() => {
            setEditingIdx(null);
            setAddingNew(false);
          }}
          className="bg-ink-700 text-ink-300 hover:bg-ink-600 rounded px-3 py-1.5 text-xs font-medium transition-colors"
        >
          {t('common.cancel')}
        </button>
      </div>
    </div>
  );

  return (
    <SettingsCollapsible
      ref={detailsRef}
      title={t('radioPanel.channelsMeshcore')}
      titleAs="span"
      anchorId="radio.channels.meshcoreList"
    >
      <>
        <div data-setting-anchor="radio.channels.meshcoreScan" className="space-y-1">
          <p className="text-ink-300 text-label font-medium">{t('qrIngest.meshcoreScanHeading')}</p>
          <p className="text-muted text-label">{t('qrIngest.meshcoreScanHint')}</p>
          {/* Contact import is DB-only — keep scan enabled offline. Channel save buttons stay gated. */}
          <QrIngestControl
            onDecoded={(text) => {
              void (async () => {
                const parsed = classifyMeshcoreQr(text);
                if (parsed.kind === 'meshcoreChannelAdd') {
                  window.dispatchEvent(
                    new CustomEvent('mesh-client:meshcoreChannelFromQr', {
                      detail: {
                        name: parsed.name,
                        secretHex: parsed.secretHex,
                        ...(parsed.regionScope !== undefined
                          ? { regionScope: parsed.regionScope }
                          : {}),
                      },
                    }),
                  );
                  return;
                }
                if (parsed.kind === 'meshcoreContactAdd') {
                  if (onImportContactFromQr) {
                    const result = await onImportContactFromQr(text);
                    addToast(
                      t(asAppTranslationKey(result.toastKey)),
                      result.ok ? 'success' : 'error',
                    );
                    return;
                  }
                  const result = await applyMeshcoreContactAdd(parsed, {
                    saveContact: async ({ nodeId, publicKeyHex, name, contactType }) => {
                      try {
                        await window.electronAPI.db.saveMeshcoreContact({
                          identity_id: resolveMtMcDbIdentityId('meshcore', identityId ?? null),
                          node_id: nodeId,
                          public_key: publicKeyHex,
                          adv_name: name,
                          contact_type: contactType,
                          on_radio: 0,
                        });
                        return true;
                      } catch (err) {
                        console.error(
                          'mcL0534 [MeshcoreChannelSection] contact QR import failed: ' +
                            errLikeToLogString(err),
                        );
                        return false;
                      }
                    },
                  });
                  if (result.ok) {
                    addToast(t('qrIngest.meshcoreContactImported'), 'success');
                  } else {
                    addToast(t(asAppTranslationKey(result.errorKey)), 'error');
                  }
                  return;
                }
                addToast(t('qrIngest.unknownLink'), 'error');
              })();
            }}
          />
        </div>

        {/* ── Channel List ── */}
        <div className="space-y-1">
          {channels.length === 0 && (
            <p className="text-muted text-xs italic">{t('radioPanel.noChannels')}</p>
          )}
          {channels.map((ch) => {
            const revealed = revealedIdx.has(ch.index);
            const channelName =
              ch.name || t('radioPanel.meshcoreChannel.defaultName', { index: ch.index });
            const showShareQr = shareQrIdx === ch.index && ch.secret?.length === 16;
            const showEditForm = editingIdx === ch.index && !addingNew;
            let shareQrUri: string | null = null;
            if (showShareQr) {
              try {
                shareQrUri = buildMeshcoreChannelAddUri({
                  name: channelName,
                  secretHex: bytesToHex(ch.secret),
                  ...meshcoreScopeOverrideForQr(shareScopeOverride),
                });
              } catch (e: unknown) {
                console.debug('[renderer/components/RadioPanel] catch:', e);

                shareQrUri = null;
              }
            }
            return (
              <div key={`ch-${ch.index}-${ch.name}`} className="space-y-1">
                <div className="bg-deep-black/60 border-ink-700/50 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-2">
                  <span className="bg-ink-700 text-ink-400 rounded px-1.5 py-0.5 font-mono text-xs font-medium">
                    {ch.index}
                  </span>
                  <span className="text-ink-200 min-w-0 flex-1 basis-24 text-sm break-words">
                    {channelName}
                  </span>
                  <span className="text-muted max-w-full font-mono text-xs break-all">
                    {revealed ? bytesToHex(ch.secret) : '••••••••••••••••'}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setRevealedIdx((prev) => {
                        const next = new Set(prev);
                        if (next.has(ch.index)) next.delete(ch.index);
                        else next.add(ch.index);
                        return next;
                      });
                    }}
                    className="text-muted hover:text-ink-300 px-1 text-xs"
                    title={revealed ? t('radioPanel.hideKey') : t('radioPanel.revealKey')}
                  >
                    {revealed ? t('common.hide') : t('common.show')}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      openEdit(ch);
                    }}
                    disabled={disabled}
                    className="px-1 text-xs text-indigo-400 hover:text-indigo-300 disabled:opacity-50"
                  >
                    {t('common.edit')}
                  </button>
                  {ch.secret?.length === 16 ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setShareQrIdx((prev) => (prev === ch.index ? null : ch.index));
                      }}
                      aria-expanded={shareQrIdx === ch.index}
                      aria-label={t('radioPanel.meshcoreChannel.shareQrAria', {
                        name: channelName,
                      })}
                      className="px-1 text-xs text-orange-400 hover:text-orange-300"
                    >
                      {t('radioPanel.meshcoreChannel.shareQr')}
                    </button>
                  ) : null}
                  {confirmDeleteIdx === ch.index ? (
                    <span className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleDelete(ch.index)}
                        disabled={disabled || saving}
                        className="text-xs text-red-400 hover:text-red-300 disabled:opacity-50"
                      >
                        {t('common.confirm')}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteIdx(null);
                        }}
                        className="text-muted hover:text-ink-300 text-xs"
                      >
                        {t('common.cancel')}
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDeleteIdx(ch.index);
                      }}
                      disabled={disabled || saving}
                      className="px-1 text-xs text-red-500 hover:text-red-400 disabled:opacity-50"
                    >
                      {t('common.delete')}
                    </button>
                  )}
                </div>
                <MeshcoreChannelScopeSummary
                  scopeKey={meshcoreChannelScopeKey(radioSignature, ch)}
                  radioScope={radioScope}
                />
                {shareQrUri != null ? (
                  <div
                    ref={shareQrRef}
                    className="bg-deep-black/40 border-ink-700/50 rounded-lg border p-3"
                  >
                    <QrCodeImage
                      value={shareQrUri}
                      size={160}
                      ariaLabel={t('radioPanel.meshcoreChannel.shareQrAria', { name: channelName })}
                    />
                  </div>
                ) : null}
                {showEditForm ? renderChannelForm('edit') : null}
              </div>
            );
          })}
        </div>

        {/* ── Add Form (no parent row) ── */}
        {addingNew && renderChannelForm('add')}

        {!addingNew && editingIdx === null && (
          <button
            type="button"
            data-setting-anchor="radio.channels.meshcoreAdd"
            onClick={openAdd}
            disabled={disabled}
            className="text-muted border-ink-600 hover:border-ink-400 hover:text-ink-300 w-full rounded border border-dashed px-3 py-1.5 text-xs transition-colors disabled:opacity-50"
          >
            {t('radioPanel.meshcoreChannel.addButton')}
          </button>
        )}

        <p className="text-muted text-xs">
          {t('radioPanel.meshcoreChannel.footerHelp', {
            nameMax: MESHCORE_CHANNEL_NAME_MAX_LEN,
            channelCount: MESHCORE_CHANNEL_INDEX_MAX + 1,
            indexMax: MESHCORE_CHANNEL_INDEX_MAX,
          })}
        </p>
      </>
    </SettingsCollapsible>
  );
}
