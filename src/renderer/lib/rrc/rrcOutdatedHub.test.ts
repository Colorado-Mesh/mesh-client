import { describe, expect, it } from 'vitest';

import { isOutdatedRrcHub } from './rrcOutdatedHub';

describe('isOutdatedRrcHub', () => {
  it('flags a hub whose last announce had no stamp extension', () => {
    expect(isOutdatedRrcHub({ announce_stamped: false })).toBe(true);
  });

  it('does not flag stamped or unknown hubs', () => {
    expect(isOutdatedRrcHub({ announce_stamped: true })).toBe(false);
    expect(isOutdatedRrcHub({ announce_stamped: null })).toBe(false);
    expect(isOutdatedRrcHub({})).toBe(false);
    expect(isOutdatedRrcHub(undefined)).toBe(false);
  });
});
