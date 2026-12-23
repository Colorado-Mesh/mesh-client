// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  formatCheckResult,
  formatLocalActDockerNote,
  evaluateActionlintCheck,
  evaluateCodegraphIndexCheck,
  evaluateContainerEngineCheck,
  evaluateGraphifyCheck,
  evaluatePlaywrightCheck,
  evaluateProjectCodeIntelCliCheck,
  commandOnPath,
  evaluateRustCheck,
  evaluateRustClippyCheck,
  evaluateSemgrepCheck,
  evaluateTranslationPacksCheck,
  checkSemgrep,
  evaluateWindowsBuildDepsCheck,
  evaluateYamllintCheck,
  parseCheckEnvironmentArgs,
  parseVersion,
  resolveExitCode,
  resolvePnpmBinCandidates,
  versionGte,
} from './check-environment.mjs';

describe('check-environment resolvePnpmBinCandidates', () => {
  it('returns Windows PNPM_HOME shim paths including bin/', () => {
    expect(resolvePnpmBinCandidates('C:\\pnpm-home', 'win32')).toEqual([
      'C:\\pnpm-home\\pnpm.exe',
      'C:\\pnpm-home\\bin\\pnpm.exe',
      'C:\\pnpm-home\\pnpm.CMD',
      'C:\\pnpm-home\\pnpm.cmd',
      'C:\\pnpm-home\\bin\\pnpm.CMD',
      'C:\\pnpm-home\\bin\\pnpm.cmd',
    ]);
  });

  it('returns empty for non-Windows or missing PNPM_HOME', () => {
    expect(resolvePnpmBinCandidates('C:\\pnpm-home', 'linux')).toEqual([]);
    expect(resolvePnpmBinCandidates(undefined, 'win32')).toEqual([]);
  });
});

describe('check-environment evaluateWindowsBuildDepsCheck', () => {
  it('passes when cl is on PATH', () => {
    expect(
      evaluateWindowsBuildDepsCheck({ clOnPath: true, vswhereInstallPath: null }),
    ).toMatchObject({
      status: 'pass',
      detail: 'MSVC compiler (cl) found',
    });
  });

  it('passes when vswhere reports a VC Tools install', () => {
    expect(
      evaluateWindowsBuildDepsCheck({
        clOnPath: false,
        vswhereInstallPath: 'C:\\Program Files\\Microsoft Visual Studio\\2022\\Enterprise',
      }),
    ).toMatchObject({
      status: 'pass',
      detail: expect.stringContaining('vswhere'),
    });
  });

  it('fails when neither cl nor vswhere VC Tools are available', () => {
    expect(
      evaluateWindowsBuildDepsCheck({ clOnPath: false, vswhereInstallPath: null }),
    ).toMatchObject({
      status: 'fail',
      label: 'Windows build dependencies missing',
    });
  });
});

describe('check-environment parseCheckEnvironmentArgs', () => {
  it('defaults skipNodeModules to false', () => {
    expect(parseCheckEnvironmentArgs([])).toEqual({ skipNodeModules: false });
  });

  it('enables skipNodeModules for --skip-node-modules', () => {
    expect(parseCheckEnvironmentArgs(['--skip-node-modules'])).toEqual({
      skipNodeModules: true,
    });
  });
});

describe('check-environment parseVersion', () => {
  it('parses v-prefixed semver strings', () => {
    expect(parseVersion('v22.13.0')).toEqual({ major: 22, minor: 13, patch: 0 });
  });

  it('parses plain semver strings', () => {
    expect(parseVersion('18.19.0')).toEqual({ major: 18, minor: 19, patch: 0 });
  });

  it('parses version embedded in command output', () => {
    expect(parseVersion('git version 2.43.0')).toEqual({ major: 2, minor: 43, patch: 0 });
  });

  it('returns null for unparseable strings', () => {
    expect(parseVersion('not-a-version')).toBeNull();
  });
});

