#!/usr/bin/env node
/**
 * Resolve the latest published GitHub Release (or default-branch tip when a
 * repo has no releases) for each Ratspeak stack dependency and write
 * reticulum-sidecar/ratspeak-stack-pins.env. Also refreshes the vendored
 * identity vault from the latest ratspeak/ratspeak-core release. Ratspeak 2
 * moved the vault out of the messenger app into Ratspeak Core.
 *
 * Invoked by scripts/update.sh so the stack always tracks current releases
 * rather than hand-held SHA pins.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PINS_FILE = path.join(ROOT, 'reticulum-sidecar', 'ratspeak-stack-pins.env');
const VAULT_REPO = 'ratspeak/ratspeak-core';
const VAULT_CRATE_PREFIX = 'crates/ratspeak-vault/';
const API_CRATE_PREFIX = 'crates/ratspeak-api/';
const VAULT_LIB_PATH = 'crates/ratspeak-vault/src/lib.rs';
const VAULT_VENDOR_DIR = path.join(ROOT, 'reticulum-sidecar', 'vendor', 'ratspeak-vault');
const API_VENDOR_DIR = path.join(ROOT, 'reticulum-sidecar', 'vendor', 'ratspeak-api');
/** Keystore modules stay upstream-only; mesh-client vendors the passcode seal surface. */
const VAULT_SKIP_SUFFIXES = ['/src/native.rs', '/src/opened.rs', '/src/recovery.rs'];
/** @typedef {{ envKey: string, owner: string, repo: string }} StackRepo */

/** @type {StackRepo[]} */
const STACK = [
  { envKey: 'RS_RETICULUM_PIN', owner: 'ratspeak', repo: 'rsReticulum' },
  { envKey: 'RS_LXMF_PIN', owner: 'ratspeak', repo: 'rsLXMF' },
  { envKey: 'RS_NOMAD_PIN', owner: 'Colorado-Mesh', repo: 'rsNomad' },
  { envKey: 'RS_LXST_PIN', owner: 'ratspeak', repo: 'rsLXST' },
  { envKey: 'RS_LRGP_PIN', owner: 'ratspeak', repo: 'lrgp-rs' },
];

/**
 * @param {string[]} args
 * @returns {string}
 */
function gh(args) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/**
 * @param {string} full owner/repo
 * @returns {string | null}
 */
function latestReleaseTag(full) {
  try {
    return gh(['release', 'view', '--repo', full, '--json', 'tagName', '--jq', '.tagName']);
  } catch {
    return null;
  }
}

/**
 * @param {string} owner
 * @param {string} repo
 * @returns {{ tag: string | null, sha: string }}
 */
function resolveLatest(owner, repo) {
  const full = `${owner}/${repo}`;
  const tag = latestReleaseTag(full);

  if (tag) {
    // Peel annotated tags to the commit object.
    const refJson = gh(['api', `repos/${full}/git/ref/tags/${tag}`]);
    const ref = JSON.parse(refJson);
    let sha = String(ref.object?.sha ?? '');
    if (ref.object?.type === 'tag') {
      const tagObj = JSON.parse(gh(['api', `repos/${full}/git/tags/${sha}`]));
      sha = String(tagObj.object?.sha ?? '');
    }
    if (!/^[0-9a-f]{40}$/.test(sha)) {
      throw new Error(`${full}@${tag}: could not resolve commit SHA`);
    }
    return { tag, sha };
  }

  // No GitHub Release (e.g. Colorado-Mesh/rsNomad) — use default branch tip.
  const meta = JSON.parse(gh(['api', `repos/${full}`]));
  const branch = String(meta.default_branch || 'main');
  const commit = JSON.parse(gh(['api', `repos/${full}/commits/${branch}`]));
  const sha = String(commit.sha ?? '');
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error(`${full}@${branch}: could not resolve commit SHA`);
  }
  return { tag: null, sha };
}

/**
 * Vault releases that import DurableFileReceipt / durable_* need an rsReticulum
 * pin that already exports those symbols. Prefer-latest holds the vault when the
 * published rsReticulum release has not caught up yet.
 *
 * @param {string} vaultBody
 * @returns {boolean}
 */
export function vaultNeedsDurablePersistence(vaultBody) {
  return (
    /\bDurableFileReceipt\b/.test(vaultBody) ||
    /\bDurableCommitPhase\b/.test(vaultBody) ||
    /\bdurable_write\b/.test(vaultBody) ||
    /\bdurable_remove\b/.test(vaultBody)
  );
}

