import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

const INDEX_HTML = readFileSync(join(__dirname, 'index.html'), 'utf-8');

function readCspContent(): string {
  const m = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i.exec(INDEX_HTML);
  expect(m).toBeTruthy();
  return m![1];
}

describe('index.html CSP', () => {
  it('connect-src does not use over-broad http://*', () => {
    const csp = readCspContent();
    expect(csp).toMatch(/connect-src/i);
    expect(csp).not.toContain('http://*');
  });

  it.each(['index.html', 'live-map.html', 'satellite-panel.html'])(
    '%s connect-src does not grant scheme-wide plain ws:',
    (file) => {
      const html = readFileSync(join(__dirname, file), 'utf-8');
      const match = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i.exec(html);
      expect(match).toBeTruthy();
      const csp = match![1];
      expect(csp).toMatch(/connect-src/i);
      expect(csp).not.toMatch(/(?:^|\s)ws:(?:\s|;)/);
      expect(csp).toContain('wss://*');
    },
  );

  it('img-src allows HTTPS link preview thumbnails', () => {
    const csp = readCspContent();
    expect(csp).toMatch(/img-src[^;]*\bhttps:/);
  });

  it('img-src allows mesh-tiles custom scheme', () => {
    const csp = readCspContent();
    expect(csp).toMatch(/img-src[^;]*\bmesh-tiles:/);
  });

  it('img-src allows mesh-weather custom scheme', () => {
    const csp = readCspContent();
    expect(csp).toMatch(/img-src[^;]*\bmesh-weather:/);
  });

  it('worker-src allows blob: workers (bundled local workers)', () => {
    const csp = readCspContent();
    expect(csp).toMatch(/worker-src[^;]*\bblob:/);
  });

  it('script-src-elem allows blob: for AudioWorklet.addModule', () => {
    const csp = readCspContent();
    expect(csp).toMatch(/script-src-elem[^;]*\bblob:/);
  });

  it('denies plugin embeds, base hijacking, and form posts', () => {
    const csp = readCspContent();
    expect(csp).toMatch(/object-src\s+'none'/);
    expect(csp).toMatch(/base-uri\s+'self'/);
    expect(csp).toMatch(/form-action\s+'none'/);
  });
});
