import { isChannelIdentityKey } from '@/shared/channelIdentityKey';

import { dedupeChannelPillsByIndex } from './channelListDedupe';
import { errLikeToLogString } from './errLikeToLogString';
import { MESHCORE_CHANNEL_INDEX_MAX, MESHCORE_CHANNEL_NAME_MAX_LEN } from './meshcoreUtils';
import { parseStoredJson } from './parseStoredJson';
import { setRendererStorageItem } from './rendererStorage';

/** Protocols whose Chat chips come from a radio channel table. */
export type LastChannelLayoutProtocol = 'meshtastic' | 'meshcore';

export interface LastChannelLayoutChannel {
  index: number;
  name: string;
}

/**
 * Last radio channel table Chat can show while disconnected.
 * Names and identity keys only — never PSKs or MeshCore channel secrets.
 */
export interface LastChannelLayout {
  radioNodeId: number;
  channels: LastChannelLayoutChannel[];
  keyByIndex: Record<number, string>;
}

const STORAGE_PREFIX = 'mesh-client:lastChannelLayout:v1';
const MESHTASTIC_CHANNEL_INDEX_MAX = 7;
const MESHTASTIC_CHANNEL_NAME_MAX_LEN = 32;
const MAX_IDENTITY_ID_LEN = 128;

function maxChannelIndex(protocol: LastChannelLayoutProtocol): number {
  return protocol === 'meshcore' ? MESHCORE_CHANNEL_INDEX_MAX : MESHTASTIC_CHANNEL_INDEX_MAX;
}

function maxChannelNameLen(protocol: LastChannelLayoutProtocol): number {
  return protocol === 'meshcore' ? MESHCORE_CHANNEL_NAME_MAX_LEN : MESHTASTIC_CHANNEL_NAME_MAX_LEN;
}

function maxChannelCount(protocol: LastChannelLayoutProtocol): number {
  return maxChannelIndex(protocol) + 1;
}

export function lastChannelLayoutStorageKey(
  protocol: LastChannelLayoutProtocol,
  identityId: string,
): string {
  return `${STORAGE_PREFIX}:${protocol}:${identityId}`;
}

function isUsableIdentityId(identityId: string | null | undefined): identityId is string {
  return (
    typeof identityId === 'string' &&
    identityId.length > 0 &&
    identityId.length <= MAX_IDENTITY_ID_LEN
  );
}

function sanitizeChannelName(protocol: LastChannelLayoutProtocol, name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxChannelNameLen(protocol));
}

function sanitizeChannels(
  protocol: LastChannelLayoutProtocol,
  value: unknown,
): LastChannelLayoutChannel[] {
  if (!Array.isArray(value)) return [];
  const maxIndex = maxChannelIndex(protocol);
  const pills: LastChannelLayoutChannel[] = [];
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue;
    const rec = entry as Record<string, unknown>;
    if (typeof rec.index !== 'number' || !Number.isInteger(rec.index)) continue;
    if (rec.index < 0 || rec.index > maxIndex) continue;
    if (typeof rec.name !== 'string') continue;
    const name = sanitizeChannelName(protocol, rec.name);
    if (!name) continue;
    pills.push({ index: rec.index, name });
    if (pills.length >= maxChannelCount(protocol)) break;
  }
  return dedupeChannelPillsByIndex(pills);
}

function sanitizeKeyByIndex(
  protocol: LastChannelLayoutProtocol,
  value: unknown,
): Record<number, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const maxIndex = maxChannelIndex(protocol);
  const out: Record<number, string> = {};
  for (const [rawIndex, rawKey] of Object.entries(value as Record<string, unknown>)) {
    const index = Number(rawIndex);
    if (!Number.isInteger(index) || index < 0 || index > maxIndex) continue;
    if (!isChannelIdentityKey(rawKey)) continue;
    out[index] = rawKey;
  }
  return out;
}

function sanitizeRadioNodeId(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0;
}

/** Drop junk, secrets, and out-of-range slots from a stored or live snapshot. */
export function normalizeLastChannelLayout(
  protocol: LastChannelLayoutProtocol,
  value: unknown,
): LastChannelLayout | null {
  if (typeof value !== 'object' || value === null) return null;
  const rec = value as Record<string, unknown>;
  if (!Array.isArray(rec.channels)) return null;
  const channels = sanitizeChannels(protocol, rec.channels);
  return {
    radioNodeId: sanitizeRadioNodeId(rec.radioNodeId),
    channels,
    keyByIndex: channels.length === 0 ? {} : sanitizeKeyByIndex(protocol, rec.keyByIndex),
  };
}

