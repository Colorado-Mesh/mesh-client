import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { LocalApiStatus } from '@/shared/hobbyistGapsContracts';

import { useLocalApiStatus } from './useLocalApiStatus';

function status(overrides: Partial<LocalApiStatus> = {}): LocalApiStatus {
  return {
    enabled: false,
    authEnabled: false,
    credentialsConfigured: false,
    listening: false,
    host: '127.0.0.1',
    port: 18765,
    userId: null,
    ...overrides,
  };
}

describe('useLocalApiStatus', () => {
  let statusListener: ((s: LocalApiStatus) => void) | null = null;

  beforeEach(() => {
    statusListener = null;
    vi.mocked(window.electronAPI.localApi.getStatus).mockResolvedValue(
      status({ enabled: true, listening: true }),
    );
    vi.mocked(window.electronAPI.localApi.onStatus).mockImplementation((listener) => {
      statusListener = listener;
      return () => {
        statusListener = null;
      };
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it('loads status and applies onStatus pushes', async () => {
    const { result } = renderHook(() => useLocalApiStatus());
    await waitFor(() => {
      expect(result.current.enabled).toBe(true);
      expect(result.current.listening).toBe(true);
    });
    act(() => {
      statusListener?.(status({ enabled: true, listening: false, port: 19000 }));
    });
    expect(result.current.listening).toBe(false);
    expect(result.current.port).toBe(19000);
  });
});
