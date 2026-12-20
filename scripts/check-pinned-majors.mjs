#!/usr/bin/env node
/**
 * Policy: every dependency runs the latest published MAJOR, then the latest minor and
 * patch inside it. Nothing in this repo may hold a package below the major its consumers
 * allow — an `overrides` entry is either a version floor for known-vulnerable releases
 * (`pkg@<patched: ^patched`, which never caps anything) or an intentional platform pin
 * that already sits on the latest major.
 *
 * This check fails when:
 *   - an un-scoped override caps a package below its latest published major (0.x minors
 *     count as majors), or
 *   - a direct dependency range in package.json excludes the latest published major and
 *     the package is not recorded in {@link BLOCKED_UPSTREAM_MAJORS} with the consumer
 *     that forbids it.
 *
 * Scoped overrides (`name@<range`) are floors, not pins: their selector already excludes
 * the newer major, so they are reported as scoped and never fail.
 *
 * A stale `BLOCKED_UPSTREAM_MAJORS` entry (latest major now inside our range, or a newer
 * major published since the entry was written) is itself a failure, so blocked majors
 * cannot rot silently.
 *
 * Warning-only in the sense that it never edits files; called from scripts/update.sh with
 * network access. Exit codes: 0 = clean (or offline), 10 = at least one violation.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKSPACE_YAML = path.join(ROOT, 'pnpm-workspace.yaml');
const PACKAGE_JSON = path.join(ROOT, 'package.json');
const REGISTRY = 'https://registry.npmjs.org';
const FETCH_TIMEOUT_MS = 10_000;

export const DRIFT_EXIT_CODE = 10;

/**
 * Direct dependencies that cannot move to the latest major because a consumer we control
 * forbids it, or because the newer major has an unfixed security problem.
 *
 * Keep this list as short as possible and re-check it whenever the blocker publishes a
 * release: `pnpm outdated` plus the named consumer's range is the evidence. The check
 * fails when an entry here stops being blocked, so it cannot outlive its reason.
 *
 * @type {Record<string, { reason: string; latest: string }>}
 */
export const BLOCKED_UPSTREAM_MAJORS = {
  'leaflet.markercluster': {
    latest: '2.0.0',
    reason:
      'react-leaflet-cluster 4.1.3 depends on leaflet.markercluster ^1.5.3; v2 is an ESM rewrite its cluster layer does not load',
  },
  typescript: {
    latest: '7.1.2',
    reason:
      'typescript-eslint 8.76 peer range is ">=4.8.4 <6.1.0" and refuses to run on TS 7; TS 7.1 also drops the compiler API used by source-policy/CodeQL helpers and rejects tsconfig baseUrl/paths',
  },
};

/**
 * Extract `overrides:` entries from pnpm-workspace.yaml. Line-scoped on purpose so the
 * check needs no YAML dependency (it also runs before/independently of install).
 *
 * @param {string} yamlText
 * @returns {{ key: string, packageName: string, selector: string | null, range: string }[]}
 */
export function parseOverrides(yamlText) {
  const entries = [];
  let inBlock = false;

  for (const rawLine of yamlText.split('\n')) {
    if (/^overrides:\s*$/.test(rawLine)) {
      inBlock = true;
      continue;
    }
    if (!inBlock) continue;
    // Any other top-level key ends the block.
    if (/^\S/.test(rawLine)) break;

    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;

    const separator = findKeyValueSeparator(line);
    if (separator < 0) continue;

    const key = unquote(line.slice(0, separator).trim());
    const value = unquote(line.slice(separator + 1).trim());
    if (!key || !value) continue;

    const { packageName, selector } = splitPackageSelector(key);
    const resolved = resolveAliasTarget(packageName, value);
    entries.push({
      key,
      packageName: resolved.packageName,
      selector,
      range: resolved.range,
    });
  }

  return entries;
}

/** Index of the `:` separating key from value, skipping quoted keys and `@<=1.2.3` selectors. */
function findKeyValueSeparator(line) {
  if (line.startsWith("'") || line.startsWith('"')) {
    const quote = line[0];
    const closing = line.indexOf(quote, 1);
    if (closing < 0) return -1;
    return line.indexOf(':', closing);
  }
  return line.indexOf(':');
}

function unquote(text) {
  if (text.length >= 2 && (text[0] === "'" || text[0] === '"') && text.at(-1) === text[0]) {
    return text.slice(1, -1);
  }
  return text;
}

/**
 * Split `markdown-it@<=14.1.1` into name + version selector, leaving scopes intact.
 *
 * @param {string} key
 * @returns {{ packageName: string, selector: string | null }}
 */
