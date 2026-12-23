import { describe, expect, it, vi } from 'vitest';

import { useMeshBeaconStore } from '@/renderer/stores/meshBeaconStore';

import {
  filterGlobalMessageSearchHits,
  findMessageIndexForFocus,
  type GlobalMessageSearchHit,
  isHiddenMeshBeaconSearchHit,
  normalizeMeshcomSearchRow,
  normalizeMeshcoreSearchRow,
  normalizeMeshtasticSearchRow,
  normalizeReticulumSearchRow,
  runGlobalMessageSearch,
  withFocusRowLoaded,
} from './globalMessageSearch';
import {
  chatMessageFromSearchHit,
  isGlobalMessageSearchShortcut,
} from './globalMessageSearchChatRow';
import { callsignToNodeId } from './meshcom/meshcomCallsign';
import { reticulumHashToNodeId } from './reticulum/destHash';
import { REGISTERED_MESH_PROTOCOLS } from './types';

describe('normalize*SearchRow', () => {
  it('maps Meshtastic channel vs DM', () => {
    const ch = normalizeMeshtasticSearchRow({
      id: 1,
      sender_id: 10,
      sender_name: 'A',
      payload: 'hi',
      channel: 2,
      timestamp: 100,
      to_node: null,
    });
    expect(ch.channel).toBe(2);
    expect(ch.dmPeer).toBeNull();

    const dm = normalizeMeshtasticSearchRow({
      id: 2,
      sender_id: 10,
      payload: 'dm',
      channel: 0,
      timestamp: 101,
      to_node: 99,
    });
    expect(dm.channel).toBeNull();
    expect(dm.dmPeer).toBe(10);
  });

  it('uses to_node as Meshtastic DM peer only for own outbound rows', () => {
    const own = new Set([10]);
    const outbound = normalizeMeshtasticSearchRow(
      { id: 2, sender_id: 10, payload: 'dm', channel: 0, timestamp: 101, to_node: 99 },
      own,
    );
    expect(outbound.dmPeer).toBe(99);

    const inbound = normalizeMeshtasticSearchRow(
      { id: 3, sender_id: 55, payload: 'hi', channel: 0, timestamp: 102, to_node: 10 },
      own,
    );
    expect(inbound.dmPeer).toBe(55);
    expect(inbound.toNode).toBe(10);
    expect(
      filterGlobalMessageSearchHits([inbound], { protocol: 'all', conversation: 'dm:55' }),
    ).toEqual([inbound]);
  });

  it('maps MeshCore channel_idx -1 as DM', () => {
    const hit = normalizeMeshcoreSearchRow({
      id: 3,
      sender_id: 1,
      payload: 'x',
      channel_idx: -1,
      timestamp: 1,
      to_node: 42,
    });
    expect(hit.protocol).toBe('meshcore');
    expect(hit.channel).toBeNull();
    expect(hit.dmPeer).toBe(1);
  });

  it('uses to_node as MeshCore DM peer only for own outbound rows', () => {
    const own = new Set([1]);
    expect(
      normalizeMeshcoreSearchRow(
        { id: 3, sender_id: 1, payload: 'x', channel_idx: -1, timestamp: 1, to_node: 42 },
        own,
      ).dmPeer,
    ).toBe(42);
    expect(
      normalizeMeshcoreSearchRow(
        { id: 4, sender_id: 42, payload: 'y', channel_idx: -1, timestamp: 2, to_node: 1 },
        own,
      ).dmPeer,
    ).toBe(42);
  });

  it('maps Reticulum hashes', () => {
    const hit = normalizeReticulumSearchRow({
      id: 4,
      sender_id: 'aabbccddeeff00112233445566778899',
      sender_name: 'Peer',
      payload: 'voice',
      timestamp: 9,
      to_hash: '11223344556677889900aabbccddeeff',
      message_hash: 'deadbeef',
    });
    expect(hit.protocol).toBe('reticulum');
    expect(hit.reticulumPeerHash).toBe('aabbccddeeff00112233445566778899');
    expect(hit.reticulumSenderHash).toBe('aabbccddeeff00112233445566778899');
    expect(hit.reticulumMessageHash).toBe('deadbeef');
  });

  it('uses to_hash as Reticulum peer only for own outbound rows', () => {
    const own = new Set(['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa']);
    const outbound = normalizeReticulumSearchRow(
      {
        id: 5,
        sender_id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        to_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        payload: 'out',
        timestamp: 1,
      },
      own,
    );
    expect(outbound.reticulumPeerHash).toBe('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
    expect(outbound.reticulumSenderHash).toBe('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    expect(
      filterGlobalMessageSearchHits([outbound], {
        protocol: 'reticulum',
        direction: 'outbound',
        ownReticulumHashes: own,
      }),
    ).toEqual([outbound]);
  });

  it('maps MeshCom ALL, group, and DM rows with own callsign direction resolution', () => {
    const ownId = callsignToNodeId('KD0ABC-1');
    const peerId = callsignToNodeId('OE1XYZ-2');
    const own = new Set([ownId]);

    const allRow = normalizeMeshcomSearchRow(
      { id: 10, from_call: 'OE1XYZ-2', to_call_or_group: '*', text: 'hello all', timestamp: 100 },
      own,
    );
    expect(allRow.protocol).toBe('meshcom');
    expect(allRow.channel).toBe(0);
    expect(allRow.dmPeer).toBeNull();

    const grpRow = normalizeMeshcomSearchRow(
      {
        id: 11,
        from_call: 'OE1XYZ-2',
        to_call_or_group: '42',
        channel_idx: 42,
        text: 'group ping',
        timestamp: 200,
      },
      own,
    );
    expect(grpRow.channel).toBe(42);
    expect(grpRow.dmPeer).toBeNull();

    const outboundDm = normalizeMeshcomSearchRow(
      {
        id: 12,
        from_call: 'KD0ABC-1',
        to_call_or_group: 'OE1XYZ-2',
        channel_idx: -1,
        text: 'direct out',
        timestamp: 300,
      },
      own,
    );
    expect(outboundDm.channel).toBeNull();
    expect(outboundDm.dmPeer).toBe(peerId);
    expect(outboundDm.toNode).toBe(peerId);

    const inboundDm = normalizeMeshcomSearchRow(
      {
        id: 13,
        from_call: 'OE1XYZ-2',
        to_call_or_group: 'KD0ABC-1',
        channel_idx: -1,
        text: 'direct in',
        timestamp: 400,
      },
      own,
    );
    expect(inboundDm.channel).toBeNull();
    expect(inboundDm.dmPeer).toBe(peerId);
    expect(inboundDm.toNode).toBe(ownId);
  });
});

describe('search hit arrival time', () => {
  it.each([
    ['meshtastic', normalizeMeshtasticSearchRow({ id: 1, timestamp: 10, received_at: 90 })],
    ['meshcore', normalizeMeshcoreSearchRow({ id: 1, timestamp: 10, received_at: 90 })],
    ['reticulum', normalizeReticulumSearchRow({ id: 1, timestamp: 10, received_at: 90 })],
  ])('keeps a saved %s arrival time beside the stamp', (_protocol, hit) => {
    expect(hit.timestamp).toBe(10);
    expect(hit.receivedAt).toBe(90);
    expect(chatMessageFromSearchHit(hit)).toMatchObject({ timestamp: 10, receivedAt: 90 });
  });

  it('leaves the arrival time out for a row saved without one', () => {
    expect(
      normalizeMeshtasticSearchRow({ id: 1, timestamp: 10, received_at: null }),
    ).not.toHaveProperty('receivedAt');
  });
});

describe('search hit focus', () => {
  it('leaves a missing sender name empty', () => {
    expect(normalizeMeshtasticSearchRow({ id: 1, payload: 'hi', timestamp: 1 }).senderName).toBe(
      '',
    );
  });

  it('loads a missing hit into the open thread and keeps an existing row', () => {
    const hit: GlobalMessageSearchHit = {
      protocol: 'meshtastic',
      dbId: 9,
      timestamp: 50,
      senderId: 3,
      senderName: 'Ada',
      payload: 'stored payload that is longer than the dialog query',
      channel: 1,
      dmPeer: null,
      reticulumPeerHash: null,
      reticulumMessageHash: null,
      packetId: 77,
    };
    const row = chatMessageFromSearchHit(hit);
    const focus = {
      timestamp: hit.timestamp,
      dbId: hit.dbId,
      packetId: hit.packetId,
      focusRow: row,
    };
    expect(withFocusRowLoaded([], focus)).toEqual([row]);
    expect(withFocusRowLoaded([row], focus)).toEqual([row]);
    expect(findMessageIndexForFocus(withFocusRowLoaded([], focus), focus)).toBe(0);
  });

  it('preserves Mesh Beacon metadata and channel identity on synthetic focus rows', () => {
    const row = chatMessageFromSearchHit({
      protocol: 'meshtastic',
      dbId: 4,
      timestamp: 9,
      senderId: 5,
      senderName: 'A',
      payload: 'beacon',
      channel: 0,
      dmPeer: null,
      reticulumPeerHash: null,
      reticulumMessageHash: null,
      packetId: 7,
      meshBeacon: { source: 'port37', offerChannelName: 'Ops' },
      channelKey: 'abcdef0123456789',
      localOutbound: true,
    });
    expect(row.meshBeacon).toEqual({ source: 'port37', offerChannelName: 'Ops' });
    expect(row.channelKey).toBe('abcdef0123456789');
    expect(row.localOutbound).toBe(true);
  });

  it('keeps the wire sender on an outbound Reticulum row and the recipient on an inbound DM', () => {
    const ownHash = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const peerHash = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const peerId = reticulumHashToNodeId(peerHash);
    const outbound = chatMessageFromSearchHit({
      protocol: 'reticulum',
      dbId: 4,
      timestamp: 9,
      senderId: null,
      senderName: 'Me',
      payload: 'out',
      channel: null,
      dmPeer: peerId,
      reticulumPeerHash: peerHash,
      reticulumSenderHash: ownHash,
      reticulumMessageHash: 'deadbeef',
      packetId: null,
    });
    expect(outbound.sender_id).toBe(reticulumHashToNodeId(ownHash));
    expect(outbound.to).toBe(peerId);

    const inbound = chatMessageFromSearchHit({
      protocol: 'meshtastic',
      dbId: 3,
      timestamp: 8,
      senderId: 55,
      senderName: 'Ada',
      payload: 'in',
      channel: null,
      dmPeer: 55,
      toNode: 10,
      reticulumPeerHash: null,
      reticulumMessageHash: null,
      packetId: 4,
    });
    expect(inbound.sender_id).toBe(55);
    expect(inbound.to).toBe(10);
  });

  it('does not treat another row with the same timestamp as the selected id', () => {
    const other = { id: 1, timestamp: 50, packetId: 1 };
    expect(findMessageIndexForFocus([other], { timestamp: 50, dbId: 9, packetId: 77 })).toBe(-1);
    const focus = {
      timestamp: 50,
      dbId: 9,
      packetId: 77,
      focusRow: chatMessageFromSearchHit({
        protocol: 'meshtastic',
        dbId: 9,
        timestamp: 50,
        senderId: 3,
        senderName: 'Ada',
        payload: 'stored',
        channel: 1,
        dmPeer: null,
        reticulumPeerHash: null,
        reticulumMessageHash: null,
        packetId: 77,
      }),
    };
    expect(withFocusRowLoaded([other], focus)).toHaveLength(2);
    expect(findMessageIndexForFocus([other], { timestamp: 50 })).toBe(0);
  });
});

describe('filterGlobalMessageSearchHits', () => {
  const hits: GlobalMessageSearchHit[] = [
    {
      protocol: 'meshtastic',
      dbId: 1,
      timestamp: 1000,
      senderId: 1,
      senderName: 'Alpha',
      payload: 'hello world',
      channel: 0,
      dmPeer: null,
      reticulumPeerHash: null,
      reticulumMessageHash: null,
      packetId: null,
    },
    {
      protocol: 'meshcore',
      dbId: 2,
      timestamp: 2000,
      senderId: 2,
      senderName: 'Beta',
      payload: 'other',
      channel: null,
      dmPeer: 9,
      reticulumPeerHash: null,
      reticulumMessageHash: null,
      packetId: null,
    },
  ];

  it('filters by protocol and sender', () => {
    expect(
      filterGlobalMessageSearchHits(hits, { protocol: 'meshtastic', senderQuery: 'alp' }),
    ).toHaveLength(1);
    expect(filterGlobalMessageSearchHits(hits, { protocol: 'all', conversation: 'dm:9' })).toEqual([
      hits[1],
    ]);
  });

  it('reads the date range against arrival, falling back to the stamp', () => {
    const arrivals: GlobalMessageSearchHit[] = [
      // Stamped before the range by a slow clock, arrived inside it.
      { ...hits[0], dbId: 11, timestamp: 500, receivedAt: 1600 },
      // Stamped inside the range, arrived after it.
      { ...hits[1], dbId: 12, timestamp: 1600, receivedAt: 2600 },
      // No arrival time saved: the stamp decides.
      { ...hits[0], dbId: 13, timestamp: 1700 },
    ];
    expect(
      filterGlobalMessageSearchHits(arrivals, { protocol: 'all', fromTs: 1500, toTs: 2500 }).map(
        (h) => h.dbId,
      ),
    ).toEqual([11, 13]);
  });

  it('filters by date range and direction', () => {
    expect(filterGlobalMessageSearchHits(hits, { protocol: 'all', fromTs: 1500 })).toHaveLength(1);
    expect(
      filterGlobalMessageSearchHits(hits, {
        protocol: 'all',
        direction: 'outbound',
        ownNodeIdsByProtocol: { meshtastic: new Set([1]) },
      }),
    ).toEqual([hits[0]]);
  });

  it('does not let MeshCore own-ids classify Meshtastic direction', () => {
    expect(
      filterGlobalMessageSearchHits(hits, {
        protocol: 'meshtastic',
        direction: 'outbound',
        ownNodeIdsByProtocol: {
          meshtastic: new Set([99]),
          meshcore: new Set([1]),
        },
      }),
    ).toEqual([]);
  });

  it('matches Reticulum sender queries on wire from-hash, not destination peer', () => {
    const outbound = normalizeReticulumSearchRow(
      {
        id: 9,
        sender_id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        to_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        payload: 'out',
        timestamp: 1,
      },
      new Set(['aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa']),
    );
    expect(
      filterGlobalMessageSearchHits([outbound], {
        protocol: 'reticulum',
        senderQuery: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      }),
    ).toEqual([outbound]);
    expect(
      filterGlobalMessageSearchHits([outbound], {
        protocol: 'reticulum',
        senderQuery: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      }),
    ).toEqual([]);
  });
});

describe('runGlobalMessageSearch', () => {
  it('queries enabled protocols and merges newest-first', async () => {
    const api = {
      searchMessages: vi
        .fn()
        .mockResolvedValue([
          { id: 1, sender_name: 'A', payload: 'one', channel: 0, timestamp: 10 },
        ]),
      searchMeshcoreMessages: vi
        .fn()
        .mockResolvedValue([
          { id: 2, sender_name: 'B', payload: 'two', channel_idx: 0, timestamp: 20 },
        ]),
      searchReticulumMessages: vi.fn().mockResolvedValue([
        {
          id: 3,
          sender_id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          payload: 'three',
          timestamp: 15,
        },
      ]),
    };
    const hits = await runGlobalMessageSearch({
      query: 'o',
      filters: { protocol: 'all' },
      api,
      meshtasticIdentityId: 'mt-id',
      meshcoreIdentityId: 'mc-id',
      reticulumIdentityId: 'id-1',
      enabledProtocols: ['meshtastic', 'meshcore', 'reticulum'],
    });
    expect(api.searchMessages).toHaveBeenCalledWith('mt-id', 'o', 50);
    expect(api.searchMeshcoreMessages).toHaveBeenCalled();
    expect(api.searchReticulumMessages).toHaveBeenCalledWith('id-1', 'o', 50);
    expect(hits.map((h) => h.timestamp)).toEqual([20, 15, 10]);
  });

  it('lists hits from every protocol newest arrival first and keeps their stamps', async () => {
    const api = {
      // A slow clock: stamped earliest, arrived last.
      searchMessages: vi
        .fn()
        .mockResolvedValue([
          { id: 1, sender_name: 'A', payload: 'one', channel: 0, timestamp: 10, received_at: 90 },
        ]),
      searchMeshcoreMessages: vi.fn().mockResolvedValue([
        {
          id: 2,
          sender_name: 'B',
          payload: 'two',
          channel_idx: 0,
          timestamp: 70,
          received_at: 70,
        },
      ]),
      // Saved before arrival times were kept, so its stamp stands in.
      searchReticulumMessages: vi
        .fn()
        .mockResolvedValue([
          { id: 3, sender_id: 'aa'.repeat(16), payload: 'three', timestamp: 80, received_at: null },
        ]),
    };
    const hits = await runGlobalMessageSearch({
      query: 'o',
      filters: { protocol: 'all' },
      api,
      meshtasticIdentityId: 'mt-id',
      meshcoreIdentityId: 'mc-id',
      reticulumIdentityId: 'id-1',
      enabledProtocols: ['meshtastic', 'meshcore', 'reticulum'],
    });
    expect(hits.map((h) => [h.protocol, h.timestamp, h.receivedAt])).toEqual([
      ['meshtastic', 10, 90],
      ['reticulum', 80, undefined],
      ['meshcore', 70, 70],
    ]);
  });

  it('keeps fetching past hidden beacon hits so visible rows still fill the limit', async () => {
    const hidden = (id: number, timestamp: number) => ({
      id,
      sender_id: 5,
      payload: `hidden-${id}`,
      channel: 0,
      timestamp,
      mesh_beacon: JSON.stringify({ source: 'port37', offerChannelName: 'Ops' }),
    });
    const all = [
      hidden(1, 30),
      hidden(2, 29),
      { id: 3, sender_id: 6, payload: 'visible old', channel: 0, timestamp: 1 },
    ];
    const api = {
      searchMessages: vi.fn((_identity: string, _query: string, limit?: number, offset?: number) =>
        Promise.resolve(all.slice(offset ?? 0, (offset ?? 0) + (limit ?? all.length))),
      ),
      searchMeshcoreMessages: vi.fn().mockResolvedValue([]),
      searchReticulumMessages: vi.fn().mockResolvedValue([]),
    };
    useMeshBeaconStore.setState({ hiddenChannels: new Set(['meshtastic:ch:0']) });
    try {
      const hits = await runGlobalMessageSearch({
        query: 'x',
        filters: { protocol: 'all' },
        api,
        meshtasticIdentityId: 'mt-id',
        enabledProtocols: ['meshtastic'],
        limitPerProtocol: 1,
      });
      expect(hits.map((h) => h.dbId)).toEqual([3]);
      expect(api.searchMessages.mock.calls.map((c) => c[3])).toEqual([undefined, 1, 2]);
    } finally {
      useMeshBeaconStore.setState({ hiddenChannels: new Set() });
    }
  });

  it('pages past unfiltered hits so sender/direction filters do not hide older matches', async () => {
    const rows = [
      ...Array.from({ length: 5 }, (_, i) => ({
        id: i + 1,
        sender_id: 9,
        sender_name: 'Other',
        payload: `ping inbound ${i}`,
        channel: 0,
        timestamp: 1000 - i,
      })),
      {
        id: 99,
        sender_id: 1,
        sender_name: 'Me',
        payload: 'ping outbound older',
        channel: 0,
        timestamp: 10,
      },
    ];
    const api = {
      searchMessages: vi.fn((_identity: string, _query: string, limit?: number, offset?: number) =>
        Promise.resolve(rows.slice(offset ?? 0, (offset ?? 0) + (limit ?? rows.length))),
      ),
      searchMeshcoreMessages: vi.fn().mockResolvedValue([]),
      searchReticulumMessages: vi.fn().mockResolvedValue([]),
    };
    const hits = await runGlobalMessageSearch({
      query: 'ping',
      filters: {
        protocol: 'meshtastic',
        direction: 'outbound',
        ownNodeIdsByProtocol: { meshtastic: new Set([1]) },
      },
      api,
      meshtasticIdentityId: 'mt-id',
      enabledProtocols: ['meshtastic'],
      limitPerProtocol: 1,
    });
    expect(hits.map((h) => h.dbId)).toEqual([99]);
    expect(api.searchMessages.mock.calls.map((c) => c[3])).toEqual([undefined, 1, 2, 3, 4, 5]);
  });

  it('skips reticulum without identity', async () => {
    const api = {
      searchMessages: vi.fn().mockResolvedValue([]),
      searchMeshcoreMessages: vi.fn().mockResolvedValue([]),
      searchReticulumMessages: vi.fn().mockResolvedValue([]),
    };
    await runGlobalMessageSearch({
      query: 'x',
      filters: { protocol: 'all' },
      api,
      enabledProtocols: ['reticulum'],
    });
    expect(api.searchReticulumMessages).not.toHaveBeenCalled();
  });

  it.each([...REGISTERED_MESH_PROTOCOLS])(
    'returns normalized hits for %s when filtering by that protocol or all',
    async (proto) => {
      const api = {
        searchMessages: vi
          .fn()
          .mockResolvedValue([
            { id: 1, sender_name: 'MT', payload: 'alpine beacon', channel: 0, timestamp: 10 },
          ]),
        searchMeshcoreMessages: vi
          .fn()
          .mockResolvedValue([
            { id: 2, sender_name: 'MC', payload: 'alpine beacon', channel_idx: 0, timestamp: 20 },
          ]),
        searchReticulumMessages: vi.fn().mockResolvedValue([
          {
            id: 3,
            sender_id: 'aa'.repeat(16),
            sender_name: 'RN',
            payload: 'alpine beacon',
            timestamp: 30,
          },
        ]),
        getMeshcomMessages: vi.fn().mockResolvedValue([
          {
            id: 4,
            from_call: 'KD0ABC-1',
            to_call_or_group: '*',
            text: 'alpine beacon',
            timestamp: 40,
          },
          {
            id: 5,
            from_call: 'KD0ABC-1',
            to_call_or_group: '*',
            text: 'unrelated noise',
            timestamp: 41,
          },
        ]),
      };

      const singleHits = await runGlobalMessageSearch({
        query: 'alpine',
        filters: { protocol: proto },
        api,
        meshtasticIdentityId: 'mt-id',
        meshcoreIdentityId: 'mc-id',
        reticulumIdentityId: 'rn-id',
        meshcomIdentityId: 'cm-id',
        enabledProtocols: [...REGISTERED_MESH_PROTOCOLS],
      });
      expect(singleHits).toHaveLength(1);
      expect(singleHits[0]?.protocol).toBe(proto);

      const allHits = await runGlobalMessageSearch({
        query: 'alpine',
        filters: { protocol: 'all' },
        api,
        meshtasticIdentityId: 'mt-id',
        meshcoreIdentityId: 'mc-id',
        reticulumIdentityId: 'rn-id',
        meshcomIdentityId: 'cm-id',
        enabledProtocols: [...REGISTERED_MESH_PROTOCOLS],
      });
      expect(allHits.map((h) => h.protocol)).toContain(proto);
    },
  );

  it('normalizes persisted inbound MeshCom DMs with channel_idx=-1 and null to_call_or_group as DM hits', async () => {
    const hits = await runGlobalMessageSearch({
      query: 'private',
      filters: { protocol: 'meshcom' },
      api: {
        searchMessages: vi.fn().mockResolvedValue([]),
        searchMeshcoreMessages: vi.fn().mockResolvedValue([]),
        searchReticulumMessages: vi.fn().mockResolvedValue([]),
        searchMeshcomMessages: vi.fn().mockResolvedValue([
          {
            id: 44,
            from_call: 'OE1PEER-7',
            to_call_or_group: null,
            channel_idx: -1,
            text: 'private mountain update',
            timestamp: 8000,
          },
        ]),
      },
      meshcomIdentityId: 'cm-id',
      enabledProtocols: ['meshcom'],
    });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.channel).toBeNull();
    expect(hits[0]?.dmPeer).toBe(hits[0]?.senderId);
    expect(hits[0]?.dmPeer).toBeGreaterThan(0);
    const focusRow = chatMessageFromSearchHit(hits[0]);
    expect(focusRow.channel).toBe(-1);
    expect(focusRow.sender_id).toBe(hits[0]?.dmPeer);
  });
});

