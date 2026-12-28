/**
 * Thin adapter over `@mecp/mecp` (the MECP reference codec maintained in
 * https://github.com/mecp-org/MECP). The dependency tracks `latest` so the app
 * always follows the spec repository's protocol release.
 *
 * This module keeps the app's existing `ParsedMessage` / `EncodeResult` shapes
 * and adds an inbound freetext-extraction bound for hostile oversized payloads.
 */

import type { DecodeResult } from '@mecp/mecp';
import {
  decode as decodeReference,
  encode as encodeReference,
  protocolVersion,
  utf8Bytes,
} from '@mecp/mecp';

import type { EncodeResult, ParsedMessage, Severity } from './types';
import { CODE_REGEX, MAX_MESSAGE_BYTES } from './types';

export type { CategoryLetter, EncodeResult, LanguageFile, ParsedMessage, Severity } from './types';
export { CATEGORIES, CODE_REGEX, MAX_MESSAGE_BYTES } from './types';

/** Protocol release the installed codec implements (the npm version is the same string). */
export const MECP_PROTOCOL_VERSION = protocolVersion;

/**
 * Soft ceiling (UTF-16 code units) for freetext convention extraction. Protocol
 * wire max is 200 bytes; this allows generous inbound slack without running
 * regex/claim work on multi-MiB hostile LXMF bodies (composer/DB caps do not
 * apply before decode).
 */
export const FREETEXT_EXTRACT_MAX_CHARS = 16 * 1024;

const FORBIDDEN_BREAK = /[\n\f\r\u0085\u2028\u2029]/;

function isDecodeSpace(ch: string | undefined): boolean {
  if (ch === undefined) return false;
  return (
    ch === '\t' ||
    ch === ' ' ||
    ch === '\u00A0' ||
    ch === '\u1680' ||
    (ch >= '\u2000' && ch <= '\u200A') ||
    ch === '\u202F' ||
    ch === '\u205F' ||
    ch === '\u3000'
  );
}

function stripTrailingLineEnding(input: string): string {
  if (input.endsWith('\r\n')) return input.slice(0, -2);
  if (input.endsWith('\n') || input.endsWith('\r')) return input.slice(0, -1);
  return input;
}

function trimTrailingDecodeSpace(input: string): string {
  let end = input.length;
  while (end > 0 && isDecodeSpace(input[end - 1])) end -= 1;
  return input.slice(0, end);
}

function isCodeAt(text: string, index: number): boolean {
  return index + 3 <= text.length && CODE_REGEX.test(text.slice(index, index + 3));
}

interface Envelope {
  severity: Severity;
  codes: string[];
  freetext: string;
}

/**
 * Envelope-only parse used only above FREETEXT_EXTRACT_MAX_CHARS, mirroring the
 * reference decoder's loop (no regex) so oversized payloads cannot force
 * convention extraction.
 */
function extractEnvelopeLite(input: string): Envelope | null {
  const text = trimTrailingDecodeSpace(stripTrailingLineEnding(input));
  if (!text || FORBIDDEN_BREAK.test(text)) return null;
  if (text.length < 10 || !text.startsWith('MECP/') || text[6] !== '/') return null;
  const severity = text[5];
  if (severity < '0' || severity > '3') return null;
  let i = 7;
  if (!isCodeAt(text, i)) return null;
  const codes = [text.slice(i, i + 3)];
  i += 3;
  while (i < text.length) {
    const wsStart = i;
    while (i < text.length && isDecodeSpace(text[i])) i += 1;
    if (i === wsStart) return null;
    if (isCodeAt(text, i) && (i + 3 === text.length || isDecodeSpace(text[i + 3]))) {
      codes.push(text.slice(i, i + 3));
      i += 3;
      continue;
    }
    const freetext = text.slice(i);
    if (!freetext) return { severity: Number(severity) as Severity, codes, freetext: '' };
    if (isDecodeSpace(freetext[0]) || isDecodeSpace(freetext[freetext.length - 1])) return null;
    return { severity: Number(severity) as Severity, codes, freetext };
  }
  return { severity: Number(severity) as Severity, codes, freetext: '' };
}

function emptyParsed(input: string): ParsedMessage {
  return {
    valid: false,
    severity: null,
    codes: [],
    isDrill: false,
    freetext: null,
    extracted: {
      count: null,
      gps: null,
      duration: null,
      durationToken: null,
      reference: null,
      language: null,
      timestamp: null,
      callsign: null,
      appDesignator: null,
    },
    warnings: [],
    raw: input,
  };
}

