import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  activeChannelStorageKey,
  activeDmStorageKey,
  clearDraft,
  clearFloodScopeOverride,
  clearPersistedRoomsLastRead,
  draftsStorageKey,
  ensureMeshcomChatLastReadSanitized,
  ensureMeshcoreChatLastReadSanitized,
  FLOOD_SCOPE_OVERRIDE_UNSCOPED,
  floodScopeOverridesStorageKey,
  getSanitizedMeshtasticChatLastRead,
  lastReadStorageKey,
  loadActiveChannelInitial,
  loadActiveDmInitial,
  loadDraftsInitial,
  loadFloodScopeOverridesInitial,
  loadMutedViews,
  loadOpenDmTabsInitial,
  loadPersistedLastReadInitial,
  loadPersistedRoomsLastRead,
  loadStarred,
  mergeRoomLastReadWatermark,
  openDmTabsStorageKey,
  removePersistedRoomsLastReadForRoom,
  roomsLastReadStorageKey,
  sanitizeMeshcomChatLastRead,
  sanitizeMeshcoreChatLastRead,
  sanitizeMeshcoreRoomsLastRead,
  sanitizeMeshtasticChatLastRead,
  sanitizeReticulumChatLastRead,
  saveActiveChannel,
  saveActiveDm,
  saveDraft,
  saveFloodScopeOverride,
  saveMutedViews,
  savePersistedRoomsLastRead,
  saveStarred,
  type StarredMessage,
  subscribeMutedViewsChanged,
  subscribePersistedRoomsLastRead,
} from './chatPanelProtocolStorage';
import { computeChannelUnreadCounts, totalUnreadCount } from './chatUnreadCounts';
import { effectiveMessageTimestampMs } from './nodeStatus';
import type { ChatMessage } from './types';

