/**
 * Pure helpers for i18n-auto-translate.mjs (unit-tested).
 */

/**
 * MT engines can space out __PHn__ tokens (e.g. __ PH0 __, __ PH 1 __) or add an extra
 * underscore on one side (Bergamot emits `___PH0__` / `__PH0___`); restore consumes all of it.
 * Also used by the quality gate to spot a token that was never restored.
 */
const MT_PLACEHOLDER_TOKEN_RE = /_{2,}\s*PH\s*(\d+)\s*_{2,}/gi;

/**
 * Restoration regex: the token shape above, plus bare residue. When MT drops or mangles the
 * underscores (whole-string brand shields → "PH0" / "Ph0", or a single stray "_" left on one
 * side such as "_PH0__"), the leftovers are consumed with the token so they cannot end up glued
 * to the restored term. The bare form is only rewritten when a matching placeholder index
 * exists — avoids rewriting prose "PH". One regex means one left-to-right pass.
 * Groups: 1 = spaced token index, 2 = bare index.
 */
const MT_ANY_PH_TOKEN_RE =
  /_{2,}\s*PH\s*(\d+)\s*_{2,}|_*(?<![A-Za-z0-9])PH\s*(\d+)(?![A-Za-z0-9])_*/gi;

/**
 * Any `PH<digits>` run, with no boundary rules, so residue glued to letters or single underscores
 * is found too. The gate only reports tokens the English source lacks.
 */
const MT_BARE_PH_RESIDUE_RE = /PH\d+/gi;

/** @param {string} s */
const lowerCase = (s) => s.toLowerCase();

/** Underscore glued to a restored `{{placeholder}}` — never legitimate in UI copy. */
const STRAY_PLACEHOLDER_UNDERSCORE_RE = /_\{\{|\}\}_/;

/**
 * @param {string[]} terms
 * @returns {RegExp | null}
 */
function buildProtectedTermRe(terms) {
  if (terms.length === 0) return null;
  const alternation = [...terms]
    .sort((a, b) => b.length - a.length)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
  return new RegExp(`(?<![\\w-])(?:${alternation})(?![\\w-])`, 'g'); // eslint-disable-line security/detect-non-literal-regexp -- terms escaped above
}

/**
 * Replace i18next {{name}} tokens — and any `protectedTerms` (brand / protocol names
 * check:i18n requires verbatim) — with opaque __PHn__ markers before MT.
 *
 * `underscores[i]` records how many underscores the *source* text had directly before and after
 * placeholder `i`. They sit next to the shield's own `__` and are indistinguishable from the
 * extra underscore the engine sometimes adds, so {@link restorePlaceholders} re-adds exactly
 * this many instead of guessing. An underscore shared by two adjacent placeholders belongs to
 * the earlier one's `trail`.
 *
 * @param {string} str
 * @param {string[]} [protectedTerms]
 * @returns {{ stripped: string; placeholders: string[]; underscores: { lead: number; trail: number }[] }}
 */
export function stripPlaceholders(str, protectedTerms = []) {
  const placeholders = [];
  const shield = (m) => {
    const idx = placeholders.length;
    placeholders.push(m);
    return `__PH${idx}__`;
  };
  let stripped = str.replace(/\{\{[^}]+\}\}/g, shield);
  const termRe = buildProtectedTermRe(protectedTerms);
  if (termRe) stripped = stripped.replace(termRe, shield);
  return { stripped, placeholders, underscores: sourceUnderscores(stripped, placeholders.length) };
}

/** @param {string} s */
function leadingUnderscores(s) {
  let n = 0;
  while (n < s.length && s[n] === '_') n++;
  return n;
}

/** @param {string} s */
function trailingUnderscores(s) {
  let n = 0;
  while (n < s.length && s[s.length - 1 - n] === '_') n++;
  return n;
}

/**
 * Source-owned underscores around each shield token in `stripped` (the text between tokens, not
 * the shield's own `__` pairs).
 *
 * @param {string} stripped
 * @param {number} count
 * @returns {{ lead: number; trail: number }[]}
 */
function sourceUnderscores(stripped, count) {
  const out = Array.from({ length: count }, () => ({ lead: 0, trail: 0 }));
  let prev = null;
  let prevEnd = 0;
  for (const m of stripped.matchAll(/__PH(\d+)__/g)) {
    const cur = out[Number(m[1])];
    if (!cur) continue;
    const gap = stripped.slice(prevEnd, m.index);
    const run = leadingUnderscores(gap);
    if (run === gap.length) {
      // Only underscores between the tokens: they hug the earlier token.
      if (prev) prev.trail = run;
      else cur.lead = run;
    } else {
      if (prev) prev.trail = run;
      cur.lead = trailingUnderscores(gap);
    }
    prev = cur;
    prevEnd = m.index + m[0].length;
  }
  if (prev) prev.trail = leadingUnderscores(stripped.slice(prevEnd));
  return out;
}

