#!/usr/bin/env node
/**
 * Build a GitHub dependency-submission snapshot from pnpm-lock.yaml and, when
 * GITHUB_TOKEN is set, POST it. The snapshot is this file's parse of the lockfile.
 * It does not download or execute a detector binary.
 *
 * The Submission API authorizes the upload with the job's GITHUB_TOKEN
 * (`contents: write`). An OIDC id-token is not part of that request.
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const LOCKFILE = 'pnpm-lock.yaml';
const CORRELATOR = 'pnpm-lockfile';

function unquote(value) {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/** `name@version` plus an optional pnpm peer suffix `(...)`. */
export function parsePackageSpec(spec) {
  const raw = unquote(spec);
  const peerAt = raw.indexOf('(');
  const base = peerAt === -1 ? raw : raw.slice(0, peerAt);
  const at = base.lastIndexOf('@');
  if (at <= 0) return null;
  const name = base.slice(0, at);
  const version = base.slice(at + 1);
  if (!name || !version) return null;
  return { name, version };
}

export function packageUrl(name, version) {
  const encodedName = name.startsWith('@') ? `%40${name.slice(1)}` : name;
  return `pkg:npm/${encodedName}@${version}`;
}

/**
 * A peer suffix can contain `/` (`18.0.3(@types/react@19.3.3)`). Decide from the
 * suffix-free base: a scoped or path spec is complete; anything else is `name@version`.
 */
function packageSpecFromEdge(depName, versionField) {
  const raw = unquote(versionField);
  const peerAt = raw.indexOf('(');
  const base = peerAt === -1 ? raw : raw.slice(0, peerAt);
  if (base.startsWith('@') || base.includes('/')) return parsePackageSpec(raw);
  return parsePackageSpec(`${unquote(depName)}@${raw}`);
}

/**
 * pnpm lockfile v9: `importers` for direct edges, `snapshots` for the resolved graph.
 * Package keys may carry a peer suffix; the purl uses the name and version only.
 */
export function parsePnpmLockGraph(lockText) {
  /** @type {Map<string, { relationship: 'direct' | 'indirect', scope: 'runtime' | 'development', deps: Set<string> }>} */
  const byPurl = new Map();
  let section = '';
  let snapshotKey = '';
  /** @type {'dependencies' | 'devDependencies' | 'optionalDependencies' | ''} */
  let importerField = '';
  let importerDepName = '';
  let inSnapshotDeps = false;

  const ensure = (purl) => {
    let row = byPurl.get(purl);
    if (!row) {
      row = { relationship: 'indirect', scope: 'runtime', deps: new Set() };
      byPurl.set(purl, row);
    }
    return row;
  };

  for (const line of lockText.split('\n')) {
    if (line.length > 0 && !line.startsWith(' ') && !line.startsWith('#') && line.endsWith(':')) {
      section = line.slice(0, -1);
      snapshotKey = '';
      importerField = '';
      importerDepName = '';
      inSnapshotDeps = false;
      continue;
    }
    if (section === 'importers') {
      if (/^ {4}[a-zA-Z]/.test(line) && line.trimEnd().endsWith(':') && !line.startsWith('     ')) {
        const field = line.trim().slice(0, -1);
        importerField =
          field === 'dependencies' ||
          field === 'devDependencies' ||
          field === 'optionalDependencies'
            ? field
            : '';
        importerDepName = '';
        continue;
      }
      if (
        importerField &&
        /^ {6}\S/.test(line) &&
        line.trimEnd().endsWith(':') &&
        !line.startsWith('       ')
      ) {
        importerDepName = unquote(line.trim().slice(0, -1));
        continue;
      }
      if (importerDepName && line.trimStart().startsWith('version:')) {
        const parsed = packageSpecFromEdge(importerDepName, line.trim().slice('version:'.length));
        importerDepName = '';
        if (!parsed) continue;
        const row = ensure(packageUrl(parsed.name, parsed.version));
        row.relationship = 'direct';
        if (importerField === 'devDependencies') {
          if (row.runtimeDirect !== true) row.scope = 'development';
        } else {
          row.scope = 'runtime';
          row.runtimeDirect = true;
        }
      }
      continue;
    }
    if (section !== 'snapshots') continue;
    if (line.startsWith('  ') && !line.startsWith('   ') && line.trimEnd().endsWith(':')) {
      snapshotKey = line.slice(2).trim().slice(0, -1);
      inSnapshotDeps = false;
      const parsed = parsePackageSpec(snapshotKey);
      if (parsed) ensure(packageUrl(parsed.name, parsed.version));
      continue;
    }
    if (!snapshotKey) continue;
    const trimmed = line.trim();
    if (trimmed === 'dependencies:' || trimmed === 'optionalDependencies:') {
      inSnapshotDeps = true;
      continue;
    }
    if (line.startsWith('    ') && !line.startsWith('      ')) {
      inSnapshotDeps = false;
      continue;
    }
    if (!inSnapshotDeps || !line.startsWith('      ')) continue;
    const sep = trimmed.indexOf(':');
    if (sep <= 0) continue;
    const depName = unquote(trimmed.slice(0, sep).trim());
    const depVersion = unquote(trimmed.slice(sep + 1).trim());
    const parent = parsePackageSpec(snapshotKey);
    const dep = packageSpecFromEdge(depName, depVersion);
    if (!parent || !dep) continue;
    ensure(packageUrl(parent.name, parent.version)).deps.add(packageUrl(dep.name, dep.version));
    ensure(packageUrl(dep.name, dep.version));
  }
  return byPurl;
}

