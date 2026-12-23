/**
 * Cross-protocol keyword / regular-expression chat alerts. Rules are stored in SQLite
 * app settings (via the synced app-settings cache) and evaluated only on newly arrived
 * messages, independent of the conversation mute bell.
 */
import type { MeshProtocol } from '@/shared/meshProtocol';

import { getAppSettingsRaw, mergeAppSetting } from './appSettingsStorage';
import { parseStoredJson } from './parseStoredJson';
import { REGISTERED_MESH_PROTOCOLS } from './types';

const CHAT_KEYWORD_ALERTS_KEY = 'chatKeywordAlerts';
export const CHAT_KEYWORD_ALERTS_MAX = 50;
const CHAT_KEYWORD_ALERT_PATTERN_MAX = 200;
export const CHAT_KEYWORD_ALERT_COOLDOWN_MS = 30_000;

export type ChatKeywordAlertScope = MeshProtocol | 'all';

export interface ChatKeywordAlertRule {
  id: string;
  pattern: string;
  regex: boolean;
  caseSensitive: boolean;
  scope: ChatKeywordAlertScope;
}

interface CompiledRule extends ChatKeywordAlertRule {
  matcher: RegExp | null;
}

const EMPTY_RULES: readonly ChatKeywordAlertRule[] = Object.freeze([]);
let cachedRules: readonly ChatKeywordAlertRule[] = EMPTY_RULES;
let compiledRules: readonly CompiledRule[] = Object.freeze([]);
let storageSynced = false;
let revision = 0;
let writes = Promise.resolve();
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface RegexGroupInfo {
  quantified: boolean;
  alternated: boolean;
}

/**
 * Conservative ReDoS screen: reject quantified groups that contain a quantifier or
 * alternation, plus backreferences. These are the classic nested-repetition shapes that
 * can block the renderer on a short non-matching payload. Legitimate rules remain
 * expressible as flat tokens, character classes, or non-quantified groups.
 */
export function isUnsafeChatKeywordRegex(pattern: string): boolean {
  const groups: RegexGroupInfo[] = [{ quantified: false, alternated: false }];
  let closed: RegexGroupInfo | null = null;
  let inClass = false;
  let justOpenedGroup = false;
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    if (inClass) {
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === ']') inClass = false;
      i += 1;
      continue;
    }
    if (ch === '\\') {
      const next = pattern[i + 1] ?? '';
      if (/[1-9]/.test(next) || next === 'k') return true;
      i += 2;
      closed = null;
      justOpenedGroup = false;
      continue;
    }
    if (ch === '[') {
      inClass = true;
      i += 1;
      closed = null;
      justOpenedGroup = false;
      continue;
    }
    if (ch === '(') {
      groups.push({ quantified: false, alternated: false });
      i += 1;
      closed = null;
      justOpenedGroup = true;
      continue;
    }
    if (ch === '?' && justOpenedGroup) {
      i += 1;
      justOpenedGroup = false;
      continue;
    }
    if (ch === '|') {
      groups[groups.length - 1].alternated = true;
      i += 1;
      closed = null;
      justOpenedGroup = false;
      continue;
    }
    if (ch === ')') {
      const group = groups.pop();
      if (!group) return true;
      if (groups.length > 0) {
        const parent = groups[groups.length - 1];
        if (group.quantified || group.alternated) {
          parent.quantified = parent.quantified || group.quantified;
          parent.alternated = parent.alternated || group.alternated;
        }
      }
      closed = group;
      i += 1;
      justOpenedGroup = false;
      continue;
    }
    if (ch === '*' || ch === '+' || ch === '?' || ch === '{') {
      let length = 1;
      if (ch === '{') {
        let j = i + 1;
        while (j < pattern.length && pattern[j] >= '0' && pattern[j] <= '9') j += 1;
        if (j === i + 1) {
          i += 1;
          closed = null;
          justOpenedGroup = false;
          continue;
        }
        if (pattern[j] === ',') {
          j += 1;
          while (j < pattern.length && pattern[j] >= '0' && pattern[j] <= '9') j += 1;
        }
        if (pattern[j] !== '}') {
          i += 1;
          closed = null;
          justOpenedGroup = false;
          continue;
        }
        length = j - i + 1;
      }
      if (closed && (closed.quantified || closed.alternated)) return true;
      groups[groups.length - 1].quantified = true;
      i += length;
      closed = null;
      justOpenedGroup = false;
      continue;
    }
    i += 1;
    closed = null;
    justOpenedGroup = false;
  }
  return false;
}

export function compileChatKeywordAlertRule(pattern: string, regex: boolean): RegExp | null {
  try {
    if (regex) {
      if (isUnsafeChatKeywordRegex(pattern)) return null;
      // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
      // fallow-ignore-next-line added-suppression -- user-supplied regex validated and length-capped
      return new RegExp(pattern, 'u'); // eslint-disable-line security/detect-non-literal-regexp -- user-supplied pattern, length-capped and explicitly regex mode
    }
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
    // fallow-ignore-next-line added-suppression -- escaped literal pattern
    return new RegExp(escapeRegExp(pattern), 'u'); // eslint-disable-line security/detect-non-literal-regexp -- escaped literal pattern
  } catch {
    // catch-no-log-ok invalid user regex is reported to the caller as null
    return null;
  }
}

