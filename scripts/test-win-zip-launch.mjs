#!/usr/bin/env node
/**
 * CI smoke test: extract the no-install Windows zip and boot Mesh-client.exe from it.
 *
 * Failure point: the extracted copy can be incomplete or fail to start.
 * Fallback: exit non-zero and leave diagnostics in the directory CI already uploads
 * for Windows launch failures (`$RUNNER_TEMP/mesh-client-win-${arch}-launch-diagnostics`).
 *
 * Usage: node scripts/test-win-zip-launch.mjs --arch x64|arm64
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { joinUnderRoot } from './lib/path-under-root.mjs';
import {
  baseLaunchArgs,
  launchAndAssert,
  LOG_FILENAME,
  rmTempDirBestEffort,
  tailText,
} from './packaged-launch-smoke.mjs';
import { findWinZip } from './rename-win-zip-artifacts.mjs';
import { extractAndVerifyWinZip } from './win-zip-payload.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LABEL = 'test-win-zip-launch';

/** @param {string[]} args @returns {'x64' | 'arm64'} */
export function parseWinZipLaunchArgs(args) {
  const arch = args.length === 2 && args[0] === '--arch' ? args[1] : undefined;
  if (arch !== 'x64' && arch !== 'arm64') {
    throw new Error(`Usage: node scripts/${LABEL}.mjs --arch x64|arm64`);
  }
  return arch;
}

/** @param {string} arch @param {string} userDataDir @param {string} message */
function writeLaunchDiagnostics(arch, userDataDir, message) {
  const name = `mesh-client-win-${arch}-launch-diagnostics`;
  const outDir = process.env.RUNNER_TEMP
    ? joinUnderRoot(process.env.RUNNER_TEMP, name)
    : mkdtempSync(joinUnderRoot(tmpdir(), `${name}-`));
  mkdirSync(outDir, { recursive: true });
  writeFileSync(joinUnderRoot(outDir, 'zip-launch-error.txt'), message, 'utf-8');
  try {
    const log = readFileSync(joinUnderRoot(userDataDir, LOG_FILENAME), 'utf-8');
    writeFileSync(joinUnderRoot(outDir, `zip-${LOG_FILENAME}`), tailText(log, 64 * 1024), 'utf-8');
  } catch (e) {
    console.debug(`[${LABEL}] no launch log saved: ${e instanceof Error ? e.message : String(e)}`);
  }
  console.error(`[${LABEL}] diagnostics written to ${outDir}`);
}

/** @param {'x64' | 'arm64'} arch */
async function main(arch) {
  if (process.platform !== 'win32') {
    console.debug(`[${LABEL}] Skipping on non-Windows host`);
    return;
  }
  const { version } = JSON.parse(readFileSync(joinUnderRoot(ROOT, 'package.json'), 'utf-8'));
  const releaseDir = joinUnderRoot(ROOT, 'release');
  const name = findWinZip(version, arch, readdirSync(releaseDir));

  const workDir = mkdtempSync(joinUnderRoot(tmpdir(), `mesh-win-zip-${arch}-`));
  try {
    const appDir = joinUnderRoot(workDir, 'app');
    const userDataDir = joinUnderRoot(workDir, 'data');
    mkdirSync(appDir);
    mkdirSync(userDataDir);
    const command = extractAndVerifyWinZip({
      zipPath: joinUnderRoot(releaseDir, name),
      destDir: appDir,
      arch,
    });
    try {
      await launchAndAssert({
        label: LABEL,
        command,
        args: baseLaunchArgs(userDataDir),
        cwd: appDir,
        env: { ...process.env },
        userDataDir,
      });
    } catch (e) {
      writeLaunchDiagnostics(arch, userDataDir, e instanceof Error ? e.message : String(e));
      throw e;
    }
    console.debug(`[${LABEL}] OK — ${name} extracts, boots, and loads the renderer`);
  } finally {
    await rmTempDirBestEffort(workDir, { label: LABEL });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  Promise.resolve()
    .then(() => main(parseWinZipLaunchArgs(process.argv.slice(2))))
    .catch((e) => {
      console.error(`[${LABEL}] ${e instanceof Error ? e.message : String(e)}`);
      process.exit(1);
    });
}
