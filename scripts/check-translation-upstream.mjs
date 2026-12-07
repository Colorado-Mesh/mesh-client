#!/usr/bin/env node
/**
 * Read-only watch for newer Mozilla Firefox Translations (Bergamot) models and engine.
 *
 * `src/main/translation/translationManifest.ts` pins every model pack and the WASM engine by
 * sha256. Mozilla publishes new versions to Remote Settings (collections `translations-models-v2`
 * and `translations-wasm-v2`) without any package-manager signal, so nothing else tells us when a
 * pin falls behind. This script compares each pin with the newest STABLE record set (pre-release
 * versions such as `3.0a1` are ignored) and prints a drift report.
 *
 * Comparison is per version set, not per file: a model version is only a candidate when it
 * publishes a complete set (model + lex + vocab, or model + lex + srcvocab + trgvocab), because a
 * new version may change the vocab layout (en-ko 3.1 does).
 *
 * It never writes files. `--emit-manifest` prints candidate TypeScript entries for drifted
 * packs so a maintainer can review, test, and paste them into the manifest.
 *
 * Usage:
 *   node scripts/check-translation-upstream.mjs
 *   node scripts/check-translation-upstream.mjs --emit-manifest
 *   node scripts/check-translation-upstream.mjs --fail-on-drift   (exit 10 on drift; used by update.sh)
 *
 * Exit codes: 0 always, except 10 with --fail-on-drift when at least one pin is behind. Offline or
 * unreadable responses are reported as inconclusive and never fail.
 */
import { pathToFileURL } from 'node:url';

import { buildRuntimeBundle, loadRuntimeLib } from './lib/bergamot-runtime.mjs';

export const DRIFT_EXIT_CODE = 10;

const REMOTE_SETTINGS_COLLECTIONS =
  'https://firefox.settings.services.mozilla.com/v1/buckets/main/collections';
const ATTACHMENT_CDN = 'https://firefox-settings-attachments.cdn.mozilla.net/';
const FETCH_TIMEOUT_MS = 15_000;
/** Upper bound on `Next-Page` hops per collection; exceeding it is an error, not a truncation. */
const MAX_COLLECTION_PAGES = 20;
const ENGINE_RECORD_NAME = 'bergamot-translator';

/** Pinned manifest file name -> Remote Settings `fileType`. */
const FILE_TYPE_BY_FILE = Object.freeze({
  'model.bin': 'model',
  'lex.bin': 'lex',
  'vocab.spm': 'vocab',
  'srcvocab.spm': 'srcvocab',
  'trgvocab.spm': 'trgvocab',
});
const FILE_BY_FILE_TYPE = Object.freeze(
  Object.fromEntries(Object.entries(FILE_TYPE_BY_FILE).map(([file, type]) => [type, file])),
);

// ── Pure helpers (unit-tested) ────────────────────────────────────────────────

/** @param {string} version e.g. "3.1"; false for pre-releases such as "3.0a1". */
export function isStableVersion(version) {
  // Split instead of a nested-quantifier regex (eslint security/detect-unsafe-regex).
  return version.split('.').every((part) => /^\d+$/.test(part));
}

/**
 * Numeric dotted-version compare (not lexicographic: "3.10" > "3.9").
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareVersions(a, b) {
  const pa = a.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Remote Settings names Simplified Chinese `zh-Hans`; our manifest and locale dir say `zh`. */
export function remoteLanguage(code) {
  return code === 'zh' ? 'zh-Hans' : code;
}

/**
 * Index model records as `"src>tgt"` -> version -> fileType -> records.
 * @param {Array<Record<string, any>>} records
 */
export function indexModelRecords(records) {
  /** @type {Map<string, Map<string, Map<string, any[]>>>} */
  const index = new Map();
  for (const record of records) {
    if (!record?.attachment?.hash || !record.version || !record.fileType) continue;
    const pair = `${record.sourceLanguage}>${record.targetLanguage}`;
    if (!index.has(pair)) index.set(pair, new Map());
    const versions = index.get(pair);
    if (!versions.has(record.version)) versions.set(record.version, new Map());
    const types = versions.get(record.version);
    if (!types.has(record.fileType)) types.set(record.fileType, []);
    types.get(record.fileType).push(record);
  }
  return index;
}

