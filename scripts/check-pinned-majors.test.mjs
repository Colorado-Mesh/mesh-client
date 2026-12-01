// @vitest-environment node
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BLOCKED_UPSTREAM_MAJORS,
  cappedVersionFromRange,
  evaluateDirectDependencyMajors,
  evaluateOverrideMajors,
  majorOf,
  parseDirectDependencies,
  parseOutdatedLatest,
  parseOverrides,
  splitPackageSelector,
  versionLevel,
} from './check-pinned-majors.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const FIXTURE_YAML = `trustPolicy: no-downgrade

overrides:
  # A comment inside the block
  '@babel/core': ^7.29.6
  '@meshtastic/core': npm:@jsr/meshtastic__core@^2.6.6
  brace-expansion: 5.0.9
  cross-spawn@<7.1.2: ^7.1.2
  ip-address: '>=10.3.1'
  markdown-it@<=14.1.1: '>=14.2.0 <15'
  undici@<7.29.0: ^7.29.0
  widget: ^3.1.0
patchedDependencies:
  debug@4.4.3: patches/debug@4.4.3.patch
`;

describe('parseOverrides', () => {
  it('reads quoted keys, selector-scoped keys, aliases, and stops at the next top-level key', () => {
    expect(parseOverrides(FIXTURE_YAML)).toEqual([
      { key: '@babel/core', packageName: '@babel/core', selector: null, range: '^7.29.6' },
      {
        key: '@meshtastic/core',
        packageName: '@jsr/meshtastic__core',
        selector: null,
        range: '^2.6.6',
      },
      { key: 'brace-expansion', packageName: 'brace-expansion', selector: null, range: '5.0.9' },
      {
        key: 'cross-spawn@<7.1.2',
        packageName: 'cross-spawn',
        selector: '<7.1.2',
        range: '^7.1.2',
      },
      { key: 'ip-address', packageName: 'ip-address', selector: null, range: '>=10.3.1' },
      {
        key: 'markdown-it@<=14.1.1',
        packageName: 'markdown-it',
        selector: '<=14.1.1',
        range: '>=14.2.0 <15',
      },
      { key: 'undici@<7.29.0', packageName: 'undici', selector: '<7.29.0', range: '^7.29.0' },
      { key: 'widget', packageName: 'widget', selector: null, range: '^3.1.0' },
    ]);
  });

  it('returns nothing when there is no overrides block', () => {
    expect(parseOverrides('nodeLinker: hoisted\n')).toEqual([]);
  });

  it('parses the real pnpm-workspace.yaml', () => {
    const overrides = parseOverrides(
      fs.readFileSync(path.join(ROOT, 'pnpm-workspace.yaml'), 'utf8'),
    );
    expect(overrides.length).toBeGreaterThan(5);
    // patchedDependencies must not leak into the overrides list.
    expect(overrides.some((o) => o.range.includes('.patch'))).toBe(false);
  });
});

describe('splitPackageSelector', () => {
  it('keeps scopes intact and splits on the version selector', () => {
    expect(splitPackageSelector('@babel/core')).toEqual({
      packageName: '@babel/core',
      selector: null,
    });
    expect(splitPackageSelector('markdown-it@<=14.1.1')).toEqual({
      packageName: 'markdown-it',
      selector: '<=14.1.1',
    });
    expect(splitPackageSelector('@jsr/pkg@^1.2.3')).toEqual({
      packageName: '@jsr/pkg',
      selector: '^1.2.3',
    });
  });
});

describe('cappedVersionFromRange', () => {
  it('caps caret, tilde, and exact ranges at the latest version they allow', () => {
    expect(cappedVersionFromRange('^7.29.0')).toMatchObject({ major: 7, minorSignificant: false });
    expect(cappedVersionFromRange('~8.1.0')).toMatchObject({
      major: 8,
      minor: 1,
      minorSignificant: true,
    });
    expect(cappedVersionFromRange('5.0.9')).toMatchObject({
      major: 5,
      minor: 0,
      minorSignificant: true,
    });
  });

  it('keeps 0.x minors as breaking boundaries', () => {
    expect(cappedVersionFromRange('^0.8.3')).toMatchObject({ major: 0, minor: 8 });
    expect(cappedVersionFromRange('^1.2.3')).toMatchObject({ major: 1, minorSignificant: false });
  });

  it('uses the upper bound when one is present', () => {
    expect(cappedVersionFromRange('>=14.2.0 <15')).toMatchObject({ major: 14, minor: 0 });
    expect(cappedVersionFromRange('>=14.2.0 <15.0.0')).toMatchObject({ major: 14, minor: 0 });
    expect(cappedVersionFromRange('>=15.1.0 <15.2.0')).toMatchObject({ major: 15, minor: 1 });
    expect(cappedVersionFromRange('<0.19')).toMatchObject({ major: 0, minor: 18 });
    expect(cappedVersionFromRange('>=0.18.2 <0.19')).toMatchObject({ major: 0, minor: 18 });
  });

  it('treats unbounded ranges as uncapped', () => {
    expect(cappedVersionFromRange('>=10.3.1')).toBeNull();
    expect(cappedVersionFromRange('*')).toBeNull();
    expect(cappedVersionFromRange('')).toBeNull();
    expect(cappedVersionFromRange('latest')).toBeNull();
  });
});

describe('versionLevel', () => {
  it('reads major and minor, and tolerates a leading non-digit prefix', () => {
    expect(versionLevel('8.10.0')).toEqual({ major: 8, minor: 10 });
    expect(versionLevel('v41.10.7')).toEqual({ major: 41, minor: 10 });
    expect(versionLevel('nonsense')).toBeNull();
    expect(majorOf('8.10.0')).toBe(8);
  });
});

describe('evaluateOverrideMajors', () => {
  const overrides = [
    { key: 'widget', packageName: 'widget', selector: null, range: '^3.1.0' },
    { key: 'gadget', packageName: 'gadget', selector: null, range: '^2.0.0' },
    { key: 'floor-only', packageName: 'floor-only', selector: null, range: '>=1.2.3' },
    { key: 'gizmo@<7.1.2', packageName: 'gizmo', selector: '<7.1.2', range: '^7.1.2' },
  ];

  it('reports an unscoped stale major as drift', () => {
    const { drifts } = evaluateOverrideMajors({
      overrides,
      latestByPackage: new Map([
        ['widget', '5.0.0'],
        ['gadget', '2.4.1'],
        ['floor-only', '9.0.0'],
        ['gizmo', '8.0.0'],
      ]),
    });
    expect(drifts).toHaveLength(1);
    expect(drifts[0]).toMatchObject({ packageName: 'widget', latest: '5.0.0' });
  });

  it('treats a scoped override as a floor, not a pin', () => {
    const { drifts, scoped } = evaluateOverrideMajors({
      overrides,
      latestByPackage: new Map([
        ['widget', '3.2.0'],
        ['gadget', '2.4.1'],
        ['floor-only', '9.0.0'],
        ['gizmo', '8.0.0'],
      ]),
    });
    expect(drifts).toEqual([]);
    expect(scoped.map((s) => s.packageName)).toEqual(['gizmo']);
  });

  it('detects minor drift for exact pins and tilde ranges', () => {
    const { drifts } = evaluateOverrideMajors({
      overrides: [
        { key: 'exact', packageName: 'exact', selector: null, range: '3.50.0' },
        { key: 'tilde', packageName: 'tilde', selector: null, range: '~4.1.0' },
        { key: 'caret', packageName: 'caret', selector: null, range: '^5.1.0' },
      ],
      latestByPackage: new Map([
        ['exact', '3.52.0'],
        ['tilde', '4.2.0'],
        ['caret', '5.9.0'],
      ]),
    });
    expect(drifts.map((d) => d.packageName)).toEqual(['exact', 'tilde']);
  });

  it('detects 0.x minor drift', () => {
    const { drifts } = evaluateOverrideMajors({
      overrides: [{ key: 'tiny', packageName: 'tiny', selector: null, range: '^0.8.3' }],
      latestByPackage: new Map([['tiny', '0.11.0']]),
    });
    expect(drifts).toHaveLength(1);
  });

  it('skips instead of warning when the registry lookup failed', () => {
    const { drifts, skipped } = evaluateOverrideMajors({
      overrides,
      latestByPackage: new Map([
        ['widget', null],
        ['gadget', null],
        ['floor-only', null],
        ['gizmo', null],
      ]),
    });
    expect(drifts).toEqual([]);
    // `floor-only` is uncapped, so it is never looked at.
    expect(skipped.map((s) => s.packageName)).toEqual(['widget', 'gadget']);
  });

  it('skips unparsable latest versions', () => {
    const { drifts, skipped } = evaluateOverrideMajors({
      overrides: [{ key: 'widget', packageName: 'widget', selector: null, range: '^3.1.0' }],
      latestByPackage: new Map([['widget', 'not-a-version']]),
    });
    expect(drifts).toEqual([]);
    expect(skipped[0].reason).toMatch(/unparsable/);
  });
});

describe('parseDirectDependencies', () => {
  it('collects dependencies, devDependencies, aliases, and skips local specs', () => {
    const entries = parseDirectDependencies(
      JSON.stringify({
        dependencies: {
          widget: '^1.2.3',
          local: 'file:../local',
          aliased: 'npm:@jsr/pkg@^2.0.0',
        },
        devDependencies: { gadget: '~3.4.5' },
        optionalDependencies: { portal: 'portal:../p' },
      }),
    );
    expect(entries).toEqual([
      { packageName: 'widget', key: 'widget', range: '^1.2.3', field: 'dependencies' },
      { packageName: '@jsr/pkg', key: 'aliased', range: '^2.0.0', field: 'dependencies' },
      { packageName: 'gadget', key: 'gadget', range: '~3.4.5', field: 'devDependencies' },
    ]);
  });
});

describe('evaluateDirectDependencyMajors', () => {
  const dependencies = [
    { packageName: 'widget', key: 'widget', range: '^3.1.0', field: 'dependencies' },
    { packageName: 'gadget', key: 'gadget', range: '^2.0.0', field: 'devDependencies' },
  ];

  it('reports a direct dependency behind the latest major', () => {
    const { drifts } = evaluateDirectDependencyMajors({
      dependencies,
      latestByPackage: new Map([
        ['widget', '4.0.0'],
        ['gadget', '2.1.0'],
      ]),
      blocked: {},
    });
    expect(drifts.map((d) => d.packageName)).toEqual(['widget']);
  });

  it('keeps a documented upstream block out of drift', () => {
    const { drifts, blocked } = evaluateDirectDependencyMajors({
      dependencies,
      latestByPackage: new Map([
        ['widget', '4.0.0'],
        ['gadget', '2.1.0'],
      ]),
      blocked: { widget: { latest: '4.0.0', reason: 'consumer@1 requires ^3' } },
    });
    expect(drifts).toEqual([]);
    expect(blocked[0]).toMatchObject({ packageName: 'widget', reason: 'consumer@1 requires ^3' });
  });

  it('fails a block entry that is no longer blocked', () => {
    const { blocked, staleBlocked } = evaluateDirectDependencyMajors({
      dependencies: [dependencies[0]],
      latestByPackage: new Map([['widget', '3.9.0']]),
      blocked: { widget: { latest: '4.0.0', reason: 'consumer@1 requires ^3' } },
    });
    expect(blocked).toEqual([]);
    expect(staleBlocked[0].packageName).toBe('widget');
  });

  it('fails a block entry when a newer major appeared past the recorded one', () => {
    const { staleBlocked } = evaluateDirectDependencyMajors({
      dependencies: [dependencies[0]],
      latestByPackage: new Map([['widget', '5.0.0']]),
      blocked: { widget: { latest: '4.0.0', reason: 'consumer@1 requires ^3' } },
    });
    expect(staleBlocked[0]).toMatchObject({ latest: '5.0.0', recorded: '4.0.0' });
  });

  it('treats a package absent from pnpm outdated as current', () => {
    const { drifts, skipped } = evaluateDirectDependencyMajors({
      dependencies,
      latestByPackage: new Map([['gadget', '2.1.0']]),
      blocked: {},
    });
    expect(drifts).toEqual([]);
    expect(skipped).toEqual([]);
  });

  it('skips offline lookups', () => {
    const { drifts, skipped } = evaluateDirectDependencyMajors({
      dependencies,
      latestByPackage: new Map([
        ['widget', null],
        ['gadget', '2.1.0'],
      ]),
      blocked: {},
    });
    expect(drifts).toEqual([]);
    expect(skipped[0].packageName).toBe('widget');
  });
});

describe('parseOutdatedLatest', () => {
  it('reads latest per package and tolerates empty or malformed output', () => {
    expect([
      ...parseOutdatedLatest('{"widget":{"current":"1.0.0","latest":"2.0.0"}}').entries(),
    ]).toEqual([['widget', '2.0.0']]);
    expect(parseOutdatedLatest('').size).toBe(0);
    expect(parseOutdatedLatest('not json').size).toBe(0);
  });
});

describe('real repository policy', () => {
  it('records every blocked major against a direct dependency that still declares it', () => {
    const dependencies = parseDirectDependencies(
      fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'),
    );
    for (const packageName of Object.keys(BLOCKED_UPSTREAM_MAJORS)) {
      expect(dependencies.map((d) => d.packageName)).toContain(packageName);
    }
  });

  it('never caps an unscoped override below the latest known major (offline-safe smoke)', () => {
    // Network-free invariant: an override that exists only as a version floor must carry
    // a selector; otherwise it is a repo-wide pin and needs review.
    const overrides = parseOverrides(
      fs.readFileSync(path.join(ROOT, 'pnpm-workspace.yaml'), 'utf8'),
    );
    const unscoped = overrides.filter((o) => o.selector === null);
    expect(unscoped.length).toBeGreaterThan(0); // aliases and platform pins remain
    for (const override of unscoped) {
      expect(override.range).not.toMatch(/^(>=|\*|latest)$/);
    }
  });
});
