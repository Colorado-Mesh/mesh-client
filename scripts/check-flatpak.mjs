#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import * as yaml from 'js-yaml';
import { offlinePnpmEnvContractViolations } from './flatpakOfflinePnpmEnv.mjs';
import {
  flatpakWorkflowGeneratorInstallViolations,
  flatpakWorkflowStoreVersionViolations,
  storeVersionFromPackageManager,
} from './flatpakPnpmStoreVersion.mjs';
import {
  FLATPAK_ATTEST_ACTION,
  FLATPAK_ATTESTATION_PREDICATE_TYPE,
  FLATPAK_BUILDER_IMAGE,
} from './flatpak-builder-provenance.mjs';
import { metainfoVersionMismatchMessage } from './metainfoRelease.mjs';
import { readElectronVersionFromProject } from './sync-flatpak-electron.mjs';
import { FLATPAK_BUILD_INFO_EXPORT_SNIPPET } from './write-flatpak-ci-build-info.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const METAINFO = path.join(ROOT, 'flatpak', 'org.coloradomesh.MeshClient.metainfo.xml');
const DESKTOP = path.join(ROOT, 'flatpak', 'org.coloradomesh.MeshClient.desktop');
const MANIFEST = path.join(ROOT, 'org.coloradomesh.MeshClient.yml');
const FLATPAK_WORKFLOW = path.join(ROOT, '.github/workflows/flatpak.yaml');
const CI_WORKFLOW = path.join(ROOT, '.github/workflows/ci.yaml');
const WRAPPER = path.join(ROOT, 'flatpak', 'mesh-client-wrapper.sh');
const PKG = path.join(ROOT, 'package.json');
const EXPECTED_APP_ID = 'org.coloradomesh.MeshClient';
const EXPECTED_MAIN = 'dist-electron/main/index.js';
const EXPECTED_ELECTRON = '/app/lib/mesh-client/electron/electron';
const SEMVER_PATTERN = /(\d+\.\d+\.\d+)/;

/** Corepack `pnpm@VERSION[+sha512…]` — pre-release suffixes allowed; + integrity hash stripped. */
function pnpmVersionFromPackage(pkg) {
  if (!pkg) return null;
  const spec = pkg.packageManager;
  if (typeof spec !== 'string' || !spec.startsWith('pnpm@')) return null;
  const raw = spec.slice('pnpm@'.length);
  const version = raw.split('+', 1)[0];
  if (!/^\d+\.\d+\.\d+/.test(version)) return null;
  return version;
}

function loadPackageJson() {
  if (!fs.existsSync(PKG)) return null;
  try {
    return JSON.parse(fs.readFileSync(PKG, 'utf8'));
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    console.error(
      `check-flatpak: Failed to parse package.json or missing version field (${detail})`,
    );
    process.exit(1);
  }
}

const PKG_JSON = loadPackageJson();

function checkMetainfoVersionMatchesPackage(pkg) {
  const violations = [];
  if (!fs.existsSync(METAINFO) || !pkg) return violations;

  const pkgVersion = pkg.version;
  if (typeof pkgVersion !== 'string' || !pkgVersion) {
    violations.push({
      file: path.relative(ROOT, PKG),
      message: 'package.json is missing a valid "version" field',
    });
    return violations;
  }
  const xml = fs.readFileSync(METAINFO, 'utf8');
  const rel = path.relative(ROOT, METAINFO);

  const m = xml.match(/<release\s+version="([^"]+)"/);
  if (!m) {
    violations.push({
      file: rel,
      message: '<releases> has no <release> entries — run `pnpm run release` or add one manually',
    });
    return violations;
  }

  if (m[1] !== pkgVersion) {
    violations.push({
      file: rel,
      message: metainfoVersionMismatchMessage(m[1], pkgVersion),
    });
  }
  return violations;
}

function checkMetainfoAppId() {
  const violations = [];
  if (!fs.existsSync(METAINFO)) return violations;

  const xml = fs.readFileSync(METAINFO, 'utf8');
  const m = xml.match(/<id>([^<]+)<\/id>/);
  if (!m) {
    violations.push({ file: path.relative(ROOT, METAINFO), message: 'missing <id> element' });
    return violations;
  }
  if (m[1] !== EXPECTED_APP_ID) {
    violations.push({
      file: path.relative(ROOT, METAINFO),
      message: `<id> is "${m[1]}", expected "${EXPECTED_APP_ID}"`,
    });
  }
  return violations;
}

function checkManifestAppId() {
  const violations = [];
  if (!fs.existsSync(MANIFEST)) {
    violations.push({ file: 'org.coloradomesh.MeshClient.yml', message: 'manifest file missing' });
    return violations;
  }

  const yaml = fs.readFileSync(MANIFEST, 'utf8');
  const m = yaml.match(/^app-id:\s*(.+)$/m);
  if (!m) {
    violations.push({ file: 'org.coloradomesh.MeshClient.yml', message: 'missing app-id field' });
    return violations;
  }
  if (m[1].trim() !== EXPECTED_APP_ID) {
    violations.push({
      file: 'org.coloradomesh.MeshClient.yml',
      message: `app-id is "${m[1].trim()}", expected "${EXPECTED_APP_ID}"`,
    });
  }
  return violations;
}

function electronVersionFromPackage(pkg) {
  const locked = readElectronVersionFromProject(PKG);
  if (locked) return locked;
  if (!pkg) return null;
  const spec = pkg.devDependencies?.electron ?? pkg.dependencies?.electron;
  if (typeof spec !== 'string') return null;
  const m = spec.match(SEMVER_PATTERN);
  return m?.[1] ?? null;
}

function checkManifestPnpmVersion(pkg) {
  const violations = [];
  if (!fs.existsSync(MANIFEST)) return violations;

  const yaml = fs.readFileSync(MANIFEST, 'utf8');
  const rel = path.relative(ROOT, MANIFEST);
  const pnpmVersion = pnpmVersionFromPackage(pkg);

  // Offline Flatpak builds cannot re-verify trustPolicy / supply-chain policies against npm.
  violations.push(...offlinePnpmEnvContractViolations(yaml, rel));

  if (!pnpmVersion) return violations;

  const releaseUrlPrefix = `pnpm/pnpm/releases/download/v${pnpmVersion}/`;
  if (!yaml.includes(releaseUrlPrefix)) {
    violations.push({
      file: rel,
      message: `manifest pnpm standalone URLs must match package.json packageManager (${pnpmVersion}); offline install fetches @pnpm/exe when versions differ`,
    });
  }

  // pnpm 11+ ships tar.gz with root-level `pnpm` + `dist/`. flatpak-builder defaults to
  // strip-components:1, which discards the binary (only dist/ contents remain under dest).
  if (yaml.includes('pnpm-linux-') && yaml.includes('.tar.gz')) {
    const pnpmArchiveBlocks = yaml
      .split(/^\s*- type: archive\s*$/m)
      .filter((block) => /pnpm-linux-.*\.tar\.gz/.test(block));
    for (const block of pnpmArchiveBlocks) {
      if (!/strip-components:\s*0\b/.test(block)) {
        violations.push({
          file: rel,
          message:
            'pnpm linux tar.gz archive sources must set strip-components: 0 (default 1 drops root-level pnpm binary)',
        });
        break;
      }
    }
  }

  // The standalone wrapper requires dist/pnpm.mjs beside .pnpm-bin/pnpm.
  if (!/cp\s+-a\s+pnpm-vendor\/dist\s+\/run\/build\/mesh-client\/\.pnpm-bin\/dist\b/.test(yaml)) {
    violations.push({
      file: rel,
      message:
        'manifest must copy pnpm-vendor/dist into .pnpm-bin/dist (pnpm 11+ wrapper needs dist/pnpm.mjs)',
    });
  }

  return violations;
}

