import { getAppSettingsRaw, mergeAppSetting } from '@/renderer/lib/appSettingsStorage';
import { parseStoredJson } from '@/renderer/lib/parseStoredJson';

const REACH_CHECK_CODE_PREFIX_SETTING_KEY = 'meshcoreReachCheckCodePrefix';

/** Mesh Health Check codes use `MHC-` unless a community's server is configured otherwise. */
const DEFAULT_REACH_CHECK_CODE_PREFIXES: readonly string[] = ['MHC'];

const CODE_PREFIX_RE = /^[A-Z0-9]{1,8}$/;

export type ReachCheckCodePrefixesParse =
  | {
      ok: true;
      /** Uppercased, de-duplicated prefixes in the order the user typed them. */
      prefixes: readonly string[];
      /** Canonical storage and field text, e.g. `MHC, CM`. */
      text: string;
    }
  | { ok: false; error: 'invalid' };

/** Reads a typed prefix list (`MHC, CM`). Blank falls back to the default `MHC`. */
export function readReachCheckCodePrefixesInput(raw: string): ReachCheckCodePrefixesParse {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, prefixes: DEFAULT_REACH_CHECK_CODE_PREFIXES, text: defaultText() };
  }
  const prefixes: string[] = [];
  for (const part of trimmed.split(',')) {
    const prefix = part.trim().toUpperCase();
    if (!prefix) continue;
    if (!CODE_PREFIX_RE.test(prefix)) return { ok: false, error: 'invalid' };
    if (!prefixes.includes(prefix)) prefixes.push(prefix);
  }
  if (prefixes.length === 0) {
    return { ok: true, prefixes: DEFAULT_REACH_CHECK_CODE_PREFIXES, text: defaultText() };
  }
  return { ok: true, prefixes, text: prefixes.join(', ') };
}

function defaultText(): string {
  return DEFAULT_REACH_CHECK_CODE_PREFIXES.join(', ');
}

/**
 * Parsed prefixes and canonical text for the saved setting, or the defaults when the stored value
 * is missing, blank, or no longer valid.
 */
function readStored(): { prefixes: readonly string[]; text: string } {
  const parsed = parseStoredJson<{ meshcoreReachCheckCodePrefix?: unknown }>(
    getAppSettingsRaw(),
    'getReachCheckCodePrefixes',
  );
  const raw = parsed?.meshcoreReachCheckCodePrefix;
  if (typeof raw !== 'string') {
    return { prefixes: DEFAULT_REACH_CHECK_CODE_PREFIXES, text: defaultText() };
  }
  const result = readReachCheckCodePrefixesInput(raw);
  return result.ok
    ? { prefixes: result.prefixes, text: result.text }
    : { prefixes: DEFAULT_REACH_CHECK_CODE_PREFIXES, text: defaultText() };
}

// Chat parses one message body per rendered row, so cache by the raw app-settings blob instead
// of re-parsing JSON every time.
let cachedRaw: string | null | undefined;
let cached: { prefixes: readonly string[]; text: string } | null = null;

function readCached(): { prefixes: readonly string[]; text: string } {
  const raw = getAppSettingsRaw();
  if (cached == null || raw !== cachedRaw) {
    cachedRaw = raw;
    cached = readStored();
  }
  return cached;
}

/** Prefixes the Chat Health Check flair recognizes, e.g. `['MHC', 'CM']`. */
export function getReachCheckCodePrefixes(): readonly string[] {
  return readCached().prefixes;
}

/** Saved prefix list as shown in the App panel, e.g. `MHC, CM` (default `MHC`). */
export function getReachCheckCodePrefixText(): string {
  return readCached().text;
}

/**
 * Saves an already checked prefix list. False when storage refused the write; the earlier list
 * stays saved.
 */
export function setReachCheckCodePrefixes(text: string): boolean {
  const parsed = readReachCheckCodePrefixesInput(text);
  if (!parsed.ok) return false;
  mergeAppSetting(REACH_CHECK_CODE_PREFIX_SETTING_KEY, parsed.text, 'setReachCheckCodePrefixes');
  return getReachCheckCodePrefixText() === parsed.text;
}
