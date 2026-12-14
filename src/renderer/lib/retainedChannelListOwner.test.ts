import { describe, expect, it } from 'vitest';

import { shouldReplaceRetainedChannelList } from './retainedChannelListOwner';

describe('shouldReplaceRetainedChannelList', () => {
  it('keeps the list when the incoming node is the same radio', () => {
    expect(shouldReplaceRetainedChannelList(111, 111)).toBe(false);
  });

  it('drops the list when a different nonzero radio connects', () => {
    expect(shouldReplaceRetainedChannelList(111, 222)).toBe(true);
  });

  it('does not treat 0 / null as a new radio', () => {
    expect(shouldReplaceRetainedChannelList(111, 0)).toBe(false);
    expect(shouldReplaceRetainedChannelList(null, 222)).toBe(false);
    expect(shouldReplaceRetainedChannelList(undefined, 222)).toBe(false);
    expect(shouldReplaceRetainedChannelList(0, 222)).toBe(false);
  });
});
