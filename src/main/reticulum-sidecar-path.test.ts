import { app } from 'electron';
import { EventEmitter } from 'events';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: {
    getAppPath: vi.fn(() => '/virtual/app'),
    isPackaged: false,
    getPath: () => '/tmp/mesh-client-test',
  },
}));

vi.mock('./log-service', () => ({
  sanitizeLogMessage: (s: string) => s,
}));

const spawnMock = vi.fn();

vi.mock('child_process', () => ({
  spawn: (...args: unknown[]) => spawnMock(...args),
}));

import {
  ensureDevSidecarBinary,
  ensureRsReticulumPatches,
  findReticulumSidecarProjectDir,
  formatReticulumCargoBuildError,
  hasRsstackWorkspace,
  newestReticulumSidecarSourceMtimeMs,
  resetSidecarBinaryFeatureCacheForTests,
  resolveSidecarBinaryPath,
  RETICULUM_SIDECAR_CARGO_BUILD_TIMEOUT_MS,
  reticulumCargoStderrMissingPacketTap,
  runCargoBuildForTests,
  sidecarBinaryIsStale,
  sidecarBinaryLacksRnsBle,
  sidecarBinaryLacksRnsStack,
  sidecarBinaryName,
  sidecarCargoBuildArgs,
} from './reticulum-sidecar-path';

