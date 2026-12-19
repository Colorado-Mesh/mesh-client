export interface MeshtasticChannelListItem {
  index: number;
  name: string;
}

function isPlaceholderChannelList(channels: MeshtasticChannelListItem[]): boolean {
  return channels.length === 1 && channels[0]?.index === 0 && channels[0]?.name === 'Primary';
}

function radioIdsConflict(liveRadioNodeId: number, persistedRadioNodeId: number): boolean {
  return (
    liveRadioNodeId > 0 && persistedRadioNodeId > 0 && liveRadioNodeId !== persistedRadioNodeId
  );
}

/**
 * Resolve the Meshtastic channel list ChatPanel should show.
 *
 * `meshtasticIdentityId` is nulled for the brief gap between disconnect and
 * wire-effect rebind. Without bridging that gap, the caller's hook-local
 * `hookChannels` placeholder (a single generic "Primary" entry) would
 * transiently replace the real device channel list, tripping ChatPanel's
 * invalid-selection clamp and permanently resetting the user's channel
 * selection on every reconnect. `lastKnownChannels` (the caller's cache of
 * the most recently committed real channel list) bridges that gap and also
 * keeps unread channel chips openable while disconnected. Once a real
 * identity is bound, that cache is refused so a different radio cannot
 * inherit the previous list.
 *
 * `persistedLastChannels` restores the last radio's chips after an app restart
 * while disconnected. A different connected radio (`connectedRadioNodeId`)
 * refuses that snapshot so Chat switches to the new device.
 *
 * A pure function so this logic can be unit-tested directly without mocking
 * the rest of the runtime hook; the caller (`useMeshtasticRuntime`) owns
 * updating the cache, and must do so outside of render (e.g. in an effect) —
 * React may replay or discard a render, so mutating a ref from inside the
 * `useMemo` that calls this function would leak uncommitted state.
 */
export function resolveMeshtasticChannels(params: {
  meshtasticIdentityId: string | null;
  deviceRecordChannels: MeshtasticChannelListItem[] | undefined;
  hookChannels: MeshtasticChannelListItem[];
  lastKnownChannels: MeshtasticChannelListItem[];
  persistedLastChannels?: MeshtasticChannelListItem[];
  connectedRadioNodeId?: number;
  persistedRadioNodeId?: number;
}): MeshtasticChannelListItem[] {
  const {
    meshtasticIdentityId,
    deviceRecordChannels,
    hookChannels,
    lastKnownChannels,
    persistedLastChannels = [],
    connectedRadioNodeId = 0,
    persistedRadioNodeId = 0,
  } = params;
  if (deviceRecordChannels && deviceRecordChannels.length > 0) return deviceRecordChannels;
  if (!meshtasticIdentityId && lastKnownChannels.length > 0) return lastKnownChannels;
  const canRestorePersisted =
    persistedLastChannels.length > 0 &&
    !radioIdsConflict(connectedRadioNodeId, persistedRadioNodeId);
  if (
    canRestorePersisted &&
    (!meshtasticIdentityId || isPlaceholderChannelList(hookChannels) || hookChannels.length === 0)
  ) {
    return persistedLastChannels;
  }
  return hookChannels;
}
