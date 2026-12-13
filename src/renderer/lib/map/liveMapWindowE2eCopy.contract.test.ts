/**
 * Live-map E2E locators must use English catalog copy (or an explicit fixture name).
 * A removed pop-out control like "Return to main window" is neither, so this fails
 * when the spec is not updated with the window chrome.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

import en from '@/renderer/locales/en/translation.json';

const SPEC_PATH = join(__dirname, '../../../../e2e/live-map-window.spec.ts');

/** Radio fixture contact, packet kind, and interpolated count labels. */
const FIXTURE_ALLOWLIST = new Set(['Zulu', 'ADVERT', '1 packet']);

function collectEnglishLeaves(value: unknown, out: Set<string>): void {
  if (typeof value === 'string') {
    out.add(value);
    const filled = value.replaceAll('{{protocol}}', 'MeshCore').replaceAll('{{count}}', '1');
    if (filled !== value) out.add(filled);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectEnglishLeaves(item, out);
    return;
  }
  if (value && typeof value === 'object') {
    for (const nested of Object.values(value as Record<string, unknown>)) {
      collectEnglishLeaves(nested, out);
    }
  }
}

function extractLocatorLiterals(source: string): string[] {
  const found: string[] = [];
  const patterns = [
    /getByRole\([^)]*?name:\s*'((?:\\'|[^'])*)'/g,
    /getByRole\([^)]*?name:\s*"((?:\\"|[^"])*)"/g,
    /getByText\(\s*'((?:\\'|[^'])*)'/g,
    /getByText\(\s*"((?:\\"|[^"])*)"/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      found.push(match[1].replace(/\\'/g, "'").replace(/\\"/g, '"'));
    }
  }
  return [...new Set(found)];
}

describe('live-map E2E copy contract', () => {
  it('uses English catalog strings for getByRole / getByText locators', () => {
    const spec = readFileSync(SPEC_PATH, 'utf-8');
    const english = new Set<string>();
    collectEnglishLeaves(en, english);

    const locators = extractLocatorLiterals(spec);
    expect(locators.length).toBeGreaterThan(0);

    const unknown = locators.filter((text) => !english.has(text) && !FIXTURE_ALLOWLIST.has(text));
    expect(unknown, `not in English catalog or fixture allowlist: ${unknown.join(', ')}`).toEqual(
      [],
    );
  });
});
