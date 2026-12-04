/**
 * Every `fixed` layer the desktop renderer draws has a shape mobileShell.css keeps inside the safe
 * area (status bar, Dynamic Island, the iPhone Duo's system side column, home indicator). A new
 * desktop overlay with another shape fails here, so the mobile rule is extended with it instead of
 * the layer quietly running under the system areas on phones.
 */
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const RENDERER = path.resolve(import.meta.dirname, '../../../src/renderer');
const SHELL_CSS = path.resolve(import.meta.dirname, '../mobileShell.css');

type Shape = 'overlay' | 'drawer' | 'edge' | 'centered' | 'script-positioned';

interface Layer {
  file: string;
  classes: string;
  shape: Shape | null;
}

function sourceFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.(ts|tsx)$/.test(f))
    .map((f) => path.join(dir, f));
}

/** Base (no variant prefix) Tailwind tokens of a class string. */
function baseTokens(classes: string): string[] {
  return classes.split(/\s+/).filter((t) => t && !t.includes(':'));
}

function classify(classes: string): Shape | null {
  const tokens = baseTokens(classes);
  const has = (t: string) => tokens.includes(t);
  const anchored = (side: string) => tokens.some((t) => t.startsWith(`${side}-`));
  if (has('inset-0')) return has('flex') ? 'overlay' : null;
  if (has('inset-y-0')) return has('right-0') ? 'drawer' : null;
  if (has('top-1/2') && has('left-1/2')) return 'centered';
  if (anchored('left') || anchored('top') || tokens.some((t) => t.startsWith('inset-')))
    return null;
  if (anchored('right') || anchored('bottom')) return 'edge';
  return 'script-positioned';
}

function fixedLayers(): Layer[] {
  const layers = new Map<string, Layer>();
  for (const file of sourceFiles(RENDERER)) {
    const text = fs.readFileSync(file, 'utf8');
    // Class strings in double quotes, single quotes or template literals (one pass per quote
    // style, so an apostrophe in a comment cannot shift the pairing of the others) that hold the
    // `fixed` token and another layout token.
    const strings = [
      ...text.matchAll(/"([^"\n]*)"/g),
      ...text.matchAll(/'([^'\n]*)'/g),
      ...text.matchAll(/`([^`]*)`/g),
    ].map((m) => m[1]);
    for (const classes of strings) {
      const tokens = baseTokens(classes);
      if (!tokens.includes('fixed')) continue;
      if (!tokens.some((t) => /^(inset|top|left|right|bottom|z|flex)(-|$)/.test(t))) continue;
      const rel = path.relative(RENDERER, file);
      layers.set(`${rel}\n${classes}`, { file: rel, classes, shape: classify(classes) });
    }
  }
  return [...layers.values()];
}

describe('safe-area layers', () => {
  const layers = fixedLayers();

  it('finds the renderer overlays (the scan itself works)', () => {
    const overlays = layers.filter((l) => l.shape === 'overlay');
    expect(overlays.length).toBeGreaterThanOrEqual(30);
    expect(overlays.map((l) => l.file)).toContain(
      path.join('components', 'FirstRunProtocolPicker.tsx'),
    );
    expect(layers.filter((l) => l.shape === 'drawer').map((l) => l.file)).toContain(
      path.join('components', 'LogPanel.tsx'),
    );
  });

  it('every fixed layer has a shape the mobile shell handles', () => {
    expect(layers.filter((l) => l.shape === null)).toEqual([]);
  });

  it('every height cap an overlay card uses is clamped by the shell stylesheet', () => {
    const css = fs.readFileSync(SHELL_CSS, 'utf8');
    const overlayFiles = new Set(layers.filter((l) => l.shape === 'overlay').map((l) => l.file));
    const caps = new Set<string>();
    for (const rel of overlayFiles) {
      const text = fs.readFileSync(path.join(RENDERER, rel), 'utf8');
      for (const m of text.matchAll(/(?<![\w:-])max-h-(\[[^\]\s"'`]+\]|full)/g)) caps.add(m[0]);
    }
    expect(caps.size).toBeGreaterThanOrEqual(5);
    expect([...caps].filter((cap) => !css.includes(`[class~='${cap}']`))).toEqual([]);
  });

  it('the shell stylesheet still holds a rule for each shape', () => {
    const css = fs.readFileSync(SHELL_CSS, 'utf8');
    expect(css).toContain('html[data-mesh-mobile] .fixed.inset-0.flex {');
    expect(css).toContain('html[data-mesh-mobile] .fixed.inset-0.flex > .absolute.inset-0 {');
    expect(css).toContain('html[data-mesh-mobile] .fixed.inset-y-0.right-0 {');
    expect(css).toContain(":has(> [class*='pb-[env(safe-area-inset-bottom)]'])");
    expect(css).toContain("[class*=' right-']");
    expect(css).toContain("[class*=' bottom-']");
  });
});
