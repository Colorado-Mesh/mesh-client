/**
 * Flatpak offline pnpm store version must match the packageManager major
 * (pnpm major N → store vN). flatpak-node-generator defaults to v10 for lockfile 9.
 */
import fs from 'node:fs';
import path from 'node:path';

/**
 * Pinned flatpak-builder-tools commit used by Flatpak CI + PR offline checks.
 * Must include ac5a296a (YAML `storeDir: ` for pnpm store v11 — npmrc `storeDir=`
 * appended to pnpm-workspace.yaml breaks Flatpak `pnpm install`).
 */
export const FLATPAK_NODE_GENERATOR_COMMIT = 'ac5a296ac6111aa2319daf532f609a067b88d8a9';

export const FLATPAK_NODE_GENERATOR_GIT = `git+https://github.com/flatpak/flatpak-builder-tools@${FLATPAK_NODE_GENERATOR_COMMIT}#subdirectory=node`;

/**
 * pip install args for the pinned generator.
 *
 * Failure point: flathub-infra Flatpak containers (and some CI images) preinstall
 * `flatpak_node_generator==0.1.0`. Upstream keeps that version pinned across commits, so
 * plain `pip install git+…@ac5a296` is a no-op and leaves the older `storeDir=` generator.
 * Fallback: `--force-reinstall` (and `--no-cache-dir` so a stale wheel cannot win).
 * `--no-build-isolation` uses the hash-locked poetry-core already installed from
 * scripts/requirements-flatpak-generator.txt instead of fetching an unconstrained build dep.
 */
export const FLATPAK_NODE_GENERATOR_PIP_INSTALL_ARGS = [
  'install',
  '--force-reinstall',
  '--no-cache-dir',
  '--no-deps',
  '--no-build-isolation',
  FLATPAK_NODE_GENERATOR_GIT,
];

/** Shell one-liner for workflows / docs (keep in sync with PIP_INSTALL_ARGS). */
export const FLATPAK_NODE_GENERATOR_PIP_INSTALL_CMD = `pip3 ${FLATPAK_NODE_GENERATOR_PIP_INSTALL_ARGS.map((a) => (/\s/.test(a) ? `'${a}'` : a)).join(' ')}`;

/** Documented local CI-pin venv (see check:flatpak-offline-pnpm install hint). */
export const FLATPAK_NODE_GENERATOR_LOCAL_VENV_DIR = '.cache/flatpak-node-venv';

/**
 * Marker written into the pinned generator's special.py so Playwright browser
 * zips are not vendored. GitHub `github.com/…/raw/…` 404s; Flatpak uses
 * PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 (Electron E2E).
 */
export const PLAYWRIGHT_SPECIAL_SKIP_MARKER = 'mesh-client-skip-playwright-browsers';

/** Exact upstream dispatch in special.py (ac5a296a). */
export const PLAYWRIGHT_SPECIAL_SOURCE_CALL = `        elif package.name == 'playwright':
            await self._handle_playwright(package)`;

export const PLAYWRIGHT_SPECIAL_SOURCE_SKIP = `        elif package.name == 'playwright':
            # mesh-client-skip-playwright-browsers: GitHub github.com/.../raw/... 404s;
            # Flatpak uses PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 (Electron E2E).
            pass`;

/**
 * Marker written into the pinned generator's electron.py so Electron >= 44 does
 * not request linux-armv7l zips (Electron 43 was the last armv7l release).
 */
export const ELECTRON_ARMV7L_SKIP_MARKER = 'mesh-client-skip-electron-armv7l-44';

/** Exact upstream ia32 skip block in electron.py (ac5a296a) — insert armv7l skip after. */
export const ELECTRON_IA32_SKIP_BLOCK = `            # Electron v19+ drop linux-ia32 support.
            if (
                SemVer.parse(self.version) >= SemVer.parse('19.0.0')
                and electron_arch == 'ia32'
            ):
                continue`;

export const ELECTRON_ARMV7L_SKIP_BLOCK = `            # Electron v19+ drop linux-ia32 support.
            if (
                SemVer.parse(self.version) >= SemVer.parse('19.0.0')
                and electron_arch == 'ia32'
            ):
                continue

            # mesh-client-skip-electron-armv7l-44: Electron v44+ drop linux-armv7l
            # (Electron 43 was the last armv7l release). Flatpak ships x64+arm64 only.
            if (
                SemVer.parse(self.version) >= SemVer.parse('44.0.0')
                and electron_arch == 'armv7l'
            ):
                continue`;

/**
 * Rewrite generator electron.py so Electron >= 44 skips missing armv7l archives.
 *
 * @param {string} source
 * @returns {{ source: string, changed: boolean, already: boolean, missing: boolean }}
 */
