/**
 * Node-side access to the Mozilla Bergamot engine the app already ships
 * (`src/main/translation/`), for the i18n auto-translate script and pack setup.
 *
 * No third-party static imports: `check-environment.mjs` imports this before `pnpm install`.
 * esbuild is loaded lazily, only when the runtime bundle is built.
 *
 * Pack cache: `<repo>/.cache/translation-packs` (gitignored). Override with
 * `MESH_TRANSLATION_PACK_DIR` (absolute path) to share one copy between worktrees.
 */
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as zlib from 'node:zlib';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const PACK_DIR_ENV = 'MESH_TRANSLATION_PACK_DIR';

/**
 * Locale directory -> English-source pack. `zh` is Mozilla's Simplified Chinese model and
 * `pt-BR` shares the single Portuguese model (the app does the same).
 */
export const LOCALE_PACKS = Object.freeze([
  { dir: 'es', pack: 'en-es' },
  { dir: 'uk', pack: 'en-uk' },
  { dir: 'de', pack: 'en-de' },
  { dir: 'zh', pack: 'en-zh' },
  { dir: 'pt-BR', pack: 'en-pt' },
  { dir: 'fr', pack: 'en-fr' },
  { dir: 'it', pack: 'en-it' },
  { dir: 'pl', pack: 'en-pl' },
  { dir: 'cs', pack: 'en-cs' },
  { dir: 'ja', pack: 'en-ja' },
  { dir: 'ru', pack: 'en-ru' },
  { dir: 'nl', pack: 'en-nl' },
  { dir: 'ko', pack: 'en-ko' },
  { dir: 'tr', pack: 'en-tr' },
  { dir: 'id', pack: 'en-id' },
]);

export const ENGINE_PACK_ID = 'engine';

/**
 * @param {string} localeDir
 * @returns {string}
 */
export function packIdForLocale(localeDir) {
  const entry = LOCALE_PACKS.find((l) => l.dir === localeDir);
  if (!entry) throw new Error(`No translation pack for locale "${localeDir}"`);
  return entry.pack;
}

/**
 * Pack ids (without the engine) for the given locale dirs, de-duplicated, in locale order.
 * `null` means every supported locale.
 *
 * @param {readonly string[] | null} localeDirs
 * @returns {string[]}
 */
