#!/usr/bin/env node
/**
 * Build docs/log-message-codes.md from src/shared/logMessageIds.ts + logMessageHelpMap.ts.
 *
 * Usage:
 *   node scripts/generate-log-message-codes.mjs
 *   node scripts/generate-log-message-codes.mjs --check
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const PRETTIER_CLI = path.join(
  path.dirname(require.resolve('prettier/package.json')),
  'bin',
  'prettier.cjs',
);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const LOG_MESSAGE_IDS_PATH = path.join(ROOT, 'src', 'shared', 'logMessageIds.ts');
export const LOG_MESSAGE_HELP_MAP_PATH = path.join(ROOT, 'src', 'shared', 'logMessageHelpMap.ts');
export const GENERATED_DOC_PATH = path.join(ROOT, 'docs', 'log-message-codes.md');

/**
 * Prettier-format markdown so generate/check stay in sync with pre-commit --write.
 * @param {string} markdown
 * @returns {string}
 */
export function formatLogMessageCodesWithPrettier(markdown) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-log-message-codes-'));
  const tmpFile = path.join(tmpDir, 'log-message-codes.md');
  try {
    fs.writeFileSync(tmpFile, markdown, 'utf8');
    const result = spawnSync(process.execPath, [PRETTIER_CLI, '--write', tmpFile], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (result.status !== 0) {
      const err = (result.stderr || result.stdout || '').trim() || 'prettier failed';
      throw new Error(`generate-log-message-codes: ${err}`);
    }
    return fs.readFileSync(tmpFile, 'utf8');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * @param {string} source
 * @returns {Record<string, string>}
 */
/**
 * @param {string} literal
 * @returns {string | null}
 */
export function decodeLogMessageIdsRegistryLiteral(literal) {
  const trimmed = literal.trim();
  if (trimmed.startsWith('"')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/\\'/g, "'").replace(/\\\\/g, '\\');
  }
  return null;
}

export function parseLogMessageIdsRegistry(source) {
  /** @type {Record<string, string>} */
  const out = {};
  const re = /^\s*(mcL\d{4,}):\s*('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"),?/gm;
  let m;
  while ((m = re.exec(source)) !== null) {
    const decoded = decodeLogMessageIdsRegistryLiteral(m[2]);
    if (decoded !== null) out[m[1]] = decoded;
  }
  return out;
}

/**
 * @param {string} source
 * @returns {Record<string, { helpTopicId?: string; logCategory?: string; note?: string }>}
 */
export function parseLogMessageHelpMap(source) {
  /** @type {Record<string, { helpTopicId?: string; logCategory?: string; note?: string }>} */
  const out = {};
  const entryRe = /^\s*(mcL\d{4,}):\s*\{([\s\S]*?)^\s*\},?/gm;
  let m;
  while ((m = entryRe.exec(source)) !== null) {
    const id = m[1];
    const body = m[2];
    /** @type {{ helpTopicId?: string; logCategory?: string; note?: string }} */
    const overlay = {};
    const topic = /helpTopicId:\s*'([^']+)'/.exec(body);
    const cat = /logCategory:\s*'([^']+)'/.exec(body);
    const note = /note:\s*'([^']*)'/.exec(body);
    if (topic) overlay.helpTopicId = topic[1];
    if (cat) overlay.logCategory = cat[1];
    if (note) overlay.note = note[1];
    out[id] = overlay;
  }
  return out;
}

/**
 * @param {Record<string, string>} ids
 * @param {Record<string, { helpTopicId?: string; logCategory?: string; note?: string }>} helpMap
 * @returns {string}
 */
/** Escape cell text for a markdown pipe table (backslashes, then pipes). */
export function escapeMarkdownTableCell(text) {
  return text.replaceAll('\\', '\\\\').replaceAll('|', '\\|');
}

export function formatLogMessageCodesMarkdown(ids, helpMap) {
  const sorted = Object.keys(ids).sort((a, b) => a.localeCompare(b, 'en'));
  const mapped = sorted.filter((id) => {
    const h = helpMap[id];
    return h && (h.helpTopicId || h.logCategory);
  });

  const lines = [];
  lines.push('# Log message codes (`mcL####`)');
  lines.push('');
  lines.push(
    'Production `console.warn` / `console.error` lines carry a stable `mcL####` token so maintainers can grep a support zip to the call site. Quote these codes when filing an issue or pasting a Discord summary. They are **not** a substitute for [Log Analyze](log-analysis.md) or the connection troubleshooter.',
  );
  lines.push('');
  lines.push(
    'This page is **auto-generated** by `pnpm run generate:log-message-codes` from `src/shared/logMessageIds.ts` and curated overlays in `src/shared/logMessageHelpMap.ts`. Do not hand-edit.',
  );
  lines.push('');
  lines.push('## Mapped to known solutions');
  lines.push('');
  if (mapped.length === 0) {
    lines.push('_No curated overlays yet._');
    lines.push('');
  } else {
    lines.push('| Code | Analyze / help topic | Note |');
    lines.push('| ---- | -------------------- | ---- |');
    for (const id of mapped) {
      const h = helpMap[id] ?? {};
      const topic = h.helpTopicId ?? (h.logCategory ? `log:${h.logCategory}` : '');
      const note = h.note ?? ids[id] ?? '';
      lines.push(`| \`${id}\` | \`${topic}\` | ${escapeMarkdownTableCell(note)} |`);
    }
    lines.push('');
  }

  lines.push('## Full registry');
  lines.push('');
  lines.push('| Code | Owner note |');
  lines.push('| ---- | ---------- |');
  for (const id of sorted) {
    const note = escapeMarkdownTableCell(ids[id] ?? '');
    lines.push(`| \`${id}\` | ${note} |`);
  }
  lines.push('');
  return lines.join('\n');
}

/**
 * @param {{ check?: boolean; root?: string; outPath?: string }} [opts]
 * @returns {{ code: number; written: boolean; idCount: number }}
 */
export function runGenerateLogMessageCodes(opts = {}) {
  const root = opts.root ?? ROOT;
  const outPath = opts.outPath ?? path.join(root, 'docs', 'log-message-codes.md');
  const idsSource = fs.readFileSync(path.join(root, 'src', 'shared', 'logMessageIds.ts'), 'utf8');
  const mapSource = fs.readFileSync(
    path.join(root, 'src', 'shared', 'logMessageHelpMap.ts'),
    'utf8',
  );
  const ids = parseLogMessageIdsRegistry(idsSource);
  const helpMap = parseLogMessageHelpMap(mapSource);
  const next = formatLogMessageCodesWithPrettier(formatLogMessageCodesMarkdown(ids, helpMap));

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
        'check:log-message-codes: docs/log-message-codes.md is stale. Run: pnpm run generate:log-message-codes',
      );
      return { code: 1, written: false, idCount: Object.keys(ids).length };
    }
    return { code: 0, written: false, idCount: Object.keys(ids).length };
  }

  if (prev !== next) {
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, next, 'utf8');
    return { code: 0, written: true, idCount: Object.keys(ids).length };
  }
  return { code: 0, written: false, idCount: Object.keys(ids).length };
}

function main() {
  const check = process.argv.includes('--check');
  const result = runGenerateLogMessageCodes({ check });
  if (result.code === 0) {
    console.log(
      check
        ? `check:log-message-codes: ok (${result.idCount} ids)`
        : result.written
          ? `generate:log-message-codes: wrote ${result.idCount} ids`
          : `generate:log-message-codes: unchanged (${result.idCount} ids)`,
    );
  }
  process.exit(result.code);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