describe('reticulum-sidecar-path', () => {
  let tmpDir: string;

  afterEach(() => {
    spawnMock.mockReset();
    resetSidecarBinaryFeatureCacheForTests();
    vi.restoreAllMocks();
    vi.mocked(app.getAppPath).mockReturnValue('/virtual/app');
    vi.useRealTimers();
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      tmpDir = '';
    }
  });

  it('findReticulumSidecarProjectDir locates Cargo.toml under extra roots', () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-reticulum-'));
    const projectDir = path.join(tmpDir, 'reticulum-sidecar');
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'Cargo.toml'), '[package]\nname = "test"\n');

    expect(findReticulumSidecarProjectDir([tmpDir])).toBe(projectDir);
  });

  it('resolveSidecarBinaryPath prefers debug build under project dir', () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-reticulum-'));
    const projectDir = path.join(tmpDir, 'reticulum-sidecar');
    const binary = path.join(projectDir, 'target', 'debug', sidecarBinaryName());
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'Cargo.toml'), '[package]\nname = "test"\n');
    fs.writeFileSync(binary, '');

    expect(resolveSidecarBinaryPath([tmpDir])).toBe(binary);
  });

  it('resolveSidecarBinaryPath prefers resources/reticulum-sidecar under app path (Flatpak)', () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-reticulum-flatpak-'));
    const appRoot = path.join(tmpDir, 'lib', 'mesh-client');
    const bundled = path.join(appRoot, 'resources', 'reticulum-sidecar', sidecarBinaryName());
    fs.mkdirSync(path.dirname(bundled), { recursive: true });
    fs.writeFileSync(bundled, 'flatpak-sidecar');

    vi.mocked(app.getAppPath).mockReturnValue(appRoot);
    expect(resolveSidecarBinaryPath()).toBe(bundled);
  });

  it('sidecarBinaryIsStale returns true when Rust source is newer than binary', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-reticulum-stale-'));
    const projectDir = path.join(tmpDir, 'reticulum-sidecar');
    const srcDir = path.join(projectDir, 'src');
    const binary = path.join(projectDir, 'target', 'debug', sidecarBinaryName());
    fs.mkdirSync(srcDir, { recursive: true });
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'Cargo.toml'), '[package]\nname = "test"\n');
    fs.writeFileSync(binary, '');
    fs.writeFileSync(path.join(srcDir, 'main.rs'), 'fn main() {}');

    const past = Date.now() - 60_000;
    fs.utimesSync(binary, past / 1000, past / 1000);
    const future = Date.now() + 60_000;
    fs.utimesSync(path.join(srcDir, 'main.rs'), future / 1000, future / 1000);

    await expect(sidecarBinaryIsStale(binary, projectDir)).resolves.toBe(true);
    await expect(newestReticulumSidecarSourceMtimeMs(projectDir)).resolves.toBeGreaterThan(
      fs.statSync(binary).mtimeMs,
    );
  });

  it('sidecarCargoBuildArgs uses rns-stack when the repo-local .rsstack exists', () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-reticulum-rsstack-'));
    const meshRoot = path.join(tmpDir, 'mesh-client');
    const projectDir = path.join(meshRoot, 'reticulum-sidecar');
    const stackRoot = path.join(meshRoot, '.rsstack');
    fs.mkdirSync(path.join(stackRoot, 'rsReticulum', 'crates', 'rns-runtime'), { recursive: true });
    fs.mkdirSync(path.join(stackRoot, 'rsLXMF', 'crates', 'lxmf-core'), { recursive: true });
    fs.writeFileSync(
      path.join(stackRoot, 'rsReticulum/crates/rns-runtime/Cargo.toml'),
      '[package]\n',
    );
    fs.writeFileSync(path.join(stackRoot, 'rsLXMF/crates/lxmf-core/Cargo.toml'), '[package]\n');
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'Cargo.toml'), '[package]\nname = "test"\n');

    expect(hasRsstackWorkspace(projectDir)).toBe(true);
    expect(sidecarCargoBuildArgs(projectDir)).toEqual([
      'build',
      '--features',
      'rns-stack,rns-ble,rns-rnode-tcp',
    ]);
  });

  it('hasRsstackWorkspace is false without repo-local .rsstack', () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-reticulum-nostack-'));
    const projectDir = path.join(tmpDir, 'mesh-client', 'reticulum-sidecar');
    fs.mkdirSync(projectDir, { recursive: true });
    expect(hasRsstackWorkspace(projectDir)).toBe(false);
    expect(sidecarCargoBuildArgs(projectDir)).toEqual(['build']);
  });

  it('ensureRsReticulumPatches runs the patch script asynchronously through bash (works without +x and on Windows)', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-reticulum-patches-'));
    const meshRoot = path.join(tmpDir, 'mesh-client');
    const projectDir = path.join(meshRoot, 'reticulum-sidecar');
    const stackRoot = path.join(meshRoot, '.rsstack');
    fs.mkdirSync(path.join(stackRoot, 'rsReticulum', 'crates', 'rns-runtime'), { recursive: true });
    fs.mkdirSync(path.join(stackRoot, 'rsLXMF', 'crates', 'lxmf-core'), { recursive: true });
    fs.writeFileSync(path.join(stackRoot, 'rsReticulum/crates/rns-runtime/Cargo.toml'), '');
    fs.writeFileSync(path.join(stackRoot, 'rsLXMF/crates/lxmf-core/Cargo.toml'), '');
    fs.mkdirSync(projectDir, { recursive: true });
    const scriptPath = path.join(meshRoot, 'scripts', 'ensure-rsReticulum-patches.sh');
    fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
    // Deliberately not executable: the old direct spawn needed +x.
    fs.writeFileSync(scriptPath, 'exit 0\n', { mode: 0o644 });

    spawnMock.mockImplementationOnce(() => {
      const proc = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter;
        stderr: EventEmitter;
      };
      proc.stdout = new EventEmitter();
      proc.stderr = new EventEmitter();
      setImmediate(() => {
        proc.emit('exit', 0);
      });
      return proc;
    });

    await ensureRsReticulumPatches(projectDir);

    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(spawnMock.mock.calls[0]?.[0]).toBe('bash');
    expect(spawnMock.mock.calls[0]?.[1]).toEqual([path.resolve(scriptPath)]);
  });

  it('ensureRsReticulumPatches prefixes spawn errors and keeps the original as cause', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-reticulum-patches-err-'));
    const meshRoot = path.join(tmpDir, 'mesh-client');
    const projectDir = path.join(meshRoot, 'reticulum-sidecar');
    const stackRoot = path.join(meshRoot, '.rsstack');
    fs.mkdirSync(path.join(stackRoot, 'rsReticulum', 'crates', 'rns-runtime'), { recursive: true });
    fs.mkdirSync(path.join(stackRoot, 'rsLXMF', 'crates', 'lxmf-core'), { recursive: true });
    fs.writeFileSync(path.join(stackRoot, 'rsReticulum/crates/rns-runtime/Cargo.toml'), '');
    fs.writeFileSync(path.join(stackRoot, 'rsLXMF/crates/lxmf-core/Cargo.toml'), '');
    fs.mkdirSync(projectDir, { recursive: true });
    const scriptPath = path.join(meshRoot, 'scripts', 'ensure-rsReticulum-patches.sh');
    fs.mkdirSync(path.dirname(scriptPath), { recursive: true });
    fs.writeFileSync(scriptPath, 'exit 0\n');

    const spawnErr = Object.assign(new Error('spawn bash ENOENT'), { code: 'ENOENT' });
    spawnMock.mockImplementationOnce(() => {
      const proc = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter;
        stderr: EventEmitter;
      };
      proc.stdout = new EventEmitter();
      proc.stderr = new EventEmitter();
      setImmediate(() => {
        proc.emit('error', spawnErr);
      });
      return proc;
    });

    const err = await ensureRsReticulumPatches(projectDir).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('RETICULUM_RNS_PATCH_APPLY_FAILED: spawn bash ENOENT');
    expect((err as Error).cause).toBe(spawnErr);
  });

  it('sidecarBinaryLacksRnsBle detects sidecars built without rns-ble', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-reticulum-ble-'));
    const binary = path.join(tmpDir, sidecarBinaryName());
    fs.writeFileSync(binary, 'rns-ble feature not enabled in this build');
    await expect(sidecarBinaryLacksRnsBle(binary)).resolves.toBe(true);
    fs.writeFileSync(binary, 'ble_peer runtime linked');
    await expect(sidecarBinaryLacksRnsBle(binary)).resolves.toBe(false);
  });

  it('sidecarBinaryLacksRnsStack detects stub-only binaries and memoizes unchanged stat', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-reticulum-stub-'));
    const binary = path.join(tmpDir, sidecarBinaryName());
    fs.writeFileSync(binary, 'stub-sidecar-no-network-stack');
    await expect(sidecarBinaryLacksRnsStack(binary)).resolves.toBe(true);

    fs.writeFileSync(binary, 'stub-sidecar-with-rns_runtime-linked');
    const createReadStreamSpy = vi.spyOn(fs, 'createReadStream');
    await expect(sidecarBinaryLacksRnsStack(binary)).resolves.toBe(false);
    await expect(sidecarBinaryLacksRnsBle(binary)).resolves.toBe(false);
    expect(createReadStreamSpy).toHaveBeenCalledTimes(1);
  });

  it('reticulumCargoStderrMissingPacketTap detects register_packet_tap build failures', () => {
    expect(
      reticulumCargoStderrMissingPacketTap(
        'error[E0599]: method `register_packet_tap` not found in `ReticulumHandle`',
      ),
    ).toBe(true);
    expect(reticulumCargoStderrMissingPacketTap('error: could not compile')).toBe(false);
  });

  it('formatReticulumCargoBuildError maps packet-tap stderr to RETICULUM_RNS_PATCH_MISSING', () => {
    const msg = formatReticulumCargoBuildError(
      101,
      'error[E0432]: unresolved import `PacketTapEvent`',
    );
    expect(msg).toContain('RETICULUM_RNS_PATCH_MISSING');
    expect(msg).toContain('pnpm run reticulum:sidecar:build');
  });

  it('resolveDevSidecarEnsureAction awaits mtime-stale full builds in dev', async () => {
    const { resolveDevSidecarEnsureAction } = await import('./reticulum-sidecar-path');
    expect(
      resolveDevSidecarEnsureAction({
        missing: false,
        stale: true,
        lacksRnsStack: false,
        lacksRnsBle: false,
      }),
    ).toBe('await-build');
    expect(
      resolveDevSidecarEnsureAction({
        missing: true,
        stale: false,
        lacksRnsStack: false,
        lacksRnsBle: false,
      }),
    ).toBe('await-build');
    expect(
      resolveDevSidecarEnsureAction({
        missing: false,
        stale: false,
        lacksRnsStack: false,
        lacksRnsBle: false,
      }),
    ).toBe('noop');
  });

  it('ensureDevSidecarBinary stays pending until injected build resolves', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-reticulum-ensure-'));
    const projectDir = path.join(tmpDir, 'reticulum-sidecar');
    const binary = path.join(projectDir, 'target', 'debug', sidecarBinaryName());
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'Cargo.toml'), '[package]\nname = "test"\n');

    let releaseBuild!: () => void;
    const heldBuild = new Promise<void>((resolve) => {
      releaseBuild = resolve;
    });
    let buildStarted = false;
    const ensurePromise = ensureDevSidecarBinary(binary, {
      projectDir,
      runBuild: async () => {
        buildStarted = true;
        await heldBuild;
        fs.writeFileSync(binary, 'built');
      },
    });

    await vi.waitFor(() => {
      expect(buildStarted).toBe(true);
    });
    const pending = await Promise.race([
      ensurePromise.then(() => 'done' as const),
      new Promise<'pending'>((resolve) =>
        setTimeout(() => {
          resolve('pending');
        }, 30),
      ),
    ]);
    expect(pending).toBe('pending');

    releaseBuild();
    await ensurePromise;
    expect(fs.existsSync(binary)).toBe(true);
  });

  it('ensureDevSidecarBinary noops when unpackaged binary exists without Cargo.toml (Flatpak)', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-reticulum-flatpak-ensure-'));
    const binary = path.join(tmpDir, 'resources', 'reticulum-sidecar', sidecarBinaryName());
    fs.mkdirSync(path.dirname(binary), { recursive: true });
    fs.writeFileSync(binary, 'bundled');
    if (process.platform !== 'win32') {
      fs.chmodSync(binary, 0o755);
    }

    const runBuild = vi.fn((): Promise<void> => Promise.reject(new Error('should not build')));
    await expect(
      ensureDevSidecarBinary(binary, { projectDir: null, runBuild }),
    ).resolves.toBeUndefined();
    expect(runBuild).not.toHaveBeenCalled();
  });

  it('ensureDevSidecarBinary throws PROJECT_MISSING when unpackaged and binary absent', async () => {
    const missing = path.join(os.tmpdir(), 'mesh-reticulum-missing-binary-does-not-exist');
    await expect(ensureDevSidecarBinary(missing, { projectDir: null })).rejects.toThrow(
      /RETICULUM_SIDECAR_PROJECT_MISSING/,
    );
  });

  it.skipIf(process.platform === 'win32')(
    'ensureDevSidecarBinary throws NOT_EXECUTABLE when bundled binary lacks +x',
    async () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-reticulum-nox-'));
      const binary = path.join(tmpDir, 'resources', 'reticulum-sidecar', sidecarBinaryName());
      fs.mkdirSync(path.dirname(binary), { recursive: true });
      fs.writeFileSync(binary, 'bundled');
      fs.chmodSync(binary, 0o644);

      await expect(ensureDevSidecarBinary(binary, { projectDir: null })).rejects.toThrow(
        /RETICULUM_SIDECAR_BINARY_NOT_EXECUTABLE/,
      );
    },
  );

  it('ensureDevSidecarBinary with projectDir undefined still discovers and can build', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-reticulum-discover-'));
    const binary = path.join(tmpDir, 'target-out', sidecarBinaryName());
    fs.mkdirSync(path.dirname(binary), { recursive: true });

    const runBuild = vi.fn((): Promise<void> => {
      fs.writeFileSync(binary, 'built');
      if (process.platform !== 'win32') {
        fs.chmodSync(binary, 0o755);
      }
      return Promise.resolve();
    });
    // Explicit undefined must not skip discovery (repo-local Cargo.toml is findable).
    await ensureDevSidecarBinary(binary, { projectDir: undefined, runBuild });
    expect(runBuild).toHaveBeenCalledOnce();
    expect(fs.existsSync(binary)).toBe(true);
  });

  it('runCargoBuild terminates hung cargo and propagates timeout', async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-reticulum-cargo-timeout-'));
    const projectDir = path.join(tmpDir, 'reticulum-sidecar');
    fs.mkdirSync(projectDir, { recursive: true });
    fs.writeFileSync(path.join(projectDir, 'Cargo.toml'), '[package]\nname = "test"\n');

    vi.useFakeTimers();
    const proc = new EventEmitter() as EventEmitter & {
      kill: ReturnType<typeof vi.fn>;
      stdout: EventEmitter;
      stderr: EventEmitter;
    };
    proc.kill = vi.fn();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    spawnMock.mockReturnValue(proc);

    const buildPromise = runCargoBuildForTests(projectDir);
    await Promise.resolve();
    expect(spawnMock).toHaveBeenCalled();

    const expectation = expect(buildPromise).rejects.toThrow(/RETICULUM_CARGO_BUILD_TIMEOUT/);
    await vi.advanceTimersByTimeAsync(RETICULUM_SIDECAR_CARGO_BUILD_TIMEOUT_MS);
    await expectation;
    expect(proc.kill).toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('formatReticulumCargoBuildError keeps generic RETICULUM_CARGO_BUILD_FAILED for other errors', () => {
    const msg = formatReticulumCargoBuildError(101, 'error: linker command failed');
    expect(msg).toContain('RETICULUM_CARGO_BUILD_FAILED');
    expect(msg).not.toContain('RETICULUM_RNS_PATCH_MISSING');
  });
});
