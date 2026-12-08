import { describe, expect, it } from 'vitest';

import { CRISIS_LOG_MAX_ENTRIES, CrisisLog, resetCrisisLogForTests } from './crisisLog';

describe('CrisisLog', () => {
  it('appends, bounds retention, and exports', () => {
    const log = new CrisisLog();
    log.append('start', 1000);
    log.append('note', 2000);
    expect(log.size).toBe(2);
    expect(log.exportJson()).toContain('start');
    expect(log.exportCsv().split('\n')[0]).toBe('at,iso,text');
    for (let i = 0; i < CRISIS_LOG_MAX_ENTRIES + 10; i++) {
      log.append(`n${i}`, 3000 + i);
    }
    expect(log.size).toBe(CRISIS_LOG_MAX_ENTRIES);
    resetCrisisLogForTests();
  });
});
