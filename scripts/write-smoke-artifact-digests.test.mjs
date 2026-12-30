// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { writeSmokeArtifactDigests } from './write-smoke-artifact-digests.mjs';

const VERSION = '6.17.2';

describe('writeSmokeArtifactDigests', () => {
  let tempDir;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(os.tmpdir(), 'mesh-smoke-digests-test-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('hashes only matching update artifacts and ignores metadata/blockmaps', async () => {
    const root = path.join(tempDir, 'release');
    const nested = path.join(root, 'nested');
    mkdirSync(nested, { recursive: true });
    const names = [
      `Mesh-client-Setup-${VERSION}.exe`,
      `Mesh-client-${VERSION}-mac.zip`,
      `Mesh-client-${VERSION}-linux-x64.zip`,
      `Mesh-client-${VERSION}-win-x64.zip`,
      `Mesh-client-${VERSION}-win-arm64.zip`,
      path.join('nested', `Mesh-client-${VERSION}.AppImage`),
    ];
    const files = names.map((name) => {
      const bytes = Buffer.from(`artifact-${path.basename(name)}`);
      writeFileSync(path.join(root, name), bytes);
      return { name: path.basename(name), bytes };
    });
    writeFileSync(path.join(root, `Mesh-client-Setup-${VERSION}.exe.blockmap`), 'blockmap');
    writeFileSync(path.join(root, 'latest.yml'), 'version: 6.17.2');
    writeFileSync(path.join(root, `org.coloradomesh.MeshClient-${VERSION}.flatpak`), 'flatpak');
    writeFileSync(path.join(root, `unrelated-${VERSION}.zip`), 'other-zip');

    const outPath = path.join(tempDir, 'out', 'digests.json');
    const payload = await writeSmokeArtifactDigests({ rootDir: root, outPath, version: VERSION });
    const saved = JSON.parse(readFileSync(outPath, 'utf8'));
    expect(saved).toEqual(payload);
    expect(payload.schemaVersion).toBe(1);
    expect(payload.artifacts.map((entry) => entry.name)).toEqual(
      names.map((name) => path.basename(name)).sort((a, b) => a.localeCompare(b)),
    );
    const byName = new Map(files.map((file) => [file.name, file.bytes]));
    for (const artifact of payload.artifacts) {
      const bytes = byName.get(artifact.name);
      expect(bytes).toBeDefined();
      expect(artifact.size).toBe(bytes.length);
      expect(artifact.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    }
  });

  it('fails on missing artifacts, mismatched versions, and conflicting duplicates', async () => {
    const emptyRoot = path.join(tempDir, 'empty');
    mkdirSync(emptyRoot);
    await expect(
      writeSmokeArtifactDigests({
        rootDir: emptyRoot,
        outPath: path.join(tempDir, 'empty.json'),
        version: VERSION,
      }),
    ).rejects.toThrow(/No update artifacts/);

    const versionRoot = path.join(tempDir, 'version');
    mkdirSync(versionRoot);
    writeFileSync(path.join(versionRoot, 'Mesh-client-6.17.3.dmg'), 'other');
    await expect(
      writeSmokeArtifactDigests({
        rootDir: versionRoot,
        outPath: path.join(tempDir, 'version.json'),
        version: VERSION,
      }),
    ).rejects.toThrow(/another version/);

    const dupRoot = path.join(tempDir, 'dup');
    mkdirSync(path.join(dupRoot, 'one'), { recursive: true });
    mkdirSync(path.join(dupRoot, 'two'), { recursive: true });
    writeFileSync(path.join(dupRoot, 'one', `Mesh-client-${VERSION}.dmg`), 'same');
    writeFileSync(path.join(dupRoot, 'two', `Mesh-client-${VERSION}.dmg`), 'diff');
    await expect(
      writeSmokeArtifactDigests({
        rootDir: dupRoot,
        outPath: path.join(tempDir, 'dup.json'),
        version: VERSION,
      }),
    ).rejects.toThrow(/Conflicting duplicate/);
  });
});
