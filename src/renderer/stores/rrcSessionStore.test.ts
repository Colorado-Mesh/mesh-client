import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { selectSummaryMessages } from '@/renderer/lib/aiSummaryScope';
import { clearRrcActiveRoom, loadRrcActiveRoom } from '@/renderer/lib/rrcActiveRoom';
import { newestRrcMessagesByArrival } from '@/renderer/lib/rrcInactiveNotifications';
import {
  migrateLegacyWhispersForHub,
  resetRrcLegacyWhispersMigrateForTests,
} from '@/renderer/lib/rrcLegacyWhispersMigrate';
import { clearRrcOpenDms, loadRrcOpenDms, saveRrcOpenDms } from '@/renderer/lib/rrcOpenDms';
import {
  loadPersistedRrcLastRead,
  openingRrcReadWatermark,
  rrcLastReadStorageKey,
  rrcReadKey,
} from '@/renderer/lib/rrcReadWatermark';
import {
  hasHydratedRrcRoomKey,
  markHydratedRrcRoomKey,
  resetRrcRoomHistoryHydrationForTests,
} from '@/renderer/lib/rrcRoomHistoryHydration';
import { MAX_RRC_MESSAGE_ROOMS_PER_HUB, MAX_RRC_NICK_HUBS } from '@/renderer/lib/sessionMemoryCaps';

import {
  resetRrcRememberedRoomForTests,
  selectRrcActiveRoomMessages,
  useRrcSessionStore,
} from './rrcSessionStore';