export function rewriteGeneratorSkipElectronArmv7l(source) {
  if (source.includes(ELECTRON_ARMV7L_SKIP_MARKER)) {
    return { source, changed: false, already: true, missing: false };
  }
  if (!source.includes(ELECTRON_IA32_SKIP_BLOCK)) {
    return { source, changed: false, already: false, missing: true };
  }
  return {
    source: source.replace(ELECTRON_IA32_SKIP_BLOCK, ELECTRON_ARMV7L_SKIP_BLOCK),
    changed: true,
    already: false,
    missing: false,
  };
}

/**
 * Locate electron.py next to a generator console-script (venv or pip --user).
 *
 * @param {string} generatorBin
 * @param {{
 *   existsSync?: (p: string) => boolean;
 *   globSync?: (pattern: string, opts: { cwd: string }) => string[];
 * }} [opts]
 * @returns {string | null}
 */
export function resolveGeneratorElectronPyPath(generatorBin, opts = {}) {
  if (!generatorBin) return null;
  const exists = opts.existsSync ?? ((p) => fs.existsSync(p));
  const glob = opts.globSync ?? ((pattern, o) => fs.globSync(pattern, { cwd: o.cwd }));
  const binDir = path.dirname(generatorBin);
  const roots = [path.dirname(binDir)];
  const patterns = [
    'lib/python*/site-packages/flatpak_node_generator/electron.py',
    'lib/python*/dist-packages/flatpak_node_generator/electron.py',
  ];
  for (const root of roots) {
    for (const pattern of patterns) {
      let hits;
      try {
        hits = glob(pattern, { cwd: root });
      } catch {
        // catch-no-log-ok glob miss is a normal miss
        hits = [];
      }
      for (const rel of hits) {
        const abs = path.join(root, rel);
        if (exists(abs)) return abs;
      }
    }
  }
  return null;
}

/**
 * Patch an installed generator so Electron >= 44 skips linux-armv7l archives.
 *
 * @param {string} electronPyPath
 * @param {{
 *   readFileSync?: (p: string, enc: BufferEncoding) => string;
 *   writeFileSync?: (p: string, data: string, enc: BufferEncoding) => void;
 * }} [opts]
 * @returns {{ ok: true, already: boolean } | { ok: false, message: string }}
 */
export function applyGeneratorSkipElectronArmv7l(electronPyPath, opts = {}) {
  const read = opts.readFileSync ?? ((p, enc) => fs.readFileSync(p, enc));
  const write = opts.writeFileSync ?? ((p, data, enc) => fs.writeFileSync(p, data, enc));
  let source;
  try {
    source = read(electronPyPath, 'utf8');
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `could not read ${electronPyPath}: ${detail}` };
  }
  const rewritten = rewriteGeneratorSkipElectronArmv7l(source);
  if (rewritten.already) {
    return { ok: true, already: true };
  }
  if (rewritten.missing) {
    return {
      ok: false,
      message:
        `${electronPyPath} has no anchor block to insert ` +
        `ELECTRON_ARMV7L_SKIP_BLOCK (linux-armv7l skip for Electron >= 44). ` +
        `Bump the generator pin or update ELECTRON_IA32_SKIP_BLOCK / ELECTRON_ARMV7L_SKIP_BLOCK.`,
    };
  }
  try {
    write(electronPyPath, rewritten.source, 'utf8');
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `could not write ${electronPyPath}: ${detail}` };
  }
  return { ok: true, already: false };
}

/**
 * Marker written into the pinned generator's requests.py so aiohttp accepts GitHub's
 * long Content-Security-Policy response headers (default max_line_size is 8190).
 */
export const AIOHTTP_LONG_HEADERS_MARKER = 'mesh-client-aiohttp-long-headers';

/** Exact upstream ClientSession construction in requests.py (ac5a296a). */
export const AIOHTTP_CLIENT_SESSION_ANCHOR = `            aiohttp.ClientSession(raise_for_status=True) as session,`;

export const AIOHTTP_CLIENT_SESSION_PATCHED = `            # mesh-client-aiohttp-long-headers: GitHub release CSP exceeds aiohttp's 8190 default
            aiohttp.ClientSession(
                raise_for_status=True,
                max_line_size=65536,
                max_field_size=65536,
            ) as session,`;

/**
 * Rewrite generator requests.py so GitHub's long CSP headers do not trip LineTooLong.
 *
 * @param {string} source
 * @returns {{ source: string, changed: boolean, already: boolean, missing: boolean }}
 */
export function rewriteGeneratorAiohttpLongHeaders(source) {
  if (source.includes(AIOHTTP_LONG_HEADERS_MARKER)) {
    return { source, changed: false, already: true, missing: false };
  }
  if (!source.includes(AIOHTTP_CLIENT_SESSION_ANCHOR)) {
    return { source, changed: false, already: false, missing: true };
  }
  return {
    source: source.replace(AIOHTTP_CLIENT_SESSION_ANCHOR, AIOHTTP_CLIENT_SESSION_PATCHED),
    changed: true,
    already: false,
    missing: false,
  };
}

