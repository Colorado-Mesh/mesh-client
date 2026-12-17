/** WADAMESH / meshcomod exposes a built-in "Meshcomod" chat contact for local device commands. */
import { getMeshcorePubKey } from './meshcore/meshcorePubKeyRegistry';
import type { ChatMessage, MeshNode } from './types';

/**
 * Synthetic contact identity from WADAMESH/meshcomod firmware: ASCII `MESHCM` followed by
 * zero padding to 32 bytes (`MyMesh::MESHCOMOD_PUB_KEY_PREFIX`). Names alone are user/advert
 * controlled and must not classify traffic as device-local.
 */
export const MESHCORE_MESHCOMOD_LOCAL_KEY_HEX = `4d455348434d${'00'.repeat(26)}`;

function pubKeyHexForNode(
  node: (Pick<MeshNode, 'public_key_hex'> & { node_id?: number }) | null | undefined,
): string | null {
  const fromRow = node?.public_key_hex?.trim().toLowerCase();
  if (fromRow) return fromRow;
  if (node?.node_id != null) {
    const bytes = getMeshcorePubKey(node.node_id);
    if (bytes?.length === 32) {
      return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    }
  }
  return null;
}

export function isMeshcoreLocalTerminalNode(
  node: (Pick<MeshNode, 'public_key_hex'> & { node_id?: number }) | null | undefined,
): boolean {
  return pubKeyHexForNode(node) === MESHCORE_MESHCOMOD_LOCAL_KEY_HEX;
}

function isLocalTerminalPeerId(
  peerId: number | null | undefined,
  nodes: ReadonlyMap<number, MeshNode>,
): boolean {
  if (peerId == null) return false;
  const node = nodes.get(peerId);
  if (isMeshcoreLocalTerminalNode(node)) return true;
  const bytes = getMeshcorePubKey(peerId);
  if (bytes?.length !== 32) return false;
  return (
    Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('') ===
    MESHCORE_MESHCOMOD_LOCAL_KEY_HEX
  );
}

export function isMeshcomodLocalCommandMessage(
  message: Pick<ChatMessage, 'channel' | 'sender_id' | 'to'>,
  nodes: ReadonlyMap<number, MeshNode>,
): boolean {
  if (message.channel !== -1) return false;
  // Neither endpoint of a real user DM can hold the synthetic MESHCM key; check both
  // endpoints directly so persisted outgoing DMs stay hidden even while offline (selfNodeId=0).
  return (
    isLocalTerminalPeerId(message.sender_id, nodes) || isLocalTerminalPeerId(message.to, nodes)
  );
}

export function filterMeshcoreLocalTerminalMessages(
  messages: readonly ChatMessage[],
  nodes: ReadonlyMap<number, MeshNode>,
): ChatMessage[] {
  return messages.filter((message) => !isMeshcomodLocalCommandMessage(message, nodes));
}
