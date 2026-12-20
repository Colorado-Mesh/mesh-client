/* eslint-disable react-hooks/incompatible-library -- TanStack Virtual useVirtualizer; same as RoomsPanel */
import 'emoji-picker-element';

import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ArrowDown,
  ChevronRight,
  Copy,
  PARENT_HOVER_ATTR,
  Reply,
  Smile,
} from 'lucide-react-motion';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';

import { MessageTranslateButton } from '@/renderer/components/chat/MessageTranslateButton';
import { TranslatedMessageBlock } from '@/renderer/components/chat/TranslatedMessageBlock';
import { ChatComposer } from '@/renderer/components/ChatComposer';
import { ConfirmModal } from '@/renderer/components/ConfirmModal';
import { RrcFormattedBody } from '@/renderer/components/rrc/RrcFormattedBody';
import { useDropStaleDividerRowSize } from '@/renderer/hooks/useDropStaleDividerRowSize';
import { useReactionPicker } from '@/renderer/hooks/useReactionPicker';
import { useAppWindowActivity } from '@/renderer/lib/appWindowActivity';
import { BUNDLED_EMOJI_DATA_SOURCE } from '@/renderer/lib/bundledEmojiData';
import { isSafeChatUrl } from '@/renderer/lib/chatMentionSegments';
import {
  CHAT_SCROLL_END_THRESHOLD,
  CHAT_UNREAD_DIVIDER_ESTIMATE_EXTRA_PX,
  createChatScrollAdjustPredicate,
  createStableChatMeasureElement,
  getDistFromChatBottom,
  pruneVirtualizerItemSizeCache,
  revealElementWithinContainer,
  scheduleVirtualRowRemeasure,
} from '@/renderer/lib/chatScrollUtils';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { readAppliedFontScale, subscribeAppliedFontScale } from '@/renderer/lib/fontScale';
import { formatDisplayTime } from '@/renderer/lib/formatDisplayTime';
import { openNomadPageFromLink } from '@/renderer/lib/nomad/openNomadPageFromLink';
import {
  findReticulumChatLinks,
  type ReticulumChatLink,
} from '@/renderer/lib/nomad/reticulumLinkText';
import { emojiDisplayLabel } from '@/renderer/lib/reactions';
import { resolveRrcMsgBodyLimit, rrcComposerBypassesSplit } from '@/renderer/lib/rrcHubLimits';
import {
  bodyMentionsRrcNick,
  findNextRrcNickMention,
  isRrcWhisperRoom,
} from '@/renderer/lib/rrcMention';
import { parseRrcWhisperEcho, shouldDisplayRrcChatMessage } from '@/renderer/lib/rrcMessageDisplay';
import { rrcNickColorClass } from '@/renderer/lib/rrcNickColor';
import {
  findRrcAtMentionAtCaret,
  listRrcNickCompleteCandidates,
  rrcMemberNickLabels,
} from '@/renderer/lib/rrcNickComplete';
import {
  groupRrcNoticeRows,
  isRrcNoticeGroupExpanded,
  pruneRrcExpandedNoticeIds,
  type RrcDisplayRow,
  type RrcNoticeGroup,
  toggleRrcNoticeGroupExpansion,
} from '@/renderer/lib/rrcNoticeGrouping';
import {
  canReactToRrcMessage,
  partitionRrcReactions,
  type RrcReactionRow,
  rrcReactionsFor,
} from '@/renderer/lib/rrcReactions';
import { rrcReplyMention } from '@/renderer/lib/rrcReplyMention';
import { rrcIdentityHashesMatch } from '@/renderer/lib/rrcRoomMembers';
import { rrcRoomMatchKey, rrcRoomsMatch } from '@/renderer/lib/rrcRoomName';
import type { Translate } from '@/renderer/lib/translateTypes';
import { writeClipboardText } from '@/renderer/lib/writeClipboardText';
import { useTimeFormatStore } from '@/renderer/stores/timeFormatStore';
import type { RrcChatMessage, RrcRoomMember } from '@/shared/rrc-types';

import { asAppTranslationKey } from '../../lib/i18nKeys';

function formatHash(hash: string): string {
  return hash.slice(0, 8);
}

/** Compact IRC line height at 100% font scale: ~20px leading-snug + 2px row gap. */
const RRC_ROW_LINE_PX = 20;
const RRC_ROW_GAP_PX = 2;
/** Message-column characters per wrapped line at 100% font scale (row width minus nick column). */
const RRC_ROW_CHARS_PER_LINE = 64;

/**
 * Each row is its own grid, so column widths must depend only on the pane width (never on row
 * content) to line up across rows. Static class strings so Tailwind can see them. Time widths fit
 * `HH:MM:SS` / `HH:MM:SS AM`. In narrow panes or at large text sizes the time and nick columns
 * shrink (truncating) while the message keeps at least half the row.
 */
const RRC_GRID_NO_TIME = 'grid-cols-[minmax(0,14ch)_minmax(50%,1fr)_auto]';
const RRC_GRID_TIME_24H = 'grid-cols-[minmax(0,8ch)_minmax(0,14ch)_minmax(50%,1fr)_auto]';
const RRC_GRID_TIME_12H = 'grid-cols-[minmax(0,11ch)_minmax(0,14ch)_minmax(50%,1fr)_auto]';
const RRC_ROW_CLASS = 'group grid items-baseline gap-x-2 rounded leading-snug hover:bg-ink-800/40';

function rrcGridColsClass(showTimestamps: boolean, use24HourTime: boolean): string {
  if (!showTimestamps) return RRC_GRID_NO_TIME;
  return use24HourTime ? RRC_GRID_TIME_24H : RRC_GRID_TIME_12H;
}

/**
 * Compact IRC line height for virtualization (not ChatMessage card estimates).
 * Scales with the user's font size: taller lines that fit fewer characters.
 * Only an estimate — the virtualizer measures real rows once they render.
 */
export function estimateRrcRowHeight(msg: RrcChatMessage | null | undefined): number {
  const scale = readAppliedFontScale();
  const bodyLen = msg?.body.length ?? 0;
  const charsPerLine = Math.max(1, Math.round(RRC_ROW_CHARS_PER_LINE / scale));
  const lines = Math.max(1, Math.ceil(bodyLen / charsPerLine));
  return Math.round(lines * RRC_ROW_LINE_PX * scale + RRC_ROW_GAP_PX);
}