function checkFlatpakWorkflowStoreVersion(pkg) {
  const violations = [];
  if (!fs.existsSync(FLATPAK_WORKFLOW) || !pkg) return violations;

  const expected = storeVersionFromPackageManager(pkg.packageManager);
  if (!expected) return violations;

  const yaml = fs.readFileSync(FLATPAK_WORKFLOW, 'utf8');
  violations.push(...flatpakWorkflowStoreVersionViolations(yaml, expected));

  // CI installs the same pin for check:flatpak-offline-pnpm — must also force-reinstall.
  if (fs.existsSync(CI_WORKFLOW)) {
    const ciYaml = fs.readFileSync(CI_WORKFLOW, 'utf8');
    violations.push(
      ...flatpakWorkflowGeneratorInstallViolations(ciYaml, '.github/workflows/ci.yaml'),
    );
  }

  return violations;
}

function checkManifestStagesElectronBeforeRebuild() {
  const violations = [];
  if (!fs.existsSync(MANIFEST)) return violations;

  const yaml = fs.readFileSync(MANIFEST, 'utf8');
  const rel = path.relative(ROOT, MANIFEST);

  if (!yaml.includes('node scripts/flatpak-stage-electron.mjs')) {
    violations.push({
      file: rel,
      message:
        'manifest must run flatpak-stage-electron.mjs before rebuild (offline electron-prebuilt → node_modules/electron/dist)',
    });
  }

  const stageIdx = yaml.indexOf('node scripts/flatpak-stage-electron.mjs');
  const rebuildIdx = yaml.indexOf('pnpm run rebuild');
  if (stageIdx !== -1 && rebuildIdx !== -1 && stageIdx > rebuildIdx) {
    violations.push({
      file: rel,
      message: 'flatpak-stage-electron.mjs must run before pnpm run rebuild',
    });
  }

  return violations;
}

/**
 * Reject broad host home access in the Flatpak manifest and require the scoped
 * Reticulum config-path grants plus portal-backed file chooser access.
 * @param {string} yaml
 * @param {string} rel
 * @returns {{ file: string, message: string }[]}
 */
export function manifestFilesystemPermissionViolations(yaml, rel) {
  const violations = [];
  const lines = String(yaml)
    .split(/\r?\n/)
    .map((line) => line.trim());
  const broadHostTargets = new Set(['home', 'host', 'host-os', 'host-resolv']);
  const grantsBroadHost = lines.some((line) => {
    if (!line.startsWith('- --filesystem=')) return false;
    const value = line.slice('- --filesystem='.length);
    const target = value.split(':', 1)[0];
    return broadHostTargets.has(target);
  });
  if (grantsBroadHost) {
    violations.push({
      file: rel,
      message:
        'manifest must not grant broad host access (--filesystem=home); use scoped Reticulum config paths and XDG portal access',
    });
  }
  for (const required of [
    '--filesystem=~/.reticulum:ro',
    '--filesystem=~/.config/reticulum:ro',
    '--filesystem=~/.config/rsReticulum:ro',
    '--filesystem=~/.rsReticulum:ro',
    '--env=GTK_USE_PORTAL=1',
  ]) {
    if (!lines.includes(`- ${required}`)) {
      violations.push({
        file: rel,
        message: `manifest finish-args must include ${required} for scoped Reticulum config/portal access`,
      });
    }
  }
  return violations;
}

function checkManifestBranchAndElectronPayload(pkg) {
  const violations = [];
  if (!fs.existsSync(MANIFEST)) return violations;

  const yaml = fs.readFileSync(MANIFEST, 'utf8');
  const rel = path.relative(ROOT, MANIFEST);
  const electronVersion = electronVersionFromPackage(pkg);

  if (!/^branch:\s*stable\s*$/m.test(yaml)) {
    violations.push({
      file: rel,
      message: 'expected branch: stable (CI bundles should not publish master refs)',
    });
  }

  if (!yaml.includes('electron-prebuilt /app/lib/mesh-client/electron')) {
    violations.push({
      file: rel,
      message: 'manifest must install electron-prebuilt into the app (zypak needs Chromium)',
    });
  }

  if (electronVersion) {
    const releaseUrlPrefix = `electron/electron/releases/download/v${electronVersion}/`;
    if (!yaml.includes(releaseUrlPrefix)) {
      violations.push({
        file: rel,
        message: `manifest electron archive URLs must match package.json electron version ${electronVersion}`,
      });
    }
    if (
      !yaml.includes(`electron-v${electronVersion}-linux-x64.zip`) ||
      !yaml.includes(`electron-v${electronVersion}-linux-arm64.zip`)
    ) {
      violations.push({
        file: rel,
        message: `manifest must vendor electron-v${electronVersion}-linux-{x64,arm64}.zip (offline; pnpm --ignore-scripts)`,
      });
    }
  }
  // Electron zips keep `electron`, `locales/` and `resources/` at the archive root.
  // flatpak-builder defaults to strip-components:1, which flattens locales/*.pak and
  // resources/default_app.asar into dest; Chromium's ResourceBundle init then fails and
  // the browser process exits 1 with no output.
  const electronArchiveBlocks = yaml
    .split(/^\s*- type: archive\s*$/m)
    .filter((block) => /electron-v[\d.]+-linux-(?:x64|arm64)\.zip/.test(block));
  for (const block of electronArchiveBlocks) {
    if (!/strip-components:\s*0\b/.test(block)) {
      violations.push({
        file: rel,
        message:
          'electron zip archive sources must set strip-components: 0 (default 1 flattens locales/ and resources/, Electron then exits 1)',
      });
      break;
    }
  }

  if (!yaml.includes('resources /app/lib/mesh-client/')) {
    violations.push({
      file: rel,
      message: 'manifest must install resources/ for runtime icon paths',
    });
  }

  if (!yaml.includes('ELECTRON_OZONE_PLATFORM_HINT=auto')) {
    violations.push({
      file: rel,
      message: 'manifest finish-args must set ELECTRON_OZONE_PLATFORM_HINT=auto for Wayland/X11',
    });
  }

  if (!yaml.includes('--allow=bluetooth')) {
    violations.push({
      file: rel,
      message: 'manifest finish-args must include --allow=bluetooth for BLE (AF_BLUETOOTH)',
    });
  }

  if (!yaml.includes('--system-talk-name=org.bluez')) {
    violations.push({
      file: rel,
      message:
        'manifest finish-args must include --system-talk-name=org.bluez for BlueZ D-Bus pairing/GATT',
    });
  }

  violations.push(...manifestFilesystemPermissionViolations(yaml, rel));

  return violations;
}