export function loadLastChannelLayout(
  protocol: LastChannelLayoutProtocol,
  identityId: string | null | undefined,
): LastChannelLayout | null {
  if (!isUsableIdentityId(identityId)) return null;
  try {
    const parsed = parseStoredJson<unknown>(
      localStorage.getItem(lastChannelLayoutStorageKey(protocol, identityId)),
      'lastChannelLayoutStorage loadLastChannelLayout',
    );
    return normalizeLastChannelLayout(protocol, parsed);
  } catch (e: unknown) {
    console.debug('[lastChannelLayoutStorage] load failed ' + errLikeToLogString(e));
    return null;
  }
}

/**
 * Apply one confirmed MeshCore slot edit to an existing last-radio snapshot.
 * Does not create a snapshot from a partial table. Skips a different radio's layout.
 * @returns false when there is no snapshot to patch or the write failed.
 */
export function applyConfirmedMeshcoreChannelSlotToLastLayout(params: {
  identityId: string | null | undefined;
  radioNodeId: number;
  index: number;
  /** Null removes the slot. */
  channel: { name: string; key: string | null } | null;
}): boolean {
  const layout = loadLastChannelLayout('meshcore', params.identityId);
  if (!layout) return false;
  if (
    layout.radioNodeId > 0 &&
    params.radioNodeId > 0 &&
    layout.radioNodeId !== params.radioNodeId
  ) {
    return false;
  }
  const channels = layout.channels.filter((ch) => ch.index !== params.index);
  const keyByIndex: Record<number, string> = {};
  for (const [rawIndex, key] of Object.entries(layout.keyByIndex)) {
    const index = Number(rawIndex);
    if (index !== params.index) keyByIndex[index] = key;
  }
  if (params.channel) {
    channels.push({ index: params.index, name: params.channel.name });
    if (params.channel.key) keyByIndex[params.index] = params.channel.key;
  }
  return saveLastChannelLayout('meshcore', params.identityId, {
    radioNodeId: params.radioNodeId > 0 ? params.radioNodeId : layout.radioNodeId,
    channels,
    keyByIndex,
  });
}

/**
 * Add channels an incomplete MeshCore dump positively reported onto an existing
 * snapshot. Missing dump slots are not deletions, so prior snapshot channels stay.
 * Does not create a snapshot from a partial table.
 */
export function mergeReportedMeshcoreChannelsIntoLastLayout(params: {
  identityId: string | null | undefined;
  radioNodeId: number;
  channels: readonly LastChannelLayoutChannel[];
  keyByIndex: Readonly<Record<number, string>>;
}): boolean {
  const layout = loadLastChannelLayout('meshcore', params.identityId);
  if (!layout) return false;
  if (
    layout.radioNodeId > 0 &&
    params.radioNodeId > 0 &&
    layout.radioNodeId !== params.radioNodeId
  ) {
    return false;
  }
  let channels = [...layout.channels];
  const keyByIndex = { ...layout.keyByIndex };
  let changed = false;
  for (const channel of params.channels) {
    const existing = channels.find((ch) => ch.index === channel.index);
    if (existing?.name !== channel.name) {
      channels = channels.filter((ch) => ch.index !== channel.index);
      channels.push({ index: channel.index, name: channel.name });
      changed = true;
    }
    const key = params.keyByIndex[channel.index];
    if (key && keyByIndex[channel.index] !== key) {
      keyByIndex[channel.index] = key;
      changed = true;
    }
  }
  if (!changed) return true;
  return saveLastChannelLayout('meshcore', params.identityId, {
    radioNodeId: params.radioNodeId > 0 ? params.radioNodeId : layout.radioNodeId,
    channels,
    keyByIndex,
  });
}

/** @returns false when the write threw or the snapshot was unusable. Empty tables are valid. */
export function saveLastChannelLayout(
  protocol: LastChannelLayoutProtocol,
  identityId: string | null | undefined,
  layout: LastChannelLayout,
): boolean {
  if (!isUsableIdentityId(identityId)) return false;
  const normalized = normalizeLastChannelLayout(protocol, layout);
  if (!normalized) return false;
  try {
    setRendererStorageItem(
      lastChannelLayoutStorageKey(protocol, identityId),
      JSON.stringify(normalized),
    );
    return true;
  } catch (error: unknown) {
    console.warn(
      'mcL1654 [lastChannelLayoutStorage] saveLastChannelLayout failed ' +
        errLikeToLogString(error),
    );
    return false;
  }
}
