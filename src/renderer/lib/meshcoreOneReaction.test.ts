import { describe, expect, it } from 'vitest';

import {
  buildMeshcoreOneReactionWire,
  findMeshcoreOneReactionParent,
  looksLikeEmoji,
  meshcoreOneHash,
  meshcoreOneReactionMatches,
  parseMeshcoreReactionPayload,
} from './meshcoreOneReaction';
import type { ChatMessage } from './types';

function message(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 1,
    node_id: 1,
    sender_id: 1,
    sender_name: 'Alice',
    channel: 0,
    payload: 'hello world',
    timestamp: 1_700_000_000_000,
    status: 'acked',
    receivedVia: 'rf',
    ...overrides,
  } as ChatMessage;
}

describe('meshcoreOneReaction', () => {
  it('matches known MeshCore One hash vectors', () => {
    expect(meshcoreOneHash(1_704_067_200, 'Hello')).toBe('b45pc4ek');
    expect(meshcoreOneHash(1_704_067_201, 'Hello')).toBe('3wh8x8z5');
    expect(meshcoreOneHash(1_760_000_000, 'café 👍 ok')).toBe('8b5qzwf6');
    expect(meshcoreOneHash(4_294_967_295, '')).toBe('npah66y0');
    expect(meshcoreOneHash(0, '')).toBe('vwzp3604');
    expect(meshcoreOneHash(1_704_067_200, 'line1\r\nline2')).toBe('ynzeazsh');
    expect(meshcoreOneHash(1_704_067_200, '👍')).toBe('z5kxjbn0');
  });

  it('recognises a single emoji and rejects prose', () => {
    expect(looksLikeEmoji('👍')).toBe(true);
    expect(looksLikeEmoji('❤️')).toBe(true);
    expect(looksLikeEmoji('🇺🇸')).toBe(true);
    expect(looksLikeEmoji('hello\nabcdefgh')).toBe(false);
    expect(looksLikeEmoji('👍 extra')).toBe(false);
  });

  it('parses the MeshCore One channel and DM forms', () => {
    const target = message();
    const channelWire = buildMeshcoreOneReactionWire(target, '👍', { isDm: false });
    const dmWire = buildMeshcoreOneReactionWire(target, '👍', { isDm: true });

    const channel = parseMeshcoreReactionPayload(channelWire, { channel: true });
    expect(channel?.format).toBe('mc1');
    expect(channel?.emoji).toBe('👍');
    expect(channel?.targetSender).toBe('Alice');
    expect(channel && meshcoreOneReactionMatches(channel, target, false)).toBe(true);

    const dm = parseMeshcoreReactionPayload(dmWire, { channel: false });
    expect(dm?.format).toBe('mc1');
    expect(dm && meshcoreOneReactionMatches(dm, target, true)).toBe(true);
  });

  it('does not mistake a reply for a reaction', () => {
    expect(parseMeshcoreReactionPayload('@[Alice] real reply text', { channel: true })).toBeNull();
  });

  it('recognises legacy MeshCore Open v1 payloads without matching them', () => {
    const parsed = parseMeshcoreReactionPayload('r:1700000000000_12_3:👍', { channel: true });
    expect(parsed?.format).toBe('mco-v1');
    expect(parsed?.emoji).toBe('👍');
    expect(parsed?.hash).toBeUndefined();
  });

  it('hashes the preserved wire payload, not the display-normalized payload', () => {
    const raw = message({
      payload: 'hello',
      meshcoreDedupeKey: 'Alice:  hello ',
    });
    const hash = meshcoreOneHash(Math.floor(raw.timestamp / 1000), ' hello ');
    const reaction = {
      format: 'mc1' as const,
      emoji: '👍',
      hash,
      targetSender: 'Alice',
    };
    expect(meshcoreOneReactionMatches(reaction, raw, false)).toBe(true);
  });

  it('matches a parent that shares the reaction wire timestamp', () => {
    const parent = message();
    const hash = meshcoreOneHash(Math.floor(parent.timestamp / 1000), parent.payload);
    const found = findMeshcoreOneReactionParent(
      [parent],
      { format: 'mc1', emoji: '👍', hash, targetSender: 'Alice' },
      { channel: 0, beforeTimestamp: parent.timestamp, isDm: false },
    );
    expect(found).toBe(parent);
  });
});
