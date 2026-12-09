#!/usr/bin/env node
/**
 * Auto-translate missing keys in non-English locale files, offline, with Mozilla's Bergamot
 * (Firefox Translations) WASM engine. No network at translate time, no rate limits.
 *
 * One-time setup: `pnpm run setup:translation-packs` (also run by `pnpm run setup:dev`;
 * `pnpm run check:environment` reports whether the packs are present).
 *
 * Usage:
 *   node scripts/i18n-auto-translate.mjs
 *   node scripts/i18n-auto-translate.mjs --all
 *   node scripts/i18n-auto-translate.mjs --audit   (also retranslates values still identical to English)
 *   node scripts/i18n-auto-translate.mjs --audit --prefix modulePanel,flasher.stackStoppedHint
 *     (limit any mode to keys equal to or nested under the comma-separated prefixes)
 *   node scripts/i18n-auto-translate.mjs --jobs 4   (locales translated in parallel; default min(4, cpus-1))
 *   I18N_TRANSLATE_ALL=1 node scripts/i18n-auto-translate.mjs
 *   I18N_TRANSLATE_JOBS=2 node scripts/i18n-auto-translate.mjs
 *
 * By default (with git), only keys that are new in en/translation.json vs HEAD are translated
 * for each locale. Use --all or I18N_TRANSLATE_ALL=1 to backfill every key missing from a locale.
 * Use --audit to additionally retranslate any key whose locale value is still identical to English.
 *
 * Quality gate: every machine translation is checked with the same rules `pnpm run check:i18n`
 * enforces per value (locale quality rules, interpolation placeholders, brands, whitespace and
 * newline parity, hops / verbatim-key rules). A failing output is withheld and
 * reported (key + reason) instead of written, because `check:i18n` fails on bad strings but only
 * warns on missing ones. A withheld key stays as it was: missing (English at runtime), or, under
 * --audit, still identical to English. Fill them by hand or with a coding agent, or retry with
 * `--all --prefix <key>` (missing) / `--audit --prefix <key>` (identical). A run that only
 * withholds keys still exits 0; engine errors, and keys that cannot be written, exit 1.
 *
 * Each locale is saved as soon as it finishes, and in-flight locales are saved on SIGINT/SIGTERM.
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';

import {
  PROTECTED_BRANDS,
  PROTECTED_PROTOCOL_TOKENS,
  interpolationPlaceholderIssues,
  localeStringQualityIssues,
  localeValueParityIssues,
} from './check-i18n-quality.mjs';
import {
  EXTRA_SHIELD_TERMS,
  eligibleKeysForLocale,
  isKeepEnglishKey,
  mapWithConcurrency,
  matchesKeyPrefix,
  parseKeyPrefixes,
  resolveTranslateJobs,
  sanitizeLocaleTranslationJsonFileBodyForDisk,
  translationGateIssues,
  trySetLocaleValue,
  WITHHELD_RETRY_HINT,
  withheldHeadline,
} from './i18n-auto-translate-lib.mjs';
import {
  ENGINE_PACK_ID,
  LOCALE_PACKS,
  buildRuntimeBundle,
  createPackManager,
  ensurePacks,
  hasZstdSupport,
  loadRuntimeLib,
  packIdForLocale,
  resolvePackDir,
} from './lib/bergamot-runtime.mjs';

const PROTECTED_MT_TERMS = [
  ...new Set([...PROTECTED_BRANDS, ...PROTECTED_PROTOCOL_TOKENS, ...EXTRA_SHIELD_TERMS]),
];

const __dirname = dirname(fileURLToPath(import.meta.url));
const LOCALES_DIR = join(__dirname, '../src/renderer/locales');
const LOCALES_ROOT = resolve(LOCALES_DIR);
const WRITE_SUBPROCESS = join(__dirname, 'i18n-auto-translate-write-subprocess.mjs');
const WORKER_PATH = join(__dirname, 'lib/bergamot-translate-worker.mjs');

/** Locale directories this script maintains (source of truth: scripts/lib/bergamot-runtime.mjs). */
const LANG_CODES = LOCALE_PACKS.map(({ dir }) => ({ dir }));

const WITHHELD_PRINT_LIMIT = 15;

// ── Utilities ─────────────────────────────────────────────────────────────────

function flatten(obj, prefix = '') {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'object' && v !== null) {
      Object.assign(out, flatten(v, key));
    } else {
      out[key] = v;
    }
  }
  return out;
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return {};
  }
}

