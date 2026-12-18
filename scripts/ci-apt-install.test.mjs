// Regression guard for Linux CI dependency installation.
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

const workflows = [
  '.github/actions/setup-release-toolchain/action.yaml',
  '.github/workflows/e2e.yaml',
  '.github/workflows/e2e-connection-smoke.yaml',
  '.github/workflows/e2e-meshcore-repeaters.yaml',
  '.github/workflows/e2e-meshtastic-chat.yaml',
  '.github/workflows/e2e-panels.yaml',
  '.github/workflows/tests.yaml',
  '.github/workflows/reticulum-sidecar.yaml',
  '.github/workflows/flatpak.yaml',
];

const installers = ['scripts/ci-install-linux-appimage-smoke-deps.sh', ...workflows];

describe('CI apt install policy', () => {
  it('uses the official-Ubuntu-only installer instead of bare apt-get update', () => {
    const script = readFileSync('scripts/ci-apt-install.sh', 'utf8');
    expect(script).toContain('Dir::Etc::sourceparts=-');
    expect(script).toContain('ubuntu.sources');
    expect(script).toContain('tmp_source="${tmp_dir}/ubuntu.sources"');
    expect(script).toContain('tmp_source="${tmp_dir}/sources.list"');
    for (const workflow of installers) {
      const text = readFileSync(workflow, 'utf8');
      expect(text, workflow).not.toMatch(/apt-get update/);
      expect(text, workflow).toContain('ci-apt-install.sh');
    }
  });

  it('pins release tooling jobs to the supported Ubuntu LTS runner', () => {
    const e2e = readFileSync('.github/workflows/e2e.yaml', 'utf8');
    const cut = readFileSync('.github/workflows/cut-release.yaml', 'utf8');
    expect(e2e.slice(e2e.indexOf('\n  release-preflight:'))).toContain('runs-on: ubuntu-24.04');
    expect(cut).toContain('runs-on: ubuntu-24.04');
  });

  it('runs this regression test locally from pre-commit for CI install changes', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    expect(pkg.scripts['check:ci-apt-install']).toContain('scripts/ci-apt-install.test.mjs');
    const hook = readFileSync('.githooks/pre-commit', 'utf8');
    expect(hook).toContain('pnpm run check:ci-apt-install');
    expect(hook).toContain('scripts/ci-apt-install\\.(sh|test\\.mjs)');
  });
});
