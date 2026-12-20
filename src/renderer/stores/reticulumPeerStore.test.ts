import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ReticulumContact } from '@/shared/reticulum-types';

import { reticulumHashToNodeId } from '../lib/reticulum/destHash';
import {
  noteReticulumProxyRateLimitHit,
  resetReticulumProxyRateLimitBackoffForTests,
} from '../lib/reticulum/reticulumProxyRateLimitBackoff';
import {
  applyReticulumAnnounceReceivedOptimistic,
  applyReticulumPeerPatchesNow,
  applyReticulumPeersUpdatedPatches,
  capReticulumPeerMaps,
  mergePeerAppearancesFromDb,
  mergeReticulumPeerMaps,
  mergeReticulumPeerRouteFields,
  refreshReticulumPeersFromSidecar,
  resetReticulumPeerPatchBufferForTests,
  resetReticulumPeerRefreshSingleFlightForTests,
  resolveReticulumPeerLabel,
  reticulumContactToNodeRecordPreservingLabel,
  reticulumHashForNodeId,
  useReticulumPeerStore,
} from './reticulumPeerStore';

describe('resolveReticulumPeerLabel', () => {
  const hash = 'aa'.repeat(16);

  it('uses peer display_name when present', () => {
    expect(
      resolveReticulumPeerLabel({
        destination_hash: hash,
        display_name: 'Alice',
      }),
    ).toBe('Alice');
  });

  it('extracts server_name from JSON display_name blobs', () => {
    expect(
      resolveReticulumPeerLabel({
        destination_hash: hash,
        display_name: '{"server_name": "Chicago Offline BBS"}',
      }),
    ).toBe('Chicago Offline BBS');
  });

  it('falls back to hash prefix for RMAP geo JSON blobs', () => {
    expect(
      resolveReticulumPeerLabel({
        destination_hash: hash,
        display_name: '{"h":"5440f5d4485a00fb8441ad94fbdee46e","ha":"0","c":"1"}',
      }),
    ).toBe(hash.slice(0, 12));
  });

  it('falls back to nomad name when peer row is hash-only', () => {
    expect(
      resolveReticulumPeerLabel({ destination_hash: hash, display_name: null }, null, 'Nomad Node'),
    ).toBe('Nomad Node');
  });
});

describe('mergeReticulumPeerRouteFields', () => {
  const hash = 'd010ea4417f71ff4fd15a6182747aaec';
  const deadVia = 'f2e5117828492caf16be98d17adfba53';

  it('drops the previous next hop when the interface changes', () => {
    // Probe patches carry interface but no via; keeping the old one pairs a live
    // interface with a next hop that only existed on the interface it left.
    const base = {
      destination_hash: hash,
      hops: 2,
      interface: 'RNS_Transport_US-East',
      path_hash: deadVia,
      via_hash: deadVia,
    };
    const merged = mergeReticulumPeerRouteFields(base, {
      destination_hash: hash,
      hops: 3,
      interface: 'ttyUSB0',
      path_hash: null,
      via_hash: null,
    });
    expect(merged.interface).toBe('ttyUSB0');
    expect(merged.via_hash).toBeNull();
    expect(merged.path_hash).toBeNull();
    expect(merged.hops).toBe(3);
  });

  it('keeps known route fields when the interface is unchanged', () => {
    const base = {
      destination_hash: hash,
      hops: 2,
      interface: 'ttyUSB0',
      path_hash: 'b9bd85e63543d48087c2cf60e02502d0',
      via_hash: 'b9bd85e63543d48087c2cf60e02502d0',
    };
    const merged = mergeReticulumPeerRouteFields(base, {
      destination_hash: hash,
      hops: 3,
      interface: 'ttyUSB0',
      via_hash: null,
    });
    expect(merged.via_hash).toBe('b9bd85e63543d48087c2cf60e02502d0');
    expect(merged.hops).toBe(3);
  });

  it('keeps known route fields when the patch omits the interface', () => {
    const base = {
      destination_hash: hash,
      hops: 2,
      interface: 'ttyUSB0',
      via_hash: 'b9bd85e63543d48087c2cf60e02502d0',
    };
    const merged = mergeReticulumPeerRouteFields(base, {
      destination_hash: hash,
      last_seen: 99,
    });
    expect(merged.interface).toBe('ttyUSB0');
    expect(merged.via_hash).toBe('b9bd85e63543d48087c2cf60e02502d0');
  });

  it('keeps the newer last_seen when an older route or probe patch arrives', () => {
    const base = { destination_hash: hash, last_seen: 1_700_000_500 };
    expect(
      mergeReticulumPeerRouteFields(base, {
        destination_hash: hash,
        last_seen: 1_700_000_000,
      }).last_seen,
    ).toBe(1_700_000_500);
    expect(
      mergeReticulumPeerRouteFields(base, {
        destination_hash: hash,
        last_seen: 1_700_000_000_000,
      }).last_seen,
    ).toBe(1_700_000_500);
  });

  it('adopts a newer last_seen from the patch', () => {
    const base = { destination_hash: hash, last_seen: 1_700_000_000 };
    expect(
      mergeReticulumPeerRouteFields(base, {
        destination_hash: hash,
        last_seen: 1_700_000_500,
      }).last_seen,
    ).toBe(1_700_000_500);
  });
});

describe('capReticulumPeerMaps', () => {
  it('caps path-table peers but retains Contacts/History rows', () => {
    const peers = new Map([
      ['old', { destination_hash: 'old', last_seen: 1 }],
      ['mid', { destination_hash: 'mid', last_seen: 50 }],
      ['new', { destination_hash: 'new', last_seen: 100 }],
    ]);
    const contacts = new Map([
      ['old', { destination_hash: 'old', last_heard: 1 }],
      ['mid', { destination_hash: 'mid', last_heard: 50 }],
      ['orphan', { destination_hash: 'orphan', last_heard: 200 }],
    ]);
    const history = new Map([['hist-only', { destination_hash: 'hist-only', last_heard: 300 }]]);
    const {
      peers: cappedPeers,
      contacts: cappedContacts,
      history: cappedHistory,
    } = capReticulumPeerMaps(peers, contacts, history, 2);
    expect(cappedPeers.has('new')).toBe(true);
    expect(cappedPeers.has('mid')).toBe(true);
    // Contacts/History survive path-table eviction and get peer stubs.
    expect(cappedContacts.has('orphan')).toBe(true);
    expect(cappedPeers.has('orphan')).toBe(true);
    expect(cappedHistory.has('hist-only')).toBe(true);
    expect(cappedPeers.has('hist-only')).toBe(true);
  });

  it('caps History to the newest rows while keeping the touched hash', () => {
    const history = new Map<string, ReticulumContact>();
    for (let i = 1; i <= 6; i += 1) {
      const hash = i.toString(16).padStart(32, '0');
      history.set(hash, { destination_hash: hash, last_heard: i * 100 });
    }
    const touched = '0'.repeat(31) + '9';
    history.set(touched, { destination_hash: touched, last_heard: 1 });
    const result = capReticulumPeerMaps(new Map(), new Map(), history, 3, [touched]);
    expect(result.history.size).toBe(3);
    expect(result.history.has(touched)).toBe(true);
    expect(result.history.has('00000000000000000000000000000006')).toBe(true);
    expect(result.history.has('00000000000000000000000000000005')).toBe(true);
    expect(result.history.has('00000000000000000000000000000001')).toBe(false);
    expect(result.peers.size).toBe(3);
  });
});

describe('reticulum destination cap on direct mutations', () => {
  beforeEach(() => {
    localStorage.setItem(
      'mesh-client:appSettings',
      JSON.stringify({ reticulumDestinationCapEnabled: true, reticulumDestinationCapCount: 2 }),
    );
    resetReticulumPeerPatchBufferForTests();
    useReticulumPeerStore.setState({
      peers: new Map(),
      contacts: new Map(),
      history: new Map(),
      dismissedContactHashes: new Set(),
      peerAppearanceByHash: new Map(),
      lastRefreshAt: null,
      peersRevision: 0,
    });
  });

  afterEach(() => {
    localStorage.removeItem('mesh-client:appSettings');
    resetReticulumPeerPatchBufferForTests();
    useReticulumPeerStore.getState().clearPeers();
  });

  it('caps history/peers when LXMF history stamps arrive from many senders', () => {
    const store = useReticulumPeerStore.getState();
    for (let i = 1; i <= 5; i += 1) {
      const hash = i.toString(16).padStart(32, '0');
      store.stampHistoryPeer(hash, { last_heard: i * 10 });
    }
    const state = useReticulumPeerStore.getState();
    expect(state.history.size).toBe(2);
    expect(state.peers.size).toBe(2);
    expect(state.history.has('00000000000000000000000000000005')).toBe(true);
    expect(state.history.has('00000000000000000000000000000001')).toBe(false);
  });

  it('caps peer inserts from path probes', () => {
    const store = useReticulumPeerStore.getState();
    for (let i = 1; i <= 5; i += 1) {
      const hash = i.toString(16).padStart(32, '0');
      store.updatePeer(hash, { hops: i });
    }
    const state = useReticulumPeerStore.getState();
    expect(state.peers.size).toBe(2);
    expect(state.peers.has('00000000000000000000000000000005')).toBe(true);
    expect(state.peers.has('00000000000000000000000000000001')).toBe(false);
  });
});

