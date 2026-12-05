/**
 * Source contract: Support export shape includes scaleSummary + named timings fields.
 * Packaged E2E still asserts Support memory UI; this keeps JSON keys from regressing without a 10k fixture.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../../..');

describe('debugSnapshot scaleSummary contract', () => {
  it('builds and analyzes export-time scaleSummary', () => {
    const src = readFileSync(path.join(root, 'src/renderer/lib/debugSnapshot.ts'), 'utf8');
    expect(src).toContain('buildDebugSnapshotScaleSummary');
    expect(src).toContain('scaleSummary');
    expect(src).toContain('nodesInDb');
    expect(src).toContain('megaMeshScale');
    expect(src).toContain('countNodes');
  });
});
