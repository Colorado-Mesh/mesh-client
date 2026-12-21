import { describe, expect, it } from 'vitest';

import { highlightRngitCode, rngitLanguageForPath } from './rngitHighlight';

describe('rngit syntax highlighting', () => {
  it('maps common repository file paths to highlight.js languages', () => {
    expect(rngitLanguageForPath('src/app.tsx')).toBe('typescript');
    expect(rngitLanguageForPath('src/lib.rs')).toBe('rust');
    expect(rngitLanguageForPath('README.md')).toBe('markdown');
    expect(rngitLanguageForPath('Dockerfile')).toBe('dockerfile');
    expect(rngitLanguageForPath('config.toml')).toBe('ini');
    expect(rngitLanguageForPath('LICENSE')).toBeNull();
    expect(rngitLanguageForPath('constructor')).toBeNull();
    expect(rngitLanguageForPath('notes.constructor')).toBeNull();
    expect(rngitLanguageForPath('__proto__')).toBeNull();
  });

  it('returns token spans that preserve the original source text', async () => {
    const source = 'const answer: number = 42;\nconsole.log("hello");\n';
    const tokens = await highlightRngitCode('example.ts', source);
    expect(tokens).not.toBeNull();
    expect(tokens?.map((token) => token.text).join('')).toBe(source);
    expect(tokens?.some((token) => token.className?.includes('hljs-keyword'))).toBe(true);
  });

  it('returns null for unknown extensions and oversized previews', async () => {
    await expect(highlightRngitCode('LICENSE', 'plain text')).resolves.toBeNull();
    await expect(highlightRngitCode('large.ts', 'x'.repeat(128 * 1024 + 1))).resolves.toBeNull();
  });
});
