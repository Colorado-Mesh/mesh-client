import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';

import { assertPathInsideRoot, joinUnderRoot } from '../shared/pathUnderRoot';
import { MS_PER_MINUTE } from '../shared/timeConstants';
import { sanitizeLogMessage } from './log-service';

/** Cap hung `cargo build` so unpackaged connect cannot stall forever. */
export const RETICULUM_SIDECAR_CARGO_BUILD_TIMEOUT_MS = 15 * MS_PER_MINUTE;

/** Repo root containing `reticulum-sidecar/` (parent of project dir). */
export function reticulumSidecarRepoRoot(projectDir: string): string {
  return path.dirname(projectDir);
}

/** True when repo-local `.rsstack` has the minimal rns-stack path deps (rsReticulum + rsLXMF). */
export function hasRsstackWorkspace(projectDir: string): boolean {
  const repoRoot = reticulumSidecarRepoRoot(projectDir);
  const rnsRuntime = joinUnderRoot(
    repoRoot,
    '.rsstack',
    'rsReticulum',
    'crates',
    'rns-runtime',
    'Cargo.toml',
  );
  const lxmfCore = joinUnderRoot(
    repoRoot,
    '.rsstack',
    'rsLXMF',
    'crates',
    'lxmf-core',
    'Cargo.toml',
  );
  return fs.existsSync(rnsRuntime) && fs.existsSync(lxmfCore);
}

/** Cargo build args: full RNS stack (+ BLE) when the repo-local .rsstack is present. */
export function sidecarCargoBuildArgs(projectDir: string): string[] {
  if (hasRsstackWorkspace(projectDir)) {
    return ['build', '--features', 'rns-stack,rns-ble,rns-rnode-tcp'];
  }
  return ['build'];
}

const RNS_RUNTIME_MARKER = Buffer.from('rns_runtime');
const LACKS_BLE_MARKER = Buffer.from('rns-ble feature not enabled in this build');

interface SidecarBinaryFeatureCacheEntry {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  lacksRnsStack: boolean;
  lacksRnsBle: boolean;
}

const sidecarBinaryFeatureCache = new Map<string, SidecarBinaryFeatureCacheEntry>();

async function inspectSidecarBinaryFeatures(
  binaryPath: string,
): Promise<{ lacksRnsStack: boolean; lacksRnsBle: boolean }> {
  try {
    const st = await fs.promises.stat(binaryPath);
    const cached = sidecarBinaryFeatureCache.get(binaryPath);
    if (
      cached?.mtimeMs === st.mtimeMs &&
      cached.ctimeMs === st.ctimeMs &&
      cached.size === st.size
    ) {
      return { lacksRnsStack: cached.lacksRnsStack, lacksRnsBle: cached.lacksRnsBle };
    }

    let hasRnsStack = false;
    let lacksRnsBle = false;
    let tail: Buffer = Buffer.alloc(0);
    const stream = fs.createReadStream(binaryPath, { highWaterMark: 1024 * 1024 });
    for await (const raw of stream) {
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw as Uint8Array);
      const windowBuf = tail.length > 0 ? Buffer.concat([tail, chunk]) : chunk;
      if (!hasRnsStack && windowBuf.includes(RNS_RUNTIME_MARKER)) {
        hasRnsStack = true;
      }
      if (!lacksRnsBle && windowBuf.includes(LACKS_BLE_MARKER)) {
        lacksRnsBle = true;
      }
      if (hasRnsStack && lacksRnsBle) {
        stream.destroy();
        break;
      }
      const keep = LACKS_BLE_MARKER.length;
      tail = windowBuf.length > keep ? windowBuf.subarray(windowBuf.length - keep) : windowBuf;
    }

    const result = { lacksRnsStack: !hasRnsStack, lacksRnsBle };
    if (sidecarBinaryFeatureCache.size >= 8) {
      sidecarBinaryFeatureCache.clear();
    }
    sidecarBinaryFeatureCache.set(binaryPath, {
      mtimeMs: st.mtimeMs,
      ctimeMs: st.ctimeMs,
      size: st.size,
      ...result,
    });
    return result;
  } catch (e: unknown) {
    console.debug(
      '[main/reticulum-sidecar-path] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    return { lacksRnsStack: true, lacksRnsBle: true };
  }
}

/** @internal Clear binary feature cache in unit tests. */
export function resetSidecarBinaryFeatureCacheForTests(): void {
  sidecarBinaryFeatureCache.clear();
}

