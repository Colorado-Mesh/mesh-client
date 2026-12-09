/**
 * Meshtastic / MeshCore channel text uses `@[Display Name]` for replies, tapbacks,
 * path summaries, and inline references. This module splits payloads for display only.
 */

export type ChatMentionSegment =
  | { kind: 'text'; text: string }
  | { kind: 'mention'; label: string }
  | { kind: 'url'; url: string }
  | { kind: 'mdlink'; label: string; url: string };

const BRACKET_MENTION = /@\[([^\]]*)\]/gu;
const URL_DISALLOWED_CHAR = /[\s<>"{}|\\^`[\]]/;
const TRAILING_PUNCT = /[.,!?;:'"()]+$/;

/**
 * Scan a Markdown link destination starting right after `(` (at `start`), supporting balanced
 * parentheses such as `https://example.com/a_(b)/c`. Returns the index of the closing `)` or `-1`.
 */
function scanMarkdownLinkUrlEnd(text: string, start: number): number {
  const schemeLen = text.startsWith('https://', start)
    ? 8
    : text.startsWith('http://', start)
      ? 7
      : 0;
  if (schemeLen === 0) return -1;

  let parenDepth = 0;
  let pos = start + schemeLen;
  while (pos < text.length) {
    const ch = text[pos];
    if (ch === '(') {
      parenDepth += 1;
      pos += 1;
      continue;
    }
    if (ch === ')') {
      if (parenDepth === 0) {
        return pos > start + schemeLen ? pos : -1;
      }
      parenDepth -= 1;
      pos += 1;
      continue;
    }
    if (URL_DISALLOWED_CHAR.test(ch)) return -1;
    pos += 1;
  }
  return -1;
}

/** Find the next `http://` or `https://` occurrence at or after `from`, or `-1`. */
function findNextHttpScheme(
  text: string,
  from: number,
): { index: number; schemeLen: number } | null {
  let pos = from;
  while (pos < text.length) {
    const idx = text.indexOf('http', pos);
    if (idx === -1) return null;
    if (text.startsWith('https://', idx)) return { index: idx, schemeLen: 8 };
    if (text.startsWith('http://', idx)) return { index: idx, schemeLen: 7 };
    pos = idx + 4;
  }
  return null;
}

/**
 * Linear-time scanner for `[label](https?://...)` markdown links and bare `https?://...` URLs.
 * Disallows `[` and `\n` inside link labels so repeated unmatched `[` characters never rescan
 * overlapping suffixes.
 */
function splitByUrls(text: string): ChatMentionSegment[] {
  const out: ChatMentionSegment[] = [];
  let cursor = 0;
  let i = 0;
  let noMoreMdLinks = false;
  let nextBracket = text.indexOf('[', 0);
  let nextHttp = findNextHttpScheme(text, 0);

  while (i < text.length) {
    if (!noMoreMdLinks && nextBracket !== -1 && nextBracket < i) {
      nextBracket = text.indexOf('[', i);
    }
    if (nextHttp != null && nextHttp.index < i) {
      nextHttp = findNextHttpScheme(text, i);
    }
    const activeBracket = noMoreMdLinks ? -1 : nextBracket;

    if (activeBracket === -1 && nextHttp == null) break;

    if (activeBracket !== -1 && (nextHttp == null || activeBracket < nextHttp.index)) {
      // Scan linearly for the matching `]`, stopping immediately on another `[` or `\n`.
      let j = activeBracket + 1;
      while (j < text.length && text[j] !== ']' && text[j] !== '[' && text[j] !== '\n') {
        j += 1;
      }
      if (j === text.length) {
        // No `]`, `[`, or `\n` anywhere in the remaining suffix -> no markdown links remain.
        noMoreMdLinks = true;
        i = activeBracket + 1;
        continue;
      }
      if (text[j] === '[' || text[j] === '\n') {
        // Jump straight to the next `[` (or past `\n`) so repeated `[` stays O(n).
        i = text[j] === '[' ? j : j + 1;
        continue;
      }
      // Found `]` at `j`.
      if (j > activeBracket + 1 && text[j + 1] === '(') {
        const closeParen = scanMarkdownLinkUrlEnd(text, j + 2);
        if (closeParen !== -1) {
          if (activeBracket > cursor) {
            out.push({ kind: 'text', text: text.slice(cursor, activeBracket) });
          }
          out.push({
            kind: 'mdlink',
            label: text.slice(activeBracket + 1, j),
            url: text.slice(j + 2, closeParen),
          });
          cursor = closeParen + 1;
          i = cursor;
          continue;
        }
      }
      // Not a valid markdown link — advance past `[` so any bare URL inside `[...]` is still scanned.
      i = activeBracket + 1;
      continue;
    }

    // Handle bare URL starting at `nextHttp.index`.
    const { index: urlStart, schemeLen } = nextHttp!;
    let urlEnd = urlStart + schemeLen;
    while (urlEnd < text.length && !URL_DISALLOWED_CHAR.test(text[urlEnd])) {
      urlEnd += 1;
    }
    if (urlEnd === urlStart + schemeLen) {
      i = urlEnd;
      continue;
    }
    if (urlStart > cursor) {
      out.push({ kind: 'text', text: text.slice(cursor, urlStart) });
    }
    const raw = text.slice(urlStart, urlEnd);
    const url = raw.replace(TRAILING_PUNCT, '');
    out.push({ kind: 'url', url });
    if (raw.length > url.length) {
      out.push({ kind: 'text', text: raw.slice(url.length) });
    }
    cursor = urlEnd;
    i = cursor;
  }

  if (cursor < text.length) {
    out.push({ kind: 'text', text: text.slice(cursor) });
  }
  return out;
}

/**
 * Split `input` into plain text runs, `mention` runs (brackets stripped for display),
 * and `url` runs (http/https links). Unclosed `@[` is left as plain text.
 */
export function parseChatMentionSegments(input = ''): ChatMentionSegment[] {
  if (!input) return [];

  const out: ChatMentionSegment[] = [];
  let last = 0;
  BRACKET_MENTION.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = BRACKET_MENTION.exec(input)) !== null) {
    if (m.index > last) {
      out.push(...splitByUrls(input.slice(last, m.index)));
    }
    out.push({ kind: 'mention', label: m[1].trim() });
    last = m.index + m[0].length;
  }
  if (last < input.length) {
    out.push(...splitByUrls(input.slice(last)));
  }
  return out;
}

/** Defense-in-depth: only http(s) URLs are safe for chat link hrefs. */
export function isSafeChatUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch (e: unknown) {
    console.debug('[renderer/lib/chatMentionSegments] catch:', e);

    return false;
  }
}