export function splitPackageSelector(key) {
  const searchFrom = key.startsWith('@') ? 1 : 0;
  const at = key.indexOf('@', searchFrom);
  if (at < 0) return { packageName: key, selector: null };
  return { packageName: key.slice(0, at), selector: key.slice(at + 1) };
}

/** `npm:@jsr/pkg@^1.2.3` aliases resolve against the aliased package, not the key. */
function resolveAliasTarget(packageName, value) {
  if (!value.startsWith('npm:')) return { packageName, range: value };
  const spec = value.slice('npm:'.length);
  const { packageName: aliasName, selector } = splitPackageSelector(spec);
  return { packageName: aliasName, range: selector ?? '*' };
}

/** Compare two versions with 0.x semantics (0.BREAKING minors behave as majors). */
export function compareMajorLevel(a, b, minorSignificant = false) {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  const considerMinor = minorSignificant || a.major === 0;
  if (considerMinor && a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  return 0;
}

/**
 * Highest (major, minor) a range can ever resolve to, or null when unbounded
 * (a bare `>=` floor never blocks an upgrade, so it is not a cap).
 *
 * `minorSignificant` is true when the range also caps the minor line (exact pins,
 * `~` tilde ranges, and upper bounds that end mid-major), so "latest minor" applies.
 *
 * @param {string} range
 * @returns {{ major: number, minor: number, minorSignificant: boolean } | null}
 */
export function cappedVersionFromRange(range) {
  const trimmed = range.trim();
  if (trimmed === '' || trimmed === '*' || trimmed === 'latest') return null;

  // `<X` / `<=X` upper bound (skip `>=` / `>` lower bounds).
  const upperBound = /(?:^|\s|<)=(?![=])?\s*v?([\d.]+)|(?:^|\s)<(?!=)\s*v?([\d.]+)/.exec(trimmed);
  const bound = upperBound ? (upperBound[1] ?? upperBound[2]) : undefined;
  if (bound) {
    const [rawMajor, rawMinor, rawPatch] = bound.split('.');
    const major = Number(rawMajor);
    if (!Number.isInteger(major)) return null;
    const minor = rawMinor === undefined ? 0 : Number(rawMinor);
    const patch = rawPatch === undefined ? 0 : Number(rawPatch);
    if (!Number.isInteger(minor) || !Number.isInteger(patch)) return null;
    // `<15`, `<15.0.0`, `<15.0` end at 14.x; `<15.1.0` still allows 15.x.
    if (minor === 0 && patch === 0) return { major: major - 1, minor: 0, minorSignificant: false };
    return { major, minor: patch === 0 ? Math.max(minor - 1, 0) : minor, minorSignificant: true };
  }

  const caret = /^[\^]\s*(\d+)\.(\d+)/.exec(trimmed);
  if (caret) {
    const major = Number(caret[1]);
    // ^0.5.0 ends at 0.5.x; ^1.2.0 ends at 1.x.
    return major === 0
      ? { major: 0, minor: Number(caret[2]), minorSignificant: true }
      : { major, minor: 0, minorSignificant: false };
  }

  const tilde = /^~\s*(\d+)\.(\d+)/.exec(trimmed);
  if (tilde) {
    return { major: Number(tilde[1]), minor: Number(tilde[2]), minorSignificant: true };
  }

  const bare = /^v?(\d+)\.(\d+)/.exec(trimmed);
  if (bare) {
    return { major: Number(bare[1]), minor: Number(bare[2]), minorSignificant: true };
  }

  // `>=1.2.3` and friends have no ceiling.
  return null;
}

/** @returns {{ major: number, minor: number } | null} */
export function versionLevel(version) {
  const m = /^\D*(\d+)\.(\d+)/.exec(version);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]) };
}

export function majorOf(version) {
  const level = versionLevel(version);
  return level ? level.major : null;
}

/**
 * Compare each override against the latest published major.
 *
 * Only un-scoped overrides can pin: a `name@<range` override is a floor whose selector
 * already excludes the newer major.
 *
 * @param {object} args
 * @param {{ key: string, packageName: string, selector: string | null, range: string }[]} args.overrides
 * @param {Map<string, string | null>} args.latestByPackage npm `latest` per package (null = lookup failed)
 * @returns {{ drifts: object[], scoped: object[], skipped: object[] }}
 */
export function evaluateOverrideMajors({ overrides, latestByPackage }) {
  const drifts = [];
  const scoped = [];
  const skipped = [];

  for (const override of overrides) {
    if (override.selector !== null) {
      scoped.push(override);
      continue;
    }

    const cap = cappedVersionFromRange(override.range);
    if (cap === null) continue;

    const latest = latestByPackage.get(override.packageName);
    if (!latest) {
      skipped.push({ ...override, reason: 'npm registry lookup unavailable' });
      continue;
    }
    const latestLevel = versionLevel(latest);
    if (latestLevel === null) {
      skipped.push({ ...override, reason: `unparsable latest version "${latest}"` });
      continue;
    }
    if (compareMajorLevel(cap, latestLevel, cap.minorSignificant) >= 0) continue;
    drifts.push({ ...override, cap, latest, latestLevel });
  }

  return { drifts, scoped, skipped };
}

