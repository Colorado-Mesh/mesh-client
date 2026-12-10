// @vitest-environment node
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

const LOG_SERVICE_SOURCE = readFileSync(join(__dirname, 'log-service.ts'), 'utf-8');

describe('log-service disk writes (sanitization contract)', () => {
  it('passes every appendFile / writeFileSync log payload through sanitizeLogPayloadForDisk', () => {
    expect(LOG_SERVICE_SOURCE).toContain('sanitizeLogPayloadForDisk');
    const appendFileCalls = LOG_SERVICE_SOURCE.match(/\.appendFile\(/g) ?? [];
    const appendFileSyncCalls = LOG_SERVICE_SOURCE.match(/\.appendFileSync\(/g) ?? [];
    const writeFileSyncCalls = LOG_SERVICE_SOURCE.match(/fs\.writeFileSync\(/g) ?? [];
    expect(appendFileCalls.length).toBe(2);
    expect(appendFileSyncCalls.length).toBe(1);
    // The only writeFileSync left is the empty truncate; every payload write is append-only.
    expect(writeFileSyncCalls.length).toBe(1);
    expect(LOG_SERVICE_SOURCE).toMatch(/fs\.writeFileSync\(\s*p\s*,\s*''/);
    expect((LOG_SERVICE_SOURCE.match(/sanitizeLogPayloadForDisk\(/g) ?? []).length).toBe(3);
    expect(LOG_SERVICE_SOURCE).toMatch(
      /\.appendFile\(\s*p\s*,\s*sanitizeLogPayloadForDisk\(lines\.join\(''\)\)/,
    );
    expect(LOG_SERVICE_SOURCE).toMatch(
      /appendFile\(\s*getLogFilePath\(\)\s*,\s*sanitizeLogPayloadForDisk\(line\)/,
    );
    expect(LOG_SERVICE_SOURCE).toMatch(
      /appendFileSync\(\s*getLogFilePath\(\)\s*,\s*sanitizeLogPayloadForDisk\(line\)/,
    );
    expect(LOG_SERVICE_SOURCE).not.toMatch(/fs\.writeFileSync\(\s*getLogFilePath\(\)/);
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