function checkManifestReticulumSidecarPayload() {
  const violations = [];
  if (!fs.existsSync(MANIFEST)) return violations;

  const yaml = fs.readFileSync(MANIFEST, 'utf8');
  const rel = path.relative(ROOT, MANIFEST);

  if (!yaml.includes('cp -a dist dist-electron node_modules resources /app/lib/mesh-client/')) {
    violations.push({
      file: rel,
      message:
        'manifest must copy resources/ into /app/lib/mesh-client/ (Reticulum sidecar under resources/reticulum-sidecar/)',
    });
  }

  // Flatpak must force +x after copy — GitHub artifact downloads strip execute bits (#1044).
  if (
    !yaml.includes(
      'chmod 755 /app/lib/mesh-client/resources/reticulum-sidecar/mesh-client-reticulum',
    ) &&
    !yaml.includes(
      'install -Dm755 /app/lib/mesh-client/resources/reticulum-sidecar/mesh-client-reticulum',
    )
  ) {
    violations.push({
      file: rel,
      message:
        'manifest must chmod 755 (or install -Dm755) the Reticulum sidecar under /app/lib/mesh-client/resources/reticulum-sidecar/',
    });
  }

  return violations;
}

function checkWrapperLaunchPaths() {
  const violations = [];
  if (!fs.existsSync(WRAPPER)) {
    violations.push({ file: path.relative(ROOT, WRAPPER), message: 'wrapper script missing' });
    return violations;
  }

  return wrapperLaunchContractViolations(
    fs.readFileSync(WRAPPER, 'utf8'),
    path.relative(ROOT, WRAPPER),
  );
}

/**
 * Launch-path contract for `flatpak/mesh-client-wrapper.sh`. Exported so a test can mutate
 * the real script and prove each rule fails.
 *
 * @param {string} sh
 * @param {string} rel
 * @returns {{ file: string, message: string }[]}
 */
export function wrapperLaunchContractViolations(sh, rel) {
  const violations = [];

  if (!sh.includes(EXPECTED_MAIN)) {
    violations.push({
      file: rel,
      message: `wrapper must reference ${EXPECTED_MAIN} (package.json "main") for preflight`,
    });
  }

  if (!sh.includes('mkdir -p "$TMPDIR"')) {
    violations.push({
      file: rel,
      message: 'wrapper must mkdir -p TMPDIR under XDG_RUNTIME_DIR/app/$FLATPAK_ID',
    });
  }

  if (!sh.includes('CHROME_WRAPPER=/app/bin/mesh-client')) {
    violations.push({
      file: rel,
      message: 'wrapper must set CHROME_WRAPPER=/app/bin/mesh-client for zypak re-exec',
    });
  }

  if (!sh.includes('--disable-setuid-sandbox')) {
    violations.push({
      file: rel,
      message: 'wrapper must pass --disable-setuid-sandbox (zypak owns Chromium sandboxing)',
    });
  }

  if (!sh.includes('XDG_SESSION_TYPE') || !sh.includes('--ozone-platform-hint=wayland')) {
    violations.push({
      file: rel,
      message: 'wrapper must pass --ozone-platform-hint=wayland when XDG_SESSION_TYPE is wayland',
    });
  }

  if (!/exec zypak-wrapper[^\n]* \. "\$@"/.test(sh)) {
    violations.push({
      file: rel,
      message: 'wrapper must launch via zypak-wrapper … . "$@" from APP_ROOT (package.json dir)',
    });
  }

  if (!sh.includes('No usable sandbox!')) {
    violations.push({
      file: rel,
      message:
        'wrapper must detect Chromium "No usable sandbox!" fatal and retry with --no-sandbox on hardened hosts',
    });
  }

  // Root-run containers (CI's flatpak-builder image, homelab hosts): Chromium cannot create
  // a sandbox there. Do not silently drop it — the renderer fetches peer-controlled content
  // (Nomad media) and the outer Flatpak sandbox still grants device/network/BlueZ plus
  // scoped read-only Reticulum config access.
  if (!/(?:^|\n)\s*if \[ "\$\(id -u\)" = "0" \]/.test(sh)) {
    violations.push({
      file: rel,
      message:
        'wrapper must detect a root launch (id -u = 0) and refuse it instead of running unsandboxed',
    });
  }

  if (/electron_args="\$\{electron_args\} --no-sandbox"/.test(sh)) {
    violations.push({
      file: rel,
      message:
        'wrapper must not auto-add --no-sandbox to electron_args; a root launch must opt in via MESH_CLIENT_NO_SANDBOX=1',
    });
  }

  if (!/MESH_CLIENT_NO_SANDBOX/.test(sh)) {
    violations.push({
      file: rel,
      message: 'wrapper must keep the explicit MESH_CLIENT_NO_SANDBOX=1 escape hatch',
    });
  }

  if (/grep\s+-[A-Za-z]*[^\n]*Running as root without --no-sandbox/.test(sh)) {
    violations.push({
      file: rel,
      message:
        'wrapper must not auto-retry a root launch with --no-sandbox; require the explicit opt-in',
    });
  }

  // POSIX sh: `$?` after `fi` is always 0, so the failure code must be captured in the
  // else branch or the wrapper reports success after a crash.
  if (!/else\s*\n\s*retry_code=\$\?/.test(sh)) {
    violations.push({
      file: rel,
      message: 'wrapper must capture the first-attempt exit code inside the else branch',
    });
  }

  if (!/exec zypak-wrapper[^\n]*--no-sandbox[^\n]* \. "\$@"/.test(sh)) {
    violations.push({
      file: rel,
      message:
        'wrapper must exec zypak-wrapper with --no-sandbox fallback when user namespaces are blocked',
    });
  }

  if (sh.includes('dist-electron/main/index.js "$@"')) {
    violations.push({
      file: rel,
      message:
        'wrapper must not pass dist-electron/main/index.js as argv; launch with "." from APP_ROOT',
    });
  }

  if (!sh.includes(EXPECTED_ELECTRON) && !sh.includes('${APP_ROOT}/electron/electron')) {
    violations.push({
      file: rel,
      message: `wrapper must invoke bundled Chromium at ${EXPECTED_ELECTRON}`,
    });
  }

  if (sh.includes('dist-electron/main.js')) {
    violations.push({
      file: rel,
      message: 'wrapper must not reference dist-electron/main.js (file does not exist)',
    });
  }

  if (sh.includes('/app/electron/electron')) {
    violations.push({
      file: rel,
      message:
        'wrapper must not reference /app/electron/electron (Electron is under lib/mesh-client)',
    });
  }

  if (!sh.includes('MESH_CLIENT_DISABLE_GPU')) {
    violations.push({
      file: rel,
      message:
        'wrapper must set MESH_CLIENT_DISABLE_GPU for vmwgfx (virtualized) stacks where Mesa DRI is missing',
    });
  }

  if (!sh.includes('DRIVER=vmwgfx')) {
    violations.push({
      file: rel,
      message: 'wrapper must detect vmwgfx via /sys/class/drm card device uevent',
    });
  }

  if (!sh.includes('--disable-gpu')) {
    violations.push({
      file: rel,
      message:
        'wrapper must pass --disable-gpu to Electron when MESH_CLIENT_DISABLE_GPU=1 (Chromium startup flags)',
    });
  }

  if (!sh.includes('MESH_CLIENT_ENABLE_GPU')) {
    violations.push({
      file: rel,
      message: 'wrapper must allow MESH_CLIENT_ENABLE_GPU=1 to opt out of vmwgfx GPU disable',
    });
  }

  if (!sh.includes('MESH_CLIENT_DISABLE_GPU:-}" != "0"')) {
    violations.push({
      file: rel,
      message: 'wrapper must allow MESH_CLIENT_DISABLE_GPU=0 to opt out of vmwgfx auto-detection',
    });
  }

  if (sh.includes('uname -m') && (sh.includes('aarch64') || sh.includes('arm64'))) {
    violations.push({
      file: rel,
      message:
        'wrapper must not disable GPU by CPU arch only; aarch64 and x86_64 should use the same graphics defaults',
    });
  }

  return violations;
}

