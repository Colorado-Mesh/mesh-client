#!/usr/bin/env node
/**
 * Scan allowlisted troubleshooting markdown for `<!-- help-topics: … -->` markers and
 * write `src/shared/helpTopics.generated.ts`. Use `--check` to fail if the file is stale.
 *
 * Usage:
 *   node scripts/generate-help-topics.mjs
 *   node scripts/generate-help-topics.mjs --check
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** @type {readonly string[]} */
export const HELP_TOPIC_DOC_PATHS = Object.freeze([
  'docs/troubleshooting.md',
  'docs/troubleshooting-meshcore.md',
  'docs/troubleshooting-reticulum.md',
  'docs/troubleshooting-meshcom.md',
  'docs/log-analysis.md',
]);

export const GENERATED_PATH = path.join(ROOT, 'src', 'shared', 'helpTopics.generated.ts');

const MARKER_RE = /^<!--\s*help-topics:\s*([^>]+?)\s*-->\s*$/;
const HEADING_RE = /^(#{1,6})\s+(.+?)\s*$/;
const CAUSE_TOKEN_RE = /^[a-z][a-z0-9_]*$/;
const LOG_ID_RE = /^[a-z0-9-]+$/;

/**
 * GitHub / MkDocs heading slug (keep in sync with `githubHeadingSlug` in src/shared/docLinks.ts).
 * @param {string} heading
 * @returns {string}
 */
export function githubHeadingSlug(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

/**
 * @param {string} token
 * @returns {boolean}
 */
export function isValidHelpTopicToken(token) {
  if (CAUSE_TOKEN_RE.test(token)) return true;
  if (!token.startsWith('log:')) return false;
  const id = token.slice(4);
  if (!id || id.startsWith('-') || id.endsWith('-') || id.includes('--')) return false;
  return LOG_ID_RE.test(id);
}

/**
 * @param {string} raw
 * @returns {string[]}
 */
export function parseHelpTopicTokens(raw) {
  return raw
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * @typedef {{ id: string; docsPage: string; docsAnchor: string; sourcePath: string }} HelpTopicHit
 */

/**
 * @param {string} markdown
 * @param {string} docsPage basename without .md
 * @param {string} sourcePath repo-relative path for errors
 * @returns {HelpTopicHit[]}
 */
export function parseHelpTopicMarkers(markdown, docsPage, sourcePath) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  /** @type {HelpTopicHit[]} */
  const hits = [];
  /** @type {{ char: string; len: number } | null} */
  let openFence = null;
  /** @type {{ text: string; base: string; occurrence: number } | null} */
  let currentHeading = null;
  const seenBases = new Map();

  for (const line of lines) {
    const fenceMatch = /^([ \t]*)(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const fence = fenceMatch[2];
      const char = fence[0];
      const len = fence.length;
      const rest = (fenceMatch[3] ?? '').trim();
      if (openFence === null) {
        openFence = { char, len };
      } else if (char === openFence.char && len >= openFence.len && rest === '') {
        openFence = null;
      }
      continue;
    }
    if (openFence !== null) continue;

    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      const text = headingMatch[2].trim();
      const base = githubHeadingSlug(text);
      const count = seenBases.get(base) ?? 0;
      seenBases.set(base, count + 1);
      currentHeading = {
        text,
        base,
        occurrence: count,
      };
      continue;
    }

    const markerMatch = MARKER_RE.exec(line.trim());
    if (!markerMatch) continue;
    if (!currentHeading) {
      throw new Error(`${sourcePath}: help-topics marker has no preceding heading`);
    }
    const tokens = parseHelpTopicTokens(markerMatch[1]);
    if (tokens.length === 0) {
      throw new Error(`${sourcePath}: empty help-topics marker under "${currentHeading.text}"`);
    }
    const docsAnchor =
      currentHeading.occurrence === 0
        ? currentHeading.base
        : `${currentHeading.base}-${currentHeading.occurrence}`;
    for (const id of tokens) {
      if (!isValidHelpTopicToken(id)) {
        throw new Error(
          `${sourcePath}: invalid help-topic token "${id}" under "${currentHeading.text}"`,
        );
      }
      hits.push({ id, docsPage, docsAnchor, sourcePath });
    }
  }

  return hits;
}

/**
 * @param {Iterable<{ id: string; docsPage: string; docsAnchor: string; sourcePath?: string }>} hits
 * @returns {Record<string, { id: string; docsPage: string; docsAnchor: string }>}
 */
export function mergeHelpTopicHits(hits) {
  /** @type {Record<string, { id: string; docsPage: string; docsAnchor: string; sourcePath?: string }>} */
  const byId = {};
  for (const hit of hits) {
    const existing = byId[hit.id];
    if (existing) {
      throw new Error(
        `Duplicate help-topic id "${hit.id}" in ${hit.sourcePath ?? hit.docsPage} ` +
          `(already mapped from ${existing.sourcePath ?? existing.docsPage})`,
      );
    }
    byId[hit.id] = hit;
  }
  /** @type {Record<string, { id: string; docsPage: string; docsAnchor: string }>} */
  const out = {};
  for (const id of Object.keys(byId).sort()) {
    const hit = byId[id];
    out[id] = { id: hit.id, docsPage: hit.docsPage, docsAnchor: hit.docsAnchor };
  }
  return out;
}

/**
 * @param {string} value
 * @returns {string}
 */
function tsSingleQuoted(value) {
  return `'${String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/**
 * @param {string} id
 * @returns {string}
 */
function tsObjectKey(id) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(id) ? id : tsSingleQuoted(id);
}

/**
 * @param {Record<string, { id: string; docsPage: string; docsAnchor: string }>} byId
 * @returns {string}
 */
export function formatHelpTopicsGeneratedTs(byId) {
  const ids = Object.keys(byId);
  const entries = ids
    .map((id) => {
      const t = byId[id];
      return (
        `  ${tsObjectKey(id)}: {\n` +
        `    id: ${tsSingleQuoted(t.id)},\n` +
        `    docsPage: ${tsSingleQuoted(t.docsPage)},\n` +
        `    docsAnchor: ${tsSingleQuoted(t.docsAnchor)},\n` +
        `  }`
      );
    })
    .join(',\n');
  const idList = ids.map((id) => `  ${tsSingleQuoted(id)}`).join(',\n');
  return (
    `// AUTO-GENERATED by scripts/generate-help-topics.mjs — do not edit.\n` +
    `\n` +
    `export interface HelpTopicDefinition {\n` +
    `  id: string;\n` +
    `  docsPage: string;\n` +
    `  docsAnchor: string;\n` +
    `}\n` +
    `\n` +
    `export const HELP_TOPIC_BY_ID: Readonly<Partial<Record<string, HelpTopicDefinition>>> = {\n` +
    `${entries}${ids.length ? ',\n' : ''}` +
    `};\n` +
    `\n` +
    `export const HELP_TOPIC_IDS: readonly string[] = [\n` +
    `${idList}${ids.length ? ',\n' : ''}` +
    `];\n`
  );
}

