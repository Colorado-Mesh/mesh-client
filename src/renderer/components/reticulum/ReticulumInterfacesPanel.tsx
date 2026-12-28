/* eslint-disable react-hooks/set-state-in-effect */
import { Info } from 'lucide-react-motion';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ReticulumDefaultHubsPickerModal } from '@/renderer/components/reticulum/ReticulumDefaultHubsPickerModal';
import {
  applyReticulumCatalogFieldsToBody,
  firstReticulumCatalogFieldError,
  ReticulumInterfaceFieldSet,
} from '@/renderer/components/reticulum/ReticulumInterfaceFieldSet';
import { ReticulumInterfaceProfilesSection } from '@/renderer/components/reticulum/ReticulumInterfaceProfilesSection';
import { useToast } from '@/renderer/components/Toast';
import { SettingsCollapsible } from '@/renderer/components/ui/SettingsSection';
import {
  rssiForReticulumBleRnodeRow,
  useReticulumBleRnodeRssiMap,
} from '@/renderer/hooks/useReticulumBleRnodeRssiMap';
import type { ReticulumDevicePickerSelection } from '@/renderer/hooks/useReticulumInterfaceDevicePicker';
import { useReticulumInterfaceDevicePicker } from '@/renderer/hooks/useReticulumInterfaceDevicePicker';
import {
  isReticulumTcpClientLinkQualityRow,
  rttForReticulumTcpRow,
  useReticulumTcpLinkQualityMap,
} from '@/renderer/hooks/useReticulumTcpLinkQualityMap';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { rttToSignalLevel } from '@/renderer/lib/hostLinkQuality';
import { DetailsChevron } from '@/renderer/lib/icons/detailsChevron';
import { useIconTrigger } from '@/renderer/lib/icons/iconMotionContext';
import {
  humanizeReticulumStackRestartError,
  restartReticulumStack,
} from '@/renderer/lib/reticulum/restartReticulumStack';
import { isReticulumBleRnodeInterfaceRow } from '@/renderer/lib/reticulum/reticulumBleAdapterConflict';
import {
  fetchReticulumConfigAudit,
  repairReticulumConfig,
  type ReticulumConfigAuditIssue,
  type ReticulumConfigRepairKind,
} from '@/renderer/lib/reticulum/reticulumConfigAudit';
import {
  applyDefaultHubPresetsSync,
  countEnabledDefaultHubPresets,
  groupReticulumInterfacesByHubRegion,
  planDefaultHubPresetsSync,
  type ReticulumInterfaceListGroupId,
  reticulumInterfaceListGroupLabelKey,
} from '@/renderer/lib/reticulum/reticulumDefaultHubPresets';
import {
  RETICULUM_I2P_PEERS_MAX_LENGTH,
  validateReticulumI2pPeers,
} from '@/renderer/lib/reticulum/reticulumI2pPeerValidation';
import { humanizeReticulumInterfaceApiError } from '@/renderer/lib/reticulum/reticulumInterfaceApiError';
import type {
  ReticulumCatalogField,
  ReticulumIfaceUiType as ReticulumCatalogUiType,
} from '@/renderer/lib/reticulum/reticulumInterfaceCatalog';
import {
  RETICULUM_IFACE_UI_TYPES,
  reticulumCatalogFieldLabelKey,
  reticulumCatalogFields,
} from '@/renderer/lib/reticulum/reticulumInterfaceCatalog';
import {
  formatInterfaceExtraConfig,
  parseInterfaceExtraConfig,
} from '@/renderer/lib/reticulum/reticulumInterfaceExtraConfig';
import { getReticulumInterfaceHelp } from '@/renderer/lib/reticulum/reticulumInterfaceHelp';
import {
  formatReticulumInterfaceRowSummary,
  RETICULUM_IFACE_TYPE_LABELS,
} from '@/renderer/lib/reticulum/reticulumInterfaceLabels';
import {
  defaultModeForIfaceType,
  normalizeReticulumInterfaceMode,
  RETICULUM_INTERFACE_MODES,
  reticulumInterfaceModesDiverge,
} from '@/renderer/lib/reticulum/reticulumInterfaceMode';
import {
  deriveReticulumInterfaceName,
  isReticulumRnodeCallsignType,
} from '@/renderer/lib/reticulum/reticulumInterfaceName';
import {
  formatBitrate,
  reticulumInterfaceRfDetail,
} from '@/renderer/lib/reticulum/reticulumInterfaceRfDetail';
import { reticulumInterfaceChangeRequiresStackRestart } from '@/renderer/lib/reticulum/reticulumInterfaceStackRestart';
import {
  classifyReticulumLocalInterface,
  isReticulumBleRnodeSerialPort,
  reticulumLocalInterfaceTextClass,
  reticulumLocalOfflineDisplayKind,
} from '@/renderer/lib/reticulum/reticulumLocalInterfaceHealth';
import { setReticulumPrimaryLocalSerialInterface } from '@/renderer/lib/reticulum/reticulumLocalRnodePrimary';
import {
  isReticulumRmapDiscoveryCapable,
  maybeSyncReticulumRmapAfterInterfaceEnable,
  resolveRmapCoordinates,
  ReticulumRmapGpsRequiredError,
  ReticulumRmapValidationError,
  setReticulumRmapDiscoverableForInterface,
} from '@/renderer/lib/reticulum/reticulumRmapDiscovery';
import {
  buildReticulumRnodeTcpPort,
  isReticulumTcpRnodeSerialPort,
  parseReticulumRnodeTcpPort,
  type ReticulumRnodeTransportKind,
  RNODE_DEFAULT_TCP_PORT,
} from '@/renderer/lib/reticulum/reticulumRnodeTransport';
import { parseReticulumStackSettingsPayload } from '@/renderer/lib/reticulum/reticulumStackSettings';
import type {
  ReticulumInterfaceRow,
  ReticulumSerialPortOption,
} from '@/renderer/lib/reticulum/useReticulumInterfaceSnapshot';
import type { Translate } from '@/renderer/lib/translateTypes';
import { useReticulumUiStore } from '@/renderer/stores/reticulumUiStore';
import {
  formatConnectHostLiteral,
  isValidConnectHost,
  stripConnectHostBrackets,
} from '@/shared/connectHost';
import { regionFromLocales } from '@/shared/localeRegion';
import {
  isDecommissionedReticulumTcpInterfaceRow,
  RETICULUM_BACKBONE_DIRECTORY_URL,
} from '@/shared/reticulumDecommissionedHubs';
import {
  countEnabledLocallyConnectedSerialInterfaces,
  isReticulumLocallyConnectedSerialInterface,
} from '@/shared/reticulumLocalRnodePrimary';
import {
  defaultReticulumRnodePresetForRegion,
  forceApplyReticulumRnodePresetDefaults,
  parseAntennaGainDbiField,
  readAntennaGainDbiFromExtraConfig,
  reticulumRnodePresetMaxEirpDbm,
  RNODE_ANTENNA_GAIN_DBI_EXTRA_CONFIG_KEY,
  rnodeRfEirpValidationErrorKey,
} from '@/shared/reticulumRnodeRfProfiles';

import { asAppTranslationKey } from '../../lib/i18nKeys';

const DEFAULT_RNODE_PRESET_FOR_LOCALE =
  defaultReticulumRnodePresetForRegion(regionFromLocales()) || 'rnode_us';
import { clampTcpPort } from '@/shared/tcpPort';

import { ConfirmModal } from '../ConfirmModal';
import { HelpTooltip } from '../HelpTooltip';
import SignalBars from '../SignalBars';
import { INPUT_BOX_CLASS, SELECT_BOX_CLASS, TEXTAREA_BOX_SM_CLASS } from '../ui/formClasses';
import { ReticulumInterfaceDevicePickerModal } from './ReticulumInterfaceDevicePickerModal';
import {
  defaultAntennaGainDbiForPreset,
  hzToKhzFieldValue,
  hzToMhzFieldValue,
  parseKhzFieldToHz,
  parseMhzFieldToHz,
  type RnodeRfFieldValues,
  RnodeRfParamFields,
} from './RnodeRfParamFields';

type ReticulumRnodeTransport = ReticulumRnodeTransportKind;

interface ReticulumRnodePreset {
  id: string;
  label: string;
}

interface ReticulumRnodePresetGroups {
  flat: ReticulumRnodePreset[];
  coordinated: ReticulumRnodePreset[];
  community: ReticulumRnodePreset[];
  fallback: ReticulumRnodePreset[];
  legacy: ReticulumRnodePreset[];
}

function parseRnodePresetWire(body: unknown): ReticulumRnodePresetGroups {
  const wire = body as {
    presets?: ReticulumRnodePreset[];
    coordinated?: ReticulumRnodePreset[];
    community?: ReticulumRnodePreset[];
    fallback?: ReticulumRnodePreset[];
    legacy?: ReticulumRnodePreset[];
  };
  const coordinated = wire.coordinated ?? [];
  const community = wire.community ?? [];
  const fallback = wire.fallback ?? [];
  const legacy = wire.legacy ?? [];
  const flat = wire.presets ?? [...coordinated, ...community, ...fallback, ...legacy];
  return { flat, coordinated, community, fallback, legacy };
}

const RETICULUM_TCP_CLIENT_DEFAULT_PORT = 4242;

function normalizeReticulumConnectHost(host: string): string {
  return formatConnectHostLiteral(stripConnectHostBrackets(host.trim()));
}

function reticulumConnectHostIsInvalid(host: string): boolean {
  const trimmed = host.trim();
  return trimmed.length === 0 || !isValidConnectHost(trimmed);
}

/** UI type keys declared in `src/shared/reticulumInterfaceCatalog.json`. */
type ReticulumIfaceUiType = ReticulumCatalogUiType;

export interface ReticulumInterfacesPanelProps {
  sidecarApiReady: boolean;
  /** Sidecar process up — BLE RNode RSSI polls during connect, not only when API-ready. */
  sidecarRunning?: boolean;
  /** Pause BLE RSSI scans and TCP RTT probes when the panel is parked hidden. */
  isActive?: boolean;
  connecting: boolean;
  identityConfigured?: boolean;
  identityDisplayName?: string | null;
  onOpenAppGpsSettings?: () => void;
  interfaces: ReticulumInterfaceRow[];
  serialPorts: ReticulumSerialPortOption[];
  serialPortPaths: string[];
  /** Interface display names with CoreBluetooth stale-bond errors. */
  bleBondRemovedNames?: readonly string[];
  effectivePrimaryLocalSerialInterfaceId: string | null;
  onRefresh: () => Promise<unknown>;
  onBeginBleConnectGrace: () => void;
}