function readJsonFromGit(refPath) {
  const result = spawnSync('git', ['show', refPath], { encoding: 'utf8' });
  if (result.status !== 0 || !result.stdout) return null;
  try {
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
}

/** Short tag for startup line only. */
function shortRunMode(translateAllGaps, hasGitBaseline, auditIdentical) {
  if (auditIdentical) return translateAllGaps ? '--all --audit' : '--audit';
  if (translateAllGaps) return '--all gap vs EN';
  if (hasGitBaseline) return 'incremental (new EN vs HEAD)';
  return 'gap vs EN (no HEAD)';
}

/**
 * Stage-then-rename write via a subprocess (see i18n-auto-translate-write-subprocess.mjs) so a
 * partial write cannot truncate a locale file.
 */
function persistLocale(dir, target) {
  const outPath = resolve(join(LOCALES_ROOT, `${dir}/translation.json`));
  const body = sanitizeLocaleTranslationJsonFileBodyForDisk(JSON.stringify(target, null, 2) + '\n');
  const persist = spawnSync(process.execPath, [WRITE_SUBPROCESS, LOCALES_ROOT, outPath], {
    input: body,
    encoding: 'utf8',
    maxBuffer: 50 * 1024 * 1024,
    // Large locale JSON + antivirus/FS latency can exceed 60s on some hosts.
    timeout: 180_000,
  });
  if (persist.error) {
    throw persist.error;
  }
  if (persist.status !== 0) {
    throw new Error(
      persist.stderr?.trim() || `locale persist subprocess exited with status ${persist.status}`,
    );
  }
}

/**
 * Translate `jobs` for one locale on a dedicated worker thread.
 * Resolves once the worker reports done; rejects if it crashes before that.
 */
function runLocaleWorker({ bundlePath, packDir, lang, jobs, onMessage }) {
  return new Promise((resolvePromise, reject) => {
    const worker = new Worker(WORKER_PATH, {
      workerData: {
        bundlePath,
        packDir,
        packId: packIdForLocale(lang.dir),
        localeDir: lang.dir,
        jobs,
        protectedTerms: PROTECTED_MT_TERMS,
      },
    });
    let finished = false;
    worker.on('message', (msg) => {
      if (msg.type === 'done') {
        finished = true;
        resolvePromise();
        return;
      }
      onMessage(msg);
    });
    worker.on('error', reject);
    worker.on('exit', (code) => {
      if (!finished) {
        reject(new Error(`translation worker for ${lang.dir} exited early (code ${code})`));
      }
    });
  });
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  const translateAllGaps = process.argv.includes('--all') || process.env.I18N_TRANSLATE_ALL === '1';
  const auditIdentical = process.argv.includes('--audit') || process.env.I18N_AUDIT === '1';
  const keyPrefixes = parseKeyPrefixes(process.argv);
  const jobsPerRun = resolveTranslateJobs(
    process.argv,
    process.env.I18N_TRANSLATE_JOBS,
    availableParallelism(),
  );

  const enPath = join(LOCALES_DIR, 'en/translation.json');
  const en = readJson(enPath);
  const enFlat = flatten(en);
  const enKeys = Object.keys(enFlat).filter((k) => matchesKeyPrefix(k, keyPrefixes));

  const enAtHead = readJsonFromGit('HEAD:src/renderer/locales/en/translation.json');
  const hasGitBaseline = Boolean(enAtHead);
  let addedEnglishKeysSet = null;
  /** Stable order of new EN paths vs HEAD (incremental); empty if N/A. */
  let addedEnglishKeysOrdered = [];
  if (enAtHead) {
    const enAtHeadKeys = new Set(Object.keys(flatten(enAtHead)));
    const addedEnglishKeys = enKeys.filter((key) => !enAtHeadKeys.has(key));
    if (addedEnglishKeys.length === 0 && !translateAllGaps && !auditIdentical) {
      console.log(
        'No new English keys compared to git HEAD; incremental mode would fill nothing — skipping auto-translate.',
      );
      process.exit(0);
    }
    if (!translateAllGaps) {
      addedEnglishKeysSet = new Set(addedEnglishKeys);
      addedEnglishKeysOrdered = addedEnglishKeys;
    }
  }

  /**
   * What this run would machine-translate for a locale whose current flat values are `existing`.
   * Used when planning and again when a locale is loaded for translation, so a key that was
   * filled in the meantime (pack download can take minutes) is not overwritten.
   */
  const eligibleKeysFor = (existing) =>
    eligibleKeysForLocale(
      {
        enKeys,
        enFlat,
        addedEnglishKeysSet,
        addedEnglishKeysOrdered,
        translateAllGaps,
        hasGitBaseline,
        auditIdentical,
      },
      existing,
    );

  /** Per-locale work: keys that this run will machine-translate. */
  const plans = [];
  for (const lang of LANG_CODES) {
    const existing = flatten(readJson(join(LOCALES_DIR, `${lang.dir}/translation.json`)));
    const { missing, keys } = eligibleKeysFor(existing);
    if (missing.length === 0) continue;
    plans.push({ lang, missingTotal: missing.length, keys });
  }

  if (plans.length === 0) {
    console.log(
      'Nothing to do: no locale is missing any keys that this run would machine-translate (under the current mode).',
    );
    process.exit(0);
  }

  const totalScheduledJobs = plans.reduce((sum, p) => sum + p.keys.length, 0);
  const jobsNeedingEngine = plans.filter((p) => p.keys.some((k) => !isKeepEnglishKey(k)));
  const workers = Math.max(1, Math.min(jobsPerRun, jobsNeedingEngine.length));
  console.log(
    `Bergamot (offline) · ${shortRunMode(translateAllGaps, hasGitBaseline, auditIdentical)} · ` +
      `${plans.length}/${LANG_CODES.length} locales · ${totalScheduledJobs} jobs · ` +
      `${workers} parallel locale worker(s)`,
  );
  if (!translateAllGaps && !hasGitBaseline) {
    console.warn('No HEAD:en baseline — not incremental.');
  }

  // Packs + runtime bundle are prepared once here; workers only load them.
  let bundlePath = null;
  let packDir = null;
  if (jobsNeedingEngine.length > 0) {
    if (!hasZstdSupport()) {
      throw new Error(
        'Translation packs need Node 22.15+ (zstd). Upgrade Node, then run `pnpm run setup:translation-packs`.',
      );
    }
    packDir = resolvePackDir();
    bundlePath = await buildRuntimeBundle();
    const lib = loadRuntimeLib(bundlePath);
    const manager = createPackManager(lib, packDir);
    await ensurePacks(
      manager,
      [ENGINE_PACK_ID, ...jobsNeedingEngine.map((p) => packIdForLocale(p.lang.dir))],
      { onStatus: ({ id, state }) => console.log(`  ${id}: ${state}`) },
    );
  }

  /** dir → { target, saved } for in-flight locales, so signals can checkpoint them. */
  const inFlight = new Map();
  const onSignal = (signal) => {
    console.error(`\n${signal}: saving in-flight locales before exit…`);
    for (const [dir, { target }] of inFlight) {
      try {
        persistLocale(dir, target);
        console.error(`  ${dir}: checkpoint saved`);
      } catch (err) {
        console.error(`  ${dir}: checkpoint failed: ${err instanceof Error ? err.message : err}`);
      }
    }
    process.exit(130);
  };
  process.once('SIGINT', () => onSignal('SIGINT'));
  process.once('SIGTERM', () => onSignal('SIGTERM'));

  let anyKeysFailed = false;
  let totalWithheld = 0;
  let completedJobs = 0;
  const truncateKey = (k) => (k.length > 64 ? `${k.slice(0, 61)}…` : k);

  await mapWithConcurrency(plans, workers, async ({ lang, missingTotal, keys: plannedKeys }) => {
    const q = `[${lang.dir}]`;
    if (plannedKeys.length === 0) {
      console.log(`${q} 0 jobs (skip)`);
      return;
    }
    if (missingTotal > plannedKeys.length) {
      console.log(
        `${q} note: ${missingTotal - plannedKeys.length} non-string missing paths skipped`,
      );
    }

    // Re-apply the mode's eligibility to what is on disk now: the plan was made before the packs
    // were prepared, and a key filled since then must not be overwritten.
    const target = readJson(join(LOCALES_DIR, `${lang.dir}/translation.json`));
    const targetFlat = flatten(target);
    const stillEligible = new Set(eligibleKeysFor(targetFlat).keys);
    const keys = plannedKeys.filter((k) => stillEligible.has(k));
    const alreadyFilled = plannedKeys.length - keys.length;
    if (alreadyFilled > 0) {
      completedJobs += alreadyFilled;
      console.log(`${q} note: ${alreadyFilled} key(s) were filled since planning — skipped`);
    }
    const workTotal = keys.length;
    if (workTotal === 0) {
      console.log(`${q} 0 jobs left (skip)`);
      return;
    }
    inFlight.set(lang.dir, { target });

    let saved = 0;
    let failed = 0;
    let rejected = 0;
    /** @type {{ key: string, issues: string[], hadValue: boolean }[]} */
    const withheld = [];
    let done = 0;
    let received = 0;
    const progressEvery = workTotal <= 30 ? 1 : 25;
    const note = (key) => {
      done++;
      completedJobs++;
      if (done === 1 || done === workTotal || done % progressEvery === 0) {
        console.log(`  ${q} ${done}/${workTotal} · ${truncateKey(key)}`);
      }
    };
    // A bad key path must cost only that key: report it, count it, keep going.
    const saveValue = (key, value) => {
      const result = trySetLocaleValue(target, key, value);
      if (result.ok) {
        saved++;
      } else {
        rejected++;
        console.error(`  ${q} could not write key "${key}": ${result.message}`);
      }
    };

    const toTranslate = [];
    for (const key of keys) {
      if (isKeepEnglishKey(key)) {
        saveValue(key, enFlat[key]);
        note(key);
      } else {
        toTranslate.push({ key, text: enFlat[key] });
      }
    }

    if (toTranslate.length > 0) {
      try {
        await runLocaleWorker({
          bundlePath,
          packDir,
          lang,
          jobs: toTranslate,
          onMessage: (msg) => {
            received++;
            if (msg.type === 'error') {
              console.error(
                `  Failed to machine-translate one missing string — locale ${lang.dir}, key "${msg.key}": ${msg.message}`,
              );
              failed++;
              note(msg.key);
              return;
            }
            const issues = translationGateIssues(
              { locale: lang.dir, flatKey: msg.key, val: msg.text, enVal: enFlat[msg.key] },
              {
                localeStringQualityIssues,
                interpolationPlaceholderIssues,
                localeValueParityIssues,
              },
            );
            if (issues.length > 0) {
              // `hadValue`: --audit retranslates a key that is present (identical to English); a
              // rejected output leaves that value as is, while a missing key stays missing.
              withheld.push({ key: msg.key, issues, hadValue: msg.key in targetFlat });
            } else {
              saveValue(msg.key, msg.text);
            }
            note(msg.key);
          },
        });
      } catch (err) {
        // Worker crash: keep what arrived, count the rest as failed, still checkpoint below.
        failed += toTranslate.length - received;
        console.error(
          `  ${q} translation worker failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    persistLocale(lang.dir, target);
    inFlight.delete(lang.dir);

    if (failed > 0) {
      anyKeysFailed = true;
      console.error(
        `  ${failed} missing key(s) in locale ${lang.dir} could not be machine-translated — run again to retry only failed keys (already-filled keys stay saved).`,
      );
    }
    if (rejected > 0) {
      anyKeysFailed = true;
      console.error(
        `  ${rejected} key(s) in locale ${lang.dir} were rejected (invalid or unsafe key path) and not written; the other keys were saved.`,
      );
    }
    if (withheld.length > 0) {
      totalWithheld += withheld.length;
      console.warn(`  ${withheldHeadline(q, withheld)}`);
      for (const { key, issues } of withheld.slice(0, WITHHELD_PRINT_LIMIT)) {
        console.warn(`    ${key}: ${issues.join('; ')}`);
      }
      if (withheld.length > WITHHELD_PRINT_LIMIT) {
        console.warn(`    … and ${withheld.length - WITHHELD_PRINT_LIMIT} more`);
      }
    }
    console.log(`  ${lang.dir}: saved +${saved} keys · run ${completedJobs}/${totalScheduledJobs}`);
  });

  if (totalWithheld > 0) {
    console.warn(`${totalWithheld} translation(s) withheld in total — ${WITHHELD_RETRY_HINT}`);
  }
  if (anyKeysFailed) {
    console.error('Done with failures (exit 1).');
  } else {
    console.log('Done (exit 0).');
  }
  return anyKeysFailed;
}

main()
  .then((hadFailures) => {
    process.exit(hadFailures ? 1 : 0);
  })
  .catch((err) => {
    console.error('Auto-translate aborted with an unexpected error:', err);
    process.exit(1);
  });
