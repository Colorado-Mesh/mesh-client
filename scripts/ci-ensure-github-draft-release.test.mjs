import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertSafeReleaseAssetName,
  assertSafeReleaseTag,
  consolidateReleases,
  createDraftRelease,
  deleteOrphanUntaggedRef,
  ensureGithubDraftRelease,
  getRelease,
  isReleaseTagNameInUse,
  listReleasesForTag,
  normalizeDraftReleasesForTag,
  pickCanonicalRelease,
  resolveCreateTargetCommitish,
  resolveTag,
  resolveTargetCommitish,
  trustedGithubReleaseId,
  uploadOrReplaceReleaseAsset,
  uploadReleaseAssetFromFile,
  waitForGithubDraftRelease,
} from './github-release-api.mjs';
import { writeReleaseIdOutput } from './ci-ensure-github-draft-release.mjs';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const TAG = 'v5.21.0';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('assertSafeReleaseTag', () => {
  it('accepts v-prefixed semver tags', () => {
    expect(assertSafeReleaseTag('v5.21.0')).toBe('v5.21.0');
  });

  it('rejects malformed tags', () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined);
    assertSafeReleaseTag('v5.21.0-evil/../../../etc/passwd');
    expect(exitSpy).toHaveBeenCalledWith(1);
    exitSpy.mockRestore();
  });
});

describe('trustedGithubReleaseId', () => {
  it('rebuilds a positive integer from digits', () => {
    expect(trustedGithubReleaseId(368221738)).toBe(368221738);
    expect(trustedGithubReleaseId('99')).toBe(99);
  });

  it('rejects zero, negatives, and non-digits', () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined);
    trustedGithubReleaseId(0);
    expect(exitSpy).toHaveBeenCalledWith(1);
    exitSpy.mockClear();
    trustedGithubReleaseId('-1');
    expect(exitSpy).toHaveBeenCalledWith(1);
    exitSpy.mockClear();
    trustedGithubReleaseId('12ab');
    expect(exitSpy).toHaveBeenCalledWith(1);
    exitSpy.mockRestore();
  });

  it('rejects ids above Number.MAX_SAFE_INTEGER', () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined);
    trustedGithubReleaseId('9007199254740993');
    expect(exitSpy).toHaveBeenCalledWith(1);
    exitSpy.mockRestore();
  });
});

describe('assertSafeReleaseAssetName', () => {
  it('accepts basename-only names', () => {
    expect(assertSafeReleaseAssetName('mesh-client.dmg')).toBe('mesh-client.dmg');
  });

  it('rejects path separators', () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined);
    assertSafeReleaseAssetName('../evil.bin');
    expect(exitSpy).toHaveBeenCalledWith(1);
    exitSpy.mockRestore();
  });
});

describe('writeReleaseIdOutput', () => {
  it('writes a trusted release_id line', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mesh-gh-out-'));
    const out = path.join(dir, 'github_output');
    writeFileSync(out, '');
    writeReleaseIdOutput(out, '368221738');
    expect(readFileSync(out, 'utf8')).toBe('release_id=368221738\n');
  });
});

describe('uploadReleaseAssetFromFile', () => {
  it('invokes gh api --input with the file path (no JS readFile→fetch)', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mesh-gh-upload-'));
    const filePath = path.join(dir, 'a.deb');
    writeFileSync(filePath, 'bytes');
    const execFile = vi.fn(() => JSON.stringify({ id: 1, name: 'a.deb' }));
    const result = uploadReleaseAssetFromFile(9, 'a.deb', filePath, 'token', {
      execFileSync: execFile,
    });
    expect(result).toEqual({ id: 1, name: 'a.deb' });
    expect(execFile).toHaveBeenCalledTimes(1);
    const [cmd, args] = execFile.mock.calls[0];
    expect(cmd).toBe('gh');
    expect(args).toContain('--input');
    expect(args).toContain(filePath);
    expect(args.some((a) => String(a).includes('/releases/9/assets'))).toBe(true);
  });
});