describe('check-environment versionGte', () => {
  it('accepts versions at or above the minimum', () => {
    expect(versionGte('v22.13.0', '>=22.13.0')).toBe(true);
    expect(versionGte('22.14.0', '>=22.13.0')).toBe(true);
    expect(versionGte('22.14.0', '>=22.15.0')).toBe(false);
    expect(versionGte('22.15.0', '>=22.15.0')).toBe(true);
    expect(versionGte('24.14.0', '>=24.15.0')).toBe(false);
    expect(versionGte('24.15.0', '>=24.15.0')).toBe(true);
    expect(versionGte('23.0.0', '>=22.13.0')).toBe(true);
  });

  it('rejects versions below the minimum', () => {
    expect(versionGte('v18.19.0', '>=22.13.0')).toBe(false);
    expect(versionGte('22.12.9', '>=22.13.0')).toBe(false);
  });

  it('compares pnpm-style versions', () => {
    expect(versionGte('10.0.0', '>=10.0.0')).toBe(true);
    expect(versionGte('9.15.0', '>=10.0.0')).toBe(false);
  });
});

describe('check-environment formatCheckResult', () => {
  it('formats pass results without hints', () => {
    expect(
      formatCheckResult({
        status: 'pass',
        severity: 'required',
        label: 'Git',
        detail: '2.43.0',
      }),
    ).toEqual(['✅ Git — 2.43.0']);
  });

  it('formats fail results with hints', () => {
    expect(
      formatCheckResult({
        status: 'fail',
        severity: 'required',
        label: 'pnpm 11+ required',
        detail: 'not found',
        hint: 'corepack enable && corepack prepare pnpm@11 --activate',
      }),
    ).toEqual([
      '❌ pnpm 11+ required — not found',
      '   → corepack enable && corepack prepare pnpm@11 --activate',
    ]);
  });

  it('formats warn results with hints', () => {
    expect(
      formatCheckResult({
        status: 'warn',
        severity: 'optional',
        label: 'Container engine not found (optional)',
        hint: 'Install Docker or Podman',
      }),
    ).toEqual(['⚠️ Container engine not found (optional)', '   → Install Docker or Podman']);
  });
});

describe('check-environment resolveExitCode', () => {
  it('returns 1 when a required check fails', () => {
    expect(
      resolveExitCode([
        { status: 'pass', severity: 'required', label: 'Git' },
        { status: 'fail', severity: 'required', label: 'Node.js' },
      ]),
    ).toBe(1);
  });

  it('returns 0 when only optional checks warn', () => {
    expect(
      resolveExitCode([
        { status: 'pass', severity: 'required', label: 'Git' },
        { status: 'warn', severity: 'optional', label: 'Docker' },
      ]),
    ).toBe(0);
  });

  it('returns 0 when all required checks pass', () => {
    expect(
      resolveExitCode([
        { status: 'pass', severity: 'required', label: 'Git' },
        { status: 'pass', severity: 'required', label: 'Node.js' },
      ]),
    ).toBe(0);
  });
});

describe('check-environment formatLocalActDockerNote', () => {
  it('returns null when neither container engine nor act checks are present', () => {
    expect(
      formatLocalActDockerNote([{ status: 'pass', severity: 'required', label: 'Git' }]),
    ).toBeNull();
  });

  it('returns paired missing note when container engine or act warns', () => {
    expect(
      formatLocalActDockerNote([
        { status: 'warn', severity: 'optional', label: 'Container engine not found (optional)' },
        { status: 'pass', severity: 'optional', label: 'act', detail: '0.2.0' },
      ]),
    ).toContain('act:ci:native');
  });

  it('returns ready note when both container engine and act pass', () => {
    expect(
      formatLocalActDockerNote([
        { status: 'pass', severity: 'optional', label: 'Container engine', detail: 'Podman 5.8.5' },
        { status: 'pass', severity: 'optional', label: 'act', detail: 'act version 0.2.76' },
      ]),
    ).toContain('act:ci:native');
  });

  it('suggests native mode when act is ready but container engine is not', () => {
    expect(
      formatLocalActDockerNote([
        {
          status: 'warn',
          severity: 'optional',
          label: 'Container engine not running (optional)',
        },
        { status: 'pass', severity: 'optional', label: 'act', detail: 'act version 0.2.76' },
      ]),
    ).toContain('act:ci:native');
  });
});

describe('check-environment evaluateActionlintCheck', () => {
  it('passes when github-actionlint is installed in node_modules/.bin', () => {
    expect(
      evaluateActionlintCheck({ binPath: '/repo/node_modules/.bin/github-actionlint' }),
    ).toMatchObject({
      status: 'pass',
      severity: 'optional',
      detail: '/repo/node_modules/.bin/github-actionlint',
    });
  });

  it('warns and points at pnpm install when missing', () => {
    expect(evaluateActionlintCheck({ binPath: null })).toMatchObject({
      status: 'warn',
      severity: 'optional',
      hint: expect.stringContaining('pnpm install'),
    });
  });
});

