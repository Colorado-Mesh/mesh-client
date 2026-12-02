import { useMemo, useState } from 'react';

import {
  type ProtocolFilterProtocol,
  type ProtocolFilterValue,
  readStoredProtocolFilter,
  writeStoredProtocolFilter,
} from '@/renderer/lib/protocolFilterStorage';

/**
 * Protocol filter for a candidate list: keeps the selection in localStorage, hides protocols with
 * no candidates, and falls back to `all` when a saved protocol disappeared.
 */
export function useProtocolTargetFilter<T>(opts: {
  storageKey: string;
  candidates: readonly T[];
  protocolOf: (item: T) => ProtocolFilterProtocol;
}): {
  effectiveFilter: ProtocolFilterValue;
  available: ProtocolFilterProtocol[];
  visible: readonly T[];
  onFilterChange: (value: ProtocolFilterValue) => void;
} {
  const { storageKey, candidates, protocolOf } = opts;
  const [filter, setFilter] = useState<ProtocolFilterValue>(() =>
    readStoredProtocolFilter(storageKey),
  );

  const available = useMemo(() => {
    const out = new Set<ProtocolFilterProtocol>();
    for (const candidate of candidates) out.add(protocolOf(candidate));
    return [...out];
  }, [candidates, protocolOf]);

  const effectiveFilter: ProtocolFilterValue =
    filter === 'all' || available.includes(filter) ? filter : 'all';

  const visible = useMemo(
    () =>
      effectiveFilter === 'all'
        ? candidates
        : candidates.filter((candidate) => protocolOf(candidate) === effectiveFilter),
    [candidates, effectiveFilter, protocolOf],
  );

  const onFilterChange = (value: ProtocolFilterValue) => {
    setFilter(value);
    writeStoredProtocolFilter(storageKey, value);
  };

  return { effectiveFilter, available, visible, onFilterChange };
}