export function buildPnpmDependencySnapshot(lockText, meta) {
  const byPurl = parsePnpmLockGraph(lockText);
  /** @type {Record<string, { package_url: string, relationship: string, scope: string, dependencies?: string[] }>} */
  const resolved = {};
  for (const [purl, row] of byPurl) {
    const dependencies = [...row.deps].filter((dep) => dep !== purl).sort();
    resolved[purl] = {
      package_url: purl,
      relationship: row.relationship,
      scope: row.scope,
      ...(dependencies.length > 0 ? { dependencies } : {}),
    };
  }
  if (Object.keys(resolved).length === 0) {
    throw new Error('pnpm lockfile snapshot has no packages');
  }
  return {
    version: 0,
    sha: meta.sha,
    ref: meta.ref,
    job: { correlator: CORRELATOR, id: meta.jobId },
    detector: {
      name: 'mesh-client-pnpm-lockfile',
      version: '1',
      url: 'https://github.com/Colorado-Mesh/mesh-client',
    },
    scanned: meta.scanned,
    manifests: {
      [LOCKFILE]: {
        name: LOCKFILE,
        file: { source_location: LOCKFILE },
        resolved,
      },
    },
  };
}

async function submitSnapshot(snapshot, token, repository) {
  const response = await fetch(
    `https://api.github.com/repos/${repository}/dependency-graph/snapshots`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: JSON.stringify(snapshot),
    },
  );
  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `dependency snapshot submission failed: HTTP ${response.status} ${body.slice(0, 500)}`,
    );
  }
}

async function main() {
  const token = process.env.GITHUB_TOKEN ?? '';
  const repository = process.env.GITHUB_REPOSITORY ?? '';
  const sha = process.env.GITHUB_SHA ?? '';
  const ref = process.env.GITHUB_REF ?? '';
  if (!token || !repository || !sha || !ref) {
    throw new Error('GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_SHA, and GITHUB_REF are required');
  }
  const lockText = readFileSync(LOCKFILE, 'utf8');
  const snapshot = buildPnpmDependencySnapshot(lockText, {
    sha,
    ref,
    jobId: process.env.GITHUB_RUN_ID || sha,
    scanned: new Date().toISOString(),
  });
  await submitSnapshot(snapshot, token, repository);
  const count = Object.keys(snapshot.manifests[LOCKFILE].resolved).length;
  console.log(`Submitted ${count} pnpm packages for ${sha} (${CORRELATOR})`);
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
