import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  collectPolicyFiles,
  collectSourceFiles,
  isRootConfigFileName,
  isTestFileName,
  resolveRootConfigFiles,
  resolveSourceRoots,
  SOURCE_ROOT_NAMES,
} from './scan-roots.mjs';

/** @type {string[]} */
const tempDirs = [];

/**
 * @returns {string} Unique temp dir inside the OS temp root.
 */
function makeRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mesh-scan-roots-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('scan-roots', () => {
  it('classifies test and root config file names', () => {
    expect(isTestFileName('foo.test.ts')).toBe(true);
    expect(isTestFileName('foo.test.tsx')).toBe(true);
    expect(isTestFileName('foo.spec.mjs')).toBe(true);
    expect(isTestFileName('foo.ts')).toBe(false);

    expect(isRootConfigFileName('vite.config.mts')).toBe(true);
    expect(isRootConfigFileName('vitest.config.mts')).toBe(true);
    expect(isRootConfigFileName('playwright.config.ts')).toBe(true);
    expect(isRootConfigFileName('package.json')).toBe(false);
    expect(isRootConfigFileName('tsconfig.json')).toBe(false);
  });

  it('resolves only source roots that exist', () => {
    const root = makeRoot();
    fs.mkdirSync(path.join(root, 'src'));
    fs.mkdirSync(path.join(root, 'scripts'));

    const roots = resolveSourceRoots(root);

    expect(roots).toEqual([path.join(root, 'src'), path.join(root, 'scripts')]);
    expect(roots).toHaveLength(SOURCE_ROOT_NAMES.length - 1);
  });

  it('resolves root build configs and ignores manifests', () => {
    const root = makeRoot();
    fs.writeFileSync(path.join(root, 'vite.config.mts'), 'export default {};\n');
    fs.writeFileSync(path.join(root, 'playwright.config.ts'), 'export default {};\n');
    fs.writeFileSync(path.join(root, 'package.json'), '{}\n');

    expect(resolveRootConfigFiles(root).sort()).toEqual(
      [path.join(root, 'playwright.config.ts'), path.join(root, 'vite.config.mts')].sort(),
    );
  });

  it('collects source files by extension and can skip tests', () => {
    const root = makeRoot();
    fs.mkdirSync(path.join(root, 'a', 'b'), { recursive: true });
    fs.writeFileSync(path.join(root, 'a', 'one.ts'), '');
    fs.writeFileSync(path.join(root, 'a', 'one.test.ts'), '');
    fs.writeFileSync(path.join(root, 'a', 'b', 'two.tsx'), '');
    fs.writeFileSync(path.join(root, 'a', 'b', 'notes.md'), '');

    const all = collectSourceFiles([root], { extensions: ['.ts', '.tsx'] });
    expect(all.map((file) => path.basename(file)).sort()).toEqual([
      'one.test.ts',
      'one.ts',
      'two.tsx',
    ]);

    const noTests = collectSourceFiles([root], {
      extensions: ['.ts', '.tsx'],
      includeTests: false,
    });
    expect(noTests.map((file) => path.basename(file)).sort()).toEqual(['one.ts', 'two.tsx']);
  });

  it('excludes root test files when includeTests is false', () => {
    const root = makeRoot();
    fs.writeFileSync(path.join(root, 'vite.config.mts'), 'export default {};\n');
    fs.writeFileSync(path.join(root, 'vitest.harness.test.ts'), 'export {};\n');

    const withTests = collectPolicyFiles(root, {
      extensions: ['.ts', '.mts'],
      includeRootConfigs: true,
    });
    expect(withTests.map((file) => path.basename(file)).sort()).toEqual([
      'vite.config.mts',
      'vitest.harness.test.ts',
    ]);

    const noTests = collectPolicyFiles(root, {
      extensions: ['.ts', '.mts'],
      includeTests: false,
      includeRootConfigs: true,
    });
    expect(noTests.map((file) => path.basename(file))).toEqual(['vite.config.mts']);
  });

  it('skips build and dependency directories', () => {
    const root = makeRoot();
    fs.mkdirSync(path.join(root, 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(root, 'node_modules', 'pkg', 'index.ts'), '');
    fs.writeFileSync(path.join(root, 'dist', 'bundle.ts'), '');
    fs.writeFileSync(path.join(root, 'keep.ts'), '');

    const files = collectSourceFiles([root], { extensions: ['.ts'] });

    expect(files.map((file) => path.basename(file))).toEqual(['keep.ts']);
  });
});
