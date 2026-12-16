/** WADAMESH / meshcomod exposes a built-in "Meshcomod" chat contact for local device commands. */
import type { ChatMessage, MeshNode } from './types';

export function isMeshcoreLocalTerminalNode(
  node: Pick<MeshNode, 'long_name'> | undefined,
): boolean {
  return typeof node?.long_name === 'string' && node.long_name.trim().toLowerCase() === 'meshcomod';
}

export function isMeshcomodLocalCommandMessage(
  message: Pick<ChatMessage, 'channel' | 'sender_id' | 'sender_name' | 'to'>,
  nodes: ReadonlyMap<number, MeshNode>,
  selfNodeId: number | null | undefined,
): boolean {
  if (message.channel !== -1) return false;
  const outgoing = selfNodeId != null && message.sender_id === selfNodeId;
  const peerId = outgoing ? message.to : message.sender_id;
  if (peerId != null && isMeshcoreLocalTerminalNode(nodes.get(peerId))) return true;
  return (
    !outgoing &&
    typeof message.sender_name === 'string' &&
    message.sender_name.trim().toLowerCase() === 'meshcomod'
  );
}

export function filterMeshcoreLocalTerminalMessages(
  messages: readonly ChatMessage[],
  nodes: ReadonlyMap<number, MeshNode>,
  selfNodeId: number | null | undefined,
): ChatMessage[] {
  return messages.filter((message) => !isMeshcomodLocalCommandMessage(message, nodes, selfNodeId));
}
