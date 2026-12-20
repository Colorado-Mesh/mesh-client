import { mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  expectedPackageTag,
  findDuplicateBasenames,
  parseReleaseId,
  parseUploadArgs,
  resolveUploadFiles,
  uploadReleaseAssets,
} from './ci-upload-release-assets.mjs';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('parseReleaseId', () => {
  it('accepts numeric ids', () => {
    expect(parseReleaseId('368221738')).toBe(368221738);
  });

  it('rejects non-numeric ids', () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined);
    parseReleaseId('untagged');
    expect(exitSpy).toHaveBeenCalledWith(1);
    exitSpy.mockRestore();
  });
});

describe('parseUploadArgs', () => {
  it('parses positional patterns and a manifest option', () => {
    expect(parseUploadArgs(['a.deb', '--manifest', 'list.txt', 'b.rpm'])).toEqual({
      patterns: ['a.deb', 'b.rpm'],
      manifestPath: 'list.txt',
      verifyPackageTag: false,
    });
  });

  it('accepts a manifest without positional patterns', () => {
    expect(parseUploadArgs(['--manifest', 'list.txt'])).toEqual({
      patterns: [],
      manifestPath: 'list.txt',
      verifyPackageTag: false,
    });
  });

  it('parses --verify-package-tag', () => {
    expect(parseUploadArgs(['--verify-package-tag', '--manifest', 'list.txt'])).toEqual({
      patterns: [],
      manifestPath: 'list.txt',
      verifyPackageTag: true,
    });
  });
});

describe('expectedPackageTag', () => {
  it('derives the v-prefixed tag from package.json', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mesh-upload-pkg-'));
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ version: '1.2.3' }));
    expect(expectedPackageTag(dir)).toBe('v1.2.3');
  });

  it('fails closed when package.json is missing or lacks a version', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mesh-upload-pkg-bad-'));
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined);
    expectedPackageTag(dir);
    expect(exitSpy).toHaveBeenCalledWith(1);
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({}));
    exitSpy.mockClear();
    expectedPackageTag(dir);
    expect(exitSpy).toHaveBeenCalledWith(1);
    exitSpy.mockRestore();
  });
});

describe('resolveUploadFiles', () => {
  it('uploads only exact manifest entries and ignores extra files matching release globs', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mesh-upload-manifest-'));
    const verifiedDeb = path.join(dir, 'mesh-client_1.0.0_amd64.deb');
    const extraDeb = path.join(dir, 'stale-extra.deb');
    const manifest = path.join(dir, 'upload.txt');
    writeFileSync(verifiedDeb, 'verified');
    writeFileSync(extraDeb, 'stale');
    writeFileSync(manifest, `# verified files\n${verifiedDeb}\n`);
    const files = resolveUploadFiles([], dir, manifest);
    expect(files.map((file) => path.basename(file))).toEqual(['mesh-client_1.0.0_amd64.deb']);
  });

  it('fails closed when a manifest entry is missing', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mesh-upload-manifest-miss-'));
    const manifest = path.join(dir, 'upload.txt');
    writeFileSync(manifest, path.join(dir, 'missing.deb') + '\n');
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined);
    resolveUploadFiles([], dir, manifest);
    expect(exitSpy).toHaveBeenCalledWith(1);
    exitSpy.mockRestore();
  });

  it('expands globs to absolute files and skips empty patterns', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mesh-upload-'));
    writeFileSync(path.join(dir, 'a.deb'), 'a');
    writeFileSync(path.join(dir, 'b.rpm'), 'b');
    const files = resolveUploadFiles(['*.deb', '*.rpm', 'missing-*.yml'], dir);
    expect(files.map((file) => path.basename(file)).sort()).toEqual(['a.deb', 'b.rpm']);
  });

  it('fails only when every pattern yields no files', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mesh-upload-empty-'));
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined);
    resolveUploadFiles(['*.deb', 'missing-*.yml'], dir);
    expect(exitSpy).toHaveBeenCalledWith(1);
    exitSpy.mockRestore();
  });
});

describe('findDuplicateBasenames', () => {
  it('reports duplicated basenames from different directories', () => {
    expect(
      findDuplicateBasenames(['/tmp/a/latest.yml', '/tmp/b/latest.yml', '/tmp/c/other.yml']),
    ).toEqual(['latest.yml']);
  });
});