describe('uploadOrReplaceReleaseAsset', () => {
  it('validates releaseId and fileName before lookup or delete', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit:${code}`);
    });
    const getReleaseById = vi.fn();
    const deleteAsset = vi.fn();
    await expect(
      uploadOrReplaceReleaseAsset({
        releaseId: 'not-a-number',
        token: 'token',
        fileName: 'a.deb',
        bytes: new Uint8Array([1]),
        getReleaseById,
        deleteAsset,
        log: () => {},
      }),
    ).rejects.toThrow(/exit:1/);
    expect(getReleaseById).not.toHaveBeenCalled();
    expect(deleteAsset).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });

  it('restores the prior asset when replacement upload fails', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mesh-replace-'));
    const filePath = path.join(dir, 'a.deb');
    writeFileSync(filePath, 'new');
    const priorBytes = new Uint8Array([9, 9, 9]);
    const restored = [];
    const logs = [];
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit:${code}`);
    });

    await expect(
      uploadOrReplaceReleaseAsset({
        releaseId: 42,
        token: 'token',
        fileName: 'a.deb',
        filePath,
        existingAssets: [{ id: 7, name: 'a.deb' }],
        downloadAsset: async () => priorBytes,
        deleteAsset: async () => {},
        uploadFromFile: () => {
          throw new Error('gh upload exploded');
        },
        uploadBytes: async (_id, name, bytes) => {
          restored.push({ name, bytes });
          return { id: 99, name };
        },
        log: (message) => logs.push(message),
      }),
    ).rejects.toThrow(/exit:1/);

    expect(restored).toEqual([{ name: 'a.deb', bytes: priorBytes }]);
    expect(logs.some((line) => line.includes('Restored prior asset a.deb'))).toBe(true);
    exitSpy.mockRestore();
  });

  it('does not delete a prior asset when the upload path is missing', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit:${code}`);
    });
    const deleteAsset = vi.fn();
    const downloadAsset = vi.fn();
    await expect(
      uploadOrReplaceReleaseAsset({
        releaseId: 42,
        token: 'token',
        fileName: 'a.deb',
        filePath: path.join(mkdtempSync(path.join(tmpdir(), 'mesh-miss-')), 'a.deb'),
        existingAssets: [{ id: 7, name: 'a.deb' }],
        deleteAsset,
        downloadAsset,
        log: () => {},
      }),
    ).rejects.toThrow(/exit:1/);
    expect(downloadAsset).not.toHaveBeenCalled();
    expect(deleteAsset).not.toHaveBeenCalled();
    exitSpy.mockRestore();
  });
});

describe('resolveTag', () => {
  it('uses RELEASE_TAG when set', () => {
    const tag = resolveTag([], { RELEASE_TAG: 'v5.21.0' });
    expect(tag).toBe('v5.21.0');
  });

  it('uses refs/tags ref on tag push', () => {
    const tag = resolveTag([], { GITHUB_REF: 'refs/tags/v5.21.0' });
    expect(tag).toBe('v5.21.0');
  });
});

describe('pickCanonicalRelease', () => {
  it('prefers the release with the most assets', () => {
    const keeper = pickCanonicalRelease([
      { id: 1, assets: [{ name: 'a' }], body: '' },
      { id: 2, assets: [{ name: 'a' }, { name: 'b' }], body: '' },
    ]);
    expect(keeper.id).toBe(2);
  });

  it('prefers the release with the longest body when asset counts tie', () => {
    const keeper = pickCanonicalRelease([
      { id: 1, assets: [], body: 'short' },
      { id: 2, assets: [], body: 'much longer release notes body' },
    ]);
    expect(keeper.id).toBe(2);
  });
});

describe('getRelease', () => {
  it('retries a transient fetch failure and returns the release', async () => {
    const networkError = new TypeError('fetch failed', {
      cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
    });
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(networkError)
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 7, draft: true, tag_name: TAG }), { status: 200 }),
      );
    vi.stubGlobal('fetch', fetchMock);
    const delays = [];

    const release = await getRelease(7, 'token', {
      attempts: 3,
      delayMs: 100,
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    expect(release).toMatchObject({ id: 7, draft: true, tag_name: TAG });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(delays).toEqual([100]);
  });

  it('retries a transient 5xx response and then succeeds', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('server error', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 8, draft: true, tag_name: TAG }), { status: 200 }),
      );
    vi.stubGlobal('fetch', fetchMock);
    const delays = [];

    const release = await getRelease(8, 'token', {
      attempts: 3,
      delayMs: 50,
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    expect(release.id).toBe(8);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(delays).toEqual([50]);
  });

  it('does not retry a non-transient 404', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined);
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await getRelease(9, 'token', { attempts: 4, delayMs: 0, sleep: async () => {} });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(1);
    exitSpy.mockRestore();
  });

  it('throws with the underlying network cause after exhausting retries', async () => {
    const networkError = new TypeError('fetch failed', {
      cause: Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }),
    });
    const fetchMock = vi.fn().mockRejectedValue(networkError);
    vi.stubGlobal('fetch', fetchMock);
    const delays = [];

    await expect(
      getRelease(10, 'token', {
        attempts: 3,
        delayMs: 25,
        sleep: async (ms) => {
          delays.push(ms);
        },
      }),
    ).rejects.toThrow(/GET \/releases\/10 failed after 3 attempt\(s\): fetch failed.*ETIMEDOUT/);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(delays).toEqual([25, 50]);
  });
});

describe('listReleasesForTag', () => {
  it('matches tag_name and draft name fallback', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify([
            { id: 1, tag_name: 'v5.20.4', name: '5.20.4', draft: true, assets: [] },
            { id: 2, tag_name: 'v5.21.0', name: '5.21.0', draft: true, assets: [] },
            { id: 3, tag_name: 'untagged-deadbeef', name: '5.21.0', draft: true, assets: [] },
          ]),
          { status: 200 },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const releases = await listReleasesForTag(TAG, 'token');
    expect(releases.map((release) => release.id)).toEqual([2, 3]);
  });
});

describe('isReleaseTagNameInUse', () => {
  it('keeps paging past 500 releases until the tag is found', async () => {
    const tagName = 'untagged-deadbeef';
    const fetchMock = vi.fn(async (url) => {
      const page = Number(new URL(String(url)).searchParams.get('page'));
      if (page >= 1 && page <= 5) {
        return new Response(
          JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ tag_name: `v0.${page}.${i}` }))),
          { status: 200 },
        );
      }
      if (page === 6) {
        return new Response(JSON.stringify([{ tag_name: tagName }]), { status: 200 });
      }
      throw new Error(`unexpected page ${page}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(isReleaseTagNameInUse(tagName, 'token')).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });

  it('returns false after a short page when the tag is absent', async () => {
    const fetchMock = vi.fn(async (url) => {
      const page = Number(new URL(String(url)).searchParams.get('page'));
      if (page === 1) {
        return new Response(
          JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ tag_name: `v1.0.${i}` }))),
          { status: 200 },
        );
      }
      if (page === 2) {
        return new Response(JSON.stringify([{ tag_name: 'v9.9.9' }]), { status: 200 });
      }
      throw new Error(`unexpected page ${page}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(isReleaseTagNameInUse('untagged-cafebabe', 'token')).resolves.toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('ensureGithubDraftRelease', () => {
  it('deletes empty duplicates and keeps the canonical release', async () => {
    const fetchMock = vi.fn(async (url, init) => {
      const method = init?.method ?? 'GET';
      const href = String(url);
      if (method === 'GET' && href.includes('/releases?')) {
        return new Response(
          JSON.stringify([
            { id: 10, tag_name: TAG, name: '5.21.0', draft: true, assets: [{ name: 'linux.deb' }] },
            { id: 11, tag_name: TAG, name: '5.21.0', draft: true, assets: [] },
          ]),
          { status: 200 },
        );
      }
      if (method === 'DELETE' && href.endsWith('/releases/11')) {
        return new Response('', { status: 200 });
      }
      if (method === 'PATCH' && href.endsWith('/releases/10')) {
        return new Response(
          JSON.stringify({
            id: 10,
            tag_name: TAG,
            name: '5.21.0',
            draft: true,
            assets: [{ name: 'linux.deb' }],
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected fetch ${method} ${href}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const release = await ensureGithubDraftRelease({
      tag: TAG,
      token: 'test-token',
      log: () => {},
    });

    expect(release.id).toBe(10);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(true);
  });

  it('creates a draft when no release exists and allowCreate is true', async () => {
    const fetchMock = vi.fn(async (url, init) => {
      const method = init?.method ?? 'GET';
      const href = String(url);
      if (method === 'GET' && href.includes('/releases?')) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (method === 'POST' && href.endsWith('/releases')) {
        return new Response(JSON.stringify({ id: 99, tag_name: TAG, draft: true, assets: [] }), {
          status: 201,
        });
      }
      throw new Error(`Unexpected fetch ${method} ${href}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const release = await ensureGithubDraftRelease({
      tag: TAG,
      token: 'test-token',
      allowCreate: true,
      log: () => {},
    });

    expect(release.id).toBe(99);
  });

  it('creates a draft when only a published release matches and allowCreate is true', async () => {
    const fetchMock = vi.fn(async (url, init) => {
      const method = init?.method ?? 'GET';
      const href = String(url);
      if (method === 'GET' && href.includes('/releases?')) {
        return new Response(
          JSON.stringify([{ id: 1, tag_name: TAG, name: '5.21.0', draft: false, assets: [] }]),
          { status: 200 },
        );
      }
      if (method === 'POST' && href.endsWith('/releases')) {
        return new Response(JSON.stringify({ id: 99, tag_name: TAG, draft: true, assets: [] }), {
          status: 201,
        });
      }
      throw new Error(`Unexpected fetch ${method} ${href}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const release = await ensureGithubDraftRelease({
      tag: TAG,
      token: 'test-token',
      allowCreate: true,
      log: () => {},
    });

    expect(release.id).toBe(99);
    expect(release.draft).toBe(true);
  });

  it('does not create when allowCreate is false and no draft exists', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify([]), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await ensureGithubDraftRelease({
      tag: TAG,
      token: 'test-token',
      allowCreate: false,
      log: () => {},
    });

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(fetchMock.mock.calls.some(([, init]) => (init?.method ?? 'GET') === 'POST')).toBe(false);
    exitSpy.mockRestore();
  });
});

describe('normalizeDraftReleasesForTag', () => {
  it('merges duplicate releases that still hold assets', async () => {
    let release2Deleted = false;
    const fetchMock = vi.fn(async (url, init) => {
      const method = init?.method ?? 'GET';
      const href = String(url);
      if (method === 'GET' && href.includes('/releases?')) {
        const keeperOnly = [
          {
            id: 1,
            tag_name: TAG,
            name: '5.21.0',
            draft: true,
            assets: [
              { id: 101, name: 'a' },
              { id: 103, name: 'c' },
            ],
          },
        ];
        const both = [
          ...keeperOnly,
          {
            id: 2,
            tag_name: 'untagged-deadbeef',
            name: '5.21.0',
            draft: true,
            assets: [{ id: 102, name: 'b' }],
          },
        ];
        return new Response(JSON.stringify(release2Deleted ? keeperOnly : both), {
          status: 200,
        });
      }
      if (method === 'GET' && href.endsWith('/releases/assets/102')) {
        return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
      }
      if (method === 'POST' && href.includes('/releases/1/assets')) {
        return new Response(JSON.stringify({ id: 999, name: 'b' }), { status: 201 });
      }
      if (method === 'DELETE' && href.endsWith('/releases/assets/102')) {
        return new Response('', { status: 200 });
      }
      if (method === 'DELETE' && href.endsWith('/releases/2')) {
        release2Deleted = true;
        return new Response('', { status: 200 });
      }
      if (method === 'DELETE' && href.includes('/git/refs/tags/untagged-deadbeef')) {
        return new Response('', { status: 200 });
      }
      if (method === 'PATCH' && href.endsWith('/releases/1')) {
        return new Response(
          JSON.stringify({
            id: 1,
            tag_name: TAG,
            name: '5.21.0',
            draft: true,
            assets: [{ name: 'a' }, { name: 'b' }],
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected fetch ${method} ${href}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const release = await normalizeDraftReleasesForTag(TAG, 'token', { log: () => {} });
    expect(release.id).toBe(1);
    expect(release.tag_name).toBe(TAG);
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) => init?.method === 'DELETE' && String(url).endsWith('/releases/2'),
      ),
    ).toBe(true);
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          init?.method === 'DELETE' && String(url).includes('/git/refs/tags/untagged-deadbeef'),
      ),
    ).toBe(true);
  });

  it('repairs untagged draft metadata when only one release exists', async () => {
    let releaseListCalls = 0;
    const fetchMock = vi.fn(async (url, init) => {
      const method = init?.method ?? 'GET';
      const href = String(url);
      if (method === 'GET' && href.includes('/releases?')) {
        releaseListCalls += 1;
        if (releaseListCalls === 1) {
          return new Response(
            JSON.stringify([
              {
                id: 3,
                tag_name: 'untagged-deadbeef',
                name: '5.21.0',
                draft: true,
                assets: [],
              },
            ]),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify([{ id: 3, tag_name: TAG, name: '5.21.0', draft: true, assets: [] }]),
          { status: 200 },
        );
      }
      if (method === 'PATCH' && href.endsWith('/releases/3')) {
        return new Response(
          JSON.stringify({ id: 3, tag_name: TAG, name: '5.21.0', draft: true, assets: [] }),
          { status: 200 },
        );
      }
      if (method === 'DELETE' && href.includes('/git/refs/tags/untagged-deadbeef')) {
        return new Response('', { status: 200 });
      }
      throw new Error(`Unexpected fetch ${method} ${href}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const release = await normalizeDraftReleasesForTag(TAG, 'token', { log: () => {} });
    expect(release.tag_name).toBe(TAG);
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          init?.method === 'DELETE' && String(url).includes('/git/refs/tags/untagged-deadbeef'),
      ),
    ).toBe(true);
  });
});

