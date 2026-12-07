import { RefreshCw, X } from 'lucide-react-motion';
import { useTranslation } from 'react-i18next';

import { errLikeToLogString } from '@/renderer/lib/errLikeToLogString';
import { rrcNickColorClass } from '@/renderer/lib/rrcNickColor';
import { rrcIdentityHashesMatch } from '@/renderer/lib/rrcRoomMembers';
import { useBlockStore } from '@/renderer/stores/blockStore';
import { isValidBlockedContactHash } from '@/shared/blockedContactHash';
import type { RrcRoomMember } from '@/shared/rrc-types';

import { useToast } from '../Toast';
import { IconButton } from '../ui/Button';

function formatHash(hash: string): string {
  if (hash.startsWith('nick:')) return hash.slice(5);
  return hash.slice(0, 8);
}

/** A member can be blocked only with a full identity hash, and never as our own identity. */
function canBlockMember(
  m: RrcRoomMember,
  localIdentityHash: string | null | undefined,
  blockIdentityId: string | null | undefined,
): boolean {
  if (!blockIdentityId || !isValidBlockedContactHash(m.identity_hash)) return false;
  return !(localIdentityHash && rrcIdentityHashesMatch(m.identity_hash, localIdentityHash));
}

/** Members of the open room; RrcPanel places it as a docked panel or a sheet (ConversationLayout). */
export interface RrcNickListProps {
  members: RrcRoomMember[];
  busy: boolean;
  onRefreshWho: () => void;
  onNickClick: (member: RrcRoomMember) => void;
  onClose: () => void;
  /** Our own RRC identity hash, so our own row never offers Block. */
  localIdentityHash?: string | null;
  /**
   * Reticulum identity whose blocklist Block / Unblock writes. Null hides the block controls.
   */
  blockIdentityId?: string | null;
}

export function RrcNickList({
  members,
  busy,
  onRefreshWho,
  onNickClick,
  onClose,
  localIdentityHash,
  blockIdentityId,
}: RrcNickListProps) {
  const { t } = useTranslation();
  const { addToast } = useToast();
  const blockedHashes = useBlockStore((s) => s.byProtocol.reticulum?.hashes);
  const block = useBlockStore((s) => s.block);
  const unblock = useBlockStore((s) => s.unblock);

  const toggleBlock = (m: RrcRoomMember, isBlocked: boolean) => {
    if (!blockIdentityId) return;
    const hash = m.identity_hash.trim().toLowerCase();
    const write = isBlocked ? unblock : block;
    void write('reticulum', blockIdentityId, hash).catch((err: unknown) => {
      console.debug('[RrcNickList] block toggle failed ' + errLikeToLogString(err));
      addToast(t('rrc.blockMemberFailed'), 'error');
    });
  };

  return (
    <>
      <div className="border-ink-800 flex min-h-14 shrink-0 items-center gap-1 border-b pr-2 pl-3">
        <h3 className="text-ink-200 min-w-0 flex-1 truncate text-sm font-semibold">
          {t('rrc.members')}{' '}
          <span className="text-muted font-mono text-xs font-normal">{members.length}</span>
        </h3>
        <IconButton
          size="sm"
          aria-label={t('rrc.refreshWho')}
          disabled={busy}
          onClick={onRefreshWho}
          icon={<RefreshCw aria-hidden className="h-3.5 w-3.5" size={14} />}
        />
        <IconButton
          size="sm"
          aria-label={t('rrc.hideMembers')}
          onClick={onClose}
          icon={<X aria-hidden className="h-4 w-4" size={16} />}
        />
      </div>
      <ul className="text-body min-h-0 flex-1 space-y-0.5 overflow-y-auto p-2">
        {members.map((m) => {
          const label = m.nickname || formatHash(m.identity_hash);
          const isBlocked = blockedHashes?.has(m.identity_hash.trim().toLowerCase()) ?? false;
          return (
            <li key={m.identity_hash} className="flex items-center gap-1">
              <button
                type="button"
                className={`hover:bg-sidebar-active-bg/60 min-w-0 flex-1 truncate rounded-lg px-2 py-1.5 text-left ${rrcNickColorClass(label)}${isBlocked ? 'line-through opacity-60' : ''}`}
                aria-label={t('rrc.msgNick', { name: label })}
                title={t('rrc.msgNick', { name: label })}
                onClick={() => {
                  onNickClick(m);
                }}
              >
                {label}
              </button>
              {canBlockMember(m, localIdentityHash, blockIdentityId) ? (
                <button
                  type="button"
                  className="text-muted shrink-0 rounded px-1.5 py-1 text-xs font-medium hover:text-red-400"
                  aria-label={
                    isBlocked
                      ? t('rrc.unblockMemberAria', { name: label })
                      : t('rrc.blockMemberAria', { name: label })
                  }
                  title={
                    isBlocked
                      ? t('rrc.unblockMemberAria', { name: label })
                      : t('rrc.blockMemberAria', { name: label })
                  }
                  onClick={() => {
                    toggleBlock(m, isBlocked);
                  }}
                >
                  {isBlocked ? t('rrc.unblockMember') : t('rrc.blockMember')}
                </button>
              ) : null}
            </li>
          );
        })}
        {members.length === 0 && <li className="text-muted px-2 text-xs">{t('rrc.noMembers')}</li>}
      </ul>
    </>
  );
}
