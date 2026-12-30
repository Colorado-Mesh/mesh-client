// @vitest-environment node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  MACOS_DMG_NOTICE_NAME,
  MACOS_INSTALL_NOTICE_SOURCE,
  MACOS_RELEASE_ASSET_NAME,
  readMacosInstallNoticeText,
  stageMacosInstallNoticeReleaseAsset,
} from './macos-install-notice.mjs';

describe('macos-install-notice', () => {
  it('canonical notice warns about 7-Zip and links Keka', () => {
    const text = readMacosInstallNoticeText();
    expect(text).toContain('7-Zip');
    expect(text).toContain('https://www.keka.io/en/');
    expect(text).toContain('Squirrel.framework');
    expect(text).toContain('macOS 13 Ventura');
    expect(readFileSync(MACOS_INSTALL_NOTICE_SOURCE, 'utf8')).toBe(text);
  });

  it('stageMacosInstallNoticeReleaseAsset writes companion asset name', () => {
    const dir = mkdtempSync(join(tmpdir(), 'macos-install-notice-'));
    try {
      const dest = stageMacosInstallNoticeReleaseAsset(dir);
      expect(dest.endsWith(MACOS_RELEASE_ASSET_NAME)).toBe(true);
      expect(readFileSync(dest, 'utf8')).toContain('7-Zip');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exports stable DMG notice filename', () => {
    expect(MACOS_DMG_NOTICE_NAME).toBe('IMPORTANT-Read-Me.txt');
  });
});
