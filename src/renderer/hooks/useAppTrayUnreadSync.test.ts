import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAppTrayUnreadSync } from './useAppTrayUnreadSync';

describe('useAppTrayUnreadSync', () => {
  beforeEach(() => {
    vi.mocked(window.electronAPI.setTrayUnread).mockClear();
  });

  it.each(['darwin', 'linux', 'win32'] as const)(
    'syncs unread messages across protocols and clears the badge when read on %s',
    (platform) => {
      vi.mocked(window.electronAPI.getPlatform).mockReturnValue(platform);
      const { rerender } = renderHook(
        ({ counts, attention }) => {
          useAppTrayUnreadSync(...counts, attention);
        },
        {
          initialProps: {
            counts: [1, 2, 3, 4, 5, 6] as [number, number, number, number, number, number],
            attention: false,
          },
        },
      );
      expect(window.electronAPI.setTrayUnread).toHaveBeenLastCalledWith({
        unread: 21,
        connectionAttention: false,
      });
      rerender({ counts: [0, 2, 0, 0, 0, 0], attention: false });
      expect(window.electronAPI.setTrayUnread).toHaveBeenLastCalledWith({
        unread: 2,
        connectionAttention: false,
      });
      rerender({ counts: [0, 0, 0, 0, 0, 0], attention: false });
      expect(window.electronAPI.setTrayUnread).toHaveBeenLastCalledWith({
        unread: 0,
        connectionAttention: false,
      });
    },
  );

  it('resends when connectionAttention flips with unread still zero', () => {
    const { rerender } = renderHook(
      ({ attention }) => {
        useAppTrayUnreadSync(0, 0, 0, 0, 0, 0, attention);
      },
      { initialProps: { attention: false } },
    );
    expect(window.electronAPI.setTrayUnread).toHaveBeenLastCalledWith({
      unread: 0,
      connectionAttention: false,
    });
    rerender({ attention: true });
    expect(window.electronAPI.setTrayUnread).toHaveBeenLastCalledWith({
      unread: 0,
      connectionAttention: true,
    });
    rerender({ attention: false });
    expect(window.electronAPI.setTrayUnread).toHaveBeenLastCalledWith({
      unread: 0,
      connectionAttention: false,
    });
  });
});
