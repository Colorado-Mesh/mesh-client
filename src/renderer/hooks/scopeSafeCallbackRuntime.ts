export interface CallbackRef<T> {
  current: T;
}

/**
 * Kept behind a module object so minification cannot inline the factory into the hook scope
 * (an inlined closure would inherit the hook's callback-capturing context).
 */
export const scopeSafeCallbackRuntime = {
  createWrapper<T extends (...args: never[]) => unknown>(callbackRef: CallbackRef<T>): T {
    return ((...args: Parameters<T>): ReturnType<T> =>
      (callbackRef.current as (...args: Parameters<T>) => ReturnType<T>)(...args)) as T;
  },
};