describe('chatPanelProtocolStorage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('migrates legacy openDmTabs only into meshtastic key', () => {
    localStorage.setItem('mesh-client:openDmTabs', JSON.stringify([0xabc]));
    const mt = loadOpenDmTabsInitial('meshtastic');
    expect(mt).toEqual([0xabc]);
    expect(localStorage.getItem(openDmTabsStorageKey('meshtastic'))).toBe(JSON.stringify([0xabc]));

    localStorage.clear();
    localStorage.setItem('mesh-client:openDmTabs', JSON.stringify([0xabc]));
    const mc = loadOpenDmTabsInitial('meshcore');
    expect(mc).toEqual([]);
    expect(localStorage.getItem(openDmTabsStorageKey('meshcore'))).toBeNull();
  });

  it('persists and loads last-focused active DM per protocol', () => {
    expect(loadActiveDmInitial('reticulum')).toBeNull();
    saveActiveDm('reticulum', 0xdeadbeef);
    expect(localStorage.getItem(activeDmStorageKey('reticulum'))).toBe(String(0xdeadbeef >>> 0));
    expect(loadActiveDmInitial('reticulum')).toBe(0xdeadbeef >>> 0);
    expect(loadActiveDmInitial('meshcore')).toBeNull();

    saveActiveDm('reticulum', null);
    expect(localStorage.getItem(activeDmStorageKey('reticulum'))).toBeNull();
    expect(loadActiveDmInitial('reticulum')).toBeNull();
  });

  it('persists and loads last-selected channel per protocol + node number', () => {
    expect(loadActiveChannelInitial('meshtastic', 0x12345678)).toBeNull();
    saveActiveChannel('meshtastic', 0x12345678, 3);
    expect(localStorage.getItem(activeChannelStorageKey('meshtastic', 0x12345678))).toBe('3');
    expect(loadActiveChannelInitial('meshtastic', 0x12345678)).toBe(3);

    // Different node number (e.g. connected to a different physical device that
    // happens to reuse the same internal identity slot) must not see it.
    expect(loadActiveChannelInitial('meshtastic', 0x87654321)).toBeNull();
    // Different protocol must not see it either.
    expect(loadActiveChannelInitial('meshcore', 0x12345678)).toBeNull();
  });

  it('ignores invalid inputs for active-channel persistence', () => {
    saveActiveChannel('meshtastic', 0, 3); // no node number yet — no-op
    expect(loadActiveChannelInitial('meshtastic', 0)).toBeNull();

    localStorage.setItem(activeChannelStorageKey('meshtastic', 5), 'not-a-number');
    expect(loadActiveChannelInitial('meshtastic', 5)).toBeNull();

    saveActiveChannel('meshtastic', 5, NaN);
    expect(loadActiveChannelInitial('meshtastic', 5)).toBeNull();
    saveActiveChannel('meshtastic', 5, 1.5);
    expect(loadActiveChannelInitial('meshtastic', 5)).toBeNull();
    saveActiveChannel('meshtastic', 5, -2); // below the -1 sentinel floor
    expect(loadActiveChannelInitial('meshtastic', 5)).toBeNull();
  });

  it('rejects malformed node numbers and whitespace-only stored values', () => {
    // Fractional/infinite node numbers must not read or write a key at all.
    saveActiveChannel('meshtastic', 1.5, 3);
    expect(loadActiveChannelInitial('meshtastic', 1.5)).toBeNull();
    saveActiveChannel('meshtastic', Infinity, 3);
    expect(loadActiveChannelInitial('meshtastic', Infinity)).toBeNull();
    expect(loadActiveChannelInitial('meshtastic', NaN)).toBeNull();

    // A whitespace-only stored value must not silently parse as channel 0
    // (Number(' ') === 0 in JS).
    localStorage.setItem(activeChannelStorageKey('meshtastic', 9), '   ');
    expect(loadActiveChannelInitial('meshtastic', 9)).toBeNull();
  });

  it('persists and loads the MeshCore primary-channel sentinel (-1)', () => {
    saveActiveChannel('meshcore', 7, -1);
    expect(localStorage.getItem(activeChannelStorageKey('meshcore', 7))).toBe('-1');
    expect(loadActiveChannelInitial('meshcore', 7)).toBe(-1);
  });

  it('migrates legacy lastRead only into meshtastic key', () => {
    localStorage.setItem('mesh-client:lastRead', JSON.stringify({ 'ch:0': 1 }));
    const mt = loadPersistedLastReadInitial('meshtastic');
    expect(mt).toEqual({ 'ch:0': 1 });
    expect(localStorage.getItem(lastReadStorageKey('meshtastic'))).toBe(
      JSON.stringify({ 'ch:0': 1 }),
    );

    localStorage.clear();
    localStorage.setItem('mesh-client:lastRead', JSON.stringify({ 'ch:0': 1 }));
    const mc = loadPersistedLastReadInitial('meshcore');
    expect(mc).toEqual({});
    expect(localStorage.getItem(lastReadStorageKey('meshcore'))).toBeNull();
  });

  it('merges missing legacy lastRead keys into partial meshtastic protocol key', () => {
    localStorage.setItem(lastReadStorageKey('meshtastic'), JSON.stringify({ 'ch:0': 5000 }));
    localStorage.setItem('mesh-client:lastRead', JSON.stringify({ 'ch:0': 1000, 'ch:1': 9000 }));
    const mt = loadPersistedLastReadInitial('meshtastic');
    expect(mt).toEqual({ 'ch:0': 5000, 'ch:1': 9000 });
    expect(JSON.parse(localStorage.getItem(lastReadStorageKey('meshtastic'))!)).toEqual({
      'ch:0': 5000,
      'ch:1': 9000,
    });
  });

  it('keeps higher legacy lastRead when meshtastic protocol key has stale lower watermark', () => {
    localStorage.setItem(lastReadStorageKey('meshtastic'), JSON.stringify({ 'ch:1': 1000 }));
    localStorage.setItem('mesh-client:lastRead', JSON.stringify({ 'ch:1': 9000 }));
    const mt = loadPersistedLastReadInitial('meshtastic');
    expect(mt['ch:1']).toBe(9000);
    expect(JSON.parse(localStorage.getItem(lastReadStorageKey('meshtastic'))!)).toEqual({
      'ch:1': 9000,
    });
  });
});