function checkDesktopStartupWMClass(pkg) {
  const violations = [];
  if (!fs.existsSync(DESKTOP) || !pkg) return violations;

  const pkgName = pkg.name;
  if (typeof pkgName !== 'string' || !pkgName) {
    violations.push({
      file: path.relative(ROOT, PKG),
      message: 'package.json is missing a valid "name" field',
    });
    return violations;
  }
  const desktop = fs.readFileSync(DESKTOP, 'utf8');
  const rel = path.relative(ROOT, DESKTOP);

  const m = desktop.match(/^StartupWMClass=(.+)$/m);
  if (!m) {
    violations.push({ file: rel, message: 'missing StartupWMClass entry' });
    return violations;
  }
  if (m[1].trim() !== pkgName) {
    violations.push({
      file: rel,
      message: `StartupWMClass is "${m[1].trim()}", expected "${pkgName}" (package.json name — the WM_CLASS Electron emits under Flatpak/zypak)`,
    });
  }
  return violations;
}

/**
 * @param {unknown} doc
 * @param {string} fileLabel
 * @returns {{ file: string, message: string }[]}
 */
export function manifestCiBuildInfoExportViolations(doc, fileLabel) {
  const violations = [];
  const modules = doc && typeof doc === 'object' && !Array.isArray(doc) ? doc.modules : null;
  if (!Array.isArray(modules)) {
    violations.push({
      file: fileLabel,
      message: 'manifest must define a modules array',
    });
    return violations;
  }
  const meshModule = modules.find(
    (m) => m && typeof m === 'object' && !Array.isArray(m) && m.name === 'mesh-client',
  );
  if (!meshModule) {
    violations.push({
      file: fileLabel,
      message: 'manifest must include a mesh-client module',
    });
    return violations;
  }
  const commands = meshModule['build-commands'];
  if (!Array.isArray(commands) || !commands.every((c) => typeof c === 'string')) {
    violations.push({
      file: fileLabel,
      message: 'mesh-client module must define build-commands as a string array',
    });
    return violations;
  }
  const joined = commands.join('\n');
  for (const line of FLATPAK_BUILD_INFO_EXPORT_SNIPPET.split('\n')) {
    if (!joined.includes(line)) {
      violations.push({
        file: fileLabel,
        message: `manifest build must export MESH_CLIENT_BUILD_INFO from flatpak/ci-build-info.json (missing: ${line})`,
      });
      break;
    }
  }
  return violations;
}

/**
 * True when a step `run` script performs an executable (non-comment) `cp -a`
 * whose source is `/var/lib/flatpak` (or a `for` loop variable over that dir /
 * `$HOME/.local/share/flatpak`). Commented-out decoys and unrelated copies must
 * not satisfy the gate.
 *
 * @param {string} run
 * @returns {boolean}
 */
