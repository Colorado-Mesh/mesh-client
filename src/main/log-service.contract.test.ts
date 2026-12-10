// @vitest-environment node
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

const LOG_SERVICE_SOURCE = readFileSync(join(__dirname, 'log-service.ts'), 'utf-8');

const DISK_WRITE_SINK_RE =
  /fs\.(?:promises\.)?(?:appendFile|appendFileSync|writeFileSync)\s*\(|\.appendFile(?:Sync)?\s*\(/g;

/** Slice one call from its sink start through the matching close paren.
 *  Parens inside string literals and comments are ignored so a literal `(` in
 *  an unsanitized payload cannot swallow a later sanitized call. */
function extractCall(source: string, matchIndex: number): string {
  const open = source.indexOf('(', matchIndex);
  if (open < 0) return source.slice(matchIndex);
  let depth = 0;
  let quote: string | null = null;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = open; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote != null) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') {
      depth -= 1;
      if (depth === 0) return source.slice(matchIndex, i + 1);
    }
  }
  return source.slice(matchIndex);
}

/** `writeFileSync(path, '')` truncates the active log and carries no payload. */
function isTruncationOnlyCall(call: string): boolean {
  return /writeFileSync\(\s*[^,]+,\s*''/.test(call);
}

/** Every payload-carrying disk write call that does not sanitize first. */
function unsanitizedDiskWriteCalls(source: string): string[] {
  const calls: string[] = [];
  let match: RegExpExecArray | null;
  DISK_WRITE_SINK_RE.lastIndex = 0;
  while ((match = DISK_WRITE_SINK_RE.exec(source)) !== null) {
    const call = extractCall(source, match.index);
    if (!isTruncationOnlyCall(call) && !call.includes('sanitizeLogPayloadForDisk')) {
      calls.push(call);
    }
  }
  return calls;
}

describe('log-service disk writes (sanitization contract)', () => {
  it('passes every appendFile / appendFileSync log payload through sanitizeLogPayloadForDisk', () => {
    expect(LOG_SERVICE_SOURCE).toContain('sanitizeLogPayloadForDisk');
    expect(LOG_SERVICE_SOURCE).toMatch(
      /\.appendFile\(\s*p\s*,\s*sanitizeLogPayloadForDisk\(lines\.join\(''\)\)/,
    );
    expect(LOG_SERVICE_SOURCE).toMatch(
      /appendFile\(\s*getLogFilePath\(\)\s*,\s*sanitizeLogPayloadForDisk\(line\)/,
    );
    expect(LOG_SERVICE_SOURCE).toMatch(
      /appendFileSync\(\s*getLogFilePath\(\)\s*,\s*sanitizeLogPayloadForDisk\(line\)/,
    );
  });

  // Guards the contract without pinning the number of sinks: a refactor may
  // switch appendFile → appendFileSync (or add a sink) as long as every write
  // that carries a payload still sanitizes first. Calls are inspected one at a
  // time, so one sanitized sink cannot hide an unsanitized addition.
  it('never adds a disk write sink that skips sanitizeLogPayloadForDisk', () => {
    expect(unsanitizedDiskWriteCalls(LOG_SERVICE_SOURCE)).toEqual([]);
  });

  it('flags only the unsanitized call in a mixed source', () => {
    const source = [
      "await fs.promises.appendFile(path, sanitizeLogPayloadForDisk(line), 'utf8');",
      "await fs.promises.appendFile(path, nextLine, 'utf8');",
      "fs.writeFileSync(path, '', { encoding: 'utf8' });",
      // A literal '(' in an unsanitized payload must not swallow the next call.
      "fs.appendFileSync(path, 'oops ( unsanitized');",
      'fs.appendFileSync(path, sanitizeLogPayloadForDisk(line));',
    ].join('\n');
    const flagged = unsanitizedDiskWriteCalls(source);
    expect(flagged).toHaveLength(2);
    expect(flagged[0]).toContain('nextLine');
    expect(flagged[1]).toContain('oops ( unsanitized');
  });
});

describe('log-service appendLine filter ordering', () => {
  it('drops gated debug/info lines before paying for sanitizeLogMessage', () => {
    const start = LOG_SERVICE_SOURCE.indexOf('export function appendLine(');
    const body = LOG_SERVICE_SOURCE.slice(start, LOG_SERVICE_SOURCE.indexOf('\n}\n', start));
    const gateReturn = body.search(/isAlwaysPersistedLogMessage\(message\)\)\s*return;/);
    const firstSanitize = body.indexOf('sanitizeLogMessage(');
    expect(gateReturn).toBeGreaterThan(-1);
    expect(firstSanitize).toBeGreaterThan(gateReturn);
  });
});
