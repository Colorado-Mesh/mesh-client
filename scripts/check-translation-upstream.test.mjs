import { describe, expect, it } from 'vitest';

import {
  DRIFT_EXIT_CODE,
  compareVersions,
  emitCandidateManifest,
  evaluateEngine,
  evaluateModelPack,
  evaluateUpstream,
  fetchCollectionRecords,
  formatReport,
  hasDrift,
  indexModelRecords,
  isStableVersion,
  remoteLanguage,
  runUpstreamCheck,
} from './check-translation-upstream.mjs';

function rec(source, target, fileType, version, hash, extra = {}) {
  return {
    sourceLanguage: source,
    targetLanguage: target,
    fileType,
    version,
    attachment: { hash, size: 10, location: `main-workspace/translations-models-v2/${hash}.zst` },
    decompressedHash: `${hash}-decoded`,
    decompressedSize: 20,
    ...extra,
  };
}

/** A complete shared-vocab set for one pair/version; hashes are `<pair>-<type>-<version>`. */
function set(source, target, version) {
  return ['model', 'lex', 'vocab'].map((t) =>
    rec(source, target, t, version, `${source}-${target}-${t}-${version}`),
  );
}

function pack(source, target, version, files = ['model.bin', 'lex.bin', 'vocab.spm']) {
  return {
    id: `${source}-${target}`,
    source,
    target,
    precision: 'int8shiftAlphaAll',
    license: 'MPL-2.0',
    assets: files.map((file) => {
      const type = file.replace(/\.(bin|spm)$/, '');
      return { file, url: 'x', size: 1, sha256: `${source}-${target}-${type}-${version}` };
    }),
  };
}

const ENGINE = {
  id: 'engine',
  assets: [{ file: 'engine.wasm', sha256: 'wasm-4.0' }],
};

function wasm(version, hash) {
  return {
    name: 'bergamot-translator',
    version,
    attachment: { hash, size: 5, location: `main-workspace/translations-wasm-v2/${hash}.zst` },
    decompressedHash: `${hash}-decoded`,
    decompressedSize: 9,
  };
}

describe('version helpers', () => {
  it('treats pre-release versions as unstable', () => {
    expect(isStableVersion('3.1')).toBe(true);
    expect(isStableVersion('4')).toBe(true);
    expect(isStableVersion('3.0a1')).toBe(false);
  });

  it('compares numerically, not lexicographically', () => {
    expect(compareVersions('3.10', '3.9')).toBeGreaterThan(0);
    expect(compareVersions('3.0', '3.0.0')).toBe(0);
    expect(compareVersions('3.0', '3.1')).toBeLessThan(0);
  });

  it('maps zh to Remote Settings zh-Hans only', () => {
    expect(remoteLanguage('zh')).toBe('zh-Hans');
    expect(remoteLanguage('zh-Hans')).toBe('zh-Hans');
    expect(remoteLanguage('de')).toBe('de');
  });
});