describe('waitForGithubDraftRelease', () => {
  it('returns the draft after a list miss then hit', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify([]), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([{ id: 7, tag_name: TAG, name: '5.21.0', draft: true, assets: [] }]),
          { status: 200 },
        ),
      );
    vi.stubGlobal('fetch', fetchMock);

    const release = await waitForGithubDraftRelease({
      tag: TAG,
      token: 'token',
      attempts: 3,
      delayMs: 1,
      sleep: async () => {},
      log: () => {},
    });

    expect(release.id).toBe(7);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('consolidateReleases', () => {
  it('is a no-op when only one release exists', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify([{ id: 1, tag_name: TAG, name: '5.21.0', draft: true, assets: [] }]),
          { status: 200 },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const release = await consolidateReleases({ tag: TAG, token: 'token', log: () => {} });
    expect(release.id).toBe(1);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  });

  it('treats body-only metadata PATCH 403 as non-fatal after tag repair', async () => {
    const logs = [];
    let patchCount = 0;
    const fetchMock = vi.fn(async (url, init) => {
      const method = init?.method ?? 'GET';
      const href = String(url);
      if (method === 'GET' && href.includes('/releases?')) {
        return new Response(
          JSON.stringify([
            {
              id: 1,
              tag_name: TAG,
              name: '5.21.0',
              draft: true,
              body: '',
              assets: [
                { id: 101, name: 'a' },
                { id: 103, name: 'c' },
              ],
            },
            {
              id: 2,
              tag_name: TAG,
              name: '5.21.0',
              draft: true,
              body: 'longer body from duplicate',
              assets: [{ id: 102, name: 'b' }],
            },
          ]),
          { status: 200 },
        );
      }
      if (method === 'GET' && href.endsWith('/releases/assets/102')) {
        return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
      }
      if (method === 'POST' && href.includes('/releases/1/assets')) {
        return new Response(JSON.stringify({ id: 999, name: 'b' }), { status: 201 });
      }
      if (
        method === 'DELETE' &&
        (href.endsWith('/releases/assets/102') || href.endsWith('/releases/2'))
      ) {
        return new Response('', { status: 200 });
      }
      if (method === 'PATCH' && href.endsWith('/releases/1')) {
        patchCount += 1;
        if (patchCount === 1) {
          return new Response(
            JSON.stringify({
              id: 1,
              tag_name: TAG,
              name: '5.21.0',
              draft: true,
              body: '',
              assets: [{ name: 'a' }, { name: 'b' }, { name: 'c' }],
            }),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ message: 'Resource not accessible by integration' }), {
          status: 403,
        });
      }
      throw new Error(`Unexpected fetch ${method} ${href}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const release = await consolidateReleases({
      tag: TAG,
      token: 'token',
      log: (message) => logs.push(message),
    });

    expect(release.id).toBe(1);
    expect(logs.some((line) => line.includes('PATCH release 1 failed (403)'))).toBe(true);
    const firstPatchBody = JSON.parse(
      fetchMock.mock.calls.find(
        ([url, init], index) =>
          init?.method === 'PATCH' &&
          String(url).endsWith('/releases/1') &&
          fetchMock.mock.calls
            .slice(0, index + 1)
            .filter(([u, i]) => i?.method === 'PATCH' && String(u).endsWith('/releases/1'))
            .length === 1,
      )?.[1]?.body ?? '{}',
    );
    expect(firstPatchBody.tag_name).toBe(TAG);
    expect(firstPatchBody.target_commitish).toBeUndefined();
  });

  it('fails consolidate when tag metadata PATCH returns 403', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit:${code}`);
    });
    const fetchMock = vi.fn(async (url, init) => {
      const method = init?.method ?? 'GET';
      const href = String(url);
      if (method === 'GET' && href.includes('/releases?')) {
        return new Response(
          JSON.stringify([
            {
              id: 1,
              tag_name: 'untagged-deadbeef',
              name: '5.21.0',
              draft: true,
              assets: [],
            },
          ]),
          { status: 200 },
        );
      }
      if (method === 'PATCH' && href.endsWith('/releases/1')) {
        return new Response(JSON.stringify({ message: 'Resource not accessible by integration' }), {
          status: 403,
        });
      }
      throw new Error(`Unexpected fetch ${method} ${href}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(normalizeDraftReleasesForTag(TAG, 'token', { log: () => {} })).rejects.toThrow(
      /exit:1/,
    );
    exitSpy.mockRestore();
  });

  it('does not delete assets or releases when required tag PATCH fails for multiple drafts', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit:${code}`);
    });
    const fetchMock = vi.fn(async (url, init) => {
      const method = init?.method ?? 'GET';
      const href = String(url);
      if (method === 'GET' && href.includes('/releases?')) {
        return new Response(
          JSON.stringify([
            {
              id: 1,
              tag_name: 'untagged-deadbeef',
              name: '5.21.0',
              draft: true,
              assets: [
                { id: 101, name: 'a' },
                { id: 103, name: 'c' },
              ],
            },
            {
              id: 2,
              tag_name: 'untagged-cafebabe',
              name: '5.21.0',
              draft: true,
              assets: [{ id: 102, name: 'b' }],
            },
          ]),
          { status: 200 },
        );
      }
      if (method === 'PATCH' && (href.endsWith('/releases/1') || href.endsWith('/releases/2'))) {
        return new Response(JSON.stringify({ message: 'Resource not accessible by integration' }), {
          status: 403,
        });
      }
      if (method === 'DELETE') {
        throw new Error(`Unexpected DELETE ${href}`);
      }
      throw new Error(`Unexpected fetch ${method} ${href}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      consolidateReleases({ tag: TAG, token: 'token', fallbackToken: 'fallback', log: () => {} }),
    ).rejects.toThrow(/exit:1/);
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
    exitSpy.mockRestore();
  });

  it('fails consolidate when metadata PATCH returns a non-403 error', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation(() => undefined);
    const fetchMock = vi.fn(async (url, init) => {
      const method = init?.method ?? 'GET';
      const href = String(url);
      if (method === 'GET' && href.includes('/releases?')) {
        return new Response(
          JSON.stringify([
            {
              id: 1,
              tag_name: TAG,
              name: '5.21.0',
              draft: true,
              body: '',
              assets: [
                { id: 101, name: 'a' },
                { id: 103, name: 'c' },
              ],
            },
            {
              id: 2,
              tag_name: TAG,
              name: '5.21.0',
              draft: true,
              body: 'dup',
              assets: [{ id: 102, name: 'b' }],
            },
          ]),
          { status: 200 },
        );
      }
      if (method === 'GET' && href.endsWith('/releases/assets/102')) {
        return new Response(new Uint8Array([1]), { status: 200 });
      }
      if (method === 'POST' && href.includes('/releases/1/assets')) {
        return new Response(JSON.stringify({ id: 999, name: 'b' }), { status: 201 });
      }
      if (
        method === 'DELETE' &&
        (href.endsWith('/releases/assets/102') || href.endsWith('/releases/2'))
      ) {
        return new Response('', { status: 200 });
      }
      if (method === 'PATCH' && href.endsWith('/releases/1')) {
        return new Response(JSON.stringify({ message: 'Server Error' }), { status: 500 });
      }
      throw new Error(`Unexpected fetch ${method} ${href}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await consolidateReleases({ tag: TAG, token: 'token', log: () => {} });
    expect(exitSpy).toHaveBeenCalledWith(1);
    exitSpy.mockRestore();
  });
});

describe('resolveCreateTargetCommitish', () => {
  it('omits commitish on refs/tags/vX.Y.Z so the annotated tag is bound', () => {
    expect(
      resolveCreateTargetCommitish({
        GITHUB_REF: 'refs/tags/v5.21.0',
        GITHUB_SHA: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      }),
    ).toBeUndefined();
  });

  it('falls back to GITHUB_SHA on branch / workflow_dispatch refs', () => {
    expect(
      resolveCreateTargetCommitish({
        GITHUB_REF: 'refs/heads/main',
        GITHUB_SHA: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      }),
    ).toBe('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    expect(resolveTargetCommitish({ GITHUB_SHA: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' })).toBe(
      'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    );
  });
});

describe('createDraftRelease', () => {
  it('omits target_commitish when unset', async () => {
    const fetchMock = vi.fn(async (url, init) => {
      const method = init?.method ?? 'GET';
      const href = String(url);
      if (method === 'POST' && href.endsWith('/releases')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        expect(body.target_commitish).toBeUndefined();
        expect(body.tag_name).toBe(TAG);
        return new Response(JSON.stringify({ id: 1, tag_name: TAG, draft: true, assets: [] }), {
          status: 201,
        });
      }
      throw new Error(`Unexpected fetch ${method} ${href}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await createDraftRelease(TAG, 'token', undefined);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('ensureGithubDraftRelease create repair', () => {
  it('repairs wrong tag_name after create and deletes the orphan ref', async () => {
    let releaseListCalls = 0;
    const fetchMock = vi.fn(async (url, init) => {
      const method = init?.method ?? 'GET';
      const href = String(url);
      if (method === 'GET' && href.includes('/releases?')) {
        releaseListCalls += 1;
        if (releaseListCalls === 1) {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        // After PATCH, orphan check: no release still owns untagged-deadbeef
        return new Response(
          JSON.stringify([{ id: 99, tag_name: TAG, name: '5.21.0', draft: true, assets: [] }]),
          { status: 200 },
        );
      }
      if (method === 'POST' && href.endsWith('/releases')) {
        return new Response(
          JSON.stringify({
            id: 99,
            tag_name: 'untagged-deadbeef',
            name: '5.21.0',
            draft: true,
            assets: [],
          }),
          { status: 201 },
        );
      }
      if (method === 'PATCH' && href.endsWith('/releases/99')) {
        return new Response(
          JSON.stringify({ id: 99, tag_name: TAG, name: '5.21.0', draft: true, assets: [] }),
          { status: 200 },
        );
      }
      if (method === 'DELETE' && href.includes('/git/refs/tags/untagged-deadbeef')) {
        return new Response('', { status: 200 });
      }
      throw new Error(`Unexpected fetch ${method} ${href}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const release = await ensureGithubDraftRelease({
      tag: TAG,
      token: 'test-token',
      allowCreate: true,
      log: () => {},
    });

    expect(release.tag_name).toBe(TAG);
    expect(
      fetchMock.mock.calls.some(
        ([url, init]) =>
          init?.method === 'DELETE' && String(url).includes('/git/refs/tags/untagged-deadbeef'),
      ),
    ).toBe(true);
  });
});

describe('deleteOrphanUntaggedRef', () => {
  it('does not delete when the placeholder is still a live release tag_name', async () => {
    const deleted = await deleteOrphanUntaggedRef('untagged-deadbeef', 'token', {
      log: () => {},
      isTagNameInUse: async () => true,
    });
    expect(deleted).toBe(false);
  });

  it('deletes when the placeholder is no longer in use', async () => {
    const fetchMock = vi.fn(async (url, init) => {
      if ((init?.method ?? 'GET') === 'DELETE' && String(url).includes('/git/refs/tags/')) {
        return new Response('', { status: 200 });
      }
      throw new Error(`Unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const deleted = await deleteOrphanUntaggedRef('untagged-deadbeef', 'token', {
      log: () => {},
      isTagNameInUse: async () => false,
    });
    expect(deleted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('treats 422 "Reference does not exist" as already absent', async () => {
    const fetchMock = vi.fn(async (url, init) => {
      if ((init?.method ?? 'GET') === 'DELETE' && String(url).includes('/git/refs/tags/')) {
        return new Response(JSON.stringify({ message: 'Reference does not exist' }), {
          status: 422,
        });
      }
      throw new Error(`Unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const deleted = await deleteOrphanUntaggedRef('untagged-e8e51dd3a65c4013cd17', 'token', {
      log: () => {},
      isTagNameInUse: async () => false,
    });
    expect(deleted).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not retry a 403 DELETE', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit:${code}`);
    });
    const fetchMock = vi.fn(async (url, init) => {
      if ((init?.method ?? 'GET') === 'DELETE' && String(url).includes('/git/refs/tags/')) {
        return new Response(JSON.stringify({ message: 'Resource not accessible by integration' }), {
          status: 403,
        });
      }
      throw new Error(`Unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      deleteOrphanUntaggedRef('untagged-deadbeef', 'token', {
        log: () => {},
        isTagNameInUse: async () => false,
      }),
    ).rejects.toThrow(/exit:1/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    exitSpy.mockRestore();
  });

  it('still fails on other 422 errors', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit:${code}`);
    });
    const fetchMock = vi.fn(async (url, init) => {
      if ((init?.method ?? 'GET') === 'DELETE' && String(url).includes('/git/refs/tags/')) {
        return new Response(JSON.stringify({ message: 'Validation Failed' }), { status: 422 });
      }
      throw new Error(`Unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      deleteOrphanUntaggedRef('untagged-deadbeef', 'token', {
        log: () => {},
        isTagNameInUse: async () => false,
      }),
    ).rejects.toThrow(/exit:1/);
    exitSpy.mockRestore();
  });
});
