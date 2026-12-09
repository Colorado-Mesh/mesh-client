/**
 * Semgrep binary discovery + install hint shared by the local Semgrep gates.
 *
 * Semgrep is an optional local install (see scripts/requirements-semgrep.txt);
 * CI does not run it, so both callers fail with a setup hint rather than a
 * stack trace when the binary is missing.
 */
import { spawnSync } from 'node:child_process';

/**
 * @returns {string | null} Resolved `semgrep` path, or null when absent.
 */
export function resolveSemgrepBin() {
  const which = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['semgrep'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const line = (which.stdout || '').toString().trim().split(/\r?\n/)[0];
  return line || null;
}

/**
 * @param {string} scriptName `pnpm run` script to suggest re-running.
 */
export function printSemgrepInstallHint(scriptName) {
  console.error('`semgrep` not found on PATH.');
  console.error('  Install: pnpm run setup:semgrep');
  console.error('  Or manually:');
  console.error('    macOS:  brew install semgrep');
  console.error('    pip:    pipx install semgrep   # or: pip install semgrep');
  console.error('  Semgrep App login / SEMGREP_APP_TOKEN are not required.');
  console.error(`  Then re-run: pnpm run ${scriptName}`);
  console.error('  (pnpm run check:environment also reports Semgrep readiness.)');
}
