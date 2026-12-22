import { afterEach, describe, expect, it } from 'vitest';

import {
  resetLiveChannelKeyStoreForTests,
  setLiveChannelKeys,
} from '../../stores/liveChannelKeyStore';
import type { ChatMessage } from '../types';
import {
  filterHiddenMeshBeaconMessages,
  isMeshBeaconHiddenInChannel,
  meshBeaconChannelPrefToken,
} from './meshBeaconChannelView';

function beaconMsg(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    sender_id: 2,
    sender_name: 'Alice',
    payload: 'beacon',
    channel: 0,
    timestamp: 1,
    meshBeacon: { source: 'port37' },
    ...overrides,
  };
}

describe('meshBeaconChannelView', () => {
  afterEach(() => {
    resetLiveChannelKeyStoreForTests();
  });

  it('prefers the stable channel key and falls back to the slot token', () => {
    expect(meshBeaconChannelPrefToken('abcdef0123456789', 2)).toBe('abcdef0123456789');
    expect(meshBeaconChannelPrefToken(null, 2)).toBe('meshtastic:ch:2');
  });

  it('hides only beacon rows in the hidden channel', () => {
    const hidden = new Set(['abcdef0123456789']);
    expect(isMeshBeaconHiddenInChannel(beaconMsg({ channelKey: 'abcdef0123456789' }), hidden)).toBe(
      true,
    );
    expect(isMeshBeaconHiddenInChannel(beaconMsg({ channel: 1 }), hidden)).toBe(false);
    expect(
      isMeshBeaconHiddenInChannel(
        beaconMsg({ channel: 1, meshBeacon: undefined }),
        new Set(['meshtastic:ch:1']),
      ),
    ).toBe(false);
    setLiveChannelKeys('meshtastic', {
      radioNodeId: 1,
      keyByIndex: { 1: 'abcdef0123456789' },
    });
    expect(isMeshBeaconHiddenInChannel(beaconMsg({ channel: 1 }), hidden)).toBe(true);
    // A known key decides alone; stale live-slot/fallback matches must not hide it.
    expect(
      isMeshBeaconHiddenInChannel(
        beaconMsg({ channel: 1, channelKey: '1111111111111111' }),
        hidden,
      ),
    ).toBe(false);
  });

  it('filters hidden beacon rows from the chat list', () => {
    const rows = [
      beaconMsg({ id: 1, channel: 0 }),
      beaconMsg({ id: 2, channel: 1 }),
      { ...beaconMsg({ id: 3, channel: 1 }), meshBeacon: undefined },
    ];
    const filtered = filterHiddenMeshBeaconMessages(rows, new Set(['meshtastic:ch:1']));
    expect(filtered.map((m) => m.id)).toEqual([1, 3]);
    expect(filterHiddenMeshBeaconMessages(rows, new Set())).toBe(rows);
  });
});