describe('chatPanelProtocolStorage — drafts', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('returns empty object when no drafts stored', () => {
    expect(loadDraftsInitial('meshtastic')).toEqual({});
  });

  it('saveDraft stores draft under the correct key', () => {
    saveDraft('meshtastic', 'ch:0', 'hello world');
    const raw = localStorage.getItem(draftsStorageKey('meshtastic'));
    expect(JSON.parse(raw!)).toEqual({ 'ch:0': 'hello world' });
  });

  it('saveDraft preserves existing drafts for other views', () => {
    saveDraft('meshtastic', 'ch:0', 'ch0 draft');
    saveDraft('meshtastic', 'ch:1', 'ch1 draft');
    expect(loadDraftsInitial('meshtastic')).toEqual({ 'ch:0': 'ch0 draft', 'ch:1': 'ch1 draft' });
  });

  it('clearDraft removes only the specified view key', () => {
    saveDraft('meshtastic', 'ch:0', 'ch0 draft');
    saveDraft('meshtastic', 'ch:1', 'ch1 draft');
    clearDraft('meshtastic', 'ch:0');
    expect(loadDraftsInitial('meshtastic')).toEqual({ 'ch:1': 'ch1 draft' });
  });

  it('clearDraft is a no-op when key does not exist', () => {
    saveDraft('meshtastic', 'ch:1', 'ch1 draft');
    clearDraft('meshtastic', 'ch:99');
    expect(loadDraftsInitial('meshtastic')).toEqual({ 'ch:1': 'ch1 draft' });
  });

  it('drafts are scoped per protocol', () => {
    saveDraft('meshtastic', 'ch:0', 'mt draft');
    saveDraft('meshcore', 'ch:0', 'mc draft');
    expect(loadDraftsInitial('meshtastic')['ch:0']).toBe('mt draft');
    expect(loadDraftsInitial('meshcore')['ch:0']).toBe('mc draft');
  });

  it('loadDraftsInitial ignores non-string values and corrupt JSON', () => {
    localStorage.setItem(
      draftsStorageKey('meshtastic'),
      JSON.stringify({ 'ch:0': 42, 'ch:1': 'ok' }),
    );
    expect(loadDraftsInitial('meshtastic')).toEqual({ 'ch:1': 'ok' });

    localStorage.setItem(draftsStorageKey('meshtastic'), 'not json{');
    expect(loadDraftsInitial('meshtastic')).toEqual({});
  });
});

describe('chatPanelProtocolStorage — flood scope overrides', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('returns empty object when nothing stored', () => {
    expect(loadFloodScopeOverridesInitial('meshcore')).toEqual({});
  });

  it('keeps Unscoped and named scopes distinct from Default', () => {
    saveFloodScopeOverride('meshcore', 'ch:0', FLOOD_SCOPE_OVERRIDE_UNSCOPED);
    saveFloodScopeOverride('meshcore', 'ch:1', '#metro');
    saveFloodScopeOverride('meshcore', 'ch:2', '');
    expect(loadFloodScopeOverridesInitial('meshcore')).toEqual({
      'ch:0': FLOOD_SCOPE_OVERRIDE_UNSCOPED,
      'ch:1': '#metro',
    });
    expect(localStorage.getItem(floodScopeOverridesStorageKey('meshcore'))).toBe(
      JSON.stringify({
        'ch:0': FLOOD_SCOPE_OVERRIDE_UNSCOPED,
        'ch:1': '#metro',
      }),
    );
  });

  it('Default clears a previously stored Unscoped choice', () => {
    saveFloodScopeOverride('meshcore', 'ch:0', FLOOD_SCOPE_OVERRIDE_UNSCOPED);
    clearFloodScopeOverride('meshcore', 'ch:0');
    expect(loadFloodScopeOverridesInitial('meshcore')).toEqual({});
  });

  it('does not coerce Unscoped to Default on load', () => {
    localStorage.setItem(
      floodScopeOverridesStorageKey('meshcore'),
      JSON.stringify({ 'ch:0': FLOOD_SCOPE_OVERRIDE_UNSCOPED, 'ch:1': '' }),
    );
    expect(loadFloodScopeOverridesInitial('meshcore')).toEqual({
      'ch:0': FLOOD_SCOPE_OVERRIDE_UNSCOPED,
    });
  });

  it('scopes overrides per protocol', () => {
    saveFloodScopeOverride('meshcore', 'ch:0', '#metro');
    saveFloodScopeOverride('meshtastic', 'ch:0', '#ignored');
    expect(loadFloodScopeOverridesInitial('meshcore')['ch:0']).toBe('#metro');
    expect(loadFloodScopeOverridesInitial('meshtastic')['ch:0']).toBe('#ignored');
  });

  it('ignores non-string values and corrupt JSON', () => {
    localStorage.setItem(
      floodScopeOverridesStorageKey('meshcore'),
      JSON.stringify({ 'ch:0': 42, 'ch:1': '#metro', 'ch:2': '#' }),
    );
    expect(loadFloodScopeOverridesInitial('meshcore')).toEqual({ 'ch:1': '#metro' });

    localStorage.setItem(floodScopeOverridesStorageKey('meshcore'), 'not json{');
    expect(loadFloodScopeOverridesInitial('meshcore')).toEqual({});
  });
});

