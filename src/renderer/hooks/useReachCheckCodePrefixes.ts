import { useEffect, useState } from 'react';

import { getReachCheckCodePrefixes } from '@/renderer/lib/reachCheck/reachCheckCodePrefix';

function samePrefixes(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((prefix, i) => prefix === b[i]);
}

/** Reach-check code prefixes (App → Reach check), refreshed when the setting changes. */
export function useReachCheckCodePrefixes(): readonly string[] {
  const [prefixes, setPrefixes] = useState<readonly string[]>(() => getReachCheckCodePrefixes());

  useEffect(() => {
    const sync = () => {
      setPrefixes((prev) => {
        const next = getReachCheckCodePrefixes();
        return samePrefixes(prev, next) ? prev : next;
      });
    };
    window.addEventListener('mesh-client:appSettings', sync);
    // Subscribe first, then sync: a save that landed between render and this effect is picked up
    // here instead of waiting for the next settings event.
    sync();
    return () => {
      window.removeEventListener('mesh-client:appSettings', sync);
    };
  }, []);

  return prefixes;
}
