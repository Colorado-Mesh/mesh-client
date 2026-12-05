import { useMemo } from 'react';

import type { IdentityId } from '../lib/types';
import type { MessageRecord } from '../stores/messageStore';
import { resolveOrderedMessageIdsForDisplay, useMessageStore } from '../stores/messageStore';

const EMPTY: MessageRecord[] = [];

/** An identity's chat rows in the order this app received them (see `chatReceiveOrder.ts`). */
export function useMessages(identityId: IdentityId | null): MessageRecord[] {
  const byId = useMessageStore((s) => (identityId ? s.messages[identityId] : undefined));
  const cachedOrderedIds = useMessageStore((s) =>
    identityId ? s.orderedMessageIds[identityId] : undefined,
  );
  return useMemo(() => {
    if (!byId) return EMPTY;
    const orderedIds = resolveOrderedMessageIdsForDisplay(byId, cachedOrderedIds);
    if (orderedIds.length === 0) return EMPTY;
    const rows: MessageRecord[] = [];
    for (const id of orderedIds) {
      const record = byId[id];
      if (record) rows.push(record);
    }
    return rows;
  }, [byId, cachedOrderedIds]);
}
