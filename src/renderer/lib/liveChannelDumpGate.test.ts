import { beforeEach, describe, expect, it } from 'vitest';

import { addIdentity, useIdentityStore } from '../stores/identityStore';
import {
  isIdentityChannelSendBlockedUntilLiveDump,
  publishChannelSendBlockedUntilDump,
  resetChannelSendBlockedUntilDumpForTests,
} from './liveChannelDumpGate';
import { meshcoreProtocol } from './protocols/MeshCoreProtocol';
import { reticulumProtocol } from './protocols/ReticulumProtocol';

describe('liveChannelDumpGate', () => {
  beforeEach(() => {
    useIdentityStore.setState({ identities: {}, activeIdentityId: null });
    resetChannelSendBlockedUntilDumpForTests();
  });

  it('blocks MeshCore channel send while App reports the dump pending', () => {
    addIdentity({
      id: 'id-mc-dump',
      protocol: meshcoreProtocol,
      signature: 'meshcore:dump',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    publishChannelSendBlockedUntilDump({
      meshtastic: false,
      meshcore: true,
      meshcom: false,
    });
    expect(isIdentityChannelSendBlockedUntilLiveDump('id-mc-dump')).toBe(true);
  });

  it('does not block Reticulum identities', () => {
    addIdentity({
      id: 'id-rns-dump',
      protocol: reticulumProtocol,
      signature: 'reticulum:dump',
      transports: [],
      createdAt: 1,
      lastSeenAt: 1,
    });
    publishChannelSendBlockedUntilDump({
      meshtastic: true,
      meshcore: true,
      meshcom: true,
    });
    expect(isIdentityChannelSendBlockedUntilLiveDump('id-rns-dump')).toBe(false);
  });
});
