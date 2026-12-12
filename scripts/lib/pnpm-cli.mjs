/**
 * Spawn the pnpm CLI with shell:false.
 * Windows Corepack installs `pnpm.cmd`; `spawn('pnpm', { shell: false })` cannot run it.
 * pnpm 12 on GitHub Actions is a native binary (not pnpm.cjs), which node can spawn directly.
 */
import { closeSync, existsSync, openSync, readSync } from 'node:fs';
import path from 'node:path';

/**
 * @param {string} file
 * @returns {boolean}
 */
function isNodeScript(file) {
  if (file.endsWith('.js') || file.endsWith('.cjs') || file.endsWith('.mjs')) return true;
  // Read only the shebang. pnpm 12's native binary is tens of MB.
  let fd;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(120);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const head = buf.subarray(0, n).toString('utf8');
    return head.startsWith('#!') && head.includes('node');
  } catch {
    // catch-no-log-ok a PATH entry that cannot be read is not a node script
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // catch-no-log-ok descriptor already closed
      }
    }
  }
}

/**
 * `.cmd` / `.bat` / `.ps1` need a shell. Node rejects them with shell:false.
 * @param {string} file
 * @returns {boolean}
 */
function isShellShim(file) {
  const ext = path.extname(file).toLowerCase();
  return ext === '.cmd' || ext === '.bat' || ext === '.ps1';
}

/**
 * @param {string} file
 * @returns {{ command: string, argsPrefix: string[] } | null}
 */
function invocationForPnpmFile(file) {
  if (isShellShim(file) || !existsSync(file)) return null;
  if (isNodeScript(file)) {
    return { command: process.execPath, argsPrefix: [file] };
  }
  // Extensionless Windows `pnpm` is the shebang-less placeholder. The real binary is pnpm.exe.
  if (process.platform === 'win32' && path.extname(file).toLowerCase() !== '.exe') return null;
  return { command: file, argsPrefix: [] };
}

/**
 * @param {string} root repo root
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ command: string, argsPrefix: string[] }}
 */
export function resolvePnpmInvocation(root, env = process.env) {
  const local = invocationForPnpmFile(path.join(root, 'node_modules', 'pnpm', 'bin', 'pnpm.cjs'));
  if (local) return local;

  const fromPnpm = env.npm_execpath;
  if (typeof fromPnpm === 'string' && fromPnpm.length > 0) {
    const fromExec = invocationForPnpmFile(fromPnpm);
    if (fromExec) return fromExec;
  }

  const raw = env.PATH || env.Path || '';
  const sep = process.platform === 'win32' ? ';' : ':';
  for (const dir of raw.split(sep)) {
    if (!dir) continue;
    for (const name of ['pnpm.exe', 'pnpm.cjs', 'pnpm.js', 'pnpm']) {
      const onPath = invocationForPnpmFile(path.join(dir, name));
      if (onPath) return onPath;
    }
  }

  throw new Error(
    'pnpm CLI not found (expected node_modules/pnpm/bin/pnpm.cjs, npm_execpath, or pnpm on PATH)',
  );
}
