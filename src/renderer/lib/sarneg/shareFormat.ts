import type { SarnegDatedWord } from './types';
import { validateSarnegWord } from './word';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Reject non-calendar UTC dates (e.g. 2026-02-30, 2025-02-29). */
export function isValidUtcCalendarDate(date: string): boolean {
  if (!DATE_RE.test(date)) return false;
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  const d = Number(date.slice(8, 10));
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * Serialize as `SARNEG1:WORD` or `SARNEG1:WORD;YYYY-MM-DD=OTHER;…`.
 */
export function serializeSarnegShare(primary: string, dated: readonly SarnegDatedWord[]): string {
  const validated = validateSarnegWord(primary);
  if (!validated.ok) {
    throw new Error(`serializeSarnegShare: invalid primary (${validated.reason})`);
  }
  const parts = [`SARNEG1:${validated.word}`];
  const sorted = [...dated].sort((a, b) => a.date.localeCompare(b.date));
  for (const entry of sorted) {
    if (!isValidUtcCalendarDate(entry.date)) continue;
    const w = validateSarnegWord(entry.word);
    if (!w.ok) continue;
    parts.push(`${entry.date}=${w.word}`);
  }
  return parts.length === 1 ? parts[0] : `${parts[0]};${parts.slice(1).join(';')}`;
}

/**
 * Parse `SARNEG1:WORD` or dated share blobs. Returns null on malformed input.
 */
export function parseSarnegShare(
  text: string,
): { primary: string; dated: SarnegDatedWord[] } | null {
  const trimmed = text.trim();
  if (!trimmed.toUpperCase().startsWith('SARNEG1:')) return null;
  const body = trimmed.slice(trimmed.indexOf(':') + 1);
  if (!body) return null;

  const segments = body
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length === 0) return null;

  const primaryRaw = segments[0];
  // First segment may be bare WORD or (defensive) DATE=WORD — only bare word is primary.
  if (primaryRaw.includes('=')) return null;
  const primary = validateSarnegWord(primaryRaw);
  if (!primary.ok) return null;

  const dated: SarnegDatedWord[] = [];
  for (const seg of segments.slice(1)) {
    const eq = seg.indexOf('=');
    if (eq <= 0) return null;
    const date = seg.slice(0, eq).trim();
    const wordRaw = seg.slice(eq + 1).trim();
    if (!isValidUtcCalendarDate(date)) return null;
    const word = validateSarnegWord(wordRaw);
    if (!word.ok) return null;
    dated.push({ date, word: word.word });
  }

  return { primary: primary.word, dated };
}
