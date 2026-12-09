/**
 * Number-of-the-day challenge reply: integers such that challenge + reply = numberOfDay.
 * UI shows `reply = numberOfDay - challenge` (may be negative or >9; caller displays as-is).
 */
export function replyForChallenge(numberOfDay: number, challenge: number): number {
  if (!Number.isFinite(numberOfDay) || !Number.isFinite(challenge)) {
    throw new Error('replyForChallenge: non-finite input');
  }
  return numberOfDay - challenge;
}

/** Case-insensitive single-letter match for letter-of-the-day. */
export function letterChallengeOk(letterOfDay: string, offered: string): boolean {
  const expected = letterOfDay.trim().toUpperCase();
  const got = offered.trim().toUpperCase();
  if (expected.length !== 1 || !/^[A-Z]$/.test(expected)) return false;
  if (got.length !== 1 || !/^[A-Z]$/.test(got)) return false;
  return expected === got;
}