/**
 * @param {string} persistenceRsBody crates/rns-identity/src/persistence.rs
 * @returns {boolean}
 */
export function persistenceExportsDurableApis(persistenceRsBody) {
  return (
    /\bDurableFileReceipt\b/.test(persistenceRsBody) &&
    /\bDurableCommitPhase\b/.test(persistenceRsBody) &&
    /\bdurable_write\b/.test(persistenceRsBody) &&
    /\bdurable_remove\b/.test(persistenceRsBody)
  );
}

/**
 * @param {string} vaultBody
 * @param {string} persistenceRsBody
 * @returns {boolean} true when the vault may be written against this pin
 */
export function shouldRefreshVaultAgainstReticulum(vaultBody, persistenceRsBody) {
  if (!vaultNeedsDurablePersistence(vaultBody)) return true;
  return persistenceExportsDurableApis(persistenceRsBody);
}

const UPSTREAM_VAULT_TEMP_DIR_HELPER = `    use std::sync::atomic::{AtomicU64, Ordering};
    static REVEAL_TEST_COUNTER: AtomicU64 = AtomicU64::new(0);

    fn temp_id_dir(tag: &str) -> std::path::PathBuf {
        let n = REVEAL_TEST_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir =
            std::env::temp_dir().join(format!("ratspeak-vault-{tag}-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }`;

const LOCAL_VAULT_TEMP_DIR_HELPER = `    fn temp_id_dir(tag: &str) -> std::path::PathBuf {
        tempfile::Builder::new()
            .prefix(&format!("ratspeak-vault-{tag}-"))
            .tempdir()
            .unwrap()
            .keep()
    }`;

const UPSTREAM_VAULT_UNLOCK_RESET = `                if write_pin_attempts(&counter, 0).is_err() {
                    tracing::warn!(
                        reason = "pin_count_not_cleared",
                        "could not clear the wrong-PIN count"
                    );
                }
                Ok(unlocked)`;

const LOCAL_VAULT_UNLOCK_RESET = `                write_pin_attempts(&counter, 0)?;
                Ok(unlocked)`;

/**
 * Upstream vault tests still join a predictable name under std::env::temp_dir.
 * Rewrite that helper to tempfile before vendoring so local Semgrep stays green.
 *
 * @param {string} vaultBody
 * @returns {string}
 */
export function sanitizeVendoredVault(vaultBody) {
  const rewrittenTemp = vaultBody.includes(UPSTREAM_VAULT_TEMP_DIR_HELPER)
    ? vaultBody.replace(UPSTREAM_VAULT_TEMP_DIR_HELPER, LOCAL_VAULT_TEMP_DIR_HELPER)
    : vaultBody;
  const rewritten = rewrittenTemp.includes(UPSTREAM_VAULT_UNLOCK_RESET)
    ? rewrittenTemp.replace(UPSTREAM_VAULT_UNLOCK_RESET, LOCAL_VAULT_UNLOCK_RESET)
    : rewrittenTemp;
  if (rewritten.includes('std::env::temp_dir')) {
    throw new Error('vendored vault still uses std::env::temp_dir after sanitize');
  }
  return rewritten;
}

/**
 * @param {string} repoPath
 * @param {string} tag
 * @returns {string}
 */
function fetchRepoFile(repoPath, tag) {
  const encoded = gh([
    'api',
    `repos/${VAULT_REPO}/contents/${repoPath}?ref=${encodeURIComponent(tag)}`,
    '--jq',
    '.content',
  ]);
  return Buffer.from(encoded.replace(/\n/g, ''), 'base64').toString('utf8');
}

/**
 * @param {string} tag
 * @param {string} prefix
 * @returns {string[]}
 */
function listReleaseBlobs(tag, prefix) {
  const tree = JSON.parse(
    gh(['api', `repos/${VAULT_REPO}/git/trees/${encodeURIComponent(tag)}?recursive=1`]),
  );
  const entries = Array.isArray(tree.tree) ? tree.tree : [];
  return entries
    .filter((entry) => entry?.type === 'blob' && String(entry.path ?? '').startsWith(prefix))
    .map((entry) => String(entry.path));
}

/**
 * @param {string} tag
 * @returns {{ sha: string, body: string }}
 */
