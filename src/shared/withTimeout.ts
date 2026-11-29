/** Race `promise` against a timeout; clears the timer when `promise` settles. */
export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
  /** Runs only if `promise` resolves after the timeout already won (late open). */
  onLateResolve?: (value: T) => void | Promise<void>,
): Promise<T> {
  let timedOut = false;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      timedOut = true;
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);
  });
  // Swallow late rejects from the loser of the race so they cannot surface as
  // Unhandled rejection (OpenHop: tcp-write fails after timeout already won).
  // A late resolve still retires the winner when the caller passed onLateResolve
  // (serial open that locks the port after we already gave up).
  void promise.then(
    (value) => {
      if (!timedOut || !onLateResolve) return;
      void Promise.resolve()
        .then(() => onLateResolve(value))
        .catch((e: unknown) => {
          console.debug(
            `[withTimeout] late ${label} cleanup ` + (e instanceof Error ? e.message : String(e)),
          );
        });
    },
    () => undefined,
  );
  void timeoutPromise.then(
    () => undefined,
    () => undefined,
  );
  return Promise.race([
    promise.finally(() => {
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    }),
    timeoutPromise,
  ]);
}
