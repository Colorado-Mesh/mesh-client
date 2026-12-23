// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { evaluateNodeEngineFloor, parseLockedNodeEngines } from './check-node-engine.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const FIXTURE_LOCK = `lockfileVersion: '9.0'
packages:
  jsdom@31.3.0:
    resolution: {integrity: sha512-test}
    engines: {node: ^22.22.2 || ^24.15.0 || >=26.0.0}
  '@platformatic/dynamic-buffer@0.6.0':
    resolution: {integrity: sha512-test}
    engines: {node: '>= 22.19.0'}
  '@testing-library/jest-dom@8.0.0':
    resolution: {integrity: sha512-test}
    engines: {node: '>=22', npm: '>=6', yarn: '>=1'}
`;

describe('parseLockedNodeEngines', () => {
  it('extracts unquoted and quoted package engine ranges', () => {
    expect(parseLockedNodeEngines(FIXTURE_LOCK)).toEqual([
      { packageName: 'jsdom@31.3.0', range: '^22.22.2 || ^24.15.0 || >=26.0.0' },
      { packageName: '@platformatic/dynamic-buffer@0.6.0', range: '>= 22.19.0' },
      { packageName: '@testing-library/jest-dom@8.0.0', range: '>=22' },
    ]);
  });

  it('ignores package blocks without engines.node', () => {
    expect(parseLockedNodeEngines('packages:\n  plain@1.0.0:\n    resolution: {}\n')).toEqual([]);
  });
});

describe('evaluateNodeEngineFloor', () => {
  const lockedEngines = parseLockedNodeEngines(FIXTURE_LOCK);

  it('passes when the declared floor satisfies every locked range', () => {
    expect(evaluateNodeEngineFloor({ declaredEngine: '>=24.15.0', lockedEngines })).toMatchObject({
      error: null,
      floor: '24.15.0',
      drifts: [],
    });
  });

  it('flags a declared floor rejected by a locked dependency', () => {
    expect(evaluateNodeEngineFloor({ declaredEngine: '>=22.19.0', lockedEngines })).toMatchObject({
      error: null,
      floor: '22.19.0',
      drifts: [{ packageName: 'jsdom@31.3.0', range: '^22.22.2 || ^24.15.0 || >=26.0.0' }],
    });
  });

  it('rejects an invalid engines.node declaration', () => {
    expect(evaluateNodeEngineFloor({ declaredEngine: 'not-a-range', lockedEngines })).toMatchObject(
      { error: expect.stringContaining('invalid package.json engines.node') },
    );
  });

  it('skips unparsable dependency engine ranges instead of crashing', () => {
    expect(
      evaluateNodeEngineFloor({
        declaredEngine: '>=24.15.0',
        lockedEngines: [{ packageName: 'weird@1.0.0', range: 'nightly' }],
      }),
    ).toMatchObject({
      error: null,
      drifts: [],
      skipped: [{ packageName: 'weird@1.0.0', range: 'nightly' }],
    });
  });

  it('matches the repository package.json floor against the real lockfile', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const lock = fs.readFileSync(path.join(ROOT, 'pnpm-lock.yaml'), 'utf8');
    expect(
      evaluateNodeEngineFloor({
        declaredEngine: pkg.engines.node,
        lockedEngines: parseLockedNodeEngines(lock),
      }),
    ).toMatchObject({
      error: null,
      floor: '24.15.0',
      drifts: [],
    });
  });
});
