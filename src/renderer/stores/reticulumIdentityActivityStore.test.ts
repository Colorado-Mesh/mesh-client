import { afterEach, describe, expect, it, vi } from 'vitest';

import { MAX_RETICULUM_ACTIVITY_PENDING_DESTINATIONS } from '@/renderer/lib/sessionMemoryCaps';

import {
  MAX_ACTIVITY_ASPECTS_PER_DESTINATION,
  parseAnnounceActivityRows,
  resetReticulumIdentityActivityBatchForTests,
  setReticulumAnnounceBusPressureActive,
  useReticulumIdentityActivityStore,
} from './reticulumIdentityActivityStore';

describe('parseAnnounceActivityRows', () => {
  it('parses single aspect announce payload', () => {
    const rows = parseAnnounceActivityRows({
      destination_hash: 'abc123',
      aspect: 'lxmf.delivery',
      identity_hash: 'id99',
      hops: 2,
      last_seen: 1700,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      destination_hash: 'abc123',
      aspect: 'lxmf.delivery',
      identity_hash: 'id99',
      hops: 2,
      last_seen: 1700,
    });
  });

  it('expands aspects array', () => {
    const rows = parseAnnounceActivityRows({
      destination_hash: 'peer1',
      aspects: ['nomadnetwork.node', 'lxmf.delivery'],
    });
    expect(rows.map((r) => r.aspect)).toEqual(['nomadnetwork.node', 'lxmf.delivery']);
  });

  it('returns no rows when aspect is missing (does not invent unknown)', () => {
    const rows = parseAnnounceActivityRows({
      destination_hash: 'peer1',
      hops: 3,
      identity_hash: 'id_a',
    });
    expect(rows).toEqual([]);
  });

  it('parses batched announces and skips aspect-less entries', () => {
    const rows = parseAnnounceActivityRows({
      announces: [
        { destination_hash: 'aaa', hops: 1 },
        {
          destination_hash: 'bbb',
          display_name: 'Bob',
          hops: 2,
          aspect: 'lxmf.delivery',
          identity_hash: 'id_b',
        },
      ],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      destination_hash: 'bbb',
      aspect: 'lxmf.delivery',
      identity_hash: 'id_b',
      hops: 2,
    });
  });

  it('parses batched announces array payload with aspects', () => {
    const rows = parseAnnounceActivityRows({
      announces: [
        { destination_hash: 'aaa', aspect: 'rrc.hub', hops: 1 },
        { destination_hash: 'bbb', aspect: 'nomadnetwork.node', hops: 2 },
      ],
    });
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.destination_hash)).toEqual(['aaa', 'bbb']);
    expect(rows.map((r) => r.aspect)).toEqual(['rrc.hub', 'nomadnetwork.node']);
  });
});

