#!/usr/bin/env node
/**
 * Semgrep gate (local pre-commit / local release only — not GitHub Actions).
 *
 * Full scan (local release / manual):
 *   pnpm run check:semgrep
 *     -> semgrep scan --config p/typescript --config p/javascript --config p/nodejs --config p/security-audit --config .semgrep.yml --error --disable-version-check --metrics=off
 *
 * Staged scan (pre-commit): pass staged file paths as arguments:
 *   pnpm run check:semgrep -- <file1> <file2> ...
 *
 * `p/nodejs` is belt-and-suspenders beyond `auto` (currently clean on this tree).
 * Custom Electron/crypto rules live in `.semgrep.yml`.
 *
 * `auto` was dropped because it resolves to the Semgrep Registry's Pro rule
 * set, which the community engine (no Pro engine available locally) cannot run:
 * it loads ~2000 rules that can never produce a finding and slows every scan by
 * minutes. The community packs above are bounded and loadable locally.
 *
 * ## When a finding looks wrong (false-positive remediation)
 *
 * Research the rule and call path before dismissing. Prefer a real fix; if the
 * finding is wrong for this codebase, update `.semgrep.yml` and/or add a narrow
 * `nosemgrep` with a reason.
 *
 * ## Semgrep fixes vs ESLint
 *
 * After Semgrep-driven edits, run ESLint on the touched paths — do not replace eslint
 * suppressions with nosemgrep alone (stack both for non-literal RegExp).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { printSemgrepInstallHint, resolveSemgrepBin } from './lib/semgrep-bin.mjs';
import { parseSemgrepTargets } from './lib/semgrep-targets.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SEMGREP_YML = path.join(ROOT, '.semgrep.yml');

/**
 * Inapplicable server-framework / Pro-only rules from `p/nodejs` and `p/security-audit` that
 * caused per-file timeout aborts (`--timeout-threshold=3`) or Pro-engine matching errors on
 * large Electron main/renderer files (`src/main/index.ts`, `ChatPanel.tsx`, `RadioPanel.tsx`).
 * Mesh Client is a local Electron desktop app (no Express, Koa, NestJS, Hapi, Next.js, or
 * MongoDB/MySQL/Superagent server stack).
 */
export const EXCLUDED_COMMUNITY_RULES = [
  // Pro-only operator errors in community engine (fail on every JS/TS file)
  'javascript.crypto-js.cryptojs-weak-algorithm.cryptojs-weak-algorithm',
  'javascript.express.web.cors-default-config-express.cors-default-config-express',
  'javascript.koa.web.cors-default-config-koa.cors-default-config-koa',
  // Heavy taint-tracking server-framework rules that time out on large Electron files
  'javascript.express.express-fs-filename.express-fs-filename',
  'javascript.express.mysql.express-mysql-sqli.express-mysql-sqli',
  'javascript.express.net.request-url-express.request-url-express',
  'javascript.express.net.axios-url-express.axios-url-express',
  'javascript.express.security.audit.express-ssrf.express-ssrf',
  'javascript.express.security.injection.raw-html-format.raw-html-format',
  'javascript.express.security.audit.xss.direct-response-write.direct-response-write',
  'javascript.express.mongodb.express-mongo-nosqli.express-mongo-nosqli',
  'javascript.express.security.audit.express-path-join-resolve-traversal.express-path-join-resolve-traversal',
  'javascript.express.web.session-cookie-default-express.session-cookie-default-express',
  'javascript.express.db.mongoose-express.mongoose-express',
  'javascript.express.request.ssrf-deepsemgrep.ssrf-deepsemgrep',
  'javascript.express.net.got-url-express.got-url-express',
  'javascript.express.security.audit.express-open-redirect.express-open-redirect',
  'javascript.express.security.audit.express-res-sendfile.express-res-sendfile',
  'javascript.express.security.audit.express-redirect-in-template.express-redirect-in-template',
  'javascript.express.security.audit.express-cookie-settings.express-cookie-session-default-name',
  'javascript.express.security.audit.express-cookie-settings.express-cookie-session-no-domain',
  'javascript.express.security.audit.express-cookie-settings.express-cookie-session-no-expires',
  'javascript.express.security.audit.express-cookie-settings.express-cookie-session-no-httponly',
  'javascript.express.security.audit.express-cookie-settings.express-cookie-session-no-path',
  'javascript.express.security.audit.express-cookie-settings.express-cookie-session-no-secure',
  'javascript.koa.net.got-url-koa.got-url-koa',
  'javascript.koa.db.mongodb-koa.mongodb-koa',
  'javascript.koa.net.request-url-koa.request-url-koa',
  'javascript.koa.net.axios-url-koa.axios-url-koa',
  'javascript.nestjs.net.request-url-nestjs.request-url-nestjs',
  'javascript.nestjs.net.request-config-nestjs.request-config-nestjs',
  'javascript.nestjs.net.net-url-nestjs.net-url-nestjs',
  'javascript.nestjs.net.node-fetch-nestjs.node-fetch-nestjs',
  'javascript.nestjs.net.axios-url-nestjs.axios-url-nestjs',
  'javascript.nestjs.net.axios-config-nestjs.axios-config-nestjs',
  'javascript.nestjs.file.sharp-nestjs.sharp-nestjs',
  'javascript.nestjs.os.child-process-nestjs.child-process-nestjs',
  'javascript.hapi.net.got-url-hapi.got-url-hapi',
  'javascript.hapi.net.axios-url-hapi.axios-url-hapi',
  'javascript.hapi.net.request-url-hapi.request-url-hapi',
  'javascript.superagent.hardcoded-basic-token.hardcoded-basic-token',
  'typescript.nextjs.react-nextjs-router-href.react-nextjs-router-href',
];

