#!/usr/bin/env node
/**
 * Prepare and verify GitHub build-provenance attestations for released Electron
 * installers. Runs only in the protected release environment after packaging
 * smoke tests pass.
 *
 * `prepare` validates that the downloaded draft installers are the exact bytes
 * recorded by packaging-smoke and writes the expected subject manifest.
 * `verify` checks the attestation returned by actions/attest (SLSA provenance)
 * against that manifest, the release workflow, the tag ref, and the source SHA,
 * then copies the verified bundle into the upload directory.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import { isAttestedReleaseArtifactFileName } from './lib/update-manifest.mjs';
import { readSmokeArtifactDigests } from './publish-update-manifest.mjs';

export const RELEASE_REPOSITORY = 'Colorado-Mesh/mesh-client';
export const RELEASE_WORKFLOW_REF = 'Colorado-Mesh/mesh-client/.github/workflows/release.yaml';
export const SLSA_PROVENANCE_PREDICATE_TYPE = 'https://slsa.dev/provenance/v1';
export const RELEASE_ATTESTATION_BUNDLE_NAME = 'mesh-client-electron-attestation.sigstore.json';
export const SUBJECTS_MANIFEST_NAME = 'subjects.json';
const MAX_SUBJECTS_MANIFEST_BYTES = 512 * 1024;
const MAX_ATTESTATION_BUNDLE_BYTES = 4 * 1024 * 1024;
const MAX_GH_RESULT_BYTES = 8 * 1024 * 1024;
const SOURCE_SHA_RE = /^[0-9a-f]{40}$/;
const RELEASE_REF_RE = /^refs\/tags\/v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasUnsafeFilenameChar(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || code === 0x2f || code === 0x5c) return true;
  }
  return false;
}

function assertArtifactName(name) {
  if (
    typeof name !== 'string' ||
    !isAttestedReleaseArtifactFileName(name) ||
    hasUnsafeFilenameChar(name)
  ) {
    throw new Error(`Invalid update artifact name: ${JSON.stringify(name)}`);
  }
  return name;
}

function assertSha256(value, label) {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) {
    throw new Error(`${label} must be a lowercase SHA-256 hex digest`);
  }
  return value;
}

function assertSourceSha(value) {
  if (typeof value !== 'string' || !SOURCE_SHA_RE.test(value)) {
    throw new Error('source SHA must be a 40-character lowercase hex commit SHA');
  }
  return value;
}

function assertReleaseRef(value) {
  if (typeof value !== 'string' || !RELEASE_REF_RE.test(value)) {
    throw new Error('source ref must be an exact vX.Y.Z release tag ref');
  }
  return value;
}

function assertRepository(value) {
  if (value !== RELEASE_REPOSITORY) {
    throw new Error(`Unexpected GitHub repository: ${JSON.stringify(value)}`);
  }
  return value;
}

async function sha256File(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

function assertRegularFile(filePath, label) {
  let stat;
  try {
    stat = statSync(filePath);
  } catch (error) {
    throw new Error(
      `${label} is not readable: ${filePath} (${error instanceof Error ? error.message : String(error)})`,
      { cause: error },
    );
  }
  if (!stat.isFile() || !Number.isSafeInteger(stat.size) || stat.size <= 0) {
    throw new Error(`${label} has an invalid size: ${filePath}`);
  }
  return stat;
}

function readBoundedFile(filePath, maxBytes, label) {
  const fd = openSync(filePath, 'r');
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || before.size <= 0 || before.size > maxBytes) {
      throw new Error(`${label} is missing, invalid, or too large`);
    }
    const bytes = readFileSync(fd);
    if (bytes.length !== before.size) {
      throw new Error(`${label} changed while being read`);
    }
    return bytes;
  } finally {
    closeSync(fd);
  }
}

function collectSubjectFiles(filesDir) {
  let entries;
  try {
    entries = readdirSync(filesDir, { withFileTypes: true });
  } catch (error) {
    throw new Error(
      `Could not read release artifact directory ${filesDir}: ${
        error instanceof Error ? error.message : String(error)
      }`,
      { cause: error },
    );
  }
  const byName = new Map();
  for (const entry of entries) {
    const name = assertArtifactName(entry.name);
    const fullPath = path.join(filesDir, name);
    if (!entry.isFile()) {
      throw new Error(`Release artifact subject must be a regular file: ${name}`);
    }
    const stat = assertRegularFile(fullPath, 'Release artifact');
    byName.set(name, { name, path: fullPath, size: stat.size });
  }
  if (byName.size === 0) {
    throw new Error('No downloaded release installers were found');
  }
  return byName;
}

/**
 * Validate downloaded draft installers against the packaging-smoke digests and
 * write the exact subject manifest used for attestation and verification.
 */