/** Stub sidecar builds omit rsReticulum symbols needed for live path-table peers. */
export async function sidecarBinaryLacksRnsStack(binaryPath: string): Promise<boolean> {
  const { lacksRnsStack } = await inspectSidecarBinaryFeatures(binaryPath);
  return lacksRnsStack;
}

/** Sidecars built without `rns-ble` embed this availability stub string. */
export async function sidecarBinaryLacksRnsBle(binaryPath: string): Promise<boolean> {
  const { lacksRnsBle } = await inspectSidecarBinaryFeatures(binaryPath);
  return lacksRnsBle;
}

let devBuildInFlight: Promise<void> | null = null;

/** True when cargo stderr indicates the rsReticulum packet-tap overlay is missing. */
export function reticulumCargoStderrMissingPacketTap(stderr: string): boolean {
  return (
    stderr.includes('register_packet_tap') ||
    stderr.includes('PacketTapEvent') ||
    stderr.includes('method not found in `ReticulumHandle`')
  );
}

/** Format a failed sidecar cargo build into a user-actionable error message. */
export function formatReticulumCargoBuildError(code: number | null, stderr: string): string {
  if (reticulumCargoStderrMissingPacketTap(stderr)) {
    return (
      'RETICULUM_RNS_PATCH_MISSING: rsReticulum packet-tap overlay not applied. ' +
      'From the mesh-client repo root run `pnpm run reticulum:sidecar:build` ' +
      '(applies patches automatically) or `./scripts/ensure-rsReticulum-patches.sh`.'
    );
  }
  return `RETICULUM_CARGO_BUILD_FAILED: cargo build exited ${code ?? 'null'}: ${stderr.trim().slice(-400)}`;
}

export function ensureRsReticulumPatchesScriptPath(projectDir: string): string {
  return joinUnderRoot(
    reticulumSidecarRepoRoot(projectDir),
    'scripts',
    'ensure-rsReticulum-patches.sh',
  );
}

