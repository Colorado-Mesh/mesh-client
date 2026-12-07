import { getConnection } from '../../stores/connectionStore';
import type { ConnectionStatus, IdentityId } from '../types';

/** Statuses where the radio link is gone (or going) and device commands cannot succeed. */
const LINK_LOST_STATUSES: ReadonlySet<ConnectionStatus> = new Set([
  'disconnected',
  'reconnecting',
  'stale',
]);

/**
 * False when the identity's link is lost/reconnecting. Post-connect device commands (settings
 * refresh, auto settime) are skipped then, and failures that raced a link drop log at debug
 * instead of warn — the reconnect path owns that failure.
 */
export function isMeshcomLinkUsable(identityId: IdentityId): boolean {
  const status = getConnection(identityId)?.status;
  return status === undefined || !LINK_LOST_STATUSES.has(status);
}