export async function prepareReleaseSubjects({ filesDir, smokeDigestsDir, outputDir }) {
  if (typeof filesDir !== 'string' || !filesDir) throw new Error('filesDir is required');
  if (typeof outputDir !== 'string' || !outputDir) throw new Error('outputDir is required');
  const smokeDigests = readSmokeArtifactDigests(smokeDigestsDir);
  const downloaded = collectSubjectFiles(filesDir);
  if (downloaded.size !== smokeDigests.size) {
    const missing = [...smokeDigests.keys()].filter((name) => !downloaded.has(name));
    const extra = [...downloaded.keys()].filter((name) => !smokeDigests.has(name));
    throw new Error(
      `Downloaded installers do not match smoke-tested artifacts (missing: ${
        missing.join(', ') || 'none'
      }; unexpected: ${extra.join(', ') || 'none'})`,
    );
  }
  const artifacts = [];
  for (const name of [...smokeDigests.keys()].sort((a, b) => a.localeCompare(b))) {
    const expected = smokeDigests.get(name);
    const actual = downloaded.get(name);
    if (!expected || !actual) {
      throw new Error(`Smoke-tested artifact ${name} is missing from the draft download`);
    }
    if (actual.size !== expected.size) {
      throw new Error(
        `Release artifact ${name} size does not match the smoke-tested bytes (expected ${expected.size}, got ${actual.size})`,
      );
    }
    const digest = await sha256File(actual.path);
    if (digest !== expected.sha256) {
      throw new Error(`Release artifact ${name} SHA-256 does not match the smoke-tested bytes`);
    }
    artifacts.push({ name, size: expected.size, sha256: expected.sha256 });
  }
  mkdirSync(outputDir, { recursive: true });
  const manifestPath = path.join(outputDir, SUBJECTS_MANIFEST_NAME);
  writeFileSync(manifestPath, `${JSON.stringify({ schemaVersion: 1, artifacts }, null, 2)}\n`);
  return { manifestPath, artifacts };
}

export function loadSubjectsManifest(manifestPath) {
  let raw;
  try {
    raw = JSON.parse(
      readBoundedFile(manifestPath, MAX_SUBJECTS_MANIFEST_BYTES, 'Subjects manifest').toString(
        'utf8',
      ),
    );
  } catch (error) {
    throw new Error(
      `Subjects manifest is invalid: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (
    !isRecord(raw) ||
    raw.schemaVersion !== 1 ||
    !Array.isArray(raw.artifacts) ||
    raw.artifacts.length === 0
  ) {
    throw new Error('Subjects manifest has an invalid schema');
  }
  const seen = new Set();
  const artifacts = [];
  for (const entry of raw.artifacts) {
    if (!isRecord(entry)) throw new Error('Subjects manifest has a malformed artifact entry');
    const name = assertArtifactName(entry.name);
    if (seen.has(name)) throw new Error(`Subjects manifest contains duplicate artifact ${name}`);
    seen.add(name);
    const size = entry.size;
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) {
      throw new Error(`Subjects manifest has an invalid size for ${name}`);
    }
    artifacts.push({
      name,
      size,
      sha256: assertSha256(entry.sha256, `Manifest digest for ${name}`),
    });
  }
  artifacts.sort((a, b) => a.name.localeCompare(b.name));
  return artifacts;
}

export function buildElectronAttestationVerifyArgs({
  subjectFile,
  bundlePath,
  sourceSha,
  sourceRef,
  repository,
}) {
  assertRepository(repository);
  const sha = assertSourceSha(sourceSha);
  const ref = assertReleaseRef(sourceRef);
  if (typeof subjectFile !== 'string' || !subjectFile) throw new Error('subjectFile is required');
  if (typeof bundlePath !== 'string' || !bundlePath) throw new Error('bundlePath is required');
  return [
    'attestation',
    'verify',
    subjectFile,
    '--repo',
    repository,
    '--bundle',
    bundlePath,
    '--predicate-type',
    SLSA_PROVENANCE_PREDICATE_TYPE,
    '--signer-workflow',
    RELEASE_WORKFLOW_REF,
    '--source-digest',
    sha,
    '--source-ref',
    ref,
    '--deny-self-hosted-runners',
    '--format',
    'json',
  ];
}

/**
 * Validate the JSON emitted by `gh attestation verify --format json` and bind
 * every subject to the exact digest list verified before attestation.
 */
export function verifyGithubReleaseProvenance(rawResults, expectedArtifacts) {
  if (!Array.isArray(rawResults) || rawResults.length === 0) {
    throw new Error('no verified release attestation results');
  }
  if (!Array.isArray(expectedArtifacts) || expectedArtifacts.length === 0) {
    throw new Error('expected release artifacts are required');
  }
  const matching = rawResults
    .map((entry) => (isRecord(entry) ? entry.verificationResult : null))
    .map((result) => (isRecord(result) ? result.statement : null))
    .filter(
      (statement) =>
        isRecord(statement) && statement.predicateType === SLSA_PROVENANCE_PREDICATE_TYPE,
    );
  if (matching.length !== 1) {
    throw new Error('expected exactly one verified SLSA provenance statement');
  }
  const statement = matching[0];
  if (!Array.isArray(statement.subject) || statement.subject.length === 0) {
    throw new Error('release provenance statement is missing subjects');
  }
  const actual = statement.subject
    .map((subject) => {
      if (!isRecord(subject) || typeof subject.name !== 'string' || !isRecord(subject.digest)) {
        throw new Error('release provenance contains a malformed subject');
      }
      const name = assertArtifactName(subject.name);
      const sha256 = assertSha256(subject.digest.sha256, `Attestation digest for ${name}`);
      return { name, sha256 };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const expected = [...expectedArtifacts]
    .map((entry) => ({ name: entry.name, sha256: entry.sha256 }))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (actual.length !== expected.length) {
    throw new Error('release provenance subjects do not cover every verified installer');
  }
  for (let i = 0; i < expected.length; i += 1) {
    if (actual[i].name !== expected[i].name || actual[i].sha256 !== expected[i].sha256) {
      throw new Error('release provenance subjects do not match the verified installers');
    }
  }
  return actual;
}

export async function verifyReleaseProvenance({
  filesDir,
  subjectsManifestPath,
  bundlePath,
  sourceSha,
  sourceRef,
  repository,
  outputBundlePath,
  runGh,
}) {
  const expected = loadSubjectsManifest(subjectsManifestPath);
  const downloaded = collectSubjectFiles(filesDir);
  if (downloaded.size !== expected.length) {
    throw new Error('Verified installer files changed after subjects were prepared');
  }
  for (const entry of expected) {
    const actual = downloaded.get(entry.name);
    if (!actual || actual.size !== entry.size) {
      throw new Error(`Verified installer is missing or changed: ${entry.name}`);
    }
    const digest = await sha256File(actual.path);
    if (digest !== entry.sha256) {
      throw new Error(
        `Verified installer digest changed after subjects were prepared: ${entry.name}`,
      );
    }
  }
  const first = expected[0];
  const subjectFile = path.join(filesDir, first.name);
  const args = buildElectronAttestationVerifyArgs({
    subjectFile,
    bundlePath,
    sourceSha,
    sourceRef,
    repository,
  });
  const run =
    runGh ??
    ((ghArgs) =>
      spawnSync('gh', ghArgs, {
        encoding: 'utf8',
        maxBuffer: MAX_GH_RESULT_BYTES,
      }));
  const result = run(args);
  if (result.error || result.status !== 0) {
    const detail =
      result.error?.message ?? result.stderr?.trim() ?? `exit ${String(result.status)}`;
    throw new Error(`GitHub release attestation verification failed: ${detail}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(result.stdout ?? '');
  } catch {
    throw new Error('GitHub release attestation verification returned invalid JSON');
  }
  verifyGithubReleaseProvenance(parsed, expected);
  const bundleBytes = readBoundedFile(
    bundlePath,
    MAX_ATTESTATION_BUNDLE_BYTES,
    'Release attestation bundle',
  );
  if (outputBundlePath) {
    mkdirSync(path.dirname(outputBundlePath), { recursive: true });
    writeFileSync(outputBundlePath, bundleBytes);
  }
  return { subjectCount: expected.length, bundleBytes: bundleBytes.length };
}

function parseArgs(argv) {
  const command = argv[0];
  const values = {};
  for (let i = 1; i < argv.length; i += 2) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!key?.startsWith('--') || value === undefined) {
      throw new Error(`Invalid argument list near ${JSON.stringify(key)}`);
    }
    values[key.slice(2)] = value;
  }
  return { command, values };
}