describe('check-environment evaluateContainerEngineCheck', () => {
  it('prefers Podman when both engines are ready', () => {
    const result = evaluateContainerEngineCheck({
      dockerPath: '/usr/local/bin/docker',
      podmanPath: '/opt/podman/bin/podman',
      dockerOk: true,
      podmanOk: true,
      dockerVersion: 'Docker version 28.0.0',
      podmanVersion: 'podman version 5.8.5',
      socket: '/var/run/docker.sock',
    });
    expect(result).toMatchObject({
      status: 'pass',
      label: 'Container engine',
    });
    expect(result.detail).toContain('podman version 5.8.5');
    expect(result.detail).toContain('/var/run/docker.sock');
    expect(result.detail).not.toContain('Docker version');
  });

  it('falls back to Docker when only Docker is ready', () => {
    const result = evaluateContainerEngineCheck({
      dockerPath: '/usr/local/bin/docker',
      podmanPath: null,
      dockerOk: true,
      podmanOk: false,
      dockerVersion: 'Docker version 28.0.0',
      podmanVersion: null,
      socket: '/Users/test/.docker/run/docker.sock',
    });
    expect(result.status).toBe('pass');
    expect(result.detail).toContain('Docker version 28.0.0');
  });

  it('reports not running when a CLI is present but info fails', () => {
    const result = evaluateContainerEngineCheck({
      dockerPath: '/usr/local/bin/docker',
      podmanPath: null,
      dockerOk: false,
      podmanOk: false,
      dockerVersion: 'Docker version 28.0.0',
      podmanVersion: null,
    });
    expect(result).toMatchObject({
      status: 'warn',
      label: 'Container engine not running (optional)',
      detail: 'Docker version 28.0.0',
    });
    expect(result.hint).toContain('Podman Desktop');
  });

  it('prefers Podman detail when both CLIs are present but neither info succeeds', () => {
    const result = evaluateContainerEngineCheck({
      dockerPath: '/usr/local/bin/docker',
      podmanPath: '/opt/podman/bin/podman',
      dockerOk: false,
      podmanOk: false,
      dockerVersion: 'Docker version 28.0.0',
      podmanVersion: 'podman version 5.8.5',
    });
    expect(result.label).toBe('Container engine not running (optional)');
    expect(result.detail).toBe('podman version 5.8.5');
  });

  it('reports not found when no CLI is on PATH', () => {
    const result = evaluateContainerEngineCheck({
      dockerPath: null,
      podmanPath: null,
      dockerOk: false,
      podmanOk: false,
      dockerVersion: null,
      podmanVersion: null,
      hasPodmanApp: true,
    });
    expect(result).toMatchObject({
      status: 'warn',
      label: 'Container engine not found (optional)',
    });
    expect(result.hint).toContain('/opt/podman/bin');
  });
});

describe('check-environment evaluatePlaywrightCheck', () => {
  it('passes when package resolves and version is available', () => {
    const results = evaluatePlaywrightCheck({
      packageResolves: true,
      versionOutput: 'Version 1.62.1',
      platform: 'darwin',
    });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      status: 'pass',
      severity: 'optional',
      label: 'Playwright',
      detail: 'Version 1.62.1',
    });
  });

  it('warns when Playwright is missing', () => {
    const results = evaluatePlaywrightCheck({
      packageResolves: false,
      versionOutput: null,
      platform: 'darwin',
    });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      status: 'warn',
      severity: 'optional',
      label: 'Playwright not found (optional)',
    });
    expect(results[0].hint).toContain('pnpm install');
  });

  it('warns when package resolves but CLI version check fails', () => {
    const results = evaluatePlaywrightCheck({
      packageResolves: true,
      versionOutput: null,
      platform: 'darwin',
    });
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      status: 'warn',
      severity: 'optional',
      label: 'Playwright CLI failed (optional)',
    });
    expect(results[0].hint).toContain('playwright --version');
    expect(results[0].hint).not.toContain('pnpm install');
  });

  it('warns on Linux when DISPLAY is unset even if xvfb-run is installed', () => {
    const results = evaluatePlaywrightCheck({
      packageResolves: true,
      versionOutput: 'Version 1.62.1',
      platform: 'linux',
      hasDisplay: false,
      hasXvfbRun: true,
    });
    expect(results).toHaveLength(2);
    expect(results[0].status).toBe('pass');
    expect(results[1]).toMatchObject({
      status: 'warn',
      label: 'Linux display for E2E (optional)',
    });
    expect(results[1].hint).toContain('xvfb-run -a');
  });

  it('warns on Linux when DISPLAY is unset and xvfb-run is missing', () => {
    const results = evaluatePlaywrightCheck({
      packageResolves: true,
      versionOutput: 'Version 1.62.1',
      platform: 'linux',
      hasDisplay: false,
      hasXvfbRun: false,
    });
    expect(results).toHaveLength(2);
    expect(results[1].hint).toContain('install xvfb');
  });

  it('skips Linux display warn when DISPLAY is set', () => {
    const results = evaluatePlaywrightCheck({
      packageResolves: true,
      versionOutput: 'Version 1.62.1',
      platform: 'linux',
      hasDisplay: true,
      hasXvfbRun: false,
    });
    expect(results).toHaveLength(1);
    expect(results[0].status).toBe('pass');
  });
});

