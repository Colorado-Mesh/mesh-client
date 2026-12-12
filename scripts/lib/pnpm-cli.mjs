/**
 * Spawn the pnpm CLI via node.
 * Windows Corepack installs `pnpm.cmd`; `spawn('pnpm', { shell: false })` cannot run it.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * @param {string} file
 * @returns {boolean}
 */
function isNodeScript(file) {
  if (file.endsWith('.js') || file.endsWith('.cjs') || file.endsWith('.mjs')) return true;
  try {
    const head = readFileSync(file, 'utf8').slice(0, 120);
    return head.startsWith('#!') && head.includes('node');
  } catch {
    // catch-no-log-ok a PATH entry that cannot be read is not a node script
    return false;
  }
}

/**
 * A `pnpm` on PATH that node can execute (not `pnpm.cmd`).
 * @param {NodeJS.ProcessEnv} env
 * @returns {string | null}
 */
function pnpmNodeScriptOnPath(env) {
  const raw = env.PATH || env.Path || '';
  const sep = process.platform === 'win32' ? ';' : ':';
  for (const dir of raw.split(sep)) {
    if (!dir) continue;
    for (const name of ['pnpm.cjs', 'pnpm.js', 'pnpm']) {
      const candidate = path.join(dir, name);
      if (existsSync(candidate) && isNodeScript(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * @param {string} root repo root
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ command: string, argsPrefix: string[] }}
 */
export function resolvePnpmInvocation(root, env = process.env) {
  const local = path.join(root, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs');
  if (existsSync(local)) {
    return { command: process.execPath, argsPrefix: [local] };
  }
  const fromPnpm = env.npm_execpath;
  if (
    typeof fromPnpm === 'string' &&
    fromPnpm.length > 0 &&
    !fromPnpm.endsWith('.cmd') &&
    existsSync(fromPnpm) &&
    isNodeScript(fromPnpm)
  ) {
    return { command: process.execPath, argsPrefix: [fromPnpm] };
  }
  const onPath = pnpmNodeScriptOnPath(env);
  if (onPath) return { command: process.execPath, argsPrefix: [onPath] };
  throw new Error('pnpm CLI not found (expected node_modules/pnpm/bin/pnpm.cjs or npm_execpath)');
}
