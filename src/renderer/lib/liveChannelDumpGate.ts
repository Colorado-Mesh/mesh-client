import { getIdentity } from '@/renderer/stores/identityStore';

import type { IdentityId } from './types';

export type DumpGatedProtocol = 'meshtastic' | 'meshcore' | 'meshcom';

const blockedUntilDump: Record<DumpGatedProtocol, boolean> = {
  meshtastic: false,
  meshcore: false,
  meshcom: false,
};

/** App publishes Chat's live-dump send gate so non-Chat send paths share it. */
export function publishChannelSendBlockedUntilDump(next: Record<DumpGatedProtocol, boolean>): void {
  blockedUntilDump.meshtastic = next.meshtastic;
  blockedUntilDump.meshcore = next.meshcore;
  blockedUntilDump.meshcom = next.meshcom;
}

export function isIdentityChannelSendBlockedUntilLiveDump(identityId: IdentityId): boolean {
  const protocol = getIdentity(identityId)?.protocol.type;
  if (protocol === 'meshtastic' || protocol === 'meshcore' || protocol === 'meshcom') {
    return blockedUntilDump[protocol];
  }
  return false;
}

export function resetChannelSendBlockedUntilDumpForTests(): void {
  publishChannelSendBlockedUntilDump({
    meshtastic: false,
    meshcore: false,
    meshcom: false,
  });
}
