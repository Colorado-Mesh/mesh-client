export interface MeshtasticChannelListItem {
  index: number;
  name: string;
}

export function isPlaceholderChannelList(channels: MeshtasticChannelListItem[]): boolean {
  return channels.length === 1 && channels[0]?.index === 0 && channels[0]?.name === 'Primary';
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
 * while disconnected, and keeps them through auto-connect until the new radio
 * publishes its own channel list.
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
  /** True when hook channels are the startup Primary placeholder, not a named MQTT/RF table. */
  hookChannelsArePlaceholder?: boolean;
}): MeshtasticChannelListItem[] {
  const {
    meshtasticIdentityId,
    deviceRecordChannels,
    hookChannels,
    lastKnownChannels,
    persistedLastChannels = [],
    hookChannelsArePlaceholder,
  } = params;
  if (deviceRecordChannels && deviceRecordChannels.length > 0) return deviceRecordChannels;
  if (!meshtasticIdentityId && lastKnownChannels.length > 0) return lastKnownChannels;
  // Keep the last list until this radio publishes channels. A node id can arrive
  // before the dump; dropping chips in that gap is what made auto-connect flash empty.
  const canRestorePersisted = persistedLastChannels.length > 0;
  if (
    canRestorePersisted &&
    (!meshtasticIdentityId ||
      (hookChannelsArePlaceholder ?? isPlaceholderChannelList(hookChannels)) ||
      hookChannels.length === 0)
  ) {
    return persistedLastChannels;
  }
  return hookChannels;
}
