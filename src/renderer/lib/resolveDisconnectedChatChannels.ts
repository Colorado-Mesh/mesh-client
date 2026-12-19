import { dedupeChannelPillsByIndex } from './channelListDedupe';
import type { LastChannelLayout, LastChannelLayoutChannel } from './lastChannelLayoutStorage';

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
 * Chat chips / remap keys while a radio is disconnected.
 * Live channels win. A different connected radio drops the restored layout so the
 * previous device's chips cannot linger until the new dump arrives.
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
  if (radioIdsConflict(params.liveRadioNodeId, restored.radioNodeId)) {
    return { channels: [], keyByIndex: {}, radioNodeId: liveRadio };
  }
  return {
    channels: restored.channels,
    keyByIndex: { ...restored.keyByIndex },
    radioNodeId: restored.radioNodeId > 0 ? restored.radioNodeId : liveRadio,
  };
}

/** Configured Chat slot indices: live configured set, else restored chip indices. */
export function resolveDisconnectedConfiguredChannelIndices(params: {
  liveConfigured: ReadonlySet<number>;
  restoredChannels: readonly LastChannelLayoutChannel[];
  liveRadioNodeId: number;
  restoredRadioNodeId: number;
}): ReadonlySet<number> {
  if (params.liveConfigured.size > 0) return params.liveConfigured;
  if (radioIdsConflict(params.liveRadioNodeId, params.restoredRadioNodeId)) {
    return params.liveConfigured;
  }
  return new Set(params.restoredChannels.map((ch) => ch.index));
}