/**
 * Locate requests.py next to a generator console-script (venv or pip --user).
 *
 * @param {string} generatorBin
 * @param {{
 *   existsSync?: (p: string) => boolean;
 *   globSync?: (pattern: string, opts: { cwd: string }) => string[];
 * }} [opts]
 * @returns {string | null}
 */
export function resolveGeneratorRequestsPyPath(generatorBin, opts = {}) {
  if (!generatorBin) return null;
  const exists = opts.existsSync ?? ((p) => fs.existsSync(p));
  const glob = opts.globSync ?? ((pattern, o) => fs.globSync(pattern, { cwd: o.cwd }));
  const binDir = path.dirname(generatorBin);
  const roots = [path.dirname(binDir)];
  const patterns = [
    'lib/python*/site-packages/flatpak_node_generator/requests.py',
    'lib/python*/dist-packages/flatpak_node_generator/requests.py',
  ];
  for (const root of roots) {
    for (const pattern of patterns) {
      let hits;
      try {
        hits = glob(pattern, { cwd: root });
      } catch {
        // catch-no-log-ok glob miss is a normal miss
        hits = [];
      }
      for (const rel of hits) {
        const abs = path.join(root, rel);
        if (exists(abs)) return abs;
      }
    }
  }
  return null;
}

/**
 * Patch an installed generator so aiohttp accepts long GitHub CSP headers.
 *
 * @param {string} requestsPyPath
 * @param {{
 *   readFileSync?: (p: string, enc: BufferEncoding) => string;
 *   writeFileSync?: (p: string, data: string, enc: BufferEncoding) => void;
 * }} [opts]
 * @returns {{ ok: true, already: boolean } | { ok: false, message: string }}
 */
export function applyGeneratorAiohttpLongHeaders(requestsPyPath, opts = {}) {
  const read = opts.readFileSync ?? ((p, enc) => fs.readFileSync(p, enc));
  const write = opts.writeFileSync ?? ((p, data, enc) => fs.writeFileSync(p, data, enc));
  let source;
  try {
    source = read(requestsPyPath, 'utf8');
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `could not read ${requestsPyPath}: ${detail}` };
  }
  const rewritten = rewriteGeneratorAiohttpLongHeaders(source);
  if (rewritten.already) {
    return { ok: true, already: true };
  }
  if (rewritten.missing) {
    return {
      ok: false,
      message:
        `${requestsPyPath} has no ClientSession(raise_for_status=True) anchor ` +
        `(expected for aiohttp long-header patch). Bump the generator pin or update ` +
        `AIOHTTP_CLIENT_SESSION_ANCHOR.`,
    };
  }
  try {
    write(requestsPyPath, rewritten.source, 'utf8');
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `could not write ${requestsPyPath}: ${detail}` };
  }
  return { ok: true, already: false };
}

/**
 * Rewrite generator special.py so Playwright does not fetch browsers.json.
 *
 * @param {string} source
 * @returns {{ source: string, changed: boolean, already: boolean, missing: boolean }}
 */
export function rewriteGeneratorSkipPlaywrightSpecialSources(source) {
  if (source.includes(PLAYWRIGHT_SPECIAL_SKIP_MARKER)) {
    return { source, changed: false, already: true, missing: false };
  }
  if (!source.includes(PLAYWRIGHT_SPECIAL_SOURCE_CALL)) {
    return { source, changed: false, already: false, missing: true };
  }
  return {
    source: source.replace(PLAYWRIGHT_SPECIAL_SOURCE_CALL, PLAYWRIGHT_SPECIAL_SOURCE_SKIP),
    changed: true,
    already: false,
    missing: false,
  };
}

/**
 * Locate special.py next to a generator console-script (venv or pip --user).
 *
 * @param {string} generatorBin
 * @param {{
 *   existsSync?: (p: string) => boolean;
 *   globSync?: (pattern: string, opts: { cwd: string }) => string[];
 * }} [opts]
 * @returns {string | null}
 */
export function resolveGeneratorSpecialPyPath(generatorBin, opts = {}) {
  if (!generatorBin) return null;
  const exists = opts.existsSync ?? ((p) => fs.existsSync(p));
  const glob = opts.globSync ?? ((pattern, o) => fs.globSync(pattern, { cwd: o.cwd }));
  const binDir = path.dirname(generatorBin);
  const roots = [path.dirname(binDir)];
  const patterns = [
    'lib/python*/site-packages/flatpak_node_generator/providers/special.py',
    'lib/python*/dist-packages/flatpak_node_generator/providers/special.py',
  ];
  for (const root of roots) {
    for (const pattern of patterns) {
      let hits;
      try {
        hits = glob(pattern, { cwd: root });
      } catch {
        // catch-no-log-ok glob miss is a normal miss
        hits = [];
      }
      for (const rel of hits) {
        const abs = path.join(root, rel);
        if (exists(abs)) return abs;
      }
    }
  }
  return null;
}

