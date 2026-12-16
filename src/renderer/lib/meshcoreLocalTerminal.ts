/** WADAMESH / meshcomod exposes a built-in "Meshcomod" chat contact for local device commands. */
import type { ChatMessage, MeshNode } from './types';

/**
 * Synthetic contact identity from WADAMESH/meshcomod firmware: ASCII `MESHCM` followed by
 * zero padding to 32 bytes (`MyMesh::MESHCOMOD_PUB_KEY_PREFIX`). Names alone are user/advert
 * controlled and must not classify traffic as device-local.
 */
export const MESHCORE_MESHCOMOD_LOCAL_KEY_HEX = `4d455348434d${'00'.repeat(26)}`;

export function isMeshcoreLocalTerminalNode(
  node: Pick<MeshNode, 'public_key_hex'> | undefined,
): boolean {
  const key = node?.public_key_hex?.trim().toLowerCase();
  return key === MESHCORE_MESHCOMOD_LOCAL_KEY_HEX;
}

export function isMeshcomodLocalCommandMessage(
  message: Pick<ChatMessage, 'channel' | 'sender_id' | 'to'>,
  nodes: ReadonlyMap<number, MeshNode>,
  selfNodeId: number | null | undefined,
): boolean {
  if (message.channel !== -1) return false;
  const outgoing = selfNodeId != null && message.sender_id === selfNodeId;
  const peerId = outgoing ? message.to : message.sender_id;
  return peerId != null && isMeshcoreLocalTerminalNode(nodes.get(peerId));
}

export function filterMeshcoreLocalTerminalMessages(
  messages: readonly ChatMessage[],
  nodes: ReadonlyMap<number, MeshNode>,
  selfNodeId: number | null | undefined,
): ChatMessage[] {
  return messages.filter((message) => !isMeshcomodLocalCommandMessage(message, nodes, selfNodeId));
}
