import { describe, expect, it } from 'vitest';

import { resolveRngitLocalRef, resolveRngitRefAfterLoad } from './rngitRefs';

const refs = [
  { name: 'refs/heads/main', target: 'a'.repeat(40) },
  { name: 'refs/heads/dev', target: 'b'.repeat(40) },
];

describe('rngit refs', () => {
  it('resolves HEAD to the local copy head before the remote head', () => {
    expect(resolveRngitLocalRef('HEAD', 'refs/heads/local', 'refs/heads/remote', refs)).toBe(
      'refs/heads/local',
    );
    expect(resolveRngitLocalRef('HEAD', null, 'refs/heads/remote', refs)).toBe('refs/heads/remote');
    expect(resolveRngitLocalRef('HEAD', null, null, refs)).toBe('refs/heads/main');
    expect(resolveRngitLocalRef('HEAD', null, null, [])).toBeNull();
  });

  it('passes an explicitly selected branch or tag through unchanged', () => {
    expect(resolveRngitLocalRef('refs/heads/dev', 'refs/heads/main', null, refs)).toBe(
      'refs/heads/dev',
    );
    expect(resolveRngitLocalRef('refs/tags/v1.0', null, null, refs)).toBe('refs/tags/v1.0');
  });

  it('keeps a selected ref on refresh and falls back to HEAD when it disappears', () => {
    expect(resolveRngitRefAfterLoad(null, refs)).toBe('HEAD');
    expect(resolveRngitRefAfterLoad('HEAD', refs)).toBe('HEAD');
    expect(resolveRngitRefAfterLoad('refs/heads/dev', refs)).toBe('refs/heads/dev');
    expect(resolveRngitRefAfterLoad('refs/heads/removed', refs)).toBe('HEAD');
  });
});