describe('loadMutedViews / saveMutedViews', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('returns empty Set when nothing stored', () => {
    expect(loadMutedViews('meshtastic').size).toBe(0);
  });

  it('round-trips a set of view keys', () => {
    saveMutedViews('meshtastic', new Set(['ch:0', 'dm:12345']));
    const result = loadMutedViews('meshtastic');
    expect(result.has('ch:0')).toBe(true);
    expect(result.has('dm:12345')).toBe(true);
    expect(result.size).toBe(2);
  });

  it('is scoped per protocol', () => {
    saveMutedViews('meshtastic', new Set(['ch:1']));
    expect(loadMutedViews('meshcore').size).toBe(0);
  });

  it('returns empty Set for corrupt JSON', () => {
    localStorage.setItem('mesh-client:mutedViews:meshtastic', 'not json{');
    expect(loadMutedViews('meshtastic').size).toBe(0);
  });

  it('returns empty Set when stored value is not an array of strings', () => {
    localStorage.setItem('mesh-client:mutedViews:meshtastic', JSON.stringify([1, 2, 3]));
    expect(loadMutedViews('meshtastic').size).toBe(0);
  });
});

describe('subscribeMutedViewsChanged', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('notifies listeners when saveMutedViews succeeds', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeMutedViewsChanged(listener);
    saveMutedViews('meshcore', new Set(['room:4097']));
    expect(listener).toHaveBeenCalledWith('meshcore');
    saveMutedViews('meshtastic', new Set(['ch:0']));
    expect(listener).toHaveBeenCalledWith('meshtastic');
    unsubscribe();
    listener.mockClear();
    saveMutedViews('meshcore', new Set(['room:4098']));
    expect(listener).not.toHaveBeenCalled();
  });
});

function makeStarred(overrides: Partial<StarredMessage> = {}): StarredMessage {
  return {
    starId: 'id1',
    timestamp: 1_700_000_000_000,
    payload: 'hello',
    sender_name: 'Alice',
    sender_id: 0x12345678,
    viewKey: 'ch:0',
    channel: 0,
    to: null,
    starredAt: Date.now(),
    ...overrides,
  };
}