/**
 * Patch an installed generator so Playwright special sources are skipped.
 *
 * @param {string} specialPyPath
 * @param {{
 *   readFileSync?: (p: string, enc: BufferEncoding) => string;
 *   writeFileSync?: (p: string, data: string, enc: BufferEncoding) => void;
 * }} [opts]
 * @returns {{ ok: true, already: boolean } | { ok: false, message: string }}
 */
export function applyGeneratorSkipPlaywrightSpecialSources(specialPyPath, opts = {}) {
  const read = opts.readFileSync ?? ((p, enc) => fs.readFileSync(p, enc));
  const write = opts.writeFileSync ?? ((p, data, enc) => fs.writeFileSync(p, data, enc));
  let source;
  try {
    source = read(specialPyPath, 'utf8');
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `could not read ${specialPyPath}: ${detail}` };
  }
  const rewritten = rewriteGeneratorSkipPlaywrightSpecialSources(source);
  if (rewritten.already) {
    return { ok: true, already: true };
  }
  if (rewritten.missing) {
    return {
      ok: false,
      message:
        `${specialPyPath} has no playwright special-source dispatch ` +
        `(expected elif package.name == 'playwright'). Bump the generator pin or update ` +
        `PLAYWRIGHT_SPECIAL_SOURCE_CALL.`,
    };
  }
  try {
    write(specialPyPath, rewritten.source, 'utf8');
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `could not write ${specialPyPath}: ${detail}` };
  }
  return { ok: true, already: false };
}

/**
 * Plan and apply Playwright + Electron armv7l generator patches atomically.
 * Both files are validated before any write; a failed second write rolls back the first.
 *
 * @param {string} specialPyPath
 * @param {string} electronPyPath
 * @param {{
 *   readFileSync?: (p: string, enc: BufferEncoding) => string;
 *   writeFileSync?: (p: string, data: string, enc: BufferEncoding) => void;
 * }} [opts]
 * @returns {{
 *   ok: true;
 *   playwright: { already: boolean; changed: boolean };
 *   armv7l: { already: boolean; changed: boolean };
 * } | { ok: false; message: string }}
 */
export function applyGeneratorFlatpakNodeGeneratorPatches(
  specialPyPath,
  electronPyPath,
  opts = {},
) {
  const read = opts.readFileSync ?? ((p, enc) => fs.readFileSync(p, enc));
  const write = opts.writeFileSync ?? ((p, data, enc) => fs.writeFileSync(p, data, enc));

  let specialOriginal;
  try {
    specialOriginal = read(specialPyPath, 'utf8');
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `could not read ${specialPyPath}: ${detail}` };
  }

  let electronOriginal;
  try {
    electronOriginal = read(electronPyPath, 'utf8');
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `could not read ${electronPyPath}: ${detail}` };
  }

  const specialPlan = rewriteGeneratorSkipPlaywrightSpecialSources(specialOriginal);
  const electronPlan = rewriteGeneratorSkipElectronArmv7l(electronOriginal);

  if (!specialPlan.already && specialPlan.missing) {
    return {
      ok: false,
      message:
        `${specialPyPath} has no playwright special-source dispatch ` +
        `(expected elif package.name == 'playwright'). Bump the generator pin or update ` +
        `PLAYWRIGHT_SPECIAL_SOURCE_CALL.`,
    };
  }
  if (!electronPlan.already && electronPlan.missing) {
    return {
      ok: false,
      message:
        `${electronPyPath} has no anchor block to insert ` +
        `ELECTRON_ARMV7L_SKIP_BLOCK (linux-armv7l skip for Electron >= 44). ` +
        `Bump the generator pin or update ELECTRON_IA32_SKIP_BLOCK / ELECTRON_ARMV7L_SKIP_BLOCK.`,
    };
  }

  let specialWritten = false;
  try {
    if (specialPlan.changed) {
      write(specialPyPath, specialPlan.source, 'utf8');
      specialWritten = true;
    }
    if (electronPlan.changed) {
      write(electronPyPath, electronPlan.source, 'utf8');
    }
  } catch (err) {
    if (specialWritten) {
      try {
        write(specialPyPath, specialOriginal, 'utf8');
      } catch {
        // catch-no-log-ok rollback best-effort after partial patch failure
      }
    }
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `could not write generator patch file(s): ${detail}` };
  }

  return {
    ok: true,
    playwright: { already: specialPlan.already, changed: specialPlan.changed },
    armv7l: { already: electronPlan.already, changed: electronPlan.changed },
  };
}