/** Direct dependency ranges declared in package.json. */
export function parseDirectDependencies(packageJsonText) {
  const manifest = JSON.parse(packageJsonText);
  const entries = [];
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    const block = manifest[field];
    if (!block || typeof block !== 'object') continue;
    for (const [name, spec] of Object.entries(block)) {
      if (typeof spec !== 'string') continue;
      if (/^(file:|link:|workspace:|portal:)/.test(spec)) continue;
      const { packageName, range } = resolveAliasTarget(name, spec);
      entries.push({ packageName, key: name, range, field });
    }
  }
  return entries;
}

/**
 * Compare direct dependency ranges against the latest published major.
 *
 * @param {object} args
 * @param {{ packageName: string, key: string, range: string, field?: string }[]} args.dependencies
 * @param {Map<string, string | null>} args.latestByPackage
 * @param {Record<string, { reason: string, latest: string }>} [args.blocked]
 * @returns {{ drifts: object[], blocked: object[], staleBlocked: object[], skipped: object[] }}
 */
export function evaluateDirectDependencyMajors({
  dependencies,
  latestByPackage,
  blocked = BLOCKED_UPSTREAM_MAJORS,
}) {
  const drifts = [];
  const blockedFindings = [];
  const staleBlocked = [];
  const skipped = [];
  const seen = new Set();

  for (const dependency of dependencies) {
    if (seen.has(dependency.packageName)) continue;
    seen.add(dependency.packageName);

    const cap = cappedVersionFromRange(dependency.range);
    if (cap === null) continue;

    // `pnpm outdated` only lists packages that are behind (and already applies the
    // minimumReleaseAge gate), so an absent entry means we are current.
    const latest = latestByPackage.get(dependency.packageName);
    if (latest === undefined) continue;
    if (latest === null) {
      skipped.push({ ...dependency, reason: 'pnpm outdated metadata unavailable' });
      continue;
    }
    const latestLevel = versionLevel(latest);
    if (latestLevel === null) {
      skipped.push({ ...dependency, reason: `unparsable latest version "${latest}"` });
      continue;
    }
    const isBehind = compareMajorLevel(cap, latestLevel, cap.minorSignificant) < 0;
    const exception = blocked[dependency.packageName];
    if (exception) {
      // Only "blocked" while the newer major is still out of reach.
      if (!isBehind) {
        staleBlocked.push({ ...dependency, latest, reason: exception.reason });
        continue;
      }
      const recorded = versionLevel(exception.latest);
      if (recorded && compareMajorLevel(recorded, latestLevel, true) < 0) {
        staleBlocked.push({
          ...dependency,
          latest,
          recorded: exception.latest,
          reason: exception.reason,
        });
        continue;
      }
      blockedFindings.push({ ...dependency, latest, reason: exception.reason });
      continue;
    }
    if (isBehind) drifts.push({ ...dependency, cap, latest, latestLevel });
  }

  return { drifts, blocked: blockedFindings, staleBlocked, skipped };
}

/**
 * Latest version a direct dependency can install right now, from
 * `pnpm outdated --recursive --json`. pnpm already applies minimumReleaseAge, so a
 * version published in the last few hours is not treated as "behind".
 *
 * @returns {Map<string, string>} package -> latest installable version (empty on failure)
 */
export function parseOutdatedLatest(stdout) {
  const map = new Map();
  if (!stdout.trim()) return map;
  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    // catch-no-log-ok malformed pnpm output is reported by the caller as a skip
    return map;
  }
  if (!parsed || typeof parsed !== 'object') return map;
  for (const [name, value] of Object.entries(parsed)) {
    if (value && typeof value === 'object' && typeof value.latest === 'string') {
      map.set(name, value.latest);
    }
  }
  return map;
}

function readOutdatedLatest() {
  try {
    // `pnpm outdated` exits 1 when something is outdated; stdout is still the report.
    const stdout = execFileSync('pnpm', ['outdated', '--recursive', '--json'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 120_000,
    });
    return parseOutdatedLatest(stdout);
  } catch (err) {
    if (err && typeof err === 'object' && 'stdout' in err && typeof err.stdout === 'string') {
      return parseOutdatedLatest(err.stdout);
    }
    // catch-no-log-ok offline / pnpm missing is a skip, reported by the caller
    return null;
  }
}

