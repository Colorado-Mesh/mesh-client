/* eslint-disable react-hooks/refs -- the latest callback ref updates during render so memoized wrappers stay stable without retaining old render contexts. */
import { type DependencyList, useRef } from 'react';

function areDepsEqual(previous: DependencyList, next: DependencyList): boolean {
  if (previous.length !== next.length) return false;
  for (let i = 0; i < previous.length; i += 1) {
    if (!Object.is(previous[i], next[i])) return false;
  }
  return true;
}

/**
 * Drop-in `useCallback` for large render scopes: keeps the same identity semantics, but the
 * memoized wrapper invokes the latest render's closure instead of retaining the closure (and
 * therefore the whole render context) from the render where deps last changed.
 */
export function useScopeSafeCallback<T extends (...args: never[]) => unknown>(
  callback: T,
  deps: DependencyList,
): T {
  const callbackRef = useRef(callback);
  callbackRef.current = callback;
  const memoRef = useRef<{ deps: DependencyList; wrapped: T } | null>(null);
  const memo = memoRef.current;
  if (memo !== null && areDepsEqual(memo.deps, deps)) {
    return memo.wrapped;
  }
  const wrapped = ((...args: Parameters<T>): ReturnType<T> =>
    (callbackRef.current as (...args: Parameters<T>) => ReturnType<T>)(...args)) as T;
  memoRef.current = { deps, wrapped };
  return wrapped;
}
