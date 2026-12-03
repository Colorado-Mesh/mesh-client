import { describe, expect, it } from 'vitest';

import { sanitizeMeshcoreOutgoingText, truncateUtf8Bytes, utf8ByteLength } from './utf8Text';

describe('sanitizeMeshcoreOutgoingText', () => {
  it('drops C0 controls except tab, line feed and carriage return', () => {
    expect(sanitizeMeshcoreOutgoingText('a\u0000b\u0001c\u0008d\u000be\u000cf\u001fg')).toBe(
      'abcdefg',
    );
    expect(sanitizeMeshcoreOutgoingText('a\tb\nc\rd')).toBe('a\tb\nc\rd');
  });

  it('leaves C1 controls alone because they are valid UTF-8', () => {
    expect(sanitizeMeshcoreOutgoingText('a\u0085b')).toBe('a\u0085b');
  });

  it('replaces unpaired surrogate halves so the wire stays valid UTF-8', () => {
    const input = `a\uD83Db\uDE00c`;
    const out = sanitizeMeshcoreOutgoingText(input);
    expect(out).toBe('a\uFFFDb\uFFFDc');
    expect(() =>
      new TextDecoder('utf-8', { fatal: true }).decode(new TextEncoder().encode(out)),
    ).not.toThrow();
  });

  it('is idempotent', () => {
    const once = sanitizeMeshcoreOutgoingText('x\u0001\uD83Dy');
    expect(sanitizeMeshcoreOutgoingText(once)).toBe(once);
  });
});

describe('truncateUtf8Bytes', () => {
  it('keeps text that already fits', () => {
    expect(truncateUtf8Bytes('hello', 31)).toBe('hello');
  });

  it('never splits a multi-byte code point', () => {
    // "é" is 2 bytes, "😀" is 4; a 5-byte limit fits "éé" but not the emoji.
    expect(truncateUtf8Bytes('éé😀', 5)).toBe('éé');
    expect(truncateUtf8Bytes('😀😀', 7)).toBe('😀');
  });

  it('returns empty for a non-positive budget', () => {
    expect(truncateUtf8Bytes('hello', 0)).toBe('');
    expect(truncateUtf8Bytes('hello', -1)).toBe('');
  });

  it('normalizes unpaired surrogates before measuring', () => {
    const out = truncateUtf8Bytes(`a\uD83Db`, 5);
    expect(out).toBe('a\uFFFDb');
  });
});

describe('utf8ByteLength', () => {
  it('counts wire bytes, not UTF-16 units', () => {
    expect(utf8ByteLength('abc')).toBe(3);
    expect(utf8ByteLength('é')).toBe(2);
    expect(utf8ByteLength('😀')).toBe(4);
  });
});