/** Ukrainian apostrophe words MT splits with spaces (з 'єднання, зв' язку). */
const UK_SPLIT_APOSTROPHE_RE = /([а-яіїєґА-ЯІЇЄҐ])\s*['\u2019\u02bc]\s*([а-яіїєґА-ЯІЇЄҐ])/g;

/**
 * Locale-specific cleanup of MT output before it is saved (trims surrounding whitespace).
 *
 * @param {string} text
 * @param {string} localeDir
 * @returns {string}
 */
export function normalizeMachineTranslation(text, localeDir) {
  let out = String(text).trim();
  if (localeDir === 'uk') out = out.replace(UK_SPLIT_APOSTROPHE_RE, "$1'$2");
  return out;
}

/**
 * Restore i18next placeholders after MT, tolerating spaced __ PH n __ variants
 * and bare PH n residue when the engine drops the underscores.
 *
 * A token whose index has no placeholder is left in the text on purpose, so the parent's
 * unrestored-token quality gate (`translationGateIssues`) can reject the translation instead of
 * the text silently losing words.
 *
 * Every underscore touching a token is consumed (engine residue included) and only the
 * `underscores` the source text really had are written back.
 *
 * @param {string} str
 * @param {string[]} placeholders
 * @param {{ lead: number; trail: number }[]} [underscores] from {@link stripPlaceholders}
 * @returns {string}
 */
export function restorePlaceholders(str, placeholders, underscores = []) {
  if (placeholders.length === 0) return str;
  // One pass over the original text: restored text (and the source underscores re-added with it)
  // is never rescanned, so a later bare-PH match cannot swallow an underscore we just restored.
  return str.replace(MT_ANY_PH_TOKEN_RE, (match, spacedIdx, bareIdx) => {
    const idx = Number(spacedIdx ?? bareIdx);
    const placeholder = placeholders[idx];
    if (placeholder === undefined) return match;
    const own = underscores[idx];
    return `${'_'.repeat(own?.lead ?? 0)}${placeholder}${'_'.repeat(own?.trail ?? 0)}`;
  });
}

/** Segments that must not be used as nested object keys (prototype pollution). */
const UNSAFE_LOCALE_KEY_PARTS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Strip dangerous control characters from a UTF-8 JSON document before `writeFileSync`.
 * Preserves TAB/LF/CR so pretty-printed `JSON.stringify` output stays valid JSON.
 * Remote translation APIs return strings that become file content; this blocks NUL/C1
 * controls (and Unicode line/paragraph separators) from reaching the locale file body.
 *
 * @param {string} body
 * @returns {string}
 */
export function sanitizeLocaleTranslationJsonFileBodyForDisk(body) {
  const noCtl = String(body).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\u2028\u2029]/g, ''); // eslint-disable-line no-control-regex
  try {
    return JSON.stringify(JSON.parse(noCtl), null, 2) + '\n';
  } catch {
    // catch-no-log-ok: if stripped text is not valid JSON, persist control-stripped body only
    return noCtl;
  }
}

/**
 * Set a nested string value on a plain locale object using a dotted path (e.g. `tabs.chat`).
 * Rejects prototype-pollution paths; only assigns through own enumerable object slots.
 *
 * @param {Record<string, unknown>} obj
 * @param {string} dotKey
 * @param {string} value
 */
export function setDeepLocaleValue(obj, dotKey, value) {
  const parts = dotKey.split('.');
  if (parts.length === 0 || parts.some((p) => p.length === 0)) {
    throw new Error(`Invalid locale key path (empty segment): "${dotKey}"`);
  }
  for (const part of parts) {
    if (UNSAFE_LOCALE_KEY_PARTS.has(part)) {
      throw new Error(`Unsafe locale key segment "${part}" in "${dotKey}"`);
    }
  }

  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    const existing =
      Object.hasOwn(cur, part) &&
      typeof cur[part] === 'object' &&
      cur[part] !== null &&
      !Array.isArray(cur[part])
        ? /** @type {Record<string, unknown>} */ (cur[part])
        : undefined;
    if (existing === undefined) {
      const next = {};
      cur[part] = next;
      cur = next;
    } else {
      cur = existing;
    }
  }
  const last = parts[parts.length - 1];
  cur[last] = value;
}

