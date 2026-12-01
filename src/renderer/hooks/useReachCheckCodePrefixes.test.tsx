import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getPrefixesMock } = vi.hoisted(() => ({
  getPrefixesMock: vi.fn<() => readonly string[]>(),
}));

vi.mock('@/renderer/lib/reachCheck/reachCheckCodePrefix', () => ({
  getReachCheckCodePrefixes: getPrefixesMock,
}));

import { useReachCheckCodePrefixes } from './useReachCheckCodePrefixes';

describe('useReachCheckCodePrefixes', () => {
  beforeEach(() => {
    getPrefixesMock.mockReset();
  });

  it('syncs once after subscribing so a save during mount is picked up', () => {
    getPrefixesMock.mockReturnValueOnce(['MHC']).mockReturnValue(['MHC', 'CM']);
    const { result } = renderHook(() => useReachCheckCodePrefixes());
    expect(result.current).toEqual(['MHC', 'CM']);
    expect(getPrefixesMock).toHaveBeenCalledTimes(2);
  });

  it('refreshes when the app settings event fires', () => {
    getPrefixesMock.mockReturnValue(['MHC']);
    const { result } = renderHook(() => useReachCheckCodePrefixes());
    getPrefixesMock.mockReturnValue(['CM']);
    act(() => {
      window.dispatchEvent(new CustomEvent('mesh-client:appSettings'));
    });
    expect(result.current).toEqual(['CM']);
  });
});
