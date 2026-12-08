import type { SarnegWordValidation } from './types';

export const SARNEG_WORD_LENGTH = 10;

/** Textbook / guide words anyone can try — warn, do not block. */
const WEAK_SARNEG_WORDS = new Set([
  'BLACKHORSE',
  'AFTERSHOCK',
  'CORNFLAKES',
  'BACKGROUND',
  'CUMBERLAND',
]);

/** Trim and keep only A–Z, uppercased. */
export function normalizeSarnegWord(input: string): string {
  return input
    .trim()
    .toUpperCase()
    .replace(/[^A-Z]/g, '');
}

export function validateSarnegWord(word: string): SarnegWordValidation {
  const normalized = normalizeSarnegWord(word);
  if (normalized.length !== SARNEG_WORD_LENGTH) {
    return { ok: false, reason: 'length' };
  }
  if (!/^[A-Z]+$/.test(normalized)) {
    return { ok: false, reason: 'nonLetter' };
  }
  if (new Set(normalized).size !== SARNEG_WORD_LENGTH) {
    return { ok: false, reason: 'duplicate' };
  }
  return { ok: true, word: normalized };
}

export function isWeakSarnegWord(word: string): boolean {
  return WEAK_SARNEG_WORDS.has(normalizeSarnegWord(word));
}

/** 10 distinct A–Z letters via `crypto.getRandomValues`. */
export function randomSarnegWord(): string {
  const letters: string[] = [];
  const used = new Set<number>();
  const buf = new Uint8Array(32);
  while (letters.length < SARNEG_WORD_LENGTH) {
    crypto.getRandomValues(buf);
    for (const b of buf) {
      if (letters.length >= SARNEG_WORD_LENGTH) break;
      const idx = b % 26;
      if (used.has(idx)) continue;
      used.add(idx);
      letters.push(String.fromCharCode(65 + idx));
    }
  }
  return letters.join('');
}

export function digitToLetter(word: string, digit: number): string {
  if (!Number.isInteger(digit) || digit < 0 || digit > 9) {
    throw new Error(`sarneg digitToLetter: digit out of range: ${digit}`);
  }
  const validated = validateSarnegWord(word);
  if (!validated.ok) {
    throw new Error(`sarneg digitToLetter: invalid word (${validated.reason})`);
  }
  return validated.word[digit];
}

export function letterToDigit(word: string, letter: string): number | null {
  const validated = validateSarnegWord(word);
  if (!validated.ok) return null;
  const ch = letter.trim().toUpperCase();
  if (ch.length !== 1) return null;
  const idx = validated.word.indexOf(ch);
  return idx >= 0 ? idx : null;
}