// Multi-word brands / protocol phrases stripped before the single-token list.
const SKIP_AUDIT_PHRASE_RE =
  /\b(Colorado Mesh|Nomad Network|Ripple Networks|mesh-client|Mesh-Client|Liam's|CalTopo|LetsMesh|MeshMapper|Flood Advert|Discovery Flood|Room Advert|Neighbor Info|Node Info|SharedArrayBuffer|TCP\/IP|Wi-Fi|GitHub|Reticulum)\b/gi;

// Tokens that are legitimately identical across languages and should not be
// treated as "untranslated" when a locale value matches English verbatim.
const SKIP_AUDIT_RE =
  /\b(TAK|Discord|Meshtastic|MeshCore|MQTT|LoRa|GPS|BLE|SNR|RSSI|dBm|Hz|MHz|kHz|bps|ACK|NAK|CSV|JSON|URL|URI|UUID|API|WiFi|USB|Bluetooth|SX126x|GPIO|Base64|base64|AES-128|AES-256|SHA-256|NTP|Hops?|MGRS|Firmware|Router|Flood|Advert|ADVERT|FLOOD|DIRECT|LOCAL|TXT_MSG|Sniffer|Repeater|Repeaters|Radio|Client|Imperial|hello|GitHub|LXMF|LXST|RNS|MECP|RMAP|SSID|DHCP|NMEA|NodeInfo|Telemetry|NeighborInfo|DiscoveryFlood|RoomAdvert|Zinc)\b/gi;

/** Leaf keys that must stay English (protocol chips / wire samples) — never audit-retranslate. */
const SKIP_AUDIT_LEAF_KEYS = new Set([
  'floodAdvertButton',
  'floodAdvertSection',
  'buttonFloodAdvert',
  'sendButtonDm',
  'pinPlaceholder',
  'channelPsksPlaceholder',
  'guestPasswordPlaceholder',
  'filterChipAdvert',
  'filterChipFlood',
  'filterChipDirect',
  'filterChipLocal',
  'filterChipTxtMsg',
  'filterChipGrpTxt',
  'filterChipPath',
  'filterChipTrace',
  'filterChipAnon',
]);

/**
 * Key prefixes whose values are protobuf-derived codes, hardware proper nouns,
 * theme palette names, mesh network presets, or routing-port protocol identifiers.
 * Machine translation turns "ANZ" into sentences, "TAK" into "yes", and "Zinc"
 * into metal nouns, so these stay English everywhere.
 */
const KEEP_ENGLISH_KEY_PREFIXES = [
  'radioPanel.regions.',
  'radioPanel.modemPresets.',
  'radioPanel.oledTypes.',
  'radioPanel.displayUnits.',
  'radioPanel.spreadFactors.',
  'appPanel.themePreset.',
  'appPanel.themeSurfaces.',
  'connectionPanel.meshcorePreset.',
  'diagnosticsPanel.routingPort.',
];

/**
 * Device-role *labels* are protocol terms and brands (Client, Router, TAK). Translators
 * turn them into false friends ("Oberfräse" for Router, "Tak"/"yes" for TAK), so labels
 * stay English while the accompanying descriptions are still translated.
 */
const KEEP_ENGLISH_KEY_PATTERNS = [
  /^radioPanel\.bandwidthKhz$/,
  /^radioPanel\.deviceRoles\.[A-Z0-9_]+\.label$/,
  // TAK role blurbs are short and brand-dominated; every engine renders the brand
  // as the Turkish/Polish word "tak" or transliterates it away.
  /^radioPanel\.deviceRoles\.TAK(?:_TRACKER)?\.description$/,
];

/** @param {string} key */
export function isKeepEnglishKey(key) {
  return (
    KEEP_ENGLISH_KEY_PREFIXES.some((prefix) => key.startsWith(prefix)) ||
    KEEP_ENGLISH_KEY_PATTERNS.some((pattern) => pattern.test(key))
  );
}

/**
 * True for wire samples / filesystem paths / hex blobs that look translated
 * only because letter runs survive stripping (MAC addresses, identity paths).
 * @param {string} enVal
 */
function looksLikeTechnicalSample(enVal) {
  const t = enVal.trim();
  if (t.length === 0) return false;
  // MAC / colon-hex (split avoids nested-quantifier regex)
  const macParts = t.split(':');
  if (
    macParts.length === 6 &&
    macParts.every((part) => part.length === 2 && /^[0-9A-Fa-f]{2}$/.test(part))
  ) {
    return true;
  }
  // Hex digests / ellipsis-truncated hashes (length checks avoid unbounded quantifiers)
  const hexBody = t.replace(/(?:…|\.\.\.)$/u, '');
  if (/^[0-9A-Fa-f]+$/u.test(hexBody) && hexBody.length >= 8 && t.length <= 128) return true;
  // Path / URI samples only — a bare slash (e.g. "WiFi/HTTP") is not enough.
  if (!/\s/.test(t) && looksLikePathOrUriSample(t)) return true;
  // snake_case network ids used as placeholders
  if (!/\s/.test(t) && t.includes('_') && /^[a-z][a-z0-9_]*$/i.test(t)) return true;
  return false;
}

/**
 * True for filesystem / URI wire samples (not protocol token pairs like "WiFi/HTTP").
 * @param {string} t
 */
function looksLikePathOrUriSample(t) {
  if (t.startsWith('~/') || t.startsWith('/') || t.startsWith('hash:/')) return true;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return true;
  // Relative path with an extension (page/index.mu, dir/config.txt). A dotted
  // label with no slash (Ch.Util) is not a filename.
  if ((t.includes('/') || t.startsWith('~/')) && /\.[a-z0-9]{1,5}$/i.test(t)) return true;
  return false;
}

/**
 * Returns true when an English value contains enough non-technical content to
 * be worth machine-translating. Values that reduce to nothing after stripping
 * placeholders and known loanwords/brands are skipped in --audit mode.
 * @param {string} enVal
 */
function hasTranslatableContent(enVal) {
  if (looksLikeTechnicalSample(enVal)) return false;
  const stripped = enVal
    .replace(/\{\{[^}]+\}\}/g, '') // remove i18next {{placeholders}}
    .replace(SKIP_AUDIT_PHRASE_RE, '')
    .replace(SKIP_AUDIT_RE, '')
    .replace(/[^a-zA-Z]/g, '')
    .trim();
  return stripped.length >= 4;
}

