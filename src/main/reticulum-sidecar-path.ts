import { app } from 'electron';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

import { joinUnderRoot } from '../shared/pathUnderRoot';
import { sanitizeLogMessage } from './log-service';
import type {
  ensureDevSidecarBinaryImpl,
  EnsureDevSidecarBinaryOpts,
} from './reticulum-sidecar-dev-ensure';

export {
  type DevSidecarEnsureAction,
  type EnsureDevSidecarBinaryOpts,
  ensureRsReticulumPatches,
  ensureRsReticulumPatchesScriptPath,
  formatReticulumCargoBuildError,
  hasRsstackWorkspace,
  newestReticulumSidecarSourceMtimeMs,
  resetSidecarBinaryFeatureCacheForTests,
  resolveDevSidecarEnsureAction,
  RETICULUM_SIDECAR_CARGO_BUILD_TIMEOUT_MS,
  reticulumCargoStderrMissingPacketTap,
  reticulumSidecarRepoRoot,
  runCargoBuildForTests,
  sidecarBinaryIsStale,
  sidecarBinaryLacksRnsBle,
  sidecarBinaryLacksRnsStack,
  sidecarCargoBuildArgs,
} from './reticulum-sidecar-dev-ensure';

export function sidecarBinaryName(): string {
  return process.platform === 'win32' ? 'mesh-client-reticulum.exe' : 'mesh-client-reticulum';
}

/** Locate `reticulum-sidecar/Cargo.toml` from dev / packaged search roots. */
export function findReticulumSidecarProjectDir(extraRoots: string[] = []): string | null {
  const searchRoots = new Set<string>(extraRoots);
  try {
    searchRoots.add(app.getAppPath());
  } catch (e: unknown) {
    console.debug(
      '[main/reticulum-sidecar-path] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }
  searchRoots.add(process.cwd());
  searchRoots.add(path.resolve(__dirname, '../..'));
  searchRoots.add(path.resolve(__dirname, '../../..'));

  for (const root of searchRoots) {
    const projectDir = joinUnderRoot(root, 'reticulum-sidecar');
    if (fs.existsSync(joinUnderRoot(projectDir, 'Cargo.toml'))) {
      return projectDir;
    }
  }
  return null;
}

export function resolveSidecarBinaryPath(extraRoots: string[] = []): string {
  const name = sidecarBinaryName();

  if (process.resourcesPath) {
    const bundled = joinUnderRoot(process.resourcesPath, 'reticulum-sidecar', name);
    if (fs.existsSync(bundled)) return bundled;
  }

  try {
    const appBundled = joinUnderRoot(app.getAppPath(), 'resources', 'reticulum-sidecar', name);
    if (fs.existsSync(appBundled)) return appBundled;
  } catch (e: unknown) {
    console.debug(
      '[main/reticulum-sidecar-path] catch:',
      sanitizeLogMessage(e instanceof Error ? e.message : String(e)),
    );
  }

  const projectDir = findReticulumSidecarProjectDir(extraRoots);
  if (projectDir) {
    for (const profile of ['debug', 'release'] as const) {
      const candidate = joinUnderRoot(projectDir, 'target', profile, name);
      if (fs.existsSync(candidate)) return candidate;
    }
    return joinUnderRoot(projectDir, 'target', 'debug', name);
  }

  return joinUnderRoot(app.getAppPath(), 'reticulum-sidecar', 'target', 'debug', name);
}

/** Dev-only: compile the sidecar when the debug binary is missing or unusable. */
export async function ensureDevSidecarBinary(
  binaryPath: string,
  opts?: EnsureDevSidecarBinaryOpts,
): Promise<void> {
  if (app.isPackaged) return;
  const mod = (
    process.env.VITEST
      ? await import('./reticulum-sidecar-dev-ensure')
      : await import(pathToFileURL(path.join(__dirname, 'reticulum-sidecar-dev-ensure.js')).href)
  ) as { ensureDevSidecarBinaryImpl: typeof ensureDevSidecarBinaryImpl };
  await mod.ensureDevSidecarBinaryImpl(binaryPath, opts, () => findReticulumSidecarProjectDir());
}
