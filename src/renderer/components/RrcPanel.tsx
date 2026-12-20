import {
  Bell,
  BellOff,
  ChevronLeft,
  Clock,
  Link2,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Trash2,
  Users,
  X,
} from 'lucide-react-motion';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  ConversationLayout,
  useConversationLayoutMode,
} from '@/renderer/components/chat/ConversationLayout';
import { ConfirmModal } from '@/renderer/components/ConfirmModal';
import { PromptModal } from '@/renderer/components/PromptModal';
import { RrcChatView } from '@/renderer/components/rrc/RrcChatView';
import { RrcHubBrowser } from '@/renderer/components/rrc/RrcHubBrowser';
import { RrcNickList } from '@/renderer/components/rrc/RrcNickList';
import { RrcRoomSidebar } from '@/renderer/components/rrc/RrcRoomSidebar';
import { Button, IconButton } from '@/renderer/components/ui/Button';
import { DocsSiteLink } from '@/renderer/components/ui/DocsSiteLink';
import { NOTICE_CLASS } from '@/renderer/components/ui/formClasses';
import { SegmentedControl } from '@/renderer/components/ui/SegmentedControl';
import { StatusDot, type StatusDotTone } from '@/renderer/components/ui/StatusDot';
import { useConversationSummary } from '@/renderer/hooks/useConversationSummary';
import { runRrcHubAutoConnectBatch } from '@/renderer/hooks/useRrcStartupAutoConnect';
import { isAppWindowInactive } from '@/renderer/lib/appWindowActivity';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { formatBadgeCount, NAV_BADGE_FILL_CLASS } from '@/renderer/lib/navBadges';
import {
  consumePendingRrcLinkJoin,
  OPEN_RRC_HUB_EVENT,
  type OpenRrcHubDetail,
  takePendingRrcHubOpen,
} from '@/renderer/lib/openRrcHubFromLink';
import { reconcileRrcHubAfterDeadSend } from '@/renderer/lib/reconcileRrcSessionsFromSnapshot';
import { isReticulumSidecarRunning } from '@/renderer/lib/reticulum/reticulumSidecarReads';
import { normalizeRrcHubHash } from '@/renderer/lib/rrc/rrcHubHash';
import { isOutdatedRrcHub } from '@/renderer/lib/rrc/rrcOutdatedHub';
import { rrcSendBounded, type RrcSendResult } from '@/renderer/lib/rrc/rrcSendBounded';
import { filterBlockedRrcMessages } from '@/renderer/lib/rrcBlocklist';
import {
  isRrcDmRoom,
  parseRrcDmRoomKey,
  rrcDmDisplayLabel,
  rrcDmRoomKey,
} from '@/renderer/lib/rrcDmRoom';
import { formatRrcErrorMessage, isRrcDeadSessionSendError } from '@/renderer/lib/rrcErrorHumanize';
import { clearRrcHubAutoJoinBackoff } from '@/renderer/lib/rrcHubAutoJoinBackoff';
import { setRrcHubDisconnectSuppressed } from '@/renderer/lib/rrcHubDisconnectSuppress';
import {
  computeRrcByteLimitStatus,
  isRrcHubMsgBodyLimitError,
  isRrcHubNickLimitError,
  resolveRrcMsgBodyLimit,
  rrcComposerBypassesSplit,
  RrcComposerPreflightError,
} from '@/renderer/lib/rrcHubLimits';
import { isRrcHubAutoJoin, toggleRrcHubAutoJoin } from '@/renderer/lib/rrcHubPrefs';
import { isRrcHubLinked } from '@/renderer/lib/rrcHubSession';
import { migrateLegacyWhispersForHub } from '@/renderer/lib/rrcLegacyWhispersMigrate';
import {
  applyRrcHistoryNicksToMembers,
  collectRrcNicksForHub,
} from '@/renderer/lib/rrcMemberNicksFromHistory';
import { hydrateRrcHubNicks } from '@/renderer/lib/rrcNickCacheHydrate';
import { buildRrcWhisperCompleteMembers } from '@/renderer/lib/rrcNickComplete';
import { loadRrcOpenDms } from '@/renderer/lib/rrcOpenDms';
import { loadPersistedRrcLastRead, rrcReadKey } from '@/renderer/lib/rrcReadWatermark';
import { loadRrcRecentRooms, pushRrcRecentRoom } from '@/renderer/lib/rrcRecentRooms';
import { clearRrcRoomHistory, hydrateRrcRoomMessages } from '@/renderer/lib/rrcRoomHistory';
import { rrcRoomHistoryEpoch } from '@/renderer/lib/rrcRoomHistoryHydration';
import { dedupeRrcMembers, rrcIdentityHashesMatch } from '@/renderer/lib/rrcRoomMembers';
import {
  resolveRrcJoinRoomName,
  resolveRrcWhoTranscriptForceRoom,
  rrcRoomMatchKey,
  rrcRoomsMatch,
  rrcWhoCommandToken,
} from '@/renderer/lib/rrcRoomName';
import {
  loadRrcAutoJoinRooms,
  loadRrcRoomFavourites,
  toggleRrcAutoJoinRoom,
  toggleRrcRoomFavourite,
} from '@/renderer/lib/rrcRoomPrefs';
import {
  expandRrcHubSlashBody,
  parseRrcSlashInput,
  resolveRrcMsgTarget,
  RRC_HELP_I18N_KEYS,
  type RrcSlashResult,
} from '@/renderer/lib/rrcSlashCommands';
import { RRC_WHO_REPLY_TIMEOUT_MS } from '@/renderer/lib/timeConstants';
import { useAiSummaryStore } from '@/renderer/stores/aiSummaryStore';
import { useBlockStore, useReticulumBlocklistIdentityId } from '@/renderer/stores/blockStore';
import { useRrcHubStore } from '@/renderer/stores/rrcHubStore';
import {
  MAX_RRC_HUB_SESSIONS,
  RRC_HUB_STREAM_ROOM,
  RRC_NICKNAME_STORAGE_KEY,
  selectRrcActiveRoomMessages,
  selectRrcFocusedHubNicks,
  useRrcSessionStore,
} from '@/renderer/stores/rrcSessionStore';
import { RETICULUM_RRC_DOCS_URL } from '@/shared/docsSite';
import type { RrcChatMessage, RrcHubInfo, RrcRoomMember } from '@/shared/rrc-types';
import { touch } from '@/shared/touch';

import { useConversationMutes } from '../hooks/useConversationMutes';
import { asAppTranslationKey } from '../lib/i18nKeys';
import { isRrcRoomMuted, rrcMuteViewKey } from '../lib/rrcMention';
import { CatchUpButton } from './chat/CatchUpButton';
import { ChatSummaryCard } from './chat/ChatSummaryCard';

const COLLAPSED_KEY = 'mesh-client:rrcHubListCollapsed';
const ROOM_LIST_COLLAPSED_KEY = 'mesh-client:rrc:roomListCollapsed';
const NICK_LIST_COLLAPSED_KEY = 'mesh-client:rrc:nickListCollapsed';
/** v6: which list the single left column shows ('rooms' | 'hubs'). */
const LIST_VIEW_KEY = 'mesh-client:rrc:listView';

type RrcListView = 'rooms' | 'hubs';

function readListView(): RrcListView {
  try {
    return localStorage.getItem(LIST_VIEW_KEY) === 'hubs' ? 'hubs' : 'rooms';
  } catch (e: unknown) {
    console.debug('[renderer/components/RrcPanel] catch:', e);

    return 'rooms';
  }
}
const NICK_KEY = RRC_NICKNAME_STORAGE_KEY;

function hubMatchesSearch(hub: RrcHubInfo, q: string): boolean {
  if (!q) return true;
  const needle = q.toLowerCase();
  return (
    hub.destination_hash.includes(needle) ||
    (hub.display_name?.toLowerCase().includes(needle) ?? false)
  );
}

function readCollapsed(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch (e: unknown) {
    console.debug('[renderer/components/RrcPanel] catch:', e);

    return false;
  }
}

function persistCollapsed(key: string, next: boolean) {
  try {
    localStorage.setItem(key, next ? '1' : '0');
  } catch (e: unknown) {
    console.debug('[renderer/components/RrcPanel] catch:', e);
  }
}

/** A `/msg` that did not send. handleSend rethrows it so ChatComposer keeps the text and shows why. */
class RrcMsgNotSentError extends Error {
  override readonly name = 'RrcMsgNotSentError';
}

/** Session mutations owned by the main window when RRC is in a pop-out. */
export interface RrcPanelRemoteSession {
  connectHub: (hash: string) => void;
  disconnectHub: () => void;
  joinRoom: (name: string, key?: string) => void;
  partRoom: (name?: string) => void;
  selectRoom: (name: string, opts?: { join?: boolean }) => void;
  refreshHubs: () => void;
  listRooms: () => void;
  requestWho: (room: string) => void;
  setNickname: (nickname: string) => void;
}

export interface RrcPanelProps {
  isActive: boolean;
  /** Keep RRC per-message copy visible (same App Appearance setting as Chat). */
  alwaysShowMessageActions?: boolean;
  /** Open a Chat DM for an LXMF destination hash posted in a room. */
  onOpenDm?: (destinationHash: string) => void;
  /** Pop-out control rendered beside the docs link. */
  windowActions?: React.ReactNode;
  /**
   * When set (satellite pop-out), hub/room session changes are commanded back to
   * the main window instead of mutating the sidecar from this renderer alone.
   */
  remoteSession?: RrcPanelRemoteSession;
}

