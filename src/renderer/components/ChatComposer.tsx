/* eslint-disable react-hooks/refs */
import 'emoji-picker-element';

import {
  ChevronDown,
  ChevronUp,
  CornerUpLeft,
  Hash,
  Info,
  MapPin,
  Mic,
  Send,
  Smile,
  TriangleAlert,
} from 'lucide-react-motion';
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

import { buttonClassName } from '@/renderer/components/ui/Button';
import { useFloodScopeOverride } from '@/renderer/hooks/useFloodScopeOverride';
import { useSarnegComposeEnabled } from '@/renderer/hooks/useSarnegAppSettings';
import { BUNDLED_EMOJI_DATA_SOURCE } from '@/renderer/lib/bundledEmojiData';
import {
  isElementOnScreen,
  noteMacroComposerFocused,
  registerMacroComposer,
} from '@/renderer/lib/chatMacroKeys';
import { protocolMqttProvidesChatSend } from '@/renderer/lib/chatMqttHybridSend';
import { translateChatSendError } from '@/renderer/lib/chatSendErrorI18n';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { useIconTrigger } from '@/renderer/lib/icons/iconMotionContext';
import { isMeshtasticSendCutOff } from '@/renderer/lib/meshtastic/meshtasticApplyErrorMessage';
import { nodeDisplayName } from '@/renderer/lib/nodeLongNameOrHex';
import { requestOpenSetting } from '@/renderer/lib/openSettingRequest';
import {
  navigateRoomMacroAndMaybeQueueText,
  resolveMeshcoreRoomNodeIdDefault,
  resolveRoomMacroPlan,
  restorePendingRoomMacroTextApply,
  type RoomMacroPlanMatcher,
  subscribeRoomMacroTextApply,
  takePendingRoomMacroTextApplyIfMatch,
} from '@/renderer/lib/roomMacros';
import { encodeSarneg, encodeSarnegPreview } from '@/renderer/lib/sarneg/codec';
import { formatSardotPlain } from '@/renderer/lib/sarneg/sardot';
import type { ChatMessage, ConnectionType, MeshNode, MeshProtocol } from '@/renderer/lib/types';
import {
  isChatMacroSlotEmpty,
  resolveChatMacroSize,
  useChatMacrosStore,
} from '@/renderer/stores/chatMacrosStore';
import { useReticulumVoiceMemoStore } from '@/renderer/stores/reticulumVoiceMemoStore';
import { useSarnegStore } from '@/renderer/stores/sarnegStore';
import type { OutboxEntry, OutboxEntryInput } from '@/shared/electron-api.types';
import { touch } from '@/shared/touch';

import {
  isMeshcoreOpenWireCompatEnabled,
  isShareLocationSendWaypointEnabled,
} from '../lib/appSettingsStorage';
import {
  type ComposerWireContext,
  computeComposerLimitStatus,
  getComposerWireOverhead,
  MAX_CHUNKS,
  splitChatMessage,
} from '../lib/chatComposerLimits';
import { formatLocationMessage } from '../lib/chatLocationUtils';
import { wrapSelectionWithMarkdown } from '../lib/chatMarkdown';
import { registerChatMarkdownToolbarTarget } from '../lib/chatMarkdownToolbarTarget';
import {
  clearDraft,
  FLOOD_SCOPE_OVERRIDE_UNSCOPED,
  loadDraftsInitial,
  saveDraft,
  saveFloodScopeOverride,
} from '../lib/chatPanelProtocolStorage';
import {
  announceLateSend,
  holdSendError,
  subscribeLateSendOutcomes,
  takeHeldSendError,
} from '../lib/lateSendOutcomes';
import { normalizeMeshcoreFloodScopeHashtag } from '../lib/meshcoreFloodScope';
import {
  isValidMeshcoreFloodScopeHashtag,
  rememberMeshcoreFloodScopePreset,
} from '../lib/meshcoreFloodScopePresetsStorage';
import {
  formatMeshcoreGifWire,
  meshcoreGiphyMediaUrl,
  normalizeMeshcoreGifOutboundWire,
  parseMeshcoreGifId,
} from '../lib/meshcoreGifWire';
import { isMeshcoreSendTooFast, recordMeshcoreSend } from '../lib/meshcoreSendRateNotice';
import { withMeshtasticTextSendPacing } from '../lib/meshtasticTextSendPacing';
import { useRadioProvider } from '../lib/radio/providerFactory';
import { insertRrcNickMention, nextRrcNickCompleteIndex } from '../lib/rrcNickComplete';
import { isScheduledOutboxRow, toScheduledEntry } from '../lib/scheduledSend';
import { MESHCORE_FAST_SEND_WARN_INTERVAL_MS } from '../lib/timeConstants';
import { ChatMacroBar } from './chat/ChatMacroBar';
import { ChatMarkdownToolbar } from './chat/ChatMarkdownToolbar';
import { EditMacrosDialog } from './chat/EditMacrosDialog';
import { ScheduledSendDialog } from './chat/ScheduledSendDialog';
import { HelpTooltip } from './HelpTooltip';
import MentionAutocomplete, {
  buildMentionCandidates,
  type MentionCandidate,
} from './MentionAutocomplete';
import { useToast } from './Toast';
import { INPUT_BOX_SM_CLASS, INPUT_CLASS } from './ui/formClasses';

/**
 * Shared amber advisory pill used by the MeshCore composer (non-blocking "sending too fast"
 * `status` banner and the over-limit `note` callout). Keeps the border/background/icon shell
 * identical; callers vary the margin, body content, and optional dismiss button.
 */
function ComposerAmberCallout({
  role,
  wrapperClassName,
  children,
  onDismiss,
  dismissLabel,
}: {
  role: 'status' | 'note';
  wrapperClassName: string;
  children: ReactNode;
  onDismiss?: () => void;
  dismissLabel?: string;
}) {
  return (
    <div
      role={role}
      aria-live="polite"
      className={`flex gap-2 rounded-lg border border-orange-500/40 bg-orange-500/10 px-3 py-2 text-xs text-orange-200 ${wrapperClassName}`}
    >
      <TriangleAlert aria-hidden className="mt-px h-3.5 w-3.5 shrink-0 text-orange-400" />
      {children}
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label={dismissLabel}
          className="shrink-0 rounded px-1 text-orange-300 hover:text-orange-100"
        >
          ×
        </button>
      )}
    </div>
  );
}

function emojiUnicodeFromEvent(event: Event): string | null {
  if (
    !(event instanceof CustomEvent) ||
    typeof event.detail !== 'object' ||
    event.detail === null
  ) {
    return null;
  }
  const detail = event.detail as Record<string, unknown>;
  if (typeof detail.emoji !== 'object' || detail.emoji === null) return null;
  const emoji = detail.emoji as Record<string, unknown>;
  return typeof emoji.unicode === 'string' ? emoji.unicode : null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      'emoji-picker': React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}

export interface ChatComposerSendOpts {
  replyId?: number;
  /** Reticulum ratspeak.chat.v2 reply target (LXMF message hash). */
  replyHash?: string;
  chunkIndex?: number;
  /**
   * MeshCore: flood-scope hashtag for this send only (applied then radio default restored).
   * Composer UI remembers the selection per viewKey separately.
   */
  floodScopeOverride?: string;
}

export interface ChatComposerProps {
  protocol: MeshProtocol;
  viewKey: string;
  isConnected: boolean;
  connectionType?: ConnectionType | null;
  isMqttOnly?: boolean;
  /** When false, disconnected sends fail instead of queueing (room posts). Default true. */
  allowOutbox?: boolean;
  placeholder?: string;
  disabled?: boolean;
  payloadLimit?: number;
  /** MeshCore wire context for payload limit (ignored for Meshtastic). Default channel. */
  composerContext?: ComposerWireContext;
  /** MeshCore channel: advert/display name for dynamic payload limit. */
  senderDisplayName?: string;
  /** Static send button label when not sending/chunking (e.g. "Post"). */
  sendButtonLabel?: string;
  /** Static sending label (e.g. "Posting…"). */
  sendingButtonLabel?: string;
  variant?: 'chat' | 'room';
  isDmMode?: boolean;
  replyTo?: ChatMessage | null;
  onReplyClear?: () => void;
  mentionNodes?: Map<number, MeshNode>;
  /** Outbox routing when allowOutbox is true. */
  outboxChannel?: number;
  outboxDestination?: number;
  /** When provided, used instead of an internal outbox hook (ChatPanel shares one instance for message list). */
  queueOutbox?: (entry: OutboxEntryInput) => Promise<OutboxEntry>;
  /** Shared outbox rows used to validate a partially persisted scheduled send before resuming. */
  outboxRows?: readonly OutboxEntry[];
  /** Reschedule an already persisted scheduled row/group when the chosen time changes on retry. */
  rescheduleOutbox?: (id: number, scheduledAt: number) => Promise<boolean>;
  /** Remove a persisted row when abandoning or restarting a partial scheduled send. */
  discardOutbox?: (id: number) => Promise<void>;
  /** Synchronously revoke rows before awaiting deletion/cleanup (keeps later targets non-drainable). */
  revokeOutboxRows?: (ids: readonly number[]) => void;
  /** Publish staged scheduled rows once every chunk is persisted. */
  publishScheduledOutboxRows?: (ids: readonly number[], scheduledAt: number) => Promise<void>;
  onSendChunk: (text: string, opts?: ChatComposerSendOpts) => Promise<void>;
  /** Called after a successful send (e.g. clear unread divider). */
  onSendSuccess?: () => void;
  /** Use LXMF message hash for reply threading (Reticulum). */
  lxmfReplyHashReplies?: boolean;
  /** MeshCore: show per-channel flood-scope override control (remembered per viewKey). */
  showFloodScopeOverride?: boolean;
  /** Channel preferences use radio/channel identity. Null waits for discovery. */
  floodScopeStorageKey?: string | null;
  /** MeshCore: user-managed flood-scope quick-picks. */
  floodScopePresets?: string[];
  /**
   * MeshCore: remember a hashtag after a successful scoped send.
   * When omitted, Composer persists via the storage helper directly.
   */
  onRememberFloodScopePreset?: (hashtag: string) => void;
  /** Protocol identity bound to this composer (guards async location share against identity swaps). */
  identityId?: string | null;
  /**
   * Resolve GPS/static position for one-click location share.
   * Sourced from runtime `refreshOurPosition` (Composer reads position via runtime, not nodeStore).
   */
  resolveShareLocation?: () => Promise<{ lat: number; lon: number } | null>;
  /**
   * Meshtastic dual-send: after the text location message, send a Waypoint packet.
   * Omitted / no-op for MeshCore and Reticulum. Channel is closed over by ChatPanel.
   */
  onSendLocationWaypoint?: (lat: number, lon: number) => Promise<void>;
  /** Licensed amateur mode — SARNEG compose is hard-disabled. */
  sarnegLicensedBlocked?: boolean;
  textareaRef?: RefObject<HTMLTextAreaElement | null>;
  /** When set, renders a mic button that triggers voice memo recording. */
  onVoiceMemo?: () => void;
  /** Extra compose action rendered in the action row, before the Send button. */
  actionSlot?: ReactNode;
  className?: string;
  /**
   * When provided and returns true, ChatComposer clears the draft and skips split/send
   * (RRC slash commands handled by the panel).
   */
  onInterceptSend?: (text: string) => Promise<boolean>;
  /** Hide split/overMax chrome for this draft (RRC slash bypass). */
  shouldSuppressLimits?: (text: string) => boolean;
  /**
   * Alternate @mention completion (RRC IRC nicks). When set, replaces MeshNode lookup
   * and default `@[name] ` insert format.
   */
  mentionAdapter?: {
    findAtCaret: (text: string, caret: number) => { start: number; query: string } | null;
    buildCandidates: (query: string) => MentionCandidate[];
    formatInsert: (name: string) => string;
  };
  /**
   * When `token` changes, replace the composer input (e.g. RRC nicklist → `/msg nick `).
   */
  composeSeed?: { text: string; token: number } | null;
  /** F1–F12 macro bar and shortcuts (default on). */
  showMacros?: boolean;
  /**
   * When set, this composer consumes a pending post-jump room-macro text apply whose plan
   * matches (Rooms / Chat channel / RRC destination).
   */
  roomMacroMatch?: RoomMacroPlanMatcher;
  /**
   * Show a Send-menu "Send later" action that queues the draft in the durable outbox for a later
   * time (requires `queueOutbox`). Default off; ChatPanel enables it for channels and DMs.
   */
  allowScheduledSend?: boolean;
}

/** Shared channel/DM/room compose box: draft, mentions, macros, GIF, schedule, and send. */
function buildMacroInsertion(
  current: string,
  text: string,
  textarea: HTMLTextAreaElement | null,
): { next: string; caret: number } {
  const focused = textarea != null && document.activeElement === textarea;
  const start = focused ? (textarea.selectionStart ?? current.length) : current.length;
  const end = focused ? (textarea.selectionEnd ?? current.length) : current.length;
  const before = current.slice(0, start);
  const insert = before && !/\s$/.test(before) ? ` ${text}` : text;
  return { next: before + insert + current.slice(end), caret: start + insert.length };
}

