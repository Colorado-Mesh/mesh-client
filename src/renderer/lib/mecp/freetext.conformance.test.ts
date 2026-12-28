/**
 * MECP freetext conformance — mirrors mecp-org/MECP v1.6.1 freetext tests against
 * the `@mecp/mecp` reference codec and its pinned fixture.
 *
 * Upstream cases use `{ title, input, expect, message, canonical }` (manifest
 * schemaVersion 3): `expect` is the full decoded convention map (null values =
 * not decoded), or `null` when the message is invalid. `message` holds severity,
 * codes, and remaining freetext after convention claims. `canonical` is the
 * §6.6 re-encode.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { decode as decodeReference } from '@mecp/mecp';
import { describe, expect, it } from 'vitest';

import { decode, FREETEXT_EXTRACT_MAX_CHARS, MECP_PROTOCOL_VERSION } from './engine';
import manifest from './freetext/manifest.json';
import tests from './freetext/tests.json';

const ROOT = dirname(fileURLToPath(import.meta.url));

interface FreetextTestMessage {
  severity: number;
  codes: string[];
  freetext: string;
}

interface FreetextTestCase {
  title: string;
  input: string;
  expect: Record<string, unknown> | null;
  message: FreetextTestMessage | null;
  canonical: string | null;
}

const CASES = tests satisfies FreetextTestCase[];

/** Match upstream check-freetext.mjs: omit null expect entries (same as absent). */
function stripNullExpect(expectMap: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(expectMap).filter(([, v]) => v !== null));
}

/** Full convention map from one message through the app adapter, or null when invalid. */
function decodeMessageConventions(input: string): Record<string, unknown> | null {
  const parsed = decode(input);
  if (!parsed.valid) return null;
  const got: Record<string, unknown> = {};
  if (parsed.extracted.appDesignator != null) got.appDesignator = parsed.extracted.appDesignator;
  if (parsed.extracted.count != null) got.pax = parsed.extracted.count;
  if (parsed.extracted.gps != null) got.gps = parsed.extracted.gps;
  if (parsed.extracted.duration != null) got.duration = parsed.extracted.duration;
  if (parsed.extracted.reference != null) got.reference = parsed.extracted.reference;
  if (parsed.extracted.language != null) got.language = parsed.extracted.language;
  if (parsed.extracted.timestamp != null) got.timestamp = parsed.extracted.timestamp;
  if (parsed.extracted.callsign != null) got.callsign = parsed.extracted.callsign;
  return got;
}

describe('MECP freetext patterns fixture', () => {
  it('pins the freetext tests.json manifest to the installed codec release', () => {
    expect(manifest.protocolVersion).toBe(MECP_PROTOCOL_VERSION);
    expect(manifest.schemaVersion).toBe(3);
    expect(manifest.tests).toBe('tests.json');
    expect(manifest.patterns).toBe('patterns.json');
    expect(manifest.schema).toBe('schema.json');
  });

  it('vendors tests.json beside manifest.json', () => {
    const raw = readFileSync(join(ROOT, 'freetext/tests.json'), 'utf8');
    expect(JSON.parse(raw)).toEqual(tests);
  });
});

describe('MECP freetext conformance (upstream tests.json)', () => {
  it.each(CASES)('$title', (t) => {
    const got = decodeMessageConventions(t.input);
    if (t.expect === null) {
      expect(got).toBeNull();
      expect(t.message).toBeNull();
      expect(t.canonical).toBeNull();
      return;
    }
    expect(got).toEqual(stripNullExpect(t.expect));

    const reference = decodeReference(t.input);
    expect(reference?.message).toEqual(t.message);
    expect(reference?.canonical).toBe(t.canonical);
  });

  it('decode() still accepts spaced duration tokens on ingest', () => {
    expect(decode('MECP/2/R03 45 min').extracted.duration).toBe(45);
    expect(decode('MECP/2/R03 ETA 1h 30min').extracted.duration).toBe(90);
  });

  it('decode() surfaces the same duration/callsign/reference extractions', () => {
    const duration = decode('MECP/2/R03 45min');
    expect(duration.valid).toBe(true);
    expect(duration.extracted.duration).toBe(45);
    expect(duration.extracted.durationToken).toBe('45min');
    expect(decode('MECP/3/L06 45min').extracted.duration).toBeNull();

    // Any positive min/h/d total, no 1440-minute upper bound
    expect(decode('MECP/2/R03 2d').extracted.duration).toBe(2880);
    expect(decode('MECP/2/R03 48h').extracted.duration).toBe(2880);
    expect(decode('MECP/2/R03 2880min').extracted.duration).toBe(2880);

    // First by position; seconds are not a duration unit
    expect(decode('MECP/2/R03 2d 45min').extracted.duration).toBe(2880);
    expect(decode('MECP/2/R03 30s').extracted.duration).toBeNull();
    expect(decode('MECP/2/R03 30s 45min').extracted.duration).toBe(45);

    const cs = decode('MECP/3/L20 ~DL/OK1ABC');
    expect(cs.extracted.callsign).toBe('DL/OK1ABC');
    expect(decode('MECP/3/L20 ~W1AW-9').extracted.callsign).toBeNull();

    const ref = decode('MECP/2/C08 #base-camp,');
    expect(ref.extracted.reference).toBe('base-camp');

    const ts = decode('MECP/3/L06 @2460 @1400 @1530');
    expect(ts.extracted.timestamp).toBe('14:00');
  });

  it('decode() strips one trailing CR/LF and accepts trailing §6.6 whitespace', () => {
    expect(decode('MECP/1/T05 T05 damaged\n').valid).toBe(true);
    expect(decode('MECP/1/T05 T05 damaged\r\n').valid).toBe(true);
    expect(decode('MECP/1/T05 foo\nbar').valid).toBe(false);
    expect(decode('MECP/1/T05 ').valid).toBe(true);
    expect(decode('MECP/1/M01  T05  x').codes).toEqual(['M01', 'T05']);
    expect(decode('MECP/0/B01\uFEFFhelp').valid).toBe(false);
  });

  it('skips convention extraction for oversized freetext (inbound DoS bound)', () => {
    const huge = `MECP/2/R03 ${'9'.repeat(FREETEXT_EXTRACT_MAX_CHARS + 1)}min`;
    const parsed = decode(huge);
    expect(parsed.valid).toBe(true);
    expect(parsed.codes).toEqual(['R03']);
    expect(parsed.extracted.duration).toBeNull();
    expect(parsed.extracted.count).toBeNull();
  });
});
