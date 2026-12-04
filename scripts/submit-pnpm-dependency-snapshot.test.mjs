import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import {
  buildPnpmDependencySnapshot,
  packageUrl,
  parsePackageSpec,
  parsePnpmLockGraph,
} from './submit-pnpm-dependency-snapshot.mjs';

const FIXTURE = `
lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      left-pad:
        specifier: ^1.0.0
        version: 1.2.3
    devDependencies:
      '@scope/dev':
        specifier: ^2.0.0
        version: 2.0.0

snapshots:

  left-pad@1.2.3:
    dependencies:
      inner: 3.0.0

  '@scope/dev@2.0.0': {}

  inner@3.0.0: {}
`;

describe('pnpm dependency snapshot', () => {
  it('parses a peer-suffixed package spec down to name and version', () => {
    expect(parsePackageSpec("'@babel/core@7.29.17(supports-color@11.0.0)'")).toEqual({
      name: '@babel/core',
      version: '7.29.17',
    });
    expect(packageUrl('@babel/core', '7.29.17')).toBe('pkg:npm/%40babel/core@7.29.17');
  });

  it('marks importer edges direct and keeps another package indirect', () => {
    const graph = parsePnpmLockGraph(FIXTURE);
    expect(graph.get('pkg:npm/left-pad@1.2.3')).toMatchObject({
      relationship: 'direct',
      scope: 'runtime',
    });
    expect([...graph.get('pkg:npm/left-pad@1.2.3').deps]).toEqual(['pkg:npm/inner@3.0.0']);
    expect(graph.get('pkg:npm/%40scope/dev@2.0.0')).toMatchObject({
      relationship: 'direct',
      scope: 'development',
    });
    expect(graph.get('pkg:npm/inner@3.0.0')?.relationship).toBe('indirect');
  });

  it('builds a version-0 snapshot from the repo lockfile', () => {
    const lockText = readFileSync('pnpm-lock.yaml', 'utf8');
    const snapshot = buildPnpmDependencySnapshot(lockText, {
      sha: 'abc',
      ref: 'refs/heads/main',
      jobId: '1',
      scanned: '2026-12-04T00:00:00.000Z',
    });
    expect(snapshot.version).toBe(0);
    expect(snapshot.job.correlator).toBe('pnpm-lockfile');
    const resolved = snapshot.manifests['pnpm-lock.yaml'].resolved;
    const electron = Object.keys(resolved).find((purl) => purl.startsWith('pkg:npm/electron@'));
    expect(electron).toBeTruthy();
    const jsYaml = Object.keys(resolved).find((purl) => purl.startsWith('pkg:npm/js-yaml@'));
    expect(resolved[jsYaml]).toMatchObject({ relationship: 'direct', scope: 'development' });
  });
});
