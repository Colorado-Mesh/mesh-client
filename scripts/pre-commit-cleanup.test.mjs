// @vitest-environment node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PRE_COMMIT = path.join(ROOT, '.githooks/pre-commit');

describe('pre-commit temp file cleanup', () => {
  const hook = fs.readFileSync(PRE_COMMIT, 'utf8');

  it('installs one EXIT trap that removes every mktemp list', () => {
    const traps = [...hook.matchAll(/^\s*trap\s+.*\bEXIT\b/gm)];
    expect(traps).toHaveLength(1);
    expect(traps[0][0]).toMatch(/trap cleanup EXIT/);

    const tempVars = [...hook.matchAll(/^\s*([A-Z_]+_LIST)=\$\(mktemp\)/gm)].map((m) => m[1]);
    expect(tempVars.length).toBeGreaterThanOrEqual(6);
    const cleanup = hook.match(/^cleanup\(\) \{([\s\S]*?)^\}/m)?.[1];
    expect(cleanup).toBeDefined();
    for (const name of tempVars) {
      expect(cleanup, name).toContain(`\${${name}:-}`);
    }
  });
});