describe('check-environment semgrep on CI', () => {
  it('treats semgrep as optional on GitHub Actions', () => {
    const prev = process.env.GITHUB_ACTIONS;
    process.env.GITHUB_ACTIONS = 'true';
    try {
      expect(checkSemgrep()).toMatchObject({
        status: 'pass',
        severity: 'optional',
        label: 'semgrep (local pre-commit only)',
      });
    } finally {
      if (prev === undefined) delete process.env.GITHUB_ACTIONS;
      else process.env.GITHUB_ACTIONS = prev;
    }
  });
});

describe('check-environment evaluateSemgrepCheck', () => {
  it('passes when semgrep reports a version', () => {
    expect(evaluateSemgrepCheck({ versionOutput: '1.186.0' })).toMatchObject({
      status: 'pass',
      severity: 'required',
      label: 'semgrep',
      detail: '1.186.0',
    });
  });

  it('fails with install hint when semgrep is missing', () => {
    expect(evaluateSemgrepCheck({ versionOutput: null })).toMatchObject({
      status: 'fail',
      severity: 'required',
      label: 'semgrep not found',
      hint: expect.stringContaining('setup:semgrep'),
    });
  });
});

describe('check-environment evaluateYamllintCheck', () => {
  it('passes when yamllint reports a version', () => {
    expect(evaluateYamllintCheck({ versionOutput: 'yamllint 1.37.1' })).toMatchObject({
      status: 'pass',
      severity: 'required',
      label: 'yamllint',
      detail: 'yamllint 1.37.1',
    });
  });

  it('fails with install hint when yamllint is missing', () => {
    expect(evaluateYamllintCheck({ versionOutput: null })).toMatchObject({
      status: 'fail',
      severity: 'required',
      label: 'yamllint not found',
      hint: expect.stringContaining('setup:yamllint'),
    });
  });
});

describe('check-environment evaluateRustCheck', () => {
  it('passes when cargo reports a version', () => {
    expect(
      evaluateRustCheck({ versionOutput: 'cargo 1.88.0 (873a06493 2025-05-10)' }),
    ).toMatchObject({
      status: 'pass',
      severity: 'required',
      label: 'Rust/cargo',
    });
  });

  it('fails with rustup hint when cargo is missing', () => {
    expect(evaluateRustCheck({ versionOutput: null })).toMatchObject({
      status: 'fail',
      severity: 'required',
      label: 'Rust/cargo not found',
      hint: expect.stringContaining('rustup.rs'),
    });
  });
});

describe('check-environment evaluateTranslationPacksCheck', () => {
  const expectedIds = ['engine', 'en-de', 'en-fr'];

  it('passes when every pack is present', () => {
    expect(
      evaluateTranslationPacksCheck({ packDir: '/cache', expectedIds, installedIds: expectedIds }),
    ).toMatchObject({ status: 'pass', severity: 'optional' });
  });

  it('warns (never fails) and points at setup when packs are missing', () => {
    const result = evaluateTranslationPacksCheck({
      packDir: '/cache',
      expectedIds,
      installedIds: ['engine'],
    });
    expect(result).toMatchObject({
      status: 'warn',
      severity: 'optional',
      detail: '2 of 3 not in /cache',
      hint: expect.stringContaining('pnpm run setup:translation-packs'),
    });
    expect(resolveExitCode([result])).toBe(0);
  });
});

