import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';

import type { ChatMessage, MeshProtocol } from '@/renderer/lib/types';
import { REGISTERED_MESH_PROTOCOLS } from '@/renderer/lib/types';

import { isMeshcoreRoomChatMessage } from '../hooks/meshcore/meshcoreHookPreamble';
import { isAppWindowInactive } from '../lib/appWindowActivity';
import { type ChatNotificationTarget, notifyInactiveChat } from '../lib/chatDesktopNotifications';
import {
  buildChatMessageKeyCounts,
  CHAT_NOTIF_MUTED_STORAGE_KEY,
  diffNewChatMessages,
  isChatPanelActiveForProtocol,
  resolveInactiveChatNotification,
} from '../lib/chatInactiveNotifications';
import {
  CHAT_KEYWORD_ALERT_COOLDOWN_MS,
  getChatKeywordAlertRules,
  matchChatKeywordAlertRules,
} from '../lib/chatKeywordAlerts';
import { getChatNotificationMode, mentionsLocalChatIdentity } from '../lib/chatNotificationPolicy';
import { playMessageNotification } from '../lib/chatNotifications';
import { loadMutedViews } from '../lib/chatPanelProtocolStorage';
import { chatViewKeyForMessage, resolveChatNotificationType } from '../lib/chatUnreadCounts';
import { fireNotification } from '../lib/desktopNotification';
import { isMecpMessage } from '../lib/mecp/mecpMessages';
import { buildMeshtasticReplyParentIndex } from '../lib/replyPreview';
import { remapPersistedReticulumDmMutes } from '../lib/reticulum/remapPersistedReticulumDmMutes';
import { useToast } from './Toast';

const EMPTY_OWN_IDS = new Set<number>();
const EMPTY_MESSAGES: Record<MeshProtocol, ChatMessage[]> = {
  meshtastic: [],
  meshcore: [],
  reticulum: [],
  meshcom: [],
};

export interface InactiveProtocolNotifierProps {
  activeProtocol: MeshProtocol;
  ownNodeIdsByProtocol?: Partial<Record<MeshProtocol, ReadonlySet<number>>>;
  /**
   * Prefer App’s already-derived `uiMessagesByProtocol` so this notifier does not
   * re-run the store→UI pipeline on the hot path.
   */
  messagesByProtocol?: Record<MeshProtocol, ChatMessage[]>;
  /** Protocols enabled in App → Protocols; disabled ones never toast. */
  enabledProtocols?: readonly MeshProtocol[];
  /** Optional click handler for OS desktop notifications raised here. */
  onOpenNotification?: (target: ChatNotificationTarget) => void;
}

/**
 * Passive notifier for all registered protocols:
 * - Toasts when an inactive protocol receives new chat messages.
 * - Tracks per-message identities instead of `messages.length` so notifications keep firing at
 *   `MAX_IN_MEMORY_CHAT_MESSAGES` and on the first message (`0 → 1`).
 * - Plays sound + OS desktop notifications for MeshCom (inactive tab/protocol/window), and
 *   covers cap-rotation / first-message notifications for other protocols when length did not grow.
 */
