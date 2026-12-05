/**
 * Source contract: NodeList must not mount the full row list while virtualizing.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const SOURCE = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'NodeListPanel.tsx'),
  'utf-8',
);

describe('NodeListPanel virtualize no full-list fallback', () => {
  it('uses virtual rows only when shouldVirtualizeNodeRows is true', () => {
    expect(SOURCE).toContain(
      'Never fall back to mounting the full list while virtualizing (would hang on large meshes).',
    );
    expect(SOURCE).toMatch(
      /const rowsForRender = shouldVirtualizeNodeRows\s*\?\s*virtualNodeRows\s*:/,
    );
    expect(SOURCE).not.toMatch(
      /shouldVirtualizeNodeRows && virtualNodeRows\.length > 0\s*\?\s*virtualNodeRows/,
    );
  });
});
