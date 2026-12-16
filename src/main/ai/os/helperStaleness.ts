import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { sanitizeLogMessage } from '../../sanitize-log-message';
import { isMlxHelperInstallComplete, MLX_HELPER_SIDE_BUNDLES } from './mlxHelperInstall';

async function hashFile(hash: ReturnType<typeof createHash>, filePath: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => {
      hash.update(chunk);
    });
    stream.on('end', () => {
      resolve();
    });
    stream.on('error', reject);
  });
}

async function addPathToHash(
  hash: ReturnType<typeof createHash>,
  target: string,
  relative: string,
): Promise<void> {
  const stat = await fs.promises.lstat(target);
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    const entries = await fs.promises.readdir(target);
    entries.sort();
    for (const entry of entries) {
      await addPathToHash(hash, path.join(target, entry), path.join(relative, entry));
    }
    return;
  }
  if (!stat.isFile()) return;
  hash.update(relative);
  hash.update('\0');
  await hashFile(hash, target);
  hash.update('\0');
}

/**
 * Content fingerprint of a complete MLX helper install (binary + adjacent SwiftPM bundles).
 * Returns null when the binary/bundle pair is incomplete or unreadable.
 */
export async function fingerprintMlxHelperInstall(binaryPath: string): Promise<string | null> {
  if (!isMlxHelperInstallComplete(binaryPath)) return null;
  const hash = createHash('sha256');
  try {
    const dir = path.dirname(binaryPath);
    await addPathToHash(hash, binaryPath, path.basename(binaryPath));
    for (const bundleName of MLX_HELPER_SIDE_BUNDLES) {
      const bundlePath = path.join(dir, bundleName);
      try {
        await fs.promises.lstat(bundlePath);
      } catch {
        // catch-no-log-ok optional SwiftPM bundle absent from install
        continue;
      }
      await addPathToHash(hash, bundlePath, bundleName);
    }
    return hash.digest('hex');
  } catch (err: unknown) {
    console.debug(
      '[main/ai/os/helperStaleness] fingerprint failed:',
      sanitizeLogMessage(err instanceof Error ? err.message : String(err)),
    );
    return null;
  }
}

export async function measureHelperDirectory(
  directory: string,
): Promise<{ bytes: number; files: number }> {
  let bytes = 0;
  let files = 0;
  const stack = [directory];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    let stat: fs.Stats;
    try {
      stat = await fs.promises.lstat(current);
    } catch {
      // catch-no-log-ok missing path during helper size scan
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      try {
        for (const entry of await fs.promises.readdir(current)) {
          stack.push(path.join(current, entry));
        }
      } catch {
        // catch-no-log-ok unreadable directory during helper size scan
      }
      continue;
    }
    if (!stat.isFile()) continue;
    bytes += stat.size;
    files += 1;
  }
  return { bytes, files };
}
