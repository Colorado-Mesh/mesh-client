import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';

import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { collectSourcePolicyViolations, matchSimpleGlob } from './sourcePolicy';
import type { SourcePolicyRule } from './sourcePolicyRules';
import { SOURCE_POLICY_RULES } from './sourcePolicyRules';

function collectRuntimeModuleSpecifiers(source: string, fileName = 'fixture.ts'): string[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const specs: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      if (!clause) {
        specs.push(node.moduleSpecifier.text);
      } else if (clause.phaseModifier !== ts.SyntaxKind.TypeKeyword) {
        const hasRuntimeDefault = Boolean(clause.name);
        const bindings = clause.namedBindings;
        const hasRuntimeNamed =
          bindings != null &&
          (ts.isNamespaceImport(bindings) || bindings.elements.some((el) => !el.isTypeOnly));
        if (hasRuntimeDefault || hasRuntimeNamed) {
          specs.push(node.moduleSpecifier.text);
        }
      }
      return;
    }
    if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      if (!node.isTypeOnly) {
        const clause = node.exportClause;
        const hasRuntimeExport =
          !clause || ts.isNamespaceExport(clause) || clause.elements.some((el) => !el.isTypeOnly);
        if (hasRuntimeExport) {
          specs.push(node.moduleSpecifier.text);
        }
      }
      return;
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1 &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      specs.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return specs;
}

describe('matchSimpleGlob', () => {
  it('matches ** and brace extensions', () => {
    expect(matchSimpleGlob('src/renderer/foo.test.tsx', 'src/renderer/**/*.test.tsx')).toBe(true);
    expect(matchSimpleGlob('src/main/chatExportFormat.ts', 'src/main/chatExportFormat.ts')).toBe(
      true,
    );
    expect(matchSimpleGlob('src/a/b.ts', 'src/**/*.{ts,tsx}')).toBe(true);
    expect(matchSimpleGlob('src/a/b.tsx', 'src/**/*.{ts,tsx}')).toBe(true);
    expect(matchSimpleGlob('src/a/b.js', 'src/**/*.{ts,tsx}')).toBe(false);
  });
});

