import { useCallback } from 'react';

import {
  connectionDriver,
  type ConnectionDriverConnectResult,
} from '../lib/drivers/ConnectionDriver';
import type { TransportParams } from '../lib/types';

/**
 * Connect to a device or attach a new transport. Returns the resolved
 * IdentityId — same id is reused on reconnect of a previously-seen device
 * (via the transport-key persistence map) — and the transport this call opened.
 */
export function useConnect() {
  return useCallback(
    (protocolType: string, params: TransportParams): Promise<ConnectionDriverConnectResult> =>
      connectionDriver.connect(protocolType, params),
    [],
  );
}
