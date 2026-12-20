/* eslint-disable react-hooks/incompatible-library -- TanStack Virtual useVirtualizer; same as ChatPanel/RawPacketLogPanel */
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  Download,
  KeyRound,
  MapPin,
  RefreshCw,
  Search,
  Settings,
  Star,
  TriangleAlert,
  Upload,
  User,
} from 'lucide-react-motion';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { setDebugSnapshotUiContext } from '@/renderer/lib/debugSnapshotUiContext';
import { ICON_MD, ICON_SM_PLUS } from '@/renderer/lib/icons/iconClass';
import { useIconTrigger } from '@/renderer/lib/icons/iconMotionContext';
import type { Translate } from '@/renderer/lib/translateTypes';
import { panelDocsUrl } from '@/shared/docsSite';
import {
  IDENTITY_HYDRATION_INITIAL_NODE_LIMIT,
  IDENTITY_HYDRATION_NODE_LIMIT_MAX,
} from '@/shared/identityNodeHydrationLimits';

import type { ContactGroup } from '../../shared/electron-api.types';
import { meshcoreContactDisplayName } from '../../shared/meshcoreContactSanitize';
import {
  formatMeshtasticNodeId,
  meshtasticNodeIdMatchesHexQuery,
} from '../../shared/nodeNameUtils';
import type { LocationFilter } from '../App';
import { useDbHydrationRevision } from '../hooks/useDbHydrationRevision';
import {
  type OffloadContactsFromRadioFn,
  useMeshcoreContactCapacity,
} from '../hooks/useMeshcoreContactCapacity';
import { useMessages } from '../hooks/useMessages';
import { useNowMs } from '../hooks/useNowMs';
import {
  buildChatDmPeerIndex,
  buildParkedChatDmPeerIndex,
  type ChatDmPeerDbRow,
  type ChatDmPeerIndexEntry,
  mergeChatDmPeerDbRows,
} from '../lib/chatDmPeerIndex';
import {
  formatCoordColumns,
  latestPositionHistoryPoint,
  resolveNodeMapPosition,
} from '../lib/coordUtils';
import {
  filterDiagnosticRowsForProtocol,
  getRoutingRowForNode,
} from '../lib/diagnostics/diagnosticRows';
import { translateRoutingRowDescription } from '../lib/diagnostics/diagnosticsLabels';
import { snrMeaningfulForNodeDiagnostics } from '../lib/diagnostics/snrMeaningfulForNodeDiagnostics';
import { downloadBlob } from '../lib/downloadBlob';
import { errLikeToLogString } from '../lib/errLikeToLogString';
import { EXPORT_FORMAT_VERSION, nodesToCsv, TOPOLOGY_EXPORT_FORMAT } from '../lib/exportFormats';
import { formatRelativeOrIsoDate } from '../lib/formatRelativeOrIsoDate';
import { hydrateIdentityStoresFromDb } from '../lib/hydrateIdentityStoresFromDb';
import { asAppTranslationKey } from '../lib/i18nKeys';
import { getIdentityIdForProtocol } from '../lib/identityByProtocol';
import { homeCoordsForDistanceFilter, type OurPositionReference } from '../lib/locationTrust';
import { meshcomCallForNodeId } from '../lib/meshcom/meshcomCallRegistry';
import type { MeshcoreQrImportResult } from '../lib/meshcore/meshcoreQrIngest';
import {
  MESHCORE_BUILTIN_CONTACT_TYPE_CHAT,
  MESHCORE_BUILTIN_CONTACT_TYPE_REPEATER,
  MESHCORE_BUILTIN_CONTACT_TYPE_ROOM,
} from '../lib/meshcoreContactGroupUtils';
import { isMeshcoreLocalTerminalNode } from '../lib/meshcoreLocalTerminal';
import {
  isMeshcoreOffloadAbortError,
  meshcoreOffloadAbortRemovedCount,
} from '../lib/meshcoreOffload';
import {
  isMeshcoreDmExcludedHwModel,
  meshcoreContactThresholds,
  meshcoreReportedMaxContactsIsProtocolCeiling,
} from '../lib/meshcoreUtils';
import {
  MESHTASTIC_BUILTIN_CONTACT_GROUP_FILTERS,
  MESHTASTIC_CONTACT_GROUP_BUILTIN_GPS,
  MESHTASTIC_CONTACT_GROUP_BUILTIN_RF_MQTT,
  MESHTASTIC_CONTACT_GROUP_BUILTIN_ROUTER,
  meshtasticContactGroupMatchesBuiltinGps,
  meshtasticContactGroupMatchesBuiltinRfMqtt,
  meshtasticContactGroupMatchesBuiltinRouter,
} from '../lib/meshtasticContactGroupUtils';
import {
  isMeshtasticSelfHybridPath,
  MeshtasticHybridPathIcons,
  meshtasticHybridPathLabels,
  MeshtasticMqttOnlyPathIcons,
  resolveMeshtasticPathBadge,
} from '../lib/meshtasticSourceIcons';
import { nodesToExportRows } from '../lib/nodeExportRows';
import { nodeHealthScore, nodeHealthTier } from '../lib/nodeHealthScore';
import { getNodeTypeIcon } from '../lib/nodeIcons';
import { getNodeStatus, haversineDistanceKm, normalizeLastHeardMs } from '../lib/nodeStatus';
import { getOfflineIdentityIdForProtocol } from '../lib/offlineProtocolIdentities';
import { requestOpenSetting } from '../lib/openSettingRequest';
import { offerMeshcoreChannelQr } from '../lib/qrChannelHandoff';
import { useRadioProvider } from '../lib/radio/providerFactory';
import { RoleDisplay } from '../lib/roleInfo';
import { messageRecordsToChatMessages } from '../lib/storeRecordAdapters';
import type { MeshNode, MeshProtocol } from '../lib/types';
import { useBotSendersStore } from '../stores/botSendersStore';
import { useCoordFormatStore } from '../stores/coordFormatStore';
import { useDiagnosticsStore } from '../stores/diagnosticsStore';
import { usePositionHistoryStore } from '../stores/positionHistoryStore';
import { BotBadge } from './BotBadge';
import { ListInsightsToggle } from './charts/ListInsightsToggle';
import { ListWithInsights } from './charts/ListWithInsights';
import { NodeListInsights } from './charts/NodeListInsights';
import ScanQrDisclosure from './ScanQrDisclosure';
import SignalBars from './SignalBars';
import { useToast } from './Toast';
import { Button, IconButton } from './ui/Button';
import { DocsSiteLink } from './ui/DocsSiteLink';
import { INPUT_CLASS, NOTICE_CLASS, SELECT_CLASS } from './ui/formClasses';
import { LabeledMenuButton } from './ui/Menu';
import { SegmentedControl } from './ui/SegmentedControl';
import { SortIndicator } from './ui/SortIndicator';
import { StatusDot } from './ui/StatusDot';

export interface ImportContactsResult {
  imported: number;
  skipped: number;
  errors: string[];
}

type SortField =
  | 'node_id'
  | 'long_name'
  | 'short_name'
  | 'rssi'
  | 'snr'
  | 'battery'
  | 'last_heard'
  | 'latitude'
  | 'longitude'
  | 'role'
  | 'hw_model'
  | 'hops_away'
  | 'via_mqtt'
  | 'voltage'
  | 'channel_utilization'
  | 'air_util_tx'
  | 'altitude'
  | 'redundancy';

type NodeListTab = 'all' | 'history';

function stubDmHistoryNode(nodeId: number, lastMessageAt: number, mode: MeshProtocol): MeshNode {
  const hex = formatMeshtasticNodeId(nodeId).replace(/^!/, '');
  // MeshCom identity is callsign (hash is only a store key). MeshCore uses bare hex; Meshtastic uses !hex.
  const meshcomCall = mode === 'meshcom' ? meshcomCallForNodeId(nodeId) : undefined;
  const longName =
    mode === 'meshcom'
      ? (meshcomCall ?? hex)
      : mode === 'meshcore' || mode === 'reticulum'
        ? hex
        : `!${hex}`;
  return {
    node_id: nodeId,
    long_name: longName,
    short_name: mode === 'meshcom' && meshcomCall ? meshcomCall.slice(0, 4) : hex.slice(-4),
    hw_model: mode === 'meshcore' ? 'Chat' : '',
    snr: 0,
    battery: 0,
    last_heard: lastMessageAt,
    latitude: null,
    longitude: null,
    favorited: false,
    source: 'rf',
  };
}

const BUILTIN_TYPE_FILTERS = [
  {
    group_id: MESHCORE_BUILTIN_CONTACT_TYPE_CHAT,
    typeKey: 'nodeListPanel.meshcoreTypeChat' as const,
    hw_model: 'Chat',
  },
  {
    group_id: MESHCORE_BUILTIN_CONTACT_TYPE_REPEATER,
    typeKey: 'nodeListPanel.meshcoreTypeRepeater' as const,
    hw_model: 'Repeater',
  },
  {
    group_id: MESHCORE_BUILTIN_CONTACT_TYPE_ROOM,
    typeKey: 'nodeListPanel.meshcoreTypeRoom' as const,
    hw_model: 'Room',
  },
] as const;

function meshcoreContactTypeLabel(t: Translate, hw_model: string | undefined): string {
  if (hw_model === 'Chat') return t('nodeListPanel.meshcoreTypeChat');
  if (hw_model === 'Repeater') return t('nodeListPanel.meshcoreTypeRepeater');
  if (hw_model === 'Room') return t('nodeListPanel.meshcoreTypeRoom');
  if (hw_model === 'Sensor') return t('nodeListPanel.meshcoreTypeSensor');
  if (hw_model === 'None') return t('nodeListPanel.meshcoreTypeNone');
  if (hw_model === 'Unknown') return t('nodeListPanel.meshcoreTypeUnknown');
  return hw_model?.trim() || t('common.emDash');
}

