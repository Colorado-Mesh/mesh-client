import { describe, expect, it } from 'vitest';

import { parseSarnegShare, serializeSarnegShare } from './shareFormat';

describe('sarneg shareFormat', () => {
  it('serializes primary only', () => {
    expect(serializeSarnegShare('BLACKHORSE', [])).toBe('SARNEG1:BLACKHORSE');
  });

  it('serializes dated words sorted', () => {
    expect(
      serializeSarnegShare('BLACKHORSE', [
        { date: '2026-12-02', word: 'QZWMXTRKVJ' },
        { date: '2026-12-01', word: 'ABCDEFGHJK' },
      ]),
    ).toBe('SARNEG1:BLACKHORSE;2026-12-01=ABCDEFGHJK;2026-12-02=QZWMXTRKVJ');
  });

  it('parses primary and dated words', () => {
    expect(parseSarnegShare('SARNEG1:BLACKHORSE;2026-12-01=ABCDEFGHJK')).toEqual({
      primary: 'BLACKHORSE',
      dated: [{ date: '2026-12-01', word: 'ABCDEFGHJK' }],
    });
  });

  it('rejects malformed shares', () => {
    expect(parseSarnegShare('NOPE')).toBeNull();
    expect(parseSarnegShare('SARNEG1:SHORT')).toBeNull();
    expect(parseSarnegShare('SARNEG1:BLACKHORSE;bad=ABCDEFGHJK')).toBeNull();
  });

  it('rejects non-calendar UTC dates', () => {
    expect(parseSarnegShare('SARNEG1:BLACKHORSE;2026-02-30=ABCDEFGHJK')).toBeNull();
    expect(parseSarnegShare('SARNEG1:BLACKHORSE;2025-02-29=ABCDEFGHJK')).toBeNull();
    expect(serializeSarnegShare('BLACKHORSE', [{ date: '2026-02-30', word: 'ABCDEFGHJK' }])).toBe(
      'SARNEG1:BLACKHORSE',
    );
  });
});
