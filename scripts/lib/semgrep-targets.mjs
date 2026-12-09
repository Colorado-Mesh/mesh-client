/**
 * Parse `pnpm run check:semgrep -- <files…>` targets.
 *
 * Distinguishes "no explicit scope" (full-repository scan) from "explicit scope
 * that resolved to nothing after excluding non-scannable fixtures" (skip the
 * scan). Without the distinction, staging only `scripts/semgrep-tests/` would
 * silently escalate to a full-tree scan.
 */
const SEMGREP_FIXTURE_PREFIX = 'scripts/semgrep-tests/';

/**
 * @param {string[]} argv Process arguments (usually `process.argv`).
 * @param {string} [fixturePrefix] Path prefix excluded from scans.
 * @returns {{ explicit: boolean, targets: string[] }}
 */
export function parseSemgrepTargets(argv, fixturePrefix = SEMGREP_FIXTURE_PREFIX) {
  const idx = argv.indexOf('--');
  if (idx === -1) return { explicit: false, targets: [] };
  const targets = argv
    .slice(idx + 1)
    .filter((arg) => !arg.startsWith('-'))
    .filter((arg) => !arg.replace(/\\/g, '/').startsWith(fixturePrefix));
  return { explicit: true, targets };
}
