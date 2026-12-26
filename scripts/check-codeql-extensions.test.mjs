// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  findFileSystemReadRaces,
  findIncompleteStringEscapes,
} from './check-codeql-extensions.mjs';

describe('check-codeql-extensions filesystem race guard', () => {
  it('flags statSync then readFileSync on the same path in one function', () => {
    const source = `
import { statSync, readFileSync } from 'node:fs';
export function read(filePath) {
  const stat = statSync(filePath);
  if (!stat.isFile()) throw new Error('bad');
  return readFileSync(filePath, 'utf8');
}
`;
    expect(findFileSystemReadRaces('fixture.mjs', source)).toEqual([
      {
        line: 6,
        checkName: 'statSync',
        checkLine: 4,
        useName: 'readFileSync',
        path: 'filePath',
      },
    ]);
  });

  it('flags member calls, lstatSync/accessSync and async read/open operations', () => {
    const source = `
export async function a(filePath) {
  const stat = fs.lstatSync(filePath);
  return fs.promises.readFile(filePath, 'utf8');
}
export function b(dir) {
  fs.accessSync(dir);
  return fs.createReadStream(dir);
}
export function c(target) {
  const stat = fs.statSync(target);
  if (!stat.isFile()) throw new Error('bad');
  return fs.openSync(target, 'r');
}
`;
    expect(findFileSystemReadRaces('fixture.ts', source).map((v) => [v.useName, v.path])).toEqual([
      ['readFile', 'filePath'],
      ['createReadStream', 'dir'],
      ['openSync', 'target'],
    ]);
  });

  it('allows opening once and using fstat/read on the same descriptor', () => {
    const source = `
import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
export function read(filePath) {
  const fd = openSync(filePath, 'r');
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('bad');
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}
`;
    expect(findFileSystemReadRaces('fixture.mjs', source)).toEqual([]);
  });

  it('ignores different paths or separate function scopes', () => {
    const source = `
export function differentPaths(a, b) {
  const stat = fs.statSync(a);
  if (!stat.isFile()) throw new Error('bad');
  return fs.readFileSync(b, 'utf8');
}
export function statOnly(filePath) {
  return fs.statSync(filePath);
}
export function readOnly(filePath) {
  return fs.readFileSync(filePath, 'utf8');
}
`;
    expect(findFileSystemReadRaces('fixture.mjs', source)).toEqual([]);
  });

  it('finds top-level module calls outside functions', () => {
    const source = `
import fs from 'node:fs';
const filePath = process.argv[2];
const stat = fs.statSync(filePath);
if (!stat.isFile()) process.exit(1);
const text = fs.readFileSync(filePath, 'utf8');
`;
    expect(findFileSystemReadRaces('fixture.mjs', source)).toEqual([
      {
        line: 6,
        checkName: 'statSync',
        checkLine: 4,
        useName: 'readFileSync',
        path: 'filePath',
      },
    ]);
  });
});

describe('check-codeql-extensions incomplete string escape guard', () => {
  it('flags backslash escaping through .replace() without escaping input backslashes', () => {
    const source = `const escaped = rawPath.replace(/([\\s;])/g, '\\\\$1');`;
    expect(findIncompleteStringEscapes('fixture.ts', source)).toEqual([{ line: 1 }]);
  });

  it('flags backslash-dollar replacements split across JS string line continuations', () => {
    const source = [
      "const a = rawPath.replace(/([;])/g, '\\\\\\",
      "$1');",
      "const b = rawPath.replace(/([;])/g, '\\x5c\\",
      "\\u00241');",
    ].join('\n');
    expect(findIncompleteStringEscapes('fixture.ts', source)).toEqual([{ line: 1 }, { line: 3 }]);
  });

  it('allows escaping backslashes first or matching backslashes in the regex', () => {
    const source = `
const first = rawPath
  .replace(/\\/g, '\\\\')
  .replace(/([\\s;])/g, '\\\\$1');
const backslashClass = raw.replace(/[\\\\%_]/g, '\\\\$&');
const stripping = raw.replace(/[^a-z]/g, '');
`;
    expect(findIncompleteStringEscapes('fixture.ts', source)).toEqual([]);
  });
});
