// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  buildElectronAttestationVerifyArgs,
  loadSubjectsManifest,
  prepareReleaseSubjects,
  RELEASE_ATTESTATION_BUNDLE_NAME,
  RELEASE_WORKFLOW_REF,
  SLSA_PROVENANCE_PREDICATE_TYPE,
  SUBJECTS_MANIFEST_NAME,
  verifyGithubReleaseProvenance,
  verifyReleaseProvenance,
} from './release-provenance.mjs';

const tempDirs = [];

function makeTempDir() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mesh-release-provenance-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function writeArtifact(root, name, bytes = `content:${name}`) {
  const filesDir = path.join(root, 'files');
  mkdirSync(filesDir, { recursive: true });
  const filePath = path.join(filesDir, name);
  writeFileSync(filePath, bytes);
  return {
    name,
    path: filePath,
    size: Buffer.byteLength(bytes),
    sha256: sha256(Buffer.from(bytes)),
  };
}

function writeSmokeDigests(root, artifacts, override = {}) {
  const smokeDir = path.join(root, 'smoke');
  mkdirSync(smokeDir, { recursive: true });
  writeFileSync(
    path.join(smokeDir, 'smoke.json'),
    JSON.stringify({
      schemaVersion: 1,
      artifacts: artifacts.map((artifact) => ({
        name: artifact.name,
        size: override.size ?? artifact.size,
        sha256: override.sha256 ?? artifact.sha256,
      })),
    }),
  );
  return smokeDir;
}

function statementFor(artifacts, predicateType = SLSA_PROVENANCE_PREDICATE_TYPE) {
  return [
    {
      verificationResult: {
        statement: {
          predicateType,
          subject: artifacts.map(({ name, sha256: digest }) => ({
            name,
            digest: { sha256: digest },
          })),
        },
      },
    },
  ];
}

