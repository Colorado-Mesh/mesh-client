import { render, renderHook, screen } from '@testing-library/react';
import { createElement, Suspense } from 'react';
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

describe('useScopeSafeCallback commit safety', () => {
  it('keeps the committed callback when a later render suspends', () => {
    const gate = new Promise<void>(() => {
      /* intentionally never resolves; the update stays suspended */
    });
    let committedWrapper: (() => number) | null = null;
    function Probe({ value, suspend }: { value: number; suspend: boolean }) {
      // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally verifies committed identity while value changes.
      const callback = useScopeSafeCallback(() => value, []);
      if (!suspend && committedWrapper === null) committedWrapper = callback;
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- React Suspense protocols throw the pending promise.
      if (suspend) throw gate;
      return createElement('div', null, 'committed ', value);
    }
    const view = (value: number, suspend: boolean) =>
      createElement(
        Suspense,
        { fallback: createElement('div', null, 'loading') },
        createElement(Probe, { value, suspend }),
      );
    const { rerender } = render(view(1, false));
    const wrapper = committedWrapper!;
    expect(wrapper()).toBe(1);

    rerender(view(2, true));
    expect(screen.getByText('loading')).toBeInTheDocument();
    expect(wrapper()).toBe(1);
  });
});
