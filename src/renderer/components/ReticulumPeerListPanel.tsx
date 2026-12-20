/* eslint-disable react-hooks/incompatible-library -- TanStack Virtual useVirtualizer; same as NodeListPanel */
import { useVirtualizer } from '@tanstack/react-virtual';
import { Check, MessageCircle, RefreshCw, Search, Star } from 'lucide-react-motion';
import {
  memo,
  type ReactNode,
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { formatRelativeOrIsoDate } from '@/renderer/lib/formatRelativeOrIsoDate';
import { ICON_MD, ICON_SM_PLUS } from '@/renderer/lib/icons/iconClass';
import { getIdentityIdForProtocol } from '@/renderer/lib/identityByProtocol';
import { normalizeLastHeardMs } from '@/renderer/lib/nodeStatus';
import { getOfflineIdentityIdForProtocol } from '@/renderer/lib/offlineProtocolIdentities';
import {
  classifyReticulumVia,
  formatReticulumViaBadgeLabel,
} from '@/renderer/lib/reticulum/classifyReticulumVia';
import { collectReticulumOutboundDestStatsFromRecords } from '@/renderer/lib/reticulum/collectReticulumChatOutboundDestStats';
import {
  normalizeReticulumNodeId,
  registerReticulumDestinationHash,
  reticulumHashToNodeId,
} from '@/renderer/lib/reticulum/destHash';
import {
  isReticulumTelephonyOnlyDestination,
  resolveReticulumChatLxmfDestination,
} from '@/renderer/lib/reticulum/resolveReticulumChatLxmfDest';
import {
  isReticulumPeerHeardViaTcpHub,
  resolveReticulumStaleChatDest,
} from '@/renderer/lib/reticulum/resolveReticulumStaleChatDest';
import { parseReticulumDestinationInput } from '@/renderer/lib/reticulum/reticulumDestinationInput';
import { subscribeReticulumDestinationVerificationChanged } from '@/renderer/lib/reticulum/reticulumDestinationVerificationEvents';
import {
  refreshReticulumPeerRouteFromPaths,
  RETICULUM_PATH_RETRY_MS,
  RETICULUM_PATH_SETTLE_MS,
} from '@/renderer/lib/reticulum/reticulumPathMedium';
import {
  filterPreparedReticulumPeerRows,
  type PreparedReticulumPeerRow,
  prepareReticulumPeerRows,
  RETICULUM_PEER_ROW_HEIGHT_PX,
  RETICULUM_PEER_VIRTUALIZE_THRESHOLD,
  reticulumPeerLastActivityMs,
  type ReticulumPeerSortDir,
  type ReticulumPeerSortKey,
  sortPreparedReticulumPeerRows,
} from '@/renderer/lib/reticulum/reticulumPeerListRows';
import {
  formatReticulumPeerPathToast,
  formatReticulumPeerProbeToast,
  isReticulumSidecarRunning,
  probeReticulumPeer,
  requestReticulumPeerPath,
} from '@/renderer/lib/reticulum/reticulumSidecarReads';
import { isReticulumStaleAlternateDismissed } from '@/renderer/lib/reticulum/reticulumStaleAlternateDismiss';
import { RETICULUM_DM_HEADER_ACTION_CLASS } from '@/renderer/lib/reticulumDmHeaderActions';
import type { Translate } from '@/renderer/lib/translateTypes';
import type { ReticulumContact, ReticulumPeer } from '@/shared/reticulum-types';

import type { ContactGroup } from '../../shared/electron-api.types';
import type { MeshNode } from '../lib/types';
import { useMessageStore } from '../stores/messageStore';
import { useNomadNetworkStore } from '../stores/nomadNetworkStore';
import { useReticulumIdentityActivityStore } from '../stores/reticulumIdentityActivityStore';
import {
  refreshReticulumPeersFromSidecar,
  resolveReticulumPeerLabel,
  type ReticulumPeerAppearance,
  useReticulumPeerStore,
} from '../stores/reticulumPeerStore';
import { ListInsightsToggle } from './charts/ListInsightsToggle';
import { ListWithInsights } from './charts/ListWithInsights';
import { PeerHopsInsights } from './charts/PeerHopsInsights';
import { ReticulumGameChallengeButton } from './reticulum/ReticulumGameChallengeButton';
import { ReticulumPeerPathsDetail } from './reticulum/ReticulumPeerPathsDetail';
import {
  canOfferReticulumTransfer,
  useReticulumPeerTransferMenu,
} from './reticulum/ReticulumPeerTransferMenu';
import { ReticulumVoiceCallButton } from './reticulum/ReticulumVoiceCallButton';
import { ReticulumProfileIconSlot } from './ReticulumProfileIcon';
import { useToast } from './Toast';
import { Button } from './ui/Button';
import { INPUT_CLASS, SELECT_CLASS } from './ui/formClasses';
import { SegmentedControl } from './ui/SegmentedControl';
import { SortIndicator } from './ui/SortIndicator';

type PeerListTab = 'peers' | 'history' | 'contacts' | 'favorites';
type SortKey = ReticulumPeerSortKey;
type SortDir = ReticulumPeerSortDir;

export interface ReticulumPeerListPanelProps {
  isConnected: boolean;
  onPeerClick: (hash: string) => void;
  /** Peer shown in the detail pane; its row is highlighted. */
  selectedPeerHash?: string | null;
  onSendMessage: (nodeNum: number) => void;
  /** Forced live path-table dump (`?refresh=1`). Used by the Refresh button. */
  onRefresh?: () => Promise<void>;
  /** Soft/cached peers refresh. Used on connect when the store is still empty. */
  onSoftRefresh?: () => Promise<void>;
  onToggleFavorite?: (nodeId: number, favorited: boolean) => Promise<void>;
  /** Canonical LXMF contacts from identity-scoped nodeStore (NodeListPanel adapter). */
  contactNodes?: Map<number, MeshNode>;
  groups?: ContactGroup[];
  selectedGroupId?: number | null;
  onGroupChange?: (groupId: number | null) => void;
  onManageGroups?: () => void;
  groupMemberIds?: Set<number>;
  contactGroupsEnabled?: boolean;
  /** LXST voice Call button on each peer row. */
  hasLxstVoice?: boolean;
  /** LRGP games Challenge button on each peer row. */
  hasLrgpGames?: boolean;
  /** False when kept mounted off-tab or off-protocol; pauses store subscriptions and sorting. */
  isActive?: boolean;
}

const EMPTY_CONTACTS_MAP = new Map<string, ReticulumContact>();
const EMPTY_APPEARANCES_MAP = new Map<string, ReticulumPeerAppearance>();
const EMPTY_NOMAD_NODES_MAP: ReturnType<typeof useNomadNetworkStore.getState>['nodes'] = new Map();

function peerHashToNodeNum(hash: string): number {
  const nodeId = reticulumHashToNodeId(hash);
  registerReticulumDestinationHash(nodeId, hash);
  return nodeId;
}

/**
 * Hop count plus the medium of the active path.
 *
 * RNS keeps one active path per destination, so a TCP route can silently shadow a
 * direct RF one. Showing the medium here makes that visible without opening the
 * peer detail modal, which is the only other place ranked path slots are rendered.
 */
function PeerHopsCell({ peer, t }: { peer: ReticulumPeer; t: Translate }) {
  const iface = peer.interface?.trim();
  const via = iface ? classifyReticulumVia(iface) : null;
  return (
    <span className="inline-flex items-center gap-1">
      <span>{peer.hops ?? '—'}</span>
      {via != null && peer.hops != null ? (
        <span
          className="text-muted text-2xs bg-ink-700/60 rounded px-1 py-0.5 font-medium"
          title={t('peerListPanel.pathMediumTitle', { medium: formatReticulumViaBadgeLabel(via) })}
        >
          {formatReticulumViaBadgeLabel(via)}
        </span>
      ) : null}
    </span>
  );
}

interface PeerTableRowProps {
  prepared: PreparedReticulumPeerRow;
  activeTab: PeerListTab;
  busy: boolean;
  contacted: boolean;
  verified: boolean;
  iconName?: string | null;
  iconColor?: string | null;
  displayLabel: string;
  /** Shown in the detail pane beside the list. */
  selected: boolean;
  formatPeerActivity: (peer: ReticulumPeer) => string;
  onPeerClick: (hash: string) => void;
  onToggleFavorite: (peer: ReticulumPeer) => void;
  renderActionButtons: (peer: ReticulumPeer, busy: boolean) => ReactNode;
  renderDiagnosticButtons: (peer: ReticulumPeer, busy: boolean) => ReactNode;
  /** Contacts/favorites only; opens the rncp transfer menu for this peer. */
  transferMenuEnabled: boolean;
  onOpenTransferMenu: (anchor: HTMLElement, peer: ReticulumPeer) => void;
  t: Translate;
}

/** One peers/history/contacts/favorites table row, including Actions and Diagnostics cells. */
const PeerTableRow = memo(function PeerTableRow({
  prepared,
  activeTab,
  busy,
  contacted,
  verified,
  iconName,
  iconColor,
  displayLabel,
  selected,
  formatPeerActivity,
  onPeerClick,
  onToggleFavorite,
  renderActionButtons,
  renderDiagnosticButtons,
  transferMenuEnabled,
  onOpenTransferMenu,
  t,
}: PeerTableRowProps) {
  const peer = prepared.peer;
  const telephonyOnly = isReticulumTelephonyOnlyDestination(peer.destination_hash);
  return (
    <tr
      data-selected={selected ? 'true' : undefined}
      className={`border-ink-800 cursor-pointer border-b ${
        selected ? 'bg-sidebar-active-bg' : 'hover:bg-sidebar-active-bg/60'
      }`}
      onClick={() => {
        onPeerClick(peer.destination_hash);
      }}
      onContextMenu={
        transferMenuEnabled
          ? (e) => {
              e.preventDefault();
              // Anchor at the name cell so the menu appears where the user right-clicked.
              const anchor = e.currentTarget.querySelector('button') ?? e.currentTarget;
              onOpenTransferMenu(anchor, peer);
            }
          : undefined
      }
    >
      <td className="max-w-[10rem] truncate py-2 pr-2 pl-2 font-mono" title={peer.destination_hash}>
        <span className="inline-flex items-center gap-1.5">
          <ReticulumProfileIconSlot
            iconName={iconName}
            iconColor={iconColor}
            size={14}
            destinationHash={peer.destination_hash}
          />
          <button
            type="button"
            className="focus-visible:outline-brand-green truncate rounded text-left hover:underline focus-visible:outline-2 focus-visible:outline-offset-2"
            aria-current={selected ? 'true' : undefined}
            onClick={(e) => {
              e.stopPropagation();
              onPeerClick(peer.destination_hash);
            }}
            onKeyDown={
              transferMenuEnabled
                ? (e) => {
                    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
                      e.preventDefault();
                      e.stopPropagation();
                      onOpenTransferMenu(e.currentTarget, peer);
                    }
                  }
                : undefined
            }
          >
            {displayLabel}
          </button>
          {telephonyOnly ? (
            <span
              className="rounded-badge text-2xs shrink-0 bg-cyan-500/15 px-1 py-0.5 font-medium text-cyan-300"
              title={t('peerListPanel.voiceAspectTitle')}
            >
              {t('peerListPanel.voiceAspectBadge')}
            </span>
          ) : null}
          {isReticulumPeerHeardViaTcpHub(peer.interface) ? (
            <span
              className="text-2xs shrink-0 rounded bg-sky-900/50 px-1 py-0.5 font-medium text-sky-300"
              title={t('peerListPanel.heardViaTcpHubTitle', {
                interface: peer.interface?.trim() || '—',
              })}
            >
              {t('peerListPanel.heardViaTcpHub')}
            </span>
          ) : null}
          {verified ? (
            <Check
              className="text-bright-green h-3.5 w-3.5 shrink-0"
              aria-label={t('peerDetailModal.verifiedRowAria')}
            />
          ) : null}
        </span>
      </td>
      {activeTab === 'peers' ? (
        <>
          <td className="py-2 pr-2">
            <span
              className={
                contacted
                  ? 'bg-brand-green/12 text-bright-green text-2xs rounded px-1.5 py-0.5 font-medium'
                  : 'text-muted text-2xs'
              }
            >
              {contacted ? t('peerListPanel.contactYes') : t('peerListPanel.contactNo')}
            </span>
          </td>
          <td className="py-2 pr-2">
            <PeerHopsCell peer={peer} t={t} />
          </td>
          <td className="py-2 pr-2 whitespace-nowrap" title={formatPeerActivity(peer)}>
            {formatPeerActivity(peer)}
          </td>
          <td className="hidden max-w-[8rem] truncate py-2 pr-2 sm:table-cell">
            {peer.interface ?? '—'}
          </td>
        </>
      ) : (
        <>
          <td className="py-2 pr-2 whitespace-nowrap" title={formatPeerActivity(peer)}>
            {formatPeerActivity(peer)}
          </td>
          <td className="py-2 pr-2">
            <PeerHopsCell peer={peer} t={t} />
          </td>
          <td className="py-2 pr-2">
            <button
              type="button"
              className={peer.favorited ? 'text-yellow-400' : 'text-muted'}
              aria-label={t('peerListPanel.toggleFavorite')}
              onClick={(e) => {
                e.stopPropagation();
                onToggleFavorite(peer);
              }}
            >
              <Star className="h-4 w-4" fill={peer.favorited ? 'currentColor' : 'none'} />
            </button>
          </td>
        </>
      )}
      <td className="py-2 pr-2 whitespace-nowrap">{renderActionButtons(peer, busy)}</td>
      <td className="py-2 pr-2 whitespace-nowrap">{renderDiagnosticButtons(peer, busy)}</td>
    </tr>
  );
});

