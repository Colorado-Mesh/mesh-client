import { beforeEach, describe, expect, it } from 'vitest';

import { hydrateRrcSatelliteSnapshot } from '@/renderer/lib/satellite/hydrateRrcSatelliteSnapshot';
import type { SatelliteRrcSnapshot } from '@/renderer/lib/satellite/satelliteSnapshots';
import { useRrcHubStore } from '@/renderer/stores/rrcHubStore';
import { useRrcSessionStore } from '@/renderer/stores/rrcSessionStore';

function snapshot(partial?: Partial<SatelliteRrcSnapshot>): SatelliteRrcSnapshot {
  return {
    kind: 'rrc',
    identityId: 'id-1',
    hubDestHash: 'aabbccddeeff00112233445566778899',
    hubName: 'Test Hub',
    room: 'general',
    status: 'active',
    nickname: 'joey',
    muted: false,
    localIdentityHash: '11223344556677889900aabbccddeeff',
    sidecarRunning: true,
    capabilities: { direct_notice: true },
    limits: { max_msg_body_bytes: 400 },
    hubs: [
      {
        destination_hash: 'aabbccddeeff00112233445566778899',
        display_name: 'Test Hub',
        favorited: true,
        source: 'manual',
        hops: 1,
        announce_stamped: false,
      },
    ],
    rooms: [
      {
        name: 'general',
        topic: 'hello',
        member_count: 2,
        members: [
          { identity_hash: '11223344556677889900aabbccddeeff', nickname: 'joey' },
          { identity_hash: 'ffeeddccbbaa00998877665544332211', nickname: 'alice' },
        ],
      },
    ],
    listedRooms: [{ name: 'lobby', topic: null }],
    sessions: [
      {
        hub: 'aabbccddeeff00112233445566778899',
        status: 'active',
        hubName: 'Test Hub',
        activeRoom: 'general',
      },
    ],
    unreadByRoom: { general: 0 },
    unreadByHub: {},
    messages: [
      {
        id: 'm1',
        room: 'general',
        kind: 'msg',
        body: 'hi',
        nickname: 'alice',
        timestamp: 1,
        sender_hash: 'ffeeddccbbaa00998877665544332211',
      },
    ],
    ...partial,
  };
}

describe('hydrateRrcSatelliteSnapshot', () => {
  beforeEach(() => {
    useRrcHubStore.setState({ hubs: new Map(), lastRefreshAt: null });
    useRrcSessionStore.getState().clearSession();
  });

  it('hydrates hubs, rooms, members, and the active transcript', () => {
    hydrateRrcSatelliteSnapshot(snapshot());
    expect(useRrcHubStore.getState().hubs.size).toBe(1);
    expect(
      useRrcHubStore.getState().getHub('aabbccddeeff00112233445566778899')?.announce_stamped,
    ).toBe(false);
    const session = useRrcSessionStore.getState();
    expect(session.hubDestHash).toBe('aabbccddeeff00112233445566778899');
    expect(session.activeRoom).toBe('general');
    expect(session.rooms.get('general')?.members).toHaveLength(2);
    expect(session.listedRooms.map((room) => room.name)).toEqual(['lobby']);
    expect(session.messages.get('aabbccddeeff00112233445566778899::general')?.[0]?.body).toBe('hi');
  });

  it('normalizes #room transcript keys to match the main session store', () => {
    hydrateRrcSatelliteSnapshot(
      snapshot({
        room: '#general',
        messages: [
          {
            id: 'm2',
            room: '#general',
            kind: 'msg',
            body: 'hash-prefixed room',
            nickname: 'alice',
            timestamp: 2,
            sender_hash: 'ffeeddccbbaa00998877665544332211',
          },
        ],
      }),
    );
    expect(
      useRrcSessionStore.getState().messages.get('aabbccddeeff00112233445566778899::general')?.[0]
        ?.body,
    ).toBe('hash-prefixed room');
  });
});