function isDrillCodes(codes: readonly string[]): boolean {
  return codes.includes('D01') || codes.includes('D02');
}

function fromReferenceDecode(input: string, decoded: DecodeResult): ParsedMessage {
  const durationClaim = decoded.claims.find((claim) => claim.name === 'duration');
  const conventions = decoded.conventions;
  return {
    valid: true,
    severity: decoded.severity,
    codes: decoded.codes,
    isDrill: isDrillCodes(decoded.codes),
    freetext: decoded.freetext.length > 0 ? decoded.freetext : null,
    extracted: {
      count: conventions.pax ?? null,
      gps: conventions.gps ?? null,
      duration: conventions.duration ?? null,
      durationToken: durationClaim
        ? decoded.freetext.slice(durationClaim.start, durationClaim.end)
        : null,
      reference: conventions.reference ?? null,
      language: conventions.language ?? null,
      timestamp: conventions.timestamp ?? null,
      callsign: conventions.callsign ?? null,
      appDesignator: conventions.appDesignator ?? null,
    },
    warnings: [],
    raw: input,
  };
}

/**
 * Decode an MECP message string into the app's ParsedMessage shape.
 * Invalid input returns `{ valid: false }` instead of null (legacy contract).
 */
export function decode(input: string): ParsedMessage {
  if (input.length > FREETEXT_EXTRACT_MAX_CHARS) {
    const env = extractEnvelopeLite(input);
    if (!env) return emptyParsed(input);
    if (env.freetext.length > FREETEXT_EXTRACT_MAX_CHARS) {
      return {
        ...emptyParsed(input),
        valid: true,
        severity: env.severity,
        codes: env.codes,
        isDrill: isDrillCodes(env.codes),
        freetext: env.freetext.length > 0 ? env.freetext : null,
      };
    }
  }
  const decoded = decodeReference(input);
  if (!decoded) return emptyParsed(input);
  return fromReferenceDecode(input, decoded);
}

function isBeaconCode(codes: readonly string[], code: string): boolean {
  return codes.includes(code);
}

/** Check if codes contain B01 (automated distress beacon active). */
export function isBeacon(codes: string[]): boolean {
  return isBeaconCode(codes, 'B01');
}

/** Check if codes contain B02 (beacon acknowledged). */
export function isBeaconAck(codes: string[]): boolean {
  return isBeaconCode(codes, 'B02');
}

/** Check if codes contain B03 (cancel beacon). */
export function isBeaconCancel(codes: string[]): boolean {
  return isBeaconCode(codes, 'B03');
}

/** UTF-8 byte length of a string. */
export function getByteLength(text: string): number {
  return utf8Bytes(text);
}

export interface EncodeOptions {
  /** Structured §6.1 callsign (`~CALLSIGN`); normalized and placed in canonical position. */
  callsign?: string;
}

/**
 * Encode a message through the reference encoder (canonical §6.6 output for
 * the fields it receives). Returns the legacy result shape plus `ok`/`error`.
 */
export function encode(
  severity: Severity,
  codes: string[],
  freetext?: string,
  opts?: EncodeOptions,
): EncodeResult {
  const trimmed = freetext === undefined ? undefined : freetext.trim();
  const result = encodeReference({
    severity,
    codes,
    freetext: trimmed ? trimmed : undefined,
    callsign: opts?.callsign,
  });
  if (result.ok) {
    const decoded = decodeReference(result.text);
    const expectedCodes = [...codes].sort();
    const actualCodes = decoded?.codes ?? [];
    if (
      actualCodes.length !== expectedCodes.length ||
      actualCodes.some((code, index) => code !== expectedCodes[index])
    ) {
      const error = 'Freetext starts with a code token';
      return {
        ok: false,
        error,
        message: result.text,
        byteLength: result.bytes,
        overLimit: false,
        warnings: [error],
      };
    }
    return {
      ok: true,
      error: null,
      message: result.text,
      byteLength: result.bytes,
      overLimit: false,
      warnings: [],
    };
  }
  const message = result.text ?? '';
  const byteLength = result.bytes ?? (message ? getByteLength(message) : 0);
  return {
    ok: false,
    error: result.error,
    message,
    byteLength,
    overLimit: byteLength > MAX_MESSAGE_BYTES,
    warnings: [result.error],
  };
}