/** Latest published version, or null on any network / registry failure. */
async function fetchLatestVersion(packageName) {
  try {
    const res = await fetch(`${REGISTRY}/${encodeURIComponent(packageName)}/latest`, {
      headers: { Accept: 'application/vnd.npm.install-v1+json, application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = await res.json();
    return typeof body?.version === 'string' ? body.version : null;
  } catch {
    // catch-no-log-ok offline / registry outage is a skip, reported by the caller
    return null;
  }
}

function installedVersion(packageName) {
  try {
    const manifest = path.join(ROOT, 'node_modules', packageName, 'package.json');
    const parsed = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    return typeof parsed.version === 'string' ? parsed.version : null;
  } catch {
    // catch-no-log-ok not installed (or nested only); version is informational
    return null;
  }
}

function formatLevel(level) {
  return level.major === 0 ? `0.${level.minor}` : String(level.major);
}

async function main() {
  console.log('');
  console.log('Checking every dependency against the latest published major...');

  if (!fs.existsSync(WORKSPACE_YAML) || !fs.existsSync(PACKAGE_JSON)) {
    console.log('  pnpm-workspace.yaml or package.json missing — skip.');
    return 0;
  }

  const overrides = parseOverrides(fs.readFileSync(WORKSPACE_YAML, 'utf8'));
  const dependencies = parseDirectDependencies(fs.readFileSync(PACKAGE_JSON, 'utf8'));

  // Direct dependencies: pnpm's view, which honours minimumReleaseAge.
  const outdatedLatest = readOutdatedLatest();
  const dependencyLatest = new Map(
    dependencies.map((dependency) => [
      dependency.packageName,
      outdatedLatest ? (outdatedLatest.get(dependency.packageName) ?? undefined) : null,
    ]),
  );

  // Overrides are transitive, so `pnpm outdated` does not list them: ask the registry.
  const overrideNames = [...new Set(overrides.map((o) => o.packageName))];
  const overrideLatestResults = await Promise.all(
    overrideNames.map((name) => fetchLatestVersion(name)),
  );
  const overrideLatest = new Map(overrideNames.map((name, i) => [name, overrideLatestResults[i]]));

  const overrideResult = evaluateOverrideMajors({ overrides, latestByPackage: overrideLatest });
  const dependencyResult = evaluateDirectDependencyMajors({
    dependencies,
    latestByPackage: dependencyLatest,
  });

  const allSkipped = [...overrideResult.skipped, ...dependencyResult.skipped];
  const lookedUp = overrideNames.length + (outdatedLatest ? 0 : dependencies.length);
  if (lookedUp === 0 || allSkipped.length === lookedUp) {
    console.log('  Dependency metadata unavailable (offline or pnpm missing) — skip.');
    return 0;
  }

  for (const item of overrideResult.scoped) {
    console.log(`  ${item.key}: scoped floor — not a pin`);
  }
  for (const item of dependencyResult.blocked) {
    console.log(
      `  ${item.key}: held at ${item.range}, latest ${item.latest} — blocked upstream (${item.reason})`,
    );
  }
  for (const item of allSkipped) {
    console.log(`  ${item.key}: ${item.reason} — skipped`);
  }

  const problems = [
    ...dependencyResult.staleBlocked.map((item) => ({ kind: 'stale-blocked', item })),
    ...dependencyResult.drifts.map((item) => ({ kind: 'dependency', item })),
    ...overrideResult.drifts.map((item) => ({ kind: 'override', item })),
  ];

  if (problems.length === 0) {
    console.log('  Every dependency is on the latest published major (or a scoped floor).');
    return 0;
  }

  for (const { kind, item } of problems) {
    console.log('');
    if (kind === 'stale-blocked') {
      console.log(`  Stale BLOCKED_UPSTREAM_MAJORS entry: ${item.key}`);
      console.log(`    recorded: ${item.recorded ?? 'n/a'}  latest: ${item.latest}`);
      console.log(`    reason:   ${item.reason}`);
      console.log('    The block is gone or has moved; upgrade (or refresh the recorded latest).');
      continue;
    }
    const installed = installedVersion(item.packageName) ?? 'not installed at root';
    console.log(`  Pinned below the latest major: ${item.packageName}`);
    console.log(
      `    override:  ${item.key}: ${item.range} (allows up to ${formatLevel(item.cap)}.x)`,
    );
    console.log(`    installed: ${installed}`);
    console.log(`    latest:    ${item.latest}`);
    console.log(`    https://www.npmjs.com/package/${item.packageName}?activeTab=versions`);
    console.log('    Upgrade it, or convert the entry to a scoped floor');
    console.log('    (name@<known-vulnerable: ^patched) so it stops capping the package.');
  }

  return DRIFT_EXIT_CODE;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exit(await main());
}