describe('check-environment evaluateRustClippyCheck', () => {
  it('returns null when cargo is missing', () => {
    expect(
      evaluateRustClippyCheck({ cargoPresent: false, clippyOk: false, versionOutput: null }),
    ).toBeNull();
  });

  it('passes when clippy is ready', () => {
    expect(
      evaluateRustClippyCheck({
        cargoPresent: true,
        clippyOk: true,
        versionOutput: 'clippy 0.1.88',
      }),
    ).toMatchObject({
      status: 'pass',
      severity: 'required',
      label: 'cargo clippy',
      detail: 'clippy 0.1.88',
    });
  });

  it('fails when cargo is present but clippy is missing', () => {
    expect(
      evaluateRustClippyCheck({ cargoPresent: true, clippyOk: false, versionOutput: null }),
    ).toMatchObject({
      status: 'fail',
      severity: 'required',
      label: 'cargo clippy not ready',
      hint: expect.stringContaining('clippy'),
    });
  });
});

describe('check-environment evaluateProjectCodeIntelCliCheck', () => {
  it('returns null when node_modules is missing', () => {
    expect(
      evaluateProjectCodeIntelCliCheck({
        tool: 'ast-grep',
        nodeModulesPresent: false,
        versionOutput: null,
      }),
    ).toBeNull();
  });

  it('warns with pnpm install hint when CLI is missing', () => {
    expect(
      evaluateProjectCodeIntelCliCheck({
        tool: 'codegraph',
        nodeModulesPresent: true,
        versionOutput: null,
      }),
    ).toMatchObject({
      status: 'warn',
      severity: 'optional',
      label: 'codegraph not found (optional)',
      hint: expect.stringContaining('pnpm install'),
    });
  });

  it('passes when version output is present', () => {
    expect(
      evaluateProjectCodeIntelCliCheck({
        tool: 'ast-grep',
        nodeModulesPresent: true,
        versionOutput: 'ast-grep 0.51.3',
      }),
    ).toMatchObject({
      status: 'pass',
      severity: 'optional',
      label: 'ast-grep',
      detail: 'ast-grep 0.51.3',
    });
  });
});

describe('check-environment commandOnPath', () => {
  it('is exported for platform-aware PATH probes', () => {
    expect(typeof commandOnPath).toBe('function');
  });
});

describe('check-environment evaluateGraphifyCheck', () => {
  it('passes when both binaries are present', () => {
    expect(evaluateGraphifyCheck({ graphifyOk: true, graphifyMcpOk: true })).toMatchObject({
      status: 'pass',
      severity: 'optional',
      label: 'graphify',
    });
  });

  it('warns without suggesting --platform', () => {
    expect(evaluateGraphifyCheck({ graphifyOk: false, graphifyMcpOk: false })).toMatchObject({
      status: 'warn',
      severity: 'optional',
      hint: expect.stringContaining('graphifyy[mcp]'),
    });
    const graphifyHint = evaluateGraphifyCheck({
      graphifyOk: false,
      graphifyMcpOk: false,
    }).hint;
    expect(graphifyHint).toContain('Never: graphify install --platform');
    expect(graphifyHint).toContain('manual');
  });
});

describe('check-environment evaluateCodegraphIndexCheck', () => {
  it('returns null when no local index', () => {
    expect(evaluateCodegraphIndexCheck({ indexPresent: false, statusOutput: null })).toBeNull();
  });

  it('warns on older-engine status text', () => {
    expect(
      evaluateCodegraphIndexCheck({
        indexPresent: true,
        statusOutput:
          'This index was built by an older CodeGraph engine, and sync only re-reads changed files.',
      }),
    ).toMatchObject({
      status: 'warn',
      severity: 'optional',
      hint: expect.stringContaining('pnpm graph:index'),
    });
  });

  it('passes when index is present without older-engine warning', () => {
    expect(
      evaluateCodegraphIndexCheck({
        indexPresent: true,
        statusOutput: '✓ Index is up to date',
      }),
    ).toMatchObject({
      status: 'pass',
      severity: 'optional',
      label: 'codegraph index',
    });
  });
});
