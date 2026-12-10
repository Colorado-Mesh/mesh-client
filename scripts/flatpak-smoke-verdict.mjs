#!/usr/bin/env node
/**
 * Pass/fail decision for the Flatpak launch smoke window (`flatpak.yaml` →
 * "Smoke test Flatpak install").
 *
 * The workflow only launches the app under `timeout` and hands the exit code plus the
 * captured output to this module. Keeping the rule in one tested place is what stops a
 * silent crash from being recorded as a pass: #1701 removed an inline fall-through that
 * accepted any exit code other than 1-with-tiny-output, which hid an Electron
 * "Running as root without --no-sandbox" fatal (exit 133, SIGTRAP) for weeks.
 *
 * Exit codes: 0 = the app stayed alive for the whole smoke window, 1 = it did not.
 */
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

/** `timeout 20s` killed the app: it was still running when the smoke window ended. */
export const FLATPAK_SMOKE_TIMEOUT_EXIT_CODE = 124;

/**
 * Output that proves the app never reached a running window, independent of the exit
 * code (a wrapper can report 0 after a child crash, and teardown crashes can hide
 * behind the timeout code).
 */
export const FLATPAK_SMOKE_FAILURE_PATTERNS = [
  {
    pattern: /mesh-client: missing\b/,
    reason: 'wrapper preflight reported missing app files',
  },
  {
    pattern: /No usable sandbox!/i,
    reason: 'Chromium could not create a sandbox on this host',
  },
  {
    pattern: /Running as root without --no-sandbox/i,
    reason: 'Electron refused to start as root without --no-sandbox',
  },
  {
    pattern: /zypak-wrapper: line/i,
    reason: 'zypak-wrapper failed to launch Electron',
  },
];

/**
 * @param {{ exitCode: number, output?: string }} result
 * @returns {{ ok: boolean, reason: string }}
 */
export function flatpakSmokeVerdict({ exitCode, output }) {
  const text = typeof output === 'string' ? output : '';
  for (const { pattern, reason } of FLATPAK_SMOKE_FAILURE_PATTERNS) {
    if (pattern.test(text)) return { ok: false, reason };
  }
  if (exitCode === FLATPAK_SMOKE_TIMEOUT_EXIT_CODE) {
    return { ok: true, reason: 'app stayed alive for the full smoke window' };
  }
  return { ok: false, reason: `process exited early (exit ${exitCode})` };
}

/**
 * @param {string[]} argv
 * @returns {{ exitCode: number, logPath: string | null }}
 */
export function parseFlatpakSmokeArgs(argv) {
  let exitCode = null;
  let logPath = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--exit-code') {
      const raw = argv[i + 1];
      i += 1;
      if (raw === undefined || !/^-?\d+$/.test(raw)) {
        throw new Error(`--exit-code requires an integer, got ${JSON.stringify(raw ?? '')}`);
      }
      exitCode = Number.parseInt(raw, 10);
      continue;
    }
    if (arg === '--log') {
      const raw = argv[i + 1];
      i += 1;
      if (!raw) throw new Error('--log requires a file path');
      logPath = raw;
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  if (exitCode === null) throw new Error('--exit-code is required');
  return { exitCode, logPath };
}

/**
 * @param {string[]} argv
 * @returns {number} process exit code
 */
export function runFlatpakSmokeVerdictCli(argv) {
  let parsed;
  try {
    parsed = parseFlatpakSmokeArgs(argv);
  } catch (e) {
    process.stderr.write(`flatpak-smoke-verdict: ${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }

  // Failure point: the captured log is missing or unreadable. Fallback: decide from the
  // exit code alone and say so — never assume the run passed.
  let output = '';
  if (parsed.logPath !== null) {
    try {
      output = fs.readFileSync(parsed.logPath, 'utf8');
    } catch (e) {
      process.stderr.write(
        `flatpak-smoke-verdict: could not read ${parsed.logPath}: ${e instanceof Error ? e.message : String(e)}\n`,
      );
    }
  }

  const verdict = flatpakSmokeVerdict({ exitCode: parsed.exitCode, output });
  if (verdict.ok) {
    process.stdout.write(`flatpak smoke test: ${verdict.reason}\n`);
    return 0;
  }
  process.stderr.write(`flatpak smoke test failed: ${verdict.reason}\n`);
  return 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = runFlatpakSmokeVerdictCli(process.argv.slice(2));
}