/**
 * Resolve flatpak-node-generator: FLATPAK_NODE_GENERATOR → PATH → local CI-pin venv.
 *
 * @param {{
 *   root: string;
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
 *   which?: (() => string | null) | null;
 *   platform?: NodeJS.Platform;
 *   existsSync?: (p: string) => boolean;
 *   accessSync?: (p: string, mode?: number) => void;
 *   X_OK?: number;
 * }} opts
 * @returns {string | null}
 */
export function resolveFlatpakNodeGeneratorBin(opts) {
  const env = opts.env ?? process.env;
  const fromEnv =
    typeof env.FLATPAK_NODE_GENERATOR === 'string' ? env.FLATPAK_NODE_GENERATOR.trim() : '';
  if (fromEnv) return fromEnv;

  if (opts.which) {
    const fromPath = opts.which()?.trim();
    if (fromPath) return fromPath;
  }

  const platform = opts.platform ?? process.platform;
  const exists = opts.existsSync ?? ((p) => fs.existsSync(p));
  const access = opts.accessSync ?? ((p, mode) => fs.accessSync(p, mode));
  const xOk = opts.X_OK ?? fs.constants.X_OK;

  /** @param {string} candidate */
  const usable = (candidate) => {
    try {
      if (!exists(candidate)) return false;
      access(candidate, xOk);
      return true;
    } catch {
      // catch-no-log-ok missing/non-executable local venv is a normal miss, not a fault
      return false;
    }
  };

  if (platform === 'win32') {
    const winBin = path.join(
      opts.root,
      FLATPAK_NODE_GENERATOR_LOCAL_VENV_DIR,
      'Scripts',
      'flatpak-node-generator.exe',
    );
    return usable(winBin) ? winBin : null;
  }

  const unixBin = path.join(
    opts.root,
    FLATPAK_NODE_GENERATOR_LOCAL_VENV_DIR,
    'bin',
    'flatpak-node-generator',
  );
  if (usable(unixBin)) return unixBin;

  return null;
}

/**
 * @param {string | null | undefined} packageManager
 * @returns {number | null}
 */
export function pnpmMajorFromPackageManager(packageManager) {
  if (typeof packageManager !== 'string' || !packageManager.startsWith('pnpm@')) {
    return null;
  }
  const version = packageManager.slice('pnpm@'.length).split('+', 1)[0];
  const m = version.match(/^(\d+)\./);
  if (!m) return null;
  return Number(m[1]);
}

/**
 * Offline Flatpak pnpm store version for a pnpm CLI major.
 * Lockfile 9 uses store v10 or v11; pnpm 11 and 12 both materialize store v11
 * (`pnpm store path` → …/store/v11). flatpak-node-generator rejects v12 today.
 *
 * @param {number} pnpmMajor
 * @returns {string}
 */
export function expectedPnpmStoreVersion(pnpmMajor) {
  if (pnpmMajor >= 11) return 'v11';
  return `v${pnpmMajor}`;
}

/**
 * @param {string} packageManager
 * @returns {string | null}
 */
export function storeVersionFromPackageManager(packageManager) {
  const major = pnpmMajorFromPackageManager(packageManager);
  if (major == null) return null;
  return expectedPnpmStoreVersion(major);
}

/**
 * Collect non-comment shell command text from a GitHub Actions workflow YAML.
 * Joins lines continued with a trailing `\`. Skips `#` comments and empty lines.
 *
 * @param {string} workflowYaml
 * @returns {string[]}
 */
export function listWorkflowNonCommentShellCommands(workflowYaml) {
  /** @type {string[]} */
  const commands = [];
  /** @type {string[]} */
  let current = [];

  const flush = () => {
    if (current.length === 0) return;
    commands.push(current.join(' ').replace(/\s+/g, ' ').trim());
    current = [];
  };

  for (const rawLine of workflowYaml.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      flush();
      continue;
    }

    const continued = /\\$/.test(trimmed);
    const piece = continued ? trimmed.slice(0, -1).trimEnd() : trimmed;
    current.push(piece);
    if (!continued) flush();
  }
  flush();
  return commands;
}

/**
 * True when a shell command installs flatpak-builder-tools / the node generator pin.
 * @param {string} command
 * @returns {boolean}
 */
export function isFlatpakNodeGeneratorPipInstallCommand(command) {
  if (!/\bpip3?\s+install\b/.test(command) && !/\bpython3?\s+-m\s+pip\s+install\b/.test(command)) {
    return false;
  }
  return (
    command.includes('flatpak-builder-tools') ||
    command.includes('FBTOOLS') ||
    command.includes('FLATPAK_NODE_GENERATOR_GIT') ||
    (command.includes('flatpak_node_generator-') && command.includes('.whl')) ||
    command.includes('flatpak-node-generator-requirements.txt')
  );
}

