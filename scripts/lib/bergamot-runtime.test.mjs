import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ENGINE_PACK_ID,
  LOCALE_PACKS,
  PACK_DIR_ENV,
  REPO_ROOT,
  ensurePacks,
  installedPackIds,
  packIdForLocale,
  packIdsForLocales,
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

  it('reports only complete pack directories', () => {
    mkdirSync(path.join(dir, 'engine'));
    writeFileSync(path.join(dir, 'engine', 'engine.wasm'), 'x');
    mkdirSync(path.join(dir, 'en-de'));
    writeFileSync(path.join(dir, 'en-de', 'model.bin'), 'x');
    writeFileSync(path.join(dir, 'en-de', 'lex.bin'), 'x');
    mkdirSync(path.join(dir, 'en-fr'));
    writeFileSync(path.join(dir, 'en-fr', 'model.bin'), 'x'); // lex.bin missing
    expect(installedPackIds(dir)).toEqual(['engine', 'en-de']);
  });

  it('is empty for a missing directory', () => {
    expect(installedPackIds(path.join(dir, 'nope'))).toEqual([]);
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
