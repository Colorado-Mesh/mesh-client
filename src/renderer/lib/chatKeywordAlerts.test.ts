import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getAppSettingsRaw, mergeAppSetting } = vi.hoisted(() => ({
  getAppSettingsRaw: vi.fn((): string | null => null),
  mergeAppSetting: vi.fn((key: string, value: unknown) => {
    const prev = JSON.parse(getAppSettingsRaw() ?? '{}') as Record<string, unknown>;
    prev[key] = value;
    getAppSettingsRaw.mockReturnValue(JSON.stringify(prev));
  }),
}));

vi.mock('./appSettingsStorage', () => ({ getAppSettingsRaw, mergeAppSetting }));

import {
  compileChatKeywordAlertRule,
  getChatKeywordAlertRules,
  isUnsafeChatKeywordRegex,
  matchChatKeywordAlertRules,
  normalizeChatKeywordAlertRules,
  resetChatKeywordAlertRegexWorkerForTests,
  saveChatKeywordAlertRules,
} from './chatKeywordAlerts';

describe('chatKeywordAlerts', () => {
  beforeEach(() => {
    getAppSettingsRaw.mockReturnValue(null);
    mergeAppSetting.mockClear();
    vi.stubGlobal('window', {
      electronAPI: {
        appSettings: {
          set: vi.fn(() => Promise.resolve({ changes: 1 })),
          getAll: vi.fn(() => Promise.resolve({})),
        },
      },
    });
  });

  it('rejects catastrophic nested-repetition regex shapes', () => {
    expect(isUnsafeChatKeywordRegex('(a+)+$')).toBe(true);
    expect(isUnsafeChatKeywordRegex('.*a.*a.*a.*b')).toBe(true);
    expect(isUnsafeChatKeywordRegex('(a*)*b')).toBe(true);
    expect(isUnsafeChatKeywordRegex('(a|aa)+$')).toBe(true);
    expect(isUnsafeChatKeywordRegex('(a+)\\1')).toBe(true);
    expect(isUnsafeChatKeywordRegex('(ab)+$')).toBe(false);
    expect(isUnsafeChatKeywordRegex('KD0[A-Z]+')).toBe(false);
    const catastrophic = String.fromCharCode(40, 97, 43, 41, 43, 36);
    expect(compileChatKeywordAlertRule(catastrophic, true)).toBeNull();
  });

  it('validates regex patterns and drops invalid rules', () => {
    expect(compileChatKeywordAlertRule('(', true)).toBeNull();
    expect(compileChatKeywordAlertRule('(', false)).not.toBeNull();
    const rules = normalizeChatKeywordAlertRules([
      { id: 'a', pattern: 'mayday', regex: false, scope: 'all' },
      { id: 'b', pattern: '(', regex: true, scope: 'all' },
      { id: 'c', pattern: 'KD0[A-Z]+', regex: true, scope: 'meshcom' },
    ]);
    expect(rules.map((r) => r.id)).toEqual(['a', 'c']);
  });

  it('persists rules and matches by case-insensitive keyword, regex, and protocol scope', async () => {
    await saveChatKeywordAlertRules([
      { id: 'a', pattern: 'mayday', regex: false, caseSensitive: false, scope: 'all' },
      { id: 'b', pattern: 'KD0[A-Z]+', regex: true, caseSensitive: false, scope: 'meshcom' },
    ]);
    expect(getChatKeywordAlertRules()).toHaveLength(2);
    expect(
      (await matchChatKeywordAlertRules('MAYDAY relay', 'meshtastic')).map((r) => r.id),
    ).toEqual(['a']);
    expect(
      (await matchChatKeywordAlertRules('heard KD0ABC-1', 'meshcom')).map((r) => r.id),
    ).toEqual(['b']);
    expect(await matchChatKeywordAlertRules('heard KD0ABC-1', 'meshcore')).toEqual([]);
  });

  it('does not let one regex timeout cancel a sibling in-flight match', async () => {
    resetChatKeywordAlertRegexWorkerForTests();
    await saveChatKeywordAlertRules([
      { id: 'slow', pattern: 'alpha', regex: true, caseSensitive: false, scope: 'all' },
      { id: 'fast', pattern: 'bravo', regex: true, caseSensitive: false, scope: 'all' },
    ]);

    class FakeWorker {
      onmessage: ((event: MessageEvent) => void) | null = null;
      onerror: (() => void) | null = null;
      private blocked = false;
      postMessage(data: { id: number; text: string }) {
        if (this.blocked || data.text.includes('hang')) {
          this.blocked = true;
          return;
        }
        queueMicrotask(() => {
          this.onmessage?.({ data: { id: data.id, matched: 'fast' } } as MessageEvent);
          this.onmessage?.({ data: { id: data.id, done: true } } as MessageEvent);
        });
      }
      terminate() {
        this.onmessage = null;
      }
    }

    vi.stubGlobal('Worker', FakeWorker);
    vi.stubGlobal(
      'Blob',
      class {
        constructor(public parts: unknown[]) {}
      },
    );
    vi.stubGlobal('URL', {
      createObjectURL: () => 'blob:regex',
      revokeObjectURL: () => {},
    });

    const hanging = matchChatKeywordAlertRules('hang alpha', 'meshtastic');
    const sibling = matchChatKeywordAlertRules('bravo', 'meshtastic');
    await expect(hanging).resolves.toEqual([]);
    await expect(sibling).resolves.toEqual([expect.objectContaining({ id: 'fast' })]);
    resetChatKeywordAlertRegexWorkerForTests();
    vi.unstubAllGlobals();
  }, 5_000);
});