/**
 * Keys to machine-translate for one locale: present in English but absent locally,
 * optionally restricted to keys newly added in English vs git HEAD.
 * With auditIdentical=true, also includes keys whose locale value equals English
 * (present but never translated), skipping values that are legitimately identical
 * (pure brand names, technical loanwords, placeholder-only strings).
 *
 * @param {string[]} enKeys
 * @param {Record<string, unknown>} existingFlat
 * @param {Set<string> | null} addedEnglishKeysSet — keys in working-tree EN not in HEAD EN; null if unknown
 * @param {{ translateAllGaps: boolean; hasGitBaseline: boolean; auditIdentical?: boolean; enFlat?: Record<string, unknown> | null }} opts
 * @returns {string[]}
 */
export function filterMissingKeysToTranslate(enKeys, existingFlat, addedEnglishKeysSet, opts) {
  const { translateAllGaps, hasGitBaseline, auditIdentical = false, enFlat = null } = opts;
  return enKeys.filter((k) => {
    // Keep-English keys are copied verbatim rather than machine-translated, so they
    // are only "missing" when absent from the locale entirely.
    if (isKeepEnglishKey(k)) return !(k in existingFlat);
    if (k in existingFlat) {
      const leaf = k.split('.').pop() ?? k;
      if (SKIP_AUDIT_LEAF_KEYS.has(leaf)) return false;
      return (
        auditIdentical &&
        enFlat !== null &&
        existingFlat[k] === enFlat[k] &&
        typeof enFlat[k] === 'string' &&
        hasTranslatableContent(enFlat[k])
      );
    }
    if (translateAllGaps) return true;
    if (!hasGitBaseline || addedEnglishKeysSet === null) {
      return true;
    }
    return addedEnglishKeysSet.has(k);
  });
}

/**
 * What a run would machine-translate for one locale given its current flat values: `missing` is
 * every eligible path, `keys` the string-valued subset in work order (new English keys in
 * incremental mode). Call it again with the locale as loaded for translation to drop keys that
 * were filled since the plan was made.
 *
 * @param {{
 *   enKeys: string[],
 *   enFlat: Record<string, unknown>,
 *   addedEnglishKeysSet: Set<string> | null,
 *   addedEnglishKeysOrdered: string[],
 *   translateAllGaps: boolean,
 *   hasGitBaseline: boolean,
 *   auditIdentical: boolean,
 * }} ctx
 * @param {Record<string, unknown>} existingFlat
 * @returns {{ missing: string[], keys: string[] }}
 */
