import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { sanitizeLogMessage } from '../../sanitize-log-message';
import { isMlxHelperInstallComplete, MLX_HELPER_SIDE_BUNDLES } from './mlxHelperInstall';

const HELPER_WALK_MAX_ENTRIES = 50_000;

export interface HelperWalkOptions {
  maxEntries?: number;
}

interface WalkBudget {
  remaining: number;
}

class HelperWalkBudgetExceededError extends Error {
  constructor() {
    super('helper walk work budget exceeded');
    this.name = 'HelperWalkBudgetExceededError';
  }
}

function createBudget(options: HelperWalkOptions): WalkBudget {
  return { remaining: Math.max(1, options.maxEntries ?? HELPER_WALK_MAX_ENTRIES) };
}

function consumeWork(budget: WalkBudget): void {
  if (budget.remaining <= 0) throw new HelperWalkBudgetExceededError();
  budget.remaining -= 1;
}

async function readDirNamesBounded(dir: string, budget: WalkBudget): Promise<string[]> {
  const handle = await fs.promises.opendir(dir).catch((err: unknown) => {
    if ((err as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null;
    throw err;
  });
  if (!handle) return [];
  const names: string[] = [];
  try {
    for await (const entry of handle) {
      consumeWork(budget);
      names.push(entry.name);
    }
  } finally {
    await handle.close().catch(() => {
      // catch-no-log-ok directory stream already closed by iterator completion/error
    });
  }
  return names;
}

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
  budget: WalkBudget,
): Promise<void> {
  consumeWork(budget);
  const stat = await fs.promises.lstat(target);
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    const entries = await readDirNamesBounded(target, budget);
    entries.sort();
    for (const entry of entries) {
      await addPathToHash(hash, path.join(target, entry), path.join(relative, entry), budget);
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
 * Returns null when the binary/bundle pair is incomplete, unreadable, or exceeds its walk budget.
 */
export async function fingerprintMlxHelperInstall(
  binaryPath: string,
  options: HelperWalkOptions = {},
): Promise<string | null> {
  if (!isMlxHelperInstallComplete(binaryPath)) return null;
  const hash = createHash('sha256');
  const budget = createBudget(options);
  try {
    const dir = path.dirname(binaryPath);
    await addPathToHash(hash, binaryPath, path.basename(binaryPath), budget);
    for (const bundleName of MLX_HELPER_SIDE_BUNDLES) {
      const bundlePath = path.join(dir, bundleName);
      try {
        await fs.promises.lstat(bundlePath);
      } catch {
        // catch-no-log-ok optional SwiftPM bundle absent from install
        continue;
      }
      await addPathToHash(hash, bundlePath, bundleName, budget);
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
  options: HelperWalkOptions = {},
): Promise<{ bytes: number; files: number }> {
  const budget = createBudget(options);
  let bytes = 0;
  let files = 0;
  const stack = [directory];
  while (stack.length > 0) {
    consumeWork(budget);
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
      let names: string[];
      try {
        names = await readDirNamesBounded(current, budget);
      } catch (err: unknown) {
        if (err instanceof HelperWalkBudgetExceededError) throw err;
        // catch-no-log-ok unreadable directory during helper size scan
        continue;
      }
      for (const name of names) stack.push(path.join(current, name));
      continue;
    }
    if (!stat.isFile()) continue;
    bytes += stat.size;
    files += 1;
  }
  return { bytes, files };
}
