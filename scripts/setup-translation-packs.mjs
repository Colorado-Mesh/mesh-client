#!/usr/bin/env node
/**
 * Download and verify the Bergamot engine and English-to-locale model packs used by
 * `pnpm run i18n:auto-translate`.
 *
 * Usage:
 *   pnpm run setup:translation-packs                  # engine + all 15 locale packs
 *   pnpm run setup:translation-packs -- --locales de,fr
 *   pnpm run setup:translation-packs -- --check       # on-disk completeness only; exit 1 if missing
 *
 * Cache: `.cache/translation-packs` (gitignored), or `MESH_TRANSLATION_PACK_DIR` (absolute).
 * Idempotent: verified packs are skipped, a changed pin in `translationManifest.ts` re-downloads
 * only the affected packs. Each pack is published by one atomic rename, so an interrupted run
 * never leaves a half-installed pack.
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ENGINE_PACK_ID,
  buildRuntimeBundle,
  createPackManager,
  ensurePacks,
  hasZstdSupport,
  installedPackIds,
  loadRuntimeLib,
  packIdsForLocales,
  resolvePackDir,
} from './lib/bergamot-runtime.mjs';

/**
 * @param {string[]} argv
 * @returns {{ check: boolean, locales: string[] | null }}
 */
export function parseSetupArgs(argv) {
  const flags = { check: false, locales: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') continue;
    if (arg === '--check') {
      flags.check = true;
    } else if (arg === '--locales' || arg.startsWith('--locales=')) {
      const raw = arg.startsWith('--locales=') ? arg.slice('--locales='.length) : argv[(i += 1)];
      // Fail closed: a missing operand must not silently widen a scoped run to every locale.
      if (raw === undefined || raw.startsWith('-')) {
        throw new Error('--locales requires a comma-separated list of locale directories');
      }
      const list = raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (list.length === 0) {
        throw new Error('--locales requires a comma-separated list of locale directories');
      }
      flags.locales = list;
    } else {
      throw new Error(`setup-translation-packs: unknown argument '${arg}'`);
    }
  }
  return flags;
}

/** @param {number} bytes */
export function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * @param {string[]} wantedIds including the engine
 * @param {string[]} installed
 */
export function missingPackIds(wantedIds, installed) {
  const have = new Set(installed);
  return wantedIds.filter((id) => !have.has(id));
}

async function main() {
  const flags = parseSetupArgs(process.argv.slice(2));
  const packIds = packIdsForLocales(flags.locales);
  const wanted = [ENGINE_PACK_ID, ...packIds];
  const packDir = resolvePackDir();

  if (flags.check) {
    const missing = missingPackIds(wanted, installedPackIds(packDir, wanted));
    if (missing.length === 0) {
      console.log(`translation packs: all ${wanted.length} present in ${packDir}`);
      return 0;
    }
    console.error(`translation packs: missing ${missing.join(', ')} in ${packDir}`);
    console.error('Run: pnpm run setup:translation-packs');
    return 1;
  }

  if (!hasZstdSupport()) {
    console.error(
      'translation packs need Node 22.15+ (zlib zstd support). Upgrade Node, then re-run.',
    );
    return 1;
  }

  console.log(`translation packs: ${packDir}`);
  const lib = loadRuntimeLib(await buildRuntimeBundle());
  const manager = createPackManager(lib, packDir);
  const manifest = new Map(
    [lib.TRANSLATION_ENGINE, ...lib.TRANSLATION_MODEL_PACKS].map((p) => [p.id, p]),
  );
  const result = await ensurePacks(manager, packIds, {
    onStatus: ({ id, state }) => {
      if (state === 'downloading') {
        const size = manifest.get(id)?.assets.reduce((sum, a) => sum + a.size, 0) ?? 0;
        console.log(`  ${id}: downloading (${formatBytes(size)})`);
      } else if (state === 'downloaded') {
        console.log(`  ${id}: installed`);
      }
    },
  });
  console.log(
    `translation packs ready: ${result.ready} already verified, ${result.downloaded} downloaded`,
  );
  return 0;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().then(
    (code) => process.exit(code),
    (err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    },
  );
}
