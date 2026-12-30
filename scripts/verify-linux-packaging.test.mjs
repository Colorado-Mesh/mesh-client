// @vitest-environment node
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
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
  isLinuxPortableZipName,
  linuxPortableZipNameWithoutRunStamp,
  parseDesktopEntry,
  parseVerifyArgs,
  readElectronBuilderLinuxIdentity,
} from './verify-linux-packaging.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXPECTED_EXEC_PROGRAM = '/opt/Mesh-client/mesh-client';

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
    Exec: `${EXPECTED_EXEC_PROGRAM} %U`,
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
  executableSymlinkTarget = null,
  extraExecutable = null,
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
  if (executableSymlinkTarget === null) {
    writeFileSync(executablePath, '#!/bin/sh\n');
    chmodSync(executablePath, executableMode);
  } else {
    symlinkSync(executableSymlinkTarget, executablePath);
  }
  if (extraExecutable !== null) {
    const extraPath = path.join(dataRoot, 'opt/Mesh-client', extraExecutable);
    writeFileSync(extraPath, '#!/bin/sh\n');
    chmodSync(extraPath, 0o755);
  }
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
      expectedExecProgram: EXPECTED_EXEC_PROGRAM,
    });
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

describe('parseVerifyArgs', () => {
  it('parses an optional upload manifest path', () => {
    expect(parseVerifyArgs([])).toEqual({ uploadManifestPath: null });
    expect(parseVerifyArgs(['--upload-manifest', '.cache/linux-upload.txt'])).toEqual({
      uploadManifestPath: '.cache/linux-upload.txt',
    });
  });

  it('rejects missing manifest value and unknown arguments', () => {
    expect(() => parseVerifyArgs(['--upload-manifest'])).toThrow(/requires a file path/);
    expect(() => parseVerifyArgs(['--bogus'])).toThrow(/Unknown argument/);
  });
});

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
  it.skipIf(process.platform === 'win32')(
    'accepts a complete Debian desktop integration payload',
    () => {
      expect(inspectFixture()).toEqual([]);
    },
  );

  it('rejects a desktop Exec that targets another executable in the package', () => {
    const violations = inspectFixture({
      desktopText: desktopEntryText({ Exec: '/opt/Mesh-client/chrome-sandbox %U' }),
      extraExecutable: 'chrome-sandbox',
    });
    expect(violations.some((v) => v.includes('expected packaged executable'))).toBe(true);
  });

  it.skipIf(process.platform === 'win32')(
    'rejects a desktop Exec symlink that escapes the payload',
    () => {
      const violations = inspectFixture({ executableSymlinkTarget: '../../../../etc/passwd' });
      expect(violations.some((v) => v.includes('escapes the package payload'))).toBe(true);
    },
  );

  it.skipIf(process.platform === 'win32')('rejects a desktop Exec absolute symlink target', () => {
    const violations = inspectFixture({ executableSymlinkTarget: '/bin/sh' });
    expect(violations.some((v) => v.includes('symlink target must be relative'))).toBe(true);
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

  it('ships portable Linux zips for x64 and arm64 with arch in the filename', () => {
    const zipTarget = config.linux.target.find(
      (entry) => entry === 'zip' || (entry && typeof entry === 'object' && entry.target === 'zip'),
    );
    expect(zipTarget).toBeDefined();
    const zipArch = zipTarget && typeof zipTarget === 'object' ? zipTarget.arch : ['x64', 'arm64'];
    expect(zipArch).toEqual(expect.arrayContaining(['x64', 'arm64']));
    expect(config.zip).toBeUndefined();
    expect(config.linux.artifactName).toBeUndefined();
    expect(pkg.scripts['dist:linux']).toContain('rename-linux-zip-artifacts.mjs');
    expect(pkg.scripts['dist:linux:publish']).toContain('rename-linux-zip-artifacts.mjs');
    expect(isLinuxPortableZipName('Mesh-client-6.18.0-linux-x64.zip')).toBe(true);
    expect(isLinuxPortableZipName('Mesh-client-6.18.0-linux-arm64.zip')).toBe(true);
    expect(isLinuxPortableZipName('Mesh-client-6.18.0-linux-x64-run214.zip')).toBe(true);
    expect(isLinuxPortableZipName('Mesh-client-6.18.0-linux-run214-arm64.zip')).toBe(true);
    expect(linuxPortableZipNameWithoutRunStamp('Mesh-client-6.18.0-linux-run214-arm64.zip')).toBe(
      'Mesh-client-6.18.0-linux-arm64.zip',
    );
    expect(isLinuxPortableZipName('Mesh-client-6.18.0-mac.zip')).toBe(false);
  });

  it('uploads Linux zips with the rest of the Linux release artifacts', () => {
    const matrix = readFileSync(path.join(ROOT, 'scripts/resolve-release-matrix.mjs'), 'utf-8');
    expect(matrix).toContain('release/*.zip');
    const releaseWorkflow = readFileSync(
      path.join(ROOT, '.github/workflows/release.yaml'),
      'utf-8',
    );
    expect(releaseWorkflow).toContain('release/*.zip');
    expect(releaseWorkflow).toContain("--pattern '*-linux-*.zip'");
    expect(releaseWorkflow).toContain("--pattern '*-mac.zip'");
    const verify = readFileSync(path.join(ROOT, 'scripts/verify-linux-packaging.mjs'), 'utf-8');
    expect(verify).toContain('x64 Linux zip');
    expect(verify).toContain('arm64 Linux zip');
    expect(verify).toContain('launcher is not executable after extract');
  });

  it('pins desktop identity and categories to match the desktop entry', () => {
    expect(pkg.desktopName).toBe('mesh-client.desktop');
    expect(config.linux.syncDesktopName).toBe(true);
    expect(config.linux.category.split(';').filter(Boolean)).toEqual(
      expect.arrayContaining([...EXPECTED_DESKTOP_CATEGORIES]),
    );
    expect(config.linux.desktop.entry.Name).toBe(EXPECTED_DESKTOP_DISPLAY_NAME);
    expect(config.linux.desktop.entry.StartupWMClass).toBeUndefined();
    expect(config.linux.desktop.entry.Categories).toBeUndefined();
    expect(`/opt/${config.productName}/${pkg.name}`).toBe(EXPECTED_EXEC_PROGRAM);
  });

  it('reads productName from electron-builder.yml without js-yaml', () => {
    const identity = readElectronBuilderLinuxIdentity(
      readFileSync(path.join(ROOT, 'electron-builder.yml'), 'utf-8'),
    );
    expect(identity).toEqual({
      productName: config.productName,
      executableName: config.linux?.executableName ?? config.executableName ?? null,
    });
    expect(
      readFileSync(path.join(ROOT, 'scripts/verify-linux-packaging.mjs'), 'utf-8'),
    ).not.toMatch(/from ['"]js-yaml['"]/);
  });

  it('reads quoted and nested executableName values', () => {
    expect(
      readElectronBuilderLinuxIdentity(
        ['productName: "Mesh Client"', 'linux:', '  executableName: mesh-client', ''].join('\n'),
      ),
    ).toEqual({ productName: 'Mesh Client', executableName: 'mesh-client' });
    expect(readElectronBuilderLinuxIdentity('')).toBeNull();
  });

  it('strips trailing YAML comments without eating quoted hash characters', () => {
    expect(
      readElectronBuilderLinuxIdentity(
        [
          'productName: "Mesh-client" # keep the hyphenated install dir',
          'linux:',
          '  executableName: "mesh#client" # quoted hash stays in the name',
          '',
        ].join('\n'),
      ),
    ).toEqual({ productName: 'Mesh-client', executableName: 'mesh#client' });
  });

  it('reads linux.executableName at four-space indent', () => {
    expect(
      readElectronBuilderLinuxIdentity(
        ['productName: Mesh-client', 'linux:', '    executableName: alternate', ''].join('\n'),
      ),
    ).toEqual({ productName: 'Mesh-client', executableName: 'alternate' });
  });

  it('rejects flow-style linux mappings and escaped identity scalars', () => {
    expect(() =>
      readElectronBuilderLinuxIdentity('linux: { executableName: alternate }\n'),
    ).toThrow(/block style/);
    expect(() => readElectronBuilderLinuxIdentity('productName: "Mesh\\u002dclient"\n')).toThrow(
      /plain or simply quoted/,
    );
    expect(() => readElectronBuilderLinuxIdentity('productName: "Mesh-client\\\\"\n')).toThrow(
      /plain or simply quoted/,
    );
  });

  it('ignores nested executableName keys under the linux mapping', () => {
    expect(
      readElectronBuilderLinuxIdentity(
        [
          'productName: Mesh-client',
          'linux:',
          '  target:',
          '    executableName: nested',
          '  executableName: alternate',
          '',
        ].join('\n'),
      ),
    ).toEqual({ productName: 'Mesh-client', executableName: 'alternate' });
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

  it('verifies the Linux build before uploading it to a release', () => {
    const publish = pkg.scripts['dist:linux:publish'];
    expect(publish).toBeDefined();
    expect(publish).not.toContain('--publish always');
    expect(publish).toContain('electron-builder --linux --x64 --arm64 --publish never');
    expect(publish).toContain('rename-linux-zip-artifacts.mjs');
    expect(publish.indexOf('rename-linux-zip-artifacts.mjs')).toBeLessThan(
      publish.indexOf('verify-linux-packaging.mjs'),
    );
    expect(publish).toContain('verify-linux-packaging.mjs --upload-manifest');
    expect(publish.indexOf('verify-linux-packaging.mjs')).toBeGreaterThanOrEqual(0);
    expect(publish.indexOf('verify-linux-packaging.mjs')).toBeLessThan(
      publish.indexOf('ci-upload-release-assets.mjs'),
    );
    expect(publish).toContain('ci-upload-release-assets.mjs --manifest');
    expect(publish).not.toContain('release/*.');
  });
});
