// SPDX-FileCopyrightText: 2026 mesh-client contributors
// SPDX-License-Identifier: GPL-3.0-or-later
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { withoutLocalGitEnv } from './lib/git-local-env.mjs';
import { main, provisionCheckout, QUANTLINKS_PIN } from './quantlinks-sidecar.mjs';

const env = {
  ...withoutLocalGitEnv('test'),
  CI: '',
  GITHUB_ACTIONS: '',
  MESH_CLIENT_BUILD_CHANNEL: '',
  MESH_CLIENT_QUANTLINKS_LOCAL: '',
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
};
const local = { ...env, MESH_CLIENT_QUANTLINKS_LOCAL: '1' };

describe('quantlinks-sidecar', () => {
  let root;
  let repository;
  let dir;

  const git = (cwd, ...args) =>
    execFileSync(
      'git',
      ['-c', 'commit.gpgsign=false', '-c', `core.hooksPath=${join(root, 'none')}`, ...args],
      {
        cwd,
        env,
        encoding: 'utf8',
      },
    ).trim();

  const commit = (text) => {
    writeFileSync(join(repository, 'file'), text);
    git(repository, 'add', 'file');
    git(repository, 'commit', '--quiet', '-m', text);
    return git(repository, 'rev-parse', 'HEAD');
  };

  const provision = (pin, extra = env) => provisionCheckout({ dir, repository, pin, env: extra });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'mesh-quantlinks-'));
    repository = join(root, 'upstream');
    dir = join(root, 'checkout');
    mkdirSync(repository);
    git(repository, 'init', '--quiet', '--object-format=sha256');
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  });

  it('pins one full SHA-256 commit', () => {
    expect(QUANTLINKS_PIN).toMatch(/^[0-9a-f]{64}$/);
  });

  it('fetches and then moves to the pinned commit', () => {
    const first = commit('one');
    const second = commit('two');
    provision(first, { ...env, GIT_DIR: join(repository, '.git') });
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(first);
    provision(first);
    provision(second);
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(second);
  });

  it('recovers after a failed first fetch', () => {
    const pin = commit('one');
    expect(() => provision('a'.repeat(64))).toThrow('git fetch failed');
    provision(pin);
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(pin);
  });

  it('keeps local changes', () => {
    const pin = commit('one');
    provision(pin);
    writeFileSync(join(dir, 'file'), 'mine');
    expect(() => provision(commit('two'))).toThrow('local changes');
    provision(pin, local);
    expect(readFileSync(join(dir, 'file'), 'utf8')).toBe('mine');
  });

  it('refuses directories and links it did not create', () => {
    const pin = commit('one');
    expect(() => provision(pin, local)).toThrow('needs a checkout');
    mkdirSync(dir);
    expect(() => provision(pin)).toThrow('not a git checkout');
    rmSync(dir, { recursive: true });
    symlinkSync(repository, dir, 'junction');
    expect(() => provision(pin)).toThrow('is a link');
    provision(pin, local);
  });

  it.each([{ CI: 'true' }, { GITHUB_ACTIONS: 'true' }, { MESH_CLIENT_BUILD_CHANNEL: 'release' }])(
    'refuses a local override with %o',
    (extra) => {
      expect(() => provision(QUANTLINKS_PIN, { ...local, ...extra })).toThrow('refused');
    },
  );

  it('refuses malformed pins and unknown commands', () => {
    expect(() => provision('main')).toThrow('SHA-256');
    expect(main(['publish'], root)).toBe(2);
  });
});
