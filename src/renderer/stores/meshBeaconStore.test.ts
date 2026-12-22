import { beforeEach, describe, expect, it } from 'vitest';

import {
  reloadMeshBeaconStoreForTests,
  resetMeshBeaconStoreForTests,
  useMeshBeaconStore,
} from './meshBeaconStore';

const SELF = 0x12345678;

describe('meshBeaconStore', () => {
  beforeEach(() => {
    localStorage.clear();
    resetMeshBeaconStoreForTests();
  });

  it('persists own-node broadcast fingerprints and detects changes', () => {
    const store = useMeshBeaconStore.getState();
    store.syncOwnFingerprint(SELF, {
      flags: 2,
      broadcastMessage: 'coloradomesh.org',
      broadcastIntervalSecs: 3600,
    });
    expect(useMeshBeaconStore.getState().fingerprints[SELF]).toMatchObject({
      message: 'coloradomesh.org',
      channelIndices: [0],
      intervalSecs: 3600,
    });
    reloadMeshBeaconStoreForTests();
    expect(useMeshBeaconStore.getState().fingerprints[SELF]?.message).toBe('coloradomesh.org');

    const before = useMeshBeaconStore.getState().fingerprints;
    useMeshBeaconStore.getState().syncOwnFingerprint(SELF, {
      flags: 2,
      broadcastMessage: 'coloradomesh.org',
      broadcastIntervalSecs: 3600,
    });
    expect(useMeshBeaconStore.getState().fingerprints).toBe(before);

    useMeshBeaconStore.getState().syncOwnFingerprint(SELF, {
      flags: 0,
      broadcastMessage: 'coloradomesh.org',
      broadcastIntervalSecs: 3600,
    });
    expect(useMeshBeaconStore.getState().fingerprints[SELF]).toBeUndefined();
    reloadMeshBeaconStoreForTests();
    expect(useMeshBeaconStore.getState().fingerprints[SELF]).toBeUndefined();
  });

  it('persists per-channel hide preferences', () => {
    useMeshBeaconStore.getState().setChannelHidden('abcdef0123456789', true);
    expect(useMeshBeaconStore.getState().hiddenChannels.has('abcdef0123456789')).toBe(true);
    reloadMeshBeaconStoreForTests();
    expect(useMeshBeaconStore.getState().hiddenChannels.has('abcdef0123456789')).toBe(true);
    useMeshBeaconStore.getState().setChannelHidden('abcdef0123456789', false);
    reloadMeshBeaconStoreForTests();
    expect(useMeshBeaconStore.getState().hiddenChannels.size).toBe(0);
  });

  it('ignores invalid stored JSON', () => {
    localStorage.setItem('mesh-client:meshBeaconPrefs:v1', '{broken');
    expect(() => {
      reloadMeshBeaconStoreForTests();
    }).not.toThrow();
    expect(useMeshBeaconStore.getState().fingerprints).toEqual({});
    expect(useMeshBeaconStore.getState().hiddenChannels.size).toBe(0);
  });
});
