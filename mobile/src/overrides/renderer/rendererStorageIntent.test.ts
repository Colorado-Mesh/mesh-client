import { describe, expect, it } from 'vitest';

import * as mobile from './rendererStorageIntent';

// The desktop module cannot be imported here: the mobile Vitest config applies the same override,
// so its import would resolve to this copy. Its answers are written out instead, read from
// src/shared/rendererStorageIntent.ts (pinned in mobile/desktop-pins.json).
const DESKTOP_ANSWERS: [string, string | null][] = [
  ['file:///app/index.html', 'file:'],
  ['mesh-client://renderer/index.html', 'mesh-client://renderer'],
  ['mesh-client://renderer:1/index.html', null],
  ['https://localhost/index.html', 'https://localhost'],
  ['http://127.0.0.1:5173/', 'http://127.0.0.1:5173'],
  ['mesh-client://other/', null],
  ['ftp://example.com/', null],
];

describe('renderer storage intent origin on mobile', () => {
  it('accepts the iOS app origin, capacitor://localhost', () => {
    expect(mobile.rendererStorageIntentOrigin('capacitor://localhost/index.html')).toBe(
      'capacitor://localhost',
    );
    expect(
      mobile.parseRendererStorageIntent(
        JSON.stringify({ id: 'i1', origin: 'capacitor://localhost', deleted: true }),
      ),
    ).toEqual({ id: 'i1', origin: 'capacitor://localhost', deleted: true });
    expect(
      mobile.parseRendererStorageDeletionState(
        JSON.stringify({ deleted: false, applied: { 'capacitor://localhost': 'i1' } }),
      ).applied,
    ).toEqual({ 'capacitor://localhost': 'i1' });
  });

  it('refuses other capacitor URLs (another host, a port, credentials)', () => {
    for (const href of [
      'capacitor://example.com/',
      'capacitor://localhost:8080/',
      'capacitor://user@localhost/',
    ]) {
      expect(() => mobile.rendererStorageIntentOrigin(href)).toThrow(TypeError);
    }
  });

  it('answers every desktop input as the desktop module does', () => {
    for (const [href, want] of DESKTOP_ANSWERS) {
      if (want === null) {
        expect(() => mobile.rendererStorageIntentOrigin(href)).toThrow(
          'Unsupported renderer storage intent origin',
        );
      } else {
        expect(mobile.rendererStorageIntentOrigin(href)).toBe(want);
      }
    }
  });
});