async function main() {
  const { command, values } = parseArgs(process.argv.slice(2));
  if (command === 'prepare') {
    if (!values['files-dir'] || !values['smoke-digests'] || !values['output-dir']) {
      throw new Error('prepare requires --files-dir, --smoke-digests, and --output-dir');
    }
    const result = await prepareReleaseSubjects({
      filesDir: values['files-dir'],
      smokeDigestsDir: values['smoke-digests'],
      outputDir: values['output-dir'],
    });
    console.debug(
      `[release-provenance] prepared ${result.artifacts.length} smoke-verified installer subject(s)`,
    );
    return;
  }
  if (command === 'verify') {
    if (!values['files-dir'] || !values['subjects'] || !values.bundle || !values.output) {
      throw new Error('verify requires --files-dir, --subjects, --bundle, and --output');
    }
    const sourceSha = values['source-sha'] ?? process.env.GITHUB_SHA;
    const sourceRef = values['source-ref'] ?? process.env.GITHUB_REF;
    const repository = values.repository ?? process.env.GITHUB_REPOSITORY;
    const result = await verifyReleaseProvenance({
      filesDir: values['files-dir'],
      subjectsManifestPath: values.subjects,
      bundlePath: values.bundle,
      sourceSha,
      sourceRef,
      repository,
      outputBundlePath: values.output,
      runGh: (args) => spawnSync('gh', args, { encoding: 'utf8', maxBuffer: MAX_GH_RESULT_BYTES }),
    });
    console.debug(
      `[release-provenance] verified GitHub provenance for ${result.subjectCount} release installer(s)`,
    );
    return;
  }
  throw new Error('usage: release-provenance.mjs <prepare|verify> ...');
}

const entry = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (entry && import.meta.url === entry) {
  main().catch((error) => {
    console.error(`[release-provenance] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
