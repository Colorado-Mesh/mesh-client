import { useBlockStore } from '@/renderer/stores/blockStore';
import { isCorrelatedReticulumContactBlocked } from '@/renderer/stores/mecpBlockStore';
import { bytesToHex } from '@/shared/hexBytes';
import { MESHCORE_ROOM_MESSAGE_CHANNEL } from '@/shared/meshcoreContactHwLabels';
import type { MeshProtocol } from '@/shared/meshProtocol';

import { getMeshcorePubKey } from './meshcore/meshcorePubKeyRegistry';
import { resolveMeshcoreChannelMessageSender } from './meshcoreChannelText';
import { meshcoreIsPlaceholderNodeLongName } from './meshcoreUtils';
import {
  MESHCOM_CAPABILITIES,
  MESHCORE_CAPABILITIES,
  MESHTASTIC_CAPABILITIES,
  RETICULUM_CAPABILITIES,
  type SenderBlocklistKind,
} from './radio/BaseRadioProvider';

/**
 * `blocked_contacts.identity_id` for the LoRa protocols. Node blocks follow the sender, not the
 * radio we happen to be connected through, and LoRa identity ids change across connects, so every
 * LoRa protocol uses one stable scope (the `protocol` column keeps them apart).
 */
export const LORA_BLOCKLIST_SCOPE_ID = 'lora-blocklist';

/**
 * Sender block kind per protocol. Read from the static presets (the same objects
 * `protocolRegistry` registers) rather than `getRadioCapabilities`: this module is imported by
 * `PacketRouter`, and the registry imports the protocol adapters, which import `PacketRouter`.
 * `Record<MeshProtocol, …>` keeps this exhaustive when a protocol is added.
 */
const SENDER_BLOCKLIST_BY_PROTOCOL: Record<MeshProtocol, SenderBlocklistKind> = {
  meshtastic: MESHTASTIC_CAPABILITIES.senderBlocklist,
  meshcore: MESHCORE_CAPABILITIES.senderBlocklist,
  meshcom: MESHCOM_CAPABILITIES.senderBlocklist,
  reticulum: RETICULUM_CAPABILITIES.senderBlocklist,
};

export function senderBlocklistKind(protocol: string): SenderBlocklistKind {
  return Object.hasOwn(SENDER_BLOCKLIST_BY_PROTOCOL, protocol)
    ? SENDER_BLOCKLIST_BY_PROTOCOL[protocol as MeshProtocol]
    : 'none';
}

/** Protocols whose blocklist is keyed by node id / pubkey / channel name and filtered at ingest. */
export type LoraBlocklistProtocol = 'meshtastic' | 'meshcore' | 'meshcom';

export function isLoraBlocklistProtocol(protocol: string): protocol is LoraBlocklistProtocol {
  return senderBlocklistKind(protocol) === 'lora-node';
}

const LORA_BLOCKLIST_PROTOCOLS = (
  Object.keys(SENDER_BLOCKLIST_BY_PROTOCOL) as MeshProtocol[]
).filter((p): p is LoraBlocklistProtocol => isLoraBlocklistProtocol(p));

/**
 * Domain separator for name keys. `normalizeBlockedHash` strips everything outside `[0-9a-f]`, so
 * a readable `name:` prefix would be corrupted; hex letters survive. Node-id keys are digits only
 * and pubkey keys are exactly 64 hex characters, so no other key in the bucket can equal a name
 * key: a name key is `ace` + an even number of hex digits, so it is always an odd length and
 * contains letters.
 */
const MESHCORE_NAME_KEY_PREFIX = 'ace';

/** `db:blockContact` rejects hashes longer than this (see `src/main/index.ts`). */
const MAX_BLOCK_KEY_LENGTH = 128;

