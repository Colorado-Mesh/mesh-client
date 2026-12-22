import { describe, expect, it } from 'vitest';

import {
  meshBeaconMessageMetaHasOffer,
  normalizeMeshBeaconMessageMeta,
  parseMeshBeaconMessageMeta,
  serializeMeshBeaconMessageMeta,
} from './meshBeaconMessage';

describe('meshBeaconMessage metadata', () => {
  it('keeps known display fields and strips offered channel secrets', () => {
    const meta = normalizeMeshBeaconMessageMeta({
      source: 'port37',
      offerChannelName: '  Ops  ',
      offerRegion: 1,
      offerPreset: 0,
      offerFrequencySlot: 3,
      psk: 'must-not-persist',
    });
    expect(meta).toEqual({
      source: 'port37',
      offerChannelName: 'Ops',
      offerRegion: 1,
      offerPreset: 0,
      offerFrequencySlot: 3,
    });
    expect(JSON.stringify(meta)).not.toContain('must-not-persist');
  });

  it('rejects malformed metadata and out-of-range values', () => {
    expect(normalizeMeshBeaconMessageMeta(null)).toBeNull();
    expect(normalizeMeshBeaconMessageMeta({ source: 'legacy' })).toBeNull();
    expect(
      normalizeMeshBeaconMessageMeta({
        source: 'port37',
        offerRegion: 0,
        offerFrequencySlot: -1,
        ownBroadcastIntervalSecs: Number.NaN,
      }),
    ).toEqual({ source: 'port37' });
  });

  it('round-trips persisted JSON and ignores corrupt storage', () => {
    const serialized = serializeMeshBeaconMessageMeta({
      source: 'own-text',
      ownBroadcastIntervalSecs: 3600,
    });
    expect(serialized).not.toBeNull();
    expect(parseMeshBeaconMessageMeta(serialized)).toEqual({
      source: 'own-text',
      ownBroadcastIntervalSecs: 3600,
    });
    expect(parseMeshBeaconMessageMeta('{bad json')).toBeNull();
    expect(parseMeshBeaconMessageMeta('')).toBeNull();
  });

  it('reports whether an offer is worth displaying', () => {
    expect(meshBeaconMessageMetaHasOffer({ source: 'port37' })).toBe(false);
    expect(meshBeaconMessageMetaHasOffer({ source: 'port37', offerChannelName: 'Ops' })).toBe(true);
    expect(meshBeaconMessageMetaHasOffer({ source: 'own-text' })).toBe(false);
  });
});