export function flatpakStepRunCopiesImageRuntimes(run) {
  if (typeof run !== 'string' || !run) return false;
  const activeLines = run
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));
  if (activeLines.length === 0) return false;

  /** @type {Set<string>} */
  const loopVarsOverFlatpak = new Set();
  for (const line of activeLines) {
    // for d in /var/lib/flatpak "$HOME/.local/share/flatpak"; do
    const forMatch = /^for\s+([A-Za-z_][A-Za-z0-9_]*)\s+in\b(.*)$/.exec(line);
    if (!forMatch) continue;
    const list = forMatch[2] ?? '';
    if (
      list.includes('/var/lib/flatpak') ||
      list.includes('$HOME/.local/share/flatpak') ||
      list.includes('${HOME}/.local/share/flatpak')
    ) {
      loopVarsOverFlatpak.add(forMatch[1] ?? '');
    }
  }

  for (const line of activeLines) {
    // cp -a SOURCE DEST… (start of line or after a shell separator)
    const cpMatch = /(?:^|[;|&])\s*cp\s+-a\s+(\S+)/.exec(`;${line}`);
    if (!cpMatch?.[1]) continue;
    const src = cpMatch[1].replace(/^["']|["']$/g, '');
    if (
      src === '/var/lib/flatpak' ||
      src === '$HOME/.local/share/flatpak' ||
      src === '${HOME}/.local/share/flatpak'
    ) {
      return true;
    }
    const varMatch = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(src);
    if (varMatch?.[1] && loopVarsOverFlatpak.has(varMatch[1])) {
      return true;
    }
  }
  return false;
}

/**
 * @param {unknown} doc
 * @param {string} fileLabel
 * @returns {{ file: string, message: string }[]}
 */
/**
 * Per-step facts for the Flatpak test-build workflow contract.
 *
 * @param {unknown} step
 * @returns {{
 *   buildInfoWriter: boolean,
 *   runtimeWritableCopy: boolean,
 *   dispatchRename: boolean,
 *   archNamedBundle: boolean,
 *   deferredUpload: boolean,
 *   directFlatpakUpload: boolean,
 * }}
 */
/** @param {unknown} step @param {string} run */
function flatpakStepDispatchRename(step, run) {
  return (
    /(?:^|\n)\s*node\s+scripts\/rename-test-build-artifacts\.mjs\b/.test(run) &&
    /(?:^|\s)--flatpak\b/.test(run) &&
    typeof step.if === 'string' &&
    step.if.includes('workflow_dispatch')
  );
}

/** @param {unknown} step @param {string} run */
function flatpakStepArchNamedBundle(step, run) {
  return (
    typeof step.name === 'string' &&
    step.name.includes('Name Flatpak bundle for direct download') &&
    run.includes('FLATPAK_ARCH')
  );
}

/** @param {unknown} step @param {Record<string, unknown> | null} withBlock */
function flatpakStepDefersUpload(step, withBlock) {
  return (
    typeof step.uses === 'string' &&
    step.uses.includes('flatpak-builder') &&
    withBlock !== null &&
    (withBlock['upload-artifact'] === false || withBlock['upload-artifact'] === 'false')
  );
}

/** @param {unknown} step @param {Record<string, unknown> | null} withBlock */
function flatpakStepIsDirectUpload(step, withBlock) {
  return (
    typeof step.uses === 'string' &&
    step.uses.includes('upload-artifact@') &&
    withBlock !== null &&
    (withBlock.archive === false || withBlock.archive === 'false') &&
    typeof withBlock.path === 'string' &&
    withBlock.path.includes('flatpak_bundle.outputs.bundle')
  );
}

/**
 * Per-step facts for the Flatpak test-build workflow contract.
 *
 * @param {unknown} step
 * @returns {{
 *   buildInfoWriter: boolean,
 *   runtimeWritableCopy: boolean,
 *   dispatchRename: boolean,
 *   archNamedBundle: boolean,
 *   deferredUpload: boolean,
 *   directFlatpakUpload: boolean,
 * }}
 */
function flatpakTestBuildStepFacts(step) {
  if (!step || typeof step !== 'object' || Array.isArray(step)) {
    return {
      buildInfoWriter: false,
      runtimeWritableCopy: false,
      dispatchRename: false,
      archNamedBundle: false,
      deferredUpload: false,
      directFlatpakUpload: false,
    };
  }
  const run = typeof step.run === 'string' ? step.run : '';
  const withBlock =
    step.with && typeof step.with === 'object' && !Array.isArray(step.with) ? step.with : null;
  return {
    buildInfoWriter: /(?:^|\n)\s*node\s+scripts\/write-flatpak-ci-build-info\.mjs\b/.test(run),
    // Overlayfs EXDEV: require an executable (non-comment) cp -a of the image runtimes.
    runtimeWritableCopy: flatpakStepRunCopiesImageRuntimes(run),
    dispatchRename: flatpakStepDispatchRename(step, run),
    archNamedBundle: flatpakStepArchNamedBundle(step, run),
    deferredUpload: flatpakStepDefersUpload(step, withBlock),
    directFlatpakUpload: flatpakStepIsDirectUpload(step, withBlock),
  };
}

/**
 * @param {unknown[]} steps
 * @returns {{
 *   sawBuildInfoWriter: boolean,
 *   sawRuntimeWritableCopy: boolean,
 *   sawDeferredUpload: boolean,
 *   sawDispatchRename: boolean,
 *   sawArchNamedBundle: boolean,
 *   sawDirectFlatpakUpload: boolean,
 *   builderStepIndex: number,
 *   runtimeCopyStepIndex: number,
 * }}
 */
function collectFlatpakTestBuildFacts(steps) {
  const facts = {
    sawBuildInfoWriter: false,
    sawRuntimeWritableCopy: false,
    sawDeferredUpload: false,
    sawDispatchRename: false,
    sawArchNamedBundle: false,
    sawDirectFlatpakUpload: false,
    builderStepIndex: -1,
    runtimeCopyStepIndex: -1,
  };
  for (let i = 0; i < steps.length; i += 1) {
    const stepFacts = flatpakTestBuildStepFacts(steps[i]);
    facts.sawBuildInfoWriter ||= stepFacts.buildInfoWriter;
    facts.sawDispatchRename ||= stepFacts.dispatchRename;
    facts.sawArchNamedBundle ||= stepFacts.archNamedBundle;
    facts.sawDirectFlatpakUpload ||= stepFacts.directFlatpakUpload;
    if (stepFacts.runtimeWritableCopy) {
      facts.sawRuntimeWritableCopy = true;
      if (facts.runtimeCopyStepIndex === -1) facts.runtimeCopyStepIndex = i;
    }
    if (stepFacts.deferredUpload) {
      facts.sawDeferredUpload = true;
      facts.builderStepIndex = i;
    }
  }
  return facts;
}

/** @param {ReturnType<typeof collectFlatpakTestBuildFacts>} facts */
function flatpakTestBuildViolations(facts, fileLabel) {
  const violations = [];
  if (!facts.sawBuildInfoWriter) {
    violations.push({
      file: fileLabel,
      message:
        'flatpak.yaml must write flatpak/ci-build-info.json via write-flatpak-ci-build-info.mjs',
    });
  }
  if (!facts.sawRuntimeWritableCopy) {
    violations.push({
      file: fileLabel,
      message:
        'flatpak.yaml must copy image Flatpak runtimes into a writable layer before flatpak-builder (overlayfs EXDEV / Invalid cross-device link)',
    });
  } else if (
    facts.builderStepIndex !== -1 &&
    (facts.runtimeCopyStepIndex === -1 || facts.runtimeCopyStepIndex > facts.builderStepIndex)
  ) {
    violations.push({
      file: fileLabel,
      message:
        'flatpak.yaml must copy image Flatpak runtimes into a writable layer before flatpak-builder',
    });
  }
  if (!facts.sawDeferredUpload) {
    violations.push({
      file: fileLabel,
      message:
        'flatpak-builder must set upload-artifact: false so smoke/rename can run before a single upload',
    });
  }
  if (!facts.sawDispatchRename) {
    violations.push({
      file: fileLabel,
      message:
        'flatpak.yaml must rename dispatch bundles with rename-test-build-artifacts.mjs --flatpak gated on workflow_dispatch',
    });
  }
  if (!facts.sawArchNamedBundle) {
    violations.push({
      file: fileLabel,
      message:
        'flatpak.yaml must arch-suffix the bundle basename before archive:false upload (unique per matrix arch)',
    });
  }
  if (!facts.sawDirectFlatpakUpload) {
    violations.push({
      file: fileLabel,
      message:
        'flatpak.yaml must upload the named bundle with upload-artifact archive: false for direct UI download',
    });
  }
  return violations;
}

export function flatpakWorkflowTestBuildContractViolations(doc, fileLabel) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return [{ file: fileLabel, message: 'flatpak.yaml must parse to a mapping' }];
  }

  const runName = typeof doc['run-name'] === 'string' ? doc['run-name'] : '';
  const violations = [];
  if (!runName.includes('Build Flatpak (no release)')) {
    violations.push({
      file: fileLabel,
      message:
        'flatpak.yaml run-name / labels must include Build Flatpak (no release) for workflow_dispatch',
    });
  }

  const jobs = doc.jobs;
  if (!jobs || typeof jobs !== 'object' || Array.isArray(jobs)) {
    violations.push({ file: fileLabel, message: 'flatpak.yaml must define jobs' });
    return violations;
  }
  const flatpakJob = jobs.flatpak;
  if (!flatpakJob || typeof flatpakJob !== 'object' || Array.isArray(flatpakJob)) {
    violations.push({ file: fileLabel, message: 'flatpak.yaml must define a flatpak job' });
    return violations;
  }
  const steps = flatpakJob.steps;
  if (!Array.isArray(steps)) {
    violations.push({ file: fileLabel, message: 'flatpak job must define steps' });
    return violations;
  }

  const facts = collectFlatpakTestBuildFacts(steps);
  return [...violations, ...flatpakTestBuildViolations(facts, fileLabel)];
}