describe('findMessageIndexForFocus', () => {
  it('prefers hash then packetId then timestamp', () => {
    const messages = [
      { id: 1, timestamp: 10, packetId: 5 },
      { id: 2, timestamp: 20, reticulum_message_hash: 'abc' },
      { id: 3, timestamp: 30 },
    ];
    expect(findMessageIndexForFocus(messages, { timestamp: 20, reticulumMessageHash: 'ABC' })).toBe(
      1,
    );
    expect(findMessageIndexForFocus(messages, { timestamp: 10, packetId: 5 })).toBe(0);
    expect(findMessageIndexForFocus(messages, { timestamp: 30 })).toBe(2);
  });

  it('deduplicates focused MeshCore rows whose in-memory ChatMessage omits SQLite id', () => {
    const hydratedMeshcoreRow = {
      id: undefined,
      storeId: 'mc-row-7',
      sender_id: 42,
      payload: 'repeater check-in',
      timestamp: 5000,
    };
    const hit = normalizeMeshcoreSearchRow({
      id: 77,
      sender_id: 42,
      sender_name: 'Repeater',
      payload: 'repeater check-in',
      channel_idx: 0,
      timestamp: 5000,
    });
    const focus = {
      timestamp: hit.timestamp,
      dbId: hit.dbId,
      packetId: hit.packetId,
      focusRow: chatMessageFromSearchHit(hit),
      protocol: 'meshcore' as const,
    };
    expect(findMessageIndexForFocus([hydratedMeshcoreRow], focus)).toBe(0);
    expect(withFocusRowLoaded([hydratedMeshcoreRow], focus)).toHaveLength(1);
  });

  it('does not treat identical timestamp/sender/payload on different channels or DM destinations as duplicates', () => {
    const loadedCh0 = {
      id: undefined,
      storeId: 'ch:0:42:5',
      sender_id: 42,
      payload: 'status ok',
      channel: 0,
      timestamp: 5000,
    };
    const ch1Hit = normalizeMeshcoreSearchRow({
      id: 88,
      sender_id: 42,
      sender_name: 'Repeater',
      payload: 'status ok',
      channel_idx: 1,
      timestamp: 5000,
    });
    const ch1Focus = {
      timestamp: ch1Hit.timestamp,
      dbId: ch1Hit.dbId,
      packetId: ch1Hit.packetId,
      focusRow: chatMessageFromSearchHit(ch1Hit),
      protocol: 'meshcore' as const,
    };
    expect(findMessageIndexForFocus([loadedCh0], ch1Focus)).toBe(-1);
    expect(withFocusRowLoaded([loadedCh0], ch1Focus)).toHaveLength(2);

    const loadedDmPeerA = {
      id: undefined,
      sender_id: 999,
      payload: 'ping',
      channel: -1,
      to: 100,
      timestamp: 6000,
    };
    const dmPeerBHit = normalizeMeshcoreSearchRow(
      {
        id: 89,
        sender_id: 999,
        sender_name: 'Me',
        payload: 'ping',
        channel_idx: -1,
        to_node: 200,
        timestamp: 6000,
      },
      new Set([999]),
    );
    const dmPeerBFocus = {
      timestamp: dmPeerBHit.timestamp,
      dbId: dmPeerBHit.dbId,
      focusRow: chatMessageFromSearchHit(dmPeerBHit),
      protocol: 'meshcore' as const,
    };
    expect(findMessageIndexForFocus([loadedDmPeerA], dmPeerBFocus)).toBe(-1);
    expect(withFocusRowLoaded([loadedDmPeerA], dmPeerBFocus)).toHaveLength(2);
  });

  it('assigns channel -1 to unloaded MeshCom DM focus rows while preserving Meshtastic/Reticulum DM channel 0', () => {
    const meshcomDmRow = chatMessageFromSearchHit({
      protocol: 'meshcom',
      dbId: 10,
      senderId: 12345,
      senderName: 'OE1AAA-1',
      payload: 'direct check-in',
      channel: null,
      dmPeer: 12345,
      toNode: 99999,
      reticulumPeerHash: null,
      reticulumMessageHash: null,
      packetId: null,
      timestamp: 7000,
    });
    expect(meshcomDmRow.channel).toBe(-1);
    expect(meshcomDmRow.sender_id).toBe(12345);

    const inserted = withFocusRowLoaded([] as { channel: number; timestamp: number }[], {
      timestamp: 7000,
      dbId: 10,
      focusRow: meshcomDmRow,
      protocol: 'meshcom',
    });
    expect(inserted).toHaveLength(1);
    expect(inserted[0]?.channel).toBe(-1);

    const meshtasticDmRow = chatMessageFromSearchHit({
      protocol: 'meshtastic',
      dbId: 11,
      senderId: 222,
      senderName: 'MT',
      payload: 'mt dm',
      channel: null,
      dmPeer: 222,
      toNode: 111,
      reticulumPeerHash: null,
      reticulumMessageHash: null,
      packetId: null,
      timestamp: 7001,
    });
    expect(meshtasticDmRow.channel).toBe(0);
  });
});

