import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { inspectPmtilesFile, PmtilesError } from './pmtiles-service';

const roots: string[] = [];

async function tempFile(name: string, bytes: Buffer): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mesh-pmtiles-'));
  roots.push(root);
  const filePath = path.join(root, name);
  await fs.writeFile(filePath, bytes);
  return filePath;
}

describe('PMTiles inspection', () => {
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
  });

  it('rejects a file without the PMTiles magic', async () => {
    const filePath = await tempFile('bad.pmtiles', Buffer.from('not a pmtiles archive'));
    await expect(inspectPmtilesFile(filePath)).rejects.toMatchObject({
      code: 'pmtiles_invalid',
    });
  });

  it('rejects an empty file', async () => {
    const filePath = await tempFile('empty.pmtiles', Buffer.alloc(0));
    await expect(inspectPmtilesFile(filePath)).rejects.toBeInstanceOf(PmtilesError);
  });

  it('rejects a missing file', async () => {
    await expect(inspectPmtilesFile('/definitely/missing/archive.pmtiles')).rejects.toMatchObject({
      code: 'io',
    });
  });
});
