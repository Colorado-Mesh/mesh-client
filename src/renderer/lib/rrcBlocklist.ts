import { rrcIdentityHashesMatch } from '@/renderer/lib/rrcRoomMembers';
import { useBlockStore } from '@/renderer/stores/blockStore';
import { isValidBlockedContactHash } from '@/shared/blockedContactHash';
import type { RrcChatMessage } from '@/shared/rrc-types';

/**
 * RRC hub identities share the Reticulum `blocked_contacts` bucket (`protocol: 'reticulum'`).
 * Only a full 32-hex identity hash can be blocked: hashless (nickname-only) senders and the
 * `nick:` fallback normalize to junk, so they never match and cannot be blocked.
 *
 * `blocked` defaults to the live Reticulum bucket. Callers in render paths pass the subscribed
 * Set so their memo re-runs when the blocklist changes.
 */
export function isRrcSenderBlocked(args: {
  senderHash: string | null | undefined;
  localIdentityHash: string | null | undefined;
  blocked?: ReadonlySet<string> | undefined;
}): boolean {
  const hash = args.senderHash?.trim().toLowerCase() ?? '';
  if (!isValidBlockedContactHash(hash)) return false;
  if (args.localIdentityHash && rrcIdentityHashesMatch(hash, args.localIdentityHash)) return false;
  const blocked = args.blocked ?? useBlockStore.getState().byProtocol.reticulum?.hashes;
  return blocked?.has(hash) ?? false;
}

/** Line kinds with a sender identity. System, error and moderation lines are never dropped. */
const BLOCKABLE_RRC_KINDS: ReadonlySet<string> = new Set(['msg', 'action', 'notice']);

/**
 * Live-drop decision for one inbound `rrc.message`: true when the line should be dropped before
 * it is stored, counted as unread, notified, or handed to MECP.
 */
export function isBlockedRrcInbound(args: {
  kind: string;
  senderHash: string | null | undefined;
  localIdentityHash: string | null | undefined;
  blocked?: ReadonlySet<string> | undefined;
}): boolean {
  if (!BLOCKABLE_RRC_KINDS.has(args.kind)) return false;
  return isRrcSenderBlocked(args);
}

/**
 * Hide lines from blocked RRC senders (room lines and whispers) from a room's message list. Returns the same array when nothing is blocked. Stored rows are not deleted, so unblocking
 * restores them.
 */
export function filterBlockedRrcMessages(
  messages: RrcChatMessage[],
  localIdentityHash: string | null | undefined,
  blocked: ReadonlySet<string> | undefined,
): RrcChatMessage[] {
  if (!blocked || blocked.size === 0) return messages;
  return messages.filter(
    (m) =>
      !isBlockedRrcInbound({
        kind: m.kind,
        senderHash: m.sender_hash,
        localIdentityHash,
        blocked,
      }),
  );
}