describe('mergeReticulumPeerMaps', () => {
  it('merges peers and contacts with SQLite overlay', () => {
    const { peers, contacts, history } = mergeReticulumPeerMaps(
      [
        {
          destination_hash: 'abc123',
          display_name: 'Peer A',
          hops: 2,
        },
      ],
      [
        {
          destination_hash: 'def456',
          display_name: 'Contact B',
          last_heard: 1000,
          hops: 1,
        },
      ],
      [
        {
          destination_hash: 'abc123',
          display_name: 'Custom A',
          favorited: 1,
        },
      ],
    );

    expect(peers.get('abc123')?.favorited).toBe(true);
    expect(peers.get('abc123')?.custom_display_name).toBe('Custom A');
    expect(contacts.has('abc123')).toBe(false);
    // Wire LXMF contacts alone are History hints — Contacts require SQLite is_contact.
    expect(contacts.has('def456')).toBe(false);
    expect(history.get('def456')?.last_heard).toBe(1000);
    expect(peers.has('def456')).toBe(true);
  });

  it('does not promote favorited path peers without last_heard into contacts', () => {
    const { peers, contacts, history } = mergeReticulumPeerMaps(
      [
        {
          destination_hash: 'aabb01',
          display_name: 'Path Peer',
          hops: 1,
        },
      ],
      [],
      [
        {
          destination_hash: 'aabb01',
          display_name: 'Renamed Peer',
          favorited: 1,
        },
      ],
    );

    expect(peers.get('aabb01')?.favorited).toBe(true);
    expect(peers.get('aabb01')?.custom_display_name).toBe('Renamed Peer');
    expect(contacts.has('aabb01')).toBe(false);
    expect(history.has('aabb01')).toBe(false);
  });

  it('promotes SQLite last_heard into History without is_contact', () => {
    const { peers, contacts, history } = mergeReticulumPeerMaps(
      [
        {
          destination_hash: 'aabb02',
          display_name: 'Announce Name',
          hops: 3,
        },
      ],
      [],
      [
        {
          destination_hash: 'aabb02',
          display_name: 'Messaged Label',
          last_heard: 1_700_000_000,
          favorited: 0,
        },
      ],
    );

    expect(contacts.has('aabb02')).toBe(false);
    expect(history.get('aabb02')?.last_heard).toBe(1_700_000_000);
    expect(history.get('aabb02')?.custom_display_name).toBe('Messaged Label');
    expect(history.get('aabb02')?.hops).toBe(3);
    expect(peers.has('aabb02')).toBe(true);
  });

  it('promotes SQLite is_contact into Contacts (Save Contact)', () => {
    const { peers, contacts, history } = mergeReticulumPeerMaps(
      [
        {
          destination_hash: 'aabb02',
          display_name: 'Announce Name',
          hops: 3,
        },
      ],
      [],
      [
        {
          destination_hash: 'aabb02',
          display_name: 'Saved Label',
          last_heard: 1_700_000_000,
          is_contact: 1,
          favorited: 0,
        },
      ],
    );

    expect(contacts.get('aabb02')?.last_heard).toBe(1_700_000_000);
    expect(contacts.get('aabb02')?.is_contact).toBe(true);
    expect(contacts.get('aabb02')?.custom_display_name).toBe('Saved Label');
    expect(history.get('aabb02')?.last_heard).toBe(1_700_000_000);
    expect(peers.has('aabb02')).toBe(true);
  });

  it('promotes DB-only last_heard rows into History when peer is absent', () => {
    const { peers, contacts, history } = mergeReticulumPeerMaps(
      [],
      [],
      [
        {
          destination_hash: 'aabb03',
          display_name: 'Offline History',
          last_heard: 1_700_000_100,
          favorited: 1,
        },
      ],
    );

    expect(contacts.has('aabb03')).toBe(false);
    expect(history.get('aabb03')?.last_heard).toBe(1_700_000_100);
    expect(history.get('aabb03')?.favorited).toBe(true);
    expect(peers.has('aabb03')).toBe(true);
  });

  it('keeps DB-only favorite/appearance rows on peers without promoting to contacts', () => {
    const { peers, contacts } = mergeReticulumPeerMaps(
      [],
      [],
      [
        {
          destination_hash: 'aabb04',
          display_name: 'Starred',
          favorited: 1,
        },
      ],
    );

    expect(peers.get('aabb04')?.favorited).toBe(true);
    expect(peers.get('aabb04')?.custom_display_name).toBe('Starred');
    expect(contacts.has('aabb04')).toBe(false);
  });

  it('reflects wire fields on peers/history; SQLite is_contact promotes Contacts', () => {
    const { peers, contacts, history } = mergeReticulumPeerMaps(
      [],
      [
        {
          destination_hash: 'def456',
          display_name: 'Contact B',
          last_heard: 1000,
          hops: 1,
        },
      ],
      [
        {
          destination_hash: 'def456',
          display_name: 'Saved Contact',
          favorited: 1,
          is_contact: 1,
          last_heard: 1000,
        },
      ],
    );

    const contact = contacts.get('def456');
    expect(contact?.last_heard).toBe(1000);
    expect(contact?.hops).toBe(1);
    expect(contact?.favorited).toBe(true);
    expect(contact?.custom_display_name).toBe('Saved Contact');
    expect(history.get('def456')?.last_heard).toBe(1000);

    const peer = peers.get('def456') as ReticulumContact | undefined;
    expect(peer?.last_heard).toBe(1000);
    expect(peer?.hops).toBe(1);
    expect(peer?.favorited).toBe(true);
    expect(peer?.custom_display_name).toBe('Saved Contact');
    expect(peer?.display_name).toBe('Contact B');
  });

  it('does not promote sidecar wire contacts into Contacts without SQLite is_contact', () => {
    const hash = 'ee'.repeat(16);
    const { contacts, history } = mergeReticulumPeerMaps(
      [],
      [
        {
          destination_hash: hash,
          display_name: 'Legacy Wire',
          last_heard: 2000,
          hops: 1,
        },
      ],
      [],
    );
    expect(contacts.has(hash)).toBe(false);
    expect(history.get(hash)?.last_heard).toBe(2000);
  });

  it('preserves peer announce alias when nameless wire contact overlays the peer row', () => {
    const hash = 'aabbccddeeff00112233445566778899';
    const { peers, contacts, history } = mergeReticulumPeerMaps(
      [
        {
          destination_hash: hash,
          display_name: 'Hub Peer',
          hops: 2,
          interface: 'tcp',
        },
      ],
      [
        {
          destination_hash: hash,
          display_name: null,
          last_heard: 1_700_000_000,
          hops: 1,
        },
      ],
      [],
    );

    expect(contacts.has(hash)).toBe(false);
    expect(history.get(hash)?.display_name).toBe('Hub Peer');
    expect(history.get(hash)?.hops).toBe(1);
    expect(history.get(hash)?.last_heard).toBe(1_700_000_000);
    expect(peers.get(hash)?.display_name).toBe('Hub Peer');
    expect(peers.get(hash)?.hops).toBe(1);
  });

  it('does not let hash-prefix wire alias wipe peer announce name', () => {
    const hash = 'deadbeefcafebabe0123456789abcdef';
    const { peers, contacts, history } = mergeReticulumPeerMaps(
      [{ destination_hash: hash, display_name: 'Real Alias', hops: 3 }],
      [
        {
          destination_hash: hash,
          display_name: 'deadbeefcafe',
          last_heard: 100,
          hops: 3,
        },
      ],
      [],
    );

    expect(contacts.has(hash)).toBe(false);
    expect(history.get(hash)?.display_name).toBe('Real Alias');
    expect(peers.get(hash)?.display_name).toBe('Real Alias');
  });

  it('keeps a newer prior last_seen when a refresh reports an older one', () => {
    const hash = 'ab'.repeat(16);
    const { peers } = mergeReticulumPeerMaps(
      [{ destination_hash: hash, display_name: 'Peer', last_seen: 1_700_000_000 }],
      [],
      [],
      new Set(),
      new Map([[hash, { destination_hash: hash, last_seen: 1_700_000_500 }]]),
    );
    expect(peers.get(hash)?.last_seen).toBe(1_700_000_500);
  });
});

