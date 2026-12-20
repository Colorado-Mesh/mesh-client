/* eslint-disable react-hooks/set-state-in-effect */
import { Copy } from 'lucide-react-motion';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { handleReticulumQrIngest } from '@/renderer/lib/reticulum/handleReticulumQrIngest';
import { translateReticulumAuditIssue } from '@/renderer/lib/reticulum/reticulumConfigAudit';
import {
  fetchPathMediumPreference,
  type PathMediumPreference,
  setPathMediumPreference,
} from '@/renderer/lib/reticulum/reticulumPathMedium';
import { reticulumSidecarEventRefreshActions } from '@/renderer/lib/reticulum/reticulumSidecarPeerRefreshEvents';
import {
  createReticulumIdentitySlot,
  deleteReticulumIdentitySlot,
  invalidateReticulumInterfacesCache,
  listReticulumIdentities,
  type ReticulumSidecarIdentityRow,
  switchReticulumIdentity,
} from '@/renderer/lib/reticulum/reticulumSidecarReads';
import {
  clampAutoconnectDiscoveredInterfaces,
  clampRequiredDiscoveryValue,
  parseReticulumStackSettingsPayload,
  patchReticulumStackSettings,
  type ReticulumStackSettingsPatch,
  validateInterfaceDiscoverySources,
} from '@/renderer/lib/reticulum/reticulumStackSettings';
import { showReticulumQrIngestToast } from '@/renderer/lib/reticulum/showReticulumQrIngestToast';
import {
  type ReticulumIdentityStatus,
  useReticulumSidecarApi,
} from '@/renderer/lib/reticulum/useReticulumSidecarApi';
import type { Translate } from '@/renderer/lib/translateTypes';
import { writeClipboardText } from '@/renderer/lib/writeClipboardText';
import { RETICULUM_NETWORK_DOCS_URL } from '@/shared/docsSite';
import { buildLxmaContactUri, buildLxmIdentityUri } from '@/shared/meshClientDeepLink';
import type {
  ReticulumConfigValidateResult,
  ReticulumSidecarEvent,
} from '@/shared/reticulum-types';
import { formatReticulumIdentityFingerprint } from '@/shared/reticulumIdentityFingerprint';

import { useReticulumBlocklistIdentityId } from '../stores/blockStore';
import { refreshReticulumPeersFromSidecar } from '../stores/reticulumPeerStore';
import { useReticulumStampActivityStore } from '../stores/reticulumStampActivityStore';
import { ConfirmModal } from './ConfirmModal';
import { IdentityVaultPanel } from './IdentityVaultPanel';
import QrCodeImage from './QrCodeImage';
import QrIngestControl from './QrIngestControl';
import { ReticulumShareForOtherApps } from './reticulum/ReticulumShareForOtherApps';
import { ReticulumAnnounceControls } from './ReticulumAnnounceControls';
import { ReticulumBlockedContactsSection } from './ReticulumBlockedContactsSection';
import { ReticulumPathTableMaintenance } from './ReticulumPathTableMaintenance';
import ReticulumPnHostingDangerZone from './ReticulumPnHostingDangerZone';
import ReticulumPropagationSection from './ReticulumPropagationSection';
import { ReticulumRmapDiscoveryControls } from './ReticulumRmapDiscoveryControls';
import {
  ReticulumStampActivitySection,
  type ReticulumStampDiagnosticsSnapshot,
} from './ReticulumStampActivitySection';
import { useToast } from './Toast';
import { DocsSiteLink } from './ui/DocsSiteLink';
import {
  INPUT_BOX_CLASS,
  INPUT_BOX_SM_CLASS,
  SELECT_BOX_CLASS,
  TEXTAREA_BOX_CLASS,
  TEXTAREA_BOX_SM_CLASS,
} from './ui/formClasses';
import { SettingsCollapsible } from './ui/SettingsSection';

type IdentityReplaceAction = 'generate' | 'importPhrase' | 'importBackup' | 'importPrivate';

function formatIdentityApiError(t: Translate, error: string | undefined): string {
  switch (error) {
    case 'identity_already_configured':
      return t('connectionPanel.reticulumIdentity.identityAlreadyConfigured');
    case 'invalid seed phrase: expected 12 valid BIP-39 English words':
      return t('connectionPanel.reticulumIdentity.invalidMnemonic');
    case 'identity file missing; re-import or generate identity':
      return t('connectionPanel.reticulumIdentity.identityFileMissing');
    case 'identity operations require an rns-stack sidecar build':
      return t('connectionPanel.reticulumIdentity.importPrivateKeyRequiresStack');
    case 'invalid private key length: expected 64, got 0':
    default:
      if (error?.startsWith('invalid private key length')) {
        return t('connectionPanel.reticulumIdentity.invalidPrivateKeyLength');
      }
      if (error?.includes('does not match private key') || error?.includes('backup hash')) {
        return t('connectionPanel.reticulumIdentity.backupHashMismatch');
      }
      if (error?.includes('BIP-39')) {
        return t('connectionPanel.reticulumIdentity.invalidMnemonic');
      }
      return error ?? t('connectionPanel.reticulumIdentity.failed');
  }
}

function ReticulumCollapsibleSection({
  title,
  children,
  defaultOpen = false,
  danger = false,
  anchorId,
}: {
  title: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
  danger?: boolean;
  anchorId?: string;
}) {
  return (
    <SettingsCollapsible
      title={title}
      anchorId={anchorId}
      defaultOpen={defaultOpen}
      variant={danger ? 'danger' : 'default'}
      titleAs="span"
    >
      {children}
    </SettingsCollapsible>
  );
}

export interface ReticulumNetworkPanelProps {
  connecting: boolean;
  onStartStack: () => Promise<void>;
  onOpenAppGpsSettings?: () => void;
  /** When incremented, opens the propagation collapsible section. */
  propagationSectionOpenKey?: number;
  /** Open Connection → Interfaces (PN establish dual-TCP recovery). */
  onOpenInterfaces?: () => void;
  onOpenSetupGuide?: () => boolean;
}

function reticulumExportPinError(passphrase: string, confirm: string, t: Translate): string | null {
  const pin = passphrase.trim();
  const pinConfirm = confirm.trim();
  if (pin.length < 6) {
    return t('connectionPanel.reticulumIdentity.exportPassphraseRequired');
  }
  if (pin !== pinConfirm) {
    return t('connectionPanel.reticulumIdentity.exportPassphraseMismatch');
  }
  return null;
}

