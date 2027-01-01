import { type DependencyList, useCallback, useLayoutEffect, useRef } from 'react';

import { scopeSafeCallbackRuntime } from './scopeSafeCallbackRuntime';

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
    scopeSafeCallbackRuntime.createWrapper(callbackRef),
    // eslint-disable-next-line react-hooks/use-memo -- dependency list is forwarded from the caller.
    deps,
  );
}
