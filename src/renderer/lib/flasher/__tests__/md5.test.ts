import { describe, expect, it } from 'vitest';

import { md5Bytes, md5HexBytes, md5Latin1String } from '../md5';

describe('md5Latin1String', () => {
  it('hashes high-byte Latin-1 strings as raw bytes, not UTF-8', () => {
    const binary = String.fromCharCode(0xff, 0x00, 0x80, 0x7f);
    expect(md5Latin1String(binary)).toBe('db88b5a58c9d4382af9f1c88ccd129bf');
    expect(md5Latin1String(binary)).toBe(md5HexBytes(new Uint8Array([0xff, 0x00, 0x80, 0x7f])));
  });

  it.each([
    ['', 'd41d8cd98f00b204e9800998ecf8427e'],
    ['abc', '900150983cd24fb0d6963f7d28e17f72'],
    ['hello', '5d41402abc4b2a76b9719d911017c592'],
  ])('matches RFC 1321 vector for %j', (input, expected) => {
    expect(md5Latin1String(input)).toBe(expected);
  });
});

describe('md5HexBytes', () => {
  it('matches Latin-1 path for the same byte sequence', () => {
    const bytes = new Uint8Array([0xff, 0x00, 0x80, 0x7f]);
    const latin1 = String.fromCharCode(...bytes);
    expect(md5HexBytes(bytes)).toBe(md5Latin1String(latin1));
    expect(md5HexBytes(bytes)).toBe('db88b5a58c9d4382af9f1c88ccd129bf');
  });
});

describe('md5Bytes', () => {
  it('returns the digest as a byte array for number[] and Uint8Array input', () => {
    const expected = [
      0x90, 0x01, 0x50, 0x98, 0x3c, 0xd2, 0x4f, 0xb0, 0xd6, 0x96, 0x3f, 0x7d, 0x28, 0xe1, 0x7f,
      0x72,
    ];
    const abc = [0x61, 0x62, 0x63];
    expect(md5Bytes(abc)).toEqual(expected);
    expect(md5Bytes(Uint8Array.from(abc))).toEqual(expected);
  });
});
