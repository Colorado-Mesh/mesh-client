import { findLatestRncpReceiveDestShareInChat } from '@/renderer/lib/applyRncpReceiveDestShareFromChatHistory';
import type { IdentityId } from '@/renderer/lib/types';
import { useReticulumRemoteAddressStore } from '@/renderer/stores/reticulumRemoteAddressStore';

export interface ReticulumTransferPrefill {
  /** `rncp` destination hash to put in the Transfer field, or '' when none is known. */
  destinationHash: string;
  /** Where the hash came from — used for toasts and tests. */
  source: 'saved' | 'chat' | 'none';
}

function normalizeHash(value: string | null | undefined): string {
  return value?.trim().toLowerCase() ?? '';
}

/**
 * Destination prefill for a peer's file-transfer menu.
 *
 * 1. Saved `rncp` address book row for this LXMF peer.
 * 2. Newest `rncp.receive` share that peer posted in chat.
 * 3. Empty — the user must paste the peer's receive address (or request enable).
 */
export function resolveReticulumTransferPrefill(
  identityId: IdentityId | null | undefined,
  lxmfPeerHash: string,
): ReticulumTransferPrefill {
  const peer = normalizeHash(lxmfPeerHash);
  if (!peer) return { destinationHash: '', source: 'none' };

  const saved = useReticulumRemoteAddressStore.getState().findByLxmfPeer(peer, 'rncp');
  const savedDest = normalizeHash(saved?.destination_hash);
  // Never prefill the peer's LXMF delivery hash as if it were an rncp.receive dest.
  if (savedDest && savedDest !== peer) return { destinationHash: savedDest, source: 'saved' };

  const shared = findLatestRncpReceiveDestShareInChat(identityId, peer);
  const sharedDest = normalizeHash(shared?.receiveHash);
  if (sharedDest && sharedDest !== peer) return { destinationHash: sharedDest, source: 'chat' };

  return { destinationHash: '', source: 'none' };
}