describe('evaluateModelPack', () => {
  it('is current when the pinned hashes are the newest stable set', () => {
    const index = indexModelRecords(set('en', 'de', '3.0'));
    expect(evaluateModelPack(pack('en', 'de', '3.0'), index)).toMatchObject({
      status: 'current',
      pinnedVersion: '3.0',
      latestVersion: '3.0',
    });
  });

  it('flags a stale pin when a newer stable complete set exists', () => {
    const index = indexModelRecords([...set('en', 'ru', '3.0'), ...set('en', 'ru', '3.1')]);
    expect(evaluateModelPack(pack('en', 'ru', '3.0'), index)).toMatchObject({
      status: 'newer',
      pinnedVersion: '3.0',
      latestVersion: '3.1',
      detail: '3.0 -> 3.1',
    });
  });

  it('ignores pre-release versions when picking the newest', () => {
    const index = indexModelRecords([...set('en', 'de', '3.0'), ...set('en', 'de', '3.0a1')]);
    expect(evaluateModelPack(pack('en', 'de', '3.0'), index).status).toBe('current');
    const index2 = indexModelRecords([...set('en', 'de', '3.0'), ...set('en', 'de', '3.1a2')]);
    expect(evaluateModelPack(pack('en', 'de', '3.0'), index2).status).toBe('current');
  });

  it('only counts a version when its set is complete', () => {
    const partial = [rec('en', 'de', 'model', '3.1', 'en-de-model-3.1')];
    const index = indexModelRecords([...set('en', 'de', '3.0'), ...partial]);
    expect(evaluateModelPack(pack('en', 'de', '3.0'), index).status).toBe('current');
  });

  it('reports a vocab layout change (shared vocab -> src+trg vocab)', () => {
    const split = ['model', 'lex', 'srcvocab', 'trgvocab'].map((t) =>
      rec('en', 'ko', t, '3.1', `en-ko-${t}-3.1`),
    );
    const index = indexModelRecords([...set('en', 'ko', '3.0'), ...split]);
    const result = evaluateModelPack(pack('en', 'ko', '3.0'), index);
    expect(result.status).toBe('newer');
    expect(result.detail).toContain('file layout changes');
    expect(result.detail).toContain('srcvocab');
  });

  it('looks up a zh target in the zh-Hans records', () => {
    const index = indexModelRecords(set('en', 'zh-Hans', '3.0'));
    const zhPack = { ...pack('en', 'zh-Hans', '3.0'), id: 'en-zh', target: 'zh' };
    expect(evaluateModelPack(zhPack, index).status).toBe('current');
  });

  it('reports a pair with no records as missing', () => {
    expect(evaluateModelPack(pack('en', 'xx', '3.0'), indexModelRecords([])).status).toBe(
      'missing',
    );
  });

  it('reports a pinned hash that Mozilla no longer publishes', () => {
    const index = indexModelRecords(set('en', 'de', '3.1'));
    expect(evaluateModelPack(pack('en', 'de', '3.0'), index)).toMatchObject({
      status: 'unknown-pinned',
      latestVersion: '3.1',
    });
  });

  it('detects a same-version re-publish with changed asset hashes', () => {
    const records = set('en', 'de', '3.0').map((r) =>
      r.fileType === 'lex' ? { ...r, attachment: { ...r.attachment, hash: 'rebuilt' } } : r,
    );
    const result = evaluateModelPack(pack('en', 'de', '3.0'), indexModelRecords(records));
    expect(result.status).toBe('changed');
    expect(result.detail).toContain('lex.bin');
  });
});

describe('evaluateEngine', () => {
  it('is current on the newest stable engine and ignores other record names', () => {
    const records = [wasm('4.0', 'wasm-4.0'), { ...wasm('9.9', 'other'), name: 'something-else' }];
    expect(evaluateEngine(ENGINE, records).status).toBe('current');
  });

  it('flags a newer stable engine but not a pre-release', () => {
    expect(evaluateEngine(ENGINE, [wasm('4.0', 'wasm-4.0'), wasm('4.1', 'w41')])).toMatchObject({
      status: 'newer',
      detail: '4.0 -> 4.1',
    });
    expect(evaluateEngine(ENGINE, [wasm('4.0', 'wasm-4.0'), wasm('5.0a1', 'w5')]).status).toBe(
      'current',
    );
  });
});

describe('report and candidate manifest', () => {
  const manifest = {
    engine: ENGINE,
    packs: [pack('en', 'de', '3.0'), pack('en', 'ru', '3.0')],
  };
  const remote = {
    modelRecords: [...set('en', 'de', '3.0'), ...set('en', 'ru', '3.0'), ...set('en', 'ru', '3.1')],
    wasmRecords: [wasm('4.0', 'wasm-4.0')],
  };

  it('lists only drifted entries', () => {
    const results = evaluateUpstream(manifest, remote);
    expect(hasDrift(results)).toBe(true);
    const lines = formatReport(results);
    expect(lines[0]).toContain('1 of 3 entries differ');
    expect(lines.join('\n')).toContain('en-ru');
    expect(lines.join('\n')).not.toMatch(/\ben-de\b/);
  });

  it('reports all-clear when nothing drifted', () => {
    const results = evaluateUpstream(manifest, {
      ...remote,
      modelRecords: set('en', 'de', '3.0').concat(set('en', 'ru', '3.0')),
    });
    expect(hasDrift(results)).toBe(false);
    expect(formatReport(results)).toEqual([
      'Translation pins: all 3 entries are the newest stable upstream.',
    ]);
  });

  it('emits a candidate block with sha256, size, CDN url and decoded fields', () => {
    const results = evaluateUpstream(manifest, remote);
    const out = emitCandidateManifest(manifest, remote, results);
    expect(out).toContain("id: 'en-ru'");
    expect(out).toContain("sha256: 'en-ru-model-3.1'");
    expect(out).toContain(
      "url: 'https://firefox-settings-attachments.cdn.mozilla.net/main-workspace/translations-models-v2/en-ru-model-3.1.zst'",
    );
    expect(out).toContain('size: 10,');
    expect(out).toContain("decodedSha256: 'en-ru-model-3.1-decoded'");
    expect(out).not.toContain("id: 'en-de'");
  });
});

