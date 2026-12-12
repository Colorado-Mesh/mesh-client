import { githubHeadingSlug } from './docLinks';

const utf8Bytes = (value: string): number => new TextEncoder().encode(value).byteLength;

export interface MarkdownSection {
  /** Heading text without leading # markers. */
  title: string;
  /** Full section including the heading line. */
  body: string;
  level: number;
}

export interface PreferredDocsAnchor {
  /** Heading slug */
  anchor: string;
}

/** Split markdown into ## / ### sections (level 2–3). Leading preamble is dropped. */
export function splitMarkdownSections(markdown: string): MarkdownSection[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const sections: MarkdownSection[] = [];
  let current: MarkdownSection | null = null;
  for (const line of lines) {
    const match = /^(#{2,3})\s+(.+?)\s*$/.exec(line);
    const hashes = match?.[1];
    const title = match?.[2];
    if (hashes && title) {
      if (current) sections.push(current);
      current = { title: title.trim(), body: line, level: hashes.length };
      continue;
    }
    if (current) current.body += `\n${line}`;
  }
  if (current) sections.push(current);
  return sections;
}

function normalizeToken(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Tokens from category ids (ble-connection → ble, connection) and free text. */
export function tokensFromFindings(values: string[]): Set<string> {
  const out = new Set<string>();
  for (const value of values) {
    const normalized = normalizeToken(value);
    if (!normalized) continue;
    for (const part of normalized.split(/\s+/)) {
      if (part.length >= 3) out.add(part);
    }
  }
  return out;
}

function sectionScore(section: MarkdownSection, tokens: Set<string>): number {
  if (tokens.size === 0) return 0;
  const hay = normalizeToken(`${section.title}\n${section.body}`);
  let score = 0;
  for (const token of tokens) {
    if (!hay.includes(token)) continue;
    score += section.title.toLowerCase().includes(token) ? 3 : 1;
  }
  return score;
}

/**
 * Prefer explicitly requested heading anchors first, then token-scored sections.
 * Returns empty string when nothing fits.
 */
export function selectDocsExcerpts(
  markdown: string,
  findingHints: string[],
  maxBytes: number,
  preferredAnchors: readonly PreferredDocsAnchor[] = [],
): { text: string; truncated: boolean; sectionCount: number } {
  if (maxBytes <= 0) return { text: '', truncated: true, sectionCount: 0 };
  const sections = splitMarkdownSections(markdown);
  if (sections.length === 0) {
    const clipped = clipUtf8(markdown.trim(), maxBytes);
    return {
      text: clipped.text,
      truncated: clipped.truncated || clipped.text.length < markdown.trim().length,
      sectionCount: clipped.text ? 1 : 0,
    };
  }

  const preferredSet = new Set(
    preferredAnchors.map((entry) => entry.anchor).filter((anchor) => anchor.length > 0),
  );
  const chosen: MarkdownSection[] = [];
  let used = 0;

  const addSection = (section: MarkdownSection): 'ok' | 'skip' | 'full' | 'clip' => {
    if (chosen.includes(section)) return 'skip';
    const piece = section.body.trim();
    if (!piece) return 'skip';
    const bytes = utf8Bytes(piece) + (chosen.length ? 2 : 0);
    if (used + bytes > maxBytes) {
      return chosen.length === 0 ? 'clip' : 'full';
    }
    chosen.push(section);
    used += bytes;
    return 'ok';
  };

  const clipFirst = (
    section: MarkdownSection,
  ): { text: string; truncated: boolean; sectionCount: number } => {
    const clipped = clipUtf8(section.body.trim(), maxBytes);
    return { text: clipped.text, truncated: true, sectionCount: clipped.text ? 1 : 0 };
  };

  if (preferredSet.size > 0) {
    for (const section of sections) {
      if (!preferredSet.has(githubHeadingSlug(section.title))) continue;
      const result = addSection(section);
      if (result === 'clip') return clipFirst(section);
      if (result === 'full') break;
    }
  }

  // When preferred anchors already matched, skip fuzzy fill so unrelated protocol docs
  // (e.g. MeshCore contacts) cannot contaminate an MQTT/BLE preferred section.
  const preferredMatched = preferredSet.size > 0 && chosen.length > 0;
  if (!preferredMatched) {
    const tokens = tokensFromFindings(findingHints);
    const ranked = sections
      .map((section, index) => ({ section, index, score: sectionScore(section, tokens) }))
      .sort((a, b) => b.score - a.score || a.index - b.index);

    for (const row of ranked) {
      // Never pack zero-score sections when preferred anchors were requested but missed —
      // that dumps unrelated docs into the prompt.
      if (row.score === 0 && (chosen.length > 0 || preferredSet.size > 0)) break;
      const result = addSection(row.section);
      if (result === 'clip') return clipFirst(row.section);
      if (result === 'full') break;
    }
  }

  // Preserve document order for readability.
  chosen.sort((a, b) => sections.indexOf(a) - sections.indexOf(b));
  const text = chosen.map((s) => s.body.trim()).join('\n\n');
  // Budget 'full' / score-0 stop both leave some sections out; clip paths return earlier.
  return {
    text,
    truncated: chosen.length < sections.length,
    sectionCount: chosen.length,
  };
}

function clipUtf8(value: string, maxBytes: number): { text: string; truncated: boolean } {
  if (utf8Bytes(value) <= maxBytes) return { text: value, truncated: false };
  let lo = 0;
  let hi = value.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (utf8Bytes(value.slice(0, mid)) <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  return { text: value.slice(0, lo).trimEnd(), truncated: true };
}
