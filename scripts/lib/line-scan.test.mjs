import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { collectLineViolations } from './line-scan.mjs';

/** @type {string[]} */
const tempDirs = [];

/**
 * @param {string} contents
 * @returns {string}
 */
function writeTempSource(contents) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-line-scan-'));
  tempDirs.push(dir);
  const file = path.join(dir, 'sample.ts');
  fs.writeFileSync(file, contents, 'utf8');
  return file;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('line-scan', () => {
  it('collects violations with file, line number, and trimmed text', () => {
    const file = writeTempSource('ok\n  bad  \nok\nbad\n');

    const violations = collectLineViolations([file], (line) =>
      line.includes('bad') ? [{ name: 'bad' }] : [],
    );

    expect(violations).toHaveLength(2);
    expect(violations[0]).toMatchObject({ lineNum: 2, line: 'bad', name: 'bad' });
    expect(violations[1]).toMatchObject({ lineNum: 4, line: 'bad', name: 'bad' });
    expect(violations[0]?.relPath).toBe(path.relative(process.cwd(), file));
  });

  it('returns no violations when the predicate never matches', () => {
    const file = writeTempSource('clean\n');
    expect(collectLineViolations([file], () => [])).toEqual([]);
  });
});