/**
 * The in-sandbox launch smoke must fail closed on a crash, keep its pass/fail rule in one
 * unit-tested place, and opt in explicitly to the root-container launch. An inline rule
 * previously fell through to `exit 0` for any exit code other than 1-with-tiny-output,
 * which recorded an Electron "Running as root without --no-sandbox" fatal (exit 133,
 * SIGTRAP) as a pass for weeks.
 *
 * @param {unknown} doc
 * @param {string} fileLabel
 * @returns {{ file: string, message: string }[]}
 */
export function flatpakWorkflowSmokeContractViolations(doc, fileLabel) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return [{ file: fileLabel, message: 'flatpak.yaml must parse to a mapping' }];
  }
  const jobs = doc.jobs;
  if (!jobs || typeof jobs !== 'object' || Array.isArray(jobs)) {
    return [{ file: fileLabel, message: 'flatpak.yaml must define jobs' }];
  }
  const flatpakJob = jobs.flatpak;
  const steps =
    flatpakJob && typeof flatpakJob === 'object' && Array.isArray(flatpakJob.steps)
      ? flatpakJob.steps
      : [];
  const smokeStep = steps.find(
    (step) =>
      step &&
      typeof step === 'object' &&
      !Array.isArray(step) &&
      step.name === 'Smoke test Flatpak install',
  );
  if (!smokeStep) {
    return [
      { file: fileLabel, message: 'flatpak job must define a "Smoke test Flatpak install" step' },
    ];
  }

  const run = stripRunCommentLines(typeof smokeStep.run === 'string' ? smokeStep.run : '');
  const violations = [];
  if (!/node\s+scripts\/flatpak-smoke-verdict\.mjs/.test(run)) {
    violations.push({
      file: fileLabel,
      message:
        'Flatpak smoke must delegate its pass/fail rule to scripts/flatpak-smoke-verdict.mjs (unit-tested) instead of inline greps',
    });
  }
  if (!/--exit-code\b/.test(run)) {
    violations.push({
      file: fileLabel,
      message: 'Flatpak smoke must pass the captured exit code via --exit-code',
    });
  }
  if (!/\bcode=\$\?/.test(run)) {
    violations.push({
      file: fileLabel,
      message: 'Flatpak smoke must capture the timeout exit code before deciding',
    });
  }
  if (/-lt\s+200/.test(run)) {
    violations.push({
      file: fileLabel,
      message:
        'Flatpak smoke must not size-sniff output (-lt 200); exit code plus output verdict decides',
    });
  }
  if (/(?:^|\n)\s*exit\s+0\b/.test(run)) {
    violations.push({
      file: fileLabel,
      message:
        'Flatpak smoke must not exit 0 inline; every early exit must fail closed through the verdict module',
    });
  }
  // The builder container is uid 0. Root launches are refused by the wrapper (no silent
  // sandbox drop), so this smoke is the one explicit opt-in — and it must stay explicit.
  if (!/--env=MESH_CLIENT_NO_SANDBOX=1/.test(run)) {
    violations.push({
      file: fileLabel,
      message:
        'Flatpak smoke must launch with --env=MESH_CLIENT_NO_SANDBOX=1 (explicit root-container opt-in)',
    });
  }
  return violations;
}

/**
 * Drop shell comment-only lines from a workflow `run:` block before evidence matching.
 * YAML block scalars preserve `# ...` lines, so a commented-out command must not satisfy
 * a contract gate (review finding on the Flatpak sidecar smoke).
 * @param {string} run
 * @returns {string}
 */
export function stripRunCommentLines(run) {
  return run
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('\n');
}

/**
 * Flatpak MeshCore BLE / Reticulum require an executable sidecar (#1044).
 * Raw GitHub artifact uploads strip +x — workflow must tar-wrap and smoke with test -x.
 * The payload binary is linked against the Flatpak runtime glibc (26.08 = 2.44), so the
 * job must zigbuild to the shared 2.35 floor and assert it (docs/ci-cd.md#linux-sidecar-glibc).
 * A `test -x` alone cannot catch a dynamic-linker abort; the sandbox smoke must execute it.
 *
 * @param {unknown} doc
 * @param {string} fileLabel
 * @returns {{ file: string, message: string }[]}
 */