/**
 * Block key for a MeshCore channel sender known only by display name: `ace` + lowercase hex of
 * the trimmed UTF-8 name. The key is the name itself, not a hash of it, so two different names
 * can never share a key (the earlier 28-bit FNV stub id could, which let a crafted name suppress
 * an unrelated sender). Channel frames carry no sender id and no signature, so the name is
 * unauthenticated: this key is created only by an explicit name-filter action, never as a side
 * effect of blocking a node. Only channel matching consults it (never `from` ids).
 *
 * Returns null for empty names, the shared `Unknown` bucket (must never be blocked), and names
 * whose key would not fit `db:blockContact`. A name is never truncated: a truncated key would
 * block every sender sharing the prefix.
 */
export function meshcoreChannelNameBlockKey(displayName: string | null | undefined): string | null {
  const name = displayName?.trim() ?? '';
  if (!name || name === 'Unknown') return null;
  const key = `${MESHCORE_NAME_KEY_PREFIX}${bytesToHex(new TextEncoder().encode(name))}`;
  return key.length <= MAX_BLOCK_KEY_LENGTH ? key : null;
}

/**
 * Inverse of {@link meshcoreChannelNameBlockKey}: the display name a key was built from, or null
 * when `key` is not a name key (node id, pubkey, or malformed). Used to label rows in the list.
 */
export function decodeMeshcoreChannelNameBlockKey(key: string): string | null {
  if (!key.startsWith(MESHCORE_NAME_KEY_PREFIX)) return null;
  const hex = key.slice(MESHCORE_NAME_KEY_PREFIX.length);
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  try {
    const name = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return name.trim() === name && name !== '' ? name : null;
  } catch {
    // catch-no-log-ok non-UTF-8 key is simply not a name key; the caller falls back to the raw hash
    return null;
  }
}

/** Name block key for the sender of a raw MeshCore channel line (`Name: body`), or null. */
function meshcoreChannelRawTextBlockKey(rawText: string): string | null {
  const { displayName } = resolveMeshcoreChannelMessageSender({ rawText, fromNodeId: 0 });
  return meshcoreChannelNameBlockKey(displayName);
}

/**
 * True when `from` is fully blocked on a LoRa protocol. Meshtastic matches the decimal node id;
 * MeshCore also matches the sender's registered 32-byte pubkey (what Node Detail stores).
 * Channel senders known only by a display-name stub have no pubkey and cannot match here; see
 * {@link isLoraTextSenderBlocked}.
 */
export function isLoraSenderBlocked(protocol: string, from: number): boolean {
  if (!isLoraBlocklistProtocol(protocol) || !Number.isFinite(from) || from <= 0) return false;
  const store = useBlockStore.getState();
  if (store.byProtocol[protocol] == null) return false;
  if (store.isBlocked(String(from), protocol)) return true;
  if (protocol === 'meshcore') {
    const pubKey = getMeshcorePubKey(from);
    if (pubKey) return store.isBlocked(bytesToHex(pubKey), protocol);
  }
  return false;
}

/**
 * Inbound text check used by `PacketRouter`. Adds the MeshCore channel name key: a channel line
 * has no sender id, so its sender is matched by the display name in the text.
 */
export function isLoraTextSenderBlocked(
  protocol: string,
  args: { from: number; rawText: string; isChannel: boolean },
): boolean {
  if (isLoraSenderBlocked(protocol, args.from)) return true;
  // protocol-specific: only MeshCore channel text embeds the sender's display name ("Name: body").
  if (protocol !== 'meshcore' || !args.isChannel) return false;
  return isLoraNameKeyBlocked(meshcoreChannelRawTextBlockKey(args.rawText));
}

function isLoraNameKeyBlocked(key: string | null): boolean {
  if (key == null) return false;
  return useBlockStore.getState().isBlocked(key, 'meshcore');
}

/**
 * MeshCore channel post whose sender id and display name are already resolved (waiting-queue
 * drain, MQTT). Matches the id/pubkey and the name key, like {@link isLoraTextSenderBlocked}.
 */
export function isMeshcoreChannelSenderBlocked(args: {
  senderId: number;
  displayName: string | null | undefined;
}): boolean {
  if (isLoraSenderBlocked('meshcore', args.senderId)) return true;
  return isLoraNameKeyBlocked(meshcoreChannelNameBlockKey(args.displayName));
}