function buildSourcePeerRows(
  activeTab: PeerListTab,
  peers: Map<string, ReticulumPeer>,
  contacts: Map<string, ReticulumPeer>,
  history: Map<string, ReticulumPeer>,
  selectedGroupId: number | null,
  groupMemberIds: Set<number> | undefined,
): ReticulumPeer[] {
  if (activeTab === 'favorites') {
    const all = new Map<string, ReticulumPeer>();
    for (const peer of peers.values()) {
      if (peer.favorited) all.set(peer.destination_hash, peer);
    }
    for (const contact of contacts.values()) {
      if (contact.favorited) all.set(contact.destination_hash, contact);
    }
    for (const row of history.values()) {
      if (row.favorited) all.set(row.destination_hash, row);
    }
    return [...all.values()];
  }
  if (activeTab === 'history') {
    return [...history.values()];
  }
  if (activeTab === 'contacts') {
    let rows = [...contacts.values()];
    if (selectedGroupId != null && groupMemberIds != null) {
      rows = rows.filter((c) => groupMemberIds.has(reticulumHashToNodeId(c.destination_hash)));
    }
    return rows;
  }
  return [...peers.values()];
}

function ReticulumPeerListPanel({
  isConnected,
  onPeerClick,
  selectedPeerHash = null,
  onSendMessage,
  onRefresh,
  onSoftRefresh,
  onToggleFavorite,
  contactNodes,
  groups = [],
  selectedGroupId = null,
  onGroupChange,
  onManageGroups,
  groupMemberIds,
  contactGroupsEnabled = false,
  hasLxstVoice = false,
  hasLrgpGames = false,
  isActive = true,
}: ReticulumPeerListPanelProps) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  // Gate high-churn store subscriptions while parked off-tab / off-protocol so background
  // announces do not re-render a hidden peer list.
  useReticulumIdentityActivityStore((s) => (isActive ? s.byDestination : null));
  const peersRevision = useReticulumPeerStore((s) => (isActive ? s.peersRevision : -1));
  const peersSize = useReticulumPeerStore((s) => (isActive ? s.peers.size : 0));
  const contacts = useReticulumPeerStore((s) => (isActive ? s.contacts : EMPTY_CONTACTS_MAP));
  const history = useReticulumPeerStore((s) => (isActive ? s.history : EMPTY_CONTACTS_MAP));
  const peerAppearanceByHash = useReticulumPeerStore((s) =>
    isActive ? s.peerAppearanceByHash : EMPTY_APPEARANCES_MAP,
  );
  const isContact = useReticulumPeerStore((s) => s.isContact);
  const nomadNodes = useNomadNetworkStore((s) => (isActive ? s.nodes : EMPTY_NOMAD_NODES_MAP));
  const { openMenu: openTransferMenuRaw, menu: transferMenu } = useReticulumPeerTransferMenu();
  // Peer rows belong to the Reticulum panel; resolve its identity once per render.
  const reticulumIdentityId = getIdentityIdForProtocol('reticulum') ?? null;

  const handleToggleFavorite = useCallback(
    async (peer: ReticulumPeer) => {
      const nodeId = peerHashToNodeNum(peer.destination_hash);
      const nextFavorited = !peer.favorited;
      try {
        if (onToggleFavorite) {
          await onToggleFavorite(nodeId, nextFavorited);
          return;
        }
        await useReticulumPeerStore.getState().toggleFavorite(peer.destination_hash, nextFavorited);
      } catch (e) {
        console.warn('mcL1656 [ReticulumPeerListPanel] toggle favorite ' + errLikeToLogString(e));
      }
    },
    [onToggleFavorite],
  );

  const [activeTab, setActiveTab] = useState<PeerListTab>('peers');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('');
  const [lookupInput, setLookupInput] = useState('');
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookupBusy, setLookupBusy] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>('name');
  const [sortDir, setSortDir] = useState<SortDir>('asc');
  const [refreshing, setRefreshing] = useState(false);
  const [actionBusyHash, setActionBusyHash] = useState<string | null>(null);
  const [pathsDetailHash, setPathsDetailHash] = useState<string | null>(null);
  const [sortedRows, setSortedRows] = useState<PreparedReticulumPeerRow[]>([]);
  const [verifiedHashes, setVerifiedHashes] = useState<Set<string>>(() => new Set());

  const tableScrollRef = useRef<HTMLDivElement>(null);
  const sortedRowsPrepGenRef = useRef(0);

  useEffect(() => {
    if (!isActive) return;
    let cancelled = false;
    let loadSeq = 0;
    const loadVerifiedHashes = async () => {
      const seq = ++loadSeq;
      try {
        const rows = await window.electronAPI.db.getReticulumDestinations();
        if (cancelled || seq !== loadSeq) return;
        const next = new Set<string>();
        for (const row of rows) {
          const r = row as {
            destination_hash?: unknown;
            verified?: unknown;
          };
          if (
            (r.verified === 1 || r.verified === true) &&
            typeof r.destination_hash === 'string' &&
            r.destination_hash
          ) {
            next.add(r.destination_hash.toLowerCase());
          }
        }
        setVerifiedHashes(next);
      } catch (err) {
        console.warn(
          'mcL0577 [ReticulumPeerListPanel] load verified destinations failed: ' +
            errLikeToLogString(err),
        );
      }
    };
    void loadVerifiedHashes();
    const unsubscribe = subscribeReticulumDestinationVerificationChanged(() => {
      void loadVerifiedHashes();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [isActive]);

  const runForcedRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      if (onRefresh) {
        await onRefresh();
      } else {
        await refreshReticulumPeersFromSidecar({ forceRefresh: true });
      }
    } catch (e) {
      console.warn('mcL0578 [ReticulumPeerListPanel] refresh ' + errLikeToLogString(e));
    } finally {
      setRefreshing(false);
    }
  }, [onRefresh]);

  const runSoftRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      if (onSoftRefresh) {
        await onSoftRefresh();
      } else {
        await refreshReticulumPeersFromSidecar();
      }
    } catch (e) {
      console.warn('mcL0579 [ReticulumPeerListPanel] soft refresh ' + errLikeToLogString(e));
    } finally {
      setRefreshing(false);
    }
  }, [onSoftRefresh]);

  useEffect(() => {
    const id = window.setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
    }, 250);
    return () => {
      window.clearTimeout(id);
    };
  }, [searchQuery]);

  useEffect(() => {
    if (!isActive || !isConnected) return;
    // Runtime already keeps the store warm via connect/poll/patches — avoid a live dump on open.
    if (useReticulumPeerStore.getState().peers.size > 0) return;
    void runSoftRefresh();
  }, [isActive, isConnected, runSoftRefresh]);

  const resolvePeerLabel = useCallback(
    (peer: ReticulumPeer) => {
      const nodeId = reticulumHashToNodeId(peer.destination_hash);
      const nomadName = nomadNodes.get(peer.destination_hash.toLowerCase())?.display_name;
      return resolveReticulumPeerLabel(peer, contactNodes?.get(nodeId)?.long_name, nomadName);
    },
    [contactNodes, nomadNodes],
  );

  const openTransferMenu = useCallback(
    (anchor: HTMLElement, peer: ReticulumPeer) => {
      // The menu keys saved addresses and chat shares by LXMF delivery hash. A destination with
      // no resolvable LXMF aspect (missing_lxmf / invalid) must not fall back to its raw path
      // hash — opening it would offer a transfer that can never resolve an rncp destination.
      const resolved = resolveReticulumChatLxmfDestination(peer.destination_hash);
      if (resolved.status !== 'ok') return;
      openTransferMenuRaw(anchor, {
        lxmfHash: resolved.hash,
        label: resolvePeerLabel(peer),
        identityId: reticulumIdentityId,
      });
    },
    [openTransferMenuRaw, resolvePeerLabel, reticulumIdentityId],
  );

  useEffect(() => {
    if (!isActive) return;
    const gen = ++sortedRowsPrepGenRef.current;
    const run = () => {
      if (gen !== sortedRowsPrepGenRef.current) return;
      const peers = useReticulumPeerStore.getState().peers;
      const sourceRows = buildSourcePeerRows(
        activeTab,
        peers,
        contacts,
        history,
        selectedGroupId,
        groupMemberIds,
      );
      // Always use the resolved display label for prepare/sort so name order matches what
      // the user sees (contact / Nomad overlays) and does not reshuffle when search toggles.
      const labelFor = resolvePeerLabel;
      const prepared = prepareReticulumPeerRows(sourceRows, labelFor);
      const filtered = filterPreparedReticulumPeerRows(prepared, debouncedSearchQuery);
      const sorted = sortPreparedReticulumPeerRows(filtered, sortKey, sortDir);
      if (gen !== sortedRowsPrepGenRef.current) return;
      setSortedRows(sorted);
    };
    const approxCount =
      activeTab === 'peers'
        ? peersSize
        : activeTab === 'history'
          ? history.size
          : activeTab === 'contacts'
            ? contacts.size
            : peersSize + contacts.size + history.size;
    // Debounce large-list rebuilds under patch storms; stretch further at mega-mesh.
    const debounceMs =
      approxCount > 10_000 ? 400 : approxCount > RETICULUM_PEER_VIRTUALIZE_THRESHOLD ? 250 : 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    if (debounceMs > 0) {
      timer = setTimeout(() => {
        startTransition(run);
      }, debounceMs);
    } else {
      run();
    }
    return () => {
      if (timer != null) clearTimeout(timer);
    };
    // peersRevision (not Map identity) drives rebuilds when patches flush.
  }, [
    activeTab,
    contacts,
    history,
    debouncedSearchQuery,
    groupMemberIds,
    isActive,
    peersRevision,
    peersSize,
    resolvePeerLabel,
    selectedGroupId,
    sortDir,
    sortKey,
  ]);

  const shouldVirtualize = sortedRows.length > RETICULUM_PEER_VIRTUALIZE_THRESHOLD;
  const rowVirtualizer = useVirtualizer({
    count: sortedRows.length,
    getScrollElement: () => tableScrollRef.current,
    estimateSize: () => RETICULUM_PEER_ROW_HEIGHT_PX,
    overscan: 10,
    enabled: shouldVirtualize,
  });
  const virtualRows = rowVirtualizer.getVirtualItems();
  // Never fall back to mounting the full list while virtualizing (would hang at ~6k rows).
  const hopValues = useMemo(
    () => sortedRows.map((row) => row.hops).filter((hops) => hops >= 0),
    [sortedRows],
  );
  const pathMediumLabels = useMemo(() => {
    const labels: string[] = [];
    for (const row of sortedRows) {
      // Match hop histogram: only peers with a known hop count contribute to the medium pie.
      if (row.hops < 0) continue;
      const iface = row.peer.interface?.trim();
      if (!iface) continue;
      labels.push(formatReticulumViaBadgeLabel(classifyReticulumVia(iface)));
    }
    return labels;
  }, [sortedRows]);

  const rowsForRender = shouldVirtualize
    ? virtualRows
    : sortedRows.map((row, index) => ({
        index,
        start: index * RETICULUM_PEER_ROW_HEIGHT_PX,
        end: (index + 1) * RETICULUM_PEER_ROW_HEIGHT_PX,
        size: RETICULUM_PEER_ROW_HEIGHT_PX,
        key: row.peer.destination_hash,
        lane: 0 as const,
      }));

  const toggleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  const sortDirection = (key: SortKey): SortDir | null => (sortKey === key ? sortDir : null);

  const ariaSortValue = (key: SortKey): 'ascending' | 'descending' | 'none' =>
    sortKey === key ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none';

  const requestPath = async (hash: string) => {
    setActionBusyHash(hash);
    try {
      if (!(await isReticulumSidecarRunning())) {
        addToast(t('connectionPanel.reticulumIdentity.startStackFirst'), 'error');
        return;
      }
      const result = await requestReticulumPeerPath(hash);
      const toast = formatReticulumPeerPathToast(t, result);
      addToast(toast.message, toast.variant);
      if (result.ok) {
        await refreshReticulumPeerRouteFromPaths(hash, {
          settleMs: RETICULUM_PATH_SETTLE_MS,
          retryMs: RETICULUM_PATH_RETRY_MS,
        });
      }
    } catch (e) {
      console.warn('mcL0580 [ReticulumPeerListPanel] path ' + errLikeToLogString(e));
    } finally {
      setActionBusyHash(null);
    }
  };

  const probePeer = async (hash: string) => {
    setActionBusyHash(hash);
    try {
      if (!(await isReticulumSidecarRunning())) {
        addToast(t('connectionPanel.reticulumIdentity.startStackFirst'), 'error');
        return;
      }
      const result = await probeReticulumPeer(hash);
      const toast = formatReticulumPeerProbeToast(t, result);
      addToast(toast.message, toast.variant);
      if (result.ok && result.hops != null) {
        useReticulumPeerStore.getState().updatePeer(hash, { hops: result.hops });
      }
      if (result.ok) {
        await refreshReticulumPeerRouteFromPaths(hash);
      }
    } catch (e) {
      console.warn('mcL0581 [ReticulumPeerListPanel] probe ' + errLikeToLogString(e));
    } finally {
      setActionBusyHash(null);
    }
  };

  const lookupByHash = async () => {
    const parsed = parseReticulumDestinationInput(lookupInput);
    if (!parsed) {
      setLookupError(t('peerListPanel.lookupInvalid'));
      return;
    }
    setLookupError(null);
    setLookupBusy(true);
    try {
      if (!(await isReticulumSidecarRunning())) {
        addToast(t('connectionPanel.reticulumIdentity.startStackFirst'), 'error');
        return;
      }
      const pathResult = await requestReticulumPeerPath(parsed);
      const pathToast = formatReticulumPeerPathToast(t, pathResult);
      addToast(pathToast.message, pathToast.variant);
      const probeResult = await probeReticulumPeer(parsed);
      const probeToast = formatReticulumPeerProbeToast(t, probeResult);
      addToast(probeToast.message, probeToast.variant);
      if (probeResult.ok && probeResult.hops != null) {
        useReticulumPeerStore.getState().updatePeer(parsed, { hops: probeResult.hops });
      }
      await refreshReticulumPeersFromSidecar();
      const peer = useReticulumPeerStore.getState().peers.get(parsed);
      if (peer) {
        setLookupInput('');
        onPeerClick(parsed);
      }
    } catch (e) {
      console.warn('mcL0582 [ReticulumPeerListPanel] lookup ' + errLikeToLogString(e));
    } finally {
      setLookupBusy(false);
    }
  };

  const formatPeerActivity = useCallback(
    (peer: ReticulumPeer) => {
      const ms = reticulumPeerLastActivityMs(peer);
      if (!ms) return '—';
      return formatRelativeOrIsoDate(ms, t, normalizeLastHeardMs);
    },
    [t],
  );

  const emptyKey =
    activeTab === 'contacts'
      ? 'peerListPanel.emptyContacts'
      : activeTab === 'history'
        ? 'peerListPanel.emptyHistory'
        : activeTab === 'favorites'
          ? 'peerListPanel.emptyFavorites'
          : 'peerListPanel.emptyPeers';

  const tableColSpan = activeTab === 'peers' ? 7 : 6;

  const maybeToastStaleAlternate = useCallback(
    (openLxmfHash: string) => {
      const identityId =
        getIdentityIdForProtocol('reticulum') ?? getOfflineIdentityIdForProtocol('reticulum');
      const bucket = useMessageStore.getState().messages[identityId] ?? {};
      const ownIds = new Set<number>();
      for (const msg of Object.values(bucket)) {
        // Outbound rows always set status; treat their `from` as self for dest stats.
        if (
          (msg.status === 'acked' || msg.status === 'failed' || msg.status === 'sending') &&
          msg.to > 0
        ) {
          ownIds.add(normalizeReticulumNodeId(msg.from));
        }
      }
      const stats = collectReticulumOutboundDestStatsFromRecords(Object.values(bucket), ownIds);
      const peerStore = useReticulumPeerStore.getState();
      const peers = [
        ...peerStore.peers.values(),
        ...peerStore.contacts.values(),
        ...peerStore.history.values(),
      ];
      const openNorm = openLxmfHash.replace(/[^0-9a-f]/gi, '').toLowerCase();
      const hint = resolveReticulumStaleChatDest({
        openHash: openLxmfHash,
        activityByDestination: useReticulumIdentityActivityStore.getState().byDestination,
        peers,
        failedOutboundHashes: stats.failedOutboundHashes,
        openHasDelivered: stats.deliveredOutboundHashes.has(openNorm),
      });
      if (hint.status !== 'stale_alternate') return;
      if (isReticulumStaleAlternateDismissed(hint.openHash, hint.alternateHash)) return;
      const openPrefix = openNorm.slice(0, 8);
      const alternatePrefix = hint.alternateHash.slice(0, 8);
      addToast(
        hint.alternateDisplayName
          ? t('peerListPanel.staleAlternateToastNamed', {
              openPrefix,
              alternatePrefix,
              name: hint.alternateDisplayName,
            })
          : t('peerListPanel.staleAlternateToast', { openPrefix, alternatePrefix }),
        'warning',
      );
    },
    [addToast, t],
  );

  /** Secondary Chat / Call / Challenge controls for the Actions column. */
  const renderActionButtons = (peer: ReticulumPeer, busy: boolean) => {
    const telephonyOnly = isReticulumTelephonyOnlyDestination(peer.destination_hash);
    const chatResolved = resolveReticulumChatLxmfDestination(peer.destination_hash);
    const chatBlocked = telephonyOnly && chatResolved.status !== 'ok';
    const gamesLxmfHash = chatResolved.status === 'ok' ? chatResolved.hash : peer.destination_hash;
    return (
      <span className="inline-flex items-center gap-1.5">
        <button
          type="button"
          className={RETICULUM_DM_HEADER_ACTION_CLASS}
          disabled={busy || chatBlocked}
          title={chatBlocked ? t('peerListPanel.chatNeedsLxmfDelivery') : undefined}
          onClick={(e) => {
            e.stopPropagation();
            const resolved = resolveReticulumChatLxmfDestination(peer.destination_hash);
            if (resolved.status === 'missing_lxmf') {
              addToast(t('peerListPanel.chatNeedsLxmfDelivery'), 'error');
              return;
            }
            if (resolved.status !== 'ok') {
              addToast(t('peerListPanel.lookupInvalid'), 'error');
              return;
            }
            const nodeId = peerHashToNodeNum(resolved.hash);
            registerReticulumDestinationHash(nodeId, resolved.hash);
            maybeToastStaleAlternate(resolved.hash);
            onSendMessage(nodeId);
          }}
          aria-label={t('peerListPanel.openChat')}
        >
          <MessageCircle className="h-3.5 w-3.5 shrink-0 text-yellow-400" aria-hidden />
          <span>{t('peerListPanel.chat')}</span>
        </button>
        {hasLxstVoice ? (
          <ReticulumVoiceCallButton
            lxmfPeerHash={peer.destination_hash}
            identityHash={peer.identity_hash}
            disabled={busy || !isConnected}
            className={RETICULUM_DM_HEADER_ACTION_CLASS}
            iconClassName="text-cyan-400"
          />
        ) : null}
        {hasLrgpGames ? (
          <ReticulumGameChallengeButton
            lxmfPeerHash={gamesLxmfHash}
            disabled={busy || !isConnected}
            className={RETICULUM_DM_HEADER_ACTION_CLASS}
            iconClassName="text-purple-400"
          />
        ) : null}
      </span>
    );
  };

  /** Path / Probe / Paths text links for the Diagnostics column. */
  const renderDiagnosticButtons = (peer: ReticulumPeer, busy: boolean) => (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        className="text-yellow-400 hover:underline disabled:opacity-40"
        disabled={busy}
        onClick={(e) => {
          e.stopPropagation();
          void requestPath(peer.destination_hash);
        }}
      >
        {t('connectionPanel.reticulumPeers.path')}
      </button>
      <button
        type="button"
        className="text-yellow-400 hover:underline disabled:opacity-40"
        disabled={busy}
        onClick={(e) => {
          e.stopPropagation();
          void probePeer(peer.destination_hash);
        }}
      >
        {t('connectionPanel.reticulumPeers.probe')}
      </button>
      <button
        type="button"
        className="text-yellow-400 hover:underline disabled:opacity-40"
        disabled={busy}
        aria-label={t('peerListPanel.pathsAria', { hash: peer.destination_hash })}
        aria-expanded={pathsDetailHash === peer.destination_hash}
        onClick={(e) => {
          e.stopPropagation();
          setPathsDetailHash((cur) =>
            cur === peer.destination_hash ? null : peer.destination_hash,
          );
        }}
      >
        {t('peerListPanel.paths')}
      </button>
    </span>
  );

  return (
    <ListWithInsights
      detailPaneOpen={selectedPeerHash != null}
      insights={<PeerHopsInsights hops={hopValues} mediums={pathMediumLabels} />}
      list={
        <div data-panel-anchor="Nodes" className="flex h-full min-h-0 flex-col gap-3">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            {/* The count changes with the tab and the search, so it sits after the tab control, which
            then never moves. */}
            <h2 className="text-ink-200 text-base font-semibold">{t('peerListPanel.heading')}</h2>
            <SegmentedControl
              aria-label={t('peerListPanel.heading')}
              value={activeTab}
              onChange={(tab) => {
                setActiveTab(tab);
                if (tab === 'history') {
                  setSortKey('lastSeen');
                  setSortDir('desc');
                }
              }}
              options={[
                { value: 'peers', label: t('peerListPanel.tabPeers') },
                { value: 'history', label: t('peerListPanel.tabHistory') },
                { value: 'contacts', label: t('peerListPanel.tabContacts') },
                { value: 'favorites', label: t('peerListPanel.tabFavorites') },
              ]}
            />
            <span data-list-count="" className="text-muted font-mono text-sm">
              ({sortedRows.length})
            </span>
            <div className="ml-auto flex items-center gap-2">
              <ListInsightsToggle />
              <Button
                size="sm"
                disabled={!isConnected || refreshing}
                onClick={() => {
                  void runForcedRefresh();
                }}
                aria-label={t('common.refresh')}
                icon={
                  <RefreshCw
                    className={`${ICON_SM_PLUS} ${refreshing ? 'animate-spin' : ''}`}
                    aria-hidden
                    size={14}
                  />
                }
              >
                {t('common.refresh')}
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-full max-w-[18rem] min-w-[10rem] flex-1">
              <Search
                aria-hidden
                className={`${ICON_MD} text-muted pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2`}
                size={16}
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                }}
                placeholder={t('peerListPanel.searchPlaceholder')}
                aria-label={t('peerListPanel.searchAria')}
                className={`${INPUT_CLASS} pl-8`}
              />
            </div>
            {contactGroupsEnabled && activeTab === 'contacts' && onGroupChange ? (
              <>
                <div className="w-48">
                  <select
                    value={selectedGroupId ?? ''}
                    onChange={(e) => {
                      const v = e.target.value;
                      onGroupChange(v ? Number(v) : null);
                    }}
                    className={SELECT_CLASS}
                    aria-label={t('peerListPanel.groupFilterAria')}
                  >
                    <option value="">{t('peerListPanel.allGroups')}</option>
                    {groups.map((g) => (
                      <option key={g.group_id} value={g.group_id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </div>
                {onManageGroups ? (
                  <Button variant="ghost" size="sm" onClick={onManageGroups}>
                    {t('peerListPanel.manageGroups')}
                  </Button>
                ) : null}
              </>
            ) : null}
          </div>

          {activeTab === 'peers' ? (
            <div className="flex min-w-0 flex-col gap-1.5">
              <div className="flex max-w-3xl min-w-0 flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  <input
                    type="text"
                    value={lookupInput}
                    onChange={(e) => {
                      setLookupInput(e.target.value);
                      if (lookupError) setLookupError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void lookupByHash();
                      }
                    }}
                    placeholder={t('peerListPanel.lookupPlaceholder')}
                    aria-label={t('peerListPanel.lookupAria')}
                    aria-invalid={lookupError != null}
                    disabled={!isConnected || lookupBusy}
                    className={`${INPUT_CLASS} font-mono`}
                  />
                </div>
                <Button
                  size="sm"
                  disabled={!isConnected || lookupBusy || !lookupInput.trim()}
                  onClick={() => {
                    void lookupByHash();
                  }}
                  aria-label={t('peerListPanel.lookupSubmitAria')}
                >
                  {t('peerListPanel.lookupSubmit')}
                </Button>
              </div>
              <p className="text-muted text-xs">{t('peerListPanel.lookupHint')}</p>
              {lookupError ? (
                <p className="text-xs text-red-400" role="alert">
                  {lookupError}
                </p>
              ) : null}
            </div>
          ) : null}

          <div
            ref={tableScrollRef}
            className="bg-deep-black border-ink-800 min-h-0 flex-1 overflow-auto rounded-xl border"
          >
            <table className="w-full min-w-160 text-left text-xs">
              <thead className="bg-deep-black sticky top-0 z-10">
                <tr className="text-muted border-ink-800 border-b">
                  <th className="py-2 pr-2 pl-2" aria-sort={ariaSortValue('name')}>
                    <button
                      type="button"
                      className="hover:text-ink-200"
                      aria-label={t('peerListPanel.colName')}
                      onClick={() => {
                        toggleSort('name');
                      }}
                    >
                      {t('peerListPanel.colName')}
                      <SortIndicator direction={sortDirection('name')} />
                    </button>
                  </th>
                  {activeTab === 'peers' ? (
                    <>
                      <th className="py-2 pr-2">{t('peerListPanel.colContact')}</th>
                      <th className="py-2 pr-2" aria-sort={ariaSortValue('hops')}>
                        <button
                          type="button"
                          className="hover:text-ink-200"
                          aria-label={t('connectionPanel.reticulumPeers.hops')}
                          onClick={() => {
                            toggleSort('hops');
                          }}
                        >
                          {t('connectionPanel.reticulumPeers.hops')}
                          <SortIndicator direction={sortDirection('hops')} />
                        </button>
                      </th>
                      <th className="py-2 pr-2" aria-sort={ariaSortValue('lastSeen')}>
                        <button
                          type="button"
                          className="hover:text-ink-200"
                          aria-label={t('peerListPanel.colLastSeen')}
                          onClick={() => {
                            toggleSort('lastSeen');
                          }}
                        >
                          {t('peerListPanel.colLastSeen')}
                          <SortIndicator direction={sortDirection('lastSeen')} />
                        </button>
                      </th>
                      <th
                        className="hidden py-2 pr-2 sm:table-cell"
                        aria-sort={ariaSortValue('interface')}
                      >
                        <button
                          type="button"
                          className="hover:text-ink-200"
                          aria-label={t('peerListPanel.colInterface')}
                          onClick={() => {
                            toggleSort('interface');
                          }}
                        >
                          {t('peerListPanel.colInterface')}
                          <SortIndicator direction={sortDirection('interface')} />
                        </button>
                      </th>
                    </>
                  ) : (
                    <>
                      <th className="py-2 pr-2" aria-sort={ariaSortValue('lastSeen')}>
                        <button
                          type="button"
                          className="hover:text-ink-200"
                          aria-label={t('peerListPanel.colLastHeard')}
                          onClick={() => {
                            toggleSort('lastSeen');
                          }}
                        >
                          {t('peerListPanel.colLastHeard')}
                          <SortIndicator direction={sortDirection('lastSeen')} />
                        </button>
                      </th>
                      <th className="py-2 pr-2" aria-sort={ariaSortValue('hops')}>
                        <button
                          type="button"
                          className="hover:text-ink-200"
                          aria-label={t('connectionPanel.reticulumPeers.hops')}
                          onClick={() => {
                            toggleSort('hops');
                          }}
                        >
                          {t('connectionPanel.reticulumPeers.hops')}
                          <SortIndicator direction={sortDirection('hops')} />
                        </button>
                      </th>
                      <th className="py-2 pr-2" aria-sort={ariaSortValue('favorite')}>
                        <button
                          type="button"
                          className="hover:text-ink-200"
                          onClick={() => {
                            toggleSort('favorite');
                          }}
                          aria-label={t('peerListPanel.colFavorite')}
                        >
                          <Star aria-hidden className="inline h-3.5 w-3.5 align-[-2px]" />
                          <SortIndicator direction={sortDirection('favorite')} />
                        </button>
                      </th>
                    </>
                  )}
                  <th className="py-2 pr-2">{t('connectionPanel.reticulumPeers.actions')}</th>
                  <th className="py-2 pr-2">{t('peerListPanel.colDiagnostics')}</th>
                </tr>
              </thead>
              <tbody>
                {shouldVirtualize && virtualRows.length > 0 ? (
                  <tr>
                    <td colSpan={tableColSpan} style={{ height: virtualRows[0]?.start ?? 0 }} />
                  </tr>
                ) : null}
                {sortedRows.length === 0 ? (
                  <tr>
                    <td colSpan={tableColSpan} className="text-muted px-2 py-8 text-center text-sm">
                      {t(emptyKey)}
                    </td>
                  </tr>
                ) : shouldVirtualize && virtualRows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={tableColSpan}
                      style={{
                        height:
                          rowVirtualizer.getTotalSize() ||
                          sortedRows.length * RETICULUM_PEER_ROW_HEIGHT_PX,
                      }}
                    />
                  </tr>
                ) : (
                  rowsForRender.map((virtualRow) => {
                    const prepared = sortedRows[virtualRow.index];
                    if (!prepared) return null;
                    const peer = prepared.peer;
                    const busy = actionBusyHash === peer.destination_hash;
                    const iconMeta = peerAppearanceByHash.get(peer.destination_hash.toLowerCase());
                    const contacted = isContact(peer.destination_hash);
                    const verified = verifiedHashes.has(peer.destination_hash.toLowerCase());
                    const displayLabel =
                      activeTab === 'peers' ? resolvePeerLabel(peer) : prepared.label;
                    return (
                      <PeerTableRow
                        key={peer.destination_hash}
                        prepared={prepared}
                        activeTab={activeTab}
                        busy={busy}
                        contacted={contacted}
                        verified={verified}
                        iconName={iconMeta?.icon_name}
                        iconColor={iconMeta?.icon_color}
                        displayLabel={displayLabel}
                        selected={peer.destination_hash === selectedPeerHash}
                        formatPeerActivity={formatPeerActivity}
                        onPeerClick={onPeerClick}
                        onToggleFavorite={(p) => {
                          void handleToggleFavorite(p);
                        }}
                        renderActionButtons={renderActionButtons}
                        renderDiagnosticButtons={renderDiagnosticButtons}
                        transferMenuEnabled={canOfferReticulumTransfer({
                          surface: 'peer-list',
                          isContact: contacted,
                          isFavorite: Boolean(peer.favorited),
                        })}
                        onOpenTransferMenu={openTransferMenu}
                        t={t}
                      />
                    );
                  })
                )}
                {shouldVirtualize && virtualRows.length > 0 ? (
                  <tr>
                    <td
                      colSpan={tableColSpan}
                      style={{
                        height:
                          rowVirtualizer.getTotalSize() -
                          (virtualRows[virtualRows.length - 1]?.end ?? 0),
                      }}
                    />
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>

          {pathsDetailHash ? (
            <ReticulumPeerPathsDetail
              key={pathsDetailHash}
              destinationHash={pathsDetailHash}
              onClose={() => {
                setPathsDetailHash(null);
              }}
            />
          ) : null}
          {transferMenu}
        </div>
      }
    />
  );
}

export default memo(ReticulumPeerListPanel);
