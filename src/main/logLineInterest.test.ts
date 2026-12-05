import { afterEach, describe, expect, it } from 'vitest';

import {
  adjustLogLineInterest,
  getLogLineInterest,
  resetLogLineInterestForTests,
} from './logLineInterest';

describe('logLineInterest', () => {
  afterEach(() => {
    resetLogLineInterestForTests();
  });

  it('starts at zero and increments/decrements', () => {
    expect(getLogLineInterest()).toBe(0);
    expect(adjustLogLineInterest(1)).toBe(1);
    expect(adjustLogLineInterest(1)).toBe(2);
    expect(adjustLogLineInterest(-1)).toBe(1);
  });

  it('does not go below zero', () => {
    expect(adjustLogLineInterest(-1)).toBe(0);
  });

  it('rejects invalid delta', () => {
    expect(() => adjustLogLineInterest(2)).toThrow(/delta must be 1 or -1/);
  });
});