export function eligibleKeysForLocale(ctx, existingFlat) {
  const { enKeys, enFlat, addedEnglishKeysSet, addedEnglishKeysOrdered } = ctx;
  const { translateAllGaps, hasGitBaseline, auditIdentical } = ctx;
  const missing = filterMissingKeysToTranslate(enKeys, existingFlat, addedEnglishKeysSet, {
    translateAllGaps,
    hasGitBaseline,
    auditIdentical,
    enFlat,
  });
  const keys =
    !translateAllGaps && !auditIdentical && addedEnglishKeysOrdered.length > 0
      ? addedEnglishKeysOrdered.filter((k) => !(k in existingFlat) && typeof enFlat[k] === 'string')
      : missing.filter((k) => typeof enFlat[k] === 'string');
  return { missing, keys };
}

/**
 * `setDeepLocaleValue` that reports a rejected key instead of throwing, so one bad key path
 * cannot abort the rest of a locale.
 *
 * @param {Record<string, unknown>} obj
 * @param {string} dotKey
 * @param {string} value
 * @returns {{ ok: true } | { ok: false, message: string }}
 */
export function trySetLocaleValue(obj, dotKey, value) {
  try {
    setDeepLocaleValue(obj, dotKey, value);
    return { ok: true };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Read `--prefix a.b,c.d` (or `--prefix=a.b,c.d`) from argv. Returns null when absent.
 * @param {string[]} argv
 * @returns {string[] | null}
 */
export function parseKeyPrefixes(argv) {
  const idx = argv.findIndex((a) => a === '--prefix' || a.startsWith('--prefix='));
  if (idx === -1) return null;
  const raw = argv[idx].startsWith('--prefix=')
    ? argv[idx].slice('--prefix='.length)
    : argv[idx + 1];
  // Fail closed: a missing operand must not silently widen a scoped run to every key.
  if (raw === undefined || raw.startsWith('-')) {
    throw new Error('--prefix requires a comma-separated list of key prefixes');
  }
  const prefixes = raw
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (prefixes.length === 0) {
    throw new Error('--prefix requires a comma-separated list of key prefixes');
  }
  return prefixes;
}

/**
 * True when `key` equals a prefix or sits beneath it at a dot boundary
 * (`modulePanel` matches `modulePanel.x`, not `modulePanelExtra.x`).
 * @param {string} key
 * @param {string[] | null} prefixes
 */
export function matchesKeyPrefix(key, prefixes) {
  if (prefixes === null) return true;
  return prefixes.some((p) => {
    const base = p.endsWith('.') ? p.slice(0, -1) : p;
    return key === base || key.startsWith(`${base}.`);
  });
}

const MAX_TRANSLATE_JOBS = 15;
const DEFAULT_MAX_TRANSLATE_JOBS = 4;

/**
 * Read `--jobs N` (or `--jobs=N`) from argv. Returns undefined when absent; fails closed on a
 * missing or option-like operand.
 * @param {string[]} argv
 * @returns {string | undefined}
 */
function parseJobsFlag(argv) {
  const idx = argv.findIndex((a) => a === '--jobs' || a.startsWith('--jobs='));
  if (idx === -1) return undefined;
  const raw = argv[idx].startsWith('--jobs=') ? argv[idx].slice('--jobs='.length) : argv[idx + 1];
  if (raw === undefined || raw === '' || raw.startsWith('-')) {
    throw new Error('--jobs requires a positive integer');
  }
  return raw;
}

/**
 * How many locales translate in parallel (each worker owns one single-threaded WASM runtime).
 * `--jobs N` beats `I18N_TRANSLATE_JOBS`, which beats `min(4, cpuCount - 1)` (at least 1).
 *
 * @param {string[]} argv
 * @param {string | undefined} envJobs
 * @param {number} cpuCount
 * @returns {number}
 */
export function resolveTranslateJobs(argv, envJobs, cpuCount) {
  const raw =
    parseJobsFlag(argv) ?? (envJobs !== undefined && envJobs !== '' ? envJobs : undefined);
  if (raw !== undefined) {
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 1) {
      throw new Error('--jobs / I18N_TRANSLATE_JOBS must be a positive integer');
    }
    return Math.min(MAX_TRANSLATE_JOBS, parsed);
  }
  return Math.max(1, Math.min(DEFAULT_MAX_TRANSLATE_JOBS, cpuCount - 1));
}

/**
 * Protocol terms that `check:i18n` quality rules need verbatim and that Bergamot turns into
 * false friends when it sees them as plain English (Flood -> water, advert -> commercial).
 * Shielded like brands before translation. Verified against a real run: without this,
 * "Flood Advert" came back as "Hochwasserwerbung" and failed the quality rules.
 */
export const EXTRA_SHIELD_TERMS = [
  'Flood Advert',
  'Flood advert',
  'flood advert',
  'Flood',
  'flood',
  'Advert',
  'advert',
  'Adverts',
  'adverts',
];

/**
 * Quality gate for one machine translation. An output that fails any check is withheld (not
 * written): `check:i18n` reports quality violations as errors, so saving one would block the
 * commit, while a missing key only warns and falls back to English at runtime.
 *
 * @param {{ locale: string, flatKey: string, val: string, enVal: string }} args
 * @param {{
 *   localeStringQualityIssues: (a: { locale: string, flatKey: string, val: string, enVal: string }) => string[],
 *   interpolationPlaceholderIssues: (enVal: string, val: string) => string[],
 *   localeValueParityIssues: (a: { locale: string, flatKey: string, val: string, enVal: string }) => string[],
 * }} checks injected so this module stays dependency-free
 * @returns {string[]} human-readable reasons; empty when the translation may be written
 */
export function translationGateIssues(args, checks) {
  const { val, enVal } = args;
  if (typeof val !== 'string' || val.trim() === '') return ['empty translation'];
  const issues = [
    ...checks.localeStringQualityIssues(args),
    ...checks.interpolationPlaceholderIssues(enVal, val),
    ...checks.localeValueParityIssues(args),
  ];
  // `search` ignores the global flag's lastIndex, so the shared regex stays stateless.
  if (val.search(MT_PLACEHOLDER_TOKEN_RE) !== -1) {
    issues.push('unrestored __PHn__ placeholder token');
  } else {
    // Bare residue (`PH3`, `_PH3`, `xPH3`) that restoration left behind: it only rewrites a known
    // index and never one glued to a letter. Anything the English source does not itself contain
    // is shield residue, not copy.
    const sourceTokens = new Set((enVal.match(MT_BARE_PH_RESIDUE_RE) ?? []).map(lowerCase));
    const stray = (val.match(MT_BARE_PH_RESIDUE_RE) ?? []).filter(
      (token) => !sourceTokens.has(lowerCase(token)),
    );
    if (stray.length > 0) {
      issues.push(`unrestored PHn placeholder residue (${[...new Set(stray)].join(', ')})`);
    }
  }
  if (STRAY_PLACEHOLDER_UNDERSCORE_RE.test(val) && !STRAY_PLACEHOLDER_UNDERSCORE_RE.test(enVal)) {
    issues.push('stray underscore next to a {{placeholder}}');
  }
  return issues;
}
/**
 * First line of a locale's withheld-output report. A key that was missing stays missing (English
 * at runtime); an `--audit` key keeps the English value it already had.
 *
 * @param {string} tag e.g. `[de]`
 * @param {{ hadValue: boolean }[]} withheld
 * @returns {string}
 */
export function withheldHeadline(tag, withheld) {
  const unchanged = withheld.filter((w) => w.hadValue).length;
  const missing = withheld.length - unchanged;
  const states = [];
  if (missing > 0) states.push(`${missing} left missing → English at runtime`);
  if (unchanged > 0) states.push(`${unchanged} left unchanged, still identical to English`);
  return `${tag} withheld ${withheld.length} translation(s) that fail check:i18n quality rules (${states.join('; ')}):`;
}

/**
 * How to retry a withheld key with the engine. Plain `--prefix` is not enough: the default mode
 * only translates keys new in English vs HEAD, so a committed key needs `--all` (missing) or
 * `--audit` (present but still identical to English).
 */
export const WITHHELD_RETRY_HINT =
  'translate those keys by hand or with a coding agent, or retry them with the engine: ' +
  '`--all --prefix <key>` for a key left missing, `--audit --prefix <key>` for a key left identical to English.';

/**
 * Run async jobs with bounded concurrency.
 * @template T
 * @param {T[]} items
 * @param {number} concurrency
 * @param {(item: T, index: number) => Promise<void>} worker
 */
export async function mapWithConcurrency(items, concurrency, worker) {
  const limit = Math.max(1, concurrency);
  let nextIndex = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      await worker(items[index], index);
    }
  });
  await Promise.all(runners);
}