/** Network tab: identity, stack settings, propagation, config import. */
export function ReticulumNetworkPanel({
  connecting,
  onStartStack,
  onOpenAppGpsSettings,
  propagationSectionOpenKey = 0,
  onOpenInterfaces,
  onOpenSetupGuide,
}: ReticulumNetworkPanelProps) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const sidecarEventRef = useRef<(evt: ReticulumSidecarEvent) => void>(() => {});

  const { sidecarApiReady, sidecarUiRunning, identity, statsSummary, appInfo, refreshIdentity } =
    useReticulumSidecarApi({
      connecting,
      onStartStack,
      onEvent: (evt) => {
        sidecarEventRef.current(evt);
      },
    });

  const [mnemonic, setMnemonic] = useState<string | null>(null);
  const propagationSectionRef = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    if (propagationSectionOpenKey <= 0 || !sidecarApiReady) return;
    const el = propagationSectionRef.current;
    if (!el) return;
    el.open = true;
    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [propagationSectionOpenKey, sidecarApiReady]);
  const [importPhrase, setImportPhrase] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [identityError, setIdentityError] = useState<string | null>(null);
  const [identityNotice, setIdentityNotice] = useState<string | null>(null);
  const [confirmSaved, setConfirmSaved] = useState(false);
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [exportPassphraseConfirm, setExportPassphraseConfirm] = useState('');
  const [exportPinError, setExportPinError] = useState<string | null>(null);
  const [importBackupJson, setImportBackupJson] = useState('');
  const [importBackupPin, setImportBackupPin] = useState('');
  const [identityActionBusy, setIdentityActionBusy] = useState(false);
  const [importPrivateKey, setImportPrivateKey] = useState('');
  const [showReplaceIdentityConfirm, setShowReplaceIdentityConfirm] = useState(false);
  const [pendingReplaceAction, setPendingReplaceAction] = useState<IdentityReplaceAction | null>(
    null,
  );
  const [pendingReplacePrivateKey, setPendingReplacePrivateKey] = useState<string | null>(null);
  const reticulumBlocklistIdentityId = useReticulumBlocklistIdentityId();
  const [configPaste, setConfigPaste] = useState('');
  const [importWarnings, setImportWarnings] = useState<string[]>([]);
  const [showImportConfirm, setShowImportConfirm] = useState(false);
  const [pendingImportMode, setPendingImportMode] = useState<'merge' | 'replace'>('merge');
  const [stackSettings, setStackSettings] = useState({
    enable_transport: false,
    share_instance: false,
    loglevel: 4,
    autoconnect_discovered_interfaces: 0,
    required_discovery_value: 16,
    interface_discovery_sources: '',
    network_identity: '',
    slow_rf_announce_filter: true,
    autoconnect_unverified_implementations: false,
    enable_stamping: true,
    enforce_stamps: false,
    link_mtu_discovery: true,
    hashlist_maxsize: 0,
  });
  /** Live transport table sizes from `/api/v1/diagnostics` (read-only). */
  const [transportTables, setTransportTables] = useState<{
    path_table: number;
    announce_table: number;
    held_announces: number;
    link_table: number;
    reverse_table: number;
    packet_hashlist: number;
    packet_hashlist_max: number;
  } | null>(null);
  const [stampDiagnostics, setStampDiagnostics] =
    useState<ReticulumStampDiagnosticsSnapshot | null>(null);
  const transportTablesInFlightRef = useRef(false);
  const transportTablesGenerationRef = useRef(0);
  /** Last GET snapshot — save only sends keys that differ so concurrent patches are preserved. */
  const stackSettingsBaselineRef = useRef<typeof stackSettings | null>(null);
  const stackSettingsRequestSeqRef = useRef(0);
  const [stackSettingsBaselineReady, setStackSettingsBaselineReady] = useState(false);
  const [stackSettingsLoading, setStackSettingsLoading] = useState(false);
  const [discoverySourcesError, setDiscoverySourcesError] = useState<string | null>(null);
  const [pathMediumPreference, setPathMediumPreferenceState] =
    useState<PathMediumPreference>('lowest');
  const [pathMediumBusy, setPathMediumBusy] = useState(false);
  const [configValidateBusy, setConfigValidateBusy] = useState(false);
  const [configValidateResult, setConfigValidateResult] =
    useState<ReticulumConfigValidateResult | null>(null);

  const refreshStackSettings = useCallback(async () => {
    if (!sidecarApiReady) return;
    const requestSeq = ++stackSettingsRequestSeqRef.current;
    setStackSettingsLoading(true);
    try {
      const body = parseReticulumStackSettingsPayload(
        await window.electronAPI.reticulum.proxyGet('/api/v1/stack/settings'),
      );
      if (requestSeq !== stackSettingsRequestSeqRef.current) return;
      const next = {
        enable_transport: body.enable_transport,
        share_instance: body.share_instance,
        loglevel: body.loglevel,
        autoconnect_discovered_interfaces: body.autoconnect_discovered_interfaces,
        required_discovery_value: body.required_discovery_value,
        interface_discovery_sources: body.interface_discovery_sources,
        network_identity: body.network_identity,
        slow_rf_announce_filter: body.slow_rf_announce_filter,
        autoconnect_unverified_implementations: body.autoconnect_unverified_implementations,
        enable_stamping: body.enable_stamping,
        enforce_stamps: body.enforce_stamps,
        link_mtu_discovery: body.link_mtu_discovery,
        hashlist_maxsize: body.hashlist_maxsize,
      };
      setStackSettings(next);
      stackSettingsBaselineRef.current = next;
      setStackSettingsBaselineReady(true);
      setDiscoverySourcesError(null);
      const pref = await fetchPathMediumPreference();
      if (requestSeq !== stackSettingsRequestSeqRef.current) return;
      if (pref.ok) setPathMediumPreferenceState(pref.preference);
    } catch (e) {
      if (requestSeq === stackSettingsRequestSeqRef.current) {
        console.debug('[ReticulumNetworkPanel] stack settings ' + errLikeToLogString(e));
      }
    } finally {
      if (requestSeq === stackSettingsRequestSeqRef.current) setStackSettingsLoading(false);
    }
  }, [sidecarApiReady]);

  /**
   * Diagnostics-only refresh for the transport table counters. Never touches
   * `stackSettings`, so a stats_update cannot overwrite unsaved edits.
   */
  const refreshTransportTables = useCallback(async () => {
    if (!sidecarApiReady) {
      setTransportTables(null);
      return;
    }
    if (transportTablesInFlightRef.current) return;
    const generation = transportTablesGenerationRef.current;
    transportTablesInFlightRef.current = true;
    try {
      const diagnostics = (await window.electronAPI.reticulum.proxyGet(
        '/api/v1/diagnostics',
      )) as Record<string, unknown>;
      if (generation !== transportTablesGenerationRef.current) return;
      const tables = diagnostics?.tables;
      setTransportTables(
        tables && typeof tables === 'object'
          ? (tables as NonNullable<typeof transportTables>)
          : null,
      );
      const stamps = diagnostics?.stamps;
      const stampSnapshot =
        stamps && typeof stamps === 'object' ? (stamps as ReticulumStampDiagnosticsSnapshot) : null;
      setStampDiagnostics(stampSnapshot);
      if (Array.isArray(stampSnapshot?.recent)) {
        useReticulumStampActivityStore.getState().applySnapshot(stampSnapshot.recent);
      }
    } catch (e) {
      if (generation === transportTablesGenerationRef.current) {
        console.debug('[ReticulumNetworkPanel] transport tables ' + errLikeToLogString(e));
        setTransportTables(null);
      }
    } finally {
      transportTablesInFlightRef.current = false;
    }
  }, [sidecarApiReady]);

  useEffect(() => {
    transportTablesGenerationRef.current += 1;
    if (sidecarApiReady) return;
    stackSettingsRequestSeqRef.current += 1;
    stackSettingsBaselineRef.current = null;
    setStackSettingsBaselineReady(false);
    setStackSettingsLoading(false);
    setTransportTables(null);
    setStampDiagnostics(null);
  }, [sidecarApiReady]);

  useEffect(() => {
    if (!sidecarUiRunning) {
      transportTablesGenerationRef.current += 1;
      setTransportTables(null);
    }
  }, [sidecarUiRunning]);

  const savePathMediumPreference = async (preference: PathMediumPreference) => {
    setPathMediumBusy(true);
    try {
      const res = await setPathMediumPreference(preference);
      if (!res.ok) {
        addToast(t('networkPanel.reticulumStackSettings.pathMediumPreferenceSaveFailed'), 'error');
        return;
      }
      setPathMediumPreferenceState(preference);
      addToast(t('networkPanel.reticulumStackSettings.pathMediumPreferenceSaved'), 'success');
    } catch (e) {
      console.warn('mcL0552 [ReticulumNetworkPanel] path medium ' + errLikeToLogString(e));
      addToast(t('networkPanel.reticulumStackSettings.pathMediumPreferenceSaveFailed'), 'error');
    } finally {
      setPathMediumBusy(false);
    }
  };

  const refreshPeers = useCallback(async () => {
    if (!sidecarApiReady) return;
    try {
      await refreshReticulumPeersFromSidecar();
    } catch (e) {
      console.debug('[ReticulumNetworkPanel] peers ' + errLikeToLogString(e));
    }
  }, [sidecarApiReady]);

  useEffect(() => {
    sidecarEventRef.current = (evt: ReticulumSidecarEvent) => {
      if (evt.type === 'interface.state' || evt.type === 'stats_update') {
        invalidateReticulumInterfacesCache();
      }
      // Diagnostics counters are read-only; refresh them without touching edits.
      if (evt.type === 'stats_update') {
        void refreshTransportTables();
      }
      // Match runtime policy: do not path-table reload peers on stats_update.
      if (reticulumSidecarEventRefreshActions(evt.type).peers) {
        void refreshPeers();
      }
    };
  }, [refreshPeers, refreshTransportTables]);

  useEffect(() => {
    if (!sidecarApiReady) return;
    void refreshStackSettings();
    void refreshPeers();
    void refreshTransportTables();
  }, [sidecarApiReady, refreshStackSettings, refreshPeers, refreshTransportTables]);

  const clearExportPins = () => {
    setExportPassphrase('');
    setExportPassphraseConfirm('');
    setExportPinError(null);
  };

  const handleExportIdentity = async () => {
    if (identityActionBusy) return;
    const pinError = reticulumExportPinError(exportPassphrase, exportPassphraseConfirm, t);
    if (pinError) {
      setExportPinError(pinError);
      return;
    }
    setExportPinError(null);
    const passphrase = exportPassphrase.trim();
    setIdentityError(null);
    setIdentityNotice(null);
    setIdentityActionBusy(true);
    try {
      const res = (await window.electronAPI.reticulum.proxyPost('/api/v1/identity/export', {
        passphrase,
      })) as { ok?: boolean; backup?: unknown; file_name?: string; error?: string };
      if (!res.ok || res.backup == null) {
        setIdentityError(res.error ?? t('connectionPanel.reticulumIdentity.failed'));
        return;
      }
      const json =
        typeof res.backup === 'string' ? res.backup : JSON.stringify(res.backup, null, 2);
      const fileName =
        res.file_name ||
        (typeof res.backup === 'object' &&
        res.backup &&
        'file_name' in res.backup &&
        typeof (res.backup as { file_name?: unknown }).file_name === 'string'
          ? (res.backup as { file_name: string }).file_name
          : 'ratspeak-identity.rsi');
      const utf8Bytes = new TextEncoder().encode(json);
      let binary = '';
      for (const byte of utf8Bytes) {
        binary += String.fromCharCode(byte);
      }
      const saved = await window.electronAPI.reticulum.saveIdentityExportDialog({
        defaultPath: fileName,
        contentBase64: btoa(binary),
      });
      clearExportPins();
      if (saved.error) {
        setIdentityError(t('connectionPanel.reticulumIdentity.exportSaveFailed'));
        return;
      }
      if (saved.path) {
        setIdentityNotice(t('connectionPanel.reticulumIdentity.exportSaved'));
      }
    } catch (e) {
      console.debug('[renderer/components/ReticulumNetworkPanel] catch:', e);

      setIdentityError(errLikeToLogString(e));
    } finally {
      setIdentityActionBusy(false);
    }
  };

  const handleExportRawIdentity = async () => {
    if (identityActionBusy) return;
    const pinError = reticulumExportPinError(exportPassphrase, exportPassphraseConfirm, t);
    if (pinError) {
      setExportPinError(pinError);
      return;
    }
    setExportPinError(null);
    const passphrase = exportPassphrase.trim();
    setIdentityError(null);
    setIdentityNotice(null);
    setIdentityActionBusy(true);
    try {
      const res = (await window.electronAPI.reticulum.proxyPost('/api/v1/identity/export-raw', {
        passphrase,
      })) as {
        ok?: boolean;
        raw?: { data_base64?: string; file_name?: string };
        error?: string;
      };
      if (!res.ok || !res.raw?.data_base64) {
        setIdentityError(res.error ?? t('connectionPanel.reticulumIdentity.failed'));
        return;
      }
      const saved = await window.electronAPI.reticulum.saveIdentityExportDialog({
        defaultPath: res.raw.file_name ?? 'reticulum-identity.identity',
        contentBase64: res.raw.data_base64,
      });
      clearExportPins();
      if (saved.error) {
        setIdentityError(t('connectionPanel.reticulumIdentity.exportSaveFailed'));
        return;
      }
      if (saved.path) {
        setIdentityNotice(t('connectionPanel.reticulumIdentity.exportSaved'));
      }
    } catch (e) {
      console.debug('[renderer/components/ReticulumNetworkPanel] catch:', e);

      setIdentityError(errLikeToLogString(e));
    } finally {
      setIdentityActionBusy(false);
    }
  };

  const handleSaveDisplayName = async (name: string): Promise<boolean> => {
    if (!sidecarApiReady) return false;
    setIdentityError(null);
    try {
      const res = (await window.electronAPI.reticulum.proxyPost('/api/v1/identity/display-name', {
        display_name: name.trim(),
      })) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setIdentityError(res.error ?? t('connectionPanel.reticulumIdentity.saveDisplayNameFailed'));
        return false;
      }
      await refreshIdentity();
      return true;
    } catch (e) {
      console.debug('[renderer/components/ReticulumNetworkPanel] catch:', e);

      setIdentityError(errLikeToLogString(e));
      return false;
    }
  };

  const handleGenerate = async (replace = false) => {
    if (!sidecarApiReady || identityActionBusy) return;
    setIdentityError(null);
    setIdentityActionBusy(true);
    try {
      const res = (await window.electronAPI.reticulum.proxyPost('/api/v1/identity/generate', {
        display_name: displayName.trim() || null,
        replace,
      })) as {
        ok?: boolean;
        mnemonic?: string;
        error?: string;
      };
      if (!res.ok) {
        if (res.error === 'identity_already_configured' && !replace) {
          setPendingReplaceAction('generate');
          setShowReplaceIdentityConfirm(true);
          return;
        }
        setIdentityError(formatIdentityApiError(t, res.error));
        return;
      }
      setMnemonic(res.mnemonic ?? null);
      setConfirmSaved(false);
      setImportPrivateKey('');
      setImportBackupJson('');
      await refreshIdentity();
    } catch (e) {
      console.debug('[renderer/components/ReticulumNetworkPanel] catch:', e);

      setIdentityError(errLikeToLogString(e));
    } finally {
      setIdentityActionBusy(false);
    }
  };

  const handleImportIdentity = async (replace = false) => {
    if (!sidecarApiReady || identityActionBusy) return;
    setIdentityError(null);
    setIdentityActionBusy(true);
    try {
      const res = (await window.electronAPI.reticulum.proxyPost('/api/v1/identity/import', {
        mnemonic: importPhrase.trim(),
        display_name: displayName.trim() || null,
        replace,
      })) as { ok?: boolean; error?: string };
      if (!res.ok) {
        if (res.error === 'identity_already_configured' && !replace) {
          setPendingReplaceAction('importPhrase');
          setShowReplaceIdentityConfirm(true);
          return;
        }
        setIdentityError(formatIdentityApiError(t, res.error));
        return;
      }
      setImportPhrase('');
      setImportPrivateKey('');
      setImportBackupJson('');
      setMnemonic(null);
      await refreshIdentity();
    } catch (e) {
      console.debug('[renderer/components/ReticulumNetworkPanel] catch:', e);

      setIdentityError(errLikeToLogString(e));
    } finally {
      setIdentityActionBusy(false);
    }
  };

  const handleImportBackup = async (replace = false) => {
    if (!sidecarApiReady || identityActionBusy) return;
    const raw = importBackupJson.trim();
    if (!raw) return;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw) as unknown;
    } catch (e: unknown) {
      console.debug('[renderer/components/ReticulumNetworkPanel] catch:', e);

      setIdentityError(t('connectionPanel.reticulumIdentity.failed'));
      return;
    }
    if (parsedJson == null || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
      setIdentityError(t('connectionPanel.reticulumIdentity.failed'));
      return;
    }
    const backup = parsedJson as { format?: unknown } & Record<string, unknown>;
    const pin = importBackupPin.trim();
    const format = typeof backup.format === 'string' ? backup.format : '';
    if (format === 'ratspeak.identity.v2' && pin.length < 6) {
      setIdentityError(t('connectionPanel.reticulumIdentity.importBackupPinRequired'));
      return;
    }
    setIdentityError(null);
    setIdentityActionBusy(true);
    try {
      const res = (await window.electronAPI.reticulum.proxyPost('/api/v1/identity/import-backup', {
        backup,
        passphrase: pin,
        display_name: displayName.trim() || null,
        replace,
      })) as { ok?: boolean; error?: string };
      if (!res.ok) {
        if (res.error === 'identity_already_configured' && !replace) {
          setPendingReplaceAction('importBackup');
          setShowReplaceIdentityConfirm(true);
          return;
        }
        setIdentityError(formatIdentityApiError(t, res.error));
        return;
      }
      setImportBackupJson('');
      setImportBackupPin('');
      await refreshIdentity();
    } catch (e) {
      console.debug('[renderer/components/ReticulumNetworkPanel] catch:', e);

      setIdentityError(errLikeToLogString(e));
    } finally {
      setIdentityActionBusy(false);
    }
  };

  const handleImportBackupFromFile = async () => {
    if (identityActionBusy) return;
    try {
      const result = await window.electronAPI.reticulum.showIdentityBackupImportDialog();
      if (!result.contentText) {
        if (result.error === 'too_large') {
          setIdentityError(t('connectionPanel.reticulumIdentity.importBackupTooLarge'));
        } else if (result.error === 'read_failed') {
          setIdentityError(t('connectionPanel.reticulumIdentity.failed'));
        }
        return;
      }
      setImportBackupJson(result.contentText);
    } catch (e) {
      console.debug('[renderer/components/ReticulumNetworkPanel] catch:', e);

      setIdentityError(errLikeToLogString(e));
    }
  };

  const handleImportPrivateKey = async (replace = false, privateKeyValue?: string) => {
    if (!sidecarApiReady || identityActionBusy) return;
    const privateKey = (privateKeyValue ?? importPrivateKey).trim();
    if (!privateKey) return;
    setIdentityError(null);
    setIdentityActionBusy(true);
    try {
      const res = (await window.electronAPI.reticulum.proxyPost('/api/v1/identity/import-private', {
        private_key: privateKey,
        display_name: displayName.trim() || null,
        replace,
      })) as { ok?: boolean; error?: string };
      if (!res.ok) {
        if (res.error === 'identity_already_configured' && !replace) {
          setPendingReplacePrivateKey(privateKey);
          setPendingReplaceAction('importPrivate');
          setShowReplaceIdentityConfirm(true);
          return;
        }
        setIdentityError(formatIdentityApiError(t, res.error));
        return;
      }
      setPendingReplacePrivateKey(null);
      setImportPrivateKey('');
      setImportPhrase('');
      setImportBackupJson('');
      setMnemonic(null);
      await refreshIdentity();
    } catch (e) {
      console.debug('[renderer/components/ReticulumNetworkPanel] catch:', e);

      setIdentityError(errLikeToLogString(e));
    } finally {
      setIdentityActionBusy(false);
    }
  };

  const handleImportPrivateKeyFromFile = async () => {
    try {
      const result = await window.electronAPI.reticulum.showIdentityImportDialog();
      if (!result.contentBase64) {
        if (result.error === 'invalid_private_key_length') {
          setIdentityError(t('connectionPanel.reticulumIdentity.invalidPrivateKeyLength'));
        }
        return;
      }
      await handleImportPrivateKey(false, result.contentBase64);
    } catch (e) {
      console.debug('[renderer/components/ReticulumNetworkPanel] catch:', e);

      setIdentityError(errLikeToLogString(e));
    }
  };

  const runPendingReplaceAction = () => {
    setShowReplaceIdentityConfirm(false);
    const action = pendingReplaceAction;
    const pendingKey = pendingReplacePrivateKey;
    setPendingReplaceAction(null);
    setPendingReplacePrivateKey(null);
    if (action === 'generate') void handleGenerate(true);
    else if (action === 'importPhrase') void handleImportIdentity(true);
    else if (action === 'importBackup') void handleImportBackup(true);
    else if (action === 'importPrivate') void handleImportPrivateKey(true, pendingKey ?? undefined);
  };

  const runConfigImport = async (mode: 'merge' | 'replace', content: string) => {
    const res = (await window.electronAPI.reticulum.proxyPost('/api/v1/config/import', {
      content,
      mode,
    })) as { ok?: boolean; warnings?: string[]; error?: string };
    if (!res.ok) {
      setIdentityError(res.error ?? t('networkPanel.reticulumConfigImportFailed'));
      return;
    }
    setImportWarnings(res.warnings ?? []);
    setConfigPaste('');
    invalidateReticulumInterfacesCache();
    await refreshStackSettings();
  };

  const handleImportConfig = (mode: 'merge' | 'replace') => {
    const content = configPaste.trim();
    if (!content) return;
    setPendingImportMode(mode);
    setShowImportConfirm(true);
  };

  const handleImportFromSystem = async () => {
    try {
      const result = await window.electronAPI.reticulum.readDefaultConfigFile();
      if (!result.content) {
        setIdentityError(t('networkPanel.reticulumConfigNotFound'));
        return;
      }
      setConfigPaste(result.content);
      setPendingImportMode('merge');
      setShowImportConfirm(true);
    } catch (e) {
      console.debug('[renderer/components/ReticulumNetworkPanel] catch:', e);

      setIdentityError(errLikeToLogString(e));
    }
  };

  const handleImportFromFile = async () => {
    try {
      const result = await window.electronAPI.reticulum.showConfigImportDialog();
      if (!result.content) return;
      setConfigPaste(result.content);
      setPendingImportMode('merge');
      setShowImportConfirm(true);
    } catch (e) {
      console.debug('[renderer/components/ReticulumNetworkPanel] catch:', e);

      setIdentityError(errLikeToLogString(e));
    }
  };

  const handleValidateConfig = async () => {
    setConfigValidateBusy(true);
    setConfigValidateResult(null);
    try {
      const result = await window.electronAPI.reticulum.validateConfig();
      setConfigValidateResult(result);
    } catch (e) {
      console.debug('[renderer/components/ReticulumNetworkPanel] catch:', e);

      setConfigValidateResult({
        ok: false,
        issues: [],
        error: errLikeToLogString(e),
      });
    } finally {
      setConfigValidateBusy(false);
    }
  };

  const saveStackSettings = async () => {
    const baseline = stackSettingsBaselineRef.current;
    if (!baseline) return;
    const sourcesErr = validateInterfaceDiscoverySources(stackSettings.interface_discovery_sources);
    if (sourcesErr) {
      setDiscoverySourcesError(sourcesErr);
      setIdentityError(t('networkPanel.reticulumStackSettings.discoverySourcesInvalid'));
      return;
    }
    setDiscoverySourcesError(null);
    try {
      const autoconnect = clampAutoconnectDiscoveredInterfaces(
        stackSettings.autoconnect_discovered_interfaces,
      );
      const required = clampRequiredDiscoveryValue(stackSettings.required_discovery_value);
      const patch: ReticulumStackSettingsPatch = {};
      if (baseline.enable_transport !== stackSettings.enable_transport) {
        patch.enable_transport = stackSettings.enable_transport;
      }
      if (baseline.share_instance !== stackSettings.share_instance) {
        patch.share_instance = stackSettings.share_instance;
      }
      if (baseline.loglevel !== stackSettings.loglevel) {
        patch.loglevel = stackSettings.loglevel;
      }
      if (baseline.autoconnect_discovered_interfaces !== autoconnect) {
        patch.autoconnect_discovered_interfaces = autoconnect;
      }
      if (baseline.required_discovery_value !== required) {
        patch.required_discovery_value = required;
      }
      if (baseline.interface_discovery_sources !== stackSettings.interface_discovery_sources) {
        patch.interface_discovery_sources = stackSettings.interface_discovery_sources;
      }
      if (baseline.network_identity !== stackSettings.network_identity) {
        patch.network_identity = stackSettings.network_identity;
      }
      if (baseline.slow_rf_announce_filter !== stackSettings.slow_rf_announce_filter) {
        patch.slow_rf_announce_filter = stackSettings.slow_rf_announce_filter;
      }
      const unverifiedChanged =
        baseline.autoconnect_unverified_implementations !==
        stackSettings.autoconnect_unverified_implementations;
      if (unverifiedChanged) {
        patch.autoconnect_unverified_implementations =
          stackSettings.autoconnect_unverified_implementations;
      }
      let stampMtuChanged = false;
      if (baseline.enable_stamping !== stackSettings.enable_stamping) {
        patch.enable_stamping = stackSettings.enable_stamping;
        stampMtuChanged = true;
      }
      if (baseline.enforce_stamps !== stackSettings.enforce_stamps) {
        patch.enforce_stamps = stackSettings.enforce_stamps;
        stampMtuChanged = true;
      }
      if (baseline.link_mtu_discovery !== stackSettings.link_mtu_discovery) {
        patch.link_mtu_discovery = stackSettings.link_mtu_discovery;
        stampMtuChanged = true;
      }
      if (baseline.hashlist_maxsize !== stackSettings.hashlist_maxsize) {
        patch.hashlist_maxsize = stackSettings.hashlist_maxsize;
        stampMtuChanged = true;
      }
      if (Object.keys(patch).length === 0) {
        return;
      }
      const res = await patchReticulumStackSettings(patch);
      if (res?.ok === false) {
        setIdentityError(res.error ?? t('networkPanel.reticulumStackSettings.saveFailed'));
        return;
      }
      await refreshStackSettings();
      // INI-only today — no live TransportQuery — so call out a restart when this toggles.
      if (unverifiedChanged) {
        addToast(
          t('networkPanel.reticulumStackSettings.autoconnectUnverifiedRestartRequired'),
          'info',
        );
      }
      if (stampMtuChanged) {
        addToast(t('networkPanel.reticulumStackSettings.stampMtuRestartRequired'), 'info');
      }
    } catch (e) {
      console.debug('[renderer/components/ReticulumNetworkPanel] catch:', e);

      setIdentityError(errLikeToLogString(e));
    }
  };

  const identityReady = Boolean(identity?.lxmf_hash?.trim());
  const identityActionsDisabled = !sidecarApiReady || connecting || identityActionBusy;

  return (
    <div data-panel-anchor="Radio" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {onOpenSetupGuide ? (
          <button
            type="button"
            className="text-sm text-yellow-300 underline underline-offset-4 hover:text-yellow-200"
            aria-label={t('reticulumSetup.open')}
            onClick={() => {
              if (!onOpenSetupGuide()) addToast(t('reticulumSetup.tabUnavailable'), 'error');
            }}
          >
            {t('reticulumSetup.open')}
          </button>
        ) : (
          <span />
        )}
        <DocsSiteLink href={RETICULUM_NETWORK_DOCS_URL} />
      </div>
      {!sidecarUiRunning && !connecting ? (
        <p className="rounded-lg border border-orange-600/40 bg-orange-950/20 p-3 text-sm text-orange-200">
          {t('connectionPanel.reticulumIdentity.startStackFirst')}
        </p>
      ) : null}

      <ReticulumStampActivitySection diagnostics={stampDiagnostics} />

      <ReticulumCollapsibleSection title={t('networkPanel.reticulumStackSettings.title')}>
        <div className="space-y-2 text-sm">
          <label
            data-setting-anchor="radio.reticulumStack.enableTransport"
            className="text-ink-300 flex items-center gap-2"
          >
            <input
              type="checkbox"
              checked={stackSettings.enable_transport}
              disabled={!sidecarApiReady || !stackSettingsBaselineReady}
              onChange={(e) => {
                setStackSettings((s) => ({ ...s, enable_transport: e.target.checked }));
              }}
            />
            {t('networkPanel.reticulumStackSettings.enableTransport')}
          </label>
          <label
            data-setting-anchor="radio.reticulumStack.shareInstance"
            className="text-ink-300 flex items-center gap-2"
          >
            <input
              type="checkbox"
              checked={stackSettings.share_instance}
              disabled={!sidecarApiReady || !stackSettingsBaselineReady}
              onChange={(e) => {
                setStackSettings((s) => ({ ...s, share_instance: e.target.checked }));
              }}
            />
            {t('networkPanel.reticulumStackSettings.shareInstance')}
          </label>
          <label
            data-setting-anchor="radio.reticulumStack.slowRfAnnounceFilter"
            className="text-ink-300 flex items-center gap-2"
          >
            <input
              type="checkbox"
              checked={stackSettings.slow_rf_announce_filter}
              disabled={!sidecarApiReady || !stackSettingsBaselineReady}
              onChange={(e) => {
                setStackSettings((s) => ({ ...s, slow_rf_announce_filter: e.target.checked }));
              }}
            />
            {t('networkPanel.reticulumStackSettings.slowRfAnnounceFilter')}
          </label>
          <p className="text-label text-muted pl-6">
            {t('networkPanel.reticulumStackSettings.slowRfAnnounceFilterHint')}
          </p>
          <label
            data-setting-anchor="radio.reticulumStack.enableStamping"
            className="text-ink-300 flex items-start gap-2"
          >
            <input
              type="checkbox"
              className="mt-0.5"
              checked={stackSettings.enable_stamping}
              disabled={!sidecarApiReady || !stackSettingsBaselineReady}
              onChange={(e) => {
                setStackSettings((s) => ({ ...s, enable_stamping: e.target.checked }));
              }}
              aria-label={t('networkPanel.reticulumStackSettings.enableStampingAria')}
            />
            <span>
              <span className="block">
                {t('networkPanel.reticulumStackSettings.enableStamping')}
              </span>
              <span className="text-label text-muted mt-1 block">
                {t('networkPanel.reticulumStackSettings.enableStampingHint')}
              </span>
            </span>
          </label>
          <label
            data-setting-anchor="radio.reticulumStack.enforceStamps"
            className="text-ink-300 flex items-start gap-2"
          >
            <input
              type="checkbox"
              className="mt-0.5"
              checked={stackSettings.enforce_stamps}
              disabled={!sidecarApiReady || !stackSettingsBaselineReady}
              onChange={(e) => {
                setStackSettings((s) => ({ ...s, enforce_stamps: e.target.checked }));
              }}
              aria-label={t('networkPanel.reticulumStackSettings.enforceStampsAria')}
            />
            <span>
              <span className="block">
                {t('networkPanel.reticulumStackSettings.enforceStamps')}
              </span>
              <span className="text-label text-muted mt-1 block">
                {t('networkPanel.reticulumStackSettings.enforceStampsHint')}
              </span>
            </span>
          </label>
          <label
            data-setting-anchor="radio.reticulumStack.linkMtuDiscovery"
            className="text-ink-300 flex items-start gap-2"
          >
            <input
              type="checkbox"
              className="mt-0.5"
              checked={stackSettings.link_mtu_discovery}
              disabled={!sidecarApiReady || !stackSettingsBaselineReady}
              onChange={(e) => {
                setStackSettings((s) => ({ ...s, link_mtu_discovery: e.target.checked }));
              }}
              aria-label={t('networkPanel.reticulumStackSettings.linkMtuDiscoveryAria')}
            />
            <span>
              <span className="block">
                {t('networkPanel.reticulumStackSettings.linkMtuDiscovery')}
              </span>
              <span className="text-label text-muted mt-1 block">
                {t('networkPanel.reticulumStackSettings.linkMtuDiscoveryHint')}
              </span>
            </span>
          </label>
          <label
            data-setting-anchor="radio.reticulumStack.hashlistMaxsize"
            className="text-ink-400 block text-xs"
          >
            {t('networkPanel.reticulumStackSettings.hashlistMaxsize')}
            <input
              type="number"
              min={0}
              max={50_000_000}
              step={1000}
              value={stackSettings.hashlist_maxsize}
              disabled={!sidecarApiReady || !stackSettingsBaselineReady}
              onChange={(e) => {
                setStackSettings((s) => ({
                  ...s,
                  // Keep the typed value while editing; `patchReticulumStackSettings`
                  // clamps the 1k floor at save time so digit-by-digit entry works.
                  hashlist_maxsize: Math.min(
                    50_000_000,
                    Math.max(0, Math.round(Number(e.target.value) || 0)),
                  ),
                }));
              }}
              className={`${INPUT_BOX_CLASS} mt-1 block w-40`}
              aria-label={t('networkPanel.reticulumStackSettings.hashlistMaxsizeAria')}
            />
            <span className="text-label text-muted mt-1 block">
              {t('networkPanel.reticulumStackSettings.hashlistMaxsizeHint')}
            </span>
          </label>
          {transportTables ? (
            <p className="text-label text-muted" data-testid="reticulum-transport-tables">
              {t('networkPanel.reticulumStackSettings.transportTables', {
                paths: transportTables.path_table,
                announces: transportTables.announce_table,
                held: transportTables.held_announces,
                links: transportTables.link_table,
                reverse: transportTables.reverse_table,
                hashlist: transportTables.packet_hashlist,
                hashlistMax: transportTables.packet_hashlist_max,
              })}
            </p>
          ) : null}
          <ReticulumShareForOtherApps sidecarApiReady={sidecarApiReady} />
          <label
            data-setting-anchor="radio.reticulumStack.logLevel"
            className="text-ink-400 block text-xs"
          >
            {t('networkPanel.reticulumStackSettings.logLevel')}
            <select
              value={stackSettings.loglevel}
              disabled={!sidecarApiReady || !stackSettingsBaselineReady}
              onChange={(e) => {
                setStackSettings((s) => ({ ...s, loglevel: Number(e.target.value) }));
              }}
              className={`${SELECT_BOX_CLASS} mt-1 block`}
            >
              {[0, 1, 2, 3, 4, 5, 6, 7].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label
            data-setting-anchor="radio.reticulumStack.pathMediumPreference"
            className="text-ink-400 block text-xs"
          >
            {t('networkPanel.reticulumStackSettings.pathMediumPreference')}
            <select
              value={pathMediumPreference}
              disabled={!sidecarApiReady || pathMediumBusy}
              aria-label={t('networkPanel.reticulumStackSettings.pathMediumPreferenceAria')}
              onChange={(e) => {
                void savePathMediumPreference(e.target.value as PathMediumPreference);
              }}
              className={`${SELECT_BOX_CLASS} mt-1 block`}
            >
              <option value="lowest">
                {t('networkPanel.reticulumStackSettings.pathMediumLowest')}
              </option>
              <option value="network">
                {t('networkPanel.reticulumStackSettings.pathMediumNetwork')}
              </option>
              <option value="rf">{t('networkPanel.reticulumStackSettings.pathMediumRf')}</option>
            </select>
            <span className="text-label text-muted mt-1 block">
              {t('networkPanel.reticulumStackSettings.pathMediumPreferenceHint')}
            </span>
          </label>
          <div className="border-ink-700/60 border-t pt-3">
            <p className="text-ink-300 text-xs font-medium">
              {t('networkPanel.reticulumStackSettings.discoveryConsumeTitle')}
            </p>
            <p className="text-label text-muted mt-1">
              {t('networkPanel.reticulumStackSettings.discoveryConsumeHint')}
            </p>
            <label
              data-setting-anchor="radio.reticulumStack.autoconnectDiscovered"
              className="text-ink-400 mt-2 block text-xs"
            >
              {t('networkPanel.reticulumStackSettings.autoconnectDiscovered')}
              <input
                type="number"
                min={0}
                max={32}
                value={stackSettings.autoconnect_discovered_interfaces}
                disabled={!sidecarApiReady || !stackSettingsBaselineReady}
                onChange={(e) => {
                  setStackSettings((s) => ({
                    ...s,
                    autoconnect_discovered_interfaces: clampAutoconnectDiscoveredInterfaces(
                      Number(e.target.value),
                    ),
                  }));
                }}
                className={`${INPUT_BOX_CLASS} mt-1 block w-24`}
                aria-label={t('networkPanel.reticulumStackSettings.autoconnectDiscoveredAria')}
              />
              <span className="text-label text-muted mt-1 block">
                {t('networkPanel.reticulumStackSettings.autoconnectDiscoveredHint')}
              </span>
            </label>
            <label
              data-setting-anchor="radio.reticulumStack.autoconnectUnverified"
              className="text-ink-400 mt-2 flex items-start gap-2 text-xs"
            >
              <input
                type="checkbox"
                className="mt-0.5"
                checked={stackSettings.autoconnect_unverified_implementations}
                disabled={!sidecarApiReady || !stackSettingsBaselineReady}
                onChange={(e) => {
                  setStackSettings((s) => ({
                    ...s,
                    autoconnect_unverified_implementations: e.target.checked,
                  }));
                }}
                aria-label={t('networkPanel.reticulumStackSettings.autoconnectUnverifiedAria')}
              />
              <span>
                <span className="block font-medium">
                  {t('networkPanel.reticulumStackSettings.autoconnectUnverified')}
                </span>
                <span className="text-label text-muted mt-1 block">
                  {t('networkPanel.reticulumStackSettings.autoconnectUnverifiedHint')}
                </span>
              </span>
            </label>
            <label
              data-setting-anchor="radio.reticulumStack.requiredDiscoveryValue"
              className="text-ink-400 mt-2 block text-xs"
            >
              {t('networkPanel.reticulumStackSettings.requiredDiscoveryValue')}
              <input
                type="number"
                min={0}
                max={100}
                step="any"
                value={stackSettings.required_discovery_value}
                disabled={!sidecarApiReady || !stackSettingsBaselineReady}
                onChange={(e) => {
                  setStackSettings((s) => ({
                    ...s,
                    required_discovery_value: clampRequiredDiscoveryValue(Number(e.target.value)),
                  }));
                }}
                className={`${INPUT_BOX_CLASS} mt-1 block w-24`}
                aria-label={t('networkPanel.reticulumStackSettings.requiredDiscoveryValueAria')}
              />
            </label>
            <label
              data-setting-anchor="radio.reticulumStack.discoverySources"
              className="text-ink-400 mt-2 block text-xs"
            >
              {t('networkPanel.reticulumStackSettings.discoverySources')}
              <textarea
                value={stackSettings.interface_discovery_sources}
                disabled={!sidecarApiReady || !stackSettingsBaselineReady}
                rows={2}
                onChange={(e) => {
                  setStackSettings((s) => ({
                    ...s,
                    interface_discovery_sources: e.target.value,
                  }));
                  setDiscoverySourcesError(validateInterfaceDiscoverySources(e.target.value));
                }}
                className={`${TEXTAREA_BOX_SM_CLASS} mt-1 block w-full font-mono`}
                aria-label={t('networkPanel.reticulumStackSettings.discoverySourcesAria')}
                aria-invalid={discoverySourcesError != null}
                placeholder={t('networkPanel.reticulumStackSettings.discoverySourcesPlaceholder')}
              />
              {discoverySourcesError ? (
                <span className="text-label mt-1 block text-red-400">
                  {t('networkPanel.reticulumStackSettings.discoverySourcesInvalid')}
                </span>
              ) : (
                <span className="text-label text-muted mt-1 block">
                  {t('networkPanel.reticulumStackSettings.discoverySourcesHint')}
                </span>
              )}
            </label>
            <label
              data-setting-anchor="radio.reticulumStack.networkIdentity"
              className="text-ink-400 mt-2 block text-xs"
            >
              {t('networkPanel.reticulumStackSettings.networkIdentity')}
              <input
                type="text"
                value={stackSettings.network_identity}
                disabled={!sidecarApiReady || !stackSettingsBaselineReady}
                onChange={(e) => {
                  setStackSettings((s) => ({ ...s, network_identity: e.target.value }));
                }}
                className={`${INPUT_BOX_SM_CLASS} mt-1 block w-full font-mono`}
                aria-label={t('networkPanel.reticulumStackSettings.networkIdentityAria')}
                placeholder={t('networkPanel.reticulumStackSettings.networkIdentityPlaceholder')}
              />
              <span className="text-label text-muted mt-1 block">
                {t('networkPanel.reticulumStackSettings.networkIdentityHint')}
              </span>
            </label>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!sidecarApiReady || !stackSettingsBaselineReady}
              onClick={() => {
                void saveStackSettings();
              }}
              className="border-ink-600 text-ink-300 hover:bg-ink-800 rounded border px-2 py-1 text-xs disabled:opacity-40"
            >
              {t('networkPanel.reticulumStackSettings.save')}
            </button>
            {sidecarApiReady && !stackSettingsBaselineReady ? (
              <button
                type="button"
                disabled={stackSettingsLoading}
                onClick={() => {
                  void refreshStackSettings();
                }}
                className="border-ink-600 text-ink-300 hover:bg-ink-800 rounded border px-2 py-1 text-xs disabled:opacity-40"
              >
                {t('common.retry')}
              </button>
            ) : null}
          </div>
        </div>
      </ReticulumCollapsibleSection>

      <ReticulumCollapsibleSection
        title={t('networkPanel.reticulumScanImport.title')}
        anchorId="radio.reticulumScanImport.qrCode"
      >
        <p className="text-muted text-xs">{t('networkPanel.reticulumScanImport.hint')}</p>
        <div className="mt-2">
          <p className="text-muted text-label mb-1">{t('qrIngest.pasteImageHint')}</p>
          <QrIngestControl
            disabled={!sidecarApiReady}
            onDecoded={(text) => {
              void (async () => {
                const outcome = await handleReticulumQrIngest(text);
                showReticulumQrIngestToast(outcome, { t, addToast });
              })().catch((err: unknown) => {
                console.error(
                  'mcL0553 [ReticulumNetworkPanel] QR ingest failed: ' + errLikeToLogString(err),
                );
                addToast(t('qrIngest.unknownLink'), 'error');
              });
            }}
          />
        </div>
      </ReticulumCollapsibleSection>

      <ReticulumCollapsibleSection title={t('connectionPanel.reticulumIdentity.title')}>
        <p className="text-muted text-xs">{t('connectionPanel.reticulumIdentity.hint')}</p>
        {identityError ? (
          <p className="mt-2 text-sm text-red-400" role="alert">
            {identityError}
          </p>
        ) : null}
        {identityNotice ? (
          <p className="text-bright-green mt-2 text-sm" role="status">
            {identityNotice}
          </p>
        ) : null}
        {identityReady ? (
          <>
            <IdentitySlotsSection
              disabled={!sidecarApiReady}
              onError={setIdentityError}
              onChanged={async () => {
                await refreshIdentity();
                void refreshReticulumPeersFromSidecar({ forceRefresh: true }).catch(
                  (err: unknown) => {
                    console.warn(
                      'mcL0554 [ReticulumNetworkPanel] peer refresh after identity change failed: ' +
                        errLikeToLogString(err),
                    );
                  },
                );
              }}
            />
            <IdentityConfiguredView
              identity={identity}
              exportPassphrase={exportPassphrase}
              exportPassphraseConfirm={exportPassphraseConfirm}
              exportPinError={exportPinError}
              exportDisabled={identityActionsDisabled}
              saveDisabled={identityActionsDisabled}
              onExportPassphraseChange={(v) => {
                setExportPassphrase(v);
                if (exportPinError) setExportPinError(null);
              }}
              onExportPassphraseConfirmChange={(v) => {
                setExportPassphraseConfirm(v);
                if (exportPinError) setExportPinError(null);
              }}
              onExport={() => {
                void handleExportIdentity();
              }}
              onExportRaw={() => {
                void handleExportRawIdentity();
              }}
              onSaveDisplayName={(name) => handleSaveDisplayName(name)}
            />
          </>
        ) : (
          <IdentitySetupView
            displayName={displayName}
            importPhrase={importPhrase}
            mnemonic={mnemonic}
            confirmSaved={confirmSaved}
            disabled={identityActionsDisabled}
            onDisplayNameChange={setDisplayName}
            onImportPhraseChange={setImportPhrase}
            onConfirmSavedChange={setConfirmSaved}
            onGenerate={() => {
              void handleGenerate();
            }}
            onImport={() => {
              void handleImportIdentity();
            }}
          />
        )}
        <IdentityImportExtras
          disabled={identityActionsDisabled}
          importBackupJson={importBackupJson}
          importBackupPin={importBackupPin}
          importPrivateKey={importPrivateKey}
          onImportBackupJsonChange={setImportBackupJson}
          onImportBackupPinChange={setImportBackupPin}
          onImportPrivateKeyChange={setImportPrivateKey}
          onImportBackup={() => {
            void handleImportBackup();
          }}
          onImportBackupFromFile={() => {
            void handleImportBackupFromFile();
          }}
          onImportPrivateKey={() => {
            void handleImportPrivateKey();
          }}
          onImportPrivateKeyFromFile={() => {
            void handleImportPrivateKeyFromFile();
          }}
          showReplaceHint={identityReady}
        />
        {identityReady ? <IdentityVaultPanel disabled={identityActionsDisabled} /> : null}
        {identityReady && sidecarApiReady ? (
          <ReticulumAnnounceControls disabled={!sidecarApiReady} />
        ) : null}
      </ReticulumCollapsibleSection>

      {identityReady && sidecarApiReady ? (
        <ReticulumCollapsibleSection
          title={t('reticulumRmapDiscovery.sectionTitle')}
          anchorId="radio.reticulumRmap.discovery"
        >
          <ReticulumRmapDiscoveryControls
            disabled={connecting}
            sidecarApiReady={sidecarApiReady}
            identityDisplayName={identity?.display_name ?? displayName}
            onOpenAppGpsSettings={onOpenAppGpsSettings}
          />
        </ReticulumCollapsibleSection>
      ) : null}

      {/* Not gated on sidecarApiReady — the blocklist is local DB state, editable with the stack stopped. */}
      {reticulumBlocklistIdentityId ? (
        <ReticulumCollapsibleSection
          title={t('appPanel.reticulumBlocklist.title')}
          anchorId="radio.reticulumBlocklist.blockedContacts"
        >
          <ReticulumBlockedContactsSection identityId={reticulumBlocklistIdentityId} />
        </ReticulumCollapsibleSection>
      ) : null}

      {sidecarApiReady ? (
        <>
          <ReticulumCollapsibleSection
            title={t('networkPanel.reticulumConfigImport.title')}
            anchorId="radio.reticulumConfigImport.importConfig"
          >
            <p className="text-muted text-xs">{t('networkPanel.reticulumConfigImport.hint')}</p>
            <textarea
              value={configPaste}
              onChange={(e) => {
                setConfigPaste(e.target.value);
              }}
              rows={4}
              className={`${TEXTAREA_BOX_SM_CLASS} mt-2 w-full font-mono`}
              aria-label={t('networkPanel.reticulumConfigImport.pasteLabel')}
            />
            <div className="mt-2 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  void handleImportFromFile();
                }}
                className="border-ink-600 text-ink-300 hover:bg-ink-800 rounded border px-2 py-1 text-xs"
              >
                {t('networkPanel.reticulumConfigImport.fromFile')}
              </button>
              <button
                type="button"
                onClick={() => {
                  void handleImportFromSystem();
                }}
                className="border-ink-600 text-ink-300 hover:bg-ink-800 rounded border px-2 py-1 text-xs"
              >
                {t('networkPanel.reticulumConfigImport.fromSystem')}
              </button>
              <button
                type="button"
                disabled={!configPaste.trim()}
                onClick={() => {
                  handleImportConfig('merge');
                }}
                className="rounded bg-orange-700 px-2 py-1 text-xs text-white hover:bg-orange-600 disabled:opacity-40"
              >
                {t('networkPanel.reticulumConfigImport.merge')}
              </button>
              <button
                type="button"
                disabled={!configPaste.trim()}
                onClick={() => {
                  handleImportConfig('replace');
                }}
                className="rounded border border-orange-600 px-2 py-1 text-xs text-orange-300 hover:bg-orange-950/40 disabled:opacity-40"
              >
                {t('networkPanel.reticulumConfigImport.replace')}
              </button>
              <button
                type="button"
                data-setting-anchor="radio.reticulumConfigImport.validate"
                disabled={configValidateBusy}
                onClick={() => {
                  void handleValidateConfig();
                }}
                className="rounded border border-cyan-700 px-2 py-1 text-xs text-cyan-200 hover:bg-cyan-950/40 disabled:opacity-40"
                aria-label={t('networkPanel.reticulumConfigValidate.aria')}
              >
                {configValidateBusy
                  ? t('networkPanel.reticulumConfigValidate.running')
                  : t('networkPanel.reticulumConfigValidate.button')}
              </button>
            </div>
            {importWarnings.length > 0 ? (
              <ul className="mt-2 list-disc pl-4 text-xs text-orange-300">
                {importWarnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            ) : null}
            {configValidateResult ? (
              <div
                className="border-ink-700 bg-ink-900/50 mt-2 rounded border p-2 text-xs"
                role="status"
              >
                {configValidateResult.error || configValidateResult.parseError ? (
                  <p className="text-red-300">
                    {t('networkPanel.reticulumConfigValidate.failed', {
                      message: configValidateResult.parseError ?? configValidateResult.error ?? '',
                    })}
                  </p>
                ) : configValidateResult.ok && configValidateResult.issues.length === 0 ? (
                  <p className="text-brand-green">{t('networkPanel.reticulumConfigValidate.ok')}</p>
                ) : (
                  <>
                    <p className="mb-1 font-medium text-orange-200">
                      {t('networkPanel.reticulumConfigValidate.issuesHeading', {
                        count: configValidateResult.issues.length,
                      })}
                    </p>
                    <ul className="list-disc space-y-1 pl-4 text-orange-100/90">
                      {configValidateResult.issues.map((issue) => {
                        const severity =
                          issue.severity === 'error' ||
                          issue.severity === 'warning' ||
                          issue.severity === 'info'
                            ? issue.severity
                            : 'warning';
                        const translated = translateReticulumAuditIssue(t, {
                          kind: issue.kind,
                          severity,
                          interface_name: issue.interface_name,
                          message: issue.message,
                        });
                        return (
                          <li key={`${issue.kind}-${issue.interface_id ?? ''}-${issue.message}`}>
                            <span className="text-orange-300">[{translated.severityLabel}]</span>{' '}
                            {translated.message}
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
              </div>
            ) : null}
          </ReticulumCollapsibleSection>

          <SettingsCollapsible
            ref={propagationSectionRef}
            title={t('connectionPanel.reticulumPropagation.title')}
            defaultOpen={propagationSectionOpenKey > 0}
            titleAs="span"
          >
            <ReticulumPropagationSection embedded onOpenInterfaces={onOpenInterfaces} />
          </SettingsCollapsible>

          <ReticulumPnHostingDangerZone disabled={!sidecarApiReady} />

          <ReticulumPathTableMaintenance disabled={!sidecarApiReady} />
        </>
      ) : null}

      {(appInfo || statsSummary) && sidecarApiReady ? (
        <p className="text-muted text-xs">
          {appInfo?.sidecar_version ? `sidecar ${appInfo.sidecar_version}` : null}
          {appInfo?.rns_version ? ` · RNS ${appInfo.rns_version}` : null}
          {statsSummary ? ` · ${statsSummary}` : null}
        </p>
      ) : null}

      {showImportConfirm ? (
        <ConfirmModal
          title={t('networkPanel.reticulumConfigImport.confirmTitle')}
          message={t(
            pendingImportMode === 'merge'
              ? 'networkPanel.reticulumConfigImport.confirmMerge'
              : 'networkPanel.reticulumConfigImport.confirmReplace',
          )}
          confirmLabel={t('networkPanel.reticulumConfigImport.confirm')}
          onConfirm={() => {
            setShowImportConfirm(false);
            void runConfigImport(pendingImportMode, configPaste.trim());
          }}
          onCancel={() => {
            setShowImportConfirm(false);
          }}
        />
      ) : null}

      {showReplaceIdentityConfirm ? (
        <ConfirmModal
          title={t('connectionPanel.reticulumIdentity.replaceIdentityConfirmTitle')}
          message={t('connectionPanel.reticulumIdentity.replaceIdentityConfirmMessage')}
          confirmLabel={t('connectionPanel.reticulumIdentity.replaceIdentityConfirmAction')}
          onConfirm={runPendingReplaceAction}
          onCancel={() => {
            setShowReplaceIdentityConfirm(false);
            setPendingReplaceAction(null);
            setPendingReplacePrivateKey(null);
          }}
        />
      ) : null}
    </div>
  );
}

function IdentityImportExtras({
  disabled,
  importBackupJson,
  importBackupPin,
  importPrivateKey,
  onImportBackupJsonChange,
  onImportBackupPinChange,
  onImportPrivateKeyChange,
  onImportBackup,
  onImportBackupFromFile,
  onImportPrivateKey,
  onImportPrivateKeyFromFile,
  showReplaceHint,
}: {
  disabled: boolean;
  importBackupJson: string;
  importBackupPin: string;
  importPrivateKey: string;
  onImportBackupJsonChange: (v: string) => void;
  onImportBackupPinChange: (v: string) => void;
  onImportPrivateKeyChange: (v: string) => void;
  onImportBackup: () => void;
  onImportBackupFromFile: () => void;
  onImportPrivateKey: () => void;
  onImportPrivateKeyFromFile: () => void;
  showReplaceHint: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="border-ink-700 bg-ink-900/40 mt-3 space-y-3 rounded-lg border p-3">
      {showReplaceHint ? (
        <>
          <h4 className="text-ink-200 text-sm font-medium">
            {t('connectionPanel.reticulumIdentity.replaceIdentitySection')}
          </h4>
          <p className="text-muted text-xs">
            {t('connectionPanel.reticulumIdentity.replaceIdentityHint')}
          </p>
        </>
      ) : null}
      <label
        data-setting-anchor="radio.reticulumIdentity.importBackup"
        className="text-ink-400 block text-xs"
      >
        {t('connectionPanel.reticulumIdentity.importBackupLabel')}
        <p className="text-muted text-label mt-1">
          {t('connectionPanel.reticulumIdentity.importBackupHint')}
        </p>
        <textarea
          value={importBackupJson}
          onChange={(e) => {
            onImportBackupJsonChange(e.target.value);
          }}
          disabled={disabled}
          rows={3}
          className={`${TEXTAREA_BOX_SM_CLASS} mt-1 w-full font-mono`}
          aria-label={t('connectionPanel.reticulumIdentity.importBackupLabel')}
        />
      </label>
      <label className="text-ink-400 block text-xs">
        {t('connectionPanel.reticulumIdentity.importBackupPin')}
        <input
          type="password"
          value={importBackupPin}
          onChange={(e) => {
            onImportBackupPinChange(e.target.value);
          }}
          disabled={disabled}
          autoComplete="off"
          className={`${INPUT_BOX_CLASS} mt-1 w-full`}
          aria-label={t('connectionPanel.reticulumIdentity.importBackupPin')}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={disabled || !importBackupJson.trim()}
          onClick={onImportBackup}
          aria-label={t('connectionPanel.reticulumIdentity.importBackupAria')}
          className="border-ink-600 hover:bg-ink-800 rounded-lg border px-3 py-1.5 text-sm disabled:opacity-40"
        >
          {t('connectionPanel.reticulumIdentity.importBackup')}
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={onImportBackupFromFile}
          aria-label={t('connectionPanel.reticulumIdentity.importBackupFromFileAria')}
          className="border-ink-600 hover:bg-ink-800 rounded-lg border px-3 py-1.5 text-sm disabled:opacity-40"
        >
          {t('connectionPanel.reticulumIdentity.importBackupFromFile')}
        </button>
      </div>
      <label
        data-setting-anchor="radio.reticulumIdentity.importPrivateKey"
        className="text-ink-400 block text-xs"
      >
        {t('connectionPanel.reticulumIdentity.importPrivateKeyLabel')}
        <p className="text-muted text-label mt-1">
          {t('connectionPanel.reticulumIdentity.importPrivateKeyHint')}
        </p>
        <textarea
          value={importPrivateKey}
          onChange={(e) => {
            onImportPrivateKeyChange(e.target.value);
          }}
          disabled={disabled}
          rows={2}
          className={`${TEXTAREA_BOX_SM_CLASS} mt-1 w-full font-mono`}
          aria-label={t('connectionPanel.reticulumIdentity.importPrivateKeyLabel')}
        />
      </label>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={disabled || !importPrivateKey.trim()}
          onClick={onImportPrivateKey}
          className="border-ink-600 hover:bg-ink-800 rounded-lg border px-3 py-1.5 text-sm disabled:opacity-40"
        >
          {t('connectionPanel.reticulumIdentity.importPrivateKey')}
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={onImportPrivateKeyFromFile}
          className="border-ink-600 hover:bg-ink-800 rounded-lg border px-3 py-1.5 text-sm disabled:opacity-40"
        >
          {t('connectionPanel.reticulumIdentity.importPrivateKeyFromFile')}
        </button>
      </div>
    </div>
  );
}

function IdentitySlotsSection({
  disabled,
  onError,
  onChanged,
}: {
  disabled: boolean;
  onError: (msg: string | null) => void;
  onChanged: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [slots, setSlots] = useState<ReticulumSidecarIdentityRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [switchTarget, setSwitchTarget] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setSlots(await listReticulumIdentities());
    } catch (err) {
      console.warn('mcL0555 [IdentitySlotsSection] list failed: ' + errLikeToLogString(err));
      onError(
        t('connectionPanel.reticulumIdentity.slotActionFailed', {
          error: errLikeToLogString(err),
        }),
      );
    }
  }, [onError, t]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const runCreate = useCallback(async () => {
    setBusy(true);
    onError(null);
    try {
      await createReticulumIdentitySlot();
      setNotice(t('connectionPanel.reticulumIdentity.slotCreated'));
      await onChanged();
      await reload();
    } catch (err) {
      console.warn('mcL0556 [IdentitySlotsSection] create failed: ' + errLikeToLogString(err));
      onError(
        t('connectionPanel.reticulumIdentity.slotActionFailed', {
          error: errLikeToLogString(err),
        }),
      );
    } finally {
      setBusy(false);
    }
  }, [onChanged, onError, reload, t]);

  const runSwitch = useCallback(async () => {
    if (!switchTarget) return;
    setBusy(true);
    onError(null);
    try {
      await switchReticulumIdentity(switchTarget);
      setNotice(t('connectionPanel.reticulumIdentity.slotSwitched'));
      setSwitchTarget(null);
      await onChanged();
      await reload();
    } catch (err) {
      console.warn('mcL0557 [IdentitySlotsSection] switch failed: ' + errLikeToLogString(err));
      onError(
        t('connectionPanel.reticulumIdentity.slotActionFailed', {
          error: errLikeToLogString(err),
        }),
      );
    } finally {
      setBusy(false);
    }
  }, [onChanged, onError, reload, switchTarget, t]);

  const runDelete = useCallback(async () => {
    if (!deleteTarget) return;
    setBusy(true);
    onError(null);
    try {
      await deleteReticulumIdentitySlot(deleteTarget);
      setNotice(t('connectionPanel.reticulumIdentity.slotDeleted'));
      setDeleteTarget(null);
      await reload();
    } catch (err) {
      console.warn('mcL0558 [IdentitySlotsSection] delete failed: ' + errLikeToLogString(err));
      onError(
        t('connectionPanel.reticulumIdentity.slotActionFailed', {
          error: errLikeToLogString(err),
        }),
      );
    } finally {
      setBusy(false);
    }
  }, [deleteTarget, onError, reload, t]);

  return (
    <div
      data-setting-anchor="radio.reticulumIdentity.slots"
      className="border-ink-700/70 mb-3 space-y-2 rounded border p-2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-ink-300 text-xs font-medium">
            {t('connectionPanel.reticulumIdentity.slotsTitle')}
          </p>
          <p className="text-muted text-label">
            {t('connectionPanel.reticulumIdentity.slotsHint')}
          </p>
        </div>
        <button
          type="button"
          disabled={disabled || busy}
          className="border-ink-600 text-ink-300 hover:bg-ink-800 rounded border px-2 py-1 text-xs disabled:opacity-40"
          aria-label={t('connectionPanel.reticulumIdentity.slotCreateAria')}
          onClick={() => {
            void runCreate();
          }}
        >
          {t('connectionPanel.reticulumIdentity.slotCreate')}
        </button>
      </div>
      <ul className="space-y-1">
        {slots.map((slot) => {
          const label =
            slot.display_name?.trim() ||
            slot.lxmf_hash?.slice(0, 8) ||
            t('connectionPanel.reticulumIdentity.slotUnnamed');
          return (
            <li
              key={slot.id}
              className="bg-ink-900/50 flex flex-wrap items-center justify-between gap-2 rounded px-2 py-1.5 text-xs"
            >
              <div className="min-w-0">
                <span className="text-ink-200 font-medium">{label}</span>
                {slot.active ? (
                  <span className="text-bright-green text-2xs ml-2">
                    {t('connectionPanel.reticulumIdentity.slotActive')}
                  </span>
                ) : null}
                <p className="text-muted text-2xs truncate font-mono">{slot.id}</p>
              </div>
              <div className="flex gap-1">
                {!slot.active && slot.configured ? (
                  <button
                    type="button"
                    disabled={disabled || busy}
                    className="text-label border-ink-600 text-ink-300 hover:bg-ink-800 rounded border px-2 py-0.5 disabled:opacity-40"
                    aria-label={t('connectionPanel.reticulumIdentity.slotSwitchAria', {
                      id: slot.id,
                    })}
                    onClick={() => {
                      setSwitchTarget(slot.id);
                    }}
                  >
                    {t('connectionPanel.reticulumIdentity.slotSwitch')}
                  </button>
                ) : null}
                {!slot.active ? (
                  <button
                    type="button"
                    disabled={disabled || busy}
                    className="text-label rounded border border-red-900/60 px-2 py-0.5 text-red-300 hover:bg-red-950/40 disabled:opacity-40"
                    aria-label={t('connectionPanel.reticulumIdentity.slotDeleteAria', {
                      id: slot.id,
                    })}
                    onClick={() => {
                      setDeleteTarget(slot.id);
                    }}
                  >
                    {t('connectionPanel.reticulumIdentity.slotDelete')}
                  </button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
      {notice ? (
        <p className="text-bright-green text-label" role="status">
          {notice}
        </p>
      ) : null}
      {switchTarget ? (
        <ConfirmModal
          title={t('connectionPanel.reticulumIdentity.slotSwitchConfirmTitle')}
          message={t('connectionPanel.reticulumIdentity.slotSwitchConfirmMessage')}
          confirmLabel={t('connectionPanel.reticulumIdentity.slotSwitchConfirmAction')}
          onConfirm={() => {
            void runSwitch();
          }}
          onCancel={() => {
            setSwitchTarget(null);
          }}
        />
      ) : null}
      {deleteTarget ? (
        <ConfirmModal
          title={t('connectionPanel.reticulumIdentity.slotDeleteConfirmTitle')}
          message={t('connectionPanel.reticulumIdentity.slotDeleteConfirmMessage')}
          confirmLabel={t('connectionPanel.reticulumIdentity.slotDeleteConfirmAction')}
          danger
          onConfirm={() => {
            void runDelete();
          }}
          onCancel={() => {
            setDeleteTarget(null);
          }}
        />
      ) : null}
    </div>
  );
}

function IdentityConfiguredView({
  identity,
  exportPassphrase,
  exportPassphraseConfirm,
  exportPinError,
  exportDisabled,
  saveDisabled,
  onExportPassphraseChange,
  onExportPassphraseConfirmChange,
  onExport,
  onExportRaw,
  onSaveDisplayName,
}: {
  identity: ReticulumIdentityStatus | null;
  exportPassphrase: string;
  exportPassphraseConfirm: string;
  exportPinError: string | null;
  exportDisabled: boolean;
  saveDisabled: boolean;
  onExportPassphraseChange: (v: string) => void;
  onExportPassphraseConfirmChange: (v: string) => void;
  onExport: () => void;
  onExportRaw: () => void;
  onSaveDisplayName: (name: string) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const exportPinErrorId = useId();
  const [nameDraft, setNameDraft] = useState(identity?.display_name?.trim() ?? '');
  const [saving, setSaving] = useState(false);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);

  useEffect(() => {
    setNameDraft(identity?.display_name?.trim() ?? '');
  }, [identity?.display_name]);

  const identityHash = identity?.identity_hash?.trim() ?? '';
  const lxmfHash = identity?.lxmf_hash?.trim() ?? '';
  const [showIdentityQr, setShowIdentityQr] = useState(false);
  const identityQrUri = useMemo(() => {
    const pub = identity?.public_key?.trim();
    if (lxmfHash && pub && /^[0-9a-f]{128}$/i.test(pub)) {
      try {
        return buildLxmaContactUri(lxmfHash, pub);
      } catch (e: unknown) {
        console.debug('[renderer/components/ReticulumNetworkPanel] catch:', e);
      }
    }
    const idHash = identity?.identity_hash?.trim();
    if (!idHash) return null;
    try {
      return buildLxmIdentityUri({
        identityHash: idHash,
        lxmfHash: lxmfHash || null,
        name: identity?.display_name ?? null,
      });
    } catch (e: unknown) {
      console.debug('[renderer/components/ReticulumNetworkPanel] catch:', e);

      return null;
    }
  }, [identity, lxmfHash]);

  const copyIdentityHash = useCallback(async () => {
    if (!identityHash) return;
    try {
      await writeClipboardText(identityHash);
    } catch (e) {
      console.warn('mcL0559 [ReticulumNetworkPanel] copy identity hash ' + errLikeToLogString(e));
    }
  }, [identityHash]);

  const identityFingerprint = identityHash ? formatReticulumIdentityFingerprint(identityHash) : '';

  const copyIdentityFingerprint = useCallback(async () => {
    if (!identityFingerprint) return;
    try {
      await writeClipboardText(identityFingerprint);
    } catch (e) {
      console.warn(
        'mcL0560 [ReticulumNetworkPanel] copy identity fingerprint ' + errLikeToLogString(e),
      );
    }
  }, [identityFingerprint]);

  const copyLxmfHash = useCallback(async () => {
    if (!lxmfHash) return;
    try {
      await writeClipboardText(lxmfHash);
    } catch (e) {
      console.warn('mcL0561 [ReticulumNetworkPanel] copy LXMF hash ' + errLikeToLogString(e));
    }
  }, [lxmfHash]);

  const handleSave = async () => {
    setSaving(true);
    setSaveNotice(null);
    try {
      const ok = await onSaveDisplayName(nameDraft);
      if (ok) {
        setSaveNotice(t('connectionPanel.reticulumIdentity.displayNameSaved'));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="text-ink-300 mt-3 space-y-1 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted">
          {t('connectionPanel.reticulumIdentity.identityHashLabel')}
        </span>
        <code className="text-ink-200" title={identityHash || undefined}>
          {identityHash ? `${identityHash.slice(0, 24)}…` : '—'}
        </code>
        {identityHash ? (
          <button
            type="button"
            className="text-ink-400 hover:text-ink-300 shrink-0"
            aria-label={t('connectionPanel.reticulumIdentity.copyIdentityHash')}
            onClick={() => {
              void copyIdentityHash();
            }}
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>
      {identityFingerprint ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted">
            {t('connectionPanel.reticulumIdentity.fingerprintLabel')}
          </span>
          <code className="text-ink-200 font-mono text-xs break-all">{identityFingerprint}</code>
          <button
            type="button"
            className="text-ink-400 hover:text-ink-300 shrink-0"
            aria-label={t('connectionPanel.reticulumIdentity.copyFingerprint')}
            onClick={() => {
              void copyIdentityFingerprint();
            }}
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-muted">{t('connectionPanel.reticulumIdentity.hashLabel')}</span>
        <code className="text-orange-300" title={lxmfHash || undefined}>
          {lxmfHash ? `${lxmfHash.slice(0, 24)}…` : '—'}
        </code>
        {lxmfHash ? (
          <button
            type="button"
            className="shrink-0 text-orange-400 hover:text-orange-300"
            aria-label={t('connectionPanel.reticulumIdentity.copyLxmfHash')}
            onClick={() => {
              void copyLxmfHash();
            }}
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
        ) : null}
        {identityQrUri ? (
          <button
            type="button"
            className="border-ink-600 text-ink-300 hover:bg-ink-800 rounded border px-2 py-0.5 text-xs"
            aria-label={t('qrIngest.showIdentityQrAria')}
            onClick={() => {
              setShowIdentityQr((v) => !v);
            }}
          >
            {t('qrIngest.showIdentityQr')}
          </button>
        ) : null}
      </div>
      {showIdentityQr && identityQrUri ? (
        <div className="mt-2">
          <QrCodeImage
            value={identityQrUri}
            size={160}
            ariaLabel={t('qrIngest.showIdentityQrAria')}
          />
        </div>
      ) : null}
      <label
        data-setting-anchor="radio.reticulumIdentity.displayName"
        className="text-ink-400 mt-2 block text-xs"
      >
        {t('connectionPanel.reticulumIdentity.displayName')}
        <input
          type="text"
          value={nameDraft}
          disabled={saveDisabled || saving}
          onChange={(e) => {
            setNameDraft(e.target.value);
            setSaveNotice(null);
          }}
          aria-label={t('connectionPanel.reticulumIdentity.displayName')}
          className={`${INPUT_BOX_CLASS} mt-1 block w-full`}
        />
      </label>
      <button
        type="button"
        disabled={saveDisabled || saving}
        onClick={() => {
          void handleSave();
        }}
        className="border-ink-600 text-ink-300 hover:bg-ink-800 mt-2 rounded border px-2 py-1 text-xs disabled:opacity-40"
      >
        {t('connectionPanel.reticulumIdentity.saveDisplayName')}
      </button>
      {saveNotice ? (
        <p className="text-bright-green mt-1 text-xs" role="status">
          {saveNotice}
        </p>
      ) : null}
      <label className="text-ink-400 mt-2 block text-xs">
        {t('connectionPanel.reticulumIdentity.exportPassphrase')}
        <input
          type="password"
          value={exportPassphrase}
          onChange={(e) => {
            onExportPassphraseChange(e.target.value);
          }}
          autoComplete="new-password"
          aria-invalid={exportPinError != null}
          aria-describedby={exportPinError ? exportPinErrorId : undefined}
          className={`${INPUT_BOX_CLASS} mt-1 block w-full`}
          aria-label={t('connectionPanel.reticulumIdentity.exportPassphrase')}
        />
      </label>
      <label className="text-ink-400 mt-2 block text-xs">
        {t('connectionPanel.reticulumIdentity.exportPassphraseConfirm')}
        <input
          type="password"
          value={exportPassphraseConfirm}
          onChange={(e) => {
            onExportPassphraseConfirmChange(e.target.value);
          }}
          autoComplete="new-password"
          aria-invalid={exportPinError != null}
          aria-describedby={exportPinError ? exportPinErrorId : undefined}
          className={`${INPUT_BOX_CLASS} mt-1 block w-full`}
          aria-label={t('connectionPanel.reticulumIdentity.exportPassphraseConfirm')}
        />
      </label>
      {exportPinError ? (
        <p id={exportPinErrorId} className="mt-2 text-sm text-red-400" role="alert">
          {exportPinError}
        </p>
      ) : null}
      <div
        data-setting-anchor="radio.reticulumIdentity.export"
        className="mt-2 flex flex-wrap gap-2"
      >
        <button
          type="button"
          disabled={exportDisabled}
          onClick={onExport}
          aria-label={t('connectionPanel.reticulumIdentity.exportAria')}
          className="border-ink-600 text-ink-300 hover:bg-ink-800 rounded border px-2 py-1 text-xs disabled:opacity-40"
        >
          {t('connectionPanel.reticulumIdentity.export')}
        </button>
        <button
          type="button"
          disabled={exportDisabled}
          onClick={onExportRaw}
          aria-label={t('connectionPanel.reticulumIdentity.exportRawAria')}
          className="border-ink-600 text-ink-300 hover:bg-ink-800 rounded border px-2 py-1 text-xs disabled:opacity-40"
        >
          {t('connectionPanel.reticulumIdentity.exportRaw')}
        </button>
      </div>
    </div>
  );
}

function IdentitySetupView({
  displayName,
  importPhrase,
  mnemonic,
  confirmSaved,
  disabled,
  onDisplayNameChange,
  onImportPhraseChange,
  onConfirmSavedChange,
  onGenerate,
  onImport,
}: {
  displayName: string;
  importPhrase: string;
  mnemonic: string | null;
  confirmSaved: boolean;
  disabled: boolean;
  onDisplayNameChange: (v: string) => void;
  onImportPhraseChange: (v: string) => void;
  onConfirmSavedChange: (v: boolean) => void;
  onGenerate: () => void;
  onImport: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="mt-3 space-y-3">
      <label className="text-ink-400 block text-xs">
        {t('connectionPanel.reticulumIdentity.displayName')}
        <input
          type="text"
          value={displayName}
          onChange={(e) => {
            onDisplayNameChange(e.target.value);
          }}
          disabled={disabled}
          className={`${INPUT_BOX_CLASS} mt-1 w-full`}
        />
      </label>
      <button
        type="button"
        data-setting-anchor="radio.reticulumIdentity.generate"
        disabled={disabled}
        onClick={onGenerate}
        className="rounded-lg bg-orange-700 px-3 py-1.5 text-sm text-white hover:bg-orange-600 disabled:opacity-40"
      >
        {t('connectionPanel.reticulumIdentity.generate')}
      </button>
      {mnemonic ? (
        <div className="rounded border border-orange-600/40 bg-orange-950/30 p-3 text-sm">
          <p className="text-muted text-xs">{t('connectionPanel.reticulumIdentity.mnemonic')}</p>
          <p className="mt-1 font-mono text-orange-100">{mnemonic}</p>
          <label className="mt-2 flex items-center gap-2 text-xs">
            <input
              type="checkbox"
              checked={confirmSaved}
              onChange={(e) => {
                onConfirmSavedChange(e.target.checked);
              }}
            />
            {t('connectionPanel.reticulumIdentity.confirmSaved')}
          </label>
        </div>
      ) : null}
      <label
        data-setting-anchor="radio.reticulumIdentity.importMnemonic"
        className="text-ink-400 block text-xs"
      >
        {t('connectionPanel.reticulumIdentity.importLabel')}
        <textarea
          value={importPhrase}
          onChange={(e) => {
            onImportPhraseChange(e.target.value);
          }}
          disabled={disabled}
          rows={2}
          className={`${TEXTAREA_BOX_CLASS} mt-1 w-full`}
        />
      </label>
      <button
        type="button"
        disabled={disabled}
        onClick={onImport}
        className="border-ink-600 hover:bg-ink-800 rounded-lg border px-3 py-1.5 text-sm disabled:opacity-40"
      >
        {t('connectionPanel.reticulumIdentity.import')}
      </button>
    </div>
  );
}

export default ReticulumNetworkPanel;
