import { describe, expect, it } from 'vitest';

import {
  digitToLetter,
  isWeakSarnegWord,
  letterToDigit,
  normalizeSarnegWord,
  randomSarnegWord,
  SARNEG_WORD_LENGTH,
  validateSarnegWord,
} from './word';

describe('sarneg word', () => {
  it('validates BLACKHORSE', () => {
    expect(validateSarnegWord('blackhorse')).toEqual({ ok: true, word: 'BLACKHORSE' });
  });

  it('rejects length, non-letter, and duplicates', () => {
    expect(validateSarnegWord('SHORT')).toEqual({ ok: false, reason: 'length' });
    expect(validateSarnegWord('BLACKHORS1')).toEqual({ ok: false, reason: 'length' });
    expect(validateSarnegWord('BLACKHORSS')).toEqual({ ok: false, reason: 'duplicate' });
  });

  it('maps BLACKHORSE digits', () => {
    const w = 'BLACKHORSE';
    expect([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => digitToLetter(w, d)).join('')).toBe(
      'BLACKHORSE',
    );
    expect(letterToDigit(w, 'b')).toBe(0);
    expect(letterToDigit(w, 'E')).toBe(9);
    expect(letterToDigit(w, 'Z')).toBeNull();
  });

  it('flags weak words', () => {
    expect(isWeakSarnegWord('BLACKHORSE')).toBe(true);
    expect(isWeakSarnegWord('QZWMXTRKVJ')).toBe(false);
  });

  it('randomSarnegWord returns 10 unique letters', () => {
    const w = randomSarnegWord();
    expect(w).toHaveLength(SARNEG_WORD_LENGTH);
    expect(normalizeSarnegWord(w)).toBe(w);
    expect(new Set(w).size).toBe(SARNEG_WORD_LENGTH);
  });
});