describe('announce-bus pressure activity gate', () => {
  afterEach(() => {
    resetReticulumIdentityActivityBatchForTests();
    useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
    vi.unstubAllGlobals();
  });

  it('bounds pending overlay destinations before the publish timer fires', async () => {
    vi.useFakeTimers();
    setReticulumAnnounceBusPressureActive(true);
    useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
    try {
      const store = useReticulumIdentityActivityStore.getState();
      for (let i = 0; i < MAX_RETICULUM_ACTIVITY_PENDING_DESTINATIONS + 5; i += 1) {
        await store.upsertActivity({
          destination_hash: i.toString(16).padStart(8, '0'),
          aspect: 'unknown',
          last_seen: i,
        });
      }
      await vi.advanceTimersByTimeAsync(300);
      const byDestination = useReticulumIdentityActivityStore.getState().byDestination;
      expect(byDestination.size).toBe(MAX_RETICULUM_ACTIVITY_PENDING_DESTINATIONS);
      expect(byDestination.has('00000000')).toBe(false);
      expect(
        byDestination.has(
          (MAX_RETICULUM_ACTIVITY_PENDING_DESTINATIONS + 4).toString(16).padStart(8, '0'),
        ),
      ).toBe(true);
    } finally {
      setReticulumAnnounceBusPressureActive(false);
      useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
      vi.useRealTimers();
    }
  });

  it('skips unknown-aspect SQLite upsert while pressure is active', async () => {
    vi.useFakeTimers();
    const upsertBatch = vi.fn().mockResolvedValue(undefined);
    const upsertOne = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('window', {
      electronAPI: {
        db: {
          upsertReticulumIdentityActivityBatch: upsertBatch,
          upsertReticulumIdentityActivity: upsertOne,
        },
      },
    });
    try {
      setReticulumAnnounceBusPressureActive(true);
      await useReticulumIdentityActivityStore.getState().upsertActivity({
        destination_hash: 'deadbeef',
        aspect: 'unknown',
        last_seen: Date.now(),
      });
      await vi.advanceTimersByTimeAsync(600);
      expect(upsertBatch).not.toHaveBeenCalled();
      expect(upsertOne).not.toHaveBeenCalled();
      expect(useReticulumIdentityActivityStore.getState().getActivity('deadbeef')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('still queues named-aspect activity while pressure is active', async () => {
    vi.useFakeTimers();
    const upsertBatch = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('window', {
      electronAPI: {
        db: {
          upsertReticulumIdentityActivityBatch: upsertBatch,
          upsertReticulumIdentityActivity: vi.fn(),
        },
      },
    });
    try {
      setReticulumAnnounceBusPressureActive(true);
      await useReticulumIdentityActivityStore.getState().upsertActivity({
        destination_hash: 'cafebabe',
        aspect: 'lxmf.delivery',
        last_seen: Date.now(),
      });
      await vi.advanceTimersByTimeAsync(600);
      expect(upsertBatch).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('named-aspect upsert drops in-memory unknown placeholder for the same destination', async () => {
    vi.useFakeTimers();
    const upsertBatch = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('window', {
      electronAPI: {
        db: {
          upsertReticulumIdentityActivityBatch: upsertBatch,
          upsertReticulumIdentityActivity: vi.fn(),
        },
      },
    });
    try {
      setReticulumAnnounceBusPressureActive(false);
      const store = useReticulumIdentityActivityStore.getState();
      await store.upsertActivity({
        destination_hash: 'aabbccdd',
        aspect: 'unknown',
        last_seen: 1,
      });
      await store.upsertActivity({
        destination_hash: 'aabbccdd',
        aspect: 'lxmf.delivery',
        identity_hash: 'id1',
        last_seen: 2,
      });
      await vi.advanceTimersByTimeAsync(600);
      const rows = useReticulumIdentityActivityStore.getState().getActivity('aabbccdd');
      expect(rows.map((r) => r.aspect)).toEqual(['lxmf.delivery']);
      expect(rows[0]?.identity_hash).toBe('id1');
    } finally {
      vi.useRealTimers();
    }
  });

  it('loadForIdentity merges sibling destinations into byDestination', async () => {
    const identity = '11111111111111111111111111111111';
    const chat = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const voice = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const byIdentity = vi.fn().mockResolvedValue([
      {
        destination_hash: chat,
        aspect: 'lxmf.delivery',
        identity_hash: identity,
        last_seen: 10,
      },
      {
        destination_hash: voice,
        aspect: 'lxst.telephony',
        identity_hash: identity,
        last_seen: 20,
      },
    ]);
    vi.stubGlobal('window', {
      electronAPI: {
        db: {
          getReticulumIdentityActivityByIdentity: byIdentity,
        },
      },
    });
    const rows = await useReticulumIdentityActivityStore.getState().loadForIdentity(identity);
    expect(byIdentity).toHaveBeenCalledWith(identity);
    expect(rows).toHaveLength(2);
    expect(useReticulumIdentityActivityStore.getState().getActivity(chat)[0]?.aspect).toBe(
      'lxmf.delivery',
    );
    expect(useReticulumIdentityActivityStore.getState().getActivity(voice)[0]?.aspect).toBe(
      'lxst.telephony',
    );
  });

  it('loadForIdentity skips unknown after a named aspect exists (reversed order)', async () => {
    const identity = '11111111111111111111111111111111';
    const dest = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const byIdentity = vi.fn().mockResolvedValue([
      {
        destination_hash: dest,
        aspect: 'lxmf.delivery',
        identity_hash: identity,
        last_seen: 20,
      },
      {
        destination_hash: dest,
        aspect: 'unknown',
        identity_hash: identity,
        last_seen: 10,
      },
    ]);
    vi.stubGlobal('window', {
      electronAPI: {
        db: {
          getReticulumIdentityActivityByIdentity: byIdentity,
        },
      },
    });
    await useReticulumIdentityActivityStore.getState().loadForIdentity(identity);
    expect(
      useReticulumIdentityActivityStore
        .getState()
        .getActivity(dest)
        .map((r) => r.aspect),
    ).toEqual(['lxmf.delivery']);
  });
});

describe('activity store publish batching', () => {
  afterEach(() => {
    resetReticulumIdentityActivityBatchForTests();
    useReticulumIdentityActivityStore.setState({ byDestination: new Map() });
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function stubDb() {
    vi.stubGlobal('window', {
      electronAPI: {
        db: {
          upsertReticulumIdentityActivityBatch: vi.fn().mockResolvedValue(undefined),
          upsertReticulumIdentityActivity: vi.fn().mockResolvedValue(undefined),
        },
      },
    });
  }

  it('clones the destination Map once per publish window, not once per row', async () => {
    vi.useFakeTimers();
    stubDb();
    let publishes = 0;
    const unsubscribe = useReticulumIdentityActivityStore.subscribe(() => {
      publishes += 1;
    });
    try {
      const store = useReticulumIdentityActivityStore.getState();
      for (let i = 0; i < 40; i += 1) {
        await store.upsertActivity({
          destination_hash: `dest${i}`,
          aspect: 'lxmf.delivery',
          last_seen: i,
        });
      }
      expect(publishes).toBe(0);
      await vi.advanceTimersByTimeAsync(300);
      expect(publishes).toBe(1);
      expect(useReticulumIdentityActivityStore.getState().byDestination.size).toBe(40);
    } finally {
      unsubscribe();
    }
  });

  it('keeps getActivity read-your-writes before the publish fires', async () => {
    vi.useFakeTimers();
    stubDb();
    const store = useReticulumIdentityActivityStore.getState();
    await store.upsertActivity({ destination_hash: 'abcd', aspect: 'unknown', last_seen: 1 });
    await store.upsertActivity({ destination_hash: 'abcd', aspect: 'lxmf.delivery', last_seen: 2 });
    expect(useReticulumIdentityActivityStore.getState().byDestination.size).toBe(0);
    // Named aspect replaces the unknown placeholder even before publish.
    expect(store.getActivity('abcd').map((r) => r.aspect)).toEqual(['lxmf.delivery']);
    await vi.advanceTimersByTimeAsync(300);
    expect(useReticulumIdentityActivityStore.getState().getActivity('abcd')).toHaveLength(1);
  });

  it('caps aspects retained per destination, newest first', async () => {
    vi.useFakeTimers();
    stubDb();
    const store = useReticulumIdentityActivityStore.getState();
    const total = MAX_ACTIVITY_ASPECTS_PER_DESTINATION + 8;
    for (let i = 0; i < total; i += 1) {
      await store.upsertActivity({ destination_hash: 'feed', aspect: `a${i}`, last_seen: i });
    }
    const rows = store.getActivity('feed');
    expect(rows).toHaveLength(MAX_ACTIVITY_ASPECTS_PER_DESTINATION);
    expect(rows[0]?.aspect).toBe(`a${total - 1}`);
  });
});
