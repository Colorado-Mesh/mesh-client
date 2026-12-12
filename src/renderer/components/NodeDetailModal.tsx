/* eslint-disable react-hooks/set-state-in-effect, react-hooks/refs, react-hooks/purity */
import { Copy, KeyRound, PARENT_HOVER_ATTR, Star, TriangleAlert, X } from 'lucide-react-motion';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';

import { getDistanceUnit } from '@/renderer/lib/appSettingsStorage';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { formatDisplayTime } from '@/renderer/lib/formatDisplayTime';
import { useParentIconTrigger } from '@/renderer/lib/icons/iconMotionContext';
import {
  getIdentityIdForProtocol,
  resolveMtMcDbIdentityId,
} from '@/renderer/lib/identityByProtocol';
import {
  isValidMeshtasticAdminKeyBase64,
  normalizeMeshtasticAdminKeyInput,
} from '@/renderer/lib/meshtasticRemoteAdminKeyStorage';
import type { TeamLinkCandidate } from '@/renderer/lib/teamRoster/durableKey';
import { writeClipboardText } from '@/renderer/lib/writeClipboardText';
import { formatIsoDateTime } from '@/shared/formatIsoDate';
import { buildMeshcoreContactAddUri, type MeshcoreContactType } from '@/shared/meshClientDeepLink';
import { meshcoreContactDisplayName } from '@/shared/meshcoreContactSanitize';
import { isDeleteActiveMqttIdentityError } from '@/shared/meshtasticDeleteNodeError';
import { formatMeshtasticNodeId } from '@/shared/nodeNameUtils';
import { touch } from '@/shared/touch';

import {
  MESHCORE_NEIGHBORS_MAX_RECOMMENDED_HOPS,
  meshcoreFullPubKeyBytesFromContactDbHex,
} from '../hooks/meshcore/meshcoreHookPreamble';
import type { MeshcoreCompanionRemoteActions } from '../hooks/meshcore/useMeshcoreCompanionRemote';
import type { MeshcoreTelemetryPushActions } from '../hooks/meshcore/useMeshcoreTelemetryPush';
import { useMeshcoreNoiseFloorTrend } from '../hooks/useMeshcoreNoiseFloorTrend';
import { useMeshcoreRepeaterRemoteAuth } from '../hooks/useMeshcoreRepeaterRemoteAuth';
import { formatCoordPair } from '../lib/coordUtils';
import { downloadBlob } from '../lib/downloadBlob';
import { meshtasticHwModelDisplay } from '../lib/hardwareModels';
import { meshcomCallForNodeId } from '../lib/meshcom/meshcomCallRegistry';
import { meshcomHwDisplay } from '../lib/meshcom/meshcomHwIds';
import {
  getMeshcoreRadioMaxContacts,
  subscribeMeshcoreRadioMaxContacts,
} from '../lib/meshcore/meshcoreContactCapacityPush';
import { resolveMeshcoreDestinationPubKeyHexSync } from '../lib/meshcore/meshcoreDestinationPubKey';
import { meshcoreFloodSendPercent } from '../lib/meshcore/meshcoreFloodSendPercent';
import type {
  MeshCoreNeighborResult,
  MeshCoreNodeTelemetry,
  MeshCoreRepeaterStatus,
  MeshcoreRequestNeighborsOpts,
  MeshcoreTraceResultEntry,
} from '../lib/meshcore/meshcoreHookTypes';
import { translateMeshcoreUserMessage } from '../lib/meshcore/meshcoreMessageI18n';
import { meshcoreStatsErrorFlagKeys } from '../lib/meshcore/meshcoreStatsFlags';
import {
  type MeshcoreAnonBasicEntry,
  meshcoreAnonClockSkewSeconds,
} from '../lib/meshcoreAnonBasic';
import {
  type MeshcoreOwnerInfoEntry,
  meshcoreOwnerInfoLines,
  meshcoreOwnerInfoSupported,
} from '../lib/meshcoreOwnerInfo';
import {
  buildMeshcorePathChainSegments,
  buildMeshcorePathResolutionFromNodes,
  meshcoreDisplayRouteFromPathSelection,
  meshcoreHopSegmentTooltip,
  meshcorePathBytesEqual,
  meshcoreTraceHopDisplayRows,
} from '../lib/meshcorePathChainDisplay';
import {
  isMeshcoreDmExcludedHwModel,
  MESHCORE_CHAT_STUB_ID_MAX,
  MESHCORE_CHAT_STUB_ID_MIN,
  meshcoreContactThresholds,
  meshcoreContactTypeFromHwModel,
  meshcoreReportedMaxContactsIsProtocolCeiling,
  meshcoreTracePathLenToHops,
  pubkeyToNodeId,
} from '../lib/meshcoreUtils';
import { meshtasticFirmwareSupportsKeyVerification } from '../lib/meshtastic/meshtasticKeyVerification';
import {
  bytesToHex,
  computeRangeTestLossRate,
  latestPaxPoint,
  type ModulePortEvent,
  type NodeStatusEntry,
  parseRangeTestPayload,
  type PaxCounterPoint,
} from '../lib/meshtastic/meshtasticModuleEvents';
import { meshtasticNodeAwaitingNodeInfo } from '../lib/meshtastic/meshtasticNodeAwaitingNodeInfo';
import { isTopmostAriaModal, Z_NODE_DETAIL_MODAL } from '../lib/modalZIndex';
import { nodeBearingRange } from '../lib/nodeBearingRange';
import { getNodeStatus } from '../lib/nodeStatus';
import { useRadioProvider } from '../lib/radio/providerFactory';
import type { CliHistoryEntry } from '../lib/repeaterCommandService';
import {
  MESHCORE_OWNER_INFO_FETCH_DEBOUNCE_MS,
  MESHCORE_TRACE_PING_TOTAL_TIMEOUT_MS,
} from '../lib/timeConstants';
import { formatMeshcoreTraceRoute } from '../lib/traceRouteCopyText';
import type { MeshCoreLocalStats, MeshNode, MeshProtocol, NeighborInfoRecord } from '../lib/types';
import { useIsBotSender } from '../stores/botSendersStore';
import { useConnectionStore } from '../stores/connectionStore';
import { useCoordFormatStore } from '../stores/coordFormatStore';
import { useDiagnosticsStore } from '../stores/diagnosticsStore';
import { initiateKeyVerification } from '../stores/keyVerificationStore';
import { useNodeStore } from '../stores/nodeStore';
import { usePathHistoryStore } from '../stores/pathHistoryStore';
import { useTimeFormatStore } from '../stores/timeFormatStore';
import { useWatchedNodesStore } from '../stores/watchedNodesStore';
import { BotBadge } from './BotBadge';
import { NeighborSnrChart } from './charts/NeighborSnrChart';
import { TraceSnrChart } from './charts/TraceSnrChart';
import { HelpTooltip } from './HelpTooltip';
import { LoraBlockButton } from './LoraBlockButton';
import MeshcoreRemoteCliSection from './MeshcoreRemoteCliSection';
import { MeshcoreRepeaterPasswordControls } from './MeshcoreRepeaterPasswordControls';
import { MeshcoreRouteChain } from './MeshcoreRouteChain';
import MeshcoreTelemetryPushSection from './MeshcoreTelemetryPushSection';
import NodeInfoBody, { formatSecondsAgo } from './NodeInfoBody';
import { NoiseFloorTrendChart } from './NoiseFloorTrendChart';
import QrCodeImage from './QrCodeImage';
import SnrIndicator from './SnrIndicator';
import { SuggestToTeamContactModalLazy } from './teamRoster/SuggestToTeamContactModalLazy';
import { useToast } from './Toast';
import { Button, buttonClassName } from './ui/Button';
import { CopyButton } from './ui/CopyButton';
import { INPUT_BOX_SM_CLASS, NOTICE_CLASS, TEXTAREA_BOX_SM_CLASS } from './ui/formClasses';
import { Switch } from './ui/Switch';

const TRACE_ROUTE_UI_TIMEOUT_MS = 30_000;
const POSITION_HISTORY_MAX_ROWS = 100;

export interface NodeDetailModalProps {
  /** Optional: enables originator list for Mesh Congestion (RF duplicate-prone by node). */
  nodes?: Map<number, MeshNode>;
  node: MeshNode | null;
  onClose: () => void;
  /**
   * `modal` (default) overlays the app; `pane` renders inline beside the Nodes/Contacts list
   * (Option B) without a backdrop, focus capture or Escape handling.
   */
  variant?: 'modal' | 'pane';
  onRequestPosition?: (nodeNum: number) => Promise<void>;
  onTraceRoute?: (nodeNum: number) => Promise<boolean | undefined>;
  traceRouteHops?: string[];
  onDeleteNode?: (nodeNum: number) => Promise<void>;
  /** MeshCore: clear last advert timestamp in DB/UI (and radio contact when connected). */
  onForgetContactAdvert?: (nodeNum: number) => Promise<void>;
  onMessageNode?: (nodeNum: number) => void;
  /** MeshCore room server: open Rooms tab for BBS posts (not DM). */
  onOpenRoom?: (nodeNum: number) => void;
  /** When set, show Add/Remove Friends for DM-capable peers. */
  isFriend?: boolean;
  onToggleFriend?: (nodeNum: number, next: boolean) => void;
  onToggleFavorite: (nodeId: number, favorited: boolean) => void;
  isConnected: boolean;
  mqttConnected?: boolean;
  radioConnected?: boolean;
  homeNode?: MeshNode | null;
  neighborInfo?: Map<number, NeighborInfoRecord>;
  useFahrenheit?: boolean;
  protocol?: MeshProtocol;
  meshcoreTraceResult?: MeshcoreTraceResultEntry;
  meshcorePingError?: string;
  meshcoreRepeaterStatus?: MeshCoreRepeaterStatus;
  meshcoreStatusError?: string;
  onRequestRepeaterStatus?: (nodeId: number) => Promise<void>;
  meshcoreNodeTelemetry?: MeshCoreNodeTelemetry;
  meshcoreTelemetryError?: string;
  onRequestTelemetry?: (nodeId: number) => Promise<void>;
  meshcoreNeighbors?: MeshCoreNeighborResult;
  onRequestNeighbors?: (nodeId: number, opts?: MeshcoreRequestNeighborsOpts) => Promise<void>;
  meshcoreNeighborError?: string;
  /** PaxCounter history from Meshtastic (capped session series per node) */
  paxCounterData?: Map<number, PaxCounterPoint[]>;
  /** Latest NODE_STATUS_APP status string per node (session memory) */
  nodeStatuses?: ReadonlyMap<number, NodeStatusEntry>;
  /** DetectionSensor events from Meshtastic (capped session list per node) */
  detectionSensorEvents?: Map<number, ModulePortEvent[]>;
  /** Range Test packets from Meshtastic (capped session list per node) */
  rangeTestPackets?: Map<number, ModulePortEvent[]>;
  /** MapReport data from Meshtastic (location/position reports per node) */
  mapReports?: Map<number, { from: number; data: unknown; timestamp: number }>;
  /** Export contact advert bytes (MeshCore only) */
  onExportContact?: (nodeId: number) => Promise<Uint8Array | null>;
  /** Share contact via mesh (MeshCore only) */
  onShareContact?: (nodeId: number) => Promise<boolean>;
  /** Local stats for MeshCore connected node (Type 1 & 2) */
  meshcoreLocalStats?: MeshCoreLocalStats | null;
  /** MeshCore: local radio manufacturer/model from `deviceQuery` (our node only in body). */
  meshcoreManufacturerModel?: string;
  /** GPS position history (tracking path) for mobile nodes */
  positionHistory?: Map<number, { t: number; lat: number; lon: number }[]>;
  onShowOnMap?: (nodeId: number, lat: number, lon: number) => void;
  /** Show the latest traceroute for this node on the Map tab. */
  onShowTraceRouteOnMap?: (nodeId: number) => void;
  /** Meshtastic PKC: base64 admin public key saved for this node (one per node). */
  remoteAdminKey?: string;
  /** Persist admin key for remote admin (base64, 32-byte public key). */
  onSaveRemoteAdminKey?: (nodeNum: number, adminKeyBase64: string | null) => Promise<void>;
  /** Open Radio tab with this node as remote configure target. */
  onConfigureRemotely?: (nodeNum: number) => void;
  /** Saved admin key for this node (enables configure remotely). */
  hasRemoteAdminKey?: boolean;
  /** Companion CLI capability: remote CLI and the per-contact permission (flag 0x10). */
  meshcoreRemoteCli?: {
    remote: MeshcoreCompanionRemoteActions;
    history: readonly CliHistoryEntry[];
    onClearHistory?: (nodeId: number) => void;
  };
  /** Companion CLI capability: telemetry push subscriptions on v1.18+ sensors. */
  meshcoreTelemetryPush?: MeshcoreTelemetryPushActions;
  /** MeshCore Repeater/Room/Sensor owner info (`get owner.info` or ANON OWNER), read on demand. */
  meshcoreOwnerInfo?: MeshcoreOwnerInfoEntry;
  onRequestMeshcoreOwnerInfo?: (
    nodeId: number,
    opts?: { force?: boolean },
  ) => Promise<MeshcoreOwnerInfoEntry | null>;
  /** MeshCore ANON BASIC (remote clock + feature flags), read on demand. */
  meshcoreAnonBasic?: MeshcoreAnonBasicEntry;
  onRequestMeshcoreAnonBasic?: (
    nodeId: number,
    opts?: { force?: boolean },
  ) => Promise<MeshcoreAnonBasicEntry | null>;
}

