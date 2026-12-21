import type { createLowlight, LanguageFn } from 'lowlight';

export interface RngitHighlightToken {
  text: string;
  className?: string;
}

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  bash: 'bash',
  c: 'c',
  cc: 'cpp',
  cjs: 'javascript',
  cpp: 'cpp',
  cs: 'csharp',
  css: 'css',
  cxx: 'cpp',
  diff: 'diff',
  go: 'go',
  h: 'c',
  hpp: 'cpp',
  htm: 'xml',
  html: 'xml',
  ini: 'ini',
  java: 'java',
  js: 'javascript',
  json: 'json',
  jsonc: 'json',
  jsx: 'javascript',
  kt: 'kotlin',
  kts: 'kotlin',
  md: 'markdown',
  mjs: 'javascript',
  patch: 'diff',
  py: 'python',
  rs: 'rust',
  scss: 'scss',
  sh: 'bash',
  sql: 'sql',
  svg: 'xml',
  swift: 'swift',
  toml: 'ini',
  ts: 'typescript',
  tsx: 'typescript',
  xml: 'xml',
  yaml: 'yaml',
  yml: 'yaml',
  zsh: 'bash',
};

const LANGUAGE_BY_BASENAME: Record<string, string> = {
  dockerfile: 'dockerfile',
  makefile: 'makefile',
};

const LANGUAGE_LOADERS: Partial<Record<string, () => Promise<{ default: LanguageFn }>>> = {
  bash: () => import('highlight.js/lib/languages/bash'),
  c: () => import('highlight.js/lib/languages/c'),
  cpp: () => import('highlight.js/lib/languages/cpp'),
  csharp: () => import('highlight.js/lib/languages/csharp'),
  css: () => import('highlight.js/lib/languages/css'),
  diff: () => import('highlight.js/lib/languages/diff'),
  dockerfile: () => import('highlight.js/lib/languages/dockerfile'),
  go: () => import('highlight.js/lib/languages/go'),
  ini: () => import('highlight.js/lib/languages/ini'),
  java: () => import('highlight.js/lib/languages/java'),
  javascript: () => import('highlight.js/lib/languages/javascript'),
  json: () => import('highlight.js/lib/languages/json'),
  kotlin: () => import('highlight.js/lib/languages/kotlin'),
  makefile: () => import('highlight.js/lib/languages/makefile'),
  markdown: () => import('highlight.js/lib/languages/markdown'),
  python: () => import('highlight.js/lib/languages/python'),
  rust: () => import('highlight.js/lib/languages/rust'),
  scss: () => import('highlight.js/lib/languages/scss'),
  sql: () => import('highlight.js/lib/languages/sql'),
  swift: () => import('highlight.js/lib/languages/swift'),
  typescript: () => import('highlight.js/lib/languages/typescript'),
  xml: () => import('highlight.js/lib/languages/xml'),
  yaml: () => import('highlight.js/lib/languages/yaml'),
};

export function rngitLanguageForPath(path: string): string | null {
  const base = (path.split('/').pop() ?? '').toLowerCase();
  if (!base) return null;
  if (Object.hasOwn(LANGUAGE_BY_BASENAME, base)) return LANGUAGE_BY_BASENAME[base];
  const dot = base.lastIndexOf('.');
  if (dot < 0) return null;
  const extension = base.slice(dot + 1);
  return Object.hasOwn(LANGUAGE_BY_EXTENSION, extension) ? LANGUAGE_BY_EXTENSION[extension] : null;
}

type Lowlight = ReturnType<typeof createLowlight>;

let lowlightPromise: Promise<Lowlight> | null = null;
const registered = new Set<string>();

function loadLowlight(): Promise<Lowlight> {
  lowlightPromise ??= import('lowlight').then(({ createLowlight }) => createLowlight());
  return lowlightPromise;
}

async function getLowlight(language: string): Promise<Lowlight | null> {
  const loader = LANGUAGE_LOADERS[language];
  if (!loader) return null;
  const instance = await loadLowlight();
  if (!registered.has(language)) {
    const grammar = await loader();
    instance.register(language, grammar.default);
    registered.add(language);
  }
  return instance;
}

const CACHE_LIMIT = 4;
const highlightCache = new Map<string, RngitHighlightToken[]>();

function cacheKey(language: string, text: string): string {
  return `${language}\u0000${text}`;
}

function readCache(key: string): RngitHighlightToken[] | null {
  const hit = highlightCache.get(key);
  if (!hit) return null;
  highlightCache.delete(key);
  highlightCache.set(key, hit);
  return hit;
}

function writeCache(key: string, tokens: RngitHighlightToken[]): void {
  highlightCache.set(key, tokens);
  while (highlightCache.size > CACHE_LIMIT) {
    const oldest = highlightCache.keys().next().value;
    if (oldest === undefined) break;
    highlightCache.delete(oldest);
  }
}

interface HighlightNode {
  type: string;
  value?: string;
  children?: unknown[];
  properties?: Record<string, unknown>;
}

function flattenChildren(children: unknown[] | undefined, out: RngitHighlightToken[]): void {
  if (!Array.isArray(children)) return;
  for (const child of children) {
    if (child && typeof child === 'object') flattenNode(child as HighlightNode, out);
  }
}

function flattenNode(node: HighlightNode, out: RngitHighlightToken[]): void {
  if (node.type === 'text' && typeof node.value === 'string') {
    if (node.value) out.push({ text: node.value });
    return;
  }
  if (node.type !== 'element') {
    flattenChildren(node.children, out);
    return;
  }
  const rawClass = node.properties?.className;
  const classes = Array.isArray(rawClass)
    ? rawClass
    : typeof rawClass === 'string'
      ? [rawClass]
      : [];
  const safeClasses = classes
    .filter((name): name is string => typeof name === 'string' && /^hljs-[\w-]+$/.test(name))
    .join(' ');
  const before = out.length;
  flattenChildren(node.children, out);
  if (safeClasses) {
    for (let i = before; i < out.length; i += 1) {
      out[i] = {
        ...out[i],
        className: out[i].className ? `${safeClasses} ${out[i].className}` : safeClasses,
      };
    }
  }
}

const MAX_HIGHLIGHT_TEXT_CHARS = 128 * 1024;

/**
 * Lazily load the grammar for a path and return flat, safe token spans.
 * Returns null for unknown languages, oversized previews, or when highlighting fails.
 */
export async function highlightRngitCode(
  path: string,
  text: string,
): Promise<RngitHighlightToken[] | null> {
  const language = rngitLanguageForPath(path);
  if (!language) return null;
  if (text.length > MAX_HIGHLIGHT_TEXT_CHARS) return null;
  const key = cacheKey(language, text);
  const cached = readCache(key);
  if (cached) return cached;
  try {
    const instance = await getLowlight(language);
    if (!instance) return null;
    const tree = instance.highlight(language, text);
    const tokens: RngitHighlightToken[] = [];
    flattenChildren(tree.children, tokens);
    writeCache(key, tokens);
    return tokens;
  } catch (e) {
    console.debug(
      `[rngitHighlight] ${language} failed: ${e instanceof Error ? e.message : String(e)}`,
    );
    return null;
  }
}
