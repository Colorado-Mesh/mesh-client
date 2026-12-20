import { meshcomGrcChannelLabel } from '@/renderer/lib/meshcom/meshcomGrcGroups';
import type { Translate } from '@/renderer/lib/translateTypes';
import type { DeviceRecord } from '@/renderer/stores/deviceStore';
import { getDevice } from '@/renderer/stores/deviceStore';
import { useRrcHubStore } from '@/renderer/stores/rrcHubStore';
import type { ScheduledBroadcastTarget } from '@/shared/scheduledBroadcastTypes';

import { resolveChannelTargetIndex } from './resolveChannelTarget';

/** Localized kind prefix (`Meshtastic channel` / `MeshCore channel` / `MeshCom channel`). */
function channelKindLabel(
  kind: 'meshtastic-channel' | 'meshcore-channel' | 'meshcom-channel',
  t: Translate,
): string {
  if (kind === 'meshtastic-channel') return t('scheduledBroadcasts.targetKind.meshtasticChannel');
  if (kind === 'meshcore-channel') return t('scheduledBroadcasts.targetKind.meshcoreChannel');
  return t('scheduledBroadcasts.targetKind.meshcomChannel');
}

/** Live channel name for a slot on the given identity, or empty when unknown. */
export function lookupChannelName(
  kind: 'meshtastic-channel' | 'meshcore-channel',
  identityId: string,
  channelIndex: number,
  deviceOverride?: DeviceRecord,
): string {
  const device = deviceOverride ?? getDevice(identityId);
  if (kind === 'meshtastic-channel') {
    const fromChannels = device.channels.find((c) => c.index === channelIndex)?.name.trim();
    const fromConfigs = device.channelConfigs.find((c) => c.index === channelIndex)?.name.trim();
    return fromChannels || fromConfigs || '';
  }
  return device.meshcoreChannels?.find((c) => c.index === channelIndex)?.name.trim() || '';
}

/**
 * Display label for a channel target. Remaps via `channelKey` when the live radio map is
 * available; never used for routing.
 */
export function formatScheduledBroadcastChannelLabel(
  target: Pick<
    ScheduledBroadcastTarget,
    'kind' | 'identityId' | 'channelIndex' | 'channelKey' | 'grcId'
  >,
  t: Translate,
  deviceOverride?: DeviceRecord,
): string {
  if (target.kind === 'meshcom-channel') {
    const kindLabel = channelKindLabel(target.kind, t);
    const grcId = target.grcId ?? 0;
    const name =
      grcId === 0 ? t('meshcom.channelAll') : meshcomGrcChannelLabel(grcId, (id) => String(id));
    return `${kindLabel} — ${name}`;
  }
  if (target.kind !== 'meshtastic-channel' && target.kind !== 'meshcore-channel') {
    return '';
  }
  const kindLabel = channelKindLabel(target.kind, t);
  const resolved = resolveChannelTargetIndex(target);
  if (!resolved.ok) {
    // Key missing / no live map — do not guess a name from a stale saved index.
    return `${kindLabel} ${target.channelIndex ?? 0}`;
  }
  const { channelIndex } = resolved;
  const name = lookupChannelName(target.kind, target.identityId, channelIndex, deviceOverride);
  if (name) {
    return t('scheduledBroadcasts.channelNamed', {
      kind: kindLabel,
      index: channelIndex,
      name,
    });
  }
  return `${kindLabel} ${channelIndex}`;
}

/** Hub display name or short hash for RRC room labels. */
export function resolveRrcHubDisplayLabel(
  hubDestHash: string | undefined,
  hubDisplayNameOverride?: string | null,
): string {
  const override = hubDisplayNameOverride?.trim();
  if (override) return override;
  if (!hubDestHash) return '';
  const fromStore = useRrcHubStore.getState().getHub(hubDestHash)?.display_name?.trim();
  if (fromStore) return fromStore;
  return hubDestHash.slice(0, 8);
}

/** Display label for an RRC room target (`hub — room`). */
export function formatScheduledBroadcastRrcRoomLabel(
  target: Pick<ScheduledBroadcastTarget, 'hubDestHash' | 'room'> &
    Partial<Pick<ScheduledBroadcastTarget, 'label'>>,
  t: Translate,
  hubDisplayNameOverride?: string | null,
): string {
  const room = (target.room ?? target.label ?? '').trim();
  const hub = resolveRrcHubDisplayLabel(target.hubDestHash, hubDisplayNameOverride);
  if (!hub) return room;
  return t('scheduledBroadcasts.rrcRoomNamed', { hub, room });
}

/** Refresh display label from live data for any target kind. */
export function formatScheduledBroadcastTargetLabel(
  target: ScheduledBroadcastTarget,
  t: Translate,
  deviceOverride?: DeviceRecord,
  hubDisplayNameOverride?: string | null,
): string {
  if (
    target.kind === 'meshtastic-channel' ||
    target.kind === 'meshcore-channel' ||
    target.kind === 'meshcom-channel'
  ) {
    return formatScheduledBroadcastChannelLabel(target, t, deviceOverride);
  }
  if (target.kind === 'rrc-room') {
    return formatScheduledBroadcastRrcRoomLabel(target, t, hubDisplayNameOverride);
  }
  return target.label;
}
