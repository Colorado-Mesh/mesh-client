import { type DependencyList, useCallback, useLayoutEffect, useRef } from 'react';

interface CallbackRef<T> {
  current: T;
}

/** Kept at module scope so the wrapper does not share the hook's callback-capturing context. */
function createScopeSafeWrapper<T extends (...args: never[]) => unknown>(
  callbackRef: CallbackRef<T>,
): T {
  return ((...args: Parameters<T>): ReturnType<T> =>
    (callbackRef.current as (...args: Parameters<T>) => ReturnType<T>)(...args)) as T;
}

/**
 * Drop-in `useCallback` for large render scopes: keeps the same identity semantics, but the
 * memoized wrapper invokes the latest committed render's closure instead of retaining the
 * closure (and therefore the whole render context) from the render where deps last changed.
 * The callback ref updates in a layout effect so an abandoned/suspended render cannot publish
 * uncommitted closures through the shared wrapper.
 */
export function useScopeSafeCallback<T extends (...args: never[]) => unknown>(
  callback: T,
  deps: DependencyList,
): T {
  const callbackRef = useRef(callback);
  useLayoutEffect(() => {
    callbackRef.current = callback;
  });
  // eslint-disable-next-line react-hooks/exhaustive-deps -- dependency list is forwarded from the caller.
  return useCallback(
    // eslint-disable-next-line react-hooks/refs -- module factory only captures the ref; no render-time read.
    createScopeSafeWrapper(callbackRef),
    // eslint-disable-next-line react-hooks/use-memo -- dependency list is forwarded from the caller.
    deps,
  );
}