/** Connection tab: Reticulum interface list, add/edit/delete, device picker. */
export function ReticulumInterfacesPanel({
  sidecarApiReady,
  sidecarRunning,
  isActive = true,
  connecting,
  identityConfigured = true,
  identityDisplayName = null,
  onOpenAppGpsSettings,
  interfaces,
  serialPorts,
  serialPortPaths,
  bleBondRemovedNames,
  effectivePrimaryLocalSerialInterfaceId,
  onRefresh,
  onBeginBleConnectGrace,
}: ReticulumInterfacesPanelProps) {
  const sidecarRunningForRssi = sidecarRunning ?? sidecarApiReady;
  const { t } = useTranslation();
  const { addToast } = useToast();
  const [ifaceType, setIfaceType] = useState<ReticulumIfaceUiType>('tcp');
  const [ifaceMode, setIfaceMode] = useState<string>(() => defaultModeForIfaceType('tcp') ?? '');
  const [ifaceHost, setIfaceHost] = useState('');
  const [ifacePort, setIfacePort] = useState('4242');
  const [ifaceNetworkName, setIfaceNetworkName] = useState('');
  const [ifacePassphrase, setIfacePassphrase] = useState('');
  const [showAddPassphrase, setShowAddPassphrase] = useState(false);
  const [rnodeDeviceName, setRnodeDeviceName] = useState('');
  const [ifaceCallsign, setIfaceCallsign] = useState('');
  const [serialPort, setSerialPort] = useState('');
  const [pipeCommand, setPipeCommand] = useState('');
  const [presets, setPresets] = useState<ReticulumRnodePresetGroups>({
    flat: [],
    coordinated: [],
    community: [],
    fallback: [],
    legacy: [],
  });
  const [selectedPreset, setSelectedPreset] = useState(DEFAULT_RNODE_PRESET_FOR_LOCALE);
  const [addRfFields, setAddRfFields] = useState<RnodeRfFieldValues>(defaultAddRnodeRfFields);
  // RF interfaces default flow control on (TX ready-gate). BLE releases the
  // permit after a short READY wait so FC paces without freezing.
  const [addFlowControl, setAddFlowControl] = useState(true);
  const [addBootstrapOnly, setAddBootstrapOnly] = useState(false);
  const [auditByInterfaceId, setAuditByInterfaceId] = useState<
    Map<string, ReticulumConfigAuditIssue[]>
  >(() => new Map());
  const pendingInterfaceEditId = useReticulumUiStore((s) => s.pendingInterfaceEditId);
  const clearPendingInterfaceEdit = useReticulumUiStore((s) => s.clearPendingInterfaceEdit);
  const [bleAvailable, setBleAvailable] = useState(false);
  const [rnodeTransport, setRnodeTransport] = useState<ReticulumRnodeTransport>('serial');
  const [rnodeWifiHost, setRnodeWifiHost] = useState('');
  const [rnodeWifiPort, setRnodeWifiPort] = useState(String(RNODE_DEFAULT_TCP_PORT));
  const [seedAddresses, setSeedAddresses] = useState('');
  /** Values for catalog-declared fields (serial / ax25kiss / local), keyed by field key. */
  const [catalogFieldValues, setCatalogFieldValues] = useState<Record<string, string>>({});
  const devicePicker = useReticulumInterfaceDevicePicker();
  const [interfaceError, setInterfaceError] = useState<string | null>(null);

  const [pendingDeleteInterface, setPendingDeleteInterface] = useState<
    { mode: 'single'; id: string; name: string } | { mode: 'bulk'; ids: string[] } | null
  >(null);
  const [selectedInterfaceIds, setSelectedInterfaceIds] = useState<Set<string>>(() => new Set());
  const [editingInterface, setEditingInterface] = useState<ReticulumInterfaceRow | null>(null);
  const [restartStackHint, setRestartStackHint] = useState(false);
  const [showRmapRestartConfirm, setShowRmapRestartConfirm] = useState(false);
  const [addingDefaultHubs, setAddingDefaultHubs] = useState(false);
  const [showDefaultHubsPicker, setShowDefaultHubsPicker] = useState(false);
  const [rmapToggleBusyId, setRmapToggleBusyId] = useState<string | null>(null);
  const [deletingBulk, setDeletingBulk] = useState(false);

  useEffect(() => {
    if (!sidecarApiReady) {
      setBleAvailable(false);
      return;
    }
    void window.electronAPI.reticulum
      .proxyGet('/api/v1/rnode/presets')
      .then((body) => {
        setPresets(parseRnodePresetWire(body));
      })
      .catch((e: unknown) => {
        console.debug('[renderer/components/reticulum/ReticulumInterfacesPanel] catch:', e);
      });
    void window.electronAPI.reticulum
      .proxyGet('/api/v1/ble/availability')
      .then((body) => {
        const ble = body as { available?: boolean };
        setBleAvailable(Boolean(ble.available));
      })
      .catch((e: unknown) => {
        console.debug('[renderer/components/reticulum/ReticulumInterfacesPanel] catch:', e);
      });
  }, [sidecarApiReady]);

  const refreshAuditIssues = useCallback(async () => {
    if (!sidecarApiReady) {
      setAuditByInterfaceId(new Map());
      return;
    }
    try {
      const issues = await fetchReticulumConfigAudit();
      const map = new Map<string, ReticulumConfigAuditIssue[]>();
      for (const issue of issues) {
        if (!issue.interface_id) continue;
        const list = map.get(issue.interface_id) ?? [];
        list.push(issue);
        map.set(issue.interface_id, list);
      }
      setAuditByInterfaceId(map);
    } catch (e: unknown) {
      console.debug('[renderer/components/reticulum/ReticulumInterfacesPanel] catch:', e);
    }
  }, [sidecarApiReady]);

  useEffect(() => {
    void refreshAuditIssues();
  }, [refreshAuditIssues, interfaces]);

  useEffect(() => {
    if (!pendingInterfaceEditId) return;
    const iface = interfaces.find((row) => row.id === pendingInterfaceEditId);
    if (iface) {
      setEditingInterface(iface);
      clearPendingInterfaceEdit();
    }
  }, [pendingInterfaceEditId, interfaces, clearPendingInterfaceEdit]);

  const restartStackForInterfaceChange = useCallback(async () => {
    const result = await restartReticulumStack({
      onBeginBleConnectGrace,
      onRefresh,
      logTag: 'ReticulumInterfacesPanel',
    });
    if (result.ok && !result.restarted && result.unavailable) {
      setRestartStackHint(true);
      return;
    }
    if (!result.ok) {
      setInterfaceError(humanizeReticulumStackRestartError(result.message, t));
      setRestartStackHint(true);
      return;
    }
    setRestartStackHint(false);
  }, [onBeginBleConnectGrace, onRefresh, t]);

  const handleSetPrimaryLocalSerial = useCallback(
    async (id: string) => {
      if (!sidecarApiReady) return;
      setInterfaceError(null);
      try {
        const res = await setReticulumPrimaryLocalSerialInterface(id);
        if (!res.ok) {
          addToast(
            humanizeReticulumInterfaceApiError(
              res.error,
              t,
              'connectionPanel.reticulumInterfaces.setPrimaryFailed',
            ),
            'error',
          );
          return;
        }
        addToast(t('connectionPanel.reticulumInterfaces.setPrimarySuccess'), 'success');
        setRestartStackHint(true);
        await onRefresh();
      } catch (e) {
        console.debug('[renderer/components/reticulum/ReticulumInterfacesPanel] catch:', e);

        setInterfaceError(
          humanizeReticulumInterfaceApiError(
            errLikeToLogString(e),
            t,
            'connectionPanel.reticulumInterfaces.setPrimaryFailed',
          ),
        );
      }
    },
    [addToast, onRefresh, sidecarApiReady, t],
  );

  const handleSelectedPresetChange = useCallback((value: string) => {
    setSelectedPreset(value);
    if (!value) return;
    const defaults = forceApplyReticulumRnodePresetDefaults(value);
    if (!defaults) return;
    setAddRfFields({
      frequencyMhz: hzToMhzFieldValue(defaults.frequency),
      bandwidthKhz: hzToKhzFieldValue(defaults.bandwidth),
      spreadingFactor: String(defaults.spreading_factor),
      codingRate: String(defaults.coding_rate),
      txpower: String(defaults.txpower),
      antennaGainDbi: defaultAntennaGainDbiForPreset(value),
    });
  }, []);

  const handleIfaceTypeChange = useCallback((next: ReticulumIfaceUiType) => {
    setIfaceType(next);
    setIfaceMode(defaultModeForIfaceType(next) ?? '');
    // Field sets differ per type; carrying values across would post a key the
    // new type does not declare.
    setCatalogFieldValues({});
    setInterfaceError(null);
  }, []);

  const handleCatalogFieldChange = useCallback((key: string, value: string) => {
    setCatalogFieldValues((prev) => ({ ...prev, [key]: value }));
  }, []);

  const runInterfaceAuditRepair = useCallback(
    async (repairKind: ReticulumConfigRepairKind) => {
      try {
        const res = await repairReticulumConfig([repairKind]);
        if (!res.ok) {
          addToast(t('connectionPanel.reticulumInterfaces.auditRepairFailed'), 'error');
          return;
        }
        if (!res.repaired?.length) {
          addToast(t('connectionPanel.reticulumInterfaces.auditRepairNoChanges'), 'warning');
          await refreshAuditIssues();
          return;
        }
        addToast(t('connectionPanel.reticulumInterfaces.auditRepairSuccess'), 'success');
        if (res.restart_required) {
          await restartStackForInterfaceChange();
        }
        await onRefresh();
        await refreshAuditIssues();
      } catch (e) {
        addToast(t('connectionPanel.reticulumInterfaces.auditRepairFailed'), 'error');
        console.debug('[ReticulumInterfacesPanel] audit repair', e);
      }
    },
    [onRefresh, refreshAuditIssues, restartStackForInterfaceChange, t, addToast],
  );

  const handleAddInterface = async () => {
    setInterfaceError(null);
    try {
      const body: Record<string, unknown> = { type: ifaceType };
      // Catalog-declared types (serial / ax25kiss / local) validate and serialize
      // generically; the bespoke branches below cover the legacy types.
      const catalogFields = reticulumCatalogFields(ifaceType);
      if (catalogFields.length > 0) {
        const invalid = firstReticulumCatalogFieldError(catalogFields, catalogFieldValues);
        if (invalid) {
          const label = t(
            asAppTranslationKey(`connectionPanel.reticulumInterfaces.field.${invalid.field.key}`),
            {
              defaultValue: invalid.field.key,
            },
          );
          setInterfaceError(`${label}: ${t(asAppTranslationKey(invalid.errorKey))}`);
          return;
        }
        applyReticulumCatalogFieldsToBody(body, catalogFields, catalogFieldValues);
      }
      if (ifaceType === 'tcp' || ifaceType === 'udp' || ifaceType === 'i2p') {
        if (ifaceType === 'tcp' || ifaceType === 'udp') {
          if (reticulumConnectHostIsInvalid(ifaceHost)) {
            setInterfaceError(t('connectionPanel.reticulumInterfaces.invalidHost'));
            return;
          }
          body.host = normalizeReticulumConnectHost(ifaceHost);
        } else {
          const i2pErrorKey = validateReticulumI2pPeers(ifaceHost);
          if (i2pErrorKey) {
            setInterfaceError(
              t(asAppTranslationKey(i2pErrorKey), { max: RETICULUM_I2P_PEERS_MAX_LENGTH }),
            );
            return;
          }
          body.host = ifaceHost.trim();
        }
        if (ifaceType !== 'i2p') {
          body.port = clampTcpPort(ifacePort, RETICULUM_TCP_CLIENT_DEFAULT_PORT);
        }
      }
      if (ifaceType === 'rnode' || ifaceType === 'rnode_multi' || ifaceType === 'kiss') {
        if (ifaceType === 'rnode' && rnodeTransport === 'wifi') {
          if (reticulumConnectHostIsInvalid(rnodeWifiHost)) {
            setInterfaceError(t('connectionPanel.reticulumInterfaces.invalidHost'));
            return;
          }
          body.serial_port = buildReticulumRnodeTcpPort(
            rnodeWifiHost,
            clampTcpPort(rnodeWifiPort, RNODE_DEFAULT_TCP_PORT),
          );
        } else {
          body.serial_port = serialPort.trim();
        }
        body.flow_control = addFlowControl;
      }
      if (ifaceType === 'ble_peer') {
        const seeds = seedAddresses
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        body.seed_addresses = seeds;
      }
      body.bootstrap_only = addBootstrapOnly;
      if (ifaceType === 'rnode' || ifaceType === 'rnode_multi') {
        if (!ifaceCallsign.trim()) {
          setInterfaceError(t('connectionPanel.reticulumInterfaces.callsignRequired'));
          return;
        }
        const presetId =
          selectedPreset ||
          (ifaceType === 'rnode' && rnodeTransport === 'ble'
            ? DEFAULT_RNODE_PRESET_FOR_LOCALE
            : '');
        if (!presetId) {
          setInterfaceError(t('connectionPanel.reticulumInterfaces.rnodePresetRequired'));
          return;
        }
        const eirpErrorKey = rnodeRfEirpValidationErrorKey(presetId, addRfFields);
        if (eirpErrorKey) {
          const maxEirp = reticulumRnodePresetMaxEirpDbm(presetId) ?? 14;
          setInterfaceError(rnodeRfEirpErrorMessage(t, eirpErrorKey, maxEirp));
          return;
        }
        const presetDefaults = forceApplyReticulumRnodePresetDefaults(presetId);
        const rfForAdd: RnodeRfFieldValues = presetDefaults
          ? {
              ...addRfFields,
              frequencyMhz: hzToMhzFieldValue(presetDefaults.frequency),
              bandwidthKhz: hzToKhzFieldValue(presetDefaults.bandwidth),
              spreadingFactor: String(presetDefaults.spreading_factor),
              codingRate: String(presetDefaults.coding_rate),
            }
          : addRfFields;
        appendRnodeRfFieldsToBody(body, {
          preset: presetId,
          callsign: ifaceCallsign,
          rf: rfForAdd,
        });
      }
      const derivedName = deriveReticulumInterfaceName({
        ifaceType,
        rnodeDeviceName:
          ifaceType === 'rnode' && rnodeTransport === 'wifi'
            ? rnodeWifiHost.trim() || rnodeDeviceName
            : rnodeDeviceName,
        serialPort:
          ifaceType === 'rnode' && rnodeTransport === 'wifi'
            ? buildReticulumRnodeTcpPort(
                rnodeWifiHost,
                clampTcpPort(rnodeWifiPort, RNODE_DEFAULT_TCP_PORT),
              )
            : // Catalog types keep their device path in the generic field map.
              (catalogFieldValues.port ?? serialPort),
        serialPorts,
      });
      if (derivedName) {
        body.name = derivedName;
      }
      if (ifaceType === 'pipe') {
        body.command = pipeCommand.trim();
      }
      const mode = normalizeReticulumInterfaceMode(ifaceMode);
      if (mode) {
        body.mode = mode;
      }
      const networkName = ifaceNetworkName.trim();
      if (networkName) {
        body.network_name = networkName;
      }
      const passphrase = ifacePassphrase.trim();
      if (passphrase) {
        body.passphrase = passphrase;
      }
      const res = (await window.electronAPI.reticulum.proxyPost('/api/v1/interfaces', body)) as {
        ok?: boolean;
        error?: string;
        interface?: ReticulumInterfaceRow;
      };
      if (res?.ok === false) {
        setInterfaceError(
          humanizeReticulumInterfaceApiError(
            res.error,
            t,
            'connectionPanel.reticulumInterfaces.addFailed',
          ),
        );
        return;
      }
      await onRefresh();
      if (res.interface?.id) {
        await syncRmapAfterInterfaceChange(res.interface.id);
      }
      if (reticulumInterfaceChangeRequiresStackRestart(ifaceType)) {
        await restartStackForInterfaceChange();
      }
      if (ifaceType === 'rnode' || ifaceType === 'rnode_multi') {
        setRnodeDeviceName('');
        setIfaceCallsign('');
      }
      if (ifaceType === 'rnode' || ifaceType === 'rnode_multi' || ifaceType === 'kiss') {
        setAddFlowControl(true);
      }
    } catch (e) {
      console.debug('[renderer/components/reticulum/ReticulumInterfacesPanel] catch:', e);

      setInterfaceError(
        humanizeReticulumInterfaceApiError(
          errLikeToLogString(e),
          t,
          'connectionPanel.reticulumInterfaces.addFailed',
        ),
      );
    }
  };

  const handleAddDefaultHubPresets = async (presetIds: ReadonlySet<string>) => {
    setInterfaceError(null);
    const syncOpts = { presetIds };
    const plan = planDefaultHubPresetsSync(interfaces, syncOpts);
    if (
      plan.add.length === 0 &&
      plan.repair.length === 0 &&
      plan.disableDecommissioned.length === 0
    ) {
      setShowDefaultHubsPicker(false);
      addToast(t('connectionPanel.reticulumInterfaces.addDefaultHubsAllPresent'), 'info');
      return;
    }
    setAddingDefaultHubs(true);
    try {
      const { result } = await applyDefaultHubPresetsSync(
        interfaces,
        window.electronAPI.reticulum,
        syncOpts,
      );
      const changed = result.added + result.repaired + result.disabledDecommissioned;
      if (changed > 0) {
        await onRefresh();
        setRestartStackHint(true);
        addToast(
          t('connectionPanel.reticulumInterfaces.addDefaultHubsSuccess', {
            added: result.added,
            repaired: result.repaired + result.disabledDecommissioned,
            skipped: result.skipped,
          }),
          'success',
        );
      }
      if (result.failed.length > 0) {
        const lastFailure = result.failed.at(-1);
        if (lastFailure) {
          setInterfaceError(
            humanizeReticulumInterfaceApiError(
              lastFailure.error,
              t,
              'connectionPanel.reticulumInterfaces.addDefaultHubsFailed',
            ),
          );
        }
      } else {
        setShowDefaultHubsPicker(false);
      }
    } catch (e) {
      setInterfaceError(
        humanizeReticulumInterfaceApiError(
          errLikeToLogString(e),
          t,
          'connectionPanel.reticulumInterfaces.addDefaultHubsFailed',
        ),
      );
      console.debug('[ReticulumInterfacesPanel] add default hubs', e);
    } finally {
      setAddingDefaultHubs(false);
    }
  };

  const toggleInterface = async (
    id: string,
    enabled: boolean,
    ifaceTypeName?: string,
    opts?: { deferStackRestart?: boolean },
  ): Promise<boolean> => {
    setInterfaceError(null);
    const row = interfaces.find((iface) => iface.id === id);
    if (enabled && row && isDecommissionedReticulumTcpInterfaceRow(row)) {
      const blockedMsg = t('connectionPanel.reticulumInterfaces.decommissionedHubEnableBlocked');
      setInterfaceError(blockedMsg);
      addToast(blockedMsg, 'error');
      return false;
    }
    try {
      const path = enabled ? `/api/v1/interfaces/${id}/enable` : `/api/v1/interfaces/${id}/disable`;
      const res = (await window.electronAPI.reticulum.proxyPost(path, {})) as {
        ok?: boolean;
        error?: string;
      };
      if (res?.ok === false) {
        setInterfaceError(
          humanizeReticulumInterfaceApiError(
            res.error,
            t,
            'connectionPanel.reticulumInterfaces.toggleFailed',
          ),
        );
        return false;
      }
      await onRefresh();
      if (enabled) {
        await syncRmapAfterInterfaceChange(id);
      }
      const willRestart =
        !opts?.deferStackRestart &&
        enabled &&
        Boolean(ifaceTypeName) &&
        reticulumInterfaceChangeRequiresStackRestart(ifaceTypeName);
      if (willRestart) {
        await restartStackForInterfaceChange();
      }
      return true;
    } catch (e) {
      console.debug('[renderer/components/reticulum/ReticulumInterfacesPanel] catch:', e);

      setInterfaceError(
        humanizeReticulumInterfaceApiError(
          errLikeToLogString(e),
          t,
          'connectionPanel.reticulumInterfaces.toggleFailed',
        ),
      );
      return false;
    }
  };

  useEffect(() => {
    setSelectedInterfaceIds((prev) => {
      if (prev.size === 0) return prev;
      const valid = new Set(interfaces.map((iface) => iface.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [interfaces]);

  const deleteInterface = async (id: string) => {
    setInterfaceError(null);
    try {
      const res = (await window.electronAPI.reticulum.proxyDelete(`/api/v1/interfaces/${id}`)) as {
        ok?: boolean;
        error?: string;
      };
      if (res?.ok === false) {
        setInterfaceError(
          humanizeReticulumInterfaceApiError(
            res.error,
            t,
            'connectionPanel.reticulumInterfaces.deleteFailed',
          ),
        );
        return;
      }
      setPendingDeleteInterface(null);
      setSelectedInterfaceIds((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      if (editingInterface?.id === id) {
        setEditingInterface(null);
      }
      await onRefresh();
      await restartStackForInterfaceChange();
    } catch (e) {
      console.debug('[renderer/components/reticulum/ReticulumInterfacesPanel] catch:', e);

      setInterfaceError(
        humanizeReticulumInterfaceApiError(
          errLikeToLogString(e),
          t,
          'connectionPanel.reticulumInterfaces.deleteFailed',
        ),
      );
    }
  };

  const deleteSelectedInterfaces = async (ids: string[]) => {
    setInterfaceError(null);
    const deletableIds = new Set(
      interfaces
        .filter((iface) => !getReticulumInterfaceHelp(iface).isSystemManaged)
        .map((iface) => iface.id),
    );
    const uniqueIds = [...new Set(ids)].filter((id) => deletableIds.has(id));
    if (uniqueIds.length === 0) {
      setPendingDeleteInterface(null);
      return;
    }
    setDeletingBulk(true);
    const succeeded: string[] = [];
    let failed = 0;
    try {
      for (const id of uniqueIds) {
        try {
          const res = (await window.electronAPI.reticulum.proxyDelete(
            `/api/v1/interfaces/${id}`,
          )) as {
            ok?: boolean;
            error?: string;
          };
          if (res?.ok === false) {
            failed += 1;
            continue;
          }
          succeeded.push(id);
          if (editingInterface?.id === id) {
            setEditingInterface(null);
          }
        } catch (e: unknown) {
          console.debug('[renderer/components/reticulum/ReticulumInterfacesPanel] catch:', e);

          failed += 1;
        }
      }
      setPendingDeleteInterface(null);
      if (succeeded.length > 0) {
        setSelectedInterfaceIds((prev) => {
          if (prev.size === 0) return prev;
          const next = new Set(prev);
          for (const id of succeeded) next.delete(id);
          return next;
        });
        try {
          await onRefresh();
          await restartStackForInterfaceChange();
        } catch (e) {
          console.debug('[renderer/components/reticulum/ReticulumInterfacesPanel] catch:', e);

          setInterfaceError(
            humanizeReticulumInterfaceApiError(
              errLikeToLogString(e),
              t,
              'connectionPanel.reticulumInterfaces.deleteFailed',
            ),
          );
        }
      }
      if (failed > 0) {
        setInterfaceError(
          t('connectionPanel.reticulumInterfaces.deleteSelectedPartialFailed', {
            failed,
            total: uniqueIds.length,
          }),
        );
      }
    } finally {
      setDeletingBulk(false);
    }
  };

  const saveEditInterface = async (id: string, patch: Record<string, unknown>) => {
    setInterfaceError(null);
    const patchType = typeof patch.type === 'string' ? patch.type : '';
    const patchHost = typeof patch.host === 'string' ? patch.host : '';
    const patchSerialPort = typeof patch.serial_port === 'string' ? patch.serial_port : '';
    if (patchType === 'tcp' || patchType === 'udp') {
      if (reticulumConnectHostIsInvalid(patchHost)) {
        setInterfaceError(t('connectionPanel.reticulumInterfaces.invalidHost'));
        return;
      }
    } else if (patchType === 'i2p') {
      const i2pErrorKey = validateReticulumI2pPeers(patchHost);
      if (i2pErrorKey) {
        setInterfaceError(
          t(asAppTranslationKey(i2pErrorKey), { max: RETICULUM_I2P_PEERS_MAX_LENGTH }),
        );
        return;
      }
    } else if (patchType === 'rnode' && isReticulumTcpRnodeSerialPort(patchSerialPort)) {
      const parsed = parseReticulumRnodeTcpPort(patchSerialPort);
      if (!parsed || reticulumConnectHostIsInvalid(parsed.host)) {
        setInterfaceError(t('connectionPanel.reticulumInterfaces.invalidHost'));
        return;
      }
    }
    try {
      const res = (await window.electronAPI.reticulum.proxyPut(
        `/api/v1/interfaces/${id}`,
        patch,
      )) as { ok?: boolean; error?: string };
      if (res?.ok === false) {
        setInterfaceError(
          humanizeReticulumInterfaceApiError(
            res.error,
            t,
            'connectionPanel.reticulumInterfaces.editFailed',
          ),
        );
        return;
      }
      const editType = editingInterface?.type ?? (patchType || undefined);
      setEditingInterface(null);
      await onRefresh();
      if (reticulumInterfaceChangeRequiresStackRestart(editType, patch)) {
        await restartStackForInterfaceChange();
      }
    } catch (e) {
      console.debug('[renderer/components/reticulum/ReticulumInterfacesPanel] catch:', e);

      setInterfaceError(
        humanizeReticulumInterfaceApiError(
          errLikeToLogString(e),
          t,
          'connectionPanel.reticulumInterfaces.editFailed',
        ),
      );
    }
  };

  const actionsDisabled = !sidecarApiReady || connecting || !identityConfigured || deletingBulk;
  const defaultHubsDisabled = actionsDisabled || addingDefaultHubs;

  const syncRmapAfterInterfaceChange = useCallback(
    async (interfaceId: string) => {
      try {
        const synced = await maybeSyncReticulumRmapAfterInterfaceEnable(interfaceId, {
          discoveryName: identityDisplayName,
        });
        if (synced) {
          addToast(t('connectionPanel.reticulumRmap.syncSuccess'), 'success');
          try {
            await onRefresh();
          } catch (e) {
            console.debug('[ReticulumInterfacesPanel] rmap sync refresh ' + errLikeToLogString(e));
          }
          setShowRmapRestartConfirm(true);
        }
      } catch (e) {
        addToast(t('connectionPanel.reticulumRmap.syncFailed'), 'error');
        console.debug('[ReticulumInterfacesPanel] rmap sync ' + errLikeToLogString(e));
      }
    },
    [addToast, identityDisplayName, onRefresh, t],
  );

  const handleToggleRmapDiscoverable = useCallback(
    async (iface: ReticulumInterfaceRow) => {
      const enable = iface.discoverable !== true;
      if (enable && !resolveRmapCoordinates()) {
        addToast(t('reticulumRmapDiscovery.gpsMissingWarning'), 'error');
        onOpenAppGpsSettings?.();
        return;
      }
      setRmapToggleBusyId(iface.id);
      try {
        const stackRaw = (await window.electronAPI.reticulum.proxyGet(
          '/api/v1/stack/settings',
        )) as Record<string, unknown>;
        await setReticulumRmapDiscoverableForInterface(iface, enable, {
          discoveryName: identityDisplayName,
          interfaces,
          stackSettings: parseReticulumStackSettingsPayload(stackRaw),
        });
        addToast(
          enable
            ? t('connectionPanel.reticulumInterfaces.rmapEnableSuccess', { name: iface.name })
            : t('connectionPanel.reticulumInterfaces.rmapDisableSuccess', { name: iface.name }),
          'success',
        );
        try {
          await onRefresh();
        } catch (e) {
          console.debug('[ReticulumInterfacesPanel] rmap toggle refresh ' + errLikeToLogString(e));
        }
        setShowRmapRestartConfirm(true);
      } catch (e) {
        if (e instanceof ReticulumRmapGpsRequiredError) {
          addToast(t('reticulumRmapDiscovery.gpsMissingWarning'), 'error');
          onOpenAppGpsSettings?.();
          return;
        }
        if (e instanceof ReticulumRmapValidationError) {
          addToast(
            t('connectionPanel.reticulumInterfaces.rmapToggleFailed', {
              name: iface.name,
              error: e.message,
            }),
            'error',
          );
          return;
        }
        addToast(
          t('connectionPanel.reticulumInterfaces.rmapToggleFailed', {
            name: iface.name,
            error: errLikeToLogString(e),
          }),
          'error',
        );
        console.warn('mcL0675 [ReticulumInterfacesPanel] rmap toggle ' + errLikeToLogString(e));
      } finally {
        setRmapToggleBusyId(null);
      }
    },
    [addToast, identityDisplayName, interfaces, onOpenAppGpsSettings, onRefresh, t],
  );

  return (
    <div className="space-y-2">
      {interfaceError ? (
        <p className="text-sm text-red-400" role="alert">
          {interfaceError}
        </p>
      ) : null}
      {restartStackHint ? (
        <p className="text-xs text-orange-300" role="status">
          {t('connectionPanel.reticulumInterfaces.restartStackHint')}
        </p>
      ) : null}
      <ReticulumInterfaceProfilesSection
        interfaces={interfaces}
        actionsDisabled={actionsDisabled}
        onToggle={(id, enabled, typeName) =>
          toggleInterface(id, enabled, typeName, { deferStackRestart: true })
        }
        onApplied={(needsRestartHint) => {
          if (needsRestartHint) setRestartStackHint(true);
        }}
      />
      <InterfacesSection
        interfaces={interfaces}
        osSerialPortPaths={serialPortPaths}
        bleBondRemovedNames={bleBondRemovedNames}
        effectivePrimaryLocalSerialInterfaceId={effectivePrimaryLocalSerialInterfaceId}
        sidecarReady={sidecarApiReady}
        sidecarRunning={sidecarRunningForRssi}
        isActive={isActive}
        actionsDisabled={actionsDisabled}
        ifaceType={ifaceType}
        ifaceMode={ifaceMode}
        ifaceHost={ifaceHost}
        ifacePort={ifacePort}
        ifaceNetworkName={ifaceNetworkName}
        ifacePassphrase={ifacePassphrase}
        showAddPassphrase={showAddPassphrase}
        ifaceCallsign={ifaceCallsign}
        serialPort={serialPort}
        pipeCommand={pipeCommand}
        selectedPreset={selectedPreset}
        presets={presets}
        serialPorts={serialPorts}
        bleAvailable={bleAvailable}
        rnodeTransport={rnodeTransport}
        rnodeWifiHost={rnodeWifiHost}
        rnodeWifiPort={rnodeWifiPort}
        seedAddresses={seedAddresses}
        catalogFieldValues={catalogFieldValues}
        onCatalogFieldChange={handleCatalogFieldChange}
        addFlowControl={addFlowControl}
        onAddFlowControlChange={setAddFlowControl}
        addBootstrapOnly={addBootstrapOnly}
        onAddBootstrapOnlyChange={setAddBootstrapOnly}
        onIfaceTypeChange={handleIfaceTypeChange}
        onIfaceModeChange={setIfaceMode}
        onIfaceHostChange={setIfaceHost}
        onIfacePortChange={setIfacePort}
        onIfaceNetworkNameChange={setIfaceNetworkName}
        onIfacePassphraseChange={setIfacePassphrase}
        onToggleShowAddPassphrase={() => {
          setShowAddPassphrase((prev) => !prev);
        }}
        onIfaceCallsignChange={setIfaceCallsign}
        onRnodeDeviceNameChange={setRnodeDeviceName}
        onSerialPortChange={setSerialPort}
        onPipeCommandChange={setPipeCommand}
        onSelectedPresetChange={handleSelectedPresetChange}
        onRnodeTransportChange={setRnodeTransport}
        onRnodeWifiHostChange={setRnodeWifiHost}
        onRnodeWifiPortChange={setRnodeWifiPort}
        onSeedAddressesChange={setSeedAddresses}
        addRnodeRfFields={addRfFields}
        onAddRnodeRfFieldsChange={(patch) => {
          setAddRfFields((prev) => ({ ...prev, ...patch }));
        }}
        onPickDevice={(mode, onSelect) => {
          void devicePicker.openPicker({
            mode,
            sidecarReady: sidecarApiReady,
            onSelect,
          });
        }}
        onAdd={() => {
          void handleAddInterface();
        }}
        onToggle={(id, enabled, typeName) => {
          void toggleInterface(id, enabled, typeName);
        }}
        onDelete={(id, name) => {
          setPendingDeleteInterface({ mode: 'single', id, name });
        }}
        selectedInterfaceIds={selectedInterfaceIds}
        onToggleInterfaceSelected={(id, selected) => {
          setSelectedInterfaceIds((prev) => {
            const has = prev.has(id);
            if (selected === has) return prev;
            const next = new Set(prev);
            if (selected) next.add(id);
            else next.delete(id);
            return next;
          });
        }}
        onSelectAllDeletableInterfaces={(ids) => {
          setSelectedInterfaceIds(new Set(ids));
        }}
        onClearInterfaceSelection={() => {
          setSelectedInterfaceIds(new Set());
        }}
        onDeleteSelected={(ids) => {
          setPendingDeleteInterface({ mode: 'bulk', ids });
        }}
        editingInterface={editingInterface}
        onStartEdit={setEditingInterface}
        onCancelEdit={() => {
          setEditingInterface(null);
        }}
        onSaveEdit={(id, patch) => {
          void saveEditInterface(id, patch);
        }}
        auditByInterfaceId={auditByInterfaceId}
        onAuditRepair={(kind) => {
          void runInterfaceAuditRepair(kind);
        }}
        onAuditDisable={async (id) => {
          await toggleInterface(id, false);
          await refreshAuditIssues();
        }}
        onSetPrimaryLocalSerial={(id) => {
          void handleSetPrimaryLocalSerial(id);
        }}
        identityConfigured={identityConfigured}
        addingDefaultHubs={addingDefaultHubs}
        defaultHubsDisabled={defaultHubsDisabled}
        onAddDefaultHubs={() => {
          setShowDefaultHubsPicker(true);
        }}
        rmapToggleBusyId={rmapToggleBusyId}
        onToggleRmapDiscoverable={(iface) => {
          void handleToggleRmapDiscoverable(iface);
        }}
      />
      {showDefaultHubsPicker ? (
        <ReticulumDefaultHubsPickerModal
          interfaces={interfaces}
          confirming={addingDefaultHubs}
          onCancel={() => {
            if (!addingDefaultHubs) setShowDefaultHubsPicker(false);
          }}
          onConfirm={(presetIds) => {
            void handleAddDefaultHubPresets(presetIds);
          }}
        />
      ) : null}
      {pendingDeleteInterface ? (
        <ConfirmModal
          title={
            pendingDeleteInterface.mode === 'bulk'
              ? t('connectionPanel.reticulumInterfaces.deleteSelectedConfirmTitle')
              : t('connectionPanel.reticulumInterfaces.deleteConfirmTitle')
          }
          message={
            pendingDeleteInterface.mode === 'bulk'
              ? t('connectionPanel.reticulumInterfaces.deleteSelectedConfirmBody', {
                  count: pendingDeleteInterface.ids.length,
                })
              : t('connectionPanel.reticulumInterfaces.deleteConfirmBody', {
                  name: pendingDeleteInterface.name,
                })
          }
          confirmLabel={
            pendingDeleteInterface.mode === 'bulk'
              ? t('connectionPanel.reticulumInterfaces.deleteSelectedConfirm')
              : t('connectionPanel.reticulumInterfaces.deleteConfirm')
          }
          confirmDisabled={deletingBulk}
          onConfirm={() => {
            if (pendingDeleteInterface.mode === 'bulk') {
              void deleteSelectedInterfaces(pendingDeleteInterface.ids);
            } else {
              void deleteInterface(pendingDeleteInterface.id);
            }
          }}
          onCancel={() => {
            if (!deletingBulk) setPendingDeleteInterface(null);
          }}
        />
      ) : null}
      {showRmapRestartConfirm ? (
        <ConfirmModal
          title={t('reticulumRmapDiscovery.restartTitle')}
          message={t('reticulumRmapDiscovery.restartBody')}
          confirmLabel={t('reticulumRmapDiscovery.restartConfirm')}
          onConfirm={() => {
            setShowRmapRestartConfirm(false);
            void restartStackForInterfaceChange();
          }}
          onCancel={() => {
            setShowRmapRestartConfirm(false);
            setRestartStackHint(true);
          }}
        />
      ) : null}
      <ReticulumInterfaceDevicePickerModal
        open={devicePicker.open}
        mode={devicePicker.mode}
        devices={devicePicker.devices}
        serialPorts={devicePicker.serialPorts}
        scanning={devicePicker.scanning}
        scanError={devicePicker.scanError}
        manualPath={devicePicker.manualPath}
        onManualPathChange={devicePicker.setManualPath}
        onSelect={devicePicker.selectDevice}
        onCancel={devicePicker.close}
        onRefreshSerial={() => {
          void devicePicker.refreshSerial();
        }}
        onRescanBle={devicePicker.rescanBle}
      />
    </div>
  );
}

/**
 * Normalize a UI type or RNS class name onto a catalog key.
 *
 * Order matters: this is substring matching, so narrower names must be tested
 * before the `kiss` / `tcp` / `rnode` catch-alls (`ax25kiss` contains "kiss",
 * and `LocalInterface` must not fall through to `auto` silently).
 */
const UI_TYPE_MATCHERS: readonly [RegExp, ReticulumIfaceUiType][] = [
  [/^udp$|udpinterface/, 'udp'],
  [/^ax25kiss$|ax25/, 'ax25kiss'],
  [/^kiss$|kiss/, 'kiss'],
  [/^pipe$|pipe/, 'pipe'],
  [/^i2p$|i2p/, 'i2p'],
  [/^rnode_multi$|rnodemulti/, 'rnode_multi'],
  [/^ble_peer$|blepeer/, 'ble_peer'],
  [/^local$|localinterface/, 'local'],
  [/^serial$|serialinterface/, 'serial'],
  [/^backbone$|backboneinterface/, 'backbone'],
  [/tcp/, 'tcp'],
  [/rnode/, 'rnode'],
];

function uiTypeFromRow(type: string): ReticulumIfaceUiType {
  const normalized = type.toLowerCase();
  for (const [pattern, result] of UI_TYPE_MATCHERS) {
    if (pattern.test(normalized)) return result;
  }
  return 'auto';
}

function rnodeRfEirpErrorMessage(
  t: ReturnType<typeof useTranslation>['t'],
  errorKey: NonNullable<ReturnType<typeof rnodeRfEirpValidationErrorKey>>,
  maxEirp: number,
): string {
  switch (errorKey) {
    case 'krEirpExceedsCap':
      return t('connectionPanel.reticulumInterfaces.krEirpExceedsCap', { maxEirp });
    case 'krAntennaGainInvalid':
      return t('connectionPanel.reticulumInterfaces.krAntennaGainInvalid');
    case 'krTxPowerRequired':
      return t('connectionPanel.reticulumInterfaces.krTxPowerRequired');
    case 'krTxPowerBelowMinimum':
      return t('connectionPanel.reticulumInterfaces.krTxPowerBelowMinimum');
  }
}

function appendRnodeRfFieldsToBody(
  body: Record<string, unknown>,
  draft: { preset: string; callsign?: string; rf: RnodeRfFieldValues },
): void {
  body.preset = draft.preset || null;
  if (draft.callsign !== undefined) {
    body.callsign = draft.callsign.trim() || null;
  }
  const frequency = parseMhzFieldToHz(draft.rf.frequencyMhz);
  const bandwidth = parseKhzFieldToHz(draft.rf.bandwidthKhz);
  const spreadingFactor = Number.parseInt(draft.rf.spreadingFactor, 10);
  const codingRate = Number.parseInt(draft.rf.codingRate, 10);
  const txpower = Number.parseInt(draft.rf.txpower, 10);
  if (frequency != null) body.frequency = frequency;
  if (bandwidth != null) body.bandwidth = bandwidth;
  if (Number.isFinite(spreadingFactor)) body.spreading_factor = spreadingFactor;
  if (Number.isFinite(codingRate)) body.coding_rate = codingRate;
  if (Number.isFinite(txpower)) body.txpower = txpower;
  if (reticulumRnodePresetMaxEirpDbm(draft.preset) != null) {
    const gain = parseAntennaGainDbiField(draft.rf.antennaGainDbi);
    if (gain !== null) {
      const existing = (body.extra_config as Record<string, string> | undefined) ?? {};
      body.extra_config = {
        ...existing,
        [RNODE_ANTENNA_GAIN_DBI_EXTRA_CONFIG_KEY]: String(gain),
      };
    }
  }
}

function defaultAddRnodeRfFields(): RnodeRfFieldValues {
  const defaults = forceApplyReticulumRnodePresetDefaults(DEFAULT_RNODE_PRESET_FOR_LOCALE);
  if (!defaults) {
    return {
      frequencyMhz: '',
      bandwidthKhz: '',
      spreadingFactor: '',
      codingRate: '5',
      txpower: '17',
      antennaGainDbi: '0',
    };
  }
  const presetId = DEFAULT_RNODE_PRESET_FOR_LOCALE;
  return {
    frequencyMhz: hzToMhzFieldValue(defaults.frequency),
    bandwidthKhz: hzToKhzFieldValue(defaults.bandwidth),
    spreadingFactor: String(defaults.spreading_factor),
    codingRate: String(defaults.coding_rate),
    txpower: String(defaults.txpower),
    antennaGainDbi: defaultAntennaGainDbiForPreset(presetId),
  };
}

/** Prefill catalog field values from a stored interface row for the edit dialog. */
function seedCatalogFieldValues(
  iface: ReticulumInterfaceRow,
  fields: readonly ReticulumCatalogField[],
): Record<string, string> {
  const values: Record<string, string> = {};
  const extra = iface.extra_config ?? {};
  for (const field of fields) {
    switch (field.bind) {
      case 'serial_port':
        values[field.key] = iface.serial_port ?? '';
        break;
      case 'port':
        values[field.key] = iface.port == null ? '' : String(iface.port);
        break;
      case 'host':
        values[field.key] = iface.host ?? '';
        break;
      case 'callsign':
        values[field.key] = iface.callsign ?? '';
        break;
      case 'flow_control':
        values[field.key] = iface.flow_control ? 'true' : 'false';
        break;
      default:
        values[field.key] = extra[field.key] ?? '';
        break;
    }
  }
  return values;
}

/** Catalog fields own their keys; hide them from the raw extra_config editor so
 *  the two editors cannot silently overwrite each other. */
function extraConfigWithoutCatalogKeys(
  extra: Record<string, string> | null | undefined,
  fields: readonly ReticulumCatalogField[],
): Record<string, string> | undefined {
  if (!extra) return undefined;
  const catalogKeys = new Set(fields.map((field) => field.key));
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(extra)) {
    if (!catalogKeys.has(key)) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function buildInterfaceEditPatch(draft: {
  name: string;
  type: ReticulumIfaceUiType;
  host: string;
  port: string;
  serialPort: string;
  preset: string;
  callsign: string;
  pipeCommand: string;
  seedAddresses: string;
  mode: string;
  networkName: string;
  passphrase: string;
  flowControl: boolean;
  bootstrapOnly: boolean;
  extraConfig: Record<string, string>;
  catalogFieldValues: Readonly<Record<string, string>>;
  rf: RnodeRfFieldValues;
}): Record<string, unknown> | null {
  const body: Record<string, unknown> = { name: draft.name.trim(), type: draft.type };
  const catalogFields = reticulumCatalogFields(draft.type);
  if (catalogFields.length > 0) {
    if (firstReticulumCatalogFieldError(catalogFields, draft.catalogFieldValues)) {
      // Caller blocks Save on null, same as an unparseable mode.
      return null;
    }
    applyReticulumCatalogFieldsToBody(body, catalogFields, draft.catalogFieldValues);
  }
  if (draft.type === 'tcp' || draft.type === 'udp' || draft.type === 'i2p') {
    if (draft.type === 'tcp' || draft.type === 'udp') {
      body.host = normalizeReticulumConnectHost(draft.host);
    } else {
      body.host = draft.host.trim();
    }
    if (draft.type !== 'i2p') {
      body.port = clampTcpPort(draft.port, RETICULUM_TCP_CLIENT_DEFAULT_PORT);
    }
  }
  if (draft.type === 'rnode' || draft.type === 'rnode_multi' || draft.type === 'kiss') {
    body.serial_port = draft.serialPort.trim() || null;
    body.flow_control = draft.flowControl;
  }
  if (draft.type === 'ble_peer') {
    body.seed_addresses = draft.seedAddresses
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  body.bootstrap_only = draft.bootstrapOnly;
  if (draft.type === 'rnode' || draft.type === 'rnode_multi') {
    appendRnodeRfFieldsToBody(body, {
      preset: draft.preset,
      callsign: draft.callsign,
      rf: draft.rf,
    });
  }
  if (draft.type === 'pipe') {
    body.command = draft.pipeCommand.trim() || null;
  }
  // Send empty string (not null) when cleared so sidecar config.rs Option<String> clears IFAC.
  body.network_name = draft.networkName.trim();
  body.passphrase = draft.passphrase.trim();
  // Catalog-declared keys win over the raw extra_config editor for the same key,
  // otherwise editing e.g. `ssid` in the form would be silently reverted. Keys
  // are removed from the raw map first, so clearing an optional catalog field
  // (e.g. `client_limit`) cannot restore its previous value.
  const rawExtra = extraConfigWithoutCatalogKeys(draft.extraConfig, catalogFields);
  body.extra_config = {
    ...(rawExtra ?? {}),
    ...(body.extra_config ?? {}),
  };
  const trimmedMode = draft.mode.trim();
  if (!trimmedMode) {
    // Empty selection clears mode (sidecar accepts empty → None).
    body.mode = '';
    return body;
  }
  const mode = normalizeReticulumInterfaceMode(trimmedMode);
  if (!mode) {
    // Non-empty unknown mode must not silently clear — caller should block Save.
    return null;
  }
  body.mode = mode;
  return body;
}

function ReticulumIfacFields({
  idPrefix,
  networkName,
  passphrase,
  showPassphrase,
  disabled,
  onNetworkNameChange,
  onPassphraseChange,
  onToggleShowPassphrase,
}: Readonly<{
  idPrefix: string;
  networkName: string;
  passphrase: string;
  showPassphrase: boolean;
  disabled?: boolean;
  onNetworkNameChange: (value: string) => void;
  onPassphraseChange: (value: string) => void;
  onToggleShowPassphrase: () => void;
}>) {
  const { t } = useTranslation();
  return (
    <>
      <label className="text-ink-400 text-xs" htmlFor={`${idPrefix}-network-name`}>
        {t('connectionPanel.reticulumInterfaces.networkName')}
        <input
          id={`${idPrefix}-network-name`}
          value={networkName}
          disabled={disabled}
          onChange={(e) => {
            onNetworkNameChange(e.target.value);
          }}
          placeholder={t('connectionPanel.reticulumInterfaces.networkNamePlaceholder')}
          aria-label={t('connectionPanel.reticulumInterfaces.networkNameAria')}
          className={`${INPUT_BOX_CLASS} mt-1 block min-w-[10rem]`}
          autoComplete="off"
        />
      </label>
      <div className="text-ink-400 text-xs">
        <label className="block" htmlFor={`${idPrefix}-passphrase`}>
          {t('connectionPanel.reticulumInterfaces.passphrase')}
        </label>
        <span className="mt-1 flex items-center gap-1">
          <input
            id={`${idPrefix}-passphrase`}
            type={showPassphrase ? 'text' : 'password'}
            value={passphrase}
            disabled={disabled}
            onChange={(e) => {
              onPassphraseChange(e.target.value);
            }}
            placeholder={t('connectionPanel.reticulumInterfaces.passphrasePlaceholder')}
            aria-label={t('connectionPanel.reticulumInterfaces.passphraseAria')}
            className={`${INPUT_BOX_CLASS} block min-w-[10rem]`}
            autoComplete="new-password"
          />
          <button
            type="button"
            disabled={disabled}
            onClick={onToggleShowPassphrase}
            className="border-ink-600 text-ink-300 hover:bg-ink-800 rounded border px-2 py-1 text-xs disabled:opacity-40"
            aria-label={
              showPassphrase
                ? t('connectionPanel.reticulumInterfaces.hidePassphrase')
                : t('connectionPanel.reticulumInterfaces.showPassphrase')
            }
          >
            {showPassphrase
              ? t('connectionPanel.reticulumInterfaces.hidePassphrase')
              : t('connectionPanel.reticulumInterfaces.showPassphrase')}
          </button>
        </span>
      </div>
    </>
  );
}

interface ReticulumInterfaceModeDescriptionProps {
  readonly mode: string;
}

function ReticulumInterfaceModeDescription({
  mode,
}: Readonly<ReticulumInterfaceModeDescriptionProps>) {
  const { t } = useTranslation();
  const normalized = normalizeReticulumInterfaceMode(mode);
  if (!normalized) return null;
  return (
    <p className="text-2xs text-muted mt-1 leading-snug">
      {t(`connectionPanel.reticulumInterfaces.modeDescriptions.${normalized}`)}
    </p>
  );
}

/** Amber badge when live RNS mode differs from configured mode (silent AP rewrite). */
function ReticulumEffectiveModeBadge({
  iface,
  idSuffix,
}: {
  iface: Pick<ReticulumInterfaceRow, 'id' | 'mode' | 'runtime_mode'>;
  idSuffix?: string;
}) {
  const { t } = useTranslation();
  if (!reticulumInterfaceModesDiverge(iface.mode, iface.runtime_mode)) {
    return null;
  }
  const runtime = normalizeReticulumInterfaceMode(iface.runtime_mode);
  if (!runtime) return null;
  const modeLabel = t(`connectionPanel.reticulumInterfaces.modeOption.${runtime}`);
  const tip = t('connectionPanel.reticulumInterfaces.effectiveModeTooltip');
  const testId = `reticulum-runtime-mode-${iface.id}${idSuffix ? `-${idSuffix}` : ''}`;
  return (
    <span
      id={testId}
      className="rounded bg-orange-900/50 px-1.5 py-0.5 text-xs font-medium text-orange-200"
      title={tip}
      aria-label={t('connectionPanel.reticulumInterfaces.effectiveModeAria', {
        mode: modeLabel,
      })}
      data-testid={testId}
    >
      {t('connectionPanel.reticulumInterfaces.effectiveModeBadge', { mode: modeLabel })}
    </span>
  );
}

function ReticulumInterfaceModeSelect({
  value,
  onChange,
  disabled,
  id,
  emptyOptionKey,
  showDescription = true,
}: {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  id?: string;
  /** Empty option: add uses type default; edit clears to RNS default. */
  emptyOptionKey:
    | 'connectionPanel.reticulumInterfaces.modeDefaultAdd'
    | 'connectionPanel.reticulumInterfaces.modeDefaultEdit';
  /**
   * Inline description under the select. Disable in flex-wrap toolbars — the taller
   * cell pulls later controls (e.g. Add) up into the description band.
   */
  showDescription?: boolean;
}) {
  const { t } = useTranslation();
  const selectedMode = normalizeReticulumInterfaceMode(value);
  // Template `t()` keeps modeDescriptions.* registered for unused-key scan.
  const selectedDescription = selectedMode
    ? t(`connectionPanel.reticulumInterfaces.modeDescriptions.${selectedMode}`)
    : null;
  const selectTitle = selectedDescription ?? t('connectionPanel.reticulumInterfaces.modeHint');
  return (
    <div className="min-w-0">
      <label className="text-ink-400 block text-xs" htmlFor={id}>
        {t('connectionPanel.reticulumInterfaces.mode')}
      </label>
      <select
        id={id}
        value={value}
        disabled={disabled}
        onChange={(e) => {
          onChange(e.target.value);
        }}
        className={`${SELECT_BOX_CLASS} mt-1 block`}
        aria-label={t('connectionPanel.reticulumInterfaces.modeAria')}
        title={selectTitle}
      >
        <option value="">{t(emptyOptionKey)}</option>
        {RETICULUM_INTERFACE_MODES.map((mode) => (
          <option key={mode} value={mode}>
            {/* Template `t()` keeps modeOption.* registered for unused-key scan. */}
            {t(`connectionPanel.reticulumInterfaces.modeOption.${mode}`)}
          </option>
        ))}
      </select>
      {showDescription && selectedDescription ? (
        <p className="text-2xs text-muted mt-1 max-w-[16rem] leading-snug">{selectedDescription}</p>
      ) : null}
    </div>
  );
}

function rfFieldsFromInterface(iface: ReticulumInterfaceRow): RnodeRfFieldValues {
  return {
    frequencyMhz: hzToMhzFieldValue(iface.frequency),
    bandwidthKhz: hzToKhzFieldValue(iface.bandwidth),
    spreadingFactor: iface.spreading_factor != null ? String(iface.spreading_factor) : '',
    codingRate: iface.coding_rate != null ? String(iface.coding_rate) : '5',
    txpower: iface.txpower != null ? String(iface.txpower) : '17',
    antennaGainDbi: readAntennaGainDbiFromExtraConfig(iface.extra_config, iface.preset ?? ''),
  };
}

function RnodePresetSelect({
  value,
  onChange,
  presets,
  disabled,
  className,
  ariaLabel,
}: {
  value: string;
  onChange: (value: string) => void;
  presets: ReticulumRnodePresetGroups;
  disabled?: boolean;
  className?: string;
  ariaLabel: string;
}) {
  const { t } = useTranslation();
  const grouped = presets.coordinated.length > 0;
  return (
    <select
      value={value}
      disabled={disabled}
      onChange={(e) => {
        onChange(e.target.value);
      }}
      className={className}
      aria-label={ariaLabel}
    >
      <option value="">{t('common.emDash')}</option>
      {grouped ? (
        <>
          <optgroup label={t('connectionPanel.reticulumInterfaces.rfProfile.coordinated')}>
            {presets.coordinated.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </optgroup>
          <optgroup label={t('connectionPanel.reticulumInterfaces.rfProfile.community')}>
            {presets.community.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </optgroup>
          <optgroup label={t('connectionPanel.reticulumInterfaces.rfProfile.fallback')}>
            {presets.fallback.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </optgroup>
          <optgroup label={t('connectionPanel.reticulumInterfaces.rfProfile.legacy')}>
            {presets.legacy.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </optgroup>
        </>
      ) : (
        presets.flat.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))
      )}
    </select>
  );
}

function InterfaceEditPanel({
  iface,
  presets,
  serialPorts,
  onPickDevice,
  onSave,
  onCancel,
}: {
  iface: ReticulumInterfaceRow;
  presets: ReticulumRnodePresetGroups;
  serialPorts: ReticulumSerialPortOption[];
  onPickDevice: (
    mode: 'serial' | 'ble-peer' | 'ble-rnode',
    onSelect: (selection: ReticulumDevicePickerSelection) => void,
  ) => void;
  onSave: (patch: Record<string, unknown>) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const uiType = uiTypeFromRow(iface.type);
  const [name, setName] = useState(iface.name);
  const [host, setHost] = useState(iface.host ?? '');
  const [port, setPort] = useState(iface.port != null ? String(iface.port) : '4242');
  const [serialPort, setSerialPort] = useState(iface.serial_port ?? '');
  const parsedTcp = parseReticulumRnodeTcpPort(iface.serial_port ?? '');
  const [wifiHost, setWifiHost] = useState(parsedTcp?.host ?? '');
  const [wifiPort, setWifiPort] = useState(
    parsedTcp ? String(parsedTcp.port) : String(RNODE_DEFAULT_TCP_PORT),
  );
  const [preset, setPreset] = useState(iface.preset ?? '');
  const [callsign, setCallsign] = useState(iface.callsign ?? '');
  // Do not invent a type default: legacy omitted mode stays empty (RNS full).
  const [mode, setMode] = useState(() => normalizeReticulumInterfaceMode(iface.mode) ?? '');
  const [rfFields, setRfFields] = useState<RnodeRfFieldValues>(() => rfFieldsFromInterface(iface));
  const [seedAddresses, setSeedAddresses] = useState((iface.seed_addresses ?? []).join(', '));
  const [networkName, setNetworkName] = useState(iface.network_name ?? '');
  const [passphrase, setPassphrase] = useState(iface.passphrase ?? '');
  const [showPassphrase, setShowPassphrase] = useState(false);
  // RF-only TX ready-gate; default on when the stored row omits the key.
  const [flowControl, setFlowControl] = useState<boolean>(() => iface.flow_control ?? true);
  const [bootstrapOnly, setBootstrapOnly] = useState<boolean>(() => iface.bootstrap_only === true);
  const editCatalogFields = reticulumCatalogFields(uiType);
  const [advancedText, setAdvancedText] = useState(() =>
    formatInterfaceExtraConfig(
      extraConfigWithoutCatalogKeys(iface.extra_config, editCatalogFields),
    ),
  );
  // Seed the generic field set from the stored row: bound fields from their
  // typed slot, unbound ones from extra_config.
  const [catalogFieldValues, setCatalogFieldValues] = useState<Record<string, string>>(() =>
    seedCatalogFieldValues(iface, editCatalogFields),
  );
  const handleEditCatalogFieldChange = useCallback((key: string, value: string) => {
    setCatalogFieldValues((prev) => ({ ...prev, [key]: value }));
  }, []);
  const editUsesBleRnode = uiType === 'rnode' && isReticulumBleRnodeSerialPort(serialPort);
  const editUsesWifiRnode = uiType === 'rnode' && isReticulumTcpRnodeSerialPort(serialPort);
  const osSerialPaths = serialPorts.map((p) => p.path);
  const serialPortStale =
    serialPort.trim().length > 0 &&
    !isReticulumBleRnodeSerialPort(serialPort) &&
    !isReticulumTcpRnodeSerialPort(serialPort) &&
    osSerialPaths.length > 0 &&
    !osSerialPaths.includes(serialPort.trim());

  const editRequiresCallsign = isReticulumRnodeCallsignType(uiType);
  const canSaveEdit = Boolean(name.trim()) && (!editRequiresCallsign || callsign.trim().length > 0);

  return (
    <div className="mt-3 rounded border border-orange-700/50 bg-orange-950/10 p-3">
      <h4 className="text-sm font-medium text-orange-200">
        {t('connectionPanel.reticulumInterfaces.editTitle')}: {iface.name}
      </h4>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="text-ink-400 text-xs">
          {t('connectionPanel.reticulumInterfaces.name')}
          <input
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
            className={`${INPUT_BOX_CLASS} mt-1 block`}
          />
        </label>
        <ReticulumInterfaceModeSelect
          id={`edit-mode-${iface.id}`}
          value={mode}
          onChange={setMode}
          emptyOptionKey="connectionPanel.reticulumInterfaces.modeDefaultEdit"
          showDescription={false}
        />
        <ReticulumEffectiveModeBadge iface={iface} idSuffix="edit" />
        <ReticulumInterfaceFieldSet
          idPrefix={`edit-iface-${iface.id}`}
          fields={editCatalogFields}
          values={catalogFieldValues}
          onChange={handleEditCatalogFieldChange}
          serialPorts={serialPorts}
        />
        {uiType === 'tcp' || uiType === 'udp' ? (
          <>
            <label className="text-ink-400 text-xs">
              {t('connectionPanel.reticulumInterfaces.host')}
              <input
                value={host}
                onChange={(e) => {
                  setHost(e.target.value);
                }}
                className={`${INPUT_BOX_CLASS} mt-1 block`}
              />
            </label>
            <label className="text-ink-400 text-xs">
              {t('connectionPanel.reticulumInterfaces.port')}
              <input
                value={port}
                onChange={(e) => {
                  setPort(e.target.value);
                }}
                className={`${INPUT_BOX_CLASS} mt-1 block w-20`}
              />
            </label>
          </>
        ) : null}
        {uiType === 'rnode' || uiType === 'rnode_multi' || uiType === 'kiss' ? (
          <>
            {editUsesBleRnode ? (
              <label className="text-ink-400 text-xs">
                {t('connectionPanel.reticulumInterfaces.rnodeTransportBle')}
                <input
                  value={serialPort}
                  readOnly
                  className={`${INPUT_BOX_CLASS} mt-1 block min-w-[12rem]`}
                />
              </label>
            ) : editUsesWifiRnode ? (
              <>
                <label className="text-ink-400 text-xs">
                  {t('connectionPanel.reticulumInterfaces.rnodeWifiHost')}
                  <input
                    value={wifiHost}
                    onChange={(e) => {
                      setWifiHost(e.target.value);
                    }}
                    className={`${INPUT_BOX_CLASS} mt-1 block min-w-[10rem]`}
                    aria-label={t('connectionPanel.reticulumInterfaces.rnodeWifiHost')}
                  />
                </label>
                <label className="text-ink-400 text-xs">
                  {t('connectionPanel.reticulumInterfaces.rnodeWifiPort')}
                  <input
                    value={wifiPort}
                    onChange={(e) => {
                      setWifiPort(e.target.value);
                    }}
                    className={`${INPUT_BOX_CLASS} mt-1 block w-20`}
                    aria-label={t('connectionPanel.reticulumInterfaces.rnodeWifiPort')}
                  />
                </label>
              </>
            ) : (
              <label className="text-ink-400 text-xs">
                {t('connectionPanel.reticulumInterfaces.serialPort')}
                {serialPorts.length > 0 ? (
                  <select
                    value={serialPort}
                    onChange={(e) => {
                      setSerialPort(e.target.value);
                    }}
                    className={`${SELECT_BOX_CLASS} mt-1 block`}
                  >
                    <option value="">{t('common.emDash')}</option>
                    {serialPorts.map((p) => (
                      <option key={p.path} value={p.path}>
                        {p.label ?? p.path}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    value={serialPort}
                    onChange={(e) => {
                      setSerialPort(e.target.value);
                    }}
                    className={`${INPUT_BOX_CLASS} mt-1 block`}
                  />
                )}
              </label>
            )}
            {serialPortStale ? (
              <p className="text-xs text-orange-300" role="alert">
                {t('connectionPanel.reticulumLocalInterfaces.stalePortHint')}
              </p>
            ) : null}
            <label className="text-ink-400 text-xs">
              {t('connectionPanel.reticulumInterfaces.preset')}
              <RnodePresetSelect
                value={preset}
                onChange={(value) => {
                  setPreset(value);
                  if (!value) return;
                  const defaults = forceApplyReticulumRnodePresetDefaults(value);
                  if (!defaults) return;
                  setRfFields({
                    frequencyMhz: hzToMhzFieldValue(defaults.frequency),
                    bandwidthKhz: hzToKhzFieldValue(defaults.bandwidth),
                    spreadingFactor: String(defaults.spreading_factor),
                    codingRate: String(defaults.coding_rate),
                    txpower: String(defaults.txpower),
                    antennaGainDbi: defaultAntennaGainDbiForPreset(value),
                  });
                }}
                presets={presets}
                className="border-ink-600 bg-ink-900 mt-1 block rounded border px-2 py-1 text-sm"
                ariaLabel={t('connectionPanel.reticulumInterfaces.preset')}
              />
            </label>
            <RnodeRfParamFields
              idPrefix={`edit-${iface.id}`}
              presetId={preset || undefined}
              values={rfFields}
              onChange={(patch) => {
                setRfFields((prev) => ({ ...prev, ...patch }));
              }}
            />
            <label className="text-ink-400 flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={flowControl}
                onChange={(e) => {
                  setFlowControl(e.target.checked);
                }}
                className="h-3.5 w-3.5"
                aria-label={t('connectionPanel.reticulumInterfaces.flowControl')}
              />
              {t('connectionPanel.reticulumInterfaces.flowControl')}
            </label>
            {isReticulumBleRnodeSerialPort(serialPort) ? (
              <p className="text-2xs text-muted leading-snug">
                {t('connectionPanel.reticulumInterfaces.flowControlBleHint')}
              </p>
            ) : null}
          </>
        ) : null}
        {editRequiresCallsign ? (
          <label className="text-ink-400 text-xs">
            {t('connectionPanel.reticulumInterfaces.callsign')}
            <input
              value={callsign}
              onChange={(e) => {
                setCallsign(e.target.value);
              }}
              placeholder={t('connectionPanel.reticulumInterfaces.callsignPlaceholder')}
              className={`${INPUT_BOX_CLASS} mt-1 block`}
              aria-label={t('connectionPanel.reticulumInterfaces.callsign')}
              required
            />
          </label>
        ) : null}
        {uiType === 'ble_peer' ? (
          <label className="text-ink-400 text-xs">
            {t('connectionPanel.reticulumInterfaces.seedAddresses')}
            <input
              value={seedAddresses}
              onChange={(e) => {
                setSeedAddresses(e.target.value);
              }}
              placeholder={t('connectionPanel.reticulumInterfaces.seedAddressesPlaceholder')}
              aria-label={t('connectionPanel.reticulumInterfaces.seedAddresses')}
              className={`${INPUT_BOX_CLASS} mt-1 block min-w-[12rem]`}
            />
          </label>
        ) : null}
        {uiType === 'rnode' ||
        uiType === 'rnode_multi' ||
        uiType === 'kiss' ||
        uiType === 'ble_peer' ? (
          <button
            type="button"
            disabled={editUsesWifiRnode}
            onClick={() => {
              const mode =
                uiType === 'ble_peer' ? 'ble-peer' : editUsesBleRnode ? 'ble-rnode' : 'serial';
              onPickDevice(mode, (selection) => {
                if (uiType === 'ble_peer') {
                  setSeedAddresses((prev) =>
                    prev.trim() ? `${prev},${selection.value}` : selection.value,
                  );
                  return;
                }
                setSerialPort(selection.value);
                if (isReticulumRnodeCallsignType(uiType) || uiType === 'kiss') {
                  setName(
                    deriveReticulumInterfaceName({
                      ifaceType: uiType,
                      rnodeDeviceName: selection.deviceName,
                      serialPort: selection.value,
                      serialPorts,
                    }),
                  );
                }
              });
            }}
            className="rounded border border-orange-600 px-2 py-1.5 text-xs text-orange-200 hover:bg-orange-950/40 disabled:opacity-40"
            aria-label={t('connectionPanel.reticulumInterfaces.pickDevice')}
          >
            {t('connectionPanel.reticulumInterfaces.pickDevice')}
          </button>
        ) : null}
        <ReticulumIfacFields
          idPrefix={`edit-ifac-${iface.id}`}
          networkName={networkName}
          passphrase={passphrase}
          showPassphrase={showPassphrase}
          onNetworkNameChange={setNetworkName}
          onPassphraseChange={setPassphrase}
          onToggleShowPassphrase={() => {
            setShowPassphrase((prev) => !prev);
          }}
        />
        <label className="text-ink-400 flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={bootstrapOnly}
            onChange={(e) => {
              setBootstrapOnly(e.target.checked);
            }}
            className="h-3.5 w-3.5"
            aria-label={t('connectionPanel.reticulumInterfaces.bootstrapOnly')}
          />
          {t('connectionPanel.reticulumInterfaces.bootstrapOnly')}
        </label>
        <p className="text-2xs text-muted leading-snug">
          {t('connectionPanel.reticulumInterfaces.bootstrapOnlyHint')}
        </p>
      </div>
      <ReticulumInterfaceModeDescription mode={mode} />
      <details className="group border-ink-700 bg-ink-950/40 mt-3 rounded border p-2">
        <summary className="flex cursor-pointer list-none items-center gap-2 text-xs text-orange-200/90">
          <DetailsChevron className="h-3.5 w-3.5 shrink-0 transition-transform group-open:rotate-180" />
          {t('connectionPanel.reticulumInterfaces.advanced')}
        </summary>
        <p className="text-muted mt-2 text-xs">
          {t('connectionPanel.reticulumInterfaces.advancedHint')}
        </p>
        <label className="text-ink-400 mt-2 block text-xs" htmlFor={`edit-advanced-${iface.id}`}>
          <span className="sr-only">{t('connectionPanel.reticulumInterfaces.advancedAria')}</span>
          <textarea
            id={`edit-advanced-${iface.id}`}
            value={advancedText}
            onChange={(e) => {
              setAdvancedText(e.target.value);
            }}
            rows={5}
            spellCheck={false}
            aria-label={t('connectionPanel.reticulumInterfaces.advancedAria')}
            className={`${TEXTAREA_BOX_SM_CLASS} mt-1 w-full font-mono`}
          />
        </label>
      </details>
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          disabled={!canSaveEdit}
          onClick={() => {
            const resolvedSerialPort = editUsesWifiRnode
              ? buildReticulumRnodeTcpPort(wifiHost, clampTcpPort(wifiPort, RNODE_DEFAULT_TCP_PORT))
              : serialPort;
            const parsedExtra = parseInterfaceExtraConfig(advancedText);
            for (const key of parsedExtra.reservedKeys) {
              addToast(
                t('connectionPanel.reticulumInterfaces.advancedKeyReserved', { key }),
                'error',
              );
            }
            // Catalog inputs own their keys; reject raw Advanced entries so a
            // cleared field cannot be overridden (or silently reverted).
            const catalogFieldByKey = new Map(editCatalogFields.map((field) => [field.key, field]));
            const catalogOwnedKeys = Object.keys(parsedExtra.extraConfig).filter((key) =>
              catalogFieldByKey.has(key),
            );
            if (catalogOwnedKeys.length > 0) {
              for (const key of catalogOwnedKeys) {
                const field = catalogFieldByKey.get(key);
                const label = field
                  ? t(asAppTranslationKey(reticulumCatalogFieldLabelKey(field)), {
                      defaultValue: key,
                    })
                  : key;
                addToast(
                  t('connectionPanel.reticulumInterfaces.advancedCatalogKeyReserved', {
                    key,
                    field: label,
                  }),
                  'error',
                );
              }
              return;
            }
            const eirpErrorKey = rnodeRfEirpValidationErrorKey(preset, rfFields, {
              fallbackConductedTxpowerDbm: iface.txpower,
              presetChangeForcesPresetTxpower:
                uiType === 'rnode' && preset !== (iface.preset ?? ''),
            });
            if (eirpErrorKey) {
              const maxEirp = reticulumRnodePresetMaxEirpDbm(preset) ?? 14;
              addToast(rnodeRfEirpErrorMessage(t, eirpErrorKey, maxEirp), 'error');
              return;
            }
            const patch = buildInterfaceEditPatch({
              name,
              type: uiType,
              host,
              port,
              serialPort: resolvedSerialPort,
              preset,
              callsign,
              pipeCommand: '',
              seedAddresses,
              mode,
              networkName,
              passphrase,
              flowControl,
              bootstrapOnly,
              extraConfig: parsedExtra.extraConfig,
              catalogFieldValues,
              rf: rfFields,
            });
            if (!patch) {
              const fieldError = firstReticulumCatalogFieldError(
                editCatalogFields,
                catalogFieldValues,
              );
              addToast(
                fieldError
                  ? `${t(
                      asAppTranslationKey(
                        `connectionPanel.reticulumInterfaces.field.${fieldError.field.key}`,
                      ),
                      {
                        defaultValue: fieldError.field.key,
                      },
                    )}: ${t(asAppTranslationKey(fieldError.errorKey))}`
                  : t('connectionPanel.reticulumInterfaces.invalidMode'),
                'error',
              );
              return;
            }
            onSave(patch);
          }}
          className="rounded bg-orange-700 px-3 py-1.5 text-sm text-white hover:bg-orange-600 disabled:opacity-40"
        >
          {t('connectionPanel.reticulumInterfaces.saveEdit')}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="border-ink-600 text-ink-300 hover:bg-ink-800 rounded border px-3 py-1.5 text-sm"
        >
          {t('connectionPanel.reticulumInterfaces.cancelEdit')}
        </button>
      </div>
    </div>
  );
}

function interfaceListGroupLabel(t: Translate, groupId: ReticulumInterfaceListGroupId): string {
  return t(asAppTranslationKey(reticulumInterfaceListGroupLabelKey(groupId)));
}

function InterfacesSection({
  interfaces,
  osSerialPortPaths,
  bleBondRemovedNames,
  effectivePrimaryLocalSerialInterfaceId,
  sidecarReady,
  sidecarRunning,
  isActive = true,
  actionsDisabled,
  ifaceType,
  ifaceMode,
  ifaceHost,
  ifacePort,
  ifaceNetworkName,
  ifacePassphrase,
  showAddPassphrase,
  ifaceCallsign,
  serialPort,
  pipeCommand,
  selectedPreset,
  presets,
  serialPorts,
  bleAvailable,
  rnodeTransport,
  rnodeWifiHost,
  rnodeWifiPort,
  seedAddresses,
  addFlowControl,
  onAddFlowControlChange,
  addBootstrapOnly,
  onAddBootstrapOnlyChange,
  onIfaceTypeChange,
  onIfaceModeChange,
  onIfaceHostChange,
  onIfacePortChange,
  onIfaceNetworkNameChange,
  onIfacePassphraseChange,
  onToggleShowAddPassphrase,
  onIfaceCallsignChange,
  onRnodeDeviceNameChange,
  onSerialPortChange,
  onPipeCommandChange,
  onSelectedPresetChange,
  onRnodeTransportChange,
  onRnodeWifiHostChange,
  onRnodeWifiPortChange,
  onSeedAddressesChange,
  addRnodeRfFields,
  onAddRnodeRfFieldsChange,
  onPickDevice,
  onAdd,
  onToggle,
  onDelete,
  selectedInterfaceIds,
  onToggleInterfaceSelected,
  onSelectAllDeletableInterfaces,
  onClearInterfaceSelection,
  onDeleteSelected,
  editingInterface,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  auditByInterfaceId,
  onAuditRepair,
  onAuditDisable,
  onSetPrimaryLocalSerial,
  identityConfigured,
  addingDefaultHubs,
  defaultHubsDisabled,
  onAddDefaultHubs,
  rmapToggleBusyId,
  onToggleRmapDiscoverable,
  catalogFieldValues,
  onCatalogFieldChange,
}: {
  interfaces: ReticulumInterfaceRow[];
  osSerialPortPaths: string[];
  bleBondRemovedNames?: readonly string[];
  effectivePrimaryLocalSerialInterfaceId: string | null;
  sidecarReady: boolean;
  sidecarRunning: boolean;
  isActive?: boolean;
  actionsDisabled: boolean;
  ifaceType: ReticulumIfaceUiType;
  ifaceMode: string;
  ifaceHost: string;
  ifacePort: string;
  ifaceNetworkName: string;
  ifacePassphrase: string;
  showAddPassphrase: boolean;
  ifaceCallsign: string;
  serialPort: string;
  pipeCommand: string;
  selectedPreset: string;
  presets: ReticulumRnodePresetGroups;
  serialPorts: ReticulumSerialPortOption[];
  bleAvailable: boolean;
  rnodeTransport: ReticulumRnodeTransport;
  rnodeWifiHost: string;
  rnodeWifiPort: string;
  seedAddresses: string;
  addRnodeRfFields: RnodeRfFieldValues;
  onAddRnodeRfFieldsChange: (patch: Partial<RnodeRfFieldValues>) => void;
  catalogFieldValues: Readonly<Record<string, string>>;
  onCatalogFieldChange: (key: string, value: string) => void;
  addFlowControl: boolean;
  onAddFlowControlChange: (v: boolean) => void;
  addBootstrapOnly: boolean;
  onAddBootstrapOnlyChange: (v: boolean) => void;
  onIfaceTypeChange: (v: ReticulumIfaceUiType) => void;
  onIfaceModeChange: (v: string) => void;
  onIfaceHostChange: (v: string) => void;
  onIfacePortChange: (v: string) => void;
  onIfaceNetworkNameChange: (v: string) => void;
  onIfacePassphraseChange: (v: string) => void;
  onToggleShowAddPassphrase: () => void;
  onIfaceCallsignChange: (v: string) => void;
  onRnodeDeviceNameChange: (v: string) => void;
  onSerialPortChange: (v: string) => void;
  onPipeCommandChange: (v: string) => void;
  onSelectedPresetChange: (v: string) => void;
  onRnodeTransportChange: (v: ReticulumRnodeTransport) => void;
  onRnodeWifiHostChange: (v: string) => void;
  onRnodeWifiPortChange: (v: string) => void;
  onSeedAddressesChange: (v: string) => void;
  onPickDevice: (
    mode: 'serial' | 'ble-peer' | 'ble-rnode',
    onSelect: (selection: ReticulumDevicePickerSelection) => void,
  ) => void;
  onAdd: () => void;
  onToggle: (id: string, enabled: boolean, ifaceType: string) => void;
  onDelete: (id: string, name: string) => void;
  selectedInterfaceIds: ReadonlySet<string>;
  onToggleInterfaceSelected: (id: string, selected: boolean) => void;
  onSelectAllDeletableInterfaces: (ids: string[]) => void;
  onClearInterfaceSelection: () => void;
  onDeleteSelected: (ids: string[]) => void;
  editingInterface: ReticulumInterfaceRow | null;
  onStartEdit: (iface: ReticulumInterfaceRow) => void;
  onCancelEdit: () => void;
  onSaveEdit: (id: string, patch: Record<string, unknown>) => void;
  auditByInterfaceId: Map<string, ReticulumConfigAuditIssue[]>;
  onAuditRepair: (kind: ReticulumConfigRepairKind) => void;
  onAuditDisable: (id: string) => Promise<void>;
  onSetPrimaryLocalSerial: (id: string) => void;
  identityConfigured: boolean;
  addingDefaultHubs: boolean;
  defaultHubsDisabled: boolean;
  onAddDefaultHubs: () => void;
  rmapToggleBusyId: string | null;
  onToggleRmapDiscoverable: (iface: ReticulumInterfaceRow) => void;
}) {
  const { t } = useTranslation();
  const purposeIconTrigger = useIconTrigger();
  const bleRnodeRssiByAddress = useReticulumBleRnodeRssiMap(interfaces, sidecarRunning && isActive);
  const tcpRttById = useReticulumTcpLinkQualityMap(interfaces, sidecarReady, isActive);
  const enabledLocalSerialCount = countEnabledLocallyConnectedSerialInterfaces(interfaces);
  const enabledDefaultBackboneCount = countEnabledDefaultHubPresets(interfaces);
  const interfaceGroups = groupReticulumInterfacesByHubRegion(interfaces);
  const deletableInterfaceIds = useMemo(
    () =>
      interfaces
        .filter((iface) => !getReticulumInterfaceHelp(iface).isSystemManaged)
        .map((iface) => iface.id),
    [interfaces],
  );
  const allDeletableSelected =
    deletableInterfaceIds.length > 0 &&
    deletableInterfaceIds.every((id) => selectedInterfaceIds.has(id));
  const selectedDeletableCount = deletableInterfaceIds.filter((id) =>
    selectedInterfaceIds.has(id),
  ).length;
  const showPrimaryControls = enabledLocalSerialCount >= 2;
  const primaryInterfaceName =
    interfaces.find((row) => row.id === effectivePrimaryLocalSerialInterfaceId)?.name ?? '';
  const showHostPort = ifaceType === 'tcp' || ifaceType === 'udp' || ifaceType === 'i2p';
  const showSerial = ifaceType === 'rnode' || ifaceType === 'rnode_multi' || ifaceType === 'kiss';
  const showRnodePreset = ifaceType === 'rnode' || ifaceType === 'rnode_multi';
  const showBlePeer = ifaceType === 'ble_peer';
  const showRnodeBle = ifaceType === 'rnode' && rnodeTransport === 'ble';
  const showRnodeWifi = ifaceType === 'rnode' && rnodeTransport === 'wifi';
  const catalogFields = reticulumCatalogFields(ifaceType);
  const catalogUsesSerialPort = catalogFields.some((f) => f.kind === 'serialPort');
  const needsDevicePicker =
    (showSerial && !showRnodeBle && !showRnodeWifi) ||
    showBlePeer ||
    showRnodeBle ||
    catalogUsesSerialPort;
  const pickerMode =
    ifaceType === 'ble_peer'
      ? ('ble-peer' as const)
      : showRnodeBle
        ? ('ble-rnode' as const)
        : ('serial' as const);

  const localRowReason = (iface: ReticulumInterfaceRow): string | null => {
    const health = classifyReticulumLocalInterface(iface, osSerialPortPaths);
    if (health === 'stale_port') {
      return t('connectionPanel.reticulumInterfaces.localOfflineRowStale', {
        port: iface.serial_port ?? '',
      });
    }
    if (health === 'enabled_down') {
      const kind = reticulumLocalOfflineDisplayKind(iface);
      if (kind === 'ble') {
        if (bleBondRemovedNames?.includes(iface.name)) {
          return t('connectionPanel.reticulumInterfaces.localOfflineRowBleBondStale');
        }
        return t('connectionPanel.reticulumInterfaces.localOfflineRowBle');
      }
      if (kind === 'wifi') {
        return t('connectionPanel.reticulumInterfaces.localOfflineRowWifi');
      }
      return t('connectionPanel.reticulumInterfaces.localOfflineRow');
    }
    return null;
  };

  return (
    <SettingsCollapsible
      title={t('connectionPanel.reticulumInterfaces.title')}
      anchorId="connection.reticulumInterfaces.list"
      titleAs="span"
    >
      <div className="space-y-1">
        <p id="reticulum-default-hubs" className="text-muted text-xs">
          {t('connectionPanel.reticulumInterfaces.defaultHubsLabel')}
        </p>
        <p className="text-sm font-medium text-orange-200" role="status">
          <strong className="font-semibold text-orange-50">
            {t('connectionPanel.reticulumInterfaces.backboneEnableGuidanceLead')}
          </strong>
          {t('connectionPanel.reticulumInterfaces.backboneEnableGuidanceBody')}
        </p>
        {enabledDefaultBackboneCount > 3 ? (
          <p className="text-xs text-orange-300" role="status">
            {t('connectionPanel.reticulumInterfaces.backboneEnableTooMany', {
              count: enabledDefaultBackboneCount,
            })}
          </p>
        ) : null}
        <p className="text-muted text-xs">
          {t('connectionPanel.reticulumInterfaces.backboneDirectoryHint')}{' '}
          <a
            href={RETICULUM_BACKBONE_DIRECTORY_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="hover:text-brand-green text-ink-300 underline transition-colors"
            aria-label={t('connectionPanel.reticulumInterfaces.backboneDirectoryLinkAria')}
          >
            {t('connectionPanel.reticulumInterfaces.backboneDirectoryLink')}
          </a>
        </p>
        {!identityConfigured ? (
          <p className="text-xs text-orange-300" role="status">
            {t('connectionPanel.reticulumInterfaces.identityRequiredHint')}
          </p>
        ) : null}
        <button
          type="button"
          data-setting-anchor="connection.reticulumInterfaces.addDefaultHubs"
          disabled={defaultHubsDisabled}
          onClick={onAddDefaultHubs}
          className="rounded border border-orange-600/70 bg-orange-950/20 px-3 py-1.5 text-xs font-medium text-orange-200 transition-colors hover:bg-orange-950/40 disabled:opacity-40"
          aria-label={t('connectionPanel.reticulumInterfaces.addDefaultHubsAria')}
        >
          {addingDefaultHubs
            ? t('common.loading')
            : t('connectionPanel.reticulumInterfaces.addDefaultHubs')}
        </button>
      </div>
      <div
        data-setting-anchor="connection.reticulumInterfaces.addInterface"
        className="flex flex-wrap items-end gap-2"
      >
        <label className="text-ink-400 text-xs">
          {t('connectionPanel.reticulumInterfaces.type')}
          <select
            value={ifaceType}
            disabled={actionsDisabled}
            onChange={(e) => {
              onIfaceTypeChange(e.target.value as ReticulumIfaceUiType);
            }}
            className={`${SELECT_BOX_CLASS} mt-1 block`}
            aria-label={t('connectionPanel.reticulumInterfaces.type')}
          >
            {RETICULUM_IFACE_UI_TYPES.filter(
              // BLE Peer only makes sense when the host has a BLE adapter.
              (type) => type !== 'ble_peer' || bleAvailable,
            ).map((type) => (
              <option key={type} value={type}>
                {type === 'ble_peer'
                  ? t('connectionPanel.reticulumInterfaces.blePeerType')
                  : RETICULUM_IFACE_TYPE_LABELS[type]}
              </option>
            ))}
          </select>
        </label>
        <ReticulumInterfaceModeSelect
          id="reticulum-add-iface-mode"
          value={ifaceMode}
          onChange={onIfaceModeChange}
          disabled={actionsDisabled}
          emptyOptionKey="connectionPanel.reticulumInterfaces.modeDefaultAdd"
          showDescription={false}
        />
        {ifaceType === 'rnode' ? (
          <label className="text-ink-400 text-xs">
            {t('connectionPanel.reticulumInterfaces.rnodeTransport')}
            <select
              value={rnodeTransport}
              disabled={actionsDisabled}
              onChange={(e) => {
                onRnodeTransportChange(e.target.value as ReticulumRnodeTransport);
              }}
              className={`${SELECT_BOX_CLASS} mt-1 block`}
              aria-label={t('connectionPanel.reticulumInterfaces.rnodeTransport')}
            >
              <option value="serial">
                {t('connectionPanel.reticulumInterfaces.rnodeTransportSerial')}
              </option>
              {bleAvailable ? (
                <option value="ble">
                  {t('connectionPanel.reticulumInterfaces.rnodeTransportBle')}
                </option>
              ) : null}
              <option value="wifi">
                {t('connectionPanel.reticulumInterfaces.rnodeTransportWifi')}
              </option>
            </select>
            {rnodeTransport === 'ble' ? (
              <p className="text-muted text-label mt-1">
                {t('connectionPanel.reticulumInterfaces.rnodeTransportBleHint')}
              </p>
            ) : null}
          </label>
        ) : null}
        {showRnodeWifi ? (
          <>
            <label className="text-ink-400 text-xs">
              {t('connectionPanel.reticulumInterfaces.rnodeWifiHost')}
              <input
                value={rnodeWifiHost}
                disabled={actionsDisabled}
                onChange={(e) => {
                  onRnodeWifiHostChange(e.target.value);
                }}
                placeholder={t('connectionPanel.reticulumInterfaces.rnodeWifiHostPlaceholder')}
                className={`${INPUT_BOX_CLASS} mt-1 block min-w-[10rem]`}
                aria-label={t('connectionPanel.reticulumInterfaces.rnodeWifiHost')}
              />
            </label>
            <label className="text-ink-400 text-xs">
              {t('connectionPanel.reticulumInterfaces.rnodeWifiPort')}
              <input
                value={rnodeWifiPort}
                disabled={actionsDisabled}
                onChange={(e) => {
                  onRnodeWifiPortChange(e.target.value);
                }}
                className={`${INPUT_BOX_CLASS} mt-1 block w-20`}
                aria-label={t('connectionPanel.reticulumInterfaces.rnodeWifiPort')}
              />
            </label>
          </>
        ) : null}
        {ifaceType === 'rnode' && rnodeTransport === 'wifi' ? (
          <details className="text-ink-400 w-full text-xs">
            <summary className="cursor-pointer text-orange-200/90">
              {t('connectionPanel.reticulumInterfaces.rnodeWifiSetupTitle')}
            </summary>
            <p className="text-label text-ink-400 mt-2 leading-relaxed whitespace-pre-line">
              {t('connectionPanel.reticulumInterfaces.rnodeWifiSetupHint')}
            </p>
          </details>
        ) : null}
        {showRnodePreset ? (
          <>
            <label className="text-ink-400 text-xs">
              {t('connectionPanel.reticulumInterfaces.callsign')}
              <input
                value={ifaceCallsign}
                disabled={actionsDisabled}
                onChange={(e) => {
                  onIfaceCallsignChange(e.target.value);
                }}
                placeholder={t('connectionPanel.reticulumInterfaces.callsignPlaceholder')}
                className={`${INPUT_BOX_CLASS} mt-1 block w-28`}
                aria-label={t('connectionPanel.reticulumInterfaces.callsign')}
                required
              />
            </label>
            <label className="text-ink-400 text-xs">
              {t('connectionPanel.reticulumInterfaces.preset')}
              <RnodePresetSelect
                value={selectedPreset}
                onChange={onSelectedPresetChange}
                presets={presets}
                disabled={actionsDisabled}
                className="border-ink-600 bg-ink-900 mt-1 block rounded border px-2 py-1 text-sm disabled:opacity-50"
                ariaLabel={t('connectionPanel.reticulumInterfaces.preset')}
              />
            </label>
            {reticulumRnodePresetMaxEirpDbm(selectedPreset) != null ? (
              <RnodeRfParamFields
                idPrefix="add-rnode-rf"
                presetId={selectedPreset}
                fieldsScope="eirpPowerOnly"
                values={addRnodeRfFields}
                disabled={actionsDisabled}
                onChange={(patch) => {
                  onAddRnodeRfFieldsChange(patch);
                }}
              />
            ) : null}
          </>
        ) : null}
        {showHostPort ? (
          <>
            <label className="text-ink-400 text-xs">
              {t('connectionPanel.reticulumInterfaces.host')}
              <input
                value={ifaceHost}
                disabled={actionsDisabled}
                onChange={(e) => {
                  onIfaceHostChange(e.target.value);
                }}
                className={`${INPUT_BOX_CLASS} mt-1 block`}
              />
            </label>
            {ifaceType !== 'i2p' ? (
              <label className="text-ink-400 text-xs">
                {t('connectionPanel.reticulumInterfaces.port')}
                <input
                  value={ifacePort}
                  disabled={actionsDisabled}
                  onChange={(e) => {
                    onIfacePortChange(e.target.value);
                  }}
                  className={`${INPUT_BOX_CLASS} mt-1 block w-20`}
                />
              </label>
            ) : null}
          </>
        ) : null}
        {ifaceType === 'pipe' ? (
          <label className="text-ink-400 text-xs">
            {t('connectionPanel.reticulumInterfaces.pipeCommand')}
            <input
              value={pipeCommand}
              disabled={actionsDisabled}
              onChange={(e) => {
                onPipeCommandChange(e.target.value);
              }}
              className={`${INPUT_BOX_CLASS} mt-1 block min-w-[12rem]`}
            />
          </label>
        ) : null}
        {showSerial &&
        !(ifaceType === 'rnode' && (rnodeTransport === 'ble' || rnodeTransport === 'wifi')) ? (
          <label className="text-ink-400 text-xs">
            {t('connectionPanel.reticulumInterfaces.serialPort')}
            {serialPorts.length > 0 ? (
              <select
                value={serialPort}
                disabled={actionsDisabled}
                onChange={(e) => {
                  const path = e.target.value;
                  onSerialPortChange(path);
                  const port = serialPorts.find((p) => p.path === path);
                  onRnodeDeviceNameChange(port?.label?.trim() || path);
                }}
                className={`${SELECT_BOX_CLASS} mt-1 block`}
              >
                <option value="">{t('common.emDash')}</option>
                {serialPorts.map((p) => (
                  <option key={p.path} value={p.path}>
                    {p.label ?? p.path}
                  </option>
                ))}
              </select>
            ) : (
              <input
                value={serialPort}
                disabled={actionsDisabled}
                onChange={(e) => {
                  const path = e.target.value;
                  onSerialPortChange(path);
                  onRnodeDeviceNameChange(path);
                }}
                className={`${INPUT_BOX_CLASS} mt-1 block`}
              />
            )}
          </label>
        ) : null}
        {showBlePeer ? (
          <label className="text-ink-400 text-xs">
            {t('connectionPanel.reticulumInterfaces.seedAddresses')}
            <input
              value={seedAddresses}
              disabled={actionsDisabled}
              onChange={(e) => {
                onSeedAddressesChange(e.target.value);
              }}
              placeholder={t('connectionPanel.reticulumInterfaces.seedAddressesPlaceholder')}
              aria-label={t('connectionPanel.reticulumInterfaces.seedAddresses')}
              className={`${INPUT_BOX_CLASS} mt-1 block min-w-[12rem]`}
            />
          </label>
        ) : null}
        {showRnodeBle ? (
          <label className="text-ink-400 text-xs">
            {t('connectionPanel.reticulumInterfaces.rnodeTransportBle')}
            <input
              value={serialPort}
              readOnly
              className={`${INPUT_BOX_CLASS} mt-1 block min-w-[12rem]`}
            />
          </label>
        ) : null}
        <ReticulumInterfaceFieldSet
          idPrefix="reticulum-add-iface"
          fields={catalogFields}
          values={catalogFieldValues}
          onChange={onCatalogFieldChange}
          disabled={actionsDisabled}
          serialPorts={serialPorts}
        />
        {needsDevicePicker ? (
          <button
            type="button"
            disabled={actionsDisabled || (!sidecarReady && pickerMode !== 'serial')}
            onClick={() => {
              onPickDevice(pickerMode, (selection) => {
                if (ifaceType === 'ble_peer') {
                  onSeedAddressesChange(
                    seedAddresses.trim() ? `${seedAddresses},${selection.value}` : selection.value,
                  );
                  return;
                }
                if (catalogUsesSerialPort) {
                  onCatalogFieldChange('port', selection.value);
                  onRnodeDeviceNameChange(selection.deviceName?.trim() || selection.value);
                  return;
                }
                onSerialPortChange(selection.value);
                onRnodeDeviceNameChange(selection.deviceName?.trim() || selection.value);
              });
            }}
            className="rounded border border-orange-600 px-2 py-1.5 text-xs text-orange-200 hover:bg-orange-950/40 disabled:opacity-40"
            aria-label={t('connectionPanel.reticulumInterfaces.pickDevice')}
          >
            {t('connectionPanel.reticulumInterfaces.pickDevice')}
          </button>
        ) : null}
        {showSerial ? (
          <>
            <label className="text-ink-400 flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={addFlowControl}
                disabled={actionsDisabled}
                onChange={(e) => {
                  onAddFlowControlChange(e.target.checked);
                }}
                className="h-3.5 w-3.5"
                aria-label={t('connectionPanel.reticulumInterfaces.flowControl')}
              />
              {t('connectionPanel.reticulumInterfaces.flowControl')}
            </label>
            {showRnodeBle ? (
              <p className="text-2xs text-muted leading-snug">
                {t('connectionPanel.reticulumInterfaces.flowControlBleHint')}
              </p>
            ) : null}
          </>
        ) : null}
        <ReticulumIfacFields
          idPrefix="add-ifac"
          networkName={ifaceNetworkName}
          passphrase={ifacePassphrase}
          showPassphrase={showAddPassphrase}
          disabled={actionsDisabled}
          onNetworkNameChange={onIfaceNetworkNameChange}
          onPassphraseChange={onIfacePassphraseChange}
          onToggleShowPassphrase={onToggleShowAddPassphrase}
        />
        <label
          data-setting-anchor="connection.reticulumInterfaces.bootstrapOnly"
          className="text-ink-400 flex items-center gap-2 text-xs"
        >
          <input
            type="checkbox"
            checked={addBootstrapOnly}
            disabled={actionsDisabled}
            onChange={(e) => {
              onAddBootstrapOnlyChange(e.target.checked);
            }}
            className="h-3.5 w-3.5"
            aria-label={t('connectionPanel.reticulumInterfaces.bootstrapOnly')}
          />
          {t('connectionPanel.reticulumInterfaces.bootstrapOnly')}
        </label>
        <p className="text-2xs text-muted leading-snug">
          {t('connectionPanel.reticulumInterfaces.bootstrapOnlyHint')}
        </p>
      </div>
      <ReticulumInterfaceModeDescription mode={ifaceMode} />
      <div className="mt-2">
        <button
          type="button"
          disabled={actionsDisabled}
          onClick={onAdd}
          className="bg-ink-700 hover:bg-ink-600 rounded px-3 py-1.5 text-sm text-white disabled:opacity-40"
        >
          {t('connectionPanel.reticulumInterfaces.add')}
        </button>
      </div>
      {bleAvailable && ifaceType !== 'ble_peer' ? (
        <p className="text-muted mt-2 text-xs">
          {t('connectionPanel.reticulumInterfaces.bleAvailable')}
        </p>
      ) : null}
      {showPrimaryControls ? (
        <p className="text-muted mt-2 text-xs" role="status">
          {t('connectionPanel.reticulumInterfaces.primaryLocalSummary', {
            name: primaryInterfaceName,
          })}
        </p>
      ) : null}
      <div className="mt-3 space-y-4 text-sm">
        {interfaces.length === 0 ? (
          <p className="text-muted">{t('connectionPanel.reticulumNetworkEmpty')}</p>
        ) : (
          <>
            {deletableInterfaceIds.length > 0 ? (
              <div
                className="flex flex-wrap items-center gap-3"
                data-testid="reticulum-iface-selection-toolbar"
              >
                <button
                  type="button"
                  disabled={actionsDisabled}
                  onClick={() => {
                    if (allDeletableSelected) {
                      onClearInterfaceSelection();
                    } else {
                      onSelectAllDeletableInterfaces(deletableInterfaceIds);
                    }
                  }}
                  className="text-xs text-sky-400 hover:underline disabled:opacity-40"
                  aria-label={
                    allDeletableSelected
                      ? t('connectionPanel.reticulumInterfaces.clearSelectionAria')
                      : t('connectionPanel.reticulumInterfaces.selectAllAria')
                  }
                >
                  {allDeletableSelected
                    ? t('connectionPanel.reticulumInterfaces.clearSelection')
                    : t('connectionPanel.reticulumInterfaces.selectAll')}
                </button>
                <button
                  type="button"
                  disabled={actionsDisabled || selectedDeletableCount === 0}
                  onClick={() => {
                    const ids = deletableInterfaceIds.filter((id) => selectedInterfaceIds.has(id));
                    if (ids.length > 0) onDeleteSelected(ids);
                  }}
                  className="text-xs text-red-400 hover:underline disabled:opacity-40"
                  aria-label={t('connectionPanel.reticulumInterfaces.deleteSelectedAria', {
                    count: selectedDeletableCount,
                  })}
                >
                  {t('connectionPanel.reticulumInterfaces.deleteSelected', {
                    count: selectedDeletableCount,
                  })}
                </button>
              </div>
            ) : null}
            {interfaceGroups.map((group) => (
              <section
                key={group.id}
                aria-labelledby={`reticulum-iface-group-${group.id}`}
                data-testid={`reticulum-iface-group-${group.id}`}
              >
                <h4
                  id={`reticulum-iface-group-${group.id}`}
                  className="text-muted mb-2 text-xs font-semibold"
                >
                  {interfaceListGroupLabel(t, group.id)}
                </h4>
                <ul className="space-y-2">
                  {group.interfaces.map((iface) => {
                    const rowReason = localRowReason(iface);
                    const help = getReticulumInterfaceHelp(iface);
                    const auditIssues = auditByInterfaceId.get(iface.id) ?? [];
                    const primaryAudit =
                      auditIssues.find((issue) => issue.severity !== 'info') ?? auditIssues[0];
                    const rowBorder =
                      rowReason != null || primaryAudit?.severity === 'error'
                        ? 'border-red-800/60'
                        : primaryAudit?.severity === 'warning'
                          ? 'border-orange-700/50'
                          : 'border-ink-700/60';
                    const repairKind = primaryAudit?.repair_kind as
                      ReticulumConfigRepairKind | undefined;
                    const isLocalSerialRow =
                      iface.enabled && isReticulumLocallyConnectedSerialInterface(iface);
                    const isPrimaryRow =
                      showPrimaryControls &&
                      effectivePrimaryLocalSerialInterfaceId != null &&
                      iface.id === effectivePrimaryLocalSerialInterfaceId;
                    const showBleRnodeSignal =
                      iface.enabled && isReticulumBleRnodeInterfaceRow(iface);
                    const bleRnodeRssi = showBleRnodeSignal
                      ? rssiForReticulumBleRnodeRow(iface, bleRnodeRssiByAddress)
                      : null;
                    const showTcpLinkQuality = isReticulumTcpClientLinkQualityRow(iface);
                    const tcpRttMs = showTcpLinkQuality
                      ? rttForReticulumTcpRow(iface, tcpRttById)
                      : null;
                    const decommissioned = isDecommissionedReticulumTcpInterfaceRow(iface);
                    const canDelete = !help.isSystemManaged;
                    return (
                      <li
                        key={iface.id}
                        data-testid={`reticulum-iface-row-${iface.id}`}
                        data-enabled={iface.enabled ? 'true' : 'false'}
                        className={`flex flex-wrap items-center justify-between gap-2 rounded border px-2 py-1.5 ${rowBorder}`}
                      >
                        <span className="flex min-w-0 flex-1 items-start gap-2">
                          {canDelete ? (
                            <input
                              type="checkbox"
                              className="mt-1 shrink-0"
                              checked={selectedInterfaceIds.has(iface.id)}
                              disabled={actionsDisabled}
                              aria-label={t('connectionPanel.reticulumInterfaces.selectAria', {
                                name: iface.name,
                              })}
                              data-testid={`reticulum-iface-select-${iface.id}`}
                              onChange={(e) => {
                                onToggleInterfaceSelected(iface.id, e.target.checked);
                              }}
                            />
                          ) : null}
                          <span className="min-w-0 flex-1">
                            <span className="inline-flex flex-wrap items-center gap-1.5">
                              <span
                                data-interface-disabled={iface.enabled ? undefined : ''}
                                className={
                                  iface.enabled
                                    ? reticulumLocalInterfaceTextClass(iface, osSerialPortPaths)
                                    : 'text-muted'
                                }
                              >
                                {formatReticulumInterfaceRowSummary(t, iface)}
                              </span>
                              {decommissioned ? (
                                <span
                                  className="text-xs font-medium text-red-400"
                                  data-testid={`reticulum-decommissioned-${iface.id}`}
                                >
                                  {t('connectionPanel.reticulumInterfaces.decommissionedBadge')}
                                </span>
                              ) : null}
                              <ReticulumEffectiveModeBadge iface={iface} />
                              {showBleRnodeSignal ? (
                                <span
                                  className="text-muted flex shrink-0 items-center gap-1 text-xs"
                                  aria-label={t('connectionPanel.hostSignal')}
                                  data-testid={`reticulum-ble-signal-${iface.id}`}
                                >
                                  {bleRnodeRssi != null ? (
                                    <>
                                      <SignalBars rssi={bleRnodeRssi} className="h-3 w-4" />
                                      {t('connectionPanel.bleRssiDbm', {
                                        rssi: Math.round(bleRnodeRssi),
                                      })}
                                    </>
                                  ) : (
                                    <>
                                      <SignalBars noData className="h-3 w-4" />
                                      {t('connectionPanel.hostSignalUnavailable')}
                                    </>
                                  )}
                                </span>
                              ) : null}
                              {showTcpLinkQuality ? (
                                <span
                                  className="text-muted flex shrink-0 items-center gap-1 text-xs"
                                  aria-label={t('connectionPanel.linkQuality')}
                                  data-testid={`reticulum-tcp-link-${iface.id}`}
                                >
                                  {tcpRttMs != null ? (
                                    <>
                                      <SignalBars
                                        level={rttToSignalLevel(tcpRttMs)}
                                        className="h-3 w-4"
                                      />
                                      {t('connectionPanel.linkQualityMs', {
                                        ms: Math.round(tcpRttMs),
                                      })}
                                    </>
                                  ) : (
                                    <>
                                      <SignalBars noData className="h-3 w-4" />
                                      {t('connectionPanel.linkQualityUnavailable')}
                                    </>
                                  )}
                                </span>
                              ) : null}
                              <HelpTooltip
                                text={t(asAppTranslationKey(help.purposeKey))}
                                ariaLabel={t('connectionPanel.reticulumInterfaces.purposeAria', {
                                  name: iface.name,
                                })}
                                className="text-muted hover:text-ink-200"
                              >
                                <Info
                                  aria-hidden
                                  className="h-3.5 w-3.5"
                                  trigger={purposeIconTrigger}
                                  size={14}
                                />
                              </HelpTooltip>
                              {help.isRuntimeOnly ? (
                                <span className="text-muted text-2xs">
                                  {t('connectionPanel.reticulumInterfaces.runtimeBadge')}
                                </span>
                              ) : null}
                              {isPrimaryRow ? (
                                <span className="text-bright-green text-2xs">
                                  {t('connectionPanel.reticulumInterfaces.primaryLocalBadge')}
                                </span>
                              ) : null}
                            </span>
                            {iface.protocol_violations != null ||
                            iface.ifac_violations != null ||
                            iface.packet_filter_hits != null ||
                            iface.tx_dropped_bytes != null ? (
                              <span
                                className="text-muted text-2xs mt-0.5 block"
                                title={t('networkPanel.reticulumStackSettings.interfaceStatsTitle')}
                              >
                                {t('networkPanel.reticulumStackSettings.interfaceStatsLine', {
                                  txDropped: iface.tx_dropped_bytes ?? 0,
                                  protocol: iface.protocol_violations ?? 0,
                                  ifac: iface.ifac_violations ?? 0,
                                  filter: iface.packet_filter_hits ?? 0,
                                })}
                              </span>
                            ) : null}
                            {(() => {
                              const rfDetail = reticulumInterfaceRfDetail(iface);
                              if (!rfDetail) return null;
                              return (
                                <span
                                  className="text-muted text-2xs mt-0.5 flex flex-wrap gap-x-3"
                                  data-testid={`reticulum-rf-detail-${iface.id}`}
                                >
                                  {rfDetail.bitrateBps != null ? (
                                    <span>
                                      {t('connectionPanel.reticulumInterfaces.rfBitrate', {
                                        rate: formatBitrate(rfDetail.bitrateBps),
                                      })}
                                    </span>
                                  ) : null}
                                  {rfDetail.txQueue ? (
                                    <span
                                      className={
                                        rfDetail.txQueue.nearlyFull ? 'text-orange-300' : undefined
                                      }
                                    >
                                      {rfDetail.txQueue.nearlyFull
                                        ? t(
                                            'connectionPanel.reticulumInterfaces.rfTxQueueNearlyFull',
                                            {
                                              used: rfDetail.txQueue.used,
                                              max: rfDetail.txQueue.max,
                                            },
                                          )
                                        : t('connectionPanel.reticulumInterfaces.rfTxQueue', {
                                            used: rfDetail.txQueue.used,
                                            max: rfDetail.txQueue.max,
                                          })}
                                    </span>
                                  ) : null}
                                </span>
                              );
                            })()}
                            {rowReason ? (
                              <span className="mt-0.5 block text-xs text-red-300/90">
                                {rowReason}
                              </span>
                            ) : null}
                            {primaryAudit ? (
                              <span
                                className={`mt-0.5 block text-xs ${
                                  primaryAudit.severity === 'error'
                                    ? 'text-red-300/90'
                                    : primaryAudit.severity === 'warning'
                                      ? 'text-orange-300/90'
                                      : 'text-indigo-300/80'
                                }`}
                              >
                                {t(
                                  asAppTranslationKey(
                                    `diagnosticsPanel.reticulum.audit.${primaryAudit.kind}`,
                                  ),
                                  {
                                    name: primaryAudit.interface_name ?? iface.name,
                                    message: primaryAudit.message,
                                  },
                                )}
                              </span>
                            ) : null}
                          </span>
                        </span>
                        <span className="flex flex-wrap items-center gap-3">
                          {showPrimaryControls && isLocalSerialRow && !isPrimaryRow ? (
                            <button
                              type="button"
                              disabled={actionsDisabled}
                              onClick={() => {
                                onSetPrimaryLocalSerial(iface.id);
                              }}
                              className="text-xs text-emerald-400 hover:underline disabled:opacity-40"
                              aria-label={t(
                                'connectionPanel.reticulumInterfaces.setPrimaryLocalAria',
                                {
                                  name: iface.name,
                                },
                              )}
                            >
                              {t('connectionPanel.reticulumInterfaces.setPrimaryLocal')}
                            </button>
                          ) : null}
                          {repairKind === 'repair_config' ||
                          repairKind === 'apply_preset' ||
                          repairKind === 'add_auto' ||
                          repairKind === 'disable_share_instance' ? (
                            <button
                              type="button"
                              disabled={actionsDisabled}
                              onClick={() => {
                                onAuditRepair(repairKind);
                              }}
                              className="text-xs text-sky-400 hover:underline disabled:opacity-40"
                            >
                              {repairKind === 'disable_share_instance'
                                ? t('diagnosticsPanel.reticulum.action.disable_share_instance')
                                : t('connectionPanel.reticulumInterfaces.auditRepair')}
                            </button>
                          ) : null}
                          {repairKind === 'disable' && help.isSystemManaged ? (
                            <button
                              type="button"
                              disabled={actionsDisabled}
                              onClick={() => {
                                void onAuditDisable(iface.id);
                              }}
                              className="text-xs text-yellow-400 hover:underline disabled:opacity-40"
                            >
                              {t('connectionPanel.reticulumInterfaces.auditDisable')}
                            </button>
                          ) : null}
                          {isReticulumRmapDiscoveryCapable(iface) && !help.isSystemManaged ? (
                            <label
                              className="text-ink-300 flex cursor-pointer items-center gap-1 text-xs"
                              title={
                                reticulumInterfaceModesDiverge(iface.mode, iface.runtime_mode)
                                  ? t('connectionPanel.reticulumInterfaces.rmapFullModeHint')
                                  : undefined
                              }
                            >
                              <input
                                type="checkbox"
                                checked={iface.discoverable === true}
                                disabled={actionsDisabled || rmapToggleBusyId === iface.id}
                                aria-label={t(
                                  'connectionPanel.reticulumInterfaces.rmapDiscoverableAria',
                                  { name: iface.name },
                                )}
                                aria-describedby={
                                  reticulumInterfaceModesDiverge(iface.mode, iface.runtime_mode)
                                    ? `reticulum-runtime-mode-${iface.id}-rmap`
                                    : undefined
                                }
                                onChange={() => {
                                  onToggleRmapDiscoverable(iface);
                                }}
                              />
                              {t('connectionPanel.reticulumInterfaces.rmapDiscoverableShort')}
                              <ReticulumEffectiveModeBadge iface={iface} idSuffix="rmap" />
                            </label>
                          ) : null}
                          {!help.isSystemManaged ? (
                            <button
                              type="button"
                              disabled={actionsDisabled}
                              onClick={() => {
                                onStartEdit(iface);
                              }}
                              className="text-xs text-sky-400 hover:underline disabled:opacity-40"
                              aria-label={t('connectionPanel.reticulumInterfaces.edit', {
                                name: iface.name,
                              })}
                            >
                              {t('connectionPanel.reticulumInterfaces.edit')}
                            </button>
                          ) : null}
                          {!help.isSystemManaged ? (
                            <button
                              type="button"
                              disabled={actionsDisabled}
                              onClick={() => {
                                onToggle(iface.id, !iface.enabled, iface.type);
                              }}
                              className={`text-xs hover:underline disabled:opacity-40 ${
                                iface.enabled ? 'text-orange-400' : 'text-green-400'
                              }`}
                              aria-label={
                                iface.enabled
                                  ? t('connectionPanel.reticulumInterfaces.disableAria', {
                                      name: iface.name,
                                    })
                                  : t('connectionPanel.reticulumInterfaces.enableAria', {
                                      name: iface.name,
                                    })
                              }
                            >
                              {iface.enabled
                                ? t('connectionPanel.reticulumInterfaces.disable')
                                : t('connectionPanel.reticulumInterfaces.enable')}
                            </button>
                          ) : null}
                          {!help.isSystemManaged ? (
                            <button
                              type="button"
                              disabled={actionsDisabled}
                              onClick={() => {
                                onDelete(iface.id, iface.name);
                              }}
                              className="text-xs text-red-400 hover:underline disabled:opacity-40"
                              aria-label={t('connectionPanel.reticulumInterfaces.delete', {
                                name: iface.name,
                              })}
                            >
                              {t('connectionPanel.reticulumInterfaces.delete')}
                            </button>
                          ) : null}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </>
        )}
      </div>
      {editingInterface ? (
        <InterfaceEditPanel
          key={editingInterface.id}
          iface={editingInterface}
          presets={presets}
          serialPorts={serialPorts}
          onPickDevice={onPickDevice}
          onSave={(patch) => {
            onSaveEdit(editingInterface.id, patch);
          }}
          onCancel={onCancelEdit}
        />
      ) : null}
    </SettingsCollapsible>
  );
}
