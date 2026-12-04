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

  it('keeps importer edges and snapshot deps when a peer suffix contains a slash', () => {
    const graph = parsePnpmLockGraph(`
lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      react-i18next:
        specifier: ^18.0.0
        version: 18.0.3(@types/react@19.3.3)(i18next@27.2.10(typescript@5.9.3))
      '@scope/alias':
        specifier: npm:@scope/real@1.0.0
        version: '@scope/real@1.0.0(@types/node@22.0.0)'

snapshots:

  react-i18next@18.0.3(@types/react@19.3.3)(i18next@27.2.10(typescript@5.9.3)):
    dependencies:
      peerdep: 7.29.17(@babel/core@7.29.17)

  '@scope/real@1.0.0(@types/node@22.0.0)': {}

  peerdep@7.29.17(@babel/core@7.29.17): {}
`);
    expect(graph.get('pkg:npm/react-i18next@18.0.3')).toMatchObject({
      relationship: 'direct',
      scope: 'runtime',
    });
    expect([...graph.get('pkg:npm/react-i18next@18.0.3').deps]).toEqual([
      'pkg:npm/peerdep@7.29.17',
    ]);
    expect(graph.get('pkg:npm/%40scope/real@1.0.0')).toMatchObject({
      relationship: 'direct',
      scope: 'runtime',
    });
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