function isScope(value: unknown): value is ChatKeywordAlertScope {
  return (
    value === 'all' ||
    (typeof value === 'string' && REGISTERED_MESH_PROTOCOLS.includes(value as MeshProtocol))
  );
}

/** Validate/normalize untrusted stored or submitted rules. Invalid regexes are dropped. */
export function normalizeChatKeywordAlertRules(raw: unknown): ChatKeywordAlertRule[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatKeywordAlertRule[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const r = entry as Record<string, unknown>;
    const pattern =
      typeof r.pattern === 'string'
        ? r.pattern.trim().slice(0, CHAT_KEYWORD_ALERT_PATTERN_MAX)
        : '';
    if (!pattern) continue;
    const regex = r.regex === true;
    if (!compileChatKeywordAlertRule(pattern, regex)) continue;
    const caseSensitive = r.caseSensitive === true;
    const scope: ChatKeywordAlertScope = isScope(r.scope) ? r.scope : 'all';
    const key = `${scope}\0${regex ? '1' : '0'}\0${caseSensitive ? '1' : '0'}\0${pattern}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const id =
      typeof r.id === 'string' && r.id.trim() ? r.id.trim().slice(0, 64) : `rule-${out.length + 1}`;
    out.push({ id, pattern, regex, caseSensitive, scope });
    if (out.length >= CHAT_KEYWORD_ALERTS_MAX) break;
  }
  return out;
}

function rebuildCompiled(rules: readonly ChatKeywordAlertRule[]): void {
  compiledRules = Object.freeze(
    rules.map((rule) => {
      const source = rule.regex ? rule.pattern : escapeRegExp(rule.pattern);
      let matcher: RegExp | null;
      try {
        // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
        // fallow-ignore-next-line added-suppression -- validated user rule, length-capped
        matcher = new RegExp(source, rule.caseSensitive ? 'u' : 'iu'); // eslint-disable-line security/detect-non-literal-regexp -- validated user rule, length-capped
      } catch {
        // catch-no-log-ok normalize() already rejected invalid regex rules
        matcher = null;
      }
      return { ...rule, matcher };
    }),
  );
}

function cacheRules(next: readonly ChatKeywordAlertRule[]): readonly ChatKeywordAlertRule[] {
  if (next.length === 0) {
    cachedRules = EMPTY_RULES;
    rebuildCompiled(cachedRules);
    return cachedRules;
  }
  cachedRules = Object.freeze(next.map((r) => ({ ...r })));
  rebuildCompiled(cachedRules);
  return cachedRules;
}

function syncFromStorage(): void {
  try {
    const settings = parseStoredJson<Record<string, unknown>>(
      getAppSettingsRaw(),
      'chat keyword alerts',
    );
    cacheRules(normalizeChatKeywordAlertRules(settings?.[CHAT_KEYWORD_ALERTS_KEY]));
    storageSynced = true;
  } catch (e: unknown) {
    console.debug('[renderer/lib/chatKeywordAlerts] catch:', e);
    cacheRules(EMPTY_RULES);
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('mesh-client:appSettings', () => {
    storageSynced = false;
  });
}

export function getChatKeywordAlertRules(): readonly ChatKeywordAlertRule[] {
  if (!storageSynced) syncFromStorage();
  return cachedRules;
}

export function subscribeChatKeywordAlertRules(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function saveChatKeywordAlertRules(rules: readonly ChatKeywordAlertRule[]): Promise<void> {
  revision++;
  const normalized = normalizeChatKeywordAlertRules(rules);
  const save = writes.then(async () => {
    await window.electronAPI.appSettings.set(CHAT_KEYWORD_ALERTS_KEY, JSON.stringify(normalized));
    mergeAppSetting(CHAT_KEYWORD_ALERTS_KEY, normalized, 'chat keyword alerts save');
    cacheRules(normalized);
    storageSynced = true;
    notify();
  });
  writes = save.catch((e: unknown) => {
    console.debug('[renderer/lib/chatKeywordAlerts] catch:', e);
  });
  return save;
}

export async function loadChatKeywordAlertRules(): Promise<void> {
  const before = revision;
  const raw = await window.electronAPI.appSettings.getAll();
  if (before !== revision) return;
  const stored = parseStoredJson<unknown>(
    raw[CHAT_KEYWORD_ALERTS_KEY],
    'chat keyword alerts hydrate',
  );
  const normalized = normalizeChatKeywordAlertRules(stored);
  cacheRules(normalized);
  storageSynced = true;
  mergeAppSetting(CHAT_KEYWORD_ALERTS_KEY, normalized, 'chat keyword alerts hydrate');
  notify();
}

/** Matching rules for one incoming message body and protocol. */
export function matchChatKeywordAlertRules(
  text: string,
  protocol: MeshProtocol,
): ChatKeywordAlertRule[] {
  if (!text) return [];
  const rules = getChatKeywordAlertRules();
  if (rules.length === 0) return [];
  const matched: ChatKeywordAlertRule[] = [];
  for (const rule of compiledRules) {
    if (rule.scope !== 'all' && rule.scope !== protocol) continue;
    if (!rule.matcher) continue;
    rule.matcher.lastIndex = 0;
    if (rule.matcher.test(text)) matched.push(rule);
  }
  return matched;
}
