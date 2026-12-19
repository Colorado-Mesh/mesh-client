import { isChannelIdentityKey } from '@/shared/channelIdentityKey';

import { isMeshtasticChannelMessage } from './channelIdentity';
import { dedupeChannelPillsByIndex } from './channelListDedupe';
import type { LastChannelLayout, LastChannelLayoutChannel } from './lastChannelLayoutStorage';
import type { ChatMessage } from './types';

export interface DisconnectedChatChannelView {
  channels: LastChannelLayoutChannel[];
  keyByIndex: Record<number, string>;
  radioNodeId: number | null;
}

function hasKeys(keyByIndex: Readonly<Record<number, string>>): boolean {
  return Object.keys(keyByIndex).length > 0;
}

function radioIdsConflict(liveRadioNodeId: number, restoredRadioNodeId: number): boolean {
  return liveRadioNodeId > 0 && restoredRadioNodeId > 0 && liveRadioNodeId !== restoredRadioNodeId;
}

/**
 * Chat chips / remap keys while a radio is disconnected or still dumping channels.
 * Live channels win. Until that dump arrives, keep the last/restored list so chips
 * do not vanish when auto-connect learns a node id.
 */
export function resolveDisconnectedChatChannels(params: {
  liveChannels: readonly LastChannelLayoutChannel[];
  liveKeyByIndex: Readonly<Record<number, string>>;
  liveRadioNodeId: number;
  restored: LastChannelLayout | null;
}): DisconnectedChatChannelView {
  const liveChannels = dedupeChannelPillsByIndex(
    params.liveChannels.filter(
      (ch) => Number.isInteger(ch.index) && typeof ch.name === 'string' && ch.name.length > 0,
    ),
  );
  const liveRadio = params.liveRadioNodeId > 0 ? params.liveRadioNodeId : null;
  if (liveChannels.length > 0) {
    const restored = params.restored;
    const useRestoredKeys =
      !hasKeys(params.liveKeyByIndex) &&
      restored != null &&
      !radioIdsConflict(params.liveRadioNodeId, restored.radioNodeId);
    return {
      channels: liveChannels,
      keyByIndex: hasKeys(params.liveKeyByIndex)
        ? { ...params.liveKeyByIndex }
        : useRestoredKeys
          ? { ...restored.keyByIndex }
          : {},
      radioNodeId: liveRadio ?? (restored?.radioNodeId || null),
    };
  }

  const restored = params.restored;
  if (!restored || restored.channels.length === 0) {
    return { channels: [], keyByIndex: {}, radioNodeId: liveRadio };
  }
  return {
    channels: restored.channels,
    keyByIndex: { ...restored.keyByIndex },
    radioNodeId: restored.radioNodeId > 0 ? restored.radioNodeId : liveRadio,
  };
}

/**
 * Incomplete MeshCore dumps only name the slots they actually read. Keep restored
 * chips and overlay those reported slots instead of replacing the saved list.
 */
export function mergeIncompleteDumpChatChannels(params: {
  liveChannels: readonly LastChannelLayoutChannel[];
  liveKeyByIndex: Readonly<Record<number, string>>;
  liveRadioNodeId: number;
  restored: DisconnectedChatChannelView;
}): DisconnectedChatChannelView {
  const liveChannels = dedupeChannelPillsByIndex(
    params.liveChannels.filter(
      (ch) => Number.isInteger(ch.index) && typeof ch.name === 'string' && ch.name.length > 0,
    ),
  );
  if (liveChannels.length === 0) return params.restored;
  if (params.restored.channels.length === 0) {
    return resolveDisconnectedChatChannels({
      liveChannels,
      liveKeyByIndex: params.liveKeyByIndex,
      liveRadioNodeId: params.liveRadioNodeId,
      restored: null,
    });
  }
  if (
    params.liveRadioNodeId > 0 &&
    params.restored.radioNodeId != null &&
    params.restored.radioNodeId > 0 &&
    params.liveRadioNodeId !== params.restored.radioNodeId
  ) {
    return params.restored;
  }
  const byIndex = new Map(params.restored.channels.map((ch) => [ch.index, ch]));
  for (const channel of liveChannels) byIndex.set(channel.index, channel);
  return {
    channels: dedupeChannelPillsByIndex([...byIndex.values()]),
    keyByIndex: { ...params.restored.keyByIndex, ...params.liveKeyByIndex },
    radioNodeId: params.liveRadioNodeId > 0 ? params.liveRadioNodeId : params.restored.radioNodeId,
  };
}

/** Configured Chat slot indices: live configured set, else restored chip indices. */
export function resolveDisconnectedConfiguredChannelIndices(params: {
  liveConfigured: ReadonlySet<number>;
  restoredChannels: readonly LastChannelLayoutChannel[];
}): ReadonlySet<number> {
  if (params.liveConfigured.size > 0) return params.liveConfigured;
  return new Set(params.restoredChannels.map((ch) => ch.index));
}

function isPlaceholderChannelList(channels: readonly LastChannelLayoutChannel[]): boolean {
  return channels.length === 1 && channels[0]?.index === 0 && channels[0]?.name === 'Primary';
}

