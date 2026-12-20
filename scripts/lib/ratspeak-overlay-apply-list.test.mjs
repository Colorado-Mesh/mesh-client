import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

const listPath = fileURLToPath(new URL('./ratspeak-overlay-apply-list.sh', import.meta.url));
const helperPath = fileURLToPath(new URL('./apply-ratspeak-overlay.sh', import.meta.url));
const updatePath = fileURLToPath(new URL('../update.sh', import.meta.url));

/** @type {string[]} */
const tempDirs = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // catch-no-log-ok best-effort temp cleanup
    }
  }
});

describe('ratspeak overlay apply list', () => {
  it('lists every apply-rs script used by clone/ensure', () => {
    const list = readFileSync(listPath, 'utf8');
    expect(list).toContain('RS_RETICULUM_APPLY_SCRIPTS');
    expect(list).toContain('RS_LXMF_APPLY_SCRIPTS');
    expect(list).toContain('RS_NOMAD_APPLY_SCRIPTS');
    expect(list).toContain('apply_ratspeak_rns_overlays');
    expect(list).toContain('apply-rsReticulum-path-medium-slots.sh');
    expect(list).toContain('apply-rsReticulum-ble-rnode-flow-control-ready-timeout.sh');
    expect(list).toContain('apply-rsReticulum-response-resource-window-fast.sh');
    expect(list).toContain('apply-rsReticulum-rncp-picker-pinned-jail.sh');
    expect(list).toContain('apply-rsReticulum-nonexpanded-discovery-stamps.sh');
    expect(list).toContain('apply-rsReticulum-ratkey-rsa-0.10.sh');
    expect(list).toContain('apply-rsLXMF-nonexpanded-stamp-generation.sh');
    expect(list).toContain('apply-rsLXMF-peer-sync-offer-answered.sh');
    expect(list).not.toContain('apply-rsLXMF-link-delivery-has-pending-to.sh');
    expect(list).not.toContain('apply-rsLXMF-propagation-client-link-hops.sh');
    expect(list).not.toContain('apply-rsLXMF-propagation-sync-peering.sh');
    expect(list).not.toContain('apply-rsLXMF-propagation-client-abort-transfer.sh');
    expect(list).not.toContain('apply-rsLXMF-propagation-client-lrproof-diagnostics.sh');
    expect(list).toContain('apply-rsNomad-picker-pinned-roots.sh');
  });

  it('does not ship sunset pathless-link, announce-RF, or request-Resource overlays', () => {
    const list = readFileSync(listPath, 'utf8');
    const update = readFileSync(updatePath, 'utf8');
    const repoRoot = path.resolve(path.dirname(listPath), '../..');
    const patchesDir = path.join(repoRoot, 'reticulum-sidecar/patches');
    const scriptsDir = path.join(repoRoot, 'scripts');
    expect(list).not.toContain('pathless-link-exclude-rf');
    expect(list).not.toContain('propagation-client-link-attached-tx');
    expect(list).not.toContain('announce-rebroadcast-exclude-rf');
    expect(list).not.toContain('propagation-client-request-resource');
    expect(update).not.toContain('rsReticulum-pathless-link-exclude-rf.patch');
    expect(update).not.toContain('rsLXMF-propagation-client-link-attached-tx.patch');
    expect(update).not.toContain('rsReticulum-announce-rebroadcast-exclude-rf.patch');
    expect(update).not.toContain('rsLXMF-propagation-client-request-resource.patch');
    expect(update).toContain('rsReticulum-ble-rnode-flow-control-ready-timeout.patch');
    expect(existsSync(path.join(patchesDir, 'rsReticulum-pathless-link-exclude-rf.patch'))).toBe(
      false,
    );
    expect(existsSync(path.join(scriptsDir, 'apply-rsReticulum-pathless-link-exclude-rf.sh'))).toBe(
      false,
    );
    expect(
      existsSync(path.join(patchesDir, 'rsLXMF-propagation-client-link-attached-tx.patch')),
    ).toBe(false);
    expect(
      existsSync(path.join(scriptsDir, 'apply-rsLXMF-propagation-client-link-attached-tx.sh')),
    ).toBe(false);
    expect(
      existsSync(
        path.join(scriptsDir, 'apply-rsLXMF-propagation-client-link-attached-tx.test.mjs'),
      ),
    ).toBe(false);
    expect(
      existsSync(path.join(patchesDir, 'rsReticulum-announce-rebroadcast-exclude-rf.patch')),
    ).toBe(false);
    expect(
      existsSync(path.join(scriptsDir, 'apply-rsReticulum-announce-rebroadcast-exclude-rf.sh')),
    ).toBe(false);
    expect(
      existsSync(path.join(patchesDir, 'rsLXMF-propagation-client-request-resource.patch')),
    ).toBe(false);
    expect(
      existsSync(path.join(scriptsDir, 'apply-rsLXMF-propagation-client-request-resource.sh')),
    ).toBe(false);
  });

  it('keeps apply helper fail-loud with stderr capture', () => {
    const helper = readFileSync(helperPath, 'utf8');
    expect(helper).toContain('apply_ratspeak_overlay_or_die');
    expect(helper).toContain('apply --check');
    // Must not swallow git-apply diagnostics (rev-parse may still redirect).
    expect(helper).not.toMatch(/git -C .* apply .*2>\s*\/dev\/null/);
  });

  it('patch basenames in update.sh match apply-list overlays', () => {
    const list = readFileSync(listPath, 'utf8');
    const update = readFileSync(updatePath, 'utf8');
    const applyNames = [...list.matchAll(/apply-(rs(?:Reticulum|LXMF|Nomad)-[a-z0-9-]+)\.sh/g)].map(
      (m) => `${m[1]}.patch`,
    );
    expect(applyNames.length).toBeGreaterThanOrEqual(10);
    for (const patch of applyNames) {
      expect(update).toContain(patch);
    }
  });

  it('stops rns overlay apply on first failure without invoking later stubs', () => {
    const work = mkdtempSync(path.join(os.tmpdir(), 'mesh-overlay-apply-'));
    tempDirs.push(work);
    const logPath = path.join(work, 'invocations.log');
    const list = readFileSync(listPath, 'utf8');
    const names = [...list.matchAll(/apply-rsReticulum-[a-z0-9-]+\.sh/g)].map((m) => m[0]);
    expect(names.length).toBeGreaterThanOrEqual(3);
    const failAt = 1;
    for (let i = 0; i < names.length; i++) {
      const scriptPath = path.join(work, names[i]);
      const exitCode = i === failAt ? 1 : 0;
      writeFileSync(
        scriptPath,
        `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$(basename "$0")" >> ${JSON.stringify(logPath)}
exit ${exitCode}
`,
        'utf8',
      );
      chmodSync(scriptPath, 0o755);
    }
    const result = spawnSync(
      'bash',
      [
        '-c',
        `set -euo pipefail; source ${JSON.stringify(listPath)}; apply_ratspeak_rns_overlays ${JSON.stringify(work)}`,
      ],
      { encoding: 'utf8' },
    );
    expect(result.status).not.toBe(0);
    const invoked = readFileSync(logPath, 'utf8').trim().split('\n');
    expect(invoked).toEqual(names.slice(0, failAt + 1));
  });

  describe('apply_ratspeak_overlays_resetting_stale', () => {
    const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };

    /** @param {string} repo */
    function initRepoAt(repo) {
      const git = (/** @type {string[]} */ args) =>
        spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: gitEnv });
      mkdirSync(repo, { recursive: true });
      writeFileSync(path.join(repo, 'src.rs'), 'base\n');
      expect(git(['init', '-q']).status).toBe(0);
      git(['config', 'user.email', 'test@example.com']);
      git(['config', 'user.name', 'test']);
      git(['add', '.']);
      expect(git(['commit', '-q', '-m', 'init']).status).toBe(0);
      return repo;
    }

    /** @param {string} parentName */
    function makeRepo(parentName) {
      const work = mkdtempSync(path.join(os.tmpdir(), 'mesh-overlay-stale-'));
      tempDirs.push(work);
      return initRepoAt(path.join(work, parentName, 'rsReticulum'));
    }

    // Fake overlay: applies only on a pristine tree, like a revised patch over its old revision.
    /**
     * @param {string} repo
     * @param {string} [workspaceRoot]
     */
    function run(repo, workspaceRoot) {
      const fn = `fake_apply() { git -C ${JSON.stringify(repo)} diff --quiet || return 1; echo overlay-v2 >> ${JSON.stringify(path.join(repo, 'src.rs'))}; }`;
      const workspaceArg = workspaceRoot ? ` ${JSON.stringify(workspaceRoot)}` : '';
      return spawnSync(
        'bash',
        [
          '-c',
          `set -euo pipefail; source ${JSON.stringify(listPath)}; ${fn}; apply_ratspeak_overlays_resetting_stale ${JSON.stringify(repo)} fake_apply /unused${workspaceArg}`,
        ],
        { encoding: 'utf8', env: gitEnv },
      );
    }

    it('resets a stale .rsstack checkout and re-applies overlays', () => {
      const repo = makeRepo('.rsstack');
      writeFileSync(path.join(repo, 'src.rs'), 'base\noverlay-v1\n');
      writeFileSync(path.join(repo, 'leftover.rs'), 'x\n');
      const result = run(repo, path.dirname(repo));
      expect(result.status).toBe(0);
      expect(result.stderr).toMatch(/discarding stale overlays/);
      expect(readFileSync(path.join(repo, 'src.rs'), 'utf8')).toBe('base\noverlay-v2\n');
      expect(existsSync(path.join(repo, 'leftover.rs'))).toBe(false);
    });

    it('keeps local changes and fails outside the .rsstack workspace', () => {
      const repo = makeRepo('siblings');
      writeFileSync(path.join(repo, 'src.rs'), 'base\nlocal-wip\n');
      const workspace = path.join(path.dirname(path.dirname(repo)), '.rsstack');
      mkdirSync(workspace, { recursive: true });
      const result = run(repo, workspace);
      expect(result.status).not.toBe(0);
      expect(readFileSync(path.join(repo, 'src.rs'), 'utf8')).toBe('base\nlocal-wip\n');
    });

    it('does not reset another project checkout whose parent is named .rsstack', () => {
      const repo = makeRepo('.rsstack');
      writeFileSync(path.join(repo, 'src.rs'), 'base\nlocal-wip\n');
      const otherWorkspace = mkdtempSync(path.join(os.tmpdir(), 'mesh-other-workspace-'));
      tempDirs.push(otherWorkspace);
      const result = run(repo, otherWorkspace);
      expect(result.status).not.toBe(0);
      expect(result.stderr).not.toMatch(/discarding stale overlays/);
      expect(readFileSync(path.join(repo, 'src.rs'), 'utf8')).toBe('base\nlocal-wip\n');
    });

    it('fails closed when no workspace root is supplied', () => {
      const repo = makeRepo('.rsstack');
      writeFileSync(path.join(repo, 'src.rs'), 'base\nlocal-wip\n');
      const result = run(repo);
      expect(result.status).not.toBe(0);
      expect(result.stderr).not.toMatch(/discarding stale overlays/);
      expect(readFileSync(path.join(repo, 'src.rs'), 'utf8')).toBe('base\nlocal-wip\n');
    });

    it('does not reset a symlink that escapes the workspace root', () => {
      const external = makeRepo('external');
      writeFileSync(path.join(external, 'src.rs'), 'base\nlocal-wip\n');
      const work = mkdtempSync(path.join(os.tmpdir(), 'mesh-overlay-symlink-'));
      tempDirs.push(work);
      const workspace = path.join(work, '.rsstack');
      mkdirSync(workspace, { recursive: true });
      const linked = path.join(workspace, 'rsReticulum');
      spawnSync('ln', ['-s', external, linked]);
      const result = run(linked, workspace);
      expect(result.status).not.toBe(0);
      expect(result.stderr).not.toMatch(/discarding stale overlays/);
      expect(readFileSync(path.join(external, 'src.rs'), 'utf8')).toBe('base\nlocal-wip\n');
    });

    it('does not reset a separate checkout nested under the workspace root', () => {
      const work = mkdtempSync(path.join(os.tmpdir(), 'mesh-overlay-nested-'));
      tempDirs.push(work);
      const workspace = path.join(work, '.rsstack');
      const repo = initRepoAt(path.join(workspace, 'manual', 'rsReticulum'));
      writeFileSync(path.join(repo, 'src.rs'), 'base\nlocal-wip\n');
      const result = run(repo, workspace);
      expect(result.status).not.toBe(0);
      expect(result.stderr).not.toMatch(/discarding stale overlays/);
      expect(readFileSync(path.join(repo, 'src.rs'), 'utf8')).toBe('base\nlocal-wip\n');
    });

    it('does not reset a direct child of the workspace with an unexpected clone name', () => {
      const work = mkdtempSync(path.join(os.tmpdir(), 'mesh-overlay-label-'));
      tempDirs.push(work);
      const workspace = path.join(work, '.rsstack');
      const repo = initRepoAt(path.join(workspace, 'rsReticulum-custom'));
      writeFileSync(path.join(repo, 'src.rs'), 'base\nlocal-wip\n');
      const result = run(repo, workspace);
      expect(result.status).not.toBe(0);
      expect(result.stderr).not.toMatch(/discarding stale overlays/);
      expect(readFileSync(path.join(repo, 'src.rs'), 'utf8')).toBe('base\nlocal-wip\n');
    });

    it('does not retry when a clean checkout fails to apply', () => {
      const repo = makeRepo('.rsstack');
      const result = spawnSync(
        'bash',
        [
          '-c',
          `set -euo pipefail; source ${JSON.stringify(listPath)}; fake_apply() { return 1; }; apply_ratspeak_overlays_resetting_stale ${JSON.stringify(repo)} fake_apply /unused ${JSON.stringify(path.dirname(repo))}`,
        ],
        { encoding: 'utf8', env: gitEnv },
      );
      expect(result.status).not.toBe(0);
      expect(result.stderr).not.toMatch(/discarding stale overlays/);
    });
  });
});