function fetchVaultFromRatspeakRelease(tag) {
  const commits = JSON.parse(
    gh([
      'api',
      `repos/${VAULT_REPO}/commits?path=${VAULT_LIB_PATH}&sha=${encodeURIComponent(tag)}&per_page=1`,
    ]),
  );
  const sha = String(commits[0]?.sha ?? '');
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error(`Ratspeak Core@${tag}: could not resolve ratspeak-vault commit`);
  }
  const body = fetchRepoFile(VAULT_LIB_PATH, tag);
  if (!body.includes('encrypt_identity')) {
    throw new Error(`Ratspeak Core@${tag}: ratspeak-vault lib.rs content looks wrong`);
  }
  return { sha, body };
}

/**
 * @param {string} dir
 */
function resetVendorDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

/**
 * @param {string} version
 * @returns {string}
 */
function vaultCargoToml(version) {
  return `# Vendored from ratspeak/ratspeak-core crates/ratspeak-vault (${version}).
# Do not edit by hand — refresh via scripts/sync-ratspeak-releases.mjs.
# Local rewrite: test temp dirs use tempfile so unique paths stay off std::env::temp_dir.
# keystore feature stays off: mesh-client only needs passcode seal/unseal.
[package]
name = "ratspeak-vault"
version = "${version}"
edition = "2024"
license = "AGPL-3.0-or-later"
rust-version = "1.90"
publish = false

[features]
keystore = []

[dependencies]
argon2 = "0.5"
base64 = "0.22"
chacha20poly1305 = { version = "0.11", default-features = false, features = ["alloc", "zeroize"] }
hex = "0.4"
ratspeak-api = { path = "../ratspeak-api" }
rns-crypto = { path = "../../../.rsstack/rsReticulum/crates/rns-crypto" }
rns-identity = { path = "../../../.rsstack/rsReticulum/crates/rns-identity" }
serde = { version = "1", features = ["derive"] }
serde_json = "1"
sha2 = "0.11"
thiserror = "2"
tracing = "0.1"
uuid = { version = "1", features = ["v4"] }
zeroize = "1"

[target.'cfg(unix)'.dependencies]
libc = "0.2"

[dev-dependencies]
tempfile = "3"
tokio = { version = "1", features = ["full"] }
`;
}

/**
 * @param {string} version
 * @returns {string}
 */
function apiCargoToml(version) {
  return `# Vendored from ratspeak/ratspeak-core crates/ratspeak-api (${version}).
# Do not edit by hand — refresh via scripts/sync-ratspeak-releases.mjs.
[package]
name = "ratspeak-api"
version = "${version}"
edition = "2024"
license = "AGPL-3.0-or-later"
rust-version = "1.90"
publish = false

[dependencies]
serde = { version = "1", features = ["derive"] }
serde_json = "1"
zeroize = "1"
`;
}

/**
 * @param {string} reticulumSha
 * @returns {string}
 */
function fetchReticulumPersistenceRs(reticulumSha) {
  const encoded = gh([
    'api',
    `repos/ratspeak/rsReticulum/contents/crates/rns-identity/src/persistence.rs?ref=${encodeURIComponent(reticulumSha)}`,
    '--jq',
    '.content',
  ]);
  return Buffer.from(encoded.replace(/\n/g, ''), 'base64').toString('utf8');
}

/**
 * @param {Map<string, { tag: string | null, sha: string }>} resolved
 */
function writePinsEnv(resolved) {
  const lines = [
    '# Resolved from the latest published GitHub Release for each stack repo',
    '# (default-branch tip when a repo has no Releases). Regenerated by',
    '# `node scripts/sync-ratspeak-releases.mjs` / `pnpm run update` — do not',
    '# hand-edit SHAs to hold an older release.',
    '# flake.nix and scripts/clone-ratspeak-stack.sh read these KEY=<40-hex> lines.',
    '',
  ];
  for (const { envKey } of STACK) {
    const hit = resolved.get(envKey);
    if (!hit) throw new Error(`missing resolution for ${envKey}`);
    if (hit.tag) {
      lines.push(`# ${envKey} ← ${hit.tag}`);
    } else {
      lines.push(`# ${envKey} ← default-branch tip (no GitHub Release)`);
    }
    lines.push(`${envKey}=${hit.sha}`);
  }
  lines.push('');
  fs.writeFileSync(PINS_FILE, `${lines.join('\n')}\n`);
}

