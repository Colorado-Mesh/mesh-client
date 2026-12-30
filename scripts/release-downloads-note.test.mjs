// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  formatReleaseDownloadsMarkdown,
  formatReleaseSchemaLine,
} from './release-downloads-note.mjs';
import { matchWinSetupInstallerArch } from './win-setup-installer-names.mjs';

const BASE = 'https://github.com/Colorado-Mesh/mesh-client/releases/download/v6.18.0/';

describe('release downloads guide', () => {
  const md = formatReleaseDownloadsMarkdown('v6.18.0');

  it('links every downloadable release asset', () => {
    const files = [...md.matchAll(/\]\((https:[^)]+)\)/g)]
      .map((m) => m[1])
      .filter((url) => url.startsWith(BASE))
      .map((url) => url.slice(BASE.length));
    // Names match the assets published for v6.18.0, plus the portable zips.
    expect(files).toEqual([
      'Mesh-client-Setup-6.18.0.exe',
      'Mesh-client-6.18.0-win-x64.zip',
      'Mesh-client-Setup-6.18.0-arm64.exe',
      'Mesh-client-6.18.0-win-arm64.zip',
      'Mesh-client-6.18.0.dmg',
      'Mesh-client-6.18.0-mac.zip',
      'Mesh-client-6.18.0-arm64.dmg',
      'Mesh-client-6.18.0-arm64-mac.zip',
      'Mesh-client-6.18.0.AppImage',
      'mesh-client_6.18.0_amd64.deb',
      'mesh-client-6.18.0.x86_64.rpm',
      'org.coloradomesh.MeshClient.flatpak-x86_64.flatpak',
      'Mesh-client-6.18.0-linux-x64.zip',
      'Mesh-client-6.18.0-arm64.AppImage',
      'mesh-client_6.18.0_arm64.deb',
      'mesh-client-6.18.0.aarch64.rpm',
      'org.coloradomesh.MeshClient.flatpak-aarch64.flatpak',
      'Mesh-client-6.18.0-linux-arm64.zip',
    ]);
    expect(matchWinSetupInstallerArch('6.18.0', files[0])).toBe('x64');
    expect(matchWinSetupInstallerArch('6.18.0', files[2])).toBe('arm64');
  });

  it('labels architectures and bolds the recommended download', () => {
    expect(md).toContain('| | Intel/AMD (x86-64) | ARM (arm64, Apple Silicon) |');
    expect(md).toContain(`**[Installer](${BASE}Mesh-client-Setup-6.18.0.exe)**`);
    expect(md).toContain(` · [Zip](${BASE}Mesh-client-6.18.0-win-x64.zip) |`);
    expect(md).toContain('update manually');
    expect(md).toContain('SmartScreen');
  });

  it('keeps the macOS zip warning', () => {
    const warning = md.split('\n').find((line) => line.startsWith('**macOS zip:**'));
    for (const part of [
      'https://www.keka.io/en/',
      '`ditto -xk`',
      '7-Zip',
      'Finder',
      'Squirrel.framework',
      '/troubleshooting/#macos-library-not-loaded-squirrelframework-after-zip-extract',
    ]) {
      expect(warning).toContain(part);
    }
  });

  it('rejects an unsafe tag', () => {
    expect(() => formatReleaseDownloadsMarkdown('v1.0.0/../x')).toThrow(/Unsafe release tag/);
  });
});

describe('release schema line', () => {
  it('describes an unchanged schema', () => {
    expect(formatReleaseSchemaLine({ currSchema: 58, prevSchema: 58, prevTag: 'v6.18.0' })).toBe(
      'Database schema 58, unchanged since v6.18.0.',
    );
  });

  it('warns about a one-way upgrade', () => {
    expect(formatReleaseSchemaLine({ currSchema: 59, prevSchema: 58, prevTag: 'v6.18.0' })).toBe(
      "**Database upgrade (58 → 59):** one-way. Older versions can't open the upgraded database. You'll be asked to confirm on first launch.",
    );
  });

  it('handles a missing previous release', () => {
    expect(formatReleaseSchemaLine({ currSchema: 58, prevSchema: null, prevTag: null })).toBe(
      "Database schema 58. Couldn't compare with a previous release.",
    );
  });
});