function isHistoryGroupChannelMessage(
  protocol: 'meshtastic' | 'meshcore',
  msg: Pick<ChatMessage, 'channel' | 'to' | 'roomServerId'>,
): boolean {
  if (!Number.isInteger(msg.channel) || msg.channel < 0) return false;
  if (msg.roomServerId != null) return false;
  if (protocol === 'meshtastic' && !isMeshtasticChannelMessage(msg)) return false;
  return true;
}

/**
 * Rebuild Chat chips from hydrated history when no last-radio snapshot exists yet
 * (upgrade / first run after this build while already disconnected).
 */
export function chatChannelsFromHistory(params: {
  protocol: 'meshtastic' | 'meshcore';
  messages: readonly Pick<
    ChatMessage,
    'channel' | 'channelKey' | 'radioNodeId' | 'to' | 'roomServerId' | 'receivedAt' | 'timestamp'
  >[];
  extraIndices?: Iterable<number>;
  nameForIndex: (index: number) => string;
  maxIndex?: number;
}): DisconnectedChatChannelView {
  const maxIndex = params.maxIndex ?? (params.protocol === 'meshcore' ? 39 : 7);
  let latestRadio: { id: number; at: number } | null = null;
  for (const msg of params.messages) {
    if (!isHistoryGroupChannelMessage(params.protocol, msg)) continue;
    const radio = msg.radioNodeId;
    if (radio == null || radio <= 0) continue;
    const at = msg.receivedAt ?? msg.timestamp;
    if (!latestRadio || at >= latestRadio.at) latestRadio = { id: radio, at };
  }
  const preferredRadio = latestRadio?.id ?? null;

  const indices = new Set<number>();
  const keyByIndex: Record<number, string> = {};
  const keyAt: Record<number, number> = {};
  for (const msg of params.messages) {
    if (!isHistoryGroupChannelMessage(params.protocol, msg)) continue;
    if (
      preferredRadio != null &&
      msg.radioNodeId != null &&
      msg.radioNodeId > 0 &&
      msg.radioNodeId !== preferredRadio
    ) {
      continue;
    }
    if (msg.channel > maxIndex) continue;
    indices.add(msg.channel);
    if (isChannelIdentityKey(msg.channelKey)) {
      const at = msg.receivedAt ?? msg.timestamp;
      const previousAt = Object.hasOwn(keyAt, msg.channel) ? keyAt[msg.channel] : undefined;
      if (previousAt === undefined || at >= previousAt) {
        keyByIndex[msg.channel] = msg.channelKey;
        keyAt[msg.channel] = at;
      }
    }
  }
  for (const index of params.extraIndices ?? []) {
    if (Number.isInteger(index) && index >= 0 && index <= maxIndex) indices.add(index);
  }

  const channels = dedupeChannelPillsByIndex(
    [...indices]
      .sort((a, b) => a - b)
      .map((index) => ({ index, name: params.nameForIndex(index) }))
      .filter((ch) => ch.name.length > 0),
  );
  return {
    channels,
    keyByIndex,
    radioNodeId: preferredRadio,
  };
}

/**
 * Use history chips when the live/restored list is still empty.
 * Callers skip this once the connected radio’s channel dump is ready, so a
 * programmed Meshtastic `Primary`-only list is not treated as missing.
 */
export function applyDisconnectedHistoryChannelFallback(params: {
  view: DisconnectedChatChannelView;
  history: DisconnectedChatChannelView;
  treatPlaceholderAsEmpty?: boolean;
}): DisconnectedChatChannelView {
  const empty =
    params.view.channels.length === 0 ||
    (params.treatPlaceholderAsEmpty === true && isPlaceholderChannelList(params.view.channels));
  if (!empty || params.history.channels.length === 0) return params.view;
  return {
    channels: params.history.channels,
    // History keys are discovery only. Using the newest key per slot as a live
    // remap map hides older keyed rows that still belong on that chip.
    keyByIndex: hasKeys(params.view.keyByIndex) ? params.view.keyByIndex : {},
    radioNodeId: params.history.radioNodeId ?? params.view.radioNodeId,
  };
}

/**
 * Restored chips can stay visible while a radio is still dumping channels.
 * Channel TX on those chips is unsafe until the live list arrives.
 * `sendAvailable` covers MQTT-hybrid Chat, which can stay enabled before RF is configured.
 */
export function isChannelSendBlockedUntilLiveDump(params: {
  operational: boolean;
  liveDumpReady: boolean;
  sendAvailable?: boolean;
}): boolean {
  return (params.sendAvailable ?? params.operational) && !params.liveDumpReady;
}

export function channelIndicesFromLastRead(lastRead: Readonly<Record<string, number>>): number[] {
  const indices: number[] = [];
  for (const key of Object.keys(lastRead)) {
    if (!key.startsWith('ch:')) continue;
    const index = Number(key.slice(3));
    if (Number.isInteger(index) && index >= 0) indices.push(index);
  }
  return indices;
}
