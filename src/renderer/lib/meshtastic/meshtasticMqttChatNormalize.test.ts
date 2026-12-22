import { describe, expect, it, vi } from 'vitest';

import {
  meshtasticMqttOwnNodeIds,
  ownNodeNumsForPublicKey,
} from '@/renderer/lib/meshtasticMqttIdentity';

import {
  isMeshtasticMqttThirdPartyDm,
  normalizeMeshtasticMqttChatMessage,
} from './meshtasticMqttChatNormalize';

describe('normalizeMeshtasticMqttChatMessage', () => {
  it('normalizes broadcast to as undefined', () => {
    const msg = normalizeMeshtasticMqttChatMessage({
      sender_id: 0x12345678,
      sender_name: 'Alice',
      payload: 'hi',
      channel: 1,
      timestamp: 1_700_000_000_000,
      to: 0xffffffff,
    });
    expect(msg?.to).toBeUndefined();
  });

  it('preserves DM to addresses', () => {
    const msg = normalizeMeshtasticMqttChatMessage({
      sender_id: 0x12345678,
      sender_name: 'Alice',
      payload: 'dm',
      channel: 0,
      timestamp: 1_700_000_000_000,
      to: 0x87654321,
    });
    expect(msg?.to).toBe(0x87654321);
  });

  it('does not strip payload "0" when replyId is set', () => {
    const msg = normalizeMeshtasticMqttChatMessage({
      sender_id: 0x12345678,
      sender_name: 'Alice',
      payload: '0',
      channel: 0,
      timestamp: 1_700_000_000_000,
      replyId: 42,
      emoji: 1,
    });
    expect(msg?.payload).toBe('0');
  });

  it('preserves validated Mesh Beacon metadata without channel secrets', () => {
    const msg = normalizeMeshtasticMqttChatMessage({
      sender_id: 0x12345678,
      sender_name: 'Alice',
      payload: '',
      channel: 1,
      timestamp: 1_700_000_000_000,
      meshBeacon: {
        source: 'port37',
        offerChannelName: 'Ops',
        offerRegion: 1,
        offerPreset: 3,
        psk: 'strip-me',
      },
    });
    expect(msg?.meshBeacon).toEqual({
      source: 'port37',
      offerChannelName: 'Ops',
      offerRegion: 1,
      offerPreset: 3,
    });
    expect(
      normalizeMeshtasticMqttChatMessage({
        sender_id: 0x12345678,
        sender_name: 'Alice',
        payload: 'hi',
        channel: 0,
        timestamp: 1,
        meshBeacon: { source: 'invalid' },
      })?.meshBeacon,
    ).toBeUndefined();
  });

  it('returns null and warns on invalid sender_id', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(normalizeMeshtasticMqttChatMessage({ sender_id: 0, payload: 'x', timestamp: 1 })).toBe(
      null,
    );
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('isMeshtasticMqttThirdPartyDm', () => {
  const ownIds = [0x11111111, 0x22222222];

  it('returns false for public channel broadcasts (to === undefined)', () => {
    expect(isMeshtasticMqttThirdPartyDm({ sender_id: 0x33333333, to: undefined }, ownIds)).toBe(
      false,
    );
  });

  it('returns false for DMs addressed to one of our own node IDs', () => {
    expect(isMeshtasticMqttThirdPartyDm({ sender_id: 0x33333333, to: 0x11111111 }, ownIds)).toBe(
      false,
    );
  });

  it('returns false for our own outbound DM echoes', () => {
    expect(isMeshtasticMqttThirdPartyDm({ sender_id: 0x22222222, to: 0x33333333 }, ownIds)).toBe(
      false,
    );
  });

  it('returns true for third-party DMs between strangers', () => {
    expect(isMeshtasticMqttThirdPartyDm({ sender_id: 0x33333333, to: 0x44444444 }, ownIds)).toBe(
      true,
    );
  });

  it('retains DMs addressed to historical renumbered own-node IDs for the same public key', () => {
    const selfPubKey = 'aa'.repeat(32);
    const historicalOwnId = 0x55555555;
    const expandedOwnIds = meshtasticMqttOwnNodeIds(
      0x11111111,
      0x22222222,
      0x11111111,
      ownNodeNumsForPublicKey({ [selfPubKey]: [0x11111111, historicalOwnId] }, selfPubKey),
    );
    expect(
      isMeshtasticMqttThirdPartyDm({ sender_id: 0x33333333, to: historicalOwnId }, expandedOwnIds),
    ).toBe(false);
    expect(
      isMeshtasticMqttThirdPartyDm({ sender_id: 0x33333333, to: 0x44444444 }, expandedOwnIds),
    ).toBe(true);
  });
});