function normalizeChatComposerDraft(text: string, meshcoreOpenWireCompat: boolean): string {
  const trimmed = text.trim();
  if (!meshcoreOpenWireCompat) return trimmed;
  return normalizeMeshcoreGifOutboundWire(trimmed) ?? trimmed;
}

export function ChatComposer({
  protocol,
  viewKey,
  isConnected,
  isMqttOnly = false,
  allowOutbox = true,
  placeholder,
  disabled = false,
  payloadLimit,
  composerContext = 'channel',
  senderDisplayName,
  sendButtonLabel,
  sendingButtonLabel,
  variant = 'chat',
  isDmMode = false,
  replyTo,
  onReplyClear,
  mentionNodes,
  outboxChannel = 0,
  outboxDestination,
  queueOutbox: queueOutboxProp,
  outboxRows,
  rescheduleOutbox,
  discardOutbox,
  revokeOutboxRows,
  publishScheduledOutboxRows,
  onSendChunk,
  onSendSuccess,
  lxmfReplyHashReplies = false,
  showFloodScopeOverride = false,
  floodScopePresets = [],
  floodScopeStorageKey,
  onRememberFloodScopePreset,
  identityId,
  resolveShareLocation,
  onSendLocationWaypoint,
  sarnegLicensedBlocked = false,
  textareaRef,
  onVoiceMemo,
  actionSlot,
  className,
  onInterceptSend,
  shouldSuppressLimits,
  mentionAdapter,
  composeSeed,
  showMacros = true,
  roomMacroMatch,
  allowScheduledSend = false,
}: ChatComposerProps) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const iconTrigger = useIconTrigger();
  const capabilities = useRadioProvider(protocol);
  const tracksSendCadence = capabilities.composerMaxChunks <= 1;
  const isLinux = useMemo(() => window.electronAPI.getPlatform() === 'linux', []);
  const limitHintId = useId();
  const counterLiveId = useId();
  const floodScopeListboxId = useId();
  const floodScopeCustomInputId = useId();
  const sendMenuPanelId = useId();
  const memoPhase = useReticulumVoiceMemoStore((s) => s.phase);
  const memoRecordingActive =
    memoPhase === 'recording' ||
    memoPhase === 'starting' ||
    memoPhase === 'stopping' ||
    memoPhase === 'ready';
  const macroToolbarInline = useChatMacrosStore(
    (s) => showMacros && !s.collapsed && resolveChatMacroSize(s.size) === 'small',
  );

  const [input, setInput] = useState('');
  const sarnegComposeEnabled = useSarnegComposeEnabled();
  const [sarnegMode, setSarnegMode] = useState(false);
  const sarnegHydrated = useSarnegStore((s) => s.hydrated);
  const sarnegHydrate = useSarnegStore((s) => s.hydrate);
  const sarnegWord = useSarnegStore((s) => s.wordForNow());
  const sarnegKeepGridZoneInClear = useSarnegStore((s) => s.keepGridZoneInClear);
  const sarnegSendWithoutTag = useSarnegStore((s) => s.sendWithoutTag);
  const sarnegSardotOrigin = useSarnegStore((s) => s.sardotOrigin);
  useEffect(() => {
    if (!sarnegHydrated) void sarnegHydrate();
  }, [sarnegHydrate, sarnegHydrated]);
  // Leaving the chat (or losing the word / setting) must never keep encoding silently.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reset encode mode on chat change
    setSarnegMode(false);
  }, [viewKey, protocol]);
  useEffect(() => {
    if (!sarnegComposeEnabled || sarnegLicensedBlocked || !sarnegWord) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reset mode when it becomes unusable
      setSarnegMode(false);
    }
  }, [sarnegComposeEnabled, sarnegLicensedBlocked, sarnegWord]);
  const scopeKey = floodScopeStorageKey === undefined ? viewKey : floodScopeStorageKey;
  const floodScopeOverride = useFloodScopeOverride(
    protocol,
    showFloodScopeOverride ? scopeKey : null,
  );
  /** `ChatComposerSendOpts.floodScopeOverride` value for the active per-channel selection. */
  const floodScopeOverrideSendValue =
    floodScopeOverride === FLOOD_SCOPE_OVERRIDE_UNSCOPED ? '' : floodScopeOverride || undefined;
  const [floodScopeMenuOpen, setFloodScopeMenuOpen] = useState(false);
  const [floodScopeCustomEditing, setFloodScopeCustomEditing] = useState(false);
  const [floodScopeCustomDraft, setFloodScopeCustomDraft] = useState('');
  const [floodScopeCustomError, setFloodScopeCustomError] = useState<string | null>(null);
  const [floodScopeMenuPos, setFloodScopeMenuPos] = useState<{
    bottom: number;
    right: number;
  } | null>(null);
  const [sending, setSending] = useState(false);
  const [chatActionError, setChatActionError] = useState<{
    message: string;
    viewKey: string;
  } | null>(null);
  const [showComposePicker, setShowComposePicker] = useState(false);
  const [showGifModal, setShowGifModal] = useState(false);
  const [gifInput, setGifInput] = useState('');
  const [gifPreviewFailed, setGifPreviewFailed] = useState(false);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionTriggerPos, setMentionTriggerPos] = useState(0);
  const [mentionSelectedIdx, setMentionSelectedIdx] = useState(0);
  /** RRC Tab cycle: original `@` query while cycling through matches. */
  const [mentionCyclePrefix, setMentionCyclePrefix] = useState<string | null>(null);
  const [mentionInsertedNickLen, setMentionInsertedNickLen] = useState(0);
  const [mentionTabCycleIndex, setMentionTabCycleIndex] = useState(-1);
  const [meshcoreFastSendWarn, setMeshcoreFastSendWarn] = useState(false);

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const scheduleProgressRef = useRef<{
    signature: string;
    scheduledAt: number;
    nextIndex: number;
    groupId: string | null;
    rowIds: number[];
    /** Cancelled attempt whose outbox cleanup is incomplete; retry rollback before reuse. */
    abandoned?: boolean;
  } | null>(null);
  const scheduleActiveRef = useRef(false);
  const scheduleCancelledRef = useRef(false);
  const meshcoreFastSendWarnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const emojiPickerRef = useRef<HTMLElement | null>(null);
  const floodScopeMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  const floodScopeMenuRef = useRef<HTMLDivElement | null>(null);
  const floodScopeSplitRef = useRef<HTMLDivElement | null>(null);
  const floodScopeCustomInputRef = useRef<HTMLInputElement | null>(null);
  /** When true, the next menu open came from keyboard activation (focus first item). */
  const floodScopeMenuOpenedByKeyboardRef = useRef(false);
  const inputValueRef = useRef(input);
  inputValueRef.current = input;
  const prevViewKeyRef = useRef<string | null>(null);
  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const closeFloodScopeMenu = useCallback(() => {
    setFloodScopeMenuOpen(false);
    setFloodScopeMenuPos(null);
    setFloodScopeCustomEditing(false);
    setFloodScopeCustomDraft('');
    setFloodScopeCustomError(null);
  }, []);

  const clearMentionCycle = useCallback(() => {
    setMentionCyclePrefix(null);
    setMentionInsertedNickLen(0);
    setMentionTabCycleIndex(-1);
  }, []);

  const persistFloodScopeOverride = useCallback(
    (next: string) => {
      if (!showFloodScopeOverride || !scopeKey) return;
      if (!saveFloodScopeOverride(protocol, scopeKey, next)) {
        setChatActionError({ message: t('chatPanel.floodScopeSaveFailed'), viewKey });
      }
    },
    [protocol, showFloodScopeOverride, scopeKey, t, viewKey],
  );

  const commitCustomFloodScopeDraft = useCallback(() => {
    const normalized = normalizeMeshcoreFloodScopeHashtag(floodScopeCustomDraft);
    if (!isValidMeshcoreFloodScopeHashtag(normalized)) {
      setFloodScopeCustomError(t('chatPanel.floodScopeOverrideCustomInvalid'));
      return;
    }
    persistFloodScopeOverride(normalized);
    closeFloodScopeMenu();
  }, [closeFloodScopeMenu, floodScopeCustomDraft, persistFloodScopeOverride, t]);

  const rememberFloodScopeIfNeeded = useCallback(
    (override: string) => {
      // Default (`''`) and Unscoped must not enter the quick-pick list.
      if (!override || override === FLOOD_SCOPE_OVERRIDE_UNSCOPED) return;
      if (!isValidMeshcoreFloodScopeHashtag(override)) return;
      if (onRememberFloodScopePreset) {
        onRememberFloodScopePreset(override);
        return;
      }
      rememberMeshcoreFloodScopePreset(floodScopePresets, override);
    },
    [floodScopePresets, onRememberFloodScopePreset],
  );

  // Close flood-scope / Send-options menu on outside click (split button + portaled menu).
  useEffect(() => {
    if (!floodScopeMenuOpen) return;
    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        floodScopeSplitRef.current?.contains(target) ||
        floodScopeMenuRef.current?.contains(target)
      ) {
        return;
      }
      closeFloodScopeMenu();
    };
    document.addEventListener('mousedown', handleMouseDown);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
    };
  }, [closeFloodScopeMenu, floodScopeMenuOpen]);

  // Close on scroll/resize so fixed menu does not drift from the trigger.
  useEffect(() => {
    if (!floodScopeMenuOpen) return;
    const handleDismiss = () => {
      closeFloodScopeMenu();
    };
    window.addEventListener('scroll', handleDismiss, true);
    window.addEventListener('resize', handleDismiss);
    return () => {
      window.removeEventListener('scroll', handleDismiss, true);
      window.removeEventListener('resize', handleDismiss);
    };
  }, [closeFloodScopeMenu, floodScopeMenuOpen]);

  // Keyboard open: focus first enabled item. Pointer open: focus the chevron (mousedown is
  // preventDefault'd so the textarea would otherwise keep focus and Enter would send).
  useLayoutEffect(() => {
    if (!floodScopeMenuOpen || !floodScopeMenuPos) return;
    if (floodScopeMenuOpenedByKeyboardRef.current) {
      floodScopeMenuOpenedByKeyboardRef.current = false;
      const menu = floodScopeMenuRef.current;
      if (!menu) return;
      const firstEnabled = menu.querySelector<HTMLButtonElement>('button:not([disabled])');
      (firstEnabled ?? menu).focus();
      return;
    }
    floodScopeMenuButtonRef.current?.focus();
  }, [floodScopeMenuOpen, floodScopeMenuPos]);

  // Escape closes the menu and returns focus to the chevron (custom-editing Escape is local).
  useEffect(() => {
    if (!floodScopeMenuOpen) return;
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (floodScopeCustomEditing) return;
      e.preventDefault();
      e.stopPropagation();
      closeFloodScopeMenu();
      floodScopeMenuButtonRef.current?.focus();
    };
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('keydown', handleEscape);
    };
  }, [closeFloodScopeMenu, floodScopeCustomEditing, floodScopeMenuOpen]);

  useEffect(() => {
    if (!floodScopeCustomEditing) return;
    floodScopeCustomInputRef.current?.focus();
  }, [floodScopeCustomEditing]);

  const replyToSenderName = replyTo?.sender_name;
  const meshcoreOpenWireCompat =
    protocol === 'meshcore' ? isMeshcoreOpenWireCompatEnabled() : false;
  const replyKey =
    replyTo == null
      ? undefined
      : protocol === 'meshtastic'
        ? replyTo.packetId
        : lxmfReplyHashReplies
          ? undefined
          : (replyTo.packetId ?? replyTo.timestamp);
  const reticulumReplyHash =
    lxmfReplyHashReplies && replyTo?.reticulum_message_hash
      ? replyTo.reticulum_message_hash
      : undefined;

  const suppressLimits = shouldSuppressLimits?.(input) ?? false;

  const sarnegTrimmedDraft = input.trim();
  const sarnegPreview = useMemo(() => {
    if (!sarnegMode || !sarnegWord || sarnegTrimmedDraft === '') return null;
    try {
      return encodeSarnegPreview(sarnegTrimmedDraft, {
        word: sarnegWord,
        includeTag: !sarnegSendWithoutTag,
        keepGridZoneInClear: sarnegKeepGridZoneInClear,
      });
    } catch (e: unknown) {
      console.debug('[ChatComposer] SARNEG preview failed: ' + errLikeToLogString(e));
      return null;
    }
  }, [sarnegKeepGridZoneInClear, sarnegMode, sarnegSendWithoutTag, sarnegTrimmedDraft, sarnegWord]);
  const sarnegWireDraft = sarnegPreview?.wire ?? input;
  const sarnegEncodedChars =
    sarnegPreview?.segments.reduce(
      (total, segment) => total + (segment.encoded ? segment.text.length : 0),
      0,
    ) ?? 0;

  const limitStatus = useMemo(
    () =>
      computeComposerLimitStatus(sarnegWireDraft, protocol, {
        payloadLimitOverride: payloadLimit,
        composerContext,
        senderDisplayName,
        replyToSenderName,
        replyKey,
        useKeyedReplies: meshcoreOpenWireCompat,
        suppressLimits,
      }),
    [
      sarnegWireDraft,
      protocol,
      payloadLimit,
      composerContext,
      senderDisplayName,
      replyToSenderName,
      replyKey,
      meshcoreOpenWireCompat,
      suppressLimits,
    ],
  );

  const wireOverheadFirstChunk = useMemo(
    () =>
      getComposerWireOverhead({
        protocol,
        replyToSenderName,
        replyKey,
        useKeyedReplies: meshcoreOpenWireCompat,
      }),
    [protocol, replyToSenderName, replyKey, meshcoreOpenWireCompat],
  );

  const gifPreviewId = useMemo(() => parseMeshcoreGifId(gifInput), [gifInput]);

  const maxInputLength = limitStatus.totalMaxChars;

  const inputChunks = useMemo(
    () =>
      splitChatMessage(
        sarnegWireDraft.trim(),
        protocol,
        limitStatus.singleMessageLimit,
        wireOverheadFirstChunk,
      ),
    [sarnegWireDraft, protocol, limitStatus.singleMessageLimit, wireOverheadFirstChunk],
  );

  const emptyMentionNodes = useMemo(() => new Map<number, MeshNode>(), []);
  const nodes = mentionNodes ?? emptyMentionNodes;

  const noopQueue = useCallback((entry: OutboxEntryInput): Promise<OutboxEntry> => {
    touch(entry);
    return Promise.reject(new Error('Outbox queue unavailable'));
  }, []);

  const queueOutbox = queueOutboxProp ?? noopQueue;

  // The effect below only saves on a view switch. The compact conversation layout unmounts the
  // composer when the list is shown (Back to rooms, or narrowing the window), so save the current
  // view's draft on unmount too.
  useEffect(() => {
    const latest = { viewKey: prevViewKeyRef, input: inputValueRef };
    return () => {
      const key = latest.viewKey.current;
      if (key === null) return;
      const text = latest.input.current;
      if (text.trim()) {
        saveDraft(protocol, key, text);
      } else {
        clearDraft(protocol, key);
      }
    };
  }, [protocol]);

  // Draft persistence: save/restore when viewKey changes
  useEffect(() => {
    const prevKey = prevViewKeyRef.current;
    if (prevKey !== null && prevKey !== viewKey) {
      const currentInput = inputValueRef.current;
      if (currentInput.trim()) {
        saveDraft(protocol, prevKey, currentInput);
      } else {
        clearDraft(protocol, prevKey);
      }
    }
    prevViewKeyRef.current = viewKey;
    const drafts = loadDraftsInitial(protocol);
    const nextDraft = drafts[viewKey] ?? '';
    const heldSendError = takeHeldSendError(protocol, viewKey);
    // Avoid a queued no-op restore overriding a reply seed applied by the next render.

    if (inputValueRef.current !== nextDraft) setInput(nextDraft);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- restore per-view draft and mention UI on tab switch
    setMentionQuery(null);
    setChatActionError(heldSendError !== undefined ? { message: heldSendError, viewKey } : null);
    clearMentionCycle();
    // Clear any lingering fast-send advisory when switching chat views.
    if (meshcoreFastSendWarnTimerRef.current) {
      clearTimeout(meshcoreFastSendWarnTimerRef.current);
      meshcoreFastSendWarnTimerRef.current = null;
    }
    setMeshcoreFastSendWarn(false);
  }, [viewKey, protocol, showFloodScopeOverride, clearMentionCycle]);

  // A send from a composer that has since unmounted can finish while this one shows its view.
  useEffect(
    () =>
      subscribeLateSendOutcomes((outcome) => {
        if (outcome.protocol !== protocol || outcome.viewKey !== viewKey) return;
        if (outcome.kind === 'sent') {
          // Drop the sent text this composer restored from the draft, unless it was edited since.
          setInput((prev) => (prev === outcome.text ? '' : prev));
          return;
        }
        const message = takeHeldSendError(protocol, viewKey);
        if (message !== undefined) setChatActionError({ message, viewKey });
      }),
    [protocol, viewKey],
  );

  // Apply nicklist `/msg` seeds without an effect (avoids set-state-in-effect).
  const [appliedComposeSeedToken, setAppliedComposeSeedToken] = useState<number | null>(null);
  if (composeSeed && composeSeed.token !== appliedComposeSeedToken) {
    setAppliedComposeSeedToken(composeSeed.token);
    setInput(composeSeed.text);
    setMentionQuery(null);
    setChatActionError(null);
    setMentionCyclePrefix(null);
    setMentionInsertedNickLen(0);
    setMentionTabCycleIndex(-1);
  }

  const mentionCandidates = useMemo(() => {
    if (mentionQuery == null) return [];
    const queryForBuild =
      mentionAdapter && mentionCyclePrefix != null ? mentionCyclePrefix : mentionQuery;
    return mentionAdapter
      ? mentionAdapter.buildCandidates(queryForBuild)
      : buildMentionCandidates(nodes, protocol, mentionQuery);
  }, [mentionQuery, mentionCyclePrefix, mentionAdapter, nodes, protocol]);

  const insertMention = useCallback(
    (name: string) => {
      const textarea = inputRef.current;
      const currentInput = inputValueRef.current;
      const insert = mentionAdapter ? mentionAdapter.formatInsert(name) : `@[${name}] `;
      const before = currentInput.slice(0, mentionTriggerPos);
      const after = currentInput.slice(mentionTriggerPos + (mentionQuery?.length ?? 0) + 1);
      const newVal = before + insert + after;
      if (newVal.length > maxInputLength) return;
      setInput(newVal);
      setMentionQuery(null);
      clearMentionCycle();
      requestAnimationFrame(() => {
        const newCursor = mentionTriggerPos + insert.length;
        textarea?.focus();
        textarea?.setSelectionRange(newCursor, newCursor);
      });
    },
    [clearMentionCycle, maxInputLength, mentionAdapter, mentionTriggerPos, mentionQuery],
  );

  const clearSentDraft = useCallback(
    (draftSnapshot: string) => {
      // `viewKey` is the view the send started in. If the composer has left it since (an RRC /msg
      // opens its DM before resolving; the compact layout unmounts the composer on Back to list),
      // the switch or unmount already saved the sent text as that view's draft, so clear the
      // stored copy and tell any composer now showing that view, which may have loaded it.
      if (!mountedRef.current || prevViewKeyRef.current !== viewKey) {
        if (loadDraftsInitial(protocol)[viewKey] === draftSnapshot) clearDraft(protocol, viewKey);
        announceLateSend(protocol, viewKey, draftSnapshot);
        return;
      }
      setInput((prev) => {
        if (prev === draftSnapshot) {
          clearDraft(protocol, viewKey);
          return '';
        }
        return prev;
      });
    },
    [protocol, viewKey],
  );

  const dismissMeshcoreFastSendWarn = useCallback(() => {
    if (meshcoreFastSendWarnTimerRef.current) {
      clearTimeout(meshcoreFastSendWarnTimerRef.current);
      meshcoreFastSendWarnTimerRef.current = null;
    }
    setMeshcoreFastSendWarn(false);
  }, []);

  // Advisory only — surface a non-blocking "sending too fast" banner that auto-dismisses.
  const triggerMeshcoreFastSendWarn = useCallback(() => {
    if (meshcoreFastSendWarnTimerRef.current) {
      clearTimeout(meshcoreFastSendWarnTimerRef.current);
    }
    setMeshcoreFastSendWarn(true);
    meshcoreFastSendWarnTimerRef.current = setTimeout(() => {
      setMeshcoreFastSendWarn(false);
      meshcoreFastSendWarnTimerRef.current = null;
    }, MESHCORE_FAST_SEND_WARN_INTERVAL_MS);
  }, []);

  /**
   * Shared single-packet cadence bookkeeping for live text / GIF / location sends.
   * Capture `tooFast` *before* the send; call after a successful send with that flag.
   * Never blocks or delays the send.
   */
  const finishSendCadence = useCallback(
    (tooFast: boolean) => {
      if (!tracksSendCadence) return;
      recordMeshcoreSend();
      if (tooFast) {
        triggerMeshcoreFastSendWarn();
      } else {
        dismissMeshcoreFastSendWarn();
      }
    },
    [dismissMeshcoreFastSendWarn, tracksSendCadence, triggerMeshcoreFastSendWarn],
  );

  useEffect(() => {
    return () => {
      if (meshcoreFastSendWarnTimerRef.current) {
        clearTimeout(meshcoreFastSendWarnTimerRef.current);
      }
    };
  }, []);

  const handleSend = useCallback(async () => {
    if (!input.trim() || sending || disabled) return;
    const draftSnapshot = input;
    const trimmedSend = normalizeChatComposerDraft(input, meshcoreOpenWireCompat);

    const markSent = () => {
      clearSentDraft(draftSnapshot);
      setMentionQuery(null);
      onReplyClear?.();
      onSendSuccess?.();
    };
    // A view the user has left keeps the reason until a composer shows it again.
    const reportSendError = (message: string) => {
      if (mountedRef.current && prevViewKeyRef.current === viewKey) {
        setChatActionError({ message, viewKey });
      } else {
        holdSendError(protocol, viewKey, message);
      }
    };
    const fallbackKey = variant === 'room' ? 'roomsPanel.postFailed' : 'chatPanel.sendFailed';
    const queueChunks = async (texts: string[], startIndex = 0): Promise<void> => {
      const groupId = texts.length > 1 ? crypto.randomUUID() : null;
      for (let i = 0; i < texts.length; i++) {
        await queueOutbox({
          protocol,
          viewKey,
          channel: outboxChannel,
          toNode: outboxDestination ?? null,
          payload: texts[i],
          replyId: startIndex + i === 0 && typeof replyKey === 'number' ? replyKey : null,
          status: 'queued',
          error: null,
          nextRetryAt: null,
          groupId,
          groupIndex: groupId ? startIndex + i : null,
          groupTotal: groupId ? startIndex + texts.length : null,
        });
      }
      markSent();
    };
    const queueChunksSafely = async (texts: string[], startIndex = 0): Promise<boolean> => {
      try {
        await queueChunks(texts, startIndex);
        return true;
      } catch (queueErr) {
        console.error(
          'mcL1655 [ChatComposer] Outbox queue failed: ' + errLikeToLogString(queueErr),
        );
        reportSendError(translateChatSendError(t, queueErr, { fallbackKey }));
        return false;
      }
    };
    const runInterceptedSend = async (text: string): Promise<'sent' | 'declined' | 'failed'> => {
      if (!onInterceptSend) return 'declined';
      setSending(true);
      setChatActionError(null);
      try {
        const handled = await onInterceptSend(text);
        if (!handled) return 'declined';
        markSent();
        return 'sent';
      } catch (err) {
        console.error('mcL0377 [ChatComposer] Intercept send failed: ' + errLikeToLogString(err));
        const fallbackKey = variant === 'room' ? 'roomsPanel.postFailed' : 'chatPanel.sendFailed';
        const message = translateChatSendError(t, err, {
          fallbackKey,
          passthroughUnknown: true,
        });
        reportSendError(message);
        return 'failed';
      } finally {
        setSending(false);
      }
    };
    const splitDraft = (text: string): string[] | null => {
      // suppressLimits: slash / no hub cap — never multi-part split this draft.
      if (suppressLimits) return [text];
      const chunks = splitChatMessage(
        text,
        protocol,
        limitStatus.singleMessageLimit,
        wireOverheadFirstChunk,
      );
      if (chunks === null) return null;
      return chunks.length === 0 ? [text] : chunks;
    };
    const sendChunks = async (texts: string[]): Promise<void> => {
      setSending(true);
      setChatActionError(null);
      // Advisory fast-send cadence: capture before recording this send so the warning reflects
      // proximity to the *previous* single-packet-protocol send. Never blocks or delays the send.
      const sendTooFast = tracksSendCadence && isMeshcoreSendTooFast();
      let nextChunkIndex = 0;
      try {
        for (let i = 0; i < texts.length; i++) {
          const sendChunk = () =>
            onSendChunk(texts[i], {
              replyId: i === 0 && typeof replyKey === 'number' ? replyKey : undefined,
              replyHash: i === 0 ? reticulumReplyHash : undefined,
              chunkIndex: i,
              floodScopeOverride: floodScopeOverrideSendValue,
            });
          // Shared Meshtastic TEXT_MESSAGE_APP pacing (with outbox drain) — firmware rejects
          // a second locally-originated text within ~2s (RATE_LIMIT_EXCEEDED).
          if (protocol === 'meshtastic') {
            await withMeshtasticTextSendPacing(sendChunk);
          } else {
            await sendChunk();
          }
          nextChunkIndex = i + 1;
        }
        finishSendCadence(sendTooFast);
        rememberFloodScopeIfNeeded(floodScopeOverride);
        markSent();
      } catch (err) {
        console.error('mcL0378 [ChatComposer] Send failed: ' + errLikeToLogString(err));
        const errMsg = translateChatSendError(t, err, { fallbackKey });
        // Only queue chunks that were not already transmitted live.
        if (allowOutbox && queueOutboxProp && nextChunkIndex < texts.length) {
          await queueChunksSafely(texts.slice(nextChunkIndex), nextChunkIndex);
          return;
        }
        reportSendError(errMsg);
      } finally {
        setSending(false);
      }
    };

    const interceptOutcome = await runInterceptedSend(trimmedSend);
    if (interceptOutcome !== 'declined') return;

    let wireSend = trimmedSend;
    if (sarnegMode && !trimmedSend.startsWith('/')) {
      await useSarnegStore.getState().refreshSarnegUtcDay();
      const sarneg = useSarnegStore.getState();
      const word = sarneg.wordForNow();
      if (!word) {
        reportSendError(t('chatPanel.sarnegNoWord'));
        return;
      }
      try {
        wireSend = encodeSarneg(trimmedSend, {
          word,
          includeTag: !sarneg.sendWithoutTag,
          keepGridZoneInClear: sarneg.keepGridZoneInClear,
        });
      } catch (err: unknown) {
        console.warn('mcL1599 [ChatComposer] SARNEG encode failed ' + errLikeToLogString(err));
        reportSendError(t('chatPanel.sarnegEncodeFailed'));
        return;
      }
    }

    const textsToSend = splitDraft(wireSend);
    if (!textsToSend) return;

    if (replyTo && protocol === 'meshtastic' && (replyKey == null || replyKey === 0)) {
      setChatActionError({
        message: t('chatPanel.replyRequiresPacketId'),
        viewKey,
      });
      return;
    }

    const shouldQueue =
      allowOutbox && (!isConnected || (isMqttOnly && !protocolMqttProvidesChatSend(protocol)));
    if (shouldQueue) {
      if (!queueOutboxProp) return;
      setSending(true);
      setChatActionError(null);
      try {
        await queueChunksSafely(textsToSend);
      } finally {
        setSending(false);
      }
      return;
    }
    if (!isConnected) {
      setChatActionError({
        message: t('chatPanel.composePlaceholderConnectFirst'),
        viewKey,
      });
      return;
    }
    await sendChunks(textsToSend);
  }, [
    allowOutbox,
    clearSentDraft,
    disabled,
    floodScopeOverride,
    floodScopeOverrideSendValue,
    input,
    isConnected,
    isMqttOnly,
    limitStatus.singleMessageLimit,
    onInterceptSend,
    onReplyClear,
    onSendChunk,
    onSendSuccess,
    rememberFloodScopeIfNeeded,
    outboxChannel,
    outboxDestination,
    protocol,
    queueOutboxProp,
    queueOutbox,
    replyTo,
    replyKey,
    reticulumReplyHash,
    sending,
    t,
    variant,
    viewKey,
    sarnegMode,
    wireOverheadFirstChunk,
    meshcoreOpenWireCompat,
    tracksSendCadence,
    finishSendCadence,
    suppressLimits,
  ]);

  const [scheduleDialogOpen, setScheduleDialogOpen] = useState(false);

  /**
   * Queue the current draft for `scheduledAt` via the durable outbox (survives restart; the
   * shared drain sends it once due and a link is available). Resolves false on failure so the
   * dialog stays open and the draft is kept. Retrying after a partial multi-chunk failure
   * resumes at the first unqueued chunk so persisted rows are not duplicated. Scheduled outbox
   * entries have no flood-scope field, so the drain uses the radio's default scope.
   */
  const reportScheduleCleanupFailure = useCallback(() => {
    const message = t('chatPanel.scheduleSendFailed');
    if (mountedRef.current && prevViewKeyRef.current === viewKey) {
      setChatActionError({ message, viewKey });
    } else {
      holdSendError(protocol, viewKey, message);
    }
  }, [protocol, t, viewKey]);

  const rollbackScheduledRows = useCallback(
    async (ids: readonly number[]): Promise<number[]> => {
      if (ids.length === 0) return [];
      if (!discardOutbox) {
        console.warn('mcL0379 [ChatComposer] cannot roll back partial scheduled send');
        return [...ids];
      }
      // Revoke every target synchronously before awaiting any lock/deletion so a drain holding
      // the lock cannot send a later chunk while the first discard is still waiting.
      revokeOutboxRows?.(ids);
      const remaining: number[] = [];
      for (const id of ids) {
        try {
          await discardOutbox(id);
        } catch (err) {
          remaining.push(id);
          console.warn(
            'mcL0379 [ChatComposer] scheduled send rollback failed ' + errLikeToLogString(err),
          );
        }
      }
      return remaining;
    },
    [discardOutbox, revokeOutboxRows],
  );

  const handleScheduleSend = useCallback(
    async (scheduledAt: number): Promise<boolean> => {
      if (!queueOutboxProp || !input.trim() || inputChunks === null) return false;
      if (scheduleActiveRef.current) return false;
      scheduleActiveRef.current = true;
      scheduleCancelledRef.current = false;
      const cancelled = () => scheduleCancelledRef.current;
      try {
        const abandonedProgress = scheduleProgressRef.current;
        if (abandonedProgress?.abandoned) {
          const remaining = await rollbackScheduledRows(abandonedProgress.rowIds);
          if (remaining.length > 0) {
            scheduleProgressRef.current = { ...abandonedProgress, rowIds: remaining };
            reportScheduleCleanupFailure();
            return false;
          }
          scheduleProgressRef.current = null;
        }
        const draftSnapshot = input;
        const texts = inputChunks.length === 0 ? [input.trim()] : inputChunks;
        const signature = JSON.stringify([
          protocol,
          viewKey,
          outboxChannel ?? null,
          outboxDestination ?? null,
          replyKey ?? null,
          texts,
        ]);
        const existingProgress =
          scheduleProgressRef.current?.signature === signature ? scheduleProgressRef.current : null;
        const mismatchedProgress = existingProgress ? null : scheduleProgressRef.current;
        if (mismatchedProgress && mismatchedProgress.rowIds.length > 0) {
          // The draft/view changed after a partial schedule failure. Do not leave those
          // persisted rows drainable as a partial message while a different draft is scheduled.
          const remaining = await rollbackScheduledRows(mismatchedProgress.rowIds);
          if (remaining.length > 0) {
            scheduleProgressRef.current = {
              ...mismatchedProgress,
              rowIds: remaining,
              abandoned: true,
            };
            reportScheduleCleanupFailure();
            return false;
          }
          scheduleProgressRef.current = null;
          if (cancelled()) return false;
        }
        const rowsById = outboxRows ? new Map(outboxRows.map((row) => [row.id, row])) : null;
        const prefixValid =
          existingProgress != null &&
          existingProgress.rowIds.length === existingProgress.nextIndex &&
          existingProgress.nextIndex <= texts.length &&
          existingProgress.rowIds.every((id, index) => {
            if (rowsById == null) return true;
            const row = rowsById.get(id);
            if (row == null) return false;
            return (
              row.protocol === protocol &&
              row.viewKey === viewKey &&
              row.channel === outboxChannel &&
              row.toNode === (outboxDestination ?? null) &&
              (row.identityId ?? null) === (identityId ?? null) &&
              row.payload === texts[index] &&
              row.priority === 'normal' &&
              isScheduledOutboxRow(row) &&
              row.groupId === existingProgress.groupId &&
              (existingProgress.groupId == null ||
                (row.groupIndex === index && row.groupTotal === texts.length))
            );
          });

        const progress = prefixValid ? existingProgress : null;
        if (existingProgress && !progress) {
          // The acknowledged prefix no longer matches the outbox (e.g. a row was cancelled).
          // Roll back any rows still owned by this attempt before starting the full draft again.
          const staleIds = existingProgress.rowIds.filter(
            (id) => rowsById == null || rowsById.has(id),
          );
          if (staleIds.length > 0) {
            const remaining = await rollbackScheduledRows(staleIds);
            if (remaining.length > 0) {
              scheduleProgressRef.current = { ...existingProgress, rowIds: remaining };
              reportScheduleCleanupFailure();
              return false;
            }
          }
          scheduleProgressRef.current = null;
          if (cancelled()) return false;
        }

        let attempt = progress ?? {
          signature,
          scheduledAt,
          nextIndex: 0,
          groupId: texts.length > 1 ? crypto.randomUUID() : null,
          rowIds: [] as number[],
        };
        const abandonAttempt = async (snapshot: {
          signature: string;
          scheduledAt: number;
          nextIndex: number;
          groupId: string | null;
          rowIds: number[];
        }): Promise<void> => {
          const remaining = await rollbackScheduledRows(snapshot.rowIds);
          if (remaining.length > 0) {
            scheduleProgressRef.current = {
              ...snapshot,
              rowIds: remaining,
              abandoned: true,
            };
            reportScheduleCleanupFailure();
          } else {
            scheduleProgressRef.current = null;
          }
        };
        if (progress && progress.scheduledAt !== scheduledAt) {
          if (progress.rowIds.length > 0) {
            if (!rescheduleOutbox) {
              console.warn(
                'mcL0379 [ChatComposer] cannot change scheduled time without rescheduleOutbox',
              );
              return false;
            }
            const rescheduled = await rescheduleOutbox(progress.rowIds[0], scheduledAt);
            if (cancelled()) {
              await abandonAttempt(progress);
              return false;
            }
            if (!rescheduled) {
              console.warn('mcL0379 [ChatComposer] reschedule of partial scheduled send failed');
              return false;
            }
          }
          attempt = { ...progress, scheduledAt };
          scheduleProgressRef.current = attempt;
        }

        try {
          for (let i = attempt.nextIndex; i < texts.length; i++) {
            if (cancelled()) {
              await abandonAttempt(attempt);
              return false;
            }
            const scheduledEntry = toScheduledEntry(
              {
                protocol,
                viewKey,
                channel: outboxChannel,
                toNode: outboxDestination ?? null,
                payload: texts[i],
                replyId: i === 0 && typeof replyKey === 'number' ? replyKey : null,
                status: 'queued',
                error: null,
                nextRetryAt: null,
                groupId: attempt.groupId,
                groupIndex: attempt.groupId ? i : null,
                groupTotal: attempt.groupId ? texts.length : null,
              },
              scheduledAt,
            );
            const entry = await queueOutboxProp(
              publishScheduledOutboxRows
                ? {
                    ...scheduledEntry,
                    status: 'blocked',
                    error: 'chatPanel.scheduleSendFailed',
                  }
                : scheduledEntry,
            );
            attempt = {
              ...attempt,
              nextIndex: i + 1,
              rowIds: [...attempt.rowIds, entry.id],
            };
            scheduleProgressRef.current = attempt;
            if (cancelled()) {
              await abandonAttempt(attempt);
              return false;
            }
          }
          if (publishScheduledOutboxRows && attempt.rowIds.length > 0) {
            await publishScheduledOutboxRows(attempt.rowIds, scheduledAt);
          }
        } catch (err) {
          console.warn('mcL0379 [ChatComposer] schedule send failed ' + errLikeToLogString(err));
          // Fail closed: a partial multi-chunk schedule that could not be completed must not
          // leave its acknowledged prefix drainable at scheduledAt.
          await abandonAttempt(attempt);
          return false;
        }
        if (cancelled()) {
          await abandonAttempt(attempt);
          return false;
        }
        scheduleProgressRef.current = null;
        clearSentDraft(draftSnapshot);
        setMentionQuery(null);
        onReplyClear?.();
        setScheduleDialogOpen(false);
        return true;
      } finally {
        scheduleActiveRef.current = false;
        scheduleCancelledRef.current = false;
      }
    },
    [
      clearSentDraft,
      identityId,
      input,
      inputChunks,
      onReplyClear,
      outboxChannel,
      outboxDestination,
      outboxRows,
      protocol,
      publishScheduledOutboxRows,
      queueOutboxProp,
      replyKey,
      reportScheduleCleanupFailure,
      rescheduleOutbox,
      rollbackScheduledRows,
      setScheduleDialogOpen,
      viewKey,
    ],
  );
  const macroComposerId = useId();
  const rollbackScheduledRowsRef = useRef(rollbackScheduledRows);
  useEffect(() => {
    rollbackScheduledRowsRef.current = rollbackScheduledRows;
  }, [rollbackScheduledRows]);
  useEffect(
    () => () => {
      // An in-flight attempt observes scheduleCancelledRef and rolls back its own rows.
      if (scheduleActiveRef.current) {
        scheduleCancelledRef.current = true;
        return;
      }
      const progress = scheduleProgressRef.current;
      if (!progress || progress.rowIds.length === 0) return;
      void rollbackScheduledRowsRef.current(progress.rowIds).then((remaining) => {
        if (remaining.length > 0) {
          scheduleProgressRef.current = { ...progress, rowIds: remaining, abandoned: true };
        } else if (scheduleProgressRef.current === progress) {
          scheduleProgressRef.current = null;
        }
      });
    },
    [],
  );
  const [macroDialogFocus, setMacroDialogFocus] = useState<number | null>(null);
  /** Macro text waiting for the `input` state update before Send now fires. */
  const pendingMacroSendRef = useRef<string | null>(null);
  const canTypeInComposer = !disabled && (isConnected || allowOutbox);

  /**
   * Insert/send slot text only (no room navigate). Used by message macros and post-jump consume.
   * `opts.text` applies a captured string (room-jump queue) instead of re-reading the slot.
   */
  const applyMacroText = useCallback(
    (index: number, opts?: { markUsed?: boolean; text?: string }): boolean => {
      const macros = useChatMacrosStore.getState();
      const slot = macros.slots[index];
      const text = (opts?.text ?? slot?.text ?? '').trim();
      if (text === '') return false;
      if (!canTypeInComposer) return false;
      const current = inputValueRef.current;
      const textarea = inputRef.current;
      const shouldMarkUsed = opts?.markUsed !== false;

      // Send now only when the box is empty, so a half-written draft is never sent or lost.
      if (macros.sendMode === 'sendNow' && !current.trim() && !sending) {
        if (!suppressLimits && text.length > maxInputLength) return false;
        if (shouldMarkUsed) macros.markUsed(index);
        pendingMacroSendRef.current = text;
        setInput(text);
        setChatActionError(null);
        return true;
      }

      const { next, caret } = buildMacroInsertion(current, text, textarea);
      if (!suppressLimits && next.length > maxInputLength) return false;
      if (shouldMarkUsed) macros.markUsed(index);
      setInput(next);
      setChatActionError(null);
      setMentionQuery(null);
      requestAnimationFrame(() => {
        textarea?.focus();
        textarea?.setSelectionRange(caret, caret);
      });
      return true;
    },
    [canTypeInComposer, maxInputLength, sending, suppressLimits],
  );

  const applyMacro = useCallback(
    (index: number): boolean => {
      const macros = useChatMacrosStore.getState();
      const slot = macros.slots[index];
      if (isChatMacroSlotEmpty(slot)) return false;
      if (slot.action === 'room' && slot.room) {
        const plan = resolveRoomMacroPlan(slot.room, {
          resolveMeshcoreRoomNodeId: resolveMeshcoreRoomNodeIdDefault,
        });
        if (!plan || !navigateRoomMacroAndMaybeQueueText(plan, index)) return false;
        macros.markUsed(index);
        return true;
      }
      return applyMacroText(index);
    },
    [applyMacroText],
  );

  useEffect(() => {
    const pending = pendingMacroSendRef.current;
    if (pending === null || input !== pending) return;
    pendingMacroSendRef.current = null;
    void handleSend();
  }, [input, handleSend]);

  const applyMacroRef = useRef(applyMacro);
  const applyMacroTextRef = useRef(applyMacroText);
  const roomMacroMatchRef = useRef(roomMacroMatch);
  useLayoutEffect(() => {
    applyMacroRef.current = applyMacro;
    applyMacroTextRef.current = applyMacroText;
    roomMacroMatchRef.current = roomMacroMatch;
  }, [applyMacro, applyMacroText, roomMacroMatch]);

  useEffect(() => {
    if (!roomMacroMatch || !canTypeInComposer) return;
    const tryConsume = () => {
      const matcher = roomMacroMatchRef.current;
      if (!matcher) return;
      const pending = takePendingRoomMacroTextApplyIfMatch(matcher);
      if (!pending) return;
      const applied = applyMacroTextRef.current(pending.slotIndex, {
        markUsed: false,
        text: pending.text,
      });
      if (!applied) {
        // Keep text for retry when deps change; no notify — avoid re-entering this listener.
        restorePendingRoomMacroTextApply(pending, { notify: false });
        addToast(t('chatMacros.roomTextApplyFailed'), 'warning');
      }
    };
    tryConsume();
    return subscribeRoomMacroTextApply(tryConsume);
  }, [roomMacroMatch, canTypeInComposer, addToast, t]);

  useEffect(() => {
    if (!showMacros) return;
    return registerMacroComposer(macroComposerId, {
      isActive: () => isElementOnScreen(inputRef.current),
      isComposerField: (target) => target === inputRef.current,
      apply: (index) => applyMacroRef.current(index),
    });
  }, [macroComposerId, showMacros]);

  const wrapMarkdownSelection = useCallback(
    (before: string, after: string) => {
      const el = inputRef.current;
      if (!el || disabled) return;
      const value = inputValueRef.current;
      const start = el.selectionStart ?? value.length;
      const end = el.selectionEnd ?? value.length;
      const wrapped = wrapSelectionWithMarkdown(value, start, end, before, after);
      setInput(wrapped.next);
      setMentionQuery(null);
      clearMentionCycle();
      requestAnimationFrame(() => {
        el.focus();
        el.setSelectionRange(wrapped.selectionStart, wrapped.selectionEnd);
      });
    },
    [clearMentionCycle, disabled],
  );

  useEffect(() => {
    return registerChatMarkdownToolbarTarget({
      isActive: () => isElementOnScreen(inputRef.current),
      wrap: wrapMarkdownSelection,
    });
  }, [wrapMarkdownSelection]);

  const openMacroDialog = useCallback((focusIndex: number) => {
    setMacroDialogFocus(focusIndex);
  }, []);

  const closeMacroDialog = useCallback(() => {
    setMacroDialogFocus(null);
  }, []);

  const closeScheduleDialog = useCallback(() => {
    setScheduleDialogOpen(false);
    if (scheduleActiveRef.current) {
      // The in-flight attempt observes this flag after its pending enqueue settles, then rolls
      // back every acknowledged row without clearing the draft.
      scheduleCancelledRef.current = true;
      return;
    }
    const progress = scheduleProgressRef.current;
    if (!progress || progress.rowIds.length === 0) {
      scheduleProgressRef.current = null;
      return;
    }
    void (async () => {
      const remaining = await rollbackScheduledRows(progress.rowIds);
      if (remaining.length === 0) {
        if (scheduleProgressRef.current === progress) scheduleProgressRef.current = null;
        return;
      }
      scheduleProgressRef.current = { ...progress, rowIds: remaining, abandoned: true };
      reportScheduleCleanupFailure();
    })();
  }, [reportScheduleCleanupFailure, rollbackScheduledRows, setScheduleDialogOpen]);

  const sendGifWire = useCallback(
    async (wireText: string) => {
      if (sending || disabled) return;
      if (!isConnected && !allowOutbox) {
        setChatActionError({
          message: t('chatPanel.composePlaceholderConnectFirst'),
          viewKey,
        });
        return;
      }
      setSending(true);
      setChatActionError(null);
      const sendTooFast = tracksSendCadence && isMeshcoreSendTooFast();
      try {
        if (floodScopeOverrideSendValue !== undefined) {
          await onSendChunk(wireText, { floodScopeOverride: floodScopeOverrideSendValue });
        } else {
          await onSendChunk(wireText);
        }
        // GIF is a live send on single-packet protocols — same cadence check/record/warn as text.
        finishSendCadence(sendTooFast);
        setShowGifModal(false);
        setGifInput('');
        onSendSuccess?.();
      } catch (err) {
        console.error('mcL0380 [ChatComposer] GIF send failed: ' + errLikeToLogString(err));
        setChatActionError({
          message: translateChatSendError(t, err),
          viewKey,
        });
      } finally {
        setSending(false);
      }
    },
    [
      allowOutbox,
      disabled,
      finishSendCadence,
      floodScopeOverrideSendValue,
      isConnected,
      onSendChunk,
      onSendSuccess,
      sending,
      t,
      tracksSendCadence,
      viewKey,
    ],
  );

  const handleGifConfirm = useCallback(() => {
    const gifId = parseMeshcoreGifId(gifInput);
    if (gifId == null) {
      setChatActionError({
        message: t('chatPanel.meshcoreGifInvalid'),
        viewKey,
      });
      return;
    }
    void sendGifWire(formatMeshcoreGifWire(gifId));
  }, [gifInput, sendGifWire, t, viewKey]);

  /** Enqueue shared-location text into the chat outbox; false when no enqueue fn is wired. */
  const enqueueLocationText = useCallback(
    async (text: string): Promise<boolean> => {
      const enqueue = queueOutboxProp ?? queueOutbox;
      if (!enqueue) return false;
      await enqueue({
        protocol,
        viewKey,
        channel: outboxChannel,
        toNode: outboxDestination ?? null,
        payload: text,
        replyId: null,
        status: 'queued',
        error: null,
        nextRetryAt: null,
        groupId: null,
        groupIndex: null,
        groupTotal: null,
      });
      return true;
    },
    [outboxChannel, outboxDestination, protocol, queueOutbox, queueOutboxProp, viewKey],
  );

  const identityIdRef = useRef(identityId);
  useEffect(() => {
    identityIdRef.current = identityId;
  }, [identityId]);

  const handleShareLocation = useCallback(async () => {
    if (sending || disabled || !resolveShareLocation) return;
    if (!isConnected && !allowOutbox) {
      setChatActionError({
        message: t('chatPanel.composePlaceholderConnectFirst'),
        viewKey,
      });
      return;
    }
    const startIdentityId = identityIdRef.current;
    setSending(true);
    setChatActionError(null);
    let text = '';
    try {
      const pos = await resolveShareLocation();
      // Cancel if the originating radio/identity changed while GPS lookup was pending so the
      // location message cannot be sent from a different identity.
      if (identityIdRef.current !== startIdentityId) {
        return;
      }
      if (pos == null) {
        addToast(t('chatPanel.shareLocationUnavailable'), 'warning');
        return;
      }
      text = formatLocationMessage(pos.lat, pos.lon, t('chatPanel.shareLocationLabel'));
      const shouldQueue =
        allowOutbox && (!isConnected || (isMqttOnly && !protocolMqttProvidesChatSend(protocol)));
      if (shouldQueue) {
        if (await enqueueLocationText(text)) onSendSuccess?.();
        return;
      }
      const sendTooFast = tracksSendCadence && isMeshcoreSendTooFast();
      if (floodScopeOverrideSendValue !== undefined) {
        await onSendChunk(text, { floodScopeOverride: floodScopeOverrideSendValue });
      } else {
        await onSendChunk(text);
      }
      // Live location send on single-packet protocols uses the same cadence sequence as text.
      finishSendCadence(sendTooFast);
      if (
        protocol === 'meshtastic' &&
        isShareLocationSendWaypointEnabled() &&
        onSendLocationWaypoint &&
        isConnected
      ) {
        // Fire-and-forget: the waypoint wantAck promise can take up to 60s to
        // settle — do not hold the composer. Failure point: waypoint NAK/timeout;
        // fallback: text already sent, surface a warning toast only.
        void onSendLocationWaypoint(pos.lat, pos.lon).catch((wpErr: unknown) => {
          console.warn(
            'mcL0381 [ChatComposer] location waypoint send failed ' + errLikeToLogString(wpErr),
          );
          if (isMeshtasticSendCutOff(wpErr)) return;
          addToast(t('chatPanel.shareLocationWaypointFailed'), 'warning');
        });
      }
      onSendSuccess?.();
    } catch (err) {
      console.error('mcL0382 [ChatComposer] Share location failed: ' + errLikeToLogString(err));
      // Failure point: live send failed; fallback: enqueue text for later drain.
      try {
        if (allowOutbox && text && (await enqueueLocationText(text))) {
          onSendSuccess?.();
          return;
        }
      } catch (queueErr) {
        console.warn(
          'mcL0383 [ChatComposer] location outbox enqueue failed ' + errLikeToLogString(queueErr),
        );
      }
      setChatActionError({
        message: translateChatSendError(t, err),
        viewKey,
      });
    } finally {
      setSending(false);
    }
  }, [
    addToast,
    allowOutbox,
    disabled,
    enqueueLocationText,
    finishSendCadence,
    floodScopeOverrideSendValue,
    isConnected,
    isMqttOnly,
    onSendChunk,
    onSendLocationWaypoint,
    onSendSuccess,
    protocol,
    resolveShareLocation,
    sending,
    t,
    tracksSendCadence,
    viewKey,
  ]);

  const appendSarnegCoordinate = useCallback((coordinate: string) => {
    setInput((prev) => {
      const trimmed = prev.trimEnd();
      return trimmed ? `${trimmed} ${coordinate}` : coordinate;
    });
  }, []);

  const insertSarnegPosition = useCallback(() => {
    if (!resolveShareLocation) return;
    void resolveShareLocation()
      .then((pos) => {
        if (!pos) {
          addToast(t('sarneg.compose.needPosition'), 'warning');
          return;
        }
        appendSarnegCoordinate(`${pos.lat.toFixed(5)}, ${pos.lon.toFixed(5)}`);
      })
      .catch((err: unknown) => {
        console.debug('[ChatComposer] SARNEG position catch ' + errLikeToLogString(err));
        addToast(t('sarneg.compose.needPosition'), 'warning');
      });
  }, [addToast, appendSarnegCoordinate, resolveShareLocation, t]);

  const insertSarnegSardot = useCallback(() => {
    if (!resolveShareLocation || !sarnegSardotOrigin) return;
    void resolveShareLocation()
      .then((pos) => {
        if (!pos) {
          addToast(t('sarneg.compose.needPosition'), 'warning');
          return;
        }
        appendSarnegCoordinate(formatSardotPlain(sarnegSardotOrigin, pos));
      })
      .catch((err: unknown) => {
        console.debug('[ChatComposer] SARNEG SARDOT catch ' + errLikeToLogString(err));
        addToast(t('sarneg.compose.needPosition'), 'warning');
      });
  }, [addToast, appendSarnegCoordinate, resolveShareLocation, sarnegSardotOrigin, t]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (mentionQuery != null && mentionCandidates.length > 0) {
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          setMentionSelectedIdx((i) => Math.min(i + 1, mentionCandidates.length - 1));
          return;
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault();
          setMentionSelectedIdx((i) => Math.max(0, i - 1));
          return;
        }
        if (e.key === 'Tab' && mentionAdapter) {
          e.preventDefault();
          const cycling = mentionCyclePrefix != null;
          const prefix = cycling ? mentionCyclePrefix : mentionQuery;
          const names = mentionAdapter.buildCandidates(prefix).map((c) => c.name);
          if (names.length === 0) return;
          const nextIdx = nextRrcNickCompleteIndex(
            names,
            cycling ? mentionTabCycleIndex : -1,
            e.shiftKey,
          );
          if (nextIdx < 0) return;
          const nick = names[nextIdx];
          if (!nick) return;
          const replaceLen = cycling ? mentionInsertedNickLen : mentionQuery.length;
          const { text, caret } = insertRrcNickMention(
            inputValueRef.current,
            mentionTriggerPos,
            replaceLen,
            nick,
          );
          if (text.length > maxInputLength) return;
          if (!cycling) setMentionCyclePrefix(mentionQuery);
          setMentionInsertedNickLen(nick.length);
          setMentionTabCycleIndex(nextIdx);
          setMentionSelectedIdx(nextIdx);
          setInput(text);
          // Keep the list open while Tab/Shift+Tab cycles (do not clear mentionQuery).
          setMentionQuery(nick);
          requestAnimationFrame(() => {
            const textarea = inputRef.current;
            textarea?.focus();
            textarea?.setSelectionRange(caret, caret);
          });
          return;
        }
        if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
          e.preventDefault();
          const candidate = mentionCandidates[mentionSelectedIdx];
          if (candidate) insertMention(candidate.name);
          return;
        }
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void handleSend();
      }
    },
    [
      handleSend,
      insertMention,
      maxInputLength,
      mentionAdapter,
      mentionCandidates,
      mentionCyclePrefix,
      mentionInsertedNickLen,
      mentionQuery,
      mentionSelectedIdx,
      mentionTabCycleIndex,
      mentionTriggerPos,
    ],
  );

  useEffect(() => {
    const el = emojiPickerRef.current;
    if (!el) return;
    const handler = (e: Event) => {
      const unicode = emojiUnicodeFromEvent(e);
      if (!unicode) return;
      const textarea = inputRef.current;
      const currentValue = textarea?.value ?? '';
      const start = textarea?.selectionStart ?? currentValue.length;
      const end = textarea?.selectionEnd ?? currentValue.length;
      const newVal = currentValue.slice(0, start) + unicode + currentValue.slice(end);
      if (newVal.length > maxInputLength) return;
      setInput(newVal);
      setShowComposePicker(false);
      requestAnimationFrame(() => {
        textarea?.focus();
        textarea?.setSelectionRange(start + unicode.length, start + unicode.length);
      });
    };
    el.addEventListener('emoji-click', handler);
    return () => {
      el.removeEventListener('emoji-click', handler);
    };
  }, [maxInputLength, showComposePicker]);

  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (showComposePicker) {
        setShowComposePicker(false);
      } else if (mentionQuery != null) {
        setMentionQuery(null);
      }
    };
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('keydown', handleEscape);
    };
  }, [mentionQuery, showComposePicker]);

  const composePlaceholder =
    placeholder ??
    (isDmMode
      ? t('chatPanel.composePlaceholderDefault')
      : !isConnected
        ? t('chatPanel.composePlaceholderConnectFirst')
        : isMqttOnly
          ? t('chatPanel.composePlaceholderMqttOnly')
          : t('chatPanel.composePlaceholderDefault'));

  // Single-packet protocols (composerMaxChunks <= 1): over-limit text is blocked with an
  // explanatory callout rather than auto-split into parts that busy repeaters drop.
  const singlePacketProtocol = capabilities.composerMaxChunks <= 1;

  const limitHintText = singlePacketProtocol
    ? t('chatPanel.composeLimit.limitHintSingle', { limit: limitStatus.bodyLimit })
    : t('chatPanel.composeLimit.limitHint', { limit: limitStatus.bodyLimit });

  const showQueueButton =
    allowOutbox && (!isConnected || (isMqttOnly && !protocolMqttProvidesChatSend(protocol)));

  const sendLabel = (() => {
    if (sending) {
      return sendingButtonLabel ?? t('chatPanel.sendButtonSending');
    }
    if (showQueueButton) return t('chatPanel.queueButton');
    if (inputChunks !== null && inputChunks.length > 0) {
      return t('chatPanel.composeLimit.sendParts', { count: inputChunks.length });
    }
    if (sendButtonLabel) return sendButtonLabel;
    return isDmMode ? t('chatPanel.sendButtonDm') : t('chatPanel.sendButton');
  })();

  // Split and over-limit texts are sentences: they need the room of the keyboard hint.
  const counterIsSentence = limitStatus.phase === 'split' || limitStatus.phase === 'overMax';
  // Room for "limit / limit", so the row does not move while the count grows.
  const counterMinWidth = `${String(limitStatus.bodyLimit).length * 2 + 2}ch`;
  const counterAtLimit =
    limitStatus.phase === 'warn' && limitStatus.byteCount >= limitStatus.bodyLimit;

  const counterMainText = (() => {
    if (limitStatus.phase === 'overMax') {
      if (singlePacketProtocol) {
        return t('chatPanel.composeLimit.overMaxSingle', {
          limit: limitStatus.totalMaxChars,
        });
      }
      return t('chatPanel.composeLimit.overMax', {
        totalMax: limitStatus.totalMaxChars,
        maxParts: MAX_CHUNKS,
      });
    }
    if (limitStatus.phase === 'split') {
      return t('chatPanel.composeLimit.split', {
        count: limitStatus.charCount,
        parts: limitStatus.chunkCount,
      });
    }
    return t('chatPanel.composeLimit.approaching', {
      count: limitStatus.byteCount,
      limit: limitStatus.bodyLimit,
    });
  })();

  // Read out on change, so no text with the count in it: that changes with every key press.
  const counterLiveText = (() => {
    if (limitStatus.phase === 'split') {
      return t('chatPanel.composeLimit.sendParts', { count: limitStatus.chunkCount });
    }
    return limitStatus.phase === 'overMax' ? counterMainText : undefined;
  })();

  // One composer look for channels, DMs and rooms (Option B); the placeholder says where it goes.
  const textareaClass =
    'max-h-32 min-h-[2.625rem] w-full resize-none overflow-y-auto rounded-lg border border-secondary-dark bg-app-bg px-3.5 py-2.5 text-sm text-ink-200 placeholder:text-muted transition-colors focus:outline-none focus:border-brand-green';

  const floodScopeOverrideActive = floodScopeOverride !== '';
  const floodScopeOverrideIndicator =
    floodScopeOverride === FLOOD_SCOPE_OVERRIDE_UNSCOPED
      ? t('chatPanel.floodScopeOverrideUnscoped')
      : floodScopeOverride || null;

  const sendButtonToneClass = `text-sm font-medium transition-colors disabled:bg-secondary-dark disabled:text-muted ${
    showQueueButton
      ? 'bg-ink-600 text-white hover:bg-ink-500'
      : 'bg-brand-green hover:bg-brand-green/90 text-app-bg'
  }`;

  const sendButtonClass = `${sendButtonToneClass} inline-flex h-[2.625rem] items-center gap-1.5 rounded-lg px-4`;

  const sendButtonSplitMainClass = `${sendButtonToneClass} inline-flex h-[2.625rem] items-center gap-1.5 rounded-l-lg px-4`;

  const sendButtonSplitChevronClass = `${sendButtonToneClass} h-[2.625rem] rounded-r-lg border-l border-l-black/20 px-1.5`;

  const sendButtonIcon = showQueueButton ? null : (
    <Send aria-hidden className="h-4 w-4 shrink-0" trigger={iconTrigger} size={16} />
  );

  // Suppress the hover tooltip while the scope menu is open so it cannot cover the options.
  const floodScopeChevronTooltipProps = floodScopeMenuOpen ? { 'data-no-instant-tooltip': '' } : {};

  const scheduleSendAllowed = Boolean(allowScheduledSend && queueOutboxProp);
  const showSendSplit = showFloodScopeOverride || scheduleSendAllowed;
  // Same for Meshtastic, MeshCore, and Reticulum: Send later needs a non-empty sendable draft.
  const scheduleSendDisabled =
    disabled || sending || !input.trim() || inputChunks === null || (!isConnected && !allowOutbox);
  const sendMenuChevronAria = showFloodScopeOverride
    ? floodScopeOverrideIndicator
      ? `${t('chatPanel.floodScopeOverrideMenuButton')}: ${floodScopeOverrideIndicator}`
      : t('chatPanel.floodScopeOverrideMenuButton')
    : t('chatPanel.sendMenuButton');
  const sendMenuChevronTitle = showFloodScopeOverride
    ? t('chatPanel.floodScopeOverrideHint')
    : t('chatPanel.scheduleSendHint');

  const emojiButtonClass = `flex h-[2.625rem] min-w-[2.625rem] shrink-0 items-center justify-center rounded-lg border px-2.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
    showComposePicker
      ? 'border-brand-green/35 bg-brand-green/12 text-bright-green'
      : 'border-secondary-dark bg-sidebar-active-bg text-muted hover:text-ink-200'
  }`;
  // SARNEG compose toggle: ember-orange mode signal (amber/ember is the theme's warm
  // state family; brand green stays reserved for the primary send action). The active
  // icon uses the fixed ink-950 foreground, not text-app-bg, because appBg is
  // user-customizable and a light custom theme would wash out the orange fill.
  const sarnegButtonClass = `flex h-[2.625rem] min-w-[2.625rem] shrink-0 items-center justify-center rounded-lg border px-2.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
    sarnegMode
      ? 'border-orange-500 bg-orange-500 text-ink-950 hover:bg-orange-400'
      : 'border-orange-500/45 bg-orange-500/10 text-orange-300 hover:bg-orange-500/20'
  }`;

  const showMeshcoreGifButton =
    protocol === 'meshcore' && meshcoreOpenWireCompat && variant === 'chat';
  const showShareLocationButton = variant === 'chat' && typeof resolveShareLocation === 'function';

  return (
    <div className={className}>
      {showGifModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          <button
            type="button"
            aria-label={t('common.cancel')}
            className="absolute inset-0 cursor-pointer border-0 bg-black/60 p-0 backdrop-blur-sm"
            onClick={() => {
              setShowGifModal(false);
              setGifInput('');
              setGifPreviewFailed(false);
            }}
          />
          <div className="bg-deep-black rounded-modal shadow-level-3 border-ink-600 relative mx-4 w-full max-w-md space-y-4 border p-6">
            <h3 className="text-ink-200 text-lg font-semibold">
              {t('chatPanel.meshcoreGifTitle')}
            </h3>
            <p className="text-muted text-sm leading-relaxed">{t('chatPanel.meshcoreGifHint')}</p>
            <input
              type="text"
              value={gifInput}
              onChange={(e) => {
                setGifInput(e.target.value);
                setGifPreviewFailed(false);
                setChatActionError(null);
              }}
              placeholder={t('chatPanel.meshcoreGifPlaceholder')}
              aria-label={t('chatPanel.meshcoreGifPlaceholder')}
              className={INPUT_CLASS}
            />
            {gifPreviewId != null && !gifPreviewFailed && (
              <img
                src={meshcoreGiphyMediaUrl(gifPreviewId)}
                alt={t('chatPayload.meshcoreGif')}
                className="max-h-48 max-w-full rounded-md border border-cyan-500/20 object-contain"
                onError={() => {
                  setGifPreviewFailed(true);
                }}
              />
            )}
            <div className="flex gap-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  setShowGifModal(false);
                  setGifInput('');
                  setGifPreviewFailed(false);
                }}
                aria-label={t('common.cancel')}
                className="bg-secondary-dark text-ink-300 hover:bg-ink-600 flex-1 rounded-lg px-4 py-2.5 text-sm font-medium transition-colors"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={() => {
                  handleGifConfirm();
                }}
                disabled={gifPreviewId == null || sending}
                aria-label={t('chatPanel.meshcoreGifSend')}
                className="flex-1 rounded-lg bg-orange-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-orange-500 disabled:opacity-40"
              >
                {t('chatPanel.meshcoreGifSend')}
              </button>
            </div>
          </div>
        </div>
      )}

      {isLinux && showComposePicker && (
        <emoji-picker
          ref={emojiPickerRef}
          data-source={BUNDLED_EMOJI_DATA_SOURCE}
          style={{ width: '100%', maxWidth: '350px', alignSelf: 'flex-start' }}
        />
      )}

      {replyTo && onReplyClear && (
        <div className="bg-deep-black border-ink-800 mb-1 flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs">
          <CornerUpLeft
            aria-hidden
            className="h-3 w-3 shrink-0 text-indigo-400"
            trigger={iconTrigger}
            size={12}
          />
          <span className="text-ink-400">
            {t('chatPanel.replyingTo')}{' '}
            <span className="text-ink-200 font-medium">
              {nodeDisplayName(nodes.get(replyTo.sender_id), protocol) || replyTo.sender_name}
            </span>
            :
          </span>
          <span className="text-muted flex-1 truncate">
            {replyTo.payload.length > 60 ? replyTo.payload.slice(0, 60) + '…' : replyTo.payload}
          </span>
          <button
            type="button"
            onClick={onReplyClear}
            className="text-muted hover:text-ink-200 ml-1 leading-none"
            title={t('chatPanel.cancelReply')}
            aria-label={t('chatPanel.cancelReply')}
          >
            ×
          </button>
        </div>
      )}

      {chatActionError?.viewKey === viewKey && (
        <div role="alert" className="mb-2 px-1 text-sm text-red-400">
          {chatActionError.message}
        </div>
      )}

      {meshcoreFastSendWarn && (
        <ComposerAmberCallout
          role="status"
          wrapperClassName="mb-2 items-start"
          onDismiss={dismissMeshcoreFastSendWarn}
          dismissLabel={t('common.dismiss')}
        >
          <span className="min-w-0 flex-1 leading-snug">
            {t('chatPanel.meshcoreFastSend.warning')}
          </span>
        </ComposerAmberCallout>
      )}

      <span id={limitHintId} className="sr-only">
        {limitHintText}
      </span>
      {counterLiveText != null && (
        <span id={counterLiveId} className="sr-only" aria-live="polite" aria-atomic="true">
          {counterLiveText}
        </span>
      )}

      {sarnegMode ? (
        <div className="border-brand-green/30 bg-brand-green/5 mb-2 rounded-lg border px-3 py-2">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <span className="text-bright-green text-2xs font-semibold">
              {t('chatPanel.sarnegModeBadge')}
            </span>
            <span className="text-muted text-2xs">{t('sarneg.compose.preview')}</span>
          </div>
          {!sarnegWord ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-2xs text-orange-200">{t('sarneg.compose.needWord')}</p>
              <button
                type="button"
                className="text-bright-green text-2xs underline underline-offset-2"
                aria-label={t('sarneg.compose.openSettings')}
                onClick={() => {
                  requestOpenSetting({ slot: 'App', id: 'app.sarneg.word' });
                }}
              >
                {t('sarneg.compose.openSettings')}
              </button>
            </div>
          ) : sarnegPreview == null ? (
            <p className="text-muted text-2xs">{t('chatPanel.sarnegPreviewEmpty')}</p>
          ) : (
            <>
              <pre className="text-ink-100 text-2xs font-mono break-all whitespace-pre-wrap">
                {sarnegPreview.includeTag ? <span className="text-muted">[SARNEG] </span> : null}
                {sarnegPreview.segments.map((segment, index) =>
                  segment.encoded ? (
                    <span key={index} className="text-bright-green font-semibold">
                      {segment.text}
                    </span>
                  ) : (
                    <span key={index}>{segment.text}</span>
                  ),
                )}
              </pre>
              {sarnegPreview.segments.every((segment) => !segment.encoded) ? (
                <p className="text-2xs mt-1 text-orange-200">
                  {t('chatPanel.sarnegNothingToEncode')}
                </p>
              ) : (
                <p className="text-muted text-2xs mt-1">
                  {t('chatPanel.sarnegEncodedSummary', { count: sarnegEncodedChars })}
                </p>
              )}
            </>
          )}
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button
              type="button"
              className={buttonClassName('secondary', 'sm')}
              disabled={!resolveShareLocation}
              title={!resolveShareLocation ? t('sarneg.compose.needPosition') : undefined}
              aria-label={t('sarneg.compose.addPosition')}
              onClick={insertSarnegPosition}
            >
              {t('sarneg.compose.addPosition')}
            </button>
            <button
              type="button"
              className={buttonClassName('secondary', 'sm')}
              disabled={!resolveShareLocation || !sarnegSardotOrigin}
              title={
                !sarnegSardotOrigin
                  ? t('sarneg.compose.needSardot')
                  : !resolveShareLocation
                    ? t('sarneg.compose.needPosition')
                    : undefined
              }
              aria-label={t('sarneg.compose.addSardot')}
              onClick={insertSarnegSardot}
            >
              {t('sarneg.compose.addSardot')}
            </button>
          </div>
        </div>
      ) : null}

      <div className="flex min-w-0 items-end gap-2">
        <div className="relative min-w-0 flex-1">
          {mentionQuery != null && mentionCandidates.length > 0 && (
            <MentionAutocomplete
              candidates={mentionCandidates}
              selectedIdx={mentionSelectedIdx}
              onSelect={insertMention}
              onSetSelectedIdx={setMentionSelectedIdx}
            />
          )}
          <textarea
            ref={(el) => {
              inputRef.current = el;
              if (textareaRef) {
                textareaRef.current = el;
              }
            }}
            rows={1}
            value={input}
            onChange={(e) => {
              const val = e.target.value;
              setInput(val);
              setChatActionError(null);
              clearMentionCycle();
              if (mentionAdapter) {
                const caret = e.target.selectionStart ?? val.length;
                const at = mentionAdapter.findAtCaret(val, caret);
                if (at) {
                  setMentionQuery(at.query);
                  setMentionTriggerPos(at.start);
                  setMentionSelectedIdx(0);
                } else {
                  setMentionQuery(null);
                }
              } else {
                const match = /@(\w*)$/.exec(val);
                if (match) {
                  setMentionQuery(match[1]);
                  setMentionTriggerPos(val.length - match[0].length);
                  setMentionSelectedIdx(0);
                } else {
                  setMentionQuery(null);
                }
              }
            }}
            onKeyDown={handleKeyDown}
            onFocus={() => {
              noteMacroComposerFocused(macroComposerId);
            }}
            spellCheck
            lang={
              typeof navigator !== 'undefined' && navigator.language
                ? navigator.language
                : undefined
            }
            enterKeyHint="send"
            placeholder={composePlaceholder}
            aria-label={composePlaceholder}
            aria-describedby={limitHintId}
            aria-busy={sending}
            disabled={disabled || (!isConnected && !allowOutbox)}
            className={`${textareaClass} ${!isConnected ? 'opacity-60' : ''} ${disabled ? 'opacity-40' : ''}`}
            maxLength={suppressLimits ? undefined : maxInputLength}
          />
        </div>
        <HelpTooltip text={t('chatPanel.insertEmoji')}>
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
            }}
            onClick={() => {
              if (isLinux) {
                setShowComposePicker((prev) => !prev);
              } else {
                // The OS panel types into whatever has focus, and keyboard or
                // assistive-tech presses arrive without a mousedown.
                inputRef.current?.focus();
                void window.electronAPI.showEmojiPanel().catch((e: unknown) => {
                  console.debug('[ChatComposer] showEmojiPanel failed ' + errLikeToLogString(e));
                });
              }
            }}
            disabled={disabled || !isConnected}
            aria-label={t('chatPanel.emojiButton')}
            className={emojiButtonClass}
          >
            <Smile aria-hidden className="h-4 w-4" trigger={iconTrigger} size={16} />
          </button>
        </HelpTooltip>
        {showMeshcoreGifButton && (
          <HelpTooltip text={t('chatPanel.meshcoreGifButtonHint')}>
            <button
              type="button"
              onClick={() => {
                setShowGifModal(true);
                setGifInput('');
                setGifPreviewFailed(false);
              }}
              disabled={disabled || !isConnected}
              aria-label={t('chatPanel.meshcoreGifButton')}
              className={emojiButtonClass}
            >
              GIF
            </button>
          </HelpTooltip>
        )}
        {showShareLocationButton && (
          <HelpTooltip text={t('chatPanel.shareLocationHint')}>
            <button
              type="button"
              onClick={() => {
                void handleShareLocation();
              }}
              disabled={disabled || (!isConnected && !allowOutbox) || sending}
              aria-label={t('chatPanel.shareLocation')}
              className={emojiButtonClass}
            >
              <MapPin aria-hidden className="h-4 w-4" trigger={iconTrigger} size={16} />
            </button>
          </HelpTooltip>
        )}
        {variant === 'chat' && sarnegComposeEnabled ? (
          <HelpTooltip
            text={
              sarnegLicensedBlocked
                ? t('chatPanel.sarnegLicensedDisabled')
                : t('chatPanel.sarnegComposeHint')
            }
          >
            <button
              type="button"
              onClick={() => {
                if (sarnegMode) {
                  setSarnegMode(false);
                  return;
                }
                if (!sarnegWord) {
                  requestOpenSetting({ slot: 'App', id: 'app.sarneg.word' });
                  return;
                }
                setSarnegMode(true);
              }}
              disabled={disabled || sending || sarnegLicensedBlocked}
              aria-pressed={sarnegMode}
              aria-label={
                sarnegLicensedBlocked
                  ? t('chatPanel.sarnegLicensedDisabled')
                  : sarnegMode
                    ? t('chatPanel.sarnegModeOn')
                    : t('chatPanel.sarnegCompose')
              }
              className={sarnegButtonClass}
            >
              <Hash aria-hidden className="h-4 w-4" trigger={iconTrigger} size={16} />
            </button>
          </HelpTooltip>
        ) : null}
        {actionSlot}
        {showSendSplit ? (
          <div className="flex items-center gap-1">
            {onVoiceMemo != null &&
              !showFloodScopeOverride &&
              !sending &&
              (memoRecordingActive || !input.trim()) && (
                <VoiceMemoComposerButton
                  onVoiceMemo={onVoiceMemo}
                  disabled={disabled}
                  idleClassName={emojiButtonClass}
                />
              )}
            <div ref={floodScopeSplitRef} className="inline-flex min-w-0 items-stretch">
              {showFloodScopeOverride ? (
                <span className="sr-only">{t('chatPanel.floodScopeOverrideLabel')}</span>
              ) : null}
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                }}
                onClick={() => {
                  void handleSend();
                }}
                disabled={
                  !input.trim() || sending || (!suppressLimits && inputChunks === null) || disabled
                }
                aria-label={sendLabel}
                className={sendButtonSplitMainClass}
              >
                {sendButtonIcon}
                {sendLabel}
              </button>
              <button
                ref={floodScopeMenuButtonRef}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    floodScopeMenuOpenedByKeyboardRef.current = true;
                  }
                }}
                onClick={() => {
                  if (floodScopeMenuOpen) {
                    floodScopeMenuOpenedByKeyboardRef.current = false;
                    closeFloodScopeMenu();
                    return;
                  }
                  const button = floodScopeMenuButtonRef.current;
                  if (button) {
                    const rect = button.getBoundingClientRect();
                    setFloodScopeMenuPos({
                      bottom: window.innerHeight - rect.top + 4,
                      right: window.innerWidth - rect.right,
                    });
                  }
                  setFloodScopeMenuOpen(true);
                }}
                disabled={
                  disabled ||
                  sending ||
                  // Null flood scopeKey must not block Send later when scheduling is allowed.
                  (showFloodScopeOverride && !scheduleSendAllowed && scopeKey === null)
                }
                aria-label={sendMenuChevronAria}
                aria-haspopup={showFloodScopeOverride ? 'listbox' : 'menu'}
                aria-expanded={floodScopeMenuOpen}
                aria-controls={
                  floodScopeMenuOpen
                    ? showFloodScopeOverride
                      ? floodScopeListboxId
                      : sendMenuPanelId
                    : undefined
                }
                title={floodScopeMenuOpen ? undefined : sendMenuChevronTitle}
                {...floodScopeChevronTooltipProps}
                className={`${sendButtonSplitChevronClass} inline-flex max-w-[5.5rem] min-w-0 items-center gap-0.5`}
              >
                {showFloodScopeOverride &&
                floodScopeOverrideActive &&
                floodScopeOverrideIndicator ? (
                  <span className="text-2xs truncate leading-none font-normal">
                    {floodScopeOverrideIndicator}
                  </span>
                ) : null}
                {floodScopeMenuOpen ? (
                  <ChevronUp
                    aria-hidden
                    className="h-3.5 w-3.5 shrink-0"
                    trigger={iconTrigger}
                    size={14}
                  />
                ) : (
                  <ChevronDown
                    aria-hidden
                    className="h-3.5 w-3.5 shrink-0"
                    trigger={iconTrigger}
                    size={14}
                  />
                )}
              </button>
              {floodScopeMenuOpen && floodScopeMenuPos
                ? createPortal(
                    <div
                      ref={floodScopeMenuRef}
                      id={showFloodScopeOverride ? undefined : sendMenuPanelId}
                      tabIndex={-1}
                      style={{
                        position: 'fixed',
                        bottom: floodScopeMenuPos.bottom,
                        right: floodScopeMenuPos.right,
                      }}
                      className="bg-deep-black shadow-level-4 border-ink-700 z-50 max-h-72 min-w-[12rem] overflow-y-auto rounded-lg border py-1"
                    >
                      {floodScopeCustomEditing ? (
                        <div className="space-y-2 px-2 py-1.5">
                          <label
                            className="text-muted text-2xs block"
                            htmlFor={floodScopeCustomInputId}
                          >
                            {t('chatPanel.floodScopeOverrideCustomLabel')}
                          </label>
                          <input
                            id={floodScopeCustomInputId}
                            type="text"
                            value={floodScopeCustomDraft}
                            disabled={scopeKey === null}
                            onChange={(e) => {
                              setFloodScopeCustomDraft(e.target.value);
                              setFloodScopeCustomError(null);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                e.preventDefault();
                                e.stopPropagation();
                                setFloodScopeCustomEditing(false);
                                setFloodScopeCustomDraft('');
                                setFloodScopeCustomError(null);
                                return;
                              }
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                if (scopeKey === null) return;
                                commitCustomFloodScopeDraft();
                              }
                            }}
                            ref={floodScopeCustomInputRef}
                            placeholder={t('chatPanel.floodScopeOverrideCustomPlaceholder')}
                            aria-label={t('chatPanel.floodScopeOverrideCustomLabel')}
                            className={`${INPUT_BOX_SM_CLASS} w-full`}
                          />
                          {floodScopeCustomError ? (
                            <p role="alert" className="text-2xs text-red-400">
                              {floodScopeCustomError}
                            </p>
                          ) : null}
                          <div className="flex justify-end gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setFloodScopeCustomEditing(false);
                                setFloodScopeCustomDraft('');
                                setFloodScopeCustomError(null);
                              }}
                              className="text-muted text-2xs hover:text-ink-200 rounded px-2 py-1"
                            >
                              {t('common.cancel')}
                            </button>
                            <button
                              type="button"
                              disabled={scopeKey === null}
                              onClick={() => {
                                commitCustomFloodScopeDraft();
                              }}
                              className="bg-brand-green/20 text-brand-green hover:bg-brand-green/30 text-2xs rounded px-2 py-1 font-medium disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {t('chatPanel.floodScopeOverrideCustomApply')}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          {scheduleSendAllowed ? (
                            <div
                              role="menu"
                              aria-label={t('chatPanel.sendLater')}
                              className={
                                showFloodScopeOverride ? 'border-ink-700 border-b pb-1' : undefined
                              }
                            >
                              <button
                                type="button"
                                role="menuitem"
                                disabled={scheduleSendDisabled}
                                onClick={() => {
                                  closeFloodScopeMenu();
                                  setScheduleDialogOpen(true);
                                }}
                                className="text-ink-300 hover:bg-ink-800 hover:text-ink-100 w-full px-3 py-1.5 text-left text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                {t('chatPanel.sendLater')}
                              </button>
                            </div>
                          ) : null}
                          {showFloodScopeOverride ? (
                            <ul
                              id={floodScopeListboxId}
                              role="listbox"
                              aria-label={t('chatPanel.floodScopeOverrideAria')}
                            >
                              {(
                                [
                                  { value: '', label: t('chatPanel.floodScopeOverrideDefault') },
                                  ...[
                                    ...new Set([
                                      ...floodScopePresets,
                                      ...(floodScopeOverride.startsWith('#')
                                        ? [floodScopeOverride]
                                        : []),
                                    ]),
                                  ].map((tag) => ({
                                    value: tag,
                                    label: tag,
                                  })),
                                  {
                                    value: FLOOD_SCOPE_OVERRIDE_UNSCOPED,
                                    label: t('chatPanel.floodScopeOverrideUnscoped'),
                                  },
                                ] as const
                              ).map((option) => {
                                const selected = floodScopeOverride === option.value;
                                return (
                                  <li
                                    key={option.value || '__default__'}
                                    role="option"
                                    aria-selected={selected}
                                  >
                                    <button
                                      type="button"
                                      disabled={scopeKey === null}
                                      onClick={() => {
                                        persistFloodScopeOverride(option.value);
                                        closeFloodScopeMenu();
                                      }}
                                      className={`w-full px-3 py-1.5 text-left text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                                        selected
                                          ? 'text-brand-green bg-ink-800'
                                          : 'text-ink-300 hover:bg-ink-800 hover:text-ink-100'
                                      }`}
                                    >
                                      {option.label}
                                    </button>
                                  </li>
                                );
                              })}
                              <li role="presentation" className="border-ink-700 mt-1 border-t pt-1">
                                <button
                                  type="button"
                                  disabled={scopeKey === null}
                                  onClick={() => {
                                    setFloodScopeCustomEditing(true);
                                    setFloodScopeCustomDraft(
                                      floodScopeOverride &&
                                        floodScopeOverride !== FLOOD_SCOPE_OVERRIDE_UNSCOPED &&
                                        !floodScopePresets.includes(floodScopeOverride)
                                        ? floodScopeOverride
                                        : '',
                                    );
                                    setFloodScopeCustomError(null);
                                  }}
                                  className="hover:bg-ink-800 w-full px-3 py-1.5 text-left text-xs text-cyan-300 transition-colors hover:text-cyan-200 disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  {t('chatPanel.floodScopeOverrideCustom')}
                                </button>
                              </li>
                            </ul>
                          ) : null}
                        </>
                      )}
                    </div>,
                    document.body,
                  )
                : null}
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-1">
            {onVoiceMemo != null && !sending && (memoRecordingActive || !input.trim()) && (
              <VoiceMemoComposerButton
                onVoiceMemo={onVoiceMemo}
                disabled={disabled}
                idleClassName={emojiButtonClass}
              />
            )}
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
              }}
              onClick={() => {
                void handleSend();
              }}
              disabled={
                !input.trim() || sending || (!suppressLimits && inputChunks === null) || disabled
              }
              aria-label={sendLabel}
              className={sendButtonClass}
            >
              {sendButtonIcon}
              {sendLabel}
            </button>
          </div>
        )}
      </div>

      <div className="mt-1 flex min-w-0 items-center gap-2">
        <ChatMarkdownToolbar
          onWrap={wrapMarkdownSelection}
          disabled={disabled || (!isConnected && !allowOutbox)}
        />
        {/* The inline Small toolbar takes the leftover width; the hint keeps only its text width. */}
        <div className={`flex min-w-0 items-center gap-2 ${macroToolbarInline ? '' : 'flex-1'}`}>
          {!counterIsSentence && (
            // Keyboard hint (Option B). Touch keyboards send with their own key, so it is hidden there.
            <p className="text-label text-muted min-w-0 truncate pointer-coarse:hidden">
              {t('chatPanel.composeHint')}
            </p>
          )}
          {limitStatus.showCounter && (
            <div className="ml-auto flex items-center justify-end gap-1 text-right text-xs tabular-nums">
              <span
                style={{ minWidth: counterMinWidth }}
                className={
                  limitStatus.phase === 'overMax'
                    ? 'text-red-400'
                    : limitStatus.phase === 'split' || counterAtLimit
                      ? 'text-orange-400'
                      : 'text-muted'
                }
              >
                {counterMainText}
              </span>
              {limitStatus.phase === 'split' && (
                <HelpTooltip text={t('chatPanel.composeLimit.splitHint')}>
                  <span
                    role="img"
                    className="text-muted inline-flex cursor-help select-none"
                    aria-label={t('chatPanel.composeLimit.splitHint')}
                  >
                    <Info aria-hidden className="h-3.5 w-3.5" size={14} />
                  </span>
                </HelpTooltip>
              )}
              {singlePacketProtocol && !counterIsSentence && (
                <HelpTooltip
                  text={t('chatPanel.composeLimit.meshcoreSingleNotice.hint')}
                  // Holds its place until the limit is near.
                  className={limitStatus.phase === 'ok' ? 'invisible' : undefined}
                >
                  <span
                    role="img"
                    className="text-muted inline-flex cursor-help select-none"
                    aria-label={t('chatPanel.composeLimit.meshcoreSingleNotice.hint')}
                  >
                    <Info aria-hidden className="h-3.5 w-3.5" size={14} />
                  </span>
                </HelpTooltip>
              )}
            </div>
          )}
        </div>
        {showMacros && (
          <ChatMacroBar placement="inline" onApply={applyMacro} onEdit={openMacroDialog} />
        )}
      </div>
      {showMacros && <ChatMacroBar placement="row" onApply={applyMacro} onEdit={openMacroDialog} />}
      {showMacros && macroDialogFocus !== null && (
        <EditMacrosDialog
          protocol={protocol}
          payloadLimit={payloadLimit}
          composerContext={composerContext}
          senderDisplayName={senderDisplayName}
          initialFocusIndex={macroDialogFocus}
          onClose={closeMacroDialog}
        />
      )}
      {scheduleDialogOpen && (
        <ScheduledSendDialog
          mode="create"
          text={input.trim()}
          onConfirm={({ scheduledAt }) => handleScheduleSend(scheduledAt)}
          onCancel={closeScheduleDialog}
        />
      )}

      {singlePacketProtocol && limitStatus.phase === 'overMax' && (
        <ComposerAmberCallout role="note" wrapperClassName="mt-2">
          <span className="min-w-0">
            <span className="block font-semibold text-orange-300">
              {t('chatPanel.composeLimit.meshcoreSingleNotice.title')}
            </span>
            <span className="mt-0.5 block leading-snug">
              {t('chatPanel.composeLimit.meshcoreSingleNotice.body', {
                limit: limitStatus.totalMaxChars,
              })}
            </span>
          </span>
        </ComposerAmberCallout>
      )}
    </div>
  );
}

