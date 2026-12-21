import { describe, expect, it } from 'vitest';

import { resolveRngitLocalRef, resolveRngitRefAfterLoad } from './rngitRefs';

const refs = [
  { name: 'refs/heads/main', target: 'a'.repeat(40) },
  { name: 'refs/heads/dev', target: 'b'.repeat(40) },
];

describe('rngit refs', () => {
  it('resolves HEAD only from the local copy head', () => {
    expect(resolveRngitLocalRef('HEAD', 'refs/heads/local')).toBe('refs/heads/local');
    expect(resolveRngitLocalRef('HEAD', null)).toBeNull();
    expect(resolveRngitLocalRef('HEAD', undefined)).toBeNull();
    expect(resolveRngitLocalRef('HEAD', 'HEAD')).toBeNull();
  });

  it('passes an explicitly selected branch or tag through unchanged', () => {
    expect(resolveRngitLocalRef('refs/heads/dev', 'refs/heads/main')).toBe('refs/heads/dev');
    expect(resolveRngitLocalRef('refs/tags/v1.0', null)).toBe('refs/tags/v1.0');
  });

  it('keeps a selected ref on refresh and falls back to HEAD when it disappears', () => {
    expect(resolveRngitRefAfterLoad(null, refs)).toBe('HEAD');
    expect(resolveRngitRefAfterLoad('HEAD', refs)).toBe('HEAD');
    expect(resolveRngitRefAfterLoad('refs/heads/dev', refs)).toBe('refs/heads/dev');
    expect(resolveRngitRefAfterLoad('refs/heads/removed', refs)).toBe('HEAD');
  });
});