/** A usable model set: model + lex + (shared vocab | separate src/trg vocab). */
function isCompleteSet(types) {
  return (
    types.has('model') &&
    types.has('lex') &&
    (types.has('vocab') || (types.has('srcvocab') && types.has('trgvocab')))
  );
}

function hasHash(records, hash) {
  return (records ?? []).some((r) => r.attachment.hash === hash);
}

/**
 * @typedef {'current' | 'newer' | 'changed' | 'unknown-pinned' | 'missing'} DriftStatus
 * @typedef {{
 *   id: string,
 *   status: DriftStatus,
 *   pinnedVersion: string | null,
 *   latestVersion: string | null,
 *   detail: string,
 * }} PackDrift
 */

/**
 * @param {{ id: string, source?: string, target?: string, assets: Array<{ file: string, sha256: string }> }} pack
 * @param {ReturnType<typeof indexModelRecords>} index
 * @returns {PackDrift}
 */
export function evaluateModelPack(pack, index) {
  const pair = `${remoteLanguage(pack.source ?? '')}>${remoteLanguage(pack.target ?? '')}`;
  const versions = index.get(pair);
  const completeStable = versions
    ? [...versions.keys()]
        .filter((v) => isStableVersion(v) && isCompleteSet(versions.get(v)))
        .sort(compareVersions)
    : [];
  if (!versions || completeStable.length === 0) {
    return {
      id: pack.id,
      status: 'missing',
      pinnedVersion: null,
      latestVersion: null,
      detail: `no complete stable record set for ${pair} in Remote Settings`,
    };
  }
  const latestVersion = completeStable[completeStable.length - 1];
  const pinnedModel = pack.assets.find((a) => a.file === 'model.bin');
  const pinnedVersion =
    [...versions.keys()].find((v) => hasHash(versions.get(v).get('model'), pinnedModel?.sha256)) ??
    null;
  if (pinnedVersion === null) {
    return {
      id: pack.id,
      status: 'unknown-pinned',
      pinnedVersion,
      latestVersion,
      detail: `pinned model.bin hash is not published in Remote Settings (latest stable ${latestVersion})`,
    };
  }
  if (compareVersions(pinnedVersion, latestVersion) < 0) {
    const pinnedTypes = [...versions.get(pinnedVersion).keys()].sort();
    const latestTypes = [...versions.get(latestVersion).keys()].sort();
    const layout =
      pinnedTypes.join() === latestTypes.join()
        ? ''
        : `; file layout changes (${pinnedTypes.join('+')} -> ${latestTypes.join('+')})`;
    return {
      id: pack.id,
      status: 'newer',
      pinnedVersion,
      latestVersion,
      detail: `${pinnedVersion} -> ${latestVersion}${layout}`,
    };
  }
  const changedFiles = pack.assets
    .filter((a) => FILE_TYPE_BY_FILE[a.file])
    .filter((a) => !hasHash(versions.get(pinnedVersion).get(FILE_TYPE_BY_FILE[a.file]), a.sha256))
    .map((a) => a.file);
  if (changedFiles.length > 0) {
    return {
      id: pack.id,
      status: 'changed',
      pinnedVersion,
      latestVersion,
      detail: `${pinnedVersion} re-published in place (${changedFiles.join(', ')} differ)`,
    };
  }
  return {
    id: pack.id,
    status: 'current',
    pinnedVersion,
    latestVersion,
    detail: `${pinnedVersion} is the newest stable`,
  };
}

/**
 * @param {{ id: string, assets: Array<{ file: string, sha256: string }> }} engine
 * @param {Array<Record<string, any>>} wasmRecords
 * @returns {PackDrift}
 */
