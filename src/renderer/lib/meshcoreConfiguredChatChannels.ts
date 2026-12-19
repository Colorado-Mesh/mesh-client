import { dedupeChannelPillsByIndex } from '@/renderer/lib/channelListDedupe';

/** MeshCore unset channel PSK (16 zero bytes). */
export const MESHCORE_UNCONFIGURED_CHANNEL_SECRET_HEX = '00000000000000000000000000000000';

/**
 * Slot 0 holds MeshCore's Public channel (the firmware default, on the shared key). Chat never
 * offers to remove it; Device > Radio > Channels still can.
 */
export const MESHCORE_PUBLIC_CHANNEL_INDEX = 0;

export interface MeshcoreChatChannelSource {
  index: number;
  name: string;
  secret?: Uint8Array;
}

function channelSecretHex(secret: Uint8Array): string {
  return Array.from(secret)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** True when the slot holds a real 16-byte PSK (not the firmware all-zero unset key). */
export function isMeshcoreChannelSecretConfigured(secret: Uint8Array | undefined): boolean {
  return (
    secret instanceof Uint8Array &&
    secret.length === 16 &&
    channelSecretHex(secret) !== MESHCORE_UNCONFIGURED_CHANNEL_SECRET_HEX
  );
}

function asMeshcoreChatChannelSources(channels: readonly unknown[]): MeshcoreChatChannelSource[] {
  const out: MeshcoreChatChannelSource[] = [];
  for (const ch of channels) {
    if (typeof ch !== 'object' || ch === null) continue;
    const rec = ch as Record<string, unknown>;
    if (typeof rec.index !== 'number' || typeof rec.name !== 'string') continue;
    const source: MeshcoreChatChannelSource = { index: rec.index, name: rec.name };
    if (rec.secret instanceof Uint8Array) source.secret = rec.secret;
    out.push(source);
  }
  return out;
}

/** Channel slots with a non-zero PSK — matches Chat channel pills (see App `chatChannels`). */
export function meshcoreConfiguredChatChannels(
  channels: readonly unknown[],
): { index: number; name: string }[] {
  return dedupeChannelPillsByIndex(
    asMeshcoreChatChannelSources(channels)
      .filter((ch) => isMeshcoreChannelSecretConfigured(ch.secret))
      .map((ch) => ({ index: ch.index, name: ch.name })),
  );
}

export function meshcoreConfiguredChannelIndexSet(
  channels: readonly unknown[],
): ReadonlySet<number> {
  return new Set(meshcoreConfiguredChatChannels(channels).map((c) => c.index));
}

/**
 * Chat unread slots: live configured secrets when present, otherwise the chip list.
 * Restored disconnected chips have names and indices only (no secrets on disk).
 */
export function meshcoreChatConfiguredChannelIndices(
  sources: readonly unknown[] | undefined,
  channels: readonly { index: number }[],
): ReadonlySet<number> {
  const fromSources = meshcoreConfiguredChannelIndexSet(sources ?? []);
  if (fromSources.size > 0) return fromSources;
  return new Set(channels.map((ch) => ch.index));
}
