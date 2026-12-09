#!/usr/bin/env node
/**
 * Regression tests for the repo's Semgrep rules in `.semgrep.yml`.
 *
 * `semgrep test` cannot load a hidden single-file config, so this runs the same
 * scan against `scripts/semgrep-tests/*.fixture.txt` and compares findings with
 * `// ruleid: <id>` and `// ok: <id>` annotations.
 *
 * Fixtures are stored as `.txt` and materialized into a gitignored `-run/`
 * directory for the scan: the code is intentionally vulnerable, and committing
 * analyzable JS/TS would raise CodeQL alerts for patterns we test on purpose
 * (default CodeQL setup has no path filters).
 *
 * An annotation applies to its own line and the following line, matching
 * Semgrep's own test convention (comment above the matched statement) while
 * still allowing inline annotations.
 *
 * Local-only, like `check:semgrep`: CI does not install Semgrep, and a missing
 * binary prints the same setup hint instead of failing the build.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { printSemgrepInstallHint, resolveSemgrepBin } from './lib/semgrep-bin.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const FIXTURE_DIR = path.join(ROOT, 'scripts', 'semgrep-tests');
const RUN_DIR = path.join(ROOT, 'scripts', 'semgrep-tests-run');
const CONFIG = path.join(ROOT, '.semgrep.yml');
const FIXTURE_SUFFIX = '.fixture.txt';
const FIXTURE_RE = /\.fixture\.txt$/;
const RULEID_RE = /\/\/\s*ruleid:\s*([\w-]+)/g;
const OK_RE = /\/\/\s*ok:\s*([\w-]+)/g;
const KEY_SEP = '\u0000';

/**
 * @typedef {{ fixture: string, line: number, rule: string, kind: 'ruleid' | 'ok' }} Annotation
 * @typedef {{ fixture: string, line: number, rule: string }} Finding
 */

/**
 * @returns {string[]} Absolute fixture paths.
 */
function listFixtures() {
  return fs
    .readdirSync(FIXTURE_DIR)
    .filter((name) => FIXTURE_RE.test(name))
    .map((name) => path.join(FIXTURE_DIR, name));
}

/**
 * @returns {Annotation[]}
 */
function readAnnotations() {
  /** @type {Annotation[]} */
  const annotations = [];
  for (const fixture of listFixtures()) {
    const lines = fs.readFileSync(fixture, 'utf8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      for (const match of lines[i].matchAll(RULEID_RE)) {
        annotations.push({ fixture, line: i + 1, rule: match[1], kind: 'ruleid' });
      }
      for (const match of lines[i].matchAll(OK_RE)) {
        annotations.push({ fixture, line: i + 1, rule: match[1], kind: 'ok' });
      }
    }
  }
  return annotations;
}

/**
 * Copy fixtures into a scannable directory. `.txt` keeps them out of CodeQL.
 * @param {string[]} fixtures
 * @returns {Map<string, string>} generated path -> fixture path
 */
function materializeFixtures(fixtures) {
  fs.rmSync(RUN_DIR, { recursive: true, force: true });
  fs.mkdirSync(RUN_DIR, { recursive: true });
  /** @type {Map<string, string>} */
  const generatedToFixture = new Map();
  for (const fixture of fixtures) {
    const base = path.basename(fixture, FIXTURE_SUFFIX);
    const generated = path.join(RUN_DIR, `${base}.fixture.mjs`);
    fs.copyFileSync(fixture, generated);
    generatedToFixture.set(generated, fixture);
  }
  return generatedToFixture;
}

/**
 * @param {Finding} finding
 * @returns {string}
 */
function findingKey({ rule, fixture, line }) {
  return `${rule}${KEY_SEP}${fixture}${KEY_SEP}${line}`;
}

/**
 * @param {string} bin
 * @param {Map<string, string>} generatedToFixture
 * @returns {Finding[]}
 */
function runSemgrep(bin, generatedToFixture) {
  const result = spawnSync(
    bin,
    [
      'scan',
      '--config',
      CONFIG,
      '--json',
      // The materialized directory is gitignored (transient); scan it anyway.
      '--no-git-ignore',
      '--metrics=off',
      '--disable-version-check',
      RUN_DIR,
    ],
    { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  if (result.error) {
    console.error('check:semgrep-rules: failed to spawn semgrep:', result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error('check:semgrep-rules: semgrep failed:', (result.stderr || '').trim());
    process.exit(1);
  }
  const parsed = JSON.parse(result.stdout || '{"results":[]}');
  return (parsed.results ?? []).map((hit) => ({
    rule: hit.check_id,
    fixture: generatedToFixture.get(path.resolve(ROOT, hit.path)) ?? hit.path,
    line: hit.start?.line ?? 0,
  }));
}

function main() {
  if (!fs.existsSync(CONFIG)) {
    console.error('check:semgrep-rules: missing .semgrep.yml');
    process.exit(1);
  }
  if (!fs.existsSync(FIXTURE_DIR)) {
    console.error('check:semgrep-rules: no fixtures under scripts/semgrep-tests');
    process.exit(1);
  }

  const bin = resolveSemgrepBin();
  if (!bin) {
    console.error('check:semgrep-rules:');
    printSemgrepInstallHint('check:semgrep-rules');
    process.exit(1);
  }

  const fixtures = listFixtures();
  const annotations = readAnnotations();
  if (annotations.length === 0) {
    console.error('check:semgrep-rules: no ruleid/ok annotations found');
    process.exit(1);
  }

  let reported;
  try {
    reported = runSemgrep(bin, materializeFixtures(fixtures));
  } finally {
    fs.rmSync(RUN_DIR, { recursive: true, force: true });
  }

  const reportedKeys = new Set(reported.map(findingKey));
  const failures = [];
  const annotatedKeys = new Set();

  for (const annotation of annotations) {
    const keys = [annotation.line, annotation.line + 1].map((line) =>
      findingKey({ rule: annotation.rule, fixture: annotation.fixture, line }),
    );
    for (const key of keys) annotatedKeys.add(key);
    const found = keys.some((key) => reportedKeys.has(key));
    const where = `${path.relative(ROOT, annotation.fixture)}:${annotation.line}`;
    if (annotation.kind === 'ruleid' && !found) {
      failures.push(`expected ${annotation.rule} at or after ${where}`);
    }
    if (annotation.kind === 'ok' && found) {
      failures.push(`unexpected ${annotation.rule} at or after ${where}`);
    }
  }

  // A finding on a line no annotation covers is a fixture/rule mismatch.
  for (const finding of reported) {
    if (!annotatedKeys.has(findingKey(finding))) {
      failures.push(
        `unannotated ${finding.rule} at ${path.relative(ROOT, finding.fixture)}:${finding.line}`,
      );
    }
  }

  if (failures.length === 0) {
    console.error(`check:semgrep-rules: ok (${annotations.length} annotations)`);
    process.exit(0);
  }

  console.error('check:semgrep-rules: rule regression failures:');
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main();
}
