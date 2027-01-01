import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useScopeSafeCallback } from './useScopeSafeCallback';

describe('useScopeSafeCallback', () => {
  it('keeps identity while deps are unchanged but invokes the latest closure', () => {
    const { result, rerender } = renderHook(
      // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally verifies the latest closure runs with unchanged deps.
      ({ value }) => useScopeSafeCallback(() => value, ['stable']),
      { initialProps: { value: 1 } },
    );
    const first = result.current;
    expect(first()).toBe(1);

    rerender({ value: 2 });

    expect(result.current).toBe(first);
    expect(result.current()).toBe(2);
  });

  it('returns a new identity when deps change', () => {
    const { result, rerender } = renderHook(
      ({ value }) => useScopeSafeCallback(() => value, [value]),
      { initialProps: { value: 1 } },
    );
    const first = result.current;
    expect(first()).toBe(1);

    rerender({ value: 2 });

    expect(result.current).not.toBe(first);
    expect(result.current()).toBe(2);
  });

  it('forwards arguments and return values', () => {
    const { result } = renderHook(() => useScopeSafeCallback((a: number, b: number) => a + b, []));
    expect(result.current(2, 3)).toBe(5);
  });
});