export function evaluateEngine(engine, wasmRecords) {
  const records = wasmRecords.filter((r) => r?.name === ENGINE_RECORD_NAME && r.attachment?.hash);
  const stable = records.filter((r) => isStableVersion(r.version));
  if (stable.length === 0) {
    return {
      id: engine.id,
      status: 'missing',
      pinnedVersion: null,
      latestVersion: null,
      detail: `no stable ${ENGINE_RECORD_NAME} record in Remote Settings`,
    };
  }
  const latest = stable.reduce((a, b) => (compareVersions(b.version, a.version) > 0 ? b : a));
  const pinnedWasm = engine.assets.find((a) => a.file === 'engine.wasm');
  const pinned = records.find((r) => r.attachment.hash === pinnedWasm?.sha256);
  if (!pinned) {
    return {
      id: engine.id,
      status: 'unknown-pinned',
      pinnedVersion: null,
      latestVersion: latest.version,
      detail: `pinned engine.wasm hash is not published in Remote Settings (latest stable ${latest.version})`,
    };
  }
  if (compareVersions(pinned.version, latest.version) < 0) {
    return {
      id: engine.id,
      status: 'newer',
      pinnedVersion: pinned.version,
      latestVersion: latest.version,
      detail: `${pinned.version} -> ${latest.version}`,
    };
  }
  return {
    id: engine.id,
    status: 'current',
    pinnedVersion: pinned.version,
    latestVersion: latest.version,
    detail: `${pinned.version} is the newest stable`,
  };
}

/**
 * @param {{ engine: any, packs: any[] }} manifest
 * @param {{ modelRecords: any[], wasmRecords: any[] }} remote
 * @returns {PackDrift[]} engine first, then packs in manifest order
 */
export function evaluateUpstream(manifest, remote) {
  const index = indexModelRecords(remote.modelRecords);
  return [
    evaluateEngine(manifest.engine, remote.wasmRecords),
    ...manifest.packs.map((pack) => evaluateModelPack(pack, index)),
  ];
}

/** True when any pin is behind, re-published, unknown, or missing upstream. */
export function hasDrift(results) {
  return results.some((r) => r.status !== 'current');
}

/** @param {PackDrift[]} results */
export function formatReport(results) {
  const drifted = results.filter((r) => r.status !== 'current');
  if (drifted.length === 0) {
    return [`Translation pins: all ${results.length} entries are the newest stable upstream.`];
  }
  const width = Math.max(...drifted.map((r) => r.id.length));
  return [
    `Translation pins: ${drifted.length} of ${results.length} entries differ from Mozilla Remote Settings:`,
    ...drifted.map((r) => `  ${r.id.padEnd(width)}  ${r.status.padEnd(14)}  ${r.detail}`),
    '  Review with: pnpm run check:translation-upstream -- --emit-manifest',
  ];
}

function tsString(value) {
  return `'${String(value).replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
}

function assetBlock(file, record, indent) {
  const pad = ' '.repeat(indent);
  return [
    `${pad}{`,
    `${pad}  file: ${tsString(file)},`,
    `${pad}  url: ${tsString(ATTACHMENT_CDN + record.attachment.location)},`,
    `${pad}  size: ${record.attachment.size},`,
    `${pad}  sha256: ${tsString(record.attachment.hash)},`,
    ...(record.decompressedSize !== undefined
      ? [`${pad}  decodedSize: ${record.decompressedSize},`]
      : []),
    ...(record.decompressedHash
      ? [`${pad}  decodedSha256: ${tsString(record.decompressedHash)},`]
      : []),
    `${pad}},`,
  ];
}

/**
 * Candidate TypeScript for drifted entries. Never applied automatically.
 *
 * @param {{ engine: any, packs: any[] }} manifest
 * @param {{ modelRecords: any[], wasmRecords: any[] }} remote
 * @param {PackDrift[]} results
 * @returns {string}
 */
export function emitCandidateManifest(manifest, remote, results) {
  const index = indexModelRecords(remote.modelRecords);
  const lines = [
    '// Candidate translationManifest.ts entries from Mozilla Remote Settings.',
    '// Review, download-test with `pnpm run setup:translation-packs`, then paste. Not applied automatically.',
  ];
  for (const result of results) {
    if (result.status !== 'newer' && result.status !== 'changed') continue;
    if (result.id === manifest.engine.id) {
      const latest = remote.wasmRecords
        .filter((r) => r?.name === ENGINE_RECORD_NAME && r.version === result.latestVersion)
        .at(0);
      if (!latest) continue;
      lines.push('', `// engine ${result.pinnedVersion} -> ${result.latestVersion}`);
      lines.push(...assetBlock('engine.wasm', latest, 0));
      continue;
    }
    const pack = manifest.packs.find((p) => p.id === result.id);
    const types = index
      .get(`${remoteLanguage(pack.source)}>${remoteLanguage(pack.target)}`)
      ?.get(result.latestVersion);
    if (!types) continue;
    lines.push('', `// ${result.id}: ${result.detail}`);
    lines.push('  {', `    id: ${tsString(pack.id)},`);
    lines.push(`    source: ${tsString(pack.source)},`, `    target: ${tsString(pack.target)},`);
    if (pack.precision) lines.push(`    precision: ${tsString(pack.precision)},`);
    lines.push(`    license: ${tsString(pack.license)},`, '    assets: [');
    for (const fileType of ['model', 'lex', 'vocab', 'srcvocab', 'trgvocab']) {
      const candidates = types.get(fileType);
      if (!candidates) continue;
      if (candidates.length > 1) {
        lines.push(
          `      // ${FILE_BY_FILE_TYPE[fileType]}: ${candidates.length} candidates — verify architecture`,
        );
      }
      lines.push(...assetBlock(FILE_BY_FILE_TYPE[fileType], candidates[0], 6));
    }
    lines.push('    ],', '  },');
  }
  return lines.join('\n');
}

