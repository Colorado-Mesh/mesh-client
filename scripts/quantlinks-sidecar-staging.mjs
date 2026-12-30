/**
 * Path helpers for per-arch quantlinks sidecar staging during electron-builder packaging.
 */
import { joinUnderRoot } from './lib/path-under-root.mjs';
import {
  PLATFORM_TARGETS,
  archKeyFromElectronBuilder,
  parseElectronPlatform,
} from './reticulum-sidecar-staging.mjs';

const SIDECAR_BINARY_BASENAME = 'mesh-client-quantlinks';
/** Debug quantlinks sidecars are smaller than the Reticulum binary; still reject empty stubs. */
export const MIN_QUANTLINKS_SIDECAR_BYTES = 64 * 1024;

export { parseElectronPlatform, PLATFORM_TARGETS };

/** @param {'win32' | 'linux' | 'darwin'} platform */
export function quantlinksSidecarBinaryFileName(platform) {
  return platform === 'win32' ? `${SIDECAR_BINARY_BASENAME}.exe` : SIDECAR_BINARY_BASENAME;
}

/**
 * @param {string} projectRoot
 * @param {'win32' | 'linux' | 'darwin'} platform
 * @param {'x64' | 'arm64'} archKey
 */
export function stagedQuantlinksSidecarPath(projectRoot, platform, archKey) {
  return joinUnderRoot(
    projectRoot,
    'resources',
    'quantlinks-sidecar',
    'staged',
    `${platform}-${archKey}`,
    quantlinksSidecarBinaryFileName(platform),
  );
}

/**
 * @param {string} projectRoot
 * @param {'win32' | 'linux' | 'darwin'} platform
 * @param {number} arch
 */
export function resolveStagedQuantlinksSidecarPathForPackContext(projectRoot, platform, arch) {
  return stagedQuantlinksSidecarPath(projectRoot, platform, archKeyFromElectronBuilder(arch));
}

/**
 * Pack-time destination copied into extraResources before electron-builder packs.
 * @param {string} projectRoot
 * @param {'win32' | 'linux' | 'darwin'} platform
 */
export function packQuantlinksSidecarResourcePath(projectRoot, platform) {
  return joinUnderRoot(
    projectRoot,
    'resources',
    'quantlinks-sidecar',
    quantlinksSidecarBinaryFileName(platform),
  );
}
