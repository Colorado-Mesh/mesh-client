import { describe, expect, it } from 'vitest';

import {
  LID_UNIQUE_SUPPORTED_CONFIDENCE,
  lidLabelLanguage,
  normalizeLidText,
  resolveLidDetection,
} from './resolveLidDetection';

describe('normalizeLidText', () => {
  it('lowercases and collapses newlines', () => {
    expect(normalizeLidText('Buenas\r\ntardes')).toBe('buenas tardes');
  });
});

describe('lidLabelLanguage', () => {
  it('strips the fastText label prefix', () => {
    expect(lidLabelLanguage('__label__es')).toBe('es');
    expect(lidLabelLanguage('__label__pt-BR')).toBe('pt');
  });
});

describe('resolveLidDetection', () => {
  it('returns null for empty guesses and preserves unsupported-only detections (CHAT-35)', () => {
    expect(resolveLidDetection([])).toBeNull();
    expect(resolveLidDetection([[0.9, '__label__eo']])).toEqual({
      language: 'eo',
      confidence: 0.9,
    });
    expect(resolveLidDetection([[0.98, '__label__ar']])).toEqual({
      language: 'ar',
      confidence: 0.98,
    });
  });

  it('does not promote a weaker supported runner-up when an unsupported language wins (CHAT-35)', () => {
    expect(
      resolveLidDetection([
        [0.62, '__label__sv'],
        [0.36, '__label__nl'],
        [0.01, '__label__de'],
      ]),
    ).toEqual({ language: 'sv', confidence: 0.62 });
    expect(
      resolveLidDetection([
        [0.55, '__label__eo'],
        [0.4, '__label__es'],
        [0.05, '__label__pt'],
      ]),
    ).toEqual({ language: 'eo', confidence: 0.55 });
  });

  it('returns the dominant unsupported label instead of a tiny supported tail (CHAT-35)', () => {
    expect(
      resolveLidDetection([
        [0.98, '__label__eo'],
        [0.014, '__label__es'],
      ]),
    ).toEqual({ language: 'eo', confidence: 0.98 });
  });

  it('keeps raw confidence when supported winner mass is below LID_MIN_RAW_SCORE', () => {
    expect(
      resolveLidDetection([
        [0.2, '__label__es'],
        [0.15, '__label__eo'],
      ]),
    ).toEqual({ language: 'es', confidence: 0.2 });
  });

  it('refuses unique-winner promotion when an unsupported competitor is nearly tied (CHAT-35)', () => {
    const detection = resolveLidDetection([
      [0.4, '__label__nl'],
      [0.38, '__label__sv'],
      [0.01, '__label__de'],
    ]);
    expect(detection?.language).toBe('nl');
    expect(detection?.confidence).toBeCloseTo(0.4 / (0.4 + 0.38));
    expect(detection!.confidence).toBeLessThan(0.7);
  });

  it('coalesces unsupported Ibero-Romance aliases into Spanish confidence', () => {
    const detection = resolveLidDetection([
      [0.48, '__label__es'],
      [0.3, '__label__pt'],
      [0.12, '__label__gl'],
      [0.08, '__label__ca'],
      [0.02, '__label__an'],
    ]);
    expect(detection?.language).toBe('es');
    expect(detection?.confidence).toBeCloseTo(0.7);
  });

  it('uses pairwise decision confidence for Romance splits without merging es+pt', () => {
    const detection = resolveLidDetection([
      [0.4789, '__label__es'],
      [0.1874, '__label__pt'],
      [0.1285, '__label__it'],
      [0.1181, '__label__en'],
    ]);
    expect(detection?.language).toBe('es');
    // 0.4789 / (0.4789 + 0.1874) ≈ 0.719 — clears the 0.7 router gate
    expect(detection?.confidence).toBeCloseTo(0.4789 / (0.4789 + 0.1874));
    expect(detection!.confidence).toBeGreaterThanOrEqual(0.7);
  });

  it('promotes a unique supported winner split across unsupported labels', () => {
    const detection = resolveLidDetection([
      [0.6809, '__label__es'],
      [0.0743, '__label__io'],
      [0.0549, '__label__qu'],
      [0.0259, '__label__la'],
    ]);
    expect(detection).toEqual({
      language: 'es',
      confidence: LID_UNIQUE_SUPPORTED_CONFIDENCE,
    });
  });

  it('rejects near coin-flips between supported languages', () => {
    const detection = resolveLidDetection([
      [0.42, '__label__es'],
      [0.41, '__label__pt'],
    ]);
    expect(detection?.language).toBe('es');
    expect(detection?.confidence).toBeCloseTo(0.42 / (0.42 + 0.41));
    expect(detection!.confidence).toBeLessThan(0.7);
  });

  it('caps coalesced confidence at 1', () => {
    expect(
      resolveLidDetection([
        [0.8, '__label__es'],
        [0.3, '__label__gl'],
      ]),
    ).toEqual({ language: 'es', confidence: 1 });
  });
});