/**
 * @param {string} tag
 * @param {string} sha
 */
function writeVaultVendor(tag, sha) {
  const version = tag.replace(/^v/i, '');
  resetVendorDir(VAULT_VENDOR_DIR);
  resetVendorDir(API_VENDOR_DIR);

  for (const repoPath of listReleaseBlobs(tag, VAULT_CRATE_PREFIX)) {
    if (repoPath.endsWith('/Cargo.toml')) continue;
    if (VAULT_SKIP_SUFFIXES.some((suffix) => repoPath.endsWith(suffix))) continue;
    if (!repoPath.includes('/src/')) continue;
    const rel = repoPath.slice(VAULT_CRATE_PREFIX.length);
    const dest = path.join(VAULT_VENDOR_DIR, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    let body = fetchRepoFile(repoPath, tag);
    if (repoPath === VAULT_LIB_PATH) body = sanitizeVendoredVault(body);
    fs.writeFileSync(dest, body);
  }

  for (const repoPath of listReleaseBlobs(tag, API_CRATE_PREFIX)) {
    if (!repoPath.includes('/src/')) continue;
    const rel = repoPath.slice(API_CRATE_PREFIX.length);
    const dest = path.join(API_VENDOR_DIR, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, fetchRepoFile(repoPath, tag));
  }

  fs.writeFileSync(path.join(VAULT_VENDOR_DIR, 'Cargo.toml'), vaultCargoToml(version));
  fs.writeFileSync(path.join(API_VENDOR_DIR, 'Cargo.toml'), apiCargoToml(version));
  fs.writeFileSync(
    path.join(VAULT_VENDOR_DIR, 'VENDOR.txt'),
    [
      'Vendored from ratspeak/ratspeak-core crates/ratspeak-vault',
      `Upstream commit: ${sha}`,
      `Release: ${tag}`,
      'Do not edit by hand — refresh via scripts/sync-ratspeak-releases.mjs.',
      '',
    ].join('\n'),
  );
  fs.writeFileSync(
    path.join(API_VENDOR_DIR, 'VENDOR.txt'),
    [
      'Vendored from ratspeak/ratspeak-core crates/ratspeak-api',
      `Release: ${tag}`,
      'Do not edit by hand — refresh via scripts/sync-ratspeak-releases.mjs.',
      '',
    ].join('\n'),
  );
}

function main() {
  /** @type {Map<string, { tag: string | null, sha: string }>} */
  const resolved = new Map();
  console.log('Syncing Ratspeak stack to latest published releases...');
  for (const entry of STACK) {
    const latest = resolveLatest(entry.owner, entry.repo);
    resolved.set(entry.envKey, latest);
    const label = latest.tag ?? 'default-branch';
    console.log(`  ${entry.owner}/${entry.repo}: ${label} → ${latest.sha.slice(0, 12)}`);
  }
  writePinsEnv(resolved);

  const ratspeakCoreTag = gh([
    'release',
    'view',
    '--repo',
    VAULT_REPO,
    '--json',
    'tagName',
    '--jq',
    '.tagName',
  ]);
  console.log(`Syncing identity vault from ${VAULT_REPO} ${ratspeakCoreTag}...`);
  const vault = fetchVaultFromRatspeakRelease(ratspeakCoreTag);
  const reticulum = resolved.get('RS_RETICULUM_PIN');
  if (!reticulum) throw new Error('missing RS_RETICULUM_PIN resolution');
  const persistenceRs = vaultNeedsDurablePersistence(vault.body)
    ? fetchReticulumPersistenceRs(reticulum.sha)
    : '';
  if (!shouldRefreshVaultAgainstReticulum(vault.body, persistenceRs)) {
    console.warn(
      `  Skipping vault refresh from ${ratspeakCoreTag}: needs DurableFileReceipt APIs not in rsReticulum @ ${reticulum.sha.slice(0, 12)} (hold until a release includes them).`,
    );
  } else {
    writeVaultVendor(ratspeakCoreTag, vault.sha);
    console.log(`  ratspeak-vault @ ${vault.sha.slice(0, 12)} (from ${ratspeakCoreTag})`);
  }
  console.log(`Wrote ${path.relative(ROOT, PINS_FILE)}`);
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (entry && import.meta.url === entry) {
  main();
}
