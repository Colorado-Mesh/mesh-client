import { describe, expect, it } from 'vitest';

import {
  decodeSarneg,
  encodeSarneg,
  encodeSarnegPreview,
  hasSarnegMarker,
  looksLikeUnmarkedSarneg,
  resolveWordForTimestamp,
  SARNEG_TAG,
  stripMultipartPrefix,
  stripSarnegTag,
  utcDateString,
} from './codec';

const WORD = 'BLACKHORSE';

describe('encodeSarnegPreview', () => {
  it('returns wire text plus segments marking only substituted digits', () => {
    const preview = encodeSarnegPreview('17S 4823', { word: WORD });
    expect(preview.wire).toBe(`${SARNEG_TAG} LRs KSAC`);
    expect(preview.includeTag).toBe(true);
    expect(preview.segments).toEqual([
      { text: 'LR', encoded: true },
      { text: 's ', encoded: false },
      { text: 'KSAC', encoded: true },
    ]);
  });

  it('treats a kept MGRS prefix as cleartext segments', () => {
    const preview = encodeSarnegPreview('17S 4823', {
      word: WORD,
      keepGridZoneInClear: true,
    });
    expect(preview.wire).toBe(`${SARNEG_TAG} 17s KSAC`);
    expect(preview.segments).toEqual([
      { text: '17s ', encoded: false },
      { text: 'KSAC', encoded: true },
    ]);
  });

  it('returns no encoded segments when the draft has no digits', () => {
    const preview = encodeSarnegPreview('hello there', { word: WORD, includeTag: false });
    expect(preview.wire).toBe('hello there');
    expect(preview.segments.every((segment) => !segment.encoded)).toBe(true);
  });
});

describe('sarneg mention pass-through', () => {
  it('leaves @[Display Name] tokens untouched, including digits and case', () => {
    expect(encodeSarneg('@[W0RM T-M9] grid 17S', { word: WORD })).toBe(
      `${SARNEG_TAG} @[W0RM T-M9] grid LRs`,
    );
  });

  it('decodes the body but not capitals inside a mention label', () => {
    expect(decodeSarneg(`${SARNEG_TAG} @[W0RM T-M9] grid LRs`, WORD)).toBe('@[W0RM T-M9] grid 17s');
  });

  it('ignores mention capitals for the unmarked heuristic', () => {
    expect(looksLikeUnmarkedSarneg('@[WORM] hello', WORD)).toBe(false);
    expect(looksLikeUnmarkedSarneg('@[WORM] LRs', WORD)).toBe(true);
  });

  it('does not mark mention characters as encoded in the preview', () => {
    const preview = encodeSarnegPreview('@[W0RM T-M9] 17S', { word: WORD });
    expect(preview.segments[0]).toEqual({ text: '@[W0RM T-M9] ', encoded: false });
    expect(preview.segments.some((segment) => segment.encoded)).toBe(true);
  });
});

