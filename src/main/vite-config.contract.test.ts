// @vitest-environment node
import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import { build } from 'vite';
import { describe, expect, it, vi } from 'vitest';

const ROOT = join(__dirname, '../..');
const VITE_CONFIG = readFileSync(join(ROOT, 'vite.config.mts'), 'utf-8');

describe('vite build config', () => {
  it('ships a separate inert migration page with relative asset URLs', () => {
    expect(VITE_CONFIG).toMatch(/base:\s*'\.\/'/);
    expect(VITE_CONFIG).toContain("'src/renderer/migration.html'");
    expect(VITE_CONFIG).toContain("'src/renderer/index.html'");
    const page = readFileSync(join(__dirname, '../renderer/migration.html'), 'utf8');
    expect(page).not.toMatch(/<script|<iframe|<link|http-equiv/i);
    expect(page).toMatch(/<body>\s*<\/body>/);
  });

  it('declares multipage HTML entries on rolldownOptions.input', () => {
    expect(VITE_CONFIG).toMatch(
      /rolldownOptions:\s*\{[\s\S]*?input:\s*\{[\s\S]*?index\.html[\s\S]*?migration\.html[\s\S]*?live-map\.html[\s\S]*?satellite-panel\.html/,
    );
    expect(VITE_CONFIG).not.toMatch(/rollupOptions:\s*\{[\s\S]*?input:/);
  });

  it('emits index.html, migration.html, and live-map.html into dist/renderer', async () => {
    // Build what ships, so the App chunk budget (appChunkBudgetPlugin) measures the real bundle.
    // Vite keeps an existing NODE_ENV and bakes it into process.env.NODE_ENV; under Vitest that
    // is "test", which keeps development-only code in the bundle.
    vi.stubEnv('NODE_ENV', 'production');
    try {
      await build({ configFile: join(ROOT, 'vite.config.mts'), logLevel: 'error' });
    } finally {
      vi.unstubAllEnvs();
    }
    const out = join(ROOT, 'dist/renderer');
    expect(existsSync(join(out, 'index.html'))).toBe(true);
    expect(existsSync(join(out, 'migration.html'))).toBe(true);
    expect(existsSync(join(out, 'live-map.html'))).toBe(true);
    expect(existsSync(join(out, 'satellite-panel.html'))).toBe(true);

    // The 1200 kB chunkSizeWarningLimit is only advisory to vite-reporter; enforce it on
    // the emitted chunks so a vendor barrel landing in a shared chunk fails the gate
    // instead of printing a warning during a release build. `lucide-react-motion` and
    // `motion` are split out for exactly that reason — keep those chunks present too.
    // Vite/Rolldown compare `bytes > chunkSizeWarningLimit * 1000` (decimal kB), so the
    // guard must use 1000 too; a 1024 multiplier would silently allow ~28 kB extra.
    const assets = readdirSync(join(out, 'assets')).filter((file) => file.endsWith('.js'));
    const oversized = assets
      .map((file) => ({
        file,
        bytes: statSync(join(out, 'assets', file)).size,
      }))
      .filter(({ bytes }) => bytes > 1200 * 1000);
    expect(oversized, 'chunks above the 1200 kB advisory limit').toEqual([]);
    expect(assets.some((file) => file.startsWith('lucide-motion-'))).toBe(true);
    expect(assets.some((file) => file.startsWith('motion-'))).toBe(true);
  }, 120_000);

  it('disables source maps for production bundles', () => {
    expect(VITE_CONFIG).toMatch(/build:\s*\{/);
    expect(VITE_CONFIG).toMatch(/sourcemap:\s*false/);
  });

  it('sets chunk size warning limit for Electron renderer advisory threshold', () => {
    expect(VITE_CONFIG).toMatch(/chunkSizeWarningLimit:\s*1200/);
  });

  it('fails the renderer build when the App entry chunk exceeds 1000 kB', () => {
    expect(VITE_CONFIG).toMatch(/appChunkBudgetPlugin\(\)/);
  });

  it('splits vendor libs with Rolldown codeSplitting groups', () => {
    expect(VITE_CONFIG).toMatch(/rolldownOptions:\s*\{/);
    expect(VITE_CONFIG).toMatch(/codeSplitting:\s*\{/);
    expect(VITE_CONFIG).not.toMatch(/manualChunks/);
    for (const name of [
      'react',
      'motion',
      'lucide-motion',
      'recharts',
      'leaflet',
      'meshtastic',
      'meshcore',
      'meshcore-decoder',
      'esptool-js',
      'connection-runtime',
      'meshcom-runtime',
      'protocol-runtimes',
      'advert-scope',
      'trace-path',
      'default-locale',
      'protocol-runtimes-config',
      'ai-summary',
      'chat-runtime',
      'peer-network',
      'emergency',
      'mecp-codec',
      'tak-relay',
      'app-widgets',
    ]) {
      expect(VITE_CONFIG).toContain(`name: '${name}'`);
    }
    // Chunk filenames become Electron console sourceIds; protocol tokens in the name
    // mis-stamp [proto=…] when shared code (e.g. MeshCore TCP) lands in that chunk.
    expect(VITE_CONFIG).toMatch(/must not contain a protocol token/);
  });

  it('uses import.meta.dirname for native ESM configLoader compatibility', () => {
    expect(VITE_CONFIG).not.toMatch(/__dirname/);
    expect(VITE_CONFIG).toMatch(/import\.meta\.dirname/);
  });

  it('uses the Tailwind Vite plugin instead of a global PostCSS pipeline', () => {
    expect(VITE_CONFIG).toMatch(/from '@tailwindcss\/vite'/);
    expect(VITE_CONFIG).toMatch(/tailwindcss\(\)/);
    expect(VITE_CONFIG).not.toMatch(/css:\s*\{/);
    expect(VITE_CONFIG).not.toMatch(/postcss/);
  });
});
