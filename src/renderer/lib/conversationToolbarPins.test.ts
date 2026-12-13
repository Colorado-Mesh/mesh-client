import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  CONVERSATION_TOOLBAR_PINS_STORAGE_KEY,
  DEFAULT_CONVERSATION_TOOLBAR_PINS,
  overflowActionsForSurface,
  pinnedActionsForSurface,
  readConversationToolbarPins,
  sanitizeConversationToolbarPins,
  toggleConversationToolbarPin,
  writeConversationToolbarPins,
} from './conversationToolbarPins';

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  const items = new Map<string, string>();
  return {
    getItem: (k) => items.get(k) ?? null,
    setItem: (k, v) => {
      items.set(k, v);
    },
    removeItem: (k) => {
      items.delete(k);
    },
  };
}

describe('conversation toolbar pins', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('defaults to the chat-shaped pin list', () => {
    expect(readConversationToolbarPins()).toEqual([...DEFAULT_CONVERSATION_TOOLBAR_PINS]);
    expect(DEFAULT_CONVERSATION_TOOLBAR_PINS).toContain('jumpToDate');
    expect(DEFAULT_CONVERSATION_TOOLBAR_PINS).toContain('weather');
    expect(DEFAULT_CONVERSATION_TOOLBAR_PINS).toContain('roomDetails');
  });

  it('round-trips through localStorage', () => {
    expect(writeConversationToolbarPins(['export', 'weather'])).toBe(true);
    expect(readConversationToolbarPins()).toEqual(['export', 'weather']);
  });

  it('returns false when storage rejects a write', () => {
    const bad = memoryStorage();
    vi.spyOn(bad, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    vi.stubGlobal('localStorage', bad);
    expect(writeConversationToolbarPins(['export'])).toBe(false);
  });

  it('keeps an empty pin list instead of restoring defaults', () => {
    writeConversationToolbarPins([]);
    expect(readConversationToolbarPins()).toEqual([]);
  });

  it('falls back to defaults when storage throws', () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    });
    expect(readConversationToolbarPins()).toEqual([...DEFAULT_CONVERSATION_TOOLBAR_PINS]);
    expect(() => {
      writeConversationToolbarPins(['export']);
    }).not.toThrow();
  });

  it('falls back to defaults on unreadable JSON', () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    localStorage.setItem(CONVERSATION_TOOLBAR_PINS_STORAGE_KEY, '{not json');
    expect(readConversationToolbarPins()).toEqual([...DEFAULT_CONVERSATION_TOOLBAR_PINS]);
  });

  it('drops unknown ids and duplicates', () => {
    expect(sanitizeConversationToolbarPins(['export', 'Nope', 'export', 42, 'weather'])).toEqual([
      'export',
      'weather',
    ]);
  });

  it('toggles pins', () => {
    expect(toggleConversationToolbarPin(['export'], 'weather')).toEqual(['export', 'weather']);
    expect(toggleConversationToolbarPin(['export', 'weather'], 'export')).toEqual(['weather']);
  });

  it('filters pins and overflow by surface', () => {
    const pins = ['jumpToDate', 'storeForward', 'roomDetails', 'weather'] as const;
    expect(pinnedActionsForSurface(pins, 'chat')).toEqual([
      'jumpToDate',
      'storeForward',
      'weather',
    ]);
    expect(pinnedActionsForSurface(pins, 'rooms')).toEqual([
      'jumpToDate',
      'roomDetails',
      'weather',
    ]);
    expect(overflowActionsForSurface(['export'], 'rooms')).toContain('jumpToDate');
    expect(overflowActionsForSurface(['export'], 'rooms')).not.toContain('storeForward');
    expect(overflowActionsForSurface(['export'], 'rooms')).not.toContain('export');
  });
});
