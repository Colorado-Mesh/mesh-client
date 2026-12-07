import { unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';

import { blobToUint8Array, parseFlashAddress } from '../binaryUtils';

describe('parseFlashAddress', () => {
  it.each([
    ['0x0', 0],
    ['0xe000', 0xe000],
    ['0x8000', 0x8000],
    ['0x10000', 0x10000],
    ['0x210000', 0x210000],
  ] as const)('parses hex address %s', (address, expected) => {
    expect(parseFlashAddress(address)).toBe(expected);
  });

  it('does not treat hex addresses as decimal zero (regression)', () => {
    expect(parseFlashAddress('0x10000')).not.toBe(0);
  });
});

describe('blobToUint8Array', () => {
  it('preserves raw bytes including 0x00, 0x80, and 0xff', async () => {
    const bytes = new Uint8Array([0x00, 0x80, 0xff, 0x42]);
    const result = await blobToUint8Array(new Blob([bytes]));
    expect(Array.from(result)).toEqual([0x00, 0x80, 0xff, 0x42]);
  });

  it('round-trips ZIP entry bytes without corrupting binary firmware bytes', async () => {
    const firmwareBytes = new Uint8Array([0x00, 0x80, 0xff, 0x01, 0x00, 0xfe]);
    const zipBlob = new Blob([zipSync({ 'firmware.bin': firmwareBytes })]);

    const entries = unzipSync(await blobToUint8Array(zipBlob));
    expect(Object.keys(entries)).toEqual(['firmware.bin']);
    expect(Array.from(entries['firmware.bin'])).toEqual(Array.from(firmwareBytes));
  });
});