describe('loadStarred / saveStarred', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('returns empty array when nothing stored', () => {
    expect(loadStarred('meshtastic')).toEqual([]);
  });

  it('round-trips starred messages', () => {
    const items = [makeStarred({ starId: 'a' }), makeStarred({ starId: 'b' })];
    saveStarred('meshtastic', items);
    const loaded = loadStarred('meshtastic');
    expect(loaded).toHaveLength(2);
    expect(loaded.map((s) => s.starId)).toEqual(['a', 'b']);
  });

  it('is scoped per protocol', () => {
    saveStarred('meshtastic', [makeStarred()]);
    expect(loadStarred('meshcore')).toEqual([]);
  });

  // A room star id once had no text (room, second, sender), so two posts by one author in the
  // same second shared it. The saved payload is the starred post's text, which ends the new id.
  it('gives a room star saved without its text the id that ends with it', () => {
    const legacy = makeStarred({
      starId: 'room:4242:1700000000:17',
      viewKey: 'room:4242',
      payload: 'Re: 12:30 meet',
    });
    const current = makeStarred({
      starId: 'room:4242:1700000000:17:already here',
      viewKey: 'room:4242',
      payload: 'already here',
    });
    const chat = makeStarred({ starId: '42', viewKey: 'ch:0', payload: 'chat star' });
    saveStarred('meshcore', [legacy, current, chat]);
    expect(loadStarred('meshcore').map((s) => s.starId)).toEqual([
      'room:4242:1700000000:17:Re: 12:30 meet',
      'room:4242:1700000000:17:already here',
      '42',
    ]);
  });

  it('returns empty array for corrupt JSON', () => {
    localStorage.setItem('mesh-client:starred:meshtastic', 'not json{');
    expect(loadStarred('meshtastic')).toEqual([]);
  });

  it('filters malformed starred entries', () => {
    const ok = makeStarred({ starId: 'ok', starredAt: 1_700_000_000_000 });
    localStorage.setItem(
      'mesh-client:starred:meshtastic',
      JSON.stringify([ok, { starId: 1, payload: 'bad' }, null, 'nope']),
    );
    expect(loadStarred('meshtastic')).toEqual([ok]);
  });

  it('caps at STARRED_LIMIT (200) by dropping oldest starredAt', () => {
    const now = Date.now();
    const items: StarredMessage[] = Array.from({ length: 205 }, (_, i) =>
      makeStarred({ starId: String(i), starredAt: now + i }),
    );
    saveStarred('meshtastic', items);
    const loaded = loadStarred('meshtastic');
    expect(loaded).toHaveLength(200);
    // oldest entries (starredAt = now+0..now+4) should be dropped
    const ids = new Set(loaded.map((s) => s.starId));
    for (let i = 0; i < 5; i++) expect(ids.has(String(i))).toBe(false);
    for (let i = 5; i < 205; i++) expect(ids.has(String(i))).toBe(true);
  });

  it('does not cap when at exactly STARRED_LIMIT', () => {
    const items = Array.from({ length: 200 }, (_, i) => makeStarred({ starId: String(i) }));
    saveStarred('meshtastic', items);
    expect(loadStarred('meshtastic')).toHaveLength(200);
  });
});

