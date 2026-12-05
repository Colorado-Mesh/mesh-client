import { describe, expect, it } from 'vitest';

import { isMeshcomAckChatPayload, parseMeshcomAckPayload } from './meshcomAckPayload';

describe('parseMeshcomAckPayload', () => {
  it.each([
    ['ack425', { kind: 'ack' as const, seq: 425, ackNumber: '425' }],
    ['ack042', { kind: 'ack' as const, seq: 42, ackNumber: '042' }],
    ['rej12', { kind: 'rej' as const, seq: 12, ackNumber: '12' }],
    [':ack425', { kind: 'ack' as const, seq: 425, ackNumber: '425' }],
    [':rej001', { kind: 'rej' as const, seq: 1, ackNumber: '001' }],
  ])('parses bare / colon body %j', (text, expected) => {
    expect(parseMeshcomAckPayload(text)).toEqual(expected);
  });

  it('parses firmware padded callsign payload', () => {
    expect(parseMeshcomAckPayload('OE1ABC-1 :ack425')).toEqual({
      kind: 'ack',
      seq: 425,
      ackNumber: '425',
      attributionCall: 'OE1ABC-1',
    });
    expect(parseMeshcomAckPayload('DH1FR-1  :ack12')).toEqual({
      kind: 'ack',
      seq: 12,
      ackNumber: '12',
      attributionCall: 'DH1FR-1',
    });
  });

  it('parses trimmed CALL:ackNN', () => {
    expect(parseMeshcomAckPayload('IK5XMK-15:ack042')).toEqual({
      kind: 'ack',
      seq: 42,
      ackNumber: '042',
      attributionCall: 'IK5XMK-15',
    });
  });

  it.each([
    'hello',
    'hello{01',
    'ack: SNR 12.2',
    'ack',
    'ack425{01',
    'OE1ABC-1 hello',
    // Ordinary chat with `:ackNN` — not a callsign-prefixed ACK.
    'see log:ack42',
    'note: ack42',
    'CALL:MID:ack01',
  ])('returns null for non-ACK text %j', (text) => {
    expect(parseMeshcomAckPayload(text)).toBeNull();
    expect(isMeshcomAckChatPayload(text)).toBe(false);
  });

  it('isMeshcomAckChatPayload is true for ACK shapes', () => {
    expect(isMeshcomAckChatPayload('ack425')).toBe(true);
    expect(isMeshcomAckChatPayload('OE1ABC-1 :ack425')).toBe(true);
  });
});