describe('uploadReleaseAssets', () => {
  it('refuses non-draft releases', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined);
    const upload = vi.fn();
    await uploadReleaseAssets({
      releaseId: 1,
      token: 'token',
      files: ['/tmp/x.deb'],
      get: async () => ({ id: 1, draft: false, assets: [] }),
      upload,
      log: () => {},
    });
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(upload).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });

  it('refuses a draft whose tag does not match the expected package tag', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined);
    const upload = vi.fn();
    await uploadReleaseAssets({
      releaseId: 9,
      token: 'token',
      files: ['/tmp/a.exe'],
      expectedTag: 'v2.0.0',
      get: async () => ({ id: 9, draft: true, tag_name: 'v1.9.0', assets: [] }),
      upload,
      log: () => {},
    });
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(upload).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });

  it('uploads when the draft tag matches the expected package tag', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mesh-upload-tag-'));
    const installer = path.join(dir, 'Mesh-client-Setup-2.0.0.exe');
    writeFileSync(installer, 'installer');
    let assets = [];
    const upload = vi.fn(async (opts) => {
      assets = [{ id: 1, name: opts.fileName, size: statSync(installer).size }];
      return { id: 1, name: opts.fileName };
    });
    const count = await uploadReleaseAssets({
      releaseId: 9,
      token: 'token',
      files: [installer],
      expectedTag: 'v2.0.0',
      get: async () => ({ id: 9, draft: true, tag_name: 'v2.0.0', assets }),
      upload,
      log: () => {},
    });
    expect(count).toBe(1);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it('refuses duplicate basenames before uploading', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined);
    const upload = vi.fn();
    await uploadReleaseAssets({
      releaseId: 9,
      token: 'token',
      files: ['/tmp/a/latest.yml', '/tmp/b/latest.yml'],
      get: async () => ({ id: 9, draft: true, assets: [] }),
      upload,
      log: () => {},
    });
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(upload).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });

  it('uploads each file to a draft release by path', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mesh-upload-ok-'));
    const a = path.join(dir, 'a.deb');
    const b = path.join(dir, 'b.yml');
    writeFileSync(a, 'a');
    writeFileSync(b, 'b');
    const uploads = [];
    const uploadedAssets = [];
    const count = await uploadReleaseAssets({
      releaseId: 9,
      token: 'token',
      files: [a, b],
      get: async () => ({
        id: 9,
        draft: true,
        assets: [{ id: 3, name: 'a.deb' }, ...uploadedAssets],
      }),
      upload: async (opts) => {
        uploads.push({ fileName: opts.fileName, filePath: opts.filePath });
        uploadedAssets.push({
          id: 10,
          name: opts.fileName,
          size: statSync(opts.filePath).size,
        });
        return { id: 1, name: opts.fileName };
      },
      log: () => {},
    });

    expect(count).toBe(2);
    expect(uploads).toEqual([
      { fileName: 'a.deb', filePath: a },
      { fileName: 'b.yml', filePath: b },
    ]);
  });

  it('fails when the re-read draft is missing an uploaded asset', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mesh-upload-verify-fail-'));
    const a = path.join(dir, 'a.exe');
    writeFileSync(a, 'a');
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined);
    const upload = vi.fn(async () => ({ id: 1, name: 'a.exe' }));
    await uploadReleaseAssets({
      releaseId: 9,
      token: 'token',
      files: [a],
      get: async () => ({ id: 9, draft: true, assets: [] }),
      upload,
      log: () => {},
    });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(1);
    exitSpy.mockRestore();
  });

  it('validates every file before uploading any of them', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mesh-upload-preflight-'));
    const a = path.join(dir, 'a.exe');
    writeFileSync(a, 'a');
    const missing = path.join(dir, 'missing.exe');
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit:${code}`);
    });
    const upload = vi.fn();
    await expect(
      uploadReleaseAssets({
        releaseId: 9,
        token: 'token',
        files: [a, missing],
        get: async () => ({ id: 9, draft: true, assets: [] }),
        upload,
        log: () => {},
      }),
    ).rejects.toThrow(/exit:1/);
    expect(upload).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });

  it('refuses a missing upload path before calling upload (preserves prior assets)', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit:${code}`);
    });
    const upload = vi.fn();
    const missing = path.join(mkdtempSync(path.join(tmpdir(), 'mesh-upload-miss-')), 'gone.deb');
    await expect(
      uploadReleaseAssets({
        releaseId: 9,
        token: 'token',
        files: [missing],
        get: async () => ({
          id: 9,
          draft: true,
          assets: [{ id: 3, name: 'gone.deb' }],
        }),
        upload,
        log: () => {},
      }),
    ).rejects.toThrow(/exit:1/);
    expect(upload).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });
});