/**
 * Ensure CI/Flatpak workflows force-reinstall the pinned generator (same 0.1.0 version
 * across commits — plain pip install is a no-op on preinstalled images).
 *
 * Flags must appear on the generator's own non-comment `pip install` command — not
 * only in a nearby comment or an unrelated pip install.
 *
 * @param {string} workflowYaml
 * @param {string} [fileRel]
 * @returns {{ file: string, message: string }[]}
 */
export function flatpakWorkflowGeneratorInstallViolations(
  workflowYaml,
  fileRel = '.github/workflows/flatpak.yaml',
) {
  /** @type {{ file: string, message: string }[]} */
  const violations = [];
  const generatorInstalls = listWorkflowNonCommentShellCommands(workflowYaml).filter(
    isFlatpakNodeGeneratorPipInstallCommand,
  );
  if (generatorInstalls.length === 0) {
    return violations;
  }

  for (const cmd of generatorInstalls) {
    const missing = [];
    if (!/--force-reinstall\b/.test(cmd)) missing.push('--force-reinstall');
    if (!/--no-cache-dir\b/.test(cmd)) missing.push('--no-cache-dir');
    if (!/--no-build-isolation\b/.test(cmd)) missing.push('--no-build-isolation');
    if (missing.length === 0) continue;
    violations.push({
      file: fileRel,
      message:
        `pip install of flatpak-node-generator must include ${missing.join(' and ')} on the ` +
        'install command itself (not only in comments). Image may preinstall ' +
        'flatpak_node_generator==0.1.0; same version skips upgrade and leaves storeDir=.',
    });
  }
  return violations;
}

/**
 * @param {string} workflowYaml
 * @param {string} expectedStoreVersion e.g. v11
 * @param {string} [fileRel]
 * @returns {{ file: string, message: string }[]}
 */
