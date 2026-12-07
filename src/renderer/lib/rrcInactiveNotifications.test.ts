import { afterEach, describe, expect, it } from 'vitest';

import { useBlockStore } from '@/renderer/stores/blockStore';

import {
  newestRrcMessagesByArrival,
  resolveInactiveRrcNotification,
  resolveInactiveRrcNotificationType,
} from './rrcInactiveNotifications';

describe('newestRrcMessagesByArrival', () => {
  it('picks the lines that arrived last, even when a sender clock put one far back', () => {
    const line = (id: string, timestamp: number, receivedAt: number) => ({
      id,
      room: '#lobby',
      kind: 'msg' as const,
      body: id,
      timestamp,
      receivedAt,
    });
    const newest = newestRrcMessagesByArrival(
      [line('late clock', 1_000, 9_000), line('older', 8_000, 8_000), line('oldest', 7_000, 7_000)],
      1,
    );
    expect(newest.map((m) => m.id)).toEqual(['late clock']);
  });
});

describe('resolveInactiveRrcNotification', () => {
  it('returns the winning line and its room for the desktop notification', () => {
    const result = resolveInactiveRrcNotification({
      nickname: 'nv0n',
      hubDestHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      mutedViews: new Set<string>(),
      notifGloballyMuted: false,
      localIdentityHash: null,
      notifyMode: 'all',
      newMessages: [
        { id: '1', room: '#lobby', kind: 'msg', body: 'hello', timestamp: 1 },
        { id: '2', room: ' #ops ', kind: 'msg', body: 'hey @nv0n', timestamp: 2 },
      ],
    });
    expect(result?.type).toBe('dm');
    expect(result?.message.id).toBe('2');
    expect(result?.room).toBe('#ops');
  });

  it('skips reaction lines', () => {
    const result = resolveInactiveRrcNotification({
      nickname: 'nv0n',
      hubDestHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      mutedViews: new Set<string>(),
      notifGloballyMuted: false,
      localIdentityHash: null,
      notifyMode: 'all',
      newMessages: [
        {
          id: '1',
          room: '#lobby',
          kind: 'msg',
          body: '👍',
          timestamp: 1,
          react_to: 'ab'.repeat(8),
        },
      ],
    });
    expect(result).toBeNull();
  });
});

describe('resolveInactiveRrcNotification with blocked senders', () => {
  const BLOCKED = 'a'.repeat(32);
  const FRIEND = 'b'.repeat(32);

  afterEach(() => {
    useBlockStore.setState({ byProtocol: {} });
  });

  it('raises no notification for a blocked sender and falls back to a visible line', () => {
    useBlockStore.setState({
      byProtocol: {
        reticulum: {
          identityId: 'rns-1',
          hashes: new Set([BLOCKED]),
          entries: [],
          loaded: true,
        },
      },
    });
    const base = {
      nickname: 'nv0n',
      hubDestHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      mutedViews: new Set<string>(),
      notifGloballyMuted: false,
      localIdentityHash: null,
      notifyMode: 'all' as const,
    };
    const onlyBlocked = resolveInactiveRrcNotification({
      ...base,
      newMessages: [
        {
          id: '1',
          room: '#lobby',
          kind: 'msg',
          body: 'buy now',
          timestamp: 1,
          sender_hash: BLOCKED,
        },
      ],
    });
    expect(onlyBlocked).toBeNull();

    const mixed = resolveInactiveRrcNotification({
      ...base,
      newMessages: [
        {
          id: '1',
          room: '#lobby',
          kind: 'msg',
          body: 'buy now',
          timestamp: 2,
          sender_hash: BLOCKED,
        },
        { id: '2', room: '#lobby', kind: 'msg', body: 'hello', timestamp: 1, sender_hash: FRIEND },
      ],
    });
    expect(mixed?.message.id).toBe('2');
  });
});

describe('resolveInactiveRrcNotificationType', () => {
  const base = {
    nickname: 'nv0n',
    hubDestHash: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    mutedViews: new Set<string>(),
    notifGloballyMuted: false,
    localIdentityHash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    notifyMode: 'all' as const,
  };

  it('returns null when globally muted', () => {
    expect(
      resolveInactiveRrcNotificationType({
        ...base,
        notifGloballyMuted: true,
        newMessages: [{ id: '1', room: '#lobby', kind: 'msg', body: 'hi', timestamp: 1 }],
      }),
    ).toBeNull();
  });

  it('prefers dm for whispers and @mentions in all mode', () => {
    expect(
      resolveInactiveRrcNotificationType({
        ...base,
        newMessages: [
          { id: '1', room: '#lobby', kind: 'msg', body: 'hello', timestamp: 1 },
          { id: '2', room: '[whispers]', kind: 'notice', body: 'psst', timestamp: 2 },
        ],
      }),
    ).toBe('dm');
    expect(
      resolveInactiveRrcNotificationType({
        ...base,
        newMessages: [{ id: '1', room: '#lobby', kind: 'msg', body: 'hey @nv0n', timestamp: 1 }],
      }),
    ).toBe('dm');
  });

  it('returns channel for ordinary room traffic in all mode', () => {
    expect(
      resolveInactiveRrcNotificationType({
        ...base,
        newMessages: [{ id: '1', room: '#lobby', kind: 'msg', body: 'hello', timestamp: 1 }],
      }),
    ).toBe('channel');
  });

  it('drops plain room traffic in mentions mode; still alerts on mention/whisper', () => {
    expect(
      resolveInactiveRrcNotificationType({
        ...base,
        notifyMode: 'mentions',
        newMessages: [{ id: '1', room: '#lobby', kind: 'msg', body: 'hello', timestamp: 1 }],
      }),
    ).toBeNull();
    expect(
      resolveInactiveRrcNotificationType({
        ...base,
        notifyMode: 'mentions',
        newMessages: [{ id: '1', room: '#lobby', kind: 'msg', body: 'hey @nv0n', timestamp: 1 }],
      }),
    ).toBe('dm');
    expect(
      resolveInactiveRrcNotificationType({
        ...base,
        notifyMode: 'mentions',
        newMessages: [
          { id: '1', room: '#lobby', kind: 'msg', body: 'hello', timestamp: 1 },
          { id: '2', room: '[whispers]', kind: 'notice', body: 'psst', timestamp: 2 },
        ],
      }),
    ).toBe('dm');
  });

  it('skips muted rooms and self messages', () => {
    expect(
      resolveInactiveRrcNotificationType({
        ...base,
        mutedViews: new Set(['rrc:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:#lobby']),
        newMessages: [{ id: '1', room: '#lobby', kind: 'msg', body: 'hey @nv0n', timestamp: 1 }],
      }),
    ).toBeNull();
    expect(
      resolveInactiveRrcNotificationType({
        ...base,
        newMessages: [
          {
            id: '1',
            room: '#lobby',
            kind: 'msg',
            body: 'hi',
            sender_hash: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
            timestamp: 1,
          },
        ],
      }),
    ).toBeNull();
  });
});
