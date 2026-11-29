import { getAppSettingsRaw, mergeAppSetting } from '@/renderer/lib/appSettingsStorage';
import { parseStoredJson } from '@/renderer/lib/parseStoredJson';
import { getLiveChannelKey } from '@/renderer/stores/liveChannelKeyStore';

const REACH_CHECK_PREFERRED_CHANNEL_SETTING_KEY = 'meshcoreReachCheckPreferredChannel';

/** Optional channel where the Chat reach-check button is shown. Null = any eligible chat. */
export interface ReachCheckPreferredChannel {
  identityId: string;
  channelKey: string;
  channelName: string;
  channelIndex: number;
}

function isPreferredChannel(value: unknown): value is ReachCheckPreferredChannel {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.identityId === 'string' &&
    v.identityId.trim().length > 0 &&
    typeof v.channelKey === 'string' &&
    v.channelKey.trim().length > 0 &&
    typeof v.channelName === 'string' &&
    typeof v.channelIndex === 'number' &&
    Number.isFinite(v.channelIndex)
  );
}

export function getReachCheckPreferredChannel(): ReachCheckPreferredChannel | null {
  const parsed = parseStoredJson<{ meshcoreReachCheckPreferredChannel?: unknown }>(
    getAppSettingsRaw(),
    'getReachCheckPreferredChannel',
  );
  const raw = parsed?.meshcoreReachCheckPreferredChannel;
  if (raw == null || raw === '') return null;
  if (typeof raw === 'string') {
    try {
      const nested: unknown = JSON.parse(raw);
      return isPreferredChannel(nested) ? nested : null;
    } catch {
      // catch-no-log-ok corrupt preferred-channel JSON is treated as unset
      return null;
    }
  }
  return isPreferredChannel(raw) ? raw : null;
}

export function setReachCheckPreferredChannel(value: ReachCheckPreferredChannel | null): boolean {
  mergeAppSetting(
    REACH_CHECK_PREFERRED_CHANNEL_SETTING_KEY,
    value,
    'setReachCheckPreferredChannel',
  );
  const saved = getReachCheckPreferredChannel();
  if (value == null) return saved == null;
  if (!saved) return false;
  return (
    saved.identityId === value.identityId &&
    saved.channelKey === value.channelKey &&
    saved.channelIndex === value.channelIndex
  );
}

export function clearReachCheckPreferredChannel(): boolean {
  return setReachCheckPreferredChannel(null);
}

/**
 * True when the reach-check toolbar button may show for the open chat selection.
 * No preferred channel → always true (caller still applies capability gates).
 */
export function reachCheckPreferredChannelAllowsButton(opts: {
  preferred: ReachCheckPreferredChannel | null;
  viewMode: string;
  identityId: string | null | undefined;
  channelIndex: number;
  channelName?: string | null;
}): boolean {
  const preferred = opts.preferred;
  if (!preferred) return true;
  if (opts.viewMode !== 'channels') return false;
  if (!opts.identityId || opts.identityId !== preferred.identityId) return false;
  const liveKey = getLiveChannelKey('meshcore', opts.channelIndex);
  if (liveKey && liveKey === preferred.channelKey) return true;
  if (
    liveKey == null &&
    opts.channelIndex === preferred.channelIndex &&
    typeof opts.channelName === 'string' &&
    opts.channelName.trim().toLowerCase() === preferred.channelName.trim().toLowerCase()
  ) {
    return true;
  }
  return false;
}