describe('reticulumPeerStore', () => {
  beforeEach(() => {
    resetReticulumPeerRefreshSingleFlightForTests();
    resetReticulumPeerPatchBufferForTests();
    resetReticulumProxyRateLimitBackoffForTests();
    useReticulumPeerStore.setState({
      peers: new Map(),
      contacts: new Map(),
      history: new Map(),
      dismissedContactHashes: new Set(),
      peerAppearanceByHash: new Map(),
      lastRefreshAt: null,
      peersRevision: 0,
    });
    vi.restoreAllMocks();
  });

  it('applies peers_updated patches without a full Map replacePeers path', () => {
    applyReticulumPeersUpdatedPatches({
      added: ['aa'.repeat(16)],
      patches: [
        {
          destination_hash: 'aa'.repeat(16),
          display_name: 'Patched',
          hops: 2,
          last_seen: 42,
        },
      ],
      count: 1,
    });
    applyReticulumPeerPatchesNow([]);
    const peer = useReticulumPeerStore.getState().peers.get('aa'.repeat(16));
    expect(peer?.display_name).toBe('Patched');
    expect(peer?.hops).toBe(2);
  });

  it('normalizes mixed-case peer public_key on incremental patches and omits malformed', () => {
    const good = 'aa'.repeat(16);
    const bad = 'bb'.repeat(16);
    applyReticulumPeersUpdatedPatches({
      patches: [
        {
          destination_hash: good,
          public_key: 'AB'.repeat(64),
          hops: 1,
        },
        {
          destination_hash: bad,
          public_key: 'not-a-key',
          hops: 2,
        },
      ],
    });
    applyReticulumPeerPatchesNow([]);
    expect(useReticulumPeerStore.getState().peers.get(good)?.public_key).toBe('ab'.repeat(64));
    expect(useReticulumPeerStore.getState().peers.get(bad)?.public_key).toBeUndefined();
  });

  it('normalizes mixed-case peer public_key on full peer refresh and omits malformed', async () => {
    const goodHash = 'aa'.repeat(16);
    const badHash = 'bb'.repeat(16);
    vi.stubGlobal('window', {
      electronAPI: {
        reticulum: {
          proxyGet: vi.fn((path: string) => {
            if (path === '/api/v1/contacts') return Promise.resolve({ contacts: [] });
            if (path === '/api/v1/peers' || path.startsWith('/api/v1/peers?')) {
              return Promise.resolve({
                peers: [
                  {
                    destination_hash: goodHash,
                    hops: 1,
                    public_key: 'CD'.repeat(64),
                  },
                  {
                    destination_hash: badHash,
                    hops: 2,
                    public_key: 'short',
                  },
                ],
              });
            }
            if (path === '/api/v1/nomadnetwork/nodes') {
              return Promise.resolve({ nodes: [] });
            }
            return Promise.resolve({});
          }),
        },
        db: {
          getReticulumDestinations: vi.fn().mockResolvedValue([]),
        },
      },
    });

    await refreshReticulumPeersFromSidecar({ forceRefresh: true });
    expect(useReticulumPeerStore.getState().peers.get(goodHash)?.public_key).toBe('cd'.repeat(64));
    expect(useReticulumPeerStore.getState().peers.get(badHash)?.public_key).toBeUndefined();
  });

  it('batches announce optimistic updates via patch buffer', () => {
    vi.useFakeTimers();
    applyReticulumAnnounceReceivedOptimistic({
      destination_hash: 'bb'.repeat(16),
      display_name: 'Announced',
      hops: 1,
    });
    expect(useReticulumPeerStore.getState().peers.size).toBe(0);
    vi.advanceTimersByTime(50);
    expect(useReticulumPeerStore.getState().peers.get('bb'.repeat(16))?.display_name).toBe(
      'Announced',
    );
    vi.useRealTimers();
  });

  it('toggleFavorite persists to SQLite', async () => {
    const upsert = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('window', {
      electronAPI: {
        db: { upsertReticulumDestination: upsert },
      },
    });

    useReticulumPeerStore
      .getState()
      .replacePeers([{ destination_hash: 'deadbeef', display_name: 'Test' }]);

    await useReticulumPeerStore.getState().toggleFavorite('deadbeef', true);

    expect(useReticulumPeerStore.getState().peers.get('deadbeef')?.favorited).toBe(true);
    expect(upsert).toHaveBeenCalledWith({
      destination_hash: 'deadbeef',
      display_name: 'Test',
      favorited: true,
    });
  });

  it('isContact returns true only for LXMF contacts map', () => {
    useReticulumPeerStore.getState().replacePeers([{ destination_hash: 'peeronly' }]);
    useReticulumPeerStore
      .getState()
      .replaceContacts([{ destination_hash: 'contact1', last_heard: 100 }]);

    expect(useReticulumPeerStore.getState().isContact('contact1')).toBe(true);
    expect(useReticulumPeerStore.getState().isContact('peeronly')).toBe(false);
    expect(useReticulumPeerStore.getState().isContact('CONTACT1')).toBe(true);
    expect(useReticulumPeerStore.getState().isContact('NONEXISTENT')).toBe(false);
  });

  it('removeContact demotes Contacts, keeps History, and dismisses re-import', async () => {
    const hash = 'aa'.repeat(16);
    const upsert = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('window', {
      electronAPI: {
        db: { upsertReticulumDestination: upsert },
      },
    });
    useReticulumPeerStore.setState({
      contacts: new Map([
        [hash, { destination_hash: hash, last_heard: 50, display_name: 'Saved', is_contact: true }],
      ]),
      history: new Map([[hash, { destination_hash: hash, last_heard: 50, display_name: 'Saved' }]]),
      dismissedContactHashes: new Set(),
    });

    await useReticulumPeerStore.getState().removeContact(hash);

    expect(useReticulumPeerStore.getState().contacts.has(hash)).toBe(false);
    expect(useReticulumPeerStore.getState().history.get(hash)?.last_heard).toBe(50);
    expect(useReticulumPeerStore.getState().dismissedContactHashes.has(hash)).toBe(true);
    expect(upsert).toHaveBeenCalledWith({ destination_hash: hash, is_contact: false });

    const { contacts, history } = mergeReticulumPeerMaps(
      [],
      [{ destination_hash: hash, last_heard: 50, display_name: 'Wire' }],
      [{ destination_hash: hash, last_heard: 50, is_contact: 1 }],
      useReticulumPeerStore.getState().dismissedContactHashes,
    );
    expect(contacts.has(hash)).toBe(false);
    expect(history.get(hash)?.last_heard).toBe(50);
  });

  it('setCustomDisplayName rolls back and rejects when the DB write fails', async () => {
    const hash = 'ad'.repeat(16);
    const upsert = vi.fn().mockRejectedValue(new Error('db down'));
    vi.stubGlobal('window', {
      electronAPI: {
        db: { upsertReticulumDestination: upsert },
      },
    });
    useReticulumPeerStore.setState({
      peers: new Map([
        [
          hash,
          {
            destination_hash: hash,
            display_name: 'Wire Name',
            custom_display_name: 'Old Name',
            favorited: true,
          },
        ],
      ]),
      contacts: new Map(),
      history: new Map(),
      dismissedContactHashes: new Set(),
    });

    await expect(
      useReticulumPeerStore.getState().setCustomDisplayName(hash, 'New Name'),
    ).rejects.toThrow('db down');

    const peer = useReticulumPeerStore.getState().peers.get(hash);
    expect(peer?.custom_display_name).toBe('Old Name');
    expect(upsert).toHaveBeenCalledWith({
      destination_hash: hash,
      display_name: 'New Name',
      favorited: true,
      last_heard: undefined,
    });
  });

  it('removeContact restores contact and dismissal state when the DB write fails', async () => {
    const hash = 'ae'.repeat(16);
    const upsert = vi.fn().mockRejectedValue(new Error('db down'));
    vi.stubGlobal('window', {
      electronAPI: {
        db: { upsertReticulumDestination: upsert },
      },
    });
    localStorage.removeItem('mesh-client:reticulumDismissedContacts');
    const contact: ReticulumContact = {
      destination_hash: hash,
      last_heard: 50,
      display_name: 'Saved',
      is_contact: true,
    };
    useReticulumPeerStore.setState({
      contacts: new Map([[hash, contact]]),
      history: new Map([[hash, { destination_hash: hash, last_heard: 50 }]]),
      dismissedContactHashes: new Set(),
    });

    await expect(useReticulumPeerStore.getState().removeContact(hash)).rejects.toThrow('db down');

    const state = useReticulumPeerStore.getState();
    expect(state.contacts.get(hash)).toEqual(contact);
    expect(state.dismissedContactHashes.has(hash)).toBe(false);
    expect(state.history.get(hash)?.last_heard).toBe(50);
  });

  it('saveContact restores a dismissed contact and promotes it immediately', async () => {
    const hash = 'ab'.repeat(16);
    const upsert = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('window', {
      electronAPI: {
        db: { upsertReticulumDestination: upsert },
      },
    });
    useReticulumPeerStore.setState({
      peers: new Map([[hash, { destination_hash: hash, display_name: 'Runr', favorited: true }]]),
      contacts: new Map(),
      history: new Map(),
      dismissedContactHashes: new Set([hash]),
    });

    await useReticulumPeerStore.getState().saveContact(hash, { display_name: 'Runr' });

    expect(useReticulumPeerStore.getState().isContact(hash)).toBe(true);
    expect(useReticulumPeerStore.getState().dismissedContactHashes.has(hash)).toBe(false);
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        destination_hash: hash,
        display_name: 'Runr',
        is_contact: true,
        favorited: true,
      }),
    );
  });

  it('saveContact rolls back an optimistic contact when the DB write fails', async () => {
    const hash = 'cd'.repeat(16);
    const upsert = vi.fn().mockRejectedValue(new Error('db down'));
    vi.stubGlobal('window', {
      electronAPI: {
        db: { upsertReticulumDestination: upsert },
      },
    });
    useReticulumPeerStore.setState({
      peers: new Map(),
      contacts: new Map(),
      history: new Map(),
      dismissedContactHashes: new Set([hash]),
    });

    await expect(useReticulumPeerStore.getState().saveContact(hash)).rejects.toThrow('db down');

    expect(useReticulumPeerStore.getState().isContact(hash)).toBe(false);
    expect(useReticulumPeerStore.getState().dismissedContactHashes.has(hash)).toBe(true);
    // The optimistic peer row must not survive a failed write either.
    expect(useReticulumPeerStore.getState().getPeer(hash)).toBeUndefined();
  });

  it('saveContact failure restores prior peer history fields and keeps concurrent patches', async () => {
    const hash = 'ef'.repeat(16);
    const upsert = vi.fn().mockImplementation(() => {
      // Simulate a rename / route patch landing while the contact write is pending.
      useReticulumPeerStore
        .getState()
        .updatePeer(hash, { custom_display_name: 'Renamed', hops: 5, interface: 'Moved' });
      throw new Error('db down');
    });
    vi.stubGlobal('window', {
      electronAPI: {
        db: { upsertReticulumDestination: upsert },
      },
    });
    const priorContact: ReticulumContact = {
      destination_hash: hash,
      display_name: 'Runr',
      last_heard: 50,
      is_contact: true,
      hops: 2,
    };
    useReticulumPeerStore.setState({
      peers: new Map([[hash, priorContact]]),
      contacts: new Map([[hash, priorContact]]),
      history: new Map(),
      dismissedContactHashes: new Set(),
    });

    await expect(useReticulumPeerStore.getState().saveContact(hash)).rejects.toThrow('db down');

    const peer = useReticulumPeerStore.getState().getPeer(hash) as ReticulumContact | undefined;
    expect(peer?.last_heard).toBe(50);
    expect(peer?.is_contact).toBe(true);
    // The pending route patch wins without inheriting stale hashes.
    expect(peer?.hops).toBe(5);
    expect(peer?.interface).toBe('Moved');
    expect(peer?.path_hash).toBeUndefined();
    // A rename made while the save was pending is not rolled back.
    expect(peer?.custom_display_name).toBe('Renamed');
  });

  it('stampHistoryPeer updates history and reticulumHashForNodeId finds history-only peers', () => {
    const hash = 'bb'.repeat(16);
    useReticulumPeerStore.getState().stampHistoryPeer(hash, {
      last_heard: 123,
      display_name: 'HistPeer',
    });
    expect(useReticulumPeerStore.getState().history.get(hash)?.last_heard).toBe(123);
    expect(useReticulumPeerStore.getState().contacts.has(hash)).toBe(false);
    const nodeId = reticulumHashToNodeId(hash);
    expect(reticulumHashForNodeId(nodeId)).toBe(hash);
  });

  it('getPeer normalizes hash case like isContact', () => {
    useReticulumPeerStore
      .getState()
      .replacePeers([{ destination_hash: 'abc123', display_name: 'Peer A', hops: 2 }]);
    useReticulumPeerStore
      .getState()
      .replaceContacts([{ destination_hash: 'contact1', last_heard: 100, display_name: 'LXMF' }]);

    expect(useReticulumPeerStore.getState().getPeer('ABC123')?.display_name).toBe('Peer A');
    expect(useReticulumPeerStore.getState().getPeer('CONTACT1')?.display_name).toBe('LXMF');
    const contactPeer = useReticulumPeerStore.getState().getPeer('contact1') as
      ReticulumContact | undefined;
    expect(contactPeer?.last_heard).toBe(100);
    expect(useReticulumPeerStore.getState().getPeer('missing')).toBeUndefined();
  });

  it('getPeer overlays live peer route fields onto a saved contact', () => {
    const hash = 'aa'.repeat(16);
    useReticulumPeerStore.setState({
      peers: new Map([
        [
          hash,
          {
            destination_hash: hash,
            hops: 2,
            interface: 'RMAP World',
            path_hash: 'bb'.repeat(16),
            via_hash: 'bb'.repeat(16),
          },
        ],
      ]),
      contacts: new Map([
        [
          hash,
          {
            destination_hash: hash,
            display_name: 'Saved',
            last_heard: 100,
            is_contact: true,
            hops: null,
            interface: null,
          },
        ],
      ]),
      history: new Map(),
    });
    const peer = useReticulumPeerStore.getState().getPeer(hash);
    expect(peer?.display_name).toBe('Saved');
    expect(peer?.hops).toBe(2);
    expect(peer?.interface).toBe('RMAP World');
    expect(peer?.path_hash).toBe('bb'.repeat(16));
  });

  it('getPeer allocates a new object when contact and live route fields differ', () => {
    const hash = 'aa'.repeat(16);
    useReticulumPeerStore.setState({
      peers: new Map([
        [
          hash,
          {
            destination_hash: hash,
            hops: 2,
            interface: 'RMAP World',
            path_hash: 'bb'.repeat(16),
            via_hash: 'bb'.repeat(16),
            last_seen: 1_700_000_000,
          },
        ],
      ]),
      contacts: new Map([
        [
          hash,
          {
            destination_hash: hash,
            display_name: 'Saved',
            last_heard: 100,
            is_contact: true,
            hops: null,
            interface: null,
          },
        ],
      ]),
      history: new Map(),
    });
    const a = useReticulumPeerStore.getState().getPeer(hash);
    const b = useReticulumPeerStore.getState().getPeer(hash);
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    // UI must not use bare Object.is equality on getPeer (React 19 #185).
    expect(a).not.toBe(b);
    expect(a?.display_name).toBe('Saved');
    expect(a?.hops).toBe(2);
    expect(a?.last_seen).toBe(1_700_000_000);
  });

  it('getPeer returns the same Map entry twice for peer-only rows', () => {
    const hash = 'dd'.repeat(16);
    useReticulumPeerStore.setState({
      peers: new Map([
        [
          hash,
          {
            destination_hash: hash,
            display_name: 'LiveOnly',
            hops: 1,
            last_seen: 99,
          },
        ],
      ]),
      contacts: new Map(),
      history: new Map(),
    });
    const a = useReticulumPeerStore.getState().getPeer(hash);
    const b = useReticulumPeerStore.getState().getPeer(hash);
    expect(a).toBe(b);
    expect(a).toBe(useReticulumPeerStore.getState().peers.get(hash));
  });

  it('updatePeer seeds peers from contact-only rows', () => {
    const hash = 'cc'.repeat(16);
    useReticulumPeerStore.setState({
      peers: new Map(),
      contacts: new Map([
        [
          hash,
          {
            destination_hash: hash,
            display_name: 'ContactOnly',
            last_heard: 50,
            is_contact: true,
          },
        ],
      ]),
      history: new Map(),
    });
    useReticulumPeerStore.getState().updatePeer(hash, { hops: 3, interface: 'tcp' });
    expect(useReticulumPeerStore.getState().peers.get(hash)?.hops).toBe(3);
    expect(useReticulumPeerStore.getState().contacts.get(hash)?.hops).toBe(3);
    expect(useReticulumPeerStore.getState().contacts.get(hash)?.interface).toBe('tcp');
  });

  it('peer patches flush route fields onto matching contacts', () => {
    vi.useFakeTimers();
    const hash = 'dd'.repeat(16);
    useReticulumPeerStore.setState({
      peers: new Map(),
      contacts: new Map([
        [
          hash,
          {
            destination_hash: hash,
            display_name: 'Patched',
            last_heard: 1,
            is_contact: true,
          },
        ],
      ]),
      history: new Map(),
      peersRevision: 0,
    });
    applyReticulumPeersUpdatedPatches({
      patches: [
        {
          destination_hash: hash,
          hops: 4,
          interface: 'Aurora',
          path_hash: 'ee'.repeat(16),
          via_hash: 'ee'.repeat(16),
          last_seen: 99,
        },
      ],
    });
    applyReticulumPeerPatchesNow([]);
    expect(useReticulumPeerStore.getState().contacts.get(hash)?.hops).toBe(4);
    expect(useReticulumPeerStore.getState().contacts.get(hash)?.interface).toBe('Aurora');
    expect(useReticulumPeerStore.getState().contacts.get(hash)?.via_hash).toBe('ee'.repeat(16));
    expect(useReticulumPeerStore.getState().getPeer(hash)?.path_hash).toBe('ee'.repeat(16));
    vi.useRealTimers();
  });

  it('applyReticulumPeerActivePathSlot updates contact route from paths result', async () => {
    const { applyReticulumPeerActivePathSlot } = await import('./reticulumPeerStore');
    const hash = 'ff'.repeat(16);
    useReticulumPeerStore.setState({
      peers: new Map(),
      contacts: new Map([
        [
          hash,
          {
            destination_hash: hash,
            display_name: 'SlotPeer',
            last_heard: 1,
            is_contact: true,
          },
        ],
      ]),
      history: new Map(),
    });
    const applied = applyReticulumPeerActivePathSlot(hash, {
      ok: true,
      paths: [
        {
          active: true,
          expired: false,
          hops: 2,
          via_hash: '11'.repeat(16),
          interface: 'RMAP World',
          interface_id: 1,
          medium: 'network',
          timestamp: 1234,
          expires: null,
        },
      ],
    });
    expect(applied).toBe(true);
    expect(useReticulumPeerStore.getState().getPeer(hash)).toMatchObject({
      hops: 2,
      interface: 'RMAP World',
      path_hash: '11'.repeat(16),
      via_hash: '11'.repeat(16),
    });
  });

  it('applyReticulumPeerActivePathSlot preserves last_seen when slot timestamp is null', async () => {
    const { applyReticulumPeerActivePathSlot } = await import('./reticulumPeerStore');
    const hash = 'ee'.repeat(16);
    useReticulumPeerStore.setState({
      peers: new Map(),
      contacts: new Map([
        [
          hash,
          {
            destination_hash: hash,
            display_name: 'KeepSeen',
            last_heard: 1,
            is_contact: true,
            last_seen: 4242,
            hops: 1,
            interface: 'OldIface',
          },
        ],
      ]),
      history: new Map(),
    });
    const applied = applyReticulumPeerActivePathSlot(hash, {
      ok: true,
      paths: [
        {
          active: true,
          expired: false,
          hops: 3,
          via_hash: '22'.repeat(16),
          interface: 'NewIface',
          interface_id: 2,
          medium: 'rf',
          timestamp: null,
          expires: null,
        },
      ],
    });
    expect(applied).toBe(true);
    expect(useReticulumPeerStore.getState().getPeer(hash)).toMatchObject({
      hops: 3,
      interface: 'NewIface',
      path_hash: '22'.repeat(16),
      via_hash: '22'.repeat(16),
      last_seen: 4242,
    });
  });

  it('clearPeers empties peers, contacts, and history', () => {
    useReticulumPeerStore.getState().replacePeers([{ destination_hash: 'aa' }]);
    useReticulumPeerStore.getState().replaceContacts([{ destination_hash: 'bb', last_heard: 1 }]);
    useReticulumPeerStore.getState().stampHistoryPeer('cc'.repeat(16), {
      last_heard: 99,
      display_name: 'Hist',
    });
    useReticulumPeerStore.getState().clearPeers();
    expect(useReticulumPeerStore.getState().peers.size).toBe(0);
    expect(useReticulumPeerStore.getState().contacts.size).toBe(0);
    expect(useReticulumPeerStore.getState().history.size).toBe(0);
  });

  it('clearAllContacts clears sidecar, SQLite contact rows, and store contacts', async () => {
    const proxyDelete = vi.fn().mockResolvedValue({ ok: true, cleared: 3 });
    const clearDb = vi.fn().mockResolvedValue({ changes: 2 });
    const proxyGet = vi.fn((path: string) => {
      if (path === '/api/v1/contacts') return Promise.resolve({ contacts: [] });
      if (path === '/api/v1/peers') {
        return Promise.resolve({
          peers: [
            { destination_hash: 'aabb01', hops: 1 },
            { destination_hash: 'ccdd02', display_name: 'Demoted', last_seen: 9 },
          ],
        });
      }
      return Promise.resolve({});
    });
    vi.stubGlobal('window', {
      electronAPI: {
        reticulum: { proxyDelete, proxyGet },
        db: {
          clearReticulumContactDestinations: clearDb,
          getReticulumDestinations: vi.fn().mockResolvedValue([]),
        },
      },
    });

    useReticulumPeerStore.getState().replacePeers([{ destination_hash: 'aabb01', hops: 1 }]);
    useReticulumPeerStore
      .getState()
      .replaceContacts([{ destination_hash: 'ccdd02', last_heard: 9, display_name: 'Demoted' }]);

    const result = await useReticulumPeerStore.getState().clearAllContacts();

    expect(proxyDelete).toHaveBeenCalledWith('/api/v1/contacts');
    expect(clearDb).toHaveBeenCalled();
    expect(result).toEqual({ clearedSidecar: 3, clearedDb: 2 });
    expect(useReticulumPeerStore.getState().contacts.size).toBe(0);
    expect(useReticulumPeerStore.getState().peers.has('aabb01')).toBe(true);
    expect(useReticulumPeerStore.getState().peers.get('ccdd02')?.display_name).toBe('Demoted');
  });

  it('clearAllContacts leaves contacts in UI when sidecar clear fails', async () => {
    const proxyDelete = vi.fn().mockRejectedValue(new Error('sidecar down'));
    vi.stubGlobal('window', {
      electronAPI: {
        reticulum: { proxyDelete },
        db: { clearReticulumContactDestinations: vi.fn() },
      },
    });
    useReticulumPeerStore
      .getState()
      .replaceContacts([{ destination_hash: 'aabb01', last_heard: 1, display_name: 'Keep' }]);

    await expect(useReticulumPeerStore.getState().clearAllContacts()).rejects.toThrow(
      'sidecar down',
    );
    expect(useReticulumPeerStore.getState().contacts.get('aabb01')?.display_name).toBe('Keep');
    expect(window.electronAPI.db.clearReticulumContactDestinations).not.toHaveBeenCalled();
  });

  it('refreshReticulumPeersFromSidecar coalesces overlapping calls and applies latest', async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let call = 0;
    const proxyGet = vi.fn(async (path: string) => {
      if (path === '/api/v1/contacts') {
        call += 1;
        const n = call;
        if (n === 1) await firstGate;
        return {
          contacts: [
            {
              destination_hash: 'aa',
              last_heard: n === 1 ? 1 : 99,
              display_name: n === 1 ? 'Stale' : 'Fresh',
            },
          ],
        };
      }
      if (path === '/api/v1/peers') {
        return Promise.resolve({ peers: [{ destination_hash: 'aa', hops: 1 }] });
      }
      if (path === '/api/v1/nomadnetwork/nodes') {
        return Promise.resolve({ nodes: [] });
      }
      return Promise.resolve({});
    });
    vi.stubGlobal('window', {
      electronAPI: {
        reticulum: { proxyGet },
        db: { getReticulumDestinations: vi.fn().mockResolvedValue([]) },
      },
    });

    const first = refreshReticulumPeersFromSidecar();
    const second = refreshReticulumPeersFromSidecar();
    expect(second).toBe(first);
    releaseFirst();
    await first;

    expect(useReticulumPeerStore.getState().history.get('aa')?.display_name).toBe('Fresh');
    expect(useReticulumPeerStore.getState().history.get('aa')?.last_heard).toBe(99);
    expect(useReticulumPeerStore.getState().contacts.has('aa')).toBe(false);
  });

  it('soft refresh applies when hop counts change with the same peer membership', async () => {
    let peersCalls = 0;
    const proxyGet = vi.fn((path: string) => {
      if (path === '/api/v1/contacts') return Promise.resolve({ contacts: [] });
      if (path.startsWith('/api/v1/peers')) {
        peersCalls += 1;
        return Promise.resolve({
          peers: [{ destination_hash: 'aa', hops: peersCalls === 1 ? 1 : 4, interface: 'tcp' }],
        });
      }
      if (path === '/api/v1/nomadnetwork/nodes') return Promise.resolve({ nodes: [] });
      return Promise.resolve({});
    });
    vi.stubGlobal('window', {
      electronAPI: {
        reticulum: { proxyGet },
        db: { getReticulumDestinations: vi.fn().mockResolvedValue([]) },
      },
    });

    await refreshReticulumPeersFromSidecar();
    expect(useReticulumPeerStore.getState().peers.get('aa')?.hops).toBe(1);
    await refreshReticulumPeersFromSidecar();
    expect(useReticulumPeerStore.getState().peers.get('aa')?.hops).toBe(4);
  });

  it('refreshReticulumPeersFromSidecar rethrows rate-limit errors after debug log', async () => {
    const proxyGet = vi.fn().mockRejectedValue(new Error('reticulum:proxy: rate limit exceeded'));
    vi.stubGlobal('window', {
      electronAPI: {
        reticulum: { proxyGet },
        db: { getReticulumDestinations: vi.fn().mockResolvedValue([]) },
      },
    });
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    await expect(refreshReticulumPeersFromSidecar()).rejects.toThrow('rate limit exceeded');
    expect(debug).toHaveBeenCalled();
    debug.mockRestore();
  });

  it('refreshReticulumPeersFromSidecar skips only on shared backoff (not lxmfRecent)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const proxyGet = vi.fn((path: string) => {
      if (path.startsWith('/api/v1/peers')) return Promise.resolve({ peers: [] });
      if (path === '/api/v1/contacts') return Promise.resolve({ contacts: [] });
      if (path === '/api/v1/nomadnetwork/nodes') return Promise.resolve({ nodes: [] });
      return Promise.resolve({});
    });
    vi.stubGlobal('window', {
      electronAPI: {
        reticulum: { proxyGet },
        db: { getReticulumDestinations: vi.fn().mockResolvedValue([]) },
      },
    });

    noteReticulumProxyRateLimitHit('lxmfRecent');
    await refreshReticulumPeersFromSidecar();
    expect(proxyGet).toHaveBeenCalled();

    proxyGet.mockClear();
    resetReticulumProxyRateLimitBackoffForTests();
    noteReticulumProxyRateLimitHit('shared');
    await refreshReticulumPeersFromSidecar({ forceRefresh: true });
    expect(proxyGet).not.toHaveBeenCalled();
  });

  it('refreshReticulumPeersFromSidecar OR-accumulates forceRefresh across coalesced callers', async () => {
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const peersPaths: string[] = [];
    const proxyGet = vi.fn(async (path: string) => {
      if (path.startsWith('/api/v1/peers')) {
        peersPaths.push(path);
        if (peersPaths.length === 1) await firstGate;
        return { peers: [{ destination_hash: 'aa', hops: peersPaths.length }] };
      }
      if (path === '/api/v1/contacts') return { contacts: [] };
      if (path === '/api/v1/nomadnetwork/nodes') return { nodes: [] };
      return {};
    });
    vi.stubGlobal('window', {
      electronAPI: {
        reticulum: { proxyGet },
        db: { getReticulumDestinations: vi.fn().mockResolvedValue([]) },
      },
    });

    const soft = refreshReticulumPeersFromSidecar();
    const forced = refreshReticulumPeersFromSidecar({ forceRefresh: true });
    expect(forced).toBe(soft);
    releaseFirst();
    await soft;

    expect(peersPaths[0]).toBe('/api/v1/peers');
    expect(peersPaths).toContain('/api/v1/peers?refresh=1');
    expect(useReticulumPeerStore.getState().peers.get('aa')?.hops).toBe(2);
  });

  it('toggleFavorite rolls back when SQLite upsert fails', async () => {
    const upsert = vi.fn().mockRejectedValue(new Error('db down'));
    vi.stubGlobal('window', {
      electronAPI: {
        db: { upsertReticulumDestination: upsert },
      },
    });

    useReticulumPeerStore
      .getState()
      .replacePeers([{ destination_hash: 'deadbeef', display_name: 'Test', favorited: false }]);

    await expect(useReticulumPeerStore.getState().toggleFavorite('deadbeef', true)).rejects.toThrow(
      'db down',
    );
    expect(useReticulumPeerStore.getState().peers.get('deadbeef')?.favorited).toBe(false);
  });

  it('refreshReticulumPeersFromSidecar loads sidecar and db rows', async () => {
    const getReticulumDestinations = vi.fn().mockResolvedValue([
      {
        destination_hash: 'aa',
        icon_name: 'star',
        icon_color: '#0f0',
        last_heard: 5,
      },
    ]);
    vi.stubGlobal('window', {
      electronAPI: {
        reticulum: {
          proxyGet: vi.fn((path: string) => {
            if (path === '/api/v1/contacts') {
              return Promise.resolve({ contacts: [{ destination_hash: 'aa', last_heard: 5 }] });
            }
            if (path === '/api/v1/peers') {
              return Promise.resolve({
                peers: [
                  { destination_hash: 'aa', hops: 1 },
                  { destination_hash: 'bb', hops: 3, interface: 'tcp' },
                ],
              });
            }
            if (path === '/api/v1/nomadnetwork/nodes') {
              return Promise.resolve({ nodes: [] });
            }
            return Promise.resolve({});
          }),
        },
        db: {
          getReticulumDestinations,
        },
      },
    });

    const contacts = await refreshReticulumPeersFromSidecar();

    // Wire /contacts without SQLite is_contact → History only.
    expect(contacts).toHaveLength(0);
    expect(getReticulumDestinations).toHaveBeenCalledTimes(1);
    expect(useReticulumPeerStore.getState().peers.get('bb')?.hops).toBe(3);
    expect(useReticulumPeerStore.getState().contacts.has('aa')).toBe(false);
    expect(useReticulumPeerStore.getState().history.get('aa')?.last_heard).toBe(5);
    expect(useReticulumPeerStore.getState().peerAppearanceByHash.get('aa')).toEqual({
      icon_name: 'star',
      icon_color: '#0f0',
    });
  });

  const stubRefreshWindow = (): void => {
    vi.stubGlobal('window', {
      electronAPI: {
        reticulum: {
          proxyGet: vi.fn((path: string) => {
            if (path === '/api/v1/contacts') return Promise.resolve({ contacts: [] });
            if (path === '/api/v1/peers' || path.startsWith('/api/v1/peers?')) {
              return Promise.resolve({ peers: [{ destination_hash: 'bb', hops: 3 }] });
            }
            if (path === '/api/v1/nomadnetwork/nodes') return Promise.resolve({ nodes: [] });
            return Promise.resolve({});
          }),
        },
        db: { getReticulumDestinations: vi.fn().mockResolvedValue([]) },
      },
    });
  };

  it('does not log a full-refresh debug line when refresh completes under 2s', async () => {
    stubRefreshWindow();
    // started and elapsed both read the same clock value → elapsed 0ms.
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});

    await refreshReticulumPeersFromSidecar({ forceRefresh: true });

    expect(useReticulumPeerStore.getState().peers.get('bb')?.hops).toBe(3);
    expect(debugSpy.mock.calls.filter((c) => String(c[0]).includes('full refresh'))).toHaveLength(
      0,
    );
    debugSpy.mockRestore();
  });

  it('logs a full-refresh debug line when refresh exceeds the 2s threshold', async () => {
    stubRefreshWindow();
    // First now() call seeds `started` at 0; all later calls (incl. elapsed calc) → 5000ms.
    vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValue(5000);
    const debugSpy = vi.spyOn(console, 'debug').mockImplementation(() => {});

    await refreshReticulumPeersFromSidecar({ forceRefresh: true });

    expect(useReticulumPeerStore.getState().peers.get('bb')?.hops).toBe(3);
    const fullRefreshLogs = debugSpy.mock.calls.filter((c) =>
      String(c[0]).includes('full refresh'),
    );
    expect(fullRefreshLogs).toHaveLength(1);
    expect(String(fullRefreshLogs[0][0])).toContain('5000ms');
    debugSpy.mockRestore();
  });

  it('applyReticulumAnnounceReceivedOptimistic inserts a peer before path-table refresh', () => {
    applyReticulumAnnounceReceivedOptimistic({
      destination_hash: 'AaBbCcDdEeFf00112233445566778899',
      display_name: 'Hub Peer',
      hops: 1,
    });
    applyReticulumPeerPatchesNow([]);
    const peer = useReticulumPeerStore.getState().peers.get('aabbccddeeff00112233445566778899');
    expect(peer?.display_name).toBe('Hub Peer');
    expect(peer?.hops).toBe(1);
    expect(peer?.last_seen).toEqual(expect.any(Number));
  });

  it('normalizes timestamp units before capping the peer table', () => {
    const nowSec = 1_700_000_000;
    const peers = new Map([
      ['recent', { destination_hash: 'recent', last_seen: nowSec }],
      // Older than `recent`, but in milliseconds: must not win the cap.
      ['old-ms', { destination_hash: 'old-ms', last_seen: (nowSec - 1_000) * 1_000 }],
      ['older', { destination_hash: 'older', last_seen: nowSec - 2_000 }],
    ]);
    const { peers: capped } = capReticulumPeerMaps(peers, new Map(), new Map(), 1);
    expect([...capped.keys()]).toEqual(['recent']);
  });

  it('preserves a stored announce emission time when a refresh omits last_seen', () => {
    const prior = new Map([
      [
        'aabbccddeeff00112233445566778899',
        {
          destination_hash: 'aabbccddeeff00112233445566778899',
          last_seen: 1_700_000_123,
          interface: 'old',
        },
      ],
    ]);
    const merged = mergeReticulumPeerMaps(
      [
        {
          destination_hash: 'AaBbCcDdEeFf00112233445566778899',
          interface: 'new',
        },
      ],
      [],
      [],
      new Set(),
      prior,
    );
    const peer = merged.peers.get('aabbccddeeff00112233445566778899');
    expect(peer?.last_seen).toBe(1_700_000_123);
    expect(peer?.interface).toBe('new');
  });

  it('keeps a newer announce emission time after an older probe', async () => {
    const { applyReticulumPeerActivePathSlot } = await import('./reticulumPeerStore');
    const hash = 'ccddeeff00112233445566778899aabb';
    applyReticulumPeerActivePathSlot(hash, {
      ok: true,
      paths: [
        {
          active: true,
          hops: 2,
          via_hash: 'aabbccddeeff00112233445566778899',
          interface: 'tcp',
          interface_id: 1,
          medium: 'network',
          timestamp: 1_700_000_000,
          expires: 1_700_010_000,
          expired: false,
        },
      ],
    });
    applyReticulumAnnounceReceivedOptimistic({
      destination_hash: hash,
      emitted: 1_700_000_500,
    });
    applyReticulumPeerPatchesNow([]);
    expect(useReticulumPeerStore.getState().peers.get(hash)?.last_seen).toBe(1_700_000_500);
  });

  it('applyReticulumAnnounceReceivedOptimistic uses the announced emission time', () => {
    applyReticulumAnnounceReceivedOptimistic({
      destination_hash: 'A1B2C3D4E5F60718293A4B5C6D7E8F90',
      emitted: 1_700_000_123,
    });
    applyReticulumPeerPatchesNow([]);
    const peer = useReticulumPeerStore.getState().peers.get('a1b2c3d4e5f60718293a4b5c6d7e8f90');
    // Cached path-response announces must not look freshly heard.
    expect(peer?.last_seen).toBe(1_700_000_123);
  });

  it('applyReticulumAnnounceReceivedOptimistic accepts nameless announces', () => {
    applyReticulumAnnounceReceivedOptimistic({
      destination_hash: '11223344556677889900aabbccddeeff',
    });
    applyReticulumPeerPatchesNow([]);
    const peer = useReticulumPeerStore.getState().peers.get('11223344556677889900aabbccddeeff');
    expect(peer).toBeDefined();
    expect(peer?.display_name).toBeNull();
  });

  it('applyReticulumAnnounceReceivedOptimistic applies batched announces array', () => {
    applyReticulumAnnounceReceivedOptimistic({
      announces: [
        {
          destination_hash: 'AaBbCcDdEeFf00112233445566778899',
          display_name: 'Batch A',
          hops: 1,
        },
        {
          destination_hash: '11223344556677889900aabbccddeeff',
          display_name: 'Batch B',
          hops: 2,
        },
      ],
    });
    applyReticulumPeerPatchesNow([]);
    expect(
      useReticulumPeerStore.getState().peers.get('aabbccddeeff00112233445566778899')?.display_name,
    ).toBe('Batch A');
    expect(
      useReticulumPeerStore.getState().peers.get('11223344556677889900aabbccddeeff')?.display_name,
    ).toBe('Batch B');
  });

  it('refresh preserves announce alias when path-table peer omits display_name', async () => {
    const hash = 'aabbccddeeff00112233445566778899';
    applyReticulumAnnounceReceivedOptimistic({
      destination_hash: hash,
      display_name: 'Hub Peer',
      hops: 1,
    });
    applyReticulumPeerPatchesNow([]);
    vi.stubGlobal('window', {
      electronAPI: {
        reticulum: {
          proxyGet: vi.fn((path: string) => {
            if (path === '/api/v1/contacts') return Promise.resolve({ contacts: [] });
            if (path === '/api/v1/peers') {
              return Promise.resolve({
                peers: [{ destination_hash: hash, hops: 1, interface: 'RNS Testnet' }],
              });
            }
            if (path === '/api/v1/nomadnetwork/nodes') return Promise.resolve({ nodes: [] });
            return Promise.resolve({});
          }),
        },
        db: { getReticulumDestinations: vi.fn().mockResolvedValue([]) },
      },
    });

    await refreshReticulumPeersFromSidecar();

    const peer = useReticulumPeerStore.getState().peers.get(hash);
    expect(peer?.display_name).toBe('Hub Peer');
    expect(peer?.interface).toBe('RNS Testnet');
  });

  it('refresh prefers wire display_name over stale optimistic announce alias', async () => {
    const hash = '11223344556677889900aabbccddeeff';
    applyReticulumAnnounceReceivedOptimistic({
      destination_hash: hash,
      display_name: 'Stale Alias',
      hops: 1,
    });
    vi.stubGlobal('window', {
      electronAPI: {
        reticulum: {
          proxyGet: vi.fn((path: string) => {
            if (path === '/api/v1/contacts') return Promise.resolve({ contacts: [] });
            if (path === '/api/v1/peers') {
              return Promise.resolve({
                peers: [
                  {
                    destination_hash: hash,
                    hops: 2,
                    interface: 'tcp',
                    display_name: 'Wire Name',
                  },
                ],
              });
            }
            if (path === '/api/v1/nomadnetwork/nodes') return Promise.resolve({ nodes: [] });
            return Promise.resolve({});
          }),
        },
        db: { getReticulumDestinations: vi.fn().mockResolvedValue([]) },
      },
    });

    await refreshReticulumPeersFromSidecar();

    const peer = useReticulumPeerStore.getState().peers.get(hash);
    expect(peer?.display_name).toBe('Wire Name');
    expect(peer?.hops).toBe(2);
  });

  it('refresh after path keeps announce alias + in-memory icon when contact wire is nameless', async () => {
    const hash = 'aabbccddeeff00112233445566778899';
    applyReticulumAnnounceReceivedOptimistic({
      destination_hash: hash,
      display_name: 'Hub Peer',
      hops: 1,
    });
    applyReticulumPeerPatchesNow([]);
    useReticulumPeerStore.getState().patchPeerAppearance(hash, {
      icon_name: 'star',
      icon_color: 'amber',
    });

    vi.stubGlobal('window', {
      electronAPI: {
        reticulum: {
          proxyGet: vi.fn((path: string) => {
            if (path === '/api/v1/contacts') {
              return Promise.resolve({
                contacts: [{ destination_hash: hash, last_heard: 42, display_name: null }],
              });
            }
            if (path === '/api/v1/peers') {
              return Promise.resolve({
                peers: [{ destination_hash: hash, hops: 2, interface: 'RNS Testnet' }],
              });
            }
            if (path === '/api/v1/nomadnetwork/nodes') return Promise.resolve({ nodes: [] });
            return Promise.resolve({});
          }),
        },
        db: { getReticulumDestinations: vi.fn().mockResolvedValue([]) },
      },
    });

    await refreshReticulumPeersFromSidecar();

    const hist = useReticulumPeerStore.getState().history.get(hash);
    expect(useReticulumPeerStore.getState().getDisplayName(hist!)).toBe('Hub Peer');
    expect(hist?.hops).toBe(2);
    expect(useReticulumPeerStore.getState().contacts.has(hash)).toBe(false);
    expect(useReticulumPeerStore.getState().peerAppearanceByHash.get(hash)).toEqual({
      icon_name: 'star',
      icon_color: 'amber',
    });
  });
});

