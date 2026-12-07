import { describe, expect, it } from 'vitest';

import type { RrcChatMessage } from '@/shared/rrc-types';

import { filterBlockedRrcMessages, isBlockedRrcInbound, isRrcSenderBlocked } from './rrcBlocklist';

const SENDER = 'a'.repeat(32);
const OTHER = 'b'.repeat(32);
const LOCAL = 'c'.repeat(32);

function line(overrides: Partial<RrcChatMessage>): RrcChatMessage {
  return {
    id: '1',
    kind: 'msg',
    sender_hash: SENDER,
    nickname: 'spammer',
    body: 'hi',
    ...overrides,
  } as RrcChatMessage;
}

describe('isRrcSenderBlocked', () => {
  it('blocks a full 32-hex identity that is in the set, case-insensitively', () => {
    expect(
      isRrcSenderBlocked({
        senderHash: SENDER.toUpperCase(),
        localIdentityHash: LOCAL,
        blocked: new Set([SENDER]),
      }),
    ).toBe(true);
  });

  it('does not block identities that are not in the set', () => {
    expect(
      isRrcSenderBlocked({
        senderHash: OTHER,
        localIdentityHash: LOCAL,
        blocked: new Set([SENDER]),
      }),
    ).toBe(false);
  });

  it('never blocks your own identity', () => {
    expect(
      isRrcSenderBlocked({
        senderHash: LOCAL,
        localIdentityHash: LOCAL,
        blocked: new Set([LOCAL]),
      }),
    ).toBe(false);
  });

  it('never blocks hashless nickname-only senders', () => {
    expect(
      isRrcSenderBlocked({
        senderHash: 'nick:spammer',
        localIdentityHash: LOCAL,
        blocked: new Set(['nick:spammer']),
      }),
    ).toBe(false);
    expect(
      isRrcSenderBlocked({ senderHash: null, localIdentityHash: LOCAL, blocked: new Set(['']) }),
    ).toBe(false);
  });

  it('is false while the Reticulum bucket is not loaded', () => {
    expect(isRrcSenderBlocked({ senderHash: SENDER, localIdentityHash: LOCAL })).toBe(false);
  });
});

describe('isBlockedRrcInbound', () => {
  it.each(['msg', 'action', 'notice'])('drops blocked %s lines', (kind) => {
    expect(
      isBlockedRrcInbound({
        kind,
        senderHash: SENDER,
        localIdentityHash: LOCAL,
        blocked: new Set([SENDER]),
      }),
    ).toBe(true);
  });

  it.each(['system', 'error'])('never drops %s lines, which have no sender to block', (kind) => {
    expect(
      isBlockedRrcInbound({
        kind,
        senderHash: SENDER,
        localIdentityHash: LOCAL,
        blocked: new Set([SENDER]),
      }),
    ).toBe(false);
  });
});

describe('filterBlockedRrcMessages', () => {
  const messages = [
    line({ id: '1', sender_hash: SENDER }),
    line({ id: '2', sender_hash: OTHER, nickname: 'friend' }),
    line({ id: '3', kind: 'system', sender_hash: SENDER }),
  ];

  it('returns the same array when nothing is blocked', () => {
    expect(filterBlockedRrcMessages(messages, LOCAL, undefined)).toBe(messages);
    expect(filterBlockedRrcMessages(messages, LOCAL, new Set())).toBe(messages);
  });

  it('hides blocked sender lines but keeps system lines and other senders', () => {
    const visible = filterBlockedRrcMessages(messages, LOCAL, new Set([SENDER]));
    expect(visible.map((m) => m.id)).toEqual(['2', '3']);
  });
});
