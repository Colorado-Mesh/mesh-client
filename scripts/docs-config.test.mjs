// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '..');

function read(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

const pkg = JSON.parse(read('package.json'));
const pnpmPin = /^pnpm@([^+]+)/.exec(pkg.packageManager)?.[1];

describe('package metadata and contributor docs', () => {
  it('keeps the README pnpm prerequisite aligned with packageManager', () => {
    const readme = read('README.md');
    expect(pnpmPin).toBeTruthy();
    expect(readme).toContain(`currently **${pnpmPin}**`);
    expect(readme).toContain(`npm i -g pnpm@${pnpmPin}`);
  });

  it('keeps the Node engine floor aligned with locked dependency requirements', () => {
    expect(pkg.engines.node).toBe('>=24.15.0');
    const devEnv = read('docs/development-environment.md');
    expect(devEnv).toContain('Node.js **24.15.0+**');
    expect(devEnv).not.toContain('Node.js **22.19.0+**');
    expect(read('README.md')).toContain('Node.js 24.15.0+');
  });

  it('does not run an unpinned pnpm dlx only-allow during preinstall', () => {
    expect(pkg.scripts.preinstall).toBe('node scripts/check-package-manager.mjs');
    expect(pkg.scripts.preinstall).not.toContain('pnpm dlx');
    expect(pkg.scripts.preinstall).not.toContain('only-allow');
    const devEnv = read('docs/development-environment.md');
    expect(devEnv).not.toContain('only-allow pnpm');
  });

  it('documents the protected release token model in CI troubleshooting', () => {
    const ciDoc = read('docs/ci-cd.md');
    expect(ciDoc).not.toContain('Ensure `GH_TOKEN` secret is set in repository settings');
    expect(ciDoc).toContain('job-scoped `GITHUB_TOKEN` as `GH_TOKEN`');
    expect(ciDoc).toContain('do **not** add a repository-scoped `GH_TOKEN` secret');
  });

  it('documents the pinned Electron 45 runtime in setup and troubleshooting docs', () => {
    expect(read('docs/development-environment.md')).toContain('Electron **45**');
    expect(read('docs/development-environment.md')).not.toContain('Electron **44**');
    expect(read('docs/troubleshooting.md')).toContain('Electron **45**');
    expect(read('docs/troubleshooting.md')).not.toContain('Electron **44**');
    expect(read('docs/troubleshooting-meshcore.md')).toContain('Electron 45');
    expect(read('docs/troubleshooting-meshcore.md')).not.toContain('Electron 44');
  });
});

describe('diagnostics, localization, and overlay documentation', () => {
  it('describes RF error rows in the health band and count breakdown', () => {
    const diagnostics = read('docs/diagnostics.md');
    expect(diagnostics).not.toContain('≥ 3 routing errors');
    expect(diagnostics).toContain('≥ 3 routing or RF error rows');
    expect(diagnostics).toContain('Routing and RF error rows both contribute');
  });

  it('lists noisy_node in the routing diagnostic priority order', () => {
    const diagnostics = read('docs/diagnostics.md');
    expect(diagnostics).toContain('2. `noisy_node` (error variant');
    expect(diagnostics).toContain('8. `noisy_node` (warning variant');
    expect(diagnostics).toContain('A `noisy_node` warning can therefore be suppressed');
  });

  it('documents boot locale normalization and fresh-database language detection', () => {
    const localization = read('docs/localization.md');
    expect(localization).not.toContain('is left in storage');
    expect(localization).not.toContain('The app does not auto-detect OS/browser language');
    expect(localization).toContain('fresh database detects the system/browser language');
    expect(localization).toContain('`navigator.languages`');
  });

  it('documents the active rsNomad picker-pinned-roots overlay', () => {
    const patchesReadme = read('reticulum-sidecar/patches/README.md');
    expect(patchesReadme).not.toContain('no mesh-client overlay today');
    expect(patchesReadme).not.toContain('with **no** mesh-client overlay');
    expect(patchesReadme).toContain('carries the active `rsNomad-picker-pinned-roots.patch`');
  });
});