export function flatpakWorkflowSidecarExecutableContractViolations(doc, fileLabel) {
  const violations = [];
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    violations.push({ file: fileLabel, message: 'flatpak.yaml must parse to a mapping' });
    return violations;
  }

  const jobs = doc.jobs;
  if (!jobs || typeof jobs !== 'object' || Array.isArray(jobs)) {
    violations.push({ file: fileLabel, message: 'flatpak.yaml must define jobs' });
    return violations;
  }

  const sidecarJob = jobs['reticulum-sidecar'];
  if (!sidecarJob || typeof sidecarJob !== 'object' || Array.isArray(sidecarJob)) {
    violations.push({
      file: fileLabel,
      message: 'flatpak.yaml must define a reticulum-sidecar job',
    });
  } else {
    const steps = Array.isArray(sidecarJob.steps) ? sidecarJob.steps : [];
    let sawTarCreate = false;
    let sawTarUpload = false;
    let sawZigbuild = false;
    let sawZigTarget = false;
    let sawGlibcFloorAssert = false;
    for (const step of steps) {
      if (!step || typeof step !== 'object' || Array.isArray(step)) continue;
      const run = stripRunCommentLines(typeof step.run === 'string' ? step.run : '');
      if (/tar\s+-cf\b/.test(run) && /mesh-client-reticulum/.test(run)) {
        sawTarCreate = true;
      }
      if (/cargo\s+zigbuild\b/.test(run) && /mesh-client-reticulum/.test(run)) {
        sawZigbuild = true;
      }
      if (/--zig-target\b/.test(run)) {
        sawZigTarget = true;
      }
      if (
        /check-reticulum-sidecar-glibc\.mjs/.test(run) &&
        /mesh-client-reticulum/.test(run) &&
        !/--zig-target\b/.test(run)
      ) {
        sawGlibcFloorAssert = true;
      }
      const withBlock =
        step.with && typeof step.with === 'object' && !Array.isArray(step.with) ? step.with : null;
      if (
        typeof step.uses === 'string' &&
        step.uses.includes('upload-artifact') &&
        withBlock &&
        typeof withBlock.path === 'string' &&
        withBlock.path.includes('mesh-client-reticulum') &&
        withBlock.path.endsWith('.tar')
      ) {
        sawTarUpload = true;
      }
    }
    if (!sawTarCreate) {
      violations.push({
        file: fileLabel,
        message:
          'reticulum-sidecar job must tar the sidecar binary so execute bits survive artifact upload',
      });
    }
    if (!sawTarUpload) {
      violations.push({
        file: fileLabel,
        message: 'reticulum-sidecar job must upload a .tar artifact (not the raw binary)',
      });
    }
    if (!sawZigbuild || !sawZigTarget) {
      violations.push({
        file: fileLabel,
        message:
          'reticulum-sidecar job must build with cargo zigbuild and resolve the target via --zig-target (glibc 2.35 floor; see docs/ci-cd.md#linux-sidecar-glibc)',
      });
    }
    if (!sawGlibcFloorAssert) {
      violations.push({
        file: fileLabel,
        message:
          'reticulum-sidecar job must assert the staged ELF glibc floor with scripts/check-reticulum-sidecar-glibc.mjs',
      });
    }
  }

  const flatpakJob = jobs.flatpak;
  if (!flatpakJob || typeof flatpakJob !== 'object' || Array.isArray(flatpakJob)) {
    violations.push({ file: fileLabel, message: 'flatpak.yaml must define a flatpak job' });
    return violations;
  }
  const steps = Array.isArray(flatpakJob.steps) ? flatpakJob.steps : [];
  let sawTarExtract = false;
  let sawSmokeExecutable = false;
  let sawSmokeRun = false;
  for (const step of steps) {
    if (!step || typeof step !== 'object' || Array.isArray(step)) continue;
    const run = stripRunCommentLines(typeof step.run === 'string' ? step.run : '');
    if (/tar\s+-xf\b/.test(run) && /mesh-client-reticulum/.test(run)) {
      sawTarExtract = true;
    }
    if (
      /test\s+-x\s+\/app\/lib\/mesh-client\/resources\/reticulum-sidecar\/mesh-client-reticulum/.test(
        run,
      )
    ) {
      sawSmokeExecutable = true;
    }
    if (
      /\/app\/lib\/mesh-client\/resources\/reticulum-sidecar\/mesh-client-reticulum\s+--help\b/.test(
        run,
      )
    ) {
      sawSmokeRun = true;
    }
  }
  if (!sawTarExtract) {
    violations.push({
      file: fileLabel,
      message: 'flatpak job must tar -xf the sidecar artifact into resources/reticulum-sidecar/',
    });
  }
  if (!sawSmokeExecutable) {
    violations.push({
      file: fileLabel,
      message:
        'flatpak smoke must test -x the bundled sidecar (not merely test -f) under /app/lib/mesh-client/resources/reticulum-sidecar/',
    });
  }
  if (!sawSmokeRun) {
    violations.push({
      file: fileLabel,
      message:
        'flatpak smoke must execute the bundled sidecar (--help) inside the sandbox so dynamic-linker/glibc failures fail the build',
    });
  }
  return violations;
}

/**
 * Keep the privileged Flatpak build tied to one reviewed OCI index and require
 * the bare publication job to sign and verify the final release bundle hashes.
 *
 * @param {unknown} doc
 * @param {string} fileLabel
 * @returns {{ file: string, message: string }[]}
 */
export function flatpakWorkflowBuilderProvenanceViolations(doc, fileLabel) {
  const violations = [];
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return [{ file: fileLabel, message: 'flatpak.yaml must parse to a mapping' }];
  }
  const jobs = doc.jobs;
  if (!jobs || typeof jobs !== 'object' || Array.isArray(jobs)) {
    return [{ file: fileLabel, message: 'flatpak.yaml must define jobs' }];
  }

  const flatpakJob = jobs.flatpak;
  if (!flatpakJob || typeof flatpakJob !== 'object' || Array.isArray(flatpakJob)) {
    violations.push({ file: fileLabel, message: 'flatpak.yaml must define a flatpak job' });
  } else {
    const container =
      flatpakJob.container &&
      typeof flatpakJob.container === 'object' &&
      !Array.isArray(flatpakJob.container)
        ? flatpakJob.container
        : null;
    const jobEnv =
      flatpakJob.env && typeof flatpakJob.env === 'object' && !Array.isArray(flatpakJob.env)
        ? flatpakJob.env
        : null;
    if (container?.image !== FLATPAK_BUILDER_IMAGE) {
      violations.push({
        file: fileLabel,
        message: `flatpak job container must equal reviewed OCI index ${FLATPAK_BUILDER_IMAGE}`,
      });
    }
    if (jobEnv?.FLATPAK_BUILDER_IMAGE !== FLATPAK_BUILDER_IMAGE) {
      violations.push({
        file: fileLabel,
        message: 'flatpak job must expose the exact reviewed builder image to provenance checks',
      });
    }
  }

  const publishJob = jobs.publish;
  if (!publishJob || typeof publishJob !== 'object' || Array.isArray(publishJob)) {
    violations.push({ file: fileLabel, message: 'flatpak.yaml must define a publish job' });
    return violations;
  }
  if (publishJob.container !== undefined || publishJob['runs-on'] !== 'ubuntu-latest') {
    violations.push({
      file: fileLabel,
      message: 'Flatpak provenance must be signed and verified on the bare ubuntu-latest publisher',
    });
  }

  const publishEnv =
    publishJob.env && typeof publishJob.env === 'object' && !Array.isArray(publishJob.env)
      ? publishJob.env
      : null;
  if (publishEnv?.FLATPAK_BUILDER_IMAGE !== FLATPAK_BUILDER_IMAGE) {
    violations.push({
      file: fileLabel,
      message: 'publish job must verify the exact reviewed Flatpak builder image',
    });
  }
  const permissions =
    publishJob.permissions &&
    typeof publishJob.permissions === 'object' &&
    !Array.isArray(publishJob.permissions)
      ? publishJob.permissions
      : null;
  for (const permission of ['artifact-metadata', 'attestations', 'id-token']) {
    if (permissions?.[permission] !== 'write') {
      violations.push({
        file: fileLabel,
        message: `publish job must grant ${permission}: write for signed provenance`,
      });
    }
  }

  const steps = Array.isArray(publishJob.steps) ? publishJob.steps : [];
  const predicateIndex = steps.findIndex(
    (step) =>
      step &&
      typeof step === 'object' &&
      !Array.isArray(step) &&
      typeof step.run === 'string' &&
      /(?:^|\n)\s*node\s+scripts\/flatpak-builder-provenance\.mjs\s+write-predicate\b/.test(
        step.run,
      ),
  );
  const attestIndex = steps.findIndex(
    (step) =>
      step &&
      typeof step === 'object' &&
      !Array.isArray(step) &&
      step.uses === FLATPAK_ATTEST_ACTION &&
      step.with?.['subject-path'] === 'flatpak-dist/*.flatpak' &&
      step.with?.['predicate-type'] === FLATPAK_ATTESTATION_PREDICATE_TYPE &&
      step.with?.['predicate-path'] === 'flatpak-builder-predicate.json',
  );
  const verifyIndex = steps.findIndex(
    (step) =>
      step &&
      typeof step === 'object' &&
      !Array.isArray(step) &&
      step.run === 'node scripts/flatpak-builder-provenance.mjs verify-github' &&
      step.env?.ATTESTATION_BUNDLE_PATH ===
        '${{ steps.flatpak_attestation.outputs.bundle-path }}' &&
      step.env?.GH_TOKEN === '${{ secrets.GITHUB_TOKEN }}',
  );
  const uploadIndex = steps.findIndex(
    (step) =>
      step &&
      typeof step === 'object' &&
      !Array.isArray(step) &&
      typeof step.run === 'string' &&
      /(?:^|\n)\s*node\s+scripts\/ci-upload-release-assets\.mjs\b/.test(step.run) &&
      step.run.includes('flatpak-dist/*.flatpak') &&
      step.run.includes('flatpak-dist/mesh-client-flatpak-attestation.sigstore.json'),
  );

  if (predicateIndex < 0) {
    violations.push({ file: fileLabel, message: 'publish job must write the reviewed predicate' });
  }
  if (attestIndex < 0) {
    violations.push({
      file: fileLabel,
      message: `publish job must sign both Flatpaks with ${FLATPAK_ATTEST_ACTION}`,
    });
  }
  if (verifyIndex < 0) {
    violations.push({
      file: fileLabel,
      message: 'publish job must verify signer, source, predicate, and both final bundle digests',
    });
  }
  if (uploadIndex < 0) {
    violations.push({
      file: fileLabel,
      message: 'publish job must attach verified Flatpaks and their Sigstore attestation bundle',
    });
  }
  if (
    predicateIndex >= 0 &&
    attestIndex >= 0 &&
    verifyIndex >= 0 &&
    uploadIndex >= 0 &&
    !(predicateIndex < attestIndex && attestIndex < verifyIndex && verifyIndex < uploadIndex)
  ) {
    violations.push({
      file: fileLabel,
      message: 'Flatpak publication order must be predicate, sign, verify, then release upload',
    });
  }
  return violations;
}