describe('fetchCollectionRecords / runUpstreamCheck', () => {
  const manifest = { engine: ENGINE, packs: [pack('en', 'de', '3.0')] };

  function fakeFetch(models, wasmRecords, { nextPage } = {}) {
    return async (url) => {
      const body = String(url).includes('translations-models-v2') ? models : wasmRecords;
      return {
        ok: true,
        status: 200,
        headers: { get: () => (nextPage && !String(url).includes('page2') ? nextPage : '') },
        json: async () => ({ data: body }),
      };
    };
  }

  it('follows Next-Page links', async () => {
    const calls = [];
    const fetchImpl = async (url) => {
      calls.push(String(url));
      return {
        ok: true,
        status: 200,
        headers: { get: () => (calls.length === 1 ? 'https://example.test/page2' : '') },
        json: async () => ({ data: [{ n: calls.length }] }),
      };
    };
    const records = await fetchCollectionRecords('translations-models-v2', fetchImpl);
    expect(records).toEqual([{ n: 1 }, { n: 2 }]);
    expect(calls[1]).toBe('https://example.test/page2');
  });

  function endlessPages() {
    const calls = [];
    const fetchImpl = async (url) => {
      calls.push(String(url));
      return {
        ok: true,
        status: 200,
        headers: { get: () => `https://example.test/page${calls.length + 1}` },
        json: async () => ({ data: [{ n: calls.length }] }),
      };
    };
    return { calls, fetchImpl };
  }

  it('finishes on exactly the 20th page without error', async () => {
    const calls = [];
    const fetchImpl = async (url) => {
      calls.push(String(url));
      return {
        ok: true,
        status: 200,
        headers: { get: () => (calls.length < 20 ? `https://example.test/p${calls.length}` : '') },
        json: async () => ({ data: [{ n: calls.length }] }),
      };
    };
    const records = await fetchCollectionRecords('translations-models-v2', fetchImpl);
    expect(records).toHaveLength(20);
  });

  it('throws naming the collection when a Next-Page link remains after the page cap', async () => {
    const { calls, fetchImpl } = endlessPages();
    await expect(fetchCollectionRecords('translations-models-v2', fetchImpl)).rejects.toThrow(
      /translations-models-v2: more than 20 pages/,
    );
    expect(calls).toHaveLength(20);
  });

  it('reports a truncated collection as inconclusive, never as current', async () => {
    const { fetchImpl } = endlessPages();
    const lines = [];
    const code = await runUpstreamCheck({
      argv: ['--fail-on-drift'],
      manifest,
      fetchImpl,
      log: (line) => lines.push(line),
    });
    expect(code).toBe(0);
    expect(lines.join('\n')).toMatch(/inconclusive/);
    expect(lines.join('\n')).toMatch(/record set incomplete/);
  });

  it('exits 0 on drift by default and 10 with --fail-on-drift', async () => {
    const fetchImpl = fakeFetch(
      [...set('en', 'de', '3.0'), ...set('en', 'de', '3.1')],
      [wasm('4.0', 'wasm-4.0')],
    );
    const log = () => {};
    expect(await runUpstreamCheck({ manifest, fetchImpl, log })).toBe(0);
    expect(await runUpstreamCheck({ argv: ['--fail-on-drift'], manifest, fetchImpl, log })).toBe(
      DRIFT_EXIT_CODE,
    );
  });

  it('exits 0 with --fail-on-drift when everything is current', async () => {
    const fetchImpl = fakeFetch(set('en', 'de', '3.0'), [wasm('4.0', 'wasm-4.0')]);
    expect(
      await runUpstreamCheck({ argv: ['--fail-on-drift'], manifest, fetchImpl, log: () => {} }),
    ).toBe(0);
  });

  it('treats an unreachable service as inconclusive, never a failure', async () => {
    const lines = [];
    const code = await runUpstreamCheck({
      argv: ['--fail-on-drift'],
      manifest,
      fetchImpl: async () => {
        throw new Error('offline');
      },
      log: (l) => lines.push(l),
    });
    expect(code).toBe(0);
    expect(lines.join('\n')).toContain('inconclusive');
  });

  it('prints the candidate manifest only with --emit-manifest', async () => {
    const fetchImpl = fakeFetch(
      [...set('en', 'de', '3.0'), ...set('en', 'de', '3.1')],
      [wasm('4.0', 'wasm-4.0')],
    );
    const plain = [];
    await runUpstreamCheck({ manifest, fetchImpl, log: (l) => plain.push(l) });
    expect(plain.join('\n')).not.toContain('Candidate translationManifest');
    const emitted = [];
    await runUpstreamCheck({
      argv: ['--emit-manifest'],
      manifest,
      fetchImpl,
      log: (l) => emitted.push(l),
    });
    expect(emitted.join('\n')).toContain('Candidate translationManifest');
  });
});