/** Non-source / generated / vendored paths skipped during full-repo scans. */
export const FULL_SCAN_EXCLUDES = [
  'dist',
  'dist-electron',
  'release',
  'coverage',
  'reticulum-sidecar/target',
  'reticulum-sidecar/vendor',
  '.rsstack',
  '.quantlinks',
  'quantlinks-sidecar/target',
  'test-results',
  'docs',
  '*.min.js',
];

export function buildCustomRuleArgs() {
  return [
    'scan',
    '--config',
    '.semgrep.yml',
    '--timeout',
    '15',
    '--timeout-threshold',
    '0',
    '--error',
    '--disable-version-check',
    '--metrics=off',
    // Rule regression fixtures intentionally contain bad patterns; the
    // check:semgrep-rules self-test asserts against them separately.
    '--exclude=scripts/semgrep-tests',
  ];
}

export function buildCommunityRuleArgs(includeFullExcludes) {
  const args = [
    'scan',
    '--config',
    'p/typescript',
    '--config',
    'p/javascript',
    '--config',
    'p/nodejs',
    '--config',
    'p/security-audit',
    '--config',
    'p/rust',
    '--timeout',
    '15',
    '--timeout-threshold',
    '0',
    '--error',
    '--disable-version-check',
    '--metrics=off',
    // Rule regression fixtures intentionally contain bad patterns; the
    // check:semgrep-rules self-test asserts against them separately.
    '--exclude=scripts/semgrep-tests',
  ];
  for (const ruleId of EXCLUDED_COMMUNITY_RULES) {
    args.push('--exclude-rule', ruleId);
  }
  if (includeFullExcludes) {
    for (const pattern of FULL_SCAN_EXCLUDES) {
      args.push('--exclude', pattern);
    }
  }
  return args;
}

function runSemgrepPass(bin, baseArgs, targets, label) {
  const passArgs = targets && targets.length > 0 ? [...baseArgs, '--', ...targets] : baseArgs;
  const result = spawnSync(bin, passArgs, {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: 'inherit',
  });

  if (result.error) {
    console.error(`check-semgrep (${label}): failed to spawn semgrep:`, result.error.message);
    process.exit(1);
  }

  return result.status ?? 1;
}

function main() {
  if (!fs.existsSync(SEMGREP_YML)) {
    console.error(`check-semgrep: missing ${path.relative(ROOT, SEMGREP_YML)}`);
    process.exit(1);
  }

  const bin = resolveSemgrepBin();
  if (!bin) {
    console.error('check-semgrep:');
    printSemgrepInstallHint('check:semgrep');
    process.exit(1);
  }

  // Positional targets: everything after the option-separator `--`.
  const { explicit, targets } = parseSemgrepTargets(process.argv);

  if (explicit && targets.length === 0) {
    // An explicit scope was supplied but every path was excluded (for example a
    // commit that only stages scripts/semgrep-tests fixtures). Nothing to scan —
    // do not fall through to a full-repository scan.
    console.error('check-semgrep: nothing to scan after exclusions');
    process.exit(0);
  }

  const hasTargets = targets.length > 0;
  const customBaseArgs = buildCustomRuleArgs();
  if (!hasTargets) {
    for (const pattern of FULL_SCAN_EXCLUDES) {
      customBaseArgs.push('--exclude', pattern);
    }
  }

  // Pass 1: Run project `.semgrep.yml` independently with `--timeout-threshold 0` so custom
  // Electron/crypto rules always execute on every file and can never be skipped by community
  // pack timeouts.
  const customStatus = runSemgrepPass(bin, customBaseArgs, targets, 'custom .semgrep.yml');
  if (customStatus !== 0) {
    console.error('');
    console.error(
      'check-semgrep: findings or scan failure. Prefer a real fix; if you believe a finding is wrong, research the rule first, then update .semgrep.yml and/or add a narrow nosemgrep with a reason. See scripts/check-semgrep.mjs header.',
    );
    process.exit(customStatus);
  }

  // Pass 2: Community JS/TS/Node/security-audit packs with inapplicable server-framework
  // timeout rules excluded and `--timeout-threshold 0` so no file is silently skipped.
  const communityArgs = buildCommunityRuleArgs(!hasTargets);
  const communityStatus = runSemgrepPass(bin, communityArgs, targets, 'community packs');
  if (communityStatus !== 0) {
    if (hasTargets) {
      console.error('');
      console.error(
        'check-semgrep: findings or scan failure. Prefer a real fix; if you believe a finding is wrong, research the rule first, then update .semgrep.yml and/or add a narrow nosemgrep with a reason. See scripts/check-semgrep.mjs header.',
      );
    }
    process.exit(communityStatus);
  }
  process.exit(0);
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main();
}
