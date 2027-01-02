/* eslint-disable react-hooks/incompatible-library -- TanStack Virtual useVirtualizer; same as NodeListPanel */
import 'emoji-picker-element';

import { useVirtualizer } from '@tanstack/react-virtual';
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  Bell,
  BellOff,
  Calendar,
  Clock,
  CloudSun,
  Copy,
  CornerUpLeft,
  Download,
  ExternalLink,
  FunnelX,
  ListFilter,
  Mail,
  MapPin,
  PARENT_HOVER_ATTR,
  Pin,
  PinOff,
  Radar,
  RotateCcw,
  Search,
  ShieldCheck,
  Signal,
  Siren,
  Smile,
  Star,
  Trash2,
  X,
} from 'lucide-react-motion';
import {
  type KeyboardEvent as ReactKeyboardEvent,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';

import { MessageTranslateButton } from '@/renderer/components/chat/MessageTranslateButton';
import { TranslatedMessageBlock } from '@/renderer/components/chat/TranslatedMessageBlock';
import { moveChatOrderId, useChatOrder } from '@/renderer/hooks/useChatOrder';
import { useChipDragReorder } from '@/renderer/hooks/useChipDragReorder';
import { useConversationSummary } from '@/renderer/hooks/useConversationSummary';
import { useDropStaleDividerRowSize } from '@/renderer/hooks/useDropStaleDividerRowSize';
import { useSarnegIncidentAutoDecode } from '@/renderer/hooks/useSarnegAppSettings';
import {
  announcePoliteQueued,
  type BatchedMessageAnnouncer,
  createBatchedMessageAnnouncer,
  truncateForAnnouncement,
} from '@/renderer/lib/a11yAnnouncer';
import {
  getMeshcoreReachCheckServerUrl,
  isMecpComposeEnabled,
  isMeshcoreOpenWireCompatEnabled,
  setMeshcoreReachCheckServerUrl,
} from '@/renderer/lib/appSettingsStorage';
import { isAppWindowInactive } from '@/renderer/lib/appWindowActivity';
import {
  autoResendKey,
  autoResendMessageId,
  cancelAutoResend,
  useAutoResendStore,
} from '@/renderer/lib/autoResend/autoResendController';
import { REGULAR_MESSAGE_MAX_AUTO_RESENDS } from '@/renderer/lib/autoResend/autoResendPolicy';
import { BUNDLED_EMOJI_DATA_SOURCE } from '@/renderer/lib/bundledEmojiData';
import {
  channelSecurityLevel,
  channelSecurityLevelI18nKey,
} from '@/renderer/lib/channelSecurityBadges';
import {
  getComposerPayloadLimit,
  getComposerWireOverhead,
} from '@/renderer/lib/chatComposerLimits';
import type { ChatMessageRouteLookup } from '@/renderer/lib/chatMessageRoute';
import {
  buildChatMessageRouteMapView,
  buildChatMessageRouteView,
  type ChatMessageRouteMapView,
} from '@/renderer/lib/chatMessageRouteView';
import { protocolMqttProvidesChatSend } from '@/renderer/lib/chatMqttHybridSend';
import { migrateLegacyChatOrderScope } from '@/renderer/lib/chatOrderScope';
import {
  clearFloodScopeOverride,
  FLOOD_SCOPE_OVERRIDE_UNSCOPED,
  loadFloodScopeOverridesInitial,
} from '@/renderer/lib/chatPanelProtocolStorage';
import { translateChatSendError } from '@/renderer/lib/chatSendErrorI18n';
import {
  formatChatSignalReport,
  hasRfMessageReception,
  type MessageReceptionStats,
  messageReceptionStats,
  radioMessageReceptionTransport,
} from '@/renderer/lib/chatSignalReport';
import { recordChatWatermarkChange } from '@/renderer/lib/chatWatermarkAudit';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { formatDisplayTime } from '@/renderer/lib/formatDisplayTime';
import { formatRetryCountdown } from '@/renderer/lib/formatRetryCountdown';
import { formatShortRelativeAgo } from '@/renderer/lib/formatShortRelativeAgo';
import { useIconTrigger, useParentIconTrigger } from '@/renderer/lib/icons/iconMotionContext';
import { isMeshcomAckChatPayload } from '@/renderer/lib/meshcom/meshcomAckPayload';
import { meshcomCallForNodeId } from '@/renderer/lib/meshcom/meshcomCallRegistry';
import { meshcomPersistIdentityId } from '@/renderer/lib/meshcom/meshcomPersistIdentity';
import { meshcomTransportBadgeText } from '@/renderer/lib/meshcom/meshcomTransportBadge';
import { meshcomBodyBudgetForChat } from '@/renderer/lib/meshcom/meshcomWireLimits';
import { hasMeshcoreDestinationPubKey } from '@/renderer/lib/meshcore/meshcoreDestinationPubKey';
import type { MeshcoreQrImportResult } from '@/renderer/lib/meshcore/meshcoreQrIngest';
import { meshcoreChannelScopeKey } from '@/renderer/lib/meshcoreChannelScope';
import { MESHCORE_PUBLIC_CHANNEL_INDEX } from '@/renderer/lib/meshcoreConfiguredChatChannels';
import { withMeshcoreFloodScopeOverride } from '@/renderer/lib/meshcoreFloodScopeSend';
import { isMeshcoreLocalTerminalNode } from '@/renderer/lib/meshcoreLocalTerminal';
import { recordMeshcoreSend } from '@/renderer/lib/meshcoreSendRateNotice';
import {
  isMeshcoreDmExcludedHwModel,
  meshcoreIsChatStubNodeId,
} from '@/renderer/lib/meshcoreUtils';
import {
  isMeshBeaconHiddenInChannel,
  meshBeaconChannelPrefToken,
} from '@/renderer/lib/meshtastic/meshBeaconChannelView';
import {
  meshtasticModemPresetLabel,
  meshtasticRegionLabel,
} from '@/renderer/lib/meshtastic/meshtasticEnumLabels';
import {
  MeshtasticHybridPathIcons,
  MeshtasticMqttPathIcon,
  MeshtasticRfPathIcon,
} from '@/renderer/lib/meshtasticSourceIcons';
import { withMeshtasticTextSendPacing } from '@/renderer/lib/meshtasticTextSendPacing';
import {
  requestOpenSetting,
  subscribeOpenSettingRequests,
} from '@/renderer/lib/openSettingRequest';
import { recordRendererChatRender } from '@/renderer/lib/rendererPerfTelemetry';
import {
  formatReticulumViaBadgeLabel,
  parseReticulumViaAtoms,
} from '@/renderer/lib/reticulum/classifyReticulumVia';
import { collectReticulumChatOutboundDestStats } from '@/renderer/lib/reticulum/collectReticulumChatOutboundDestStats';
import { normalizeReticulumNodeId } from '@/renderer/lib/reticulum/destHash';
import { parseReticulumAttachmentPayload } from '@/renderer/lib/reticulum/parseReticulumAttachmentPayload';
import {
  remapDmMutedViews,
  remapDmStarredViewKeys,
  remapDmViewKeyedRecord,
  remapReticulumChatDmTabIds,
} from '@/renderer/lib/reticulum/remapReticulumChatDmTabs';
import {
  isReticulumTelephonyOnlyDestination,
  remapReticulumChatDmTabNodeId,
  resolveReticulumChatLxmfDestination,
} from '@/renderer/lib/reticulum/resolveReticulumChatLxmfDest';
import { resolveReticulumStaleChatDest } from '@/renderer/lib/reticulum/resolveReticulumStaleChatDest';
import { reticulumMessageMatchesDmPeer } from '@/renderer/lib/reticulum/reticulumChatDmFilter';
import {
  resolveReticulumDmBoundDestinationHash,
  resolveReticulumDmFaceHash,
} from '@/renderer/lib/reticulum/reticulumChatFaceHash';
import {
  openReticulumDmFromHash,
  parseReticulumDestinationInput,
  ReticulumChatMissingLxmfError,
} from '@/renderer/lib/reticulum/reticulumDestinationInput';
import { cancelReticulumVoiceMemo } from '@/renderer/lib/reticulum/reticulumVoiceMemo';
import {
  RETICULUM_DM_HEADER_ACTION_CLASS,
  RETICULUM_DM_HEADER_STATUS_CLASS,
} from '@/renderer/lib/reticulumDmHeaderActions';
import { senderInitials } from '@/renderer/lib/senderInitials';
import { CHAT_SR_ANNOUNCE_WINDOW_MS } from '@/renderer/lib/timeConstants';
import type { Translate } from '@/renderer/lib/translateTypes';
import { writeClipboardText } from '@/renderer/lib/writeClipboardText';
import { useAiSummaryStore } from '@/renderer/stores/aiSummaryStore';
import { useIdentityStore } from '@/renderer/stores/identityStore';
import { getLiveChannelKey } from '@/renderer/stores/liveChannelKeyStore';
import { useMeshBeaconStore } from '@/renderer/stores/meshBeaconStore';
import { CHAT_DOCS_URL } from '@/shared/docsSite';
import type { ChatExportMessage } from '@/shared/electron-api.types';
import { formatIsoDate, formatIsoDateTime } from '@/shared/formatIsoDate';
import type { MeshBeaconMessageMeta } from '@/shared/meshBeaconMessage';
import type { MeshcoreContactTuple } from '@/shared/meshcoreContactTuple';
import { contactTupleImportUri } from '@/shared/meshcoreContactTuple';
import { formatMeshtasticNodeId, isMeshtasticBroadcastNodeNum } from '@/shared/nodeNameUtils';
import { CHAT_COMPACT_CONTINUATION_TIME_GAP_MS } from '@/shared/timeConstants';
import { touch } from '@/shared/touch';

import type { OutboxEntry } from '../../shared/electron-api.types';
import { isMeshcoreRoomChatMessage } from '../hooks/meshcore/meshcoreHookPreamble';
import {
  isEmergencyOutboxPriority,
  outboxRowVisibleForConversation,
  useChatOutbox,
} from '../hooks/useChatOutbox';
import { useConversationMutes } from '../hooks/useConversationMutes';
import { useConversationPins } from '../hooks/useConversationPins';
import { useNowMs } from '../hooks/useNowMs';
import { useOutboxRowAwaitingAck } from '../hooks/useOutboxRowAwaitingAck';
import { useReachCheck } from '../hooks/useReachCheck';
import { useReachCheckCodePrefixes } from '../hooks/useReachCheckCodePrefixes';
import { useReticulumDmPathProbe } from '../hooks/useReticulumDmPathProbe';
import { useStarredMessages } from '../hooks/useStarredMessages';
import { chatDmPeerMessageCounts } from '../lib/chatDmPeerIndex';
import {
  buildChatMessageKeyCounts,
  diffNewChatMessages,
  setActiveChatPanelProtocol,
} from '../lib/chatInactiveNotifications';
import { playMessageNotification } from '../lib/chatNotifications';
import {
  dismissedDmTabsStorageKey,
  draftsStorageKey,
  loadActiveChannelInitial,
  loadActiveDmInitial,
  loadDraftsInitial,
  loadOpenDmTabsInitial,
  loadPersistedLastReadInitial,
  notifyPersistedLastReadChanged,
  openDmTabsStorageKey,
  saveActiveChannel,
  saveActiveDm,
  savePersistedLastRead,
  type StarredMessage,
} from '../lib/chatPanelProtocolStorage';
import {
  chatReadOrderMs,
  chatReceivedAtMs,
  chatSentOnAnotherDay,
  chatSummaryOrderMs,
  isChatReadOrderPoisoned,
  latestChatReadMs,
} from '../lib/chatReceiveOrder';
import {
  buildChatMessageVirtualizerKeys,
  CHAT_SCROLL_END_THRESHOLD,
  CHAT_UNREAD_DIVIDER_ESTIMATE_EXTRA_PX,
  createChatScrollAdjustPredicate,
  createStableChatMeasureElement,
  estimateChatRowHeight,
  findFirstMessageIndexByDayKey,
  findMessageIndexByKey,
  findMessageIndexByReticulumHash,
  getChatDayKey,
  getDistFromChatBottom,
  pruneVirtualizerItemSizeCache,
  scheduleVirtualRowRemeasure,
} from '../lib/chatScrollUtils';
import {
  type ChatUnreadDmOptions,
  computeChannelUnreadCounts,
  computeDmUnreadCounts,
  computeUnreadMecpSeverityByView,
  pickAudibleNotificationType,
  resolveChatDmPeer,
} from '../lib/chatUnreadCounts';
import { applyControlledEditableValue } from '../lib/controlledEditableValue';
import { canBindConversationMute } from '../lib/conversationMuteStorage';
import { filterArchived, orderPinnedFirst } from '../lib/conversationPinStorage';
import { sendEmergencyText } from '../lib/emergencySend';
import {
  findMessageIndexForFocus,
  type PendingMessageFocus,
  withFocusRowLoaded,
} from '../lib/globalMessageSearch';
import { isChatMessageSenderBlocked } from '../lib/loraBlocklist';
import { triggerMecpAlert } from '../lib/mecp/mecpAlert';
import { isMecpAlertThrottled } from '../lib/mecp/mecpAlertThrottle';
import {
  getCachedMecpLanguage,
  isMecpMessage,
  loadMecpLanguage,
  localizeMecpCodes,
  mecpLanguageForAppLocale,
  tryParseMecp,
} from '../lib/mecp/mecpMessages';
import { addMeshcomGrcLocalChannel } from '../lib/meshcom/meshcomGrcLocalChannels';
import {
  findMeshcoreParentMessageForReply,
  meshcoreChatMessagesForDisplay,
  meshcorePayloadIsTapbackEmojiOnly,
} from '../lib/meshcoreChannelText';
import {
  type MeshcoreChatChannelSource,
  meshcoreChatConfiguredChannelIndices,
} from '../lib/meshcoreConfiguredChatChannels';
import { nodeDisplayName } from '../lib/nodeLongNameOrHex';
import { parseStoredJson } from '../lib/parseStoredJson';
import { useRadioProvider } from '../lib/radio/providerFactory';
import {
  getReachCheckPreferredChannel,
  reachCheckPreferredChannelAllowsButton,
} from '../lib/reachCheck/reachCheckPreferredChannel';
import {
  emojiDisplayLabel,
  isReactionPickerEmojiGlyph,
  reactionDisplayGlyph,
  reactionGlyphFromPicker,
} from '../lib/reactions';
import { createCoalescedFrameScheduler } from '../lib/rendererFrame';
import {
  findMeshtasticParentMessageForReply,
  findReticulumParentMessageForReply,
  truncateReplyPreviewText,
} from '../lib/replyPreview';
import { isScheduledOutboxRow } from '../lib/scheduledSend';
import {
  groupChatReactionsByParentKey,
  reactionLookupKeysForParentMessage,
} from '../lib/storeRecordAdapters';
import type { ChatMessage, ConnectionType, IdentityId, MeshNode, MeshProtocol } from '../lib/types';
import { isWeatherPost } from '../lib/weatherPosts';
import type { RequestStoreForwardHistoryResult } from '../runtime/useMeshtasticRuntime';
import { useBotSendersStore } from '../stores/botSendersStore';
import { isMecpSenderBlocked, mecpBlockKey, useMecpBlockStore } from '../stores/mecpBlockStore';
import { deleteMessage } from '../stores/messageStore';
import {
  type ReticulumIdentityActivityRow,
  useReticulumIdentityActivityStore,
} from '../stores/reticulumIdentityActivityStore';
import { useReticulumIdentityStore } from '../stores/reticulumIdentityStore';
import { type ReticulumPeerAppearance, useReticulumPeerStore } from '../stores/reticulumPeerStore';
import { useTimeFormatStore } from '../stores/timeFormatStore';
import { useWeatherFilterStore } from '../stores/weatherFilterStore';
import {
  buildWordFilterConversationKey,
  isHiddenByWordFilter,
  messageMatchesWordFilter,
  useWordFilterStore,
} from '../stores/wordFilterStore';
import { BotBadge } from './BotBadge';
import { CatchUpButton } from './chat/CatchUpButton';
import { ChannelSecurityBadges } from './chat/ChannelSecurityBadges';
import { channelButtonLabel, ChatChannelSwitcher } from './chat/ChatChannelSwitcher';
import { ChatOrderButton } from './chat/ChatOrderButton';
import { ChatSummaryCard } from './chat/ChatSummaryCard';
import {
  ConversationToolbar,
  type ConversationToolbarAction,
  type ConversationToolbarAlwaysAction,
  conversationToolbarButtonClass,
  ConversationToolbarTooltipButton,
} from './chat/ConversationToolbar';
import { ReticulumAttachControl } from './chat/ReticulumAttachControl';
import { ScheduledSendDialog } from './chat/ScheduledSendDialog';
import { WeatherFilterSettings } from './chat/WeatherFilterSettings';
import { WordFilterSettings } from './chat/WordFilterSettings';
import { WrappingChannelList } from './chat/WrappingChannelList';
import { ChatComposer, type ChatComposerSendOpts } from './ChatComposer';
import { ChatDmPaperShareControl, ChatPaperScanControl } from './ChatDmPaperControls';
import { ChatPayloadText } from './ChatPayloadText';
import { ChatRfHopLabel } from './ChatRfHopLabel';
import { ConfirmModal } from './ConfirmModal';
import { MecpComposeModal } from './mecp/MecpComposeModal';
import { mecpChatBubbleToneClasses, MecpSeverityBadge } from './mecp/MecpSeverityBadge';
import { MecpUnreadIcon, useMecpUnreadLabel } from './mecp/MecpUnreadIcon';
import MeshComGrcChatManager from './MeshComGrcChatManager';
import MeshcoreChatChannelManager from './MeshcoreChatChannelManager';
import { MessageStatusBadge } from './MessageStatusBadge';
import { ReachCheckDialog } from './ReachCheckDialog';
import { ReachCheckLine } from './ReachCheckLine';
import { RelayCoverageLine, relayCoverageMessageKey } from './RelayCoverageLine';
import { ChatDmRncpControl } from './remote/ChatDmRncpControl';
import { ChatDmRncpOfferBanner } from './remote/ChatDmRncpOfferBanner';
import { ReticulumDmDestIdentityBar } from './reticulum/ReticulumDmDestIdentityBar';
import { ReticulumGameChallengeButton } from './reticulum/ReticulumGameChallengeButton';
import { useReticulumPeerTransferMenu } from './reticulum/ReticulumPeerTransferMenu';
import { ReticulumVoiceCallButton } from './reticulum/ReticulumVoiceCallButton';
import { ReticulumAttachmentLine } from './ReticulumAttachmentLine';
import {
  ReticulumDmPathActions,
  ReticulumDmPathReachabilityBadge,
} from './ReticulumDmPathReachabilityBadge';
import {
  isReticulumTooLargeForPropagationError,
  ReticulumMessageStatusBadge,
} from './ReticulumMessageStatusBadge';
import { ReticulumProfileIconSlot } from './ReticulumProfileIcon';
import { ReticulumPropagationNotice } from './ReticulumPropagationNotice';
import { ReticulumVoiceMemoLine } from './ReticulumVoiceMemoLine';
import { SarnegDecodeControl } from './sarneg/SarnegDecodeControl';
import { useToast } from './Toast';
import { Button } from './ui/Button';
import { DocsSiteLink } from './ui/DocsSiteLink';
import { CHIP_DRAG_CLASS, chipClass, INPUT_CLASS } from './ui/formClasses';
import { Menu } from './ui/Menu';
import { ScrollStrip } from './ui/ScrollStrip';

function chatPanelIsLinux(): boolean {
  return window.electronAPI.getPlatform() === 'linux';
}

/** Last-read key for the Starred list. Distinct from `ch:` / `dm:` thread watermarks. */
const STARRED_READ_KEY_PREFIX = 'star:';
/** Idle fallback for user scroll intent when a gesture produces no scroll/scrollend event. */
const CHAT_SCROLL_INTENT_IDLE_MS = 500;

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target.tagName === 'INPUT' ||
    target.tagName === 'TEXTAREA' ||
    target.tagName === 'SELECT'
  );
}
const EMPTY_MESHCORE_CHANNEL_SOURCES: readonly MeshcoreChatChannelSource[] = [];
/** Stable Zustand sentinels so parked / non-Reticulum Chat does not subscribe to announce churn. */
const EMPTY_RETICULUM_ACTIVITY_BY_DESTINATION = new Map<string, ReticulumIdentityActivityRow[]>();
const EMPTY_RETICULUM_PEER_APPEARANCES = new Map<string, ReticulumPeerAppearance>();

