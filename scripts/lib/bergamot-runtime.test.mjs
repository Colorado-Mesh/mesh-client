import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ENGINE_PACK_ID,
  LOCALE_PACKS,
  PACK_DIR_ENV,
  REPO_ROOT,
  SPLIT_VOCAB_PACK_IDS,
  ensurePacks,
  installedPackIds,
  packIdForLocale,
  packIdsForLocales,
  requiredPackFiles,
  resolvePackDir,
  runtimeBundlePath,
} from './bergamot-runtime.mjs';

describe('LOCALE_PACKS', () => {
  it('covers every non-English locale directory exactly once', () => {
    const localesDir = path.join(REPO_ROOT, 'src', 'renderer', 'locales');
    const onDisk = readdirSync(localesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== 'en')
      .map((d) => d.name)
      .sort();
    expect(LOCALE_PACKS.map((l) => l.dir).sort()).toEqual(onDisk);
  });

  it('maps zh and pt-BR to the shared Mozilla models', () => {
    expect(packIdForLocale('zh')).toBe('en-zh');
    expect(packIdForLocale('pt-BR')).toBe('en-pt');
    expect(packIdForLocale('de')).toBe('en-de');
  });

  it('rejects an unknown locale', () => {
    expect(() => packIdForLocale('xx')).toThrow(/No translation pack/);
  });
});

describe('packIdsForLocales', () => {
  it('returns every pack for null, without the engine', () => {
    const ids = packIdsForLocales(null);
    expect(ids).toHaveLength(LOCALE_PACKS.length);
    expect(ids).not.toContain(ENGINE_PACK_ID);
  });

  it('de-duplicates and keeps locale order', () => {
    expect(packIdsForLocales(['fr', 'de', 'fr'])).toEqual(['en-fr', 'en-de']);
  });
});

describe('resolvePackDir', () => {
  it('defaults to the gitignored repo cache', () => {
    expect(resolvePackDir({}, '/repo')).toBe(path.join('/repo', '.cache', 'translation-packs'));
  });

  it('honors an absolute override', () => {
    const abs = path.resolve(os.tmpdir(), 'shared-packs');
    expect(resolvePackDir({ [PACK_DIR_ENV]: abs }, '/repo')).toBe(abs);
  });

  it('rejects a relative override', () => {
    expect(() => resolvePackDir({ [PACK_DIR_ENV]: 'relative/dir' }, '/repo')).toThrow(
      /absolute path/,
    );
  });

  it('keeps the runtime bundle under .cache', () => {
    expect(runtimeBundlePath('/repo')).toBe(
      path.join('/repo', '.cache', 'translation-runtime', 'lib.cjs'),
    );
  });
});

describe('installedPackIds', () => {
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'mesh-bergamot-lib-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** Write every file `requiredPackFiles(id)` lists, except those named in `omit`. */
  function writePack(id, omit = []) {
    mkdirSync(path.join(dir, id), { recursive: true });
    for (const file of requiredPackFiles(id)) {
      if (!omit.includes(file)) writeFileSync(path.join(dir, id, file), 'x');
    }
  }

  it('reports only complete pack directories', () => {
    writePack('engine');
    writePack('en-de');
    writePack('en-fr', ['lex.bin']);
    expect(installedPackIds(dir)).toEqual(['engine', 'en-de']);
  });

  it('is empty for a missing directory', () => {
    expect(installedPackIds(path.join(dir, 'nope'))).toEqual([]);
  });

  it.each(['engine.wasm', 'fasttext.wasm', 'lid.ftz'])(
    'rejects an engine pack missing %s',
    (missing) => {
      writePack('engine', [missing]);
      expect(installedPackIds(dir, [ENGINE_PACK_ID])).toEqual([]);
    },
  );

  it.each(['model.bin', 'lex.bin', 'vocab.spm'])(
    'rejects a shared-vocab model pack missing %s',
    (missing) => {
      writePack('en-de', [missing]);
      expect(installedPackIds(dir, ['en-de'])).toEqual([]);
    },
  );

  it.each(['en-zh', 'en-ja', 'en-ko'])('requires both vocabularies for %s', (id) => {
    writePack(id);
    expect(installedPackIds(dir, [id])).toEqual([id]);
    for (const missing of ['srcvocab.spm', 'trgvocab.spm', 'model.bin', 'lex.bin']) {
      rmSync(path.join(dir, id), { recursive: true, force: true });
      writePack(id, [missing]);
      expect(installedPackIds(dir, [id])).toEqual([]);
    }
  });

  it('does not accept a split-vocab pack that only has a shared vocab.spm', () => {
    mkdirSync(path.join(dir, 'en-ko'));
    for (const file of ['model.bin', 'lex.bin', 'vocab.spm']) {
      writeFileSync(path.join(dir, 'en-ko', file), 'x');
    }
    expect(installedPackIds(dir, ['en-ko'])).toEqual([]);
  });
});

describe('requiredPackFiles', () => {
  /** Asset file names per pack id, read from the pinned manifest source. */
  function manifestFiles() {
    const source = readFileSync(
      path.join(REPO_ROOT, 'src', 'main', 'translation', 'translationManifest.ts'),
      'utf8',
    );
    const byId = new Map();
    let current = null;
    for (const line of source.split('\n')) {
      const id = /^\s*id:\s*'([^']+)'/.exec(line);
      if (id) {
        current = [];
        byId.set(id[1], current);
        continue;
      }
      const file = /file:\s*'([^']+)'/.exec(line);
      if (file && current) current.push(file[1]);
    }
    return byId;
  }

  it('matches the pinned manifest for the engine and every locale pack', () => {
    const files = manifestFiles();
    for (const id of [ENGINE_PACK_ID, ...packIdsForLocales(null)]) {
      expect(files.has(id), `${id} missing from manifest`).toBe(true);
      expect([...requiredPackFiles(id)].sort(), id).toEqual([...files.get(id)].sort());
    }
  });

  it('lists exactly the manifest packs that use split vocabularies', () => {
    const split = [...manifestFiles()]
      .filter(([, files]) => files.includes('srcvocab.spm'))
      .map(([id]) => id)
      .sort();
    expect([...SPLIT_VOCAB_PACK_IDS].sort()).toEqual(split);
  });
});

describe('ensurePacks', () => {
  it('skips verified packs and installs the rest, engine first', async () => {
    const verified = new Set(['engine', 'en-de']);
    const installed = [];
    const manager = {
      verify: vi.fn(async (id) => verified.has(id)),
      install: vi.fn(async (id) => {
        installed.push(id);
        return { ok: true };
      }),
    };
    const events = [];
    const result = await ensurePacks(manager, ['en-de', 'en-fr', 'en-fr'], {
      onStatus: (e) => events.push(`${e.id}:${e.state}`),
    });
    expect(installed).toEqual(['en-fr']);
    expect(result).toEqual({ ready: 2, downloaded: 1 });
    expect(events).toEqual([
      'engine:ready',
      'en-de:ready',
      'en-fr:downloading',
      'en-fr:downloaded',
    ]);
  });

  it('names the fix when a download fails', async () => {
    const manager = {
      verify: async () => false,
      install: async () => ({ ok: false, reason: 'downloadFailed' }),
    };
    await expect(ensurePacks(manager, ['en-de'])).rejects.toThrow(
      /Could not download translation pack "engine".*setup:translation-packs/,
    );
  });

  it('restores console.debug after running', async () => {
    const before = console.debug;
    await ensurePacks({ verify: async () => true, install: async () => ({ ok: true }) }, []);
    expect(console.debug).toBe(before);
  });
});
