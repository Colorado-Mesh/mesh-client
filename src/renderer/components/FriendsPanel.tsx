import { Heart, MessageCircle, Trash2, UserMinus } from 'lucide-react-motion';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { computeDmUnreadCounts } from '@/renderer/lib/chatUnreadCounts';
import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { ICON_MD } from '@/renderer/lib/icons/iconClass';
import { nodeDisplayName } from '@/renderer/lib/nodeLongNameOrHex';
import { useRadioProvider } from '@/renderer/lib/radio/providerFactory';
import { resolveReticulumDestinationHash } from '@/renderer/lib/reticulum/destHash';
import { canonicalizeReticulumChatDmNodeId } from '@/renderer/lib/reticulum/resolveReticulumChatLxmfDest';
import type { ChatMessage, MeshNode, MeshProtocol } from '@/renderer/lib/types';
import { useFriendsStore } from '@/renderer/stores/friendsStore';
import { useWordFilterStore } from '@/renderer/stores/wordFilterStore';
import { touch } from '@/shared/touch';

import { ConfirmModal } from './ConfirmModal';
import { useReticulumPeerTransferMenu } from './reticulum/ReticulumPeerTransferMenu';
import { useToast } from './Toast';
import { buttonClassName } from './ui/Button';

export interface FriendsPanelProps {
  protocol: MeshProtocol;
  identityId: string | null;
  nodes: Map<number, MeshNode>;
  messages: readonly ChatMessage[];
  ownNodeIds: ReadonlySet<number>;
  persistedLastRead: Readonly<Record<string, number>>;
  excludeDmPeer?: (peer: number) => boolean;
  onOpenDm: (nodeId: number) => void;
  /** Clear saved direct messages with one friend (Friends asks for confirmation first). */
  onClearDmMessages?: (nodeId: number) => Promise<void> | void;
  isActive?: boolean;
}

