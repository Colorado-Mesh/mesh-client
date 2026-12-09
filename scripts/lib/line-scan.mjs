/**
 * Shared per-line scan loop for the `check-*.mjs` policy gates.
 *
 * The URL-hostname and XSS gates both read a file, run a line predicate, and
 * collect violations with the same shape. Keeping one implementation stops the
 * two copies from drifting and satisfies the repo's duplication audit.
 */
import fs from 'node:fs';
import path from 'node:path';

/**
 * @typedef {{ relPath: string, lineNum: number, line: string } & Record<string, unknown>} LineViolation
 */

/**
 * Run `checkLine` over every line of `files` and collect violations.
 *
 * @param {string[]} files Absolute file paths.
 * @param {(line: string) => Array<Record<string, unknown>>} checkLine
 * @returns {LineViolation[]}
 */
export function collectLineViolations(files, checkLine) {
  /** @type {LineViolation[]} */
  const violations = [];
  for (const filePath of files) {
    const relPath = path.relative(process.cwd(), filePath);
    const lines = fs.readFileSync(filePath, 'utf8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const v of checkLine(line)) {
        violations.push({ relPath, lineNum: i + 1, line: line.trim(), ...v });
      }
    }
  }
  return violations;
}