function VoiceMemoComposerButton({
  onVoiceMemo,
  disabled,
  idleClassName,
}: {
  onVoiceMemo: () => void;
  disabled?: boolean;
  /** Same chrome as emoji / location / GIF composer controls. */
  idleClassName: string;
}) {
  const { t } = useTranslation();
  const phase = useReticulumVoiceMemoStore((s) => s.phase);
  const elapsedSec = useReticulumVoiceMemoStore((s) => s.elapsedSec);
  const recording = phase === 'recording' || phase === 'starting';
  const sendMode = recording || phase === 'ready';
  const busy = phase === 'starting' || phase === 'stopping' || phase === 'sending';
  return (
    <HelpTooltip
      text={
        sendMode ? t('chatPanel.voiceMemo.sendTooltip') : t('chatPanel.voiceMemo.recordTooltip')
      }
      className="shrink-0"
      nonFocusableWrapper
    >
      <button
        type="button"
        aria-label={
          recording && elapsedSec > 0
            ? t('chatPanel.voiceMemo.sendAriaWithElapsed', { seconds: elapsedSec })
            : sendMode
              ? t('chatPanel.voiceMemo.sendAria')
              : t('chatPanel.voiceMemo.recordAria')
        }
        onClick={onVoiceMemo}
        disabled={disabled || busy}
        className={
          recording
            ? 'rounded-xl border border-red-500/60 bg-red-600/80 px-2.5 py-2.5 text-white transition-colors hover:bg-red-500 disabled:opacity-50'
            : idleClassName
        }
      >
        <span className="flex items-center gap-1">
          <Mic aria-hidden className="h-4 w-4" size={16} />
          {recording && elapsedSec > 0 ? (
            <span className="text-xs tabular-nums" aria-hidden>
              {elapsedSec}s
            </span>
          ) : null}
        </span>
      </button>
    </HelpTooltip>
  );
}
