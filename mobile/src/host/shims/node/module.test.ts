/**
 * Main-process loaders that `require()` a sibling source under `process.env.VITEST` (the mobile
 * bundle defines VITEST so siblings are inlined) get it from the shim's bundled registry. A desktop
 * loader that adds such a require without a registry entry stops the mobile host at startup on every
 * platform (main #1595 did this with `./meshcore-mqtt-pool`: the iOS smoke run ended in
 * "require('./meshcore-mqtt-pool') is not available in the mobile host").
 */
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { createRequire } from './module';

const MAIN = path.resolve(import.meta.dirname, '../../../../../src/main');

function siblingRequires(): { file: string; id: string }[] {
  const found: { file: string; id: string }[] = [];
  const files = fs
    .readdirSync(MAIN, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
  for (const rel of files) {
    const text = fs.readFileSync(path.join(MAIN, rel), 'utf8');
    if (!text.includes('createRequire(')) continue;
    for (const m of text.matchAll(/requireFromHere\(\s*'(\.\/[^']+)'\s*\)/g)) {
      found.push({ file: rel, id: m[1] });
    }
  }
  return found;
}

describe('node:module shim', () => {
  const requires = siblingRequires();

  it('finds the main-process sibling requires (the scan itself works)', () => {
    expect(requires.map((r) => r.id)).toEqual(
      expect.arrayContaining(['./notificationSoundPlayWav', './trayUnreadDot']),
    );
  });

  it('resolves every sibling a main-process loader requires', () => {
    const req = createRequire();
    const missing = requires.filter(({ id }) => {
      try {
        req(id);
        return false;
      } catch {
        return true;
      }
    });
    expect(missing).toEqual([]);
  });

  it('refuses a module it does not bundle', () => {
    expect(() => createRequire()('./not-bundled')).toThrow(
      "require('./not-bundled') is not available in the mobile host",
    );
  });
});
