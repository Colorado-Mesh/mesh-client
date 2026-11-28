import type { MeshtasticBackupChannelJson } from '@/shared/deviceBackupTypes';
import { MESHTASTIC_CHANNEL_ROLE } from '@/shared/meshtasticUrlEncoder';

import { keyBackupBytesToBase64 } from '../keyBackupBytes';

export interface MeshtasticChannelConfigLike {
  index: number;
  role: number;
  name: string;
  psk: Uint8Array;
  uplinkEnabled: boolean;
  downlinkEnabled: boolean;
  positionPrecision: number;
}

export function meshtasticChannelsToBackupJson(
  channels: readonly MeshtasticChannelConfigLike[],
): MeshtasticBackupChannelJson[] {
  return channels
    .filter((c) => c.role !== MESHTASTIC_CHANNEL_ROLE.DISABLED)
    .sort((a, b) => a.index - b.index)
    .map((c) => ({
      index: c.index,
      role: c.role,
      name: c.name,
      pskB64: keyBackupBytesToBase64(c.psk),
      uplinkEnabled: c.uplinkEnabled,
      downlinkEnabled: c.downlinkEnabled,
      positionPrecision: c.positionPrecision,
    }));
}