/**
 * Identity-bound blocklist keys that together mean "this LoRa node is blocked": the decimal node
 * id, plus (MeshCore) the contact pubkey when known. Never includes a display-name key: a name
 * is not an identity, so blocking a node must not silence other senders who share its name. Use
 * {@link loraNameBlockHashForNode} for the separate, explicit name filter.
 */
export function loraBlockHashesForNode(
  protocol: string,
  nodeId: number,
  publicKeyHex?: string,
): string[] {
  if (!isLoraBlocklistProtocol(protocol)) return [];
  const hashes = new Set<string>([String(nodeId)]);
  // protocol-specific: MeshCore identifies contacts by pubkey (Meshtastic/MeshCom use the id only).
  if (protocol === 'meshcore') {
    const pubKeyHex =
      publicKeyHex ||
      (() => {
        const pubKey = getMeshcorePubKey(nodeId);
        return pubKey ? bytesToHex(pubKey) : '';
      })();
    if (pubKeyHex) hashes.add(pubKeyHex);
  }
  return [...hashes];
}

/**
 * Explicit name-filter key for a node, or null when none applies. Only MeshCore has one: its
 * channel posts carry a display name but no sender id, so a name filter is the only way to hide
 * a spammer who posts to a shared channel. Placeholder long names (`Node abcd`) are never
 * filtered.
 */
export function loraNameBlockHashForNode(
  protocol: string,
  nodeId: number,
  longName: string | null | undefined,
): string | null {
  // protocol-specific: only MeshCore channel text embeds an unauthenticated sender display name.
  if (protocol !== 'meshcore' || !isLoraBlocklistProtocol(protocol)) return null;
  if (!longName || meshcoreIsPlaceholderNodeLongName(longName, nodeId)) return null;
  return meshcoreChannelNameBlockKey(longName);
}

/** Fields of a chat row that identify its sender for blocking. */
export interface ChatSenderFields {
  sender_id: number;
  sender_name?: string;
  channel: number;
  reticulum_sender_hash?: string;
}

/**
 * True when a stored chat row comes from a blocked sender on this protocol. `selfNodeId` rows are
 * never hidden. Used to hide existing messages (display layer), not at ingest.
 */
export function isChatMessageSenderBlocked(
  protocol: string,
  msg: ChatSenderFields,
  selfNodeId = 0,
): boolean {
  const kind = senderBlocklistKind(protocol);
  if (kind === 'none') return false;
  if (kind === 'reticulum-lxmf') {
    const hash = msg.reticulum_sender_hash?.trim();
    if (!hash || protocol !== 'reticulum') return false;
    return isCorrelatedReticulumContactBlocked(hash);
  }
  if (!isLoraBlocklistProtocol(protocol)) return false;
  if (msg.sender_id === 0 || msg.sender_id === selfNodeId) return false;
  const store = useBlockStore.getState();
  if (store.isBlocked(String(msg.sender_id), protocol)) return true;
  // protocol-specific: MeshCore contacts are also blocked by pubkey and channel posts by name.
  if (protocol === 'meshcore') {
    const pubKey = getMeshcorePubKey(msg.sender_id);
    if (pubKey && store.isBlocked(bytesToHex(pubKey), protocol)) return true;
    // Channel text and room posts (channel -2) carry a display name. DMs (channel -1) do not.
    if (msg.channel >= 0 || msg.channel === MESHCORE_ROOM_MESSAGE_CHANNEL) {
      return isLoraNameKeyBlocked(meshcoreChannelNameBlockKey(msg.sender_name));
    }
  }
  return false;
}

/** Load the LoRa blocklists for every protocol whose capability enables them (App mount). */
export async function hydrateLoraBlocklists(): Promise<void> {
  await Promise.all(
    LORA_BLOCKLIST_PROTOCOLS.map((p) => useBlockStore.getState().load(p, LORA_BLOCKLIST_SCOPE_ID)),
  );
}
