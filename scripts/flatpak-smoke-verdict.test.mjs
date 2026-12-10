// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  FLATPAK_SMOKE_TIMEOUT_EXIT_CODE,
  flatpakSmokeVerdict,
  parseFlatpakSmokeArgs,
  runFlatpakSmokeVerdictCli,
} from './flatpak-smoke-verdict.mjs';

/** Captured from Actions run 48479830025 (Flatpak x86_64 leg, before the root guard). */
const ROOT_FATAL_133_LOG = [
  "dbus-daemon[965]: [session uid=0 pid=965] Successfully activated service 'org.a11y.Bus'",
  "F: Can't find a11y bus: GDBus.Error:org.a11y.Bus.Error: Failed to spawn child process “/usr/bin/dbus-daemon” (No such file or directory)",
  '/app/bin/mesh-client: line 76:     7 Trace/breakpoint trap      (core dumped) zypak-wrapper "$ELECTRON" $gpu_args $electron_args . "$@" 2> "$retry_log"',
  '[7 zypak-helper] WARNING: Unknown portal version',
  '[1210/055520.506096:FATAL:electron/shell/app/electron_main_delegate.cc:224] Running as root without --no-sandbox is not supported. See https://crbug.com/638180.',
  'Failed to launch bus: Failed to spawn child process “/usr/bin/dbus-daemon” (No such file or directory)',
].join('\n');

describe('flatpakSmokeVerdict', () => {
  it('passes only when the timeout killed a still-running app', () => {
    expect(
      flatpakSmokeVerdict({
        exitCode: FLATPAK_SMOKE_TIMEOUT_EXIT_CODE,
        output: 'some harmless GTK warnings',
      }),
    ).toEqual({ ok: true, reason: 'app stayed alive for the full smoke window' });
  });

  it('fails the root-without-no-sandbox fatal captured from the CI run', () => {
    const verdict = flatpakSmokeVerdict({ exitCode: 133, output: ROOT_FATAL_133_LOG });
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toMatch(/root without --no-sandbox/);
  });

  it('fails any other early exit, including a clean exit 0', () => {
    expect(flatpakSmokeVerdict({ exitCode: 0, output: '' }).ok).toBe(false);
    expect(flatpakSmokeVerdict({ exitCode: 0, output: '' }).reason).toBe(
      'process exited early (exit 0)',
    );
    expect(flatpakSmokeVerdict({ exitCode: 1, output: 'x'.repeat(5000) }).ok).toBe(false);
    expect(flatpakSmokeVerdict({ exitCode: 139, output: '' }).ok).toBe(false);
  });

  it('fails a timeout exit when the output proves the app never launched', () => {
    expect(
      flatpakSmokeVerdict({
        exitCode: FLATPAK_SMOKE_TIMEOUT_EXIT_CODE,
        output: 'mesh-client: missing /app/lib/mesh-client/electron/electron',
      }).ok,
    ).toBe(false);
    expect(
      flatpakSmokeVerdict({
        exitCode: FLATPAK_SMOKE_TIMEOUT_EXIT_CODE,
        output: 'FATAL: No usable sandbox! Update your kernel',
      }).ok,
    ).toBe(false);
    expect(
      flatpakSmokeVerdict({
        exitCode: FLATPAK_SMOKE_TIMEOUT_EXIT_CODE,
        output: '/app/bin/mesh-client: line 63: zypak-wrapper: line 31: cannot execute',
      }).ok,
    ).toBe(false);
  });

  it('treats a missing or non-string output as empty', () => {
    expect(flatpakSmokeVerdict({ exitCode: 3 }).ok).toBe(false);
    expect(flatpakSmokeVerdict({ exitCode: 3, output: null }).ok).toBe(false);
  });
});

describe('parseFlatpakSmokeArgs', () => {
  it('parses the workflow invocation', () => {
    expect(parseFlatpakSmokeArgs(['--exit-code', '124', '--log', '/tmp/smoke.log'])).toEqual({
      exitCode: 124,
      logPath: '/tmp/smoke.log',
    });
    expect(parseFlatpakSmokeArgs(['--exit-code', '0'])).toEqual({
      exitCode: 0,
      logPath: null,
    });
  });

  it('rejects a missing or non-numeric exit code', () => {
    expect(() => parseFlatpakSmokeArgs([])).toThrow(/--exit-code is required/);
    expect(() => parseFlatpakSmokeArgs(['--exit-code', 'nope'])).toThrow(/integer/);
    expect(() => parseFlatpakSmokeArgs(['--log', 'x'])).toThrow(/--exit-code is required/);
  });

  it('rejects unknown arguments', () => {
    expect(() => parseFlatpakSmokeArgs(['--exit-code', '0', '--wat'])).toThrow(
      /unknown argument: --wat/,
    );
  });
});

describe('runFlatpakSmokeVerdictCli', () => {
  it('reads the captured log and reports the verdict', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-flatpak-verdict-'));
    try {
      const failedLog = path.join(tmp, 'failed.log');
      fs.writeFileSync(failedLog, ROOT_FATAL_133_LOG);
      expect(runFlatpakSmokeVerdictCli(['--exit-code', '133', '--log', failedLog])).toBe(1);

      const passedLog = path.join(tmp, 'passed.log');
      fs.writeFileSync(passedLog, 'harmless start-up noise');
      expect(runFlatpakSmokeVerdictCli(['--exit-code', '124', '--log', passedLog])).toBe(0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('decides from the exit code when the log cannot be read', () => {
    expect(runFlatpakSmokeVerdictCli(['--exit-code', '133', '--log', '/nonexistent/x.log'])).toBe(
      1,
    );
    expect(runFlatpakSmokeVerdictCli(['--exit-code', '124', '--log', '/nonexistent/x.log'])).toBe(
      0,
    );
  });

  it('fails closed on bad arguments', () => {
    expect(runFlatpakSmokeVerdictCli(['--exit-code', 'oops'])).toBe(1);
  });
});
