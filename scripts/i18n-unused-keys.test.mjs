// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  DYNAMIC_T_PREFIXES,
  collectUsedI18nKeys,
  pruneNestedLocale,
} from '../scripts/i18n-unused-keys.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const EN_FILE = join(__dirname, '../src/renderer/locales/en/translation.json');

describe('i18n-unused-keys', () => {
  /** @type {ReturnType<typeof collectUsedI18nKeys> | undefined} */
  let cachedScan;
  const getScan = () => (cachedScan ??= collectUsedI18nKeys(join(__dirname, '../src'), EN_FILE));

  it('finds no unused keys after audit prune', { timeout: 15_000 }, () => {
    expect(getScan().unused).toEqual([]);
  });

  it('registers MeshCom GRC note/reach dynamic prefixes', () => {
    const prefixes = DYNAMIC_T_PREFIXES.map((e) => e.prefix);
    expect(prefixes).toContain('meshcom.grc.notes.');
    expect(prefixes).toContain('meshcom.grc.reach.');
  });

  it('registers Troubleshoot guide family and symptom dynamic prefixes', () => {
    const prefixes = DYNAMIC_T_PREFIXES.map((e) => e.prefix);
    expect(prefixes).toContain('help.guideFamilies.');
    expect(prefixes).toContain('help.symptoms.');
  });

  it('registers MeshCom sniffer kind/transport dynamic prefixes', () => {
    const prefixes = DYNAMIC_T_PREFIXES.map((e) => e.prefix);
    expect(prefixes).toContain('rawPacketLog.meshcomKind.');
    expect(prefixes).toContain('rawPacketLog.meshcomKindTooltip.');
    expect(prefixes).toContain('rawPacketLog.meshcomTransport.');
    expect(prefixes).toContain('rawPacketLog.meshcomTransportTooltip.');
  });

  it(
    'registers gamesPanel chess promoteTo and delivery dynamic prefixes',
    { timeout: 15_000 },
    () => {
      const prefixes = DYNAMIC_T_PREFIXES.map((e) => e.prefix);
      expect(prefixes).toContain('gamesPanel.chess.promoteTo.');
      expect(prefixes).toContain('gamesPanel.delivery.');

      const { unused, usedDynamic, usedStatic, activeDynamicPrefixes } = getScan();
      // Template usage in ChessBoard activates the promoteTo prefix.
      expect(activeDynamicPrefixes).toContain('gamesPanel.chess.promoteTo.');
      const promoteKeys = [...usedDynamic].filter((k) =>
        k.startsWith('gamesPanel.chess.promoteTo.'),
      );
      expect(promoteKeys.length).toBeGreaterThan(0);
      // delivery.* is currently referenced via static t(); prefix still keeps leaves covered.
      const deliveryUsed = [...usedStatic, ...usedDynamic].filter((k) =>
        k.startsWith('gamesPanel.delivery.'),
      );
      expect(deliveryUsed.length).toBeGreaterThan(0);
      expect(unused.filter((k) => k.startsWith('gamesPanel.chess.promoteTo.'))).toEqual([]);
      expect(unused.filter((k) => k.startsWith('gamesPanel.delivery.'))).toEqual([]);
    },
  );

  it('pruneNestedLocale removes flat keys from nested objects', () => {
    const tree = {
      chatPanel: { used: 'ok', stale: 'remove me' },
      tabs: { chat: 'Chat' },
    };
    pruneNestedLocale(tree, new Set(['chatPanel.stale']));
    expect(tree).toEqual({ chatPanel: { used: 'ok' }, tabs: { chat: 'Chat' } });
  });

  it('follows symlinked source files and directories without looping on cycles', () => {
    const root = mkdtempSync(join(tmpdir(), 'i18n-unused-symlink-'));
    try {
      const srcDir = join(root, 'src');
      const externalDir = join(root, 'external');
      const linkedSubdirTarget = join(root, 'linked-dir');
      mkdirSync(srcDir, { recursive: true });
      mkdirSync(externalDir, { recursive: true });
      mkdirSync(linkedSubdirTarget, { recursive: true });

      const enFile = join(root, 'en.json');
      writeFileSync(
        enFile,
        JSON.stringify({
          demo: {
            fromLinkedFile: 'Linked file',
            fromLinkedDir: 'Linked dir',
            actuallyUnused: 'Unused',
          },
        }),
      );
      const externalFile = join(externalDir, 'linked.ts');
      writeFileSync(externalFile, "export const a = t('demo.fromLinkedFile');\n");
      writeFileSync(
        join(linkedSubdirTarget, 'nested.ts'),
        "export const b = t('demo.fromLinkedDir');\n",
      );

      symlinkSync(externalFile, join(srcDir, 'linked.ts'));
      symlinkSync(linkedSubdirTarget, join(srcDir, 'subdir'), 'dir');
      symlinkSync(srcDir, join(linkedSubdirTarget, 'cycle'), 'dir');

      const { unused } = collectUsedI18nKeys(srcDir, enFile);
      expect(unused).toEqual(['demo.actuallyUnused']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('throws when a symlinked source entry cannot be resolved so pruning aborts', () => {
    const root = mkdtempSync(join(tmpdir(), 'i18n-unused-broken-symlink-'));
    try {
      const srcDir = join(root, 'src');
      mkdirSync(srcDir, { recursive: true });
      const enFile = join(root, 'en.json');
      writeFileSync(enFile, JSON.stringify({ demo: { used: 'Used' } }));
      symlinkSync(join(root, 'missing-target.ts'), join(srcDir, 'broken.ts'));

      expect(() => collectUsedI18nKeys(srcDir, enFile)).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
