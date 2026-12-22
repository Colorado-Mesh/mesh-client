import { beforeEach, describe, expect, it } from 'vitest';

import type { MeshBeaconOwnNodeFingerprint } from '../lib/meshtastic/meshBeaconOwnNode';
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

  it('retains the newly synchronized radio when capping stored fingerprints', () => {
    const oldBase = 1_700_000_000_000;
    for (let i = 1; i <= 16; i++) {
      useMeshBeaconStore.getState().syncOwnFingerprint(9000 + i, {
        flags: 2,
        broadcastMessage: `beacon-${i}`,
        broadcastIntervalSecs: 3600,
        broadcastTargets: [],
      });
    }
    // Seed an older map directly, then sync a low node id that numeric-key trimming would drop.
    const seeded: Record<number, MeshBeaconOwnNodeFingerprint> = {};
    for (let i = 1; i <= 16; i++) {
      seeded[5000 + i] = {
        nodeNum: 5000 + i,
        message: `old-${i}`,
        channelIndices: [0],
        intervalSecs: 3600,
        updatedAt: oldBase + i,
      };
    }
    useMeshBeaconStore.setState({ fingerprints: seeded });
    useMeshBeaconStore.getState().syncOwnFingerprint(4, {
      flags: 2,
      broadcastMessage: 'new-low-node',
      broadcastIntervalSecs: 3600,
    });
    expect(useMeshBeaconStore.getState().fingerprints[4]?.message).toBe('new-low-node');
    reloadMeshBeaconStoreForTests();
    expect(useMeshBeaconStore.getState().fingerprints[4]?.message).toBe('new-low-node');
  });

  it('loads at most 16 stored fingerprints by recency, including low node ids', () => {
    const base = 1_700_000_000_000;
    const fingerprints: Record<string, unknown> = {};
    for (let i = 1; i <= 16; i++) {
      fingerprints[String(5000 + i)] = {
        nodeNum: 5000 + i,
        message: `old-${i}`,
        channelIndices: [0],
        intervalSecs: 3600,
        updatedAt: base + i,
      };
    }
    fingerprints['4'] = {
      nodeNum: 4,
      message: 'newest-low-id',
      channelIndices: [0],
      intervalSecs: 3600,
      updatedAt: base + 100,
    };
    localStorage.setItem(
      'mesh-client:meshBeaconPrefs:v1',
      JSON.stringify({ fingerprints, hiddenChannels: [] }),
    );
    reloadMeshBeaconStoreForTests();
    const loaded = useMeshBeaconStore.getState().fingerprints;
    expect(Object.keys(loaded)).toHaveLength(16);
    expect(loaded[4]?.message).toBe('newest-low-id');
    expect(loaded[5001]).toBeUndefined();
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