describe('reticulumContactToNodeRecordPreservingLabel', () => {
  it('keeps prior longName when contact label collapses to hash prefix', () => {
    const hash = 'aabbccddeeff00112233445566778899';
    const record = reticulumContactToNodeRecordPreservingLabel(
      { destination_hash: hash, display_name: null, last_heard: 1 },
      { nodeId: 1, longName: 'Prior Name', shortName: 'Prio' },
    );
    expect(record.longName).toBe('Prior Name');
    expect(record.shortName).toBe('Prio');
  });

  it('adopts a new real wire name', () => {
    const hash = 'aabbccddeeff00112233445566778899';
    const record = reticulumContactToNodeRecordPreservingLabel(
      { destination_hash: hash, display_name: 'Fresh', last_heard: 1 },
      { nodeId: 1, longName: 'Prior Name' },
    );
    expect(record.longName).toBe('Fresh');
  });
});

describe('mergePeerAppearancesFromDb', () => {
  it('keeps prior icons when DB row is missing appearance', () => {
    const fromDb = new Map();
    const prior = new Map([['aa'.repeat(16), { icon_name: 'heart', icon_color: 'cyan' }]]);
    const merged = mergePeerAppearancesFromDb(fromDb, prior);
    expect(merged.get('aa'.repeat(16))).toEqual({ icon_name: 'heart', icon_color: 'cyan' });
  });

  it('prefers DB appearance when present', () => {
    const hash = 'bb'.repeat(16);
    const fromDb = new Map([[hash, { icon_name: 'star', icon_color: 'green' }]]);
    const prior = new Map([[hash, { icon_name: 'heart', icon_color: 'cyan' }]]);
    expect(mergePeerAppearancesFromDb(fromDb, prior).get(hash)).toEqual({
      icon_name: 'star',
      icon_color: 'green',
    });
  });
});