/** Sort fields that do not apply when the Nodes table is in MeshCore (contacts) layout. */
const MESHCORE_INAPPLICABLE_SORT_FIELDS: ReadonlySet<SortField> = new Set([
  'short_name',
  'role',
  'via_mqtt',
  'voltage',
  'channel_utilization',
  'air_util_tx',
  'altitude',
  'redundancy',
]);

function SortIcon({
  field,
  sortField,
  sortAsc,
}: {
  field: SortField;
  sortField: SortField;
  sortAsc: boolean;
}) {
  return <SortIndicator direction={sortField === field ? (sortAsc ? 'asc' : 'desc') : null} />;
}

type NodeStatusFilter = 'all' | 'online' | 'stale' | 'offline';

type NodeRedundancyMap = ReturnType<typeof useDiagnosticsStore.getState>['nodeRedundancy'];
type PositionHistoryMap = ReturnType<typeof usePositionHistoryStore.getState>['history'];
type DiagnosticRowsList = ReturnType<typeof useDiagnosticsStore.getState>['diagnosticRows'];
const EMPTY_NODE_REDUNDANCY: NodeRedundancyMap = new Map();
const EMPTY_POSITION_HISTORY: PositionHistoryMap = new Map();
const EMPTY_DIAGNOSTIC_ROWS: DiagnosticRowsList = [];
const EMPTY_DM_PEER_INDEX = new Map<number, ChatDmPeerIndexEntry>();
const EMPTY_DB_DM_PEERS: ChatDmPeerDbRow[] = [];

interface NodeListCompareContext {
  listTab: NodeListTab;
  historyActivity: ReadonlyMap<number, ChatDmPeerIndexEntry>;
  myNodeNum: number;
  sortField: SortField;
  sortAsc: boolean;
  nodeRedundancy: NodeRedundancyMap;
}

const NODE_SORT_ACCESSORS: Record<
  SortField,
  (node: MeshNode, ctx: NodeListCompareContext) => number | string
> = {
  node_id: (n) => n.node_id,
  long_name: (n) => n.long_name || '',
  short_name: (n) => n.short_name || '',
  rssi: (n) => n.rssi ?? -999,
  snr: (n) => n.snr ?? -999,
  battery: (n) => n.battery || 0,
  last_heard: (n) => n.last_heard || 0,
  latitude: (n) => n.latitude || 0,
  longitude: (n) => n.longitude || 0,
  role: (n) => n.role ?? 999,
  hw_model: (n) => n.hw_model || '',
  hops_away: (n) => n.hops_away ?? 999,
  via_mqtt: (n) => (n.heard_via_mqtt_only ? 2 : n.via_mqtt ? 1 : 0),
  voltage: (n) => n.voltage ?? 0,
  channel_utilization: (n) => n.channel_utilization ?? 0,
  air_util_tx: (n) => n.air_util_tx ?? 0,
  altitude: (n) => n.altitude ?? 0,
  redundancy: (n, ctx) => ctx.nodeRedundancy.get(n.node_id)?.maxPaths ?? 1,
};

function compareNodeField(a: MeshNode, b: MeshNode, ctx: NodeListCompareContext): number {
  const aVal = NODE_SORT_ACCESSORS[ctx.sortField](a, ctx);
  const bVal = NODE_SORT_ACCESSORS[ctx.sortField](b, ctx);
  if (typeof aVal === 'number' && typeof bVal === 'number') return aVal - bVal;
  return String(aVal).localeCompare(String(bVal));
}

/** History tab sorts by last activity; self and favorites pin above the selected field. */
function compareNodeListRows(a: MeshNode, b: MeshNode, ctx: NodeListCompareContext): number {
  if (ctx.listTab === 'history') {
    const aTs = ctx.historyActivity.get(a.node_id)?.lastMessageAt ?? a.last_heard ?? 0;
    const bTs = ctx.historyActivity.get(b.node_id)?.lastMessageAt ?? b.last_heard ?? 0;
    if (aTs !== bTs) return ctx.sortAsc ? aTs - bTs : bTs - aTs;
  }
  if (a.node_id === ctx.myNodeNum) return -1;
  if (b.node_id === ctx.myNodeNum) return 1;
  const aFav = a.favorited ? 1 : 0;
  const bFav = b.favorited ? 1 : 0;
  if (aFav !== bFav) return bFav - aFav;
  const cmp = compareNodeField(a, b, ctx);
  return ctx.sortAsc ? cmp : -cmp;
}

function buildNodeListBase({
  nodes,
  dmPeerIndex,
  mode,
  listTab,
}: {
  nodes: Map<number, MeshNode>;
  dmPeerIndex: ReadonlyMap<number, ChatDmPeerIndexEntry>;
  mode: MeshProtocol;
  listTab: NodeListTab;
}): { list: MeshNode[]; historyActivity: Map<number, ChatDmPeerIndexEntry> } {
  const historyActivity = new Map<number, ChatDmPeerIndexEntry>();
  if (listTab !== 'history') return { list: Array.from(nodes.values()), historyActivity };
  const list: MeshNode[] = [];
  for (const [peerId, entry] of dmPeerIndex) {
    historyActivity.set(peerId, entry);
    const existing = nodes.get(peerId);
    list.push(
      existing
        ? { ...existing, last_heard: Math.max(existing.last_heard ?? 0, entry.lastMessageAt) }
        : stubDmHistoryNode(peerId, entry.lastMessageAt, mode),
    );
  }
  return { list, historyActivity };
}

function filterNodeListBySearch(
  list: MeshNode[],
  searchQuery: string,
  mode: MeshProtocol,
): MeshNode[] {
  const q = searchQuery.trim().toLowerCase();
  if (!q) return list;
  return list.filter(
    (n) =>
      n.long_name.toLowerCase().includes(q) ||
      n.short_name.toLowerCase().includes(q) ||
      n.hw_model?.toLowerCase().includes(q) ||
      (mode === 'meshtastic'
        ? meshtasticNodeIdMatchesHexQuery(n.node_id, q)
        : n.node_id.toString(16).includes(q.replace(/^!/, ''))),
  );
}

function filterNodeListByGroup({
  list,
  listTab,
  selectedGroupId,
  groupMemberIds,
  mode,
  myNodeNum,
}: {
  list: MeshNode[];
  listTab: NodeListTab;
  selectedGroupId: number | null | undefined;
  groupMemberIds: ReadonlySet<number> | undefined;
  mode: MeshProtocol;
  myNodeNum: number;
}): MeshNode[] {
  if (listTab !== 'all' || selectedGroupId == null) return list;
  if (mode === 'meshcore') {
    if (selectedGroupId < 0) {
      const typeFilter = BUILTIN_TYPE_FILTERS.find((f) => f.group_id === selectedGroupId);
      return typeFilter ? list.filter((n) => n.hw_model === typeFilter.hw_model) : list;
    }
    return groupMemberIds ? list.filter((n) => groupMemberIds.has(n.node_id)) : list;
  }
  if (mode === 'meshtastic') {
    if (selectedGroupId === MESHTASTIC_CONTACT_GROUP_BUILTIN_GPS) {
      return list.filter((n) => meshtasticContactGroupMatchesBuiltinGps(n, myNodeNum));
    }
    if (selectedGroupId === MESHTASTIC_CONTACT_GROUP_BUILTIN_RF_MQTT) {
      return list.filter((n) => meshtasticContactGroupMatchesBuiltinRfMqtt(n, myNodeNum));
    }
    if (selectedGroupId === MESHTASTIC_CONTACT_GROUP_BUILTIN_ROUTER) {
      return list.filter((n) => meshtasticContactGroupMatchesBuiltinRouter(n, myNodeNum));
    }
  }
  // Positive ids are user-managed contact groups for every protocol (incl. MeshCom).
  return selectedGroupId > 0 && groupMemberIds
    ? list.filter((n) => groupMemberIds.has(n.node_id))
    : list;
}

function filterNodeListByLocation({
  list,
  listTab,
  locationFilter,
  nodes,
  myNodeNum,
  ourPositionReference,
}: {
  list: MeshNode[];
  listTab: NodeListTab;
  locationFilter: LocationFilter;
  nodes: Map<number, MeshNode>;
  myNodeNum: number;
  ourPositionReference: OurPositionReference | null | undefined;
}): MeshNode[] {
  if (listTab !== 'all' || !locationFilter.enabled) return list;
  const homeNode = myNodeNum ? nodes.get(myNodeNum) : undefined;
  const homeCoords = homeCoordsForDistanceFilter(homeNode, ourPositionReference);
  if (!homeCoords) return list;
  const maxKm =
    locationFilter.unit === 'miles'
      ? locationFilter.maxDistance * 1.60934
      : locationFilter.maxDistance;
  return list.filter((n) => {
    if (n.node_id === myNodeNum) return true;
    // Nodes without GPS can't be distance-filtered — keep them visible
    if (n.latitude == null || n.longitude == null) return true;
    const d = haversineDistanceKm(homeCoords.lat, homeCoords.lon, n.latitude, n.longitude);
    return d <= maxKm;
  });
}

export interface NodeListPanelProps {
  nodes: Map<number, MeshNode>;
  myNodeNum: number;
  onNodeClick: (node: MeshNode) => void;
  mqttConnected?: boolean;
  radioConnected?: boolean;
  locationFilter: LocationFilter;
  onToggleFavorite: (nodeId: number, favorited: boolean) => void;
  mode?: MeshProtocol;
  groups?: ContactGroup[];
  selectedGroupId?: number | null;
  onGroupChange?: (id: number | null) => void;
  onManageGroups?: () => void;
  groupMemberIds?: Set<number>;
  onImportContacts?: () => Promise<ImportContactsResult>;
  /** MeshCore: scan contact QR (primary path; share QR already exists on node detail). */
  onImportContactFromQr?: (text: string) => Promise<MeshcoreQrImportResult>;
  /** When false, hide contact-group filter UI even if onManageGroups is set */
  contactGroupsEnabled?: boolean;
  /** MeshCore: show Refresh button on Contacts tab (paired with onRefreshContacts) */
  meshcoreShowRefreshControl?: boolean;
  onRefreshContacts?: () => Promise<void>;
  meshcoreShowPublicKeys?: boolean;
  meshcorePublicKeyHexByNodeId?: Map<number, string>;
  onShowOnMap?: (nodeId: number, lat: number, lon: number) => void;
  onOffloadContactsFromRadio?: OffloadContactsFromRadioFn;
  /** Node shown in the detail pane; its row is highlighted. */
  selectedNodeId?: number | null;
  /** When false (parked after visit), skip heavy DM-peer derivation. */
  active?: boolean;
}