function meshcorePublicKeyToHex(publicKey: Uint8Array): string {
  return Array.from(publicKey)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function WatchToggleButton({ nodeId }: { nodeId: number }) {
  const { t } = useTranslation();
  const isWatched = useWatchedNodesStore((s) => s.watchedNodeIds.has(nodeId));
  const toggleWatch = useWatchedNodesStore((s) => s.toggleWatch);
  return (
    <button
      type="button"
      aria-label={isWatched ? t('nodeDetailModal.unwatchNode') : t('nodeDetailModal.watchNode')}
      aria-pressed={isWatched}
      className={`hover:bg-secondary-dark shrink-0 rounded-lg px-2 py-1 text-xs font-medium transition-colors ${isWatched ? 'text-indigo-400' : 'text-muted hover:text-indigo-400'}`}
      onClick={() => {
        toggleWatch(nodeId);
      }}
    >
      {isWatched ? t('nodeDetailModal.unwatchNode') : t('nodeDetailModal.watchNode')}
    </button>
  );
}

export default function NodeDetailModal({
  nodes,
  node,
  onClose,
  variant = 'modal',
  onRequestPosition,
  onTraceRoute,
  traceRouteHops,
  onDeleteNode,
  onForgetContactAdvert,
  onMessageNode,
  onOpenRoom,
  isFriend = false,
  onToggleFriend,
  onToggleFavorite,
  isConnected,
  mqttConnected = false,
  radioConnected = false,
  homeNode = null,
  neighborInfo,
  useFahrenheit,
  protocol,
  meshcoreTraceResult,
  meshcorePingError,
  meshcoreRepeaterStatus,
  meshcoreStatusError,
  onRequestRepeaterStatus,
  meshcoreNodeTelemetry,
  meshcoreTelemetryError,
  onRequestTelemetry,
  meshcoreNeighbors,
  onRequestNeighbors,
  meshcoreNeighborError,
  paxCounterData,
  nodeStatuses,
  detectionSensorEvents,
  rangeTestPackets,
  mapReports,
  onExportContact,
  onShareContact,
  meshcoreLocalStats,
  meshcoreManufacturerModel,
  positionHistory,
  onShowOnMap,
  onShowTraceRouteOnMap,
  remoteAdminKey,
  onSaveRemoteAdminKey,
  onConfigureRemotely,
  hasRemoteAdminKey,
  meshcoreRemoteCli,
  meshcoreTelemetryPush,
  meshcoreOwnerInfo,
  onRequestMeshcoreOwnerInfo,
  meshcoreAnonBasic,
  onRequestMeshcoreAnonBasic,
}: NodeDetailModalProps) {
  const { t, i18n } = useTranslation();
  const { addToast } = useToast();
  const parentIconTrigger = useParentIconTrigger();
  const use24HourTime = useTimeFormatStore((s) => s.use24HourTime);
  const [suggestTeam, setSuggestTeam] = useState<{
    candidate: TeamLinkCandidate;
    preferSelf: boolean;
  } | null>(null);
  const { ensureRepeaterAuth, promptRepeaterPassword, promptReadOnlyPassword, RemoteAuthModal } =
    useMeshcoreRepeaterRemoteAuth();
  const [repeaterSecretsEpoch, setRepeaterSecretsEpoch] = useState(0);
  const refreshRepeaterSecrets = useCallback(() => {
    setRepeaterSecretsEpoch((n) => n + 1);
  }, []);
  const [ownerInfoRefreshing, setOwnerInfoRefreshing] = useState(false);
  /** Debounce key for an in-flight scheduled fetch (cleared if the timer is cancelled). */
  const ownerInfoScheduledKeyRef = useRef<string | null>(null);
  /** Connection-scoped dedupe for completed reads (preserved for cached non-error results). */
  const ownerInfoCompletedKeyRef = useRef<string | null>(null);
  const [anonBasicRefreshing, setAnonBasicRefreshing] = useState(false);
  const anonBasicScheduledKeyRef = useRef<string | null>(null);
  const anonBasicCompletedKeyRef = useRef<string | null>(null);
  const ownerInfoSecretsEpochRef = useRef(repeaterSecretsEpoch);
  /** True when a deferred request returned null (e.g. Room login busy) — show Refresh, not spinner. */
  const [ownerInfoDeferred, setOwnerInfoDeferred] = useState(false);
  const meshcoreIdentityId = protocol === 'meshcore' ? getIdentityIdForProtocol('meshcore') : null;
  /** SQLite bucket for this contact's rows: the tab identity, else the active profile's history. */
  const meshcoreDbId = resolveMtMcDbIdentityId('meshcore', meshcoreIdentityId);
  const storeContactPublicKey = useNodeStore((s) => {
    if (!meshcoreIdentityId || node == null) return undefined;
    return s.nodes[meshcoreIdentityId]?.[node.node_id]?.publicKey;
  });
  const storeContactPublicKeyHex = useNodeStore((s) => {
    if (!meshcoreIdentityId || node == null) return undefined;
    return s.nodes[meshcoreIdentityId]?.[node.node_id]?.publicKeyHex;
  });

  const pathHistoryRecordsForNode = usePathHistoryStore((s) =>
    protocol === 'meshcore' && node != null ? (s.records.get(node.node_id) ?? null) : null,
  );
  const pathResolution = useMemo(
    () => buildMeshcorePathResolutionFromNodes(nodes ?? new Map()),
    [nodes],
  );
  const currentRoute = useMemo(() => {
    if (protocol !== 'meshcore' || node == null || !pathHistoryRecordsForNode?.length) return null;
    return meshcoreDisplayRouteFromPathSelection(
      usePathHistoryStore.getState().selectBestPath(node.node_id),
    );
  }, [protocol, node, pathHistoryRecordsForNode]);
  const currentRouteSegments = useMemo(() => {
    if (!currentRoute) return [];
    return buildMeshcorePathChainSegments({
      pathBytes: currentRoute.pathBytes,
      hashSizeBytes: currentRoute.hashSizeBytes,
      getNodeLabel: pathResolution.getNodeLabel,
      pubKeyByNodeId: pathResolution.pubKeyByNodeId,
      candidates: pathResolution.candidates,
    });
  }, [currentRoute, pathResolution]);
  const traceMatchesCurrentRoute =
    meshcoreTraceResult != null &&
    currentRoute != null &&
    meshcorePathBytesEqual(meshcoreTraceResult.pathHashes, currentRoute.pathBytes);
  const traceHopRows = useMemo(() => {
    if (!meshcoreTraceResult || !node) return [];
    const hashSizeBytes = meshcoreTraceResult.hashSizeBytes ?? 1;
    return meshcoreTraceHopDisplayRows({
      pathHashes: meshcoreTraceResult.pathHashes ?? [],
      pathSnrs: meshcoreTraceResult.pathSnrs ?? [],
      hashSizeBytes,
      destNodeId: node.node_id,
      getNodeLabel: pathResolution.getNodeLabel,
      pubKeyByNodeId: pathResolution.pubKeyByNodeId,
      candidates: pathResolution.candidates,
    });
  }, [meshcoreTraceResult, node, pathResolution]);

  const coordinateFormat = useCoordFormatStore((s) => s.coordinateFormat);
  const [actionStatus, setActionStatus] = useState<string | null>(null);
  const [actionStatusIsDeleteMqttError, setActionStatusIsDeleteMqttError] = useState(false);
  const [adminKeyStatus, setAdminKeyStatus] = useState<string | null>(null);
  const [adminKeyDraft, setAdminKeyDraft] = useState('');
  const [adminKeyError, setAdminKeyError] = useState<string | null>(null);
  const [repeaterStatusPending, setRepeaterStatusPending] = useState(false);
  const [showRepeaterStats, setShowRepeaterStats] = useState(false);
  /** Explicit Request Status / Hide — background polls must not flip visibility. */
  const repeaterStatsWantedRef = useRef(false);
  const [positionRequestedAt, setPositionRequestedAt] = useState<number | null>(null);
  const [traceRoutePending, setTraceRoutePending] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [telemetryPending, setTelemetryPending] = useState(false);
  const [showTelemetry, setShowTelemetry] = useState(false);
  const [neighborsPending, setNeighborsPending] = useState(false);
  const [showMeshcoreNeighbors, setShowMeshcoreNeighbors] = useState(false);
  const meshcoreNeighborsRef = useRef(meshcoreNeighbors);
  meshcoreNeighborsRef.current = meshcoreNeighbors;
  const [exportContactPending, setExportContactPending] = useState(false);
  const [shareContactPending, setShareContactPending] = useState(false);
  const [showMeshcoreContactQr, setShowMeshcoreContactQr] = useState(false);
  const [radioContactCount, setRadioContactCount] = useState<number | null>(null);
  const [contactOnRadio, setContactOnRadio] = useState<boolean | null>(null);
  const [addRemoveLoading, setAddRemoveLoading] = useState(false);
  const [nodeNote, setNodeNote] = useState('');
  const noteSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingNoteRef = useRef<string | null>(null);
  const noteSaveAllowedRef = useRef(true);
  const mqttIgnoredNodes = useDiagnosticsStore((s) => s.mqttIgnoredNodes);
  const setNodeMqttIgnored = useDiagnosticsStore((s) => s.setNodeMqttIgnored);
  const getForeignLoraDetectionsList = useDiagnosticsStore((s) => s.getForeignLoraDetectionsList);
  const ourPositionReference = useDiagnosticsStore((s) => s.ourPositionReference);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const modalPanelRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const nodeRef = useRef(node);
  nodeRef.current = node;
  const positionRequestedAtRef = useRef(positionRequestedAt);
  positionRequestedAtRef.current = positionRequestedAt;

  // Focus management (modal only: the pane must not pull focus away from the list)
  useEffect(() => {
    if (variant === 'pane') return;
    if (!nodeRef.current) return;
    previousFocusRef.current = document.activeElement as HTMLElement;
    closeButtonRef.current?.focus();
    return () => {
      previousFocusRef.current?.focus();
    };
  }, [node?.node_id, variant]);

  useEffect(() => {
    setAdminKeyDraft(remoteAdminKey ?? '');
    setAdminKeyError(null);
  }, [node?.node_id, remoteAdminKey]);

  useEffect(() => {
    if (!node) return;
    const nodeId = node.node_id;
    noteSaveAllowedRef.current = true;
    let cancelled = false;
    void window.electronAPI.db
      .getNodeNote(nodeId)
      .then((note: string | null) => {
        if (!cancelled) setNodeNote(note ?? '');
      })
      .catch((e: unknown) => {
        console.warn('mcL0471 [NodeDetailModal] getNodeNote failed ' + errLikeToLogString(e));
      });
    return () => {
      cancelled = true;
      noteSaveAllowedRef.current = false;
      if (noteSaveTimerRef.current) {
        clearTimeout(noteSaveTimerRef.current);
        noteSaveTimerRef.current = null;
      }
      const pending = pendingNoteRef.current;
      pendingNoteRef.current = null;
      if (pending !== null) {
        void window.electronAPI.db.setNodeNote(nodeId, pending).catch((e: unknown) => {
          console.warn(
            'mcL0472 [NodeDetailModal] setNodeNote (unmount) failed ' + errLikeToLogString(e),
          );
        });
      }
    };
  }, [node?.node_id]); // eslint-disable-line react-hooks/exhaustive-deps

  // Close on Escape and trap Tab (modal only). Yield when a popup menu or nested modal is above us.
  useEffect(() => {
    if (variant === 'pane' || suggestTeam != null) return;
    const FOCUSABLE_SELECTOR =
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    const handleKey = (e: KeyboardEvent) => {
      const activeEl =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (activeEl?.closest('[data-popup-menu-open]')) return;
      const panel = modalPanelRef.current;
      if (!isTopmostAriaModal(panel)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
        return;
      }
      if (e.key !== 'Tab' || !panel) return;
      const nodes = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
        (el) => !el.closest('[hidden]'),
      );
      if (nodes.length === 0) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === first || !panel.contains(active)) {
          e.preventDefault();
          e.stopImmediatePropagation();
          last.focus({ preventScroll: true });
        }
      } else if (active === last || !panel.contains(active)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        first.focus({ preventScroll: true });
      }
    };
    document.addEventListener('keydown', handleKey, true);
    return () => {
      document.removeEventListener('keydown', handleKey, true);
    };
  }, [onClose, variant, suggestTeam]);

  // Reset all state when node changes
  useEffect(() => {
    setActionStatus(null);
    setActionStatusIsDeleteMqttError(false);
    setAdminKeyStatus(null);
    setPositionRequestedAt(null);
    setTraceRoutePending(false);
    setShowDeleteConfirm(false);
    setRepeaterStatusPending(false);
    setShowRepeaterStats(false);
    repeaterStatsWantedRef.current = false;
    setTelemetryPending(false);
    setShowTelemetry(false);
    setNeighborsPending(false);
    setShowMeshcoreNeighbors(false);
    setExportContactPending(false);
    setShareContactPending(false);
    setShowMeshcoreContactQr(false);
  }, [node?.node_id]);

  // Detect position update after a request was sent (gate on state, not ref — avoids flash on open)
  useEffect(() => {
    if (positionRequestedAt === null) return;
    setPositionRequestedAt(null);
    setActionStatus(t('nodeDetailModal.positionUpdated'));
  }, [node?.latitude, node?.longitude, positionRequestedAt, t]);

  // 30-second timeout for position request
  useEffect(() => {
    if (!positionRequestedAt) return;
    const timer = setTimeout(() => {
      setPositionRequestedAt(null);
      setActionStatus(t('nodeDetailModal.positionRequestTimedOut'));
    }, 30_000);
    return () => {
      clearTimeout(timer);
    };
  }, [positionRequestedAt, t]);

  // Clear pending when status arrives; only show if the user explicitly requested it.
  useEffect(() => {
    if (meshcoreRepeaterStatus) {
      setRepeaterStatusPending(false);
      if (repeaterStatsWantedRef.current) setShowRepeaterStats(true);
    }
  }, [meshcoreRepeaterStatus]);

  // Auto-show telemetry when it arrives
  useEffect(() => {
    if (meshcoreNodeTelemetry) {
      setTelemetryPending(false);
      setShowTelemetry(true);
    }
  }, [meshcoreNodeTelemetry]);

  // Auto-show neighbors when they arrive
  useEffect(() => {
    if (meshcoreNeighbors) {
      setNeighborsPending(false);
      setShowMeshcoreNeighbors(true);
    }
  }, [meshcoreNeighbors]);

  // Fetch on_radio status and contact count for MeshCore
  const [contactPubkey, setContactPubkey] = useState<string | null>(null);
  const radioMaxContacts = useSyncExternalStore(
    subscribeMeshcoreRadioMaxContacts,
    getMeshcoreRadioMaxContacts,
  );
  const radioContactThresholds = useMemo(
    () => meshcoreContactThresholds(radioMaxContacts),
    [radioMaxContacts],
  );

  const {
    nodeStaleThresholdMs,
    nodeOfflineThresholdMs,
    protocol: activeProtocol,
    hasKeyVerification,
    hasPerHopSnr,
    hasRepeaterStatus,
    showsNodeNumHexId,
  } = useRadioProvider(protocol ?? 'meshtastic');
  const meshtasticIdentityId =
    protocol === 'meshtastic' ? getIdentityIdForProtocol('meshtastic') : null;
  const meshtasticFirmwareVersion = useConnectionStore((s) =>
    meshtasticIdentityId ? (s.connections[meshtasticIdentityId]?.firmwareVersion ?? null) : null,
  );
  const keyVerificationFirmwareOk =
    meshtasticFirmwareSupportsKeyVerification(meshtasticFirmwareVersion);
  const isMeshcoreProtocol = activeProtocol === 'meshcore';
  const nodeIsBot = useIsBotSender(activeProtocol, node?.node_id);

  const meshcoreContactQrUri = useMemo(() => {
    if (!isMeshcoreProtocol || !contactPubkey || !node) return null;
    const typeRaw = meshcoreContactTypeFromHwModel(node.hw_model ?? 'Chat') ?? 1;
    const type = (typeRaw >= 1 && typeRaw <= 4 ? typeRaw : 1) as MeshcoreContactType;
    try {
      return buildMeshcoreContactAddUri({
        name: node.long_name || node.short_name || `Node-${node.node_id.toString(16)}`,
        publicKeyHex: contactPubkey,
        type,
      });
    } catch (e: unknown) {
      console.debug('[renderer/components/NodeDetailModal] catch:', e);

      return null;
    }
  }, [isMeshcoreProtocol, contactPubkey, node]);

  const ensureRemoteRpcAccess = useCallback(
    async (
      nodeId: number,
      hwModel: string | undefined,
      mode: 'guest' | 'admin',
    ): Promise<boolean> => {
      // Infra ops (status/telemetry/neighbors) use ops admin secrets like RepeatersPanel —
      // not the Rooms BBS guest/admin overlay.
      if (hwModel === 'Room' || hwModel === 'Repeater') {
        const fallbackLabel =
          hwModel === 'Room'
            ? t('repeatersPanel.savedPasswordOrphanRoomLabel', {
                nodeId: nodeId.toString(16),
              })
            : t('repeatersPanel.savedPasswordOrphanLabel', {
                nodeId: nodeId.toString(16),
              });
        const auth = await ensureRepeaterAuth(nodeId, node?.long_name ?? fallbackLabel, hwModel);
        if (!auth.ok) {
          setActionStatus(t('nodeDetailModal.remoteAuthCancelled'));
          return false;
        }
        if (auth.saved) refreshRepeaterSecrets();
        return true;
      }
      touch(mode);
      return true;
    },
    [ensureRepeaterAuth, node?.long_name, refreshRepeaterSecrets, t],
  );

  const ownerInfoSupported =
    protocol === 'meshcore' &&
    node != null &&
    node.node_id !== homeNode?.node_id &&
    meshcoreOwnerInfoSupported(node.hw_model);

  useEffect(() => {
    if (!isConnected) {
      // Reset connection-scoped dedupe on disconnect; preserve nothing across sessions.
      ownerInfoScheduledKeyRef.current = null;
      ownerInfoCompletedKeyRef.current = null;
      setOwnerInfoDeferred(false);
      return;
    }
    if (!ownerInfoSupported || !onRequestMeshcoreOwnerInfo || node == null) return;
    const secretsChanged = ownerInfoSecretsEpochRef.current !== repeaterSecretsEpoch;
    ownerInfoSecretsEpochRef.current = repeaterSecretsEpoch;

    const key = `${node.node_id}:${repeaterSecretsEpoch}`;
    if (ownerInfoScheduledKeyRef.current === key) return;
    if (ownerInfoCompletedKeyRef.current === key && !secretsChanged) return;
    if (!secretsChanged && meshcoreOwnerInfo && meshcoreOwnerInfo.status !== 'error') {
      ownerInfoCompletedKeyRef.current = key;
      setOwnerInfoDeferred(false);
      return;
    }
    ownerInfoScheduledKeyRef.current = key;
    setOwnerInfoDeferred(false);

    const timer = setTimeout(() => {
      void onRequestMeshcoreOwnerInfo(node.node_id, { force: secretsChanged })
        .then((entry) => {
          if (ownerInfoScheduledKeyRef.current !== key) return;
          ownerInfoScheduledKeyRef.current = null;
          if (entry == null) {
            // Deferred (e.g. Room login queued): leave completed unset so Refresh can retry.
            setOwnerInfoDeferred(true);
            return;
          }
          ownerInfoCompletedKeyRef.current = key;
          setOwnerInfoDeferred(false);
        })
        .catch((e: unknown) => {
          console.debug('[renderer/components/NodeDetailModal] catch:', e);
          if (ownerInfoScheduledKeyRef.current === key) {
            ownerInfoScheduledKeyRef.current = null;
            ownerInfoCompletedKeyRef.current = key;
          }
        });
    }, MESHCORE_OWNER_INFO_FETCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      // Cancelled before fire — allow a later effect to reschedule the same key.
      if (ownerInfoScheduledKeyRef.current === key) {
        ownerInfoScheduledKeyRef.current = null;
      }
    };
  }, [
    ownerInfoSupported,
    isConnected,
    node,
    repeaterSecretsEpoch,
    meshcoreOwnerInfo,
    onRequestMeshcoreOwnerInfo,
  ]);

  const refreshOwnerInfo = () => {
    if (!onRequestMeshcoreOwnerInfo || node == null) return;
    setOwnerInfoRefreshing(true);
    setOwnerInfoDeferred(false);
    ownerInfoScheduledKeyRef.current = null;
    void onRequestMeshcoreOwnerInfo(node.node_id, { force: true })
      .then((entry) => {
        if (entry == null) {
          setOwnerInfoDeferred(true);
          return;
        }
        ownerInfoCompletedKeyRef.current = `${node.node_id}:${repeaterSecretsEpoch}`;
        setOwnerInfoDeferred(false);
      })
      .catch((e: unknown) => {
        console.debug('[renderer/components/NodeDetailModal] catch:', e);
      })
      .finally(() => {
        setOwnerInfoRefreshing(false);
      });
  };

  useEffect(() => {
    if (!isConnected) {
      anonBasicScheduledKeyRef.current = null;
      anonBasicCompletedKeyRef.current = null;
      return;
    }
    if (!ownerInfoSupported || !onRequestMeshcoreAnonBasic || node == null) return;
    // Wait until owner fetch settled so we can reuse its clock when present.
    if (meshcoreOwnerInfo == null && onRequestMeshcoreOwnerInfo) return;

    const key = `${node.node_id}:anon-basic`;
    if (anonBasicScheduledKeyRef.current === key) return;
    if (anonBasicCompletedKeyRef.current === key) return;
    if (meshcoreAnonBasic?.status === 'ok') {
      anonBasicCompletedKeyRef.current = key;
      return;
    }
    // Owner ANON already carried a clock — runtime reuses it; still request once so cache fills.
    anonBasicScheduledKeyRef.current = key;
    const timer = setTimeout(() => {
      void onRequestMeshcoreAnonBasic(node.node_id)
        .then(() => {
          if (anonBasicScheduledKeyRef.current !== key) return;
          anonBasicScheduledKeyRef.current = null;
          anonBasicCompletedKeyRef.current = key;
        })
        .catch((e: unknown) => {
          console.debug('[renderer/components/NodeDetailModal] catch:', e);
          if (anonBasicScheduledKeyRef.current === key) {
            anonBasicScheduledKeyRef.current = null;
            anonBasicCompletedKeyRef.current = key;
          }
        });
    }, MESHCORE_OWNER_INFO_FETCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      if (anonBasicScheduledKeyRef.current === key) {
        anonBasicScheduledKeyRef.current = null;
      }
    };
  }, [
    ownerInfoSupported,
    isConnected,
    node,
    meshcoreOwnerInfo,
    meshcoreAnonBasic,
    onRequestMeshcoreAnonBasic,
    onRequestMeshcoreOwnerInfo,
  ]);

  const refreshAnonBasic = () => {
    if (!onRequestMeshcoreAnonBasic || node == null) return;
    setAnonBasicRefreshing(true);
    anonBasicScheduledKeyRef.current = null;
    void onRequestMeshcoreAnonBasic(node.node_id, { force: true })
      .then(() => {
        anonBasicCompletedKeyRef.current = `${node.node_id}:anon-basic`;
      })
      .catch((e: unknown) => {
        console.debug('[renderer/components/NodeDetailModal] catch:', e);
      })
      .finally(() => {
        setAnonBasicRefreshing(false);
      });
  };

  useEffect(() => {
    if (protocol !== 'meshcore' || !node) {
      setContactOnRadio(null);
      setRadioContactCount(null);
      setContactPubkey(null);
      return;
    }
    let cancelled = false;
    const syncHex = resolveMeshcoreDestinationPubKeyHexSync(node.node_id, {
      storePublicKey: storeContactPublicKey,
      storePublicKeyHex: storeContactPublicKeyHex,
      meshNodePublicKeyHex: node.public_key_hex,
    });
    const fetchStatus = async () => {
      try {
        const contact = await window.electronAPI.db.getMeshcoreContactById(
          meshcoreDbId,
          node.node_id,
        );
        if (!cancelled) {
          if (contact && 'on_radio' in contact) {
            // on_radio: 1 = on radio, 0 = only in DB, null = treat as on radio (legacy data)
            setContactOnRadio(contact.on_radio !== 0);
          } else {
            setContactOnRadio(true);
          }
          let dbHex: string | null = null;
          if (contact?.public_key) {
            const fromDb = meshcoreFullPubKeyBytesFromContactDbHex(contact.public_key);
            if (fromDb && pubkeyToNodeId(fromDb) === node.node_id) {
              dbHex = meshcorePublicKeyToHex(fromDb);
            }
          }
          setContactPubkey(syncHex ?? dbHex);
        }
      } catch (e: unknown) {
        console.debug('[renderer/components/NodeDetailModal] catch:', e);

        if (!cancelled) {
          setContactOnRadio(null);
          setContactPubkey(syncHex);
        }
      }
      try {
        const count = await window.electronAPI.db.getMeshcoreContactCount(meshcoreDbId);
        if (!cancelled) {
          setRadioContactCount(count);
        }
      } catch (e: unknown) {
        console.debug('[renderer/components/NodeDetailModal] catch:', e);

        if (!cancelled) setRadioContactCount(null);
      }
    };
    void fetchStatus();
    return () => {
      cancelled = true;
    };
  }, [protocol, node, storeContactPublicKey, storeContactPublicKeyHex, meshcoreDbId]);

  // Align with MESHCORE_TRACE_PING_TOTAL_TIMEOUT_MS (queue + tracePath in useMeshcoreRuntime)
  useEffect(() => {
    if (!traceRoutePending) return;
    const timer = setTimeout(
      () => {
        setTraceRoutePending(false);
        setActionStatus(t('nodeDetailModal.traceRouteTimedOut'));
      },
      Math.max(MESHCORE_TRACE_PING_TOTAL_TIMEOUT_MS, TRACE_ROUTE_UI_TIMEOUT_MS),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [traceRoutePending, t]);

  const noiseFloorTrendNodeId = node?.node_id;
  const noiseFloorTrendIsOurNode =
    noiseFloorTrendNodeId != null && noiseFloorTrendNodeId === homeNode?.node_id;
  const noiseFloorTrendReading = noiseFloorTrendIsOurNode
    ? meshcoreLocalStats?.noiseFloor
    : meshcoreRepeaterStatus?.noiseFloor;
  const noiseFloorTrendObservedAt = noiseFloorTrendIsOurNode
    ? meshcoreLocalStats?.fetchedAt
    : meshcoreRepeaterStatus?.fetchedAt;
  useMeshcoreNoiseFloorTrend({
    enabled: isMeshcoreProtocol && noiseFloorTrendNodeId != null,
    nodeId: noiseFloorTrendNodeId,
    noiseFloor: noiseFloorTrendReading,
    observedAt: noiseFloorTrendObservedAt,
    pollRemote:
      isMeshcoreProtocol &&
      !noiseFloorTrendIsOurNode &&
      isConnected &&
      showRepeaterStats &&
      meshcoreRepeaterStatus != null &&
      hasRepeaterStatus &&
      typeof onRequestRepeaterStatus === 'function',
    onRequestRepeaterStatus,
  });

  if (!node) return null;

  const hexId = formatMeshtasticNodeId(node.node_id);
  const awaitingNodeInfo =
    protocol === 'meshtastic' && meshtasticNodeAwaitingNodeInfo(node, { isConnected });
  const displayName =
    protocol === 'meshcore'
      ? meshcoreContactDisplayName(node.node_id, node.long_name)
      : protocol === 'meshcom'
        ? node.long_name || node.short_name || hexId
        : node.short_name || node.long_name || hexId;
  const isOurNode = node.node_id === homeNode?.node_id;
  const bearingRange = isOurNode
    ? null
    : nodeBearingRange(
        ourPositionReference,
        node,
        positionHistory?.get(node.node_id),
        getDistanceUnit(),
        i18n.language,
      );
  const nodeStatus = getNodeStatus(node.last_heard, nodeStaleThresholdMs, nodeOfflineThresholdMs);
  const nodeStatusUi =
    nodeStatus === 'online'
      ? {
          label: t('nodeDetailModal.statusOnline'),
          dotClass: 'bg-brand-green',
          textClass: 'text-brand-green',
        }
      : nodeStatus === 'stale'
        ? {
            label: t('nodeDetailModal.statusStale'),
            dotClass: 'bg-violet-400',
            textClass: 'text-violet-300',
          }
        : {
            label: t('nodeDetailModal.statusOffline'),
            dotClass: 'bg-ink-400',
            textClass: 'text-ink-300',
          };

  const headerHardwareSubtitle =
    protocol === 'meshtastic'
      ? meshtasticHwModelDisplay(node.hw_model)
      : protocol === 'meshcom'
        ? meshcomHwDisplay(node.hw_model)
        : protocol === 'meshcore' && isOurNode && meshcoreManufacturerModel
          ? meshcoreManufacturerModel
          : node.hw_model?.trim() || null;

  const headerHopsDisplay =
    protocol === 'meshcore' && meshcoreTraceResult != null
      ? meshcoreTracePathLenToHops(meshcoreTraceResult.pathLen)
      : node.hops_away;

  const handleRequestPosition = async () => {
    setPositionRequestedAt(Date.now());
    setActionStatus(t('nodeDetailModal.requestingPosition'));
    try {
      await onRequestPosition?.(node.node_id);
    } catch (e) {
      console.warn('mcL0473 [NodeDetailModal] request position failed ' + errLikeToLogString(e));
      setPositionRequestedAt(null);
      setActionStatus(t('nodeDetailModal.positionRequestFailed'));
    }
  };

  const handleTraceRoute = async () => {
    setTraceRoutePending(true);
    setActionStatus(t('nodeDetailModal.traceRouteRequested'));
    try {
      await onTraceRoute?.(node.node_id);
    } finally {
      setTraceRoutePending(false);
    }
  };

  const traceHardDisabled = !isConnected;
  const traceBlockReason = !isConnected ? t('nodeDetailModal.connectRadioFirst') : null;

  const closeLabel = variant === 'pane' ? t('nodeDetailModal.closePane') : t('aria.closeDialog');
  // Omitted for the directly connected node (no position / trace / message to self).
  const actionsRow = isOurNode ? null : (
    <div
      className={`border-ink-800 flex flex-wrap items-center gap-2 px-5 py-3 ${
        variant === 'pane' ? 'border-b' : 'border-t'
      }`}
    >
      {protocol !== 'meshcore' && (
        <button
          type="button"
          onClick={handleRequestPosition}
          disabled={!isConnected || positionRequestedAt !== null}
          className={buttonClassName('secondary', 'md', 'min-w-[8rem] flex-1')}
        >
          {t('nodeDetailModal.requestPosition')}
        </button>
      )}
      {traceHardDisabled && traceBlockReason ? (
        <HelpTooltip text={traceBlockReason}>
          <span className="inline-flex min-w-[8rem] flex-1">
            <button
              type="button"
              onClick={handleTraceRoute}
              disabled
              className="bg-secondary-dark text-ink-200 min-w-[8rem] flex-1 cursor-not-allowed rounded-lg px-3 py-2 text-sm font-medium opacity-40"
            >
              {traceRoutePending
                ? t('nodeDetailModal.tracingEllipsis')
                : t('nodeDetailModal.traceRoute')}
            </button>
          </span>
        </HelpTooltip>
      ) : (
        <button
          type="button"
          onClick={handleTraceRoute}
          disabled={false}
          className={buttonClassName('secondary', 'md', 'min-w-[8rem] flex-1')}
        >
          {traceRoutePending
            ? t('nodeDetailModal.tracingEllipsis')
            : t('nodeDetailModal.traceRoute')}
        </button>
      )}
      {onRequestRepeaterStatus && (
        <button
          type="button"
          onClick={async () => {
            if (!(await ensureRemoteRpcAccess(node.node_id, node.hw_model, 'admin'))) return;
            repeaterStatsWantedRef.current = true;
            setRepeaterStatusPending(true);
            setActionStatus(t('nodeDetailModal.requestingStatus'));
            try {
              await onRequestRepeaterStatus(node.node_id);
              setActionStatus(null);
            } catch (e) {
              console.warn(
                'mcL0474 [NodeDetailModal] requestRepeaterStatus failed ' + errLikeToLogString(e),
              );
              setActionStatus(
                e instanceof Error ? e.message : t('nodeDetailModal.statusRequestFailed'),
              );
            } finally {
              setRepeaterStatusPending(false);
            }
          }}
          disabled={!isConnected || repeaterStatusPending}
          className={buttonClassName('secondary', 'md', 'min-w-[8rem] flex-1')}
        >
          {repeaterStatusPending
            ? t('nodeDetailModal.requestingEllipsis')
            : t('nodeDetailModal.requestStatus')}
        </button>
      )}
      {protocol === 'meshcore' && onRequestTelemetry && (
        <button
          type="button"
          title={t('nodeDetailModal.cayenneLppTitle')}
          aria-label={t('nodeDetailModal.sensorTelemetryLpp')}
          onClick={async () => {
            if (!(await ensureRemoteRpcAccess(node.node_id, node.hw_model, 'admin'))) return;
            setTelemetryPending(true);
            setActionStatus(t('nodeDetailModal.requestingSensorTelemetry'));
            try {
              await onRequestTelemetry(node.node_id);
              setActionStatus(null);
            } catch (e) {
              console.warn(
                'mcL0475 [NodeDetailModal] requestTelemetry failed ' + errLikeToLogString(e),
              );
              setActionStatus(
                e instanceof Error
                  ? e.message
                  : t('nodeDetailModal.telemetryFailed', { message: String(e) }),
              );
            } finally {
              setTelemetryPending(false);
            }
          }}
          disabled={!isConnected || telemetryPending}
          className={buttonClassName('secondary', 'md', 'min-w-[8rem] flex-1')}
        >
          {telemetryPending
            ? t('nodeDetailModal.requestingEllipsis')
            : t('nodeDetailModal.sensorTelemetryButton')}
        </button>
      )}
      {protocol === 'meshcore' &&
        onRequestNeighbors &&
        (node.hw_model === 'Repeater' || node.hw_model === 'Room') && (
          <button
            type="button"
            onClick={async () => {
              if (
                node.hops_away != null &&
                node.hops_away >= MESHCORE_NEIGHBORS_MAX_RECOMMENDED_HOPS
              ) {
                return;
              }
              if (!(await ensureRemoteRpcAccess(node.node_id, node.hw_model, 'admin'))) return;
              setNeighborsPending(true);
              setActionStatus(t('nodeDetailModal.requestingNeighbors'));
              try {
                await onRequestNeighbors(node.node_id);
                setActionStatus(null);
              } catch (e) {
                console.warn(
                  'mcL0476 [NodeDetailModal] requestNeighbors failed ' + errLikeToLogString(e),
                );
                setActionStatus(
                  e instanceof Error
                    ? e.message
                    : t('nodeDetailModal.neighborsFailed', { message: String(e) }),
                );
              } finally {
                setNeighborsPending(false);
              }
            }}
            disabled={
              !isConnected ||
              neighborsPending ||
              (node.hops_away != null && node.hops_away >= MESHCORE_NEIGHBORS_MAX_RECOMMENDED_HOPS)
            }
            title={
              node.hops_away != null && node.hops_away >= MESHCORE_NEIGHBORS_MAX_RECOMMENDED_HOPS
                ? t('nodeDetailModal.neighborsHopTooFar', {
                    hops: MESHCORE_NEIGHBORS_MAX_RECOMMENDED_HOPS,
                  })
                : undefined
            }
            className={buttonClassName('secondary', 'md', 'min-w-[8rem] flex-1')}
          >
            {neighborsPending
              ? t('nodeDetailModal.requestingEllipsis')
              : t('nodeDetailModal.getNeighbors')}
          </button>
        )}
      {onOpenRoom && protocol === 'meshcore' && node.hw_model === 'Room' && (
        <button
          type="button"
          onClick={() => {
            onOpenRoom(node.node_id);
            onClose();
          }}
          disabled={!isConnected || !contactPubkey}
          title={!contactPubkey ? t('nodeDetailModal.messageNoKeyTitle') : undefined}
          className={buttonClassName(
            'primary',
            'md',
            // Pane: the primary action leads, full width, above the secondary ones.
            variant === 'pane' ? 'order-first basis-full' : 'min-w-[8rem] flex-1',
          )}
        >
          {t('nodeDetailModal.openRoomButton')}
        </button>
      )}
      {onMessageNode &&
        !(protocol === 'meshcore' && isMeshcoreDmExcludedHwModel(node.hw_model)) && (
          <button
            type="button"
            onClick={() => {
              onMessageNode(node.node_id);
              onClose();
            }}
            disabled={!isConnected || (protocol === 'meshcore' && !contactPubkey)}
            title={
              protocol === 'meshcore' && !contactPubkey
                ? t('nodeDetailModal.messageNoKeyTitle')
                : undefined
            }
            className={buttonClassName(
              'primary',
              'md',
              // Pane: the primary action leads, full width, above the secondary ones.
              variant === 'pane' ? 'order-first basis-full' : 'min-w-[8rem] flex-1',
            )}
          >
            {t('nodeDetailModal.messageButton')}
          </button>
        )}
      {onToggleFriend &&
        onMessageNode &&
        !(protocol === 'meshcore' && isMeshcoreDmExcludedHwModel(node.hw_model)) && (
          <button
            type="button"
            onClick={() => {
              onToggleFriend(node.node_id, !isFriend);
            }}
            aria-label={
              isFriend
                ? t('friends.removeAria', {
                    name: node.long_name || node.short_name || String(node.node_id),
                  })
                : t('friends.addAria', {
                    name: node.long_name || node.short_name || String(node.node_id),
                  })
            }
            className={buttonClassName('secondary', 'md', variant === 'pane' ? 'basis-full' : '')}
          >
            {isFriend ? t('friends.removeFromFriends') : t('friends.add')}
          </button>
        )}
      {protocol === 'meshcore' && onExportContact && (
        <button
          type="button"
          onClick={async () => {
            if (!(await ensureRemoteRpcAccess(node.node_id, node.hw_model, 'admin'))) return;
            setExportContactPending(true);
            setActionStatus(t('nodeDetailModal.exportingContact'));
            try {
              const advert = await onExportContact(node.node_id);
              if (advert) {
                const blob = new Blob([advert.buffer as ArrayBuffer], {
                  type: 'application/octet-stream',
                });
                downloadBlob(blob, `contact-${node.node_id.toString(16)}.bin`);
                setActionStatus(null);
              } else {
                setActionStatus(t('nodeDetailModal.noPublicKeyAvailable'));
              }
            } catch (e) {
              console.warn(
                'mcL0477 [NodeDetailModal] exportContact failed ' + errLikeToLogString(e),
              );
              setActionStatus(e instanceof Error ? e.message : t('nodeDetailModal.exportFailed'));
            } finally {
              setExportContactPending(false);
            }
          }}
          disabled={!isConnected || exportContactPending}
          className={buttonClassName('secondary', 'md', 'min-w-[8rem] flex-1')}
        >
          {exportContactPending
            ? t('nodeDetailModal.exportingEllipsis')
            : t('nodeDetailModal.exportContact')}
        </button>
      )}
      {protocol === 'meshcore' && onShareContact && (
        <button
          type="button"
          onClick={async () => {
            if (!(await ensureRemoteRpcAccess(node.node_id, node.hw_model, 'admin'))) return;
            setShareContactPending(true);
            setActionStatus(t('nodeDetailModal.sharingContact'));
            try {
              const success = await onShareContact(node.node_id);
              setActionStatus(
                success ? t('nodeDetailModal.shareContactSent') : t('nodeDetailModal.shareFailed'),
              );
            } catch (e) {
              console.warn(
                'mcL0478 [NodeDetailModal] shareContact failed ' + errLikeToLogString(e),
              );
              setActionStatus(e instanceof Error ? e.message : t('nodeDetailModal.shareFailed'));
            } finally {
              setShareContactPending(false);
            }
          }}
          disabled={!isConnected || shareContactPending}
          className={buttonClassName('secondary', 'md', 'min-w-[8rem] flex-1')}
        >
          {shareContactPending
            ? t('nodeDetailModal.sharingEllipsis')
            : t('nodeDetailModal.shareContact')}
        </button>
      )}
      {isMeshcoreProtocol && meshcoreContactQrUri ? (
        <button
          type="button"
          onClick={() => {
            setShowMeshcoreContactQr((v) => !v);
          }}
          aria-label={t('nodeDetailModal.shareContactQrAria')}
          className={buttonClassName('secondary', 'md', 'min-w-[8rem] flex-1')}
        >
          {t('nodeDetailModal.shareContactQr')}
        </button>
      ) : null}
      {isMeshcoreProtocol && showMeshcoreContactQr && meshcoreContactQrUri ? (
        <div className="w-full pt-2">
          <QrCodeImage
            value={meshcoreContactQrUri}
            size={160}
            ariaLabel={t('nodeDetailModal.shareContactQrAria')}
          />
        </div>
      ) : null}
      {protocol === 'meshcore' && contactPubkey && contactOnRadio === false && (
        <button
          type="button"
          onClick={async () => {
            setAddRemoveLoading(true);
            setActionStatus(t('nodeDetailModal.addingToRadio'));
            try {
              await window.electronAPI.db.saveMeshcoreContact({
                identity_id: meshcoreDbId,
                node_id: node.node_id,
                public_key: contactPubkey,
                on_radio: 1,
                last_synced_from_radio: new Date().toISOString(),
              });
              setContactOnRadio(true);
              // Refresh count
              const count = await window.electronAPI.db.getMeshcoreContactCount(meshcoreDbId);
              setRadioContactCount(count);
              setActionStatus(null);
            } catch (e) {
              console.warn('mcL0479 [NodeDetailModal] addToRadio failed ' + errLikeToLogString(e));
              setActionStatus(
                e instanceof Error ? e.message : t('nodeDetailModal.addToRadioFailed'),
              );
            } finally {
              setAddRemoveLoading(false);
            }
          }}
          disabled={!isConnected || addRemoveLoading}
          className={buttonClassName('secondary', 'md', 'min-w-[8rem] flex-1')}
        >
          {addRemoveLoading ? t('nodeDetailModal.addingEllipsis') : t('nodeDetailModal.addToRadio')}
        </button>
      )}
      {protocol === 'meshcore' && contactPubkey && contactOnRadio === true && (
        <button
          type="button"
          onClick={async () => {
            setAddRemoveLoading(true);
            setActionStatus(t('nodeDetailModal.removingFromRadio'));
            try {
              await window.electronAPI.db.saveMeshcoreContact({
                identity_id: meshcoreDbId,
                node_id: node.node_id,
                public_key: contactPubkey,
                on_radio: 0,
              });
              setContactOnRadio(false);
              // Refresh count
              const count = await window.electronAPI.db.getMeshcoreContactCount(meshcoreDbId);
              setRadioContactCount(count);
              setActionStatus(null);
            } catch (e) {
              console.warn(
                'mcL0480 [NodeDetailModal] removeFromRadio failed ' + errLikeToLogString(e),
              );
              setActionStatus(
                e instanceof Error ? e.message : t('nodeDetailModal.removeFromRadioFailed'),
              );
            } finally {
              setAddRemoveLoading(false);
            }
          }}
          disabled={!isConnected || addRemoveLoading}
          className={buttonClassName('danger', 'md', 'min-w-[8rem] flex-1')}
        >
          {addRemoveLoading
            ? t('nodeDetailModal.removingEllipsis')
            : t('nodeDetailModal.removeFromRadio')}
        </button>
      )}
    </div>
  );
  // Contact Cards linking stays available for the local radio node (RF actions above do not).
  const teamSuggestRow =
    protocol === 'meshtastic' || protocol === 'meshcore' || protocol === 'meshcom' ? (
      <div
        className={`border-ink-800 flex flex-wrap items-center gap-2 px-5 py-3 ${
          variant === 'pane' ? 'border-b' : actionsRow ? '' : 'border-t'
        }`}
      >
        <button
          type="button"
          onClick={() => {
            const loraProtocol =
              protocol === 'meshcore'
                ? 'meshcore'
                : protocol === 'meshcom'
                  ? 'meshcom'
                  : 'meshtastic';
            const pubkeyHex =
              contactPubkey ??
              node.public_key_hex ??
              (storeContactPublicKey ? meshcorePublicKeyToHex(storeContactPublicKey) : null);
            void import('@/renderer/lib/teamRoster/durableKey')
              .then(({ teamLinkFromLoraNode }) => {
                const candidate = teamLinkFromLoraNode({
                  protocol: loraProtocol,
                  nodeId: node.node_id,
                  longName: node.long_name,
                  shortName: node.short_name,
                  publicKeyHex: pubkeyHex,
                  callsign:
                    loraProtocol === 'meshcom'
                      ? meshcomCallForNodeId(node.node_id) || node.long_name || node.short_name
                      : undefined,
                  identityId: getIdentityIdForProtocol(loraProtocol),
                });
                if (!candidate) {
                  addToast(t('teamRoster.linkFailed'), 'error');
                  return;
                }
                setSuggestTeam({ candidate, preferSelf: isOurNode });
              })
              .catch((e: unknown) => {
                console.warn(
                  'mcL0481 [NodeDetailModal] team link helper failed ' + errLikeToLogString(e),
                );
                addToast(t('teamRoster.linkFailed'), 'error');
              });
          }}
          className={buttonClassName('secondary', 'md', 'min-w-[8rem] flex-1')}
          aria-label={t('teamRoster.suggestButton')}
        >
          {t('teamRoster.suggestButton')}
        </button>
      </div>
    ) : null;
  const suggestTeamContactModal =
    suggestTeam != null ? (
      <SuggestToTeamContactModalLazy
        candidate={suggestTeam.candidate}
        preferSelf={suggestTeam.preferSelf}
        onClose={() => {
          setSuggestTeam(null);
        }}
      />
    ) : null;
  const detailContent = (
    <>
      {/* Header — wrap so Watch/Block do not crush identity in the narrow map pane. */}
      <div
        className="border-ink-800 flex shrink-0 flex-wrap items-start justify-between gap-y-2 border-b px-5 py-4"
        data-testid="node-detail-header"
      >
        <div className="min-w-0 flex-1 basis-48" data-testid="node-detail-identity">
          <div className="flex items-center gap-2">
            <h3 id="node-modal-title" className="text-ink-100 truncate text-lg font-semibold">
              {displayName}
            </h3>
            {nodeIsBot && <BotBadge />}
            {mqttIgnoredNodes.has(node.node_id) && (
              <span className="text-2xs shrink-0 rounded border border-orange-500/30 bg-orange-500/20 px-1.5 py-0.5 font-medium text-orange-300">
                {t('nodeDetailModal.mqttIgnoredBadge')}
              </span>
            )}
            {awaitingNodeInfo && (
              <span
                className="text-2xs shrink-0 rounded border border-indigo-500/30 bg-indigo-500/20 px-1.5 py-0.5 font-medium text-indigo-300"
                title={t('nodeDetailModal.nodeIncomplete')}
              >
                {t('nodeDetailModal.loadingBadge')}
              </span>
            )}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2" data-testid="node-detail-meta">
            {showsNodeNumHexId && <span className="text-muted font-mono text-xs">{hexId}</span>}
            {headerHopsDisplay != null && (
              <span
                className={`text-xs ${headerHopsDisplay === 0 ? 'text-bright-green' : 'text-ink-400'}`}
                title={
                  protocol === 'meshcore' && meshcoreTraceResult != null
                    ? t('nodeDetailModal.hopsFromTraceTitle')
                    : t('nodeDetailModal.hopsFromRoutingTitle')
                }
              >
                {t('nodeDetailModal.hopLabel', { count: headerHopsDisplay })}
              </span>
            )}
            {headerHardwareSubtitle != null && (
              <span className="text-muted text-xs">{headerHardwareSubtitle}</span>
            )}
            {/* MeshCore contact status badges */}
            {protocol === 'meshcore' && contactPubkey && (
              <span
                className="text-2xs shrink-0 rounded border border-green-500/30 bg-green-500/20 px-1.5 py-0.5 font-medium text-green-300"
                title={
                  isMeshcoreDmExcludedHwModel(node.hw_model)
                    ? t('nodeDetailModal.hasPublicKeyNoDm')
                    : t('nodeDetailModal.hasPublicKey')
                }
              >
                <span className="inline-flex items-center gap-1">
                  <KeyRound aria-hidden className="h-3 w-3" size={12} />
                  {isMeshcoreDmExcludedHwModel(node.hw_model)
                    ? t('nodeDetailModal.keyBadge')
                    : 'DM'}
                </span>
              </span>
            )}
            {protocol === 'meshcore' &&
              node.node_id >= MESHCORE_CHAT_STUB_ID_MIN &&
              node.node_id <= MESHCORE_CHAT_STUB_ID_MAX && (
                <span
                  className="text-2xs shrink-0 rounded border border-indigo-500/30 bg-indigo-500/20 px-1.5 py-0.5 font-medium text-indigo-300"
                  title={t('nodeDetailModal.chatOnlyNode')}
                >
                  {t('nodeDetailModal.chatBadge')}
                </span>
              )}
            {protocol === 'meshcore' && contactOnRadio === false && contactPubkey && (
              <span
                className="text-2xs shrink-0 rounded border border-orange-500/30 bg-orange-500/20 px-1.5 py-0.5 font-medium text-orange-300"
                title={t('nodeDetailModal.dbOnlyContact')}
              >
                {t('nodeDetailModal.onlyInDbBadge')}
              </span>
            )}
            {protocol === 'meshcore' && contactOnRadio === true && contactPubkey && (
              <span
                className="text-2xs shrink-0 rounded border border-green-500/30 bg-green-500/20 px-1.5 py-0.5 font-medium text-green-300"
                title={t('nodeDetailModal.syncedContact')}
              >
                {t('nodeDetailModal.syncedBadge')}
              </span>
            )}
            {protocol === 'meshcore' && contactOnRadio === true && !contactPubkey && (
              <span
                className="text-2xs shrink-0 rounded border border-indigo-500/30 bg-indigo-500/20 px-1.5 py-0.5 font-medium text-indigo-300"
                title={t('nodeDetailModal.radioOnlyContact')}
              >
                {t('nodeDetailModal.onRadioBadge')}
              </span>
            )}
            {protocol === 'meshcore' &&
              radioContactCount !== null &&
              !meshcoreReportedMaxContactsIsProtocolCeiling(radioContactThresholds.max) &&
              radioContactCount >= radioContactThresholds.critical && (
                <span
                  className="text-2xs shrink-0 rounded border border-red-500/30 bg-red-500/20 px-1.5 py-0.5 font-medium text-red-300"
                  title={t('nodeDetailModal.radioCapacityTitle', {
                    current: radioContactCount,
                    max: radioContactThresholds.max,
                  })}
                >
                  <span className="inline-flex items-center gap-1">
                    <TriangleAlert aria-hidden className="h-3 w-3" size={12} />
                    {radioContactCount}/{radioContactThresholds.max}
                  </span>
                </span>
              )}
          </div>
          {bearingRange && (
            <div
              className="text-ink-200 mt-0.5 font-mono text-xs"
              title={t('nodeDetailModal.bearingRangeTitle')}
              data-testid="node-bearing-range"
            >
              {t('nodeDetailModal.bearingRange', {
                bearing: bearingRange.bearing,
                distance: bearingRange.distance,
              })}
            </div>
          )}
          {protocol === 'meshcore' && contactPubkey && (
            <div className="mt-1 flex w-full items-start gap-2" data-testid="node-detail-pubkey">
              <span className="text-muted text-2xs font-mono break-all whitespace-normal">
                {contactPubkey}
              </span>
              <button
                type="button"
                aria-label={t('nodeDetailModal.copyPublicKey')}
                title={t('nodeDetailModal.copyPublicKey')}
                onClick={() => {
                  void writeClipboardText(contactPubkey)
                    .then(() => {
                      setActionStatus(t('nodeDetailModal.publicKeyCopied'));
                    })
                    .catch((e: unknown) => {
                      console.warn(
                        'mcL0482 [NodeDetailModal] copy pubkey failed ' + errLikeToLogString(e),
                      );
                    });
                }}
                className="text-muted hover:text-ink-200 shrink-0 rounded p-0.5"
              >
                <Copy aria-hidden className="h-3.5 w-3.5" size={14} />
              </button>
            </div>
          )}
        </div>
        <div
          className="ml-3 flex max-w-full flex-col items-end gap-1"
          data-testid="node-detail-header-actions"
        >
          <div className="flex flex-wrap items-center justify-end gap-1">
            <WatchToggleButton nodeId={node.node_id} />
            <LoraBlockButton
              protocol={protocol}
              nodeId={node.node_id}
              nodeName={node.long_name || node.short_name || String(node.node_id)}
              longName={node.long_name}
              publicKeyHex={
                storeContactPublicKey
                  ? meshcorePublicKeyToHex(storeContactPublicKey)
                  : node.public_key_hex
              }
            />
            <button
              type="button"
              onClick={() => {
                onToggleFavorite(node.node_id, !node.favorited);
              }}
              className="hover:bg-secondary-dark shrink-0 rounded-lg p-1.5 transition-colors"
              aria-label={
                node.favorited
                  ? t('nodeDetailModal.removeFromFavorites')
                  : t('nodeDetailModal.addToFavorites')
              }
              aria-pressed={node.favorited}
            >
              <Star
                aria-hidden
                size={20}
                className={`h-5 w-5 ${node.favorited ? 'fill-current text-yellow-400' : 'text-muted hover:text-yellow-400'}`}
              />
            </button>
            <button
              type="button"
              ref={closeButtonRef}
              onClick={onClose}
              aria-label={closeLabel}
              title={closeLabel}
              {...{ [PARENT_HOVER_ATTR]: '' }}
              className="hover:bg-secondary-dark text-muted hover:text-ink-200 shrink-0 rounded-lg p-1.5 transition-colors"
            >
              <X aria-hidden className="h-5 w-5" trigger={parentIconTrigger} size={20} />
            </button>
          </div>
          <span
            className={`text-label flex items-center gap-1 font-medium ${nodeStatusUi.textClass}`}
            title={t('nodeDetailModal.currentNodeStatus')}
          >
            <span className={`inline-block h-2 w-2 rounded-full ${nodeStatusUi.dotClass}`} />
            {nodeStatusUi.label}
          </span>
        </div>
      </div>

      {/* Pane: actions right under the header, where Message and Trace are expected (Option B). */}
      {variant === 'pane' && actionsRow}
      {variant === 'pane' && teamSuggestRow}

      {/* Body + footer actions — single scroll region so remote admin and controls stay reachable */}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="px-5 py-3">
          <NodeInfoBody
            node={node}
            homeNode={homeNode}
            traceRouteHops={isOurNode ? undefined : traceRouteHops}
            onShowTraceRouteOnMap={
              isOurNode || !onShowTraceRouteOnMap
                ? undefined
                : () => {
                    onShowTraceRouteOnMap(node.node_id);
                  }
            }
            nodes={nodes}
            useFahrenheit={useFahrenheit}
            protocol={protocol}
            meshcoreManufacturerModel={meshcoreManufacturerModel}
            positionHistory={positionHistory}
            onShowOnMap={onShowOnMap}
            awaitingNodeInfo={awaitingNodeInfo}
            mqttConnected={mqttConnected}
            radioConnected={radioConnected}
          />

          {ownerInfoSupported && (
            <section className="border-ink-700 bg-ink-950/40 mt-3 space-y-2 rounded-lg border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-ink-300 text-xs font-semibold">
                  {t('nodeDetailModal.ownerInfoHeading')}
                </h4>
                <button
                  type="button"
                  disabled={!isConnected || ownerInfoRefreshing}
                  onClick={refreshOwnerInfo}
                  aria-label={t('nodeDetailModal.ownerInfoRefresh')}
                  className="border-ink-600 bg-ink-800 text-ink-200 hover:bg-ink-700 rounded border px-2 py-1 text-xs disabled:opacity-50"
                >
                  {t('nodeDetailModal.ownerInfoRefresh')}
                </button>
              </div>
              {meshcoreOwnerInfo == null ? (
                <p className="text-muted text-xs">
                  {ownerInfoDeferred
                    ? t('nodeDetailModal.ownerInfoDeferred')
                    : t('nodeDetailModal.ownerInfoLoading')}
                </p>
              ) : meshcoreOwnerInfo.status === 'ok' && meshcoreOwnerInfo.text != null ? (
                <div className="space-y-1">
                  {meshcoreOwnerInfoLines(meshcoreOwnerInfo.text).map((line, index) => (
                    <span
                      key={`${index}:${line}`}
                      className="text-ink-200 block text-xs wrap-anywhere whitespace-pre-wrap"
                    >
                      {line}
                    </span>
                  ))}
                  <p className="text-muted text-xs">
                    {t('nodeDetailModal.ownerInfoReadAt', {
                      time: formatDisplayTime(meshcoreOwnerInfo.fetchedAt, {
                        use24Hour: use24HourTime,
                      }),
                    })}
                  </p>
                </div>
              ) : meshcoreOwnerInfo.status === 'empty' ? (
                <p className="text-muted text-xs">{t('nodeDetailModal.ownerInfoEmpty')}</p>
              ) : meshcoreOwnerInfo.status === 'unsupported' ? (
                <p className="text-muted text-xs">{t('nodeDetailModal.ownerInfoUnsupported')}</p>
              ) : meshcoreOwnerInfo.status === 'needs-password' ? (
                <p className="text-muted text-xs">
                  {node.hw_model === 'Room'
                    ? t('nodeDetailModal.ownerInfoNeedsRoomPassword')
                    : t('nodeDetailModal.ownerInfoNeedsPassword')}
                </p>
              ) : (
                <p className="text-muted text-xs" title={meshcoreOwnerInfo.reason}>
                  {t('nodeDetailModal.ownerInfoReadFailed')}
                </p>
              )}
              {(meshcoreAnonBasic != null || onRequestMeshcoreAnonBasic) && (
                <div className="border-ink-700 space-y-1 border-t pt-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h5 className="text-ink-300 text-xs font-semibold">
                      {t('nodeDetailModal.anonBasicHeading')}
                    </h5>
                    {onRequestMeshcoreAnonBasic && (
                      <button
                        type="button"
                        disabled={!isConnected || anonBasicRefreshing}
                        onClick={refreshAnonBasic}
                        aria-label={t('nodeDetailModal.anonBasicRefresh')}
                        className="border-ink-600 bg-ink-800 text-ink-200 hover:bg-ink-700 rounded border px-2 py-1 text-xs disabled:opacity-50"
                      >
                        {t('nodeDetailModal.anonBasicRefresh')}
                      </button>
                    )}
                  </div>
                  {meshcoreAnonBasic == null ? (
                    <p className="text-muted text-xs">{t('nodeDetailModal.anonBasicLoading')}</p>
                  ) : meshcoreAnonBasic.status === 'ok' && meshcoreAnonBasic.clock != null ? (
                    <div className="space-y-1">
                      <p className="text-ink-200 text-xs">
                        {t('nodeDetailModal.anonBasicClock', {
                          time: formatDisplayTime(meshcoreAnonBasic.clock * 1000, {
                            use24Hour: use24HourTime,
                          }),
                          skew: meshcoreAnonClockSkewSeconds(
                            meshcoreAnonBasic.clock,
                            meshcoreAnonBasic.fetchedAt,
                          ),
                        })}
                      </p>
                      {meshcoreAnonBasic.forwardingDisabled === true ? (
                        <p className="text-xs text-orange-400">
                          {t('nodeDetailModal.anonBasicForwardingDisabled')}
                        </p>
                      ) : null}
                      {meshcoreAnonBasic.bridgeKind === 'uart' ? (
                        <p className="text-muted text-xs">
                          {t('nodeDetailModal.anonBasicBridgeUart')}
                        </p>
                      ) : meshcoreAnonBasic.bridgeKind === 'espnow' ? (
                        <p className="text-muted text-xs">
                          {t('nodeDetailModal.anonBasicBridgeEspNow')}
                        </p>
                      ) : null}
                    </div>
                  ) : meshcoreAnonBasic.status === 'error' ? (
                    <p className="text-muted text-xs" title={meshcoreAnonBasic.reason}>
                      {t('nodeDetailModal.anonBasicReadFailed')}
                    </p>
                  ) : (
                    <p className="text-muted text-xs">
                      {t('nodeDetailModal.anonBasicUnsupported')}
                    </p>
                  )}
                </div>
              )}
            </section>
          )}

          {protocol === 'meshcore' &&
            !isOurNode &&
            (node.hw_model === 'Repeater' || node.hw_model === 'Sensor') && (
              <MeshcoreRepeaterPasswordControls
                nodeId={node.node_id}
                nodeName={node.long_name}
                secretsEpoch={repeaterSecretsEpoch}
                onPromptPassword={promptRepeaterPassword}
                onPromptReadOnlyPassword={promptReadOnlyPassword}
                onSecretsChanged={refreshRepeaterSecrets}
                onStatusMessage={setActionStatus}
              />
            )}

          {protocol === 'meshcore' &&
            !isOurNode &&
            (node.hw_model === 'Repeater' || node.hw_model === 'Room') &&
            meshcoreNeighborError &&
            !showMeshcoreNeighbors && (
              <div className={`mt-3 ${NOTICE_CLASS.error}`}>
                {translateMeshcoreUserMessage(t, meshcoreNeighborError)}
              </div>
            )}

          {/* MeshCore: trace error */}
          {protocol === 'meshcore' && !isOurNode && meshcorePingError && (
            <div className={`mt-3 ${NOTICE_CLASS.error}`}>
              {translateMeshcoreUserMessage(t, meshcorePingError)}
            </div>
          )}

          {protocol === 'meshcore' && !isOurNode && meshcoreStatusError && !showRepeaterStats && (
            <div className={`mt-3 ${NOTICE_CLASS.error}`}>
              {translateMeshcoreUserMessage(t, meshcoreStatusError)}
            </div>
          )}

          {protocol === 'meshcore' && !isOurNode && meshcoreTelemetryError && !showTelemetry && (
            <div className={`mt-3 ${NOTICE_CLASS.error}`}>
              {translateMeshcoreUserMessage(t, meshcoreTelemetryError)}
            </div>
          )}

          {/* MeshCore: best-ranked saved path (not necessarily the current radio route) */}
          {protocol === 'meshcore' && !isOurNode && currentRoute && !traceMatchesCurrentRoute && (
            <div className="mt-3 space-y-1">
              <h4 className="text-ink-300 text-xs font-semibold">
                {t('nodeDetailModal.savedPathHeading')}
              </h4>
              <div className="bg-secondary-dark rounded p-2">
                <MeshcoreRouteChain segments={currentRouteSegments} destLabel={node.long_name} />
              </div>
              <p className="text-muted text-xs">{t('nodeDetailModal.savedPathHint')}</p>
            </div>
          )}

          {/* MeshCore: trace path result */}
          {protocol === 'meshcore' && !isOurNode && meshcoreTraceResult && (
            <div className="mt-3 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-ink-300 text-xs font-semibold">
                  {t('nodeDetailModal.pathTraceHeading')}
                </h4>
                <CopyButton
                  size="sm"
                  label={t('common.copyRoute')}
                  text={() =>
                    formatMeshcoreTraceRoute({
                      hops: traceHopRows,
                      destLabel: node.long_name || t('nodeDetailModal.destLabel'),
                      lastSnr: meshcoreTraceResult.lastSnr,
                      hopFallbackLabel: (n) => t('nodeDetailModal.hopNLabel', { n }),
                    })
                  }
                />
              </div>
              <div className="text-ink-400 text-xs">
                {t('nodeDetailModal.hopsLabel')}{' '}
                <span className="text-ink-200 font-mono">
                  {meshcoreTracePathLenToHops(meshcoreTraceResult.pathLen)}
                </span>
              </div>
              <div className="bg-secondary-dark space-y-1 rounded p-2">
                {traceHopRows.map((hop, i) => (
                  <div key={i} className="flex items-center gap-2 text-xs">
                    <span
                      className="text-muted max-w-[10rem] min-w-10 truncate"
                      title={meshcoreHopSegmentTooltip(t, hop)}
                    >
                      {hop.label
                        ? t('nodeDetailModal.hopNameLabel', { name: hop.label })
                        : t('nodeDetailModal.hopNLabel', { n: i + 1 })}
                    </span>
                    <SnrIndicator snr={hop.snr} />
                  </div>
                ))}
                <div className="border-ink-700 flex items-center gap-2 border-t pt-1 text-xs">
                  <span
                    className="text-muted max-w-[10rem] min-w-10 truncate"
                    title={node.long_name}
                  >
                    {node.long_name || t('nodeDetailModal.destLabel')}
                  </span>
                  <SnrIndicator snr={meshcoreTraceResult.lastSnr} />
                </div>
              </div>
              {hasPerHopSnr ? (
                <TraceSnrChart
                  points={[
                    ...traceHopRows.map((hop, i) => ({
                      label: hop.label
                        ? t('nodeDetailModal.hopNameLabel', { name: hop.label })
                        : t('nodeDetailModal.hopNLabel', { n: i + 1 }),
                      snr: hop.snr,
                    })),
                    {
                      label: node.long_name || t('nodeDetailModal.destLabel'),
                      snr: meshcoreTraceResult.lastSnr,
                    },
                  ]}
                />
              ) : null}
              {traceMatchesCurrentRoute && currentRouteSegments.length > 0 ? (
                <div className="pt-1">
                  <MeshcoreRouteChain segments={currentRouteSegments} destLabel={node.long_name} />
                </div>
              ) : null}
            </div>
          )}

          {/* MeshCore: telemetry */}
          {protocol === 'meshcore' && !isOurNode && meshcoreNodeTelemetry && showTelemetry && (
            <div className="mt-3 space-y-1">
              <div className="flex items-center justify-between">
                <h4 className="text-ink-300 text-xs font-semibold">
                  {t('nodeDetailModal.sensorTelemetryHeading')}
                </h4>
                <div className="flex items-center gap-2">
                  <span className="text-muted text-xs">
                    {formatDisplayTime(meshcoreNodeTelemetry.fetchedAt, {
                      use24Hour: use24HourTime,
                    })}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setShowTelemetry(false);
                    }}
                    className="text-muted hover:text-ink-300 text-xs"
                  >
                    {t('common.hide')}
                  </button>
                </div>
              </div>
              <div className="bg-secondary-dark grid grid-cols-2 gap-x-4 gap-y-1 rounded p-2 text-xs">
                {meshcoreNodeTelemetry.temperature !== undefined && (
                  <>
                    <div className="text-muted">{t('nodeDetailModal.temperatureLabel')}</div>
                    <div className="text-ink-200 font-mono">
                      {meshcoreNodeTelemetry.temperature.toFixed(1)} °C
                    </div>
                  </>
                )}
                {meshcoreNodeTelemetry.relativeHumidity !== undefined && (
                  <>
                    <div className="text-muted">{t('nodeDetailModal.humidityLabel')}</div>
                    <div className="text-ink-200 font-mono">
                      {meshcoreNodeTelemetry.relativeHumidity.toFixed(1)} %
                    </div>
                  </>
                )}
                {meshcoreNodeTelemetry.barometricPressure !== undefined && (
                  <>
                    <div className="text-muted">{t('nodeDetailModal.pressureLabel')}</div>
                    <div className="text-ink-200 font-mono">
                      {meshcoreNodeTelemetry.barometricPressure.toFixed(1)} hPa
                    </div>
                  </>
                )}
                {meshcoreNodeTelemetry.voltage !== undefined && (
                  <>
                    <div className="text-muted">{t('nodeDetailModal.voltageLabel')}</div>
                    <div className="text-ink-200 font-mono">
                      {meshcoreNodeTelemetry.voltage.toFixed(2)} V
                    </div>
                  </>
                )}
                {meshcoreNodeTelemetry.gps && (
                  <>
                    <div className="text-muted">{t('nodeDetailModal.gpsLabel')}</div>
                    <div className="text-ink-200 font-mono">
                      {formatCoordPair(
                        meshcoreNodeTelemetry.gps.latitude,
                        meshcoreNodeTelemetry.gps.longitude,
                        coordinateFormat,
                      )}
                    </div>
                  </>
                )}
                {meshcoreNodeTelemetry.entries.length === 0 && (
                  <>
                    <div className="text-muted col-span-2 italic">
                      {t('nodeDetailModal.noLppSensorData')}
                    </div>
                    {node.latitude != null && node.longitude != null ? (
                      <div className="text-muted col-span-2 text-xs">
                        {t('nodeDetailModal.mapPositionFromAdvertNotRequest')}
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            </div>
          )}

          {meshcoreTelemetryPush &&
            !isOurNode &&
            (node.hw_model === 'Sensor' || node.hw_model === 'Repeater') && (
              <div className="mt-3">
                <MeshcoreTelemetryPushSection
                  nodeId={node.node_id}
                  push={meshcoreTelemetryPush}
                  pushRole={node.hw_model === 'Repeater' ? 'repeater' : 'sensor'}
                  hasGps={meshcoreNodeTelemetry?.gps != null}
                  ensureAccess={() => ensureRemoteRpcAccess(node.node_id, node.hw_model, 'admin')}
                  disabled={!isConnected}
                />
              </div>
            )}

          {meshcoreRemoteCli && !isOurNode && node.hw_model === 'Chat' && (
            <div className="mt-3">
              <MeshcoreRemoteCliSection
                nodeId={node.node_id}
                remote={meshcoreRemoteCli.remote}
                history={meshcoreRemoteCli.history}
                onClearHistory={meshcoreRemoteCli.onClearHistory}
                disabled={!isConnected}
              />
            </div>
          )}

          {/* MeshCore: neighbors (from Repeater) */}
          {protocol === 'meshcore' && !isOurNode && meshcoreNeighbors && showMeshcoreNeighbors && (
            <div className="mt-3 space-y-1">
              <div className="flex items-center justify-between">
                <h4 className="text-ink-300 text-xs font-semibold">
                  {t('nodeDetailModal.neighborsHeading', {
                    count: meshcoreNeighbors.totalNeighboursCount,
                  })}
                </h4>
                <NeighborSnrChart
                  bars={meshcoreNeighbors.neighbours.map((nb) => ({
                    label:
                      nb.resolvedNodeId !== 0
                        ? (nodes?.get(nb.resolvedNodeId)?.long_name ??
                          formatMeshtasticNodeId(nb.resolvedNodeId))
                        : nb.prefixHex,
                    snr: nb.snr,
                  }))}
                />
                <button
                  type="button"
                  onClick={() => {
                    setShowMeshcoreNeighbors(false);
                  }}
                  className="text-muted hover:text-ink-300 text-xs"
                >
                  {t('common.hide')}
                </button>
              </div>
              <div className="space-y-1">
                {meshcoreNeighbors.neighbours.map((nb, i) => {
                  const label =
                    nb.resolvedNodeId !== 0
                      ? (nodes?.get(nb.resolvedNodeId)?.long_name ??
                        formatMeshtasticNodeId(nb.resolvedNodeId))
                      : nb.prefixHex;
                  return (
                    <div
                      key={i}
                      className="bg-secondary-dark flex items-center justify-between rounded px-2 py-1 text-xs"
                    >
                      <div>
                        <span className="text-ink-300">{label}</span>
                        <span className="text-muted ml-2">
                          {formatSecondsAgo(nb.heardSecondsAgo, t)}
                        </span>
                      </div>
                      <SnrIndicator snr={nb.snr} />
                    </div>
                  );
                })}
                {meshcoreNeighbors.neighbours.length === 0 && (
                  <div className="text-muted px-2 text-xs italic">
                    {t('nodeDetailModal.noNeighborsReported')}
                  </div>
                )}
                {meshcoreNeighbors.totalNeighboursCount > meshcoreNeighbors.neighbours.length &&
                  meshcoreNeighbors.neighbours.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        void (async () => {
                          if (
                            node.hops_away != null &&
                            node.hops_away >= MESHCORE_NEIGHBORS_MAX_RECOMMENDED_HOPS
                          ) {
                            return;
                          }
                          setNeighborsPending(true);
                          setActionStatus(t('nodeDetailModal.requestingNeighbors'));
                          try {
                            if (
                              !(await ensureRemoteRpcAccess(node.node_id, node.hw_model, 'admin'))
                            ) {
                              setActionStatus(null);
                              return;
                            }
                            const requestOffset =
                              meshcoreNeighborsRef.current?.neighbours.length ?? 0;
                            if (requestOffset <= 0) {
                              setActionStatus(null);
                              return;
                            }
                            await onRequestNeighbors?.(node.node_id, {
                              offset: requestOffset,
                            });
                            setActionStatus(null);
                          } catch (e) {
                            console.warn(
                              'mcL0483 [NodeDetailModal] requestNeighbors load more failed ' +
                                errLikeToLogString(e),
                            );
                            setActionStatus(
                              e instanceof Error
                                ? e.message
                                : t('nodeDetailModal.neighborsFailed', {
                                    message: String(e),
                                  }),
                            );
                          } finally {
                            setNeighborsPending(false);
                          }
                        })();
                      }}
                      disabled={
                        !isConnected ||
                        neighborsPending ||
                        (node.hops_away != null &&
                          node.hops_away >= MESHCORE_NEIGHBORS_MAX_RECOMMENDED_HOPS)
                      }
                      aria-busy={neighborsPending}
                      aria-label={
                        neighborsPending
                          ? t('repeatersPanel.neighborsLoadingMore')
                          : t('repeatersPanel.neighborsLoadMoreAria', {
                              loaded: meshcoreNeighbors.neighbours.length,
                              total: meshcoreNeighbors.totalNeighboursCount,
                            })
                      }
                      className="mt-1 rounded border border-purple-700 bg-purple-900/40 px-2 py-0.5 text-xs font-medium text-purple-300 transition-colors hover:bg-purple-800/60 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {neighborsPending
                        ? t('repeatersPanel.neighborsLoadingMore')
                        : t('repeatersPanel.neighborsLoadMore', {
                            loaded: meshcoreNeighbors.neighbours.length,
                            total: meshcoreNeighbors.totalNeighboursCount,
                          })}
                    </button>
                  )}
              </div>
            </div>
          )}

          {/* Foreign LoRa activity — shown for connected device only; all senders in last 90 min */}
          {isOurNode &&
            (() => {
              const list = getForeignLoraDetectionsList(node.node_id);
              if (list.length === 0) return null;
              return (
                <div className="mt-3 space-y-2">
                  <h4 className="flex items-center gap-1.5 text-xs font-medium text-orange-400">
                    <TriangleAlert aria-hidden className="h-3.5 w-3.5 shrink-0" />
                    {t('diagnosticsPanel.foreignLoraHeading', { count: list.length })}
                  </h4>
                  {list.map((detection, i) => {
                    const minutesAgo = Math.floor((Date.now() - detection.detectedAt) / 60_000);
                    const senderName =
                      detection.longName ??
                      (detection.lastSenderId
                        ? nodes?.get(detection.lastSenderId)?.long_name ||
                          nodes?.get(detection.lastSenderId)?.short_name
                        : undefined);
                    return (
                      <div
                        key={`${detection.packetClass}-${detection.lastSenderId ?? 'na'}-${detection.detectedAt}-${i}`}
                        className="bg-secondary-dark grid grid-cols-2 gap-x-4 gap-y-1 rounded p-2 text-xs"
                      >
                        <div className="text-muted">{t('diagnosticsPanel.foreignClassColumn')}</div>
                        <div className="text-ink-200">
                          {detection.packetClass === 'meshcore'
                            ? t('diagnosticsPanel.foreignClassMeshcore')
                            : detection.packetClass === 'meshtastic'
                              ? t('diagnosticsPanel.foreignClassMeshtastic')
                              : detection.packetClass === 'unknown-lora'
                                ? t('diagnosticsPanel.foreignClassUnknownLora')
                                : detection.packetClass}
                        </div>
                        <div className="text-muted">
                          {t('diagnosticsPanel.foreignProximityColumn')}
                        </div>
                        <div className="text-ink-200">
                          {detection.proximity === 'very-close'
                            ? t('diagnosticsPanel.proximityVeryClose')
                            : detection.proximity === 'nearby'
                              ? t('diagnosticsPanel.proximityNearby')
                              : detection.proximity === 'distant'
                                ? t('diagnosticsPanel.proximityDistant')
                                : detection.proximity === 'unknown'
                                  ? t('diagnosticsPanel.proximityUnknown')
                                  : detection.proximity}
                        </div>
                        <div className="text-muted">
                          {t('diagnosticsPanel.foreignLastSeenColumn')}
                        </div>
                        <div className="text-ink-200">
                          {minutesAgo < 1
                            ? t('common.justNow')
                            : t('common.minutesAgo', { count: minutesAgo })}
                        </div>
                        <div className="text-muted">{t('diagnosticsPanel.foreignCountColumn')}</div>
                        <div className="text-ink-200">{detection.count}×</div>
                        {(detection.rssi !== undefined || detection.snr !== undefined) && (
                          <>
                            <div className="text-muted">{t('nodeDetailModal.signalLabel')}</div>
                            <div className="text-ink-200 font-mono">
                              {detection.rssi !== undefined ? `RSSI ${detection.rssi} dBm` : ''}
                              {detection.rssi !== undefined && detection.snr !== undefined
                                ? ', '
                                : ''}
                              {detection.snr !== undefined
                                ? `SNR ${detection.snr.toFixed(1)} dB`
                                : ''}
                            </div>
                          </>
                        )}
                        {detection.lastSenderId != null && (
                          <>
                            <div className="text-muted">{t('nodeDetailModal.senderLabel')}</div>
                            <div className="text-ink-200 font-mono">
                              {formatMeshtasticNodeId(detection.lastSenderId)}
                              {senderName ? ` (${senderName})` : ''}
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })()}

          {/* MeshCore: repeater status */}
          {protocol === 'meshcore' && !isOurNode && meshcoreRepeaterStatus && showRepeaterStats && (
            <div className="mt-3 space-y-1">
              <div className="flex items-center justify-between">
                <h4 className="text-ink-300 text-xs font-semibold">
                  {t('nodeDetailModal.repeaterStatusHeading')}
                </h4>
                <button
                  type="button"
                  onClick={() => {
                    repeaterStatsWantedRef.current = false;
                    setShowRepeaterStats(false);
                  }}
                  className="text-muted hover:text-ink-300 text-xs"
                >
                  {t('common.hide')}
                </button>
              </div>
              <div className="bg-secondary-dark grid grid-cols-2 gap-x-4 gap-y-1 rounded p-2 text-xs">
                <div className="text-muted">{t('nodeDetailModal.batteryLabel')}</div>
                <div className="text-ink-200 font-mono">
                  {(meshcoreRepeaterStatus.battMilliVolts / 1000).toFixed(2)} V
                </div>
                <div className="text-muted">{t('nodeDetailModal.noiseFloorLabel')}</div>
                <div className="text-ink-200 font-mono">
                  {meshcoreRepeaterStatus.noiseFloor} dBm
                </div>
                <div className="text-muted">{t('nodeDetailModal.lastRssiLabel')}</div>
                <div className="text-ink-200 font-mono">{meshcoreRepeaterStatus.lastRssi} dBm</div>
                <div className="text-muted">{t('nodeDetailModal.lastSnrLabel')}</div>
                <div className="text-ink-200 font-mono">
                  {meshcoreRepeaterStatus.lastSnr.toFixed(2)} dB
                </div>
                <div className="text-muted">{t('nodeDetailModal.pktsRecvSentLabel')}</div>
                <div className="text-ink-200 font-mono">
                  {meshcoreRepeaterStatus.nPacketsRecv} / {meshcoreRepeaterStatus.nPacketsSent}
                </div>
                <div className="text-muted">{t('nodeDetailModal.airTimeLabel')}</div>
                <div className="text-ink-200 font-mono">
                  {meshcoreRepeaterStatus.totalAirTimeSecs}s
                </div>
                <div className="text-muted">{t('nodeDetailModal.uptimeLabel')}</div>
                <div className="text-ink-200 font-mono">
                  {Math.floor(meshcoreRepeaterStatus.totalUpTimeSecs / 60)}m
                </div>
                <div className="text-muted">{t('nodeDetailModal.txQueueLabel')}</div>
                <div className="text-ink-200 font-mono">
                  {meshcoreRepeaterStatus.currTxQueueLen}
                </div>
                <div className="text-muted inline-flex items-center gap-1">
                  <span>{t('nodeDetailModal.floodDirectSentLabel')}</span>
                  <HelpTooltip
                    text={t('nodeDetailModal.floodSendPercentHint')}
                    ariaLabel={t('nodeDetailModal.floodSendPercentHintAria')}
                  />
                </div>
                <div className="text-ink-200 font-mono">
                  {meshcoreRepeaterStatus.nSentFlood} / {meshcoreRepeaterStatus.nSentDirect}
                  {(() => {
                    const floodPct = meshcoreFloodSendPercent(
                      meshcoreRepeaterStatus.nSentFlood,
                      meshcoreRepeaterStatus.nSentDirect,
                    );
                    return floodPct === null
                      ? null
                      : ` (${t('nodeDetailModal.floodSendPercentValue', { percent: floodPct })})`;
                  })()}
                </div>
                <div className="text-muted">{t('nodeDetailModal.floodDirectRecvLabel')}</div>
                <div className="text-ink-200 font-mono">
                  {meshcoreRepeaterStatus.nRecvFlood} / {meshcoreRepeaterStatus.nRecvDirect}
                </div>
                <div className="text-muted">{t('nodeDetailModal.errorsLabel')}</div>
                <div className="text-ink-200 font-mono">{meshcoreRepeaterStatus.errEvents}</div>
                {meshcoreStatsErrorFlagKeys(meshcoreRepeaterStatus.errEvents).length > 0 && (
                  <div className="text-muted col-span-2 text-xs">
                    {meshcoreStatsErrorFlagKeys(meshcoreRepeaterStatus.errEvents)
                      .map((key) => t(key))
                      .join(' · ')}
                  </div>
                )}
                <div className="text-muted">{t('nodeDetailModal.dupsDirectFloodLabel')}</div>
                <div className="text-ink-200 font-mono">
                  {meshcoreRepeaterStatus.nDirectDups} / {meshcoreRepeaterStatus.nFloodDups}
                </div>
              </div>
              <NoiseFloorTrendChart nodeId={node.node_id} />
            </div>
          )}

          {/* Neighbors section */}
          {neighborInfo &&
            (() => {
              const record = neighborInfo.get(node.node_id);
              if (!record || record.neighbors.length === 0) return null;
              return (
                <div className="space-y-2 pb-2">
                  <h4 className="text-ink-300 text-xs font-semibold">
                    {t('nodeDetailModal.neighborsHeading', { count: record.neighbors.length })}
                  </h4>
                  <NeighborSnrChart
                    bars={record.neighbors.map((nb) => {
                      const nbNode = nodes?.get(nb.nodeId);
                      return {
                        label: nbNode?.short_name || formatMeshtasticNodeId(nb.nodeId),
                        snr: nb.snr,
                      };
                    })}
                  />
                  <div className="space-y-1">
                    {record.neighbors.map((nb) => {
                      const nbNode = nodes?.get(nb.nodeId);
                      const label = nbNode?.short_name || formatMeshtasticNodeId(nb.nodeId);
                      return (
                        <div
                          key={nb.nodeId}
                          className="bg-secondary-dark flex items-center justify-between rounded px-2 py-1 text-xs"
                        >
                          <span className="text-ink-300">{label}</span>
                          <span className="text-muted text-xs">
                            {formatSecondsAgo(
                              Math.max(0, Math.floor(Date.now() / 1000 - nb.lastRxTime)),
                              t,
                            )}
                          </span>
                          <SnrIndicator snr={nb.snr} />
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

          {/* MeshCore Local Stats section (for connected node only) */}
          {protocol === 'meshcore' && meshcoreLocalStats && (
            <div className="space-y-2 pb-2">
              <h4 className="text-ink-300 text-xs font-semibold">
                {t('nodeDetailModal.radioStatsLocalHeading')}
              </h4>
              <div className="bg-secondary-dark grid grid-cols-2 gap-x-4 gap-y-1 rounded p-2 text-xs">
                <div className="text-muted">{t('nodeDetailModal.noiseFloorLabel')}</div>
                <div className="text-ink-200 font-mono">{meshcoreLocalStats.noiseFloor} dBm</div>
                <div className="text-muted">{t('nodeDetailModal.lastRssiLabel')}</div>
                <div className="text-ink-200 font-mono">{meshcoreLocalStats.lastRssi} dBm</div>
                <div className="text-muted">{t('nodeDetailModal.lastSnrLabel')}</div>
                <div className="text-ink-200 font-mono">
                  {meshcoreLocalStats.lastSnr.toFixed(2)} dB
                </div>
                <div className="text-muted">{t('nodeDetailModal.txAirTimeLabel')}</div>
                <div className="text-ink-200 font-mono">{meshcoreLocalStats.txAirSecs}s</div>
                <div className="text-muted">{t('nodeDetailModal.rxAirTimeLabel')}</div>
                <div className="text-ink-200 font-mono">{meshcoreLocalStats.rxAirSecs}s</div>
                <div className="text-muted">{t('nodeDetailModal.uptimeLabel')}</div>
                <div className="text-ink-200 font-mono">
                  {Math.floor(meshcoreLocalStats.uptimeSecs / 3600)}h{' '}
                  {Math.floor((meshcoreLocalStats.uptimeSecs % 3600) / 60)}m
                </div>
              </div>
              <NoiseFloorTrendChart nodeId={node.node_id} />

              <h4 className="text-ink-300 text-xs font-semibold">
                {t('nodeDetailModal.packetsLocalHeading')}
              </h4>
              <div className="bg-secondary-dark grid grid-cols-2 gap-x-4 gap-y-1 rounded p-2 text-xs">
                <div className="text-muted inline-flex items-center gap-1">
                  <span>{t('nodeDetailModal.sentFloodDirectLabel')}</span>
                  <HelpTooltip
                    text={t('nodeDetailModal.floodSendPercentHint')}
                    ariaLabel={t('nodeDetailModal.floodSendPercentHintAria')}
                  />
                </div>
                <div className="text-ink-200 font-mono">
                  {meshcoreLocalStats.nSentFlood} / {meshcoreLocalStats.nSentDirect}
                  {(() => {
                    const floodPct = meshcoreFloodSendPercent(
                      meshcoreLocalStats.nSentFlood,
                      meshcoreLocalStats.nSentDirect,
                    );
                    return floodPct === null
                      ? null
                      : ` (${t('nodeDetailModal.floodSendPercentValue', { percent: floodPct })})`;
                  })()}
                </div>
                <div className="text-muted">{t('nodeDetailModal.recvFloodDirectLabel')}</div>
                <div className="text-ink-200 font-mono">
                  {meshcoreLocalStats.nRecvFlood} / {meshcoreLocalStats.nRecvDirect}
                </div>
                <div className="text-muted">{t('nodeDetailModal.totalSentLabel')}</div>
                <div className="text-ink-200 font-mono">{meshcoreLocalStats.sent}</div>
                <div className="text-muted">{t('nodeDetailModal.totalRecvLabel')}</div>
                <div className="text-ink-200 font-mono">{meshcoreLocalStats.recv}</div>
                {meshcoreLocalStats.nRecvErrors !== undefined &&
                  meshcoreLocalStats.nRecvErrors !== null && (
                    <>
                      <div className="text-muted">{t('nodeDetailModal.rxErrorsLabel')}</div>
                      <div className="text-ink-200 font-mono">{meshcoreLocalStats.nRecvErrors}</div>
                    </>
                  )}
              </div>
            </div>
          )}

          {(() => {
            const entry = nodeStatuses?.get(node.node_id);
            if (!entry) return null;
            return (
              <div className="space-y-2 px-5 pb-2">
                <h4 className="text-ink-300 text-xs font-semibold">
                  {t('nodeDetailModal.nodeStatus.heading')}
                </h4>
                <div className="bg-secondary-dark space-y-1 rounded p-2 text-xs">
                  <p className="text-ink-200 break-words">{entry.status}</p>
                  <p className="text-muted">
                    {t('nodeDetailModal.nodeStatus.updated', {
                      ago: formatSecondsAgo(
                        Math.max(0, Math.floor((Date.now() - entry.timestamp) / 1000)),
                        t,
                      ),
                    })}
                  </p>
                </div>
              </div>
            );
          })()}

          {/* PaxCounter section (Meshtastic only) */}
          {protocol === 'meshtastic' &&
            paxCounterData &&
            (() => {
              const history = paxCounterData.get(node.node_id);
              const paxData = latestPaxPoint(paxCounterData, node.node_id);
              if (!paxData || !history?.length) return null;
              const recent = history.slice(-12);
              const maxCount = Math.max(...recent.map((p) => p.count), 1);
              return (
                <div className="space-y-2 px-5 pb-2">
                  <h4 className="text-ink-300 text-xs font-semibold">
                    {t('nodeDetailModal.paxCounter.heading')}
                  </h4>
                  <div className="bg-secondary-dark grid grid-cols-2 gap-x-4 gap-y-1 rounded p-2 text-xs">
                    <div className="text-muted">
                      {t('nodeDetailModal.paxCounter.detectedCount')}
                    </div>
                    <div className="text-ink-200 font-mono">{paxData.count}</div>
                    <div className="text-muted">{t('nodeDetailModal.paxCounter.lastSeen')}</div>
                    <div className="text-ink-200 font-mono">
                      {formatSecondsAgo(
                        Math.max(0, Math.floor((Date.now() - paxData.timestamp) / 1000)),
                        t,
                      )}
                    </div>
                    <div className="text-muted">{t('nodeDetailModal.paxCounter.samples')}</div>
                    <div className="text-ink-200 font-mono">{history.length}</div>
                  </div>
                  <div
                    className="bg-secondary-dark flex h-10 items-end gap-0.5 rounded p-2"
                    role="img"
                    aria-label={t('nodeDetailModal.paxCounter.historyChartAria')}
                  >
                    {recent.map((point) => (
                      <div
                        key={point.timestamp}
                        className="bg-brand-green min-w-0 flex-1 rounded-sm"
                        style={{
                          height: `${Math.max(8, Math.round((point.count / maxCount) * 100))}%`,
                        }}
                        title={String(point.count)}
                      />
                    ))}
                  </div>
                </div>
              );
            })()}

          {/* Detection Sensor section (Meshtastic only) */}
          {protocol === 'meshtastic' &&
            detectionSensorEvents &&
            (() => {
              const sensorEvents = detectionSensorEvents.get(node.node_id);
              if (!sensorEvents || sensorEvents.length === 0) return null;
              const latestEvent = sensorEvents[sensorEvents.length - 1];
              const list = [...sensorEvents].reverse().slice(0, 20);
              return (
                <div className="space-y-2 px-5 pb-2">
                  <h4 className="text-ink-300 text-xs font-semibold">
                    {t('nodeDetailModal.detectionSensor.heading', {
                      count: sensorEvents.length,
                    })}
                  </h4>
                  <div className="bg-secondary-dark grid grid-cols-2 gap-x-4 gap-y-1 rounded p-2 text-xs">
                    <div className="text-muted">
                      {t('nodeDetailModal.detectionSensor.lastDetection')}
                    </div>
                    <div className="text-ink-200 font-mono">
                      {formatSecondsAgo(
                        Math.max(0, Math.floor((Date.now() - latestEvent.timestamp) / 1000)),
                        t,
                      )}
                    </div>
                    <div className="text-muted">
                      {t('nodeDetailModal.detectionSensor.dataSize')}
                    </div>
                    <div className="text-ink-200 font-mono">
                      {t('nodeDetailModal.detectionSensor.dataSizeBytes', {
                        count: latestEvent.data.length,
                      })}
                    </div>
                  </div>
                  <ul
                    className="bg-secondary-dark max-h-40 space-y-1 overflow-y-auto rounded p-2 text-xs"
                    aria-label={t('nodeDetailModal.detectionSensor.eventLogAria')}
                  >
                    {list.map((ev) => (
                      <li
                        key={`${ev.timestamp}-${ev.data.length}`}
                        className="border-border/40 border-b pb-1 last:border-0"
                      >
                        <div className="text-muted text-2xs font-mono">
                          {formatIsoDateTime(ev.timestamp)}
                        </div>
                        <div className="text-ink-200 font-mono break-all">
                          {ev.text ?? bytesToHex(ev.data)}
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })()}

          {/* Range Test section (Meshtastic only) */}
          {protocol === 'meshtastic' &&
            rangeTestPackets &&
            (() => {
              const packets = rangeTestPackets.get(node.node_id);
              if (!packets || packets.length === 0) return null;
              const latest = packets[packets.length - 1];
              const decoded = parseRangeTestPayload(latest.data);
              const lossRate = computeRangeTestLossRate(packets);
              const list = [...packets].reverse().slice(0, 20);
              return (
                <div className="space-y-2 px-5 pb-2">
                  <h4 className="text-ink-300 text-xs font-semibold">
                    {t('nodeDetailModal.rangeTest.heading', { count: packets.length })}
                  </h4>
                  <div className="bg-secondary-dark grid grid-cols-2 gap-x-4 gap-y-1 rounded p-2 text-xs">
                    <div className="text-muted">{t('nodeDetailModal.rangeTest.lastPacket')}</div>
                    <div className="text-ink-200 font-mono">
                      {formatSecondsAgo(
                        Math.max(0, Math.floor((Date.now() - latest.timestamp) / 1000)),
                        t,
                      )}
                    </div>
                    {decoded.sequence !== undefined && (
                      <>
                        <div className="text-muted">{t('nodeDetailModal.rangeTest.sequence')}</div>
                        <div className="text-ink-200 font-mono">{decoded.sequence}</div>
                      </>
                    )}
                    {decoded.snr !== undefined && (
                      <>
                        <div className="text-muted">{t('nodeDetailModal.rangeTest.snr')}</div>
                        <div className="text-ink-200 font-mono">{decoded.snr}</div>
                      </>
                    )}
                    {decoded.rssi !== undefined && (
                      <>
                        <div className="text-muted">{t('nodeDetailModal.rangeTest.rssi')}</div>
                        <div className="text-ink-200 font-mono">{decoded.rssi}</div>
                      </>
                    )}
                    {lossRate !== undefined && (
                      <>
                        <div className="text-muted">{t('nodeDetailModal.rangeTest.lossRate')}</div>
                        <div className="text-ink-200 font-mono">
                          {t('nodeDetailModal.rangeTest.lossRatePercent', {
                            percent: Math.round(lossRate * 100),
                          })}
                        </div>
                      </>
                    )}
                  </div>
                  <ul
                    className="bg-secondary-dark max-h-40 space-y-1 overflow-y-auto rounded p-2 text-xs"
                    aria-label={t('nodeDetailModal.rangeTest.packetLogAria')}
                  >
                    {list.map((ev) => {
                      const d = parseRangeTestPayload(ev.data);
                      return (
                        <li
                          key={`${ev.timestamp}-${ev.data.length}`}
                          className="border-border/40 border-b pb-1 last:border-0"
                        >
                          <div className="text-muted text-2xs font-mono">
                            {formatIsoDateTime(ev.timestamp)}
                          </div>
                          <div className="text-ink-200 font-mono break-all">
                            {d.rawText ?? bytesToHex(ev.data)}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })()}

          {/* Map Report section (Meshtastic only) */}
          {protocol === 'meshtastic' && mapReports && (
            <div className="space-y-2 pb-2">
              <h4 className="text-muted text-sm font-medium">
                {t('nodeDetailModal.mapReportHeading')}
              </h4>
              {(() => {
                const mapReport = mapReports.get(node.node_id);
                if (!mapReport) {
                  return (
                    <p className="text-muted text-xs">{t('nodeDetailModal.noMapReportReceived')}</p>
                  );
                }
                return (
                  <div className="bg-secondary-dark grid grid-cols-2 gap-x-4 gap-y-1 rounded py-2 text-xs">
                    <div className="text-muted">{t('nodeDetailModal.mapReportLastReport')}</div>
                    <div className="text-ink-200 font-mono">
                      {formatSecondsAgo(
                        Math.max(0, Math.floor((Date.now() - mapReport.timestamp) / 1000)),
                        t,
                      )}
                    </div>
                    <div className="text-muted">{t('nodeDetailModal.mapReportDataLabel')}</div>
                    <div className="text-ink-200 font-mono">
                      {mapReport.data
                        ? JSON.stringify(mapReport.data).slice(0, 50)
                        : t('nodeDetailModal.mapReportDataNa')}
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          {/* Position History (GPS tracking path) */}
          {positionHistory && (
            <div className="space-y-2 pb-2">
              <h4 className="text-muted text-sm font-medium">
                {t('nodeDetailModal.positionHistoryHeading')}
              </h4>
              {(() => {
                const points = positionHistory.get(node.node_id);
                if (!points || points.length === 0) {
                  return (
                    <p className="text-muted text-xs">
                      {t('nodeDetailModal.noPositionHistoryRecorded')}
                    </p>
                  );
                }
                const sorted = [...points].sort((a, b) => a.t - b.t);
                const first = sorted[0];
                const last = sorted[sorted.length - 1];
                const durationHours = ((last.t - first.t) / (1000 * 60 * 60)).toFixed(1);
                const recentPoints = [...sorted].reverse().slice(0, POSITION_HISTORY_MAX_ROWS);
                return (
                  <>
                    <div className="bg-secondary-dark grid grid-cols-2 gap-x-4 gap-y-1 rounded py-2 text-xs">
                      <div className="text-muted">
                        {t('nodeDetailModal.positionHistoryRecordedPoints')}
                      </div>
                      <div className="text-ink-200 font-mono">{points.length}</div>
                      <div className="text-muted">
                        {t('nodeDetailModal.positionHistoryTimeSpan')}
                      </div>
                      <div className="text-ink-200 font-mono">
                        {t('nodeDetailModal.positionHistoryDurationHours', {
                          hours: durationHours,
                        })}
                      </div>
                      <div className="text-muted">
                        {t('nodeDetailModal.positionHistoryFirstPosition')}
                      </div>
                      <div className="text-ink-200 font-mono">{formatIsoDateTime(first.t)}</div>
                      <div className="text-muted">
                        {t('nodeDetailModal.positionHistoryLastPosition')}
                      </div>
                      <div className="text-ink-200 font-mono">{formatIsoDateTime(last.t)}</div>
                    </div>
                    {sorted.length > 1 && (
                      <div className="text-2xs text-muted">
                        {t('nodeDetailModal.positionHistoryMostRecent', {
                          lat: last.lat.toFixed(5),
                          lon: last.lon.toFixed(5),
                        })}
                      </div>
                    )}
                    {sorted.length > POSITION_HISTORY_MAX_ROWS && (
                      <div className="text-2xs text-muted">
                        {t('nodeDetailModal.positionHistoryTruncated', {
                          shown: POSITION_HISTORY_MAX_ROWS,
                          total: sorted.length,
                        })}
                      </div>
                    )}
                    <div className="bg-secondary-dark space-y-1 rounded py-2">
                      {recentPoints.map((point, idx) => (
                        <div
                          key={`${point.t}-${point.lat}-${point.lon}-${idx}`}
                          className="text-2xs grid grid-cols-[auto_1fr] gap-x-2"
                        >
                          <span className="text-muted">{formatIsoDateTime(point.t)}</span>
                          <span className="text-ink-200 font-mono whitespace-nowrap">
                            {formatCoordPair(point.lat, point.lon, coordinateFormat)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </>
                );
              })()}
            </div>
          )}

          {protocol === 'meshtastic' &&
            (node.has_xeddsa_signed === true || node.key_manually_verified === true) && (
              <div className="mt-4 flex flex-wrap gap-2 text-xs">
                {node.has_xeddsa_signed === true && (
                  <span
                    className="rounded bg-green-900/40 px-2 py-1 text-green-300"
                    title={t('nodeDetailModal.xeddsaSignedHint')}
                  >
                    {t('nodeDetailModal.xeddsaSigned')}
                  </span>
                )}
                {node.key_manually_verified === true && (
                  <span
                    className="rounded bg-green-900/40 px-2 py-1 text-green-300"
                    title={t('nodeDetailModal.keyManuallyVerifiedHint')}
                  >
                    {t('nodeDetailModal.keyManuallyVerified')}
                  </span>
                )}
              </div>
            )}

          {protocol === 'meshtastic' && hasKeyVerification && !isOurNode && (
            <div className="border-ink-700 mt-4 space-y-2 rounded-lg border px-3 py-2 text-sm">
              <p className="text-ink-200 text-xs font-medium">
                {t('keyVerification.sectionTitle')}
              </p>
              {radioConnected && !keyVerificationFirmwareOk ? (
                <p className={NOTICE_CLASS.warn} role="status">
                  {t('keyVerification.unsupportedFirmware')}
                </p>
              ) : node.public_key_hex?.length !== 64 ? (
                <p className={NOTICE_CLASS.info}>{t('keyVerification.noPublicKey')}</p>
              ) : (
                <Button
                  size="sm"
                  disabled={
                    !radioConnected ||
                    !keyVerificationFirmwareOk ||
                    !meshtasticIdentityId ||
                    node.key_manually_verified === true
                  }
                  aria-label={t('keyVerification.verifyButton')}
                  onClick={() => {
                    if (!meshtasticIdentityId) return;
                    void initiateKeyVerification(
                      meshtasticIdentityId,
                      node.node_id,
                      node.long_name || node.short_name || hexId,
                    );
                  }}
                >
                  {t('keyVerification.verifyButton')}
                </Button>
              )}
              <details className="text-muted text-xs">
                <summary className="cursor-pointer">{t('keyVerification.trustModelTitle')}</summary>
                <div className="mt-1 space-y-1">
                  <p>{t('keyVerification.trustModelManual')}</p>
                  <p>{t('keyVerification.trustModelXeddsa')}</p>
                  <p>{t('keyVerification.trustModelAdvice')}</p>
                </div>
              </details>
            </div>
          )}

          {protocol === 'meshtastic' && onSaveRemoteAdminKey && !isOurNode && (
            <div className="mt-4 space-y-2 rounded-lg border border-indigo-700/40 bg-indigo-900/20 px-3 py-2 text-sm text-indigo-100">
              <p className="text-xs font-medium text-indigo-300">
                {t('nodeDetailModal.remoteAdminKeyTitle')}
              </p>
              <p className="text-muted text-xs">{t('nodeDetailModal.remoteAdminKeyHint')}</p>
              {node.public_key_hex?.length !== 64 && (
                <p className="text-xs text-orange-300">
                  {t('nodeDetailModal.remoteAdminNoPkiKey')}
                </p>
              )}
              <label htmlFor="node-detail-admin-key" className="text-muted text-xs">
                {t('nodeDetailModal.remoteAdminKeyLabel')}
              </label>
              <input
                id="node-detail-admin-key"
                type="text"
                value={adminKeyDraft}
                onChange={(e) => {
                  setAdminKeyDraft(e.target.value);
                  setAdminKeyError(null);
                  setAdminKeyStatus(null);
                }}
                placeholder={t('nodeDetailModal.remoteAdminKeyPlaceholder')}
                aria-label={t('nodeDetailModal.remoteAdminKeyLabel')}
                className={`${INPUT_BOX_SM_CLASS} w-full font-mono`}
              />
              {adminKeyError && <p className="text-xs text-red-400">{adminKeyError}</p>}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={!isConnected}
                  aria-label={t('nodeDetailModal.saveRemoteAdminKey')}
                  className="bg-secondary-dark hover:bg-ink-600 rounded-lg px-3 py-1.5 text-xs font-medium text-indigo-200 transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                  onClick={() => {
                    void (async () => {
                      const trimmed = adminKeyDraft.trim();
                      if (!isValidMeshtasticAdminKeyBase64(trimmed)) {
                        setAdminKeyError(t('nodeDetailModal.remoteAdminKeyInvalid'));
                        return;
                      }
                      try {
                        const normalized = normalizeMeshtasticAdminKeyInput(trimmed);
                        if (!normalized) {
                          setAdminKeyError(t('nodeDetailModal.remoteAdminKeyInvalid'));
                          return;
                        }
                        await onSaveRemoteAdminKey(node.node_id, normalized);
                        setAdminKeyDraft(normalized);
                        setAdminKeyStatus(t('nodeDetailModal.remoteAdminKeySaved'));
                        setAdminKeyError(null);
                      } catch (e: unknown) {
                        const msg = e instanceof Error ? e.message : String(e);
                        console.warn(
                          'mcL0484 [NodeDetailModal] save remote admin key failed ' + msg,
                        );
                        setAdminKeyError(
                          msg.startsWith('remoteAdmin.errors.')
                            ? t(msg)
                            : t('nodeDetailModal.remoteAdminKeyInvalid'),
                        );
                      }
                    })();
                  }}
                >
                  {t('nodeDetailModal.saveRemoteAdminKey')}
                </button>
                {remoteAdminKey && (
                  <button
                    type="button"
                    aria-label={t('nodeDetailModal.clearRemoteAdminKey')}
                    className="bg-secondary-dark text-ink-300 hover:bg-ink-600 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors"
                    onClick={() => {
                      void (async () => {
                        try {
                          await onSaveRemoteAdminKey(node.node_id, null);
                          setAdminKeyDraft('');
                          setAdminKeyStatus(t('nodeDetailModal.remoteAdminKeyCleared'));
                          setAdminKeyError(null);
                        } catch (e: unknown) {
                          const msg = e instanceof Error ? e.message : String(e);
                          console.warn(
                            'mcL0485 [NodeDetailModal] clear remote admin key failed ' + msg,
                          );
                          setAdminKeyError(
                            msg.startsWith('remoteAdmin.errors.')
                              ? t(msg)
                              : t('nodeDetailModal.remoteAdminKeyInvalid'),
                          );
                        }
                      })();
                    }}
                  >
                    {t('nodeDetailModal.clearRemoteAdminKey')}
                  </button>
                )}
              </div>
              {adminKeyStatus && (
                <p className="text-xs text-green-400" role="status">
                  {adminKeyStatus}
                </p>
              )}
              {onConfigureRemotely && isConnected && hasRemoteAdminKey && (
                <div className="pt-1">
                  <button
                    type="button"
                    aria-label={t('nodeDetailModal.configureRemotely')}
                    className="bg-brand-green/20 text-brand-green hover:bg-brand-green/30 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors"
                    onClick={() => {
                      onConfigureRemotely(node.node_id);
                    }}
                  >
                    {t('nodeDetailModal.configureRemotely')}
                  </button>
                  <p className="text-muted mt-1 text-xs">
                    {t('nodeDetailModal.configureRemotelyHint')}
                  </p>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Footer actions (modal). The pane shows them under the header instead (Option B). */}
        {variant !== 'pane' && actionsRow}
        {variant !== 'pane' && teamSuggestRow}

        {/* MQTT Ignore toggle */}
        <div className="border-ink-800 shrink-0 border-t px-5 py-3">
          <Switch
            checked={mqttIgnoredNodes.has(node.node_id)}
            onChange={(next) => {
              setNodeMqttIgnored(node.node_id, next);
            }}
            label={t('nodeDetailModal.mqttIgnoreHeading')}
            description={t('nodeDetailModal.mqttIgnoreDescription')}
          />
        </div>

        {/* Action status */}
        {actionStatus && (
          <div className="shrink-0 px-5 pb-3">
            <div
              className={`text-center text-xs ${
                actionStatusIsDeleteMqttError ? 'text-red-300' : 'text-muted'
              }`}
            >
              {actionStatus}
            </div>
          </div>
        )}

        {/* Node notes */}
        <div className="shrink-0 px-5 pb-2">
          <label className="text-ink-400 mb-1 block text-xs font-medium">
            {t('nodeDetailModal.notesLabel')}
          </label>
          <textarea
            aria-label={t('nodeDetailModal.notesLabel')}
            className={`${TEXTAREA_BOX_SM_CLASS} w-full resize-y`}
            maxLength={4000}
            placeholder={t('nodeDetailModal.notesPlaceholder')}
            rows={3}
            value={nodeNote}
            onChange={(e) => {
              if (!noteSaveAllowedRef.current) return;
              const val = e.target.value;
              setNodeNote(val);
              pendingNoteRef.current = val;
              if (noteSaveTimerRef.current) clearTimeout(noteSaveTimerRef.current);
              noteSaveTimerRef.current = setTimeout(() => {
                if (!noteSaveAllowedRef.current) return;
                pendingNoteRef.current = null;
                void window.electronAPI.db.setNodeNote(node.node_id, val).catch((e: unknown) => {
                  console.warn(
                    'mcL0486 [NodeDetailModal] setNodeNote failed ' + errLikeToLogString(e),
                  );
                });
              }, 600);
            }}
          />
        </div>

        {/* Delete node */}
        <div className="shrink-0 px-5 pb-4">
          {onForgetContactAdvert && !isOurNode ? (
            <Button
              variant="secondary"
              size="sm"
              className="mt-2 mr-2"
              aria-label={t('nodeDetailModal.forgetAdvertAria')}
              onClick={() => {
                void onForgetContactAdvert(node.node_id)
                  .then(() => {
                    setActionStatus(t('nodeDetailModal.forgetAdvertDone'));
                  })
                  .catch((e: unknown) => {
                    console.warn(
                      'mcL0487 [NodeDetailModal] forgetContactAdvert failed ' +
                        errLikeToLogString(e),
                    );
                    setActionStatus(
                      e instanceof Error ? e.message : t('nodeDetailModal.forgetAdvertFailed'),
                    );
                  });
              }}
            >
              {t('nodeDetailModal.forgetAdvert')}
            </Button>
          ) : null}
          {onDeleteNode ? (
            !showDeleteConfirm ? (
              <Button
                variant="danger"
                size="sm"
                className="mt-2"
                onClick={() => {
                  setShowDeleteConfirm(true);
                }}
              >
                {t('nodeDetailModal.deleteNode')}
              </Button>
            ) : (
              <div className={`mt-2 ${NOTICE_CLASS.error}`}>
                <p className="mb-2">{t('nodeDetailModal.deleteNodeConfirm')}</p>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    onClick={() => {
                      setShowDeleteConfirm(false);
                    }}
                  >
                    {t('nodeDetailModal.cancel')}
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => {
                      void onDeleteNode(node.node_id)
                        .then(onClose)
                        .catch((e: unknown) => {
                          setActionStatusIsDeleteMqttError(isDeleteActiveMqttIdentityError(e));
                          setActionStatus(
                            isDeleteActiveMqttIdentityError(e)
                              ? t('nodeDetailModal.deleteFailedMqtt')
                              : e instanceof Error
                                ? e.message
                                : t('nodeDetailModal.deleteFailedMqtt'),
                          );
                          setShowDeleteConfirm(false);
                        });
                    }}
                  >
                    {t('nodeDetailModal.confirmDelete')}
                  </Button>
                </div>
              </div>
            )
          ) : null}
        </div>
      </div>
    </>
  );

  if (variant === 'pane') {
    return (
      <>
        <aside
          aria-labelledby="node-modal-title"
          className="bg-deep-black border-ink-800 flex h-full min-h-0 flex-col overflow-hidden rounded-xl border"
        >
          {detailContent}
        </aside>
        {RemoteAuthModal}
        {suggestTeamContactModal}
      </>
    );
  }

  return (
    <>
      <div
        className="fixed inset-0 flex items-center justify-center p-4"
        style={{ zIndex: Z_NODE_DETAIL_MODAL }}
      >
        <button
          type="button"
          aria-label={t('aria.closeDialog')}
          className="absolute inset-0 cursor-pointer border-0 bg-black/50 p-0"
          onClick={onClose}
        />
        <div
          ref={modalPanelRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="node-modal-title"
          className="bg-deep-black rounded-modal shadow-level-3 border-ink-800 relative z-10 flex max-h-[90vh] min-h-0 w-full max-w-lg flex-col overflow-hidden border"
        >
          {detailContent}
        </div>
        {suggestTeamContactModal}
      </div>
      {RemoteAuthModal}
    </>
  );
}