// ── Network + CLI ─────────────────────────────────────────────────────────────

/**
 * Fetch every record of a Remote Settings collection (follows `Next-Page`).
 * @param {string} collection
 * @param {typeof fetch} fetchImpl
 */
export async function fetchCollectionRecords(collection, fetchImpl = fetch) {
  const records = [];
  let url = `${REMOTE_SETTINGS_COLLECTIONS}/${collection}/records`;
  for (let page = 0; url && page < MAX_COLLECTION_PAGES; page++) {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`${collection}: HTTP ${res.status}`);
    const body = await res.json();
    if (!Array.isArray(body?.data)) throw new Error(`${collection}: unexpected response shape`);
    records.push(...body.data);
    url = res.headers?.get?.('Next-Page') || '';
  }
  // A partial record set would make packs look "newest" when a newer version sits on a later
  // page, so fail (the caller reports the check as inconclusive) instead of returning it.
  if (url) {
    throw new Error(
      `${collection}: more than ${MAX_COLLECTION_PAGES} pages, record set incomplete`,
    );
  }
  return records;
}

/**
 * @param {{
 *   argv?: string[],
 *   manifest: { engine: any, packs: any[] },
 *   fetchImpl?: typeof fetch,
 *   log?: (line: string) => void,
 * }} opts
 * @returns {Promise<number>} exit code
 */
export async function runUpstreamCheck({
  argv = [],
  manifest,
  fetchImpl = fetch,
  log = console.log,
}) {
  let remote;
  try {
    const [modelRecords, wasmRecords] = await Promise.all([
      fetchCollectionRecords('translations-models-v2', fetchImpl),
      fetchCollectionRecords('translations-wasm-v2', fetchImpl),
    ]);
    remote = { modelRecords, wasmRecords };
  } catch (err) {
    log(
      `Translation pins: could not reach Mozilla Remote Settings (${err instanceof Error ? err.message : String(err)}) — inconclusive.`,
    );
    return 0;
  }
  const results = evaluateUpstream(manifest, remote);
  for (const line of formatReport(results)) log(line);
  if (argv.includes('--emit-manifest')) {
    log('');
    log(emitCandidateManifest(manifest, remote, results));
  }
  return argv.includes('--fail-on-drift') && hasDrift(results) ? DRIFT_EXIT_CODE : 0;
}

/** Load the pinned manifest from the TypeScript source via the shared esbuild runtime bundle. */
async function loadPinnedManifest() {
  const lib = loadRuntimeLib(await buildRuntimeBundle());
  return { engine: lib.TRANSLATION_ENGINE, packs: lib.TRANSLATION_MODEL_PACKS };
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  loadPinnedManifest()
    .then((manifest) => runUpstreamCheck({ argv: process.argv.slice(2), manifest }))
    .then((code) => process.exit(code))
    .catch((err) => {
      console.log(
        `Translation pins: check could not run (${err instanceof Error ? err.message : String(err)}) — inconclusive.`,
      );
      process.exit(0);
    });
}
