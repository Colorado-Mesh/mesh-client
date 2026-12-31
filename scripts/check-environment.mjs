#!/usr/bin/env node
/**
 * Local development environment validator.
 * Run before pnpm install: node scripts/check-environment.mjs
 * After pnpm is available: pnpm run check:environment
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join, resolve, win32 as pathWin32 } from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveDockerSocket } from './run-act.mjs';
import { formatPnpmPrepareHint, parseEngineFloor } from './check-package-manager.mjs';
import { pnpmExecutable } from './ci-verify-pnpm.mjs';
import { resolvePnpmExeFromCmdShim } from './ci-prefer-windows-pnpm-exe.mjs';
import {
  ENGINE_PACK_ID,
  installedPackIds,
  packIdsForLocales,
  resolvePackDir,
} from './lib/bergamot-runtime.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');

const PLATFORM_LABELS = {
  darwin: 'macOS',
  linux: 'Linux',
  win32: 'Windows',
};

/**
 * @param {string} output
 * @returns {{ major: number, minor: number, patch: number } | null}
 */
export function parseVersion(output) {
  const match = String(output).match(/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

/**
 * @param {string} found
 * @param {string} requiredExpr e.g. ">=24.15.0"
 */
export function versionGte(found, requiredExpr) {
  const min = parseVersion(requiredExpr.replace(/^>=\s*/, ''));
  const actual = parseVersion(found);
  if (!min || !actual) return false;
  if (actual.major !== min.major) return actual.major > min.major;
  if (actual.minor !== min.minor) return actual.minor > min.minor;
  return actual.patch >= min.patch;
}

/**
 * @typedef {'pass' | 'fail' | 'warn'} CheckStatus
 * @typedef {'required' | 'optional'} CheckSeverity
 * @typedef {{ status: CheckStatus, severity: CheckSeverity, label: string, detail?: string, hint?: string }} CheckResult
 */

/**
 * @param {CheckResult} check
 * @returns {string[]}
 */
export function formatCheckResult(check) {
  const icon = check.status === 'pass' ? '✅' : check.status === 'fail' ? '❌' : '⚠️';
  const lines = [];
  const detail = check.detail ? ` — ${check.detail}` : '';
  lines.push(`${icon} ${check.label}${detail}`);
  if (check.hint && check.status !== 'pass') {
    lines.push(`   → ${check.hint}`);
  }
  return lines;
}

/**
 * @param {CheckResult[]} checks
 * @returns {0 | 1}
 */
export function resolveExitCode(checks) {
  const requiredFailed = checks.some((c) => c.severity === 'required' && c.status === 'fail');
  return requiredFailed ? 1 : 0;
}

function commandOutput(command, args) {
  const res = spawnSync(command, args, { encoding: 'utf8', stdio: 'pipe' });
  if (res.status !== 0) return null;
  return (res.stdout || res.stderr || '').trim();
}

function commandOk(command, args) {
  const res = spawnSync(command, args, { stdio: 'ignore' });
  return res.status === 0;
}

/**
 * Platform-aware PATH probe (which on Unix; where.exe on Windows).
 *
 * @param {string} binary
 * @param {NodeJS.Platform} [platform]
 * @returns {boolean}
 */
export function commandOnPath(binary, platform = process.platform) {
  if (platform === 'win32') {
    return Boolean(commandOutput('where.exe', [binary]));
  }
  return Boolean(commandOutput('which', [binary]));
}

function readEngines() {
  const pkg = JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'));
  return {
    node: pkg.engines?.node ?? '>=24.15.0',
    pnpm: pkg.engines?.pnpm ?? '>=12.0.0',
    packageManager: typeof pkg.packageManager === 'string' ? pkg.packageManager : undefined,
  };
}

function checkGit() {
  const out = commandOutput('git', ['--version']);
  if (!out) {
    return {
      status: 'fail',
      severity: 'required',
      label: 'Git',
      detail: 'not found',
      hint: 'Install Git — see docs/development-environment.md for your platform',
    };
  }
  return {
    status: 'pass',
    severity: 'required',
    label: 'Git',
    detail: out.replace(/^git version /i, ''),
  };
}

function checkNode(nodeEngine) {
  const version = process.version;
  if (!versionGte(version, nodeEngine)) {
    return {
      status: 'fail',
      severity: 'required',
      label: `Node.js ${nodeEngine.replace('>=', '')}+ required`,
      detail: `found ${version}`,
      hint: 'Install via nvm: nvm install 24 — or winget install OpenJS.NodeJS on Windows',
    };
  }
  return {
    status: 'pass',
    severity: 'required',
    label: `Node.js ${nodeEngine.replace('>=', '')}+`,
    detail: version,
  };
}

/**
 * pnpm/action-setup on Windows may put shims under PNPM_HOME or PNPM_HOME/bin
 * rather than on PATH for spawnSync('pnpm').
 *
 * @param {string | undefined} pnpmHome
 * @param {string} [platform]
 * @returns {string[]}
 */
export function resolvePnpmBinCandidates(pnpmHome, platform = process.platform) {
  if (!pnpmHome || platform !== 'win32') return [];
  // Always use win32 separators so unit tests on darwin/linux match CI paths.
  return [
    pathWin32.join(pnpmHome, 'pnpm.exe'),
    pathWin32.join(pnpmHome, 'bin', 'pnpm.exe'),
    pathWin32.join(pnpmHome, 'pnpm.CMD'),
    pathWin32.join(pnpmHome, 'pnpm.cmd'),
    pathWin32.join(pnpmHome, 'bin', 'pnpm.CMD'),
    pathWin32.join(pnpmHome, 'bin', 'pnpm.cmd'),
  ];
}

function resolvePnpmVersionOutput() {
  const fromPath = commandOutput(pnpmExecutable(), ['--version']);
  if (fromPath) return fromPath;
  for (const candidate of resolvePnpmBinCandidates(process.env.PNPM_HOME)) {
    if (!existsSync(candidate)) continue;
    let executable = candidate;
    if (/\.cmd$/i.test(candidate)) {
      const resolved = resolvePnpmExeFromCmdShim(candidate);
      if (!resolved) continue;
      executable = resolved;
    }
    const res = spawnSync(executable, ['--version'], {
      encoding: 'utf8',
      stdio: 'pipe',
      shell: false,
    });
    if (res.status !== 0) continue;
    const out = (res.stdout || res.stderr || '').trim();
    if (out) return out;
  }
  return null;
}

function checkPnpm(pnpmEngine, packageManager) {
  const pinMatch =
    typeof packageManager === 'string' ? packageManager.match(/^pnpm@([^+]+)/) : null;
  const pinVersion = pinMatch?.[1] ?? null;
  const engineFloor = parseEngineFloor(pnpmEngine);
  const fallbackHint =
    engineFloor != null ? `${engineFloor.major}.${engineFloor.minor}.${engineFloor.patch}` : '12';
  const prepareHint = formatPnpmPrepareHint(pinVersion ?? fallbackHint);

  const out = resolvePnpmVersionOutput();
  if (!out) {
    return {
      status: 'fail',
      severity: 'required',
      label: `pnpm ${pnpmEngine.replace('>=', '')}+ required`,
      detail: 'not found',
      hint: prepareHint,
    };
  }
  if (!versionGte(out, pnpmEngine)) {
    return {
      status: 'fail',
      severity: 'required',
      label: `pnpm ${pnpmEngine.replace('>=', '')}+ required`,
      detail: `found v${out}`,
      hint: prepareHint,
    };
  }

  const found = parseVersion(out);
  const pin = pinVersion ? parseVersion(pinVersion) : null;
  if (found && pin && found.major !== pin.major) {
    return {
      status: 'fail',
      severity: 'required',
      label: `pnpm ${pin.major}.x required (packageManager)`,
      detail: `found v${out}`,
      hint: prepareHint,
    };
  }

  return {
    status: 'pass',
    severity: 'required',
    label: `pnpm ${pnpmEngine.replace('>=', '')}+`,
    detail: `v${out}`,
  };
}

function checkNodeModules(root = repoRoot) {
  if (existsSync(join(root, 'node_modules'))) {
    return {
      status: 'pass',
      severity: 'required',
      label: 'Dependencies installed',
      detail: 'node_modules present',
    };
  }
  return {
    status: 'fail',
    severity: 'required',
    label: 'Dependencies installed',
    detail: 'node_modules missing',
    hint: 'Run: pnpm install',
  };
}

function checkPlatformBuildDeps() {
  const platform = process.platform;

  if (platform === 'darwin') {
    if (commandOk('xcode-select', ['-p'])) {
      return {
        status: 'pass',
        severity: 'required',
        label: 'macOS build dependencies',
        detail: 'Xcode Command Line Tools configured',
      };
    }
    return {
      status: 'fail',
      severity: 'required',
      label: 'macOS build dependencies missing',
      hint: 'Run: pnpm run setup:build-deps — or xcode-select --install',
    };
  }

  if (platform === 'linux') {
    const hasGpp = commandOk('g++', ['--version']);
    const hasGcc = commandOk('gcc', ['--version']);
    const hasMake = commandOk('make', ['--version']);
    if ((hasGpp || hasGcc) && hasMake) {
      const compiler = hasGpp ? 'g++' : 'gcc';
      return {
        status: 'pass',
        severity: 'required',
        label: 'Linux build dependencies',
        detail: `${compiler} and make found`,
      };
    }
    const missing = [];
    if (!hasGpp && !hasGcc) missing.push('g++/gcc');
    if (!hasMake) missing.push('make');
    return {
      status: 'fail',
      severity: 'required',
      label: 'Linux build dependencies missing',
      detail: `missing ${missing.join(', ')}`,
      hint: 'Run: pnpm run setup:build-deps',
    };
  }

  if (platform === 'win32') {
    return evaluateWindowsBuildDepsCheck({
      clOnPath: commandOk('where', ['cl']),
      vswhereInstallPath: resolveWindowsVsInstallPath(),
    });
  }

  return {
    status: 'fail',
    severity: 'required',
    label: 'Platform build dependencies',
    detail: `unsupported platform: ${platform}`,
    hint: 'See docs/development-environment.md',
  };
}

const WINDOWS_VSWHERE = 'C:\\Program Files (x86)\\Microsoft Visual Studio\\Installer\\vswhere.exe';

function resolveWindowsVsInstallPath() {
  if (!existsSync(WINDOWS_VSWHERE)) return null;
  return commandOutput(WINDOWS_VSWHERE, [
    '-latest',
    '-products',
    '*',
    '-requires',
    'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
    '-property',
    'installationPath',
  ]);
}

/**
 * Pure evaluator for Windows MSVC detection (unit-tested).
 * GHA windows-latest often has VS installed but `cl` is not on PATH outside
 * the Developer Command Prompt — prefer vswhere when present.
 *
 * @param {{ clOnPath: boolean, vswhereInstallPath: string | null }} input
 * @returns {CheckResult}
 */
export function evaluateWindowsBuildDepsCheck(input) {
  const { clOnPath, vswhereInstallPath } = input;
  if (clOnPath) {
    return {
      status: 'pass',
      severity: 'required',
      label: 'Windows build dependencies',
      detail: 'MSVC compiler (cl) found',
    };
  }
  if (vswhereInstallPath && vswhereInstallPath.trim()) {
    return {
      status: 'pass',
      severity: 'required',
      label: 'Windows build dependencies',
      detail: `MSVC via vswhere (${vswhereInstallPath.trim()})`,
    };
  }
  return {
    status: 'fail',
    severity: 'required',
    label: 'Windows build dependencies missing',
    hint: "Install Visual Studio Build Tools with 'Desktop development with C++' workload",
  };
}

function resolvePythonCommand() {
  if (process.platform === 'win32') {
    if (commandOk('py', ['-3', '--version'])) return { cmd: 'py', args: ['-3'] };
    if (commandOk('python', ['--version'])) return { cmd: 'python', args: [] };
    return null;
  }
  if (commandOk('python3', ['--version'])) return { cmd: 'python3', args: [] };
  return null;
}

function checkPython() {
  const py = resolvePythonCommand();
  if (!py) {
    return {
      status: 'warn',
      severity: 'optional',
      label: 'Python 3 not found (optional)',
      hint: 'Needed for MkDocs, yamllint, and node-gyp on Linux — see docs/development-environment.md',
    };
  }
  const out = commandOutput(py.cmd, [...py.args, '--version']);
  return {
    status: 'pass',
    severity: 'optional',
    label: 'Python 3',
    detail: out ?? 'found',
  };
}

function checkPip() {
  const py = resolvePythonCommand();
  if (!py) {
    return {
      status: 'warn',
      severity: 'optional',
      label: 'pip not found (optional)',
      hint: 'Install Python 3 with pip — pip install yamllint for pre-commit',
    };
  }
  const pipArgs = py.cmd === 'py' ? ['-3', '-m', 'pip', '--version'] : ['-m', 'pip', '--version'];
  const out = commandOutput(py.cmd, pipArgs);
  if (!out) {
    return {
      status: 'warn',
      severity: 'optional',
      label: 'pip not found (optional)',
      hint: 'pip install yamllint — or pnpm run docs:install for MkDocs deps',
    };
  }
  return {
    status: 'pass',
    severity: 'optional',
    label: 'pip',
    detail: out.split('\n')[0],
  };
}

/**
 * Pure evaluator for required Rust/cargo readiness (unit-tested).
 *
 * @param {{ versionOutput: string | null }} input
 * @returns {CheckResult}
 */
export function evaluateRustCheck(input) {
  const out = input.versionOutput;
  if (!out) {
    return {
      status: 'fail',
      severity: 'required',
      label: 'Rust/cargo not found',
      hint: 'Install via https://rustup.rs/ (curl … | sh -s -- -y) or pnpm run setup:dev — required for Reticulum sidecar and check:environment',
    };
  }
  return {
    status: 'pass',
    severity: 'required',
    label: 'Rust/cargo',
    detail: out,
  };
}

function checkRust() {
  return evaluateRustCheck({
    versionOutput: commandOutput('cargo', ['--version']),
  });
}

/**
 * Pure evaluator for required cargo clippy when cargo is present (unit-tested).
 * Returns null when cargo is missing (the Rust/cargo check already fails).
 *
 * @param {{ cargoPresent: boolean, clippyOk: boolean, versionOutput: string | null }} input
 * @returns {CheckResult | null}
 */
export function evaluateRustClippyCheck(input) {
  if (!input.cargoPresent) return null;

  if (input.clippyOk) {
    return {
      status: 'pass',
      severity: 'required',
      label: 'cargo clippy',
      detail: input.versionOutput?.split('\n')[0] ?? 'found',
    };
  }
  return {
    status: 'fail',
    severity: 'required',
    label: 'cargo clippy not ready',
    hint: 'rustup component add clippy — or cd reticulum-sidecar once (rust-toolchain.toml installs clippy/rustfmt); pnpm run setup:dev',
  };
}

/**
 * Pure evaluator for the optional Bergamot pack cache used by `i18n:auto-translate`
 * (unit-tested). Optional on purpose: the pre-commit auto-translate downloads whatever is
 * missing on first use, and contributors who never touch locale files do not need the packs.
 *
 * @param {{ packDir: string, expectedIds: string[], installedIds: string[] }} input
 * @returns {CheckResult}
 */
export function evaluateTranslationPacksCheck(input) {
  const have = new Set(input.installedIds);
  const missing = input.expectedIds.filter((id) => !have.has(id));
  if (missing.length === 0) {
    return {
      status: 'pass',
      severity: 'optional',
      label: 'Translation packs (i18n:auto-translate)',
      detail: `${input.expectedIds.length} present in ${input.packDir}`,
    };
  }
  return {
    status: 'warn',
    severity: 'optional',
    label: 'Translation packs missing (optional)',
    detail: `${missing.length} of ${input.expectedIds.length} not in ${input.packDir}`,
    hint: 'pnpm run setup:translation-packs (~400 MB, one-time). Skipping is fine: pre-commit i18n:auto-translate downloads what it needs',
  };
}

function checkTranslationPacks() {
  let packDir;
  try {
    packDir = resolvePackDir();
  } catch (err) {
    return {
      status: 'warn',
      severity: 'optional',
      label: 'Translation packs directory invalid (optional)',
      detail: err instanceof Error ? err.message : String(err),
      hint: 'Fix or unset MESH_TRANSLATION_PACK_DIR',
    };
  }
  const expectedIds = [ENGINE_PACK_ID, ...packIdsForLocales(null)];
  return evaluateTranslationPacksCheck({
    packDir,
    expectedIds,
    installedIds: installedPackIds(packDir, expectedIds),
  });
}

function checkRustClippy() {
  const cargoOut = commandOutput('cargo', ['--version']);
  if (!cargoOut) return null;

  const clippyOk = commandOk('cargo', ['clippy', '--version']);
  return evaluateRustClippyCheck({
    cargoPresent: true,
    clippyOk,
    versionOutput: clippyOk ? commandOutput('cargo', ['clippy', '--version']) : null,
  });
}

function checkCargoLlvmCov() {
  if (!commandOutput('cargo', ['--version'])) return null;

  const out = commandOutput('cargo', ['llvm-cov', '--version']);
  if (out) {
    return {
      status: 'pass',
      severity: 'optional',
      label: 'cargo llvm-cov',
      detail: out.split('\n')[0],
    };
  }
  return {
    status: 'warn',
    severity: 'optional',
    label: 'cargo llvm-cov not found (optional)',
    hint: 'cargo install cargo-llvm-cov — for pnpm run reticulum:sidecar:coverage (CI enforces threshold in tests.yaml)',
  };
}

/**
 * Pure evaluator for optional actionlint readiness. actionlint is provided by the
 * `github-actionlint` devDependency (`node_modules/.bin/github-actionlint`).
 *
 * @param {{ binPath: string | null }} input
 * @returns {CheckResult}
 */
export function evaluateActionlintCheck(input) {
  if (input.binPath) {
    return {
      status: 'pass',
      severity: 'optional',
      label: 'actionlint',
      detail: input.binPath,
    };
  }
  return {
    status: 'warn',
    severity: 'optional',
    label: 'actionlint not found (optional)',
    hint: 'Run: pnpm install — github-actionlint is a devDependency used for pre-commit workflow linting',
  };
}

function checkActionlint() {
  const binNames =
    process.platform === 'win32'
      ? ['github-actionlint.cmd', 'github-actionlint.CMD', 'github-actionlint']
      : ['github-actionlint'];
  const binPath =
    binNames
      .map((name) => join(repoRoot, 'node_modules', '.bin', name))
      .find((candidate) => existsSync(candidate)) ?? null;
  return evaluateActionlintCheck({ binPath });
}

/**
 * Pure evaluator for required yamllint readiness (unit-tested).
 *
 * @param {{ versionOutput: string | null }} input
 * @returns {CheckResult}
 */
export function evaluateYamllintCheck(input) {
  const out = input.versionOutput;
  if (!out) {
    return {
      status: 'fail',
      severity: 'required',
      label: 'yamllint not found',
      hint: 'pnpm run setup:yamllint — or brew/pip/apt install yamllint (required for pre-commit YAML lint)',
    };
  }
  return {
    status: 'pass',
    severity: 'required',
    label: 'yamllint',
    detail: out.split('\n')[0],
  };
}

function checkYamllint() {
  return evaluateYamllintCheck({
    versionOutput: commandOutput('yamllint', ['--version']),
  });
}

/**
 * Pure evaluator for required Semgrep readiness (unit-tested).
 * Pre-commit and local release require Semgrep via `pnpm run check:semgrep` (not CI).
 * Semgrep App login / SEMGREP_APP_TOKEN are not required.
 *
 * @param {{ versionOutput: string | null }} input
 * @returns {CheckResult}
 */
export function evaluateSemgrepCheck(input) {
  const out = input.versionOutput;
  if (!out) {
    return {
      status: 'fail',
      severity: 'required',
      label: 'semgrep not found',
      hint: 'pnpm run setup:semgrep — or pip install --user -r scripts/requirements-semgrep.txt (App login not required; needed for check:semgrep)',
    };
  }
  return {
    status: 'pass',
    severity: 'required',
    label: 'semgrep',
    detail: out.split('\n')[0],
  };
}

export function checkSemgrep() {
  if (process.env.GITHUB_ACTIONS === 'true') {
    return {
      status: 'pass',
      severity: 'optional',
      label: 'semgrep (local pre-commit only)',
      detail:
        'not required on CI; run pnpm run setup:semgrep and git config core.hooksPath .githooks',
    };
  }
  return evaluateSemgrepCheck({
    versionOutput: commandOutput('semgrep', ['--version']),
  });
}

/**
 * Evaluate optional container-engine readiness for act.
 * Prefers Podman when its daemon is ready (`podmanOk`); otherwise Docker when ready.
 * Matches `resolveContainerEngine()` in scripts/run-act.mjs.
 *
 * @param {{
 *   dockerPath: string | null,
 *   podmanPath: string | null,
 *   dockerOk: boolean,
 *   podmanOk: boolean,
 *   dockerVersion: string | null,
 *   podmanVersion: string | null,
 *   hasPodmanApp?: boolean,
 *   hasDockerApp?: boolean,
 *   socket?: string | undefined,
 * }} input
 * @returns {CheckResult}
 */
export function evaluateContainerEngineCheck(input) {
  const {
    dockerPath,
    podmanPath,
    dockerOk,
    podmanOk,
    dockerVersion,
    podmanVersion,
    hasPodmanApp = false,
    hasDockerApp = false,
    socket,
  } = input;

  // Prefer Podman when its daemon is ready; else Docker when ready (daemon-gated).
  const preferred = podmanOk ? 'podman' : dockerOk ? 'docker' : null;
  if (preferred) {
    const versionOut = preferred === 'podman' ? podmanVersion : dockerVersion;
    const versionLine = (versionOut ?? preferred).split('\n')[0];
    const socketNote = socket
      ? `; act socket ${socket}`
      : '; act socket not detected (set ACT_DOCKER_SOCKET if act fails)';
    return {
      status: 'pass',
      severity: 'optional',
      label: 'Container engine',
      detail: `${versionLine}${socketNote}`,
    };
  }

  // CLI on PATH but daemon/info failed — do not report as "not found".
  const presentCli = podmanPath ? 'podman' : dockerPath ? 'docker' : null;
  if (presentCli) {
    const versionOut = presentCli === 'podman' ? podmanVersion : dockerVersion;
    return {
      status: 'warn',
      severity: 'optional',
      label: 'Container engine not running (optional)',
      detail: versionOut ? versionOut.split('\n')[0] : presentCli,
      hint: 'Start Podman Desktop (preferred) or Docker Desktop for pnpm run act:* (container mode), or use pnpm run act:ci:native on the host',
    };
  }

  let hint =
    'For container CI (act): install Podman Desktop (preferred) or Docker Desktop. Or use host CI: pnpm run act:ci:native — see docs/ci-cd.md';
  if (hasPodmanApp) {
    hint +=
      '\n   → Podman Desktop is installed but not on PATH. Add /opt/podman/bin to your shell rc, then source it or restart your shell.';
  } else if (hasDockerApp) {
    hint +=
      '\n   → Docker Desktop is installed but not on PATH. Add its CLI to PATH or restart your shell.';
  }
  return {
    status: 'warn',
    severity: 'optional',
    label: 'Container engine not found (optional)',
    hint,
  };
}

function checkDocker() {
  const dockerPath = commandOutput('which', ['docker']);
  const podmanPath = commandOutput('which', ['podman']);
  const dockerOk = Boolean(dockerPath && commandOk('docker', ['info']));
  const podmanOk = Boolean(podmanPath && commandOk('podman', ['info']));

  return evaluateContainerEngineCheck({
    dockerPath,
    podmanPath,
    dockerOk,
    podmanOk,
    dockerVersion: dockerPath ? commandOutput('docker', ['--version']) : null,
    podmanVersion: podmanPath ? commandOutput('podman', ['--version']) : null,
    hasPodmanApp: existsSync('/opt/podman/bin/podman'),
    hasDockerApp: existsSync('/Applications/Docker.app'),
    socket: resolveDockerSocket(),
  });
}

function checkAct() {
  const out = commandOutput('act', ['--version']);
  if (!out) {
    return {
      status: 'warn',
      severity: 'optional',
      label: 'act not found (optional)',
      hint: 'For container CI: install act + Podman/Docker, then pnpm run act:pull-images. Or use host CI: pnpm run act:ci:native',
    };
  }
  return {
    status: 'pass',
    severity: 'optional',
    label: 'act',
    detail: out.split('\n')[0],
  };
}

/**
 * Pure evaluator for Playwright optional check (unit-tested).
 *
 * @param {{
 *   packageResolves: boolean,
 *   versionOutput: string | null,
 *   platform?: string,
 *   hasDisplay?: boolean,
 *   hasXvfbRun?: boolean,
 * }} input
 * @returns {CheckResult[]}
 */
export function evaluatePlaywrightCheck(input) {
  const {
    packageResolves,
    versionOutput,
    platform = process.platform,
    hasDisplay = Boolean(process.env.DISPLAY),
    hasXvfbRun = false,
  } = input;

  /** @type {CheckResult[]} */
  const results = [];

  if (!packageResolves) {
    results.push({
      status: 'warn',
      severity: 'optional',
      label: 'Playwright not found (optional)',
      hint: 'Install deps (pnpm install), then run Electron E2E with pnpm run test:e2e:build',
    });
  } else if (!versionOutput) {
    results.push({
      status: 'warn',
      severity: 'optional',
      label: 'Playwright CLI failed (optional)',
      hint: 'pnpm exec playwright --version failed; check PATH / node_modules/.bin, then pnpm run test:e2e:build',
    });
  } else {
    results.push({
      status: 'pass',
      severity: 'optional',
      label: 'Playwright',
      detail: versionOutput.split('\n')[0],
    });
  }

  // xvfb-run being installed is not an active display for direct `pnpm run test:e2e`.
  if (platform === 'linux' && !hasDisplay) {
    results.push({
      status: 'warn',
      severity: 'optional',
      label: 'Linux display for E2E (optional)',
      hint: hasXvfbRun
        ? 'No DISPLAY set — run Electron E2E via xvfb-run (e.g. xvfb-run -a pnpm run test:e2e), or export DISPLAY'
        : 'Local Electron E2E needs DISPLAY, or install xvfb and run via xvfb-run -a pnpm run test:e2e',
    });
  }

  return results;
}

function checkPlaywright() {
  const playwrightPkg = join(repoRoot, 'node_modules', '@playwright', 'test', 'package.json');
  const packageResolves = existsSync(playwrightPkg);
  const versionOutput = commandOutput('pnpm', ['exec', 'playwright', '--version']);
  const hasXvfbRun = Boolean(commandOutput('which', ['xvfb-run']));
  return evaluatePlaywrightCheck({
    packageResolves,
    versionOutput,
    platform: process.platform,
    hasDisplay: Boolean(process.env.DISPLAY),
    hasXvfbRun,
  });
}

/**
 * @param {CheckResult[]} checks
 * @returns {string | null}
 */
export function formatLocalActDockerNote(checks) {
  const containerEngine = checks.find(
    (c) => c.label.startsWith('Container engine') || c.label.startsWith('Docker'),
  );
  const actCheck = checks.find((c) => c.label === 'act' || c.label.startsWith('act not found'));

  if (!containerEngine && !actCheck) {
    return null;
  }

  const containerReady = containerEngine?.status === 'pass';
  const actReady = actCheck?.status === 'pass';

  if (containerReady && actReady) {
    return 'ℹ️  Container CI: pnpm run act:ci (act + Podman/Docker). Host CI (no containers): pnpm run act:ci:native. See docs/ci-cd.md.';
  }

  if (actReady && !containerReady) {
    return 'ℹ️  act is installed but the container engine is not ready — start Podman Desktop (preferred) or Docker Desktop for act:* or use pnpm run act:ci:native on the host.';
  }

  if (containerReady && !actReady) {
    return 'ℹ️  Container engine is ready; install act for container workflows (pnpm run act:ci) or use pnpm run act:ci:native on the host.';
  }

  return 'ℹ️  Local CI: pnpm run act:ci:native (host) or install act + Docker/Podman for container workflows. See docs/ci-cd.md.';
}

function checkLinuxDialout() {
  if (process.platform !== 'linux') return null;

  const { username } = userInfo();
  const user = process.env.USER || username;
  if (!user) {
    return {
      status: 'warn',
      severity: 'optional',
      label: 'Linux dialout group (optional)',
      detail: 'could not determine current user',
      hint: 'Run: pnpm run setup:dialout — then log out and back in',
    };
  }

  const res = spawnSync('id', ['-nG', user], { encoding: 'utf8', stdio: 'pipe' });
  const groups = (res.stdout || '').toString();
  const inDialout = groups.split(/\s+/).includes('dialout');

  if (inDialout) {
    return {
      status: 'pass',
      severity: 'optional',
      label: 'Linux dialout group',
      detail: `user ${user} is a member`,
    };
  }
  return {
    status: 'warn',
    severity: 'optional',
    label: 'Linux dialout group (optional)',
    detail: `user ${user} not in dialout`,
    hint: 'Run: pnpm run setup:dialout — then log out and back in for USB serial access',
  };
}

/** @type {RegExp} */
export const CODEGRAPH_OLDER_ENGINE_RE =
  /older CodeGraph engine|Index was built by|re-index to pick up|reindex recommended/i;

/**
 * Optional project CLI readiness (ast-grep / codegraph via pnpm exec).
 *
 * @param {{
 *   tool: 'ast-grep' | 'codegraph',
 *   nodeModulesPresent: boolean,
 *   versionOutput: string | null,
 * }} input
 * @returns {CheckResult | null}
 */
export function evaluateProjectCodeIntelCliCheck(input) {
  if (!input.nodeModulesPresent) {
    return null;
  }
  if (!input.versionOutput) {
    return {
      status: 'warn',
      severity: 'optional',
      label: `${input.tool} not found (optional)`,
      hint: 'pnpm install — project CLIs are lockfile-pinned (@ast-grep/cli / @colbymchenry/codegraph)',
    };
  }
  return {
    status: 'pass',
    severity: 'optional',
    label: input.tool,
    detail: input.versionOutput.split('\n')[0],
  };
}

/**
 * Optional Graphify CLI readiness.
 *
 * @param {{ graphifyOk: boolean, graphifyMcpOk: boolean }} input
 * @returns {CheckResult}
 */
export function evaluateGraphifyCheck(input) {
  if (input.graphifyOk && input.graphifyMcpOk) {
    return {
      status: 'pass',
      severity: 'optional',
      label: 'graphify',
      detail: 'graphify + graphify-mcp on PATH',
    };
  }
  return {
    status: 'warn',
    severity: 'optional',
    label: 'graphify not found (optional)',
    hint: 'uv tool install "graphifyy[mcp]" (manual; prepare never network-installs it). Never: graphify install --platform …',
  };
}

/**
 * Optional older-engine index hint when a local .codegraph/ exists.
 *
 * @param {{
 *   indexPresent: boolean,
 *   statusOutput: string | null,
 * }} input
 * @returns {CheckResult | null}
 */
export function evaluateCodegraphIndexCheck(input) {
  if (!input.indexPresent) {
    return null;
  }
  const out = input.statusOutput || '';
  if (CODEGRAPH_OLDER_ENGINE_RE.test(out)) {
    return {
      status: 'warn',
      severity: 'optional',
      label: 'codegraph index engine (optional)',
      detail: 'index may be older than CLI',
      hint: 'pnpm graph:index when convenient (pull hooks only run codegraph sync)',
    };
  }
  return {
    status: 'pass',
    severity: 'optional',
    label: 'codegraph index',
    detail: '.codegraph/ present',
  };
}

/**
 * @returns {CheckResult[]}
 */
function checkCodeIntelOptional() {
  const nodeModulesPresent = existsSync(join(repoRoot, 'node_modules'));
  /** @type {CheckResult[]} */
  const results = [];

  const astGrep = evaluateProjectCodeIntelCliCheck({
    tool: 'ast-grep',
    nodeModulesPresent,
    versionOutput: nodeModulesPresent
      ? commandOutput(pnpmExecutable(), ['exec', 'ast-grep', '--version'])
      : null,
  });
  if (astGrep) results.push(astGrep);

  const codegraph = evaluateProjectCodeIntelCliCheck({
    tool: 'codegraph',
    nodeModulesPresent,
    versionOutput: nodeModulesPresent
      ? commandOutput(pnpmExecutable(), ['exec', 'codegraph', '--version'])
      : null,
  });
  if (codegraph) results.push(codegraph);

  results.push(
    evaluateGraphifyCheck({
      graphifyOk: commandOk('graphify', ['--help']),
      graphifyMcpOk: commandOnPath('graphify-mcp'),
    }),
  );

  const indexPresent = existsSync(join(repoRoot, '.codegraph', 'codegraph.db'));
  const indexCheck = evaluateCodegraphIndexCheck({
    indexPresent,
    statusOutput:
      indexPresent && nodeModulesPresent
        ? commandOutput(pnpmExecutable(), ['exec', 'codegraph', 'status'])
        : indexPresent
          ? commandOutput('codegraph', ['status'])
          : null,
  });
  if (indexCheck) results.push(indexCheck);

  return results;
}

/**
 * @param {string[]} argv
 * @returns {{ skipNodeModules: boolean }}
 */
export function parseCheckEnvironmentArgs(argv = process.argv.slice(2)) {
  return {
    skipNodeModules: argv.includes('--skip-node-modules'),
  };
}

/**
 * @returns {CheckResult[]}
 */
export function runChecks(options = {}) {
  const root = options.repoRoot ?? repoRoot;
  const engines = options.engines ?? readEngines();

  const checks = [
    checkGit(),
    checkNode(engines.node),
    checkPnpm(engines.pnpm, engines.packageManager),
    options.skipNodeModules ? null : checkNodeModules(root),
    checkPlatformBuildDeps(),
    checkPython(),
    checkPip(),
    checkRust(),
    checkRustClippy(),
    checkTranslationPacks(),
    checkCargoLlvmCov(),
    checkActionlint(),
    checkYamllint(),
    checkSemgrep(),
    checkDocker(),
    checkAct(),
    ...checkPlaywright(),
    checkLinuxDialout(),
    ...checkCodeIntelOptional(),
  ].filter(Boolean);

  return checks;
}

function printSummary(checks) {
  const requiredFailed = checks.filter((c) => c.severity === 'required' && c.status === 'fail');
  const optionalWarnings = checks.filter((c) => c.severity === 'optional' && c.status === 'warn');

  console.log('━'.repeat(40));
  if (requiredFailed.length === 0) {
    console.log('✅ Required checks passed.');
    if (optionalWarnings.length > 0) {
      console.log(
        `⚠️  ${optionalWarnings.length} optional item(s) above may be worth fixing later.`,
      );
    }
  } else {
    console.log('❌ Required checks failed. Fix items above, then re-run.');
  }

  const actDockerNote = formatLocalActDockerNote(checks);
  if (actDockerNote) {
    console.log('');
    console.log(actDockerNote);
  }
}

function main() {
  const platformLabel = PLATFORM_LABELS[process.platform] ?? process.platform;
  const args = parseCheckEnvironmentArgs();
  console.log(`Mesh Client environment check (platform: ${platformLabel})\n`);
  if (args.skipNodeModules) {
    console.log('(skipping node_modules check — pre-install mode)\n');
  }

  const checks = runChecks({ skipNodeModules: args.skipNodeModules });

  for (const check of checks) {
    for (const line of formatCheckResult(check)) {
      console.log(line);
    }
    console.log('');
  }

  printSummary(checks);
  process.exit(resolveExitCode(checks));
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main();
}