function NodeListPanel({
  nodes,
  myNodeNum,
  onNodeClick,
  mqttConnected = false,
  radioConnected = false,
  locationFilter,
  onToggleFavorite,
  mode = 'meshtastic',
  groups,
  selectedGroupId,
  onGroupChange,
  onManageGroups,
  groupMemberIds,
  onImportContacts,
  onImportContactFromQr,
  contactGroupsEnabled = true,
  meshcoreShowRefreshControl = false,
  onRefreshContacts,
  meshcoreShowPublicKeys = false,
  meshcorePublicKeyHexByNodeId,
  onShowOnMap,
  onOffloadContactsFromRadio,
  selectedNodeId = null,
  active = true,
}: NodeListPanelProps) {
  const { addToast } = useToast();
  const { t } = useTranslation();
  const iconTrigger = useIconTrigger();
  const capabilities = useRadioProvider(mode);
  const { nodeStaleThresholdMs, nodeOfflineThresholdMs } = capabilities;
  /** Compact Contacts columns (MeshCore / MeshCom) — not Meshtastic Nodes layout. */
  const contactsLayout = capabilities.nodeListTabUsesContactsLabel;
  /** Meshtastic-only: hashed callsign / pubkey-derived ids must not show as `!xxxxxxxx`. */
  const showNodeHexIdColumn = capabilities.showsNodeNumHexId && !contactsLayout;
  const coordinateFormat = useCoordFormatStore((s) => s.coordinateFormat);
  const botSenders = useBotSendersStore((s) => s.senders[mode]);
  const positionHistory = usePositionHistoryStore((s) =>
    active ? s.history : EMPTY_POSITION_HISTORY,
  );
  const diagnosticRows = useDiagnosticsStore((s) =>
    active ? s.diagnosticRows : EMPTY_DIAGNOSTIC_ROWS,
  );
  const protocolDiagnosticRows = useMemo(
    () => filterDiagnosticRowsForProtocol(diagnosticRows, mode),
    [diagnosticRows, mode],
  );
  const ignoreMqttEnabled = useDiagnosticsStore((s) => s.ignoreMqttEnabled);
  const nodeRedundancy = useDiagnosticsStore((s) =>
    active ? s.nodeRedundancy : EMPTY_NODE_REDUNDANCY,
  );
  const ourPositionReference = useDiagnosticsStore((s) => s.ourPositionReference);
  const [listTab, setListTab] = useState<NodeListTab>('all');
  const dmPeersScopeKey = `${mode}:${myNodeNum}`;
  const [dbDmPeersState, setDbDmPeersState] = useState<{
    scopeKey: string;
    rows: ChatDmPeerDbRow[];
  }>(() => ({ scopeKey: dmPeersScopeKey, rows: EMPTY_DB_DM_PEERS }));
  // Only merge cached DB rows that belong to the current protocol + radio so reusing the
  // LoRa list across MT -> RN -> MC never leaks another protocol's peers while loading.
  const dbDmPeers =
    dbDmPeersState.scopeKey === dmPeersScopeKey ? dbDmPeersState.rows : EMPTY_DB_DM_PEERS;
  const [sortField, setSortField] = useState<SortField>('last_heard');
  const [sortAsc, setSortAsc] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<NodeStatusFilter>('all');
  const [importLoading, setImportLoading] = useState(false);
  const [refreshLoading, setRefreshLoading] = useState(false);
  const [dbNodeCount, setDbNodeCount] = useState<number | null>(null);
  const [loadOlderLoading, setLoadOlderLoading] = useState(false);
  /**
   * Session sticky DM peers seen in the live in-memory window. Avoids dropping History
   * entries after MAX_IN_MEMORY eviction without re-querying SQLite on every insert.
   */
  const sessionDmPeersRef = useRef<Map<number, ChatDmPeerDbRow>>(new Map());

  useEffect(() => {
    const id = window.setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
    }, 250);
    return () => {
      window.clearTimeout(id);
    };
  }, [searchQuery]);

  const identityId = getIdentityIdForProtocol(mode) ?? getOfflineIdentityIdForProtocol(mode);
  const identityMessages = useMessages(identityId);
  const dbHydrationRevision = useDbHydrationRevision();
  const supportsStagedNodeHydrate = mode === 'meshtastic' || mode === 'meshcore';

  useEffect(() => {
    if (!active || !supportsStagedNodeHydrate || listTab !== 'all') {
      setDbNodeCount(null);
      return;
    }
    let cancelled = false;
    void window.electronAPI.db
      .countNodeListRows(mode, identityId)
      .then((count) => {
        if (!cancelled && typeof count === 'number' && Number.isFinite(count)) {
          setDbNodeCount(count);
        }
      })
      .catch((e: unknown) => {
        console.debug('[NodeListPanel] countNodeListRows failed ' + errLikeToLogString(e));
      });
    return () => {
      cancelled = true;
    };
  }, [
    active,
    supportsStagedNodeHydrate,
    listTab,
    mode,
    identityId,
    nodes.size,
    dbHydrationRevision,
  ]);
  const ownNodeIdSet = useMemo(() => new Set([myNodeNum >>> 0]), [myNodeNum]);
  const meshcoreExcludedDmPeerIds = useMemo(() => {
    if (mode !== 'meshcore') return null;
    const excludedIds = new Set<number>();
    for (const [peerId, node] of nodes) {
      if (isMeshcoreDmExcludedHwModel(node.hw_model) || isMeshcoreLocalTerminalNode(node)) {
        excludedIds.add(peerId);
      }
    }
    return excludedIds;
  }, [mode, nodes]);
  const excludeDmPeer = useCallback(
    (peer: number) => meshcoreExcludedDmPeerIds?.has(peer) === true,
    [meshcoreExcludedDmPeerIds],
  );
  const chatUnreadDmOptions = useMemo(
    () => (mode === 'meshcore' ? { excludeDmPeer } : undefined),
    [excludeDmPeer, mode],
  );

  useEffect(() => {
    sessionDmPeersRef.current = new Map();
  }, [mode, myNodeNum]);

  const dmPeersLoadedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const scopeKey = `${mode}:${myNodeNum}`;
    const key = `${scopeKey}:${dbHydrationRevision}`;
    // Skip re-fetching when parking (active true -> false) if this identity already loaded,
    // while still refreshing on initial mount and whenever the panel becomes active so DMs
    // persisted & evicted from memory while parked appear in History.
    if (!active && dmPeersLoadedKeyRef.current === key) return;
    dmPeersLoadedKeyRef.current = key;
    let cancelled = false;
    void (async () => {
      try {
        const rows =
          mode === 'meshcore'
            ? await window.electronAPI.db.listMeshcoreDmPeers(myNodeNum)
            : mode === 'meshtastic'
              ? await window.electronAPI.db.listMeshtasticDmPeers(myNodeNum)
              : [];
        if (!cancelled) {
          const next = Array.isArray(rows) ? rows : [];
          setDbDmPeersState((prev) =>
            prev.scopeKey === scopeKey && prev.rows.length === 0 && next.length === 0
              ? prev
              : { scopeKey, rows: next },
          );
        }
      } catch (e) {
        console.warn('mcL0488 [NodeListPanel] listDmPeers ' + errLikeToLogString(e));
        if (!cancelled) {
          setDbDmPeersState((prev) =>
            prev.scopeKey === scopeKey && prev.rows.length === 0
              ? prev
              : { scopeKey, rows: EMPTY_DB_DM_PEERS },
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [active, mode, myNodeNum, dbHydrationRevision]);

  // MeshCom has no SQLite DM-peer IPC; keep recording live DM peers into sessionDmPeersRef
  // while parked so messages evicted from the in-memory window remain in History on return.
  useEffect(() => {
    if (active || mode !== 'meshcom' || identityMessages.length === 0) return;
    const fromMemory = buildChatDmPeerIndex(
      messageRecordsToChatMessages(identityMessages),
      ownNodeIdSet,
      mode,
    );
    for (const [peerId, entry] of fromMemory) {
      const prev = sessionDmPeersRef.current.get(peerId);
      if (!prev || entry.lastMessageAt > prev.last_message_at) {
        sessionDmPeersRef.current.set(peerId, {
          node_id: peerId,
          last_message_at: entry.lastMessageAt,
        });
      }
    }
  }, [active, identityMessages, mode, ownNodeIdSet]);

  const parkedDmPeerIndex = useMemo(
    () =>
      buildParkedChatDmPeerIndex(
        dbDmPeers,
        [...sessionDmPeersRef.current.values()],
        meshcoreExcludedDmPeerIds ?? undefined,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- active: resnapshot session peers when the tab parks
    [active, dbDmPeers, meshcoreExcludedDmPeerIds],
  );

  const activeDmPeerIndex = useMemo(() => {
    if (!active) return EMPTY_DM_PEER_INDEX;
    const chatMessages = messageRecordsToChatMessages(identityMessages);
    const fromMemory = buildChatDmPeerIndex(chatMessages, ownNodeIdSet, mode, chatUnreadDmOptions);
    for (const [peerId, entry] of fromMemory) {
      const prev = sessionDmPeersRef.current.get(peerId);
      if (!prev || entry.lastMessageAt > prev.last_message_at) {
        sessionDmPeersRef.current.set(peerId, {
          node_id: peerId,
          last_message_at: entry.lastMessageAt,
        });
      }
    }
    const merged = mergeChatDmPeerDbRows(
      mergeChatDmPeerDbRows(fromMemory, [...sessionDmPeersRef.current.values()]),
      dbDmPeers,
    );
    if (mode !== 'meshcore' || !meshcoreExcludedDmPeerIds) return merged;
    // Drop Room/Repeater peers even if SQLite still has DM-shaped rows.
    for (const peer of [...merged.keys()]) {
      if (meshcoreExcludedDmPeerIds.has(peer)) merged.delete(peer);
    }
    return merged;
  }, [
    active,
    chatUnreadDmOptions,
    dbDmPeers,
    identityMessages,
    meshcoreExcludedDmPeerIds,
    mode,
    ownNodeIdSet,
  ]);

  const dmPeerIndex = active ? activeDmPeerIndex : parkedDmPeerIndex;
  const {
    contactCount,
    loading: offloadLoading,
    offloadProgress,
    cancelOffload,
    offloadAndReconcile,
    summary,
  } = useMeshcoreContactCapacity({ enabled: active && mode === 'meshcore' });

  useEffect(() => {
    if (contactsLayout && MESHCORE_INAPPLICABLE_SORT_FIELDS.has(sortField)) {
      setSortField('last_heard');
      setSortAsc(false);
    }
  }, [contactsLayout, sortField]);
  const handleRefreshContacts = async () => {
    if (!onRefreshContacts) return;
    setRefreshLoading(true);
    try {
      await onRefreshContacts();
      addToast(t('nodeListPanel.contactsRefreshed'), 'success');
    } catch (e) {
      console.warn('mcL0489 [NodeListPanel] refresh failed:', e instanceof Error ? e.message : e);
      addToast(
        t('nodeListPanel.refreshFailed', { message: e instanceof Error ? e.message : String(e) }),
        'error',
      );
    } finally {
      setRefreshLoading(false);
    }
  };

  const handleImport = async () => {
    if (!onImportContacts) return;
    setImportLoading(true);
    try {
      const result = await onImportContacts();
      if (result.imported === 0 && result.skipped === 0 && result.errors.length === 0) return;
      const msg =
        result.errors.length > 0
          ? t('nodeListPanel.importResultError', {
              imported: result.imported,
              skipped: result.skipped,
              errors: result.errors.slice(0, 3).join('; '),
            })
          : result.skipped > 0
            ? t('nodeListPanel.importResultSuccessWithSkipped', {
                count: result.imported,
                skipped: result.skipped,
              })
            : t('nodeListPanel.importResultSuccess', { count: result.imported });
      addToast(msg, result.errors.length > 0 ? 'error' : 'success');
    } catch (e) {
      console.warn('mcL0490 [NodeListPanel] import failed:', e instanceof Error ? e.message : e);
      addToast(
        t('nodeListPanel.importFailed', { message: e instanceof Error ? e.message : String(e) }),
        'error',
      );
    } finally {
      setImportLoading(false);
    }
  };

  const handleOffloadContacts = async () => {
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
        'mcL0491 [NodeListPanel] offload contacts failed:',
        e instanceof Error ? e.message : e,
      );
      addToast(t('radioPanel.failedOffloadContacts'), 'error');
    }
  };

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortAsc(!sortAsc);
    } else {
      setSortField(field);
      setSortAsc(field === 'long_name' || field === 'short_name' || field === 'hw_model'); // text asc, numbers desc
    }
  };

  const baseNodeList = useMemo(() => {
    const { list, historyActivity } = buildNodeListBase({ nodes, dmPeerIndex, mode, listTab });
    let filtered = filterNodeListBySearch(list, debouncedSearchQuery, mode);
    filtered = filterNodeListByGroup({
      list: filtered,
      listTab,
      selectedGroupId,
      groupMemberIds,
      mode,
      myNodeNum,
    });
    if (listTab === 'all' && locationFilter.hideMqttOnly) {
      filtered = filtered.filter((n) => !n.heard_via_mqtt_only);
    }
    filtered = filterNodeListByLocation({
      list: filtered,
      listTab,
      locationFilter,
      nodes,
      myNodeNum,
      ourPositionReference,
    });
    const sortCtx: NodeListCompareContext = {
      listTab,
      historyActivity,
      myNodeNum,
      sortField,
      sortAsc,
      nodeRedundancy,
    };
    filtered.sort((a, b) => compareNodeListRows(a, b, sortCtx));
    return filtered;
  }, [
    dmPeerIndex,
    listTab,
    nodes,
    sortField,
    sortAsc,
    debouncedSearchQuery,
    myNodeNum,
    locationFilter,
    nodeRedundancy,
    mode,
    selectedGroupId,
    groupMemberIds,
    ourPositionReference,
  ]);

  // Status depends on elapsed time, so the counts and the filter follow a once-a-minute clock
  // as well as node data; otherwise a quiet node stays "online" until something else changes.
  const statusClockMs = useNowMs();
  const statusNowMs = statusClockMs > 0 ? statusClockMs : undefined;

  const statusCounts = useMemo(() => {
    const counts = { online: 0, stale: 0, offline: 0 };
    for (const n of baseNodeList) {
      counts[
        getNodeStatus(n.last_heard, nodeStaleThresholdMs, nodeOfflineThresholdMs, statusNowMs)
      ] += 1;
    }
    return counts;
  }, [baseNodeList, nodeStaleThresholdMs, nodeOfflineThresholdMs, statusNowMs]);

  const nodeList = useMemo(
    () =>
      statusFilter === 'all'
        ? baseNodeList
        : baseNodeList.filter(
            (n) =>
              getNodeStatus(
                n.last_heard,
                nodeStaleThresholdMs,
                nodeOfflineThresholdMs,
                statusNowMs,
              ) === statusFilter,
          ),
    [baseNodeList, statusFilter, nodeStaleThresholdMs, nodeOfflineThresholdMs, statusNowMs],
  );

  const nodeTableScrollRef = useRef<HTMLDivElement>(null);
  const nodeTableColSpan = (contactsLayout ? 11 : 19) - (coordinateFormat === 'mgrs' ? 1 : 0);
  const shouldVirtualizeNodeRows = nodeList.length > 100;
  useEffect(() => {
    if (!active) return;
    setDebugSnapshotUiContext({ virtualizingNodeList: shouldVirtualizeNodeRows });
  }, [active, shouldVirtualizeNodeRows]);
  const nodeRowVirtualizer = useVirtualizer({
    count: nodeList.length,
    getScrollElement: () => nodeTableScrollRef.current,
    estimateSize: () => 44,
    overscan: 10,
    enabled: shouldVirtualizeNodeRows,
  });
  const virtualNodeRows = nodeRowVirtualizer.getVirtualItems();
  // Never fall back to mounting the full list while virtualizing (would hang on large meshes).
  const rowsForRender = shouldVirtualizeNodeRows
    ? virtualNodeRows
    : nodeList.map((node, index) => ({
        index,
        start: index * 44,
        end: (index + 1) * 44,
        size: 44,
        key: node.node_id,
        lane: 0 as const,
      }));

  const filterStatus = useMemo(() => {
    if (listTab === 'history' || !locationFilter.enabled) return null;
    const homeNode = myNodeNum ? nodes.get(myNodeNum) : undefined;
    const homeCoords = homeCoordsForDistanceFilter(homeNode, ourPositionReference);
    if (!homeCoords) return 'no-gps';
    // Count only distance rejections (same predicate as the list), before type/group filters,
    // so nearby nodes excluded only by type contribute zero.
    const maxKm =
      locationFilter.unit === 'miles'
        ? locationFilter.maxDistance * 1.60934
        : locationFilter.maxDistance;
    const hidden = Array.from(nodes.values()).filter((n) => {
      if (n.node_id === myNodeNum) return false;
      if (n.latitude == null || n.longitude == null) return false;
      const d = haversineDistanceKm(homeCoords.lat, homeCoords.lon, n.latitude, n.longitude);
      return d > maxKm;
    }).length;
    return { hidden };
  }, [listTab, locationFilter, myNodeNum, nodes, ourPositionReference]);
  const totalNodeCount = listTab === 'history' ? dmPeerIndex.size : nodes.size;
  const visibleNodeCount = nodeList.length;
  const headerCountLabel =
    visibleNodeCount === totalNodeCount
      ? `${visibleNodeCount}`
      : `${visibleNodeCount} of ${totalNodeCount}`;
  const showPartialHydrateNote =
    supportsStagedNodeHydrate &&
    listTab === 'all' &&
    dbNodeCount != null &&
    dbNodeCount > nodes.size &&
    dbNodeCount > IDENTITY_HYDRATION_INITIAL_NODE_LIMIT;

  const handleLoadOlderNodes = useCallback(async () => {
    if (!identityId || loadOlderLoading) return;
    setLoadOlderLoading(true);
    try {
      await hydrateIdentityStoresFromDb(mode, identityId, {
        nodesMode: 'upsert',
        messages: false,
        nodeHydrationLimit: IDENTITY_HYDRATION_NODE_LIMIT_MAX,
      });
    } catch (e: unknown) {
      console.debug('[NodeListPanel] load older nodes failed ' + errLikeToLogString(e));
      addToast(t('nodeListPanel.loadOlderNodesFailed'), 'error');
    } finally {
      setLoadOlderLoading(false);
    }
  }, [addToast, identityId, loadOlderLoading, mode, t]);

  function formatTime(ts: number): string {
    return formatRelativeOrIsoDate(ts, t, normalizeLastHeardMs);
  }

  const exportJson = () => {
    const payload = nodesToExportRows(nodeList, {
      protocol: mode,
      staleThresholdMs: nodeStaleThresholdMs,
      offlineThresholdMs: nodeOfflineThresholdMs,
    });
    const blob = new Blob(
      [
        JSON.stringify(
          {
            format: TOPOLOGY_EXPORT_FORMAT,
            version: EXPORT_FORMAT_VERSION,
            exportedAt: new Date().toISOString(),
            nodes: payload,
          },
          null,
          2,
        ),
      ],
      {
        type: 'application/json',
      },
    );
    downloadBlob(blob, `mesh-topology-${new Date().toISOString().slice(0, 10)}.json`);
  };
  const exportCsv = () => {
    const csv = nodesToCsv(
      nodesToExportRows(nodeList, {
        protocol: mode,
        staleThresholdMs: nodeStaleThresholdMs,
        offlineThresholdMs: nodeOfflineThresholdMs,
      }),
    );
    downloadBlob(
      new Blob([csv], { type: 'text/csv' }),
      `mesh-topology-${new Date().toISOString().slice(0, 10)}.csv`,
    );
  };
  // The heading stays the same in All and History, so the view control beside it never moves. The
  // count changes with every filter, so it sits after the control.
  const listHeading =
    mode === 'meshcore'
      ? t('nodeListPanel.headingContacts')
      : t('nodeListPanel.headingNodeDatabase');
  const smallSpinner = (
    <span
      aria-hidden
      className="inline-block h-3 w-3 animate-spin rounded-full border border-current border-t-transparent"
    />
  );

  return (
    <ListWithInsights
      detailPaneOpen={selectedNodeId != null}
      insights={
        <NodeListInsights nodes={baseNodeList} statusCounts={statusCounts} nowMs={statusNowMs} />
      }
      list={
        <div data-panel-anchor="Nodes" className="flex h-full min-h-0 flex-col gap-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 className="text-ink-200 text-base font-semibold">{listHeading}</h2>
            <SegmentedControl
              aria-label={t('nodeListPanel.listViewAria')}
              value={listTab}
              onChange={setListTab}
              options={[
                { value: 'all', label: t('nodeListPanel.tabAll') },
                { value: 'history', label: t('nodeListPanel.tabHistory') },
              ]}
            />
            <span data-list-count="" className="text-muted font-mono text-sm">
              ({headerCountLabel})
            </span>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <ListInsightsToggle />
              <DocsSiteLink href={panelDocsUrl('nodes', mode)} />
              {mode === 'meshcore' && meshcoreShowRefreshControl && onRefreshContacts ? (
                <Button
                  size="sm"
                  onClick={() => {
                    void handleRefreshContacts();
                  }}
                  disabled={refreshLoading}
                  data-setting-anchor="nodes.contacts.refresh"
                  aria-label={t('nodeListPanel.refreshContacts')}
                  icon={
                    refreshLoading ? (
                      smallSpinner
                    ) : (
                      <RefreshCw aria-hidden className={ICON_SM_PLUS} size={14} />
                    )
                  }
                >
                  {t('nodeListPanel.buttonRefresh')}
                </Button>
              ) : null}
              {(mode === 'meshcore' || mode === 'meshcom') && onImportContacts ? (
                <Button
                  size="sm"
                  onClick={handleImport}
                  data-setting-anchor="nodes.contacts.import"
                  disabled={importLoading}
                  icon={
                    importLoading ? (
                      smallSpinner
                    ) : (
                      <Upload aria-hidden className={ICON_SM_PLUS} size={14} />
                    )
                  }
                >
                  {t('nodeListPanel.buttonImportContacts')}
                </Button>
              ) : null}
              {capabilities.hasContactImportExport && onImportContactFromQr ? (
                <ScanQrDisclosure
                  triggerStyle="toolbar"
                  anchorId="nodes.contacts.scanQr"
                  label={t('qrIngest.scanContactQr')}
                  triggerAriaLabel={t('qrIngest.scanContactQrAria')}
                  onDecoded={async (text) => {
                    const result = await onImportContactFromQr(text);
                    if (result.kind === 'channel' && result.channel) {
                      requestOpenSetting({ slot: 'Radio', id: 'radio.channels.meshcoreScan' });
                      const outcome = await offerMeshcoreChannelQr(result.channel);
                      if (outcome === 'alreadyPending') {
                        addToast(t('qrIngest.meshcoreChannelAlreadyPending'), 'info');
                        return;
                      }
                      if (outcome === 'rejected') {
                        addToast(t('qrIngest.meshcoreChannelImportFailed'), 'error');
                        return;
                      }
                      if (outcome === 'deferred') {
                        addToast(t('qrIngest.meshcoreChannelPending'), 'info');
                      }
                      return;
                    }
                    addToast(
                      t(asAppTranslationKey(result.toastKey)),
                      result.ok ? 'success' : 'error',
                    );
                  }}
                />
              ) : null}
              <LabeledMenuButton
                size="sm"
                label={t('nodeListPanel.buttonExport')}
                icon={<Download aria-hidden className={ICON_SM_PLUS} size={14} />}
                menuLabel={t('nodeListPanel.exportMenuLabel')}
                entries={[
                  { id: 'json', label: t('nodeListPanel.buttonExportJson'), onSelect: exportJson },
                  { id: 'csv', label: t('nodeListPanel.buttonExportCsv'), onSelect: exportCsv },
                ]}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div
              data-setting-anchor="nodes.filters.searchContacts"
              className="relative w-full max-w-[18rem] min-w-[10rem] flex-1"
            >
              <Search
                aria-hidden
                className={`${ICON_MD} text-muted pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2`}
                size={16}
              />
              <input
                type="search"
                data-setting-anchor="nodes.filters.searchNodes"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                }}
                placeholder={
                  mode === 'meshcore'
                    ? t('nodeListPanel.searchContactsPlaceholder')
                    : t('nodeListPanel.searchNodesPlaceholder')
                }
                aria-label={
                  mode === 'meshcore'
                    ? t('nodeListPanel.searchContactsAria')
                    : t('nodeListPanel.searchNodesAria')
                }
                className={`${INPUT_CLASS} pl-8`}
              />
            </div>
            <SegmentedControl
              aria-label={t('nodeListPanel.statusFilterAria')}
              value={statusFilter}
              onChange={setStatusFilter}
              options={[
                {
                  value: 'all',
                  label: t('nodeListPanel.statusFilterAll'),
                  count: baseNodeList.length,
                },
                {
                  value: 'online',
                  label: t('nodeListPanel.statusOnline'),
                  count: statusCounts.online,
                  dot: 'ok',
                },
                {
                  value: 'stale',
                  label: t('nodeListPanel.statusStale'),
                  count: statusCounts.stale,
                  dot: 'idle',
                },
                {
                  value: 'offline',
                  label: t('nodeListPanel.statusOffline'),
                  count: statusCounts.offline,
                  dot: 'off',
                },
              ]}
            />
            {listTab === 'all' && contactGroupsEnabled && onManageGroups && (
              <div className="flex min-w-[12rem] items-center gap-1.5">
                <select
                  data-setting-anchor="nodes.filters.contactGroup"
                  value={selectedGroupId ?? ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    onGroupChange?.(val === '' ? null : Number(val));
                  }}
                  aria-label={t('nodeListPanel.filterByContactGroup')}
                  className={SELECT_CLASS}
                >
                  <option value="">
                    {mode === 'meshcore' || mode === 'meshcom'
                      ? t('nodeListPanel.filterOptionAllContacts')
                      : t('nodeListPanel.filterOptionAllNodes')}
                  </option>
                  {mode === 'meshcore'
                    ? BUILTIN_TYPE_FILTERS.map((f) => (
                        <option key={f.group_id} value={f.group_id}>
                          {t('nodeListPanel.filterTypePrefix', { label: t(f.typeKey) })}
                        </option>
                      ))
                    : mode === 'meshtastic'
                      ? MESHTASTIC_BUILTIN_CONTACT_GROUP_FILTERS.map((f) => (
                          <option key={f.group_id} value={f.group_id}>
                            {f.label}
                          </option>
                        ))
                      : null}
                  {groups?.map((g) => (
                    <option key={g.group_id} value={g.group_id}>
                      {t('nodeListPanel.filterGroupPrefix', {
                        name: g.name,
                        count: g.member_count,
                      })}
                    </option>
                  ))}
                </select>
                <IconButton
                  onClick={onManageGroups}
                  data-setting-anchor="nodes.filters.manageGroups"
                  aria-label={t('nodeListPanel.manageContactGroups')}
                  title={t('nodeListPanel.manageGroups')}
                  icon={<Settings aria-hidden className={ICON_MD} size={16} />}
                />
              </div>
            )}
          </div>
          {mode === 'meshcore' && (
            <p className="text-muted max-w-2xl text-xs">
              {t('nodeListPanel.meshcoreImportedHint')}
            </p>
          )}
          {mode === 'meshcore' && summary.isWarning && (
            <div
              className={`shrink-0 ${summary.isCritical ? NOTICE_CLASS.error : NOTICE_CLASS.warn}`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {t('nodeDetailModal.radioCapacityTitle', {
                    current: contactCount ?? '?',
                    max: summary.max,
                  })}
                </span>
                {contactCount !== null && contactCount > 0 ? (
                  offloadLoading ? (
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
                      <Button size="sm" onClick={cancelOffload} aria-label={t('common.cancel')}>
                        {t('common.cancel')}
                      </Button>
                    </div>
                  ) : (
                    <Button
                      size="sm"
                      onClick={() => {
                        void handleOffloadContacts();
                      }}
                      aria-label={t('radioPanel.offloadContacts')}
                      data-setting-anchor="nodes.contacts.offload"
                    >
                      {t('radioPanel.offloadContacts')}
                    </Button>
                  )
                ) : null}
              </div>
            </div>
          )}

          {/* Distance filter status */}
          {filterStatus === 'no-gps' && (
            <div className={`shrink-0 ${NOTICE_CLASS.warn}`}>
              {t('nodeListPanel.distanceFilterNoGpsBanner')}
            </div>
          )}
          {filterStatus !== null && filterStatus !== 'no-gps' && filterStatus.hidden > 0 && (
            <div className={`shrink-0 ${NOTICE_CLASS.info}`}>
              {t('nodeListPanel.distanceFilterActiveBanner', {
                count: filterStatus.hidden,
                maxDistance: locationFilter.maxDistance,
                unit:
                  locationFilter.unit === 'miles'
                    ? t('appPanel.distanceUnitMiles')
                    : t('appPanel.distanceUnitKm'),
              })}
            </div>
          )}
          {showPartialHydrateNote && dbNodeCount != null ? (
            <div className={`flex shrink-0 flex-wrap items-center gap-2 ${NOTICE_CLASS.info}`}>
              <span>
                {t('nodeListPanel.partialHydrateBanner', {
                  loaded: nodes.size,
                  total: dbNodeCount,
                })}
              </span>
              <Button
                size="sm"
                onClick={() => {
                  void handleLoadOlderNodes();
                }}
                disabled={loadOlderLoading}
                data-setting-anchor="nodes.hydrate.loadOlder"
                aria-label={t('nodeListPanel.loadOlderNodes')}
                icon={
                  loadOlderLoading ? (
                    smallSpinner
                  ) : (
                    <Download aria-hidden className={ICON_SM_PLUS} size={14} />
                  )
                }
              >
                {t('nodeListPanel.buttonLoadOlderNodes')}
              </Button>
            </div>
          ) : null}

          <div
            ref={nodeTableScrollRef}
            className="bg-deep-black border-ink-800 min-h-0 min-w-0 flex-1 overflow-auto rounded-xl border"
          >
            <table
              style={{ minWidth: contactsLayout ? '1000px' : '1600px' }}
              className="text-sm whitespace-nowrap"
            >
              <caption className="sr-only">{t('nodeListPanel.tableCaptionMeshNodes')}</caption>
              <thead>
                <tr className="bg-deep-black text-muted border-ink-800 sticky top-0 z-10 border-b text-left text-xs whitespace-nowrap">
                  <th scope="col" className="w-16 px-3 py-2">
                    {t('nodeListPanel.columnHealth')}
                  </th>
                  <th
                    scope="col"
                    className="w-8 px-2 py-2"
                    title={t('nodeListPanel.favoritesColumn')}
                  >
                    <span className="sr-only">{t('nodeListPanel.columnFavorite')}</span>
                    <Star
                      aria-hidden
                      size={14}
                      className={`${ICON_SM_PLUS} ${contactsLayout ? 'text-ink-400' : 'text-muted'}`}
                    />
                  </th>
                  {showNodeHexIdColumn && (
                    <th
                      scope="col"
                      aria-sort={
                        sortField === 'node_id' ? (sortAsc ? 'ascending' : 'descending') : 'none'
                      }
                      className="hover:text-ink-200 cursor-pointer px-3 py-2 transition-colors select-none"
                      onClick={() => {
                        handleSort('node_id');
                      }}
                    >
                      {t('nodeListPanel.columnId')}{' '}
                      <SortIcon field="node_id" sortField={sortField} sortAsc={sortAsc} />
                    </th>
                  )}
                  <th
                    scope="col"
                    aria-sort={
                      sortField === 'long_name' ? (sortAsc ? 'ascending' : 'descending') : 'none'
                    }
                    className="hover:text-ink-200 cursor-pointer px-3 py-2 transition-colors select-none"
                    onClick={() => {
                      handleSort('long_name');
                    }}
                  >
                    {t('nodeListPanel.columnLongName')}{' '}
                    <SortIcon field="long_name" sortField={sortField} sortAsc={sortAsc} />
                  </th>
                  {!contactsLayout && (
                    <th
                      scope="col"
                      aria-sort={
                        sortField === 'short_name' ? (sortAsc ? 'ascending' : 'descending') : 'none'
                      }
                      className="hover:text-ink-200 cursor-pointer px-3 py-2 transition-colors select-none"
                      onClick={() => {
                        handleSort('short_name');
                      }}
                    >
                      {t('nodeListPanel.columnShort')}{' '}
                      <SortIcon field="short_name" sortField={sortField} sortAsc={sortAsc} />
                    </th>
                  )}
                  <th
                    scope="col"
                    aria-sort={
                      sortField === 'last_heard' ? (sortAsc ? 'ascending' : 'descending') : 'none'
                    }
                    className="hover:text-ink-200 cursor-pointer px-3 py-2 transition-colors select-none"
                    onClick={() => {
                      handleSort('last_heard');
                    }}
                  >
                    {t('nodeListPanel.columnLastHeard')}{' '}
                    <SortIcon field="last_heard" sortField={sortField} sortAsc={sortAsc} />
                  </th>
                  {contactsLayout ? (
                    <th
                      scope="col"
                      aria-sort={
                        sortField === 'hw_model' ? (sortAsc ? 'ascending' : 'descending') : 'none'
                      }
                      className="hover:text-ink-200 cursor-pointer px-3 py-2 transition-colors select-none"
                      onClick={() => {
                        handleSort('hw_model');
                      }}
                      title={
                        mode === 'meshcom'
                          ? t('nodeListPanel.meshcomHardwareType')
                          : t('nodeListPanel.meshcoreContactType')
                      }
                    >
                      {t('nodeListPanel.columnType')}{' '}
                      <SortIcon field="hw_model" sortField={sortField} sortAsc={sortAsc} />
                    </th>
                  ) : (
                    <th
                      scope="col"
                      aria-sort={
                        sortField === 'role' ? (sortAsc ? 'ascending' : 'descending') : 'none'
                      }
                      className="hover:text-ink-200 cursor-pointer px-3 py-2 transition-colors select-none"
                      onClick={() => {
                        handleSort('role');
                      }}
                    >
                      {t('nodeListPanel.columnRole')}{' '}
                      <SortIcon field="role" sortField={sortField} sortAsc={sortAsc} />
                    </th>
                  )}
                  <th
                    scope="col"
                    aria-sort={
                      sortField === 'hops_away' ? (sortAsc ? 'ascending' : 'descending') : 'none'
                    }
                    className="hover:text-ink-200 cursor-pointer px-3 py-2 text-right transition-colors select-none"
                    onClick={() => {
                      handleSort('hops_away');
                    }}
                  >
                    {t('nodeListPanel.columnHops')}{' '}
                    <SortIcon field="hops_away" sortField={sortField} sortAsc={sortAsc} />
                  </th>
                  {!contactsLayout && (
                    <th
                      scope="col"
                      aria-sort={
                        sortField === 'via_mqtt' ? (sortAsc ? 'ascending' : 'descending') : 'none'
                      }
                      className="hover:text-ink-200 cursor-pointer px-3 py-2 text-center transition-colors select-none"
                      onClick={() => {
                        handleSort('via_mqtt');
                      }}
                    >
                      {t('nodeListPanel.columnMqtt')}{' '}
                      <SortIcon field="via_mqtt" sortField={sortField} sortAsc={sortAsc} />
                    </th>
                  )}
                  <th
                    scope="col"
                    aria-sort={
                      sortField === 'latitude' ? (sortAsc ? 'ascending' : 'descending') : 'none'
                    }
                    className="hover:text-ink-200 cursor-pointer px-3 py-2 text-right transition-colors select-none"
                    onClick={() => {
                      handleSort('latitude');
                    }}
                  >
                    {coordinateFormat === 'mgrs'
                      ? t('nodeListPanel.columnMgrs')
                      : t('nodeListPanel.columnLat')}{' '}
                    <SortIcon field="latitude" sortField={sortField} sortAsc={sortAsc} />
                  </th>
                  {coordinateFormat !== 'mgrs' && (
                    <th
                      scope="col"
                      aria-sort={
                        sortField === 'longitude' ? (sortAsc ? 'ascending' : 'descending') : 'none'
                      }
                      className="hover:text-ink-200 cursor-pointer px-3 py-2 text-right transition-colors select-none"
                      onClick={() => {
                        handleSort('longitude');
                      }}
                    >
                      {t('nodeListPanel.columnLon')}{' '}
                      <SortIcon field="longitude" sortField={sortField} sortAsc={sortAsc} />
                    </th>
                  )}
                  <th
                    scope="col"
                    aria-sort={
                      sortField === 'rssi' ? (sortAsc ? 'ascending' : 'descending') : 'none'
                    }
                    className="hover:text-ink-200 cursor-pointer px-3 py-2 text-right transition-colors select-none"
                    onClick={() => {
                      handleSort('rssi');
                    }}
                  >
                    {t('nodeListPanel.columnSignal')}{' '}
                    <SortIcon field="rssi" sortField={sortField} sortAsc={sortAsc} />
                  </th>
                  <th
                    scope="col"
                    aria-sort={
                      sortField === 'snr' ? (sortAsc ? 'ascending' : 'descending') : 'none'
                    }
                    className="hover:text-ink-200 cursor-pointer px-3 py-2 text-right transition-colors select-none"
                    onClick={() => {
                      handleSort('snr');
                    }}
                    title={t('nodeListPanel.snrTooltip')}
                  >
                    {t('nodeListPanel.columnSnr')}{' '}
                    <SortIcon field="snr" sortField={sortField} sortAsc={sortAsc} />
                  </th>
                  <th
                    scope="col"
                    aria-sort={
                      sortField === 'battery' ? (sortAsc ? 'ascending' : 'descending') : 'none'
                    }
                    className="hover:text-ink-200 cursor-pointer px-3 py-2 text-right transition-colors select-none"
                    onClick={() => {
                      handleSort('battery');
                    }}
                  >
                    {t('nodeListPanel.columnBattery')}{' '}
                    <SortIcon field="battery" sortField={sortField} sortAsc={sortAsc} />
                  </th>
                  {!contactsLayout && (
                    <>
                      <th
                        scope="col"
                        aria-sort={
                          sortField === 'voltage' ? (sortAsc ? 'ascending' : 'descending') : 'none'
                        }
                        className="hover:text-ink-200 cursor-pointer px-3 py-2 text-right transition-colors select-none"
                        onClick={() => {
                          handleSort('voltage');
                        }}
                      >
                        {t('nodeListPanel.columnVoltage')}{' '}
                        <SortIcon field="voltage" sortField={sortField} sortAsc={sortAsc} />
                      </th>
                      <th
                        scope="col"
                        aria-sort={
                          sortField === 'channel_utilization'
                            ? sortAsc
                              ? 'ascending'
                              : 'descending'
                            : 'none'
                        }
                        className="hover:text-ink-200 cursor-pointer px-3 py-2 text-right transition-colors select-none"
                        onClick={() => {
                          handleSort('channel_utilization');
                        }}
                      >
                        {t('nodeListPanel.columnChUtil')}{' '}
                        <SortIcon
                          field="channel_utilization"
                          sortField={sortField}
                          sortAsc={sortAsc}
                        />
                      </th>
                      <th
                        scope="col"
                        aria-sort={
                          sortField === 'air_util_tx'
                            ? sortAsc
                              ? 'ascending'
                              : 'descending'
                            : 'none'
                        }
                        className="hover:text-ink-200 cursor-pointer px-3 py-2 text-right transition-colors select-none"
                        onClick={() => {
                          handleSort('air_util_tx');
                        }}
                      >
                        {t('nodeListPanel.columnAirTx')}{' '}
                        <SortIcon field="air_util_tx" sortField={sortField} sortAsc={sortAsc} />
                      </th>
                      <th
                        scope="col"
                        aria-sort={
                          sortField === 'altitude' ? (sortAsc ? 'ascending' : 'descending') : 'none'
                        }
                        className="hover:text-ink-200 cursor-pointer px-3 py-2 text-right transition-colors select-none"
                        onClick={() => {
                          handleSort('altitude');
                        }}
                      >
                        {t('nodeListPanel.columnAlt')}{' '}
                        <SortIcon field="altitude" sortField={sortField} sortAsc={sortAsc} />
                      </th>
                      <th
                        scope="col"
                        aria-sort={
                          sortField === 'redundancy'
                            ? sortAsc
                              ? 'ascending'
                              : 'descending'
                            : 'none'
                        }
                        className="hover:text-ink-200 cursor-pointer px-3 py-2 text-right transition-colors select-none"
                        onClick={() => {
                          handleSort('redundancy');
                        }}
                        title={t('nodeListPanel.echoesTooltip')}
                      >
                        {t('nodeListPanel.columnRedund')}{' '}
                        <SortIcon field="redundancy" sortField={sortField} sortAsc={sortAsc} />
                      </th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody className="divide-ink-800 divide-y">
                {shouldVirtualizeNodeRows &&
                virtualNodeRows.length > 0 &&
                virtualNodeRows[0].start > 0 ? (
                  <tr>
                    <td
                      colSpan={nodeTableColSpan}
                      style={{ height: virtualNodeRows[0].start, padding: 0, border: 0 }}
                    />
                  </tr>
                ) : null}
                {nodeList.length === 0 ? (
                  <tr>
                    <td colSpan={nodeTableColSpan} className="text-muted py-8 text-center">
                      {searchQuery
                        ? t('nodeListPanel.emptyNoSearchMatches')
                        : listTab === 'history'
                          ? t('nodeListPanel.emptyHistory')
                          : t('nodeListPanel.emptyNoNodesYet')}
                    </td>
                  </tr>
                ) : shouldVirtualizeNodeRows && virtualNodeRows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={nodeTableColSpan}
                      style={{
                        height: nodeRowVirtualizer.getTotalSize() || nodeList.length * 44,
                        padding: 0,
                        border: 0,
                      }}
                    />
                  </tr>
                ) : (
                  <>
                    {rowsForRender.map((virtualRow) => {
                      const node = nodeList[virtualRow.index];
                      if (!node) return null;
                      const isSelf = node.node_id === myNodeNum;
                      const status = getNodeStatus(
                        node.last_heard,
                        nodeStaleThresholdMs,
                        nodeOfflineThresholdMs,
                      );
                      const health = nodeHealthScore(node);
                      const healthTier = nodeHealthTier(health.total);
                      const isMqttOnlyDimmed = ignoreMqttEnabled && !!node.heard_via_mqtt_only;
                      const isSelected = node.node_id === selectedNodeId;

                      return (
                        <tr
                          key={node.node_id}
                          data-index={shouldVirtualizeNodeRows ? virtualRow.index : undefined}
                          ref={
                            shouldVirtualizeNodeRows ? nodeRowVirtualizer.measureElement : undefined
                          }
                          onClick={() => {
                            onNodeClick(node);
                          }}
                          data-selected={isSelected ? 'true' : undefined}
                          className={`cursor-pointer transition-colors ${
                            isSelected
                              ? 'bg-sidebar-active-bg'
                              : isSelf
                                ? 'bg-brand-green/5 hover:bg-sidebar-active-bg/60'
                                : 'hover:bg-sidebar-active-bg/60'
                          }`}
                        >
                          {/* Status indicator */}
                          <td className="px-3 py-2">
                            <div className="flex items-center gap-1">
                              <span
                                className="inline-flex"
                                title={
                                  status === 'online'
                                    ? t('nodeListPanel.statusOnline')
                                    : status === 'stale'
                                      ? t('nodeListPanel.statusStale')
                                      : t('nodeListPanel.statusOffline')
                                }
                              >
                                <StatusDot
                                  tone={
                                    status === 'online' ? 'ok' : status === 'stale' ? 'idle' : 'off'
                                  }
                                  label={
                                    status === 'online'
                                      ? t('nodeListPanel.statusOnline')
                                      : status === 'stale'
                                        ? t('nodeListPanel.statusStale')
                                        : t('nodeListPanel.statusOffline')
                                  }
                                />
                              </span>
                              <span
                                className={`text-3xs rounded px-1 leading-tight font-semibold ${
                                  healthTier === 'good'
                                    ? 'bg-green-900/60 text-green-400'
                                    : healthTier === 'warn'
                                      ? 'bg-orange-900/60 text-orange-400'
                                      : 'bg-red-900/60 text-red-400'
                                }`}
                                title={t('nodeListPanel.healthTooltip', {
                                  total: health.total,
                                  signal: health.signal,
                                  recency: health.recency,
                                  load: health.load,
                                  battery: health.battery,
                                })}
                                aria-label={t('nodeListPanel.healthAriaLabel', {
                                  total: health.total,
                                })}
                              >
                                {health.total}
                              </span>
                            </div>
                          </td>
                          {/* Favorite toggle */}
                          <td
                            className="px-2 py-2"
                            onClick={(e) => {
                              e.stopPropagation();
                            }}
                          >
                            {!isSelf && (
                              <button
                                type="button"
                                onClick={() => {
                                  onToggleFavorite(node.node_id, !node.favorited);
                                }}
                                aria-label={
                                  node.favorited
                                    ? t('nodeListPanel.removeFromFavorites')
                                    : t('nodeListPanel.addToFavorites')
                                }
                                aria-pressed={node.favorited}
                                title={
                                  node.favorited
                                    ? t('nodeListPanel.removeFromFavorites')
                                    : t('nodeListPanel.addToFavorites')
                                }
                              >
                                <Star
                                  aria-hidden
                                  size={16}
                                  className={`${ICON_MD} ${
                                    node.favorited
                                      ? 'fill-current text-yellow-400'
                                      : contactsLayout
                                        ? 'text-ink-400 hover:text-yellow-400'
                                        : 'text-muted hover:text-yellow-400'
                                  }`}
                                />
                              </button>
                            )}
                          </td>
                          {showNodeHexIdColumn && (
                            <td className="text-muted px-3 py-2 font-mono text-xs">
                              {formatMeshtasticNodeId(node.node_id)}
                            </td>
                          )}
                          <td
                            className={`px-3 py-2 ${isSelf ? 'text-bright-green font-medium' : 'text-ink-200'} ${isMqttOnlyDimmed ? 'line-through' : ''}`}
                          >
                            <div className="flex min-w-0 flex-col gap-0.5">
                              <span className="inline-flex min-w-0 items-center gap-1">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onNodeClick(node);
                                  }}
                                  aria-current={isSelected ? 'true' : undefined}
                                  className={`focus-visible:outline-brand-green rounded text-left hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 ${
                                    contactsLayout ? 'break-words whitespace-normal' : 'truncate'
                                  }`}
                                >
                                  {mode === 'meshcore'
                                    ? meshcoreContactDisplayName(node.node_id, node.long_name)
                                    : node.long_name || '-'}
                                </button>
                                {isSelf && (
                                  <span
                                    className="bg-brand-green/12 text-bright-green text-label shrink-0 rounded px-1.5 py-px font-medium"
                                    title={t('nodeListPanel.yourNodeTooltip')}
                                  >
                                    {t('nodeListPanel.youBadge')}
                                  </span>
                                )}
                                {!isSelf && botSenders.has(node.node_id) && <BotBadge />}
                                {mode === 'meshcore' &&
                                  meshcorePublicKeyHexByNodeId?.has(node.node_id) && (
                                    <span
                                      role="img"
                                      className="text-muted shrink-0"
                                      aria-label={t('nodeListPanel.hasPublicKeyTitle')}
                                      title={t('nodeListPanel.hasPublicKeyTitle')}
                                    >
                                      <KeyRound aria-hidden className={ICON_SM_PLUS} size={14} />
                                    </span>
                                  )}
                                {!isSelf &&
                                  (() => {
                                    const routingRow = getRoutingRowForNode(
                                      protocolDiagnosticRows,
                                      node.node_id,
                                    );
                                    if (!routingRow) return null;
                                    const routingDesc = translateRoutingRowDescription(
                                      t,
                                      routingRow,
                                    );
                                    return (
                                      <span role="img" title={routingDesc} aria-label={routingDesc}>
                                        <TriangleAlert
                                          aria-hidden
                                          className={`h-4 w-4 shrink-0 ${
                                            routingRow.severity === 'error'
                                              ? 'text-red-400'
                                              : routingRow.severity === 'info'
                                                ? 'text-indigo-400'
                                                : 'text-orange-400'
                                          }`}
                                          trigger={iconTrigger}
                                          size={16}
                                        />
                                      </span>
                                    );
                                  })()}
                              </span>
                              {mode === 'meshcore' &&
                                meshcoreShowPublicKeys &&
                                meshcorePublicKeyHexByNodeId?.get(node.node_id) && (
                                  <span className="text-muted text-2xs font-mono break-all whitespace-normal">
                                    {meshcorePublicKeyHexByNodeId.get(node.node_id)}
                                  </span>
                                )}
                            </div>
                          </td>
                          {!contactsLayout && (
                            <td
                              className={`text-ink-300 px-3 py-2 ${isMqttOnlyDimmed ? 'line-through' : ''}`}
                            >
                              {node.short_name || '-'}
                            </td>
                          )}
                          <td className="text-muted px-3 py-2">{formatTime(node.last_heard)}</td>
                          <td className="px-3 py-2 text-xs">
                            {contactsLayout ? (
                              mode === 'meshcore' &&
                              (node.hw_model === 'Repeater' || node.hw_model === 'Room') ? (
                                <span className="text-ink-300 inline-flex items-center gap-1">
                                  <svg
                                    className="h-3.5 w-3.5"
                                    fill="currentColor"
                                    viewBox="0 0 24 24"
                                  >
                                    <path d={getNodeTypeIcon(node.hw_model) ?? ''} />
                                  </svg>
                                  {meshcoreContactTypeLabel(t, node.hw_model)}
                                </span>
                              ) : node.hw_model === 'Chat' ? (
                                <span className="text-ink-300 inline-flex items-center gap-1">
                                  <User
                                    aria-hidden
                                    className="h-3.5 w-3.5"
                                    trigger={iconTrigger}
                                    size={14}
                                  />
                                  {mode === 'meshcore'
                                    ? meshcoreContactTypeLabel(t, node.hw_model)
                                    : node.hw_model || '—'}
                                </span>
                              ) : (
                                <span className="text-ink-300">
                                  {mode === 'meshcore'
                                    ? meshcoreContactTypeLabel(t, node.hw_model)
                                    : node.hw_model || '—'}
                                </span>
                              )
                            ) : node.hw_model === 'Chat' ? (
                              <span className="text-ink-400 inline-flex items-center gap-1 text-xs">
                                <User
                                  aria-hidden
                                  className="h-3.5 w-3.5"
                                  trigger={iconTrigger}
                                  size={14}
                                />
                                {meshcoreContactTypeLabel(t, node.hw_model)}
                              </span>
                            ) : (
                              <RoleDisplay role={node.role} />
                            )}
                          </td>
                          <td
                            className={`px-3 py-2 text-right text-xs ${(isSelf && (node.hops_away ?? 0)) === 0 ? 'text-bright-green' : 'text-ink-300'}`}
                          >
                            {node.heard_via_mqtt_only ? (
                              <span className="text-muted">—</span>
                            ) : (
                              (node.hops_away ?? (isSelf ? 0 : '-'))
                            )}
                          </td>
                          {!contactsLayout && (
                            <td className="text-ink-300 px-3 py-2 text-xs">
                              <div className="flex justify-center">
                                {(() => {
                                  const pathBadge = resolveMeshtasticPathBadge({
                                    node,
                                    isSelf,
                                    mqttConnected,
                                    radioConnected,
                                  });
                                  if (pathBadge === 'mqttOnly') {
                                    const title = node.heard_via_mqtt_only
                                      ? t('nodeListPanel.mqttHeardOnlyTooltip')
                                      : isSelf
                                        ? t('nodeListPanel.mqttConnectedTooltip')
                                        : t('nodeListPanel.mqttHeardOnlyTooltip');
                                    return (
                                      <MeshtasticMqttOnlyPathIcons
                                        title={title}
                                        ariaLabel={title}
                                      />
                                    );
                                  }
                                  if (pathBadge === 'hybrid') {
                                    const labels = meshtasticHybridPathLabels(
                                      t,
                                      isMeshtasticSelfHybridPath(
                                        isSelf,
                                        mqttConnected,
                                        radioConnected,
                                      ),
                                    );
                                    return (
                                      <MeshtasticHybridPathIcons
                                        title={labels.title}
                                        ariaLabel={labels.ariaLabel}
                                      />
                                    );
                                  }
                                  return '-';
                                })()}
                              </div>
                            </td>
                          )}
                          {(() => {
                            const mapPosition = resolveNodeMapPosition(
                              node,
                              latestPositionHistoryPoint(positionHistory.get(node.node_id)),
                            );
                            const { latCell, lonCell } = formatCoordColumns(
                              mapPosition?.lat ?? node.latitude,
                              mapPosition?.lon ?? node.longitude,
                              coordinateFormat,
                            );
                            const canShowOnMap = onShowOnMap != null && mapPosition != null;
                            return (
                              <>
                                <td className="text-muted px-3 py-2 text-right font-mono text-xs">
                                  <span className="inline-flex items-center justify-end gap-1">
                                    {latCell}
                                    {canShowOnMap && (
                                      <button
                                        type="button"
                                        className="text-brand-green hover:text-bright-green rounded p-0.5 transition-colors"
                                        aria-label={t('nodeListPanel.showOnMap')}
                                        title={t('nodeListPanel.showOnMap')}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          if (mapPosition) {
                                            onShowOnMap(
                                              node.node_id,
                                              mapPosition.lat,
                                              mapPosition.lon,
                                            );
                                          }
                                        }}
                                      >
                                        <MapPin aria-hidden className="h-3.5 w-3.5" />
                                      </button>
                                    )}
                                  </span>
                                </td>
                                {coordinateFormat !== 'mgrs' && (
                                  <td className="text-muted px-3 py-2 text-right font-mono text-xs">
                                    {lonCell}
                                  </td>
                                )}
                              </>
                            );
                          })()}
                          <td className="px-3 py-2 text-right">
                            <div className="flex justify-end">
                              {node.heard_via_mqtt_only ? (
                                <span className="text-muted text-xs">—</span>
                              ) : isSelf || snrMeaningfulForNodeDiagnostics(node, capabilities) ? (
                                <SignalBars rssi={node.rssi} isSelf={isSelf} />
                              ) : (
                                <span
                                  className="text-muted text-xs"
                                  title={t('nodeListPanel.signalBarsTooltip')}
                                >
                                  —
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="text-muted px-3 py-2 text-right font-mono text-xs">
                            {node.heard_via_mqtt_only
                              ? '—'
                              : isSelf || snrMeaningfulForNodeDiagnostics(node, capabilities)
                                ? node.snr != null && node.snr !== 0
                                  ? `${node.snr.toFixed(1)} dB`
                                  : '—'
                                : '—'}
                          </td>
                          <td className="px-3 py-2 text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              {node.battery > 0 && (
                                <div className="bg-secondary-dark h-1.5 w-10 overflow-hidden rounded-full">
                                  <div
                                    className={`h-full rounded-full ${
                                      node.battery > 50
                                        ? 'bg-brand-green'
                                        : node.battery > 20
                                          ? 'bg-orange-500'
                                          : 'bg-red-500'
                                    }`}
                                    style={{
                                      width: `${Math.min(node.battery, 100)}%`,
                                    }}
                                  />
                                </div>
                              )}
                              <span
                                className={
                                  node.battery > 50
                                    ? 'text-bright-green'
                                    : node.battery > 20
                                      ? 'text-orange-400'
                                      : node.battery > 0
                                        ? 'text-red-400'
                                        : 'text-muted'
                                }
                              >
                                {node.battery > 0 ? `${node.battery}%` : '-'}
                              </span>
                            </div>
                          </td>
                          {!contactsLayout && (
                            <>
                              <td className="text-ink-300 px-3 py-2 text-right text-xs">
                                {node.voltage != null ? `${node.voltage.toFixed(2)} V` : '-'}
                              </td>
                              <td className="text-ink-300 px-3 py-2 text-right text-xs">
                                {node.channel_utilization != null
                                  ? `${node.channel_utilization.toFixed(1)}%`
                                  : '-'}
                              </td>
                              <td className="text-ink-300 px-3 py-2 text-right text-xs">
                                {node.air_util_tx != null ? `${node.air_util_tx.toFixed(1)}%` : '-'}
                              </td>
                              <td className="text-ink-300 px-3 py-2 text-right text-xs">
                                {node.altitude != null && node.altitude !== 0
                                  ? `${node.altitude} m`
                                  : '-'}
                              </td>
                              {(() => {
                                const red = nodeRedundancy.get(node.node_id);
                                const echoes = red ? red.maxPaths - 1 : 0;
                                return (
                                  <td
                                    className={`px-3 py-2 text-right font-mono text-xs ${
                                      echoes >= 3
                                        ? 'text-lime-400'
                                        : echoes > 0
                                          ? 'text-ink-300'
                                          : 'text-muted'
                                    }`}
                                    title={
                                      red
                                        ? t('nodeListPanel.echoesConnectionHealthTooltip', {
                                            score: red.score,
                                          })
                                        : undefined
                                    }
                                  >
                                    {echoes > 0 ? `+${echoes}` : '-'}
                                  </td>
                                );
                              })()}
                            </>
                          )}
                        </tr>
                      );
                    })}
                    {shouldVirtualizeNodeRows && virtualNodeRows.length > 0 ? (
                      <tr>
                        <td
                          colSpan={nodeTableColSpan}
                          style={{
                            height:
                              nodeRowVirtualizer.getTotalSize() -
                              (virtualNodeRows[virtualNodeRows.length - 1]?.end ?? 0),
                            padding: 0,
                            border: 0,
                          }}
                        />
                      </tr>
                    ) : null}
                  </>
                )}
              </tbody>
            </table>
          </div>
        </div>
      }
    />
  );
}

export default memo(NodeListPanel);
