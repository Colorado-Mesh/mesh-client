import type { SarnegDatedWord } from './types';
import { digitToLetter, letterToDigit, normalizeSarnegWord, validateSarnegWord } from './word';

export const SARNEG_TAG = '[SARNEG]';

export interface EncodeOptions {
  word: string;
  includeTag?: boolean;
  keepGridZoneInClear?: boolean;
}

const PASS_THROUGH = new Set([' ', '.', '-', ',', ':']);

/** Split leading MGRS grid zone (1–60 + band letter) from the rest of the string. */
function splitMgrsZonePrefix(plain: string): { prefix: string; rest: string } | null {
  if (plain.length < 2) return null;
  let i = 0;
  while (i < plain.length && i < 2 && plain[i] >= '0' && plain[i] <= '9') i += 1;
  if (i === 0) return null;
  const zoneNum = Number(plain.slice(0, i));
  if (!Number.isInteger(zoneNum) || zoneNum < 1 || zoneNum > 60) return null;
  if (i >= plain.length) return null;
  const band = plain[i];
  if (!/[A-Za-z]/.test(band)) return null;
  const rest = plain.slice(i + 1);
  // Grid continuation: numeric shorthand (`17S 4823`) or 100km square letters (`17TPE…`).
  // Reject ordinary text like `5km away` (single letter after the zone band).
  if (!/^\s*(?:\d|[A-Za-z]{2})/.test(rest)) return null;
  return {
    prefix: `${plain.slice(0, i)}${band.toLowerCase()}`,
    rest,
  };
}

function encodeChar(ch: string, word: string): string {
  if (PASS_THROUGH.has(ch)) return ch;
  if (/^\d$/.test(ch)) {
    return digitToLetter(word, Number(ch));
  }
  if (/^[A-Za-z]$/.test(ch)) {
    return ch.toLowerCase();
  }
  return ch;
}

function decodeChar(ch: string, word: string): string {
  if (PASS_THROUGH.has(ch)) return ch;
  // Only uppercase letters are digit slots; lowercase is cleartext (even if in the word).
  if (/^[A-Z]$/.test(ch)) {
    const digit = letterToDigit(word, ch);
    if (digit != null) return String(digit);
    return ch.toLowerCase();
  }
  if (/^[a-z]$/.test(ch)) {
    return ch;
  }
  return ch;
}

function encodeBody(plain: string, word: string, keepGridZoneInClear: boolean): string {
  let rest = plain;
  let prefix = '';
  if (keepGridZoneInClear) {
    const split = splitMgrsZonePrefix(plain);
    if (split) {
      prefix = split.prefix;
      rest = split.rest;
    }
  }
  let out = prefix;
  for (const ch of rest) {
    out += encodeChar(ch, word);
  }
  return out;
}

/**
 * Mixed-draft tagged block: from `[SARNEG]` through following lines that still look
 * encoded (contain A–Z digit slots). Stops before blank/cleartext-only trailing lines.
 */
function extractMixedTaggedBody(text: string, tagIdx: number): string {
  const afterStart = tagIdx + SARNEG_TAG.length;
  const firstNl = text.indexOf('\n', afterStart);
  let body = (firstNl < 0 ? text.slice(afterStart) : text.slice(afterStart, firstNl)).replace(
    /^\s+/,
    '',
  );
  if (firstNl < 0) return body;
  let pos = firstNl + 1;
  while (pos < text.length) {
    const nextNl = text.indexOf('\n', pos);
    const line = nextNl < 0 ? text.slice(pos) : text.slice(pos, nextNl);
    if (line === '' || !/[A-Z]/.test(line)) break;
    body += `\n${line}`;
    if (nextNl < 0) break;
    pos = nextNl + 1;
  }
  return body;
}

export function stripSarnegTag(text: string): { tagged: boolean; body: string } {
  const trimmed = text.trimStart();
  if (trimmed.startsWith(SARNEG_TAG)) {
    const after = trimmed.slice(SARNEG_TAG.length);
    return { tagged: true, body: after.replace(/^\s+/, '') };
  }
  // Mixed drafts may keep cleartext before an inserted tagged block.
  const idx = text.indexOf(SARNEG_TAG);
  if (idx < 0) return { tagged: false, body: text };
  return { tagged: true, body: extractMixedTaggedBody(text, idx) };
}

export function encodeSarneg(plain: string, opts: EncodeOptions): string {
  const validated = validateSarnegWord(opts.word);
  if (!validated.ok) {
    throw new Error(`encodeSarneg: invalid word (${validated.reason})`);
  }
  const includeTag = opts.includeTag !== false;
  const body = encodeBody(plain, validated.word, opts.keepGridZoneInClear === true);
  return includeTag ? `${SARNEG_TAG} ${body}` : body;
}

export function decodeSarneg(wire: string, word: string): string {
  const validated = validateSarnegWord(word);
  if (!validated.ok) {
    throw new Error(`decodeSarneg: invalid word (${validated.reason})`);
  }
  const { body } = stripSarnegTag(wire);
  let out = '';
  for (const ch of body) {
    out += decodeChar(ch, validated.word);
  }
  return out;
}

/**
 * Unmarked heuristic: two or more consecutive A–Z that are all letters of that day's word.
 */
export function looksLikeUnmarkedSarneg(body: string, word: string): boolean {
  const validated = validateSarnegWord(word);
  if (!validated.ok) return false;
  const letters = new Set(validated.word.split(''));
  let run = 0;
  for (const ch of body) {
    if (/^[A-Z]$/.test(ch) && letters.has(ch)) {
      run += 1;
      if (run >= 2) return true;
    } else {
      run = 0;
    }
  }
  return false;
}

/**
 * ECMAScript Time Clip absolute limit (±100_000_000 days). Finite values outside this
 * still throw from `Date#toISOString` (e.g. unclamped LXMF / sidecar i64 timestamps).
 */
const SARNEG_MAX_DATE_MS = 8.64e15;

/** Clamp to a Date-safe millisecond instant; non-finite → `fallbackMs`. */
export function clampSarnegTimestampMs(atMs: number, fallbackMs: number = Date.now()): number {
  if (!Number.isFinite(atMs) || Math.abs(atMs) > SARNEG_MAX_DATE_MS) return fallbackMs;
  return atMs;
}

/** UTC calendar date `YYYY-MM-DD` for deterministic dated-word selection across machines. */
export function utcDateString(atMs: number, fallbackMs: number = Date.now()): string {
  return new Date(clampSarnegTimestampMs(atMs, fallbackMs)).toISOString().slice(0, 10);
}

/**
 * Prefer a dated word whose `date` equals the UTC calendar date of `atMs`;
 * otherwise fall back to `primary`.
 */
export function resolveWordForTimestamp(
  primary: string | null,
  dated: readonly SarnegDatedWord[],
  atMs: number,
): string | null {
  const day = utcDateString(atMs);
  const match = dated.find((d) => d.date === day);
  if (match) {
    const v = validateSarnegWord(match.word);
    return v.ok ? v.word : null;
  }
  if (primary == null || primary.trim() === '') return null;
  const v = validateSarnegWord(primary);
  return v.ok ? v.word : null;
}

export function prunePastDatedWords(
  dated: readonly SarnegDatedWord[],
  nowMs: number = Date.now(),
): SarnegDatedWord[] {
  const today = utcDateString(nowMs);
  return dated
    .filter((d) => d.date >= today)
    .map((d) => ({ date: d.date, word: normalizeSarnegWord(d.word) }));
}