/**
 * Ensure a change to the builder identity or its parity/policy code cannot skip
 * the Flatpak CI job which runs this scanner.
 *
 * @param {unknown} doc
 * @param {string} fileLabel
 * @returns {{ file: string, message: string }[]}
 */
export function flatpakCiPathFilterViolations(doc, fileLabel) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return [{ file: fileLabel, message: 'ci.yaml must parse to a mapping' }];
  }
  const steps = doc.jobs?.changes?.steps;
  const filterStep = Array.isArray(steps) ? steps.find((step) => step?.id === 'filter') : null;
  const filterSource = filterStep?.with?.filters;
  if (typeof filterSource !== 'string') {
    return [{ file: fileLabel, message: 'CI changes job must define parsed path filters' }];
  }
  let parsed;
  try {
    parsed = yaml.load(filterSource);
  } catch (error) {
    return [
      {
        file: fileLabel,
        message: `CI path filters are invalid YAML: ${error instanceof Error ? error.message : String(error)}`,
      },
    ];
  }
  const flatpakPaths = parsed?.flatpak;
  if (!Array.isArray(flatpakPaths)) {
    return [{ file: fileLabel, message: 'CI path filters must define a flatpak list' }];
  }
  const policyJob = doc.jobs?.['policy-scanners'];
  const policySteps = Array.isArray(policyJob?.steps) ? policyJob.steps : [];
  const hasAlwaysOnScanner =
    policyJob?.if === undefined &&
    policySteps.some(
      (step) =>
        step?.if === undefined &&
        typeof step?.run === 'string' &&
        step.run.split('\n').some((line) => line.trim() === 'pnpm run check:flatpak'),
    );
  const violations = [];
  if (!hasAlwaysOnScanner) {
    violations.push({
      file: fileLabel,
      message: 'policy-scanners must run check:flatpak unconditionally',
    });
  }
  const required = [
    '.github/workflows/flatpak.yaml',
    'scripts/flatpak-builder-provenance*.mjs',
    'scripts/run-act.mjs',
  ];
  violations.push(
    ...required
      .filter((entry) => !flatpakPaths.includes(entry))
      .map((entry) => ({
        file: fileLabel,
        message: `flatpak CI path filter must include ${entry}`,
      })),
  );
  return violations;
}

function checkManifestCiBuildInfoExport() {
  const violations = [];
  if (!fs.existsSync(MANIFEST)) return violations;
  const rel = path.relative(ROOT, MANIFEST);
  let doc;
  try {
    doc = yaml.load(fs.readFileSync(MANIFEST, 'utf8'));
  } catch (e) {
    return [
      {
        file: rel,
        message: `failed to parse manifest YAML: ${e instanceof Error ? e.message : String(e)}`,
      },
    ];
  }
  return manifestCiBuildInfoExportViolations(doc, rel);
}

function checkFlatpakWorkflowTestBuildContracts() {
  const violations = [];
  if (!fs.existsSync(FLATPAK_WORKFLOW)) return violations;
  const rel = path.relative(ROOT, FLATPAK_WORKFLOW);
  let doc;
  try {
    doc = yaml.load(fs.readFileSync(FLATPAK_WORKFLOW, 'utf8'));
  } catch (e) {
    return [
      {
        file: rel,
        message: `failed to parse flatpak.yaml: ${e instanceof Error ? e.message : String(e)}`,
      },
    ];
  }
  return [
    ...flatpakWorkflowTestBuildContractViolations(doc, rel),
    ...flatpakWorkflowSmokeContractViolations(doc, rel),
    ...flatpakWorkflowSidecarExecutableContractViolations(doc, rel),
    ...flatpakWorkflowBuilderProvenanceViolations(doc, rel),
  ];
}

function checkFlatpakCiPathFilters() {
  if (!fs.existsSync(CI_WORKFLOW)) return [];
  const rel = path.relative(ROOT, CI_WORKFLOW);
  let doc;
  try {
    doc = yaml.load(fs.readFileSync(CI_WORKFLOW, 'utf8'));
  } catch (error) {
    return [
      {
        file: rel,
        message: `failed to parse ci.yaml: ${error instanceof Error ? error.message : String(error)}`,
      },
    ];
  }
  return flatpakCiPathFilterViolations(doc, rel);
}

function main() {
  const violations = [
    ...checkMetainfoVersionMatchesPackage(PKG_JSON),
    ...checkMetainfoAppId(),
    ...checkManifestAppId(),
    ...checkManifestPnpmVersion(PKG_JSON),
    ...checkFlatpakWorkflowStoreVersion(PKG_JSON),
    ...checkManifestStagesElectronBeforeRebuild(),
    ...checkManifestBranchAndElectronPayload(PKG_JSON),
    ...checkManifestCiBuildInfoExport(),
    ...checkFlatpakWorkflowTestBuildContracts(),
    ...checkFlatpakCiPathFilters(),
    ...checkManifestReticulumSidecarPayload(),
    ...checkWrapperLaunchPaths(),
    ...checkDesktopStartupWMClass(PKG_JSON),
  ];

  if (violations.length === 0) {
    process.exit(0);
  }

  console.error('check-flatpak:\n');
  for (const v of violations) {
    console.error(`  ${v.file}`);
    console.error(`    ${v.message}`);
    console.error('');
  }
  process.exit(1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
