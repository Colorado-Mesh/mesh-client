// @vitest-environment node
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
});