describe('isHiddenMeshBeaconSearchHit', () => {
  it('hides stored beacon hits only for channels with beacons hidden', () => {
    const hit = normalizeMeshtasticSearchRow({
      id: 1,
      sender_id: 5,
      payload: '',
      channel: 0,
      timestamp: 10,
      mesh_beacon: JSON.stringify({ source: 'port37', offerChannelName: 'Ops' }),
    });
    useMeshBeaconStore.setState({ hiddenChannels: new Set(['meshtastic:ch:0']) });
    expect(isHiddenMeshBeaconSearchHit(hit)).toBe(true);
    useMeshBeaconStore.setState({ hiddenChannels: new Set(['meshtastic:ch:1']) });
    expect(isHiddenMeshBeaconSearchHit(hit)).toBe(false);
    useMeshBeaconStore.setState({ hiddenChannels: new Set() });
  });
});

describe('isGlobalMessageSearchShortcut', () => {
  it('matches Ctrl/Cmd+Shift+F', () => {
    expect(
      isGlobalMessageSearchShortcut(
        { key: 'f', metaKey: true, ctrlKey: false, shiftKey: true, altKey: false } as KeyboardEvent,
        'darwin',
      ),
    ).toBe(true);
    expect(
      isGlobalMessageSearchShortcut(
        { key: 'f', metaKey: false, ctrlKey: true, shiftKey: true, altKey: false } as KeyboardEvent,
        'linux',
      ),
    ).toBe(true);
    expect(
      isGlobalMessageSearchShortcut(
        {
          key: 'f',
          metaKey: true,
          ctrlKey: false,
          shiftKey: false,
          altKey: false,
        } as KeyboardEvent,
        'darwin',
      ),
    ).toBe(false);
  });
});
