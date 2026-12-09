import { describe, expect, it } from 'vitest';

import { parseSemgrepTargets } from './semgrep-targets.mjs';

describe('semgrep-targets', () => {
  it('reports no explicit scope without a `--` separator', () => {
    expect(parseSemgrepTargets(['node', 'check-semgrep.mjs'])).toEqual({
      explicit: false,
      targets: [],
    });
  });

  it('collects targets after `--` and drops flags', () => {
    expect(
      parseSemgrepTargets(['node', 'x.mjs', '--', 'src/a.ts', '--quiet', 'src/b.mjs']),
    ).toEqual({ explicit: true, targets: ['src/a.ts', 'src/b.mjs'] });
  });

  it('treats an all-fixture scope as explicit and empty', () => {
    expect(
      parseSemgrepTargets(['node', 'x.mjs', '--', 'scripts/semgrep-tests/a.fixture.mjs']),
    ).toEqual({ explicit: true, targets: [] });
  });

  it('excludes fixtures with Windows separators too', () => {
    expect(
      parseSemgrepTargets([
        'node',
        'x.mjs',
        '--',
        'scripts\\semgrep-tests\\a.fixture.mjs',
        'src/a.ts',
      ]),
    ).toEqual({ explicit: true, targets: ['src/a.ts'] });
  });
});
