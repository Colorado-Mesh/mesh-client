// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  collectRangeCommits,
  findUnsignedCommits,
  hasDcoSignoff,
  isAutomationCommit,
  runDcoCheck,
} from './check-dco-signoff.mjs';

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_C = 'c'.repeat(40);

function commit(sha, message, extra = {}) {
  return {
    sha,
    authorName: 'Contributor',
    authorEmail: 'contributor@example.test',
    message,
    ...extra,
  };
}

describe('DCO sign-off parsing', () => {
  it('accepts well-formed sign-off lines, including CRLF and mixed case', () => {
    expect(hasDcoSignoff('fix: thing\n\nSigned-off-by: A Contributor <a@example.test>\n')).toBe(
      true,
    );
    expect(
      hasDcoSignoff('fix: thing\r\n\r\nsigned-off-by: A Contributor <a@example.test>\r\n'),
    ).toBe(true);
    expect(
      hasDcoSignoff(
        'fix: thing\n\nSigned-off-by: A <a@example.test>\nSigned-off-by: B <b@example.test>\n',
      ),
    ).toBe(true);
  });

  it('rejects missing, malformed, or empty sign-offs', () => {
    expect(hasDcoSignoff('fix: thing')).toBe(false);
    expect(hasDcoSignoff('fix: thing\n\nSigned-off-by: A Contributor')).toBe(false);
    expect(hasDcoSignoff('fix: thing\n\nSigned-off-by: <a@example.test>')).toBe(false);
    expect(hasDcoSignoff('fix: thing\n\nSigned-off-by: A Contributor <not-an-email>')).toBe(false);
    expect(hasDcoSignoff(null)).toBe(false);
  });

  it('skips bot automation commits', () => {
    expect(
      isAutomationCommit({
        authorName: 'github-actions[bot]',
        authorEmail: '41898282+github-actions[bot]@users.noreply.github.com',
      }),
    ).toBe(true);
    expect(
      isAutomationCommit({
        authorName: 'Someone',
        authorEmail: '123+person[bot]@users.noreply.github.com',
      }),
    ).toBe(true);
    expect(
      isAutomationCommit({
        authorName: 'Contributor',
        authorEmail: 'contributor@example.test',
      }),
    ).toBe(false);
  });

  it('reports only unsigned human commits', () => {
    const commits = [
      commit(SHA_A, 'feat: signed\n\nSigned-off-by: A Contributor <a@example.test>\n'),
      commit(SHA_B, 'feat: unsigned'),
      commit(SHA_C, 'chore: bot', {
        authorName: 'github-actions[bot]',
        authorEmail: '41898282+github-actions[bot]@users.noreply.github.com',
      }),
    ];
    expect(findUnsignedCommits(commits).map((entry) => entry.sha)).toEqual([SHA_B]);
  });
});

describe('DCO commit range collection', () => {
  it('reads non-merge commits and parses metadata with NUL separators', () => {
    const git = (args) => {
      if (args[0] === 'rev-list') return `${SHA_B}\n${SHA_C}\n`;
      if (args.includes(SHA_B)) {
        return `Alice\0alice@example.test\0feat: b\n\nSigned-off-by: Alice <alice@example.test>\n`;
      }
      if (args.includes(SHA_C)) {
        return 'Bob\0bob@example.test\0fix: c\n';
      }
      throw new Error(`unexpected args: ${args.join(' ')}`);
    };
    const commits = collectRangeCommits({
      baseSha: SHA_A,
      headSha: SHA_C,
      runGit: git,
    });
    expect(commits).toEqual([
      {
        sha: SHA_B,
        authorName: 'Alice',
        authorEmail: 'alice@example.test',
        message: 'feat: b\n\nSigned-off-by: Alice <alice@example.test>\n',
      },
      {
        sha: SHA_C,
        authorName: 'Bob',
        authorEmail: 'bob@example.test',
        message: 'fix: c\n',
      },
    ]);
    expect(findUnsignedCommits(commits).map((entry) => entry.sha)).toEqual([SHA_C]);
  });

  it('handles an empty commit range', () => {
    expect(
      collectRangeCommits({
        baseSha: SHA_A,
        headSha: SHA_B,
        runGit: () => '',
      }),
    ).toEqual([]);
  });

  it('fails closed on invalid SHAs, excessive commits, and malformed git output', () => {
    expect(() =>
      collectRangeCommits({ baseSha: 'main', headSha: SHA_B, runGit: () => '' }),
    ).toThrow(/40-character/);
    expect(() =>
      collectRangeCommits({
        baseSha: SHA_A,
        headSha: SHA_C,
        maxCommits: 1,
        runGit: () => `${SHA_B}\n${SHA_C}\n`,
      }),
    ).toThrow(/limit is 1/);
    expect(() =>
      collectRangeCommits({
        baseSha: SHA_A,
        headSha: SHA_B,
        runGit: (args) => (args[0] === 'rev-list' ? `${SHA_B}\n` : 'no-nul-fields'),
      }),
    ).toThrow(/Could not parse commit metadata/);
  });
});

describe('DCO CLI runner', () => {
  it('passes when all human commits are signed and exits non-zero when any are not', () => {
    const env = { DCO_BASE_SHA: SHA_A, DCO_HEAD_SHA: SHA_B };
    const gitSigned = (args) =>
      args[0] === 'rev-list'
        ? `${SHA_B}\n`
        : `Alice\0alice@example.test\0feat: b\n\nSigned-off-by: Alice <alice@example.test>\n`;
    const messages = [];
    expect(runDcoCheck({ env, runGit: gitSigned, log: (line) => messages.push(line) })).toBe(0);
    expect(messages).toEqual([]);

    const gitUnsigned = (args) =>
      args[0] === 'rev-list' ? `${SHA_B}\n` : `Bob\0bob@example.test\0fix: c\n`;
    expect(runDcoCheck({ env, runGit: gitUnsigned, log: (line) => messages.push(line) })).toBe(1);
    expect(messages.join('\n')).toContain(SHA_B);
    expect(messages.join('\n')).toContain('git commit --amend -s');
  });

  it('rejects missing range configuration', () => {
    expect(() => runDcoCheck({ env: {}, runGit: () => '' })).toThrow(
      /DCO_BASE_SHA and DCO_HEAD_SHA are required/,
    );
  });
});