describe('sarneg codec golden vectors', () => {
  it('encodes grid 17S 4823 with tag', () => {
    expect(encodeSarneg('17S 4823', { word: WORD })).toBe(`${SARNEG_TAG} LRs KSAC`);
  });

  it('decodes tagged grid back with lowercase band letter', () => {
    expect(decodeSarneg(`${SARNEG_TAG} LRs KSAC`, WORD)).toBe('17s 4823');
  });

  it('encodes Meet 906.875 at 1830 (letters lowercased, digits mapped)', () => {
    expect(encodeSarneg('Meet 906.875 at 1830', { word: WORD })).toBe(
      `${SARNEG_TAG} meet EBO.SRH at LSCB`,
    );
  });

  it('keeps MGRS grid zone in clear when enabled', () => {
    expect(encodeSarneg('17S 4823', { word: WORD, keepGridZoneInClear: true })).toBe(
      `${SARNEG_TAG} 17s KSAC`,
    );
  });

  it('encodes ordinary distances fully when keepGridZoneInClear is on', () => {
    expect(encodeSarneg('5km away', { word: WORD, keepGridZoneInClear: true })).toBe(
      `${SARNEG_TAG} Hkm away`,
    );
  });

  it('keeps full MGRS zone+square prefix in clear', () => {
    expect(encodeSarneg('17TPE1234567890', { word: WORD, keepGridZoneInClear: true })).toBe(
      `${SARNEG_TAG} 17tpeLACKHORSEB`,
    );
  });

  it('keeps lowercase lines after a mixed-draft tag until a blank line', () => {
    const wire = `On my way\n${SARNEG_TAG} meet at LSCB\nnear the gate\ngrid LRs KSAC`;
    expect(decodeSarneg(wire, WORD)).toBe('meet at 1830\nnear the gate\ngrid 17s 4823');
    expect(stripSarnegTag(`hello\n${SARNEG_TAG} LRs KSAC\nbye`)).toEqual({
      tagged: true,
      body: 'LRs KSAC\nbye',
    });
    expect(decodeSarneg(`hello\n${SARNEG_TAG} LRs KSAC\n\nbye`, WORD)).toBe('17s 4823');
  });

  it('does not treat a word after a zone-like prefix as an MGRS grid', () => {
    expect(encodeSarneg('10A team meets at 1830', { word: WORD, keepGridZoneInClear: true })).toBe(
      `${SARNEG_TAG} LBa team meets at LSCB`,
    );
  });

  it('decodes a multiline tagged composer block after existing cleartext', () => {
    const wire = encodeSarneg('17S 4823\nsardot 045 2.35km', { word: WORD });
    const mixed = `hello\n${wire}`;
    expect(stripSarnegTag(mixed).tagged).toBe(true);
    expect(decodeSarneg(mixed, WORD)).toBe('17s 4823\nsardot 045 2.35km');
  });

  it('encodes without tag when includeTag is false', () => {
    expect(encodeSarneg('17S 4823', { word: WORD, includeTag: false })).toBe('LRs KSAC');
  });

  it('encodes sardot digits with BLACKHORSE', () => {
    expect(encodeSarneg('sardot 045 2.35km', { word: WORD, includeTag: false })).toBe(
      'sardot BKH A.CHkm',
    );
  });

  it('stripSarnegTag detects tag', () => {
    expect(stripSarnegTag(`${SARNEG_TAG} LRs KSAC`)).toEqual({
      tagged: true,
      body: 'LRs KSAC',
    });
    expect(stripSarnegTag('LRs KSAC')).toEqual({ tagged: false, body: 'LRs KSAC' });
  });

  it('looksLikeUnmarkedSarneg requires two consecutive code capitals', () => {
    expect(looksLikeUnmarkedSarneg('LRs KSAC', WORD)).toBe(true);
    expect(looksLikeUnmarkedSarneg('hello world', WORD)).toBe(false);
    expect(looksLikeUnmarkedSarneg('L x', WORD)).toBe(false);
  });

  it('looksLikeUnmarkedSarneg rejects cleartext capitals outside the word', () => {
    // G is not in BLACKHORSE; the old streak check matched the "SE" by itself.
    expect(looksLikeUnmarkedSarneg('Good morning from SE Aurora', WORD)).toBe(false);
    // R and H are in the word, but C/W/F/V/P in the weather text are not.
    expect(
      looksLikeUnmarkedSarneg('Highlands Ra Tonight: Clear 29°F SW@9 59%RH Vis:10mi', WORD),
    ).toBe(false);
  });

  it('looksLikeUnmarkedSarneg rejects bodies that still contain digits', () => {
    expect(looksLikeUnmarkedSarneg('meet at 1830', WORD)).toBe(false);
    expect(looksLikeUnmarkedSarneg('LRs KSAC 4823', WORD)).toBe(false);
  });

  it('looksLikeUnmarkedSarneg allows a kept leading MGRS zone', () => {
    expect(looksLikeUnmarkedSarneg('17s KSAC', WORD)).toBe(true);
    expect(looksLikeUnmarkedSarneg('17sKSAC', WORD)).toBe(true);
    expect(looksLikeUnmarkedSarneg('17s KSAC 4823', WORD)).toBe(false);
    expect(looksLikeUnmarkedSarneg('17sKSAC 4823', WORD)).toBe(false);
  });

  it('strips a leading multi-part prefix for detection', () => {
    expect(stripMultipartPrefix('[1/2] LRs KSAC')).toBe('LRs KSAC');
    expect(stripMultipartPrefix('[1/2] @[WORM] LRs KSAC')).toBe('@[WORM] LRs KSAC');
    expect(stripMultipartPrefix('meet [1/2] LRs KSAC')).toBe('meet [1/2] LRs KSAC');
    expect(stripMultipartPrefix('LRs KSAC')).toBe('LRs KSAC');
  });

  it('hasSarnegMarker flags the marker only at the start of a line', () => {
    expect(hasSarnegMarker(`${SARNEG_TAG} LRs KSAC`)).toBe(true);
    expect(hasSarnegMarker(`  ${SARNEG_TAG} LRs KSAC`)).toBe(true);
    expect(hasSarnegMarker(`on my way\n${SARNEG_TAG} LRs KSAC`)).toBe(true);
    expect(hasSarnegMarker(`please decode as ${SARNEG_TAG} later`)).toBe(false);
    expect(hasSarnegMarker('LRs KSAC')).toBe(false);
  });

  it('resolveWordForTimestamp prefers dated UTC word', () => {
    const dated = [{ date: '2026-12-01', word: 'QZWMXTRKVJ' }];
    const at = Date.UTC(2026, 11, 1, 15, 0, 0);
    expect(resolveWordForTimestamp(WORD, dated, at)).toBe('QZWMXTRKVJ');
    expect(resolveWordForTimestamp(WORD, dated, Date.UTC(2026, 11, 2))).toBe(WORD);
  });

  it('utcDateString tolerates out-of-range and non-finite timestamps', () => {
    const fallback = Date.UTC(2026, 11, 8, 12);
    expect(utcDateString(Number.MAX_SAFE_INTEGER, fallback)).toBe('2026-12-08');
    expect(utcDateString(Number.POSITIVE_INFINITY, fallback)).toBe('2026-12-08');
    expect(utcDateString(Number.NaN, fallback)).toBe('2026-12-08');
    expect(resolveWordForTimestamp(WORD, [], Number.MAX_SAFE_INTEGER)).toBe(WORD);
  });
});