export function InactiveProtocolNotifier({
  activeProtocol,
  ownNodeIdsByProtocol,
  messagesByProtocol = EMPTY_MESSAGES,
  enabledProtocols = REGISTERED_MESH_PROTOCOLS,
  onOpenNotification,
}: InactiveProtocolNotifierProps) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const resolvedMessages = messagesByProtocol;
  const enabledProtocolsRef = useRef(enabledProtocols);
  useEffect(() => {
    enabledProtocolsRef.current = enabledProtocols;
  }, [enabledProtocols]);
  const seenKeysRef = useRef<Record<MeshProtocol, Map<string, number>> | null>(null);
  const prevLenRef = useRef<Record<MeshProtocol, number> | null>(null);
  const hadNonEmptyRef = useRef<Record<MeshProtocol, boolean> | null>(null);
  const mountedAtRef = useRef<number | null>(null);
  const prevActiveProtocolRef = useRef<MeshProtocol>(activeProtocol);
  const keywordAlertAtRef = useRef(new Map<string, number>());

  useEffect(() => {
    if (
      seenKeysRef.current === null ||
      prevLenRef.current === null ||
      hadNonEmptyRef.current === null
    ) {
      mountedAtRef.current = Date.now();
      seenKeysRef.current = Object.fromEntries(
        REGISTERED_MESH_PROTOCOLS.map((p) => [p, buildChatMessageKeyCounts(resolvedMessages[p])]),
      ) as Record<MeshProtocol, Map<string, number>>;
      prevLenRef.current = Object.fromEntries(
        REGISTERED_MESH_PROTOCOLS.map((p) => [p, resolvedMessages[p].length]),
      ) as Record<MeshProtocol, number>;
      hadNonEmptyRef.current = Object.fromEntries(
        REGISTERED_MESH_PROTOCOLS.map((p) => [p, resolvedMessages[p].length > 0]),
      ) as Record<MeshProtocol, boolean>;
      prevActiveProtocolRef.current = activeProtocol;
      return;
    }

    const activeChanged = prevActiveProtocolRef.current !== activeProtocol;
    prevActiveProtocolRef.current = activeProtocol;

    for (const protocol of REGISTERED_MESH_PROTOCOLS) {
      const allForProtocol = resolvedMessages[protocol];
      const prevLen = prevLenRef.current[protocol];
      const wasEverNonEmpty = hadNonEmptyRef.current[protocol];
      const { newMessages: newMsgs, nextCounts } = diffNewChatMessages(
        allForProtocol,
        seenKeysRef.current[protocol],
      );
      seenKeysRef.current[protocol] = nextCounts;
      prevLenRef.current[protocol] = allForProtocol.length;
      if (allForProtocol.length > 0) {
        hadNonEmptyRef.current[protocol] = true;
      }

      if (newMessagesEmpty(newMsgs) || !enabledProtocols.includes(protocol)) continue;
      // Asynchronous DB hydration after connect lands as a multi-row 0 → N batch (or a
      // pre-mount row) when the protocol has never been populated yet; adopt it as the
      // baseline without notifying, while preserving notifications for a genuine 0 → 1 live hit.
      const mountedAt = mountedAtRef.current ?? 0;
      const isInitialAsyncHydration =
        !wasEverNonEmpty &&
        prevLen === 0 &&
        (newMsgs.length > 1 ||
          newMsgs.every((m) => typeof m.receivedAt === 'number' && m.receivedAt < mountedAt));
      if (isInitialAsyncHydration) continue;
      // When switching away from a protocol, do not immediately toast messages that arrived before switch.
      const isInactiveProtocol = protocol !== activeProtocol;
      const own = ownNodeIdsByProtocol?.[protocol] ?? EMPTY_OWN_IDS;
      remapPersistedReticulumDmMutes();
      const mutedViews = loadMutedViews(protocol);
      const globallyMuted = localStorage.getItem(CHAT_NOTIF_MUTED_STORAGE_KEY) === '1';

      // Keyword/regex watch rules are independent of conversation mutes (they are an explicit
      // "tell me when this appears" rule). Emergency MECP messages keep their dedicated owners.
      for (const message of newMsgs) {
        if (message.emoji || message.isHistory || message.viaStoreForward) continue;
        if (message.status === 'sending' || message.status === 'failed') continue;
        if (message.localOutbound === true) continue;
        if (message.sender_id !== 0 && own.has(message.sender_id)) continue;
        if (isMecpMessage(message.payload)) continue;
        void Promise.resolve(matchChatKeywordAlertRules(message.payload, protocol)).then(
          (matched) => {
            let keywordSoundPending = false;
            let currentMuted = false;
            try {
              currentMuted = localStorage.getItem(CHAT_NOTIF_MUTED_STORAGE_KEY) === '1';
            } catch (e: unknown) {
              console.debug('[renderer/components/InactiveProtocolNotifier] catch:', e);
            }
            if (!enabledProtocolsRef.current.includes(protocol)) return;
            const currentRules = new Map(getChatKeywordAlertRules().map((rule) => [rule.id, rule]));
            const nowMs = Date.now();
            for (const rule of matched) {
              const current = currentRules.get(rule.id);
              if (
                current?.pattern !== rule.pattern ||
                current.regex !== rule.regex ||
                current.caseSensitive !== rule.caseSensitive ||
                current.scope !== rule.scope
              ) {
                continue;
              }
              const cooldownKey = `${protocol}:${rule.id}`;
              if (
                nowMs - (keywordAlertAtRef.current.get(cooldownKey) ?? 0) <
                CHAT_KEYWORD_ALERT_COOLDOWN_MS
              ) {
                continue;
              }
              keywordAlertAtRef.current.set(cooldownKey, nowMs);
              keywordSoundPending = keywordSoundPending || !currentMuted;
              const sender = message.sender_name || String(message.sender_id);
              fireNotification(
                t('chatKeywordAlerts.alertTitle', { pattern: rule.pattern }),
                t('chatKeywordAlerts.alertBody', {
                  sender,
                  protocol: t(`connectionPanel.bleOwner.${protocol}`),
                  payload: message.payload,
                }),
                { silent: currentMuted },
              );
            }
            if (keywordSoundPending) playMessageNotification('dm');
          },
        );
      }

      if (isInactiveProtocol && !activeChanged) {
        const meshtasticReplyIndex =
          protocol === 'meshtastic' ? buildMeshtasticReplyParentIndex(allForProtocol) : undefined;
        const realNew = newMsgs.filter((m) => {
          if (m.emoji || m.isHistory || m.viaStoreForward) return false;
          if (m.status === 'sending' || m.status === 'failed') return false;
          if (m.sender_id !== 0 && own.has(m.sender_id)) return false;
          if (
            protocol === 'meshcom' &&
            m.sender_id === 0 &&
            typeof m.sender_name === 'string' &&
            m.sender_name.trim().length > 0
          ) {
            return false;
          }
          // Preserve the existing passive emergency toast; dedicated MECP
          // alert owners continue to enforce their own severity/mute policy.
          if (isMecpMessage(m.payload)) return true;
          if (globallyMuted) return false;
          // Room posts retain their existing passive toast, without adding a new sound path.
          if (isMeshcoreRoomChatMessage(m)) {
            return (
              !mutedViews.has(`room:${m.roomServerId}`) &&
              (getChatNotificationMode() === 'all' ||
                mentionsLocalChatIdentity(m.payload, protocol, own, m.replyPreviewSender))
            );
          }
          return (
            !mutedViews.has(chatViewKeyForMessage(m, protocol, own)) &&
            resolveChatNotificationType(
              m,
              allForProtocol,
              own,
              protocol,
              undefined,
              meshtasticReplyIndex,
            ) != null
          );
        });
        if (realNew.length > 0) {
          addToast(
            t('toasts.newMessages', {
              protocol: t(`connectionPanel.bleOwner.${protocol}`),
              count: realNew.length,
            }),
            'info',
            6000,
          );
        }
      }

      // Sound + OS desktop notifications:
      // - Always for MeshCom (App's legacy inactive effects omit MeshCom).
      // - For other protocols when App's length-based effects cannot fire (at in-memory cap where
      //   length did not grow, or the very first live message 0 → 1 skipped by App's isInitialRef).
      //   Once a protocol has ever been non-empty, App's isInitialRef is already false, so a later
      //   clear-to-0 followed by 0 → 1 IS handled by App (avoiding duplicate issuance).
      const appLengthEffectWillHandle =
        protocol !== 'meshcom' && wasEverNonEmpty && allForProtocol.length > prevLen;
      const isActiveAndChatFocused =
        protocol === activeProtocol &&
        isChatPanelActiveForProtocol(protocol) &&
        !isAppWindowInactive();
      if (!appLengthEffectWillHandle && !isActiveAndChatFocused) {
        const ownSenderId = [...own][0] ?? 0;
        const notification = resolveInactiveChatNotification({
          newMessages: newMsgs,
          allMessages: allForProtocol,
          protocol,
          ownNodeIds: own,
          ownSenderId,
          mutedViews,
          notifGloballyMuted: globallyMuted,
        });
        if (notification) {
          playMessageNotification(notification.type);
          if (isAppWindowInactive()) {
            notifyInactiveChat({
              protocol,
              notification,
              onOpen: onOpenNotification ?? (() => {}),
            });
          }
        }
      }
    }
  }, [
    activeProtocol,
    ownNodeIdsByProtocol,
    resolvedMessages,
    enabledProtocols,
    onOpenNotification,
    addToast,
    t,
  ]);

  return null;
}

function newMessagesEmpty(messages: readonly ChatMessage[]): boolean {
  return messages.length === 0;
}
