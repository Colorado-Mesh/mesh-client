// @vitest-environment node
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as yaml from 'js-yaml';
import { describe, expect, it } from 'vitest';

import {
  EXPECTED_DESKTOP_CATEGORIES,
  EXPECTED_DESKTOP_DISPLAY_NAME,
  REQUIRED_ICON_SIZES,
  desktopIntegrationViolations,
  parseDesktopEntry,
} from './verify-linux-packaging.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function pngHeader(size) {
  const buf = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  buf.write('IHDR', 12, 'latin1');
  buf.writeUInt32BE(size, 16);
  buf.writeUInt32BE(size, 20);
  return buf;
}

function desktopEntryText(overrides = {}) {
  const fields = {
    Name: EXPECTED_DESKTOP_DISPLAY_NAME,
    Exec: '/opt/Mesh-client/mesh-client %U',
    Terminal: 'false',
    Type: 'Application',
    Icon: 'mesh-client',
    StartupWMClass: 'mesh-client',
    Categories: 'Utility;Network;HamRadio;',
    ...overrides,
  };
  return `[Desktop Entry]\n${Object.entries(fields)
    .map(([key, value]) => `${key}=${value}`)
    .join('\n')}\n`;
}

function makeFixture({
  desktopText = desktopEntryText(),
  desktopFileName = 'mesh-client.desktop',
  executableMode = 0o755,
  iconSizes = REQUIRED_ICON_SIZES,
  postinst = 'gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true\nupdate-desktop-database /usr/share/applications || true\n',
  postrm = 'gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor || true\n',
} = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'mesh-linux-desktop-test-'));
  const dataRoot = path.join(root, 'data');
  const controlRoot = path.join(root, 'control');
  const applicationsDir = path.join(dataRoot, 'usr/share/applications');
  const executablePath = path.join(dataRoot, 'opt/Mesh-client/mesh-client');
  mkdirSync(applicationsDir, { recursive: true });
  mkdirSync(path.dirname(executablePath), { recursive: true });
  mkdirSync(controlRoot, { recursive: true });
  writeFileSync(path.join(applicationsDir, desktopFileName), desktopText);
  writeFileSync(executablePath, '#!/bin/sh\n');
  chmodSync(executablePath, executableMode);
  for (const size of iconSizes) {
    const iconDir = path.join(dataRoot, `usr/share/icons/hicolor/${size}x${size}/apps`);
    mkdirSync(iconDir, { recursive: true });
    writeFileSync(path.join(iconDir, 'mesh-client.png'), pngHeader(size));
  }
  writeFileSync(path.join(controlRoot, 'postinst'), postinst);
  writeFileSync(path.join(controlRoot, 'postrm'), postrm);
  return { root, dataRoot, controlRoot };
}

function inspectFixture(options) {
  const fixture = makeFixture(options);
  try {
    return desktopIntegrationViolations({
      dataRoot: fixture.dataRoot,
      controlRoot: fixture.controlRoot,
      desktopBase: 'mesh-client',
      expectedIconBase: 'mesh-client',
    });
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

describe('parseDesktopEntry', () => {
  it('reads keys from the Desktop Entry section only', () => {
    const meta = parseDesktopEntry(
      '[Desktop Entry]\nName=Mesh Client\nCategories=Utility;Network;\n' +
        '\n[Desktop Action new]\nName=Ignore me\n',
    );
    expect(meta.Name).toBe('Mesh Client');
    expect(meta.Categories).toBe('Utility;Network;');
  });
});

describe('desktopIntegrationViolations', () => {
  it('accepts a complete Debian desktop integration payload', () => {
    expect(inspectFixture()).toEqual([]);
  });

  it('rejects the old wrong StartupWMClass', () => {
    const violations = inspectFixture({
      desktopText: desktopEntryText({ StartupWMClass: 'com.mesh-client.app' }),
    });
    expect(violations.some((v) => v.includes('StartupWMClass'))).toBe(true);
  });

  it('rejects missing category and old display name', () => {
    const violations = inspectFixture({
      desktopText: desktopEntryText({ Name: 'Mesh-client', Categories: 'Utility;' }),
    });
    expect(violations.some((v) => v.includes('desktop Name'))).toBe(true);
    expect(violations.some((v) => v.includes('Network'))).toBe(true);
    expect(violations.some((v) => v.includes('HamRadio'))).toBe(true);
  });

  it('rejects a missing hicolor icon size', () => {
    const violations = inspectFixture({ iconSizes: [16, 32, 128, 256] });
    expect(violations.some((v) => v.includes('64x64/apps/mesh-client.png'))).toBe(true);
  });

  it('rejects a non-executable desktop Exec target', () => {
    const violations = inspectFixture({ executableMode: 0o644 });
    expect(violations.some((v) => v.includes('not executable'))).toBe(true);
  });

  it('rejects maintainer scripts without icon cache refresh', () => {
    const violations = inspectFixture({
      postinst: 'update-desktop-database /usr/share/applications || true\n',
      postrm: 'exit 0\n',
    });
    expect(violations.some((v) => v.includes('postinst does not refresh'))).toBe(true);
    expect(violations.some((v) => v.includes('postrm does not refresh'))).toBe(true);
  });
});

describe('Linux packaging config', () => {
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
  const config = yaml.load(readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf-8'));

  it('pins desktop identity and categories to match the desktop entry', () => {
    expect(pkg.desktopName).toBe('mesh-client.desktop');
    expect(config.linux.syncDesktopName).toBe(true);
    expect(config.linux.category.split(';').filter(Boolean)).toEqual(
      expect.arrayContaining([...EXPECTED_DESKTOP_CATEGORIES]),
    );
    expect(config.linux.desktop.entry.Name).toBe(EXPECTED_DESKTOP_DISPLAY_NAME);
    expect(config.linux.desktop.entry.StartupWMClass).toBeUndefined();
    expect(config.linux.desktop.entry.Categories).toBeUndefined();
  });

  it.each(['deb', 'rpm'])('wires custom maintainer scripts for %s', (target) => {
    for (const key of ['afterInstall', 'afterRemove']) {
      const scriptPath = path.join(ROOT, config[target][key]);
      expect(existsSync(scriptPath)).toBe(true);
      const script = readFileSync(scriptPath, 'utf-8');
      expect(script).toContain('${executable}');
      expect(script).toContain('${sanitizedProductName}');
      expect(script).toContain('gtk-update-icon-cache -q -t -f /usr/share/icons/hicolor');
    }
  });
});