describe('reticulumSelfIdentityToNodeRecord', () => {
  it('uses identity display name for self node labels', async () => {
    const { reticulumSelfIdentityToNodeRecord } = await import('./reticulumPeerStore');
    const { reticulumHashToNodeId } = await import('@/renderer/lib/reticulum/destHash');
    const hash = 'f8b4e04e1234567890abcdef';
    const record = reticulumSelfIdentityToNodeRecord(hash, 'NV0N');
    expect(record.longName).toBe('NV0N');
    expect(record.shortName).toBe('NV0N');
    expect(record.nodeId).toBe(reticulumHashToNodeId(hash));
  });

  it('falls back to hash prefix when display name is missing', async () => {
    const { reticulumSelfIdentityToNodeRecord } = await import('./reticulumPeerStore');
    const record = reticulumSelfIdentityToNodeRecord('f8b4e04e1234567890abcdef', null);
    expect(record.longName).toBe('f8b4e04e1234');
    expect(record.shortName).toBe('f8b4');
  });
});

describe('clearPeers and incremental patch preservation (RET-25 & RET-26)', () => {
  beforeEach(() => {
    resetReticulumPeerPatchBufferForTests();
    resetReticulumPeerRefreshSingleFlightForTests();
    useReticulumPeerStore.getState().clearPeers();
  });

  it('clearPeers resets snapshot fingerprint so identical reconnect snapshot repopulates, and cancels pending patch timer', async () => {
    vi.useFakeTimers();
    const hash = 'ab'.repeat(16);
    vi.stubGlobal('window', {
      electronAPI: {
        reticulum: {
          proxyGet: vi.fn((path: string) => {
            if (path === '/api/v1/contacts') return Promise.resolve({ contacts: [] });
            if (path === '/api/v1/peers' || path.startsWith('/api/v1/peers?')) {
              return Promise.resolve({
                peers: [{ destination_hash: hash, display_name: 'Alice', hops: 2, last_seen: 100 }],
              });
            }
            if (path === '/api/v1/nomadnetwork/nodes') return Promise.resolve({ nodes: [] });
            return Promise.resolve({});
          }),
        },
        db: {
          getReticulumDestinations: vi.fn().mockResolvedValue([]),
        },
      },
    });

    try {
      await refreshReticulumPeersFromSidecar({ forceRefresh: true });
      expect(useReticulumPeerStore.getState().peers.get(hash)?.display_name).toBe('Alice');

      // Buffer a pending incremental patch right before disconnect clears peers.
      applyReticulumAnnounceReceivedOptimistic({
        destination_hash: 'cd'.repeat(16),
        display_name: 'Pending',
        hops: 1,
      });
      useReticulumPeerStore.getState().clearPeers();
      expect(useReticulumPeerStore.getState().peers.size).toBe(0);

      // Pending patch timer must have been cancelled so disconnected store stays empty.
      vi.advanceTimersByTime(100);
      expect(useReticulumPeerStore.getState().peers.size).toBe(0);

      // Soft reconnect refresh with the exact same snapshot must repopulate (fingerprint was reset).
      await refreshReticulumPeersFromSidecar({ forceRefresh: false });
      expect(useReticulumPeerStore.getState().peers.get(hash)?.display_name).toBe('Alice');
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });

  it('incremental peers_updated and nameless announce patches preserve known display_name and route fields', () => {
    const hash = '12'.repeat(16);
    const via = '34'.repeat(16);
    useReticulumPeerStore.getState().replacePeers([
      {
        destination_hash: hash,
        display_name: 'Alice',
        hops: 2,
        interface: 'RNode',
        via_hash: via,
        path_hash: via,
        last_seen: 100,
      },
    ]);

    // Hash-only added patch carries null display_name/hops/interface/via_hash/path_hash.
    applyReticulumPeersUpdatedPatches({ added: [hash] });
    applyReticulumPeerPatchesNow([]);
    let peer = useReticulumPeerStore.getState().peers.get(hash);
    expect(peer?.display_name).toBe('Alice');
    expect(peer?.hops).toBe(2);
    expect(peer?.interface).toBe('RNode');
    expect(peer?.via_hash).toBe(via);
    expect(peer?.path_hash).toBe(via);

    // Same-interface probe patch updates hops without wiping display_name/via_hash/path_hash.
    applyReticulumPeersUpdatedPatches({
      hash,
      hops: 1,
      interface: 'RNode',
      last_seen: 200,
    });
    applyReticulumPeerPatchesNow([]);
    peer = useReticulumPeerStore.getState().peers.get(hash);
    expect(peer?.display_name).toBe('Alice');
    expect(peer?.hops).toBe(1);
    expect(peer?.interface).toBe('RNode');
    expect(peer?.via_hash).toBe(via);
    expect(peer?.path_hash).toBe(via);

    // Nameless announce.received must not wipe display_name or existing route fields.
    applyReticulumAnnounceReceivedOptimistic({
      destination_hash: hash,
      last_seen: 300,
    });
    applyReticulumPeerPatchesNow([]);
    peer = useReticulumPeerStore.getState().peers.get(hash);
    expect(peer?.display_name).toBe('Alice');
    expect(peer?.hops).toBe(1);
    expect(peer?.interface).toBe('RNode');
    expect(peer?.via_hash).toBe(via);
    expect(peer?.path_hash).toBe(via);
  });

  it('preserves route clearing across ordered buffered interface transitions without resurrecting stale via_hash', () => {
    const hash = '56'.repeat(16);
    const viaX = '78'.repeat(16);
    const viaY = '9a'.repeat(16);
    useReticulumPeerStore.getState().replacePeers([
      {
        destination_hash: hash,
        display_name: 'RoutePeer',
        hops: 2,
        interface: 'IfaceA',
        via_hash: viaX,
        path_hash: viaX,
        last_seen: 100,
      },
    ]);

    // Buffer IfaceB/viaY followed by IfaceA/null in the same flush batch:
    // applying in order must leave via_hash/path_hash cleared (not resurrect viaX).
    applyReticulumPeersUpdatedPatches({
      patches: [
        {
          destination_hash: hash,
          hops: 3,
          interface: 'IfaceB',
          via_hash: viaY,
          path_hash: viaY,
          last_seen: 110,
        },
        {
          destination_hash: hash,
          hops: 1,
          interface: 'IfaceA',
          via_hash: null,
          path_hash: null,
          last_seen: 120,
        },
      ],
    });
    applyReticulumPeerPatchesNow([]);

    const peer = useReticulumPeerStore.getState().peers.get(hash);
    expect(peer?.interface).toBe('IfaceA');
    expect(peer?.hops).toBe(1);
    expect(peer?.via_hash).toBeNull();
    expect(peer?.path_hash).toBeNull();
  });

  it('preserves route clearing even when per-hash pending queue compacts past its cap', () => {
    const hash = 'cd'.repeat(16);
    const viaP = '12'.repeat(16);
    const viaR = '34'.repeat(16);
    useReticulumPeerStore.getState().replacePeers([
      {
        destination_hash: hash,
        hops: 2,
        interface: 'IfaceA',
        via_hash: viaP,
        path_hash: viaP,
        last_seen: 100,
      },
    ]);

    // Queue 9 alternating interface patches (> MAX_PENDING_PEER_PATCHES_PER_HASH = 8) so compaction
    // folds the first two entries (IfaceB/viaR -> IfaceA/null) before flushing against stored IfaceA/viaP.
    applyReticulumPeersUpdatedPatches({
      patches: [
        {
          destination_hash: hash,
          hops: 3,
          interface: 'IfaceB',
          via_hash: viaR,
          path_hash: viaR,
          last_seen: 110,
        },
        {
          destination_hash: hash,
          hops: 1,
          interface: 'IfaceA',
          via_hash: null,
          path_hash: null,
          last_seen: 120,
        },
        {
          destination_hash: hash,
          hops: 1,
          interface: null,
          via_hash: null,
          path_hash: null,
          last_seen: 121,
        },
        {
          destination_hash: hash,
          hops: 1,
          interface: 'IfaceA',
          via_hash: null,
          path_hash: null,
          last_seen: 122,
        },
        {
          destination_hash: hash,
          hops: 1,
          interface: null,
          via_hash: null,
          path_hash: null,
          last_seen: 123,
        },
        {
          destination_hash: hash,
          hops: 1,
          interface: 'IfaceA',
          via_hash: null,
          path_hash: null,
          last_seen: 124,
        },
        {
          destination_hash: hash,
          hops: 1,
          interface: null,
          via_hash: null,
          path_hash: null,
          last_seen: 125,
        },
        {
          destination_hash: hash,
          hops: 1,
          interface: 'IfaceA',
          via_hash: null,
          path_hash: null,
          last_seen: 126,
        },
        {
          destination_hash: hash,
          hops: 1,
          interface: null,
          via_hash: null,
          path_hash: null,
          last_seen: 127,
        },
      ],
    });
    applyReticulumPeerPatchesNow([]);

    const peer = useReticulumPeerStore.getState().peers.get(hash);
    expect(peer?.interface).toBe('IfaceA');
    expect(peer?.via_hash).toBeNull();
    expect(peer?.path_hash).toBeNull();

    // Hash-only patches without an interface transition must still preserve a stored route.
    useReticulumPeerStore.getState().replacePeers([
      {
        destination_hash: hash,
        hops: 2,
        interface: 'IfaceA',
        via_hash: viaP,
        path_hash: viaP,
        last_seen: 200,
      },
    ]);
    applyReticulumPeersUpdatedPatches({
      patches: Array.from({ length: 10 }, (_, idx) => ({
        destination_hash: hash,
        hops: 2,
        interface: null,
        via_hash: null,
        path_hash: null,
        last_seen: 201 + idx,
      })),
    });
    applyReticulumPeerPatchesNow([]);
    const untouched = useReticulumPeerStore.getState().peers.get(hash);
    expect(untouched?.interface).toBe('IfaceA');
    expect(untouched?.via_hash).toBe(viaP);
    expect(untouched?.path_hash).toBe(viaP);
  });

  it('clearPeers invalidates an in-flight soft refresh so stale snapshot cannot repopulate the cleared store', async () => {
    const hash = 'bc'.repeat(16);
    let resolveDb!: (rows: unknown[]) => void;
    vi.stubGlobal('window', {
      electronAPI: {
        reticulum: {
          proxyGet: vi.fn((path: string) => {
            if (path === '/api/v1/contacts') return Promise.resolve({ contacts: [] });
            if (path.startsWith('/api/v1/peers')) {
              return Promise.resolve({
                peers: [{ destination_hash: hash, display_name: 'StalePeer', hops: 1 }],
              });
            }
            return Promise.resolve({ nodes: [] });
          }),
        },
        db: {
          getReticulumDestinations: vi.fn(
            () =>
              new Promise<unknown[]>((resolve) => {
                resolveDb = resolve;
              }),
          ),
        },
      },
    });
    try {
      const refreshPromise = refreshReticulumPeersFromSidecar({ forceRefresh: false });
      await Promise.resolve();
      // Disconnect calls clearPeers while refresh is still awaiting DB.
      useReticulumPeerStore.getState().clearPeers();
      resolveDb([]);
      await refreshPromise;

      expect(useReticulumPeerStore.getState().peers.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
