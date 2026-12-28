import { useCallback, useMemo, useState } from 'react';

import type { RegionalRadioProfile } from '@/shared/regionalProfiles/types';

/** Shared checkbox selection state for regional scan profile lists. */
export function useRegionalProfileSelection(profiles: readonly RegionalRadioProfile[]) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(
    () => new Set(profiles.map((profile) => profile.id)),
  );
  const toggle = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const selectAll = useCallback(() => {
    setSelectedIds(new Set(profiles.map((profile) => profile.id)));
  }, [profiles]);
  const clear = useCallback(() => {
    setSelectedIds(new Set());
  }, []);
  const selectedProfiles = useMemo(
    () => profiles.filter((profile) => selectedIds.has(profile.id)),
    [profiles, selectedIds],
  );
  return { selectedIds, selectedProfiles, toggle, selectAll, clear };
}
