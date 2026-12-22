import { describe, expect, it } from 'vitest';

import { meshcoreAnalyzerPacketFields } from './meshcoreAnalyzerPacket';

function bytes(hex: string): Uint8Array {
  const clean = hex.replaceAll(' ', '');
  return Uint8Array.from({ length: clean.length / 2 }, (_, i) =>
    Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16),
  );
}

function hex(u8: Uint8Array): string {
  return Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Header byte: route bits 0-1, payload type bits 2-5, version bits 6-7. */
const FLOOD_TXT = '09 00 aabbccddeeff0102';
const FLOOD_TXT_TWO_HOPS = '09 02 3a4b aabbccddeeff0102';
const DIRECT_TXT_TWO_BYTE_HASHES = '0a 42 3a4bc0de aabbccddeeff0102';
const DIRECT_TXT_NO_PATH = '0a 00 aabbccddeeff0102';
const TRANSPORT_FLOOD_GRP = '14 01000200 00 99aabb';
const TRANSPORT_DIRECT_ADVERT = '13 01000200 01 7f 0102030405';
const DIRECT_TRACE = '26 02 3a4b 11223344';

describe('meshcoreAnalyzerPacketFields', () => {
  it('reports the inner payload length and payload type, not the whole packet', () => {
    const fields = meshcoreAnalyzerPacketFields(bytes(FLOOD_TXT_TWO_HOPS));
    expect(fields).toMatchObject({ len: 12, packetType: 2, payloadLen: 8 });
  });

  it.each([
    ['FLOOD', FLOOD_TXT, 'F'],
    ['TRANSPORT_FLOOD', TRANSPORT_FLOOD_GRP, 'F'],
    ['DIRECT', DIRECT_TXT_TWO_BYTE_HASHES, 'D'],
    ['TRANSPORT_DIRECT', TRANSPORT_DIRECT_ADVERT, 'T'],
  ])('maps %s to the reference route letter', (_name, raw, letter) => {
    expect(meshcoreAnalyzerPacketFields(bytes(raw))?.route).toBe(letter);
  });

  it('lists the path only for direct packets, split by hash size', () => {
    expect(meshcoreAnalyzerPacketFields(bytes(DIRECT_TXT_TWO_BYTE_HASHES))?.path).toBe('3a4b,c0de');
    expect(meshcoreAnalyzerPacketFields(bytes(DIRECT_TXT_NO_PATH))?.path).toBe('');
    expect(meshcoreAnalyzerPacketFields(bytes(FLOOD_TXT_TWO_HOPS))?.path).toBeUndefined();
    expect(meshcoreAnalyzerPacketFields(bytes(TRANSPORT_DIRECT_ADVERT))?.path).toBeUndefined();
  });

  it('hashes payload type and payload, so a rebroadcast keeps its identity', () => {
    const first = meshcoreAnalyzerPacketFields(bytes(FLOOD_TXT));
    const rebroadcast = meshcoreAnalyzerPacketFields(bytes(FLOOD_TXT_TWO_HOPS));
    expect(hex(first!.hashInput)).toBe('02aabbccddeeff0102');
    expect(hex(rebroadcast!.hashInput)).toBe('02aabbccddeeff0102');
  });

  it('adds the path length to the hash of a trace, as the firmware does', () => {
    const trace = meshcoreAnalyzerPacketFields(bytes(DIRECT_TRACE));
    expect(hex(trace!.hashInput)).toBe('09020011223344');
  });

  it('returns null for frames a MeshCore radio cannot have sent', () => {
    expect(meshcoreAnalyzerPacketFields(new Uint8Array())).toBeNull();
    expect(meshcoreAnalyzerPacketFields(bytes('09'))).toBeNull();
    // Path claims more bytes than the frame holds.
    expect(meshcoreAnalyzerPacketFields(bytes('09 3f aabb'))).toBeNull();
    // Payload version bits set: a layout this app cannot read.
    expect(meshcoreAnalyzerPacketFields(bytes('49 00 aabbccddeeff0102'))).toBeNull();
  });
});
