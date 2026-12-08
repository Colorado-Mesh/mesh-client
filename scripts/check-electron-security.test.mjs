import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { analyzeElectronSecurity, stripJsComments } from './check-electron-security.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SECURE_SHELL = `
function openHelp(raw) {
  const target = parseHttpOrHttpsUrl(raw);
  shell.openExternal(target.toString());
}
webPreferences: {
  nodeIntegration: false,
  contextIsolation: true,
  sandbox: true,
  experimentalFeatures: true,
}
session.setPermissionCheckHandler(() => true);
session.setPermissionRequestHandler(() => {});
`;

describe('check-electron-security', () => {
  it('ignores comments when looking for permission handlers and URL checks', () => {
    const commented = `
      // setPermissionCheckHandler( setPermissionRequestHandler(
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        experimentalFeatures: true,
      }
      function openRaw(url) {
        // parseHttpOrHttpsUrl(
        shell.openExternal(url /* parseHttpOrHttpsUrl */);
      }
    `;
    const findings = analyzeElectronSecurity(commented);
    expect(findings.some((f) => f.includes('permission handlers'))).toBe(true);
    expect(findings.some((f) => f.includes('openExternal'))).toBe(true);
  });

  it('accepts real handler calls and a validator in the enclosing function', () => {
    expect(analyzeElectronSecurity(SECURE_SHELL)).toEqual([]);
  });

  it('does not let a later function validate an earlier openExternal', () => {
    const source = `
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      }
      function leak(url) {
        shell.openExternal(url);
      }
      function later(url) {
        parseHttpOrHttpsUrl(url);
      }
    `;
    expect(analyzeElectronSecurity(source).some((f) => f.includes('openExternal'))).toBe(true);
  });

  it('strips a block comment without dropping the next line', () => {
    const stripped = stripJsComments('a /* hide */ b\nc');
    expect(stripped).not.toContain('hide');
    expect(stripped.endsWith('b\nc')).toBe(true);
  });

  it('accepts the production main process file', () => {
    const source = readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
    expect(analyzeElectronSecurity(source)).toEqual([]);
  });
});