describe('release provenance preparation', () => {
  it('records only installers matching the smoke-tested bytes', async () => {
    const root = makeTempDir();
    const artifacts = [
      writeArtifact(root, 'Mesh-client-Setup-1.2.3.exe'),
      writeArtifact(root, 'Mesh-client-1.2.3-arm64.dmg'),
      writeArtifact(root, 'Mesh-client-1.2.3-win-x64.zip'),
    ];
    const smokeDir = writeSmokeDigests(root, artifacts);
    const outputDir = path.join(root, 'out');

    const result = await prepareReleaseSubjects({
      filesDir: path.join(root, 'files'),
      smokeDigestsDir: smokeDir,
      outputDir,
    });

    expect(result.artifacts).toEqual(
      artifacts
        .map(({ name, size, sha256: digest }) => ({ name, size, sha256: digest }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    );
    expect(loadSubjectsManifest(path.join(outputDir, SUBJECTS_MANIFEST_NAME))).toEqual(
      result.artifacts,
    );
  });

  it('rejects digest mismatches and extra or missing installers', async () => {
    const root = makeTempDir();
    const artifact = writeArtifact(root, 'Mesh-client-Setup-1.2.3.exe');
    const filesDir = path.join(root, 'files');
    const smokeDir = writeSmokeDigests(root, [artifact], { sha256: '0'.repeat(64) });
    const outputDir = path.join(root, 'out');

    await expect(
      prepareReleaseSubjects({ filesDir, smokeDigestsDir: smokeDir, outputDir }),
    ).rejects.toThrow(/SHA-256 does not match/);

    writeArtifact(root, 'extra.deb');
    const goodSmoke = writeSmokeDigests(root, [artifact]);
    await expect(
      prepareReleaseSubjects({ filesDir, smokeDigestsDir: goodSmoke, outputDir }),
    ).rejects.toThrow(/do not match smoke-tested artifacts/);
  });

  it('rejects a release asset not present in the smoke digests', async () => {
    const root = makeTempDir();
    const artifact = writeArtifact(root, 'Mesh-client-Setup-1.2.3.exe');
    const smokeDir = writeSmokeDigests(root, [artifact]);
    rmSync(artifact.path);
    await expect(
      prepareReleaseSubjects({
        filesDir: path.join(root, 'files'),
        smokeDigestsDir: smokeDir,
        outputDir: path.join(root, 'out'),
      }),
    ).rejects.toThrow(/No downloaded release installers/);
  });
});

describe('release provenance verification', () => {
  it('builds a closed gh attestation verification command', () => {
    const args = buildElectronAttestationVerifyArgs({
      subjectFile: '/tmp/artifact.exe',
      bundlePath: '/tmp/bundle.json',
      sourceSha: 'a'.repeat(40),
      sourceRef: 'refs/tags/v1.2.3',
      repository: 'Colorado-Mesh/mesh-client',
    });
    expect(args).toEqual([
      'attestation',
      'verify',
      '/tmp/artifact.exe',
      '--repo',
      'Colorado-Mesh/mesh-client',
      '--bundle',
      '/tmp/bundle.json',
      '--predicate-type',
      SLSA_PROVENANCE_PREDICATE_TYPE,
      '--signer-workflow',
      RELEASE_WORKFLOW_REF,
      '--source-digest',
      'a'.repeat(40),
      '--source-ref',
      'refs/tags/v1.2.3',
      '--deny-self-hosted-runners',
      '--format',
      'json',
    ]);
    expect(RELEASE_ATTESTATION_BUNDLE_NAME).toBe('mesh-client-electron-attestation.sigstore.json');
  });

  it('validates subjects and rejects incomplete or altered provenance', () => {
    const artifacts = [
      { name: 'Mesh-client-Setup-1.2.3.exe', sha256: 'a'.repeat(64) },
      { name: 'Mesh-client-1.2.3-arm64.dmg', sha256: 'b'.repeat(64) },
    ];
    expect(verifyGithubReleaseProvenance(statementFor(artifacts), artifacts)).toEqual(
      [...artifacts].sort((a, b) => a.name.localeCompare(b.name)),
    );
    expect(() =>
      verifyGithubReleaseProvenance(
        statementFor(artifacts, 'https://example.test/predicate'),
        artifacts,
      ),
    ).toThrow(/SLSA provenance statement/);
    expect(() =>
      verifyGithubReleaseProvenance(statementFor(artifacts.slice(0, 1)), artifacts),
    ).toThrow(/do not cover every verified installer/);
    expect(() =>
      verifyGithubReleaseProvenance(
        statementFor([{ ...artifacts[0], sha256: 'c'.repeat(64) }, artifacts[1]]),
        artifacts,
      ),
    ).toThrow(/do not match/);
  });

  it('verifies the action bundle, binds the smoke-verified subjects, and copies the bundle', async () => {
    const root = makeTempDir();
    const artifacts = [
      writeArtifact(root, 'Mesh-client-Setup-1.2.3.exe'),
      writeArtifact(root, 'Mesh-client-1.2.3-arm64.dmg'),
    ];
    const smokeDir = writeSmokeDigests(root, artifacts);
    const outputDir = path.join(root, 'out');
    const prepared = await prepareReleaseSubjects({
      filesDir: path.join(root, 'files'),
      smokeDigestsDir: smokeDir,
      outputDir,
    });
    const bundlePath = path.join(root, 'generated.sigstore.json');
    writeFileSync(bundlePath, 'bundle-bytes');
    const outputBundlePath = path.join(outputDir, RELEASE_ATTESTATION_BUNDLE_NAME);
    const calls = [];

    const result = await verifyReleaseProvenance({
      filesDir: path.join(root, 'files'),
      subjectsManifestPath: prepared.manifestPath,
      bundlePath,
      sourceSha: 'a'.repeat(40),
      sourceRef: 'refs/tags/v1.2.3',
      repository: 'Colorado-Mesh/mesh-client',
      outputBundlePath,
      runGh: (args) => {
        calls.push(args);
        return { status: 0, stdout: JSON.stringify(statementFor(artifacts)) };
      },
    });

    expect(result.subjectCount).toBe(2);
    expect(calls).toHaveLength(1);
    expect(calls[0].some((arg) => arg.endsWith(prepared.artifacts[0].name))).toBe(true);
    expect(readFileSync(outputBundlePath, 'utf8')).toBe('bundle-bytes');
  });

  it('does not copy a bundle when gh attestation verification fails', async () => {
    const root = makeTempDir();
    const artifact = writeArtifact(root, 'Mesh-client-Setup-1.2.3.exe');
    const smokeDir = writeSmokeDigests(root, [artifact]);
    const outputDir = path.join(root, 'out');
    const prepared = await prepareReleaseSubjects({
      filesDir: path.join(root, 'files'),
      smokeDigestsDir: smokeDir,
      outputDir,
    });
    const bundlePath = path.join(root, 'generated.sigstore.json');
    writeFileSync(bundlePath, 'bundle-bytes');
    const outputBundlePath = path.join(outputDir, RELEASE_ATTESTATION_BUNDLE_NAME);

    await expect(
      verifyReleaseProvenance({
        filesDir: path.join(root, 'files'),
        subjectsManifestPath: prepared.manifestPath,
        bundlePath,
        sourceSha: 'a'.repeat(40),
        sourceRef: 'refs/tags/v1.2.3',
        repository: 'Colorado-Mesh/mesh-client',
        outputBundlePath,
        runGh: () => ({ status: 1, stderr: 'signature mismatch' }),
      }),
    ).rejects.toThrow(/signature mismatch/);
    expect(() => readFileSync(outputBundlePath)).toThrow();
  });
});