function estimateRrcDisplayRowHeight(
  row: RrcDisplayRow | undefined,
  expandedNoticeIds: ReadonlySet<string>,
): number {
  if (!row) return estimateRrcRowHeight(null);
  if (row.type === 'message') return estimateRrcRowHeight(row.msg);
  const summary = estimateRrcRowHeight(null);
  if (!isRrcNoticeGroupExpanded(row.group, expandedNoticeIds)) return summary;
  return row.group.messages.reduce((sum, msg) => sum + estimateRrcRowHeight(msg), summary);
}

function rrcDisplayRowVirtualizerKey(row: RrcDisplayRow | undefined, index: number): string {
  if (!row) return `rrc-slot-${index}`;
  if (row.type === 'group') return `rrc-group-${row.group.id}`;
  return row.msg.id || `rrc-slot-${index}`;
}

const EMPTY_RRC_MEMBERS: readonly RrcRoomMember[] = Object.freeze([]);

const URL_PATTERN = /https?:\/\/[^\s<>"{}|\\^`[\]]+/gu;
const TRAILING_PUNCT = /[.,!?;:'"()]+$/;

const RRC_LINK_CLASS = 'break-all text-cyan-400 underline hover:text-cyan-300 align-baseline';

interface RrcHttpSegment {
  kind: 'http';
  start: number;
  end: number;
  url: string;
  trailing: string;
}

type RrcLinkSegment = RrcHttpSegment | ReticulumChatLink;

function findRrcHttpLinks(text: string): RrcHttpSegment[] {
  const found: RrcHttpSegment[] = [];
  URL_PATTERN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = URL_PATTERN.exec(text)) !== null) {
    const raw = m[0];
    const url = raw.replace(TRAILING_PUNCT, '');
    found.push({
      kind: 'http',
      start: m.index,
      end: m.index + raw.length,
      url,
      trailing: raw.slice(url.length),
    });
  }
  return found;
}

/** Merge http and Reticulum matches by position; http wins on any overlap. */
function findRrcLinkSegments(text: string): RrcLinkSegment[] {
  const http = findRrcHttpLinks(text);
  const reticulum = findReticulumChatLinks(text).filter(
    (link) => !http.some((h) => link.start < h.end && h.start < link.end),
  );
  return [...http, ...reticulum].sort((a, b) => a.start - b.start);
}

interface RrcInlineOpts {
  /** Localized aria-label lookup (passed in; these are module functions, not hooks). */
  t: Translate;
  /** Non-http Reticulum address click; the component decides page vs DM vs prompt. */
  onAddressClick?: (link: ReticulumChatLink) => void;
  /** Whether DM targets are actionable at all (no handler wired ⇒ render as text). */
  canOpenDm: boolean;
}

function reticulumAddressLabelKey(link: ReticulumChatLink): string {
  if (link.kind === 'nomadPage') return 'rrc.openNomadPage';
  return link.ambiguous ? 'rrc.openReticulumAddress' : 'rrc.openDm';
}

/** Inline URL + plain text segments (no block wrappers — keeps IRC one-liners). */
function renderRrcInlineText(text: string, keyPrefix: string, opts: RrcInlineOpts): ReactNode[] {
  const { t, onAddressClick, canOpenDm } = opts;
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const segment of findRrcLinkSegments(text)) {
    if (segment.start > last) {
      nodes.push(
        <span key={`${keyPrefix}-t-${last}`} className="whitespace-pre-wrap">
          {text.slice(last, segment.start)}
        </span>,
      );
    }
    const key = `${keyPrefix}-u-${segment.start}`;
    if (segment.kind === 'http') {
      if (isSafeChatUrl(segment.url)) {
        nodes.push(
          <a
            key={key}
            href={segment.url}
            target="_blank"
            rel="noopener noreferrer"
            className="break-all text-cyan-400 underline hover:text-cyan-300"
          >
            {segment.url}
          </a>,
        );
      } else {
        nodes.push(
          <span key={key} className="whitespace-pre-wrap">
            {segment.url}
          </span>,
        );
      }
      if (segment.trailing) {
        nodes.push(
          <span key={`${keyPrefix}-p-${segment.start}`} className="whitespace-pre-wrap">
            {segment.trailing}
          </span>,
        );
      }
    } else if (onAddressClick && (segment.kind === 'nomadPage' || canOpenDm)) {
      const link = segment;
      nodes.push(
        <button
          key={key}
          type="button"
          className={RRC_LINK_CLASS}
          aria-label={t(asAppTranslationKey(reticulumAddressLabelKey(link)), { address: link.url })}
          onClick={() => {
            onAddressClick(link);
          }}
        >
          {link.url}
        </button>,
      );
    } else {
      nodes.push(
        <span key={key} className="whitespace-pre-wrap">
          {segment.url}
        </span>,
      );
    }
    last = segment.end;
  }
  if (last < text.length) {
    nodes.push(
      <span key={`${keyPrefix}-t-${last}`} className="whitespace-pre-wrap">
        {text.slice(last)}
      </span>,
    );
  }
  return nodes;
}

/** Highlight IRC-style @nick tokens that match the local nickname (inline only). */
function highlightRrcSelfMentions(text: string, nickname: string, opts: RrcInlineOpts): ReactNode {
  const nick = nickname.trim();
  if (!nick || !bodyMentionsRrcNick(text, nick)) {
    return <>{renderRrcInlineText(text, 'b', opts)}</>;
  }
  const nodes: ReactNode[] = [];
  let last = 0;
  let cursor = 0;
  let match = findNextRrcNickMention(text, nick, cursor);
  while (match) {
    if (match.start > last) {
      nodes.push(...renderRrcInlineText(text.slice(last, match.start), `t${last}`, opts));
    }
    nodes.push(
      <span key={`m-${match.start}`} className="font-semibold text-red-500">
        {text.slice(match.start, match.end)}
      </span>,
    );
    last = match.end;
    cursor = match.end;
    match = findNextRrcNickMention(text, nick, cursor);
  }
  if (last < text.length) {
    nodes.push(...renderRrcInlineText(text.slice(last), `t${last}`, opts));
  }
  return nodes.length > 0 ? <>{nodes}</> : null;
}

function NickSpan({ nick }: { nick: string }) {
  if (!nick) return null;
  return <span className={`font-semibold ${rrcNickColorClass(nick)}`}>{nick}</span>;
}

