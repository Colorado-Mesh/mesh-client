import { useCallback, useState } from 'react';

/** Error state that also logs every non-null error code with a component prefix. */
export function useRngitUiError(scope: string) {
  const [error, setErrorState] = useState<string | null>(null);
  const setError = useCallback(
    (code: string | null) => {
      setErrorState(code);
      if (code) console.debug(`[${scope}] error=${code}`);
    },
    [scope],
  );
  return [error, setError] as const;
}
