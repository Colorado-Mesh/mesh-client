// @vitest-environment node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  buildCommunityRuleArgs,
  buildCustomRuleArgs,
  EXCLUDED_COMMUNITY_RULES,
} from './check-semgrep.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECK_SEMGREP = path.join(ROOT, 'scripts/check-semgrep.mjs');
const SEMGREP_YML = path.join(ROOT, '.semgrep.yml');
const PRE_COMMIT = path.join(ROOT, '.githooks/pre-commit');
const GITIGNORE = path.join(ROOT, '.gitignore');

describe('check:semgrep gate', () => {
  it('keeps .semgrep.yml tracked and not gitignored', () => {
    expect(fs.existsSync(SEMGREP_YML)).toBe(true);
    const tracked = spawnSync('git', ['ls-files', '--error-unmatch', '.semgrep.yml'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    expect(tracked.status).toBe(0);

    const ignore = spawnSync('git', ['check-ignore', '-v', '.semgrep.yml'], {
      cwd: ROOT,
      encoding: 'utf8',
    });
    // exit 1 = not ignored
    expect(ignore.status).toBe(1);

    const gitignore = fs.readFileSync(GITIGNORE, 'utf8');
    // Ignore the policy file itself, but a nested fixtures-run directory is fine.
    expect(gitignore).not.toMatch(/^\.?semgrep/m);
  });

  it('documents false-positive remediation in the wrapper and policy file', () => {
    const wrapper = fs.readFileSync(CHECK_SEMGREP, 'utf8');
    const policy = fs.readFileSync(SEMGREP_YML, 'utf8');
    expect(wrapper).toMatch(/false-positive/i);
    expect(wrapper).toMatch(/\.semgrep\.yml/);
    expect(wrapper).toMatch(/Research the rule/i);
    expect(wrapper).toMatch(/Semgrep fixes vs ESLint/i);
    expect(wrapper).toMatch(/do not replace eslint/i);
    expect(policy).toMatch(/false positives/i);
    expect(policy).toMatch(/Tracked in git/);
  });

  it('wires semgrep into always-on pre-commit for staged files', () => {
    const hook = fs.readFileSync(PRE_COMMIT, 'utf8');
    expect(hook).toMatch(/pnpm run check:semgrep --/);
    expect(hook).not.toMatch(/pnpm exec semgrep scan --config p\/typescript/);
    expect(hook).toMatch(/skip semgrep \(no staged JS\/TS\)/);
    expect(hook).toMatch(/manifest_only/);
  });

  it('package.json exposes check:semgrep', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    expect(pkg.scripts['check:semgrep']).toBe('node scripts/check-semgrep.mjs');
  });

  it('does not install or run semgrep in GitHub Actions workflows', () => {
    const paths = [
      '.github/workflows/ci.yaml',
      '.github/workflows/e2e.yaml',
      '.github/actions/setup-release-toolchain/action.yaml',
    ];
    for (const rel of paths) {
      const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
      expect(text, rel).not.toMatch(/requirements-semgrep|check:semgrep|pip install.*semgrep/i);
    }
  });

  it('runs community packs + .semgrep.yml (no Pro auto)', () => {
    const wrapper = fs.readFileSync(CHECK_SEMGREP, 'utf8');
    expect(wrapper).not.toMatch(/--config',\s*'auto'/);
    expect(wrapper).toMatch(/--config',\s*'p\/typescript'/);
    expect(wrapper).toMatch(/--config',\s*'p\/javascript'/);
    expect(wrapper).toMatch(/--config',\s*'p\/nodejs'/);
    expect(wrapper).toMatch(/--config',\s*'p\/security-audit'/);
    expect(wrapper).toMatch(/--config',\s*'p\/rust'/);
    expect(wrapper).toMatch(/--config',\s*'\.semgrep\.yml'/);
    const policy = fs.readFileSync(SEMGREP_YML, 'utf8');
    expect(policy).toMatch(/mesh-client-aes-gcm-auth-tag-length/);
    expect(policy).toMatch(/mesh-client-electron-node-integration-true/);
    expect(policy).toMatch(/mesh-client-no-weak-hash/);
    expect(policy).toMatch(/mesh-client-main-no-math-random/);
  });

  it('runs .semgrep.yml independently with --timeout-threshold 0 and excludes server-framework rules', () => {
    const customArgs = buildCustomRuleArgs();
    expect(customArgs).toContain('.semgrep.yml');
    expect(customArgs).toContain('--timeout-threshold');
    expect(customArgs[customArgs.indexOf('--timeout-threshold') + 1]).toBe('0');
    expect(customArgs).toContain('--exclude=scripts/semgrep-tests');

    const communityArgs = buildCommunityRuleArgs(true);
    expect(communityArgs).toContain('--timeout-threshold');
    expect(communityArgs[communityArgs.indexOf('--timeout-threshold') + 1]).toBe('0');
    expect(communityArgs).toContain('--exclude=scripts/semgrep-tests');
    expect(EXCLUDED_COMMUNITY_RULES).toContain(
      'javascript.express.express-fs-filename.express-fs-filename',
    );
    expect(EXCLUDED_COMMUNITY_RULES).toContain('javascript.koa.net.got-url-koa.got-url-koa');
    expect(communityArgs).toContain('--exclude-rule');
    expect(communityArgs).toContain('reticulum-sidecar/target');
    expect(communityArgs).toContain('reticulum-sidecar/vendor');
    expect(communityArgs).toContain('.rsstack');
  });
});
