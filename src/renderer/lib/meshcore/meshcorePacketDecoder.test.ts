import { afterEach, describe, expect, it } from 'vitest';

import {
  decodeMeshcorePacketDetails,
  resetMeshcorePacketDecoderForTests,
} from './meshcorePacketDecoder';

const SECRET = '8b3387e9c5cdea6ac9e5edbaa115cd72';
const MULTIPART_ACK_HEX = '2A01AA1311223344';
const PATH_HEX = '2105F464C77E411279399EFE1942B8A3FFA10F54D9C602FF2C8CF4';

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

afterEach(() => {
  resetMeshcorePacketDecoderForTests();
});

describe('decodeMeshcorePacketDetails', () => {
  it('decodes multipart sequence, part type, and ack checksum', async () => {
    const details = await decodeMeshcorePacketDetails(hexToBytes(MULTIPART_ACK_HEX), []);
    expect(details.valid).toBe(true);
    expect(details.multipart).toEqual({
      remaining: 1,
      partType: 3,
      partData: '11223344',
      decodedPartChecksum: '11223344',
    });
    expect(details.segments.length).toBeGreaterThan(0);
  });

  it('decodes Path payload as an encrypted envelope', async () => {
    const details = await decodeMeshcorePacketDetails(hexToBytes(PATH_HEX), []);
    expect(details.valid).toBe(true);
    expect(details.path).toEqual({
      destinationHash: '12',
      sourceHash: '79',
      cipherMac: '399E',
      ciphertextLength: 16,
    });
  });

  it('returns decoder errors instead of throwing for malformed packets', async () => {
    const details = await decodeMeshcorePacketDetails(hexToBytes('2A01AA03112233'), []);
    expect(details.valid).toBe(false);
    expect(details.errors.join(' ')).toMatch(/Ack payload too short/);
  });

  it('decodes GroupData with a matching channel secret', async () => {
    const { encodeMeshcoreGroupData } = await import('@/shared/meshcoreGroupData');
    const secret = hexToBytes(SECRET);
    const inner = encodeMeshcoreGroupData(secret, 0x0201, Uint8Array.from([0xa1, 0xb2, 0xc3]));
    const raw = new Uint8Array(2 + inner.length);
    raw[0] = 0x19; // FLOOD + GroupData
    raw[1] = 0x00; // zero path hops
    raw.set(inner, 2);
    const details = await decodeMeshcorePacketDetails(raw, [secret]);
    expect(details.groupData?.decrypted).toEqual({
      dataType: 0x0201,
      dataLength: 3,
      dataHex: 'A1B2C3',
    });
  });

  it('returns a fresh result per call instead of retaining decoded data and secrets in a cache', async () => {
    const { encodeMeshcoreGroupData } = await import('@/shared/meshcoreGroupData');
    const secret = hexToBytes(SECRET);
    const inner = encodeMeshcoreGroupData(secret, 0x0201, Uint8Array.from([0xa1]));
    const raw = new Uint8Array(2 + inner.length);
    raw[0] = 0x19;
    raw[1] = 0x00;
    raw.set(inner, 2);

    const first = await decodeMeshcorePacketDetails(raw, [secret]);
    const second = await decodeMeshcorePacketDetails(raw, [secret]);
    expect(second).not.toBe(first);
    expect(second.groupData?.decrypted?.dataHex).toBe('A1');
  });
});