/** Curated DM shortlist for the active protocol identity. */
export default function FriendsPanel({
  protocol,
  identityId,
  nodes,
  messages,
  ownNodeIds,
  persistedLastRead,
  excludeDmPeer,
  onOpenDm,
  onClearDmMessages,
}: FriendsPanelProps) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const byIdentity = useFriendsStore((s) => s.byIdentity);
  const removeFriend = useFriendsStore((s) => s.removeFriend);
  const wordFilterEnabled = useWordFilterStore((s) => s.enabled);
  const wordFilterWords = useWordFilterStore((s) => s.words);
  const wordFilterDisabledConversations = useWordFilterStore((s) => s.disabledConversations);
  const { openMenu: openTransferMenu, menu: transferMenu } = useReticulumPeerTransferMenu();
  const transferEnabled = useRadioProvider(protocol).hasRncpTransfer;
  const [pendingClear, setPendingClear] = useState<{
    nodeId: number;
    name: string;
    protocol: MeshProtocol;
    identityId: string | null;
  } | null>(null);
  const [clearing, setClearing] = useState(false);

  const activePendingClear =
    pendingClear?.protocol === protocol && pendingClear.identityId === identityId
      ? pendingClear
      : null;

  const confirmClearDm = async () => {
    if (!activePendingClear || !onClearDmMessages || clearing) return;
    const target = activePendingClear;
    setClearing(true);
    try {
      await onClearDmMessages(target.nodeId);
      setPendingClear(null);
    } catch (e) {
      console.debug('[FriendsPanel] clear DM messages failed ' + errLikeToLogString(e));
      setPendingClear(null);
      addToast(
        t('chatPanel.clearDmMessagesFailed', {
          name: target.name,
          message: errLikeToLogString(e),
        }),
        'error',
      );
    } finally {
      setClearing(false);
    }
  };

  const openRowTransferMenu = (anchor: HTMLElement, row: { nodeId: number; name: string }) => {
    const hash =
      nodes.get(row.nodeId)?.reticulum_destination_hash ??
      resolveReticulumDestinationHash(row.nodeId);
    if (!hash) return;
    openTransferMenu(anchor, { lxmfHash: hash, label: row.name, identityId });
  };

  const friendIds = useMemo(() => {
    if (!identityId) return [] as number[];
    return byIdentity[identityId] ?? [];
  }, [byIdentity, identityId]);

  const dmUnread = useMemo(() => {
    touch(wordFilterEnabled);
    touch(wordFilterWords);
    touch(wordFilterDisabledConversations);
    return computeDmUnreadCounts(messages, persistedLastRead, ownNodeIds, protocol, {
      excludeDmPeer,
    });
  }, [
    excludeDmPeer,
    messages,
    ownNodeIds,
    persistedLastRead,
    protocol,
    wordFilterDisabledConversations,
    wordFilterEnabled,
    wordFilterWords,
  ]);

  const rows = useMemo(() => {
    return friendIds
      .map((nodeId) => {
        const node = nodes.get(nodeId);
        const name = nodeDisplayName(node, protocol) || t('friends.unknownPeer', { id: nodeId });
        // Canonicalize always: non-Reticulum ids have no LXMF remap and round-trip unchanged.
        const unreadKey = canonicalizeReticulumChatDmNodeId(nodeId);
        return {
          nodeId,
          name,
          unread: dmUnread.get(unreadKey) ?? 0,
          missing: !node,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [dmUnread, friendIds, nodes, protocol, t]);

  return (
    <div data-panel-anchor="Friends" className="flex h-full min-h-0 flex-col gap-3 p-3">
      <div className="flex items-start gap-2">
        <Heart aria-hidden className={`${ICON_MD} text-bright-green mt-0.5`} size={16} />
        <div className="min-w-0">
          <h2 className="text-ink-100 text-title font-semibold">{t('friends.title')}</h2>
          <p className="text-muted text-label mt-1">{t('friends.intro')}</p>
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="text-muted text-body rounded-card border-ink-700 border border-dashed px-3 py-6 text-center">
          {t('friends.empty')}
        </p>
      ) : (
        <ul className="border-ink-700 divide-ink-800 rounded-card divide-y overflow-y-auto border">
          {rows.map((row) => (
            <li
              key={row.nodeId}
              className="flex items-center gap-2 px-3 py-2"
              onContextMenu={
                transferEnabled &&
                (nodes.get(row.nodeId)?.reticulum_destination_hash ||
                  resolveReticulumDestinationHash(row.nodeId))
                  ? (e) => {
                      e.preventDefault();
                      const anchor =
                        e.currentTarget.querySelector<HTMLElement>('button') ?? e.currentTarget;
                      openRowTransferMenu(anchor, row);
                    }
                  : undefined
              }
            >
              <button
                type="button"
                className="hover:bg-ink-800/60 rounded-control flex min-w-0 flex-1 items-center gap-2 px-1 py-1 text-left"
                aria-label={
                  row.unread > 0
                    ? t('friends.openDmWithUnread', { name: row.name, count: row.unread })
                    : t('friends.openDm', { name: row.name })
                }
                onClick={() => {
                  onOpenDm(row.nodeId);
                }}
                onKeyDown={
                  transferEnabled
                    ? (e) => {
                        if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
                          e.preventDefault();
                          openRowTransferMenu(e.currentTarget, row);
                        }
                      }
                    : undefined
                }
              >
                <MessageCircle aria-hidden className={`${ICON_MD} text-muted shrink-0`} size={16} />
                <span
                  className={`text-body min-w-0 truncate ${row.missing ? 'text-muted' : 'text-ink-100'}`}
                >
                  {row.name}
                </span>
                {row.unread > 0 ? (
                  <span className="text-2xs ml-auto inline-flex h-4 min-w-[1.1rem] items-center justify-center rounded-full bg-red-600 px-0.5 font-semibold text-white">
                    {row.unread > 99 ? '99+' : row.unread}
                  </span>
                ) : null}
              </button>
              {onClearDmMessages ? (
                <button
                  type="button"
                  className={buttonClassName('secondary', 'sm')}
                  aria-label={t('friends.clearMessagesAria', { name: row.name })}
                  title={t('friends.clearMessages')}
                  disabled={clearing}
                  onClick={() => {
                    setPendingClear({
                      nodeId: row.nodeId,
                      name: row.name,
                      protocol,
                      identityId,
                    });
                  }}
                >
                  <Trash2 aria-hidden className={ICON_MD} size={16} />
                </button>
              ) : null}
              <button
                type="button"
                className={buttonClassName('secondary', 'sm')}
                aria-label={t('friends.removeAria', { name: row.name })}
                title={t('friends.remove')}
                onClick={() => {
                  if (identityId) removeFriend(identityId, row.nodeId);
                }}
              >
                <UserMinus aria-hidden className={ICON_MD} size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {activePendingClear ? (
        <ConfirmModal
          title={t('chatPanel.clearDmMessagesTitle', { name: activePendingClear.name })}
          message={t('chatPanel.clearDmMessagesMessage', { name: activePendingClear.name })}
          confirmLabel={t('chatPanel.clearDmMessages')}
          danger
          confirmDisabled={clearing}
          onConfirm={() => {
            void confirmClearDm();
          }}
          onCancel={() => {
            if (!clearing) setPendingClear(null);
          }}
        />
      ) : null}
      {transferMenu}
    </div>
  );
}