function RrcPanel({
  isActive,
  alwaysShowMessageActions = false,
  onOpenDm,
  windowActions,
  remoteSession,
}: RrcPanelProps) {
  const { t } = useTranslation();
  const hubs = useRrcHubStore((s) => s.hubs);
  const refreshFromSidecar = useRrcHubStore((s) => s.refreshFromSidecar);
  const toggleFavorite = useRrcHubStore((s) => s.toggleFavorite);
  const upsertManual = useRrcHubStore((s) => s.upsertManual);

  const status = useRrcSessionStore((s) => s.status);
  const hubDestHash = useRrcSessionStore((s) => s.hubDestHash);
  const hubName = useRrcSessionStore((s) => s.hubName);
  const nickname = useRrcSessionStore((s) => s.nickname);
  const rooms = useRrcSessionStore((s) => s.rooms);
  const listedRooms = useRrcSessionStore((s) => s.listedRooms);
  const activeRoom = useRrcSessionStore((s) => s.activeRoom);
  const lastError = useRrcSessionStore((s) => s.lastError);
  const moderationBanner = useRrcSessionStore((s) => s.moderationBanner);
  const unreadByRoom = useRrcSessionStore((s) => s.unreadByRoom);
  const unreadByHub = useRrcSessionStore((s) => s.unreadByHub);
  const sessionsByHub = useRrcSessionStore((s) => s.sessionsByHub);
  // Unread outside the open room (it is cleared while RRC is on screen). Shown on the list toggle
  // so a collapsed room list still says that another room or hub has new messages.
  const listUnread = useMemo(() => {
    touch(unreadByRoom);
    touch(unreadByHub);
    touch(sessionsByHub);
    return useRrcSessionStore.getState().totalUnread();
  }, [unreadByRoom, unreadByHub, sessionsByHub]);
  const showTimestamps = useRrcSessionStore((s) => s.showTimestamps);
  const capabilities = useRrcSessionStore((s) => s.capabilities);
  const limits = useRrcSessionStore((s) => s.limits);
  const setNickname = useRrcSessionStore((s) => s.setNickname);
  const setFocusedHub = useRrcSessionStore((s) => s.setFocusedHub);
  const setRrcPanelFocused = useRrcSessionStore((s) => s.setRrcPanelFocused);
  const setActiveRoom = useRrcSessionStore((s) => s.setActiveRoom);
  const setShowTimestamps = useRrcSessionStore((s) => s.setShowTimestamps);
  const clearUnread = useRrcSessionStore((s) => s.clearUnread);
  const readBoundary = useRrcSessionStore((s) => s.rrcReadBoundary);
  const setReadingLatest = useRrcSessionStore((s) => s.setRrcReadingLatest);
  const clearActiveRoomMessages = useRrcSessionStore((s) => s.clearActiveRoomMessages);
  const addMessage = useRrcSessionStore((s) => s.addMessage);
  const markPartIntent = useRrcSessionStore((s) => s.markPartIntent);
  const localIdentityHash = useRrcSessionStore((s) => s.localIdentityHash);
  const setDisconnectIntent = useRrcSessionStore((s) => s.setDisconnectIntent);
  const setModerationBanner = useRrcSessionStore((s) => s.setModerationBanner);
  const openDm = useRrcSessionStore((s) => s.openDm);
  const closeDm = useRrcSessionStore((s) => s.closeDm);
  const setError = useRrcSessionStore((s) => s.setError);
  const clearHubSession = useRrcSessionStore((s) => s.clearHubSession);

  const [sidecarRunning, setSidecarRunning] = useState(false);
  const layoutMode = useConversationLayoutMode();
  // v6 layout: one list column (Rooms | Hubs) replaces the hub and room sidebars. It is hidden
  // only when both legacy collapse keys were set, so saved layouts carry over.
  const [listOpen, setListOpen] = useState(
    () => !(readCollapsed(COLLAPSED_KEY) && readCollapsed(ROOM_LIST_COLLAPSED_KEY)),
  );
  const [listView, setListView] = useState<RrcListView>(readListView);
  const [compactPane, setCompactPane] = useState<'list' | 'conversation'>('list');
  const [membersPinned, setMembersPinned] = useState(() => !readCollapsed(NICK_LIST_COLLAPSED_KEY));
  const [membersSheetOpen, setMembersSheetOpen] = useState(false);
  const [hubTab, setHubTab] = useState<'connected' | 'favourites' | 'discovered'>('connected');
  const [hubSearch, setHubSearch] = useState('');
  const [roomSearch, setRoomSearch] = useState('');
  const [manualHash, setManualHash] = useState('');
  const [manualHashModalOpen, setManualHashModalOpen] = useState(false);
  const manualHashPromptGenRef = useRef(0);
  const [joinRoomName, setJoinRoomName] = useState('lobby');
  const [joinRoomKey, setJoinRoomKey] = useState('');
  const [recentRoomsEpoch, setRecentRoomsEpoch] = useState(0);
  const [prefsEpoch, setPrefsEpoch] = useState(0);
  const [hubAutoJoinEpoch, setHubAutoJoinEpoch] = useState(0);
  /** Short-lived join/part only — never block the whole panel on connect. */
  const [actionBusy, setActionBusy] = useState(false);
  const [mutedViews, setMutedViews] = useConversationMutes('reticulum');
  const [composeSeed, setComposeSeed] = useState<{ text: string; token: number } | null>(null);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);

  useEffect(() => {
    try {
      const nick = localStorage.getItem(NICK_KEY);
      if (nick) setNickname(nick);
    } catch (e: unknown) {
      console.debug('[renderer/components/RrcPanel] catch:', e);
    }
  }, [setNickname]);

  const historyViewKey = hubDestHash && activeRoom ? rrcReadKey(hubDestHash, activeRoom) : '';
  const historyEpoch = hubDestHash ? rrcRoomHistoryEpoch(hubDestHash) : 0;
  const historyContext = useMemo(
    () => ({ key: historyViewKey, epoch: historyEpoch }),
    [historyViewKey, historyEpoch],
  );
  const [hydratedContext, setHydratedContext] = useState<typeof historyContext | null>(null);
  const historyReady = hydratedContext === historyContext;
  useEffect(() => {
    if (!hubDestHash || !activeRoom) return;
    let cancelled = false;
    void hydrateRrcRoomMessages(hubDestHash, activeRoom).then(() => {
      if (!cancelled) setHydratedContext(historyContext);
    });
    return () => {
      cancelled = true;
    };
  }, [hubDestHash, activeRoom, historyContext]);

  useEffect(() => {
    if (!hubDestHash) return;
    void hydrateRrcHubNicks(hubDestHash);
  }, [hubDestHash]);

  // Restore open DMs + migrate legacy [whispers] after hub is live.
  useEffect(() => {
    if (!hubDestHash || status !== 'active') return;
    const hub = hubDestHash;
    for (const dm of loadRrcOpenDms(hub)) {
      openDm(dm, hub, { focus: false, persist: false });
      void hydrateRrcRoomMessages(hub, rrcDmRoomKey(dm.identity_hash));
    }
    void migrateLegacyWhispersForHub(hub);
  }, [hubDestHash, status, openDm]);

  const recentRooms = useMemo(() => {
    if (!hubDestHash) return [];
    touch(recentRoomsEpoch);
    return loadRrcRecentRooms(hubDestHash);
  }, [hubDestHash, recentRoomsEpoch]);

  const roomFavourites = useMemo(() => {
    if (!hubDestHash) return [];
    touch(prefsEpoch);
    return loadRrcRoomFavourites(hubDestHash);
  }, [hubDestHash, prefsEpoch]);

  const autoJoinRooms = useMemo(() => {
    if (!hubDestHash) return [];
    touch(prefsEpoch);
    return loadRrcAutoJoinRooms(hubDestHash);
  }, [hubDestHash, prefsEpoch]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const running = await isReticulumSidecarRunning();
        if (!cancelled) {
          setSidecarRunning(running);
          if (running && !remoteSession) await refreshFromSidecar();
        }
      } catch (e) {
        console.debug('[RrcPanel] sidecar status ' + errLikeToLogString(e));
      }
    })();
    const unsub = window.electronAPI.reticulum.onStatus((s) => {
      setSidecarRunning(s.running);
      if (s.running && !remoteSession) {
        void refreshFromSidecar().catch((e: unknown) => {
          console.debug('[RrcPanel] refresh on status ' + errLikeToLogString(e));
        });
      }
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [refreshFromSidecar, remoteSession]);

  // The selected room only counts as seen while its conversation is on screen: the compact layout
  // shows the room list instead, and a message arriving then must still raise an unread.
  const conversationVisible = isActive && (!layoutMode.compact || compactPane === 'conversation');

  useEffect(() => {
    setRrcPanelFocused(conversationVisible);
    return () => {
      setRrcPanelFocused(false);
    };
  }, [conversationVisible, setRrcPanelFocused]);

  const handleCaughtUp = useCallback(() => {
    if (!conversationVisible || !historyReady || !activeRoom || !hubDestHash) return;
    const current = useRrcSessionStore.getState();
    if (
      !current.rrcPanelFocused ||
      !current.rrcReadingLatest ||
      isAppWindowInactive() ||
      current.focusedHubHash !== hubDestHash ||
      !rrcRoomsMatch(current.activeRoom ?? '', activeRoom)
    )
      return;
    clearUnread(activeRoom, hubDestHash);
  }, [conversationVisible, historyReady, activeRoom, hubDestHash, clearUnread]);
  const handleReadingLatestChange = useCallback(
    (readingLatest: boolean) => {
      if (hubDestHash && activeRoom)
        setReadingLatest(hubDestHash, activeRoom, conversationVisible && readingLatest);
    },
    [hubDestHash, activeRoom, conversationVisible, setReadingLatest],
  );

  /**
   * Stock rrcd `/who` uses emit_notice → a single Packet.send (no chunk/resource),
   * so busy rooms exceed the Link MDU (~431) and the hub drops the reply silently.
   * Leave one system line instead of letting the command look ignored.
   * Detection is reply-arrival based (not roster size): join-info may seed self
   * into the nicklist even when the full `/who` roster was dropped.
   */
  const scheduleWhoReplyWatchdog = useCallback(
    (room: string) => {
      if (!hubDestHash) return;
      const hub = hubDestHash.toLowerCase();
      window.setTimeout(() => {
        const s = useRrcSessionStore.getState();
        // Resolve the request hub from sessionsByHub — focused mirror fields
        // (status / hubDestHash) must not gate clearing pending or whoReplyMissing.
        const session = s.sessionsByHub.get(hub);
        if (session?.status !== 'active') return;
        if (!s.hasWhoReplyPending(room, hub)) return;
        s.clearWhoReplyPending(room, hub);
        s.addMessage(
          {
            id: `who-miss-${hub.slice(0, 8)}-${rrcRoomMatchKey(room)}-${Date.now()}`,
            room,
            kind: 'system',
            body: t('rrc.whoReplyMissing', { room }),
            timestamp: Date.now(),
          },
          { hubDestHash: hub },
        );
      }, RRC_WHO_REPLY_TIMEOUT_MS);
    },
    [hubDestHash, t],
  );

  const sendHubCommand = useCallback(
    async (body: string) => {
      if (status !== 'active' || !hubDestHash) return;
      const expanded = expandRrcHubSlashBody(body, activeRoom);
      const isWho = /^\s*\/(?:who|names)(?:\s|$)/i.test(expanded);
      const whoForceRoom = isWho
        ? resolveRrcWhoTranscriptForceRoom(
            expanded.replace(/^\s*\/names\b/i, '/who'),
            activeRoom,
            rooms.keys(),
          )
        : null;
      // Prefer the /who target room; otherwise the focused joined room (Python always sets K_ROOM).
      const hubRoom =
        (isWho ? whoForceRoom : null) ??
        (activeRoom && !activeRoom.startsWith('[') && !isRrcDmRoom(activeRoom)
          ? activeRoom
          : undefined);
      if (whoForceRoom) {
        const store = useRrcSessionStore.getState();
        store.reserveWhoTranscriptForce(whoForceRoom, hubDestHash);
        store.markWhoReplyPending(whoForceRoom, hubDestHash);
      }
      try {
        const res = await rrcSendBounded({
          hub_dest_hash: hubDestHash,
          room: hubRoom,
          body: expanded,
          type: 'msg',
        });
        if (!res.ok && whoForceRoom) {
          const store = useRrcSessionStore.getState();
          store.releaseWhoTranscriptForce(whoForceRoom, hubDestHash);
          store.clearWhoReplyPending(whoForceRoom, hubDestHash);
        } else if (res.ok && whoForceRoom) {
          scheduleWhoReplyWatchdog(whoForceRoom);
        }
      } catch (e: unknown) {
        if (whoForceRoom) {
          const store = useRrcSessionStore.getState();
          store.releaseWhoTranscriptForce(whoForceRoom, hubDestHash);
          store.clearWhoReplyPending(whoForceRoom, hubDestHash);
        }
        const msg = errLikeToLogString(e);
        console.debug('[RrcPanel] sendHubCommand failed ' + msg);
        setError(formatRrcErrorMessage(msg, t), hubDestHash);
      }
    },
    [activeRoom, hubDestHash, rooms, scheduleWhoReplyWatchdog, setError, status, t],
  );

  const requestRoomWho = useCallback(
    (roomRaw: string, force = false) => {
      if (status !== 'active' || !hubDestHash) return;
      const room = resolveRrcJoinRoomName(roomRaw, {
        listed: listedRooms,
        joined: [...rooms.keys()].map((name) => ({ name })),
      });
      // Never /who synthetic streams or per-peer DMs (client-local only).
      if (!room || room.startsWith('[') || isRrcDmRoom(room)) return;
      const token = rrcWhoCommandToken(room);
      if (!token) return;
      const session = useRrcSessionStore.getState();
      if (!force) {
        if (!session.markWhoRequested(room, hubDestHash)) return;
      } else {
        session.markWhoRequested(room, hubDestHash);
        session.reserveWhoTranscriptForce(room, hubDestHash);
      }
      session.markWhoReplyPending(room, hubDestHash);
      // Python rrc-web always sets K_ROOM on MSG (including /who). Roomless /who
      // works on some hubs but not others; slash commands are handled before
      // forward so K_ROOM does not turn this into room chat.
      void (async () => {
        try {
          const res = await window.electronAPI.reticulum.rrc.send({
            hub_dest_hash: hubDestHash,
            room,
            body: `/who ${token}`,
            type: 'msg',
          });
          if (!res.ok) {
            const next = useRrcSessionStore.getState();
            next.releaseWhoRequested(room, hubDestHash);
            next.clearWhoReplyPending(room, hubDestHash);
            if (force) next.releaseWhoTranscriptForce(room, hubDestHash);
          } else {
            // Re-arm pending in case a concurrent session transition cleared it
            // between the sync mark and this successful send (watchdog needs it).
            const next = useRrcSessionStore.getState();
            next.markWhoReplyPending(room, hubDestHash);
            scheduleWhoReplyWatchdog(room);
          }
        } catch (e: unknown) {
          const next = useRrcSessionStore.getState();
          next.releaseWhoRequested(room, hubDestHash);
          next.clearWhoReplyPending(room, hubDestHash);
          if (force) next.releaseWhoTranscriptForce(room, hubDestHash);
          console.debug('[RrcPanel] /who ' + errLikeToLogString(e));
        }
      })();
    },
    [status, hubDestHash, listedRooms, rooms, scheduleWhoReplyWatchdog],
  );

  // rrcd JOINED member lists are optional (off by default) — request `/who` once per join.
  useEffect(() => {
    if (remoteSession || status !== 'active' || !hubDestHash) return;
    for (const key of rooms.keys()) {
      if (!key || key.startsWith('[') || isRrcDmRoom(key)) continue;
      requestRoomWho(key, false);
    }
  }, [status, hubDestHash, remoteSession, rooms, requestRoomWho]);

  const hubList = useMemo(() => {
    const all = [...hubs.values()].filter((h) => hubMatchesSearch(h, hubSearch));
    const favourites = all.filter((h) => h.favorited);
    const discovered = all.filter(
      (h) => !h.favorited && (h.source === 'discovered' || h.source === 'manual' || h.hops != null),
    );
    const connected: RrcHubInfo[] = [];
    for (const [hash, session] of sessionsByHub) {
      if (!isRrcHubLinked(session.status)) continue;
      const catalog = hubs.get(hash);
      const hub: RrcHubInfo = catalog
        ? { ...catalog }
        : {
            destination_hash: hash,
            display_name: session.hubName,
            source: 'manual',
          };
      if (!hubMatchesSearch(hub, hubSearch)) continue;
      connected.push(hub);
    }
    return { connected, favourites, discovered };
  }, [hubs, hubSearch, sessionsByHub]);

  // Subscribed before `roomList` (it reads the set during render). A block swaps the Set.
  const reticulumBlockedHashes = useBlockStore((s) => s.byProtocol.reticulum?.hashes);

  const roomList = useMemo(() => {
    // Open-DM rows for blocked RRC identities are hidden; the rooms stay in the store, so an
    // unblock brings them back.
    const list = [...rooms.values()].filter((r) => {
      const peer = parseRrcDmRoomKey(r.name);
      return !(peer && reticulumBlockedHashes?.has(peer));
    });
    const keys = new Set(list.map((r) => rrcRoomMatchKey(r.name)));
    const ensureSynthetic = (name: string) => {
      if (keys.has(rrcRoomMatchKey(name))) return;
      let unread = 0;
      for (const [room, count] of unreadByRoom) {
        if (rrcRoomMatchKey(room) === rrcRoomMatchKey(name)) unread += count;
      }
      if (unread > 0 || (activeRoom != null && rrcRoomsMatch(activeRoom, name))) {
        list.push({ name, members: [], member_count: 0 });
        keys.add(rrcRoomMatchKey(name));
      }
    };
    // Per-peer DMs live in `rooms` via openDm; only ensure hub stream synthetically.
    ensureSynthetic(RRC_HUB_STREAM_ROOM);
    return list;
  }, [rooms, unreadByRoom, activeRoom, reticulumBlockedHashes]);

  const dmRoomLabels = useMemo(() => {
    const map = new Map<string, string>();
    for (const room of rooms.values()) {
      if (!isRrcDmRoom(room.name)) continue;
      const hash = parseRrcDmRoomKey(room.name);
      if (!hash) continue;
      const nick = room.members?.[0]?.nickname ?? null;
      map.set(
        rrcRoomMatchKey(room.name),
        rrcDmDisplayLabel({ identity_hash: hash, nickname: nick }),
      );
    }
    return map;
  }, [rooms]);

  const unreadForHub = useRrcSessionStore((s) => s.unreadForHub);

  const joinedKeys = useMemo(
    () => new Set([...rooms.keys()].map((k) => rrcRoomMatchKey(k))),
    [rooms],
  );

  const recentNotJoined = useMemo(
    () =>
      recentRooms.filter(
        (r) =>
          !joinedKeys.has(rrcRoomMatchKey(r)) && !listedRooms.some((l) => rrcRoomsMatch(l.name, r)),
      ),
    [recentRooms, joinedKeys, listedRooms],
  );

  const storedActiveMessages = useRrcSessionStore(selectRrcActiveRoomMessages);
  const reticulumBlockIdentityId = useReticulumBlocklistIdentityId();
  // Lines from blocked RRC identities are hidden here, so the chat view, AI and reactions agree.
  const activeMessages = useMemo(
    () => filterBlockedRrcMessages(storedActiveMessages, localIdentityHash, reticulumBlockedHashes),
    [storedActiveMessages, localIdentityHash, reticulumBlockedHashes],
  );
  /** All transcripts for this hub — the fallback source for hash-only nicklist rows. */
  const hubMessages = useRrcSessionStore((s) => s.messages);
  const cachedHubNicks = useRrcSessionStore(selectRrcFocusedHubNicks);
  const activeRoomInfo = activeRoom ? rooms.get(activeRoom) : undefined;
  const muteKey = hubDestHash && activeRoom ? rrcMuteViewKey(hubDestHash, activeRoom) : null;
  const isMuted =
    hubDestHash && activeRoom ? isRrcRoomMuted(hubDestHash, activeRoom, mutedViews) : false;
  const activeDmPeerHash = activeRoom ? parseRrcDmRoomKey(activeRoom) : null;
  const activeDmLabel = activeDmPeerHash
    ? (dmRoomLabels.get(rrcRoomMatchKey(activeRoom!)) ??
      rrcDmDisplayLabel({ identity_hash: activeDmPeerHash, nickname: null }))
    : null;

  const whisperComposerPlaceholder = useMemo(() => {
    if (!activeDmLabel) return undefined;
    return t('rrc.whisperReplyPlaceholder', { name: activeDmLabel });
  }, [activeDmLabel, t]);

  const activeRoomHeaderLabel = activeDmLabel ?? activeRoom;
  const connected =
    status === 'active' || status === 'awaiting_welcome' || status === 'reconnecting';
  const connectInFlight = status === 'connecting' || status === 'awaiting_welcome';
  /** Cancel/disconnect while connecting — hubs stay clickable (do not gate on connectInFlight). */
  const canCancelSession =
    status === 'connecting' ||
    status === 'awaiting_welcome' ||
    status === 'reconnecting' ||
    status === 'active';
  const cancelSessionLabel = connectInFlight || status === 'reconnecting';
  const showNicklist =
    Boolean(activeRoom) &&
    activeRoom !== RRC_HUB_STREAM_ROOM &&
    !activeRoom?.startsWith('[') &&
    !isRrcDmRoom(activeRoom);

  const historyNicks = useMemo(
    // Transcript sightings first — `applyRrcHistoryNicksToMembers` takes the first
    // match, and a loaded transcript is fresher than the SQLite cache row.
    () => [...collectRrcNicksForHub(hubMessages, hubDestHash), ...cachedHubNicks],
    [cachedHubNicks, hubMessages, hubDestHash],
  );

  const nicklistMembers = useMemo(() => {
    let members = dedupeRrcMembers(
      applyRrcHistoryNicksToMembers(activeRoomInfo?.members ?? [], historyNicks),
    );
    if (localIdentityHash || nickname) {
      const selfIdx = members.findIndex((m) => {
        if (localIdentityHash && rrcIdentityHashesMatch(m.identity_hash, localIdentityHash)) {
          return true;
        }
        return Boolean(
          nickname && m.nickname?.trim().toLowerCase() === nickname.trim().toLowerCase(),
        );
      });
      if (selfIdx >= 0) {
        const cur = members[selfIdx];
        if (cur) {
          members[selfIdx] = {
            identity_hash:
              localIdentityHash && rrcIdentityHashesMatch(cur.identity_hash, localIdentityHash)
                ? localIdentityHash.length >= cur.identity_hash.length
                  ? localIdentityHash
                  : cur.identity_hash
                : cur.identity_hash,
            nickname: nickname || cur.nickname,
          };
        }
      } else if (nickname) {
        members = [
          {
            identity_hash: localIdentityHash ?? `nick:${nickname.toLowerCase()}`,
            nickname,
          },
          ...members,
        ];
      }
      members = dedupeRrcMembers(members);
    }
    return members;
  }, [activeRoomInfo?.members, historyNicks, localIdentityHash, nickname]);

  const chatCompleteMembers = useMemo(() => {
    if (!isRrcDmRoom(activeRoom)) return nicklistMembers;
    const peerHash = parseRrcDmRoomKey(activeRoom);
    const peerNick = activeRoomInfo?.members?.[0]?.nickname ?? null;
    return buildRrcWhisperCompleteMembers({
      lastWhisperPeer: peerHash ? { identity_hash: peerHash, nickname: peerNick } : null,
      messages: activeMessages,
      localIdentityHash,
      selfNickname: nickname,
    });
  }, [
    activeRoom,
    activeRoomInfo?.members,
    activeMessages,
    localIdentityHash,
    nickname,
    nicklistMembers,
  ]);

  const displayError = lastError ? formatRrcErrorMessage(lastError, t) : null;

  const handleConnect = useCallback(
    async (hash: string, opts?: { focus?: boolean }): Promise<string | null> => {
      const target = hash.trim().toLowerCase();
      if (!target) return t('rrc.invalidHubHash');
      if (remoteSession) {
        remoteSession.connectHub(target);
        return null;
      }
      const wantFocus = opts?.focus !== false;
      const session = useRrcSessionStore.getState();
      const existing = session.sessionsByHub.get(target);
      const targetNickLimit = existing?.limits.max_nick_bytes;
      const nickLim = computeRrcByteLimitStatus(nickname, targetNickLimit);
      if (nickLim?.phase === 'overMax') {
        const message = t('rrc.nickLimit.overMax', { limit: nickLim.limit });
        setError(message, target);
        return message;
      }
      // Already tracked and connecting/active — just bring it into focus, never re-connect.
      if (existing && isRrcHubLinked(existing.status)) {
        if (wantFocus) setFocusedHub(target);
        return null;
      }
      if (!existing && session.sessionsByHub.size >= MAX_RRC_HUB_SESSIONS) {
        // Surface on whichever hub is currently focused — do not create a phantom session slot.
        const message = t('rrc.maxHubsConnected');
        setError(message);
        return message;
      }
      // Auto-connect batch should not steal focus; still focus when nothing is selected.
      if (wantFocus || !session.focusedHubHash) {
        setFocusedHub(target);
      }
      // Optimistic UI so Cancel appears immediately (sidecar may still be aborting prior connect);
      // this also creates the hub's session before the intent/error mutations below.
      useRrcSessionStore.getState().applyStatus('connecting', target, null);
      setRrcHubDisconnectSuppressed(target, false);
      clearRrcHubAutoJoinBackoff(target);
      setDisconnectIntent(false, target);
      setError(null, target);
      try {
        const res = await window.electronAPI.reticulum.rrc.connect({
          dest_hash: target,
          nickname,
        });
        if (!res.ok) {
          const err = res.error ?? t('rrc.connectFailed');
          // Superseded by Cancel or a newer hub selection — not a user-facing failure.
          if (/cancelled/i.test(err)) return err;
          const message = formatRrcErrorMessage(err, t);
          setError(message, target);
          // Sidecar may not emit disconnect for HTTP-level reject; clear optimistic connecting.
          const cur = useRrcSessionStore.getState().sessionsByHub.get(target);
          if (cur?.status === 'connecting' || cur?.status === 'awaiting_welcome') {
            useRrcSessionStore.getState().clearHubSession(target);
          }
          return message;
        }
        return null;
      } catch (e) {
        console.debug('[renderer/components/RrcPanel] catch:', e);
        const msg = errLikeToLogString(e);
        if (/cancelled/i.test(msg)) return msg;

        const message = formatRrcErrorMessage(msg, t);
        setError(message, target);
        const cur = useRrcSessionStore.getState().sessionsByHub.get(target);
        if (cur?.status === 'connecting' || cur?.status === 'awaiting_welcome') {
          useRrcSessionStore.getState().clearHubSession(target);
        }
        return message;
      }
    },
    [nickname, remoteSession, setDisconnectIntent, setError, setFocusedHub, t],
  );

  // Batch-connect hubs marked for auto-join when the Reticulum stack is up.
  // Shared with App-level useRrcStartupAutoConnect so cold start works without this panel.
  useEffect(() => {
    if (!sidecarRunning || remoteSession) return;
    touch(hubAutoJoinEpoch);
    void runRrcHubAutoConnectBatch(nickname);
    // Do not depend on sessionsByHub — clearHubSession after Disconnect must not re-fire auto-join.
  }, [sidecarRunning, hubAutoJoinEpoch, nickname, remoteSession]);

  const handleDisconnect = useCallback(async () => {
    const target = hubDestHash;
    if (!target) return;
    if (remoteSession) {
      remoteSession.disconnectHub();
      return;
    }
    setDisconnectIntent(true, target);
    try {
      const res = await window.electronAPI.reticulum.rrc.disconnect({ dest_hash: target });
      if (!res.ok) {
        setDisconnectIntent(false, target);
        setError(t('rrc.disconnectFailed'), target);
        return;
      }
      setRrcHubDisconnectSuppressed(target, true);
      clearHubSession(target);
    } catch (e) {
      console.warn('mcL0613 [RrcPanel] disconnect ' + errLikeToLogString(e));
      setDisconnectIntent(false, target);
      setError(formatRrcErrorMessage(errLikeToLogString(e), t), target);
    }
  }, [clearHubSession, hubDestHash, remoteSession, setDisconnectIntent, setError, t]);

  const connectManualHash = useCallback(
    async (rawHash: string): Promise<string | null> => {
      const clean = normalizeRrcHubHash(rawHash);
      if (!clean) {
        const message = t('rrc.invalidHubHash');
        setError(message);
        return message;
      }
      const hub = await upsertManual(clean);
      if (!hub) {
        const message = t('rrc.connectFailed');
        setError(message);
        return message;
      }
      const outcomeError = await handleConnect(hub.destination_hash);
      if (outcomeError) return outcomeError;
      setManualHash('');
      return null;
    },
    [upsertManual, handleConnect, setError, t],
  );

  const handleManualConnect = useCallback(async () => {
    await connectManualHash(manualHash);
  }, [connectManualHash, manualHash]);

  const joinRoom = useCallback(
    async (roomRaw: string, key?: string) => {
      if (!hubDestHash) return;
      if (remoteSession) {
        remoteSession.joinRoom(roomRaw, key);
        return;
      }
      const roomLim = computeRrcByteLimitStatus(roomRaw, limits.max_room_name_bytes);
      if (roomLim?.phase === 'overMax') {
        setError(t('rrc.roomNameLimit.overMax', { limit: roomLim.limit }));
        return;
      }
      const room = resolveRrcJoinRoomName(roomRaw, {
        listed: listedRooms,
        joined: [...rooms.keys()].map((name) => ({ name })),
      });
      if (!room) return;
      // Never hub-JOIN synthetic streams or per-peer DMs.
      if (room.startsWith('[') || isRrcDmRoom(room)) {
        if (isRrcDmRoom(room)) setActiveRoom(room);
        return;
      }
      // Already in this channel (possibly under `#name` vs `name`) — focus only.
      const existingKey = [...rooms.keys()].find((k) => rrcRoomsMatch(k, room));
      if (existingKey) {
        setActiveRoom(existingKey);
        return;
      }
      setActionBusy(true);
      try {
        const res = await window.electronAPI.reticulum.rrc.join({
          hub_dest_hash: hubDestHash,
          room,
          key: key?.trim() || undefined,
        });
        if (!res.ok) {
          setError(formatRrcErrorMessage(res.error ?? t('rrc.joinFailed'), t));
        } else {
          setActiveRoom(room);
          pushRrcRecentRoom(hubDestHash, rrcRoomMatchKey(room));
          setRecentRoomsEpoch((n) => n + 1);
        }
      } catch (e) {
        console.debug('[renderer/components/RrcPanel] catch:', e);

        setError(formatRrcErrorMessage(errLikeToLogString(e), t));
      } finally {
        setActionBusy(false);
      }
    },
    [
      hubDestHash,
      limits.max_room_name_bytes,
      listedRooms,
      remoteSession,
      rooms,
      setActiveRoom,
      setError,
      t,
    ],
  );

  // Micron / deep-link rrc:// — upsert hub, connect/focus; room join waits until linked.
  useEffect(() => {
    if (remoteSession) return;
    const openFromLink = async (detail: OpenRrcHubDetail) => {
      const hub = await upsertManual(detail.hubHash, detail.destName ?? undefined);
      const hash = hub?.destination_hash ?? detail.hubHash;
      await handleConnect(hash, { focus: true });
    };

    const pending = takePendingRrcHubOpen();
    if (pending) {
      void openFromLink(pending);
    }

    const onOpen = (event: Event) => {
      // Prefer the event detail; clear any queued pending so remount does not double-connect.
      takePendingRrcHubOpen();
      const detail = (event as CustomEvent<OpenRrcHubDetail>).detail;
      if (!detail?.hubHash) return;
      void openFromLink(detail);
    };
    window.addEventListener(OPEN_RRC_HUB_EVENT, onOpen);
    return () => {
      window.removeEventListener(OPEN_RRC_HUB_EVENT, onOpen);
    };
  }, [handleConnect, remoteSession, upsertManual]);

  useEffect(() => {
    if (!hubDestHash || status !== 'active') return;
    const room = consumePendingRrcLinkJoin(hubDestHash);
    if (!room) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- deep-link room join after hub becomes active
    void joinRoom(room);
  }, [hubDestHash, status, joinRoom]);

  const handlePart = useCallback(
    async (room?: string) => {
      if (!hubDestHash) return;
      if (remoteSession) {
        remoteSession.partRoom(room);
        return;
      }
      const raw = (room ?? activeRoom)?.trim();
      if (!raw || raw.startsWith('[')) return;
      // Client-local leave for per-peer DMs (no hub PART).
      if (isRrcDmRoom(raw)) {
        closeDm(raw, hubDestHash);
        return;
      }
      // Wire PART must use the same spelling as JOIN (rrcd treats #general ≠ general).
      const joinedKey = [...rooms.keys()].find((k) => rrcRoomsMatch(k, raw));
      const target =
        joinedKey ??
        resolveRrcJoinRoomName(raw, {
          listed: listedRooms,
          joined: [...rooms.values()],
        });
      if (!target || isRrcDmRoom(target)) return;
      markPartIntent(target);
      setActionBusy(true);
      try {
        const res = await window.electronAPI.reticulum.rrc.part({
          hub_dest_hash: hubDestHash,
          room: target,
        });
        if (!res.ok) {
          useRrcSessionStore.getState().clearPartIntent(target);
          setError(formatRrcErrorMessage(res.error ?? t('rrc.partFailed'), t));
        }
      } catch (e) {
        console.warn('mcL0614 [RrcPanel] part ' + errLikeToLogString(e));
        useRrcSessionStore.getState().clearPartIntent(target);
        setError(formatRrcErrorMessage(errLikeToLogString(e), t));
      } finally {
        setActionBusy(false);
      }
    },
    [
      activeRoom,
      closeDm,
      hubDestHash,
      listedRooms,
      markPartIntent,
      remoteSession,
      rooms,
      setError,
      t,
    ],
  );

  const appendSystemLines = useCallback(
    (lines: string[]) => {
      const room = activeRoom ?? RRC_HUB_STREAM_ROOM;
      if (!activeRoom) setActiveRoom(RRC_HUB_STREAM_ROOM);
      for (const line of lines) {
        addMessage({
          id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, // NOSONAR non-crypto local UI row id
          room,
          kind: 'system',
          body: line,
          timestamp: Date.now(),
        });
      }
    },
    [activeRoom, addMessage, setActiveRoom],
  );

  const setRrcSendError = useCallback(
    (message: string | null) => {
      if (!message) {
        useRrcSessionStore.getState().setError(null);
        return;
      }
      if (isRrcHubMsgBodyLimitError(message) || isRrcHubNickLimitError(message)) {
        // Composer / field counters already explain hub WELCOME limits.
        return;
      }
      useRrcSessionStore.getState().setError(message);
      // Sidecar already rejected the send — demote Connected before the next click.
      if (isRrcDeadSessionSendError(message) && hubDestHash) {
        void reconcileRrcHubAfterDeadSend(hubDestHash);
      }
    },
    [hubDestHash],
  );

  const handleSend = useCallback(
    async (text: string) => {
      type SlashInput = RrcSlashResult;
      const runSlashHelp = (): void => {
        appendSystemLines(RRC_HELP_I18N_KEYS.map((k) => t(k)));
        return;
      };
      const runSlashUsage = (messageKey: string): void => {
        useRrcSessionStore.getState().setError(t(asAppTranslationKey(messageKey)));
        return;
      };
      const runSlashNick = async (nickname: string): Promise<void> => {
        if (remoteSession) {
          remoteSession.setNickname(nickname);
          return;
        }
        const { rrcApplyNicknameChange } = await import('@/renderer/lib/rrc/rrcApplyNickname');
        const applied = await rrcApplyNicknameChange(nickname);
        if (!applied.ok) {
          if (applied.kind === 'overMax') {
            throw new RrcComposerPreflightError(
              t('rrc.nickLimit.overMax', { limit: applied.limit }),
            );
          }
          setRrcSendError(
            applied.message.startsWith('rrc.')
              ? t(asAppTranslationKey(applied.message))
              : applied.message,
          );
          return;
        }
        appendSystemLines([t('rrc.slash.nickChanged', { name: nickname })]);
        return;
      };
      const runSlashJoin = async (room: string, key?: string): Promise<void> => {
        const roomLim = computeRrcByteLimitStatus(room, limits.max_room_name_bytes);
        if (roomLim?.phase === 'overMax') {
          throw new RrcComposerPreflightError(
            t('rrc.roomNameLimit.overMax', { limit: roomLim.limit }),
          );
        }
        await joinRoom(room, key);
        return;
      };
      const runSlashPart = async (room?: string): Promise<void> => {
        await handlePart(room);
        return;
      };
      const runSlashMe = async (action: string): Promise<void> => {
        if (status !== 'active' || !hubDestHash) {
          useRrcSessionStore.getState().setError(t('rrc.sendFailed'));
          return;
        }
        if (!activeRoom || activeRoom.startsWith('[') || isRrcDmRoom(activeRoom)) {
          useRrcSessionStore.getState().setError(t('rrc.joinRoomPrompt'));
          return;
        }
        const bodyLim = computeRrcByteLimitStatus(
          action,
          resolveRrcMsgBodyLimit(limits.max_msg_body_bytes),
        );
        if (bodyLim?.phase === 'overMax') {
          throw new RrcComposerPreflightError(t('rrc.byteLimit.overMax', { limit: bodyLim.limit }));
        }
        const res = await rrcSendBounded({
          hub_dest_hash: hubDestHash,
          room: activeRoom,
          body: action,
          type: 'action',
        });
        if (!res.ok) {
          setRrcSendError(res.error ?? t('rrc.sendFailed'));
          return;
        }
        return;
      };
      const runSlashMsg = async (target: string, text: string): Promise<void> => {
        // Every exit that does not send throws, so the user can fix the target or retry.
        if (status !== 'active' || !hubDestHash) {
          throw new RrcMsgNotSentError(t('rrc.sendFailed'));
        }
        if (!capabilities.direct_notice) {
          throw new RrcMsgNotSentError(t('rrc.directNoticeUnsupported'));
        }
        const members = activeRoomInfo?.members ?? [];
        const allMembers = [...members, ...[...rooms.values()].flatMap((r) => r.members ?? [])];
        const resolved = resolveRrcMsgTarget(target, allMembers);
        if (resolved?.identity_hash.length !== 32) {
          throw new RrcMsgNotSentError(t('rrc.slash.msgTargetNotFound'));
        }
        const bodyLim = computeRrcByteLimitStatus(
          text,
          resolveRrcMsgBodyLimit(limits.max_msg_body_bytes),
        );
        if (bodyLim?.phase === 'overMax') {
          throw new RrcComposerPreflightError(t('rrc.byteLimit.overMax', { limit: bodyLim.limit }));
        }
        let res: RrcSendResult;
        try {
          res = await rrcSendBounded({
            hub_dest_hash: hubDestHash,
            body: text,
            type: 'notice',
            dst_hash: resolved.identity_hash,
          });
        } catch (e) {
          console.warn('mcL0615 [RrcPanel] /msg send ' + errLikeToLogString(e));
          throw new RrcMsgNotSentError(formatRrcErrorMessage(errLikeToLogString(e), t));
        }
        if (!res.ok) {
          const error = res.error ?? t('rrc.sendFailed');
          // Sidecar already rejected the send: demote Connected before the next click.
          if (isRrcDeadSessionSendError(error)) void reconcileRrcHubAfterDeadSend(hubDestHash);
          throw new RrcMsgNotSentError(formatRrcErrorMessage(error, t));
        }
        const dmRoom = rrcDmRoomKey(resolved.identity_hash);
        openDm(
          {
            identity_hash: resolved.identity_hash,
            nickname: resolved.nickname ?? null,
          },
          hubDestHash,
          { focus: true },
        );
        addMessage({
          id: res.id ?? `whisper-out-${Date.now()}`,
          room: dmRoom,
          kind: 'msg',
          body: text,
          nickname: nickname || null,
          sender_hash: localIdentityHash,
          timestamp: Date.now(),
          dst_hash: resolved.identity_hash,
        });
        return;
      };
      const runSlashClear = (): void => {
        clearActiveRoomMessages();
        return;
      };
      const runSlashQuit = async (): Promise<void> => {
        await handleDisconnect();
        return;
      };
      const runLocalSlash = async (
        parsed: Extract<SlashInput, { kind: 'local' }>,
      ): Promise<void> => {
        if (parsed.command === 'help') {
          runSlashHelp();
          return;
        }
        if (parsed.command === 'usage') {
          runSlashUsage(parsed.messageKey);
          return;
        }
        if (parsed.command === 'nick') {
          await runSlashNick(parsed.nickname);
          return;
        }
        if (parsed.command === 'join') {
          await runSlashJoin(parsed.room, parsed.key);
          return;
        }
        if (parsed.command === 'part') {
          await runSlashPart(parsed.room);
          return;
        }
        if (parsed.command === 'me') {
          await runSlashMe(parsed.action);
          return;
        }
        if (parsed.command === 'msg') {
          await runSlashMsg(parsed.target, parsed.text);
          return;
        }
        if (parsed.command === 'clear') {
          runSlashClear();
          return;
        }
        if (parsed.command === 'quit') {
          await runSlashQuit();
          return;
        }
      };
      const runHubSlash = async (parsed: Extract<SlashInput, { kind: 'hub' }>): Promise<void> => {
        if (status !== 'active' || !hubDestHash) {
          useRrcSessionStore.getState().setError(t('rrc.sendFailed'));
          return;
        }
        const expanded = expandRrcHubSlashBody(parsed.body, activeRoom);
        const isWho = /^\s*\/(?:who|names)(?:\s|$)/i.test(expanded);
        const whoForceRoom = isWho
          ? resolveRrcWhoTranscriptForceRoom(
              expanded.replace(/^\s*\/names\b/i, '/who'),
              activeRoom,
              rooms.keys(),
            )
          : null;
        if (whoForceRoom) {
          const store = useRrcSessionStore.getState();
          store.reserveWhoTranscriptForce(whoForceRoom, hubDestHash);
          store.markWhoReplyPending(whoForceRoom, hubDestHash);
        }
        const commandRoom =
          (isWho ? whoForceRoom : null) ??
          (activeRoom && !activeRoom.startsWith('[') && !isRrcDmRoom(activeRoom)
            ? activeRoom
            : undefined);
        let res: RrcSendResult;
        try {
          res = await rrcSendBounded({
            hub_dest_hash: hubDestHash,
            room: commandRoom,
            body: expanded,
            type: 'msg',
          });
        } catch (e) {
          if (whoForceRoom) {
            const store = useRrcSessionStore.getState();
            store.releaseWhoTranscriptForce(whoForceRoom, hubDestHash);
            store.clearWhoReplyPending(whoForceRoom, hubDestHash);
          }
          throw e;
        }
        if (!res.ok) {
          if (whoForceRoom) {
            const store = useRrcSessionStore.getState();
            store.releaseWhoTranscriptForce(whoForceRoom, hubDestHash);
            store.clearWhoReplyPending(whoForceRoom, hubDestHash);
          }
          setRrcSendError(res.error ?? t('rrc.sendFailed'));
          return;
        }
        if (whoForceRoom) scheduleWhoReplyWatchdog(whoForceRoom);
        appendSystemLines([t('rrc.slash.commandSent', { cmd: expanded })]);
        return;
      };
      const sendActiveDm = async (
        parsed: Extract<SlashInput, { kind: 'chat' }>,
        activeDmHash: string | null,
      ): Promise<void> => {
        if (!activeRoom || !activeDmHash) return;
        if (status !== 'active' || !hubDestHash) {
          useRrcSessionStore.getState().setError(t('rrc.sendFailed'));
          return;
        }
        if (!capabilities.direct_notice) {
          useRrcSessionStore.getState().setError(t('rrc.directNoticeUnsupported'));
          return;
        }
        const res = await rrcSendBounded({
          hub_dest_hash: hubDestHash,
          body: parsed.body,
          type: 'notice',
          dst_hash: activeDmHash,
        });
        if (!res.ok) {
          setRrcSendError(res.error ?? t('rrc.sendFailed'));
          return;
        }
        addMessage({
          // The wire id lets the peer's reactions find this line; the hub sends no echo.
          id: res.id ?? `whisper-out-${Date.now()}`,
          room: activeRoom,
          kind: 'msg',
          body: parsed.body,
          nickname: nickname || null,
          sender_hash: localIdentityHash,
          timestamp: Date.now(),
          dst_hash: activeDmHash,
        });
        return;
      };
      const sendRoomMessage = async (
        parsed: Extract<SlashInput, { kind: 'chat' }>,
      ): Promise<void> => {
        if (!activeRoom || activeRoom.startsWith('[')) {
          useRrcSessionStore.getState().setError(t('rrc.joinRoomPrompt'));
          return;
        }
        if (status !== 'active' || !hubDestHash) {
          useRrcSessionStore.getState().setError(t('rrc.sendFailed'));
          return;
        }
        const res = await rrcSendBounded({
          hub_dest_hash: hubDestHash,
          room: activeRoom,
          body: parsed.body,
          type: 'msg',
        });
        if (!res.ok) {
          setRrcSendError(res.error ?? t('rrc.sendFailed'));
          return;
        }
      };
      try {
        const parsed = parseRrcSlashInput(text);
        if (!parsed) return;

        if (parsed.kind === 'local') {
          await runLocalSlash(parsed);
          return;
        }
        if (parsed.kind === 'hub') {
          await runHubSlash(parsed);
          return;
        }

        const activeDmHash = activeRoom ? parseRrcDmRoomKey(activeRoom) : null;
        if (activeRoom && activeDmHash) {
          await sendActiveDm(parsed, activeDmHash);
          return;
        }
        await sendRoomMessage(parsed);
      } catch (e) {
        // Keep the draft: ChatComposer only clears after onInterceptSend resolves.
        if (e instanceof RrcComposerPreflightError || e instanceof RrcMsgNotSentError) throw e;
        console.warn('mcL0616 [RrcPanel] send ' + errLikeToLogString(e));
        useRrcSessionStore.getState().setError(formatRrcErrorMessage(errLikeToLogString(e), t));
      }
    },
    [
      activeRoom,
      activeRoomInfo,
      addMessage,
      appendSystemLines,
      capabilities.direct_notice,
      clearActiveRoomMessages,
      handleDisconnect,
      handlePart,
      hubDestHash,
      joinRoom,
      limits.max_msg_body_bytes,
      limits.max_room_name_bytes,
      localIdentityHash,
      nickname,
      openDm,
      remoteSession,
      rooms,
      scheduleWhoReplyWatchdog,
      setRrcSendError,
      status,
      t,
    ],
  );

  /**
   * rrc-extensions.md reaction: an ordinary MSG whose body is the emoji, plus `react_to`.
   * Room reactions come back through the hub echo; a DM reaction has no echo, so add it here.
   */
  const handleReact = useCallback(
    async (target: RrcChatMessage, glyph: string) => {
      if (status !== 'active' || !hubDestHash || !activeRoom) {
        setRrcSendError(t('chatPanel.reactionFailed'));
        return;
      }
      const dmHash = parseRrcDmRoomKey(activeRoom);
      if (dmHash && !capabilities.direct_notice) {
        setRrcSendError(t('rrc.directNoticeUnsupported'));
        return;
      }
      try {
        const res = await rrcSendBounded(
          dmHash
            ? {
                hub_dest_hash: hubDestHash,
                body: glyph,
                type: 'notice',
                dst_hash: dmHash,
                react_to: target.id,
              }
            : {
                hub_dest_hash: hubDestHash,
                room: activeRoom,
                body: glyph,
                type: 'msg',
                react_to: target.id,
              },
        );
        if (!res.ok) {
          setRrcSendError(res.error ?? t('chatPanel.reactionFailed'));
          return;
        }
        if (dmHash && res.id) {
          addMessage({
            id: res.id,
            room: activeRoom,
            kind: 'msg',
            body: glyph,
            nickname: nickname || null,
            sender_hash: localIdentityHash,
            timestamp: Date.now(),
            dst_hash: dmHash,
            react_to: target.id,
          });
        }
      } catch (e) {
        console.warn('mcL0617 [RrcPanel] react ' + errLikeToLogString(e));
        setRrcSendError(formatRrcErrorMessage(errLikeToLogString(e), t));
      }
    },
    [
      activeRoom,
      addMessage,
      capabilities.direct_notice,
      hubDestHash,
      localIdentityHash,
      nickname,
      setRrcSendError,
      status,
      t,
    ],
  );

  const toggleMute = () => {
    if (!muteKey) return;
    const next = new Set(mutedViews);
    if (isMuted && hubDestHash && activeRoom) {
      for (const key of next) {
        if (isRrcRoomMuted(hubDestHash, activeRoom, new Set([key]))) next.delete(key);
      }
    } else next.add(muteKey);
    setMutedViews(next);
  };

  const bannerText = moderationBanner
    ? moderationBanner.startsWith('rrc.')
      ? t(asAppTranslationKey(moderationBanner))
      : moderationBanner
    : null;

  const effectiveListView: RrcListView = connected ? listView : 'hubs';
  const membersOpen = layoutMode.sideOverlay ? membersSheetOpen : membersPinned;
  const setMembersOpen = (open: boolean) => {
    if (layoutMode.sideOverlay) {
      setMembersSheetOpen(open);
      return;
    }
    setMembersPinned(open);
    persistCollapsed(NICK_LIST_COLLAPSED_KEY, !open);
  };
  const toggleListOpen = () => {
    const next = !listOpen;
    setListOpen(next);
    persistCollapsed(COLLAPSED_KEY, !next);
    persistCollapsed(ROOM_LIST_COLLAPSED_KEY, !next);
  };
  const chooseListView = (view: RrcListView) => {
    setListView(view);
    try {
      localStorage.setItem(LIST_VIEW_KEY, view);
    } catch (e: unknown) {
      console.debug('[renderer/components/RrcPanel] catch:', e);
    }
  };
  const namedRoomOpen =
    Boolean(activeRoom) && !activeRoom?.startsWith('[') && !isRrcDmRoom(activeRoom);
  const memberCount = activeRoomInfo?.members?.length ?? activeRoomInfo?.member_count;
  const headerTitle =
    activeRoomHeaderLabel ?? hubName ?? hubDestHash?.slice(0, 8) ?? t('rrc.selectHubPrompt');
  const aiEnabled = useAiSummaryStore((s) => s.status?.enabled === true);
  const summaryMessages = useMemo(
    () =>
      aiEnabled
        ? activeMessages
            // A reaction is an emoji MSG pointing at another line, not conversation.
            .filter((m) => (m.kind === 'msg' || m.kind === 'action') && !m.react_to)
            .map((m) => ({
              at: m.timestamp,
              sender: (m.nickname ?? m.sender_hash ?? '').slice(0, 120),
              body: m.body,
            }))
        : [],
    [aiEnabled, activeMessages],
  );
  const summary = useConversationSummary({
    key: `reticulum:rrc:${hubDestHash}::${activeRoom}`,
    label: activeRoom ?? '',
    protocol: 'reticulum',
    surface: 'rrc',
    messages: summaryMessages,
    watermark:
      readBoundary ??
      (hubDestHash && activeRoom
        ? (loadPersistedRrcLastRead()[rrcReadKey(hubDestHash, activeRoom)] ?? 0)
        : 0),
    // RRC read marks are stamped times, not arrival times (rrcReadWatermark.ts).
    watermarkClock: 'stamp',
    available: !!hubDestHash && !!activeRoom,
    history:
      hubDestHash && activeRoom
        ? { protocol: 'reticulum', surface: 'rrc', hubHash: hubDestHash, room: activeRoom }
        : null,
  });

  const headerHub = activeRoomHeaderLabel ? (hubName ?? hubDestHash?.slice(0, 8)) : null;
  const statusDotTone: StatusDotTone =
    status === 'active'
      ? 'ok'
      : status === 'connecting' || status === 'awaiting_welcome' || status === 'reconnecting'
        ? 'warn'
        : 'off';

  const listColumn = (
    <>
      <div className="border-ink-800 flex shrink-0 flex-col gap-1 border-b px-3 py-1.5">
        <div className="flex min-h-8 flex-wrap items-center gap-1.5 gap-y-1">
          <SegmentedControl
            aria-label={t('rrc.listViewAria')}
            value={effectiveListView}
            onChange={chooseListView}
            options={[
              { value: 'rooms', label: t('rrc.rooms'), disabled: !connected },
              { value: 'hubs', label: t('rrc.hubsShort') },
            ]}
          />
          <span className="flex-1" />
          {windowActions}
          {!remoteSession ? (
            <IconButton
              size="sm"
              aria-label={t('rrc.connectByHash')}
              title={t('rrc.connectByHash')}
              disabled={!sidecarRunning}
              onClick={() => {
                manualHashPromptGenRef.current += 1;
                setManualHashModalOpen(true);
              }}
              icon={<Link2 aria-hidden className="h-3.5 w-3.5" size={14} />}
            />
          ) : null}
          {effectiveListView === 'hubs' ? (
            <IconButton
              size="sm"
              aria-label={t('rrc.refreshHubs')}
              disabled={!sidecarRunning}
              onClick={() => {
                if (remoteSession) remoteSession.refreshHubs();
                else void refreshFromSidecar();
              }}
              icon={<RefreshCw aria-hidden className="h-3.5 w-3.5" size={14} />}
            />
          ) : (
            <IconButton
              size="sm"
              aria-label={t('rrc.refreshRoomList')}
              disabled={actionBusy}
              onClick={() => {
                if (remoteSession) remoteSession.listRooms();
                else void sendHubCommand('/list');
              }}
              icon={<RefreshCw aria-hidden className="h-3.5 w-3.5" size={14} />}
            />
          )}
          {!layoutMode.compact && (
            <IconButton
              size="sm"
              aria-label={t('rrc.hideList')}
              title={t('rrc.hideList')}
              onClick={toggleListOpen}
              icon={<PanelLeftClose aria-hidden className="h-4 w-4" size={16} />}
            />
          )}
        </div>
        <DocsSiteLink href={RETICULUM_RRC_DOCS_URL} />
      </div>
      {effectiveListView === 'hubs' ? (
        <RrcHubBrowser
          sidecarRunning={sidecarRunning}
          hubSearch={hubSearch}
          onHubSearchChange={setHubSearch}
          nickname={nickname}
          onNicknameChange={(v) => {
            setNickname(v);
            try {
              localStorage.setItem(NICK_KEY, v);
            } catch (e: unknown) {
              console.debug('[renderer/components/RrcPanel] catch:', e);
            }
          }}
          maxNickBytes={limits.max_nick_bytes}
          connected={hubList.connected}
          favourites={hubList.favourites}
          discovered={hubList.discovered}
          hubDestHash={hubDestHash}
          selectedHub={hubDestHash ? hubs.get(hubDestHash.toLowerCase()) : undefined}
          unreadForHub={unreadForHub}
          statusForHub={(hash) => {
            const key = hash.trim().toLowerCase();
            return sessionsByHub.get(key)?.status ?? null;
          }}
          isHubAutoJoin={(hash) => {
            touch(hubAutoJoinEpoch);
            return isRrcHubAutoJoin(hash);
          }}
          manualHash={manualHash}
          onManualHashChange={setManualHash}
          hubTab={hubTab}
          onHubTabChange={setHubTab}
          onConnect={(hash) => {
            setCompactPane('conversation');
            void handleConnect(hash);
          }}
          onToggleFavorite={(hash, favorited) => void toggleFavorite(hash, favorited)}
          onToggleAutoJoin={(hash) => {
            toggleRrcHubAutoJoin(hash);
            setHubAutoJoinEpoch((n) => n + 1);
          }}
          onManualConnect={() => {
            setCompactPane('conversation');
            void handleManualConnect();
          }}
        />
      ) : (
        <RrcRoomSidebar
          orderScope={hubDestHash ?? undefined}
          roomSearch={roomSearch}
          onRoomSearchChange={setRoomSearch}
          joinRoomName={joinRoomName}
          onJoinRoomNameChange={setJoinRoomName}
          joinRoomKey={joinRoomKey}
          onJoinRoomKeyChange={setJoinRoomKey}
          maxRoomNameBytes={limits.max_room_name_bytes}
          busy={actionBusy}
          onJoin={() => {
            setCompactPane('conversation');
            void joinRoom(joinRoomName, joinRoomKey);
          }}
          joined={roomList}
          listed={listedRooms}
          favourites={roomFavourites}
          recent={recentNotJoined}
          activeRoom={activeRoom}
          unreadByRoom={unreadByRoom}
          onSelectRoom={(name, opts) => {
            setCompactPane('conversation');
            if (remoteSession) {
              remoteSession.selectRoom(name, opts);
              return;
            }
            if (opts?.join) {
              void joinRoom(name);
              return;
            }
            const existingKey = [...rooms.keys()].find((k) => rrcRoomsMatch(k, name));
            setActiveRoom(existingKey ?? name);
          }}
          onToggleFavourite={(name) => {
            if (!hubDestHash) return;
            toggleRrcRoomFavourite(hubDestHash, name);
            setPrefsEpoch((n) => n + 1);
          }}
          onToggleAutoJoin={(name) => {
            if (!hubDestHash) return;
            toggleRrcAutoJoinRoom(hubDestHash, name);
            setPrefsEpoch((n) => n + 1);
          }}
          autoJoin={autoJoinRooms}
          dmRoomLabels={dmRoomLabels}
        />
      )}
    </>
  );

  const listToggleLabel = (label: string) =>
    listUnread > 0
      ? t('aria.tabWithUnread', { label, count: formatBadgeCount(listUnread) })
      : label;
  const listToggleBadge =
    listUnread > 0 ? (
      <span
        aria-hidden="true"
        data-rrc-list-unread=""
        className={`text-3xs pointer-events-none absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono leading-none font-medium text-white ${NAV_BADGE_FILL_CLASS.unread}`}
      >
        {formatBadgeCount(listUnread)}
      </span>
    ) : null;

  const conversation = (
    <>
      <header className="border-ink-800 flex min-h-14 shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2">
        {layoutMode.compact ? (
          <span className="relative inline-flex">
            <IconButton
              aria-label={listToggleLabel(t('rrc.backToList'))}
              onClick={() => {
                setCompactPane('list');
              }}
              icon={<ChevronLeft aria-hidden className="h-4 w-4" size={16} />}
            />
            {listToggleBadge}
          </span>
        ) : !listOpen ? (
          <span className="relative inline-flex">
            <IconButton
              aria-label={listToggleLabel(t('rrc.showList'))}
              onClick={toggleListOpen}
              icon={<PanelLeftOpen aria-hidden className="h-4 w-4" size={16} />}
            />
            {listToggleBadge}
          </span>
        ) : null}
        <div className="min-w-0 flex-1 basis-3/4 md:basis-0">
          <h2 className="text-ink-100 truncate text-sm font-semibold">{headerTitle}</h2>
          <p className="text-muted flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
            <span className="inline-flex items-center gap-1.5">
              <StatusDot tone={statusDotTone} pulse={statusDotTone === 'warn'} />
              {t(`rrc.status.${status}`)}
            </span>
            {headerHub ? <span className="truncate">{headerHub}</span> : null}
            {namedRoomOpen ? (
              <span className="min-w-0 truncate">
                {activeRoomInfo?.topic?.trim() ? activeRoomInfo.topic : t('rrc.noTopic')}
              </span>
            ) : null}
            {namedRoomOpen && memberCount != null && memberCount > 0 ? (
              <span>{t('rrc.memberCount', { count: memberCount })}</span>
            ) : null}
            {capabilities.direct_notice ? <span>{t('rrc.capDirectNotice')}</span> : null}
          </p>
        </div>
        <div className="ms-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1">
          {windowActions}
          <div
            role="group"
            aria-label={t('rrc.toolbarLabel')}
            className="border-secondary-dark bg-deep-black flex max-w-full shrink-0 flex-wrap items-center justify-end gap-0.5 rounded-lg border p-0.5"
          >
            <CatchUpButton summary={summary} />
            {connected && (
              <>
                <IconButton
                  aria-label={t('rrc.toggleTimestamps')}
                  aria-pressed={showTimestamps}
                  active={showTimestamps ? 'brand' : false}
                  onClick={() => {
                    setShowTimestamps(!showTimestamps);
                  }}
                  icon={<Clock aria-hidden className="h-4 w-4" size={16} />}
                />
                <IconButton
                  aria-label={isMuted ? t('rrc.unmuteRoom') : t('rrc.muteRoom')}
                  aria-pressed={isMuted}
                  active={isMuted ? 'warn' : false}
                  disabled={!muteKey}
                  onClick={toggleMute}
                  icon={
                    isMuted ? (
                      <BellOff aria-hidden className="h-4 w-4" size={16} />
                    ) : (
                      <Bell aria-hidden className="h-4 w-4" size={16} />
                    )
                  }
                />
                {activeRoom && (
                  <IconButton
                    aria-label={t('rrc.clearHistory')}
                    disabled={actionBusy}
                    onClick={() => {
                      setConfirmClearHistory(true);
                    }}
                    icon={<Trash2 aria-hidden className="h-4 w-4" size={16} />}
                  />
                )}
                {activeRoom && (!activeRoom.startsWith('[') || isRrcDmRoom(activeRoom)) && (
                  <IconButton
                    aria-label={t('rrc.leaveRoom')}
                    disabled={actionBusy}
                    onClick={() => void handlePart()}
                    icon={<LogOut aria-hidden className="h-4 w-4" size={16} />}
                  />
                )}
                {showNicklist && (
                  <IconButton
                    aria-label={t('rrc.members')}
                    aria-pressed={membersOpen}
                    active={membersOpen ? 'brand' : false}
                    onClick={() => {
                      setMembersOpen(!membersOpen);
                    }}
                    icon={<Users aria-hidden className="h-4 w-4" size={16} />}
                  />
                )}
              </>
            )}
          </div>
          {canCancelSession && (
            <Button
              size="sm"
              aria-label={cancelSessionLabel ? t('rrc.cancelConnect') : t('rrc.disconnect')}
              disabled={actionBusy}
              onClick={() => void handleDisconnect()}
            >
              {cancelSessionLabel ? t('rrc.cancelConnect') : t('rrc.disconnect')}
            </Button>
          )}
        </div>
      </header>
      {hubDestHash && isOutdatedRrcHub(hubs.get(hubDestHash.toLowerCase())) ? (
        <div className={`${NOTICE_CLASS.warn} rounded-none border-x-0 border-t-0`} role="status">
          {t('rrc.outdatedHubWarning')}
        </div>
      ) : null}
      {bannerText && (
        <div className="bg-sidebar-active-bg/60 border-ink-800 text-ink-200 flex items-start gap-2 border-b px-3 py-1.5 text-xs">
          <span className="min-w-0 flex-1">{bannerText}</span>
          <button
            type="button"
            className="text-muted hover:text-ink-100 shrink-0 rounded p-0.5"
            aria-label={t('rrc.dismissBanner')}
            onClick={() => {
              setModerationBanner(null);
            }}
          >
            <X aria-hidden size={14} />
          </button>
        </div>
      )}
      {displayError && (
        <div className="flex items-start gap-2 border-b border-red-800/60 bg-red-950/40 px-3 py-1.5 text-xs text-red-200">
          <span className="min-w-0 flex-1">{displayError}</span>
          <button
            type="button"
            className="shrink-0 rounded p-0.5 text-red-200 hover:text-red-50"
            aria-label={t('rrc.dismissBanner')}
            onClick={() => {
              setError(null);
            }}
          >
            <X aria-hidden size={14} />
          </button>
        </div>
      )}
      <ChatSummaryCard summary={summary} />
      <div className="flex min-h-0 flex-1">
        <RrcChatView
          connected={connected}
          hubDestHash={hubDestHash}
          localIdentityHash={localIdentityHash}
          activeRoom={activeRoom}
          messages={activeMessages}
          showTimestamps={showTimestamps}
          canSend={status === 'active'}
          maxMsgBodyBytes={limits.max_msg_body_bytes}
          nickname={nickname}
          members={chatCompleteMembers}
          alwaysShowMessageActions={alwaysShowMessageActions}
          placeholder={whisperComposerPlaceholder}
          isActive={conversationVisible}
          unreadWatermark={readBoundary}
          historyReady={historyReady}
          historyEpoch={historyEpoch}
          onReadingLatestChange={handleReadingLatestChange}
          onCaughtUp={handleCaughtUp}
          onOpenDm={onOpenDm}
          composeSeed={composeSeed}
          onSendChunk={async (chunk) => {
            await handleSend(chunk);
          }}
          onInterceptSend={async (fullText) => {
            if (!rrcComposerBypassesSplit(fullText)) return false;
            await handleSend(fullText);
            return true;
          }}
          onReact={handleReact}
        />
      </div>
    </>
  );

  return (
    <div data-panel-anchor="RRC" className="text-ink-100 flex h-full min-h-0 w-full min-w-0">
      <ConversationLayout
        mode={layoutMode}
        list={listColumn}
        listLabel={t('rrc.listColumnAria')}
        listWidth="wide"
        listOpen={listOpen}
        compactPane={compactPane}
        conversation={conversation}
        side={
          showNicklist ? (
            <RrcNickList
              members={nicklistMembers}
              busy={actionBusy}
              onRefreshWho={() => {
                const room = activeRoom;
                if (!room || room.startsWith('[') || isRrcDmRoom(room)) return;
                if (remoteSession) remoteSession.requestWho(room);
                else requestRoomWho(room, true);
              }}
              onNickClick={(member: RrcRoomMember) => {
                const label = member.nickname || member.identity_hash.slice(0, 8);
                setComposeSeed({ text: `/msg ${label} `, token: Date.now() });
              }}
              localIdentityHash={localIdentityHash}
              blockIdentityId={reticulumBlockIdentityId}
              onClose={() => {
                setMembersOpen(false);
              }}
            />
          ) : undefined
        }
        sideLabel={t('rrc.members')}
        sideOpen={membersOpen}
        onCloseSide={() => {
          setMembersOpen(false);
        }}
        closeSideLabel={t('rrc.hideMembers')}
      />
      {confirmClearHistory && hubDestHash && activeRoom && (
        <ConfirmModal
          title={t('rrc.clearHistoryTitle')}
          message={t('rrc.clearHistoryConfirm', { room: activeRoom })}
          confirmLabel={t('rrc.clearHistoryConfirmAction')}
          danger
          onCancel={() => {
            setConfirmClearHistory(false);
          }}
          onConfirm={() => {
            setConfirmClearHistory(false);
            void clearRrcRoomHistory(hubDestHash, activeRoom);
          }}
        />
      )}
      {manualHashModalOpen && (
        <PromptModal
          title={t('rrc.connectByHashTitle')}
          label={t('rrc.manualHashPlaceholder')}
          hint={t('rrc.connectByHashHint')}
          defaultValue={manualHash}
          placeholder={t('rrc.manualHashPlaceholder')}
          confirmLabel={t('rrc.connectManual')}
          validate={(value) => {
            return normalizeRrcHubHash(value) ? null : t('rrc.invalidHubHash');
          }}
          onSubmit={async (value) => {
            const promptGeneration = manualHashPromptGenRef.current;
            const submissionError = await connectManualHash(value);
            if (manualHashPromptGenRef.current !== promptGeneration) return null;
            if (submissionError) return submissionError;
            setManualHashModalOpen(false);
            setCompactPane('conversation');
            return null;
          }}
          onCancel={() => {
            manualHashPromptGenRef.current += 1;
            setManualHashModalOpen(false);
          }}
        />
      )}
    </div>
  );
}

export default memo(RrcPanel);
