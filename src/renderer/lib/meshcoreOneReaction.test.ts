import { describe, expect, it } from 'vitest';

import {
  buildMeshcoreOneReactionWire,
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
  it('produces a stable 8-character Crockford hash', () => {
    const hash = meshcoreOneHash(1_700_000_000, 'hello world');
    expect(hash).toMatch(/^[0-9a-hjkmnp-tv-z]{8}$/);
    expect(meshcoreOneHash(1_700_000_000, 'hello world')).toBe(hash);
    expect(meshcoreOneHash(1_700_000_001, 'hello world')).not.toBe(hash);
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
});
