#!/usr/bin/env node
/**
 * Verify Developer Certificate of Origin sign-off on contributed commits.
 *
 * Runs on PR heads and merge-queue commits before merge. Merge commits and
 * trusted automation commits (for example github-actions[bot]) are skipped.
 * Every other non-merge commit in base..head must carry a well-formed
 * "Signed-off-by: Name <email>" line.
 */
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const MAX_DCO_COMMITS = 250;
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/;
const SIGN_OFF_RE = /^Signed-off-by:\s+[^<>\r\n]+?\s+<[^<>\s@]+@[^<>\s]+>\s*$/i;
const AUTOMATION_NAME_RE = /\[bot\]$/i;
const AUTOMATION_EMAIL_RE = /\[bot\]@users\.noreply\.github\.com$/i;

function assertCommitSha(value, label) {
  if (typeof value !== 'string' || !COMMIT_SHA_RE.test(value)) {
    throw new Error(`${label} must be a 40-character lowercase commit SHA`);
  }
  return value;
}

export function hasDcoSignoff(message) {
  if (typeof message !== 'string') return false;
  return message.split(/\r?\n/).some((line) => SIGN_OFF_RE.test(line.trim()));
}

export function isAutomationCommit(commit) {
  if (!commit || typeof commit !== 'object') return false;
  const name = typeof commit.authorName === 'string' ? commit.authorName.trim() : '';
  const email = typeof commit.authorEmail === 'string' ? commit.authorEmail.trim() : '';
  return AUTOMATION_NAME_RE.test(name) || AUTOMATION_EMAIL_RE.test(email);
}

export function findUnsignedCommits(commits) {
  if (!Array.isArray(commits)) throw new Error('Commits must be an array');
  const unsigned = [];
  for (const commit of commits) {
    if (!commit || typeof commit !== 'object' || typeof commit.sha !== 'string') {
      throw new Error('Invalid commit entry');
    }
    if (isAutomationCommit(commit)) continue;
    if (!hasDcoSignoff(commit.message)) unsigned.push(commit);
  }
  return unsigned;
}

function defaultRunGit(args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function collectRangeCommits({
  baseSha,
  headSha,
  maxCommits = MAX_DCO_COMMITS,
  runGit = defaultRunGit,
}) {
  const base = assertCommitSha(baseSha, 'Base SHA');
  const head = assertCommitSha(headSha, 'Head SHA');
  if (!Number.isInteger(maxCommits) || maxCommits < 1) {
    throw new Error('maxCommits must be a positive integer');
  }
  const list = runGit(['rev-list', '--no-merges', '--reverse', `${base}..${head}`]);
  const shas = String(list ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (shas.length > maxCommits) {
    throw new Error(
      `Commit range has ${shas.length} non-merge commits; limit is ${maxCommits}. Squash or split the pull request.`,
    );
  }
  const commits = [];
  for (const sha of shas) {
    assertCommitSha(sha, 'Commit SHA');
    const raw = String(runGit(['show', '-s', '--format=%an%x00%ae%x00%B', sha]) ?? '');
    const first = raw.indexOf('\0');
    const second = raw.indexOf('\0', first + 1);
    if (first < 0 || second < 0) {
      throw new Error(`Could not parse commit metadata for ${sha}`);
    }
    commits.push({
      sha,
      authorName: raw.slice(0, first),
      authorEmail: raw.slice(first + 1, second),
      message: raw.slice(second + 1),
    });
  }
  return commits;
}

function readConfig(env) {
  const baseSha = env.DCO_BASE_SHA;
  const headSha = env.DCO_HEAD_SHA;
  if (!baseSha || !headSha) {
    throw new Error('DCO_BASE_SHA and DCO_HEAD_SHA are required');
  }
  const rawMax = env.DCO_MAX_COMMITS;
  const maxCommits = rawMax ? Number(rawMax) : MAX_DCO_COMMITS;
  return { baseSha, headSha, maxCommits };
}

export function runDcoCheck({
  env = process.env,
  runGit = defaultRunGit,
  log = console.error,
} = {}) {
  const { baseSha, headSha, maxCommits } = readConfig(env);
  const commits = collectRangeCommits({ baseSha, headSha, maxCommits, runGit });
  const unsigned = findUnsignedCommits(commits);
  if (unsigned.length > 0) {
    log(
      `DCO check failed: ${unsigned.length} of ${commits.length} contributed commit(s) lack a Signed-off-by line.`,
    );
    for (const commit of unsigned) log(`  ${commit.sha}`);
    log('Fix with `git commit --amend -s` or `git rebase --signoff <base>`; see CONTRIBUTING.md.');
    return 1;
  }
  console.debug(`[check-dco-signoff] OK — ${commits.length} contributed commit(s) checked`);
  return 0;
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (entry && import.meta.url === entry) {
  try {
    process.exitCode = runDcoCheck();
  } catch (error) {
    console.error(`[check-dco-signoff] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
