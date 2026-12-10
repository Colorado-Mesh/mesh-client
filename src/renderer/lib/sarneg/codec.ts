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
  // Grid continuation only: optional space plus digits (`17S 4823`) or a 100km
  // square plus a digit (`17TPE1234`). Two letters of a word (`10A team`) stay coded.
  if (!/^(?:\s*\d|[A-Za-z]{2}\d)/.test(rest)) return null;
  return {
    prefix: `${plain.slice(0, i)}${band.toLowerCase()}`,
    rest,
  };
}

interface EncodedChar {
  ch: string;
  /** True when this character replaced a digit with a code-word letter. */
  encoded: boolean;
}

function encodeCharWithFlag(ch: string, word: string): EncodedChar {
  if (PASS_THROUGH.has(ch)) return { ch, encoded: false };
  if (/^\d$/.test(ch)) {
    return { ch: digitToLetter(word, Number(ch)), encoded: true };
  }
  if (/^[A-Za-z]$/.test(ch)) {
    return { ch: ch.toLowerCase(), encoded: false };
  }
  return { ch, encoded: false };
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

export interface SarnegEncodedSegment {
  text: string;
  /** True when this segment replaced digits with code-word letters. */
  encoded: boolean;
}

function pushSegment(out: SarnegEncodedSegment[], text: string, encoded: boolean): void {
  if (text === '') return;
  const last = out.at(-1);
  if (last?.encoded === encoded) last.text += text;
  else out.push({ text, encoded });
}

/**
 * `@[Display Name]` tokens are structural chat mentions (replies/tapbacks). SARNEG must pass them
 * through unchanged so the name keeps its original case and the recipient can still resolve it.
 * Unclosed `@[` is left as ordinary text.
 */
interface MentionRun {
  text: string;
  mention: boolean;
}

function splitMentionRuns(text: string): MentionRun[] {
  const out: MentionRun[] = [];
  const re = /@\[[^\]]*\]/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (match.index > last) out.push({ text: text.slice(last, match.index), mention: false });
    out.push({ text: match[0], mention: true });
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), mention: false });
  return out;
}

function encodeBodySegments(
  plain: string,
  word: string,
  keepGridZoneInClear: boolean,
): SarnegEncodedSegment[] {
  let rest = plain;
  let prefix = '';
  if (keepGridZoneInClear) {
    const split = splitMgrsZonePrefix(plain);
    if (split) {
      prefix = split.prefix;
      rest = split.rest;
    }
  }
  const segments: SarnegEncodedSegment[] = [];
  pushSegment(segments, prefix, false);
  for (const run of splitMentionRuns(rest)) {
    if (run.mention) {
      pushSegment(segments, run.text, false);
      continue;
    }
    for (const ch of run.text) {
      const encoded = encodeCharWithFlag(ch, word);
      pushSegment(segments, encoded.ch, encoded.encoded);
    }
  }
  return segments;
}

/**
 * Mixed-draft tagged block: from `[SARNEG]` through later lines until a blank line.
 * A lowercase line such as `near the gate` is still part of the coded message.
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
    if (line.trim() === '') break;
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

/**
 * The marker flags a message only when it starts the text or a line. A mid-sentence
 * `[SARNEG]` mention is ordinary chat text, not a coded message.
 */
export function hasSarnegMarker(text: string): boolean {
  if (!text.includes(SARNEG_TAG)) return false;
  let lineStart = 0;
  for (let i = 0; i <= text.length; i += 1) {
    if (i !== text.length && text[i] !== '\n') continue;
    let j = lineStart;
    while (j < i && (text[j] === ' ' || text[j] === '\t')) j += 1;
    if (text.startsWith(SARNEG_TAG, j)) return true;
    lineStart = i + 1;
  }
  return false;
}

export interface SarnegPreview {
  /** Full wire text, including the `[SARNEG] ` tag unless `includeTag` is false. */
  wire: string;
  /** Body segments for display; `encoded` marks digits replaced with code-word letters. */
  segments: SarnegEncodedSegment[];
  includeTag: boolean;
}

/**
 * Encode for display: same wire text as `encodeSarneg`, plus segments so the composer can
 * highlight only the digits that were substituted.
 */
export function encodeSarnegPreview(plain: string, opts: EncodeOptions): SarnegPreview {
  const validated = validateSarnegWord(opts.word);
  if (!validated.ok) {
    throw new Error(`encodeSarnegPreview: invalid word (${validated.reason})`);
  }
  const includeTag = opts.includeTag !== false;
  const segments = encodeBodySegments(plain, validated.word, opts.keepGridZoneInClear === true);
  const body = segments.map((segment) => segment.text).join('');
  return { wire: includeTag ? `${SARNEG_TAG} ${body}` : body, segments, includeTag };
}

export function encodeSarneg(plain: string, opts: EncodeOptions): string {
  return encodeSarnegPreview(plain, opts).wire;
}

export function decodeSarneg(wire: string, word: string): string {
  const validated = validateSarnegWord(word);
  if (!validated.ok) {
    throw new Error(`decodeSarneg: invalid word (${validated.reason})`);
  }
  const { body } = stripSarnegTag(wire);
  let out = '';
  for (const run of splitMentionRuns(body)) {
    if (run.mention) {
      out += run.text;
      continue;
    }
    for (const ch of run.text) {
      out += decodeChar(ch, validated.word);
    }
  }
  return out;
}

/** Kept MGRS zone at the start of a body (`17s …` / `17sKSAC`), only when that option is on. */
const CLEAR_MGRS_ZONE_PREFIX_RE = /^\s*\d{1,2}[A-Za-z](?=\s|[A-Za-z])/;

/** MeshCore/MeshCom composer multi-part prefix, e.g. `[1/2] `. */
const MULTIPART_PREFIX_RE = /^\s*\[\d{1,2}\/\d{1,2}\]\s*/;

/** Strip a leading `[n/m] ` multi-part prefix so SARNEG checks see the real body. */
export function stripMultipartPrefix(text: string): string {
  return text.replace(MULTIPART_PREFIX_RE, '');
}

/**
 * Unmarked heuristic: two or more consecutive A–Z that are all letters of that day's word.
 * Mention labels are skipped: their capitals are names, not coded digits.
 *
 * Wire-format shape is enforced so ordinary traffic stays out:
 * - cleartext is lowercase, so any other capital means this is plain text;
 * - digits are encoded to letters, so only an optional leading clear MGRS zone may
 *   keep digits.
 */
export function looksLikeUnmarkedSarneg(body: string, word: string): boolean {
  const validated = validateSarnegWord(word);
  if (!validated.ok) return false;
  // Encoded digits are the only uppercase letters in a SARNEG body; bail out cheaply.
  if (!/[A-Z]/.test(body)) return false;
  const letters = new Set(validated.word.split(''));
  let sawCodeRun = false;
  let leadingRun = true;
  for (const run of splitMentionRuns(body)) {
    if (run.mention) continue;
    let text = run.text;
    if (leadingRun) text = text.replace(CLEAR_MGRS_ZONE_PREFIX_RE, '');
    leadingRun = false;
    if (/\d/.test(text)) return false;
    let streak = 0;
    for (const ch of text) {
      if (!/^[A-Z]$/.test(ch)) {
        streak = 0;
        continue;
      }
      // Any capital outside the word is cleartext (wire format lowercases it).
      if (!letters.has(ch)) return false;
      streak += 1;
      if (streak >= 2) sawCodeRun = true;
    }
  }
  return sawCodeRun;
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
