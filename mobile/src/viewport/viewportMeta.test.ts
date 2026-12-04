/**
 * The page viewport. iOS WKWebView zooms the whole page when a text field under 16 px takes focus
 * (seen on the iPhone 17 simulator: the launcher search pushed the right edge off screen), and lets
 * the user pinch-zoom the app chrome. The desktop app has no page zoom (Electron's visual zoom is
 * off by default) and neither does the Android WebView, so the scale is fixed at 1 on every target.
 * Text size stays adjustable through App > Appearance > Text size.
 */
import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

const INDEX = path.resolve(import.meta.dirname, '../index.html');

function viewportContent(): Map<string, string> {
  const html = fs.readFileSync(INDEX, 'utf8');
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const metas = doc.querySelectorAll('meta[name="viewport"]');
  expect(metas).toHaveLength(1);
  const content = metas[0].getAttribute('content') ?? '';
  return new Map(
    content.split(',').map((part) => {
      const [key, value = ''] = part.split('=').map((s) => s.trim());
      return [key, value];
    }),
  );
}

describe('viewport meta', () => {
  it('fixes the page scale at 1 so focusing a field does not zoom the page', () => {
    const v = viewportContent();
    expect(v.get('initial-scale')).toBe('1.0');
    expect(v.get('maximum-scale')).toBe('1.0');
  });

  it('keeps edge-to-edge layout and keyboard resizing', () => {
    const v = viewportContent();
    expect(v.get('width')).toBe('device-width');
    expect(v.get('viewport-fit')).toBe('cover');
    expect(v.get('interactive-widget')).toBe('resizes-content');
  });
});
