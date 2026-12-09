import { describe, expect, it } from 'vitest';

import { letterChallengeOk, replyForChallenge } from './dayChallenge';

describe('sarneg dayChallenge', () => {
  it('replies with numberOfDay - challenge', () => {
    expect(replyForChallenge(17, 8)).toBe(9);
    expect(replyForChallenge(5, 9)).toBe(-4);
  });

  it('checks letter of the day', () => {
    expect(letterChallengeOk('K', 'k')).toBe(true);
    expect(letterChallengeOk('K', 'X')).toBe(false);
    expect(letterChallengeOk('KY', 'K')).toBe(false);
  });
});
