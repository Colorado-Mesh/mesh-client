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

  it('does not treat handler names inside a string as registrations', () => {
    const source = `
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        experimentalFeatures: true,
      }
      const note = "setPermissionCheckHandler( setPermissionRequestHandler(";
      function openHelp(raw) {
        parseHttpOrHttpsUrl(raw);
        shell.openExternal(raw);
      }
    `;
    const findings = analyzeElectronSecurity(source);
    expect(findings.some((f) => f.includes('permission handlers'))).toBe(true);
    expect(findings.some((f) => f.includes('nodeIntegration'))).toBe(false);
  });

  it('accepts a method body and an expression-bodied arrow that validate their own URL', () => {
    const prefs = `
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      }
    `;
    const method = `${prefs}
      const api = {
        open(url) {
          const target = parseHttpOrHttpsUrl(url);
          shell.openExternal(target.toString());
        },
      };
    `;
    const arrow = `${prefs}
      const open = (url) => shell.openExternal(parseHttpOrHttpsUrl(url));
    `;
    expect(analyzeElectronSecurity(method).filter((f) => f.includes('openExternal'))).toEqual([]);
    expect(analyzeElectronSecurity(arrow).filter((f) => f.includes('openExternal'))).toEqual([]);
  });

  it('does not let another function validate an expression-bodied arrow', () => {
    const source = `
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      }
      const open = (url) => shell.openExternal(url);
      function later(url) {
        parseHttpOrHttpsUrl(url);
      }
    `;
    expect(analyzeElectronSecurity(source).some((f) => f.includes('openExternal'))).toBe(true);
  });

  it('strips a block comment immediately after a brace or semicolon', () => {
    const prefs = `
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      }
    `;
    const afterBrace = `${prefs}
      function leak(url) {
        /* not a regex */
        shell.openExternal(url);
      }
    `;
    const afterSemi = `${prefs}
      function leak(url) {
        const n = 1; /* not a regex */ shell.openExternal(url);
      }
    `;
    expect(analyzeElectronSecurity(afterBrace).some((f) => f.includes('openExternal'))).toBe(true);
    expect(analyzeElectronSecurity(afterSemi).some((f) => f.includes('openExternal'))).toBe(true);
  });

  it('rejects a validator that appears only after the launch', () => {
    const source = `
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      }
      function leak(url) {
        shell.openExternal(url);
        parseHttpOrHttpsUrl(url);
      }
    `;
    expect(analyzeElectronSecurity(source).some((f) => f.includes('openExternal'))).toBe(true);
  });

  it('still reports openExternal when a regex contains a block-comment sequence', () => {
    const source = `
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
      }
      function leak(url) {
        const re = /a\\/*b/;
        shell.openExternal(url);
      }
    `;
    expect(analyzeElectronSecurity(source).some((f) => f.includes('openExternal'))).toBe(true);
  });

  it('accepts the production main process file', () => {
    const source = readFileSync(path.join(ROOT, 'src/main/index.ts'), 'utf8');
    expect(analyzeElectronSecurity(source)).toEqual([]);
  });
});