export function packIdsForLocales(localeDirs) {
  const dirs = localeDirs ?? LOCALE_PACKS.map((l) => l.dir);
  return [...new Set(dirs.map(packIdForLocale))];
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [root]
 * @returns {string}
 */
export function resolvePackDir(env = process.env, root = REPO_ROOT) {
  const override = env[PACK_DIR_ENV]?.trim();
  if (override) {
    if (!path.isAbsolute(override)) {
      throw new Error(`${PACK_DIR_ENV} must be an absolute path (got "${override}")`);
    }
    return path.resolve(override);
  }
  return path.join(root, '.cache', 'translation-packs');
}

/** Gitignored bundle of the app's pack manager + Bergamot runtime for Node scripts. */
export function runtimeBundlePath(root = REPO_ROOT) {
  return path.join(root, '.cache', 'translation-runtime', 'lib.cjs');
}

/** The pack manager decodes `.zst` assets with zlib's zstd support (Node 22.15+). */
export function hasZstdSupport() {
  return typeof zlib.zstdDecompress === 'function';
}

/** Files the Bergamot engine pack must contain (mirrors `TRANSLATION_ENGINE` assets). */
const ENGINE_PACK_FILES = Object.freeze(['engine.wasm', 'fasttext.wasm', 'lid.ftz']);

/**
 * Model packs that ship separate source and target vocabularies (CJK pairs); every other pack
 * has one shared `vocab.spm`. This file cannot import the TypeScript manifest (see the header),
 * so `bergamot-runtime.test.mjs` asserts this list matches `translationManifest.ts`.
 */
export const SPLIT_VOCAB_PACK_IDS = Object.freeze(['en-zh', 'en-ja', 'en-ko']);

/**
 * Every file a pack needs on disk, per the pinned manifest.
 *
 * @param {string} id pack id (`engine` or a model pack such as `en-de`)
 * @returns {string[]}
 */
export function requiredPackFiles(id) {
  if (id === ENGINE_PACK_ID) return [...ENGINE_PACK_FILES];
  const vocabs = SPLIT_VOCAB_PACK_IDS.includes(id)
    ? ['srcvocab.spm', 'trgvocab.spm']
    : ['vocab.spm'];
  return ['model.bin', 'lex.bin', ...vocabs];
}

/**
 * Cheap on-disk check (no hashing): packs are published by one atomic directory rename, so a
 * pack directory holding every asset the manifest lists is a complete install. Full SHA-256
 * verification happens in {@link ensurePacks}.
 *
 * @param {string} packDir
 * @param {readonly string[]} [ids]
 * @returns {string[]} installed ids (the engine is reported as `engine`)
 */
export function installedPackIds(packDir, ids = [ENGINE_PACK_ID, ...packIdsForLocales(null)]) {
  return ids.filter((id) =>
    requiredPackFiles(id).every((file) => existsSync(path.join(packDir, id, file))),
  );
}

/**
 * Bundle the app's TypeScript pack manager, Bergamot runtime and pinned manifest into one CJS
 * file under `.cache/`. The manifest is bundled explicitly because the app build loads it from
 * a sibling `translation-manifest.js` that does not exist for scripts.
 *
 * @param {string} [root]
 * @returns {Promise<string>} bundle path
 */
export async function buildRuntimeBundle(root = REPO_ROOT) {
  let build;
  try {
    ({ build } = await import('esbuild'));
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ERR_MODULE_NOT_FOUND') {
      throw new Error('esbuild is not installed. Run `pnpm install`, then re-run this command.', {
        cause: err,
      });
    }
    throw err;
  }
  const outfile = runtimeBundlePath(root);
  const source = (name) => JSON.stringify(path.join(root, 'src', 'main', 'translation', name));
  await build({
    absWorkingDir: root,
    stdin: {
      contents: [
        `export { TranslationPackManager } from ${source('packManager')};`,
        `export { BergamotWorkerRuntime } from ${source('bergamotWorkerRuntime')};`,
        `export { TRANSLATION_ENGINE, TRANSLATION_MODEL_PACKS } from ${source('translationManifest')};`,
      ].join('\n'),
      resolveDir: root,
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    logLevel: 'warning',
  });
  return outfile;
}

/**
 * @param {string} bundlePath
 * @returns {{
 *   TranslationPackManager: new (deps: object) => any,
 *   BergamotWorkerRuntime: new () => any,
 *   TRANSLATION_ENGINE: object,
 *   TRANSLATION_MODEL_PACKS: object[],
 * }}
 */
export function loadRuntimeLib(bundlePath) {
  return createRequire(import.meta.url)(bundlePath);
}

/**
 * @param {ReturnType<typeof loadRuntimeLib>} lib
 * @param {string} packDir
 * @param {typeof fetch} [fetchImpl]
 */
export function createPackManager(lib, packDir, fetchImpl = fetch) {
  return new lib.TranslationPackManager({
    directory: () => packDir,
    enabled: () => true,
    fetch: fetchImpl,
    onProgress: () => {},
    manifest: [lib.TRANSLATION_ENGINE, ...lib.TRANSLATION_MODEL_PACKS],
  });
}

/**
 * Verify (SHA-256) and, where missing or wrong, download the engine plus `packIds`. The pack
 * manager publishes each pack with one rename, so an interrupted download never leaves a
 * half-installed pack behind. Throws a message that names the fix when a download fails.
 *
 * @param {{ verify(id: string): Promise<boolean>, install(id: string): Promise<{ ok: boolean, reason?: string }> }} manager
 * @param {readonly string[]} packIds
 * @param {{ onStatus?: (event: { id: string, state: 'ready' | 'downloading' | 'downloaded' }) => void }} [opts]
 * @returns {Promise<{ ready: number, downloaded: number }>}
 */
export async function ensurePacks(manager, packIds, opts = {}) {
  const ids = [ENGINE_PACK_ID, ...new Set(packIds)];
  let ready = 0;
  let downloaded = 0;
  // The pack manager logs a debug line for every first-run ENOENT while verifying; that is
  // expected here and would bury real output.
  const originalDebug = console.debug;
  console.debug = () => {};
  try {
    for (const id of ids) {
      if (await manager.verify(id)) {
        ready += 1;
        opts.onStatus?.({ id, state: 'ready' });
        continue;
      }
      opts.onStatus?.({ id, state: 'downloading' });
      const result = await manager.install(id);
      if (!result.ok) {
        throw new Error(
          `Could not download translation pack "${id}" (${result.reason ?? 'unknown'}). ` +
            'Check your network, then run: pnpm run setup:translation-packs',
        );
      }
      downloaded += 1;
      opts.onStatus?.({ id, state: 'downloaded' });
    }
  } finally {
    console.debug = originalDebug;
  }
  return { ready, downloaded };
}

/**
 * @param {{ assetPath(id: string, file: string): string, pack(id: string): any }} manager
 * @param {string} packId
 */
function modelFiles(manager, packId) {
  const pack = manager.pack(packId);
  return {
    id: packId,
    source: pack.source,
    target: pack.target,
    precision: pack.precision,
    model: manager.assetPath(packId, 'model.bin'),
    lex: manager.assetPath(packId, 'lex.bin'),
    vocabs: pack.assets
      .filter((asset) => asset.file.endsWith('.spm'))
      .map((asset) => manager.assetPath(packId, asset.file)),
  };
}

/**
 * Single-string translator over one in-process Bergamot runtime (one WASM instance, one model
 * resident at a time). Strings are translated one per call on purpose: batching was measured
 * slower and changed output.
 *
 * @param {ReturnType<typeof loadRuntimeLib>} lib
 * @param {ReturnType<typeof createPackManager>} manager
 */
export function createTranslator(lib, manager) {
  const runtime = new lib.BergamotWorkerRuntime();
  const engine = {
    wasm: manager.assetPath(ENGINE_PACK_ID, 'engine.wasm'),
    fasttext: manager.assetPath(ENGINE_PACK_ID, 'fasttext.wasm'),
    lid: manager.assetPath(ENGINE_PACK_ID, 'lid.ftz'),
  };
  let jobId = 0;
  return {
    /**
     * @param {string} packId
     * @param {string} text
     * @returns {Promise<string>}
     */
    async translate(packId, text) {
      jobId += 1;
      const reply = await runtime.run({
        id: jobId,
        text,
        engine,
        models: [modelFiles(manager, packId)],
        memoryConstrained: false,
      });
      if (typeof reply.text !== 'string') throw new Error('Bergamot returned no text');
      return reply.text;
    },
    dispose() {
      runtime.dispose();
    },
  };
}