function RrcNoticeGroupSummary({
  group,
  expanded,
  time,
  gridColsClass,
  showTime,
  onToggle,
}: Readonly<{
  group: RrcNoticeGroup;
  expanded: boolean;
  time: string | null;
  gridColsClass: string;
  showTime: boolean;
  onToggle: (group: RrcNoticeGroup) => void;
}>) {
  const { t } = useTranslation();
  const count = group.messages.length;
  const details: string[] = [t('rrc.hubSession.summary', { count })];
  if (group.topic) details.push(t('rrc.hubSession.topic', { topic: group.topic }));
  if (group.memberCount != null) {
    details.push(t('rrc.hubSession.members', { count: group.memberCount }));
  }
  if (group.linkTimeoutCount > 0) {
    details.push(t('rrc.hubSession.linkTimeouts', { count: group.linkTimeoutCount }));
  }
  return (
    <div className={`${RRC_ROW_CLASS} ${gridColsClass}`}>
      {showTime && (
        <span className="text-muted truncate text-right tabular-nums">{time ?? ''}</span>
      )}
      <span aria-hidden className="text-muted text-right">
        *
      </span>
      <button
        type="button"
        aria-expanded={expanded}
        aria-label={
          expanded ? t('rrc.hubSession.collapse', { count }) : t('rrc.hubSession.expand', { count })
        }
        onClick={() => {
          onToggle(group);
        }}
        className="hover:text-ink-200 col-span-2 flex min-w-0 items-start gap-1 rounded text-left"
      >
        <ChevronRight
          aria-hidden
          size={12}
          className={`mt-0.5 shrink-0 transition-transform ${expanded ? 'rotate-90' : ''}`}
        />
        <span className="min-w-0 truncate">{details.join(' · ')}</span>
      </button>
    </div>
  );
}

export interface RrcChatViewProps {
  connected: boolean;
  /** Focused hub hash — stream identity with activeRoom (hub switch must re-pin). */
  hubDestHash?: string | null;
  localIdentityHash?: string | null;
  activeRoom: string | null;
  messages: RrcChatMessage[];
  showTimestamps: boolean;
  canSend: boolean;
  /** Notification-only mute state (never disables composing, replying, or reacting). */
  isMuted?: boolean;
  /** Hub WELCOME max_msg_body_bytes (drives ChatComposer payloadLimit). */
  maxMsgBodyBytes?: number | null;
  /** Local session nick — used to highlight @mentions of self. */
  nickname?: string;
  /** Active room members for @ nick completion. */
  members?: readonly RrcRoomMember[];
  /** Keep the per-message copy control visible (same App Appearance setting as Chat). */
  alwaysShowMessageActions?: boolean;
  /** Composer placeholder override (e.g. whisper reply hint). */
  placeholder?: string;
  /** When false, skip follow-on-append and snapshot scroll for tab restore. */
  isActive?: boolean;
  /** Called when the user has scrolled to (or restored) the latest messages. */
  onCaughtUp?: () => void;
  unreadWatermark?: number | null;
  historyReady?: boolean;
  historyEpoch?: number;
  onReadingLatestChange?: (readingLatest: boolean) => void;
  /** Open a Chat DM for an LXMF destination hash posted in a message. */
  onOpenDm?: (destinationHash: string) => void;
  /** Plain chat / action chunk send (ChatComposer may call multiple times when splitting). */
  onSendChunk: (text: string) => Promise<void>;
  /**
   * When true, ChatComposer skips split/send (slash commands). Return false for plain chat.
   */
  onInterceptSend: (text: string) => Promise<boolean>;
  /** Seed composer from nicklist `/msg` clicks. */
  composeSeed?: { text: string; token: number } | null;
  /** Send an emoji reaction to `target`; the React control is hidden without it. */
  onReact?: (target: RrcChatMessage, glyph: string) => Promise<void>;
}

function resolveRrcLineParts({
  msg,
  nickname,
  activeRoom,
  inlineOpts,
  onOpenDm,
}: {
  msg: RrcChatMessage;
  nickname: string;
  activeRoom: string | null;
  inlineOpts: RrcInlineOpts;
  onOpenDm?: (destinationHash: string) => void;
}): {
  nick: string;
  lineNick: string;
  whisperEcho: ReturnType<typeof parseRrcWhisperEcho>;
  whisperAsRoomMsg: boolean;
  lineClass: string;
  rawBody: string;
  body: ReactNode;
  isRoomMsg: boolean;
  isNoticeLike: boolean;
} {
  const nick = msg.nickname || (msg.sender_hash ? formatHash(msg.sender_hash) : '');
  const whisperEcho = msg.kind === 'system' ? parseRrcWhisperEcho(msg.body) : null;
  // Inbound whispers are wire NOTICE; outbound are msg; legacy → system → self nick.
  const selfNick = nickname.trim();
  const lineNick = whisperEcho ? selfNick || formatHash(msg.sender_hash ?? '') || 'me' : nick;
  const whisperAsRoomMsg =
    Boolean(whisperEcho) ||
    (isRrcWhisperRoom(activeRoom) &&
      (msg.kind === 'notice' || msg.kind === 'msg') &&
      Boolean(nick));
  const lineClass = rrcLineTextClass(msg, whisperAsRoomMsg);
  const rawBody = whisperEcho ? whisperEcho.text : msg.body;
  const plainBody = highlightRrcSelfMentions(rawBody, nickname, inlineOpts);
  const body =
    msg.kind === 'msg' || msg.kind === 'action' || whisperAsRoomMsg ? (
      <RrcFormattedBody text={rawBody} fallback={plainBody} onOpenDm={onOpenDm} />
    ) : (
      plainBody
    );
  return {
    nick,
    lineNick,
    whisperEcho,
    whisperAsRoomMsg,
    lineClass,
    rawBody,
    body,
    isRoomMsg: whisperAsRoomMsg || msg.kind === 'msg',
    isNoticeLike: msg.kind === 'notice' || msg.kind === 'system' || msg.kind === 'error',
  };
}

function rrcLineTextClass(msg: RrcChatMessage, whisperAsRoomMsg: boolean): string {
  if (whisperAsRoomMsg) return 'text-ink-100';
  if (msg.kind === 'notice' || msg.kind === 'system') return 'text-ink-400';
  if (msg.kind === 'action') return 'text-cyan-200/90 italic';
  if (msg.kind === 'error') return 'text-red-300';
  return 'text-ink-100';
}