describe('sanitizeMeshcoreChatLastRead', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('clamps client-clock watermark above newest device message timestamp', () => {
    const clientNow = 1_700_000_000_000;
    const deviceTs = clientNow - 60_000;
    const sanitized = sanitizeMeshcoreChatLastRead({ 'ch:0': clientNow }, [
      { sender_id: 2, channel: 0, timestamp: deviceTs },
    ]);
    expect(sanitized['ch:0']).toBe(deviceTs);
  });

  it('clamps MeshCom channel lastRead down to newest stored message timestamp', () => {
    const clientNow = 1_700_000_000_000;
    const deviceTs = clientNow - 60_000;
    const sanitized = sanitizeMeshcomChatLastRead({ 'ch:0': clientNow }, [
      { sender_id: 2, channel: 0, timestamp: deviceTs },
    ]);
    expect(sanitized['ch:0']).toBe(deviceTs);
  });

  it('persists a clamped MeshCom watermark so later messages stay unread', () => {
    const clientNow = Date.now();
    const deviceTs = clientNow - 120_000;
    localStorage.setItem(
      lastReadStorageKey('meshcom'),
      JSON.stringify({ 'ch:0': clientNow + 60_000 }),
    );
    const messages = [{ sender_id: 2, channel: 0, timestamp: deviceTs }];
    const ownNodes = new Set<number>();
    const sanitized = ensureMeshcomChatLastReadSanitized(messages, ownNodes);
    expect(sanitized['ch:0']).toBe(deviceTs);
    expect(loadPersistedLastReadInitial('meshcom')['ch:0']).toBe(deviceTs);
    expect(localStorage.getItem('mesh-client:lastReadSanitized:meshcom')).toBe('1');
  });

  it('clamps Meshtastic channel lastRead down to newest stored message timestamp', () => {
    const clientNow = 1_700_000_000_000;
    const deviceTs = clientNow - 60_000;
    const ownNodes = new Set([1]);
    const sanitized = sanitizeMeshtasticChatLastRead(
      { 'ch:1': clientNow },
      [{ sender_id: 2, channel: 1, timestamp: deviceTs }],
      ownNodes,
    );
    expect(sanitized['ch:1']).toBe(deviceTs);
  });

  it('counts no Meshtastic channel unread after legacy merge restores ch:1 watermark', () => {
    const ch1LastRead = 1_782_396_059_000;
    localStorage.setItem(lastReadStorageKey('meshtastic'), JSON.stringify({ 'ch:0': 1000 }));
    localStorage.setItem(
      'mesh-client:lastRead',
      JSON.stringify({ 'ch:0': 1000, 'ch:1': ch1LastRead }),
    );
    const lastRead = loadPersistedLastReadInitial('meshtastic');
    const ownNodes = new Set([1772175303]);
    const counts = computeChannelUnreadCounts(
      [
        {
          sender_id: 649425065,
          sender_name: 'peer',
          channel: 1,
          payload: 'ooh',
          timestamp: 1_781_638_548_254,
          status: 'acked',
        },
      ],
      lastRead,
      ownNodes,
      'meshtastic',
      ch1LastRead + 60_000,
    );
    expect(counts.get(1)).toBeUndefined();
  });

  it('returns zero unread when ch:1 traffic is excluded by configured channel filter', () => {
    const ch1LastRead = 1_782_396_059_000;
    const msgTs = 1_781_638_548_254;
    localStorage.setItem(lastReadStorageKey('meshtastic'), JSON.stringify({ 'ch:1': 1000 }));
    localStorage.setItem(
      'mesh-client:lastRead',
      JSON.stringify({ 'ch:0': 1000, 'ch:1': ch1LastRead }),
    );
    const messages: ChatMessage[] = [
      {
        sender_id: 649425065,
        sender_name: 'peer',
        channel: 1,
        payload: 'ooh',
        timestamp: msgTs,
        status: 'acked',
      },
    ];
    const ownNodes = new Set([1772175303]);
    const lastRead = getSanitizedMeshtasticChatLastRead(messages, ownNodes);
    expect(lastRead['ch:1']).toBeGreaterThanOrEqual(msgTs);
    const total = totalUnreadCount(messages, lastRead, ownNodes, 'meshtastic', undefined, {
      configuredChannelIndices: new Set([0]),
    });
    expect(total).toBe(0);
  });

  it('clamps inbound MeshCore DM lastRead using peer key, not recipient self id', () => {
    const selfId = 0x8412_3456;
    const peerId = 0xc609_4a15;
    localStorage.setItem('mesh-client:meshcoreLastSelfNodeId', String(selfId));
    const clientNow = 1_700_000_000_000;
    const deviceTs = clientNow - 60_000;
    const sanitized = sanitizeMeshcoreChatLastRead({ [`dm:${peerId}`]: clientNow }, [
      {
        sender_id: peerId,
        channel: -1,
        to: selfId,
        timestamp: deviceTs,
      },
    ]);
    expect(sanitized[`dm:${peerId}`]).toBe(deviceTs);
    expect(sanitized[`dm:${selfId}`]).toBeUndefined();
  });

  it('clamps inbound Reticulum DM lastRead using peer key when own populated', () => {
    const peerHash = '8fd7a9361aca00000000000000000000';
    const peerId = parseInt(peerHash.slice(0, 12), 16) >>> 0;
    const selfId = 4172361550;
    const clientNow = 1_700_000_000_000;
    const deviceTs = clientNow - 60_000;
    const sanitized = sanitizeReticulumChatLastRead(
      { [`dm:${peerId}`]: clientNow },
      [
        {
          sender_id: peerId,
          channel: 0,
          to: selfId,
          reticulum_sender_hash: peerHash,
          timestamp: deviceTs,
        },
      ],
      new Set([selfId]),
    );
    expect(sanitized[`dm:${peerId}`]).toBe(deviceTs);
    expect(sanitized[`dm:${selfId}`]).toBeUndefined();
  });

  it('ensureMeshcoreChatLastReadSanitized persists once and sets flag', () => {
    const clientNow = 1_700_000_000_000;
    const deviceTs = clientNow - 60_000;
    localStorage.setItem(lastReadStorageKey('meshcore'), JSON.stringify({ 'ch:0': clientNow }));
    const result = ensureMeshcoreChatLastReadSanitized([
      { sender_id: 2, channel: 0, timestamp: deviceTs },
    ]);
    expect(result['ch:0']).toBe(deviceTs);
    expect(localStorage.getItem('mesh-client:lastReadSanitized:meshcore')).toBe('1');
    expect(JSON.parse(localStorage.getItem(lastReadStorageKey('meshcore'))!)).toEqual({
      'ch:0': deviceTs,
    });
  });

  it('counts message unread after sanitize fixes poisoned future lastRead watermark', () => {
    const nowMs = 1_700_000_000_000;
    vi.useFakeTimers();
    vi.setSystemTime(nowMs);
    const poisonedLastRead = nowMs + 5 * 24 * 60 * 60 * 1000;
    const sanitized = sanitizeMeshcoreChatLastRead({ 'ch:0': poisonedLastRead }, [
      { sender_id: 2, channel: 0, timestamp: poisonedLastRead },
    ]);
    expect(sanitized['ch:0']).toBe(effectiveMessageTimestampMs(poisonedLastRead, nowMs));
    const newMsg: ChatMessage = {
      sender_id: 2,
      sender_name: 'Alice',
      payload: 'after fix',
      channel: 0,
      timestamp: nowMs + 5_000,
      status: 'acked',
    };
    const counts = computeChannelUnreadCounts([newMsg], sanitized, new Set([1]), 'meshcore');
    expect(counts.get(0)).toBe(1);
    vi.useRealTimers();
  });

  it('sanitizeMeshcoreRoomsLastRead clamps future room watermarks', () => {
    const nowMs = 1_700_000_000_000;
    vi.useFakeTimers();
    vi.setSystemTime(nowMs);
    const futureTs = nowMs + 5 * 24 * 60 * 60 * 1000;
    const sanitized = sanitizeMeshcoreRoomsLastRead({ 0xabc: futureTs }, [
      { roomServerId: 0xabc, timestamp: futureTs },
    ]);
    expect(sanitized[0xabc]).toBe(effectiveMessageTimestampMs(futureTs, nowMs));
    vi.useRealTimers();
  });
});