describe('collectSourcePolicyViolations (fixtures)', () => {
  it('reports forbid, honors line suppress, and require suppress', () => {
    const root = mkdtempSync(join(tmpdir(), 'source-policy-'));
    try {
      const dir = join(root, 'src', 'fixture');
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'bad.ts'),
        [
          'const x = FORBIDDEN_CALL();',
          'const y = FORBIDDEN_CALL(); // source-policy-ok demo-forbid intentional',
          '',
        ].join('\n'),
        'utf-8',
      );
      writeFileSync(join(dir, 'missing.ts'), 'export const ok = 1;\n', 'utf-8');
      writeFileSync(
        join(dir, 'missing-ok.ts'),
        '// source-policy-ok demo-require documented skip\nexport const ok = 1;\n',
        'utf-8',
      );

      const rules: SourcePolicyRule[] = [
        {
          id: 'demo-forbid',
          include: ['src/fixture/bad.ts'],
          forbid: /FORBIDDEN_CALL\s*\(/,
          message: 'no forbidden call',
        },
        {
          id: 'demo-require',
          include: ['src/fixture/missing.ts', 'src/fixture/missing-ok.ts'],
          require: /REQUIRED_TOKEN/,
          message: 'must have token',
        },
      ];

      const violations = collectSourcePolicyViolations({ root, rules });
      expect(violations).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ruleId: 'demo-forbid',
            file: 'src/fixture/bad.ts',
            line: 1,
          }),
          expect.objectContaining({
            ruleId: 'demo-require',
            file: 'src/fixture/missing.ts',
          }),
        ]),
      );
      expect(violations.some((v) => v.file === 'src/fixture/missing-ok.ts')).toBe(false);
      expect(
        violations.filter((v) => v.ruleId === 'demo-forbid' && v.file === 'src/fixture/bad.ts'),
      ).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('applies when+require only when when matches', () => {
    const root = mkdtempSync(join(tmpdir(), 'source-policy-when-'));
    try {
      const dir = join(root, 'src', 'fixture');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'with-axe.tsx'), 'await axe(container);\n', 'utf-8');
      writeFileSync(join(dir, 'no-axe.tsx'), 'export const x = 1;\n', 'utf-8');

      const rules: SourcePolicyRule[] = [
        {
          id: 'demo-axe',
          include: ['src/fixture/*.tsx'],
          when: /\baxe\s*\(/,
          require: /hydrateAxeThemeColors/,
          message: 'hydrate required',
        },
      ];

      const violations = collectSourcePolicyViolations({ root, rules });
      expect(violations).toEqual([
        expect.objectContaining({ ruleId: 'demo-axe', file: 'src/fixture/with-axe.tsx' }),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('advances past zero-length forbid matches even when suppressed', () => {
    const root = mkdtempSync(join(tmpdir(), 'source-policy-zerolen-'));
    try {
      const dir = join(root, 'src', 'fixture');
      mkdirSync(dir, { recursive: true });
      // Zero-width lookbehind-style /(?=a)/g matches empty string before each 'a'.
      writeFileSync(
        join(dir, 'zero.ts'),
        ['a // source-policy-ok demo-zerolen intentional', 'a', ''].join('\n'),
        'utf-8',
      );

      const rules: SourcePolicyRule[] = [
        {
          id: 'demo-zerolen',
          include: ['src/fixture/zero.ts'],
          forbid: /(?=a)/g,
          message: 'zero-length forbid',
        },
      ];

      const violations = collectSourcePolicyViolations({ root, rules });
      expect(violations).toEqual([
        expect.objectContaining({
          ruleId: 'demo-zerolen',
          file: 'src/fixture/zero.ts',
          line: 2,
        }),
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('SOURCE_POLICY_RULES (repo)', () => {
  it('has unique rule ids and the three starter rules', () => {
    const ids = SOURCE_POLICY_RULES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(
      expect.arrayContaining([
        'runtime-tests-use-loadRuntimeSource',
        'chat-export-incremental-cap',
        'axe-tests-hydrate-theme-colors',
        'meshcore-cli-received-single-writer',
        'e2e-no-bare-app-close',
        'main-executeJavaScript-browser-safe',
      ]),
    );
  });

  describe('settings-anchor-id-format', () => {
    const rule = SOURCE_POLICY_RULES.find((r) => r.id === 'settings-anchor-id-format');
    const isFlagged = (source: string) => {
      if (!rule?.forbid || !rule.when) throw new Error('settings-anchor-id-format rule missing');
      return rule.when.test(source) && rule.forbid.test(source);
    };

    it.each([
      '<div data-setting-anchor="app.gps.shareLocation">',
      "<div data-setting-anchor='app.gps.shareLocation'>",
      '<Panel anchorId="radio.lora">',
      "<Panel anchorId='nomadNetwork.pages.serve'>",
      '<Panel anchorId = "app.gps.shareLocation">',
    ])('accepts %s', (source) => {
      expect(isFlagged(source)).toBe(false);
    });

    it.each([
      '<div data-setting-anchor="app.gps.">',
      "<div data-setting-anchor='app.gps.'>",
      '<div data-setting-anchor="app..gps">',
      "<Panel anchorId='app..gps'>",
      '<Panel anchorId = "app..gps">',
      '<div data-setting-anchor= "app.gps.">',
      '<div data-setting-anchor="app">',
      '<div data-setting-anchor="app.gps.share.location">',
      '<div data-setting-anchor="app.Gps.share">',
      '<div data-setting-anchor="unknown.gps.share">',
      `<div data-setting-anchor="app.gps.share'>`,
    ])('rejects %s', (source) => {
      expect(isFlagged(source)).toBe(true);
    });
  });

  describe('e2e-no-bare-app-close', () => {
    const rule = SOURCE_POLICY_RULES.find((r) => r.id === 'e2e-no-bare-app-close');
    const isFlagged = (source: string) => {
      if (!rule?.forbid) throw new Error('e2e-no-bare-app-close rule missing');
      return rule.forbid.test(source);
    };

    it.each([
      'await closeElectronApplication(app)',
      'await closeApp(launched)',
      'await teardownApp(launched)',
      'await radio.close()',
    ])('accepts %s', (source) => {
      expect(isFlagged(source)).toBe(false);
    });

    it.each(['await app.close()', 'await app?.close()', 'await app!.close()'])(
      'rejects %s',
      (source) => {
        expect(isFlagged(source)).toBe(true);
      },
    );
  });

  describe('main-executeJavaScript-browser-safe', () => {
    const rule = SOURCE_POLICY_RULES.find((r) => r.id === 'main-executeJavaScript-browser-safe');
    const isFlagged = (source: string) => {
      if (!rule?.forbid || !rule.when) {
        throw new Error('main-executeJavaScript-browser-safe rule missing');
      }
      return rule.when.test(source) && rule.forbid.test(source);
    };

    it('accepts browser-safe catch inside the template and main-side sanitize after', () => {
      expect(
        isFlagged(`
await contents.executeJavaScript(\`(() => {
  try { localStorage.clear(); } catch (e) {
    // no sanitizeLogMessage / TS types
    console.debug(e instanceof Error ? e.message : String(e));
  }
})()\`);
try {
  await work();
} catch (e: unknown) {
  console.debug(sanitizeLogMessage(String(e)));
}
`),
      ).toBe(false);
    });

    it('rejects sanitizeLogMessage() inside the template', () => {
      expect(
        isFlagged(
          'await contents.executeJavaScript(`try {} catch (e) { sanitizeLogMessage(String(e)); }`)',
        ),
      ).toBe(true);
    });

    it('rejects TypeScript catch (e: unknown) inside the template', () => {
      expect(
        isFlagged(
          'await contents.executeJavaScript(`try {} catch (e: unknown) { console.debug(e); }`)',
        ),
      ).toBe(true);
    });
  });

  describe('renderer-no-window-prompt', () => {
    const rule = SOURCE_POLICY_RULES.find((r) => r.id === 'renderer-no-window-prompt');
    const isFlagged = (source: string) => {
      if (!rule?.forbid) throw new Error('renderer-no-window-prompt rule missing');
      return rule.forbid.test(source);
    };

    it.each([
      'openPromptModal()',
      'dialog.prompt("foo")',
      'const prompt = "hello";',
      'setPromptOpen(true);',
      'function prompt(message: string) { return message; }',
    ])('accepts %s', (source) => {
      expect(isFlagged(source)).toBe(false);
    });

    it.each([
      'window.prompt("Name", "index.mu")',
      'window\n  .prompt("Name")',
      'globalThis.prompt("Name")',
      'globalThis\n  .prompt("Name")',
      'const v = prompt("Name");',
    ])('rejects %s', (source) => {
      expect(isFlagged(source)).toBe(true);
    });
  });

  /** Repo-wide gate: every `SOURCE_POLICY_RULES` include under src/ stays clean. */
  it('reports no violations against the current tree', () => {
    const violations = collectSourcePolicyViolations();
    expect(violations).toEqual([]);
  }, 20_000);

  /** MAIN-02: sibling esbuild entries must never bundle stateful main singletons. */
  it('prevents sibling esbuild main entries from transitively importing database/db-ipc-lifecycle/validate-ipc-sender', () => {
    const repoRoot = resolve(__dirname, '../..');
    const buildScript = readFileSync(join(repoRoot, 'scripts/esbuild-main-build.mjs'), 'utf-8');
    const entries = [...buildScript.matchAll(/entryPoints:\s*\['([^']+)'\]/g)]
      .map((m) => m[1])
      .filter((entry) => entry !== 'src/main/index.ts');
    expect(entries.length).toBeGreaterThan(10);

    const forbidden = new Set([
      'src/main/database.ts',
      'src/main/db-ipc-lifecycle.ts',
      'src/main/validate-ipc-sender.ts',
    ]);

    const resolveLocalImport = (fromFile: string, specifier: string): string | null => {
      if (!specifier.startsWith('.') && !specifier.startsWith('@/')) return null;
      const base = specifier.startsWith('@/')
        ? join(repoRoot, 'src', specifier.slice(2))
        : resolve(dirname(fromFile), specifier);
      for (const candidate of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) {
        if (existsSync(candidate)) return candidate;
      }
      return null;
    };

    const violations: string[] = [];
    for (const entry of entries) {
      const entryAbs = join(repoRoot, entry);
      const visited = new Set<string>();
      const queue: { file: string; trail: string[] }[] = [{ file: entryAbs, trail: [entry] }];
      while (queue.length > 0) {
        const next = queue.shift()!;
        if (visited.has(next.file)) continue;
        visited.add(next.file);
        const rel = relative(repoRoot, next.file).replaceAll('\\', '/');
        if (forbidden.has(rel)) {
          violations.push(`${entry} -> ${next.trail.join(' -> ')}`);
          continue;
        }
        const src = readFileSync(next.file, 'utf-8');
        for (const spec of collectRuntimeModuleSpecifiers(src, next.file)) {
          const target = resolveLocalImport(next.file, spec);
          if (target && !visited.has(target)) {
            const targetRel = relative(repoRoot, target).replaceAll('\\', '/');
            queue.push({ file: target, trail: [...next.trail, targetRel] });
          }
        }
      }
    }
    expect(violations).toEqual([]);
  }, 15_000);

  it('distinguishes runtime dynamic imports from TypeScript import() type expressions', () => {
    const typeOnly = `
      import type { NodeSqliteDB } from './database';
      import { type Foo } from './db-ipc-lifecycle';
      export type { Bar } from './validate-ipc-sender';
      type A = import('./database').NodeUpsertParams;
      type B = typeof import('./validate-ipc-sender');
    `;
    expect(collectRuntimeModuleSpecifiers(typeOnly)).toEqual([]);

    const runtime = `
      import { x } from './a';
      import { type T, y } from './b';
      export { z } from './c';
      const mod = await import('./d');
      void import('./e').then(() => {});
    `;
    expect(collectRuntimeModuleSpecifiers(runtime)).toEqual(['./a', './b', './c', './d', './e']);
  });
});