/** Inline unread count for conversation chips. */
function ChipUnreadBadge({ count }: { count: number }) {
  return (
    <span
      aria-hidden="true"
      data-chip-unread
      className="text-2xs flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-red-600 px-1 leading-none font-semibold text-white"
    >
      {count > 99 ? '99+' : count}
    </span>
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

declare module 'react' {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    interface IntrinsicElements {
      'emoji-picker': React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement>;
    }
  }
}

function DmPeerInfoBar({ dmNode, nowMs, t }: { dmNode: MeshNode; nowMs: number; t: Translate }) {
  const parts: string[] = [];
  if (dmNode.battery > 0) parts.push(t('chatPanel.dmNodeBattery', { pct: dmNode.battery }));
  const rel =
    dmNode.last_heard != null && dmNode.last_heard > 0
      ? formatShortRelativeAgo(nowMs, dmNode.last_heard)
      : null;
  if (rel) parts.push(t('chatPanel.dmNodeLastHeard', { time: rel }));
  if (dmNode.snr !== 0) parts.push(t('chatPanel.dmNodeSignal', { snr: dmNode.snr }));
  if (dmNode.hops_away != null && dmNode.hops_away > 0) {
    parts.push(t('chatPanel.dmNodeHops', { count: dmNode.hops_away }));
  }
  if (parts.length === 0) return null;
  return (
    <div
      className={`${RETICULUM_DM_HEADER_STATUS_CLASS} text-ink-400`}
      role="status"
      aria-label={t('chatPanel.dmPeerInfoAria')}
    >
      {parts.join(' · ')}
    </div>
  );
}

function OutboxBubble({
  row,
  onRetry,
  onCancel,
  onEditScheduled,
}: {
  row: OutboxEntry;
  onRetry: (id: number) => void;
  onCancel: (id: number) => void;
  /** Open the scheduled-send editor for a not-yet-attempted scheduled row. */
  onEditScheduled?: (row: OutboxEntry) => void;
}) {
  const { t } = useTranslation();
  const awaitingAck = useOutboxRowAwaitingAck(row.id);
  const isScheduled = isScheduledOutboxRow(row);
  const announcedStatusRef = useRef<string | null>(null);
  useEffect(() => {
    if (row.status !== 'failed' && row.status !== 'blocked') {
      announcedStatusRef.current = null;
      return;
    }
    if (announcedStatusRef.current === row.status) return;
    announcedStatusRef.current = row.status;
    announcePoliteQueued(
      t(
        row.status === 'blocked'
          ? 'chatPanel.outboxAnnounceBlocked'
          : 'chatPanel.outboxAnnounceFailed',
      ),
    );
  }, [row.status, t]);
  const backingOff =
    !isScheduled && (row.status === 'queued' || row.status === 'failed') && row.nextRetryAt != null;
  const nowMs = useNowMs(backingOff, 1000);
  const scheduledNowMs = useNowMs(isScheduled, 15_000);
  const scheduledLabel =
    isScheduled && row.nextRetryAt != null
      ? scheduledNowMs > 0 && row.nextRetryAt <= scheduledNowMs
        ? t('chatPanel.outboxStatusScheduledDue')
        : t('chatPanel.outboxStatusScheduled', {
            time: new Date(row.nextRetryAt).toLocaleString(),
          })
      : null;
  const statusLabel =
    scheduledLabel ??
    (row.status === 'sending' && awaitingAck
      ? t('chatPanel.outboxStatusAwaitingAck')
      : row.status === 'queued'
        ? t('chatPanel.outboxStatusQueued')
        : row.status === 'sending'
          ? t('chatPanel.outboxStatusSending')
          : row.status === 'blocked'
            ? t('chatPanel.outboxStatusBlocked')
            : t('chatPanel.outboxStatusFailed'));
  const statusColor =
    row.status === 'queued'
      ? 'text-muted'
      : row.status === 'sending'
        ? 'text-muted'
        : row.status === 'blocked'
          ? 'text-orange-400'
          : 'text-red-400';
  const displayError = row.error ? translateChatSendError(t, row.error) : null;
  const isEmergency = isEmergencyOutboxPriority(row);
  const mecpSeverity = isEmergency ? tryParseMecp(row.payload)?.severity : null;
  const emergencyTone =
    mecpSeverity != null
      ? mecpChatBubbleToneClasses(mecpSeverity, true)
      : isEmergency
        ? 'border border-red-500'
        : 'opacity-80';
  return (
    <div className="mb-1 flex justify-end px-4">
      <div className={`bg-ink-700 max-w-[75%] rounded-xl px-3 py-2 ${emergencyTone}`}>
        {isEmergency && (
          <div className="text-label mb-1 flex items-center gap-2">
            {mecpSeverity != null ? (
              <MecpSeverityBadge severity={mecpSeverity} />
            ) : (
              <span className="rounded bg-red-600 px-1.5 py-0.5 font-semibold text-white">
                {t('chatPanel.outboxEmergencyBadge')}
              </span>
            )}
            {row.status !== 'blocked' && (
              <span className="text-ink-300">{t('chatPanel.outboxEmergencyWillSend')}</span>
            )}
          </div>
        )}
        <div className="text-sm text-white">{row.payload}</div>
        <div className={`text-label mt-1 flex items-center gap-2 ${statusColor}`}>
          <span>{statusLabel}</span>
          {isEmergency && row.attemptCount > 0 && (
            <span className="text-ink-300">
              {t('chatPanel.retryOutboxEmergencyAttempt', { count: row.attemptCount })}
            </span>
          )}
          {backingOff && row.nextRetryAt != null && nowMs > 0 && (
            <span className="text-ink-300">
              {t('chatPanel.outboxRetryingIn', {
                time: formatRetryCountdown(row.nextRetryAt, nowMs),
              })}
            </span>
          )}
          {displayError && (
            <span className="text-muted max-w-35 truncate" title={displayError}>
              — {displayError}
            </span>
          )}
          {isScheduled && (
            <>
              <button
                type="button"
                aria-label={t('chatPanel.outboxScheduledEditAria')}
                onClick={() => {
                  onEditScheduled?.(row);
                }}
                className="text-2xs bg-ink-600 hover:bg-ink-500 rounded px-1.5 py-0.5 text-white"
              >
                {t('chatPanel.outboxScheduledEdit')}
              </button>
              <button
                type="button"
                aria-label={t('chatPanel.outboxScheduledSendNowAria')}
                onClick={() => {
                  onRetry(row.id);
                }}
                className="text-2xs bg-ink-600 hover:bg-ink-500 rounded px-1.5 py-0.5 text-white"
              >
                {t('chatPanel.outboxScheduledSendNow')}
              </button>
            </>
          )}
          {(row.status === 'failed' || row.status === 'blocked') && (
            <button
              type="button"
              aria-label={t('chatPanel.retryOutboxMessage')}
              onClick={() => {
                onRetry(row.id);
              }}
              className="text-2xs bg-ink-600 hover:bg-ink-500 rounded px-1.5 py-0.5 text-white"
            >
              {t('chatPanel.retryOutbox')}
            </button>
          )}
          <button
            type="button"
            aria-label={
              isEmergency
                ? t('chatPanel.outboxStopRetryingAria')
                : t('chatPanel.cancelOutboxMessage')
            }
            onClick={() => {
              if (isEmergency && !window.confirm(t('chatPanel.outboxEmergencyCancelConfirm'))) {
                return;
              }
              onCancel(row.id);
            }}
            className="text-2xs bg-ink-600 hover:bg-ink-500 rounded px-1.5 py-0.5 text-white"
          >
            {isEmergency ? t('chatPanel.outboxStopRetrying') : t('common.cancel')}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Countdown + Cancel retry for a failed bubble with a pending automatic resend. */
function AutoResendStatus({ protocol, msg }: { protocol: MeshProtocol; msg: ChatMessage }) {
  const { t } = useTranslation();
  const messageId = autoResendMessageId(msg);
  const entry = useAutoResendStore((s) =>
    messageId != null ? s.entries[autoResendKey(protocol, messageId)] : undefined,
  );
  const nowMs = useNowMs(entry != null, 1000);
  if (!entry || messageId == null) return null;
  return (
    <span className="text-label text-ink-300 flex items-center gap-1" role="status">
      <span>
        {nowMs > 0
          ? t('chatPanel.autoResendPending', {
              attempt: entry.attempt,
              max: REGULAR_MESSAGE_MAX_AUTO_RESENDS,
              time: formatRetryCountdown(entry.nextAt, nowMs),
            })
          : t('chatPanel.autoResendSending', {
              attempt: entry.attempt,
              max: REGULAR_MESSAGE_MAX_AUTO_RESENDS,
            })}
      </span>
      <button
        type="button"
        aria-label={t('chatPanel.cancelAutoResendAria')}
        onClick={(e) => {
          e.stopPropagation();
          cancelAutoResend(protocol, messageId);
        }}
        className="text-2xs bg-ink-600 hover:bg-ink-500 rounded px-1.5 py-0.5 text-white"
      >
        {t('chatPanel.cancelAutoResend')}
      </button>
    </span>
  );
}

function TransportBadge({
  via,
  protocol,
}: {
  via: NonNullable<ChatMessage['receivedVia']>;
  protocol?: string;
}) {
  const { t } = useTranslation();
  const rfLabel = t('chatPanel.receivedViaRf');
  const gatewayLabel = t('chatPanel.receivedViaGateway');
  const mqttLabel = t('chatPanel.receivedViaMqtt');
  const tcpLabel = t('chatPanel.receivedViaTcp');
  const networkLabel = t('chatPanel.receivedViaNetwork');
  const bleLabel = t('chatPanel.receivedViaBle');
  const rfIcon = (
    <span role="img" title={rfLabel} aria-label={rfLabel}>
      <MeshtasticRfPathIcon />
    </span>
  );
  const mqttIcon = (
    <span role="img" title={mqttLabel} aria-label={mqttLabel}>
      <MeshtasticMqttPathIcon />
    </span>
  );

  // MeshCom: RF vs gateway as text labels (not Meshtastic Wifi/Globe icons).
  if (protocol === 'meshcom') {
    const badge = meshcomTransportBadgeText(via);
    const label = badge === 'GW' ? gatewayLabel : rfLabel;
    return (
      <span className="text-2xs text-sky-400" title={label} aria-label={label}>
        {badge}
      </span>
    );
  }

  // Reticulum: explicit atom / multi-egress text labels (never Meshtastic RF+MQTT "both").
  if (protocol === 'reticulum' && via !== 'mqtt' && via !== 'both') {
    if (via === 'paper') {
      const paperLabel = t('chatPanel.reticulumSendPaper');
      return (
        <span className="text-2xs text-sky-400" title={paperLabel} aria-label={paperLabel}>
          {paperLabel}
        </span>
      );
    }
    const viasLabel = formatReticulumViaBadgeLabel(via);
    const atoms = parseReticulumViaAtoms(via);
    const label =
      atoms.length > 1
        ? t('chatPanel.receivedViaMultiple', { vias: viasLabel })
        : atoms[0] === 'rf'
          ? rfLabel
          : atoms[0] === 'ble'
            ? bleLabel
            : atoms[0] === 'tcp'
              ? tcpLabel
              : networkLabel;
    return (
      <span className="text-2xs text-sky-400" title={label} aria-label={label}>
        {viasLabel}
      </span>
    );
  }

  if (via === 'both') {
    const bothLabel = t('chatPanel.receivedViaRfAndMqtt');
    return <MeshtasticHybridPathIcons title={bothLabel} ariaLabel={bothLabel} />;
  }
  if (via === 'ble') {
    return (
      <span className="text-2xs text-sky-400" title={bleLabel} aria-label={bleLabel}>
        BLE
      </span>
    );
  }
  if (via === 'tcp') {
    return (
      <span className="text-2xs text-sky-400" title={tcpLabel} aria-label={tcpLabel}>
        TCP
      </span>
    );
  }
  if (via === 'network') {
    return (
      <span role="img" title={networkLabel} aria-label={networkLabel}>
        <MeshtasticMqttPathIcon />
      </span>
    );
  }
  return via === 'rf' ? rfIcon : mqttIcon;
}

function StoreForwardBadge() {
  const { t } = useTranslation();
  const trigger = useIconTrigger();
  const label = t('chatPanel.receivedViaStoreForward');
  return (
    <span role="img" title={label} aria-label={label}>
      <Archive aria-hidden className="h-3 w-3 text-orange-400" trigger={trigger} size={12} />
    </span>
  );
}

function MeshBeaconBadge({ meta, isOwn }: { meta: MeshBeaconMessageMeta; isOwn: boolean }) {
  const { t } = useTranslation();
  const trigger = useIconTrigger();
  const own = isOwn || meta.source === 'own-text';
  const label = own ? t('chatPanel.meshBeaconOwnBadge') : t('chatPanel.meshBeaconBadge');
  const title = own
    ? meta.ownBroadcastIntervalSecs != null
      ? t('chatPanel.meshBeaconOwnTooltipInterval', { seconds: meta.ownBroadcastIntervalSecs })
      : t('chatPanel.meshBeaconOwnTooltip')
    : t('chatPanel.meshBeaconTooltip');
  return (
    <span
      role="img"
      className="text-2xs inline-flex shrink-0 items-center gap-1 font-medium text-orange-300"
      title={title}
      aria-label={title}
    >
      <Radar aria-hidden className="h-3 w-3" trigger={trigger} size={12} />
      <span aria-hidden="true">{label}</span>
    </span>
  );
}

function MeshBeaconDetails({ meta }: { meta: MeshBeaconMessageMeta }) {
  const { t } = useTranslation();
  const parts: string[] = [];
  if (meta.offerChannelName) {
    parts.push(t('chatPanel.meshBeaconOfferChannel', { name: meta.offerChannelName }));
  }
  if (meta.offerRegion != null) {
    parts.push(
      t('chatPanel.meshBeaconOfferRegion', {
        region: meshtasticRegionLabel(meta.offerRegion, t),
      }),
    );
  }
  if (meta.offerPreset != null) {
    parts.push(
      t('chatPanel.meshBeaconOfferPreset', {
        preset: meshtasticModemPresetLabel(meta.offerPreset, t),
      }),
    );
  }
  if (meta.offerFrequencySlot != null) {
    parts.push(t('chatPanel.meshBeaconOfferSlot', { slot: meta.offerFrequencySlot }));
  }
  if (parts.length === 0) return null;
  return <div className="text-muted text-2xs mt-1">{parts.join(' · ')}</div>;
}

/** Format a date for day separators */
function formatDayLabel(ts: number, t: Translate): string {
  const date = new Date(ts);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const msgDay = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const diff = today.getTime() - msgDay.getTime();
  if (diff === 0) return t('chatPanel.dayToday');
  if (diff === 86_400_000) return t('chatPanel.dayYesterday');
  return formatIsoDate(date);
}
function UnreadDivider() {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-3 py-2">
      <div className="flex-1 border-t border-red-500/50" />
      <span className="text-2xs shrink-0 rounded-full border border-red-500/30 bg-red-500/10 px-2.5 py-0.5 font-semibold text-red-400">
        {t('chatPanel.newMessagesDivider')}
      </span>
      <div className="flex-1 border-t border-red-500/50" />
    </div>
  );
}

function withoutDmNode(source: Record<number, number>, nodeNum: number): Record<number, number> {
  return Object.fromEntries(Object.entries(source).filter(([key]) => Number(key) !== nodeNum));
}

/** True when the user closed a DM tab and no new messages arrived since dismiss. */
function isDismissedDmConversation(
  nodeNum: number,
  dismissedDmTabs: Record<number, number>,
  inferredDmTabs: ReadonlyMap<number, number>,
): boolean {
  const dismissedCount = dismissedDmTabs[nodeNum] ?? 0;
  const dmCount = inferredDmTabs.get(nodeNum) ?? 0;
  return dmCount > 0 && dismissedCount >= dmCount;
}

function mergeReadWatermarks(
  prev: Record<string, number>,
  watermarks: Iterable<readonly [string, number]>,
): Record<string, number> {
  let next = prev;
  for (const [key, value] of watermarks) {
    if (value <= 0) continue;
    if ((next[key] ?? 0) >= value) continue;
    if (next === prev) next = { ...prev };
    next[key] = value;
  }
  return next;
}

export interface ChatPanelProps {
  messages: ChatMessage[];
  /** Resolve extra per-message RF measurements from local packet captures, on demand. */
  getReceptionStats?: (message: ChatMessage) => MessageReceptionStats | undefined;
  /** Find the relay route of a received message in local packet captures, on hover. */
  getMessageRoute?: (message: ChatMessage) => ChatMessageRouteLookup | undefined;
  /** Open the Map with a captured message route (sender → relays → this radio). */
  onShowMessageRouteOnMap?: (route: ChatMessageRouteMapView) => void;
  /** Live message list for unread badges when `messages` is frozen (leaving Chat tab). */
  messagesForUnread?: ChatMessage[];
  channels: { index: number; name: string }[];
  /** Current retained channel identity keys by slot (unfiltered; menu lookup after hiding beacons). */
  channelKeyByIndex?: Readonly<Record<number, string>>;
  /** Meshtastic channel security inputs keyed by channel index (PSK / location / MQTT). */
  channelSecurityByIndex?: ReadonlyMap<
    number,
    { psk: Uint8Array; uplinkEnabled: boolean; positionPrecision: number }
  >;
  /** Full MeshCore channel list with PSK metadata for unread filtering (display uses `channels`). */
  meshcoreChannelSources?: readonly MeshcoreChatChannelSource[];
  /** MeshCore: save a channel on the connected companion radio. */
  onSetMeshcoreChannel?: (index: number, name: string, secret: Uint8Array) => Promise<void>;
  /** MeshCore: remove a channel from the connected companion radio (chat asks first). */
  onDeleteMeshcoreChannel?: (index: number) => Promise<void>;
  /** MeshCom: device listen-filter GRC ids (for join dialog booking). */
  meshcomGrcListenIds?: readonly number[];
  /** MeshCom: Serial/BLE can apply `--setgrc`. */
  meshcomGrcCanApplyToDevice?: boolean;
  /** MeshCom: book GRC ids on the node via `--setgrc`. */
  onMeshcomBookGrc?: (ids: readonly number[]) => Promise<void>;
  /**
   * MeshCom: hide a GRC pill and unbook from the node listen filter when possible.
   * `radioNodeId` is the radio identity snapshotted when the confirm dialog opened.
   */
  onRemoveMeshcomGrc?: (id: number, radioNodeId: number) => Promise<void>;
  /** MeshCore: import a scanned contact QR from the channel manager. */
  onImportContactFromQr?: (text: string) => Promise<MeshcoreQrImportResult>;
  /** Clear one channel's saved messages (chat asks first). `channelKey` is snapshotted at dialog open. */
  onClearChannelMessages?: (
    index: number,
    radioNodeId: number,
    channelKey?: string,
  ) => Promise<void>;
  /** Clear one DM conversation's saved messages (chat asks for confirmation first). */
  onClearDmMessages?: (peerNodeId: number) => Promise<void> | void;
  /** MeshCore: companion radio is unavailable for channel writes. */
  meshcoreChannelManagementDisabled?: boolean;
  myNodeNum: number;
  ownNodeIds?: number[];
  onSend: (
    text: string,
    channel: number,
    destination?: number,
    replyRef?: number | string,
  ) => string | null | undefined | Promise<string | null | undefined>;
  /** Block composer submits while a protocol switch has not committed. The draft stays. */
  composerDisabled?: boolean;
  /**
   * Radio is connected but the live channel dump has not arrived. Keep restored chips
   * visible; channel send/react/resend stay off until the dump lands.
   */
  channelSendBlockedUntilDump?: boolean;
  onReact: (glyph: string, replyId: number, channel: number) => Promise<void>;
  onResend: (msg: ChatMessage) => void;
  /** MeshCore: stop waiting for a DM ACK and mark the send failed (cancels in-flight UI retry wait). */
  onCancelPendingDmAck?: (packetId: number) => boolean;
  onNodeClick: (nodeNum: number) => void;
  /** MeshCore: starred room BBS posts open the Rooms panel for that server. */
  onOpenRoom?: (nodeId: number) => void;
  /** Reticulum: open peer detail by destination hash (Peers-panel path). */
  onPeerClick?: (destinationHash: string) => void;
  isConnected: boolean;
  isMqttOnly?: boolean;
  connectionType?: ConnectionType | null;
  nodes: Map<number, MeshNode>;
  initialDmTarget?: number | null;
  onDmTargetConsumed?: () => void;
  /** Open this channel (launcher, notifications), then call `onChannelTargetConsumed`. */
  initialChannelTarget?: number | null;
  onChannelTargetConsumed?: () => void;
  /** Global search (or similar): scroll to and flash a message after the conversation opens. */
  initialMessageFocus?: PendingMessageFocus | null;
  onMessageFocusConsumed?: () => void;
  /** Open the cross-conversation FTS dialog (Ctrl/Cmd+Shift+F). */
  onOpenGlobalMessageSearch?: () => void;
  isActive?: boolean;
  /** When `meshcore`, show full names, hide redundant RF-only transport badge. */
  protocol?: MeshProtocol;
  /** Identity bucket used for in-memory relay coverage lookup (matches runtime writers). */
  identityId?: IdentityId | null;
  /** Ref for scroll-to-top (Chat has its own Top button positioned inside the message list). */
  scrollToTopRef?: React.RefObject<(() => void) | null>;
  /**
   * Main app scrollport (e.g. App `mainViewportRef`). When the message list does not
   * overflow its own `overflow-y-auto` box, chat still scrolls inside this root; we use
   * it to measure whether the user has scrolled away from the latest messages.
   */
  outerScrollMetricsRootRef?: React.RefObject<HTMLElement | null>;
  compactMode?: boolean;
  /** Keep the per-message action bar (copy/reply/react/etc.) visible instead of hover/focus-only. */
  alwaysShowMessageActions?: boolean;
  /** Meshtastic RF: request Store & Forward chat history from the router. */
  onFetchStoreForwardHistory?: () => Promise<RequestStoreForwardHistoryResult>;
  /**
   * MeshCore companion: show the Reach check toolbar button (needs `meshcoreChannelSources` and
   * `onSetMeshcoreChannel`). MeshCore only: the health-check observers are MeshCore MQTT feeds.
   */
  reachCheckAvailable?: boolean;
  /** Reticulum LXMF: DM-only chat (no channel pills). */
  dmOnlyChat?: boolean;
  /** Reticulum LXMF delivery status badge on outbound/inbound messages. */
  showLxmfDeliveryStatus?: boolean;
  /** Read-only historic LXMF `[file:…]` labels in message bubbles. */
  showLxmfAttachmentLine?: boolean;
  /** Composer single-message payload limit override (LXMF). */
  composerPayloadLimit?: number;
  /** Use LXMF message hash for threaded replies (ratspeak.chat.v2). */
  lxmfReplyHashReplies?: boolean;
  /** Reticulum: open Network tab propagation settings. */
  onOpenPropagationSettings?: () => void;
  /** Reticulum: stack is configured and sidecar is live. */
  reticulumStackLive?: boolean;
  /** Reticulum: rncp file transfer available — shows the DM header "Send file" control. */
  hasRncpTransfer?: boolean;
  /** Reticulum: LXST voice Call control in the DM header. */
  hasLxstVoice?: boolean;
  /** Reticulum: LXMF voice memo mic button in composer + playback line in chat. */
  hasReticulumVoiceMemo?: boolean;
  /** Reticulum: LXMF file / photo Attach control in the DM composer (not rncp). */
  hasReticulumFileAttachments?: boolean;
  /** Called when the user presses the mic button (destination = active DM node). */
  onVoiceMemo?: (destination: number) => void;
  /** Reticulum: LRGP games Challenge control in the DM header. */
  hasLrgpGames?: boolean;
  /** Reticulum: LXMF paper Share as paper / Scan paper controls. */
  hasLxmfPaper?: boolean;
  /** MeshCore: radio-wide flood scope to restore after a per-message override. */
  meshcoreFloodScopeHashtag?: string;
  /** MeshCore: user-managed flood-scope quick-picks for the composer menu. */
  meshcoreFloodScopePresets?: string[];
  /** MeshCore: remember a hashtag after a successful scoped send. */
  onRememberMeshcoreFloodScopePreset?: (hashtag: string) => void;
  /** MeshCore: apply flood scope on the connected radio. */
  applyMeshcoreFloodScopeHashtag?: (hashtag: string) => Promise<void>;
  /** Resolve GPS/static position for one-click location share. */
  resolveShareLocation?: () => Promise<{ lat: number; lon: number } | null>;
  /** Licensed amateur mode — hard-disables SARNEG compose/decode. */
  sarnegLicensedBlocked?: boolean;
  /**
   * Meshtastic: dual-send Waypoint after location text (gated by app setting).
   * Channel index is passed so the pin matches the chat view.
   */
  onSendLocationWaypoint?: (lat: number, lon: number, channel: number) => Promise<void>;
  /** Pop-out control rendered beside the docs link. */
  windowActions?: ReactNode;
}

/** Protocol chat UI: conversation switcher, message stream, composer, and outbox. */
function ChatPanel({
  messages,
  getReceptionStats,
  getMessageRoute,
  onShowMessageRouteOnMap,
  messagesForUnread,
  channels,
  channelKeyByIndex,
  channelSecurityByIndex,
  meshcoreChannelSources,
  onSetMeshcoreChannel,
  onDeleteMeshcoreChannel,
  meshcomGrcListenIds,
  meshcomGrcCanApplyToDevice = false,
  onMeshcomBookGrc,
  onRemoveMeshcomGrc,
  onImportContactFromQr,
  onClearChannelMessages,
  onClearDmMessages,
  meshcoreChannelManagementDisabled = false,
  myNodeNum,
  ownNodeIds,
  onSend,
  composerDisabled = false,
  channelSendBlockedUntilDump = false,
  onReact,
  onResend,
  onCancelPendingDmAck,
  onNodeClick,
  onOpenRoom,
  onPeerClick,
  isConnected,
  isMqttOnly,
  connectionType,
  nodes,
  initialDmTarget,
  onDmTargetConsumed,
  initialChannelTarget,
  onChannelTargetConsumed,
  initialMessageFocus,
  onMessageFocusConsumed,
  onOpenGlobalMessageSearch,
  isActive = true,
  protocol = 'meshtastic',
  identityId = null,
  scrollToTopRef,
  outerScrollMetricsRootRef,
  compactMode = false,
  alwaysShowMessageActions = false,
  onFetchStoreForwardHistory,
  reachCheckAvailable = false,
  dmOnlyChat = false,
  showLxmfDeliveryStatus = false,
  showLxmfAttachmentLine = false,
  composerPayloadLimit,
  lxmfReplyHashReplies = false,
  meshcoreFloodScopeHashtag = '',
  meshcoreFloodScopePresets = [],
  onRememberMeshcoreFloodScopePreset,
  applyMeshcoreFloodScopeHashtag,
  onOpenPropagationSettings,
  reticulumStackLive = false,
  hasRncpTransfer = false,
  hasLxstVoice = false,
  hasReticulumVoiceMemo = false,
  hasReticulumFileAttachments = false,
  onVoiceMemo,
  hasLrgpGames = false,
  hasLxmfPaper = false,
  resolveShareLocation,
  onSendLocationWaypoint,
  sarnegLicensedBlocked = false,
  windowActions,
}: ChatPanelProps) {
  const { t, i18n } = useTranslation();
  const capabilities = useRadioProvider(protocol);
  useEffect(() => {
    recordRendererChatRender();
  });
  const use24HourTime = useTimeFormatStore((s) => s.use24HourTime);
  const parentIconTrigger = useParentIconTrigger();
  const { addToast } = useToast();
  const ownNodeIdSet = useMemo(() => {
    const base = ownNodeIds != null && ownNodeIds.length > 0 ? ownNodeIds : [myNodeNum];
    const ids = base.filter((id) => id > 0);
    if (protocol === 'reticulum') {
      return new Set(ids.map((id) => normalizeReticulumNodeId(id)));
    }
    return new Set(ids);
  }, [myNodeNum, ownNodeIds, protocol]);

  const isOwnNode = useCallback(
    (nodeId: number) => {
      if (protocol === 'reticulum') {
        return ownNodeIdSet.has(normalizeReticulumNodeId(nodeId));
      }
      return ownNodeIdSet.has(nodeId);
    },
    [ownNodeIdSet, protocol],
  );

  const meshcoreExcludeDmPeer = useMemo((): ChatUnreadDmOptions['excludeDmPeer'] | undefined => {
    if (protocol !== 'meshcore') return undefined;
    return (peer: number) => {
      const node = nodes.get(peer);
      return isMeshcoreDmExcludedHwModel(node?.hw_model) || isMeshcoreLocalTerminalNode(node);
    };
  }, [nodes, protocol]);

  const chatUnreadDmOptions = useMemo(
    (): ChatUnreadDmOptions | undefined =>
      meshcoreExcludeDmPeer ? { excludeDmPeer: meshcoreExcludeDmPeer } : undefined,
    [meshcoreExcludeDmPeer],
  );

  const composerSelfDisplayName = useMemo(() => {
    if (protocol !== 'meshcore') return undefined;
    return nodeDisplayName(nodes.get(myNodeNum), protocol) || undefined;
  }, [protocol, nodes, myNodeNum]);

  /** DM peer for a message, excluding broadcast and non-DM traffic. */
  const resolveDmPeer = useCallback(
    (msg: ChatMessage): number | undefined =>
      resolveChatDmPeer(msg, ownNodeIdSet, protocol, chatUnreadDmOptions),
    [chatUnreadDmOptions, ownNodeIdSet, protocol],
  );

  /** Stable callback so memoized message payload rows skip re-rendering while scrolling. */
  const hasContactTupleCards = capabilities.hasContactTupleCards;
  const addContactCardFromTuple = useMemo<
    ((tuple: MeshcoreContactTuple) => Promise<boolean>) | undefined
  >(() => {
    if (!hasContactTupleCards || !onImportContactFromQr) return undefined;
    return async (tuple: MeshcoreContactTuple) =>
      (await onImportContactFromQr(contactTupleImportUri(tuple))).ok;
  }, [hasContactTupleCards, onImportContactFromQr]);

  const openSarnegSettings = useCallback(() => {
    requestOpenSetting({ slot: 'App', id: 'app.sarneg.word' });
  }, []);

  const scrollToTop = useCallback(() => {
    scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  useImperativeHandle(scrollToTopRef, () => scrollToTop, [scrollToTop]);
  const defaultChannelIndex = channels.length > 0 ? channels[0].index : 0;
  const [channel, setChannel] = useState(() => {
    const persisted = myNodeNum > 0 ? loadActiveChannelInitial(protocol, myNodeNum) : null;
    if (persisted != null && channels.some((c) => c.index === persisted)) return persisted;
    return defaultChannelIndex;
  });
  // Live selection for post-await remove fallback — do not use the closed-over `channel`.
  const channelRef = useRef(channel);
  channelRef.current = channel;
  useEffect(() => {
    if (channels.length > 0 && !channels.some((c) => c.index === channel)) {
      setChannel(defaultChannelIndex);
    }
  }, [channels, channel, defaultChannelIndex]);
  /**
   * ChatPanel mounts once per protocol tab and often before the radio finishes
   * connecting, so `myNodeNum` can still be 0 (no restore attempted) at the lazy
   * initializer above. Re-attempt the restore once a real node number is known —
   * covers both "connected after mount" and "switched to a different node while
   * this panel stayed mounted". Scoped by protocol + node (not node alone): a
   * protocol switch remounts ChatPanel (App.tsx keys it on protocol) so this is
   * belt-and-suspenders, but costs nothing.
   */
  const channelRestoreScopeKey = myNodeNum > 0 ? `${protocol}:${myNodeNum}` : null;
  const chatOrderScope = channelRestoreScopeKey;
  const chatOrderMigratedForRef = useRef<string | null>(null);
  if (myNodeNum > 0 && chatOrderMigratedForRef.current !== chatOrderScope) {
    migrateLegacyChatOrderScope(protocol, String(myNodeNum));
    chatOrderMigratedForRef.current = chatOrderScope;
  }
  interface ChannelRestoreState {
    scope: string | null;
    resolved: boolean;
    indexSignature: string | null;
    /**
     * Whether this scope was ever entered from a genuinely *different* prior
     * scope — captured once when a scope is first seen and carried forward
     * unchanged through every later re-check of that same scope (recomputing
     * "did the scope just change" fresh on each pending retry reads false
     * once we've already been pending on it for a tick, which is exactly
     * when the leak-prevention reset below is needed most: the moment
     * restoration gives up on a stale value, `channel` can still be the
     * *previous* scope's leftover selection).
     */
    arrivedFromDifferentScope: boolean;
  }
  /**
   * `resolved: false` means restoration for `scope` hasn't been settled yet —
   * either a saved value exists for it but the current `channels` list hasn't
   * confirmed it (e.g. still showing a *previous* node's stale, carried-forward
   * list — see useMeshtasticRuntime's lastKnownChannelsRef), or `myNodeNum` is
   * still 0. Saving is suppressed the whole time a scope is unresolved: a saved
   * value not yet found in a stale list is NOT the same as "no saved value" —
   * treating them the same let a real save get clobbered by the default the
   * moment a different node's carried-forward list didn't happen to contain it.
   * `indexSignature` is the set of indices `channels` had on the last pending
   * check for this scope, used only to detect the list has *stopped* changing
   * (see below) — never to decide whether the saved value matches.
   *
   * The initial value mirrors the `channel` lazy initializer above rather than
   * assuming "resolved" outright: if `myNodeNum` is already known at mount but
   * `channels` hasn't arrived yet (a normal race — they come from separate
   * packets), a saved value can't be found on that first render either, and
   * marking it resolved unconditionally would permanently skip ever retrying
   * once the real list arrives with the match.
   *
   * Computed via an "initialized" guard rather than directly as `useRef`'s
   * argument — that argument is evaluated on every render even though only
   * the first one is ever used, and ChatPanel re-renders often (every
   * message, every scroll update), which would repeat the localStorage read
   * below on every one of those renders for no reason.
   */
  const channelRestoreInitializedRef = useRef(false);
  const channelRestoreRef = useRef<ChannelRestoreState>({
    scope: null,
    resolved: true,
    indexSignature: null,
    arrivedFromDifferentScope: false,
  });
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  if (!channelRestoreInitializedRef.current) {
    channelRestoreInitializedRef.current = true;
    if (channelRestoreScopeKey != null) {
      const persisted = loadActiveChannelInitial(protocol, myNodeNum);
      channelRestoreRef.current =
        persisted == null || channels.some((c) => c.index === persisted)
          ? {
              scope: channelRestoreScopeKey,
              resolved: true,
              indexSignature: null,
              arrivedFromDifferentScope: false,
            }
          : // `indexSignature: null` (not the real, computed signature) —
            // otherwise the very first restore-effect run right after mount
            // would compare against this same unchanged snapshot, see a
            // "match" on indexSignature alone, and give up immediately
            // before `channels` ever gets a chance to actually update.
            // Stability can only be concluded by comparing two *effect*
            // observations, never the initializer's own snapshot against
            // itself.
            {
              scope: channelRestoreScopeKey,
              resolved: false,
              indexSignature: null,
              arrivedFromDifferentScope: false,
            };
    }
  }
  /** True for the one save-effect run right after a restore/reset-triggered setChannel,
   * so that run doesn't persist the pre-transition value it hasn't caught up to yet. */
  const skipNextChannelSaveRef = useRef(false);
  useEffect(() => {
    if (channelRestoreScopeKey == null) return;
    const prior = channelRestoreRef.current;
    if (prior.scope === channelRestoreScopeKey && prior.resolved) return; // already settled
    const arrivedFromDifferentScope =
      prior.scope === channelRestoreScopeKey
        ? prior.arrivedFromDifferentScope
        : prior.scope !== null;

    const persisted = loadActiveChannelInitial(protocol, myNodeNum);
    if (persisted != null && channels.some((c) => c.index === persisted)) {
      channelRestoreRef.current = {
        scope: channelRestoreScopeKey,
        resolved: true,
        indexSignature: null,
        arrivedFromDifferentScope,
      };
      if (persisted !== channel) {
        skipNextChannelSaveRef.current = true;
        setChannel(persisted);
      }
      return;
    }
    if (persisted != null) {
      // A value IS saved for this scope, but `channels` doesn't contain it.
      // Could mean the list hasn't finished arriving yet (stay pending, keep
      // saving suppressed, re-check next `channels` change) — OR the channel
      // was genuinely removed from this node's config since it was saved, in
      // which case the list will stop changing and we must NOT wait forever:
      // that would silently disable saving *any* future selection for this
      // node for the rest of the session. Give up once the set of available
      // indices is identical to the last pending check (content-stable, not
      // just a new array reference).
      const indexSignature = channels.map((c) => c.index).join(',');
      if (prior.scope === channelRestoreScopeKey && prior.indexSignature === indexSignature) {
        channelRestoreRef.current = {
          scope: channelRestoreScopeKey,
          resolved: true,
          indexSignature: null,
          arrivedFromDifferentScope,
        };
        // Fall through to the "nothing to restore" handling below — same
        // outcome as if nothing had ever been saved for this scope.
      } else {
        channelRestoreRef.current = {
          scope: channelRestoreScopeKey,
          resolved: false,
          indexSignature,
          arrivedFromDifferentScope,
        };
        return;
      }
    } else {
      channelRestoreRef.current = {
        scope: channelRestoreScopeKey,
        resolved: true,
        indexSignature: null,
        arrivedFromDifferentScope,
      };
    }
    // Nothing to restore (never saved, or saved but genuinely gone). If this
    // scope was ever arrived at from a *different* scope, `channel` may still
    // hold that other scope's index and `channels` may still be showing its
    // stale, carried-forward list — don't let that leak into this scope's
    // saved preference. Force back to the default explicitly; the
    // pre-existing clamp effect above can't catch this because the stale
    // index is still "valid" against the stale list.
    if (arrivedFromDifferentScope && defaultChannelIndex !== channel) {
      skipNextChannelSaveRef.current = true;
      setChannel(defaultChannelIndex);
    }
  }, [protocol, myNodeNum, channelRestoreScopeKey, channels, channel, defaultChannelIndex]);
  useEffect(() => {
    if (channelRestoreScopeKey == null) return;
    const status = channelRestoreRef.current;
    if (status.scope !== channelRestoreScopeKey || !status.resolved) return; // still pending
    if (skipNextChannelSaveRef.current) {
      skipNextChannelSaveRef.current = false;
      return;
    }
    // Only persist a selection the current channel list actually has — never a
    // momentarily-invalid index from a channel list that just shrank (the clamp
    // effect above will correct `channel` next render; this run simply skips).
    if (!channels.some((c) => c.index === channel)) return;
    saveActiveChannel(protocol, myNodeNum, channel);
  }, [protocol, myNodeNum, channelRestoreScopeKey, channel, channels]);
  /**
   * Deliberate, user-initiated channel selection. Immediately marks this
   * scope's restore as resolved — a race otherwise exists where a restore is
   * still pending (waiting for a saved value to show up in `channels`) when
   * the user manually picks a *different* channel; if the saved value later
   * matches, the pending restore would fire and silently overwrite the user's
   * manual pick. A deliberate selection always wins and unblocks saving.
   */
  const selectChannel = useCallback(
    (index: number, opts?: { focusComposer?: boolean }) => {
      if (channelRestoreScopeKey != null) {
        channelRestoreRef.current = {
          scope: channelRestoreScopeKey,
          resolved: true,
          indexSignature: null,
          arrivedFromDifferentScope: false,
        };
      }
      setChannel(index);
      // Channel pills / switcher keep focus after click; move caret into the composer.
      // Add-channel dialogs manage their own focus (keep-open re-entry) — skip the steal.
      if (opts?.focusComposer === false) return;
      queueMicrotask(() => {
        composerInputRef.current?.focus();
      });
    },
    [channelRestoreScopeKey],
  );

  const meshBeaconHiddenChannels = useMeshBeaconStore((s) => s.hiddenChannels);
  // MeshCore channels can be removed from chat: right-click a channel chip (or the menu key or
  // Shift+F10 on it), or the x beside it in the + dialog. Public, in slot 0, is never offered.
  const channelMenuAnchorRef = useRef<HTMLElement | null>(null);
  const [channelMenu, setChannelMenu] = useState<{
    index: number;
    name: string;
    nodeNum: number;
    meshBeaconToken: string;
  } | null>(null);
  // The confirm records which radio listed the channel (nodeNum), since the delete goes by slot.
  const [channelToRemove, setChannelToRemove] = useState<{
    index: number;
    name: string;
    nodeNum: number;
  } | null>(null);
  const [removingChannel, setRemovingChannel] = useState(false);
  const canRemoveMeshcoreChannel = (index: number) =>
    onDeleteMeshcoreChannel != null && index !== MESHCORE_PUBLIC_CHANNEL_INDEX;
  const canRemoveMeshcomGrc = (index: number) =>
    protocol === 'meshcom' && onRemoveMeshcomGrc != null && index > 0;
  const canRemoveChannel = (index: number) =>
    canRemoveMeshcoreChannel(index) || canRemoveMeshcomGrc(index);
  // Clearing messages works on every channel, Public included: the channel itself stays.
  const hasChannelMenu = (index: number) =>
    canRemoveChannel(index) || onClearChannelMessages != null || protocol === 'meshtastic';
  const [channelToClear, setChannelToClear] = useState<{
    index: number;
    name: string;
    nodeNum: number;
    channelKey: string | null;
  } | null>(null);
  const [clearingChannel, setClearingChannel] = useState(false);
  const clearChannelMessages = async (target: {
    index: number;
    name: string;
    nodeNum: number;
    channelKey: string | null;
  }) => {
    if (!onClearChannelMessages) return;
    // The delete goes by slot on whichever radio is connected now. If another radio connected
    // while the dialog was open, its slot is not the channel the user saw: clear nothing.
    if (target.nodeNum !== myNodeNum) {
      setChannelToClear(null);
      addToast(t('chatPanel.clearChannelMessagesRadioChanged', { name: target.name }), 'warning');
      return;
    }
    // Same radio, but its list or secret changed: the slot may hold a different channel.
    const keyChanged = getLiveChannelKey('meshcore', target.index) !== target.channelKey;
    if (
      keyChanged ||
      !channels.some((ch) => ch.index === target.index && ch.name === target.name)
    ) {
      setChannelToClear(null);
      addToast(t('chatPanel.clearChannelMessagesChanged', { name: target.name }), 'warning');
      return;
    }
    setClearingChannel(true);
    try {
      await onClearChannelMessages(target.index, target.nodeNum, target.channelKey ?? undefined);
      setChannelToClear(null);
    } catch (e) {
      console.warn('mcL0386 [ChatPanel] clear channel messages failed ' + errLikeToLogString(e));
      setChannelToClear(null);
      addToast(
        t('chatPanel.clearChannelMessagesFailed', {
          name: target.name,
          message: errLikeToLogString(e),
        }),
        'error',
      );
    } finally {
      setClearingChannel(false);
    }
  };
  const openChannelMenu = (anchor: HTMLElement, target: { index: number; name: string }) => {
    channelMenuAnchorRef.current = anchor;
    // Snapshot the radio with the menu. Clear uses this id, so a reconnect while the menu
    // stays open cannot pair the old channel with the new radio.
    const channelKey =
      getLiveChannelKey('meshtastic', target.index) ??
      channelKeyByIndex?.[target.index] ??
      messages.find((m) => m.channel === target.index && m.channelKey)?.channelKey;
    setChannelMenu({
      index: target.index,
      name: target.name,
      nodeNum: myNodeNum,
      meshBeaconToken: meshBeaconChannelPrefToken(channelKey, target.index),
    });
  };
  const askToRemoveChannel = (target: { index: number; name: string }) => {
    setChannelToRemove({ index: target.index, name: target.name, nodeNum: myNodeNum });
  };
  const removeChannel = async (target: { index: number; name: string; nodeNum: number }) => {
    const removingMeshcom = canRemoveMeshcomGrc(target.index);
    if (removingMeshcom) {
      if (!onRemoveMeshcomGrc) return;
      // Local hide must run even if the radio changed; App compares `nodeNum` before --setgrc.
      setRemovingChannel(true);
      try {
        await onRemoveMeshcomGrc(target.index, target.nodeNum);
        setChannelToRemove(null);
        // Read live selection after await so a newer navigation is not overwritten.
        if (channelRef.current === target.index) {
          const next = channels.find((ch) => ch.index !== target.index);
          if (next) selectChannel(next.index);
        }
      } catch (e) {
        console.warn('mcL0387 [ChatPanel] remove channel failed ' + errLikeToLogString(e));
        setChannelToRemove(null);
        addToast(
          t('meshcom.grc.removeGroupFailed', {
            name: target.name,
            message: errLikeToLogString(e),
          }),
          'error',
        );
      } finally {
        setRemovingChannel(false);
      }
      return;
    }
    if (!onDeleteMeshcoreChannel) return;
    // The delete goes by slot on whichever radio is connected now. If another radio connected
    // while the dialog was open, its slot is not the channel the user saw: remove nothing.
    if (target.nodeNum !== myNodeNum) {
      setChannelToRemove(null);
      addToast(t('chatPanel.removeChannelRadioChanged', { name: target.name }), 'warning');
      return;
    }
    // Same radio, but its list changed (a reconnect): the slot may hold a different channel.
    if (!channels.some((ch) => ch.index === target.index && ch.name === target.name)) {
      setChannelToRemove(null);
      addToast(t('chatPanel.removeChannelChanged', { name: target.name }), 'warning');
      return;
    }
    setRemovingChannel(true);
    try {
      const scopeKey = meshcoreChannelScopeKey(
        identityId ? useIdentityStore.getState().identities[identityId]?.signature : undefined,
        meshcoreChannelSources?.find((ch) => ch.index === target.index),
      );
      await onDeleteMeshcoreChannel(target.index);
      if (scopeKey) clearFloodScopeOverride('meshcore', scopeKey);
      setChannelToRemove(null);
      // Read live selection after await so a newer navigation is not overwritten.
      if (channelRef.current === target.index) {
        const next = channels.find((ch) => ch.index !== target.index);
        if (next) selectChannel(next.index);
      }
    } catch (e) {
      console.warn('mcL0387 [ChatPanel] remove channel failed ' + errLikeToLogString(e));
      setChannelToRemove(null);
      addToast(
        t('chatPanel.removeChannelFailed', {
          name: target.name,
          message: errLikeToLogString(e),
        }),
        'error',
      );
    } finally {
      setRemovingChannel(false);
    }
  };

  const [chatActionError, setChatActionError] = useState<{
    message: string;
    viewKey: string;
  } | null>(null);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const signalReportSendingRef = useRef(false);
  const [signalReportSending, setSignalReportSending] = useState(false);
  const [mecpComposeOpen, setMecpComposeOpen] = useState(false);
  const [mecpComposeMode, setMecpComposeMode] = useState<'request' | 'response'>('request');
  const [mecpComposeSession, setMecpComposeSession] = useState(0);
  const [mecpComposeEnabled, setMecpComposeEnabled] = useState(() => isMecpComposeEnabled());
  const sarnegIncidentAutoDecode = useSarnegIncidentAutoDecode();
  const [mecpLang, setMecpLang] = useState(() =>
    getCachedMecpLanguage(mecpLanguageForAppLocale(i18n.language || 'en')),
  );

  useEffect(() => {
    const sync = () => {
      setMecpComposeEnabled(isMecpComposeEnabled());
    };
    window.addEventListener('mesh-client:appSettings', sync);
    return () => {
      window.removeEventListener('mesh-client:appSettings', sync);
    };
  }, []);

  useEffect(() => {
    if (!mecpComposeEnabled) {
      setMecpComposeOpen(false);
    }
  }, [mecpComposeEnabled]);

  useEffect(() => {
    let cancelled = false;
    void loadMecpLanguage(mecpLanguageForAppLocale(i18n.language || 'en')).then((lang) => {
      if (!cancelled) setMecpLang(lang);
    });
    return () => {
      cancelled = true;
    };
  }, [i18n.language]);
  const [pickerOpenFor, setPickerOpenFor] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [showSearch, setShowSearch] = useState(false);
  const [showWordFilter, setShowWordFilter] = useState(false);
  const wordFilterDetailsRef = useRef<HTMLDetailsElement>(null);
  const [showScrollButton, setShowScrollButton] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  /** Sticky intent: user is reading latest messages and wants auto-follow on new traffic. */
  const isPinnedToBottomRef = useRef(true);
  const savedScrollTopRef = useRef<number | null>(null);
  const savedWasPinnedToBottomRef = useRef(false);
  /** Last visible scrollTop; the hidden panel reports 0 before the tab-return restore reads it. */
  const lastKnownScrollTopRef = useRef(0);
  /** After returning to a thread with unread traffic, require real scroll-to-bottom before auto-read. */
  const autoReadHoldRef = useRef(false);
  /** Mounted/view-switched with an empty async message list; position at unread once it hydrates. */
  const pendingInitialUnreadScrollRef = useRef(false);
  /** Set by wheel/touch/scroll-key input so programmatic scroll events cannot clear the read hold. */
  const userScrollIntentRef = useRef(false);
  const scrollIntentTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearUserScrollIntent = useCallback(() => {
    if (scrollIntentTimeoutRef.current != null) {
      clearTimeout(scrollIntentTimeoutRef.current);
      scrollIntentTimeoutRef.current = null;
    }
    userScrollIntentRef.current = false;
  }, []);
  const markUserScrollIntent = useCallback(() => {
    userScrollIntentRef.current = true;
    if (scrollIntentTimeoutRef.current != null) clearTimeout(scrollIntentTimeoutRef.current);
    scrollIntentTimeoutRef.current = setTimeout(() => {
      scrollIntentTimeoutRef.current = null;
      userScrollIntentRef.current = false;
    }, CHAT_SCROLL_INTENT_IDLE_MS);
  }, []);
  /** Distinguishes a tab return (isActive false→true) from a view switch while already active. */
  const wasActiveRef = useRef(isActive);
  /** Latest isActive for async handlers (e.g. reaction reject after leaving Chat). */
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const reactionPickerRef = useRef<HTMLElement | null>(null);
  const reactionPickerTarget = useRef<{ id: number; channel: number } | null>(null);
  const reactionHiddenInputRef = useRef<HTMLInputElement | null>(null);
  const reactionCapturePendingRef = useRef(false);

  const handleReactRef = useRef<
    | ((
        glyph: string,
        packetId: number,
        msgChannel: number,
        opts?: { keepCaptureFocus?: boolean },
      ) => Promise<void>)
    | null
  >(null);
  const clearReactionCaptureRef = useRef<(opts?: { refocusComposer?: boolean }) => void>(() => {});
  const searchInputRef = useRef<HTMLInputElement>(null);

  const clearReactionCapture = useCallback((opts?: { refocusComposer?: boolean }) => {
    reactionCapturePendingRef.current = false;
    reactionPickerTarget.current = null;
    const el = reactionHiddenInputRef.current;
    if (el) {
      el.value = '';
      el.blur();
      el.setAttribute('aria-hidden', 'true');
    }
    if (opts?.refocusComposer) {
      composerInputRef.current?.focus();
    }
  }, []);
  clearReactionCaptureRef.current = clearReactionCapture;

  const insertCharIntoComposer = useCallback((char: string) => {
    const textarea = composerInputRef.current;
    if (!textarea) return;
    const start = textarea.selectionStart ?? textarea.value.length;
    const end = textarea.selectionEnd ?? textarea.value.length;
    const next = textarea.value.slice(0, start) + char + textarea.value.slice(end);
    applyControlledEditableValue(textarea, next);
    const caret = start + char.length;
    textarea.setSelectionRange(caret, caret);
  }, []);

  const handleHiddenReactionKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLInputElement>) => {
      // OS-specific: hidden reaction input exists only on darwin/win32 (showEmojiPanel)
      if (chatPanelIsLinux()) return;
      if (!reactionCapturePendingRef.current) return;
      if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return;
      if (isReactionPickerEmojiGlyph(e.key)) return;
      e.preventDefault();
      clearReactionCapture({ refocusComposer: true });
      insertCharIntoComposer(e.key);
    },
    [clearReactionCapture, insertCharIntoComposer],
  );

  // Feature: sender filter
  const [filterSender, setFilterSender] = useState<number | null>(null);

  // Feature: jump to date
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [jumpDate, setJumpDate] = useState('');

  const prevMessagesKeysRef = useRef<Map<string, number> | null>(null);
  const wasActiveForNotifRef = useRef(isActive);
  const prevNotifScopeRef = useRef<{ protocol: MeshProtocol; identityId: IdentityId | null }>({
    protocol,
    identityId: identityId ?? null,
  });

  useEffect(() => {
    if (!isActive) return;
    setActiveChatPanelProtocol(protocol, true);
    return () => {
      setActiveChatPanelProtocol(protocol, false);
    };
  }, [isActive, protocol]);

  // Feature: per-conversation mute
  const [mutedViews, setMutedViews] = useConversationMutes(protocol);

  // Feature: per-conversation pin / archive (separate from message starring)
  const conversationPins = useConversationPins(protocol, identityId);
  const [showArchivedConversations, setShowArchivedConversations] = useState(false);

  // Feature: message starring
  // Shared with the Rooms panel and the inbox: every change applies to the stored list.
  const { starred, updateStarred } = useStarredMessages(protocol);
  const starredIdSet = useMemo(() => new Set(starred.map((s) => s.starId)), [starred]);

  // Two-section UI state — load DM tabs from localStorage for restart persistence
  const [viewMode, setViewMode] = useState<'channels' | 'dm' | 'starred' | 'weather'>(() =>
    dmOnlyChat ? 'dm' : 'channels',
  );
  /** Weather view is scoped to the selected channel, so channel tabs stay active in it. */
  const channelViewActive = viewMode === 'channels' || viewMode === 'weather';
  const weatherHideInChannels = useWeatherFilterStore((s) => s.hideInChannels);
  const weatherConfig = useWeatherFilterStore((s) => s.configs[protocol]);
  const botSenders = useBotSendersStore((s) => s.senders[protocol]);
  const setWeatherSenderMarked = useWeatherFilterStore((s) => s.setSenderMarked);
  const [openDmTabs, setOpenDmTabs] = useState<number[]>(() => loadOpenDmTabsInitial(protocol));
  const openDmTabsRef = useRef(openDmTabs);
  const [activeDmNode, setActiveDmNode] = useState<number | null>(() =>
    loadActiveDmInitial(protocol),
  );
  const activeDmNodeRef = useRef(activeDmNode);
  const [dmAddressInput, setDmAddressInput] = useState('');
  const [dmAddressError, setDmAddressError] = useState<string | null>(null);
  const [dismissedDmTabs, setDismissedDmTabs] = useState<Record<number, number>>(() => {
    const raw = localStorage.getItem(dismissedDmTabsStorageKey(protocol));
    const parsed = parseStoredJson<Record<string, number>>(raw, 'ChatPanel dismissedDmTabs');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<number, number> = {};
    for (const [key, value] of Object.entries(parsed)) {
      const node = Number(key);
      if (!Number.isFinite(node) || typeof value !== 'number') continue;
      // Back-compat: older versions stored `Date.now()` here (ms since epoch).
      // We now store an inferred DM message-count. If the value looks like a timestamp,
      // treat it as "dismissed nothing" so conversations can resurface.
      const looksLikeTimestamp = value > 10_000_000_000;
      out[node] = looksLikeTimestamp ? 0 : value;
    }
    return out;
  });
  const dismissedDmTabsRef = useRef(dismissedDmTabs);

  // OS-agnostic; Reticulum-only Chat remap/DM faces. Keep-alive mounts one ChatPanel per
  // visited protocol, so ungated announce subscriptions would re-render every parked panel.
  const reticulumChatLive = protocol === 'reticulum' && isActive;
  const reticulumIdentityActivityByDestination = useReticulumIdentityActivityStore((s) =>
    reticulumChatLive ? s.byDestination : EMPTY_RETICULUM_ACTIVITY_BY_DESTINATION,
  );
  const reticulumPeersRevision = useReticulumPeerStore((s) =>
    reticulumChatLive ? s.peersRevision : 0,
  );
  const reticulumLocalLxmfHash = useReticulumIdentityStore((s) => s.identity?.lxmf_hash);

  // Keep refs aligned with committed state before remap / initialDmTarget effects read them.
  useEffect(() => {
    openDmTabsRef.current = openDmTabs;
  }, [openDmTabs]);
  useEffect(() => {
    activeDmNodeRef.current = activeDmNode;
  }, [activeDmNode]);
  useEffect(() => {
    dismissedDmTabsRef.current = dismissedDmTabs;
  }, [dismissedDmTabs]);

  // Persist openDmTabs to localStorage whenever it changes
  useEffect(() => {
    try {
      localStorage.setItem(openDmTabsStorageKey(protocol), JSON.stringify(openDmTabs));
    } catch (e) {
      console.warn('mcL0388 [ChatPanel] persist openDmTabs failed ' + errLikeToLogString(e));
    }
  }, [openDmTabs, protocol]);

  // Persist last-focused DM so remount/autofocus does not jump to another open tab.
  useEffect(() => {
    saveActiveDm(protocol, activeDmNode);
  }, [activeDmNode, protocol]);

  // Fold telephony (and other remappable) DM tabs onto lxmf.delivery when activity knows it.
  // Also re-run after initialDmTarget / open/active tab state commits.
  useEffect(() => {
    if (protocol !== 'reticulum') return;
    const readyDestination = (nodeId: number) => {
      const destination = remapReticulumChatDmTabNodeId(nodeId);
      if (destination === nodeId || !mutedViews.has(`dm:${nodeId}`)) return destination;
      // A pending mute binding holds only its own conversation; other peers can advance.
      return reticulumLocalLxmfHash &&
        canBindConversationMute(protocol, `dm:${nodeId}`) &&
        canBindConversationMute(protocol, `dm:${destination}`)
        ? destination
        : nodeId;
    };
    const remapped = remapReticulumChatDmTabIds(
      openDmTabsRef.current,
      activeDmNodeRef.current,
      dismissedDmTabsRef.current,
      readyDestination,
    );
    // Closing an empty DM leaves only its mute preference, with no tab/history entry.
    const mutedDmIds = [...mutedViews].flatMap((view) => {
      const match = /^dm:(\d+)$/.exec(view);
      return match ? [Number(match[1])] : [];
    });
    const replacements = [
      ...remapped.replacements,
      ...remapReticulumChatDmTabIds(mutedDmIds, null, {}, readyDestination).replacements,
    ];
    const remappedMutes = remapDmMutedViews(mutedViews, replacements);
    if (!remapped.changed && !remappedMutes.changed) return;
    if (remappedMutes.changed) {
      if (!setMutedViews(remappedMutes.next)) return;
    }
    setOpenDmTabs(remapped.openDmTabs);
    setActiveDmNode(remapped.activeDmNode);
    setDismissedDmTabs(remapped.dismissedDmTabs);
    if (replacements.length === 0) return;

    setPersistedLastRead((prev) => {
      const { next, changed } = remapDmViewKeyedRecord(prev, replacements, (a, b) =>
        Math.max(a, b),
      );
      return changed ? next : prev;
    });
    updateStarred((prev) => {
      const { next, changed } = remapDmStarredViewKeys(prev, replacements);
      return changed ? next : prev;
    });
    try {
      const drafts = loadDraftsInitial(protocol);
      const { next, changed } = remapDmViewKeyedRecord(drafts, replacements, (a, b) =>
        b.length >= a.length ? b : a,
      );
      if (changed) {
        localStorage.setItem(draftsStorageKey(protocol), JSON.stringify(next));
      }
    } catch (e) {
      console.warn('mcL0389 [ChatPanel] remap drafts failed ' + errLikeToLogString(e));
    }
  }, [
    protocol,
    reticulumIdentityActivityByDestination,
    reticulumPeersRevision,
    reticulumLocalLxmfHash,
    nodes,
    mutedViews,
    setMutedViews,
    openDmTabs,
    activeDmNode,
    updateStarred,
  ]);

  // Drop in-progress memo capture when switching DMs so the mic does not stay open.
  useEffect(() => {
    return () => {
      void cancelReticulumVoiceMemo();
    };
  }, [activeDmNode]);

  useEffect(() => {
    try {
      localStorage.setItem(dismissedDmTabsStorageKey(protocol), JSON.stringify(dismissedDmTabs));
    } catch (e) {
      console.warn('mcL0390 [ChatPanel] persist dismissedDmTabs failed ' + errLikeToLogString(e));
    }
  }, [dismissedDmTabs, protocol]);

  // Persisted lastRead: { "ch:0": timestamp, "ch:2": ..., "dm:12345678": ... }
  const [persistedLastRead, setPersistedLastRead] = useState<Record<string, number>>(() =>
    loadPersistedLastReadInitial(protocol),
  );
  // Ref mirror — lets view-switch effect read latest value without adding it to deps
  const persistedLastReadRef = useRef(persistedLastRead);
  persistedLastReadRef.current = persistedLastRead;

  // Snapshot of lastRead taken at the moment of view switch (for divider calculation)
  const [unreadDividerTimestamp, setUnreadDividerTimestamp] = useState(0);

  // Counter-based trigger: increment → useLayoutEffect fires scroll-to-divider
  const [triggerScrollToUnread, setTriggerScrollToUnread] = useState(0);

  // Ref to divider DOM node for scroll-past detection
  const unreadDividerRef = useRef<HTMLDivElement>(null);

  const attachUnreadDividerRef = useCallback((node: HTMLDivElement | null) => {
    unreadDividerRef.current = node;
  }, []);

  // SQLite-backed watermarks keep an origin-local recovery copy.
  useEffect(() => {
    try {
      savePersistedLastRead(protocol, persistedLastRead);
      notifyPersistedLastReadChanged(protocol);
    } catch (e) {
      console.warn('mcL0391 [ChatPanel] persist lastRead failed ' + errLikeToLogString(e));
    }
  }, [persistedLastRead, protocol]);

  const unreadSourceMessages = messagesForUnread ?? messages;
  const prevUnreadSourceKeysRef = useRef<Map<string, number> | null>(null);
  const prevUnreadScopeRef = useRef<{ protocol: MeshProtocol; identityId: IdentityId | null }>({
    protocol,
    identityId: identityId ?? null,
  });
  const messageAnnouncerRef = useRef<BatchedMessageAnnouncer | null>(null);
  const tRef = useRef(t);
  tRef.current = t;
  useEffect(
    () => () => {
      messageAnnouncerRef.current?.dispose();
      messageAnnouncerRef.current = null;
    },
    [],
  );

  const getDmLabel = useCallback(
    (nodeNum: number) => {
      if (protocol === 'meshcom') {
        const fromRegistry = meshcomCallForNodeId(nodeNum);
        if (fromRegistry) return fromRegistry;
      }
      const node = nodes.get(nodeNum);
      const label = nodeDisplayName(node, protocol);
      if (label) return label;
      // MeshCom/MeshCore/Reticulum store keys are not Meshtastic node nums — never invent `!xxxxxxxx`.
      if (protocol === 'meshtastic') return formatMeshtasticNodeId(nodeNum);
      return nodeNum.toString(16);
    },
    [nodes, protocol],
  );

  useEffect(() => {
    setReplyTo(null);
  }, [protocol]);

  // Handle initialDmTarget from Nodes tab
  useEffect(() => {
    if (initialDmTarget != null) {
      if (!openDmTabsRef.current.includes(initialDmTarget)) {
        setOpenDmTabs((prev) => [...prev, initialDmTarget]);
      }
      setDismissedDmTabs((prev) => {
        if (!(initialDmTarget in prev)) return prev;
        return withoutDmNode(prev, initialDmTarget);
      });
      setActiveDmNode(initialDmTarget);
      setViewMode('dm');
      onDmTargetConsumed?.();
    }
  }, [initialDmTarget, onDmTargetConsumed]);

  /** True while a reach check dialog is open; set by a layout effect below the hook. */
  const reachCheckDialogOpenRef = useRef(false);

  // Launcher (or another panel) asked for a specific channel.
  useEffect(() => {
    if (initialChannelTarget == null) return;
    setViewMode('channels');
    // An open reach check dialog keeps the focus; the message box behind it must not take it.
    selectChannel(initialChannelTarget, { focusComposer: !reachCheckDialogOpenRef.current });
    onChannelTargetConsumed?.();
  }, [initialChannelTarget, onChannelTargetConsumed, selectChannel]);

  const [messageFocusFlashIndex, setMessageFocusFlashIndex] = useState<number | null>(null);
  const focusFilterReleasedRef = useRef(false);
  const [keptFocus, setKeptFocus] = useState<{ protocol: MeshProtocol; row: ChatMessage } | null>(
    null,
  );
  const incomingFocusRow =
    initialMessageFocus?.protocol === protocol ? (initialMessageFocus.focusRow ?? null) : null;
  if (incomingFocusRow && incomingFocusRow !== keptFocus?.row) {
    setKeptFocus({ protocol, row: incomingFocusRow });
  }
  const keptFocusRow = keptFocus?.protocol === protocol ? keptFocus.row : null;

  const [dmToClear, setDmToClear] = useState<{
    nodeNum: number;
    name: string;
    protocol: MeshProtocol;
    identityId: string | null;
  } | null>(null);
  const [clearingDm, setClearingDm] = useState(false);
  const activeDmToClear =
    dmToClear?.protocol === protocol && dmToClear.identityId === identityId ? dmToClear : null;
  const clearDmMessages = async (target: {
    nodeNum: number;
    name: string;
    protocol: MeshProtocol;
    identityId: string | null;
  }) => {
    if (!onClearDmMessages || clearingDm) return;
    if (target.protocol !== protocol || target.identityId !== identityId) {
      setDmToClear(null);
      return;
    }
    setClearingDm(true);
    try {
      await onClearDmMessages(target.nodeNum);
      setKeptFocus((prev) => (prev?.protocol === protocol ? null : prev));
      setDmToClear(null);
    } catch (e) {
      console.debug('[ChatPanel] clear DM messages failed ' + errLikeToLogString(e));
      setDmToClear(null);
      addToast(
        t('chatPanel.clearDmMessagesFailed', {
          name: target.name,
          message: errLikeToLogString(e),
        }),
        'error',
      );
    } finally {
      setClearingDm(false);
    }
  };

  const messagesWithFocus = useMemo(() => {
    const withPending = withFocusRowLoaded(messages, initialMessageFocus);
    if (!keptFocusRow) return withPending;
    return withFocusRowLoaded(withPending, {
      timestamp: keptFocusRow.timestamp,
      packetId: keptFocusRow.packetId ?? null,
      reticulumMessageHash: keptFocusRow.reticulum_message_hash ?? null,
      dbId: keptFocusRow.id ?? null,
      focusRow: keptFocusRow,
    });
  }, [initialMessageFocus, keptFocusRow, messages]);

  const displayMessages = useMemo(() => {
    const base =
      protocol === 'meshcore'
        ? meshcoreChatMessagesForDisplay(messagesWithFocus, { selfNodeId: myNodeNum })
        : messagesWithFocus;
    if (protocol !== 'meshtastic' || meshBeaconHiddenChannels.size === 0) return base;
    return base.filter((msg) => !isMeshBeaconHiddenInChannel(msg, meshBeaconHiddenChannels));
  }, [messagesWithFocus, protocol, myNodeNum, meshBeaconHiddenChannels]);

  // Separate regular messages from reaction messages
  const { regularMessages, reactionsByParentKey } = useMemo(() => {
    const filtered = displayMessages.filter((msg) => {
      if (protocol === 'meshcore' && isMeshcoreRoomChatMessage(msg)) return false;
      // Historical MeshCom ACK/REJ text must not appear as chat bubbles.
      if (protocol === 'meshcom' && isMeshcomAckChatPayload(msg.payload)) return false;
      return true;
    });
    return groupChatReactionsByParentKey(filtered);
  }, [displayMessages, protocol]);

  // Subscribe early so channel/DM unread badges refresh with filter settings.
  const wordFilterEnabled = useWordFilterStore((s) => s.enabled);
  const wordFilterWords = useWordFilterStore((s) => s.words);
  const wordFilterDisabledConversations = useWordFilterStore((s) => s.disabledConversations);

  const inferredDmTabs = useMemo(
    () => chatDmPeerMessageCounts(regularMessages, ownNodeIdSet, protocol, chatUnreadDmOptions),
    [chatUnreadDmOptions, ownNodeIdSet, protocol, regularMessages],
  );

  /** Incoming DM messages per peer newer than persisted last-read for `dm:${peer}` (channel unread map skips DMs). */
  const dmUnreadCounts = useMemo(() => {
    touch(wordFilterEnabled);
    touch(wordFilterWords);
    touch(wordFilterDisabledConversations);
    return computeDmUnreadCounts(
      unreadSourceMessages,
      persistedLastRead,
      ownNodeIdSet,
      protocol,
      chatUnreadDmOptions,
    );
  }, [
    chatUnreadDmOptions,
    ownNodeIdSet,
    persistedLastRead,
    protocol,
    unreadSourceMessages,
    wordFilterEnabled,
    wordFilterWords,
    wordFilterDisabledConversations,
  ]);

  const visibleDmTabs = useMemo(() => {
    const all = new Set(openDmTabs);
    if (activeDmNode != null) all.add(activeDmNode);
    // Reticulum: until own identity is known, outbound history misattributes peer=self.
    // Only keep explicitly opened/active tabs so a sticky self hex pill cannot flash on launch.
    const allowInferredReticulumTabs = protocol !== 'reticulum' || ownNodeIdSet.size > 0;
    if (allowInferredReticulumTabs) {
      for (const [nodeNum, dmCount] of inferredDmTabs) {
        const dismissedCount = dismissedDmTabs[nodeNum] ?? 0;
        if (dmCount > dismissedCount) {
          all.add(nodeNum);
        }
      }
      for (const [nodeNum, unread] of dmUnreadCounts) {
        if (unread > 0 && !isDismissedDmConversation(nodeNum, dismissedDmTabs, inferredDmTabs)) {
          all.add(nodeNum);
        }
      }
    }
    return Array.from(all).filter((nodeNum) => {
      if (protocol === 'meshtastic' && isMeshtasticBroadcastNodeNum(nodeNum)) return false;
      if (protocol === 'meshcore' && isMeshcoreLocalTerminalNode(nodes.get(nodeNum))) return false;
      if (protocol === 'reticulum' && isOwnNode(nodeNum)) return false;
      return true;
    });
  }, [
    activeDmNode,
    dismissedDmTabs,
    dmUnreadCounts,
    inferredDmTabs,
    isOwnNode,
    nodes,
    openDmTabs,
    ownNodeIdSet,
    protocol,
  ]);

  // Drop a sticky self DM if identity becomes known after hydrate (openDmTabs / autofocus race).
  useEffect(() => {
    if (protocol !== 'reticulum' || ownNodeIdSet.size === 0) return;
    if (activeDmNode != null && isOwnNode(activeDmNode)) {
      setActiveDmNode(null);
    }
    setOpenDmTabs((prev) => {
      const next = prev.filter((id) => !isOwnNode(id));
      return next.length === prev.length ? prev : next;
    });
  }, [activeDmNode, isOwnNode, ownNodeIdSet, protocol]);

  // Device-local Meshcomod terminal traffic belongs in the Terminal tab, not a Chat DM.
  useEffect(() => {
    if (protocol !== 'meshcore') return;
    const isLocal = (id: number | null) => id != null && isMeshcoreLocalTerminalNode(nodes.get(id));
    const activeIsLocal = isLocal(activeDmNode);
    if (!activeIsLocal && !openDmTabs.some((id) => isLocal(id))) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setOpenDmTabs((prev) => prev.filter((id) => !isLocal(id)));
      if (!activeIsLocal) return;
      const remaining = visibleDmTabs.filter((id) => !isLocal(id));
      if (remaining.length > 0) {
        setActiveDmNode(remaining[remaining.length - 1]);
        setViewMode('dm');
      } else {
        setActiveDmNode(null);
        setViewMode(dmOnlyChat ? 'dm' : 'channels');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeDmNode, dmOnlyChat, nodes, openDmTabs, protocol, visibleDmTabs]);

  // Reticulum DM-only: when none selected, restore last-focused open tab (not
  // "most message history" — that jumped users to an older/busier peer).
  useEffect(() => {
    if (!dmOnlyChat || activeDmNode != null || visibleDmTabs.length === 0) return;
    // Wait until own identity is known so we never autofocus a misattributed self tab.
    if (protocol === 'reticulum' && ownNodeIdSet.size === 0) return;
    const stored = loadActiveDmInitial(protocol);
    const preferred =
      (stored != null && visibleDmTabs.includes(stored) ? stored : null) ??
      [...openDmTabsRef.current].reverse().find((id) => visibleDmTabs.includes(id)) ??
      visibleDmTabs[0];
    if (protocol === 'reticulum' && isOwnNode(preferred)) return;
    setActiveDmNode(preferred);
    setViewMode('dm');
  }, [activeDmNode, dmOnlyChat, isOwnNode, ownNodeIdSet, protocol, visibleDmTabs]);

  const inferredDmTabSet = useMemo(() => new Set(inferredDmTabs.keys()), [inferredDmTabs]);

  // Meshtastic / MeshCore quoted replies use protocol-specific parent lookup (see quote render below).

  const configuredChannelIndices = useMemo(() => {
    if (protocol === 'meshcore') {
      return meshcoreChatConfiguredChannelIndices(meshcoreChannelSources, channels);
    }
    return new Set(channels.map((ch) => ch.index));
  }, [channels, meshcoreChannelSources, protocol]);

  const unreadCounts = useMemo(() => {
    touch(meshBeaconHiddenChannels);
    touch(weatherHideInChannels);
    touch(weatherConfig);
    touch(wordFilterEnabled);
    touch(wordFilterWords);
    touch(wordFilterDisabledConversations);
    return computeChannelUnreadCounts(
      unreadSourceMessages,
      persistedLastRead,
      ownNodeIdSet,
      protocol,
      Date.now(),
      { configuredChannelIndices },
    );
  }, [
    configuredChannelIndices,
    meshBeaconHiddenChannels,
    ownNodeIdSet,
    persistedLastRead,
    protocol,
    unreadSourceMessages,
    weatherConfig,
    weatherHideInChannels,
    wordFilterEnabled,
    wordFilterWords,
    wordFilterDisabledConversations,
  ]);

  const unreadMecpSeverity = useMemo(() => {
    touch(meshBeaconHiddenChannels);
    touch(weatherHideInChannels);
    touch(weatherConfig);
    return computeUnreadMecpSeverityByView(
      unreadSourceMessages,
      persistedLastRead,
      ownNodeIdSet,
      protocol,
      chatUnreadDmOptions,
      { configuredChannelIndices },
    );
  }, [
    chatUnreadDmOptions,
    configuredChannelIndices,
    meshBeaconHiddenChannels,
    ownNodeIdSet,
    persistedLastRead,
    protocol,
    unreadSourceMessages,
    weatherConfig,
    weatherHideInChannels,
  ]);
  const mecpUnreadLabel = useMecpUnreadLabel();

  const viewMessages = useMemo(() => {
    if (viewMode === 'dm' && activeDmNode != null) {
      const dmPeer =
        protocol === 'reticulum' ? normalizeReticulumNodeId(activeDmNode) : activeDmNode;
      if (protocol === 'reticulum') {
        const filtered = regularMessages.filter((m) =>
          reticulumMessageMatchesDmPeer(m, dmPeer, ownNodeIdSet),
        );
        return filtered;
      }
      // MeshCom: console `{CALL}text` attributes peer as both from and to — use resolveDmPeer.
      if (protocol === 'meshcom') {
        return regularMessages.filter((m) => resolveDmPeer(m) === dmPeer);
      }
      return regularMessages.filter(
        (m) =>
          (m.to === dmPeer && isOwnNode(m.sender_id)) ||
          (m.sender_id === dmPeer &&
            (isOwnNode(m.to ?? 0) ||
              (protocol === 'meshcore' && m.channel === -1 && !isOwnNode(m.sender_id)))),
      );
    }

    if (dmOnlyChat) {
      return [];
    }

    if (viewMode === 'weather') {
      // Same channel-membership rule as the channel selector (MeshCom tolerates stray `to`).
      return regularMessages.filter((m) => {
        if (m.channel !== channel || !isWeatherPost(m, weatherConfig)) return false;
        if (protocol === 'meshcom') return resolveDmPeer(m) == null;
        return !m.to;
      });
    }
    // MeshCom: legacy rows may still carry a stray `to` after hydrate; channel membership is
    // `channel` + not a DM peer (resolveChatDmPeer requires channel === -1 for MeshCom).
    return regularMessages.filter((m) => {
      if (m.channel !== channel) return false;
      if (weatherHideInChannels && isWeatherPost(m, weatherConfig)) return false;
      if (protocol === 'meshcom') return resolveDmPeer(m) == null;
      return !m.to;
    });
  }, [
    activeDmNode,
    channel,
    dmOnlyChat,
    isOwnNode,
    protocol,
    regularMessages,
    resolveDmPeer,
    viewMode,
    ownNodeIdSet,
    weatherConfig,
    weatherHideInChannels,
  ]);

  const channelWeatherCount = useMemo(() => {
    if (dmOnlyChat) return 0;
    let n = 0;
    for (const m of regularMessages) {
      if (m.channel !== channel || !isWeatherPost(m, weatherConfig)) continue;
      if (protocol === 'meshcom') {
        if (resolveDmPeer(m) == null) n++;
      } else if (!m.to) {
        n++;
      }
    }
    return n;
  }, [channel, dmOnlyChat, protocol, regularMessages, resolveDmPeer, weatherConfig]);

  // Word-filter conversation key follows the open channel/DM (not weather/starred watermarks).
  const wordFilterConversationKey = useMemo(() => {
    if (viewMode === 'dm' && activeDmNode != null) {
      return buildWordFilterConversationKey(protocol, { kind: 'dm', peer: activeDmNode });
    }
    return buildWordFilterConversationKey(protocol, { kind: 'channel', channel });
  }, [viewMode, activeDmNode, channel, protocol]);

  const [revealWordFiltered, setRevealWordFiltered] = useState(false);
  useEffect(() => {
    setRevealWordFiltered(false);
  }, [wordFilterConversationKey]);

  const wordFilteredHiddenCount = useMemo(() => {
    if (!wordFilterEnabled || wordFilterWords.length === 0) return 0;
    if (wordFilterDisabledConversations.has(wordFilterConversationKey)) return 0;
    let n = 0;
    for (const m of viewMessages) {
      if (isMecpMessage(m.payload)) continue;
      if (messageMatchesWordFilter(m.payload, wordFilterWords)) n += 1;
    }
    return n;
  }, [
    viewMessages,
    wordFilterEnabled,
    wordFilterWords,
    wordFilterDisabledConversations,
    wordFilterConversationKey,
  ]);

  const filteredMessages = useMemo(() => {
    let msgs = viewMessages;
    if (!revealWordFiltered) {
      if (
        wordFilterEnabled &&
        wordFilterWords.length > 0 &&
        !wordFilterDisabledConversations.has(wordFilterConversationKey)
      ) {
        msgs = msgs.filter(
          (m) => isMecpMessage(m.payload) || !messageMatchesWordFilter(m.payload, wordFilterWords),
        );
      }
    }
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      msgs = msgs.filter(
        (m) => m.payload.toLowerCase().includes(q) || m.sender_name.toLowerCase().includes(q),
      );
    }
    if (filterSender != null) {
      msgs = msgs.filter((m) => m.sender_id === filterSender);
    }
    return msgs;
  }, [
    searchQuery,
    viewMessages,
    filterSender,
    revealWordFiltered,
    wordFilterEnabled,
    wordFilterWords,
    wordFilterDisabledConversations,
    wordFilterConversationKey,
  ]);

  // Index of the first message from another node that arrived after unreadDividerTimestamp
  // (the read mark when the view opened), by the same key as the unread counts.
  // Returns -1 when: search active, timestamp=0, or no qualifying messages.
  const unreadStartIndex = useMemo(() => {
    if (searchQuery.trim() || unreadDividerTimestamp === 0) return -1;
    for (let i = 0; i < filteredMessages.length; i++) {
      const msg = filteredMessages[i];
      if (isOwnNode(msg.sender_id) || isChatReadOrderPoisoned(msg)) continue;
      if (chatReadOrderMs(msg) > unreadDividerTimestamp) return i;
    }
    return -1;
  }, [filteredMessages, isOwnNode, searchQuery, unreadDividerTimestamp]);

  const hasUnreadDivider = unreadStartIndex >= 0;
  const unreadStartIndexRef = useRef(unreadStartIndex);
  unreadStartIndexRef.current = unreadStartIndex;
  const filteredMessageCountRef = useRef(filteredMessages.length);
  filteredMessageCountRef.current = filteredMessages.length;

  const estimateMessageSize = useCallback(
    (index: number) => {
      const msg = filteredMessages[index];
      return estimateChatRowHeight(msg, {
        compactMode,
        unreadDividerExtra:
          index === unreadStartIndex ? CHAT_UNREAD_DIVIDER_ESTIMATE_EXTRA_PX : undefined,
      });
    },
    [compactMode, filteredMessages, unreadStartIndex],
  );

  const measureMessageElement = useMemo(
    () => createStableChatMeasureElement(estimateMessageSize),
    [estimateMessageSize],
  );

  const messageVirtualRowKeys = useMemo(
    () => buildChatMessageVirtualizerKeys(filteredMessages),
    [filteredMessages],
  );

  const messageVirtualRowKey = useCallback(
    (index: number) => messageVirtualRowKeys[index] ?? `msg-slot-${index}`,
    [messageVirtualRowKeys],
  );

  const messageVirtualizer = useVirtualizer({
    count: filteredMessages.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: estimateMessageSize,
    measureElement: measureMessageElement,
    overscan: 10,
    getItemKey: (index) => messageVirtualRowKey(index),
    anchorTo: 'end',
    followOnAppend: true,
    scrollEndThreshold: CHAT_SCROLL_END_THRESHOLD,
    // Keep scroll measurement updates out of React so the whole panel (rows, composer, toolbar)
    // does not re-render for every newly measured row while scrolling.
    directDomUpdates: true,
  });

  useEffect(() => {
    pruneVirtualizerItemSizeCache(messageVirtualizer, messageVirtualRowKeys);
  }, [messageVirtualizer, messageVirtualRowKeys]);

  messageVirtualizer.shouldAdjustScrollPositionOnItemSizeChange = createChatScrollAdjustPredicate({
    unreadStartIndexRef,
    isPinnedToBottomRef,
  });

  const messageVirtualizerRef = useRef(messageVirtualizer);
  messageVirtualizerRef.current = messageVirtualizer;

  useDropStaleDividerRowSize({
    unreadStartIndex,
    count: filteredMessages.length,
    rowKey: messageVirtualRowKey,
    estimateSize: estimateMessageSize,
    virtualizerRef: messageVirtualizerRef,
    containerRef: scrollContainerRef,
  });

  // Global search hit: apply the dialog query, load a missing row, then scroll/flash.
  useEffect(() => {
    focusFilterReleasedRef.current = false;
  }, [initialMessageFocus]);

  useEffect(() => {
    if (initialMessageFocus == null || !isActive) return;
    const highlight = initialMessageFocus.highlightQuery?.trim() ?? '';
    if (
      highlight &&
      !focusFilterReleasedRef.current &&
      (!showSearch || searchQuery !== highlight)
    ) {
      setShowSearch(true);
      setSearchQuery(highlight);
      return;
    }
    const index = findMessageIndexForFocus(filteredMessages, initialMessageFocus);
    if (index < 0) {
      // A search query or sender filter can hide a hit that is already in this conversation.
      const hiddenBySearch = searchQuery.trim() !== '';
      const hiddenBySender = filterSender != null;
      if (
        (hiddenBySearch || hiddenBySender) &&
        findMessageIndexForFocus(viewMessages, initialMessageFocus) >= 0
      ) {
        focusFilterReleasedRef.current = true;
        if (hiddenBySearch) {
          setSearchQuery('');
          setShowSearch(false);
        }
        if (hiddenBySender) setFilterSender(null);
      }
      return;
    }
    isPinnedToBottomRef.current = false;
    messageVirtualizerRef.current.scrollToIndex(index, { align: 'center', behavior: 'smooth' });
    setMessageFocusFlashIndex(index);
    onMessageFocusConsumed?.();
  }, [
    filteredMessages,
    initialMessageFocus,
    isActive,
    onMessageFocusConsumed,
    filterSender,
    searchQuery,
    showSearch,
    viewMessages,
  ]);

  // Keep the flash timer independent of focus consumption so clearing focus does not cancel it.
  useEffect(() => {
    if (messageFocusFlashIndex == null) return;
    const clearFlash = window.setTimeout(() => {
      setMessageFocusFlashIndex(null);
    }, 2400);
    return () => {
      window.clearTimeout(clearFlash);
    };
  }, [messageFocusFlashIndex]);

  // Drop a stale focus that never matched (e.g. message filtered out / not yet loaded).
  useEffect(() => {
    if (initialMessageFocus == null || !isActive) return;
    const highlight = initialMessageFocus.highlightQuery?.trim() ?? '';
    if (highlight && (!showSearch || searchQuery !== highlight)) return;
    if (findMessageIndexForFocus(filteredMessages, initialMessageFocus) >= 0) return;
    const fallback = window.setTimeout(() => {
      onMessageFocusConsumed?.();
    }, 3000);
    return () => {
      window.clearTimeout(fallback);
    };
  }, [
    filteredMessages,
    initialMessageFocus,
    isActive,
    onMessageFocusConsumed,
    searchQuery,
    showSearch,
  ]);

  const scheduleMessageRowRemeasure = useCallback((rowIndex: number) => {
    scheduleVirtualRowRemeasure(
      (node) => {
        messageVirtualizerRef.current.measureElement(node);
      },
      scrollContainerRef.current,
      rowIndex,
    );
  }, []);

  const viewKey = useMemo(() => {
    if (viewMode === 'dm' && activeDmNode != null) return `dm:${activeDmNode}`;
    return `ch:${channel}`;
  }, [viewMode, activeDmNode, channel]);

  const scopeRadioSignature = useIdentityStore((s) =>
    identityId ? s.identities[identityId]?.signature : undefined,
  );
  const channelScopeKey = useMemo(
    () =>
      meshcoreChannelScopeKey(
        scopeRadioSignature,
        meshcoreChannelSources?.find((c) => c.index === channel),
      ),
    [scopeRadioSignature, meshcoreChannelSources, channel],
  );

  // Weather is a subset of the channel, and Starred is a saved-message list. Neither may
  // advance the `ch:` / `dm:` watermarks that unread counts and MECP shields use.
  const readKey =
    viewMode === 'weather'
      ? `wx:${channel}`
      : viewMode === 'starred'
        ? `${STARRED_READ_KEY_PREFIX}${channel}`
        : viewKey;

  const outboxSendFn = useCallback(
    async (
      text: string,
      ch: number,
      dest?: number,
      replyRef?: number | string,
      stillWanted?: () => Promise<boolean>,
    ) => {
      let result: string | null | undefined;
      const send = async () => {
        // Asked after any flood-scope wait: the caller may no longer want this send.
        if (stillWanted && !(await stillWanted())) return;
        if (channelSendBlockedUntilDump && dest == null) {
          throw new Error(t('chatPanel.channelDumpPending'));
        }
        result = await onSend(text, ch, dest, replyRef);
      };
      if (applyMeshcoreFloodScopeHashtag) {
        // Outbox rows can target a different channel from the currently open conversation.
        const key =
          dest != null
            ? `dm:${dest}`
            : meshcoreChannelScopeKey(
                scopeRadioSignature,
                meshcoreChannelSources?.find((c) => c.index === ch),
              );
        const savedScope = key ? loadFloodScopeOverridesInitial(protocol)[key] : undefined;
        await withMeshcoreFloodScopeOverride(
          applyMeshcoreFloodScopeHashtag,
          meshcoreFloodScopeHashtag,
          savedScope === FLOOD_SCOPE_OVERRIDE_UNSCOPED ? '' : savedScope || undefined,
          send,
        );
      } else {
        await send();
      }
      return result;
    },
    [
      applyMeshcoreFloodScopeHashtag,
      channelSendBlockedUntilDump,
      meshcoreChannelSources,
      meshcoreFloodScopeHashtag,
      onSend,
      protocol,
      scopeRadioSignature,
      t,
    ],
  );

  const outboxSendAvailable =
    isConnected && !(isMqttOnly && !protocolMqttProvidesChatSend(protocol));
  const channelOutboxRowFilter = useMemo(
    () =>
      channelSendBlockedUntilDump
        ? (row: { toNode: number | null }) => row.toNode != null
        : undefined,
    [channelSendBlockedUntilDump],
  );

  const reachCheckChannelIndexes = useMemo(() => channels.map((c) => c.index), [channels]);
  const reachCheckCodePrefixes = useReachCheckCodePrefixes();
  const reachCheck = useReachCheck({
    identityId: identityId ?? null,
    // App disables the composer while this panel is hidden or its protocol is switching; the
    // reach check sends like a typed message, so it obeys the same guard.
    active: !composerDisabled && !channelSendBlockedUntilDump,
    channels: meshcoreChannelSources ?? EMPTY_MESHCORE_CHANNEL_SOURCES,
    channelIndexes: reachCheckChannelIndexes,
    setChannel: (index, name, secret) =>
      onSetMeshcoreChannel
        ? onSetMeshcoreChannel(index, name, secret)
        : Promise.reject(new Error('Channel management unavailable')),
    selectChannel: (index) => {
      setViewMode('channels');
      // An old search or sender filter would hide the code's row and its results line; selecting
      // the channel that is already open does not reset them.
      setShowSearch(false);
      setSearchQuery('');
      setFilterSender(null);
      selectChannel(index, { focusComposer: false });
    },
    sendOnChannel: async (text, index, stillWanted) =>
      (await outboxSendFn(text, index, undefined, undefined, stillWanted)) ?? undefined,
    api: window.electronAPI.reachCheck,
    getServerOrigin: getMeshcoreReachCheckServerUrl,
    saveServerOrigin: setMeshcoreReachCheckServerUrl,
  });
  // Layout effects run before the passive channel-target effect above reads this.
  useLayoutEffect(() => {
    reachCheckDialogOpenRef.current = reachCheck.dialog != null;
  }, [reachCheck.dialog]);
  const preferredReachChannel = getReachCheckPreferredChannel();
  const activeChannelSource = meshcoreChannelSources?.find((c) => c.index === channel);
  const showReachCheckButton =
    reachCheckAvailable &&
    meshcoreChannelSources != null &&
    onSetMeshcoreChannel != null &&
    !meshcoreChannelManagementDisabled &&
    outboxSendAvailable &&
    reachCheckPreferredChannelAllowsButton({
      preferred: preferredReachChannel,
      viewMode,
      identityId,
      channelIndex: channel,
      channelName: activeChannelSource?.name,
    });
  // Hop pill tooltip: capture lookup and name resolution run on hover/focus only.
  const describeMessageRoute = useCallback(
    (message: ChatMessage) => {
      const lookup = getMessageRoute?.(message);
      return lookup
        ? buildChatMessageRouteView(lookup, nodes, { myNodeNum, senderId: message.sender_id })
        : undefined;
    },
    [getMessageRoute, nodes, myNodeNum],
  );
  const showMessageRouteOnMap = useCallback(
    (message: ChatMessage): boolean => {
      if (!onShowMessageRouteOnMap) return false;
      const lookup = getMessageRoute?.(message);
      const view = lookup
        ? buildChatMessageRouteMapView(lookup, nodes, {
            myNodeNum,
            senderId: message.sender_id,
            senderName: message.sender_name,
          })
        : { kind: 'unavailable' as const };
      if (view.kind !== 'route') {
        setChatActionError({ message: t('chatPanel.messageRouteUnavailable'), viewKey });
        return false;
      }
      onShowMessageRouteOnMap(view);
      return true;
    },
    [getMessageRoute, nodes, myNodeNum, onShowMessageRouteOnMap, setChatActionError, t, viewKey],
  );
  const sendSignalReport = async (message: ChatMessage): Promise<void> => {
    if (
      signalReportSendingRef.current ||
      !isConnected ||
      isMqttOnly ||
      !hasRfMessageReception(message)
    )
      return;
    // Same peer as the DM view and unread badges. A channel -1 DM with no
    // resolved peer must not fall through to public channel 0.
    const destination = resolveDmPeer(message);
    if (message.channel === -1 && destination == null) {
      setChatActionError({ message: t('chatPanel.signalReportUnavailable'), viewKey });
      return;
    }
    const replyKey =
      protocol === 'meshtastic' ? message.packetId : (message.packetId ?? message.timestamp);
    const replyRef = message.reticulum_message_hash ?? replyKey;
    if (lxmfReplyHashReplies && !message.reticulum_message_hash) {
      setChatActionError({ message: t('chatPanel.signalReportUnavailable'), viewKey });
      return;
    }
    if (protocol === 'meshtastic' && !replyKey) {
      setChatActionError({ message: t('chatPanel.replyRequiresPacketId'), viewKey });
      return;
    }
    signalReportSendingRef.current = true;
    setSignalReportSending(true);
    setChatActionError(null);
    try {
      const stats = messageReceptionStats(message, getReceptionStats?.(message));
      const budget =
        getComposerPayloadLimit({
          protocol,
          composerContext: destination == null ? 'channel' : 'dm',
          senderDisplayName: composerSelfDisplayName,
          payloadLimitOverride: effectiveComposerPayloadLimit,
        }) -
        getComposerWireOverhead({
          protocol,
          replyToSenderName: message.sender_name,
          replyKey,
          useKeyedReplies: isMeshcoreOpenWireCompatEnabled(),
        });
      const text = formatChatSignalReport(stats, budget, radioMessageReceptionTransport(message));
      if (!text) {
        setChatActionError({ message: t('chatPanel.signalReportUnavailable'), viewKey });
        return;
      }
      const send = () =>
        outboxSendFn(text, message.channel < 0 ? 0 : message.channel, destination, replyRef);
      if (protocol === 'meshtastic') {
        await withMeshtasticTextSendPacing(send);
      } else {
        await send();
        if (capabilities.composerMaxChunks === 1) recordMeshcoreSend();
      }
    } catch (err) {
      console.warn('mcL0392 [ChatPanel] Signal report failed: ' + errLikeToLogString(err));
      if (isActiveRef.current) {
        setChatActionError({ message: translateChatSendError(t, err), viewKey });
      }
    } finally {
      signalReportSendingRef.current = false;
      setSignalReportSending(false);
    }
  };
  const {
    rows: outboxRows,
    queue: queueOutbox,
    retry: retryOutbox,
    cancel: cancelOutbox,
    discard: discardOutbox,
    revokeRows: revokeOutboxRows,
    publishScheduled: publishScheduledOutboxRows,
    editScheduled: editScheduledOutbox,
  } = useChatOutbox({
    protocol,
    identityId: identityId ?? null,
    isSendAvailable: outboxSendAvailable,
    sendFn: outboxSendFn,
    rowFilter: channelOutboxRowFilter,
  });

  const [editingScheduledRow, setEditingScheduledRow] = useState<OutboxEntry | null>(null);
  const closeEditingScheduled = useCallback(() => {
    setEditingScheduledRow(null);
  }, []);

  const viewOutboxRows = useMemo(
    () => outboxRows.filter((r) => outboxRowVisibleForConversation(r, viewKey, identityId)),
    [identityId, outboxRows, viewKey],
  );

  const rescheduleOutboxRow = useCallback(
    (id: number, scheduledAt: number): Promise<boolean> => editScheduledOutbox(id, { scheduledAt }),
    [editScheduledOutbox],
  );

  // Keep the readable row set memoized, but evaluate latestChatReadMs when marking read:
  // eligibility is clock-dependent (future-skewed rows become usable as the clock advances).
  const readableViewMessages = useMemo(() => {
    // Starred is not a conversation, so opening it must not stamp a watermark.
    if (viewMode === 'starred') return [];
    if (viewMode === 'dm' && activeDmNode == null) return [];

    // Same row set as unread badges: exclude MeshCom ACK/REJ-shaped payloads.
    return protocol === 'meshcom'
      ? viewMessages.filter((m) => !isMeshcomAckChatPayload(m.payload))
      : viewMessages;
  }, [activeDmNode, protocol, viewMessages, viewMode]);

  const hasUnreadInCurrentView = useMemo(() => {
    const previous = persistedLastRead[readKey] ?? 0;
    const latest = latestChatReadMs(readableViewMessages);
    return previous > 0 && latest > previous;
  }, [persistedLastRead, readKey, readableViewMessages]);
  const hasUnreadInCurrentViewRef = useRef(hasUnreadInCurrentView);
  hasUnreadInCurrentViewRef.current = hasUnreadInCurrentView;

  const markCurrentViewRead = useCallback(
    (
      reason: Parameters<typeof recordChatWatermarkChange>[0]['reason'] = 'near-bottom',
    ): boolean => {
      const latest = latestChatReadMs(readableViewMessages);
      if (latest === 0) return false;
      const previous = persistedLastReadRef.current[readKey] ?? 0;
      if (previous >= latest) return true;
      recordChatWatermarkChange({
        at: Date.now(),
        protocol,
        viewKey: readKey,
        previous,
        next: latest,
        reason,
        active: isActiveRef.current,
        appInactive: isAppWindowInactive(),
        hidden: document.hidden,
        focused: document.hasFocus(),
      });
      setPersistedLastRead((prev) => mergeReadWatermarks(prev, [[readKey, latest]]));
      return true;
    },
    [protocol, readKey, readableViewMessages],
  );

  // On view switch: snapshot lastRead for divider + arm scroll trigger
  useEffect(() => {
    autoReadHoldRef.current = false;
    pendingInitialUnreadScrollRef.current = false;
    clearUserScrollIntent();
    const snapshot = persistedLastReadRef.current[readKey] ?? 0;
    setUnreadDividerTimestamp(snapshot);
    setTriggerScrollToUnread((n) => n + 1);
  }, [clearUserScrollIntent, readKey]);

  // Clear sticky action errors when switching channel/DM/starred or leaving Chat (panel stays mounted).
  // viewMode is included because Starred reuses the channel viewKey (`ch:`); it does not keep
  // the prior DM's `dm:` key.
  useEffect(() => {
    setChatActionError(null);
  }, [viewKey, viewMode]);

  useEffect(() => {
    if (!isActive) setChatActionError(null);
  }, [isActive]);

  const prevViewKeyForReadRef = useRef<string | null>(null);
  // Mark read when the user switches channel/DM while chat is active — not on tab re-entry alone.
  // Closing Starred changes readKey back to `ch:` / `dm:` without the user reading that thread.
  useEffect(() => {
    if (!isActive) {
      prevViewKeyForReadRef.current = readKey;
      return;
    }
    const prev = prevViewKeyForReadRef.current;
    const leavingStarred = prev?.startsWith(STARRED_READ_KEY_PREFIX) === true;
    if (prev !== null && prev !== readKey && !leavingStarred) {
      markCurrentViewRead('view-switch');
    }
    prevViewKeyForReadRef.current = readKey;
  }, [readKey, isActive, markCurrentViewRead]);

  useEffect(() => {
    setFilterSender(null);
  }, [viewKey]);

  // Sound notification: regular channel/DM tones for other views; MECP always (incl. open view).
  useEffect(() => {
    const scopeId = identityId ?? null;
    const scopeChanged =
      prevNotifScopeRef.current.protocol !== protocol ||
      prevNotifScopeRef.current.identityId !== scopeId;
    if (prevMessagesKeysRef.current === null || scopeChanged) {
      prevMessagesKeysRef.current = buildChatMessageKeyCounts(messages);
      prevNotifScopeRef.current = { protocol, identityId: scopeId };
      wasActiveForNotifRef.current = isActive;
      return;
    }
    if (!isActive) {
      wasActiveForNotifRef.current = false;
      prevMessagesKeysRef.current = buildChatMessageKeyCounts(messages);
      return;
    }
    if (!wasActiveForNotifRef.current) {
      // Returning to Chat unfreezes messages that arrived while parked and were already notified
      // by inactive watchers — sync the seen snapshot without replaying sounds.
      wasActiveForNotifRef.current = true;
      prevMessagesKeysRef.current = buildChatMessageKeyCounts(messages);
      return;
    }
    const { newMessages: newMsgs, nextCounts } = diffNewChatMessages(
      messages,
      prevMessagesKeysRef.current,
    );
    prevMessagesKeysRef.current = nextCounts;
    if (newMsgs.length === 0) return;

    const globallyMuted = localStorage.getItem('mesh-client:notifMuted') === '1';
    const isOwnOrLocalOutbound = (msg: ChatMessage): boolean =>
      isOwnNode(msg.sender_id) ||
      msg.status === 'sending' ||
      msg.status === 'failed' ||
      (protocol === 'meshcom' &&
        msg.sender_id === 0 &&
        typeof msg.sender_name === 'string' &&
        msg.sender_name.trim().length > 0);

    // MECP: audible even when focused on the receiving conversation (0–1 mute-bypass inside).
    let mecpAlerted = false;
    if (!isAppWindowInactive()) {
      for (const msg of newMsgs) {
        if (
          isOwnOrLocalOutbound(msg) ||
          msg.isHistory ||
          msg.viaStoreForward ||
          Boolean(msg.emoji)
        ) {
          continue;
        }
        const mecp = tryParseMecp(msg.payload);
        if (mecp?.severity == null) continue;
        // The watcher owns throttle counting; this path only honors its block/throttle state.
        const mecpSenderId = String(msg.sender_id);
        if (
          isMecpSenderBlocked(protocol, mecpSenderId, msg.reticulum_sender_hash) ||
          isChatMessageSenderBlocked(protocol, msg, myNodeNum) ||
          isMecpAlertThrottled(mecpBlockKey(protocol, mecpSenderId))
        ) {
          continue;
        }
        const peer = resolveDmPeer(msg);
        const msgViewKey = peer != null ? `dm:${peer}` : `ch:${msg.channel}`;
        const dedupeId =
          msg.storeId ??
          (msg.packetId != null ? String(msg.packetId) : undefined) ??
          (msg.id != null ? String(msg.id) : undefined) ??
          `${msg.timestamp}:${msg.payload}`;
        triggerMecpAlert({
          severity: mecp.severity,
          isDrill: mecp.isDrill,
          senderLabel: msg.sender_name || String(msg.sender_id),
          viewKey: msgViewKey,
          mutedViews,
          dedupeKey: `${protocol}:${dedupeId}`,
        });
        if (
          !mecp.isDrill &&
          (mecp.severity <= 1 || (!globallyMuted && !mutedViews.has(msgViewKey)))
        ) {
          mecpAlerted = true;
        }
      }
    }

    if (mecpAlerted || globallyMuted) return;
    const gated = newMsgs.filter((msg) => {
      if (isOwnOrLocalOutbound(msg) || msg.isHistory || msg.viaStoreForward) return false;
      const peer = resolveDmPeer(msg);
      const msgViewKey = peer != null ? `dm:${peer}` : `ch:${msg.channel}`;
      if (mutedViews.has(msgViewKey)) return false;
      return msgViewKey !== viewKey && !isAppWindowInactive();
    });
    const type = pickAudibleNotificationType(
      gated,
      protocol,
      mutedViews,
      ownNodeIdSet,
      chatUnreadDmOptions,
      messages,
    );
    if (type) playMessageNotification(type);
  }, [
    messages,
    identityId,
    isActive,
    mutedViews,
    myNodeNum,
    viewKey,
    isOwnNode,
    resolveDmPeer,
    protocol,
    ownNodeIdSet,
    chatUnreadDmOptions,
  ]);

  const updateScrollButtonVisibility = useCallback(() => {
    const distFromBottom = getDistFromChatBottom(
      scrollContainerRef.current,
      messagesEndRef.current,
      outerScrollMetricsRootRef?.current ?? null,
    );
    if (distFromBottom == null) return undefined;
    // React's scroll handler can run before the virtualizer updates its cached offset.
    const atEnd = distFromBottom <= CHAT_SCROLL_END_THRESHOLD;
    isPinnedToBottomRef.current = atEnd && !autoReadHoldRef.current;
    setShowScrollButton(!atEnd || autoReadHoldRef.current);
    return distFromBottom;
  }, [outerScrollMetricsRootRef]);

  const applyNearBottomReadState = useCallback(
    (
      distFromBottom: number,
      reason: Parameters<typeof recordChatWatermarkChange>[0]['reason'] = 'near-bottom',
    ) => {
      if (isAppWindowInactive()) return;
      if (autoReadHoldRef.current && reason !== 'scroll') return;
      if (distFromBottom < 50) {
        if (!markCurrentViewRead(reason)) return;
        autoReadHoldRef.current = false;
        setUnreadDividerTimestamp(0); // hide divider once user has read to bottom
        updateScrollButtonVisibility();
      }
    },
    [markCurrentViewRead, updateScrollButtonVisibility],
  );

  // Mark active view read when new inbound traffic arrives for the open conversation.
  useEffect(() => {
    const scopeId = identityId ?? null;
    const scopeChanged =
      prevUnreadScopeRef.current.protocol !== protocol ||
      prevUnreadScopeRef.current.identityId !== scopeId;
    if (prevUnreadSourceKeysRef.current === null || scopeChanged) {
      prevUnreadSourceKeysRef.current = buildChatMessageKeyCounts(unreadSourceMessages);
      prevUnreadScopeRef.current = { protocol, identityId: scopeId };
      return;
    }
    const { newMessages: newMsgs, nextCounts } = diffNewChatMessages(
      unreadSourceMessages,
      prevUnreadSourceKeysRef.current,
    );
    prevUnreadSourceKeysRef.current = nextCounts;
    if (!isActive || isAppWindowInactive() || newMsgs.length === 0) return;

    const inboundForView = newMsgs.filter((msg) => {
      if (isOwnNode(msg.sender_id)) return false;
      if (msg.isHistory) return false;
      if (msg.emoji && (msg.replyId != null || msg.reticulum_reply_to_hash)) return false;
      if (protocol === 'meshcore' && isMeshcoreRoomChatMessage(msg)) return false;
      if (protocol === 'meshtastic' && isMeshBeaconHiddenInChannel(msg, meshBeaconHiddenChannels)) {
        return false;
      }
      const peer = resolveDmPeer(msg);
      const msgViewKey = peer != null ? `dm:${peer}` : `ch:${msg.channel}`;
      if (msgViewKey !== viewKey) return false;
      if (peer != null) return true;
      const weather = isWeatherPost(msg, weatherConfig);
      return viewMode === 'weather' ? weather : !(weatherHideInChannels && weather);
    });
    if (inboundForView.length === 0) return;

    messageAnnouncerRef.current ??= createBatchedMessageAnnouncer({
      windowMs: CHAT_SR_ANNOUNCE_WINDOW_MS,
      formatOne: (m) => {
        const t = tRef.current;
        return t('chatPanel.srNewMessage', { sender: m.sender, text: m.text });
      },
      formatMany: (count) => {
        const t = tRef.current;
        return t('chatPanel.srNewMessages', { count });
      },
    });
    // MECP payloads are wire codes, not prose; the bubble renders them as a localized card.
    // Word-filtered messages are omitted from the list — do not announce them either.
    const announceable = inboundForView.filter(
      (msg) =>
        !isMecpMessage(msg.payload) &&
        !isHiddenByWordFilter(msg, protocol, wordFilterConversationKey),
    );
    if (announceable.length > 0) {
      messageAnnouncerRef.current.push(
        announceable.map((msg) => ({
          sender: truncateForAnnouncement(msg.sender_name || String(msg.sender_id)),
          text: truncateForAnnouncement(msg.payload),
        })),
      );
    }

    if (!isPinnedToBottomRef.current) return;
    requestAnimationFrame(() => {
      const dist = getDistFromChatBottom(
        scrollContainerRef.current,
        messagesEndRef.current,
        outerScrollMetricsRootRef?.current ?? null,
      );
      if (dist !== null) applyNearBottomReadState(dist, 'message-arrival');
    });
  }, [
    unreadSourceMessages,
    identityId,
    isActive,
    viewKey,
    isOwnNode,
    resolveDmPeer,
    protocol,
    wordFilterConversationKey,
    wordFilterEnabled,
    wordFilterWords,
    wordFilterDisabledConversations,
    applyNearBottomReadState,
    meshBeaconHiddenChannels,
    outerScrollMetricsRootRef,
    viewMode,
    weatherConfig,
    weatherHideInChannels,
  ]);

  // Track real user scroll intent (wheel/touch/scroll keys) so programmatic scrolls while a
  // read-hold is active cannot advance the watermark. Intent persists across a scroll gesture
  // until scrollend or a short idle fallback, and ignores scroll keys inside editable fields.
  useEffect(() => {
    clearUserScrollIntent();
    if (!isActive) return;
    const targets = [scrollContainerRef.current, outerScrollMetricsRootRef?.current].filter(
      (target): target is HTMLElement => target != null,
    );
    const markScrollIntent = () => {
      markUserScrollIntent();
    };
    const clearScrollIntent = () => {
      clearUserScrollIntent();
    };
    const scrollKeys = new Set(['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' ']);
    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableEventTarget(event.target)) return;
      if (scrollKeys.has(event.key)) markScrollIntent();
    };
    for (const target of targets) {
      target.addEventListener('wheel', markScrollIntent, { passive: true });
      target.addEventListener('touchmove', markScrollIntent, { passive: true });
      target.addEventListener('pointerdown', markScrollIntent, { passive: true });
      target.addEventListener('scrollend', clearScrollIntent);
    }
    window.addEventListener('keydown', onKeyDown, { passive: true });
    window.addEventListener('blur', clearScrollIntent);
    return () => {
      for (const target of targets) {
        target.removeEventListener('wheel', markScrollIntent);
        target.removeEventListener('touchmove', markScrollIntent);
        target.removeEventListener('pointerdown', markScrollIntent);
        target.removeEventListener('scrollend', clearScrollIntent);
      }
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', clearScrollIntent);
      clearUserScrollIntent();
    };
  }, [clearUserScrollIntent, isActive, markUserScrollIntent, outerScrollMetricsRootRef, viewKey]);

  // Scroll tracking for scroll-to-bottom button + mark-as-read when at bottom
  const handleScroll = useCallback(() => {
    if (scrollContainerRef.current) {
      lastKnownScrollTopRef.current = scrollContainerRef.current.scrollTop;
    }
    const userScroll = userScrollIntentRef.current;
    if (userScroll) markUserScrollIntent();
    if (
      unreadStartIndex >= 0 &&
      unreadDividerRef.current &&
      scrollContainerRef.current &&
      (userScroll || !autoReadHoldRef.current)
    ) {
      const container = scrollContainerRef.current;
      const divider = unreadDividerRef.current;
      const containerRect = container.getBoundingClientRect();
      const dividerRect = divider.getBoundingClientRect();
      if (dividerRect.bottom < containerRect.top) {
        setUnreadDividerTimestamp(0);
      }
    }
    const distFromBottom = updateScrollButtonVisibility();
    if (distFromBottom === undefined) return;
    applyNearBottomReadState(distFromBottom, userScroll ? 'scroll' : 'near-bottom');
  }, [
    applyNearBottomReadState,
    markUserScrollIntent,
    unreadStartIndex,
    updateScrollButtonVisibility,
  ]);

  // Initialize scroll button visibility on mount — critical for async message loading (e.g., meshcore SQLite load)
  useLayoutEffect(() => {
    requestAnimationFrame(() => {
      updateScrollButtonVisibility();
    });
  }, [updateScrollButtonVisibility]);

  // Regaining window focus (e.g. clicking the dock/taskbar icon on a new-message
  // badge) should clear unread and follow to newest when pinned near bottom —
  // mirrors the pinned/scrolled-to-bottom read logic that is skipped while unfocused.
  useEffect(() => {
    if (!isActive) return;
    const onFocus = () => {
      requestAnimationFrame(() => {
        if (pendingInitialUnreadScrollRef.current && filteredMessageCountRef.current > 0) {
          pendingInitialUnreadScrollRef.current = false;
          if (unreadStartIndexRef.current >= 0) {
            autoReadHoldRef.current = true;
            isPinnedToBottomRef.current = false;
            messageVirtualizerRef.current.scrollToIndex(unreadStartIndexRef.current, {
              align: 'center',
            });
            updateScrollButtonVisibility();
            return;
          }
          if (isPinnedToBottomRef.current) {
            messageVirtualizerRef.current.scrollToEnd();
          }
        }
        const dist = updateScrollButtonVisibility();
        if (dist === undefined) return;
        if (hasUnreadInCurrentViewRef.current) {
          autoReadHoldRef.current = true;
          isPinnedToBottomRef.current = false;
          updateScrollButtonVisibility();
          return;
        }
        applyNearBottomReadState(dist, 'window-focus');
      });
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
    };
  }, [applyNearBottomReadState, isActive, updateScrollButtonVisibility]);

  // Follow only while pinned; the virtualizer uses the same bottom tolerance.
  useEffect(() => {
    if (!isActive || isAppWindowInactive()) return;
    if (pendingInitialUnreadScrollRef.current) {
      if (filteredMessages.length === 0) return;
      pendingInitialUnreadScrollRef.current = false;
      if (unreadStartIndexRef.current >= 0) {
        autoReadHoldRef.current = true;
        isPinnedToBottomRef.current = false;
        messageVirtualizerRef.current.scrollToIndex(unreadStartIndexRef.current, {
          align: 'center',
        });
        requestAnimationFrame(() => {
          updateScrollButtonVisibility();
        });
        return;
      }
    }
    if (isPinnedToBottomRef.current) {
      messageVirtualizerRef.current.scrollToEnd();
    }
    requestAnimationFrame(() => {
      const dist = updateScrollButtonVisibility();
      if (dist !== undefined) applyNearBottomReadState(dist, 'message-follow');
    });
  }, [filteredMessages.length, isActive, updateScrollButtonVisibility, applyNearBottomReadState]);

  // Outer shell scroll (when the message list box does not overflow on its own)
  useEffect(() => {
    if (!isActive) return;
    const root = outerScrollMetricsRootRef?.current;
    if (!root) return;
    const onOuterScroll = () => {
      const userScroll = userScrollIntentRef.current;
      if (userScroll) markUserScrollIntent();
      const dist = updateScrollButtonVisibility();
      if (dist !== undefined) applyNearBottomReadState(dist, userScroll ? 'scroll' : 'near-bottom');
    };
    root.addEventListener('scroll', onOuterScroll, { passive: true });
    return () => {
      root.removeEventListener('scroll', onOuterScroll);
    };
  }, [
    applyNearBottomReadState,
    isActive,
    markUserScrollIntent,
    outerScrollMetricsRootRef,
    updateScrollButtonVisibility,
  ]);

  useEffect(() => {
    if (!isActive) return;
    const root = outerScrollMetricsRootRef?.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    const scheduler = createCoalescedFrameScheduler(() => {
      updateScrollButtonVisibility();
    });
    const ro = new ResizeObserver(() => {
      scheduler.schedule();
    });
    ro.observe(root);
    return () => {
      ro.disconnect();
      scheduler.cancel();
    };
  }, [isActive, outerScrollMetricsRootRef, updateScrollButtonVisibility]);

  // Owns all tab/view-switch scrolling. Distinguishes a tab return (isActive
  // false→true) from a genuine view switch while already active (channel/DM
  // change bumps triggerScrollToUnread): a tab return restores the
  // position/pin-state snapshotted on exit; a view switch scrolls to the
  // unread divider or end. These used to be two separate effects that both
  // reacted to `isActive`, so a tab return fired the view-switch scroll too
  // and the restore immediately clobbered it (visible as a jump).
  useLayoutEffect(() => {
    const el = scrollContainerRef.current;
    const wasActive = wasActiveRef.current;
    wasActiveRef.current = isActive;
    if (isActive && wasActive && el) {
      lastKnownScrollTopRef.current = el.scrollTop;
    }

    if (!isActive) {
      if (el) {
        // The parent panel gets `hidden` in this commit before layout effects run, so reading
        // `el.scrollTop` here returns 0 and would discard the user's scroll position.
        savedScrollTopRef.current = lastKnownScrollTopRef.current;
        savedWasPinnedToBottomRef.current = isPinnedToBottomRef.current;
      }
      return;
    }

    if (!wasActive) {
      const hasUnread = hasUnreadInCurrentViewRef.current;
      if (hasUnread) {
        autoReadHoldRef.current = true;
        isPinnedToBottomRef.current = false;
        if (el && savedScrollTopRef.current !== null) {
          el.scrollTop = savedScrollTopRef.current;
          lastKnownScrollTopRef.current = savedScrollTopRef.current;
        }
        savedScrollTopRef.current = null;
        savedWasPinnedToBottomRef.current = false;
        return;
      }
      if (savedScrollTopRef.current !== null) {
        if (savedWasPinnedToBottomRef.current) {
          messageVirtualizerRef.current.scrollToEnd();
          isPinnedToBottomRef.current = true;
        } else if (el) {
          el.scrollTop = savedScrollTopRef.current;
          lastKnownScrollTopRef.current = savedScrollTopRef.current;
        }
        savedScrollTopRef.current = null;
        savedWasPinnedToBottomRef.current = false;
      }
      return;
    }

    if (triggerScrollToUnread === 0) return; // skip initial mount
    if (unreadStartIndex >= 0) {
      messageVirtualizerRef.current.scrollToIndex(unreadStartIndex, { align: 'center' });
      isPinnedToBottomRef.current = false;
    } else if (filteredMessages.length === 0 && (persistedLastReadRef.current[readKey] ?? 0) > 0) {
      // Async hydration (MeshCore DB load / device connect): keep the stored watermark and
      // position once the message list actually arrives instead of scrolling an empty list.
      pendingInitialUnreadScrollRef.current = true;
      return;
    } else {
      messageVirtualizerRef.current.scrollToEnd();
      isPinnedToBottomRef.current = true;
    }
    requestAnimationFrame(() => {
      const dist = updateScrollButtonVisibility();
      // When unread messages fit without scrolling, handleScroll never fires, so
      // check here and mark read if the user is already at the bottom.
      if (dist !== undefined && dist < 50) applyNearBottomReadState(dist, 'view-switch');
    });
    // Only scroll on explicit view-switch trigger — not when message list or virtualizer updates.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- triggerScrollToUnread is the sole scroll intent
  }, [triggerScrollToUnread, isActive]);

  useEffect(() => {
    if (!isActive) return;
    requestAnimationFrame(() => {
      updateScrollButtonVisibility();
    });
  }, [isActive, viewKey, updateScrollButtonVisibility]);

  const scrollToUnreadOrBottom = useCallback(() => {
    const el = scrollContainerRef.current;
    autoReadHoldRef.current = false;
    if (unreadStartIndex >= 0) {
      isPinnedToBottomRef.current = false;
      if (el) {
        const onEnd = () => {
          el.removeEventListener('scrollend', onEnd);
          const dist = getDistFromChatBottom(
            el,
            messagesEndRef.current,
            outerScrollMetricsRootRef?.current ?? null,
          );
          if (dist !== null) applyNearBottomReadState(dist, 'scroll');
        };
        el.addEventListener('scrollend', onEnd, { once: true });
      }
      messageVirtualizerRef.current.scrollToIndex(unreadStartIndex, {
        align: 'start',
        behavior: 'smooth',
      });
      requestAnimationFrame(() => {
        const dist = getDistFromChatBottom(
          el,
          messagesEndRef.current,
          outerScrollMetricsRootRef?.current ?? null,
        );
        if (dist !== null && dist < 50) applyNearBottomReadState(dist, 'scroll');
      });
    } else {
      messageVirtualizerRef.current.scrollToEnd({ behavior: 'smooth' });
      isPinnedToBottomRef.current = true;
      // Already at the bottom: a no-op scroll will not emit an event to clear the button.
      const dist = updateScrollButtonVisibility();
      if (dist !== undefined) applyNearBottomReadState(dist, 'near-bottom');
    }
  }, [
    applyNearBottomReadState,
    outerScrollMetricsRootRef,
    unreadStartIndex,
    updateScrollButtonVisibility,
  ]);

  const scrollToQuotedParent = useCallback(
    (replyKey: number) => {
      const index = findMessageIndexByKey(filteredMessages, replyKey);
      if (index < 0) return;
      isPinnedToBottomRef.current = false;
      messageVirtualizerRef.current.scrollToIndex(index, { align: 'center', behavior: 'smooth' });
    },
    [filteredMessages],
  );

  const scrollToQuotedParentByHash = useCallback(
    (replyToHash: string) => {
      const index = findMessageIndexByReticulumHash(filteredMessages, replyToHash);
      if (index < 0) return;
      isPinnedToBottomRef.current = false;
      messageVirtualizerRef.current.scrollToIndex(index, { align: 'center', behavior: 'smooth' });
    },
    [filteredMessages],
  );

  const closeSearch = useCallback(() => {
    setShowSearch(false);
    setSearchQuery('');
  }, []);

  const toggleSearch = useCallback(() => {
    setShowSearch((open) => {
      if (open) setSearchQuery('');
      return !open;
    });
  }, []);

  const closeWordFilter = useCallback(() => {
    const el = wordFilterDetailsRef.current;
    if (el) el.open = false;
    setShowWordFilter(false);
  }, []);

  const toggleWordFilter = useCallback(() => {
    const el = wordFilterDetailsRef.current;
    if (!el) {
      setShowWordFilter((open) => !open);
      return;
    }
    el.open = !el.open;
  }, []);

  // Settings-search / requestOpenSetting: open the word-filter details so anchors exist & reveal.
  useEffect(
    () =>
      subscribeOpenSettingRequests((request) => {
        if (!request.id.startsWith('chat.wordFilter')) return;
        const el = wordFilterDetailsRef.current;
        if (el) el.open = true;
        setShowWordFilter(true);
      }),
    [],
  );

  // Escape key handler
  useEffect(() => {
    if (!isActive) return;
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Escape belongs to an open modal (a confirm, for one), not to the chat behind it:
        // otherwise it would also leave the DM. The target check still holds when the modal
        // handled the key first and has already unmounted.
        const target = e.target instanceof Element ? e.target : null;
        if (target?.closest('[aria-modal="true"]') || document.querySelector('[aria-modal="true"]'))
          return;
        const reactionPickerWasOpen = reactionCapturePendingRef.current;
        setPickerOpenFor(null);
        clearReactionCaptureRef.current({ refocusComposer: true });
        // Dismissing the reaction picker must not also leave the DM or close search.
        if (reactionPickerWasOpen) return;
        if (replyTo) {
          setReplyTo(null);
        } else if (filterSender != null) {
          setFilterSender(null);
        } else if (showDatePicker) {
          setShowDatePicker(false);
        } else if (showWordFilter) {
          closeWordFilter();
        } else if (showSearch) {
          closeSearch();
        } else if (viewMode === 'dm' && !dmOnlyChat) {
          setViewMode('channels');
        }
      }
    };
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('keydown', handleEscape);
    };
  }, [
    isActive,
    dmOnlyChat,
    closeSearch,
    closeWordFilter,
    showSearch,
    showWordFilter,
    viewMode,
    replyTo,
    filterSender,
    showDatePicker,
  ]);

  useEffect(() => {
    if (showSearch) {
      searchInputRef.current?.focus();
    }
  }, [showSearch]);

  /** Live send for one chunk; resolves to the send id (Reticulum pending store id) when any. */
  const sendChunkForResult = useCallback(
    async (text: string, opts?: ChatComposerSendOpts): Promise<string | null | undefined> => {
      const sendChannel = channel;
      const destination = viewMode === 'dm' && activeDmNode != null ? activeDmNode : undefined;
      if (dmOnlyChat && destination == null) {
        const message = t('chatPanel.selectDmFirst');
        setChatActionError({ message, viewKey });
        throw new Error(message);
      }
      if (channelSendBlockedUntilDump && destination == null) {
        const message = t('chatPanel.channelDumpPending');
        setChatActionError({ message, viewKey });
        throw new Error(message);
      }
      if (
        protocol === 'meshcore' &&
        opts?.replyId != null &&
        meshcorePayloadIsTapbackEmojiOnly(text)
      ) {
        // The user can have changed the channel since they picked the message.
        await onReact(text, opts.replyId, replyTo?.channel ?? sendChannel);
        return undefined;
      }
      let sendResult: string | null | undefined;
      const doSend = async () => {
        sendResult = await Promise.resolve(
          onSend(text, sendChannel, destination, opts?.replyHash ?? opts?.replyId ?? undefined),
        );
      };
      if (applyMeshcoreFloodScopeHashtag) {
        try {
          await withMeshcoreFloodScopeOverride(
            applyMeshcoreFloodScopeHashtag,
            meshcoreFloodScopeHashtag,
            opts?.floodScopeOverride,
            doSend,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : '';
          if (msg === 'meshcore.errors.floodScopeBusy') {
            setChatActionError({ message: t('meshcore.errors.floodScopeBusy'), viewKey });
            throw new Error(t('meshcore.errors.floodScopeBusy'));
          }
          throw err;
        }
        return sendResult;
      }
      await doSend();
      return sendResult;
    },
    [
      activeDmNode,
      applyMeshcoreFloodScopeHashtag,
      channel,
      channelSendBlockedUntilDump,
      dmOnlyChat,
      meshcoreFloodScopeHashtag,
      onReact,
      onSend,
      protocol,
      replyTo?.channel,
      t,
      viewKey,
      viewMode,
    ],
  );

  const handleSendChunk = useCallback(
    async (text: string, opts?: ChatComposerSendOpts): Promise<void> => {
      await sendChunkForResult(text, opts);
    },
    [sendChunkForResult],
  );

  const handleReact = async (
    glyph: string,
    packetId: number,
    msgChannel: number,
    opts?: { keepCaptureFocus?: boolean },
  ) => {
    if (channelSendBlockedUntilDump && msgChannel !== -1) {
      clearReactionCapture({ refocusComposer: true });
      setPickerOpenFor(null);
      return;
    }
    // Match handleSend: UI uses channel -1 as "primary"; Meshtastic send expects 0. MeshCore finds the
    // message by its time and channel, and -1 means a direct one.
    const sendChannel = msgChannel === -1 && protocol !== 'meshcore' ? 0 : msgChannel;
    // Native macOS/Windows capture keeps focus on the hidden input until the OS insertion
    // settles; the caller clears it on the next frame so a duplicate insertion is swallowed
    // instead of landing in the composer (Chromium issue 40794925).
    if (!opts?.keepCaptureFocus) {
      clearReactionCapture({ refocusComposer: true });
    }
    setPickerOpenFor(null);
    setChatActionError(null);
    try {
      console.debug('[ChatPanel] handleReact', glyph, packetId, sendChannel);
      await onReact(glyph, packetId, sendChannel);
    } catch (err) {
      console.error('mcL0393 [ChatPanel] React failed: ' + errLikeToLogString(err));
      // Do not restore a banner if Chat was left while the reaction was in flight.
      if (!isActiveRef.current) return;
      setChatActionError({
        message: translateChatSendError(t, err, { fallbackKey: 'chatPanel.reactionFailed' }),
        viewKey,
      });
    }
  };
  handleReactRef.current = handleReact;

  // Open a DM tab for a node
  const openDmTo = useCallback((nodeNum: number) => {
    setOpenDmTabs((prev) => (prev.includes(nodeNum) ? prev : [...prev, nodeNum]));
    setDismissedDmTabs((prev) => {
      if (!(nodeNum in prev)) return prev;
      return withoutDmNode(prev, nodeNum);
    });
    setActiveDmNode(nodeNum);
    setViewMode('dm');
    // DM tab / switcher buttons keep focus after click; move caret into the composer.
    queueMicrotask(() => {
      composerInputRef.current?.focus();
    });
  }, []);

  const submitDmByAddress = useCallback(() => {
    const parsed = parseReticulumDestinationInput(dmAddressInput);
    if (!parsed) {
      setDmAddressError(t('chatPanel.dmAddressInvalid'));
      return;
    }
    setDmAddressError(null);
    try {
      const nodeId = openReticulumDmFromHash(parsed);
      setDmAddressInput('');
      openDmTo(nodeId);
    } catch (e) {
      if (e instanceof ReticulumChatMissingLxmfError) {
        setDmAddressError(t('chatPanel.reticulumChatNeedsLxmfDelivery'));
        return;
      }
      console.warn('mcL0394 [ChatPanel] open DM by address failed ' + errLikeToLogString(e));
      setDmAddressError(t('chatPanel.dmAddressInvalid'));
    }
  }, [dmAddressInput, openDmTo, t]);

  // Close a DM tab
  const closeDmTab = useCallback(
    (nodeNum: number) => {
      setOpenDmTabs((prev) => prev.filter((n) => n !== nodeNum));
      if (inferredDmTabSet.has(nodeNum) || (dmUnreadCounts.get(nodeNum) ?? 0) > 0) {
        const dmCount = inferredDmTabs.get(nodeNum) ?? 0;
        setDismissedDmTabs((prev) => ({ ...prev, [nodeNum]: dmCount }));
        const dmViewKey = `dm:${nodeNum}`;
        const peerMessages = regularMessages.filter((m) => {
          if (protocol === 'reticulum') {
            return reticulumMessageMatchesDmPeer(
              m,
              normalizeReticulumNodeId(nodeNum),
              ownNodeIdSet,
            );
          }
          return resolveDmPeer(m) === nodeNum;
        });
        const latest = latestChatReadMs(peerMessages);
        if (latest > 0) {
          setPersistedLastRead((prev) => mergeReadWatermarks(prev, [[dmViewKey, latest]]));
        }
      }
      if (activeDmNode === nodeNum) {
        const remaining = visibleDmTabs.filter((n) => n !== nodeNum);
        if (remaining.length > 0) {
          setActiveDmNode(remaining[remaining.length - 1]);
        } else {
          setActiveDmNode(null);
          setViewMode(dmOnlyChat ? 'dm' : 'channels');
        }
      }
    },
    [
      activeDmNode,
      dmOnlyChat,
      dmUnreadCounts,
      inferredDmTabSet,
      inferredDmTabs,
      ownNodeIdSet,
      protocol,
      regularMessages,
      resolveDmPeer,
      visibleDmTabs,
    ],
  );

  function msgStarId(msg: ChatMessage): string {
    return msg.id != null ? String(msg.id) : `${msg.timestamp}-${msg.packetId ?? 'x'}`;
  }

  const toggleMuteView = useCallback(
    (vk: string) => {
      setMutedViews((prev) => {
        const next = new Set(prev);
        if (next.has(vk)) {
          next.delete(vk);
        } else {
          next.add(vk);
        }
        return next;
      });
    },
    [setMutedViews],
  );

  const toggleStar = useCallback(
    (msg: ChatMessage) => {
      const starId = msgStarId(msg);
      updateStarred((prev) => {
        if (prev.some((s) => s.starId === starId)) return prev.filter((s) => s.starId !== starId);
        const entry: StarredMessage = {
          starId,
          timestamp: msg.timestamp,
          payload: msg.payload,
          sender_name: msg.sender_name ?? '',
          sender_id: msg.sender_id,
          viewKey,
          channel: msg.channel,
          to: msg.to ?? null,
          starredAt: Date.now(),
        };
        return [...prev, entry];
      });
    },
    [updateStarred, viewKey],
  );

  function formatTime(ts: number): string {
    return formatDisplayTime(ts, { use24Hour: use24HourTime });
  }

  /** The sender's time; with the sender's date when that differs from the arrival day. */
  function formatBubbleTime(msg: ChatMessage): string {
    const time = formatTime(msg.timestamp);
    return chatSentOnAnotherDay(msg) ? `${formatIsoDate(msg.timestamp)} ${time}` : time;
  }

  function formatFullTimestamp(ts: number): string {
    return formatIsoDateTime(ts);
  }

  /** Flat reaction rows for a message key (chronological as stored). */
  function getReactionRows(parentMsg: ChatMessage) {
    const lookupKeys = reactionLookupKeysForParentMessage(parentMsg);
    const seen = new Set<string>();
    const rows: {
      emoji: number;
      payload: string;
      sender_id: number;
      sender_name: string;
      id?: number;
    }[] = [];
    for (const key of lookupKeys) {
      for (const row of reactionsByParentKey.get(key) ?? []) {
        const dedupeKey = `${row.sender_id}|${row.emoji}|${row.payload.trim()}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);
        rows.push(row);
      }
    }
    return rows;
  }

  // Pre-compute day separator indices (avoids mutable variable during render). Rows are in arrival
  // order, so separators follow the arrival day; a bubble from another sender day shows its date.
  const daySeparatorIndices = useMemo(() => {
    const indices = new Set<number>();
    let prevDayKey = '';
    for (let i = 0; i < filteredMessages.length; i++) {
      const dayKey = getChatDayKey(chatReceivedAtMs(filteredMessages[i]));
      if (dayKey !== prevDayKey) {
        indices.add(i);
        prevDayKey = dayKey;
      }
    }
    return indices;
  }, [filteredMessages]);

  // Linux reaction picker — attach emoji-click on the <emoji-picker> web component
  useEffect(() => {
    if (!pickerOpenFor) return;
    const el = reactionPickerRef.current;
    if (!el) return;
    const handler = (e: Event) => {
      if (!reactionCapturePendingRef.current) return;
      const target = reactionPickerTarget.current;
      if (!target) return;
      const unicode = emojiUnicodeFromEvent(e);
      if (!unicode) return;
      const parsed = reactionGlyphFromPicker(unicode);
      if (parsed) {
        void handleReactRef.current?.(parsed.glyph, target.id, target.channel);
      }
    };
    el.addEventListener('emoji-click', handler);
    return () => {
      el.removeEventListener('emoji-click', handler);
    };
  }, [pickerOpenFor]);

  // macOS/Windows reaction picker — intercept emoji inserted into hidden input by showEmojiPanel()
  useEffect(() => {
    const el = reactionHiddenInputRef.current;
    if (!el) return;
    const handler = () => {
      const unicode = el.value;
      // Always consume the inserted value so a duplicate OS delivery cannot linger.
      el.value = '';
      if (!reactionCapturePendingRef.current || !unicode) return;
      const parsed = reactionGlyphFromPicker(unicode);
      const target = reactionPickerTarget.current;
      if (parsed && target && isReactionPickerEmojiGlyph(parsed.glyph)) {
        // Chromium can deliver the native panel insertion more than once (Windows #40794925).
        // Mark the capture consumed but keep focus here until the next frame, so any duplicate
        // lands in this hidden input instead of the composer.
        reactionCapturePendingRef.current = false;
        reactionPickerTarget.current = null;
        requestAnimationFrame(() => {
          clearReactionCaptureRef.current({ refocusComposer: true });
        });
        void handleReactRef.current?.(parsed.glyph, target.id, target.channel, {
          keepCaptureFocus: true,
        });
      }
    };
    const onBlur = () => {
      clearReactionCaptureRef.current();
    };
    el.addEventListener('input', handler);
    el.addEventListener('blur', onBlur);
    return () => {
      el.removeEventListener('input', handler);
      el.removeEventListener('blur', onBlur);
    };
  }, []);

  useEffect(() => {
    const onWindowFocus = () => {
      if (reactionCapturePendingRef.current) {
        clearReactionCapture({ refocusComposer: true });
      }
    };
    window.addEventListener('focus', onWindowFocus);
    return () => {
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [clearReactionCapture]);

  const reticulumDmDestinationHash = useMemo(() => {
    if (protocol !== 'reticulum' || activeDmNode == null) return null;
    return resolveReticulumDmFaceHash(
      activeDmNode,
      nodes.get(activeDmNode)?.reticulum_destination_hash,
    );
  }, [activeDmNode, nodes, protocol]);

  const aiEnabled = useAiSummaryStore((s) => s.status?.enabled === true);
  const mecpBlockedSenders = useMecpBlockStore((s) => s.blocked);
  const wordFilterActiveForSummary =
    !revealWordFiltered &&
    wordFilterEnabled &&
    wordFilterWords.length > 0 &&
    !wordFilterDisabledConversations.has(wordFilterConversationKey);
  const summaryMessages = useMemo(() => {
    touch(mecpBlockedSenders);
    return aiEnabled
      ? viewMessages
          .filter((m) => {
            if (
              wordFilterActiveForSummary &&
              !isMecpMessage(m.payload) &&
              messageMatchesWordFilter(m.payload, wordFilterWords)
            ) {
              return false;
            }
            if (isChatMessageSenderBlocked(protocol, m, myNodeNum)) return false;
            if (
              isMecpMessage(m.payload) &&
              isMecpSenderBlocked(protocol, String(m.sender_id), m.reticulum_sender_hash)
            ) {
              return false;
            }
            return true;
          })
          .map((m) => {
            // MeshCom history merge keys on full from_call — prefer registry callsign over any
            // short_name-style display (never collapse distinct calls to a 4-char prefix).
            const meshcomSender =
              protocol === 'meshcom'
                ? meshcomCallForNodeId(m.sender_id) || m.sender_name || ''
                : m.sender_name;
            return {
              at: m.timestamp,
              // Catch up picks "since last read" lines by arrival, like the read mark, and skips the
              // rows the unread counts skip.
              order: chatSummaryOrderMs(m),
              sender: meshcomSender.slice(0, 120),
              body: m.payload,
            };
          })
      : [];
  }, [
    aiEnabled,
    mecpBlockedSenders,
    myNodeNum,
    protocol,
    viewMessages,
    wordFilterActiveForSummary,
    wordFilterWords,
  ]);
  const includeHistoryMessageForSummary = useCallback(
    (message: { senderId?: number | null; sender: string; body: string }) => {
      touch(mecpBlockedSenders);
      if (
        viewMode === 'channels' &&
        weatherHideInChannels &&
        isWeatherPost({ sender_id: message.senderId ?? -1, payload: message.body }, weatherConfig)
      ) {
        return false;
      }
      if (
        wordFilterActiveForSummary &&
        !isMecpMessage(message.body) &&
        messageMatchesWordFilter(message.body, wordFilterWords)
      ) {
        return false;
      }
      const historySenderId = message.senderId ?? 0;
      const historyChannel = viewMode === 'dm' ? -1 : channel;
      const historyReticulumHash =
        protocol === 'reticulum' && viewMode === 'dm' && !isOwnNode(historySenderId)
          ? (reticulumDmDestinationHash ?? undefined)
          : undefined;
      if (
        isChatMessageSenderBlocked(
          protocol,
          {
            sender_id: historySenderId,
            sender_name: message.sender,
            channel: historyChannel,
            reticulum_sender_hash: historyReticulumHash,
          },
          myNodeNum,
        )
      ) {
        return false;
      }
      if (
        isMecpMessage(message.body) &&
        isMecpSenderBlocked(protocol, String(historySenderId), historyReticulumHash)
      ) {
        return false;
      }
      return true;
    },
    [
      channel,
      isOwnNode,
      mecpBlockedSenders,
      myNodeNum,
      protocol,
      reticulumDmDestinationHash,
      viewMode,
      weatherConfig,
      weatherHideInChannels,
      wordFilterActiveForSummary,
      wordFilterWords,
    ],
  );
  const summary = useConversationSummary({
    key: `${identityId ?? protocol}:${protocol}:${viewKey}:${viewMode === 'channels' && (protocol === 'meshtastic' || protocol === 'meshcore') ? (getLiveChannelKey(protocol, channel) ?? '') : ''}`,
    label: viewMode === 'dm' ? getDmLabel(activeDmNode ?? 0) : `#${channel}`,
    protocol,
    surface: viewMode === 'dm' ? 'dm' : 'channel',
    messages: summaryMessages,
    includeHistoryMessage: includeHistoryMessageForSummary,
    watermark: unreadDividerTimestamp || persistedLastRead[readKey] || 0,
    watermarkClock: 'arrival',
    available: viewMode === 'channels' || (viewMode === 'dm' && activeDmNode != null),
    history: {
      protocol,
      surface: viewMode === 'dm' ? 'dm' : 'channel',
      channel,
      peerId: activeDmNode ?? undefined,
      ownNodeIds: [...ownNodeIdSet],
      radioNodeId:
        (protocol === 'meshtastic' || protocol === 'meshcore') && myNodeNum > 0
          ? myNodeNum
          : undefined,
      identityId: protocol === 'meshcom' ? meshcomPersistIdentityId() : (identityId ?? undefined),
      peerHash:
        reticulumDmDestinationHash ??
        (protocol === 'meshcom' && viewMode === 'dm' && activeDmNode != null
          ? meshcomCallForNodeId(activeDmNode) ||
            nodes.get(activeDmNode)?.long_name?.trim() ||
            undefined
          : undefined),
      channelKey:
        viewMode === 'channels' && (protocol === 'meshtastic' || protocol === 'meshcore')
          ? (getLiveChannelKey(protocol, channel) ?? undefined)
          : undefined,
    },
  });

  const isDmMode = viewMode === 'dm' && activeDmNode != null;
  const nowMs = useNowMs(isDmMode);
  const dmNodeName = activeDmNode != null ? getDmLabel(activeDmNode) : '';
  const { openMenu: openTransferMenu, menu: transferMenu } = useReticulumPeerTransferMenu();

  /** MeshCom: body UTF-8 budget after `{addr}` overhead (UDP also caps at EXTUDP 150). */
  const meshcomComposerPayloadLimit = useMemo(() => {
    if (protocol !== 'meshcom') return undefined;
    const dmCall =
      viewMode === 'dm' && activeDmNode != null
        ? meshcomCallForNodeId(activeDmNode) ||
          nodes.get(activeDmNode)?.long_name?.trim() ||
          undefined
        : undefined;
    return meshcomBodyBudgetForChat({
      channelIndex: viewMode === 'dm' ? undefined : channel,
      destinationCallsign: dmCall,
      capExtUdp: connectionType === 'udp',
    });
  }, [protocol, viewMode, activeDmNode, nodes, channel, connectionType]);

  const effectiveComposerPayloadLimit = meshcomComposerPayloadLimit ?? composerPayloadLimit;

  const reticulumDmBoundHash = useMemo(() => {
    if (protocol !== 'reticulum' || activeDmNode == null) return null;
    return resolveReticulumDmBoundDestinationHash(
      activeDmNode,
      nodes.get(activeDmNode)?.reticulum_destination_hash,
    );
  }, [activeDmNode, nodes, protocol]);

  /** Voice dial: prefer telephony dest when Chat has no LXMF face; else LXMF / bound hash. */
  const reticulumDmVoiceDialHash = useMemo(() => {
    if (protocol !== 'reticulum' || activeDmNode == null) return null;
    // Touch Map size so telephony-only → LXMF activity flips dial hash.
    if (reticulumIdentityActivityByDestination.size < 0) return null;
    if (reticulumDmBoundHash && isReticulumTelephonyOnlyDestination(reticulumDmBoundHash)) {
      return reticulumDmBoundHash;
    }
    return reticulumDmDestinationHash ?? reticulumDmBoundHash;
  }, [
    activeDmNode,
    protocol,
    reticulumDmBoundHash,
    reticulumDmDestinationHash,
    reticulumIdentityActivityByDestination,
  ]);

  const reticulumDmMissingLxmf = useMemo(() => {
    if (protocol !== 'reticulum' || activeDmNode == null) return false;
    // Touch Map size so LXMF activity updates re-evaluate telephony-only banners.
    if (reticulumIdentityActivityByDestination.size < 0) return false;
    const raw = reticulumDmBoundHash;
    if (!raw) return false;
    return resolveReticulumChatLxmfDestination(raw).status === 'missing_lxmf';
  }, [activeDmNode, protocol, reticulumDmBoundHash, reticulumIdentityActivityByDestination]);

  const peerAppearanceByHash = useReticulumPeerStore((s) =>
    reticulumChatLive ? s.peerAppearanceByHash : EMPTY_RETICULUM_PEER_APPEARANCES,
  );

  const reticulumDmPeerHops = useReticulumPeerStore((s) => {
    if (!reticulumChatLive) return null;
    const keyHash = reticulumDmDestinationHash ?? reticulumDmBoundHash;
    if (!keyHash) return null;
    const key = keyHash.replace(/[^0-9a-f]/gi, '').toLowerCase();
    const peer = s.contacts.get(key) ?? s.history.get(key) ?? s.peers.get(key);
    return peer?.hops ?? null;
  });

  const reticulumDmIdentityHash = useReticulumPeerStore((s) => {
    if (!reticulumChatLive) return null;
    const keyHash = reticulumDmDestinationHash ?? reticulumDmBoundHash ?? reticulumDmVoiceDialHash;
    if (!keyHash) return null;
    return s.getPeer(keyHash)?.identity_hash ?? null;
  });

  const reticulumDmResolvedIdentityHash = useMemo(() => {
    if (protocol !== 'reticulum') return null;
    if (reticulumDmIdentityHash) return reticulumDmIdentityHash;
    const keyHash = reticulumDmDestinationHash ?? reticulumDmBoundHash;
    if (!keyHash) return null;
    const rows = reticulumIdentityActivityByDestination.get(
      keyHash.replace(/[^0-9a-f]/gi, '').toLowerCase(),
    );
    for (const row of rows ?? []) {
      const id = row.identity_hash?.replace(/[^0-9a-f]/gi, '').toLowerCase();
      if (id?.length === 32) return id;
    }
    return null;
  }, [
    protocol,
    reticulumDmBoundHash,
    reticulumDmDestinationHash,
    reticulumDmIdentityHash,
    reticulumIdentityActivityByDestination,
  ]);

  const reticulumOutboundDestStats = useMemo(() => {
    if (protocol !== 'reticulum') {
      return {
        failedOutboundHashes: new Set<string>(),
        deliveredOutboundHashes: new Set<string>(),
      };
    }
    return collectReticulumChatOutboundDestStats(messages, ownNodeIdSet);
  }, [messages, ownNodeIdSet, protocol]);

  const reticulumDmStaleHint = useMemo(() => {
    if (protocol !== 'reticulum' || !reticulumDmDestinationHash) {
      return { status: 'ok' as const };
    }
    const peerStore = useReticulumPeerStore.getState();
    const peers = [
      ...peerStore.peers.values(),
      ...peerStore.contacts.values(),
      ...peerStore.history.values(),
    ];
    const openNorm = reticulumDmDestinationHash.replace(/[^0-9a-f]/gi, '').toLowerCase();
    return resolveReticulumStaleChatDest({
      openHash: reticulumDmDestinationHash,
      activityByDestination: reticulumIdentityActivityByDestination,
      peers,
      failedOutboundHashes: reticulumOutboundDestStats.failedOutboundHashes,
      openHasDelivered: reticulumOutboundDestStats.deliveredOutboundHashes.has(openNorm),
    });
    // reticulumPeersRevision: recompute when peer/contact display names update
    // eslint-disable-next-line react-hooks/exhaustive-deps -- peersRevision intentionally gates getState() reads
  }, [
    protocol,
    reticulumDmDestinationHash,
    reticulumIdentityActivityByDestination,
    reticulumOutboundDestStats,
    reticulumPeersRevision,
  ]);

  const reticulumDmPassiveHops = useMemo(() => {
    if (reticulumDmPeerHops != null) return reticulumDmPeerHops;
    if (activeDmNode == null) return null;
    return nodes.get(activeDmNode)?.hops_away ?? null;
  }, [activeDmNode, nodes, reticulumDmPeerHops]);

  const reticulumDmPathProbe = useReticulumDmPathProbe({
    enabled:
      protocol === 'reticulum' &&
      dmOnlyChat &&
      reticulumStackLive &&
      isDmMode &&
      reticulumDmDestinationHash != null,
    destinationHash: reticulumDmDestinationHash,
    passiveHops: reticulumDmPassiveHops,
  });

  // Jump to date — scroll to first message with matching day key
  const handleJumpToDate = useCallback(
    (dateStr: string) => {
      if (!dateStr) return;
      const [y, m, d] = dateStr.split('-').map(Number);
      const targetKey = `${y}-${m}-${d}`;
      const index = findFirstMessageIndexByDayKey(filteredMessages, targetKey);
      if (index < 0) return;
      isPinnedToBottomRef.current = false;
      messageVirtualizerRef.current.scrollToIndex(index, { align: 'start', behavior: 'smooth' });
      setShowDatePicker(false);
    },
    [filteredMessages],
  );

  const composePlaceholder = useMemo(
    () =>
      dmOnlyChat && activeDmNode == null
        ? t('chatPanel.composePlaceholderSelectDm')
        : isDmMode
          ? t('chatPanel.composePlaceholderDm', { name: dmNodeName })
          : !isConnected
            ? t('chatPanel.composePlaceholderConnectFirst')
            : channelSendBlockedUntilDump
              ? t('chatPanel.composePlaceholderChannelDumpPending')
              : isMqttOnly
                ? t('chatPanel.composePlaceholderMqttOnly')
                : t('chatPanel.composePlaceholderDefault'),
    [
      activeDmNode,
      channelSendBlockedUntilDump,
      dmOnlyChat,
      dmNodeName,
      isConnected,
      isDmMode,
      isMqttOnly,
      t,
    ],
  );

  const renderDmTabList = (children: ReactNode) =>
    dmOnlyChat ? (
      <WrappingChannelList kind="dms" activeKey={viewMode === 'dm' ? activeDmNode : null}>
        {children}
      </WrappingChannelList>
    ) : (
      <ScrollStrip
        aria-label={t('chatPanel.dms')}
        activeKey={viewMode === 'dm' ? activeDmNode : null}
        className="flex-1"
      >
        {children}
      </ScrollStrip>
    );

  const channelOrderItems = channels.map((ch) => ({ id: String(ch.index), name: ch.name }));
  const channelOrder = useChatOrder(
    chatOrderScope != null ? `${chatOrderScope}:channels` : null,
    channelOrderItems,
  );
  // Display order only, like the Order chats dialog. Pinned chips keep pin order, so they are
  // neither dragged nor drop targets.
  const channelDrag = useChipDragReorder({
    scope: chatOrderScope != null ? `${chatOrderScope}:channels` : `${protocol}:pending:channels`,
    canMove: (id) => !conversationPins.pinned.has(`ch:${id}`),
    onMove: (id, target, side) => {
      const next = moveChatOrderId(channelOrder.ids, id, target, side);
      if (!next) return false;
      channelOrder.save(next);
      return true;
    },
  });
  const dmOrderItems = visibleDmTabs.map((id) => ({ id: String(id), name: getDmLabel(id) }));
  const dmOrder = useChatOrder(
    chatOrderScope != null ? `${chatOrderScope}:dms` : null,
    dmOrderItems,
  );
  const orderedDmTabs = filterArchived(
    orderPinnedFirst(dmOrder.ids.map(Number), (id) => `dm:${id}`, conversationPins.pinnedOrder),
    (id) => `dm:${id}`,
    conversationPins.archivedOrder,
    {
      showArchived: showArchivedConversations,
      keep: (key) =>
        (viewMode === 'dm' && key === `dm:${activeDmNode}`) ||
        (dmUnreadCounts.get(Number(key.slice(3))) ?? 0) > 0,
    },
  );
  const channelByIndex = new Map(channels.map((ch) => [ch.index, ch]));
  const orderedChannels = filterArchived(
    orderPinnedFirst(
      channelOrder.ids.flatMap((id) => channelByIndex.get(Number(id)) ?? []),
      (ch) => `ch:${ch.index}`,
      conversationPins.pinnedOrder,
    ),
    (ch) => `ch:${ch.index}`,
    conversationPins.archivedOrder,
    {
      showArchived: showArchivedConversations,
      keep: (key) =>
        (channelViewActive && key === `ch:${channel}`) ||
        (unreadCounts.get(Number(key.slice(3))) ?? 0) > 0,
    },
  );

  const pinnedConversationKeys = conversationPins.pinned;
  const archivedConversationKeys = conversationPins.archived;
  const chatArchivedConversationKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const key of archivedConversationKeys) {
      if (key.startsWith('ch:') || key.startsWith('dm:')) keys.add(key);
    }
    return keys;
  }, [archivedConversationKeys]);
  const toggleConversationPin = conversationPins.togglePin;
  const toggleConversationArchive = conversationPins.toggleArchive;
  const reachCheckBusy = reachCheck.busy;
  const runReachCheck = reachCheck.run;

  const chatToolbarAlwaysActions = useMemo((): ConversationToolbarAlwaysAction[] => {
    const mutedHere = mutedViews.has(viewKey);
    const muteLabel = mutedHere
      ? t('chatPanel.unmuteConversation')
      : t('chatPanel.muteConversation');
    return [
      {
        id: 'search',
        label: t('chatPanel.searchMessages'),
        tooltip: t('chatPanel.searchMessages'),
        pressed: showSearch,
        state: showSearch ? 'active' : 'idle',
        icon: <Search aria-hidden className="h-4 w-4" trigger={parentIconTrigger} size={16} />,
        onClick: toggleSearch,
      },
      {
        id: 'starred',
        label: t('chatPanel.starredMessages'),
        tooltip: t('chatPanel.starredMessages'),
        pressed: viewMode === 'starred',
        state: viewMode === 'starred' ? 'starred' : 'idle',
        icon: (
          <Star
            aria-hidden
            className={`h-4 w-4 ${viewMode === 'starred' ? 'fill-current' : ''}`}
            trigger={parentIconTrigger}
            size={16}
          />
        ),
        onClick: () => {
          setViewMode((v) => (v === 'starred' ? (dmOnlyChat ? 'dm' : 'channels') : 'starred'));
        },
      },
      {
        id: 'mute',
        // Starred reuses the channel view key; muting from that list would mute the channel.
        hidden: viewMode === 'starred',
        label: muteLabel,
        tooltip: muteLabel,
        pressed: mutedHere,
        state: mutedHere ? 'warn' : 'idle',
        icon: mutedHere ? (
          <BellOff aria-hidden className="h-4 w-4" trigger={parentIconTrigger} size={16} />
        ) : (
          <Bell aria-hidden className="h-4 w-4" trigger={parentIconTrigger} size={16} />
        ),
        onClick: () => {
          toggleMuteView(viewKey);
        },
      },
    ];
  }, [
    dmOnlyChat,
    mutedViews,
    parentIconTrigger,
    showSearch,
    t,
    toggleMuteView,
    toggleSearch,
    viewKey,
    viewMode,
  ]);

  const chatToolbarActions = useMemo((): ConversationToolbarAction[] => {
    // Mark unread, pin, and archive apply to an open channel or DM only.
    const threadActionsHidden =
      viewMode !== 'channels' && !(viewMode === 'dm' && activeDmNode != null);
    const pinnedHere = pinnedConversationKeys.has(viewKey);
    const pinLabel = pinnedHere ? t('chatPanel.unpinConversation') : t('chatPanel.pinConversation');
    const archivedHere = archivedConversationKeys.has(viewKey);
    const archiveLabel = archivedHere
      ? t('chatPanel.unarchiveConversation')
      : t('chatPanel.archiveConversation');
    const showArchivedLabel = showArchivedConversations
      ? t('chatPanel.hideArchivedConversations')
      : t('chatPanel.showArchivedConversations', { count: chatArchivedConversationKeys.size });
    const showStoreForward =
      protocol === 'meshtastic' && isConnected && !isMqttOnly && onFetchStoreForwardHistory != null;
    const reachCheckClass = `${conversationToolbarButtonClass()} aria-disabled:cursor-not-allowed aria-disabled:opacity-50`;
    return [
      {
        id: 'jumpToDate',
        label: t('chatPanel.jumpToDate'),
        tooltip: t('chatPanel.jumpToDate'),
        pressed: showDatePicker,
        state: showDatePicker ? 'active' : 'idle',
        icon: <Calendar aria-hidden className="h-4 w-4" trigger={parentIconTrigger} size={16} />,
        onClick: () => {
          setShowDatePicker((open) => !open);
        },
      },
      {
        id: 'storeForward',
        hidden: !showStoreForward,
        label: t('chatPanel.fetchStoreForwardHistory'),
        tooltip: t('chatPanel.fetchStoreForwardHistoryHint'),
        icon: <Clock aria-hidden className="h-4 w-4" trigger={parentIconTrigger} size={16} />,
        onClick: () => {
          if (onFetchStoreForwardHistory == null) return;
          const fetchHistory = onFetchStoreForwardHistory;
          void (async () => {
            setChatActionError(null);
            const result = await fetchHistory();
            if (!result.ok) {
              setChatActionError({
                message: t(`chatPanel.fetchStoreForwardHistoryError.${result.code}`),
                viewKey,
              });
              return;
            }
            addToast(t('chatPanel.fetchStoreForwardHistorySent'), 'success');
          })();
        },
      },
      {
        id: 'reachCheck',
        // aria-disabled, not disabled: the button keeps focus while a check runs, so
        // closing a step returns keyboard focus here. A click while busy is ignored.
        hidden: !showReachCheckButton,
        label: t('reachCheck.toolbarButton'),
        tooltip: t('reachCheck.toolbarHint'),
        ariaBusy: reachCheckBusy ? true : undefined,
        ariaDisabled: reachCheckBusy ? true : undefined,
        className: reachCheckClass,
        icon: <Radar aria-hidden className="h-4 w-4" trigger={parentIconTrigger} size={16} />,
        onClick: runReachCheck,
      },
      {
        id: 'export',
        label: t('chatPanel.exportChat'),
        tooltip: t('chatPanel.exportChat'),
        icon: <Download aria-hidden className="h-4 w-4" trigger={parentIconTrigger} size={16} />,
        onClick: () => {
          void (async () => {
            const exportLoaded = async (): Promise<boolean> => {
              if (filteredMessages.length === 0) return false;
              const msgs: ChatExportMessage[] = filteredMessages.map((m) => ({
                timestamp: m.timestamp,
                sender_name: m.sender_name,
                payload: m.payload,
                channel: m.channel,
                to: m.to,
              }));
              const result = await window.electronAPI.chat.export(msgs);
              return result.success;
            };
            try {
              if (viewMode === 'starred' || viewMode === 'weather') {
                if (!(await exportLoaded())) {
                  setChatActionError({ message: t('chatPanel.exportChatFailed'), viewKey });
                }
                return;
              }
              if (!identityId) {
                if (!(await exportLoaded())) {
                  setChatActionError({ message: t('chatPanel.exportChatFailed'), viewKey });
                }
                return;
              }
              const scope =
                viewMode === 'dm' && activeDmNode != null
                  ? {
                      kind: 'dm' as const,
                      peerNodeId: activeDmNode,
                      peerHash:
                        protocol === 'reticulum'
                          ? nodes.get(activeDmNode)?.reticulum_destination_hash
                          : undefined,
                      peerCallsign:
                        protocol === 'meshcom' ? meshcomCallForNodeId(activeDmNode) : undefined,
                    }
                  : { kind: 'channel' as const, channel };
              const result = await window.electronAPI.chat.exportHistory({
                protocol,
                identityId: protocol === 'meshcom' ? meshcomPersistIdentityId() : identityId,
                scope,
                format: 'jsonl',
              });
              if (result.success || result.reason === 'cancelled') return;
              // Fall back to the loaded window only when full-history export exceeds its
              // row/byte budget. Empty history and write failures stay errors.
              if (result.reason === 'limit') {
                if (!(await exportLoaded())) {
                  setChatActionError({ message: t('chatPanel.exportChatFailed'), viewKey });
                }
                return;
              }
              setChatActionError({ message: t('chatPanel.exportChatFailed'), viewKey });
            } catch (e: unknown) {
              console.warn('mcL0395 [ChatPanel] export failed ' + errLikeToLogString(e));
              setChatActionError({ message: t('chatPanel.exportChatFailed'), viewKey });
            }
          })();
        },
      },
      {
        id: 'wordFilter',
        label: t('wordFilter.toolbar'),
        tooltip: t('wordFilter.toolbar'),
        pressed: showWordFilter,
        state: showWordFilter ? 'active' : 'idle',
        icon: <FunnelX aria-hidden className="h-4 w-4" trigger={parentIconTrigger} size={16} />,
        onClick: toggleWordFilter,
      },
      {
        id: 'globalSearch',
        hidden: onOpenGlobalMessageSearch == null,
        label: t('globalMessageSearch.openFromChat'),
        tooltip: t('globalMessageSearch.openFromChat'),
        icon: <ListFilter aria-hidden className="h-4 w-4" trigger={parentIconTrigger} size={16} />,
        onClick: () => {
          onOpenGlobalMessageSearch?.();
        },
      },
      {
        id: 'markUnread',
        hidden: threadActionsHidden,
        label: t('chatPanel.markUnread'),
        tooltip: t('chatPanel.markUnread'),
        icon: <Mail aria-hidden className="h-4 w-4" trigger={parentIconTrigger} size={16} />,
        onClick: () => {
          // Set watermark just before the newest inbound arrival so it and newer stay
          // unread. Watermark changes alone do not fire notification beeps.
          const newestInbound = latestChatReadMs(
            viewMessages.filter((m) => !isOwnNode(m.sender_id)),
          );
          if (newestInbound <= 0) return;
          const before = newestInbound - 1;
          // Replace (do not merge-up): mark-unread must lower an existing watermark.
          setPersistedLastRead((prev) => {
            if (prev[readKey] === before) return prev;
            recordChatWatermarkChange({
              at: Date.now(),
              protocol,
              viewKey: readKey,
              previous: prev[readKey] ?? 0,
              next: before,
              reason: 'mark-unread',
              active: isActiveRef.current,
              appInactive: isAppWindowInactive(),
              hidden: document.hidden,
              focused: document.hasFocus(),
            });
            return { ...prev, [readKey]: before };
          });
        },
      },
      {
        id: 'pin',
        hidden: threadActionsHidden,
        label: pinLabel,
        tooltip: pinLabel,
        pressed: pinnedHere,
        state: pinnedHere ? 'active' : 'idle',
        icon: pinnedHere ? (
          <PinOff aria-hidden className="h-4 w-4" trigger={parentIconTrigger} size={16} />
        ) : (
          <Pin aria-hidden className="h-4 w-4" trigger={parentIconTrigger} size={16} />
        ),
        onClick: () => {
          if (!toggleConversationPin(viewKey)) {
            setChatActionError({
              message: t('chatPanel.pinConversationFailed'),
              viewKey,
            });
          }
        },
      },
      {
        id: 'archive',
        hidden: threadActionsHidden,
        label: archiveLabel,
        tooltip: archiveLabel,
        pressed: archivedHere,
        state: archivedHere ? 'active' : 'idle',
        icon: archivedHere ? (
          <ArchiveRestore aria-hidden className="h-4 w-4" trigger={parentIconTrigger} size={16} />
        ) : (
          <Archive aria-hidden className="h-4 w-4" trigger={parentIconTrigger} size={16} />
        ),
        onClick: () => {
          if (!toggleConversationArchive(viewKey)) {
            setChatActionError({
              message: t('chatPanel.archiveConversationFailed'),
              viewKey,
            });
          }
        },
      },
      {
        id: 'showArchived',
        hidden: chatArchivedConversationKeys.size === 0,
        label: showArchivedLabel,
        tooltip: showArchivedLabel,
        pressed: showArchivedConversations,
        state: showArchivedConversations ? 'active' : 'idle',
        icon: <Archive aria-hidden className="h-4 w-4" trigger={parentIconTrigger} size={16} />,
        countChip: (
          <span className="text-2xs tabular-nums" aria-hidden="true">
            {chatArchivedConversationKeys.size}
          </span>
        ),
        onClick: () => {
          setShowArchivedConversations((open) => !open);
        },
      },
      {
        id: 'clearDm',
        hidden: viewMode !== 'dm' || activeDmNode == null || onClearDmMessages == null,
        label: t('chatPanel.clearDmMessages'),
        tooltip: t('chatPanel.clearDmMessages'),
        disabled: clearingDm,
        icon: <Trash2 aria-hidden className="h-4 w-4" trigger={parentIconTrigger} size={16} />,
        onClick: () => {
          if (activeDmNode == null) return;
          setDmToClear({
            nodeNum: activeDmNode,
            name: getDmLabel(activeDmNode),
            protocol,
            identityId,
          });
        },
      },
      {
        id: 'weather',
        hidden: dmOnlyChat,
        label: t('weatherFilter.viewAria', { posts: channelWeatherCount }),
        tooltip: t('weatherFilter.viewTooltip'),
        pressed: viewMode === 'weather',
        state: viewMode === 'weather' ? 'active' : 'idle',
        withCount: channelWeatherCount > 0,
        icon: <CloudSun aria-hidden className="h-4 w-4" trigger={parentIconTrigger} size={16} />,
        countChip:
          channelWeatherCount > 0 ? (
            <span
              className="text-2xs tabular-nums"
              data-testid="weather-count-chip"
              aria-hidden="true"
            >
              {channelWeatherCount}
            </span>
          ) : undefined,
        onClick: () => {
          setViewMode((v) => (v === 'weather' ? 'channels' : 'weather'));
        },
      },
    ];
  }, [
    activeDmNode,
    addToast,
    archivedConversationKeys,
    channel,
    chatArchivedConversationKeys,
    channelWeatherCount,
    clearingDm,
    dmOnlyChat,
    filteredMessages,
    getDmLabel,
    identityId,
    isConnected,
    isMqttOnly,
    isOwnNode,
    nodes,
    onClearDmMessages,
    onFetchStoreForwardHistory,
    onOpenGlobalMessageSearch,
    parentIconTrigger,
    pinnedConversationKeys,
    protocol,
    reachCheckBusy,
    readKey,
    runReachCheck,
    showArchivedConversations,
    showDatePicker,
    showReachCheckButton,
    showWordFilter,
    t,
    toggleConversationArchive,
    toggleConversationPin,
    toggleWordFilter,
    viewKey,
    viewMessages,
    viewMode,
  ]);

  /** Reticulum wraps its DM pills in Row 1; LoRa protocols keep the separate DM strip. */
  const dmTabPills = (
    <>
      {!dmOnlyChat && visibleDmTabs.length > 0 && (
        <ChatChannelSwitcher
          kind="dms"
          channels={orderedDmTabs.map((nodeNum) => ({ index: nodeNum, name: getDmLabel(nodeNum) }))}
          unreadCounts={dmUnreadCounts}
          mecpSeverityByIndex={unreadMecpSeverity.dms}
          activeIndex={viewMode === 'dm' ? activeDmNode : null}
          onSelect={openDmTo}
        />
      )}
      {visibleDmTabs.length === 0 ? (
        <span className="text-muted text-xs">
          {t(dmOnlyChat ? 'chatPanel.noDmConversationsReticulum' : 'chatPanel.noDmConversations')}
        </span>
      ) : (
        renderDmTabList(
          orderedDmTabs.map((nodeNum) => {
            const dmUnread = dmUnreadCounts.get(nodeNum) ?? 0;
            const isActiveDm = viewMode === 'dm' && activeDmNode === nodeNum;
            const showDmUnreadBadge = dmUnread > 0;
            const dmLabel = channelButtonLabel(getDmLabel(nodeNum), dmUnread);
            const dmMecpSeverity = unreadMecpSeverity.dms.get(nodeNum);
            const dmMuted = mutedViews.has(`dm:${nodeNum}`);
            const faceHash =
              protocol === 'reticulum'
                ? resolveReticulumDmFaceHash(
                    nodeNum,
                    nodes.get(nodeNum)?.reticulum_destination_hash,
                  )
                : null;
            const appearance = faceHash ? peerAppearanceByHash.get(faceHash) : undefined;
            return (
              <div
                key={`dm-${protocol}-${nodeNum}`}
                data-strip-active={isActiveDm ? 'true' : undefined}
                className={`${chipClass(isActiveDm)} flex items-center gap-1 pr-1! pl-2! ${
                  dmOnlyChat
                    ? 'h-auto! min-h-7 max-w-full rounded-full! py-0.5'
                    : 'shrink-0 rounded-lg!'
                }`}
                onContextMenu={
                  hasRncpTransfer && protocol === 'reticulum' && faceHash
                    ? (e) => {
                        e.preventDefault();
                        const anchor =
                          e.currentTarget.querySelector<HTMLElement>('button') ?? e.currentTarget;
                        openTransferMenu(anchor, {
                          lxmfHash: faceHash,
                          label: getDmLabel(nodeNum),
                          identityId,
                        });
                      }
                    : undefined
                }
              >
                <button
                  type="button"
                  aria-label={
                    showDmUnreadBadge && dmMecpSeverity !== undefined
                      ? `${dmLabel}, ${mecpUnreadLabel(dmMecpSeverity)}`
                      : dmLabel
                  }
                  aria-pressed={isActiveDm}
                  data-dm-unread={showDmUnreadBadge ? dmUnread : 0}
                  className={`inline-flex min-w-0 items-center gap-1 text-left ${
                    dmOnlyChat ? '' : 'max-w-[12rem] truncate'
                  }`}
                  onClick={() => {
                    openDmTo(nodeNum);
                  }}
                  onKeyDown={
                    hasRncpTransfer && protocol === 'reticulum' && faceHash
                      ? (e) => {
                          if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
                            e.preventDefault();
                            openTransferMenu(e.currentTarget, {
                              lxmfHash: faceHash,
                              label: getDmLabel(nodeNum),
                              identityId,
                            });
                          }
                        }
                      : undefined
                  }
                >
                  {protocol === 'reticulum' ? (
                    <ReticulumProfileIconSlot
                      iconName={appearance?.icon_name}
                      iconColor={appearance?.icon_color}
                      destinationHash={faceHash}
                      size={14}
                      className="shrink-0"
                    />
                  ) : null}
                  <span
                    className={`min-w-0 ${
                      dmOnlyChat ? '[overflow-wrap:anywhere] whitespace-normal' : 'truncate'
                    }`}
                  >
                    {getDmLabel(nodeNum)}
                  </span>
                  {conversationPins.pinned.has(`dm:${nodeNum}`) && (
                    <Pin
                      aria-hidden
                      className="text-brand-green h-3 w-3 shrink-0"
                      trigger={parentIconTrigger}
                      size={12}
                      data-testid="conversation-pinned-indicator"
                    />
                  )}
                  {conversationPins.archived.has(`dm:${nodeNum}`) && (
                    <Archive
                      aria-hidden
                      className="text-muted h-3 w-3 shrink-0"
                      trigger={parentIconTrigger}
                      size={12}
                    />
                  )}
                  {botSenders.has(nodeNum) && <BotBadge />}
                  {dmOnlyChat && showDmUnreadBadge && <ChipUnreadBadge count={dmUnread} />}
                  {dmOnlyChat && showDmUnreadBadge && dmMecpSeverity !== undefined && (
                    <MecpUnreadIcon severity={dmMecpSeverity} />
                  )}
                </button>
                {!dmOnlyChat && showDmUnreadBadge && <ChipUnreadBadge count={dmUnread} />}
                {!dmOnlyChat && showDmUnreadBadge && dmMecpSeverity !== undefined && (
                  <MecpUnreadIcon severity={dmMecpSeverity} />
                )}
                <button
                  type="button"
                  onClick={() => {
                    toggleMuteView(`dm:${nodeNum}`);
                  }}
                  aria-label={
                    dmMuted ? t('chatPanel.unmuteConversation') : t('chatPanel.muteConversation')
                  }
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded transition-colors ${
                    dmMuted
                      ? 'text-orange-400 hover:text-orange-300'
                      : 'text-muted hover:text-ink-100'
                  }`}
                  title={
                    dmMuted ? t('chatPanel.unmuteConversation') : t('chatPanel.muteConversation')
                  }
                >
                  {dmMuted ? (
                    <BellOff
                      aria-hidden
                      className="h-3 w-3"
                      trigger={parentIconTrigger}
                      size={12}
                    />
                  ) : (
                    <Bell aria-hidden className="h-3 w-3" trigger={parentIconTrigger} size={12} />
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    closeDmTab(nodeNum);
                  }}
                  aria-label={t('chatPanel.closeDmTab')}
                  className="text-muted hover:text-ink-100 flex h-5 w-5 shrink-0 items-center justify-center rounded"
                  title={t('chatPanel.closeDm')}
                >
                  <X aria-hidden className="h-3 w-3" size={12} />
                </button>
              </div>
            );
          }),
        )
      )}
    </>
  );

  return (
    <div
      data-panel-anchor="Chat"
      className={`flex h-full min-h-0 min-w-0 flex-col ${dmOnlyChat ? 'overflow-y-auto' : ''}`}
    >
      {transferMenu}
      {/* Row 1 — Wrapping channels (or Reticulum DMs) + toolbar utilities */}
      <div
        className={`mb-2 grid min-w-0 shrink-0 grid-cols-1 items-start gap-x-3 gap-y-2 lg:grid-cols-[minmax(0,1fr)_auto] ${
          dmOnlyChat
            ? 'min-h-[7.5rem] grid-rows-[minmax(5rem,1fr)_auto] lg:min-h-[5rem] lg:grid-rows-[minmax(5rem,1fr)]'
            : 'min-h-0 grid-rows-[minmax(0,1fr)_auto] lg:grid-rows-[minmax(0,1fr)]'
        } ${!dmOnlyChat && viewMode === 'dm' ? 'opacity-60' : ''}`}
      >
        <div
          className="flex h-full min-h-0 min-w-0 items-start gap-2"
          data-testid="chat-conversation-row"
        >
          {dmOnlyChat ? (
            dmTabPills
          ) : (
            <>
              <ChatOrderButton
                items={channelOrderItems}
                ids={channelOrder.ids}
                onSave={channelOrder.save}
                orderingEnabled={channelOrder.orderingEnabled}
              />
              <WrappingChannelList activeKey={channelViewActive ? channel : null}>
                {orderedChannels.map((ch) => {
                  const isActiveChannel = channelViewActive && channel === ch.index;
                  // Selection alone does not advance the read watermark.
                  const unread = unreadCounts.get(ch.index) ?? 0;
                  const chMecpSeverity =
                    unread > 0 ? unreadMecpSeverity.channels.get(ch.index) : undefined;
                  const chLabel = channelButtonLabel(ch.name, unread);
                  const chSecurity = channelSecurityByIndex?.get(ch.index);
                  const chSecurityLevel = chSecurity ? channelSecurityLevel(chSecurity) : null;
                  const chSecurityLabel =
                    chSecurityLevel && chSecurityLevel !== 'encrypted'
                      ? t(`channelSecurityBadges.${channelSecurityLevelI18nKey(chSecurityLevel)}`, {
                          channel: ch.name,
                        })
                      : null;
                  const chAriaLabel = [
                    chLabel,
                    chSecurityLabel,
                    chMecpSeverity !== undefined ? mecpUnreadLabel(chMecpSeverity) : null,
                  ]
                    .filter((part): part is string => part != null && part.length > 0)
                    .join(', ');
                  return (
                    <button
                      type="button"
                      // Keyed by channel, not position: a reorder moves chips instead of
                      // remounting them.
                      key={`ch-${ch.index}-${ch.name}`}
                      aria-label={chAriaLabel}
                      aria-pressed={isActiveChannel}
                      data-strip-active={isActiveChannel ? 'true' : undefined}
                      data-channel-unread={unread}
                      {...channelDrag(String(ch.index))}
                      onClick={() => {
                        setViewMode((v) => (v === 'weather' ? 'weather' : 'channels'));
                        selectChannel(ch.index);
                      }}
                      onContextMenu={
                        hasChannelMenu(ch.index)
                          ? (event) => {
                              event.preventDefault();
                              openChannelMenu(event.currentTarget, ch);
                            }
                          : undefined
                      }
                      onKeyDown={
                        hasChannelMenu(ch.index)
                          ? (event) => {
                              if (
                                event.key === 'ContextMenu' ||
                                (event.key === 'F10' && event.shiftKey)
                              ) {
                                event.preventDefault();
                                openChannelMenu(event.currentTarget, ch);
                              }
                            }
                          : undefined
                      }
                      className={`${chipClass(isActiveChannel)} ${CHIP_DRAG_CLASS} inline-flex h-auto min-h-7 max-w-full items-center gap-1 rounded-full! px-2! py-0.5 text-left`}
                    >
                      {!ch.name.startsWith('#') && (
                        <span aria-hidden="true" className="text-muted shrink-0 font-mono">
                          #
                        </span>
                      )}
                      <span className="min-w-0 [overflow-wrap:anywhere] whitespace-normal">
                        {ch.name}
                      </span>
                      {chSecurity && chSecurityLevel ? (
                        <ChannelSecurityBadges
                          channel={chSecurity}
                          label={t(
                            `channelSecurityBadges.${channelSecurityLevelI18nKey(chSecurityLevel)}`,
                            { channel: ch.name },
                          )}
                        />
                      ) : null}
                      {conversationPins.pinned.has(`ch:${ch.index}`) && (
                        <Pin
                          aria-hidden
                          className="text-brand-green h-3 w-3 shrink-0"
                          trigger={parentIconTrigger}
                          size={12}
                          data-testid="conversation-pinned-indicator"
                        />
                      )}
                      {conversationPins.archived.has(`ch:${ch.index}`) && (
                        <Archive
                          aria-hidden
                          className="text-muted h-3 w-3 shrink-0"
                          trigger={parentIconTrigger}
                          size={12}
                        />
                      )}
                      {unread > 0 && <ChipUnreadBadge count={unread} />}
                      {chMecpSeverity !== undefined && <MecpUnreadIcon severity={chMecpSeverity} />}
                    </button>
                  );
                })}
              </WrappingChannelList>
              {meshcoreChannelSources && onSetMeshcoreChannel ? (
                <MeshcoreChatChannelManager
                  channels={meshcoreChannelSources}
                  disabled={meshcoreChannelManagementDisabled}
                  onSetChannel={onSetMeshcoreChannel}
                  onSelectChannel={(index) => {
                    setViewMode('channels');
                    selectChannel(index, { focusComposer: false });
                  }}
                  onRemoveChannel={onDeleteMeshcoreChannel ? askToRemoveChannel : undefined}
                  onImportContactFromQr={onImportContactFromQr}
                />
              ) : null}
              {meshcomGrcListenIds != null ? (
                <MeshComGrcChatManager
                  listenGroupIds={meshcomGrcListenIds}
                  canApplyToDevice={meshcomGrcCanApplyToDevice}
                  disabled={composerDisabled}
                  onSelectChannel={(index) => {
                    setViewMode('channels');
                    selectChannel(index);
                  }}
                  onBookOnDevice={onMeshcomBookGrc}
                />
              ) : null}
              <Menu
                open={channelMenu != null}
                onClose={() => {
                  setChannelMenu(null);
                }}
                anchorRef={channelMenuAnchorRef}
                aria-label={t('chatPanel.channelMenuAria', { name: channelMenu?.name ?? '' })}
                align="start"
                entries={[
                  ...(protocol === 'meshtastic' && channelMenu
                    ? [
                        {
                          id: 'toggle-mesh-beacons',
                          label: t('chatPanel.showMeshBeacons'),
                          description: t('chatPanel.showMeshBeaconsHint'),
                          checked: !meshBeaconHiddenChannels.has(channelMenu.meshBeaconToken),
                          onSelect: () => {
                            useMeshBeaconStore
                              .getState()
                              .setChannelHidden(
                                channelMenu.meshBeaconToken,
                                !meshBeaconHiddenChannels.has(channelMenu.meshBeaconToken),
                              );
                          },
                        },
                      ]
                    : []),
                  ...(onClearChannelMessages
                    ? [
                        {
                          id: 'clear-messages',
                          label: t('chatPanel.clearChannelMessages'),
                          tone: 'danger' as const,
                          onSelect: () => {
                            if (channelMenu) {
                              setChannelToClear({
                                ...channelMenu,
                                channelKey: getLiveChannelKey('meshcore', channelMenu.index),
                              });
                            }
                          },
                        },
                      ]
                    : []),
                  ...(channelMenu && canRemoveChannel(channelMenu.index)
                    ? [
                        {
                          id: 'remove-channel',
                          label: canRemoveMeshcomGrc(channelMenu.index)
                            ? t('meshcom.grc.removeGroup')
                            : t('chatPanel.removeChannel'),
                          tone: 'danger' as const,
                          disabled:
                            canRemoveMeshcoreChannel(channelMenu.index) &&
                            meshcoreChannelManagementDisabled,
                          description:
                            canRemoveMeshcoreChannel(channelMenu.index) &&
                            meshcoreChannelManagementDisabled
                              ? t('chatPanel.removeChannelNeedsRadio')
                              : undefined,
                          onSelect: () => {
                            askToRemoveChannel(channelMenu);
                          },
                        },
                      ]
                    : []),
                ]}
              />
            </>
          )}
        </div>

        <div className="flex max-w-full shrink-0 flex-wrap items-center justify-end gap-2 justify-self-end">
          <DocsSiteLink href={CHAT_DOCS_URL} />
          {windowActions}
          <ConversationToolbar
            surface="chat"
            toolbarLabel={t('chatPanel.toolbarLabel')}
            leading={
              <div role="group" aria-label={t('chatPanel.dms')} className="flex shrink-0">
                <ChatOrderButton
                  items={dmOrderItems}
                  ids={dmOrder.ids}
                  onSave={dmOrder.save}
                  orderingEnabled={dmOrder.orderingEnabled}
                  title={`${t('chatOrder.title')}: ${t('chatPanel.dms')}`}
                />
              </div>
            }
            catchUp={<CatchUpButton summary={summary} />}
            alwaysActions={chatToolbarAlwaysActions}
            actions={chatToolbarActions}
          />
        </div>
      </div>

      {/* Outside the row above: it is faded while a DM is open, and a faded parent would fade
          these dialogs and let the message list paint over them. */}
      {channelToRemove ? (
        <ConfirmModal
          title={
            canRemoveMeshcomGrc(channelToRemove.index)
              ? t('meshcom.grc.removeGroupTitle', { name: channelToRemove.name })
              : t('chatPanel.removeChannelTitle', { name: channelToRemove.name })
          }
          message={
            canRemoveMeshcomGrc(channelToRemove.index)
              ? t('meshcom.grc.removeGroupMessage', { name: channelToRemove.name })
              : t('chatPanel.removeChannelMessage', { name: channelToRemove.name })
          }
          confirmLabel={
            canRemoveMeshcomGrc(channelToRemove.index)
              ? t('meshcom.grc.removeGroup')
              : t('chatPanel.removeChannel')
          }
          danger
          confirmDisabled={removingChannel}
          onConfirm={() => {
            void removeChannel(channelToRemove);
          }}
          onCancel={() => {
            if (!removingChannel) setChannelToRemove(null);
          }}
        />
      ) : null}
      {channelToClear ? (
        <ConfirmModal
          title={t('chatPanel.clearChannelMessagesTitle', { name: channelToClear.name })}
          message={t('chatPanel.clearChannelMessagesMessage', {
            name: channelToClear.name,
          })}
          confirmLabel={t('chatPanel.clearChannelMessages')}
          danger
          confirmDisabled={clearingChannel}
          onConfirm={() => {
            void clearChannelMessages(channelToClear);
          }}
          onCancel={() => {
            if (!clearingChannel) setChannelToClear(null);
          }}
        />
      ) : null}
      {activeDmToClear ? (
        <ConfirmModal
          title={t('chatPanel.clearDmMessagesTitle', { name: activeDmToClear.name })}
          message={t('chatPanel.clearDmMessagesMessage', { name: activeDmToClear.name })}
          confirmLabel={t('chatPanel.clearDmMessages')}
          danger
          confirmDisabled={clearingDm}
          onConfirm={() => {
            void clearDmMessages(activeDmToClear);
          }}
          onCancel={() => {
            if (!clearingDm) setDmToClear(null);
          }}
        />
      ) : null}
      {reachCheck.dialog ? (
        <ReachCheckDialog
          key={reachCheck.dialog.kind}
          state={reachCheck.dialog}
          onAnswer={reachCheck.answer}
        />
      ) : null}

      {protocol === 'reticulum' ? (
        <ReticulumPropagationNotice
          stackLive={reticulumStackLive}
          onOpenPropagationSettings={onOpenPropagationSettings}
        />
      ) : null}

      {/* Row 2 — DM tabs (Meshtastic/MeshCore; Reticulum promotes DMs into Row 1) */}
      {!dmOnlyChat && visibleDmTabs.length > 0 ? (
        <div
          className={`mb-2 flex min-h-7 min-w-0 items-center gap-2 ${channelViewActive ? 'opacity-60' : ''}`}
        >
          {dmTabPills}
        </div>
      ) : null}

      <details
        ref={wordFilterDetailsRef}
        onToggle={(e) => {
          setShowWordFilter(e.currentTarget.open);
        }}
      >
        <summary className="sr-only" tabIndex={-1}>
          {t('wordFilter.settingsTitle')}
        </summary>
        <WordFilterSettings conversationKey={wordFilterConversationKey} />
      </details>
      {wordFilteredHiddenCount > 0 ? (
        <div className="mb-2 flex min-w-0 items-center gap-2">
          <button
            type="button"
            className="text-muted hover:text-ink-100 text-xs underline"
            aria-pressed={revealWordFiltered}
            aria-label={t('wordFilter.showFiltered', { count: wordFilteredHiddenCount })}
            onClick={() => {
              setRevealWordFiltered((v) => !v);
            }}
          >
            {revealWordFiltered
              ? t('wordFilter.hideFiltered')
              : t('wordFilter.showFiltered', { count: wordFilteredHiddenCount })}
          </button>
        </div>
      ) : null}
      {viewMode === 'weather' ? <WeatherFilterSettings /> : null}

      {protocol === 'reticulum' && dmOnlyChat ? (
        <div className="mb-2 flex min-w-0 flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1 sm:max-w-md">
            <input
              type="text"
              value={dmAddressInput}
              onChange={(e) => {
                setDmAddressInput(e.target.value);
                if (dmAddressError) setDmAddressError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  submitDmByAddress();
                }
              }}
              placeholder={t('chatPanel.dmAddressPlaceholder')}
              aria-label={t('chatPanel.dmAddressAria')}
              aria-invalid={dmAddressError != null}
              spellCheck={false}
              className={`${INPUT_CLASS} font-mono`}
            />
          </div>
          <Button size="sm" disabled={!dmAddressInput.trim()} onClick={submitDmByAddress}>
            {t('chatPanel.openDmByAddress')}
          </Button>
          {dmAddressError ? (
            <span className="w-full text-xs text-red-400" role="alert">
              {dmAddressError}
            </span>
          ) : null}
        </div>
      ) : null}

      {/* Search bar */}
      {showSearch && (
        <div className="mb-2">
          <div className="flex items-center gap-2">
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
              }}
              placeholder={t('chatPanel.searchMessagesPlaceholder')}
              aria-label={t('chatPanel.searchMessagesPlaceholder')}
              spellCheck={false}
              className="bg-app-bg border-secondary-dark placeholder:text-muted focus:border-brand-green text-body text-ink-200 h-8 min-w-0 flex-1 rounded-lg border px-2.5 focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                }}
                className="text-muted hover:text-ink-300 shrink-0 px-1 text-lg leading-none"
                aria-label={t('common.clear')}
              >
                ×
              </button>
            )}
          </div>
          {searchQuery && (
            <div className="text-muted mt-1 text-xs">
              {t('chatPanel.searchResults', { count: filteredMessages.length })}
            </div>
          )}
        </div>
      )}

      {showDatePicker && (
        <div className="mb-2 flex items-center gap-2">
          <input
            type="date"
            value={jumpDate}
            max={new Date().toISOString().slice(0, 10)}
            aria-label={t('chatPanel.jumpToDate')}
            onChange={(e) => {
              setJumpDate(e.target.value);
              handleJumpToDate(e.target.value);
            }}
            className="bg-app-bg border-secondary-dark focus:border-brand-green text-body text-ink-200 h-8 rounded-lg border px-2.5 focus:outline-none"
          />
          {jumpDate && (
            <button
              type="button"
              onClick={() => {
                setJumpDate('');
              }}
              className="text-muted hover:text-ink-300 text-xs"
              aria-label={t('chatPanel.clearDateAria')}
            >
              ×
            </button>
          )}
        </div>
      )}

      {/* Sender filter banner */}
      {filterSender != null && (
        <div className="mb-2 flex items-center justify-between rounded-lg border border-indigo-600/40 bg-indigo-900/20 px-3 py-1.5 text-xs text-indigo-300">
          <span>
            {t('chatPanel.filteringBySender', {
              name: nodes.get(filterSender)
                ? nodeDisplayName(nodes.get(filterSender), protocol ?? 'meshtastic')
                : `#${filterSender}`,
            })}
          </span>
          <button
            type="button"
            onClick={() => {
              setFilterSender(null);
            }}
            aria-label={t('chatPanel.clearSenderFilter')}
            className="ml-2 hover:text-white"
          >
            ×
          </button>
        </div>
      )}

      {/* Disconnected overlay */}
      {!isConnected && (
        <div className="bg-deep-black border-ink-800 mb-2 rounded-xl border p-4 text-center">
          <p className="text-muted text-sm">{t('chatPanel.readOnlyDisconnected')}</p>
        </div>
      )}
      {isConnected && channelSendBlockedUntilDump && channelViewActive && (
        <div className="bg-deep-black border-ink-800 mb-2 rounded-xl border p-4 text-center">
          <p className="text-muted text-sm">{t('chatPanel.readOnlyChannelDumpPending')}</p>
        </div>
      )}

      {/* DM node info header */}
      {isDmMode &&
        activeDmNode != null &&
        (() => {
          const dmNode = nodes.get(activeDmNode);
          const showPathUi =
            protocol === 'reticulum' &&
            dmOnlyChat &&
            reticulumDmDestinationHash != null &&
            reticulumDmPathProbe.status !== 'idle';
          const pathBadge = showPathUi ? (
            <ReticulumDmPathReachabilityBadge
              status={reticulumDmPathProbe.status}
              hops={reticulumDmPathProbe.hops}
            />
          ) : null;
          const pathActions =
            showPathUi && reticulumDmDestinationHash ? (
              <ReticulumDmPathActions
                key={`dm-path-${reticulumDmDestinationHash}`}
                destinationHash={reticulumDmDestinationHash}
                status={reticulumDmPathProbe.status}
                onReprobe={reticulumDmPathProbe.reprobe}
                onProbeSettled={reticulumDmPathProbe.applyProbeResult}
              />
            ) : null;
          const rncpShareCandidates =
            protocol === 'reticulum' && isDmMode
              ? viewMessages
                  .filter((m) => !isOwnNode(m.sender_id))
                  .map((m) => ({
                    payload: m.payload,
                    senderHash: m.reticulum_sender_hash ?? null,
                    senderName: m.sender_name ?? null,
                    timestamp: m.timestamp,
                  }))
              : [];
          const rncpControl =
            protocol === 'reticulum' && hasRncpTransfer && reticulumDmDestinationHash != null ? (
              <ChatDmRncpControl
                key={`dm-rncp-${reticulumDmDestinationHash}`}
                lxmfPeerHash={reticulumDmDestinationHash}
                peerLabel={dmNodeName}
                sidecarRunning={reticulumStackLive}
                dmShareCandidates={rncpShareCandidates}
              />
            ) : null;
          const voiceCallControl =
            protocol === 'reticulum' && hasLxstVoice && reticulumDmVoiceDialHash != null ? (
              <ReticulumVoiceCallButton
                key={`dm-voice-${reticulumDmVoiceDialHash}`}
                lxmfPeerHash={reticulumDmVoiceDialHash}
                identityHash={reticulumDmResolvedIdentityHash}
                disabled={!reticulumStackLive}
                className={RETICULUM_DM_HEADER_ACTION_CLASS}
              />
            ) : null;
          const gamesChallengeControl =
            protocol === 'reticulum' && hasLrgpGames && reticulumDmDestinationHash != null ? (
              <ReticulumGameChallengeButton
                key={`dm-games-${reticulumDmDestinationHash}`}
                lxmfPeerHash={reticulumDmDestinationHash}
                disabled={!reticulumStackLive}
                className={RETICULUM_DM_HEADER_ACTION_CLASS}
              />
            ) : null;
          const paperShareControl =
            protocol === 'reticulum' && hasLxmfPaper && reticulumDmDestinationHash != null ? (
              <ChatDmPaperShareControl
                key={`dm-paper-${reticulumDmDestinationHash}`}
                lxmfPeerHash={reticulumDmDestinationHash}
                viewKey={viewKey}
                sidecarRunning={reticulumStackLive}
              />
            ) : null;
          const peerDetailsAppearance = reticulumDmDestinationHash
            ? peerAppearanceByHash.get(reticulumDmDestinationHash)
            : undefined;
          const peerDetailsControl =
            protocol === 'reticulum' && onPeerClick && reticulumDmDestinationHash != null ? (
              <button
                type="button"
                className={`${RETICULUM_DM_HEADER_ACTION_CLASS} max-w-full`}
                aria-label={t('chatPanel.openPeerDetailsAria', { name: dmNodeName })}
                onClick={() => {
                  onPeerClick(reticulumDmDestinationHash);
                }}
              >
                <ReticulumProfileIconSlot
                  iconName={peerDetailsAppearance?.icon_name}
                  iconColor={peerDetailsAppearance?.icon_color}
                  destinationHash={reticulumDmDestinationHash}
                  size={14}
                  className="shrink-0"
                />
                <span className="min-w-0 truncate">{t('chatPanel.openPeerDetails')}</span>
              </button>
            ) : null;
          if (
            !pathBadge &&
            !dmNode &&
            !rncpControl &&
            !voiceCallControl &&
            !gamesChallengeControl &&
            !paperShareControl &&
            !peerDetailsControl &&
            !reticulumDmDestinationHash
          ) {
            return null;
          }
          const destIdentityBar =
            protocol === 'reticulum' && reticulumDmDestinationHash != null ? (
              <ReticulumDmDestIdentityBar
                key={`dm-dest-${reticulumDmDestinationHash}`}
                lxmfHash={reticulumDmDestinationHash}
                identityHash={reticulumDmResolvedIdentityHash}
                staleHint={reticulumDmStaleHint}
              />
            ) : null;
          // Order: path status → dest hashes → last heard → peer details → Probe/Path → Call → Challenge → Paper → Send file.
          return (
            <div className="mb-2 flex min-w-0 flex-col gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                {pathBadge}
                {dmNode ? <DmPeerInfoBar dmNode={dmNode} nowMs={nowMs} t={t} /> : null}
                {peerDetailsControl}
                {pathActions}
                {voiceCallControl}
                {gamesChallengeControl}
                {paperShareControl}
                {rncpControl}
              </div>
              {destIdentityBar}
            </div>
          );
        })()}

      {/* Starred messages view */}
      {viewMode === 'starred' && (
        <div className="bg-deep-black/50 min-h-0 flex-1 overflow-y-auto rounded-xl p-3">
          {starred.length === 0 ? (
            <div className="text-muted py-12 text-center text-sm">
              {t('chatPanel.noStarredMessages')}
            </div>
          ) : (
            <div className="space-y-2">
              {[...starred]
                .sort((a, b) => b.starredAt - a.starredAt)
                .map((s) => {
                  const sourceLabel =
                    s.to != null
                      ? t('chatPanel.starredDm', {
                          name: s.sender_name || String(s.sender_id),
                        })
                      : t('chatPanel.starredChannel', { channel: s.channel });
                  return (
                    <div
                      key={s.starId}
                      className="border-border/30 bg-ink-800/40 flex items-start gap-2 rounded-lg border p-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="mb-0.5 flex items-center gap-2">
                          <span className="text-ink-300 text-xs font-medium">
                            {s.sender_name || String(s.sender_id)}
                          </span>
                          <span className="text-muted text-2xs">
                            {formatFullTimestamp(s.timestamp)}
                          </span>
                          <span className="text-3xs bg-ink-700 text-ink-400 rounded px-1 py-0">
                            {sourceLabel}
                          </span>
                        </div>
                        <p className="text-ink-200 text-sm break-words">{s.payload}</p>
                      </div>
                      <div className="flex shrink-0 flex-col gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            const [type, raw] = s.viewKey.split(':');
                            if (type === 'room' && raw) {
                              onOpenRoom?.(Number(raw));
                            } else if (type === 'dm' && raw) {
                              openDmTo(Number(raw));
                            } else {
                              setViewMode('channels');
                              if (raw !== undefined) {
                                const idx = Number(raw);
                                // Reopen a user-hidden MeshCom GRC so the channel list
                                // can resolve it (history discovery keeps the tombstone).
                                if (protocol === 'meshcom' && idx > 0) {
                                  addMeshcomGrcLocalChannel(idx);
                                }
                                selectChannel(idx);
                              }
                            }
                          }}
                          {...{ [PARENT_HOVER_ATTR]: '' }}
                          className="text-2xs text-ink-400 rounded p-1 hover:text-indigo-400"
                          title={t('chatPanel.goToMessage')}
                          aria-label={t('chatPanel.goToMessage')}
                        >
                          <ExternalLink
                            aria-hidden
                            className="h-3 w-3"
                            trigger={parentIconTrigger}
                            size={12}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            updateStarred((prev) => prev.filter((x) => x.starId !== s.starId));
                          }}
                          {...{ [PARENT_HOVER_ATTR]: '' }}
                          className="text-2xs rounded p-1 text-orange-500 hover:text-orange-300"
                          title={t('chatPanel.unstarMessage')}
                          aria-label={t('chatPanel.unstarMessage')}
                        >
                          <Star
                            aria-hidden
                            className="h-3 w-3 fill-current"
                            trigger={parentIconTrigger}
                            size={12}
                          />
                        </button>
                      </div>
                    </div>
                  );
                })}
            </div>
          )}
        </div>
      )}

      <ChatSummaryCard summary={summary} />
      {/* Messages area */}
      <div
        className={`relative flex-1 ${dmOnlyChat ? 'min-h-6' : 'min-h-12'} ${viewMode === 'starred' ? 'hidden' : ''}`}
      >
        <div
          ref={scrollContainerRef}
          data-chat-scroll-root
          onScroll={handleScroll}
          className="bg-deep-black/50 h-full overflow-y-auto overscroll-contain rounded-xl p-3 [overflow-anchor:none]"
        >
          {filteredMessages.length === 0 ? (
            <div className="text-muted py-12 text-center">
              {searchQuery
                ? t('chatPanel.emptyNoSearchMatches')
                : dmOnlyChat && activeDmNode == null
                  ? t('chatPanel.emptySelectDm')
                  : isDmMode
                    ? t('chatPanel.emptyNoDmMessages', { name: dmNodeName })
                    : isConnected
                      ? t('chatPanel.emptyNoMessagesYet')
                      : t('chatPanel.emptyConnectFirst')}
            </div>
          ) : (
            <div ref={messageVirtualizer.containerRef} className="relative w-full">
              {messageVirtualizer.getVirtualItems().map((vi) => {
                const i = vi.index;
                const msg = filteredMessages[i];
                if (!msg) return null;
                // MeshCom stamps optimistic rows from: 0 before self is known (network transports).
                // Those, and sourceless own echoes, are ours — never render them as an incoming "00".
                const isOwn =
                  isOwnNode(msg.sender_id) || (protocol === 'meshcom' && msg.sender_id === 0);
                // MeshCom: stray `to` on channel rows is not a DM (resolveDmPeer requires channel -1).
                const isDm = protocol === 'meshcom' ? resolveDmPeer(msg) != null : !!msg.to;
                const reactionRows = getReactionRows(msg);
                const messageRowKey = msg.packetId ?? msg.timestamp;
                const showPicker = pickerOpenFor === (msg.packetId ?? msg.timestamp);
                const pickerOpensAbove = i >= filteredMessages.length - 3;

                const senderNode = nodes.get(msg.sender_id);
                const rawSenderName =
                  nodeDisplayName(senderNode, protocol) ||
                  msg.sender_name.trim() ||
                  (msg.sender_id > 0 ? getDmLabel(msg.sender_id) : '');
                // MeshCore wire/ingest uses English "Unknown" as a sentinel; localize for display.
                // Other protocols may use a legitimate node/display name "Unknown" — leave as-is.
                const displaySenderName =
                  protocol === 'meshcore' && rawSenderName === 'Unknown'
                    ? t('common.unknown')
                    : rawSenderName;
                // Reticulum peers have an LXMF face; it sits in the avatar gutter (incoming) or the
                // header (own messages). Other protocols use initials in the gutter.
                const senderFaceHash =
                  protocol === 'reticulum'
                    ? resolveReticulumDmFaceHash(
                        msg.sender_id,
                        msg.reticulum_sender_hash ??
                          nodes.get(msg.sender_id)?.reticulum_destination_hash,
                      )
                    : null;
                const senderAppearance = senderFaceHash
                  ? peerAppearanceByHash.get(senderFaceHash)
                  : undefined;
                // Incoming transport + RF hops ("2 hops", RF / MQTT). Shown on the header line
                // so each bubble is one line shorter; compact continuations have no header and
                // keep it as a footer.
                const showRfHops =
                  msg.rxHops != null && (msg.receivedVia === 'rf' || msg.receivedVia === 'both');
                // MeshCore-only: on-air path hash width for this packet (1/2/3-byte), from pathLen.
                const pathHashBytes =
                  protocol === 'meshcore' &&
                  (msg.rxPathHashSizeBytes === 1 ||
                    msg.rxPathHashSizeBytes === 2 ||
                    msg.rxPathHashSizeBytes === 3)
                    ? msg.rxPathHashSizeBytes
                    : null;
                const pathHashLabel =
                  pathHashBytes != null
                    ? t('chatPanel.pathHashSizeLabel', { bytes: pathHashBytes })
                    : null;
                const pathHashBadge =
                  pathHashLabel != null && pathHashBytes != null ? (
                    <span
                      className="text-muted text-2xs font-mono"
                      title={t('chatPanel.pathHashSizeTooltip', {
                        bytes: pathHashBytes,
                      })}
                      aria-label={t('chatPanel.pathHashSizeAria', { label: pathHashLabel })}
                    >
                      {pathHashLabel}
                    </span>
                  ) : null;
                const incomingMeta =
                  !isOwn && (msg.receivedVia || msg.viaStoreForward || showRfHops) ? (
                    <>
                      {showRfHops && msg.rxHops != null && (
                        <ChatRfHopLabel
                          rxHops={msg.rxHops}
                          msg={msg}
                          senderName={displaySenderName}
                          routeDetail={capabilities.messageRouteDetail}
                          describeRoute={describeMessageRoute}
                        />
                      )}
                      {msg.viaStoreForward && <StoreForwardBadge />}
                      {msg.receivedVia && (
                        <TransportBadge via={msg.receivedVia} protocol={protocol} />
                      )}
                    </>
                  ) : null;

                // Day separator
                const daySeparator = daySeparatorIndices.has(i) ? (
                  <div className="flex items-center gap-3 py-2">
                    <div className="border-ink-800 flex-1 border-t" />
                    <span className="text-muted shrink-0 text-xs font-medium">
                      {formatDayLabel(chatReceivedAtMs(msg), t)}
                    </span>
                    <div className="border-ink-800 flex-1 border-t" />
                  </div>
                ) : null;

                const isUnreadStart = i === unreadStartIndex;

                const prevMsg = i > 0 ? filteredMessages[i - 1] : null;
                const nextMsg = i < filteredMessages.length - 1 ? filteredMessages[i + 1] : null;
                const isContinuation =
                  compactMode &&
                  daySeparator === null &&
                  prevMsg?.sender_id === msg.sender_id &&
                  !msg.meshBeacon &&
                  !prevMsg?.meshBeacon;
                const nextIsSameSender =
                  nextMsg?.sender_id === msg.sender_id &&
                  !daySeparatorIndices.has(i + 1) &&
                  !msg.meshBeacon &&
                  !nextMsg?.meshBeacon;
                const isFollowedByContinuation = compactMode && nextIsSameSender;
                // A pause in arrivals, a stamp that jumps (a clock that is off), or a stamp on
                // another day than the arrival day under the day separator shows the time.
                const showContinuationTime =
                  isContinuation &&
                  prevMsg !== null &&
                  (chatReceivedAtMs(msg) - chatReceivedAtMs(prevMsg) >=
                    CHAT_COMPACT_CONTINUATION_TIME_GAP_MS ||
                    Math.abs(msg.timestamp - prevMsg.timestamp) >=
                      CHAT_COMPACT_CONTINUATION_TIME_GAP_MS ||
                    chatSentOnAnotherDay(msg));

                /** Visually merge compact consecutive same-sender bubbles (flat seam + no double border). */
                const compactMerged = compactMode && (isContinuation || isFollowedByContinuation);
                const compactStackTop = compactMode && isContinuation;
                const compactStackBottom = compactMode && isFollowedByContinuation;

                return (
                  <div
                    key={vi.key}
                    data-index={vi.index}
                    ref={messageVirtualizer.measureElement}
                    className={`absolute top-0 left-0 w-full ${
                      nextIsSameSender
                        ? compactMode
                          ? 'pb-0.5'
                          : 'pb-1'
                        : compactMode
                          ? 'pb-2'
                          : 'pb-3'
                    }`}
                  >
                    <div className={isContinuation ? '!mt-0' : undefined}>
                      {daySeparator}
                      {isUnreadStart && (
                        <div ref={attachUnreadDividerRef}>
                          <UnreadDivider />
                        </div>
                      )}
                      <div
                        className={`flex flex-col ${isOwn ? 'items-end' : 'items-start'}`}
                        data-chat-message-key={messageRowKey}
                        data-chat-day-key={getChatDayKey(chatReceivedAtMs(msg))}
                        {...(messageFocusFlashIndex === i ? { 'data-chat-message-flash': '' } : {})}
                      >
                        {/* Bubble row */}
                        <div
                          className={`group/msg flex max-w-[94%] items-end gap-1 sm:max-w-[80%] ${
                            isOwn ? 'flex-row-reverse' : 'flex-row'
                          }`}
                        >
                          {/* Sender avatar (Option A): initials or the Reticulum face, once per
                              run of messages; continuations keep the gutter so text lines up. */}
                          {!isOwn && (
                            <div
                              aria-hidden="true"
                              data-chat-avatar={isContinuation ? 'spacer' : 'sender'}
                              className="mr-1 flex w-6 shrink-0 justify-center self-start"
                            >
                              {isContinuation ? null : senderFaceHash ? (
                                <ReticulumProfileIconSlot
                                  iconName={senderAppearance?.icon_name}
                                  iconColor={senderAppearance?.icon_color}
                                  destinationHash={senderFaceHash}
                                  size={24}
                                  className="shrink-0"
                                />
                              ) : (
                                <span className="bg-sidebar-active-bg text-label text-ink-300 flex h-6 w-6 items-center justify-center rounded-full font-semibold">
                                  {senderInitials(displaySenderName, msg.sender_id)}
                                </span>
                              )}
                            </div>
                          )}
                          {/* Message bubble */}
                          <div
                            className={`min-w-0 rounded-xl border px-3 ${compactMode ? 'py-1' : 'py-1.5'} ${(() => {
                              const mecp = tryParseMecp(msg.payload);
                              if (mecp?.severity != null) {
                                return mecpChatBubbleToneClasses(mecp.severity, isOwn);
                              }
                              // Option B: incoming and outgoing tones are theme tokens (App >
                              // Appearance > Colors); DMs use the same tones as channels.
                              const tone = isOwn
                                ? 'border-chat-outgoing-border bg-chat-outgoing-bg'
                                : 'border-chat-incoming-border bg-chat-incoming-bg';
                              // The small corner points at the sender (top-left in, top-right out).
                              const tail = isOwn ? 'rounded-tr-sm' : 'rounded-tl-sm';
                              if (!compactMerged) return `${tone} ${tail}`;
                              return `${tone} ${compactStackTop ? 'rounded-t-none border-t-0' : tail} ${
                                compactStackBottom ? 'rounded-b-none border-b-0' : ''
                              }`;
                            })()}`}
                          >
                            {/* Header: sender name (clickable) + DM indicator + time */}
                            {!isContinuation &&
                              (() => {
                                return (
                                  // Wraps so a narrow bubble moves the time below the name
                                  // instead of shrinking the name away.
                                  <div className="mb-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                    {isOwn && senderFaceHash ? (
                                      <ReticulumProfileIconSlot
                                        iconName={senderAppearance?.icon_name}
                                        iconColor={senderAppearance?.icon_color}
                                        destinationHash={senderFaceHash}
                                        size={14}
                                        className="shrink-0"
                                      />
                                    ) : null}
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (protocol === 'reticulum' && onPeerClick) {
                                          if (senderFaceHash) {
                                            onPeerClick(senderFaceHash);
                                            return;
                                          }
                                          // No resolvable LXMF hash — avoid Meshtastic/MeshCore NodeDetailModal.
                                          return;
                                        }
                                        onNodeClick(msg.sender_id);
                                      }}
                                      className={`min-w-0 cursor-pointer truncate text-xs font-semibold hover:underline ${
                                        isOwn
                                          ? 'text-ink-200'
                                          : filterSender === msg.sender_id
                                            ? 'text-bright-green underline'
                                            : 'text-bright-green'
                                      }`}
                                      title={
                                        protocol === 'reticulum' && onPeerClick && !senderFaceHash
                                          ? undefined
                                          : t('chatPanel.viewSenderDetails', {
                                              name: displaySenderName,
                                            })
                                      }
                                      onContextMenu={
                                        hasRncpTransfer &&
                                        protocol === 'reticulum' &&
                                        isDmMode &&
                                        !isOwn &&
                                        senderFaceHash
                                          ? (e) => {
                                              e.preventDefault();
                                              openTransferMenu(e.currentTarget, {
                                                lxmfHash: senderFaceHash,
                                                label: displaySenderName,
                                                identityId,
                                              });
                                            }
                                          : undefined
                                      }
                                      onKeyDown={
                                        hasRncpTransfer &&
                                        protocol === 'reticulum' &&
                                        isDmMode &&
                                        !isOwn &&
                                        senderFaceHash
                                          ? (e) => {
                                              if (
                                                e.key === 'ContextMenu' ||
                                                (e.key === 'F10' && e.shiftKey)
                                              ) {
                                                e.preventDefault();
                                                openTransferMenu(e.currentTarget, {
                                                  lxmfHash: senderFaceHash,
                                                  label: displaySenderName,
                                                  identityId,
                                                });
                                              }
                                            }
                                          : undefined
                                      }
                                    >
                                      {displaySenderName}
                                    </button>
                                    {!isOwn && botSenders.has(msg.sender_id) && <BotBadge />}
                                    {!isOwn && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setFilterSender((prev) =>
                                            prev === msg.sender_id ? null : msg.sender_id,
                                          );
                                        }}
                                        aria-label={t('chatPanel.filterBySender')}
                                        aria-pressed={filterSender === msg.sender_id}
                                        {...{ [PARENT_HOVER_ATTR]: '' }}
                                        className={`text-3xs shrink-0 rounded px-1 py-0.5 transition-colors ${
                                          filterSender === msg.sender_id
                                            ? 'bg-brand-green/12 text-bright-green'
                                            : 'text-muted hover:text-ink-200'
                                        }`}
                                        title={t('chatPanel.filterBySender')}
                                      >
                                        <ListFilter
                                          aria-hidden
                                          className="h-2.5 w-2.5"
                                          trigger={parentIconTrigger}
                                          size={10}
                                        />
                                      </button>
                                    )}
                                    {!isOwn &&
                                      !isDm &&
                                      !dmOnlyChat &&
                                      (() => {
                                        const marked = weatherConfig.markedSenders.has(
                                          msg.sender_id,
                                        );
                                        const label = marked
                                          ? t('weatherFilter.unmarkSender')
                                          : t('weatherFilter.markSender');
                                        return (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              setWeatherSenderMarked(
                                                protocol,
                                                msg.sender_id,
                                                !marked,
                                              );
                                            }}
                                            aria-label={label}
                                            aria-pressed={marked}
                                            {...{ [PARENT_HOVER_ATTR]: '' }}
                                            className={`text-3xs shrink-0 rounded px-1 py-0.5 transition-colors ${
                                              marked
                                                ? 'bg-brand-green/12 text-bright-green'
                                                : 'text-muted hover:text-ink-200'
                                            }`}
                                            title={label}
                                          >
                                            <CloudSun
                                              aria-hidden
                                              className="h-2.5 w-2.5"
                                              trigger={parentIconTrigger}
                                              size={10}
                                            />
                                          </button>
                                        );
                                      })()}
                                    {isDm && (
                                      <span className="text-muted text-2xs font-medium">DM</span>
                                    )}
                                    <span
                                      className={`text-muted text-2xs font-mono tabular-nums ${
                                        // A dated time may break after the date in a phone-width bubble.
                                        chatSentOnAnotherDay(msg)
                                          ? 'min-w-0'
                                          : 'shrink-0 whitespace-nowrap'
                                      }`}
                                      title={formatFullTimestamp(msg.timestamp)}
                                    >
                                      {formatBubbleTime(msg)}
                                    </span>
                                    {channels.length > 1 && !isDm && (
                                      <span className="text-muted text-2xs font-mono">
                                        ch{msg.channel}
                                      </span>
                                    )}
                                    {pathHashBadge}
                                    {msg.meshBeacon && (
                                      <MeshBeaconBadge meta={msg.meshBeacon} isOwn={isOwn} />
                                    )}
                                    {incomingMeta && (
                                      <span className="ml-auto flex shrink-0 items-center gap-2 pl-2">
                                        {incomingMeta}
                                      </span>
                                    )}
                                  </div>
                                );
                              })()}

                            {showContinuationTime && (
                              <div className={`mb-0.5 ${isOwn ? 'flex justify-end' : ''}`}>
                                <span
                                  className="text-muted text-2xs"
                                  title={formatFullTimestamp(msg.timestamp)}
                                >
                                  {formatBubbleTime(msg)}
                                </span>
                              </div>
                            )}

                            {/* Quoted reply preview */}
                            {(msg.replyId != null ||
                              msg.reticulum_reply_to_hash != null ||
                              msg.replyPreviewSender != null ||
                              msg.replyPreviewText != null) &&
                              !msg.emoji &&
                              (() => {
                                const reticulumReplyHash = msg.reticulum_reply_to_hash?.trim();
                                const orig = reticulumReplyHash
                                  ? findReticulumParentMessageForReply(
                                      viewMessages,
                                      reticulumReplyHash,
                                    )
                                  : msg.replyId != null
                                    ? protocol === 'meshtastic'
                                      ? findMeshtasticParentMessageForReply(
                                          viewMessages,
                                          msg.replyId,
                                          {
                                            replyPreviewSender: msg.replyPreviewSender,
                                            beforeTimestamp: msg.timestamp,
                                            channel: msg.channel,
                                            to: msg.to,
                                            excludeSenderId: msg.sender_id,
                                          },
                                        )
                                      : findMeshcoreParentMessageForReply(
                                          viewMessages,
                                          msg.replyId,
                                          {
                                            replyPreviewSender: msg.replyPreviewSender,
                                            beforeTimestamp: msg.timestamp,
                                            channel: msg.channel,
                                            to: msg.to,
                                            excludeSenderId: msg.sender_id,
                                          },
                                        )
                                    : undefined;
                                const quoteSnippet =
                                  orig != null
                                    ? truncateReplyPreviewText(orig.payload)
                                    : msg.replyPreviewText?.trim() || undefined;
                                const quotedLabel =
                                  orig != null
                                    ? nodeDisplayName(nodes.get(orig.sender_id), protocol) ||
                                      orig.sender_name
                                    : msg.replyPreviewSender?.trim() || undefined;
                                const canJumpToParent =
                                  !!orig && (reticulumReplyHash != null || msg.replyId != null);
                                if (!quoteSnippet && !quotedLabel) return null;
                                const quoteClassName =
                                  'bg-app-bg mb-1.5 flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left';
                                const quoteBody = (
                                  <>
                                    <CornerUpLeft
                                      aria-hidden
                                      className="text-muted mt-0.5 h-3.5 w-3.5 shrink-0"
                                      size={14}
                                    />
                                    <div className="min-w-0 flex-1">
                                      <span className="text-2xs text-ink-300 block font-semibold">
                                        {quotedLabel}
                                      </span>
                                      {quoteSnippet ? (
                                        <span className="text-label text-muted line-clamp-2 block break-words">
                                          {quoteSnippet}
                                        </span>
                                      ) : null}
                                    </div>
                                  </>
                                );
                                if (canJumpToParent) {
                                  return (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (reticulumReplyHash) {
                                          scrollToQuotedParentByHash(reticulumReplyHash);
                                        } else if (msg.replyId != null) {
                                          scrollToQuotedParent(msg.replyId);
                                        }
                                      }}
                                      className={`${quoteClassName} hover:bg-secondary-dark/80 transition-colors`}
                                      aria-label={t('chatPanel.jumpToQuotedMessage', {
                                        sender: quotedLabel ?? '',
                                      })}
                                    >
                                      {quoteBody}
                                    </button>
                                  );
                                }
                                return (
                                  <div
                                    className={quoteClassName}
                                    aria-label={
                                      quotedLabel
                                        ? t('chatPanel.jumpToQuotedMessage', {
                                            sender: quotedLabel,
                                          })
                                        : undefined
                                    }
                                  >
                                    {quoteBody}
                                  </div>
                                );
                              })()}

                            {/* Message text with optional search highlight (div: ChatPayloadText may render block link previews) */}
                            <div className="text-ink-200 text-sm leading-relaxed break-words whitespace-pre-wrap">
                              {/^\[voice:/i.test(msg.payload) &&
                              !(hasReticulumVoiceMemo && msg.reticulumAttachmentPath) ? (
                                <span className="text-ink-400 italic">
                                  {t('chatPanel.voiceMemo.unavailable')}
                                </span>
                              ) : hasReticulumVoiceMemo &&
                                msg.reticulumAttachmentPath &&
                                (msg.reticulumAttachmentKind === 'audio' ||
                                  msg.reticulumAttachmentPath.toLowerCase().endsWith('.ogg') ||
                                  /^\[voice:/i.test(msg.payload)) ? (
                                <ReticulumVoiceMemoLine
                                  attachmentPath={msg.reticulumAttachmentPath}
                                  durationSec={msg.reticulumAudioDurationSec}
                                  audioMode={msg.reticulumAudioMode}
                                />
                              ) : showLxmfAttachmentLine &&
                                parseReticulumAttachmentPayload(msg.payload) ? (
                                <ReticulumAttachmentLine
                                  payload={msg.payload}
                                  attachmentPath={msg.reticulumAttachmentPath}
                                  attachments={msg.reticulumAttachments}
                                />
                              ) : (
                                <ChatPayloadText
                                  text={msg.payload}
                                  query={searchQuery}
                                  rncpControlEnabled={capabilities.hasRncpTransfer}
                                  senderIsBot={botSenders.has(msg.sender_id)}
                                  healthCheckPrefixes={reachCheckCodePrefixes}
                                  contactTuplesEnabled={hasContactTupleCards}
                                  onAddContactCard={addContactCardFromTuple}
                                  rowIndex={i}
                                  onRowContentResize={scheduleMessageRowRemeasure}
                                />
                              )}
                              {(() => {
                                const mecp = tryParseMecp(msg.payload);
                                if (mecp?.severity == null) return null;
                                return (
                                  <div className="mt-1 flex flex-col gap-0.5">
                                    <MecpSeverityBadge
                                      severity={mecp.severity}
                                      pulse={!isOwn && mecp.severity <= 1 && !mecp.isDrill}
                                    />
                                    <p className="text-2xs font-normal text-red-200/90">
                                      {localizeMecpCodes(mecp, mecpLang, { includeGps: false })}
                                    </p>
                                  </div>
                                );
                              })()}
                              <SarnegDecodeControl
                                payload={msg.payload}
                                messageTimestampMs={
                                  typeof msg.timestamp === 'number' ? msg.timestamp : Date.now()
                                }
                                licensedBlocked={sarnegLicensedBlocked}
                                autoDecode={sarnegIncidentAutoDecode}
                                onOpenSettings={openSarnegSettings}
                              />
                            </div>

                            {msg.meshBeacon && <MeshBeaconDetails meta={msg.meshBeacon} />}

                            <TranslatedMessageBlock
                              messageKey={`${protocol}:${identityId ?? myNodeNum}:${msg.id}`}
                              text={msg.payload}
                              incoming={!isOwn && isActive}
                              rowIndex={i}
                              onRowContentResize={scheduleMessageRowRemeasure}
                            />

                            {/* Transport + RF hop count on continuations (no header line) */}
                            {isContinuation && (incomingMeta || pathHashBadge) && (
                              <div className="mt-0.5 flex items-center justify-end gap-2">
                                {pathHashBadge}
                                {incomingMeta}
                              </div>
                            )}

                            {/* Delivery status for own messages */}
                            {isOwn && (msg.status || msg.mqttStatus) && (
                              <div className="mt-0.5 flex items-center justify-end gap-1">
                                {isOwn &&
                                  msg.status === 'sending' &&
                                  msg.packetId != null &&
                                  onCancelPendingDmAck && (
                                    <button
                                      type="button"
                                      aria-label={t('chatPanel.cancelPendingDmAckAria')}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onCancelPendingDmAck(msg.packetId!);
                                      }}
                                      className="text-2xs bg-ink-600 hover:bg-ink-500 rounded px-1.5 py-0.5 text-white"
                                    >
                                      {t('chatPanel.cancelPendingDmAck')}
                                    </button>
                                  )}
                                {isOwn && msg.status === 'failed' && (
                                  <AutoResendStatus protocol={protocol} msg={msg} />
                                )}
                                {isOwn &&
                                  msg.status === 'failed' &&
                                  !isReticulumTooLargeForPropagationError(msg.error) && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        if (channelSendBlockedUntilDump && msg.channel !== -1) {
                                          return;
                                        }
                                        onResend(msg);
                                      }}
                                      {...{ [PARENT_HOVER_ATTR]: '' }}
                                      className="text-ink-400 hover:text-ink-200 transition-colors"
                                      title={t('chatPanel.resendMessage')}
                                    >
                                      <RotateCcw
                                        aria-hidden
                                        className="h-3.5 w-3.5"
                                        trigger={parentIconTrigger}
                                        size={14}
                                      />
                                    </button>
                                  )}
                                {showLxmfDeliveryStatus && msg.status ? (
                                  <ReticulumMessageStatusBadge
                                    status={
                                      msg.status === 'sending' ||
                                      msg.status === 'acked' ||
                                      msg.status === 'failed' ||
                                      msg.status === 'blocked'
                                        ? msg.status
                                        : 'failed'
                                    }
                                    via={msg.receivedVia}
                                    deliveryMethod={msg.reticulumDeliveryMethod}
                                    error={msg.error}
                                  />
                                ) : capabilities.prefersDeviceDeliveryStatusOverMqtt &&
                                  msg.status ? (
                                  // Prefer RF/device delivery status over MQTT ✓ on MeshCore
                                  // (coverage line carries heard-by; MQTT badge was masking it).
                                  <MessageStatusBadge
                                    status={msg.status}
                                    transport="device"
                                    connectionType={connectionType}
                                    error={msg.error}
                                    ackProofStatus={msg.ackProofStatus}
                                    sfppPhase={msg.sfppPhase}
                                  />
                                ) : msg.mqttStatus ? (
                                  <>
                                    <MessageStatusBadge status={msg.mqttStatus} transport="mqtt" />
                                    {msg.status && (
                                      <MessageStatusBadge
                                        status={msg.status}
                                        transport="device"
                                        connectionType={connectionType}
                                        error={msg.error}
                                        ackProofStatus={msg.ackProofStatus}
                                        sfppPhase={msg.sfppPhase}
                                      />
                                    )}
                                  </>
                                ) : msg.status ? (
                                  <MessageStatusBadge
                                    status={msg.status}
                                    transport={isMqttOnly ? 'mqtt' : 'device'}
                                    connectionType={connectionType}
                                    error={msg.error}
                                    ackProofStatus={msg.ackProofStatus}
                                    sfppPhase={msg.sfppPhase}
                                  />
                                ) : null}
                                <RelayCoverageLine
                                  protocol={protocol}
                                  messageId={relayCoverageMessageKey(msg)}
                                  isOwn={isOwn}
                                  identityId={identityId}
                                />
                              </div>
                            )}
                            {isOwn && !(msg.status || msg.mqttStatus) && (
                              <div className="mt-0.5 flex items-center justify-end gap-1">
                                <RelayCoverageLine
                                  protocol={protocol}
                                  messageId={relayCoverageMessageKey(msg)}
                                  isOwn={isOwn}
                                  identityId={identityId}
                                />
                              </div>
                            )}
                            <ReachCheckLine
                              messageId={relayCoverageMessageKey(msg)}
                              isOwn={isOwn}
                              identityId={identityId}
                              failed={msg.status === 'failed'}
                            />
                          </div>

                          {/* Inline reaction trigger — visible on hover/focus-within, or always when alwaysShowMessageActions is set */}
                          <div
                            className={`message-actions-bar flex shrink-0 gap-0.5 rounded transition-all ${
                              alwaysShowMessageActions
                                ? 'opacity-100'
                                : 'opacity-0 group-focus-within/msg:opacity-100 group-hover/msg:opacity-100'
                            }`}
                          >
                            {/* Copy — always available */}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void writeClipboardText(msg.payload).catch((err: unknown) => {
                                  console.warn(
                                    'mcL0396 Failed to copy message:',
                                    errLikeToLogString(err),
                                  );
                                });
                              }}
                              {...{ [PARENT_HOVER_ATTR]: '' }}
                              className="message-action text-muted rounded p-1 text-xs"
                              aria-label={t('chatPanel.copyMessage')}
                              title={t('chatPanel.copyMessage')}
                            >
                              <Copy
                                aria-hidden
                                className="h-3.5 w-3.5"
                                trigger={parentIconTrigger}
                                size={14}
                              />
                            </button>
                            {!isOwn &&
                              showRfHops &&
                              getMessageRoute &&
                              onShowMessageRouteOnMap &&
                              capabilities.messageRouteDetail !== 'none' && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    showMessageRouteOnMap(msg);
                                  }}
                                  {...{ [PARENT_HOVER_ATTR]: '' }}
                                  className="message-action text-muted rounded p-1 text-xs"
                                  aria-label={t('chatPanel.showMessageRouteOnMap')}
                                  title={t('chatPanel.showMessageRouteOnMap')}
                                >
                                  <MapPin
                                    aria-hidden
                                    className="h-3.5 w-3.5"
                                    trigger={parentIconTrigger}
                                    size={14}
                                  />
                                </button>
                              )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (!window.confirm(t('chatPanel.deleteMessageConfirm'))) return;
                                const storeId =
                                  msg.storeId ??
                                  (msg.packetId != null
                                    ? String(msg.packetId)
                                    : msg.id != null
                                      ? String(msg.id)
                                      : null);
                                if (!identityId || storeId == null) return;
                                deleteMessage(identityId, storeId);
                                setKeptFocus((prev) => {
                                  if (prev?.protocol !== protocol) return prev;
                                  const row = prev.row;
                                  const rowStoreId =
                                    row.storeId ??
                                    (row.packetId != null
                                      ? String(row.packetId)
                                      : row.id != null
                                        ? String(row.id)
                                        : null);
                                  if (rowStoreId === storeId) return null;
                                  return prev;
                                });
                              }}
                              {...{ [PARENT_HOVER_ATTR]: '' }}
                              className="message-action text-muted rounded p-1 text-xs"
                              aria-label={t('chatPanel.deleteMessageLocal')}
                              title={t('chatPanel.deleteMessageLocal')}
                            >
                              <Trash2
                                aria-hidden
                                className="h-3.5 w-3.5"
                                trigger={parentIconTrigger}
                                size={14}
                              />
                            </button>
                            <MessageTranslateButton
                              messageKey={`${protocol}:${identityId ?? myNodeNum}:${msg.id}`}
                              text={msg.payload}
                            />
                            {isConnected && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReplyTo(msg);
                                    composerInputRef.current?.focus();
                                  }}
                                  {...{ [PARENT_HOVER_ATTR]: '' }}
                                  className="message-action text-muted rounded p-1 text-xs"
                                  aria-label={t('chatPanel.replyToMessage')}
                                  title={t('chatPanel.replyButton')}
                                >
                                  <CornerUpLeft
                                    aria-hidden
                                    className="h-3.5 w-3.5"
                                    trigger={parentIconTrigger}
                                    size={14}
                                  />
                                </button>
                                {!isOwn &&
                                  !isMqttOnly &&
                                  viewMode !== 'starred' &&
                                  hasRfMessageReception(msg) && (
                                    <button
                                      type="button"
                                      disabled={signalReportSending}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        void sendSignalReport(msg);
                                      }}
                                      {...{ [PARENT_HOVER_ATTR]: '' }}
                                      className="message-action text-muted rounded p-1 text-xs disabled:cursor-not-allowed disabled:opacity-40"
                                      aria-label={t('chatPanel.sendSignalReport')}
                                      title={t('chatPanel.sendSignalReport')}
                                    >
                                      <Signal
                                        aria-hidden
                                        className="h-3.5 w-3.5"
                                        trigger={parentIconTrigger}
                                        size={14}
                                      />
                                    </button>
                                  )}
                                {/* React — protocol-gated: MeshCom has no tapback primitive, and
                                    Meshtastic MQTT-origin parents cannot receive tapbacks (#341).
                                    LXMF reactions need a message hash, same as threaded reply. */}
                                {lxmfReplyHashReplies && !msg.reticulum_message_hash
                                  ? null
                                  : (() => {
                                      const mqttOriginReactionUnsupported =
                                        protocol === 'meshtastic' && msg.receivedVia === 'mqtt';
                                      const protocolReactionsUnsupported =
                                        !capabilities.hasTapbackReactions;
                                      const dumpBlockedChannelReaction =
                                        channelSendBlockedUntilDump && msg.channel !== -1;
                                      const reactionUnsupported =
                                        protocolReactionsUnsupported ||
                                        mqttOriginReactionUnsupported ||
                                        dumpBlockedChannelReaction;
                                      const reactionUnsupportedReason = dumpBlockedChannelReaction
                                        ? t('chatPanel.channelDumpPending')
                                        : protocolReactionsUnsupported
                                          ? t('chatPanel.sendErrors.meshcomReactionUnsupported')
                                          : t('chatPanel.sendErrors.mqttOriginReactionUnsupported');
                                      const reactLabel = reactionUnsupported
                                        ? reactionUnsupportedReason
                                        : t('chatPanel.addReaction');
                                      const reactTitle = reactionUnsupported
                                        ? reactionUnsupportedReason
                                        : t('chatPanel.reactButton');
                                      return (
                                        <button
                                          type="button"
                                          disabled={reactionUnsupported}
                                          onMouseDown={(e) => {
                                            if (reactionUnsupported) return;
                                            e.preventDefault();
                                          }}
                                          onClick={() => {
                                            if (reactionUnsupported) return;
                                            setReplyTo(null);
                                            const id = msg.packetId ?? msg.timestamp;
                                            if (chatPanelIsLinux()) {
                                              if (showPicker) {
                                                clearReactionCapture({ refocusComposer: true });
                                                setPickerOpenFor(null);
                                              } else {
                                                reactionPickerTarget.current = {
                                                  id,
                                                  channel: msg.channel,
                                                };
                                                reactionCapturePendingRef.current = true;
                                                setPickerOpenFor(id);
                                              }
                                            } else {
                                              reactionPickerTarget.current = {
                                                id,
                                                channel: msg.channel,
                                              };
                                              reactionCapturePendingRef.current = true;
                                              // The OS panel types into whatever has focus, and keyboard or
                                              // assistive-tech presses arrive without a mousedown. A focused
                                              // element must not be aria-hidden, so expose it by name until
                                              // clearReactionCapture hides it again.
                                              const captureInput = reactionHiddenInputRef.current;
                                              captureInput?.removeAttribute('aria-hidden');
                                              captureInput?.focus();
                                              void window.electronAPI
                                                .showEmojiPanel()
                                                .catch((e: unknown) => {
                                                  console.debug(
                                                    '[ChatPanel] showEmojiPanel failed ' +
                                                      errLikeToLogString(e),
                                                  );
                                                });
                                            }
                                          }}
                                          {...{ [PARENT_HOVER_ATTR]: '' }}
                                          className="message-action text-muted rounded p-1 text-xs disabled:cursor-not-allowed disabled:opacity-40"
                                          aria-label={reactLabel}
                                          title={reactTitle}
                                        >
                                          <Smile
                                            aria-hidden
                                            className="h-3.5 w-3.5"
                                            trigger={parentIconTrigger}
                                            size={14}
                                          />
                                        </button>
                                      );
                                    })()}
                                {/* Quick DM — MeshCore needs a real contact key (hide stubs / keyless). */}
                                {!isOwn &&
                                  !(
                                    protocol === 'meshcore' &&
                                    (isMeshcoreDmExcludedHwModel(
                                      nodes.get(msg.sender_id)?.hw_model,
                                    ) ||
                                      isMeshcoreLocalTerminalNode(nodes.get(msg.sender_id)) ||
                                      meshcoreIsChatStubNodeId(msg.sender_id) ||
                                      (identityId != null &&
                                        !hasMeshcoreDestinationPubKey(identityId, msg.sender_id)))
                                  ) && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        openDmTo(msg.sender_id);
                                      }}
                                      {...{ [PARENT_HOVER_ATTR]: '' }}
                                      className="message-action text-muted rounded p-1 text-xs"
                                      aria-label={t('chatPanel.directMessage', {
                                        name: displaySenderName,
                                      })}
                                      title={t('chatPanel.directMessage', {
                                        name: displaySenderName,
                                      })}
                                    >
                                      <Mail
                                        aria-hidden
                                        className="h-3.5 w-3.5"
                                        trigger={parentIconTrigger}
                                        size={14}
                                      />
                                    </button>
                                  )}
                                {/* Star message */}
                                {(() => {
                                  const starId = msgStarId(msg);
                                  const isStarred = starredIdSet.has(starId);
                                  return (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        toggleStar(msg);
                                      }}
                                      {...{ [PARENT_HOVER_ATTR]: '' }}
                                      className={`message-action-star rounded p-1 text-xs ${
                                        isStarred ? 'starred' : 'text-muted'
                                      }`}
                                      aria-label={
                                        isStarred
                                          ? t('chatPanel.unstarMessage')
                                          : t('chatPanel.starMessage')
                                      }
                                      title={
                                        isStarred
                                          ? t('chatPanel.unstarMessage')
                                          : t('chatPanel.starMessage')
                                      }
                                    >
                                      <Star
                                        aria-hidden
                                        className={`h-3.5 w-3.5 ${isStarred ? 'fill-current' : ''}`}
                                        trigger={parentIconTrigger}
                                        size={14}
                                      />
                                    </button>
                                  );
                                })()}
                              </>
                            )}
                          </div>
                        </div>

                        {/* Reaction picker — Linux: emoji-picker-element; macOS/Windows: showEmojiPanel() */}
                        {showPicker && chatPanelIsLinux() && (
                          <div
                            className={`${pickerOpensAbove ? 'order-first mb-1' : 'mt-1'} ${isOwn ? 'self-end' : 'self-start'}`}
                          >
                            <emoji-picker
                              ref={reactionPickerRef}
                              data-source={BUNDLED_EMOJI_DATA_SOURCE}
                              style={{ width: '320px' }}
                            />
                          </div>
                        )}

                        {/* Reaction badges */}
                        {reactionRows.length > 0 && (
                          <div
                            className={`mt-0.5 flex max-w-full flex-row flex-wrap gap-1 ${
                              isOwn ? 'justify-end' : 'justify-start'
                            }`}
                          >
                            {reactionRows.map((r, rIdx) => {
                              const hideReactorLabel = !isOwn && isOwnNode(r.sender_id);
                              const reactorLabel =
                                nodeDisplayName(nodes.get(r.sender_id), protocol) || r.sender_name;
                              const emojiChar = reactionDisplayGlyph(r.emoji, r.payload);
                              const reactionName = emojiDisplayLabel(r.emoji, r.payload);
                              const titleText = hideReactorLabel
                                ? t('chatPanel.reactionYouTitle', { name: reactionName })
                                : `${reactorLabel}: ${reactionName}`;
                              const ariaLabel = hideReactorLabel
                                ? t('chatPanel.reactionYouAria', { name: reactionName })
                                : t('chatPanel.reactionOtherAria', {
                                    reactor: reactorLabel,
                                    name: reactionName,
                                  });
                              return (
                                <span
                                  key={
                                    r.id != null
                                      ? `r-${r.id}`
                                      : `r-${r.sender_id}-${r.emoji}-${rIdx}`
                                  }
                                  role="img"
                                  className="bg-deep-black border-ink-800 inline-flex max-w-[min(100%,14rem)] cursor-default items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs"
                                  title={titleText}
                                  aria-label={ariaLabel}
                                >
                                  {!hideReactorLabel && (
                                    <span className="text-2xs text-ink-400 max-w-[5.5rem] truncate">
                                      {reactorLabel}
                                    </span>
                                  )}
                                  <span className="shrink-0">{emojiChar}</span>
                                </span>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {viewOutboxRows.map((row) => (
            <OutboxBubble
              key={row.id}
              row={row}
              onRetry={retryOutbox}
              onCancel={cancelOutbox}
              onEditScheduled={(r) => {
                setEditingScheduledRow(r);
              }}
            />
          ))}
          <div ref={messagesEndRef} />
        </div>

        {/* Scroll to unread / bottom button */}
        {showScrollButton && (
          <button
            type="button"
            onClick={() => {
              scrollToUnreadOrBottom();
            }}
            className="bg-sidebar-active-bg border-secondary-dark hover:bg-secondary-dark shadow-level-3 text-ink-200 absolute bottom-2 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-all"
          >
            <ArrowDown aria-hidden className="h-3.5 w-3.5" trigger={parentIconTrigger} size={14} />
            {hasUnreadDivider ? t('chatPanel.jumpToUnread') : t('chatPanel.jumpToLatest')}
          </button>
        )}
      </div>

      {/* Hidden input: macOS/Windows native emoji panel inserts here for tapback reactions.
          aria-hidden only while idle; the React button removes it before focusing the input. */}
      <input
        ref={reactionHiddenInputRef}
        aria-hidden="true"
        aria-label={t('chatPanel.addReaction')}
        tabIndex={-1}
        readOnly={false}
        onBlur={() => {
          clearReactionCapture();
        }}
        onKeyDown={handleHiddenReactionKeyDown}
        style={{ position: 'absolute', opacity: 0, width: 0, height: 0, pointerEvents: 'none' }}
      />

      {/* Compose emoji picker — Linux only; macOS/Windows use native showEmojiPanel() */}
      {protocol === 'reticulum' &&
        hasRncpTransfer &&
        isDmMode &&
        reticulumDmDestinationHash != null && (
          <ChatDmRncpOfferBanner lxmfPeerHash={reticulumDmDestinationHash} />
        )}
      {protocol === 'reticulum' && isDmMode && reticulumDmMissingLxmf ? (
        <div
          role="status"
          className="mt-1 rounded border border-orange-700/50 bg-orange-950/40 px-2 py-1.5 text-xs text-orange-200"
        >
          {t('chatPanel.reticulumChatNeedsLxmfDelivery')}
        </div>
      ) : null}
      {protocol === 'reticulum' && hasLxmfPaper ? (
        <ChatPaperScanControl sidecarRunning={reticulumStackLive} />
      ) : null}
      {viewMode !== 'starred' && mecpComposeEnabled ? (
        <MecpComposeModal
          key={mecpComposeSession}
          open={mecpComposeOpen}
          mode={mecpComposeMode}
          onClose={() => {
            setMecpComposeOpen(false);
          }}
          resolveGps={resolveShareLocation}
          onSend={async (text) => {
            if ((viewMode === 'dm' || dmOnlyChat) && activeDmNode == null) {
              const message = t('chatPanel.selectDmFirst');
              setChatActionError({ message, viewKey });
              throw new Error(message);
            }
            await sendEmergencyText(text, {
              isSendAvailable: outboxSendAvailable,
              sendFn: (payload) => sendChunkForResult(payload),
              queueOutbox,
              protocol,
              viewKey,
              channel,
              toNode: viewMode === 'dm' && activeDmNode != null ? activeDmNode : null,
            });
          }}
        />
      ) : null}
      {viewMode !== 'starred' ? (
        <ChatComposer
          className="mt-1 shrink-0"
          protocol={protocol}
          identityId={identityId}
          viewKey={viewKey}
          isConnected={isConnected}
          connectionType={connectionType}
          isMqttOnly={isMqttOnly}
          isDmMode={isDmMode}
          disabled={
            composerDisabled ||
            (channelSendBlockedUntilDump && channelViewActive) ||
            (dmOnlyChat && activeDmNode == null) ||
            reticulumDmMissingLxmf
          }
          composerContext={viewMode === 'dm' ? 'dm' : 'channel'}
          senderDisplayName={composerSelfDisplayName}
          placeholder={composePlaceholder}
          replyTo={replyTo}
          onReplyClear={() => {
            setReplyTo(null);
          }}
          mentionNodes={nodes}
          outboxChannel={channel}
          outboxDestination={viewMode === 'dm' && activeDmNode != null ? activeDmNode : undefined}
          queueOutbox={queueOutbox}
          outboxRows={outboxRows}
          rescheduleOutbox={rescheduleOutboxRow}
          discardOutbox={discardOutbox}
          revokeOutboxRows={revokeOutboxRows}
          publishScheduledOutboxRows={publishScheduledOutboxRows}
          allowScheduledSend
          onSendChunk={handleSendChunk}
          payloadLimit={effectiveComposerPayloadLimit}
          lxmfReplyHashReplies={lxmfReplyHashReplies}
          showFloodScopeOverride={typeof applyMeshcoreFloodScopeHashtag === 'function'}
          floodScopeStorageKey={viewMode === 'dm' ? undefined : channelScopeKey}
          floodScopePresets={meshcoreFloodScopePresets}
          onRememberFloodScopePreset={onRememberMeshcoreFloodScopePreset}
          resolveShareLocation={resolveShareLocation}
          sarnegLicensedBlocked={sarnegLicensedBlocked}
          onSendLocationWaypoint={
            onSendLocationWaypoint
              ? async (lat, lon) => {
                  if (channelSendBlockedUntilDump && channelViewActive) {
                    throw new Error(t('chatPanel.channelDumpPending'));
                  }
                  await onSendLocationWaypoint(lat, lon, channel === -1 ? 0 : channel);
                }
              : undefined
          }
          onSendSuccess={() => {
            setUnreadDividerTimestamp(0);
          }}
          roomMacroMatch={
            channelViewActive
              ? (plan) =>
                  (plan.kind === 'meshcore-channel' || plan.kind === 'meshtastic-channel') &&
                  plan.protocol === protocol &&
                  plan.channelIndex === channel
              : undefined
          }
          textareaRef={composerInputRef}
          actionSlot={
            <>
              {protocol === 'reticulum' &&
              hasReticulumFileAttachments &&
              isDmMode &&
              identityId != null &&
              activeDmNode != null &&
              !reticulumDmMissingLxmf ? (
                <ReticulumAttachControl
                  key={`dm-attach-${activeDmNode}`}
                  identityId={identityId}
                  destination={activeDmNode}
                  disabled={composerDisabled || !isConnected || !reticulumStackLive}
                  onOpenPropagationSettings={onOpenPropagationSettings}
                />
              ) : null}
              {mecpComposeEnabled ? (
                <>
                  <ConversationToolbarTooltipButton
                    tooltip={t('mecp.compose.openRequest')}
                    aria-label={t('mecp.compose.openRequest')}
                    className="flex h-[2.625rem] min-w-[2.625rem] shrink-0 items-center justify-center rounded-lg border border-red-600/70 bg-red-950/50 px-2.5 text-red-300 transition-colors hover:bg-red-900/60 hover:text-red-200 disabled:opacity-50"
                    onClick={() => {
                      setMecpComposeMode('request');
                      setMecpComposeSession((n) => n + 1);
                      setMecpComposeOpen(true);
                    }}
                  >
                    <Siren aria-hidden className="h-4 w-4" trigger={parentIconTrigger} size={16} />
                  </ConversationToolbarTooltipButton>
                  <ConversationToolbarTooltipButton
                    tooltip={t('mecp.compose.openResponse')}
                    aria-label={t('mecp.compose.openResponse')}
                    className="flex h-[2.625rem] min-w-[2.625rem] shrink-0 items-center justify-center rounded-lg border border-blue-600/70 bg-blue-950/50 px-2.5 text-blue-300 transition-colors hover:bg-blue-900/60 hover:text-blue-200 disabled:opacity-50"
                    onClick={() => {
                      setMecpComposeMode('response');
                      setMecpComposeSession((n) => n + 1);
                      setMecpComposeOpen(true);
                    }}
                  >
                    <ShieldCheck
                      aria-hidden
                      className="h-4 w-4"
                      trigger={parentIconTrigger}
                      size={16}
                    />
                  </ConversationToolbarTooltipButton>
                </>
              ) : undefined}
            </>
          }
          onVoiceMemo={
            protocol === 'reticulum' &&
            hasReticulumVoiceMemo &&
            isDmMode &&
            onVoiceMemo != null &&
            !reticulumDmMissingLxmf
              ? () => {
                  if (activeDmNode == null) return;
                  onVoiceMemo(activeDmNode);
                }
              : undefined
          }
        />
      ) : null}

      {editingScheduledRow != null && (
        <ScheduledSendDialog
          mode="edit"
          text={editingScheduledRow.payload}
          initialAt={editingScheduledRow.nextRetryAt ?? undefined}
          textEditable={editingScheduledRow.groupId == null}
          onConfirm={async ({ text, scheduledAt }) => {
            const ok = await editScheduledOutbox(editingScheduledRow.id, {
              payload: text,
              scheduledAt,
            });
            if (ok) setEditingScheduledRow(null);
            return ok;
          }}
          onCancel={closeEditingScheduled}
        />
      )}

      {chatActionError?.viewKey === viewKey && (
        <div role="alert" className="mt-2 px-1 text-sm text-red-400">
          {chatActionError.message}
        </div>
      )}
    </div>
  );
}

export default memo(ChatPanel);
