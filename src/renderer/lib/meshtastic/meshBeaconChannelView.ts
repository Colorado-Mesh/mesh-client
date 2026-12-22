/** Per-channel visibility helpers for Meshtastic Mesh Beacon chat rows. */
import { getLiveChannelKey } from '../../stores/liveChannelKeyStore';
import type { ChatMessage } from '../types';

const MESHTASTIC_CHANNEL_TOKEN_PREFIX = 'meshtastic:ch:';

/** Stable preference token: channel identity key when known, else the protocol slot. */
export function meshBeaconChannelPrefToken(
  channelKey: string | null | undefined,
  channelIndex: number,
): string {
  return channelKey ?? `${MESHTASTIC_CHANNEL_TOKEN_PREFIX}${channelIndex}`;
}

export function isMeshBeaconHiddenInChannel(
  msg: Pick<ChatMessage, 'meshBeacon' | 'channel' | 'channelKey'>,
  hiddenChannels: ReadonlySet<string>,
): boolean {
  if (!msg.meshBeacon || hiddenChannels.size === 0) return false;
  // A known channel identity is authoritative; live/fallback lookups are only for old keyless rows.
  if (msg.channelKey) return hiddenChannels.has(msg.channelKey);
  const liveKey = getLiveChannelKey('meshtastic', msg.channel);
  if (liveKey) return hiddenChannels.has(liveKey);
  return hiddenChannels.has(`${MESHTASTIC_CHANNEL_TOKEN_PREFIX}${msg.channel}`);
}

export function filterHiddenMeshBeaconMessages(
  messages: ChatMessage[],
  hiddenChannels: ReadonlySet<string>,
): ChatMessage[] {
  if (hiddenChannels.size === 0 || !messages.some((m) => m.meshBeacon)) return messages;
  return messages.filter((m) => !isMeshBeaconHiddenInChannel(m, hiddenChannels));
}