export function flatpakWorkflowStoreVersionViolations(
  workflowYaml,
  expectedStoreVersion,
  fileRel = '.github/workflows/flatpak.yaml',
) {
  /** @type {{ file: string, message: string }[]} */
  const violations = [];

  if (!/flatpak-node-generator\s+pnpm\b/.test(workflowYaml)) {
    violations.push({
      file: fileRel,
      message: 'flatpak.yaml must invoke flatpak-node-generator pnpm …',
    });
    return violations;
  }

  const commands = listWorkflowNonCommentShellCommands(workflowYaml);
  const patchIdx = commands.findIndex((c) =>
    /patch-flatpak-node-generator-playwright\.mjs/.test(c),
  );
  const generatorIdx = commands.findIndex((c) => /flatpak-node-generator\s+pnpm\b/.test(c));
  if (patchIdx === -1 || (generatorIdx >= 0 && patchIdx > generatorIdx)) {
    violations.push({
      file: fileRel,
      message:
        'flatpak.yaml must run scripts/patch-flatpak-node-generator-playwright.mjs before the ' +
        'generator (GitHub github.com/.../raw/... 404s for Playwright browsers.json)',
    });
  }

  violations.push(...flatpakWorkflowGeneratorInstallViolations(workflowYaml, fileRel));

  // Accept an explicit --pnpm-store-version vN, or a shell var set from packageManager.
  // Flag may be on a continued line after `flatpak-node-generator pnpm … \`.
  const explicit = workflowYaml.match(
    /flatpak-node-generator\s+pnpm\b[\s\S]{0,400}?--pnpm-store-version\s+(\S+)/,
  );
  if (explicit) {
    const flag = explicit[1].replace(/^["']|["']$/g, '');
    if (flag === expectedStoreVersion) {
      return violations;
    }
    if (flag.startsWith('$') || flag.startsWith('${')) {
      // Dynamic: require nearby derivation from package.json packageManager major.
      if (
        !/packageManager\.match\(/.test(workflowYaml) &&
        !/packageManager.*pnpm@/.test(workflowYaml) &&
        !/store.?version.*packageManager/i.test(workflowYaml) &&
        !/PNPM_MAJOR=/.test(workflowYaml)
      ) {
        violations.push({
          file: fileRel,
          message: `flatpak.yaml uses --pnpm-store-version ${flag} but does not derive it from package.json packageManager (expected ${expectedStoreVersion} for current pin)`,
        });
      }
      return violations;
    }
    violations.push({
      file: fileRel,
      message: `flatpak.yaml --pnpm-store-version is ${flag}, expected ${expectedStoreVersion} (pnpm store for current packageManager)`,
    });
    return violations;
  }

  violations.push({
    file: fileRel,
    message: `flatpak.yaml flatpak-node-generator must pass --pnpm-store-version ${expectedStoreVersion} (generator defaults to v10; pnpm ${expectedStoreVersion.slice(1)} needs ${expectedStoreVersion})`,
  });
  return violations;
}

/**
 * Parse package keys from the lockfile `packages:` map (name@version).
 * For pnpm 12 multi-document lockfiles, only the project document is used
 * (the leading packageManagerDependencies document is ignored).
 * @param {string} lockfileText
 * @returns {string[]}
 */
export function listLockfilePackageIds(lockfileText) {
  const ids = [];
  let inPackages = false;
  for (const line of extractProjectPnpmLockfile(lockfileText).split('\n')) {
    if (/^packages:\s*$/.test(line)) {
      inPackages = true;
      continue;
    }
    if (inPackages && /^\S/.test(line) && !line.startsWith(' ') && !line.startsWith('\t')) {
      break;
    }
    if (!inPackages) continue;
    const m = line.match(/^ {2}('([^']+)'|"([^"]+)"|([^:\s]+)):/);
    if (!m) continue;
    const id = m[2] ?? m[3] ?? m[4];
    if (id) ids.push(id);
  }
  return ids;
}

/**
 * pnpm 12 may write a two-document lockfile: a leading packageManagerDependencies
 * document, then the project lockfile. flatpak-node-generator uses yaml.safe_load
 * (single-document) and fails with ComposerError on the second `---`.
 * Return the project document (last document), unchanged for single-doc lockfiles.
 *
 * @param {string} lockfileText
 * @returns {string}
 */
export function extractProjectPnpmLockfile(lockfileText) {
  const text = String(lockfileText);
  // Split before each document marker (keep the marker on the following part).
  const parts = text.split(/(?=^---\r?\n)/m).filter((part) => part.trim().length > 0);
  if (parts.length <= 1) return text;
  return parts[parts.length - 1];
}

/**
 * flatpak-node-generator tarball key for an npm package id (`@scope/name@1.2.3`).
 * @param {string} packageId
 * @returns {string | null}
 */
export function lockfilePackageIdToTarballName(packageId) {
  // Skip non-registry / link peers that are not simple name@version.
  if (packageId.includes('(') || packageId.includes('link:') || packageId.includes('file:')) {
    return null;
  }
  const at = packageId.lastIndexOf('@');
  if (at <= 0) return null;
  const name = packageId.slice(0, at);
  const version = packageId.slice(at + 1);
  if (!name || !version || version.includes('/')) return null;
  // Git / URL versions are not npm tarball names.
  if (/^(https?:|git\+|github:)/i.test(version)) return null;
  return `${name.replace('/', '__')}-${version}.tgz`;
}

/**
 * @param {unknown} generatedSources
 * @returns {{ storeVersion: string | null, tarballNames: Set<string> }}
 */
export function parseGeneratedPnpmManifest(generatedSources) {
  if (!Array.isArray(generatedSources)) {
    return { storeVersion: null, tarballNames: new Set() };
  }
  for (const item of generatedSources) {
    if (!item || typeof item !== 'object') continue;
    const destFilename = /** @type {{ 'dest-filename'?: unknown }} */ (item)['dest-filename'];
    const contents = /** @type {{ contents?: unknown }} */ (item).contents;
    if (destFilename !== 'pnpm-manifest.json' || typeof contents !== 'string') continue;
    try {
      const manifest = JSON.parse(contents);
      const storeVersion =
        typeof manifest.store_version === 'string' ? manifest.store_version : null;
      const packages =
        manifest.packages && typeof manifest.packages === 'object' ? manifest.packages : {};
      return { storeVersion, tarballNames: new Set(Object.keys(packages)) };
    } catch {
      return { storeVersion: null, tarballNames: new Set() };
    }
  }
  return { storeVersion: null, tarballNames: new Set() };
}

/**
 * Shell commands from flatpak-node-generator that touch pnpm-workspace.yaml.
 * @param {unknown} generatedSources
 * @returns {string[]}
 */
export function listGeneratedPnpmWorkspaceShellCommands(generatedSources) {
  /** @type {string[]} */
  const commands = [];
  if (!Array.isArray(generatedSources)) return commands;
  for (const item of generatedSources) {
    if (!item || typeof item !== 'object') continue;
    const type = /** @type {{ type?: unknown }} */ (item).type;
    const cmds = /** @type {{ commands?: unknown }} */ (item).commands;
    if (type !== 'shell' || !Array.isArray(cmds)) continue;
    for (const cmd of cmds) {
      if (typeof cmd !== 'string') continue;
      if (!cmd.includes('pnpm-workspace.yaml')) continue;
      commands.push(cmd);
    }
  }
  return commands;
}

/**
 * flatpak-builder-tools before ac5a296a echoed npmrc `storeDir=` into
 * pnpm-workspace.yaml, which is invalid YAML and fails Flatpak pnpm install.
 *
 * @param {unknown} generatedSources
 * @param {string} [fileRel]
 * @returns {{ file: string, message: string }[]}
 */
export function generatedSourcesStoreDirYamlViolations(
  generatedSources,
  fileRel = 'flatpak/generated-sources.json',
) {
  /** @type {{ file: string, message: string }[]} */
  const violations = [];
  const commands = listGeneratedPnpmWorkspaceShellCommands(generatedSources);

  for (const cmd of commands) {
    // npmrc-style key=value is not valid in pnpm-workspace.yaml.
    if (/storeDir\s*=/.test(cmd) && !/storeDir\s*:\s*/.test(cmd)) {
      violations.push({
        file: fileRel,
        message:
          'shell command appends npmrc-style storeDir= to pnpm-workspace.yaml ' +
          '(invalid YAML; Flatpak pnpm install fails). Bump flatpak-node-generator ' +
          'to ac5a296a+ so it echoes "storeDir: $PWD/…".',
      });
    }
  }

  return violations;
}

/**
 * Apply a generator-style storeDir append to workspace YAML and return whether
 * the result still parses (same failure class as Flatpak `pnpm install`).
 *
 * @param {string} workspaceYaml
 * @param {string} storeDirLine e.g. 'storeDir=/tmp/store' or 'storeDir: /tmp/store'
 * @param {{ load?: (input: string) => unknown }} [yaml]
 * @returns {{ ok: true, storeDir?: unknown } | { ok: false, reason: string }}
 */
export function probePnpmWorkspaceAfterStoreDirAppend(
  workspaceYaml,
  storeDirLine,
  yaml = undefined,
) {
  const combined = `${workspaceYaml.replace(/\s*$/, '')}\n${storeDirLine}\n`;
  try {
    // Prefer real YAML parse when provided (vitest / check script); else heuristic.
    if (yaml && typeof yaml.load === 'function') {
      const doc = yaml.load(combined);
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
        return { ok: false, reason: 'parsed workspace is not a mapping' };
      }
      return { ok: true, storeDir: /** @type {Record<string, unknown>} */ (doc).storeDir };
    }
    // Validate the appended line itself — an existing `storeDir:` in the
    // workspace must not mask a newly appended npmrc-style `storeDir=`.
    if (/^\s*storeDir\s*=/.test(storeDirLine)) {
      return {
        ok: false,
        reason: 'storeDir= npmrc line is not valid YAML in pnpm-workspace.yaml',
      };
    }
    if (/^\s*storeDir\s*:/.test(storeDirLine)) {
      return { ok: true };
    }
    return { ok: false, reason: 'missing storeDir YAML key after append' };
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    return { ok: false, reason: detail };
  }
}

/**
 * Strip generator-appended `storeDir` keys from pnpm-workspace.yaml.
 *
 * Failure point: flatpak-node-generator shell sources append either invalid
 * `storeDir=` (pre-ac5a296a) or a host-cache `storeDir: $PWD/…` path that is
 * unreachable inside the Flatpak sandbox. Fallback: remove those lines and rely
 * on `pnpm install --store-dir` (sandbox-absolute) from flatpak-pnpm-install.mjs.
 *
 * @param {string} workspaceYaml
 * @returns {{ yaml: string, removed: number }}
 */
export function stripPnpmWorkspaceStoreDirLines(workspaceYaml) {
  let removed = 0;
  const yaml = workspaceYaml
    .split('\n')
    .filter((line) => {
      if (/^\s*storeDir\s*[:=]/.test(line)) {
        removed += 1;
        return false;
      }
      return true;
    })
    .join('\n');
  return { yaml, removed };
}

/**
 * Strip `store-dir=` lines from .npmrc (v10 generator path).
 *
 * @param {string} npmrc
 * @returns {{ text: string, removed: number }}
 */
export function stripNpmrcStoreDirLines(npmrc) {
  let removed = 0;
  const text = npmrc
    .split('\n')
    .filter((line) => {
      if (/^\s*store-dir\s*=/.test(line)) {
        removed += 1;
        return false;
      }
      return true;
    })
    .join('\n');
  return { text, removed };
}

/**
 * @param {string[]} lockfilePackageIds
 * @param {Set<string>} tarballNames
 * @param {number} [sampleLimit]
 * @returns {{ missing: string[], truncated: boolean }}
 */
export function missingOfflineTarballs(lockfilePackageIds, tarballNames, sampleLimit = 20) {
  const missing = [];
  let truncated = false;
  for (const id of lockfilePackageIds) {
    const tarball = lockfilePackageIdToTarballName(id);
    if (!tarball) continue;
    if (!tarballNames.has(tarball)) {
      missing.push(tarball);
      if (missing.length >= sampleLimit) {
        truncated = true;
        break;
      }
    }
  }
  return { missing, truncated };
}