describe('rooms last read storage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('round-trips room last-read watermarks', () => {
    const merged = mergeRoomLastReadWatermark({}, 0xabc, 5000);
    savePersistedRoomsLastRead(merged);
    expect(loadPersistedRoomsLastRead()).toEqual({ 0xabc: 5000 });
    expect(localStorage.getItem(roomsLastReadStorageKey())).toBeTruthy();
  });

  it('does not persist non-finite room watermarks', () => {
    savePersistedRoomsLastRead({ 1: 100, 2: Infinity, 3: NaN });
    expect(loadPersistedRoomsLastRead()).toEqual({ 1: 100 });
  });

  it('mergeRoomLastReadWatermark only advances forward', () => {
    expect(mergeRoomLastReadWatermark({ 0xabc: 5000 }, 0xabc, 4000)).toEqual({ 0xabc: 5000 });
    expect(mergeRoomLastReadWatermark({ 0xabc: 5000 }, 0xabc, 6000)).toEqual({ 0xabc: 6000 });
  });

  it('clearPersistedRoomsLastRead notifies subscribers', () => {
    savePersistedRoomsLastRead({ 0xabc: 5000 });
    const listener = vi.fn();
    const unsub = subscribePersistedRoomsLastRead(listener);
    clearPersistedRoomsLastRead();
    expect(loadPersistedRoomsLastRead()).toEqual({});
    expect(listener).toHaveBeenCalledTimes(1);
    unsub();
  });

  it('removePersistedRoomsLastReadForRoom drops one room and notifies', () => {
    savePersistedRoomsLastRead({ 0xabc: 5000, 0xdef: 6000 });
    const listener = vi.fn();
    const unsub = subscribePersistedRoomsLastRead(listener);
    removePersistedRoomsLastReadForRoom(0xabc);
    expect(loadPersistedRoomsLastRead()).toEqual({ 0xdef: 6000 });
    expect(listener).toHaveBeenCalledTimes(1);
    unsub();
  });
});