function renderRrcLineNickCell({
  msg,
  nick,
  lineNick,
  isRoomMsg,
  isNoticeLike,
}: {
  msg: RrcChatMessage;
  nick: string;
  lineNick: string;
  isRoomMsg: boolean;
  isNoticeLike: boolean;
}): ReactNode {
  if (isRoomMsg) {
    return (
      <span
        data-testid="rrc-line-nick"
        title={lineNick}
        className={`truncate text-right font-semibold ${rrcNickColorClass(lineNick)}`}
      >
        {lineNick}
      </span>
    );
  }
  if (msg.kind === 'notice' && nick) {
    return (
      <span
        data-testid="rrc-line-nick"
        title={nick}
        className={`truncate text-right ${rrcNickColorClass(nick)}`}
      >
        -{nick}-
      </span>
    );
  }
  return (
    <span data-testid="rrc-line-nick" className="text-muted truncate text-right">
      {msg.kind === 'action' || isNoticeLike ? '*' : ''}
    </span>
  );
}

export function RrcChatView({
  connected,
  hubDestHash = null,
  activeRoom,
  messages,
  showTimestamps,
  canSend,
  maxMsgBodyBytes = null,
  nickname = '',
  members = EMPTY_RRC_MEMBERS,
  alwaysShowMessageActions = false,
  placeholder,
  isActive = true,
  onCaughtUp,
  unreadWatermark = null,
  historyReady = true,
  historyEpoch = 0,
  onReadingLatestChange,
  onOpenDm,
  onSendChunk,
  onInterceptSend,
  composeSeed = null,
  localIdentityHash = null,
  onReact,
}: RrcChatViewProps) {
  const { t } = useTranslation();
  const { inactive: appWindowInactive } = useAppWindowActivity();
  const use24HourTime = useTimeFormatStore((s) => s.use24HourTime);
  const composerPlaceholder = placeholder ?? t('rrc.messagePlaceholder');
  /** Bare hash awaiting a Nomad-page-vs-DM choice from the user. */
  const [pendingAddress, setPendingAddress] = useState<{
    url: string;
    destinationHash: string;
  } | null>(null);

  const handleAddressClick = useCallback(
    (link: ReticulumChatLink) => {
      if (link.kind === 'nomadPage') {
        openNomadPageFromLink(link.url);
        return;
      }
      if (link.ambiguous) {
        setPendingAddress({ url: link.url, destinationHash: link.destinationHash });
        return;
      }
      onOpenDm?.(link.destinationHash);
    },
    [onOpenDm],
  );

  const inlineOpts = useMemo<RrcInlineOpts>(
    () => ({ t, onAddressClick: handleAddressClick, canOpenDm: onOpenDm != null }),
    [t, handleAddressClick, onOpenDm],
  );

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  /** Sticky intent: user is reading latest messages and wants auto-follow on new traffic. */
  const isPinnedToBottomRef = useRef(true);
  /** Hub/room stream switch — trust pin until the user scrolls (virtualizer can lag). */
  const streamPinRef = useRef(false);
  const unreadStartIndexRef = useRef(-1);
  const savedScrollTopRef = useRef<number | null>(null);
  const savedWasPinnedToBottomRef = useRef(false);
  const savedScrollKeyRef = useRef<string | null>(null);
  const wasActiveRef = useRef(isActive);
  const prevStreamKeyRef = useRef<string | null>(null);
  const [showScrollButton, setShowScrollButton] = useState(false);
  const streamKey = activeRoom
    ? `${hubDestHash?.trim().toLowerCase() ?? ''}::${rrcRoomMatchKey(activeRoom)}::${historyEpoch}`
    : null;
  const scrollContext = useMemo(
    () => ({ streamKey, isActive, appWindowInactive, historyReady }),
    [streamKey, isActive, appWindowInactive, historyReady],
  );
  const currentScrollContextRef = useRef<object>(scrollContext);
  currentScrollContextRef.current = scrollContext;
  const queueScrollFrame = useCallback((work: () => void) => {
    const context = currentScrollContextRef.current;
    requestAnimationFrame(() => {
      if (currentScrollContextRef.current === context) work();
    });
  }, []);
  useEffect(
    () => () => {
      currentScrollContextRef.current = {};
    },
    [],
  );

  const reactionPartition = useMemo(() => partitionRrcReactions(messages), [messages]);
  const visibleMessages = useMemo(
    () => reactionPartition.lines.filter(shouldDisplayRrcChatMessage),
    [reactionPartition],
  );
  const displayRows = useMemo(
    () => groupRrcNoticeRows(visibleMessages, hubDestHash),
    [visibleMessages, hubDestHash],
  );
  const unreadStartIndex = useMemo(() => {
    if (unreadWatermark === null) return -1;
    return displayRows.findIndex((row) => {
      if (row.type !== 'message') return false;
      const msg = row.msg;
      const own =
        rrcIdentityHashesMatch(msg.sender_hash ?? '', localIdentityHash ?? '') ||
        (!msg.sender_hash && Boolean(nickname.trim()) && msg.nickname === nickname);
      const prose =
        msg.kind === 'msg' ||
        msg.kind === 'action' ||
        (isRrcWhisperRoom(activeRoom) &&
          msg.kind === 'notice' &&
          Boolean(msg.nickname || msg.sender_hash));
      return prose && !own && msg.timestamp > unreadWatermark;
    });
  }, [displayRows, unreadWatermark, localIdentityHash, nickname, activeRoom]);
  unreadStartIndexRef.current = unreadStartIndex;
  const unreadPositionedForRef = useRef<string | null>(null);
  const pendingOpeningScrollRef = useRef(true);
  const [expandedNoticeIds, setExpandedNoticeIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const [expansionPrunedFor, setExpansionPrunedFor] = useState(displayRows);
  if (expansionPrunedFor !== displayRows) {
    setExpansionPrunedFor(displayRows);
    setExpandedNoticeIds((prev) => pruneRrcExpandedNoticeIds(prev, displayRows));
  }
  const toggleGroupExpanded = useCallback((group: RrcNoticeGroup) => {
    setExpandedNoticeIds((prev) => toggleRrcNoticeGroupExpansion(prev, group));
  }, []);

  const nickLabels = useMemo(() => rrcMemberNickLabels(members), [members]);

  const mentionAdapter = useMemo(
    () => ({
      findAtCaret: findRrcAtMentionAtCaret,
      buildCandidates: (query: string) =>
        listRrcNickCompleteCandidates(nickLabels, query).map((name, i) => ({
          nodeId: i,
          name,
        })),
      formatInsert: (name: string) => `@${name} `,
    }),
    [nickLabels],
  );

  const composerViewKey = useMemo(() => {
    const hub = (hubDestHash ?? 'none').toLowerCase();
    const room = activeRoom ?? '_none';
    return `rrc:${hub}:${room}`;
  }, [hubDestHash, activeRoom]);
  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const replySequence = useRef(0);
  const [observedExternalToken, setObservedExternalToken] = useState(composeSeed?.token ?? null);
  const [composerSeed, setComposerSeed] = useState(composeSeed);
  if ((composeSeed?.token ?? null) !== observedExternalToken) {
    setObservedExternalToken(composeSeed?.token ?? null);
    setComposerSeed(composeSeed);
  }
  const activeComposerViewRef = useRef(composerViewKey);
  useLayoutEffect(() => {
    activeComposerViewRef.current = composerViewKey;
  }, [composerViewKey]);
  const replyToNickname = (nick: string) => {
    const text = rrcReplyMention(composerTextareaRef.current?.value ?? '', nick);
    if (text === null || !canSend || !activeRoom) return;
    setComposerSeed({ text, token: --replySequence.current });
    requestAnimationFrame(() => {
      if (
        activeComposerViewRef.current !== composerViewKey ||
        composerTextareaRef.current?.value !== text
      )
        return;
      const textarea = composerTextareaRef.current;
      textarea?.focus();
      textarea?.setSelectionRange(text.length, text.length);
    });
  };

  const reactionPicker = useReactionPicker<RrcChatMessage>({
    onPick: (glyph, target) => {
      void onReact?.(target, glyph);
    },
    restoreFocus: () => {
      composerTextareaRef.current?.focus();
    },
  });
  const { inlinePickerRef } = reactionPicker;
  // The line's row grows when the inline picker mounts, and the list keeps its bottom in place,
  // which can push the picker out of view. Show it once the virtualizer has measured the row.
  const revealInlinePicker = useCallback(
    (el: HTMLElement | null) => {
      inlinePickerRef(el);
      if (!el) return;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          const container = scrollContainerRef.current;
          if (container && el.isConnected) revealElementWithinContainer(container, el);
        });
      });
    },
    [inlinePickerRef],
  );

  const isOwnRrcLine = (msg: RrcChatMessage): boolean =>
    localIdentityHash && msg.sender_hash
      ? rrcIdentityHashesMatch(msg.sender_hash, localIdentityHash)
      : Boolean(nickname && msg.nickname?.toLowerCase() === nickname.toLowerCase());

  const renderReactionChips = (msg: RrcChatMessage, rows: readonly RrcReactionRow[]) => {
    const lineIsOwn = isOwnRrcLine(msg);
    return (
      <div data-testid="rrc-reactions" className="mt-0.5 flex max-w-full flex-row flex-wrap gap-1">
        {rows.map((r) => {
          const reactionIsOwn = localIdentityHash
            ? rrcIdentityHashesMatch(r.senderHash, localIdentityHash)
            : Boolean(nickname && r.nickname?.toLowerCase() === nickname.toLowerCase());
          // Same rule as Chat: your own chip under someone else's line shows only the emoji.
          const hideReactorLabel = !lineIsOwn && reactionIsOwn;
          const reactorLabel = r.nickname || formatHash(r.senderHash);
          const reactionName = emojiDisplayLabel(r.emoji.codePointAt(0), r.emoji);
          return (
            <span
              key={r.id}
              role="img"
              className="bg-deep-black border-ink-800 inline-flex max-w-[min(100%,14rem)] cursor-default items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs"
              title={
                reactionIsOwn
                  ? t('chatPanel.reactionYouTitle', { name: reactionName })
                  : `${reactorLabel}: ${reactionName}`
              }
              aria-label={
                reactionIsOwn
                  ? t('chatPanel.reactionYouAria', { name: reactionName })
                  : t('chatPanel.reactionOtherAria', { reactor: reactorLabel, name: reactionName })
              }
            >
              {!hideReactorLabel && (
                <span className="text-2xs text-ink-400 max-w-[5.5rem] truncate">
                  {reactorLabel}
                </span>
              )}
              <span className="shrink-0">{r.emoji}</span>
            </span>
          );
        })}
      </div>
    );
  };

  const payloadLimit = resolveRrcMsgBodyLimit(maxMsgBodyBytes);

  const estimateSize = useCallback(
    (index: number) =>
      estimateRrcDisplayRowHeight(displayRows[index], expandedNoticeIds) +
      (index === unreadStartIndex ? CHAT_UNREAD_DIVIDER_ESTIMATE_EXTRA_PX : 0),
    [displayRows, expandedNoticeIds, unreadStartIndex],
  );

  const measureElement = useMemo(
    () => createStableChatMeasureElement(estimateSize),
    [estimateSize],
  );

  const displayRowKeys = useMemo(
    () => displayRows.map((row, index) => rrcDisplayRowVirtualizerKey(row, index)),
    [displayRows],
  );

  const rowKey = useCallback(
    (index: number) => displayRowKeys[index] ?? `rrc-slot-${index}`,
    [displayRowKeys],
  );

  const messageVirtualizer = useVirtualizer({
    count: displayRows.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize,
    measureElement,
    overscan: 10,
    getItemKey: (index) => rowKey(index),
    anchorTo: 'end',
    followOnAppend: isActive && !appWindowInactive && unreadStartIndex < 0,
    scrollEndThreshold: CHAT_SCROLL_END_THRESHOLD,
  });

  useEffect(() => {
    pruneVirtualizerItemSizeCache(messageVirtualizer, displayRowKeys);
  }, [messageVirtualizer, displayRowKeys]);

  messageVirtualizer.shouldAdjustScrollPositionOnItemSizeChange = createChatScrollAdjustPredicate({
    unreadStartIndexRef,
    isPinnedToBottomRef,
  });

  const messageVirtualizerRef = useRef(messageVirtualizer);
  messageVirtualizerRef.current = messageVirtualizer;

  useDropStaleDividerRowSize({
    unreadStartIndex,
    count: displayRows.length,
    rowKey,
    estimateSize,
    virtualizerRef: messageVirtualizerRef,
    containerRef: scrollContainerRef,
  });

  const scheduleMessageRowRemeasure = useCallback((rowIndex: number) => {
    scheduleVirtualRowRemeasure(
      (node) => {
        messageVirtualizerRef.current.measureElement(node);
      },
      scrollContainerRef.current,
      rowIndex,
    );
  }, []);

  const computeIsAtChatEnd = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return false;
    // When the stream actually overflows, trust DOM distance. Virtualizer isAtEnd can
    // lag estimate→measure on large rooms and falsely clear the pin while scrollTop is maxed.
    const hasOverflow = el.scrollHeight > el.clientHeight + 1;
    if (hasOverflow) {
      const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
      return dist <= CHAT_SCROLL_END_THRESHOLD;
    }
    return messageVirtualizerRef.current.isAtEnd(CHAT_SCROLL_END_THRESHOLD);
  }, []);

  const updateScrollButtonVisibility = useCallback(() => {
    if (streamPinRef.current) {
      isPinnedToBottomRef.current = true;
      setShowScrollButton(false);
      onReadingLatestChange?.(isActive && historyReady && !appWindowInactive);
      return getDistFromChatBottom(scrollContainerRef.current, messagesEndRef.current, null);
    }
    const atEnd = computeIsAtChatEnd();
    isPinnedToBottomRef.current = atEnd;
    setShowScrollButton(!atEnd);
    onReadingLatestChange?.(isActive && historyReady && !appWindowInactive && atEnd);
    return getDistFromChatBottom(scrollContainerRef.current, messagesEndRef.current, null);
  }, [computeIsAtChatEnd, onReadingLatestChange, isActive, appWindowInactive, historyReady]);

  const applyNearBottomCaughtUp = useCallback(
    (distFromBottom: number) => {
      if (
        !isActive ||
        !historyReady ||
        appWindowInactive ||
        !isPinnedToBottomRef.current ||
        distFromBottom >= 50
      )
        return;
      onCaughtUp?.();
    },
    [appWindowInactive, isActive, historyReady, onCaughtUp],
  );

  const handleStreamScroll = useCallback(() => {
    if (historyReady) pendingOpeningScrollRef.current = false;
    streamPinRef.current = false;
    const distFromBottom = updateScrollButtonVisibility();
    if (distFromBottom != null) applyNearBottomCaughtUp(distFromBottom);
  }, [applyNearBottomCaughtUp, updateScrollButtonVisibility, historyReady]);

  const scrollToBottom = useCallback(
    (behavior: ScrollBehavior = 'auto') => {
      messageVirtualizerRef.current.scrollToEnd({ behavior });
      isPinnedToBottomRef.current = true;
      setShowScrollButton(false);
      queueScrollFrame(() => {
        const dist = updateScrollButtonVisibility();
        if (dist != null) applyNearBottomCaughtUp(dist);
      });
    },
    [applyNearBottomCaughtUp, updateScrollButtonVisibility, queueScrollFrame],
  );

  /** Last visible id — rooms at the 500-message cap grow without length change. */
  const latestVisibleMessageId =
    visibleMessages.length > 0 ? (visibleMessages[visibleMessages.length - 1]?.id ?? null) : null;

  // Follow new messages when pinned (Rooms/Chat contract).
  useEffect(() => {
    if (!isActive || appWindowInactive || !activeRoom) return;
    if (isPinnedToBottomRef.current && historyReady) {
      messageVirtualizerRef.current.scrollToEnd();
    }
    queueScrollFrame(() => {
      const dist = updateScrollButtonVisibility();
      if (dist != null) applyNearBottomCaughtUp(dist);
    });
  }, [
    visibleMessages.length,
    latestVisibleMessageId,
    isActive,
    activeRoom,
    appWindowInactive,
    historyReady,
    updateScrollButtonVisibility,
    applyNearBottomCaughtUp,
    queueScrollFrame,
  ]);

  // Hub and/or room switch while active → pin + scroll to end.
  // Same room name on another hub (e.g. general) must still re-pin; room-only key missed that.
  useLayoutEffect(() => {
    if (!isActive) return;
    const prevKey = prevStreamKeyRef.current;
    prevStreamKeyRef.current = streamKey;
    if (!streamKey) return;
    if (prevKey === streamKey && (wasActiveRef.current || !savedWasPinnedToBottomRef.current))
      return;
    unreadPositionedForRef.current = null;
    pendingOpeningScrollRef.current = true;
    streamPinRef.current = false;
    isPinnedToBottomRef.current = false;
    setShowScrollButton(unreadWatermark !== null);
  }, [streamKey, isActive, unreadWatermark]);

  useLayoutEffect(() => {
    if (!isActive || !historyReady || !pendingOpeningScrollRef.current) return;
    const key = `${hubDestHash}::${activeRoom}::${unreadWatermark}`;
    if (unreadPositionedForRef.current === key) return;
    unreadPositionedForRef.current = key;
    pendingOpeningScrollRef.current = false;
    streamPinRef.current = unreadStartIndex < 0;
    isPinnedToBottomRef.current = unreadStartIndex < 0;
    onReadingLatestChange?.(unreadStartIndex < 0 && !appWindowInactive);
    if (unreadStartIndex >= 0)
      messageVirtualizerRef.current.scrollToIndex(unreadStartIndex, { align: 'center' });
    else messageVirtualizerRef.current.scrollToEnd();
    setShowScrollButton(unreadStartIndex >= 0);
  }, [
    activeRoom,
    hubDestHash,
    isActive,
    historyReady,
    appWindowInactive,
    onReadingLatestChange,
    unreadStartIndex,
    unreadWatermark,
  ]);

  useEffect(() => {
    if (!isActive || appWindowInactive) onReadingLatestChange?.(false);
  }, [isActive, appWindowInactive, onReadingLatestChange]);

  // Tab exit snapshot / tab return restore (Rooms contract).
  useLayoutEffect(() => {
    const el = scrollContainerRef.current;
    const wasActive = wasActiveRef.current;
    wasActiveRef.current = isActive;

    if (!isActive) {
      if (wasActive && el) {
        savedScrollTopRef.current = el.scrollTop;
        savedWasPinnedToBottomRef.current = isPinnedToBottomRef.current;
        savedScrollKeyRef.current = streamKey;
      }
      return;
    }

    if (!wasActive) {
      if (savedScrollTopRef.current !== null && savedScrollKeyRef.current === streamKey) {
        if (
          savedWasPinnedToBottomRef.current &&
          unreadWatermark !== null &&
          (unreadStartIndex >= 0 || !historyReady)
        ) {
          // The opening unread scroll owns this return, including delayed history.
        } else if (savedWasPinnedToBottomRef.current) {
          messageVirtualizerRef.current.scrollToEnd();
          isPinnedToBottomRef.current = true;
          setShowScrollButton(false);
          queueScrollFrame(() => {
            const dist = updateScrollButtonVisibility();
            if (dist != null) applyNearBottomCaughtUp(dist);
          });
        } else if (el) {
          el.scrollTop = savedScrollTopRef.current;
        }
        savedScrollTopRef.current = null;
        savedWasPinnedToBottomRef.current = false;
      }
    }
  }, [
    applyNearBottomCaughtUp,
    isActive,
    updateScrollButtonVisibility,
    unreadWatermark,
    unreadStartIndex,
    historyReady,
    streamKey,
    queueScrollFrame,
  ]);

  // Row estimates are px, calibrated to the current root scale. Cached measurements
  // for off-screen rows survive a scale change, so drop them and re-anchor.
  useEffect(
    () =>
      subscribeAppliedFontScale(() => {
        messageVirtualizerRef.current.measure();
        if (isPinnedToBottomRef.current) {
          messageVirtualizerRef.current.scrollToEnd();
        }
      }),
    [],
  );

  useEffect(() => {
    if (!isActive) return;
    const onFocus = () => {
      queueScrollFrame(() => {
        const dist = updateScrollButtonVisibility();
        if (dist != null) applyNearBottomCaughtUp(dist);
      });
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
    };
  }, [applyNearBottomCaughtUp, isActive, updateScrollButtonVisibility, queueScrollFrame]);

  useLayoutEffect(() => {
    queueScrollFrame(() => {
      updateScrollButtonVisibility();
    });
  }, [updateScrollButtonVisibility, queueScrollFrame]);

  const gridColsClass = rrcGridColsClass(showTimestamps, use24HourTime);

  const formatLineTime = (msg: RrcChatMessage | undefined): string | null =>
    showTimestamps && msg
      ? formatDisplayTime(msg.timestamp, { withSeconds: true, use24Hour: use24HourTime })
      : null;

  const renderLineParts = (
    msg: RrcChatMessage,
    rowIndex: number,
  ): { lineClass: string; inner: ReactNode } => {
    const {
      nick,
      lineNick,
      whisperEcho,
      whisperAsRoomMsg,
      lineClass,
      rawBody,
      body,
      isRoomMsg,
      isNoticeLike,
    } = resolveRrcLineParts({ msg, nickname, activeRoom, inlineOpts, onOpenDm });
    const time = formatLineTime(msg);
    const reactionRows = rrcReactionsFor(reactionPartition, msg);
    const nickCell = renderRrcLineNickCell({ msg, nick, lineNick, isRoomMsg, isNoticeLike });
    const renderActions = () => (
      <div className="flex items-center self-start leading-none">
        <span
          className={
            alwaysShowMessageActions
              ? 'opacity-100'
              : 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100'
          }
        >
          <MessageTranslateButton
            messageKey={`rrc:${hubDestHash}:${activeRoom}:${msg.id}`}
            text={rawBody}
            className="message-action text-muted shrink-0 rounded p-0.5 text-xs leading-none"
            iconSize={11}
          />
        </span>
        <button
          type="button"
          className={`message-action text-muted shrink-0 rounded p-0.5 text-xs leading-none ${
            alwaysShowMessageActions
              ? 'opacity-100'
              : 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100'
          }`}
          aria-label={t('rrc.copyMessage')}
          title={t('rrc.copyMessage')}
          onClick={() => {
            void writeClipboardText(msg.body).catch((e: unknown) => {
              console.warn('mcL0681 [RrcChatView] copy message failed ' + errLikeToLogString(e));
            });
          }}
        >
          <Copy size={11} />
        </button>
        {(msg.kind === 'msg' || msg.kind === 'action' || whisperAsRoomMsg) &&
          rrcReplyMention('', whisperEcho ? nickname : (msg.nickname ?? '')) !== null && (
            <button
              type="button"
              {...{ [PARENT_HOVER_ATTR]: '' }}
              className={`message-action text-muted shrink-0 rounded p-0.5 text-xs leading-none disabled:opacity-40 ${alwaysShowMessageActions ? 'opacity-100' : 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100'}`}
              aria-label={t('rrc.replyToUser', { nickname: lineNick })}
              title={t('rrc.replyToUser', { nickname: lineNick })}
              disabled={!canSend || !activeRoom}
              onClick={() => {
                replyToNickname(lineNick);
              }}
            >
              <Reply aria-hidden size={11} />
            </button>
          )}
        {onReact && canReactToRrcMessage(msg) && (
          <button
            type="button"
            {...{ [PARENT_HOVER_ATTR]: '' }}
            className={`message-action text-muted shrink-0 rounded p-0.5 text-xs leading-none disabled:opacity-40 ${alwaysShowMessageActions ? 'opacity-100' : 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100'}`}
            aria-label={t('chatPanel.addReaction')}
            title={t('chatPanel.reactButton')}
            disabled={!canSend || !activeRoom}
            onClick={() => {
              if (reactionPicker.inline && reactionPicker.inlineTarget?.id === msg.id) {
                reactionPicker.close({ restoreFocus: true });
              } else {
                reactionPicker.open(msg);
              }
            }}
          >
            <Smile aria-hidden size={11} />
          </button>
        )}
      </div>
    );

    const renderBodyContent = () => (
      <div className="min-w-0 break-words whitespace-pre-wrap">
        {msg.kind === 'action' ? (
          <>
            <NickSpan nick={nick} /> {body}
          </>
        ) : isRoomMsg || isNoticeLike ? (
          body
        ) : null}
        <TranslatedMessageBlock
          messageKey={`rrc:${hubDestHash}:${activeRoom}:${msg.id}`}
          text={rawBody}
          incoming={
            isActive &&
            !whisperEcho &&
            (msg.kind === 'msg' || msg.kind === 'action' || whisperAsRoomMsg) &&
            !isOwnRrcLine(msg)
          }
          onContentResize={() => {
            scheduleMessageRowRemeasure(rowIndex);
          }}
        />
        {reactionRows.length > 0 && renderReactionChips(msg, reactionRows)}
      </div>
    );

    const inner = (
      <div className={`${RRC_ROW_CLASS} ${gridColsClass}`}>
        {showTimestamps && (
          <span data-testid="rrc-line-time" className="text-muted truncate text-right tabular-nums">
            {time ?? ''}
          </span>
        )}
        {nickCell}
        {renderBodyContent()}
        {renderActions()}
        {reactionPicker.inline && reactionPicker.inlineTarget?.id === msg.id && (
          // Full row width: on tablets and phones the body column is narrower than the picker.
          <div data-testid="rrc-inline-reaction-picker" className="col-span-full mt-1 font-sans">
            <emoji-picker
              ref={revealInlinePicker}
              data-source={BUNDLED_EMOJI_DATA_SOURCE}
              style={{ width: '320px', maxWidth: '100%' }}
            />
          </div>
        )}
      </div>
    );
    return { lineClass, inner };
  };

  if (!connected && visibleMessages.length === 0) {
    return (
      <div className="text-ink-400 flex flex-1 items-center justify-center p-6 text-sm">
        {t('rrc.selectHubPrompt')}
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col font-mono text-[0.8125rem]">
      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollContainerRef}
          data-testid="rrc-message-stream"
          onScroll={handleStreamScroll}
          className="h-full min-h-0 overflow-y-auto overscroll-contain px-3 py-2 [overflow-anchor:none]"
        >
          {!activeRoom && (
            <div className="text-ink-400 flex h-full flex-col items-center justify-center gap-2 text-center text-sm">
              <p>{t('rrc.joinRoomPrompt')}</p>
              <p className="text-muted max-w-md text-xs">{t('rrc.joinRoomHelp')}</p>
            </div>
          )}
          {activeRoom && (
            <div
              ref={messageVirtualizer.containerRef}
              className="relative w-full"
              style={{ height: `${messageVirtualizer.getTotalSize()}px` }}
            >
              {messageVirtualizer.getVirtualItems().map((vi) => {
                const row = displayRows[vi.index];
                if (!row) return null;
                if (row.type === 'group') {
                  const expanded = isRrcNoticeGroupExpanded(row.group, expandedNoticeIds);
                  return (
                    <div
                      key={vi.key}
                      data-index={vi.index}
                      data-testid="rrc-notice-group"
                      ref={messageVirtualizer.measureElement}
                      className="text-ink-400 absolute top-0 left-0 w-full"
                      style={{ transform: `translateY(${vi.start}px)` }}
                    >
                      <RrcNoticeGroupSummary
                        group={row.group}
                        expanded={expanded}
                        time={formatLineTime(row.group.messages[row.group.messages.length - 1])}
                        gridColsClass={gridColsClass}
                        showTime={showTimestamps}
                        onToggle={toggleGroupExpanded}
                      />
                      {expanded && (
                        <div className="border-ink-700 border-l">
                          {row.group.messages.map((msg) => {
                            const line = renderLineParts(msg, vi.index);
                            return (
                              <div
                                key={msg.id}
                                data-testid="rrc-chat-line"
                                className={line.lineClass}
                              >
                                {line.inner}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                }
                const line = renderLineParts(row.msg, vi.index);
                return (
                  <div
                    key={vi.key}
                    data-index={vi.index}
                    data-testid="rrc-chat-line"
                    ref={messageVirtualizer.measureElement}
                    className={`absolute top-0 left-0 w-full ${line.lineClass}`}
                    style={{ transform: `translateY(${vi.start}px)` }}
                  >
                    {vi.index === unreadStartIndex && (
                      <div
                        role="separator"
                        aria-label={t('chatPanel.newMessagesDivider')}
                        className="flex items-center gap-3 py-2"
                      >
                        <div className="flex-1 border-t border-red-500/50" />
                        <span className="text-label shrink-0 rounded-full border border-red-500/30 bg-red-500/10 px-2.5 py-0.5 font-semibold text-red-300">
                          {t('chatPanel.newMessagesDivider')}
                        </span>
                        <div className="flex-1 border-t border-red-500/50" />
                      </div>
                    )}
                    {line.inner}
                  </div>
                );
              })}
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>
        {showScrollButton && activeRoom && (
          <button
            type="button"
            onClick={() => {
              if (unreadStartIndex >= 0)
                messageVirtualizerRef.current.scrollToIndex(unreadStartIndex, {
                  align: 'center',
                  behavior: 'smooth',
                });
              else scrollToBottom('smooth');
            }}
            className="bg-sidebar-active-bg border-secondary-dark hover:bg-secondary-dark shadow-level-3 text-ink-200 absolute bottom-2 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-all"
            aria-label={t(unreadStartIndex >= 0 ? 'roomsPanel.jumpToUnread' : 'rrc.jumpToLatest')}
          >
            <ArrowDown aria-hidden className="h-3.5 w-3.5" size={14} />
            {t(unreadStartIndex >= 0 ? 'roomsPanel.jumpToUnread' : 'rrc.jumpToLatest')}
          </button>
        )}
      </div>
      {/* OS-specific: the macOS/Windows emoji panel types the chosen reaction into this input. */}
      {onReact && !reactionPicker.inline && <input {...reactionPicker.hiddenInputProps} />}
      <div className="border-ink-800 border-t p-2 font-sans">
        <ChatComposer
          protocol="reticulum"
          viewKey={composerViewKey}
          isConnected={canSend}
          allowOutbox={false}
          disabled={!activeRoom}
          placeholder={composerPlaceholder}
          sendButtonLabel={t('rrc.send')}
          payloadLimit={payloadLimit}
          useWireByteCount
          shouldSuppressLimits={rrcComposerBypassesSplit}
          onInterceptSend={onInterceptSend}
          onSendChunk={onSendChunk}
          mentionAdapter={mentionAdapter}
          composeSeed={composerSeed}
          textareaRef={composerTextareaRef}
          className="w-full"
          roomMacroMatch={
            hubDestHash && activeRoom
              ? (plan) =>
                  plan.kind === 'rrc-room' &&
                  plan.hubDestHash === hubDestHash.trim().toLowerCase() &&
                  rrcRoomsMatch(plan.room, activeRoom)
              : undefined
          }
        />
      </div>
      {pendingAddress && (
        <ConfirmModal
          title={t('rrc.addressChoiceTitle')}
          message={t('rrc.addressChoiceMessage', { address: pendingAddress.url })}
          confirmLabel={t('rrc.addressChoiceNomad')}
          altActionLabel={t('rrc.addressChoiceDm')}
          onConfirm={() => {
            openNomadPageFromLink(pendingAddress.url);
            setPendingAddress(null);
          }}
          onAltAction={() => {
            onOpenDm?.(pendingAddress.destinationHash);
            setPendingAddress(null);
          }}
          onCancel={() => {
            setPendingAddress(null);
          }}
        />
      )}
    </div>
  );
}
