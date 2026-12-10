// @vitest-environment node
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

const LOG_SERVICE_SOURCE = readFileSync(join(__dirname, 'log-service.ts'), 'utf-8');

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
  // that carries a payload still sanitizes first. The single bare
  // `writeFileSync(path, '')` truncates the active log and has no payload.
  it('never adds a disk write sink that skips sanitizeLogPayloadForDisk', () => {
    const sink =
      /fs\.(?:promises\.)?(?:appendFile|appendFileSync|writeFileSync)\s*\(|\.appendFile(?:Sync)?\s*\(/g;
    const calls: string[] = [];
    let match: RegExpExecArray | null;
    while ((match = sink.exec(LOG_SERVICE_SOURCE)) !== null) {
      const end = LOG_SERVICE_SOURCE.indexOf(');', match.index);
      calls.push(LOG_SERVICE_SOURCE.slice(match.index, end < 0 ? undefined : end + 2));
    }
    expect(calls.length).toBeGreaterThanOrEqual(3);
    for (const call of calls) {
      const truncates = /writeFileSync\(\s*[^,]+,\s*''/.test(call);
      if (truncates) continue;
      expect(call).toContain('sanitizeLogPayloadForDisk');
    }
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