describe('rrcSessionStore', () => {
  it.each(['linux', 'darwin', 'win32'] as const)(
    'keeps selected-room unread until caught up on %s',
    (platform) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      let now = 1800000000000;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      const hub = 'ea'.repeat(16);
      const key = rrcReadKey(hub, '#lobby');
      localStorage.setItem(rrcLastReadStorageKey(), JSON.stringify({ [key]: now - 1000 }));
      const store = useRrcSessionStore.getState();
      store.applyStatus('active', hub, 'Community');
      store.roomJoined('#lobby');
      store.setActiveRoom('#other');
      const arrive = (id: string) => {
        store.addMessage(
          {
            id,
            room: '#lobby',
            kind: 'msg',
            body: id,
            sender_hash: 'bb'.repeat(16),
            timestamp: now,
          },
          { bumpUnread: true },
        );
      };
      arrive('first');
      store.setActiveRoom('#lobby');
      store.setRrcPanelFocused(true);
      expect(useRrcSessionStore.getState().unreadByRoom.get('lobby')).toBe(1);
      expect(useRrcSessionStore.getState().rrcReadBoundary).toBe(now - 1000);
      expect(loadPersistedRrcLastRead()[key]).toBe(now - 1000);
      now++;
      arrive('second');
      expect(useRrcSessionStore.getState().unreadByRoom.get('lobby')).toBe(2);
      store.setRrcReadingLatest('wrong-hub', '#lobby', true);
      expect(useRrcSessionStore.getState().rrcReadingLatest).toBe(false);
      store.setRrcReadingLatest(hub, '#lobby', true);
      store.clearUnread('#lobby', hub);
      expect(useRrcSessionStore.getState().rrcReadBoundary).toBeNull();
      expect(useRrcSessionStore.getState().unreadByRoom.get('lobby')).toBeUndefined();
      expect(loadPersistedRrcLastRead()[key]).toBe(now);
      store.setRrcReadingLatest(hub, '#lobby', false);
      expect(useRrcSessionStore.getState().rrcReadBoundary).toBe(now);
      now++;
      arrive('third');
      expect(useRrcSessionStore.getState().unreadByRoom.get('lobby')).toBe(1);
    },
  );

  it.each(['linux', 'darwin', 'win32'] as const)(
    'anchors a first unread arrival before later non-alert traffic on %s',
    (platform) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      let now = 1800000000000;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      const hub = 'e1'.repeat(16);
      const store = useRrcSessionStore.getState();
      store.applyStatus('active', hub, 'Community');
      store.roomJoined('#lobby');
      store.setActiveRoom('#other');
      const incomingAt = now++;
      store.addMessage(
        {
          id: 'incoming',
          room: '#lobby',
          kind: 'msg',
          body: 'Unread update',
          sender_hash: 'bb'.repeat(16),
          timestamp: incomingAt,
        },
        { bumpUnread: true },
      );
      store.addMessage({
        id: 'hub-notice',
        room: 'lobby',
        kind: 'notice',
        body: 'Roster updated',
        sender_hash: hub,
        timestamp: now++,
      });
      store.addMessage(
        {
          id: 'self',
          room: '#lobby',
          kind: 'msg',
          body: 'My message',
          nickname: store.nickname,
          timestamp: now++,
        },
        { bumpUnread: true },
      );
      store.setActiveRoom('lobby');
      store.setRrcPanelFocused(true);
      expect(useRrcSessionStore.getState().unreadByRoom.get('lobby')).toBe(1);
      expect(useRrcSessionStore.getState().rrcReadBoundary).toBe(incomingAt - 1);
      expect(loadPersistedRrcLastRead()[rrcReadKey(hub, '#lobby')]).toBeUndefined();
    },
  );

  it.each(
    (['linux', 'darwin', 'win32'] as const).flatMap((platform) =>
      ['panel', 'reading'].map((transition) => ({ platform, transition })),
    ),
  )('keeps an arrival racing $transition blur unread on $platform', ({ platform, transition }) => {
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
    const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const hub = 'e2'.repeat(16);
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hub, 'Community');
    store.roomJoined('#lobby');
    store.setActiveRoom('#lobby');
    store.setRrcPanelFocused(true);
    store.setRrcReadingLatest(hub, '#lobby', true);
    store.clearUnread('#lobby', hub);
    focus.mockReturnValue(false);
    const incomingAt = Date.now();
    store.addMessage(
      {
        id: 'blur-arrival',
        room: '#lobby',
        kind: 'msg',
        body: 'Unread during blur',
        sender_hash: 'bb'.repeat(16),
        timestamp: incomingAt,
      },
      { bumpUnread: true },
    );
    if (transition === 'panel') store.setRrcPanelFocused(false);
    else store.setRrcReadingLatest(hub, '#lobby', false);
    expect(useRrcSessionStore.getState().rrcReadBoundary).toBe(incomingAt - 1);
    store.setRrcPanelFocused(true);
    expect(useRrcSessionStore.getState().rrcReadBoundary).toBe(incomingAt - 1);
  });

  it('restores a read boundary on automatic focus and resets it when the room parts', () => {
    const hub = 'eb'.repeat(16);
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hub, 'Community');
    store.roomJoined('#lobby');
    store.setActiveRoom('#lobby');
    store.setFocusedHub(null);
    store.addMessage(
      {
        id: 'offscreen',
        room: '#lobby',
        kind: 'msg',
        body: 'Unread',
        timestamp: Date.now(),
        sender_hash: 'bb'.repeat(16),
      },
      { hubDestHash: hub, bumpUnread: true },
    );
    store.applyStatus('active', hub, 'Community');
    expect(useRrcSessionStore.getState().rrcReadingLatest).toBe(false);
    expect(useRrcSessionStore.getState().rrcReadBoundary).not.toBeNull();
    store.roomParted('#lobby', undefined, hub);
    expect(useRrcSessionStore.getState().rrcReadBoundary).toBeNull();
    expect(useRrcSessionStore.getState().rrcReadingLatest).toBe(false);
  });
  it.each(
    (['linux', 'darwin', 'win32'] as const).flatMap((platform) =>
      [false, true].map((futureHistory) => ({ platform, futureHistory })),
    ),
  )(
    'keeps normally timed arrivals eligible on $platform (future history=$futureHistory)',
    ({ platform, futureHistory }) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      let now = 1800000000000;
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      const hub = 'dc'.repeat(16);
      const key = rrcReadKey(hub, '#lobby');
      localStorage.setItem(rrcLastReadStorageKey(), JSON.stringify({ [key]: now + 180000 }));
      const store = useRrcSessionStore.getState();
      store.applyStatus('active', hub, 'Community');
      store.roomJoined('#lobby');
      store.setActiveRoom('#other');
      if (futureHistory)
        store.addMessage({
          id: 'future',
          room: '#lobby',
          kind: 'msg',
          body: 'Future timestamp',
          sender_hash: 'bb'.repeat(16),
          timestamp: now + 120000,
        });
      store.setActiveRoom('#lobby');
      expect(loadPersistedRrcLastRead()[key]).toBe(now);
      expect(JSON.parse(localStorage.getItem(rrcLastReadStorageKey()) ?? '{}')).toMatchObject({
        [key]: now,
      });
      expect(openingRrcReadWatermark(hub, '#lobby')).toBe(now);
      store.setActiveRoom('#other');
      now += 1000;
      store.addMessage(
        {
          id: 'normal',
          room: '#lobby',
          kind: 'msg',
          body: 'Normal arrival',
          sender_hash: 'bb'.repeat(16),
          timestamp: now,
        },
        { bumpUnread: true },
      );
      store.setActiveRoom('#lobby');
      expect(loadPersistedRrcLastRead()[key]).toBe(now - 1000);
      const message = { at: now, sender: 'Alice', body: 'Normal arrival' };
      expect(
        selectSummaryMessages({
          messages: [message],
          scope: { kind: 'unread' },
          watermark: openingRrcReadWatermark(hub, '#lobby'),
        }),
      ).toEqual([message]);
    },
  );

  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(window.electronAPI.getPlatform).mockReturnValue('linux');
  });
  beforeEach(() => {
    resetRrcRoomHistoryHydrationForTests();
    useRrcSessionStore.setState({ unreadByHub: new Map(), unreadByRoom: new Map() });
    useRrcSessionStore.getState().clearSession();
    useRrcSessionStore.getState().setRrcPanelFocused(false);
    useRrcSessionStore.getState().setNickname('tester');
    useRrcSessionStore.getState().setLocalIdentityHash('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    vi.mocked(window.electronAPI.db.insertRrcMessage).mockClear();
    clearRrcOpenDms('28c7c1a68c735693aa8e6b8193ed44b2');
    clearRrcOpenDms('39d8d2b79d8467a4bb9f7c9204fe55c3');
  });

  it('caps per-hub message rooms, nick hubs, and clears nicks on session teardown', () => {
    const hub = 'c1'.repeat(16);
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hub, 'Community');
    for (let i = 0; i < MAX_RRC_MESSAGE_ROOMS_PER_HUB + 4; i += 1) {
      store.addMessage({
        id: `m${i}`,
        room: `#room${i}`,
        kind: 'msg',
        body: `body${i}`,
        sender_hash: 'bb'.repeat(16),
        timestamp: 1_800_000_000_000 + i,
      });
    }
    const buckets = [...useRrcSessionStore.getState().messages.keys()].filter((key) =>
      key.startsWith(`${hub}::`),
    );
    expect(buckets).toHaveLength(MAX_RRC_MESSAGE_ROOMS_PER_HUB);
    expect(useRrcSessionStore.getState().messages.has(`${hub}::room0`)).toBe(false);
    expect(
      useRrcSessionStore
        .getState()
        .messages.has(`${hub}::room${MAX_RRC_MESSAGE_ROOMS_PER_HUB + 3}`),
    ).toBe(true);

    for (let i = 0; i < MAX_RRC_NICK_HUBS + 2; i += 1) {
      const nickHub = i.toString(16).padStart(32, 'd');
      useRrcSessionStore
        .getState()
        .learnHubNicks(nickHub, [{ hash: 'aa'.repeat(16), nickname: `nick${i}` }]);
    }
    expect(useRrcSessionStore.getState().nicksByHub.size).toBe(MAX_RRC_NICK_HUBS);

    useRrcSessionStore.getState().clearSession();
    expect(useRrcSessionStore.getState().nicksByHub.size).toBe(0);
  });

  it('protects displayed room bucket and clears evicted room hydration markers', () => {
    const hub = 'c2'.repeat(16);
    const store = useRrcSessionStore.getState();
    const bucketKey = (room: string) => `${hub}::${room}`;
    store.applyStatus('active', hub, 'Community');
    store.setActiveRoom('displayed', hub);
    for (let i = 0; i < MAX_RRC_MESSAGE_ROOMS_PER_HUB; i += 1) {
      const room = i === 0 ? 'displayed' : `room${i}`;
      store.addMessage(
        {
          id: `d${i}`,
          room,
          kind: 'msg',
          body: 'x',
          sender_hash: 'bb'.repeat(16),
          timestamp: 1_800_000_000_000 + i,
        },
        { hubDestHash: hub },
      );
    }
    markHydratedRrcRoomKey(bucketKey('displayed'));
    markHydratedRrcRoomKey(bucketKey('room1'));
    store.addMessage(
      {
        id: 'overflow',
        room: 'overflow',
        kind: 'msg',
        body: 'x',
        sender_hash: 'bb'.repeat(16),
        timestamp: 1_800_000_000_500,
      },
      { hubDestHash: hub },
    );

    const state = useRrcSessionStore.getState();
    expect([...state.messages.keys()].filter((key) => key.startsWith(`${hub}::`))).toHaveLength(
      MAX_RRC_MESSAGE_ROOMS_PER_HUB,
    );
    expect(state.messages.has(bucketKey('displayed'))).toBe(true);
    expect(state.messages.has(bucketKey('overflow'))).toBe(true);
    expect(state.messages.has(bucketKey('room1'))).toBe(false);
    expect(hasHydratedRrcRoomKey(bucketKey('displayed'))).toBe(true);
    expect(hasHydratedRrcRoomKey(bucketKey('room1'))).toBe(false);
  });

  it('protects displayed room bucket and clears evicted markers during history merge', () => {
    const hub = 'c3'.repeat(16);
    const store = useRrcSessionStore.getState();
    const bucketKey = (room: string) => `${hub}::${room}`;
    store.applyStatus('active', hub, 'Community');
    store.setActiveRoom('active', hub);
    for (let i = 0; i < MAX_RRC_MESSAGE_ROOMS_PER_HUB; i += 1) {
      store.addMessage(
        {
          id: `h${i}`,
          room: `room${i}`,
          kind: 'msg',
          body: 'x',
          sender_hash: 'bb'.repeat(16),
          timestamp: 1_800_000_000_000 + i,
        },
        { hubDestHash: hub },
      );
    }
    markHydratedRrcRoomKey(bucketKey('room0'));
    store.mergeHistoryMessages(hub, 'newroom', [
      { id: 'hist', room: 'newroom', kind: 'msg', body: 'hist', timestamp: 1 },
    ]);

    const state = useRrcSessionStore.getState();
    expect(state.messages.has(bucketKey('room0'))).toBe(false);
    expect(state.messages.has(bucketKey('newroom'))).toBe(true);
    expect(hasHydratedRrcRoomKey(bucketKey('room0'))).toBe(false);
  });

  it('migrates legacy [whispers] history into per-peer DMs once', async () => {
    const hubA = '28c7c1a68c735693aa8e6b8193ed44b2';
    const peerA = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const selfHash = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    resetRrcLegacyWhispersMigrateForTests(hubA);
    clearRrcOpenDms(hubA);
    useRrcSessionStore.getState().setLocalIdentityHash(selfHash);
    useRrcSessionStore.getState().applyStatus('active', hubA, 'Hub A');
    vi.mocked(window.electronAPI.db.listRrcMessages).mockResolvedValue([
      {
        message_id: 'legacy-1',
        hub_hash: hubA,
        room: '[whispers]',
        sender_hash: peerA,
        nickname: 'Zeva',
        kind: 'notice',
        body: 'psst',
        timestamp: 10,
      },
    ]);
    vi.mocked(window.electronAPI.db.insertRrcMessage).mockResolvedValue({ changes: 1 });

    await migrateLegacyWhispersForHub(hubA);

    expect(useRrcSessionStore.getState().rooms.has(`@${peerA}`)).toBe(true);
    expect(loadRrcOpenDms(hubA)).toEqual([{ identity_hash: peerA, nickname: 'Zeva' }]);
    const key = useRrcSessionStore.getState().roomMessageKey(`@${peerA}`, hubA);
    expect(useRrcSessionStore.getState().messages.get(key ?? '')?.[0]?.body).toBe('psst');

    vi.mocked(window.electronAPI.db.listRrcMessages).mockClear();
    await migrateLegacyWhispersForHub(hubA);
    expect(window.electronAPI.db.listRrcMessages).not.toHaveBeenCalled();
  });

  it('opens and closes per-peer DMs without wiping message history', () => {
    const hubA = '28c7c1a68c735693aa8e6b8193ed44b2';
    const hubB = '39d8d2b79d8467a4bb9f7c9204fe55c3';
    const alice = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const bob = 'cccccccccccccccccccccccccccccccc';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.openDm({ identity_hash: alice, nickname: 'Alice' }, hubA, { focus: true });
    expect(useRrcSessionStore.getState().activeRoom).toBe(`@${alice}`);
    expect(useRrcSessionStore.getState().rooms.has(`@${alice}`)).toBe(true);

    store.addMessage({
      id: 'dm-1',
      room: `@${alice}`,
      kind: 'msg',
      body: 'hi Alice',
      sender_hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      timestamp: 1,
      dst_hash: alice,
    });
    const key = useRrcSessionStore.getState().roomMessageKey(`@${alice}`, hubA);
    expect(useRrcSessionStore.getState().messages.get(key ?? '')?.length).toBe(1);

    store.openDm({ identity_hash: bob, nickname: 'Bob' }, hubA, { focus: false });
    expect(useRrcSessionStore.getState().rooms.has(`@${bob}`)).toBe(true);
    expect(useRrcSessionStore.getState().activeRoom).toBe(`@${alice}`);

    store.closeDm(`@${alice}`, hubA);
    expect(useRrcSessionStore.getState().rooms.has(`@${alice}`)).toBe(false);
    // History retained after leave.
    expect(useRrcSessionStore.getState().messages.get(key ?? '')?.length).toBe(1);

    // DMs on another hub stay isolated.
    store.applyStatus('active', hubB, 'Hub B');
    store.openDm({ identity_hash: bob, nickname: 'Bob' }, hubB, { focus: true });
    expect(useRrcSessionStore.getState().sessionsByHub.get(hubA)?.rooms.has(`@${bob}`)).toBe(true);
    expect(useRrcSessionStore.getState().sessionsByHub.get(hubB)?.rooms.has(`@${bob}`)).toBe(true);
  });

  it('restore with persist:false keeps newest-first open-DM storage order', () => {
    const hubA = '28c7c1a68c735693aa8e6b8193ed44b2';
    const alice = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const bob = 'cccccccccccccccccccccccccccccccc';
    const carol = 'dddddddddddddddddddddddddddddddd';
    // Newest-first as upsertRrcOpenDm would store after bob then alice then carol opens.
    saveRrcOpenDms(hubA, [
      { identity_hash: carol, nickname: 'Carol' },
      { identity_hash: bob, nickname: 'Bob' },
      { identity_hash: alice, nickname: 'Alice' },
    ]);
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    for (const dm of loadRrcOpenDms(hubA)) {
      store.openDm(dm, hubA, { focus: false, persist: false });
    }
    expect(loadRrcOpenDms(hubA).map((d) => d.identity_hash)).toEqual([carol, bob, alice]);
    expect(useRrcSessionStore.getState().rooms.has(`@${carol}`)).toBe(true);
    expect(useRrcSessionStore.getState().rooms.has(`@${bob}`)).toBe(true);
    expect(useRrcSessionStore.getState().rooms.has(`@${alice}`)).toBe(true);
  });

  it('appends messages and bumps unread for inactive rooms', () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', '28c7c1a68c735693aa8e6b8193ed44b2', 'Community');
    store.roomJoined('#lobby');
    store.setActiveRoom('#other');
    store.addMessage(
      {
        id: '1',
        room: '#lobby',
        kind: 'msg',
        body: 'hi',
        sender_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        timestamp: 1,
      },
      { bumpUnread: true },
    );
    expect(useRrcSessionStore.getState().messagesForActiveRoom()).toHaveLength(0);
    expect(
      useRrcSessionStore
        .getState()
        .messages.get(useRrcSessionStore.getState().roomMessageKey('#lobby')!),
    ).toHaveLength(1);
    expect(useRrcSessionStore.getState().unreadByRoom.get('lobby')).toBe(1);
    expect(useRrcSessionStore.getState().totalUnread()).toBe(1);
    expect(useRrcSessionStore.getState().unreadForHub('28c7c1a68c735693aa8e6b8193ed44b2')).toBe(1);
  });

  it('bumps unread for active room when RRC panel is not focused', () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', '28c7c1a68c735693aa8e6b8193ed44b2', 'Community');
    store.roomJoined('#lobby');
    store.setActiveRoom('#lobby');
    store.setRrcPanelFocused(false);
    store.addMessage(
      {
        id: '1',
        room: '#lobby',
        kind: 'msg',
        body: 'hi',
        sender_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        timestamp: 1,
      },
      { bumpUnread: true },
    );
    expect(useRrcSessionStore.getState().unreadByRoom.get('lobby')).toBe(1);
    expect(useRrcSessionStore.getState().totalUnread()).toBe(1);
  });

  it('does not bump unread while the focused room is reading latest', () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', '28c7c1a68c735693aa8e6b8193ed44b2', 'Community');
    store.roomJoined('#lobby');
    store.setActiveRoom('#lobby');
    store.setRrcPanelFocused(true);
    store.setRrcReadingLatest('28c7c1a68c735693aa8e6b8193ed44b2', '#lobby', true);
    store.addMessage(
      {
        id: '1',
        room: '#lobby',
        kind: 'msg',
        body: 'hi',
        sender_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        timestamp: 1,
      },
      { bumpUnread: true },
    );
    expect(useRrcSessionStore.getState().unreadByRoom.get('lobby')).toBeUndefined();
    expect(useRrcSessionStore.getState().totalUnread()).toBe(0);
  });

  describe.each(['linux', 'darwin', 'win32'] as const)('background unread on %s', (platform) => {
    it.each([
      { hidden: false, focused: false },
      { hidden: true, focused: true },
    ])(
      'counts selected-room traffic when $hidden hidden / $focused focused',
      ({ hidden, focused }) => {
        vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
        vi.spyOn(document, 'hasFocus').mockReturnValue(focused);
        vi.spyOn(document, 'hidden', 'get').mockReturnValue(hidden);
        const store = useRrcSessionStore.getState();
        const hub = '28c7c1a68c735693aa8e6b8193ed44b2';
        store.applyStatus('active', hub, 'Community');
        store.roomJoined('#lobby');
        store.setActiveRoom('#lobby');
        store.setRrcPanelFocused(true);
        store.addMessage(
          {
            id: 'background-room-message',
            room: '#lobby',
            kind: 'msg',
            body: 'Unread while the app is in the background',
            sender_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
            timestamp: 1,
          },
          { bumpUnread: true },
        );
        expect(useRrcSessionStore.getState().unreadByRoom.get('lobby')).toBe(1);
        expect(useRrcSessionStore.getState().unreadForHub(hub)).toBe(1);
        expect(useRrcSessionStore.getState().totalUnread()).toBe(1);
      },
    );
  });

  it('stashes hub unread across disconnect wipe', () => {
    const store = useRrcSessionStore.getState();
    const hub = '28c7c1a68c735693aa8e6b8193ed44b2';
    store.applyStatus('active', hub, 'Community');
    store.roomJoined('#lobby');
    store.setActiveRoom('#other');
    store.addMessage(
      {
        id: '1',
        room: '#lobby',
        kind: 'msg',
        body: 'hi',
        sender_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        timestamp: 1,
      },
      { bumpUnread: true },
    );
    store.applyStatus('disconnected');
    expect(useRrcSessionStore.getState().unreadByRoom.size).toBe(0);
    expect(useRrcSessionStore.getState().unreadForHub(hub)).toBe(1);
    expect(useRrcSessionStore.getState().totalUnread()).toBe(1);
  });

  it('clearUnread drops live room counts and stashed unreadByHub for the hub', () => {
    const store = useRrcSessionStore.getState();
    const hub = '28c7c1a68c735693aa8e6b8193ed44b2';
    store.applyStatus('active', hub, 'Community');
    store.roomJoined('#lobby');
    store.setActiveRoom('#lobby');
    store.setRrcPanelFocused(false);
    store.addMessage(
      {
        id: '1',
        room: '#lobby',
        kind: 'msg',
        body: 'hi',
        sender_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        timestamp: 1,
      },
      { bumpUnread: true },
    );
    useRrcSessionStore.setState({
      unreadByHub: new Map([[hub, 17]]),
    });
    expect(useRrcSessionStore.getState().totalUnread()).toBe(18);

    store.clearUnread('#lobby', hub);

    expect(useRrcSessionStore.getState().unreadByRoom.get('lobby')).toBeUndefined();
    expect(useRrcSessionStore.getState().unreadByHub.get(hub)).toBeUndefined();
    expect(useRrcSessionStore.getState().unreadForHub(hub)).toBe(0);
    expect(useRrcSessionStore.getState().totalUnread()).toBe(0);
  });

  it('selectRrcActiveRoomMessages tracks the focused hub active room bucket', () => {
    const store = useRrcSessionStore.getState();
    const hub = '28c7c1a68c735693aa8e6b8193ed44b2';
    store.applyStatus('active', hub, 'Community');
    store.roomJoined('#lobby');
    store.setActiveRoom('#lobby');
    expect(selectRrcActiveRoomMessages(useRrcSessionStore.getState())).toEqual([]);

    store.addMessage({
      id: '1',
      room: '#lobby',
      kind: 'msg',
      body: 'live',
      timestamp: 1,
    });
    expect(selectRrcActiveRoomMessages(useRrcSessionStore.getState()).map((m) => m.id)).toEqual([
      '1',
    ]);

    store.mergeHistoryMessages(hub, '#lobby', [
      {
        id: 'hist',
        room: 'lobby',
        kind: 'msg',
        body: 'sqlite',
        timestamp: 0,
      },
    ]);
    expect(selectRrcActiveRoomMessages(useRrcSessionStore.getState()).map((m) => m.id)).toEqual([
      'hist',
      '1',
    ]);
  });

  it('does not bump unread for self echo', () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', '28c7c1a68c735693aa8e6b8193ed44b2', 'Community');
    store.roomJoined('#lobby');
    store.setActiveRoom('#other');
    store.addMessage(
      {
        id: '1',
        room: '#lobby',
        kind: 'msg',
        body: 'hi',
        sender_hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        timestamp: 1,
      },
      { bumpUnread: true },
    );
    expect(useRrcSessionStore.getState().unreadByRoom.get('lobby')).toBeUndefined();
  });

  it('isolates messages across hubs with the same room name, and focus switch preserves both', () => {
    const hubA = '11111111111111111111111111111111';
    const hubB = '22222222222222222222222222222222';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'HubA');
    store.roomJoined('#lobby');
    store.setActiveRoom('#lobby');
    store.addMessage({
      id: 'a1',
      room: '#lobby',
      kind: 'msg',
      body: 'from A',
      timestamp: 1,
    });
    expect(store.messagesForActiveRoom()).toHaveLength(1);

    // Focus hub B (as RrcPanel.handleConnect does) before its own applyStatus arrives.
    store.setFocusedHub(hubB);
    store.applyStatus('connecting', hubB, 'HubB');
    store.applyStatus('active', hubB, 'HubB');
    store.roomJoined('#lobby');
    store.setActiveRoom('#lobby');
    expect(useRrcSessionStore.getState().messagesForActiveRoom()).toHaveLength(0);
    useRrcSessionStore.getState().addMessage({
      id: 'b1',
      room: '#lobby',
      kind: 'msg',
      body: 'from B',
      timestamp: 2,
    });
    expect(useRrcSessionStore.getState().messagesForActiveRoom()).toHaveLength(1);
    expect(useRrcSessionStore.getState().messagesForActiveRoom()[0]?.body).toBe('from B');

    // Switching focus back to hub A must not have lost its room or message history.
    useRrcSessionStore.getState().setFocusedHub(hubA);
    const back = useRrcSessionStore.getState();
    expect(back.rooms.has('#lobby')).toBe(true);
    expect(back.activeRoom).toBe('#lobby');
    expect(back.messagesForActiveRoom()).toHaveLength(1);
    expect(back.messagesForActiveRoom()[0]?.body).toBe('from A');

    // Hub B is untouched by the round-trip.
    expect(back.sessionsByHub.get(hubB)?.rooms.has('#lobby')).toBe(true);
    expect(back.sessionsByHub.get(hubB)?.status).toBe('active');
  });

  it('disconnecting one hub leaves the other connected', () => {
    const hubA = '11111111111111111111111111111111';
    const hubB = '22222222222222222222222222222222';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'HubA');
    store.roomJoined('#lobby');
    store.setFocusedHub(hubB);
    store.applyStatus('active', hubB, 'HubB');
    store.roomJoined('#ops');

    store.clearHubSession(hubA);

    const state = useRrcSessionStore.getState();
    expect(state.sessionsByHub.has(hubA)).toBe(false);
    expect(state.sessionsByHub.has(hubB)).toBe(true);
    // Hub B was not the removed hub, so focus and its mirror stay put.
    expect(state.focusedHubHash).toBe(hubB);
    expect(state.status).toBe('active');
    expect(state.rooms.has('#ops')).toBe(true);
  });

  it('applyStatus connecting for hub B does not wipe hub A', () => {
    const hubA = '11111111111111111111111111111111';
    const hubB = '22222222222222222222222222222222';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'HubA');
    store.roomJoined('#lobby');
    store.addMessage({ id: 'a1', room: '#lobby', kind: 'msg', body: 'from A', timestamp: 1 });

    // No setFocusedHub call here — a background WS `rrc.connected` for hub B must not steal focus.
    store.applyStatus('connecting', hubB, 'HubB');

    const state = useRrcSessionStore.getState();
    expect(state.focusedHubHash).toBe(hubA);
    expect(state.status).toBe('active');
    expect(state.hubName).toBe('HubA');
    expect(state.rooms.has('#lobby')).toBe(true);
    expect(state.messages.get(state.roomMessageKey('#lobby')!)).toHaveLength(1);
    expect(state.sessionsByHub.get(hubB)?.status).toBe('connecting');
    expect(state.sessionsByHub.get(hubA)?.rooms.has('#lobby')).toBe(true);
  });

  it('dedupes by wire message id', () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', '28c7c1a68c735693aa8e6b8193ed44b2', 'Community');
    store.roomJoined('#lobby');
    store.setActiveRoom('#lobby');
    store.addMessage({ id: 'same', room: '#lobby', kind: 'msg', body: 'hi', timestamp: 1 });
    store.addMessage({ id: 'same', room: '#lobby', kind: 'msg', body: 'hi', timestamp: 1 });
    expect(store.messagesForActiveRoom()).toHaveLength(1);
  });

  it('clears session on disconnect', () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', 'abc', 'Hub');
    store.roomJoined('#lobby');
    store.addMessage({
      id: '1',
      room: '#lobby',
      kind: 'msg',
      body: 'hi',
      timestamp: 1,
    });
    store.clearSession();
    expect(useRrcSessionStore.getState().status).toBe('disconnected');
    expect(useRrcSessionStore.getState().rooms.size).toBe(0);
    expect(useRrcSessionStore.getState().messages.size).toBe(0);
  });

  it('stores listed rooms and topics from /list parse', () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', '28c7c1a68c735693aa8e6b8193ed44b2', 'Community');
    store.setListedRooms([{ name: '#lobby', topic: 'hello' }, { name: '#general' }]);
    expect(useRrcSessionStore.getState().listedRooms).toHaveLength(2);
    store.roomJoined('#lobby');
    store.setRoomTopic('#lobby', 'updated');
    expect(useRrcSessionStore.getState().rooms.get('#lobby')?.topic).toBe('updated');
  });

  it('accumulates chunked /list header then room-row notices', () => {
    const hub = '28c7c1a68c735693aa8e6b8193ed44b2';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hub, 'Community');
    store.beginListedRoomsDirectory(hub);
    expect(store.isListedRoomsDirectoryOpen(hub)).toBe(true);
    expect(useRrcSessionStore.getState().listedRooms).toEqual([]);
    store.appendListedRooms([{ name: 'catfacts', topic: 'Cat Facts!' }], hub);
    store.appendListedRooms([{ name: 'general' }], hub);
    expect(useRrcSessionStore.getState().listedRooms).toEqual([
      { name: 'catfacts', topic: 'Cat Facts!' },
      { name: 'general' },
    ]);
    store.endListedRoomsDirectory(hub);
    expect(useRrcSessionStore.getState().isListedRoomsDirectoryOpen(hub)).toBe(false);
  });

  it('distinguishes forced part from voluntary part intent', () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', '28c7c1a68c735693aa8e6b8193ed44b2', 'Community');
    store.roomJoined('#lobby');
    store.setActiveRoom('#lobby');
    store.addMessage({
      id: '1',
      room: '#lobby',
      kind: 'msg',
      body: 'hi',
      timestamp: 1,
    });
    store.markPartIntent('#lobby');
    expect(useRrcSessionStore.getState().partIntentRooms.has('lobby')).toBe(true);
    store.roomParted('#lobby');
    expect(useRrcSessionStore.getState().rooms.has('#lobby')).toBe(false);
    expect(useRrcSessionStore.getState().partIntentRooms.has('lobby')).toBe(false);

    store.roomJoined('#ops');
    store.setActiveRoom('#ops');
    store.addMessage({
      id: '2',
      room: '#ops',
      kind: 'msg',
      body: 'secret',
      timestamp: 2,
    });
    const key = useRrcSessionStore.getState().roomMessageKey('#ops')!;
    store.roomParted('#ops', { forced: true });
    expect(useRrcSessionStore.getState().rooms.has('#ops')).toBe(false);
    expect(useRrcSessionStore.getState().messages.get(key)?.[0]?.body).toBe('secret');
  });

  it('clears the room hydration marker when a voluntary PART deletes the transcript', () => {
    const hub = '28c7c1a68c735693aa8e6b8193ed44b2';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hub, 'Community');
    store.roomJoined('#lobby');
    store.setActiveRoom('#lobby');
    store.addMessage({
      id: '1',
      room: '#lobby',
      kind: 'msg',
      body: 'saved history',
      timestamp: 1,
    });
    const key = useRrcSessionStore.getState().roomMessageKey('#lobby')!;
    markHydratedRrcRoomKey(key);

    store.roomParted('#lobby');

    expect(useRrcSessionStore.getState().messages.has(key)).toBe(false);
    expect(hasHydratedRrcRoomKey(key)).toBe(false);
  });

  it('preserves /who roster when a later empty JOINED arrives', () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', '28c7c1a68c735693aa8e6b8193ed44b2', 'Community');
    store.roomJoined('lobby', []);
    store.mergeRoomMembers(
      'lobby',
      [
        { identity_hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', nickname: 'Alice' },
        { identity_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', nickname: 'Bob' },
      ],
      'replace',
    );
    expect(useRrcSessionStore.getState().rooms.get('lobby')?.members).toHaveLength(2);
    // Peer join notify with empty body (rrcd include_joined_member_list=false)
    store.roomJoined('lobby', []);
    expect(useRrcSessionStore.getState().rooms.get('lobby')?.members).toHaveLength(2);
  });

  it('merges non-empty JOINED presence into existing roster', () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', '28c7c1a68c735693aa8e6b8193ed44b2', 'Community');
    store.roomJoined('lobby', [
      { identity_hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', nickname: 'Alice' },
    ]);
    store.roomJoined('lobby', [
      { identity_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', nickname: 'Bob' },
    ]);
    const members = useRrcSessionStore.getState().rooms.get('lobby')?.members ?? [];
    expect(members).toHaveLength(2);
    expect(members.map((m) => m.nickname).sort()).toEqual(['Alice', 'Bob']);
  });

  it('removes peer PARTED members from nicklist (EX1 fanout)', () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', '28c7c1a68c735693aa8e6b8193ed44b2', 'Community');
    store.roomJoined('lobby', [
      { identity_hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', nickname: 'Alice' },
      { identity_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', nickname: 'Bob' },
    ]);
    store.removeRoomMembers('lobby', [
      { identity_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', nickname: 'Bob' },
    ]);
    const members = useRrcSessionStore.getState().rooms.get('lobby')?.members ?? [];
    expect(members).toHaveLength(1);
    expect(members[0]?.nickname).toBe('Alice');
  });

  it('coalesces #general and general into one joined room', () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', '28c7c1a68c735693aa8e6b8193ed44b2', 'Community');
    store.roomJoined('#general', [
      { identity_hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', nickname: 'Alice' },
    ]);
    store.roomJoined('general', [
      { identity_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', nickname: 'Bob' },
    ]);
    const state = useRrcSessionStore.getState();
    expect(state.rooms.size).toBe(1);
    // Keep the first JOIN spelling so PART matches the wire room.
    expect(state.rooms.has('#general')).toBe(true);
    expect(state.rooms.get('#general')?.members).toHaveLength(2);
    store.setActiveRoom('general');
    expect(useRrcSessionStore.getState().activeRoom).toBe('#general');
  });

  it('preserves full hashes and nicks when /who replace uses prefixes', () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', '28c7c1a68c735693aa8e6b8193ed44b2', 'Community');
    store.roomJoined('lobby');
    store.mergeRoomMembers(
      'lobby',
      [{ identity_hash: 'aabbccddeeff00112233445566778899', nickname: 'Alice' }],
      'merge',
    );
    store.mergeRoomMembers(
      'lobby',
      [
        { identity_hash: 'aabbccddeeff', nickname: 'Anonymous' },
        { identity_hash: 'bbbbbbbbbbbb', nickname: 'Bob' },
      ],
      'replace',
    );
    const members = useRrcSessionStore.getState().rooms.get('lobby')?.members ?? [];
    expect(members).toEqual([
      { identity_hash: 'aabbccddeeff00112233445566778899', nickname: 'Alice' },
      { identity_hash: 'bbbbbbbbbbbb', nickname: 'Bob' },
    ]);
  });

  it('drops departed nicks on authoritative /who replace', () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', '28c7c1a68c735693aa8e6b8193ed44b2', 'Community');
    store.roomJoined('lobby');
    store.mergeRoomMembers(
      'lobby',
      [
        { identity_hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', nickname: 'Alice' },
        { identity_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', nickname: 'Bob' },
      ],
      'replace',
    );
    store.mergeRoomMembers(
      'lobby',
      [{ identity_hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', nickname: 'Alice' }],
      'replace',
    );
    expect(useRrcSessionStore.getState().rooms.get('lobby')?.members).toEqual([
      { identity_hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', nickname: 'Alice' },
    ]);
  });

  it('drops consecutive duplicate notice bodies', () => {
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', '28c7c1a68c735693aa8e6b8193ed44b2', 'Community');
    store.roomJoined('general');
    store.setActiveRoom('general');
    const notice = {
      room: 'general',
      kind: 'notice' as const,
      body: 'room general: registered; mode=+nrt; topic=(none)',
      timestamp: 1,
    };
    store.addMessage({ ...notice, id: 'a' });
    store.addMessage({ ...notice, id: 'b' });
    expect(
      useRrcSessionStore
        .getState()
        .messages.get(useRrcSessionStore.getState().roomMessageKey('general')!),
    ).toHaveLength(1);
  });

  it('keeps consecutive DM reactions with the same emoji', () => {
    const store = useRrcSessionStore.getState();
    const peer = 'dd'.repeat(16);
    store.applyStatus('active', '28c7c1a68c735693aa8e6b8193ed44b2', 'Community');
    store.openDm({ identity_hash: peer, nickname: 'Alice' });
    const reaction = { room: `@${peer}`, kind: 'notice' as const, body: '👍', timestamp: 1 };
    store.addMessage({ ...reaction, id: '1111111111111111', react_to: 'aa'.repeat(8) });
    store.addMessage({ ...reaction, id: '2222222222222222', react_to: 'bb'.repeat(8) });
    expect(
      useRrcSessionStore
        .getState()
        .messages.get(useRrcSessionStore.getState().roomMessageKey(`@${peer}`)!),
    ).toHaveLength(2);
  });

  it('refocuses and stashes unread when the focused hub is removed', () => {
    const store = useRrcSessionStore.getState();
    const hubA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const hubB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('#lobby');
    store.setActiveRoom('#other');
    store.addMessage(
      {
        id: '1',
        room: '#lobby',
        kind: 'msg',
        body: 'hi',
        sender_hash: 'cccccccccccccccccccccccccccccccc',
        timestamp: 1,
      },
      { bumpUnread: true },
    );
    store.applyStatus('active', hubB, 'Hub B');
    store.setFocusedHub(hubA);
    store.clearHubSession(hubA);
    const state = useRrcSessionStore.getState();
    expect(state.focusedHubHash).toBe(hubB);
    expect(state.sessionsByHub.has(hubA)).toBe(false);
    expect(state.sessionsByHub.get(hubB)?.status).toBe('active');
    expect(state.unreadForHub(hubA)).toBe(1);
  });

  it('routes background-hub room ops without changing the focused mirror', () => {
    const store = useRrcSessionStore.getState();
    const hubA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const hubB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('#alpha');
    store.setActiveRoom('#alpha');
    store.applyStatus('active', hubB, 'Hub B');
    store.roomJoined('#beta', undefined, hubB);
    store.setFocusedHub(hubA);
    store.setActiveRoom('#alpha');
    store.addMessage(
      {
        id: 'bg-1',
        room: '#beta',
        kind: 'msg',
        body: 'from B',
        sender_hash: 'cccccccccccccccccccccccccccccccc',
        timestamp: 1,
      },
      { bumpUnread: true, hubDestHash: hubB },
    );
    const state = useRrcSessionStore.getState();
    expect(state.focusedHubHash).toBe(hubA);
    expect(state.activeRoom).toBe('#alpha');
    expect(state.rooms.has('#alpha')).toBe(true);
    expect(state.sessionsByHub.get(hubB)?.rooms.has('#beta')).toBe(true);
    expect(state.unreadForHub(hubB)).toBe(1);
    expect(state.unreadForHub(hubA)).toBe(0);
  });

  it('persists new messages via IPC and merges history without duplicating ids', () => {
    const hub = '28c7c1a68c735693aa8e6b8193ed44b2';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hub, 'Community');
    store.roomJoined('#lobby');
    store.setActiveRoom('#lobby');
    store.addMessage({
      id: 'live-1',
      room: '#lobby',
      kind: 'msg',
      body: 'live',
      timestamp: 200,
    });
    expect(window.electronAPI.db.insertRrcMessage).toHaveBeenCalledWith(
      expect.objectContaining({ message_id: 'live-1', hub_hash: hub, room: 'lobby' }),
    );

    store.mergeHistoryMessages(hub, 'lobby', [
      { id: 'hist-1', room: 'lobby', kind: 'msg', body: 'old', timestamp: 100 },
      { id: 'live-1', room: 'lobby', kind: 'msg', body: 'live-dup', timestamp: 200 },
    ]);
    const list = useRrcSessionStore.getState().messages.get(`${hub}::lobby`)!;
    expect(list.map((m) => m.id)).toEqual(['hist-1', 'live-1']);
    expect(list[1]?.body).toBe('live');
  });

  // A hub can deliver a saved line again before its history loads; the live copy then took a new
  // receipt. The saved row is the same line, so its receipt (or none, for a line saved before
  // receipt times were kept) wins and the line goes back to its place.
  it('takes the saved receipt for a live copy when its history row loads', () => {
    const hub = '28c7c1a68c735693aa8e6b8193ed44b2';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hub, 'Community');
    store.roomJoined('#lobby');
    store.setActiveRoom('#lobby');
    for (const [id, body, timestamp, receivedAt] of [
      ['early', 'first', 100, 1_000],
      ['again', 'seen again', 150, 5_000],
      ['old', 'saved before receipts', 90, 6_000],
    ] as const)
      store.addMessage({ id, room: '#lobby', kind: 'msg', body, timestamp, receivedAt });

    store.mergeHistoryMessages(hub, 'lobby', [
      {
        id: 'again',
        room: 'lobby',
        kind: 'msg',
        body: 'seen again',
        timestamp: 150,
        receivedAt: 500,
      },
      { id: 'old', room: 'lobby', kind: 'msg', body: 'saved before receipts', timestamp: 90 },
    ]);

    const list = useRrcSessionStore.getState().messages.get(`${hub}::lobby`)!;
    expect(list.map((m) => m.id)).toEqual(['old', 'again', 'early']);
    expect(list.map((m) => m.receivedAt)).toEqual([undefined, 500, 1_000]);
  });

  // The inactive-panel notification takes the newest lines by arrival. A line without a receipt
  // reached this app before every line that has one, whatever its sender's clock says.
  it('never lets a line without a receipt take the newest-arrival notification slot', () => {
    const hub = '28c7c1a68c735693aa8e6b8193ed44b2';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hub, 'Community');
    store.roomJoined('#lobby');
    const fastClock = Date.now() + 3_600_000;
    // An old line from a fast-clock sender, delivered again before its history row loads.
    store.addMessage({
      id: 'old',
      room: '#lobby',
      kind: 'msg',
      body: 'fast clock',
      timestamp: fastClock,
      receivedAt: 1_000,
    });
    store.addMessage({
      id: 'new',
      room: '#lobby',
      kind: 'msg',
      body: 'new mention',
      timestamp: 100,
      receivedAt: 2_000,
    });
    store.mergeHistoryMessages(hub, 'lobby', [
      { id: 'old', room: 'lobby', kind: 'msg', body: 'fast clock', timestamp: fastClock },
    ]);

    const list = useRrcSessionStore.getState().messages.get(`${hub}::lobby`)!;
    expect(list.find((m) => m.id === 'old')?.receivedAt).toBeUndefined();
    expect(newestRrcMessagesByArrival(list, 1).map((m) => m.id)).toEqual(['new']);
    expect(newestRrcMessagesByArrival(list, 2).map((m) => m.id)).toEqual(['old', 'new']);
  });

  it('shows the first /who NOTICE and suppresses later snapshots while updating roster', () => {
    const hub = '28c7c1a68c735693aa8e6b8193ed44b2';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hub, 'Community');
    store.roomJoined('general');
    store.setActiveRoom('general');
    store.mergeRoomMembers(
      'general',
      [{ identity_hash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', nickname: 'Alice' }],
      'replace',
    );
    expect(store.consumeWhoTranscriptSlot('general')).toBe(true);
    store.addMessage({
      id: 'who-1',
      room: 'general',
      kind: 'notice',
      body: 'members in general: Alice (aaaaaaaaaaaa)',
      timestamp: 1,
    });
    store.mergeRoomMembers(
      'general',
      [{ identity_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', nickname: 'Bob' }],
      'replace',
    );
    expect(useRrcSessionStore.getState().consumeWhoTranscriptSlot('general')).toBe(false);
    const key = useRrcSessionStore.getState().roomMessageKey('general', hub)!;
    expect(useRrcSessionStore.getState().messages.get(key)).toHaveLength(1);
    expect(useRrcSessionStore.getState().rooms.get('general')?.members).toEqual([
      { identity_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', nickname: 'Bob' },
    ]);
  });

  it('resets /who gates on part for that room only', () => {
    const hub = '28c7c1a68c735693aa8e6b8193ed44b2';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hub, 'Community');
    store.roomJoined('general');
    store.roomJoined('lobby');
    expect(store.markWhoRequested('general')).toBe(true);
    expect(store.consumeWhoTranscriptSlot('general')).toBe(true);
    expect(store.markWhoRequested('lobby')).toBe(true);
    expect(store.consumeWhoTranscriptSlot('lobby')).toBe(true);
    store.roomParted('general');
    expect(useRrcSessionStore.getState().markWhoRequested('general')).toBe(true);
    expect(useRrcSessionStore.getState().consumeWhoTranscriptSlot('general')).toBe(true);
    expect(useRrcSessionStore.getState().markWhoRequested('lobby')).toBe(false);
    expect(useRrcSessionStore.getState().consumeWhoTranscriptSlot('lobby')).toBe(false);
  });

  it('keeps /who gates and rooms across reconnecting → active', () => {
    const hub = '28c7c1a68c735693aa8e6b8193ed44b2';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hub, 'Community');
    store.roomJoined('general');
    expect(store.markWhoRequested('general')).toBe(true);
    expect(store.consumeWhoTranscriptSlot('general')).toBe(true);
    store.applyStatus('reconnecting', hub);
    store.applyStatus('active', hub, 'Community');
    const session = useRrcSessionStore.getState().sessionsByHub.get(hub);
    expect(session?.rooms.has('general')).toBe(true);
    expect(session?.whoRequestedRooms.has('general')).toBe(true);
    expect(session?.whoTranscriptShownRooms.has('general')).toBe(true);
    expect(useRrcSessionStore.getState().markWhoRequested('general')).toBe(false);
    expect(useRrcSessionStore.getState().consumeWhoTranscriptSlot('general')).toBe(false);
  });

  it('re-arms auto /who when a reconnect re-runs the handshake', () => {
    const hub = '28c7c1a68c735693aa8e6b8193ed44b2';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hub, 'Community');
    store.roomJoined('general');
    expect(store.markWhoRequested('general')).toBe(true);
    expect(store.consumeWhoTranscriptSlot('general')).toBe(true);
    store.applyStatus('reconnecting', hub);
    store.applyStatus('awaiting_welcome', hub);
    store.applyStatus('active', hub, 'Community');
    const session = useRrcSessionStore.getState().sessionsByHub.get(hub);
    expect(session?.rooms.has('general')).toBe(true);
    // Roster refresh is re-armed, but the NOTICE stays out of the transcript.
    expect(useRrcSessionStore.getState().markWhoRequested('general')).toBe(true);
    expect(useRrcSessionStore.getState().consumeWhoTranscriptSlot('general')).toBe(false);
  });

  it('drops /who gates on clearHubSession so a new connection can show one roster', () => {
    const hub = '28c7c1a68c735693aa8e6b8193ed44b2';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hub, 'Community');
    store.roomJoined('general');
    expect(store.markWhoRequested('general')).toBe(true);
    expect(store.consumeWhoTranscriptSlot('general')).toBe(true);
    store.clearHubSession(hub);
    store.applyStatus('active', hub, 'Community');
    expect(useRrcSessionStore.getState().markWhoRequested('general')).toBe(true);
    expect(useRrcSessionStore.getState().consumeWhoTranscriptSlot('general')).toBe(true);
  });

  it('keeps independent /who slots per hub and per room', () => {
    const hubA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const hubB = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hubA, 'Hub A');
    store.roomJoined('general', undefined, hubA);
    expect(store.markWhoRequested('general', hubA)).toBe(true);
    expect(store.consumeWhoTranscriptSlot('general', hubA)).toBe(true);
    store.applyStatus('active', hubB, 'Hub B');
    store.roomJoined('general', undefined, hubB);
    expect(store.markWhoRequested('general', hubB)).toBe(true);
    expect(store.consumeWhoTranscriptSlot('general', hubB)).toBe(true);
    expect(store.markWhoRequested('general', hubA)).toBe(false);
    expect(store.consumeWhoTranscriptSlot('general', hubA)).toBe(false);
  });

  it('releaseWhoRequested allows a later auto /who', () => {
    const hub = '28c7c1a68c735693aa8e6b8193ed44b2';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hub, 'Community');
    store.roomJoined('general');
    expect(store.markWhoRequested('general')).toBe(true);
    expect(store.markWhoRequested('general')).toBe(false);
    store.releaseWhoRequested('general');
    expect(useRrcSessionStore.getState().markWhoRequested('general')).toBe(true);
  });

  it('shows a later /who NOTICE after reserveWhoTranscriptForce', () => {
    const hub = '28c7c1a68c735693aa8e6b8193ed44b2';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hub, 'Community');
    store.roomJoined('general');
    expect(store.consumeWhoTranscriptSlot('general')).toBe(true);
    expect(store.consumeWhoTranscriptSlot('general')).toBe(false);
    store.reserveWhoTranscriptForce('general');
    expect(useRrcSessionStore.getState().consumeWhoTranscriptSlot('general')).toBe(true);
    expect(useRrcSessionStore.getState().consumeWhoTranscriptSlot('general')).toBe(false);
  });

  it('releaseWhoTranscriptForce drops a pending forced snapshot', () => {
    const hub = '28c7c1a68c735693aa8e6b8193ed44b2';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hub, 'Community');
    store.roomJoined('general');
    expect(store.consumeWhoTranscriptSlot('general')).toBe(true);
    store.reserveWhoTranscriptForce('general');
    store.releaseWhoTranscriptForce('general');
    expect(useRrcSessionStore.getState().consumeWhoTranscriptSlot('general')).toBe(false);
  });

  it('tracks whoReplyPending mark/clear/has with room-key tolerance', () => {
    const hub = '28c7c1a68c735693aa8e6b8193ed44b2';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hub, 'Community');
    store.roomJoined('general');
    expect(store.hasWhoReplyPending('general')).toBe(false);
    store.markWhoReplyPending('general');
    expect(store.hasWhoReplyPending('general')).toBe(true);
    expect(store.hasWhoReplyPending('#general')).toBe(true);
    store.markWhoReplyPending('general'); // idempotent
    store.clearWhoReplyPending('#general');
    expect(useRrcSessionStore.getState().hasWhoReplyPending('general')).toBe(false);
  });

  it('clears whoReplyPending on part', () => {
    const hub = '28c7c1a68c735693aa8e6b8193ed44b2';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hub, 'Community');
    store.roomJoined('general');
    store.markWhoReplyPending('general');
    store.roomParted('general');
    expect(useRrcSessionStore.getState().hasWhoReplyPending('general')).toBe(false);
  });

  it('resets whoReplyPending on re-handshake so a re-armed auto /who can mark again', () => {
    const hub = '28c7c1a68c735693aa8e6b8193ed44b2';
    const store = useRrcSessionStore.getState();
    store.applyStatus('active', hub, 'Community');
    store.roomJoined('general');
    store.markWhoReplyPending('general');
    expect(store.hasWhoReplyPending('general')).toBe(true);
    store.applyStatus('reconnecting', hub);
    store.applyStatus('awaiting_welcome', hub);
    store.applyStatus('active', hub, 'Community');
    expect(useRrcSessionStore.getState().hasWhoReplyPending('general')).toBe(false);
    useRrcSessionStore.getState().markWhoReplyPending('general');
    expect(useRrcSessionStore.getState().hasWhoReplyPending('general')).toBe(true);
  });

  describe('last opened room across restarts', () => {
    const hub = '28c7c1a68c735693aa8e6b8193ed44b2';
    const peer = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

    beforeEach(() => {
      clearRrcActiveRoom(hub);
      resetRrcRememberedRoomForTests();
    });

    /** A restart: the session is gone, the hub comes back and re-JOINs its rooms in its order. */
    function restart(...rooms: string[]) {
      const store = useRrcSessionStore.getState();
      store.clearSession();
      resetRrcRememberedRoomForTests();
      store.applyStatus('active', hub, 'Ratspeak');
      for (const room of rooms) store.roomJoined(room, [], hub);
    }

    it('returns to the room the user last opened, not the first one the hub joins', () => {
      restart('#ratspeak', '#colorado');
      expect(useRrcSessionStore.getState().activeRoom).toBe('#ratspeak');
      useRrcSessionStore.getState().setActiveRoom('#colorado', hub);

      restart('#ratspeak', '#colorado');
      expect(useRrcSessionStore.getState().activeRoom).toBe('#colorado');
    });

    it('keeps the automatic first room and the hub stream out of storage', () => {
      restart('#ratspeak');
      useRrcSessionStore.getState().setActiveRoom('[hub]', hub);
      expect(loadRrcActiveRoom(hub)).toBeNull();
    });

    it('returns to a DM the user last opened', () => {
      restart('#ratspeak');
      useRrcSessionStore.getState().openDm({ identity_hash: peer, nickname: 'Zeva' }, hub);

      restart('#ratspeak');
      expect(useRrcSessionStore.getState().activeRoom).toBe('#ratspeak');
      // RrcPanel restores open DMs without focusing them; the remembered one still wins.
      useRrcSessionStore
        .getState()
        .openDm({ identity_hash: peer, nickname: 'Zeva' }, hub, { focus: false, persist: false });
      expect(useRrcSessionStore.getState().activeRoom).toBe(`@${peer}`);
    });

    it('restores once per run, so a re-JOIN after a link flap leaves the reader in place', () => {
      restart('#ratspeak', '#colorado');
      useRrcSessionStore.getState().setActiveRoom('#colorado', hub);
      restart('#ratspeak', '#colorado');
      expect(useRrcSessionStore.getState().activeRoom).toBe('#colorado');

      useRrcSessionStore.getState().setActiveRoom('[hub]', hub);
      useRrcSessionStore.getState().roomJoined('#colorado', [], hub);
      expect(useRrcSessionStore.getState().activeRoom).toBe('[hub]');
    });

    it('never lets an inbound whisper take focus, even for a DM the user closed', () => {
      restart('#lobby');
      const store = useRrcSessionStore.getState();
      store.openDm({ identity_hash: peer, nickname: 'Alice' }, hub);
      store.closeDm(peer, hub);
      expect(useRrcSessionStore.getState().activeRoom).toBe('#lobby');
      expect(loadRrcActiveRoom(hub)).toBeNull();

      store.openDm({ identity_hash: peer, nickname: 'Alice' }, hub, { focus: false });
      expect(useRrcSessionStore.getState().activeRoom).toBe('#lobby');
    });

    it('keeps an inbound whisper from restoring the remembered DM at startup', () => {
      restart('#lobby');
      useRrcSessionStore.getState().openDm({ identity_hash: peer, nickname: 'Alice' }, hub);
      restart('#lobby');
      useRrcSessionStore
        .getState()
        .openDm({ identity_hash: peer, nickname: 'Alice' }, hub, { focus: false });
      expect(useRrcSessionStore.getState().activeRoom).toBe('#lobby');
    });
  });
});
