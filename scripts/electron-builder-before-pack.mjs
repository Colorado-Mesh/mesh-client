/**
 * electron-builder beforePack hook — copy the staged per-arch Reticulum sidecar into
 * resources/reticulum-sidecar/ so extraResources bundles the correct binary.
 * Also attaches SCHEMA-UPGRADE.txt when CI wrote a schema-bump notice.
 */
import { copyFileSync, cpSync, rmSync, existsSync, mkdirSync, statSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { joinUnderRoot, resolveUnderRoot } from './lib/path-under-root.mjs';
import {
  MIN_SIDECAR_BYTES,
  packSidecarResourcePath,
  resolveStagedSidecarPathForPackContext,
} from './reticulum-sidecar-staging.mjs';
import {
  MIN_QUANTLINKS_SIDECAR_BYTES,
  packQuantlinksSidecarResourcePath,
  resolveStagedQuantlinksSidecarPathForPackContext,
} from './quantlinks-sidecar-staging.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const SCHEMA_UPGRADE_TXT = joinUnderRoot(projectRoot, 'resources', 'SCHEMA-UPGRADE.txt');

/** Stage only usable helpers, clearing any previous platform's files first. */
export function stageOptionalAiHelper(root, platform) {
  const active = resolveUnderRoot(root, 'resources/ai-helper/active');
  rmSync(active, { recursive: true, force: true });
  mkdirSync(active, { recursive: true });
  // OS-specific: Windows NSIS has no package identity/systemAIModels entitlement.
  if (platform !== 'darwin') return;
  const staged = resolveUnderRoot(root, 'resources/ai-helper/staged/darwin');
  if (!existsSync(joinUnderRoot(staged, 'mesh-ai'))) {
    console.warn(
      '[beforePack] Optional OS AI helper missing; Apple Intelligence will be unavailable.',
    );
    return;
  }
  if (!existsSync(joinUnderRoot(staged, 'mesh-ai-mlx'))) {
    console.warn(
      '[beforePack] Optional MLX helper missing; Apple Silicon MLX Catch up will be unavailable.',
    );
  } else if (!existsSync(joinUnderRoot(staged, 'mlx-swift_Cmlx.bundle'))) {
    console.warn(
      '[beforePack] mesh-ai-mlx staged without mlx-swift_Cmlx.bundle; Metal Catch up will fail to load default.metallib.',
    );
  }
  cpSync(staged, active, { recursive: true });
}

/**
 * @param {import('app-builder-lib').BeforePackContext} context
 */
export default async function beforePack(context) {
  const platform = context.electronPlatformName;
  if (platform !== 'win32' && platform !== 'linux' && platform !== 'darwin') {
    throw new Error(`[beforePack] Unsupported electronPlatformName: ${platform}`);
  }

  stageOptionalAiHelper(projectRoot, platform);

  const stagedPath = resolveStagedSidecarPathForPackContext(projectRoot, platform, context.arch);
  if (!existsSync(stagedPath)) {
    throw new Error(
      `[beforePack] Staged Reticulum sidecar missing for ${platform} arch ${context.arch}: ${stagedPath}. Run node scripts/build-reticulum-sidecar-release.mjs --platform ${platform} before dist.`,
    );
  }

  const size = statSync(stagedPath).size;
  if (size < MIN_SIDECAR_BYTES) {
    throw new Error(
      `[beforePack] Staged Reticulum sidecar too small (${size} bytes): ${stagedPath}`,
    );
  }

  const destPath = packSidecarResourcePath(projectRoot, platform);
  mkdirSync(path.dirname(destPath), { recursive: true });
  copyFileSync(stagedPath, destPath);
  console.debug(`[beforePack] Reticulum sidecar: ${stagedPath} → ${destPath}`);

  const quantlinksStaged = resolveStagedQuantlinksSidecarPathForPackContext(
    projectRoot,
    platform,
    context.arch,
  );
  if (!existsSync(quantlinksStaged)) {
    throw new Error(
      `[beforePack] Staged quantlinks sidecar missing for ${platform} arch ${context.arch}: ${quantlinksStaged}. Run node scripts/build-quantlinks-sidecar-release.mjs --platform ${platform} --arch <arch> before dist.`,
    );
  }
  const quantlinksSize = statSync(quantlinksStaged).size;
  if (quantlinksSize < MIN_QUANTLINKS_SIDECAR_BYTES) {
    throw new Error(
      `[beforePack] Staged quantlinks sidecar too small (${quantlinksSize} bytes): ${quantlinksStaged}`,
    );
  }
  const quantlinksDest = packQuantlinksSidecarResourcePath(projectRoot, platform);
  mkdirSync(path.dirname(quantlinksDest), { recursive: true });
  copyFileSync(quantlinksStaged, quantlinksDest);
  console.debug(`[beforePack] quantlinks sidecar: ${quantlinksStaged} → ${quantlinksDest}`);

  if (existsSync(SCHEMA_UPGRADE_TXT)) {
    const config = context.packager.config;
    const existing = config.extraResources;
    /** @type {Array<string | { from: string, to?: string, filter?: string[] }>} */
    const list = Array.isArray(existing) ? [...existing] : existing ? [existing] : [];
    const already = list.some(
      (entry) =>
        typeof entry === 'object' &&
        entry != null &&
        'from' in entry &&
        String(entry.from).includes('SCHEMA-UPGRADE.txt'),
    );
    if (!already) {
      list.push({
        from: SCHEMA_UPGRADE_TXT,
        to: 'SCHEMA-UPGRADE.txt',
      });
      config.extraResources = list;
      console.debug('[beforePack] Bundling SCHEMA-UPGRADE.txt notice');
    }
  }
}