/** Apply rsReticulum overlays when the repo-local .rsstack workspace exists (no-op for stub builds). */
export async function ensureRsReticulumPatches(projectDir: string): Promise<void> {
  if (!hasRsstackWorkspace(projectDir)) return;

  const repoRoot = reticulumSidecarRepoRoot(projectDir);
  const scriptPath = assertPathInsideRoot(repoRoot, ensureRsReticulumPatchesScriptPath(projectDir));
  try {
    await fs.promises.access(scriptPath);
  } catch (e: unknown) {
    console.debug(
      '[main/reticulum-sidecar-path] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
    throw new Error(
      `RETICULUM_RNS_PATCH_SCRIPT_MISSING: expected ${scriptPath}. Run \`pnpm run reticulum:sidecar:build\` from the mesh-client repo root.`,
    );
  }

  const { status, output } = await new Promise<{ status: number | null; output: string }>(
    (resolve, reject) => {
      // Argv-only spawn of a fixed interpreter with the validated script path as its one
      // argument (no shell string, no `shell: true`). Going through `bash` keeps this working on
      // Windows (Git Bash) and in checkouts where the script lost its executable bit.
      // scriptPath is assertPathInsideRoot(repoRoot, ...) above. dangerous-spawn-shell flags any
      // non-literal argument to a shell; here the argument is a file bash runs, never `-c` code.
      // nosemgrep: javascript.lang.security.detect-child-process.detect-child-process, javascript.lang.security.audit.dangerous-spawn-shell.dangerous-spawn-shell
      const proc = spawn('bash', [scriptPath], {
        cwd: repoRoot,
        env: process.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      proc.stdout?.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      proc.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      proc.on('error', (err: Error) => {
        reject(new Error(`RETICULUM_RNS_PATCH_APPLY_FAILED: ${err.message}`, { cause: err }));
      });
      proc.on('exit', (code) => {
        resolve({ status: code, output: `${stdout}${stderr}`.trim() });
      });
    },
  );
  if (output) {
    console.debug('[ReticulumSidecar] patches:', sanitizeLogMessage(output));
  }
  if (status !== 0) {
    throw new Error(
      `RETICULUM_RNS_PATCH_APPLY_FAILED: ${output || `ensure-rsReticulum-patches.sh exited ${status ?? 'null'}`}`,
    );
  }
}

function runCargoBuild(projectDir: string): Promise<void> {
  const cargoArgs = sidecarCargoBuildArgs(projectDir);
  return new Promise((resolve, reject) => {
    const proc = spawn('cargo', cargoArgs, {
      cwd: projectDir,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let settled = false;
    let stderr = '';
    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      finish();
    };
    const timeout = setTimeout(() => {
      try {
        if (process.platform === 'win32') {
          proc.kill();
        } else {
          proc.kill('SIGTERM');
        }
      } catch (e: unknown) {
        console.debug(
          '[main/reticulum-sidecar-path] catch:',
          sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
        );
      }
      settle(() => {
        reject(
          new Error(
            `RETICULUM_CARGO_BUILD_TIMEOUT: cargo build exceeded ${RETICULUM_SIDECAR_CARGO_BUILD_TIMEOUT_MS}ms`,
          ),
        );
      });
    }, RETICULUM_SIDECAR_CARGO_BUILD_TIMEOUT_MS);
    proc.stdout?.on('data', (chunk: Buffer) => {
      console.debug('[ReticulumSidecar] cargo:', sanitizeLogMessage(chunk.toString('utf8').trim()));
    });
    proc.stderr?.on('data', (chunk: Buffer) => {
      const line = chunk.toString('utf8');
      stderr += line;
      console.debug('[ReticulumSidecar] cargo:', sanitizeLogMessage(line.trim()));
    });
    proc.on('error', (err: NodeJS.ErrnoException) => {
      settle(() => {
        if (err.code === 'ENOENT') {
          reject(
            new Error(
              'RETICULUM_CARGO_MISSING: Rust toolchain (cargo) not found. Install from https://rustup.rs then run `pnpm run reticulum:sidecar:build`.',
            ),
          );
          return;
        }
        reject(err);
      });
    });
    proc.on('exit', (code) => {
      settle(() => {
        if (code === 0) {
          resolve();
          return;
        }
        reject(new Error(formatReticulumCargoBuildError(code, stderr)));
      });
    });
  });
}

/** @internal Exported for unit tests (timeout / hang termination). */
export const runCargoBuildForTests = runCargoBuild;

/** Newest mtime among Cargo.toml and reticulum-sidecar/src Rust sources. */
export async function newestReticulumSidecarSourceMtimeMs(projectDir: string): Promise<number> {
  let newest = 0;
  const cargoToml = joinUnderRoot(projectDir, 'Cargo.toml');
  try {
    const cargoStat = await fs.promises.stat(cargoToml);
    newest = Math.max(newest, cargoStat.mtimeMs);
  } catch (e: unknown) {
    if (fsErrnoCode(e) !== 'ENOENT') {
      console.debug(
        '[main/reticulum-sidecar-path] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
  }
  const srcDir = joinUnderRoot(projectDir, 'src');
  try {
    await fs.promises.access(srcDir);
  } catch {
    // catch-no-log-ok optional src directory during unit/fixture probes
    return newest;
  }

  const walk = async (dir: string): Promise<void> => {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    await Promise.all(
      entries.map(async (entry) => {
        const full = joinUnderRoot(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else if (entry.name.endsWith('.rs')) {
          const st = await fs.promises.stat(full);
          newest = Math.max(newest, st.mtimeMs);
        }
      }),
    );
  };
  await walk(srcDir);
  return newest;
}

/** True when Rust sources are newer than the built sidecar binary. */
export async function sidecarBinaryIsStale(
  binaryPath: string,
  projectDir: string,
): Promise<boolean> {
  let binaryMtime: number;
  try {
    binaryMtime = (await fs.promises.stat(binaryPath)).mtimeMs;
  } catch (e: unknown) {
    if (fsErrnoCode(e) !== 'ENOENT') {
      console.debug(
        '[main/reticulum-sidecar-path] catch:',
        sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
      );
    }
    return true;
  }
  return (await newestReticulumSidecarSourceMtimeMs(projectDir)) > binaryMtime;
}

export type DevSidecarEnsureAction = 'await-build' | 'noop';

/**
 * Decide whether connect must wait on cargo or can skip.
 * Dev connect always runs the current tree: missing, featureless, or mtime-stale
 * binaries block until `cargo build` finishes (no stale-binary background start).
 */
export function resolveDevSidecarEnsureAction(opts: {
  missing: boolean;
  stale: boolean;
  lacksRnsStack: boolean;
  lacksRnsBle: boolean;
}): DevSidecarEnsureAction {
  if (opts.missing || opts.stale || opts.lacksRnsStack || opts.lacksRnsBle) return 'await-build';
  return 'noop';
}

async function runDevSidecarCargoBuild(projectDir: string, reason: string): Promise<void> {
  if (!devBuildInFlight) {
    console.debug(`[ReticulumSidecar] ${reason}; running cargo build…`);
    devBuildInFlight = Promise.resolve()
      .then(() => ensureRsReticulumPatches(projectDir))
      .then(() => runCargoBuild(projectDir))
      .finally(() => {
        devBuildInFlight = null;
      });
  }
  await devBuildInFlight;
}

export interface EnsureDevSidecarBinaryOpts {
  /**
   * Override project discovery (tests).
   * Pass `null` to skip discovery (Flatpak / no Rust tree).
   * Omit or pass `undefined` to run `findReticulumSidecarProjectDir()`.
   */
  projectDir?: string | null;
  /** Replace cargo build runner (tests). */
  runBuild?: (projectDir: string, reason: string) => Promise<void>;
}

function fsErrnoCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object' || !('code' in err)) return undefined;
  const code = err.code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * No Rust tree: use a bundled binary if it is a regular executable file.
 * Missing path → PROJECT_MISSING; present but not executable → NOT_EXECUTABLE;
 * other filesystem errors propagate.
 */
async function assertBundledSidecarBinary(binaryPath: string): Promise<void> {
  let st: fs.Stats;
  try {
    st = await fs.promises.stat(binaryPath);
  } catch (err) {
    if (fsErrnoCode(err) === 'ENOENT') {
      throw new Error(
        'RETICULUM_SIDECAR_PROJECT_MISSING: reticulum-sidecar/ not found. Run `pnpm run reticulum:sidecar:build` from the mesh-client repo root.',
      );
    }
    throw err;
  }
  if (!st.isFile()) {
    throw new Error(
      `RETICULUM_SIDECAR_BINARY_NOT_EXECUTABLE: expected a regular file at ${binaryPath}`,
    );
  }
  // OS-specific: Windows does not use Unix execute bits the same way.
  if (process.platform === 'win32') return;
  try {
    await fs.promises.access(binaryPath, fs.constants.X_OK);
  } catch (err) {
    if (fsErrnoCode(err) === 'EACCES') {
      throw new Error(
        `RETICULUM_SIDECAR_BINARY_NOT_EXECUTABLE: ${binaryPath} exists but is not executable (fix packaging permissions or chmod 755)`,
      );
    }
    throw err;
  }
}

/** @internal Sibling-bundle implementation invoked by `ensureDevSidecarBinary` when unpackaged. */
export async function ensureDevSidecarBinaryImpl(
  binaryPath: string,
  opts: EnsureDevSidecarBinaryOpts | undefined,
  findProjectDir: () => string | null,
): Promise<void> {
  // Only explicit null skips discovery; undefined / omitted still discover.
  const projectDir = opts?.projectDir === null ? null : (opts?.projectDir ?? findProjectDir());
  if (!projectDir) {
    await assertBundledSidecarBinary(binaryPath);
    return;
  }

  let missing = false;
  try {
    await fs.promises.access(binaryPath);
  } catch {
    // catch-no-log-ok missing debug binary is the normal pre-build state
    missing = true;
  }
  const hasFullWorkspace = !missing && hasRsstackWorkspace(projectDir);
  const [stale, features] = missing
    ? [false, { lacksRnsStack: false, lacksRnsBle: false }]
    : await Promise.all([
        sidecarBinaryIsStale(binaryPath, projectDir),
        hasFullWorkspace
          ? inspectSidecarBinaryFeatures(binaryPath)
          : Promise.resolve({ lacksRnsStack: false, lacksRnsBle: false }),
      ]);
  const { lacksRnsStack, lacksRnsBle } = features;
  const action = resolveDevSidecarEnsureAction({ missing, stale, lacksRnsStack, lacksRnsBle });

  if (action === 'noop') {
    return;
  }

  const reason = missing
    ? 'debug binary missing'
    : lacksRnsStack
      ? 'debug binary is stub-only; rebuilding with rns-stack for live peers'
      : lacksRnsBle
        ? 'debug binary lacks rns-ble; rebuilding with BLE interface support'
        : 'sidecar sources newer than binary';
  const runBuild = opts?.runBuild ?? runDevSidecarCargoBuild;
  await runBuild(projectDir, reason);

  try {
    await fs.promises.access(binaryPath);
  } catch {
    // catch-no-log-ok rethrown as actionable error immediately below
    throw new Error(
      `RETICULUM_SIDECAR_BINARY_MISSING: expected ${binaryPath} after cargo build. Run \`pnpm run reticulum:sidecar:build\` manually.`,
    );
  }
}