/**
 * @param {{ root?: string; paths?: readonly string[] }} [opts]
 * @returns {Record<string, { id: string; docsPage: string; docsAnchor: string }>}
 */
export function collectHelpTopicsFromDocs(opts = {}) {
  const root = opts.root ?? ROOT;
  const paths = opts.paths ?? HELP_TOPIC_DOC_PATHS;
  /** @type {HelpTopicHit[]} */
  const hits = [];
  for (const rel of paths) {
    const abs = path.join(root, rel);
    const markdown = fs.readFileSync(abs, 'utf8');
    const docsPage = path.basename(rel, '.md');
    hits.push(...parseHelpTopicMarkers(markdown, docsPage, rel));
  }
  return mergeHelpTopicHits(hits);
}

/**
 * @param {{ check?: boolean; root?: string; outPath?: string }} [opts]
 * @returns {{ code: number; written: boolean; topicCount: number }}
 */
export function runGenerateHelpTopics(opts = {}) {
  const root = opts.root ?? ROOT;
  const outPath = opts.outPath ?? path.join(root, 'src', 'shared', 'helpTopics.generated.ts');
  const byId = collectHelpTopicsFromDocs({ root });
  const next = formatHelpTopicsGeneratedTs(byId);
  // Read directly and handle ENOENT — do not existsSync() then read/write (CodeQL js/file-system-race).
  let prev = null;
  try {
    prev = fs.readFileSync(outPath, 'utf8');
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? err.code : undefined;
    if (code !== 'ENOENT') throw err;
  }
  if (opts.check) {
    if (prev !== next) {
      console.error(
        'check:help-topics: src/shared/helpTopics.generated.ts is stale or hand-edited. Run: pnpm run generate:help-topics',
      );
      return { code: 1, written: false, topicCount: Object.keys(byId).length };
    }
    return { code: 0, written: false, topicCount: Object.keys(byId).length };
  }
  if (prev !== next) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, next, 'utf8');
    return { code: 0, written: true, topicCount: Object.keys(byId).length };
  }
  return { code: 0, written: false, topicCount: Object.keys(byId).length };
}

function main() {
  const check = process.argv.includes('--check');
  try {
    const result = runGenerateHelpTopics({ check });
    if (result.code !== 0) process.exit(result.code);
    if (check) {
      console.error(`check:help-topics: ok (${result.topicCount} topics)`);
    } else if (result.written) {
      console.error(`generate:help-topics: wrote ${result.topicCount} topics`);
    } else {
      console.error(`generate:help-topics: up to date (${result.topicCount} topics)`);
    }
  } catch (err) {
    console.error('generate:help-topics:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

const isMain =
  Boolean(process.argv[1]) &&
  path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);

if (isMain) {
  main();
}
