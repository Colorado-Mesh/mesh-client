// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { redactSensitiveForReport } from './crash-report-redaction';

describe('redactSensitiveForReport credentials', () => {
  it.each([
    ['Authorization: Basic dXNlcjpwYXNz', 'Authorization: Basic <redacted>'],
    ['authorization: basic dXNlcjpwYXNz failed', 'authorization: basic <redacted> failed'],
    ['Proxy-Authorization: Basic dXNlcjpwYXNz', 'Proxy-Authorization: Basic <redacted>'],
    ['Authorization: Bearer eyJhbGciOiJ.abc.def', 'Authorization: Bearer <redacted>'],
    ['Authorization: dXNlcjpwYXNz', 'Authorization: <redacted>'],
    ['Authorization: Digest username="bob", response="abc"', 'Authorization: <redacted>'],
    [
      "{ Authorization: 'Basic dXNlcjpwYXNz', host: 'h' }",
      "{ Authorization: '<redacted>', host: 'h' }",
    ],
    [
      "rawHeaders: [ 'Authorization', 'Basic dXNlcjpwYXNz' ]",
      "rawHeaders: [ 'Authorization', 'Basic <redacted>' ]",
    ],
  ])('redacts the header credential in %s', (input, expected) => {
    expect(redactSensitiveForReport(input)).toBe(expected);
  });

  it.each([
    ['{"token":"abc def","user":"n1"}', '{"token":"<redacted>","user":"n1"}'],
    ['{"authToken": "abc"}', '{"authToken": "<redacted>"}'],
    ['{"access_token":"abc","expires":60}', '{"access_token":"<redacted>","expires":60}'],
    ['{"password":"ab\\"cd","port":1883}', '{"password":"<redacted>","port":1883}'],
    ['{"Authorization":"Bearer abc.def"}', '{"Authorization":"<redacted>"}'],
    ['{"token":12345,"ok":true}', '{"token":<redacted>,"ok":true}'],
    // JSON nested inside a JSON string: every quote is escaped, inner quotes twice.
    [
      '{"body":"{\\"password\\":\\"ab\\\\\\"cd\\",\\"port\\":1}"}',
      '{"body":"{\\"password\\":\\"<redacted>\\",\\"port\\":1}"}',
    ],
  ])('redacts the quoted value in %s', (input, expected) => {
    expect(redactSensitiveForReport(input)).toBe(expected);
  });

  it('redacts to the end of the line when a quoted value was cut off', () => {
    expect(redactSensitiveForReport('{"password":"my long passphr…')).not.toContain('long');
    expect(redactSensitiveForReport('{"password":"my long passphr\\')).not.toContain('long');
  });

  it.each([
    ['password=hunter2', 'password=<redacted>'],
    ['token: abc123XYZ', 'token: <redacted>'],
    ['mqttPassword=a,b;c next', 'mqttPassword=<redacted> next'],
    ['access_token=abc', 'access_token=<redacted>'],
  ])('redacts the unquoted value in %s', (input, expected) => {
    expect(redactSensitiveForReport(input)).toBe(expected);
  });

  it.each([
    'Cannot read properties of null (reading foo)',
    'basic settings loaded for node 12',
    'bypass: true tokens: 5 tokenCount=5',
    'SyntaxError: Unexpected token \'<\', "<!DOCTYPE" is not valid JSON',
  ])('leaves ordinary text unchanged: %s', (input) => {
    expect(redactSensitiveForReport(input)).toBe(input);
  });

  it('redacts URL passwords that contain @ using the last authority delimiter', () => {
    expect(redactSensitiveForReport('mqtts://alice:p@ssw0rd@broker.example:8883')).toBe(
      'mqtts://<redacted>@broker.example:8883',
    );
  });

  it('redacts GPS coordinate pairs and IP literals without mangling versions', () => {
    expect(redactSensitiveForReport('[gps] ip fix: 39.739236, -104.990251')).toBe(
      '[gps] ip fix: <redacted>',
    );
    expect(redactSensitiveForReport('seen at 39.739236, -104.990251')).toBe(
      'seen at <redacted-coords>',
    );
    expect(
      redactSensitiveForReport(
        '[Connection] transport=tcp stack=meshcore host=192.168.1.20 port=4403 app=6.18.0',
      ),
    ).toBe('[Connection] transport=tcp stack=meshcore host=<redacted-ip> port=4403 app=6.18.0');
    expect(redactSensitiveForReport('peer [2001:db8::1]')).toBe('peer [<redacted-ip>]');
    expect(redactSensitiveForReport('release 6.18.0')).toBe('release 6.18.0');
  });

  it('redacts long hostile bracket and digit inputs without quadratic scanning', () => {
    const started = performance.now();
    const brackets = '['.repeat(8192);
    const digits = '9'.repeat(8192);
    expect(redactSensitiveForReport(brackets)).toBe(brackets);
    expect(redactSensitiveForReport(digits)).not.toContain('39.739236');
    expect(redactSensitiveForReport('peer [2001:db8::1]')).toBe('peer [<redacted-ip>]');
    expect(redactSensitiveForReport('seen at 39.739236, -104.990251')).toBe(
      'seen at <redacted-coords>',
    );
    expect(performance.now() - started).toBeLessThan(200);
  });

  it('is stable when applied twice', () => {
    const once = redactSensitiveForReport(
      'Authorization: Basic dXNl {"token":"a b"} password=x Bearer y /Users/al/z',
    );
    expect(redactSensitiveForReport(once)).toBe(once);
  });

  it('finishes quickly on a maximum-length hostile log line', () => {
    const started = performance.now();
    for (const unit of ['a-', '"token":"', 'token ', '\\', 'authorization: ', "'"]) {
      redactSensitiveForReport(unit.repeat(Math.ceil(8192 / unit.length)));
    }
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe('redactSensitiveForReport Windows home paths', () => {
  it.each([
    ['a JSON object argument', JSON.stringify({ path: 'C:\\Users\\Alice\\file', n: 1 })],
    ['JSON nested in a JSON string', JSON.stringify(JSON.stringify({ p: 'C:\\Users\\Alice\\f' }))],
    ['a path that ends at the user name', JSON.stringify({ home: 'C:\\Users\\Alice', n: 1 })],
    ['a lower-case path', 'opening c:\\users\\Alice\\file'],
  ])('hides the user name in %s', (_name, text) => {
    const redacted = redactSensitiveForReport(text);
    expect(redacted).not.toContain('Alice');
    expect(redacted).toBe(text.replace('Alice', '<user>'));
  });
});

describe('redactSensitiveForReport TAK enrollment lines', () => {
  const prefix = '2026-12-08T22:00:00.000 [debug] [main] ';

  it.each([
    [
      '[TakEnroll] Enrolling jdoe at tak.example:8446',
      '[TakEnroll] Enrolling <user> at tak.example:8446',
    ],
    [
      '[TakEnroll] Enrolling Jane Q Doe at tak.example:8446',
      '[TakEnroll] Enrolling <user> at tak.example:8446',
    ],
    [
      '[TakEnroll] Enrolling a at b:1 at tak.example:8446',
      '[TakEnroll] Enrolling <user> at tak.example:8446',
    ],
    [
      '[TakEnroll] Enrolled Jane Doe; 2 CA certificate(s)',
      '[TakEnroll] Enrolled <user>; 2 CA certificate(s)',
    ],
    ['[TakEnroll] Enrolling Jane Do…', '[TakEnroll] Enrolling <user>'],
  ])('removes the account name from %s', (input, expected) => {
    expect(redactSensitiveForReport(prefix + input)).toBe(prefix + expected);
  });
});
